import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { regularFile, resolveExecutable, runProcess } from '../../adapters/process.mjs';
import { hashFile } from './store.mjs';
import { voiceRuntime } from './voice.mjs';

const baseline = {
  model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
  revision: '61b85e3d937fbbacb387714180e8182823512523',
};

export function mediaEnv(config, ai = config.ai) {
  const env = { ...config.env };
  const tokenKeys = [
    config.ai.tokenEnv,
    ai?.tokenEnv,
    ...(ai?.candidates ?? []).map((profile) => profile.tokenEnv),
    ...Object.values(config.aiProfiles ?? {}).map((profile) => profile.tokenEnv),
    config.source.firecrawl?.tokenEnv,
  ];
  for (const key of tokenKeys) {
    if (key) delete env[key];
  }
  return env;
}

export async function preflight(config, template, { voiceRef, output, language = 'vi', signal } = {}) {
  if (!template.manifest.renderer) throw new Error('Template does not support video');
  const profileId = config.tts?.defaultProfileByLanguage[language];
  const profile = config.tts?.profiles[profileId];
  if (!profile || profile.engine !== 'vieneu' || profile.language !== language) {
    throw new Error(`Configure a VieNeu voice profile for narration language ${language}`);
  }
  const captions = config.captions ?? { mode: 'segment', language };
  if (captions.mode !== 'disabled' && captions.language !== language) {
    throw new Error(`Caption language ${captions.language} is unavailable for narration language ${language}`);
  }
  if (captions.mode === 'word' && !captions.modelPath) throw new Error('captions.modelPath is required for word captions');

  const env = mediaEnv(config);
  const voice = voiceRef ? { kind: 'reference', audioPath: resolve(config.cwd, voiceRef) } : profile.voice;
  const reference = voice.kind === 'reference' ? await regularFile(voice.audioPath) : undefined;
  const modelRevision = profile.modelRevision ?? (profile.model === baseline.model ? baseline.revision : undefined);
  if (!modelRevision) throw new Error('tts modelRevision is required for a custom VieNeu model');
  const tools = {};
  for (const key of ['ffmpegBin', 'ffprobeBin', 'browserBin', 'whisperBin']) {
    if (key === 'whisperBin' && captions.mode !== 'word') continue;
    if (config.tools[key]) tools[key] = await resolveExecutable(config.tools[key], env);
  }
  tools.browserBin ??= await findBrowser(env);
  const ffmpegHash = await hashFile(tools.ffmpegBin, signal);
  if (reference) {
    if ((await stat(reference)).size > 64_000_000) throw new Error('Voice reference exceeds 64 MB');
    const { stdout } = await runProcess(tools.ffprobeBin, ['-v', 'error', '-select_streams', 'a:0',
      '-show_entries', 'stream=index', '-of', 'csv=p=0', reference], { env, signal, label: 'Voice reference probe' });
    if (!stdout.trim()) throw new Error('Voice reference has no audio stream');
  }

  const pythonBin = await resolveExecutable(profile.pythonBin, env);
  const selected = { backend: 'onnx', device: 'cpu', precision: 'int8', ...profile,
    voice: voice.kind === 'reference' ? { kind: 'reference' } : voice,
    pythonBin, modelRevision, tempo: profile.tempo ?? 1 };
  selected.engineVersion = await voiceRuntime(selected, env, signal);
  const destination = output === undefined ? undefined : resolve(config.cwd, output);
  if (destination && !destination.toLowerCase().endsWith('.mp4')) throw new Error('--output must be an MP4 path');

  return {
    reference, referenceHash: reference && await hashFile(reference, signal),
    settings: {
      profile: selected,
      captions: captions.mode === 'word' ? { ...captions, modelPath: await regularFile(captions.modelPath),
        modelHash: await hashFile(captions.modelPath, signal), alignerHash: await hashFile(tools.whisperBin, signal) }
        : { mode: captions.mode, language: captions.language },
      style: { background: '#163453', accent: '#89ead1', ...config.render },
      tools, ffmpegHash, cacheDir: config.paths.cacheDir, outputDir: config.paths.outputDir,
      ...(destination && { destination }),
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
