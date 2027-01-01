// Visual styles of a run: list, load, pin in the run and read back (docs/02-architecture/05-video-layout.md).
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contrastProblems, DEFAULT_STYLE_ID, expandVisualStyle, opaque } from '../../runtime/visual-style.mjs';
import { validate } from '../contracts/index.mjs';
import { CliError } from './cli-v1.mjs';
import { atomicWrite, readBounded, sha256 } from './files.mjs';
import { stylePromptMarkers } from './media/tour-style-prompt.mjs';
import { fontProblems } from './style-fonts.mjs';

export const builtInStyles = fileURLToPath(new URL('../../runtime/styles/', import.meta.url));
export const STYLE_ID = /^(?!auto$)[a-z][a-z0-9-]{1,39}$/u;
const MAX_BYTES = 64_000;

/**
 * How a template uses a style: 'slide', 'paper', 'tour', or null when it draws its own look and ignores the setting.
 * A generated Tour uses one when its page prompt leaves the background and the palette to the style.
 */
export function templateStyleSurface({ renderer, slideStyle, tourTheme }, pagePrompt) {
  if (tourTheme && pagePrompt) {
    const markers = stylePromptMarkers(pagePrompt);
    if (markers.has('pageBackground') && markers.has('palette')) return 'tour';
  }
  if (renderer?.composition !== 'editorial-slides') return null;
  return slideStyle === 'mixed-a' ? 'paper' : 'slide';
}

/**
 * Everything that keeps a style file from being used: { path, reason, actual?, expected? }[], [] when usable.
 * `directory` is the name of the folder the file is in, `catalog` the fonts to allow (default: FONT_CATALOG).
 * `classic` is exempt from contrast.
 */
export function styleProblems(file, { directory, catalog } = {}) {
  try {
    validate('visual-style/v1', file);
  } catch (error) {
    if (!error.issues) throw error;
    return error.issues.map(({ instancePath, params, message }) => ({
      path: [...instancePath.split('/').slice(1), ...[params.missingProperty ?? params.additionalProperty ?? []].flat()].join('.'),
      reason: 'schema', expected: message,
    }));
  }
  return [
    ...(directory !== undefined && directory !== file.id ? [{ path: 'id', reason: 'schema', actual: file.id, expected: directory }] : []),
    ...fontProblems(file, catalog),
    ...(file.id === DEFAULT_STYLE_ID ? [] : contrastProblems(file)),
  ];
}

/** IDs of the styles in a folder, `classic` first. */
async function styleIds(stylesDir) {
  const entries = await readdir(stylesDir, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory() && STYLE_ID.test(entry.name)).map(({ name }) => name)
    .sort((a, b) => Number(b === DEFAULT_STYLE_ID) - Number(a === DEFAULT_STYLE_ID) || (a < b ? -1 : 1));
}

/** Read one style: { id, hash, bytes, tokens }. `hash` is the SHA-256 of the file. */
export async function loadVisualStyle(styleId, { stylesDir = builtInStyles } = {}) {
  const available = await styleIds(stylesDir);
  if (!available.includes(styleId)) {
    throw new CliError('visual_style_not_found', `Visual style ${styleId} does not exist`, {
      exitCode: 2, retryable: false, details: { styleId, available },
    });
  }
  // A copy: readBounded gives a view of a buffer as large as the limit.
  const bytes = Buffer.from(await readBounded(join(stylesDir, styleId, 'visual-style.json'), MAX_BYTES));
  const file = JSON.parse(bytes.toString('utf8'));
  const problems = styleProblems(file, { directory: styleId });
  if (problems.length) {
    throw new Error(`Visual style ${styleId} cannot be used: ${problems.map(({ path, reason }) => `${path} (${reason})`).join(', ')}`);
  }
  return { id: styleId, hash: sha256(bytes), bytes, tokens: expandVisualStyle(file) };
}

const loadAll = async (stylesDir) => Promise.all((await styleIds(stylesDir)).map((styleId) => loadVisualStyle(styleId, { stylesDir })));

/** Every style with the kinds it suits, for a suggestion. */
export const styleCatalog = async ({ stylesDir = builtInStyles } = {}) =>
  (await loadAll(stylesDir)).map(({ id, tokens: { bestFor } }) => ({ id, bestFor }));

export const PREVIEW_SURFACES = ['slide', 'paper', 'tour'];
export const previewFile = (surface) => `preview-${surface}.jpg`;

/** Absolute path of each preview picture, or null when it is missing, unreadable or not the one in previews.json. */
async function stylePreviews(directory) {
  const { files = {} } = await readFile(join(directory, 'previews.json'), 'utf8').then(JSON.parse).catch(() => null) ?? {};
  return Object.fromEntries(await Promise.all(PREVIEW_SURFACES.map(async (surface) => {
    const file = join(directory, previewFile(surface));
    const data = await readFile(file).catch(() => null);
    return [surface, data && sha256(data) === files[previewFile(surface)] ? file : null];
  })));
}

/** The answer of `styles list`. `surface` is opaque, so a caller can draw it as a swatch. */
export async function listVisualStyles({ stylesDir = builtInStyles } = {}) {
  return Promise.all((await loadAll(stylesDir)).map(async ({ hash, tokens }) => {
    const { id, title, description, mode, bestFor, fonts, colors } = tokens;
    const { background, surface, text, muted, accent, accent2 } = colors;
    return {
      id, title, description, mode, bestFor, fonts: { heading: fonts.heading, body: fonts.body },
      colors: { background, surface: opaque(surface, background), text, muted, accent, accent2 },
      hash, previews: await stylePreviews(join(resolve(stylesDir), id)),
    };
  }));
}

/** Tours of the kit that ignored styles before their page prompts had markers. */
const STYLED_TOURS = new Set(['html-tour-generated', 'repo-tour']);

/** The page of a generated Tour was written and cleaned for one style, so a render cannot change it. */
function assertTourStyle({ styleId, styleIgnored }, { id, surface }, requested) {
  const pinned = styleId ?? DEFAULT_STYLE_ID;
  // A page prompt without markers ignores styles. Only a kit Tour that already ignored one refuses another.
  if (surface === null && !(styleIgnored && styleIgnored !== requested && STYLED_TOURS.has(id))) return;
  if (requested === pinned) return;
  throw new CliError('visual_style_conflict', `The page of this Tour was written for the visual style ${pinned}. Start a new run to use ${requested}`, {
    exitCode: 3, retryable: false, details: { pinned, requested },
  });
}

/**
 * The style a command asks for, or undefined without the setting. An unknown ID is refused, also for a
 * template that ignores styles. `pinned` is `run.generation` of an existing run: its own ID keeps the
 * pinned copy, which a later kit may have edited or removed.
 */
export async function requestedStyle({ manifest, pagePrompt }, styleId, { stylesDir, pinned } = {}) {
  if (styleId === undefined || (pinned?.styleHash && pinned.styleId === styleId)) return undefined;
  const style = await loadVisualStyle(styleId, { stylesDir });
  const surface = templateStyleSurface(manifest, pagePrompt);
  if (pinned?.tourPage) assertTourStyle(pinned, { id: manifest.id, surface }, styleId);
  return { ...style, applied: surface !== null };
}

const pinnedName = (hash) => `style-${hash}.json`;

/** Write the file of a style to references/ of a run. */
export async function pinVisualStyle(runDir, { hash, bytes }) {
  const directory = join(runDir, 'references');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await atomicWrite(join(directory, pinnedName(hash)), bytes);
}

/**
 * `run.generation` with a requested style in place of the one before, pinned in the run. `classic` is only
 * named: such a run equals one without the setting. A template that ignores the style gets `styleIgnored`,
 * so reports count only styles that were drawn.
 */
export async function applyStyle(runDir, generation, style) {
  if (!style) return generation;
  const { styleId: _id, styleHash: _hash, styleIgnored: _ignored, ...rest } = generation;
  if (!style.applied) return { ...rest, styleIgnored: style.id };
  if (style.id === DEFAULT_STYLE_ID) return { ...rest, styleId: style.id };
  await pinVisualStyle(runDir, style);
  return { ...rest, styleId: style.id, styleHash: style.hash };
}

/**
 * The pinned style of a run, { id, hash, bytes, tokens }, or null when it draws `classic`. A changed file
 * stops the run. Cleanup deletes references/, so a cleaned run takes the installed file with the same hash.
 */
export async function readPinnedStyle(runDir, { styleId, styleHash }, { stylesDir } = {}) {
  if (!styleHash) return null;
  if (!/^[a-f0-9]{64}$/u.test(styleHash)) throw new Error('Invalid visual style record');
  let bytes;
  try {
    bytes = Buffer.from(await readBounded(join(runDir, 'references', pinnedName(styleHash)), MAX_BYTES));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const installed = await loadVisualStyle(styleId, { stylesDir }).catch(() => null);
    if (installed?.hash !== styleHash) {
      throw Object.assign(new Error(`Visual style snapshot is missing: ${styleId}`), { code: 'visual_style_missing' });
    }
    return installed;
  }
  if (sha256(bytes) !== styleHash) throw new Error(`Visual style snapshot integrity mismatch: ${styleId}`);
  return { id: styleId, hash: styleHash, bytes, tokens: expandVisualStyle(JSON.parse(bytes.toString('utf8'))) };
}

/** The style of a parent run for a draft made from it: what `requestedStyle` would give. */
export async function inheritedStyle(runDir, generation, options) {
  const { styleId, styleIgnored } = generation;
  if (styleIgnored) return { id: styleIgnored, applied: false };
  if (!styleId) return undefined;
  return { ...await readPinnedStyle(runDir, generation, options) ?? { id: styleId }, applied: true };
}

/** `styleId`, `styleApplied` and `styleReason` of a command result; nothing when no style was sent. */
export function styleReport({ styleId, styleIgnored } = {}) {
  if (styleIgnored) return { styleId: styleIgnored, styleApplied: false, styleReason: 'template_unsupported' };
  return styleId ? { styleId, styleApplied: true } : {};
}
