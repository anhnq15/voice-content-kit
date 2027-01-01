import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { resolveExecutable } from '../adapters/process.mjs';
import { atomicWrite, readBounded, sha256 } from '../services/files.mjs';
import { withMediaHostLock } from '../services/host-lock.mjs';
import { withRunLock } from '../services/lock.mjs';
import { styleFontHashes } from '../services/style-fonts.mjs';
import { validateTemplatePlan } from '../services/template.mjs';
import { cleanupRunStaging, publishArtifactV1 } from '../services/media/artifact-v1.mjs';
import { buildCaptions, planDisablesCaptions } from '../services/media/captions.mjs';
import { assertRendererContract, buildRender, renderVersion, stageOutro } from '../services/media/render.mjs';
import { readBrandSnapshot, resolveBranding } from '../services/media/brand-profile.mjs';
import { probeOutroVideo } from '../services/media/frame-audio.mjs';
import { MAX_BACKGROUND_MUSIC_BYTES, mediaEnv } from '../services/media/settings.mjs';
import { checkpoint, hashFile, keyFor, publishVideo } from '../services/media/store.mjs';
import { audioSamples, batchHelper, buildVoice, verifyTimeline } from '../services/media/voice.mjs';
import { SPEECH_NORMALIZER_VERSION } from '../services/media/speech-normalize.mjs';
import { readChibiSnapshot, writeChibiSnapshot } from '../services/media/chibi-profile.mjs';
import { CliError } from '../services/cli-v1.mjs';
import { assertTrendingSource, durationInRange, usesTrendingEditorial } from '../services/trending-editorial.mjs';
import { shortDurationInRange } from '../services/content-modes.mjs';
import { contentBudget, contentDurationInRange, CONTENT_MAX_SECONDS, CONTENT_MIN_SECONDS, renderedDurationRecord } from '../services/content-duration.mjs';
import { episodeDurationBounds, episodeDurationInRange } from '../services/series-store.mjs';

export async function videoState({ settings, reference, referenceHash, presenter, music }, runDir) {
  if (reference) {
    const data = await readBounded(reference, 64_000_000);
    if (sha256(data) !== referenceHash) throw new Error('Voice reference changed during preflight');
    const ext = extname(reference).toLowerCase();
    const name = referenceHash + (/^\.[a-z0-9]{1,10}$/.test(ext) ? ext : '.audio');
    const directory = join(runDir, 'references');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await atomicWrite(join(directory, name), data);
    settings = { ...settings, reference: { name, hash: referenceHash } };
  }
  if (music) {
    const data = await readBounded(music.file, MAX_BACKGROUND_MUSIC_BYTES);
    if (sha256(data) !== music.hash) throw new Error('Background music changed during preflight');
    const name = `music-${music.hash}${music.extension}`;
    const directory = join(runDir, 'references');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await atomicWrite(join(directory, name), data);
    settings = { ...settings, backgroundMusic: { name, hash: music.hash, volume: music.volume } };
  }
  if (presenter) settings = { ...settings, chibiProfile: await writeChibiSnapshot(runDir, presenter) };
  return { state: 'pending', settings };
}

const readJson = async (file, max = 4_000_000) => JSON.parse(await readBounded(file, max));

async function withCapacity(cacheDir, name, work, signal) {
  const slots = join(cacheDir, 'slots');
  await mkdir(slots, { recursive: true });
  return withRunLock(join(slots, name), work, { wait: true, signal });
}

async function loadVideoVoice({ dir, plan, fps, settings, env, ffmpegHash, checkFFmpeg, signal }) {
  const { profile, tools, cacheDir } = settings;
  const reference = settings.reference && join(dir, 'references', settings.reference.name);
  if (reference && await hashFile(reference, signal) !== settings.reference.hash) {
    throw new Error('Run reference snapshot hash mismatch');
  }
  const helperHash = await hashFile(batchHelper, signal);
  // One narration part: everything that shapes its samples, without the plan around it.
  const partCache = {
    dir: join(cacheDir, 'voice'),
    key: (text) => keyFor(['part', 1, SPEECH_NORMALIZER_VERSION, helperHash, ffmpegHash, profile, settings.reference?.hash ?? null,
      settings.voiceRevision ?? null, text]),
  };
  const voiceKey = keyFor([1, SPEECH_NORMALIZER_VERSION, helperHash, ffmpegHash, profile, fps,
    settings.reference?.hash, plan.scenes.map(({ id, narration }) => [id, narration]),
    ...(settings.voiceRevision ? [settings.voiceRevision] : [])]);
  const voiceFiles = ['audio.wav', 'timing.json'];
  const voice = await checkpoint(join(dir, 'media'), 'voice', voiceKey, voiceFiles, async (work) => {
    const cached = await checkpoint(join(cacheDir, 'voice'), 'voice', voiceKey, voiceFiles,
      (stageDir) => withCapacity(cacheDir, 'vieneu', async () => {
        await checkFFmpeg();
        await buildVoice({ plan, fps, profile, tools, reference, work: stageDir, env, signal, partCache });
      }, signal), signal);
    await Promise.all(voiceFiles.map((file) => copyFile(join(cached.dir, file), join(work, file))));
  }, signal);
  const wav = join(voice.dir, 'audio.wav');
  const timing = verifyTimeline(plan, await readJson(join(voice.dir, 'timing.json')), fps, await audioSamples(wav));
  return { voice, voiceKey, wav, timing };
}

function verifyFFmpeg(tools, expected, signal) {
  return async () => {
    if (await hashFile(tools.ffmpegBin, signal) !== expected) {
      throw new Error('Pinned FFmpeg binary changed. Start an explicit render with the new runtime.');
    }
  };
}

/** Frames of the outro a run will get. The pinned record knows the length of a file, a template's outro is probed. */
export async function outroFramesFor(run, artifacts, { template, plan, renderer, tools, env, signal }) {
  const { brand } = run.generation;
  const { outro } = resolveBranding({ template, plan, renderer, brand, style: run.video?.settings.style });
  if (outro.source === 'none') return 0;
  if (outro.source === 'file') return Math.max(1, Math.round(outro.entry.durationSeconds * renderer.fps));
  const stage = await mkdtemp(join(artifacts.runPath(run.id), '.outro-'));
  try {
    const ffprobeBin = await resolveExecutable(tools.ffprobeBin, env); // A draft has the names of the configuration.
    const { outroFrames } = await probeOutroVideo(await stageOutro(template, outro, stage), renderer, { ffprobeBin }, { env, signal });
    return outroFrames;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function measureTrendingVideo(run, artifacts, config, template, plan, signal) {
  return withMediaHostLock({ jobId: run.id, ownerKind: 'render', env: config.env, signal }, async (_lease, activeSignal) => {
    const dir = artifacts.runPath(run.id);
    const { settings } = run.video;
    const env = mediaEnv(config, run.ai);
    const renderer = { ...template.manifest.renderer, ...settings.geometry };
    const { fps } = renderer;
    const ffmpegHash = settings.ffmpegHash ?? await hashFile(settings.tools.ffmpegBin, activeSignal);
    const checkFFmpeg = verifyFFmpeg(settings.tools, ffmpegHash, activeSignal);
    const { timing } = await loadVideoVoice({ dir, plan, fps, settings, env, ffmpegHash, checkFFmpeg, signal: activeSignal });
    const outroFrames = await outroFramesFor(run, artifacts, {
      template, plan, renderer, tools: settings.tools, env, signal: activeSignal,
    });
    return { seconds: (timing.totalFrames + outroFrames) / fps, outroSeconds: outroFrames / fps };
  });
}

export async function resumeVideo(
  run,
  artifacts,
  config,
  { signal, onVideoStage, onBeforeCommit, onAfterCommit, voiceOnly = false, plan: draftPlan, _hostLockHeld = false } = {},
) {
  const execute = async (activeSignal) => {
    const video = run.video;
    const { settings } = video;
    const { tools, cacheDir } = settings;
    const env = mediaEnv(config, run.ai);
    const dir = artifacts.runPath(run.id);
    // Wall-clock time of each stage, kept on the run so slow stages can be found afterwards.
    const timings = { ...(video.timings ?? {}) };
    let timed;
    const stage = async (state) => {
      activeSignal?.throwIfAborted();
      const now = new Date();
      if (timed) {
        timings[timed] = {
          ...timings[timed],
          finishedAt: now.toISOString(),
          seconds: Math.max(0, (now - new Date(timings[timed].startedAt)) / 1000),
        };
      }
      timed = state === 'completed' ? undefined : state;
      if (timed) timings[timed] = { startedAt: now.toISOString() };
      if (!voiceOnly) {
        if (run.schemaVersion === 1) run.schemaVersion = 2;
        video.timings = timings;
        video.state = state;
        await artifacts.save(run);
      }
      onVideoStage?.(state);
    };

    const { template, source, visualStyle } = await artifacts.snapshots(run);
    assertTrendingSource(source, template, true);
    try {
      // `draftPlan` prepares voice and captions for narration that is final before the plan is committed.
      const plan = draftPlan ?? validateTemplatePlan(template, await readJson(join(dir, 'generation', 'plan.json')), 'render plan');
      if (template.frameLibrary && !template.frameAi && usesTrendingEditorial(source, template) && plan.scenes.some(({ layout }) => !layout)) {
        throw new CliError('trending_needs_review', 'Lượt dựng cũ chưa có kịch bản Trending cho mẫu Frame này. Hãy tạo lượt dựng mới.', {
          exitCode: 3,
        });
      }
      assertRendererContract(settings, template);
      const renderer = { ...template.manifest.renderer, ...settings.geometry };
      const { fps, composition } = renderer;
      const captionProfile = !settings.showSlideCaptions && planDisablesCaptions(plan, template)
        ? { mode: 'disabled', language: plan.language }
        : settings.captions;

      const ffmpegHash = settings.ffmpegHash ?? await hashFile(tools.ffmpegBin, activeSignal);
      const checkFFmpeg = verifyFFmpeg(tools, ffmpegHash, activeSignal);

      await stage('voice');
      const { voiceKey, voice, wav, timing } = await loadVideoVoice({
        dir, plan, fps, settings, env, ffmpegHash, checkFFmpeg, signal: activeSignal,
      });
      if (!voiceOnly) {
        video.checkpoints = { ...video.checkpoints, voice };
      }

      await stage('captions');
      const captionKey = keyFor([1, voiceKey, voice.hashes, captionProfile,
        ...((template.tourPages || template.framePack || template.adsPack) && captionProfile.mode === 'segment' ? [plan.scenes.map(({ caption }) => caption)] : [])]);
      const captionFiles = ['captions.json', ...(captionProfile.mode === 'disabled' ? [] : ['captions.srt'])];
      const caption = await checkpoint(join(dir, 'media'), 'captions', captionKey, captionFiles,
        (work) => withCapacity(cacheDir, 'captions', async () => {
          if (captionProfile.mode === 'word'
            && (await hashFile(captionProfile.modelPath, activeSignal) !== captionProfile.modelHash
             || await hashFile(tools.whisperBin, activeSignal) !== captionProfile.alignerHash)) {
            throw new Error('Pinned Whisper model or binary changed. Start an explicit render with the new configuration.');
          }
          if (captionProfile.mode === 'word') await checkFFmpeg();
          await buildCaptions({ plan, wav, timing, profile: captionProfile, tools, work, env, signal: activeSignal });
        }, activeSignal), activeSignal);
      if (voiceOnly) return {
        schemaVersion: 1,
        runId: run.id,
        state: 'voice_prepared',
        ...(settings.voiceRevision && { voiceRevision: settings.voiceRevision }),
        voice: { key: voiceKey, sha256: voice.hashes['audio.wav'], durationSeconds: timing.totalFrames / fps },
        captions: { key: captionKey, mode: captionProfile.mode },
      };
      video.checkpoints = { ...video.checkpoints, voice, captions: caption };
      const captions = await readJson(join(caption.dir, 'captions.json'));
      const chibiImages = settings.chibiProfile && await readChibiSnapshot(dir, settings.chibiProfile);

      const pinnedBrand = run.generation.brand;
      const brand = pinnedBrand && await readBrandSnapshot(dir, pinnedBrand);

      const music = settings.backgroundMusic;
      const musicPath = music && join(dir, 'references', music.name);
      if (music && (!Number.isFinite(music.volume) || music.volume < 0 || music.volume > 1
        || !/^music-[a-f0-9]{64}\.(mp3|wav)$/u.test(music.name)
        || await hashFile(musicPath, activeSignal) !== music.hash)) {
        throw new Error('Run background music snapshot hash mismatch');
      }
      if (run.generation.styleHash && !visualStyle) throw new Error(`Visual style snapshot is missing: ${run.generation.styleId}`);
      await stage('render');
      const version = await renderVersion(composition, { backgroundMusic: Boolean(music) });
      const frameAiPageHashes = run.generation.frameAi?.pages
        ? Object.entries(run.generation.frameAi.pages).sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, rec]) => [id, rec.sha256])
        : [];
      const frameRenderKey = template.framePack
        ? [ffmpegHash, await hashFile(tools.ffprobeBin, activeSignal), await hashFile(tools.browserBin, activeSignal),
          template.framePack.rulesDigest]
        : template.frameAi
          ? [ffmpegHash, await hashFile(tools.ffprobeBin, activeSignal), await hashFile(tools.browserBin, activeSignal),
            frameAiPageHashes, ...(run.presentation ? [run.presentation] : [])]
          : [];
      const renderKey = keyFor([
        version,
        template.hash,
        run.artifacts['plan.json'],
        ...(run.generation.tourPage ? [run.generation.tourPage.sha256] : []),
        captionKey,
        caption.hashes,
        settings.style,
        ...(settings.geometry ? [settings.geometry] : []),
        ...(settings.chibiProfile ? [settings.chibiProfile.hash] : []),
        ...(music ? [music.hash, music.volume] : []),
        ...(brand ? [{ brand: brand.hash }] : []),
        ...(settings.overlayLayout ? [{ overlayLayout: settings.overlayLayout }] : []),
        ...(visualStyle ? [{ visualStyle: [visualStyle.hash, await styleFontHashes(visualStyle.tokens)] }] : []),
        ...frameRenderKey,
      ]);
      const rendered = await checkpoint(join(dir, 'media'), 'render', renderKey, ['video.mp4', 'media.json'],
        (work) => withCapacity(cacheDir, 'remotion-render', async () => {
          await checkFFmpeg();
          await buildRender({ plan, template, wav, timing, captions, chibiImages, musicPath, settings: { ...settings, captions: captionProfile },
            brand, visualStyle, work, env, signal: activeSignal, version });
        }, activeSignal), activeSignal);

      await stage('export');
      await cleanupRunStaging(settings.outputDir, run.id);
      const renderedMedia = await readJson(join(rendered.dir, 'media.json'));
      let publishTiming = timing;
      if (renderedMedia.outroApplied) {
        if (renderedMedia.bodyFrames !== timing.totalFrames
          || !Number.isInteger(renderedMedia.outroFrames) || renderedMedia.outroFrames <= 0) {
          throw new Error('Rendered outro metadata does not match narration timeline');
        }
        publishTiming = { ...timing, totalFrames: timing.totalFrames + renderedMedia.outroFrames };
      }
      const finalDuration = renderedMedia.durationSeconds;
      const effectiveMode = settings.contentMode ?? run.generation?.contentMode ?? 'short';
      const explicitMode = settings.explicitContentMode ?? run.generation?.explicitContentMode;
      const seriesRef = settings.series ?? (run.generation?.series ? {
        seriesId: run.generation.series.seriesId,
        episodeIndex: run.generation.series.episodeIndex,
        episodeTotal: run.generation.series.episodeTotal,
      } : undefined);
      // The policy the run was written under wins over the settings of this render.
      const durationRecord = run.generation?.durationPolicy;
      if ((durationRecord?.policy ?? settings.durationPolicy) === 'content') {
        const applies = durationRecord ? durationRecord.outcome !== 'not_applicable'
          : contentBudget({ template, source, units: null, editorial: usesTrendingEditorial(source, template) }).applies;
        if (!contentDurationInRange(finalDuration, { applies })) {
          throw new CliError('duration_out_of_range',
            `Video đo được ${finalDuration.toFixed(1)} giây (yêu cầu ${applies ? `từ ${CONTENT_MIN_SECONDS} đến` : 'tối đa'} ${CONTENT_MAX_SECONDS} giây). Cần xem lại lời đọc hoặc tốc độ giọng.`, { exitCode: 3 });
        }
      } else if (effectiveMode === 'short_series' && seriesRef) {
        if (!episodeDurationInRange(finalDuration, seriesRef)) {
          const { minSeconds, maxSeconds } = episodeDurationBounds(seriesRef);
          throw new CliError('duration_out_of_range',
            `Tập ${seriesRef.episodeIndex}/${seriesRef.episodeTotal} đo được ${finalDuration.toFixed(1)} giây (yêu cầu từ ${minSeconds} đến ${maxSeconds} giây).`, { exitCode: 3 });
        }
      } else if (effectiveMode !== 'long') {
        if (usesTrendingEditorial(source, template) && !durationInRange(finalDuration)) {
          throw new CliError('trending_needs_review',
            'Video GitHub Trending phải dài từ 150 đến dưới 180 giây. Cần xem lại lời đọc hoặc tốc độ giọng.', { exitCode: 3 });
        }
        if (explicitMode === 'short' && !shortDurationInRange(finalDuration)) {
          throw new CliError('duration_out_of_range',
            `Video chế độ Short đo được ${finalDuration.toFixed(1)} giây (yêu cầu từ 120 đến 180 giây). Cần xem lại lời đọc hoặc tốc độ giọng.`, { exitCode: 3 });
        }
      }
      const published = await publishArtifactV1({
        runId: run.id,
        templateId: template.manifest.id,
        templateVersion: template.manifest.version,
        sourceMp4: join(rendered.dir, 'video.mp4'),
        plan,
        publishMetaOverrides: settings.publishMeta ?? null,
        guidance: run.generation.guidance,
        renderer,
        timing: publishTiming,
        tools,
        exportRoot: settings.outputDir,
        env,
        signal: activeSignal,
        onBeforeCommit,
        onAfterCommit,
        ...(explicitMode !== undefined || seriesRef ? { contentMode: effectiveMode } : {}),
        ...(seriesRef ? { series: seriesRef } : {}),
      });

      const output = settings.destination ?? published.videoPath;
      if (settings.destination) {
        await publishVideo(published.videoPath, settings.destination, published.mp4Sha256, activeSignal);
      }

      if (run.schemaVersion === 1) run.schemaVersion = 2;
      if (durationRecord?.policy === 'content') {
        const speechSeconds = timing.totalFrames / timing.fps;
        run.generation.durationPolicy = renderedDurationRecord(durationRecord, {
          seconds: finalDuration, outroSeconds: Math.max(0, finalDuration - speechSeconds),
        });
      }
      run.artifactId = published.artifactId;
      Object.assign(video, {
        output,
        sha256: published.mp4Sha256,
        media: {
          ...published.media,
          bodyFrames: renderedMedia.bodyFrames,
          bodyDurationSeconds: renderedMedia.bodyDurationSeconds,
          outroFrames: renderedMedia.outroFrames ?? 0,
          outroApplied: Boolean(renderedMedia.outroApplied),
          outroAssetId: renderedMedia.outroAssetId ?? null,
          audioMix: renderedMedia.audioMix,
        },
        artifactId: published.artifactId,
        manifestPath: published.manifestPath,
        publishMetaPath: published.publishMetaPath,
        publishMetaSha256: published.publishMetaSha256,
        checkpoints: { voice, captions: caption, render: rendered },
      });
      // Written with the video, so `data.brand` names a logo and an outro only when they can be seen.
      if (renderedMedia.brand) video.settings.brandReport = renderedMedia.brand;
      delete video.error;
      await stage('completed');
      return run;
    } catch (error) {
      if (voiceOnly) throw error;
      await cleanupRunStaging(settings.outputDir, run.id).catch(() => {});
      video.state = activeSignal?.aborted ? 'cancelled' : 'failed';
      video.error = error.message.slice(0, 4000);
      await artifacts.save(run);
      throw error;
    }
  };

  if (_hostLockHeld) {
    return execute(signal);
  }
  return withMediaHostLock(
    { jobId: run.id, ownerKind: 'render', env: config.env, signal },
    async (_lease, lockedSignal) => execute(lockedSignal),
  );
}
