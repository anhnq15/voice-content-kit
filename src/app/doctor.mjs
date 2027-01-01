import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deadline, readResponse } from '../adapters/http.mjs';
import { tokenFor } from '../config/index.mjs';
import { listTemplates, resolveTemplate } from '../services/template.mjs';
import { resolveExecutable, regularFile } from '../adapters/process.mjs';
import { ADS_DEFAULT_PROFILE_ID, findBrowser, mediaEnv, resolveModelRevision } from '../services/media/settings.mjs';
import { voiceRuntime } from '../services/media/voice.mjs';
import { checkSkillInstalls } from '../services/trends/skill-install.mjs';

export async function doctor(config, fetchFn = fetch) {
  const checks = [];
  async function check(name, required, operation) {
    try {
      const detail = await operation();
      const entry = { name, state: 'ok', required, ...(detail && { detail }) };
      checks.push(entry);
      return entry;
    } catch (error) {
      const entry = { name, state: 'unavailable', required, detail: error.message };
      checks.push(entry);
      return entry;
    }
  }

  await check('runs', true, async () => {
    await mkdir(config.paths.runsDir, { recursive: true, mode: 0o700 });
    const probe = await mkdtemp(join(config.paths.runsDir, '.doctor-'));
    try {
      await writeFile(join(probe, 'write-probe'), 'ok');
    } finally {
      await rm(probe, { recursive: true, force: true });
    }
  });
  await check('templates', true, async () => {
    const entries = await listTemplates(config);
    for (const { path } of entries) await resolveTemplate(path, { templateRoots: config.paths.templateDirs });
    return `${entries.length} pack(s) validated`;
  });
  await check('gateway', true, async () => {
    const candidates = config.aiRouting?.candidates?.length ? config.aiRouting.candidates : [config.ai];
    async function probeProfile(profile) {
      const token = tokenFor(profile, config.env);
      const wrapper = profile.transport === 'ai-cli-wrapper';
      const endpoint = wrapper && token ? '/v1/catalog' : wrapper ? '/health' : '/v1/models';
      let response;
      try {
        response = await fetchFn(profile.baseUrl + endpoint, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          redirect: 'manual', signal: deadline(undefined, 5000),
        });
      } catch {
        throw new Error('Gateway connection failed');
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Gateway probe returned HTTP ${response.status}`);
      }
      if (wrapper && token) {
        const { entries } = JSON.parse(await readResponse(response.body, 128_000));
        const entry = Array.isArray(entries) && entries.find(({ workspace_id, provider }) =>
          workspace_id === profile.workspaceId && provider === profile.provider);
        if (!entry) throw new Error('Gateway token has no access to the configured workspace/provider');
        if (!['ready', 'configured'].includes(entry.status)) throw new Error('Gateway provider setup is incomplete');
        return `Workspace ${profile.workspaceId}, provider ${profile.provider}`;
      }
      await response.body?.cancel();
      return profile.profileId ?? profile.baseUrl;
    }
    if (candidates.length === 1) return probeProfile(candidates[0]);
    const results = [];
    let okCount = 0;
    for (const profile of candidates) {
      const label = profile.profileId ?? profile.provider ?? 'profile';
      try {
        await probeProfile(profile);
        okCount += 1;
        results.push(`${label}: ok`);
      } catch (error) {
        results.push(`${label}: ${error.message}`);
      }
    }
    if (okCount === 0) throw new Error(results.join('; '));
    const strategy = config.aiRouting?.strategy ?? 'fixed';
    return `${strategy} (${results.join(', ')})`;
  });

  // Only a configuration that ran `trends install-skill` has something to compare.
  const skill = await checkSkillInstalls(config).then((detail) => detail && { detail }, (error) => ({ error }));
  if (skill) {
    await check('trend-skill', false, () => {
      if (skill.error) throw skill.error;
      return skill.detail;
    });
  }

  // Only says whether the credentials are there; they are never sent or shown by this check.
  const { CONTENTKIT_DATAFORSEO_LOGIN: login, CONTENTKIT_DATAFORSEO_PASSWORD: password } = config.env;
  if (login || password || config.trends.adapters.includes('dataforseo')) {
    await check('trends.dataforseo', false, () => {
      if (!login || !password) {
        throw new Error('Not configured: set CONTENTKIT_DATAFORSEO_LOGIN and CONTENTKIT_DATAFORSEO_PASSWORD');
      }
      return 'configured';
    });
  }

  const toolResults = {};
  for (const [key, binary] of Object.entries(config.tools)) {
    toolResults[key] = await check(key, false, () => binary ? resolveExecutable(binary, config.env) : findBrowser(config.env));
  }

  const captionsMode = config.captions?.mode ?? 'segment';
  const captionsLanguage = config.captions?.language ?? 'vi';
  let captionsModelCheck = null;
  if (captionsMode === 'word') {
    captionsModelCheck = await check('captions.modelPath', false, () => {
      if (!config.captions.modelPath) throw new Error('Configure a Whisper model for word captions');
      return regularFile(config.captions.modelPath);
    });
  }

  const envForMedia = mediaEnv(config);
  const voiceProfiles = {};
  const voiceModes = {
    'model-default': { configured: false, ready: false, profiles: [] },
    preset: { configured: false, ready: false, profiles: [] },
    reference: { configured: false, ready: false, profiles: [] },
  };

  for (const [id, profile] of Object.entries(config.tts?.profiles ?? {})) {
    const mode = profile.voice.kind;
    const pythonCheck = await check(`tts.${id}.pythonBin`, false, () => resolveExecutable(profile.pythonBin, config.env));
    let referenceCheck = null;
    if (mode === 'reference') {
      referenceCheck = await check(`tts.${id}.voice.audioPath`, false, async () => {
        const path = profile.voice.audioPath;
        if (!(await stat(path)).isFile()) throw new Error(`Expected a reference audio file: ${path}`);
        await access(path, constants.R_OK);
        return path;
      });
    }
    const modelRevision = resolveModelRevision(profile);
    const runtimeCheck = await check(`tts.${id}.runtime`, false, async () => {
      if (pythonCheck.state !== 'ok') throw new Error('pythonBin unavailable');
      if (!modelRevision) throw new Error('tts modelRevision is required for a custom VieNeu model');
      return voiceRuntime({ ...profile, pythonBin: pythonCheck.detail, modelRevision }, envForMedia, undefined, 15_000);
    });

    const profileReady = pythonCheck.state === 'ok'
      && runtimeCheck.state === 'ok'
      && (mode !== 'reference' || referenceCheck?.state === 'ok');

    voiceProfiles[id] = {
      id,
      engine: profile.engine,
      language: profile.language,
      mode,
      requiresReference: mode === 'reference',
      ready: profileReady,
      pythonBin: { state: pythonCheck.state, ...(pythonCheck.detail && { detail: pythonCheck.detail }) },
      runtime: {
        state: runtimeCheck.state,
        ...(runtimeCheck.state === 'ok' ? { version: runtimeCheck.detail } : {}),
        ...(runtimeCheck.detail && { detail: runtimeCheck.detail }),
      },
      ...(mode === 'reference' && referenceCheck ? {
        reference: { state: referenceCheck.state, ...(referenceCheck.detail && { detail: referenceCheck.detail }) },
      } : {}),
      ...(mode === 'preset' ? { presetName: profile.voice.name } : {}),
    };

    if (voiceModes[mode]) {
      voiceModes[mode].configured = true;
      voiceModes[mode].profiles.push(id);
      if (profileReady) voiceModes[mode].ready = true;
    }
  }

  const ffmpegCheck = toolResults.ffmpegBin ?? { state: 'unavailable', detail: 'ffmpegBin not configured' };
  const ffprobeCheck = toolResults.ffprobeBin ?? { state: 'unavailable', detail: 'ffprobeBin not configured' };
  const browserCheck = toolResults.browserBin ?? { state: 'unavailable', detail: 'browserBin not configured' };
  const whisperCheck = toolResults.whisperBin ?? { state: 'unavailable', detail: 'whisperBin not configured' };

  const adsProfileId = config.tts?.defaultProfileByMode?.ads ?? ADS_DEFAULT_PROFILE_ID;
  const explicitAdsProfile = voiceProfiles[adsProfileId];
  const fallbackLangId = config.tts?.defaultProfileByLanguage?.vi;
  const fallbackProfile = fallbackLangId ? voiceProfiles[fallbackLangId] : Object.values(voiceProfiles)[0];
  const adsDefaultCapability = explicitAdsProfile
    ? { profileId: adsProfileId, derived: false, mode: explicitAdsProfile.mode, ready: explicitAdsProfile.ready }
    : (fallbackProfile
      ? {
        profileId: adsProfileId,
        derived: true,
        mode: 'model-default',
        ready: fallbackProfile.pythonBin?.state === 'ok' && fallbackProfile.runtime?.state === 'ok',
      }
      : { profileId: adsProfileId, derived: true, mode: 'model-default', ready: false });

  const capabilities = {
    voice: {
      ready: Object.values(voiceProfiles).some((item) => item.ready),
      defaultProfiles: { ...(config.tts?.defaultProfileByLanguage ?? {}) },
      ...(config.tts?.defaultProfileByMode ? { defaultProfilesByMode: { ...config.tts.defaultProfileByMode } } : {}),
      adsDefault: adsDefaultCapability,
      profiles: voiceProfiles,
      modes: voiceModes,
    },
    ffmpeg: {
      ready: ffmpegCheck.state === 'ok' && ffprobeCheck.state === 'ok',
      ffmpeg: { state: ffmpegCheck.state, ...(ffmpegCheck.detail && { detail: ffmpegCheck.detail }) },
      ffprobe: { state: ffprobeCheck.state, ...(ffprobeCheck.detail && { detail: ffprobeCheck.detail }) },
    },
    browser: {
      ready: browserCheck.state === 'ok',
      state: browserCheck.state,
      ...(browserCheck.detail && { detail: browserCheck.detail }),
    },
    captions: {
      ready: captionsMode !== 'word' || (whisperCheck.state === 'ok' && captionsModelCheck?.state === 'ok'),
      mode: captionsMode,
      language: captionsLanguage,
      ...(captionsMode === 'word' ? {
        whisper: { state: whisperCheck.state, ...(whisperCheck.detail && { detail: whisperCheck.detail }) },
        model: {
          state: captionsModelCheck?.state ?? 'unavailable',
          ...(captionsModelCheck?.detail && { detail: captionsModelCheck.detail }),
        },
      } : {}),
    },
  };

  return {
    ok: checks.every((item) => !item.required || item.state === 'ok'),
    checks,
    capabilities,
  };
}
