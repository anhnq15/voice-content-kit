import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePlan } from '../../contracts/index.mjs';
import { runProcess } from '../../adapters/process.mjs';
import { json, readBounded, sha256 } from '../files.mjs';
import { verifyCaptions } from './captions.mjs';
import { checkpoint, hashFile, hashTree, keyFor } from './store.mjs';
import { audioSamples, verifyTimeline } from './voice.mjs';

const entry = fileURLToPath(new URL('../../../runtime/editorial-slides.jsx', import.meta.url));
const worker = fileURLToPath(new URL('../../../runtime/render.mjs', import.meta.url));
const extensions = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const rendererVersion = '4.0.548';

export async function renderInputs(plan, template, wav, timing, captions, profile) {
  const renderer = template.manifest.renderer;
  if (renderer?.kind !== 'remotion' || renderer.composition !== 'editorial-slides'
    || ![renderer.width, renderer.height].every((n) => Number.isInteger(n) && n >= 2 && n <= 3840 && n % 2 === 0)
    || !Number.isInteger(renderer.fps) || renderer.fps < 1 || renderer.fps > 60) {
    throw new Error('Unsupported Remotion renderer or dimensions');
  }
  validatePlan('slide-plan/v1', plan, template.assetIds, 'render plan');
  const assets = {};
  for (const { layout } of plan.scenes) {
    if (layout.kind !== 'image') continue;
    const file = template.assets[layout.assetId];
    const extension = file && extname(file).toLowerCase();
    if (!extensions.has(extension) || !template.files.get(file)?.length) throw new Error(`Missing or unsupported image asset: ${layout.assetId}`);
    assets[layout.assetId] = `kit-assets/${layout.assetId}${extension}`;
  }
  const measured = verifyTimeline(plan, timing, renderer.fps, await audioSamples(wav));
  verifyCaptions(captions, measured, profile);
  return { renderer, assets, timing: measured, scenes: plan.scenes, cues: captions.cues };
}

export async function probeVideo(file, renderer, timing, tools, { env, signal }) {
  const { stdout } = await runProcess(tools.ffprobeBin, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file],
    { env, signal, label: 'Probe final MP4' });
  const parsed = JSON.parse(stdout);
  const streams = parsed.streams ?? [];
  const video = streams.find(({ codec_type }) => codec_type === 'video');
  const audio = streams.find(({ codec_type }) => codec_type === 'audio');
  const duration = timing.totalFrames / renderer.fps;
  const frame = 1 / renderer.fps;
  const [rate, scale] = (video?.avg_frame_rate ?? '').split('/').map(Number);
  const observedFps = scale ? rate / scale : Number.NaN;
  const actualDuration = Number(video?.duration ?? parsed.format?.duration);
  const audioDuration = Number(audio?.duration ?? parsed.format?.duration);
  const encoderPadding = 1024 / timing.sampleRate;
  if (streams.length !== 2 || video?.codec_name !== 'h264' || audio?.codec_name !== 'aac'
    || video.width !== renderer.width || video.height !== renderer.height
    || !Number.isFinite(observedFps) || Math.abs(observedFps - renderer.fps) > 0.01
    || Number(video.nb_frames) !== timing.totalFrames || Number(audio.sample_rate) !== timing.sampleRate
    || !Number.isFinite(actualDuration) || Math.abs(actualDuration - duration) > frame
    || !Number.isFinite(audioDuration) || Math.abs(audioDuration - duration) > frame + encoderPadding
    || Math.abs(Number(audio.start_time ?? 0) - Number(video.start_time ?? 0)) > frame) {
    throw new Error('Final MP4 does not match the required tracks, dimensions or measured timeline');
  }
  return {
    width: video.width,
    height: video.height,
    fps: renderer.fps,
    frames: timing.totalFrames,
    durationSeconds: actualDuration,
    videoSeconds: actualDuration,
    audioSeconds: audioDuration,
    sampleRate: timing.sampleRate,
    videoCodec: video.codec_name,
    audioCodec: audio.codec_name,
    hasAudio: Boolean(audio),
  };
}

export async function renderVersion() {
  return keyFor([rendererVersion, await hashFile(entry), await hashFile(worker)]);
}

export async function buildRender({ plan, template, wav, timing, captions, settings, work, env, signal, version }) {
  const props = await renderInputs(plan, template, wav, timing, captions, settings.captions);
  const key = keyFor([1, version, template.hash]);
  const bundle = await checkpoint(join(settings.cacheDir, 'remotion'), 'bundle', key,
    ['bundle.json'], async (stage) => {
      await runProcess(process.execPath, [worker, 'bundle', join(stage, 'bundle')], {
        cwd: stage, env, signal, label: 'Remotion bundle',
      });
      await writeFile(join(stage, 'bundle.json'), json(await hashTree(join(stage, 'bundle'))));
    }, signal);
  const serve = join(work, 'bundle');
  await cp(join(bundle.dir, 'bundle'), serve, { recursive: true });
  const expected = JSON.parse(await readBounded(join(bundle.dir, 'bundle.json'), 256_000));
  if (keyFor(expected) !== keyFor(await hashTree(serve))) throw new Error('Invalid Remotion bundle cache');
  const publicDir = join(serve, 'public', 'kit-assets');
  await mkdir(publicDir, { recursive: true });
  for (const [id, file] of Object.entries(props.assets)) {
    const data = template.files.get(template.assets[id]);
    if (sha256(data) !== template.hashes[template.assets[id]]) throw new Error(`Template asset changed: ${id}`);
    await writeFile(join(serve, 'public', file), data);
  }

  const input = join(work, 'props.json');
  const silent = join(work, 'video-only.mp4');
  const final = join(work, 'video.mp4');
  await writeFile(input, json({ ...props, style: settings.style }));
  await runProcess(process.execPath, [worker, 'render', serve, input, silent, settings.tools.browserBin], {
    cwd: work, env, signal, label: 'Remotion render', timeout: 3_600_000,
  });
  await runProcess(settings.tools.ffmpegBin, ['-nostdin', '-v', 'error', '-i', silent, '-i', wav,
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-movflags', '+faststart', final],
  { cwd: work, env, signal, label: 'Mux narrated MP4' });
  const probe = await probeVideo(final, props.renderer, timing, settings.tools, { env, signal });
  await writeFile(join(work, 'media.json'), json(probe));
  await rm(serve, { recursive: true });
  await rm(silent);
  await rm(input);
}
