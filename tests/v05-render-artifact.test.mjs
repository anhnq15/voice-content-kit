import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import {
  computeArtifactId,
  createApp,
  ENV_LOCK_FILE,
  ENV_LOCK_STATE_DIR,
  ENV_LOCK_TOKEN,
  listCommittedManifests,
  loadConfig,
  queryLockAudit,
  validatePublishedArtifact,
} from '../src/app/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import {
  generateDelegationToken,
  getHostBootId,
  hashDelegationToken,
  tryAcquireOsFlock,
  writeJsonAtomic,
} from '../src/services/host-lock.mjs';
import { audioSamples } from '../src/services/media/voice.mjs';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const v1SlideDir = fileURLToPath(new URL('../fixtures/v1/slide-720x1280-24fps', import.meta.url));
const v1PlanPath = join(v1SlideDir, 'plan.json');
const v1Plan = JSON.parse(await readFile(v1PlanPath, 'utf8'));

let sharedWorkDir;
let sharedCacheDir;
let stubPythonBin;
let validRefWav;

function createSineWavBuffer(durationSeconds = 0.25, sampleRate = 24000, freq = 440) {
  const numSamples = Math.round(durationSeconds * sampleRate);
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 12000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

const VIENEU_STUB_PY = `#!/usr/bin/env python3
import argparse
import hashlib
import json
import math
import os
import struct
import sys
import wave

# argv[1] is runtime/vieneu-infer-batch.py; parse flags after it.
parser = argparse.ArgumentParser()
parser.add_argument("--check", action="store_true")
parser.add_argument("--test_list")
parser.add_argument("--res_dir")
parser.add_argument("--model", required=True)
parser.add_argument("--revision", required=True)
parser.add_argument("--voice")
args, _unknown = parser.parse_known_args(sys.argv[2:])

if args.check:
    print("vieneu-3.0.0-fixture/onnxruntime-1.20.0/codec-" + args.revision[:12])
    sys.exit(0)

if not args.test_list or not args.res_dir:
    sys.stderr.write("Missing --test_list or --res_dir\\n")
    sys.exit(2)

with open(args.test_list, "r", encoding="utf-8") as fh:
    jobs = [json.loads(line) for line in fh if line.strip()]

ref_audio = jobs[0].get("ref_audio") if jobs else None
if ref_audio and args.voice:
    sys.stderr.write("choose either a preset or a reference\\n")
    sys.exit(2)

ref_hash = None
if ref_audio:
    with open(ref_audio, "rb") as rf:
        ref_hash = hashlib.sha256(rf.read()).hexdigest()

log_path = os.environ.get("VIENEU_STUB_LOG")
if log_path:
    entry = {
        "mode": "reference" if ref_audio else ("preset" if args.voice else "model-default"),
        "voice": args.voice,
        "ref_hash": ref_hash,
        "jobs": [j["id"] for j in jobs],
    }
    with open(log_path, "a", encoding="utf-8") as lf:
        lf.write(json.dumps(entry) + "\\n")

# Generate deterministic audible 24kHz mono WAV (0.28s per scene) with distinct frequency per mode.
sr = 24000
dur = float(os.environ.get("VIENEU_STUB_SCENE_SECONDS", "0.28"))
freq = 440.0 if ref_audio else (523.25 if args.voice else 392.0)
n_samples = int(sr * dur)
for idx, job in enumerate(jobs):
    out_wav = os.path.join(args.res_dir, f"{job['id']}.wav")
    f = freq + idx * 35.0
    with wave.open(out_wav, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        frames = bytearray()
        for i in range(n_samples):
            val = int(12000 * math.sin(2.0 * math.pi * f * i / sr))
            frames.extend(struct.pack("<h", val))
        wf.writeframes(bytes(frames))
`;

before(async () => {
  sharedWorkDir = await mkdtemp(join(tmpdir(), 'contentkit-v05-shared-'));
  sharedCacheDir = join(sharedWorkDir, 'cache');
  await mkdir(sharedCacheDir, { recursive: true });
  stubPythonBin = join(sharedWorkDir, 'vieneu-stub.py');
  await writeFile(stubPythonBin, VIENEU_STUB_PY, { mode: 0o755 });
  await chmod(stubPythonBin, 0o755);
  validRefWav = join(sharedWorkDir, 'outside-git-narration-ref.wav');
  await writeFile(validRefWav, createSineWavBuffer(0.3, 24000, 330));
});

after(async () => {
  if (sharedWorkDir) {
    await rm(sharedWorkDir, { recursive: true, force: true });
  }
});

function runCli(args, { cwd, env = {} } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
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
    child.on('error', rejectPromise);
    child.on('close', (code, signal) => resolvePromise({ code, signal, stdout, stderr }));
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

async function createMockGateway(t, planPayload = v1Plan) {
  let calls = 0;
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/catalog') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        entries: [{ workspace_id: 'v05-test', provider: 'codex', status: 'ready' }],
      }));
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/v1/attempts/')) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ detail: 'Attempt not found.' }));
      return;
    }
    calls++;
    let rawBody = '';
    for await (const chunk of req) {
      rawBody += chunk.toString('utf8');
    }
    const parsedBody = rawBody ? JSON.parse(rawBody) : {};
    const text = typeof planPayload === 'function' ? planPayload(parsedBody, calls) : JSON.stringify(planPayload);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: `gw-v05-${calls}`,
      provider: 'codex',
      text,
    }));
  });
  await new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(0, '127.0.0.1', resolvePromise);
  });
  t.after(() => new Promise((resolvePromise) => server.close(resolvePromise)));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    getCalls: () => calls,
  };
}

async function createV05Project(t, {
  baseUrl = 'http://127.0.0.1:1',
  refAudioPath = validRefWav,
  defaultProfile = 'narration-ref',
  tempo = 1.1,
  useSharedCache = true,
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v05-proj-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const lockRoot = join(root, 'locks');
  const lockFile = join(lockRoot, 'heavy-work.lock');
  const lockStateDir = join(lockRoot, 'state');
  const exportRoot = join(root, 'exports');
  const runsDir = join(root, 'data', 'runs');
  const cacheDir = useSharedCache ? sharedCacheDir : join(root, 'data', 'cache');
  const stubLog = join(root, 'vieneu-calls.jsonl');
  const configPath = join(root, 'contentkit.yaml');

  await mkdir(join(root, 'inputs'), { recursive: true });
  await writeFile(configPath, stringify({
    schemaVersion: 1,
    paths: {
      runsDir,
      cacheDir,
      outputDir: exportRoot,
    },
    ai: {
      active: 'wrapper',
      profiles: {
        wrapper: {
          transport: 'ai-cli-wrapper',
          baseUrl,
          workspaceId: 'v05-test',
          provider: 'codex',
          tokenEnv: 'TEST_V05_TOKEN',
          stream: false,
        },
      },
    },
    captions: {
      mode: 'segment',
      language: 'vi',
    },
    tts: {
      defaultProfileByLanguage: { vi: defaultProfile },
      profiles: {
        'narration-ref': {
          engine: 'vieneu',
          language: 'vi',
          pythonBin: stubPythonBin,
          model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
          tempo,
          voice: { kind: 'reference', audioPath: refAudioPath },
        },
        'ads-default': {
          engine: 'vieneu',
          language: 'vi',
          pythonBin: stubPythonBin,
          model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
          tempo: 1,
          voice: { kind: 'model-default' },
        },
        'preset-vi': {
          engine: 'vieneu',
          language: 'vi',
          pythonBin: stubPythonBin,
          model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
          tempo: 1,
          voice: { kind: 'preset', name: 'Tuyen' },
        },
      },
    },
  }));

  const env = {
    TEST_V05_TOKEN: 'secret-v05-token-123',
    [ENV_LOCK_FILE]: lockFile,
    [ENV_LOCK_STATE_DIR]: lockStateDir,
    VIENEU_STUB_LOG: stubLog,
  };

  return {
    root,
    configPath,
    exportRoot,
    runsDir,
    cacheDir,
    lockFile,
    lockStateDir,
    stubLog,
    env,
  };
}

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

test('GitHub Trending measures the WAV and outro before it accepts or exports an out-of-range plan', async (t) => {
  const line = 'Demo kiểm tra đầu vào và giải thích từng bước để người dùng hiểu kết quả trong quy trình làm việc.';
  const repository = 'org/demo';
  const plan = {
    ...v1Plan,
    scenes: [
      { kind: 'repo', heading: 'Demo', repository, subheading: 'Giới thiệu' },
      { kind: 'workflow', heading: 'Quy trình', steps: [
        { title: 'Đầu vào', detail: 'Dữ liệu' }, { title: 'Đầu ra', detail: 'Kết quả' },
      ] },
      ...['Ví dụ', 'Cách dùng', 'Kết quả', 'Giới hạn', 'Kết luận'].map((heading) => ({ kind: 'title', heading })),
    ].map((layout, index) => ({
      id: `trending-${index}`, narration: `${layout.heading} ${Array(3).fill(line).join(' ')}`, layout,
    })),
  };
  delete plan.flow;
  const gw = await createMockGateway(t, plan);
  const nativePack = new URL('../templates/frame-library/frame-kinetic-type/', import.meta.url);
  const kineticFramePlan = {
    title: 'Demo',
    narrativeContractVersion: 1,
    musicMood: 'technology',
    hookVariants: [
      { id: 'question', text: 'Công cụ kiểm tra bản dựng này hoạt động ra sao?' },
      { id: 'result', text: 'Kiểm tra bản dựng nhanh chỉ bằng một lệnh' },
      { id: 'contrarian', text: 'Đừng chạy kiểm thử thủ công từng bước nữa' },
    ],
    selectedHook: 'question',
    sourceCoverage: [{ topic: 'Demo', frameIds: plan.scenes.map(({ id }) => id) }],
    frames: plan.scenes.map((scene, index, arr) => {
      const bridge = `bước số ${index + 1}.`;
      const isLast = index === arr.length - 1;
      return {
        id: scene.id,
        role: index === 0 ? 'hook' : isLast ? 'takeaway' : 'body',
        layout: index === 0 ? 'hero' : isLast ? 'cta' : 'steps',
        motion: index === 0 ? 'punch' : 'build',
        transition: index === 0 ? 'cut' : 'fade',
        captionStyle: 'kinetic',
        safeZoneProfile: 'universal-short',
        narration: isLast ? `Tổng kết ngắn gọn cho ${scene.layout.heading} trong dự án mẫu này.` : `Nội dung chính về ${scene.layout.heading} dẫn tới ${bridge}`,
        ...(isLast ? {} : { boundaryAfter: { kind: 'flow', bridge } }),
        brief: `Hiển thị ${scene.layout.heading} cùng minh họa rõ ràng.`,
      };
    }),
    tiktokMetadata: { title: 'Demo', hashtags: ['devnguoilao', 'anhnq41'], description: 'Giới thiệu ngắn gọn về công cụ kiểm tra bản dựng.' },
  };
  const kineticHtml = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{width:1080px;height:1920px;background:#0e0e0e;color:#f5f5f5;font-family:sans-serif;padding:220px 100px}
.title{font-size:64px;font-weight:800;line-height:1.2}
</style></head><body><h1 class="title">Kiểm tra bản dựng tự động</h1><script>
const tl=gsap.timeline({paused:true});tl.fromTo('.title',{opacity:0},{opacity:1,duration:0.4});
window.__timelines=window.__timelines||{};window.__timelines.main=tl;window.__hvPlayAll=()=>tl.play(0);
</script></body></html>`;
  const native = await createMockGateway(t, (body) => {
    const prompt = String(body?.prompt ?? '');
    if (prompt.includes('input-to-frames')) return JSON.stringify(kineticFramePlan);
    if (prompt.includes('narrative quality gate') || prompt.includes('final UI quality gate')) {
      return JSON.stringify({ status: 'pass', fixes: [], summary: 'ok' });
    }
    return kineticHtml;
  });
  const snapshotId = 'snap-4321e549-cd3e-4c57-9d21-de9db26a53f2';
  const text = '# Demo\n\n' + Array(12).fill(line).join('\n\n');
  const digest = sha256Buffer(Buffer.from(text));
  // repo-tour and repo-frame follow the legacy repo-mode page flows, not the slide editorial durations (v14, v11).
  for (const [template, duration] of [['repo-card', 0.28], ['repo-card', 31],
    ['frame-kinetic-type', 0.28], ['frame-kinetic-type', 23]]) {
    const library = template === 'frame-kinetic-type';
    const gateway = library ? native : gw;
    const proj = await createV05Project(t, { baseUrl: gateway.baseUrl, useSharedCache: false });
    const dir = join(dirname(proj.runsDir), 'snapshots');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${snapshotId}.json`), JSON.stringify({
      schemaVersion: 1, snapshotId, kind: 'url', collector: 'github-trending', state: 'ready',
      reader: 'github-readme', sourceKey: `github:${repository}`, sourceHash: digest, sha256: digest,
      provenance: { repo: { displayName: repository } }, text,
    }));
    const success = library && duration === 23;
    const target = join(proj.root, 'native');
    if (success) {
      await cp(nativePack, target, { recursive: true });
      const manifest = join(target, 'template.yaml');
      await writeFile(manifest, (await readFile(manifest, 'utf8')).replace('fps: 30', 'fps: 3'));
    }
    const before = gateway.getCalls();
    const result = await runCli([
      'run', '--config', proj.configPath, ...(success ? ['--template-path', target] : ['--template', template]),
      '--snapshot-id', snapshotId, '--json',
    ], { cwd: proj.root, env: { ...proj.env, VIENEU_STUB_SCENE_SECONDS: String(duration) } });
    const envelope = assertValidV1Envelope(result.stdout, result.code);
    if (success) {
      assert.equal(envelope.ok, true, JSON.stringify(envelope));
      const video = envelope.data.video;
      assert.ok(video.media.durationSeconds >= 150 && video.media.durationSeconds < 180);
      assert.equal(video.media.hasAudio, true);
      assert.equal(video.settings.renderer, 'frame');
      // 1 plan + 1 story + 7 per-frame html + 1 review = 10 calls
      assert.ok(gateway.getCalls() - before >= 10);
      t.diagnostic(`Native Frame MP4: ${video.media.durationSeconds}s, ${video.media.width}x${video.media.height}, audio present`);
      continue;
    }
    assert.equal(envelope.error?.code, 'trending_needs_review', result.stderr);
    const measured = Number(envelope.error.message.match(/đo được ([\d.]+) giây/u)?.[1]);
    assert.ok(duration < 1 ? measured < 150 : measured >= 180, envelope.error.message);
    // repo-card: 3 rounds; frame-kinetic-type: 1 plan + 3 story duration repair attempts = 4 calls (no wasted HTML calls!)
    assert.equal(gateway.getCalls() - before, library ? 4 : 3);
    assert.deepEqual(await listFilesRecursive(proj.exportRoot), []);
  }
});

async function listFilesRecursive(dir) {
  const results = [];
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else results.push(full);
    }
  }
  await walk(dir);
  return results;
}

test('V05-A01: Slide 720x1280 @ 24 fps with VieNeu reference profile verifies ffprobe, cues in final WAV, S01 schemas, hashes & artifactId', async (t) => {
  const gw = await createMockGateway(t);
  const proj = await createV05Project(t, { baseUrl: gw.baseUrl, refAudioPath: validRefWav, tempo: 1.15 });

  const res = await runCli([
    'run',
    '--config', proj.configPath,
    '--json',
    '--request-id', 'req-v05-a01',
    '--correlation-id', 'corr-v05-a01',
    '--template-path', v1SlideDir,
    '--text', 'Nội dung nghiệm thu Slide 720x1280 ở 24 fps.',
    '--voice-profile', 'narration-ref',
  ], { cwd: proj.root, env: proj.env });

  const envelope = assertValidV1Envelope(res.stdout, res.code);
  assert.equal(envelope.ok, true);
  assert.equal(envelope.requestId, 'req-v05-a01');
  assert.equal(envelope.data.state, 'rendered');
  assert.ok(envelope.data.runId);
  assert.match(envelope.data.artifactId, /^sha256:[0-9a-f]{64}$/);
  assert.ok(envelope.data.manifestPath);

  // Verify manifest & sidecar on disk against S01 schemas and exact SHA-256 formula.
  const verified = await validatePublishedArtifact({
    manifestPath: envelope.data.manifestPath,
    exportRoot: proj.exportRoot,
    expectedRunId: envelope.data.runId,
    expectedArtifactId: envelope.data.artifactId,
  });
  const { manifest, publishMeta, videoPath, publishMetaPath } = verified;
  validate('artifact-manifest/v1', manifest, 'artifact-manifest/v1');
  validate('publish-meta/v1', publishMeta, 'publish-meta/v1');

  assert.equal(manifest.templateId, 'slide-v1-720p24');
  assert.equal(manifest.templateVersion, '1.0.0');
  assert.equal(manifest.media.width, 720);
  assert.equal(manifest.media.height, 1280);
  assert.equal(manifest.media.fps, 24);
  assert.equal(manifest.media.videoCodec, 'h264');
  assert.equal(manifest.media.audioCodec, 'aac');
  assert.equal(manifest.media.hasAudio, true);
  assert.ok(manifest.media.durationSeconds > 0);

  // Independent real ffprobe check on the committed MP4.
  const { stdout: probeRaw } = await execFileAsync('ffprobe', [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', videoPath,
  ]);
  const probed = JSON.parse(probeRaw);
  const vStream = probed.streams.find((s) => s.codec_type === 'video');
  const aStream = probed.streams.find((s) => s.codec_type === 'audio');
  assert.equal(vStream.width, 720);
  assert.equal(vStream.height, 1280);
  assert.equal(vStream.codec_name, 'h264');
  assert.equal(aStream.codec_name, 'aac');
  const [fpsNum, fpsDen] = vStream.avg_frame_rate.split('/').map(Number);
  assert.ok(Math.abs(fpsNum / fpsDen - 24) < 0.01);

  // V42-A: the sidecar tells the video length and the narration of every scene.
  const probedSeconds = Number(vStream.duration ?? probed.format.duration);
  assert.ok(Math.abs(publishMeta.durationSeconds - probedSeconds) <= 0.5,
    `V42-A duration ${publishMeta.durationSeconds} vs ffprobe ${probedSeconds}`);
  assert.deepEqual(publishMeta.narration, v1Plan.scenes.map((scene) => scene.narration), 'V42-A narration');

  // Independent SHA-256 and artifactId formula verification.
  const mp4Bytes = await readFile(videoPath);
  const metaBytes = await readFile(publishMetaPath);
  const mp4Hex = sha256Buffer(mp4Bytes);
  const metaHex = sha256Buffer(metaBytes);
  assert.equal(manifest.video.sha256, mp4Hex);
  assert.equal(manifest.video.bytes, mp4Bytes.length);
  assert.equal(manifest.publishMeta.sha256, metaHex);
  assert.equal(manifest.publishMeta.bytes, metaBytes.length);
  const expectedId = `sha256:${sha256Buffer(Buffer.from(JSON.stringify(['contentkit-artifact/v1', mp4Hex, metaHex]), 'utf8'))}`;
  assert.equal(manifest.artifactId, expectedId);
  assert.equal(computeArtifactId(mp4Hex, metaHex), expectedId);

  // Verify caption cues are anchored strictly within the final speed-adjusted WAV duration.
  const runJson = JSON.parse(await readFile(join(proj.runsDir, envelope.data.runId, 'run.json'), 'utf8'));
  const wavPath = join(runJson.video.checkpoints.voice.dir, 'audio.wav');
  const totalWavSamples = await audioSamples(wavPath);
  const captions = JSON.parse(await readFile(join(runJson.video.checkpoints.captions.dir, 'captions.json'), 'utf8'));
  assert.equal(captions.cues.length, v1Plan.scenes.length);
  for (const cue of captions.cues) {
    assert.ok(cue.startSample >= 0 && cue.startSample < cue.endSample);
    assert.ok(cue.endSample <= totalWavSamples, 'cue endSample must lie within final mixed/tempo-adjusted WAV');
  }

  // Reference audio snapshot recorded by hash inside run dir, NEVER copied into export root!
  const refHash = sha256Buffer(await readFile(validRefWav));
  assert.equal(runJson.video.settings.reference.hash, refHash);
  const exportedFiles = await listFilesRecursive(proj.exportRoot);
  assert.ok(!exportedFiles.some((f) => f.endsWith('.wav')), 'reference audio must never be copied into export artifact');
  assert.doesNotMatch(await readFile(envelope.data.manifestPath, 'utf8'), new RegExp(basename(validRefWav)));

  // SQLite history & status --json reflect rendered state and artifactId.
  const statusRes = await runCli([
    'status', '--config', proj.configPath, '--json', '--run-id', envelope.data.runId,
  ], { cwd: proj.root, env: proj.env });
  const statusEnv = assertValidV1Envelope(statusRes.stdout, statusRes.code);
  assert.equal(statusEnv.data.state, 'rendered');
  assert.equal(statusEnv.data.artifactId, expectedId);
  assert.equal(statusEnv.data.manifestPath, envelope.data.manifestPath);

  const histRes = await runCli([
    'history', '--config', proj.configPath, '--json', '--run-id', envelope.data.runId,
  ], { cwd: proj.root, env: proj.env });
  const histEnv = assertValidV1Envelope(histRes.stdout, histRes.code);
  assert.equal(histEnv.data.items.length, 1);
  assert.equal(histEnv.data.items[0].artifactId, expectedId);
});

test('V05-A02: without ref file, doctor reports separate capabilities, model-default & preset render cleanly, reference fails preflight, and --voice-ref overrides --voice-profile', async (t) => {
  const gw = await createMockGateway(t);
  const missingRef = join(sharedWorkDir, 'does-not-exist-ref.wav');
  const proj = await createV05Project(t, {
    baseUrl: gw.baseUrl,
    refAudioPath: missingRef,
    defaultProfile: 'ads-default',
  });

  // 1. doctor --json reports separate capabilities for voice, ffmpeg, browser, captions.
  const docRes = await runCli([
    'doctor', '--config', proj.configPath, '--json',
  ], { cwd: proj.root, env: proj.env });
  const docEnv = assertValidV1Envelope(docRes.stdout, docRes.code);
  assert.equal(docEnv.ok, true);
  assert.equal(docEnv.data.ok, true);

  const caps = docEnv.data.capabilities;
  assert.ok(caps.voice && caps.ffmpeg && caps.browser && caps.captions);
  assert.equal(caps.ffmpeg.ready, true);
  assert.equal(caps.browser.ready, true);
  assert.equal(caps.captions.ready, true);
  assert.equal(caps.voice.ready, true);
  assert.equal(caps.voice.profiles['ads-default'].mode, 'model-default');
  assert.equal(caps.voice.profiles['ads-default'].requiresReference, false);
  assert.equal(caps.voice.profiles['ads-default'].ready, true);
  assert.equal(caps.voice.profiles['preset-vi'].mode, 'preset');
  assert.equal(caps.voice.profiles['preset-vi'].requiresReference, false);
  assert.equal(caps.voice.profiles['preset-vi'].ready, true);
  assert.equal(caps.voice.profiles['narration-ref'].mode, 'reference');
  assert.equal(caps.voice.profiles['narration-ref'].requiresReference, true);
  assert.equal(caps.voice.profiles['narration-ref'].ready, false);
  assert.equal(caps.voice.profiles['narration-ref'].reference.state, 'unavailable');
  assert.equal(caps.voice.modes['model-default'].ready, true);
  assert.equal(caps.voice.modes.preset.ready, true);
  assert.equal(caps.voice.modes.reference.ready, false);

  // 2. Selecting reference profile when ref audio is missing fails preflight BEFORE AI dispatch.
  const missingRes = await runCli([
    'run', '--config', proj.configPath, '--json',
    '--template-path', v1SlideDir,
    '--text', 'Thử profile reference thiếu file mẫu.',
    '--voice-profile', 'narration-ref',
  ], { cwd: proj.root, env: proj.env });
  const missingEnv = assertValidV1Envelope(missingRes.stdout, missingRes.code);
  assert.equal(missingRes.code, 3);
  assert.equal(missingEnv.ok, false);
  assert.equal(gw.getCalls(), 0, 'missing reference must fail preflight before AI dispatch');

  // 3. model-default profile renders cleanly with NO reference file present.
  const defaultRes = await runCli([
    'render', '--config', proj.configPath, '--json',
    '--plan', v1PlanPath,
    '--template-path', v1SlideDir,
    '--voice-profile', 'ads-default',
  ], { cwd: proj.root, env: proj.env });
  const defaultEnv = assertValidV1Envelope(defaultRes.stdout, defaultRes.code);
  assert.equal(defaultEnv.ok, true);
  assert.equal(defaultEnv.data.state, 'rendered');
  await validatePublishedArtifact({
    manifestPath: defaultEnv.data.manifestPath,
    exportRoot: proj.exportRoot,
    expectedArtifactId: defaultEnv.data.artifactId,
  });

  // 4. preset profile renders cleanly with NO reference file present.
  const presetRes = await runCli([
    'render', '--config', proj.configPath, '--json',
    '--plan', v1PlanPath,
    '--template-path', v1SlideDir,
    '--voice-profile', 'preset-vi',
  ], { cwd: proj.root, env: proj.env });
  const presetEnv = assertValidV1Envelope(presetRes.stdout, presetRes.code);
  assert.equal(presetEnv.ok, true);
  assert.equal(presetEnv.data.state, 'rendered');
  assert.notEqual(presetEnv.data.artifactId, defaultEnv.data.artifactId);

  // 5. Passing BOTH --voice-profile (preset-vi) AND --voice-ref -> --voice-ref takes precedence!
  const overrideRes = await runCli([
    'render', '--config', proj.configPath, '--json',
    '--plan', v1PlanPath,
    '--template-path', v1SlideDir,
    '--voice-profile', 'preset-vi',
    '--voice-ref', validRefWav,
  ], { cwd: proj.root, env: proj.env });
  const overrideEnv = assertValidV1Envelope(overrideRes.stdout, overrideRes.code);
  assert.equal(overrideEnv.ok, true);
  assert.equal(overrideEnv.data.state, 'rendered');
  assert.equal(overrideEnv.data.run.video.settings.profile.profileId, 'preset-vi');
  assert.equal(overrideEnv.data.run.video.settings.profile.voice.kind, 'reference');
  assert.equal(overrideEnv.data.run.video.settings.profile.voiceRefOverride, true);

  const stubCalls = (await readFile(proj.stubLog, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(stubCalls.some((c) => c.mode === 'model-default'), true);
  assert.equal(stubCalls.some((c) => c.mode === 'preset' && c.voice === 'Tuyen'), true);
  const expectedRefHash = sha256Buffer(await readFile(validRefWav));
  assert.equal(stubCalls.some((c) => c.mode === 'reference' && c.ref_hash === expectedRefHash), true);
});

async function waitForFile(filePath, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const data = await readFile(filePath, 'utf8');
      if (data.trim()) return data.trim();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

test('V05-A03: kill between staging and commit exposes no valid manifest; resume commits 1 valid manifest; kill after commit reconciles same artifactId', async (t) => {
  const proj = await createV05Project(t, { defaultProfile: 'ads-default' });
  const appUrl = new URL('../src/app/index.mjs', import.meta.url).href;

  // --- Part 1: Kill worker BETWEEN staging and commit ---
  const beforeCommitSignal = join(proj.root, 'before-commit.json');
  const workerScriptBefore = `
    import { readFile, writeFile } from 'node:fs/promises';
    import { createApp, loadConfig } from ${JSON.stringify(appUrl)};
    const config = await loadConfig(${JSON.stringify(proj.configPath)}, { cwd: ${JSON.stringify(proj.root)}, env: process.env });
    const app = createApp(config);
    const plan = JSON.parse(await readFile(${JSON.stringify(v1PlanPath)}, 'utf8'));
    await app.renderPlan(plan, { templatePath: ${JSON.stringify(v1SlideDir)} }, {
      voiceProfile: 'ads-default',
      async onBeforeCommit(info) {
        await writeFile(${JSON.stringify(beforeCommitSignal)}, JSON.stringify(info));
        await new Promise(() => {}); // wait to be SIGKILLed
      },
    });
  `;
  const worker1 = spawn(process.execPath, ['--input-type=module', '-e', workerScriptBefore], {
    cwd: proj.root,
    env: { ...process.env, ...proj.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let worker1Err = '';
  worker1.stderr.setEncoding('utf8').on('data', (c) => { worker1Err += c; });
  const worker1Closed = once(worker1, 'close');
  t.after(async () => {
    if (worker1.exitCode === null && worker1.signalCode === null) worker1.kill('SIGKILL');
    await worker1Closed;
  });

  const beforeInfoRaw = await waitForFile(beforeCommitSignal);
  const beforeInfo = JSON.parse(beforeInfoRaw);

  // Consumer observing export root BEFORE commit sees ZERO valid manifests!
  const beforeManifests = await listCommittedManifests(proj.exportRoot);
  assert.equal(beforeManifests.length, 0, 'consumer must not see any committed manifest before atomic commit');

  worker1.kill('SIGKILL');
  const [, sig1] = await worker1Closed;
  assert.equal(sig1, 'SIGKILL', worker1Err);

  // Consumer STILL sees ZERO valid manifests after crash.
  assert.equal((await listCommittedManifests(proj.exportRoot)).length, 0);

  // Identify the runId on disk and resume via CLI --json.
  const runDirs1 = (await readdir(proj.runsDir)).filter((name) => !name.startsWith('.'));
  assert.equal(runDirs1.length, 1);
  const runId1 = runDirs1[0];

  const resume1 = await runCli([
    'resume', '--config', proj.configPath, '--json', '--run-id', runId1,
  ], { cwd: proj.root, env: proj.env });
  const resume1Env = assertValidV1Envelope(resume1.stdout, resume1.code);
  assert.equal(resume1Env.ok, true);
  assert.equal(resume1Env.data.state, 'rendered');
  assert.equal(resume1Env.data.runId, runId1);
  assert.equal(resume1Env.data.artifactId, beforeInfo.artifactId);
  assert.equal(resume1Env.data.manifestPath, beforeInfo.manifestPath);

  const afterResume1 = await listCommittedManifests(proj.exportRoot);
  assert.equal(afterResume1.length, 1);
  assert.equal(afterResume1[0].manifest.artifactId, beforeInfo.artifactId);

  // --- Part 2: Kill worker AFTER manifest commit, BEFORE saving run.json ---
  const proj2 = await createV05Project(t, { defaultProfile: 'ads-default' });
  const afterCommitSignal = join(proj2.root, 'after-commit.json');
  const workerScriptAfter = `
    import { readFile, writeFile } from 'node:fs/promises';
    import { createApp, loadConfig } from ${JSON.stringify(appUrl)};
    const config = await loadConfig(${JSON.stringify(proj2.configPath)}, { cwd: ${JSON.stringify(proj2.root)}, env: process.env });
    const app = createApp(config);
    const plan = JSON.parse(await readFile(${JSON.stringify(v1PlanPath)}, 'utf8'));
    await app.renderPlan(plan, { templatePath: ${JSON.stringify(v1SlideDir)} }, {
      voiceProfile: 'ads-default',
      async onAfterCommit(info) {
        await writeFile(${JSON.stringify(afterCommitSignal)}, JSON.stringify({
          artifactId: info.artifactId,
          manifestPath: info.manifestPath,
        }));
        await new Promise(() => {}); // wait to be SIGKILLed before run.json saves completed state
      },
    });
  `;
  const worker2 = spawn(process.execPath, ['--input-type=module', '-e', workerScriptAfter], {
    cwd: proj2.root,
    env: { ...process.env, ...proj2.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let worker2Err = '';
  worker2.stderr.setEncoding('utf8').on('data', (c) => { worker2Err += c; });
  const worker2Closed = once(worker2, 'close');
  t.after(async () => {
    if (worker2.exitCode === null && worker2.signalCode === null) worker2.kill('SIGKILL');
    await worker2Closed;
  });

  const afterInfo = JSON.parse(await waitForFile(afterCommitSignal));
  worker2.kill('SIGKILL');
  const [, sig2] = await worker2Closed;
  assert.equal(sig2, 'SIGKILL', worker2Err);

  // Manifest IS committed on disk, while run.json has NOT saved completed/artifactId yet.
  const runDirs2 = (await readdir(proj2.runsDir)).filter((name) => !name.startsWith('.'));
  assert.equal(runDirs2.length, 1);
  const runId2 = runDirs2[0];
  const preResumeRun = JSON.parse(await readFile(join(proj2.runsDir, runId2, 'run.json'), 'utf8'));
  assert.notEqual(preResumeRun.video.state, 'completed');
  assert.equal(preResumeRun.artifactId, undefined);
  const manifestBeforeResume = await readFile(afterInfo.manifestPath, 'utf8');
  const manifestStatBefore = await stat(afterInfo.manifestPath);

  // Resume reconciles with the already-committed manifest without overwriting it.
  const resume2 = await runCli([
    'resume', '--config', proj2.configPath, '--json', '--run-id', runId2,
  ], { cwd: proj2.root, env: proj2.env });
  const resume2Env = assertValidV1Envelope(resume2.stdout, resume2.code);
  assert.equal(resume2Env.ok, true);
  assert.equal(resume2Env.data.state, 'rendered');
  assert.equal(resume2Env.data.runId, runId2);
  assert.equal(resume2Env.data.artifactId, afterInfo.artifactId);
  assert.equal(resume2Env.data.manifestPath, afterInfo.manifestPath);

  const manifestAfterResume = await readFile(afterInfo.manifestPath, 'utf8');
  const manifestStatAfter = await stat(afterInfo.manifestPath);
  assert.equal(manifestAfterResume, manifestBeforeResume, 'committed manifest must never be overwritten on reconciliation');
  assert.equal(manifestStatAfter.ino, manifestStatBefore.ino, 'committed manifest inode must remain unchanged');
  assert.equal((await listCommittedManifests(proj2.exportRoot)).length, 1);
});

test('V05-A04: S03 host lock blocks concurrent direct CLI render with lock_busy (exit 3), allows authorized delegated invocation, and rejects forged tokens', async (t) => {
  const proj = await createV05Project(t, { defaultProfile: 'ads-default' });

  // Simulate an external Studio supervisor holding the S03 OS flock + active-lock.json record.
  const externalLock = await tryAcquireOsFlock(proj.lockFile);
  assert.equal(externalLock.acquired, true);
  t.after(() => externalLock.release());

  const bootId = await getHostBootId();
  const validToken = generateDelegationToken();
  const recordFile = join(proj.lockStateDir, 'active-lock.json');

  // Record with an unrelated PID/PGID (simulated other heavy worker).
  writeJsonAtomic(recordFile, {
    schemaVersion: 1,
    state: 'active',
    jobId: 'studio-job-99',
    invocationId: 'inv-studio-99',
    ownerKind: 'browser',
    bootId,
    supervisorPid: 999998,
    flockHolderPid: externalLock.holderPid,
    scopeType: 'pgid',
    pgid: 999999,
    pid: 999999,
    processStartFingerprint: 'fake-fp',
    startedAt: new Date().toISOString(),
    delegationTokenHash: hashDelegationToken(validToken),
  });

  // 1. Direct CLI render (no token) gets lock_busy (exit 3) and does NOT start media!
  const directBusy = await runCli([
    'render', '--config', proj.configPath, '--json',
    '--plan', v1PlanPath,
    '--template-path', v1SlideDir,
    '--voice-profile', 'ads-default',
  ], { cwd: proj.root, env: proj.env });
  const directBusyEnv = assertValidV1Envelope(directBusy.stdout, directBusy.code);
  assert.equal(directBusy.code, 3);
  assert.equal(directBusyEnv.ok, false);
  assert.equal(directBusyEnv.error.code, 'lock_busy');
  assert.equal(directBusyEnv.error.retryable, true);
  assert.equal((await listCommittedManifests(proj.exportRoot)).length, 0);

  // 2. Independent caller presenting a FORGED token gets rejected (exit 3).
  const forgedRes = await runCli([
    'render', '--config', proj.configPath, '--json',
    '--plan', v1PlanPath,
    '--template-path', v1SlideDir,
    '--voice-profile', 'ads-default',
  ], { cwd: proj.root, env: { ...proj.env, [ENV_LOCK_TOKEN]: 'cslk_forged_token_000000000000' } });
  const forgedEnv = assertValidV1Envelope(forgedRes.stdout, forgedRes.code);
  assert.equal(forgedRes.code, 3);
  assert.equal(forgedEnv.ok, false);
  assert.equal(forgedEnv.error.code, 'lock_busy');

  // 3. Independent caller reusing the REAL token from outside the active process scope gets rejected (exit 3).
  const outsideScopeRes = await runCli([
    'render', '--config', proj.configPath, '--json',
    '--plan', v1PlanPath,
    '--template-path', v1SlideDir,
    '--voice-profile', 'ads-default',
  ], { cwd: proj.root, env: { ...proj.env, [ENV_LOCK_TOKEN]: validToken } });
  const outsideScopeEnv = assertValidV1Envelope(outsideScopeRes.stdout, outsideScopeRes.code);
  assert.equal(outsideScopeRes.code, 3);
  assert.equal(outsideScopeEnv.ok, false);
  assert.equal(outsideScopeEnv.error.code, 'lock_busy');

  // 4. Authorized delegated child invocation inside the supervisor's process lineage executes cleanly without self-deadlocking!
  writeJsonAtomic(recordFile, {
    schemaVersion: 1,
    state: 'active',
    jobId: 'studio-job-100',
    invocationId: 'inv-studio-100',
    ownerKind: 'render',
    bootId,
    supervisorPid: process.pid,
    flockHolderPid: externalLock.holderPid,
    scopeType: 'pgid',
    pgid: process.pid,
    pid: process.pid,
    processStartFingerprint: 'test-supervisor',
    startedAt: new Date().toISOString(),
    delegationTokenHash: hashDelegationToken(validToken),
  });

  const delegatedRes = await runCli([
    'render', '--config', proj.configPath, '--json',
    '--plan', v1PlanPath,
    '--template-path', v1SlideDir,
    '--voice-profile', 'ads-default',
  ], { cwd: proj.root, env: { ...proj.env, [ENV_LOCK_TOKEN]: validToken } });
  const delegatedEnv = assertValidV1Envelope(delegatedRes.stdout, delegatedRes.code);
  assert.equal(delegatedRes.code, 0);
  assert.equal(delegatedEnv.ok, true);
  assert.equal(delegatedEnv.data.state, 'rendered');
  assert.match(delegatedEnv.data.artifactId, /^sha256:[0-9a-f]{64}$/);

  // Audit log records busy, delegation_rejected, and delegated events without leaking raw token.
  const auditEntries = queryLockAudit({ stateDir: proj.lockStateDir });
  assert.ok(auditEntries.some((e) => e.event === 'lock.busy'));
  assert.ok(auditEntries.some((e) => e.event === 'lock.delegation_rejected'));
  assert.ok(auditEntries.some((e) => e.event === 'lock.delegated'));
  const rawAudit = await readFile(join(proj.lockStateDir, 'lock-audit.jsonl'), 'utf8');
  assert.doesNotMatch(rawAudit, new RegExp(validToken));

  // 5. Release external lock -> forged token when unlocked gets lock_delegation_invalid (exit 3), and direct CLI succeeds!
  await externalLock.release();
  await rm(recordFile, { force: true });

  const unlockedForged = await runCli([
    'render', '--config', proj.configPath, '--json',
    '--plan', v1PlanPath,
    '--template-path', v1SlideDir,
    '--voice-profile', 'ads-default',
  ], { cwd: proj.root, env: { ...proj.env, [ENV_LOCK_TOKEN]: 'cslk_stale_token' } });
  const unlockedForgedEnv = assertValidV1Envelope(unlockedForged.stdout, unlockedForged.code);
  assert.equal(unlockedForged.code, 3);
  assert.equal(unlockedForgedEnv.ok, false);
  assert.equal(unlockedForgedEnv.error.code, 'lock_delegation_invalid');
});

test('V05-A05: same MP4 with 1 updated business metadata field produces a new artifactId while old manifest and sidecar remain intact', async (t) => {
  const gw = await createMockGateway(t);
  const proj = await createV05Project(t, { baseUrl: gw.baseUrl, defaultProfile: 'ads-default' });

  // First run + render.
  const firstRes = await runCli([
    'run', '--config', proj.configPath, '--json',
    '--request-id', 'req-v05-a05-v1',
    '--template-path', v1SlideDir,
    '--text', 'Nội dung cho ca nghiệm thu V05-A05.',
    '--voice-profile', 'ads-default',
  ], { cwd: proj.root, env: proj.env });
  const firstEnv = assertValidV1Envelope(firstRes.stdout, firstRes.code);
  assert.equal(firstEnv.ok, true);
  assert.equal(firstEnv.data.state, 'rendered');

  const runId = firstEnv.data.runId;
  const oldArtifactId = firstEnv.data.artifactId;
  const oldManifestPath = firstEnv.data.manifestPath;
  const oldVerified = await validatePublishedArtifact({
    manifestPath: oldManifestPath,
    exportRoot: proj.exportRoot,
    expectedArtifactId: oldArtifactId,
  });
  const oldManifestBytes = await readFile(oldManifestPath);
  const oldSidecarBytes = await readFile(oldVerified.publishMetaPath);

  // Update exactly ONE business metadata field (title) for a new export while keeping the exact same MP4.
  const updatedMetaPath = join(proj.root, 'updated-publish-meta.json');
  await writeFile(updatedMetaPath, JSON.stringify({
    title: `${v1Plan.metadata.title} (Bản cập nhật tiêu đề)`,
  }, null, 2));

  const secondRes = await runCli([
    'render', '--config', proj.configPath, '--json',
    '--request-id', 'req-v05-a05-v2',
    '--run-id', runId,
    '--voice-profile', 'ads-default',
    '--publish-meta', updatedMetaPath,
  ], { cwd: proj.root, env: proj.env });
  const secondEnv = assertValidV1Envelope(secondRes.stdout, secondRes.code);
  assert.equal(secondEnv.ok, true);
  assert.equal(secondEnv.data.state, 'rendered');

  const newArtifactId = secondEnv.data.artifactId;
  const newManifestPath = secondEnv.data.manifestPath;
  assert.notEqual(newArtifactId, oldArtifactId, 'changing 1 business metadata field MUST produce a new artifactId');
  assert.notEqual(newManifestPath, oldManifestPath, 'new artifact MUST NOT overwrite old manifest path');

  const newVerified = await validatePublishedArtifact({
    manifestPath: newManifestPath,
    exportRoot: proj.exportRoot,
    expectedArtifactId: newArtifactId,
  });
  // Exact same MP4 bytes & SHA-256!
  assert.equal(newVerified.manifest.video.sha256, oldVerified.manifest.video.sha256);
  // Different sidecar SHA-256 and updated title!
  assert.notEqual(newVerified.manifest.publishMeta.sha256, oldVerified.manifest.publishMeta.sha256);
  assert.equal(newVerified.publishMeta.title, `${v1Plan.metadata.title} (Bản cập nhật tiêu đề)`);
  assert.equal(newVerified.publishMeta.description, oldVerified.publishMeta.description);
  assert.deepEqual(newVerified.publishMeta.hashtags, oldVerified.publishMeta.hashtags);

  // Old manifest and old sidecar remain completely intact with their original hashes and bytes!
  const recheckedOld = await validatePublishedArtifact({
    manifestPath: oldManifestPath,
    exportRoot: proj.exportRoot,
    expectedArtifactId: oldArtifactId,
  });
  assert.equal(recheckedOld.manifest.video.sha256, oldVerified.manifest.video.sha256);
  assert.equal(recheckedOld.manifest.publishMeta.sha256, oldVerified.manifest.publishMeta.sha256);
  assert.deepEqual(await readFile(oldManifestPath), oldManifestBytes);
  assert.deepEqual(await readFile(oldVerified.publishMetaPath), oldSidecarBytes);

  // Both committed manifests coexist cleanly under exportRoot.
  const allCommitted = await listCommittedManifests(proj.exportRoot);
  assert.equal(allCommitted.length, 2);
  assert.deepEqual(
    allCommitted.map((item) => item.manifest.artifactId).sort(),
    [oldArtifactId, newArtifactId].sort(),
  );
});

test('V43-A V43-E V43-F: run with --guidance writes the digest and the IDs into publish-meta', async (t) => {
  const prompts = [];
  const gw = await createMockGateway(t, (body) => { prompts.push(body.prompt); return JSON.stringify(v1Plan); });
  const proj = await createV05Project(t, { baseUrl: gw.baseUrl, defaultProfile: 'ads-default' });
  const items = [
    { guidanceId: 'eg_open', stage: 'script', text: 'Câu đầu nêu thẳng kết quả.' },
    { guidanceId: 'eg_topic', stage: 'topic_selection', text: 'Ưu tiên chủ đề có số đo.' },
    { guidanceId: 'eg_close', stage: 'script', text: 'Câu kết là một câu hỏi.' },
  ];
  const file = join(proj.root, 'guidance.json');
  await writeFile(file, JSON.stringify({ schemaVersion: 1, revision: 3, items }));
  const digest = sha256Buffer(await readFile(file));
  const send = () => runCli([
    'run', '--config', proj.configPath, '--json', '--request-id', 'req-v43-f',
    '--template-path', v1SlideDir, '--text', 'Nội dung nghiệm thu chỉ dẫn biên tập.',
    '--voice-profile', 'ads-default', '--guidance', file,
  ], { cwd: proj.root, env: proj.env });

  const res = await send();
  const { data } = assertValidV1Envelope(res.stdout, res.code);
  assert.equal(data.state, 'rendered', res.stdout);
  assert.ok(prompts[0].includes(items[0].text) && prompts[0].includes(items[2].text), 'V43-A script items');
  assert.ok(!prompts[0].includes(items[1].text), 'V43-A topic_selection item');
  assert.deepEqual([data.guidanceDigest, data.guidanceIds], [digest, ['eg_open', 'eg_close']]);
  const { publishMeta } = await validatePublishedArtifact({ manifestPath: data.manifestPath, exportRoot: proj.exportRoot });
  assert.deepEqual([publishMeta.guidanceDigest, publishMeta.guidanceIds], [digest, ['eg_open', 'eg_close']], 'V43-F');

  await writeFile(file, JSON.stringify({ schemaVersion: 1, revision: 4, items: items.slice(0, 1) }));
  const other = await send();
  assert.deepEqual([other.code, assertValidV1Envelope(other.stdout, other.code).error.code], [3, 'request_conflict'], 'V43-E');
  assert.equal(prompts.length, 1);
});

test('V42-B: a publish-meta written before durationSeconds and narration still passes the schema', () => {
  const old = { schemaVersion: 1, title: 'Bản tin', description: 'Mô tả', hashtags: ['#AI'] };
  validate('publish-meta/v1', old);
  validate('publish-meta/v1', { ...old, durationSeconds: 61.5, narration: ['Cảnh một.'] });
  for (const bad of [{ durationSeconds: 0 }, { durationSeconds: '61' }, { narration: [''] }, { narration: 'Cảnh một.' }]) {
    assert.throws(() => validate('publish-meta/v1', { ...old, ...bad }), JSON.stringify(bad));
  }
});

test('V05 extra: S03 stale boot / recycled PID recovery never signals unrelated PIDs and artifactId formula rejects malformed hashes', async (t) => {
  const { acquireMediaHostLock } = await import('../src/services/host-lock.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'contentkit-v05-lock-extra-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const lockFile = join(dir, 'heavy-work.lock');
  const stateDir = join(dir, 'state');
  const recordFile = join(stateDir, 'active-lock.json');

  // 1. Stale record from a previous boot must close cleanly WITHOUT signaling any process group.
  let signaled = false;
  const inspector = {
    async listGroupMembers() { return [{ pid: 42424, pgid: 42424, ppid: 1, startFingerprint: 'other-fp' }]; },
    async getProcessInfo() { return { pid: process.pid, pgid: process.pid, ppid: 1, startFingerprint: 'self-fp' }; },
    signalGroup() { signaled = true; return true; },
  };
  writeJsonAtomic(recordFile, {
    schemaVersion: 1,
    state: 'active',
    jobId: 'old-boot-job',
    invocationId: 'inv-old-boot',
    ownerKind: 'render',
    bootId: 'previous-boot-uuid-0000',
    supervisorPid: 42424,
    flockHolderPid: 42425,
    scopeType: 'pgid',
    pgid: 42424,
    pid: 42424,
    processStartFingerprint: 'old-fp',
    startedAt: '2026-12-01T00:00:00.000Z',
    delegationTokenHash: hashDelegationToken('old-token'),
  });

  const lease1 = await acquireMediaHostLock({
    jobId: 'new-boot-job',
    lockFile,
    stateDir,
    processInspector: inspector,
    bootIdProvider: async () => 'current-boot-uuid-1111',
  });
  assert.equal(signaled, false, 'stale boot record must never signal any PID/PGID');
  await lease1.release('completed');

  // 2. Recycled PID (same boot, mismatched startFingerprint) must close cleanly WITHOUT signaling.
  writeJsonAtomic(recordFile, {
    schemaVersion: 1,
    state: 'active',
    jobId: 'recycled-job',
    invocationId: 'inv-recycled',
    ownerKind: 'render',
    bootId: 'current-boot-uuid-1111',
    supervisorPid: 42424,
    flockHolderPid: 42425,
    scopeType: 'pgid',
    pgid: 42424,
    pid: 42424,
    processStartFingerprint: 'original-start-fp',
    startedAt: '2026-12-13T00:00:00.000Z',
    delegationTokenHash: hashDelegationToken('old-token-2'),
  });

  const lease2 = await acquireMediaHostLock({
    jobId: 'after-recycled-job',
    lockFile,
    stateDir,
    processInspector: inspector,
    bootIdProvider: async () => 'current-boot-uuid-1111',
  });
  assert.equal(signaled, false, 'recycled PID must never signal innocent process');
  await lease2.release('completed');

  const audit = queryLockAudit({ stateDir });
  assert.ok(audit.some((e) => e.event === 'lock.stale_boot_closed' && e.reason === 'prior_boot_id'));
  assert.ok(audit.some((e) => e.event === 'lock.stale_record_closed' && e.reason === 'pid_recycled'));

  // 3. computeArtifactId enforces strict 64-char lowercase hex inputs (no sha256: prefix) and changes when 1 byte changes.
  const h1 = sha256Buffer(Buffer.from('video-bytes-v1'));
  const h2 = sha256Buffer(Buffer.from('video-bytes-v2'));
  const m1 = sha256Buffer(Buffer.from('{"schemaVersion":1}'));
  assert.notEqual(computeArtifactId(h1, m1), computeArtifactId(h2, m1));
  assert.throws(() => computeArtifactId(`sha256:${h1}`, m1), /64-char lowercase hex/);
  assert.throws(() => computeArtifactId(h1, m1.toUpperCase()), /64-char lowercase hex/);
});


test('V17-A04 prepares a fresh voice, reuses it for caption changes and renders only on request', async (t) => {
  const gateway = await createMockGateway(t);
  const project = await createV05Project(t, { baseUrl: gateway.baseUrl, useSharedCache: false });
  const invoke = async (...args) => {
    const result = await runCli([...args, '--config', project.configPath, '--json'], {
      cwd: project.root, env: project.env,
    });
    const message = assertValidV1Envelope(result.stdout, result.code);
    assert.equal(message.ok, true, JSON.stringify(message));
    return message.data;
  };
  const draft = await invoke('generate', '--template-path', v1SlideDir, '--text', 'Nội dung kiểm tra giọng.');
  const prepare = (...args) => invoke('prepare-voice', '--run-id', draft.runId, ...args);
  const first = await prepare('--request-id', 'v17-voice-initial');
  assert.equal(first.state, 'voice_prepared');
  assert.match(first.voice.sha256, /^[a-f\d]{64}$/);
  const fresh = await prepare('--request-id', 'v17-voice-fresh', '--voice-revision', 'v17-fresh');
  assert.notEqual(fresh.voice.key, first.voice.key);
  assert.equal((await prepare('--request-id', 'v17-voice-fresh', '--voice-revision', 'v17-fresh')).voice.key, fresh.voice.key);
  const preview = await invoke('preview-voice', '--run-id', draft.runId, '--voice-key', fresh.voice.key);
  assert.equal(preview.voice.sha256, fresh.voice.sha256);
  assert.equal(sha256Buffer(await readFile(preview.voice.path)), fresh.voice.sha256);

  const status = await invoke('status', '--run-id', draft.runId);
  assert.equal(status.state, 'completed');
  assert.equal(status.artifactId, undefined);
  const rendered = await invoke('render', '--run-id', draft.runId, '--request-id', 'v17-render',
    '--voice-revision', 'v17-fresh', '--video-settings', '{"captions":"disabled"}');
  assert.equal(rendered.state, 'rendered');
  assert.equal(rendered.video.checkpoints.voice.key, fresh.voice.key);
  assert.equal(rendered.video.checkpoints.voice.hashes['audio.wav'], fresh.voice.sha256);
  assert.notEqual(rendered.video.checkpoints.captions.key, fresh.captions.key);
  const inspected = await invoke('inspect-content', '--run-id', draft.runId);
  assert.equal(inspected.capabilities.purgeContent, false);
  assert.deepEqual(inspected.voice, { key: fresh.voice.key, sha256: fresh.voice.sha256 });
});
