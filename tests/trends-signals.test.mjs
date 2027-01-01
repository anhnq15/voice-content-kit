import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from '../src/config/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import { collectTrends } from '../src/pipeline/trends-collect.mjs';
import { CliError, classifyError, collectSecretsFromConfig, sanitizeMessage } from '../src/services/cli-v1.mjs';
import { createPublicFetch } from '../src/services/source.mjs';
import { readEvidence } from '../src/services/trends/evidence-store.mjs';
import { checkYoutubeKey, classifyYoutubeError } from '../src/services/trends/youtube-api.mjs';

const FIXTURES = new URL('../fixtures/v1/trends/', import.meta.url);
const fixture = (name) => readFile(new URL(name, FIXTURES), 'utf8');
const errorBody = (name) => fixture(`youtube-errors/${name}.json`);
const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const KEY = 'invented-youtube-key-123';
const TOPIC_GROUPS = ['tech', 'ai', 'chips', 'security', 'github', 'science', 'life'];
const NOW = new Date('2027-01-01T03:00:00Z');
const PUBLIC = async () => [{ address: '93.184.215.14', family: 4 }];

/** The public fetch of the kit, with its socket sent to a server on this machine. */
async function loopback(t, handler, { timeoutMs } = {}) {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(new URL(req.url, 'http://loopback'));
    handler(req, res, calls.length);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const { port } = server.address();
  const fetchImpl = createPublicFetch({
    lookupFn: PUBLIC,
    timeoutMs,
    request: (url, _address, signal) => new Promise((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path: url.pathname + url.search, signal, agent: false }, resolve);
      req.on('error', reject);
      req.end();
    }),
  });
  return { fetchImpl, calls };
}

const answer = (status, body, headers = {}) => (_req, res) => { res.writeHead(status, headers); res.end(body); };
const check = (fetchImpl, key = KEY) => checkYoutubeKey({ key, fetchImpl, now: NOW });
const FIELDS = ['checkedAtUtc', 'httpStatus', 'reason', 'restriction', 'source', 'status', 'usable'];

async function runCli(args, { cwd, env = {}, nodeArgs = [] }) {
  const childEnv = { ...process.env, ...env };
  for (const [name, value] of Object.entries(env)) if (value === undefined) delete childEnv[name];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...nodeArgs, cliPath, ...args], { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function project(t, { adapters = ['youtube-search', 'hackernews'], key = KEY } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'trends-signals-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'contentkit.yaml'), 'schemaVersion: 1\n');
  const trendConfig = { ...JSON.parse(await fixture('trend-config.json')), adapters };
  // Seven groups of two seed keywords: the 14 searches Studio causes today.
  trendConfig.groups = TOPIC_GROUPS.map((topicGroup) => ({
    ...trendConfig.groups[0], topicGroup, seedKeywords: [`${topicGroup}-a`, `${topicGroup}-b`],
  }));
  await writeFile(join(root, 'trends.json'), JSON.stringify(trendConfig));
  const config = await loadConfig('contentkit.yaml', { cwd: root, env: { CONTENTKIT_YOUTUBE_API_KEY: key } });
  return { root, config, options: { trendsConfig: 'trends.json', requestId: 'req-1', now: NOW } };
}

/** `search(query, number)` answers a YouTube search; the other sources always work. */
function trendFetch(search) {
  const searches = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    if (url.pathname === '/youtube/v3/search') {
      searches.push(url.searchParams.get('q'));
      return search(url.searchParams.get('q'), searches.length);
    }
    if (url.pathname === '/youtube/v3/videos') return Response.json({ items: [] });
    if (url.pathname.endsWith('topstories.json')) return new Response(await fixture('hackernews-top.json'));
    const story = url.pathname.match(/item\/(101|102)\.json$/)?.[1];
    return story ? new Response(await fixture(`hackernews-${story}.json`)) : new Response('missing', { status: 404 });
  };
  return { fetchImpl, searches };
}

const found = (query) => Response.json({ items: [{ id: { videoId: `id-${query}` }, snippet: { title: `Video ${query}` } }] });

test('V40-A wrong key, disabled API and used-up quota are three different conclusions', async (t) => {
  for (const [name, status, reason] of [
    ['API_KEY_INVALID', 'key_invalid', 'API_KEY_INVALID'],
    ['SERVICE_DISABLED', 'api_disabled', 'SERVICE_DISABLED'],
    ['quotaExceeded', 'quota_exceeded', 'quotaExceeded'],
  ]) {
    const body = await errorBody(name);
    const { code } = JSON.parse(body).error;
    const { fetchImpl, calls } = await loopback(t, answer(code, body, { 'content-type': 'application/json' }));
    const data = await check(fetchImpl);
    assert.deepEqual(data, {
      source: 'youtube-search', status, usable: false, restriction: null, httpStatus: code, reason, checkedAtUtc: NOW.toISOString(),
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].pathname, '/youtube/v3/videos');
    assert.deepEqual(Object.fromEntries(calls[0].searchParams), { part: 'id', id: 'jNQXAC9IVRw', key: KEY });
    assert.equal(JSON.stringify(data).includes(KEY), false);
  }
});

const MAPPING = {
  API_KEY_INVALID: ['key_invalid'], keyInvalid: ['key_invalid'], keyExpired: ['key_invalid'],
  API_KEY_SERVICE_BLOCKED: ['key_restricted', 'api'],
  API_KEY_IP_ADDRESS_BLOCKED: ['key_restricted', 'ip'],
  API_KEY_HTTP_REFERRER_BLOCKED: ['key_restricted', 'referrer'],
  API_KEY_ANDROID_APP_BLOCKED: ['key_restricted', 'app'], API_KEY_IOS_APP_BLOCKED: ['key_restricted', 'app'],
  CONSUMER_SUSPENDED: ['access_denied'], CONSUMER_INVALID: ['access_denied'],
  SERVICE_DISABLED: ['api_disabled'], accessNotConfigured: ['api_disabled'],
  'RATE_LIMIT_EXCEEDED.per-day': ['quota_exceeded'], RESOURCE_QUOTA_EXCEEDED: ['quota_exceeded'],
  quotaExceeded: ['quota_exceeded'], dailyLimitExceeded: ['quota_exceeded'],
  'RATE_LIMIT_EXCEEDED.per-minute': ['rate_limited'], rateLimitExceeded: ['rate_limited'], userRateLimitExceeded: ['rate_limited'],
  forbidden: ['access_denied'],
};

test('V40-B every reason of the mapping table gives its status and restriction', async () => {
  const files = (await readdir(new URL('youtube-errors/', FIXTURES))).map((name) => name.replace(/\.json$/, ''));
  assert.deepEqual(files.sort(), [...Object.keys(MAPPING), 'badRequest'].sort());
  for (const [name, [status, restriction = null]] of Object.entries(MAPPING)) {
    const body = await errorBody(name);
    assert.deepEqual(classifyYoutubeError(JSON.parse(body).error.code, body),
      { status, restriction, reason: name.split('.')[0] }, name);
  }
  const [daily, minute] = await Promise.all(['day', 'minute'].map((unit) => errorBody(`RATE_LIMIT_EXCEEDED.per-${unit}`)));
  assert.equal(daily.replace('SearchesPerDayPerProject', 'ReadsPerMinutePerProject'), minute);
});

test('V40-B anything else is no conclusion', async () => {
  const body = await errorBody('API_KEY_INVALID');
  assert.equal(classifyYoutubeError(400, await errorBody('badRequest')), null);
  for (const text of ['', 'null', '[]', '<html>quotaExceeded</html>', '{"error":"x"}', '{"error":{"errors":{},"details":[null]}}']) {
    assert.equal(classifyYoutubeError(403, text), null, text);
  }
  assert.equal(classifyYoutubeError(400, body.replace('"googleapis.com"', '"other.example.com"')), null);
  assert.equal(classifyYoutubeError(400, body.replace('google.rpc.ErrorInfo', 'google.rpc.Help')), null);
  assert.equal(classifyYoutubeError(400, body + ' '.repeat(65_536)), null);
  assert.equal(classifyYoutubeError(503, body), null);
});

test('V40-C an answer with or without the video proves the key', async (t) => {
  for (const items of [[{ id: 'jNQXAC9IVRw' }], []]) {
    const { fetchImpl } = await loopback(t, answer(200, JSON.stringify({ items })));
    const data = await check(fetchImpl);
    assert.deepEqual(Object.keys(data).sort(), FIELDS);
    assert.deepEqual([data.status, data.usable, data.httpStatus, data.reason, data.restriction], ['valid', true, 200, null, null]);
  }
});

test('V40-D an outage or an unknown answer never blames the key', async (t) => {
  const refused = createPublicFetch({
    lookupFn: PUBLIC,
    request: async (url) => { throw new Error(`connect ECONNREFUSED ${url}`); },
  });
  const servers = [
    [answer(503, 'down'), 'http', 503],
    [answer(403, '<html>Forbidden</html>'), 'unexpected_response', 403],
    [answer(400, await errorBody('badRequest')), 'unexpected_response', 400],
    [answer(200, '{"kind":"other"}'), 'unexpected_response', 200],
  ];
  const cases = [
    [refused, 'network', null],
    [(await loopback(t, () => {}, { timeoutMs: 100 })).fetchImpl, 'network', null],
    ...await Promise.all(servers.map(async ([handler, ...rest]) => [(await loopback(t, handler)).fetchImpl, ...rest])),
  ];
  assert.equal(cases.length, 6);
  for (const [fetchImpl, cause, httpStatus] of cases) {
    await assert.rejects(check(fetchImpl), (error) => {
      const result = classifyError(error);
      assert.deepEqual([result.code, result.exitCode, result.retryable], ['signal_check_failed', 4, true]);
      assert.deepEqual(result.details, { source: 'youtube-search', cause, httpStatus });
      assert.equal(`${error.stack}${JSON.stringify(error)}${error.cause}`.includes(KEY), false);
      return true;
    });
  }
});

test('V40-E a restricted key names its restriction', async (t) => {
  for (const [name, restriction] of [
    ['API_KEY_IP_ADDRESS_BLOCKED', 'ip'], ['API_KEY_HTTP_REFERRER_BLOCKED', 'referrer'], ['API_KEY_SERVICE_BLOCKED', 'api'],
  ]) {
    const { fetchImpl } = await loopback(t, answer(403, await errorBody(name)));
    const data = await check(fetchImpl);
    assert.deepEqual([data.status, data.restriction, data.usable], ['key_restricted', restriction, false]);
  }
});

test('V40-F a missing or empty variable is credential_missing with exit 3', async (t) => {
  const { root } = await project(t);
  for (const value of [undefined, '']) {
    const { code, stdout } = await runCli(['trends', 'check-signal', '--source', 'youtube-search', '--json', '--request-id', 'check-1'],
      { cwd: root, env: { CONTENTKIT_YOUTUBE_API_KEY: value } });
    const envelope = validate('command-result/v1', JSON.parse(stdout));
    assert.deepEqual([code, envelope.requestId, envelope.error.code, envelope.error.retryable], [3, 'check-1', 'credential_missing', false]);
  }
  await assert.rejects(access(join(root, 'data')), { code: 'ENOENT' });
});

test('V40-G a missing or unknown source is invalid_arguments with exit 2', async (t) => {
  const { root } = await project(t);
  for (const source of [[], ['--source', 'hackernews']]) {
    const { code, stdout } = await runCli(['trends', 'check-signal', ...source, '--json'], { cwd: root, env: { CONTENTKIT_YOUTUBE_API_KEY: KEY } });
    assert.deepEqual([code, JSON.parse(stdout).error.code], [2, 'invalid_arguments']);
  }
});

test('V40-H a malformed key is refused without a request', async () => {
  for (const key of ['invented key', 'invented-khóa', 'invented\nkey']) {
    const data = await check(async () => assert.fail('no request expected'), key);
    assert.deepEqual([data.status, data.reason, data.httpStatus, data.usable], ['key_invalid', 'malformed', null, false]);
  }
});

test('V40-I a redirect is not followed', async (t) => {
  const { fetchImpl, calls } = await loopback(t, (req, res) => {
    if (req.url.startsWith('/elsewhere')) return answer(200, '{"items":[]}')(req, res);
    return answer(302, '', { location: `/elsewhere?key=${KEY}` })(req, res);
  });
  await assert.rejects(check(fetchImpl), { code: 'signal_check_failed', details: { source: 'youtube-search', cause: 'unexpected_response', httpStatus: 302 } });
  assert.deepEqual(calls.map((url) => url.pathname), ['/youtube/v3/videos']);
});

test('V40-J a used-up quota stops the remaining searches and keeps the other sources', async (t) => {
  const { config, options } = await project(t);
  const quota = await errorBody('quotaExceeded');
  const { fetchImpl, searches } = trendFetch(() => new Response(quota, { status: 403 }));
  const data = await collectTrends(config, options, { fetchImpl });
  assert.deepEqual(data.warnings, [{
    source: 'youtube-search', code: 'youtube_quota_exceeded', message: 'The daily YouTube quota is used up',
  }]);
  assert.ok(searches.length <= 2, `${searches.length} searches`);
  assert.deepEqual(data.signalCounts, { 'youtube-search': 0, hackernews: 2 });
});

test('V40-J the restriction is part of the warning', async (t) => {
  const { config, options } = await project(t);
  const body = await errorBody('API_KEY_IP_ADDRESS_BLOCKED');
  const data = await collectTrends(config, options, trendFetch(() => new Response(body, { status: 403 })));
  assert.deepEqual(data.warnings.map(({ code, message }) => [code, message]),
    [['youtube_key_restricted', 'The YouTube API key is blocked by its ip restriction']]);
});

test('V40-K signals found before the quota ended are kept', async (t) => {
  const { config, options } = await project(t);
  const quota = await errorBody('quotaExceeded');
  const { fetchImpl, searches } = trendFetch((query, number) => (number <= 2 ? found(query) : new Response(quota, { status: 403 })));
  const data = await collectTrends(config, options, { fetchImpl });
  assert.deepEqual(data.warnings.map(({ code }) => code), ['youtube_quota_exceeded']);
  assert.equal(data.signalCounts['youtube-search'], 2);
  assert.ok(searches.length <= 4);
  validate('trend-evidence/v1', await readEvidence(data.evidenceId, { dir: config.paths.trendsDir }));
});

test('V40-L a rate limit does not stop the other keywords', async (t) => {
  const { config, options } = await project(t);
  const limited = await errorBody('rateLimitExceeded');
  const { fetchImpl, searches } = trendFetch((query, number) => (number === 1 ? new Response(limited, { status: 403 }) : found(query)));
  const data = await collectTrends(config, options, { fetchImpl });
  assert.equal(searches.length, 14);
  assert.deepEqual(data.warnings.map(({ code }) => code), ['youtube_rate_limited']);
  assert.equal(data.signalCounts['youtube-search'], 13);
});

test('V40-M a transport error naming the URL never exposes the key', async (t) => {
  const key = 'invented/key+with/symbols';
  const { root } = await project(t, { adapters: ['youtube-search'], key });
  // Runs inside the CLI process: no name is resolved and every HTTPS request fails with its own URL.
  const preload = join(root, 'preload.mjs');
  await writeFile(preload, `import dns from 'node:dns/promises';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
dns.lookup = async () => [{ address: '93.184.215.14', family: 4 }];
https.request = (url) => { appendFileSync(process.env.REQUEST_LOG, '.'); throw new Error('request to ' + url.href + ' failed for ${key}'); };
syncBuiltinESMExports();
`);
  const log = join(root, 'requests.log');
  const env = { CONTENTKIT_YOUTUBE_API_KEY: key, REQUEST_LOG: log };
  const commands = [
    ['trends', 'collect', '--trends-config', 'trends.json', '--request-id', 'req-m'],
    ['trends', 'check-signal', '--source', 'youtube-search'],
  ];
  const outputs = [];
  for (const args of commands) {
    for (const mode of [[], ['--json']]) {
      const run = await runCli([...args.map((arg) => (arg === 'req-m' ? `req-m${mode.length}` : arg)), ...mode],
        { cwd: root, env, nodeArgs: ['--import', pathToFileURL(preload).href] });
      assert.notEqual(run.code, 0);
      outputs.push(run.stdout, run.stderr);
      if (mode.length) {
        const { error } = JSON.parse(run.stdout);
        assert.equal(error.code, args[1] === 'collect' ? 'trend_no_signals' : 'signal_check_failed');
        if (args[1] === 'collect') assert.deepEqual(error.details.warnings.map(({ code }) => code), ['source_unavailable']);
      }
    }
  }
  assert.ok((await readFile(log, 'utf8')).length > 2, 'the requests were attempted');
  const files = (await readdir(join(root, 'data'), { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  assert.ok(files.length, 'the request index is on disk');
  for (const entry of files) outputs.push(await readFile(join(entry.parentPath, entry.name), 'latin1'));
  for (const text of outputs) {
    assert.equal(text.includes(key) || text.includes(encodeURIComponent(key)), false, text);
  }
});

test('V40-M error details and both forms of the key are redacted', () => {
  const key = 'invented/key+with/symbols';
  const secrets = collectSecretsFromConfig({ env: { CONTENTKIT_YOUTUBE_API_KEY: key } });
  assert.deepEqual([...secrets].sort(), [encodeURIComponent(key), key].sort());
  assert.deepEqual(collectSecretsFromConfig({ env: { CONTENTKIT_YOUTUBE_API_KEY: KEY } }), [KEY]);
  const error = new CliError('trend_no_signals', `failed for ${key}`, {
    details: { count: 1, none: null, warnings: [{ message: `GET /v?key=${encodeURIComponent(key)}&x=1`, path: '/data/a' }] },
  });
  const { message, details } = classifyError(error, { secrets });
  assert.equal(message, 'failed for [REDACTED]');
  assert.deepEqual(details, { count: 1, none: null, warnings: [{ message: 'GET /v?key=[REDACTED]&x=1', path: '/data/a' }] });
  assert.equal(sanitizeMessage(`a ${encodeURIComponent(key)} b ${key}`, { secrets }), 'a [REDACTED] b [REDACTED]');
});

test('V40-M plain-text errors are cleaned like the JSON ones', async (t) => {
  const { root } = await project(t);
  const { code, stderr } = await runCli(['fetch?key=abcdef&x=1'], { cwd: root });
  assert.equal(code, 1);
  assert.equal(stderr, 'Unknown command: fetch?key=[REDACTED]&x=1\n');
});

test('V40-N the key parameter is redacted and similar names are not', () => {
  assert.equal(sanitizeMessage('GET /videos?key=abc&x=1'), 'GET /videos?key=[REDACTED]&x=1');
  assert.equal(sanitizeMessage('next=%26key%3Dabc'), 'next=%26key=[REDACTED]');
  for (const text of ['sourceKey=abc', 'topic_key=abc', 'monkey=abc']) assert.equal(sanitizeMessage(text), text);
  assert.equal(sanitizeMessage('key=abc'), 'key=[REDACTED]');
  assert.equal(sanitizeMessage('<a href="/v?key=abc">x</a> (key=abc)'), '<a href="/v?key=[REDACTED]">x</a> (key=[REDACTED])');
});

test('V40-Q createPublicFetch keeps its defaults without the new options', async (t) => {
  const forbidden = await loopback(t, answer(403, 'no'));
  await assert.rejects(forbidden.fetchImpl('https://feed.example.com/a'), { message: 'Source HTTP 403', statusCode: 403 });
  const hops = await loopback(t, (req, res, number) => (number <= 2
    ? answer(302, '', { location: `/hop-${number}` }) : answer(200, 'done'))(req, res));
  const response = await hops.fetchImpl('https://feed.example.com/a');
  assert.deepEqual([response.status, await response.text(), response.url], [200, 'done', 'https://feed.example.com/hop-2']);
  const large = await loopback(t, answer(500, 'x'.repeat(200_000)));
  const capped = await large.fetchImpl('https://feed.example.com/a', { errorBody: true });
  assert.deepEqual([capped.ok, capped.status, (await capped.text()).length], [false, 500, 65_536]);
});

test('V40-R the capability flag and the contract fixtures', async (t) => {
  const { root } = await project(t);
  const { stdout } = await runCli(['ai-profiles', '--json'], { cwd: root });
  assert.equal(JSON.parse(stdout).data.supportsSignalCheck, true);
  const names = ['valid', 'quota-exceeded', 'failed'].map((name) => `trends-check-signal.${name}.json`);
  const envelopes = await Promise.all(names.map(async (name) => validate('command-result/v1', JSON.parse(await fixture(`check-signal/${name}`)))));
  const quota = await errorBody('quotaExceeded');
  const same = async (fetchImpl, expected) => assert.deepEqual(await check(fetchImpl), expected.data);
  await same(async () => Response.json({ items: [] }), envelopes[0]);
  await same(async () => new Response(quota, { status: 403 }), envelopes[1]);
  await assert.rejects(check(async () => { throw new Error('down'); }), (error) => {
    const { exitCode, ...result } = classifyError(error);
    assert.equal(exitCode, 4);
    assert.deepEqual(result, envelopes[2].error);
    return true;
  });
});
