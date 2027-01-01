import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import {
  createApp,
  createHistoryStore,
  loadConfig,
  normalizeCveId,
  normalizeWeeklySourceKey,
  sanitizeDefensiveText,
  SourceSecurityError,
} from '../src/app/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import { sha256 } from '../src/services/files.mjs';

const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const fixturePlan = JSON.parse(await readFile(new URL('../fixtures/m0/slide/plan.json', import.meta.url), 'utf8'));
const publicLookup = async () => [{ address: '93.184.215.14', family: 4 }];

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

async function createLocalFixtureServer(t, routes) {
  const hits = [];
  const server = createServer((req, res) => {
    const host = (req.headers.host || '').split(':')[0];
    const key = `${host}${req.url}`;
    hits.push({ host, url: req.url, key });
    const handler = routes[key] ?? routes[req.url];
    if (!handler) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain');
      res.end('Not found');
      return;
    }
    if (typeof handler === 'function') {
      handler(req, res);
      return;
    }
    res.statusCode = handler.statusCode ?? 200;
    for (const [h, v] of Object.entries(handler.headers ?? {})) {
      res.setHeader(h, v);
    }
    res.end(handler.body ?? '');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const { port } = server.address();
  // Routes V03 pinnedRequest calls (already verified by publicAddress against publicLookup)
  // to our offline local HTTP server while preserving Host header, path, query, and AbortSignal.
  const request = (url, address, signal) => {
    assert.equal(address.address, '93.184.215.14', 'V03 publicAddress DNS/IP pinning must execute first');
    return new Promise((resolve, reject) => {
      const req = httpRequest({
        hostname: '127.0.0.1',
        port,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        signal,
        headers: {
          Host: url.hostname,
          'Accept-Encoding': 'identity',
          'User-Agent': 'voice-content-kit/0.1',
        },
      }, resolve);
      req.on('error', reject);
      req.end();
    });
  };

  return { port, hits, request };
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

async function createTempProject(t, { baseUrl = 'http://127.0.0.1:1', env = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v09-'));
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
          workspaceId: 'v09-test',
          provider: 'codex',
          tokenEnv: 'TEST_V09_TOKEN',
          stream: false,
        },
      },
    },
  }));
  const mergedEnv = { TEST_V09_TOKEN: 'secret-v09-token', ...env };
  const config = await loadConfig(configPath, { cwd: root, env: mergedEnv });
  return { root, configPath, config, env: mergedEnv, snapshotsDir: join(root, 'data', 'snapshots') };
}

test('V09-A01: weekly collector produces stable period/topic sourceKey, excludes out-of-window & duplicate URLs across feeds, and records full provenance', async (t) => {
  const gw = await createMockGateway(t, async ({ res, callIndex }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ run_id: `gw-v09-a01-${callIndex}`, provider: 'codex', text: JSON.stringify(fixturePlan) }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });

  const feed1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>AI Infra Digest</title>
    <link>https://alpha.example.test</link>
    <item>
      <title>New Open-Weight Inference Engine Cuts Latency 40%</title>
      <link>https://news.example.test/posts/inference-engine?id=101&amp;utm_source=feed1#top</link>
      <pubDate>Tue, 08 Dec 2026 10:00:00 GMT</pubDate>
      <description><![CDATA[<p>Benchmarks across 8-GPU nodes show a 40% reduction in p99 token latency with deterministic batching and zero quantization drift.</p>]]></description>
    </item>
    <item>
      <title>Old Release Before Window</title>
      <link>https://news.example.test/posts/too-old?id=99</link>
      <pubDate>Sun, 06 Dec 2026 23:59:59 GMT</pubDate>
      <description><![CDATA[<p>This article was published one second before the Monday UTC start of ISO week 2026-W50 and must be excluded.</p>]]></description>
    </item>
  </channel>
</rss>`;

  const feed2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Cloud Weekly</title>
    <link>https://beta.example.test</link>
    <item>
      <title>Duplicate Coverage of Open-Weight Inference Engine</title>
      <link>https://news.example.test/posts/inference-engine?id=101&amp;utm_medium=social</link>
      <pubDate>Tue, 08 Dec 2026 10:30:00 GMT</pubDate>
      <description><![CDATA[<p>Same canonical article URL arriving via second feed with different tracking params; must be deduplicated before limit.</p>]]></description>
    </item>
    <item>
      <title>Distributed KV Cache Standard Reaches v1.0</title>
      <link>https://news.example.test/posts/kv-cache-v1?edition=2026</link>
      <pubDate>Thu, 10 Dec 2026 15:00:00 GMT</pubDate>
      <description><![CDATA[<p>Storage and inference teams publish an open wire protocol for sharing prefill KV caches across heterogeneous GPU clusters.</p>]]></description>
    </item>
    <item>
      <title>Future Announcement Outside Window</title>
      <link>https://news.example.test/posts/after-window</link>
      <pubDate>Mon, 14 Dec 2026 00:00:00 GMT</pubDate>
      <description><![CDATA[<p>Published after the Sunday UTC end of 2026-W50; must be excluded as out_of_window.</p>]]></description>
    </item>
  </channel>
</rss>`;

  const fixture = await createLocalFixtureServer(t, {
    'alpha.example.test/rss-old': { statusCode: 302, headers: { location: '/rss.xml' } },
    'alpha.example.test/rss.xml': { statusCode: 200, headers: { 'content-type': 'application/rss+xml; charset=utf-8' }, body: feed1Xml },
    'beta.example.test/rss.xml': { statusCode: 200, headers: { 'content-type': 'application/rss+xml; charset=utf-8' }, body: feed2Xml },
  });

  const app = createApp(proj.config, {
    source: { lookupFn: publicLookup, request: fixture.request },
  });

  const collected = await app.collect({
    kind: 'collector',
    collector: 'weekly',
    periodId: '2026-W50',
    topicGroup: 'AI Infra',
    windowStartUtc: '2026-12-07T00:00:00.000Z',
    windowEndUtc: '2026-12-13T23:59:59.999Z',
    referenceTimeUtc: '2026-12-13T20:00:00.000Z',
    limit: 2,
    feeds: [
      { id: 'alpha', publisher: 'Alpha Tech', url: 'https://alpha.example.test/rss-old' },
      { id: 'beta', publisher: 'Beta Cloud', url: 'https://beta.example.test/rss.xml' },
    ],
  }, { requestId: 'req-v09-a01' });

  assert.equal(collected.collector, 'weekly');
  assert.equal(collected.items.length, 1);
  assert.equal(gw.getCalls(), 0, 'collect must trigger 0 AI dispatches');

  const [item] = collected.items;
  assert.equal(item.state, 'ready');
  assert.equal(item.sourceKey, 'weekly:2026-w50:ai-infra');
  assert.equal(item.sourceKey, normalizeWeeklySourceKey('2026-W50', 'AI Infra'));
  assert.equal(item.fetchedAt, '2026-12-13T20:00:00.000Z');
  assert.equal(item.reader, 'rss');
  assert.equal(item.provenance.readerMode, 'rss');
  assert.equal(item.provenance.periodId, '2026-W50');
  assert.equal(item.provenance.topicGroup, 'AI Infra');
  assert.equal(item.provenance.windowStartUtc, '2026-12-07T00:00:00.000Z');
  assert.equal(item.provenance.windowEndUtc, '2026-12-13T23:59:59.999Z');

  // Exactly 2 unique in-window items kept (dedup ran BEFORE limit=2!).
  assert.equal(item.provenance.items.length, 2);
  assert.deepEqual(
    item.provenance.items.map((x) => x.canonicalUrl),
    [
      'https://news.example.test/posts/kv-cache-v1?edition=2026',
      'https://news.example.test/posts/inference-engine?id=101',
    ],
  );
  // Feed redirect finalUrl is preserved in provenance & sourceOutcomes.
  const alphaKept = item.provenance.items.find((x) => x.feedId === 'alpha');
  assert.equal(alphaKept.feedUrl, 'https://alpha.example.test/rss-old');
  assert.equal(alphaKept.feedFinalUrl, 'https://alpha.example.test/rss.xml');
  assert.equal(alphaKept.publishedAt, '2026-12-08T10:00:00.000Z');
  assert.ok(alphaKept.citations.some((c) => c.url === 'https://news.example.test/posts/inference-engine?id=101'));

  // Dropped items record both out_of_window (2) and duplicate_url (1).
  const droppedOut = collected.dropped.filter((d) => d.reason === 'out_of_window');
  const droppedDup = collected.dropped.filter((d) => d.reason === 'duplicate_url');
  assert.equal(droppedOut.length, 2);
  assert.equal(droppedDup.length, 1);
  assert.equal(droppedDup[0].canonicalUrl, 'https://news.example.test/posts/inference-engine?id=101');
  assert.equal(droppedDup[0].feedId, 'beta');
  assert.equal(droppedDup[0].keptFeedId, 'alpha');

  // Persisted snapshot on disk matches hash & integrates with generate + V04 dedup!
  const snapshot = await app.getSnapshot(item.snapshotId);
  assert.equal(snapshot.sourceHash, sha256(snapshot.text));
  assert.match(snapshot.text, /Distributed KV Cache Standard Reaches v1\.0/);
  assert.match(snapshot.text, /New Open-Weight Inference Engine Cuts Latency 40%/);
  assert.doesNotMatch(snapshot.text, /Old Release Before Window/);
  assert.doesNotMatch(snapshot.text, /Future Announcement Outside Window/);

  // Feed snapshot into `generate --snapshot-id` -> succeeds once, second run deduplicated by V04!
  const gen1 = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-v09-a01-gen-1',
    '--workflow-scope', 'wf-weekly',
    '--snapshot-id', item.snapshotId,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const gen1Env = assertValidV1Envelope(gen1.stdout, gen1.code);
  assert.equal(gen1Env.data.state, 'completed');
  assert.equal(gen1Env.data.sourceKey, 'weekly:2026-w50:ai-infra');
  assert.equal(gw.getCalls(), 1);

  const gen2 = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-v09-a01-gen-2',
    '--workflow-scope', 'wf-weekly',
    '--snapshot-id', item.snapshotId,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const gen2Env = assertValidV1Envelope(gen2.stdout, gen2.code);
  assert.equal(gen2Env.data.state, 'skipped');
  assert.equal(gen2Env.data.holdingRunId, gen1Env.data.runId);
  assert.equal(gw.getCalls(), 1, 'V04 dedup must prevent duplicate AI dispatch for same weekly period/topic sourceKey');
});

test('V09-A02: tech24 enforces exact UTC 24h boundary (drops 1s older item) and replays identical order/ID/hash on same requestId without refetching', async (t) => {
  const proj = await createTempProject(t);
  let aiCalls = 0;

  const referenceTimeUtc = '2026-12-13T12:00:00.000Z';
  const tech24FeedXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Tech24 Wire</title>
  <link href="https://wire.example.test/"/>
  <entry>
    <title>Exact 24h Boundary Release Notes</title>
    <id>urn:wire:boundary</id>
    <link rel="alternate" href="https://wire.example.test/articles/boundary?v=2&amp;utm_campaign=daily#sec1"/>
    <published>2026-12-12T12:00:00Z</published>
    <summary>This article sits at the exact 24-hour UTC lower boundary and must be included under the default closed-start UTC window policy with full provenance.</summary>
  </entry>
  <entry>
    <title>One Second Too Old Article</title>
    <id>urn:wire:too-old</id>
    <link rel="alternate" href="https://wire.example.test/articles/too-old"/>
    <published>2026-12-12T11:59:59Z</published>
    <summary>This article is strictly 1 second older than the 24-hour UTC window and must be excluded with an explicit out_of_window drop reason.</summary>
  </entry>
  <entry>
    <title>Newest Compiler Milestone</title>
    <id>urn:wire:newest</id>
    <link rel="alternate" href="https://wire.example.test/articles/compiler-milestone?lang=en"/>
    <published>2026-12-13T10:30:00Z</published>
    <summary>The latest systems compiler release introduces deterministic incremental builds and reduces cold link time by half across multi-core Linux hosts.</summary>
  </entry>
</feed>`;

  const fixture = await createLocalFixtureServer(t, {
    'wire.example.test/atom.xml': {
      statusCode: 200,
      headers: { 'content-type': 'application/atom+xml; charset=utf-8' },
      body: tech24FeedXml,
    },
  });

  const app = createApp(proj.config, {
    fetch: async () => { aiCalls++; throw new Error('AI must not be called'); },
    source: { lookupFn: publicLookup, request: fixture.request },
  });

  const input = {
    kind: 'collector',
    collector: 'tech24',
    referenceTimeUtc,
    windowHours: 24,
    feeds: [
      { id: 'wire', publisher: 'Tech24 Wire', url: 'https://wire.example.test/atom.xml' },
    ],
  };

  // First collection with fixed UTC clock and requestId.
  const first = await app.collect(input, { requestId: 'req-v09-a02' });
  assert.equal(aiCalls, 0);
  assert.equal(fixture.hits.length, 1);
  assert.equal(first.collector, 'tech24');
  assert.equal(first.window.windowStartUtc, '2026-12-12T12:00:00.000Z');
  assert.equal(first.window.windowEndUtc, '2026-12-13T12:00:00.000Z');

  // Exact boundary item is included, 1-second-older item is excluded.
  assert.equal(first.items.length, 2);
  assert.deepEqual(
    first.items.map((item) => item.sourceKey),
    [
      'https://wire.example.test/articles/compiler-milestone?lang=en',
      'https://wire.example.test/articles/boundary?v=2',
    ],
  );
  assert.equal(first.items[0].provenance.publishedAt, '2026-12-13T10:30:00.000Z');
  assert.equal(first.items[1].provenance.publishedAt, '2026-12-12T12:00:00.000Z');
  assert.ok(first.items[1].provenance.citations.some((c) => c.url === 'https://wire.example.test/articles/boundary?v=2'));
  assert.equal(first.dropped.length, 1);
  assert.equal(first.dropped[0].reason, 'out_of_window');
  assert.equal(first.dropped[0].canonicalUrl, 'https://wire.example.test/articles/too-old');

  // Repeat with the SAME requestId -> returns exact same order, snapshot IDs, and hashes with 0 refetches!
  const replay = await app.collect(input, { requestId: 'req-v09-a02' });
  assert.equal(fixture.hits.length, 1, 'same requestId must replay committed snapshots without refetching');
  assert.deepEqual(
    replay.items.map((i) => ({ id: i.snapshotId, key: i.sourceKey, hash: i.sourceHash })),
    first.items.map((i) => ({ id: i.snapshotId, key: i.sourceKey, hash: i.sourceHash })),
  );
  assert.deepEqual(replay.dropped, first.dropped);

  // Refresh with a NEW requestId -> refetches, issues new snapshot IDs, preserves identical order & hashes!
  const refreshed = await app.collect(input, { requestId: 'req-v09-a02-refresh' });
  assert.equal(fixture.hits.length, 2, 'new requestId must refresh from feeds');
  assert.notEqual(refreshed.items[0].snapshotId, first.items[0].snapshotId);
  assert.deepEqual(
    refreshed.items.map((i) => ({ key: i.sourceKey, hash: i.sourceHash })),
    first.items.map((i) => ({ key: i.sourceKey, hash: i.sourceHash })),
  );
});

test('V09-A03: cve collector merges duplicate CVE IDs preserving verified URLs, strips exploit PoC content, and marks incomplete CVE needs_review', async (t) => {
  const gw = await createMockGateway(t, async ({ res, callIndex }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ run_id: `gw-v09-a03-${callIndex}`, provider: 'codex', text: JSON.stringify(fixturePlan) }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });

  // Advisory Feed 1 (JSON): contains CVE-2026-54321 (lowercase + exploit PoC fields that MUST be stripped)
  // AND CVE-2026-99999 (missing remediation URL -> MUST be marked needs_review).
  const advisoryJson1 = JSON.stringify({
    title: 'Vendor Security Bulletins',
    advisories: [
      {
        cveId: 'cve-2026-54321',
        title: 'CVE-2026-54321 Gateway Auth Bypass',
        publishedAt: '2026-12-13T08:00:00Z',
        severity: 'HIGH',
        cvssScore: 8.6,
        summary: 'An authentication parsing flaw in Acme Edge Gateway allows bypass of header validation in self-hosted deployments.\n\nProof of Concept:\ncurl -X POST https://target.example/admin -H "X-Bypass: 1"\n\n```bash\npython3 -c "import os; os.system(\'id\')"\n```',
        poc: 'curl -H "X-Bypass: 1" https://target.example/admin',
        reproductionSteps: '1. Send crafted header to /admin endpoint',
        affected: [
          { vendor: 'Acme', product: 'Edge Gateway', versionRange: '< 4.2.1', fixedIn: '4.2.1' },
        ],
        remediation: 'Upgrade Acme Edge Gateway to 4.2.1 or restrict management plane access to trusted internal interfaces.',
        advisoryUrl: 'https://security.acme.example.test/advisories/acme-sa-2026-01',
        remediationUrl: 'https://security.acme.example.test/patches/edge-gateway-4.2.1',
        references: [
          { url: 'https://exploit-db.com/exploits/99999', tags: ['Exploit'] },
        ],
      },
      {
        cveId: 'CVE-2026-99999',
        title: 'CVE-2026-99999 Pending Vendor Patch',
        publishedAt: '2026-12-13T09:00:00Z',
        severity: 'MEDIUM',
        summary: 'A buffer boundary issue was reported in Beta Proxy telemetry module; vendor remediation link has not yet been published.',
        affected: ['Beta Proxy 1.x'],
        advisoryUrl: 'https://cert.example.test/notes/preliminary-99999',
        // Intentionally missing remediationUrl / patch reference!
      },
    ],
  });

  // Advisory Feed 2 (NVD 2.0 JSON): second independent record for the SAME CVE-2026-54321!
  const nvdJson2 = JSON.stringify({
    vulnerabilities: [
      {
        cve: {
          id: 'CVE-2026-54321',
          published: '2026-12-13T08:30:00.000',
          descriptions: [
            {
              lang: 'en',
              value: 'Acme Edge Gateway before 4.2.1 mishandles authentication headers on self-hosted clusters.',
            },
          ],
          metrics: {
            cvssMetricV31: [{ cvssData: { baseScore: 8.6, baseSeverity: 'HIGH' } }],
          },
          configurations: [
            {
              nodes: [
                {
                  cpeMatch: [
                    { vulnerable: true, criteria: 'cpe:2.3:a:acme:edge_gateway:*:*:*:*:*:*:*:*', versionEndExcluding: '4.2.1' },
                  ],
                },
              ],
            },
          ],
          references: [
            { url: 'https://docs.acme.example.test/release-notes/4.2.1', tags: ['Release Notes', 'Patch'] },
            { url: 'https://packetstormsecurity.com/files/poc-54321', tags: ['Exploit'] },
          ],
        },
      },
    ],
  });

  const fixture = await createLocalFixtureServer(t, {
    'security.acme.example.test/feed.json': {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: advisoryJson1,
    },
    'nvd.example.test/cves.json': {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: nvdJson2,
    },
  });

  const app = createApp(proj.config, {
    source: { lookupFn: publicLookup, request: fixture.request },
  });

  const collected = await app.collect({
    kind: 'collector',
    collector: 'cve',
    referenceTimeUtc: '2026-12-13T12:00:00.000Z',
    windowHours: 24,
    feeds: [
      { id: 'acme-advisories', publisher: 'Acme PSIRT', url: 'https://security.acme.example.test/feed.json' },
      { id: 'nvd-mirror', publisher: 'NVD', url: 'https://nvd.example.test/cves.json' },
    ],
  }, { requestId: 'req-v09-a03' });

  assert.equal(gw.getCalls(), 0, 'CVE collect must make 0 AI dispatches');
  assert.equal(collected.collector, 'cve');
  // 2 unique CVEs total (duplicate CVE-2026-54321 merged into 1 record!).
  assert.equal(collected.items.length, 2);

  const merged = collected.items.find((i) => i.sourceKey === 'CVE-2026-54321');
  const incomplete = collected.items.find((i) => i.sourceKey === 'CVE-2026-99999');
  assert.ok(merged, 'CVE-2026-54321 must exist with normalized uppercase sourceKey');
  assert.ok(incomplete, 'CVE-2026-99999 must exist');
  assert.equal(normalizeCveId('cve-2026-54321'), 'CVE-2026-54321');

  // Verify merged CVE-2026-54321 kept ALL verified advisory & remediation URLs from BOTH feeds.
  assert.equal(merged.state, 'ready');
  assert.equal(merged.provenance.cveId, 'CVE-2026-54321');
  assert.equal(merged.provenance.defensiveOnly, true);
  assert.equal(merged.provenance.sanitizedExploitContent, true);
  assert.ok(merged.provenance.advisoryUrls.includes('https://security.acme.example.test/advisories/acme-sa-2026-01'));
  assert.ok(merged.provenance.advisoryUrls.includes('https://nvd.nist.gov/vuln/detail/CVE-2026-54321'));
  assert.ok(merged.provenance.remediationUrls.includes('https://security.acme.example.test/patches/edge-gateway-4.2.1'));
  assert.ok(merged.provenance.remediationUrls.includes('https://docs.acme.example.test/release-notes/4.2.1'));
  assert.ok(merged.provenance.affected.some((a) => /Edge Gateway|edge_gateway/i.test(a)));
  assert.equal(merged.provenance.sources.length, 2);

  // Duplicate merge recorded in dropped log.
  assert.ok(collected.dropped.some((d) => d.reason === 'duplicate_cve_merged' && d.cveId === 'CVE-2026-54321'));

  // Verify NO exploit PoC / attack reproduction content or exploit URLs survived in snapshot text or provenance!
  const mergedSnap = await app.getSnapshot(merged.snapshotId);
  const serializedMerged = JSON.stringify(mergedSnap);
  assert.doesNotMatch(serializedMerged, /curl -X POST/i);
  assert.doesNotMatch(serializedMerged, /X-Bypass/i);
  assert.doesNotMatch(serializedMerged, /os\.system/i);
  assert.doesNotMatch(serializedMerged, /exploit-db\.com/i);
  assert.doesNotMatch(serializedMerged, /packetstormsecurity\.com/i);
  assert.doesNotMatch(serializedMerged, /Proof of Concept/i);

  // Verify incomplete CVE-2026-99999 is marked needs_review with provenance preserved and blocks AI dispatch!
  assert.equal(incomplete.state, 'needs_review');
  assert.equal(incomplete.provenance.reasonCode, 'missing_remediation_url');
  assert.deepEqual(incomplete.provenance.missingFields, ['remediationUrl']);
  assert.ok(incomplete.provenance.advisoryUrls.includes('https://cert.example.test/notes/preliminary-99999'));

  const blocked = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-v09-a03-blocked',
    '--snapshot-id', incomplete.snapshotId,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const blockedEnv = assertValidV1Envelope(blocked.stdout, blocked.code);
  assert.equal(blocked.code, 3);
  assert.equal(blockedEnv.ok, false);
  assert.equal(blockedEnv.error.code, 'snapshot_needs_review');
  assert.equal(gw.getCalls(), 0, 'needs_review CVE snapshot must never dispatch to AI');
});

test('V09-A04: all three collectors isolate simulated feed failures, produce valid snapshots, log per-source errors, and make 0 AI dispatches', async (t) => {
  const gw = await createMockGateway(t, async ({ res }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ run_id: 'must-not-be-called', provider: 'codex', text: JSON.stringify(fixturePlan) }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  const nowIso = '2026-12-13T12:00:00.000Z';

  const healthyRss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Healthy Tech Feed</title>
    <item>
      <title>Healthy Feed Story on GPU Scheduling</title>
      <link>https://healthy.example.test/story-gpu?ref=weekly</link>
      <pubDate>Sun, 13 Dec 2026 06:00:00 GMT</pubDate>
      <description><![CDATA[<p>Deterministic gang scheduling reduces tail latency across multi-tenant GPU inference pools while maintaining full isolation and reproducible throughput.</p>]]></description>
    </item>
  </channel>
</rss>`;

  const healthyCveJson = JSON.stringify({
    advisories: [
      {
        cveId: 'CVE-2026-77777',
        title: 'CVE-2026-77777 TLS Session Ticket Rotation Flaw',
        publishedAt: '2026-12-13T07:00:00Z',
        severity: 'HIGH',
        summary: 'Improper key rotation in ProxyTLS 3.1 allows reuse of expired session tickets on long-lived gateways.',
        affected: ['ProxyTLS 3.1.0 - 3.1.4'],
        remediation: 'Upgrade to ProxyTLS 3.1.5 and rotate TLS session ticket keys.',
        advisoryUrl: 'https://advisory.example.test/cve-2026-77777',
        remediationUrl: 'https://advisory.example.test/patches/proxytls-3.1.5',
      },
    ],
  });

  const fixture = await createLocalFixtureServer(t, {
    'healthy.example.test/rss.xml': { statusCode: 200, headers: { 'content-type': 'application/rss+xml' }, body: healthyRss },
    'healthy.example.test/cve.json': { statusCode: 200, headers: { 'content-type': 'application/json' }, body: healthyCveJson },
    'broken.example.test/503': { statusCode: 503, headers: { 'content-type': 'text/plain' }, body: 'Service Unavailable' },
    'broken.example.test/malformed': { statusCode: 200, headers: { 'content-type': 'application/xml' }, body: '<not-a-valid-feed>' },
    'broken.example.test/bad-json': { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"broken":' },
  });

  const app = createApp(proj.config, {
    source: { lookupFn: publicLookup, request: fixture.request },
  });

  // 1. weekly with 1 healthy feed + 1 HTTP 503 failing feed.
  const weeklyRes = await app.collect({
    kind: 'collector',
    collector: 'weekly',
    periodId: '2026-W50',
    topicGroup: 'systems',
    referenceTimeUtc: nowIso,
    feeds: [
      { id: 'healthy-rss', url: 'https://healthy.example.test/rss.xml' },
      { id: 'broken-503', url: 'https://broken.example.test/503' },
    ],
  }, { requestId: 'req-v09-a04-weekly' });
  assert.equal(weeklyRes.items.length, 1);
  assert.equal(weeklyRes.items[0].state, 'ready');
  assert.equal(weeklyRes.sourceOutcomes.length, 2);
  assert.equal(weeklyRes.sourceOutcomes[0].ok, true);
  assert.equal(weeklyRes.sourceOutcomes[1].ok, false);
  assert.equal(weeklyRes.sourceOutcomes[1].feedId, 'broken-503');
  assert.equal(weeklyRes.sourceOutcomes[1].errorCode, 'http_503');
  const weeklySnap = await app.getSnapshot(weeklyRes.items[0].snapshotId);
  assert.equal(weeklySnap.sourceHash, sha256(weeklySnap.text));

  // 2. tech24 with 1 healthy feed + 1 malformed XML feed.
  const tech24Res = await app.collect({
    kind: 'collector',
    collector: 'tech24',
    referenceTimeUtc: nowIso,
    feeds: [
      { id: 'healthy-rss', url: 'https://healthy.example.test/rss.xml' },
      { id: 'broken-xml', url: 'https://broken.example.test/malformed' },
    ],
  }, { requestId: 'req-v09-a04-tech24' });
  assert.equal(tech24Res.items.length, 1);
  assert.equal(tech24Res.items[0].state, 'ready');
  assert.equal(tech24Res.sourceOutcomes.length, 2);
  assert.equal(tech24Res.sourceOutcomes[0].ok, true);
  assert.equal(tech24Res.sourceOutcomes[1].ok, false);
  assert.equal(tech24Res.sourceOutcomes[1].feedId, 'broken-xml');
  assert.equal(tech24Res.sourceOutcomes[1].errorCode, 'parse_error');
  const tech24Snap = await app.getSnapshot(tech24Res.items[0].snapshotId);
  assert.equal(tech24Snap.sourceHash, sha256(tech24Snap.text));

  // 3. cve with 1 healthy advisory feed + 1 corrupt JSON feed.
  const cveRes = await app.collect({
    kind: 'collector',
    collector: 'cve',
    referenceTimeUtc: nowIso,
    feeds: [
      { id: 'healthy-cve', url: 'https://healthy.example.test/cve.json' },
      { id: 'broken-json', url: 'https://broken.example.test/bad-json' },
    ],
  }, { requestId: 'req-v09-a04-cve' });
  assert.equal(cveRes.items.length, 1);
  assert.equal(cveRes.items[0].state, 'ready');
  assert.equal(cveRes.items[0].sourceKey, 'CVE-2026-77777');
  assert.equal(cveRes.sourceOutcomes.length, 2);
  assert.equal(cveRes.sourceOutcomes[0].ok, true);
  assert.equal(cveRes.sourceOutcomes[1].ok, false);
  assert.equal(cveRes.sourceOutcomes[1].feedId, 'broken-json');
  assert.equal(cveRes.sourceOutcomes[1].errorCode, 'parse_error');
  const cveSnap = await app.getSnapshot(cveRes.items[0].snapshotId);
  assert.equal(cveSnap.sourceHash, sha256(cveSnap.text));

  // Zero AI provider dispatches across all 3 collectors!
  assert.equal(gw.getCalls(), 0);
});

test('V09 CLI & Security: CLI collect --collector with --collector-config replays idempotently, rejects unsafe SSRF feed URLs, and rejects conflicting flags', async (t) => {
  const proj = await createTempProject(t);

  // Write offline fixture RSS feed inside inputs/ and collector config JSON.
  const rssPath = join(proj.root, 'inputs', 'tech24-cli.xml');
  await writeFile(rssPath, `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Offline Tech24</title>
    <item>
      <title>CLI Collector Integration Story</title>
      <link>https://cli.example.test/posts/v09-cli?tab=overview</link>
      <pubDate>Sun, 13 Dec 2026 09:00:00 GMT</pubDate>
      <description><![CDATA[<p>End-to-end CLI verification confirms collector-config loading, UTC window determinism, and V1 JSON envelope compliance.</p>]]></description>
    </item>
  </channel>
</rss>`, 'utf8');

  const collectorConfigPath = join(proj.root, 'tech24-config.json');
  await writeFile(collectorConfigPath, JSON.stringify({
    collector: 'tech24',
    windowHours: 24,
    feeds: [{ id: 'offline-rss', publisher: 'Offline Wire', file: 'inputs/tech24-cli.xml' }],
  }, null, 2), 'utf8');

  // 1. CLI collect --collector tech24 --collector-config ... --now ... --request-id ... --json
  const res1 = await runCli([
    'collect', '--config', proj.configPath, '--json',
    '--collector', 'tech24',
    '--collector-config', collectorConfigPath,
    '--now', '2026-12-13T12:00:00Z',
    '--request-id', 'req-v09-cli-1',
  ], { cwd: proj.root, env: proj.env });
  const env1 = assertValidV1Envelope(res1.stdout, res1.code);
  assert.equal(env1.ok, true);
  assert.equal(env1.data.collector, 'tech24');
  assert.equal(env1.data.items.length, 1);
  assert.equal(env1.data.items[0].sourceKey, 'https://cli.example.test/posts/v09-cli?tab=overview');

  // 2. Replay same requestId returns identical snapshotId & hash even if feed file changes.
  await writeFile(rssPath, '<rss version="2.0"><channel><title>Changed</title></channel></rss>', 'utf8');
  const res2 = await runCli([
    'collect', '--config', proj.configPath, '--json',
    '--collector', 'tech24',
    '--collector-config', collectorConfigPath,
    '--now', '2026-12-13T12:00:00Z',
    '--request-id', 'req-v09-cli-1',
  ], { cwd: proj.root, env: proj.env });
  const env2 = assertValidV1Envelope(res2.stdout, res2.code);
  assert.equal(env2.ok, true);
  assert.equal(env2.data.items[0].snapshotId, env1.data.items[0].snapshotId);
  assert.equal(env2.data.items[0].sourceHash, env1.data.items[0].sourceHash);

  // 3. Unsafe SSRF feed URL (127.0.0.1) is rejected with exit 2 unsafe_source!
  const ssrfRes = await runCli([
    'collect', '--config', proj.configPath, '--json',
    '--collector', 'tech24',
    '--feeds', 'http://127.0.0.1:9999/internal.xml',
    '--now', '2026-12-13T12:00:00Z',
    '--request-id', 'req-v09-ssrf',
  ], { cwd: proj.root, env: proj.env });
  const ssrfEnv = assertValidV1Envelope(ssrfRes.stdout, ssrfRes.code);
  assert.equal(ssrfRes.code, 2);
  assert.equal(ssrfEnv.error.code, 'unsafe_source');

  // Programmatic SSRF check also throws SourceSecurityError directly.
  const app = createApp(proj.config);
  await assert.rejects(
    app.collect({
      kind: 'collector',
      collector: 'cve',
      referenceTimeUtc: '2026-12-13T12:00:00Z',
      feeds: [{ id: 'bad-ssrf', url: 'http://169.254.169.254/latest/meta-data' }],
    }),
    (err) => err instanceof SourceSecurityError && err.code === 'unsafe_source',
  );

  // 4. Mixing --collector with --file returns exit 2 invalid_arguments.
  const mixRes = await runCli([
    'collect', '--config', proj.configPath, '--json',
    '--collector', 'weekly',
    '--file', rssPath,
    '--request-id', 'req-v09-mix',
  ], { cwd: proj.root, env: proj.env });
  const mixEnv = assertValidV1Envelope(mixRes.stdout, mixRes.code);
  assert.equal(mixRes.code, 2);
  assert.equal(mixEnv.error.code, 'invalid_arguments');
});

test('V09 extra: fetchArticles uses V03 HTTP reader + RSS fallback, CVE RSS/Atom merges cleanly with V04 dedup, and configurable UTC boundary policy works', async (t) => {
  const gw = await createMockGateway(t, async ({ res, callIndex }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ run_id: `gw-v09-extra-${callIndex}`, provider: 'codex', text: JSON.stringify(fixturePlan) }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });

  const articleHtml = '<main><h1>Full Article Title</h1><p>'
    + 'Full HTTP article body retrieved through V03 pinned reader with redirect verification and content extraction. '.repeat(3)
    + '</p></main>';

  const tech24Rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Enriched Feed</title>
    <item>
      <title>HTTP Readable Story</title>
      <link>https://pub.example.test/go-article</link>
      <pubDate>Sun, 13 Dec 2026 11:00:00 GMT</pubDate>
      <description><![CDATA[<p>Short teaser.</p>]]></description>
    </item>
    <item>
      <title>Forbidden Article Falling Back to RSS</title>
      <link>https://pub.example.test/forbidden-story</link>
      <pubDate>Sat, 12 Dec 2026 12:00:00 GMT</pubDate>
      <description><![CDATA[<p>Comprehensive RSS summary that satisfies the minimum readable content threshold when the origin server responds with HTTP 403 Forbidden.</p>]]></description>
    </item>
  </channel>
</rss>`;

  const certRss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>CERT Advisory RSS</title>
    <item>
      <title>Security Advisory for CVE-2026-88888</title>
      <link>https://cert.example.test/advisories/2026-88888</link>
      <pubDate>Sun, 13 Dec 2026 10:00:00 CET</pubDate>
      <description><![CDATA[<p>Memory corruption in OpenRouter Engine 5.x allows service crash on malformed control frames. Apply the <a href="https://vendor.example.test/security/patch-5.2">vendor patch 5.2</a> immediately.</p>]]></description>
    </item>
  </channel>
</rss>`;

  const fixture = await createLocalFixtureServer(t, {
    'pub.example.test/rss.xml': { statusCode: 200, headers: { 'content-type': 'application/rss+xml' }, body: tech24Rss },
    'pub.example.test/go-article': { statusCode: 302, headers: { location: '/articles/final-story?id=7' } },
    'pub.example.test/articles/final-story?id=7': { statusCode: 200, headers: { 'content-type': 'text/html' }, body: articleHtml },
    'pub.example.test/forbidden-story': { statusCode: 403, headers: { 'content-type': 'text/html' }, body: 'Forbidden' },
    'cert.example.test/advisories.xml': { statusCode: 200, headers: { 'content-type': 'application/rss+xml' }, body: certRss },
  });

  const app = createApp(proj.config, {
    source: { lookupFn: publicLookup, request: fixture.request },
  });

  // 1. tech24 with fetchArticles: true -> HTTP redirect + 403 RSS fallback!
  const enriched = await app.collect({
    kind: 'collector',
    collector: 'tech24',
    referenceTimeUtc: '2026-12-13T12:00:00.000Z',
    windowHours: 24,
    fetchArticles: true,
    feeds: [{ id: 'pub', url: 'https://pub.example.test/rss.xml' }],
  });
  assert.equal(enriched.items.length, 2);
  const httpItem = enriched.items.find((i) => i.reader === 'http');
  const rssFallbackItem = enriched.items.find((i) => i.reader === 'rss');
  assert.ok(httpItem);
  assert.equal(httpItem.sourceKey, 'https://pub.example.test/articles/final-story?id=7');
  assert.equal(httpItem.provenance.finalUrl, 'https://pub.example.test/articles/final-story?id=7');
  assert.ok(rssFallbackItem);
  assert.equal(rssFallbackItem.provenance.fallbackReason, 'http_403');

  // 2. tech24 with exclusive lower bound (`includeStart: false`) drops exact 24h boundary item!
  const exclusive = await app.collect({
    kind: 'collector',
    collector: 'tech24',
    referenceTimeUtc: '2026-12-13T12:00:00.000Z',
    windowHours: 24,
    boundaryPolicy: { includeStart: false, includeEnd: true },
    feeds: [{ id: 'pub', url: 'https://pub.example.test/rss.xml' }],
  });
  assert.equal(exclusive.items.length, 1);
  assert.ok(exclusive.dropped.some((d) => d.reason === 'out_of_window' && d.canonicalUrl === 'https://pub.example.test/forbidden-story'));

  // 3. CVE RSS advisory with CET timezone + remediation link -> ready snapshot + V04 dedup!
  const cveRssRes = await app.collect({
    kind: 'collector',
    collector: 'cve',
    referenceTimeUtc: '2026-12-13T12:00:00.000Z',
    windowHours: 24,
    feeds: [{ id: 'cert-rss', publisher: 'CERT-EU', url: 'https://cert.example.test/advisories.xml' }],
  });
  assert.equal(cveRssRes.items.length, 1);
  const [cveItem] = cveRssRes.items;
  assert.equal(cveItem.state, 'ready');
  assert.equal(cveItem.sourceKey, 'CVE-2026-88888');
  assert.equal(cveItem.provenance.publishedAt, '2026-12-13T09:00:00.000Z');
  assert.ok(cveItem.provenance.remediationUrls.includes('https://vendor.example.test/security/patch-5.2'));
  assert.equal(gw.getCalls(), 0);

  // Ready CVE snapshot dispatches once and V04 deduplicates a second attempt!
  const cveGen1 = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-v09-cve-gen-1',
    '--workflow-scope', 'wf-cve',
    '--snapshot-id', cveItem.snapshotId,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const cveGen1Env = assertValidV1Envelope(cveGen1.stdout, cveGen1.code);
  assert.equal(cveGen1Env.data.state, 'completed');
  assert.equal(cveGen1Env.data.sourceKey, 'CVE-2026-88888');
  assert.equal(gw.getCalls(), 1);

  const cveGen2 = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-v09-cve-gen-2',
    '--workflow-scope', 'wf-cve',
    '--snapshot-id', cveItem.snapshotId,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const cveGen2Env = assertValidV1Envelope(cveGen2.stdout, cveGen2.code);
  assert.equal(cveGen2Env.data.state, 'skipped');
  assert.equal(cveGen2Env.data.holdingRunId, cveGen1Env.data.runId);
  assert.equal(gw.getCalls(), 1);
});

test('V09 extra: untagged NVD remediation URLs mark fresh CVEs ready while keeping PoC/submit-only CVEs in needs_review, and tech24 if_needed enriches short RSS teasers', async (t) => {
  const gw = await createMockGateway(t, async ({ res }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ run_id: 'must-not-be-called', provider: 'codex', text: JSON.stringify(fixturePlan) }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });

  const freshNvdJson = JSON.stringify({
    vulnerabilities: [
      {
        cve: {
          id: 'CVE-2026-160199',
          vulnStatus: 'Received',
          published: '2026-12-13T08:00:00.000',
          descriptions: [{ lang: 'en', value: 'Boundary check bug in Terminal Parser before 3.7.11 allows unexpected escape sequence handling.' }],
          references: [
            { url: 'https://github.com/vendor/terminal/commit/254b69486c8a84869b6ce165700996e5709519f3' },
            { url: 'https://terminal.example.test/downloads/stable/v3_7_11.changelog' },
          ],
        },
      },
      {
        cve: {
          id: 'CVE-2026-162035',
          vulnStatus: 'Deferred',
          published: '2026-12-13T09:00:00.000',
          descriptions: [{ lang: 'en', value: 'Unverified report in Example Widget without any vendor patch or advisory URL yet.' }],
          references: [
            { url: 'https://vuldb.com/submit/1134497' },
            { url: 'https://gist.github.com/researcher/623c2ca6aa49132f6fbc02c2566c5665' },
            { url: 'https://exploit-db.com/exploits/99999' },
          ],
        },
      },
    ],
  });

  const longRssBody = 'Ars Technica full RSS summary that already exceeds six hundred characters of detailed context so the collector does not issue an unnecessary extra HTTP fetch. '.repeat(5);
  const bbcArticleHtml = '<main><article><h1>Woolworths cyber-attack cost</h1><p>'
    + 'Australian retail giant Woolworths revealed A$1bn ($647m) in losses after a cyber-attack forced it to shut down online operations across Woolworths and Big W during peak holiday trading. '.repeat(4)
    + '</p></article></main>';
  const mixedTechRss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Mixed Tech Feed</title>
    <item>
      <title>Short Teaser Story</title>
      <link>https://bbc.example.test/news/articles/cm933gg8dwl2o</link>
      <pubDate>Sun, 13 Dec 2026 11:00:00 GMT</pubDate>
      <description><![CDATA[<p>The retailer shut down its website earlier this month after hackers gained access to its systems.</p>]]></description>
    </item>
    <item>
      <title>Long RSS Story</title>
      <link>https://ars.example.test/news/long-story</link>
      <pubDate>Sun, 13 Dec 2026 10:00:00 GMT</pubDate>
      <description><![CDATA[<p>${longRssBody}</p>]]></description>
    </item>
  </channel>
</rss>`;

  let longArticleFetches = 0;
  const fixture = await createLocalFixtureServer(t, {
    'nvd.example.test/fresh.json': { statusCode: 200, headers: { 'content-type': 'application/json' }, body: freshNvdJson },
    'mixed.example.test/rss.xml': { statusCode: 200, headers: { 'content-type': 'application/rss+xml' }, body: mixedTechRss },
    'bbc.example.test/news/articles/cm933gg8dwl2o': { statusCode: 200, headers: { 'content-type': 'text/html' }, body: bbcArticleHtml },
    'ars.example.test/news/long-story': () => {
      longArticleFetches++;
      return { statusCode: 200, headers: { 'content-type': 'text/html' }, body: '<main><p>Should not be fetched.</p></main>' };
    },
  });

  const app = createApp(proj.config, {
    source: { lookupFn: publicLookup, request: fixture.request },
  });

  // 1. Fresh untagged NVD CVE with commit/changelog URLs is ready; submit/gist/exploit-only CVE stays needs_review.
  const cveRes = await app.collect({
    kind: 'collector',
    collector: 'cve',
    referenceTimeUtc: '2026-12-13T12:00:00.000Z',
    windowHours: 24,
    feeds: [{ id: 'nvd-fresh', publisher: 'NVD', url: 'https://nvd.example.test/fresh.json' }],
  });
  const fixedCve = cveRes.items.find((i) => i.sourceKey === 'CVE-2026-160199');
  const unverifiedCve = cveRes.items.find((i) => i.sourceKey === 'CVE-2026-162035');
  assert.equal(fixedCve.state, 'ready');
  assert.ok(fixedCve.provenance.remediationUrls.includes('https://github.com/vendor/terminal/commit/254b69486c8a84869b6ce165700996e5709519f3'));
  assert.ok(fixedCve.provenance.remediationUrls.includes('https://terminal.example.test/downloads/stable/v3_7_11.changelog'));
  assert.equal(unverifiedCve.state, 'needs_review');
  assert.equal(unverifiedCve.provenance.reasonCode, 'missing_remediation_url');
  assert.equal(unverifiedCve.provenance.sanitizedExploitContent, true);
  assert.deepEqual(unverifiedCve.provenance.remediationUrls, []);

  // 2. tech24 with fetchArticles: 'if_needed' fetches full HTTP article for ~97-char BBC teaser, skips fetch for >= 600-char RSS item.
  const techRes = await app.collect({
    kind: 'collector',
    collector: 'tech24',
    referenceTimeUtc: '2026-12-13T12:00:00.000Z',
    windowHours: 24,
    feeds: [{ id: 'mixed', url: 'https://mixed.example.test/rss.xml', fetchArticles: 'if_needed' }],
  });
  const bbcItem = techRes.items.find((i) => i.sourceKey.includes('cm933gg8dwl2o'));
  const arsItem = techRes.items.find((i) => i.sourceKey.includes('long-story'));
  assert.equal(bbcItem.state, 'ready');
  assert.equal(bbcItem.reader, 'http');
  assert.ok(bbcItem.textBytes > 600, `expected enriched article > 600 bytes, got ${bbcItem.textBytes}`);
  assert.equal(arsItem.state, 'ready');
  assert.equal(arsItem.reader, 'rss');
  assert.equal(longArticleFetches, 0, 'long RSS snippet should not trigger redundant HTTP article fetch');
  assert.equal(gw.getCalls(), 0);
});

const KEPT_SENTENCES = [
  'PocketBase before 0.22.1 allows account takeover through OAuth2 email linking.',
  'POCO C++ Libraries before 1.13 mishandle UTF-8.',
  'Exploitation requires local access.\nUpgrade to 2.1.',
  'Exploitation: remote, no privileges.',
  'Exploit code maturity: proof of concept.',
  'Exploits in the wild were observed.',
  'Exploitable by remote attackers via a crafted request.',
  'An attacker can send a crafted Host header to /admin to bypass login.',
  'A crafted Host header allows attackers to bypass login.',
  'Use of a crafted payload leads to memory corruption.',
  'Request smuggling in Foo 1.2 allows attackers to bypass access rules.',
  'Open redirect in Foo 1.2 allows attackers to steal tokens via a crafted URL.',
  'Upload functionality in Foo 1.2 allows attackers to gain access via a crafted file.',
  'Type confusion in V8 allows attackers to trigger a crash.',
  'Execute permissions are not checked, which allows attackers to escalate privileges.',
  'Set trust_proxy to false to block crafted Host headers.',
  'Run the vendor script to disable the payload parser.',
  'Block crafted Host headers at the proxy.',
  'Restrict access to /admin and upgrade to 4.2.1.',
];
const CRAFTED_HEADER = 'Send a crafted Host header to /admin to bypass login.';
const REMOVED_TEXT = [
  [CRAFTED_HEADER, ''],
  [`Foo 1.2 mishandles headers. ${CRAFTED_HEADER} Fixed in 1.3.`, 'Foo 1.2 mishandles headers. Fixed in 1.3.'],
  ['Send a crafted header (e.g. X-Bypass) to /admin to bypass login. Fixed in 1.3.', 'Fixed in 1.3.'],
  ['To exploit this issue, open /admin and change the role parameter.', ''],
  ['Then, upload a web shell to /uploads.', ''],
  ['Inject SQL into the id parameter to dump the database.', ''],
  ['Set the role parameter to admin to escalate privileges.', ''],
  ['Foo 1.2 has SQL injection. GET /a?id=1 HTTP/1.1 triggers it. Upgrade to 1.3.', 'Foo 1.2 has SQL injection.'],
  ['Steps to reproduce:\n\n1. Open /admin\n2. Send the header\n\nUpgrade to 2.0.', 'Upgrade to 2.0.'],
  ['1. Open /admin\n2. Send a crafted header to bypass login\n\nUpgrade to 2.0.', 'Upgrade to 2.0.'],
  ['## PoC for CVE-2026-1\nopen the page\n\nUpgrade to 2.0.', 'Upgrade to 2.0.'],
  ['PoC: open /admin twice', ''],
  ['Proof of Concept - open /admin twice', ''],
];

test('V28-B: the CVE text filter keeps descriptions and removes attack instructions', () => {
  for (const [index, input] of KEPT_SENTENCES.entries()) {
    assert.deepEqual(sanitizeDefensiveText(input), { text: input, stripped: false }, `K${index + 1}`);
  }
  for (const [index, [input, text]] of REMOVED_TEXT.entries()) {
    assert.deepEqual(sanitizeDefensiveText(input), { text, stripped: true }, `R${index + 1}`);
  }
});

test('V28-B: the CVE text filter handles wrapped sentences, list items and bold headings', () => {
  const removed = [
    ['Foo 1.2 mishandles headers.\nSend a request with the Host header\nto /admin to bypass login.\nFixed in 1.3.', 'Foo 1.2 mishandles headers.\nFixed in 1.3.'],
    ['Send a crafted\nHost header to /admin to bypass login.', ''],
    ['Send a crafted header to\n/admin?role=1 and log in as admin.', ''],
    ['Send a request to\n/admin with a crafted header to bypass login.', ''],
    ['Send a header (e.g.\nX-Bypass) with a crafted value.\nFixed in 1.3.', 'Fixed in 1.3.'],
    ['Login bypass in Foo 1.2\nSend a crafted header to /admin.', 'Login bypass in Foo 1.2'],
    ['Foo 1.2 is affected\ncurl -X POST https://target.example\nUpgrade to 1.3.', 'Foo 1.2 is affected\nUpgrade to 1.3.'],
    ['To trigger the bug in 1.2, 1.3 and 1.4, send a long string to port 80.', ''],
    ['- Foo 1.2 is affected. Submit a malformed form.\n- Upgrade to 1.3.', '- Foo 1.2 is affected.\n- Upgrade to 1.3.'],
    ['- curl -X POST https://target.example\n- Upgrade to 1.3.', '- Upgrade to 1.3.'],
    ['1. Open /admin\n   Then click Save\n2. Send a crafted header\n\nUpgrade to 2.0.', 'Upgrade to 2.0.'],
    ['**PoC:** open /admin\n\nUpgrade to 2.0.', 'Upgrade to 2.0.'],
    ['## Exploitation\nopen /admin\n\nUpgrade to 2.0.', 'Upgrade to 2.0.'],
    ['Foo is affected.\n\n```sh\nrun-me\n```\n\nUpgrade to 2.0.', 'Foo is affected.\n\nUpgrade to 2.0.'],
  ];
  for (const [input, expected] of removed) {
    const { text, stripped } = sanitizeDefensiveText(input);
    assert.equal(text.replace(/\n\s*\n/gu, '\n\n'), expected);
    assert.equal(stripped, true);
  }
  for (const input of [
    'An attacker can\nsend a crafted Host header to /admin to bypass login.',
    'Foo 1.2 mishandles headers. A remote attacker could\nsubmit a malformed form and gain access.\nUpgrade to 1.3.',
    'Run the vendor script with the payload list\nto disable the parser.',
    '1. Upgrade to 2.0.\n2. Use a proxy to block crafted requests.',
    'To exploit this issue, an attacker must log in, open a page and send a crafted request.',
  ]) assert.deepEqual(sanitizeDefensiveText(input), { text: input, stripped: false });
});

test('V28-B: Craft CMS and Navigate CMS are product names, not attack verbs', () => {
  for (const input of [
    'Craft CMS 4.4 allows attackers to gain access via a crafted file.',
    'Navigate CMS 2.9 allows attackers to bypass login via a crafted cookie.',
    'craft cms before 4.4 mishandles a malicious template.',
  ]) assert.deepEqual(sanitizeDefensiveText(input), { text: input, stripped: false });
  for (const input of [
    'Craft a request with a malicious header to bypass login.',
    'Navigate to /admin with a crafted cookie.',
    'Craft CMSX payloads to bypass login.',
  ]) assert.deepEqual(sanitizeDefensiveText(input), { text: '', stripped: true });
});

const NEWER_CVE = 'CVE-2026-10001';
const OLDER_CVE = 'CVE-2026-10002';
const ONLY_NEW_FLAGS = ['--only-new', '--template', 'slide-mixed-a', '--workflow-scope', 'studio-source-only', '--dedup-policy', 'source_only'];

/** Two ready CVEs in a local feed file; `reserved` CVEs already have a video in the history. */
async function cveHistoryProject(t, reserved) {
  const gw = await createMockGateway(t, async ({ res }) => res.end('{}'));
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  const advisory = (cveId, publishedAt) => ({
    cveId, title: `${cveId}: Example flaw`, publishedAt,
    summary: 'Example Gateway before 2.0 mishandles session tokens.',
    advisoryUrl: `https://nvd.nist.gov/vuln/detail/${cveId}`, remediationUrl: `https://vendor.example.test/patches/${cveId}`,
  });
  await writeFile(join(proj.root, 'inputs', 'cve.json'), JSON.stringify({
    advisories: [advisory(OLDER_CVE, '2026-12-31T00:00:00Z'), advisory(NEWER_CVE, '2026-12-31T01:00:00Z')],
  }));
  const history = createHistoryStore(proj.config);
  for (const [index, sourceKey] of reserved.entries()) {
    history.reserve({
      runId: `11111111-1111-4111-8111-11111111111${index}`, sourceKey, templateId: 'editorial-vertical', language: 'vi',
      workflowScope: 'studio-source-only', dedupPolicy: 'source_only',
    });
  }
  const collect = async (flags, feeds = [{ id: 'advisories', file: 'inputs/cve.json' }]) => {
    const result = await runCli([
      'collect', '--config', proj.configPath, '--json', '--collector', 'cve', '--now', '2026-12-31T12:00:00Z',
      '--feeds', JSON.stringify(feeds), ...flags,
    ], { cwd: proj.root, env: proj.env });
    return { code: result.code, ...assertValidV1Envelope(result.stdout, result.code) };
  };
  return { ...proj, gw, collect };
}

const usedCve = (cveId, publishedAt) => ({
  reason: 'already_used', cveId, title: `${cveId}: Example flaw`, url: `https://nvd.nist.gov/vuln/detail/${cveId}`, publishedAt,
});

test('V28-A: cve --only-new skips a used CVE and gives its place to the next one', async (t) => {
  const { gw, collect, snapshotsDir } = await cveHistoryProject(t, [NEWER_CVE]);
  const { ok, data } = await collect([...ONLY_NEW_FLAGS, '--limit', '1']);
  assert.equal(ok, true);
  assert.deepEqual(data.items.map(({ sourceKey, state }) => ({ sourceKey, state })), [{ sourceKey: OLDER_CVE, state: 'ready' }]);
  assert.deepEqual(data.dropped, [usedCve(NEWER_CVE, '2026-12-31T01:00:00.000Z')]);
  assert.equal(data.sourceOutcomes[0].droppedCount, 1);
  assert.equal((await readdir(snapshotsDir)).filter((name) => name.startsWith('snap-')).length, 1);

  const feeds = ['first', 'second'].map((id) => ({ id, file: 'inputs/cve.json' }));
  const shared = await collect([...ONLY_NEW_FLAGS, '--limit', '1'], feeds);
  assert.deepEqual(shared.data.sourceOutcomes.map(({ droppedCount }) => droppedCount), [1, 1]);
  assert.equal(shared.data.dropped.filter(({ reason }) => reason === 'already_used').length, 1);
  assert.equal(gw.getCalls(), 0);
});

test('V28-D: cve --only-new succeeds with no items when every CVE is used', async (t) => {
  const { collect } = await cveHistoryProject(t, [NEWER_CVE, OLDER_CVE]);
  const { ok, code, data } = await collect([...ONLY_NEW_FLAGS, '--limit', '1']);
  assert.equal(ok, true);
  assert.equal(code, 0);
  assert.deepEqual(data.items, []);
  assert.deepEqual(data.dropped, [usedCve(NEWER_CVE, '2026-12-31T01:00:00.000Z'), usedCve(OLDER_CVE, '2026-12-31T00:00:00.000Z')]);
});

test('V28-E: cve --only-new without --template is rejected before any feed is fetched', async (t) => {
  const { collect, config } = await cveHistoryProject(t, []);
  const { ok, code, error } = await collect(['--only-new']);
  assert.equal(ok, false);
  assert.equal(code, 2);
  assert.equal(error.code, 'invalid_arguments');
  assert.equal(error.message, '--only-new requires --template for the tech24, weekly and cve collectors');

  const fixture = await createLocalFixtureServer(t, {});
  const app = createApp(config, { source: { lookupFn: publicLookup, request: fixture.request } });
  await assert.rejects(app.collect({
    kind: 'collector', collector: 'cve', onlyNew: true, feeds: [{ id: 'remote', url: 'https://nvd.example.test/cves.json' }],
  }), (failure) => failure.code === 'invalid_arguments' && /--template/.test(failure.message));
  assert.equal(fixture.hits.length, 0);
});

test('V28-F: cve without --only-new does not read the history', async (t) => {
  const { collect } = await cveHistoryProject(t, [NEWER_CVE]);
  const { data } = await collect([]);
  assert.deepEqual(data.items.map(({ sourceKey, state }) => [sourceKey, state]), [[NEWER_CVE, 'ready'], [OLDER_CVE, 'ready']]);
  assert.equal(data.dropped.some(({ reason }) => reason === 'already_used'), false);
});

test('V28-G: a PocketBase description survives, and an instruction-only description needs review', async (t) => {
  const { root, config } = await createTempProject(t);
  const record = (id, value) => ({ cve: {
    id, published: '2026-12-31T01:00:00.000', descriptions: [{ lang: 'en', value }],
    references: [{ url: `https://vendor.example.test/patches/${id}`, tags: ['Patch'] }],
  } });
  await writeFile(join(root, 'inputs', 'nvd.json'), JSON.stringify({
    vulnerabilities: [record('CVE-2026-20001', KEPT_SENTENCES[0]), record('CVE-2026-20002', CRAFTED_HEADER)],
  }));
  const app = createApp(config);
  const { items } = await app.collect({
    kind: 'collector', collector: 'cve', referenceTimeUtc: '2026-12-31T12:00:00.000Z', feeds: [{ id: 'nvd', file: 'inputs/nvd.json' }],
  });
  const byKey = (key) => items.find(({ sourceKey }) => sourceKey === key);
  const described = byKey('CVE-2026-20001');
  assert.equal(described.state, 'ready');
  assert.ok((await app.getSnapshot(described.snapshotId)).text.includes(KEPT_SENTENCES[0]));
  const filtered = byKey('CVE-2026-20002');
  assert.equal(filtered.state, 'needs_review');
  assert.ok(filtered.provenance.missingFields.includes('impactSummary'));
  assert.doesNotMatch(JSON.stringify(await app.getSnapshot(filtered.snapshotId)), /crafted Host header/i);
});
