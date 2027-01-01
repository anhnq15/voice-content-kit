import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import {
  createApp,
  createHistoryStore,
  loadConfig,
  resolveTemplate,
  CURRENT_SCHEMA_VERSION,
} from '../src/app/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import { json, sha256 } from '../src/services/files.mjs';
import { builtInTemplates } from '../src/services/template.mjs';

const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const fixturePlan = JSON.parse(await readFile(new URL('../fixtures/m0/slide/plan.json', import.meta.url), 'utf8'));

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
  const dispatches = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url?.startsWith('/v1/attempts/')) {
      if (handler.onLookup) {
        await handler.onLookup({ req, res });
        return;
      }
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ detail: 'Attempt not found.' }));
      return;
    }
    calls++;
    let body = '';
    for await (const chunk of req) body += chunk;
    const parsedBody = body ? JSON.parse(body) : null;
    dispatches.push({
      callIndex: calls,
      attemptId: req.headers['x-attempt-id'],
      correlationId: req.headers['x-correlation-id'],
      body: parsedBody,
    });
    const fn = typeof handler === 'function' ? handler : handler.onDispatch;
    await fn({ req, res, body: parsedBody, callIndex: calls });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    getCalls: () => calls,
    dispatches,
  };
}

async function createCustomTemplate(destDir, { id, version = '1.0.0', promptText = 'Soạn kịch bản slide tiếng Việt.' } = {}) {
  const base = await resolveTemplate(join(builtInTemplates, 'editorial-vertical'));
  await mkdir(destDir, { recursive: true });
  for (const [name, data] of base.files) {
    if (name === 'template.yaml' || name === 'script-prompt.md') continue;
    const target = join(destDir, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
  }
  await writeFile(join(destDir, 'script-prompt.md'), promptText, 'utf8');
  await writeFile(join(destDir, 'template.yaml'), stringify({
    schemaVersion: 1,
    id,
    version,
    inputs: ['topic', 'text', 'file', 'url'],
    languages: ['vi'],
    outputs: ['script', 'metadata', 'video'],
    prompt: 'script-prompt.md',
    examples: ['examples/plan.json'],
    outputSchema: 'slide-plan/v1',
    assetsDir: 'assets',
    renderer: { kind: 'remotion', composition: 'editorial-slides', width: 1080, height: 1920, fps: 30 },
  }), 'utf8');
  return destDir;
}

async function writeSnapshot(snapshotsDir, { snapshotId, sourceKey, kind = 'url', text, state = 'ready' }) {
  await mkdir(snapshotsDir, { recursive: true });
  const hash = sha256(text);
  const now = new Date().toISOString();
  const snap = {
    schemaVersion: 1,
    snapshotId,
    sourceKey,
    kind,
    state,
    sourceHash: hash,
    sha256: hash,
    textBytes: Buffer.byteLength(text, 'utf8'),
    fetchedAt: now,
    reader: kind === 'url' ? 'http' : kind,
    provenance: {
      fetchedAt: now,
      reader: kind === 'url' ? 'http' : kind,
      originalUrl: kind === 'url' ? 'https://github.com/org/demo' : null,
      finalUrl: kind === 'url' ? 'https://github.com/org/demo' : null,
      citations: [],
      fallbackReason: null,
      reasonCode: null,
    },
    text,
  };
  await writeFile(join(snapshotsDir, `${snapshotId}.json`), json(snap), 'utf8');
  return snap;
}

async function createTempProject(t, { baseUrl = 'http://127.0.0.1:1', extraConfig = {}, env = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v04-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'inputs'), { recursive: true });
  await mkdir(join(root, 'templates'), { recursive: true });
  const configPath = join(root, 'contentkit.yaml');
  await writeFile(configPath, stringify({
    schemaVersion: 1,
    ai: {
      active: 'wrapper',
      profiles: {
        wrapper: {
          transport: 'ai-cli-wrapper',
          baseUrl,
          workspaceId: 'v04-test',
          provider: 'codex',
          tokenEnv: 'TEST_V04_TOKEN',
          stream: false,
        },
      },
    },
    ...extraConfig,
  }), 'utf8');
  const mergedEnv = { TEST_V04_TOKEN: 'secret-v04-token-xyz', ...env };
  const config = await loadConfig(configPath, { cwd: root, env: mergedEnv });
  return {
    root,
    configPath,
    config,
    env: mergedEnv,
    runsDir: config.paths.runsDir,
    snapshotsDir: join(dirname(config.paths.runsDir), 'snapshots'),
    historyDb: config.paths.historyDb,
  };
}

test('V04-A01: two concurrent child processes racing on temp SQLite DB yield 1 active reservation, 1 AI dispatch, and skipped for other request (and same requestId reuses run)', async (t) => {
  const gw = await createMockGateway(t, async ({ res, callIndex }) => {
    await new Promise((r) => setTimeout(r, 120));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: `gw-v04-a01-${callIndex}`,
      provider: 'codex',
      text: JSON.stringify(fixturePlan),
    }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  const tempDb = join(proj.root, 'external-state', 'temp-history.db');
  const env = { ...proj.env, CONTENTKIT_HISTORY_DB: tempDb };

  const snap = await writeSnapshot(proj.snapshotsDir, {
    snapshotId: 'snap-race-01',
    sourceKey: 'github:org/race-demo',
    kind: 'url',
    text: 'Nội dung nguồn công khai của repo org/race-demo để kiểm thử đua 2 tiến trình song song.',
  });

  // Race 2 separate child processes with DIFFERENT request IDs on the same project, snapshot, template, language.
  const [p1, p2] = await Promise.all([
    runCli([
      'generate', '--config', proj.configPath, '--json',
      '--request-id', 'req-race-a',
      '--workflow-scope', 'wf-race',
      '--snapshot-id', snap.snapshotId,
      '--template', 'editorial-vertical',
      '--language', 'vi',
    ], { cwd: proj.root, env }),
    runCli([
      'generate', '--config', proj.configPath, '--json',
      '--request-id', 'req-race-b',
      '--workflow-scope', 'wf-race',
      '--snapshot-id', snap.snapshotId,
      '--template', 'editorial-vertical',
      '--language', 'vi',
    ], { cwd: proj.root, env }),
  ]);

  const e1 = assertValidV1Envelope(p1.stdout, p1.code);
  const e2 = assertValidV1Envelope(p2.stdout, p2.code);
  assert.equal(e1.ok, true);
  assert.equal(e2.ok, true);
  assert.equal(gw.getCalls(), 1, 'strictly 1 AI dispatch must occur across 2 concurrent processes');

  const results = [e1.data, e2.data];
  const winner = results.find((d) => d.state === 'completed');
  const skipped = results.find((d) => d.state === 'skipped');
  assert.ok(winner, 'exactly one process must win and complete');
  assert.ok(skipped, 'the other process must return state: skipped');
  assert.equal(skipped.holdingRunId, winner.runId, 'skipped must reference the winning holding runId');
  assert.equal(skipped.runId, winner.runId);
  assert.match(skipped.reason, /^dedup_/);

  // Verify SQLite has strictly 1 active reservation row.
  const db = new DatabaseSync(tempDb, { readOnly: true });
  try {
    const activeRows = db.prepare('SELECT * FROM run_history WHERE reservation_active = 1').all();
    assert.equal(activeRows.length, 1);
    assert.equal(activeRows[0].run_id, winner.runId);
    assert.equal(activeRows[0].source_key, 'github:org/race-demo');
    assert.equal(activeRows[0].status, 'completed');
  } finally {
    db.close();
  }

  // Re-sending the SAME requestId as the winner returns the existing completed run per V01 idempotency (0 extra dispatches).
  const winnerReqId = winner === e1.data ? 'req-race-a' : 'req-race-b';
  const replayWinner = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', winnerReqId,
    '--workflow-scope', 'wf-race',
    '--snapshot-id', snap.snapshotId,
    '--template', 'editorial-vertical',
    '--language', 'vi',
  ], { cwd: proj.root, env });
  const replayWinnerEnv = assertValidV1Envelope(replayWinner.stdout, replayWinner.code);
  assert.equal(replayWinnerEnv.ok, true);
  assert.equal(replayWinnerEnv.data.state, 'completed');
  assert.equal(replayWinnerEnv.data.runId, winner.runId);
  assert.equal(gw.getCalls(), 1);

  // Re-sending the SAME requestId as the skipped caller replays the skipped result (exit 0, 0 extra dispatches).
  const skippedReqId = skipped === e1.data ? 'req-race-a' : 'req-race-b';
  const replaySkipped = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', skippedReqId,
    '--workflow-scope', 'wf-race',
    '--snapshot-id', snap.snapshotId,
    '--template', 'editorial-vertical',
    '--language', 'vi',
  ], { cwd: proj.root, env });
  const replaySkippedEnv = assertValidV1Envelope(replaySkipped.stdout, replaySkipped.code);
  assert.equal(replaySkippedEnv.ok, true);
  assert.equal(replaySkippedEnv.data.state, 'skipped');
  assert.equal(replaySkippedEnv.data.holdingRunId, winner.runId);
  assert.equal(gw.getCalls(), 1);

  // status --lookup-request-id for skipped request accurately reports skipped + holdingRunId.
  const statusSkipped = await runCli([
    'status', '--config', proj.configPath, '--json', '--lookup-request-id', skippedReqId,
  ], { cwd: proj.root, env });
  const statusSkippedEnv = assertValidV1Envelope(statusSkipped.stdout, statusSkipped.code);
  assert.equal(statusSkippedEnv.ok, true);
  assert.equal(statusSkippedEnv.data.state, 'skipped');
  assert.equal(statusSkippedEnv.data.holdingRunId, winner.runId);
});

test('V04-A02: source github:org/demo with 2 templates allows 2 runs under default policy and only 1 run under source_only policy', async (t) => {
  const gw = await createMockGateway(t, async ({ res, callIndex }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: `gw-v04-a02-${callIndex}`,
      provider: 'codex',
      text: JSON.stringify(fixturePlan),
    }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  await createCustomTemplate(join(proj.root, 'templates', 'tpl-slide'), { id: 'tpl-slide', version: '1.0.0' });
  await createCustomTemplate(join(proj.root, 'templates', 'tpl-tour'), { id: 'tpl-tour', version: '1.0.0' });

  const snap = await writeSnapshot(proj.snapshotsDir, {
    snapshotId: 'snap-gh-demo',
    sourceKey: 'github:org/demo',
    kind: 'url',
    text: 'README của kho lưu trữ công khai github:org/demo dùng để kiểm tra chính sách dedup.',
  });

  // Workflow 1: default policy -> 2 templates on github:org/demo produce 2 valid runs.
  const def1 = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-def-1',
    '--workflow-scope', 'wf-default',
    '--snapshot-id', snap.snapshotId,
    '--template', 'tpl-slide',
  ], { cwd: proj.root, env: proj.env });
  const def1Env = assertValidV1Envelope(def1.stdout, def1.code);
  assert.equal(def1Env.data.state, 'completed');

  const def2 = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-def-2',
    '--workflow-scope', 'wf-default',
    '--snapshot-id', snap.snapshotId,
    '--template', 'tpl-tour',
  ], { cwd: proj.root, env: proj.env });
  const def2Env = assertValidV1Envelope(def2.stdout, def2.code);
  assert.equal(def2Env.data.state, 'completed');
  assert.notEqual(def1Env.data.runId, def2Env.data.runId);
  assert.equal(gw.getCalls(), 2);

  // Workflow 2: source_only policy -> template 1 succeeds, template 2 is skipped within wf-source-only!
  const so1 = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-so-1',
    '--workflow-scope', 'wf-source-only',
    '--dedup-policy', 'source_only',
    '--snapshot-id', snap.snapshotId,
    '--template', 'tpl-slide',
  ], { cwd: proj.root, env: proj.env });
  const so1Env = assertValidV1Envelope(so1.stdout, so1.code);
  assert.equal(so1Env.data.state, 'completed');
  assert.equal(gw.getCalls(), 3);

  const so2 = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-so-2',
    '--workflow-scope', 'wf-source-only',
    '--dedup-policy', 'source_only',
    '--snapshot-id', snap.snapshotId,
    '--template', 'tpl-tour',
  ], { cwd: proj.root, env: proj.env });
  const so2Env = assertValidV1Envelope(so2.stdout, so2.code);
  assert.equal(so2Env.ok, true);
  assert.equal(so2Env.data.state, 'skipped');
  assert.equal(so2Env.data.reason, 'dedup_source_only');
  assert.equal(so2Env.data.holdingRunId, so1Env.data.runId);
  assert.equal(gw.getCalls(), 3, 'second template under source_only must NOT dispatch AI');

  // Verify history lists 3 completed runs for github:org/demo (2 in wf-default, 1 in wf-source-only).
  const histRes = await runCli([
    'history', '--config', proj.configPath, '--json', '--source-key', 'github:org/demo',
  ], { cwd: proj.root, env: proj.env });
  const histEnv = assertValidV1Envelope(histRes.stdout, histRes.code);
  assert.equal(histEnv.data.items.length, 3);
  assert.equal(histEnv.data.items.filter((i) => i.workflowScope === 'wf-default').length, 2);
  assert.equal(histEnv.data.items.filter((i) => i.workflowScope === 'wf-source-only').length, 1);
});

test('V04-A03: run in dispatch_unknown holds reservation across restart; new request for same source does not dispatch and history queries old run', async (t) => {
  const gw = await createMockGateway(t, async ({ res }) => {
    // Drop connection before response -> triggers dispatch_unknown.
    res.destroy();
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  const snap = await writeSnapshot(proj.snapshotsDir, {
    snapshotId: 'snap-unknown-01',
    sourceKey: 'github:org/unknown-repo',
    kind: 'url',
    text: 'Nguồn bài viết gặp lỗi mất kết nối sau dispatch để kiểm tra giữ reservation.',
  });

  // 1. First request enters dispatch_unknown (no response, lookup 404).
  const first = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-unk-1',
    '--workflow-scope', 'wf-daily',
    '--snapshot-id', snap.snapshotId,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const firstEnv = assertValidV1Envelope(first.stdout, first.code);
  assert.equal(firstEnv.ok, false);
  assert.equal(gw.getCalls(), 1);

  const lookupFirst = await runCli([
    'status', '--config', proj.configPath, '--json', '--lookup-request-id', 'req-unk-1',
  ], { cwd: proj.root, env: proj.env });
  const lookupFirstEnv = assertValidV1Envelope(lookupFirst.stdout, lookupFirst.code);
  const oldRunId = lookupFirstEnv.data.runId;
  assert.equal(lookupFirstEnv.data.state, 'dispatch_unknown');

  // 2. Simulate restart (brand-new CLI process + new requestId for the same source).
  const second = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-unk-2',
    '--workflow-scope', 'wf-daily',
    '--snapshot-id', snap.snapshotId,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const secondEnv = assertValidV1Envelope(second.stdout, second.code);
  assert.equal(secondEnv.ok, true);
  assert.equal(secondEnv.data.state, 'skipped');
  assert.equal(secondEnv.data.reason, 'dedup_dispatch_unknown');
  assert.equal(secondEnv.data.holdingRunId, oldRunId);
  assert.equal(secondEnv.data.holdingStatus, 'dispatch_unknown');
  assert.equal(gw.getCalls(), 1, 'new request while dispatch_unknown holds reservation MUST NOT dispatch');

  // Attempting --rerender while dispatch_unknown is also blocked (exit 3) so operator must reconcile/resume first.
  const rerenderBlocked = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-unk-rerender',
    '--workflow-scope', 'wf-daily',
    '--snapshot-id', snap.snapshotId,
    '--template', 'editorial-vertical',
    '--rerender',
  ], { cwd: proj.root, env: proj.env });
  const rerenderBlockedEnv = assertValidV1Envelope(rerenderBlocked.stdout, rerenderBlocked.code);
  assert.equal(rerenderBlocked.code, 3);
  assert.equal(rerenderBlockedEnv.error.code, 'dispatch_unknown');
  assert.equal(gw.getCalls(), 1);

  // 3. history still queries the old run with status dispatch_unknown.
  const hist = await runCli([
    'history', '--config', proj.configPath, '--json',
    '--source-key', 'github:org/unknown-repo',
    '--status', 'dispatch_unknown',
  ], { cwd: proj.root, env: proj.env });
  const histEnv = assertValidV1Envelope(hist.stdout, hist.code);
  assert.equal(histEnv.data.items.length, 1);
  assert.equal(histEnv.data.items[0].runId, oldRunId);
  assert.equal(histEnv.data.items[0].status, 'dispatch_unknown');
  assert.equal(histEnv.data.items[0].reservationActive, true);
});

test('V04-A04: completed run whose artifacts are cleaned remains in history as cleaned and blocks duplicate automated runs', async (t) => {
  const gw = await createMockGateway(t, async ({ res }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: 'gw-v04-a04',
      provider: 'codex',
      text: JSON.stringify(fixturePlan),
    }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  const snap = await writeSnapshot(proj.snapshotsDir, {
    snapshotId: 'snap-clean-01',
    sourceKey: 'https://news.example.com/ai-weekly-42',
    kind: 'url',
    text: 'Bản tin AI tuần 42 có artifact hoàn chỉnh và sau đó được dọn hợp lệ.',
  });

  const first = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-clean-1',
    '--workflow-scope', 'wf-weekly',
    '--snapshot-id', snap.snapshotId,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const firstEnv = assertValidV1Envelope(first.stdout, first.code);
  const runId = firstEnv.data.runId;
  assert.equal(firstEnv.data.state, 'completed');
  assert.equal(gw.getCalls(), 1);

  // Record published artifactId, then simulate verified cleanup removing run files and marking history as cleaned.
  const artifactId = `sha256:${'a'.repeat(64)}`;
  const history = createHistoryStore(proj.historyDb);
  history.recordArtifact(runId, artifactId);
  await rm(join(proj.runsDir, runId), { recursive: true, force: true });
  const cleanedRow = history.markCleaned(runId, { artifactId });
  assert.equal(cleanedRow.status, 'cleaned');
  assert.equal(cleanedRow.artifactId, artifactId);
  assert.equal(cleanedRow.reservationActive, true);

  // Query history -> returns runId with status cleaned and artifactId even after run directory is deleted.
  const histRes = await runCli([
    'history', '--config', proj.configPath, '--json',
    '--run-id', runId,
  ], { cwd: proj.root, env: proj.env });
  const histEnv = assertValidV1Envelope(histRes.stdout, histRes.code);
  assert.equal(histEnv.data.items.length, 1);
  assert.equal(histEnv.data.items[0].runId, runId);
  assert.equal(histEnv.data.items[0].status, 'cleaned');
  assert.equal(histEnv.data.items[0].artifactId, artifactId);
  assert.equal(histEnv.data.items[0].sourceKey, 'https://news.example.com/ai-weekly-42');

  // Automated schedule re-running the same key MUST be skipped (0 new dispatches!).
  const dup = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-clean-2',
    '--workflow-scope', 'wf-weekly',
    '--snapshot-id', snap.snapshotId,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const dupEnv = assertValidV1Envelope(dup.stdout, dup.code);
  assert.equal(dupEnv.ok, true);
  assert.equal(dupEnv.data.state, 'skipped');
  assert.equal(dupEnv.data.reason, 'dedup_cleaned');
  assert.equal(dupEnv.data.holdingRunId, runId);
  assert.equal(dupEnv.data.holdingStatus, 'cleaned');
  assert.equal(dupEnv.data.artifactId, artifactId);
  assert.equal(gw.getCalls(), 1, 'cleaned run must still block duplicate automated dispatches');
});

test('V04-A05: bumping template v1 -> v2 skips automated run, while intentional rerender succeeds and links lineage to v1 runId', async (t) => {
  const gw = await createMockGateway(t, async ({ res, callIndex }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: `gw-v04-a05-${callIndex}`,
      provider: 'codex',
      text: JSON.stringify(fixturePlan),
    }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  const tplDir = join(proj.root, 'templates', 'news-slide');
  await createCustomTemplate(tplDir, { id: 'news-slide', version: '1.0.0', promptText: 'Prompt bản 1.0.0' });

  const snap = await writeSnapshot(proj.snapshotsDir, {
    snapshotId: 'snap-ver-01',
    sourceKey: 'github:org/versioned-repo',
    kind: 'url',
    text: 'Nội dung nguồn cho bài kiểm thử nâng cấp phiên bản template từ v1 lên v2.',
  });

  // 1. Run with template v1.0.0.
  const v1Res = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-v1',
    '--workflow-scope', 'wf-news',
    '--snapshot-id', snap.snapshotId,
    '--template', 'news-slide',
  ], { cwd: proj.root, env: proj.env });
  const v1Env = assertValidV1Envelope(v1Res.stdout, v1Res.code);
  const v1RunId = v1Env.data.runId;
  assert.equal(v1Env.data.state, 'completed');
  assert.equal(gw.getCalls(), 1);

  // 2. Bump template manifest to v2.0.0 (same templateId, new version).
  await createCustomTemplate(tplDir, { id: 'news-slide', version: '2.0.0', promptText: 'Prompt bản 2.0.0 cải tiến' });

  // 3. Automated schedule with v2 -> MUST be skipped!
  const autoV2 = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-v2-auto',
    '--workflow-scope', 'wf-news',
    '--snapshot-id', snap.snapshotId,
    '--template', 'news-slide',
  ], { cwd: proj.root, env: proj.env });
  const autoV2Env = assertValidV1Envelope(autoV2.stdout, autoV2.code);
  assert.equal(autoV2Env.ok, true);
  assert.equal(autoV2Env.data.state, 'skipped');
  assert.equal(autoV2Env.data.holdingRunId, v1RunId);
  assert.equal(autoV2Env.data.templateVersion, '2.0.0');
  assert.equal(gw.getCalls(), 1, 'template version bump must NOT trigger automated duplicate run');

  // 4. Intentional rerender with v2 -> succeeds, creates new runId, records lineage to v1RunId.
  const rerenderV2 = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-v2-rerender',
    '--workflow-scope', 'wf-news',
    '--snapshot-id', snap.snapshotId,
    '--template', 'news-slide',
    '--rerender',
    '--rerender-reason', 'Upgrade slide template to v2.0.0',
  ], { cwd: proj.root, env: proj.env });
  const rerenderV2Env = assertValidV1Envelope(rerenderV2.stdout, rerenderV2.code);
  const v2RunId = rerenderV2Env.data.runId;
  assert.equal(rerenderV2Env.ok, true);
  assert.equal(rerenderV2Env.data.state, 'completed');
  assert.notEqual(v2RunId, v1RunId);
  assert.equal(gw.getCalls(), 2);
  assert.equal(rerenderV2Env.data.lineage.parentRunId, v1RunId);
  assert.equal(rerenderV2Env.data.lineage.workflowScope, 'wf-news');
  assert.equal(rerenderV2Env.data.lineage.decision, 'intentional_rerender');
  assert.equal(rerenderV2Env.data.lineage.reason, 'Upgrade slide template to v2.0.0');

  // Verify lineage persisted in run.json on disk.
  const v2RunJson = JSON.parse(await readFile(join(proj.runsDir, v2RunId, 'run.json'), 'utf8'));
  assert.equal(v2RunJson.lineage.parentRunId, v1RunId);
  assert.equal(v2RunJson.lineage.decision, 'intentional_rerender');

  // Verify SQLite history retains BOTH v1 and v2 runs with accurate versions and active reservation on v2.
  const histRes = await runCli([
    'history', '--config', proj.configPath, '--json',
    '--source-key', 'github:org/versioned-repo',
    '--template', 'news-slide',
  ], { cwd: proj.root, env: proj.env });
  const histEnv = assertValidV1Envelope(histRes.stdout, histRes.code);
  assert.equal(histEnv.data.items.length, 2);
  const v2Item = histEnv.data.items.find((i) => i.runId === v2RunId);
  const v1Item = histEnv.data.items.find((i) => i.runId === v1RunId);
  assert.equal(v1Item.templateVersion, '1.0.0');
  assert.equal(v1Item.reservationActive, false);
  assert.equal(v2Item.templateVersion, '2.0.0');
  assert.equal(v2Item.parentRunId, v1RunId);
  assert.equal(v2Item.lineageDecision, 'intentional_rerender');
  assert.equal(v2Item.reservationActive, true);

  // Subsequent automated run now skips pointing to v2RunId!
  const afterRerender = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-v2-after',
    '--workflow-scope', 'wf-news',
    '--snapshot-id', snap.snapshotId,
    '--template', 'news-slide',
  ], { cwd: proj.root, env: proj.env });
  const afterRerenderEnv = assertValidV1Envelope(afterRerender.stdout, afterRerender.code);
  assert.equal(afterRerenderEnv.data.state, 'skipped');
  assert.equal(afterRerenderEnv.data.holdingRunId, v2RunId);
  assert.equal(gw.getCalls(), 2);
});

test('V04 extra: normalized content hash as sourceKey, history filters & redaction (no raw source/prompt), and crash/pre-effect reconciliation', async (t) => {
  const gw = await createMockGateway(t, async ({ res, callIndex }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: `gw-v04-extra-${callIndex}`,
      provider: 'codex',
      text: JSON.stringify(fixturePlan),
    }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  const secretSourceBody = 'SECRET_RAW_SOURCE_MARKER_998877\r\nDòng nội dung riêng tư không được lộ trong history.\r\n';
  const fileCrlf = join(proj.root, 'inputs', 'doc-crlf.md');
  const fileLf = join(proj.root, 'inputs', 'doc-lf.md');
  await writeFile(fileCrlf, secretSourceBody, 'utf8');
  await writeFile(fileLf, secretSourceBody.replace(/\r\n/g, '\n'), 'utf8');

  const expectedHash = sha256('SECRET_RAW_SOURCE_MARKER_998877\nDòng nội dung riêng tư không được lộ trong history.');

  // File 1 (CRLF) runs and uses normalized content hash as sourceKey.
  const r1 = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-hash-1',
    '--file', fileCrlf,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const e1 = assertValidV1Envelope(r1.stdout, r1.code);
  assert.equal(e1.data.state, 'completed');
  assert.equal(e1.data.sourceKey, expectedHash);
  assert.equal(gw.getCalls(), 1);

  // File 2 (different path, LF line endings, identical normalized content) collides on normalized hash sourceKey!
  const r2 = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-hash-2',
    '--file', fileLf,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const e2 = assertValidV1Envelope(r2.stdout, r2.code);
  assert.equal(e2.data.state, 'skipped');
  assert.equal(e2.data.holdingRunId, e1.data.runId);
  assert.equal(e2.data.sourceKey, expectedHash);
  assert.equal(gw.getCalls(), 1);

  // History CLI returns required fields, respects filters (--since, --limit, --status, --template), and NEVER leaks raw source or prompt.
  const hist = await runCli([
    'history', '--config', proj.configPath, '--json',
    '--template', 'editorial-vertical',
    '--status', 'completed',
    '--since', '2020-01-01T00:00:00Z',
    '--limit', '10',
  ], { cwd: proj.root, env: proj.env });
  const histEnv = assertValidV1Envelope(hist.stdout, hist.code);
  assert.equal(histEnv.data.items.length, 1);
  const item = histEnv.data.items[0];
  for (const field of ['runId', 'sourceKey', 'templateId', 'templateVersion', 'language', 'status', 'artifactId', 'createdAt']) {
    assert.ok(field in item, `history item must include ${field}`);
  }
  assert.doesNotMatch(hist.stdout, /SECRET_RAW_SOURCE_MARKER_998877/);
  assert.doesNotMatch(hist.stdout, /secret-v04-token-xyz/);

  // Crash between SQLite reservation and snapshot persistence reconciliation.
  const store = createHistoryStore(proj.historyDb);
  const crashedRunId = randomUUID();
  const crashReserve = store.reserve({
    runId: crashedRunId,
    requestId: 'req-crashed-pre-snap',
    workflowScope: 'wf-crash',
    sourceKey: 'github:org/crashed-before-snap',
    sourceHash: expectedHash,
    templateId: 'editorial-vertical',
    templateVersion: '1.0.0',
    language: 'vi',
  });
  assert.equal(crashReserve.acquired, true);

  // Default reconciliation (no release policy) holds for continuation with the same runId.
  const holdResult = store.reconcileReservation(crashedRunId, { run: null, releaseIfPreEffect: false });
  assert.equal(holdResult.action, 'hold_for_continuation');
  assert.equal(holdResult.reservation.reservationActive, true);

  // Same runId resumes its reservation cleanly; policy-approved pre-snapshot release frees it cleanly.
  const releaseResult = store.reconcileReservation(crashedRunId, { run: null, releaseIfPreEffect: true });
  assert.equal(releaseResult.action, 'released_pre_snapshot');
  assert.equal(releaseResult.reservation.reservationActive, false);

  // Unprovable / post-dispatch state (dispatch_unknown) is NEVER released even if releaseIfPreEffect=true.
  const unkRunId = randomUUID();
  store.reserve({
    runId: unkRunId,
    workflowScope: 'wf-crash',
    sourceKey: 'github:org/unk-never-release',
    templateId: 'editorial-vertical',
    language: 'vi',
  });
  store.updateStatus(unkRunId, 'dispatch_unknown');
  const unkCheck = store.reconcileReservation(unkRunId, {
    run: { id: unkRunId, state: 'dispatch_unknown', attempts: [{ id: 'a1', state: 'dispatch_unknown' }] },
    releaseIfPreEffect: true,
  });
  assert.equal(unkCheck.action, 'hold_reservation');
  assert.equal(unkCheck.reservation.reservationActive, true);
});

test('V04 extra: history import supports --dry-run, idempotency, conflict detection, provenance/legacy links, and manualReview for incomplete records', async (t) => {
  const gw = await createMockGateway(t, async ({ res }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: 'gw-should-not-run',
      provider: 'codex',
      text: JSON.stringify(fixturePlan),
    }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  const manifestPath = join(proj.root, 'legacy-cutover.json');
  const validHash = sha256('legacy verified source');

  const manifest = {
    schemaVersion: 1,
    provenance: {
      legacySystem: 'legacy-scheduler-v0',
      legacyCommitSha: '87f26b2',
      verifiedAt: '2026-12-10T00:00:00.000Z',
    },
    records: [
      {
        runId: 'legacy-run-001',
        workflowScope: 'wf-legacy',
        sourceKey: 'github:org/legacy-repo',
        sourceHash: validHash,
        templateId: 'editorial-vertical',
        templateVersion: '0.9.0',
        language: 'vi',
        status: 'cleaned',
        artifactId: `sha256:${'b'.repeat(64)}`,
        legacyRef: 'legacy-ledger:row-42',
        createdAt: '2026-12-01T10:00:00.000Z',
        provenance: {
          note: 'verified from legacy ledger',
          text: 'RAW_TEXT_MUST_BE_STRIPPED',
          prompt: 'RAW_PROMPT_MUST_BE_STRIPPED',
        },
      },
      {
        // Missing critical fields (sourceKey, templateId, createdAt) -> MUST go to manualReview, NOT imported!
        runId: 'legacy-incomplete-002',
        language: 'vi',
        status: 'completed',
      },
      {
        // Explicitly unverified -> MUST go to manualReview!
        runId: 'legacy-unverified-003',
        sourceKey: 'github:org/unverified',
        templateId: 'editorial-vertical',
        language: 'vi',
        status: 'completed',
        createdAt: '2026-12-02T10:00:00.000Z',
        verified: false,
      },
    ],
  };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  // 1. --dry-run validates & reports without creating or modifying SQLite.
  const dryRes = await runCli([
    'history', 'import', '--config', proj.configPath, '--json',
    '--request-id', 'req-imp-01',
    '--file', manifestPath,
    '--dry-run',
  ], { cwd: proj.root, env: proj.env });
  const dryEnv = assertValidV1Envelope(dryRes.stdout, dryRes.code);
  assert.equal(dryEnv.ok, true);
  assert.equal(dryEnv.data.dryRun, true);
  assert.equal(dryEnv.data.importedCount, 0);
  assert.equal(dryEnv.data.wouldImportCount, 1);
  assert.deepEqual(dryEnv.data.plannedRunIds, ['legacy-run-001']);
  assert.equal(dryEnv.data.manualReviewCount, 2);
  assert.equal(dryEnv.data.manualReview[0].runId, 'legacy-incomplete-002');
  assert.ok(dryEnv.data.manualReview[0].missingFields.includes('sourceKey'));
  assert.equal(dryEnv.data.manualReview[1].runId, 'legacy-unverified-003');
  assert.ok(dryEnv.data.manualReview[1].reasons.includes('unverified_record'));
  assert.equal(existsSync(proj.historyDb), false, '--dry-run must NOT create SQLite DB');

  // 2. Real import commits verified record and reports incomplete records separately.
  const impRes = await runCli([
    'history', 'import', '--config', proj.configPath, '--json',
    '--request-id', 'req-imp-01',
    '--file', manifestPath,
  ], { cwd: proj.root, env: proj.env });
  const impEnv = assertValidV1Envelope(impRes.stdout, impRes.code);
  assert.equal(impEnv.ok, true);
  assert.equal(impEnv.data.dryRun, false);
  assert.equal(impEnv.data.idempotentReplay, false);
  assert.equal(impEnv.data.importedCount, 1);
  assert.deepEqual(impEnv.data.importedRunIds, ['legacy-run-001']);
  assert.equal(impEnv.data.manualReviewCount, 2);

  // 3. Replaying same requestId + same manifest is idempotent!
  const replayRes = await runCli([
    'history', 'import', '--config', proj.configPath, '--json',
    '--request-id', 'req-imp-01',
    '--file', manifestPath,
  ], { cwd: proj.root, env: proj.env });
  const replayEnv = assertValidV1Envelope(replayRes.stdout, replayRes.code);
  assert.equal(replayEnv.ok, true);
  assert.equal(replayEnv.data.idempotentReplay, true);
  assert.equal(replayEnv.data.importedCount, 1);

  // 4. Same requestId + DIFFERENT manifest returns exit 3 conflict!
  const otherManifestPath = join(proj.root, 'legacy-other.json');
  await writeFile(otherManifestPath, JSON.stringify({ records: [] }), 'utf8');
  const conflictRes = await runCli([
    'history', 'import', '--config', proj.configPath, '--json',
    '--request-id', 'req-imp-01',
    '--file', otherManifestPath,
  ], { cwd: proj.root, env: proj.env });
  const conflictEnv = assertValidV1Envelope(conflictRes.stdout, conflictRes.code);
  assert.equal(conflictRes.code, 3);
  assert.equal(conflictEnv.error.code, 'conflict');

  // 5. Verify imported record in history: provenance + legacyRef stored, raw text/prompt stripped!
  const histRes = await runCli([
    'history', '--config', proj.configPath, '--json', '--run-id', 'legacy-run-001',
  ], { cwd: proj.root, env: proj.env });
  const histEnv = assertValidV1Envelope(histRes.stdout, histRes.code);
  assert.equal(histEnv.data.items.length, 1);
  assert.equal(histEnv.data.items[0].legacyRef, 'legacy-ledger:row-42');
  assert.equal(histEnv.data.items[0].provenance.legacyCommitSha, '87f26b2');
  assert.doesNotMatch(histRes.stdout, /RAW_TEXT_MUST_BE_STRIPPED/);
  assert.doesNotMatch(histRes.stdout, /RAW_PROMPT_MUST_BE_STRIPPED/);

  // 6. Imported verified record actively blocks duplicate automated generation!
  const snap = await writeSnapshot(proj.snapshotsDir, {
    snapshotId: 'snap-legacy-dup',
    sourceKey: 'github:org/legacy-repo',
    kind: 'url',
    text: 'Repo đã được nhập lịch sử từ bản legacy trước cutover.',
  });
  const dupRes = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-after-import',
    '--workflow-scope', 'wf-legacy',
    '--snapshot-id', snap.snapshotId,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const dupEnv = assertValidV1Envelope(dupRes.stdout, dupRes.code);
  assert.equal(dupEnv.ok, true);
  assert.equal(dupEnv.data.state, 'skipped');
  assert.equal(dupEnv.data.holdingRunId, 'legacy-run-001');
  assert.equal(dupEnv.data.reason, 'dedup_cleaned');
  assert.equal(gw.getCalls(), 0);
});

test('V04 extra: fail closed on newer unsupported SQLite schema version during rollback (zero AI dispatch, DB preserved)', async (t) => {
  const gw = await createMockGateway(t, async ({ res }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: 'gw-should-never-run',
      provider: 'codex',
      text: JSON.stringify(fixturePlan),
    }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });

  // Simulate a DB upgraded by a future version (schema version 99).
  await mkdir(dirname(proj.historyDb), { recursive: true });
  const db = new DatabaseSync(proj.historyDb);
  try {
    db.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at_utc TEXT NOT NULL
      );
      INSERT INTO schema_migrations (version, name, applied_at_utc)
      VALUES (99, '099_future_schema', '2027-01-01T00:00:00.000Z');
      PRAGMA user_version = 99;
    `);
  } finally {
    db.close();
  }
  const beforeStat = await stat(proj.historyDb);

  // Automated generate fails closed with exit 3 unsupported_schema_version and 0 AI calls.
  const genRes = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-rollback-1',
    '--text', 'Nội dung kiểm tra rollback phiên bản schema mới hơn.',
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const genEnv = assertValidV1Envelope(genRes.stdout, genRes.code);
  assert.equal(genRes.code, 3);
  assert.equal(genEnv.ok, false);
  assert.equal(genEnv.error.code, 'unsupported_schema_version');
  assert.equal(genEnv.error.details.dbVersion, 99);
  assert.equal(genEnv.error.details.supportedVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(gw.getCalls(), 0);

  // history query also fails closed cleanly.
  const histRes = await runCli([
    'history', '--config', proj.configPath, '--json',
  ], { cwd: proj.root, env: proj.env });
  const histEnv = assertValidV1Envelope(histRes.stdout, histRes.code);
  assert.equal(histRes.code, 3);
  assert.equal(histEnv.error.code, 'unsupported_schema_version');

  // Verify DB was preserved intact and not downgraded or corrupted.
  const afterStat = await stat(proj.historyDb);
  assert.equal(afterStat.size, beforeStat.size);
  const checkDb = new DatabaseSync(proj.historyDb, { readOnly: true });
  try {
    const row = checkDb.prepare('SELECT MAX(version) AS v FROM schema_migrations').get();
    assert.equal(row.v, 99);
  } finally {
    checkDb.close();
  }
});

test('V32-H: recentRuns counts runs that have a video or may still get one', async (t) => {
  const now = Date.now();
  const day = 86_400_000;
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v32-h-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cases = [
    ['failed', { status: 'failed' }, false],
    ['draft', { status: 'completed' }, false],
    ['dispatching', { status: 'dispatching' }, true],
    ['cleaned', { status: 'cleaned', artifactId: 'artifact-1', created: now - 2 * day, updated: now }, true],
    ['old', { status: 'completed', artifactId: 'artifact-2', created: now - 7 * day - 60_000, updated: now }, false],
  ];
  for (const [name, { status, artifactId = null, created = now, updated = created }, counts] of cases) {
    const store = createHistoryStore(join(root, `${name}.db`));
    const query = { sourceKey: 'github:acme/foo', sinceMs: now - 7 * day };
    assert.deepEqual(store.recentRuns(query), [], 'a missing database has no rows');
    store.reserve({ runId: name, sourceKey: 'github:acme/foo', templateId: 'repo-card', language: 'vi', workflowScope: 'studio-source-only' });
    const db = new DatabaseSync(store.dbPath);
    db.prepare('UPDATE run_history SET status = ?, artifact_id = ?, created_at = ?, updated_at = ?, reservation_active = 0')
      .run(status, artifactId, new Date(created).toISOString(), new Date(updated).toISOString());
    db.close();
    const runs = (extra) => store.recentRuns({ ...query, ...extra }).map(({ runId }) => runId);
    const expected = counts ? [name] : [];
    assert.deepEqual(runs({ excludeWorkflowScope: 'studio-repo-howto' }), expected, name);
    assert.deepEqual(runs({ workflowScope: 'studio-source-only' }), expected, name);
    assert.deepEqual(runs({ excludeWorkflowScope: 'studio-source-only' }), [], name);
    assert.deepEqual(runs({ workflowScope: 'other' }), [], name);
    assert.deepEqual(runs({ sourceKey: 'github:acme/other' }), [], name);
  }
  const store = createHistoryStore(join(root, 'order.db'));
  for (const runId of ['first', 'second']) {
    store.reserve({ runId, sourceKey: 'github:acme/foo', templateId: runId, language: 'vi', workflowScope: 'a' });
  }
  assert.deepEqual(store.recentRuns({ sourceKey: 'github:acme/foo', sinceMs: now - day }).map(({ runId }) => runId), ['second', 'first']);
});
