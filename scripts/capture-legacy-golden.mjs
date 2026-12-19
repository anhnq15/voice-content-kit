#!/usr/bin/env node
// Render a shared visual fixture with the legacy Voice UI renderer and store the
// golden frames listed in fixtures/visual-golden/<renderer>/<case>/golden.json.
//
//   node scripts/capture-legacy-golden.mjs <slide|tour|frame> <case> --legacy <path> [--work <dir>] [--keep]
//
// The legacy checkout must be at LEGACY_SHA. Its tracked files are exported with
// `git archive HEAD` into a scratch directory, so uncommitted edits in the
// checkout never leak into a golden render and nothing is written to the
// checkout itself. Packages are linked from the checkout's node_modules; the two untracked
// runtime assets the renderers load (avatar.webp, end-video.mp4) are copied and
// their hashes recorded in golden.json.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractFrames } from '../tests/support/visual.mjs';

export const LEGACY_SHA = '87f26b2';
const REPO = fileURLToPath(new URL('..', import.meta.url));
const RENDERERS = new Set(['slide', 'tour', 'frame']);
const UNTRACKED_ASSETS = ['public/avatar.webp', 'public/end-video.mp4'];
const CONTENT_DATE = '2026/12/19';

function run(command, args, { cwd, stdout = 'inherit', input } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, stdio: [input ? 'pipe' : 'ignore', stdout, 'inherit'] });
    let out = '';
    if (stdout === 'pipe') child.stdout.on('data', (chunk) => { out += chunk; });
    if (input) input.pipe(child.stdin);
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolvePromise(out) : reject(new Error(`${command} ${args.join(' ')} exited with ${code}`))));
  });
}

async function git(legacy, args) {
  return (await run('git', ['-C', legacy, ...args], { stdout: 'pipe' })).trim();
}

/** Export the tracked tree of HEAD (only the legacy project folder) into `work`. */
async function exportLegacy(legacy, work) {
  const prefix = (await git(legacy, ['rev-parse', '--show-prefix'])).replace(/\/+$/, '');
  const tree = prefix ? `HEAD:${prefix}` : 'HEAD';
  // Run from the repository top level: inside a subfolder git archive only sees that subfolder.
  const top = await git(legacy, ['rev-parse', '--show-toplevel']);
  const archive = spawn('git', ['-C', top, 'archive', '--format=tar', tree], { stdio: ['ignore', 'pipe', 'inherit'] });
  const archived = new Promise((ok, fail) => archive.on('close', (code) => (code === 0 ? ok() : fail(new Error(`git archive exited with ${code}`)))));
  await run('tar', ['-x', '-C', work], { input: archive.stdout });
  await archived;
  if (!existsSync(join(work, 'package.json'))) throw new Error(`git archive ${tree} exported no package.json`);
  // Link each package rather than node_modules itself, so bundler caches
  // (node_modules/.cache) land in the scratch copy instead of the checkout.
  await mkdir(join(work, 'node_modules'));
  for (const entry of await readdir(join(legacy, 'node_modules'))) {
    if (entry !== '.cache') await symlink(join(legacy, 'node_modules', entry), join(work, 'node_modules', entry));
  }
  const assets = [];
  for (const asset of UNTRACKED_ASSETS) {
    const source = join(legacy, asset);
    if (!existsSync(source)) continue;
    await cp(source, join(work, asset));
    assets.push({ path: asset, sha256: createHash('sha256').update(await readFile(source)).digest('hex') });
  }
  return assets;
}

const writeJson = (file, value) => mkdir(dirname(file), { recursive: true }).then(() => writeFile(file, `${JSON.stringify(value, null, 2)}\n`));
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

/** Word tokens spread evenly over each narration window (the legacy Whisper caption shape). */
function captionTokens(frames, manifest) {
  return manifest.slides.flatMap(({ id, startMs, endMs }) => {
    const words = (frames.find((frame) => frame.id === id)?.narration ?? '').split(/\s+/).filter(Boolean);
    const step = (endMs - startMs) / Math.max(1, words.length);
    return words.map((word, index) => {
      const start = Math.round(startMs + index * step);
      return { text: index === 0 ? word : ` ${word}`, startMs: start, endMs: Math.round(startMs + (index + 1) * step), timestampMs: start, confidence: 1 };
    });
  });
}

async function stage(renderer, name, fixture, work) {
  const dataDir = join(work, 'src', 'data');
  for (const file of ['contents.generated.json', 'contents.tour.generated.json', 'contents.ads.generated.json']) {
    await writeJson(join(dataDir, file), {});
  }
  if (renderer === 'slide') {
    await writeJson(join(dataDir, 'contents.generated.json'), { [name]: await readJson(join(fixture, 'slide.legacy.json')) });
    const out = `out/${name}-vi.mp4`;
    return { command: ['npx', 'remotion', 'render', 'src/index.ts', `SlideVideo-${name}`, out, '--bundle-cache=false'], out };
  }
  if (renderer === 'tour') {
    const config = await readJson(join(fixture, 'tour.legacy.json'));
    await mkdir(dirname(join(work, 'public', config.htmlPage)), { recursive: true });
    await cp(join(fixture, 'tour.page.html'), join(work, 'public', config.htmlPage));
    await writeJson(join(dataDir, 'contents.tour.generated.json'), { [name]: config });
    const out = `out/${name}-vi-tour.mp4`;
    return { command: ['npx', 'remotion', 'render', 'src/index.ts', `HtmlTour-${name}`, out, '--bundle-cache=false'], out };
  }
  const config = await readJson(join(fixture, 'frame.legacy.json'));
  const manifest = await readJson(join(fixture, 'frame.audio.slides.json'));
  const contentPath = `frame/${CONTENT_DATE}/${name}`;
  const dir = join(work, 'public', 'contents', contentPath);
  await mkdir(join(dir, 'frames'), { recursive: true });
  await writeJson(join(dir, 'frame.config.json'), config);
  await writeJson(join(dir, 'audio.frame.slides.json'), manifest);
  await writeJson(join(dir, 'audio.frame.json'), captionTokens(config.frames, manifest));
  for (const frame of config.frames) await cp(join(fixture, 'frame-pages', `${frame.id}.html`), join(dir, 'frames', `${frame.id}.html`));
  const assets = join(work, 'templates', 'frame', config.template, 'assets');
  if (existsSync(assets)) await cp(assets, join(dir, 'frames', 'assets'), { recursive: true });
  // Silent narration track of the manifest length; captions come from audio.frame.json.
  await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono',
    '-t', String(manifest.totalMs / 1000), join(dir, 'audio.frame.wav')]);
  const out = `out/${name}-vi-frame.mp4`;
  return { command: ['node', 'render-frame.mjs', contentPath], out };
}

/** Losslessly squeeze a PNG with the strongest zlib setting ffmpeg offers. */
async function compressPng(file) {
  const tmp = `${file}.tmp.png`;
  await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', file, '-pred', 'mixed', '-compression_level', '100', '-frames:v', '1', tmp]);
  await rename(tmp, file);
}

export async function captureGolden({ renderer, name, legacy, work: workArg, keep = false }) {
  if (!RENDERERS.has(renderer)) throw new Error(`renderer must be one of ${[...RENDERERS].join(', ')}`);
  if (!/^[a-z0-9-]+$/.test(name ?? '')) throw new Error('case must be a fixture name such as mattpocock-skills');
  const legacyRoot = resolve(legacy);
  const head = await git(legacyRoot, ['rev-parse', 'HEAD']);
  if (!head.startsWith(LEGACY_SHA)) throw new Error(`legacy checkout is at ${head}, expected ${LEGACY_SHA}`);
  const fixture = join(REPO, 'fixtures', 'visual', name);
  const goldenDir = join(REPO, 'fixtures', 'visual-golden', renderer, name);
  const golden = await readJson(join(goldenDir, 'golden.json'));
  if (!Array.isArray(golden.frames) || golden.frames.length === 0) throw new Error(`${goldenDir}/golden.json lists no frames`);

  const work = workArg ? resolve(workArg) : await mkdtemp(join(tmpdir(), 'legacy-golden-'));
  await mkdir(work, { recursive: true });
  try {
    const assets = await exportLegacy(legacyRoot, work);
    const { command, out } = await stage(renderer, name, fixture, work);
    console.log(`[capture] ${command.join(' ')} (in git archive of ${head.slice(0, 12)})`);
    await run(command[0], command.slice(1), { cwd: work });
    const frames = golden.frames.map(({ frame }) => frame);
    const staging = join(work, 'golden-frames');
    const files = await extractFrames(join(work, out), frames, staging);
    for (const [index, entry] of golden.frames.entries()) {
      entry.file = `frame-${String(entry.frame).padStart(6, '0')}.png`;
      await compressPng(files[index]);
      await cp(files[index], join(goldenDir, entry.file));
    }
    const result = {
      legacySha: head,
      command: command.join(' '),
      renderer,
      case: name,
      capturedAt: new Date().toISOString(),
      source: `git archive HEAD of the legacy project, node_modules packages linked from the checkout, fixture fixtures/visual/${name}`,
      assets,
      ...(golden.timing && { timing: golden.timing }),
      frames: golden.frames.map(({ frame, file, note, knownDifference }) => ({ frame, file, note, ...(knownDifference && { knownDifference }) })),
    };
    await writeJson(join(goldenDir, 'golden.json'), result);
    return { goldenDir, video: join(work, out), result };
  } finally {
    if (!keep) await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const option = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const [renderer, name] = args.filter((arg, index) => !arg.startsWith('--') && !['--legacy', '--work'].includes(args[index - 1]));
  const legacy = option('--legacy') ?? join(REPO, '..', 'create-video-from-md', 'my-ai-news-video');
  try {
    const { goldenDir, result, video } = await captureGolden({ renderer, name, legacy, work: option('--work'), keep: args.includes('--keep') });
    console.log(`[capture] ${result.frames.length} golden frame(s) → ${goldenDir}`);
    if (args.includes('--keep')) console.log(`[capture] legacy render kept at ${video}`);
  } catch (error) {
    console.error(`[capture] ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
