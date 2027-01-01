import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { requestWithoutHeaderTimeout } from '../src/adapters/http.mjs';
import { doctor } from '../src/app/doctor.mjs';
import { detachSecretEnv, loadConfig } from '../src/config/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import { collectTrends } from '../src/pipeline/trends-collect.mjs';
import { collectSecretsFromConfig, sanitizeMessage } from '../src/services/cli-v1.mjs';
import { readEvidence } from '../src/services/trends/evidence-store.mjs';
import { collect } from '../src/services/trends/signals/dataforseo.mjs';

const LOGIN = 'operator@example.test';
const PASSWORD = 'invented-dataforseo-password';
const BASIC = Buffer.from(`${LOGIN}:${PASSWORD}`).toString('base64');
const SECRETS = { CONTENTKIT_DATAFORSEO_LOGIN: LOGIN, CONTENTKIT_DATAFORSEO_PASSWORD: PASSWORD };
const NOW = new Date('2027-01-01T03:00:00Z');
const VOLUME = '/v3/keywords_data/google_ads/search_volume/live';
const TRENDS = '/v3/keywords_data/google_trends/explore/live';
const YOUTUBE = '/v3/serp/youtube/organic/live/advanced';
const COSTS = { [VOLUME]: 0.09, [TRENDS]: 0.011, [YOUTUBE]: 0.002 };
const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));

const day = (offset) => new Date(Date.parse('2026-12-31') - offset * 86_400_000).toISOString().slice(0, 10);

/** 180 daily points ending 2026-12-31; `value(age, column)` answers one cell, age 0 being the last day. */
const series = (keywords, value) => Array.from({ length: 180 }, (_, index) => {
  const age = 179 - index;
  return { date_from: day(age), date_to: day(age), missing_data: false, values: keywords.map((_k, column) => value(age, column)) };
});

/** DataForSEO decodes `%##` in a keyword and reads `+` as a space. */
const decoded = (keyword) => decodeURIComponent(keyword.replace(/\+/g, ' '));

const resultFor = (path, task, { value = (age) => (age < 7 ? 60 : 40), volume = () => 1000 } = {}) => {
  if (path === VOLUME) return task.keywords.map((keyword) => ({ keyword: decoded(keyword).toLowerCase(), search_volume: volume(keyword) }));
  if (path === TRENDS) {
    return [{ items: [{ type: 'google_trends_graph', keywords: task.keywords, data: series(task.keywords, value) }] }];
  }
  return [{ items: [
    { type: 'youtube_video', title: `Video ${task.keyword}`, url: `https://www.youtube.com/watch?v=${encodeURIComponent(task.keyword)}`, views_count: 5000 },
    { type: 'youtube_channel', title: 'A channel', url: 'https://www.youtube.com/@channel' },
  ] }];
};

const envelope = (path, task, options = {}) => {
  const cost = options.cost ?? COSTS[path];
  const code = options.taskStatus ?? 20000;
  return {
    status_code: 20000, status_message: 'Ok.', cost,
    tasks: [{ status_code: code, status_message: `echo ${LOGIN} ${PASSWORD}`, cost, result: code === 20000 ? resultFor(path, task, options) : null }],
  };
};

/** A DataForSEO stand-in on 127.0.0.1. `reply(path, task, res)` may answer itself and return true. */
async function fakeDataForSeo(t, { reply, ...options } = {}) {
  const calls = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8').on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const task = JSON.parse(body)[0];
      calls.push({ method: req.method, path: req.url, authorization: req.headers.authorization, task });
      if (reply?.(req.url, task, res)) return;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(envelope(req.url, task, options)));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  // DataForSEO calls go to the fake over the real transport; the other sources are answered here.
  const fetchImpl = async (input, init) => {
    const url = new URL(input);
    if (url.hostname === 'api.dataforseo.com') return requestWithoutHeaderTimeout(origin + url.pathname, init);
    if (url.pathname.endsWith('topstories.json')) return Response.json([101]);
    if (url.pathname.endsWith('item/101.json')) return Response.json({ id: 101, type: 'story', title: 'A story', score: 10 });
    return new Response('missing', { status: 404 });
  };
  return { fetchImpl, calls };
}

async function project(t, { env = SECRETS, settings, keywords = ['tri tue nhan tao', 'chip'], adapters = ['dataforseo', 'hackernews'] } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'v44-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const yaml = settings ? `schemaVersion: 1\ntrends:\n  dataforseo: ${JSON.stringify(settings)}\n` : 'schemaVersion: 1\n';
  await writeFile(join(root, 'contentkit.yaml'), yaml);
  await writeFile(join(root, 'trends.json'), JSON.stringify({
    schemaVersion: 1, geo: 'VN', adapters, groups: [{ topicGroup: 'ai', seedKeywords: keywords, feeds: [] }],
  }));
  const config = await loadConfig('contentkit.yaml', { cwd: root, env: { ...env } });
  return { root, config, options: { trendsConfig: 'trends.json', requestId: 'req-1', now: NOW } };
}

const load = (config, id) => readEvidence(id, { dir: config.paths.trendsDir });
const codes = (warnings) => warnings.map((warning) => warning.code);
const ledger = (config, date = '2027-01-01') => join(config.paths.trendsDir, 'dataforseo', `spend-${date}.json`);
const spent = async (config, date) => JSON.parse(await readFile(ledger(config, date), 'utf8')).spentUsd;

async function files(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return Promise.all(entries.filter((entry) => entry.isFile())
    .map((entry) => readFile(join(entry.parentPath, entry.name), 'utf8')));
}

async function assertNoSecret(root, ...texts) {
  const all = [...await files(root), ...texts].join('\n');
  for (const secret of [PASSWORD, BASIC, LOGIN]) assert.equal(all.includes(secret), false, 'a credential leaked');
}

test('V44-A two keywords give dataforseo signals that pass trend-evidence.v1', async (t) => {
  const { fetchImpl, calls } = await fakeDataForSeo(t);
  const { root, config, options } = await project(t);
  const data = await collectTrends(config, options, { fetchImpl });
  const evidence = await load(config, data.evidenceId);
  validate('trend-evidence/v1', evidence);

  assert.deepEqual(data.warnings, []);
  assert.deepEqual(calls.map((call) => call.path), [VOLUME, TRENDS, YOUTUBE, YOUTUBE]);
  for (const call of calls) {
    assert.equal(call.method, 'POST');
    assert.equal(call.authorization, `Basic ${BASIC}`);
    assert.equal(call.task.location_code, 2704);
    assert.equal(call.task.language_code, 'vi');
  }
  assert.deepEqual(calls[1].task.date_from, day(179));
  assert.deepEqual(calls[1].task.date_to, day(0));
  const signals = evidence.signals.filter((signal) => signal.source === 'dataforseo');
  assert.deepEqual(signals.filter((signal) => signal.title === 'chip').map((signal) => [signal.metric.name, signal.metric.value, signal.url, signal.topicGroupHint]), [
    ['search_volume', 1000, null, 'ai'],
    // The last 7 days stand at 60 against 40; 30 days at (7*60+23*40)/30 against 40; 90 days alike.
    ['trend_change_7d', 50, null, 'ai'],
    ['trend_change_30d', 11.7, null, 'ai'],
    ['trend_change_90d', 3.9, null, 'ai'],
  ]);
  assert.deepEqual(signals.filter((signal) => signal.metric.name === 'view_count').map((signal) => [signal.title, signal.url, signal.metric.value]), [
    ['Video tri tue nhan tao', 'https://www.youtube.com/watch?v=tri%20tue%20nhan%20tao', 5000],
    ['Video chip', 'https://www.youtube.com/watch?v=chip', 5000],
  ]);
  assert.equal(data.signalCounts.dataforseo, 10);
  assert.equal(await spent(config), 0.105);
  await assertNoSecret(root, JSON.stringify(data));
});

test('V44-A missing data yields null or no signal, never 0', async (t) => {
  // Column 0: no data in the previous 7 days. Column 1: flat zeros, which Google Trends uses for "not enough data".
  const { fetchImpl } = await fakeDataForSeo(t, {
    value: (age, column) => (column === 1 ? 0 : (age >= 7 && age < 14 ? null : 40)),
    volume: () => null,
  });
  const { config, options } = await project(t);
  const data = await collectTrends(config, options, { fetchImpl });
  const signals = (await load(config, data.evidenceId)).signals.filter((signal) => signal.source === 'dataforseo');
  assert.deepEqual(signals.map((signal) => [signal.title, signal.metric.name]).filter(([, name]) => name !== 'view_count'), [
    ['tri tue nhan tao', 'trend_change_30d'], ['tri tue nhan tao', 'trend_change_90d'],
  ]);
});

test('V44-B without credentials the adapter is not configured and other sources run', async (t) => {
  for (const env of [{}, { CONTENTKIT_DATAFORSEO_LOGIN: LOGIN }, { CONTENTKIT_DATAFORSEO_PASSWORD: PASSWORD }]) {
    const { fetchImpl, calls } = await fakeDataForSeo(t);
    const { config, options } = await project(t, { env });
    const data = await collectTrends(config, options, { fetchImpl });
    assert.deepEqual(data.signalCounts, { dataforseo: 0, hackernews: 1 });
    assert.deepEqual(data.warnings.map((warning) => [warning.source, warning.code]), [['dataforseo', 'source_not_configured']]);
    assert.equal(calls.length, 0);
  }
});

test('V44-B the adapter is off unless a config lists it', async (t) => {
  const { config } = await project(t);
  assert.equal(config.trends.adapters.includes('dataforseo'), false);
  assert.deepEqual(config.trends.dataforseo, { maxRequestsPerRun: 12, dailyBudgetUsd: 1, locationCode: 2704, languageCode: 'vi' });
  const partial = await project(t, { settings: { dailyBudgetUsd: 3 } });
  assert.deepEqual(partial.config.trends.dataforseo, { maxRequestsPerRun: 12, dailyBudgetUsd: 3, locationCode: 2704, languageCode: 'vi' });
});

test('V44-C maxRequestsPerRun 2 with five keywords makes two calls and warns', async (t) => {
  const { fetchImpl, calls } = await fakeDataForSeo(t);
  const { config, options } = await project(t, { settings: { maxRequestsPerRun: 2 }, keywords: ['a1', 'b2', 'c3', 'd4', 'e5'] });
  const data = await collectTrends(config, options, { fetchImpl });
  assert.deepEqual(calls.map((call) => [call.path, call.task.keywords.length]), [[VOLUME, 5], [TRENDS, 5]]);
  assert.deepEqual(codes(data.warnings), ['dataforseo_budget_reached']);
  assert.equal(data.signalCounts.dataforseo, 20);
});

test('V44-D a spent daily budget means no network call, and a new Vietnam day opens it', async (t) => {
  const { fetchImpl, calls } = await fakeDataForSeo(t);
  const { config, options } = await project(t);
  await mkdir(join(config.paths.trendsDir, 'dataforseo'), { recursive: true });
  await writeFile(ledger(config), JSON.stringify({ spentUsd: 1 }));
  const data = await collectTrends(config, options, { fetchImpl });
  assert.equal(calls.length, 0);
  assert.deepEqual(codes(data.warnings), ['dataforseo_budget_reached']);
  assert.deepEqual(data.signalCounts, { dataforseo: 0, hackernews: 1 });

  // 17:00 UTC is midnight in Vietnam.
  await collectTrends(config, { ...options, requestId: 'req-2', now: new Date('2027-01-01T17:00:00Z') }, { fetchImpl });
  assert.equal(calls.length, 4);
  assert.equal(await spent(config, '2027-01-02'), 0.105);
});

test('V44-D the cost of the answer is counted and the next estimate may not cross the limit', async (t) => {
  const { fetchImpl, calls } = await fakeDataForSeo(t, { cost: 0.5 });
  const { config, options } = await project(t, { keywords: ['a1', 'b2', 'c3'] });
  const data = await collectTrends(config, options, { fetchImpl });
  assert.deepEqual(calls.map((call) => call.path), [VOLUME, TRENDS]);
  assert.equal(await spent(config), 1);
  assert.deepEqual(codes(data.warnings), ['dataforseo_budget_reached']);
});

test('V44-D a lost answer keeps the estimated cost', async (t) => {
  const { fetchImpl } = await fakeDataForSeo(t, { reply: (path, _task, res) => { if (path !== VOLUME) return false; res.destroy(); return true; } });
  const { config, options } = await project(t);
  const data = await collectTrends(config, options, { fetchImpl });
  assert.deepEqual(codes(data.warnings), ['source_unavailable']);
  assert.equal(await spent(config), 0.105); // 0.09 estimated, then 0.011 + 2 * 0.002 answered
});

test('V44-D two concurrent collectors cannot spend past the limit together', async (t) => {
  const { fetchImpl, calls } = await fakeDataForSeo(t);
  const { config } = await project(t, { settings: { dailyBudgetUsd: 0.11 } });
  const context = {
    groups: [{ topicGroup: 'ai', seedKeywords: ['chip'] }],
    dataforseo: { ...config.trends.dataforseo, login: LOGIN, password: PASSWORD, dir: config.paths.trendsDir },
  };
  const results = await Promise.all([1, 2].map(() => collect({ config: context, now: NOW, fetchImpl })));
  assert.equal(calls.filter((call) => call.path === VOLUME).length, 1);
  assert.ok(await spent(config) <= 0.11);
  assert.ok(results.some((result) => codes(result.warnings).includes('dataforseo_budget_reached')));
});

test('V44-D an unreadable spend ledger stops the adapter without a call', async (t) => {
  const { fetchImpl, calls } = await fakeDataForSeo(t);
  const { config, options } = await project(t);
  await mkdir(join(config.paths.trendsDir, 'dataforseo'), { recursive: true });
  await writeFile(ledger(config), 'not json');
  const data = await collectTrends(config, options, { fetchImpl });
  assert.equal(calls.length, 0);
  assert.deepEqual(codes(data.warnings), ['dataforseo_ledger_unreadable']);
});

test('V44-E 401 and 500 leave the other sources working and leak nothing', async (t) => {
  for (const status of [401, 500]) {
    const { fetchImpl, calls } = await fakeDataForSeo(t, {
      reply: (_path, _task, res) => { res.writeHead(status); res.end(`bad ${LOGIN} ${PASSWORD} Basic ${BASIC}`); return true; },
    });
    const { root, config, options } = await project(t);
    const events = [];
    const data = await collectTrends(config, { ...options, onEvent: (event) => events.push(event) }, { fetchImpl });
    assert.deepEqual(data.signalCounts, { dataforseo: 0, hackernews: 1 });
    assert.deepEqual(codes(data.warnings), [`dataforseo_http_${status}`]);
    assert.equal(calls.length, 1);
    // 401 is not billed; after a 500 nobody knows, so the estimate stays.
    assert.equal(await spent(config), status === 401 ? 0 : 0.09);
    await assertNoSecret(root, JSON.stringify(data), events.join('\n'));
  }
});

test('V44-E an error status_code inside HTTP 200 is reported, and account errors stop the adapter', async (t) => {
  for (const [taskStatus, expectedCalls] of [[40200, 1], [40501, 4]]) {
    const { fetchImpl, calls } = await fakeDataForSeo(t, { taskStatus, cost: 0 });
    const { root, config, options } = await project(t);
    const data = await collectTrends(config, options, { fetchImpl });
    assert.deepEqual(codes(data.warnings), [`dataforseo_status_${taskStatus}`]);
    assert.equal(calls.length, expectedCalls);
    assert.equal(await spent(config), 0);
    await assertNoSecret(root, JSON.stringify(data));
  }
});

test('V44-E the CLI keeps the credentials from children, error text and doctor output', async (t) => {
  const { config } = await project(t);
  const secrets = collectSecretsFromConfig(config);
  assert.equal(sanitizeMessage(`x ${PASSWORD} y ${BASIC} z ${LOGIN}`, { secrets }), 'x [REDACTED] y [REDACTED] z [REDACTED]');
  const target = { ...SECRETS, KEEP: '1' };
  detachSecretEnv(config, target);
  assert.deepEqual(target, { KEEP: '1' });

  const report = await doctor(config, async () => new Response('{}'));
  const entry = report.checks.find((check) => check.name === 'trends.dataforseo');
  assert.deepEqual(entry, { name: 'trends.dataforseo', state: 'ok', required: false, detail: 'configured' });
  assert.equal(JSON.stringify(report).includes(PASSWORD), false);
  assert.equal(JSON.stringify(report).includes(LOGIN), false);

  const half = await project(t, { env: { CONTENTKIT_DATAFORSEO_LOGIN: LOGIN } });
  const missing = (await doctor(half.config, async () => new Response('{}'))).checks.find((check) => check.name === 'trends.dataforseo');
  assert.equal(missing.state, 'unavailable');
  assert.equal(JSON.stringify(missing).includes(LOGIN), false);
  const none = await project(t, { env: {} });
  assert.equal((await doctor(none.config, async () => new Response('{}'))).checks.some((check) => check.name === 'trends.dataforseo'), false);
});

test('V44-B keywords the endpoints refuse are cleaned or skipped with a warning', async (t) => {
  const { fetchImpl, calls } = await fakeDataForSeo(t);
  const { config, options } = await project(t, { keywords: ['gpt-5', 'c++', 'what?'] });
  const data = await collectTrends(config, options, { fetchImpl });
  assert.deepEqual(calls[0].task.keywords, ['gpt-5', 'c%2B%2B']);
  assert.deepEqual(calls[1].task.keywords, ['gpt 5', 'what?']);
  assert.deepEqual(codes(data.warnings), ['dataforseo_keyword_skipped']);
  const titles = (await load(config, data.evidenceId)).signals.filter((signal) => signal.metric.name.startsWith('trend_')).map((signal) => signal.title);
  assert.ok(titles.includes('gpt-5'));
});

test('V44 I2: "+" and "%" are sent encoded to the endpoints that decode them', async (t) => {
  const { fetchImpl, calls } = await fakeDataForSeo(t);
  const { config, options } = await project(t, { keywords: ['c++', '100% ai'] });
  const data = await collectTrends(config, options, { fetchImpl });
  const youtube = calls.filter((call) => call.path === YOUTUBE).map((call) => call.task.keyword);
  assert.deepEqual(youtube, ['c%2B%2B', '100%25 ai']);
  assert.deepEqual(youtube.map(decoded), ['c++', '100% ai']);
  assert.deepEqual(calls[0].task.keywords, ['c%2B%2B']);
  const signals = (await load(config, data.evidenceId)).signals;
  assert.deepEqual(signals.filter((signal) => signal.metric.name === 'search_volume').map((signal) => signal.title), ['c++']);
});

test('V44 I2: the 700 character limit counts the keyword as written', async (t) => {
  const { fetchImpl, calls } = await fakeDataForSeo(t);
  const { config, options } = await project(t, { keywords: ['+'.repeat(700), '+'.repeat(701)] });
  await collectTrends(config, options, { fetchImpl });
  assert.deepEqual(calls.filter((call) => call.path === YOUTUBE).map((call) => call.task.keyword), ['%2B'.repeat(700)]);
});

test('V44 a trend change between two windows below 5 points is no signal', async (t) => {
  // Column 0 moves from 1 to 2. Column 1 rises from 2 to 60, which is real interest.
  const { fetchImpl } = await fakeDataForSeo(t, { value: (age, column) => (age < 7 ? [2, 60] : [1, 2])[column] });
  const { config, options } = await project(t);
  const data = await collectTrends(config, options, { fetchImpl });
  const signals = (await load(config, data.evidenceId)).signals.filter((signal) => signal.metric.name.startsWith('trend_'));
  assert.deepEqual(signals.map((signal) => [signal.title, signal.metric.name]), [
    ['chip', 'trend_change_7d'], ['chip', 'trend_change_30d'], ['chip', 'trend_change_90d'],
  ]);
});

test('V44 an answer already paid for is kept when the ledger cannot be settled', async (t) => {
  let path;
  const { fetchImpl, calls } = await fakeDataForSeo(t, { reply: () => { writeFileSync(path, 'not json'); return false; } });
  const { config, options } = await project(t);
  path = ledger(config);
  const data = await collectTrends(config, options, { fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(data.signalCounts.dataforseo, 2);
  assert.deepEqual(codes(data.warnings), ['dataforseo_ledger_unreadable']);
});

test('V44 a ledger lock that is never released ends in a warning', { timeout: 30_000 }, async (t) => {
  const { fetchImpl, calls } = await fakeDataForSeo(t);
  const { config, options } = await project(t);
  // The owner is a live process, as when the PID of a dead collector was given to another program.
  const lock = join(config.paths.trendsDir, 'dataforseo', 'spend.lock');
  await mkdir(lock, { recursive: true });
  const owner = join(lock, `${process.pid}-00000000-0000-0000-0000-000000000000`);
  await writeFile(owner, '');
  // Frees the lock after the test limit of the adapter, so a collector that waits for ever fails instead of hanging.
  const rescue = setTimeout(() => rmSync(lock, { recursive: true, force: true }), 20_000);
  t.after(() => clearTimeout(rescue));
  const data = await collectTrends(config, options, { fetchImpl });
  assert.equal(calls.length, 0);
  assert.deepEqual(codes(data.warnings), ['dataforseo_ledger_unreadable']);
});

test('V44 two lost answers in a row stop the adapter', async (t) => {
  const { fetchImpl, calls } = await fakeDataForSeo(t, { reply: (_path, _task, res) => { res.destroy(); return true; } });
  const { config, options } = await project(t, { keywords: ['a1', 'b2', 'c3'] });
  const data = await collectTrends(config, options, { fetchImpl });
  assert.equal(calls.length, 2);
  assert.deepEqual(codes(data.warnings), ['source_unavailable']);
});
