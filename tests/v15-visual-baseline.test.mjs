import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { captureGolden, LEGACY_SHA } from '../scripts/capture-legacy-golden.mjs';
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
