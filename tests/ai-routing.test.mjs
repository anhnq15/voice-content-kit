import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp, loadConfig } from '../src/app/index.mjs';
import { doctor } from '../src/app/doctor.mjs';

const validPlan = JSON.stringify({
  schemaVersion: 1,
  language: 'vi',
  narration: { language: 'vi' },
  metadata: {
    title: 'Test video',
    description: 'Short test summary for routing test.',
    hashtags: ['#Test'],
  },
  scenes: [
    { id: 's1', narration: 'Xin chào đây là bài kiểm tra luồng AI.', layout: { kind: 'title', heading: 'Mở đầu' } },
    { id: 's2', narration: 'Hệ thống tự động xoay vòng hai nhà cung cấp.', layout: { kind: 'bullets', heading: 'Nội dung', items: ['Xoay vòng', 'Tự failover'] } },
  ],
});

async function makeWorkspace(extraAi = '') {
  const dir = await mkdtemp(join(tmpdir(), 'contentkit-routing-'));
  const configPath = join(dir, 'contentkit.yaml');
  await writeFile(configPath, `schemaVersion: 1
ai:
  active: codex
  ${extraAi}
  profiles:
    codex:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: content-generation
      provider: codex
      tokenEnv: CONTENT_AI_TOKEN
      timeoutSeconds: 30
      stream: false
    antigravity:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: content-generation
      provider: antigravity
      tokenEnv: CONTENT_AI_TOKEN
      timeoutSeconds: 30
      stream: false
`);
  return { dir, configPath };
}

test('round-robin rotates providers across consecutive runs and fails over on provider errors', async () => {
  const { dir, configPath } = await makeWorkspace('strategy: round-robin\n  order: [codex, antigravity]');
  try {
    const config = await loadConfig(configPath, { cwd: dir, env: { CONTENT_AI_TOKEN: 'secret-token' } });
    const seen = [];
    let failProvider = null;
    const app = createApp(config, {
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        seen.push(body.provider);
        if (body.provider === failProvider) {
          return new Response(JSON.stringify({ detail: { code: 'provider_failed' } }), {
            status: 502, headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ run_id: `req-${seen.length}`, provider: body.provider, text: validPlan }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      },
    });

    const makeRequest = (n) => ({
      template: 'editorial-vertical',
      language: 'vi',
      source: { kind: 'text', value: `Nội dung mẫu số ${n} để thử xoay vòng provider.` },
    });

    // Run 1 -> codex, Run 2 -> antigravity, Run 3 -> codex
    const r1 = await app.generate(makeRequest(1));
    const r2 = await app.generate(makeRequest(2));
    const r3 = await app.generate(makeRequest(3));
    assert.deepEqual(seen, ['codex', 'antigravity', 'codex']);
    assert.equal(r1.attempts.at(-1).provider, 'codex');
    assert.equal(r2.attempts.at(-1).provider, 'antigravity');
    assert.equal(r3.attempts.at(-1).provider, 'codex');

    // Run 4 starts with antigravity; simulate antigravity failing -> auto failover to codex
    seen.length = 0;
    failProvider = 'antigravity';
    const r4 = await app.generate(makeRequest(4));
    assert.deepEqual(seen, ['antigravity', 'codex']);
    assert.equal(r4.state, 'completed');
    assert.equal(r4.attempts.length, 2);
    assert.equal(r4.attempts[0].provider, 'antigravity');
    assert.equal(r4.attempts[0].state, 'failed');
    assert.equal(r4.attempts[0].code, 'provider_failed');
    assert.equal(r4.attempts[1].provider, 'codex');
    assert.equal(r4.attempts[1].state, 'completed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('CONTENTKIT_AI_PROFILE pins to one profile and doctor passes when at least one provider is ready', async () => {
  const { dir, configPath } = await makeWorkspace('strategy: round-robin\n  order: [codex, antigravity]');
  try {
    const pinned = await loadConfig(configPath, {
      cwd: dir,
      env: { CONTENT_AI_TOKEN: 'secret-token', CONTENTKIT_AI_PROFILE: 'antigravity' },
    });
    assert.equal(pinned.aiRouting.strategy, 'fixed');
    assert.deepEqual(pinned.aiRouting.candidates.map((c) => c.profileId), ['antigravity']);

    const config = await loadConfig(configPath, { cwd: dir, env: { CONTENT_AI_TOKEN: 'secret-token' } });
    const report = await doctor(config, async () => new Response(JSON.stringify({
      entries: [
        { workspace_id: 'content-generation', provider: 'codex', status: 'ready' },
        { workspace_id: 'content-generation', provider: 'antigravity', status: 'unavailable' },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const gw = report.checks.find((c) => c.name === 'gateway');
    assert.equal(gw.state, 'ok');
    assert.match(gw.detail, /round-robin/);
    assert.match(gw.detail, /codex: ok/);
    assert.match(gw.detail, /antigravity:/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('account policy is pinned through an uncertain dispatch and reconciled by attempt ID', async (t) => {
  const { dir, configPath } = await makeWorkspace();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = await loadConfig(configPath, { cwd: dir, env: { CONTENT_AI_TOKEN: 'fixture-token' } });
  const accountPolicy = { profileId: 'codex', strategy: 'round-robin', accountIds: ['codex-one', 'codex-two'] };
  const runId = 'd55d8cf2-eed1-4250-9886-ba09f7ac3ec0';
  let attemptId;
  let dispatches = 0;
  let completed = false;
  const fetchAccount = async (url, init) => {
    if (init.method === 'POST') {
      dispatches++;
      const body = JSON.parse(init.body);
      assert.equal(body.provider, 'codex');
      assert.deepEqual(body.account_policy, { strategy: 'round-robin', account_ids: accountPolicy.accountIds });
      attemptId = init.headers['X-Attempt-Id'];
      throw new Error('Fixture lost response');
    }
    assert.equal(new URL(url).pathname, '/v1/attempts/' + attemptId);
    return Response.json({
      attempt_id: attemptId, run_id: 'gateway-run', workspace_id: 'content-generation', provider: 'codex',
      account_id: 'codex-two', state: completed ? 'completed' : 'running', outcome_confirmed: completed,
      ...(completed && { text: validPlan }),
    });
  };
  const app = createApp(config, { fetch: fetchAccount });
  const request = { template: 'editorial-vertical', language: 'vi', source: { kind: 'text', value: 'Phiên bản nghiên cứu để kiểm tài khoản AI.' } };
  await assert.rejects(app.generate(request, { runId, aiAccountPolicy: accountPolicy }));
  assert.equal((await app.status(runId)).state, 'dispatch_unknown');
  completed = true;
  config.aiProfiles.codex.accountPolicy = { strategy: 'fixed', accountIds: ['codex-one'] };
  const resumed = await createApp(config, { fetch: fetchAccount }).resume(runId);
  assert.equal(resumed.state, 'completed');
  assert.equal(resumed.attempts[0].accountId, 'codex-two');
  assert.equal(dispatches, 1);
});

for (const errorCode of ['account_disabled', 'account_not_found']) {
  test(`a not_dispatched record with ${errorCode} stays held for --resend-unknown under an account policy`, async (t) => {
    const { dir, configPath } = await makeWorkspace();
    t.after(() => rm(dir, { recursive: true, force: true }));
    const config = await loadConfig(configPath, { cwd: dir, env: { CONTENT_AI_TOKEN: 'fixture-token' } });
    const aiAccountPolicy = {
      strategy: 'priority', workspaceId: 'content-generation',
      targets: [{ accountId: 'codex-first', provider: 'codex' }, { accountId: 'codex-second', provider: 'codex' }],
    };
    const runId = 'b1b1b1b1-eed1-4250-9886-ba09f7ac3ec0';
    const accounts = [];
    let attemptId;
    const app = createApp(config, { fetch: async (_url, init) => {
      if (init.method === 'POST') {
        accounts.push(JSON.parse(init.body).account_id);
        attemptId = init.headers['X-Attempt-Id'];
        throw new Error('Fixture lost response');
      }
      return Response.json({
        attempt_id: attemptId, workspace_id: 'content-generation', provider: 'codex', account_id: 'codex-first',
        state: 'not_dispatched', error_code: errorCode, outcome_confirmed: true,
      });
    } });
    const request = { template: 'editorial-vertical', language: 'vi', source: { kind: 'text', value: 'Giữ lượt chờ đối soát.' } };
    await assert.rejects(app.generate(request, { runId, aiAccountPolicy }), { code: 'response_lost' });
    assert.deepEqual(accounts, ['codex-first']);
    await assert.rejects(app.resume(runId), { code: errorCode });
    assert.deepEqual(accounts, ['codex-first']);
    assert.equal((await app.status(runId)).state, 'dispatch_unknown');
  });
}

test('Studio selects provider, model and workspace without a matching Voice Kit profile', async (t) => {
  const { dir, configPath } = await makeWorkspace();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = await loadConfig(configPath, { cwd: dir, env: { CONTENT_AI_TOKEN: 'fixture-token' } });
  delete config.aiProfiles.antigravity;
  const policy = { provider: 'antigravity', model: 'gemini-3-flash-preview', workspaceId: 'studio-editorial' };
  let dispatches = 0;
  const app = createApp(config, { fetch: async (url, init) => {
    assert.equal(String(url), 'http://127.0.0.1:8893/v1/runs');
    assert.equal(init.headers.Authorization, 'Bearer fixture-token');
    const { provider, model, workspace_id, account_id, account_policy } = JSON.parse(init.body);
    assert.deepEqual({ provider, model, workspaceId: workspace_id }, policy);
    assert.equal(account_id, undefined);
    assert.equal(account_policy, undefined);
    dispatches++;
    return Response.json({ run_id: 'gateway-run', provider, text: validPlan });
  } });
  const request = { template: 'editorial-vertical', language: 'vi', source: { kind: 'text', value: 'Lượt AI với cấu hình từ Studio.' } };
  const result = await app.generate(request, { aiAccountPolicy: policy });
  assert.equal(result.state, 'completed');
  assert.equal(dispatches, 1);
});

test('Studio priority tries each named account and model across providers after a confirmed failure', async (t) => {
  const { dir, configPath } = await makeWorkspace();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = await loadConfig(configPath, { cwd: dir, env: { CONTENT_AI_TOKEN: 'fixture-token' } });
  const targets = [
    { accountId: 'codex-first', provider: 'codex', model: 'gpt-6.3-astra' },
    { accountId: 'codex-second', provider: 'codex', model: 'gpt-6.2-sol' },
    { accountId: 'agy-fallback', provider: 'antigravity', model: 'gemini-helium-high' },
  ];
  const seen = [];
  const app = createApp(config, { fetch: async (_url, init) => {
    const { account_id, provider, model } = JSON.parse(init.body);
    seen.push({ accountId: account_id, provider, model });
    if (provider === 'codex') return Response.json({ detail: { code: 'provider_failed' } }, { status: 502 });
    return Response.json({ run_id: 'gateway-ok', account_id, provider, text: validPlan });
  } });
  const source = { kind: 'text', value: 'Ba tài khoản độc lập, mỗi tài khoản có cấu hình model riêng.' };
  const result = await app.generate({ template: 'editorial-vertical', language: 'vi', source }, {
    aiAccountPolicy: { strategy: 'priority', workspaceId: 'content-generation', targets },
  });
  assert.equal(result.state, 'completed');
  assert.deepEqual(seen, targets);
  assert.deepEqual(result.attempts.map(({ profileId }) => profileId), targets.map(({ accountId }) => accountId));
});

test('fixed policy rejects an unexpected account and sends no requests for invalid policies', async (t) => {
  const { dir, configPath } = await makeWorkspace();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = await loadConfig(configPath, { cwd: dir, env: { CONTENT_AI_TOKEN: 'fixture-token' } });
  let dispatches = 0;
  const app = createApp(config, { fetch: async (_url, init) => {
    if (init.method !== 'POST') return new Response(null, { status: 404 });
    dispatches++;
    assert.equal(JSON.parse(init.body).account_id, 'codex-one');
    return Response.json({ run_id: 'gateway-run', provider: 'codex', account_id: 'codex-two', text: validPlan });
  } });
  const request = { template: 'editorial-vertical', language: 'vi', source: { kind: 'text', value: 'Nội dung kiểm chính sách cố định.' } };
  const runId = 'e55d8cf2-eed1-4250-9886-ba09f7ac3ec0';
  const policy = { profileId: 'codex', strategy: 'fixed', accountIds: ['codex-one'] };
  await assert.rejects(app.generate(request, { aiAccountPolicy: { ...policy, accountIds: ['codex-one', 'codex-two'] } }), /max|more than 1/);
  assert.equal(dispatches, 0);
  await assert.rejects(app.generate(request, { runId, aiAccountPolicy: policy }));
  assert.equal(dispatches, 1);
  assert.equal((await app.status(runId)).state, 'dispatch_unknown');
});

test('Studio round-robin rotated target list fails over on 429 usage_limit_exceeded and keeps single-target compatibility', async (t) => {
  const { dir, configPath } = await makeWorkspace();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = await loadConfig(configPath, { cwd: dir, env: { CONTENT_AI_TOKEN: 'fixture-token' } });
  const seen = [];
  const app = createApp(config, { fetch: async (_url, init) => {
    const { account_id, provider, model } = JSON.parse(init.body);
    seen.push({ accountId: account_id, provider, model });
    if (provider === 'codex') {
      return Response.json(
        { detail: { code: 'usage_limit_exceeded', message: 'Your workspace is out of credits.' } },
        { status: 429 },
      );
    }
    return Response.json({ run_id: 'gateway-agy', account_id, provider, text: validPlan });
  } });

  const rotated = [
    { accountId: 'codex-first', provider: 'codex', model: 'gpt-6.3-astra' },
    { accountId: 'agy-backup', provider: 'antigravity', model: 'gemini-helium-high' },
  ];
  const result = await app.generate(
    { template: 'editorial-vertical', language: 'vi', source: { kind: 'text', value: 'Kiểm tra round-robin tự chuyển sang Antigravity khi Codex 429.' } },
    { aiAccountPolicy: { strategy: 'round-robin', workspaceId: 'content-generation', targets: rotated } },
  );
  assert.equal(result.state, 'completed');
  assert.deepEqual(seen, rotated);
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0].code, 'usage_limit_exceeded');
  assert.equal(result.attempts[1].provider, 'antigravity');
  assert.equal(result.attempts[1].state, 'completed');

  // Legacy single-target round-robin payload remains valid.
  seen.length = 0;
  const legacy = await app.generate(
    { template: 'editorial-vertical', language: 'vi', source: { kind: 'text', value: 'Kiểm tra tương thích ngược payload round-robin một tài khoản.' } },
    { aiAccountPolicy: { strategy: 'round-robin', workspaceId: 'content-generation', targets: [rotated[1]] } },
  );
  assert.equal(legacy.state, 'completed');
  assert.deepEqual(seen, [rotated[1]]);
});

test('usage_limit_exceeded releases dedup reservation when releaseOnVerifiedPreEffectFailure is enabled', async (t) => {
  const { dir, configPath } = await makeWorkspace();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = await loadConfig(configPath, { cwd: dir, env: { CONTENT_AI_TOKEN: 'fixture-token' } });
  config.dedup.releaseOnVerifiedPreEffectFailure = true;
  let calls = 0;
  const app = createApp(config, { fetch: async (_url, init) => {
    calls++;
    const { account_id, provider } = JSON.parse(init.body);
    if (calls === 1) {
      return Response.json(
        { detail: { code: 'usage_limit_exceeded', message: 'Out of credits' } },
        { status: 429 },
      );
    }
    return Response.json({ run_id: 'gateway-ok-2', account_id, provider, text: validPlan });
  } });

  const request = { template: 'editorial-vertical', language: 'vi', source: { kind: 'text', value: 'Chủ đề kiểm tra nhả khóa dedup khi hết credit.' } };
  await assert.rejects(
    app.generate(request, {
      aiAccountPolicy: { strategy: 'default', workspaceId: 'content-generation', targets: [{ accountId: 'codex-only', provider: 'codex' }] },
    }),
    { code: 'usage_limit_exceeded' },
  );
  const retry = await app.generate(request, {
    aiAccountPolicy: { strategy: 'default', workspaceId: 'content-generation', targets: [{ accountId: 'agy-only', provider: 'antigravity' }] },
  });
  assert.equal(retry.state, 'completed');
  assert.equal(calls, 2);
});
