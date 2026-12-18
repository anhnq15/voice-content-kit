import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import {
  artifactPinLockPath,
  computeArtifactId,
  computeTargetDigest,
  createApp,
  createHistoryStore,
  isArtifactPinned,
  loadConfig,
  tryAcquireArtifactPin,
} from '../src/app/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import { json, sha256 } from '../src/services/files.mjs';

const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const appIndexUrl = new URL('../src/app/index.mjs', import.meta.url).href;

function runCli(args, { cwd, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

function assertValidV1Envelope(stdout, exitCode) {
  assert.ok(stdout.trim().length > 0, 'stdout must not be empty');
  const parsed = JSON.parse(stdout);
  validate('command-result/v1', parsed, 'command-result/v1');
  if (parsed.ok) {
    assert.equal(exitCode, 0, `ok=true must exit 0, got ${exitCode}`);
    assert.equal('error' in parsed, false);
  } else {
    assert.ok([2, 3, 4].includes(exitCode), `ok=false must exit 2|3|4, got ${exitCode}`);
    assert.equal('data' in parsed, false);
  }
  return parsed;
}

async function setupWorkspace(t, { extraConfig = {} } = {}) {
  const workDir = await mkdtemp(join(tmpdir(), 'contentkit-v06-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));

  const dataDir = join(workDir, 'data');
  const runsDir = join(dataDir, 'runs');
  const cacheDir = join(dataDir, 'cache');
  const exportRoot = join(workDir, 'exports');
  const receiptsDir = join(dataDir, 'receipts');
  const pinsDir = join(dataDir, 'pins');
  const cleanupDir = join(dataDir, 'state', 'cleanup');
  const snapshotsDir = join(dataDir, 'snapshots');
  const inputsDir = join(workDir, 'inputs');
  const historyDb = join(dataDir, 'state', 'history.db');
  const hfCacheDir = join(cacheDir, 'huggingface');
  const refVoicePath = join(workDir, 'voice-refs', 'narration-ref.wav');

  await mkdir(runsDir, { recursive: true });
  await mkdir(cacheDir, { recursive: true });
  await mkdir(exportRoot, { recursive: true });
  await mkdir(receiptsDir, { recursive: true });
  await mkdir(pinsDir, { recursive: true });
  await mkdir(snapshotsDir, { recursive: true });
  await mkdir(inputsDir, { recursive: true });
  await mkdir(hfCacheDir, { recursive: true });
  await mkdir(join(workDir, 'voice-refs'), { recursive: true });
  await writeFile(join(hfCacheDir, 'model.onnx'), Buffer.from('protected-model-weights'));
  await writeFile(refVoicePath, Buffer.from('RIFF-reference-voice-sample'));

  const configObj = {
    schemaVersion: 1,
    paths: {
      inputDirs: ['inputs'],
      runsDir: 'data/runs',
      cacheDir: 'data/cache',
      outputDir: 'exports',
      historyDb: 'data/state/history.db',
      receiptsDir: 'data/receipts',
      pinsDir: 'data/pins',
      cleanupDir: 'data/state/cleanup',
    },
    cleanup: {
      orphanDays: 7,
      wavCacheDays: 14,
    },
    ai: {
      active: 'wrapper',
      profiles: {
        wrapper: {
          transport: 'ai-cli-wrapper',
          baseUrl: 'http://127.0.0.1:8893',
          workspaceId: 'v06-test',
          provider: 'demo',
        },
      },
    },
    tts: {
      defaultProfileByLanguage: { vi: 'narration-ref' },
      profiles: {
        'narration-ref': {
          engine: 'vieneu',
          language: 'vi',
          pythonBin: 'python3',
          model: 'pnnbao-ump/VieNeu-TTS',
          voice: { kind: 'reference', audioPath: 'voice-refs/narration-ref.wav' },
        },
      },
    },
    ...extraConfig,
  };

  const configPath = join(workDir, 'contentkit.yaml');
  await writeFile(configPath, stringify(configObj), 'utf8');

  return {
    workDir,
    configPath,
    dataDir,
    runsDir,
    cacheDir,
    exportRoot,
    receiptsDir,
    pinsDir,
    cleanupDir,
    snapshotsDir,
    inputsDir,
    historyDb,
    hfCacheDir,
    refVoicePath,
  };
}

async function createRenderedRunFixture(ws, {
  runId = randomUUID(),
  sourceKey = `github:org/repo-${runId.slice(0, 8)}`,
  snapshotId = null,
  userInputName = null,
  mp4Content = `fake-mp4-bytes-${runId}`,
  title = `Video Title ${runId.slice(0, 8)}`,
  voiceKey = `vk${runId.replace(/-/g, '').slice(0, 12)}`,
  updatedAt = new Date().toISOString(),
  recordInHistory = true,
  ownership = null,
} = {}) {
  const runDir = join(ws.runsDir, runId);
  await mkdir(join(runDir, 'media', `voice-${voiceKey}`), { recursive: true });
  await mkdir(join(runDir, 'media', 'render-abc123'), { recursive: true });
  await mkdir(join(runDir, 'references'), { recursive: true });
  await mkdir(join(runDir, 'generation'), { recursive: true });

  const mp4Buf = Buffer.from(mp4Content, 'utf8');
  const mp4Sha256 = sha256(mp4Buf);
  const publishMetaObj = {
    schemaVersion: 1,
    title,
    description: 'Fixture video description for V06 cleanup verification.',
    hashtags: ['#ai', '#demo'],
  };
  const publishMetaBuf = Buffer.from(json(publishMetaObj), 'utf8');
  const publishMetaSha256 = sha256(publishMetaBuf);
  const artifactId = computeArtifactId(mp4Sha256, publishMetaSha256);
  const digestHex = artifactId.slice('sha256:'.length);

  // Exported committed artifact under exportRoot
  const artifactDir = join(ws.exportRoot, 'artifacts', digestHex);
  await mkdir(artifactDir, { recursive: true });
  const videoPath = join(artifactDir, 'video.mp4');
  const publishMetaPath = join(artifactDir, 'publish-meta.json');
  const manifestPath = join(ws.exportRoot, `manifest-${digestHex}.json`);
  await writeFile(videoPath, mp4Buf);
  await writeFile(publishMetaPath, publishMetaBuf);

  const manifestObj = validate('artifact-manifest/v1', {
    schemaVersion: 1,
    runId,
    artifactId,
    templateId: 'editorial-vertical',
    templateVersion: '1.0.0',
    createdAt: updatedAt,
    video: {
      path: `artifacts/${digestHex}/video.mp4`,
      sha256: mp4Sha256,
      bytes: mp4Buf.length,
    },
    publishMeta: {
      path: `artifacts/${digestHex}/publish-meta.json`,
      sha256: publishMetaSha256,
      bytes: publishMetaBuf.length,
    },
    media: {
      width: 720,
      height: 1280,
      fps: 24,
      durationSeconds: 12.5,
      videoCodec: 'h264',
      audioCodec: 'aac',
      hasAudio: true,
    },
  }, 'artifact-manifest/v1');
  await writeFile(manifestPath, json(manifestObj), 'utf8');

  // Run private checkpoints & reference copy
  const checkpointWavPath = join(runDir, 'media', `voice-${voiceKey}`, 'audio.wav');
  const checkpointMp4Path = join(runDir, 'media', 'render-abc123', 'video.mp4');
  const runRefCopyPath = join(runDir, 'references', 'ref-copy.wav');
  await writeFile(checkpointWavPath, Buffer.from(`wav-checkpoint-${runId}`));
  await writeFile(checkpointMp4Path, mp4Buf);
  await writeFile(runRefCopyPath, Buffer.from('run-local-reference-copy'));

  // Source snapshot
  const sourceText = `Normalized article content for ${sourceKey}`;
  const sourceHash = sha256(sourceText);
  const sourceJson = {
    kind: userInputName ? 'file' : 'url',
    sourceKey,
    sourceHash,
    sha256: sourceHash,
    text: sourceText,
    ...(snapshotId ? { snapshotId } : {}),
    provenance: {
      fetchedAt: updatedAt,
      ...(userInputName ? { name: userInputName } : { url: `https://example.com/${runId}` }),
    },
  };
  await writeFile(join(runDir, 'source.json'), json(sourceJson), 'utf8');

  if (snapshotId) {
    const snapPath = join(ws.snapshotsDir, `${snapshotId}.json`);
    if (!existsSync(snapPath)) {
      await writeFile(snapPath, json({
        schemaVersion: 1,
        snapshotId,
        sourceKey,
        kind: 'url',
        state: 'ready',
        sourceHash,
        sha256: sourceHash,
        textBytes: Buffer.byteLength(sourceText, 'utf8'),
        fetchedAt: updatedAt,
        reader: 'direct',
        provenance: { fetchedAt: updatedAt, reader: 'direct' },
        text: sourceText,
      }), 'utf8');
    }
  }

  if (userInputName) {
    const userInputPath = join(ws.inputsDir, userInputName);
    if (!existsSync(userInputPath)) {
      await writeFile(userInputPath, sourceText, 'utf8');
    }
  }

  if (ownership) {
    await writeFile(join(runDir, 'ownership.json'), json(ownership), 'utf8');
  }

  const runObj = validate('run/v2', {
    schemaVersion: 2,
    id: runId,
    state: 'completed',
    updatedAt,
    sourceKey,
    workflowScope: 'default',
    dedupPolicy: 'default',
    artifactId,
    sourceHash: sha256(json(sourceJson)),
    templateHash: sha256('template-fixture'),
    template: 'editorial-vertical@1.0.0',
    ai: { transport: 'ai-cli-wrapper', baseUrl: 'http://127.0.0.1:8893', workspaceId: 'v06-test', provider: 'demo' },
    generation: { maxPromptChars: 12000, repairAttempts: 0 },
    attempts: [],
    video: {
      state: 'completed',
      settings: {},
      output: videoPath,
      sha256: mp4Sha256,
      media: manifestObj.media,
      artifactId,
      manifestPath,
      publishMetaPath,
      publishMetaSha256,
      checkpoints: {
        voice: { dir: join(runDir, 'media', `voice-${voiceKey}`), key: voiceKey, hashes: {} },
      },
    },
  }, 'run/v2');
  await writeFile(join(runDir, 'run.json'), json(runObj), 'utf8');

  if (recordInHistory) {
    const history = createHistoryStore(ws.historyDb);
    history.reserve({
      runId,
      sourceKey,
      sourceHash,
      templateId: 'editorial-vertical',
      templateVersion: '1.0.0',
      language: 'vi',
    });
    history.updateStatus(runId, 'completed', { artifactId });
  }

  return {
    runId,
    runDir,
    sourceKey,
    artifactId,
    digestHex,
    mp4Sha256,
    publishMetaSha256,
    videoPath,
    publishMetaPath,
    manifestPath,
    checkpointWavPath,
    checkpointMp4Path,
    runRefCopyPath,
    voiceKey,
  };
}

function buildValidReceipt(fixture, {
  handoffId = `hoff-${fixture.runId.slice(0, 8)}`,
  cleanupEligible = true,
  targets = null,
  artifactId = fixture.artifactId,
  artifactHashes = { mp4: fixture.mp4Sha256, metadata: fixture.publishMetaSha256 },
  targetDigest = null,
} = {}) {
  const defaultTargets = [
    {
      publishJobId: `pjob-yt-${fixture.runId.slice(0, 8)}`,
      platform: 'youtube',
      accountId: 'acct-yt-main',
      state: 'native_scheduled',
      verifiedAt: '2026-12-13T10:00:00Z',
      evidence: {
        remoteId: 'yt-video-12345',
        remoteUrl: 'https://youtube.com/watch?v=yt-video-12345',
        confirmedAt: '2026-12-14T09:00:00Z',
      },
    },
    {
      publishJobId: `pjob-tt-${fixture.runId.slice(0, 8)}`,
      platform: 'tiktok',
      accountId: 'acct-tt-main',
      state: 'staged_local',
      verifiedAt: '2026-12-13T10:00:01Z',
      evidence: {
        spoolId: `spool-${fixture.runId.slice(0, 8)}`,
        artifactHashes: {
          mp4: fixture.mp4Sha256,
          metadata: fixture.publishMetaSha256,
        },
      },
    },
  ];
  const resolvedTargets = targets ?? defaultTargets;
  const computedDigest = targetDigest ?? computeTargetDigest(resolvedTargets);
  return {
    schemaVersion: 1,
    handoffId,
    artifactId,
    artifactHashes,
    targetDigest: computedDigest,
    issuedAt: '2026-12-13T10:05:00Z',
    cleanupEligible,
    targets: resolvedTargets,
  };
}

test('discard-video verifies hashes and preview pins, removes owned media, and preserves inputs', async (t) => {
  const ws = await setupWorkspace(t);
  const snapshotId = 'snap-discard-input';
  const run = await createRenderedRunFixture(ws, { snapshotId, userInputName: 'discard-source.md' });
  const argv = ['discard-video', '--config', ws.configPath, '--run-id', run.runId, '--artifact-id', run.artifactId,
    '--metadata-sha256', sha256(await readFile(run.publishMetaPath)), '--json', '--video-sha256'];
  const call = async (hash) => {
    const res = await runCli([...argv, hash], { cwd: ws.workDir });
    return assertValidV1Envelope(res.stdout, res.code);
  };
  const hash = sha256(await readFile(run.videoPath));
  const invalid = await call('0'.repeat(64));
  assert.equal(invalid.error.code, 'artifact_hash_mismatch');
  assert.equal(existsSync(run.videoPath), true);
  const pin = await tryAcquireArtifactPin(ws.pinsDir, run.artifactId);
  assert.ok(pin);
  try {
    const blocked = await call(hash);
    assert.equal(blocked.error.code, 'artifact_pinned');
    assert.equal(existsSync(run.videoPath), true);
  } finally {
    await pin.release();
  }
  const deleted = await call(hash);
  assert.equal(deleted.data.state, 'cleaned');
  assert.equal(existsSync(run.videoPath), false);
  assert.equal(existsSync(run.publishMetaPath), false);
  assert.equal(existsSync(run.manifestPath), false);
  assert.equal(existsSync(join(ws.snapshotsDir, `${snapshotId}.json`)), true);
  assert.equal(existsSync(join(ws.inputsDir, 'discard-source.md')), true);
  assert.equal((await call(hash)).data.alreadyCleaned, true);
});

test('V06-A01: valid receipt with shared input referenced by 2 runs -> cleanup --dry-run lists owned toDelete and shared kept without mutating bytes, run state, or SQLite dedup', async (t) => {
  const ws = await setupWorkspace(t);
  const sharedSnapId = 'snap-shared-a01';
  const userInputName = 'article-a01.md';

  const run1 = await createRenderedRunFixture(ws, {
    snapshotId: sharedSnapId,
    userInputName,
    mp4Content: 'v06-a01-run1-mp4-bytes',
  });
  const run2 = await createRenderedRunFixture(ws, {
    snapshotId: sharedSnapId,
    mp4Content: 'v06-a01-run2-mp4-bytes',
  });

  const receipt = buildValidReceipt(run1);
  const receiptPath = join(ws.receiptsDir, `${receipt.handoffId}.json`);
  await writeFile(receiptPath, json(receipt), 'utf8');

  const beforeMp4 = await readFile(run1.videoPath);
  const beforeMeta = await readFile(run1.publishMetaPath);
  const beforeRunJson = await readFile(join(run1.runDir, 'run.json'), 'utf8');
  const sharedSnapPath = join(ws.snapshotsDir, `${sharedSnapId}.json`);
  const beforeSnap = await readFile(sharedSnapPath);

  const res = await runCli([
    'cleanup',
    '--config', ws.configPath,
    '--json',
    '--request-id', 'req-v06-a01-dry',
    '--run-id', run1.runId,
    '--receipt', receiptPath,
    '--dry-run',
  ], { cwd: ws.workDir });

  const env = assertValidV1Envelope(res.stdout, res.code);
  assert.equal(env.ok, true);
  assert.equal(env.requestId, 'req-v06-a01-dry');
  assert.equal(env.data.dryRun, true);
  assert.equal(env.data.runId, run1.runId);
  assert.equal(env.data.artifactId, run1.artifactId);
  assert.equal(env.data.handoffId, receipt.handoffId);

  const toDeleteKinds = new Set(env.data.toDelete.map((item) => item.kind));
  assert.ok(toDeleteKinds.has('artifact_manifest'));
  assert.ok(toDeleteKinds.has('artifact_video'));
  assert.ok(toDeleteKinds.has('artifact_meta'));
  assert.ok(toDeleteKinds.has('checkpoint'));
  assert.ok(toDeleteKinds.has('run_reference'));

  // Shared snapshot MUST NOT be in toDelete, MUST be in kept with shared_with_other_runs
  assert.equal(
    env.data.toDelete.some((item) => item.path.endsWith(`${sharedSnapId}.json`)),
    false,
    'shared snapshot must not be marked for deletion',
  );
  const keptShared = env.data.kept.find((item) => item.path.endsWith(`${sharedSnapId}.json`));
  assert.ok(keptShared, 'shared snapshot must be reported in kept[]');
  assert.equal(keptShared.reason, 'shared_with_other_runs');
  assert.deepEqual(keptShared.referencedByRunIds, [run2.runId]);

  // Protected user input, reference voice, model cache, history DB, run.json must all be kept
  assert.ok(env.data.kept.some((item) => item.reason === 'user_supplied_input'));
  assert.ok(env.data.kept.some((item) => item.reason === 'protected_reference_voice'));
  assert.ok(env.data.kept.some((item) => item.reason === 'protected_model_cache'));
  assert.ok(env.data.kept.some((item) => item.reason === 'dedup_history_db'));
  assert.ok(env.data.kept.some((item) => item.reason === 'run_tombstone_metadata'));

  // Zero side effects: bytes, run state, SQLite dedup, no journal, no .requests entry
  assert.deepEqual(await readFile(run1.videoPath), beforeMp4);
  assert.deepEqual(await readFile(run1.publishMetaPath), beforeMeta);
  assert.deepEqual(await readFile(sharedSnapPath), beforeSnap);
  assert.equal(await readFile(join(run1.runDir, 'run.json'), 'utf8'), beforeRunJson);
  assert.equal(existsSync(join(ws.cleanupDir, `${run1.runId}.json`)), false);
  assert.equal(existsSync(join(ws.runsDir, '.requests')), false);

  const histRow = createHistoryStore(ws.historyDb).getByRunId(run1.runId);
  assert.equal(histRow.status, 'completed');
  assert.equal(histRow.reservationActive, true);
});

test('V06-A02: active LOCK_SH preview pin, uncertain target, cleanupEligible:false, wrong hashes/digest, and receipt outside receiptsDir all halt before deleting any file', async (t) => {
  const ws = await setupWorkspace(t);
  const run1 = await createRenderedRunFixture(ws, { mp4Content: 'v06-a02-mp4-bytes' });

  const assertAllFilesIntact = () => {
    assert.equal(existsSync(run1.manifestPath), true, 'manifest must remain intact');
    assert.equal(existsSync(run1.videoPath), true, 'video.mp4 must remain intact');
    assert.equal(existsSync(run1.publishMetaPath), true, 'publish-meta.json must remain intact');
    assert.equal(existsSync(run1.checkpointMp4Path), true, 'checkpoint mp4 must remain intact');
    assert.equal(existsSync(join(ws.cleanupDir, `${run1.runId}.json`)), false, 'no cleanup journal may be created');
  };

  // 1. Active preview holding real OS LOCK_SH flock(2) on <pinsDir>/<artifactIdHex>.lock
  const validReceipt = buildValidReceipt(run1);
  const validReceiptPath = join(ws.receiptsDir, 'valid-a02.json');
  await writeFile(validReceiptPath, json(validReceipt), 'utf8');

  const previewPin = await tryAcquireArtifactPin(ws.pinsDir, run1.artifactId, { mode: 'shared' });
  assert.equal(previewPin.acquired, true);
  assert.equal(previewPin.lockFile, artifactPinLockPath(ws.pinsDir, run1.artifactId));
  assert.equal(await isArtifactPinned(ws.pinsDir, run1.artifactId), true);

  try {
    const pinnedRes = await runCli([
      'cleanup',
      '--config', ws.configPath,
      '--json',
      '--request-id', 'req-v06-a02-pinned',
      '--run-id', run1.runId,
      '--receipt', validReceiptPath,
    ], { cwd: ws.workDir });

    const pinnedEnv = assertValidV1Envelope(pinnedRes.stdout, pinnedRes.code);
    assert.equal(pinnedRes.code, 3);
    assert.equal(pinnedEnv.ok, false);
    assert.equal(pinnedEnv.error.code, 'artifact_pinned');
    assertAllFilesIntact();
  } finally {
    await previewPin.release();
  }
  assert.equal(await isArtifactPinned(ws.pinsDir, run1.artifactId), false);

  // 2. Receipt with an `uncertain` target (even if cleanupEligible were forged true)
  const uncertainTargets = [
    {
      publishJobId: 'pjob-yt-1',
      platform: 'youtube',
      accountId: 'acct-yt-main',
      state: 'published',
      verifiedAt: '2026-12-13T10:00:00Z',
      evidence: {
        remoteId: 'yt-1',
        remoteUrl: 'https://youtube.com/watch?v=yt-1',
        confirmedAt: '2026-12-13T10:00:00Z',
      },
    },
    {
      publishJobId: 'pjob-tt-2',
      platform: 'tiktok',
      accountId: 'acct-tt-main',
      state: 'uncertain',
      verifiedAt: '2026-12-13T10:00:01Z',
      evidence: { incomplete: true, reason: 'timeout_after_upload' },
    },
  ];
  const uncertainPath = join(ws.receiptsDir, 'uncertain-a02.json');
  await writeFile(uncertainPath, json(buildValidReceipt(run1, {
    handoffId: 'hoff-uncertain',
    cleanupEligible: true,
    targets: uncertainTargets,
  })), 'utf8');

  const uncRes = await runCli([
    'cleanup', '--config', ws.configPath, '--json',
    '--request-id', 'req-v06-a02-uncertain',
    '--run-id', run1.runId, '--receipt', uncertainPath,
  ], { cwd: ws.workDir });
  const uncEnv = assertValidV1Envelope(uncRes.stdout, uncRes.code);
  assert.equal(uncRes.code, 3);
  assert.equal(uncEnv.error.code, 'target_not_eligible');
  assertAllFilesIntact();

  // 3. Receipt with cleanupEligible: false
  const ineligiblePath = join(ws.receiptsDir, 'ineligible-a02.json');
  await writeFile(ineligiblePath, json(buildValidReceipt(run1, {
    handoffId: 'hoff-ineligible',
    cleanupEligible: false,
  })), 'utf8');
  const inelRes = await runCli([
    'cleanup', '--config', ws.configPath, '--json',
    '--request-id', 'req-v06-a02-ineligible',
    '--run-id', run1.runId, '--receipt', ineligiblePath,
  ], { cwd: ws.workDir });
  const inelEnv = assertValidV1Envelope(inelRes.stdout, inelRes.code);
  assert.equal(inelRes.code, 3);
  assert.equal(inelEnv.error.code, 'cleanup_not_eligible');
  assertAllFilesIntact();

  // 4. Receipt with mismatched artifactHashes
  const badHashPath = join(ws.receiptsDir, 'bad-hash-a02.json');
  const fakeMp4Hash = '0'.repeat(64);
  await writeFile(badHashPath, json(buildValidReceipt(run1, {
    handoffId: 'hoff-badhash',
    artifactId: computeArtifactId(fakeMp4Hash, run1.publishMetaSha256),
    artifactHashes: { mp4: fakeMp4Hash, metadata: run1.publishMetaSha256 },
    targets: [{
      publishJobId: 'pjob-yt-1',
      platform: 'youtube',
      accountId: 'acct-yt-main',
      state: 'published',
      verifiedAt: '2026-12-13T10:00:00Z',
      evidence: {
        remoteId: 'yt-1',
        remoteUrl: 'https://youtube.com/watch?v=yt-1',
        confirmedAt: '2026-12-13T10:00:00Z',
      },
    }],
  })), 'utf8');
  const badHashRes = await runCli([
    'cleanup', '--config', ws.configPath, '--json',
    '--request-id', 'req-v06-a02-badhash',
    '--run-id', run1.runId, '--receipt', badHashPath,
  ], { cwd: ws.workDir });
  const badHashEnv = assertValidV1Envelope(badHashRes.stdout, badHashRes.code);
  assert.equal(badHashRes.code, 3);
  assert.equal(badHashEnv.error.code, 'artifact_id_mismatch');
  assertAllFilesIntact();

  // 5. Receipt with mismatched targetDigest
  const badDigestPath = join(ws.receiptsDir, 'bad-digest-a02.json');
  await writeFile(badDigestPath, json(buildValidReceipt(run1, {
    handoffId: 'hoff-baddigest',
    targetDigest: 'f'.repeat(64),
  })), 'utf8');
  const badDigRes = await runCli([
    'cleanup', '--config', ws.configPath, '--json',
    '--request-id', 'req-v06-a02-baddigest',
    '--run-id', run1.runId, '--receipt', badDigestPath,
  ], { cwd: ws.workDir });
  const badDigEnv = assertValidV1Envelope(badDigRes.stdout, badDigRes.code);
  assert.equal(badDigRes.code, 3);
  assert.equal(badDigEnv.error.code, 'target_digest_mismatch');
  assertAllFilesIntact();

  // 6. Receipt with staged_local whose evidence.artifactHashes mismatches
  const badStagedPath = join(ws.receiptsDir, 'bad-staged-a02.json');
  await writeFile(badStagedPath, json(buildValidReceipt(run1, {
    handoffId: 'hoff-badstaged',
    targets: [{
      publishJobId: 'pjob-tt-1',
      platform: 'tiktok',
      accountId: 'acct-tt-main',
      state: 'staged_local',
      verifiedAt: '2026-12-13T10:00:00Z',
      evidence: {
        spoolId: 'spool-bad',
        artifactHashes: { mp4: 'a'.repeat(64), metadata: run1.publishMetaSha256 },
      },
    }],
  })), 'utf8');
  const badStagedRes = await runCli([
    'cleanup', '--config', ws.configPath, '--json',
    '--request-id', 'req-v06-a02-badstaged',
    '--run-id', run1.runId, '--receipt', badStagedPath,
  ], { cwd: ws.workDir });
  const badStagedEnv = assertValidV1Envelope(badStagedRes.stdout, badStagedRes.code);
  assert.equal(badStagedRes.code, 3);
  assert.equal(badStagedEnv.error.code, 'staged_evidence_mismatch');
  assertAllFilesIntact();

  // 7. Receipt outside receiptsDir (direct path + symlink escape inside receiptsDir)
  const outsideReceiptPath = join(ws.workDir, 'outside-receipt.json');
  await writeFile(outsideReceiptPath, json(validReceipt), 'utf8');
  const outRes = await runCli([
    'cleanup', '--config', ws.configPath, '--json',
    '--request-id', 'req-v06-a02-outside',
    '--run-id', run1.runId, '--receipt', outsideReceiptPath,
  ], { cwd: ws.workDir });
  const outEnv = assertValidV1Envelope(outRes.stdout, outRes.code);
  assert.equal(outRes.code, 3);
  assert.equal(outEnv.error.code, 'receipt_outside_root');
  assertAllFilesIntact();

  const symlinkReceiptPath = join(ws.receiptsDir, 'escaped-link.json');
  await symlink(outsideReceiptPath, symlinkReceiptPath);
  const symRes = await runCli([
    'cleanup', '--config', ws.configPath, '--json',
    '--request-id', 'req-v06-a02-symlink',
    '--run-id', run1.runId, '--receipt', symlinkReceiptPath,
  ], { cwd: ws.workDir });
  const symEnv = assertValidV1Envelope(symRes.stdout, symRes.code);
  assert.equal(symRes.code, 3);
  assert.equal(symEnv.error.code, 'receipt_outside_root');
  assertAllFilesIntact();

  // Verify SIGKILL of LOCK_SH holder automatically releases OS flock so cleanup is never permanently stuck
  const holderPin = await tryAcquireArtifactPin(ws.pinsDir, run1.artifactId, { mode: 'shared' });
  assert.equal(holderPin.acquired, true);
  assert.equal(await isArtifactPinned(ws.pinsDir, run1.artifactId), true);
  process.kill(holderPin.holderPid, 'SIGKILL');
  await holderPin.release();
  assert.equal(await isArtifactPinned(ws.pinsDir, run1.artifactId), false);
});

test('V06-A03: kill mid-cleanup after deleting first file -> re-run resumes remaining deletions, records single cleaned tombstone, preserves SQLite dedup, and halts on replaced-file conflict', async (t) => {
  const ws = await setupWorkspace(t);
  const unrefSnapId = 'snap-unreferenced-a03';
  const run1 = await createRenderedRunFixture(ws, {
    snapshotId: unrefSnapId,
    mp4Content: 'v06-a03-owned-mp4-bytes',
  });
  const unrefSnapPath = join(ws.snapshotsDir, `${unrefSnapId}.json`);
  assert.equal(existsSync(unrefSnapPath), true);

  const receipt = buildValidReceipt(run1);
  const receiptPath = join(ws.receiptsDir, `${receipt.handoffId}.json`);
  await writeFile(receiptPath, json(receipt), 'utf8');

  // Spawn real child process that invokes app.cleanup and kills itself with SIGKILL right after deleting file #1!
  const killerScript = `
    import { createApp, loadConfig } from ${JSON.stringify(appIndexUrl)};
    const config = await loadConfig(${JSON.stringify(ws.configPath)});
    const app = createApp(config);
    await app.cleanup({
      runId: ${JSON.stringify(run1.runId)},
      receiptPath: ${JSON.stringify(receiptPath)},
      onAfterFileDeleted: ({ deletedSoFar }) => {
        if (deletedSoFar === 1) process.kill(process.pid, 'SIGKILL');
      },
    });
  `;
  const crashExit = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', killerScript], {
      cwd: ws.workDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal }));
  });
  assert.equal(crashExit.signal, 'SIGKILL');

  // Verify mid-cleanup state: journal exists & in_progress, file #1 (manifest) deleted, file #2 (video.mp4) still present!
  const journalPath = join(ws.cleanupDir, `${run1.runId}.json`);
  assert.equal(existsSync(journalPath), true, 'durable journal must exist after crash');
  const midJournal = JSON.parse(await readFile(journalPath, 'utf8'));
  assert.equal(midJournal.state, 'in_progress');
  assert.equal(midJournal.plan[0].status, 'deleted');
  assert.equal(existsSync(run1.manifestPath), false, 'manifest (file #1) should be deleted');
  assert.equal(existsSync(run1.videoPath), true, 'video.mp4 (file #2) should still exist');

  // Re-run via CLI -> resumes from durable journal and completes remaining deletions!
  const resumeRes = await runCli([
    'cleanup',
    '--config', ws.configPath,
    '--json',
    '--request-id', 'req-v06-a03-resume',
    '--run-id', run1.runId,
    '--receipt', receiptPath,
  ], { cwd: ws.workDir });

  const resumeEnv = assertValidV1Envelope(resumeRes.stdout, resumeRes.code);
  assert.equal(resumeEnv.ok, true);
  assert.equal(resumeEnv.data.resumed, true);
  assert.equal(resumeEnv.data.state, 'cleaned');

  // All owned files deleted, protected resources preserved
  assert.equal(existsSync(run1.manifestPath), false);
  assert.equal(existsSync(run1.videoPath), false);
  assert.equal(existsSync(run1.publishMetaPath), false);
  assert.equal(existsSync(run1.checkpointMp4Path), false);
  assert.equal(existsSync(run1.checkpointWavPath), false);
  assert.equal(existsSync(run1.runRefCopyPath), false);
  assert.equal(existsSync(unrefSnapPath), false, 'unreferenced pipeline snapshot should be deleted');
  assert.equal(existsSync(ws.refVoicePath), true, 'original reference voice audio must remain intact');
  assert.equal(existsSync(join(ws.hfCacheDir, 'model.onnx')), true, 'huggingface model cache must remain intact');
  assert.equal(existsSync(journalPath), true, 'completed journal must be preserved');

  // Tombstone check on run.json and `contentkit status --json`
  const cleanedRun = JSON.parse(await readFile(join(run1.runDir, 'run.json'), 'utf8'));
  assert.equal(cleanedRun.state, 'cleaned');
  assert.equal(cleanedRun.video.state, 'cleaned');
  assert.equal(cleanedRun.video.output, undefined, 'cleaned run must not point to deleted previewable MP4');
  assert.equal(cleanedRun.video.manifestPath, undefined, 'cleaned run must not point to deleted manifest');
  assert.equal(cleanedRun.cleanup.handoffId, receipt.handoffId);
  assert.equal(cleanedRun.cleanup.artifactId, run1.artifactId);

  const statusRes = await runCli([
    'status', '--config', ws.configPath, '--json', '--run-id', run1.runId,
  ], { cwd: ws.workDir });
  const statusEnv = assertValidV1Envelope(statusRes.stdout, statusRes.code);
  assert.equal(statusEnv.data.state, 'cleaned');
  assert.equal(statusEnv.data.manifestPath, undefined);

  // SQLite dedup history preserves `cleaned` status & active reservation
  const history = createHistoryStore(ws.historyDb);
  const histRow = history.getByRunId(run1.runId);
  assert.equal(histRow.status, 'cleaned');
  assert.equal(histRow.reservationActive, true);
  const dupAttempt = history.reserve({
    runId: randomUUID(),
    sourceKey: run1.sourceKey,
    templateId: 'editorial-vertical',
    templateVersion: '1.0.0',
    language: 'vi',
  });
  assert.equal(dupAttempt.acquired, false);
  assert.equal(dupAttempt.skipped, true);
  assert.equal(dupAttempt.reason, 'dedup_cleaned');

  // Idempotent replay after completion
  const replayRes = await runCli([
    'cleanup',
    '--config', ws.configPath,
    '--json',
    '--request-id', 'req-v06-a03-resume',
    '--run-id', run1.runId,
    '--receipt', receiptPath,
  ], { cwd: ws.workDir });
  const replayEnv = assertValidV1Envelope(replayRes.stdout, replayRes.code);
  assert.equal(replayEnv.ok, true);
  assert.equal(replayEnv.data.alreadyCleaned, true);
  assert.equal(replayEnv.data.state, 'cleaned');

  // Sub-case: replaced file content conflict during resume halts instead of deleting replaced file!
  const runConflict = await createRenderedRunFixture(ws, { mp4Content: 'v06-a03-original-mp4' });
  const conflictReceipt = buildValidReceipt(runConflict);
  const conflictReceiptPath = join(ws.receiptsDir, `${conflictReceipt.handoffId}.json`);
  await writeFile(conflictReceiptPath, json(conflictReceipt), 'utf8');

  const config = await loadConfig(ws.configPath);
  const app = createApp(config);
  await assert.rejects(
    () => app.cleanup({
      runId: runConflict.runId,
      receiptPath: conflictReceiptPath,
      onAfterFileDeleted: ({ deletedSoFar }) => {
        if (deletedSoFar === 1) throw new Error('simulated_interrupt');
      },
    }),
    /simulated_interrupt/,
  );

  // Replace video.mp4 with completely different content before resuming
  const replacementBytes = Buffer.from('REPLACED-UNEXPECTED-NEW-FILE-CONTENT');
  await writeFile(runConflict.videoPath, replacementBytes);

  const conflictRes = await runCli([
    'cleanup',
    '--config', ws.configPath,
    '--json',
    '--request-id', 'req-v06-a03-conflict',
    '--run-id', runConflict.runId,
    '--receipt', conflictReceiptPath,
  ], { cwd: ws.workDir });
  const conflictEnv = assertValidV1Envelope(conflictRes.stdout, conflictRes.code);
  assert.equal(conflictRes.code, 3);
  assert.equal(conflictEnv.ok, false);
  assert.equal(conflictEnv.error.code, 'cleanup_file_conflict');
  assert.deepEqual(
    await readFile(runConflict.videoPath),
    replacementBytes,
    'replaced file must NOT be deleted on hash conflict',
  );
});

test('V06-A04: ownership fixture with out-of-root path or escaped symlink halts before touching external file, emits sanitized error, and leaves all other files untouched', async (t) => {
  const ws = await setupWorkspace(t);
  const externalDir = await mkdtemp(join(tmpdir(), 'contentkit-v06-external-'));
  t.after(() => rm(externalDir, { recursive: true, force: true }));

  const externalCanaryPath = join(externalDir, 'do-not-touch-secret.txt');
  const externalCanaryBytes = Buffer.from('EXTERNAL-PROTECTED-CANARY-BYTES');
  await writeFile(externalCanaryPath, externalCanaryBytes);

  // Case 1: Out-of-root path inside ownership.json
  const runOut = await createRenderedRunFixture(ws, {
    mp4Content: 'v06-a04-out-mp4',
    ownership: {
      schemaVersion: 1,
      ownedFiles: [{ path: externalCanaryPath, kind: 'pipeline_input' }],
    },
  });
  const receiptOut = buildValidReceipt(runOut);
  const receiptOutPath = join(ws.receiptsDir, `${receiptOut.handoffId}.json`);
  await writeFile(receiptOutPath, json(receiptOut), 'utf8');

  const outRes = await runCli([
    'cleanup',
    '--config', ws.configPath,
    '--json',
    '--request-id', 'req-v06-a04-out',
    '--run-id', runOut.runId,
    '--receipt', receiptOutPath,
  ], { cwd: ws.workDir });

  const outEnv = assertValidV1Envelope(outRes.stdout, outRes.code);
  assert.equal(outRes.code, 3);
  assert.equal(outEnv.ok, false);
  assert.equal(outEnv.error.code, 'path_outside_root');
  assert.equal(outEnv.error.message.includes(externalCanaryPath), false, 'error message must be sanitized');
  assert.deepEqual(await readFile(externalCanaryPath), externalCanaryBytes);
  assert.equal(existsSync(runOut.manifestPath), true, 'manifest must be untouched');
  assert.equal(existsSync(runOut.videoPath), true, 'video must be untouched');
  assert.equal(existsSync(runOut.checkpointMp4Path), true, 'checkpoints must be untouched');
  assert.equal(existsSync(join(ws.cleanupDir, `${runOut.runId}.json`)), false);

  // Case 2: Escaped symlink inside owned checkpoint directory
  const runSym = await createRenderedRunFixture(ws, { mp4Content: 'v06-a04-sym-mp4' });
  const symlinkInsideMedia = join(runSym.runDir, 'media', 'render-abc123', 'escaped.bin');
  await symlink(externalCanaryPath, symlinkInsideMedia);

  const receiptSym = buildValidReceipt(runSym);
  const receiptSymPath = join(ws.receiptsDir, `${receiptSym.handoffId}.json`);
  await writeFile(receiptSymPath, json(receiptSym), 'utf8');

  const symRes = await runCli([
    'cleanup',
    '--config', ws.configPath,
    '--json',
    '--request-id', 'req-v06-a04-sym',
    '--run-id', runSym.runId,
    '--receipt', receiptSymPath,
  ], { cwd: ws.workDir });

  const symEnv = assertValidV1Envelope(symRes.stdout, symRes.code);
  assert.equal(symRes.code, 3);
  assert.equal(symEnv.ok, false);
  assert.equal(symEnv.error.code, 'symlink_not_allowed');
  assert.equal(symEnv.error.message.includes(externalCanaryPath), false, 'error message must be sanitized');
  assert.deepEqual(await readFile(externalCanaryPath), externalCanaryBytes);
  assert.equal(existsSync(runSym.manifestPath), true, 'manifest must be untouched');
  assert.equal(existsSync(runSym.videoPath), true, 'video must be untouched');
  assert.equal(existsSync(runSym.checkpointMp4Path), true, 'checkpoints must be untouched');
  // Case 3: Parent-directory symlink escape referenced by ownership.json (regular file at leaf, symlinked parent dir)
  const runParentSym = await createRenderedRunFixture(ws, {
    mp4Content: 'v06-a04-parent-sym-mp4',
  });
  const escapedDirLink = join(runParentSym.runDir, 'linked-outside');
  await symlink(externalDir, escapedDirLink);
  await writeFile(join(runParentSym.runDir, 'ownership.json'), json({
    schemaVersion: 1,
    ownedFiles: [{ path: join(escapedDirLink, 'do-not-touch-secret.txt'), kind: 'pipeline_input' }],
  }), 'utf8');

  const receiptParentSym = buildValidReceipt(runParentSym);
  const receiptParentSymPath = join(ws.receiptsDir, `${receiptParentSym.handoffId}.json`);
  await writeFile(receiptParentSymPath, json(receiptParentSym), 'utf8');

  const parentSymRes = await runCli([
    'cleanup',
    '--config', ws.configPath,
    '--json',
    '--request-id', 'req-v06-a04-parent-sym',
    '--run-id', runParentSym.runId,
    '--receipt', receiptParentSymPath,
  ], { cwd: ws.workDir });

  const parentSymEnv = assertValidV1Envelope(parentSymRes.stdout, parentSymRes.code);
  assert.equal(parentSymRes.code, 3);
  assert.equal(parentSymEnv.ok, false);
  assert.equal(parentSymEnv.error.code, 'symlink_escape');
  assert.equal(parentSymEnv.error.message.includes(externalCanaryPath), false, 'error message must be sanitized');
  assert.deepEqual(await readFile(externalCanaryPath), externalCanaryBytes);
  assert.equal(existsSync(runParentSym.manifestPath), true, 'manifest must be untouched');
  assert.equal(existsSync(runParentSym.videoPath), true, 'video must be untouched');
  assert.equal(existsSync(join(ws.cleanupDir, `${runParentSym.runId}.json`)), false);
});

test('V06-A05: orphan & WAV cache sweep cleans only 8-day verified orphan & 15-day unused WAV cache while keeping 8-day awaiting-approval artifact, dispatch_unknown/legacy runs, and referenced WAV cache intact', async (t) => {
  const ws = await setupWorkspace(t);
  const nowIso = '2026-12-20T00:00:00.000Z';
  const eightDaysAgoIso = '2026-12-12T00:00:00.000Z';
  const eightDaysAgoDate = new Date(eightDaysAgoIso);
  const fifteenDaysAgoDate = new Date('2026-12-05T00:00:00.000Z');
  const fiveDaysAgoDate = new Date('2026-12-15T00:00:00.000Z');

  // 1. 8-day-old verified orphan run (failed, no committed artifact, no lock/pin)
  const orphanRunId = randomUUID();
  const orphanDir = join(ws.runsDir, orphanRunId);
  await mkdir(join(orphanDir, 'media', 'voice-orphan001'), { recursive: true });
  const orphanTempFile = join(orphanDir, 'media', 'voice-orphan001', 'audio.wav');
  await writeFile(orphanTempFile, Buffer.from('orphan-wav'));
  await writeFile(join(orphanDir, 'run.json'), json({
    schemaVersion: 2,
    id: orphanRunId,
    state: 'failed',
    updatedAt: eightDaysAgoIso,
    sourceHash: sha256('orphan'),
    templateHash: sha256('tpl'),
    template: 'editorial-vertical@1.0.0',
    ai: {},
    generation: {},
    attempts: [],
  }), 'utf8');
  await utimes(join(orphanDir, 'run.json'), eightDaysAgoDate, eightDaysAgoDate);
  await utimes(orphanDir, eightDaysAgoDate, eightDaysAgoDate);

  // 2. 8-day-old awaiting-approval rendered run (MUST NOT be deleted!)
  const usedVoiceKey = 'usedvoicekey01';
  const approvalRun = await createRenderedRunFixture(ws, {
    mp4Content: 'awaiting-approval-mp4-must-stay',
    voiceKey: usedVoiceKey,
    updatedAt: eightDaysAgoIso,
  });
  await utimes(join(approvalRun.runDir, 'run.json'), eightDaysAgoDate, eightDaysAgoDate);
  await utimes(approvalRun.videoPath, eightDaysAgoDate, eightDaysAgoDate);
  await utimes(approvalRun.manifestPath, eightDaysAgoDate, eightDaysAgoDate);

  // 3. 8-day-old dispatch_unknown run (MUST NOT be deleted; reported in triage!)
  const unknownRunId = randomUUID();
  const unknownDir = join(ws.runsDir, unknownRunId);
  await mkdir(unknownDir, { recursive: true });
  await writeFile(join(unknownDir, 'run.json'), json({
    schemaVersion: 2,
    id: unknownRunId,
    state: 'dispatch_unknown',
    updatedAt: eightDaysAgoIso,
    sourceHash: sha256('unk'),
    templateHash: sha256('tpl'),
    template: 'editorial-vertical@1.0.0',
    ai: {},
    generation: {},
    attempts: [],
  }), 'utf8');
  await utimes(join(unknownDir, 'run.json'), eightDaysAgoDate, eightDaysAgoDate);

  // 4. 8-day-old legacy run directory missing run.json (MUST NOT be deleted; reported in triage!)
  const legacyRunId = randomUUID();
  const legacyDir = join(ws.runsDir, legacyRunId);
  await mkdir(legacyDir, { recursive: true });
  const legacyMp4 = join(legacyDir, 'legacy-render.mp4');
  await writeFile(legacyMp4, Buffer.from('legacy-mp4-without-manifest'));
  await utimes(legacyMp4, eightDaysAgoDate, eightDaysAgoDate);
  await utimes(legacyDir, eightDaysAgoDate, eightDaysAgoDate);

  // 5. WAV cache entries:
  //    a) 15-day-old unused WAV cache -> MUST BE CLEANED!
  //    b) 15-day-old referenced WAV cache (usedVoiceKey) -> MUST STAY INTACT!
  //    c) 5-day-old recent unused WAV cache -> MUST STAY INTACT!
  const voiceCacheRoot = join(ws.cacheDir, 'voice');
  const unusedOldWavDir = join(voiceCacheRoot, 'voice-unusedold15d');
  const usedOldWavDir = join(voiceCacheRoot, `voice-${usedVoiceKey}`);
  const recentUnusedWavDir = join(voiceCacheRoot, 'voice-recentunused5d');

  for (const [dir, date] of [
    [unusedOldWavDir, fifteenDaysAgoDate],
    [usedOldWavDir, fifteenDaysAgoDate],
    [recentUnusedWavDir, fiveDaysAgoDate],
  ]) {
    await mkdir(dir, { recursive: true });
    const wavFile = join(dir, 'audio.wav');
    await writeFile(wavFile, Buffer.from(`wav-${dir}`));
    await utimes(wavFile, date, date);
    await utimes(dir, date, date);
  }

  // First run dry-run with fixture clock
  const dryRes = await runCli([
    'cleanup',
    '--orphans',
    '--config', ws.configPath,
    '--now', nowIso,
    '--dry-run',
    '--json',
    '--request-id', 'req-v06-a05-dry',
  ], { cwd: ws.workDir });

  const dryEnv = assertValidV1Envelope(dryRes.stdout, dryRes.code);
  assert.equal(dryEnv.ok, true);
  assert.equal(dryEnv.data.dryRun, true);
  assert.ok(dryEnv.data.toDelete.some((item) => item.kind === 'orphan_run' && item.runId === orphanRunId));
  assert.ok(dryEnv.data.toDelete.some((item) => item.kind === 'wav_cache' && item.voiceKey === 'unusedold15d'));
  assert.equal(dryEnv.data.toDelete.length, 2);
  // Nothing deleted in dry-run
  assert.equal(existsSync(orphanTempFile), true);
  assert.equal(existsSync(unusedOldWavDir), true);

  // Run real sweep via `cleanup-orphans`
  const realRes = await runCli([
    'cleanup-orphans',
    '--config', ws.configPath,
    '--now', nowIso,
    '--json',
    '--request-id', 'req-v06-a05-real',
  ], { cwd: ws.workDir });

  const realEnv = assertValidV1Envelope(realRes.stdout, realRes.code);
  assert.equal(realEnv.ok, true);
  assert.equal(realEnv.data.dryRun, false);
  assert.equal(realEnv.data.deleted.length, 2);
  assert.ok(realEnv.data.deleted.some((item) => item.kind === 'orphan_run' && item.runId === orphanRunId));
  assert.ok(realEnv.data.deleted.some((item) => item.kind === 'wav_cache' && item.voiceKey === 'unusedold15d'));

  // Verified orphan & 15-day unused WAV cache are deleted
  assert.equal(existsSync(orphanDir), false, 'verified 8-day orphan run must be cleaned');
  assert.equal(existsSync(unusedOldWavDir), false, '15-day unused WAV cache must be cleaned');

  // Awaiting-approval artifact, dispatch_unknown, legacy run, referenced WAV cache, recent WAV cache, and model cache MUST stay intact!
  assert.equal(existsSync(approvalRun.videoPath), true, 'awaiting-approval MP4 must stay intact');
  assert.equal(existsSync(approvalRun.publishMetaPath), true, 'awaiting-approval publish-meta must stay intact');
  assert.equal(existsSync(approvalRun.manifestPath), true, 'awaiting-approval manifest must stay intact');
  assert.equal(existsSync(join(unknownDir, 'run.json')), true, 'dispatch_unknown run must stay intact');
  assert.equal(existsSync(legacyMp4), true, 'legacy run missing run.json must stay intact');
  assert.equal(existsSync(join(usedOldWavDir, 'audio.wav')), true, 'referenced WAV cache must stay intact');
  assert.equal(existsSync(join(recentUnusedWavDir, 'audio.wav')), true, 'recent WAV cache must stay intact');
  assert.equal(existsSync(join(ws.hfCacheDir, 'model.onnx')), true, 'huggingface model cache must stay intact');

  // Triage items reported for operator review
  assert.ok(realEnv.data.triage.some((item) => item.runId === approvalRun.runId && item.reason === 'awaiting_approval_or_receipt'));
  assert.ok(realEnv.data.triage.some((item) => item.runId === unknownRunId && item.reason === 'dispatch_unknown_requires_triage'));
  assert.ok(realEnv.data.triage.some((item) => item.runId === legacyRunId && item.reason === 'missing_run_manifest_requires_triage'));
});

test('V06 extra: config env overrides (CONTENTKIT_RECEIPTS_DIR, CONTENTKIT_PINS_DIR, CONTENTKIT_CLEANUP_DIR) and canonical targetDigest parity with S01', async (t) => {
  const ws = await setupWorkspace(t);
  const customReceipts = join(ws.workDir, 'custom-receipts');
  const customPins = join(ws.workDir, 'custom-pins');
  const customCleanup = join(ws.workDir, 'custom-cleanup');

  const loaded = await loadConfig(ws.configPath, {
    cwd: ws.workDir,
    env: {
      CONTENTKIT_RECEIPTS_DIR: customReceipts,
      CONTENTKIT_PINS_DIR: customPins,
      CONTENTKIT_CLEANUP_DIR: customCleanup,
    },
  });
  assert.equal(loaded.paths.receiptsDir, customReceipts);
  assert.equal(loaded.paths.pinsDir, customPins);
  assert.equal(loaded.paths.cleanupDir, customCleanup);
  assert.equal(loaded.cleanup.orphanDays, 7);
  assert.equal(loaded.cleanup.wavCacheDays, 14);

  // S01 canonical targetDigest parity: order-independent & deduplicated
  const digestA = computeTargetDigest([
    { platform: 'youtube', accountId: 'acct-2' },
    { platform: 'tiktok', accountId: 'acct-1' },
    { platform: 'youtube', accountId: 'acct-2' },
  ]);
  const digestB = computeTargetDigest([
    ['tiktok', 'acct-1'],
    ['youtube', 'acct-2'],
  ]);
  assert.equal(digestA, digestB);
  assert.match(digestA, /^[0-9a-f]{64}$/);
});
