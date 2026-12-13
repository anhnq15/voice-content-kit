import { createGateway } from '../adapters/ai.mjs';
import { loadConfig } from '../config/index.mjs';
import { createPipeline } from '../pipeline/generate.mjs';
import { createArtifactService } from '../services/artifacts.mjs';
import { createHistoryStore } from '../services/history-store.mjs';
import { createRequestIndex } from '../services/requests.mjs';
import { createSourceService } from '../services/source.mjs';
import { listTemplates, resolveTemplate } from '../services/template.mjs';
import { doctor } from './doctor.mjs';

export { loadConfig, resolveTemplate };
export { readLegacyContent } from '../adapters/legacy/contents.mjs';
export { resolveLegacyFrameTemplate } from '../adapters/legacy/frame-template.mjs';
export { createSchedulerExporter } from '../adapters/legacy/scheduler-export.mjs';
export { createVoiceUiBridge } from '../adapters/legacy/voice-ui.mjs';
export { createSourceService, canonicalizeUrl, isFirecrawlEnabled, normalizeSourceText, SourceSecurityError } from '../services/source.mjs';
export { parseFeedXml } from '../services/rss.mjs';
export {
  SUPPORTED_COLLECTORS,
  normalizeWeeklySourceKey,
  normalizeCveId,
  sanitizeDefensiveText,
} from '../services/collectors/news-collectors.mjs';
export {
  createHistoryStore,
  computeDedupKey,
  normalizeDedupPolicy,
  normalizeWorkflowScope,
  resolveSourceKey,
  resolveSourceHash,
  CURRENT_SCHEMA_VERSION,
} from '../services/history-store.mjs';

export function createApp(config, dependencies = {}) {
  const artifacts = createArtifactService(config.paths.runsDir);
  const requests = createRequestIndex(config.paths.runsDir);
  const history = createHistoryStore(config);
  const source = createSourceService(config, dependencies.source);
  const pipeline = createPipeline(config, {
    artifacts,
    source,
    gateway: createGateway(dependencies.fetch),
    history,
  });
  async function collectWithRequest(input, options = {}) {
    const { requestId, correlationId, payloadOverride, signal, onEvent } = options;
    if (!requestId) {
      return source.collect(input, { signal, onEvent });
    }
    const payload = payloadOverride ?? input;
    return requests.withRequest({
      requestId,
      command: 'collect',
      payload,
      correlationId,
      signal,
      onReserved: () => onEvent?.('request.reserved'),
    }, async ({ record: rec, reused, updateState }) => {
      if (reused && rec.state === 'completed' && Array.isArray(rec.snapshotIds)) {
        const loaded = [];
        let allValid = true;
        for (const snapshotId of rec.snapshotIds) {
          try {
            const snap = await source.getSnapshot(snapshotId, { allowNeedsReview: true });
            loaded.push(source.formatSnapshotItem(snap));
          } catch {
            allValid = false;
            break;
          }
        }
        if (allValid) {
          onEvent?.('request.reused');
          return {
            ...(rec.collectorMeta ?? {}),
            items: loaded,
          };
        }
      }
      const result = await source.collect(input, { signal, onEvent });
      const { items, ...rest } = result;
      const collectorMeta = Object.keys(rest).length ? rest : undefined;
      await updateState('completed', {
        snapshotIds: items.map((item) => item.snapshotId),
        ...(collectorMeta ? { collectorMeta } : {}),
      });
      return result;
    });
  }

  return {
    ...pipeline,
    collect: collectWithRequest,
    getSnapshot: source.getSnapshot,
    formatSnapshotItem: source.formatSnapshotItem,
    status: artifacts.load,
    tryStatus: artifacts.tryLoad,
    requests,
    history,
    listTemplates: () => listTemplates(config),
    doctor: () => doctor(config, dependencies.fetch),
  };
}
