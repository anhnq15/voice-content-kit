import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateTemplatePlan } from '../template.mjs';
import { resolveAdsPlan } from './ads-pack.mjs';
import { appendFrameOutro, buildFrameAudioPlan, mixBackgroundMusic, mixFrameAudio, outroResample, probeFrameAudio, probeOutroVideo } from './frame-audio.mjs';
import { frameLibrarySound, renderFrameLibrary } from './frame-library.mjs';
import { FRAME_AVATAR_EXTENSIONS, resolveFrameScenes } from './frame-pack.mjs';
import { resolveTourScenes } from './tour-pack.mjs';
import { frameAiRender } from './frame-ai.mjs';
import { runProcess } from '../../adapters/process.mjs';
import { CliError } from '../cli-v1.mjs';
import { stageStyleFonts } from '../style-fonts.mjs';
import { brandLogo, frameBranding, resolveBranding } from './brand-profile.mjs';
import { captionObstacles, logoCorner, placeLogo } from './brand-layout.mjs';
import { overlayForRender, resolveOverlayLayout, templateOverlayMode, withBrandLogo } from './overlay-layout.mjs';
import { PRESENTER_ZONE } from './presenter-zone.mjs';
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
const repoCaptionSource = new URL('../../../runtime/repo-caption.mjs', import.meta.url);
const timelineSource = new URL('../../../runtime/legacy-timeline.mjs', import.meta.url);
const presenterSources = [new URL('../../../runtime/presenter.jsx', import.meta.url), new URL('../../../runtime/tour-presenter.mjs', import.meta.url)];
const slideSources = [new URL('../../../runtime/slide-flow.jsx', import.meta.url), timelineSource, ...presenterSources];
const legacyDir = new URL('../../../runtime/legacy/', import.meta.url);
const tourSources = [new URL('../../../runtime/tour-camera.mjs', import.meta.url), new URL('./tour-pack.mjs', import.meta.url),
  new URL('../../../runtime/tour-design/ds.css', import.meta.url), new URL('./tour-design.mjs', import.meta.url), new URL('./tour-colors.mjs', import.meta.url),
  new URL('../../../runtime/legacy-tour.jsx', import.meta.url), timelineSource, ...presenterSources];

/** Every file of the ported legacy presentation layer, in a stable order. */
async function legacySources() {
  const entries = await readdir(legacyDir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile())
    .map((entry) => new URL(relative(fileURLToPath(legacyDir), join(entry.parentPath ?? entry.path, entry.name)).split(sep).join('/'), legacyDir))
    .sort((a, b) => (a.href < b.href ? -1 : 1));
}
const frameSources = [
  ...presenterSources,
  new URL('../../../runtime/frame-timeline.mjs', import.meta.url),
  new URL('./frame-pack.mjs', import.meta.url),
  new URL('./overlay-layout.mjs', import.meta.url),
  new URL('./frame-audio.mjs', import.meta.url),
  new URL('./frame-library.mjs', import.meta.url),
  new URL('../../../runtime/frame-library-clock.js', import.meta.url),
  new URL('./frame-ai.mjs', import.meta.url),
  new URL('./frame-layout-audit.mjs', import.meta.url),
  new URL('./tour-design.mjs', import.meta.url),
  new URL('./chibi-ad-content.mjs', import.meta.url),
];
// Every composition shows a brand and can get an outro.
const brandSources = ['./brand-profile.mjs', './brand-layout.mjs', './frame-audio.mjs'].map((name) => new URL(name, import.meta.url));
// The slides and the overlays of Tour and Frame draw with a visual style.
const styleSources = ['visual-style.mjs', 'styles/classic/visual-style.json'].map((name) => new URL(`../../../runtime/${name}`, import.meta.url));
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
 *   editorial-slides 1  kit slide layouts
 *   editorial-slides 2  the legacy SlideVideo (runtime/legacy/slide) with the legacy plan fields
 *   frame 1  pack pages; repo-frame slide storyboards drawn as repo-page panels
 *   frame 2  repo-frame and frame-ai plans drawn by per-frame AI pages, seeked GSAP timelines,
 *            Chibi in the presenter zone pointing at measured page elements
 */
export const RENDERER_CONTRACTS = Object.freeze({ 'editorial-slides': 2, 'html-tour': 2, frame: 2, 'ads-video': 1 });

/** The contract a template's plans are written for. */
export function rendererContractFor(template) {
  const { composition } = template.manifest.renderer;
  if (composition === 'html-tour' && template.manifest.outputSchema !== 'tour-plan/v1') return 1;
  if (composition === 'frame' && template.manifest.outputSchema !== 'frame-plan/v1') return 1;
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

export async function renderInputs(plan, template, wav, timing, captions, profile, geometry, chibiImages, style, overlayLayout, brand, visualStyle) {
  const renderer = { ...template.manifest.renderer, ...geometry };
  if (renderer?.kind !== 'remotion' || !Object.hasOwn(entries, renderer.composition)
    || ![renderer.width, renderer.height].every((n) => Number.isInteger(n) && n >= 2 && n <= 3840 && n % 2 === 0)
    || !Number.isInteger(renderer.fps) || renderer.fps < 1 || renderer.fps > 60) {
    throw new Error('Unsupported Remotion renderer or dimensions');
  }
  validateTemplatePlan(template, plan, 'render plan');
  const measure = async () => {
    const timeline = verifyTimeline(plan, timing, renderer.fps, await audioSamples(wav));
    verifyCaptions(captions, timeline, profile);
    return timeline;
  };
  const resolved = resolveBranding({ template, plan, renderer, brand, style, visualStyle: visualStyle?.tokens });
  const branded = resolved.branded && renderer.composition === 'frame' ? frameBranding(resolved) : null;
  // frame-ai pages are prepared against the timeline; every other template reports a missing asset first.
  let measured = template.frameAi ? await measure() : null;
  const frameAi = template.frameAi
    ? await frameAiRender(plan, template, renderer, style, { timing: measured, cues: captions.cues, chibiImages, branded })
    : null;
  const tour = template.tourPages ? resolveTourScenes(plan, template, 'render plan', { preparePages: true }) : null;
  const frame = template.framePack ? resolveFrameScenes(plan, template, 'render plan', { preparePages: true, branded })
    : frameAi;
  let logo = null;
  if (frame) {
    const mode = withBrandLogo(templateOverlayMode(template, { plan }), brandLogo(brand));
    frame.frameConfig.overlay = overlayForRender(mode, overlayLayout);
    logo = { ...frame.frameConfig.overlay.logo, source: 'default', ...resolveOverlayLayout(mode, overlayLayout).logo };
    if (logo.source === 'auto' && mode.autoContentBottom !== null && logo.y < mode.autoContentBottom) logo.warning = 'logo_over_content';
  } else if (resolved.logo) {
    // Slides and generated Tours are laid out for 1080x1920 whatever the output size is.
    const height = template.tourPages && !template.tourTargets ? Math.round(renderer.height * 1080 / renderer.width) : 1920;
    logo = resolved.logo.source === 'template' ? { ...logoCorner(height), source: 'default' } : { ...placeLogo(captionObstacles({
      composition: renderer.composition, generatedTour: Boolean(template.tourTargets), chibi: Boolean(renderer.chibi), height,
    }), { height }), source: 'auto' };
  }
  const ads = template.adsPack ? resolveAdsPlan(plan, template, 'render plan') : null;
  const assets = { ...ads?.assets };
  if (!ads) {
    const imageIds = new Set(Object.values(renderer.chibi ?? {}));
    for (const image of [resolved.background, resolved.logo]) {
      if (image?.source === 'template') imageIds.add(image.assetId);
      else if (image) assets[image.assetId] = `kit-assets/brand-${image.assetId.slice(6)}.${image.entry.format}`;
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
  measured ??= await measure();
  const planAudio = template.frameLibrary && !template.frameAi && frame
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
    ...(renderer.composition === 'editorial-slides' && { ...legacySlideProps(plan), captions: profile.mode !== 'disabled' }),
    ...(tour && { ...tour, camera: tour.camera ?? plan.camera }),
    ...((template.tourTargets || template.tourPages || (['editorial-slides', 'frame'].includes(renderer.composition) && renderer.chibi))
      && { presenterZone: PRESENTER_ZONE }),
    // Apart from `style` (label and presenter colors) and `visualStyle` (the kind of slides).
    ...(visualStyle && { styleTokens: visualStyle.tokens }),
    brandResult: { resolved, logo: resolved.logo && logo },
    ...(template.tourTargets && { generatedTour: true, ...legacyTourProps(plan, renderer, assets, style) }),
    // Frame reads its branding from frameConfig. The others read this in a branded run.
    ...(resolved.branded && !frame && !ads && { branding: {
      branded: true, label: resolved.label ?? '',
      ...(resolved.logo && { avatar: assets[resolved.logo.assetId], logo: { x: logo.x, y: logo.y } }),
      ...(resolved.background && { background: assets[resolved.background.assetId] }),
    } }),
    ...(frame && { ...frame, audioPlan, sfxAssetIds: [...new Set(audioPlan.sfx.map(({ assetId }) => assetId))] }),
    ...(template.frameLibrary && !template.frameAi && renderFrameLibrary(template, frame.scenes, measured, captions.cues, chibiImages)),
    ...(ads && { ads: ads.ads }),
  };
}

/**
 * Props of the legacy HtmlTour layer, named as in legacy contents.tour.generated.json:
 * branding (watermark label and avatar), topics (chip rail), repoLabels and browserIntro.
 */
function legacyTourProps(plan, renderer, assets, style) {
  const card = renderer.repoCard;
  return {
    ...(card && { branding: { label: style?.brandLabel ?? card.label, avatar: assets[card.avatarAssetId] } }),
    topics: plan.metadata.hashtags.map((tag) => tag.replace(/^#/u, '')),
    ...(plan.repoLabels && { repoLabels: plan.repoLabels }),
    ...(plan.browserIntro && { browserIntro: plan.browserIntro }),
  };
}

/** Plan fields the legacy SlideVideo reads besides the scenes (runtime/legacy/slide/adapter.mjs). */
function legacySlideProps(plan) {
  return {
    metadata: plan.metadata,
    ...(plan.hero && { hero: plan.hero }),
    ...(plan.browserIntro && { browserIntro: plan.browserIntro }),
  };
}

/** Narration over the body and the outro's own sound over the end card, on a video that already holds both. */
async function muxWithOutroAudio({ video, wav, outroPath, outroInfo, timing, output, tools, work, env, signal }) {
  const { sampleRate, totalSamples: bodySamples, fps } = timing;
  const totalSamples = Math.round((timing.totalFrames + outroInfo.outroFrames) * sampleRate / fps);
  const outroSamples = totalSamples - bodySamples;
  const segment = (input, samples, label, resample = `aresample=${sampleRate}`) =>
    `[${input}:a]${resample},aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_len=${samples},atrim=end_sample=${samples},asetpts=N/SR/TB[${label}]`;
  await runProcess(tools.ffmpegBin, ['-nostdin', '-v', 'error', '-y', '-i', video, '-i', wav,
    ...(outroInfo.hasAudio ? ['-i', outroPath] : ['-f', 'lavfi', '-i', `anullsrc=r=${sampleRate}:cl=stereo`]),
    '-filter_complex', [segment(1, bodySamples, 'a0'), segment(2, outroSamples, 'a1', outroResample(sampleRate, outroInfo)), '[a0][a1]concat=n=2:v=0:a=1[a]'].join(';'),
    '-map', '0:v:0', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', String(sampleRate),
    '-movflags', '+faststart', output], { cwd: work, env, signal, label: 'Mux Tour narration and end card' });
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
  const legacy = ['html-tour', 'editorial-slides', 'frame'].includes(composition) ? [...await legacySources(), ...styleSources] : [];
  const sources = [entries[composition], repoCaptionSource, ...brandSources, ...extra, ...legacy];
  if (backgroundMusic && composition !== 'frame') {
    sources.push(new URL('../../../runtime/frame-timeline.mjs', import.meta.url));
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

/** Write the outro a resolved brand names into `destDir`: the file of the run, or the template's verified asset. */
export async function stageOutro(template, outro, destDir) {
  if (outro.source === 'template') return stageVerifiedAsset(template, outro.assetId, destDir);
  const dest = join(destDir, 'brand-outro.mp4');
  await writeFile(dest, outro.entry.data);
  return dest;
}

export async function buildRender({ plan, template, wav, timing, captions, chibiImages, musicPath, settings, brand, visualStyle, work, env, signal, version }) {
  const { files, outro: _frameOutro, brandResult, bgm, sfxAssetIds, audioPlan, ...props } = await renderInputs(
    plan, template, wav, timing, captions, settings.captions, settings.geometry, chibiImages, settings.style, settings.overlayLayout, brand, visualStyle,
  );
  const isFrame = props.renderer.composition === 'frame';
  const { resolved, logo: drawnLogo } = brandResult;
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
  }
  if (resolved.outro.source !== 'none') {
    stagedOutro = await stageOutro(template, resolved.outro, frameMediaDir ?? work);
    outroInfo = await probeOutroVideo(stagedOutro, props.renderer, settings.tools, { env, signal });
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
    if (id.startsWith('brand:')) {
      await writeFile(join(serve, 'public', file), resolved[id.slice(6)].entry.data);
      continue;
    }
    const data = template.files.get(template.assets[id]);
    if (sha256(data) !== template.hashes[template.assets[id]]) throw new Error(`Template asset changed: ${id}`);
    await writeFile(join(serve, 'public', file), data);
  }
  if (visualStyle) props.styleFonts = await stageStyleFonts(visualStyle.tokens, join(serve, 'public'));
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

  // What a branded run reports about its video (`data.brand`).
  const brandMedia = resolved.branded && { brand: {
    // A template that takes no label keeps the one of the profile in the report, next to brand_not_applied.
    label: (resolved.support.label ? undefined : brand.label) ?? resolved.label ?? '',
    logo: drawnLogo && { x: drawnLogo.x, y: drawnLogo.y, source: drawnLogo.source },
    outro: outroInfo
      ? { source: resolved.outro.source, seconds: Number((outroInfo.outroFrames / props.renderer.fps).toFixed(3)), hasAudio: outroInfo.hasAudio }
      : { source: 'none' },
    warnings: [...resolved.warnings, ...(drawnLogo?.warning ? [drawnLogo.warning] : [])],
  } };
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
  // A generated Tour and the slides draw their end card (outro video + EndCardCTA) inside the composition,
  // as legacy HtmlTour and SlideVideo did.
  const endCardInside = Boolean((props.generatedTour || props.renderer.composition === 'editorial-slides') && outroInfo);
  if (endCardInside) {
    const src = `kit-assets/outro${extname(stagedOutro).toLowerCase()}`;
    await cp(stagedOutro, join(serve, 'public', src));
    props.outro = { src, frames: outroInfo.outroFrames, ...(resolved.branded && { plain: true }) };
  }
  await writeFile(input, json({ ...props, style: settings.style }));
  // The caller's setting wins over the host's CONTENTKIT_RENDER_CONCURRENCY; the worker caps both at the CPU count.
  const renderEnv = settings.renderConcurrency
    ? { ...env, CONTENTKIT_RENDER_CONCURRENCY: String(settings.renderConcurrency) } : env;
  await runProcess(process.execPath, [worker, 'render', serve, input, silent, settings.tools.browserBin], {
    cwd: work, env: renderEnv, signal, label: 'Remotion render', timeout: 3_600_000,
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
      outroAssetId: outroInfo ? resolved.outro.assetId : null,
      audioMix: audioPlan,
      ...brandMedia,
    }));
    await rm(frameMediaDir, { recursive: true, force: true });
  } else {
    const body = outroInfo && !endCardInside ? join(work, 'body.mp4') : final;
    if (endCardInside) {
      await muxWithOutroAudio({ video: silent, wav, outroPath: stagedOutro, outroInfo, timing, output: final,
        tools: settings.tools, work, env, signal });
    } else {
      await runProcess(settings.tools.ffmpegBin, ['-nostdin', '-v', 'error', '-i', silent, '-i', wav,
        '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-movflags', '+faststart', body],
      { cwd: work, env, signal, label: 'Mux narrated MP4' });
    }
    let probeTiming = timing;
    if (endCardInside) {
      probeTiming = { ...timing, totalFrames: timing.totalFrames + outroInfo.outroFrames };
      await rm(stagedOutro);
    } else if (outroInfo) {
      await appendFrameOutro({ bodyPath: body, outroPath: stagedOutro, outroInfo, renderer: props.renderer,
        timing, outPath: final, tools: settings.tools, work, env, signal });
      probeTiming = { ...timing, totalFrames: timing.totalFrames + outroInfo.outroFrames };
      await rm(body);
      await rm(stagedOutro);
    }
    const probe = await probeOutput(probeTiming);
    await writeFile(join(work, 'media.json'), json({
      ...probe,
      ...(outroInfo && { outroApplied: true, outroFrames: outroInfo.outroFrames, outroAssetId: resolved.outro.assetId,
        bodyFrames: timing.totalFrames, bodyDurationSeconds: timing.totalFrames / props.renderer.fps }),
      ...brandMedia,
    }));
  }
  await rm(serve, { recursive: true });
  await rm(silent);
  await rm(input);
}
