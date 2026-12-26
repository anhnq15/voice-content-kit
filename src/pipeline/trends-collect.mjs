import { realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validate } from '../contracts/index.mjs';
import { CliError, generateRequestId, sanitizeMessage } from '../services/cli-v1.mjs';
import { readBounded } from '../services/files.mjs';
import { computePayloadDigest, createRequestIndex } from '../services/requests.mjs';
import { createPublicFetch } from '../services/source.mjs';
import { copyToWorkspace, evidencePath, readEvidence, writeEvidence } from '../services/trends/evidence-store.mjs';
import { SIGNAL_ADAPTERS } from '../services/trends/signals/index.mjs';

const INPUT_LIMIT = 1_000_000;

const invalid = (message) => new CliError('invalid_arguments', message, { exitCode: 2 });

export async function readInput(config, file, schema, option) {
  try {
    const raw = await readBounded(await realpath(resolve(config.cwd, file)), INPUT_LIMIT);
    return validate(schema, JSON.parse(raw.toString('utf8')), option);
  } catch (error) {
    throw invalid(`${option}: ${error.code === 'ENOENT' ? 'file not found' : error.message}`);
  }
}

export async function resolveWorkspace(config, path, option = '--research-workspace') {
  try {
    const real = await realpath(resolve(config.cwd, path));
    if ((await stat(real)).isDirectory()) return real;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  throw invalid(`${option} must be an existing directory`);
}

async function gather(trendConfig, context, { fetchImpl, now, onEvent, signal }) {
  const results = await Promise.all(trendConfig.adapters.map(async (name) => {
    const result = await SIGNAL_ADAPTERS[name]({ config: context, fetchImpl, now });
    onEvent?.(`trends.${name}`);
    return result;
  }));
  signal?.throwIfAborted();
  const secrets = context.youtubeApiKey ? [context.youtubeApiKey] : [];
  const warnings = new Map(results.flatMap((result) => result.warnings).map((warning) => {
    const safe = { ...warning, ...(warning.message && { message: sanitizeMessage(warning.message, { secrets }) }) };
    return [JSON.stringify(safe), safe];
  }));
  return {
    // A headline of only whitespace would fail the whole bundle against the schema.
    signals: results.flatMap((result) => result.signals).filter((item) => item.title)
      .map((item, index) => ({ ref: `sig_${String(index + 1).padStart(3, '0')}`, ...item })),
    warnings: [...warnings.values()],
  };
}

/**
 * Collect trend signals into one evidence bundle. Without `trendsConfig` (standalone use) the
 * `trends` defaults of contentkit.yaml apply, with no content groups.
 */
export async function collectTrends(config, options = {}, dependencies = {}) {
  const { requestId = generateRequestId(), correlationId, signal, onEvent, now = new Date() } = options;
  const trendConfig = options.trendsConfig
    ? await readInput(config, options.trendsConfig, 'trend-config/v1', '--trends-config')
    : { schemaVersion: 1, geo: config.trends.geo, groups: [], adapters: config.trends.adapters };
  const performance = options.performance
    ? await readInput(config, options.performance, 'topic-performance/v1', '--performance')
    : undefined;
  const workspace = options.researchWorkspace
    ? await resolveWorkspace(config, options.researchWorkspace)
    : null;
  const configDigest = computePayloadDigest('trend-config', trendConfig);
  const store = { dir: config.paths.trendsDir };
  const fetchFromPublic = dependencies.fetchImpl ?? createPublicFetch();
  const fetchImpl = (url) => fetchFromPublic(url, { signal });

  return createRequestIndex(config.paths.runsDir).withRequest({
    requestId,
    command: 'trends-collect',
    payload: { configDigest, performance, researchWorkspace: workspace },
    correlationId,
    signal,
  }, async ({ record, reused, updateState }) => {
    const evidenceId = `ev_${record.runId}`;
    // A bundle already on disk is the answer of this request, even after a crash before the state update.
    let evidence = reused ? await readEvidence(evidenceId, store).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }) : null;
    if (!evidence) {
      const context = {
        ...trendConfig,
        performance,
        youtubeApiKey: config.env.CONTENTKIT_YOUTUBE_API_KEY || undefined,
        githubTrending: config.source?.githubTrending,
      };
      const gathered = await gather(trendConfig, context, { fetchImpl, now, onEvent, signal });
      if (!gathered.signals.length) {
        await updateState('failed');
        throw new CliError('trend_no_signals', 'No adapter returned a signal', {
          retryable: true, details: { warnings: gathered.warnings },
        });
      }
      evidence = {
        schemaVersion: 1, evidenceId, collectedAtUtc: now.toISOString(), configDigest, ...gathered,
      };
      await writeEvidence(evidence, store);
    }
    const workspaceEvidencePath = workspace ? await copyToWorkspace(evidence, workspace) : null;
    await updateState('completed', { evidenceId });
    return {
      evidenceId,
      evidencePath: evidencePath(evidenceId, store),
      workspaceEvidencePath,
      signalCounts: Object.fromEntries(trendConfig.adapters.map((name) => [
        name, evidence.signals.filter((item) => item.source === name).length,
      ])),
      warnings: evidence.warnings,
    };
  });
}
