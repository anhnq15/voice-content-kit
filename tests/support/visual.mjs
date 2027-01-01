// Golden-frame comparison helpers: cut PNG frames out of a rendered video and
// score them against legacy golden frames with ffmpeg's SSIM filter.
import { AssertionError } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const ffmpegBin = () => process.env.FFMPEG_BIN || 'ffmpeg';
const ffprobeBin = () => process.env.FFPROBE_BIN || 'ffprobe';

export const FRAME_WIDTH = 1080;
export const FRAME_HEIGHT = 1920;

async function ffmpeg(args) {
  return exec(ffmpegBin(), ['-nostdin', '-hide_banner', ...args], { maxBuffer: 64 * 1024 * 1024 });
}

export async function imageSize(file) {
  const { stdout } = await exec(ffprobeBin(), [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', file,
  ]);
  const [stream] = JSON.parse(stdout).streams ?? [];
  if (!stream) throw new Error(`${file} has no video stream`);
  return { width: stream.width, height: stream.height };
}

/**
 * Extract the given 0-based frame numbers from a video as full-size PNGs.
 * Frames are never scaled: a video that is not 1080x1920 is rejected.
 */
export async function extractFrames(videoPath, frames, outDir) {
  if (!Array.isArray(frames) || frames.length === 0) throw new Error('extractFrames needs at least one frame number');
  for (const frame of frames) {
    if (!Number.isInteger(frame) || frame < 0) throw new Error(`invalid frame number ${frame}`);
  }
  const { width, height } = await imageSize(videoPath);
  if (width !== FRAME_WIDTH || height !== FRAME_HEIGHT) {
    throw new Error(`${videoPath} is ${width}x${height}, expected ${FRAME_WIDTH}x${FRAME_HEIGHT}`);
  }
  await mkdir(outDir, { recursive: true });
  const unique = [...new Set(frames)].sort((a, b) => a - b);
  const staging = await mkdtemp(join(outDir, '.extract-'));
  const select = unique.map((frame) => `eq(n\\,${frame})`).join('+');
  await ffmpeg([
    '-v', 'error', '-i', videoPath, '-vf', `select='${select}'`, '-fps_mode', 'passthrough',
    '-start_number', '0', join(staging, '%06d.png'),
  ]);
  const byFrame = new Map();
  for (const [index, frame] of unique.entries()) {
    const target = join(outDir, `frame-${String(frame).padStart(6, '0')}.png`);
    try {
      await rename(join(staging, `${String(index).padStart(6, '0')}.png`), target);
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error(`${videoPath} has no frame ${frame}`);
      throw error;
    }
    byFrame.set(frame, target);
  }
  await rm(staging, { recursive: true, force: true });
  return frames.map((frame) => byFrame.get(frame));
}

function comparisonFilter(filter, crop) {
  return crop ? `[0:v]crop=${crop}[actual];[1:v]crop=${crop}[expected];[actual][expected]${filter}` : filter;
}

/** SSIM (0..1, "All" channel) of two images of the same size. */
export async function ssim(a, b, { crop } = {}) {
  const { stderr } = await ffmpeg(['-v', 'info', '-i', a, '-i', b, '-lavfi', comparisonFilter('ssim', crop), '-f', 'null', '-']);
  const match = /SSIM [^\n]*All:([0-9.]+)/.exec(stderr);
  if (!match) throw new Error(`ffmpeg ssim printed no score for ${a} vs ${b}: ${stderr.slice(-400)}`);
  return Number.parseFloat(match[1]);
}

/** Write |a - b| per pixel to `out` so a failing frame can be inspected. */
export async function diffImage(a, b, out, { crop } = {}) {
  await ffmpeg(['-v', 'error', '-y', '-i', a, '-i', b, '-lavfi', comparisonFilter('blend=all_mode=difference', crop), '-frames:v', '1', out]);
  return out;
}

/** Losslessly squeeze a PNG with the strongest zlib setting ffmpeg offers. */
export async function compressPng(file) {
  const tmp = `${file}.tmp.png`;
  await ffmpeg(['-v', 'error', '-y', '-i', file, '-pred', 'mixed', '-compression_level', '100', '-frames:v', '1', tmp]);
  await rename(tmp, file);
}

/** golden.json of a set. Its pictures come from the legacy project (`legacySha`) or from an earlier kit (`kitSha`). */
export async function readGolden(goldenDir) {
  const golden = JSON.parse(await readFile(join(goldenDir, 'golden.json'), 'utf8'));
  if (typeof (golden.legacySha ?? golden.kitSha) !== 'string' || typeof golden.command !== 'string' || !Array.isArray(golden.frames)) {
    throw new Error(`${goldenDir}/golden.json needs legacySha or kitSha, command and frames`);
  }
  return golden;
}

/**
 * Compare a rendered video with the golden frames listed in
 * `<goldenDir>/golden.json` ({ legacySha or kitSha, command, frames: [{ frame, file, note }] }).
 * `clip` takes only the frames of that clip, for a set made of several videos.
 * Resolves with one entry per golden frame; rejects with an AssertionError that
 * names every frame under `threshold` together with its diff image.
 */
export async function assertMatchesGolden(videoPath, goldenDir, { threshold = 0.90, outDir, crop, clip } = {}) {
  const { frames } = await readGolden(goldenDir);
  const golden = { frames: frames.filter((entry) => clip === undefined || entry.clip === clip) };
  const work = outDir ?? await mkdtemp(join(tmpdir(), 'contentkit-visual-'));
  const actual = await extractFrames(videoPath, golden.frames.map(({ frame }) => frame), work);
  const results = [];
  for (const [index, { frame, file, knownDifference }] of golden.frames.entries()) {
    const expected = resolve(goldenDir, file);
    const score = await ssim(actual[index], expected, { crop });
    const result = { frame, ssim: score };
    // A frame marked knownDifference in golden.json documents a legacy defect the kit does not copy:
    // it is measured and reported with its diff image, but does not fail the comparison.
    if (knownDifference) {
      result.knownDifference = knownDifference;
      if (score < threshold) result.knownDiff = await diffImage(actual[index], expected, join(work, `diff-${String(frame).padStart(6, '0')}.png`), { crop });
    } else if (score < threshold) {
      result.diff = await diffImage(actual[index], expected, join(work, `diff-${String(frame).padStart(6, '0')}.png`), { crop });
    }
    results.push(result);
  }
  const failed = results.filter(({ diff }) => diff);
  if (failed.length > 0) {
    const lines = failed.map(({ frame, ssim: score, diff }) => `frame ${frame}: ssim ${score.toFixed(4)} < ${threshold} (diff ${diff})`);
    const error = new AssertionError({ message: `${videoPath} does not match ${goldenDir}\n${lines.join('\n')}`, actual: results, expected: threshold, operator: 'assertMatchesGolden' });
    error.results = results;
    throw error;
  }
  return results;
}
