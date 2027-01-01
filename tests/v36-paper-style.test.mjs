// V36: paper Slide tokens (docs/07-implementation/05-tasks/22-V36.md).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { contrast, expandVisualStyle, mix, onPaper, opaque } from '../runtime/visual-style.mjs';
import { compareVideos, GOLDEN_SIZE, loadClips, renderClip, slideClipPlan } from '../scripts/compare-renders.mjs';
import { createApp, ENV_LOCK_FILE, ENV_LOCK_STATE_DIR, loadConfig } from '../src/app/index.mjs';
import { formatRunStatusData } from '../src/services/cli-v1.mjs';
import { findBrowser } from '../src/services/media/settings.mjs';
import { resolveTemplate, validateTemplatePlan } from '../src/services/template.mjs';
import { builtInStyles, loadVisualStyle, styleProblems } from '../src/services/visual-styles.mjs';
import { slideAnswer } from './support/content-plans.mjs';
import { assertMatchesGolden, readGolden } from './support/visual.mjs';

const exec = promisify(execFile);
const kit = fileURLToPath(new URL('../', import.meta.url));
const templatesDir = join(kit, 'templates');
const goldenDir = join(kit, 'fixtures/visual-golden/paper/mixed-a');
const fixtureStyles = `${kit}fixtures/v1/visual-styles/`;
const studioFixtures = fileURLToPath(new URL('../../content-studio-ui/contracts/fixtures/v1/valid/content-lineup/', import.meta.url));
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
// Awaited before the first test: a test file that waits between its tests can end before the later ones start.
const clips = await loadClips();
const PAPER_CLIPS = ['paper-a', 'paper-b', 'paper-c', 'paper-d', 'paper-e', 'paper-dark'];
const shared = await mkdtemp(join(tmpdir(), 'contentkit-v36-'));
after(() => rm(shared, { recursive: true, force: true }));
const styleFile = (id, dir = fixtureStyles) => json(`${dir}${id}/visual-style.json`);
const tokensOf = async (id, stylesDir = fixtureStyles) => (await loadVisualStyle(id, { stylesDir })).tokens;

// --------------------------------------------------------------- tokens ----

test('V36-C: classic holds the paper colors from before there were styles', async () => {
  // Copied by hand from runtime/legacy/slide at edbff42.
  assert.deepEqual(expandVisualStyle(await styleFile('classic', builtInStyles)).overrides.paper, {
    background: '#FDFDFC', ink: '#20252B', accent: '#F28B3B', onAccent: '#20252B', muted: '#6B7178', grid: 'rgba(76, 90, 105, 0.036)',
    card: '#FFFFFF', track: '#ECEEED', active: '#FEF3C7', step: '#FFF1DF', screen: '#E0F2FE', phone: '#F5F7F4', row: '#F5F5F4',
    idle: '#E8E5DD', floor: '#C8C5BC', cast: '#172033',
    code: { background: '#20252B', text: '#FFFFFF', gutter: '#6B7178' },
    terminal: { background: '#20252B', bar: '#343B42', edge: '#555E67', text: '#FDFDFC' },
    shadow: 'hard',
  });
});

test('V36-C: another style gets its paper from the core', async () => {
  const file = await styleFile('test-dark');
  const { colors, code, overrides: { paper } } = expandVisualStyle(file);
  const card = opaque(colors.surface, colors.background);
  assert.equal(mix('#000000', '#FFFFFF', 0.5), '#808080');
  assert.deepEqual(paper, {
    background: colors.background, ink: colors.text, accent: colors.accent, onAccent: colors.onAccent, muted: colors.muted,
    grid: 'rgba(242, 247, 243, 0.05)', card, track: mix(card, colors.text, 0.08), active: mix(card, colors.accent, 0.18),
    step: mix(card, colors.accent, 0.1), screen: mix(card, colors.accent2, 0.15), phone: mix(card, colors.text, 0.04),
    row: mix(card, colors.text, 0.04), idle: mix(card, colors.text, 0.12), floor: mix(colors.background, colors.text, 0.25), cast: colors.text,
    code: { background: code.background, text: code.text, gutter: code.comment },
    terminal: { background: code.background, bar: code.bar, edge: mix(code.background, code.text, 0.25), text: code.text },
    shadow: 'soft',
  });
  // A key made from another one follows the value the style sets for it, also inside a group.
  const own = expandVisualStyle({ ...file, overrides: { paper: { card: '#102030', terminal: { text: '#FFFFFF' } } } }).overrides.paper;
  assert.equal(own.active, mix('#102030', colors.accent, 0.18));
  assert.deepEqual(own.terminal, { ...paper.terminal, text: '#FFFFFF', edge: mix(code.background, '#FFFFFF', 0.25) });
  assert.deepEqual(own.code, paper.code);
});

test('V36-I: styleProblems names the paper color that is too close', async () => {
  const base = await styleFile('test-light');
  const problems = (paper) => styleProblems({ ...base, overrides: { paper } }).map(({ path, reason }) => [path, reason]);
  assert.deepEqual(problems({ card: '#2A2F36' }), [['overrides.paper.card', 'contrast']]);
  assert.deepEqual(problems({ ink: '#9AA0A6' }), [['overrides.paper.ink', 'contrast']]);
  assert.deepEqual(problems({ active: '#3A3F46' }), [['overrides.paper.active', 'contrast']]);
  assert.deepEqual(problems({ onAccent: '#1D4E89' }), [['overrides.paper.onAccent', 'contrast']]);
  assert.deepEqual(problems({ code: { gutter: '#F0F0F0' } }), [['overrides.paper.code.gutter', 'contrast']]);
  assert.deepEqual(problems({ terminal: { bar: '#3A3F46' } }), [['overrides.paper.terminal.bar', 'contrast']]);
  assert.deepEqual(problems({ paper: '#FFFFFF' }), [['overrides.paper.paper', 'schema']]);
  const [{ actual, expected }] = styleProblems({ ...base, overrides: { paper: { card: '#2A2F36' } } });
  assert.deepEqual([actual < 1.5, expected], [true, 4.5]);
});

test('V36-D: only the window dots are left as color literals in the paper files', async () => {
  const files = ['paperTheme.ts', ...['EditorialScenes', 'PaperEvidence', 'PaperScenes', 'Stickman', 'Terminal'].map((name) => `slides/${name}.tsx`)];
  for (const file of files) {
    const source = (await readFile(join(kit, 'runtime/legacy/slide', file), 'utf8')).replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:])\/\/.*$/gmu, '$1');
    const found = source.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|(['"])(?:white|black|transparent)\1/giu) ?? [];
    assert.deepEqual(found.map((value) => value.toUpperCase()), file === 'slides/Terminal.tsx' ? ['#EF4444', '#F59E0B', '#10B981'] : [], file);
  }
});

test('V36-L: a dark scene on the sheet takes its colors from the paper tokens', async () => {
  for (const [id, dir] of [['classic', builtInStyles], ['test-light', fixtureStyles]]) {
    const file = await styleFile(id, dir);
    const tokens = expandVisualStyle({ ...file, overrides: { ...file.overrides, paper: { ...file.overrides?.paper, ink: '#101010' } } });
    const { colors, emphasis, overrides } = onPaper(tokens);
    const { paper } = tokens.overrides;
    assert.deepEqual([colors.background, colors.surface, colors.text, colors.muted, colors.accent, colors.onAccent],
      [paper.background, paper.card, '#101010', paper.muted, paper.accent, paper.onAccent], id);
    assert.deepEqual([emphasis, overrides.gloss, overrides.paper], ['flat', 0, paper], id);
  }
});

// -------------------------------------------------------------- golden ----

test('V36-B: the six paper clips have valid plans and a picture of every scene', async () => {
  const { kitSha, frames } = await readGolden(goldenDir);
  assert.match(kitSha, /^[0-9a-f]{40}$/u);
  assert.equal(frames.length, 30);
  for (const name of PAPER_CLIPS) {
    const clip = clips.clips[name];
    const template = await resolveTemplate(join(templatesDir, clip.template));
    const { assetIds } = clip.assets ? await resolveTemplate(join(templatesDir, clip.assets)) : template;
    validateTemplatePlan({ ...template, assetIds }, slideClipPlan(clips, clip), name);
    assert.deepEqual(frames.filter((entry) => entry.clip === name).map(({ file }) => file), clip.scenes.map(({ id }) => `${name}-${id}.png`));
  }
});

// Code and terminal use the monospace font of the Mac the pictures come from.
const goldenSkip = process.env.CI ? 'golden frames run locally with npm test' : false;
for (const name of PAPER_CLIPS) {
  test(`V36-A: ${name} matches its golden frames`, { timeout: 900_000, skip: goldenSkip }, async (t) => {
    const outDir = process.env.CONTENTKIT_VISUAL_OUT ?? await mkdtemp(join(shared, 'golden-'));
    const scores = await assertMatchesGolden(await renderClip(kit, clips, name, t, GOLDEN_SIZE), goldenDir, { clip: name, threshold: 0.98, outDir: join(outDir, name) });
    assert.equal(scores.length, clips.clips[name].scenes.length);
    t.diagnostic(scores.map(({ frame, ssim }) => `${frame}:${ssim.toFixed(4)}`).join(' '));
  });
}

test('V36-K: a wrong highlight color fails the comparison', { timeout: 900_000 }, async (t) => {
  const copy = await realpath(await mkdtemp(join(tmpdir(), 'contentkit-v36-tree-')));
  t.after(() => rm(copy, { recursive: true, force: true }));
  for (const name of ['src', 'runtime', 'templates', 'tests/support', 'package.json']) await cp(join(kit, name), join(copy, name), { recursive: true });
  await symlink(await realpath(join(kit, 'node_modules')), join(copy, 'node_modules'));
  const file = join(copy, 'runtime/styles/classic/visual-style.json');
  const style = await json(file);
  style.overrides.paper.active = '#FED7C7';
  await writeFile(file, JSON.stringify(style));
  const { same, worst } = await compareVideos(await renderClip(kit, clips, 'paper-c', t), await renderClip(copy, clips, 'paper-c', t));
  assert.equal(same, false);
  assert.ok(worst.color > 4, JSON.stringify(worst));
});

// -------------------------------------------------------------- project ----

// One WAV per scene: `[SEC=2.5]` in the narration sets its length, one second otherwise.
const fakeSpeech = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) console.log('vieneu-v36-fixture');
else for (const line of readFileSync(value('--test_list'), 'utf8').trim().split('\\n')) {
  const { id, text } = JSON.parse(line);
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', /\\[SEC=([0-9.]+)\\]/.exec(text.replace(/[a-j](?=[a-j.]*\\])/g, (letter) => 'abcdefghij'.indexOf(letter)))?.[1] ?? '1', '-ar', '48000', '-ac', '1', join(value('--res_dir'), id + '.wav')]);
}
`;

/** A project with the fixture styles, the fixture voice and a Gateway that gives `state.answer`. */
async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v36-project-'));
  const state = { answer: '{}', prompts: [] };
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url === '/v1/catalog') return res.end(JSON.stringify({ entries: [{ workspace_id: 'v36', provider: 'codex', status: 'ready' }] }));
    if (!body) return res.end(JSON.stringify({ max_parallel: 1 }));
    state.prompts.push(JSON.parse(body).prompt);
    return res.end(JSON.stringify({ run_id: `v36-${state.prompts.length}`, provider: 'codex', text: state.answer }));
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
  // Without partial raster the same page gives the same pixels every time.
  const browserBin = join(root, 'browser.sh');
  await writeFile(browserBin, `#!/bin/sh\nexec '${await findBrowser(process.env)}' --disable-partial-raster "$@"\n`, { mode: 0o700 });
  await writeFile(join(root, 'contentkit.yaml'), stringify({
    schemaVersion: 1, paths: { cacheDir: join(shared, 'cache') },
    ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: `http://127.0.0.1:${server.address().port}`, provider: 'codex', workspaceId: 'v36', stream: false,
    } } },
    captions: { mode: 'segment', language: 'vi' }, tools: { browserBin },
    tts: { defaultProfileByLanguage: { vi: 'fixture' }, profiles: { fixture: {
      engine: 'vieneu', language: 'vi', pythonBin: join(root, 'voice.cjs'), model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
      voice: { kind: 'model-default' }, tempo: 1,
    } } },
  }));
  const probe = join(root, 'probe.jsonl');
  const env = { ...process.env, [ENV_LOCK_FILE]: join(root, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(root, 'lock-state'), CONTENTKIT_RENDER_PROBE: probe };
  const app = createApp(await loadConfig(join(root, 'contentkit.yaml'), { cwd: root, env }), { stylesDir });
  /** A built-in template at the size of the comparison clips, with the pictures of `assets`. */
  const pack = async (id, assets) => {
    const path = await mkdtemp(join(root, 'pack-'));
    await cp(join(templatesDir, id), path, { recursive: true });
    if (assets) await cp(join(templatesDir, assets, 'assets'), join(path, 'assets'), { recursive: true });
    const yaml = join(path, 'template.yaml');
    const { width, height, fps } = clips.sizes.slide;
    await writeFile(yaml, `${(await readFile(yaml, 'utf8')).replace(/\bwidth: \d+/u, `width: ${width}`).replace(/\bheight: \d+/u, `height: ${height}`)
      .replace(/\bfps: \d+/u, `fps: ${fps}`)}${assets ? 'assetsDir: assets\n' : ''}`);
    return { templatePath: path };
  };
  const made = async (run) => ({
    run, data: formatRunStatusData(run), file: run.video.output,
    lines: (await readFile(probe, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter(({ slides }) => slides).sort((a, b) => a.frame - b.frame),
  });
  return {
    state, app, pack, stylesDir, made,
    async render(plan, template, styleId, assets) {
      await rm(probe, { force: true });
      return made(await app.renderPlan(plan, await pack(template, assets), styleId ? { videoSettings: { styleId } } : {}));
    },
    renderClip(name, styleId) {
      const clip = clips.clips[name];
      return this.render(clipPlan(name), clip.template, styleId, clip.assets);
    },
    editStyle: async (id, change) => {
      const file = join(stylesDir, id, 'visual-style.json');
      const style = await json(file);
      change(style);
      await writeFile(file, JSON.stringify(style));
    },
  };
}

/** The plan of a clip with the scene lengths of the clip, or `seconds` for every scene. */
function clipPlan(name, { seconds, scenes = clips.clips[name].scenes } = {}) {
  const clip = clips.clips[name];
  return slideClipPlan(clips, { ...clip, scenes: scenes.map((scene) => ({ ...scene, narration: `[SEC=${seconds ?? clip.seconds[scene.id] ?? 2}] ${scene.narration}` })) });
}

// --------------------------------------------------------------- pixels ----

/** Mean colors of a 54x96 grid of areas, for each frame. */
async function areas(file) {
  const { stdout } = await exec('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-vf', 'scale=54:96:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer', maxBuffer: 1024 * 1024 * 1024 });
  const size = 54 * 96;
  return Array.from({ length: stdout.length / size / 3 }, (_frame, frame) => Array.from({ length: size }, (_area, index) => [0, 1, 2].map((channel) => stdout[(frame * size + index) * 3 + channel])));
}
const rgb = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
const distance = (a, b) => Math.max(...a.map((value, index) => Math.abs(value - b[index])));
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

/** The last frame of a scene in which it is alone, when everything is at rest. */
const rest = (lines, id) => lines.filter(({ slides }) => slides.length === 1 && slides[0].id === id).at(-1);

// --------------------------------------------------------------- renders ----

for (const style of ['test-light', 'test-dark']) {
  test(`V36-E: ${style} leaves nothing of classic on the paper`, { timeout: 1_800_000 }, async (t) => {
    const p = await project(t);
    // Cards, code and ink that the old ones cannot be mistaken for.
    if (style === 'test-light') {
      await p.editStyle(style, ({ colors, code }) => {
        Object.assign(colors, { surface: '#DCEAF2', text: '#0B1A33' });
        code.background = '#E3EFDD';
      });
    }
    const { colors } = await tokensOf(style, p.stylesDir);
    for (const name of PAPER_CLIPS) {
      const { data, file, lines } = await p.renderClip(name, style);
      assert.deepEqual([data.styleId, data.styleApplied], [style, true]);
      const frames = await areas(file);
      for (const { id, layout } of clips.clips[name].scenes) {
        const line = rest(lines, id);
        if (name !== 'paper-dark' || layout.kind !== 'title') {
          assert.ok(distance(mostCommon(frames[line.frame]), rgb(colors.background)) <= 6, `${name} ${id}: ${mostCommon(frames[line.frame])}`);
        }
        if (layout.kind === 'image') continue;
        for (const old of ['#FDFDFC', '#20252B', '#F28B3B']) {
          const left = frames[line.frame].filter((color) => distance(color, rgb(old)) <= 2).length;
          assert.ok(left <= 2, `${name} ${id} has ${left} areas of ${old}`);
        }
        const [heading] = line.style.texts.filter(({ slideId, font }) => slideId === id && font.startsWith('"JetBrains Mono"'));
        assert.ok(heading, `${name} ${id} uses the heading font`);
        if (name === 'paper-e') assert.ok(textContrast(heading) >= 4.5, `${id} heading ${textContrast(heading)}`);
      }
    }
  });
}

test('V36-L: headings and texts of quiz, timeline and logos are readable on the white sheet of classic', { timeout: 900_000 }, async (t) => {
  const p = await project(t);
  const { lines } = await p.renderClip('paper-e');
  for (const { id, layout } of clips.clips['paper-e'].scenes) {
    const texts = rest(lines, id).style.texts.filter(({ slideId }) => slideId === id);
    const heading = texts.find(({ text }) => text === layout.heading);
    assert.ok(textContrast(heading) >= 3, `${id} heading ${textContrast(heading)}`);
    assert.ok(texts.length >= 7, `${id} measured ${texts.length} texts`);
    for (const text of texts) assert.ok(textContrast(text) >= 4.5, `${id} "${text.text}" ${textContrast(text).toFixed(2)} ${JSON.stringify([text.colors, text.layers])}`);
  }
});

test('V36-F: paper and dark Slides share the background of a style', { timeout: 900_000 }, async (t) => {
  const p = await project(t);
  const scene = (name, id) => clips.clips[name].scenes.find((entry) => entry.id === id);
  const plan = clipPlan('paper-b', { seconds: 3, scenes: [scene('paper-b', 'terminal'), scene('paper-e', 'quiz')] });
  const seen = [];
  for (const template of ['slide-mixed-a', 'editorial-vertical']) {
    const { file, lines } = await p.render(plan, template, 'test-light');
    const frames = await areas(file);
    seen.push(['terminal', 'quiz'].map((id) => mostCommon(frames[rest(lines, id).frame])));
  }
  const { background } = (await tokensOf('test-light')).colors;
  for (const index of [0, 1]) {
    assert.ok(distance(seen[0][index], rgb(background)) <= 6, String(seen[0][index]));
    assert.ok(distance(seen[0][index], seen[1][index]) <= 8, `${seen[0][index]} and ${seen[1][index]}`);
  }
});

test('V36-G: a style changes no movement that follows the narration', { timeout: 900_000 }, async (t) => {
  const p = await project(t);
  const scenes = [...clips.clips['paper-d'].scenes.slice(0, 4), ...clips.clips['paper-b'].scenes.filter(({ id }) => ['terminal', 'kinetic'].includes(id))];
  const plan = clipPlan('paper-b', { scenes });
  const [classic, dark] = [await p.render(plan, 'slide-mixed-a'), await p.render(plan, 'slide-mixed-a', 'test-dark')];
  const motion = ({ lines }) => lines.map(({ frame, motion: parts }) => [frame, parts]);
  assert.deepEqual(motion(dark), motion(classic));
  const values = (name) => new Set(classic.lines.flatMap(({ motion: parts }) => parts.filter(([, part]) => part === name).map(([, , text, shapes]) => text + JSON.stringify(shapes))));
  assert.ok(values('figure').size > 40, `${values('figure').size} poses`);
  assert.ok(values('typed').size > 10);
  assert.equal(values('phrase').size, 3);
});

test('V36-H: shape, entrance and pace change the cards and not the layout', { timeout: 900_000 }, async (t) => {
  const p = await project(t);
  // The fonts of classic, so that texts have the same size.
  await p.editStyle('test-light', (style) => Object.assign(style, {
    fonts: { heading: 'Be Vietnam Pro', body: 'Be Vietnam Pro', mono: 'system' },
    shape: { radius: 0, stroke: 1, shadow: 'soft' }, motion: { entrance: 'fade', pace: 1.5 },
  }));
  const plan = clipPlan('paper-a', { seconds: 11 });
  const [classic, square] = [await p.render(plan, 'slide-mixed-a'), await p.render(plan, 'slide-mixed-a', 'test-light')];
  for (const { id } of plan.scenes) {
    const [texts, old] = [square, classic].map(({ lines }) => rest(lines, id).style.texts);
    assert.deepEqual(texts.map(({ text }) => text), old.map(({ text }) => text), id);
    // A card that `classic` moves into place is rounded to other fractions of a pixel than one that stands still.
    for (const [index, { text, bounds }] of texts.entries()) {
      for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(bounds[key] - old[index].bounds[key]) < 1, `${id} "${text}" ${key}: ${bounds[key]} and ${old[index].bounds[key]}`);
    }
    const own = rest(square.lines, id).style.cards.filter(({ slideId }) => slideId === id);
    const before = rest(classic.lines, id).style.cards.filter(({ slideId }) => slideId === id);
    assert.ok(own.length > 0 && own.length === before.length, `${id} cards`);
    for (const { radius, shadow } of own) {
      assert.equal(radius, '0px', id);
      assert.match(shadow, /^rgba\(0, 0, 0, [\d.]+\) 0px 8px 32px 0px$/u, id);
    }
    for (const { radius, shadow } of before) {
      assert.equal(radius, '24px', id);
      assert.match(shadow, /^rgb\(242, 139, 59\) 1\dpx 1\dpx 0px 0px$/u, id);
    }
  }
  // When each bullet appears in its scene, and the heights it is seen at.
  const entrance = ({ lines }, text) => {
    const from = lines.find(({ slides }) => slides.some(({ id }) => id === 'bullets')).frame;
    const seen = lines.filter(({ frame, slides }) => frame >= from + 8 && slides.length === 1).flatMap(({ frame, style }) => style.texts
      .filter((entry) => entry.slideId === 'bullets' && entry.text === text).map(({ bounds }) => [frame - from, Math.round(bounds.y)]));
    return { first: seen[0][0], heights: new Set(seen.map(([, y]) => y)).size };
  };
  for (const [index, text] of plan.scenes[1].layout.items.entries()) {
    const [old, late] = [entrance(classic, text), entrance(square, text)];
    assert.deepEqual([old.first, late.first], [8 + index * 12 + 1, (8 + index * 12) * 1.5 + 1], text);
    assert.ok(old.heights > 1, 'the card of classic rises');
    assert.equal(late.heights, 1, 'fade does not move the card');
  }
});

test('V36-J: slide-mixed-a draws with a style and the prompt stays the same', { timeout: 900_000 }, async (t) => {
  const p = await project(t);
  p.state.answer = slideAnswer({ points: 2, words: 66, seconds: 4 });
  const templates = await p.app.listTemplates({ details: true });
  assert.equal(templates.find(({ id }) => id === 'slide-mixed-a').styleSurface, 'paper');
  const source = { source: { kind: 'text', value: 'Một nguồn để viết.' }, language: 'vi', ...await p.pack('slide-mixed-a') };
  const plain = await p.app.run(source, { rerender: true });
  const styled = await p.made(await p.app.run(source, { rerender: true, videoSettings: { styleId: 'test-light' } }));
  assert.equal(formatRunStatusData(plain).styleApplied, undefined);
  assert.deepEqual([styled.data.state, styled.data.styleId, styled.data.styleApplied, styled.data.styleReason], ['rendered', 'test-light', true, undefined]);
  assert.match(styled.run.generation.styleHash, /^[a-f0-9]{64}$/u);
  assert.equal('styleIgnored' in styled.run.generation, false);
  assert.equal(p.state.prompts.length, 2);
  const [without, withStyle] = p.state.prompts.map((prompt) => prompt.replace(/"fetchedAt":"[^"]*"/u, ''));
  assert.equal(withStyle, without);
  await t.test('V36-J: the Studio fixture matches', async (sub) => {
    const fixture = await json(join(studioFixtures, 'run.styled-paper.json')).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
    if (!fixture) return sub.skip('the Studio checkout next to this repository has no V36 fixture');
    assert.deepEqual(Object.keys(fixture.data).filter((key) => key.startsWith('style')), ['styleId', 'styleApplied']);
  });
});
