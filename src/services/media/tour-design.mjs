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
 * CSS for one Tour page: ds.css (Be Vietnam Pro faces as data URLs) followed by
 * Tailwind 4 theme, preflight and the utilities the page's class attributes use.
 * A fresh compiler per page keeps the output limited to that page.
 */
export async function compileTourCss(html) {
  const compiler = await compile('@import "tailwindcss";', { base: tailwindDir, loadStylesheet });
  return `${await dsCss()}\n${compiler.build(classCandidates(html))}`;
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
