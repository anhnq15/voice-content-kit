// Design layer of generated HTML Tour pages, ported from the legacy Voice UI
// (create-video-from-md/my-ai-news-video at 87f26b2): the hand-owned ds.css kit,
// Be Vietnam Pro from @fontsource and the Tailwind utilities a page uses,
// compiled ahead of time instead of loading the Tailwind browser runtime.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { load } from 'cheerio';
import postcss from 'postcss';
import { compile } from 'tailwindcss';
import { alpha, contrast, fontStack, mix, opaque, rgbOf, styleHelpers } from '../../../runtime/visual-style.mjs';
import { styleFontCss } from '../style-fonts.mjs';

const require = createRequire(import.meta.url);
const DS_CSS = new URL('../../../runtime/tour-design/ds.css', import.meta.url);
const FONT_URL = /url\("[^"]*@fontsource\/be-vietnam-pro\/files\/([a-z0-9-]+\.woff2)"\)/g;
export const TOUR_THEMES = Object.freeze(['repo', 'stat', 'terminal']);

/** System fonts for code, as in ds.css. */
const MONO_STACK = 'ui-monospace, SFMono-Regular, Menlo, monospace';
const tailwindDir = dirname(require.resolve('tailwindcss/package.json'));
let designCss;

/** ds.css with every Be Vietnam Pro face inlined as a data URL. */
async function dsCss() {
  designCss ??= (async () => {
    const source = await readFile(DS_CSS, 'utf8');
    const fonts = new Map();
    for (const [, name] of source.matchAll(FONT_URL)) {
      if (!fonts.has(name)) {
        const bytes = await readFile(require.resolve(`@fontsource/be-vietnam-pro/files/${name}`));
        fonts.set(name, `url("data:font/woff2;base64,${bytes.toString('base64')}")`);
      }
    }
    return source.replace(FONT_URL, (_, name) => fonts.get(name));
  })();
  return designCss;
}

// Text without a ds-* font class used the Tailwind default stack (ui-sans-serif, system-ui, ...),
// so it took the host's system font: SF Pro on macOS, DejaVu Sans on Ubuntu, with different
// line breaks. Pages default to the bundled Be Vietnam Pro instead. Monospace stacks keep
// ui-monospace, SFMono-Regular and Menlo; "Menlo" is declared as the bundled JetBrains Mono.
// macOS still draws ui-monospace (SF Mono) first, so only hosts without it (Linux) reach the
// bundled face. The tour sanitizer allows no local() source, unlike runtime/legacy/slide/fonts.ts.
const LATIN = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const VIETNAMESE = 'U+0102-0103,U+0110-0111,U+0128-0129,U+0168-0169,U+01A0-01A1,U+01AF-01B0,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+0329,U+1EA0-1EF9,U+20AB';
let kitCss;

/** Bundled default faces of a Tour page (see above). Appended after Tailwind so they win over its preflight. */
async function kitFontCss() {
  kitCss ??= (async () => {
    const faces = [];
    for (const weight of ['400', '700']) {
      for (const [subset, range] of [['latin', LATIN], ['vietnamese', VIETNAMESE]]) {
        const bytes = await readFile(require.resolve(`@fontsource/jetbrains-mono/files/jetbrains-mono-${subset}-${weight}-normal.woff2`));
        faces.push(`@font-face { font-family: "Menlo"; font-style: normal; font-weight: ${weight}; font-display: block; `
          + `src: url("data:font/woff2;base64,${bytes.toString('base64')}") format("woff2"); unicode-range: ${range}; }`);
      }
    }
    return `${faces.join('\n')}\nhtml, :host { font-family: var(--ds-font); }\n:root { --font-sans: var(--ds-font); --default-font-family: var(--ds-font); }`;
  })();
  return kitCss;
}

async function loadStylesheet(id, base) {
  const file = id === 'tailwindcss' ? join(tailwindDir, 'index.css') : join(base, id);
  if (!file.startsWith(tailwindDir)) throw new Error(`Tour design cannot import ${id}`);
  return { content: await readFile(file, 'utf8'), base: dirname(file) };
}

function classCandidates(html) {
  const $ = load(html);
  const candidates = new Set();
  $('[class]').each((_, element) => {
    for (const token of ($(element).attr('class') ?? '').split(/\s+/u)) if (token) candidates.add(token);
  });
  return [...candidates];
}

/**
 * Compile only the Tailwind 4 utilities referenced by `html` (without ds.css),
 * used by Frame AI pages whose design template uses Tailwind classes.
 */
export async function compileTailwindUtilities(html) {
  const candidates = classCandidates(html);
  if (!candidates.length) return '';
  const compiler = await compile('@import "tailwindcss";', { base: tailwindDir, loadStylesheet });
  return compiler.build(candidates);
}

/**
 * Bundled Be Vietnam Pro @font-face rules as data URLs so offline Frame pages
 * render Vietnamese diacritics cleanly on Linux hosts lacking system fonts.
 */
export async function bundledBeVietnamProCss() {
  const source = await dsCss();
  const faces = [...source.matchAll(/@font-face\s*\{[\s\S]*?\}/gu)].map((m) => m[0]);
  return faces.join('\n');
}

/**
 * CSS for one Tour page: ds.css (Be Vietnam Pro faces as data URLs) followed by
 * Tailwind 4 theme, preflight and the utilities the page's class attributes use,
 * then the kit's bundled default faces.
 * A fresh compiler per page keeps the output limited to that page.
 */
export async function compileTourCss(html) {
  const compiler = await compile('@import "tailwindcss";', { base: tailwindDir, loadStylesheet });
  return `${await dsCss()}\n${compiler.build(classCandidates(html))}\n${await kitFontCss()}`;
}

/** The corners of the boxes in ds.css with the radius of a style. Circles (50%) stay round. */
async function scaledCorners(r) {
  const rules = [];
  postcss.parse(await readFile(DS_CSS, 'utf8')).walkDecls('border-radius', ({ parent, value }) => {
    if (!value.includes('%')) rules.push(`${parent.selector} { border-radius: ${value.replace(/[\d.]+/gu, (size) => r(Number(size)))}; }`);
  });
  return rules;
}

/**
 * CSS of a visual style for a Tour page: every --ds-* variable of ds.css, the page background, the shapes
 * and the fonts. `classic` has none, so ds.css and the page decide everything there.
 */
export async function styleTourCss(tokens) {
  const { colors, code, fonts, shape, emphasis, overrides: { title, tour } } = tokens;
  const { r } = styleHelpers(tokens);
  const gradient = (angle, ...stops) => `linear-gradient(${angle}, ${stops.join(', ')})`;
  // The summary line of the terminal tile must not look like its error line, which is `fail`.
  const summary = [code.string, code.keyword, code.text].find((color) => color.toLowerCase() !== colors.fail.toLowerCase());
  // `ok` also has to read on a light page, so it can be too dark for the small text on a dark terminal tile.
  const ground = opaque(code.background, tour.page[1]);
  const terminalOk = Array.from({ length: 11 }, (_, step) => (step ? mix(colors.ok, code.text, step / 10) : colors.ok))
    .find((color) => contrast(color, ground) >= 4.5) ?? colors.ok;
  const variables = {
    accent: colors.accent,
    'accent-rgb': rgbOf(colors.accent),
    'accent-grad': gradient('135deg', `${colors.accent} 0%`, `${colors.accentEnd} 100%`),
    'accent-tint': alpha(colors.accent, 0.10),
    'accent-edge': alpha(colors.accent, 0.35),
    accent2: colors.accent2,
    'accent2-text': tour.accent2Text,
    'accent2-tint': alpha(colors.accent2, 0.10),
    'accent2-edge': alpha(colors.accent2, 0.35),
    'accent-text': tour.accentText,
    'accent-text-dim': tour.accentText,
    'title-grad': gradient('180deg', `${title.slide[0]} 0%`, `${title.slide[1]} 55%`, `${title.slide[2]} 100%`),
    ink: tour.ink,
    dim: tour.dim,
    ok: colors.ok,
    fail: colors.fail,
    panel: tour.panel,
    'panel-edge': tour.panelEdge,
    font: fontStack(fonts.body),
    'font-heading': fontStack(fonts.heading),
    mono: fonts.mono === 'system' ? MONO_STACK : fontStack(fonts.mono, MONO_STACK),
    tile: tour.tile,
    'tile-edge': tour.tileEdge,
    'title-flat': tour.ink,
    'terminal-edge': alpha(colors.accent, 0.35),
    'term-bg': code.background,
    'term-edge': colors.line,
    'term-bar': code.bar,
    'term-text': code.text,
    'term-dim': code.comment,
    'term-prompt': code.keyword,
    'term-tool': code.keyword,
    'term-ok': terminalOk,
    'term-ai': summary,
    'term-info': code.punctuation,
  };
  const body = (theme = '') => ['html', 'body'].map((tag) => `${tag}[data-theme${theme}]`).join(', ');
  return [
    await styleFontCss(tokens),
    // CameraStage puts the theme on <body> too, and [data-theme="terminal"] sets variables there.
    `${body()} { ${Object.entries(variables).map(([name, value]) => `--ds-${name}: ${value};`).join(' ')} }`,
    `${body('="terminal"')} { --ds-font: var(--ds-mono); --ds-font-heading: var(--ds-mono); }`,
    `html, body { background: radial-gradient(ellipse at top, ${tour.page[0]} 0%, ${tour.page[1]} 60%); }`,
    ...(shape.radius === 1 ? [] : await scaledCorners(r)),
    // A gradient is cut off at the box of the text, which is lower than the stacked tone marks of some fonts.
    // The variant of the terminal theme has no gradient and is more specific, so it stays.
    ...(new Set(title.slide).size === 1 ? [`.ds-title { background: none; -webkit-background-clip: border-box; background-clip: border-box; color: ${title.slide[0]}; }`] : []),
    // A mark without its own fill is black. In the layer of Tailwind's reset, so a class of the page wins.
    '@layer base { svg:not([fill]) { fill: currentColor; } }',
    ...(emphasis === 'flat' ? ['.ds-eyebrow::before { box-shadow: none; }', 'body[data-theme] .ds-stat { filter: none; }'] : []),
  ].join('\n');
}

/**
 * Add the compiled design CSS to the page head and select the ds.css theme on <html>.
 * `tokens` are those of a visual style other than `classic`.
 */
export async function injectTourDesign(html, theme, { tokens } = {}) {
  if (!TOUR_THEMES.includes(theme)) throw new Error(`Unknown Tour theme: ${theme}`);
  const css = await compileTourCss(html);
  const $ = load(html);
  $('html').attr('data-theme', theme);
  // Appended last, as the legacy CameraStage did, so ds.css wins over the page's own styles.
  $('head').append($('<style></style>').text(css));
  if (tokens) {
    // The audit opens the page without CameraStage, which sets the theme on <body> in the video.
    $('body').attr('data-theme', theme);
    $('head').append($('<style></style>').text(await styleTourCss(tokens)));
  }
  return $.html();
}
