import { studioProfile } from '../services/studio-profiles.mjs';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { validate } from '../contracts/index.mjs';
import { DEFAULT_FAILOVER_ALLOWLIST, DEFAULT_RECONCILE_POLICY, resolveAiAccountProfiles, tokenFor } from '../config/index.mjs';
import { CONFIG_STOP_ERRORS, evaluateAttempt, sleep } from '../services/attempts.mjs';
import { atomicWrite, isWithin, json, readBounded, sha256 } from '../services/files.mjs';
import { withMediaHostLock } from '../services/host-lock.mjs';
import { withRunLock } from '../services/lock.mjs';
import { canPurgeContent } from '../services/artifacts.mjs';
import { assemblePrompt, assembleTourPagePrompt, decodePlan, decodeTourPage, tourPageRecord } from '../services/generation.mjs';
import { tourThemeFor } from '../services/media/generated-tour.mjs';
import { slideHeroFor } from '../services/slide-options.mjs';
import {
  assembleFrameHtmlPrompt, assembleFramePlanPrompt, assembleFrameStoryPrompt, assembleFrameUiReviewPrompt,
  computeReviewBatches, createFrameAuditSession, decodeFrameHtml, decodeFramePlan, decodeFrameStory,
  decodeFrameUiReview, FRAME_AI_CODES, frameAiStep, frameNarrativePolicy, framePlanFromConfig,
  importFramePages, validateFrameNarrativeContract, withPresenter,
} from '../services/media/frame-ai.mjs';
import { CliError } from '../services/cli-v1.mjs';
import {
  assertTrendingSource, durationInRange, reviseTrendingDuration, TrendingRevision,
  trendingPrompt, usesTrendingEditorial, validateTrendingPlan,
} from '../services/trending-editorial.mjs';
import { comparePlanViolations, isComparison, sourceGuidance } from '../services/compare-editorial.mjs';
import {
  contentModePromptGuidance, planWordCount, shortDurationFeedback,
  shortDurationInRange, validateContentModeOptions,
} from '../services/content-modes.mjs';
import {
  episodeDurationFeedback, episodeDurationInRange, episodePromptGuidance,
  episodeScopeKey, readSeriesPlan,
} from '../services/series-store.mjs';
import { assertTemplateCapability, dedupPresentation, selectTemplate, validateTemplatePlan } from '../services/template.mjs';
import { applyStyle, inheritedStyle, requestedStyle } from '../services/visual-styles.mjs';
import { guidanceRecord } from '../services/guidance.mjs';
import { GatewayError } from '../adapters/ai.mjs';
import { isLegacyAdsConfig, mapLegacyAdsPlan } from '../adapters/legacy/ads-plan.mjs';
import { mapLegacyFramePlan } from '../adapters/legacy/frame-plan.mjs';
import { mapLegacyTourPlan } from '../adapters/legacy/tour-plan.mjs';
import { buildPublishMeta } from '../services/media/artifact-v1.mjs';
import {
  assertPinnedBrand, brandedPlan, brandLogo, brandWarnings, pinBrand, readBrandSnapshot, requestedBrand,
} from '../services/media/brand-profile.mjs';
import { planDisablesCaptions } from '../services/media/captions.mjs';
import { hashFile } from '../services/media/store.mjs';
import { prepareOverlayLayout } from '../services/media/overlay-layout.mjs';
import { findBrowser, mediaEnv, preflight, resolveVoiceProfile } from '../services/media/settings.mjs';
import {
  normalizeDedupPolicy,
  normalizeWorkflowScope,
  resolveSourceHash,
  resolveSourceKey,
} from '../services/history-store.mjs';
import { contentBudget, editedDurationRecord, insufficientContentError, MIN_POINTS, newDurationRecord } from '../services/content-duration.mjs';
import { contentSourceType, countContentUnits, hasCommands } from '../services/content-units.mjs';
import { createContentFlow } from './content-flow.mjs';
import { measureTrendingVideo, outroFramesFor, resumeVideo, videoState } from './video.mjs';

function findCandidateIndex(candidates, attempt) {
  if (!attempt || !candidates.length) return 0;
  if (attempt.profileId) {
    const byProfile = candidates.findIndex((c) => c.profileId === attempt.profileId);
    if (byProfile >= 0) return byProfile;
  }
  if (attempt.provider) {
    const byProvider = candidates.findIndex((c) => c.provider === attempt.provider);
    if (byProvider >= 0) return byProvider;
  }
  return 0;
}

export async function selectAiCandidates(config, signal) {
  const candidates = config.aiRouting?.candidates?.length ? config.aiRouting.candidates : [config.ai];
  if (candidates.length <= 1 || config.aiRouting?.strategy !== 'round-robin') return candidates;
  const cacheDir = config.paths?.cacheDir;
  if (!cacheDir) return candidates;
  await mkdir(cacheDir, { recursive: true, mode: 0o700 });
  const stateFile = join(cacheDir, 'ai-round-robin.json');
  return withRunLock(join(cacheDir, 'ai-round-robin.lock'), async () => {
    let nextIndex = 0;
    try {
      const parsed = JSON.parse((await readBounded(stateFile, 4096)).toString('utf8'));
      if (Number.isInteger(parsed?.nextIndex) && parsed.nextIndex >= 0) nextIndex = parsed.nextIndex;
    } catch {
      // Missing or unreadable pointer starts from index 0.
    }
    const start = nextIndex % candidates.length;
    await atomicWrite(stateFile, json({ nextIndex: (start + 1) % candidates.length }));
    return [...candidates.slice(start), ...candidates.slice(0, start)];
  }, { wait: true, signal });
}

function validateAnyToken(candidates, env) {
  let firstError;
  for (const profile of candidates) {
    try {
      tokenFor(profile, env);
      return;
    } catch (error) {
      firstError ??= error;
    }
  }
  throw firstError;
}

const DEFAULT_MAX_FRAME_CONCURRENCY = 8;

function parseEnvFrameConcurrency(env) {
  const raw = env?.CONTENTKIT_FRAME_CONCURRENCY;
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isInteger(parsed) || parsed < 1) return 1;
  return Math.min(16, parsed);
}

async function resolveFrameConcurrency({ candidates, config, gateway, signal }) {
  const envCap = parseEnvFrameConcurrency(config.env ?? process.env);
  if (envCap === 1) return 1;
  const primary = candidates[0];
  if (!primary) return 1;
  if (primary.transport === 'ai-cli-wrapper' && typeof gateway?.parallelCapacity === 'function') {
    let token;
    try {
      token = tokenFor(primary, config.env);
    } catch {
      return 1;
    }
    const cap = await gateway.parallelCapacity({ profile: primary, token, signal });
    if (cap?.supported && Number.isInteger(cap.maxParallel) && cap.maxParallel >= 1) {
      const requested = envCap ?? DEFAULT_MAX_FRAME_CONCURRENCY;
      return Math.max(1, Math.min(requested, cap.maxParallel));
    }
  }
  return envCap ?? 1;
}

/**
 * The page phase of a generated Tour builds its own prompt without topic guidance.
 * Frame AI packs now accept trend guidance directly in assembleFramePlanPrompt.
 */
function topicSupport(trend, template) {
  const code = 'trend_topic_unsupported_template';
  if (!template.manifest.tourTheme || trend.warnings.some((warning) => warning.code === code)) {
    return trend;
  }
  return { ...trend, warnings: [...trend.warnings, { code }] };
}

/** The reading speed a script is written for: the speed the voice will use. */
const narrationTempo = (run) => run.video?.settings?.profile?.tempo ?? run.generation.tempo ?? 1;

/** A draft has no voice yet, so it takes the tempo the renderer would use: settings, voice profile, then 1. */
function draftTempo(config, template, { videoSettings, voiceProfile, language }) {
  if (videoSettings?.tempo !== undefined) return videoSettings.tempo;
  try {
    return resolveVoiceProfile(config, template, { voiceProfile, language }).profile.tempo ?? 1;
  } catch {
    return 1; // Writing a draft does not need a configured voice.
  }
}

const withWarnings = (brand, template) => ({
  ...brand, warnings: brandWarnings(brand, template.manifest, template.framePack?.config),
});

export function createPipeline(config, { artifacts, source, gateway, history, stylesDir } = {}) {
  function syncHistory(run, opts = {}) {
    if (!history || !run) return;
    history.syncRun(run, {
      releaseOnVerifiedPreEffectFailure: Boolean(
        opts.releaseOnVerifiedPreEffectFailure ?? config.dedup?.releaseOnVerifiedPreEffectFailure,
      ),
      ignoreUnsupportedSchema: true,
    });
  }

  async function runGeneration(run, options) {
    // A phase that is not the last (Tour page, each frame-ai phase) leaves the run prepared for the next one.
    let next = await runGenerationStage(run, options);
    for (let stage = 0; next.state === 'prepared' && stage < 200; stage++) {
      next = await runGenerationStage(next, { ...options, resendUnknown: false });
    }
    return next;
  }

  async function runGenerationStage(run, { signal, onEvent, resendUnknown = false, correlationId, releaseOnVerifiedPreEffectFailure } = {}) {
    const { id } = run;
    const effectiveCorrelationId = correlationId ?? run.correlationId;
    const headerCorrelationId = effectiveCorrelationId ?? id;
    if (effectiveCorrelationId && !run.correlationId) {
      run.schemaVersion = 2;
      run.correlationId = effectiveCorrelationId;
    }
    const emit = () => {
      const event = validate('event/v1', { type: 'run.state', state: run.state, runId: id, at: run.updatedAt });
      onEvent?.(event);
    };
    const emitFrameProgress = (stage, message) => {
      onEvent?.({ type: 'frame.progress', stage, runId: id, at: new Date().toISOString(), message });
    };
    const ensureV2 = () => {
      if (run.schemaVersion === 1) run.schemaVersion = 2;
    };
    // Attempts created or reconciled by this invocation get finishedAt once they settle.
    const fresh = new Set();
    const saveRun = async () => {
      const now = new Date().toISOString();
      for (const attempt of fresh) {
        if (!attempt.finishedAt && (attempt.state === 'completed' || attempt.state === 'failed')) {
          ensureV2();
          attempt.finishedAt = now;
        }
      }
      await artifacts.save(run);
    };
    const recordGatewayRunId = (attempt, gatewayRunId) => {
      if (!gatewayRunId) return;
      ensureV2();
      attempt.requestId = gatewayRunId;
      attempt.gatewayRunId = gatewayRunId;
      run.gatewayRunId = gatewayRunId;
    };
    const recordGatewayAccount = (attempt, accountId) => {
      if (!accountId) return;
      if (attempt.accountId && attempt.accountId !== accountId) throw new Error('Gateway changed the account for an existing attempt');
      ensureV2();
      attempt.accountId = accountId;
    };
    const update = async (state, attempt, info = {}) => {
      if (attempt) Object.assign(attempt, info, { state });
      run.state = state;
      await saveRun();
      syncHistory(run, { releaseOnVerifiedPreEffectFailure });
      emit();
    };
    const existing = await artifacts.committed(run);
    if (existing) {
      if (run.state !== 'completed') {
        run.artifacts = existing;
        delete run.generation.durationPolicy?.best;
        delete run.generation.durationPolicy?.feedback;
        await update('completed', run.attempts.at(-1));
      }
      return run;
    }
    if (run.state === 'dispatching') {
      await update('dispatch_unknown', run.attempts.at(-1), { code: 'interrupted' });
    }

    const { source: snapshot, template, visualStyle } = await artifacts.snapshots(run);
    if (run.video) assertTrendingSource(snapshot, template, true);
    const tourPagePhase = template.manifest.tourTheme && !run.generation.tourPage;
    // frame-ai: plan, story review, one HTML page per frame, then batched UI review that commits the plan.
    const frameStep = template.frameAi
      ? frameAiStep(run.generation, { adFilter: Boolean(template.frameAi.adFilter), pages: template.frameAi.pages })
      : null;
    const frameRepairs = { plan: 2, story: 2, html: 2 }[frameStep?.kind];
    // A rejected Tour page is regenerated once with the validation error, as legacy gen-html-page did.
    // Legacy slide prompts get one repair round with the broken rules, as their validator promises.
    const contentMode = run.generation.contentMode ?? run.video?.settings?.contentMode ?? 'short';
    const explicitContentMode = run.generation.explicitContentMode ?? run.video?.settings?.explicitContentMode;
    const seriesCtx = run.generation.series ?? null;
    const isLongMode = contentMode === 'long';
    // The policy of the run decides, so a resume under another setting keeps it.
    const contentPolicy = run.generation.durationPolicy?.policy === 'content';
    const isSeriesEpisode = contentMode === 'short_series' && Boolean(seriesCtx);
    const enforceShortDuration = !contentPolicy && !isLongMode && !isSeriesEpisode && explicitContentMode === 'short';
    const legacySlides = template.manifest.promptFormat === 'legacy-slides';
    const pair = isComparison(snapshot);
    const repairRounds = frameRepairs !== undefined ? Math.max(frameRepairs, run.generation.repairAttempts)
      : tourPagePhase || legacySlides || contentPolicy || enforceShortDuration || isSeriesEpisode || pair ? Math.max(2, run.generation.repairAttempts) : run.generation.repairAttempts;
    let currentRound = 0;
    const editorial = !isLongMode && !isSeriesEpisode && usesTrendingEditorial(snapshot, template);
    const tempo = narrationTempo(run);
    const followsContent = contentPolicy && contentBudget({ template, source: snapshot, units: null, editorial }).applies;
    const framePolicy = template.frameAi
      ? frameNarrativePolicy({
        ...(contentPolicy ? {} : { contentMode, explicitContentMode, editorial, seriesCtx }),
        targetMinutes: run.generation.targetMinutes,
        tempo,
        adFilter: Boolean(template.frameAi.adFilter),
      })
      : null;
    const revisionCount = () => run.attempts.filter(({ code }) => code === 'trending_revision').length;
    const editorialError = () => new CliError('trending_needs_review',
      `GitHub Trending cần xem xét lại kịch bản. ${run.generation.trendingFeedback}`, { exitCode: 3 });
    const candidates = Array.isArray(run.ai.candidates) && run.ai.candidates.length ? run.ai.candidates : [run.ai];
    const allowlist = new Set(run.ai.failoverAllowlist ?? config.aiRouting?.failoverAllowlist ?? DEFAULT_FAILOVER_ALLOWLIST);
    const failoverAfterRepairExhausted = Boolean(
      run.ai.failoverAfterRepairExhausted ?? config.aiRouting?.failoverAfterRepairExhausted ?? false,
    );
    const maxFailovers = run.ai.maxFailovers ?? config.aiRouting?.maxFailovers ?? Math.max(0, candidates.length - 1);
    const policy = {
      ...DEFAULT_RECONCILE_POLICY,
      ...(config.aiRouting?.reconcile ?? {}),
      ...(run.ai.reconcile ?? {}),
    };

    const evaluateGatewayRecord = async (initialRecord, attempt, profile, token) => {
      const syncRecord = (rec) => {
        ensureV2();
        if (rec.runId) recordGatewayRunId(attempt, rec.runId);
        recordGatewayAccount(attempt, rec.accountId);
        attempt.gatewayState = rec.state;
        attempt.reconciledAt = new Date().toISOString();
      };
      const { record, lookupLost, ...decision } = await evaluateAttempt(initialRecord, {
        lookup: typeof gateway.lookupAttempt === 'function' && profile.transport === 'ai-cli-wrapper'
          ? () => gateway.lookupAttempt({
            attemptId: attempt.id, profile, token, signal, timeoutSeconds: policy.lookupTimeoutSeconds,
          })
          : undefined,
        onRecord: syncRecord,
        policy,
        allowlist,
        signal,
      });
      if (lookupLost) {
        ensureV2();
        attempt.reconciledAt = new Date().toISOString();
      }
      if (decision.outcome !== 'hold_unknown') return decision;
      const unknown = `Run ${id} has dispatch_unknown status. Use --resend-unknown to confirm a new attempt.`;
      let message = unknown;
      if (record.state === 'accepted' || record.state === 'running') {
        message = `Run ${id} attempt ${attempt.id} is still ${record.state} on Gateway; reconciliation pending.`;
      } else if (record.state === 'completed') {
        message = `Run ${id} attempt ${attempt.id} completed on Gateway without readable payload. Use --resend-unknown to confirm a new attempt.`;
      } else if (record.state === 'not_dispatched') {
        message = `Run ${id} has dispatch_unknown status (${record.errorCode ?? 'not_dispatched'}). Use --resend-unknown to confirm a new attempt.`;
      } else if (record.state === 'timeout') {
        message = `Run ${id} attempt ${attempt.id} timed out on Gateway; awaiting reconciliation.`;
      }
      return { ...decision, message };
    };

    const lookupAndEvaluate = async (attempt, profile, token) => {
      if (profile.transport !== 'ai-cli-wrapper' || typeof gateway.lookupAttempt !== 'function') {
        return { outcome: 'lookup_unavailable' };
      }
      const lookup = await gateway.lookupAttempt({
        attemptId: attempt.id,
        profile,
        token,
        signal,
        timeoutSeconds: policy.lookupTimeoutSeconds,
      });
      if (!lookup.found) {
        ensureV2();
        attempt.reconciledAt = new Date().toISOString();
        return { outcome: 'lookup_not_found', code: lookup.code };
      }
      return evaluateGatewayRecord(lookup.attempt, attempt, profile, token);
    };

    const pageAudit = async () => ({
      browserExecutable: run.video?.settings.tools?.browserBin ?? await findBrowser(config.env ?? process.env).catch(() => null),
      chibi: Boolean(run.video?.settings?.chibiProfile),
    });

    const pairViolations = (plan) => (pair ? comparePlanViolations(plan, snapshot) : []);

    const commitOrFailPlan = async (text, attempt, canFailoverInvalidPlan, canRepairMore = false) => {
      if (contentFlow) return contentFlow.settle(text, attempt, { canFailover: canFailoverInvalidPlan, canRepairMore, round: currentRound });
      if (frameStep) return commitFrameStep(text, attempt, canFailoverInvalidPlan, canRepairMore);
      let plan;
      let count;
      let tourPage;
      try {
        if (tourPagePhase) {
          tourPage = await decodeTourPage(text, template, {
            theme: run.generation.tourTheme,
            contentMode,
            repo: snapshot.provenance?.repo,
            audit: await pageAudit(),
            style: visualStyle?.tokens,
          });
        }
        else plan = decodePlan(text, template, { repo: snapshot.provenance?.repo });
        if (plan && run.generation.slideHero && !plan.hero) plan = { ...plan, hero: run.generation.slideHero };
        const violations = plan ? pairViolations(plan) : [];
        if (violations.length) throw new Error(violations.join('\n'));
        delete run.generation.compareFeedback;
        if (editorial) count = validateTrendingPlan(plan, snapshot, tempo, run.generation.trendingMeasured, template);
      } catch (error) {
        if (editorial) return requestEditorialRevision(attempt, error);
        if (legacySlides) run.generation = { ...run.generation, planFeedback: error.message.slice(0, 4000) };
        else if (pair && !tourPagePhase) run.generation = { ...run.generation, compareFeedback: error.message.slice(0, 2000) };
        if (tourPagePhase) {
          run.generation = { ...run.generation, tourPageFeedback: {
            message: error.message.slice(0, 2000), ...(error.details?.violations && { violations: error.details.violations.slice(0, 40) }),
          } };
        }
        if (canRepairMore) {
          Object.assign(attempt, { state: 'failed', code: 'invalid_plan' });
          await saveRun();
          return { committed: false, repair: true, failover: false, error };
        }
        if (canFailoverInvalidPlan) {
          Object.assign(attempt, { state: 'failed', code: 'invalid_plan' });
          await saveRun();
          return { committed: false, repair: false, failover: true, error };
        }
        await update('failed', attempt, { code: 'invalid_plan' });
        return { committed: false, repair: false, failover: false, error };
      }
      if (tourPagePhase) {
        signal?.throwIfAborted();
        run.generation = { ...run.generation, ...tourPageRecord(tourPage, attempt) };
        Object.assign(attempt, { state: 'completed', code: 'tour_page_completed' });
        await update('prepared');
        return { committed: true, run };
      }
      if (editorial && run.video) {
        // Verify the actual audio with the pinned voice before committing a plan or rendering frames.
        const { seconds, outroSeconds } = await measureTrendingVideo(run, artifacts, config, template, plan, signal);
        try {
          reviseTrendingDuration(seconds, outroSeconds, count);
        } catch (error) {
          run.generation.trendingMeasured = true;
          return requestEditorialRevision(attempt, error);
        }
      } else if (isSeriesEpisode && !contentPolicy && run.video) {
        const { seconds, outroSeconds } = await measureTrendingVideo(run, artifacts, config, template, plan, signal);
        if (!episodeDurationInRange(seconds, seriesCtx)) {
          const feedback = episodeDurationFeedback(seconds, outroSeconds, planWordCount(plan), seriesCtx);
          run.generation = { ...run.generation, durationFeedback: feedback, ...(legacySlides && { planFeedback: feedback }) };
          const err = new CliError('duration_out_of_range', feedback, { exitCode: 3, retryable: false });
          if (canRepairMore) {
            Object.assign(attempt, { state: 'failed', code: 'duration_out_of_range' });
            await saveRun();
            return { committed: false, repair: true, failover: false, error: err };
          }
          await update('failed', attempt, { code: 'duration_out_of_range' });
          return { committed: false, repair: false, failover: false, error: err };
        }
      } else if (enforceShortDuration && run.video) {
        const { seconds, outroSeconds } = await measureTrendingVideo(run, artifacts, config, template, plan, signal);
        if (!shortDurationInRange(seconds)) {
          const feedback = shortDurationFeedback(seconds, outroSeconds, planWordCount(plan));
          run.generation = { ...run.generation, durationFeedback: feedback, ...(legacySlides && { planFeedback: feedback }) };
          const err = new CliError('duration_out_of_range', feedback, { exitCode: 3, retryable: false });
          if (canRepairMore) {
            Object.assign(attempt, { state: 'failed', code: 'duration_out_of_range' });
            await saveRun();
            return { committed: false, repair: true, failover: false, error: err };
          }
          await update('failed', attempt, { code: 'duration_out_of_range' });
          return { committed: false, repair: false, failover: false, error: err };
        }
      }
      run.artifacts = await artifacts.commit(run, attempt, brandedPlan(run, template, plan));
      await update('completed', attempt);
      return { committed: true, run };
    };
    const storyCompleted = () => emitFrameProgress('frame.story.completed', 'Đã hoàn tất kịch bản Frame, chuyển sang dựng giao diện từng cảnh…');
    const frameChibi = () => Boolean(run.video?.settings?.chibiProfile && template.manifest.renderer?.chibi);
    const comparePresenter = template.frameAi?.design?.presenter === 'compare';
    // Plan and story review of a frame-ai run. The page and UI review phases run in runFrameWave.
    const commitFrameStep = async (text, attempt, canFailoverInvalidPlan, canRepairMore = false) => {
      const state = { pages: {}, feedback: {}, ...structuredClone(run.generation.frameAi ?? {}) };
      try {
        if (frameStep.kind === 'plan') {
          const config = decodeFramePlan(text, template, {
            source: snapshot,
            acceptInvalid: currentRound >= repairRounds,
            policy: framePolicy,
          });
          const violations = pairViolations({ scenes: config.frames });
          if (violations.length) {
            throw Object.assign(new Error(violations.join('\n')), {
              feedback: `\n\nPREVIOUS PLAN FAILED VALIDATION:\n${violations.map((line) => `- ${line}`).join('\n')}\nRewrite the entire JSON.\n`,
            });
          }
          state.config = config;
          delete state.feedback.plan;
        } else {
          try {
            const reviewed = decodeFrameStory(text, state.storyRepair?.config ?? state.config, {
              policy: framePolicy,
              requirePresenterSegments: comparePresenter,
            });
            const issues = pairViolations({ scenes: reviewed.config.frames });
            if (issues.length) throw Object.assign(new Error(issues.join('\n')), { candidate: reviewed.config });
            state.config = reviewed.config;
            state.story = reviewed.status;
          } catch (error) {
            // Legacy keeps the plan when the review answer is unusable but the plan already holds the contract.
            if (validateFrameNarrativeContract(state.config, framePolicy).length || pairViolations({ scenes: state.config.frames }).length) {
              state.storyRepair = { config: error.candidate ?? state.storyRepair?.config ?? state.config, error: error.message.slice(0, 2000) };
              throw error;
            }
            state.story = 'fallback';
            state.storyError = error.message.slice(0, 500);
          }
          delete state.storyRepair;
        }
      } catch (error) {
        if (error.feedback && frameStep.kind === 'plan') state.feedback.plan = error.feedback;
        run.generation = { ...run.generation, frameAi: state };
        if (canRepairMore) {
          Object.assign(attempt, { state: 'failed', code: 'invalid_plan' });
          await saveRun();
          return { committed: false, repair: true, failover: false, error };
        }
        if (canFailoverInvalidPlan) {
          Object.assign(attempt, { state: 'failed', code: 'invalid_plan' });
          await saveRun();
          return { committed: false, repair: false, failover: true, error };
        }
        await update('failed', attempt, { code: 'invalid_plan' });
        return { committed: false, repair: false, failover: false, error };
      }

      // Early TTS duration check right after the final narrative phase (story review, or plan when
      // adFilter skips story) so out-of-range duration is repaired before spending 8-10 AI calls on frame HTML.
      const isFinalFrameNarrativeStep = frameStep.kind === 'story'
        || (frameStep.kind === 'plan' && Boolean(template.frameAi?.adFilter));
      if (isFinalFrameNarrativeStep && !contentPolicy && run.video && (enforceShortDuration || isSeriesEpisode || editorial)) {
        const previewPlan = framePlanFromConfig(state.config);
        const { seconds, outroSeconds } = await measureTrendingVideo(run, artifacts, config, template, previewPlan, signal);
        let durationErr = null;
        let failCode = 'duration_out_of_range';
        if (isSeriesEpisode && !episodeDurationInRange(seconds, seriesCtx)) {
          durationErr = episodeDurationFeedback(seconds, outroSeconds, planWordCount(previewPlan), seriesCtx);
        } else if (editorial && !durationInRange(seconds)) {
          failCode = 'trending_needs_review';
          durationErr = `Video GitHub Trending đo được ${seconds.toFixed(1)} giây (yêu cầu từ 150 đến dưới 180 giây). `
            + `Hãy điều chỉnh độ dài lời đọc (hiện khoảng ${planWordCount(previewPlan)} tiếng) cho khớp khoảng thời lượng.`;
        } else if (enforceShortDuration && !shortDurationInRange(seconds)) {
          durationErr = shortDurationFeedback(seconds, outroSeconds, planWordCount(previewPlan));
        }
        if (durationErr) {
          if (frameStep.kind === 'plan') {
            delete state.config;
            state.feedback.plan = `\n\n[SỬA THỜI LƯỢNG BẢN TRƯỚC]\n${durationErr}\nHãy viết lại toàn bộ JSON kế hoạch với số frame và độ dài lời đọc đạt đúng khung thời lượng yêu cầu.\n`;
          } else {
            delete state.story;
            state.storyRepair = { config: state.config, error: durationErr };
          }
          run.generation = { ...run.generation, frameAi: state, durationFeedback: durationErr };
          const err = new CliError(failCode, durationErr, { exitCode: 3, retryable: false });
          if (canRepairMore) {
            Object.assign(attempt, { state: 'failed', code: failCode });
            await saveRun();
            return { committed: false, repair: true, failover: false, error: err };
          }
          await update('failed', attempt, { code: failCode });
          return { committed: false, repair: false, failover: false, error: err };
        }
        delete run.generation.durationFeedback;
      }

      run.generation = { ...run.generation, frameAi: state };
      Object.assign(attempt, { state: 'completed', code: FRAME_AI_CODES[frameStep.kind] });
      await update('prepared');
      if (frameStep.kind === 'story') storyCompleted();
      return { committed: true, run };
    };
    // A brand can bring a long outro, so the estimate counts it before any voice is paid for.
    const estimateOutro = async () => {
      if (!run.generation.brand) return 0;
      const renderer = { ...template.manifest.renderer, ...run.video?.settings.geometry };
      return await outroFramesFor(run, artifacts, {
        template, renderer, tools: run.video?.settings.tools ?? config.tools, env: mediaEnv(config, run.ai), signal,
      }) / renderer.fps;
    };
    const contentFlow = followsContent && ['plan', 'story', undefined].includes(frameStep?.kind) ? createContentFlow({
      run, artifacts, template, snapshot, signal, editorial, series: isSeriesEpisode ? seriesCtx : null, tempo, repairRounds,
      frameStep, tourPagePhase, visualStyle, comparePresenter, saveRun, update, pageAudit, onStory: storyCompleted,
      estimateOutro: await estimateOutro(),
      measure: (plan) => measureTrendingVideo(run, artifacts, config, template, plan, signal),
    }) : null;
    // Only the fixed path counts Trending revisions across resumes instead of repairing round by round.
    const editorialRounds = editorial && !contentFlow;
    const requestEditorialRevision = async (attempt, error) => {
      run.generation.trendingFeedback = error instanceof TrendingRevision
        ? error.message : `Bản trước chưa hợp lệ theo cấu trúc kịch bản. ${error.message.slice(0, 250)}`;
      await update('failed', attempt, { code: 'trending_revision' });
      return { committed: false, failover: false, error: editorialError() };
    };


    const unknownMessage = `Run ${id} has dispatch_unknown status. Use --resend-unknown to confirm a new attempt.`;

    /**
     * Send one attempt and settle what the Gateway did with it. The sequential stages and the
     * frame wave share these rules and differ only in how they write the run (`persist`).
     * Resolves to { kind: 'text', text }, to { kind: 'failover' } once the attempt failed and a
     * fallback profile may take over, or to { kind: 'stop', error, uncertain, halt } when nothing
     * more may be sent for it. `halt` is false only for a confirmed provider failure, which
     * leaves the other tasks of a wave free to finish.
     */
    const dispatchAttempt = async ({ prompt, profile, token, attempt, canFailover, persist, jitterMs = 0 }) => {
      const gatewayError = (code, message = `Wrapper error: ${code}`, uncertain = false) =>
        new GatewayError(code, message, { uncertain, requestId: attempt.gatewayRunId ?? attempt.requestId });
      const stop = (error, { uncertain = false, halt = true } = {}) => ({ kind: 'stop', error, uncertain, halt });
      let busyRetriesUsed = 0;
      const retryBusy = async (gatewayState) => {
        if (busyRetriesUsed >= policy.busyRetries || signal?.aborted) return false;
        busyRetriesUsed++;
        await persist.note(() => {
          ensureV2();
          attempt.retryCount = (attempt.retryCount ?? 0) + 1;
          if (gatewayState) attempt.gatewayState = gatewayState;
        });
        await sleep(policy.busyRetryDelayMs + (jitterMs ? Math.floor(Math.random() * jitterMs) : 0), signal);
        return true;
      };
      // What a Gateway record decides for this attempt; null leaves the caller to hold it as unknown.
      const settleDecision = async (decision) => {
        if (decision.outcome === 'completed_text') return { kind: 'text', text: decision.text };
        if (decision.outcome === 'busy') {
          if (await retryBusy()) return { kind: 'retry' };
          await persist.settle('failed', { code: 'busy' });
          return stop(gatewayError('busy', 'Gateway busy'));
        }
        if (decision.outcome === 'failover_eligible') {
          if (canFailover(decision.code) && !signal?.aborted) {
            await persist.note(() => { Object.assign(attempt, { state: 'failed', code: decision.code }); });
            return { kind: 'failover' };
          }
          await persist.settle('failed', { code: decision.code });
          return stop(gatewayError(decision.code));
        }
        if (decision.outcome === 'terminal_stop') {
          await persist.settle('failed', { code: decision.code });
          return stop(gatewayError(decision.code));
        }
        return null;
      };

      while (true) {
        let result;
        try {
          result = await gateway({
            prompt,
            profile,
            token,
            signal,
            attemptId: attempt.id,
            correlationId: headerCorrelationId,
            onStarted: (gatewayRunId, accountId) => persist.note(() => {
              recordGatewayRunId(attempt, gatewayRunId);
              recordGatewayAccount(attempt, accountId);
            }),
          });
        } catch (error) {
          if (error?.requestId) recordGatewayRunId(attempt, error.requestId);
          const code = error instanceof GatewayError ? error.code : 'response_lost';
          const knownFailure = error instanceof GatewayError && !error.uncertain;

          if (knownFailure && code === 'busy') {
            if (await retryBusy('busy')) continue;
            await persist.settle('failed', { code: 'busy' });
            return stop(error);
          }
          if (knownFailure && code === 'timeout') {
            ensureV2();
            attempt.gatewayState = 'timeout';
            await persist.settle('dispatch_unknown', { code: 'timeout' });
            return stop(error, { uncertain: true });
          }
          if (knownFailure) {
            if (!CONFIG_STOP_ERRORS.has(code) && canFailover(code) && !signal?.aborted) {
              await persist.note(() => { Object.assign(attempt, { state: 'failed', code }); });
              return { kind: 'failover' };
            }
            await persist.settle('failed', { code });
            return stop(error, { halt: CONFIG_STOP_ERRORS.has(code) });
          }

          // Uncertain / lost response / client timeout -> persist dispatch_unknown first, never auto-failover.
          await persist.settle('dispatch_unknown', { code });
          if (signal?.aborted || profile.transport !== 'ai-cli-wrapper' || typeof gateway.lookupAttempt !== 'function') {
            return stop(error, { uncertain: true });
          }
          const decision = await lookupAndEvaluate(attempt, profile, token);
          const settled = await settleDecision(decision);
          if (settled?.kind === 'retry') continue;
          if (settled) return settled;
          if (decision.outcome === 'hold_unknown' && (decision.code === 'reconcile_pending' || decision.code === 'completed_payload_missing')) {
            await persist.settle('dispatch_unknown', { code: decision.code });
            return stop(gatewayError(decision.code, decision.message, true), { uncertain: true });
          }
          await persist.note();
          return stop(error, { uncertain: true });
        }

        if (result.replay) {
          const decision = await evaluateGatewayRecord(result.attempt, attempt, profile, token);
          const settled = await settleDecision(decision);
          if (settled?.kind === 'retry') continue;
          if (settled) return settled;
          await persist.settle('dispatch_unknown', { code: decision.code });
          return stop(gatewayError(decision.code, decision.message, true), { uncertain: true });
        }
        if (result.accountId) recordGatewayAccount(attempt, result.accountId);
        return { kind: 'text', text: result.text };
      }
    };

    const newAttempt = (profile, size, extra = {}) => {
      const attempt = {
        id: randomUUID(),
        startedAt: new Date().toISOString(),
        ...extra,
        ...size,
        ...(effectiveCorrelationId ? { correlationId: effectiveCorrelationId } : {}),
        ...(profile.profileId ? { profileId: profile.profileId } : {}),
        ...(profile.provider ? { provider: profile.provider } : {}),
      };
      if (effectiveCorrelationId || attempt.resentFromAttemptId || attempt.task) ensureV2();
      fresh.add(attempt);
      return attempt;
    };

    /**
     * Phase 3 (one page per frame) and phase 4 (batched UI review) of a frame-ai run. Every
     * attempt names its task, so an attempt whose outcome is unknown is reconciled into its own
     * frame or batch before anything is sent again. Tasks run on up to `concurrency` workers.
     */
    const runFrameWave = async () => {
      const { kind } = frameStep;
      const frameState = { pages: {}, feedback: {}, ...structuredClone(run.generation.frameAi ?? {}) };
      const { frames } = frameState.config;
      if (kind === 'review' && !frameState.reviewPlan) {
        // Pinned once: a fix changes page sizes, and recomputed batches would shift under a resume.
        frameState.reviewPlan = computeReviewBatches(frames, template.frameAi.pages);
      }
      const items = kind === 'html'
        ? frames.map((frame, index) => ({ key: frame.id, task: { kind, frameId: frame.id }, frame, index }))
        : frameState.reviewPlan.map((frameIds, batchIndex) => ({ key: String(batchIndex), task: { kind, batchIndex }, batchIndex, frameIds }));
      const isDone = (item) => (kind === 'html'
        ? Boolean(frameState.pages?.[item.frame.id]) : Boolean(frameState.reviewBatches?.[item.batchIndex]));
      const itemOf = (task) => (task?.kind === kind
        ? items.find((item) => item.key === String(kind === 'html' ? task.frameId : task.batchIndex)) : undefined);
      const totalCount = items.length;
      const doneCount = () => items.filter(isDone).length;

      const frameAiDir = join(artifacts.runPath(run.id), 'frame-ai');
      const pageFile = (frameId) => join(frameAiDir, `${frameId}.html`);
      await mkdir(frameAiDir, { recursive: true, mode: 0o700 });

      // Workers share run.json: every write goes through one chain.
      let saveChain = Promise.resolve();
      const serializeSave = (mutate) => {
        const op = async () => {
          mutate?.();
          run.generation = { ...run.generation, frameAi: frameState };
          await saveRun();
          syncHistory(run, { releaseOnVerifiedPreEffectFailure });
        };
        const next = saveChain.then(op, op);
        saveChain = next.catch(() => {});
        return next;
      };
      const wavePersist = (attempt) => ({
        note: (mutate) => serializeSave(mutate),
        settle: (state, info) => serializeSave(() => { Object.assign(attempt, info, { state }); }),
      });

      const browserExecutable = run.video?.settings.tools?.browserBin
        ?? await findBrowser(config.env ?? process.env).catch(() => null);
      const auditSession = createFrameAuditSession({ browserExecutable });
      const audit = { browserExecutable, chibi: frameChibi(), session: auditSession };

      /** Validate an answer and checkpoint it under the task of `item`. */
      const commitItemOutput = async (item, attempt, text) => {
        try {
          if (kind === 'html') {
            const html = await decodeFrameHtml(text, template, item.frame, { audit });
            signal?.throwIfAborted();
            await atomicWrite(pageFile(item.frame.id), html);
            const pageHash = sha256(html);
            await serializeSave(() => {
              frameState.pages[item.frame.id] = { sha256: pageHash, attemptId: attempt.id };
              delete frameState.feedback[item.frame.id];
              Object.assign(attempt, { state: 'completed', code: FRAME_AI_CODES.html });
            });
            emitFrameProgress('frame.html', `Đã dựng ${doneCount()}/${totalCount} cảnh (${item.frame.id})…`);
            return { done: true };
          }
          const fixes = await decodeFrameUiReview(text, template, frameState.config, { audit, allowedIds: item.frameIds });
          signal?.throwIfAborted();
          const written = [];
          for (const { id: fixId, html } of fixes) {
            await atomicWrite(pageFile(fixId), html);
            written.push({ id: fixId, sha256: sha256(html) });
          }
          await serializeSave(() => {
            for (const { id: fixId, sha256: hash } of written) {
              frameState.pages[fixId] = { sha256: hash, attemptId: attempt.id };
            }
            frameState.reviewBatches = {
              ...(frameState.reviewBatches ?? {}),
              [item.batchIndex]: { fixes: fixes.length, attemptId: attempt.id },
            };
            frameState.reviewed = {
              fixes: Object.values(frameState.reviewBatches).reduce((sum, b) => sum + (b.fixes ?? 0), 0),
            };
            Object.assign(attempt, { state: 'completed', code: FRAME_AI_CODES.reviewBatch });
          });
          emitFrameProgress('frame.review', `Đã rà soát UI ${doneCount()}/${totalCount} đợt…`);
          return { done: true };
        } catch (error) {
          if (signal?.aborted) throw error;
          await serializeSave(() => {
            // Legacy adds each rejected answer's feedback to the next prompt of the same frame.
            if (error.feedback && kind === 'html') {
              frameState.feedback[item.frame.id] = `${frameState.feedback[item.frame.id] ?? ''}${error.feedback}`.slice(-8000);
            }
            Object.assign(attempt, { state: 'failed', code: 'invalid_plan' });
          });
          return { done: false, error };
        }
      };

      // The narration is final once the story review passed, so voice and captions are prepared while
      // the pages are generated. It only fills the checkpoints the render reads; a failure here is
      // reported by the render itself.
      const warmupAbort = new AbortController();
      const mediaWarmup = kind === 'html' && run.video
        ? resumeVideo(run, artifacts, config, {
          signal: signal ? AbortSignal.any([signal, warmupAbort.signal]) : warmupAbort.signal,
          voiceOnly: true,
          plan: framePlanFromConfig(frameState.config),
        }).catch(() => {})
        : null;
      let waveSettled = false;
      try {
        // 1. Attempts an earlier invocation left without a known outcome.
        const resentIds = new Set((run.operatorDecisions ?? [])
          .filter(({ action }) => action === 'resend_unknown').map(({ previousAttemptId }) => previousAttemptId));
        const open = run.attempts.filter((attempt) =>
          (attempt.state === 'dispatch_unknown' || attempt.state === 'dispatching') && !resentIds.has(attempt.id));
        const resendFor = new Map();
        let untaskedResend;
        if (open.length && resendUnknown) {
          await serializeSave(() => {
            ensureV2();
            run.operatorDecisions ??= [];
            for (const attempt of open) {
              run.operatorDecisions.push({
                action: 'resend_unknown',
                previousAttemptId: attempt.id,
                at: new Date().toISOString(),
                previousState: run.state,
                ...(attempt.code ? { previousCode: attempt.code } : {}),
                ...(effectiveCorrelationId ? { correlationId: effectiveCorrelationId } : {}),
              });
              const item = itemOf(attempt.task);
              if (item) resendFor.set(item.key, attempt.id);
              else untaskedResend = attempt.id;
            }
          });
        } else if (open.length) {
          const held = [];
          for (const attempt of open) {
            const item = itemOf(attempt.task);
            const profile = candidates[findCandidateIndex(candidates, attempt)];
            let token;
            try {
              token = tokenFor(profile, config.env);
            } catch {
              token = undefined;
            }
            // An attempt from before tasks were recorded cannot be matched to a frame.
            if (!item || token === undefined) {
              held.push({ attempt });
              continue;
            }
            const decision = await lookupAndEvaluate(attempt, profile, token);
            fresh.add(attempt);
            if (decision.outcome === 'completed_text') {
              if (isDone(item)) await serializeSave(() => { Object.assign(attempt, { state: 'failed', code: 'superseded' }); });
              else await commitItemOutput(item, attempt, decision.text);
            } else if (['busy', 'failover_eligible', 'terminal_stop'].includes(decision.outcome)) {
              await serializeSave(() => { Object.assign(attempt, { state: 'failed', code: decision.code ?? 'busy' }); });
            } else {
              held.push({ attempt, decision });
            }
          }
          if (held.length) {
            await serializeSave(() => {
              for (const { attempt, decision } of held) {
                Object.assign(attempt, { state: 'dispatch_unknown', ...(decision?.outcome === 'hold_unknown' && decision.code ? { code: decision.code } : {}) });
              }
              run.state = 'dispatch_unknown';
            });
            emit();
            const { attempt, decision } = held.find((entry) => entry.decision?.outcome === 'hold_unknown') ?? held[0];
            if (decision?.outcome === 'hold_unknown') {
              throw new GatewayError(decision.code, decision.message, {
                uncertain: true,
                requestId: attempt.gatewayRunId ?? attempt.requestId,
              });
            }
            throw new Error(unknownMessage);
          }
        }

        validateAnyToken(candidates, config.env);

        // 2. Tasks that still have no checkpoint.
        const pendingItems = items.filter((item) => !isDone(item));
        if (pendingItems.length) {
          const concurrency = pendingItems.length > 1
            ? await resolveFrameConcurrency({ candidates, config, gateway, signal }) : 1;
          const workerCount = Math.min(concurrency, pendingItems.length);
          const taskRounds = repairRounds;

          await serializeSave(() => { run.state = 'dispatching'; });
          emit();
          if (workerCount > 1) {
            emitFrameProgress(`frame.${kind}`, kind === 'html'
              ? `Đang dựng song song ${workerCount} cảnh (${doneCount()}/${totalCount} đã xong, còn ${pendingItems.length} cảnh)…`
              : `Đang rà soát UI song song ${workerCount} đợt (${doneCount()}/${totalCount} đợt đã xong)…`);
          }

          let stopQueue = false;
          let nextCursor = 0;
          const failures = [];

          const executeTask = async (item) => {
            if (workerCount === 1) {
              emitFrameProgress(`frame.${kind}`, kind === 'html'
                ? `Đang dựng giao diện cảnh ${item.index + 1}/${totalCount} (${item.frame.id})…`
                : totalCount > 1
                  ? `Đang rà soát UI khung hình (đợt ${item.batchIndex + 1}/${totalCount})…`
                  : 'Đang rà soát UI toàn bộ khung hình…');
            }
            let taskFailovers = 0;
            let previous = resendFor.get(item.key) ?? untaskedResend;
            untaskedResend = undefined;
            for (let cIndex = 0; cIndex < candidates.length; cIndex++) {
              const profile = candidates[cIndex];
              const hasFallback = cIndex + 1 < candidates.length;
              const canFailover = (code) => hasFallback && taskFailovers < maxFailovers && allowlist.has(code);
              let nextCandidate = false;
              for (let round = 0; round <= taskRounds && !nextCandidate; round++) {
                signal?.throwIfAborted();
                const canRepairMore = round < taskRounds;
                const canFailoverInvalid = !canRepairMore && failoverAfterRepairExhausted && canFailover('invalid_plan');
                const { prompt, ...size } = kind === 'html'
                  ? assembleFrameHtmlPrompt(template, item.frame, {
                    feedback: frameState.feedback?.[item.frame.id] ?? '',
                    chibi: frameChibi(),
                  })
                  : assembleFrameUiReviewPrompt(
                    item.frameIds.map((frameId) => ({ id: frameId, html: template.frameAi.pages.get(frameId) })),
                  );
                const attempt = newAttempt(profile, size, {
                  state: 'dispatching',
                  task: item.task,
                  ...(previous ? { resentFromAttemptId: previous } : {}),
                });
                previous = undefined;

                let token;
                try {
                  token = tokenFor(profile, config.env);
                } catch (error) {
                  await serializeSave(() => {
                    Object.assign(attempt, { state: 'failed', code: 'credential_missing' });
                    run.attempts.push(attempt);
                  });
                  if (canFailover('credential_missing')) {
                    taskFailovers++;
                    nextCandidate = true;
                    continue;
                  }
                  stopQueue = true;
                  return { ok: false, uncertain: false, error };
                }
                await serializeSave(() => { run.attempts.push(attempt); });

                const sent = await dispatchAttempt({
                  prompt, profile, token, attempt, canFailover, persist: wavePersist(attempt), jitterMs: 250,
                });
                if (sent.kind === 'failover') {
                  taskFailovers++;
                  nextCandidate = true;
                  continue;
                }
                if (sent.kind === 'stop') {
                  if (sent.halt) stopQueue = true;
                  return { ok: false, uncertain: sent.uncertain, error: sent.error };
                }
                const out = await commitItemOutput(item, attempt, sent.text);
                if (out.done) return { ok: true };
                if (canRepairMore) continue;
                if (canFailoverInvalid) {
                  taskFailovers++;
                  nextCandidate = true;
                  continue;
                }
                return { ok: false, uncertain: false, error: out.error };
              }
            }
            return { ok: false, uncertain: false, error: new Error('Frame AI task exhausted candidates') };
          };

          const workers = Array.from({ length: workerCount }, async () => {
            while (true) {
              if (stopQueue || signal?.aborted) return;
              const idx = nextCursor++;
              if (idx >= pendingItems.length) return;
              try {
                const res = await executeTask(pendingItems[idx]);
                if (!res.ok) failures.push(res);
              } catch (error) {
                stopQueue = true;
                failures.push({ ok: false, uncertain: false, error });
              }
            }
          });
          await Promise.all(workers);

          if (failures.length > 0) {
            const hasUncertain = failures.some((f) => f.uncertain);
            await serializeSave(() => { run.state = hasUncertain ? 'dispatch_unknown' : 'failed'; });
            emit();
            throw (failures.find((f) => f.uncertain) ?? failures[0]).error;
          }
          signal?.throwIfAborted();
        }
        waveSettled = true;
      } finally {
        await auditSession.close();
        await saveChain;
        // A wave that failed reports now; it does not wait for narration nobody will render yet.
        if (!waveSettled) warmupAbort.abort(new Error('Frame wave stopped'));
        await mediaWarmup;
      }

      if (kind === 'html') {
        await serializeSave(() => { run.state = 'prepared'; });
        emit();
        return run;
      }

      // Every UI review batch is checkpointed -> commit the plan over the reviewed pages.
      const finalAttempt = run.attempts.findLast((attempt) => attempt.state === 'completed' && attempt.task?.kind === 'review')
        ?? run.attempts.at(-1);
      let plan;
      try {
        const pages = new Map(template.frameAi.pages);
        for (const frameId of Object.keys(frameState.pages)) {
          pages.set(frameId, await readBounded(pageFile(frameId), 4_000_000).then(String));
        }
        const effectiveChibi = comparePresenter ? template.presentation?.chibi !== false : frameChibi();
        plan = validateTemplatePlan(
          { ...template, frameAi: { ...template.frameAi, pages } },
          framePlanFromConfig(frameState.config, { chibi: effectiveChibi, pages, comparePresenter }),
          'response',
        );
      } catch (error) {
        // A resume reviews the last batch again, as the sequential flow did.
        delete frameState.reviewBatches?.[items.at(-1).batchIndex];
        run.generation = { ...run.generation, frameAi: frameState };
        await update('failed');
        throw error;
      }
      finalAttempt.code = 'frame_review_completed';
      run.artifacts = await artifacts.commit(run, finalAttempt, brandedPlan(run, template, plan));
      await update('completed', finalAttempt);
      return run;
    };

    let startIndex = 0;
    let initialRoundOverride = null;
    let failoversUsed = 0;
    let reuseAttempt = null;
    let resentFromAttemptId;

    if (frameStep && (frameStep.kind === 'html' || frameStep.kind === 'review')) return runFrameWave();

    if (run.state === 'dispatch_unknown') {
      const lastAttempt = [...run.attempts].reverse().find((entry) => entry.state === 'dispatch_unknown') ?? run.attempts.at(-1);
      if (!resendUnknown) {
        if (lastAttempt) {
          const profileIndex = findCandidateIndex(candidates, lastAttempt);
          const profile = candidates[profileIndex];
          if (profile.transport === 'ai-cli-wrapper' && typeof gateway.lookupAttempt === 'function') {
            let token;
            try {
              token = tokenFor(profile, config.env);
            } catch {
              throw new Error(`Run ${id} has dispatch_unknown status. Use --resend-unknown to confirm a new attempt.`);
            }
            const decision = await lookupAndEvaluate(lastAttempt, profile, token);
            if (decision.outcome === 'completed_text') {
              const canRepairNow = !editorialRounds && repairRounds > 0;
              const hasNext = !canRepairNow && failoverAfterRepairExhausted
                && profileIndex + 1 < candidates.length && failoversUsed < maxFailovers && allowlist.has('invalid_plan');
              const outcome = await commitOrFailPlan(decision.text, lastAttempt, hasNext, canRepairNow);
              if (outcome.committed) return outcome.run;
              if (outcome.repair || outcome.durationRepair) {
                startIndex = profileIndex;
                initialRoundOverride = outcome.repair ? 1 : 0;
              } else if (outcome.failover) {
                failoversUsed++;
                startIndex = profileIndex + 1;
                initialRoundOverride = 0;
              } else if (!editorialRounds || revisionCount() > run.generation.repairAttempts) {
                throw outcome.error;
              }
            } else if (decision.outcome === 'busy') {
              startIndex = profileIndex;
              reuseAttempt = lastAttempt;
            } else if (decision.outcome === 'failover_eligible') {
              if (profileIndex + 1 < candidates.length && failoversUsed < maxFailovers) {
                Object.assign(lastAttempt, { state: 'failed', code: decision.code });
                await saveRun();
                failoversUsed++;
                startIndex = profileIndex + 1;
              } else {
                await update('failed', lastAttempt, { code: decision.code });
                throw new GatewayError(decision.code, `Wrapper error: ${decision.code}`, {
                  uncertain: false,
                  requestId: lastAttempt.gatewayRunId ?? lastAttempt.requestId,
                });
              }
            } else if (decision.outcome === 'terminal_stop') {
              await update('failed', lastAttempt, { code: decision.code });
              throw new GatewayError(decision.code, `Wrapper error: ${decision.code}`, {
                uncertain: false,
                requestId: lastAttempt.gatewayRunId ?? lastAttempt.requestId,
              });
            } else if (decision.outcome === 'hold_unknown') {
              await update('dispatch_unknown', lastAttempt, { code: decision.code });
              throw new GatewayError(decision.code, decision.message, {
                uncertain: true,
                requestId: lastAttempt.gatewayRunId ?? lastAttempt.requestId,
              });
            } else {
              await saveRun();
              throw new Error(`Run ${id} has dispatch_unknown status. Use --resend-unknown to confirm a new attempt.`);
            }
          } else {
            throw new Error(`Run ${id} has dispatch_unknown status. Use --resend-unknown to confirm a new attempt.`);
          }
        } else {
          throw new Error(`Run ${id} has dispatch_unknown status. Use --resend-unknown to confirm a new attempt.`);
        }
      } else if (lastAttempt) {
        ensureV2();
        run.operatorDecisions ??= [];
        run.operatorDecisions.push({
          action: 'resend_unknown',
          previousAttemptId: lastAttempt.id,
          at: new Date().toISOString(),
          previousState: run.state,
          ...(lastAttempt.code ? { previousCode: lastAttempt.code } : {}),
          ...(effectiveCorrelationId ? { correlationId: effectiveCorrelationId } : {}),
        });
        resentFromAttemptId = lastAttempt.id;
        await saveRun();
      }
    } else if (run.state === 'failed') {
      const lastAttempt = run.attempts.at(-1);
      if (lastAttempt?.code === 'busy') {
        const profileIndex = findCandidateIndex(candidates, lastAttempt);
        const profile = candidates[profileIndex];
        if (profile.transport === 'ai-cli-wrapper') {
          startIndex = profileIndex;
          reuseAttempt = lastAttempt;
        }
      }
    }

    validateAnyToken(candidates, config.env);

    const firstRound = initialRoundOverride ?? (editorialRounds ? revisionCount() : 0);
    if (editorialRounds && firstRound > run.generation.repairAttempts) throw editorialError();
    candidateLoop: for (let index = startIndex; index < candidates.length; index++) {
      const profile = candidates[index];
      const hasFallback = index + 1 < candidates.length;
      const canFailoverCode = (code) => hasFallback && failoversUsed < maxFailovers && allowlist.has(code);
      const roundStart = index === startIndex ? firstRound : 0;
      for (let round = roundStart; round <= repairRounds; round++) {
        currentRound = round;
        signal?.throwIfAborted();
        const canRepairMore = !editorialRounds && round < repairRounds;
        const canFailoverInvalid = !canRepairMore && failoverAfterRepairExhausted && canFailoverCode('invalid_plan');
        const guidance = editorial ? trendingPrompt(tempo, run.generation.trendingFeedback, snapshot.text, template, { content: contentPolicy, angle: snapshot.angle }) : '';
        const ruleGuidance = sourceGuidance(snapshot, { editorial, feedback: run.generation.compareFeedback });
        const modeGuidance = isSeriesEpisode
          ? episodePromptGuidance(
            { seriesTitle: seriesCtx.seriesTitle, episodeCount: seriesCtx.episodeTotal },
            seriesCtx.episode,
            { tempo, phase: 'script', feedback: run.generation.durationFeedback ?? '', content: contentPolicy },
          )
          : (isLongMode || enforceShortDuration) && !editorial
            ? contentModePromptGuidance({
              contentMode,
              targetMinutes: run.generation.targetMinutes,
              tempo,
              phase: 'script',
              feedback: run.generation.durationFeedback ?? '',
            })
            : '';
        const tourSeriesGuidance = isSeriesEpisode
          ? episodePromptGuidance(
            { seriesTitle: seriesCtx.seriesTitle, episodeCount: seriesCtx.episodeTotal },
            seriesCtx.episode,
            { tempo, phase: 'tour-page' },
          )
          : '';
        const combinedExtraGuidance = [ruleGuidance, modeGuidance, run.generation.trend?.guidance, run.generation.guidance?.text]
          .filter(Boolean).join('\n\n');
        const frameState = run.generation.frameAi ?? {};
        if (frameStep && round === roundStart) {
          if (frameStep.kind === 'plan') emitFrameProgress('frame.plan', 'Đang lập kịch bản và bố cục từng cảnh Frame…');
          else if (frameStep.kind === 'story') emitFrameProgress('frame.story', 'Đang rà soát mạch kể và thời lượng lời đọc…');
        }
        const { onDispatch, size: flowSize, ...assembled } = contentFlow ? await contentFlow.assemble(round) : frameStep?.kind === 'plan'
          ? assembleFramePlanPrompt(snapshot, template, run.generation, {
            feedback: frameState.feedback?.plan ?? '',
            guidance: combinedExtraGuidance,
            editorial: guidance,
            policy: framePolicy,
          })
          : frameStep?.kind === 'story'
            ? assembleFrameStoryPrompt(snapshot, frameState.config, run.generation, {
              repair: frameState.storyRepair,
              policy: framePolicy,
              guidance: combinedExtraGuidance,
              editorial,
            })
            : tourPagePhase
          ? assembleTourPagePrompt(snapshot, template, run.generation, round > 0, {
            theme: run.generation.tourTheme ?? template.manifest.tourTheme,
            chibi: Boolean(run.video?.settings?.chibiProfile),
            violations: run.generation.tourPageFeedback?.violations,
            error: run.generation.tourPageFeedback?.message,
            contentMode,
            targetMinutes: run.generation.targetMinutes,
            tempo,
            seriesGuidance: tourSeriesGuidance,
            guidance: ruleGuidance,
            style: visualStyle?.tokens,
          })
          : assemblePrompt(snapshot, template, run.generation, round > 0, guidance, combinedExtraGuidance);
        const { prompt, window: _window, sections: _sections, ...plainSize } = assembled;
        const size = flowSize ?? plainSize;

        let token;
        let attempt;
        if (reuseAttempt) {
          attempt = reuseAttempt;
          reuseAttempt = null;
          ensureV2();
          attempt.retryCount = (attempt.retryCount ?? 0) + 1;
          token = tokenFor(profile, config.env);
          onDispatch?.(attempt);
          await update('dispatching', attempt);
        } else {
          attempt = newAttempt(profile, size, resentFromAttemptId ? { resentFromAttemptId } : {});
          resentFromAttemptId = undefined;
          try {
            token = tokenFor(profile, config.env);
          } catch (error) {
            run.attempts.push(attempt);
            if (canFailoverCode('credential_missing')) {
              Object.assign(attempt, { state: 'failed', code: 'credential_missing' });
              await saveRun();
              failoversUsed++;
              continue;
            }
            await update('failed', attempt, { code: 'credential_missing' });
            throw error;
          }
          run.attempts.push(attempt);
          onDispatch?.(attempt);
          await update('dispatching', attempt);
        }

        const sent = await dispatchAttempt({
          prompt, profile, token, attempt, canFailover: canFailoverCode, persist: {
            note: async (mutate) => {
              mutate?.();
              await saveRun();
            },
            settle: (state, info) => update(state, attempt, info),
          },
        });
        if (sent.kind === 'failover') {
          failoversUsed++;
          continue candidateLoop;
        }
        if (sent.kind === 'stop') throw sent.error;
        const outcome = await commitOrFailPlan(sent.text, attempt, canFailoverInvalid, canRepairMore);
        if (outcome.committed) return outcome.run;
        if (outcome.repair) continue;
        if (outcome.durationRepair) {
          round = -1; // A duration repair starts over with its own content repairs.
          continue;
        }
        if (outcome.failover) {
          failoversUsed++;
          continue candidateLoop;
        }
        if (contentFlow || round === repairRounds) throw outcome.error;
      }
    }
  }

  async function resume(id, options = {}) {
    try {
      await artifacts.load(id);
      return await artifacts.lock(id, async () => {
        const stored = await artifacts.load(id);
        if (stored.state === 'cleaned' && !stored.artifacts) {
          throw new CliError('content_unavailable', 'Content has been purged', { exitCode: 3 });
        }
        const pin = await readBounded(join(artifacts.runPath(id), 'studio-profile.json'), 1024)
          .catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (pin && !(await studioProfile(config, JSON.parse(pin))).valid) {
          throw new CliError('profile_unavailable', 'Pinned profile dependency unavailable');
        }
        const run = await runGeneration(stored, options);
        const finalRun = run.video ? await resumeVideo(run, artifacts, config, options) : run;
        syncHistory(finalRun, options);
        return finalRun;
      }, { signal: options.signal });
    } catch (error) {
      error.runId = id;
      throw error;
    }
  }

  async function readContent(id) {
    const run = await artifacts.tryLoad(id);
    if (!run) throw new CliError('not_found', 'Run not found', { exitCode: 3 });
    if (!run.artifacts || !await artifacts.committed(run)) {
      throw new CliError('content_unavailable', 'The run has no committed draft', { exitCode: 3 });
    }
    const { template, source: snapshot } = await artifacts.snapshots(run);
    const bytes = await readBounded(join(artifacts.runPath(id), 'generation', 'plan.json'), 4_000_000);
    if (sha256(bytes) !== run.artifacts['plan.json']) throw new Error('Plan hash mismatch');
    const plan = validateTemplatePlan(template, JSON.parse(bytes), 'content plan');
    return { run, template, snapshot, plan };
  }

  async function readVerifiedCheckpointJson(runDir, kind, checkpointMeta, filename) {
    if (!checkpointMeta || !/^[a-f0-9]{64}$/.test(checkpointMeta.key)) return null;
    const expectedHash = checkpointMeta.hashes?.[filename];
    if (!/^[a-f0-9]{64}$/.test(expectedHash)) return null;
    try {
      const root = await realpath(runDir);
      const dir = join(root, 'media', `${kind}-${checkpointMeta.key}`);
      if (await realpath(dir) !== dir || !isWithin(root, dir)) return null;
      const filePath = join(dir, filename);
      if (!(await lstat(filePath)).isFile()) return null;
      const bytes = await readBounded(filePath, 4_000_000);
      if (sha256(bytes) !== expectedHash) return null;
      return JSON.parse(bytes);
    } catch {
      return null;
    }
  }

  async function inspectContent(id) {
    const existingRun = await artifacts.tryLoad(id);
    if (!existingRun) throw new CliError('not_found', 'Run not found', { exitCode: 3 });
    if ((!existingRun.artifacts || !await artifacts.committed(existingRun)) && existingRun.generation?.frameAi?.config) {
      const { source: snapshot } = await artifacts.snapshots(existingRun);
      const { kind, sourceKey, sourceHash, text, provenance } = snapshot;
      return {
        schemaVersion: 1,
        runId: id,
        preview: true,
        ...(existingRun.lineage?.parentRunId && existingRun.lineage.parentRunId !== id
          ? { parentRunId: existingRun.lineage.parentRunId } : {}),
        source: {
          kind, sourceKey, sourceHash, text,
          ...(provenance && { provenance: {
            url: provenance.url, finalUrl: provenance.finalUrl, name: provenance.name,
          } }),
        },
        plan: framePlanFromConfig(existingRun.generation.frameAi.config),
        planSha256: null,
        capabilities: {
          reviseDraft: false,
          regenerateDraft: false,
          prepareVoice: false,
          purgeContent: false,
          captions: ['disabled', 'segment',
            ...(config.tools.whisperBin && config.captions?.modelPath ? ['word'] : [])],
        },
      };
    }
    const { run, template, snapshot, plan } = await readContent(id);
    const slide = template.manifest.outputSchema === 'slide-plan/v1';
    const { kind, sourceKey, sourceHash, text, provenance } = snapshot;
    const runDir = artifacts.runPath(id);
    const voice = run.video?.checkpoints?.voice;
    const captionCp = run.video?.checkpoints?.captions;
    const timing = voice ? await readVerifiedCheckpointJson(runDir, 'voice', voice, 'timing.json') : null;
    const captionsData = captionCp ? await readVerifiedCheckpointJson(runDir, 'captions', captionCp, 'captions.json') : null;
    const sampleRate = Number.isInteger(timing?.sampleRate) && timing.sampleRate > 0 ? timing.sampleRate : 48000;
    const durationSeconds = Number.isInteger(timing?.totalFrames) && Number.isFinite(timing?.fps) && timing.fps > 0
      ? Number((timing.totalFrames / timing.fps).toFixed(2))
      : undefined;
    const captions = captionsData && Array.isArray(captionsData.cues)
      ? {
        key: captionCp.key,
        mode: captionsData.mode,
        language: captionsData.language,
        accuracy: captionsData.accuracy,
        sampleRate,
        ...(durationSeconds !== undefined && { durationSeconds }),
        cues: captionsData.cues,
      }
      : undefined;
    return {
      schemaVersion: 1,
      runId: id,
      ...(run.lineage?.parentRunId && run.lineage.parentRunId !== id
        ? { parentRunId: run.lineage.parentRunId } : {}),
      source: {
        kind, sourceKey, sourceHash, text,
        ...(provenance && { provenance: {
          url: provenance.url, finalUrl: provenance.finalUrl, name: provenance.name,
        } }),
      },
      plan,
      planSha256: run.artifacts['plan.json'],
      ...(voice && { voice: { key: voice.key, sha256: voice.hashes['audio.wav'] } }),
      ...(captions && { captions }),
      capabilities: {
        reviseDraft: slide,
        regenerateDraft: slide,
        prepareVoice: slide && Boolean(template.manifest.renderer),
        purgeContent: slide && canPurgeContent(run),
        captions: ['disabled', 'segment',
          ...(config.tools.whisperBin && config.captions?.modelPath ? ['word'] : [])],
      },
    };
  }

  async function previewVoice(id, key, { signal } = {}) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new CliError('invalid_arguments', 'Invalid voice key', { exitCode: 2 });
    const existing = await artifacts.tryLoad(id);
    if (!existing) throw new CliError('not_found', 'Run not found', { exitCode: 3 });
    try {
      const run = await artifacts.load(id);
      if (!run.artifacts) throw new Error('Draft unavailable');
      const root = await realpath(artifacts.runPath(id));
      const dir = join(root, 'media', `voice-${key}`);
      if (await realpath(dir) !== dir || !isWithin(root, dir)) throw new Error('Invalid voice checkpoint directory');
      const path = join(dir, 'audio.wav');
      const receiptPath = join(dir, 'commit.json');
      if (!(await lstat(receiptPath)).isFile()) throw new Error('Invalid voice receipt');
      const info = await lstat(path);
      const receipt = JSON.parse(await readBounded(receiptPath, 256_000));
      const digest = receipt.hashes?.['audio.wav'];
      if (!info.isFile() || receipt.key !== key || !/^[a-f0-9]{64}$/.test(digest)
        || await hashFile(path, signal) !== digest) throw new Error('Invalid voice checkpoint');
      return { runId: id, voice: { key, sha256: digest, bytes: info.size, path } };
    } catch (error) {
      signal?.throwIfAborted();
      throw new CliError('voice_unavailable', 'The requested voice checkpoint is unavailable', { exitCode: 3 });
    }
  }

  async function forkDraft(parentRunId, input, options) {
    await artifacts.load(parentRunId);
    const { run: parent, template, snapshot, plan } = await artifacts.lock(parentRunId, () => readContent(parentRunId));
    if (template.manifest.outputSchema !== 'slide-plan/v1') {
      throw new CliError('content_action_unsupported', 'Draft editing and regeneration require a Slide template', {
        exitCode: 3,
      });
    }
    const language = plan.narration.language;
    const request = { source: { kind: 'snapshot', value: parentRunId }, language };
    const forkOptions = {
      ...options,
      workflowScope: parent.workflowScope,
      dedupPolicy: parent.dedupPolicy,
      sourceKey: parent.sourceKey,
      parentRunId,
      rerender: true,
      rerenderReason: input === undefined ? 'regenerate_draft' : 'revise_draft',
    };
    // A draft of a run with a duration record keeps its policy, tempo and content mode.
    const parentRecord = parent.generation.durationPolicy;
    const { explicitContentMode, targetMinutes } = parent.generation;
    const inherited = parentRecord && {
      durationPolicy: parentRecord.policy, tempo: narrationTempo(parent),
      ...(explicitContentMode !== undefined && { contentMode: explicitContentMode }),
      ...(targetMinutes !== undefined && { targetMinutes }),
    };
    const visualStyle = await inheritedStyle(artifacts.runPath(parentRunId), parent.generation, { stylesDir });
    if (input === undefined) {
      return start(request, {
        ...forkOptions, visualStyle, trend: parent.generation.trend, pinnedGuidance: parent.generation.guidance,
        ...(parent.generation.brand && { brand: await readBrandSnapshot(artifacts.runPath(parentRunId), parent.generation.brand) }),
        ...(inherited && { videoSettings: inherited }),
      }, false, { template, snapshot });
    }

    const edited = validateTemplatePlan(template, input, 'edited plan');
    if (edited.narration.language !== language) {
      throw new CliError('invalid_arguments', 'Edited draft must retain the narration language', { exitCode: 2 });
    }
    const brand = parent.generation.brand && await readBrandSnapshot(artifacts.runPath(parentRunId), parent.generation.brand);
    const editorial = usesTrendingEditorial(snapshot, template);
    const content = parentRecord?.policy === 'content';
    const tempo = parentRecord ? narrationTempo(parent) : config.tts?.tempo ?? 1;
    if (editorial) validateTrendingPlan(edited, snapshot, tempo, undefined, template, { content });
    const workflowScope = normalizeWorkflowScope(parent.workflowScope ?? config.dedup?.workflowScope);
    const dedupPolicy = normalizeDedupPolicy(parent.dedupPolicy ?? config.dedup?.policy);
    const sourceKey = resolveSourceKey(snapshot, parent.sourceKey);
    const id = options.runId ?? randomUUID();
    const reservation = history?.reserve({
      runId: id,
      requestId: options.commandRequestId ?? null,
      correlationId: options.correlationId ?? null,
      workflowScope,
      dedupPolicy,
      sourceKey,
      sourceHash: resolveSourceHash(snapshot),
      templateId: template.manifest.id,
      templateVersion: template.manifest.version,
      language,
      presentation: dedupPresentation(template, editorial),
      rerender: true,
      rerenderReason: 'revise_draft',
      parentRunId,
      verifiedParent: true,
      passiveDraft: true,
    });
    const lineage = reservation?.lineage ?? {
      parentRunId,
      workflowScope,
      decision: 'intentional_rerender',
      reason: 'revise_draft',
      decidedAt: new Date().toISOString(),
    };
    await artifacts.prepare(snapshot, template, config, async (dir, child) => {
      const attempt = { id: randomUUID(), state: 'completed', code: 'imported_plan',
        startedAt: new Date().toISOString(), promptChars: 0, promptBytes: 0, omittedSourceChars: 0 };
      child.attempts.push(attempt);
      if (parentRecord) {
        const { contentMode } = parent.generation;
        child.generation = { ...child.generation, tempo, contentMode,
          ...(explicitContentMode !== undefined && { explicitContentMode }), ...(targetMinutes !== undefined && { targetMinutes }),
          durationPolicy: content ? editedDurationRecord(parentRecord, edited, tempo) : { policy: 'fixed' } };
      }
      if (brand) child.generation = { ...child.generation, brand: await pinBrand(dir, brand) };
      if (parent.generation.guidance) child.generation = { ...child.generation, guidance: parent.generation.guidance };
      child.generation = await applyStyle(dir, child.generation, visualStyle);
      child.artifacts = await artifacts.commit(child, attempt, edited, dir);
      child.state = 'completed';
    }, {
      id, commandRequestId: options.commandRequestId, correlationId: options.correlationId,
      sourceKey, workflowScope, dedupPolicy, lineage,
    });
    const child = await artifacts.load(id);
    syncHistory(child, options);
    return child;
  }

  async function start(request, options = {}, video, pinned) {
    if (!pinned) validate('request/v1', request, 'request');
    const studioTargets = options.aiAccountPolicy?.targets;
    const selectedProfiles = options.aiAccountPolicy === undefined
      ? undefined : resolveAiAccountProfiles(config, options.aiAccountPolicy);
    const template = pinned?.template ?? await selectTemplate(request, config);
    if (video) assertTemplateCapability(template, config, { requireVideo: true });
    // An unknown style is refused before the source is fetched. A draft made from a run brings that run's style.
    const visualStyle = options.visualStyle ?? await requestedStyle(template, options.videoSettings?.styleId, { stylesDir });
    if (request.source.kind !== 'snapshot' && !template.manifest.inputs.includes(request.source.kind)) {
      throw new Error('Template does not support the source kind');
    }
    if (!template.manifest.languages.includes(request.language)) throw new Error('Template does not support the content language');
    let snapshot = pinned?.snapshot;
    if (!snapshot && request.source.kind === 'snapshot') {
      snapshot = await source(request.source, options);
      assertTrendingSource(snapshot, template, video);
      if (!template.manifest.inputs.includes(snapshot.kind)) {
        throw new Error('Template does not support the source kind');
      }
    }
    const brand = await requestedBrand(config, options);
    const media = video ? await preflight(config, template, { ...options, brand, language: request.language }) : undefined;
    const configured = selectedProfiles ??
      (config.aiRouting?.candidates?.length ? config.aiRouting.candidates : [config.ai]);
    validateAnyToken(configured, config.env);
    snapshot ??= await source(request.source, options);
    const editorial = usesTrendingEditorial(snapshot, template);
    const trend = options.trend && topicSupport(options.trend, template);
    const guidance = options.pinnedGuidance ?? (options.guidance && guidanceRecord(options.guidance, template));

    const rawContentMode = media?.contentMode ?? options.videoSettings?.contentMode ?? request.contentMode ?? 'short';
    let seriesContext = null;
    let episodeScope = null;
    if (rawContentMode === 'short_series' && (options.seriesId !== undefined || options.episodeIndex !== undefined || request.seriesId !== undefined)) {
      const seriesId = options.seriesId ?? request.seriesId;
      const epIndex = options.episodeIndex ?? request.episodeIndex;
      if (!seriesId || !Number.isInteger(epIndex) || epIndex < 1) {
        throw new CliError('invalid_arguments', 'short_series episode run requires --series-id and integer --episode-index >= 1', {
          exitCode: 2,
          retryable: false,
        });
      }
      const plan = await readSeriesPlan(config.paths.seriesDir, seriesId);
      const episode = plan.episodes.find((ep) => ep.episodeIndex === epIndex);
      if (!episode) {
        throw new CliError('invalid_arguments', `Episode ${epIndex} out of range for series ${seriesId} (1..${plan.episodeCount})`, {
          exitCode: 2,
          retryable: false,
        });
      }
      seriesContext = {
        seriesId: plan.seriesId,
        seriesTitle: plan.seriesTitle,
        episodeIndex: episode.episodeIndex,
        episodeTotal: plan.episodeCount,
        episode,
      };
      episodeScope = episodeScopeKey(plan.seriesId, episode.episodeIndex);
    }

    // A source too thin for the policy is refused before it takes a run, a reservation or an AI call.
    const durationPolicy = media ? media.durationPolicy : options.videoSettings?.durationPolicy;
    if (durationPolicy !== undefined) validateContentModeOptions({ contentMode: rawContentMode, durationPolicy });
    let durationRecord = durationPolicy && { policy: durationPolicy };
    if (durationPolicy === 'content') {
      const sourceType = contentSourceType(snapshot);
      const units = countContentUnits({ sourceType, text: snapshot.text });
      const { applies } = contentBudget({ template, source: snapshot, units, episode: seriesContext?.episode, editorial: editorial && !seriesContext });
      if (applies && sourceType !== 'topic' && !seriesContext && units < MIN_POINTS) throw insufficientContentError(sourceType, units);
      durationRecord = newDurationRecord({ sourceType, units, applies });
    }

    const workflowScope = normalizeWorkflowScope(options.workflowScope ?? config.dedup?.workflowScope);
    const dedupPolicy = episodeScope ? 'default' : normalizeDedupPolicy(options.dedupPolicy ?? config.dedup?.policy);
    const sourceKey = resolveSourceKey(snapshot, options.sourceKey);
    const sourceHash = resolveSourceHash(snapshot);
    const runId = options.runId ?? randomUUID();

    let lineage = null;
    if (history) {
      const reservation = history.reserve({
        runId,
        requestId: options.commandRequestId ?? null,
        correlationId: options.correlationId ?? null,
        workflowScope,
        dedupPolicy,
        sourceKey,
        sourceHash,
        templateId: template.manifest.id,
        templateVersion: template.manifest.version,
        language: request.language,
        presentation: media?.presenter ? { chibi: true, chibiProfileHash: media.presenter.hash }
          : dedupPresentation(template, editorial),
        episodeScope,
        rerender: Boolean(options.rerender),
        rerenderReason: options.rerenderReason ?? null,
        parentRunId: options.parentRunId ?? null,
        verifiedParent: Boolean(pinned),
      });

      if (reservation.skipped) {
        return {
          skipped: true,
          state: 'skipped',
          reason: reservation.reason,
          dedupReason: reservation.reason,
          runId: reservation.holdingRun.runId,
          holdingRunId: reservation.holdingRun.runId,
          holdingStatus: reservation.holdingRun.status,
          workflowScope,
          dedupPolicy,
          sourceKey,
          sourceHash,
          templateId: template.manifest.id,
          templateVersion: template.manifest.version,
          language: request.language,
          ...(reservation.holdingRun.artifactId ? { artifactId: reservation.holdingRun.artifactId } : {}),
          ...(trend?.warnings.length && { warnings: trend.warnings }),
        };
      }

      if (reservation.sameRequest) {
        const existingRun = await artifacts.tryLoad(reservation.holdingRun.runId);
        if (existingRun) {
          if (existingRun.state === 'completed' && (!video || existingRun.video?.state === 'completed')) {
            return existingRun;
          }
          return resume(existingRun.id, options);
        }
      }

      lineage = reservation.lineage ?? null;
    }

    const candidates = selectedProfiles ?? await selectAiCandidates(config, options.signal);
    let id;
    try {
      id = await artifacts.prepare(snapshot, template, config, async (dir, run) => {
        if (options.profileRef) await atomicWrite(join(dir, 'studio-profile.json'), json(options.profileRef));
        const rawMode = media?.contentMode ?? options.videoSettings?.contentMode ?? request.contentMode;
        const explicitMode = media?.explicitContentMode ?? options.videoSettings?.contentMode ?? request.contentMode;
        const modeOpts = validateContentModeOptions({
          contentMode: rawMode,
          targetMinutes: media?.targetMinutes ?? options.videoSettings?.targetMinutes ?? request.targetMinutes,
          maxEpisodes: media?.maxEpisodes ?? options.videoSettings?.maxEpisodes ?? request.maxEpisodes,
        });
        run.generation = {
          ...run.generation,
          contentMode: modeOpts.contentMode,
          ...(explicitMode !== undefined && { explicitContentMode: explicitMode }),
          ...(modeOpts.targetMinutes !== undefined && { targetMinutes: modeOpts.targetMinutes }),
          ...(modeOpts.maxEpisodes !== undefined && { maxEpisodes: modeOpts.maxEpisodes }),
          ...(seriesContext ? { series: seriesContext } : {}),
          ...(!media && { tempo: draftTempo(config, template, {
            videoSettings: options.videoSettings, voiceProfile: options.voiceProfile, language: request.language,
          }) }),
          ...(durationRecord && { durationPolicy: durationRecord }),
          ...(brand && { brand: await pinBrand(dir, withWarnings(brand, template)) }),
        };
        run.generation = await applyStyle(dir, run.generation, visualStyle);
        if (editorial && modeOpts.contentMode !== 'long' && !seriesContext) run.generation = { ...run.generation, repairAttempts: Math.max(2, run.generation.repairAttempts) };
        if (template.manifest.tourTheme) {
          const previous = history?.countTemplateRuns(template.manifest.id, { excludeRunId: runId }) ?? 0;
          run.generation = { ...run.generation, tourTheme: tourThemeFor(template.manifest, previous, { hasCommands: hasCommands(snapshot.text) }) };
        }
        // Legacy gen-config rotates the slide hero skin per video; a GitHub repo video keeps repo-card.
        if (template.manifest.slideStyle && !editorial) {
          const previous = history?.countTemplateRuns(template.manifest.id, { excludeRunId: runId }) ?? 0;
          run.generation = { ...run.generation, slideHero: slideHeroFor(previous) };
        }
        if (media?.mixedProfile) run.generation = { ...run.generation, mixedProfile: media.mixedProfile };
        // Pinned on the run, so a resume sends the same guidance.
        if (trend) run.generation = { ...run.generation, trend };
        if (guidance) run.generation = { ...run.generation, guidance };
        run.ai = {
          ...candidates[0],
          ...(candidates.length > 1 ? { candidates } : {}),
          ...(studioTargets ? {
            failoverAllowlist: [...DEFAULT_FAILOVER_ALLOWLIST, 'account_disabled', 'account_not_found'],
            failoverAfterRepairExhausted: Boolean(config.aiRouting?.failoverAfterRepairExhausted),
            maxFailovers: candidates.length - 1,
          } : {
            ...(config.aiRouting?.failoverAllowlist ? { failoverAllowlist: config.aiRouting.failoverAllowlist } : {}),
            ...(config.aiRouting?.failoverAfterRepairExhausted !== undefined
              ? { failoverAfterRepairExhausted: Boolean(config.aiRouting.failoverAfterRepairExhausted) } : {}),
            ...(config.aiRouting?.maxFailovers !== undefined ? { maxFailovers: config.aiRouting.maxFailovers } : {}),
          }),
          ...(config.aiRouting?.reconcile ? { reconcile: config.aiRouting.reconcile } : {}),
        };
        if (media) {
          run.video = await videoState(media, dir);
          if (seriesContext) {
            run.video.settings = {
              ...run.video.settings,
              series: {
                seriesId: seriesContext.seriesId,
                episodeIndex: seriesContext.episodeIndex,
                episodeTotal: seriesContext.episodeTotal,
              },
            };
          }
        }
      }, {
        id: runId,
        commandRequestId: options.commandRequestId,
        correlationId: options.correlationId,
        sourceKey,
        workflowScope,
        dedupPolicy,
        lineage,
      });
    } catch (error) {
      history?.updateStatus(runId, 'failed', {
        releaseReservation: Boolean(
          options.releaseOnVerifiedPreEffectFailure ?? config.dedup?.releaseOnVerifiedPreEffectFailure,
        ),
        releaseReason: 'prepare_failed',
        ignoreUnsupportedSchema: true,
      });
      throw error;
    }
    history?.updateStatus(id, 'prepared', { ignoreUnsupportedSchema: true });
    await options.onPrepared?.(id);
    options.onEvent?.(validate('event/v1', { type: 'run.state', state: 'prepared', runId: id, at: new Date().toISOString() }));
    return resume(id, options);
  }

  async function render(id, options = {}) {
    try {
      await artifacts.load(id);
      return await artifacts.lock(id, async () => {
        const run = await artifacts.load(id);
        if (run.state === 'cleaned' && !run.artifacts) {
          throw new CliError('content_unavailable', 'Content has been purged', { exitCode: 3 });
        }
        if (!await artifacts.committed(run)) throw new Error('Render requires a committed plan. Resume generation first.');
        const { template, source: snapshot } = await artifacts.snapshots(run);
        assertTrendingSource(snapshot, template, true);
        if (options.voiceOnly && template.manifest.outputSchema !== 'slide-plan/v1') {
          throw new CliError('content_action_unsupported', 'Preparing voice requires a Slide template', { exitCode: 3 });
        }
        const plan = JSON.parse(await readBounded(join(artifacts.runPath(id), 'generation', 'plan.json'), 4_000_000));
        // Preparing a voice ignores the brand.
        if (!options.voiceOnly) assertPinnedBrand(run.generation.brand, await requestedBrand(config, options));
        // Without the setting the run keeps its style; preparing a voice ignores it.
        const visualStyle = options.voiceOnly ? undefined
          : await requestedStyle(template, options.videoSettings?.styleId, { stylesDir, pinned: run.generation });
        const media = await preflight(config, template, {
          ...options,
          brand: run.generation.brand,
          pinnedChibiProfile: run.video?.settings.chibiProfile,
          pinnedMusic: run.video?.settings.backgroundMusic,
          pinnedOverlayLayout: run.video?.settings.overlayLayout,
          language: plan.narration?.language ?? 'vi',
          captionsDisabled: planDisablesCaptions(plan, template),
        });
        if (options.voiceRevision) media.settings.voiceRevision = options.voiceRevision;
        if (media.settings.publishMeta) {
          buildPublishMeta(plan, media.settings.publishMeta);
        }
        return withMediaHostLock(
          { jobId: id, ownerKind: 'render', env: config.env, signal: options.signal },
          async (_lease, lockedSignal) => {
            if (options.voiceOnly) {
              const video = await videoState(media, artifacts.runPath(id));
              return resumeVideo({ ...run, video }, artifacts, config, {
                ...options, signal: lockedSignal, _hostLockHeld: true,
              });
            }
            if (options.rerender) {
              if (run.schemaVersion === 1) run.schemaVersion = 2;
              const now = new Date().toISOString();
              run.operatorDecisions ??= [];
              run.operatorDecisions.push({
                action: 'rerender',
                parentRunId: id,
                reason: options.rerenderReason ?? 'checkpoint_rerender',
                at: now,
                previousState: run.video?.state ?? run.state,
                ...(options.correlationId ? { correlationId: options.correlationId } : {}),
              });
              run.lineage = {
                parentRunId: run.lineage?.parentRunId ?? id,
                workflowScope: run.workflowScope ?? normalizeWorkflowScope(config.dedup?.workflowScope),
                decision: 'checkpoint_rerender',
                reason: options.rerenderReason ?? 'checkpoint_rerender',
                decidedAt: now,
              };
            }
            run.video = await videoState(media, artifacts.runPath(id));
            run.generation = await applyStyle(artifacts.runPath(id), run.generation, visualStyle);
            await artifacts.save(run);
            const finalRun = await resumeVideo(run, artifacts, config, {
              ...options,
              signal: lockedSignal,
              _hostLockHeld: true,
            });
            syncHistory(finalRun, options);
            return finalRun;
          },
        );
      }, { signal: options.signal });
    } catch (error) {
      error.runId = id;
      throw error;
    }
  }

  /**
   * Refuse an `overlayLayout` the template cannot take, before a request ID is reserved for it.
   * `target` is `{ runId }` (the template snapshot of that run) or a template request.
   */
  async function checkOverlayLayout({ runId, ...request }, overlayLayout, brand) {
    if (!overlayLayout) return;
    const run = runId && await artifacts.load(runId);
    const template = run ? (await artifacts.snapshots(run)).template : await selectTemplate(request, config);
    prepareOverlayLayout(template, overlayLayout, { brandLogo: brandLogo(run ? run.generation.brand : brand) });
  }

  /** Refuse an unknown `styleId` before a request ID is reserved for it. `target` is as in checkOverlayLayout. */
  async function checkStyle({ runId, ...request }, styleId) {
    if (styleId === undefined) return;
    const run = runId && await artifacts.load(runId);
    const template = run ? (await artifacts.snapshots(run)).template : await selectTemplate(request, config);
    await requestedStyle(template, styleId, { stylesDir, pinned: run?.generation });
  }

  /** Read and check the brand of a command before its request ID is reserved. With `runId` it must be the run's own. */
  async function checkRequestedBrand({ runId } = {}, options = {}) {
    const brand = await requestedBrand(config, options);
    if (brand && runId) assertPinnedBrand((await artifacts.load(runId)).generation.brand, brand);
    return brand;
  }

  async function renderPlan(input, templateRequest, options = {}) {
    let template = await selectTemplate(templateRequest, config);
    assertTemplateCapability(template, config, { requireVideo: true });
    const visualStyle = await requestedStyle(template, options.videoSettings?.styleId, { stylesDir });
    // A legacy Voice UI frame config with its pages ({ ...frame.config.json, pages: { [frameId]: html } }).
    const imported = template.frameAi && Array.isArray(input?.frames) ? await importFramePages(input, template) : null;
    if (imported) template = { ...template, frameAi: { ...template.frameAi, pages: imported.pages } };
    let plan = imported ? validateTemplatePlan(template, imported.plan, 'plan') : template.tourPages && (input?.mode === 'tour' || Array.isArray(input?.segments))
      ? mapLegacyTourPlan(input, template)
      : template.framePack && !template.frameLibrary && Array.isArray(input?.frames) && !Array.isArray(input?.scenes)
        ? mapLegacyFramePlan(input, template)
        : template.adsPack && isLegacyAdsConfig(input)
          ? mapLegacyAdsPlan(input, template)
          : validateTemplatePlan(template, input, 'plan');
    const brand = await requestedBrand(config, options);
    const media = await preflight(config, template, {
      ...options, brand, language: plan.narration.language, captionsDisabled: planDisablesCaptions(plan, template),
    });
    // Chibi on an imported frame config: each page's data-presenter-target is what the presenter points at.
    if (imported && media.presenter && template.manifest.renderer.chibi) plan = validateTemplatePlan(template, withPresenter(plan, imported.pages), 'plan');
    if (media.settings.publishMeta) {
      buildPublishMeta(plan, media.settings.publishMeta);
    }
    const snapshot = await source({ kind: 'text', value: plan.metadata.title }, options);
    const id = await artifacts.prepare(snapshot, template, config, async (dir, run) => {
      run.video = await videoState(media, dir);
      if (brand) run.generation = { ...run.generation, brand: await pinBrand(dir, withWarnings(brand, template)) };
      run.generation = await applyStyle(dir, run.generation, visualStyle);
      const attempt = { id: randomUUID(), state: 'completed', code: 'imported_plan',
        startedAt: new Date().toISOString(), promptChars: 0, promptBytes: 0, omittedSourceChars: 0 };
      run.attempts.push(attempt);
      if (imported) {
        await mkdir(join(dir, 'frame-ai'), { mode: 0o700 });
        const pages = {};
        for (const [id, html] of imported.pages) {
          await atomicWrite(join(dir, 'frame-ai', `${id}.html`), html);
          pages[id] = { sha256: sha256(html), attemptId: attempt.id };
        }
        run.generation = { ...run.generation, frameAi: { pages, imported: true } };
      }
      run.artifacts = await artifacts.commit(run, attempt, plan, dir);
      run.state = 'completed';
    }, {
      id: options.runId,
      commandRequestId: options.commandRequestId,
      correlationId: options.correlationId,
    });
    await options.onPrepared?.(id);
    return resume(id, options);
  }

  return {
    generate: (request, options = {}) => start(request, options, false),
    run: (request, options = {}) => start(request, options, true),
    inspectContent, previewVoice, forkDraft, render, renderPlan, resume, checkOverlayLayout, checkStyle, checkBrand: checkRequestedBrand,
  };
}
