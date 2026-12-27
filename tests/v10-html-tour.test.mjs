import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import {
  acquireMediaHostLock, ENV_LOCK_FILE, ENV_LOCK_STATE_DIR, listCommittedManifests, mapLegacyTourPlan,
  resolveTemplate, validatePublishedArtifact,
} from '../src/app/index.mjs';
import { promptSchema, validate } from '../src/contracts/index.mjs';
import { findBrowser } from '../src/services/media/settings.mjs';
import { audioSamples } from '../src/services/media/voice.mjs';
import { validateTemplatePlan } from '../src/services/template.mjs';
import { tourCameraAtFrame, tourHighlightAtShot, tourShutterAtFrame, tourWindows } from '../runtime/tour-camera.mjs';
import { openBrowser } from '@remotion/renderer';
import { generatedTourPage } from '../src/services/media/generated-tour.mjs';
import { compileTourCss, injectTourDesign } from '../src/services/media/tour-design.mjs';
import { evenSceneSeconds, renderGeneratedTour } from './support/tour-render.mjs';
import { assertMatchesGolden, extractFrames, ssim } from './support/visual.mjs';
import { presenterArrow } from '../runtime/tour-presenter.mjs';
import { PRESENTER_ZONE } from '../src/services/media/presenter-zone.mjs';

const exec = promisify(execFile);
const fixture = fileURLToPath(new URL('../fixtures/v1/html-tour', import.meta.url));
const cli = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const plan = JSON.parse(await readFile(join(fixture, 'plan.json'), 'utf8'));
const chibiPack = fileURLToPath(new URL('../templates/html-tour-chibi/', import.meta.url));
const chibiPlan = JSON.parse(await readFile(join(chibiPack, 'examples/plan.json'), 'utf8'));
const baseline = JSON.parse(await readFile(join(fixture, 'baseline.json'), 'utf8'));
const legacyMapped = { ...plan, scenes: plan.scenes.map(({ caption, ...scene }) => scene) };

const fixtureSpeech = `#!/usr/bin/env node
const { readFileSync, appendFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) {
  console.log('vieneu-tour-fixture');
} else {
  const jobs = readFileSync(value('--test_list'), 'utf8').trim().split('\\n').map(JSON.parse);
  appendFileSync(process.env.TOUR_VOICE_LOG, 'synthesized\\n');
  for (const [index, { id }] of jobs.entries()) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
      'sine=frequency=' + (480 + 200 * index) + ':sample_rate=24000',
      '-t', index === 0 ? '0.4' : '0.5', join(value('--res_dir'), id + '.wav')]);
  }
}
`;

const shQuote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const jsonFile = async (file) => JSON.parse(await readFile(file, 'utf8'));

async function project(t, { gateway, browser } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-tour-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pack = join(root, 'pack');
  await cp(fixture, pack, { recursive: true });
  const pythonBin = join(root, 'voice.cjs');
  await writeFile(pythonBin, fixtureSpeech, { mode: 0o700 });
  const audit = join(root, 'synthesis.log');
  const env = {
    ...process.env, TOUR_VOICE_LOG: audit,
    [ENV_LOCK_FILE]: join(root, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(root, 'lock-state'),
  };
  await writeFile(join(root, 'contentkit.yaml'), stringify({
    schemaVersion: 1,
    ...(gateway && { ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: gateway, provider: 'codex', workspaceId: 'tour-fixture',
    } } } }),
    ...(browser && { tools: { browserBin: browser } }),
    captions: { mode: 'segment', language: 'vi' },
    tts: { defaultProfileByLanguage: { vi: 'fixture' }, profiles: { fixture: {
      engine: 'vieneu', language: 'vi', pythonBin, model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
      voice: { kind: 'model-default' },
    } } },
  }));
  function start(args) {
    const child = spawn(process.execPath, [cli, ...args, '--json'], {
      cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'],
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
  return { root, pack, start, audit, env, exports: join(root, 'exports'), runs: join(root, 'data/runs') };
}

async function succeeded(result) {
  const { code, output, stderr } = await result;
  assert.equal(code, 0, JSON.stringify(output) + '\n' + stderr);
  assert.equal(output.ok, true);
  return output.data;
}

async function gateway(t, responsePlan) {
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/catalog') {
      res.end(JSON.stringify({ entries: [{ workspace_id: 'tour-fixture', provider: 'codex', status: 'ready' }] }));
    } else {
      for await (const chunk of req) assert.ok(chunk.length);
      res.end(JSON.stringify({ run_id: 'tour-fixture', provider: 'codex', text: JSON.stringify(responsePlan) }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

function legacyPlan() {
  return {
    lang: 'vi', fps: 24, title: plan.metadata.title, htmlPage: 'contents/tour-grid.html',
    viewport: plan.scenes[0].viewport, fitPadding: 8, transitionMs: 250, kenBurns: true,
    tiktokMetadata: plan.metadata,
    segments: plan.scenes.map(({ id, narration, caption, group, motion, focus }) => ({
      id, narration, caption, scene: group, motion,
      focus: { selector: focus.selector, bbox: { x: focus.x, y: focus.y, w: focus.width, h: focus.height } },
    })),
  };
}

test('V10 validates assets, focus, viewport and legacy mapping before opening Chromium', async (t) => {
  const p = await project(t, { browser: join(tmpdir(), 'missing-tour-browser') });
  const template = await resolveTemplate(p.pack);
  const html = template.tourPages.get('tour-grid');
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /data:image\/png;base64/);
  assert.match(html, /data:font\/woff2;base64/);
  assert.deepEqual(mapLegacyTourPlan(legacyPlan(), template), legacyMapped);
  const brokenLegacy = legacyPlan();
  brokenLegacy.segments[0].focus.selector = '#absent';
  assert.throws(() => mapLegacyTourPlan(brokenLegacy, template), /must match one snapshot element/);
  brokenLegacy.segments[0].focus.fallbackSelector = '#first';
  assert.deepEqual(mapLegacyTourPlan(brokenLegacy, template), legacyMapped);
  brokenLegacy.htmlPage = 'https://example.invalid/tour-grid.html';
  assert.throws(() => mapLegacyTourPlan(brokenLegacy, template), /local HTML page/);
  const css = join(p.pack, 'assets/css/tour-theme.css');
  const initial = await readFile(css, 'utf8');
  await writeFile(css, initial + '\nmain { background: url("https://example.invalid/remote.png"); }\n');
  await assert.rejects(resolveTemplate(p.pack), /expected a relative snapshot asset/);
  await writeFile(css, initial);
  await rm(join(p.pack, 'assets/images/tour-mark.png'));
  const { code, output } = await p.start(['render', '--plan', 'pack/plan.json', '--template-path', 'pack']).result;
  assert.notEqual(code, 0);
  assert.match(output.error.message, /missing snapshot asset: images\/tour-mark.png/);
  assert.deepEqual(await listCommittedManifests(p.exports), []);
});

async function captureFrame(path, frame, { width = 180, height = 320 } = {}) {
  const { stdout } = await exec('ffmpeg', ['-nostdin', '-v', 'error', '-i', path, '-vf', `select=eq(n\\,${frame})`,
    '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-c:v', 'rawvideo', '-threads', '1', '-'],
  { encoding: 'buffer', maxBuffer: width * height * 3 + 8192 });
  assert.equal(stdout.length, width * height * 3);
  return stdout;
}

function rgbAt(frame, x, y, width = 180) {
  const start = (y * width + x) * 3;
  return Array.from(frame.subarray(start, start + 3));
}

function closeRgb(observed, expected, tolerance = 8) {
  assert.ok(observed.every((channel, index) => Math.abs(channel - expected[index]) <= tolerance),
    `expected RGB ${expected}, got ${observed}`);
}

test('HTML Tour chibi highlights stay inside the camera focus and require an opted-in pack', async () => {
  const template = await resolveTemplate(chibiPack);
  const normal = promptSchema('tour-plan/v1');
  const optedIn = promptSchema('tour-plan/v1', { chibi: true });
  assert.equal(normal.properties.scenes.items.properties.chibi, undefined);
  assert.ok(optedIn.properties.scenes.items.properties.chibi);
  assert.ok(optedIn.definitions.box);

  const invalid = structuredClone(chibiPlan);
  invalid.scenes[1].chibi.highlight.x = 0;
  assert.throws(() => validateTemplatePlan(template, invalid, 'plan'), /chibi\/highlight must stay within/);
  const renderer = { ...template.manifest.renderer };
  delete renderer.chibi;
  assert.throws(() => validateTemplatePlan({ ...template, manifest: { ...template.manifest, renderer } },
    chibiPlan, 'plan'), /requires template renderer\/chibi/);
});

test('HTML Tour chibi renders one stable snapshot with the active box following the narration', { timeout: 120_000 }, async (t) => {
  const baseUrl = await gateway(t, chibiPlan);
  const p = await project(t, { gateway: baseUrl });
  const run = await succeeded(p.start(['run', '--template', 'html-tour-chibi', '--text', 'Biên bản họp']).result);
  const state = await jsonFile(join(p.runs, run.runId, 'run.json'));
  const timing = await jsonFile(join(state.video.checkpoints.voice.dir, 'timing.json'));
  const dimensions = { width: 1080, height: 1920 };
  const windows = tourWindows(chibiPlan.scenes, timing);
  // The page covers the whole frame at its own scale; Chibi stands over it in the presenter band.
  const area = { left: 0, top: 0, ...dimensions };
  const transforms = [];
  for (const [index, scene] of windows.entries()) {
    const frame = scene.startFrame + 2;
    const shot = tourCameraAtFrame(frame, windows, chibiPlan.camera, dimensions);
    assert.equal(shot.scene.id, scene.id);
    transforms.push([shot.scale, shot.x, shot.y]);
    const pixels = await captureFrame(state.video.output, frame, dimensions);
    for (const [targetIndex, target] of windows.entries()) {
      const box = tourHighlightAtShot(shot, target.chibi.highlight, area);
      const x = Math.round(box.left + box.width * 0.7);
      // The active box carries the accent border; elsewhere sample inside the card, past its 2px page border.
      const y = Math.round(box.top + (index === targetIndex ? 2 : 10));
      const expected = index === targetIndex ? [137, 234, 209] : [255, 254, 250];
      closeRgb(rgbAt(pixels, x, y, dimensions.width), expected, 18);
    }
  }
  assert.equal(new Set(transforms.map((transform) => JSON.stringify(transform))).size, 1);
});

test('Slide and Frame render the repository storyboard with a custom Chibi profile and an outro',
  { timeout: 180_000 }, async (t) => {
    const p = await project(t);
    const storyboard = {
      schemaVersion: 1, language: 'vi', narration: { language: 'vi' },
      metadata: { title: 'Demo GitHub Trending', description: 'Repo fixture', hashtags: ['#GitHub'] },
      scenes: [
        { id: 'repo', narration: 'Đây là kho demo dùng trong lượt thử.', layout: {
          kind: 'repo', heading: 'Demo HTML <script>', repository: 'org/demo', subheading: 'Một snapshot riêng.',
        } },
        { id: 'code', narration: 'Chạy lệnh được mô tả trong tài liệu.', layout: {
          kind: 'code', heading: 'Cài đặt', lines: ['npm install @org/demo'],
        } },
      ],
    };
    const planFile = join(p.root, 'repository.json');
    await writeFile(planFile, JSON.stringify(storyboard));
    const profilePath = join(p.root, 'custom-chibi.json');
    await cp(new URL('../templates/repo-tour/assets/chibi-neutral.webp', import.meta.url), join(p.root, 'neutral.webp'));
    await writeFile(profilePath, JSON.stringify({ name: 'Chibi kiểm thử', poses: { neutral: 'neutral.webp' } }));
    // repo-tour now writes an AI page from the repository source (v14), not this storyboard; repo-frame
    // draws per-frame pages (v11), here two frames of the mattpocock-skills legacy config with their pages.
    const visual = fileURLToPath(new URL('../fixtures/visual/mattpocock-skills/', import.meta.url));
    const config = JSON.parse(await readFile(join(visual, 'frame.legacy.json'), 'utf8'));
    const frames = [{ ...config.frames[0], id: 'repo-intro' }, { ...config.frames[4], id: 'install-claude' }];
    const framePlan = join(p.root, 'frames.json');
    await writeFile(framePlan, JSON.stringify({ ...config, frames, pages: Object.fromEntries(await Promise.all(frames.map(async ({ id }) =>
      [id, await readFile(join(visual, 'frame-pages', `${id}.html`), 'utf8')]))) }));
    for (const [id, composition, planPath, sceneIds] of [['repo-card', 'editorial-slides', planFile, ['repo', 'code']],
      ['repo-frame', 'frame', framePlan, ['repo-intro', 'install-claude']]]) {
      const pack = join(p.root, id);
      await cp(new URL(`../templates/${id}/`, import.meta.url), pack, { recursive: true });
      const file = join(pack, 'template.yaml');
      const yaml = await readFile(file, 'utf8');
      await writeFile(file, yaml.replace('width: 1080', 'width: 360').replace('height: 1920', 'height: 640'));
      const result = await succeeded(p.start(['render', '--plan', planPath, '--template-path', pack,
        '--chibi', 'true', '--chibi-profile', profilePath]).result);
      const state = await jsonFile(join(p.runs, result.runId, 'run.json'));
      assert.equal(state.video.settings.renderer, composition);
      assert.equal(state.video.settings.chibiProfile.name, 'Chibi kiểm thử');
      assert.equal(state.video.media.outroApplied, true);
      assert.equal(state.video.media.hasAudio, true);
      const timing = await jsonFile(join(state.video.checkpoints.voice.dir, 'timing.json'));
      assert.deepEqual(timing.scenes.map(({ sceneId }) => sceneId), sceneIds);
      const first = await captureFrame(state.video.output, 5, { width: 360, height: 640 });
      const second = await captureFrame(state.video.output, 27, { width: 360, height: 640 });
      assert.notDeepEqual(first, second);
    }
  });

test('V10 renders the legacy camera and caption timeline with local HTML, font, image and WAV', { timeout: 120_000 }, async (t) => {
  const p = await project(t);
  const legacyPath = join(p.root, 'legacy.json');
  await writeFile(legacyPath, JSON.stringify(legacyPlan()));
  const run = await succeeded(p.start(['render', '--plan', legacyPath, '--template-path', 'pack']).result);
  const state = await jsonFile(join(p.runs, run.runId, 'run.json'));
  const { voice, captions } = state.video.checkpoints;
  const manifest = await validatePublishedArtifact({ exportRoot: p.exports, manifestPath: state.video.manifestPath });
  assert.equal(manifest.manifest.runId, run.runId);
  assert.equal(manifest.publishMeta.title, plan.metadata.title);
  assert.equal(manifest.manifest.media.fps, baseline.fps);
  assert.equal(state.video.media.width, 180);
  assert.equal(state.video.media.height, 320);
  assert.equal(state.video.media.videoCodec, 'h264');
  assert.equal(state.video.media.audioCodec, 'aac');
  assert.ok(Math.abs(state.video.media.audioSeconds - state.video.media.videoSeconds) <= baseline.audioSyncToleranceSeconds);
  assert.equal(state.video.media.sampleRate, baseline.sampleRate);
  const timing = await jsonFile(join(voice.dir, 'timing.json'));
  assert.equal(await audioSamples(join(voice.dir, 'audio.wav')), timing.totalSamples);
  const cueData = await jsonFile(join(captions.dir, 'captions.json'));
  assert.deepEqual(cueData.cues, timing.scenes.map((interval, i) => ({
    ...interval, text: plan.scenes[i].narration,
  })));
  const windows = tourWindows(plan.scenes, timing);
  const boundary = windows[1].startFrame;
  assert.ok(Math.abs(boundary - baseline.transitionFrame) <= baseline.frameTolerance);
  const frames = new Map();
  for (const expected of baseline.frames) {
    const frame = expected.frame === baseline.transitionFrame ? boundary : expected.frame;
    const { scene, scale, x: tx, y: ty } = tourCameraAtFrame(frame, windows, plan.camera, { width: 180, height: 320 });
    assert.equal(scene.id, expected.id);
    assert.deepEqual({ scale, tx, ty }, expected.transform);
    assert.equal(tourShutterAtFrame(frame, windows, plan.camera.transitionMs, baseline.fps), expected.shutter);
    const image = await captureFrame(state.video.output, frame);
    frames.set(expected.frame, image);
    const { x, y, channelTolerance } = baseline.pixelProbe;
    closeRgb(rgbAt(image, x, y), expected.rgb, channelTolerance);
  }
  const captionBand = (image) => image.subarray(280 * 180 * 3, 305 * 180 * 3);
  assert.notDeepEqual(captionBand(frames.get(4)), captionBand(frames.get(15)));

});

async function waitForMarker(path, result) {
  const finished = new AbortController();
  const exited = result.then(({ output, stderr }) => {
    throw new Error(`Render exited before Chromium start: ${JSON.stringify(output)}\n${stderr}`);
  }).finally(() => finished.abort());
  try {
    return await Promise.race([exited, (async () => {
      for (let i = 0; i < 800; i += 1) {
        try {
          const pid = (await readFile(path, 'utf8')).trim();
          if (pid) return pid;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        await delay(50, undefined, { signal: finished.signal });
      }
      throw new Error('Timed out waiting for Chromium start');
    })()]);
  } finally {
    finished.abort();
  }
}

test('V10 cancels Chromium, releases the host lock and resumes with committed voice and captions', { timeout: 120_000 }, async (t) => {
  const baseUrl = await gateway(t, plan);
  const markerRoot = await mkdtemp(join(tmpdir(), 'contentkit-tour-browser-'));
  t.after(() => rm(markerRoot, { recursive: true, force: true }));
  const marker = join(markerRoot, 'browser.pid');
  const onceMarker = join(markerRoot, 'once');
  const browser = await findBrowser(process.env);
  const wrapper = join(markerRoot, 'browser');
  await writeFile(wrapper, `#!/bin/sh
case " $* " in
  *--remote-debugging-port*)
    if [ ! -f ${shQuote(onceMarker)} ]; then
      : > ${shQuote(onceMarker)}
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
      echo "$chrome_pid" > ${shQuote(marker)}
      wait "$chrome_pid"
      exit $?
    fi
    ;;
esac
exec ${shQuote(browser)} "$@"
`, { mode: 0o700 });
  const p = await project(t, { gateway: baseUrl, browser: wrapper });
  const { child, result } = p.start(['run', '--text', 'Chuyến tham quan HTML', '--template-path', 'pack']);
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); });
  const pid = Number(await waitForMarker(marker, result));
  assert.ok(pid > 0);
  const [runId] = (await readdir(p.runs)).filter((name) => /^[a-f0-9-]{36}$/.test(name));
  const runDir = join(p.runs, runId);
  assert.equal((await jsonFile(join(runDir, 'run.json'))).video.state, 'render');
  child.kill('SIGTERM');
  const interrupted = await result;
  assert.notEqual(interrupted.code, 0);
  assert.equal((await jsonFile(join(runDir, 'run.json'))).video.state, 'cancelled');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  const before = (await readdir(join(runDir, 'media'))).sort();
  assert.equal(before.filter((name) => /^voice-/.test(name)).length, 1);
  assert.equal(before.filter((name) => /^captions-/.test(name)).length, 1);
  assert.ok(before.every((name) => !name.endsWith('.staging')));
  assert.deepEqual(await listCommittedManifests(p.exports), []);
  const lease = await acquireMediaHostLock({ jobId: 'fixture-competitor', ownerKind: 'render', env: p.env });
  await lease.release();
  await rm(p.pack, { recursive: true });
  await succeeded(p.start(['resume', '--run-id', runId]).result);
  assert.equal((await readFile(p.audit, 'utf8')).trim(), 'synthesized');
  const state = await jsonFile(join(runDir, 'run.json'));
  assert.ok(before.includes('voice-' + state.video.checkpoints.voice.key));
  const captions = state.video.checkpoints.captions;
  assert.ok(before.includes('captions-' + captions.key));
  assert.equal((await jsonFile(join(captions.dir, 'captions.json'))).cues[0].text, plan.scenes[0].caption);
  assert.equal((await listCommittedManifests(p.exports)).length, 1);
  await succeeded(p.start(['resume', '--run-id', runId]).result);
  assert.equal((await listCommittedManifests(p.exports)).length, 1);
});

const githubMark = '<svg class="w-48 h-48" viewBox="0 0 24 24" fill="currentColor" role="img" aria-label="GitHub">'
  + '<path d="M12 1C5.9 1 1 5.9 1 12c0 4.9 3.1 9 7.5 10.4.6.1.8-.2.8-.5v-2C6.2 20.5 5.5 18.6 5.5 18.6c-.5-1.3-1.2-1.6-1.2-1.6-1-.7.1-.7.1-.7 1.1.1 1.7 1.1 1.7 1.1 1 1.7 2.6 1.2 3.2.9.1-.7.4-1.2.7-1.5-2.4-.3-5-1.2-5-5.4 0-1.2.4-2.2 1.1-3-.1-.3-.5-1.4.1-2.9 0 0 .9-.3 3 1.1a10.4 10.4 0 0 1 5.5 0c2.1-1.4 3-1.1 3-1.1.6 1.5.2 2.6.1 2.9.7.8 1.1 1.8 1.1 3 0 4.2-2.6 5.2-5 5.4.4.3.7 1 .7 2v3c0 .3.2.6.8.5A11 11 0 0 0 23 12C23 5.9 18.1 1 12 1Z"/></svg>';

function designPage(extra = '') {
  return `<!DOCTYPE html><html lang="vi"><head><title>Thiết kế</title></head>
<body class="m-0 text-gray-200 antialiased"><main id="all-scenes" class="flex flex-col">
<section id="tile-1" data-tour-focus class="aspect-[9/16] w-[1080px] shrink-0 flex flex-col justify-center gap-10 px-16 pt-16 pb-96">
${githubMark}<span id="eyebrow" class="ds-eyebrow text-4xl">Vấn đề</span><h1 id="title" class="ds-title text-7xl">Bốn vấn đề thường gặp</h1>${extra}</section>
<section id="tile-2" data-tour-focus class="aspect-[9/16] w-[1080px] shrink-0 flex flex-col justify-center px-16 pb-96">
<p class="text-5xl">Đoạn thứ hai</p></section></main></body></html>`;
}

async function measureInChromium(t, html, probe) {
  const dir = await mkdtemp(join(tmpdir(), 'contentkit-tour-design-'));
  const browser = await openBrowser('chrome', { browserExecutable: await findBrowser(process.env) });
  t.after(async () => {
    await browser.close({ silent: true });
    await rm(dir, { recursive: true, force: true });
  });
  const file = join(dir, 'page.html');
  await writeFile(file, html);
  const page = await browser.newPage({
    context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {},
  });
  await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
  await page.goto({ url: `file://${file}`, timeout: 10000 });
  return page.evaluate(probe);
}

test('Tour design: a page using ds-eyebrow and aspect-[9/16] renders Be Vietnam Pro and a 1920px tile', { timeout: 60_000 }, async (t) => {
  const css = await compileTourCss(designPage());
  assert.match(css, /\.ds-eyebrow/);
  assert.match(css, /aspect-ratio:\s*9\s*\/\s*16/);
  assert.match(css, /src:\s*url\("?data:font\/woff2;base64,/);
  assert.doesNotMatch(css, /\.bg-red-500/, 'only utilities the page uses are compiled');
  const injected = await injectTourDesign(designPage(), 'terminal');
  assert.match(injected, /<html[^>]*data-theme="terminal"/);

  const { pages } = await generatedTourPage(designPage(), { theme: 'repo' });
  const html = pages.get('generated-page');
  assert.match(html, /<svg[^>]*viewBox="0 0 24 24"/);
  assert.match(html, /<path d="M12 1C/);
  const measured = await measureInChromium(t, html, async () => {
    const loaded = await document.fonts.load('900 40px "Be Vietnam Pro"', 'Bốn vấn đề');
    await document.fonts.ready;
    const tile = document.getElementById('tile-1').getBoundingClientRect();
    const svg = document.querySelector('svg').getBoundingClientRect();
    return {
      family: getComputedStyle(document.getElementById('title')).fontFamily,
      eyebrowFamily: getComputedStyle(document.getElementById('eyebrow')).fontFamily,
      loaded: loaded.length,
      check: document.fonts.check('900 40px "Be Vietnam Pro"', 'Bốn vấn đề'),
      tile: { width: tile.width, height: tile.height },
      svg: svg.width,
      theme: document.documentElement.dataset.theme,
    };
  });
  assert.match(measured.family, /Be Vietnam Pro/);
  assert.match(measured.eyebrowFamily, /Be Vietnam Pro/);
  assert.ok(measured.loaded > 0, 'the 900 weight is bundled, not a system fallback');
  assert.equal(measured.check, true);
  assert.deepEqual(measured.tile, { width: 1080, height: 1920 });
  assert.equal(measured.svg, 192);
  assert.equal(measured.theme, 'repo');
});

// Task 5.1 (anhnq-sv): text without a ds-* font class fell back to the host system-ui, DejaVu Sans on
// Ubuntu, so lines wrapped differently from macOS. Plain and monospace text use bundled faces.
test('Tour design: plain text and monospace text use bundled faces, not the host system-ui', { timeout: 60_000 }, async (t) => {
  const extra = '<p id="plain" class="text-5xl">Bắt đầu với một bản thiết kế nhỏ</p>'
    + '<div class="ds-term"><p id="term" class="ds-term__line">$ npx skills add</p></div><code id="code" class="font-mono">git</code>';
  const { pages } = await generatedTourPage(designPage(extra), { theme: 'repo' });
  const measured = await measureInChromium(t, pages.get('generated-page'), async () => {
    await document.fonts.ready;
    const family = (id) => getComputedStyle(document.getElementById(id)).fontFamily;
    await Promise.all(['400 40px Menlo', '700 40px Menlo'].map((font) => document.fonts.load(font, 'git Tiếng Việt')));
    return {
      plain: family('plain'), term: family('term'), code: family('code'),
      menlo: [...document.fonts].filter(({ family: name, status }) => name.replace(/"/g, '') === 'Menlo' && status === 'loaded').length,
    };
  });
  assert.match(measured.plain, /^"?Be Vietnam Pro"?,/u, measured.plain);
  for (const mono of [measured.term, measured.code]) assert.match(mono, /Menlo/u, mono);
  assert.ok(measured.menlo > 0, 'Menlo is a bundled face (JetBrains Mono when the host has no Menlo)');
});

test('Tour design keeps scripts, foreignObject and remote URLs out of generated pages', async () => {
  await assert.rejects(generatedTourPage(designPage('<script>alert(1)</script>'), { theme: 'repo' }), /unsupported element <script>/);
  await assert.rejects(generatedTourPage(designPage('<svg viewBox="0 0 1 1"><foreignObject></foreignObject></svg>'), { theme: 'repo' }),
    /unsupported element <foreignobject>/i);
  await assert.rejects(generatedTourPage(designPage('<div class="bg-[url(https://example.invalid/x.png)] h-4">x</div>'), { theme: 'repo' }),
    /expected a relative snapshot asset/);
  await assert.rejects(generatedTourPage(designPage('<svg viewBox="0 0 1 1"><path d="M0 0" href="https://example.invalid"/></svg>'), { theme: 'repo' }),
    /unsupported <path> attribute href/);
});

const tileColors = [[230, 40, 40], [40, 200, 70], [50, 90, 235]];
function threeTilePage() {
  const tiles = tileColors.map(([r, g, b], index) => `
<section id="tile-${index + 1}" data-tour-tile class="relative aspect-[9/16] w-[1080px] shrink-0 bg-black">
  <div id="square-${index + 1}" style="position:absolute; left:360px; top:780px; width:360px; height:360px; background:rgb(${r},${g},${b});
    color:#fff; font-size:48px; display:flex; align-items:center; justify-content:center">Ô ${index + 1}</div>
</section>`).join('');
  return `<!DOCTYPE html><html lang="vi"><head><title>Ba ô</title><style>body { margin: 0; background: #000; }</style></head>
<body><main class="flex flex-col">${tiles}</main></body></html>`;
}

function meanLevel(frame, { top, bottom, width = 1080 }) {
  let sum = 0;
  for (let y = top; y < bottom; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const start = (y * width + x) * 3;
      sum += frame[start] + frame[start + 1] + frame[start + 2];
    }
  }
  return sum / (((bottom - top) / 2) * (width / 2) * 3 * 255);
}

test('tour with 3 tiles: each scene shows only its own tile', { timeout: 600_000 }, async (t) => {
  const ids = ['mot', 'hai', 'ba'];
  const plan = {
    schemaVersion: 1, language: 'vi', narration: { language: 'vi' },
    metadata: { title: 'Ba ô màu', description: 'Ba ô màu', hashtags: [] },
    camera: { padding: 48, transitionMs: 800, kenBurns: true },
    scenes: ids.map((id, index) => ({ id, narration: `Đây là ô số ${index + 1}.`, group: id, motion: 'dynamic',
      focus: { selector: `#tile-${index + 1}` } })),
  };
  const result = await renderGeneratedTour(t, { html: threeTilePage(), plan, sceneSeconds: evenSceneSeconds(ids, { sceneFrames: 45 }) });
  assert.equal(result.code, 0, JSON.stringify(result.output) + result.stderr);
  for (const [index, color] of tileColors.entries()) {
    // Two thirds into each scene: the tile reveal has finished and the 800 ms shutter has not begun.
    const frame = await captureFrame(result.video, 45 * index + 30, { width: 1080, height: 1920 });
    closeRgb(rgbAt(frame, 540, 960, 1080), color, 20);
    // Above and below the square only the page background may show: no neighbouring tile.
    for (const band of [{ top: 250, bottom: 700 }, { top: 1220, bottom: 1450 }]) {
      assert.ok(meanLevel(frame, band) < 0.02, `scene ${ids[index]} band ${band.top}-${band.bottom} differs from the background`);
    }
  }
});

const visualFixture = fileURLToPath(new URL('../fixtures/visual/mattpocock-skills/', import.meta.url));
const tourGolden = fileURLToPath(new URL('../fixtures/visual-golden/tour/mattpocock-skills/', import.meta.url));

/** The legacy page, repository source and camera answer of the shared fixture, as the kit's AI phases would return them. */
export async function legacyTourFixture() {
  const config = JSON.parse(await readFile(join(visualFixture, 'tour.legacy.json'), 'utf8'));
  const snapshot = JSON.parse(await readFile(join(visualFixture, 'source.json'), 'utf8'));
  // The kit compiles ds.css and Tailwind into the page; the legacy page linked them by relative path.
  const html = (await readFile(join(visualFixture, 'tour.page.html'), 'utf8'))
    .replace(/\s*<script src="[^"]*tailwind-browser\.js"><\/script>/u, '')
    .replace(/\s*<link rel="stylesheet" href="[^"]*ds\.css">/u, '');
  const meta = config.tiktokMetadata;
  // The camera answer in the legacy segment format of camera-prompt.md; tile N is outline tag sN.
  const camera = {
    title: config.title, tiktokTitle: meta.title, tiktokHashtags: meta.hashtags, tiktokDescription: meta.description,
    browserIntro: config.browserIntro, repoLabels: config.repoLabels,
    segments: config.segments.map((segment, index) => ({
      id: segment.id, scene: segment.scene, role: segment.role, motion: segment.motion, narration: segment.narration,
      caption: segment.caption, estSeconds: segment.estSeconds, anchorTag: `s${index + 1}`, zoom: 'fit',
    })),
  };
  return { config, html, camera, snapshot, sceneSeconds: evenSceneSeconds(config.segments.map(({ id }) => id)) };
}

// The frames were captured on macOS and take minutes to render, so CI leaves them to `npm test`.
const goldenSkip = process.env.CI ? 'legacy golden frames run locally with npm test' : false;
test('repo-tour mattpocock-skills matches the 12 legacy golden frames at 1080x1920', { timeout: 1_800_000, skip: goldenSkip }, async (t) => {
  const { html, camera, snapshot, sceneSeconds } = await legacyTourFixture();
  const result = await renderGeneratedTour(t, { html, plan: camera, sceneSeconds, template: 'repo-tour', snapshot });
  assert.equal(result.code, 0, JSON.stringify(result.output) + result.stderr);
  // CONTENTKIT_VISUAL_OUT keeps the extracted frames and diff images after the test.
  const outDir = process.env.CONTENTKIT_VISUAL_OUT ?? join(result.root, 'golden-compare');
  const scores = await assertMatchesGolden(result.video, tourGolden, { outDir }).catch((error) => {
    t.diagnostic(JSON.stringify(error.results ?? []));
    throw error;
  });
  t.diagnostic(scores.map(({ frame, ssim, knownDifference }) => `${frame}:${ssim.toFixed(4)}${knownDifference ? ' (known difference)' : ''}`).join(' '));
  assert.deepEqual(scores.filter(({ knownDifference }) => knownDifference).map(({ frame }) => frame), [36, 525, 1575]);
});

// Chibi on a generated Tour: the page keeps scale 1, the presenter stands in PRESENTER_ZONE.chibi
// and points at the measured box of chibi.highlight.targetId.
function presenterPage() {
  return threeTilePage().replace('<section id="tile-2" data-tour-tile class="relative aspect-[9/16] w-[1080px] shrink-0 bg-black">',
    '<section id="tile-2" data-tour-tile class="relative aspect-[9/16] w-[1080px] shrink-0 bg-black"><p id="ghost" style="display:none">Ẩn</p>');
}
function presenterCamera(chibi) {
  const segments = [
    { pose: 'point-right', highlight: { targetId: 'square-1' } },
    { pose: 'point-right', highlight: { targetId: 'ghost' } },
    // Task 5.2: square-1 lives in tile 1, outside the frame while scene 3 shows tile 3.
    { pose: 'point-right', highlight: { targetId: 'square-1' } },
  ].map((cue, index) => ({
    id: ['mot', 'hai', 'ba'][index], scene: ['mot', 'hai', 'ba'][index], motion: 'still', narration: `Đây là ô số ${index + 1}.`,
    caption: `Ô ${index + 1}`, anchorTag: `s${index + 1}`, zoom: 'fit', ...(chibi && { chibi: cue }),
  }));
  return { title: 'Ba ô', tiktokTitle: 'Ba ô màu', tiktokHashtags: [], tiktokDescription: 'Ba ô màu', segments };
}
const chibiManifest = (text) => text.replace('renderer: {kind: remotion, composition: html-tour, width: 1080, height: 1920, fps: 30}',
  'assetsDir: assets\nrenderer:\n  kind: remotion\n  composition: html-tour\n  width: 1080\n  height: 1920\n  fps: 30\n'
  + '  chibi: {neutralAssetId: chibi-neutral, pointRightAssetId: chibi-point-right}');

async function renderPresenterTour(t, chibi) {
  const ids = ['mot', 'hai', 'ba'];
  return renderGeneratedTour(t, {
    html: presenterPage(), plan: presenterCamera(chibi), sceneSeconds: evenSceneSeconds(ids, { sceneFrames: 45 }),
    manifest: chibiManifest, setup: async (pack, root) => {
      await cp(new URL('../templates/repo-tour/assets/', import.meta.url), join(pack, 'assets'), { recursive: true });
      await cp(new URL('../templates/repo-tour/assets/chibi-neutral.webp', import.meta.url), join(root, 'neutral.webp'));
      await writeFile(join(root, 'profile.json'), JSON.stringify({ name: 'Chibi kiểm thử', poses: { neutral: 'neutral.webp' } }));
    },
    args: chibi ? ['--chibi', 'true', '--chibi-profile', 'profile.json'] : [],
  });
}

function patchLevel(frame, { x, y, size = 40, width = 1080 }) {
  let sum = 0;
  for (let row = y; row < y + size; row += 1) {
    for (let column = x; column < x + size; column += 1) {
      const start = (row * width + column) * 3;
      sum += frame[start] + frame[start + 1] + frame[start + 2];
    }
  }
  return sum / (size * size * 3 * 255);
}

test('presenterArrow ends inside the box of the element it points at', () => {
  const box = { x: 360, y: 780, width: 360, height: 360 };
  const arrow = presenterArrow(box, PRESENTER_ZONE);
  assert.ok(arrow.end.x > box.x && arrow.end.x < box.x + box.width && arrow.end.y > box.y && arrow.end.y < box.y + box.height);
  const chibi = PRESENTER_ZONE.chibi;
  assert.ok(arrow.start.x >= chibi.x && arrow.start.x <= chibi.x + chibi.width && arrow.start.y >= chibi.y);
});

test('tour with Chibi keeps y<1536 like the page without Chibi, points at the measured element and falls back when it is hidden or off-frame',
  { timeout: 900_000 }, async (t) => {
    const plain = await renderPresenterTour(t, false);
    assert.equal(plain.code, 0, JSON.stringify(plain.output) + plain.stderr);
    const chibi = await renderPresenterTour(t, true);
    assert.equal(chibi.code, 0, JSON.stringify(chibi.output) + chibi.stderr);
    const dir = join(chibi.root, 'crops');
    const crop = async (video, frame, name) => {
      const [file] = await extractFrames(video, [frame], join(dir, name));
      const out = join(dir, `${name}.png`);
      await exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', file, '-vf', 'crop=1080:1536:0:0', out]);
      return out;
    };
    // Scenes 2 (hidden target) and 3 (target in another tile, off-frame) draw no arrow: the page area matches the render without Chibi.
    for (const frame of [75, 120]) {
      assert.ok(await ssim(await crop(chibi.video, frame, `c${frame}`), await crop(plain.video, frame, `p${frame}`)) >= 0.95, `frame ${frame}`);
    }
    const [one, two, three] = await Promise.all([30, 75, 120].map((frame) => captureFrame(chibi.video, frame, { width: 1080, height: 1920 })));
    // The presenter stands in its corner of the band.
    assert.ok(patchLevel(one, { x: 100, y: 1650 }) > 0.05, 'Chibi is drawn at PRESENTER_ZONE.chibi');
    // Scene 1 draws the arrow from the hand to square-1; scene 2 (hidden target) draws none.
    const arrow = presenterArrow({ x: 360, y: 780, width: 360, height: 360 }, PRESENTER_ZONE);
    const middle = { x: Math.round((arrow.start.x + arrow.end.x) / 2) - 20, y: Math.round((arrow.start.y + arrow.end.y) / 2) - 20 };
    assert.ok(patchLevel(one, middle) > 0.01, 'arrow drawn toward the measured element');
    assert.ok(patchLevel(two, middle) < 0.005, 'no arrow toward a hidden element');
    // Scene 3 names square-1 of tile 1, which is off-frame there: no arrow, and tile 3 shows unchanged.
    assert.ok(patchLevel(three, middle) < 0.005, 'no arrow toward an element outside the frame');
    // Inside the square but clear of its centred label: glyph edges differ between platforms.
    closeRgb(rgbAt(three, 420, 840, 1080), tileColors[2], 20);
    closeRgb(rgbAt(two, 420, 840, 1080), tileColors[1], 20);
  });
