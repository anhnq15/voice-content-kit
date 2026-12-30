import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import {
  acquireMediaHostLock,
  ENV_LOCK_FILE,
  ENV_LOCK_STATE_DIR,
  listCommittedManifests,
  mapLegacyFramePlan,
  resolveTemplate,
  validatePublishedArtifact,
} from '../src/app/index.mjs';
import { promptSchema, validate } from '../src/contracts/index.mjs';
import { planDisablesCaptions } from '../src/services/media/captions.mjs';
import { appendFrameOutro, buildFrameAudioPlan, mixFrameAudio, probeFrameAudio, probeOutroVideo } from '../src/services/media/frame-audio.mjs';
import { probeVideo } from '../src/services/media/render.mjs';
import { findBrowser } from '../src/services/media/settings.mjs';
import { audioSamples } from '../src/services/media/voice.mjs';
import { frameTransitionAt, frameWindows, normalizeTransition } from '../runtime/frame-timeline.mjs';

const exec = promisify(execFile);
const fixtureRoot = fileURLToPath(new URL('../fixtures/v1/frame', import.meta.url));
const cli = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const baseline = JSON.parse(await readFile(join(fixtureRoot, 'baseline.json'), 'utf8'));

// Synthetic offline VieNeu fixture matching M4 timing (~3.0s body for 2 scenes at 30fps:
// 0.5s intro + 0.9s scene1 + 0.2s gap + 0.9s scene2 + 0.5s tail = 3.0s = 90 frames).
const fixtureSpeech = `#!/usr/bin/env node
const { readFileSync, appendFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) {
  console.log('vieneu-frame-fixture');
} else {
  const jobs = readFileSync(value('--test_list'), 'utf8').trim().split('\\n').map(JSON.parse);
  if (process.env.FRAME_VOICE_LOG) appendFileSync(process.env.FRAME_VOICE_LOG, 'synthesized\\n');
  for (const [index, { id }] of jobs.entries()) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
      'sine=frequency=' + (480 + 180 * index) + ':sample_rate=24000',
      '-t', process.env.FRAME_VOICE_SECONDS ?? '0.9', join(value('--res_dir'), id + '.wav')]);
  }
}
`;

const shQuote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const jsonFile = async (file) => JSON.parse(await readFile(file, 'utf8'));

async function synthMediaAssets(basePackDir) {
  const assetsDir = join(basePackDir, 'assets');
  // Outro MP4: 1.0s green 720x1280 @ 30fps with 330Hz tone (matching M4 check-m4-frame-baseline.mjs)
  await exec('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=green:s=720x1280:d=1:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000',
    join(assetsDir, 'end-video.mp4'),
  ]);
  // BGM WAV: 2.0s continuous 220Hz sine (looped by renderer)
  await exec('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=2',
    '-c:a', 'pcm_s16le',
    join(assetsDir, 'bgm-track.wav'),
  ]);
  // SFX WAVs: short 150ms high-frequency bursts so they are distinct from narration/BGM
  await exec('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=1800:sample_rate=48000:duration=0.15',
    '-c:a', 'pcm_s16le',
    join(assetsDir, 'transition-soft.wav'),
  ]);
  await exec('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=2400:sample_rate=48000:duration=0.15',
    '-c:a', 'pcm_s16le',
    join(assetsDir, 'impact-soft.wav'),
  ]);
}

async function createProject(t, { browser, capabilities, configName = 'contentkit.yaml', extraEnv = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v11-frame-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const packsDir = join(root, 'packs');
  await mkdir(packsDir, { recursive: true });
  await cp(join(fixtureRoot, 'frame-base'), join(packsDir, 'frame-base'), { recursive: true });
  await cp(join(fixtureRoot, 'frame-ordinary'), join(packsDir, 'frame-ordinary'), { recursive: true });
  await cp(join(fixtureRoot, 'frame-ads-chibi'), join(packsDir, 'frame-ads-chibi'), { recursive: true });
  await synthMediaAssets(join(packsDir, 'frame-base'));

  const pythonBin = join(root, 'voice.cjs');
  await writeFile(pythonBin, fixtureSpeech, { mode: 0o700 });
  const audit = join(root, 'synthesis.log');
  const env = {
    ...process.env,
    FRAME_VOICE_LOG: audit,
    [ENV_LOCK_FILE]: join(root, 'host.lock'),
    [ENV_LOCK_STATE_DIR]: join(root, 'lock-state'),
    ...extraEnv,
  };
  await writeFile(join(root, configName), stringify({
    schemaVersion: 1,
    paths: { templateDirs: [packsDir] },
    ...(browser && { tools: { browserBin: browser } }),
    ...(capabilities && { capabilities }),
    captions: { mode: 'segment', language: 'vi' },
    tts: {
      defaultProfileByLanguage: { vi: 'fixture' },
      profiles: {
        fixture: {
          engine: 'vieneu',
          language: 'vi',
          pythonBin,
          model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
          voice: { kind: 'model-default' },
        },
      },
    },
  }));

  function start(args, overrideEnv = {}) {
    const child = spawn(process.execPath, [cli, ...args, '--json'], {
      cwd: root,
      env: { ...env, ...overrideEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const result = once(child, 'close').then(([code]) => {
      assert.ok(stdout.trim(), stderr);
      const output = validate('command-result/v1', JSON.parse(stdout));
      return { code, output, stderr };
    });
    return { child, result };
  }

  return {
    root,
    packsDir,
    basePack: join(packsDir, 'frame-base'),
    ordinaryPack: join(packsDir, 'frame-ordinary'),
    chibiPack: join(packsDir, 'frame-ads-chibi'),
    exports: join(root, 'exports'),
    runs: join(root, 'data/runs'),
    cache: join(root, 'data/cache'),
    audit,
    env,
    start,
  };
}

async function succeeded(resultPromise) {
  const { code, output, stderr } = await resultPromise;
  assert.equal(code, 0, JSON.stringify(output) + '\n' + stderr);
  assert.equal(output.ok, true);
  return output.data;
}

async function captureFrame(videoPath, frameIndex, { width = 720, height = 1280 } = {}) {
  const { stdout } = await exec('ffmpeg', [
    '-nostdin', '-v', 'error',
    '-i', videoPath,
    '-vf', `select=eq(n\\,${frameIndex})`,
    '-frames:v', '1',
    '-pix_fmt', 'rgb24',
    '-f', 'rawvideo',
    '-c:v', 'rawvideo',
    '-threads', '1',
    '-',
  ], { encoding: 'buffer', maxBuffer: width * height * 3 + 16384 });
  assert.equal(stdout.length, width * height * 3);
  return stdout;
}

function rgbAt(frameBuffer, x, y, width = 720) {
  const start = (y * width + x) * 3;
  return [frameBuffer[start], frameBuffer[start + 1], frameBuffer[start + 2]];
}

function assertCloseRgb(observed, expected, tolerance = baseline.channelTolerance) {
  assert.ok(
    observed.every((channel, index) => Math.abs(channel - expected[index]) <= tolerance),
    `expected RGB ${JSON.stringify(expected)} ±${tolerance}, got ${JSON.stringify(observed)}`,
  );
}

async function extractPcmFloat32(mediaPath, sampleRate = 48000) {
  const { stdout } = await exec('ffmpeg', [
    '-nostdin', '-v', 'error',
    '-i', mediaPath,
    '-ac', '1',
    '-ar', String(sampleRate),
    '-f', 'f32le',
    '-',
  ], { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 });
  return new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 4));
}

function windowRmsAndPeak(samples, sampleRate, startSec, endSec) {
  const start = Math.max(0, Math.floor(startSec * sampleRate));
  const end = Math.min(samples.length, Math.floor(endSec * sampleRate));
  assert.ok(end > start, `Empty audio window [${startSec}, ${endSec}]`);
  let sumSq = 0;
  let peak = 0;
  for (let i = start; i < end; i += 1) {
    const v = Math.abs(samples[i]);
    if (v > peak) peak = v;
    sumSq += v * v;
  }
  return { rms: Math.sqrt(sumSq / (end - start)), peak };
}

async function waitForMarker(markerPath, resultPromise) {
  const finished = new AbortController();
  const exited = resultPromise.then(({ output, stderr }) => {
    throw new Error(`Render exited before marker: ${JSON.stringify(output)}\n${stderr}`);
  }).finally(() => finished.abort());
  try {
    return await Promise.race([exited, (async () => {
      for (let i = 0; i < 800; i += 1) {
        try {
          const content = (await readFile(markerPath, 'utf8')).trim();
          if (content) return content;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        await delay(50, undefined, { signal: finished.signal });
      }
      throw new Error('Timed out waiting for Chromium capture marker');
    })()]);
  } finally {
    finished.abort();
  }
}

test('V11 preflight validates asset resolution order, missing/circular deps, external resources, readability and rollback', async (t) => {
  const p = await createProject(t, { browser: join(tmpdir(), 'missing-frame-browser') });

  // 1. Prompt schema is self-contained with no unresolved $ref URNs.
  const schema = promptSchema('frame-plan/v1');
  assert.ok(schema.properties.metadata);
  assert.ok(schema.properties.narration);
  assert.ok(schema.definitions.id);
  assert.ok(schema.definitions.transition);

  // 2. Own pack assets override dependency pack assets; inherited assets come from dependency pack.
  const ordinary = await resolveTemplate(p.ordinaryPack);
  assert.deepEqual(ordinary.dependencies, ['frame-base']);
  assert.equal(ordinary.assetOwners.override, 'frame-ordinary');
  assert.equal(ordinary.assetOwners.shared, 'frame-base');
  assert.equal(ordinary.assetOwners.first, 'frame-base');
  assert.equal(ordinary.assetOwners['end-video'], 'frame-base');
  // Inlined first.html must contain own pack's override (#163453), NOT base pack's #101010.
  const firstHtml = ordinary.framePack.pages.get('first');
  assert.match(firstHtml, /#163453/);
  assert.doesNotMatch(firstHtml, /#101010/);
  assert.match(firstHtml, /Content-Security-Policy/);
  await assert.rejects(resolveTemplate(p.ordinaryPack, { snapshotOnly: true }), /Missing Frame dependency pack: frame-base/);
  assert.equal(normalizeTransition({ kind: 'fade' }).durationMs, 180);

  const plan = await jsonFile(join(p.ordinaryPack, 'plan.json'));
  plan.captions = false;
  assert.equal(planDisablesCaptions(plan, ordinary), true);
  plan.scenes[1].captions = true;
  assert.equal(planDisablesCaptions(plan, ordinary), false);

  const invalidAudio = join(p.root, 'invalid.wav');
  await writeFile(invalidAudio, 'This fixture is not audio');
  await assert.rejects(probeFrameAudio(invalidAudio, { ffprobeBin: 'ffprobe' }, { env: p.env }), /Probe Frame audio asset failed/);

  // 3. Legacy Frame plan mapping adapter works cleanly against resolved Frame pack.
  const mapped = mapLegacyFramePlan({
    title: 'Legacy frame',
    frames: [
      { id: 'first', narration: 'Lời đọc cảnh một', transition: 'cut' },
      { id: 'second', narration: 'Lời đọc cảnh hai', transition: 'fade' },
    ],
  }, ordinary);
  assert.equal(mapped.scenes.length, 2);
  assert.equal(mapped.scenes[1].transition.kind, 'fade');

  // 4. Missing dependency pack fails preflight BEFORE browser launch.
  const missingDepDir = join(p.packsDir, 'missing-dep-pack');
  await cp(p.ordinaryPack, missingDepDir, { recursive: true });
  const missingYaml = (await readFile(join(missingDepDir, 'template.yaml'), 'utf8'))
    .replace('id: frame-ordinary', 'id: missing-dep-pack')
    .replace('assetTemplate: frame-base', 'assetTemplate: nonexistent-pack');
  await writeFile(join(missingDepDir, 'template.yaml'), missingYaml);
  await assert.rejects(resolveTemplate(missingDepDir), /Missing Frame dependency pack: nonexistent-pack/);
  const missingRes = await p.start(['render', '--plan', join(missingDepDir, 'plan.json'), '--template-path', missingDepDir]).result;
  assert.notEqual(missingRes.code, 0);
  assert.match(missingRes.output.error.message, /Missing Frame dependency pack/);
  assert.deepEqual(await listCommittedManifests(p.exports), []);

  // 5. Circular pack dependency (A -> B -> A and self-cycle) fails preflight BEFORE browser launch.
  const cycleA = join(p.packsDir, 'cycle-a');
  const cycleB = join(p.packsDir, 'cycle-b');
  await cp(p.ordinaryPack, cycleA, { recursive: true });
  await cp(p.ordinaryPack, cycleB, { recursive: true });
  await writeFile(join(cycleA, 'template.yaml'), stringify({
    schemaVersion: 1, id: 'cycle-a', version: '1.0.0', inputs: ['text'], languages: ['vi'],
    outputs: ['script', 'metadata', 'video'], prompt: 'prompt.md', outputSchema: 'frame-plan/v1',
    assetTemplate: 'cycle-b',
    renderer: { kind: 'remotion', composition: 'frame', width: 720, height: 1280, fps: 30 },
  }));
  await writeFile(join(cycleB, 'template.yaml'), stringify({
    schemaVersion: 1, id: 'cycle-b', version: '1.0.0', inputs: ['text'], languages: ['vi'],
    outputs: ['script', 'metadata', 'video'], prompt: 'prompt.md', outputSchema: 'frame-plan/v1',
    assetTemplate: 'cycle-a',
    renderer: { kind: 'remotion', composition: 'frame', width: 720, height: 1280, fps: 30 },
  }));
  await assert.rejects(resolveTemplate(cycleA), /Circular Frame pack dependency: cycle-a -> cycle-b -> cycle-a/);

  // 6. External / non-snapshot resource fails preflight BEFORE browser launch.
  const extPack = join(p.packsDir, 'ext-resource-pack');
  await cp(p.ordinaryPack, extPack, { recursive: true });
  await writeFile(join(extPack, 'template.yaml'), (await readFile(join(extPack, 'template.yaml'), 'utf8'))
    .replace('id: frame-ordinary', 'id: ext-resource-pack'));
  await writeFile(join(extPack, 'assets', 'override.css'),
    'body { background: #163453 url("https://example.invalid/remote.png"); color: #ffffff; }\n');
  await assert.rejects(resolveTemplate(extPack), /external or non-snapshot asset is not allowed/);

  // 7. Palette/readability violation fails preflight BEFORE browser launch.
  await writeFile(join(extPack, 'assets', 'override.css'),
    'body { background: #ff00ff; color: #ffffff; }\n');
  await assert.rejects(resolveTemplate(extPack), /readability palette violation/);

  // 8. Rollback capability toggle: disabling 'frame' rejects new Frame runs cleanly without touching Slide/Tour.
  const pRollback = await createProject(t, { capabilities: { disabledRenderers: ['frame'] } });
  const rollbackRes = await pRollback.start([
    'render', '--plan', join(pRollback.ordinaryPack, 'plan.json'), '--template', 'frame-ordinary',
  ]).result;
  assert.equal(rollbackRes.code, 3);
  assert.equal(rollbackRes.output.error.code, 'capability_unavailable');
  assert.deepEqual(await listCommittedManifests(pRollback.exports), []);
});

test('V11 resolves relative HTML assets against each pack’s declared asset root', async (t) => {
  const p = await createProject(t);
  const overrideDir = join(p.packsDir, 'frame-root-override');
  await cp(p.ordinaryPack, overrideDir, { recursive: true });
  await rename(join(overrideDir, 'assets'), join(overrideDir, 'art'));
  const manifestFile = join(overrideDir, 'template.yaml');
  const manifest = await readFile(manifestFile, 'utf8');
  await writeFile(manifestFile, manifest.replace('id: frame-ordinary', 'id: frame-root-override')
    .replace('assetsDir: assets', 'assetsDir: art'));

  const template = await resolveTemplate(overrideDir);
  assert.equal(template.assets.override, 'art/override.css');
  assert.equal(template.assetOwners.override, 'frame-root-override');
  assert.ok(template.hashes['art/override.css']);
  assert.ok(template.hashes['.deps/frame-base/assets/override.css']);
  assert.match(template.framePack.pages.get('first'), /#163453/);
  assert.doesNotMatch(template.framePack.pages.get('first'), /#101010/);
});

test('V11 appends a different-fps AAC outro without inserting a video frame', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'contentkit-v11-outro-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const tools = { ffmpegBin: 'ffmpeg', ffprobeBin: 'ffprobe' };
  const { env } = process;
  const width = 160;
  const height = 160;
  const sampleRate = 48000;
  const bodyFrames = 41;
  const outroPath = join(work, 'outro.mp4');
  await exec(tools.ffmpegBin, [
    '-nostdin', '-v', 'error',
    '-f', 'lavfi', '-i', `color=green:s=${width}x${height}:r=25:d=0.56`,
    '-f', 'lavfi', '-i', `sine=frequency=330:sample_rate=${sampleRate}:d=0.56`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', outroPath,
  ]);

  for (const fps of [30, 59, 60]) {
    const bodyPath = join(work, `body-${fps}.mp4`);
    const outPath = join(work, `joined-${fps}.mp4`);
    const totalSamples = Math.round(bodyFrames * sampleRate / fps);
    const duration = (bodyFrames / fps).toFixed(6);
    const renderer = { width, height, fps };
    const timing = { totalFrames: bodyFrames, sampleRate, totalSamples };
    await exec(tools.ffmpegBin, [
      '-nostdin', '-v', 'error',
      '-f', 'lavfi', '-i', `color=blue:s=${width}x${height}:r=${fps}:d=${duration}`,
      '-f', 'lavfi', '-i', `sine=frequency=500:sample_rate=${sampleRate}:d=${duration}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', bodyPath,
    ]);
    await probeVideo(bodyPath, renderer, timing, tools, { env });
    const outroInfo = await probeOutroVideo(outroPath, renderer, tools, { env });
    assert.equal(outroInfo.outroFrames, Math.round(14 * fps / 25));

    await appendFrameOutro({
      bodyPath, outroPath, outroInfo, renderer, timing, outPath, tools, work, env,
    });
    const expectedFrames = bodyFrames + outroInfo.outroFrames;
    await probeVideo(outPath, renderer, { ...timing, totalFrames: expectedFrames }, tools, { env });
    const { stdout: audioProbe } = await exec(tools.ffprobeBin, [
      '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=time_base,duration_ts', '-of', 'json', outPath,
    ]);
    assert.deepEqual(JSON.parse(audioProbe).streams, [{
      time_base: `1/${sampleRate}`,
      duration_ts: Math.round(expectedFrames * sampleRate / fps),
    }]);
    const lastBody = await captureFrame(outPath, bodyFrames - 1, renderer);
    const firstOutro = await captureFrame(outPath, bodyFrames, renderer);
    assertCloseRgb(rgbAt(lastBody, 10, 10, width), [0, 0, 255]);
    assertCloseRgb(rgbAt(firstOutro, 10, 10, width), [0, 128, 0]);
  }
});

test('V11-A01: offline render of normal Frame fixture with dependency pack, transitions, M4 colors and outro', { timeout: 120_000 }, async (t) => {
  const p = await createProject(t);
  const run = await succeeded(p.start([
    'render', '--plan', join(p.ordinaryPack, 'plan.json'), '--template-path', p.ordinaryPack,
  ]).result);
  const state = await jsonFile(join(p.runs, run.runId, 'run.json'));
  const verified = await validatePublishedArtifact({
    exportRoot: p.exports,
    manifestPath: state.video.manifestPath,
    expectedRunId: run.runId,
  });

  const m4 = baseline.m4Reference.ordinary;
  assert.equal(verified.manifest.templateId, 'frame-ordinary');
  assert.equal(verified.manifest.media.width, m4.width);
  assert.equal(verified.manifest.media.height, m4.height);
  assert.equal(verified.manifest.media.fps, m4.fps);
  assert.equal(verified.manifest.media.videoCodec, 'h264');
  assert.equal(verified.manifest.media.audioCodec, 'aac');
  assert.equal(verified.manifest.media.hasAudio, true);
  assert.equal(state.video.media.outroApplied, true);
  assert.equal(state.video.media.outroFrames, 30);
  assert.equal(state.video.media.outroAssetId, 'end-video');

  // Verify ffprobe streams directly on committed MP4.
  const { stdout: probeRaw } = await exec('ffprobe', [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', verified.videoPath,
  ]);
  const probed = JSON.parse(probeRaw);
  const vStream = probed.streams.find((s) => s.codec_type === 'video');
  const aStream = probed.streams.find((s) => s.codec_type === 'audio');
  assert.equal(probed.streams.length, 2);
  assert.equal(vStream.codec_name, 'h264');
  assert.equal(aStream.codec_name, 'aac');
  assert.equal(vStream.width, 720);
  assert.equal(vStream.height, 1280);
  assert.equal(Number(aStream.sample_rate), 48000);
  assert.ok(Math.abs(Number(vStream.duration) - m4.videoSeconds) <= baseline.audioSyncToleranceSeconds);
  assert.ok(Math.abs(Number(aStream.duration) - m4.audioSeconds) <= baseline.audioSyncToleranceSeconds);
  assert.ok(Math.abs(Number(aStream.duration) - Number(vStream.duration)) <= baseline.audioSyncToleranceSeconds);

  // Verify M4 color checkpoints + transition + outro at exact expected timestamps.
  const timing = await jsonFile(join(state.video.checkpoints.voice.dir, 'timing.json'));
  const plan = await jsonFile(join(p.ordinaryPack, 'plan.json'));
  const windows = frameWindows(plan.scenes, timing);
  const boundaryFrame = windows[1].startFrame;

  // Frame 1 steady state (0.3s -> frame 9): own pack's override.css #163453 -> M4 RGB [23, 52, 83]
  const img1 = await captureFrame(verified.videoPath, 9);
  assertCloseRgb(rgbAt(img1, 10, 10), m4.colors.first);

  // Transition start at scene 2 boundary: fade transition covers with #08090d (dark)
  const trState = frameTransitionAt(0, windows[1].transition, m4.fps);
  assert.equal(trState.active, true);
  assert.equal(trState.opacity, 1);
  const imgTrans = await captureFrame(verified.videoPath, boundaryFrame);
  assertCloseRgb(rgbAt(imgTrans, 10, 10), [8, 9, 13], 12);

  // Frame 2 steady state (after 180ms transition = 6 frames -> boundary + 10): #a31f34 -> M4 RGB [161, 33, 51]
  const img2 = await captureFrame(verified.videoPath, boundaryFrame + 10);
  assertCloseRgb(rgbAt(img2, 10, 10), m4.colors.second);

  // Outro timestamp (bodyFrames + 10 = ~3.33s): green outro [0, 128, 0]
  const imgOutro = await captureFrame(verified.videoPath, timing.totalFrames + 10);
  assertCloseRgb(rgbAt(imgOutro, 10, 10), m4.colors.outro, 16);
});

test('Frame story renders at authored speed and resume restores the render from its snapshot', { timeout: 120_000 }, async (t) => {
  const p = await createProject(t);
  const pack = join(p.packsDir, 'frame-story-mascot');
  const configPath = join(p.root, 'contentkit.yaml');
  const custom = join(p.root, 'mascot');
  const common = new URL('../templates/', import.meta.url);
  await cp(new URL('../templates/frame-story-mascot/', import.meta.url), pack, { recursive: true });
  await cp(new URL('chibi/compare-ab/', common), custom, { recursive: true });
  const [builtIn] = await jsonFile(new URL('chibi-profiles.json', common));
  const customProfile = {
    id: 'chibi-fixture',
    name: 'Chibi Thử / Cảnh Mèo',
    poses: { neutral: 'mascot/views/front.webp' },
    motion: {
      rig: builtIn.motion.rig,
      parts: Object.fromEntries(Object.entries(builtIn.motion.parts).map(([part, path]) => [
        part, part === 'human-head' ? 'mascot/rig/human-head-blink.webp' : path.replace('chibi/compare-ab/', 'mascot/'),
      ])),
    },
  };
  await writeFile(join(p.root, 'chibi-profiles.json'), JSON.stringify([customProfile]));
  await writeFile(configPath, (await readFile(configPath, 'utf8')) + stringify({
    ai: { active: 'offline', profiles: {
      offline: { transport: 'chat-completions', model: 'offline', baseUrl: 'http://127.0.0.1:9' },
    } },
  }));
  const byId = await succeeded(p.start(['chibi', 'check', '--profile', customProfile.id]).result);
  const byName = await succeeded(p.start(['chibi', 'check', '--profile', customProfile.name]).result);
  assert.deepEqual(byId, byName);
  assert.equal(byId.rig, 'chibi-2d-v1');
  const listed = await succeeded(p.start(['chibi', 'list']).result);
  assert.ok(listed.profiles.some(({ id }) => id === customProfile.id));
  const planPath = join(pack, 'plan.json');
  const render = (path, voiceSeconds, ...args) => p.start([
    'render', '--plan', path, '--template-path', pack,
    ...args,
  ], { FRAME_VOICE_SECONDS: voiceSeconds }).result;
  const plan = await jsonFile(planPath);
  const invalidPath = join(p.root, 'unknown-preset.json');
  await writeFile(invalidPath, JSON.stringify({
    ...plan, scenes: [{ ...plan.scenes[0], data: { preset: 'unknown' } }],
  }));
  const invalid = await render(invalidPath, '8');
  assert.notEqual(invalid.code, 0);
  assert.match(JSON.stringify(invalid.output), /data.*preset/);
  assert.deepEqual(await listCommittedManifests(p.exports), []);

  const shortPath = join(p.root, 'short-scene.json');
  await writeFile(shortPath, JSON.stringify({
    ...plan, scenes: [{ ...plan.scenes[0], narration: 'Chibi nhìn mèo.' }],
  }));
  const short = await render(shortPath, '0.9');
  assert.notEqual(short.code, 0);
  assert.match(JSON.stringify(short.output), /requires at least 6\.25s for real-time playback/);
  assert.deepEqual(await listCommittedManifests(p.exports), []);

  const first = await succeeded(render(planPath, '8', '--chibi-profile', customProfile.name));
  const runPath = join(p.runs, first.runId, 'run.json');
  const saved = await jsonFile(runPath);
  assert.deepEqual(saved.attempts.map(({ code }) => code), ['imported_plan']);
  assert.equal(saved.video.settings.chibiProfile.id, customProfile.id);
  assert.equal(saved.video.settings.chibiProfile.hash, byId.hash);
  const { parts } = saved.video.settings.chibiProfile.motion;
  assert.equal(parts['human-head'].hash, parts['human-head-blink'].hash);
  const verified = await validatePublishedArtifact({
    exportRoot: p.exports,
    manifestPath: saved.video.manifestPath,
    expectedRunId: first.runId,
  });
  assert.equal(verified.manifest.templateId, 'frame-story-mascot');
  const { fps, width, height, durationSeconds, hasAudio } = verified.manifest.media;
  assert.deepEqual({ fps, width, height, durationSeconds, hasAudio }, {
    fps: 24, width: 1080, height: 1920, durationSeconds: 9, hasAudio: true,
  });
  assert.equal(saved.video.media.frames, 216);

  // At 3.3s the hand reaches the cat. Stretching the animation to 9s would keep it at the hip.
  const still = await captureFrame(verified.videoPath, 79, { width, height });
  const [r, g, b] = rgbAt(still, 596, 1096, width);
  assert.ok(r > 175 && g > 126 && b > 110 && r > b + 20, `expected palm at 3.3s, got ${r},${g},${b}`);

  await rm(saved.video.checkpoints.render.dir, { recursive: true });
  await rename(pack, join(p.root, 'detached-pack'));
  await rename(custom, join(p.root, 'detached-mascot'));
  const resumed = await succeeded(p.start(['resume', '--run-id', first.runId]).result);
  assert.equal(resumed.runId, first.runId);
  const restored = await jsonFile(runPath);
  assert.equal(restored.video.state, 'completed');
  for (const stage of ['voice', 'captions', 'render']) {
    assert.equal(restored.video.checkpoints[stage].key, saved.video.checkpoints[stage].key);
  }
  assert.deepEqual(restored.attempts.map(({ code }) => code), ['imported_plan']);
  assert.equal((await readFile(p.audit, 'utf8')).trim().split('\n').length, 2);
  const rebuilt = await captureFrame(restored.video.output, 79, { width, height });
  assertCloseRgb(rgbAt(rebuilt, 596, 1096, width), [r, g, b], 8);
});

test('V11-A02: offline render of Chibi assetTemplate fixture disables outro, keeps A/V sync, M4 colors and captions', { timeout: 120_000 }, async (t) => {
  const p = await createProject(t);
  const run = await succeeded(p.start([
    'render', '--plan', join(p.chibiPack, 'plan.json'), '--template-path', p.chibiPack,
  ]).result);
  const state = await jsonFile(join(p.runs, run.runId, 'run.json'));
  const verified = await validatePublishedArtifact({
    exportRoot: p.exports,
    manifestPath: state.video.manifestPath,
    expectedRunId: run.runId,
  });

  const m4 = baseline.m4Reference.chibi;
  const timing = await jsonFile(join(state.video.checkpoints.voice.dir, 'timing.json'));
  const captions = await jsonFile(join(state.video.checkpoints.captions.dir, 'captions.json'));

  // Outro MUST be disabled by Chibi pack rule even though plan.json had outro.enabled = true.
  assert.equal(state.video.media.outroApplied, false);
  assert.equal(state.video.media.outroFrames, 0);
  assert.equal(state.video.media.frames, timing.totalFrames);
  assert.equal(verified.manifest.media.width, m4.width);
  assert.equal(verified.manifest.media.height, m4.height);
  assert.equal(verified.manifest.media.fps, m4.fps);
  assert.ok(Math.abs(state.video.media.videoSeconds - (timing.totalFrames / 30)) <= 0.05);
  assert.ok(Math.abs(state.video.media.videoSeconds - m4.videoSeconds) <= baseline.audioSyncToleranceSeconds);
  assert.ok(Math.abs(state.video.media.audioSeconds - m4.audioSeconds) <= baseline.audioSyncToleranceSeconds);
  assert.ok(Math.abs(state.video.media.audioSeconds - state.video.media.videoSeconds) <= baseline.audioSyncToleranceSeconds);

  // Captions match Chibi fixture text & timing.
  assert.equal(captions.cues.length, 2);
  assert.equal(captions.cues[0].text, 'Ví dụ');
  assert.equal(captions.cues[1].text, 'Kết thúc sạch');

  // Verify color checkpoints at top-left pixel (outside card/presenter/caption safe zones).
  const plan = await jsonFile(join(p.chibiPack, 'plan.json'));
  const windows = frameWindows(plan.scenes, timing);
  const img1 = await captureFrame(verified.videoPath, 20);
  const img2 = await captureFrame(verified.videoPath, windows[1].startFrame + 15);
  assertCloseRgb(rgbAt(img1, 10, 10), m4.colors.first);
  assertCloseRgb(rgbAt(img2, 10, 10), m4.colors.second);

  // Caption region around bottom=360*scale (y ~ 960..1080 on 720x1280) differs when active vs intro silence.
  const imgIntro = await captureFrame(verified.videoPath, 2);
  const captionBand = (buf) => buf.subarray(950 * 720 * 3, 1070 * 720 * 3);
  assert.notDeepEqual(captionBand(imgIntro), captionBand(img1));
});

test('V11-A03: narration + BGM ducking + SFX placement matches baseline without unintended clipping', { timeout: 120_000 }, async (t) => {
  const p = await createProject(t);

  // Create a pack with BGM ducking and transition SFX rules + explicit scene SFX.
  const audioPack = join(p.packsDir, 'frame-audio-mix');
  await cp(p.ordinaryPack, audioPack, { recursive: true });
  await writeFile(join(audioPack, 'template.yaml'), stringify({
    schemaVersion: 1,
    id: 'frame-audio-mix',
    version: '1.0.0',
    inputs: ['text', 'topic', 'file', 'url'],
    languages: ['vi'],
    outputs: ['script', 'metadata', 'video'],
    prompt: 'prompt.md',
    outputSchema: 'frame-plan/v1',
    assetsDir: 'assets',
    assetTemplate: 'frame-base',
    renderer: {
      kind: 'remotion',
      composition: 'frame',
      width: 720,
      height: 1280,
      fps: 30,
      frame: {
        variant: 'standard',
        outro: { policy: 'disabled' },
        audio: {
          bgm: { enabled: true, assetId: 'bgm-track', baseVolume: 0.14, duckedVolume: 0.07 },
          sfx: { enabled: true, transitionAssetIds: ['transition-soft', 'impact-soft'], volume: 0.16 },
        },
      },
    },
  }));
  const audioPlanInput = {
    schemaVersion: 1,
    language: 'vi',
    narration: { language: 'vi' },
    metadata: {
      title: 'Fixture trộn âm Frame',
      description: 'Kiểm thử narration, BGM ducking và SFX theo baseline.',
      hashtags: ['#audio', '#v11'],
    },
    scenes: [
      {
        id: 'first',
        narration: 'Lời đọc cảnh một làm mốc duck BGM.',
        page: 'first',
        transition: { kind: 'cut', durationMs: 0 },
        sfx: { assetId: 'impact-soft', offsetMs: 100, volume: 0.2 },
      },
      {
        id: 'second',
        narration: 'Lời đọc cảnh hai kèm hiệu ứng chuyển cảnh.',
        page: 'second',
        transition: { kind: 'fade', durationMs: 180 },
      },
    ],
  };
  const audioPlanPath = join(p.root, 'audio-plan.json');
  await writeFile(audioPlanPath, JSON.stringify(audioPlanInput, null, 2));

  const run = await succeeded(p.start([
    'render', '--plan', audioPlanPath, '--template-path', audioPack,
  ]).result);
  const state = await jsonFile(join(p.runs, run.runId, 'run.json'));
  const timing = await jsonFile(join(state.video.checkpoints.voice.dir, 'timing.json'));
  const audioMix = state.video.media.audioMix;

  // 1. Verify duck windows and SFX schedule against pure baseline planner.
  const expectedMix = buildFrameAudioPlan({
    scenes: audioPlanInput.scenes,
    timing,
    frameConfig: {
      transition: { kind: 'cut', durationMs: 0, color: '#08090d' },
      audio: {
        bgm: { enabled: true, assetId: 'bgm-track', baseVolume: 0.14, duckedVolume: 0.07 },
        sfx: { enabled: true, transitionAssetIds: ['transition-soft', 'impact-soft'], volume: 0.16 },
      },
    },
    planAudio: audioPlanInput.audio,
  });
  assert.deepEqual(audioMix.duckWindows, expectedMix.duckWindows);
  assert.equal(audioMix.duckExpression, expectedMix.duckExpression);
  assert.deepEqual(audioMix.sfx, expectedMix.sfx);
  assert.equal(audioMix.sfx.length, 2);
  assert.equal(audioMix.sfx[0].assetId, 'impact-soft');
  assert.equal(audioMix.sfx[0].delayMs, 100);
  assert.equal(audioMix.sfx[1].assetId, 'transition-soft');
  assert.equal(audioMix.sfx[1].delayMs, expectedMix.windows[1].startMs);

  // 2. Acoustic verification on the final rendered MP4: no clipping, BGM active in intro, SFX audible.
  const samples = await extractPcmFloat32(state.video.output, 48000);
  const full = windowRmsAndPeak(samples, 48000, 0, samples.length / 48000);
  assert.ok(full.peak <= baseline.audioMix.maxPeakAmplitude,
    `Audio peak ${full.peak} exceeded anti-clipping bound ${baseline.audioMix.maxPeakAmplitude}`);
  // Intro 0.30s..0.48s (after 100ms SFX ends at 250ms, before speech starts at 500ms): BGM at 0.14.
  // FFmpeg lavfi sine generates peak 0.125 (RMS ~0.0884), so expected BGM RMS at 0.14 is ~0.01237.
  const expectedBgmRms = (0.125 / Math.SQRT2) * 0.14;
  const introBgmOnly = windowRmsAndPeak(samples, 48000, 0.30, 0.48);
  assert.ok(
    Math.abs(introBgmOnly.rms - expectedBgmRms) / expectedBgmRms <= 0.15,
    `Expected BGM RMS ~${expectedBgmRms.toFixed(5)} in unducked intro, got ${introBgmOnly.rms.toFixed(5)}`,
  );
  // Intro SFX window 0.11s..0.24s has BGM + 0.20 SFX -> clearly higher RMS than BGM-only window.
  const introSfxWindow = windowRmsAndPeak(samples, 48000, 0.11, 0.24);
  assert.ok(introSfxWindow.rms > introBgmOnly.rms * 1.25,
    `Expected SFX boost at 100ms (sfx=${introSfxWindow.rms} vs bgmOnly=${introBgmOnly.rms})`);

  // 3. Direct acoustic BGM ducking ratio & transition SFX timestamp verification (silent voice track).
  const silentWav = join(p.root, 'silent-voice.wav');
  const dummyVideo = join(p.root, 'dummy-video.mp4');
  const duckedMp4 = join(p.root, 'ducked-check.mp4');
  const sfxCheckMp4 = join(p.root, 'sfx-check.mp4');
  await exec('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=mono:d=${timing.totalFrames / 30}`,
    '-c:a', 'pcm_s16le', silentWav,
  ]);
  await exec('ffmpeg', [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=black:s=160x160:d=${timing.totalFrames / 30}:r=30`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', dummyVideo,
  ]);
  await mixFrameAudio({
    silentVideo: dummyVideo,
    wav: silentWav,
    bgmPath: join(p.basePack, 'assets', 'bgm-track.wav'),
    sfxInputs: [],
    audioPlan: { ...audioMix, sfx: [] },
    timing,
    outPath: duckedMp4,
    tools: { ffmpegBin: 'ffmpeg' },
    work: p.root,
    env: p.env,
  });
  const duckedPcm = await extractPcmFloat32(duckedMp4, 48000);
  const unducked = windowRmsAndPeak(duckedPcm, 48000, 0.05, 0.45);
  const ducked = windowRmsAndPeak(duckedPcm, 48000, 0.60, 1.30);
  const ratio = ducked.rms / unducked.rms;
  // Expected ratio = 0.07 / 0.14 = 0.50 (allow ±0.08 tolerance for AAC framing)
  assert.ok(Math.abs(ratio - 0.5) <= 0.08, `Expected BGM duck ratio ~0.50, got ${ratio.toFixed(3)} (ducked=${ducked.rms}, unducked=${unducked.rms})`);

  // Verify transition SFX fires at exact scene-2 boundary timestamp (windows[1].startMs) without truncation.
  const transStartSec = expectedMix.windows[1].startMs / 1000;
  await mixFrameAudio({
    silentVideo: dummyVideo,
    wav: silentWav,
    bgmPath: null,
    sfxInputs: audioMix.sfx.map((cue) => ({
      ...cue,
      path: join(p.basePack, 'assets', `${cue.assetId}.wav`),
    })),
    audioPlan: { ...audioMix, bgm: { enabled: false, assetId: null } },
    timing,
    outPath: sfxCheckMp4,
    tools: { ffmpegBin: 'ffmpeg' },
    work: p.root,
    env: p.env,
  });
  const sfxPcm = await extractPcmFloat32(sfxCheckMp4, 48000);
  const beforeTrans = windowRmsAndPeak(sfxPcm, 48000, transStartSec - 0.12, transStartSec - 0.02);
  const duringTrans = windowRmsAndPeak(sfxPcm, 48000, transStartSec + 0.02, transStartSec + 0.13);
  const afterTrans = windowRmsAndPeak(sfxPcm, 48000, transStartSec + 0.18, transStartSec + 0.28);
  assert.ok(beforeTrans.rms < 0.001, `Expected silence before transition SFX, got ${beforeTrans.rms}`);
  assert.ok(duringTrans.rms > 0.01, `Expected audible transition SFX at ${transStartSec}s, got ${duringTrans.rms}`);
  assert.ok(afterTrans.rms < 0.001, `Expected silence after 150ms transition SFX ends, got ${afterTrans.rms}`);
});

test('V11-A04: concurrent renders isolate staging on mid-capture cancel, enforce host lock, and invalidate cache on dependency change', { timeout: 180_000 }, async (t) => {
  const browser = await findBrowser(process.env);
  const markerRoot = await mkdtemp(join(tmpdir(), 'contentkit-v11-browser-'));
  t.after(() => rm(markerRoot, { recursive: true, force: true }));
  const markerA = join(markerRoot, 'browser-a.pid');
  const onceA = join(markerRoot, 'once-a');
  const wrapperA = join(markerRoot, 'browser-a');
  await writeFile(wrapperA, `#!/bin/sh
case " $* " in
  *--remote-debugging-port*)
    if [ ! -f ${shQuote(onceA)} ]; then
      : > ${shQuote(onceA)}
      ${shQuote(browser)} "$@" &
      chrome_pid=$!
      profile=''
      for argument in "$@"; do
        case "$argument" in
          --user-data-dir=*) profile=${'${argument#--user-data-dir=}'} ;;
        esac
      done
      while [ -n "$profile" ] && [ ! -s "$profile/DevToolsActivePort" ]; do
        kill -0 "$chrome_pid" || exit 1
        sleep 0.05
      done
      echo "$chrome_pid" > ${shQuote(markerA)}
      wait "$chrome_pid"
      exit $?
    fi
    ;;
esac
exec ${shQuote(browser)} "$@"
`, { mode: 0o700 });

  const p = await createProject(t, { browser: wrapperA });

  // Also create a second config sharing the SAME runsDir and exports, with its own cacheDir/host lock
  // so Run B executes truly in parallel during Run A's capture phase without colliding on cache slots.
  const configB = join(p.root, 'contentkit-b.yaml');
  await writeFile(configB, stringify({
    schemaVersion: 1,
    paths: {
      templateDirs: [p.packsDir],
      runsDir: p.runs,
      outputDir: p.exports,
      cacheDir: join(p.root, 'data/cache-b'),
    },
    captions: { mode: 'segment', language: 'vi' },
    tts: {
      defaultProfileByLanguage: { vi: 'fixture' },
      profiles: {
        fixture: {
          engine: 'vieneu',
          language: 'vi',
          pythonBin: join(p.root, 'voice.cjs'),
          model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
          voice: { kind: 'model-default' },
        },
      },
    },
  }));

  // Pre-seed a sentinel staging folder belonging to Run B under exports/.staging to prove Run A never deletes it.
  const runBStagingSentinel = join(p.exports, '.staging', 'run-b-sentinel-dir');
  await mkdir(runBStagingSentinel, { recursive: true });
  const sentinelFile = join(runBStagingSentinel, 'keep.txt');
  await writeFile(sentinelFile, 'do-not-delete');

  // Start Run A (ordinary) and Run B (chibi) concurrently!
  const runA = p.start([
    'render', '--request-id', 'req-v11-run-a',
    '--plan', join(p.ordinaryPack, 'plan.json'), '--template-path', p.ordinaryPack,
  ]);
  t.after(() => { if (runA.child.exitCode === null && runA.child.signalCode === null) runA.child.kill('SIGTERM'); });

  const runB = p.start(
    [
      'render', '--config', configB, '--request-id', 'req-v11-run-b',
      '--plan', join(p.chibiPack, 'plan.json'), '--template-path', p.chibiPack,
    ],
    {
      [ENV_LOCK_FILE]: join(p.root, 'host-b.lock'),
      [ENV_LOCK_STATE_DIR]: join(p.root, 'lock-state-b'),
    },
  );
  t.after(() => { if (runB.child.exitCode === null && runB.child.signalCode === null) runB.child.kill('SIGTERM'); });

  // Wait until Run A is actively inside Chromium capture.
  const chromePidA = Number(await waitForMarker(markerA, runA.result));
  assert.ok(chromePidA > 0);

  // While Run A holds its S03 host lock, a competing render on the SAME host lock MUST fail with lock_busy (exit 3).
  const competitor = await p.start([
    'render', '--plan', join(p.chibiPack, 'plan.json'), '--template-path', p.chibiPack,
  ]).result;
  assert.equal(competitor.code, 3);
  assert.equal(competitor.output.error.code, 'lock_busy');

  // Stop Run A mid-capture!
  runA.child.kill('SIGTERM');
  const interruptedA = await runA.result;
  assert.notEqual(interruptedA.code, 0);
  // Chromium process of Run A MUST be gone.
  assert.throws(() => process.kill(chromePidA, 0), { code: 'ESRCH' });

  // Host lock of Run A MUST be released cleanly.
  const leaseA = await acquireMediaHostLock({ jobId: 'after-cancel-probe', ownerKind: 'render', env: p.env });
  await leaseA.release();

  // Wait for surviving Run B to finish cleanly.
  const dataB = await succeeded(runB.result);

  // Sentinel staging for Run B was NOT deleted by Run A's cancel cleanup!
  assert.equal(await readFile(sentinelFile, 'utf8'), 'do-not-delete');

  // Locate Run A's directory deterministically via its request-id and verify:
  // - Run A state is 'cancelled', no manifest published for Run A, no leftover .staging in Run A's media dir,
  // - Run A's upstream voice and captions checkpoints remain intact.
  const statusA = await succeeded(p.start(['status', '--lookup-request-id', 'req-v11-run-a']).result);
  const runAId = statusA.runId;
  assert.ok(runAId && runAId !== dataB.runId, 'Expected to locate cancelled Run A via request-id');
  const stateA = await jsonFile(join(p.runs, runAId, 'run.json'));
  assert.equal(stateA.video.state, 'cancelled');
  const mediaEntriesA = (await readdir(join(p.runs, runAId, 'media'))).sort();
  assert.equal(mediaEntriesA.filter((n) => /^voice-/.test(n)).length, 1);
  assert.equal(mediaEntriesA.filter((n) => /^captions-/.test(n)).length, 1);
  assert.ok(mediaEntriesA.every((n) => !n.endsWith('.staging')));

  // Committed manifests MUST contain ONLY Run B's valid MP4 + hash (NEVER Run A).
  const manifests = await listCommittedManifests(p.exports);
  assert.equal(manifests.length, 1);
  assert.equal(manifests[0].manifest.runId, dataB.runId);
  const stateB = await jsonFile(join(p.runs, dataB.runId, 'run.json'));
  const verifiedB = await validatePublishedArtifact({
    exportRoot: p.exports,
    manifestPath: stateB.video.manifestPath,
    expectedRunId: dataB.runId,
  });
  assert.equal(verifiedB.videoDigest.sha256, stateB.video.sha256);

  // Resume Run A cleanly from its frozen snapshot (even after deleting the source ordinaryPack!)
  const origVoiceLines = (await readFile(p.audit, 'utf8')).trim().split('\n').length;
  const ordinaryBackup = join(p.root, 'ordinary-backup');
  await cp(p.ordinaryPack, ordinaryBackup, { recursive: true });
  await rm(p.ordinaryPack, { recursive: true });
  const resumedA = await succeeded(p.start(['resume', '--run-id', runAId]).result);
  assert.equal(resumedA.runId, runAId);
  // Voice checkpoint was reused (no new TTS synthesis!).
  const afterResumeVoiceLines = (await readFile(p.audit, 'utf8')).trim().split('\n').length;
  assert.equal(afterResumeVoiceLines, origVoiceLines);
  assert.equal((await listCommittedManifests(p.exports)).length, 2);

  // Cache invalidation on dependency pack change:
  // Restore ordinaryPack, modify a file in dependency pack `frame-base`, verify template.hash & render checkpoint key change
  // while voice cache is reused!
  await cp(ordinaryBackup, p.ordinaryPack, { recursive: true });
  const beforeDepTemplate = await resolveTemplate(p.ordinaryPack);
  const beforeStateA = await jsonFile(join(p.runs, runAId, 'run.json'));
  await writeFile(join(p.basePack, 'assets', 'shared.css'),
    (await readFile(join(p.basePack, 'assets', 'shared.css'), 'utf8')) + '\nh1 { letter-spacing: 2px; }\n');
  const afterDepTemplate = await resolveTemplate(p.ordinaryPack);
  assert.notEqual(afterDepTemplate.hash, beforeDepTemplate.hash);
  const rerunWithChangedDep = await succeeded(p.start([
    'render', '--plan', join(p.ordinaryPack, 'plan.json'), '--template-path', p.ordinaryPack,
  ]).result);
  const afterDepState = await jsonFile(join(p.runs, rerunWithChangedDep.runId, 'run.json'));
  assert.equal(afterDepState.video.checkpoints.voice.key, beforeStateA.video.checkpoints.voice.key);
  assert.notEqual(afterDepState.video.checkpoints.render.key, beforeStateA.video.checkpoints.render.key);
});

// Task 3.1: the scaled Frame iframe must fill the whole video, at the canonical
// 1080x1920 and at the 360x640 geometry the repo-frame canary rendered with.
const visualFixture = fileURLToPath(new URL('../fixtures/visual/mattpocock-skills/', import.meta.url));
for (const [width, height] of [[1080, 1920], [360, 640]]) {
  test(`repo-frame ${width}x${height}: pixel at (540, 1000) of the 1080x1920 design belongs to the panel, not the #163453 backdrop`, { timeout: 600_000 }, async (t) => {
    const { renderSlidePlan } = await import('./support/slide-render.mjs');
    // The mattpocock-skills legacy frame config with its pages (repo-frame draws per-frame pages since Task 3.2).
    const config = JSON.parse(await readFile(join(visualFixture, 'frame.legacy.json'), 'utf8'));
    const frames = config.frames.slice(0, 2);
    const pages = Object.fromEntries(await Promise.all(frames.map(async ({ id }) => [id,
      await readFile(join(visualFixture, 'frame-pages', `${id}.html`), 'utf8')])));
    const result = await renderSlidePlan(t, {
      plan: { ...config, frames, pages }, template: 'repo-frame', sceneSeconds: Object.fromEntries(frames.map(({ id }) => [id, 1])),
      manifest: (text) => text.replace(/width: \d+/u, `width: ${width}`).replace(/height: \d+/u, `height: ${height}`),
    });
    assert.equal(result.code, 0, JSON.stringify(result.output) + result.stderr);
    const scale = width / 1080;
    const frame = await captureFrame(result.video, 20, { width, height });
    const [x, y] = [Math.round(540 * scale), Math.round(1000 * scale)];
    const backdrop = [0x16, 0x34, 0x53];
    const pixel = rgbAt(frame, x, y, width);
    const distance = Math.hypot(...pixel.map((channel, index) => channel - backdrop[index]));
    assert.ok(distance > 24, `pixel ${JSON.stringify(pixel)} at (${x}, ${y}) is the #163453 backdrop: the page is clipped`);
  });
}

// ---------------------------------------------------------------------------
// Task 3.2: the legacy per-frame AI HTML flow (frame-ai): plan, story review,
// one HTML page per frame with the Chromium layout audit, then the UI review.
const templatesRoot = fileURLToPath(new URL('../templates/', import.meta.url));
const framePage = (id) => readFile(join(visualFixture, 'frame-pages', `${id}.html`), 'utf8');

function frameAiPlan(frames = [
  ['repo-intro', 'hook', 'hero', 'Bạn từng nhờ AI viết code rồi nhận về thứ sai ý mình chưa? Vậy bộ skills này làm gì?', 'Vậy bộ skills này làm gì?'],
  ['skill-workflow', 'mechanism', 'steps', 'Bộ skills chia việc thành hai nhóm phối hợp. Còn cài đặt thì sao?', 'Còn cài đặt thì sao?'],
  ['install-claude', 'takeaway', 'code', 'Chỉ cần một lệnh cài là bạn có thể thử ngay trên Claude Code.'],
]) {
  return {
    title: 'mattpocock/skills', narrativeContractVersion: 1, musicMood: 'technology',
    hookVariants: [{ id: 'question', text: 'AI viết code sai ý bạn?' }, { id: 'result', text: 'Một lệnh để AI hiểu đúng' },
      { id: 'contrarian', text: 'Prompt dài không giúp AI hiểu' }],
    selectedHook: 'question',
    sourceCoverage: [{ topic: 'Bộ skills', frameIds: frames.map(([id]) => id) }],
    frames: frames.map(([id, role, layout, narration, bridge], index) => ({
      id, role, layout, motion: index ? 'build' : 'punch', transition: index ? 'fade' : 'cut',
      captionStyle: index ? 'clean' : 'impact', safeZoneProfile: 'universal-short',
      beats: [{ at: 0, action: 'reveal' }], media: [], narration,
      ...(bridge && { boundaryAfter: { kind: 'flow', bridge } }),
      brief: `Frame ${id}: nội dung ${layout}.`,
    })),
    tiktokMetadata: { title: 'mattpocock/skills', hashtags: ['devnguoilao', 'anhnq41'], description: 'Điểm trọng tâm\nBộ skills.' },
  };
}

/** A fake Gateway that answers each frame-ai phase by the marker in its prompt. */
async function frameAiGateway(t, { plan, pages, story = { status: 'pass', fixes: [], summary: 'ok' }, review = { status: 'pass', fixes: [], summary: 'ok' }, drop }) {
  const prompts = [];
  const served = new Map();
  const { createServer } = await import('node:http');
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/catalog') {
      res.end(JSON.stringify({ entries: [{ workspace_id: 'frame-ai', provider: 'codex', status: 'ready' }] }));
      return;
    }
    if (req.url.startsWith('/v1/attempts/') || req.method !== 'POST') {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: { code: 'not_found' } }));
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const prompt = JSON.parse(body).prompt;
    prompts.push(prompt);
    let text;
    if (prompt.includes('# input-to-frames')) text = JSON.stringify(plan);
    else if (prompt.includes('narrative quality gate')) text = JSON.stringify(story);
    else if (prompt.includes('final UI quality gate')) text = JSON.stringify(review);
    else {
      const id = /## FRAME BRIEF\n(?:Selected hook headline: "[^"]*"\. )?(?:GitHub repository intro:[^\n]*?)?Frame ([a-z0-9-]+):/u.exec(prompt)?.[1];
      const count = (served.get(id) ?? 0) + 1;
      served.set(id, count);
      if (drop?.(id, count)) {
        req.socket.destroy();
        return;
      }
      const answers = pages[id];
      text = Array.isArray(answers) ? answers[Math.min(count, answers.length) - 1] : answers;
    }
    res.end(JSON.stringify({ run_id: `frame-ai-${prompts.length}`, provider: 'codex', text }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, prompts };
}

async function frameAiProject(t, gatewayUrl, template = 'frame-ai') {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-frame-ai-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pack = join(root, 'pack');
  await cp(join(templatesRoot, template), pack, { recursive: true });
  await writeFile(join(root, 'contentkit.yaml'), stringify({
    schemaVersion: 1,
    ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: gatewayUrl, provider: 'codex', workspaceId: 'frame-ai',
    } } },
    captions: { mode: 'segment', language: 'vi' },
  }));
  const env = { ...process.env, [ENV_LOCK_FILE]: join(root, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(root, 'lock-state') };
  async function cli(args) {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url)), ...args, '--json'],
      { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const [code] = await once(child, 'close');
    assert.ok(stdout.trim(), stderr);
    return { code, output: validate('command-result/v1', JSON.parse(stdout)), stderr };
  }
  const run = async (id) => JSON.parse(await readFile(join(root, 'data/runs', id, 'run.json'), 'utf8'));
  const plan = async (id) => JSON.parse(await readFile(join(root, 'data/runs', id, 'generation', 'plan.json'), 'utf8'));
  const page = (id, frame) => readFile(join(root, 'data/runs', id, 'frame-ai', `${frame}.html`), 'utf8');
  return { root, pack, cli, run, plan, page };
}

test('frame-ai writes 3 frames with different layouts that pass the Chromium layout audit', { timeout: 300_000 }, async (t) => {
  const steps = await framePage('skill-workflow');
  const overflowing = steps.replace('</main>', '<p id="long-note" style="position:absolute;left:112px;top:1980px;font-size:40px">Ghi chú tràn ra ngoài khung</p></main>');
  const gateway = await frameAiGateway(t, {
    plan: frameAiPlan(),
    pages: { 'repo-intro': await framePage('repo-intro'), 'skill-workflow': [overflowing, steps], 'install-claude': await framePage('install-claude') },
  });
  const p = await frameAiProject(t, gateway.url);
  const { code, output, stderr } = await p.cli(['generate', '--template-path', 'pack', '--text', 'Bộ skills của Matt Pocock giúp AI hiểu đúng yêu cầu. Cài bằng một lệnh.']);
  assert.equal(code, 0, JSON.stringify(output) + stderr);
  const id = output.data.runId ?? output.data.id;
  // plan, story review, 3 frames (one repaired) and the UI review.
  assert.equal(gateway.prompts.length, 7);
  assert.ok(gateway.prompts[0].includes('# input-to-frames — chia nội dung thành kế hoạch frame'));
  assert.ok(gateway.prompts[1].includes('You are the narrative quality gate for a vertical Frame video.'));
  assert.ok(gateway.prompts[2].includes('# frame-html — dựng HTML một frame từ template'));
  assert.ok(gateway.prompts[2].includes('## TEMPLATE SOURCE\n<!-- FILE: index.html -->'));
  assert.match(gateway.prompts[4], /## VALIDATION FEEDBACK[\s\S]*long-note: outside-viewport/u);
  assert.ok(gateway.prompts[6].includes('You are the final UI quality gate for a vertical Frame video.'));
  const plan = await p.plan(id);
  validate('frame-plan/v1', plan);
  assert.deepEqual(plan.scenes.map(({ id: scene, page }) => [scene, page]),
    [['repo-intro', 'repo-intro'], ['skill-workflow', 'skill-workflow'], ['install-claude', 'install-claude']]);
  const layouts = [];
  for (const { page } of plan.scenes) layouts.push(/data-layout="([a-z]+)"/u.exec(await p.page(id, page))[1]);
  assert.deepEqual(layouts, ['hero', 'steps', 'code']);
  assert.doesNotMatch(await p.page(id, 'skill-workflow'), /long-note/u);
  const state = await p.run(id);
  assert.deepEqual(Object.keys(state.generation.frameAi.pages), ['repo-intro', 'skill-workflow', 'install-claude']);
});

test('frame-ai resumes the HTML phase after dispatch_unknown without asking again for finished frames', { timeout: 300_000 }, async (t) => {
  const gateway = await frameAiGateway(t, {
    plan: frameAiPlan(),
    pages: { 'repo-intro': await framePage('repo-intro'), 'skill-workflow': await framePage('skill-workflow'), 'install-claude': await framePage('install-claude') },
    drop: (id, count) => id === 'skill-workflow' && count === 1,
  });
  const p = await frameAiProject(t, gateway.url);
  const first = await p.cli(['generate', '--template-path', 'pack', '--text', 'Bộ skills của Matt Pocock giúp AI hiểu đúng yêu cầu.']);
  assert.notEqual(first.code, 0);
  const id = first.output.error?.details?.runId ?? first.output.runId ?? (await readdir(join(p.root, 'data/runs'))).find((name) => !name.startsWith('.'));
  const stuck = await p.run(id);
  assert.equal(stuck.state, 'dispatch_unknown');
  assert.deepEqual(Object.keys(stuck.generation.frameAi.pages), ['repo-intro']);
  const blocked = await p.cli(['resume', '--run-id', id]);
  assert.notEqual(blocked.code, 0);
  assert.equal(blocked.output.error.code, 'dispatch_unknown');
  const before = gateway.prompts.length;
  const resumed = await p.cli(['resume', '--run-id', id, '--resend-unknown']);
  assert.equal(resumed.code, 0, JSON.stringify(resumed.output) + resumed.stderr);
  // skill-workflow again, install-claude, UI review: no new plan, story or repo-intro call.
  assert.equal(gateway.prompts.length - before, 3);
  assert.ok(gateway.prompts.slice(before).every((prompt) => !prompt.includes('# input-to-frames') && !prompt.includes('Frame repo-intro:')));
  const done = await p.run(id);
  assert.equal(done.state, 'completed');
  const resent = done.attempts.find(({ resentFromAttemptId }) => resentFromAttemptId);
  assert.ok(resent, 'the resent attempt names the one it replaces');
});

test('frame-ai advertising filter blocks price and call-to-buy copy in the plan and in a page', async () => {
  const { containsForbiddenChibiAdContent, containsForbiddenChibiAdHtml } = await import('../src/services/media/chibi-ad-content.mjs');
  assert.equal(containsForbiddenChibiAdContent('Giá chỉ 199.000đ, mua ngay hôm nay'), true);
  assert.equal(containsForbiddenChibiAdContent('Chất vải mềm, thoáng mát cả ngày'), false);
  assert.equal(containsForbiddenChibiAdHtml('<style>.sale{color:red}</style><p>Chất vải mềm</p>'), false);
  assert.equal(containsForbiddenChibiAdHtml('<p>Ưu đãi 50% trong hôm nay</p>'), true);
  const { decodeFramePlan, validateFrameHtml } = await import('../src/services/media/frame-ai.mjs');
  const template = await resolveTemplate(join(templatesRoot, 'frame-ai'));
  const ads = { ...template, frameAi: { ...template.frameAi, adFilter: true } };
  const plan = frameAiPlan();
  plan.frames[2].narration = 'Mua ngay hôm nay với giá 199.000đ.';
  delete plan.frames[1].boundaryAfter;
  assert.throws(() => decodeFramePlan(JSON.stringify(plan), ads, { source: { text: 'Áo thun.' } }), /price, promotion, or CTA/u);
  assert.doesNotThrow(() => decodeFramePlan(JSON.stringify(frameAiPlan()), template, { source: { text: 'Bộ skills.' } }));
  const page = (await framePage('takeaway')).replace('</main>', '<p>Khuyến mãi chỉ còn 99k</p></main>');
  const errors = await validateFrameHtml(page, ads, { id: 'takeaway', role: 'takeaway' }, {});
  assert.ok(errors.some((error) => /forbidden price, promotion, or CTA copy/u.test(error)), errors.join('; '));
});

test('repo-frame generates in legacy repo mode: GitHub hook prompt, intro HTML check and browserIntro from the source', { timeout: 300_000 }, async (t) => {
  const source = JSON.parse(await readFile(join(visualFixture, 'source.json'), 'utf8'));
  const hook = (await framePage('repo-intro')).replace('<header class="intro">', '<header class="intro github-intro">')
    .replace('class="repo-name reveal"', 'class="repo-name github-repo-name reveal"');
  const gateway = await frameAiGateway(t, {
    plan: frameAiPlan(),
    pages: { 'repo-intro': [await framePage('repo-intro'), hook], 'skill-workflow': await framePage('skill-workflow'), 'install-claude': await framePage('install-claude') },
  });
  const p = await frameAiProject(t, gateway.url, 'repo-frame');
  await mkdir(join(p.root, 'data', 'snapshots'), { recursive: true });
  await writeFile(join(p.root, 'data', 'snapshots', `${source.snapshotId}.json`), JSON.stringify(source));
  const { code, output, stderr } = await p.cli(['generate', '--template-path', 'pack', '--snapshot-id', source.snapshotId]);
  assert.equal(code, 0, JSON.stringify(output) + stderr);
  const id = output.data.runId ?? output.data.id;
  for (const marker of ['# INPUT MODE: GITHUB REPOSITORIES', '# VISUAL CONTRACT: GITHUB REPOSITORY INTRO', 'mattpocock/skills']) {
    assert.ok(gateway.prompts[0].includes(marker), marker);
  }
  const hookPrompts = gateway.prompts.filter((prompt) => prompt.includes('Frame repo-intro:'));
  assert.equal(hookPrompts.length, 2);
  assert.ok(hookPrompts[0].startsWith(await readFile(join(templatesRoot, 'repo-frame', 'github-repo-intro.md'), 'utf8')));
  assert.match(hookPrompts[0], /## FRAME BRIEF\nSelected hook headline: "AI viết code sai ý bạn\?"\. GitHub repository intro: inline official GitHub SVG mark above "mattpocock\/skills"/u);
  assert.match(hookPrompts[1], /GitHub hook is missing \.github-intro, \.github-repo-name, or inline SVG/u);
  const plan = await p.plan(id);
  assert.deepEqual(plan.browserIntro, { url: 'https://github.com/mattpocock/skills', title: 'mattpocock/skills', stars: '352271', forks: '29872', durationSeconds: 5.2 });
});

const frameGolden = fileURLToPath(new URL('../fixtures/visual-golden/frame/mattpocock-skills/', import.meta.url));
// The frames were captured on macOS and take minutes to render, so CI leaves them to `npm test`.
const goldenSkip = process.env.CI ? 'legacy golden frames run locally with npm test' : false;
test('repo-frame mattpocock-skills matches the 8 legacy golden frames at 1080x1920', { timeout: 1_800_000, skip: goldenSkip }, async (t) => {
  const { renderSlidePlan } = await import('./support/slide-render.mjs');
  const { evenSceneSeconds } = await import('./support/tour-render.mjs');
  const { assertMatchesGolden } = await import('./support/visual.mjs');
  const config = JSON.parse(await readFile(join(visualFixture, 'frame.legacy.json'), 'utf8'));
  // A legacy Voice UI frame config with its frames/<id>.html pages, imported without the AI phases.
  const pages = Object.fromEntries(await Promise.all(config.frames.map(async ({ id }) => [id, await framePage(id)])));
  const result = await renderSlidePlan(t, {
    plan: { ...config, pages }, template: 'repo-frame', sceneSeconds: evenSceneSeconds(config.frames.map(({ id }) => id)),
  });
  assert.equal(result.code, 0, JSON.stringify(result.output) + result.stderr);
  const outDir = process.env.CONTENTKIT_VISUAL_OUT ?? join(result.root, 'golden-compare');
  const scores = await assertMatchesGolden(result.video, frameGolden, { outDir }).catch((error) => {
    t.diagnostic(JSON.stringify(error.results ?? []));
    throw error;
  });
  t.diagnostic(scores.map(({ frame, ssim, knownDifference }) => `${frame}:${ssim.toFixed(4)}${knownDifference ? ' (known difference)' : ''}`).join(' '));
});
