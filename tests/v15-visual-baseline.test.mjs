import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { captureGolden, LEGACY_SHA } from '../scripts/capture-legacy-golden.mjs';
import { legacyToPlan } from '../scripts/legacy-config-to-plan.mjs';
import { validate } from '../src/contracts/index.mjs';
import { assertMatchesGolden, extractFrames, imageSize, ssim } from './support/visual.mjs';

const exec = promisify(execFile);
const ffmpeg = process.env.FFMPEG_BIN || 'ffmpeg';

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'contentkit-visual-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function colorPng(file, source) {
  await exec(ffmpeg, ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', source, '-frames:v', '1', file]);
  return file;
}

test('ssim of the same image is 1', async (t) => {
  const dir = await scratch(t);
  const image = await colorPng(join(dir, 'golden.png'), 'testsrc2=size=1080x1920:rate=1');
  assert.equal(await ssim(image, image), 1);
});

test('ssim of a black image against the golden sample is below 0.5', async (t) => {
  const dir = await scratch(t);
  const golden = await colorPng(join(dir, 'golden.png'), 'testsrc2=size=1080x1920:rate=1');
  const black = await colorPng(join(dir, 'black.png'), 'color=c=black:size=1080x1920');
  assert.ok(await ssim(black, golden) < 0.5);
});

async function clip(file, source) {
  await exec(ffmpeg, ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', source, '-frames:v', '12', '-c:v', 'ffv1', file]);
  return file;
}

test('extractFrames cuts full-size PNGs in the requested order', async (t) => {
  const dir = await scratch(t);
  const video = await clip(join(dir, 'clip.mkv'), 'testsrc2=size=1080x1920:rate=30');
  const files = await extractFrames(video, [9, 2], join(dir, 'frames'));
  assert.equal(files.length, 2);
  for (const file of files) assert.deepEqual(await imageSize(file), { width: 1080, height: 1920 });
  assert.ok(await ssim(files[0], files[1]) < 1);
  await assert.rejects(extractFrames(video, [40], join(dir, 'missing')), /has no frame 40/);
  const small = await clip(join(dir, 'small.mkv'), 'testsrc2=size=360x640:rate=30');
  await assert.rejects(extractFrames(small, [1], join(dir, 'small')), /expected 1080x1920/);
});

test('assertMatchesGolden passes on the same render and reports a diff image otherwise', async (t) => {
  const dir = await scratch(t);
  const video = await clip(join(dir, 'clip.mkv'), 'testsrc2=size=1080x1920:rate=30');
  const goldenDir = join(dir, 'golden');
  await mkdir(goldenDir);
  const [a, b] = await extractFrames(video, [3, 8], goldenDir);
  await writeFile(join(goldenDir, 'golden.json'), JSON.stringify({
    legacySha: '87f26b2', command: 'fixture', frames: [
      { frame: 3, file: a.split('/').pop(), note: 'a' },
      { frame: 8, file: b.split('/').pop(), note: 'b' },
    ],
  }));
  const results = await assertMatchesGolden(video, goldenDir, { outDir: join(dir, 'same') });
  assert.deepEqual(results.map(({ frame }) => frame), [3, 8]);
  assert.ok(results.every(({ ssim: score, diff }) => score > 0.99 && diff === undefined));

  const black = await clip(join(dir, 'black.mkv'), 'color=c=black:size=1080x1920:rate=30');
  const error = await assertMatchesGolden(black, goldenDir, { outDir: join(dir, 'black') }).then(() => null, (failure) => failure);
  assert.ok(error, 'a black render must not match');
  assert.match(error.message, /frame 3: ssim .* < 0\.9 \(diff .*diff-000003\.png\)/);
  for (const { diff } of error.results) assert.ok((await stat(diff)).size > 0);
});

test('capture-legacy-golden refuses a legacy checkout that is not at the pinned SHA', async (t) => {
  const dir = await scratch(t);
  await exec('git', ['init', '-q', dir]);
  await exec('git', ['-C', dir, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x']);
  assert.equal(LEGACY_SHA, '87f26b2');
  await assert.rejects(captureGolden({ renderer: 'slide', name: 'mattpocock-skills', legacy: dir }), /expected 87f26b2/);
  await assert.rejects(captureGolden({ renderer: 'ads', name: 'mattpocock-skills', legacy: dir }), /renderer must be one of/);
});

const fixtureDir = fileURLToPath(new URL('../fixtures/visual/mattpocock-skills/', import.meta.url));
const goldenRoot = fileURLToPath(new URL('../fixtures/visual-golden/', import.meta.url));
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

async function fixturePlans() {
  const pagesDir = join(fixtureDir, 'frame-pages');
  const pages = Object.fromEntries(await Promise.all((await readdir(pagesDir)).map(async (name) => [name.replace(/\.html$/, ''), await readFile(join(pagesDir, name), 'utf8')])));
  return {
    source: await readJson(join(fixtureDir, 'plan.json')),
    slide: legacyToPlan('slide', await readJson(join(fixtureDir, 'slide.legacy.json'))),
    tour: legacyToPlan('tour', await readJson(join(fixtureDir, 'tour.legacy.json'))),
    frame: legacyToPlan('frame', await readJson(join(fixtureDir, 'frame.legacy.json')), { pages }),
    tourConfig: await readJson(join(fixtureDir, 'tour.legacy.json')),
  };
}

// Compact star/fork counts ("352.3k") are the only lossy legacy field. Fields the kit
// plan gained from legacy (workflow edges, step ids and status) are compared elsewhere.
function sameLayout(actual, expected) {
  const strip = ({ stars, forks, ...rest }) => rest;
  const known = (layout, shape) => (Array.isArray(shape) ? layout.map((item, index) => known(item, shape[index]))
    : shape && typeof shape === 'object' ? Object.fromEntries(Object.keys(shape).map((key) => [key, known(layout?.[key], shape[key])]))
      : layout);
  assert.deepEqual(known(strip(actual), strip(expected)), strip(expected));
  for (const key of ['stars', 'forks']) {
    if (expected[key] !== undefined) assert.ok(Math.abs(actual[key] - expected[key]) <= expected[key] * 0.001 + 50, `${key} ${actual[key]} ~ ${expected[key]}`);
  }
}

test('legacyToPlan keeps narration, scene order and layout facts of the three fixtures', async (t) => {
  const { source, slide, tour, frame, tourConfig } = await fixturePlans();
  validate('slide-plan/v1', slide);
  validate('tour-plan/v1', tour);
  validate('frame-plan/v1', frame);
  for (const [kind, plan] of Object.entries({ slide, tour, frame })) {
    assert.deepEqual(plan.metadata, source.metadata, `${kind} metadata`);
    assert.deepEqual(plan.scenes.map(({ id }) => id), source.scenes.map(({ id }) => id), `${kind} scene order`);
    assert.deepEqual(plan.scenes.map(({ narration }) => narration), source.scenes.map(({ narration }) => narration), `${kind} narration`);
    if (plan.unmapped.length) t.diagnostic(`${kind}: ${plan.unmapped.length} legacy field(s) not in the kit schema yet: ${[...new Set(plan.unmapped.map(({ path }) => path))].join(', ')}`);
    assert.equal(JSON.stringify(plan).includes('unmapped'), false, 'unmapped stays out of the plan JSON');
  }
  for (const [index, scene] of source.scenes.entries()) {
    assert.equal(slide.scenes[index].layout.kind, scene.layout.kind, `slide ${scene.id}`);
    assert.equal(frame.scenes[index].layout.kind, scene.layout.kind, `frame ${scene.id}`);
    sameLayout(slide.scenes[index].layout, scene.layout);
    sameLayout(frame.scenes[index].layout, scene.layout);
    // A tour scene carries its layout as the tile it focuses: one 1080x1920 tile per scene.
    const { focus } = tourConfig.segments[index];
    assert.deepEqual(tour.scenes[index].focus, { selector: focus.selector, x: 0, y: 1920 * index, width: 1080, height: 1920 });
    assert.equal(tour.scenes[index].page, 'page-generated');
  }
  assert.deepEqual(tour.camera, { padding: 0, transitionMs: 800, kenBurns: true, theme: 'repo' });
  assert.deepEqual(slide.unmapped, [], 'every legacy slide field has a place in slide-plan/v1');
  assert.throws(() => legacyToPlan('slide', { lang: 'en', slides: [] }), /Vietnamese/);
  assert.throws(() => legacyToPlan('ads', {}), /slide, tour or frame/);
});

test('legacy golden frames exist for every fixture renderer at full size', async () => {
  for (const renderer of ['slide', 'tour', 'frame']) {
    const dir = join(goldenRoot, renderer, 'mattpocock-skills');
    const golden = await readJson(join(dir, 'golden.json'));
    assert.match(golden.legacySha, /^87f26b2[0-9a-f]{33}$/);
    assert.match(golden.command, renderer === 'frame' ? /^node render-frame\.mjs / : /^npx remotion render src\/index\.ts /);
    // Tour adds browser intro, chip rail, karaoke caption and end card frames (Task 1.5).
    assert.equal(golden.frames.length, renderer === 'tour' ? 12 : 8, `${renderer} golden frame count`);
    for (const { frame, file, note } of golden.frames) {
      assert.ok(Number.isInteger(frame) && note, `${renderer} frame ${frame} has a note`);
      assert.deepEqual(await imageSize(join(dir, file)), { width: 1080, height: 1920 });
    }
  }
});

test('assertMatchesGolden reports a knownDifference frame without failing on it', async (t) => {
  const dir = await scratch(t);
  const video = await clip(join(dir, 'clip.mkv'), 'testsrc2=size=1080x1920:rate=30');
  const goldenDir = join(dir, 'golden');
  await mkdir(goldenDir);
  const black = await colorPng(join(goldenDir, 'black.png'), 'color=c=black:size=1080x1920');
  const [same] = await extractFrames(video, [4], goldenDir);
  await writeFile(join(goldenDir, 'golden.json'), JSON.stringify({
    legacySha: '87f26b2', command: 'fixture', frames: [
      { frame: 2, file: black.split('/').pop(), note: 'legacy defect', knownDifference: 'legacy renders black here' },
      { frame: 4, file: same.split('/').pop(), note: 'same' },
    ],
  }));
  const results = await assertMatchesGolden(video, goldenDir, { outDir: join(dir, 'out') });
  assert.ok(results[0].ssim < 0.5 && results[0].knownDifference && results[0].knownDiff && !results[0].diff);
  assert.ok(results[1].ssim > 0.99);
});
