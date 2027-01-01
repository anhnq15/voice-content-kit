#!/usr/bin/env node
// Compare short clips before and after a change of the renderer: the old tree is rendered twice as a control,
// the working tree once, and every frame is compared by SSIM and by color (docs/02-architecture/05-video-layout.md).
//
//   node scripts/compare-renders.mjs --before REF --browser PATH [--clip NAME[,NAME]] [--out DIR] | --list
//
// Exit 0: same picture. 1: a frame differs. 2: nothing was compared. 3: the two control renders differ.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { diffImage } from '../tests/support/visual.mjs';

const exec = promisify(execFile);
const kitRoot = fileURLToPath(new URL('../', import.meta.url));
const fixture = join(kitRoot, 'fixtures/visual/mattpocock-skills');
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

export const LIMITS = { ssim: 0.99, color: 4 };
/** Size both frames are reduced to for the color check. */
const SMALL = { width: 135, height: 240 };

export class CompareError extends Error {
  constructor(message, exitCode) {
    super(message);
    this.exitCode = exitCode;
  }
}

// ---------------------------------------------------------------- clips ----

export const loadClips = () => readJson(join(kitRoot, 'fixtures/visual/style-clips.json'));

/** The slide plan of a clip. */
export function slideClipPlan({ metadata }, { scenes, hero, browserIntro, flow }) {
  return { schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata,
    ...(hero && { hero }), ...(browserIntro && { browserIntro }), ...(flow && { flow }), scenes };
}

const resized = ({ width, height, fps }) => (yaml) => yaml
  .replace(/\bwidth: \d+/u, `width: ${width}`).replace(/\bheight: \d+/u, `height: ${height}`).replace(/\bfps: \d+/u, `fps: ${fps}`);

/** Render one clip with the CLI and the test support of `tree`. Resolves to the video file, removed by `t.after`. */
export async function renderClip(tree, clips, name, t) {
  const clip = clips.clips[name];
  const manifest = resized(clips.sizes[clip.kind]);
  const support = (file) => import(pathToFileURL(join(tree, 'tests/support', file)).href);
  let result;
  if (clip.kind === 'tour') {
    const { renderGeneratedTour } = await support('tour-render.mjs');
    const config = await readJson(join(fixture, 'tour.legacy.json'));
    const page = (await readFile(join(fixture, 'tour.page.html'), 'utf8'))
      .replace(/\s*<script src="[^"]*tailwind-browser\.js"><\/script>/u, '').replace(/\s*<link rel="stylesheet" href="[^"]*ds\.css">/u, '');
    let tile = 0;
    const meta = config.tiktokMetadata;
    result = await renderGeneratedTour(t, {
      html: page.replace(/\s*<article class="scene[\s\S]*?<\/article>/gu, (article) => (++tile <= clip.tiles ? article : '')),
      plan: {
        title: config.title, tiktokTitle: meta.title, tiktokHashtags: meta.hashtags, tiktokDescription: meta.description,
        browserIntro: config.browserIntro, repoLabels: config.repoLabels,
        segments: config.segments.slice(0, clip.tiles).map(({ id, scene, role, motion, narration, caption, estSeconds }, index) => ({
          id, scene, role, motion, narration, caption, estSeconds, anchorTag: `s${index + 1}`, zoom: 'fit',
        })),
      },
      sceneSeconds: {}, theme: clip.theme, template: clip.template, snapshot: await readJson(join(fixture, 'source.json')), manifest, args: clip.args,
    });
  } else {
    const { renderSlidePlan } = await support('slide-render.mjs');
    let plan;
    if (clip.kind === 'frame') {
      const config = await readJson(join(fixture, 'frame.legacy.json'));
      const frames = config.frames.slice(0, clip.frames);
      const pages = await Promise.all(frames.map(async ({ id }) => [id, await readFile(join(fixture, 'frame-pages', `${id}.html`), 'utf8')]));
      plan = { ...config, frames, browserIntro: clip.browserIntro, pages: Object.fromEntries(pages) };
    } else plan = slideClipPlan(clips, clip);
    result = await renderSlidePlan(t, { plan, sceneSeconds: {}, template: clip.template, manifest, args: clip.args });
  }
  if (result.code !== 0) throw new Error(`${name} could not be rendered in ${tree}: ${JSON.stringify(result.output.error)}\n${result.stderr.slice(-2000)}`);
  return result.video;
}

// ------------------------------------------------------------ comparison ----

const ffmpeg = (args, options) => exec(process.env.FFMPEG_BIN || 'ffmpeg', ['-nostdin', '-hide_banner', ...args], { maxBuffer: 1024 * 1024 * 1024, ...options });

async function ssimPerFrame(a, b, dir) {
  await ffmpeg(['-v', 'error', '-i', a, '-i', b, '-lavfi', 'ssim=stats_file=ssim.log', '-f', 'null', '-'], { cwd: dir });
  return [...(await readFile(join(dir, 'ssim.log'), 'utf8')).matchAll(/All:([0-9.]+)/gu)].map(([, score]) => Number(score));
}

async function smallFrames(video) {
  const { stdout } = await ffmpeg(['-v', 'error', '-i', video, '-vf', `scale=${SMALL.width}:${SMALL.height}:flags=area,format=yuv444p`,
    '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], { encoding: 'buffer' });
  const size = SMALL.width * SMALL.height * 3;
  return Array.from({ length: stdout.length / size }, (_, index) => stdout.subarray(index * size, (index + 1) * size));
}

/** { frames: [{ frame, ssim, color }], worst } of two videos. `worst` breaks a limit, or is the lowest SSIM. */
export async function compareVideos(a, b, limits = LIMITS) {
  const dir = await mkdtemp(join(tmpdir(), 'contentkit-compare-stats-'));
  try {
    const [scores, before, after] = await Promise.all([ssimPerFrame(a, b, dir), smallFrames(a), smallFrames(b)]);
    if (before.length !== after.length || scores.length !== before.length) {
      throw new CompareError(`The videos have ${before.length} and ${after.length} frames`, 1);
    }
    const frames = scores.map((ssim, frame) => {
      let color = 0;
      for (let index = 0; index < before[frame].length; index++) color = Math.max(color, Math.abs(before[frame][index] - after[frame][index]));
      return { frame, ssim, color };
    });
    // How far a frame is past a limit: 1 is exactly at it.
    const excess = ({ ssim, color }) => Math.max((1 - ssim) / (1 - limits.ssim), color / limits.color);
    const worst = frames.reduce((most, entry) => (excess(entry) > excess(most) ? entry : most));
    return { frames, worst, same: frames.every(({ ssim, color }) => ssim >= limits.ssim && color <= limits.color) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function saveFrames(before, after, frame, dir, name) {
  await mkdir(dir, { recursive: true });
  const file = (kind) => join(dir, `${name}-${String(frame).padStart(4, '0')}-${kind}.png`);
  for (const [video, kind] of [[before, 'before'], [after, 'after']]) {
    await ffmpeg(['-v', 'error', '-y', '-i', video, '-vf', `select='eq(n\\,${frame})'`, '-fps_mode', 'passthrough', '-frames:v', '1', file(kind)]);
  }
  await diffImage(file('before'), file('after'), file('diff'));
  return ['before', 'after', 'diff'].map(file);
}

// ------------------------------------------------------------------ run ----

/**
 * The kit takes the first `chromium` on PATH. A symlink to a browser does not start on macOS, so this is a script.
 * With partial raster Chromium reuses parts of older tiles, and two renders of the same code differ by up to 8 in
 * color. Without it they are equal to the bit.
 */
async function useBrowser(browser, dir) {
  const file = await realpath(resolve(browser)).catch(() => null);
  if (!file || !(await stat(file)).isFile() || !/headless[-_]shell/u.test(basename(file))) {
    throw new CompareError('--browser must be the path of a chrome-headless-shell', 2);
  }
  await mkdir(dir);
  await writeFile(join(dir, 'chromium'), `#!/bin/sh\nexec '${file.replaceAll("'", "'\\''")}' --disable-partial-raster "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
}

async function compareClip(tree, clips, name, outDir) {
  const cleanups = [];
  const t = { after: (work) => cleanups.push(work) };
  try {
    const before = await renderClip(tree, clips, name, t);
    const control = await renderClip(tree, clips, name, t);
    const noise = await compareVideos(before, control);
    const text = ({ worst }) => `lowest at frame ${worst.frame}: SSIM ${worst.ssim.toFixed(4)}, color ${worst.color}`;
    if (!noise.same) {
      console.log(`${name}: no result, two renders of the old version differ (${text(noise)})`);
      return 3;
    }
    const after = await renderClip(kitRoot, clips, name, t);
    const result = await compareVideos(before, after);
    console.log(`${name}: ${result.same ? 'same' : 'DIFFERENT'}, ${result.frames.length} frames, ${text(result)}; control SSIM ${noise.worst.ssim.toFixed(4)}, color ${noise.worst.color}`);
    if (result.same) return 0;
    for (const file of await saveFrames(before, after, result.worst.frame, outDir, name)) console.log(`  ${file}`);
    return 1;
  } finally {
    for (const work of cleanups.reverse()) await work();
  }
}

async function main(argv) {
  const { values } = parseArgs({ args: argv, options: {
    before: { type: 'string' }, browser: { type: 'string' }, clip: { type: 'string' }, out: { type: 'string' }, list: { type: 'boolean' },
  } });
  const clips = await loadClips();
  if (values.list) {
    console.log(Object.keys(clips.clips).join('\n'));
    return 0;
  }
  if (!values.before || !values.browser) throw new CompareError('usage: compare-renders.mjs --before REF --browser PATH [--clip NAME[,NAME]] [--out DIR] | --list', 2);
  const names = values.clip?.split(',') ?? Object.keys(clips.clips);
  const unknown = names.filter((name) => !Object.hasOwn(clips.clips, name));
  if (unknown.length) throw new CompareError(`Unknown clip: ${unknown.join(', ')}`, 2);

  const git = (...args) => exec('git', ['-C', kitRoot, ...args], { maxBuffer: 16 * 1024 * 1024 });
  const ref = (await git('rev-parse', '--verify', `${values.before}^{commit}`).catch(() => { throw new CompareError(`Unknown commit: ${values.before}`, 2); })).stdout.trim();
  if ((await git('show', `${ref}:package-lock.json`)).stdout !== await readFile(join(kitRoot, 'package-lock.json'), 'utf8')) {
    throw new CompareError('package-lock.json differs between the two versions, so they cannot share node_modules', 2);
  }
  const work = await realpath(await mkdtemp(join(tmpdir(), 'contentkit-compare-')));
  const tree = join(work, 'tree');
  // The renderers keep their files in the temporary directory of the process; this one is removed with `work`.
  process.env.TMPDIR = join(work, 'tmp');
  let removal;
  const remove = () => (removal ??= (async () => {
    const removed = await git('worktree', 'remove', '--force', tree).then(() => true, () => false);
    await rm(work, { recursive: true, force: true });
    if (!removed) await git('worktree', 'prune');
  })());
  const interrupted = () => remove().finally(() => process.exit(130));
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    await mkdir(process.env.TMPDIR);
    await useBrowser(values.browser, join(work, 'bin'));
    await git('worktree', 'add', '--detach', tree, ref);
    await symlink(await realpath(join(kitRoot, 'node_modules')), join(tree, 'node_modules'));
    const outDir = resolve(values.out ?? join(tmpdirBefore, 'contentkit-compare-frames'));
    const codes = [];
    for (const name of names) codes.push(await compareClip(tree, clips, name, outDir));
    return Math.max(...codes);
  } finally {
    await remove();
  }
}

/** The temporary directory of the caller, where saved frames stay after the run. */
const tmpdirBefore = tmpdir();

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.exitCode ?? 2;
  }
}
