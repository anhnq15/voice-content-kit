// V37: HTML Tour reads visual-style tokens (docs/07-implementation/05-tasks/23-V37.md).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { access, cp, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { load } from 'cheerio';
import { openBrowser } from '@remotion/renderer';
import { stringify } from 'yaml';
import { contrast, opaque } from '../runtime/visual-style.mjs';
import { createApp, ENV_LOCK_FILE, ENV_LOCK_STATE_DIR, loadConfig } from '../src/app/index.mjs';
import { createArtifactService } from '../src/services/artifacts.mjs';
import { formatRunStatusData } from '../src/services/cli-v1.mjs';
import { assembleTourPagePrompt } from '../src/services/generation.mjs';
import { generatedTourPage } from '../src/services/media/generated-tour.mjs';
import { renderVersion } from '../src/services/media/render.mjs';
import { findBrowser } from '../src/services/media/settings.mjs';
import { styleTourCss } from '../src/services/media/tour-design.mjs';
import { normalizeTourColors, tourColorLiterals } from '../src/services/media/tour-colors.mjs';
import { stylePagePrompt } from '../src/services/media/tour-style-prompt.mjs';
import { listTemplates, resolveTemplate } from '../src/services/template.mjs';
import { builtInStyles, loadVisualStyle, styleProblems } from '../src/services/visual-styles.mjs';
import { cameraAnswer, tourPage } from './support/content-plans.mjs';

const exec = promisify(execFile);

const kit = fileURLToPath(new URL('../', import.meta.url));
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const TEMPLATES = ['html-tour-generated', 'repo-tour'];
const fixtureStyles = `${kit}fixtures/v1/visual-styles/`;
const tokensOf = async (id) => (await loadVisualStyle(id, { stylesDir: fixtureStyles })).tokens;
const rawColors = () => readFile(join(kit, 'fixtures/visual/tour-raw-colors.html'), 'utf8');
/** Counted by hand in tour-raw-colors.html. */
const RAW_FIXES = { classes: 19, inline: 1, css: 7, attributes: 2 };
const THEMES = ['repo', 'stat', 'terminal'];

// --------------------------------------------------------------- prompt ----

const promptSource = {
  text: '# Nguồn\n\nKho mã có 109.000 sao và 9.500 fork. Mỗi phiên dùng ít bộ nhớ hơn.', sourceKey: 'github:owner/repo',
  provenance: { repo: { displayName: 'owner/repo', url: 'https://github.com/owner/repo', stars: 109000, forks: 9500 } },
};

/** The page prompts of both templates: three themes, Chibi off and on, first and repair round. */
async function pagePrompts(style) {
  const prompts = {};
  for (const id of TEMPLATES) {
    const template = await resolveTemplate(join(kit, 'templates', id));
    for (const theme of THEMES) for (const chibi of [false, true]) for (const repairing of [false, true]) {
      prompts[[id, theme, chibi ? 'chibi' : 'plain', repairing ? 'repair' : 'first'].join('/')] = assembleTourPagePrompt(
        promptSource, template, { maxPromptChars: 100_000 }, repairing,
        { theme, chibi, ...(style !== undefined && { style }), ...(repairing && { error: 'Tour page requires 2 to 14 tiles' }) },
      ).prompt;
    }
  }
  return prompts;
}

test('V37-B: the page prompt of classic is the one from before the markers', async () => {
  const expected = await json(join(kit, 'fixtures/visual/tour-prompt-classic.json'));
  for (const style of [undefined, null]) {
    const prompts = await pagePrompts(style);
    assert.equal(Object.keys(prompts).length, 24);
    assert.deepEqual(Object.fromEntries(Object.entries(prompts).map(([name, prompt]) => [name, sha256(prompt)])), expected);
  }
});

test('V37-C: another style gets names of variables and classes, never a color', async () => {
  const [light, dark] = await Promise.all(['test-light', 'test-dark'].map(async (id) => pagePrompts(await tokensOf(id))));
  for (const [name, prompt] of Object.entries(light)) {
    assert.doesNotMatch(prompt, /\{\{/u, name);
    // The page is described before the source; the forbidden examples and the window dots may name a color.
    const rules = prompt.split('[SCRIPT START]\n#')[0].replace(/\*\*Forbidden:\*\*[\s\S]*?\n\n/u, '').replace(/<span class="ds-term__dot".*\n/gu, '');
    assert.doesNotMatch(rules, /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b|\b(?:rgb|hsl|oklch)a?\(/iu, name);
    assert.doesNotMatch(rules, /\b(?:text|bg|border|from|to|via|ring)-(?:white|black|[a-z]+-\d{2,3})\b/u, name);
    assert.doesNotMatch(rules, /\b(?:silver|orange|teal|purple|amber|dark-tech)\b/iu, name);
    assert.equal((rules.match(/class="[^"]*\bds-tile\b[^"]*\bborder ds-tile-edge\b/gu) ?? []).length, 8, `${name} tile recipes`);
    assert.match(rules, /Never place tiles side by side with a row or a grid/u, name);
    assert.match(rules, /The page is `light`\./u, name);
    assert.equal(prompt.replace('The page is `light`.', 'The page is `dark`.'), dark[name], `${name} differs by the mode only`);
  }
});

// --------------------------------------------------------------- colors ----

const page = (body, css = '') => `<!DOCTYPE html><html lang="vi"><head><title>x</title><style>${css}</style></head><body>${body}</body></html>`;

test('V37-G: classes with a color are replaced and sizes stay', () => {
  const cases = {
    'text-[10rem]': 'text-[10rem]', 'text-[#fff]': 'ds-accent-text', 'hover:text-red-400': '', 'border-l-4': 'border-l-4', 'border-white/10': 'ds-tile-edge',
    'bg-[url(x)]': 'bg-[url(x)]', 'ds-title text-white': 'ds-title',
    'text-white': 'ds-body', 'text-zinc-300': 'ds-body', 'text-gray-400': 'ds-dim', 'text-black': 'ds-dim', 'text-lime-300/80': 'ds-ok', 'text-rose-400': 'ds-fail',
    'text-blue-300': 'ds-accent-text', '!text-white': 'ds-body', 'bg-white/[0.04]': 'ds-tile', 'bg-stone-900': 'ds-tile', 'bg-indigo-500/15': 'ds-tile--accent',
    'bg-[#111]/50': 'ds-tile--accent', 'border-x-red-500': 'ds-accent-edge', 'border-[3px]': 'border-[3px]', 'bg-gradient-to-br from-black via-red-500 to-white': '',
    'ring-2 ring-white/20': 'ring-2', 'shadow-lg shadow-black/50': 'shadow-lg', 'shadow-[0_0_20px_#fff]': '', 'fill-white stroke-2': 'stroke-2',
    'text-[var(--ds-dim)] bg-transparent text-current': 'text-[var(--ds-dim)] bg-transparent text-current', 'text-[var(--color-red-500)]': 'ds-accent-text',
    'text-balance text-5xl bg-cover border-b-8': 'text-balance text-5xl bg-cover border-b-8', '[color:#fff] [text-wrap:balance]': '[text-wrap:balance]',
    'text-white text-red-400': 'ds-body', 'ds-tile bg-white/5': 'ds-tile', 'bg-[linear-gradient(#000,#fff)]': '',
  };
  for (const [before, after] of Object.entries(cases)) {
    const { html, fixes } = normalizeTourColors(page(`<div id="it" class="${before}">x</div>`));
    assert.equal(load(html)('#it').attr('class'), after, before);
    assert.equal(fixes.classes > 0, before !== after, before);
    assert.deepEqual(tourColorLiterals(html), [], before);
  }
});

test('V37-G: colors in CSS, style and SVG attributes are removed', () => {
  const css = (source) => load(normalizeTourColors(page('<p class="a">x</p>', source)).html)('style').text().replace(/\s+/gu, ' ').trim();
  for (const kept of ['.a { color: var(--ds-accent, #FF7A2F); }', '.a { font-family: Tan, "Black"; }', '.a { border-color: currentColor; background: transparent; }',
    '.a { background: rgba(var(--ds-accent-rgb), 0.2); }', '.a { background: url(#abc); }']) assert.equal(css(kept), kept);
  assert.equal(css('.a { color: red; margin: 0; }'), '.a { margin: 0; }');
  assert.equal(css('.a { background: linear-gradient(90deg, #f00, #00f); color: transparent; margin: 0; }'), '.a { margin: 0; }', 'clipped text stays visible');
  assert.equal(css('body::before, .a { background: var(--ds-tile); margin: 0; }'), 'body::before, .a { margin: 0; }');
  assert.equal(css('body .a { background: var(--ds-tile); }'), 'body .a { background: var(--ds-tile); }');
  assert.equal(css('@media (min-width: 1px) { .a { color: hsl(0 0% 0%); margin: 0; } }'), '@media (min-width: 1px) { .a { margin: 0; } }');
  const dot = '<span class="ds-term__dot" style="background:#ff5f57"></span>';
  assert.match(normalizeTourColors(page(`${dot}<b class="text-white">x</b>`)).html, new RegExp(dot, 'u'));
  const svg = normalizeTourColors(page('<svg fill="none" stroke="#fff"><path fill="red" stroke="currentColor"></path></svg>'));
  assert.match(svg.html, /<svg fill="none" stroke="currentColor"><path fill="currentColor" stroke="currentColor">/u);
  assert.deepEqual(svg.fixes, { classes: 0, inline: 0, css: 0, attributes: 2 });
  // An answer that was cut off must still be refused, and broken CSS is for the sanitizer to report.
  for (const broken of ['<!DOCTYPE html><html><body class="text-white">', page('<p>x</p>', '.a { color: red'), undefined]) assert.equal(normalizeTourColors(broken).html, broken);
});

test('V37-O: the renderer version follows the Tour design', { timeout: 60_000 }, async (t) => {
  // A copy, because other test files read the version of this tree at the same time.
  const copy = await mkdtemp(join(tmpdir(), 'contentkit-v37-tree-'));
  t.after(() => rm(copy, { recursive: true, force: true }));
  for (const name of ['src', 'runtime']) await cp(join(kit, name), join(copy, name), { recursive: true });
  await cp(join(kit, 'package.json'), join(copy, 'package.json'));
  await symlink(await realpath(join(kit, 'node_modules')), join(copy, 'node_modules'));
  const script = "const { renderVersion } = await import('./src/services/media/render.mjs'); console.log(await renderVersion('html-tour'));";
  const version = async () => (await exec(process.execPath, ['--input-type=module', '-e', script], { cwd: copy })).stdout.trim();
  const first = await version();
  assert.equal(first, await renderVersion('html-tour'));
  for (const file of ['runtime/tour-design/ds.css', 'src/services/media/tour-design.mjs', 'src/services/media/tour-colors.mjs']) {
    const source = await readFile(join(copy, file));
    await writeFile(join(copy, file), Buffer.concat([source, Buffer.from('\n')]));
    assert.notEqual(await version(), first, file);
    await writeFile(join(copy, file), source);
  }
});

// -------------------------------------------------------------- browser ----

/** Open a prepared page as the audit does and run `probe` in it. */
async function inPage(t, html, probe, height = 1920) {
  const dir = await mkdtemp(join(tmpdir(), 'contentkit-v37-page-'));
  const browser = await openBrowser('chrome', { browserExecutable: await findBrowser(process.env) });
  try {
    await writeFile(join(dir, 'page.html'), html);
    const tab = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    await tab.setViewport({ width: 1080, height, deviceScaleFactor: 1 });
    await tab.goto({ url: `file://${join(dir, 'page.html')}`, timeout: 20_000 });
    return await tab.evaluate(probe);
  } finally {
    await browser.close({ silent: true });
    await rm(dir, { recursive: true, force: true });
  }
}

/** Every visible text of a page with its color, the fills behind it, its size and its font. */
async function probeTexts() {
  await document.fonts.ready;
  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent.trim();
    const element = walker.currentNode.parentElement;
    // An emoji brings its own colors.
    if (!/[\p{L}\p{N}]/u.test(text) || ['STYLE', 'SCRIPT'].includes(element.tagName)) continue;
    const style = getComputedStyle(element);
    const clear = /, 0\)$/u.test(style.color);
    const layers = [];
    for (let node = element; node && node !== document.body; node = node.parentElement) {
      if (!(clear && node === element)) layers.push(getComputedStyle(node).backgroundColor);
    }
    texts.push({ text, color: clear ? style.backgroundImage.match(/rgba?\([^)]+\)/gu) : [style.color], layers, size: Number.parseFloat(style.fontSize),
      font: style.fontFamily, title: element.classList.contains('ds-title') });
  }
  return { texts, body: getComputedStyle(document.body).backgroundImage, root: getComputedStyle(document.documentElement).backgroundImage };
}

const cssColor = (color) => {
  const [r, g, b, a = 1] = color.match(/[\d.]+/gu).map(Number);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
};
const ratio = ({ color, layers }, ground) => {
  const back = layers.reduceRight((below, layer) => opaque(cssColor(layer), below), ground);
  return Math.min(...color.map((value) => contrast(opaque(cssColor(value), back), back)));
};

/** The page of a real video, as the clips of compare-renders use it. `tiles` keeps the first ones. */
async function realPage(tiles = Infinity) {
  let tile = 0;
  return (await readFile(join(kit, 'fixtures/visual/mattpocock-skills/tour.page.html'), 'utf8'))
    .replace(/\s*<script src="[^"]*tailwind-browser\.js"><\/script>/u, '').replace(/\s*<link rel="stylesheet" href="[^"]*ds\.css">/u, '')
    .replace(/\s*<article class="scene[\s\S]*?<\/article>/gu, (article) => (++tile <= tiles ? article : ''));
}

for (const style of ['test-light', 'test-dark']) {
  test(`V37-E: every text of a real page can be read in ${style}`, { timeout: 180_000 }, async (t) => {
    const tokens = await tokensOf(style);
    const { html } = normalizeTourColors(await realPage());
    const raw = normalizeTourColors(await rawColors()).html;
    for (const theme of THEMES) for (const [name, source] of [['real', html], ['raw', raw]]) {
      const { pages } = await generatedTourPage(source, { theme, tokens });
      const { texts, body, root } = await inPage(t, pages.get('generated-page'), probeTexts);
      assert.ok(texts.length > (name === 'real' ? 30 : 10), `${theme}: ${texts.length} texts`);
      for (const text of texts) {
        const value = ratio(text, tokens.colors.background);
        assert.ok(value >= (text.size >= 24 ? 3 : 4.5), `${theme} ${name} "${text.text}" ${value.toFixed(2)} ${JSON.stringify(text)}`);
      }
      for (const image of [body, root]) assert.match(image, /^radial-gradient/u);
      const titles = texts.filter(({ title }) => title);
      assert.ok(titles.length && titles.every(({ font }) => font.startsWith('"JetBrains Mono"')), `${theme} title font`);
      if (theme === 'terminal') assert.ok(texts.find(({ title }) => title).color[0].startsWith('rgb'), 'the flat title');
    }
  });
}

test('V37-L: a font of the style is in the page', { timeout: 60_000 }, async (t) => {
  const source = tourPage(2).replace('Trang 1</h2>', 'Ứng dụng đường truyền mã hóa</h2>');
  const { pages } = await generatedTourPage(source, { theme: 'repo', tokens: await tokensOf('test-light') });
  const measured = await inPage(t, pages.get('generated-page'), async () => {
    await document.fonts.ready;
    const title = document.getElementById('t1-h');
    title.style.alignSelf = 'flex-start';
    title.style.whiteSpace = 'nowrap';
    const { width } = title.getBoundingClientRect();
    title.style.fontFamily = 'ui-sans-serif, system-ui, sans-serif';
    return { width, fallback: title.getBoundingClientRect().width,
      loaded: [...document.fonts].filter(({ family, status }) => family.replaceAll('"', '') === 'JetBrains Mono' && status === 'loaded').map(({ unicodeRange }) => unicodeRange) };
  });
  assert.ok(measured.loaded.some((range) => /1EA0/iu.test(range)), 'the Vietnamese file');
  assert.ok(measured.loaded.some((range) => /^U\+0/iu.test(range)), 'the Latin file');
  assert.ok(Math.abs(measured.width - measured.fallback) > 5, JSON.stringify(measured));
});

test('V37-E: the lines of the terminal tile say what they are in every style', async () => {
  const lines = async (tokens) => Object.fromEntries([...(await styleTourCss(tokens)).matchAll(/--ds-(term-[a-z]+|fail|ok): ([^;]+);/gu)].map(([, name, value]) => [name, value]));
  for (const id of ['test-light', 'test-dark']) {
    const tokens = await tokensOf(id);
    const css = await lines(tokens);
    assert.equal(css['term-ok'], tokens.colors.ok, `${id} PASS`);
    assert.equal(css.fail, tokens.colors.fail);
    assert.notEqual(css['term-ai'], css.fail, `${id} summary`);
    const same = await lines({ ...tokens, code: { ...tokens.code, string: tokens.colors.fail } });
    assert.notEqual(same['term-ai'], css.fail, `${id} with a string color equal to fail`);
  }
  // A result line that cannot be read on the terminal tile is a problem of the style.
  const style = await json(`${fixtureStyles}test-light/visual-style.json`);
  Object.assign(style.code, { background: '#14201A', text: '#FFFFFF', comment: '#FFFFFF', string: '#FFFFFF', keyword: '#FFFFFF', number: '#FFFFFF', punctuation: '#FFFFFF' });
  // The accent of this style is too dark for the code box of the paper Slide too, which V36 reports on its own.
  assert.deepEqual(styleProblems(style).filter(({ path }) => !path.startsWith('overrides.paper.')).map(({ path, reason }) => [path, reason]), [['colors.ok', 'contrast'], ['colors.fail', 'contrast']]);
});

// -------------------------------------------------------------- project ----

// One WAV per scene: `[SEC=2.5]` in the narration sets its length, one second otherwise.
const fakeSpeech = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) console.log('vieneu-v37-fixture');
else for (const line of readFileSync(value('--test_list'), 'utf8').trim().split('\\n')) {
  const { id, text } = JSON.parse(line);
  const seconds = /\\[SEC=([0-9.]+)\\]/.exec(text.replace(/[a-j](?=[a-j.]*\\])/g, (letter) => 'abcdefghij'.indexOf(letter)))?.[1] ?? '1';
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', seconds, '-ar', '48000', '-ac', '1', join(value('--res_dir'), id + '.wav')]);
}
`;

let shared;
before(async () => { shared = await mkdtemp(join(tmpdir(), 'contentkit-v37-')); });
after(() => rm(shared, { recursive: true, force: true }));

const isPagePrompt = (prompt) => /Page phase/u.test(prompt);
const styled = (styleId) => ({ videoSettings: { styleId } });

/** A project with the fixture styles and a Gateway that answers with `page(round)` and `camera()`. */
async function project(t, { page: answerPage, camera = () => cameraAnswer({ points: 2, words: 66, seconds: 4, scenes: 2 }) } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v37-project-'));
  const state = { page: answerPage, camera, prompts: [] };
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url === '/v1/catalog') return res.end(JSON.stringify({ entries: [{ workspace_id: 'v37', provider: 'codex', status: 'ready' }] }));
    if (!body) return res.end(JSON.stringify({ max_parallel: 1 }));
    const { prompt } = JSON.parse(body);
    state.prompts.push(prompt);
    const text = isPagePrompt(prompt) ? await state.page(state.prompts.filter(isPagePrompt).length) : await state.camera();
    return res.end(JSON.stringify({ run_id: `v37-${state.prompts.length}`, provider: 'codex', text }));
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
  await writeFile(join(root, 'contentkit.yaml'), stringify({
    schemaVersion: 1, paths: { cacheDir: join(shared, 'cache') },
    ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: `http://127.0.0.1:${server.address().port}`, provider: 'codex', workspaceId: 'v37', stream: false,
    } } },
    captions: { mode: 'segment', language: 'vi' }, tools: { browserBin: await findBrowser(process.env) },
    tts: { defaultProfileByLanguage: { vi: 'fixture' }, profiles: { fixture: {
      engine: 'vieneu', language: 'vi', pythonBin: join(root, 'voice.cjs'), model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
      voice: { kind: 'model-default' }, tempo: 1,
    } } },
  }));
  const env = { ...process.env, [ENV_LOCK_FILE]: join(root, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(root, 'lock-state') };
  const app = createApp(await loadConfig(join(root, 'contentkit.yaml'), { cwd: root, env }), { stylesDir });
  /** A built-in template with one theme, small enough for a test. */
  const pack = async (id = 'html-tour-generated', { theme = 'repo', edit } = {}) => {
    const path = join(root, 'packs', `${id}-${theme}${edit ? '-edited' : ''}`);
    if (!await access(path).then(() => true, () => false)) {
      await cp(join(kit, 'templates', id), path, { recursive: true });
      const yaml = join(path, 'template.yaml');
      await writeFile(yaml, (await readFile(yaml, 'utf8')).replace(/\bwidth: \d+/u, 'width: 540').replace(/\bheight: \d+/u, 'height: 960')
        .replace(/\bfps: \d+/u, 'fps: 10').replace(/^tourTheme: .*$/mu, `tourTheme: ${theme}`).replace(/^tourThemes: .*\n/mu, ''));
      await edit?.(path);
    }
    return { templatePath: path };
  };
  const request = async (options) => ({ source: { kind: 'text', value: 'Một nguồn để viết.' }, language: 'vi', ...await pack(...options) });
  return {
    root, state, app, pack, stylesDir,
    run: async (options, ...packOptions) => app.run(await request(packOptions), { rerender: true, ...options }),
    generate: async (options, ...packOptions) => app.generate(await request(packOptions), { rerender: true, ...options }),
    pagePrompts: () => state.prompts.filter(isPagePrompt),
    editStyle: async (id, change) => {
      const file = join(stylesDir, id, 'visual-style.json');
      const style = await json(file);
      change(style);
      await writeFile(file, JSON.stringify(style));
    },
  };
}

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
const seen = (frames, hex, slack = 12) => frames.flat().filter((color) => distance(color, rgb(hex)) <= slack).length;
/** How many pixels of full-size frames are close to each color. `keep(x, y, frame)` limits the place. */
async function pixels(file, colors, keep = () => true, slack = 30) {
  const { stdout } = await exec('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer', maxBuffer: 1024 * 1024 * 1024 });
  const wanted = Object.entries(colors).map(([name, color]) => [name, rgb(color)]);
  const counts = Object.fromEntries(wanted.map(([name]) => [name, 0]));
  for (let at = 0; at < stdout.length; at += 3) {
    for (const [name, [r, g, b]] of wanted) {
      if (Math.abs(stdout[at] - r) > slack || Math.abs(stdout[at + 1] - g) > slack || Math.abs(stdout[at + 2] - b) > slack) continue;
      const index = at / 3;
      if (keep(index % 540, Math.floor(index / 540) % 960, Math.floor(index / 540 / 960))) counts[name]++;
    }
  }
  return counts;
}
/** The bottom right corner of each frame. Nothing is drawn over the page there. */
const corners = (frames) => frames.map((frame) => frame.at(-1));

// ------------------------------------------------------------ commands ----

test('V37-M: a page prompt with an unknown marker is rejected', { timeout: 60_000 }, async (t) => {
  const p = await project(t, {});
  const { templatePath } = await p.pack('html-tour-generated', { edit: async (path) => {
    const file = join(path, 'page-prompt.md');
    await writeFile(file, `${await readFile(file, 'utf8')}\n{{style:unknown}}\n`);
  } });
  const { stdout } = await exec(process.execPath, [join(kit, 'src/app/cli.mjs'), 'templates', 'check', '--path', templatePath, '--json']).catch((error) => error);
  const { ok, error } = JSON.parse(stdout);
  assert.equal(ok, false);
  assert.match(error.message, /\{\{style:unknown\}\}/u);
});

test('V37: a pack without its page prompt does not break the template list', { timeout: 60_000 }, async (t) => {
  const p = await project(t, {});
  const before = await p.app.listTemplates({ details: true });
  const packs = join(p.root, 'broken');
  for (const [id, damage] of [['my-tour', (file) => rm(file)], ['my-long-tour', (file) => writeFile(file, 'x'.repeat(200_000))]]) {
    const pack = join(packs, id);
    await cp(join(kit, 'templates/html-tour-generated'), pack, { recursive: true });
    await writeFile(join(pack, 'template.yaml'), (await readFile(join(pack, 'template.yaml'), 'utf8')).replace('id: html-tour-generated', `id: ${id}`));
    await damage(join(pack, 'page-prompt.md'));
  }
  const config = await loadConfig(join(p.root, 'contentkit.yaml'), { cwd: p.root, env: process.env });
  config.paths.templateDirs = [packs];
  const listed = await listTemplates(config, { details: true });
  assert.equal(listed.length, before.length + 2);
  for (const id of ['my-tour', 'my-long-tour']) assert.equal(listed.find((entry) => entry.id === id).styleSurface, null, id);
  assert.equal(listed.find(({ id }) => id === 'html-tour-generated').styleSurface, 'tour');
});

test('V37-D: an answer with fixed colors is cleaned in a style and kept in classic', { timeout: 900_000 }, async (t) => {
  const answer = await rawColors();
  const p = await project(t, { page: () => answer });
  const run = await p.generate(styled('test-light'));
  const { tourPage: stored, tourColorFixes, styleId } = run.generation;
  assert.equal(run.state, 'completed');
  assert.equal(styleId, 'test-light');
  assert.deepEqual(tourColorFixes, RAW_FIXES);
  assert.deepEqual(tourColorLiterals(stored.html), []);
  assert.doesNotMatch(stored.html, /#[0-9a-f]{6}|rgba|hsl\(|orange|-(?:white|slate|sky|cyan|blue)\b/iu);
  assert.equal(p.state.prompts.length, 2, 'no repair');
  assert.match(p.pagePrompts()[0], /The page is `light`\./u);

  const plain = await p.generate({});
  assert.equal(plain.generation.tourPage.html, answer.trim());
  assert.equal('tourColorFixes' in plain.generation, false);
  assert.doesNotMatch(p.pagePrompts()[1], /\{\{|The page is `/u);
});

test('V37-H: a page that fails the audit gets one repair and is cleaned too', { timeout: 300_000 }, async (t) => {
  const wide = tourPage(2).replace('<p class="text-5xl">Nội dung 2.</p>', '<p class="text-5xl text-white whitespace-nowrap self-start">' + 'Một dòng quá dài '.repeat(8) + '</p>');
  const p = await project(t, { page: (round) => (round === 1 ? wide : tourPage(2).replaceAll('class="text-5xl"', 'class="text-5xl text-gray-300"')) });
  const run = await p.generate(styled('test-light'));
  assert.equal(run.state, 'completed');
  const prompts = p.pagePrompts();
  assert.equal(prompts.length, 2);
  assert.match(prompts[1].split('[CORRECTION')[1], /outside-viewport \("Một dòng quá dài/u);
  assert.ok(run.generation.tourPageFeedback.violations.every(({ tile }) => tile === 'tile-2'));
  assert.deepEqual(tourColorLiterals(run.generation.tourPage.html), []);
  assert.deepEqual(run.generation.tourColorFixes, { classes: 2, inline: 0, css: 0, attributes: 0 });
});

/** Stop a run when its page is stored and the camera is not asked yet. */
async function stoppedAfterPage(p, start) {
  const abort = new AbortController();
  const failure = await start({ signal: abort.signal, onEvent: ({ state }) => {
    if (state === 'prepared' && p.pagePrompts().length) abort.abort();
  } }).then(() => null, (error) => error);
  assert.ok(failure?.runId, String(failure));
  assert.equal(p.state.prompts.length, p.pagePrompts().length, 'the camera was not asked');
  return failure.runId;
}

test('V37-I: a run stopped after its page keeps the page and its colors', { timeout: 900_000 }, async (t) => {
  const p = await project(t, { page: () => tourPage(2) });
  const id = await stoppedAfterPage(p, (options) => p.run({ ...styled('test-light'), ...options }));
  await p.editStyle('test-light', (style) => { style.colors.background = '#FFE0E0'; });
  const run = await p.app.resume(id);
  assert.deepEqual([p.pagePrompts().length, p.state.prompts.length], [1, 2]);
  const shown = corners(await areas(run.video.output)).at(5);
  assert.ok(distance(shown, rgb('#F4F1EA')) <= 12, `pinned background, not ${shown}`);
});

test('V37-N: every page of a long Tour is cleaned and has the style', { timeout: 300_000 }, async (t) => {
  const p = await project(t, { page: () => tourPage(20).replaceAll('class="text-5xl"', 'class="text-5xl text-white"') });
  const id = await stoppedAfterPage(p, (options) => p.generate({ videoSettings: { styleId: 'test-light', contentMode: 'long', targetMinutes: 7 }, ...options }));
  const { template } = await createArtifactService(join(p.root, 'data/runs'), { stylesDir: p.stylesDir }).snapshots(await p.app.status(id));
  assert.equal(template.tourPages.size, 2);
  for (const html of template.tourPages.values()) {
    assert.match(html, /--ds-accent: ?#1D4E89/u);
    assert.match(html, /class="text-5xl ds-body"/u);
    assert.doesNotMatch(html, /class="[^"]*text-white/u);
  }
  assert.equal((await p.app.status(id)).generation.tourColorFixes.classes, 20);
});

test('V37-E: a rendered Tour has the background of the style in every theme', { timeout: 1_800_000 }, async (t) => {
  const p = await project(t, { page: () => realPage(2) });
  const { background } = (await tokensOf('test-light')).colors;
  for (const theme of THEMES) {
    const run = await p.run(styled('test-light'), 'html-tour-generated', { theme });
    const frames = await areas(run.video.output);
    for (const [frame, color] of corners(frames).entries()) assert.ok(distance(color, rgb(background)) <= 24, `${theme} frame ${frame}: ${color}`);
    assert.equal(seen(frames, '#1C1917', 5) + seen(frames, '#0B0F1A', 5), 0, `${theme} shows the old background`);
    assert.equal(seen(frames, '#FF7A2F') + seen(frames, '#2DD4BF'), 0, `${theme} shows the old accents`);
  }
});

test('V37-F: overlays and cuts take their colors from the style', { timeout: 900_000 }, async (t) => {
  const code = '<pre class="text-4xl">' + [1, 2, 3].map((line) => `<span data-line="${line}" class="block">dòng ${line}</span>`).join('\n') + '</pre>';
  const p = await project(t, {
    page: () => tourPage(4).replace('<p class="text-5xl">Nội dung 1.</p>', '<span class="ds-stat text-[10rem]">9.5K</span>')
      .replace('<p class="text-5xl">Nội dung 2.</p>', '<span class="ds-stat stars-count text-[10rem]">109K</span>').replace('<p class="text-5xl">Nội dung 3.</p>', code),
    camera: () => JSON.stringify({
      schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata: { title: 'V37', description: 'V37', hashtags: ['#v37'] },
      camera: { transitionMs: 800, kenBurns: true },
      scenes: [{ emphasis: 'focus' }, { emphasis: 'stars' }, { lineFocus: [2] },
        { annotation: 'circle', cursor: { from: { x: 200, y: 6000 }, to: { x: 700, y: 6900 }, kind: 'click' } }].map((extra, index) => ({
        id: `s${index + 1}`, narration: `[SEC=2] Cảnh số ${index + 1}.`, group: `g${index + 1}`, focus: { selector: `#tile-${index + 1}` }, ...extra,
      })),
    }),
  });
  const { background, accent } = (await tokensOf('test-light')).colors;
  const run = await p.run(styled('test-light'));
  const frames = await areas(run.video.output);
  assert.equal(seen(frames, '#000000'), 0, 'a cut or the page is black');
  // The marks are a few pixels wide, so they are counted in full-size frames.
  const old = await pixels(run.video.output, { cyan: '#22D3EE', blue: '#60A5FA', violet: '#A78BFA', amber: '#FBBF24', star: '#FFD166' });
  for (const [name, count] of Object.entries(old)) assert.ok(count < 400, `${count} pixels of the old ${name}`);
  const drawn = async (keep) => (await pixels(run.video.output, { accent }, keep)).accent;
  // Above the caption only the circle is drawn there; left of the code only the edge of the focused line.
  assert.ok(await drawn((_x, y, frame) => frame >= 80 && y > 40 && y < 320) > 2000, 'the circle has the accent');
  assert.ok(await drawn((x, y, frame) => frame >= 50 && frame < 72 && x < 18 && y > 400 && y < 450) > 50, 'the focused line has the accent');
  // At a cut the shutter covers the page, so almost every area has one color.
  const cuts = frames.slice(10, -10).filter((frame) => frame.filter((color) => distance(color, rgb(background)) <= 6).length > frame.length * 0.85);
  assert.ok(cuts.length >= 3, `${cuts.length} frames are covered at three cuts`);
});

test('V37-J: a finished Tour keeps the style its page was written for', { timeout: 1_800_000 }, async (t) => {
  const p = await project(t, { page: () => tourPage(2) });
  const light = await p.run(styled('test-light'));
  const plain = await p.run({});
  const asked = p.state.prompts.length;
  const conflict = (pinned, requested) => (error) => {
    assert.deepEqual([error.code, error.exitCode, error.retryable, error.details], ['visual_style_conflict', 3, false, { pinned, requested }]);
    return true;
  };
  for (const options of [{}, styled('test-light')]) {
    const again = await p.app.render(light.id, options);
    assert.equal(again.video.checkpoints.render.key, light.video.checkpoints.render.key);
    assert.deepEqual([formatRunStatusData(again).styleId, formatRunStatusData(again).styleApplied], ['test-light', true]);
  }
  await assert.rejects(p.app.render(light.id, styled('test-dark')), conflict('test-light', 'test-dark'));
  await assert.rejects(p.app.render(light.id, styled('classic')), conflict('test-light', 'classic'));
  const classic = await p.app.render(plain.id, styled('classic'));
  assert.equal(classic.video.checkpoints.render.key, plain.video.checkpoints.render.key);
  await assert.rejects(p.app.render(plain.id, styled('test-light')), conflict('classic', 'test-light'));
  const styleFields = (data) => Object.entries(data).filter(([key]) => key.startsWith('style'));
  const fixture = await json(join(kit, '../content-studio-ui/contracts/fixtures/v1/valid/content-lineup/run.styled-tour.json'))
    .catch((error) => { if (error.code !== 'ENOENT') throw error; });
  if (fixture) assert.deepEqual(styleFields(fixture.data), styleFields(formatRunStatusData(classic)), 'the Studio fixture');
  assert.equal((await p.app.status(light.id)).generation.styleId, 'test-light');
  assert.equal(p.state.prompts.length, asked, 'no Gateway call');
});

test('V37-K: a Tour without the markers accepts a style and ignores it', { timeout: 1_800_000 }, async (t) => {
  const p = await project(t, { page: () => tourPage(2) });
  const custom = { edit: async (path) => {
    const file = join(path, 'page-prompt.md');
    await writeFile(file, stylePagePrompt(await readFile(file, 'utf8'), null));
  } };
  const chibi = await json(join(kit, 'templates/html-tour-chibi/examples/plan.json'));
  for (const [template, options] of [['html-tour-chibi', {}], ['html-tour-generated', custom]]) {
    p.state.camera = template === 'html-tour-chibi' ? () => JSON.stringify(chibi) : () => cameraAnswer({ points: 2, words: 66, seconds: 4, scenes: 2 });
    const plain = await p.run({}, template, options);
    const sent = await p.run(styled('test-light'), template, options);
    const data = formatRunStatusData(sent);
    assert.deepEqual([data.state, data.styleId, data.styleApplied, data.styleReason], ['rendered', 'test-light', false, 'template_unsupported'], template);
    assert.equal('tourColorFixes' in sent.generation, false);
    assert.equal(sent.video.checkpoints.render.key, plain.video.checkpoints.render.key, template);
  }
});

test('V37-F: only the fixed colors are left in the Tour overlays', async () => {
  const fixed = {
    'CameraStage.tsx': ['#000000', 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0.10)', 'rgba(0, 0, 0, 0.35)', 'rgba(0, 0, 0, 0.60)', 'rgba(0, 0, 0, 0.75)',
      'rgba(255, 165, 0, 0.18)', 'rgba(255, 255, 255, 0.10)'],
    'CursorOverlay.tsx': ['#0F172A', '#FFFFFF'], 'AnnotationInk.tsx': [], 'RepoLabelOverlay.tsx': [],
  };
  for (const [file, expected] of Object.entries(fixed)) {
    const source = (await readFile(join(kit, 'runtime/legacy/HtmlTour', file), 'utf8')).replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:])\/\/.*$/gmu, '$1');
    assert.deepEqual((source.match(/#[0-9a-f]{3,8}\b|rgba?\([\d., ]*\)/giu) ?? []).sort(), expected, file);
  }
});
