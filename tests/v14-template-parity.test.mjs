import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test as nodeTest } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { ENV_LOCK_FILE, ENV_LOCK_STATE_DIR, resolveTemplate } from '../src/app/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import { slideLayouts } from '../src/contracts/slide-styles.mjs';
import { validateTemplatePlan } from '../src/services/template.mjs';
import { assemblePrompt, assembleTourPagePrompt, decodePlan } from '../src/services/generation.mjs';
import { hasCommands } from '../src/services/content-units.mjs';
import { attachGeneratedTour, tourThemeFor } from '../src/services/media/generated-tour.mjs';
import { facts, slideAnswer } from './support/content-plans.mjs';

// CI splits this file over three jobs (TEST_SHARD=1..3); the slowest test has job 1 to itself.
// Without TEST_SHARD every test runs.
const shard = Number(process.env.TEST_SHARD || 0);
let count = 0;
function test(name, ...rest) {
  const mine = name.startsWith('slide with Chibi') ? 1 : 2 + (count++ % 2);
  if (!shard || shard === mine) nodeTest(name, ...rest);
}

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const templates = fileURLToPath(new URL('../templates/', import.meta.url));

const speech = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) {
  console.log('vieneu-parity-fixture');
} else {
  const jobs = readFileSync(value('--test_list'), 'utf8').trim().split('\\n').map(JSON.parse);
  for (const [index, { id }] of jobs.entries()) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
      'sine=frequency=' + (440 + 40 * index) + ':sample_rate=24000', '-t', process.env.PARITY_SECONDS || '0.6', join(value('--res_dir'), id + '.wav')]);
  }
}
`;

const metadata = { title: 'Mẫu video', description: 'Kiểm thử mẫu video.', hashtags: ['#Kit'] };
const layouts = {
  image: { kind: 'image', heading: 'Sơ đồ', assetId: 'domain-card', alt: 'Sơ đồ tên miền' },
  title: { kind: 'title', heading: 'Mở đầu', subheading: 'Giới thiệu nhanh' },
  bullets: { kind: 'bullets', heading: 'Ba ý chính', items: ['Một', 'Hai', 'Ba'] },
  workflow: { kind: 'workflow', heading: 'Luồng xử lý', steps: [{ title: 'Nhận', detail: 'Nhận dữ liệu' }, { title: 'Xử lý', detail: 'Chạy tác vụ' }] },
  code: { kind: 'code', heading: 'Mã nguồn', lines: ['const a = 1;', 'run(a);'], lang: 'js', highlight: [2] },
  comparison: { kind: 'comparison', heading: 'So sánh', left: { title: 'Cũ', points: ['Chậm'] }, right: { title: 'Mới', points: ['Nhanh'] } },
  quiz: { kind: 'quiz', heading: 'Chọn đáp án', options: ['A', 'B', 'C'], answer: 2, explanation: 'B đúng' },
  stat: { kind: 'stat', heading: 'Số liệu', value: 40, unit: '%', label: 'Giảm độ trễ' },
  timeline: { kind: 'timeline', heading: 'Lịch sử', items: [{ time: '2024', label: 'Ra mắt' }, { time: '2025', label: 'Bản 2', status: 'ok' }] },
  chart: { kind: 'chart', heading: 'Biểu đồ', chart: 'bar', items: [{ label: 'A', value: 3 }, { label: 'B', value: 5 }] },
  logos: { kind: 'logos', heading: 'Công cụ', items: [{ label: 'Node' }, { label: 'Remotion' }] },
  stickman: { kind: 'stickman', heading: 'Nhân vật', keyword: 'API', action: 'point', prop: 'screen' },
  terminal: { kind: 'terminal', heading: 'Cài đặt', command: 'npm install kit', output: ['added 1 package'] },
  kinetic: { kind: 'kinetic', heading: 'Nhấn mạnh', phrases: ['Nhanh', 'Gọn'] },
  sketch: { kind: 'sketch', heading: 'Phác thảo', steps: ['Ý tưởng', 'Bản nháp'] },
};
const slidePlan = (kinds) => ({
  schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata,
  scenes: kinds.map((kind) => ({ id: `scene-${kind}`, narration: `Cảnh ${kind} trình bày một ý ngắn gọn.`, layout: layouts[kind] })),
});

async function loadTemplate(id) {
  return resolveTemplate(join(templates, id));
}

test('Slide styles accept only their own scene kinds and algorithm needs a walkthrough plus code', async () => {
  for (const [style, id] of [['standard', 'editorial-vertical'], ['mixed-a', 'slide-mixed-a'], ['algorithm', 'slide-algorithm']]) {
    const template = await loadTemplate(id);
    const kinds = slideLayouts[style].filter((kind) => kind !== 'image' && kind !== 'repo');
    if (style === 'algorithm') {
      assert.ok(validateTemplatePlan(template, slidePlan(kinds), 'plan'));
      assert.throws(() => validateTemplatePlan(template, slidePlan(['title', 'bullets', 'quiz']), 'plan'), /algorithm walkthrough/u);
      assert.throws(() => validateTemplatePlan(template, slidePlan([...kinds, 'chart']), 'plan'), /outside algorithm/u);
    } else {
      assert.ok(validateTemplatePlan(template, slidePlan(kinds), 'plan'), style);
    }
    if (style === 'standard') {
      assert.throws(() => validateTemplatePlan(template, slidePlan([...kinds, 'stickman']), 'plan'), /outside standard/u);
    }
  }
});

async function project(t, responses, extraEnv = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-parity-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pythonBin = join(root, 'voice.cjs');
  await writeFile(pythonBin, speech, { mode: 0o700 });
  const prompts = [];
  let calls = 0;
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/catalog') {
      res.end(JSON.stringify({ entries: [{ workspace_id: 'parity', provider: 'codex', status: 'ready' }] }));
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    prompts.push(JSON.parse(body).prompt);
    const next = responses[Math.min(calls, responses.length - 1)];
    calls += 1;
    res.end(JSON.stringify({ run_id: `parity-${calls}`, provider: 'codex', text: JSON.stringify(next) }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await writeFile(join(root, 'contentkit.yaml'), stringify({
    schemaVersion: 1,
    ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: `http://127.0.0.1:${server.address().port}`, provider: 'codex', workspaceId: 'parity',
    } } },
    captions: { mode: 'segment', language: 'vi' },
    tts: { defaultProfileByLanguage: { vi: 'fixture' }, profiles: { fixture: {
      engine: 'vieneu', language: 'vi', pythonBin, model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo', voice: { kind: 'model-default' },
    } } },
  }));
  const env = { ...process.env, ...extraEnv, [ENV_LOCK_FILE]: join(root, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(root, 'lock-state') };
  async function cliRun(args) {
    const child = spawn(process.execPath, [cli, ...args, '--json'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const [code] = await once(child, 'close');
    assert.ok(stdout.trim(), stderr);
    return { code, output: validate('command-result/v1', JSON.parse(stdout)), stderr };
  }
  const pack = async (id, size) => {
    const target = join(root, id);
    await cp(join(templates, id), target, { recursive: true });
    const manifest = join(target, 'template.yaml');
    await writeFile(manifest, (await readFile(manifest, 'utf8'))
      .replace(/width: \d+/u, `width: ${size.width}`).replace(/height: \d+/u, `height: ${size.height}`)
      .replace(/fps: \d+/u, 'fps: 6'));
    return target;
  };
  return { root, cliRun, pack, prompts, calls: () => calls, setResponses: (next) => { responses = next; calls = 0; }, runs: join(root, 'data/runs'), exports: join(root, 'exports') };
}

async function probe(file) {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration',
    '-of', 'json', file]);
  const info = JSON.parse(stdout);
  return {
    duration: Number(info.format.duration),
    video: info.streams.find(({ codec_type: type }) => type === 'video'),
    audio: info.streams.find(({ codec_type: type }) => type === 'audio'),
  };
}

test('Slide Hỗn hợp A renders every scene kind to an MP4 with audio', { timeout: 300_000 }, async (t) => {
  const p = await project(t, [slidePlan(slideLayouts['mixed-a'])]);
  const target = await p.pack('slide-mixed-a', { width: 360, height: 640 });
  await cp(join(templates, 'editorial-vertical', 'assets'), join(target, 'assets'), { recursive: true });
  const manifest = join(target, 'template.yaml');
  await writeFile(manifest, (await readFile(manifest, 'utf8')) + 'assetsDir: assets\n');
  const { code, output, stderr } = await p.cliRun(['run', '--template-path', target, '--text', 'Nội dung kiểm thử cho mọi loại cảnh.']);
  assert.equal(code, 0, JSON.stringify(output) + stderr);
  const { video } = output.data;
  const info = await probe(video.output);
  assert.equal(info.video.width, 360);
  assert.equal(info.video.height, 640);
  assert.ok(info.audio);
  assert.ok(info.duration >= 15 * 0.6 - 0.5);
  t.diagnostic(`Slide mixed-a: ${info.duration}s ${info.video.width}x${info.video.height}`);
});

test('CLI loops and ducks optional music while keeping the pinned audio on rerender', { timeout: 120_000 }, async (t) => {
  const plan = slidePlan(['title', 'bullets']);
  const p = await project(t, [plan]);
  const target = await p.pack('editorial-vertical', { width: 360, height: 640 });
  const music = join(p.root, 'review-music.mp3');
  await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=1200:sample_rate=48000', '-af', 'volume=6',
    '-t', '0.35', music]);
  const setup = ['--template-path', target];
  const quiet = await p.cliRun(['run', ...setup, '--text', 'Nguồn thử không ghép nhạc.']);
  assert.equal(quiet.code, 0, JSON.stringify(quiet.output) + quiet.stderr);
  const mixed = await p.cliRun(['run', ...setup, '--text', 'Nguồn thử có ghép nhạc.', '--music-file', music]);
  assert.equal(mixed.code, 0, JSON.stringify(mixed.output) + mixed.stderr);
  const { runId, video } = mixed.output.data;
  const state = JSON.parse(await readFile(join(p.runs, runId, 'run.json'), 'utf8'));
  assert.equal(state.video.settings.backgroundMusic.volume, 0.14);
  assert.equal((await probe(video.output)).duration, (await probe(quiet.output.data.video.output)).duration);
  async function trackLevel(file) {
    const { stderr } = await exec('ffmpeg', ['-hide_banner', '-i', file, '-vn',
      '-af', 'bandpass=f=1200:width_type=h:w=25,volumedetect', '-f', 'null', '-']);
    return Number(stderr.match(/mean_volume: (-?[\d.]+) dB/u)?.[1]);
  }
  const mixedLevel = await trackLevel(video.output);
  const quietLevel = await trackLevel(quiet.output.data.video.output);
  t.diagnostic(`music level ${mixedLevel} dB vs ${quietLevel} dB`);
  assert.ok(mixedLevel > quietLevel + 8);
  await rm(music);
  const lower = await p.cliRun(['render', '--run-id', runId, '--video-settings', '{"musicVolume":7}']);
  assert.equal(lower.code, 0, JSON.stringify(lower.output) + lower.stderr);
  const after = JSON.parse(await readFile(join(p.runs, runId, 'run.json'), 'utf8'));
  assert.equal(after.video.settings.backgroundMusic.hash, state.video.settings.backgroundMusic.hash);
  assert.equal(after.video.settings.backgroundMusic.volume, 0.07);
  assert.ok(await trackLevel(after.video.output) < await trackLevel(video.output) - 3);
});

// A generated page is a column of 1080x1920 tiles; each scene shows one tile.
const tourPage = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#0b1020;color:#e6edf3;font-family:sans-serif}
section{box-sizing:border-box;padding:120px 64px;font-size:64px}
pre{font-size:48px}
</style></head><body>
<section id="intro" data-tour-tile class="aspect-[9/16] w-[1080px]">Giới thiệu công cụ chạy cục bộ</section>
<section id="code" data-tour-tile class="aspect-[9/16] w-[1080px]"><pre><span data-line="1">npm install kit</span>
<span data-line="2">kit run</span></pre></section>
<section id="result" data-tour-tile class="aspect-[9/16] w-[1080px]">Kết quả hiển thị ngay</section>
</body></html>`;
const tourPlan = {
  schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata,
  camera: { padding: 24, transitionMs: 200, kenBurns: false },
  scenes: [
    { id: 'one', narration: 'Giới thiệu công cụ.', focus: { selector: '#intro' } },
    { id: 'two', narration: 'Cài đặt và chạy.', focus: { selector: '#code' }, lineFocus: [2], emphasis: 'focus' },
    { id: 'three', narration: 'Xem kết quả.', focus: { selector: '#result' }, annotation: 'circle' },
  ],
};

test('Generated HTML Tour saves its page and camera, renders offline and keeps both in the snapshot', { timeout: 300_000 }, async (t) => {
  const p = await project(t, [{ html: tourPage }, tourPlan]);
  const target = await p.pack('html-tour-generated', { width: 360, height: 640 });
  const { code, output, stderr } = await p.cliRun(['run', '--template-path', target, '--text', 'Hướng dẫn cài đặt công cụ.']);
  assert.equal(code, 0, JSON.stringify(output) + stderr);
  assert.equal(p.calls(), 2, 'page and camera are two separate AI phases');
  assert.match(p.prompts[1], /#code/u);
  const info = await probe(output.data.video.output);
  assert.ok(info.audio);
  assert.ok(info.duration > 1.5);
  const state = JSON.parse(await readFile(join(p.runs, output.data.runId, 'run.json'), 'utf8'));
  assert.ok(state.generation.tourPage, 'page checkpoint is stored with the run');
  const voice = state.video.checkpoints.voice.dir;
  const captions = state.video.checkpoints.captions.dir;
  const timing = JSON.parse(await readFile(join(voice, 'timing.json'), 'utf8'));
  const { cues } = JSON.parse(await readFile(join(captions, 'captions.json'), 'utf8'));
  assert.deepEqual(cues, timing.scenes.map((interval, i) => ({ ...interval, text: tourPlan.scenes[i].narration })));
  assert.ok(Math.abs(info.duration - timing.totalFrames / timing.fps) <= 1 / timing.fps);
  t.diagnostic(`HTML Tour: ${info.duration}s ${info.video.width}x${info.video.height}, ${cues.length} cues`);
});

test('Generated HTML Tour rejects pages that need the network before Chromium starts', async (t) => {
  const remote = tourPage.replace('<body>', '<body><img src="https://example.com/a.png">');
  const p = await project(t, [{ html: remote }]);
  const target = await p.pack('html-tour-generated', { width: 360, height: 640 });
  const { code, output } = await p.cliRun(['run', '--template-path', target, '--text', 'Nguồn.']);
  assert.notEqual(code, 0);
  assert.equal(output.ok, false);
});

async function frameHash(video, seconds) {
  const { stdout } = await exec('ffmpeg', ['-v', 'error', '-ss', String(seconds), '-i', video, '-frames:v', '1',
    '-f', 'image2pipe', '-vcodec', 'png', '-'], { encoding: 'buffer', maxBuffer: 20_000_000 });
  assert.ok(stdout.length > 800, 'frame must contain rendered content');
  return createHash('sha256').update(stdout).digest('hex');
}

test('Slide frames differ between code, terminal and chart scenes and keep captions', { timeout: 300_000 }, async (t) => {
  const kinds = ['code', 'terminal', 'chart', 'stat'];
  const p = await project(t, [slidePlan(kinds)], { PARITY_SECONDS: '2' });
  const target = await p.pack('slide-mixed-a', { width: 360, height: 640 });
  const { code, output, stderr } = await p.cliRun(['run', '--template-path', target, '--text', 'Nguồn có số liệu 40 và 60.']);
  assert.equal(code, 0, JSON.stringify(output) + stderr);
  const state = JSON.parse(await readFile(join(p.runs, output.data.runId, 'run.json'), 'utf8'));
  const { cues } = JSON.parse(await readFile(join(state.video.checkpoints.captions.dir, 'captions.json'), 'utf8'));
  assert.deepEqual(cues.map(({ text }) => text), slidePlan(kinds).scenes.map(({ narration }) => narration));
  const hashes = await Promise.all(kinds.map((_, index) => frameHash(output.data.video.output, index * 2 + 1)));
  assert.equal(new Set(hashes).size, kinds.length);
});

function trendingReadme(withNumbers) {
  const filler = Array(14).fill('Demo giúp nhóm kiểm tra dữ liệu đầu vào và giải thích từng bước xử lý cho người mới bắt đầu.').join(' ');
  return ['# Demo', filler, '## Cài đặt', '```sh', 'npm install demo-kit', 'demo-kit run', '```',
    withNumbers ? 'Độ trễ giảm 40 phần trăm so với 60 phần trăm trước đó.' : 'Công cụ chạy hoàn toàn cục bộ.',
    filler].join('\n\n');
}
function trendingPlan(kinds) {
  const narration = (i) => `Cảnh ${i} ` + Array(6).fill(`bước ${i} giải thích một ý riêng của repo`).join(' ');
  const scenes = [{ kind: 'repo', heading: 'Demo', repository: 'org/demo', subheading: 'Giới thiệu' }, layouts.workflow,
    ...kinds.map((kind) => layouts[kind])];
  return {
    schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata,
    scenes: scenes.map((layout, i) => ({ id: `trending-${i}`, narration: narration(i), layout })),
  };
}

async function trendingProject(t, plans, withNumbers) {
  const p = await project(t, plans, { PARITY_SECONDS: "21" });
  const snapshotId = 'snap-4321e549-cd3e-4c57-9d21-de9db26a53f2';
  const text = trendingReadme(withNumbers);
  const digest = createHash('sha256').update(text).digest('hex');
  const dir = join(p.root, 'data', 'snapshots');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${snapshotId}.json`), JSON.stringify({
    schemaVersion: 1, snapshotId, kind: 'url', collector: 'github-trending', state: 'ready',
    reader: 'github-readme', sourceKey: 'github:org/demo', sourceHash: digest, sha256: digest,
    provenance: { repo: { displayName: 'org/demo' } }, text,
  }));
  return { p, snapshotId };
}

for (const [id, withNumbers, kinds] of [
  ['slide-algorithm', false, ['terminal', 'code', 'comparison', 'sketch', 'quiz', 'stickman']],
  ['slide-mixed-a', true, ['terminal', 'stat', 'chart', 'timeline', 'logos', 'kinetic']],
]) {
  test(`GitHub Trending drives ${id} with a ${withNumbers ? 'numeric' : 'number-free'} README to a 150-180 s video`, { timeout: 600_000 }, async (t) => {
    const plan = trendingPlan(kinds);
    const terminal = plan.scenes.find(({ layout }) => layout.kind === 'terminal');
    if (terminal) terminal.layout = { ...terminal.layout, command: 'npm install demo-kit', output: ['added 1 package'] };
    const codeScene = plan.scenes.find(({ layout }) => layout.kind === 'code');
    if (codeScene) codeScene.layout = { ...codeScene.layout, lines: ['demo-kit run'], highlight: [1] };
    const stat = plan.scenes.find(({ layout }) => layout.kind === 'stat');
    if (stat) stat.layout = { ...stat.layout, value: 40 };
    const chart = plan.scenes.find(({ layout }) => layout.kind === 'chart');
    if (chart) chart.layout = { ...chart.layout, items: [{ label: 'Trước', value: 60 }, { label: 'Sau', value: 40 }] };
    const { p, snapshotId } = await trendingProject(t, [plan], withNumbers);
    const target = await p.pack(id, { width: 360, height: 640 });
    const { code, output, stderr } = await p.cliRun(['run', '--template-path', target, '--snapshot-id', snapshotId]);
    assert.equal(code, 0, JSON.stringify(output) + stderr);
    const info = await probe(output.data.video.output);
    assert.ok(info.duration >= 150 && info.duration < 180, String(info.duration));
    assert.ok(info.audio);
    t.diagnostic(`${id}: ${info.duration}s ${info.video.width}x${info.video.height}`);
  });
}

test('GitHub Trending rejects chart values that the README does not contain', { timeout: 300_000 }, async (t) => {
  const plan = trendingPlan(['terminal', 'chart', 'timeline', 'logos', 'kinetic', 'sketch']);
  plan.scenes.find(({ layout }) => layout.kind === 'terminal').layout.command = 'npm install demo-kit';
  plan.scenes.find(({ layout }) => layout.kind === 'chart').layout.items = [{ label: 'A', value: 77 }, { label: 'B', value: 88 }];
  const { p, snapshotId } = await trendingProject(t, [plan], false);
  const target = await p.pack('slide-mixed-a', { width: 360, height: 640 });
  const { code, output } = await p.cliRun(['run', '--template-path', target, '--snapshot-id', snapshotId]);
  assert.notEqual(code, 0);
  assert.equal(output.error?.code, 'trending_needs_review');
});

const wideTourPage = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#fff7e6;color:#222;font-family:serif}
section{box-sizing:border-box;display:flex;flex-wrap:wrap;align-content:flex-start;padding:48px}
div{width:46%;margin:2%;padding:24px;background:#ffd166;font-size:52px;box-sizing:border-box}
</style></head><body>
<section id="intro" data-tour-tile class="aspect-[9/16] w-[1080px]"><div>Giới thiệu bố cục hai cột</div><div>Cột phải</div></section>
<section id="code" data-tour-tile class="aspect-[9/16] w-[1080px]"><div><pre><span data-line="1">npm install kit</span>
<span data-line="2">kit run</span></pre></div></section>
<section id="result" data-tour-tile class="aspect-[9/16] w-[1080px]"><div>Kết quả ở cột bên phải</div></section>
</body></html>`;
const effectPlan = structuredClone(tourPlan);
effectPlan.scenes[0].cursor = { from: { x: 100, y: 100 }, to: { x: 500, y: 300 }, kind: 'click' };

test('Generated HTML Tour handles two different layouts with the same tile IDs and cursor, annotation and line effects', { timeout: 400_000 }, async (t) => {
  const first = await project(t, [{ html: tourPage }, effectPlan]);
  const second = await project(t, [{ html: wideTourPage }, effectPlan]);
  const results = [];
  for (const p of [first, second]) {
    const target = await p.pack('html-tour-generated', { width: 360, height: 640 });
    const { code, output, stderr } = await p.cliRun(['run', '--template-path', target, '--text', 'Hướng dẫn cài đặt công cụ.']);
    assert.equal(code, 0, JSON.stringify(output) + stderr);
    results.push(output.data.video.output);
  }
  assert.notEqual(await frameHash(results[0], 1), await frameHash(results[1], 1));
});

test('Generated HTML Tour resumes after a failed camera phase without asking for the page again', { timeout: 300_000 }, async (t) => {
  const p = await project(t, [{ html: tourPage }, { scenes: [] }]);
  const target = await p.pack('html-tour-generated', { width: 360, height: 640 });
  const failed = await p.cliRun(['run', '--template-path', target, '--text', 'Hướng dẫn cài đặt công cụ.']);
  assert.notEqual(failed.code, 0);
  const [runId] = await readdir(p.runs);
  p.setResponses([tourPlan]);
  const resumed = await p.cliRun(['resume', '--run-id', runId]);
  assert.equal(resumed.code, 0, JSON.stringify(resumed.output) + resumed.stderr);
  assert.equal(p.calls(), 1, 'only the camera phase is requested again');
  assert.match(p.prompts.at(-1), /Camera phase/u);
  assert.ok(resumed.output.data.video?.output ?? resumed.output.data.runId);
});

const generatedSource = { kind: 'text', text: 'Hai nhóm skill phối hợp với nhau. Agent tự chọn skill khi phù hợp.', provenance: { kind: 'text' } };
const generatedConfig = { maxPromptChars: 200_000 };

test('Tour page prompt carries the legacy tile recipes and pb-96 rule; with Chibi the band y>=1536 stays empty', async () => {
  const template = await loadTemplate('html-tour-generated');
  const { prompt } = assembleTourPagePrompt(generatedSource, template, generatedConfig, false, { theme: 'stat', chibi: false });
  for (const recipe of ['### Workflow tile (numbered vertical chain)', '### List tile (bullet dots)', '### Terminal demo tile']) {
    assert.ok(prompt.includes(recipe), recipe);
  }
  assert.match(prompt, /px-16 pt-16 pb-96/u);
  assert.match(prompt, /^TARGET LANG: vi$/mu);
  assert.match(prompt, /^TARGET THEME: stat$/mu);
  assert.doesNotMatch(prompt, /__TAILWIND_PATH__|AVAILABLE IMAGES/u);
  assert.match(prompt, /\[SCRIPT START\]\nHai nhóm skill/u);
  assert.doesNotMatch(prompt, /1536/u);

  const chibi = assembleTourPagePrompt(generatedSource, template, generatedConfig, false, { theme: 'repo', chibi: true }).prompt;
  assert.match(chibi, /y\s*≥\s*1536/u);
  assert.match(chibi, /must stay empty|phải trống/u);

  const violations = [{ id: 'item-2', reason: 'overlaps-presenter-band', text: 'Thiết kế hệ thống' }];
  const repair = assembleTourPagePrompt(generatedSource, template, generatedConfig, true, { theme: 'repo', chibi: true, violations }).prompt;
  assert.match(repair, /item-2: overlaps-presenter-band \("Thiết kế hệ thống"\)/u);
});

test('Tour themes rotate through repo, stat and terminal by template run history', () => {
  const manifest = { tourTheme: 'repo', tourThemes: ['repo', 'stat', 'terminal'] };
  assert.deepEqual([0, 1, 2, 3].map((count) => tourThemeFor(manifest, count)), ['repo', 'stat', 'terminal', 'repo']);
  assert.equal(tourThemeFor({ tourTheme: 'terminal' }, 5), 'terminal');
  // A source without a command never gets the theme that puts one on every tile.
  assert.deepEqual([0, 1, 2, 3].map((count) => tourThemeFor(manifest, count, { hasCommands: false })), ['repo', 'stat', 'repo', 'stat']);
  assert.equal(tourThemeFor({ tourTheme: 'terminal' }, 5, { hasCommands: false }), 'terminal');
  assert.deepEqual(['# Kho\n\n```sh\nnpx skills add a/b\n```', '$ npm install x', 'Chạy `docker compose up` để bắt đầu.',
    'AMD lộ RDNA 5 với 192 CU. Giá 329 $ trên Amazon.', '', undefined].map(hasCommands), [true, true, true, false, false, false]);
  for (const id of ['html-tour-generated', 'repo-tour']) {
    assert.match(readFileSync(new URL(`../templates/${id}/page-prompt.md`, import.meta.url), 'utf8'), /Never make up a shell command/u, id);
  }
});

const unsafeStatPage = tourPage.replace('Kết quả hiển thị ngay',
  '<div class="flex items-baseline gap-4"><span class="ds-stat text-[12rem]">512 MB</span><span class="ds-stat__unit text-5xl">bộ nhớ</span></div>');
const safeStatPage = tourPage.replace('Kết quả hiển thị ngay',
  '<div class="flex flex-col gap-4"><span class="ds-stat text-[12rem]">512 MB</span><span class="ds-stat__unit text-5xl">bộ nhớ</span></div>');

test('A page with a stat and its unit on one baseline row is rejected and repaired once', { timeout: 300_000 }, async (t) => {
  const p = await project(t, [{ html: unsafeStatPage }, { html: safeStatPage }, tourPlan]);
  const target = await p.pack('html-tour-generated', { width: 360, height: 640 });
  const { code, output, stderr } = await p.cliRun(['run', '--template-path', target, '--text', 'Hướng dẫn cài đặt công cụ.']);
  assert.equal(code, 0, JSON.stringify(output) + stderr);
  assert.equal(p.calls(), 3, 'one rejected page, one repaired page, one camera phase');
  assert.doesNotMatch(p.prompts[0], /CORRECTION/u);
  assert.match(p.prompts[1], /\[CORRECTION — previous attempt failed\]/u);
  assert.match(p.prompts[1], /unsafe stat row: atomic metric "512 MB" sits beside qualifier "bộ nhớ"/u);
  assert.match(p.prompts[2], /Camera phase/u);
  assert.match(p.prompts[2], /\[HTML OUTLINE\]/u);
  const state = JSON.parse(await readFile(join(p.runs, output.data.runId, 'run.json'), 'utf8'));
  assert.match(state.generation.tourPage.html, /flex flex-col gap-4/u);
});

test('Generated Tour camera accepts the legacy segment format of camera-prompt.md', async () => {
  const template = await attachGeneratedTour(await loadTemplate('html-tour-generated'), tourPage);
  const { prompt } = assemblePrompt(generatedSource, template, generatedConfig, false);
  assert.match(prompt, /^# Map a narration script to HTML tiles/u);
  const outline = prompt.slice(prompt.indexOf('[HTML OUTLINE]'));
  assert.match(outline, /\[s1\] +section#intro +"Giới thiệu công cụ chạy cục bộ"/u);
  assert.match(outline, /\[s3\] +section#result/u);
  const legacy = {
    title: 'Công cụ cục bộ', tiktokTitle: 'Công cụ chạy cục bộ', tiktokHashtags: ['kit', 'cli'],
    tiktokDescription: 'Điểm trọng tâm\nCông cụ chạy cục bộ.',
    segments: [
      { id: 'tile-1', scene: 'intro', role: 'hook', motion: 'dynamic', narration: 'Giới thiệu công cụ.', caption: 'Giới thiệu', estSeconds: 4, anchorTag: 's1', fallbackTag: 's1', zoom: 'fit' },
      { id: 'tile-2', scene: 'setup', role: 'example', motion: 'still', narration: 'Cài đặt và chạy.', caption: 'Cài đặt', estSeconds: 4, anchorTag: 's2', zoom: 'fit', lineFocus: [2] },
      { id: 'tile-3', scene: 'setup', role: 'takeaway', motion: 'subtle', narration: 'Xem kết quả.', caption: 'Kết quả', estSeconds: 4, anchorTag: 's3', zoom: 'fit', emphasis: 'focus' },
    ],
  };
  const plan = decodePlan(JSON.stringify(legacy), template);
  assert.deepEqual(plan.metadata, { title: 'Công cụ chạy cục bộ', description: 'Điểm trọng tâm\nCông cụ chạy cục bộ.', hashtags: ['#kit', '#cli'] });
  assert.deepEqual(plan.camera, { padding: 0, transitionMs: 800, kenBurns: true, theme: 'repo' });
  assert.deepEqual(plan.scenes.map(({ id, tileId, group, motion }) => [id, tileId, group, motion]),
    [['tile-1', 'intro', 'intro', 'dynamic'], ['tile-2', 'code', 'setup', 'still'], ['tile-3', 'result', 'setup', 'subtle']]);
  assert.deepEqual(plan.scenes[1].lineFocus, [2]);
  assert.equal(plan.scenes[2].emphasis, 'focus');
  assert.equal(plan.scenes[0].caption, 'Giới thiệu');
});

test('A tile whose text runs past the tile fails the Chromium layout audit and is repaired once', { timeout: 300_000 }, async (t) => {
  const overflowing = tourPage.replace('Kết quả hiển thị ngay',
    '<p id="long-result" style="margin-top:1700px">Kết quả hiển thị ngay sau khi chạy lệnh</p>');
  const p = await project(t, [{ html: overflowing }, { html: tourPage }, tourPlan]);
  const target = await p.pack('html-tour-generated', { width: 360, height: 640 });
  const { code, output, stderr } = await p.cliRun(['run', '--template-path', target, '--text', 'Hướng dẫn cài đặt công cụ.']);
  assert.equal(code, 0, JSON.stringify(output) + stderr);
  assert.equal(p.calls(), 3);
  assert.match(p.prompts[1], /\[CORRECTION — previous attempt failed\]/u);
  assert.match(p.prompts[1], /long-result: outside-viewport \("Kết quả hiển thị ngay sau khi chạy lệnh"\)/u);
});

test('Tiles laid side by side fail the page audit and are repaired before the voice step', { timeout: 300_000 }, async (t) => {
  const sideBySide = tourPage
    .replace('<section id="code"', '<article class="grid grid-cols-[1080px_1080px] gap-0 w-fit"><section id="code"')
    .replace('Kết quả hiển thị ngay</section>', 'Kết quả hiển thị ngay</section></article>');
  const p = await project(t, [{ html: sideBySide }, { html: tourPage }, tourPlan]);
  const target = await p.pack('html-tour-generated', { width: 360, height: 640 });
  const { code, output, stderr } = await p.cliRun(['run', '--template-path', target, '--text', 'Hướng dẫn cài đặt công cụ.']);
  assert.equal(code, 0, JSON.stringify(output) + stderr);
  assert.equal(p.calls(), 3, 'one rejected page, one repaired page, one camera phase');
  assert.match(p.prompts[1], /\[CORRECTION — previous attempt failed\]/u);
  assert.match(p.prompts[1], /result: tile-outside-page \("[^"]*x=1080[^"]*one vertical column/u);
  assert.doesNotMatch(p.prompts[1], /(?:intro|code): tile-outside-page/u);
});

test('Tour page prompts ask for one vertical column of tiles, the only layout the renderer frames', async () => {
  for (const id of ['html-tour-generated', 'repo-tour']) {
    const prompt = await readFile(new URL(`../templates/${id}/page-prompt.md`, import.meta.url), 'utf8');
    assert.doesNotMatch(prompt, /2×2|horizontal (?:row|scene)|scene flex flex-row|scene grid|grid-cols-\[1080px/iu, id);
    assert.match(prompt, /one vertical column/iu, id);
  }
});

const repoFixture = fileURLToPath(new URL('../fixtures/visual/mattpocock-skills/', import.meta.url));
async function repoTourProject(t, responses) {
  const p = await project(t, responses);
  const source = JSON.parse(await readFile(join(repoFixture, 'source.json'), 'utf8'));
  const dir = join(p.root, 'data', 'snapshots');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${source.snapshotId}.json`), JSON.stringify(source));
  return { p, snapshotId: source.snapshotId };
}
const fixturePage = async () => (await readFile(join(repoFixture, 'tour.page.html'), 'utf8'))
  .replace(/\s*<script src="[^"]*tailwind-browser\.js"><\/script>/u, '')
  .replace(/\s*<link rel="stylesheet" href="[^"]*ds\.css">/u, '');
function repoCamera(tiles) {
  return {
    title: 'mattpocock/skills', tiktokTitle: 'Khi AI viết code sai ý bạn', tiktokHashtags: ['github', 'agentskills'],
    tiktokDescription: 'Điểm trọng tâm\nBộ skills của Matt Pocock.\n\nNguồn\nhttps://github.com/mattpocock/skills',
    segments: Array.from({ length: tiles }, (_, index) => ({
      id: `tile-${index + 1}`, scene: index ? 'body' : 'intro', role: index ? 'mechanism' : 'hook', motion: 'subtle',
      narration: `Ý thứ ${index + 1} của repo.`, caption: `Ý ${index + 1}`, estSeconds: 2, anchorTag: `s${index + 1}`, zoom: 'fit',
    })),
  };
}

test('repo-tour writes a GitHub intro tile whose owner/repo, stars and forks match the source', { timeout: 300_000 }, async (t) => {
  const page = await fixturePage();
  const wrongStars = page.replace('★ 352.3k sao', '★ 120k sao');
  const { p, snapshotId } = await repoTourProject(t, [{ html: wrongStars }, { html: page }, repoCamera(11)]);
  const { code, output, stderr } = await p.cliRun(['generate', '--template', 'repo-tour', '--snapshot-id', snapshotId]);
  assert.equal(code, 0, JSON.stringify(output) + stderr);
  assert.equal(p.calls(), 3);
  for (const marker of ['# INPUT MODE: GITHUB REPOSITORIES', '# VISUAL CONTRACT: GITHUB REPOSITORY INTRO',
    '# PRE-FETCHED GITHUB REPOSITORY DATA', 'mattpocock/skills', 'Stars: 352271', 'Forks: 29872', 'TARGET THEME: repo']) {
    assert.ok(p.prompts[0].includes(marker), marker);
  }
  assert.match(p.prompts[1], /GitHub intro tile must show 352\.3k stars and 29\.9k forks/u);
  const state = JSON.parse(await readFile(join(p.runs, output.data.id ?? output.data.runId, 'run.json'), 'utf8'));
  assert.match(state.generation.tourPage.html, /github-repo-name[^>]*>mattpocock\/skills</u);
  const plan = JSON.parse(await readFile(join(p.runs, state.id, 'generation', 'plan.json'), 'utf8'));
  assert.equal(plan.scenes[0].tileId, 'tile-1');
  assert.equal(plan.camera.theme, 'repo');
});

test('A repo-tour run from the former renderer is not rendered with the new Tour runtime', { timeout: 300_000 }, async (t) => {
  const p = await project(t, []);
  const old = join(p.root, 'old-repo-tour');
  await cp(join(templates, 'repo-tour'), old, { recursive: true });
  // The repo-tour manifest before the AI page flow: a slide storyboard drawn as panels by repo-page.mjs.
  await writeFile(join(old, 'template.yaml'), stringify({
    schemaVersion: 1, id: 'repo-tour', version: '1.0.0', githubTrendingEditorial: true, inputs: ['url'], languages: ['vi'],
    outputs: ['script', 'metadata', 'video'], prompt: 'script-prompt.md', outputSchema: 'slide-plan/v1', assetsDir: 'assets',
    renderer: { kind: 'remotion', composition: 'html-tour', width: 1080, height: 1920, fps: 30,
      repoCard: { label: '@kit', backgroundAssetId: 'background', avatarAssetId: 'avatar', outroAssetId: 'channel-outro' } },
  }));
  const storyboard = join(p.root, 'storyboard.json');
  await writeFile(storyboard, JSON.stringify({
    schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata,
    scenes: [{ id: 'repo', narration: 'Kho demo.', layout: { kind: 'repo', heading: 'Demo', repository: 'org/demo', subheading: 'Một kho.' } }],
  }));
  const { code, output } = await p.cliRun(['render', '--plan', storyboard, '--template-path', old]);
  assert.notEqual(code, 0);
  assert.equal(output.error.code, 'renderer_version_mismatch', JSON.stringify(output));
  assert.match(output.error.message, /renderer/u);
});

test("legacyToPlan('slide') leaves no unmapped field and keeps role, motion, workflow edges and hero counts", async () => {
  const { legacyToPlan } = await import('../scripts/legacy-config-to-plan.mjs');
  const config = JSON.parse(await readFile(new URL('../fixtures/visual/mattpocock-skills/slide.legacy.json', import.meta.url), 'utf8'));
  const plan = legacyToPlan('slide', config);
  assert.deepEqual(plan.unmapped, []);
  assert.equal(plan.hero, 'repo-card');
  assert.equal(plan.captions, true);
  assert.deepEqual(plan.scenes.map(({ role, motion }) => [role, motion]), config.slides.map(({ role, motion }) => [role, motion]));
  const workflow = plan.scenes.find(({ id }) => id === 'skill-workflow').layout;
  assert.deepEqual(workflow.edges, config.slides[2].data.edges);
  assert.deepEqual(workflow.steps.map(({ id, status }) => [id, status]), config.slides[2].data.nodes.map(({ id, status }) => [id, status]));
  // A bullet with the legacy default status 'none' and no emoji stays a plain string.
  assert.equal(plan.scenes[1].layout.items[0], 'Agent hiểu sai yêu cầu');
  assert.deepEqual(plan.scenes[4].layout.lines, ['claude plugin install mattpocock-skills@claude-plugins-official']);
});

// Task 2.2: slides are drawn by the ported legacy SlideVideo.
const slideFixture = fileURLToPath(new URL('../fixtures/visual/mattpocock-skills/', import.meta.url));
const slideGolden = fileURLToPath(new URL('../fixtures/visual-golden/slide/mattpocock-skills/', import.meta.url));

// The frames were captured on macOS and take minutes to render, so CI leaves them to `npm test`.
const goldenSkip = process.env.CI ? 'legacy golden frames run locally with npm test' : false;
test('repo-card slide mattpocock-skills matches the content above the overlays in 8 legacy frames', { timeout: 1_800_000, skip: goldenSkip }, async (t) => {
  const { legacyToPlan } = await import('../scripts/legacy-config-to-plan.mjs');
  const { renderSlidePlan } = await import('./support/slide-render.mjs');
  const { evenSceneSeconds } = await import('./support/tour-render.mjs');
  const { assertMatchesGolden } = await import('./support/visual.mjs');
  const plan = legacyToPlan('slide', JSON.parse(await readFile(join(slideFixture, 'slide.legacy.json'), 'utf8')));
  const result = await renderSlidePlan(t, { plan, sceneSeconds: evenSceneSeconds(plan.scenes.map(({ id }) => id)) });
  assert.equal(result.code, 0, JSON.stringify(result.output) + result.stderr);
  // CONTENTKIT_VISUAL_OUT keeps the extracted frames and diff images after the test.
  const outDir = process.env.CONTENTKIT_VISUAL_OUT ?? join(result.root, 'golden-compare');
  // The TikTok layout moves the channel badge and captions. With this crop,
  // the unmodified renderer scores 0.8990 against legacy at frame 154.
  const scores = await assertMatchesGolden(result.video, slideGolden, {
    outDir, crop: '1080:1200:0:0', threshold: 0.895,
  }).catch((error) => {
    t.diagnostic(JSON.stringify(error.results ?? []));
    throw error;
  });
  t.diagnostic(scores.map(({ frame, ssim, knownDifference }) => `${frame}:${ssim.toFixed(4)}${knownDifference ? ' (known difference)' : ''}`).join(' '));
});

// Kit kind → the legacy slide type that draws it. repo is the legacy title hero with a repoPath.
const legacySlideType = (kind) => (kind === 'repo' ? 'title' : kind);

test('every slide scene kind renders with the legacy component of its type', { timeout: 600_000 }, async (t) => {
  const { renderSlidePlan } = await import('./support/slide-render.mjs');
  const kinds = slideLayouts['mixed-a'];
  const plan = slidePlan(kinds);
  const probe = join(await mkdtemp(join(tmpdir(), 'contentkit-probe-')), 'probe.jsonl');
  t.after(() => rm(dirname(probe), { recursive: true, force: true }));
  const sceneSeconds = Object.fromEntries(plan.scenes.map(({ id }) => [id, 1]));
  const result = await renderSlidePlan(t, {
    plan, sceneSeconds, template: 'slide-mixed-a', env: { CONTENTKIT_RENDER_PROBE: probe },
    manifest: (text) => `${text.replace(/width: \d+/u, 'width: 360').replace(/height: \d+/u, 'height: 640').replace(/fps: \d+/u, 'fps: 6')}assetsDir: assets\n`,
    setup: (pack) => cp(join(templates, 'editorial-vertical', 'assets'), join(pack, 'assets'), { recursive: true }),
  });
  assert.equal(result.code, 0, JSON.stringify(result.output) + result.stderr);
  const frames = (await readFile(probe, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const drawn = new Map();
  for (const { slides } of frames) for (const { id, kind } of slides) drawn.set(id, kind);
  assert.deepEqual(Object.fromEntries(drawn), Object.fromEntries(plan.scenes.map(({ id, layout }) => [id, legacySlideType(layout.kind)])));
});

test('planToSlideProps turns kit layouts into legacy SlideVideo data', async () => {
  const { planToSlideProps, compactCount } = await import('../runtime/legacy/slide/adapter.mjs');
  assert.deepEqual([352271, 29872, 1_200_000, 999].map(compactCount), ['352.3k', '29.9k', '1.2M', '999']);
  const plan = { ...slidePlan(['title', 'bullets', 'workflow', 'quiz', 'image']), hero: 'big-stat' };
  plan.scenes.unshift({ id: 'repo', narration: 'Kho.', role: 'hook', motion: 'punch',
    layout: { kind: 'repo', heading: 'Kho', repository: 'org/kho', subheading: 'Kho', stars: 352271, forks: 29872 } });
  const timing = { fps: 30, sampleRate: 48000, totalFrames: 900,
    scenes: plan.scenes.map((_, index) => ({ startSample: index ? index * 240000 : 24000, endSample: index * 240000 + 200000 })) };
  const renderer = { fps: 30, width: 1080, height: 1920, repoCard: { label: '@kit', avatarAssetId: 'avatar', backgroundAssetId: 'background' } };
  const props = planToSlideProps(plan, renderer, {}, { timing, cues: [], assets: { avatar: 'kit-assets/avatar.webp',
    background: 'kit-assets/background.jpg', 'domain-card': 'kit-assets/domain-card.png' }, outro: { src: 'kit-assets/outro.mp4', frames: 150 } });
  const { config } = props;
  assert.equal(config.template, 'big-stat');
  assert.deepEqual(config.branding, { label: '@kit', avatar: 'kit-assets/avatar.webp', background: 'kit-assets/background.jpg', endVideo: 'kit-assets/outro.mp4' });
  assert.deepEqual(config.slides[0], { id: 'repo', narration: 'Kho.', role: 'hook', motion: 'punch', type: 'title',
    data: { heading: 'Kho', repoPath: 'org/kho', stars: '352.3k', forks: '29.9k' } });
  assert.deepEqual(config.slides.find(({ type }) => type === 'bullets').data.items[0], { text: 'Một', status: 'none' });
  assert.deepEqual(config.slides.find(({ type }) => type === 'workflow').data, { heading: 'Luồng xử lý', nodes: [
    { id: 'step-1', label: 'Nhận', sub: 'Nhận dữ liệu', status: 'pending' }, { id: 'step-2', label: 'Xử lý', sub: 'Chạy tác vụ', status: 'pending' }],
  edges: [{ from: 'step-1', to: 'step-2' }] });
  assert.deepEqual(config.slides.find(({ type }) => type === 'quiz').data.options.map(({ key }) => key), ['A', 'B', 'C']);
  assert.equal(config.slides.find(({ type }) => type === 'image').data.src, 'kit-assets/domain-card.png');
  assert.deepEqual(config.tiktokMetadata.hashtags, ['Kit']);
  assert.deepEqual(props.windows.slice(0, 2), [{ fromFrame: 0, durationInFrames: 150 }, { fromFrame: 150, durationInFrames: 150 }]);
  assert.equal(props.endVideoFrames, 150);
});

test('the prompt file name never reaches the screen as a source', async () => {
  const { planToSlideProps } = await import('../runtime/legacy/slide/adapter.mjs');
  const terminal = (sourceLabel) => ({ kind: 'terminal', heading: 'Cài', command: 'npm i', sourceLabel });
  const scenes = [['input.txt', terminal('Input.txt')], [' ./input.txt ', terminal(undefined)],
    ['https://example.com/input.txt.html', terminal('README.md')], [undefined, terminal(undefined)]]
    .map(([sourceRef, layout], index) => ({ id: `s${index}`, narration: 'Một.', sourceRef, layout }));
  const timing = { fps: 30, sampleRate: 48000, totalFrames: 400,
    scenes: scenes.map((_, index) => ({ startSample: index * 120000, endSample: index * 120000 + 100000 })) };
  const plan = { ...slidePlan(['title']), scenes };
  const { slides } = planToSlideProps(plan, { fps: 30, width: 1080, height: 1920 }, {}, { timing }).config;
  assert.deepEqual(slides.map((slide) => [slide.scenePlan?.sourceRef, slide.data.sourceLabel]),
    [[undefined, undefined], [undefined, undefined], ['https://example.com/input.txt.html', 'README.md'], [undefined, undefined]]);
});

test('a slide run pinned to the earlier editorial-slides renderer is refused instead of mixed', async () => {
  const { assertRendererContract, rendererContractFor } = await import('../src/services/media/render.mjs');
  for (const id of ['editorial-vertical', 'repo-card', 'editorial-chibi-vertical']) {
    const template = await loadTemplate(id);
    // New runs pin the legacy SlideVideo renderer; a run prepared for the former slide renderer is refused.
    assert.equal(rendererContractFor(template), 2, id);
    assert.doesNotThrow(() => assertRendererContract({ rendererContract: 2 }, template));
    for (const settings of [{ rendererContract: 1 }, {}]) {
      assert.throws(() => assertRendererContract(settings, template), (error) => error.code === 'renderer_version_mismatch', id);
    }
  }
});

// Task 2.3: the legacy slide prompts and their per-slide rules.
const legacyPromptFile = (name) => readFile(new URL(`../../create-video-from-md/my-ai-news-video/prompts/${name}`, import.meta.url), 'utf8')
  .catch(() => null);

/** A legacy-format answer (prompts/script-to-slides.md schema) of `types`, one slide each. */
function legacyAnswer(types, edit = (slides) => slides) {
  const data = {
    title: { heading: 'Mở đầu ngắn', subheading: 'Giới thiệu nhanh' },
    bullets: { heading: 'Ba ý chính', items: [{ text: 'Một ý', status: 'none' }, { text: 'Hai ý', status: 'ok' }] },
    workflow: { heading: 'Luồng xử lý', nodes: [{ id: 'a', label: 'Nhận', sub: 'Nhận dữ liệu', status: 'ok' }, { id: 'b', label: 'Ghi', status: 'pending' }],
      edges: [{ from: 'a', to: 'b' }] },
    code: { heading: 'Mã nguồn', lang: 'ts', lines: ['const a = 1;', 'run(a);'] },
    stat: { value: 40, unit: '%', label: 'Giảm độ trễ' },
    comparison: { heading: 'So sánh', left: { title: 'Cũ', points: ['Chậm'] }, right: { title: 'Mới', points: ['Nhanh'] } },
  };
  return {
    lang: 'vi', title: 'Mẫu', fps: 30, captions: { enabled: true },
    tiktokMetadata: { title: 'Mẫu', hashtags: ['kit'], description: 'Mô tả mẫu.' },
    slides: edit(types.map((type, index) => ({
      id: `slide-${index + 1}`, type, role: index === 0 ? 'hook' : index === types.length - 1 ? 'takeaway' : 'context',
      motion: index === 0 ? 'punch' : 'standard', narration: `Lời đọc của cảnh số ${index + 1}.`, caption: `Lời đọc của cảnh số ${index + 1}.`,
      estSeconds: 3, data: structuredClone(data[type]),
    }))),
  };
}

test('slide templates use the legacy slide prompts verbatim with the target language', async () => {
  const cases = [
    ['editorial-vertical', ['script-to-slides.md']],
    ['slide-mixed-a', ['script-to-slides.md', 'stickman-to-slides.md']],
    ['slide-algorithm', ['algo-to-slides.md']],
  ];
  for (const [id, files] of cases) {
    const template = await loadTemplate(id);
    const { prompt } = assemblePrompt(generatedSource, template, generatedConfig, false);
    assert.match(prompt, /^TARGET LANG: vi$/mu, id);
    for (const file of files) {
      const legacy = await legacyPromptFile(file);
      if (legacy) assert.ok(prompt.includes(legacy.trim()), `${id} carries ${file} verbatim`);
    }
    assert.ok(prompt.trimEnd().endsWith(generatedSource.text), id);
  }
  const mixed = assemblePrompt(generatedSource, await loadTemplate('slide-mixed-a'), generatedConfig, false).prompt;
  assert.match(mixed, /# Mixed visual direction/u);
  assert.match(assemblePrompt(generatedSource, await loadTemplate('slide-algorithm'), generatedConfig, false).prompt, /7-Beat Algorithm Storytelling Arc/u);
  // An image asset is offered the legacy way, as images/<file> in an Available images list.
  assert.match(assemblePrompt(generatedSource, await loadTemplate('editorial-vertical'), generatedConfig, false).prompt,
    /## Available images\n[\s\S]*- images\/domain-card\.png/u);
});

test('a legacy slide answer is mapped to the kit plan and checked against the prompt rules', async () => {
  const template = await loadTemplate('editorial-vertical');
  const good = legacyAnswer(['title', 'bullets', 'workflow', 'code', 'stat', 'comparison']);
  const plan = decodePlan(JSON.stringify(good), template);
  assert.deepEqual(plan.scenes.map(({ layout }) => layout.kind), ['title', 'bullets', 'workflow', 'code', 'stat', 'comparison']);
  assert.equal(plan.scenes[0].motion, 'punch');
  assert.deepEqual(plan.scenes[2].layout.edges, [{ from: 'a', to: 'b' }]);

  const consecutive = legacyAnswer(['title', 'bullets', 'bullets', 'bullets', 'code', 'comparison']);
  assert.throws(() => decodePlan(JSON.stringify(consecutive), template), /Cảnh 2, 3, 4 cùng loại bullets\. Luật: không dùng 3 slide liên tiếp cùng loại\./u);
  assert.throws(() => decodePlan(JSON.stringify(legacyAnswer(['title', 'bullets', 'code'])), template),
    /3 slide\. Luật: từ 4 đến 12 slide\./u);
  const long = legacyAnswer(['title', 'bullets', 'workflow', 'code', 'stat', 'comparison'], (slides) => {
    slides[1].data.heading = 'Một hai ba bốn năm sáu bảy tám chín mười';
    slides[1].data.items.push(...['Ba', 'Bốn', 'Năm', 'Sáu'].map((text) => ({ text, status: 'none' })));
    slides[1].data.items[0].text = 'một hai ba bốn năm sáu bảy tám chín mười mười một mười hai';
    slides[2].motion = 'punch';
    slides[3].motion = 'punch';
    return slides;
  });
  const message = (() => { try { decodePlan(JSON.stringify(long), template); } catch (error) { return error.message; } return ''; })();
  assert.match(message, /tiêu đề tối đa 9 từ/u);
  assert.match(message, /tối đa 5 bullet/u);
  assert.match(message, /bullet tối đa 12 từ/u);
  assert.match(message, /punch tối đa một phần ba số slide/u);
});

test('a number split from its unit is rejected with the atomic-unit rule', async () => {
  const template = await loadTemplate('editorial-vertical');
  const split = legacyAnswer(['title', 'bullets', 'workflow', 'code', 'stat', 'comparison'], (slides) => {
    slides[4].data = { value: 9.9, label: 'MB RAM mỗi phiên' };
    return slides;
  });
  assert.throws(() => decodePlan(JSON.stringify(split), template), /cảnh 5 \(slide-5\): số và đơn vị nằm trên hai dòng/u);
  const inline = legacyAnswer(['title', 'bullets', 'workflow', 'code', 'stat', 'comparison'], (slides) => {
    slides[1].data.items = [{ text: 'Bộ nhớ 9.9', status: 'none' }, { text: 'MB mỗi phiên', status: 'none' }];
    return slides;
  });
  assert.throws(() => decodePlan(JSON.stringify(inline), template), /số và đơn vị nằm trên hai dòng/u);
  const kept = legacyAnswer(['title', 'bullets', 'workflow', 'code', 'stat', 'comparison'], (slides) => {
    slides[4].data = { value: 9.9, unit: 'MB', label: 'RAM mỗi phiên' };
    return slides;
  });
  assert.ok(decodePlan(JSON.stringify(kept), template));
});

test('a legacy slide answer that breaks a rule is repaired once with the rule in the prompt', { timeout: 120_000 }, async (t) => {
  const bad = legacyAnswer(['title', 'bullets', 'bullets', 'bullets', 'code', 'comparison']);
  const good = legacyAnswer(['title', 'bullets', 'workflow', 'code', 'stat', 'comparison']);
  const p = await project(t, [bad, good]);
  const { code, output, stderr } = await p.cliRun(['generate', '--template', 'editorial-vertical', '--text', 'Nội dung kiểm thử cho slide.']);
  assert.equal(code, 0, JSON.stringify(output) + stderr);
  assert.equal(p.calls(), 2);
  assert.match(p.prompts[1], /Cảnh 2, 3, 4 cùng loại bullets\. Luật: không dùng 3 slide liên tiếp cùng loại\./u);
});

// Task 2.4: Chibi on every slide kind, in the presenter zone, pointing at measured elements.
test('a slide Chibi highlight must name an element of its scene', async () => {
  const template = (await import('../src/services/template.mjs')).selectPresentation(await loadTemplate('repo-card'), { chibi: true });
  const plan = (chibi) => ({
    schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata,
    scenes: [
      { id: 'repo', narration: 'Kho.', layout: { kind: 'repo', heading: 'Kho', repository: 'org/kho', subheading: 'Một kho.' } },
      { id: 'flow', narration: 'Luồng.', layout: layouts.workflow, chibi },
    ],
  });
  assert.ok(validateTemplatePlan(template, plan({ pose: 'point-right', highlight: { targetId: 'step-2' } }), 'plan'));
  assert.ok(validateTemplatePlan(template, plan({ pose: 'neutral' }), 'plan'));
  assert.throws(() => validateTemplatePlan(template, plan({ pose: 'point-right', highlight: { targetId: 'step-3' } }), 'plan'),
    /scenes\/1\/chibi\/highlight\/targetId step-3 is not an element of this workflow scene/u);
  assert.throws(() => validateTemplatePlan(template, plan({ pose: 'wave' }), 'plan'), /pose/u);
});

test('with Chibi the slide prompt lists the target ids of each scene kind', async () => {
  const { selectPresentation } = await import('../src/services/template.mjs');
  const on = selectPresentation(await loadTemplate('repo-card'), { chibi: true });
  const { prompt } = assemblePrompt(generatedSource, on, generatedConfig, false);
  assert.match(prompt, /PRESENTER:/u);
  assert.match(prompt, /"bullets":\["heading","bullet-N"\]/u);
  assert.match(prompt, /"workflow":\["heading","step-N"\]/u);
  assert.match(prompt, /"code":\["heading","code-line-N"\]/u);
  assert.match(prompt, /"repo":\["heading","stats"\]/u);
  assert.match(prompt, /"chibi":\{"type":"object"[^]*"pose":\{"enum":\["neutral","point-right"\]\}/u);
  const off = selectPresentation(await loadTemplate('repo-card'), { chibi: false });
  const plain = assemblePrompt(generatedSource, off, generatedConfig, false).prompt;
  assert.doesNotMatch(plain, /PRESENTER:|"chibi":/u);
});

test('slide with Chibi keeps the upper slide area and points at the measured step 3', { timeout: 1_200_000 }, async (t) => {
  const { legacyToPlan } = await import('../scripts/legacy-config-to-plan.mjs');
  const { renderSlidePlan } = await import('./support/slide-render.mjs');
  const { evenSceneSeconds } = await import('./support/tour-render.mjs');
  const { extractFrames, ssim } = await import('./support/visual.mjs');
  const full = legacyToPlan('slide', JSON.parse(await readFile(join(slideFixture, 'slide.legacy.json'), 'utf8')));
  // repo intro, bullets, the skill workflow and the second bullets scene.
  const base = { ...full, scenes: full.scenes.slice(0, 4) };
  const cues = [
    { pose: 'point-right', highlight: { targetId: 'repo' } }, { pose: 'neutral' },
    { pose: 'point-right', highlight: { targetId: 'step-3' } }, { pose: 'neutral' },
  ];
  const withChibi = { ...base, scenes: base.scenes.map((scene, index) => ({ ...scene, chibi: cues[index] })) };
  const sceneSeconds = evenSceneSeconds(base.scenes.map(({ id }) => id));
  const plain = await renderSlidePlan(t, { plan: base, sceneSeconds });
  assert.equal(plain.code, 0, JSON.stringify(plain.output) + plain.stderr);
  const probe = join(await mkdtemp(join(tmpdir(), 'contentkit-probe-')), 'probe.jsonl');
  t.after(() => rm(dirname(probe), { recursive: true, force: true }));
  const chibi = await renderSlidePlan(t, { plan: withChibi, sceneSeconds, args: ['--chibi', 'true'], env: { CONTENTKIT_RENDER_PROBE: probe } });
  assert.equal(chibi.code, 0, JSON.stringify(chibi.output) + chibi.stderr);

  const dir = join(chibi.root, 'crops');
  const crop = async (video, frame, name) => {
    const [file] = await extractFrames(video, [frame], join(dir, name));
    const out = join(dir, `${name}.png`);
    await exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', file, '-vf', 'crop=1080:1320:0:0', out]);
    return out;
  };
  // Compare above the presenter and caption row.
  for (const frame of [75, 225, 525]) {
    const score = await ssim(await crop(chibi.video, frame, `c${frame}`), await crop(plain.video, frame, `p${frame}`));
    t.diagnostic(`frame ${frame}: ${score.toFixed(4)}`);
    assert.ok(score >= 0.95, `frame ${frame} ssim ${score}`);
  }
  // Scene 3 points at step 3: the arrow ends inside the box measured for data-slide-el="step-3".
  const frames = (await readFile(probe, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter(({ presenter }) => presenter);
  const middle = frames.find(({ frame }) => frame === 375)?.presenter;
  assert.ok(middle, 'presenter probe at frame 375');
  assert.equal(middle.targetId, 'step-3');
  const { box, arrow } = middle;
  // The third card of the workflow, below the first two.
  assert.ok(box.y > 900 && box.y + box.height < 1536 && box.width > 600, JSON.stringify(box));
  assert.ok(arrow.end.x >= box.x && arrow.end.x <= box.x + box.width && arrow.end.y >= box.y && arrow.end.y <= box.y + box.height,
    JSON.stringify({ box, arrow }));
  assert.ok(arrow.start.x >= 64 && arrow.start.x <= 208 && arrow.start.y >= 1344 && arrow.start.y < 1560);
  const repo = frames.find(({ frame }) => frame === 75)?.presenter;
  assert.deepEqual([repo?.box, repo?.arrow], [null, null], 'a saved cue targeting the repo name draws neither border nor line');
  // Neutral scenes draw no arrow.
  assert.ok(frames.filter(({ frame }) => frame === 225).every(({ presenter }) => !presenter.arrow));
  // Task 5.2: on the first frame of scene 3 step 3 has not popped in yet (opacity 0).
  // A target the viewer cannot see leaves Chibi neutral, with no box and no arrow.
  const unseen = frames.find(({ frame }) => frame === 300)?.presenter;
  assert.ok(unseen, 'presenter probe at frame 300');
  assert.equal(unseen.targetId, 'step-3');
  assert.deepEqual([unseen.box, unseen.arrow], [null, null], JSON.stringify(unseen));
  // The arrow is drawn: its midpoint differs from the render without Chibi.
  const [withArrow, without] = await Promise.all([chibi.video, plain.video].map((video, index) => extractFrames(video, [375], join(dir, `arrow-${index}`))));
  const mid = { x: Math.round((arrow.start.x + arrow.end.x) / 2), y: Math.round((arrow.start.y + arrow.end.y) / 2) };
  const pixel = async (file) => (await exec('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-vf', `crop=3:3:${mid.x - 1}:${mid.y - 1}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer' })).stdout;
  const [a, b] = await Promise.all([pixel(withArrow[0]), pixel(without[0])]);
  const delta = a.reduce((sum, value, index) => sum + Math.abs(value - b[index]), 0) / a.length;
  assert.ok(delta > 40, `arrow pixels differ from the slide without Chibi (${delta})`);
});

test('Slide renders full caption words in the TikTok safe area and supports turning captions off and back on', { timeout: 300_000 }, async (t) => {
  const { renderSlidePlan } = await import('./support/slide-render.mjs');
  const probeDir = await mkdtemp(join(tmpdir(), 'contentkit-slide-captions-'));
  t.after(() => rm(probeDir, { recursive: true, force: true }));
  const words = ['Chuyển', 'BackgroundRemovalProduction', 'sang', 'một', 'môi', 'trường'];
  const plan = { ...slidePlan(['title', 'bullets']), captions: false };
  plan.scenes[0].narration = words.join(' ') + ' mới hoàn toàn.';
  plan.scenes[0].layout = { kind: 'repo', repository: 'example/demo', heading: 'Môi trường dựng video', subheading: 'Cấu hình cho Slide' };
  const probe = join(probeDir, 'on.jsonl');
  const sceneSeconds = { 'scene-title': 2, 'scene-bullets': 2 };
  const result = await renderSlidePlan(t, {
    plan, sceneSeconds, args: ['--chibi', 'true', '--show-captions'],
    manifest: (text) => text.replace(/width: \d+/u, 'width: 360').replace(/height: \d+/u, 'height: 640'),
    env: { CONTENTKIT_RENDER_PROBE: probe },
  });
  assert.equal(result.code, 0, JSON.stringify(result.output) + result.stderr);
  const readProbe = async (file) => (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const frames = (await readProbe(probe)).filter(({ slides }) => slides);
  const [caption] = frames.find(({ frame, captions }) => frame === 15 && captions.length)?.captions ?? [];
  assert.ok(caption, 'a saved plan with captions disabled can be shown by an explicit render setting');
  assert.deepEqual(caption.words.map(({ text }) => text), words);
  assert.ok(caption.bounds.left >= 232 / 3 - 1 && caption.bounds.right <= 920 / 3 + 1);
  assert.ok(Math.abs(caption.bounds.bottom - 520) < 1);
  assert.ok(caption.words.every(({ bounds }) => bounds.left >= caption.bounds.left && bounds.right <= caption.bounds.right));
  assert.ok(caption.words.every(({ lines }) => lines === 1), 'the long token fits on one line');
  assert.ok(caption.words.at(-1).bounds.top > caption.words[0].bounds.top + 4, 'long groups wrap');
  assert.ok(frames.every(({ captions }) => captions.length <= 1), 'captions do not overlap at scene transitions');

  async function rerender(captionArgs, name) {
    const file = join(probeDir, name);
    await exec(process.execPath, [cli, 'render', '--run-id', result.state.id, '--rerender', ...captionArgs, '--json'], {
      cwd: result.root,
      env: { ...process.env, SLIDE_SCENE_SECONDS: JSON.stringify(sceneSeconds), CONTENTKIT_RENDER_PROBE: file,
        [ENV_LOCK_FILE]: join(result.root, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(result.root, 'lock-state') },
    });
    return JSON.parse(await readFile(join(result.root, 'data/runs', result.state.id, 'run.json'), 'utf8'));
  }
  const hidden = await rerender(['--hide-captions'], 'off.jsonl');
  assert.equal(hidden.video.settings.captions.mode, 'disabled');
  const hiddenFrames = (await readProbe(join(probeDir, 'off.jsonl'))).filter(({ slides }) => slides);
  assert.ok(hiddenFrames.length > 0 && hiddenFrames.every(({ captions }) => captions.length === 0));
  const shown = await rerender(['--video-settings', '{"captions":"segment"}'], 'on-again.jsonl');
  assert.equal(shown.video.settings.captions.mode, 'segment');
  assert.equal(shown.video.checkpoints.captions.dir, result.state.video.checkpoints.captions.dir);
});

// Slide choices of legacy Voice UI: the hero skin round-robin and the Mixed A content profile.
test('slide hero skins rotate through repo-card, big-stat and terminal like legacy nextTemplate', async () => {
  const { SLIDE_HEROES, slideHeroFor } = await import('../src/services/slide-options.mjs');
  assert.deepEqual([...SLIDE_HEROES], ['repo-card', 'big-stat', 'terminal']);
  assert.deepEqual([0, 1, 2, 3, 4].map(slideHeroFor), ['repo-card', 'big-stat', 'terminal', 'repo-card', 'big-stat']);
  assert.equal(slideHeroFor(-1), 'repo-card');
  assert.equal(slideHeroFor(Number.NaN), 'repo-card');
  // The plan schema accepts each skin as hero.
  const template = await loadTemplate('editorial-vertical');
  for (const hero of SLIDE_HEROES) assert.ok(validateTemplatePlan(template, { ...slidePlan(['title', 'bullets']), hero }, 'plan'));
});

test('the Mixed A content profile adds the legacy directive to the Mixed A prompt only', async () => {
  const { mixedProfileDirective } = await import('../src/services/slide-options.mjs');
  const mixed = await loadTemplate('slide-mixed-a');
  const legacy = await readFile(new URL('../../create-video-from-md/my-ai-news-video/src/voice/mixed-profile.mjs', import.meta.url), 'utf8')
    .catch(() => null);
  for (const profile of ['algorithm', 'cli', 'news']) {
    const directive = mixedProfileDirective(profile);
    assert.match(directive, new RegExp(`^# Mixed content profile: ${profile}\\n`, 'u'));
    // The guidance sentence is the legacy text, character for character.
    if (legacy) assert.ok(legacy.includes(directive.split('\n')[1]), profile);
    const { prompt } = assemblePrompt(generatedSource, mixed, { ...generatedConfig, mixedProfile: profile }, false);
    assert.ok(prompt.includes(directive), profile);
    assert.ok(prompt.indexOf(directive) > prompt.indexOf('# Mixed visual direction'), 'after the Mixed A style prompt');
  }
  assert.equal(mixedProfileDirective('auto'), '');
  assert.doesNotMatch(assemblePrompt(generatedSource, mixed, { ...generatedConfig, mixedProfile: 'auto' }, false).prompt, /# Mixed content profile/u);
  assert.doesNotMatch(assemblePrompt(generatedSource, await loadTemplate('editorial-vertical'), { ...generatedConfig, mixedProfile: 'cli' }, false).prompt,
    /# Mixed content profile/u);
  assert.ok(validate('video-settings/v1', { mixedProfile: 'news' }));
  assert.throws(() => validate('video-settings/v1', { mixedProfile: 'stickman' }));
});

test('three slide runs render the repo-card, big-stat and terminal hero skins in turn', { timeout: 600_000 }, async (t) => {
  const p = await project(t, [slidePlan(['title', 'bullets'])], { PARITY_SECONDS: '1.5' });
  const target = await p.pack('editorial-vertical', { width: 360, height: 640 });
  const heroes = [];
  const frames = [];
  for (const text of ['Nguồn thứ nhất cho slide.', 'Nguồn thứ hai cho slide.', 'Nguồn thứ ba cho slide.']) {
    const { code, output, stderr } = await p.cliRun(['run', '--template-path', target, '--text', text]);
    assert.equal(code, 0, JSON.stringify(output) + stderr);
    const plan = JSON.parse(await readFile(join(p.runs, output.data.runId, 'generation', 'plan.json'), 'utf8'));
    heroes.push(plan.hero);
    frames.push(await frameHash(output.data.video.output, 0.8));
    // CONTENTKIT_VISUAL_OUT keeps the title frame of each skin for a look.
    if (process.env.CONTENTKIT_VISUAL_OUT) {
      await mkdir(process.env.CONTENTKIT_VISUAL_OUT, { recursive: true });
      await exec('ffmpeg', ['-v', 'error', '-y', '-ss', '0.8', '-i', output.data.video.output, '-frames:v', '1',
        join(process.env.CONTENTKIT_VISUAL_OUT, `slide-hero-${plan.hero}.png`)]);
    }
  }
  assert.deepEqual(heroes, ['repo-card', 'big-stat', 'terminal']);
  assert.equal(new Set(frames).size, 3, 'each hero skin draws a different title slide');
});

test('Studio video settings carry the Mixed A content profile into the prompt and run', { timeout: 300_000 }, async (t) => {
  const p = await project(t, [slidePlan(['title', 'stickman', 'terminal'])]);
  const target = await p.pack('slide-mixed-a', { width: 360, height: 640 });
  const { code, output, stderr } = await p.cliRun(['run', '--template-path', target, '--text', 'Hướng dẫn chạy lệnh npm install kit.',
    '--video-settings', JSON.stringify({ mixedProfile: 'cli' })]);
  assert.equal(code, 0, JSON.stringify(output) + stderr);
  assert.match(p.prompts[0], /# Mixed content profile: cli\nTeach one practical task/u);
  const state = JSON.parse(await readFile(join(p.runs, output.data.runId, 'run.json'), 'utf8'));
  assert.equal(state.generation.mixedProfile, 'cli');
  assert.ok((await probe(output.data.video.output)).audio);
  // Another template refuses the profile before any AI call.
  const calls = p.calls();
  const refused = await p.cliRun(['run', '--template', 'editorial-vertical', '--text', 'Nguồn khác.',
    '--video-settings', JSON.stringify({ mixedProfile: 'news' })]);
  assert.equal(refused.code, 2);
  assert.equal(refused.output.error.code, 'invalid_arguments');
  assert.equal(p.calls(), calls);
});

test('V29-X: a 60-second content run renders under durationPolicy fixed, and a tempo that breaks its gate does not', { timeout: 600_000 }, async (t) => {
  // Five scenes of 11.64 seconds plus the padding of the voice step make about one minute.
  const p = await project(t, [JSON.parse(slideAnswer({ points: 3, words: 128 }))], { PARITY_SECONDS: '11.64' });
  const target = await p.pack('slide-mixed-a', { width: 360, height: 640 });
  const settings = (value) => ['--video-settings', JSON.stringify(value)];
  const draft = await p.cliRun(['generate', '--template-path', target, '--text', facts.slice(0, 3).join(' '), ...settings({ durationPolicy: 'content' })]);
  assert.equal(draft.code, 0, JSON.stringify(draft.output) + draft.stderr);
  assert.equal(draft.output.data.durationPolicy.outcome, 'not_measured');
  const runId = draft.output.data.runId;
  const { code, output, stderr } = await p.cliRun(['render', '--run-id', runId, ...settings({ contentMode: 'short', durationPolicy: 'fixed' })]);
  assert.equal(code, 0, JSON.stringify(output) + stderr);
  assert.equal(output.data.state, 'rendered');
  const { durationPolicy } = output.data;
  assert.deepEqual([durationPolicy.policy, durationPolicy.outcome, durationPolicy.window], ['content', 'on_target', undefined]);
  assert.ok(durationPolicy.totalSeconds > 58 && durationPolicy.totalSeconds < 62, String(durationPolicy.totalSeconds));
  const info = await probe(output.data.video.output);
  assert.ok(Math.abs(info.duration - durationPolicy.totalSeconds) < 0.3, String(info.duration));

  const fast = await p.cliRun(['render', '--run-id', runId, ...settings({ tempo: 2 })]);
  assert.deepEqual([fast.code, fast.output.error.code], [3, 'duration_out_of_range']);
});
