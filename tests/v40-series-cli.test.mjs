import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { validate } from '../src/contracts/index.mjs';

const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const TOKEN = 'invented-series-token';

const draft = JSON.stringify({
  seriesTitle: 'Kiến trúc hệ thống',
  episodeCount: 2,
  episodes: [1, 2].map((index) => ({
    episodeIndex: index,
    title: `Kiến trúc (Tập ${index}/2)`,
    focusSummary: `Trọng tâm tập ${index}`,
    keyPoints: [`Ý chính ${index}`],
    sourceExcerpts: [],
    openingBridge: index === 1 ? null : 'Nối tiếp tập 1',
    closingHook: index === 1 ? 'Đón xem tập 2!' : 'Theo dõi kênh.',
    targetSeconds: 120,
  })),
});

/** A project and a fake Gateway; `onRun(res, number)` answers the plan requests. */
async function project(t, onRun) {
  const runs = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method !== 'POST' || req.url !== '/v1/runs') {
      res.writeHead(404, { 'content-type': 'application/json' }).end('{"detail":"Not found"}');
      return;
    }
    runs.push({ authorization: req.headers.authorization, correlationId: req.headers['x-correlation-id'] });
    onRun(res, runs.length);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const root = await mkdtemp(join(tmpdir(), 'contentkit-series-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'contentkit.yaml'), stringify({
    schemaVersion: 1,
    ai: { active: 'main', profiles: { main: {
      transport: 'ai-cli-wrapper', baseUrl: `http://127.0.0.1:${server.address().port}`, workspaceId: 'series-test',
      provider: 'codex', tokenEnv: 'V40_SERIES_TOKEN', stream: false,
    } } },
  }));
  return { root, runs };
}

const answer = (res) => res.writeHead(200, { 'content-type': 'application/json' })
  .end(JSON.stringify({ run_id: 'gw-series', provider: 'codex', text: draft }));

function start(t, root, args) {
  const child = spawn(process.execPath, [cliPath, 'series', ...args], {
    cwd: root, env: { ...process.env, V40_SERIES_TOKEN: TOKEN }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  return { child, done };
}

// The flags Studio sends.
const planArgs = (requestId) => ['plan', '--template', 'editorial-vertical', '--text', 'Bài viết dài về kiến trúc hệ thống phân tán.',
  '--language', 'vi', '--max-episodes', '3', '--json', '--request-id', requestId, '--correlation-id', 'job-1'];

function dataOf({ code, stdout, stderr }, requestId) {
  assert.equal(code, 0, stdout + stderr);
  const envelope = validate('command-result/v1', JSON.parse(stdout));
  assert.equal(envelope.requestId, requestId);
  return envelope.data;
}

test('V40 series plan and series show work through the real CLI', async (t) => {
  const { root, runs } = await project(t, answer);
  const first = await start(t, root, planArgs('series-1')).done;
  const data = dataOf(first, 'series-1');
  assert.deepEqual([data.episodeCount, data.maxEpisodes, data.plan.episodes.length], [2, 3, 2]);
  assert.deepEqual(runs, [{ authorization: `Bearer ${TOKEN}`, correlationId: 'job-1' }]);
  const events = first.stderr.trim().split('\n').map(JSON.parse);
  assert.ok(events.some(({ stage, requestId }) => stage === 'request.reserved' && requestId === 'series-1'), first.stderr);

  const replay = await start(t, root, planArgs('series-1')).done;
  assert.deepEqual(dataOf(replay, 'series-1'), data);
  assert.match(replay.stderr, /"stage":"request\.reused"/);
  assert.equal(runs.length, 1, 'a replay does not call the Gateway');

  const shown = await start(t, root, ['show', '--series-id', data.seriesId, '--json', '--request-id', 'show-1']).done;
  assert.deepEqual(dataOf(shown, 'show-1'), data.plan);

  const plain = await start(t, root, ['show', '--series-id', data.seriesId]).done;
  assert.equal(plain.code, 0);
  assert.deepEqual(JSON.parse(plain.stdout), data.plan);
});

test('V40 an interrupted series plan reports an error, and the same request can run again', {
  skip: process.platform === 'win32' && 'Windows has no SIGTERM handler',
}, async (t) => {
  let waiting;
  const received = new Promise((resolve) => { waiting = resolve; });
  const { root, runs } = await project(t, (res, number) => (number === 1 ? waiting() : answer(res)));
  const { child, done } = start(t, root, planArgs('series-2'));
  await Promise.race([received, done.then(({ stdout, stderr }) => assert.fail(`ended early: ${stdout}${stderr}`))]);
  child.kill('SIGTERM');
  const stopped = await done;
  assert.equal(stopped.signal, null, 'the CLI handles the signal itself');
  assert.notEqual(stopped.code, 0);
  const envelope = validate('command-result/v1', JSON.parse(stopped.stdout));
  assert.deepEqual([envelope.ok, envelope.requestId], [false, 'series-2']);
  t.diagnostic(`${stopped.code} ${JSON.stringify(envelope.error)}`);
  assert.deepEqual(await readdir(join(root, 'data', 'series')).catch(() => []), []);

  assert.equal(dataOf(await start(t, root, planArgs('series-2')).done, 'series-2').episodeCount, 2);
  assert.equal(runs.length, 2);
});
