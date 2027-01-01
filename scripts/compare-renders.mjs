#!/usr/bin/env node
// Compare short clips before and after a change of the renderer: the old tree is rendered twice as a control,
// the working tree once, and every frame is compared by SSIM and by color (docs/02-architecture/05-video-layout.md).
// `--capture` stores pictures of the old tree as golden frames and compares nothing (fixtures/visual-golden/README.md).
//
//   node scripts/compare-renders.mjs --before REF --browser PATH [--clip NAME[,NAME]] [--out DIR] | --list
//   node scripts/compare-renders.mjs --capture DIR --before REF --browser PATH --clip NAME[,NAME] [--style ID]
//
// Exit 0: same picture. 1: a frame differs. 2: nothing was compared. 3: the two control renders differ.
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, join, relative, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { legacyWindows } from '../runtime/legacy-timeline.mjs';
import { TOUR_CAMERA_DEFAULTS } from '../runtime/tour-camera.mjs';
import { sha256 } from '../src/services/files.mjs';
import { compressPng, diffImage, extractFrames } from '../tests/support/visual.mjs';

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
export const renderClip = async (...args) => (await renderClipRun(...args)).video;

/** Narration of a Tour tile in a golden picture. The 1.5 second browser intro covers the start of the first one. */
const GOLDEN_TILE_SECONDS = 3;

/** The scenes of a clip by ID, in the order of the video. */
async function clipScenes({ kind, scenes, tiles }) {
  return kind === 'tour' ? (await readJson(join(fixture, 'tour.legacy.json'))).segments.slice(0, tiles) : scenes;
}

/**
 * As `renderClip`, with the whole result of the test support: `video`, `state` and `root`. `size` is
 * GOLDEN_SIZE for golden pictures, which also show the tiles of a Tour longer; `styleId` is a visual style.
 */
export async function renderClipRun(tree, clips, name, t, size, styleId) {
  const clip = clips.clips[name];
  const args = [...(clip.args ?? []), ...(styleId ? ['--video-settings', JSON.stringify({ styleId })] : [])];
  const resize = resized(size ?? clips.sizes[clip.kind]);
  // A template without pictures of its own borrows those of another one.
  const manifest = clip.assets ? (yaml) => `${resize(yaml)}assetsDir: assets\n` : resize;
  const setup = clip.assets && ((pack) => cp(join(tree, 'templates', clip.assets, 'assets'), join(pack, 'assets'), { recursive: true }));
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
      sceneSeconds: size ? Object.fromEntries((await clipScenes(clip)).map(({ id }) => [id, GOLDEN_TILE_SECONDS])) : {},
      theme: clip.theme, template: clip.template, snapshot: await readJson(join(fixture, 'source.json')), manifest, args,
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
    result = await renderSlidePlan(t, { plan, sceneSeconds: clip.seconds ?? {}, template: clip.template, manifest, setup, args });
  }
  if (result.code !== 0) throw new Error(`${name} could not be rendered in ${tree}: ${JSON.stringify(result.output.error)}\n${result.stderr.slice(-2000)}`);
  return result;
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
 * color. Without it they are equal to the bit. Resolves to the version of the browser.
 */
async function useBrowser(browser, dir) {
  const file = await realpath(resolve(browser)).catch(() => null);
  if (!file || !(await stat(file)).isFile() || !/headless[-_]shell/u.test(basename(file))) {
    throw new CompareError('--browser must be the path of a chrome-headless-shell', 2);
  }
  await mkdir(dir);
  await writeFile(join(dir, 'chromium'), `#!/bin/sh\nexec '${file.replaceAll("'", "'\\''")}' --disable-partial-raster "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
  return (await exec(file, ['--version'])).stdout.trim();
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

// -------------------------------------------------------------- capture ----

/** Size and frame rate of golden frames; `extractFrames` accepts no other size. */
export const GOLDEN_SIZE = { width: 1080, height: 1920, fps: 10 };

/** The last frame of each scene of a rendered clip before the next scene fades in: [{ scene, frame }]. */
async function sceneEnds(root, runId, clip) {
  const media = join(root, 'data/runs', runId, 'media');
  const file = (await readdir(media, { recursive: true })).find((name) => basename(name) === 'timing.json');
  // The cut of a Tour lies around the end of a tile, half of it before.
  const lead = clip.kind === 'tour' ? Math.ceil(TOUR_CAMERA_DEFAULTS.transitionMs / 2000 * GOLDEN_SIZE.fps) : 0;
  return legacyWindows(await clipScenes(clip), await readJson(join(media, file)))
    .map(({ id, fromFrame, durationInFrames }) => ({ scene: id, frame: fromFrame + durationInFrames - 1 - lead }));
}

/**
 * Golden frames of clips, drawn by `tree` at commit `ref`, as <dir>/<clip>-<scene>.png and golden.json.
 * Pictures of other clips that are already in `dir` stay. A frame taken from another commit than the
 * set has its own `kitSha`. With `styleId` the clips use that style, and the set records the hash of its file.
 */
async function captureClips(tree, ref, clips, names, dir, browser, styleId) {
  const styleHash = styleId && sha256(await readFile(join(tree, 'runtime/styles', styleId, 'visual-style.json')).catch(() => {
    throw new CompareError(`The kit at ${ref} has no style ${styleId}`, 2);
  }));
  const stored = await readJson(join(dir, 'golden.json')).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
  // A set whose clips are all taken again is a new one.
  const golden = stored?.frames.every(({ clip }) => names.includes(clip)) ? null : stored;
  const stale = golden && golden.styleHash !== styleHash ? golden.frames.filter(({ clip }) => !names.includes(clip)) : [];
  if (stale.length) throw new CompareError(`The style of ${dir} changed, so capture all its clips again: ${[...new Set(stale.map(({ clip }) => clip))].join(', ')}`, 2);
  const frames = new Map(Object.keys(clips.clips).map((name) => [name, stored?.frames.filter(({ clip }) => clip === name) ?? []]));
  await mkdir(dir, { recursive: true });
  for (const name of names) {
    const cleanups = [];
    try {
      const { video, root, state } = await renderClipRun(tree, clips, name, { after: (work) => cleanups.push(work) }, GOLDEN_SIZE, styleId);
      const ends = await sceneEnds(root, state.id, clips.clips[name]);
      const files = await extractFrames(video, ends.map(({ frame }) => frame), join(root, 'golden'));
      for (const { file } of frames.get(name)) await rm(join(dir, file), { force: true });
      frames.set(name, await Promise.all(ends.map(async ({ scene, frame }, index) => {
        const file = `${name}-${scene}.png`;
        await compressPng(files[index]);
        await cp(files[index], join(dir, file));
        return { clip: name, frame, file, note: `last frame of scene ${scene} before its transition`, ...(golden && golden.kitSha !== ref && { kitSha: ref }) };
      })));
      console.log(`${name}: ${ends.length} pictures`);
    } finally {
      for (const work of cleanups.reverse()) await work();
    }
  }
  await writeFile(join(dir, 'golden.json'), `${JSON.stringify({
    kitSha: golden?.kitSha ?? ref,
    ...(styleId && { styleId, styleHash }),
    command: `node scripts/compare-renders.mjs --capture ${relative(kitRoot, dir)}${styleId ? ` --style ${styleId}` : ''} --before <kitSha> --browser <chrome-headless-shell> --clip <clip>`,
    browser, size: GOLDEN_SIZE, frames: [...frames.values()].flat(),
  }, null, 2)}\n`);
  return 0;
}

async function main(argv) {
  const { values } = parseArgs({ args: argv, options: {
    before: { type: 'string' }, browser: { type: 'string' }, clip: { type: 'string' }, out: { type: 'string' }, list: { type: 'boolean' },
    capture: { type: 'string' }, style: { type: 'string' },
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

  const captureDir = values.capture && resolve(values.capture);
  if (captureDir && (!values.clip || names.some((name) => clips.clips[name].kind === 'frame'))) {
    throw new CompareError('--capture needs --clip with Slide or Tour clips', 2);
  }
  if (values.style && !captureDir) throw new CompareError('--style needs --capture', 2);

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
    const browser = await useBrowser(values.browser, join(work, 'bin'));
    await git('worktree', 'add', '--detach', tree, ref);
    await symlink(await realpath(join(kitRoot, 'node_modules')), join(tree, 'node_modules'));
    if (captureDir) return await captureClips(tree, ref, clips, names, captureDir, browser, values.style);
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
