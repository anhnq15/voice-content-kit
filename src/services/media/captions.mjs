import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runProcess } from '../../adapters/process.mjs';
import { json, readBounded } from '../files.mjs';
import { captionStyleFor, frameCaptionDefaults } from '../../../runtime/frame-timeline.mjs';

export function planDisablesCaptions(plan, template) {
  if (!template.framePack) return plan.captions === false;
  const defaults = frameCaptionDefaults(plan.captions, template.framePack.config.captions);
  return !plan.scenes.some((scene) => captionStyleFor(scene, defaults).enabled);
}

export function verifyCaptions(captions, timing, profile) {
  if (captions?.mode !== profile.mode || captions.language !== profile.language
      || captions.accuracy !== ({ disabled: 'none', segment: 'approximate', word: 'aligned' })[profile.mode]
      || !Array.isArray(captions.cues) || (profile.mode === 'disabled') !== (captions.cues.length === 0)) {
    throw new Error('Caption cues are missing or do not match the caption profile');
  }
  const scenes = new Map(timing.scenes.map((scene) => [scene.sceneId, scene]));
  const covered = new Set();
  let end = 0;
  for (const cue of captions.cues) {
    const scene = scenes.get(cue.sceneId);
    if (!scene || (profile.mode === 'segment' && covered.has(cue.sceneId)) || typeof cue.text !== 'string' || !cue.text.trim()
      || !Number.isInteger(cue.startSample) || !Number.isInteger(cue.endSample)
      || cue.startSample < Math.max(end, scene.startSample) || cue.endSample > scene.endSample
      || cue.endSample <= cue.startSample) throw new Error('Invalid caption cue timing or text');
    end = cue.endSample;
    covered.add(cue.sceneId);
  }
  if (profile.mode !== 'disabled' && covered.size !== scenes.size) throw new Error('Caption cues must cover every scene');
  return captions;
}

function timestamp(sample, sampleRate) {
  const millis = Math.floor(sample * 1000 / sampleRate);
  return [Math.floor(millis / 3_600_000), Math.floor(millis / 60_000) % 60, Math.floor(millis / 1000) % 60]
    .map((value) => String(value).padStart(2, '0')).join(':') + ',' + String(millis % 1000).padStart(3, '0');
}

export async function buildCaptions({ plan, wav, timing, profile, tools, work, env, signal, translations }) {
  if (translations && profile.mode !== 'segment') throw new Error('Translated captions require segment timing');
  const captions = {
    mode: profile.mode, language: profile.language,
    accuracy: ({ disabled: 'none', segment: 'approximate', word: 'aligned' })[profile.mode],
    cues: [],
  };
  for (const [index, interval] of timing.scenes.entries()) {
    if (profile.mode === 'disabled') break;
    if (profile.mode === 'segment') {
      const { caption, narration } = plan.scenes[index];
      captions.cues.push({ ...interval, text: translations ? translations[interval.sceneId] : (caption ?? narration) });
      continue;
    }
    const path = join(work, interval.sceneId);
    await runProcess(tools.ffmpegBin, ['-nostdin', '-v', 'error', '-i', wav,
      '-af', `atrim=start_sample=${interval.startSample}:end_sample=${interval.endSample}`,
      '-ar', '16000', '-ac', '1', path + '.wav'],
    { cwd: work, env, signal, label: 'Prepare WAV for word alignment' });
    await runProcess(tools.whisperBin, ['-m', profile.modelPath, '-l', profile.language,
      '-ng', '-ml', '1', '-sow', '-oj', '-of', path, '-f', path + '.wav'],
    { cwd: work, env, signal, label: 'Whisper word alignment' });
    const { transcription, result } = JSON.parse(await readBounded(path + '.json', 4_000_000));
    if (!Array.isArray(transcription) || result?.language !== profile.language) {
      throw new Error('Invalid Whisper word alignment response');
    }
    await rm(path + '.wav');
    await rm(path + '.json');
    const length = interval.endSample - interval.startSample;
    let end = 0;
    for (const { text, offsets } of transcription) {
      if (typeof text !== 'string' || !Number.isInteger(offsets?.from) || !Number.isInteger(offsets.to)
        || offsets.from < 0 || offsets.to < offsets.from) throw new Error('Invalid Whisper word timestamps');
      if (!text.trim()) continue;
      const start = Math.max(end, Math.round(offsets.from * timing.sampleRate / 1000));
      const stop = Math.min(length, Math.round(offsets.to * timing.sampleRate / 1000));
      if (stop <= start) continue;
      captions.cues.push({ sceneId: interval.sceneId, startSample: interval.startSample + start,
        endSample: interval.startSample + stop, text: text.trim() });
      end = stop;
    }
  }
  verifyCaptions(captions, timing, profile);
  await writeFile(join(work, 'captions.json'), json(captions));
  if (profile.mode !== 'disabled') {
    const srt = captions.cues.map(({ startSample, endSample, text }, index) => [
      index + 1, timestamp(startSample, timing.sampleRate) + ' --> ' + timestamp(endSample, timing.sampleRate),
      text.replace(/\s+/g, ' '), '',
    ].join('\n')).join('\n');
    await writeFile(join(work, 'captions.srt'), srt);
  }
}
