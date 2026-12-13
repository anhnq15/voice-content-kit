import { createGateway } from '../adapters/ai.mjs';
import { loadConfig } from '../config/index.mjs';
import { createPipeline } from '../pipeline/generate.mjs';
import { createArtifactService } from '../services/artifacts.mjs';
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

export function createApp(config, dependencies = {}) {
  const artifacts = createArtifactService(config.paths.runsDir);
  const requests = createRequestIndex(config.paths.runsDir);
  const source = createSourceService(config, dependencies.source);
  const pipeline = createPipeline(config, {
    artifacts,
    source,
    gateway: createGateway(dependencies.fetch),
  });
  return {
    ...pipeline,
    collect: source.collect,
    getSnapshot: source.getSnapshot,
    formatSnapshotItem: source.formatSnapshotItem,
    status: artifacts.load,
    tryStatus: artifacts.tryLoad,
    requests,
    listTemplates: () => listTemplates(config),
    doctor: () => doctor(config, dependencies.fetch),
  };
}
