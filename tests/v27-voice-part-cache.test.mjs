import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveExecutable } from '../src/adapters/process.mjs';
import { keyFor } from '../src/services/media/store.mjs';
import { audioSamples, buildVoice } from '../src/services/media/voice.mjs';

// Stands in for vieneu-infer-batch.py: --check prints the engine version, a batch logs the job ids
// it was asked for and writes one short tone per job.
const fakeSpeech = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
if (args.includes('--check')) { console.log('fixture-engine'); process.exit(0); }
const jobs = readFileSync(args[args.indexOf('--test_list') + 1], 'utf8').trim().split('\\n').map((line) => JSON.parse(line));
appendFileSync(process.env.SPEECH_LOG, JSON.stringify(jobs.map((job) => job.text)) + '\\n');
for (const job of jobs) {
  const samples = 4800 + job.text.length * 100;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF'); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(12000 * Math.sin(i / 20)), 44 + i * 2);
  writeFileSync(join(args[args.indexOf('--res_dir') + 1], job.id + '.wav'), wav);
}
`;

test('V27: buildVoice keeps each narration part and only synthesizes the scene that changed', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v27-voice-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pythonBin = join(root, 'voice.cjs');
  await writeFile(pythonBin, fakeSpeech, { mode: 0o700 });
  const log = join(root, 'speech.log');
  const env = { ...process.env, SPEECH_LOG: log };
  const tools = { ffmpegBin: await resolveExecutable('ffmpeg', process.env) };
  const profile = {
    pythonBin, model: 'fixture', modelRevision: 'rev', engineVersion: 'fixture-engine', voice: { kind: 'model-default' }, tempo: 1,
  };
  const partCache = { dir: join(root, 'cache', 'voice'), key: (text) => keyFor(['part', profile, text]) };
  const build = async (name, narrations, cache = partCache) => {
    const work = join(root, name);
    await mkdir(work);
    const plan = { scenes: narrations.map((narration, index) => ({ id: `s${index + 1}`, narration })) };
    await buildVoice({ plan, fps: 30, profile, tools, work, env, partCache: cache });
    return { wav: await readFile(join(work, 'audio.wav')), timing: JSON.parse(await readFile(join(work, 'timing.json'), 'utf8')), work };
  };
  const batches = async () => (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));

  const first = await build('first', ['Cảnh mở đầu.', 'Cảnh giữa giải thích.', 'Cảnh kết.']);
  assert.deepEqual(await batches(), [['Cảnh mở đầu.', 'Cảnh giữa giải thích.', 'Cảnh kết.']]);
  assert.equal((await readdir(partCache.dir)).filter((name) => name.endsWith('.wav')).length, 3);
  assert.deepEqual(await readdir(first.work), ['audio.wav', 'timing.json']);

  // Only the middle scene changed: one job, and the untouched scenes keep their samples.
  const second = await build('second', ['Cảnh mở đầu.', 'Cảnh giữa viết lại dài hơn.', 'Cảnh kết.']);
  assert.deepEqual((await batches())[1], ['Cảnh giữa viết lại dài hơn.']);
  const span = ({ timing, wav }, index) => {
    const { startSample, endSample } = timing.scenes[index];
    return wav.subarray(44 + startSample * 2, 44 + endSample * 2);
  };
  assert.ok(span(first, 0).equals(span(second, 0)));
  assert.ok(span(first, 2).equals(span(second, 2)));
  assert.equal(await audioSamples(join(second.work, 'audio.wav')), second.timing.totalSamples);

  // The same narration again: nothing is synthesized, and the audio is identical.
  const third = await build('third', ['Cảnh mở đầu.', 'Cảnh giữa viết lại dài hơn.', 'Cảnh kết.']);
  assert.equal((await batches()).length, 2);
  assert.ok(third.wav.equals(second.wav));

  // Without a part cache every scene is synthesized, as before.
  await build('uncached', ['Cảnh mở đầu.', 'Cảnh kết.'], null);
  assert.deepEqual((await batches())[2], ['Cảnh mở đầu.', 'Cảnh kết.']);
});

test('V27: video-settings/v1 takes renderConcurrency from the caller and bounds it', async () => {
  const { validate } = await import('../src/contracts/index.mjs');
  assert.deepEqual(validate('video-settings/v1', { renderConcurrency: 4 }), { renderConcurrency: 4 });
  for (const value of [0, 17, 1.5, '2']) {
    assert.throws(() => validate('video-settings/v1', { renderConcurrency: value }), `${value} is rejected`);
  }
});
