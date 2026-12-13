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
