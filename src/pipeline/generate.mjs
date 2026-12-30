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
import { assemblePrompt, assembleTourPagePrompt, decodePlan, decodeTourPage } from '../services/generation.mjs';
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
import {
  contentModePromptGuidance, planWordCount, shortDurationFeedback,
  shortDurationInRange, validateContentModeOptions,
} from '../services/content-modes.mjs';
import {
  episodeDurationFeedback, episodeDurationInRange, episodePromptGuidance,
  episodeScopeKey, readSeriesPlan,
} from '../services/series-store.mjs';
import { assertTemplateCapability, dedupPresentation, selectTemplate, validateTemplatePlan } from '../services/template.mjs';
import { GatewayError } from '../adapters/ai.mjs';
import { isLegacyAdsConfig, mapLegacyAdsPlan } from '../adapters/legacy/ads-plan.mjs';
import { mapLegacyFramePlan } from '../adapters/legacy/frame-plan.mjs';
import { mapLegacyTourPlan } from '../adapters/legacy/tour-plan.mjs';
import { buildPublishMeta } from '../services/media/artifact-v1.mjs';
import { planDisablesCaptions } from '../services/media/captions.mjs';
import { hashFile } from '../services/media/store.mjs';
import { findBrowser, preflight } from '../services/media/settings.mjs';
import {
  normalizeDedupPolicy,
  normalizeWorkflowScope,
  resolveSourceHash,
  resolveSourceKey,
} from '../services/history-store.mjs';
import { measureTrendingVideo, resumeVideo, videoState } from './video.mjs';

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

export function createPipeline(config, { artifacts, source, gateway, history } = {}) {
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
      await artifacts.save(run);
      syncHistory(run, { releaseOnVerifiedPreEffectFailure });
      emit();
    };
    const existing = await artifacts.committed(run);
    if (existing) {
      if (run.state !== 'completed') {
        run.artifacts = existing;
        await update('completed', run.attempts.at(-1));
      }
      return run;
    }
    if (run.state === 'dispatching') {
      await update('dispatch_unknown', run.attempts.at(-1), { code: 'interrupted' });
    }

    const { source: snapshot, template } = await artifacts.snapshots(run);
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
    const isSeriesEpisode = contentMode === 'short_series' && Boolean(seriesCtx);
    const enforceShortDuration = !isLongMode && !isSeriesEpisode && explicitContentMode === 'short';
    const legacySlides = template.manifest.promptFormat === 'legacy-slides';
    const repairRounds = frameRepairs !== undefined ? Math.max(frameRepairs, run.generation.repairAttempts)
      : tourPagePhase || legacySlides || enforceShortDuration || isSeriesEpisode ? Math.max(2, run.generation.repairAttempts) : run.generation.repairAttempts;
    let currentRound = 0;
    const editorial = !isLongMode && !isSeriesEpisode && usesTrendingEditorial(snapshot, template);
    const tempo = run.video?.settings.profile.tempo ?? 1.5;
    const framePolicy = template.frameAi
      ? frameNarrativePolicy({
        contentMode,
        explicitContentMode,
        targetMinutes: run.generation.targetMinutes,
        tempo: run.video?.settings?.profile?.tempo ?? 1.0,
        editorial,
        seriesCtx,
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

    const commitOrFailPlan = async (text, attempt, canFailoverInvalidPlan, canRepairMore = false) => {
      if (frameStep) return commitFrameStep(text, attempt, canFailoverInvalidPlan, canRepairMore);
      let plan;
      let count;
      let html;
      try {
        if (tourPagePhase) {
          html = await decodeTourPage(text, template, {
            theme: run.generation.tourTheme,
            contentMode,
            repo: snapshot.provenance?.repo,
            audit: {
              browserExecutable: run.video?.settings.tools?.browserBin ?? await findBrowser(config.env ?? process.env).catch(() => null),
              chibi: Boolean(run.video?.settings?.chibiProfile),
            },
          });
        }
        else plan = decodePlan(text, template, { repo: snapshot.provenance?.repo });
        if (plan && run.generation.slideHero && !plan.hero) plan = { ...plan, hero: run.generation.slideHero };
        if (editorial) count = validateTrendingPlan(plan, snapshot, tempo, run.generation.trendingMeasured, template);
      } catch (error) {
        if (editorial) return requestEditorialRevision(attempt, error);
        if (legacySlides) run.generation = { ...run.generation, planFeedback: error.message.slice(0, 4000) };
        if (tourPagePhase) {
          run.generation = { ...run.generation, tourPageFeedback: {
            message: error.message.slice(0, 2000), ...(error.details?.violations && { violations: error.details.violations.slice(0, 40) }),
          } };
        }
        if (canRepairMore) {
          Object.assign(attempt, { state: 'failed', code: 'invalid_plan' });
          await artifacts.save(run);
          return { committed: false, repair: true, failover: false, error };
        }
        if (canFailoverInvalidPlan) {
          Object.assign(attempt, { state: 'failed', code: 'invalid_plan' });
          await artifacts.save(run);
          return { committed: false, repair: false, failover: true, error };
        }
        await update('failed', attempt, { code: 'invalid_plan' });
        return { committed: false, repair: false, failover: false, error };
      }
      if (tourPagePhase) {
        signal?.throwIfAborted();
        run.generation = { ...run.generation, tourPage: { html, sha256: sha256(html), attemptId: attempt.id } };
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
      } else if (isSeriesEpisode && run.video) {
        const { seconds, outroSeconds } = await measureTrendingVideo(run, artifacts, config, template, plan, signal);
        if (!episodeDurationInRange(seconds, seriesCtx)) {
          const feedback = episodeDurationFeedback(seconds, outroSeconds, planWordCount(plan), seriesCtx);
          run.generation = { ...run.generation, durationFeedback: feedback, ...(legacySlides && { planFeedback: feedback }) };
          const err = new CliError('duration_out_of_range', feedback, { exitCode: 3, retryable: false });
          if (canRepairMore) {
            Object.assign(attempt, { state: 'failed', code: 'duration_out_of_range' });
            await artifacts.save(run);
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
            await artifacts.save(run);
            return { committed: false, repair: true, failover: false, error: err };
          }
          await update('failed', attempt, { code: 'duration_out_of_range' });
          return { committed: false, repair: false, failover: false, error: err };
        }
      }
      run.artifacts = await artifacts.commit(run, attempt, plan);
      await update('completed', attempt);
      return { committed: true, run };
    };
    const frameAudit = async () => ({
      browserExecutable: run.video?.settings.tools?.browserBin ?? await findBrowser(config.env ?? process.env).catch(() => null),
      chibi: Boolean(run.video?.settings?.chibiProfile && template.manifest.renderer?.chibi),
    });
    const frameChibi = () => Boolean(run.video?.settings?.chibiProfile && template.manifest.renderer?.chibi);
    const comparePresenter = template.frameAi?.design?.presenter === 'compare';
    const commitFrameStep = async (text, attempt, canFailoverInvalidPlan, canRepairMore = false) => {
      const state = { pages: {}, feedback: {}, ...structuredClone(run.generation.frameAi ?? {}) };
      const pageFile = (id) => join(artifacts.runPath(run.id), 'frame-ai', `${id}.html`);
      const writePage = async (id, html) => {
        await mkdir(join(artifacts.runPath(run.id), 'frame-ai'), { recursive: true, mode: 0o700 });
        await atomicWrite(pageFile(id), html);
        state.pages[id] = { sha256: sha256(html), attemptId: attempt.id };
      };
      try {
        if (frameStep.kind === 'plan') {
          state.config = decodeFramePlan(text, template, {
            source: snapshot,
            acceptInvalid: currentRound >= repairRounds,
            policy: framePolicy,
          });
          delete state.feedback.plan;
        } else if (frameStep.kind === 'story') {
          try {
            const reviewed = decodeFrameStory(text, state.storyRepair?.config ?? state.config, {
              policy: framePolicy,
              requirePresenterSegments: comparePresenter,
            });
            state.config = reviewed.config;
            state.story = reviewed.status;
          } catch (error) {
            // Legacy keeps the plan when the review answer is unusable but the plan already holds the contract.
            if (validateFrameNarrativeContract(state.config, framePolicy).length) {
              state.storyRepair = { config: error.candidate ?? state.storyRepair?.config ?? state.config, error: error.message.slice(0, 2000) };
              throw error;
            }
            state.story = 'fallback';
            state.storyError = error.message.slice(0, 500);
          }
          delete state.storyRepair;
        } else if (frameStep.kind === 'html') {
          const { id } = frameStep.frame;
          const html = await decodeFrameHtml(text, template, frameStep.frame, { audit: await frameAudit() });
          signal?.throwIfAborted();
          await writePage(id, html);
          delete state.feedback[id];
        } else {
          const fixes = await decodeFrameUiReview(text, template, state.config, {
            audit: await frameAudit(),
            allowedIds: frameStep.frameIds,
          });
          signal?.throwIfAborted();
          for (const { id, html } of fixes) await writePage(id, html);
          state.reviewBatches = {
            ...(state.reviewBatches ?? {}),
            [frameStep.batchIndex]: { fixes: fixes.length, attemptId: attempt.id },
          };
          state.reviewed = { fixes: Object.values(state.reviewBatches).reduce((sum, b) => sum + (b.fixes ?? 0), 0) };
        }
      } catch (error) {
        if (error.feedback && frameStep.kind === 'plan') state.feedback.plan = error.feedback;
        // Legacy adds each rejected answer's feedback to the next prompt of the same frame.
        if (error.feedback && frameStep.kind === 'html') {
          state.feedback[frameStep.frame.id] = `${state.feedback[frameStep.frame.id] ?? ''}${error.feedback}`.slice(-8000);
        }
        run.generation = { ...run.generation, frameAi: state };
        if (canRepairMore) {
          Object.assign(attempt, { state: 'failed', code: 'invalid_plan' });
          await artifacts.save(run);
          return { committed: false, repair: true, failover: false, error };
        }
        if (canFailoverInvalidPlan) {
          Object.assign(attempt, { state: 'failed', code: 'invalid_plan' });
          await artifacts.save(run);
          return { committed: false, repair: false, failover: true, error };
        }
        await update('failed', attempt, { code: 'invalid_plan' });
        return { committed: false, repair: false, failover: false, error };
      }

      // Early TTS duration check right after story review (outside narrative fallback catch!)
      // so out-of-range duration is repaired before spending 8-10 AI calls generating frame HTML.
      if (frameStep.kind === 'story' && run.video && (enforceShortDuration || isSeriesEpisode || editorial)) {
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
          delete state.story;
          state.storyRepair = { config: state.config, error: durationErr };
          run.generation = { ...run.generation, frameAi: state, durationFeedback: durationErr };
          const err = new CliError(failCode, durationErr, { exitCode: 3, retryable: false });
          if (canRepairMore) {
            Object.assign(attempt, { state: 'failed', code: failCode });
            await artifacts.save(run);
            return { committed: false, repair: true, failover: false, error: err };
          }
          await update('failed', attempt, { code: failCode });
          return { committed: false, repair: false, failover: false, error: err };
        }
      }

      run.generation = { ...run.generation, frameAi: state };
      if (frameStep.kind !== 'review') {
        Object.assign(attempt, { state: 'completed', code: FRAME_AI_CODES[frameStep.kind] });
        await update('prepared');
        if (frameStep.kind === 'story') {
          emitFrameProgress('frame.story.completed', 'Đã hoàn tất kịch bản Frame, chuyển sang dựng giao diện từng cảnh…');
        }
        return { committed: true, run };
      }
      if (frameStep.batchIndex + 1 < frameStep.batchCount) {
        Object.assign(attempt, { state: 'completed', code: FRAME_AI_CODES.reviewBatch });
        await update('prepared');
        return { committed: true, run };
      }
      let plan;
      try {
        // Reviewed pages: the snapshot pages with any UI review fixes written in this step.
        const pages = new Map(template.frameAi.pages);
        for (const id of Object.keys(state.pages)) {
          if (state.pages[id].attemptId === attempt.id) pages.set(id, await readBounded(pageFile(id), 4_000_000).then(String));
        }
        const effectiveChibi = comparePresenter
          ? template.presentation?.chibi !== false
          : frameChibi();
        plan = validateTemplatePlan({ ...template, frameAi: { ...template.frameAi, pages } },
          framePlanFromConfig(state.config, { chibi: effectiveChibi, pages, comparePresenter }), 'response');
      } catch (error) {
        await update('failed', attempt, { code: 'invalid_plan' });
        return { committed: false, failover: false, error };
      }
      attempt.code = 'frame_review_completed';
      run.artifacts = await artifacts.commit(run, attempt, plan);
      await update('completed', attempt);
      return { committed: true, run };
    };
    const requestEditorialRevision = async (attempt, error) => {
      run.generation.trendingFeedback = error instanceof TrendingRevision
        ? error.message : `Bản trước chưa hợp lệ theo cấu trúc kịch bản. ${error.message.slice(0, 250)}`;
      await update('failed', attempt, { code: 'trending_revision' });
      return { committed: false, failover: false, error: editorialError() };
    };

    let startIndex = 0;
    let initialRoundOverride = null;
    let failoversUsed = 0;
    let reuseAttempt = null;
    let resentFromAttemptId;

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
              const canRepairNow = !editorial && repairRounds > 0;
              const hasNext = !canRepairNow && failoverAfterRepairExhausted
                && profileIndex + 1 < candidates.length && failoversUsed < maxFailovers && allowlist.has('invalid_plan');
              const outcome = await commitOrFailPlan(decision.text, lastAttempt, hasNext, canRepairNow);
              if (outcome.committed) return outcome.run;
              if (outcome.repair) {
                startIndex = profileIndex;
                initialRoundOverride = 1;
              } else if (outcome.failover) {
                failoversUsed++;
                startIndex = profileIndex + 1;
                initialRoundOverride = 0;
              } else if (!editorial || revisionCount() > run.generation.repairAttempts) {
                throw outcome.error;
              }
            } else if (decision.outcome === 'busy') {
              startIndex = profileIndex;
              reuseAttempt = lastAttempt;
            } else if (decision.outcome === 'failover_eligible') {
              if (profileIndex + 1 < candidates.length && failoversUsed < maxFailovers) {
                Object.assign(lastAttempt, { state: 'failed', code: decision.code });
                await artifacts.save(run);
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
              await artifacts.save(run);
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
        await artifacts.save(run);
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

    // Parallel execution for Phase 3 (frame.html) and Phase 4 (frame.review batches)
    // when Gateway reports maxParallel > 1 (or CONTENTKIT_FRAME_CONCURRENCY > 1).
    if (frameStep && (frameStep.kind === 'html' || frameStep.kind === 'review')) {
      const frameState = { pages: {}, feedback: {}, ...structuredClone(run.generation.frameAi ?? {}) };
      const pendingItems = frameStep.kind === 'html'
        ? frameState.config.frames
          .map((frame, index) => ({ frame, index, total: frameState.config.frames.length }))
          .filter(({ frame }) => !frameState.pages?.[frame.id])
        : computeReviewBatches(frameState.config.frames, template.frameAi.pages)
          .map((frameIds, batchIndex, all) => ({ batchIndex, batchCount: all.length, frameIds }))
          .filter(({ batchIndex }) => !frameState.reviewBatches?.[batchIndex]);

      if (pendingItems.length > 1) {
        const concurrency = await resolveFrameConcurrency({ candidates, config, gateway, signal });
        if (concurrency > 1) {
          const browserExecutable = run.video?.settings.tools?.browserBin
            ?? await findBrowser(config.env ?? process.env).catch(() => null);
          const auditSession = createFrameAuditSession({ browserExecutable });
          const auditBase = {
            browserExecutable,
            chibi: frameChibi(),
            session: auditSession,
          };
          const frameAiDir = join(artifacts.runPath(run.id), 'frame-ai');
          const pageFile = (frameId) => join(frameAiDir, `${frameId}.html`);
          await mkdir(frameAiDir, { recursive: true, mode: 0o700 });

          let saveChain = Promise.resolve();
          const serializeSave = (mutate) => {
            const op = async () => {
              if (mutate) mutate();
              await artifacts.save(run);
              syncHistory(run, { releaseOnVerifiedPreEffectFailure });
            };
            const next = saveChain.then(op, op);
            saveChain = next.catch(() => {});
            return next;
          };

          const workerCount = Math.min(concurrency, pendingItems.length);
          const totalCount = frameStep.kind === 'html'
            ? frameState.config.frames.length
            : pendingItems[0].batchCount;
          let completedCount = totalCount - pendingItems.length;
          let pendingResentId = resentFromAttemptId;
          resentFromAttemptId = undefined;

          await serializeSave(() => {
            run.generation = { ...run.generation, frameAi: frameState };
            run.state = 'dispatching';
          });
          emit();

          if (frameStep.kind === 'html') {
            emitFrameProgress(
              'frame.html',
              `Đang dựng song song ${workerCount} cảnh (${completedCount}/${totalCount} đã xong, còn ${pendingItems.length} cảnh)…`,
            );
          } else {
            emitFrameProgress(
              'frame.review',
              `Đang rà soát UI song song ${workerCount} đợt (${completedCount}/${totalCount} đợt đã xong)…`,
            );
          }

          let stopQueue = false;
          let nextCursor = 0;
          const failures = [];

          const executeTask = async (item) => {
            const taskRepairRounds = frameStep.kind === 'html' ? Math.max(2, run.generation.repairAttempts) : run.generation.repairAttempts;
            let taskFailovers = 0;
            for (let cIndex = 0; cIndex < candidates.length; cIndex++) {
              const profile = candidates[cIndex];
              const hasFallback = cIndex + 1 < candidates.length;
              const canFailover = (code) => hasFallback && taskFailovers < maxFailovers && allowlist.has(code);
              for (let round = 0; round <= taskRepairRounds; round++) {
                signal?.throwIfAborted();
                const canRepairMore = round < taskRepairRounds;
                const canFailoverInvalid = !canRepairMore && failoverAfterRepairExhausted && canFailover('invalid_plan');
                const { prompt, ...size } = frameStep.kind === 'html'
                  ? assembleFrameHtmlPrompt(template, item.frame, {
                    feedback: frameState.feedback?.[item.frame.id] ?? '',
                    chibi: frameChibi(),
                  })
                  : assembleFrameUiReviewPrompt(
                    item.frameIds.map((frameId) => ({ id: frameId, html: template.frameAi.pages.get(frameId) })),
                  );

                const taskResentId = pendingResentId;
                pendingResentId = undefined;
                const attempt = {
                  id: randomUUID(),
                  startedAt: new Date().toISOString(),
                  state: 'dispatching',
                  ...size,
                  ...(effectiveCorrelationId ? { correlationId: effectiveCorrelationId } : {}),
                  ...(taskResentId ? { resentFromAttemptId: taskResentId } : {}),
                  ...(profile.profileId ? { profileId: profile.profileId } : {}),
                  ...(profile.provider ? { provider: profile.provider } : {}),
                };
                if (effectiveCorrelationId || attempt.resentFromAttemptId) ensureV2();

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
                    break;
                  }
                  stopQueue = true;
                  return { ok: false, uncertain: false, error };
                }

                await serializeSave(() => {
                  run.attempts.push(attempt);
                });

                const commitTaskOutput = async (text) => {
                  try {
                    if (frameStep.kind === 'html') {
                      const html = await decodeFrameHtml(text, template, item.frame, { audit: auditBase });
                      signal?.throwIfAborted();
                      await atomicWrite(pageFile(item.frame.id), html);
                      const pageHash = sha256(html);
                      await serializeSave(() => {
                        frameState.pages[item.frame.id] = { sha256: pageHash, attemptId: attempt.id };
                        delete frameState.feedback[item.frame.id];
                        Object.assign(attempt, { state: 'completed', code: FRAME_AI_CODES.html });
                        run.generation = { ...run.generation, frameAi: frameState };
                      });
                      completedCount++;
                      emitFrameProgress(
                        'frame.html',
                        `Đã dựng ${completedCount}/${totalCount} cảnh (${item.frame.id})…`,
                      );
                      return { done: true };
                    }
                    const fixes = await decodeFrameUiReview(text, template, frameState.config, {
                      audit: auditBase,
                      allowedIds: item.frameIds,
                    });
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
                      run.generation = { ...run.generation, frameAi: frameState };
                    });
                    completedCount++;
                    emitFrameProgress(
                      'frame.review',
                      `Đã rà soát UI ${completedCount}/${totalCount} đợt…`,
                    );
                    return { done: true };
                  } catch (error) {
                    await serializeSave(() => {
                      if (error.feedback && frameStep.kind === 'html') {
                        frameState.feedback[item.frame.id] = `${frameState.feedback[item.frame.id] ?? ''}${error.feedback}`.slice(-8000);
                      }
                      Object.assign(attempt, { state: 'failed', code: 'invalid_plan' });
                      run.generation = { ...run.generation, frameAi: frameState };
                    });
                    if (canRepairMore) return { done: false, repair: true, error };
                    if (canFailoverInvalid) return { done: false, failover: true, error };
                    return { done: false, error };
                  }
                };

                let busyRetriesUsed = 0;
                let moveNextCandidate = false;
                let moveNextRound = false;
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
                      onStarted: async (gatewayRunId, accountId) => {
                        await serializeSave(() => {
                          recordGatewayRunId(attempt, gatewayRunId);
                          recordGatewayAccount(attempt, accountId);
                        });
                      },
                    });
                  } catch (error) {
                    if (error?.requestId) {
                      await serializeSave(() => { recordGatewayRunId(attempt, error.requestId); });
                    }
                    const code = error instanceof GatewayError ? error.code : 'response_lost';
                    const knownFailure = error instanceof GatewayError && !error.uncertain;

                    if (knownFailure && code === 'busy') {
                      if (busyRetriesUsed < policy.busyRetries && !signal?.aborted) {
                        busyRetriesUsed++;
                        await serializeSave(() => {
                          ensureV2();
                          attempt.retryCount = (attempt.retryCount ?? 0) + 1;
                          attempt.gatewayState = 'busy';
                        });
                        const jitterMs = Math.floor(Math.random() * 250);
                        await sleep(policy.busyRetryDelayMs + jitterMs, signal);
                        continue;
                      }
                      await serializeSave(() => { Object.assign(attempt, { state: 'failed', code: 'busy' }); });
                      stopQueue = true;
                      return { ok: false, uncertain: false, error };
                    }

                    if (knownFailure && code === 'timeout') {
                      await serializeSave(() => {
                        ensureV2();
                        attempt.gatewayState = 'timeout';
                        Object.assign(attempt, { state: 'dispatch_unknown', code: 'timeout' });
                      });
                      stopQueue = true;
                      return { ok: false, uncertain: true, error };
                    }

                    if (knownFailure) {
                      await serializeSave(() => { Object.assign(attempt, { state: 'failed', code }); });
                      if (!CONFIG_STOP_ERRORS.has(code) && canFailover(code) && !signal?.aborted) {
                        taskFailovers++;
                        moveNextCandidate = true;
                        break;
                      }
                      if (CONFIG_STOP_ERRORS.has(code)) stopQueue = true;
                      return { ok: false, uncertain: false, error };
                    }

                    // Uncertain failure -> persist dispatch_unknown first, then reconcile via lookupAttempt if available.
                    await serializeSave(() => { Object.assign(attempt, { state: 'dispatch_unknown', code }); });
                    if (signal?.aborted || profile.transport !== 'ai-cli-wrapper' || typeof gateway.lookupAttempt !== 'function') {
                      stopQueue = true;
                      return { ok: false, uncertain: true, error };
                    }
                    const decision = await lookupAndEvaluate(attempt, profile, token);
                    if (decision.outcome === 'completed_text') {
                      const out = await commitTaskOutput(decision.text);
                      if (out.done) return { ok: true };
                      if (out.repair) { moveNextRound = true; break; }
                      if (out.failover) { taskFailovers++; moveNextCandidate = true; break; }
                      return { ok: false, uncertain: false, error: out.error };
                    }
                    if (decision.outcome === 'busy') {
                      if (busyRetriesUsed < policy.busyRetries && !signal?.aborted) {
                        busyRetriesUsed++;
                        await serializeSave(() => {
                          ensureV2();
                          attempt.retryCount = (attempt.retryCount ?? 0) + 1;
                        });
                        await sleep(policy.busyRetryDelayMs + Math.floor(Math.random() * 250), signal);
                        continue;
                      }
                      await serializeSave(() => { Object.assign(attempt, { state: 'failed', code: 'busy' }); });
                      stopQueue = true;
                      return {
                        ok: false,
                        uncertain: false,
                        error: new GatewayError('busy', 'Gateway busy', {
                          uncertain: false,
                          requestId: attempt.gatewayRunId ?? attempt.requestId,
                        }),
                      };
                    }
                    if (decision.outcome === 'failover_eligible') {
                      await serializeSave(() => { Object.assign(attempt, { state: 'failed', code: decision.code }); });
                      if (canFailover(decision.code) && !signal?.aborted) {
                        taskFailovers++;
                        moveNextCandidate = true;
                        break;
                      }
                      stopQueue = true;
                      return {
                        ok: false,
                        uncertain: false,
                        error: new GatewayError(decision.code, `Wrapper error: ${decision.code}`, {
                          uncertain: false,
                          requestId: attempt.gatewayRunId ?? attempt.requestId,
                        }),
                      };
                    }
                    if (decision.outcome === 'terminal_stop') {
                      await serializeSave(() => { Object.assign(attempt, { state: 'failed', code: decision.code }); });
                      stopQueue = true;
                      return {
                        ok: false,
                        uncertain: false,
                        error: new GatewayError(decision.code, `Wrapper error: ${decision.code}`, {
                          uncertain: false,
                          requestId: attempt.gatewayRunId ?? attempt.requestId,
                        }),
                      };
                    }
                    if (decision.outcome === 'hold_unknown' && (decision.code === 'reconcile_pending' || decision.code === 'completed_payload_missing')) {
                      await serializeSave(() => { Object.assign(attempt, { state: 'dispatch_unknown', code: decision.code }); });
                      stopQueue = true;
                      return {
                        ok: false,
                        uncertain: true,
                        error: new GatewayError(decision.code, decision.message, {
                          uncertain: true,
                          requestId: attempt.gatewayRunId ?? attempt.requestId,
                        }),
                      };
                    }
                    await serializeSave();
                    stopQueue = true;
                    return { ok: false, uncertain: true, error };
                  }

                  if (result.replay) {
                    const decision = await evaluateGatewayRecord(result.attempt, attempt, profile, token);
                    if (decision.outcome === 'completed_text') {
                      const out = await commitTaskOutput(decision.text);
                      if (out.done) return { ok: true };
                      if (out.repair) { moveNextRound = true; break; }
                      if (out.failover) { taskFailovers++; moveNextCandidate = true; break; }
                      return { ok: false, uncertain: false, error: out.error };
                    }
                    if (decision.outcome === 'busy') {
                      if (busyRetriesUsed < policy.busyRetries && !signal?.aborted) {
                        busyRetriesUsed++;
                        await serializeSave(() => {
                          ensureV2();
                          attempt.retryCount = (attempt.retryCount ?? 0) + 1;
                        });
                        await sleep(policy.busyRetryDelayMs + Math.floor(Math.random() * 250), signal);
                        continue;
                      }
                      await serializeSave(() => { Object.assign(attempt, { state: 'failed', code: 'busy' }); });
                      stopQueue = true;
                      return {
                        ok: false,
                        uncertain: false,
                        error: new GatewayError('busy', 'Gateway busy', {
                          uncertain: false,
                          requestId: attempt.gatewayRunId ?? attempt.requestId,
                        }),
                      };
                    }
                    if (decision.outcome === 'failover_eligible') {
                      await serializeSave(() => { Object.assign(attempt, { state: 'failed', code: decision.code }); });
                      if (canFailover(decision.code) && !signal?.aborted) {
                        taskFailovers++;
                        moveNextCandidate = true;
                        break;
                      }
                      stopQueue = true;
                      return {
                        ok: false,
                        uncertain: false,
                        error: new GatewayError(decision.code, `Wrapper error: ${decision.code}`, {
                          uncertain: false,
                          requestId: attempt.gatewayRunId ?? attempt.requestId,
                        }),
                      };
                    }
                    if (decision.outcome === 'terminal_stop') {
                      await serializeSave(() => { Object.assign(attempt, { state: 'failed', code: decision.code }); });
                      stopQueue = true;
                      return {
                        ok: false,
                        uncertain: false,
                        error: new GatewayError(decision.code, `Wrapper error: ${decision.code}`, {
                          uncertain: false,
                          requestId: attempt.gatewayRunId ?? attempt.requestId,
                        }),
                      };
                    }
                    await serializeSave(() => { Object.assign(attempt, { state: 'dispatch_unknown', code: decision.code }); });
                    stopQueue = true;
                    return {
                      ok: false,
                      uncertain: true,
                      error: new GatewayError(decision.code, decision.message, {
                        uncertain: true,
                        requestId: attempt.gatewayRunId ?? attempt.requestId,
                      }),
                    };
                  }

                  if (result.accountId) {
                    await serializeSave(() => { recordGatewayAccount(attempt, result.accountId); });
                  }
                  const out = await commitTaskOutput(result.text);
                  if (out.done) return { ok: true };
                  if (out.repair) { moveNextRound = true; break; }
                  if (out.failover) { taskFailovers++; moveNextCandidate = true; break; }
                  return { ok: false, uncertain: false, error: out.error };
                }

                if (moveNextCandidate) break;
                if (moveNextRound) continue;
              }
            }
            return { ok: false, uncertain: false, error: new Error('Frame AI parallel task exhausted candidates') };
          };

          try {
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
          } finally {
            await auditSession.close();
          }

          if (failures.length > 0) {
            const hasUncertain = failures.some((f) => f.uncertain);
            await serializeSave(() => {
              run.state = hasUncertain ? 'dispatch_unknown' : 'failed';
            });
            emit();
            throw failures[0].error;
          }

          if (frameStep.kind === 'html') {
            await serializeSave(() => {
              run.state = 'prepared';
            });
            emit();
            return run;
          }

          // All parallel UI review batches succeeded -> load latest reviewed pages and commit final plan.
          let plan;
          const finalAttempt = run.attempts.at(-1);
          try {
            const pages = new Map(template.frameAi.pages);
            for (const frameId of Object.keys(frameState.pages)) {
              pages.set(frameId, await readBounded(pageFile(frameId), 4_000_000).then(String));
            }
            const effectiveChibi = comparePresenter
              ? template.presentation?.chibi !== false
              : frameChibi();
            plan = validateTemplatePlan(
              { ...template, frameAi: { ...template.frameAi, pages } },
              framePlanFromConfig(frameState.config, { chibi: effectiveChibi, pages, comparePresenter }),
              'response',
            );
          } catch (error) {
            await update('failed');
            throw error;
          }
          finalAttempt.code = 'frame_review_completed';
          run.artifacts = await artifacts.commit(run, finalAttempt, plan);
          await update('completed', finalAttempt);
          return run;
        }
      }
    }

    const firstRound = initialRoundOverride ?? (editorial ? revisionCount() : 0);
    if (editorial && firstRound > run.generation.repairAttempts) throw editorialError();
    candidateLoop: for (let index = startIndex; index < candidates.length; index++) {
      const profile = candidates[index];
      const hasFallback = index + 1 < candidates.length;
      const canFailoverCode = (code) => hasFallback && failoversUsed < maxFailovers && allowlist.has(code);
      const roundStart = index === startIndex ? firstRound : 0;
      for (let round = roundStart; round <= repairRounds; round++) {
        currentRound = round;
        signal?.throwIfAborted();
        const canRepairMore = !editorial && round < repairRounds;
        const canFailoverInvalid = !canRepairMore && failoverAfterRepairExhausted && canFailoverCode('invalid_plan');
        const guidance = editorial ? trendingPrompt(tempo, run.generation.trendingFeedback, snapshot.text) : '';
        const modeGuidance = isSeriesEpisode
          ? episodePromptGuidance(
            { seriesTitle: seriesCtx.seriesTitle, episodeCount: seriesCtx.episodeTotal },
            seriesCtx.episode,
            { tempo, phase: 'script', feedback: run.generation.durationFeedback ?? '' },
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
        const combinedExtraGuidance = [modeGuidance, run.generation.trend?.guidance].filter(Boolean).join('\n\n');
        const frameState = run.generation.frameAi ?? {};
        if (frameStep && round === roundStart) {
          if (frameStep.kind === 'plan') emitFrameProgress('frame.plan', 'Đang lập kịch bản và bố cục từng cảnh Frame…');
          else if (frameStep.kind === 'story') emitFrameProgress('frame.story', 'Đang rà soát mạch kể và thời lượng lời đọc…');
          else if (frameStep.kind === 'html') {
            emitFrameProgress('frame.html', `Đang dựng giao diện cảnh ${frameStep.index + 1}/${frameStep.total} (${frameStep.frame.id})…`);
          } else if (frameStep.kind === 'review') {
            emitFrameProgress('frame.review', frameStep.batchCount > 1
              ? `Đang rà soát UI khung hình (đợt ${frameStep.batchIndex + 1}/${frameStep.batchCount})…`
              : 'Đang rà soát UI toàn bộ khung hình…');
          }
        }
        const { prompt, ...size } = frameStep?.kind === 'plan'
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
            : frameStep?.kind === 'html'
              ? assembleFrameHtmlPrompt(template, frameStep.frame, { feedback: frameState.feedback?.[frameStep.frame.id] ?? '', chibi: frameChibi() })
              : frameStep?.kind === 'review'
                ? assembleFrameUiReviewPrompt(frameStep.frameIds.map((frameId) => ({ id: frameId, html: template.frameAi.pages.get(frameId) })))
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
          })
          : assemblePrompt(snapshot, template, run.generation, round > 0, guidance, combinedExtraGuidance);

        let token;
        let attempt;
        if (reuseAttempt) {
          attempt = reuseAttempt;
          reuseAttempt = null;
          ensureV2();
          attempt.retryCount = (attempt.retryCount ?? 0) + 1;
          token = tokenFor(profile, config.env);
          await update('dispatching', attempt);
        } else {
          attempt = {
            id: randomUUID(), startedAt: new Date().toISOString(), ...size,
            ...(effectiveCorrelationId ? { correlationId: effectiveCorrelationId } : {}),
            ...(resentFromAttemptId ? { resentFromAttemptId } : {}),
            ...(profile.profileId ? { profileId: profile.profileId } : {}),
            ...(profile.provider ? { provider: profile.provider } : {}),
          };
          resentFromAttemptId = undefined;
          if (effectiveCorrelationId || attempt.resentFromAttemptId) ensureV2();
          try {
            token = tokenFor(profile, config.env);
          } catch (error) {
            run.attempts.push(attempt);
            if (canFailoverCode('credential_missing')) {
              Object.assign(attempt, { state: 'failed', code: 'credential_missing' });
              await artifacts.save(run);
              failoversUsed++;
              continue;
            }
            await update('failed', attempt, { code: 'credential_missing' });
            throw error;
          }
          run.attempts.push(attempt);
          await update('dispatching', attempt);
        }

        let busyRetriesUsed = 0;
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
              onStarted: async (gatewayRunId, accountId) => {
                recordGatewayRunId(attempt, gatewayRunId);
                recordGatewayAccount(attempt, accountId);
                await artifacts.save(run);
              },
            });
          } catch (error) {
            if (error?.requestId) recordGatewayRunId(attempt, error.requestId);
            const code = error instanceof GatewayError ? error.code : 'response_lost';
            const knownFailure = error instanceof GatewayError && !error.uncertain;

            if (knownFailure && code === 'busy') {
              if (busyRetriesUsed < policy.busyRetries && !signal?.aborted) {
                busyRetriesUsed++;
                ensureV2();
                attempt.retryCount = (attempt.retryCount ?? 0) + 1;
                attempt.gatewayState = 'busy';
                await artifacts.save(run);
                await sleep(policy.busyRetryDelayMs, signal);
                continue;
              }
              await update('failed', attempt, { code: 'busy' });
              throw error;
            }

            if (knownFailure && code === 'timeout') {
              ensureV2();
              attempt.gatewayState = 'timeout';
              await update('dispatch_unknown', attempt, { code: 'timeout' });
              throw error;
            }

            if (knownFailure) {
              if (!CONFIG_STOP_ERRORS.has(code) && canFailoverCode(code) && !signal?.aborted) {
                Object.assign(attempt, { state: 'failed', code });
                await artifacts.save(run);
                failoversUsed++;
                continue candidateLoop;
              }
              await update('failed', attempt, { code });
              throw error;
            }

            // Uncertain / lost response / client timeout -> persist dispatch_unknown first, never auto-failover.
            await update('dispatch_unknown', attempt, { code });
            if (signal?.aborted || profile.transport !== 'ai-cli-wrapper' || typeof gateway.lookupAttempt !== 'function') {
              throw error;
            }
            const decision = await lookupAndEvaluate(attempt, profile, token);
            if (decision.outcome === 'completed_text') {
              const outcome = await commitOrFailPlan(decision.text, attempt, canFailoverInvalid, canRepairMore);
              if (outcome.committed) return outcome.run;
              if (outcome.repair) break;
              if (outcome.failover) {
                failoversUsed++;
                continue candidateLoop;
              }
              if (round === repairRounds) throw outcome.error;
              break;
            }
            if (decision.outcome === 'busy') {
              if (busyRetriesUsed < policy.busyRetries && !signal?.aborted) {
                busyRetriesUsed++;
                ensureV2();
                attempt.retryCount = (attempt.retryCount ?? 0) + 1;
                await artifacts.save(run);
                await sleep(policy.busyRetryDelayMs, signal);
                continue;
              }
              await update('failed', attempt, { code: 'busy' });
              throw new GatewayError('busy', 'Gateway busy', {
                uncertain: false,
                requestId: attempt.gatewayRunId ?? attempt.requestId,
              });
            }
            if (decision.outcome === 'failover_eligible') {
              if (canFailoverCode(decision.code) && !signal?.aborted) {
                Object.assign(attempt, { state: 'failed', code: decision.code });
                await artifacts.save(run);
                failoversUsed++;
                continue candidateLoop;
              }
              await update('failed', attempt, { code: decision.code });
              throw new GatewayError(decision.code, `Wrapper error: ${decision.code}`, {
                uncertain: false,
                requestId: attempt.gatewayRunId ?? attempt.requestId,
              });
            }
            if (decision.outcome === 'terminal_stop') {
              await update('failed', attempt, { code: decision.code });
              throw new GatewayError(decision.code, `Wrapper error: ${decision.code}`, {
                uncertain: false,
                requestId: attempt.gatewayRunId ?? attempt.requestId,
              });
            }
            if (decision.outcome === 'hold_unknown' && (decision.code === 'reconcile_pending' || decision.code === 'completed_payload_missing')) {
              await update('dispatch_unknown', attempt, { code: decision.code });
              throw new GatewayError(decision.code, decision.message, {
                uncertain: true,
                requestId: attempt.gatewayRunId ?? attempt.requestId,
              });
            }
            await artifacts.save(run);
            throw error;
          }

          if (result.replay) {
            const decision = await evaluateGatewayRecord(result.attempt, attempt, profile, token);
            if (decision.outcome === 'completed_text') {
              const outcome = await commitOrFailPlan(decision.text, attempt, canFailoverInvalid, canRepairMore);
              if (outcome.committed) return outcome.run;
              if (outcome.repair) break;
              if (outcome.failover) {
                failoversUsed++;
                continue candidateLoop;
              }
              if (round === repairRounds) throw outcome.error;
              break;
            }
            if (decision.outcome === 'busy') {
              if (busyRetriesUsed < policy.busyRetries && !signal?.aborted) {
                busyRetriesUsed++;
                ensureV2();
                attempt.retryCount = (attempt.retryCount ?? 0) + 1;
                await artifacts.save(run);
                await sleep(policy.busyRetryDelayMs, signal);
                continue;
              }
              await update('failed', attempt, { code: 'busy' });
              throw new GatewayError('busy', 'Gateway busy', {
                uncertain: false,
                requestId: attempt.gatewayRunId ?? attempt.requestId,
              });
            }
            if (decision.outcome === 'failover_eligible') {
              if (canFailoverCode(decision.code) && !signal?.aborted) {
                Object.assign(attempt, { state: 'failed', code: decision.code });
                await artifacts.save(run);
                failoversUsed++;
                continue candidateLoop;
              }
              await update('failed', attempt, { code: decision.code });
              throw new GatewayError(decision.code, `Wrapper error: ${decision.code}`, {
                uncertain: false,
                requestId: attempt.gatewayRunId ?? attempt.requestId,
              });
            }
            if (decision.outcome === 'terminal_stop') {
              await update('failed', attempt, { code: decision.code });
              throw new GatewayError(decision.code, `Wrapper error: ${decision.code}`, {
                uncertain: false,
                requestId: attempt.gatewayRunId ?? attempt.requestId,
              });
            }
            await update('dispatch_unknown', attempt, { code: decision.code });
            throw new GatewayError(decision.code, decision.message, {
              uncertain: true,
              requestId: attempt.gatewayRunId ?? attempt.requestId,
            });
          }

          recordGatewayAccount(attempt, result.accountId);
          const outcome = await commitOrFailPlan(result.text, attempt, canFailoverInvalid, canRepairMore);
          if (outcome.committed) return outcome.run;
          if (outcome.repair) break;
          if (outcome.failover) {
            failoversUsed++;
            continue candidateLoop;
          }
          if (round === repairRounds) throw outcome.error;
          break;
        }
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
    if (input === undefined) {
      return start(request, { ...forkOptions, trend: parent.generation.trend }, false, { template, snapshot });
    }

    const edited = validateTemplatePlan(template, input, 'edited plan');
    if (edited.narration.language !== language) {
      throw new CliError('invalid_arguments', 'Edited draft must retain the narration language', { exitCode: 2 });
    }
    const editorial = usesTrendingEditorial(snapshot, template);
    if (editorial) validateTrendingPlan(edited, snapshot, config.tts?.tempo ?? 1, undefined, template);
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
    const media = video ? await preflight(config, template, { ...options, language: request.language }) : undefined;
    const configured = selectedProfiles ??
      (config.aiRouting?.candidates?.length ? config.aiRouting.candidates : [config.ai]);
    validateAnyToken(configured, config.env);
    snapshot ??= await source(request.source, options);
    const editorial = usesTrendingEditorial(snapshot, template);
    const trend = options.trend && topicSupport(options.trend, template);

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
        };
        if (editorial && modeOpts.contentMode !== 'long' && !seriesContext) run.generation = { ...run.generation, repairAttempts: Math.max(2, run.generation.repairAttempts) };
        if (template.manifest.tourTheme) {
          const previous = history?.countTemplateRuns(template.manifest.id, { excludeRunId: runId }) ?? 0;
          run.generation = { ...run.generation, tourTheme: tourThemeFor(template.manifest, previous) };
        }
        // Legacy gen-config rotates the slide hero skin per video; a GitHub repo video keeps repo-card.
        if (template.manifest.slideStyle && !editorial) {
          const previous = history?.countTemplateRuns(template.manifest.id, { excludeRunId: runId }) ?? 0;
          run.generation = { ...run.generation, slideHero: slideHeroFor(previous) };
        }
        if (media?.mixedProfile) run.generation = { ...run.generation, mixedProfile: media.mixedProfile };
        // Pinned on the run, so a resume sends the same guidance.
        if (trend) run.generation = { ...run.generation, trend };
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
        const media = await preflight(config, template, {
          ...options,
          pinnedChibiProfile: run.video?.settings.chibiProfile,
          pinnedMusic: run.video?.settings.backgroundMusic,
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

  async function renderPlan(input, templateRequest, options = {}) {
    let template = await selectTemplate(templateRequest, config);
    assertTemplateCapability(template, config, { requireVideo: true });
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
    const media = await preflight(config, template, {
      ...options, language: plan.narration.language, captionsDisabled: planDisablesCaptions(plan, template),
    });
    // Chibi on an imported frame config: each page's data-presenter-target is what the presenter points at.
    if (imported && media.presenter && template.manifest.renderer.chibi) plan = validateTemplatePlan(template, withPresenter(plan, imported.pages), 'plan');
    if (media.settings.publishMeta) {
      buildPublishMeta(plan, media.settings.publishMeta);
    }
    const snapshot = await source({ kind: 'text', value: plan.metadata.title }, options);
    const id = await artifacts.prepare(snapshot, template, config, async (dir, run) => {
      run.video = await videoState(media, dir);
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
    inspectContent, previewVoice, forkDraft, render, renderPlan, resume,
  };
}
