import { requestWithoutHeaderTimeout } from '../adapters/http.mjs';
import { CliError, collectSecretsFromConfig, generateRequestId, sanitizeMessage } from '../services/cli-v1.mjs';
import { computePayloadDigest, createRequestIndex } from '../services/requests.mjs';
import { createPublicFetch } from '../services/source.mjs';
import { copyToWorkspace, evidencePath, readEvidence, writeEvidence } from '../services/trends/evidence-store.mjs';
import { SIGNAL_ADAPTERS } from '../services/trends/signals/index.mjs';
import { readInput } from '../services/trends/input.mjs';
import { resolveWorkspace } from '../services/trends/workspace.mjs';

async function gather(trendConfig, context, { fetchImpl, apiFetch, now, onEvent, signal, secrets }) {
  const results = await Promise.all(trendConfig.adapters.map(async (name) => {
    // DataForSEO takes a POST with a body and its own time limit, which the public page reader does not offer.
    const result = await SIGNAL_ADAPTERS[name]({ config: context, fetchImpl: name === 'dataforseo' ? apiFetch : fetchImpl, now });
    onEvent?.(`trends.${name}`);
    return result;
  }));
  signal?.throwIfAborted();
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
  const fetchImpl = (url, init) => fetchFromPublic(url, { ...init, signal });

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
        dataforseo: {
          ...config.trends.dataforseo,
          login: config.env.CONTENTKIT_DATAFORSEO_LOGIN || undefined,
          password: config.env.CONTENTKIT_DATAFORSEO_PASSWORD || undefined,
          dir: config.paths.trendsDir,
        },
        signal,
      };
      const gathered = await gather(trendConfig, context, {
        fetchImpl, apiFetch: dependencies.fetchImpl ?? requestWithoutHeaderTimeout, now, onEvent, signal,
        secrets: collectSecretsFromConfig(config),
      });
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
