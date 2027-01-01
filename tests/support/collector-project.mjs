import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { stringify } from 'yaml';
import { createApp, loadConfig } from '../../src/app/index.mjs';

/** A clock for the source service: a sleep moves the time at once and lets the deadlines on its way expire. */
export function fakeClock({ date = Date.parse('2026-12-31T03:00:00Z') } = {}) {
  let now = 0;
  const deadlines = [];
  const sleeps = [];
  return {
    sleeps,
    now: () => now,
    wall: () => date + now,
    deadline(signal, milliseconds) {
      const controller = new AbortController();
      deadlines.push({ at: now + milliseconds, controller });
      return signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    },
    async sleep(milliseconds, signal) {
      signal?.throwIfAborted();
      sleeps.push(milliseconds);
      const end = now + milliseconds;
      for (const entry of deadlines.toSorted((a, b) => a.at - b.at)) {
        if (entry.at > end || entry.controller.signal.aborted) continue;
        now = Math.max(now, entry.at);
        entry.controller.abort(new DOMException('The operation timed out', 'TimeoutError'));
        signal?.throwIfAborted();
      }
      now = end;
      // Let other waiters run, as a real timer does.
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

/** The network of a source service: see `collectorProject`. */
export const fakeWeb = ({ respond, clock = fakeClock(), lookup, hits = [] }) => ({
  clock,
  lookupFn: async (host) => {
    await lookup?.(host);
    return [{ address: '93.184.215.14', family: 4 }];
  },
  request: async (url, _address, signal) => {
    assert.ok(respond, `unexpected request to ${url.href}`);
    hits.push(url);
    const { status = 200, type = 'application/json', body = '' } = await respond(url, signal);
    return Object.assign(Readable.from([Buffer.from(body)]), { statusCode: status, headers: { 'content-type': type } });
  },
});

/**
 * A project in a temporary folder whose source service reads from `respond(url, signal)` instead of the
 * network. `respond` returns { status, type, body } or throws. `hits` lists the requested URLs. `fetch` stands in
 * for the Gateway, and `settings` is more configuration.
 */
export async function collectorProject(t, { respond, clock = fakeClock(), lookup, source, fetch, settings, env: extraEnv } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-collector-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'inputs'));
  const configPath = join(root, 'contentkit.yaml');
  await writeFile(configPath, stringify({
    schemaVersion: 1,
    ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: 'http://127.0.0.1:1', workspaceId: 'test', provider: 'codex', tokenEnv: 'TEST_TOKEN', stream: false,
    } } },
    ...(source && { source }),
    ...settings,
  }));
  const env = { TEST_TOKEN: 'secret-token', ...extraEnv };
  const config = await loadConfig(configPath, { cwd: root, env });
  const hits = [];
  const app = createApp(config, { fetch, source: fakeWeb({ respond, clock, lookup, hits }) });
  return { root, configPath, config, env, app, hits, clock };
}

export const jsonFeed = (articles) => ({ body: JSON.stringify({ items: articles }) });
