import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import {
  createApp,
  createSourceService,
  loadConfig,
  parseFeedXml,
  SourceSecurityError,
} from '../src/app/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import { sha256 } from '../src/services/files.mjs';
import { facts } from './support/content-plans.mjs';

const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const fixturePlan = JSON.parse(await readFile(new URL('../fixtures/m0/slide/plan.json', import.meta.url), 'utf8'));
const publicLookup = async () => [{ address: '93.184.215.14', family: 4 }];
const fullHtml = '<main><h1>Tin Công Nghệ V03</h1><p>'
  + 'Đây là nội dung bài viết đầy đủ phục vụ kiểm thử thu thập nguồn cho Voice Content Kit. '.repeat(6)
  + '</p></main>';
const sufficientSnippet = 'Đây là đoạn tóm tắt RSS đủ dài và có ý nghĩa cho bài viết kỹ thuật về kiến trúc hệ thống phân tán và kiểm soát độ tin cậy trong môi trường thực tế.';

function page(body, headers = {}, statusCode = 200) {
  return Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers });
}

function runCli(args, { cwd, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

function assertValidV1Envelope(stdout, exitCode) {
  assert.ok(stdout.trim().length > 0, 'stdout must not be empty');
  const parsed = JSON.parse(stdout);
  validate('command-result/v1', parsed, 'command-result/v1');
  if (parsed.ok) {
    assert.equal(exitCode, 0, `ok=true must exit 0, got ${exitCode}`);
    assert.equal('error' in parsed, false);
  } else {
    assert.ok([2, 3, 4].includes(exitCode), `ok=false must exit 2|3|4, got ${exitCode}`);
    assert.equal('data' in parsed, false);
  }
  return parsed;
}

async function createMockGateway(t, handler) {
  let calls = 0;
  const server = createServer(async (req, res) => {
    calls++;
    let body = '';
    for await (const chunk of req) body += chunk;
    await handler({ req, res, body: body ? JSON.parse(body) : null, callIndex: calls });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    getCalls: () => calls,
  };
}

async function createTempProject(t, { baseUrl = 'http://127.0.0.1:1', customConfig = {}, env = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v03-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'inputs'), { recursive: true });
  const configPath = join(root, 'contentkit.yaml');
  await writeFile(configPath, stringify({
    schemaVersion: 1,
    ai: {
      active: 'wrapper',
      profiles: {
        wrapper: {
          transport: 'ai-cli-wrapper',
          baseUrl,
          workspaceId: 'v03-test',
          provider: 'codex',
          tokenEnv: 'TEST_GW_TOKEN',
          stream: false,
        },
      },
    },
    ...customConfig,
  }));
  const mergedEnv = { TEST_GW_TOKEN: 'secret-v03-token', ...env };
  const config = await loadConfig(configPath, { cwd: root, env: mergedEnv });
  return { root, configPath, config, env: mergedEnv, snapshotsDir: join(root, 'data', 'snapshots') };
}

test('V03-A01: CRLF markdown file normalizes consistently, produces reproducible hash, replays by requestId, and makes 0 AI calls', async (t) => {
  const gw = await createMockGateway(t, async ({ res }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ run_id: 'gw-v03-a01', provider: 'codex', text: JSON.stringify(fixturePlan) }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  const crlfFile = join(proj.root, 'inputs', 'brief-crlf.md');
  const crlfContent = '# Bản tin AI\r\n\r\nDòng một với tiếng Việt.\r\nDòng hai có CRLF.\r\n';
  const expectedNormalized = '# Bản tin AI\n\nDòng một với tiếng Việt.\nDòng hai có CRLF.';
  const expectedHash = sha256(expectedNormalized);
  await writeFile(crlfFile, crlfContent, 'utf8');

  // Mutual exclusion checks: none or multiple source flags -> exit 2.
  const noSource = await runCli([
    'collect', '--config', proj.configPath, '--json', '--request-id', 'req-bad-none',
  ], { cwd: proj.root, env: proj.env });
  const noSourceEnv = assertValidV1Envelope(noSource.stdout, noSource.code);
  assert.equal(noSource.code, 2);
  assert.equal(noSourceEnv.error.code, 'invalid_arguments');

  const multiSource = await runCli([
    'collect', '--config', proj.configPath, '--json', '--request-id', 'req-bad-multi',
    '--file', crlfFile, '--url', 'https://example.com/a',
  ], { cwd: proj.root, env: proj.env });
  const multiSourceEnv = assertValidV1Envelope(multiSource.stdout, multiSource.code);
  assert.equal(multiSource.code, 2);
  assert.equal(multiSourceEnv.error.code, 'invalid_arguments');

  // Collect CRLF file via CLI.
  const res = await runCli([
    'collect', '--config', proj.configPath, '--json', '--request-id', 'req-v03-a01',
    '--file', crlfFile,
  ], { cwd: proj.root, env: proj.env });
  const envelope = assertValidV1Envelope(res.stdout, res.code);
  assert.equal(envelope.ok, true);
  assert.equal(envelope.requestId, 'req-v03-a01');
  assert.equal(Array.isArray(envelope.data.items), true);
  assert.equal(envelope.data.items.length, 1);

  const [item] = envelope.data.items;
  assert.ok(item.snapshotId.startsWith('snap-'));
  assert.equal(item.kind, 'file');
  assert.equal(item.state, 'ready');
  assert.equal(item.reader, 'file');
  assert.equal(item.sourceHash, expectedHash);
  assert.equal(item.sourceKey, expectedHash);
  assert.equal(item.textBytes, Buffer.byteLength(expectedNormalized, 'utf8'));
  assert.ok(item.fetchedAt);
  assert.equal(item.provenance.originalUrl, null);
  assert.equal(item.provenance.finalUrl, null);
  assert.deepEqual(item.provenance.citations, []);
  assert.equal(item.provenance.fallbackReason, null);
  assert.equal(item.provenance.reasonCode, null);
  assert.equal(gw.getCalls(), 0, 'collect must never dispatch AI');

  // Look up persisted snapshot by ID and verify normalized text and hash.
  const persisted = JSON.parse(await readFile(join(proj.snapshotsDir, `${item.snapshotId}.json`), 'utf8'));
  assert.equal(persisted.text, expectedNormalized);
  assert.equal(persisted.text.includes('\r'), false);
  assert.equal(persisted.sha256, expectedHash);
  assert.equal(persisted.sourceHash, expectedHash);

  // Re-sending same requestId + same payload replays the saved snapshot even if the file changes.
  await writeFile(crlfFile, '# Nội dung đã thay đổi sau khi collect\n', 'utf8');
  const replay = await runCli([
    'collect', '--config', proj.configPath, '--json', '--request-id', 'req-v03-a01',
    '--file', crlfFile,
  ], { cwd: proj.root, env: proj.env });
  const replayEnv = assertValidV1Envelope(replay.stdout, replay.code);
  assert.equal(replayEnv.data.items[0].snapshotId, item.snapshotId);
  assert.equal(replayEnv.data.items[0].sourceHash, expectedHash);
  assert.equal(gw.getCalls(), 0);

  // Same requestId with different file returns conflict (exit 3).
  const otherFile = join(proj.root, 'inputs', 'other.md');
  await writeFile(otherFile, '# Bài khác\n', 'utf8');
  const conflict = await runCli([
    'collect', '--config', proj.configPath, '--json', '--request-id', 'req-v03-a01',
    '--file', otherFile,
  ], { cwd: proj.root, env: proj.env });
  const conflictEnv = assertValidV1Envelope(conflict.stdout, conflict.code);
  assert.equal(conflict.code, 3);
  assert.equal(conflictEnv.error.code, 'conflict');

  // Snapshot collected by V03 can be consumed by generate --snapshot-id.
  const gen = await runCli([
    'generate', '--config', proj.configPath, '--json', '--request-id', 'req-gen-a01',
    '--snapshot-id', item.snapshotId, '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const genEnv = assertValidV1Envelope(gen.stdout, gen.code);
  assert.equal(genEnv.ok, true);
  assert.equal(genEnv.data.state, 'completed');
  assert.equal(gw.getCalls(), 1);
});

test('template details describe renderer and Chibi modes without exposing local paths', async (t) => {
  const proj = await createTempProject(t);
  const result = await runCli(['templates', 'list', '--details', '--config', proj.configPath, '--json'],
    { cwd: proj.root, env: proj.env });
  const { templates } = assertValidV1Envelope(result.stdout, result.code).data;
  const compare = templates.find(({ id }) => id === 'frame-compare-a-b');
  assert.equal(compare.composition, 'frame');
  assert.deepEqual(compare.chibi, { modes: [false, true], default: true });
  assert.equal(compare.path, undefined);
  for (const id of ['frame-ads-chibi', 'frame-chibi']) {
    assert.deepEqual(templates.find((entry) => entry.id === id).chibi, { modes: [false, true], default: true });
  }
  assert.deepEqual(templates.find(({ id }) => id === 'editorial-vertical').chibi, { modes: [false], default: false });
});

test('RSS CLI exposes a single snapshot for Studio and keeps multi-item collections intact', async (t) => {
  const proj = await createTempProject(t);
  const feed = join(proj.root, 'inputs', 'studio.rss');
  const entry = (id) => `<item><title>Bài ${id}</title><guid isPermaLink="false">${id}</guid>
    <description>${sufficientSnippet}</description></item>`;
  const writeFeed = (...ids) => writeFile(feed, `<rss><channel><title>Tin công nghệ</title>
    ${ids.map(entry).join('')}</channel></rss>`);
  const collect = async (id) => {
    const result = await runCli([
      'collect', '--config', proj.configPath, '--json', '--request-id', id, '--rss-file', feed,
    ], { cwd: proj.root, env: proj.env });
    assert.equal(result.code, 0, result.stderr);
    return assertValidV1Envelope(result.stdout, result.code).data;
  };
  await writeFeed('first');
  const single = await collect('req-studio-one-rss-item');
  const [item] = single.items;
  assert.equal(item.state, 'ready');
  assert.deepEqual(
    { snapshotId: single.snapshotId, sourceKey: single.sourceKey, sourceHash: single.sourceHash },
    { snapshotId: item.snapshotId, sourceKey: item.sourceKey, sourceHash: item.sourceHash },
  );

  await writeFeed('first', 'second');
  assert.deepEqual(await collect('req-studio-one-rss-item'), single);
  const multiple = await collect('req-studio-two-rss-items');
  assert.equal(multiple.items.length, 2);
  assert.equal(multiple.snapshotId, undefined);
});

test('V03-A02: HTTP URL collect preserves content-bearing query params, strips fragments, records original/final URL and citations', async (t) => {
  let aiCalls = 0;
  const proj = await createTempProject(t);
  const app = createApp(proj.config, {
    fetch: async () => { aiCalls++; throw new Error('AI must not be called'); },
    source: {
      lookupFn: publicLookup,
      request: async (url, address) => {
        assert.equal(address.address, '93.184.215.14');
        if (url.pathname === '/go') {
          return page('', { location: '/article?id=42&lang=vi&utm_source=newsletter#top' }, 302);
        }
        assert.equal(url.pathname, '/article');
        assert.equal(url.search, '?id=42&lang=vi&utm_source=newsletter');
        return page(fullHtml, { 'content-type': 'text/html; charset=utf-8' });
      },
    },
  });

  const result = await app.collect({
    kind: 'url',
    value: 'https://example.com/go?ref=home#section',
  });
  assert.equal(result.items.length, 1);
  const [item] = result.items;
  assert.equal(item.state, 'ready');
  assert.equal(item.reader, 'http');
  assert.equal(item.kind, 'url');
  assert.equal(item.sourceKey, 'https://example.com/article?id=42&lang=vi');
  assert.equal(item.provenance.originalUrl, 'https://example.com/go?ref=home');
  assert.equal(item.provenance.finalUrl, 'https://example.com/article?id=42&lang=vi');
  assert.equal(item.provenance.fallbackReason, null);
  assert.equal(item.provenance.reasonCode, null);
  assert.ok(item.provenance.citations.some((c) => c.url === 'https://example.com/article?id=42&lang=vi' && c.excerpt));
  assert.equal(aiCalls, 0);

  const loaded = await app.getSnapshot(item.snapshotId);
  assert.equal(loaded.sourceHash, item.sourceHash);
  assert.equal(loaded.sha256, item.sourceHash);
  assert.equal(loaded.textBytes, Buffer.byteLength(loaded.text, 'utf8'));
  assert.match(loaded.text, /Tin Công Nghệ V03/);
});

test('V03-A03: HTTP 403, empty HTML, timeout, and login wall fall back to matching RSS snippet with provenance and 0 AI calls', async (t) => {
  const cases = [
    {
      name: 'http_403',
      url: 'https://news.example.com/posts/forbidden-403?edition=2026',
      expectedReason: 'http_403',
      request: async () => page('Forbidden', { 'content-type': 'text/html' }, 403),
    },
    {
      name: 'empty_html',
      url: 'https://news.example.com/posts/empty-html?edition=2026',
      expectedReason: 'empty_html',
      request: async () => page('<html><head><title>Empty</title></head><body></body></html>', { 'content-type': 'text/html' }, 200),
    },
    {
      name: 'timeout',
      url: 'https://news.example.com/posts/slow-timeout?edition=2026',
      expectedReason: 'timeout',
      request: async (_url, _addr, signal) => new Promise((_resolve, reject) => {
        const timer = setInterval(() => {}, 25);
        signal.addEventListener('abort', () => {
          clearInterval(timer);
          reject(signal.reason);
        }, { once: true });
      }),
    },
    {
      name: 'login_wall',
      url: 'https://news.example.com/posts/member-only?edition=2026',
      expectedReason: 'login_wall',
      request: async () => page(
        '<html><head><title>Sign in</title></head><body><form><input type="password"/></form><p>Please sign in to continue reading.</p></body></html>',
        { 'content-type': 'text/html' },
        200,
      ),
    },
  ];

  for (const tc of cases) {
    let aiCalls = 0;
    const proj = await createTempProject(t);
    const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Tech Feed</title>
    <link>https://news.example.com</link>
    <item>
      <title>Bài viết ${tc.name}</title>
      <link>${tc.url}</link>
      <guid>${tc.url}</guid>
      <description><![CDATA[<p>${sufficientSnippet}</p>]]></description>
    </item>
  </channel>
</rss>`;
    const rssFile = join(proj.root, 'inputs', `${tc.name}.xml`);
    await writeFile(rssFile, rssXml, 'utf8');

    const app = createApp(proj.config, {
      fetch: async () => { aiCalls++; throw new Error('AI must not be called'); },
      source: {
        lookupFn: publicLookup,
        timeoutMs: 35,
        request: tc.request,
      },
    });

    const result = await app.collect({ kind: 'rss-file', value: rssFile });
    assert.equal(result.items.length, 1);
    const [item] = result.items;
    assert.equal(item.state, 'ready', `${tc.name} must fall back to ready via RSS snippet`);
    assert.equal(item.reader, 'rss');
    assert.equal(item.sourceKey, tc.url);
    assert.equal(item.provenance.fallbackReason, tc.expectedReason);
    assert.equal(item.provenance.reasonCode, null);
    assert.equal(item.provenance.originalUrl, tc.url);
    assert.ok(item.provenance.citations.length >= 1);
    assert.equal(aiCalls, 0);

    const loaded = await app.getSnapshot(item.snapshotId);
    assert.match(loaded.text, /đoạn tóm tắt RSS đủ dài/);
  }

  // Also verify Atom 1.0 XML parsing works cleanly with zero external deps.
  const atomParsed = parseFeedXml(`<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom Feed</title>
  <link href="https://atom.example.com/"/>
  <entry>
    <title>Atom &amp; Entry</title>
    <id>urn:uuid:1234</id>
    <link rel="alternate" href="https://atom.example.com/e1?v=1"/>
    <summary type="html">&lt;p&gt;${sufficientSnippet}&lt;/p&gt;</summary>
  </entry>
</feed>`);
  assert.equal(atomParsed.format, 'atom');
  assert.equal(atomParsed.items.length, 1);
  assert.equal(atomParsed.items[0].title, 'Atom & Entry');
  assert.equal(atomParsed.items[0].link, 'https://atom.example.com/e1?v=1');
  assert.match(atomParsed.items[0].snippet, /đoạn tóm tắt RSS đủ dài/);
});

test('V03-A04: HTTP failure + missing RSS snippet returns needs_review and blocks run/generate --snapshot-id before AI dispatch', async (t) => {
  const gw = await createMockGateway(t, async ({ res }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ run_id: 'should-never-happen', provider: 'codex', text: JSON.stringify(fixturePlan) }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  const rssFile = join(proj.root, 'inputs', 'no-snippet.xml');
  await writeFile(rssFile, `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Sparse Feed</title>
    <item>
      <title>Blocked Article</title>
      <link>https://blocked.example.com/post-1</link>
      <description></description>
    </item>
  </channel>
</rss>`, 'utf8');

  const app = createApp(proj.config, {
    source: {
      lookupFn: publicLookup,
      request: async () => page('Forbidden', { 'content-type': 'text/html' }, 403),
    },
  });

  const collected = await app.collect({ kind: 'rss-file', value: rssFile });
  assert.equal(collected.items.length, 1);
  const [item] = collected.items;
  assert.equal(item.state, 'needs_review');
  assert.equal(item.reader, 'none');
  assert.equal(item.provenance.fallbackReason, 'http_403');
  assert.equal(item.provenance.reasonCode, 'missing_rss_snippet');
  assert.equal(gw.getCalls(), 0);

  // Attempting `contentkit run --snapshot-id <id>` MUST be blocked before AI dispatch!
  const runBlocked = await runCli([
    'run', '--config', proj.configPath, '--json', '--request-id', 'req-run-needs-review',
    '--snapshot-id', item.snapshotId, '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const runBlockedEnv = assertValidV1Envelope(runBlocked.stdout, runBlocked.code);
  assert.equal(runBlocked.code, 3);
  assert.equal(runBlockedEnv.ok, false);
  assert.equal(runBlockedEnv.error.code, 'snapshot_needs_review');
  assert.equal(runBlockedEnv.error.details.reasonCode, 'missing_rss_snippet');
  assert.equal(gw.getCalls(), 0);

  // Attempting `contentkit generate --snapshot-id <id>` MUST also be blocked before AI dispatch!
  const genBlocked = await runCli([
    'generate', '--config', proj.configPath, '--json', '--request-id', 'req-gen-needs-review',
    '--snapshot-id', item.snapshotId, '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const genBlockedEnv = assertValidV1Envelope(genBlocked.stdout, genBlocked.code);
  assert.equal(genBlocked.code, 3);
  assert.equal(genBlockedEnv.ok, false);
  assert.equal(genBlockedEnv.error.code, 'snapshot_needs_review');
  assert.equal(gw.getCalls(), 0);
});

test('V03-A05: legacy Firecrawl-enabled config preserves priority and HTTP fallback; new default config never calls Firecrawl', async (t) => {
  // 1. Legacy config with Firecrawl enabled.
  const legacyProj = await createTempProject(t, {
    customConfig: { source: { firecrawl: { tokenEnv: 'FIRE_KEY' } } },
    env: { FIRE_KEY: 'legacy-fire-key' },
  });

  // 1a. Legacy Firecrawl succeeds first -> direct HTTP is not called.
  const orderSuccess = [];
  const legacyAppOk = createApp(legacyProj.config, {
    source: {
      lookupFn: publicLookup,
      fetchFn: async (url, { headers }) => {
        orderSuccess.push('firecrawl');
        assert.equal(url, 'https://api.firecrawl.dev/v2/scrape');
        assert.equal(headers.Authorization, 'Bearer legacy-fire-key');
        return Response.json({
          success: true,
          data: {
            markdown: '# Firecrawl Article\n\n' + 'Nội dung lấy từ Firecrawl thành công. '.repeat(5),
            metadata: { title: 'Firecrawl Article', url: 'https://example.com/fc-ok', statusCode: 200 },
          },
        });
      },
      request: async () => {
        orderSuccess.push('http');
        return page(fullHtml, { 'content-type': 'text/html' });
      },
    },
  });
  const fcOk = await legacyAppOk.collect({ kind: 'url', value: 'https://example.com/fc-ok' });
  assert.deepEqual(orderSuccess, ['firecrawl']);
  assert.equal(fcOk.items[0].state, 'ready');
  assert.equal(fcOk.items[0].reader, 'firecrawl');
  assert.equal(fcOk.items[0].provenance.fallbackReason, null);

  // 1b. Legacy Firecrawl fails (503) -> falls back to direct HTTP in exact legacy order.
  const orderFallback = [];
  const legacyAppFallback = createApp(legacyProj.config, {
    source: {
      lookupFn: publicLookup,
      fetchFn: async () => {
        orderFallback.push('firecrawl');
        return Response.json({}, { status: 503 });
      },
      request: async () => {
        orderFallback.push('http');
        return page(fullHtml, { 'content-type': 'text/html' });
      },
    },
  });
  const fcFallback = await legacyAppFallback.collect({ kind: 'url', value: 'https://example.com/fc-fallback' });
  assert.deepEqual(orderFallback, ['firecrawl', 'http']);
  assert.equal(fcFallback.items[0].state, 'ready');
  assert.equal(fcFallback.items[0].reader, 'http');
  assert.equal(fcFallback.items[0].provenance.fallbackReason, 'firecrawl_failed');

  // 2. New default config (no source.firecrawl, even with FIRE_KEY in env) -> NEVER opens Firecrawl.
  const newProj = await createTempProject(t, { env: { FIRE_KEY: 'unused-fire-key' } });
  let firecrawlCalls = 0;
  const newApp = createApp(newProj.config, {
    source: {
      lookupFn: publicLookup,
      fetchFn: async () => {
        firecrawlCalls++;
        throw new Error('Firecrawl must not be called in new default config');
      },
      request: async () => page(fullHtml, { 'content-type': 'text/html' }),
    },
  });
  const newRes = await newApp.collect({ kind: 'url', value: 'https://example.com/default-http' });
  assert.equal(firecrawlCalls, 0);
  assert.equal(newRes.items[0].state, 'ready');
  assert.equal(newRes.items[0].reader, 'http');
  assert.equal(newRes.items[0].provenance.fallbackReason, null);

  // 3. Config with explicit firecrawl.enabled: false -> NEVER opens Firecrawl.
  const disabledProj = await createTempProject(t, {
    customConfig: { source: { firecrawl: { enabled: false, tokenEnv: 'FIRE_KEY' } } },
    env: { FIRE_KEY: 'disabled-fire-key' },
  });
  const disabledApp = createApp(disabledProj.config, {
    source: {
      lookupFn: publicLookup,
      fetchFn: async () => {
        firecrawlCalls++;
        throw new Error('Firecrawl must not be called when disabled');
      },
      request: async () => page(fullHtml, { 'content-type': 'text/html' }),
    },
  });
  const disabledRes = await disabledApp.collect({ kind: 'url', value: 'https://example.com/disabled-fc' });
  assert.equal(firecrawlCalls, 0);
  assert.equal(disabledRes.items[0].reader, 'http');
});

test('V03 extra: security violations stop immediately without RSS fallback and partial/corrupt snapshots are rejected', async (t) => {
  const proj = await createTempProject(t);
  const rssFile = join(proj.root, 'inputs', 'unsafe-item.xml');
  await writeFile(rssFile, `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Unsafe Feed</title>
    <item>
      <title>Internal Metadata</title>
      <link>http://169.254.169.254/latest/meta-data</link>
      <description>${sufficientSnippet}</description>
    </item>
  </channel>
</rss>`, 'utf8');

  const source = createSourceService(proj.config, { lookupFn: publicLookup });
  await assert.rejects(
    source.collect({ kind: 'rss-file', value: rssFile }),
    (err) => err instanceof SourceSecurityError && err.code === 'unsafe_source',
  );

  // Symlink escape on --rss-file is also rejected as SourceSecurityError.
  const outside = join(proj.root, 'outside.xml');
  await writeFile(outside, '<rss><channel></channel></rss>', 'utf8');
  const escapedLink = join(proj.root, 'inputs', 'escaped.xml');
  await symlink(outside, escapedLink);
  await assert.rejects(
    source.collect({ kind: 'rss-file', value: escapedLink }),
    (err) => err instanceof SourceSecurityError && /outside configured/.test(err.message),
  );

  // CLI classifies unsafe source as exit 2 + code unsafe_source.
  const cliUnsafe = await runCli([
    'collect', '--config', proj.configPath, '--json', '--request-id', 'req-unsafe-url',
    '--url', 'http://127.0.0.1/secret',
  ], { cwd: proj.root, env: proj.env });
  const cliUnsafeEnv = assertValidV1Envelope(cliUnsafe.stdout, cliUnsafe.code);
  assert.equal(cliUnsafe.code, 2);
  assert.equal(cliUnsafeEnv.error.code, 'unsafe_source');

  // Partial / corrupt snapshot file on disk is rejected with snapshot_corrupt.
  await mkdir(proj.snapshotsDir, { recursive: true });
  await writeFile(join(proj.snapshotsDir, 'snap-partial.json'), '{"snapshotId":"snap-partial","text":', 'utf8');
  await assert.rejects(
    source({ kind: 'snapshot', value: 'snap-partial' }),
    (err) => err.code === 'snapshot_corrupt' && err.exitCode === 3,
  );
});

test('V29-G: collect --duration-policy content counts facts and holds back a source with fewer than 3', async (t) => {
  const proj = await createTempProject(t);
  await writeFile(join(proj.root, 'inputs', 'thin.md'), facts.slice(0, 2).join(' '));
  await writeFile(join(proj.root, 'inputs', 'full.md'), facts.slice(0, 4).join(' '));
  await writeFile(join(proj.root, 'inputs', 'empty.md'), ' ');
  await writeFile(join(proj.root, 'inputs', 'feed.xml'), `<rss version="2.0"><channel><title>Feed</title>${
    [2, 3].map((count) => `<item><title>Bài ngắn</title><guid>g${count}</guid><description>${facts.slice(0, count).join(' ')}</description></item>`).join('')
  }</channel></rss>`);
  const collect = async (...flags) => {
    const result = await runCli(['collect', '--config', proj.configPath, '--json', ...flags], { cwd: proj.root, env: proj.env });
    return assertValidV1Envelope(result.stdout, result.code);
  };
  const shown = ({ data }) => data.items.map(({ state, contentUnits, provenance }) => [state, contentUnits, provenance.reasonCode]);
  const content = ['--duration-policy', 'content'];
  const thin = ['--file', 'inputs/thin.md'];
  assert.deepEqual(shown(await collect(...thin)), [['ready', undefined, null]]);
  assert.deepEqual(shown(await collect(...thin, '--duration-policy', 'fixed')), [['ready', undefined, null]]);
  const held = await collect(...thin, ...content, '--request-id', 'v29-g');
  assert.deepEqual(shown(held), [['needs_review', 2, 'insufficient_content']]);
  assert.deepEqual(shown(await collect('--file', 'inputs/full.md', ...content)), [['ready', 4, null]]);
  assert.deepEqual(shown(await collect('--file', 'inputs/empty.md', ...content)), [['needs_review', 0, 'empty_file']], 'an earlier reason stays');
  assert.deepEqual(shown(await collect('--rss-file', 'inputs/feed.xml', ...content)).map(([state]) => state), ['needs_review', 'ready']);

  // The policy is part of the request: a repeat needs the same flag, and `fixed` is the same as none.
  assert.equal((await collect(...thin, ...content, '--request-id', 'v29-g')).data.items[0].snapshotId, held.data.items[0].snapshotId);
  assert.equal((await collect(...thin, '--request-id', 'v29-g')).error.code, 'conflict');
  const plain = await collect(...thin, '--request-id', 'v29-g2');
  assert.equal((await collect(...thin, '--duration-policy', 'fixed', '--request-id', 'v29-g2')).data.items[0].snapshotId, plain.data.items[0].snapshotId);
  const snapshot = JSON.parse(await readFile(join(proj.snapshotsDir, `${held.data.items[0].snapshotId}.json`), 'utf8'));
  assert.equal(snapshot.contentUnits, 2);
  assert.equal(snapshot.provenance.contentUnits, undefined);
});
