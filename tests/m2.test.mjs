import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { createApp, loadConfig, resolveTemplate } from '../src/app/index.mjs';
import { buildCaptions, verifyCaptions } from '../src/services/media/captions.mjs';
import { renderInputs } from '../src/services/media/render.mjs';
import { keyFor, publishVideo } from '../src/services/media/store.mjs';
import { assertAudible, measureTimeline, verifyTimeline } from '../src/services/media/voice.mjs';
import { validateTemplatePlan } from '../src/services/template.mjs';

const fixture = new URL('../fixtures/m0/slide/', import.meta.url);
const plan = JSON.parse(await readFile(new URL('plan.json', fixture)));
const m0 = JSON.parse(await readFile(new URL('reference-timing.json', fixture)));

async function project(t) {
  const dir = await mkdtemp(join(tmpdir(), 'contentkit m2 ữ '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('M0 scene samples, gaps and total frames equal the validated media reference', () => {
  const lengths = m0.scenes.map(({ startSample, endSample }) => endSample - startSample);
  assert.deepEqual(measureTimeline(plan.scenes, lengths, 30), m0);
  assert.deepEqual(verifyTimeline(plan, m0, 30, m0.totalSamples), m0);
  assert.throws(() => verifyTimeline(plan, m0, 30, m0.totalSamples + 1), /does not match/);
  const wrong = structuredClone(m0);
  wrong.scenes[1].startSample++;
  assert.throws(() => verifyTimeline(plan, wrong, 30, wrong.totalSamples), /does not match/);
  assert.throws(() => verifyTimeline(plan, {}, 30, 1), /every scene/);
});

test('silent speech and missing captions fail validation', () => {
  const pcm = Buffer.alloc(4800);
  assert.throws(() => assertAudible(pcm, 'open'), /Silent WAV/);
  pcm.writeInt16LE(100, 4798);
  assert.doesNotThrow(() => assertAudible(pcm, 'open'));
  assert.throws(() => verifyCaptions(null, m0, { mode: 'segment', language: 'vi' }), /Caption cues are missing/);
});

test('segment captions keep exact scene boundaries and mark translated timing approximate', async (t) => {
  const work = await project(t);
  const profile = { mode: 'segment', language: 'en' };
  const translations = { open: 'Open', example: 'Example', practice: 'Practice' };
  await buildCaptions({ plan, timing: m0, work, profile, translations });
  const cues = JSON.parse(await readFile(join(work, 'captions.json')));
  assert.deepEqual(cues, { ...profile, accuracy: 'approximate',
    cues: m0.scenes.map((scene) => ({ ...scene, text: translations[scene.sceneId] })) });
  assert.equal((await readFile(join(work, 'captions.srt'), 'utf8')).match(/-->/g).length, 3);
  await buildCaptions({ plan, timing: m0, work, profile: { mode: 'disabled', language: 'vi' } });
  assert.deepEqual(JSON.parse(await readFile(join(work, 'captions.json'))).cues, []);
});

test('render refuses unsupported dimensions and missing image assets before launching a browser', async () => {
  const template = await resolveTemplate(fixture.pathname);
  const profile = { mode: 'segment', language: 'vi' };
  const dimensions = template.manifest.renderer;
  await assert.rejects(renderInputs(plan, { ...template,
    manifest: { renderer: { ...dimensions, width: 1079 } } }, '', m0, null, profile), /Unsupported/);
  template.files.delete(template.assets['domain-card']);
  await assert.rejects(renderInputs(plan, template, '', m0, null, profile), /Missing or unsupported image asset/);
});

test('the chibi sequence stays contiguous and both pose assets are required', async () => {
  const chibi = await resolveTemplate(new URL('../templates/editorial-chibi-vertical/', import.meta.url).pathname);
  const { examples: [story] } = chibi;
  assert.equal(validateTemplatePlan(chibi, story, 'story'), story);
  const ordinary = await resolveTemplate(fixture.pathname);
  assert.throws(() => validateTemplatePlan(ordinary, story, 'story'), /renderer\/chibi/);
  assert.throws(() => validateTemplatePlan(chibi, { ...plan, scenes: [plan.scenes[0]] }, 'story'), /renderer\/chibi/);
  for (const scenes of [
    [story.scenes[0], story.scenes[2]],
    [story.scenes[0], story.scenes[2], story.scenes[1]],
    [story.scenes[0], { ...plan.scenes[0], id: 'break' }, ...story.scenes.slice(1)],
  ]) {
    assert.throws(() => validateTemplatePlan(chibi, { ...story, scenes }, 'story'), /consecutive flow steps/);
  }
  chibi.files.delete(chibi.assets['chibi-point-right']);
  await assert.rejects(renderInputs(story, chibi, '', m0, null, { mode: 'segment', language: 'vi' }),
    /Missing or unsupported image asset: chibi-point-right/);
});

test('video language, missing references and absent aligner configuration fail before the gateway', async (t) => {
  const dir = await project(t);
  let calls = 0;
  const fetch = async () => { calls++; throw new Error('unexpected gateway call'); };
  const request = { template: 'editorial-vertical', source: { kind: 'text', value: 'Fixture' }, language: 'vi' };
  const path = join(dir, 'contentkit.yaml');
  const profile = { engine: 'vieneu', language: 'vi', pythonBin: 'python3',
    model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo', voice: { kind: 'reference', audioPath: 'absent.wav' } };
  const tts = { profiles: { test: profile }, defaultProfileByLanguage: { vi: 'test' } };
  await writeFile(path, JSON.stringify({ schemaVersion: 1, tts }));
  let config = await loadConfig(path);
  const app = createApp(config, { fetch });
  await assert.rejects(app.run({ ...request, language: 'en' }), /language/);
  await assert.rejects(app.run(request), /absent\.wav/);
  await writeFile(path, JSON.stringify({ schemaVersion: 1, tts, captions: { mode: 'word', language: 'vi' } }));
  config = await loadConfig(path);
  await assert.rejects(createApp(config, { fetch }).run(request), /modelPath/);
  await writeFile(path, JSON.stringify({ schemaVersion: 1, tts, captions: { mode: 'segment', language: 'en' } }));
  config = await loadConfig(path);
  await assert.rejects(createApp(config, { fetch }).run(request), /Caption language en/);
  assert.equal(calls, 0);
});

const store = new URL('../src/services/media/store.mjs', import.meta.url).href;
const key = keyFor(['media fixture']);
function child(t, dir, script, ...args) {
  const worker = spawn(process.execPath, ['--input-type=module', '-e', script, dir, key, ...args], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  worker.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const finished = once(worker, 'close').then(([code, signal]) => ({ code, signal, stderr }));
  t.after(async () => {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
    await finished;
  });
  return { worker, finished };
}
async function ready(dir, name) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await readdir(dir)).includes(name)) return;
    await setTimeout(30);
  }
  throw new Error(`Timed out waiting for ${name}`);
}

const cacheWorker = `
  import { appendFile, writeFile } from 'node:fs/promises';
  import { join } from 'node:path';
  import { setTimeout } from 'node:timers/promises';
  import { checkpoint } from ${JSON.stringify(store)};
  const [, dir, key, delay] = process.argv;
  await checkpoint(dir, 'voice', key, ['audio.wav'], async (work) => {
    await writeFile(join(work, 'audio.wav'), delay === '60000' ? 'partial' : 'complete');
    await appendFile(join(dir, 'calls'), delay + '\\n');
    await setTimeout(Number(delay));
  });
`;

test('two processes share a cache result and a killed writer leaves no published checkpoint', async (t) => {
  const dir = await project(t);
  const owner = child(t, dir, cacheWorker, '60000');
  await ready(dir, 'calls');
  const checkpointDir = join(dir, 'voice-' + key);
  await assert.rejects(readFile(join(checkpointDir, 'audio.wav')), { code: 'ENOENT' });
  const left = child(t, dir, cacheWorker, '400');
  const right = child(t, dir, cacheWorker, '400');
  owner.worker.kill('SIGKILL');
  assert.equal((await owner.finished).signal, 'SIGKILL');
  for (const result of await Promise.all([left.finished, right.finished])) assert.equal(result.code, 0, result.stderr);
  assert.equal(await readFile(join(checkpointDir, 'audio.wav'), 'utf8'), 'complete');
  assert.equal(await readFile(join(dir, 'calls'), 'utf8'), '60000\n400\n');
  assert.ok(!(await readdir(dir)).some((entry) => entry.endsWith('.staging')));
});

test('an interrupted MP4 writer is recovered without promoting staging and exporters compete atomically', async (t) => {
  const dir = await project(t);
  const mp4Writer = cacheWorker.replaceAll("'voice'", "'render'").replaceAll("'audio.wav'", "'video.mp4'");
  const killed = child(t, dir, mp4Writer, '60000');
  await ready(dir, 'calls');
  killed.worker.kill('SIGKILL');
  await killed.finished;
  const repaired = await child(t, dir, mp4Writer, '0').finished;
  assert.equal(repaired.code, 0, repaired.stderr);
  const output = join(dir, 'same.mp4');
  const file1 = join(dir, 'render-' + key, 'video.mp4');
  const file2 = join(dir, 'second.mp4');
  await writeFile(file2, 'other recording');
  const exporter = `
    import { hashFile, publishVideo } from ${JSON.stringify(store)};
    const [, , , source, dest] = process.argv;
    await publishVideo(source, dest, await hashFile(source));
  `;
  const left = child(t, dir, exporter, file1, output);
  const right = child(t, dir, exporter, file2, output);
  const results = await Promise.all([left.finished, right.finished]);
  assert.deepEqual(results.map(({ code }) => code).sort(), [0, 1]);
  assert.match(results.find(({ code }) => code === 1).stderr, /already contains a different file/);
  const published = await readFile(output, 'utf8');
  const winner = published === 'complete' ? file1 : file2;
  assert.equal((await child(t, dir, exporter, winner, output).finished).code, 0);
  await assert.rejects(publishVideo(winner, join(dir, 'invalid.mp4'), key), /integrity verification/);
  assert.equal(await readFile(output, 'utf8'), published);
});

test('a media subprocess stops when its owner is killed', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await project(t);
  const adapter = new URL('../src/adapters/process.mjs', import.meta.url).href;
  const worker = `
    import { runProcess } from ${JSON.stringify(adapter)};
    const [, dir] = process.argv;
    const tool = "const fs = require('node:fs'); fs.writeFileSync('tool.pid', String(process.pid)); "
      + "setTimeout(() => fs.writeFileSync('escaped', 'active'), 3000)";
    await runProcess(process.execPath, ['-e', tool], { cwd: dir, env: process.env, label: 'fixture' });
  `;
  const owner = child(t, dir, worker);
  await ready(dir, 'tool.pid');
  const pid = Number(await readFile(join(dir, 'tool.pid'), 'utf8'));
  assert.ok(pid > 0);
  owner.worker.kill('SIGKILL');
  await owner.finished;
  // Linux containers may retain a dead orphan as a zombie until PID 1 reaps it.
  let stopped = false;
  for (let i = 0; i < 50 && !stopped; i++) {
    try {
      process.kill(pid, 0);
      if (process.platform === 'linux') {
        const info = await readFile(`/proc/${pid}/stat`, 'utf8');
        stopped = info.split(') ').at(-1).startsWith('Z ');
      }
    } catch (error) {
      if (!['ESRCH', 'ENOENT'].includes(error.code)) throw error;
      stopped = true;
    }
    if (!stopped) await setTimeout(30);
  }
  assert.ok(stopped, 'media process survived its lock owner');
});
