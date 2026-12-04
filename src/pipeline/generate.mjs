import { randomUUID } from 'node:crypto';
import { validate, validatePlan } from '../contracts/index.mjs';
import { tokenFor } from '../config/index.mjs';
import { assemblePrompt, decodePlan } from '../services/generation.mjs';
import { selectTemplate } from '../services/template.mjs';
import { GatewayError } from '../adapters/ai.mjs';
import { preflight } from '../services/media/settings.mjs';
import { resumeVideo, videoState } from './video.mjs';

export function createPipeline(config, { artifacts, source, gateway }) {
  async function runGeneration(run, { signal, onEvent, resendUnknown = false } = {}) {
    const { id } = run;
    const emit = () => {
      const event = validate('event/v1', { type: 'run.state', state: run.state, runId: id, at: run.updatedAt });
      onEvent?.(event);
    };
    const update = async (state, attempt, info = {}) => {
      if (attempt) Object.assign(attempt, info, { state });
      run.state = state;
      await artifacts.save(run);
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
    if (run.state === 'dispatch_unknown' && !resendUnknown) {
      throw new Error(`Run ${id} has dispatch_unknown status. Use --resend-unknown to confirm a new attempt.`);
    }
    const { source: snapshot, template } = await artifacts.snapshots(run);
    const token = tokenFor(run.ai, config.env);

    for (let round = 0; round <= run.generation.repairAttempts; round++) {
      signal?.throwIfAborted();
      const { prompt, ...size } = assemblePrompt(snapshot, template, run.generation, round > 0);
      const attempt = { id: randomUUID(), startedAt: new Date().toISOString(), ...size };
      run.attempts.push(attempt);
      await update('dispatching', attempt);

      let result;
      try {
        result = await gateway({
          prompt, profile: run.ai, token, signal,
          onStarted: async (requestId) => {
            attempt.requestId = requestId;
            await artifacts.save(run);
          },
        });
      } catch (error) {
        const knownFailure = error instanceof GatewayError && !error.uncertain;
        await update(knownFailure ? 'failed' : 'dispatch_unknown', attempt, {
          code: error instanceof GatewayError ? error.code : 'response_lost',
          ...(error.requestId ? { requestId: error.requestId } : {}),
        });
        throw error;
      }

      let plan;
      try {
        plan = decodePlan(result.text, template);
      } catch (error) {
        await update('failed', attempt, { code: 'invalid_plan' });
        if (round === run.generation.repairAttempts) throw error;
        continue;
      }
      run.artifacts = await artifacts.commit(run, attempt, plan);
      await update('completed', attempt);
      return run;
    }
  }

  async function resume(id, options = {}) {
    try {
      await artifacts.load(id);
      return await artifacts.lock(id, async () => {
        const run = await runGeneration(await artifacts.load(id), options);
        return run.video ? resumeVideo(run, artifacts, config, options) : run;
      }, { signal: options.signal });
    } catch (error) {
      error.runId = id;
      throw error;
    }
  }

  async function start(request, options, video) {
    validate('request/v1', request, 'request');
    const template = await selectTemplate(request, config);
    if (!template.manifest.inputs.includes(request.source.kind)) throw new Error('Template does not support the source kind');
    if (!template.manifest.languages.includes(request.language)) throw new Error('Template does not support the content language');
    const media = video ? await preflight(config, template, { ...options, language: request.language }) : undefined;
    tokenFor(config.ai, config.env);
    const snapshot = await source(request.source, options);
    const id = await artifacts.prepare(snapshot, template, config, media && (async (dir, run) => {
      run.video = await videoState(media, dir);
    }));
    options.onEvent?.(validate('event/v1', { type: 'run.state', state: 'prepared', runId: id, at: new Date().toISOString() }));
    return resume(id, options);
  }

  async function render(id, options = {}) {
    try {
      await artifacts.load(id);
      return await artifacts.lock(id, async () => {
        const run = await artifacts.load(id);
        if (!await artifacts.committed(run)) throw new Error('Render requires a committed plan. Resume generation first.');
        const { template } = await artifacts.snapshots(run);
        const media = await preflight(config, template, options);
        run.video = await videoState(media, artifacts.runPath(id));
        await artifacts.save(run);
        return resumeVideo(run, artifacts, config, options);
      }, { signal: options.signal });
    } catch (error) {
      error.runId = id;
      throw error;
    }
  }

  async function renderPlan(plan, templateRequest, options = {}) {
    const template = await selectTemplate(templateRequest, config);
    validatePlan('slide-plan/v1', plan, template.assetIds, 'plan');
    const media = await preflight(config, template, { ...options, language: plan.narration.language });
    const snapshot = await source({ kind: 'text', value: plan.metadata.title }, options);
    const id = await artifacts.prepare(snapshot, template, config, async (dir, run) => {
      run.video = await videoState(media, dir);
      const attempt = { id: randomUUID(), state: 'completed', code: 'imported_plan',
        startedAt: new Date().toISOString(), promptChars: 0, promptBytes: 0, omittedSourceChars: 0 };
      run.attempts.push(attempt);
      run.artifacts = await artifacts.commit(run, attempt, plan, dir);
      run.state = 'completed';
    });
    return resume(id, options);
  }

  return {
    generate: (request, options = {}) => start(request, options, false),
    run: (request, options = {}) => start(request, options, true),
    render, renderPlan, resume,
  };
}
