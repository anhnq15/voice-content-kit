import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateTemplatePlan } from '../template.mjs';
import { resolveAdsPlan } from './ads-pack.mjs';
import { appendFrameOutro, buildFrameAudioPlan, mixBackgroundMusic, mixFrameAudio, probeFrameAudio, probeOutroVideo } from './frame-audio.mjs';
import { frameLibrarySound, renderFrameLibrary } from './frame-library.mjs';
import { FRAME_AVATAR_EXTENSIONS, resolveFrameScenes } from './frame-pack.mjs';
import { resolveTourScenes } from './tour-pack.mjs';
import { repositoryPages } from './repo-page.mjs';
import { runProcess } from '../../adapters/process.mjs';
import { CliError } from '../cli-v1.mjs';
import { json, readBounded, sha256 } from '../files.mjs';
import { verifyCaptions } from './captions.mjs';
import { checkpoint, hashFile, hashTree, keyFor } from './store.mjs';
import { audioSamples, verifyTimeline } from './voice.mjs';

const entries = {
  'editorial-slides': new URL('../../../runtime/editorial-slides.jsx', import.meta.url),
  'html-tour': new URL('../../../runtime/html-tour.jsx', import.meta.url),
  frame: new URL('../../../runtime/frame.jsx', import.meta.url),
  'ads-video': new URL('../../../runtime/ads-video.jsx', import.meta.url),
};
const repoPagesSource = new URL('./repo-page.mjs', import.meta.url);
const repoCaptionSource = new URL('../../../runtime/repo-caption.mjs', import.meta.url);
const slideSources = [new URL('../../../runtime/slide-layouts.jsx', import.meta.url)];
const tourSources = [new URL('../../../runtime/tour-camera.mjs', import.meta.url), new URL('./tour-pack.mjs', import.meta.url), repoPagesSource];
const frameSources = [
  new URL('../../../runtime/frame-timeline.mjs', import.meta.url),
  new URL('./frame-pack.mjs', import.meta.url),
  new URL('./frame-audio.mjs', import.meta.url),
  new URL('./frame-library.mjs', import.meta.url),
  new URL('../../../runtime/frame-library-clock.js', import.meta.url),
  repoPagesSource,
];
const adsSources = [new URL('../../../runtime/ads-layout.mjs', import.meta.url), new URL('./ads-pack.mjs', import.meta.url)];
const worker = fileURLToPath(new URL('../../../runtime/render.mjs', import.meta.url));
const extensions = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const rendererVersion = '4.0.548';

/**
 * Contract between a run's plan/page and the renderer that draws it. A run
 * stores the contract it was prepared for (video.settings.rendererContract);
 * a run from an earlier contract is refused instead of being drawn by a
 * renderer that reads its plan differently. Bump a composition's number when
 * its plan or page format changes meaning.
 *   html-tour 1  slide storyboards drawn as repo-page panels, single-screen generated pages
 *   html-tour 2  generated pages of 9:16 tiles with the legacy HtmlTour presentation layer
 */
export const RENDERER_CONTRACTS = Object.freeze({ 'editorial-slides': 1, 'html-tour': 2, frame: 1, 'ads-video': 1 });

/** The contract a template's plans are written for. */
export function rendererContractFor(template) {
  const { composition } = template.manifest.renderer;
  if (composition === 'html-tour' && template.manifest.outputSchema !== 'tour-plan/v1') return 1;
  return RENDERER_CONTRACTS[composition];
}

/** Refuse to render a run whose pinned contract differs from the installed renderer. */
export function assertRendererContract(settings, template) {
  const composition = template.manifest.renderer.composition;
  const current = RENDERER_CONTRACTS[composition];
  // Runs prepared before contracts were pinned used contract 1.
  const pinned = settings.rendererContract ?? 1;
  if (pinned !== current || rendererContractFor(template) !== current) {
    throw new CliError('renderer_version_mismatch',
      `Lượt dựng này được tạo cho renderer ${composition} phiên bản ${Math.min(pinned, rendererContractFor(template))}, `
      + `bản cài hiện tại là phiên bản ${current}. Hãy tạo lượt dựng mới để sinh lại kịch bản và trang.`, {
        exitCode: 3, retryable: false, details: { composition, pinned, current },
      });
  }
}

export async function renderInputs(plan, template, wav, timing, captions, profile, geometry, chibiImages, style) {
  const renderer = { ...template.manifest.renderer, ...geometry };
  if (renderer?.kind !== 'remotion' || !Object.hasOwn(entries, renderer.composition)
    || ![renderer.width, renderer.height].every((n) => Number.isInteger(n) && n >= 2 && n <= 3840 && n % 2 === 0)
    || !Number.isInteger(renderer.fps) || renderer.fps < 1 || renderer.fps > 60) {
    throw new Error('Unsupported Remotion renderer or dimensions');
  }
  validateTemplatePlan(template, plan, 'render plan');
  const repo = renderer.repoCard && renderer.composition === 'frame'
    ? repositoryPages(plan, template, renderer, style) : null;
  const tour = template.tourPages ? resolveTourScenes(plan, template, 'render plan', { preparePages: true }) : null;
  const frame = template.framePack ? resolveFrameScenes(plan, template, 'render plan', { preparePages: true })
    : renderer.composition === 'frame' ? repo : null;
  const ads = template.adsPack ? resolveAdsPlan(plan, template, 'render plan') : null;
  const assets = { ...ads?.assets };
  if (!ads) {
    const imageIds = new Set(Object.values(renderer.chibi ?? {}));
    if (renderer.repoCard) {
      imageIds.add(renderer.repoCard.backgroundAssetId);
      imageIds.add(renderer.repoCard.avatarAssetId);
    }
    if (frame?.frameConfig.branding?.avatarAssetId) {
      imageIds.add(frame.frameConfig.branding.avatarAssetId);
    }
    for (const { layout } of (tour || frame) ? [] : plan.scenes) {
      if (layout.kind === 'image') imageIds.add(layout.assetId);
      if (layout.kind === 'logos') for (const { assetId } of layout.items) {
        if (assetId) imageIds.add(assetId);
      }
    }
    const allowedImageExts = frame ? FRAME_AVATAR_EXTENSIONS : extensions;
    for (const id of imageIds) {
      const file = template.assets[id];
      const extension = file && extname(file).toLowerCase();
      if (!allowedImageExts.has(extension) || !template.files.get(file)?.length) throw new Error(`Missing or unsupported image asset: ${id}`);
      assets[id] = `kit-assets/${id}${extension}`;
    }
  }
  const measured = verifyTimeline(plan, timing, renderer.fps, await audioSamples(wav));
  verifyCaptions(captions, measured, profile);
  const planAudio = template.frameLibrary && frame
    ? frameLibrarySound(template.frameLibrary, frame.scenes, measured, plan.audio)
    : plan.audio;
  const audioPlan = frame
    ? buildFrameAudioPlan({ scenes: frame.scenes, timing: measured, frameConfig: frame.frameConfig, planAudio })
    : null;
  return {
    renderer,
    assets,
    timing: measured,
    scenes: plan.scenes,
    cues: captions.cues,
    ...(template.manifest.slideStyle && { slideStyle: template.manifest.slideStyle }),
    ...(plan.flow && { flow: plan.flow }),
    ...(tour && { ...tour, camera: tour.camera ?? plan.camera }),
    ...(template.tourTargets && { generatedTour: true }),
    ...(frame && { ...frame, audioPlan, sfxAssetIds: [...new Set(audioPlan.sfx.map(({ assetId }) => assetId))] }),
    ...(template.frameLibrary && renderFrameLibrary(template, frame.scenes, measured, captions.cues, chibiImages)),
    ...(ads && { ads: ads.ads }),
  };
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

export async function renderVersion(composition = 'editorial-slides', { backgroundMusic = false } = {}) {
  const extra = { 'editorial-slides': slideSources, 'html-tour': tourSources, frame: frameSources, 'ads-video': adsSources }[composition] ?? [];
  const sources = [entries[composition], repoCaptionSource, ...extra];
  if (backgroundMusic && composition !== 'frame') {
    sources.push(new URL('./frame-audio.mjs', import.meta.url), new URL('../../../runtime/frame-timeline.mjs', import.meta.url));
  }
  return keyFor([rendererVersion, ...await Promise.all(sources.map((source) => hashFile(source))), await hashFile(worker)]);
}

export async function stageVerifiedAsset(template, assetId, destDir) {
  const key = template.assets[assetId];
  const data = template.files.get(key);
  if (!data || sha256(data) !== template.hashes[key]) {
    throw new Error(`Template asset changed or missing: ${assetId}`);
  }
  const dest = join(destDir, assetId + extname(key).toLowerCase());
  await writeFile(dest, data);
  return dest;
}

export async function buildRender({ plan, template, wav, timing, captions, chibiImages, musicPath, settings, work, env, signal, version }) {
  const { files, outro, bgm, sfxAssetIds, audioPlan, ...props } = await renderInputs(
    plan, template, wav, timing, captions, settings.captions, settings.geometry, chibiImages, settings.style,
  );
  const isFrame = props.renderer.composition === 'frame';
  const repoOutroId = props.renderer.repoCard?.outroAssetId;
  if (musicPath && audioPlan) {
    audioPlan.bgm = { ...audioPlan.bgm, enabled: false, assetId: null };
    audioPlan.duckExpression = null;
  }

  // Stage & preflight Frame audio/outro assets strictly inside this run's isolated work dir BEFORE launching Chromium.
  const frameMediaDir = isFrame ? join(work, 'frame-media') : null;
  let stagedOutro = null;
  let outroInfo = null;
  const stagedAudio = new Map();
  if (isFrame) {
    await mkdir(frameMediaDir, { recursive: true, mode: 0o700 });
    const audioIds = new Set(sfxAssetIds);
    if (bgm && !musicPath) audioIds.add(bgm.assetId);
    for (const id of audioIds) {
      const path = await stageVerifiedAsset(template, id, frameMediaDir);
      await probeFrameAudio(path, settings.tools, { env, signal });
      stagedAudio.set(id, path);
    }
    if (outro?.enabled && outro.assetId) {
      stagedOutro = await stageVerifiedAsset(template, outro.assetId, frameMediaDir);
      outroInfo = await probeOutroVideo(stagedOutro, props.renderer, settings.tools, { env, signal });
    }
  }

  const key = keyFor([1, version, ...(template.frameLibrary ? [] : [template.hash])]);
  const bundle = await checkpoint(join(settings.cacheDir, 'remotion'), 'bundle', key,
    ['bundle.json'], async (stage) => {
      await runProcess(process.execPath, [worker, 'bundle', join(stage, 'bundle'), props.renderer.composition], {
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
  if (chibiImages && props.renderer.chibi) {
    const slots = { neutralAssetId: 'neutral', pointLeftAssetId: 'point-left', pointRightAssetId: 'point-right' };
    for (const [key, id] of Object.entries(props.renderer.chibi)) {
      const image = chibiImages[slots[key]] ?? chibiImages.neutral;
      const path = `kit-assets/custom-${slots[key]}.${image.extension}`;
      props.assets[id] = path;
      await writeFile(join(serve, 'public', path), image.bytes);
    }
  }

  if (files) {
    const htmlDir = join(serve, 'public', isFrame ? 'kit-frame' : 'kit-tour');
    await mkdir(htmlDir, { recursive: true });
    for (const [id, html] of files) await writeFile(join(htmlDir, id + '.html'), html);
  }

  const input = join(work, 'props.json');
  const silent = join(work, 'video-only.mp4');
  const output = join(work, 'video.mp4');
  const final = musicPath ? join(work, 'without-background-music.mp4') : output;
  const probeOutput = async (probeTiming) => {
    if (musicPath) {
      const { volume } = settings.backgroundMusic;
      await mixBackgroundMusic({ input: final, musicPath, volume, timing, cues: captions.cues,
        totalFrames: probeTiming.totalFrames, output, tools: settings.tools, work, env, signal });
      await rm(final);
    }
    return probeVideo(output, props.renderer, probeTiming, settings.tools, { env, signal });
  };
  if (repoOutroId) {
    stagedOutro = await stageVerifiedAsset(template, repoOutroId, frameMediaDir ?? work);
    outroInfo = await probeOutroVideo(stagedOutro, props.renderer, settings.tools, { env, signal });
  }
  await writeFile(input, json({ ...props, style: settings.style }));
  await runProcess(process.execPath, [worker, 'render', serve, input, silent, settings.tools.browserBin], {
    cwd: work, env, signal, label: 'Remotion render', timeout: 3_600_000,
  });

  if (isFrame) {
    const sfxInputs = (audioPlan?.sfx ?? []).map((item) => ({
      ...item,
      path: stagedAudio.get(item.assetId),
    }));
    const bodyOut = outroInfo ? join(work, 'body.mp4') : final;
    await mixFrameAudio({
      silentVideo: silent,
      wav,
      bgmPath: bgm ? stagedAudio.get(bgm.assetId) : null,
      sfxInputs,
      audioPlan,
      timing,
      outPath: bodyOut,
      tools: settings.tools,
      work,
      env,
      signal,
    });
    if (outroInfo) {
      await appendFrameOutro({
        bodyPath: bodyOut,
        outroPath: stagedOutro,
        outroInfo,
        renderer: props.renderer,
        timing,
        outPath: final,
        tools: settings.tools,
        work,
        env,
        signal,
      });
      await rm(bodyOut, { force: true });
    }
    const probeTiming = outroInfo
      ? { ...timing, totalFrames: timing.totalFrames + outroInfo.outroFrames }
      : timing;
    const probe = await probeOutput(probeTiming);
    await writeFile(join(work, 'media.json'), json({
      ...probe,
      bodyFrames: timing.totalFrames,
      bodyDurationSeconds: timing.totalFrames / props.renderer.fps,
      outroFrames: outroInfo?.outroFrames ?? 0,
      outroApplied: Boolean(outroInfo),
      outroAssetId: outroInfo ? (repoOutroId ?? outro?.assetId) : null,
      audioMix: audioPlan,
    }));
    await rm(frameMediaDir, { recursive: true, force: true });
  } else {
    const body = outroInfo ? join(work, 'body.mp4') : final;
    await runProcess(settings.tools.ffmpegBin, ['-nostdin', '-v', 'error', '-i', silent, '-i', wav,
      '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-movflags', '+faststart', body],
    { cwd: work, env, signal, label: 'Mux narrated MP4' });
    let probeTiming = timing;
    if (outroInfo) {
      await appendFrameOutro({ bodyPath: body, outroPath: stagedOutro, outroInfo, renderer: props.renderer,
        timing, outPath: final, tools: settings.tools, work, env, signal });
      probeTiming = { ...timing, totalFrames: timing.totalFrames + outroInfo.outroFrames };
      await rm(body);
      await rm(stagedOutro);
    }
    const probe = await probeOutput(probeTiming);
    await writeFile(join(work, 'media.json'), json({
      ...probe,
      ...(outroInfo && { outroApplied: true, outroFrames: outroInfo.outroFrames, outroAssetId: repoOutroId,
        bodyFrames: timing.totalFrames, bodyDurationSeconds: timing.totalFrames / props.renderer.fps }),
    }));
  }
  await rm(serve, { recursive: true });
  await rm(silent);
  await rm(input);
}
