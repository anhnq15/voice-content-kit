import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadConfig } from '../src/config/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import { collectTrends } from '../src/pipeline/trends-collect.mjs';
import { collectSecretsFromConfig } from '../src/services/cli-v1.mjs';
import { createPublicFetch } from '../src/services/source.mjs';
import { readEvidence } from '../src/services/trends/evidence-store.mjs';

const fixture = (name) => readFile(new URL(`../fixtures/v1/trends/${name}`, import.meta.url), 'utf8');
const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const NOW = new Date('2026-12-26T00:00:00Z');
const KEY = 'test-youtube-key-123';
const ALL = ['google-trends-rss', 'feed-cooccurrence', 'github-trending', 'hackernews', 'autocomplete', 'youtube-search', 'own-performance'];

const ROUTES = [
  ['trends.google.com/trending/rss', 'google-trends.xml'],
  ['a.example.com/feed.xml', 'feed-a.xml'],
  ['b.example.com/feed.xml', 'feed-b.xml'],
  ['github.com/trending', 'github-trending.html'],
  ['/v0/topstories.json', 'hackernews-top.json'],
  ['/v0/item/101.json', 'hackernews-101.json'],
  ['/v0/item/102.json', 'hackernews-102.json'],
  ['suggestqueries.google.com', 'autocomplete.json'],
  ['youtube/v3/search', 'youtube-search.json'],
  ['youtube/v3/videos', 'youtube-videos.json'],
];

function fakeFetch(overrides = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    for (const [match, response] of Object.entries(overrides)) {
      if (String(url).includes(match)) return response();
    }
    const route = ROUTES.find(([match]) => String(url).includes(match));
    return route ? new Response(await fixture(route[1])) : new Response('missing', { status: 404 });
  };
  return { fetchImpl, calls };
}

async function setup(t, { key = KEY, adapters = ALL } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'trends-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'contentkit.yaml'), 'schemaVersion: 1\n');
  const trendConfig = { ...JSON.parse(await fixture('trend-config.json')), adapters };
  await writeFile(join(root, 'trends.json'), JSON.stringify(trendConfig));
  await writeFile(join(root, 'performance.json'), await fixture('topic-performance.json'));
  const config = await loadConfig('contentkit.yaml', { cwd: root, env: key ? { CONTENTKIT_YOUTUBE_API_KEY: key } : {} });
  const options = {
    trendsConfig: 'trends.json', performance: 'performance.json', requestId: 'req-1', now: NOW,
  };
  return { root, config, options };
}

const bySource = (evidence, source) => evidence.signals.filter((signal) => signal.source === source);
const load = (config, id) => readEvidence(id, { dir: config.paths.trendsDir });
const trendsDirEntries = (config) => readdir(config.paths.trendsDir).catch(() => []);

test('V20-A seven sources produce a valid evidence bundle with matching counts', async (t) => {
  const { root, config, options } = await setup(t);
  await mkdir(join(root, 'ws'));
  const { fetchImpl, calls } = fakeFetch();
  const data = await collectTrends(config, { ...options, researchWorkspace: 'ws' }, { fetchImpl });

  assert.deepEqual(data.warnings, []);
  assert.deepEqual(data.signalCounts, {
    'google-trends-rss': 2, 'feed-cooccurrence': 3, 'github-trending': 2, hackernews: 2,
    autocomplete: 2, 'youtube-search': 2, 'own-performance': 1,
  });
  assert.equal(data.evidencePath, join(root, 'data', 'trends', data.evidenceId, 'evidence.json'));
  assert.equal(data.workspaceEvidencePath.endsWith(join('ws', 'evidence', `${data.evidenceId}.json`)), true);
  const evidence = await load(config, data.evidenceId);
  validate('trend-evidence/v1', evidence);
  assert.equal(await readFile(data.workspaceEvidencePath, 'utf8'), await readFile(data.evidencePath, 'utf8'));
  assert.equal(new Set(evidence.signals.map((signal) => signal.ref)).size, evidence.signals.length);
  assert.equal(evidence.collectedAtUtc, NOW.toISOString());

  const [trend, plain] = bySource(evidence, 'google-trends-rss');
  assert.deepEqual([trend.title, trend.url, trend.metric.value, plain.url],
    ['mô hình AI mới', 'https://news.example.com/model', 2000, null]);
  assert.deepEqual(bySource(evidence, 'feed-cooccurrence')[0].metric, { name: 'feed_count', value: 2 });
  assert.equal(bySource(evidence, 'github-trending')[0].metric.value, 1234);
  assert.equal(bySource(evidence, 'hackernews')[1].url, 'https://news.ycombinator.com/item?id=102');
  assert.deepEqual(bySource(evidence, 'autocomplete')[0].url, null);
  assert.deepEqual(bySource(evidence, 'youtube-search').map((s) => [s.title, s.metric.value]),
    [['AI & you', 9000], ['Học AI', null]]);

  assert.ok(calls.some((url) => url === 'https://trends.google.com/trending/rss?geo=VN'));
  assert.ok(calls.some((url) => url.startsWith('https://suggestqueries.google.com/complete/search?client=firefox&hl=vi')));
  assert.equal((await readFile(data.evidencePath, 'utf8')).includes(KEY), false);
  assert.equal(JSON.stringify(data).includes(KEY), false);
  assert.ok(collectSecretsFromConfig(config).includes(KEY));
});

test('V20-B the same requestId reuses the bundle without network calls', async (t) => {
  const { config, options } = await setup(t);
  const first = await collectTrends(config, options, fakeFetch());
  const second = fakeFetch();
  const again = await collectTrends(config, options, second);
  assert.deepEqual(again, first);
  assert.equal(second.calls.length, 0);
  await writeFile(join(config.root, 'performance.json'), JSON.stringify({
    schemaVersion: 1, generatedAtUtc: '2026-12-26T03:00:00Z', items: [],
  }));
  await assert.rejects(collectTrends(config, options, fakeFetch()), { code: 'conflict' });
});

for (const [label, response, code] of [
  ['HTML', () => new Response('<!doctype html><html><body>Sorry</body></html>'), 'source_format_changed'],
  ['RSS without items', () => new Response('<rss version="2.0"><channel><title>x</title></channel></rss>'), 'source_format_changed'],
  ['HTTP 500', () => new Response('boom', { status: 500 }), 'source_unavailable'],
]) {
  test(`V20-C Google Trends returning ${label} keeps the other sources`, async (t) => {
    const { config, options } = await setup(t);
    const data = await collectTrends(config, options, fakeFetch({ 'trends.google.com': response }));
    assert.deepEqual(data.warnings.map((w) => [w.source, w.code]), [['google-trends-rss', code]]);
    assert.equal(data.signalCounts['google-trends-rss'], 0);
    assert.equal(data.signalCounts.hackernews, 2);
    assert.equal(data.signalCounts['feed-cooccurrence'], 3);
  });
}

test('V20-C a broken feed and a changed page are warnings, not failures', async (t) => {
  const { config, options } = await setup(t);
  const data = await collectTrends(config, options, fakeFetch({
    'b.example.com': () => { throw new Error('connect ECONNREFUSED'); },
    'github.com/trending': () => new Response('<html><body>new layout</body></html>'),
    'suggestqueries': () => new Response('{"not":"a list"}'),
  }));
  assert.deepEqual(data.warnings.map((w) => [w.source, w.code]), [
    ['feed-cooccurrence', 'source_unavailable'],
    ['github-trending', 'source_format_changed'],
    ['autocomplete', 'source_format_changed'],
  ]);
  assert.equal(data.signalCounts['feed-cooccurrence'], 2);
});

test('V20-D every source failing raises trend_no_signals and writes nothing', async (t) => {
  const { root, config, options } = await setup(t);
  await mkdir(join(root, 'ws'));
  const down = async () => { throw new Error('network down'); };
  await assert.rejects(
    collectTrends(config, { ...options, performance: undefined, researchWorkspace: 'ws' }, { fetchImpl: down }),
    { code: 'trend_no_signals' },
  );
  assert.deepEqual(await trendsDirEntries(config), []);
  await assert.rejects(access(join(root, 'ws', 'evidence')), { code: 'ENOENT' });
});

test('V20-D and V20-E through the CLI envelope', async (t) => {
  const { root } = await setup(t, { adapters: ['youtube-search', 'own-performance'] });
  const env = { ...process.env, CONTENTKIT_YOUTUBE_API_KEY: '' };
  const run = async (args) => {
    const result = await promisify(execFile)(process.execPath, [cliPath, ...args], { cwd: root, env })
      .catch((error) => error);
    return JSON.parse(result.stdout);
  };
  const base = ['trends', 'collect', '--trends-config', 'trends.json', '--json', '--request-id'];
  const failed = await run([...base, 'req-fail']);
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'trend_no_signals');
  const passed = await run([...base, 'req-ok', '--performance', 'performance.json']);
  assert.equal(passed.ok, true);
  assert.equal(passed.requestId, 'req-ok');
  assert.deepEqual(passed.data.signalCounts, { 'youtube-search': 0, 'own-performance': 1 });
  assert.equal(passed.data.workspaceEvidencePath, null);
  assert.deepEqual(passed.data.warnings.map((w) => w.code), ['source_not_configured']);
  const invalid = await run([...base, 'req-bad', '--performance', 'trends.json']);
  assert.equal(invalid.error.code, 'invalid_arguments');
});

test('V20-E a missing YouTube key is a source_not_configured warning', async (t) => {
  const { config, options } = await setup(t, { key: null });
  const { fetchImpl, calls } = fakeFetch();
  const data = await collectTrends(config, options, { fetchImpl });
  assert.deepEqual(data.warnings.map((w) => [w.source, w.code]), [['youtube-search', 'source_not_configured']]);
  assert.equal(calls.some((url) => url.includes('googleapis')), false);
});

test('V20-F own-performance carries topicKey and views', async (t) => {
  const { config, options } = await setup(t);
  const data = await collectTrends(config, options, fakeFetch());
  const [signal] = bySource(await load(config, data.evidenceId), 'own-performance');
  assert.equal(signal.title, 'ai/mo-hinh-ma-nguon-mo');
  assert.deepEqual(signal.metric, { name: 'views', value: 150 });
  assert.equal(signal.url, null);
  assert.equal(signal.topicGroupHint, 'ai');
});

test('V20-A without --trends-config the contentkit.yaml defaults apply', async (t) => {
  const { config } = await setup(t);
  const data = await collectTrends({ ...config, trends: { ...config.trends, adapters: ['hackernews'] } },
    { requestId: 'req-default', now: NOW }, fakeFetch());
  assert.deepEqual(data.signalCounts, { hackernews: 2 });
});

test('V20-C the default fetch refuses private addresses', async () => {
  const fetchImpl = createPublicFetch({ lookupFn: async () => [{ address: '127.0.0.1', family: 4 }] });
  await assert.rejects(fetchImpl('https://feed.example.com/rss'), { code: 'unsafe_source' });

  const open = createPublicFetch({
    lookupFn: async () => [{ address: '93.184.215.14', family: 4 }],
    request: async () => Object.assign(Readable.from([Buffer.from('<rss/>')]), {
      statusCode: 200, headers: { 'content-type': 'application/rss+xml' },
    }),
  });
  const response = await open('https://feed.example.com/rss');
  assert.deepEqual([response.ok, await response.text(), response.url], [true, '<rss/>', 'https://feed.example.com/rss']);
});

test('V20-A approximate traffic reads separators and suffixes', async (t) => {
  const { config, options } = await setup(t, { adapters: ['google-trends-rss'] });
  const raw = ['2,000+', '2.000+', '200K+', '1.5M+', 'many'];
  const xml = `<rss version="2.0"><channel><title>x</title>${raw.map((traffic, index) => (
    `<item><title>k${index}</title><ht:approx_traffic>${traffic}</ht:approx_traffic></item>`)).join('')}</channel></rss>`;
  const data = await collectTrends(config, options, fakeFetch({ 'trends.google.com': () => new Response(xml) }));
  assert.deepEqual((await load(config, data.evidenceId)).signals.map((s) => s.metric.value),
    [2000, 2000, 200_000, 1_500_000, null]);
});

test('V20-C a wrong GitHub Trending setting is a warning', async (t) => {
  const { config, options } = await setup(t);
  const broken = { ...config, source: { ...config.source, githubTrending: { windows: 'yearly' } } };
  const data = await collectTrends(broken, options, fakeFetch());
  assert.deepEqual(data.warnings.map((w) => [w.source, w.code]), [['github-trending', 'source_not_configured']]);
  assert.equal(data.signalCounts.hackernews, 2);
});

test('V20-C a blank title is dropped instead of failing the bundle', async (t) => {
  const { config, options } = await setup(t);
  const data = await collectTrends(config, options, fakeFetch({
    '/v0/item/101.json': () => new Response('{"id":101,"title":"   "}'),
  }));
  assert.equal(data.signalCounts.hackernews, 1);
  const refs = (await load(config, data.evidenceId)).signals.map((s) => s.ref);
  assert.equal(refs.at(-1), `sig_${String(refs.length).padStart(3, '0')}`);
});

for (const [label, body] of [
  ['an HTML page', '<!doctype html><html><body>Sorry</body></html>'],
  ['a feed without items', '<rss version="2.0"><channel><title>x</title></channel></rss>'],
]) {
  test(`V20-C a feed that returns ${label} is a warning`, async (t) => {
    const { config, options } = await setup(t);
    const data = await collectTrends(config, options, fakeFetch({ 'b.example.com': () => new Response(body) }));
    assert.deepEqual(data.warnings.map((w) => [w.source, w.code]), [['feed-cooccurrence', 'source_format_changed']]);
    assert.match(data.warnings[0].message, /^Feed B: /);
    assert.equal(data.signalCounts['feed-cooccurrence'], 2);
  });
}

for (const [label, match, source] of [
  ['Hacker News top stories', '/v0/topstories.json', 'hackernews'],
  ['a Hacker News story', '/v0/item/101.json', 'hackernews'],
  ['YouTube search', 'youtube/v3/search', 'youtube-search'],
  ['YouTube statistics', 'youtube/v3/videos', 'youtube-search'],
]) {
  test(`V20-C broken JSON from ${label} is source_format_changed`, async (t) => {
    const { config, options } = await setup(t);
    const data = await collectTrends(config, options, fakeFetch({ [match]: () => new Response('{broken') }));
    assert.deepEqual(data.warnings.map((w) => [w.source, w.code]), [[source, 'source_format_changed']]);
  });
}

for (const [label, fail] of [
  ['an HTTP error', () => new Response(`bad key ${KEY}`, { status: 403 })],
  ['a transport error naming the URL', () => { throw new Error(`fetch https://www.googleapis.com/?key=${KEY} failed`); }],
]) {
  test(`V20-C YouTube ${label} never exposes the key`, async (t) => {
    const { config, options } = await setup(t);
    const events = [];
    const data = await collectTrends(config, { ...options, onEvent: (stage) => events.push(stage) },
      fakeFetch({ 'youtube/v3/search': fail }));
    assert.deepEqual(data.warnings.map((w) => [w.source, w.code]), [['youtube-search', 'source_unavailable']]);
    const written = await readFile(data.evidencePath, 'utf8');
    assert.equal([written, JSON.stringify(data), events.join()].some((out) => out.includes(KEY)), false);
  });
}

test('V20-A YouTube signal URLs are watch links without the key', async (t) => {
  const { config, options } = await setup(t);
  const data = await collectTrends(config, options, fakeFetch());
  assert.deepEqual(bySource(await load(config, data.evidenceId), 'youtube-search').map((s) => s.url),
    ['https://www.youtube.com/watch?v=vid-1', 'https://www.youtube.com/watch?v=vid-2']);
});
