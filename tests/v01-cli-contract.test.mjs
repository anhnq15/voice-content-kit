import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { validate } from '../src/contracts/index.mjs';
import { createApp, loadConfig } from '../src/app/index.mjs';
import { sanitizeMessage } from '../src/services/cli-v1.mjs';
import { json, sha256 } from '../src/services/files.mjs';
import { createRequestIndex, computePayloadDigest } from '../src/services/requests.mjs';
import { resolveTemplate, builtInTemplates } from '../src/services/template.mjs';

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
    assert.equal(typeof parsed.data, 'object');
    assert.notEqual(parsed.data, null);
    assert.equal(Array.isArray(parsed.data), false);
  } else {
    assert.ok([2, 3, 4].includes(exitCode), `ok=false must exit 2|3|4, got ${exitCode}`);
    assert.equal('data' in parsed, false);
  }
  return parsed;
}

async function createMockGateway(t, handler) {
  let calls = 0;
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url?.startsWith('/v1/attempts/')) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ detail: 'Attempt not found.' }));
      return;
    }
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

async function createTempProject(t, { baseUrl, tokenEnv = 'TEST_GW_TOKEN' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v01-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configPath = join(root, 'contentkit.yaml');
  await mkdir(join(root, 'inputs'), { recursive: true });
  await writeFile(configPath, stringify({
    schemaVersion: 1,
    ai: {
      active: 'wrapper',
      profiles: {
        wrapper: {
          transport: 'ai-cli-wrapper',
          baseUrl: baseUrl ?? 'http://127.0.0.1:1',
          workspaceId: 'v01-test',
          provider: 'codex',
          tokenEnv,
          stream: false,
        },
      },
    },
  }));
  const inputFile = join(root, 'inputs', 'article.md');
  await writeFile(inputFile, '# Bản tin AI\n\nNội dung bài viết mẫu cho V01.\n');
  return {
    root,
    configPath,
    inputFile,
    runsDir: join(root, 'data', 'runs'),
    env: { [tokenEnv]: 'secret-token-v01-xyz' },
  };
}

test('V01-A01: --json emits single command-result/v1 object, stderr JSONL progress with requestId, and status lookup returns IDs', async (t) => {
  const gw = await createMockGateway(t, async ({ res }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: 'gw-run-a01',
      provider: 'codex',
      text: JSON.stringify(fixturePlan),
    }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });

  const res = await runCli([
    'generate',
    '--config', proj.configPath,
    '--json',
    '--request-id', 'req-01',
    '--correlation-id', 'corr-01',
    '--file', proj.inputFile,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });

  const envelope = assertValidV1Envelope(res.stdout, res.code);
  assert.equal(envelope.ok, true);
  assert.equal(envelope.requestId, 'req-01');
  assert.equal(envelope.data.state, 'completed');
  assert.equal(envelope.data.commandRequestId, 'req-01');
  assert.equal(envelope.data.correlationId, 'corr-01');
  assert.equal(envelope.data.gatewayRunId, 'gw-run-a01');
  assert.ok(envelope.data.runId);
  assert.ok(envelope.data.attemptId);

  // Progress events go strictly to stderr and every event carries req-01.
  const lines = res.stderr.trim().split('\n').filter(Boolean);
  assert.ok(lines.length >= 2, 'expected stderr progress events');
  for (const line of lines) {
    const event = JSON.parse(line);
    assert.equal(event.requestId, 'req-01');
    assert.equal(typeof event.stage, 'string');
    assert.equal(typeof event.at, 'string');
    assert.equal(typeof event.level, 'string');
    if (event.runId) assert.equal(event.runId, envelope.data.runId);
    assert.doesNotMatch(line, /secret-token-v01-xyz/);
    assert.doesNotMatch(line, /Nội dung bài viết mẫu/);
  }

  // status --json --lookup-request-id auto-generates its own envelope requestId and returns saved run metadata.
  const statusRes = await runCli([
    'status',
    '--config', proj.configPath,
    '--json',
    '--lookup-request-id', 'req-01',
  ], { cwd: proj.root, env: proj.env });
  const statusEnv = assertValidV1Envelope(statusRes.stdout, statusRes.code);
  assert.equal(statusEnv.ok, true);
  assert.notEqual(statusEnv.requestId, 'req-01');
  assert.equal(statusEnv.data.runId, envelope.data.runId);
  assert.equal(statusEnv.data.attemptId, envelope.data.attemptId);
  assert.equal(statusEnv.data.gatewayRunId, 'gw-run-a01');
  assert.equal(statusEnv.data.correlationId, 'corr-01');
  assert.equal(statusEnv.data.commandRequestId, 'req-01');

  // status --json mutual exclusion: both or neither -> exit 2.
  const bothRes = await runCli([
    'status', '--config', proj.configPath, '--json',
    '--lookup-request-id', 'req-01', '--run-id', envelope.data.runId,
  ], { cwd: proj.root, env: proj.env });
  const bothEnv = assertValidV1Envelope(bothRes.stdout, bothRes.code);
  assert.equal(bothRes.code, 2);
  assert.equal(bothEnv.ok, false);
  assert.equal(bothEnv.error.code, 'invalid_arguments');

  const neitherRes = await runCli([
    'status', '--config', proj.configPath, '--json',
  ], { cwd: proj.root, env: proj.env });
  const neitherEnv = assertValidV1Envelope(neitherRes.stdout, neitherRes.code);
  assert.equal(neitherRes.code, 2);
  assert.equal(neitherEnv.ok, false);
  assert.equal(neitherEnv.error.code, 'invalid_arguments');
});

test('V01-A02: concurrent same-ID requests create 1 runId and <=1 dispatch; different payload returns exit 3 conflict', async (t) => {
  const gw = await createMockGateway(t, async ({ res }) => {
    await new Promise((r) => setTimeout(r, 80));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: 'gw-run-a02',
      provider: 'codex',
      text: JSON.stringify(fixturePlan),
    }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  const args = [
    'generate',
    '--config', proj.configPath,
    '--json',
    '--request-id', 'req-01',
    '--file', proj.inputFile,
    '--template', 'editorial-vertical',
  ];

  // Fire 2 concurrent CLI processes with identical requestId and payload.
  const [r1, r2] = await Promise.all([
    runCli(args, { cwd: proj.root, env: proj.env }),
    runCli(args, { cwd: proj.root, env: proj.env }),
  ]);

  const e1 = assertValidV1Envelope(r1.stdout, r1.code);
  const e2 = assertValidV1Envelope(r2.stdout, r2.code);
  assert.equal(e1.ok, true);
  assert.equal(e2.ok, true);
  assert.equal(e1.data.runId, e2.data.runId, 'both concurrent callers must share one runId');
  assert.equal(gw.getCalls(), 1, 'gateway must be dispatched at most once');

  const runDirs = (await readdir(proj.runsDir)).filter((name) => !name.startsWith('.'));
  assert.deepEqual(runDirs, [e1.data.runId]);

  // Mutating the source file on disk and re-sending same requestId + same payload still returns the existing run without dispatch.
  await writeFile(proj.inputFile, '# Đã sửa nguồn sau khi nhận\n');
  const r3 = await runCli(args, { cwd: proj.root, env: proj.env });
  const e3 = assertValidV1Envelope(r3.stdout, r3.code);
  assert.equal(e3.ok, true);
  assert.equal(e3.data.runId, e1.data.runId);
  assert.equal(gw.getCalls(), 1);

  // Sending a DIFFERENT payload with the same requestId returns conflict error, exit 3.
  const otherFile = join(proj.root, 'inputs', 'other.md');
  await writeFile(otherFile, '# Bài khác\n');
  const conflictRes = await runCli([
    'generate',
    '--config', proj.configPath,
    '--json',
    '--request-id', 'req-01',
    '--file', otherFile,
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const conflictEnv = assertValidV1Envelope(conflictRes.stdout, conflictRes.code);
  assert.equal(conflictRes.code, 3);
  assert.equal(conflictEnv.ok, false);
  assert.equal(conflictEnv.requestId, 'req-01');
  assert.equal(conflictEnv.error.code, 'conflict');
  assert.equal(conflictEnv.error.retryable, false);
  assert.equal(gw.getCalls(), 1);
});

test('V01-A03: crash after reserving runId (before snapshot and before stdout) recovers same runId via status lookup', async (t) => {
  // Part 1: Crash between reserving requestId->runId and publishing snapshot (no run.json yet).
  const gw1 = await createMockGateway(t, async ({ res }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: 'gw-run-a03-part1',
      provider: 'codex',
      text: JSON.stringify(fixturePlan),
    }));
  });
  const proj1 = await createTempProject(t, { baseUrl: gw1.baseUrl });
  const index = createRequestIndex(proj1.runsDir);
  const reservedRunId = randomUUID();
  const payload = {
    source: { kind: 'file', value: proj1.inputFile },
    language: 'vi',
    template: 'editorial-vertical',
    templatePath: null,
  };
  await index.saveRecord({
    schemaVersion: 1,
    requestId: 'req-01',
    command: 'generate',
    payloadDigest: computePayloadDigest('generate', payload),
    runId: reservedRunId,
    correlationId: 'corr-crash-1',
    state: 'reserved',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  // Lookup before snapshot is ready returns the reserved runId with exit 0.
  const preStatus = await runCli([
    'status', '--config', proj1.configPath, '--json', '--lookup-request-id', 'req-01',
  ], { cwd: proj1.root, env: proj1.env });
  const preEnv = assertValidV1Envelope(preStatus.stdout, preStatus.code);
  assert.equal(preEnv.ok, true);
  assert.equal(preEnv.data.runId, reservedRunId);
  assert.equal(preEnv.data.state, 'reserved');
  assert.equal(preEnv.data.snapshotReady, false);
  assert.equal(preEnv.data.needsReconciliation, true);

  // Continuing with the same requestId prepares into the SAME runId without allocating a second ID.
  const contRes = await runCli([
    'generate', '--config', proj1.configPath, '--json',
    '--request-id', 'req-01', '--correlation-id', 'corr-crash-1',
    '--file', proj1.inputFile, '--template', 'editorial-vertical',
  ], { cwd: proj1.root, env: proj1.env });
  const contEnv = assertValidV1Envelope(contRes.stdout, contRes.code);
  assert.equal(contEnv.ok, true);
  assert.equal(contEnv.data.runId, reservedRunId);
  assert.equal(contEnv.data.state, 'completed');
  const dirs1 = (await readdir(proj1.runsDir)).filter((name) => !name.startsWith('.'));
  assert.deepEqual(dirs1, [reservedRunId]);

  // Part 2: Real SIGKILL of a live CLI process after runId is allocated and before stdout is written.
  let gwRelease;
  const gwGate = new Promise((resolve) => { gwRelease = resolve; });
  let gwHit;
  const gwHitPromise = new Promise((resolve) => { gwHit = resolve; });
  const gw2 = await createMockGateway(t, async ({ res, callIndex }) => {
    if (callIndex === 1) {
      gwHit();
      await gwGate;
      res.destroy();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: 'gw-run-a03-recovered',
      provider: 'codex',
      text: JSON.stringify(fixturePlan),
    }));
  });
  const proj2 = await createTempProject(t, { baseUrl: gw2.baseUrl });

  const child = spawn(process.execPath, [
    cliPath, 'generate', '--config', proj2.configPath, '--json',
    '--request-id', 'req-kill-01', '--file', proj2.inputFile, '--template', 'editorial-vertical',
  ], { cwd: proj2.root, env: { ...process.env, ...proj2.env }, stdio: ['ignore', 'pipe', 'pipe'] });

  let killedRunId;
  let stdoutBeforeKill = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdoutBeforeKill += chunk; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    for (const line of chunk.split('\n').filter(Boolean)) {
      const ev = JSON.parse(line);
      if (ev.stage === 'request.reserved' && ev.runId) killedRunId = ev.runId;
    }
  });

  await gwHitPromise;
  child.kill('SIGKILL');
  await new Promise((resolve) => child.on('close', resolve));
  gwRelease();

  assert.equal(stdoutBeforeKill, '', 'killed process must not have written stdout');
  assert.ok(killedRunId, 'runId must have been emitted on stderr before kill');

  // Fresh CLI process looks up req-kill-01 and gets the exact same runId.
  const afterKillStatus = await runCli([
    'status', '--config', proj2.configPath, '--json', '--lookup-request-id', 'req-kill-01',
  ], { cwd: proj2.root, env: proj2.env });
  const afterKillEnv = assertValidV1Envelope(afterKillStatus.stdout, afterKillStatus.code);
  assert.equal(afterKillEnv.ok, true);
  assert.equal(afterKillEnv.data.runId, killedRunId);
  assert.equal(afterKillEnv.data.needsReconciliation, true);

  // Resuming without --resend-unknown refuses duplicate dispatch (exit 3).
  const blockedResume = await runCli([
    'resume', '--config', proj2.configPath, '--json', '--run-id', killedRunId,
  ], { cwd: proj2.root, env: proj2.env });
  const blockedEnv = assertValidV1Envelope(blockedResume.stdout, blockedResume.code);
  assert.equal(blockedResume.code, 3);
  assert.equal(blockedEnv.ok, false);
  assert.equal(blockedEnv.error.code, 'dispatch_unknown');
  assert.equal(gw2.getCalls(), 1);

  // Explicit --resend-unknown completes the same runId without creating a second run directory.
  const resumed = await runCli([
    'resume', '--config', proj2.configPath, '--json', '--run-id', killedRunId, '--resend-unknown',
  ], { cwd: proj2.root, env: proj2.env });
  const resumedEnv = assertValidV1Envelope(resumed.stdout, resumed.code);
  assert.equal(resumedEnv.ok, true);
  assert.equal(resumedEnv.data.runId, killedRunId);
  assert.equal(resumedEnv.data.state, 'completed');
  assert.equal(resumedEnv.data.gatewayRunId, 'gw-run-a03-recovered');
  const dirs2 = (await readdir(proj2.runsDir)).filter((name) => !name.startsWith('.'));
  assert.deepEqual(dirs2, [killedRunId]);
});

test('V01-A04: legacy run/v1 compatibility and legacy vs V1 CLI regression on status, resume, and bad source', async (t) => {
  const gw = await createMockGateway(t, async ({ res }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: 'gw-resumed-v1',
      provider: 'codex',
      text: JSON.stringify(fixturePlan),
    }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });

  // Construct a genuine legacy run/v1 directory with NO request index and attempts[].requestId storing gateway run ID.
  const legacyRunId = randomUUID();
  const legacyDir = join(proj.runsDir, legacyRunId);
  await mkdir(join(legacyDir, 'template'), { recursive: true });
  const template = await resolveTemplate(join(builtInTemplates, 'editorial-vertical'));
  for (const [name, data] of template.files) {
    const target = join(legacyDir, 'template', name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
  }
  const sourceSnapshot = {
    kind: 'text',
    provenance: { fetchedAt: '2026-12-01T00:00:00.000Z' },
    text: 'Nguồn cũ trước V01',
    sha256: sha256('Nguồn cũ trước V01'),
  };
  await writeFile(join(legacyDir, 'source.json'), json(sourceSnapshot));
  const legacyAttemptId = randomUUID();
  const legacyRun = {
    id: legacyRunId,
    schemaVersion: 1,
    state: 'failed',
    updatedAt: '2026-12-01T00:01:00.000Z',
    sourceHash: sha256(json(sourceSnapshot)),
    templateHash: template.hash,
    template: `${template.manifest.id}@${template.manifest.version}`,
    ai: {
      transport: 'ai-cli-wrapper',
      baseUrl: gw.baseUrl,
      workspaceId: 'v01-test',
      provider: 'codex',
      tokenEnv: 'TEST_GW_TOKEN',
      stream: false,
      timeoutSeconds: 120,
      profileId: 'wrapper',
    },
    generation: { maxPromptChars: 12000, repairAttempts: 0 },
    attempts: [{
      id: legacyAttemptId,
      startedAt: '2026-12-01T00:00:30.000Z',
      state: 'failed',
      requestId: 'gw-legacy-attempt-01',
      code: 'busy',
      promptChars: 100,
      promptBytes: 100,
      omittedSourceChars: 0,
    }],
  };
  await writeFile(join(legacyDir, 'run.json'), json(legacyRun));

  // 1. Legacy status --run-id (no --json) outputs raw run JSON and exit 0.
  const legacyStatus = await runCli([
    'status', '--config', proj.configPath, '--run-id', legacyRunId,
  ], { cwd: proj.root, env: proj.env });
  assert.equal(legacyStatus.code, 0);
  assert.equal(legacyStatus.stderr, '');
  const legacyStatusJson = JSON.parse(legacyStatus.stdout);
  assert.equal(legacyStatusJson.id, legacyRunId);
  assert.equal(legacyStatusJson.schemaVersion, 1);
  assert.equal('ok' in legacyStatusJson, false);

  // 2. V1 status --json --run-id reads legacy run/v1 and maps attempts[].requestId -> gatewayRunId.
  const v1Status = await runCli([
    'status', '--config', proj.configPath, '--json', '--run-id', legacyRunId,
  ], { cwd: proj.root, env: proj.env });
  const v1StatusEnv = assertValidV1Envelope(v1Status.stdout, v1Status.code);
  assert.equal(v1StatusEnv.ok, true);
  assert.equal(v1StatusEnv.data.runId, legacyRunId);
  assert.equal(v1StatusEnv.data.attemptId, legacyAttemptId);
  assert.equal(v1StatusEnv.data.gatewayRunId, 'gw-legacy-attempt-01');

  // 3. Bad source in legacy mode vs V1 mode (never calls Gateway).
  const badLegacy = await runCli([
    'generate', '--config', proj.configPath, '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  assert.equal(badLegacy.code, 1);
  assert.equal(badLegacy.stdout, '');
  assert.equal(badLegacy.stderr, 'Provide exactly one of --text, --topic, --file or --url\n');
  assert.equal(gw.getCalls(), 0);

  const badV1 = await runCli([
    'generate', '--config', proj.configPath, '--json', '--request-id', 'req-bad-01',
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const badV1Env = assertValidV1Envelope(badV1.stdout, badV1.code);
  assert.equal(badV1.code, 2);
  assert.equal(badV1Env.ok, false);
  assert.equal(badV1Env.requestId, 'req-bad-01');
  assert.equal(badV1Env.error.code, 'invalid_arguments');
  assert.equal(gw.getCalls(), 0);

  // 4. Resume legacy run/v1 in legacy mode (no --json) succeeds and outputs raw run JSON.
  const legacyResume = await runCli([
    'resume', '--config', proj.configPath, '--run-id', legacyRunId,
  ], { cwd: proj.root, env: proj.env });
  assert.equal(legacyResume.code, 0);
  const resumedJson = JSON.parse(legacyResume.stdout);
  assert.equal(resumedJson.id, legacyRunId);
  assert.equal(resumedJson.state, 'completed');
  assert.equal(gw.getCalls(), 1);
});

test('V01 extra: --snapshot-id lookup and redaction of secrets/sensitive paths', async (t) => {
  const gw = await createMockGateway(t, async ({ res }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: 'gw-snap-01',
      provider: 'codex',
      text: JSON.stringify(fixturePlan),
    }));
  });
  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });

  // Missing snapshot -> exit 3, snapshot_not_found, zero gateway calls.
  const missingSnap = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-snap-missing', '--snapshot-id', 'snap-404',
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const missingEnv = assertValidV1Envelope(missingSnap.stdout, missingSnap.code);
  assert.equal(missingSnap.code, 3);
  assert.equal(missingEnv.error.code, 'snapshot_not_found');
  assert.equal(gw.getCalls(), 0);

  // Existing snapshot -> succeeds.
  const snapDir = join(proj.root, 'data', 'snapshots');
  await mkdir(snapDir, { recursive: true });
  const snapText = 'Nội dung từ snapshot đã thu thập trước.';
  await writeFile(join(snapDir, 'snap-01.json'), json({
    kind: 'file',
    provenance: { fetchedAt: new Date().toISOString(), name: 'snap-01.md' },
    text: snapText,
    sha256: sha256(snapText),
  }));
  const okSnap = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-snap-01', '--snapshot-id', 'snap-01',
    '--template', 'editorial-vertical',
  ], { cwd: proj.root, env: proj.env });
  const okEnv = assertValidV1Envelope(okSnap.stdout, okSnap.code);
  assert.equal(okEnv.ok, true);
  assert.equal(okEnv.data.state, 'completed');

  // Redaction check.
  const redacted = sanitizeMessage(
    'Failed Bearer tok_123456 at https://alice:pass123@example.com with /Users/demo/.ssh/id_rsa and raw-secret-value',
    { secrets: ['raw-secret-value'] },
  );
  assert.doesNotMatch(redacted, /tok_123456/);
  assert.doesNotMatch(redacted, /pass123/);
  assert.doesNotMatch(redacted, /\.ssh\/id_rsa/);
  assert.doesNotMatch(redacted, /raw-secret-value/);
});

test('V17 draft edits and regeneration preserve the parent and pin its source', async (t) => {
  let lastRequest;
  const gateway = await createMockGateway(t, async ({ res, body }) => {
    lastRequest = body;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ run_id: 'gw-v17', provider: body.provider, text: JSON.stringify(fixturePlan) }));
  });
  const project = await createTempProject(t, { baseUrl: gateway.baseUrl });
  const invoke = async (...args) => {
    const result = await runCli([...args, '--config', project.configPath, '--json'], {
      cwd: project.root, env: project.env,
    });
    return assertValidV1Envelope(result.stdout, result.code);
  };

  const first = await invoke('generate', '--template', 'editorial-vertical', '--file', project.inputFile,
    '--request-id', 'v17-parent');
  assert.equal(first.ok, true, JSON.stringify(first));
  const parentId = first.data.runId;
  const original = await invoke('inspect-content', '--run-id', parentId);
  assert.equal(original.data.capabilities.reviseDraft, true);
  const edit = structuredClone(original.data.plan);
  edit.metadata.title = 'Bản nháp đã sửa';
  const file = join(project.root, 'edited.json');
  await writeFile(file, JSON.stringify(edit));
  const save = () => invoke('revise-draft', '--run-id', parentId, '--request-id', 'v17-edit', '--plan', file);
  const revised = await save();
  assert.equal(revised.ok, true, JSON.stringify(revised));
  assert.notEqual(revised.data.runId, parentId);
  assert.equal(revised.data.lineage.parentRunId, parentId);
  assert.equal((await save()).data.runId, revised.data.runId);
  const edited = await invoke('inspect-content', '--run-id', revised.data.runId);
  assert.equal(edited.data.plan.metadata.title, edit.metadata.title);
  assert.equal(edited.data.parentRunId, parentId);

  edit.metadata.title = 'Nội dung khác';
  await writeFile(file, JSON.stringify(edit));
  assert.equal((await save()).error.code, 'conflict');
  assert.deepEqual((await invoke('inspect-content', '--run-id', parentId)).data, original.data);

  await rm(project.inputFile);
  const regenerate = (...args) => invoke('regenerate-draft', '--run-id', parentId, '--request-id', 'v17-regenerate', ...args);
  const policy = { provider: 'antigravity', workspaceId: 'editorial', model: 'gemini-3-flash-preview' };
  const regenerated = await regenerate('--ai-account-policy', JSON.stringify(policy));
  assert.equal(regenerated.ok, true, JSON.stringify(regenerated));
  assert.equal(lastRequest.provider, policy.provider);
  assert.equal(lastRequest.workspace_id, policy.workspaceId);
  assert.equal(lastRequest.model, policy.model);
  assert.equal(regenerated.data.lineage.parentRunId, parentId);
  assert.notEqual(regenerated.data.runId, parentId);
  const regeneratedContent = await invoke('inspect-content', '--run-id', regenerated.data.runId);
  assert.equal(regeneratedContent.data.source.text, original.data.source.text);
  assert.equal((await regenerate('--ai-account-policy', JSON.stringify(policy))).data.runId,
    regenerated.data.runId);
  assert.equal((await regenerate('--ai-account-policy', JSON.stringify({ ...policy, model: 'gemini-2.5-pro' }))).error.code, 'conflict');
  assert.equal(gateway.getCalls(), 2);
});

test('V17-A05 dry-runs and resumes an interrupted purge of a draft without deleting input or history', async (t) => {
  const gateway = await createMockGateway(t, async ({ res }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ run_id: 'gw-v17-purge', provider: 'codex', text: JSON.stringify(fixturePlan) }));
  });
  const project = await createTempProject(t, { baseUrl: gateway.baseUrl });
  const invoke = async (...args) => {
    const result = await runCli([...args, '--config', project.configPath, '--json'], {
      cwd: project.root, env: project.env,
    });
    return assertValidV1Envelope(result.stdout, result.code);
  };
  const draft = await invoke('generate', '--template', 'editorial-vertical', '--file', project.inputFile,
    '--request-id', 'v17-purge-generate');
  assert.equal(draft.ok, true);
  const { runId } = draft.data;
  const inspected = await invoke('inspect-content', '--run-id', runId);
  assert.equal(inspected.data.capabilities.purgeContent, true);
  const { planSha256 } = inspected.data;
  const purge = (...args) => invoke('purge-content', '--run-id', runId, '--plan-sha256', planSha256, ...args);
  assert.equal((await purge('--dry-run')).data.state, 'ready');
  const inputBefore = await readFile(project.inputFile, 'utf8');

  const app = createApp(await loadConfig(project.configPath));
  await assert.rejects(app.purgeContent({
    runId, planSha256, onAfterFileDeleted: () => { throw new Error('fixture interruption'); },
  }), /fixture interruption/);
  assert.equal((await invoke('inspect-content', '--run-id', runId)).error.code, 'content_unavailable');
  const done = await purge();
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.data.state, 'purged');
  assert.equal(done.data.resumed, true);
  assert.equal((await purge()).data.state, 'purged');
  assert.equal(await readFile(project.inputFile, 'utf8'), inputBefore);
  assert.equal(app.history.getByRunId(runId).status, 'cleaned');
  assert.deepEqual(await readdir(join(project.runsDir, runId)), ['run.json']);
});
