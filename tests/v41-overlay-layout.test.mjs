// V41: caption and logo position of Frame templates (docs/07-implementation/05-tasks/27-V41.md).
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { ENV_LOCK_FILE, ENV_LOCK_STATE_DIR, resolveTemplate } from '../src/app/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import {
  checkOverlayLayout, normalizeOverlayLayout, overlayForRender, overlayMode, overlayObstacles, prepareOverlayLayout, resolveOverlayLayout, templateOverlayMode,
} from '../src/services/media/overlay-layout.mjs';
import { findBrowser } from '../src/services/media/settings.mjs';
import { listTemplates, selectPresentation } from '../src/services/template.mjs';

const exec = promisify(execFile);
const templatesDir = fileURLToPath(new URL('../templates/', import.meta.url));
const cliFile = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const studioFixtures = fileURLToPath(new URL('../../content-studio-ui/contracts/fixtures/v1/valid/content-lineup/', import.meta.url));
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const builtIns = { paths: { templateDirs: [] } };

const packDir = (id) => join(templatesDir, ['frame-ai', 'repo-frame', 'frame-chibi', 'frame-story-mascot'].includes(id) ? '' : 'frame-library', id);
async function modeOf(id, chibi) {
  return templateOverlayMode(selectPresentation(await resolveTemplate(packDir(id)), chibi === undefined ? undefined : { chibi }));
}
const codes = (findings) => findings.map(({ code }) => code);
const caption = (anchor, y, x = 130, width = 820) => ({ caption: { anchor, y, x, width } });

// ---------------------------------------------------------------- defaults and checks ----

const PLAIN = { caption: ['top', 1576, 130, 820], fit: 'shrink', logo: false, boxes: [] };
const BOTTOM = { caption: ['bottom', 1560, 130, 820], fit: 'shrink', logo: false, boxes: [] };
const COMPARE = { caption: ['bottom', 1815, 130, 820], fit: 'shrink', logo: false, boxes: [[364, 1340, 320, 320, true]] };
const ZONE = { caption: ['top', 1560, 290, 750], fit: 'fill', logo: true, boxes: [[24, 1550, 240, 360, true]] };
// The table "Current behavior" of the specification, one entry per template mode: [Chibi off, Chibi on].
const TABLE = {
  ...Object.fromEntries(['frame-bold-poster', 'frame-bold-signal', 'frame-build-minimal', 'frame-creative-voltage',
    'frame-data-chart-nyt', 'frame-decision-tree', 'frame-electric-studio', 'frame-glitch-title', 'frame-kinetic-type',
    'frame-light-leak-cinema', 'frame-liquid-bg-hero', 'frame-nyt-graph', 'frame-pentagram-stat', 'frame-play-mode',
    'frame-product-promo', 'frame-product-promo-30s', 'frame-swiss-grid', 'frame-takram-organic', 'frame-vignelli',
    'frame-warm-grain', 'vfx-text-cursor'].map((id) => [id, [PLAIN]])),
  'frame-ai': [{ ...PLAIN, logo: true }, ZONE],
  'repo-frame': [{ ...PLAIN, logo: true }, ZONE],
  'frame-compare-a-b': [PLAIN, COMPARE],
  'frame-compare-a-b-cobalt': [PLAIN, COMPARE],
  'frame-compare-a-b-editorial': [PLAIN, COMPARE],
  'frame-compare-a-b-forest': [PLAIN, COMPARE],
  'frame-compare-a-b-sunset': [PLAIN, COMPARE],
  'frame-ads-chibi': [PLAIN, { ...COMPARE, boxes: [[590, 845, 490, 900, false], [0, 845, 490, 900, false], [280, 1220, 520, 520, false]] }],
  'frame-chibi': [BOTTOM, { ...BOTTOM, boxes: [[48, 557, 300, 450, true]] }],
  'frame-logo-outro': [BOTTOM],
  'frame-story-mascot': [BOTTOM],
};

test('V41-A: every built-in Frame template mode keeps its place, in the list and on the resolved template', async () => {
  const listed = (await listTemplates(builtIns, { details: true })).filter(({ composition }) => composition === 'frame');
  assert.deepEqual(listed.map(({ id }) => id).sort(), Object.keys(TABLE).sort());
  let rows = 0;
  for (const { id, overlayLayout } of listed) {
    assert.equal(overlayLayout.modes.length, TABLE[id].length, id);
    for (const [index, expected] of TABLE[id].entries()) {
      const chibi = index === 1;
      const mode = overlayLayout.modes.find((entry) => entry.chibi === chibi);
      const row = ({ caption: part, logo, presenter }) => ({
        caption: ['anchor', 'y', 'x', 'width'].map((key) => part.default[key]), fit: part.fit, logo: logo.present,
        boxes: presenter.map(({ x, y, width, height, fixed }) => [x, y, width, height, fixed]),
      });
      assert.deepEqual(row(mode), expected, `${id} chibi=${chibi}`);
      assert.deepEqual(row(await modeOf(id, chibi)), expected, `${id} chibi=${chibi} resolved`);
      assert.deepEqual(mode.logo.default, { x: 840, y: 1680 });
      // V34: a brand profile can bring a logo to every template except the ads pack and frame-chibi.
      assert.equal(mode.logo.editable, !['frame-ads-chibi', 'frame-chibi'].includes(id));
      rows += 1;
    }
  }
  assert.equal(rows, 41);
});

test('V41-D: on frame-ai with Chibi a custom caption or logo over Chibi is refused', async () => {
  const mode = await modeOf('frame-ai', true);
  const both = checkOverlayLayout(mode, caption('top', 1700));
  assert.deepEqual(codes(both.violations).sort(), ['caption_overlaps_logo', 'caption_overlaps_presenter']);
  assert.deepEqual(both.violations.find(({ code }) => code === 'caption_overlaps_presenter'), {
    code: 'caption_overlaps_presenter', element: 'caption',
    box: { x: 130, y: 1700, width: 820, height: 152 }, other: { x: 24, y: 1550, width: 240, height: 360 },
  });
  assert.deepEqual(codes(checkOverlayLayout(mode, { logo: { x: 100, y: 1600 } }).violations), ['logo_overlaps_presenter']);
});

test('V41-E: the reserved caption box must stay inside the frame', async () => {
  const mode = await modeOf('frame-swiss-grid');
  const violations = (layout) => codes(checkOverlayLayout(mode, layout).violations);
  assert.deepEqual(violations(caption('bottom', 151)), ['caption_outside_frame']);
  assert.deepEqual(violations(caption('bottom', 152)), []);
  assert.deepEqual(violations(caption('top', 1768)), []);
  assert.deepEqual(violations(caption('top', 1769)), ['caption_outside_frame']);
  assert.deepEqual(violations(caption('top', 1500, 480, 601)), ['caption_outside_frame']);
});

test('V41-F: a part equal to the default is dropped, and the overlap of two defaults is only a warning', async () => {
  const template = selectPresentation(await resolveTemplate(packDir('frame-ai')), { chibi: false });
  const mode = templateOverlayMode(template);
  const defaults = { ...caption('top', 1576), logo: { x: 840, y: 1680 } };
  assert.equal(normalizeOverlayLayout(mode, defaults), undefined);
  assert.deepEqual(prepareOverlayLayout(template, defaults), {});
  assert.deepEqual(prepareOverlayLayout(template, {}), {});
  for (const layout of [undefined, {}, defaults]) {
    const { violations, warnings } = checkOverlayLayout(mode, layout);
    assert.deepEqual(violations, []);
    assert.deepEqual(codes(warnings), ['caption_overlaps_logo', 'outside_safe_area']);
  }
  assert.deepEqual(normalizeOverlayLayout(mode, { ...defaults, logo: { x: 840, y: 1740 } }), { logo: { x: 840, y: 1740 } });
});

test('V41-G: on frame-ads-chibi with Chibi the three possible places only warn', async () => {
  const { violations, warnings } = checkOverlayLayout(await modeOf('frame-ads-chibi', true), caption('top', 1500));
  assert.deepEqual(violations, []);
  assert.deepEqual(codes(warnings), ['caption_overlaps_presenter', 'caption_over_content', 'outside_safe_area']);
  assert.deepEqual(warnings.at(-1).platforms, ['tiktok', 'reels', 'shorts']);
  // The area is per platform: y 1610 is under the TikTok and Reels lines only.
  const narrow = checkOverlayLayout(await modeOf('frame-swiss-grid'), caption('bottom', 1610, 200, 700));
  assert.deepEqual(narrow.warnings.find(({ code }) => code === 'outside_safe_area').platforms, ['tiktok', 'reels']);
});

test('V41-Q: a custom logo wins over logoFallback, which wins over the default', async () => {
  const mode = await modeOf('frame-ai', false);
  const layout = caption('top', 1500);
  const logoFallback = { x: 840, y: 84 };
  assert.deepEqual(resolveOverlayLayout(mode, { ...layout, logo: { x: 10, y: 20 } }, { logoFallback }).logo, { x: 10, y: 20, source: 'custom' });
  assert.deepEqual(resolveOverlayLayout(mode, layout, { logoFallback }).logo, { x: 840, y: 84, source: 'auto' });
  assert.deepEqual(resolveOverlayLayout(mode, layout).logo, { x: 840, y: 1680, source: 'default' });
  assert.equal(resolveOverlayLayout({ ...mode, logo: { ...mode.logo, present: false } }, layout).logo, null);
  // A place the kit chose never blocks a run.
  const overlapping = checkOverlayLayout(mode, layout, { logoFallback: { x: 840, y: 1500 } });
  assert.deepEqual(overlapping.violations, []);
  assert.ok(codes(overlapping.warnings).includes('caption_overlaps_logo'));
  const zoned = await modeOf('frame-ai', true);
  assert.deepEqual(overlayObstacles(zoned, resolveOverlayLayout(zoned).caption), [
    { x: 290, y: 1560, width: 750, height: 152 }, { x: 24, y: 1550, width: 240, height: 360 },
  ]);
});

test('V41: a centered default caption is drawn at most 540 px wide, a custom one uses its whole width', async () => {
  for (const [id, chibi, lineWidth] of [['frame-swiss-grid', false, 540], ['frame-compare-a-b', true, 540], ['frame-chibi', true, 540], ['frame-ai', true, undefined]]) {
    assert.equal(overlayForRender(await modeOf(id, chibi)).caption.lineWidth, lineWidth, id);
  }
  assert.equal(overlayForRender(await modeOf('frame-swiss-grid'), caption('top', 1400)).caption.lineWidth, undefined);
});

test('V41: a frame that is not 9:16 moves the defaults with its height and takes no custom position', () => {
  const manifest = { frameAi: {}, renderer: { composition: 'frame', width: 1080, height: 1080 } };
  const mode = overlayMode({ manifest, chibi: false });
  assert.equal(mode.caption.default.y, 1576 - 840);
  assert.equal(mode.logo.default.y, 1680 - 840);
  assert.deepEqual(checkOverlayLayout(mode, caption('top', 500)).violations, [{ code: 'template_unsupported' }]);
  assert.deepEqual(checkOverlayLayout(null, caption('top', 500)).violations, [{ code: 'template_unsupported' }]);
});

test('V41: template.yaml declares a default in the shape of videoSettings.overlayLayout', async () => {
  const contract = (name) => json(new URL(`../src/contracts/${name}.v1.schema.json`, import.meta.url));
  const setting = (await contract('video-settings')).properties.overlayLayout;
  assert.deepEqual((await contract('template')).properties.renderer.properties.frame.properties.overlayLayout.properties.chibiOff, setting);
});

// ---------------------------------------------------------------- CLI and renders ----

// One WAV per scene with the length given in V41_SECONDS (by scene id); each call leaves a line in V41_VOICE_LOG.
const fakeSpeech = `#!/usr/bin/env node
const { readFileSync, appendFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) console.log('vieneu-v41-fixture');
else {
  appendFileSync(process.env.V41_VOICE_LOG, 'synthesized\\n');
  const seconds = JSON.parse(process.env.V41_SECONDS || '{}');
  for (const line of readFileSync(value('--test_list'), 'utf8').trim().split('\\n')) {
    const { id } = JSON.parse(line);
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-t', String(seconds[id] ?? 1), '-ar', '48000', '-ac', '1', join(value('--res_dir'), id + '.wav')]);
  }
}
`;

/** A project with the fixture voice, a Gateway that only counts calls, and copies of built-in templates in packs/. */
async function project(t, packs = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v41-'));
  let calls = 0;
  const server = createServer((_req, res) => {
    calls += 1;
    res.statusCode = 500;
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((done) => server.close(done));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, 'packs'));
  for (const [name, [id, edit = (text) => text]] of Object.entries(packs)) {
    const pack = join(root, 'packs', name);
    await cp(packDir(id), pack, { recursive: true });
    const yaml = join(pack, 'template.yaml');
    await writeFile(yaml, edit((await readFile(yaml, 'utf8')).replace(/^id: .*$/mu, `id: ${name}`)));
  }
  const voice = join(root, 'voice.cjs');
  await writeFile(voice, fakeSpeech, { mode: 0o700 });
  const log = join(root, 'voice.log');
  await writeFile(log, '');
  const browser = join(root, 'browser.cjs');
  const realBrowser = await findBrowser(process.env);
  const wrap = (body) => writeFile(browser, `#!/usr/bin/env node\n${body}`, { mode: 0o700 });
  const useBrowser = () => wrap(`const r = require('node:child_process').spawnSync(${JSON.stringify(realBrowser)}, process.argv.slice(2), { stdio: 'inherit' });
process.exit(r.status ?? 1);\n`);
  const config = (browserBin) => writeFile(join(root, 'contentkit.yaml'), stringify({
    schemaVersion: 1,
    paths: { templateDirs: [join(root, 'packs')] },
    ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: `http://127.0.0.1:${server.address().port}`, provider: 'codex', workspaceId: 'v41',
    } } },
    captions: { mode: 'segment', language: 'vi' },
    tools: { browserBin },
    tts: { defaultProfileByLanguage: { vi: 'fixture' }, profiles: { fixture: {
      engine: 'vieneu', language: 'vi', pythonBin: voice, model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
      voice: { kind: 'model-default' }, tempo: 1,
    } } },
  }));
  await config(realBrowser);
  const probe = join(root, 'probe.jsonl');
  const env = {
    ...process.env, V41_VOICE_LOG: log, CONTENTKIT_RENDER_PROBE: probe, CONTENTKIT_RENDER_CONCURRENCY: '4',
    [ENV_LOCK_FILE]: join(root, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(root, 'lock-state'),
  };
  function start(args, extra = {}) {
    const child = spawn(process.execPath, [cliFile, ...args, '--json'], { cwd: root, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const result = once(child, 'close').then(([code]) => {
      assert.ok(stdout.trim(), stderr);
      return { code, output: validate('command-result/v1', JSON.parse(stdout)), stderr };
    });
    return { child, result };
  }
  const cli = (...args) => start(args).result;
  const runs = async () => (await readdir(join(root, 'data/runs')).catch(() => [])).filter((name) => /^[0-9a-f]{8}-/u.test(name));
  const saved = (id) => json(join(root, 'data/runs', id, 'run.json'));
  /** Run a render command and read what it drew: run.json, the envelope data and the caption box of every frame. */
  async function render(args, seconds) {
    await rm(probe, { force: true });
    const { code, output, stderr } = await start(['render', ...args], seconds && { V41_SECONDS: JSON.stringify(seconds) }).result;
    assert.equal(code, 0, JSON.stringify(output) + stderr);
    const captions = (await readFile(probe, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
      .map((line) => JSON.parse(line)).filter((line) => line.caption).sort((a, b) => a.frame - b.frame);
    return { data: output.data, run: await saved(output.data.runId), captions };
  }
  return {
    root, start, cli, render, runs, saved, config, browser, wrap, useBrowser, realBrowser,
    gatewayCalls: () => calls,
    syntheses: async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean).length,
    plan: async (name, value) => { await writeFile(join(root, name), JSON.stringify(value)); return name; },
  };
}

const settings = (value) => ['--video-settings', JSON.stringify(value)];

const PAGE = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>body{margin:0;width:1080px;height:1920px;background:#fff}</style></head>
<body><h1 id="t" style="margin:0;position:absolute;left:100px;top:200px;color:#fff">V41</h1><script>const tl=gsap.timeline({paused:true});tl.to('#t',{opacity:1,duration:0.2});
window.__timelines=window.__timelines||{};window.__timelines.main=tl;window.__hvPlayAll=()=>tl.play(0);</script></body></html>`;
/** A legacy frame config over plain white pages: one scene per [narration, captionStyle]. */
function whitePlan(...scenes) {
  const ids = scenes.map((_scene, index) => `s${index + 1}`);
  return {
    title: 'V41', narrativeContractVersion: 1, selectedHook: 'a', hookVariants: [{ id: 'a', text: 'Một' }, { id: 'b', text: 'Hai' }, { id: 'c', text: 'Ba' }],
    musicMood: 'technology', sourceCoverage: [{ topic: 'V41', frameIds: ids }],
    frames: scenes.map(([narration, captionStyle = 'kinetic'], index) => ({
      id: ids[index], role: index === 0 && scenes.length > 1 ? 'hook' : index === scenes.length - 1 ? 'takeaway' : 'body',
      layout: 'hero', motion: 'calm', transition: 'cut', captionStyle, safeZoneProfile: 'universal-short', narration, brief: 'Trang trắng.',
    })),
    tiktokMetadata: { title: 'V41', hashtags: ['v41'], description: 'V41' },
    pages: Object.fromEntries(ids.map((id) => [id, PAGE])),
  };
}

const WIDTH = 1080;
async function pixels(video, frame) {
  const { stdout } = await exec('ffmpeg', ['-nostdin', '-v', 'error', '-i', video, '-vf', `select=eq(n\\,${frame})`,
    '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 });
  assert.equal(stdout.length, WIDTH * 1920);
  return stdout;
}
/** Bounding box of the pixels that `changed` accepts. */
function bounds(changed) {
  let [left, top, right, bottom] = [WIDTH, 1920, -1, -1];
  for (let y = 0; y < 1920; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      if (!changed(y * WIDTH + x)) continue;
      left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
    }
  }
  return { left, top, right, bottom };
}
// The caption box darkens the white page by more than 150 levels, its soft shadow by less than 90.
const captionBounds = (withCaption, without) => bounds((i) => without[i] - withCaption[i] > 110);
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 3, `${label}: ${actual}, expected ${expected} ± 3`);

test('V41-B: frame-ai draws the custom caption and logo, and refuses a caption over the default logo', { timeout: 600_000 }, async (t) => {
  const p = await project(t);
  const plan = await p.plan('plan.json', whitePlan(['Chữ nằm đúng chỗ.']));
  const args = ['--plan', plan, '--template', 'frame-ai', '--chibi', 'false'];
  const layout = { ...caption('top', 1500), logo: { x: 840, y: 1700 } };
  const drawn = await p.render([...args, ...settings({ overlayLayout: layout })]);
  const silent = await p.render([...args, ...settings({ overlayLayout: layout, captions: 'disabled' })]);
  const [a, b] = [await pixels(drawn.run.video.output, 15), await pixels(silent.run.video.output, 15)];
  const box = captionBounds(a, b);
  near(box.top, 1500, 'caption top');
  near((box.left + box.right) / 2, 540, 'caption center');
  // Below the caption only the logo is left on the white page (the faint label stays above it).
  const logo = bounds((i) => i >= 1655 * WIDTH && b[i] < 235);
  near(logo.left, 840, 'logo left');
  near(logo.top, 1700, 'logo top');
  near(logo.right - logo.left, 180, 'logo width');
  assert.deepEqual(drawn.run.video.settings.overlayLayout, layout);
  assert.deepEqual(drawn.data.overlayLayout, {
    caption: { ...layout.caption, source: 'custom' }, logo: { ...layout.logo, source: 'custom' },
    warnings: ['caption_over_content', 'outside_safe_area'],
  });
  const before = await p.runs();
  const refused = await p.cli('run', '--template', 'frame-ai', '--chibi', 'false', '--text', 'Nội dung thử.', '--request-id', 'v41-b',
    ...settings({ overlayLayout: caption('top', 1600) }));
  assert.equal(refused.code, 2);
  assert.equal(refused.output.error.code, 'overlay_layout_invalid');
  assert.equal(refused.output.error.retryable, false);
  assert.deepEqual(refused.output.error.details, { template: 'frame-ai@1.0.0', chibi: false, violations: [{
    code: 'caption_overlaps_logo', element: 'caption',
    box: { x: 130, y: 1600, width: 820, height: 152 }, other: { x: 840, y: 1680, width: 180, height: 180 },
  }] });
  assert.equal(p.gatewayCalls(), 0);
  assert.deepEqual(await p.runs(), before);
});

test('V41-C: a bottom anchor keeps the lower edge for one and for two lines', { timeout: 600_000 }, async (t) => {
  const p = await project(t);
  const plan = await p.plan('plan.json', whitePlan(['Một dòng.'], ['NGƯỜI THƯƠNG NHỮNG ƯƠM MẦM XƯƠNG', 'impact']));
  const args = ['--plan', plan, '--template', 'frame-swiss-grid'];
  const overlayLayout = caption('bottom', 1500, 240, 600);
  const drawn = await p.render([...args, ...settings({ overlayLayout })]);
  const silent = await p.render([...args, ...settings({ overlayLayout, captions: 'disabled' })]);
  const last = drawn.captions.at(-1).frame - 5;
  const at = (frame) => drawn.captions.find((line) => line.frame === frame).caption;
  assert.deepEqual([at(15).lines, at(last).lines], [1, 2]);
  for (const frame of [15, last]) {
    const box = captionBounds(await pixels(drawn.run.video.output, frame), await pixels(silent.run.video.output, frame));
    near(box.bottom, 1500, `bottom edge at frame ${frame}`);
    // The box the renderer reports is the box in the picture, so the other cases can rely on it.
    near(at(frame).y, box.top, 'probe top');
    near(at(frame).y + at(frame).height, box.bottom, 'probe bottom');
  }
});

test('V41-H: the longest page fits two lines in a 600 px caption in every style', { timeout: 600_000 }, async (t) => {
  const p = await project(t);
  const pages = ['NGƯỜI THƯƠNG NHỮNG ƯƠM MẦM XƯƠNG', 'NGHIÊNG NGHIÊNG NGHIÊNG MÀ MÀ MÀ'];
  for (const page of pages) assert.deepEqual([page.normalize('NFC').length, page.split(' ').length], [32, 6]);
  const scenes = ['kinetic', 'impact', 'clean'].flatMap((style) => pages.map((page) => [page, style]));
  const plan = await p.plan('plan.json', whitePlan(...scenes));
  const { captions } = await p.render(['--plan', plan, '--template', 'frame-swiss-grid', ...settings({ overlayLayout: caption('top', 1400, 240, 600) })]);
  assert.ok(captions.length > 100);
  assert.equal(Math.max(...captions.map((line) => line.caption.lines)), 2);
  for (const { frame, caption: box } of captions) {
    assert.ok(box.lines <= 2 && !box.clipped && box.height <= 152 && box.x >= 240 && box.x + box.width <= 840, `frame ${frame}: ${JSON.stringify(box)}`);
  }
});

test('V41-F and V41-I: defaults and a logo without a place store nothing', { timeout: 900_000 }, async (t) => {
  const p = await project(t);
  const plan = await p.plan('plan.json', whitePlan(['Câu phụ đề đủ dài để xuống hai']));
  await t.test('V41-F: the exact defaults and no value give the same render key and no data.overlayLayout', async () => {
    const args = ['--plan', plan, '--template', 'frame-ai', '--chibi', 'false'];
    const sent = await p.render([...args, ...settings({ overlayLayout: { ...caption('top', 1576), logo: { x: 840, y: 1680 } } })]);
    const none = await p.render(args);
    assert.equal(sent.run.video.checkpoints.render.key, none.run.video.checkpoints.render.key);
    // The default area is 820 px wide, but its centered box has only ever been drawn up to 540 px.
    for (const { captions } of [sent, none]) {
      const { x, width, lines } = captions.at(-1).caption;
      assert.deepEqual([Math.round(x), Math.round(width), lines], [270, 540, 2]);
    }
    for (const { run, data } of [sent, none]) {
      assert.equal(run.video.settings.overlayLayout, undefined);
      assert.equal('overlayLayout' in data, false);
      assert.equal('warnings' in data, false);
    }
  });
  await t.test('V41-I: a logo on a template without one is a warning and is not stored', async () => {
    const { run, data } = await p.render(['--plan', plan, '--template', 'frame-swiss-grid', ...settings({ overlayLayout: { logo: { x: 10, y: 10 } } })]);
    assert.equal(run.video.state, 'completed');
    assert.equal(run.video.settings.overlayLayout, undefined);
    assert.equal('overlayLayout' in data, false);
    assert.deepEqual(data.warnings, [{ code: 'logo_not_drawn' }]);
  });
});

test('V41-J: an unusable position stops run before the Gateway and before the request ID is reserved', async (t) => {
  const p = await project(t, { square: ['frame-swiss-grid', (text) => text.replace('height: 1920', 'height: 1080')] });
  const attempt = async (id, template, value) => {
    const { code, output } = await p.cli('run', '--template', template, '--text', 'Nội dung thử.', '--request-id', id, ...settings(value));
    assert.equal(code, 2, JSON.stringify(output));
    assert.equal(p.gatewayCalls(), 0);
    assert.deepEqual(await p.runs(), []);
    assert.equal((await p.cli('status', '--lookup-request-id', id)).output.error.code, 'not_found');
    return output.error;
  };
  for (const template of ['slide-mixed-a', 'square']) {
    const error = await attempt(`v41-j-${template}`, template, { overlayLayout: caption('top', 500) });
    assert.equal(error.code, 'overlay_layout_invalid');
    assert.deepEqual(error.details.violations, [{ code: 'template_unsupported' }]);
  }
  const missing = await attempt('v41-j-missing', 'frame-ai', { overlayLayout: { caption: { anchor: 'top', y: 500, x: 130 } } });
  assert.deepEqual([missing.code, missing.details], ['overlay_layout_invalid', { field: 'overlayLayout.caption.width' }]);
  const unknown = await attempt('v41-j-unknown', 'frame-ai', { overlayLayout: { watermark: {} } });
  assert.deepEqual([unknown.code, unknown.details], ['overlay_layout_invalid', { field: 'overlayLayout.watermark' }]);
  assert.equal((await attempt('v41-j-tempo', 'frame-ai', { tempo: 9 })).code, 'invalid_arguments');
  assert.equal((await attempt('v41-j-mixed', 'frame-ai', { tempo: 9, overlayLayout: { watermark: {} } })).code, 'invalid_arguments');
});

test('V41-L and V41-K: the position is pinned on the run', { timeout: 900_000 }, async (t) => {
  const p = await project(t);
  const plan = await p.plan('plan.json', whitePlan(['Giữ nguyên vị trí.']));
  const first = caption('top', 1400);
  const top = ({ captions }) => captions.at(-1).caption.y;
  let id;
  await t.test('V41-L: resume after a stop in the render uses the pinned position', async () => {
    const marker = join(p.root, 'started');
    await p.wrap(`require('node:fs').writeFileSync(${JSON.stringify(marker)}, '1');\nsetInterval(() => {}, 1000);\n`);
    await p.config(p.browser);
    const command = (overlayLayout) => ['render', '--plan', plan, '--template', 'frame-swiss-grid', '--request-id', 'v41-l', ...settings({ overlayLayout })];
    const stopped = p.start(command(first));
    for (let tries = 0; tries < 600 && !await access(marker).then(() => true, () => false); tries += 1) await new Promise((done) => setTimeout(done, 100));
    stopped.child.kill('SIGTERM');
    assert.notEqual((await stopped.result).code, 0);
    [id] = await p.runs();
    await p.useBrowser();
    const changed = await p.cli(...command(caption('top', 900)));
    assert.deepEqual([changed.code, changed.output.error.code], [3, 'conflict']);
    const resumed = await p.cli('resume', '--run-id', id);
    assert.equal(resumed.code, 0, JSON.stringify(resumed.output));
    assert.deepEqual((await p.saved(id)).video.settings.overlayLayout, first);
    assert.deepEqual(resumed.output.data.overlayLayout.caption, { ...first.caption, source: 'custom' });
    assert.equal(resumed.output.data.overlayLayout.logo, null);
  });
  await t.test('V41-K: render --run-id keeps, replaces and clears the position without AI or synthesis', async () => {
    const voices = await p.syntheses();
    const kept = await p.render(['--run-id', id]);
    assert.deepEqual(kept.run.video.settings.overlayLayout, first);
    assert.deepEqual(kept.data.overlayLayout.caption, { ...first.caption, source: 'custom' });
    const moved = await p.render(['--run-id', id, ...settings({ overlayLayout: caption('top', 1000) })]);
    near(top(moved), 1000, 'moved caption');
    assert.notEqual(moved.run.video.checkpoints.render.key, kept.run.video.checkpoints.render.key);
    assert.equal(moved.run.video.checkpoints.voice.key, kept.run.video.checkpoints.voice.key);
    const status = await p.cli('status', '--run-id', id);
    assert.deepEqual(status.output.data.overlayLayout, moved.data.overlayLayout);
    const cleared = await p.render(['--run-id', id, ...settings({ overlayLayout: {} })]);
    near(top(cleared), 1576, 'default caption');
    assert.equal(cleared.run.video.settings.overlayLayout, undefined);
    assert.equal('overlayLayout' in cleared.data, false);
    assert.equal(p.gatewayCalls(), 0);
    assert.equal(await p.syntheses(), voices);
  });
});

test('V41-M: a pack declares its own default, and a broken one is rejected', async (t) => {
  const declare = (y) => (text) => `${text.trimEnd()}\n  frame:\n    overlayLayout:\n      chibiOff:\n        caption: {anchor: top, y: ${y}, x: 130, width: 820}\n`;
  const p = await project(t, { declared: ['frame-swiss-grid', declare(1300)] });
  await cp(packDir('frame-swiss-grid'), join(p.root, 'broken'), { recursive: true });
  const yaml = join(p.root, 'broken', 'template.yaml');
  await writeFile(yaml, declare(1800)(await readFile(yaml, 'utf8')));
  const list = await p.cli('templates', 'list', '--details');
  const { modes } = list.output.data.templates.find(({ id }) => id === 'declared').overlayLayout;
  assert.deepEqual(modes.map((mode) => mode.caption.default), [{ anchor: 'top', y: 1300, x: 130, width: 820 }]);
  const good = await p.cli('templates', 'check', '--path', 'packs/declared');
  assert.equal(good.code, 0, JSON.stringify(good.output));
  const bad = await p.cli('templates', 'check', '--path', 'broken');
  assert.notEqual(bad.code, 0);
  assert.match(bad.output.error.message, /overlayLayout\/chibiOff is not usable: caption_outside_frame/u);
});

test('V41-N: the flag, the list and check-layout give Studio everything it needs', async (t) => {
  const p = await project(t);
  assert.equal((await p.cli('ai-profiles')).output.data.supportsOverlayLayout, true);
  const { templates, videoSettingsSchema } = (await p.cli('templates', 'list', '--details')).output.data;
  assert.ok(videoSettingsSchema.properties.overlayLayout);
  for (const { composition, overlayLayout, id } of templates) assert.equal(Boolean(overlayLayout), composition === 'frame', id);
  const { modes, ...facts } = templates.find(({ id }) => id === 'frame-ai').overlayLayout;
  assert.deepEqual(facts, {
    frame: { width: 1080, height: 1920 },
    caption: { minWidth: 600, maxX: 480, reservedHeight: 152, maxLines: 2 },
    logo: { size: 180 },
    safeArea: { left: 96, right: 920, top: 160, bottom: { tiktok: 1560, reels: 1590, shorts: 1620 } },
  });
  assert.deepEqual(modes[0], {
    chibi: false,
    caption: { editable: true, default: { anchor: 'top', y: 1576, x: 130, width: 820 }, fit: 'shrink' },
    logo: { editable: true, present: true, default: { x: 840, y: 1680 }, auto: { x: 840, y: 1736 } },
    presenter: [], contentBottom: 1560, warnings: ['caption_overlaps_logo', 'outside_safe_area'],
  });
  const check = (template, layout, ...rest) => p.cli('templates', 'check-layout', '--template', template, '--overlay-layout', JSON.stringify(layout), ...rest);
  const valid = await check('frame-swiss-grid', caption('top', 1500));
  assert.equal(valid.code, 0);
  assert.deepEqual([valid.output.data.templateId, valid.output.data.chibi, valid.output.data.valid], ['frame-swiss-grid', false, true]);
  assert.deepEqual(valid.output.data.overlayLayout, { caption: { anchor: 'top', y: 1500, x: 130, width: 820, source: 'custom' }, logo: null });
  const overlapping = await check('frame-ai', caption('top', 1600), '--chibi', 'false');
  assert.equal(overlapping.code, 0);
  assert.equal(overlapping.output.data.valid, false);
  assert.deepEqual(codes(overlapping.output.data.violations), ['caption_overlaps_logo']);
  assert.deepEqual(overlapping.output.data.overlayLayout.logo, { x: 840, y: 1680, source: 'default' });
  assert.equal((await check('frame-ai', {})).output.data.chibi, true, 'the default mode without --chibi');
  const unsupported = await check('slide-mixed-a', {});
  assert.deepEqual([unsupported.code, unsupported.output.data.valid, unsupported.output.data.overlayLayout], [0, false, null]);
  const malformed = await p.cli('templates', 'check-layout', '--template', 'frame-ai', '--overlay-layout', '{');
  assert.deepEqual([malformed.code, malformed.output.error.code], [2, 'overlay_layout_invalid']);
  assert.equal((await check('no-such-template', {})).output.error.code, 'capability_unavailable');
  assert.equal(p.gatewayCalls(), 0);

  await t.test('V41-N: the Studio fixtures match', async (sub) => {
    const files = await Promise.all(['templates-list.overlay-layout.json', 'templates-check-layout.rejected.json']
      .map((name) => json(join(studioFixtures, name)).catch((error) => { if (error.code === 'ENOENT') return null; throw error; })));
    if (files.includes(null)) return sub.skip('the Studio checkout next to this repository has no V41 fixtures');
    const [listing, rejected] = files;
    for (const entry of listing.data.templates) assert.deepEqual(entry, templates.find(({ id }) => id === entry.id));
    assert.deepEqual(listing.data.videoSettingsSchema.properties.overlayLayout, videoSettingsSchema.properties.overlayLayout);
    assert.deepEqual(rejected.data, overlapping.output.data);
  });
});

test('V41-O: a default caption follows the safe zone of the scene, a custom one does not', { timeout: 600_000 }, async (t) => {
  const p = await project(t);
  const story = await json(join(packDir('frame-story-mascot'), 'plan.json'));
  const scenes = [{ ...story.scenes[0], captions: { safeZoneProfile: 'shorts' } }];
  const args = ['--plan', await p.plan('plan.json', { ...story, scenes }), '--template', 'frame-story-mascot'];
  const seconds = { [scenes[0].id]: 6.5 };
  const bottom = ({ captions }) => { const { y, height } = captions.at(-1).caption; return y + height; };
  near(bottom(await p.render(args, seconds)), 1620, 'shorts');
  near(bottom(await p.render([...args, ...settings({ overlayLayout: caption('bottom', 1300) })], seconds)), 1300, 'custom');
});

test('V41-P: a compare snapshot from before frameAi keeps the caption at the bottom edge with Chibi', { timeout: 600_000 }, async (t) => {
  const p = await project(t, { 'old-compare': ['frame-compare-a-b', (text) => text.replace(/\nframeAi:\n(?: {2}.*\n)*/u, '\n')] });
  const pack = join(p.root, 'packs', 'old-compare');
  const template = await resolveTemplate(pack);
  assert.equal(template.frameAi, undefined);
  assert.deepEqual(templateOverlayMode(template).caption.default.y, 1815);
  const plan = await json(join(pack, 'plan.json'));
  const { captions } = await p.render(['--plan', await p.plan('plan.json', plan), '--template', 'old-compare', '--chibi', 'true'],
    Object.fromEntries(plan.scenes.map(({ id }) => [id, 2])));
  const { y, height } = captions.at(-1).caption;
  near(y + height, 1815, 'caption bottom');
});
