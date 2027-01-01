import { mkdir, open, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProcess } from '../../adapters/process.mjs';
import { json } from '../files.mjs';
import { normalizeSpeechText } from './speech-normalize.mjs';

export const sampleRate = 48000;
export const batchHelper = fileURLToPath(new URL('../../../runtime/vieneu-infer-batch.py', import.meta.url));
const samplesFor = (frames, fps) => Math.round(frames * sampleRate / fps);
const policy = (fps) => ({
  introFrames: Math.round(fps * 0.5),
  gapFrames: Math.round(fps * 0.2),
  outroFrames: Math.round(fps * 0.5),
});
const maxSamples = sampleRate * 1800;

export function measureTimeline(scenes, lengths, fps) {
  const frames = policy(fps);
  const gap = samplesFor(frames.gapFrames, fps);
  let end = samplesFor(frames.introFrames, fps);
  const intervals = scenes.map(({ id }, index) => {
    const length = lengths[index];
    if (!Number.isSafeInteger(length) || length < 1) throw new Error(`Invalid audio length for ${id}`);
    const startSample = end + (index ? gap : 0);
    end = startSample + length;
    return { sceneId: id, startSample, endSample: end };
  });
  const totalFrames = Math.ceil(end * fps / sampleRate) + frames.outroFrames;
  const totalSamples = samplesFor(totalFrames, fps);
  if (totalSamples > maxSamples) throw new Error('Narration timeline exceeds 30 minutes');
  return { sampleRate, totalSamples, fps, ...frames, totalFrames, scenes: intervals };
}

export function verifyTimeline(plan, timing, fps, samples) {
  if (!Array.isArray(timing?.scenes) || timing.scenes.length !== plan.scenes.length) {
    throw new Error('Timing must contain every scene in plan order');
  }
  const expected = measureTimeline(plan.scenes, timing.scenes.map(({ startSample, endSample }) => endSample - startSample), fps);
  if (timing.totalSamples !== samples || ['sampleRate', 'totalSamples', 'fps', 'introFrames', 'gapFrames', 'outroFrames', 'totalFrames']
    .some((key) => timing[key] !== expected[key]) || expected.scenes.some((interval, index) =>
    Object.entries(interval).some(([key, value]) => timing.scenes[index][key] !== value))) {
    throw new Error('Timing does not match the audio samples, scene order or frame policy');
  }
  return expected;
}

function waveHeader(samples) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(samples * 2 + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples * 2, 40);
  return header;
}

export async function audioSamples(file) {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const header = Buffer.alloc(44);
    const { bytesRead } = await handle.read(header, 0, 44, 0);
    const samples = (size - 44) / 2;
    if (bytesRead !== 44 || !Number.isInteger(samples) || samples <= 0 || samples > maxSamples || !header.equals(waveHeader(samples))) {
      throw new Error('Invalid final PCM WAV');
    }
    return samples;
  } finally {
    await handle.close();
  }
}

async function copyBuffer(handle, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset);
    if (!bytesWritten) throw new Error('WAV write made no progress');
    offset += bytesWritten;
  }
}

export function assertAudible(pcm, sceneId) {
  for (let offset = 0; offset < pcm.length; offset += 2) {
    if (Math.abs(pcm.readInt16LE(offset)) > 16) return;
  }
  throw new Error(`Silent WAV for scene ${sceneId}`);
}

export async function voiceRuntime(profile, env, signal, timeout) {
  const { stdout } = await runProcess(profile.pythonBin, [batchHelper, '--check',
    '--model', profile.model, '--revision', profile.modelRevision],
  { env: { ...env, HF_HUB_OFFLINE: '1' }, signal, ...(timeout !== undefined ? { timeout } : {}), label: 'VieNeu runtime check' });
  return stdout.trim().split('\n').at(-1);
}

function narrationParts({ id, narration }, sceneIndex, pauses) {
  if (!pauses) return [{ id, text: narration, silenceSamples: 0 }];
  const chunks = [];
  for (const fragment of narration.split(/(?<=[.!?,;])\s+/u)) {
    const text = fragment.trim();
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    const pause = /[,;]$/u.test(text) ? pauses.clause : pauses.sentence;
    const previous = chunks.at(-1);
    if (previous && previous.text.split(/\s+/u).length < pauses.minWords) {
      previous.text += ' ' + text;
      previous.pause = pause;
    } else {
      chunks.push({ text, pause });
    }
  }
  if (!chunks.length) return [{ id, text: narration, silenceSamples: 0 }];
  if (chunks.length > 1 && chunks.at(-1).text.split(/\s+/u).length < pauses.minWords) {
    const last = chunks.pop();
    chunks.at(-1).text += ' ' + last.text;
  }
  return chunks.map(({ text, pause }, index) => ({
    id: `part-${sceneIndex}-${index}`, text,
    silenceSamples: index === chunks.length - 1 ? 0 : Math.round(sampleRate * pause / 1000),
  }));
}

/** Run `work` over `items` on at most `limit` workers. Waits for work in flight, then throws the first failure. */
async function eachLimit(items, limit, work) {
  let cursor = 0;
  let failure;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failure && cursor < items.length) {
      try {
        await work(items[cursor++]);
      } catch (error) {
        failure ??= { error };
      }
    }
  }));
  if (failure) throw failure.error;
}

const NORMALIZE_WORKERS = 4;

/**
 * Synthesize the narration of a plan into one WAV and its timeline.
 * With `partCache` ({ dir, key(text) }) each normalized narration part is kept as a WAV named
 * by its key, so a plan that changes one scene only synthesizes that scene again.
 */
export async function buildVoice({ plan, fps, profile, tools, reference, work, env, signal, partCache }) {
  const batch = join(work, 'batch');
  await mkdir(batch);
  const scenes = plan.scenes.map((scene, index) => narrationParts(scene, index, profile.pauses));
  const parts = scenes.flatMap((sceneParts, index) => sceneParts.map((part) => Object.assign(part, { sceneIndex: index })));
  if (partCache) await mkdir(partCache.dir, { recursive: true, mode: 0o700 });
  for (const part of parts) {
    part.ttsText = normalizeSpeechText(part.text);
    part.pcm = join(batch, part.id + '.pcm');
    if (!partCache) continue;
    part.cacheFile = join(partCache.dir, `${partCache.key(part.ttsText)}.wav`);
    const cached = await readFile(part.cacheFile).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    // A cached part is a complete mono PCM WAV written by an earlier build with the same key.
    if (cached && cached.length > 44 && cached.subarray(0, 44).equals(waveHeader((cached.length - 44) / 2))) {
      await writeFile(part.pcm, cached.subarray(44), { mode: 0o600 });
      await utimes(part.cacheFile, new Date(), new Date()).catch(() => {});
      part.cached = true;
    }
  }

  const fresh = parts.filter((part) => !part.cached);
  if (fresh.length) {
    if (await voiceRuntime(profile, env, signal) !== profile.engineVersion) {
      throw new Error('Pinned VieNeu runtime changed. Start an explicit render with the new runtime.');
    }
    const jobsPath = join(work, 'jobs.jsonl');
    await writeFile(jobsPath, fresh.map(({ id, ttsText }) => JSON.stringify({ id, text: ttsText, ref_audio: reference })).join('\n') + '\n',
      { mode: 0o600 });
    await runProcess(profile.pythonBin, [batchHelper, '--test_list', jobsPath, '--res_dir', batch,
      '--model', profile.model, '--revision', profile.modelRevision,
      ...(profile.voice.kind === 'preset' ? ['--voice', profile.voice.name] : [])],
    { cwd: work, env: { ...env, HF_HUB_OFFLINE: '1' }, signal, label: 'VieNeu' });
    await rm(jobsPath);
    await eachLimit(fresh, NORMALIZE_WORKERS, async (part) => {
      await runProcess(tools.ffmpegBin, ['-nostdin', '-v', 'error', '-i', join(batch, part.id + '.wav'),
        '-vn', '-t', '301', '-af', `atempo=${profile.tempo},loudnorm=I=${profile.lufs ?? -16}:TP=-1.5:LRA=11`,
        '-ac', '1', '-ar', String(sampleRate), '-c:a', 'pcm_s16le', '-f', 's16le', part.pcm],
      { cwd: work, env, signal, label: `FFmpeg narration scene ${plan.scenes[part.sceneIndex].id}` });
    });
  }

  const lengths = [];
  for (const [index, sceneParts] of scenes.entries()) {
    let length = 0;
    for (const part of sceneParts) {
      const bytes = (await stat(part.pcm)).size;
      if (bytes % 2 || bytes === 0) throw new Error(`Invalid WAV length for narration chunk ${part.id}`);
      length += bytes / 2 + part.silenceSamples;
      if (length > 300 * sampleRate) throw new Error(`Invalid WAV length for scene ${plan.scenes[index].id}`);
    }
    lengths.push(length);
  }

  const timing = measureTimeline(plan.scenes, lengths, fps);
  const wav = join(work, 'audio.wav');
  const output = await open(wav, 'wx', 0o600);
  try {
    await copyBuffer(output, waveHeader(timing.totalSamples));
    let cursor = 0;
    for (const [index, interval] of timing.scenes.entries()) {
      signal?.throwIfAborted();
      await copyBuffer(output, Buffer.alloc((interval.startSample - cursor) * 2));
      for (const { pcm, silenceSamples, cacheFile, cached } of scenes[index]) {
        const data = await readFile(pcm);
        assertAudible(data, interval.sceneId);
        await copyBuffer(output, data);
        if (cacheFile && !cached) {
          // Stored only after the part proved audible. Staged in the work dir, so a crash leaves nothing in the cache.
          const staged = join(work, `${randomUUID()}.part.wav`);
          await writeFile(staged, Buffer.concat([waveHeader(data.length / 2), data]), { mode: 0o600 });
          await rename(staged, cacheFile);
        }
        if (silenceSamples) await copyBuffer(output, Buffer.alloc(silenceSamples * 2));
      }
      cursor = interval.endSample;
    }
    await copyBuffer(output, Buffer.alloc((timing.totalSamples - cursor) * 2));
  } finally {
    await output.close();
  }
  verifyTimeline(plan, timing, fps, await audioSamples(wav));
  await writeFile(join(work, 'timing.json'), json(timing));
  await rm(batch, { recursive: true });
}
