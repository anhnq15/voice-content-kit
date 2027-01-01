// The repair flow of `durationPolicy: content` for one generation stage. It answers the same questions as
// the fixed path of generate.mjs: what to send, and what to do with the answer. The record it keeps in
// run.generation.durationPolicy holds the counters, so a resume never gets extra duration repairs.
import { validate } from '../contracts/index.mjs';
import { planWordCount } from '../services/content-modes.mjs';
import {
  contentBudget, contentDurationFeedback, contentDurationGuidance, contentDurationInRange, contentPlanIssues,
  CONTENT_MAX_SECONDS, CONTENT_MIN_SECONDS, estimateSpeech, inSpeechBand, insufficientContentError,
  MAX_DURATION_REPAIRS, MAX_ESTIMATED_REPAIRS, measurementRecord, MIN_POINTS, planSummary, scriptSecondsPerWord, speechTarget, speechWords,
} from '../services/content-duration.mjs';
import { comparePlanViolations, isComparison, sourceGuidance } from '../services/compare-editorial.mjs';
import { contentFacts, contentSourceType, countContentUnits, matchEvidence, normalizeEvidence } from '../services/content-units.mjs';
import { brandedPlan } from '../services/media/brand-profile.mjs';
import { CliError } from '../services/cli-v1.mjs';
import { assemblePrompt, assembleTourPagePrompt, decodePlan, decodeTourPage, tourPageRecord } from '../services/generation.mjs';
import {
  assembleFramePlanPrompt, assembleFrameStoryPrompt, decodeFramePlan, decodeFrameStory, FRAME_AI_CODES,
  frameHeadline, frameNarrativePolicy, framePlanFromConfig, validateFrameNarrativeContract,
} from '../services/media/frame-ai.mjs';
import { tourHeadline } from '../services/media/generated-tour.mjs';
import { episodePromptGuidance } from '../services/series-store.mjs';
import { trendingPrompt, validateTrendingPlan } from '../services/trending-editorial.mjs';

/**
 * `settle` resolves to { committed, run } when the stage is over (the plan is committed, or the run is
 * prepared for another stage), { repair } for a content repair, { durationRepair } for a duration repair in
 * the same step, { failover }, or { error }.
 */
export function createContentFlow({
  run, artifacts, template, snapshot, signal, editorial, series, tempo, repairRounds, frameStep, tourPagePhase, visualStyle,
  comparePresenter, saveRun, update, estimateOutro = 0, measure, pageAudit, onStory,
}) {
  const record = run.generation.durationPolicy;
  const sourceType = contentSourceType(snapshot);
  const episode = series?.episode;
  const phase = frameStep ? `frame-${frameStep.kind}` : tourPagePhase ? 'tour-page'
    : template.tourTargets && template.cameraPrompt ? 'tour-camera'
      : template.manifest.promptFormat === 'legacy-slides' ? 'slides' : 'scenes';
  const budgetFor = (units) => contentBudget({ template, source: snapshot, units, episode, editorial });
  const policyFor = (points) => frameNarrativePolicy({ tempo, contentPoints: points, secondsPerWord: record.secondsPerWord });
  const frameState = () => ({ pages: {}, feedback: {}, ...structuredClone(run.generation.frameAi ?? {}) });
  const repairsUsed = () => record.repairs.estimated + record.repairs.measured;
  const canRepairDuration = () => repairsUsed() < MAX_DURATION_REPAIRS;
  // Once the voice has measured a script of this run, a guess cannot overrule the next measurement.
  const canEstimate = () => canRepairDuration() && !record.repairs.measured && record.repairs.estimated < MAX_ESTIMATED_REPAIRS;

  // ------------------------------------------------------------ prompts ----

  const guidanceFor = (budget, points) => [
    episode && episodePromptGuidance({ seriesTitle: series.seriesTitle, episodeCount: series.episodeTotal }, episode, { tempo, content: true }),
    sourceGuidance(snapshot, { editorial }),
    contentDurationGuidance({ phase, budget, tempo, sourceType, points, secondsPerWord: record.secondsPerWord,
      // The story review gets its correction through its own repair block.
      feedback: phase === 'frame-story' ? '' : record.feedback }),
    phase !== 'tour-page' && run.generation.trend?.guidance,
    phase !== 'tour-page' && run.generation.guidance?.text,
  ].filter(Boolean).join('\n\n');

  function build(budget, round) {
    const guidance = guidanceFor(budget);
    const editorialText = editorial ? trendingPrompt(tempo, '', snapshot.text, template, { content: true, angle: snapshot.angle }) : '';
    if (phase === 'tour-page') {
      const { tourPageFeedback } = run.generation;
      return assembleTourPagePrompt(snapshot, template, run.generation, round > 0, {
        theme: run.generation.tourTheme ?? template.manifest.tourTheme,
        chibi: Boolean(run.video?.settings?.chibiProfile),
        violations: tourPageFeedback?.violations,
        error: tourPageFeedback?.message,
        seriesGuidance: guidance,
        style: visualStyle?.tokens,
      });
    }
    if (phase === 'frame-plan') {
      return assembleFramePlanPrompt(snapshot, template, run.generation, {
        feedback: run.generation.frameAi?.feedback?.plan ?? '',
        guidance, editorial: editorialText, policy: policyFor(budget.maxPoints),
      });
    }
    // The feedback is part of the guidance, so the format's own correction block stays out.
    return assemblePrompt(snapshot, template, run.generation, false, editorialText, guidance, { content: true });
  }

  /**
   * The prompt states how many points the source window allows, and the window depends on the length of the
   * prompt. Both settle after one or two passes.
   */
  function fit(round) {
    let units = countContentUnits({ sourceType, text: snapshot.text });
    for (let pass = 0; ; pass++) {
      const budget = budgetFor(units);
      const assembled = build(budget, round);
      const found = countContentUnits({ sourceType, text: assembled.window, sections: assembled.sections });
      if (sourceType !== 'topic' && !episode && found < MIN_POINTS) throw insufficientContentError(sourceType, found);
      if (found === units || pass === 4) return { ...assembled, units: found, maxPoints: budget.maxPoints };
      units = found;
    }
  }

  /** { prompt, size, onDispatch }: `onDispatch` notes the source window in the write that sends the attempt. */
  async function assemble(round) {
    if (phase === 'frame-story') {
      const { config, storyRepair } = run.generation.frameAi;
      const points = config.contentPoints.length;
      const { prompt, ...size } = assembleFrameStoryPrompt(snapshot, config, run.generation, {
        repair: storyRepair, policy: policyFor(points), guidance: guidanceFor(budgetFor(record.units), points), editorial,
      });
      return { prompt, size };
    }
    let fitted;
    try {
      fitted = fit(round);
    } catch (error) {
      if (error.details?.reasonCode === 'insufficient_content') await update('failed');
      throw error;
    }
    const { prompt, window, sections, units, maxPoints, ...size } = fitted;
    return { prompt, size, ...(phase !== 'tour-page' && {
      onDispatch: (attempt) => Object.assign(record, { units, maxPoints, window: { attemptId: attempt.id, text: window } }),
    }) };
  }

  /** What the answer of `attempt` is checked against: the window its prompt held. */
  function contextOf(attempt) {
    if (record.window?.attemptId !== attempt.id) {
      const { units, maxPoints, window } = fit(0);
      Object.assign(record, { units, maxPoints, window: { attemptId: attempt.id, text: window } });
    }
    return { budget: { ...budgetFor(record.units), maxPoints: record.maxPoints }, window: record.window.text };
  }

  // ------------------------------------------------------------- record ----

  const settleRecord = (summary, outcome, measured) => Object.assign(record, summary,
    { speechSeconds: null, outroSeconds: null, totalSeconds: null, ...(measured && measurementRecord(measured)), outcome });

  const estimateNote = (plan) => {
    const points = plan?.contentPoints?.length;
    if (!points) return '';
    const seconds = estimateSpeech(plan, tempo);
    // A measured pace is better than an estimated one.
    if (!record.repairs.measured) record.secondsPerWord = scriptSecondsPerWord(plan, seconds);
    return `Độ dài ước tính của bản trước là ${seconds.toFixed(1)} giây cho ${points} ý; ${points} ý cần khoảng ${speechTarget(points)} giây, tức khoảng ${speechWords(speechTarget(points), tempo, record.secondsPerWord)} tiếng.`;
  };

  /** Facts of the source window that no point of the plan cites. */
  function unusedFacts(plan) {
    const { window } = record;
    const spans = (plan.contentPoints ?? []).map(({ evidence }) => evidence && matchEvidence(evidence, window.text, { sourceType }))
      .filter((span) => typeof span === 'object' && span);
    const text = normalizeEvidence(window.text);
    return (contentFacts({ sourceType, text: window.text }) ?? []).filter((fact) => {
      const needle = normalizeEvidence(fact);
      const start = text.indexOf(needle);
      return start < 0 || !spans.some((span) => span.start < start + needle.length && start < span.end);
    }).map((fact) => (['repo', 'digest', 'compare'].includes(sourceType) ? fact.split('\n', 1)[0] : fact));
  }

  /** The next prompt and its word targets use the pace of this script. */
  function feedbackFor(kind, plan, speechSeconds, outroSeconds) {
    record.secondsPerWord = scriptSecondsPerWord(plan, speechSeconds);
    return contentDurationFeedback({
      kind, speechSeconds, outroSeconds, points: plan.contentPoints.length, maxPoints: record.maxPoints, words: planWordCount(plan), tempo,
      facts: unusedFacts(plan),
    });
  }

  // ----------------------------------------------------------- outcomes ----

  const fail = async (attempt, code, error) => {
    await update('failed', attempt, { code });
    return { committed: false, repair: false, failover: false, error };
  };

  /** A rejected answer: a content repair, another provider, the best plan so far, or the end of the run. */
  async function reject(attempt, error, { canFailover, canRepairMore }) {
    if (canRepairMore || canFailover) {
      Object.assign(attempt, { state: 'failed', code: 'invalid_plan' });
      await saveRun();
      return { committed: false, repair: canRepairMore, failover: !canRepairMore, error };
    }
    if (repairsUsed()) return finishWithBest(attempt, error.message);
    return fail(attempt, 'invalid_plan', editorial
      ? new CliError('trending_needs_review', `GitHub Trending cần xem xét lại kịch bản. ${error.message}`, { exitCode: 3 })
      : error);
  }

  /** Keep the plan closest to its own target among those the hard gate accepts. */
  function keepBest(plan, summary, measured, extra) {
    if (!contentDurationInRange(measured.seconds)) return;
    const distance = Math.abs(measured.seconds - measured.outroSeconds - summary.targetSpeechSeconds);
    if (record.best && record.best.distance <= distance) return;
    record.best = { ...(!frameStep && { plan }), summary: { ...summary, units: record.units }, measured, distance, ...extra };
  }

  /** No repair is left: take the kept plan, or fail on length. */
  async function finishWithBest(attempt, reason) {
    const { best } = record;
    if (!best) {
      record.feedback = reason;
      // A resume writes the page again too: other tiles are what changes the length of a Tour.
      if (template.manifest.tourTheme) {
        delete run.generation.tourPage;
        delete run.generation.tourColorFixes;
      }
      return fail(attempt, 'duration_out_of_range', new CliError('duration_out_of_range',
        `Không có bản nào dài từ ${CONTENT_MIN_SECONDS} đến ${CONTENT_MAX_SECONDS} giây sau khi đã sửa. ${reason}`, { exitCode: 3, retryable: false }));
    }
    settleRecord(best.summary, 'accepted_off_target', best.measured);
    if (frameStep) {
      run.generation = { ...run.generation, frameAi: { pages: {}, feedback: {}, config: best.config, story: best.story } };
      delete record.best;
      delete record.feedback;
      Object.assign(attempt, { state: 'completed', code: 'duration_best_kept' });
      await update('prepared');
      onStory?.();
      return { committed: true, run };
    }
    if (best.tourPage) {
      const { tourPage, tourColorFixes } = best;
      run.generation = { ...run.generation, tourPage, ...(tourColorFixes && { tourColorFixes }) };
    }
    return commit(attempt, best.plan, { code: 'duration_best_kept' });
  }

  async function commit(attempt, plan, info = {}) {
    // The record and the page of the plan are on disk before the plan is, so a crash in between is consistent.
    await saveRun();
    run.artifacts = await artifacts.commit(run, attempt, brandedPlan(run, template, plan));
    delete record.best;
    delete record.feedback;
    await update('completed', attempt, info);
    return { committed: true, run };
  }

  /** Count a duration repair. The run is `prepared` in the same write, so a crash cannot count it twice. */
  async function repairDuration(attempt, kind, feedback, { sameStep = true, replan = false } = {}) {
    record.repairs[kind]++;
    if (replan) record.repairs.replans++;
    record.feedback = feedback;
    Object.assign(attempt, { state: 'failed', code: 'duration_out_of_range' });
    await update('prepared');
    return sameStep ? { committed: false, durationRepair: true } : { committed: true, run };
  }

  // ------------------------------------------------------ slides and tours ----

  async function settlePage(text, attempt, options) {
    let page;
    try {
      page = await decodeTourPage(text, template, {
        theme: run.generation.tourTheme, repo: snapshot.provenance?.repo, audit: await pageAudit(), content: true, style: visualStyle?.tokens,
      });
    } catch (error) {
      run.generation = { ...run.generation, tourPageFeedback: {
        message: error.message.slice(0, 2000), ...(error.details?.violations && { violations: error.details.violations.slice(0, 40) }),
      } };
      return reject(attempt, error, options);
    }
    signal?.throwIfAborted();
    run.generation = { ...run.generation, ...tourPageRecord(page, attempt) };
    delete run.generation.tourPageFeedback;
    Object.assign(attempt, { state: 'completed', code: 'tour_page_completed' });
    await update('prepared');
    return { committed: true, run };
  }

  async function settlePlan(text, attempt, options) {
    const { budget, window } = contextOf(attempt);
    const problems = [];
    let plan;
    try {
      plan = decodePlan(text, template, { repo: snapshot.provenance?.repo, content: true });
    } catch (error) {
      problems.push(error.message);
      plan = error.plan;
    }
    if (plan) {
      if (run.generation.slideHero && !plan.hero) plan = { ...plan, hero: run.generation.slideHero };
      problems.push(...contentPlanIssues(plan, {
        budget, window, sourceType,
        ...(template.tourTiles && { headline: tourHeadline(template.tourPages), firstTile: template.tourTiles[0].id }),
      }).map(({ message }) => message));
      if (isComparison(snapshot)) problems.push(...comparePlanViolations(plan, snapshot));
      if (editorial) {
        try {
          validateTrendingPlan(plan, snapshot, tempo, undefined, template, { content: true });
        } catch (error) {
          problems.push(error.message);
        }
      }
    }
    if (problems.length) {
      record.feedback = [...new Set(problems), estimateNote(plan)].filter(Boolean).join('\n').slice(0, 4000);
      return reject(attempt, new Error(record.feedback), options);
    }

    const generatedTour = Boolean(template.manifest.tourTheme);
    const repair = (kind, seconds, outroSeconds) => {
      const feedback = feedbackFor(kind, plan, seconds, outroSeconds);
      if (generatedTour) {
        // A longer or shorter Tour needs other tiles, so the page is written again.
        const { tourPage, tourColorFixes, tourPageFeedback, ...generation } = run.generation;
        run.generation = generation;
      }
      return repairDuration(attempt, kind, feedback, { sameStep: !generatedTour });
    };
    const points = plan.contentPoints.length;
    const summary = planSummary(plan, { budget, tempo });
    const estimated = estimateSpeech(plan, tempo);
    if (!inSpeechBand(estimated, points, estimateOutro) && canEstimate()) return repair('estimated', estimated, estimateOutro);
    if (!run.video) {
      settleRecord(summary, 'not_measured');
      return commit(attempt, plan);
    }
    const measured = await measure(plan);
    const speech = measured.seconds - measured.outroSeconds;
    if (inSpeechBand(speech, points, measured.outroSeconds)) {
      settleRecord(summary, 'on_target', measured);
      return commit(attempt, plan);
    }
    const { tourPage, tourColorFixes } = run.generation;
    keepBest(plan, summary, measured, tourPage && { tourPage, ...(tourColorFixes && { tourColorFixes }) });
    if (canRepairDuration()) return repair('measured', speech, measured.outroSeconds);
    return finishWithBest(attempt, feedbackFor('measured', plan, speech, measured.outroSeconds));
  }

  // ------------------------------------------------------------- AI Frame ----

  /**
   * The plan schema comes first: nothing else reads it before the pages are paid for, and the accepted
   * config is stored, so a field it forbids could never be repaired later.
   */
  function frameIssues(config, { budget, window }) {
    const plan = framePlanFromConfig(config);
    const issues = [];
    try {
      validate('frame-plan/v1', plan, 'plan');
    } catch (error) {
      issues.push(...error.message.replaceAll('/scenes/', '/frames/').split('; ').map((message) => ({ message, soft: false })));
    }
    const readable = (plan.contentPoints === undefined || Array.isArray(plan.contentPoints)) && (plan.contentPoints ?? []).every((point) => point && typeof point === 'object')
      && plan.scenes.every(({ pointIds }) => pointIds === undefined || Array.isArray(pointIds));
    if (readable) issues.push(...contentPlanIssues(plan, { budget, window, sourceType, headline: frameHeadline(config) }));
    if (isComparison(snapshot)) issues.push(...comparePlanViolations({ scenes: config.frames }, snapshot).map((message) => ({ message, soft: false })));
    return issues;
  }

  async function settleFramePlan(text, attempt, options) {
    const context = contextOf(attempt);
    const state = frameState();
    let config;
    let seen;
    try {
      config = decodeFramePlan(text, template, {
        source: snapshot, acceptInvalid: options.round >= repairRounds, policy: policyFor(context.budget.maxPoints),
        check: (candidate) => {
          seen = candidate;
          return frameIssues(candidate, context);
        },
      });
    } catch (error) {
      state.feedback.plan = [error.feedback ?? '', seen ? estimateNote(framePlanFromConfig(seen)) : ''].filter(Boolean).join('\n');
      run.generation = { ...run.generation, frameAi: state };
      return reject(attempt, error, options);
    }
    const plan = framePlanFromConfig(config);
    const estimated = estimateSpeech(plan, tempo);
    if (!inSpeechBand(estimated, plan.contentPoints.length, estimateOutro) && canEstimate()) {
      delete state.feedback.plan;
      run.generation = { ...run.generation, frameAi: state };
      return repairDuration(attempt, 'estimated', feedbackFor('estimated', plan, estimated, estimateOutro));
    }
    delete state.feedback.plan;
    delete record.feedback;
    run.generation = { ...run.generation, frameAi: { ...state, config } };
    Object.assign(attempt, { state: 'completed', code: FRAME_AI_CODES.plan });
    await update('prepared');
    return { committed: true, run };
  }

  async function settleStory(text, attempt, options) {
    const state = frameState();
    const points = state.config.contentPoints.length;
    const policy = policyFor(points);
    const context = { budget: { ...budgetFor(record.units), maxPoints: record.maxPoints }, window: record.window.text };
    const base = state.storyRepair?.config ?? state.config;
    let config;
    let story;
    try {
      const reviewed = decodeFrameStory(text, base, { policy, requirePresenterSegments: comparePresenter });
      const issues = frameIssues(reviewed.config, context);
      if (issues.length) throw Object.assign(new Error(issues.map(({ message }) => message).join('\n')), { candidate: reviewed.config });
      config = reviewed.config;
      story = reviewed.status;
    } catch (error) {
      // An unusable review keeps a plan that already holds every rule, unless its length is what needs the review.
      const { duration = false } = state.storyRepair ?? {};
      if (duration || validateFrameNarrativeContract(state.config, policy).length || frameIssues(state.config, context).length) {
        const candidate = error.candidate ?? base;
        state.storyRepair = {
          config: candidate, ...(duration && { duration }),
          error: [error.message.slice(0, 2000), estimateNote(framePlanFromConfig(candidate))].filter(Boolean).join('\n'),
        };
        run.generation = { ...run.generation, frameAi: state };
        return reject(attempt, error, options);
      }
      config = state.config;
      story = 'fallback';
      state.storyError = error.message.slice(0, 500);
    }
    delete state.storyRepair;
    Object.assign(state, { config, story });

    const plan = framePlanFromConfig(config);
    const summary = planSummary(plan, { budget: context.budget, tempo });
    const backToPlan = (kind, feedback, replan) => {
      run.generation = { ...run.generation, frameAi: { pages: {}, feedback: {} } };
      return repairDuration(attempt, kind, feedback, { sameStep: false, replan });
    };
    const repairStory = (error) => {
      const { story: _story, ...rest } = state;
      run.generation = { ...run.generation, frameAi: { ...rest, storyRepair: { config, error, duration: true } } };
    };
    const estimated = estimateSpeech(plan, tempo);
    if (!inSpeechBand(estimated, points, estimateOutro) && canEstimate() && !record.repairs.replans) {
      return backToPlan('estimated', feedbackFor('estimated', plan, estimated, estimateOutro));
    }
    if (!run.video) {
      settleRecord(summary, 'not_measured');
    } else {
      const measured = await measure(plan);
      const speech = measured.seconds - measured.outroSeconds;
      if (!inSpeechBand(speech, points, measured.outroSeconds)) {
        keepBest(plan, summary, measured, { config, story });
        const short = speech < summary.targetSpeechSeconds;
        const feedback = feedbackFor('measured', plan, speech, measured.outroSeconds);
        if (canRepairDuration() && !short) {
          repairStory(feedback);
          return repairDuration(attempt, 'measured', feedback);
        }
        if (canRepairDuration() && !record.repairs.replans && !record.repairs.estimated) return backToPlan('measured', feedback, true);
        if (!record.best) {
          // A resume gets one new plan and one measurement.
          if (short) run.generation = { ...run.generation, frameAi: { pages: {}, feedback: {} } };
          else repairStory(feedback);
        }
        return finishWithBest(attempt, feedback);
      }
      settleRecord(summary, 'on_target', measured);
    }
    delete record.best;
    delete record.feedback;
    run.generation = { ...run.generation, frameAi: state };
    Object.assign(attempt, { state: 'completed', code: FRAME_AI_CODES.story });
    await update('prepared');
    onStory?.();
    return { committed: true, run };
  }

  const settle = phase === 'frame-plan' ? settleFramePlan : phase === 'frame-story' ? settleStory
    : phase === 'tour-page' ? settlePage : settlePlan;
  return { assemble, settle };
}
