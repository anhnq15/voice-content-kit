import { resolve } from 'node:path';
import { createGateway } from '../adapters/ai.mjs';
import { detachSecretEnv, loadConfig } from '../config/index.mjs';
import { createPipeline } from '../pipeline/generate.mjs';
import { createSeriesPlanner } from '../pipeline/series-plan.mjs';
import { createArtifactService } from '../services/artifacts.mjs';
import {
  artifactPinLockPath,
  extractArtifactHex,
  isArtifactPinned,
  tryAcquireArtifactPin,
  withArtifactCleanupLock,
} from '../services/artifact-pin.mjs';
import {
  canonicalizeTargets,
  computeTargetDigest,
  createCleanupService,
  verifyHandoffReceiptFile,
} from '../services/cleanup.mjs';
import {
  buildTrendingWindowUrl,
  canonicalizeGitHubRepo,
  normalizeGitHubTrendingInput,
  normalizeWindows,
  parseGitHubTrendingHtml,
} from '../services/collectors/github-trending.mjs';
import { normalizeGitHubCompareInput } from '../services/collectors/github-compare.mjs';
import { fitCollectionMeta } from '../services/collectors/common.mjs';
import { createHistoryStore } from '../services/history-store.mjs';
import { createRequestIndex } from '../services/requests.mjs';
import { createSourceService } from '../services/source.mjs';
import { checkTemplateCapability, listTemplates, resolveTemplate } from '../services/template.mjs';
import { recommendTemplates } from '../services/template-recommend.mjs';
import { listVisualStyles } from '../services/visual-styles.mjs';
import { doctor } from './doctor.mjs';

export { detachSecretEnv, loadConfig, resolveTemplate };
export { readLegacyContent } from '../adapters/legacy/contents.mjs';
export { isLegacyAdsConfig, mapLegacyAdsPlan } from '../adapters/legacy/ads-plan.mjs';
export { mapLegacyFramePlan } from '../adapters/legacy/frame-plan.mjs';
export { mapLegacyTourPlan } from '../adapters/legacy/tour-plan.mjs';
export { ADS_VISUAL_TEMPLATES, selectAdsVisualTemplate } from '../services/media/ads-pack.mjs';
export { ADS_DEFAULT_PROFILE_ID, resolveVoiceProfile } from '../services/media/settings.mjs';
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
export {
  artifactPinLockPath,
  extractArtifactHex,
  isArtifactPinned,
  tryAcquireArtifactPin,
  withArtifactCleanupLock,
  canonicalizeTargets,
  computeTargetDigest,
  createCleanupService,
  verifyHandoffReceiptFile,
};

export {
  buildTrendingWindowUrl,
  canonicalizeGitHubRepo,
  normalizeGitHubTrendingInput,
  normalizeWindows,
  parseGitHubTrendingHtml,
  checkTemplateCapability,
};

function normalizeCollectPayload(input, config) {
  if (input?.kind === 'github-trending') {
    return { kind: 'github-trending', ...normalizeGitHubTrendingInput(input, config) };
  }
  if (input?.kind === 'github-compare') {
    return { kind: 'github-compare', ...normalizeGitHubCompareInput(input, config) };
  }
  if (input?.kind === 'file' || input?.kind === 'rss-file') {
    return { kind: input.kind, value: resolve(config.cwd, input.value) };
  }
  return { kind: input?.kind, value: input?.value,
    ...(input?.itemId && { itemId: input.itemId, expectedDigest: input.expectedDigest }) };
}

/** `dependencies.stylesDir` replaces the folder of the built-in visual styles in tests. */
export function createApp(config, dependencies = {}) {
  const { stylesDir } = dependencies;
  const artifacts = createArtifactService(config.paths.runsDir, { stylesDir });
  const requests = createRequestIndex(config.paths.runsDir);
  const history = createHistoryStore(config);
  const source = createSourceService(config, { ...dependencies.source, isReserved: history.isReserved, recentRuns: history.recentRuns });
  const cleanupService = createCleanupService(config, { artifacts, history });
  const gateway = createGateway(dependencies.fetch);
  const pipeline = createPipeline(config, {
    artifacts,
    source,
    gateway,
    history,
    stylesDir,
  });
  const series = createSeriesPlanner(config, { source, gateway, requests });
  async function collect(input, options = {}) {
    const { requestId, correlationId, payloadOverride, signal, onEvent, durationPolicy } = options;
    if (!requestId) {
      return source.collect(input, { signal, onEvent, durationPolicy });
    }
    const payload = {
      ...(payloadOverride ?? normalizeCollectPayload(input, config)),
      ...(durationPolicy === 'content' && { durationPolicy }),
    };
    return requests.withRequest({
      requestId,
      command: 'collect',
      payload,
      correlationId,
      signal,
      onReserved: () => onEvent?.('request.reserved'),
    }, async ({ record, reused, updateState }) => {
      if (reused && record.state === 'completed' && Array.isArray(record.snapshotIds)) {
        const loaded = [];
        let allValid = true;
        for (const snapshotId of record.snapshotIds) {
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
            ...(record.collectionMeta ?? record.collectorMeta ?? {}),
            items: loaded,
          };
        }
      }
      const result = await source.collect(input, { signal, onEvent, durationPolicy });
      const { items, ...fullMeta } = result;
      const snapshotIds = items.map((item) => item.snapshotId);
      // The answer holds the same cut lists as the record, so a repeated request returns equal data.
      const collectionMeta = fitCollectionMeta({ ...record, snapshotIds, state: 'completed' }, fullMeta);
      await updateState('completed', {
        snapshotIds,
        ...(Object.keys(collectionMeta).length ? { collectionMeta } : {}),
      });
      return { ...collectionMeta, items };
    });
  }

  return {
    ...pipeline,
    planSeries: series.planSeries,
    showSeries: series.showSeries,
    collect,
    getSnapshot: source.getSnapshot,
    formatSnapshotItem: source.formatSnapshotItem,
    status: artifacts.load,
    tryStatus: artifacts.tryLoad,
    cleanup: cleanupService.cleanup,
    cleanupOrphans: cleanupService.cleanupOrphans,
    purgeContent: cleanupService.purgeContent,
    cleanupService,
    requests,
    history,
    listTemplates: (options) => listTemplates(config, options),
    listStyles: () => listVisualStyles({ stylesDir }),
    recommendTemplates: (input) => recommendTemplates(config, source, input, { stylesDir }),
    doctor: () => doctor(config, dependencies.fetch),
  };
}
