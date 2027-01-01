import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { createApp, detachSecretEnv, loadConfig } from '../src/app/index.mjs';
import { secretEnvNames } from '../src/config/index.mjs';
import { tryAcquireArtifactPin } from '../src/services/artifact-pin.mjs';
import { isOsFlockHeld, tryAcquireOsFlock } from '../src/services/host-lock.mjs';
import { auditFramePages, createFrameAuditSession } from '../src/services/media/frame-ai.mjs';
import { mediaEnv } from '../src/services/media/settings.mjs';
import { auditTourTiles } from '../src/services/media/tour-audit.mjs';

const run = promisify(execFile);
const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const plan = await readFile(new URL('../fixtures/m0/slide/plan.json', import.meta.url), 'utf8');
const posixOnly = process.platform === 'win32' && 'the recording scripts need a POSIX shell';

const SECRETS = {
  CONTENTKIT_YOUTUBE_API_KEY: 'invented-youtube-key',
  CONTENTKIT_DATAFORSEO_LOGIN: 'invented-dataforseo-login',
  CONTENTKIT_DATAFORSEO_PASSWORD: 'invented-dataforseo-password',
  CONTENT_STUDIO_LOCK_TOKEN: 'invented-lock-token',
  V40_AI_TOKEN: 'invented-ai-token',
  V40_SPARE_AI_TOKEN: 'invented-spare-token',
  V40_FIRECRAWL_TOKEN: 'invented-firecrawl-token',
};
const NAMES = Object.keys(SECRETS).sort();
const profile = (tokenEnv, baseUrl) => ({
  transport: 'ai-cli-wrapper', baseUrl, workspaceId: 'v40-test', provider: 'codex', tokenEnv, stream: false,
});

/** A project whose config names four tokens; `spare` is declared but never selected. */
async function project(t, { baseUrl = 'http://127.0.0.1:1', firecrawl = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v40-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'contentkit.yaml'), stringify({
    schemaVersion: 1,
    ai: {
      active: 'main', order: ['main'],
      profiles: { main: profile('V40_AI_TOKEN', baseUrl), spare: profile('V40_SPARE_AI_TOKEN', baseUrl) },
    },
    source: { firecrawl: { tokenEnv: 'V40_FIRECRAWL_TOKEN', ...firecrawl } },
  }));
  return root;
}

/** Put values in this process for one test. */
function setEnv(t, values) {
  const before = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  Object.assign(process.env, values);
  t.after(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

/** An executable that writes the names of its variables to `<log>`, then runs `next`. */
async function recorder(root, name, next = 'exit 1') {
  const script = join(root, name);
  const log = join(root, `${name}.log`);
  await writeFile(script, `#!/bin/sh\nenv | cut -d= -f1 >> '${log}'\n${next}\n`);
  await chmod(script, 0o755);
  return { script, names: async () => (await readFile(log, 'utf8')).trim().split('\n') };
}

function assertNoSecret(names) {
  assert.ok(names.includes('PATH'), 'the child still has PATH');
  assert.deepEqual(names.filter((name) => NAMES.includes(name)), []);
}

test('V40-O children and mediaEnv get no secret while config.env keeps all of them', async (t) => {
  const root = await project(t);
  setEnv(t, SECRETS);
  const config = await loadConfig('contentkit.yaml', { cwd: root });
  assert.notEqual(config.env, process.env);
  assert.deepEqual(NAMES.filter((name) => process.env[name] === SECRETS[name]), NAMES, 'loading changes nothing');
  detachSecretEnv(config);
  const { stdout } = await run(process.execPath, ['-p', 'JSON.stringify(Object.keys(process.env))']);
  assertNoSecret(JSON.parse(stdout));
  assertNoSecret(Object.keys(mediaEnv(config)));
  assert.deepEqual(NAMES.map((name) => config.env[name]), NAMES.map((name) => SECRETS[name]));
  // A run of an older config can name a token that the current one does not declare.
  config.env.V40_OLD_TOKEN = 'invented-old-token';
  assert.equal('V40_OLD_TOKEN' in mediaEnv(config, { tokenEnv: 'V40_OLD_TOKEN' }), false);
});

test('V40-P the CLI loads its config in one place and no token is read from process.env', async () => {
  const src = new URL('../src/', import.meta.url);
  const files = (await readdir(src, { recursive: true })).filter((name) => name.endsWith('.mjs'));
  const code = new Map(await Promise.all(files.map(async (name) => [name.replaceAll('\\', '/'), await readFile(new URL(name, src), 'utf8')])));
  const cli = code.get('app/cli.mjs');
  const helper = cli.match(/async function loadCliConfig\([\s\S]*?\n}\n/)[0];
  assert.equal(helper.match(/\bloadConfig\(/g).length, 1);
  assert.ok(helper.indexOf('loadConfig(') < helper.indexOf('detachSecretEnv('));
  assert.equal(cli.replace(helper, '').match(/\bloadConfig\(/g), null);
  let calls = 0;
  for (const [name, text] of code) {
    for (const [call] of text.matchAll(/\b(?:tokenFor|validateAnyToken)\([^\n]*/g)) {
      calls++;
      assert.equal(call.includes('process.env'), false, `${name}: ${call}`);
    }
  }
  assert.ok(calls > 10, 'the calls are parsed');
});

test('V40-S Chromium of the layout checks gets no secret', { skip: posixOnly }, async (t) => {
  const root = await project(t);
  setEnv(t, SECRETS);
  detachSecretEnv(await loadConfig('contentkit.yaml', { cwd: root }));
  const pages = new Map([['page', '<!doctype html><p>x</p>']]);
  for (const [name, audit] of [
    ['tour', (browserExecutable) => auditTourTiles('<p>x</p>', [], { width: 1080, height: 1920 }, { browserExecutable })],
    ['frame', (browserExecutable) => auditFramePages(pages, { browserExecutable })],
    ['session', (browserExecutable) => createFrameAuditSession({ browserExecutable }).auditPages(pages)],
  ]) {
    const browser = await recorder(root, name);
    await assert.rejects(audit(browser.script));
    assertNoSecret(await browser.names());
  }
});

test('V40-T lock holders work and get no secret', { skip: posixOnly }, async (t) => {
  const root = await project(t);
  const python = await recorder(root, 'python', 'exec python3 "$@"');
  setEnv(t, { ...SECRETS, PYTHON3_BIN: python.script });
  detachSecretEnv(await loadConfig('contentkit.yaml', { cwd: root }));
  const lockFile = join(root, 'locks', 'media.lock');
  const lock = await tryAcquireOsFlock(lockFile);
  assert.equal(lock.acquired, true);
  assert.equal(await isOsFlockHeld(lockFile), true);
  await lock.release();
  assert.equal(await isOsFlockHeld(lockFile), false);
  const pin = await tryAcquireArtifactPin(join(root, 'pins'), `sha256:${'a'.repeat(64)}`);
  assert.equal(pin.acquired, true);
  await pin.release();
  const names = await python.names();
  assert.equal(names.filter((name) => name === 'PATH').length, 4, 'all four children were recorded');
  assertNoSecret(names);
});

test('V40-U the CLI still sends its token and asks for the workspace settings', async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url.split('?')[0], authorization: req.headers.authorization });
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.headers.authorization !== `Bearer ${SECRETS.V40_AI_TOKEN}`) return send(401, { detail: 'no token' });
    if (req.url.startsWith('/v1/workspaces/timeout')) {
      return send(200, { schemaVersion: 1, workspaceId: 'v40-test', timeoutSeconds: 60, allowAgent: false });
    }
    if (req.method !== 'POST') return send(404, { detail: 'Attempt not found.' });
    return send(200, { run_id: 'gw-v40', provider: 'codex', text: plan });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const root = await project(t, { baseUrl: `http://127.0.0.1:${server.address().port}` });
  const { stdout } = await run(process.execPath, [cliPath, 'generate', '--template', 'editorial-vertical',
    '--text', 'Nội dung bài viết mẫu cho V40.', '--json', '--request-id', 'req-v40'], {
    cwd: root,
    env: { ...process.env, ...SECRETS, CONTENT_STUDIO_LOCK_TOKEN: '', CONTENTKIT_AGENT_WORKSPACE: 'v40-test', CONTENTKIT_WORKSPACE_TIMEOUT: '1' },
  });
  assert.equal(JSON.parse(stdout).data.state, 'completed');
  assert.ok(requests.some(({ path }) => path === '/v1/workspaces/timeout'));
  assert.ok(requests.some(({ path }) => path === '/v1/runs'));
  assert.deepEqual([...new Set(requests.map(({ authorization }) => authorization))], [`Bearer ${SECRETS.V40_AI_TOKEN}`]);
});

test('V40-V the Node API sends the right tokens with and without detaching', async (t) => {
  for (const detach of [true, false]) {
    const root = await project(t);
    setEnv(t, SECRETS);
    const config = await loadConfig('contentkit.yaml', { cwd: root });
    if (detach) detachSecretEnv(config);
    const seen = new Map();
    const app = createApp(config, {
      fetch: async (url, { headers }) => {
        seen.set('ai', headers.Authorization);
        return Response.json({ run_id: 'gw-v40', provider: 'codex', text: plan });
      },
      source: {
        lookupFn: async () => [{ address: '93.184.215.14', family: 4 }],
        fetchFn: async (url, { headers }) => {
          seen.set('firecrawl', headers.Authorization);
          return Response.json({ success: true, data: {
            markdown: 'Nội dung lấy từ Firecrawl thành công. '.repeat(10),
            metadata: { title: 'Bài viết', url: 'https://example.com/v40', statusCode: 200 },
          } });
        },
      },
    });
    const generated = await app.generate({
      template: 'editorial-vertical', language: 'vi', source: { kind: 'text', value: 'Nội dung bài viết mẫu cho V40.' },
    });
    assert.equal(generated.state, 'completed');
    const collected = await app.collect({ kind: 'url', value: 'https://example.com/v40' });
    assert.equal(collected.items[0].reader, 'firecrawl');
    assert.deepEqual(Object.fromEntries(seen), {
      ai: `Bearer ${SECRETS.V40_AI_TOKEN}`, firecrawl: `Bearer ${SECRETS.V40_FIRECRAWL_TOKEN}`,
    });
    assert.deepEqual(NAMES.filter((name) => process.env[name] === SECRETS[name]), detach ? [] : NAMES);
  }
});

test('V40-W disabled Firecrawl and an unselected profile are in the list once', async (t) => {
  const root = await project(t, { firecrawl: { enabled: false } });
  const config = await loadConfig('contentkit.yaml', { cwd: root, env: {} });
  assert.deepEqual(secretEnvNames(config).sort(), NAMES);
});
