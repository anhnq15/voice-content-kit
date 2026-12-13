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
  createHistoryStore,
  computeDedupKey,
  normalizeDedupPolicy,
  normalizeWorkflowScope,
  resolveSourceKey,
  resolveSourceHash,
  CURRENT_SCHEMA_VERSION,
} from '../services/history-store.mjs';
export {
  ARTIFACT_ID_NAMESPACE,
  computeArtifactId,
  buildPublishMeta,
  publishArtifactV1,
  validatePublishedArtifact,
  listCommittedManifests,
} from '../services/media/artifact-v1.mjs';
export {
  ENV_LOCK_FILE,
  ENV_LOCK_STATE_DIR,
  ENV_LOCK_TOKEN,
  resolveHostLockConfig,
  acquireMediaHostLock,
  withMediaHostLock,
  queryLockAudit,
} from '../services/host-lock.mjs';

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
  return {
    ...pipeline,
    collect: source.collect,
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
