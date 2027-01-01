import { rendererContractFor } from './render.mjs';
import { stat } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { regularFile, resolveExecutable, runProcess } from '../../adapters/process.mjs';
import { CliError } from '../cli-v1.mjs';
import { secretEnvNames } from '../../config/index.mjs';
import { hashFile } from './store.mjs';
import { voiceRuntime } from './voice.mjs';
import { validate } from '../../contracts/index.mjs';
import { DEFAULT_AUDIO_RULES } from '../../../runtime/frame-timeline.mjs';
import { probeFrameAudio } from './frame-audio.mjs';
import { resolveChibiProfile } from './chibi-profile.mjs';
import { brandLogo } from './brand-profile.mjs';
import { pinnedOverlayLayout, prepareOverlayLayout } from './overlay-layout.mjs';
import { validateContentModeOptions } from '../content-modes.mjs';

export const MAX_BACKGROUND_MUSIC_BYTES = 8_000_000;

export const ADS_DEFAULT_PROFILE_ID = 'ads-default';

export const baseline = {
  model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
  revision: '61b85e3d937fbbacb387714180e8182823512523',
};

export function isAdsTemplate(template) {
  return template?.manifest?.outputSchema === 'ads-plan/v1'
    || template?.manifest?.renderer?.composition === 'ads-video';
}

export function deriveAdsDefaultProfile(config, language = 'vi') {
  const profiles = config?.tts?.profiles ?? {};
  const explicit = profiles[ADS_DEFAULT_PROFILE_ID];
  if (explicit && explicit.engine === 'vieneu' && explicit.language === language) {
    return explicit;
  }
  const langDefaultId = config?.tts?.defaultProfileByLanguage?.[language];
  const base = (langDefaultId && profiles[langDefaultId])
    || Object.values(profiles).find((item) => item?.engine === 'vieneu' && item?.language === language);
  if (!base || base.engine !== 'vieneu' || base.language !== language) return undefined;
  return {
    ...base,
    voice: { kind: 'model-default' },
  };
}

export function resolveVoiceProfile(config, template, { voiceProfile, language = 'vi' } = {}) {
  const profiles = config?.tts?.profiles ?? {};
  const ads = isAdsTemplate(template);
  if (voiceProfile) {
    const explicit = profiles[voiceProfile];
    if (explicit) return { profileId: voiceProfile, profile: explicit };
    if (ads && voiceProfile === ADS_DEFAULT_PROFILE_ID) {
      const derived = deriveAdsDefaultProfile(config, language);
      if (derived) return { profileId: ADS_DEFAULT_PROFILE_ID, profile: derived };
    }
    throw new CliError('invalid_arguments', `Unknown voice profile: ${voiceProfile}`, {
      exitCode: 2,
      retryable: false,
      details: { stage: 'preflight', voiceProfile },
    });
  }
  if (ads) {
    const modeDefaultId = config?.tts?.defaultProfileByMode?.ads ?? ADS_DEFAULT_PROFILE_ID;
    if (profiles[modeDefaultId]) {
      return { profileId: modeDefaultId, profile: profiles[modeDefaultId] };
    }
    if (modeDefaultId === ADS_DEFAULT_PROFILE_ID) {
      const derived = deriveAdsDefaultProfile(config, language);
      if (derived) return { profileId: ADS_DEFAULT_PROFILE_ID, profile: derived };
    }
    throw new Error(`Configure a VieNeu voice profile for narration language ${language}`);
  }
  const profileId = config?.tts?.defaultProfileByLanguage?.[language];
  const profile = profileId ? profiles[profileId] : undefined;
  if (!profile) {
    throw new Error(`Configure a VieNeu voice profile for narration language ${language}`);
  }
  return { profileId, profile };
}

export function resolveModelRevision(profile) {
  return profile?.modelRevision ?? (profile?.model === baseline.model ? baseline.revision : undefined);
}

const PUBLISH_META_KEYS = new Set([
  'schemaVersion',
  'title',
  'description',
  'hashtags',
  'coverTimeSeconds',
  'byPlatform',
]);

function normalizePublishMetaOverrides(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CliError('invalid_arguments', 'publishMeta must be a JSON object', {
      exitCode: 2,
      retryable: false,
    });
  }
  const clean = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!PUBLISH_META_KEYS.has(key)) {
      throw new CliError('invalid_arguments', `Unknown publishMeta property: ${key}`, {
        exitCode: 2,
        retryable: false,
      });
    }
    if (key === 'schemaVersion') {
      if (value !== 1) {
        throw new CliError('invalid_arguments', 'publishMeta.schemaVersion must be 1', {
          exitCode: 2,
          retryable: false,
        });
      }
      continue;
    }
    if (value !== undefined) clean[key] = value;
  }
  return Object.keys(clean).length ? clean : undefined;
}

export function mediaEnv(config, ai = config.ai) {
  const env = { ...config.env };
  // `ai` can come from an older run, with names the config no longer has.
  const tokenKeys = [
    ...secretEnvNames(config), ai?.tokenEnv, ...(ai?.candidates ?? []).map((profile) => profile.tokenEnv),
  ];
  for (const key of tokenKeys) {
    if (key) delete env[key];
  }
  return env;
}

/** Validate video settings. A bad `overlayLayout` has its own code and names the field. */
export function validateVideoSettings(value, location = 'video-settings/v1') {
  try {
    return validate('video-settings/v1', value, location);
  } catch (error) {
    const fields = (error.issues ?? []).map(({ instancePath, params }) => {
      const property = params.missingProperty ?? params.additionalProperty;
      return `${instancePath}${property ? `/${property}` : ''}`;
    });
    // An unknown key such as overlayLayoutX is an error of the settings object, not of overlayLayout.
    if (!fields.length || !fields.every((field) => /^\/overlayLayout(?:\/|$)/u.test(field))) throw error;
    throw new CliError('overlay_layout_invalid', error.message, {
      exitCode: 2, retryable: false, details: { field: fields[0].slice(1).replaceAll('/', '.') },
    });
  }
}

export async function preflight(config, template, { voiceProfile, voiceRef, chibiProfile, pinnedChibiProfile, musicFile, pinnedMusic, pinnedOverlayLayout: pinnedOverlay, brand, videoSettings, output, publishMeta, language = 'vi', captionsDisabled = false, voiceOnly = false, signal } = {}) {
  if (!template.manifest.renderer) throw new Error('Template does not support video');
  const preferences = validateVideoSettings(videoSettings ?? {});
  // Without the field a run keeps its pinned position; `{}` goes back to the defaults.
  const overlay = preferences.overlayLayout === undefined ? pinnedOverlayLayout(template, pinnedOverlay, { brandLogo: brandLogo(brand) })
    : prepareOverlayLayout(template, preferences.overlayLayout, { brandLogo: brandLogo(brand) });
  const explicitContentMode = preferences.contentMode !== undefined ? preferences.contentMode : undefined;
  const contentModeConfig = validateContentModeOptions({
    contentMode: preferences.contentMode,
    targetMinutes: preferences.targetMinutes,
    maxEpisodes: preferences.maxEpisodes,
    durationPolicy: preferences.durationPolicy,
  });
  const { width, height, fps } = preferences;
  const geometry = { ...(width && { width, height }), ...(fps && { fps }) };
  if (Object.keys(geometry).length && template.manifest.renderer.composition !== 'editorial-slides') {
    throw new CliError('invalid_arguments', 'Video size and FPS overrides are available for Slide templates', { exitCode: 2, retryable: false });
  }
  const mixedProfile = preferences.mixedProfile && preferences.mixedProfile !== 'auto' ? preferences.mixedProfile : undefined;
  if (mixedProfile && template.manifest.slideStyle !== 'mixed-a') {
    throw new CliError('invalid_arguments', 'The mixed content profile is available for the Mixed A slide template', { exitCode: 2, retryable: false });
  }
  let presenter;
  const { character, presenter: libraryPresenter } = template.frameLibrary ?? {};
  if (chibiProfile) {
    if (template.frameLibrary && !character && typeof template.frameLibrary.presenterZone !== 'object') {
      throw new CliError('chibi_unsupported_for_pack',
        `Frame library pack ${template.manifest.id} declares no presenter zone, so a Chibi profile cannot be drawn on it`,
        { exitCode: 3, retryable: false, details: { template: template.manifest.id, reason: 'chibi_unsupported_for_pack' } });
    }
    const libraryChibi = libraryPresenter && template.presentation?.chibi;
    if (!character && !libraryChibi && !template.manifest.renderer.chibi) {
      throw new CliError('invalid_arguments', 'Enable Chibi on a supported template to select a Chibi profile', { exitCode: 2, retryable: false });
    }
    presenter = await resolveChibiProfile(config, chibiProfile, { rig: character?.rig });
  } else if (character && !pinnedChibiProfile) {
    presenter = await resolveChibiProfile(config, character.profile, { rig: character.rig });
  }
  const { profileId, profile } = resolveVoiceProfile(config, template, { voiceProfile, language });
  if (profile.engine !== 'vieneu' || profile.language !== language) {
    throw new Error(`Configure a VieNeu voice profile for narration language ${language}`);
  }
  const showSlideCaptions = template.manifest.renderer.composition === 'editorial-slides'
    && ['segment', 'word'].includes(preferences.captions);
  const captions = captionsDisabled && !showSlideCaptions ? { mode: 'disabled', language } : {
    ...(config.captions ?? { mode: 'segment', language }),
    ...(preferences.captions && { mode: preferences.captions }),
  };
  if (captions.mode !== 'disabled' && captions.language !== language) {
    throw new Error(`Caption language ${captions.language} is unavailable for narration language ${language}`);
  }
  if (captions.mode === 'word' && (!captions.modelPath || !config.tools.whisperBin)) {
    throw new CliError('invalid_arguments', 'captions.modelPath and tools.whisperBin are required for word captions', { exitCode: 2, retryable: false });
  }
  const publishMetaOverrides = normalizePublishMetaOverrides(publishMeta);

  const env = mediaEnv(config);
  // Precedence: --voice-ref overrides the selected profile's voice mode for this run.
  const voice = voiceRef ? { kind: 'reference', audioPath: resolve(config.cwd, voiceRef) } : profile.voice;
  // Missing reference audio only fails preflight when the effective voice mode requires a reference file.
  const reference = voice.kind === 'reference' ? await regularFile(voice.audioPath) : undefined;
  const modelRevision = resolveModelRevision(profile);
  if (!modelRevision) throw new Error('tts modelRevision is required for a custom VieNeu model');
  const tools = {};
  for (const key of ['ffmpegBin', 'ffprobeBin', 'browserBin', 'whisperBin']) {
    if ((key === 'whisperBin' && captions.mode !== 'word') || (key === 'browserBin' && voiceOnly)) continue;
    if (config.tools[key]) tools[key] = await resolveExecutable(config.tools[key], env);
  }
  if (!voiceOnly) tools.browserBin ??= await findBrowser(env);
  const ffmpegHash = await hashFile(tools.ffmpegBin, signal);
  if (reference) {
    if ((await stat(reference)).size > 64_000_000) throw new Error('Voice reference exceeds 64 MB');
    const { stdout } = await runProcess(tools.ffprobeBin, ['-v', 'error', '-select_streams', 'a:0',
      '-show_entries', 'stream=index', '-of', 'csv=p=0', reference], { env, signal, label: 'Voice reference probe' });
    if (!stdout.trim()) throw new Error('Voice reference has no audio stream');
  }

  let music;
  const volume = preferences.musicVolume === undefined ? (pinnedMusic?.volume ?? DEFAULT_AUDIO_RULES.bgmBaseVolume)
    : preferences.musicVolume / 100;
  if (musicFile) {
    const file = await regularFile(resolve(config.cwd, musicFile));
    const extension = extname(file).toLowerCase();
    if (!['.mp3', '.wav'].includes(extension) || (await stat(file)).size > MAX_BACKGROUND_MUSIC_BYTES) {
      throw new CliError('invalid_arguments', 'Background music requires MP3 or WAV audio up to 8 MB', { exitCode: 2 });
    }
    await probeFrameAudio(file, tools, { env, signal });
    music = { file, extension, hash: await hashFile(file, signal), volume };
  }
  const pythonBin = await resolveExecutable(profile.pythonBin, env);
  const selected = {
    backend: 'onnx', device: 'cpu', precision: 'int8', ...profile,
    profileId,
    voice: voice.kind === 'reference' ? { kind: 'reference' } : voice,
    ...(voiceRef ? { voiceRefOverride: true } : {}),
    pythonBin, modelRevision, tempo: preferences.tempo ?? profile.tempo ?? 1,
    ...(preferences.lufs !== undefined && { lufs: preferences.lufs }),
  };
  if (!preferences.rawNarration && ['sentencePauseMs', 'clausePauseMs', 'minChunkWords'].some((key) => key in preferences)) {
    selected.pauses = {
      sentence: preferences.sentencePauseMs ?? 220,
      clause: preferences.clausePauseMs ?? 110,
      minWords: preferences.minChunkWords ?? 3,
    };
  }
  selected.engineVersion = await voiceRuntime(selected, env, signal);
  const destination = output === undefined ? undefined : resolve(config.cwd, output);
  if (destination && !destination.toLowerCase().endsWith('.mp4')) throw new Error('--output must be an MP4 path');

  return {
    reference, referenceHash: reference && await hashFile(reference, signal),
    presenter,
    music,
    ...(mixedProfile && { mixedProfile }),
    contentMode: contentModeConfig.contentMode,
    ...(explicitContentMode !== undefined && { explicitContentMode }),
    ...(contentModeConfig.targetMinutes !== undefined && { targetMinutes: contentModeConfig.targetMinutes }),
    ...(contentModeConfig.maxEpisodes !== undefined && { maxEpisodes: contentModeConfig.maxEpisodes }),
    ...(contentModeConfig.durationPolicy !== undefined && { durationPolicy: contentModeConfig.durationPolicy }),
    settings: {
      ...(!musicFile && pinnedMusic && { backgroundMusic: { ...pinnedMusic, volume } }),
      ...(!chibiProfile && pinnedChibiProfile && { chibiProfile: pinnedChibiProfile }),
      contentMode: contentModeConfig.contentMode,
      ...(explicitContentMode !== undefined && { explicitContentMode }),
      ...(contentModeConfig.targetMinutes !== undefined && { targetMinutes: contentModeConfig.targetMinutes }),
      ...(contentModeConfig.durationPolicy !== undefined && { durationPolicy: contentModeConfig.durationPolicy }),
      profile: selected,
      renderer: template.manifest.renderer.composition,
      rendererContract: rendererContractFor(template),
      outputSchema: template.manifest.outputSchema,
      ...(Object.keys(geometry).length && { geometry }),
      ...(overlay.layout && { overlayLayout: overlay.layout }),
      // The resolved positions and warnings `data.overlayLayout` reports; not part of any checkpoint key.
      ...(overlay.report && { overlayReport: overlay.report }),
      ...(showSlideCaptions && { showSlideCaptions }),
      // How many browser tabs draw frames. It changes render speed only, so it is not part of any checkpoint key.
      ...(preferences.renderConcurrency !== undefined && { renderConcurrency: preferences.renderConcurrency }),
      captions: captions.mode === 'word' ? { ...captions, modelPath: await regularFile(captions.modelPath),
        modelHash: await hashFile(captions.modelPath, signal), alignerHash: await hashFile(tools.whisperBin, signal) }
        : { mode: captions.mode, language: captions.language },
      style: {
        background: '#163453',
        accent: '#89ead1',
        ...(preferences.brandLabel !== undefined && { brandLabel: preferences.brandLabel }),
        ...(template.framePack?.config?.palette ?? template.manifest.renderer?.frame?.palette ?? {}),
        ...config.render,
      },
      tools, ffmpegHash, cacheDir: config.paths.cacheDir, outputDir: config.paths.outputDir,
      ...(destination && { destination }),
      ...(publishMetaOverrides && { publishMeta: publishMetaOverrides }),
    },
  };
}

export async function findBrowser(env) {
  const names = ['chromium', 'chromium-browser', 'google-chrome', 'chrome-headless-shell'];
  if (process.platform === 'darwin') names.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  for (const name of names) {
    const executable = await resolveExecutable(name, env).catch(() => null);
    if (executable) return executable;
  }
  throw new Error('Configure tools.browserBin or install Chromium on PATH');
}
