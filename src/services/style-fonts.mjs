// Fonts a visual style can name: the @fontsource files of each family, their hashes and their place in a render bundle.
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { sha256 } from './files.mjs';
import { DEFAULT_STYLE_ID } from '../../runtime/visual-style.mjs';

const { resolve: resolvePackage } = createRequire(import.meta.url);

const both = ['latin', 'vietnamese'];
/**
 * Family -> @fontsource package and the weights the components use. Each needs `latin` and `vietnamese` files.
 * `singleWeight`: the family has one weight only. Its face serves every weight, so the browser adds no false bold.
 * `sizeAdjust`: the glyphs are drawn smaller. Bungee has only capitals, whose stacked tone marks touch the line
 * above at the line heights of the components.
 */
export const FONT_CATALOG = {
  Arimo: { package: '@fontsource/arimo', weights: [400, 700], subsets: both },
  'Be Vietnam Pro': { package: '@fontsource/be-vietnam-pro', weights: [400, 700, 800, 900], subsets: both },
  Bungee: { package: '@fontsource/bungee', weights: [400], subsets: both, singleWeight: true, sizeAdjust: '82%' },
  Inter: { package: '@fontsource/inter', weights: [400, 700, 900], subsets: both },
  'JetBrains Mono': { package: '@fontsource/jetbrains-mono', weights: [400, 700], subsets: both },
  Lora: { package: '@fontsource/lora', weights: [400, 700], subsets: both },
  Manrope: { package: '@fontsource/manrope', weights: [400, 700, 800], subsets: both },
  Montserrat: { package: '@fontsource/montserrat', weights: [400, 700, 900], subsets: both },
  'Playfair Display': { package: '@fontsource/playfair-display', weights: [400, 700, 900], subsets: both },
  'Space Grotesk': { package: '@fontsource/space-grotesk', weights: [400, 700], subsets: both },
  'Space Mono': { package: '@fontsource/space-mono', weights: [400, 700], subsets: both },
};

/** `font_unknown` and `font_vietnamese` of the three fonts of a style file. */
export function fontProblems({ fonts }, catalog = FONT_CATALOG) {
  return Object.entries(fonts).flatMap(([key, family]) => {
    if (key === 'mono' && family === 'system') return [];
    const path = `fonts.${key}`;
    if (!Object.hasOwn(catalog, family)) {
      return [{ path, reason: 'font_unknown', actual: family, expected: Object.keys(catalog).join(', ') }];
    }
    return catalog[family].subsets.includes('vietnamese') ? [] : [{ path, reason: 'font_vietnamese', actual: family }];
  });
}

async function familyFaces(family) {
  const entry = FONT_CATALOG[family];
  if (!entry) throw new Error(`Font ${family} is not in the font catalog`);
  const find = async (file) => {
    try {
      const path = resolvePackage(`${entry.package}/${file}`);
      return { path, data: await readFile(path) };
    } catch (error) {
      throw new Error(`Font ${family} cannot be read: ${entry.package}/${file} (${error.code ?? error.message})`);
    }
  };
  const ranges = JSON.parse((await find('unicode.json')).data);
  const slug = entry.package.split('/').at(-1);
  return Promise.all(entry.weights.flatMap((weight) => entry.subsets.map(async (subset) => {
    const name = `${slug}-${subset}-${weight}-normal.woff2`;
    const { path, data } = await find(`files/${name}`);
    return { file: path, face: { family, weight: entry.singleWeight ? '100 900' : String(weight), unicodeRange: ranges[subset], src: `kit-fonts/${name}`, sha256: sha256(data), ...(entry.sizeAdjust && { sizeAdjust: entry.sizeAdjust }) } };
  })));
}

/** The font files a style draws with. `classic` keeps the fonts of runtime/legacy/slide/fonts.ts. */
async function styleFaces({ id, fonts }) {
  if (id === DEFAULT_STYLE_ID) return [];
  const families = [...new Set([fonts.heading, fonts.body, fonts.mono])].filter((family) => family !== 'system');
  return (await Promise.all(families.map(familyFaces))).flat();
}

/** Hashes of the font files, for the render key. */
export const styleFontHashes = async (tokens) => (await styleFaces(tokens)).map(({ face }) => face.sha256);

/** @font-face rules of a style with the files inside, for a page that loads nothing. */
export async function styleFontCss(tokens) {
  const faces = await Promise.all((await styleFaces(tokens)).map(async ({ file, face }) =>
    `@font-face { font-family: "${face.family}"; font-style: normal; font-weight: ${face.weight}; font-display: block; `
    + `src: url("data:font/woff2;base64,${(await readFile(file)).toString('base64')}") format("woff2"); unicode-range: ${face.unicodeRange};${face.sizeAdjust ? ` size-adjust: ${face.sizeAdjust};` : ''} }`));
  return faces.join('\n');
}

/** Copy the fonts of a style to `<dir>/kit-fonts/`. Resolves to the faces the composition loads before its first frame. */
export async function stageStyleFonts(tokens, dir) {
  const faces = await styleFaces(tokens);
  if (faces.length) await mkdir(join(dir, 'kit-fonts'), { recursive: true });
  await Promise.all(faces.map(({ file, face }) => copyFile(file, join(dir, face.src))));
  return faces.map(({ face }) => face);
}
