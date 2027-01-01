import { createHash, randomUUID } from 'node:crypto';
import { copyFile, link, lstat, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { validate } from '../../contracts/index.mjs';
import { json, readBounded } from '../files.mjs';
import { withRunLock } from '../lock.mjs';
import { probeVideo } from './render.mjs';
import { hashFile } from './store.mjs';

export const ARTIFACT_ID_NAMESPACE = 'contentkit-artifact/v1';
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
export const ARTIFACT_ID_RE = /^sha256:[0-9a-f]{64}$/;

/**
 * Compute canonical artifactId = "sha256:<hex>" over compact UTF-8 JSON
 * ["contentkit-artifact/v1", mp4Sha256Hex, publishMetaSha256Hex].
 */
export function computeArtifactId(mp4Sha256Hex, publishMetaSha256Hex) {
  if (typeof mp4Sha256Hex !== 'string' || !SHA256_HEX_RE.test(mp4Sha256Hex)) {
    throw new TypeError('mp4Sha256Hex must be a 64-char lowercase hex SHA-256 string');
  }
  if (typeof publishMetaSha256Hex !== 'string' || !SHA256_HEX_RE.test(publishMetaSha256Hex)) {
    throw new TypeError('publishMetaSha256Hex must be a 64-char lowercase hex SHA-256 string');
  }
  const canonical = JSON.stringify([ARTIFACT_ID_NAMESPACE, mp4Sha256Hex, publishMetaSha256Hex]);
  const digest = createHash('sha256').update(canonical, 'utf8').digest('hex');
  return `sha256:${digest}`;
}

/**
 * Build and validate a publish-meta/v1 sidecar object from plan metadata plus
 * optional business metadata overrides. `durationSeconds` is measured on the exported MP4, so
 * neither it nor `narration` can be overridden. `guidance` is the editorial guidance the run pinned.
 */
export function buildPublishMeta(plan, overrides = null, { durationSeconds, guidance } = {}) {
  const base = plan?.metadata ?? {};
  const merged = {
    schemaVersion: 1,
    title: overrides?.title ?? base.title,
    description: overrides?.description ?? base.description,
    hashtags: overrides?.hashtags ?? base.hashtags ?? [],
    ...(overrides?.coverTimeSeconds !== undefined ? { coverTimeSeconds: overrides.coverTimeSeconds } : {}),
    ...(overrides?.byPlatform !== undefined ? { byPlatform: overrides.byPlatform } : {}),
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    ...(plan?.scenes ? { narration: plan.scenes.map((scene) => scene.narration) } : {}),
    ...(guidance ? { guidanceDigest: guidance.digest, guidanceIds: guidance.ids } : {}),
  };
  return validate('publish-meta/v1', merged, 'publish-meta/v1');
}

function resolveInsideRoot(rootDir, relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0 || isAbsolute(relPath)) {
    throw new Error(`Artifact path must be relative to export root: ${relPath}`);
  }
  const normalizedRoot = resolve(rootDir);
  const fullPath = resolve(normalizedRoot, relPath);
  const rel = relative(normalizedRoot, fullPath);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Artifact path escapes export root: ${relPath}`);
  }
  return fullPath;
}

async function fileDigestAndSize(filePath, signal) {
  const info = await lstat(filePath);
  if (!info.isFile()) throw new Error(`Expected regular file: ${filePath}`);
  const digest = await hashFile(filePath, signal);
  return { sha256: digest, bytes: info.size };
}

/**
 * Validate a committed artifact manifest on disk, including schema validation,
 * relative path containment, MP4 and sidecar SHA-256 + byte lengths,
 * publish-meta/v1 schema, and canonical artifactId computation.
 */
export async function validatePublishedArtifact({
  manifestPath,
  exportRoot,
  expectedRunId,
  expectedArtifactId,
  signal,
}) {
  const raw = (await readBounded(manifestPath, 1_000_000)).toString('utf8');
  const manifest = validate('artifact-manifest/v1', JSON.parse(raw), manifestPath);
  if (expectedRunId !== undefined && manifest.runId !== expectedRunId) {
    throw new Error(`Manifest runId mismatch: expected ${expectedRunId}, got ${manifest.runId}`);
  }
  if (expectedArtifactId !== undefined && manifest.artifactId !== expectedArtifactId) {
    throw new Error(`Manifest artifactId mismatch: expected ${expectedArtifactId}, got ${manifest.artifactId}`);
  }
  const videoPath = resolveInsideRoot(exportRoot, manifest.video.path);
  const publishMetaPath = resolveInsideRoot(exportRoot, manifest.publishMeta.path);

  const videoDigest = await fileDigestAndSize(videoPath, signal);
  if (videoDigest.sha256 !== manifest.video.sha256 || videoDigest.bytes !== manifest.video.bytes) {
    throw new Error(`Committed video integrity mismatch for ${manifest.artifactId}`);
  }
  const metaDigest = await fileDigestAndSize(publishMetaPath, signal);
  if (metaDigest.sha256 !== manifest.publishMeta.sha256 || metaDigest.bytes !== manifest.publishMeta.bytes) {
    throw new Error(`Committed publish-meta integrity mismatch for ${manifest.artifactId}`);
  }
  const computedId = computeArtifactId(videoDigest.sha256, metaDigest.sha256);
  if (manifest.artifactId !== computedId) {
    throw new Error(`Manifest artifactId mismatch: manifest=${manifest.artifactId}, computed=${computedId}`);
  }
  const metaRaw = (await readBounded(publishMetaPath, 1_000_000)).toString('utf8');
  const publishMeta = validate('publish-meta/v1', JSON.parse(metaRaw), publishMetaPath);

  return {
    manifest,
    publishMeta,
    videoPath,
    publishMetaPath,
    videoDigest,
    metaDigest,
  };
}

/**
 * List all valid committed V1 artifact manifests directly under exportRoot.
 * Ignores dot-prefixed staging/lock entries and unreadable/non-manifest files.
 */
export async function listCommittedManifests(exportRoot) {
  let entries;
  try {
    entries = await readdir(exportRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const committed = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.') || !entry.isFile()) continue;
    if (!/^manifest-[0-9a-f]{64}\.json$/.test(entry.name)) continue;
    const manifestPath = join(exportRoot, entry.name);
    const verified = await validatePublishedArtifact({ manifestPath, exportRoot });
    committed.push({
      manifestPath,
      ...verified,
    });
  }
  return committed;
}

/**
 * Remove any leftover staging directories for `runId` under `<exportRoot>/.staging`.
 */
export async function cleanupRunStaging(exportRoot, runId) {
  const stagingRoot = join(exportRoot, '.staging');
  let entries;
  try {
    entries = await readdir(stagingRoot);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  const prefix = `${runId}-`;
  for (const name of entries) {
    if (name.startsWith(prefix)) {
      await rm(join(stagingRoot, name), { recursive: true, force: true });
    }
  }
}

async function promoteImmutableFile(stagedPath, finalPath, expectedHash, signal) {
  try {
    await link(stagedPath, finalPath);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = await fileDigestAndSize(finalPath, signal);
    if (existing.sha256 !== expectedHash) {
      throw new Error(`Immutable export path already contains different content: ${finalPath}`);
    }
  }
  const verified = await fileDigestAndSize(finalPath, signal);
  if (verified.sha256 !== expectedHash) {
    throw new Error(`Promoted export file failed integrity check: ${finalPath}`);
  }
}

/**
 * Stage MP4, publish-meta.json, and manifest.json on the same filesystem as
 * exportRoot, validate ffprobe + schemas + SHA-256 hashes, and atomically
 * publish into immutable paths under exportRoot with manifest.json as the final
 * commit signal. Never overwrites an already-committed artifact.
 */
export async function publishArtifactV1({
  runId,
  templateId,
  templateVersion,
  sourceMp4,
  plan,
  publishMetaOverrides = null,
  renderer,
  timing,
  tools,
  exportRoot,
  env,
  signal,
  onBeforeCommit,
  onAfterCommit,
  contentMode,
  series,
  guidance,
}) {
  const root = resolve(exportRoot);
  const stagingRoot = join(root, '.staging');
  const locksRoot = join(root, '.locks');
  await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
  await mkdir(locksRoot, { recursive: true, mode: 0o700 });

  const stageDir = join(stagingRoot, `${runId}-${randomUUID()}`);
  await mkdir(stageDir, { recursive: true, mode: 0o700 });

  try {
    signal?.throwIfAborted();

    // 1. Stage MP4 and publish-meta.json on the same filesystem as exportRoot.
    const stagedVideo = join(stageDir, 'video.mp4');
    const stagedMeta = join(stageDir, 'publish-meta.json');
    const stagedManifest = join(stageDir, 'manifest.json');

    await copyFile(sourceMp4, stagedVideo);

    // 2. Verify ffprobe on staged MP4 BEFORE commit. The sidecar carries the measured length.
    const probed = await probeVideo(stagedVideo, renderer, timing, tools, { env, signal });
    const publishMeta = buildPublishMeta(plan, publishMetaOverrides, { ...probed, guidance });
    const publishMetaBytesBuf = Buffer.from(json(publishMeta), 'utf8');
    await writeFile(stagedMeta, publishMetaBytesBuf, { mode: 0o600, flag: 'wx' });

    // 3. Compute exact file hashes and byte sizes from staged bytes on disk.
    const videoDigest = await fileDigestAndSize(stagedVideo, signal);
    const metaDigest = await fileDigestAndSize(stagedMeta, signal);
    const artifactId = computeArtifactId(videoDigest.sha256, metaDigest.sha256);
    const digest = artifactId.slice('sha256:'.length);

    // 4. Construct and validate artifact-manifest/v1 BEFORE commit.
    const videoRelPath = `artifacts/${digest}/video.mp4`;
    const metaRelPath = `artifacts/${digest}/publish-meta.json`;
    const manifestMedia = {
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      durationSeconds: probed.durationSeconds,
      videoCodec: probed.videoCodec,
      audioCodec: probed.audioCodec,
      hasAudio: probed.hasAudio,
    };

    const manifest = validate('artifact-manifest/v1', {
      schemaVersion: 1,
      runId,
      artifactId,
      templateId,
      templateVersion,
      createdAt: new Date().toISOString(),
      video: {
        path: videoRelPath,
        sha256: videoDigest.sha256,
        bytes: videoDigest.bytes,
      },
      publishMeta: {
        path: metaRelPath,
        sha256: metaDigest.sha256,
        bytes: metaDigest.bytes,
      },
      media: manifestMedia,
      ...(contentMode ? { contentMode } : {}),
      ...(series ? { series } : {}),
    }, 'artifact-manifest/v1');

    const manifestBytesBuf = Buffer.from(json(manifest), 'utf8');
    await writeFile(stagedManifest, manifestBytesBuf, { mode: 0o600, flag: 'wx' });
    const manifestDigest = await fileDigestAndSize(stagedManifest, signal);

    const artifactDir = join(root, 'artifacts', digest);
    const finalVideoPath = join(artifactDir, 'video.mp4');
    const finalMetaPath = join(artifactDir, 'publish-meta.json');
    const manifestPath = join(root, `manifest-${digest}.json`);

    // 5. Serialize commit per artifact digest; NEVER overwrite an existing committed artifact.
    return await withRunLock(join(locksRoot, `${digest}.lock`), async () => {
      const existingStat = await stat(manifestPath).catch((error) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (existingStat) {
        const verified = await validatePublishedArtifact({
          manifestPath,
          exportRoot: root,
          expectedArtifactId: artifactId,
          signal,
        });
        return {
          artifactId,
          digest,
          manifestPath,
          videoPath: verified.videoPath,
          publishMetaPath: verified.publishMetaPath,
          manifest: verified.manifest,
          publishMeta: verified.publishMeta,
          media: probed,
          mp4Sha256: videoDigest.sha256,
          mp4Bytes: videoDigest.bytes,
          publishMetaSha256: metaDigest.sha256,
          publishMetaBytes: metaDigest.bytes,
          alreadyCommitted: true,
        };
      }

      if (onBeforeCommit) {
        await onBeforeCommit({ stagingDir: stageDir, artifactId, manifestPath, exportRoot: root });
      }
      signal?.throwIfAborted();

      // Promote MP4 and publish-meta sidecar FIRST.
      await mkdir(artifactDir, { recursive: true, mode: 0o700 });
      await promoteImmutableFile(stagedVideo, finalVideoPath, videoDigest.sha256, signal);
      await promoteImmutableFile(stagedMeta, finalMetaPath, metaDigest.sha256, signal);

      signal?.throwIfAborted();

      // FINAL ATOMIC COMMIT SIGNAL: publish manifest last via hard-link (atomic, no overwrite).
      try {
        await link(stagedManifest, manifestPath);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const verified = await validatePublishedArtifact({
          manifestPath,
          exportRoot: root,
          expectedArtifactId: artifactId,
          signal,
        });
        return {
          artifactId,
          digest,
          manifestPath,
          videoPath: verified.videoPath,
          publishMetaPath: verified.publishMetaPath,
          manifest: verified.manifest,
          publishMeta: verified.publishMeta,
          media: probed,
          mp4Sha256: videoDigest.sha256,
          mp4Bytes: videoDigest.bytes,
          publishMetaSha256: metaDigest.sha256,
          publishMetaBytes: metaDigest.bytes,
          alreadyCommitted: true,
        };
      }

      const verifiedManifest = await fileDigestAndSize(manifestPath, signal);
      if (verifiedManifest.sha256 !== manifestDigest.sha256) {
        throw new Error(`Committed manifest integrity verification failed: ${manifestPath}`);
      }

      const result = {
        artifactId,
        digest,
        manifestPath,
        videoPath: finalVideoPath,
        publishMetaPath: finalMetaPath,
        manifest,
        publishMeta,
        media: probed,
        mp4Sha256: videoDigest.sha256,
        mp4Bytes: videoDigest.bytes,
        publishMetaSha256: metaDigest.sha256,
        publishMetaBytes: metaDigest.bytes,
        alreadyCommitted: false,
      };

      if (onAfterCommit) {
        await onAfterCommit(result);
      }
      return result;
    }, { wait: true, signal });
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }
}
