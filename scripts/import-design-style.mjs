#!/usr/bin/env node
// Developer tool: make visual styles from a library of design descriptions. Not a contentkit command, not in the
// package, and without network or AI. docs/07-implementation/05-tasks/25-V39.md has the rules.
//
//   node scripts/import-design-style.mjs scan  --source DIR --out DIR
//   node scripts/import-design-style.mjs sheet --styles DIR [--pick ID,ID] --out DIR --browser PATH
//   node scripts/import-design-style.mjs adopt --draft DIR --id ID --title TEXT --description TEXT
//       --best-for KIND[,KIND] --provenance FILE --browser PATH
//
// 1. `scan` reads each *.md directly in --source and writes <out>/drafts/<draftId>/visual-style.json for the files
//    whose colors and fonts pass every check, and <out>/report.json with the reason for the others.
// 2. `sheet` renders drafts next to `classic` and the pack styles and writes <out>/index.html, where the owner ticks
//    the styles to take. To show a title, copy the chosen drafts to a folder and edit `id` and `title` there.
// 3. `adopt` turns a draft of `scan` into runtime/styles/<id>/ with its previews, and notes its source in the
//    provenance file. It refuses names of the source (`brand_name`). An adopted ID is permanent. If `adopt` was
//    interrupted before the note, run it again with the same draft and texts.
//
// --out and --provenance name sources, so they must be outside every Git work tree (exit code 2).
// A draft with a font that the kit lacks needs its package and an entry in src/services/style-fonts.mjs first.
import { execFile } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { opaque } from '../runtime/visual-style.mjs';
import { atomicWrite, json, readBounded, sha256 } from '../src/services/files.mjs';
import { builtInStyles, loadVisualStyle, PREVIEW_SURFACES, previewFile, STYLE_ID, styleProblems } from '../src/services/visual-styles.mjs';
import { brandHit, formatStyle, LIBRARY_FONTS, scanDesigns } from './lib/design-style.mjs';
import { browserFile, writePreviews } from './style-preview.mjs';

const exec = promisify(execFile);
const kitRoot = fileURLToPath(new URL('../', import.meta.url));
const MAX_BYTES = 1_000_000;
/** Styles the sheet shows first, for comparison. */
const PACK_STYLES = ['classic', 'swiss', 'poster', 'electric', 'organic'];

export class ImportError extends Error {
  constructor(message, { code, exitCode = 1 } = {}) {
    super(code ? `${code}: ${message}` : message);
    this.code = code;
    this.exitCode = exitCode;
  }
}

const exists = (path) => lstat(path).then(() => true, (error) => { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return false; throw error; });
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

/** The absolute path, when no folder above it is a Git work tree. Links in the part that exists are followed. */
async function outsideGit(path, flag) {
  let existing = resolve(path);
  while (!await exists(existing)) existing = dirname(existing);
  for (let dir = await realpath(existing); ; dir = dirname(dir)) {
    if (await exists(join(dir, '.git'))) throw new ImportError(`${flag} must be outside a Git work tree: ${resolve(path)}`, { exitCode: 2 });
    if (dir === dirname(dir)) return resolve(path);
  }
}

/** Write a folder that appears complete or not at all. */
async function newFolder(out, fill) {
  if (await exists(out)) throw new ImportError(`--out exists: ${out}`);
  await mkdir(dirname(out), { recursive: true });
  const temporary = await mkdtemp(join(dirname(out), `.${basename(out)}-`));
  try {
    const result = await fill(temporary);
    await rename(temporary, out);
    return result;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

// ----------------------------------------------------------------- scan ----

/** The fonts with the character sets that the installed packages list. */
async function checkedCatalog(catalog) {
  return Object.fromEntries(await Promise.all(Object.entries(catalog).map(async ([family, entry]) => {
    const metadata = await readJson(join(kitRoot, 'node_modules', entry.package, 'metadata.json')).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
    return [family, { ...entry, subsets: metadata?.subsets ?? entry.subsets }];
  })));
}

/** `scan`: resolves to the report. */
export async function scan({ source, out }, { catalog = LIBRARY_FONTS } = {}) {
  const target = await outsideGit(out, '--out');
  const names = (await readdir(source, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith('.md')).map(({ name }) => name);
  const files = [];
  for (const name of names) {
    if ((await lstat(join(source, name))).size > MAX_BYTES) {
      files.push({ name });
      continue;
    }
    const data = await readBounded(join(source, name), MAX_BYTES);
    files.push({ name, sha256: sha256(data), text: data.toString('utf8') });
  }
  const { drafts, report } = scanDesigns(files, { catalog: await checkedCatalog(catalog) });
  return newFolder(target, async (dir) => {
    for (const [id, style] of drafts) {
      await mkdir(join(dir, 'drafts', id), { recursive: true });
      await writeFile(join(dir, 'drafts', id, 'visual-style.json'), formatStyle(style));
    }
    await writeFile(join(dir, 'report.json'), json(report));
    return report;
  });
}

// ---------------------------------------------------------------- sheet ----

const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const PICTURES = { slide: 'Slide', paper: 'Slide giấy', tour: 'Tour' };

function card({ id, title, mode, fonts, colors }, number) {
  const swatches = [colors.background, opaque(colors.surface, colors.background), colors.text, colors.accent, colors.accent2]
    .map((color) => `<i style="background:${escape(color)}" title="${escape(color)}"></i>`).join('');
  const name = `${number ? `${number}. ` : ''}${escape(title)}`;
  return `<article class="card" data-style="${escape(id)}">
<h2>${number ? `<label><input type="checkbox" value="${number}" data-mode="${mode}"> ${name}</label>` : name}</h2>
<p>${mode === 'dark' ? 'Nền tối' : 'Nền sáng'} · ${escape([...new Set([fonts.heading, fonts.body])].join(', '))}</p>
<p class="swatches">${swatches}</p>
<div class="pictures">${PREVIEW_SURFACES.map((surface) => `<figure><img src="${escape(id)}/${previewFile(surface)}" alt="" width="270" height="480"><figcaption>${PICTURES[surface]}</figcaption></figure>`).join('')}</div>
</article>`;
}

const sheetPage = (references, drafts) => `<!DOCTYPE html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Chọn phong cách video</title>
<style>
body { margin: 0; padding: 24px 24px 120px; font: 16px/1.5 system-ui, sans-serif; background: #f4f4f5; color: #18181b; }
h1 { margin: 0 0 8px; } main { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 620px), 1fr)); gap: 24px; }
.card { background: #fff; border-radius: 12px; padding: 16px; } .card h2 { margin: 0; font-size: 20px; } .card p { margin: 6px 0; }
.card:has(:checked) { outline: 4px solid #2563eb; } input { width: 20px; height: 20px; vertical-align: -3px; }
.swatches i { display: inline-block; width: 40px; height: 24px; margin-right: 6px; border: 1px solid #a1a1aa; }
.pictures { display: flex; gap: 8px; } figure { margin: 0; flex: 1; min-width: 0; } figcaption { text-align: center; font-size: 14px; } img { width: 100%; height: auto; display: block; }
footer { position: fixed; inset: auto 0 0; background: #18181b; color: #fff; padding: 14px 24px; display: flex; flex-wrap: wrap; gap: 6px 16px; align-items: center; }
button { font: inherit; padding: 6px 14px; } #hint { color: #fcd34d; }
</style></head><body>
<h1>Chọn phong cách video</h1>
<p>Tích ba phong cách nền tối và ba phong cách nền sáng, rồi gửi lại dòng “Chọn” ở cuối trang.</p>
<h2>Phong cách đang có, để so sánh</h2>
<main>${references.map((style) => card(style)).join('\n')}</main>
<h2>Phong cách đề xuất</h2>
<main>${drafts.map((style, index) => card(style, index + 1)).join('\n')}</main>
<footer><output id="choice">Chọn: </output><button type="button" id="copy">Sao chép</button><span id="hint"></span></footer>
<script>
const boxes = [...document.querySelectorAll('input[type=checkbox]')];
const choice = document.getElementById('choice');
function update() {
  const ticked = boxes.filter((box) => box.checked);
  const dark = ticked.filter((box) => box.dataset.mode === 'dark').length;
  choice.textContent = 'Chọn: ' + ticked.map((box) => box.value).join(', ');
  document.getElementById('hint').textContent = !ticked.length || (dark === 3 && ticked.length === 6) ? ''
    : 'Đang có ' + dark + ' nền tối và ' + (ticked.length - dark) + ' nền sáng. Nên chọn 3 và 3.';
}
document.addEventListener('change', update);
document.getElementById('copy').addEventListener('click', () => {
  const range = document.createRange();
  range.selectNodeContents(choice);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  document.execCommand('copy');
});
update();
</script></body></html>
`;

/** `sheet`: one page with the pictures of `classic`, the pack styles and the drafts. */
export async function sheet({ styles, pick, out, browser }) {
  const target = await outsideGit(out, '--out');
  const executable = await browserFile(browser);
  const ids = pick ?? (await readdir(styles, { withFileTypes: true })).filter((entry) => entry.isDirectory() && STYLE_ID.test(entry.name)).map(({ name }) => name).sort();
  const clash = ids.find((id) => PACK_STYLES.includes(id));
  if (clash) throw new ImportError(`A draft has the ID of a pack style: ${clash}`);
  const drafts = [];
  for (const id of ids) drafts.push((await loadVisualStyle(id, { stylesDir: resolve(styles) })).tokens);
  const references = [];
  for (const id of PACK_STYLES) references.push((await loadVisualStyle(id)).tokens);
  await newFolder(target, async (dir) => {
    for (const id of PACK_STYLES) {
      for (const surface of PREVIEW_SURFACES) {
        await mkdir(join(dir, id), { recursive: true });
        await cp(join(builtInStyles, id, previewFile(surface)), join(dir, id, previewFile(surface)));
      }
    }
    for (const id of ids) {
      await writePreviews(id, { stylesDir: resolve(styles), browser: executable, dir: join(dir, id) });
      await rm(join(dir, id, 'previews.json'));
    }
    await writeFile(join(dir, 'index.html'), sheetPage(references, drafts));
  });
  return join(target, 'index.html');
}

// ---------------------------------------------------------------- adopt ----

/** `adopt`: resolves to the folder of the new style. `stylesDir` is the folder of built-in styles. */
export async function adopt({ draft, id, title, description, bestFor, provenance, browser }, { stylesDir = builtInStyles } = {}) {
  const record = await outsideGit(provenance, '--provenance');
  const executable = await browserFile(browser);
  const draftDir = resolve(draft);
  const source = (await readJson(join(draftDir, '../../report.json'))).accepted.find(({ draftId }) => draftId === basename(draftDir));
  if (!source) throw new ImportError(`report.json of the scan has no draft ${basename(draftDir)}`);
  const hit = brandHit([id, title, description], source);
  if (hit) throw new ImportError(hit, { code: 'brand_name' });

  const style = { ...await readJson(join(draftDir, 'visual-style.json')), id, title, description, bestFor };
  const problems = styleProblems(style, { directory: id });
  if (problems.length) throw new ImportError(`The draft cannot be used: ${problems.map(({ path, reason }) => `${path} (${reason})`).join(', ')}`);

  const text = formatStyle(style);
  const target = join(stylesDir, id);
  const log = () => readJson(record).catch((error) => { if (error.code === 'ENOENT') return { schemaVersion: 1, styles: [] }; throw error; });
  const entry = {
    styleId: id, sourceFile: source.file, sourceSha256: source.sha256, adoptedAt: new Date().toISOString(),
    kitSha: (await exec('git', ['-C', kitRoot, 'rev-parse', 'HEAD'])).stdout.trim(),
  };
  const note = async () => {
    await mkdir(dirname(record), { recursive: true });
    // Read again: another `adopt` may have added its entry while the previews were drawn.
    const current = await log();
    await atomicWrite(record, json({ ...current, styles: [...current.styles, entry] }));
  };
  const noted = (await log()).styles.some(({ styleId }) => styleId === id);
  if (await exists(target)) {
    // The last run may have stopped before its note.
    const same = await readFile(join(target, 'visual-style.json'), 'utf8').catch(() => null) === text;
    if (!same || noted) throw new ImportError(`The style ${id} exists`);
    await note();
    return target;
  }
  if (noted) throw new ImportError(`The provenance file already has ${id}`);

  const work = await mkdtemp(join(tmpdir(), 'contentkit-adopt-'));
  const incoming = await mkdtemp(join(stylesDir, '.adopt-'));
  try {
    await mkdir(join(work, id));
    await writeFile(join(work, id, 'visual-style.json'), text);
    await writePreviews(id, { stylesDir: work, browser: executable, dir: join(work, id) });
    await cp(join(work, id), join(incoming, id), { recursive: true });
    await rename(join(incoming, id), target);
    await note().catch(async (error) => {
      await rm(target, { recursive: true, force: true });
      throw error;
    });
    return target;
  } finally {
    await Promise.all([work, incoming].map((dir) => rm(dir, { recursive: true, force: true })));
  }
}

// ------------------------------------------------------------------ run ----

const COMMANDS = {
  scan: { required: ['source', 'out'], run: async ({ source, out }) => {
    const { counts, rejected } = await scan({ source: resolve(source), out });
    const skipped = rejected.filter(({ reason }) => reason === 'too_large').map(({ file }) => file);
    return `${counts.files} files, ${counts.accepted} drafts, ${counts.rejected} rejected${skipped.length ? `, of which ${skipped.length} over ${MAX_BYTES} bytes (${skipped.join(', ')})` : ''}: ${join(resolve(out), 'report.json')}`;
  } },
  sheet: { required: ['styles', 'out', 'browser'], optional: ['pick'], run: ({ pick, ...rest }) => sheet({ ...rest, pick: pick?.split(',') }) },
  adopt: { required: ['draft', 'id', 'title', 'description', 'best-for', 'provenance', 'browser'],
    run: ({ 'best-for': bestFor, ...rest }) => adopt({ ...rest, bestFor: bestFor.split(',') }) },
};

async function main([name, ...argv]) {
  const command = Object.hasOwn(COMMANDS, name ?? '') ? COMMANDS[name] : null;
  if (!command) throw new ImportError('usage: import-design-style.mjs scan|sheet|adopt, see the comment at the top of the file', { exitCode: 2 });
  const { required, optional = [], run } = command;
  const { values } = parseArgs({ args: argv, options: Object.fromEntries([...required, ...optional].map((flag) => [flag, { type: 'string' }])) });
  const missing = required.filter((flag) => !values[flag]);
  if (missing.length) throw new ImportError(`${name} needs ${missing.map((flag) => `--${flag}`).join(', ')}`, { exitCode: 2 });
  console.log(await run(values));
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.exitCode ?? 1;
  }
}
