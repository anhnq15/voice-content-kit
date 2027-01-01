import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createApp } from '../src/app/index.mjs';
import { loadConfig } from '../src/config/index.mjs';
import { createHistoryStore } from '../src/services/history-store.mjs';
import { sha256 } from '../src/services/files.mjs';
import { parseCollectorCliInput } from '../src/services/collectors/news-collectors.mjs';
import { assemblePrompt } from '../src/services/generation.mjs';
import { resolveTemplate } from '../src/services/template.mjs';
import { writeReport } from '../src/services/trends/report-store.mjs';
import { scoreItem, topicGuidance } from '../src/services/trends/scoring.mjs';

const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const NOW = '2026-12-26T12:00:00.000Z';

const topic = (key, keywords, score, extra = {}) => ({
  topicId: `tp_${key.split('/')[1]}`, topicKey: key, label: `Chủ đề ${key}`, keywords, score, confidence: 'high',
  summary: 'Tóm tắt.', suggestedAngles: [], pinned: false,
  evidence: [{ origin: 'operator', source: 'operator', title: 'Fixture' }], ...extra,
});
const report = (topics, extra = {}) => ({
  schemaVersion: 1, trendReportId: 'tr_fixture', evidenceId: 'ev_fixture', generatedAtUtc: '2026-12-26T00:00:00Z',
  validUntilUtc: '2026-12-27T00:00:00Z', provider: 'codex', researchMode: 'web',
  groups: [{ topicGroup: 'ai', topics }], droppedOffNiche: 0, warnings: [], ...extra,
});

// Newest first; "one" is the newest and "five" the oldest.
const ITEMS = [
  ['one', 'Cloud storage prices fall again', 11],
  ['two', 'Compiler team ships faster builds', 10],
  ['three', 'Browser engine drops legacy plugin', 9],
  ['four', 'Robotics lab shows warehouse arm', 8],
  ['five', 'Quantum chips reach a new milestone', 7],
];
const feedXml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Wire</title>${ITEMS.map(
  ([slug, title, hour]) => `<item><title>${title}</title><link>https://news.example.test/${slug}</link>`
    + `<pubDate>2026-12-26T${String(hour).padStart(2, '0')}:00:00Z</pubDate>`
    + `<description>Story ${slug}: engineers describe the change in detail, with enough text for a readable snapshot body.</description></item>`,
).join('')}</channel></rss>`;

async function project(t, { extraYaml = '', env = {} } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'trends-ranking-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'inputs'));
  await writeFile(join(root, 'inputs/feed.xml'), feedXml);
  await writeFile(join(root, 'contentkit.yaml'), `schemaVersion: 1\n${extraYaml}`);
  const config = await loadConfig('contentkit.yaml', { cwd: root, env });
  return { root, config, store: { dir: config.paths.trendsDir } };
}

const FEEDS = JSON.stringify([{ id: 'wire', file: 'inputs/feed.xml' }]);
const trendFlags = ['--sort-order', 'trend_score', '--trend-report', 'latest'];

async function cli(root, args, env = {}) {
  const run = promisify(execFile)(process.execPath, [cliPath, ...args, '--config', join(root, 'contentkit.yaml'), '--json'],
    { cwd: root, env: { ...process.env, ...env } });
  const { stdout } = await run.catch((error) => error);
  return JSON.parse(stdout);
}
const collectArgs = (extra = [], collector = 'tech24') => [
  'collect', '--collector', collector, '--feeds', FEEDS, '--now', NOW, ...extra,
];
const collect = (root, extra, collector) => cli(root, collectArgs(extra, collector));
const slugs = (items) => items.map((item) => item.provenance.canonicalUrl.split('/').at(-1));
const hot = () => report([topic('ai/quantum', ['quantum chips'], 90)]);

test('V22-A the oldest item matched by a hot topic comes first and carries provenance.trend', async (t) => {
  const { root, store } = await project(t);
  const { digest } = await writeReport(hot(), store);
  const result = await collect(root, trendFlags);

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(slugs(result.data.items), ['five', 'one', 'two', 'three', 'four']);
  assert.equal(result.data.warnings, undefined);
  assert.deepEqual(result.data.items[0].provenance.trend, {
    trendReportId: 'tr_fixture', reportDigest: digest, score: 90,
    matchedTopicKeys: ['ai/quantum'], matchedKeywords: ['quantum chips'],
  });
  assert.deepEqual(result.data.items[1].provenance.trend, {
    trendReportId: 'tr_fixture', reportDigest: digest, score: 0, matchedTopicKeys: [], matchedKeywords: [],
  });
});

test('V22-A weekly ranks before the limit and records the trend of each item and of the snapshot', async (t) => {
  const { root, store } = await project(t);
  const { digest } = await writeReport(hot(), store);
  const result = await collect(root, [...trendFlags, '--period', '2026-W52', '--topic-group', 'ai',
    '--window-start', '2026-12-26T00:00:00Z', '--window-end', NOW, '--limit', '2'], 'weekly');

  assert.equal(result.ok, true, JSON.stringify(result));
  const [{ provenance }] = result.data.items;
  assert.deepEqual(provenance.items.map((item) => item.canonicalUrl.split('/').at(-1)), ['five', 'one']);
  assert.equal(provenance.items[0].trend.score, 90);
  assert.equal(provenance.items[1].trend.score, 0);
  assert.deepEqual(provenance.trend, {
    trendReportId: 'tr_fixture', reportDigest: digest, score: 90,
    matchedTopicKeys: ['ai/quantum'], matchedKeywords: ['quantum chips'],
  });
});

test('V22-B keywords match whole words only, ignoring case and Unicode form', () => {
  const data = report([
    topic('ai/ai', ['AI'], 40),
    topic('ai/vi', ['trí tuệ nhân tạo'], 70),
    topic('chips/chip', ['chip'], 99),
  ]);
  const keys = (title, summary) => scoreItem({ title, summary }, data).matchedTopicKeys;

  assert.deepEqual(keys('He said nothing about chips'), []);
  assert.deepEqual(keys('A new AI, announced'), ['ai/ai']);
  assert.deepEqual(keys('TRÍ TUỆ Nhân Tạo thay đổi ngành'), ['ai/vi']);
  assert.deepEqual(keys('trí tuệ nhân tạo'.normalize('NFD')), ['ai/vi']);
  assert.deepEqual(keys('trí tuệ của máy nhân tạo'), []);
  assert.deepEqual(keys('Tri tue nhan tao'), []);
  // The best topic wins and leads the list; the summary counts too.
  assert.deepEqual(scoreItem({ title: 'AI news', summary: 'Về trí tuệ nhân tạo.' }, data), {
    score: 70, pinned: false, matchedTopicKeys: ['ai/vi', 'ai/ai'], matchedKeywords: ['trí tuệ nhân tạo', 'AI'],
  });
});

test('V22-B symbols that are part of a name stay part of the word', () => {
  const hit = (keyword, title) => scoreItem({ title }, report([topic('ai/k', [keyword], 50)])).matchedTopicKeys.length === 1;

  for (const [keyword, title] of [
    ['C++', 'Vitamin C giá rẻ'], ['C#', 'C++ 26 released'], ['.NET', 'net profit falls'], ['F#', 'F-16 crash'],
    ['C', 'C++ 26 released'], ['.NET', 'ASP.NET adds a router'], ['.NET', 'The end...net result'],
  ]) assert.equal(hit(keyword, title), false, `${keyword} must not match ${title}`);
  for (const [keyword, title] of [
    ['C++', 'What is new in C++?'], ['C#', 'C# 14, released'], ['F#', 'Why F#.'], ['.NET', 'Microsoft ships .NET 11'],
    ['.NET', '(.net) tooling'], ['ASP.NET', 'ASP.NET adds a router'], ['Node.js', 'Node.js 26 is out'],
    ['open model', 'An open model.'],
  ]) assert.equal(hit(keyword, title), true, `${keyword} must match ${title}`);
});

test('V22-B a version number glued to a language name is its own word', () => {
  const hit = (keyword, title) => scoreItem({ title }, report([topic('ai/k', [keyword], 50)])).matchedTopicKeys.length === 1;

  for (const [keyword, title] of [
    ['C++', 'C++26 is out'], ['C++', 'C++20 features'], ['C++', 'C++のガイド'], ['C#', 'C# 13'], ['C#', 'C#13 preview'],
  ]) assert.equal(hit(keyword, title), true, `${keyword} must match ${title}`);
  for (const [keyword, title] of [['C#', 'C++26 is out'], ['C', 'C++26 is out'], ['AI', 'GenAI tools']]) {
    assert.equal(hit(keyword, title), false, `${keyword} must not match ${title}`);
  }
});

test('V22-B an upper-case acronym of two or three letters is case-sensitive', () => {
  const keys = (keyword, title) => scoreItem({ title }, report([topic('ai/k', [keyword], 50)])).matchedTopicKeys;

  assert.deepEqual(keys('AI', 'AI tạo sinh'), ['ai/k']);
  assert.deepEqual(keys('AI', 'ai cũng biết'), []);
  assert.deepEqual(keys('AI', 'He said so'), []);
  assert.deepEqual(keys('GPU', 'gpu prices'), []);
  assert.deepEqual(keys('ai', 'AI tạo sinh'), ['ai/k']);
  // S65: a single word with a capital first letter needs one in the article too; the other letters ignore case.
  assert.deepEqual(keys('NASA', 'nasa launch'), []);
  assert.deepEqual(keys('NASA', 'Nasa launch'), ['ai/k']);
  assert.deepEqual(keys('Go', 'go language'), []);
  assert.deepEqual(keys('iPhone', 'IPHONE sales'), ['ai/k']);
  assert.deepEqual(keys('Go language', 'GO LANGUAGE'), ['ai/k']);

  // The same rule decides which topics an override item points at.
  const data = report([topic('ai/k', ['robot'], 50, { label: 'ai cũng biết' })]);
  const block = (keyword) => ({ schemaVersion: 1, revision: 1, items: [{ action: 'block', topicGroup: 'ai', keyword }] });
  assert.equal(scoreItem({ title: 'robot' }, data, block('AI')).score, 50);
  assert.equal(scoreItem({ title: 'robot' }, data, block('ai')).score, 0);
});

test('V22-B overrides decide pins, and a blocked topic counts as no match', () => {
  const data = report([topic('ai/ai', ['AI'], 40, { pinned: true }), topic('ai/vi', ['robot'], 70)]);
  const overrides = (items) => ({ schemaVersion: 1, revision: 1, items });
  const item = { title: 'AI robot' };

  assert.equal(scoreItem(item, data).pinned, true);
  assert.equal(scoreItem(item, data, overrides([])).pinned, false);
  assert.equal(scoreItem(item, data, overrides([{ action: 'pin', topicGroup: 'ai', keyword: 'Robot' }])).pinned, true);
  assert.deepEqual(scoreItem(item, data, overrides([
    { action: 'block', topicGroup: 'ai', topicKey: 'ai/vi' },
    { action: 'block', topicGroup: 'ai', keyword: 'ai' },
  ])), { score: 0, pinned: false, matchedTopicKeys: [], matchedKeywords: [] });
});

test('V22-C an expired or missing report falls back to published_desc with a warning', async (t) => {
  const { root, store } = await project(t);
  const missing = await collect(root, trendFlags);
  await writeReport(report(hot().groups[0].topics, { validUntilUtc: '2026-12-26T11:00:00Z' }), store);
  const expired = await collect(root, trendFlags);

  const replay = [...trendFlags, '--request-id', 'req-c-1'];
  const recorded = await collect(root, replay);
  for (const result of [missing, expired, recorded, await collect(root, replay)]) {
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(slugs(result.data.items), ['one', 'two', 'three', 'four', 'five']);
    assert.deepEqual(result.data.warnings, [{ code: 'trend_report_stale' }]);
    assert.equal(result.data.items[0].provenance.trend, undefined);
  }
});

test('V22-D a used top item is skipped while collecting and the next one is ready', async (t) => {
  const { root, config, store } = await project(t);
  await writeReport(hot(), store);
  createHistoryStore(config).reserve({
    runId: '11111111-1111-4111-8111-111111111111', sourceKey: 'https://news.example.test/five',
    templateId: 'editorial-vertical', language: 'vi',
  });
  const onlyNew = ['--only-new', '--template', 'editorial-vertical', '--limit', '1'];
  const result = await collect(root, [...trendFlags, ...onlyNew]);

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(slugs(result.data.items), ['one']);
  assert.equal(result.data.items[0].state, 'ready');
  assert.equal(result.data.dropped.find((item) => item.url.endsWith('/five')).reason, 'already_used');

  const weekly = await collect(root, [...trendFlags, ...onlyNew, '--period', '2026-W52', '--topic-group', 'ai',
    '--window-start', '2026-12-26T00:00:00Z', '--window-end', NOW], 'weekly');
  assert.deepEqual(weekly.data.items[0].provenance.items.map((item) => item.canonicalUrl.split('/').at(-1)), ['one']);

  // Without --only-new the history is not consulted, as for the GitHub collector.
  const all = await collect(root, [...trendFlags, '--limit', '1']);
  assert.deepEqual(slugs(all.data.items), ['five']);
});

test('V22-E the same report gives the same order; another report or override list changes the payload', async (t) => {
  const { root, config, store } = await project(t);
  await writeReport(hot(), store);
  const first = await collect(root, [...trendFlags, '--request-id', 'req-e-1']);
  const second = await collect(root, [...trendFlags, '--request-id', 'req-e-2']);
  assert.deepEqual(slugs(first.data.items), slugs(second.data.items));

  const values = { collector: 'tech24', feeds: FEEDS, now: NOW, 'sort-order': 'trend_score', 'trend-report': 'latest' };
  const payload = async (extra = {}) => (await parseCollectorCliInput({ ...values, ...extra }, root, config)).normalizedPayload;
  const before = await payload();
  await writeFile(join(root, 'overrides.json'), JSON.stringify({
    schemaVersion: 1, revision: 1, items: [{ action: 'block', topicGroup: 'ai', topicKey: 'ai/quantum' }],
  }));
  const blocked = await payload({ overrides: 'overrides.json' });
  assert.notEqual(before.overridesDigest, blocked.overridesDigest);
  const ranked = await collect(root, [...trendFlags, '--overrides', 'overrides.json']);
  assert.equal(slugs(ranked.data.items)[0], 'one');

  await writeReport(report([topic('ai/robot', ['warehouse arm'], 80)]), store);
  assert.notEqual((await payload()).trendReportDigest, before.trendReportDigest);
  const conflict = await collect(root, [...trendFlags, '--request-id', 'req-e-1']);
  assert.equal(conflict.ok, false);
  assert.match(conflict.error.code, /conflict|idempotency/);
});

test('V22-F a pinned topic outranks a higher score', async (t) => {
  const { root, store } = await project(t);
  await writeReport(report([
    topic('ai/pinned', ['warehouse arm'], 10, { pinned: true }),
    topic('ai/popular', ['quantum chips'], 95),
  ]), store);
  const result = await collect(root, trendFlags);
  assert.deepEqual(slugs(result.data.items).slice(0, 3), ['four', 'five', 'one']);
});

test('V22-F trend_score is rejected by CVE and GitHub, and trend flags need it', async (t) => {
  const { root } = await project(t);
  for (const args of [
    collectArgs(['--sort-order', 'trend_score'], 'cve'),
    ['collect', '--collector', 'github-trending', '--sort-order', 'trend_score'],
    ['collect', '--collector', 'github-trending', '--sort-order', 'trend_score', '--request-id', 'req-gh'],
  ]) {
    const result = await cli(root, args);
    assert.equal(result.error?.code, 'invalid_arguments', JSON.stringify(result));
    assert.match(result.error.message, /Unsupported sortOrder: trend_score/);
  }
  for (const args of [
    collectArgs(['--trend-report', 'latest']),
    ['collect', '--collector', 'github-trending', '--trend-report', 'latest'],
    ['collect', '--file', 'feed.xml', '--sort-order', 'trend_score'],
    ['run', '--template', 'editorial-vertical', '--text', 'x', '--trend-topic', 'ai/x'],
    ['run', '--template', 'editorial-vertical', '--text', 'x', '--trend-focus', 'hook'],
    ['run', '--template', 'editorial-vertical', '--text', 'x', '--trend-report', 'latest', '--trend-topic', 'ai/x', '--trend-focus', '__proto__'],
  ]) {
    assert.equal((await cli(root, args)).error?.code, 'invalid_arguments', args.join(' '));
  }
});

// argv[1] is the batch runtime script; a synthesis call writes one short tone per job.
const VIENEU_STUB = `#!/usr/bin/env python3
import json, math, os, struct, sys, wave
args = sys.argv[2:]
if '--check' in args:
    print('vieneu-fixture')
    sys.exit(0)
value = lambda name: args[args.index(name) + 1]
for line in open(value('--test_list'), encoding='utf-8'):
    if not line.strip():
        continue
    with wave.open(os.path.join(value('--res_dir'), json.loads(line)['id'] + '.wav'), 'wb') as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(24000)
        out.writeframes(b''.join(struct.pack('<h', int(12000 * math.sin(i / 9))) for i in range(6720)))
`;

/** The default answer is no plan: the run stops after the prompt, before any media work. */
async function videoProject(t, answer = 'no plan') {
  const prompts = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('Content-Type', 'application/json');
    if (req.method !== 'POST') {
      res.statusCode = 404;
      res.end('{}');
      return;
    }
    prompts.push(JSON.parse(body).prompt);
    res.end(JSON.stringify({ run_id: `gw-${prompts.length}`, provider: 'codex', text: answer }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const env = { RANKING_TOKEN: 'fixture-token' };
  const made = await project(t, {
    env,
    extraYaml: `ai:
  active: wrapper
  profiles:
    wrapper:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:${server.address().port}
      workspaceId: demo
      provider: codex
      tokenEnv: RANKING_TOKEN
tts:
  profiles:
    stub: { engine: vieneu, language: vi, pythonBin: ./vieneu-stub.py, model: pnnbao-ump/VieNeu-TTS-v3-Turbo, voice: { kind: model-default } }
  defaultProfileByLanguage: { vi: stub }
`,
  });
  await writeFile(join(made.root, 'vieneu-stub.py'), VIENEU_STUB, { mode: 0o755 });
  const run = (extra, template = ['--template', 'editorial-vertical']) => cli(made.root,
    ['run', ...template, '--text', 'Nội dung về mô hình mới.', ...extra], env);
  return { ...made, env, prompts, run };
}

// `run` judges staleness by the wall clock, not NOW, so this report must not expire.
const angled = () => report([topic('ai/x', ['mô hình mở', 'open model'], 80, {
  suggestedAngles: ['So sánh chi phí tự chạy'],
})], { validUntilUtc: '2099-01-01T00:00:00Z' });

test('V22-G run --trend-topic puts keywords and angles into the prompt', async (t) => {
  const { store, prompts, run, root } = await videoProject(t);
  await writeReport(angled(), store);
  assert.equal((await cli(root, ['ai-profiles'])).data.supportsTrendFocus, true);
  const args = ['--trend-report', 'latest', '--trend-topic', 'ai/x', '--request-id', 'req-g-1'];
  const result = await run([...args, '--trend-focus', 'hook']);

  assert.equal(prompts.length >= 1, true, JSON.stringify(result));
  assert.match(prompts[0], /mô hình mở/);
  assert.match(prompts[0], /open model/);
  assert.match(prompts[0], /So sánh chi phí tự chạy/);
  assert.match(prompts[0], /Mở ngay bằng hệ quả cụ thể/);
  assert.equal((await run([...args, '--trend-focus', 'example'])).error?.code, 'conflict');
  const status = await cli(root, ['status', '--lookup-request-id', 'req-g-1']);
  assert.equal(status.data.warnings, undefined, JSON.stringify(status));
});

test('V22-G an unknown topic runs without guidance and warns', async (t) => {
  const { store, prompts, run, root } = await videoProject(t);
  await writeReport(angled(), store);
  await run(['--trend-report', 'tr_fixture', '--trend-topic', 'ai/unknown', '--request-id', 'req-g-2']);

  assert.equal(prompts.length >= 1, true);
  assert.doesNotMatch(prompts[0], /open model/);
  const status = await cli(root, ['status', '--lookup-request-id', 'req-g-2']);
  assert.deepEqual(status.data.warnings, [{ code: 'trend_topic_not_found' }]);
});

test('V22-G a skipped duplicate still reports the trend warning, also on replay', async (t) => {
  const { config, prompts, run } = await videoProject(t);
  createHistoryStore(config).reserve({
    runId: '22222222-2222-4222-8222-222222222222', sourceKey: 'fixture-key', templateId: 'editorial-vertical', language: 'vi',
  });
  const args = ['--trend-report', 'latest', '--trend-topic', 'ai/x', '--source-key', 'fixture-key', '--request-id', 'req-g-3'];
  for (const result of [await run(args), await run(args)]) {
    assert.equal(result.data?.state, 'skipped', JSON.stringify(result));
    assert.deepEqual(result.data.warnings, [{ code: 'trend_report_stale' }, { code: 'trend_topic_not_found' }]);
  }
  assert.equal(prompts.length, 0);
});

test('V22-G templates that cannot take the topic guidance warn and still run', async (t) => {
  const { config, env } = await videoProject(t);
  const app = createApp({ ...config, env: { ...config.env, ...env } });
  const trend = topicGuidance(angled(), 'ai/x', Date.parse(NOW));
  const warnings = async (template, runId) => {
    await assert.rejects(app.generate(
      { template, source: { kind: 'text', value: `Nguồn thử ${template}.` }, language: 'vi' }, { trend, runId },
    ));
    return (await app.status(runId)).generation.trend.warnings;
  };

  assert.deepEqual(await warnings('html-tour-generated', '33333333-3333-4333-8333-333333333331'),
    [{ code: 'trend_topic_unsupported_template' }]);
  // Since V26 a frame-ai pack takes the topic guidance in its plan prompt.
  assert.deepEqual(await warnings('frame-ai', '33333333-3333-4333-8333-333333333330'), []);
  assert.deepEqual(await warnings('editorial-vertical', '44444444-4444-4444-8444-444444444444'), []);
});

test('V22-D --only-new needs a template for news collectors and CVE', async (t) => {
  const { root } = await project(t);
  for (const [collector, extra] of [['tech24', []], ['weekly', ['--period', '2026-W52', '--topic-group', 'ai']], ['cve', []]]) {
    const result = await collect(root, [...extra, '--only-new'], collector);
    assert.equal(result.error?.code, 'invalid_arguments', JSON.stringify(result));
    assert.match(result.error.message, /--only-new requires --template/);
  }
});

// Golden values below were recorded from the code before V22.
test('V22-H collect without trend parameters gives the same result as before', async (t) => {
  const { root, config } = await project(t);
  const result = await collect(root, ['--limit', '3']);
  // V30 adds `profile` to every item; everything else is byte for byte as before trends existed.
  const before = { ...result.data, items: result.data.items.map(({ profile, ...item }) => item) };
  const stable = JSON.stringify(before).replaceAll(root, '<root>').replace(/snap-[0-9a-f-]{36}/g, 'snap');
  assert.equal(sha256(stable), '1e563e80f3cca332b70a2776f84c1c281528796156c09f791348f63248804bc3', stable);
  const { normalizedPayload } = await parseCollectorCliInput({ collector: 'tech24', feeds: FEEDS, now: NOW, limit: '3' }, root, config);
  assert.deepEqual(normalizedPayload, {
    kind: 'collector', collector: 'tech24', referenceTimeUtc: NOW, limit: 3, feeds: JSON.parse(FEEDS),
  });
});

test('V22-H prompts without a trend topic are identical, ranked snapshot or not', async () => {
  const source = { kind: 'text', text: 'Nguồn thử. '.repeat(20), provenance: { title: 'Fixture' } };
  const ranked = { ...source, provenance: { ...source.provenance, trend: { trendReportId: 'tr_fixture', score: 90 } } };
  const config = { maxPromptChars: 40000 };
  for (const id of ['editorial-vertical', 'slide-mixed-a']) {
    const template = await resolveTemplate(fileURLToPath(new URL(`../templates/${id}/`, import.meta.url)));
    const { prompt } = assemblePrompt(source, template, config, false);
    assert.equal(assemblePrompt(source, template, config, false, '', undefined).prompt, prompt);
    assert.equal(assemblePrompt(ranked, template, config, false).prompt, prompt);
    // A topic only adds its own section.
    const guided = assemblePrompt(source, template, config, false, '', 'TREND-SECTION').prompt;
    assert.equal(guided.replace('TREND-SECTION\n\n', ''), prompt);
  }
});

test('V22-G regenerate-draft keeps the topic guidance of its parent', async (t) => {
  const plan = await readFile(new URL('../fixtures/m0/slide/plan.json', import.meta.url), 'utf8');
  const { config, prompts, env } = await videoProject(t, plan);
  const app = createApp({ ...config, env: { ...config.env, ...env } });
  const trend = topicGuidance(angled(), 'ai/x', Date.parse(NOW));
  const parent = await app.generate(
    { template: 'editorial-vertical', source: { kind: 'text', value: 'Nguồn thử.' }, language: 'vi' }, { trend },
  );
  await app.forkDraft(parent.id);

  assert.equal(prompts.length, 2);
  for (const prompt of prompts) assert.match(prompt, /So sánh chi phí tự chạy/);
});

test('V22-G a successful run returns the warning in data.warnings, also from replay, status and resume', async (t) => {
  const plan = await readFile(new URL('../fixtures/v1/slide-720x1280-24fps/plan.json', import.meta.url), 'utf8');
  const { root, env, store, prompts, run } = await videoProject(t, plan);
  await writeReport(angled(), store);
  const template = ['--template-path', fileURLToPath(new URL('../fixtures/v1/slide-720x1280-24fps', import.meta.url))];
  const args = ['--trend-report', 'latest', '--trend-topic', 'ai/unknown', '--request-id', 'req-g-4'];

  const first = await run(args, template);
  assert.equal(first.data?.state, 'rendered', JSON.stringify(first));
  const reads = [
    first,
    await run(args, template),
    await cli(root, ['status', '--run-id', first.data.runId], env),
    await cli(root, ['status', '--lookup-request-id', 'req-g-4'], env),
    await cli(root, ['resume', '--run-id', first.data.runId], env),
  ];
  for (const result of reads) {
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.data.warnings, [{ code: 'trend_topic_not_found' }], JSON.stringify(result.data));
  }
  assert.equal(prompts.length, 1);
});

test('V22-C an unreadable report file falls back to published_desc like an expired one', async (t) => {
  const { root, store } = await project(t);
  await mkdir(join(store.dir, 'reports'), { recursive: true });
  await writeFile(join(store.dir, 'reports', 'tr_broken.json'), '{');
  const result = await collect(root, trendFlags);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(slugs(result.data.items), ['one', 'two', 'three', 'four', 'five']);
  assert.deepEqual(result.data.warnings,
    [{ code: 'trend_report_unreadable', source: 'tr_broken.json' }, { code: 'trend_report_stale' }]);

  // A valid report still ranks, and the broken file is still reported.
  await writeReport(hot(), store);
  const ranked = await collect(root, trendFlags);
  assert.equal(slugs(ranked.data.items)[0], 'five');
  assert.deepEqual(ranked.data.warnings, [{ code: 'trend_report_unreadable', source: 'tr_broken.json' }]);
});
