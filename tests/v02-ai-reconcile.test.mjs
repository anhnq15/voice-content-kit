import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { createApp, loadConfig } from '../src/app/index.mjs';
import { validate } from '../src/contracts/index.mjs';

const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const fixturePlan = JSON.parse(await readFile(new URL('../fixtures/m0/slide/plan.json', import.meta.url), 'utf8'));
const validPlanText = JSON.stringify(fixturePlan);
const utf8 = new TextEncoder();

const frame = (event, data) => `event: ${event}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`;
const request = {
  template: 'editorial-vertical',
  language: 'vi',
  source: { kind: 'text', value: 'Nội dung kiểm thử đối soát V02.' },
};

function sseResponse(text) {
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(utf8.encode(text));
      controller.close();
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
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

async function makeDualProviderProject(t, {
  baseUrl = 'http://fixture.invalid',
  stream = true,
  timeoutSeconds = 30,
  reconcile = { busyRetries: 0, busyRetryDelayMs: 5, lookupPollAttempts: 2, lookupPollIntervalMs: 5, lookupTimeoutSeconds: 2 },
  failoverAllowlist,
  extraProfiles,
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v02-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configPath = join(root, 'contentkit.yaml');
  const profiles = extraProfiles ?? {
    codex: {
      transport: 'ai-cli-wrapper',
      baseUrl,
      workspaceId: 'v02-ws',
      provider: 'codex',
      tokenEnv: 'TEST_V02_TOKEN',
      timeoutSeconds,
      stream,
    },
    antigravity: {
      transport: 'ai-cli-wrapper',
      baseUrl,
      workspaceId: 'v02-ws',
      provider: 'antigravity',
      tokenEnv: 'TEST_V02_TOKEN',
      timeoutSeconds,
      stream,
    },
  };
  await writeFile(configPath, stringify({
    schemaVersion: 1,
    ai: {
      active: Object.keys(profiles)[0],
      strategy: 'fixed',
      order: Object.keys(profiles),
      ...(failoverAllowlist ? { failoverAllowlist } : {}),
      reconcile,
      profiles,
    },
  }));
  const env = { TEST_V02_TOKEN: 'v02-secret-token' };
  const config = await loadConfig(configPath, { cwd: root, env });
  return { root, configPath, config, env };
}

test('V02-A01: disconnect before and after run.started keeps 1 dispatch, reconciles by saved attemptId, and never calls provider 2', async (t) => {
  // Run 1: Disconnect BEFORE run.started (Gateway records not_dispatched/client_disconnected).
  {
    const { config } = await makeDualProviderProject(t, { stream: true });
    const dispatches = [];
    const lookups = [];
    let preDispatchRunOnDisk = null;

    const app = createApp(config, {
      fetch: async (url, init) => {
        const href = String(url);
        if (init.method === 'GET' && href.includes('/v1/attempts/')) {
          lookups.push({ url: href, auth: init.headers.Authorization });
          return Response.json({
            run_id: 'gw-before-1',
            attempt_id: dispatches[0].attemptId,
            workspace_id: 'v02-ws',
            provider: 'codex',
            state: 'not_dispatched',
            error_code: 'client_disconnected',
            outcome_confirmed: true,
          }, { status: 200 });
        }
        const body = JSON.parse(init.body);
        const attemptId = init.headers['X-Attempt-Id'];
        const correlationId = init.headers['X-Correlation-Id'];
        dispatches.push({ provider: body.provider, attemptId, correlationId, auth: init.headers.Authorization });
        // Verify attemptId and prompt metadata were persisted to run.json BEFORE POST /v1/runs was sent.
        const runFile = join(config.paths.runsDir, correlationId, 'run.json');
        preDispatchRunOnDisk = JSON.parse(await readFile(runFile, 'utf8'));
        throw new Error('socket hang up before run.started');
      },
    });

    let runId;
    await assert.rejects(app.generate(request), (error) => {
      runId = error.runId;
      return error.uncertain === true;
    });

    assert.equal(dispatches.length, 1);
    assert.equal(dispatches[0].provider, 'codex');
    assert.ok(dispatches[0].attemptId);
    assert.equal(dispatches[0].correlationId, runId, 'standalone run must default X-Correlation-Id to runId');
    assert.equal(preDispatchRunOnDisk.attempts.length, 1);
    assert.equal(preDispatchRunOnDisk.attempts[0].id, dispatches[0].attemptId);
    assert.equal(preDispatchRunOnDisk.attempts[0].state, 'dispatching');
    assert.ok(preDispatchRunOnDisk.attempts[0].promptChars > 0);
    assert.ok(preDispatchRunOnDisk.attempts[0].promptBytes > 0);

    assert.equal(lookups.length, 1);
    assert.equal(lookups[0].auth, 'Bearer v02-secret-token');
    assert.match(lookups[0].url, new RegExp(`/v1/attempts/${dispatches[0].attemptId}\\?workspace_id=v02-ws$`));

    const saved = await app.status(runId);
    assert.equal(saved.state, 'dispatch_unknown');
    assert.equal(saved.gatewayRunId, 'gw-before-1');
    assert.equal(saved.attempts.length, 1);
    assert.equal(dispatches.filter((d) => d.provider === 'antigravity').length, 0);
  }

  // Run 2: Disconnect AFTER run.started (Gateway still running across lookup polls -> reconcile_pending).
  {
    const { config } = await makeDualProviderProject(t, {
      stream: true,
      reconcile: { busyRetries: 0, busyRetryDelayMs: 5, lookupPollAttempts: 2, lookupPollIntervalMs: 5, lookupTimeoutSeconds: 2 },
    });
    const dispatches = [];
    const lookups = [];

    const app = createApp(config, {
      fetch: async (url, init) => {
        const href = String(url);
        if (init.method === 'GET' && href.includes('/v1/attempts/')) {
          lookups.push({ url: href, auth: init.headers.Authorization });
          return Response.json({
            run_id: 'gw-after-1',
            attempt_id: dispatches[0].attemptId,
            workspace_id: 'v02-ws',
            provider: 'codex',
            state: 'running',
            error_code: null,
            outcome_confirmed: false,
            correlation_id: 'corr-after-01',
          }, { status: 200 });
        }
        const body = JSON.parse(init.body);
        dispatches.push({
          provider: body.provider,
          attemptId: init.headers['X-Attempt-Id'],
          correlationId: init.headers['X-Correlation-Id'],
        });
        // Emit run.started then drop stream before run.completed.
        return sseResponse(frame('run.started', { run_id: 'gw-after-1', provider: 'codex' }));
      },
    });

    let runId;
    await assert.rejects(app.generate(request, { correlationId: 'corr-after-01' }), (error) => {
      runId = error.runId;
      return error.code === 'reconcile_pending' && error.uncertain === true;
    });

    assert.equal(dispatches.length, 1);
    assert.equal(dispatches[0].provider, 'codex');
    assert.equal(dispatches[0].correlationId, 'corr-after-01');
    assert.equal(dispatches.filter((d) => d.provider === 'antigravity').length, 0);
    // Initial lookup + 2 poll attempts = 3 lookups, all using the exact persisted attemptId.
    assert.equal(lookups.length, 3);
    for (const lookup of lookups) {
      assert.match(lookup.url, new RegExp(`/v1/attempts/${dispatches[0].attemptId}\\?workspace_id=v02-ws$`));
    }

    const saved = await app.status(runId);
    assert.equal(saved.state, 'dispatch_unknown');
    assert.equal(saved.gatewayRunId, 'gw-after-1');
    assert.equal(saved.attempts[0].code, 'reconcile_pending');
    assert.equal(saved.attempts[0].gatewayState, 'running');
  }
});

test('V02-A02: busy retries with same attemptId, 503 binary_missing fails over with new attemptId, and 200/202 X-Attempt-Replay JSON parses on stream:true', async (t) => {
  // Part A: Confirmed busy retries with SAME attemptId and only 1 spawn when slot opens.
  {
    const { config } = await makeDualProviderProject(t, {
      stream: true,
      reconcile: { busyRetries: 2, busyRetryDelayMs: 5, lookupPollAttempts: 2, lookupPollIntervalMs: 5, lookupTimeoutSeconds: 2 },
    });
    const seen = [];
    let spawns = 0;
    const app = createApp(config, {
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        seen.push({ provider: body.provider, attemptId: init.headers['X-Attempt-Id'] });
        if (seen.length === 1) {
          return sseResponse(frame('error', { run_id: 'gw-busy-1', code: 'busy', message: 'All slots in use' }));
        }
        spawns++;
        return sseResponse(
          frame('run.started', { run_id: 'gw-busy-2', provider: 'codex' })
          + frame('text.delta', { text: validPlanText })
          + frame('run.completed', { run_id: 'gw-busy-2' }),
        );
      },
    });
    const run = await app.generate(request);
    assert.equal(run.state, 'completed');
    assert.equal(seen.length, 2);
    assert.equal(seen[0].provider, 'codex');
    assert.equal(seen[1].provider, 'codex');
    assert.equal(seen[0].attemptId, seen[1].attemptId, 'busy retry must reuse the SAME attemptId');
    assert.equal(spawns, 1);
    assert.equal(run.attempts.length, 1);
    assert.equal(run.attempts[0].retryCount, 1);
  }

  // Part B: 503 binary_missing (not_dispatched) fails over to provider 2 with NEW attemptId.
  {
    const { config } = await makeDualProviderProject(t, { stream: false });
    const seen = [];
    const app = createApp(config, {
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        seen.push({ provider: body.provider, attemptId: init.headers['X-Attempt-Id'] });
        if (body.provider === 'codex') {
          return Response.json({ detail: { code: 'binary_missing', message: 'Run ai-cli-wrapper doctor.' } }, { status: 503 });
        }
        return Response.json({ run_id: 'gw-anti-1', provider: 'antigravity', text: validPlanText }, { status: 200 });
      },
    });
    const run = await app.generate(request);
    assert.equal(run.state, 'completed');
    assert.equal(seen.length, 2);
    assert.equal(seen[0].provider, 'codex');
    assert.equal(seen[1].provider, 'antigravity');
    assert.notEqual(seen[0].attemptId, seen[1].attemptId, 'failover must allocate a NEW attemptId');
    assert.equal(run.attempts[0].code, 'binary_missing');
    assert.equal(run.attempts[1].state, 'completed');
  }

  // Part C: HTTP 200 X-Attempt-Replay: true JSON on stream: true parses cleanly and commits plan.
  {
    const { config } = await makeDualProviderProject(t, { stream: true });
    const app = createApp(config, {
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        assert.equal(body.stream, true);
        return new Response(JSON.stringify({
          run_id: 'gw-replay-200',
          attempt_id: init.headers['X-Attempt-Id'],
          workspace_id: 'v02-ws',
          provider: 'codex',
          state: 'completed',
          error_code: null,
          outcome_confirmed: true,
          text: validPlanText,
        }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-Attempt-Replay': 'true',
          },
        });
      },
    });
    const run = await app.generate(request);
    assert.equal(run.state, 'completed');
    assert.equal(run.gatewayRunId, 'gw-replay-200');
    assert.equal(run.attempts[0].gatewayState, 'completed');
  }

  // Part D: HTTP 202 X-Attempt-Replay: true JSON (running) on stream: true polls lookup and commits when completed.
  {
    const { config } = await makeDualProviderProject(t, {
      stream: true,
      reconcile: { busyRetries: 0, busyRetryDelayMs: 5, lookupPollAttempts: 3, lookupPollIntervalMs: 5, lookupTimeoutSeconds: 2 },
    });
    let pollCount = 0;
    const app = createApp(config, {
      fetch: async (url, init) => {
        if (init.method === 'GET' && String(url).includes('/v1/attempts/')) {
          pollCount++;
          if (pollCount === 1) {
            return Response.json({
              run_id: 'gw-replay-202',
              attempt_id: 'unused',
              workspace_id: 'v02-ws',
              provider: 'codex',
              state: 'running',
              error_code: null,
              outcome_confirmed: false,
            }, { status: 200 });
          }
          return Response.json({
            run_id: 'gw-replay-202',
            attempt_id: 'unused',
            workspace_id: 'v02-ws',
            provider: 'codex',
            state: 'completed',
            error_code: null,
            outcome_confirmed: true,
            text: validPlanText,
          }, { status: 200 });
        }
        return new Response(JSON.stringify({
          run_id: 'gw-replay-202',
          attempt_id: init.headers['X-Attempt-Id'],
          workspace_id: 'v02-ws',
          provider: 'codex',
          state: 'accepted',
          error_code: null,
          outcome_confirmed: false,
        }), {
          status: 202,
          headers: {
            'Content-Type': 'application/json',
            'X-Attempt-Replay': 'true',
          },
        });
      },
    });
    const run = await app.generate(request);
    assert.equal(run.state, 'completed');
    assert.equal(pollCount, 2);
    assert.equal(run.gatewayRunId, 'gw-replay-202');
  }
});

test('V02-A03: confirmed allowlisted terminal errors fail over to provider 2 with new attemptId and single commit', async (t) => {
  for (const failureMode of ['provider_failed', 'empty_output', 'usage_limit_exceeded']) {
    const { config } = await makeDualProviderProject(t, { stream: false });
    const seen = [];
    const app = createApp(config, {
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        seen.push({ provider: body.provider, attemptId: init.headers['X-Attempt-Id'] });
        if (body.provider === 'codex') {
          const status = failureMode === 'usage_limit_exceeded' ? 429 : 502;
          return Response.json({ detail: { code: failureMode, message: 'failed' } }, { status });
        }
        return Response.json({ run_id: `gw-ok-${failureMode}`, provider: 'antigravity', text: validPlanText }, { status: 200 });
      },
    });
    const run = await app.generate(request);
    assert.equal(run.state, 'completed');
    assert.equal(seen.length, 2);
    assert.equal(seen[0].provider, 'codex');
    assert.equal(seen[1].provider, 'antigravity');
    assert.notEqual(seen[0].attemptId, seen[1].attemptId);
    assert.equal(run.attempts.length, 2);
    assert.equal(run.attempts[0].code, failureMode);
    assert.equal(run.attempts[0].state, 'failed');
    assert.equal(run.attempts[1].state, 'completed');
    const commit = JSON.parse(await readFile(join(config.paths.runsDir, run.id, 'generation', 'commit.json'), 'utf8'));
    assert.equal(commit.attemptId, run.attempts[1].id);
  }
});

test('V02-A04: dispatch_unknown with completed lookup missing payload blocks regular resume and logs operator audit on resume --resend-unknown', async (t) => {
  const dispatches = [];
  const lookups = [];
  let runJsonBeforeSecondPost = null;

  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url?.startsWith('/v1/attempts/')) {
      lookups.push({ url: req.url, auth: req.headers.authorization });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        run_id: 'gw-completed-no-body',
        attempt_id: dispatches[0].attemptId,
        workspace_id: 'v02-ws',
        provider: 'codex',
        state: 'completed',
        error_code: null,
        outcome_confirmed: true,
      }));
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    dispatches.push({
      provider: parsed.provider,
      attemptId: req.headers['x-attempt-id'],
      correlationId: req.headers['x-correlation-id'],
    });
    if (dispatches.length === 1) {
      res.destroy();
      return;
    }
    // On second POST (after --resend-unknown), read run.json to prove operator decision was persisted BEFORE dispatch.
    const runFile = join(proj.root, 'data', 'runs', firstRunId, 'run.json');
    runJsonBeforeSecondPost = JSON.parse(await readFile(runFile, 'utf8'));
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: 'gw-resent-ok',
      provider: parsed.provider,
      text: validPlanText,
    }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const proj = await makeDualProviderProject(t, {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    stream: false,
  });

  // Step 1: Initial generate disconnects -> lookup returns completed without payload -> dispatch_unknown.
  const genRes = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-v02-a04', '--correlation-id', 'corr-a04',
    '--template', 'editorial-vertical', '--text', 'Nội dung V02-A04',
  ], { cwd: proj.root, env: proj.env });
  const genEnv = JSON.parse(genRes.stdout);
  validate('command-result/v1', genEnv);
  assert.equal(genRes.code, 3);
  assert.equal(genEnv.ok, false);
  assert.equal(genEnv.error.code, 'completed_payload_missing');
  assert.equal(genEnv.error.retryable, false);
  assert.equal(dispatches.length, 1);

  const statusRes = await runCli([
    'status', '--config', proj.configPath, '--json', '--lookup-request-id', 'req-v02-a04',
  ], { cwd: proj.root, env: proj.env });
  const statusEnv = JSON.parse(statusRes.stdout);
  const firstRunId = statusEnv.data.runId;
  assert.equal(statusEnv.data.state, 'dispatch_unknown');
  assert.equal(statusEnv.data.gatewayRunId, 'gw-completed-no-body');
  assert.equal(statusEnv.data.gatewayState, 'completed');

  // Step 2: Regular resume does lookup and MUST NOT issue a new POST /v1/runs.
  const regularResume = await runCli([
    'resume', '--config', proj.configPath, '--json', '--run-id', firstRunId,
  ], { cwd: proj.root, env: proj.env });
  const regularEnv = JSON.parse(regularResume.stdout);
  validate('command-result/v1', regularEnv);
  assert.equal(regularResume.code, 3);
  assert.equal(regularEnv.ok, false);
  assert.equal(regularEnv.error.code, 'completed_payload_missing');
  assert.equal(dispatches.length, 1, 'regular resume must never dispatch a new attempt');
  assert.ok(lookups.length >= 2);

  // Step 3: resume --resend-unknown records operator decision audit BEFORE sending 1 new attemptId.
  const forcedResume = await runCli([
    'resume', '--config', proj.configPath, '--json', '--run-id', firstRunId, '--resend-unknown',
  ], { cwd: proj.root, env: proj.env });
  const forcedEnv = JSON.parse(forcedResume.stdout);
  validate('command-result/v1', forcedEnv);
  assert.equal(forcedResume.code, 0);
  assert.equal(forcedEnv.ok, true);
  assert.equal(forcedEnv.data.state, 'completed');
  assert.equal(dispatches.length, 2);
  assert.notEqual(dispatches[0].attemptId, dispatches[1].attemptId);

  assert.ok(Array.isArray(runJsonBeforeSecondPost.operatorDecisions));
  assert.equal(runJsonBeforeSecondPost.operatorDecisions.length, 1);
  assert.equal(runJsonBeforeSecondPost.operatorDecisions[0].action, 'resend_unknown');
  assert.equal(runJsonBeforeSecondPost.operatorDecisions[0].previousAttemptId, dispatches[0].attemptId);
  assert.equal(forcedEnv.data.run.attempts[1].resentFromAttemptId, dispatches[0].attemptId);
});

test('V02-A05: post-spawn timeout enters dispatch_unknown and auth/schema errors stop at config; neither fails over', async (t) => {
  // Turn 1: Post-spawn timeout (Gateway returns 504 timeout after spawn, or client deadline exceeded after run.started).
  {
    const { config } = await makeDualProviderProject(t, { stream: true, timeoutSeconds: 0.08 });
    const dispatches = [];
    const app = createApp(config, {
      fetch: async (url, init) => {
        if (init.method === 'GET' && String(url).includes('/v1/attempts/')) {
          return Response.json({
            run_id: 'gw-timeout-1',
            attempt_id: dispatches[0].attemptId,
            workspace_id: 'v02-ws',
            provider: 'codex',
            state: 'timeout',
            error_code: 'timeout',
            outcome_confirmed: true,
          }, { status: 200 });
        }
        const body = JSON.parse(init.body);
        dispatches.push(body.provider);
        // Send run.started then hang until timeout.
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(utf8.encode(frame('run.started', { run_id: 'gw-timeout-1', provider: 'codex' })));
            init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true });
          },
        }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      },
    });

    let runId;
    await assert.rejects(app.generate(request), (error) => {
      runId = error.runId;
      return error.code === 'timeout';
    });
    assert.deepEqual(dispatches, ['codex'], 'timeout must NOT failover to second provider');
    const saved = await app.status(runId);
    assert.equal(saved.state, 'dispatch_unknown');
    assert.equal(saved.gatewayRunId, 'gw-timeout-1');
  }

  // Turn 2: Auth (401), Forbidden (403), Schema (422) -> stop immediately in failed, zero failover.
  for (const status of [401, 403, 422]) {
    const { config } = await makeDualProviderProject(t, { stream: false });
    const dispatches = [];
    const app = createApp(config, {
      fetch: async (_url, init) => {
        dispatches.push(JSON.parse(init.body).provider);
        return Response.json({ detail: 'config or auth error' }, { status });
      },
    });

    let runId;
    await assert.rejects(app.generate(request), (error) => {
      runId = error.runId;
      return error.code === `http_${status}` && error.uncertain === false;
    });
    assert.deepEqual(dispatches, ['codex'], `HTTP ${status} must NOT failover to second provider`);
    const saved = await app.status(runId);
    assert.equal(saved.state, 'failed');
    assert.equal(saved.attempts[0].code, `http_${status}`);
  }
});

test('V02 legacy transport compatibility: chat-completions omits G02 headers and holds dispatch_unknown without lookup or auto-failover', async (t) => {
  const { config } = await makeDualProviderProject(t, {
    extraProfiles: {
      legacy1: {
        transport: 'chat-completions',
        baseUrl: 'http://fixture.invalid/legacy',
        model: 'gpt-legacy-1',
        projectRef: 'proj-1',
        timeoutSeconds: 30,
        stream: false,
      },
      legacy2: {
        transport: 'chat-completions',
        baseUrl: 'http://fixture.invalid/legacy',
        model: 'gpt-legacy-2',
        projectRef: 'proj-2',
        timeoutSeconds: 30,
        stream: false,
      },
    },
  });

  const calls = [];
  const app = createApp(config, {
    fetch: async (url, init) => {
      calls.push({ url: String(url), method: init.method, headers: init.headers });
      assert.equal('X-Attempt-Id' in init.headers, false, 'legacy transport must not receive X-Attempt-Id');
      assert.equal('X-Correlation-Id' in init.headers, false, 'legacy transport must not receive X-Correlation-Id');
      throw new Error('legacy connection dropped');
    },
  });

  let runId;
  await assert.rejects(app.generate(request, { correlationId: 'corr-legacy' }), (error) => {
    runId = error.runId;
    return error.uncertain === true;
  });

  assert.equal(calls.length, 1, 'legacy transport must not call lookup or failover');
  const saved = await app.status(runId);
  assert.equal(saved.state, 'dispatch_unknown');
  await assert.rejects(app.resume(runId), /resend-unknown/);
  assert.equal(calls.length, 1, 'regular resume on legacy dispatch_unknown must not auto-retry');
});

test('Workspace timeout follows the selected project with an HTTP grace period', async () => {
  const { workspaceWaitSeconds } = await import('../src/adapters/ai.mjs');
  const profile = { workspaceId: 'content-generation', baseUrl: 'http://localhost', timeoutSeconds: 150 };
  const lookup = async (url, options) => {
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    const workspaceId = new URL(url).searchParams.get('workspaceId');
    return Response.json({ schemaVersion: 1, workspaceId, timeoutSeconds: workspaceId === 'other' ? 240 : 600 });
  };
  assert.equal(await workspaceWaitSeconds(lookup, profile), 660);
  assert.equal(await workspaceWaitSeconds(lookup, { ...profile, workspaceId: 'other' }), 300);
  assert.equal(await workspaceWaitSeconds(async () => new Response(null, { status: 404 }), profile), 150);
  assert.equal(await workspaceWaitSeconds(async () => Response.json({
    schemaVersion: 1, workspaceId: 'other', timeoutSeconds: 900,
  }), profile), 150);
});

test('requestWithoutHeaderTimeout handles JSON, non-redirect, and AbortSignal', async () => {
  const http = await import('node:http');
  const { readResponse, requestWithoutHeaderTimeout } = await import('../src/adapters/http.mjs');
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/ok' });
      return res.end();
    }
    if (req.url === '/slow') {
      return; // intentionally hang until aborted
    }
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, echo: Buffer.concat(chunks).toString('utf8') }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const res = await requestWithoutHeaderTimeout(`${base}/ok`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"x":1}',
    });
    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(await readResponse(res.body, 4096)), { ok: true, echo: '{"x":1}' });

    const redir = await requestWithoutHeaderTimeout(`${base}/redirect`, { method: 'POST', body: '' });
    assert.equal(redir.ok, false);
    assert.equal(redir.status, 302);
    await redir.body.cancel();

    await assert.rejects(
      requestWithoutHeaderTimeout(`${base}/slow`, { method: 'POST', body: '', signal: AbortSignal.timeout(80) }),
      err => err?.name === 'TimeoutError' || err?.name === 'AbortError',
    );
  } finally {
    server.close();
  }
});

test('Studio only requests agent mode for generation on a workspace advertising it', async (t) => {
  const { createGateway } = await import('../src/adapters/ai.mjs');
  const saved = process.env.CONTENTKIT_WORKSPACE_TIMEOUT;
  const agentWorkspace = process.env.CONTENTKIT_AGENT_WORKSPACE;
  t.after(() => {
    if (agentWorkspace === undefined) delete process.env.CONTENTKIT_AGENT_WORKSPACE;
    else process.env.CONTENTKIT_AGENT_WORKSPACE = agentWorkspace;
    if (saved === undefined) delete process.env.CONTENTKIT_WORKSPACE_TIMEOUT;
    else process.env.CONTENTKIT_WORKSPACE_TIMEOUT = saved;
  });
  process.env.CONTENTKIT_WORKSPACE_TIMEOUT = '1';
  const profile = { baseUrl: 'http://localhost', transport: 'ai-cli-wrapper', stream: false,
    provider: 'antigravity', workspaceId: 'content-generation', timeoutSeconds: 150 };
  let settings = { schemaVersion: 1, workspaceId: profile.workspaceId, timeoutSeconds: 120, allowAgent: true };
  const sent = [];
  const gateway = createGateway(async (url, init) => {
    if (init.method === 'GET') return Response.json(settings);
    sent.push(JSON.parse(init.body).policy);
    return Response.json({ run_id: 'run-1', provider: profile.provider, text: 'ok' });
  });
  const call = { prompt: 'script', profile, attemptId: 'attempt-1' };
  process.env.CONTENTKIT_AGENT_WORKSPACE = 'other';
  await gateway(call);
  process.env.CONTENTKIT_AGENT_WORKSPACE = 'content-generation';
  await gateway(call);
  await gateway({ ...call, policy: 'read_only' });
  await gateway({ ...call, policy: 'research' });
  settings.allowAgent = 'true';
  await gateway(call);
  settings = { ...settings, allowAgent: true, workspaceId: 'other' };
  await gateway(call);
  assert.deepEqual(sent, [undefined, 'agent', 'read_only', 'research', undefined, undefined]);
});
