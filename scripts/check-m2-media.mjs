import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const exec = promisify(execFile);
const [mediaConfig, whisperModel] = process.argv.slice(2);
if (!mediaConfig || !whisperModel) throw new Error('Usage: check-m2-media.mjs MEDIA_CONFIG_JSON WHISPER_MODEL');
const kit = fileURLToPath(new URL('..', import.meta.url));
const work = await mkdtemp(join(tmpdir(), 'contentkit M2 dữ liệu '));
console.log(`Media evidence: ${work}`);
const cli = join(kit, 'src/app/cli.mjs');
const fixture = join(kit, 'fixtures/m0/slide');
const media = JSON.parse(await readFile(resolve(mediaConfig), 'utf8'));
const profileId = media.tts.defaultProfileByLanguage.vi;
const preset = { ...media.tts.profiles[profileId], voice: { kind: 'model-default' } };
media.tts.profiles[profileId] = preset;
delete media.paths;
media.captions = { mode: 'segment', language: 'vi' };
const ffmpeg = media.tools?.ffmpegBin ?? 'ffmpeg';
const config = async (name, overrides) => {
  const path = join(work, name + '.json');
  await writeFile(path, JSON.stringify({ ...media, ...overrides }));
  return path;
};
const run = async (config, args) => JSON.parse((await exec(process.execPath, [cli, ...args, '--config', config],
  { cwd: work, timeout: 600_000 })).stdout);
const importPlan = ['render', '--plan', join(fixture, 'plan.json'), '--template-path', fixture];
const runtime = await config('default', {});
const original = await run(runtime, importPlan);
const id = original.id;
console.log('default', JSON.stringify(original.video.media));
const outputFile = original.video.output;
const before = (await stat(outputFile)).mtimeMs;
const repeated = await run(runtime, ['resume', '--run-id', id]);
assert.equal(repeated.video.sha256, original.video.sha256);
assert.equal((await stat(outputFile)).mtimeMs, before);
const palette = await config('style', { render: { background: '#24243b' } });
const styled = await run(palette, ['render', '--run-id', id]);
assert.equal(styled.video.checkpoints.voice.key, original.video.checkpoints.voice.key);
assert.equal(styled.video.checkpoints.captions.key, original.video.checkpoints.captions.key);
assert.notEqual(styled.video.checkpoints.render.key, original.video.checkpoints.render.key);
console.log('style cache preserved');
const reference = join(work, 'reference.wav');
const wav = join(original.video.checkpoints.voice.dir, 'audio.wav');
await exec(ffmpeg, ['-v', 'error', '-y', '-ss', '0.5', '-i', wav, '-t', '2', reference]);
const first = await run(runtime, ['render', '--run-id', id, '--voice-ref', reference]);
await exec(ffmpeg, ['-v', 'error', '-y', '-ss', '2.7', '-i', wav, '-t', '3', reference]);
const second = await run(runtime, ['render', '--run-id', id, '--voice-ref', reference]);
for (const stage of ['voice', 'captions', 'render']) {
  assert.notEqual(first.video.checkpoints[stage].key, second.video.checkpoints[stage].key);
}
assert.equal(second.attempts.length, 1);
console.log('same filename, replaced reference', JSON.stringify(second.video.media));
const profilePreset = { ...preset, voice: { kind: 'preset', name: 'Phạm Tuyên' } };
const word = await config('word', {
  tts: { ...media.tts, profiles: { [profileId]: profilePreset } },
  captions: { mode: 'word', language: 'vi', modelPath: resolve(whisperModel) },
});
const narrated = await run(word, importPlan);
const caps = JSON.parse(await readFile(join(narrated.video.checkpoints.captions.dir, 'captions.json')));
assert.equal(caps.accuracy, 'aligned');
assert.ok(caps.cues.length > 20);
console.log('preset + word captions', caps.cues.length, JSON.stringify(narrated.video.media));
const noCaption = await config('disabled', {
  captions: { mode: 'disabled', language: 'vi' }, render: { accent: '#f0ba11' },
});
const pack = join(work, 'different assets');
await cp(fixture, pack, { recursive: true });
await exec(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=640x360',
  '-frames:v', '1', join(pack, 'assets/domain-card.png')]);
const different = await Promise.all([run(noCaption, importPlan), run(noCaption, [...importPlan.slice(0, -1), pack])]);
assert.equal(different[0].video.checkpoints.voice.key, different[1].video.checkpoints.voice.key);
assert.notEqual(different[0].video.checkpoints.render.key, different[1].video.checkpoints.render.key);
async function pixel(mp4, seconds) {
  const { stdout } = await exec(ffmpeg, ['-v', 'error', '-ss', String(seconds), '-i', mp4,
    '-vf', 'crop=2:2:540:960,scale=1:1,format=rgb24', '-frames:v', '1', '-f', 'rawvideo', '-'], { encoding: 'buffer' });
  return [...stdout];
}
const samples = await Promise.all(different.map(({ video }) => pixel(video.output, 4)));
assert.ok(samples[1][0] > 200 && samples[1][1] < 30 && samples[1][2] < 30);
assert.notDeepEqual(samples[0], samples[1]);
console.log('assets isolated', JSON.stringify(samples));

const cancelConfig = await config('cancel', { render: { background: '#112200' } });
const renderer = spawn(process.execPath, [cli, 'render', '--run-id', id, '--config', cancelConfig],
  { cwd: work, stdio: 'ignore' });
const finished = once(renderer, 'close');
const manifest = join(work, 'data', 'runs', id, 'run.json');
const runMedia = join(work, 'data', 'runs', id, 'media');
let pointReached = false;
for (let attempt = 0; attempt < 600 && renderer.exitCode === null; attempt++) {
  const video = JSON.parse(await readFile(manifest)).video;
  if (video.state === 'render' && (await readdir(runMedia)).some((path) => path.startsWith('render-') && path.endsWith('.staging'))) {
    pointReached = true;
    break;
  }
  await setTimeout(100);
}
try {
  assert.ok(pointReached, 'Render never entered staging');
  await assert.rejects(run(cancelConfig, ['resume', '--run-id', id]), /Run is active/);
} finally {
  renderer.kill('SIGTERM');
  await finished;
}
assert.equal(JSON.parse(await readFile(manifest)).video.state, 'cancelled');
const recovered = await run(cancelConfig, ['resume', '--run-id', id]);
assert.equal(recovered.video.state, 'completed');
assert.equal(recovered.attempts.length, 1);
console.log('exclusive resume + SIGTERM + recovery', JSON.stringify(recovered.video.media));
