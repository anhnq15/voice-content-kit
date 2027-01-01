// V34: channel logo, label, hashtags and end video (docs/07-implementation/05-tasks/20-V34.md).
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { createApp, ENV_LOCK_FILE, ENV_LOCK_STATE_DIR, loadConfig, resolveTemplate } from '../src/app/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import { captionObstacles, overlaps, placeLogo } from '../src/services/media/brand-layout.mjs';
import { applyBrandHashtags, brandSupport, resolveBranding } from '../src/services/media/brand-profile.mjs';
import { overlayObstacles, resolveOverlayLayout, templateOverlayMode } from '../src/services/media/overlay-layout.mjs';
import { PRESENTER_ZONE } from '../src/services/media/presenter-zone.mjs';
import { findBrowser } from '../src/services/media/settings.mjs';
import { listTemplates, selectPresentation } from '../src/services/template.mjs';
import { cameraAnswer, facts, frameHtml, framePlanAnswer, slideAnswer, storyAnswer, tourPage } from './support/content-plans.mjs';
import { legacyTourFixture } from './support/tour-fixture.mjs';

const exec = promisify(execFile);
const templatesDir = fileURLToPath(new URL('../templates/', import.meta.url));
const cliFile = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const studioFixtures = fileURLToPath(new URL('../../content-studio-ui/contracts/fixtures/v1/valid/content-lineup/', import.meta.url));
const channel = join(templatesDir, 'frame-ai/assets');
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const ffmpeg = (...args) => exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args]);

// ---------------------------------------------------------------- media ----

let media;
/** Clips and pictures made once. `clip(name)` is a file in the shared folder. */
const clip = (name) => join(media, name);
const makeClip = (name, { size = '540x960', fps = 30, seconds = 3, color = 'green', audio = true, codec = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'], extra = [] } = {}) => ffmpeg(
  '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:r=${fps}`,
  ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=44100'] : []),
  '-t', String(seconds), ...codec, ...(audio ? ['-c:a', 'aac'] : []), ...extra, clip(name),
);
const picture = (name, size, color = 'red') => ffmpeg('-f', 'lavfi', '-i', `color=c=${color}:s=${size}`, '-frames:v', '1', clip(name));

before(async () => {
  media = await mkdtemp(join(tmpdir(), 'contentkit-v34-media-'));
  await Promise.all([
    makeClip('green.mp4'), makeClip('ten.mp4', { seconds: 10 }), makeClip('long.mp4', { seconds: 10.2 }), makeClip('short.mp4', { seconds: 0.9 }),
    makeClip('twelve.mp4', { seconds: 12 }), makeClip('wide.mp4', { size: '1920x1080' }),
    makeClip('hevc.mp4', { codec: ['-c:v', 'libx265', '-x265-params', 'log-level=error', '-pix_fmt', 'yuv420p'] }),
    makeClip('fps24-late.src.mp4', { fps: 24, seconds: 2.5, audio: false }), makeClip('fps25-silent.mp4', { fps: 25, seconds: 1.72, audio: false }),
    makeClip('fps60.mp4', { fps: 60, seconds: 1.55 }), makeClip('blue.mp4', { color: 'blue', seconds: 1 }),
    picture('logo.png', '512x512'), picture('blue.png', '512x512', 'blue'), picture('256.png', '256x256'), picture('255.png', '255x255'), picture('wide.png', '600x400'),
  ]);
  // The sound starts one second into the clip.
  await ffmpeg('-i', clip('fps24-late.src.mp4'), '-itsoffset', '1', '-f', 'lavfi', '-t', '1.5', '-i', 'sine=frequency=1000:sample_rate=44100',
    '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', clip('fps24-late.mp4'));
  await ffmpeg('-display_rotation', '90', '-i', clip('green.mp4'), '-c', 'copy', clip('rotated.mp4'));
});
after(() => rm(media, { recursive: true, force: true }));

/** Pad an MP4 to an exact size with a `free` box. */
async function padded(name, size) {
  const data = await readFile(clip('green.mp4'));
  const box = Buffer.alloc(size - data.length);
  box.writeUInt32BE(box.length, 0);
  box.write('free', 4, 'ascii');
  await writeFile(clip(name), Buffer.concat([data, box]));
}

// -------------------------------------------------------------- project ----

// One WAV per scene: `[SEC=2.5]` in the narration sets its length, one second otherwise.
const fakeSpeech = `#!/usr/bin/env node
const { readFileSync, appendFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) console.log('vieneu-v34-fixture');
else {
  appendFileSync(join(__dirname, 'voice.log'), 'synthesized\\n');
  for (const line of readFileSync(value('--test_list'), 'utf8').trim().split('\\n')) {
    const { id, text } = JSON.parse(line);
    const seconds = /\\[SEC=([0-9.]+)\\]/.exec(text.replace(/[a-j](?=[a-j.]*\\])/g, (letter) => 'abcdefghij'.indexOf(letter)))?.[1] ?? '1';
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-t', seconds, '-ar', '48000', '-ac', '1', join(value('--res_dir'), id + '.wav')]);
  }
}
`;

/** A project with the fixture voice and a Gateway that answers with `answer(prompt)`. */
async function project(t, { answer = () => '{}', packs = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v34-'));
  const state = { answer, prompts: [] };
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url === '/v1/catalog') return res.end(JSON.stringify({ entries: [{ workspace_id: 'v34', provider: 'codex', status: 'ready' }] }));
    if (!body) return res.end(JSON.stringify({ max_parallel: 1 }));
    const { prompt } = JSON.parse(body);
    state.prompts.push(prompt);
    return res.end(JSON.stringify({ run_id: `v34-${state.prompts.length}`, provider: 'codex', text: await state.answer(prompt, state.prompts.length) }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, 'packs'));
  for (const [name, [id, edit = (text) => text]] of Object.entries(packs)) {
    const pack = join(root, 'packs', name);
    await cp(await packDir(id), pack, { recursive: true });
    const yaml = join(pack, 'template.yaml');
    await writeFile(yaml, edit((await readFile(yaml, 'utf8')).replace(/^id: .*$/mu, `id: ${name}`)));
  }
  await writeFile(join(root, 'voice.cjs'), fakeSpeech, { mode: 0o700 });
  await writeFile(join(root, 'voice.log'), '');
  const realBrowser = await findBrowser(process.env);
  const configure = (browserBin) => writeFile(join(root, 'contentkit.yaml'), stringify({
    schemaVersion: 1,
    paths: { templateDirs: [join(root, 'packs')], cacheDir: join(media, 'cache') },
    ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: `http://127.0.0.1:${server.address().port}`, provider: 'codex', workspaceId: 'v34', stream: false,
    } } },
    captions: { mode: 'segment', language: 'vi' },
    tools: { browserBin },
    tts: { defaultProfileByLanguage: { vi: 'fixture' }, profiles: { fixture: {
      engine: 'vieneu', language: 'vi', pythonBin: join(root, 'voice.cjs'), model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
      voice: { kind: 'model-default' }, tempo: 1,
    } } },
  }));
  await configure(realBrowser);
  const probe = join(root, 'probe.jsonl');
  const env = {
    ...process.env, CONTENTKIT_RENDER_PROBE: probe, CONTENTKIT_RENDER_CONCURRENCY: '4',
    [ENV_LOCK_FILE]: join(root, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(root, 'lock-state'),
  };
  function start(args) {
    const child = spawn(process.execPath, [cliFile, ...args, '--json'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    return { child, result: once(child, 'close').then(([code]) => {
      assert.ok(stdout.trim(), stderr);
      return { code, output: validate('command-result/v1', JSON.parse(stdout)), stderr };
    }) };
  }
  const cli = (...args) => start(args).result;
  const runs = async () => (await readdir(join(root, 'data/runs')).catch(() => [])).filter((name) => /^[0-9a-f]{8}-/u.test(name));
  /** A command that makes a video: run.json, the envelope data, the plan and the measured captions. */
  async function video(...args) {
    await rm(probe, { force: true });
    const { code, output, stderr } = await cli(...args);
    assert.equal(code, 0, JSON.stringify(output) + stderr);
    const run = await json(join(root, 'data/runs', output.data.runId, 'run.json'));
    const lines = (await readFile(probe, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    return { data: output.data, run, file: run.video?.output, lines,
      plan: await json(join(root, 'data/runs', run.id, 'generation/plan.json')) };
  }
  return {
    root, state, start, cli, runs, video, configure, realBrowser,
    runDir: (id) => join(root, 'data/runs', id),
    saved: (id) => json(join(root, 'data/runs', id, 'run.json')),
    syntheses: async () => (await readFile(join(root, 'voice.log'), 'utf8')).split('\n').filter(Boolean).length,
    plan: async (name, value) => { await writeFile(join(root, name), JSON.stringify(value)); return name; },
    /** A profile directory; `files` maps the fixed names to sources. */
    profile: async (name, manifest, files = {}) => {
      await mkdir(join(root, name), { recursive: true });
      for (const [file, source] of Object.entries(files)) await cp(source, join(root, name, file));
      await writeFile(join(root, name, 'brand.json'), JSON.stringify({ schemaVersion: 1, ...manifest }));
      return name;
    },
  };
}
const fullProfile = (p, name = 'brand') => p.profile(name, { label: '@kenhthu', logo: 'logo.png', outro: 'outro.mp4' },
  { 'logo.png': clip('logo.png'), 'outro.mp4': clip('green.mp4') });

async function packDir(id) {
  const library = join(templatesDir, 'frame-library', id);
  return access(library).then(() => library, () => join(templatesDir, id));
}
const settings = (value) => ['--video-settings', JSON.stringify(value)];
const timed = (plan, seconds, count = plan.scenes.length) => ({
  ...plan, scenes: plan.scenes.slice(0, count).map((scene) => ({ ...scene, narration: `[SEC=${seconds}] ${scene.narration}` })),
});

const PAGE = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>body{margin:0;width:1080px;height:1920px;background:#fff}</style></head>
<body><div id="presenter"></div><h1 id="t" style="margin:0;position:absolute;left:100px;top:200px;color:#111">V34</h1><script>const tl=gsap.timeline({paused:true});tl.to('#t',{opacity:1,duration:0.2});
window.__timelines=window.__timelines||{};window.__timelines.main=tl;window.__hvPlayAll=()=>tl.play(0);</script></body></html>`;
/** A legacy frame config over plain white pages. */
function whitePlan(...narrations) {
  const ids = narrations.map((_text, index) => `s${index + 1}`);
  return {
    title: 'V34', narrativeContractVersion: 1, selectedHook: 'a', hookVariants: [{ id: 'a', text: 'Một' }, { id: 'b', text: 'Hai' }, { id: 'c', text: 'Ba' }],
    musicMood: 'technology', sourceCoverage: [{ topic: 'V34', frameIds: ids }],
    frames: narrations.map((narration, index) => ({
      id: ids[index], role: index === 0 && ids.length > 1 ? 'hook' : index === ids.length - 1 ? 'takeaway' : 'body',
      layout: 'hero', motion: 'calm', transition: 'cut', captionStyle: 'kinetic', safeZoneProfile: 'universal-short', narration, brief: 'Trang trắng.',
    })),
    tiktokMetadata: { title: 'V34', hashtags: ['v34'], description: 'V34' },
    pages: Object.fromEntries(ids.map((id) => [id, PAGE])),
  };
}
const slidePlan = (count = 1, seconds = 1) => ({
  schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata: { title: 'V34', description: 'V34', hashtags: ['#v34'] },
  scenes: Array.from({ length: count }, (_, index) => ({ id: `s${index + 1}`, narration: `[SEC=${seconds}] Cảnh số ${index + 1}.`,
    layout: { kind: 'bullets', heading: 'Ý chính', items: ['Một ý'] } })),
});
/** repo-card opens on the repository. */
const cardPlan = (seconds = 1) => {
  const plan = slidePlan(2, seconds);
  plan.scenes[0].layout = { kind: 'repo', heading: 'octo/kit', subheading: 'Một bộ công cụ', repository: 'octo/kit', language: 'JavaScript', stars: 10, forks: 2 };
  return plan;
};
const isPage = (prompt) => /Page phase|TARGET THEME/u.test(prompt);
const tourAnswer = (plan, tiles = 8) => (prompt) => (isPage(prompt) ? tourPage(tiles) : cameraAnswer(plan));

// --------------------------------------------------------------- pixels ----

async function frameAt(file, frame, { width = 1080, height = 1920 } = {}) {
  const { stdout } = await exec('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 });
  assert.equal(stdout.length, width * height * 3);
  return { at: (x, y) => stdout.subarray((y * width + x) * 3, (y * width + x) * 3 + 3), width, height };
}
/** The box of the red logo around its expected place. */
function redBox(frame, { x, y }, margin = 30) {
  let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
  for (let row = Math.max(0, y - margin); row < Math.min(frame.height, y + 180 + margin); row += 1) {
    for (let col = x - margin; col < Math.min(frame.width, x + 180 + margin); col += 1) {
      const [r, g, b] = frame.at(col, row);
      if (r - Math.max(g, b) < 60) continue;
      left = Math.min(left, col); right = Math.max(right, col + 1); top = Math.min(top, row); bottom = Math.max(bottom, row + 1);
    }
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}
const near = (actual, expected, slack, label) => assert.ok(Math.abs(actual - expected) <= slack, `${label}: ${actual}, expected ${expected} ± ${slack}`);
async function assertLogo(file, frame, place, label) {
  const box = redBox(await frameAt(file, frame), place);
  for (const key of ['x', 'y']) near(box[key], place[key], 3, `${label} logo ${key} at frame ${frame}`);
  for (const key of ['width', 'height']) near(box[key], 180, 4, `${label} logo ${key} at frame ${frame}`);
  return box;
}
/** The mean color of every frame. */
async function colors(file) {
  const { stdout } = await exec('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-vf', 'scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 });
  return Array.from({ length: stdout.length / 3 }, (_, index) => [...stdout.subarray(index * 3, index * 3 + 3)]);
}
const isGreen = ([r, g, b]) => g > 100 && r < 30 && b < 30;
/** Loudness and pitch of a part of the sound. */
async function tone(file, start, seconds) {
  const { stdout } = await exec('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-ac', '1', '-ar', '48000', '-f', 's16le', '-'],
    { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  const from = Math.round(start * 48000);
  const to = Math.min(stdout.length / 2, Math.round((start + seconds) * 48000));
  let [sum, crossings] = [0, 0];
  for (let index = from; index < to; index += 1) {
    const value = stdout.readInt16LE(index * 2);
    sum += value * value;
    if (index > from && (value >= 0) !== (stdout.readInt16LE(index * 2 - 2) >= 0)) crossings += 1;
  }
  return { rms: Math.sqrt(sum / (to - from)), hertz: crossings / 2 / ((to - from) / 48000) };
}
async function streams(file) {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file]);
  const list = JSON.parse(stdout).streams;
  return { video: list.find(({ codec_type: type }) => type === 'video'), audio: list.find(({ codec_type: type }) => type === 'audio') };
}

// --------------------------------------------------------------- checks ----

const reasons = ({ output }) => output.error.details.problems.map(({ file, reason }) => `${file}:${reason}`);

test('V34-C: the channel logo and outro of the templates are accepted', async (t) => {
  const p = await project(t);
  const files = ['--outro', join(channel, 'channel-outro.mp4'), '--logo', join(channel, 'avatar.webp')];
  const { code, output } = await p.cli('brand', 'check', ...files);
  assert.equal(code, 0, JSON.stringify(output));
  const { outro, logo, warnings, ...rest } = output.data;
  assert.deepEqual(rest, {}, 'hash and text fields need a profile');
  const { sha256: _hash, ...facts } = outro;
  assert.deepEqual(facts, { format: 'mp4', width: 1440, height: 2560, fps: 30, durationSeconds: 2.633, videoCodec: 'h264', hasAudio: true,
    audioCodec: 'aac', bytes: 3_662_122 });
  assert.deepEqual([logo.format, logo.width, logo.height, logo.bytes], ['webp', 1254, 1254, 96_430]);
  assert.deepEqual(warnings, []);
  const profile = await p.profile('channel', { label: '@anhnq41', hashtags: ['devnguoilao', 'anhnq41'], logo: 'logo.webp', outro: 'outro.mp4' },
    { 'logo.webp': join(channel, 'avatar.webp'), 'outro.mp4': join(channel, 'channel-outro.mp4') });
  const full = await p.cli('brand', 'check', '--profile', profile);
  assert.match(full.output.data.hash, /^[a-f0-9]{64}$/u);
  assert.deepEqual([full.output.data.label, full.output.data.hashtags], ['@anhnq41', ['devnguoilao', 'anhnq41']]);
  assert.deepEqual(full.output.data.outro, outro);
  assert.deepEqual(await p.runs(), []);

  await t.test('V34-C: the Studio fixtures match', async (sub) => {
    const [accepted, rejected] = await Promise.all(['brand-check.accepted.json', 'brand-check.rejected.json']
      .map((name) => json(join(studioFixtures, name)).catch((error) => { if (error.code === 'ENOENT') return null; throw error; })));
    if (!accepted || !rejected) return sub.skip('the Studio checkout next to this repository has no V34 fixtures');
    assert.deepEqual(accepted.data, full.output.data);
    assert.equal(rejected.error.code, 'brand_profile_invalid');
  });
});

test('V34-J: each limit has its own reason', async (t) => {
  const p = await project(t);
  await padded('max.mp4', 8_000_000);
  await padded('over.mp4', 8_000_001);
  const data = await readFile(join(channel, 'channel-outro.mp4'));
  await writeFile(clip('half.mp4'), data.subarray(0, data.length / 2));
  const fast = clip('fast.mp4');
  await ffmpeg('-i', join(channel, 'channel-outro.mp4'), '-c', 'copy', '-movflags', '+faststart', fast);
  const faststart = await readFile(fast);
  await writeFile(clip('half-faststart.mp4'), faststart.subarray(0, faststart.length / 2));
  await symlink(clip('green.mp4'), clip('link.mp4'));
  const webp = Buffer.alloc(40);
  webp.write('RIFF', 0, 'ascii'); webp.writeUInt32LE(32, 4); webp.write('WEBPVP8X', 8, 'ascii'); webp.writeUInt32LE(10, 16);
  webp[20] = 2; webp.writeUIntLE(511, 24, 3); webp.writeUIntLE(511, 27, 3);
  await writeFile(clip('animated.webp'), webp);
  const png = await readFile(clip('logo.png'));
  const chunk = Buffer.alloc(20);
  chunk.writeUInt32BE(8, 0); chunk.write('acTL', 4, 'ascii');
  await writeFile(clip('animated.png'), Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]));
  await writeFile(clip('broken.png'), png.subarray(0, 60));
  for (const [flag, file, expected] of [
    ['outro', 'max.mp4'], ['outro', 'over.mp4', 'too_large'], ['outro', 'ten.mp4'], ['outro', 'long.mp4', 'duration'], ['outro', 'short.mp4', 'duration'],
    ['logo', '256.png'], ['logo', '255.png', 'dimensions'], ['logo', 'animated.webp', 'animated'], ['logo', 'animated.png', 'animated'],
    ['logo', 'broken.png', 'unreadable'], ['outro', 'half.mp4', 'unreadable'], ['outro', 'half-faststart.mp4', 'unreadable'],
    ['outro', 'link.mp4', 'unsafe_path'], ['outro', 'rotated.mp4', 'rotated'], ['outro', 'none.mp4', 'missing'], ['logo', 'green.mp4', 'format'],
  ]) {
    const result = await p.cli('brand', 'check', `--${flag}`, clip(file));
    if (!expected) assert.equal(result.code, 0, `${file}: ${JSON.stringify(result.output)}`);
    else {
      assert.equal(result.code, 2, file);
      assert.equal(result.output.error.code, 'brand_profile_invalid');
      assert.equal(result.output.error.retryable, false);
      assert.deepEqual(reasons(result), [`${flag}:${expected}`], file);
    }
  }
  assert.deepEqual((await p.cli('brand', 'check', '--logo', clip('wide.png'))).output.data.warnings, ['logo_not_square']);
  assert.equal((await p.cli('brand', 'check')).output.error.code, 'invalid_arguments');
  assert.equal((await p.cli('brand', 'check', '--profile', 'x', '--logo', 'y')).output.error.code, 'invalid_arguments');
});

test('V34: brand.json is strict and every problem is listed at once', async (t) => {
  const p = await project(t);
  const check = async (manifest, files) => p.cli('brand', 'check', '--profile', await p.profile('bad', manifest, files));
  for (const manifest of [{}, { label: 'a'.repeat(81) }, { label: 'a\nb' }, { hashtags: ['#a'] }, { hashtags: ['a', 'A'] },
    { hashtags: ['a', 'b', 'c', 'd', 'e', 'f'] }, { logo: '../logo.png' }, { label: 'a', color: 'red' }, { schemaVersion: 2, label: 'a' }]) {
    assert.deepEqual(reasons(await check(manifest)), ['profile:manifest'], JSON.stringify(manifest));
  }
  assert.deepEqual(reasons(await check({ label: 1, logo: 'logo.webp', outro: 'outro.mp4' }, { 'outro.mp4': clip('twelve.mp4') })),
    ['profile:manifest', 'logo:missing', 'outro:duration']);
  assert.deepEqual(reasons(await check({ label: 'a'.repeat(17_000) })), ['profile:too_large']);
  assert.deepEqual(reasons(await p.cli('brand', 'check', '--profile', 'nowhere')), ['profile:missing']);
  for (const manifest of [{ label: '' }, { hashtags: [] }, { logo: null }, { outro: null }, { background: null }]) {
    assert.equal((await check(manifest)).code, 0, JSON.stringify(manifest));
  }
});

test('V34-B: bad clips are refused, and a run keeps its brand', { timeout: 600_000 }, async (t) => {
  const p = await project(t);
  for (const [file, reason, actual] of [['wide.mp4', 'ratio', '1920x1080'], ['hevc.mp4', 'codec', 'hevc yuv420p'], ['twelve.mp4', 'duration', 12]]) {
    const { code, output } = await p.cli('brand', 'check', '--outro', clip(file));
    assert.equal(code, 2);
    const found = output.error.details.problems.find((entry) => entry.reason === reason);
    assert.equal(found.actual, actual);
  }
  const a = await p.profile('a', { label: '@a' });
  const b = await p.profile('b', { label: '@b' });
  p.state.answer = () => slideAnswer({ points: 6, words: 150 });
  const draft = await p.cli('generate', '--template', 'slide-mixed-a', '--text', 'Nội dung.', '--brand-profile', a);
  assert.equal(draft.code, 0, JSON.stringify(draft.output));
  const { runId, brand } = draft.output.data;
  assert.deepEqual(brand, { hash: brand.hash, label: '@a', warnings: [] });
  const conflict = await p.cli('render', '--run-id', runId, '--brand-profile', b);
  assert.deepEqual([conflict.code, conflict.output.error.code], [3, 'brand_profile_conflict']);
  assert.equal(conflict.output.error.details.pinned, brand.hash);
  assert.match(conflict.output.error.details.requested, /^[a-f0-9]{64}$/u);
  const plain = await p.cli('generate', '--template', 'slide-mixed-a', '--text', 'Nội dung khác.');
  const none = await p.cli('render', '--run-id', plain.output.data.runId, '--outro', 'none');
  assert.deepEqual([none.output.error.code, none.output.error.details.pinned], ['brand_profile_conflict', null]);
  assert.equal('brand' in plain.output.data, false);
});

// --------------------------------------------------------------- layout ----

test('V34-H: the automatic place of every mode, for the default and three custom captions', async () => {
  // Default caption, then a caption box 820 px wide that starts at y 300, 1400 and 1700.
  const CUSTOM = [300, 1400, 1700];
  const plain = [1736, 1680, 1680, 1504];
  const corner = [1680, 1680, 1680, 1504];
  const none = [null, null, null, null];
  const TABLE = {
    'frame-ai': [plain, [1720, 1680, 1680, 1504]], 'repo-frame': [plain, [1720, 1680, 1680, 1504]],
    ...Object.fromEntries(['', '-cobalt', '-editorial', '-forest', '-sunset'].map((name) => [`frame-compare-a-b${name}`, [plain, [1467, 1680, 1680, 1504]]])),
    'frame-ads-chibi': [none, none], 'frame-chibi': [none, none], 'frame-logo-outro': [corner], 'frame-story-mascot': [corner],
  };
  let modes = 0;
  for (const { id, composition } of await listTemplates({ paths: { templateDirs: [] } }, { details: true })) {
    if (composition !== 'frame') continue;
    const template = await resolveTemplate(await packDir(id));
    for (const [index, expected] of (TABLE[id] ?? [plain]).entries()) {
      const mode = templateOverlayMode(selectPresentation(template, { chibi: index === 1 }));
      modes += 1;
      if (!brandSupport(template.manifest, template.framePack?.config).logo) { assert.deepEqual(expected, none, id); continue; }
      const captions = [resolveOverlayLayout(mode).caption, ...CUSTOM.map((y) => ({ anchor: 'top', y, x: 130, width: 820 }))];
      for (const [at, caption] of captions.entries()) {
        const obstacles = overlayObstacles(mode, caption);
        const place = placeLogo(obstacles, { contentBottom: mode.autoContentBottom });
        assert.deepEqual([place.x, place.y], [840, expected[at]], `${id} chibi=${index === 1} caption ${at}`);
        assert.ok(!obstacles.some((box) => overlaps({ ...place, width: 180, height: 180 }, box)), id);
        assert.equal(place.warning, at === 3 && mode.contentBottom !== null && !(index === 1 && id.startsWith('frame-compare')) ? 'logo_over_content' : undefined,
          `${id} chibi=${index === 1} caption ${at}`);
      }
    }
  }
  assert.equal(modes, 41);
  for (const [input, y] of [
    [{ composition: 'editorial-slides' }, 1680], [{ composition: 'editorial-slides', chibi: true }, 1680],
    [{ composition: 'html-tour', generatedTour: true }, 1708], [{ composition: 'html-tour', chibi: true }, 1680],
  ]) assert.deepEqual(placeLogo(captionObstacles(input)), { x: 840, y });
  // Above and below are both taken: the place under the tag rail is left.
  assert.deepEqual(placeLogo([{ x: 130, y: 1600, width: 820, height: 152 }, { x: 800, y: 1300, width: 280, height: 200 }]), { x: 840, y: 84 });
});

test('V34-R: the flag and the list say what each of the 41 templates takes', async (t) => {
  const p = await project(t);
  assert.equal((await p.cli('ai-profiles')).output.data.supportsBrandProfile, true);
  const { templates } = (await p.cli('templates', 'list', '--details')).output.data;
  assert.equal(templates.length, 41);
  const nothing = ['ads-vertical', 'frame-ads-chibi', 'frame-chibi'];
  for (const { id, brand } of templates) {
    const takes = !nothing.includes(id);
    assert.deepEqual(brand, { logo: takes, label: takes, outro: takes }, id);
  }
  const renderer = { composition: 'frame', width: 1080, height: 1920, fps: 30 };
  assert.deepEqual(brandSupport({ outputSchema: 'frame-plan/v1', renderer: { ...renderer, frame: { branding: { enabled: false } } } }),
    { logo: false, label: false, outro: true });
  assert.deepEqual(brandSupport({ outputSchema: 'frame-plan/v1', renderer: { ...renderer, frame: { outro: { policy: 'disabled' } } } }),
    { logo: true, label: true, outro: false });
});

test('V34: resolveBranding puts the run over the template, and a plan can switch the outro off', async () => {
  const card = await resolveTemplate(join(templatesDir, 'repo-card'));
  const file = { format: 'png', sha256: 'x' };
  const of = (brand, { template = card, ...rest } = {}) => resolveBranding({ template, brand: brand && { warnings: [], ...brand }, ...rest });
  assert.deepEqual([of(undefined).label, of(undefined).logo, of(undefined).outro], ['@anhnq41', { source: 'template', assetId: 'avatar' },
    { source: 'template', assetId: 'channel-outro' }]);
  assert.equal(of({ label: '@b' }).label, '@b');
  assert.equal(of({ label: '@b' }, { style: { brandLabel: '@c' } }).label, '@c');
  assert.equal(of({ label: '@b' }, { style: { brandLabel: '' } }).label, '@b');
  assert.equal(of({ outro: null }, { style: { brandLabel: '' } }).label, '');
  assert.equal(of({ logo: null }).logo, null);
  assert.equal(of({ background: file }).background.assetId, 'brand:background');
  const mixed = await resolveTemplate(join(templatesDir, 'slide-mixed-a'));
  assert.equal(of({ background: file }, { template: mixed }).background, null, 'Mixed A has no background picture');
  assert.deepEqual([of({ background: file }).warnings, of({ background: file }, { template: mixed }).warnings], [[], ['brand_not_applied']]);
  const ai = await resolveTemplate(join(templatesDir, 'frame-ai'));
  assert.equal(of({ outro: file }, { template: ai, plan: { outro: { enabled: false } } }).outro.source, 'none');
  assert.equal(of({ outro: file }, { template: ai }).outro.assetId, 'brand:outro');
  const ads = await resolveTemplate(join(templatesDir, 'ads-vertical'));
  assert.deepEqual(of({ label: '@b' }, { template: ads }).warnings, ['brand_not_applied']);
});

// ------------------------------------------------------ pinning and IDs ----

test('V34-K: a bad clip stops every command before the Gateway and before anything is stored', async (t) => {
  const p = await project(t);
  const profile = await p.profile('bad', { outro: 'outro.mp4' }, { 'outro.mp4': clip('wide.mp4') });
  const plan = await p.plan('plan.json', cardPlan());
  for (const args of [['run', '--template', 'slide-mixed-a', '--text', 'Nội dung.'], ['generate', '--template', 'slide-mixed-a', '--text', 'Nội dung.'],
    ['render', '--plan', plan, '--template', 'repo-card']]) {
    const id = `v34-k-${args[0]}`;
    const { code, output } = await p.cli(...args, '--brand-profile', profile, '--request-id', id);
    assert.deepEqual([code, output.error.code], [2, 'brand_profile_invalid'], args[0]);
    assert.deepEqual(output.error.details.problems, [{ file: 'outro', reason: 'ratio', actual: '1920x1080', expected: '9:16' }]);
    assert.equal((await p.cli('status', '--lookup-request-id', id)).output.error.code, 'not_found');
  }
  assert.equal(p.state.prompts.length, 0);
  assert.deepEqual(await p.runs(), []);
});

test('V34-U: the flags are part of the request', { timeout: 600_000 }, async (t) => {
  const p = await project(t, { answer: () => slideAnswer({ points: 6, words: 150 }) });
  const one = await p.profile('one', { label: '@a' });
  const two = await p.profile('two', { label: '@a' });
  const plan = await p.plan('plan.json', cardPlan());
  for (const command of [['generate', '--template', 'slide-mixed-a', '--text', 'Nội dung nháp.'],
    ['run', '--template', 'slide-mixed-a', '--text', 'Nội dung video.'], ['render', '--plan', plan, '--template', 'repo-card']]) {
    const send = (...flags) => p.cli(...command, '--request-id', `v34-u-${command[0]}`, ...flags);
    const first = await send('--brand-profile', one, '--outro', clip('blue.mp4'));
    assert.equal(first.code, 0, JSON.stringify(first.output));
    const calls = p.state.prompts.length;
    for (const flags of [['--brand-profile', one, '--outro', clip('green.mp4')], ['--brand-profile', one, '--outro', 'none'],
      ['--brand-profile', two, '--outro', clip('blue.mp4')]]) {
      const { code, output } = await send(...flags);
      assert.deepEqual([code, output.error.code], [3, 'conflict'], `${command[0]} ${flags.join(' ')}`);
    }
    const again = await send('--brand-profile', one, '--outro', clip('blue.mp4'));
    assert.equal(again.output.data.runId, first.output.data.runId);
    assert.equal(p.state.prompts.length, calls);
  }
  const draft = await p.cli('generate', '--template', 'slide-mixed-a', '--text', 'Nội dung nháp khác.', '--brand-profile', one);
  const later = (...flags) => p.cli('render', '--run-id', draft.output.data.runId, '--request-id', 'v34-u-later', ...flags);
  const made = await later('--brand-profile', one);
  assert.equal(made.code, 0, JSON.stringify(made.output));
  for (const flags of [[], ['--brand-profile', two], ['--brand-profile', one, '--outro', 'none']]) {
    assert.equal((await later(...flags)).output.error.code, 'conflict', `render --run-id ${flags.join(' ')}`);
  }
  assert.equal((await later('--brand-profile', one)).code, 0);
  // `none` is a word, ./none is a file.
  await cp(clip('blue.mp4'), join(p.root, 'none'));
  const file = await p.cli('generate', '--template', 'slide-mixed-a', '--text', 'Tệp tên none.', '--outro', './none');
  assert.ok((await p.saved(file.output.data.runId)).generation.brand.outro);
});

test('V34-O and V34-Q: a resume and a later render use the pinned files', { timeout: 900_000 }, async (t) => {
  const p = await project(t);
  const profile = await fullProfile(p);
  const plan = await p.plan('plan.json', cardPlan());
  let id;
  await t.test('V34-O: the files of the profile may change after the run started', async () => {
    const marker = join(p.root, 'started');
    const stub = join(p.root, 'browser.cjs');
    await writeFile(stub, `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, '1');\nsetInterval(() => {}, 1000);\n`, { mode: 0o700 });
    await p.configure(stub);
    const stopped = p.start(['render', '--plan', plan, '--template', 'repo-card', '--brand-profile', profile]);
    for (let tries = 0; tries < 1200 && !await access(marker).then(() => true, () => false); tries += 1) await new Promise((done) => setTimeout(done, 100));
    stopped.child.kill('SIGTERM');
    assert.notEqual((await stopped.result).code, 0);
    [id] = await p.runs();
    const real = JSON.stringify(p.realBrowser);
    await writeFile(stub, `#!/usr/bin/env node\nconst r = require('node:child_process').spawnSync(${real}, process.argv.slice(2), { stdio: 'inherit' });\nprocess.exit(r.status ?? 1);\n`);
    await cp(clip('blue.mp4'), join(p.root, profile, 'outro.mp4'));
    await cp(clip('blue.png'), join(p.root, profile, 'logo.png'));

    const { brand } = (await p.saved(id)).generation;
    const pinned = join(p.runDir(id), 'references', brand.outro.file);
    assert.equal(brand.outro.file, `brand-${brand.outro.sha256}.mp4`);
    const data = await readFile(pinned);
    await rename(pinned, `${pinned}.keep`);
    await writeFile(pinned, Buffer.concat([data.subarray(0, -1), Buffer.from([data.at(-1) ^ 1])]));
    const broken = await p.cli('resume', '--run-id', id);
    assert.notEqual(broken.code, 0);
    assert.match(broken.output.error.message, /integrity mismatch/u);
    await rename(`${pinned}.keep`, pinned);

    const resumed = await p.video('resume', '--run-id', id);
    assert.ok((await colors(resumed.file)).slice(-90).every(isGreen));
    await assertLogo(resumed.file, 30, { x: 840, y: 1680 }, 'resume');
  });
  await t.test('V34-Q: render --run-id keeps the brand without AI or synthesis', async () => {
    const voices = await p.syntheses();
    await cp(clip('green.mp4'), join(p.root, profile, 'outro.mp4'));
    await cp(clip('logo.png'), join(p.root, profile, 'logo.png'));
    const plain = await p.video('render', '--run-id', id);
    const same = await p.video('render', '--run-id', id, '--brand-profile', profile);
    assert.deepEqual(plain.data.brand, same.data.brand);
    assert.deepEqual(plain.data.brand.outro, { source: 'file', seconds: 3, hasAudio: true });
    assert.deepEqual((await p.cli('status', '--run-id', id)).output.data.brand, plain.data.brand);
    assert.equal(plain.run.video.checkpoints.render.key, same.run.video.checkpoints.render.key);
    assert.deepEqual([p.state.prompts.length, await p.syntheses()], [0, voices]);
  });
});

test('V34-P: copies of a draft keep the brand', { timeout: 900_000 }, async (t) => {
  const p = await project(t, { answer: () => slideAnswer({ points: 6, words: 150 }) });
  const profile = await p.profile('brand', { label: '@kenhthu', hashtags: ['kenhthu'], logo: 'logo.png', outro: 'outro.mp4' },
    { 'logo.png': clip('logo.png'), 'outro.mp4': clip('green.mp4') });
  const draft = await p.video('generate', '--template', 'slide-mixed-a', '--text', 'Nội dung.', '--brand-profile', profile);
  assert.deepEqual(draft.plan.metadata.hashtags, ['#kenhthu', '#kit']);
  const edited = await p.plan('edited.json', { ...draft.plan, metadata: { ...draft.plan.metadata, hashtags: ['#tay'] }, contentPoints: undefined });
  const revised = await p.video('revise-draft', '--run-id', draft.run.id, '--plan', edited, '--request-id', 'v34-p-1');
  const again = await p.video('regenerate-draft', '--run-id', draft.run.id, '--request-id', 'v34-p-2');
  assert.deepEqual(revised.plan.metadata.hashtags, ['#tay'], 'a person wrote these');
  assert.deepEqual(again.plan.metadata.hashtags, ['#kenhthu', '#kit']);
  for (const { run } of [revised, again]) {
    assert.equal(run.generation.brand.hash, draft.run.generation.brand.hash);
    const { file, data } = await p.video('render', '--run-id', run.id);
    assert.ok((await colors(file)).slice(-90).every(isGreen));
    await assertLogo(file, 60, { x: 840, y: 1680 }, 'draft');
    assert.deepEqual(data.brand.logo, { x: 840, y: 1680, source: 'auto' });
  }
});

// -------------------------------------------------------------- renders ----

test('V34-A: every kind of template shows the logo, the label and the end video', { timeout: 1_800_000 }, async (t) => {
  const p = await project(t);
  const profile = ['--brand-profile', await fullProfile(p)];
  /** Logo in the first and the last scene, the outro with its tone, and no meeting with the boxes. */
  async function assertBranded({ file, run, data }, y, boxes, label) {
    const { bodyFrames, outroFrames, outroApplied, outroAssetId } = run.video.media;
    assert.deepEqual([outroFrames, outroApplied, outroAssetId], [90, true, 'brand:outro'], label);
    for (const frame of [30, bodyFrames - 20]) {
      const logo = await assertLogo(file, frame, { x: 840, y }, label);
      for (const box of boxes) assert.ok(!overlaps(logo, box), `${label}: the logo meets ${JSON.stringify(box)}`);
    }
    const shades = await colors(file);
    assert.equal(shades.length, bodyFrames + 90);
    assert.ok(shades.slice(-90).every(isGreen), `${label}: the last 90 frames`);
    assert.ok(!isGreen(shades.at(-91)), `${label}: the body`);
    const sound = await tone(file, bodyFrames / 30 + 0.1, 2.7);
    assert.ok(sound.rms > 500, label);
    near(sound.hertz, 1000, 15, `${label} tone`);
    assert.deepEqual(data.brand, { hash: run.generation.brand.hash, label: '@kenhthu', logo: { x: 840, y, source: 'auto' },
      outro: { source: 'file', seconds: 3, hasAudio: true }, warnings: [] });
  }
  /**
   * The box of a caption: the same run with and without captions. `level` is the summed RGB change that counts. It
   * lies between the soft shadow around the box and the border of the box, which depend on how light the page is.
   */
  async function captionBox(branded, frame, level) {
    const silent = await p.video('render', '--run-id', branded.run.id, ...settings({ captions: 'disabled' }));
    const [a, b] = [await frameAt(branded.file, frame), await frameAt(silent.file, frame)];
    let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
    for (let y = 1200; y < 1920; y += 1) {
      for (let x = 0; x < 1080; x += 1) {
        const [one, two] = [a.at(x, y), b.at(x, y)];
        if (Math.abs(one[0] - two[0]) + Math.abs(one[1] - two[1]) + Math.abs(one[2] - two[2]) < level) continue;
        left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
      }
    }
    assert.ok(bottom > 0, 'the caption is visible');
    return { x: left, y: top, width: right - left, height: bottom - top };
  }
  const within = (box, [reserved], label) => assert.ok(box.x >= reserved.x - 3 && box.y >= reserved.y - 3
    && box.x + box.width <= reserved.x + reserved.width + 3 && box.y + box.height <= reserved.y + reserved.height + 3, `${label}: ${JSON.stringify(box)}`);
  const slideCaptions = (lines) => lines.flatMap(({ captions }) => captions ?? []).map(({ bounds: { x, y, width, height } }) => ({ x, y, width, height }))
    .filter(({ y }) => y > 0); // The next slide is mounted far outside the frame.
  const frameCaptions = (lines) => lines.flatMap(({ caption }) => (caption ? [caption] : []));

  await t.test('V34-A: slide-mixed-a with 8 scenes', async () => {
    p.state.answer = () => slideAnswer({ points: 6, words: 150, seconds: 9 });
    const made = await p.video('run', '--template', 'slide-mixed-a', '--text', 'Nội dung slide.', ...profile, ...settings({ captions: 'segment' }));
    assert.equal(made.plan.scenes.length, 8);
    const captions = slideCaptions(made.lines);
    assert.ok(captions.length);
    for (const box of captions) within(box, captionObstacles({ composition: 'editorial-slides' }), 'slide caption');
    await assertBranded(made, 1680, captions, 'slide-mixed-a');
  });
  await t.test('V34-A: html-tour-generated', async () => {
    p.state.answer = tourAnswer({ points: 6, words: 150, seconds: 9 });
    const made = await p.video('run', '--template', 'html-tour-generated', '--text', 'Nội dung tour.', ...profile);
    // On this black page the shadow changes up to 60 levels, the dark box 90 and its border 140 or more.
    const caption = await captionBox(made, 45, 110);
    within(caption, captionObstacles({ composition: 'html-tour', generatedTour: true }), 'tour caption');
    near(caption.y + caption.height, 1700, 3, 'tour caption bottom');
    await assertBranded(made, 1708, [caption], 'html-tour-generated');
  });
  await t.test('V34-A: html-tour-chibi', async () => {
    const plan = await p.plan('tour.json', timed(await json(join(templatesDir, 'html-tour-chibi/examples/plan.json')), 2));
    const made = await p.video('render', '--plan', plan, '--template', 'html-tour-chibi', ...profile);
    const caption = await captionBox(made, 45, 240);
    within(caption, captionObstacles({ composition: 'html-tour', chibi: true }), 'static tour caption');
    near(caption.y + caption.height, 1565, 3, 'static tour caption bottom');
    await assertBranded(made, 1680, [caption, PRESENTER_ZONE.chibi], 'html-tour-chibi');
  });
  await t.test('V34-A: frame-swiss-grid', async () => {
    const plan = await p.plan('swiss.json', whitePlan('[SEC=2] Cảnh một.', '[SEC=2] Cảnh hai.'));
    const made = await p.video('render', '--plan', plan, '--template', 'frame-swiss-grid', ...profile);
    await assertBranded(made, 1736, frameCaptions(made.lines), 'frame-swiss-grid');
  });
  await t.test('V34-A: editorial-chibi-vertical', async () => {
    const plan = await p.plan('chibi.json', timed(await json(join(templatesDir, 'editorial-chibi-vertical/examples/plan.json')), 2));
    const made = await p.video('render', '--plan', plan, '--template', 'editorial-chibi-vertical', ...profile, ...settings({ captions: 'segment' }));
    const [reserved, chibi] = captionObstacles({ composition: 'editorial-slides', chibi: true });
    const captions = slideCaptions(made.lines);
    for (const box of captions) within(box, [reserved], 'Chibi slide caption');
    await assertBranded(made, 1680, [...captions, chibi], 'editorial-chibi-vertical');
  });
  await t.test('V34-A: frame-compare-a-b with Chibi', async () => {
    const plan = await p.plan('compare.json', whitePlan('[SEC=2] Cảnh một.', '[SEC=2] Cảnh hai.'));
    const made = await p.video('render', '--plan', plan, '--template', 'frame-compare-a-b', '--chibi', 'true', ...profile);
    await assertBranded(made, 1467, [...frameCaptions(made.lines), { x: 364, y: 1340, width: 320, height: 320 }], 'frame-compare-a-b');
  });
});

test('V34-A: the label can be seen on Tour and on a Frame page without a layout', { timeout: 1_200_000 }, async (t) => {
  const p = await project(t, { answer: tourAnswer({ points: 6, words: 150, seconds: 9 }) });
  const shown = await p.profile('shown', { label: '@kenhthu', outro: null });
  const empty = await p.profile('empty', { label: '', outro: null });
  const tour = await p.plan('tour.json', timed(await json(join(templatesDir, 'html-tour-chibi/examples/plan.json')), 2));
  const logo = await json(join(templatesDir, 'frame-library/frame-logo-outro/plan.json'));
  assert.ok(logo.scenes.every(({ layout }) => !layout));
  const frame = await p.plan('logo.json', timed(logo, 2));
  for (const [template, ...args] of [['html-tour-chibi', 'render', '--plan', tour], ['html-tour-generated', 'run', '--text', 'Nội dung tour.', '--rerender'],
    ['frame-logo-outro', 'render', '--plan', frame]]) {
    const [withLabel, without] = [await p.video(...args, '--template', template, '--brand-profile', shown),
      await p.video(...args, '--template', template, '--brand-profile', empty)];
    const [a, b] = [await frameAt(withLabel.file, 45), await frameAt(without.file, 45)];
    let changed = 0;
    for (let y = 0; y < 1920; y += 1) {
      for (let x = 0; x < 1080; x += 1) {
        const [one, two] = [a.at(x, y), b.at(x, y)];
        if (Math.abs(one[0] - two[0]) + Math.abs(one[1] - two[1]) + Math.abs(one[2] - two[2]) > 75) changed += 1;
      }
    }
    // Nine letters of 28 px cover more than a thousand pixels; 18% of white on a light page changes each by about 45 levels.
    assert.ok(changed > 500 && changed < 20_000, `${template}: ${changed} changed pixels`);
  }
});

test('V34-D: --outro and the outro field choose between a file, the template and nothing', { timeout: 1_200_000 }, async (t) => {
  const p = await project(t);
  const plans = { 'repo-card': await p.plan('card.json', cardPlan()), 'slide-mixed-a': await p.plan('mixed.json', slidePlan()) };
  const off = await p.profile('off', { outro: null });
  const label = await p.profile('label', { label: '@kenhthu' });
  const shown = async (template, ...flags) => {
    const { data: { brand }, run: { video: { media: made } }, file: output } = await p.video('render', '--plan', plans[template], '--template', template, ...flags);
    const frames = { none: 0, template: 79, file: 30 }[brand.outro.source];
    assert.deepEqual([made.outroFrames, made.outroApplied], [frames, frames > 0], `${template} ${flags.join(' ')}`);
    assert.equal(Number((await streams(output)).video.nb_frames), made.bodyFrames === undefined ? made.frames : made.bodyFrames + frames);
    return brand;
  };
  const nothing = { source: 'none' };
  const own = { source: 'template', seconds: 2.633, hasAudio: true };
  const file = { source: 'file', seconds: 1, hasAudio: true };
  const corner = { x: 840, y: 1680, source: 'default' };
  for (const [flags, card, mixed] of [
    [['--outro', 'none'], nothing, nothing], [['--outro', clip('blue.mp4')], file, file],
    [['--brand-profile', off], nothing, nothing], [['--brand-profile', label], own, nothing],
  ]) {
    const onCard = await shown('repo-card', ...flags);
    const onMixed = await shown('slide-mixed-a', ...flags);
    assert.deepEqual([onCard.outro, onMixed.outro], [card, mixed], flags.join(' '));
    assert.deepEqual([onCard.logo, onMixed.logo], [corner, null], flags.join(' '));
  }
});

/** SSIM of the last frames of a video against the clip it should show. */
async function outroSsim(file, source, frames) {
  const total = Number((await streams(file)).video.nb_frames);
  const { stderr } = await exec('ffmpeg', ['-nostdin', '-i', file, '-i', source, '-filter_complex',
    `[0:v]trim=start_frame=${total - frames},setpts=PTS-STARTPTS[a];[1:v]scale=1080:1920,setpts=PTS-STARTPTS[b];[a][b]ssim`, '-f', 'null', '-'], { maxBuffer: 4 * 1024 * 1024 });
  return Number(/All:([0-9.]+)/u.exec(stderr)[1]);
}

test('V34-E: the channel clip is shown without text over it', { timeout: 1_200_000 }, async (t) => {
  // Without the flag the golden tests of v10, v14 and v15 compare the end cards.
  const source = join(channel, 'channel-outro.mp4');
  const p = await project(t);
  const plan = await p.plan('plan.json', cardPlan());
  const plain = await p.video('render', '--plan', plan, '--template', 'repo-card');
  const sent = await p.video('render', '--plan', plan, '--template', 'repo-card', '--outro', source);
  const [before, now] = [await outroSsim(plain.file, source, 79), await outroSsim(sent.file, source, 79)];
  assert.ok(now >= 0.98, `repo-card ${now}`);
  assert.ok(before < now, 'the overlay is still drawn without the flag');
  const { html, camera, snapshot } = await legacyTourFixture();
  await mkdir(join(p.root, 'data/snapshots'), { recursive: true });
  await writeFile(join(p.root, 'data/snapshots', `${snapshot.snapshotId}.json`), JSON.stringify(snapshot));
  const quick = { ...camera, segments: camera.segments.map((segment) => ({ ...segment, narration: `[SEC=0.5] ${segment.narration}` })) };
  p.state.answer = (prompt) => (isPage(prompt) ? JSON.stringify({ html }) : JSON.stringify(quick));
  const tour = await p.cli('generate', '--template', 'repo-tour', '--snapshot-id', snapshot.snapshotId, '--outro', source, ...settings({ contentMode: 'long' }));
  assert.equal(tour.code, 0, JSON.stringify(tour.output));
  const drawn = await p.video('render', '--run-id', tour.output.data.runId, ...settings({ contentMode: 'long' }));
  const score = await outroSsim(drawn.file, source, 79);
  assert.ok(score >= 0.98, `repo-tour ${score}`);
});

test('V34-F: a template that takes nothing renders the same video and says so', { timeout: 1_200_000 }, async (t) => {
  const p = await project(t);
  const profile = ['--brand-profile', await fullProfile(p)];
  for (const [template, path] of [['ads-vertical', 'ads-vertical/examples/plan.json'], ['frame-chibi', 'frame-chibi/examples/plan.json'], ['frame-ads-chibi']]) {
    const plan = await p.plan(`${template}.json`, path ? timed(await json(join(templatesDir, path)), 1) : whitePlan('[SEC=1] Một cảnh.'));
    const plain = await p.video('render', '--plan', plan, '--template', template);
    const branded = await p.video('render', '--plan', plan, '--template', template, ...profile);
    const { brand } = branded.data;
    assert.deepEqual([brand.label, brand.logo, brand.outro, brand.warnings], ['@kenhthu', null, { source: 'none' }, ['brand_not_applied']], template);
    assert.equal(branded.run.video.media.frames, plain.run.video.media.frames, template);
    const { stderr } = await exec('ffmpeg', ['-nostdin', '-i', plain.file, '-i', branded.file, '-lavfi', 'ssim', '-f', 'null', '-'], { maxBuffer: 4 * 1024 * 1024 });
    assert.ok(Number(/All:([0-9.]+)/u.exec(stderr)[1]) > 0.999, template);
  }
});

test('V34-G: clips of any frame rate, silent or with late sound, keep picture and sound together', { timeout: 2_400_000 }, async (t) => {
  const p = await project(t);
  const story = await json(join(templatesDir, 'frame-story-mascot/plan.json'));
  const tour = await json(join(templatesDir, 'html-tour-chibi/examples/plan.json'));
  const sources = {
    'repo-card': ['render', '--plan', await p.plan('slide.json', cardPlan())],
    'html-tour-generated': ['run', '--text', 'Nội dung tour.'],
    'html-tour-chibi': ['render', '--plan', await p.plan('tour.json', timed(tour, 1, 1))],
    'frame-swiss-grid': ['render', '--plan', await p.plan('swiss.json', whitePlan('[SEC=1] Một cảnh.'))],
    'frame-story-mascot': ['render', '--plan', await p.plan('story.json', timed(story, 6.5, 1))],
  };
  p.state.answer = tourAnswer({ points: 6, words: 150, seconds: 3.2 });
  for (const [template, [command, ...args]] of Object.entries(sources)) {
    const fps = template === 'frame-story-mascot' ? 24 : 30;
    for (const [name, seconds] of [['fps24-late', 2.5], ['fps25-silent', 1.72], ['fps60', 1.55]]) {
      const label = `${template} ${name}`;
      const { file, run } = await p.video(command, ...args, '--template', template, '--outro', clip(`${name}.mp4`), ...(command === 'run' ? ['--rerender'] : []));
      const { bodyFrames, outroFrames } = run.video.media;
      assert.equal(outroFrames, Math.round(seconds * fps), label);
      const { video, audio } = await streams(file);
      assert.equal(Number(video.nb_frames), bodyFrames + outroFrames, label);
      near(Number(audio.duration), Number(video.duration), 1 / fps + 1024 / 48000, `${label} sound length`);
      const shades = await colors(file);
      assert.ok(shades.slice(bodyFrames).every(isGreen), `${label} picture`);
      const body = bodyFrames / fps;
      const at = async (from, length = 0.1) => (await tone(file, body + from, length)).rms;
      if (name === 'fps24-late') {
        assert.ok(await at(0.05, 0.89) < 30, `${label}: silence first`);
        assert.ok(await at(1.05) > 300, `${label}: then the tone`);
      } else if (name === 'fps25-silent') assert.ok(await at(0, seconds - 0.1) < 30, label);
      else assert.ok(await at(0.1, 1.2) > 300, label);
    }
  }
});

test('V34-I: a custom logo place needs a logo from somewhere', { timeout: 900_000 }, async (t) => {
  const p = await project(t);
  const plan = await p.plan('plan.json', whitePlan('[SEC=1] Một cảnh.'));
  const logo = { x: 60, y: 200 };
  const args = ['render', '--plan', plan, '--template', 'frame-swiss-grid', ...settings({ overlayLayout: { logo } })];
  const branded = await p.video(...args, '--brand-profile', await fullProfile(p));
  assert.deepEqual(branded.data.brand.logo, { ...logo, source: 'custom' });
  assert.deepEqual(branded.data.overlayLayout.logo, { ...logo, source: 'custom' });
  assert.deepEqual(branded.run.video.settings.overlayLayout, { logo });
  await assertLogo(branded.file, 30, logo, 'custom');
  const plain = await p.video(...args);
  assert.deepEqual(plain.data.warnings, [{ code: 'logo_not_drawn' }]);
  assert.equal(plain.run.video.settings.overlayLayout, undefined);
  const check = (...flags) => p.cli('templates', 'check-layout', '--template', 'frame-swiss-grid', '--overlay-layout', JSON.stringify({ logo }), ...flags);
  const checked = (await check()).output.data;
  assert.deepEqual([checked.valid, checked.overlayLayout.logo], [true, { ...logo, source: 'custom' }]);
  const hidden = (await check('--brand-logo', 'none')).output.data;
  assert.deepEqual([hidden.valid, hidden.overlayLayout.logo, hidden.warnings.map(({ code }) => code).includes('logo_not_drawn')], [true, null, true]);
  assert.equal((await check('--brand-logo', 'maybe')).output.error.code, 'invalid_arguments');
});

test('V34-S: a frame that is not 9:16 shows the whole clip between bars', { timeout: 900_000 }, async (t) => {
  const p = await project(t, { packs: { square: ['frame-swiss-grid', (text) => text.replace('height: 1920', 'height: 1080')] } });
  const slide = await p.plan('slide.json', slidePlan());
  const wide = await p.video('render', '--plan', slide, '--template', 'slide-mixed-a', '--outro', clip('green.mp4'), ...settings({ width: 1920, height: 1080 }));
  const square = await p.video('render', '--plan', await p.plan('frame.json', whitePlan('[SEC=1] Một cảnh.')), '--template', 'square', '--outro', clip('green.mp4'));
  for (const [{ file, run }, width, label] of [[wide, 1920, 'slide'], [square, 1080, 'frame']]) {
    const frame = await frameAt(file, run.video.media.bodyFrames + 45, { width, height: 1080 });
    const green = Array.from({ length: width }, (_, x) => x).filter((x) => isGreen([...frame.at(x, 540)]));
    near(green.length, 1080 * 9 / 16, 4, `${label} clip width`);
    near(green[0], (width - 607.5) / 2, 4, `${label} left bar`);
    assert.ok(isGreen([...frame.at(width / 2, 4)]) && isGreen([...frame.at(width / 2, 1075)]), `${label} full height`);
  }
});

test('V34-V: the logo moves away from a custom caption', { timeout: 900_000 }, async (t) => {
  const p = await project(t);
  const layout = { caption: { anchor: 'top', y: 1600, x: 130, width: 820 } };
  const check = async (...flags) => (await p.cli('templates', 'check-layout', '--template', 'frame-ai', '--chibi', 'false',
    '--overlay-layout', JSON.stringify(layout), ...flags)).output.data;
  assert.equal((await check()).valid, false);
  const auto = await check('--brand-logo', 'auto');
  assert.deepEqual([auto.valid, auto.overlayLayout.logo], [true, { x: 840, y: 1404, source: 'auto' }]);
  assert.ok(auto.warnings.some(({ code }) => code === 'logo_over_content'));
  const none = await check('--brand-logo', 'none');
  assert.deepEqual([none.valid, none.overlayLayout.logo], [true, null]);
  const plan = await p.plan('plan.json', whitePlan('[SEC=1] Một cảnh.'));
  const { file, data } = await p.video('render', '--plan', plan, '--template', 'frame-ai', '--chibi', 'false', ...settings({ overlayLayout: layout }),
    '--brand-profile', await p.profile('logo', { logo: 'logo.png', outro: null }, { 'logo.png': clip('logo.png') }));
  await assertLogo(file, 30, { x: 840, y: 1404 }, 'moved');
  assert.deepEqual(data.brand.logo, { x: 840, y: 1404, source: 'auto' });
  assert.deepEqual(data.brand.warnings, ['logo_over_content']);
});

test('V34-W: an empty label setting does not hide the label of a profile', { timeout: 900_000 }, async (t) => {
  const p = await project(t);
  const plan = await p.plan('plan.json', cardPlan());
  const profile = ['--brand-profile', await p.profile('label', { label: '@kenhthu', outro: null })];
  const args = ['render', '--plan', plan, '--template', 'repo-card', ...settings({ brandLabel: '' })];
  const first = await p.video(...args, ...profile);
  const again = await p.video('render', '--run-id', first.run.id, ...settings({ brandLabel: '' }));
  const bare = await p.video(...args, '--outro', 'none');
  assert.deepEqual([first, again, bare].map(({ data }) => data.brand.label), ['@kenhthu', '@kenhthu', '']);
  // The namecard of the first seconds is the only difference between the two videos.
  const [shown, hidden] = [await frameAt(first.file, 40), await frameAt(bare.file, 40)];
  let changed = 0;
  for (let y = 0; y < 1920; y += 4) for (let x = 0; x < 1080; x += 4) if (Math.abs(shown.at(x, y)[0] - hidden.at(x, y)[0]) > 40) changed += 1;
  assert.ok(changed > 100, String(changed));
});

// ------------------------------------------------ hashtags and duration ----

/** An app in this process with a fake Gateway; `voiceOnly` stops after the measured narration. */
async function writer(t, answer) {
  const p = await project(t);
  const config = await loadConfig(join(p.root, 'contentkit.yaml'), { env: { ...process.env,
    [ENV_LOCK_FILE]: join(p.root, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(p.root, 'lock-state') } });
  p.state.answer = answer;
  await writeFile(join(p.root, 'source.txt'), facts.join(' '));
  await mkdir(join(p.root, 'inputs'), { recursive: true });
  const app = createApp(config);
  return { ...p, app, async start(command, template, options) {
    let id;
    let error;
    const first = p.state.prompts.length;
    await app[command]({ source: { kind: 'text', value: facts.join(' ') }, template, language: 'vi' },
      { voiceOnly: true, rerender: true, onPrepared: (runId) => { id = runId; }, ...options }).catch((reason) => { error = reason; });
    const run = await app.tryStatus(id);
    return { error, run, record: run?.generation.durationPolicy, prompts: p.state.prompts.slice(first),
      plan: run?.artifacts && await json(join(p.runDir(id), 'generation/plan.json')) };
  } };
}
const inTurn = (...answers) => {
  let index = 0;
  return () => answers[Math.min(index++, answers.length - 1)];
};

test('V34-L: the hashtags of the profile replace the two tags of the prompts', { timeout: 600_000 }, async (t) => {
  const tags = ['devnguoilao', 'anhnq41', 'AI', 'ai'];
  const retag = (answer) => {
    const value = JSON.parse(answer);
    if (value.tiktokHashtags) value.tiktokHashtags = tags;
    else value.tiktokMetadata.hashtags = tags;
    return JSON.stringify(value);
  };
  const plan = { points: 3, words: 128, seconds: 51 };
  const w = await writer(t, (prompt) => {
    if (isPage(prompt)) return tourPage(5);
    if (prompt.includes('final UI quality gate') || prompt.includes('narrative quality gate')) return storyAnswer();
    if (prompt.includes('## PLANNING STATS')) return retag(framePlanAnswer(plan));
    if (prompt.includes('[HTML OUTLINE]') || prompt.includes('Camera phase.')) return retag(cameraAnswer(plan));
    return prompt.includes('tiktokMetadata') && !prompt.includes('"brief"') ? retag(slideAnswer(plan)) : frameHtml;
  });
  const profile = await w.profile('tags', { hashtags: ['kenhthu', 'ai'] });
  const empty = await w.profile('empty', { hashtags: [] });
  for (const template of ['slide-mixed-a', 'html-tour-generated', 'frame-swiss-grid']) {
    for (const [dir, expected] of [[profile, ['#kenhthu', '#ai']], [empty, ['#AI']]]) {
      const { error, plan: stored, run } = await w.start('run', template, { brandProfile: join(w.root, dir), videoSettings: { durationPolicy: 'content' } });
      assert.ifError(error);
      // The tag rail and publish-meta.json both read the stored plan.
      assert.deepEqual(stored.metadata.hashtags, expected, `${template} ${dir}`);
      assert.deepEqual((await json(join(w.runDir(run.id), 'generation/metadata.json'))).hashtags, expected);
    }
  }
  const many = { metadata: { hashtags: Array.from({ length: 30 }, (_, index) => `#t${index}`) } };
  assert.equal(applyBrandHashtags(many, ['a', 'b']).metadata.hashtags.length, 30);
});

test('V34-M: a 10-second outro narrows the length of a content video', { timeout: 600_000 }, async (t) => {
  const w = await writer(t, () => slideAnswer({ points: 10, words: 355, seconds: 165 }));
  const options = { outro: clip('ten.mp4'), videoSettings: { durationPolicy: 'content' } };
  const fits = await w.start('run', 'slide-mixed-a', options);
  assert.ifError(fits.error);
  near(fits.record.totalSeconds, 175, 0.35, 'total');
  assert.deepEqual([fits.record.outroSeconds, fits.record.repairs, fits.prompts.length], [10, { estimated: 0, measured: 0, replans: 0 }, 1]);
  w.state.answer = inTurn(slideAnswer({ points: 10, words: 355, seconds: 172 }), slideAnswer({ points: 10, words: 355, seconds: 150, tag: 'b' }));
  const long = await w.start('run', 'slide-mixed-a', options);
  assert.ifError(long.error);
  assert.equal(long.record.repairs.measured, 1);
  near(long.record.totalSeconds, 160, 0.35, 'repaired total');
  w.state.answer = () => slideAnswer({ points: 10, words: 355, seconds: 172 });
  const never = await w.start('run', 'slide-mixed-a', options);
  assert.equal(never.error.code, 'duration_out_of_range');
  assert.equal(never.run.artifacts, undefined);
});

test('V34-N: the fixed policy counts an outro the template does not have', { timeout: 600_000 }, async (t) => {
  const w = await writer(t, () => slideAnswer({ points: 10, words: 400, seconds: 175 }));
  const options = { outro: clip('ten.mp4'), videoSettings: { contentMode: 'short' } };
  const { error, prompts, run } = await w.start('run', 'slide-mixed-a', options);
  assert.equal(error.code, 'duration_out_of_range');
  assert.equal(run.artifacts, undefined);
  assert.match(error.message, /185\.\d giây/u);
  // The target of 150 seconds leaves 140 for the narration: 400 words in 175 seconds become 320.
  const words = [...prompts[1].matchAll(/(\d+) tiếng/gu)].map(([, count]) => Number(count));
  assert.ok(words.some((count) => Math.abs(count - 320) <= 3), `${words}`);
  const without = await w.start('run', 'slide-mixed-a', { videoSettings: options.videoSettings });
  assert.ifError(without.error);
});

test('V34-T: the estimate counts the outro before any voice is made', { timeout: 900_000 }, async (t) => {
  const answers = () => inTurn(slideAnswer({ points: 10, words: 443, seconds: 177 }), slideAnswer({ points: 10, words: 400, seconds: 160, tag: 'b' }));
  const w = await writer(t, answers());
  const videoSettings = { durationPolicy: 'content' };
  const branded = await w.start('generate', 'slide-mixed-a', { outro: clip('ten.mp4'), videoSettings });
  assert.ifError(branded.error);
  assert.deepEqual([branded.record.repairs.estimated, branded.record.outroSeconds, branded.record.outcome], [1, null, 'not_measured']);
  assert.match(branded.prompts[1], /106\.5 đến 170\.0 giây/u);
  assert.equal(await w.syntheses(), 0);
  w.state.answer = answers();
  const plain = await w.start('generate', 'slide-mixed-a', { videoSettings });
  assert.ifError(plain.error);
  assert.deepEqual([plain.record.repairs.estimated, plain.prompts.length], [0, 1]);
  const { run } = await w.video('render', '--run-id', branded.run.id, ...settings({ width: 360, height: 640, fps: 12 }));
  near(run.video.media.durationSeconds, 170, 1, 'video length');
  assert.equal(run.generation.durationPolicy.outroSeconds, 10);
});
