// Design layer of generated HTML Tour pages, ported from the legacy Voice UI
// (create-video-from-md/my-ai-news-video at 87f26b2): the hand-owned ds.css kit,
// Be Vietnam Pro from @fontsource and the Tailwind utilities a page uses,
// compiled ahead of time instead of loading the Tailwind browser runtime.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { load } from 'cheerio';
import { compile } from 'tailwindcss';

const require = createRequire(import.meta.url);
const DS_CSS = new URL('../../../runtime/tour-design/ds.css', import.meta.url);
const FONT_URL = /url\("[^"]*@fontsource\/be-vietnam-pro\/files\/([a-z0-9-]+\.woff2)"\)/g;
export const TOUR_THEMES = Object.freeze(['repo', 'stat', 'terminal']);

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

/** Add the compiled design CSS to the page head and select the ds.css theme on <html>. */
export async function injectTourDesign(html, theme) {
  if (!TOUR_THEMES.includes(theme)) throw new Error(`Unknown Tour theme: ${theme}`);
  const css = await compileTourCss(html);
  const $ = load(html);
  $('html').attr('data-theme', theme);
  // Appended last, as the legacy CameraStage did, so ds.css wins over the page's own styles.
  $('head').append($('<style></style>').text(css));
  return $.html();
}
