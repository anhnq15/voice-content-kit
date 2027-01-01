#!/usr/bin/env node
// Take the preview pictures of visual styles: one dark Slide, one paper Slide and one Tour tile with the content of
// fixtures/visual/style-preview.json (docs/02-architecture/05-video-layout.md). They are stored next to the style file.
//
//   node scripts/style-preview.mjs --style ID[,ID]|all --browser PATH [--styles-dir DIR] [--out DIR]
import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../src/services/files.mjs';
import { builtInStyles, loadVisualStyle, PREVIEW_SURFACES, previewFile, STYLE_ID } from '../src/services/visual-styles.mjs';
import { styleProject } from '../tests/support/style-project.mjs';

const exec = promisify(execFile);
const kitRoot = fileURLToPath(new URL('../', import.meta.url));

export const PREVIEW_SIZE = { width: 540, height: 960 };
export const PREVIEW_BYTES = 150_000;
/** Tour overlays have their place only at the full size, so every picture is drawn there and scaled down. */
const FULL = { width: 1080, height: 1920, fps: 10 };
const SECONDS = 6;
/** All entrances have ended and the cut of the Tour has not started. */
const AT_SECONDS = 5;
/** A style with a slow pace needs more time for its entrances. */
const stretch = ({ motion: { pace } }) => Math.max(1, pace);
const spoken = (text, factor) => `[SEC=${SECONDS * factor}] ${text}`;

const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

/**
 * A page as the AI writes it for `classic`, which asks for this background. In every other style the kit removes
 * it. A Tour needs two tiles; the picture shows the first.
 */
function tourPage({ eyebrow, heading, path, lines, note }) {
  const tile = (id, content) => `<section id="${id}" class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-start px-16 pt-16 pb-96 gap-10 rounded-none">${content}</section>`;
  const dots = ['#ff5f57', '#febc2e', '#28c840'].map((color) => `<span class="ds-term__dot" style="background:${color}"></span>`).join('');
  const rows = lines.map(([kind, text]) => `<p class="ds-term__line ds-term__line--${kind}">${kind === 'cmd' ? '<span class="ds-term__ps1">$ </span>' : ''}${escape(text)}</p>`).join('');
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>${escape(heading)}</title><style>body { background: radial-gradient(ellipse at top, #1C1917 0%, #0B0F1A 60%); }</style></head><body><main id="all-scenes">${
    tile('tile-1', `<span class="ds-eyebrow text-4xl">${escape(eyebrow)}</span><h2 id="t1-h" class="ds-title text-8xl max-w-full break-words">${escape(heading)}</h2>`
      + `<div class="ds-term w-full"><div class="ds-term__bar">${dots}<span class="ds-term__path">${escape(path)}</span></div><div class="ds-term__scr flex flex-col gap-1">${rows}</div></div>`
      + `<p class="ds-body text-4xl">${escape(note)}</p>`)
  }${tile('tile-2', `<h2 id="t2-h" class="ds-title text-8xl">${escape(heading)}</h2>`)}</main></body></html>`;
}

const tourPlan = ({ heading }, factor) => ({
  title: heading, tiktokTitle: heading, tiktokHashtags: ['XemTruoc'], tiktokDescription: heading,
  segments: [1, 2].map((tile) => ({ id: `g${tile}`, anchorTag: `s${tile}`, role: tile === 1 ? 'hook' : 'takeaway', narration: spoken(heading, factor) })),
});

const slidePlan = ({ heading, items }, factor) => ({
  schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata: { title: heading, description: heading, hashtags: ['#XemTruoc'] },
  scenes: [{ id: 'preview', narration: spoken(heading, factor), layout: { kind: 'bullets', heading, items } }],
});

async function picture(video, file, seconds) {
  // `-bitexact` leaves out the encoder name, so equal pixels give an equal file.
  await exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-ss', String(seconds), '-i', video, '-frames:v', '1',
    '-vf', `scale=${PREVIEW_SIZE.width}:${PREVIEW_SIZE.height}:flags=lanczos`, '-q:v', '3', '-flags', '+bitexact', '-map_metadata', '-1', file]);
}

/** The three pictures of one style: Map of file name to bytes. */
async function previewPictures(styleId, { stylesDir, browser, content }) {
  const factor = stretch((await loadVisualStyle(styleId, { stylesDir })).tokens);
  const cleanups = [];
  try {
    const page = tourPage(content.tour);
    const project = await styleProject({ after: (work) => cleanups.push(work) }, {
      stylesDir, browser, size: FULL, answer: (prompt) => JSON.stringify(/Page phase/u.test(prompt) ? { html: page } : tourPlan(content.tour, factor)),
    });
    const brandProfile = join(project.root, 'brand');
    await mkdir(brandProfile);
    await writeFile(join(brandProfile, 'brand.json'), JSON.stringify({ schemaVersion: 1, label: '', hashtags: [], logo: null, outro: null, background: null }));
    const options = { videoSettings: { styleId, captions: 'disabled' }, brandProfile };
    const files = new Map();
    for (const surface of PREVIEW_SURFACES) {
      const run = surface === 'tour'
        ? await project.app.run({ source: { kind: 'text', value: content.tour.heading }, language: 'vi', ...await project.pack('html-tour-generated') }, options)
        : await project.app.renderPlan(slidePlan(content.slide, factor), await project.pack(surface === 'paper' ? 'slide-mixed-a' : 'editorial-vertical'), options);
      if (!run.video?.output) throw new Error(`${styleId}: the ${surface} preview has no video (${JSON.stringify(run.error)})`);
      const file = join(project.root, previewFile(surface));
      await picture(run.video.output, file, AT_SECONDS * factor);
      const data = await readFile(file);
      if (data.length > PREVIEW_BYTES) throw new Error(`${styleId}: ${previewFile(surface)} has ${data.length} bytes, more than ${PREVIEW_BYTES}`);
      files.set(previewFile(surface), data);
    }
    return files;
  } finally {
    for (const work of cleanups.reverse()) await work();
  }
}

/** The file of `--browser`. */
export async function browserFile(path) {
  const browser = await realpath(resolve(path));
  if (!(await stat(browser)).isFile()) throw new Error(`--browser is not a file: ${browser}`);
  return browser;
}

/** Take the pictures of a style in `stylesDir` and write them with previews.json into `dir`. Resolves to the files. */
export async function writePreviews(id, { stylesDir, browser, dir }) {
  const { hash } = await loadVisualStyle(id, { stylesDir });
  const content = JSON.parse(await readFile(join(kitRoot, 'fixtures/visual/style-preview.json'), 'utf8'));
  const kitSha = (await exec('git', ['-C', kitRoot, 'rev-parse', 'HEAD'])).stdout.trim();
  const version = (await exec(browser, ['--version'])).stdout.trim();
  const files = await previewPictures(id, { stylesDir, browser, content });
  await mkdir(dir, { recursive: true });
  for (const [name, data] of files) await writeFile(join(dir, name), data);
  await writeFile(join(dir, 'previews.json'), `${JSON.stringify({
    styleHash: hash, kitSha, browser: version, capturedAt: new Date().toISOString(),
    files: Object.fromEntries([...files].map(([name, data]) => [name, sha256(data)])),
  }, null, 2)}\n`);
  return files;
}

async function main(argv) {
  const { values } = parseArgs({ args: argv, options: {
    style: { type: 'string' }, browser: { type: 'string' }, 'styles-dir': { type: 'string' }, out: { type: 'string' },
  } });
  if (!values.style || !values.browser) throw new Error('usage: style-preview.mjs --style ID[,ID]|all --browser PATH [--styles-dir DIR] [--out DIR]');
  const stylesDir = resolve(values['styles-dir'] ?? builtInStyles);
  const browser = await browserFile(values.browser);
  const ids = values.style === 'all'
    ? (await readdir(stylesDir, { withFileTypes: true })).filter((entry) => entry.isDirectory() && STYLE_ID.test(entry.name)).map(({ name }) => name)
    : values.style.split(',');
  for (const id of ids) await loadVisualStyle(id, { stylesDir });
  for (const id of ids) {
    const files = await writePreviews(id, { stylesDir, browser, dir: join(values.out ? resolve(values.out) : stylesDir, id) });
    console.log(`${id}: ${[...files].map(([name, data]) => `${name} ${data.length} bytes`).join(', ')}`);
  }
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
