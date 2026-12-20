import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, realpath, rmdir, stat, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { validate } from '../contracts/index.mjs';
import { canPurgeContent } from './artifacts.mjs';
import { isArtifactPinned, withArtifactCleanupLock } from './artifact-pin.mjs';
import { CliError } from './cli-v1.mjs';
import { atomicWrite, isWithin, json, readBounded, sha256 } from './files.mjs';
import { withRunLock } from './lock.mjs';
import {
  ARTIFACT_ID_RE,
  computeArtifactId,
  SHA256_HEX_RE,
  validatePublishedArtifact,
} from './media/artifact-v1.mjs';
import { hashFile } from './media/store.mjs';

const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const RFC3339_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
const HTTP_URL_RE = /^https?:\/\/\S+$/;
const ELIGIBLE_TARGET_STATES = new Set(['native_scheduled', 'published', 'staged_local']);
const BROWSER_PROFILE_RE = /(?:^|[\\/])(?:\.config[\\/](?:chromium|google-chrome)|browser-profiles?|chromium-profiles?|playwright-profiles?)(?:[\\/]|$)/i;
const MS_PER_DAY = 86_400_000;

function sha256Hex(input) {
  const hash = createHash('sha256');
  if (typeof input === 'string') hash.update(Buffer.from(input, 'utf8'));
  else hash.update(input);
  return hash.digest('hex');
}

function isValidRfc3339Utc(value) {
  return typeof value === 'string' && RFC3339_UTC_RE.test(value) && !Number.isNaN(Date.parse(value));
}

/**
 * Normalize, deduplicate, and UTF-8 byte-sort target tuples [platform, accountId].
 * Byte-for-byte identical to S01 contracts/lib/hash.mjs.
 */
export function canonicalizeTargets(targets) {
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new TypeError('targets must be a non-empty array');
  }
  const normalized = targets.map((item, idx) => {
    let platform;
    let accountId;
    if (Array.isArray(item) && item.length === 2) {
      [platform, accountId] = item;
    } else if (item && typeof item === 'object') {
      ({ platform, accountId } = item);
    } else {
      throw new TypeError(`targets[${idx}] must be a [platform, accountId] tuple or object`);
    }
    if (typeof platform !== 'string' || platform.length === 0) {
      throw new TypeError(`targets[${idx}].platform must be a non-empty string`);
    }
    if (typeof accountId !== 'string' || accountId.length === 0) {
      throw new TypeError(`targets[${idx}].accountId must be a non-empty string`);
    }
    return [platform, accountId];
  });

  normalized.sort((a, b) => {
    const cmpPlatform = Buffer.compare(Buffer.from(a[0], 'utf8'), Buffer.from(b[0], 'utf8'));
    if (cmpPlatform !== 0) return cmpPlatform;
    return Buffer.compare(Buffer.from(a[1], 'utf8'), Buffer.from(b[1], 'utf8'));
  });

  const deduped = [];
  for (const tuple of normalized) {
    const prev = deduped[deduped.length - 1];
    if (!prev || prev[0] !== tuple[0] || prev[1] !== tuple[1]) {
      deduped.push(tuple);
    }
  }
  return deduped;
}

/**
 * Compute targetDigest = 64-char lowercase hex SHA-256 (NO "sha256:" prefix)
 * of deduplicated, UTF-8 byte-sorted [platform, accountId] tuples in compact UTF-8 JSON.
 */
export function computeTargetDigest(targets) {
  return sha256Hex(JSON.stringify(canonicalizeTargets(targets)));
}

async function tryRealpath(targetPath) {
  try {
    return await realpath(targetPath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    return true;
  }
}

async function isDirRunLockActive(lockDir) {
  let entries;
  try {
    entries = await readdir(lockDir);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
  if (!entries.length) return false;
  for (const name of entries) {
    const match = /^([1-9][0-9]{0,9})-[a-f0-9-]{36}$/.exec(name);
    if (!match) return true; // Fail closed on unrecognized lock state
    if (isProcessAlive(Number(match[1]))) return true;
  }
  return false;
}

/**
 * Read and strictly verify a Handoff Receipt V1 file located inside `receiptsDir`.
 * Rejects path traversal, symlinks escaping `receiptsDir`, invalid schema,
 * `cleanupEligible !== true`, target digest mismatch, artifactId mismatch,
 * non-eligible target states, and incomplete target evidence.
 */
export async function verifyHandoffReceiptFile({ receiptPath, receiptsDir, cwd = process.cwd() }) {
  if (typeof receiptPath !== 'string' || !receiptPath.trim()) {
    throw new CliError('invalid_arguments', '--receipt is required', { exitCode: 2, retryable: false });
  }
  const rawReceiptsDir = resolve(receiptsDir);
  const realReceiptsDir = await tryRealpath(rawReceiptsDir);
  if (!realReceiptsDir) {
    throw new CliError('receipt_outside_root', 'Configured receiptsDir does not exist', {
      exitCode: 3,
      retryable: false,
    });
  }

  const candidate = isAbsolute(receiptPath) ? resolve(receiptPath) : resolve(cwd, receiptPath);
  const lexicallyInside = (
    (isWithin(rawReceiptsDir, candidate) && candidate !== rawReceiptsDir)
    || (isWithin(realReceiptsDir, candidate) && candidate !== realReceiptsDir)
  );
  if (!lexicallyInside) {
    throw new CliError('receipt_outside_root', 'Receipt path must reside strictly inside configured receiptsDir', {
      exitCode: 3,
      retryable: false,
    });
  }

  let linkInfo;
  try {
    linkInfo = await lstat(candidate);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new CliError('receipt_not_found', 'Handoff receipt file not found inside receiptsDir', {
        exitCode: 3,
        retryable: false,
      });
    }
    throw error;
  }

  if (linkInfo.isSymbolicLink()) {
    throw new CliError('receipt_outside_root', 'Receipt path must not be a symbolic link', {
      exitCode: 3,
      retryable: false,
    });
  }
  if (!linkInfo.isFile()) {
    throw new CliError('invalid_receipt', 'Receipt path must reference a regular file', {
      exitCode: 3,
      retryable: false,
    });
  }

  const realCandidate = await realpath(candidate);
  if (!isWithin(realReceiptsDir, realCandidate) || realCandidate === realReceiptsDir) {
    throw new CliError('receipt_outside_root', 'Receipt path resolves outside configured receiptsDir', {
      exitCode: 3,
      retryable: false,
    });
  }

  const rawBytes = await readBounded(realCandidate, 2_000_000);
  const receiptSha256 = sha256(rawBytes);

  let parsed;
  try {
    parsed = JSON.parse(rawBytes.toString('utf8'));
  } catch {
    throw new CliError('invalid_receipt', 'Handoff receipt is not valid JSON', {
      exitCode: 3,
      retryable: false,
    });
  }

  let receipt;
  try {
    receipt = validate('handoff-receipt/v1', parsed, 'handoff-receipt/v1');
  } catch (error) {
    throw new CliError('invalid_receipt', `Handoff receipt schema validation failed: ${error.message}`, {
      exitCode: 3,
      retryable: false,
    });
  }

  if (receipt.cleanupEligible !== true) {
    throw new CliError('cleanup_not_eligible', 'Handoff receipt is not eligible for cleanup (cleanupEligible is false)', {
      exitCode: 3,
      retryable: false,
      details: { handoffId: receipt.handoffId, cleanupEligible: receipt.cleanupEligible },
    });
  }

  if (!SHA256_HEX_RE.test(receipt.artifactHashes.mp4) || !SHA256_HEX_RE.test(receipt.artifactHashes.metadata)) {
    throw new CliError('invalid_receipt', 'Receipt artifactHashes must be 64-char lowercase hex SHA-256 digests', {
      exitCode: 3,
      retryable: false,
    });
  }

  const expectedArtifactId = computeArtifactId(receipt.artifactHashes.mp4, receipt.artifactHashes.metadata);
  if (receipt.artifactId !== expectedArtifactId) {
    throw new CliError(
      'artifact_id_mismatch',
      'Receipt artifactId does not match canonical digest of receipt artifactHashes',
      {
        exitCode: 3,
        retryable: false,
        details: { handoffId: receipt.handoffId },
      },
    );
  }

  const expectedTargetDigest = computeTargetDigest(receipt.targets);
  if (receipt.targetDigest !== expectedTargetDigest) {
    throw new CliError(
      'target_digest_mismatch',
      'Receipt targetDigest does not match canonical target set digest',
      {
        exitCode: 3,
        retryable: false,
        details: { handoffId: receipt.handoffId },
      },
    );
  }

  for (const target of receipt.targets) {
    if (!ELIGIBLE_TARGET_STATES.has(target.state)) {
      throw new CliError(
        'target_not_eligible',
        `Handoff target ${target.platform}/${target.accountId} is in state ${target.state}; cleanup halted`,
        {
          exitCode: 3,
          retryable: false,
          details: {
            handoffId: receipt.handoffId,
            publishJobId: target.publishJobId,
            platform: target.platform,
            accountId: target.accountId,
            state: target.state,
          },
        },
      );
    }

    if (target.state === 'native_scheduled' || target.state === 'published') {
      const ev = target.evidence;
      const hasIdOrUrl = (
        (typeof ev?.remoteId === 'string' && ev.remoteId.trim().length > 0)
        || (typeof ev?.remoteUrl === 'string' && HTTP_URL_RE.test(ev.remoteUrl))
      );
      if (!ev || !hasIdOrUrl || !isValidRfc3339Utc(ev.confirmedAt)) {
        throw new CliError(
          'incomplete_target_evidence',
          `Handoff target ${target.platform}/${target.accountId} is missing required remote evidence or confirmedAt`,
          {
            exitCode: 3,
            retryable: false,
            details: {
              handoffId: receipt.handoffId,
              publishJobId: target.publishJobId,
              state: target.state,
            },
          },
        );
      }
    } else if (target.state === 'staged_local') {
      const ev = target.evidence;
      if (
        !ev
        || typeof ev.spoolId !== 'string'
        || !ev.spoolId.trim()
        || ev.artifactHashes?.mp4 !== receipt.artifactHashes.mp4
        || ev.artifactHashes?.metadata !== receipt.artifactHashes.metadata
      ) {
        throw new CliError(
          'staged_evidence_mismatch',
          `Handoff target ${target.platform}/${target.accountId} staged_local evidence does not match artifact hashes`,
          {
            exitCode: 3,
            retryable: false,
            details: {
              handoffId: receipt.handoffId,
              publishJobId: target.publishJobId,
              state: target.state,
            },
          },
        );
      }
    }
  }

  return {
    receipt,
    receiptPath: realCandidate,
    receiptSha256,
    targetCount: receipt.targets.length,
  };
}

async function buildProtectedZones(config, runDir = null) {
  const dirs = [];
  const files = [];

  const addDir = async (p, reason) => {
    if (!p) return;
    const raw = resolve(p);
    const real = await tryRealpath(raw);
    dirs.push({ raw, real, reason });
  };
  const addFile = async (p, reason) => {
    if (!p) return;
    const raw = resolve(p);
    const real = await tryRealpath(raw);
    files.push({ raw, real, reason });
  };

  for (const dir of config.paths.inputDirs ?? []) await addDir(dir, 'user_supplied_input');
  for (const dir of config.paths.templateDirs ?? []) await addDir(dir, 'protected_config_or_template');
  for (const dir of config.paths.assetDirs ?? []) await addDir(dir, 'protected_config_or_template');
  await addDir(config.paths.receiptsDir, 'protected_control_plane');
  await addDir(config.paths.pinsDir, 'protected_control_plane');
  await addDir(config.paths.cleanupDir, 'cleanup_journal');
  await addDir(join(config.paths.cacheDir, 'huggingface'), 'protected_model_cache');

  if (config.paths.historyDb) {
    await addFile(config.paths.historyDb, 'dedup_history_db');
    await addFile(`${config.paths.historyDb}-wal`, 'dedup_history_db');
    await addFile(`${config.paths.historyDb}-shm`, 'dedup_history_db');
  }
  if (runDir) {
    await addFile(join(runDir, 'run.json'), 'run_tombstone_metadata');
    await addFile(join(runDir, '.lock'), 'run_lock');
  }
  if (config.tts?.profiles) {
    for (const profile of Object.values(config.tts.profiles)) {
      if (profile?.voice?.kind === 'reference' && profile.voice.audioPath) {
        await addFile(profile.voice.audioPath, 'protected_reference_voice');
      }
    }
  }
  if (config.captions?.modelPath) {
    await addFile(config.captions.modelPath, 'protected_model_cache');
  }

  return { dirs, files };
}

function matchProtectedZone(targetPath, protectedZones) {
  const normalized = resolve(targetPath);
  if (BROWSER_PROFILE_RE.test(normalized)) {
    return 'protected_browser_profile';
  }
  for (const file of protectedZones.files) {
    if (normalized === file.raw || (file.real && normalized === file.real)) {
      return file.reason;
    }
  }
  for (const dir of protectedZones.dirs) {
    if (isWithin(dir.raw, normalized) || (dir.real && isWithin(dir.real, normalized))) {
      return dir.reason;
    }
  }
  return null;
}

async function buildCrossRunReferenceIndex(config, excludeRunId = null) {
  const runsDir = config.paths.runsDir;
  const snapshotsDir = join(dirname(runsDir), 'snapshots');
  const fileRefs = new Map(); // normalizedPath -> Set<runId>
  const artifactRefs = new Map(); // artifactId -> Set<runId>
  const voiceKeyRefs = new Map(); // voiceKey -> Set<runId>

  const addRef = (map, key, runId) => {
    if (!key) return;
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(runId);
  };

  const addFileRef = async (rawPath, runId) => {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return;
    const resolved = isAbsolute(rawPath) ? resolve(rawPath) : resolve(config.root, rawPath);
    addRef(fileRefs, resolved, runId);
    const real = await tryRealpath(resolved);
    if (real && real !== resolved) addRef(fileRefs, real, runId);
  };

  let entries;
  try {
    entries = await readdir(runsDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return { fileRefs, artifactRefs, voiceKeyRefs };
    throw error;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === excludeRunId) continue;
    const otherId = entry.name;
    const otherDir = join(runsDir, otherId);

    let otherRun = null;
    try {
      const rawRun = await readBounded(join(otherDir, 'run.json'), 2_000_000);
      otherRun = JSON.parse(rawRun.toString('utf8'));
    } catch {
      // Unreadable or missing run.json: conservatively inspect its refs so active data isn't deleted.
    }

    if (otherRun?.state === 'cleaned') continue;

    if (otherRun?.artifactId) addRef(artifactRefs, otherRun.artifactId, otherId);
    if (otherRun?.video?.artifactId) addRef(artifactRefs, otherRun.video.artifactId, otherId);
    if (otherRun?.video?.manifestPath) await addFileRef(otherRun.video.manifestPath, otherId);
    if (otherRun?.video?.publishMetaPath) await addFileRef(otherRun.video.publishMetaPath, otherId);
    if (otherRun?.video?.output) await addFileRef(otherRun.video.output, otherId);
    if (otherRun?.video?.checkpoints?.voice?.key) {
      addRef(voiceKeyRefs, otherRun.video.checkpoints.voice.key, otherId);
    }

    // Also inspect runs/<otherId>/media/voice-* checkpoint directory names.
    const mediaDir = join(otherDir, 'media');
    try {
      const mediaEntries = await readdir(mediaDir, { withFileTypes: true });
      for (const mEntry of mediaEntries) {
        if (mEntry.isDirectory() && mEntry.name.startsWith('voice-')) {
          addRef(voiceKeyRefs, mEntry.name.slice('voice-'.length), otherId);
        }
      }
    } catch {
      // Ignore missing media dir.
    }

    // Inspect source.json snapshotId reference.
    try {
      const rawSource = await readBounded(join(otherDir, 'source.json'), 12_100_000);
      const source = JSON.parse(rawSource.toString('utf8'));
      if (typeof source?.snapshotId === 'string' && source.snapshotId.trim()) {
        await addFileRef(join(snapshotsDir, `${source.snapshotId}.json`), otherId);
      }
    } catch {
      // Ignore missing or unreadable source.json.
    }

    // Inspect optional ownership.json references.
    try {
      const rawOwnership = await readBounded(join(otherDir, 'ownership.json'), 1_000_000);
      const ownership = JSON.parse(rawOwnership.toString('utf8'));
      for (const listKey of ['pipelineInputs', 'sharedInputs', 'ownedFiles']) {
        const items = Array.isArray(ownership?.[listKey]) ? ownership[listKey] : [];
        for (const item of items) {
          const itemPath = typeof item === 'string' ? item : item?.path;
          if (itemPath) await addFileRef(itemPath, otherId);
        }
      }
      if (Array.isArray(ownership?.voiceCacheKeys)) {
        for (const key of ownership.voiceCacheKeys) {
          if (typeof key === 'string' && key.trim()) addRef(voiceKeyRefs, key.trim(), otherId);
        }
      }
    } catch {
      // Ignore missing ownership.json.
    }
  }

  return { fileRefs, artifactRefs, voiceKeyRefs };
}

function getFileReferrers(fileRefs, rawPath, realPath) {
  const ids = new Set();
  const resolved = resolve(rawPath);
  for (const id of fileRefs.get(resolved) ?? []) ids.add(id);
  if (realPath) {
    for (const id of fileRefs.get(realPath) ?? []) ids.add(id);
  }
  return [...ids].sort();
}

async function collectRegularFilesStrict(dirPath, { kind, skipRootLock = false, signal }) {
  const results = [];
  async function walk(current, depth) {
    signal?.throwIfAborted();
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const fullPath = join(current, entry.name);
      if (skipRootLock && depth === 0 && entry.name === '.lock') continue;
      const info = await lstat(fullPath);
      if (info.isSymbolicLink()) {
        throw new CliError(
          'symlink_not_allowed',
          'Cleanup halted: unexpected symbolic link detected inside owned run directory',
          { exitCode: 3, retryable: false, details: { kind } },
        );
      }
      if (info.isDirectory()) {
        if (entry.name.endsWith('.lock')) {
          if (await isDirRunLockActive(fullPath)) {
            throw new CliError('run_active', 'Cleanup halted: checkpoint lock is active in another process', {
              exitCode: 3,
              retryable: true,
            });
          }
          continue;
        }
        await walk(fullPath, depth + 1);
      } else if (info.isFile()) {
        results.push(fullPath);
      } else {
        throw new CliError(
          'invalid_file_type',
          'Cleanup halted: unexpected non-regular file inside owned run directory',
          { exitCode: 3, retryable: false, details: { kind } },
        );
      }
    }
  }
  await walk(dirPath, 0);
  return results;
}

async function pruneEmptyOwnedDirs(dirPath, stopAtDir) {
  const realStop = await tryRealpath(stopAtDir);
  if (!realStop) return;

  async function prune(current) {
    const realCurrent = await tryRealpath(current);
    if (!realCurrent || !isWithin(realStop, realCurrent) || realCurrent === realStop) return;
    let entries;
    try {
      entries = await readdir(realCurrent, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        await prune(join(realCurrent, entry.name));
      }
    }
    try {
      const remaining = await readdir(realCurrent);
      if (remaining.length === 0) {
        await rmdir(realCurrent);
      }
    } catch {
      // Ignore non-empty or already-removed dirs.
    }
  }

  await prune(dirPath);
}

async function computeAllowedRoots(config, runId) {
  const exportRaw = resolve(config.paths.outputDir);
  const runRaw = resolve(join(config.paths.runsDir, runId));
  const snapshotsRaw = resolve(join(dirname(config.paths.runsDir), 'snapshots'));
  const cacheRaw = resolve(config.paths.cacheDir);

  const roots = [
    { name: 'exportRoot', rawRoot: exportRaw, realRoot: await tryRealpath(exportRaw) },
    { name: 'runDir', rawRoot: runRaw, realRoot: await tryRealpath(runRaw) },
    { name: 'snapshotsDir', rawRoot: snapshotsRaw, realRoot: await tryRealpath(snapshotsRaw) },
    { name: 'cacheDir', rawRoot: cacheRaw, realRoot: await tryRealpath(cacheRaw) },
  ];
  return roots;
}

async function validateDeletionTarget(rawPath, {
  allowedRoots,
  protectedZones,
  expectedSha256,
  kind,
  requireExists = true,
  signal,
}) {
  const resolvedPath = resolve(rawPath);
  const matchedRoot = allowedRoots.find((r) => (
    (isWithin(r.rawRoot, resolvedPath) && resolvedPath !== r.rawRoot)
    || (r.realRoot && isWithin(r.realRoot, resolvedPath) && resolvedPath !== r.realRoot)
  ));

  if (!matchedRoot) {
    throw new CliError(
      'path_outside_root',
      'Cleanup halted: ownership entry resolves outside allowed storage roots',
      { exitCode: 3, retryable: false, details: { kind } },
    );
  }

  const lexicalProtected = matchProtectedZone(resolvedPath, protectedZones);
  if (lexicalProtected) {
    throw new CliError(
      'protected_path_violation',
      `Cleanup halted: ownership entry targets a protected resource (${lexicalProtected})`,
      { exitCode: 3, retryable: false, details: { kind, reason: lexicalProtected } },
    );
  }

  let info;
  try {
    info = await lstat(resolvedPath);
  } catch (error) {
    if (error.code === 'ENOENT') {
      if (requireExists) {
        throw new CliError(
          'owned_file_missing',
          'Cleanup halted: expected owned file is missing before journal initialization',
          { exitCode: 3, retryable: false, details: { kind } },
        );
      }
      return { exists: false, resolvedPath, root: matchedRoot.name };
    }
    throw error;
  }

  if (info.isSymbolicLink()) {
    throw new CliError(
      'symlink_not_allowed',
      'Cleanup halted: unexpected symbolic link detected in ownership inventory',
      { exitCode: 3, retryable: false, details: { kind } },
    );
  }
  if (!info.isFile()) {
    throw new CliError(
      'invalid_file_type',
      'Cleanup halted: expected regular file in ownership inventory',
      { exitCode: 3, retryable: false, details: { kind } },
    );
  }

  const realTarget = await realpath(resolvedPath);
  const realParent = await realpath(dirname(resolvedPath));
  if (
    !matchedRoot.realRoot
    || !isWithin(matchedRoot.realRoot, realTarget)
    || !isWithin(matchedRoot.realRoot, realParent)
    || realTarget === matchedRoot.realRoot
  ) {
    throw new CliError(
      'symlink_escape',
      'Cleanup halted: path resolves via symlink outside allowed storage root',
      { exitCode: 3, retryable: false, details: { kind } },
    );
  }

  const realProtected = matchProtectedZone(realTarget, protectedZones);
  if (realProtected) {
    throw new CliError(
      'protected_path_violation',
      `Cleanup halted: target resolves into a protected resource (${realProtected})`,
      { exitCode: 3, retryable: false, details: { kind, reason: realProtected } },
    );
  }

  const actualSha256 = await hashFile(realTarget, signal);
  if (expectedSha256 && actualSha256 !== expectedSha256) {
    throw new CliError(
      'file_hash_mismatch',
      'Cleanup halted: file hash does not match expected artifact or ownership digest',
      { exitCode: 3, retryable: false, details: { kind } },
    );
  }

  return {
    exists: true,
    realPath: realTarget,
    root: matchedRoot.name,
    sha256: actualSha256,
    bytes: info.size,
  };
}

export function createCleanupService(config, { artifacts, history } = {}) {
  const exportRoot = resolve(config.paths.outputDir);
  const runsDir = resolve(config.paths.runsDir);
  const snapshotsDir = resolve(join(dirname(runsDir), 'snapshots'));
  const cacheDir = resolve(config.paths.cacheDir);
  const cleanupDir = resolve(config.paths.cleanupDir);
  const pinsDir = resolve(config.paths.pinsDir);
  const receiptsDir = resolve(config.paths.receiptsDir);

  function journalPathFor(runId) {
    return join(cleanupDir, `${runId}.json`);
  }

  async function loadJournal(runId) {
    const path = journalPathFor(runId);
    try {
      const raw = await readBounded(path, 4_000_000);
      const parsed = JSON.parse(raw.toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || parsed.runId !== runId) {
        throw new CliError('cleanup_journal_corrupt', 'Cleanup journal is corrupt or mismatched', {
          exitCode: 3,
          retryable: false,
        });
      }
      return parsed;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      if (error instanceof CliError) throw error;
      throw new CliError('cleanup_journal_corrupt', 'Cleanup journal could not be read', {
        exitCode: 3,
        retryable: false,
      });
    }
  }

  async function saveJournal(journal) {
    await mkdir(cleanupDir, { recursive: true, mode: 0o700 });
    journal.updatedAt = new Date().toISOString();
    await atomicWrite(journalPathFor(journal.runId), json(journal));
  }

  async function purgeContent({ runId, planSha256, dryRun = false, signal, onAfterFileDeleted } = {}) {
    if (!UUID_RE.test(runId) || !SHA256_HEX_RE.test(planSha256)) {
      throw new CliError('invalid_arguments', 'Provide a valid run ID and plan SHA-256', { exitCode: 2 });
    }
    const initialRun = await artifacts.tryLoad(runId);
    if (!initialRun) throw new CliError('not_found', 'Run not found', { exitCode: 3 });
    return artifacts.lock(runId, async () => {
      const run = await artifacts.load(runId);
      const runDir = artifacts.runPath(runId);
      const runInfo = await lstat(runDir);
      if (!runInfo.isDirectory() || runInfo.isSymbolicLink()) {
        throw new CliError('symlink_not_allowed', 'Invalid content run directory', { exitCode: 3 });
      }
      const journalFile = join(cleanupDir, `${runId}.content.json`);
      let journal;
      try {
        journal = JSON.parse(await readBounded(journalFile, 4_000_000));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (journal && (journal.runId !== runId || journal.planSha256 !== planSha256
        || !Array.isArray(journal.plan) || journal.schemaVersion !== 1)) {
        throw new CliError('cleanup_journal_conflict', 'Content purge journal does not match the expected plan', { exitCode: 3 });
      }
      const purging = journal && run.state === 'cleaned' && !run.artifacts;
      if (!purging && (!canPurgeContent(run) || run.artifacts['plan.json'] !== planSha256)) {
        throw new CliError('content_purge_blocked', 'Only an unchanged draft without a video run can be purged', { exitCode: 3 });
      }

      const owned = new Map([
        ['generation', 'draft'], ['template', 'template_snapshot'],
        ['media', 'checkpoint'], ['references', 'reference_snapshot'],
      ]);
      const allowedRoots = (await computeAllowedRoots(config, runId)).filter(({ name }) => name === 'runDir');
      const protectedZones = await buildProtectedZones(config, runDir);
      const refs = await buildCrossRunReferenceIndex(config, runId);
      const check = async (path, kind, expectedSha256, requireExists) => {
        const checked = await validateDeletionTarget(path, {
          kind, expectedSha256, requireExists, allowedRoots, protectedZones, signal,
        });
        if (checked.exists && getFileReferrers(refs.fileRefs, path, checked.realPath).length) {
          throw new CliError('content_purge_blocked', 'A content file is referenced by another run', { exitCode: 3 });
        }
        return checked;
      };

      const resumed = Boolean(journal);
      if (!journal) {
        await artifacts.committed(run);
        await artifacts.snapshots(run);
        const files = [{
          path: join(runDir, 'source.json'), kind: 'source_snapshot', expected: run.sourceHash,
        }];
        for (const [folder, kind] of owned) {
          const dir = join(runDir, folder);
          const info = await lstat(dir).catch((error) => {
            if (error.code !== 'ENOENT') throw error;
            return null;
          });
          if (!info) continue;
          if (!info.isDirectory() || info.isSymbolicLink()) {
            throw new CliError('symlink_not_allowed', 'Invalid content subdirectory', { exitCode: 3 });
          }
          for (const path of await collectRegularFilesStrict(dir, { kind, signal })) {
            files.push({ path, kind, expected: folder === 'generation' ? run.artifacts[basename(path)] : undefined });
          }
        }
        const plan = [];
        for (const { path, kind, expected } of files) {
          const checked = await check(path, kind, expected, true);
          plan.push({ path, kind, sha256: checked.sha256, bytes: checked.bytes });
        }
        journal = { schemaVersion: 1, runId, planSha256, plan };
      }
      const items = journal.plan.map(({ kind, bytes }) => ({ kind, bytes }));
      if (dryRun) return { runId, state: 'ready', dryRun: true, items };
      if (!resumed) {
        await mkdir(cleanupDir, { recursive: true, mode: 0o700 });
        await atomicWrite(journalFile, json(journal));
      }
      if (!purging) {
        run.schemaVersion = 2;
        run.state = 'cleaned';
        delete run.artifacts;
        run.generation = {};
        await artifacts.save(run);
      }
      for (const { path, kind, sha256: hash } of journal.plan) {
        if (!SHA256_HEX_RE.test(hash) || (kind === 'source_snapshot'
          ? path !== join(runDir, 'source.json')
          : ![...owned].some(([folder, type]) => kind === type && path !== join(runDir, folder) && isWithin(join(runDir, folder), path)))) {
          throw new CliError('cleanup_journal_corrupt', 'Invalid content purge journal entry', { exitCode: 3 });
        }
        const checked = await check(path, kind, hash, false);
        if (checked.exists) {
          await unlink(checked.realPath);
          await onAfterFileDeleted?.({ kind });
        }
      }
      for (const folder of owned.keys()) await pruneEmptyOwnedDirs(join(runDir, folder), runDir);
      history?.markCleaned(runId, { ignoreMissing: true });
      return { runId, state: 'purged', dryRun: false, items, resumed };
    }, { wait: false, signal });
  }

  async function verifyRunManifestAgainstReceipt(run, runId, receipt, signal) {
    const runArtifactId = run.artifactId ?? run.video?.artifactId;
    if (!runArtifactId || !ARTIFACT_ID_RE.test(runArtifactId)) {
      throw new CliError('artifact_not_found', `Run ${runId} does not have a committed artifactId`, {
        exitCode: 3,
        retryable: false,
      });
    }
    if (runArtifactId !== receipt.artifactId) {
      throw new CliError('artifact_id_mismatch', 'Receipt artifactId does not match run artifactId', {
        exitCode: 3,
        retryable: false,
        details: { runId },
      });
    }

    const digestHex = receipt.artifactId.slice('sha256:'.length);
    const defaultManifestPath = join(exportRoot, `manifest-${digestHex}.json`);
    const manifestPath = run.video?.manifestPath ? resolve(run.video.manifestPath) : defaultManifestPath;

    const realExportRoot = await tryRealpath(exportRoot);
    if (!realExportRoot) {
      throw new CliError('manifest_not_found', 'Configured export root does not exist', {
        exitCode: 3,
        retryable: false,
      });
    }
    const manifestLexicalOk = (
      isWithin(exportRoot, manifestPath)
      || isWithin(realExportRoot, manifestPath)
    );
    if (!manifestLexicalOk) {
      throw new CliError('path_outside_root', 'Run manifest path escapes configured export root', {
        exitCode: 3,
        retryable: false,
      });
    }

    let manifestLstat;
    try {
      manifestLstat = await lstat(manifestPath);
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new CliError('manifest_not_found', 'Committed artifact manifest not found under export root', {
          exitCode: 3,
          retryable: false,
        });
      }
      throw error;
    }
    if (manifestLstat.isSymbolicLink() || !manifestLstat.isFile()) {
      throw new CliError('symlink_not_allowed', 'Artifact manifest must be a regular non-symlink file', {
        exitCode: 3,
        retryable: false,
      });
    }

    const realManifestPath = await realpath(manifestPath);
    if (!isWithin(realExportRoot, realManifestPath)) {
      throw new CliError('symlink_escape', 'Artifact manifest resolves outside export root', {
        exitCode: 3,
        retryable: false,
      });
    }

    let verified;
    try {
      verified = await validatePublishedArtifact({
        manifestPath: realManifestPath,
        exportRoot: realExportRoot,
        expectedRunId: runId,
        expectedArtifactId: receipt.artifactId,
        signal,
      });
    } catch (error) {
      throw new CliError('artifact_integrity_mismatch', `Artifact verification failed: ${error.message}`, {
        exitCode: 3,
        retryable: false,
      });
    }

    if (
      verified.manifest.video.sha256 !== receipt.artifactHashes.mp4
      || verified.videoDigest.sha256 !== receipt.artifactHashes.mp4
      || verified.manifest.publishMeta.sha256 !== receipt.artifactHashes.metadata
      || verified.metaDigest.sha256 !== receipt.artifactHashes.metadata
    ) {
      throw new CliError(
        'artifact_hash_mismatch',
        'Receipt artifactHashes do not match committed manifest and on-disk artifact files',
        { exitCode: 3, retryable: false },
      );
    }

    return {
      manifestPath: realManifestPath,
      ...verified,
    };
  }

  async function buildCleanupInventory({ run, runId, receipt, verifiedArtifact, signal, videoOnly = false }) {
    const runDir = artifacts.runPath(runId);
    const allowedRoots = await computeAllowedRoots(config, runId);
    const protectedZones = await buildProtectedZones(config, runDir);
    const refIndex = await buildCrossRunReferenceIndex(config, runId);

    const toDelete = [];
    const kept = [];
    const seenDelete = new Set();
    const seenKept = new Set();

    const recordKept = (filePath, kind, reason, extra = {}) => {
      const key = resolve(filePath);
      if (seenKept.has(key)) return;
      seenKept.add(key);
      kept.push({ path: key, kind, reason, ...extra });
    };

    const recordDelete = async (rawPath, kind, { expectedSha256, requireExists = true } = {}) => {
      const checked = await validateDeletionTarget(rawPath, {
        allowedRoots,
        protectedZones,
        expectedSha256,
        kind,
        requireExists,
        signal,
      });
      if (!checked.exists) return;
      if (seenDelete.has(checked.realPath)) return;
      seenDelete.add(checked.realPath);
      toDelete.push({
        path: checked.realPath,
        kind,
        root: checked.root,
        expectedSha256: checked.sha256,
        bytes: checked.bytes,
        status: 'pending',
        deletedAt: null,
      });
    };

    // 1. Exported artifact files (manifest first so preview/discovery immediately stops seeing it).
    const otherArtifactOwners = [...(refIndex.artifactRefs.get(receipt.artifactId) ?? [])].sort();
    if (otherArtifactOwners.length > 0) {
      recordKept(verifiedArtifact.manifestPath, 'artifact_manifest', 'shared_artifact_with_other_runs', {
        referencedByRunIds: otherArtifactOwners,
      });
      recordKept(verifiedArtifact.videoPath, 'artifact_video', 'shared_artifact_with_other_runs', {
        referencedByRunIds: otherArtifactOwners,
      });
      recordKept(verifiedArtifact.publishMetaPath, 'artifact_meta', 'shared_artifact_with_other_runs', {
        referencedByRunIds: otherArtifactOwners,
      });
    } else {
      await recordDelete(verifiedArtifact.manifestPath, 'artifact_manifest');
      await recordDelete(verifiedArtifact.videoPath, 'artifact_video', {
        expectedSha256: receipt.artifactHashes.mp4,
      });
      await recordDelete(verifiedArtifact.publishMetaPath, 'artifact_meta', {
        expectedSha256: receipt.artifactHashes.metadata,
      });
      if (run.video?.output) {
        const outputReal = await tryRealpath(resolve(run.video.output));
        if (outputReal && outputReal !== verifiedArtifact.videoPath) {
          const outputRefs = getFileReferrers(refIndex.fileRefs, run.video.output, outputReal);
          if (outputRefs.length > 0) {
            recordKept(outputReal, 'artifact_video_copy', 'shared_with_other_runs', {
              referencedByRunIds: outputRefs,
            });
          } else {
            await recordDelete(run.video.output, 'artifact_video_copy', {
              expectedSha256: receipt.artifactHashes.mp4,
              requireExists: false,
            });
          }
        }
      }
    }

    // 2. Run private media checkpoints (runs/<runId>/media/**).
    const mediaFiles = await collectRegularFilesStrict(join(runDir, 'media'), {
      kind: 'checkpoint',
      signal,
    });
    for (const file of mediaFiles) {
      await recordDelete(file, 'checkpoint');
    }
    if (videoOnly) return { toDelete, kept, allowedRoots, protectedZones };

    // 3. Run private reference copy (runs/<runId>/references/**) — NOT the original voice ref audio!
    const runRefFiles = await collectRegularFilesStrict(join(runDir, 'references'), {
      kind: 'run_reference',
      signal,
    });
    for (const file of runRefFiles) {
      await recordDelete(file, 'run_reference');
    }

    // 4. Source snapshot / user input inspection from runs/<runId>/source.json.
    try {
      const rawSource = await readBounded(join(runDir, 'source.json'), 12_100_000);
      const source = JSON.parse(rawSource.toString('utf8'));
      if (typeof source?.snapshotId === 'string' && source.snapshotId.trim()) {
        const snapPath = join(snapshotsDir, `${source.snapshotId}.json`);
        const snapReal = await tryRealpath(snapPath);
        if (snapReal) {
          const referrers = getFileReferrers(refIndex.fileRefs, snapPath, snapReal);
          if (referrers.length > 0) {
            recordKept(snapReal, 'pipeline_input', 'shared_with_other_runs', {
              referencedByRunIds: referrers,
            });
          } else {
            await recordDelete(snapPath, 'pipeline_input');
          }
        }
      }
      if (source?.kind === 'file' && typeof source?.provenance?.name === 'string') {
        for (const inputDir of config.paths.inputDirs ?? []) {
          const candidateInput = join(inputDir, source.provenance.name);
          const realInput = await tryRealpath(candidateInput);
          if (realInput) {
            recordKept(realInput, 'user_input', 'user_supplied_input');
          }
        }
      }
    } catch (error) {
      if (error instanceof CliError) throw error;
      if (error.code !== 'ENOENT') throw error;
    }

    // 5. Optional explicit ownership manifest (runs/<runId>/ownership.json).
    const ownershipFile = join(runDir, 'ownership.json');
    let ownership = null;
    try {
      const rawOwnership = await readBounded(ownershipFile, 1_000_000);
      ownership = JSON.parse(rawOwnership.toString('utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw new CliError('invalid_ownership_record', 'Run ownership.json could not be parsed', {
          exitCode: 3,
          retryable: false,
        });
      }
    }

    if (ownership && typeof ownership === 'object') {
      const resolveEntryPath = (raw) => (isAbsolute(raw) ? resolve(raw) : resolve(config.root, raw));

      const userInputs = Array.isArray(ownership.userInputs) ? ownership.userInputs : [];
      for (const item of userInputs) {
        const rawPath = typeof item === 'string' ? item : item?.path;
        if (typeof rawPath === 'string' && rawPath.trim()) {
          const resolved = resolveEntryPath(rawPath);
          const real = (await tryRealpath(resolved)) ?? resolved;
          recordKept(real, 'user_input', 'user_supplied_input');
        }
      }

      const pipelineInputs = Array.isArray(ownership.pipelineInputs) ? ownership.pipelineInputs : [];
      for (const item of pipelineInputs) {
        const rawPath = typeof item === 'string' ? item : item?.path;
        const expectedSha = typeof item === 'object' ? item?.sha256 : undefined;
        if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
        const resolved = resolveEntryPath(rawPath);
        const isUserInputDir = (config.paths.inputDirs ?? []).some((dir) => isWithin(resolve(dir), resolved));
        if (isUserInputDir) {
          recordKept((await tryRealpath(resolved)) ?? resolved, 'user_input', 'user_supplied_input');
          continue;
        }
        const real = await tryRealpath(resolved);
        const referrers = getFileReferrers(refIndex.fileRefs, resolved, real);
        if (referrers.length > 0) {
          recordKept(real ?? resolved, 'pipeline_input', 'shared_with_other_runs', {
            referencedByRunIds: referrers,
          });
          continue;
        }
        await recordDelete(resolved, 'pipeline_input', { expectedSha256: expectedSha, requireExists: true });
      }

      const ownedFiles = Array.isArray(ownership.ownedFiles) ? ownership.ownedFiles : [];
      for (const item of ownedFiles) {
        const rawPath = typeof item === 'string' ? item : item?.path;
        const kind = (typeof item === 'object' && typeof item?.kind === 'string') ? item.kind : 'owned_file';
        const expectedSha = typeof item === 'object' ? item?.sha256 : undefined;
        if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
        const resolved = resolveEntryPath(rawPath);
        await recordDelete(resolved, kind, { expectedSha256: expectedSha, requireExists: true });
      }
    }

    // 6. Explicitly record key protected resources in `kept[]` for audit visibility.
    recordKept(join(runDir, 'run.json'), 'run_metadata', 'run_tombstone_metadata');
    if (config.paths.historyDb && existsSync(config.paths.historyDb)) {
      recordKept(config.paths.historyDb, 'history_db', 'dedup_history_db');
    }
    if (config.tts?.profiles) {
      for (const profile of Object.values(config.tts.profiles)) {
        if (profile?.voice?.kind === 'reference' && profile.voice.audioPath && existsSync(profile.voice.audioPath)) {
          recordKept(profile.voice.audioPath, 'reference_voice', 'protected_reference_voice');
        }
      }
    }
    const hfDir = join(cacheDir, 'huggingface');
    if (existsSync(hfDir)) {
      recordKept(hfDir, 'model_cache', 'protected_model_cache');
    }

    return { toDelete, kept, allowedRoots, protectedZones };
  }

  async function finalizeTombstone(run, receipt, receiptSha256, journal) {
    const cleanedAt = new Date().toISOString();
    const deletedCount = journal.plan.filter((item) => item.status === 'deleted' || item.status === 'already_deleted').length;
    const keptCount = journal.kept.length;
    const jPath = journalPathFor(run.id);

    if (run.schemaVersion === 1) run.schemaVersion = 2;
    run.state = 'cleaned';
    run.artifactId = receipt.artifactId;
    if (run.video) {
      run.video.state = 'cleaned';
      delete run.video.output;
      delete run.video.manifestPath;
      delete run.video.publishMetaPath;
      delete run.video.checkpoints;
    }
    run.cleanup = {
      state: 'cleaned',
      cleanedAt,
      ...(receipt.handoffId ? { handoffId: receipt.handoffId, receiptSha256 } : { discarded: true }),
      artifactId: receipt.artifactId,
      journalPath: jPath,
      deletedCount,
      keptCount,
    };
    await artifacts.save(run);

    history?.markCleaned(run.id, {
      artifactId: receipt.artifactId,
      cleanedAt,
      ignoreMissing: true,
    });

    journal.state = 'completed';
    journal.completedAt = cleanedAt;
    delete journal.error;
    await saveJournal(journal);

    return { cleanedAt, deletedCount, keptCount, journalPath: jPath };
  }

  async function executeJournalPlan(journal, { runId, signal, onAfterFileDeleted }) {
    const runDir = artifacts.runPath(runId);
    const allowedRoots = await computeAllowedRoots(config, runId);
    const protectedZones = await buildProtectedZones(config, runDir);
    let newlyDeleted = 0;

    for (const entry of journal.plan) {
      signal?.throwIfAborted();
      if (entry.status === 'deleted' || entry.status === 'already_deleted') continue;

      let checked;
      try {
        checked = await validateDeletionTarget(entry.path, {
          allowedRoots,
          protectedZones,
          expectedSha256: entry.expectedSha256,
          kind: entry.kind,
          requireExists: false,
          signal,
        });
      } catch (error) {
        if (error instanceof CliError && error.code === 'file_hash_mismatch') {
          entry.status = 'conflict';
          journal.state = 'conflict';
          journal.error = 'file_content_changed';
          await saveJournal(journal);
          throw new CliError(
            'cleanup_file_conflict',
            'File content was replaced since cleanup journal was recorded; halting without deleting replaced file',
            { exitCode: 3, retryable: false, details: { kind: entry.kind } },
          );
        }
        throw error;
      }

      if (!checked.exists) {
        entry.status = 'already_deleted';
        entry.deletedAt = new Date().toISOString();
        await saveJournal(journal);
        continue;
      }

      await unlink(checked.realPath);
      newlyDeleted += 1;
      entry.status = 'deleted';
      entry.deletedAt = new Date().toISOString();
      await saveJournal(journal);

      if (onAfterFileDeleted) {
        await onAfterFileDeleted({
          entry,
          deletedSoFar: newlyDeleted,
          journalPath: journalPathFor(runId),
        });
      }
    }

    // Prune empty owned subdirectories strictly within exportRoot/artifacts/<digest>, runDir/media, runDir/references.
    const digestHex = journal.artifactId.slice('sha256:'.length);
    await pruneEmptyOwnedDirs(join(exportRoot, 'artifacts', digestHex), join(exportRoot, 'artifacts'));
    await pruneEmptyOwnedDirs(join(runDir, 'media'), runDir);
    await pruneEmptyOwnedDirs(join(runDir, 'references'), runDir);
  }

  /**
   * Execute or dry-run receipt-verified cleanup for a single run.
   */
  async function cleanup({
    runId,
    receiptPath,
    discardArtifact,
    dryRun = false,
    signal,
    onEvent,
    onAfterFileDeleted,
  }) {
    if (typeof runId !== 'string' || !UUID_RE.test(runId)) {
      throw new CliError('invalid_arguments', 'Invalid run ID', { exitCode: 2, retryable: false });
    }

    const videoOnly = Boolean(discardArtifact);
    if (videoOnly && (receiptPath || !ARTIFACT_ID_RE.test(discardArtifact.artifactId)
        || !SHA256_HEX_RE.test(discardArtifact.artifactHashes?.mp4)
        || !SHA256_HEX_RE.test(discardArtifact.artifactHashes?.metadata))) {
      throw new CliError('invalid_arguments', 'Discard requires the exact artifact ID and both artifact hashes', { exitCode: 2 });
    }
    const verifiedReceipt = videoOnly
      ? { receipt: { ...discardArtifact, handoffId: null, targets: [], targetDigest: null }, receiptSha256: null }
      : await verifyHandoffReceiptFile({ receiptPath, receiptsDir, cwd: config.cwd });
    const { receipt, receiptSha256 } = verifiedReceipt;

    // 2. Load run (verifying existence before taking locks or dry-running).
    const initialRun = await artifacts.tryLoad(runId);
    if (!initialRun) {
      throw new CliError('not_found', `Run ${runId} not found`, { exitCode: 3, retryable: false });
    }

    // 3. Dry-run path: zero disk mutations, zero journals, zero lock file creation.
    if (dryRun) {
      if (initialRun.state === 'cleaned') {
        if (initialRun.artifactId && initialRun.artifactId !== receipt.artifactId) {
          throw new CliError('artifact_id_mismatch', 'Receipt artifactId does not match cleaned run artifactId', {
            exitCode: 3,
            retryable: false,
          });
        }
        return {
          dryRun: true,
          alreadyCleaned: true,
          state: 'cleaned',
          runId,
          artifactId: receipt.artifactId,
          handoffId: receipt.handoffId,
          receiptSha256,
          pinned: false,
          toDelete: [],
          kept: initialRun.cleanup ? [{ path: join(artifacts.runPath(runId), 'run.json'), kind: 'run_metadata', reason: 'run_tombstone_metadata' }] : [],
          receiptSummary: {
            handoffId: receipt.handoffId,
            artifactId: receipt.artifactId,
            targetDigest: receipt.targetDigest,
            targetCount: receipt.targets.length,
            cleanupEligible: receipt.cleanupEligible,
          },
        };
      }

      const verifiedArtifact = await verifyRunManifestAgainstReceipt(initialRun, runId, receipt, signal);
      const inventory = await buildCleanupInventory({
        run: initialRun,
        runId,
        receipt,
        verifiedArtifact,
        signal,
        videoOnly,
      });
      const pinned = await isArtifactPinned(pinsDir, receipt.artifactId);

      return {
        dryRun: true,
        alreadyCleaned: false,
        state: initialRun.video?.state === 'completed' ? 'rendered' : initialRun.state,
        runId,
        artifactId: receipt.artifactId,
        handoffId: receipt.handoffId,
        receiptSha256,
        pinned,
        toDelete: inventory.toDelete.map(({ path, kind, root, expectedSha256, bytes }) => ({
          path,
          kind,
          root,
          sha256: expectedSha256,
          bytes,
        })),
        kept: inventory.kept,
        receiptSummary: {
          handoffId: receipt.handoffId,
          artifactId: receipt.artifactId,
          targetDigest: receipt.targetDigest,
          targetCount: receipt.targets.length,
          cleanupEligible: receipt.cleanupEligible,
        },
      };
    }

    // 4. Real execution: acquire non-blocking run lock FIRST.
    return artifacts.lock(runId, async () => {
      onEvent?.('cleanup.started', { runId });
      const run = await artifacts.load(runId);
      const existingJournal = await loadJournal(runId);

      // Idempotent completion check when run is already cleaned.
      if (run.state === 'cleaned') {
        if (run.artifactId && run.artifactId !== receipt.artifactId) {
          throw new CliError('artifact_id_mismatch', 'Receipt artifactId does not match cleaned run artifactId', {
            exitCode: 3,
            retryable: false,
          });
        }
        if (existingJournal && existingJournal.handoffId !== receipt.handoffId) {
          throw new CliError('cleanup_journal_conflict', 'Run was already cleaned under a different handoffId', {
            exitCode: 3,
            retryable: false,
          });
        }
        return {
          dryRun: false,
          alreadyCleaned: true,
          resumed: false,
          state: 'cleaned',
          runId,
          artifactId: receipt.artifactId,
          handoffId: receipt.handoffId,
          receiptSha256,
          journalPath: journalPathFor(runId),
          deleted: existingJournal?.plan ?? [],
          kept: existingJournal?.kept ?? [],
        };
      }

      // Check existing in-progress journal vs fresh inventory.
      let journal = null;
      let resumed = false;
      if (existingJournal) {
        if (
          existingJournal.artifactId !== receipt.artifactId
          || existingJournal.handoffId !== receipt.handoffId
          || existingJournal.artifactHashes?.mp4 !== receipt.artifactHashes.mp4
          || existingJournal.artifactHashes?.metadata !== receipt.artifactHashes.metadata
        ) {
          throw new CliError(
            'cleanup_journal_conflict',
            'Existing cleanup journal for this run does not match the provided receipt',
            { exitCode: 3, retryable: false },
          );
        }
        journal = existingJournal;
        resumed = true;
      }

      let freshInventory = null;
      if (!journal) {
        // Fresh cleanup: verify manifest, on-disk hashes, and full ownership inventory BEFORE acquiring pin or writing journal!
        const verifiedArtifact = await verifyRunManifestAgainstReceipt(run, runId, receipt, signal);
        freshInventory = await buildCleanupInventory({
          run,
          runId,
          receipt,
          verifiedArtifact,
          signal,
          videoOnly,
        });
      }

      // Acquire shared OS-level flock(2) LOCK_EX | LOCK_NB on <pinsDir>/<artifactId-hex>.lock.
      // If Studio preview holds LOCK_SH (or another cleanup holds LOCK_EX), halt safely with exit 3!
      return withArtifactCleanupLock(pinsDir, receipt.artifactId, async () => {
        // Also guard against concurrent export commit in publishArtifactV1 (<exportRoot>/.locks/<digest>.lock).
        const digestHex = receipt.artifactId.slice('sha256:'.length);
        const exportLocksDir = join(exportRoot, '.locks');
        const exportLockPath = join(exportLocksDir, `${digestHex}.lock`);
        const runProtectedExecution = async () => {
          if (!journal) {
            const startedAt = new Date().toISOString();
            journal = {
              schemaVersion: 1,
              runId,
              artifactId: receipt.artifactId,
              handoffId: receipt.handoffId,
              receiptSha256,
              artifactHashes: { ...receipt.artifactHashes },
              targetDigest: receipt.targetDigest,
              state: 'in_progress',
              startedAt,
              updatedAt: startedAt,
              completedAt: null,
              plan: freshInventory.toDelete,
              kept: freshInventory.kept,
            };
            // Persist durable cleanup journal BEFORE deleting the first file!
            await saveJournal(journal);
            onEvent?.('cleanup.journal_saved', { runId });
          } else {
            onEvent?.('cleanup.resumed', { runId });
          }

          await executeJournalPlan(journal, { runId, signal, onAfterFileDeleted });
          const finalized = await finalizeTombstone(run, receipt, receiptSha256, journal);
          onEvent?.('cleanup.completed', { runId });

          return {
            dryRun: false,
            alreadyCleaned: false,
            resumed,
            state: 'cleaned',
            runId,
            artifactId: receipt.artifactId,
            handoffId: receipt.handoffId,
            receiptSha256,
            cleanedAt: finalized.cleanedAt,
            journalPath: finalized.journalPath,
            deletedCount: finalized.deletedCount,
            keptCount: finalized.keptCount,
            deleted: journal.plan.map(({ path, kind, status, expectedSha256, bytes, deletedAt }) => ({
              path,
              kind,
              status,
              sha256: expectedSha256,
              bytes,
              deletedAt,
            })),
            kept: journal.kept,
          };
        };

        if (existsSync(exportLocksDir)) {
          return withRunLock(exportLockPath, runProtectedExecution, { wait: false, signal });
        }
        return runProtectedExecution();
      });
    }, { wait: false, signal });
  }

  /**
   * Sweep verified orphan runs (> orphanDays, default 7) and unused WAV cache entries (> wavCacheDays, default 14).
   * NEVER deletes rendered / awaiting-approval / dispatch_unknown / unverified MP4 artifacts by age alone.
   */
  async function cleanupOrphans({ now, dryRun = false, signal, onEvent } = {}) {
    let nowDate;
    if (now !== undefined) {
      if (typeof now !== 'string' || Number.isNaN(Date.parse(now))) {
        throw new CliError('invalid_arguments', '--now must be a valid ISO 8601 timestamp', {
          exitCode: 2,
          retryable: false,
        });
      }
      nowDate = new Date(now);
    } else {
      nowDate = new Date();
    }

    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();
    const orphanDays = config.cleanup?.orphanDays ?? 7;
    const wavCacheDays = config.cleanup?.wavCacheDays ?? 14;
    const orphanCutoffMs = nowMs - orphanDays * MS_PER_DAY;
    const wavCacheCutoffMs = nowMs - wavCacheDays * MS_PER_DAY;

    onEvent?.('cleanup_orphans.started');

    const toDelete = [];
    const deleted = [];
    const kept = [];
    const triage = [];

    // 1. Collect active request claims (<runsDir>/.requests/*.json).
    const activeClaimRunIds = new Set();
    try {
      const reqDir = join(runsDir, '.requests');
      const reqEntries = await readdir(reqDir, { withFileTypes: true });
      for (const reqEntry of reqEntries) {
        if (!reqEntry.isFile() || !reqEntry.name.endsWith('.json')) continue;
        try {
          const rec = JSON.parse((await readBounded(join(reqDir, reqEntry.name), 65_536)).toString('utf8'));
          if (rec?.runId && ['reserved', 'prepared', 'dispatching'].includes(rec.state)) {
            const recMs = Date.parse(rec.updatedAt ?? rec.createdAt ?? '');
            if (!Number.isNaN(recMs) && recMs > orphanCutoffMs) {
              activeClaimRunIds.add(rec.runId);
            }
          }
        } catch {
          // Ignore malformed request record.
        }
      }
    } catch {
      // Missing .requests dir is fine.
    }

    // 2. Collect committed manifest runIds under exportRoot so we NEVER orphan-delete a run that has an exported manifest.
    const exportManifestByRunId = new Map();
    const exportEntries = await readdir(exportRoot, { withFileTypes: true }).catch((err) => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });
    for (const entry of exportEntries) {
      if (entry.name.startsWith('.') || !entry.isFile()) continue;
      if (/^manifest-[0-9a-f]{64}\.json$/.test(entry.name)) {
        const full = join(exportRoot, entry.name);
        try {
          const parsed = JSON.parse((await readBounded(full, 1_000_000)).toString('utf8'));
          if (parsed?.runId) exportManifestByRunId.set(parsed.runId, { path: full, manifest: parsed });
        } catch {
          const info = await stat(full).catch(() => null);
          if (info && info.mtimeMs <= orphanCutoffMs) {
            triage.push({
              path: full,
              kind: 'export_manifest',
              reason: 'corrupt_manifest_requires_operator_triage',
            });
            kept.push({ path: full, kind: 'export_manifest', reason: 'corrupt_manifest_requires_operator_triage' });
          }
        }
      } else if (entry.name.toLowerCase().endsWith('.mp4')) {
        // NEVER infer permission to delete an MP4 solely from age!
        const full = join(exportRoot, entry.name);
        const info = await stat(full).catch(() => null);
        kept.push({ path: full, kind: 'export_video', reason: 'export_mp4_never_deleted_by_age' });
        if (info && info.mtimeMs <= orphanCutoffMs) {
          triage.push({
            path: full,
            kind: 'export_video',
            reason: 'aged_export_mp4_missing_receipt',
          });
        }
      }
    }

    // 3. Scan runsDir for orphan runs & abandoned staging directories.
    const realRunsDir = await tryRealpath(runsDir);
    const runDirEntries = await readdir(runsDir, { withFileTypes: true }).catch((err) => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });

    for (const entry of runDirEntries.sort((a, b) => a.name.localeCompare(b.name))) {
      signal?.throwIfAborted();
      const fullPath = join(runsDir, entry.name);

      // Abandoned .<uuid>.prepare staging directory
      if (entry.isDirectory() && /^\.[0-9a-f-]{36}\.prepare$/.test(entry.name)) {
        const info = await lstat(fullPath);
        if (info.isSymbolicLink()) continue;
        if (info.mtimeMs > orphanCutoffMs) {
          kept.push({ path: fullPath, kind: 'staging_dir', reason: 'within_retention_window' });
          continue;
        }
        const candidate = { path: fullPath, kind: 'orphan_staging', reason: 'abandoned_prepare_staging' };
        if (dryRun) {
          toDelete.push(candidate);
        } else {
          const files = await collectRegularFilesStrict(fullPath, { kind: 'orphan_staging', signal });
          for (const f of files) await unlink(f);
          await pruneEmptyOwnedDirs(fullPath, runsDir);
          await rmdir(fullPath).catch(() => {});
          deleted.push(candidate);
        }
        continue;
      }

      if (!entry.isDirectory() || entry.name.startsWith('.') || !UUID_RE.test(entry.name)) continue;
      const runId = entry.name;

      // Active run lock check
      if (await isDirRunLockActive(join(fullPath, '.lock'))) {
        kept.push({ runId, path: fullPath, kind: 'run', reason: 'run_locked' });
        continue;
      }

      // Active request claim check
      if (activeClaimRunIds.has(runId)) {
        kept.push({ runId, path: fullPath, kind: 'run', reason: 'active_request_claim' });
        continue;
      }

      // Load run.json
      let run = null;
      let runJsonStat = null;
      try {
        const runJsonPath = join(fullPath, 'run.json');
        runJsonStat = await lstat(runJsonPath);
        if (runJsonStat.isSymbolicLink() || !runJsonStat.isFile()) {
          triage.push({ runId, path: fullPath, kind: 'run', reason: 'invalid_run_manifest_requires_triage' });
          kept.push({ runId, path: fullPath, kind: 'run', reason: 'invalid_run_manifest_requires_triage' });
          continue;
        }
        run = JSON.parse((await readBounded(runJsonPath, 2_000_000)).toString('utf8'));
      } catch {
        const dirInfo = await lstat(fullPath);
        if (dirInfo.mtimeMs <= orphanCutoffMs) {
          triage.push({ runId, path: fullPath, kind: 'run', reason: 'missing_run_manifest_requires_triage' });
        }
        kept.push({ runId, path: fullPath, kind: 'run', reason: 'missing_run_manifest_requires_triage' });
        continue;
      }

      if (run.state === 'cleaned') {
        kept.push({ runId, path: fullPath, kind: 'run', reason: 'already_cleaned' });
        continue;
      }

      const updatedMs = !Number.isNaN(Date.parse(run.updatedAt ?? ''))
        ? Date.parse(run.updatedAt)
        : runJsonStat.mtimeMs;
      const isAged = updatedMs <= orphanCutoffMs;

      if (!isAged) {
        kept.push({ runId, path: fullPath, kind: 'run', reason: 'within_retention_window' });
        continue;
      }

      // Check history DB for blocking status (e.g. dispatch_unknown or completed)
      const histRow = history?.getByRunId ? history.getByRunId(runId) : null;
      const hasArtifact = Boolean(run.artifactId || run.video?.artifactId || exportManifestByRunId.has(runId));

      // NEVER delete awaiting-approval / rendered / completed / dispatch_unknown runs!
      if (run.state === 'dispatch_unknown' || run.state === 'dispatching' || histRow?.status === 'dispatch_unknown') {
        kept.push({ runId, path: fullPath, kind: 'run', reason: 'dispatch_unknown_requires_triage' });
        triage.push({ runId, path: fullPath, kind: 'run', reason: 'dispatch_unknown_requires_triage', state: run.state });
        continue;
      }

      if (hasArtifact || run.video?.state === 'completed') {
        kept.push({ runId, path: fullPath, kind: 'run', reason: 'awaiting_approval_or_receipt' });
        triage.push({
          runId,
          path: fullPath,
          kind: 'run',
          reason: 'awaiting_approval_or_receipt',
          artifactId: run.artifactId ?? run.video?.artifactId ?? null,
        });
        continue;
      }

      if (run.state === 'completed' && !['failed', 'cancelled'].includes(run.video?.state)) {
        kept.push({ runId, path: fullPath, kind: 'run', reason: 'completed_missing_receipt' });
        triage.push({ runId, path: fullPath, kind: 'run', reason: 'completed_missing_receipt' });
        continue;
      }

      // Check pin lock if run somehow references an artifactId
      if (run.artifactId && await isArtifactPinned(pinsDir, run.artifactId)) {
        kept.push({ runId, path: fullPath, kind: 'run', reason: 'artifact_pinned' });
        continue;
      }

      // Verified orphan criteria:
      // - age >= orphanDays
      // - no committed artifact/manifest
      // - no active lock, pin, or request claim
      // - explicitly failed OR abandoned prepared (0 attempts, no generation commit) OR failed/cancelled video without artifact
      const hasCommittedGeneration = existsSync(join(fullPath, 'generation', 'commit.json'));
      const isVerifiedOrphan = (
        run.state === 'failed'
        || (run.state === 'prepared' && (!Array.isArray(run.attempts) || run.attempts.length === 0) && !hasCommittedGeneration)
        || (run.video && ['failed', 'cancelled'].includes(run.video.state) && !hasArtifact)
      );

      if (!isVerifiedOrphan) {
        kept.push({ runId, path: fullPath, kind: 'run', reason: 'unverified_state_requires_triage' });
        triage.push({ runId, path: fullPath, kind: 'run', reason: 'unverified_state_requires_triage', state: run.state });
        continue;
      }

      const orphanCandidate = {
        runId,
        path: fullPath,
        kind: 'orphan_run',
        reason: 'verified_orphan_past_retention',
        state: run.state,
        ageDays: Math.floor((nowMs - updatedMs) / MS_PER_DAY),
      };

      if (dryRun) {
        toDelete.push(orphanCandidate);
      } else {
        // Re-check lock & containment immediately before deletion!
        try {
          await artifacts.lock(runId, async () => {
            if (!realRunsDir) return;
            const realTargetDir = await tryRealpath(fullPath);
            if (!realTargetDir || !isWithin(realRunsDir, realTargetDir) || realTargetDir === realRunsDir) {
              throw new CliError('symlink_escape', 'Orphan run directory escapes runsDir', { exitCode: 3 });
            }
            const files = await collectRegularFilesStrict(realTargetDir, { kind: 'orphan_run', skipRootLock: true, signal });
            for (const f of files) {
              const realF = await realpath(f);
              if (!isWithin(realTargetDir, realF)) {
                throw new CliError('symlink_escape', 'Orphan run file escapes run directory', { exitCode: 3 });
              }
              await unlink(realF);
            }
            await pruneEmptyOwnedDirs(realTargetDir, runsDir);
          }, { wait: false, signal });
          // Remove now-empty run directory after lock directory itself is released.
          await rmdir(fullPath).catch(() => {});
          deleted.push(orphanCandidate);
        } catch (error) {
          if (/active in another/i.test(error?.message ?? '') || error?.code === 'run_active') {
            kept.push({ runId, path: fullPath, kind: 'run', reason: 'run_locked' });
          } else {
            throw error;
          }
        }
      }
    }

    // 4. Clean abandoned export staging directories (<exportRoot>/.staging/<runId>-<uuid>) older than orphanDays.
    const exportStagingDir = join(exportRoot, '.staging');
    const stagingEntries = await readdir(exportStagingDir, { withFileTypes: true }).catch((err) => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });
    for (const entry of stagingEntries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const fullPath = join(exportStagingDir, entry.name);
      const info = await lstat(fullPath);
      if (info.isSymbolicLink()) continue;
      if (info.mtimeMs > orphanCutoffMs) {
        kept.push({ path: fullPath, kind: 'export_staging', reason: 'within_retention_window' });
        continue;
      }
      const runPrefixMatch = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})-/.exec(entry.name);
      if (runPrefixMatch && await isDirRunLockActive(join(runsDir, runPrefixMatch[1], '.lock'))) {
        kept.push({ path: fullPath, kind: 'export_staging', reason: 'run_locked' });
        continue;
      }
      const candidate = { path: fullPath, kind: 'export_staging', reason: 'abandoned_export_staging' };
      if (dryRun) {
        toDelete.push(candidate);
      } else {
        const files = await collectRegularFilesStrict(fullPath, { kind: 'export_staging', signal });
        for (const f of files) await unlink(f);
        await pruneEmptyOwnedDirs(fullPath, exportStagingDir);
        await rmdir(fullPath).catch(() => {});
        deleted.push(candidate);
      }
    }

    // 5. Sweep unused WAV cache entries in <cacheDir>/voice/ older than wavCacheDays (default 14).
    // Recompute active references AFTER orphan run cleanup so references are always fresh!
    const refIndex = await buildCrossRunReferenceIndex(config, null);
    const voiceCacheDir = join(cacheDir, 'voice');
    const realVoiceCacheDir = await tryRealpath(voiceCacheDir);
    const voiceEntries = realVoiceCacheDir
      ? await readdir(realVoiceCacheDir, { withFileTypes: true }).catch((err) => {
        if (err.code === 'ENOENT') return [];
        throw err;
      })
      : [];

    for (const entry of voiceEntries.sort((a, b) => a.name.localeCompare(b.name))) {
      signal?.throwIfAborted();
      if (entry.name.endsWith('.lock')) continue;
      const fullPath = join(realVoiceCacheDir, entry.name);
      const info = await lstat(fullPath);
      if (info.isSymbolicLink()) {
        triage.push({ path: fullPath, kind: 'wav_cache', reason: 'unexpected_symlink_in_wav_cache' });
        kept.push({ path: fullPath, kind: 'wav_cache', reason: 'unexpected_symlink_in_wav_cache' });
        continue;
      }

      const isCheckpointDir = info.isDirectory() && entry.name.startsWith('voice-');
      const isLooseWav = info.isFile() && entry.name.toLowerCase().endsWith('.wav');
      if (!isCheckpointDir && !isLooseWav) continue;

      const voiceKey = isCheckpointDir ? entry.name.slice('voice-'.length) : basename(entry.name, '.wav');
      const keyReferrers = [...(refIndex.voiceKeyRefs.get(voiceKey) ?? [])].sort();
      const fileReferrers = getFileReferrers(refIndex.fileRefs, fullPath, fullPath);
      const allReferrers = [...new Set([...keyReferrers, ...fileReferrers])].sort();

      if (allReferrers.length > 0) {
        kept.push({
          path: fullPath,
          kind: 'wav_cache',
          voiceKey,
          reason: 'referenced_by_active_run',
          referencedByRunIds: allReferrers,
        });
        continue;
      }

      const lockPath = join(realVoiceCacheDir, `${entry.name}.lock`);
      if (await isDirRunLockActive(lockPath)) {
        kept.push({ path: fullPath, kind: 'wav_cache', voiceKey, reason: 'cache_locked' });
        continue;
      }

      // Determine newest mtime across directory and its files
      let newestMtimeMs = info.mtimeMs;
      if (isCheckpointDir) {
        let innerFiles;
        try {
          innerFiles = await collectRegularFilesStrict(fullPath, { kind: 'wav_cache', signal });
        } catch (error) {
          if (error instanceof CliError && ['symlink_not_allowed', 'invalid_file_type'].includes(error.code)) {
            triage.push({ path: fullPath, kind: 'wav_cache', voiceKey, reason: error.code });
            kept.push({ path: fullPath, kind: 'wav_cache', voiceKey, reason: error.code });
            continue;
          }
          throw error;
        }
        for (const f of innerFiles) {
          const fStat = await lstat(f);
          if (fStat.mtimeMs > newestMtimeMs) newestMtimeMs = fStat.mtimeMs;
        }
      }

      if (newestMtimeMs > wavCacheCutoffMs) {
        kept.push({ path: fullPath, kind: 'wav_cache', voiceKey, reason: 'within_retention_window' });
        continue;
      }

      const cacheCandidate = {
        path: fullPath,
        kind: 'wav_cache',
        voiceKey,
        reason: 'unused_wav_cache_past_retention',
        ageDays: Math.floor((nowMs - newestMtimeMs) / MS_PER_DAY),
      };

      if (dryRun) {
        toDelete.push(cacheCandidate);
      } else {
        try {
          await withRunLock(lockPath, async () => {
            // Re-verify references immediately before deleting!
            const freshRefs = await buildCrossRunReferenceIndex(config, null);
            if (
              (freshRefs.voiceKeyRefs.get(voiceKey)?.size ?? 0) > 0
              || getFileReferrers(freshRefs.fileRefs, fullPath, fullPath).length > 0
            ) {
              kept.push({ path: fullPath, kind: 'wav_cache', voiceKey, reason: 'referenced_by_active_run' });
              return;
            }
            if (isCheckpointDir) {
              const innerFiles = await collectRegularFilesStrict(fullPath, { kind: 'wav_cache', signal });
              for (const f of innerFiles) {
                const realF = await realpath(f);
                if (!isWithin(realVoiceCacheDir, realF)) {
                  throw new CliError('symlink_escape', 'WAV cache file escapes voice cache root', { exitCode: 3 });
                }
                await unlink(realF);
              }
              await pruneEmptyOwnedDirs(fullPath, realVoiceCacheDir);
              await rmdir(fullPath).catch(() => {});
            } else {
              const realF = await realpath(fullPath);
              if (!isWithin(realVoiceCacheDir, realF)) {
                throw new CliError('symlink_escape', 'WAV cache file escapes voice cache root', { exitCode: 3 });
              }
              await unlink(realF);
            }
            deleted.push(cacheCandidate);
          }, { wait: false, signal });
        } catch (error) {
          if (/active in another/i.test(error?.message ?? '')) {
            kept.push({ path: fullPath, kind: 'wav_cache', voiceKey, reason: 'cache_locked' });
          } else {
            throw error;
          }
        }
      }
    }

    // Protect model caches visibly
    const hfDir = join(cacheDir, 'huggingface');
    if (existsSync(hfDir)) {
      kept.push({ path: hfDir, kind: 'model_cache', reason: 'protected_model_cache' });
    }

    const summary = {
      dryRun: Boolean(dryRun),
      now: nowIso,
      policy: { orphanDays, wavCacheDays },
      toDelete: dryRun ? toDelete : [],
      deleted: dryRun ? [] : deleted,
      kept,
      triage,
    };

    if (!dryRun) {
      const sweepsDir = join(cleanupDir, 'sweeps');
      await mkdir(sweepsDir, { recursive: true, mode: 0o700 });
      const stamp = nowIso.replace(/[:.]/g, '-');
      const reportPath = join(sweepsDir, `sweep-${stamp}.json`);
      await atomicWrite(reportPath, json(summary));
      summary.reportPath = reportPath;
    }

    onEvent?.('cleanup_orphans.completed');
    return summary;
  }

  return {
    cleanup,
    cleanupOrphans,
    purgeContent,
    journalPathFor,
    loadJournal,
  };
}
