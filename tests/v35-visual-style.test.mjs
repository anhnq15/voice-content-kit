// V35: visual style files and dark Slide tokens (docs/07-implementation/05-tasks/21-V35.md).
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { contrast, expandVisualStyle, opaque, styleHelpers } from '../runtime/visual-style.mjs';
import { compareVideos, loadClips, slideClipPlan } from '../scripts/compare-renders.mjs';
import { createApp, ENV_LOCK_FILE, ENV_LOCK_STATE_DIR, loadConfig, resolveTemplate } from '../src/app/index.mjs';
import { formatRunStatusData } from '../src/services/cli-v1.mjs';
import { findBrowser } from '../src/services/media/settings.mjs';
import { FONT_CATALOG } from '../src/services/style-fonts.mjs';
import { validateTemplatePlan } from '../src/services/template.mjs';
import { builtInStyles, loadVisualStyle, styleProblems } from '../src/services/visual-styles.mjs';
import { slideAnswer } from './support/content-plans.mjs';
import { ssim } from './support/visual.mjs';

const exec = promisify(execFile);
const kit = fileURLToPath(new URL('../', import.meta.url));
const cliFile = join(kit, 'src/app/cli.mjs');
const templatesDir = join(kit, 'templates');
const studioFixtures = fileURLToPath(new URL('../../content-studio-ui/contracts/fixtures/v1/valid/content-lineup/', import.meta.url));
const fixtureStyles = `${kit}fixtures/v1/visual-styles/`;
const ffmpeg = (...args) => exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args]);
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
// Awaited before the first test: a test file that waits between its tests can end before the later ones start.
const clips = await loadClips();
const shared = await mkdtemp(join(tmpdir(), 'contentkit-v35-'));
after(() => rm(shared, { recursive: true, force: true }));
const styleFile = (id, dir = fixtureStyles) => json(`${dir}${id}/visual-style.json`);

test('V35-C: classic holds the values of the components before there were styles', async () => {
  const tokens = expandVisualStyle(await styleFile('classic', builtInStyles));
  const { title: _title, description: _description, ...values } = tokens;
  // Copied by hand from runtime/legacy at edbff42.
  const palette = (bg, panel, chrome, accent, text, muted) => ({ bg, panel, chrome, accent, text, muted });
  assert.deepEqual(values, {
    schemaVersion: 1, id: 'classic', bestFor: [], mode: 'dark',
    colors: {
      background: '#080B16', surface: 'rgba(36, 42, 70, 0.62)', text: '#FFFFFF', muted: '#A0AEC0', accent: '#FF7A2F', accentEnd: '#FFB061',
      accent2: '#2DD4BF', onAccent: '#FFFFFF', line: 'rgba(255, 255, 255, 0.12)', ok: '#10B981', fail: '#EF4444', warn: '#F59E0B',
    },
    chart: ['#6366F1', '#A855F7', '#06B6D4', '#10B981', '#F59E0B', '#EF4444', '#0EA5E9', '#EC4899'],
    code: {
      background: 'rgba(10, 14, 28, 0.85)', bar: 'rgba(15, 23, 42, 0.85)', text: '#E2E8F0', comment: '#6B7280', string: '#FBBF24',
      keyword: '#C4B5FD', number: '#F87171', punctuation: '#94A3B8',
    },
    fonts: { heading: 'Be Vietnam Pro', body: 'Be Vietnam Pro', mono: 'system' },
    shape: { radius: 1, stroke: 1, shadow: 'soft' }, emphasis: 'glow', motion: { entrance: 'spring', pace: 1 },
    overrides: {
      tint: '#FFFFFF', gloss: 1, shade: 1, halo: '#6366F1', mark: '#FBBF24',
      title: { slide: ['#FFFFFF', '#AAB4C4', '#6F7888'], hero: ['#FFFFFF', '#AEB7C6', '#79828F'], shadow: 0.7 },
      backdrop: {
        glow: '#1A1F35', blobs: ['rgba(99, 102, 241, 0.28)', 'rgba(168, 85, 247, 0.22)', 'rgba(56, 189, 248, 0.18)'],
        photo: true, scrim: 'rgba(8, 11, 22, 0.40)',
      },
      overlay: { caption: 'rgba(36, 42, 70, 0.62)', card: 'rgba(8, 11, 22, 0.78)' },
      hero: {
        name: '#F4F7FB', soft: '#CDD6E3', muted: '#9AA3B2', eyebrow: '#F0A35A', eyebrowDot: '#FF8A3C', star: '#FFD479',
        chipAccent: '#F3A35A', chipBase: '#FF8C28', language: '#3B82F6',
      },
      terminal: {
        background: '#0B0F17', tint: '#FFFFFF', label: '#8B93A3', text: '#CDD6E3', prompt: '#5EEAD4', ok: '#6EE7B7', comment: '#7E8696',
        title: ['#FFFFFF', '#AEB7C6', '#79828F'],
      },
      browser: {
        repo: palette('#080B16', '#11182B', '#19233A', '#8B5CF6', '#F8FAFC', '#94A3B8'),
        stat: palette('#140A0A', '#211111', '#311918', '#F97316', '#FFF7ED', '#D6A68E'),
        terminal: palette('#030A08', '#07130F', '#0C2018', '#34D399', '#ECFDF5', '#86A99C'),
        popover: 'rgba(15, 23, 42, 0.92)',
      },
      confetti: ['#F59E0B', '#EF4444', '#10B981', '#0EA5E9', '#A855F7', '#FBBF24', '#FFFFFF'],
      tour: { focus: ['#22d3ee', '#60a5fa', '#a78bfa'], star: '#ffd166', pulse: '#ffc850', vignette: 0.55, shutter: '#000000' },
      paper: tokens.overrides.paper, // V36-C in tests/v36-paper-style.test.mjs
    },
  });
  assert.deepEqual(expandVisualStyle(tokens), tokens, 'expanding twice changes nothing');
});

test('V35-C: a style without overrides fills every key from its core', async () => {
  const tokens = expandVisualStyle(await styleFile('test-light'));
  const classic = expandVisualStyle(await styleFile('classic', builtInStyles));
  const keys = (value) => (value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, keys(item)])) : true);
  // `classic` leaves the page of a Tour to ds.css.
  const tourPage = keys({ page: 1, ink: 1, dim: 1, accentText: 1, accent2Text: 1, panel: 1, panelEdge: 1, tile: 1, tileEdge: 1 });
  assert.deepEqual(keys(tokens), { ...keys(classic), overrides: {
    ...keys(classic).overrides, presenter: true, tour: { ...keys(classic).overrides.tour, ...tourPage },
  } });
  const { colors, overrides } = tokens;
  assert.equal(colors.accentEnd, colors.accent);
  assert.equal(colors.line, 'rgba(27, 31, 36, 0.14)');
  assert.equal(overrides.shade, 0.35);
  assert.equal(overrides.backdrop.photo, false);
  assert.deepEqual(overrides.backdrop.blobs, ['rgba(29, 78, 137, 0.09)', 'rgba(29, 78, 137, 0.06)', 'rgba(29, 78, 137, 0.05)']);
  // A group that is set in part keeps the defaults of its other keys.
  const part = expandVisualStyle({ ...await styleFile('test-light'), overrides: { hero: { star: '#123456' } } });
  assert.deepEqual(part.overrides.hero, { ...overrides.hero, star: '#123456' });
});

test('V35-C: helpers apply shape and emphasis', async () => {
  const classic = expandVisualStyle(await styleFile('classic', builtInStyles));
  const same = styleHelpers(classic);
  assert.deepEqual([same.r(32), same.r(999), same.border(1.5), same.glow(0.45), same.halo(0.2), same.tint(0.06), same.shade(0.37), same.shadow('0 0 1px red')],
    [32, 999, 1.5, 'rgba(255, 122, 47, 0.45)', 'rgba(99, 102, 241, 0.2)', 'rgba(255, 255, 255, 0.06)', 'rgba(0, 0, 0, 0.37)', '0 0 1px red']);
  const flat = styleHelpers({ ...classic, shape: { radius: 0, stroke: 0.5, shadow: 'hard' }, emphasis: 'flat' });
  assert.deepEqual([flat.r(32), flat.r(999), flat.border(1), flat.border(8), flat.glow(0.45), flat.shadow('x')],
    [0, 0, 1, 4, 'rgba(255, 122, 47, 0)', '10px 10px 0 rgba(255, 255, 255, 0.12)']);
  assert.equal(styleHelpers({ ...classic, shape: { radius: 1.5, stroke: 1, shadow: 'none' } }).r(999), 999);
  assert.equal(opaque(classic.colors.surface, classic.colors.background), '#191E34');
});

test('V35-F: styleProblems names each problem once', async () => {
  const base = await styleFile('test-light');
  const edit = (change) => { const file = structuredClone(base); change(file); return file; };
  const cases = [
    ['unknown key', edit((file) => { file.colors.glow = '#FFFFFF'; }), 'colors.glow', 'schema'],
    ['chart of 7', edit((file) => { file.chart.pop(); }), 'chart', 'schema'],
    ['CSS in a color', edit((file) => { file.colors.surface = 'linear-gradient(red, blue)'; }), 'colors.surface', 'schema'],
    ['reserved ID', edit((file) => { file.id = 'auto'; }), 'id', 'schema'],
    ['unknown font', edit((file) => { file.fonts.heading = 'Comic Sans MS'; }), 'fonts.heading', 'font_unknown'],
    ['muted with 3.9', edit((file) => { file.colors.muted = '#787878'; }), 'colors.muted', 'contrast'],
  ];
  for (const [name, file, path, reason] of cases) {
    const problems = styleProblems(file);
    assert.deepEqual(problems.map((entry) => [entry.path, entry.reason]), [[path, reason]], name);
  }
  const [muted] = styleProblems(cases.at(-1)[1]);
  assert.equal(muted.expected, 4.5);
  assert.ok(muted.actual >= 3.9 && muted.actual < 4, String(muted.actual));
  assert.deepEqual(styleProblems(base, { directory: 'other' }), [{ path: 'id', reason: 'schema', actual: 'test-light', expected: 'other' }]);
});

test('V35-F: every built-in style and both fixtures are usable', async () => {
  for (const dir of [builtInStyles, fixtureStyles]) {
    for (const id of await readdir(dir)) assert.deepEqual(styleProblems(await styleFile(id, dir), { directory: id }), [], id);
  }
});

// ------------------------------------------------------------- literals ----

// The same in every style: window dots, the GitHub mark, scrims and text over photos, the flash of the end
// card, the page behind an intro picture, black behind the browser intro, clear ends and the watermark.
const FIXED = {
  'legacy/shared/BrowserIntro.tsx': ['#000000', '#28C840', '#FEBB2E', '#FF5F57', '#FFFFFF'],
  'legacy/shared/Watermark.tsx': ["'white'"],
  'legacy/NarrationCaption.tsx': ["'transparent'"],
  'legacy/slide/AmbientBackground.tsx': ['rgba(0,0,0,0)'],
  'legacy/slide/index.tsx': ['#FFFFFF'],
  'legacy/slide/slides/ImageSlide.tsx': ['#FFFFFF', 'rgba(0,0,0,0)', 'rgba(0,0,0,0)', 'rgba(0,0,0,0.35)', 'rgba(0,0,0,0.6)', 'rgba(0,0,0,0.66)', 'rgba(0,0,0,0.72)'],
  'legacy/slide/slides/Stat.tsx': ["'transparent'"],
  'legacy/slide/templates/kit.tsx': ["'transparent'", '#28C840', '#FEBC2E', '#FF5F57'],
  'legacy/slide/templates/repoCard.tsx': ['#0D1117', '#8B95A7', '#D8DEE9', '#FFFFFF'],
};
const SCANNED = ['legacy/slide/theme.ts', 'legacy/NarrationCaption.tsx', 'slide-flow.jsx',
  ...['BrowserIntro', 'ConfettiBurst', 'EndCardCTA', 'LowerThird', 'ProgressBar', 'TopicChipRail', 'Watermark'].map((name) => `legacy/shared/${name}.tsx`),
  ...['AmbientBackground', 'index', 'visual-style', 'SlideRenderer', 'SlideTransition'].map((name) => `legacy/slide/${name}.tsx`),
  ...['Bullets', 'Chart', 'Code', 'Comparison', 'ImageSlide', 'Logos', 'Quiz', 'Stat', 'Timeline', 'Title', 'Workflow'].map((name) => `legacy/slide/slides/${name}.tsx`),
  ...['bigStat', 'kit', 'repoCard', 'terminal'].map((name) => `legacy/slide/templates/${name}.tsx`)];

test('V35-D: only the fixed colors are left in the sources of the dark Slide', async () => {
  for (const file of SCANNED) {
    const source = (await readFile(join(kit, 'runtime', file), 'utf8')).replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:])\/\/.*$/gmu, '$1');
    const found = source.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|(['"])(?:white|black|transparent)\1/giu) ?? [];
    assert.deepEqual(found.map((value) => value.replaceAll('"', "'")).sort(), [...FIXED[file] ?? []].sort(), file);
    assert.doesNotMatch(source, /\d+,\s*\d+,\s*\d+['"`]/u, `${file} has a color triplet`);
  }
});

// -------------------------------------------------------------- project ----

// One WAV per scene: `[SEC=2.5]` in the narration sets its length, one second otherwise.
const fakeSpeech = `#!/usr/bin/env node
const { readFileSync, appendFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) console.log('vieneu-v35-fixture');
else {
  appendFileSync(join(__dirname, 'voice.log'), 'synthesized\\n');
  for (const line of readFileSync(value('--test_list'), 'utf8').trim().split('\\n')) {
    const { id, text } = JSON.parse(line);
    const seconds = /\\[SEC=([0-9.]+)\\]/.exec(text.replace(/[a-j](?=[a-j.]*\\])/g, (letter) => 'abcdefghij'.indexOf(letter)))?.[1] ?? '1';
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-t', seconds, '-ar', '48000', '-ac', '1', join(value('--res_dir'), id + '.wav')]);
  }
}
`;

/** A project with the fixture styles, the fixture voice and a Gateway that answers with `answer(prompt)`. */
async function project(t, { answer = () => '{}', sizes = { width: 540, height: 960, fps: 10 } } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v35-project-'));
  const state = { answer, prompts: [] };
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url === '/v1/catalog') return res.end(JSON.stringify({ entries: [{ workspace_id: 'v35', provider: 'codex', status: 'ready' }] }));
    if (!body) return res.end(JSON.stringify({ max_parallel: 1 }));
    const { prompt } = JSON.parse(body);
    state.prompts.push(prompt);
    return res.end(JSON.stringify({ run_id: `v35-${state.prompts.length}`, provider: 'codex', text: await state.answer(prompt) }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await rm(root, { recursive: true, force: true });
  });
  const stylesDir = join(root, 'styles');
  await cp(builtInStyles, stylesDir, { recursive: true });
  await cp(fixtureStyles, stylesDir, { recursive: true });
  await writeFile(join(root, 'voice.cjs'), fakeSpeech, { mode: 0o700 });
  await writeFile(join(root, 'voice.log'), '');
  // Without partial raster the same page gives the same pixels every time.
  const browserBin = join(root, 'browser.sh');
  await writeFile(browserBin, `#!/bin/sh\nexec '${await findBrowser(process.env)}' --disable-partial-raster "$@"\n`, { mode: 0o700 });
  await writeFile(join(root, 'contentkit.yaml'), stringify({
    schemaVersion: 1, paths: { cacheDir: join(shared, 'cache') },
    ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: `http://127.0.0.1:${server.address().port}`, provider: 'codex', workspaceId: 'v35', stream: false,
    } } },
    captions: { mode: 'segment', language: 'vi' }, tools: { browserBin },
    tts: { defaultProfileByLanguage: { vi: 'fixture' }, profiles: { fixture: {
      engine: 'vieneu', language: 'vi', pythonBin: join(root, 'voice.cjs'), model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
      voice: { kind: 'model-default' }, tempo: 1,
    } } },
  }));
  const probe = join(root, 'probe.jsonl');
  const env = { ...process.env, [ENV_LOCK_FILE]: join(root, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(root, 'lock-state') };
  const app = createApp(await loadConfig(join(root, 'contentkit.yaml'), { cwd: root, env: { ...env, CONTENTKIT_RENDER_PROBE: probe } }), { stylesDir });
  /** A built-in template at the size of the comparison clips. */
  const pack = async (id) => {
    const path = join(root, 'packs', id);
    if (!await access(path).then(() => true, () => false)) {
      const library = join(templatesDir, 'frame-library', id);
      await cp(await access(library).then(() => library, () => join(templatesDir, id)), path, { recursive: true });
      const yaml = join(path, 'template.yaml');
      // A fixed Tour theme: without this the theme changes with every run.
      let text = (await readFile(yaml, 'utf8')).replace(/^tourThemes: .*\n/mu, '');
      if (sizes) text = text.replace(/\bwidth: \d+/u, `width: ${sizes.width}`).replace(/\bheight: \d+/u, `height: ${sizes.height}`).replace(/\bfps: \d+/u, `fps: ${sizes.fps}`);
      await writeFile(yaml, text);
    }
    return { templatePath: path };
  };
  const made = async (run) => ({
    run, data: formatRunStatusData(run), file: run.video?.output, renderKey: run.video?.checkpoints.render.key, sha256: run.video?.sha256,
    lines: (await readFile(probe, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter(({ slides }) => slides),
  });
  return {
    root, state, app, pack, stylesDir, runDir: (id) => join(root, 'data/runs', id),
    async render(plan, template, options = {}) {
      await rm(probe, { force: true });
      return made(await app.renderPlan(plan, await pack(template), options));
    },
    async again(id, options = {}) {
      await rm(probe, { force: true });
      return made(await app.render(id, options));
    },
    made,
    syntheses: async () => (await readFile(join(root, 'voice.log'), 'utf8')).split('\n').filter(Boolean).length,
    editStyle: async (id, change) => {
      const file = join(stylesDir, id, 'visual-style.json');
      const style = await json(file);
      change(style);
      await writeFile(file, JSON.stringify(style));
    },
    async cli(...args) {
      const child = spawn(process.execPath, [cliFile, ...args, '--json'], { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] });
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
      const [code] = await once(child, 'close');
      return { code, output: JSON.parse(stdout) };
    },
  };
}

const styled = (styleId) => ({ videoSettings: { styleId } });
const slidePlan = (...layouts) => ({
  schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata: { title: 'V35', description: 'V35', hashtags: ['#v35'] },
  scenes: layouts.map((layout, index) => ({ id: `s${index + 1}`, narration: `Cảnh số ${index + 1}.`, layout })),
});
const bullets = { kind: 'bullets', heading: 'Ý chính', items: ['Một ý'] };
/** A legacy frame config with one page, imported without the AI phases. */
const framePlan = {
  title: 'V35', narrativeContractVersion: 1, selectedHook: 'a', hookVariants: [{ id: 'a', text: 'Một' }, { id: 'b', text: 'Hai' }, { id: 'c', text: 'Ba' }],
  musicMood: 'technology', sourceCoverage: [{ topic: 'V35', frameIds: ['s1'] }],
  frames: [{ id: 's1', role: 'takeaway', layout: 'hero', motion: 'calm', transition: 'cut', captionStyle: 'kinetic', safeZoneProfile: 'universal-short',
    narration: 'Một cảnh.', brief: 'Trang trắng.' }],
  tiktokMetadata: { title: 'V35', hashtags: ['v35'], description: 'V35' },
  pages: { s1: `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>body{margin:0;width:1080px;height:1920px;background:#fff}</style></head>
<body><div id="presenter"></div><h1 id="t" style="margin:0;position:absolute;left:100px;top:200px;color:#111">V35</h1><script>const tl=gsap.timeline({paused:true});tl.to('#t',{opacity:1,duration:0.2});
window.__timelines=window.__timelines||{};window.__timelines.main=tl;window.__hvPlayAll=()=>tl.play(0);</script></body></html>` },
};
const clipPlan = (name) => slideClipPlan(clips, clips.clips[name]);

// --------------------------------------------------------------- pixels ----

/** Mean colors of a 54x96 grid of areas, for each frame. */
async function areas(file) {
  const { stdout } = await exec('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-vf', 'scale=54:96:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer', maxBuffer: 1024 * 1024 * 1024 });
  const size = 54 * 96;
  return Array.from({ length: stdout.length / size / 3 }, (_frame, frame) => Array.from({ length: size }, (_area, index) => {
    const at = (frame * size + index) * 3;
    return [stdout[at], stdout[at + 1], stdout[at + 2]];
  }));
}
const rgb = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
const distance = (a, b) => Math.max(...a.map((value, index) => Math.abs(value - b[index])));
const count = (frames, hex, slack = 5) => frames.flat().filter((color) => distance(color, rgb(hex)) <= slack).length;
/** The color most areas of a frame have, in steps of 8. */
function mostCommon(frame) {
  const groups = Map.groupBy(frame, (color) => color.map((value) => value >> 3).join());
  const [largest] = [...groups.values()].sort((a, b) => b.length - a.length);
  return [0, 1, 2].map((channel) => largest.reduce((sum, color) => sum + color[channel], 0) / largest.length);
}

const cssColor = (color) => {
  const [r, g, b, a = 1] = color.match(/[\d.]+/gu).map(Number);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
};
/** Lowest contrast of a probed text over every color that can lie behind it. */
function textContrast({ colors, layers }) {
  const grounds = layers.reduceRight((below, layer) => layer.flatMap((color) => below.map((ground) => opaque(cssColor(color), ground))), ['#000000']);
  return Math.min(...colors.flatMap((color) => grounds.map((ground) => contrast(opaque(cssColor(color), ground), ground))));
}

// ------------------------------------------------------------ comparison ----

test('V35-A: the 11 clips use valid plans', async () => {
  // V36-B checks the paper clips.
  const own = Object.entries(clips.clips).filter(([name]) => !name.startsWith('paper-'));
  assert.deepEqual(own.map(([name]) => name), ['slide-a', 'slide-b', 'slide-c', 'slide-repo', 'slide-stat', 'slide-terminal', 'slide-flow',
    'tour-repo', 'tour-stat', 'tour-terminal', 'frame-intro']);
  for (const [name, { kind, template }] of own) {
    if (kind === 'slide') assert.ok(validateTemplatePlan(await resolveTemplate(join(templatesDir, template)), clipPlan(name), name));
  }
});

test('V35-B: a small change of color fails the comparison although SSIM is above the limit', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'contentkit-v35-compare-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bar = async (name, color) => {
    await ffmpeg('-f', 'lavfi', '-i', 'color=c=0x080B16:s=540x960:r=10', '-t', '0.5', '-vf', `drawbox=x=40:y=400:w=300:h=60:color=${color}:t=fill,format=yuv420p`,
      '-c:v', 'libx264', '-crf', '12', join(dir, name));
    return join(dir, name);
  };
  const [orange, same, red] = [await bar('a.mp4', '0xFF7A2F'), await bar('b.mp4', '0xFF7A2F'), await bar('c.mp4', '0xFF4A2F')];
  assert.equal((await compareVideos(orange, same)).same, true);
  const changed = await compareVideos(orange, red);
  assert.ok(changed.worst.ssim >= 0.99, `SSIM ${changed.worst.ssim}`);
  assert.ok(changed.worst.color > 4, `color ${changed.worst.color}`);
  assert.equal(changed.same, false);
});

// --------------------------------------------------------------- renders ----

for (const style of ['test-light', 'test-dark']) {
  test(`V35-E: ${style} leaves nothing of classic in the dark Slide`, { timeout: 1_800_000 }, async (t) => {
    const p = await project(t);
    const { colors } = (await loadVisualStyle(style, { stylesDir: fixtureStyles })).tokens;
    for (const name of ['slide-a', 'slide-b', 'slide-c', 'slide-repo', 'slide-stat', 'slide-terminal']) {
      const { template } = clips.clips[name];
      const { run, lines, file, data } = await p.render(clipPlan(name), template, styled(style));
      assert.deepEqual([data.styleId, data.styleApplied], [style, true]);
      // The end card is the clip of the channel, and an image scene shows a dark blue picture under a scrim.
      const pictured = new Set(lines.filter(({ slides }) => slides.some(({ kind }) => kind === 'image')).map(({ frame }) => frame));
      const frames = (await areas(file)).slice(0, run.video.media.bodyFrames).filter((_areas, frame) => !pictured.has(frame));
      assert.equal(count(frames, '#FF7A2F'), 0, `${name} shows the old accent`);
      assert.equal(count(frames, '#080B16'), 0, `${name} shows the old background`);
      if (name === 'slide-a') assert.ok(distance(mostCommon(frames[12]), rgb(colors.background)) <= 16, `${name}: ${mostCommon(frames[12])}`);
      const texts = lines.flatMap(({ style: drawn, slides }) => drawn.texts
        // A photo lies behind the heading of an image, and an emoji brings its own colors.
        .filter(({ slideId, text }) => slides.find(({ id }) => id === slideId).kind !== 'image' && !/^\p{Extended_Pictographic}$/u.test(text)));
      assert.ok(texts.length > 20, `${name} measured ${texts.length} texts`);
      for (const text of texts) {
        const value = textContrast(text);
        assert.ok(value >= 4.5, `${name} ${text.slideId} "${text.text}" ${value.toFixed(2)} ${JSON.stringify([text.colors, text.layers])}`);
      }
      const heading = texts.find(({ font }) => font.startsWith('"JetBrains Mono"'));
      assert.ok(heading, `${name} uses the heading font`);
    }
  });
}

test('V35-G: an unknown style is refused before anything starts', { timeout: 120_000 }, async (t) => {
  const p = await project(t);
  await writeFile(join(p.root, 'plan.json'), JSON.stringify(slidePlan(bullets)));
  const commands = [
    ['run', '--template', 'editorial-vertical', '--text', 'Một nguồn.'], ['generate', '--template', 'editorial-vertical', '--text', 'Một nguồn.'],
    ['render', '--plan', 'plan.json', '--template', 'editorial-vertical'],
  ];
  for (const command of commands) {
    for (const styleId of ['auto', 'nope', 'Classic']) {
      const requestId = `${command[0]}-${styleId}`;
      const { code, output } = await p.cli(...command, '--video-settings', JSON.stringify({ styleId }), '--request-id', requestId);
      assert.equal(code, 2, requestId);
      assert.equal(output.error.retryable, false);
      if (styleId === 'Classic') assert.equal(output.error.code, 'invalid_arguments', requestId);
      else {
        assert.equal(output.error.code, 'visual_style_not_found', requestId);
        assert.deepEqual(output.error.details, { styleId, available: ['classic', 'copper-serif', 'electric', 'mint-pop', 'night-coral', 'organic', 'phosphor', 'plum-serif', 'poster', 'signal-orange', 'swiss'] });
      }
      assert.equal(await p.app.requests.lookup(requestId), null, `${requestId} is not reserved`);
    }
  }
  await assert.rejects(p.app.run({ source: { kind: 'text', value: 'Một nguồn.' }, language: 'vi', template: 'editorial-vertical' }, styled('nope')),
    ({ code, details }) => code === 'visual_style_not_found' && details.available[0] === 'classic' && ['swiss', 'test-dark', 'test-light'].every((id) => details.available.includes(id)));
  assert.equal(p.state.prompts.length, 0);
  assert.deepEqual((await readdir(p.runDir('')).catch(() => [])).filter((name) => /^[0-9a-f]{8}-/u.test(name)), []);
  assert.equal(p.app.history.countTemplateRuns('editorial-vertical'), 0, 'no reservation');
});

test('V35-H: explicit classic equals no setting', { timeout: 600_000 }, async (t) => {
  const p = await project(t);
  const plan = slidePlan({ kind: 'repo', heading: 'octo/kit', subheading: 'Một bộ công cụ', repository: 'octo/kit', stars: 10 });
  const plain = await p.render(plan, 'repo-card');
  const classic = await p.render(plan, 'repo-card', styled('classic'));
  assert.equal(classic.renderKey, plain.renderKey);
  // The same inputs give the same key. The pixels may differ by a hair between two renders of one key: see `compare-renders`.
  const score = await ssim(classic.file, plain.file);
  assert.ok(score >= 0.999, `SSIM ${score}`);
  assert.equal('styleId' in plain.data, false);
  assert.deepEqual([classic.data.styleId, classic.data.styleApplied, 'styleReason' in classic.data], ['classic', true, false]);
  assert.equal(classic.run.generation.styleId, 'classic');
  assert.equal('styleHash' in classic.run.generation, false);
  assert.deepEqual(await readdir(join(p.runDir(classic.run.id), 'references')).catch(() => []), []);
});

test('V35-I: a template without a style surface accepts the setting and ignores it', { timeout: 1_800_000 }, async (t) => {
  const p = await project(t, { sizes: null });
  const plans = {
    'ads-vertical': await json(join(templatesDir, 'ads-vertical/examples/plan.json')),
    'frame-swiss-grid': framePlan,
  };
  for (const [template, plan] of Object.entries(plans)) {
    const plain = await p.render(plan, template);
    const sent = await p.render(plan, template, styled('test-light'));
    assert.equal(sent.data.state, 'rendered', template);
    assert.deepEqual([sent.data.styleId, sent.data.styleApplied, sent.data.styleReason], ['test-light', false, 'template_unsupported'], template);
    assert.equal(sent.run.generation.styleIgnored, 'test-light');
    assert.equal('styleId' in sent.run.generation, false);
    assert.equal(sent.renderKey, plain.renderKey, `${template} render key`);
  }
});

test('V35-J: a run keeps the style it started with', { timeout: 600_000 }, async (t) => {
  const p = await project(t);
  const plan = slidePlan(bullets);
  const interrupted = async () => {
    const abort = new AbortController();
    const error = await p.render(plan, 'editorial-vertical', { ...styled('test-light'), signal: abort.signal,
      onVideoStage: (stage) => { if (stage === 'render') abort.abort(); } }).then(() => null, (failure) => failure);
    assert.ok(error?.runId, 'the render is stopped');
    return error.runId;
  };
  const [first, second] = [await interrupted(), await interrupted()];
  const { background } = (await loadVisualStyle('test-light', { stylesDir: p.stylesDir })).tokens.colors;
  await p.editStyle('test-light', (style) => { style.colors.background = '#FFFFFF'; style.colors.surface = '#F4F1EA'; });
  const resumed = await p.made(await p.app.resume(first));
  assert.ok(distance(mostCommon((await areas(resumed.file))[5]), rgb(background)) <= 12, String(mostCommon((await areas(resumed.file))[5])));

  const { styleHash } = (await p.app.status(second)).generation;
  const pinned = join(p.runDir(second), 'references', `style-${styleHash}.json`);
  const bytes = await readFile(pinned);
  bytes[bytes.length - 2] ^= 1;
  await writeFile(pinned, bytes);
  await assert.rejects(p.app.resume(second), /style snapshot integrity mismatch/u);
});

test('V35-K: a new render keeps, replaces or removes the style', { timeout: 600_000 }, async (t) => {
  const p = await project(t);
  const made = await p.render(slidePlan(bullets), 'editorial-vertical', styled('test-light'));
  const { id } = made.run;
  const spoken = await p.syntheses();
  await rm(join(p.stylesDir, 'test-light'), { recursive: true });
  const kept = await p.again(id);
  assert.equal(kept.renderKey, made.renderKey);
  assert.deepEqual([kept.data.styleId, kept.run.generation.styleHash], ['test-light', made.run.generation.styleHash]);
  assert.equal((await p.again(id, styled('test-light'))).renderKey, made.renderKey, 'the same ID keeps the pinned copy');
  const dark = await p.again(id, styled('test-dark'));
  assert.equal(dark.data.styleId, 'test-dark');
  assert.notEqual(dark.renderKey, made.renderKey);
  const { background } = (await loadVisualStyle('test-dark', { stylesDir: p.stylesDir })).tokens.colors;
  assert.ok(distance(mostCommon((await areas(dark.file))[5]), rgb(background)) <= 16);
  const classic = await p.again(id, styled('classic'));
  assert.deepEqual([classic.run.generation.styleId, classic.run.generation.styleHash], ['classic', undefined]);
  assert.equal(classic.renderKey, (await p.render(slidePlan(bullets), 'editorial-vertical')).renderKey);
  assert.equal(p.state.prompts.length, 0);
  assert.equal(await p.syntheses(), spoken, 'no new voice');
});

test('V35-L: drafts made from a draft keep its style', { timeout: 600_000 }, async (t) => {
  const p = await project(t);
  p.state.answer = () => slideAnswer({ points: 2, words: 66, seconds: 4 });
  const draft = await p.app.generate({ source: { kind: 'text', value: 'Một nguồn để viết.' }, language: 'vi', ...await p.pack('editorial-vertical') }, styled('test-light'));
  const { styleHash } = draft.generation;
  assert.match(styleHash, /^[a-f0-9]{64}$/u);
  await p.editStyle('test-light', (style) => { style.colors.accent = '#7B2D8B'; });
  const plan = await json(join(p.runDir(draft.id), 'generation/plan.json'));
  const revised = await p.app.forkDraft(draft.id, plan, { commandRequestId: 'revise' });
  const regenerated = await p.app.forkDraft(draft.id, undefined, { commandRequestId: 'regenerate' });
  for (const child of [revised, regenerated]) {
    assert.deepEqual([child.generation.styleId, child.generation.styleHash], ['test-light', styleHash]);
    await access(join(p.runDir(child.id), 'references', `style-${styleHash}.json`));
  }
  const { file, data } = await p.again(revised.id);
  assert.equal(data.styleId, 'test-light');
  const frames = await areas(file);
  assert.equal(count(frames, '#080B16'), 0);
  assert.ok(distance(mostCommon(frames[5]), rgb('#F4F1EA')) <= 12);
});

test('V35-M: the color of a chart item is used by classic only', { timeout: 600_000 }, async (t) => {
  const p = await project(t);
  const plan = slidePlan({ kind: 'chart', heading: 'Số lần tải', chart: 'donut', items: [{ label: 'Một', value: 9, color: '#123456' }, { label: 'Hai', value: 1 }] });
  plan.scenes[0].narration = '[SEC=2] Một biểu đồ.';
  const seen = async (styleId) => count((await areas((await p.render(plan, 'editorial-vertical', styled(styleId))).file)).slice(-3), '#123456', 8);
  assert.ok(await seen('classic') > 20);
  assert.equal(await seen('test-light'), 0);
});

test('V35-N: a missing font file stops the render and names the font', { timeout: 600_000 }, async (t) => {
  const p = await project(t);
  FONT_CATALOG['Missing Sans'] = { package: '@fontsource/jetbrains-mono', weights: [450], subsets: ['latin', 'vietnamese'] };
  t.after(() => { delete FONT_CATALOG['Missing Sans']; });
  await p.editStyle('test-light', (style) => { style.fonts.heading = 'Missing Sans'; });
  const error = await p.render(slidePlan(bullets), 'editorial-vertical', styled('test-light')).then(() => null, (failure) => failure);
  assert.match(error.message, /Font Missing Sans cannot be read/u);
  assert.equal((await p.app.status(error.runId)).video.state, 'failed');
  assert.deepEqual(await readdir(join(p.root, 'exports')).catch(() => []), []);
});

test('V35-O: a style without a background photo hides the one of the brand profile', { timeout: 600_000 }, async (t) => {
  const p = await project(t);
  const brandProfile = join(p.root, 'brand');
  await mkdir(brandProfile);
  await ffmpeg('-f', 'lavfi', '-i', 'color=c=red:s=1080x1920', '-frames:v', '1', join(brandProfile, 'background.png'));
  await ffmpeg('-f', 'lavfi', '-i', 'color=c=lime:s=512x512', '-frames:v', '1', join(brandProfile, 'logo.png'));
  await writeFile(join(brandProfile, 'brand.json'), JSON.stringify({ schemaVersion: 1, label: '@kenhthu', logo: 'logo.png', background: 'background.png' }));
  const red = (frames) => frames.flat().filter(([r, g, b]) => r - Math.max(g, b) > 60).length;
  const shown = await p.render(slidePlan(bullets), 'editorial-vertical', { brandProfile });
  assert.ok(red(await areas(shown.file)) > 1000, 'classic shows the photo');
  assert.deepEqual(shown.data.brand.warnings, []);
  const { file, data } = await p.render(slidePlan(bullets), 'editorial-vertical', { brandProfile, ...styled('test-light') });
  const frames = await areas(file);
  assert.equal(red(frames), 0);
  assert.deepEqual(data.brand.warnings, ['background_hidden_by_style']);
  assert.equal(data.brand.label, '@kenhthu');
  const { x, y } = data.brand.logo;
  const [r, g, b] = frames.at(-3)[Math.floor((y + 90) / 20) * 54 + Math.floor((x + 90) / 20)];
  assert.ok(g - Math.max(r, b) > 40, `logo color ${[r, g, b]}`);
});

test('V35-P: shape, emphasis and entrance change the cards and not the layout', { timeout: 600_000 }, async (t) => {
  const p = await project(t);
  const plan = clipPlan('slide-a');
  plan.scenes = plan.scenes.map((scene) => ({ ...scene, narration: `[SEC=3] ${scene.narration}` }));
  const round = await p.render(plan, 'editorial-vertical', styled('test-light'));
  await p.editStyle('test-light', (style) => {
    Object.assign(style, { shape: { radius: 0, stroke: 1, shadow: 'hard' }, emphasis: 'flat', motion: { entrance: 'fade', pace: 1 } });
  });
  const square = await p.render(plan, 'editorial-vertical', styled('test-light'));
  const { accent } = (await loadVisualStyle('test-light', { stylesDir: p.stylesDir })).tokens.colors;
  const halo = new RegExp(`rgba?\\(${rgb(accent).join(', ')}(?:, 0\\.\\d+)?\\) 0px 0px`, 'u');
  // The last frame of each scene before its transition, when everything is at rest.
  const rest = ({ lines }, id) => lines.filter(({ slides }) => slides.length === 1 && slides[0].id === id).at(-1);
  const boxes = (line) => line.style.texts.map(({ text, bounds }) => [text, ...['x', 'y', 'width', 'height'].map((key) => Math.round(bounds[key] * 2) / 2)]);
  for (const { id } of plan.scenes) {
    assert.deepEqual(boxes(rest(square, id)), boxes(rest(round, id)), `${id} texts at rest`);
    const cards = rest(square, id).style.cards;
    for (const { radius, shadow } of cards) {
      assert.ok(['0px', '50%'].includes(radius), `${id} radius ${radius}`);
      assert.doesNotMatch(shadow, halo, id);
    }
    if (id !== 'title') assert.ok(cards.some(({ shadow }) => / 10px 10px 0px 0px/u.test(shadow)), `${id} has a hard shadow`);
  }
  assert.ok(rest(round, 'code').style.cards.some(({ shadow }) => halo.test(shadow)), 'glow draws the accent halo');
  // The last bullet enters after the transition of its slide, so only its own entrance can move it.
  const moves = ({ lines }) => new Set(lines.filter(({ slides, frame }) => slides.length === 1 && slides[0].id === 'bullets' && frame >= lines.find((line) => line.slides.some(({ id }) => id === 'bullets')).frame + 8)
    .flatMap(({ style }) => style.texts.filter(({ text }) => text === 'Có biểu tượng').map(({ bounds }) => Math.round(bounds.x)))).size;
  assert.ok(moves(round) > 1, 'spring moves the bullet');
  assert.equal(moves(square), 1, 'fade does not');
});

test('V35-Q: the kit reports its styles', { timeout: 120_000 }, async (t) => {
  const p = await project(t);
  const [profiles, styles, templates] = [await p.cli('ai-profiles'), await p.cli('styles', 'list'), await p.cli('templates', 'list', '--details')];
  assert.equal(profiles.output.data.supportsVisualStyles, true);
  // V38-H checks the hash and the previews of each style, and V39-G the others.
  assert.equal(styles.output.data.styles.length, 11);
  const [{ hash: _hash, previews: _previews, ...classic }] = styles.output.data.styles;
  assert.deepEqual(classic, {
    id: 'classic', title: 'Cổ điển', description: 'Nền tối, nhấn cam. Phong cách mặc định của kênh.', mode: 'dark', bestFor: [],
    fonts: { heading: 'Be Vietnam Pro', body: 'Be Vietnam Pro' },
    colors: { background: '#080B16', surface: '#191E34', text: '#FFFFFF', muted: '#A0AEC0', accent: '#FF7A2F', accent2: '#2DD4BF' },
  });
  const surfaces = templates.output.data.templates.map(({ id, styleSurface }) => [id, styleSurface]);
  assert.deepEqual(surfaces.filter(([, surface]) => surface), [
    ['editorial-chibi-vertical', 'slide'], ['editorial-vertical', 'slide'], ['html-tour-generated', 'tour'], ['repo-card', 'slide'],
    ['repo-tour', 'tour'], ['slide-algorithm', 'slide'], ['slide-mixed-a', 'paper'],
  ]);
  assert.equal(surfaces.filter(([, surface]) => surface === null).length, 34);

  await t.test('V35-Q: the Studio fixtures match', async (sub) => {
    const [list, run] = await Promise.all(['styles-list.json', 'run.styled.json']
      .map((name) => json(join(studioFixtures, name)).catch((error) => { if (error.code === 'ENOENT') return null; throw error; })));
    if (!list || !run) return sub.skip('the Studio checkout next to this repository has no V35 fixtures');
    const { hash: _listHash, previews: _listPreviews, ...listed } = list.data.styles.find(({ id }) => id === 'classic');
    assert.deepEqual(listed, classic);
    assert.deepEqual(Object.keys(run.data).filter((key) => key.startsWith('style')), ['styleId', 'styleApplied']);
  });
});
