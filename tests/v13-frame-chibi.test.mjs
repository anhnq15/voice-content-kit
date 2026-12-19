import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import {
  ENV_LOCK_FILE,
  ENV_LOCK_STATE_DIR,
  listCommittedManifests,
  resolveTemplate,
  validatePublishedArtifact,
} from '../src/app/index.mjs';
import { promptSchema, validate } from '../src/contracts/index.mjs';
import { findBrowser } from '../src/services/media/settings.mjs';
import {
  chibiLayoutGeometry,
  frameChibiStateAt,
  frameWindows,
  normalizeChibiPose,
  resolveChibiSegmentsForWindow,
} from '../runtime/frame-timeline.mjs';

const exec = promisify(execFile);
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const fixtureRoot = fileURLToPath(new URL('../fixtures/v1/frame', import.meta.url));
const builtInFrameChibi = fileURLToPath(new URL('../templates/frame-chibi', import.meta.url));
const cli = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));

const fixtureSpeech = `#!/usr/bin/env node
const { readFileSync, appendFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) {
  console.log('vieneu-v13-fixture');
} else {
  const jobs = readFileSync(value('--test_list'), 'utf8').trim().split('\\n').map(JSON.parse);
  if (process.env.V13_VOICE_LOG) appendFileSync(process.env.V13_VOICE_LOG, 'synthesized\\n');
  const duration = process.env.V13_SPEECH_DURATION || '0.9';
  for (const [index, { id }] of jobs.entries()) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
      'sine=frequency=' + (480 + 140 * index) + ':sample_rate=24000',
      '-t', duration, join(value('--res_dir'), id + '.wav')]);
  }
}
`;

// Deterministic fake Whisper binary emitting word-level timestamps for A/B compare segments.
const fixtureWhisper = `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const outPrefix = args[args.indexOf('-of') + 1];
const words = [
  ['Cùng', 0, 200], ['giải', 200, 420], ['một', 420, 620], ['bài', 620, 760], ['toán.', 760, 900],
  ['React', 900, 1120], ['linh', 1120, 1280], ['hoạt', 1280, 1440], ['với', 1440, 1560], ['hệ', 1560, 1680], ['sinh', 1680, 1780], ['thái', 1780, 1840], ['lớn.', 1840, 1900],
  ['Svelte', 1900, 2150], ['nhẹ', 2150, 2400], ['nhờ', 2400, 2650], ['compile-time.', 2650, 2900],
  ['Lựa', 2900, 3050], ['chọn', 3050, 3200], ['phụ', 3200, 3320], ['thuộc', 3320, 3420], ['ưu', 3420, 3480], ['tiên', 3480, 3540], ['dự', 3540, 3570], ['án.', 3570, 3600],
];
writeFileSync(outPrefix + '.json', JSON.stringify({
  result: { language: 'vi' },
  transcription: words.map(([text, from, to]) => ({ text, offsets: { from, to } })),
}));
`;

const jsonFile = async (file) => JSON.parse(await readFile(file, 'utf8'));

async function createProject(t, {
  browser,
  render,
  captions = { mode: 'segment', language: 'vi' },
  aiBaseUrl,
  extraEnv = {},
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v13-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const packsDir = join(root, 'packs');
  await mkdir(packsDir, { recursive: true });
  await cp(join(fixtureRoot, 'frame-chibi-api'), join(packsDir, 'frame-chibi-api'), { recursive: true });
  await cp(join(fixtureRoot, 'frame-compare-a-b'), join(packsDir, 'frame-compare-a-b'), { recursive: true });

  const pythonBin = join(root, 'voice.cjs');
  await writeFile(pythonBin, fixtureSpeech, { mode: 0o700 });
  const whisperBin = join(root, 'whisper.cjs');
  await writeFile(whisperBin, fixtureWhisper, { mode: 0o700 });
  const whisperModel = join(root, 'ggml-small.bin');
  await writeFile(whisperModel, 'fake-whisper-model');
  const audit = join(root, 'synthesis.log');

  const env = {
    ...process.env,
    V13_VOICE_LOG: audit,
    [ENV_LOCK_FILE]: join(root, 'host.lock'),
    [ENV_LOCK_STATE_DIR]: join(root, 'lock-state'),
    ...extraEnv,
  };

  const writeConfig = async (overrides = {}) => {
    const cfg = {
      schemaVersion: 1,
      paths: { templateDirs: [packsDir] },
      tools: {
        ...(browser && { browserBin: browser }),
        ...(captions.mode === 'word' && { whisperBin }),
        ...(overrides.tools ?? {}),
      },
      captions: captions.mode === 'word'
        ? { mode: 'word', language: 'vi', modelPath: whisperModel }
        : captions,
      ...(render || overrides.render ? { render: overrides.render ?? render } : {}),
      ...(aiBaseUrl ? {
        ai: {
          active: 'demo',
          profiles: {
            demo: {
              transport: 'ai-cli-wrapper',
              baseUrl: aiBaseUrl,
              workspaceId: 'v13-ws',
              provider: 'demo',
            },
          },
        },
      } : {}),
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
    };
    await writeFile(join(root, 'contentkit.yaml'), stringify(cfg));
  };

  await writeConfig();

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
    apiPack: join(packsDir, 'frame-chibi-api'),
    abPack: join(packsDir, 'frame-compare-a-b'),
    exports: join(root, 'exports'),
    runs: join(root, 'data/runs'),
    audit,
    env,
    writeConfig,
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
  ], { encoding: 'buffer', maxBuffer: width * height * 3 + 65536 });
  assert.equal(stdout.length, width * height * 3, `Expected exact RGB frame buffer for frame ${frameIndex}`);
  return stdout;
}

function sampleRegionRgb(rgb, width, x0, y0, w, h) {
  let r = 0; let g = 0; let b = 0; let count = 0;
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      const idx = (y * width + x) * 3;
      r += rgb[idx];
      g += rgb[idx + 1];
      b += rgb[idx + 2];
      count += 1;
    }
  }
  return [Math.round(r / count), Math.round(g / count), Math.round(b / count)];
}

function countAccentPixels(rgb, width, x0, y0, w, h, accentRgb, tolerance = 55) {
  let hits = 0;
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      const idx = (y * width + x) * 3;
      const diff = Math.max(
        Math.abs(rgb[idx] - accentRgb[0]),
        Math.abs(rgb[idx + 1] - accentRgb[1]),
        Math.abs(rgb[idx + 2] - accentRgb[2]),
      );
      if (diff <= tolerance) hits += 1;
    }
  }
  return hits;
}

function meanRegionDiff(rgbA, rgbB, width, x0, y0, w, h) {
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      const idx = (y * width + x) * 3;
      sum += Math.abs(rgbA[idx] - rgbB[idx]) + Math.abs(rgbA[idx + 1] - rgbB[idx + 1]) + Math.abs(rgbA[idx + 2] - rgbB[idx + 2]);
      count += 3;
    }
  }
  return sum / count;
}

test('V13 schema, pose normalization, audio segment alignment and safe geometry contracts', async () => {
  const chibiPromptSchema = promptSchema('frame-plan/v1', { chibi: true });
  assert.ok(chibiPromptSchema.properties.scenes.items.required.includes('chibi'));
  assert.ok(chibiPromptSchema.properties.scenes.items.properties.chibi);

  const plainPromptSchema = promptSchema('frame-plan/v1', { chibi: false });
  assert.equal(plainPromptSchema.properties.scenes.items.properties.chibi, undefined);
  assert.ok(!plainPromptSchema.properties.scenes.items.required.includes('chibi'));

  assert.equal(normalizeChibiPose('neutral'), 'neutral');
  assert.equal(normalizeChibiPose('point-right'), 'point-right');
  assert.equal(normalizeChibiPose('point_right'), 'point-right');
  assert.equal(normalizeChibiPose('point-left'), 'point-left');
  assert.equal(normalizeChibiPose('point_left'), 'point-left');

  // Verify word-cue alignment matches exact frame (0 frame drift)
  const timing = {
    fps: 30,
    sampleRate: 48000,
    totalFrames: 120,
    scenes: [{ sceneId: 'compare', startSample: 24000, endSample: 168000 }],
  };
  const scenes = [{
    id: 'compare',
    narration: 'Cùng giải một bài toán. React linh hoạt. Svelte nhẹ hơn.',
    page: 'compare',
    chibi: {
      segments: [
        { pose: 'neutral', text: 'Cùng giải một bài toán.' },
        { pose: 'point_left', text: 'React linh hoạt.', highlight: { targetId: 'card-a' } },
        { pose: 'point_right', text: 'Svelte nhẹ hơn.', highlight: { targetId: 'card-b' } },
      ],
    },
  }];
  const [win] = frameWindows(scenes, timing);
  const cues = [
    { sceneId: 'compare', startSample: 24000, endSample: 60000, text: 'Cùng giải một bài toán.' },
    { sceneId: 'compare', startSample: 72000, endSample: 112000, text: 'React linh hoạt.' },
    { sceneId: 'compare', startSample: 120000, endSample: 168000, text: 'Svelte nhẹ hơn.' },
  ];
  const segments = resolveChibiSegmentsForWindow(win, cues, timing);
  assert.equal(segments.length, 3);
  assert.equal(segments[0].startFrame, 0);
  assert.equal(segments[1].startFrame, Math.round(72000 * 30 / 48000)); // frame 45
  assert.equal(segments[2].startFrame, Math.round(120000 * 30 / 48000)); // frame 75
  assert.equal(segments[1].pose, 'point-left');
  assert.equal(segments[1].highlight.targetId, 'card-a');
  assert.equal(segments[2].pose, 'point-right');
  assert.equal(segments[2].highlight.targetId, 'card-b');

  // Verify simultaneous pose & highlight switch at exact frame boundary
  const beforeA = frameChibiStateAt(44, win, cues, timing);
  const atA = frameChibiStateAt(45, win, cues, timing);
  assert.equal(beforeA.pose, 'neutral');
  assert.equal(beforeA.highlight, null);
  assert.equal(atA.pose, 'point-left');
  assert.equal(atA.highlight.targetId, 'card-a');

  // Verify safe geometry for both placements (no overlap with cards or captions)
  const leftGeo = chibiLayoutGeometry({ placement: 'left', heightPx: 450 }, 1080, 1920);
  assert.ok(leftGeo.left + leftGeo.width < 400, 'Left chibi must leave horizontal gap before beat cards at x=400');
  assert.ok(leftGeo.top + leftGeo.height < 1400, 'Left chibi must stay well above caption safe zone');

  const abGeo = chibiLayoutGeometry({ placement: 'bottom-center', heightPx: 360, bottomPx: 540 }, 1080, 1920);
  assert.ok(abGeo.top > 920, 'Bottom-center chibi must stay below explainer callout (y=920)');
  assert.ok(abGeo.top + abGeo.height <= 1380, 'Bottom-center chibi must stay above caption safe zone (y>=1440)');
});

test('V13-A01: generate and run 3-beat API flow via gateway fixture keeps one example and highlights each beat in order', async (t) => {
  const browser = await findBrowser(process.env);
  const apiPlan = await jsonFile(join(fixtureRoot, 'frame-chibi-api', 'plan.json'));
  let receivedPrompt = '';
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/runs' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      receivedPrompt = body.prompt ?? '';
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ run_id: 'v13-a01-gw', provider: 'demo', text: JSON.stringify(apiPlan) }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const p = await createProject(t, { browser, aiBaseUrl: baseUrl });

  // 1. generate with gateway fixture
  const generated = await succeeded(p.start([
    'generate',
    '--template', 'frame-chibi-api',
    '--text', 'Biên bản họp meeting.txt có dòng: tuần này nhóm cần chốt lịch và gửi bản nháp.',
  ]).result);
  assert.ok(generated.runId);
  assert.ok(receivedPrompt.includes('beat-input'));
  assert.ok(receivedPrompt.includes('beat-send'));
  assert.ok(receivedPrompt.includes('beat-result'));
  assert.ok(receivedPrompt.includes('point-right'));

  const committedPlan = await jsonFile(join(p.runs, generated.runId, 'generation', 'plan.json'));
  assert.equal(committedPlan.scenes.length, 3);
  assert.deepEqual(committedPlan.scenes.map((s) => s.chibi.pose), ['neutral', 'point-right', 'neutral']);
  assert.deepEqual(committedPlan.scenes.map((s) => s.chibi.highlight.targetId), ['beat-input', 'beat-send', 'beat-result']);
  assert.ok(committedPlan.scenes[1].narration.includes('body.text'));

  // 2. run end-to-end (generate + render + export V1 artifact)
  const run = await succeeded(p.start([
    'run',
    '--template', 'frame-chibi-api',
    '--text', 'Biên bản họp meeting.txt gửi qua body.text tới POST /summary.',
  ]).result);
  const state = await jsonFile(join(p.runs, run.runId, 'run.json'));
  assert.equal(state.video.state, 'completed');
  const validated = await validatePublishedArtifact({
    exportRoot: p.exports,
    manifestPath: state.video.manifestPath,
    expectedRunId: run.runId,
  });
  assert.equal(validated.manifest.templateId, 'frame-chibi-api');

  const timing = await jsonFile(join(state.video.checkpoints.voice.dir, 'timing.json'));
  const windows = frameWindows(committedPlan.scenes, timing);
  assert.equal(windows.length, 3);

  // Sample top border band of each beat card in 720x1280 coordinates (scale = 2/3):
  // beat-input: y=290*2/3 = 193, beat-send: y=610*2/3 = 407, beat-result: y=930*2/3 = 620
  const accentRgb = [0x89, 0xea, 0xd1];
  const f1 = await captureFrame(validated.videoPath, Math.floor((windows[0].startFrame + windows[0].endFrame) / 2));
  const f2 = await captureFrame(validated.videoPath, Math.floor((windows[1].startFrame + windows[1].endFrame) / 2));
  const f3 = await captureFrame(validated.videoPath, Math.floor((windows[2].startFrame + windows[2].endFrame) / 2));

  assert.ok(countAccentPixels(f1, 720, 340, 188, 120, 12, accentRgb) > 80, 'Beat 1 should highlight #beat-input');
  assert.equal(countAccentPixels(f1, 720, 340, 402, 120, 12, accentRgb), 0, 'Beat 1 should not highlight #beat-send');
  assert.ok(countAccentPixels(f2, 720, 340, 402, 120, 12, accentRgb) > 80, 'Beat 2 should highlight #beat-send');
  assert.equal(countAccentPixels(f2, 720, 340, 615, 120, 12, accentRgb), 0, 'Beat 2 should not highlight #beat-result');
  assert.ok(countAccentPixels(f3, 720, 340, 615, 120, 12, accentRgb) > 80, 'Beat 3 should highlight #beat-result');
});

test('V13-A02: A/B compare fixture switches 3 poses and card highlights on exact measured audio frames within safe bounds', async (t) => {
  const browser = await findBrowser(process.env);
  const p = await createProject(t, {
    browser,
    captions: { mode: 'word', language: 'vi' },
    extraEnv: { V13_SPEECH_DURATION: '3.6' },
  });

  const run = await succeeded(p.start([
    'render',
    '--template', 'frame-compare-a-b',
    '--plan', join(p.abPack, 'plan.json'),
  ]).result);
  const state = await jsonFile(join(p.runs, run.runId, 'run.json'));
  assert.equal(state.video.state, 'completed');

  const timing = await jsonFile(join(state.video.checkpoints.voice.dir, 'timing.json'));
  const captions = await jsonFile(join(state.video.checkpoints.captions.dir, 'captions.json'));
  const plan = await jsonFile(join(p.abPack, 'plan.json'));
  const [win] = frameWindows(plan.scenes, timing);
  const segments = resolveChibiSegmentsForWindow(win, captions.cues, timing);
  assert.equal(segments.length, 4);
  assert.deepEqual(segments.map((s) => s.pose), ['neutral', 'point-left', 'point-right', 'neutral']);

  // Verify each switchFrame is within <= 1 frame of the measured word cue startSample
  const reactCue = captions.cues.find((c) => c.text === 'React');
  const svelteCue = captions.cues.find((c) => c.text === 'Svelte');
  const luaCue = captions.cues.find((c) => c.text === 'Lựa');
  assert.ok(reactCue && svelteCue && luaCue);
  const expectedA = Math.round(reactCue.startSample * timing.fps / timing.sampleRate);
  const expectedB = Math.round(svelteCue.startSample * timing.fps / timing.sampleRate);
  const expectedN = Math.round(luaCue.startSample * timing.fps / timing.sampleRate);
  assert.ok(Math.abs(segments[1].startFrame - expectedA) <= 1, 'A switch drift > 1 frame');
  assert.ok(Math.abs(segments[2].startFrame - expectedB) <= 1, 'B switch drift > 1 frame');
  assert.ok(Math.abs(segments[3].startFrame - expectedN) <= 1, 'Final neutral switch drift > 1 frame');

  // Capture frames immediately before and immediately at each switch frame
  // In 720x1280 (scale = 2/3):
  // #card-a top border: x=56..524 -> 37..349, y=250 -> 167
  // #card-b top border: x=556..1024 -> 371..683, y=250 -> 167
  // Chibi box: x=420..660 -> 280..440, y=1020..1380 -> 680..920
  const accentRgb = [0x00, 0xf5, 0xd4];

  const beforeA = await captureFrame(state.video.output, segments[1].startFrame - 1);
  const atA = await captureFrame(state.video.output, segments[1].startFrame);
  assert.equal(countAccentPixels(beforeA, 720, 120, 162, 120, 12, accentRgb), 0, 'card-a must not be accented before A cue');
  assert.ok(countAccentPixels(atA, 720, 120, 162, 120, 12, accentRgb) > 80, 'card-a must be accented right at A cue');
  assert.ok(meanRegionDiff(beforeA, atA, 720, 280, 680, 160, 240) > 4, 'chibi pose must switch on the exact same frame as card-a');

  const beforeB = await captureFrame(state.video.output, segments[2].startFrame - 1);
  const atB = await captureFrame(state.video.output, segments[2].startFrame);
  assert.equal(countAccentPixels(beforeB, 720, 450, 162, 120, 12, accentRgb), 0, 'card-b must not be accented before B cue');
  assert.ok(countAccentPixels(atB, 720, 450, 162, 120, 12, accentRgb) > 80, 'card-b must be accented right at B cue');
  assert.ok(meanRegionDiff(beforeB, atB, 720, 280, 680, 160, 240) > 4, 'chibi pose must switch on the exact same frame as card-b');

  const beforeN = await captureFrame(state.video.output, segments[3].startFrame - 1);
  const atN = await captureFrame(state.video.output, segments[3].startFrame);
  assert.ok(countAccentPixels(beforeN, 720, 450, 162, 120, 12, accentRgb) > 80, 'card-b should still be accented before final neutral');
  assert.equal(countAccentPixels(atN, 720, 450, 162, 120, 12, accentRgb), 0, 'card-b highlight must clear right at final neutral');
  assert.ok(meanRegionDiff(beforeN, atN, 720, 280, 680, 160, 240) > 4, 'chibi pose must return to neutral on the exact same frame');
});

test('V13-A03: missing pose asset or invalid highlight target fails preflight before opening browser with zero published artifacts', async (t) => {
  const p = await createProject(t);
  const browserLog = join(p.root, 'browser-invoked.log');
  const fakeBrowser = join(p.root, 'fake-browser.cjs');
  await writeFile(fakeBrowser, `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
appendFileSync(${JSON.stringify(browserLog)}, 'opened\\n');
process.exit(99);
`, { mode: 0o700 });
  await p.writeConfig({ tools: { browserBin: fakeBrowser } });

  // Case 1: Plan requests point-left on 2-pose pack (frame-chibi-api lacks pointLeftAssetId)
  const badPosePlan = await jsonFile(join(p.apiPack, 'plan.json'));
  badPosePlan.scenes[1].chibi.pose = 'point-left';
  const badPosePath = join(p.root, 'bad-pose-plan.json');
  await writeFile(badPosePath, JSON.stringify(badPosePlan));
  const res1 = await p.start(['render', '--template', 'frame-chibi-api', '--plan', badPosePath]).result;
  assert.notEqual(res1.code, 0);
  assert.equal(res1.output.ok, false);
  assert.match(res1.output.error.message, /pointLeftAssetId/i);

  // Case 2: Plan references highlight targetId not present in snapshot HTML
  const badTargetPlan = await jsonFile(join(p.apiPack, 'plan.json'));
  badTargetPlan.scenes[0].chibi.highlight = { targetId: 'missing-card' };
  const badTargetPath = join(p.root, 'bad-target-plan.json');
  await writeFile(badTargetPath, JSON.stringify(badTargetPlan));
  const res2 = await p.start(['render', '--template', 'frame-chibi-api', '--plan', badTargetPath]).result;
  assert.notEqual(res2.code, 0);
  assert.equal(res2.output.ok, false);
  assert.match(res2.output.error.message, /missing-card/);

  // Case 3: Pack itself is missing a declared pose asset file
  const brokenPack = join(p.root, 'broken-pack');
  await cp(p.apiPack, brokenPack, { recursive: true });
  await rm(join(brokenPack, 'assets', 'chibi-point-right.webp'));
  await assert.rejects(() => resolveTemplate(brokenPack), /pointRightAssetId/i);
  const res3 = await p.start(['render', '--template-path', brokenPack, '--plan', join(p.apiPack, 'plan.json')]).result;
  assert.notEqual(res3.code, 0);
  assert.equal(res3.output.ok, false);

  // Browser was NEVER invoked and zero artifacts were published
  await assert.rejects(() => readFile(browserLog, 'utf8'), { code: 'ENOENT' });
  const manifests = await listCommittedManifests(p.exports);
  assert.equal(manifests.length, 0);
});

test('V13-A04: cancel during render, resume from checkpoints, then palette-only rerender reuses voice and captions', async (t) => {
  const realBrowser = await findBrowser(process.env);
  const p = await createProject(t, { browser: realBrowser });

  // Wrap browser to signal when Chromium starts and stall until SIGTERM
  const marker = join(p.root, 'browser-started.txt');
  const stallBrowser = join(p.root, 'stall-browser.cjs');
  await writeFile(stallBrowser, `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
writeFileSync(${JSON.stringify(marker)}, 'started');
setInterval(() => {}, 1000);
`, { mode: 0o700 });
  await p.writeConfig({ tools: { browserBin: stallBrowser } });

  const first = p.start(['render', '--template', 'frame-chibi-api', '--plan', join(p.apiPack, 'plan.json')]);
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      await readFile(marker, 'utf8');
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  first.child.kill('SIGTERM');
  const cancelled = await first.result;
  assert.notEqual(cancelled.code, 0);
  const runDirs = (await readdir(p.runs)).filter((name) => !name.startsWith('.'));
  assert.equal(runDirs.length, 1);
  const runId = runDirs[0];

  // Verify voice synthesized exactly once and zero artifacts published yet
  const synthLines1 = (await readFile(p.audit, 'utf8')).trim().split('\n').filter(Boolean);
  assert.equal(synthLines1.length, 1);
  assert.equal((await listCommittedManifests(p.exports)).length, 0);

  // Swap stallBrowser to exec realBrowser so resume uses the recorded browserBin path
  await writeFile(stallBrowser, `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const r = spawnSync(${JSON.stringify(realBrowser)}, process.argv.slice(2), { stdio: 'inherit' });
process.exit(r.status ?? 1);
`, { mode: 0o700 });

  await succeeded(p.start(['resume', '--run-id', runId]).result);
  const resumed = await jsonFile(join(p.runs, runId, 'run.json'));
  assert.equal(resumed.video.state, 'completed');
  const v1 = await validatePublishedArtifact({
    exportRoot: p.exports,
    manifestPath: resumed.video.manifestPath,
    expectedRunId: runId,
  });
  assert.equal(v1.manifest.templateId, 'frame-chibi-api');
  assert.equal((await readFile(p.audit, 'utf8')).trim().split('\n').filter(Boolean).length, 1, 'Resume must reuse voice checkpoint');

  const timing1 = await readFile(join(resumed.video.checkpoints.voice.dir, 'timing.json'), 'utf8');
  const captions1 = await readFile(join(resumed.video.checkpoints.captions.dir, 'captions.json'), 'utf8');
  const frameBefore = await captureFrame(v1.videoPath, 20);
  const bgBefore = sampleRegionRgb(frameBefore, 720, 10, 10, 20, 20);

  // Now change ONLY palette (render.background + render.accent) and call render --run-id
  await p.writeConfig({
    tools: { browserBin: realBrowser },
    render: { background: '#2b1038', accent: '#ffb703' },
  });
  await succeeded(p.start(['render', '--run-id', runId]).result);
  const rerendered = await jsonFile(join(p.runs, runId, 'run.json'));
  assert.equal(rerendered.video.state, 'completed');
  assert.notEqual(rerendered.video.sha256, resumed.video.sha256, 'Palette change must produce a new render');

  // Voice & captions checkpoints MUST be reused (still only 1 synthesis call!)
  assert.equal((await readFile(p.audit, 'utf8')).trim().split('\n').filter(Boolean).length, 1, 'Palette-only rerender must reuse voice');
  const timing2 = await readFile(join(rerendered.video.checkpoints.voice.dir, 'timing.json'), 'utf8');
  const captions2 = await readFile(join(rerendered.video.checkpoints.captions.dir, 'captions.json'), 'utf8');
  assert.equal(timing2, timing1);
  assert.equal(captions2, captions1);

  // Verify new palette visibly rendered (#2b1038 = [43, 16, 56])
  const v2 = await validatePublishedArtifact({
    exportRoot: p.exports,
    manifestPath: rerendered.video.manifestPath,
    expectedRunId: runId,
  });
  const frameAfter = await captureFrame(v2.videoPath, 20);
  const bgAfter = sampleRegionRgb(frameAfter, 720, 10, 10, 20, 20);
  const rgbDiff = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
  assert.ok(rgbDiff(bgBefore, [0x16, 0x34, 0x53]) < 25, `Initial bg should be #163453, got ${bgBefore}`);
  assert.ok(rgbDiff(bgAfter, [0x2b, 0x10, 0x38]) < 25, `Rerendered bg should be #2b1038, got ${bgAfter}`);
});

test('V13-A05: installed tarball renders built-in frame-chibi outside checkout with valid MP4 and V1 sidecar', async (t) => {
  const browser = await findBrowser(process.env);
  const work = await mkdtemp(join(tmpdir(), 'contentkit-v13-pack-'));
  t.after(() => rm(work, { recursive: true, force: true }));

  const { stdout } = await exec(process.execPath, [join(repoRoot, 'scripts/pack-release.mjs'), work], { cwd: work });
  const [tarball] = JSON.parse(stdout);
  const files = new Set(tarball.files.map(({ path }) => path));
  for (const required of [
    'templates/frame-chibi/template.yaml',
    'templates/frame-chibi/script-prompt.md',
    'templates/frame-chibi/assets/api-flow.html',
    'templates/frame-chibi/assets/chibi-neutral.webp',
    'templates/frame-chibi/assets/chibi-point-right.webp',
    'templates/frame-chibi/examples/plan.json',
  ]) {
    assert.ok(files.has(required), `Tarball missing ${required}`);
  }

  const installed = join(work, 'installed');
  await mkdir(installed);
  await exec('tar', ['-xzf', join(work, tarball.filename), '--strip-components=1', '-C', installed], { cwd: work });
  await symlink(join(repoRoot, 'node_modules'), join(installed, 'node_modules'));

  const projectDir = join(work, 'project');
  await mkdir(projectDir);
  const pythonBin = join(work, 'voice.cjs');
  await writeFile(pythonBin, fixtureSpeech, { mode: 0o700 });
  await writeFile(join(projectDir, 'contentkit.yaml'), stringify({
    schemaVersion: 1,
    tools: { browserBin: browser },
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

  const env = {
    ...process.env,
    [ENV_LOCK_FILE]: join(work, 'host.lock'),
    [ENV_LOCK_STATE_DIR]: join(work, 'lock-state'),
  };
  const { stdout: renderOut } = await exec(
    process.execPath,
    [
      join(installed, 'src', 'app', 'cli.mjs'),
      'render',
      '--config', join(projectDir, 'contentkit.yaml'),
      '--template', 'frame-chibi',
      '--plan', join(installed, 'templates', 'frame-chibi', 'examples', 'plan.json'),
      '--json',
    ],
    { cwd: projectDir, env },
  );
  const parsed = validate('command-result/v1', JSON.parse(renderOut));
  assert.equal(parsed.ok, true);
  const state = await jsonFile(join(projectDir, 'data', 'runs', parsed.data.runId, 'run.json'));
  assert.equal(state.video.state, 'completed');
  const validated = await validatePublishedArtifact({
    exportRoot: join(projectDir, 'exports'),
    manifestPath: state.video.manifestPath,
    expectedRunId: parsed.data.runId,
  });
  assert.equal(validated.manifest.templateId, 'frame-chibi');
  assert.equal(validated.manifest.media.width, 1080);
  assert.equal(validated.manifest.media.height, 1920);
  assert.equal(validated.manifest.media.fps, 30);

  // Also verify built-in template resolves cleanly inside checkout
  const resolved = await resolveTemplate(builtInFrameChibi);
  assert.equal(resolved.manifest.id, 'frame-chibi');
  assert.equal(resolved.examples.length, 1);
});

// ---------------------------------------------------------------------------
// Task 3.3: Chibi in the presenter band for frame-ai pages (repo-frame).
const visualFixture = fileURLToPath(new URL('../fixtures/visual/mattpocock-skills/', import.meta.url));
const templatesRoot = fileURLToPath(new URL('../templates/', import.meta.url));
const fixturePage = (id) => readFile(join(visualFixture, 'frame-pages', `${id}.html`), 'utf8');

test('frame-ai with Chibi: the audit rejects a page that reaches into the presenter band and the HTML prompt reserves it', async () => {
  const { resolveTemplate } = await import('../src/services/template.mjs');
  const { assembleFrameHtmlPrompt, validateFrameHtml } = await import('../src/services/media/frame-ai.mjs');
  const template = await resolveTemplate(join(templatesRoot, 'repo-frame'));
  const browserExecutable = await findBrowser(process.env);
  const frame = { id: 'skill-workflow', role: 'mechanism', layout: 'steps', brief: 'Frame skill-workflow: các bước.', narration: 'Các bước.' };
  const clean = await fixturePage('skill-workflow');
  assert.deepEqual(await validateFrameHtml(clean, template, frame, { audit: { browserExecutable, chibi: true } }), []);
  const crowded = clean.replace('</main>', '<p id="band-note" style="position:absolute;left:300px;top:1600px;font-size:40px">Ghi chú trong dải presenter</p></main>');
  assert.deepEqual(await validateFrameHtml(crowded, template, frame, { audit: { browserExecutable, chibi: false } }), []);
  const errors = await validateFrameHtml(crowded, template, frame, { audit: { browserExecutable, chibi: true } });
  assert.deepEqual(errors, ['band-note: overlaps-presenter-band ("Ghi chú trong dải presenter")']);
  const { prompt } = assembleFrameHtmlPrompt(template, frame, { chibi: true });
  assert.match(prompt, /## PRESENTER\nChibi is on\. The presenter band y ≥ 1536 of the 1080×1920 frame/u);
  assert.match(prompt, /unique lowercase id/u);
  assert.match(prompt, /data-presenter-target/u);
  assert.doesNotMatch(assembleFrameHtmlPrompt(template, frame).prompt, /## PRESENTER/u);
  // A pack that declares no Chibi placement stands Chibi in the presenter zone; a declared placement stays.
  const { PRESENTER_ZONE } = await import('../src/services/media/presenter-zone.mjs');
  const zoned = chibiLayoutGeometry({}, 1080, 1920, PRESENTER_ZONE);
  assert.deepEqual([zoned.placement, zoned.left, zoned.top, zoned.width, zoned.height], ['presenter-zone', 24, 1550, 240, 360]);
  assert.equal(chibiLayoutGeometry({ placement: 'left', heightPx: 450 }, 1080, 1920, PRESENTER_ZONE).placement, 'left');
});

async function renderRepoFrame(t, { frames, pages, chibi, env }) {
  const { renderSlidePlan } = await import('./support/slide-render.mjs');
  const config = JSON.parse(await readFile(join(visualFixture, 'frame.legacy.json'), 'utf8'));
  const chosen = frames.map((id) => config.frames.find((frame) => frame.id === id));
  return renderSlidePlan(t, {
    // Captions off: the page above the band is compared; with Chibi the caption moves into the band.
    plan: { ...config, captions: { enabled: false }, frames: chosen, pages }, template: 'repo-frame',
    sceneSeconds: Object.fromEntries(frames.map((id) => [id, 2])), env,
    ...(chibi && {
      setup: async (_pack, root) => {
        await cp(join(templatesRoot, 'repo-frame', 'assets', 'chibi-neutral.webp'), join(root, 'neutral.webp'));
        await cp(join(templatesRoot, 'repo-frame', 'assets', 'chibi-point-right.webp'), join(root, 'point-right.webp'));
        await writeFile(join(root, 'chibi.json'), JSON.stringify({ name: 'Chibi kiểm thử', poses: { neutral: 'neutral.webp', 'point-right': 'point-right.webp' } }));
      },
      args: ['--chibi', 'true', '--chibi-profile', 'chibi.json'],
    }),
  });
}

async function cropAbove(file, out, height = 1536) {
  await exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', file, '-vf', `crop=1080:${height}:0:0`, out]);
  return out;
}

test('frame-ai with Chibi: y<1536 matches the render without Chibi, the arrow ends in the measured target, hidden or off-frame targets stay neutral', { timeout: 900_000 }, async (t) => {
  const { extractFrames, ssim } = await import('./support/visual.mjs');
  const frames = ['repo-intro', 'skill-workflow', 'takeaway'];
  const pages = Object.fromEntries(await Promise.all(frames.map(async (id) => [id, await fixturePage(id)])));
  // The step the narration is about, and a target the page hides: the pose falls back to neutral.
  pages['skill-workflow'] = pages['skill-workflow'].replace('<li id="step-2"', '<li id="step-2" data-presenter-target');
  pages.takeaway = pages.takeaway.replace('</main>', '<p id="gone" data-presenter-target style="display:none">Ẩn</p></main>');
  // Task 5.2: a target left of the frame at the measured time (e.g. before a slide-in entrance) also leaves Chibi neutral.
  pages['repo-intro'] = pages['repo-intro'].replace('</main>',
    '<p id="away" data-presenter-target style="position:absolute;left:-900px;top:400px;margin:0;font-size:40px">Ngoài khung</p></main>');
  assert.match(pages['skill-workflow'], /id="step-2" data-presenter-target/u);
  const probe = join(await mkdtemp(join(tmpdir(), 'contentkit-frame-probe-')), 'probe.jsonl');
  t.after(() => rm(join(probe, '..'), { recursive: true, force: true }));
  const plain = await renderRepoFrame(t, { frames, pages, chibi: false });
  assert.equal(plain.code, 0, JSON.stringify(plain.output) + plain.stderr);
  const withChibi = await renderRepoFrame(t, { frames, pages, chibi: true, env: { CONTENTKIT_RENDER_PROBE: probe } });
  assert.equal(withChibi.code, 0, JSON.stringify(withChibi.output) + withChibi.stderr);
  const plan = JSON.parse(await readFile(join(withChibi.root, 'data/runs', withChibi.state.id, 'generation', 'plan.json'), 'utf8'));
  assert.deepEqual(plan.scenes.map(({ chibi }) => chibi), [
    { pose: 'point-right', highlight: { targetId: 'away' } }, { pose: 'point-right', highlight: { targetId: 'step-2' } },
    { pose: 'point-right', highlight: { targetId: 'gone' } },
  ]);
  const middles = [45, 105, 165];
  const dir = process.env.CONTENTKIT_VISUAL_OUT ?? await mkdtemp(join(tmpdir(), 'contentkit-frame-chibi-'));
  if (!process.env.CONTENTKIT_VISUAL_OUT) t.after(() => rm(dir, { recursive: true, force: true }));
  const a = await extractFrames(plain.video, middles, join(dir, 'plain'));
  const b = await extractFrames(withChibi.video, middles, join(dir, 'chibi'));
  for (const [index, frame] of middles.entries()) {
    const score = await ssim(await cropAbove(a[index], join(dir, `plain-${frame}.png`)), await cropAbove(b[index], join(dir, `chibi-${frame}.png`)));
    t.diagnostic(`frame ${frame}: y<1536 ssim ${score.toFixed(4)}`);
    assert.ok(score >= 0.95, `frame ${frame}: y<1536 ssim ${score} < 0.95`);
  }
  const lines = (await readFile(probe, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter(({ presenter }) => presenter);
  const at = (frame) => lines.find((line) => line.frame === frame)?.presenter;
  const step = at(105);
  assert.equal(step.targetId, 'step-2');
  assert.ok(step.box && step.arrow, JSON.stringify(step));
  const { end } = step.arrow;
  assert.ok(end.x >= step.box.x && end.x <= step.box.x + step.box.width && end.y >= step.box.y && end.y <= step.box.y + step.box.height, JSON.stringify(step));
  const away = at(45);
  assert.equal(away.targetId, 'away');
  assert.deepEqual([away.box, away.arrow, away.pose], [null, null, 'neutral']);
  const hidden = at(165);
  assert.equal(hidden.targetId, 'gone');
  assert.deepEqual([hidden.box, hidden.arrow, hidden.pose], [null, null, 'neutral']);
});

test('frame-ai with Chibi: a page that reaches into the presenter band stops the render with layout_violation', { timeout: 300_000 }, async (t) => {
  const page = (await fixturePage('repo-intro')).replace('</main>', '<p id="band-note" style="position:absolute;left:300px;top:1600px;font-size:40px">Ghi chú</p></main>');
  const result = await renderRepoFrame(t, { frames: ['repo-intro'], pages: { 'repo-intro': page }, chibi: true });
  assert.notEqual(result.code, 0);
  assert.match(result.output.error.message, /layout_violation: Frame content reaches into the presenter band: repo-intro\/band-note/u);
});
