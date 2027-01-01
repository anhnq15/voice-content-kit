// V38: the swiss style, preview pictures and style suggestions (docs/07-implementation/05-tasks/24-V38.md).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { openBrowser } from '@remotion/renderer';
import { contrast, fontStack } from '../runtime/visual-style.mjs';
import { GOLDEN_SIZE, loadClips, renderClipRun, slideClipPlan } from '../scripts/compare-renders.mjs';
import { PREVIEW_BYTES, PREVIEW_SIZE } from '../scripts/style-preview.mjs';
import { pageRow } from '../scripts/tour-style-report.mjs';
import { formatRunStatusData } from '../src/services/cli-v1.mjs';
import { contentProfile } from '../src/services/content-profile.mjs';
import { sha256 } from '../src/services/files.mjs';
import { generatedTourPage } from '../src/services/media/generated-tour.mjs';
import { PRESENTER_ZONE } from '../src/services/media/presenter-zone.mjs';
import { findBrowser } from '../src/services/media/settings.mjs';
import { auditTourTiles } from '../src/services/media/tour-audit.mjs';
import { normalizeTourColors } from '../src/services/media/tour-colors.mjs';
import { stageStyleFonts, styleFontCss } from '../src/services/style-fonts.mjs';
import { recommendStyle } from '../src/services/style-recommend.mjs';
import { builtInStyles, listVisualStyles, loadVisualStyle, PREVIEW_SURFACES, previewFile, styleProblems } from '../src/services/visual-styles.mjs';
import { cameraAnswer, schemaAnswer, slideAnswer, tourPage } from './support/content-plans.mjs';
import { styleProject } from './support/style-project.mjs';
import { assertMatchesGolden, imageSize, readGolden } from './support/visual.mjs';

const exec = promisify(execFile);
const kit = fileURLToPath(new URL('../', import.meta.url));
const goldenDir = join(kit, 'fixtures/visual-golden/styles/swiss');

const studioFixtures = join(kit, '../content-studio-ui/contracts/fixtures/v1/valid/content-lineup');
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const optional = (file) => json(file).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
// Awaited before the first test: a test file that waits between its tests can end before the later ones start.
const clips = await loadClips();
const swiss = await loadVisualStyle('swiss');
const shared = await mkdtemp(join(tmpdir(), 'contentkit-v38-'));
after(() => rm(shared, { recursive: true, force: true }));
const styleFile = (id, dir = builtInStyles) => json(join(dir, id, 'visual-style.json'));

/** A folder of styles made from `swiss`: { id: bestFor }. */
async function stylesWith(entries, { builtIn = false } = {}) {
  const dir = await mkdtemp(join(shared, 'styles-'));
  if (builtIn) for (const id of ['classic', 'swiss']) await cp(join(builtInStyles, id), join(dir, id), { recursive: true });
  const base = await styleFile('swiss');
  for (const [id, bestFor] of Object.entries(entries)) {
    await mkdir(join(dir, id));
    await writeFile(join(dir, id, 'visual-style.json'), JSON.stringify({ ...base, id, bestFor }));
  }
  return dir;
}

// --------------------------------------------------------------- style ----

test('V38-A: swiss has no problem', async () => {
  assert.deepEqual(styleProblems(await styleFile('swiss'), { directory: 'swiss' }), []);
  const { colors, code, overrides } = swiss.tokens;
  assert.ok(contrast(colors.ok, code.background) >= 4.5, 'the success line of a terminal is small text');
  assert.deepEqual([colors.background, colors.text, colors.accent, overrides.backdrop.photo], ['#F2F2F2', '#0A1E3D', '#9A7209', false]);
});

test('V38-E: the gold of the pack is too light for an accent', async () => {
  const file = await styleFile('swiss');
  file.colors.accent = '#D4A017';
  const problems = styleProblems(file);
  // One problem per color, with its lowest contrast. White on the accent has the contrast of the accent on a white card.
  assert.deepEqual(problems.map(({ path, reason, actual }) => [path, reason, actual.toFixed(1)]), [
    ['colors.accent', 'contrast', '2.1'], ['colors.onAccent', 'contrast', '2.4'],
  ]);
});

// --------------------------------------------------------------- fonts ----

/** Open HTML from a local server and run `probe` in it. */
async function inPage(t, html, probe, files = {}) {
  const server = createServer((req, res) => {
    const file = files[req.url.slice(1)];
    res.setHeader('Content-Type', file ? 'font/woff2' : 'text/html; charset=utf-8');
    res.end(file ?? html);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const browser = await openBrowser('chrome', { browserExecutable: await findBrowser(process.env) });
  try {
    const tab = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    await tab.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
    await tab.goto({ url: `http://127.0.0.1:${server.address().port}/`, timeout: 20_000 });
    return await tab.evaluate(probe);
  } finally {
    await browser.close({ silent: true });
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}

/** Arimo has the widths of Arial by design, so only a fallback of another kind tells them apart. */
async function measureArimo() {
  const line = document.createElement('span');
  line.textContent = 'Ứng dụng đường truyền mã hóa';
  line.style.cssText = 'position:absolute;white-space:nowrap;font-size:100px;font-weight:700';
  document.body.append(line);
  const width = async (family) => {
    line.style.fontFamily = family;
    await document.fonts.load(`700 100px ${family}`, line.textContent);
    return line.getBoundingClientRect().width;
  };
  const widths = [await width('Arimo, monospace'), await width('monospace')];
  return { widths, loaded: [...document.fonts].filter(({ family, status }) => family.replaceAll('"', '') === 'Arimo' && status === 'loaded').length };
}

test('V38-B: pages of a Slide and of a Tour draw with Arimo', { timeout: 120_000 }, async (t) => {
  const dir = await mkdtemp(join(shared, 'fonts-'));
  const faces = (await stageStyleFonts(swiss.tokens, dir)).filter(({ family }) => family === 'Arimo');
  assert.deepEqual(faces.map(({ weight, src }) => [weight, src]), [400, 700].flatMap((weight) => ['latin', 'vietnamese']
    .map((subset) => [String(weight), `kit-fonts/arimo-${subset}-${weight}-normal.woff2`])));
  const files = Object.fromEntries(await Promise.all(faces.map(async ({ src }) => [src, await readFile(join(dir, src))])));
  assert.equal(Object.values(files).reduce((sum, { length }) => sum + length, 0), 32_812);
  const css = faces.map(({ family, weight, src, unicodeRange }) =>
    `@font-face { font-family: "${family}"; font-weight: ${weight}; src: url(/${src}) format("woff2"); unicode-range: ${unicodeRange}; }`).join('\n');
  const { pages } = await generatedTourPage(tourPage(2), { theme: 'repo', tokens: swiss.tokens });
  for (const [name, html] of [['staged', `<!DOCTYPE html><style>${css}</style><body></body>`], ['Tour', pages.get('generated-page')]]) {
    const { widths: [arimo, fallback], loaded } = await inPage(t, html, measureArimo, files);
    assert.ok(Math.abs(arimo - fallback) > 10, `${name}: ${arimo} and ${fallback}`);
    assert.ok(loaded >= 2, `${name}: ${loaded} faces loaded`);
  }
});

test('V38-B: a sign the font lacks comes from Be Vietnam Pro before the host', () => {
  assert.equal(fontStack('Arimo'), '"Arimo", "Be Vietnam Pro", sans-serif');
  assert.equal(fontStack('Be Vietnam Pro'), '"Be Vietnam Pro", sans-serif');
  assert.equal(fontStack('JetBrains Mono', 'Menlo, monospace'), '"JetBrains Mono", "Be Vietnam Pro", Menlo, monospace');
});

test('V38-C: Arimo has each of the 134 Vietnamese letters', { timeout: 120_000 }, async (t) => {
  const html = `<!DOCTYPE html><style>${await styleFontCss(swiss.tokens)}</style><body></body>`;
  const { count, different, blank } = await inPage(t, html, async () => {
    const tones = ['', '\u0300', '\u0301', '\u0303', '\u0309', '\u0323'];
    const plain = new Set('aeiouy');
    const letters = [...'aăâeêioôơuưy'].flatMap((vowel) => tones.map((tone) => (vowel + tone).normalize('NFC'))).filter((letter) => !plain.has(letter)).concat('đ')
      .flatMap((letter) => [letter, letter.toUpperCase()]);
    const canvas = Object.assign(document.createElement('canvas'), { width: 160, height: 200 });
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const draw = (letter, weight, fallback) => {
      context.clearRect(0, 0, 160, 200);
      context.font = `${weight} 100px Arimo, ${fallback}`;
      context.fillText(letter, 20, 140);
      return context.getImageData(0, 0, 160, 200).data.join();
    };
    const found = { count: letters.length, different: [], blank: [] };
    const empty = draw(' ', 400, 'serif');
    for (const weight of [400, 700]) {
      await document.fonts.load(`${weight} 100px Arimo`, letters.join(''));
      for (const letter of letters) {
        const shape = draw(letter, weight, 'serif');
        if (shape !== draw(letter, weight, 'monospace')) found.different.push(letter + weight);
        if (shape === empty) found.blank.push(letter + weight);
      }
    }
    return found;
  });
  assert.equal(count, 134);
  assert.deepEqual([different, blank], [[], []]);
});

// ------------------------------------------------------------- pictures ----

const GOLDEN_CLIPS = { 'slide-a': 4, 'slide-b': 5, 'paper-a': 5, 'tour-repo': 3 };

test('V38-A: the golden pictures belong to the swiss file of this version', async () => {
  const { styleId, styleHash, kitSha, frames } = await readGolden(goldenDir);
  assert.equal(styleId, 'swiss');
  assert.match(kitSha, /^[0-9a-f]{40}$/u);
  assert.equal(styleHash, swiss.hash, 'the swiss file changed: capture fixtures/visual-golden/styles/swiss again and look at each picture');
  assert.deepEqual(Object.fromEntries(Object.entries(Object.groupBy(frames, ({ clip }) => clip)).map(([clip, list]) => [clip, list.length])), GOLDEN_CLIPS);
  assert.deepEqual((await readdir(goldenDir)).filter((name) => name.endsWith('.png')).sort(), frames.map(({ file }) => file).sort());
});

const goldenSkip = process.env.CI ? 'golden frames run locally with npm test' : false;
for (const [name, pictures] of Object.entries(GOLDEN_CLIPS)) {
  test(`V38-A: ${name} in swiss matches its golden pictures`, { timeout: 900_000, skip: goldenSkip }, async (t) => {
    const outDir = process.env.CONTENTKIT_VISUAL_OUT ?? await mkdtemp(join(shared, 'golden-'));
    const { video } = await renderClipRun(kit, clips, name, t, GOLDEN_SIZE, 'swiss');
    const scores = await assertMatchesGolden(video, goldenDir, { clip: name, threshold: 0.98, outDir: join(outDir, name) });
    assert.equal(scores.length, pictures);
    t.diagnostic(scores.map(({ frame, ssim }) => `${frame}:${ssim.toFixed(4)}`).join(' '));
  });
}

test('V38-A: nothing in swiss leaves the frame or reaches the presenter', { timeout: 900_000 }, async (t) => {
  const { html } = normalizeTourColors((await readFile(join(kit, 'fixtures/visual/mattpocock-skills/tour.page.html'), 'utf8'))
    .replace(/\s*<script src="[^"]*tailwind-browser\.js"><\/script>/u, '').replace(/\s*<link rel="stylesheet" href="[^"]*ds\.css">/u, ''));
  for (const theme of ['repo', 'stat', 'terminal']) {
    const { pages, tiles, viewport } = await generatedTourPage(html, { theme, tokens: swiss.tokens });
    assert.deepEqual(await auditTourTiles(pages.get('generated-page'), tiles, viewport, { browserExecutable: await findBrowser(process.env), chibi: true }), [], theme);
  }
  // A Slide is no page the audit could open, so the render probe gives the boxes its rules are applied to.
  const p = await styleProject(t, { size: GOLDEN_SIZE });
  const clip = clips.clips['slide-repo'];
  await p.app.renderPlan(slideClipPlan(clips, clip), await p.pack(clip.template), { videoSettings: { styleId: 'swiss' }, chibi: true });
  const lines = await p.probed();
  for (const { id } of clip.scenes) {
    const { style: { texts } } = rest(lines, id);
    const own = texts.filter(({ slideId }) => slideId === id);
    assert.ok(own.length, id);
    for (const { text, bounds: { x, y, width, height } } of own) {
      assert.ok(x >= -0.5 && y >= -0.5 && x + width <= 1080.5 && y + height <= PRESENTER_ZONE.band.y + 0.5, `${id} "${text}" ${JSON.stringify({ x, y, width, height })}`);
    }
  }
});

/** The last frame of a scene in which it is alone, when everything is at rest. */
const rest = (lines, id) => lines.filter(({ slides }) => slides.length === 1 && slides[0].id === id).at(-1);

/** Mean colors of a 54x96 grid of areas, for each frame. */
async function areas(file) {
  const { stdout } = await exec('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-vf', 'scale=54:96:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer', maxBuffer: 1024 * 1024 * 1024 });
  return Array.from({ length: stdout.length / 3 }, (_, index) => [...stdout.subarray(index * 3, index * 3 + 3)]);
}
const near = (colors, hex, slack) => colors.filter((color) => color.every((value, index) => Math.abs(value - Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16)) <= slack)).length;

test('V38-D: the dark Slide fits in swiss and keeps nothing of classic', { timeout: 900_000 }, async (t) => {
  const p = await styleProject(t);
  const clip = clips.clips['slide-a'];
  const render = async (styleId) => {
    const run = await p.app.renderPlan(slideClipPlan(clips, clip), await p.pack(clip.template), { videoSettings: { styleId } });
    return { lines: await p.probed(), video: run.video.output };
  };
  const [drawn, old] = [await render('swiss'), await render('classic')];
  for (const { id, layout } of clip.scenes) {
    const [texts, before] = [drawn, old].map(({ lines }) => rest(lines, id).style.texts.filter(({ slideId }) => slideId === id));
    for (const { text, bounds } of texts) {
      assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.right <= 540.5 && bounds.bottom <= 960.5, `${id} "${text}"`);
    }
    // The words of a hero title are one element, so its height tells the number of lines.
    const heading = (list) => list.find(({ text }) => text === layout.heading).bounds.height;
    assert.ok(heading(texts) <= heading(before) + 1, `${id}: ${heading(texts)} and ${heading(before)}`);
  }
  const colors = await areas(drawn.video);
  assert.ok(near(colors, '#0A1E3D', 6) > 500, 'the code box');
  assert.equal(near(colors, '#080B16', 8), 0);
  assert.equal(near(colors, '#FF7A2F', 20), 0);
});

// ------------------------------------------------------------- previews ----

/** What is wrong with the preview pictures of each style in a folder. */
async function previewProblems(stylesDir) {
  const problems = [];
  for (const { id, hash, previews } of await listVisualStyles({ stylesDir })) {
    const record = await optional(join(stylesDir, id, 'previews.json'));
    if (record?.styleHash !== hash) problems.push(`${id}: the style changed, so run scripts/style-preview.mjs --style ${id}`);
    for (const [surface, file] of Object.entries(previews)) if (!file) problems.push(`${id}: ${previewFile(surface)} is not the one in previews.json`);
  }
  return problems;
}

test('V38-G: a changed style or picture is noticed', async () => {
  assert.deepEqual(await previewProblems(builtInStyles), []);
  const dir = await mkdtemp(join(shared, 'previews-'));
  await cp(builtInStyles, dir, { recursive: true });
  const file = join(dir, 'swiss/visual-style.json');
  await writeFile(file, (await readFile(file, 'utf8')).replace('"pace": 0.6', '"pace": 0.7'));
  assert.deepEqual(await previewProblems(dir), ['swiss: the style changed, so run scripts/style-preview.mjs --style swiss']);

  const picture = join(dir, 'classic', previewFile('paper'));
  const data = await readFile(picture);
  data[data.length >> 1] ^= 1;
  await writeFile(picture, data);
  await rm(join(dir, 'classic', previewFile('tour')));
  await writeFile(join(dir, 'swiss/previews.json'), '{');
  const styles = await listVisualStyles({ stylesDir: dir });
  const [classic, changed] = ['classic', 'swiss'].map((id) => styles.find((style) => style.id === id));
  assert.deepEqual([typeof classic.previews.slide, classic.previews.paper, classic.previews.tour], ['string', null, null]);
  assert.deepEqual(changed.previews, { slide: null, paper: null, tour: null });
});

test('V38-G: the preview script takes the three pictures of a style from any folder', { timeout: 600_000 }, async () => {
  const out = await mkdtemp(join(shared, 'taken-'));
  const stylesDir = join(kit, 'fixtures/v1/visual-styles');
  await exec(process.execPath, [join(kit, 'scripts/style-preview.mjs'), '--style', 'test-light', '--browser', await findBrowser(process.env), '--styles-dir', stylesDir, '--out', out]);
  const { styleHash, files } = await json(join(out, 'test-light/previews.json'));
  assert.equal(styleHash, sha256(await readFile(join(stylesDir, 'test-light/visual-style.json'))));
  assert.deepEqual(Object.keys(files), PREVIEW_SURFACES.map(previewFile));
  for (const [name, hash] of Object.entries(files)) {
    const file = join(out, 'test-light', name);
    assert.equal(sha256(await readFile(file)), hash);
    assert.deepEqual(await imageSize(file), PREVIEW_SIZE);
  }
});

test('V38-H: styles list has a hash and three pictures for each style', { timeout: 120_000 }, async (t) => {
  const p = await styleProject(t);
  const { code, output } = await p.cli('styles', 'list', '--request-id', 'styles-list-previews-1');
  assert.equal(code, 0);
  assert.deepEqual(output.data.styles.map(({ id }) => id), ['classic', 'copper-serif', 'electric', 'mint-pop', 'night-coral', 'organic', 'phosphor', 'plum-serif', 'poster', 'signal-orange', 'swiss']);
  for (const { id, hash, previews } of output.data.styles) {
    assert.equal(hash, sha256(await readFile(join(builtInStyles, id, 'visual-style.json'))));
    assert.deepEqual(previews, Object.fromEntries(PREVIEW_SURFACES.map((surface) => [surface, join(builtInStyles, id, previewFile(surface))])));
    for (const file of Object.values(previews)) {
      const data = await readFile(file);
      assert.ok(data.length <= PREVIEW_BYTES, `${file}: ${data.length} bytes`);
      assert.equal(data.readUInt16BE(0), 0xffd8, 'JPEG');
      assert.deepEqual(await imageSize(file), PREVIEW_SIZE);
    }
  }
  const fixture = await optional(join(studioFixtures, 'styles-list.previews.json')) ?? await optional(join(studioFixtures, 'styles-list.json'));
  if (!fixture?.data.styles[0].previews) return t.diagnostic('no Studio fixture with previews');
  // The fixture stands for a kit in another folder and is not updated for each edit of a style.
  const shape = ({ data: { styles }, ...rest }) => ({ ...rest, styles: styles.map(({ hash, previews, ...style }) => ({
    ...style, hash: /^[0-9a-f]{64}$/u.test(hash), previews: Object.fromEntries(Object.entries(previews).map(([key, file]) => [key, file.split('/').slice(-4).join('/')])),
  })) });
  // V39 compares the full list; this fixture may be the one from before it.
  const known = new Set(fixture.data.styles.map(({ id }) => id));
  assert.deepEqual(shape({ ...output, data: { styles: output.data.styles.filter(({ id }) => known.has(id)) } }), shape(fixture));
});

// ---------------------------------------------------------- suggestions ----

const catalog = [{ id: 'classic', bestFor: [] }, { id: 'swiss', bestFor: swiss.tokens.bestFor }];

test('V38-I: two styles alternate when one fits', () => {
  const picks = [];
  for (let video = 0; video < 5; video++) {
    picks.unshift(recommendStyle({ kinds: ['news-explainer'], styles: catalog, recent: picks.slice(0, 10), sourceKey: `https://news.example.com/${video}` }).styleId);
  }
  assert.deepEqual(picks, ['swiss', 'classic', 'swiss', 'classic', 'swiss']);
});

test('V38-J: classic is repeated when nothing else fits', () => {
  assert.deepEqual(recommendStyle({ kinds: ['cve-alert'], styles: catalog, recent: ['classic'], sourceKey: 'CVE-2026-1' }),
    { styleId: 'classic', score: 1, matchedKind: null });
  assert.equal(recommendStyle({ kinds: ['cve-alert'], styles: catalog, sourceKey: 'CVE-2026-1' }).score, 10);
});

test('V38-K: six styles that fit share the videos, whatever their order', () => {
  const styles = ['amber', 'birch', 'cedar', 'delta', 'ember', 'fjord'].map((id) => ({ id, bestFor: ['cve-alert'] }));
  const wins = new Map();
  let recent = [];
  for (let index = 0; index < 300; index++) {
    const input = { kinds: ['cve-alert'], recent, sourceKey: `CVE-2026-${1000 + index}` };
    const { styleId } = recommendStyle({ ...input, styles });
    assert.equal(recommendStyle({ ...input, styles: [...styles].reverse() }).styleId, styleId);
    assert.notEqual(styleId, recent[0], `video ${index}`);
    wins.set(styleId, (wins.get(styleId) ?? 0) + 1);
    recent = [styleId, ...recent].slice(0, 10);
  }
  assert.equal(wins.size, 6);
  for (const [id, count] of wins) assert.ok(count >= 35, `${id} won ${count} times`);
});

const entries = await json(join(kit, 'fixtures/v1/content-profile/snapshots.json'));
/** Store an entry of the V30 fixture in a project. */
async function store(p, number, changes = {}) {
  const snapshot = { ...entries[number - 1].snapshot, ...changes };
  await mkdir(join(p.root, 'data/snapshots'), { recursive: true });
  await writeFile(join(p.root, 'data/snapshots', `${snapshot.snapshotId}.json`), JSON.stringify({ profile: contentProfile(snapshot), ...snapshot }));
  return snapshot.snapshotId;
}

test('V38-L: the style follows the kind the template was chosen for', async (t) => {
  const p = await styleProject(t, { stylesDir: await stylesWith({ 'for-intro': ['repo-intro'], 'for-howto': ['repo-howto'] }, { builtIn: true }) });
  const snapshotId = await store(p, 2);
  const candidates = ['repo-card@1.1.0', 'slide-mixed-a@1.0.0', 'frame-build-minimal@1.0.0'];
  const { profile, candidates: ranked } = await p.app.recommendTemplates({ snapshotId, candidates });
  assert.deepEqual(profile.kinds, ['repo-intro', 'repo-howto']);
  const byId = Object.fromEntries(ranked.map((candidate) => [candidate.template.split('@')[0], candidate]));
  assert.deepEqual([byId['repo-card'].settings, byId['repo-card'].style], [{ styleId: 'for-intro' }, { matchedKind: 'repo-intro', score: 100 }]);
  assert.deepEqual([byId['slide-mixed-a'].settings, byId['slide-mixed-a'].style],
    [{ mixedProfile: 'cli', styleId: 'for-howto' }, { matchedKind: 'repo-howto', score: 100 }]);
  assert.deepEqual([byId['frame-build-minimal'].settings, 'style' in byId['frame-build-minimal']], [{}, false]);
  // Ranks and scores of V30.
  assert.deepEqual(Object.fromEntries(ranked.map(({ template, score }) => [template, score])),
    { 'repo-card@1.1.0': 100, 'frame-build-minimal@1.0.0': 100, 'slide-mixed-a@1.0.0': 60 });
  assert.deepEqual(ranked.map(({ rank }) => rank), [1, 2, 3]);
  const recentStyles = ['for-intro', 'for-howto'];
  const later = await p.app.recommendTemplates({ snapshotId, candidates, recentStyles });
  assert.deepEqual(later.candidates.map(({ template, rank, score }) => [template, rank, score]), ranked.map(({ template, rank, score }) => [template, rank, score]));
});

test('V38-M: style IDs the kit does not have are ignored', { timeout: 120_000 }, async (t) => {
  const p = await styleProject(t);
  const snapshotId = await store(p, 13);
  const recommend = async (...flags) => {
    const { code, output } = await p.cli('templates', 'recommend', '--snapshot-id', snapshotId, '--candidates', 'slide-mixed-a@1.0.0', ...flags);
    assert.equal(code, 0, JSON.stringify(output.error));
    const [{ settings, style }] = output.data.candidates;
    return [settings.styleId, style.score];
  };
  assert.deepEqual(await recommend('--styles', 'nope'), ['classic', 10]);
  assert.deepEqual(await recommend('--styles', 'swiss,nope'), ['swiss', 100]);
  assert.deepEqual(await recommend('--styles', 'swiss', '--recent-styles', 'gone,swiss'), ['swiss', 80]);
  assert.deepEqual(await recommend('--styles', 'swiss', '--recent-styles', ''), ['swiss', 100]);
  assert.equal((await p.cli('ai-profiles')).output.data.supportsStyleRecommend, true);
});

test('V38-N: malformed style flags exit with 2', { timeout: 120_000 }, async (t) => {
  const p = await styleProject(t);
  const snapshotId = await store(p, 13);
  const styles = '--styles must hold 1 to 40 unique style IDs';
  for (const [flag, value, message] of [
    ['--styles', 'a1,a1', styles], ['--styles', 'a,a', styles], ['--styles', Array.from({ length: 41 }, (_, index) => `style-${index}`).join(), styles],
    ['--styles', 'Swiss', styles], ['--styles', '', styles],
    ['--recent-styles', Array(11).fill('swiss').join(), '--recent-styles must hold 0 to 10 style IDs'],
  ]) {
    const { code, output } = await p.cli('templates', 'recommend', '--snapshot-id', snapshotId, '--candidates', 'slide-mixed-a@1.0.0', `${flag}=${value}`);
    assert.deepEqual([code, output.error?.code, output.error?.message, output.error?.retryable], [2, 'invalid_arguments', message, false], `${flag} ${value}`);
  }
});

test('V38: the answer with a style equals the Studio fixture', { timeout: 120_000 }, async (t) => {
  const fixture = await optional(join(studioFixtures, 'templates-recommend.styled.json'));
  if (!fixture) return t.skip('the Studio checkout next to this repository has no V38 fixture');
  const p = await styleProject(t);
  // The kit takes a stored profile only when it is complete.
  const { profile } = fixture.data;
  const complete = { ...profile, signals: { severity: null, cvssScore: null, knownExploited: false, ...profile.signals } };
  const snapshotId = await store(p, 13, { snapshotId: fixture.data.snapshotId, profile: complete });
  const { code, output } = await p.cli('templates', 'recommend', '--snapshot-id', snapshotId, '--candidates', 'slide-mixed-a@1.0.0', '--styles', 'classic,swiss', '--request-id', fixture.requestId);
  assert.equal(code, 0);
  assert.deepEqual(output, { ...fixture, data: { ...fixture.data, profile: complete } });
});

// ----------------------------------------------------------------- runs ----

test('V38-O: swiss is used by dark Slide, paper Slide and Tour', { timeout: 1_800_000 }, async (t) => {
  const p = await styleProject(t);
  const fields = (run) => Object.fromEntries(Object.entries(formatRunStatusData(run)).filter(([key]) => key.startsWith('style')));
  const styled = (styleId) => ({ videoSettings: { styleId } });
  const source = { source: { kind: 'text', value: 'Một nguồn để viết.' }, language: 'vi' };
  const outline = { points: 2, words: 66, seconds: 4 };
  const answers = {
    'slide-mixed-a': () => slideAnswer(outline),
    'repo-card': () => schemaAnswer(outline),
    'html-tour-generated': (prompt) => (/Page phase/u.test(prompt) ? JSON.stringify({ html: tourPage(2) }) : cameraAnswer({ ...outline, scenes: 2 })),
  };
  for (const [template, answer] of Object.entries(answers)) {
    p.state.answer = answer;
    // repo-card takes its text from a repository, so its plan is given.
    const run = template === 'repo-card' ? await p.app.renderPlan(slideClipPlan(clips, clips.clips['slide-repo']), await p.pack(template), styled('swiss'))
      : await p.app.run({ ...source, ...await p.pack(template) }, { ...styled('swiss'), rerender: true });
    assert.deepEqual(fields(run), { styleId: 'swiss', styleApplied: true }, template);
    assert.equal(run.generation.styleHash, swiss.hash);
    const asked = p.state.prompts.length;
    const again = p.app.render(run.id, styled('classic'));
    if (template === 'html-tour-generated') {
      await assert.rejects(again, ({ code, details }) => code === 'visual_style_conflict' && details.pinned === 'swiss' && details.requested === 'classic');
    } else {
      const classic = await again;
      assert.deepEqual(fields(classic), { styleId: 'classic', styleApplied: true }, template);
      assert.notEqual(classic.video.sha256, run.video.sha256);
    }
    assert.equal(p.state.prompts.length, asked, `${template}: no AI call`);
  }
});

// --------------------------------------------------------------- report ----

test('V38-Q: the report counts answers to the page prompt', { timeout: 60_000 }, async (t) => {
  const p = await styleProject(t);
  const attempt = (code) => ({ code, state: code === 'tour_page_completed' ? 'completed' : 'failed' });
  const runs = {
    'run-first': { attempts: [attempt('tour_page_completed'), attempt('invalid_plan'), { state: 'completed' }], generation: { styleId: 'swiss', tourColorFixes: { classes: 2, inline: 0, css: 1, attributes: 0 } } },
    'run-repaired': { attempts: [attempt('invalid_plan'), attempt('tour_page_completed'), { state: 'completed' }], generation: { styleId: 'swiss',
      tourPageFeedback: { message: 'layout_violation: two boxes', violations: [{ reason: 'outside-viewport' }, { reason: 'outside-viewport' }, { reason: 'tile-outside-page' }] } } },
    'run-gateway': { attempts: [attempt('gateway_unavailable'), attempt('tour_page_completed')], generation: { styleId: 'swiss' } },
  };
  for (const [id, run] of Object.entries(runs)) {
    await mkdir(p.runDir(id), { recursive: true });
    await writeFile(join(p.runDir(id), 'run.json'), JSON.stringify({ id, ...run }));
  }
  assert.deepEqual(Object.entries(runs).map(([id, run]) => pageRow({ id, ...run })).map(({ pageCalls, first }) => `${pageCalls}/${first ? 'yes' : 'no'}`), ['1/yes', '2/no', '1/yes']);
  const files = async () => (await readdir(p.root, { recursive: true })).sort();
  const before = await files();
  // Nothing of the network is there to use: the script gets a module that refuses every connection.
  const offline = join(shared, 'offline.mjs');
  await writeFile(offline, `import net from 'node:net';\nnet.Socket.prototype.connect = () => { throw new Error('network'); };\n`);
  const { stdout } = await exec(process.execPath, ['--import', offline, join(kit, 'scripts/tour-style-report.mjs'), '--run-id', Object.keys(runs).join()], { cwd: p.root });
  const rows = stdout.split('\n').filter((line) => line.startsWith('| run-'));
  assert.deepEqual(rows, [
    '| run-first | swiss | 1/yes | - | 2, 0, 1, 0 | 3 |',
    '| run-repaired | swiss | 2/no | outside-viewport, tile-outside-page | - | 3 |',
    '| run-gateway | swiss | 1/yes | - | - | 2 |',
  ]);
  assert.match(stdout, /First page answer accepted: 2 of 3\nPage accepted after repairs: 3 of 3\n/u);
  assert.deepEqual(await files(), before, 'no file is written');
});
