import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { validate, validatePlan } from '../contracts/index.mjs';
import { tokenFor } from '../config/index.mjs';
import { atomicWrite, json, readBounded } from '../services/files.mjs';
import { withRunLock } from '../services/lock.mjs';
import { assemblePrompt, decodePlan } from '../services/generation.mjs';
import { selectTemplate } from '../services/template.mjs';
import { GatewayError } from '../adapters/ai.mjs';
import { preflight } from '../services/media/settings.mjs';
import { resumeVideo, videoState } from './video.mjs';

async function selectAiCandidates(config, signal) {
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

export function createPipeline(config, { artifacts, source, gateway }) {
  async function runGeneration(run, { signal, onEvent, resendUnknown = false, correlationId } = {}) {
    const { id } = run;
    const effectiveCorrelationId = correlationId ?? run.correlationId;
    if (effectiveCorrelationId && !run.correlationId) {
      run.schemaVersion = 2;
      run.correlationId = effectiveCorrelationId;
    }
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
    const candidates = Array.isArray(run.ai.candidates) && run.ai.candidates.length ? run.ai.candidates : [run.ai];
    validateAnyToken(candidates, config.env);

    for (let round = 0; round <= run.generation.repairAttempts; round++) {
      for (let index = 0; index < candidates.length; index++) {
        signal?.throwIfAborted();
        const profile = candidates[index];
        const hasFallback = index + 1 < candidates.length;
        const { prompt, ...size } = assemblePrompt(snapshot, template, run.generation, round > 0);
        const attempt = {
          id: randomUUID(), startedAt: new Date().toISOString(), ...size,
          ...(effectiveCorrelationId ? { correlationId: effectiveCorrelationId } : {}),
          ...(profile.profileId ? { profileId: profile.profileId } : {}),
          ...(profile.provider ? { provider: profile.provider } : {}),
        };
        if (effectiveCorrelationId && run.schemaVersion === 1) run.schemaVersion = 2;
        let token;
        try {
          token = tokenFor(profile, config.env);
        } catch (error) {
          run.attempts.push(attempt);
          if (hasFallback) {
            Object.assign(attempt, { state: 'failed', code: 'credential_missing' });
            await artifacts.save(run);
            continue;
          }
          await update('failed', attempt, { code: 'credential_missing' });
          throw error;
        }
        run.attempts.push(attempt);
        await update('dispatching', attempt);

        let result;
        try {
          result = await gateway({
            prompt, profile, token, signal,
            onStarted: async (gatewayRunId) => {
              if (run.schemaVersion === 1) run.schemaVersion = 2;
              attempt.requestId = gatewayRunId;
              attempt.gatewayRunId = gatewayRunId;
              run.gatewayRunId = gatewayRunId;
              await artifacts.save(run);
            },
          });
        } catch (error) {
          const knownFailure = error instanceof GatewayError && !error.uncertain;
          const failureState = knownFailure ? 'failed' : 'dispatch_unknown';
          const failureInfo = {
            code: error instanceof GatewayError ? error.code : 'response_lost',
            ...(error.requestId ? { requestId: error.requestId, gatewayRunId: error.requestId } : {}),
          };
          if (error.requestId) {
            if (run.schemaVersion === 1) run.schemaVersion = 2;
            run.gatewayRunId = error.requestId;
          }
          if (hasFallback && !signal?.aborted) {
            Object.assign(attempt, failureInfo, { state: failureState });
            await artifacts.save(run);
            continue;
          }
          await update(failureState, attempt, failureInfo);
          throw error;
        }

        let plan;
        try {
          plan = decodePlan(result.text, template);
        } catch (error) {
          if (hasFallback) {
            Object.assign(attempt, { state: 'failed', code: 'invalid_plan' });
            await artifacts.save(run);
            continue;
          }
          await update('failed', attempt, { code: 'invalid_plan' });
          if (round === run.generation.repairAttempts) throw error;
          break;
        }
        run.artifacts = await artifacts.commit(run, attempt, plan);
        await update('completed', attempt);
        return run;
      }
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
    if (request.source.kind !== 'snapshot' && !template.manifest.inputs.includes(request.source.kind)) {
      throw new Error('Template does not support the source kind');
    }
    if (!template.manifest.languages.includes(request.language)) throw new Error('Template does not support the content language');
    let snapshot;
    if (request.source.kind === 'snapshot') {
      snapshot = await source(request.source, options);
      if (!template.manifest.inputs.includes(snapshot.kind)) {
        throw new Error('Template does not support the source kind');
      }
    }
    const media = video ? await preflight(config, template, { ...options, language: request.language }) : undefined;
    const configured = config.aiRouting?.candidates?.length ? config.aiRouting.candidates : [config.ai];
    validateAnyToken(configured, config.env);
    const candidates = await selectAiCandidates(config, options.signal);
    snapshot ??= await source(request.source, options);
    const id = await artifacts.prepare(snapshot, template, config, async (dir, run) => {
      if (candidates.length > 1) run.ai = { ...candidates[0], candidates };
      if (media) run.video = await videoState(media, dir);
    }, {
      id: options.runId,
      commandRequestId: options.commandRequestId,
      correlationId: options.correlationId,
    });
    await options.onPrepared?.(id);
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
    render, renderPlan, resume,
  };
}
