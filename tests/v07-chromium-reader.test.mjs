import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { untilAborted } from '../src/adapters/http.mjs';
import { runIsolatedChromium } from '../src/services/chromium-reader.mjs';
import { acquireMediaHostLock } from '../src/services/host-lock.mjs';
import { createSourceService } from '../src/services/source.mjs';

const url = 'https://example.test/article';
const text = 'Bài viết thử có đủ nội dung để xác nhận Reader và cách ghi hash nguồn. '.repeat(4).trim();
const html = `<article><h1>Reader fixture</h1><p>${text}</p></article>`;
const scriptPage = '<html><title>Reader fixture</title><main></main><script src="/article.js"></script></html>';
const rssItem = { title: 'RSS', snippet: text };

function page(body, headers = { 'content-type': 'text/html; charset=utf-8' }, statusCode = 200) {
  return Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers });
}

async function fixture(t, overrides = {}, browserOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'v07-reader-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const config = {
    paths: { runsDir: join(root, 'runs') },
    source: { chromium: { enabled: true, ...browserOptions } },
    env: {
      CONTENT_STUDIO_LOCK_FILE: join(root, 'host.lock'),
      CONTENT_STUDIO_LOCK_STATE_DIR: join(root, 'lock-state'),
      TEST_GATEWAY_TOKEN: 'fixture-secret',
    },
  };
  const addresses = [];
  const requests = [];
  const request = async (target, address, signal) => {
    signal.throwIfAborted();
    requests.push([target.href, address.address]);
    if (overrides.request) return overrides.request(target, address, signal);
    return target.pathname === '/article' ? page(scriptPage) : page(html);
  };
  const service = createSourceService(config, {
    lookupFn: async (hostname) => {
      addresses.push(hostname);
      if (hostname === 'private.test') return [{ address: '10.10.10.10', family: 4 }];
      return [{ address: '93.184.215.14', family: 4 }];
    },
    ...overrides,
    request,
  });
  return {
    config, requests, addresses, service,
    async collect(signal, options = {}) {
      return (await service.collect({ kind: 'url', value: url, ...options }, { signal })).items[0];
    },
  };
}

test('V07-A01 keeps the V03 route with Chromium disabled and for HTTP-readable HTML', async (t) => {
  const runBrowser = () => assert.fail('Chromium must not start');
  const disabled = await fixture(t, { runBrowser }, { enabled: false });
  assert.equal((await disabled.collect(undefined, { rssItem })).reader, 'rss');
  const ready = await fixture(t, { runBrowser, request: () => page(html) });
  assert.equal((await ready.collect()).reader, 'http');
  const auth = await fixture(t, { runBrowser, request: () => page('', {}, 403) });
  assert.equal((await auth.collect(undefined, { rssItem })).reader, 'rss');
});

test('V07-A02 reads public script pages under the host lock and records Chromium provenance', async (t) => {
  let runs = 0;
  const f = await fixture(t, {
    async runBrowser(target, options) {
      runs++;
      await assert.rejects(acquireMediaHostLock({ env: f.config.env }), { code: 'lock_busy' });
      assert.equal('env' in options, false);
      const first = await options.loadResource({ url: target, method: 'GET' }, 'Document');
      assert.equal(first.body.toString(), scriptPage);
      await options.loadResource({ url: new URL('/article.js', target).href, method: 'GET' }, 'Script');
      return { finalUrl: target, body: html };
    },
  });
  const first = await f.collect();
  const second = await f.collect();
  assert.equal(runs, 2);
  assert.equal(first.sourceKey, url);
  assert.equal(first.reader, 'chromium');
  assert.equal(first.sourceHash, second.sourceHash);
  assert.deepEqual(first.provenance.attempts, [
    { reader: 'http', ok: false, reason: 'empty_html' }, { reader: 'chromium', ok: true },
  ]);
  assert.equal((await f.service.getSnapshot(first.snapshotId)).text, `Reader fixture\n\n${text}`);
  assert.equal(f.requests.length, 4);
});

test('V07-A03 enforces policy for child requests and revalidates redirects before any private connection', async (t) => {
  for (const mode of ['child', 'redirect', 'worker']) {
    const f = await fixture(t, {
      request(target) {
        if (target.pathname === '/article') return page(scriptPage);
        return page('', { location: 'https://private.test/article.js' }, 302);
      },
      async runBrowser(target, { loadResource }) {
        await loadResource({ url: target, method: 'GET' }, 'Document');
        await loadResource({
          url: mode === 'redirect' ? 'https://example.test/redirect.js' : 'https://private.test/article.js',
          method: 'GET',
        }, mode === 'worker' ? 'Other' : 'Script');
        assert.fail('disallowed resource resolved');
      },
    });
    const result = await f.collect(undefined, { rssItem });
    assert.equal(result.reader, 'rss');
    assert.equal(result.provenance.fallbackReason, 'chromium_egress_blocked');
    assert.ok(f.addresses.includes('private.test'));
    assert.ok(f.requests.every(([target, ip]) => !target.includes('private.test') && ip === '93.184.215.14'));
  }
});

test('V07-A04 does not open Chromium during lock contention and cancels without committing a snapshot', async (t) => {
  const f = await fixture(t, { runBrowser: () => assert.fail('host lock is held') }, { lockWaitMs: 35 });
  const held = await acquireMediaHostLock({ env: f.config.env, ownerKind: 'render' });
  try {
    const result = await f.collect();
    assert.equal(result.provenance.reasonCode, 'chromium_lock_busy');
  } finally {
    await held.release();
  }

  const controller = new AbortController();
  let cleaned = false;
  const running = await fixture(t, {
    async runBrowser(_target, { signal }) {
      const cancelled = untilAborted(new Promise(() => {}), signal);
      controller.abort(new Error('fixture cancellation'));
      try {
        await cancelled;
      } finally {
        await delay(10);
        cleaned = true;
      }
    },
  });
  await assert.rejects(running.collect(controller.signal, { rssItem }), /fixture cancellation/);
  assert.equal(cleaned, true);
  await assert.rejects(readdir(running.service.snapshotsDir), { code: 'ENOENT' });
  const next = await acquireMediaHostLock({ env: running.config.env });
  await next.release();
});

test('V07 shares the byte budget across HTTP, Chromium resources and network RSS fallback', async (t) => {
  const initial = scriptPage.replace('<title>', '<link rel="alternate" type="application/rss+xml" href="/rss"><title>');
  const f = await fixture(t, {
    request(target) { return page(target.pathname === '/article' ? initial : 'x'.repeat(15_000)); },
    async runBrowser(target, { loadResource }) {
      await loadResource({ url: target, method: 'GET' }, 'Document');
      for (const path of ['/one', '/two']) {
        await loadResource({ url: new URL(path, target).href, method: 'GET' }, 'Script');
      }
      assert.fail('Chromium exceeded the total response limit');
    },
  }, { maxBytes: 16_384 });
  const result = await f.collect();
  assert.equal(result.provenance.reasonCode, 'chromium_byte_limit');
  assert.equal(result.state, 'needs_review');
  assert.equal(f.requests.some(([requestUrl]) => requestUrl.endsWith('/rss')), false);
});

test('V07 falls back when an isolated Chromium runtime is unavailable', async (t) => {
  const f = await fixture(t, {}, { browserBin: '/no-sandbox/chromium' });
  const result = await f.collect(undefined, { rssItem });
  assert.equal(result.reader, 'rss');
  assert.equal(result.provenance.fallbackReason, 'chromium_isolation_unavailable');
});

test('V07 checks the request cap before DNS and preserves the V03 per-response limit', async (t) => {
  const capped = await fixture(t, {
    async runBrowser(target, { loadResource }) {
      await loadResource({ url: target, method: 'GET' }, 'Document');
      await assert.rejects(loadResource({ url: 'https://counted.test/', method: 'POST' }, 'Fetch'), {
        code: 'chromium_resource_unsupported',
      });
      await loadResource({ url: 'https://over-limit.test/', method: 'GET' }, 'Script');
    },
  }, { maxSubresources: 1 });
  assert.equal((await capped.collect()).provenance.reasonCode, 'chromium_request_limit');
  assert.ok(capped.addresses.every((hostname) => hostname === 'example.test'));

  const large = await fixture(t, {
    request: () => page('x'.repeat(2_000_001)),
    runBrowser: () => assert.fail('HTTP body exceeded V03 limit'),
  }, { maxBytes: 4_000_000 });
  assert.equal((await large.collect()).provenance.reasonCode, 'byte_limit');
});

test('V07 Linux Chromium runs JavaScript inside the real sandbox and intercepts public scripts', {
  skip: !process.env.V07_LINUX_BROWSER_BIN,
}, async (t) => {
  const f = await fixture(t, {
    async runBrowser(target, options) {
      try {
        return await runIsolatedChromium(target, options);
      } catch (error) {
        t.diagnostic(error.stack);
        throw error;
      }
    },
    request(target) {
      if (target.pathname === '/article') return page(scriptPage);
      if (target.pathname === '/favicon.ico') return page('', {}, 404);
      assert.equal(target.pathname, '/article.js');
      return page(`document.querySelector('main').innerHTML = ${JSON.stringify(html)};`, { 'content-type': 'text/javascript; charset=utf-8' });
    },
  }, { browserBin: process.env.V07_LINUX_BROWSER_BIN, timeoutMs: 9000 });
  const result = await f.collect();
  assert.equal(result.reader, 'chromium', JSON.stringify(result.provenance.attempts));
  assert.equal((await f.service.getSnapshot(result.snapshotId)).text, `Reader fixture\n\n${text}`);
  assert.equal(f.requests.filter(([target]) => target.endsWith('/article.js')).length, 1);
});
