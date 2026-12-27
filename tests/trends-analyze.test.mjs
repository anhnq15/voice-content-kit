import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createGateway } from '../src/adapters/ai.mjs';
import { doctor } from '../src/app/doctor.mjs';
import { loadConfig } from '../src/config/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import { analyzeTrends } from '../src/pipeline/trends-analyze.mjs';
import { writeEvidence } from '../src/services/trends/evidence-store.mjs';
import { buildPrompt, outputSchema } from '../src/services/trends/prompt.mjs';
import { listReports, readReport, writeReport } from '../src/services/trends/report-store.mjs';
import { installSkill } from '../src/services/trends/skill-install.mjs';

const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const NOW = new Date('2026-12-26T01:00:00Z');
const EVIDENCE_ID = 'ev_20261226_01';

const evidence = {
  schemaVersion: 1,
  evidenceId: EVIDENCE_ID,
  collectedAtUtc: '2026-12-26T00:00:00Z',
  configDigest: 'a'.repeat(64),
  signals: [{
    ref: 'sig_001', source: 'hackernews', title: 'SECRET-SIGNAL-TITLE open model', url: 'https://example.com/hn',
    observedAtUtc: '2026-12-26T00:00:00Z', topicGroupHint: 'ai', metric: { name: 'points', value: 10 },
  }],
  warnings: [],
};

const signalItem = (extra = {}) => ({
  origin: 'signal', source: 'hackernews', ref: 'sig_001', url: 'https://example.com/hn', title: 'Open model', ...extra,
});
const topic = (key, extra = {}) => ({
  topicId: 'tp_x', topicKey: key, label: `Chủ đề ${key}`, keywords: ['open model', 'mô hình mở'], score: 70,
  confidence: 'high', summary: 'Tóm tắt.', suggestedAngles: [], evidence: [signalItem()], pinned: false, ...extra,
});
const answer = (topics = [topic('ai/open-model')], extra = {}) => ({
  schemaVersion: 1, trendReportId: 'tr_agent', evidenceId: EVIDENCE_ID, generatedAtUtc: '2020-01-01T00:00:00Z',
  validUntilUtc: '2020-01-02T00:00:00Z', provider: 'someone', researchMode: 'web',
  groups: [{ topicGroup: 'ai', topics }], droppedOffNiche: 1, warnings: [], ...extra,
});

async function setup(t, { research, profiles = ['codex'], timeoutSeconds } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'trends-analyze-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const yaml = profiles.map((name) => `    ${name}:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: research
      provider: ${name}
      tokenEnv: CONTENT_AI_TOKEN
${timeoutSeconds ? `      timeoutSeconds: ${timeoutSeconds}\n` : ''}`).join('');
  await writeFile(join(root, 'contentkit.yaml'), `schemaVersion: 1
trends:
  recoveryPollSeconds: 0.01
${research ? `  research: ${research}\n` : ''}ai:
  active: ${profiles[0]}
  order: [${profiles.join(', ')}]
  strategy: fixed
  reconcile: { lookupPollIntervalMs: 0 }
  profiles:
${yaml}`);
  const config = await loadConfig('contentkit.yaml', { cwd: root, env: { CONTENT_AI_TOKEN: 'fixture-token' } });
  await writeEvidence(evidence, { dir: config.paths.trendsDir });
  return { root, config, store: { dir: config.paths.trendsDir } };
}

const reply = (status, code) => new Response(JSON.stringify({ detail: { code, message: 'x' } }), {
  status, headers: { 'content-type': 'application/json' },
});

/** `respond(body, n)` returns a report object, a raw answer string or a Response. */
function fakeGateway(respond, { attempt } = {}) {
  const posts = [];
  const gets = [];
  const fetchImpl = async (url, init) => {
    if (init.method !== 'POST') {
      gets.push(String(url));
      return attempt ? attempt(posts.at(-1), gets.length) : new Response('', { status: 404 });
    }
    const body = JSON.parse(init.body);
    posts.push({ body, attemptId: init.headers['X-Attempt-Id'] });
    const result = await respond(body, posts.length);
    if (result instanceof Response) return result;
    const text = typeof result === 'string' ? result : JSON.stringify(result);
    return Response.json({ run_id: `run-${posts.length}`, provider: body.provider, text });
  };
  return { fetch: fetchImpl, posts, gets };
}

const run = (config, gateway, options = {}) => analyzeTrends(
  config, { evidenceId: EVIDENCE_ID, requestId: 'req-1', now: NOW, ...options }, { fetch: gateway.fetch },
);
const overrides = async (root, items) => {
  await writeFile(join(root, 'overrides.json'), JSON.stringify({ schemaVersion: 1, revision: 1, items }));
  return 'overrides.json';
};
const topicsOf = (report) => report.groups.flatMap((group) => group.topics);
const noReports = async (store) => assert.deepEqual(await listReports(store), []);

test('V21-A a valid answer is stored, shown by --latest and sent with policy research', async (t) => {
  const { config, store } = await setup(t);
  const gateway = fakeGateway(() => answer());
  const data = await run(config, gateway);

  assert.equal(gateway.posts.length, 1);
  const { body, attemptId } = gateway.posts[0];
  assert.equal(body.policy, 'research');
  assert.equal(body.workspace_id, 'research');
  assert.equal(body.output_schema.type, 'object');
  assert.ok(attemptId);
  assert.ok(body.prompt.length < 12_000);
  assert.match(body.prompt, /trend-research/);
  assert.match(body.prompt, new RegExp(`evidence/${EVIDENCE_ID}\\.json`));
  assert.equal(body.prompt.includes('SECRET-SIGNAL-TITLE'), false);

  assert.deepEqual(Object.keys(data), ['trendReportId', 'digest', 'validUntilUtc', 'researchMode', 'topicCount', 'warnings']);
  assert.match(data.digest, /^[0-9a-f]{64}$/);
  assert.equal(data.validUntilUtc, '2026-12-27T01:00:00.000Z');
  assert.deepEqual([data.researchMode, data.topicCount, data.warnings], ['web', 1, []]);
  const report = await readReport('latest', store);
  assert.deepEqual(await readReport(data.trendReportId, store), report);
  validate('trend-report/v1', report);
  assert.deepEqual([report.trendReportId, report.provider, report.generatedAtUtc, report.droppedOffNiche],
    [data.trendReportId, 'codex', NOW.toISOString(), 1]);
  assert.equal(topicsOf(report)[0].label, 'Chủ đề ai/open-model');
  assert.deepEqual(await listReports(store), [{
    trendReportId: data.trendReportId, generatedAtUtc: report.generatedAtUtc, validUntilUtc: report.validUntilUtc,
    provider: 'codex', researchMode: 'web', topicCount: 1,
  }]);

  // Same requestId and parameters: the old report, without a new run.
  assert.deepEqual(await run(config, gateway), data);
  assert.equal(gateway.posts.length, 1);
  await assert.rejects(run(config, gateway, { previousReport: 'latest' }), { code: 'conflict' });
});

test('V21-A show and list print one envelope from the CLI', async (t) => {
  const { root, config, store } = await setup(t);
  const data = await run(config, fakeGateway(() => answer()));
  const cli = async (...args) => {
    const result = await promisify(execFile)(process.execPath, [cliPath, 'trends', ...args, '--json'], { cwd: root })
      .catch((error) => error);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual((await cli('show', '--latest')).data, await readReport('latest', store));
  assert.equal((await cli('show', '--id', data.trendReportId)).data.trendReportId, data.trendReportId);
  assert.equal((await cli('list', '--limit', '1')).data.items.length, 1);
  assert.equal((await cli('show')).error.code, 'invalid_arguments');
  assert.equal((await cli('show', '--id', 'tr_missing')).error.code, 'not_found');
  assert.equal((await cli('analyze', '--evidence-id', 'ev_missing')).error.code, 'trend_evidence_not_found');
});

test('V21-A list returns the newest first and honours the limit', async (t) => {
  const { store } = await setup(t);
  const base = { ...answer(), provider: 'codex' };
  await writeReport({ ...base, trendReportId: 'tr_b', generatedAtUtc: '2026-12-25T00:00:00Z' }, store);
  await writeReport({ ...base, trendReportId: 'tr_a', generatedAtUtc: '2026-12-26T00:00:00Z' }, store);
  assert.deepEqual((await listReports({ ...store, limit: 1 })).map((item) => item.trendReportId), ['tr_a']);
  assert.equal((await readReport('latest', store)).trendReportId, 'tr_a');
});

test('V21-A the prompt stays short and lists previous topics, pins and blocks', async (t) => {
  const many = Array.from({ length: 400 }, (_, i) => topic(`ai/chu-de-${i}`, { label: 'x'.repeat(120) }));
  const prompt = buildPrompt({
    evidenceId: EVIDENCE_ID, research: true, previous: { groups: [{ topicGroup: 'ai', topics: many }] },
    items: [{ action: 'pin', topicGroup: 'ai', keyword: 'từ-ghim' }, { action: 'block', topicGroup: 'tech', topicKey: 'tech/bi-chan' }],
  });
  assert.ok(prompt.length < 12_000);
  assert.match(prompt, /ai\/chu-de-0/);
  assert.match(prompt, /từ-ghim/);
  assert.match(prompt, /tech\/bi-chan/);
});

test('V21-A output_schema is accepted by strict structured output', () => {
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    for (const banned of ['allOf', 'if', 'format', 'pattern', '$schema']) assert.equal(banned in node, false, banned);
    if (node.properties) assert.deepEqual(node.required, Object.keys(node.properties));
    Object.values(node).forEach(walk);
  };
  walk(outputSchema());
});

test('V21-A a call without policy sends the same body as before', async () => {
  const bodies = [];
  const gateway = createGateway(async (_url, init) => {
    bodies.push(init.body);
    return Response.json({ run_id: 'r1', provider: 'codex', text: '{}' });
  });
  const profile = {
    transport: 'ai-cli-wrapper', baseUrl: 'http://127.0.0.1:8893', workspaceId: 'demo', provider: 'codex',
    stream: false, timeoutSeconds: 5,
  };
  await gateway({ prompt: 'p', profile });
  assert.equal(bodies[0], '{"workspace_id":"demo","provider":"codex","prompt":"p","stream":false}');
});

test('V21-B research_unsupported with preferred retries once with read_only', async (t) => {
  const { config, store } = await setup(t);
  const gateway = fakeGateway((body) => (body.policy === 'research' ? reply(422, 'research_unsupported') : answer()));
  const data = await run(config, gateway);
  assert.deepEqual(gateway.posts.map((post) => post.body.policy), ['research', 'read_only']);
  assert.notEqual(gateway.posts[0].attemptId, gateway.posts[1].attemptId);
  assert.equal(data.researchMode, 'evidence_only');
  assert.deepEqual(data.warnings.map((warning) => warning.code), ['research_downgraded']);
  assert.equal((await readReport('latest', store)).researchMode, 'evidence_only');
});

test('V21-B research_not_allowed is never retried', async (t) => {
  const { config, store } = await setup(t, { profiles: ['codex', 'claude'] });
  const gateway = fakeGateway(() => reply(403, 'research_not_allowed'));
  await assert.rejects(run(config, gateway), { code: 'trend_research_not_allowed' });
  assert.equal(gateway.posts.length, 1);
  await noReports(store);
});

for (const [label, text] of [
  ['prose before the JSON', `Đây là báo cáo:\n${JSON.stringify(answer())}`],
  ['truncated JSON', JSON.stringify(answer()).slice(0, 200)],
  ['two code blocks', `\`\`\`json\n${JSON.stringify(answer())}\n\`\`\`\n\`\`\`json\n{}\n\`\`\``],
  ['a schema violation', JSON.stringify(answer([topic('ai/x', { score: 101 })]))],
  ['another evidence bundle', JSON.stringify(answer(undefined, { evidenceId: 'ev_other' }))],
]) {
  test(`V21-C an answer with ${label} is rejected and nothing is written`, async (t) => {
    const { config, store } = await setup(t);
    await assert.rejects(run(config, fakeGateway(() => text)), { code: 'trend_report_invalid' });
    await noReports(store);
  });
}

test('V21-C one fenced block is accepted and a retry after a rejection runs the AI again', async (t) => {
  const { config } = await setup(t);
  const gateway = fakeGateway((_body, n) => (n === 1 ? 'không phải JSON' : `\`\`\`json\n${JSON.stringify(answer())}\n\`\`\``));
  await assert.rejects(run(config, gateway), { code: 'trend_report_invalid' });
  assert.equal((await run(config, gateway)).topicCount, 1);
  assert.notEqual(gateway.posts[0].attemptId, gateway.posts[1].attemptId);
});

test('V21-C an invalid answer fails over to the next profile', async (t) => {
  const { config, store } = await setup(t, { profiles: ['codex', 'claude'] });
  const gateway = fakeGateway((body) => (body.provider === 'codex' ? 'oops' : answer()));
  await run(config, gateway);
  assert.equal((await readReport('latest', store)).provider, 'claude');
});

for (const [label, items] of [
  ['an unknown ref', [signalItem({ ref: 'sig_999' })]],
  ['a javascript: URL', [{ origin: 'agent_web', source: 'web', url: 'javascript:alert(1)', title: 'x' }]],
  ['a javascript: URL on a signal', [signalItem({ url: 'javascript:alert(1)' })]],
  ['operator evidence from the agent', [{ origin: 'operator', source: 'operator', title: 'x' }]],
]) {
  test(`V21-D ${label} rejects the report`, async (t) => {
    const { config, store } = await setup(t);
    const gateway = fakeGateway(() => answer([topic('ai/x', { evidence: items })]));
    await assert.rejects(run(config, gateway), { code: 'trend_report_invalid' });
    await noReports(store);
  });
}

test('V21-D blocked topics are dropped; signal links come from the bundle and web-only topics are low', async (t) => {
  const { root, config, store } = await setup(t);
  const web = { origin: 'agent_web', source: 'web', url: 'https://example.com/a', title: 'A' };
  const gateway = fakeGateway(() => answer([
    topic('ai/bi-chan'),
    topic('ai/khoa-tu', { keywords: ['Tiền ảo mới'] }),
    topic('ai/web-only', { keywords: ['agent'], evidence: [web], pinned: true }),
    topic('ai/signal', { keywords: ['chip'], evidence: [signalItem({ url: 'https://evil.example', source: 'autocomplete' })] }),
  ]));
  const file = await overrides(root, [
    { action: 'block', topicGroup: 'ai', topicKey: 'ai/bi-chan' },
    { action: 'block', topicGroup: 'ai', keyword: 'tiền ảo' },
  ]);
  const data = await run(config, gateway, { overrides: file });
  const topics = topicsOf(await readReport('latest', store));
  assert.equal(data.topicCount, 2);
  assert.deepEqual(topics.map((item) => [item.topicKey, item.confidence, item.pinned]),
    [['ai/web-only', 'low', false], ['ai/signal', 'high', false]]);
  assert.deepEqual([topics[1].evidence[0].url, topics[1].evidence[0].source], ['https://example.com/hn', 'hackernews']);
  assert.equal(new Set(topics.map((item) => item.topicId)).size, 2);
});

test('V21-E a pinned topic without signals is added with operator evidence', async (t) => {
  const { root, config, store } = await setup(t);
  const gateway = fakeGateway(() => answer());
  const file = await overrides(root, [
    { action: 'pin', topicGroup: 'ai', topicKey: 'ai/open-model' },
    { action: 'pin', topicGroup: 'chips', keyword: 'Đóng gói chip 2nm' },
    { action: 'pin', topicGroup: 'ai', topicKey: 'ai/khong-tin-hieu' },
  ]);
  const data = await run(config, gateway, { overrides: file });
  const topics = topicsOf(await readReport('latest', store));
  assert.equal(data.topicCount, 3);
  assert.deepEqual(topics.map((item) => [item.topicKey, item.pinned, item.evidence[0].origin]), [
    ['ai/open-model', true, 'signal'],
    ['ai/khong-tin-hieu', true, 'operator'],
    ['chips/dong-goi-chip-2nm', true, 'operator'],
  ]);
  assert.equal(topics[2].label, 'Đóng gói chip 2nm');
  assert.match(gateway.posts[0].body.prompt, /Đóng gói chip 2nm/);
});

const completed = (post, extra) => Response.json({
  attempt_id: post.attemptId, run_id: 'run-lost', workspace_id: 'research', provider: 'codex',
  state: 'completed', outcome_confirmed: true, ...extra,
});

test('V21-F a lost response is recovered through attempts without a new run', async (t) => {
  const { config, store } = await setup(t);
  const gateway = fakeGateway(() => { throw new Error('socket hang up'); }, {
    attempt: (post) => completed(post, { text: JSON.stringify(answer()) }),
  });
  const data = await run(config, gateway);
  assert.equal(gateway.posts.length, 1);
  assert.equal(gateway.gets.length, 1);
  assert.equal(new URL(gateway.gets[0]).pathname, `/v1/attempts/${gateway.posts[0].attemptId}`);
  assert.equal((await readReport('latest', store)).trendReportId, data.trendReportId);
});

test('V21-F a run still in progress is picked up by the same requestId', async (t) => {
  const { config } = await setup(t, { timeoutSeconds: 0.2 });
  let done = false;
  const attempt = (post) => completed(post, done
    ? { text: JSON.stringify(answer()) }
    : { state: 'running', outcome_confirmed: false });
  const gateway = fakeGateway((_body, n) => {
    if (n === 1) throw new Error('socket hang up');
    // The Gateway replays the attempt instead of starting another run.
    return new Response(JSON.stringify({
      attempt_id: gateway.posts[0].attemptId, run_id: 'run-lost', workspace_id: 'research', provider: 'codex',
      state: 'completed', outcome_confirmed: true,
    }), { status: 200, headers: { 'content-type': 'application/json', 'x-attempt-replay': 'true' } });
  }, { attempt });
  await assert.rejects(run(config, gateway), { code: 'reconcile_pending' });
  done = true;
  assert.equal((await run(config, gateway)).topicCount, 1);
  assert.equal(gateway.posts[1].attemptId, gateway.posts[0].attemptId);
});

for (const [label, state] of [
  ['timeout', { state: 'timeout', outcome_confirmed: false }],
  ['unconfirmed failure', { state: 'failed', outcome_confirmed: false, error_code: 'provider_failed' }],
  ['unknown state', { state: 'dispatch_unknown', outcome_confirmed: false }],
]) {
  test(`V21-F an attempt in ${label} is held: the same requestId never opens a new run`, async (t) => {
    const { config, store } = await setup(t, { profiles: ['codex', 'claude'] });
    const gateway = fakeGateway(() => { throw new Error('socket hang up'); }, {
      attempt: (post) => completed(post, state),
    });
    await assert.rejects(run(config, gateway), { uncertain: true });
    await assert.rejects(run(config, gateway), { uncertain: true });
    assert.equal(new Set(gateway.posts.map((post) => post.attemptId)).size, 1);
    await noReports(store);
  });
}

test('V21-F an HTTP timeout is held like in generation', async (t) => {
  const { config } = await setup(t, { profiles: ['codex', 'claude'] });
  const gateway = fakeGateway(() => reply(504, 'timeout'));
  await assert.rejects(run(config, gateway), { code: 'timeout' });
  await assert.rejects(run(config, gateway), { code: 'timeout' });
  assert.equal(new Set(gateway.posts.map((post) => post.attemptId)).size, 1);
});

test('V21-F a completed attempt without text lets the same requestId run again', async (t) => {
  const { config } = await setup(t);
  const gateway = fakeGateway((_body, n) => {
    if (n === 1) throw new Error('socket hang up');
    return answer();
  }, { attempt: (post) => completed(post, {}) });
  await assert.rejects(run(config, gateway), { code: 'completed_payload_missing' });
  assert.equal((await run(config, gateway)).topicCount, 1);
  assert.notEqual(gateway.posts[1].attemptId, gateway.posts[0].attemptId);
});

test('V21-A --ai-account-policy decides workspace, provider, model and account of the request', async (t) => {
  const { config, store } = await setup(t);
  const gateway = fakeGateway((body) => (body.provider === 'claude'
    ? reply(502, 'provider_failed') : answer()));
  const respond = gateway.fetch;
  const fetchWithAccount = async (url, init) => {
    const response = await respond(url, init);
    if (!response.ok) return response;
    return Response.json({ ...await response.json(), account_id: JSON.parse(init.body).account_id });
  };
  const aiAccountPolicy = {
    strategy: 'priority', workspaceId: 'studio-research',
    targets: [
      { accountId: 'claude-one', provider: 'claude', model: 'model-a' },
      { accountId: 'codex-two', provider: 'codex', model: 'model-b' },
    ],
  };
  await run(config, { fetch: fetchWithAccount }, { aiAccountPolicy });
  assert.deepEqual(gateway.posts.map(({ body }) => [body.workspace_id, body.provider, body.model, body.account_id]), [
    ['studio-research', 'claude', 'model-a', 'claude-one'],
    ['studio-research', 'codex', 'model-b', 'codex-two'],
  ]);
  assert.equal((await readReport('latest', store)).provider, 'codex');
  await assert.rejects(run(config, gateway), { code: 'conflict' });

  // A provider choice has no profile ID: another model or workspace is another attempt.
  const choose = async (requestId, model) => {
    await run(config, gateway, { requestId, aiAccountPolicy: { provider: 'codex', workspaceId: 'w-one', model } });
    return gateway.posts.at(-1);
  };
  const one = await choose('req-p1', 'model-a');
  assert.deepEqual([one.body.workspace_id, one.body.model, one.body.account_id], ['w-one', 'model-a', undefined]);
});

test('V21-A a previous report reaches the prompt and stays fixed for the requestId', async (t) => {
  const { config, store } = await setup(t);
  const old = { ...answer([topic('ai/khoa-cu', { label: 'Nhãn cũ' })]), provider: 'codex' };
  await writeReport({ ...old, trendReportId: 'tr_old' }, store);
  const gateway = fakeGateway((_body, n) => {
    if (n === 1) throw new Error('socket hang up');
    return answer();
  });
  await assert.rejects(run(config, gateway, { previousReport: 'latest' }), { code: 'reconcile_pending' });
  assert.match(gateway.posts[0].body.prompt, /ai\/khoa-cu/);
  assert.match(gateway.posts[0].body.prompt, /Nhãn cũ/);
  await writeReport({ ...old, trendReportId: 'tr_newer', generatedAtUtc: '2026-12-26T00:00:00Z',
    groups: [{ topicGroup: 'ai', topics: [topic('ai/moi-hon')] }] }, store);
  await run(config, gateway, { previousReport: 'latest' });
  assert.deepEqual(gateway.posts[1], gateway.posts[0]);
});

test('V21-A the CLI analyzes with --overrides, --previous-report and --ai-account-policy', async (t) => {
  const { root, store } = await setup(t);
  await writeReport({ ...answer([topic('ai/khoa-cu')]), trendReportId: 'tr_old', provider: 'codex' }, store);
  const file = await overrides(root, [{ action: 'pin', topicGroup: 'ai', keyword: 'Ghim qua CLI' }]);
  const prompts = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    prompts.push(body);
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ run_id: 'run-cli', provider: body.provider, text: JSON.stringify(answer()) }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const env = {
    ...process.env, CONTENT_AI_TOKEN: 'fixture-token',
    CONTENTKIT_AI_BASE_URL: `http://127.0.0.1:${server.address().port}`,
  };
  const cli = async (...args) => {
    const result = await promisify(execFile)(process.execPath, [
      cliPath, 'trends', 'analyze', '--evidence-id', EVIDENCE_ID, '--overrides', file, '--previous-report', 'tr_old',
      ...args, '--json',
    ], { cwd: root, env }).catch((error) => error);
    return JSON.parse(result.stdout);
  };
  const result = await cli('--ai-account-policy', '{"provider":"claude","workspaceId":"cli-research"}');
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.data.topicCount, 2);
  assert.deepEqual([prompts[0].workspace_id, prompts[0].provider], ['cli-research', 'claude']);
  assert.match(prompts[0].prompt, /ai\/khoa-cu/);
  assert.match(prompts[0].prompt, /Ghim qua CLI/);
  assert.equal((await cli('--ai-account-policy', '{"provider":"nope"}')).error.code, 'invalid_ai_account_policy');
});

test('V21-D foreign topicKey prefixes and malformed warnings are rejected; kit codes from the agent are dropped', async (t) => {
  const { config, store } = await setup(t);
  for (const [requestId, text] of [
    ['req-prefix', answer([topic('tech/lac-nhom')])],
    ['req-warnings', answer(undefined, { warnings: 'none' })],
  ]) {
    await assert.rejects(run(config, fakeGateway(() => text), { requestId }), { code: 'trend_report_invalid' });
  }
  await noReports(store);
  const data = await run(config, fakeGateway(() => answer(undefined, {
    warnings: [{ code: 'research_downgraded' }, { code: 'agent_note', message: 'x' }],
  })));
  assert.deepEqual(data.warnings, [{ code: 'agent_note', message: 'x' }]);
});

test('V21-E more than 15 pins in a group fail before the Gateway is called', async (t) => {
  const { root, config, store } = await setup(t);
  const gateway = fakeGateway(() => answer());
  const file = await overrides(root, Array.from({ length: 16 }, (_, i) => ({
    action: 'pin', topicGroup: 'ai', topicKey: `ai/ghim-${i}`,
  })));
  await assert.rejects(run(config, gateway, { overrides: file }), { code: 'invalid_arguments' });
  assert.equal(gateway.posts.length, 0);
  await noReports(store);
});

test('V21-E a full group makes room for pins and never repeats a topicKey', async (t) => {
  const { root, config, store } = await setup(t);
  const full = Array.from({ length: 15 }, (_, i) => topic(`ai/chu-de-${i}`, { score: i + 1, keywords: ['chung'] }));
  const file = await overrides(root, [
    { action: 'pin', topicGroup: 'ai', keyword: 'chung' },
    { action: 'pin', topicGroup: 'ai', keyword: 'Chủ đề 3' },
    { action: 'pin', topicGroup: 'ai', topicKey: 'ai/them-moi' },
  ]);
  await run(config, fakeGateway(() => answer(full)), { overrides: file });
  const topics = topicsOf(await readReport('latest', store));
  assert.equal(topics.length, 15);
  assert.equal(new Set(topics.map((item) => item.topicKey)).size, 15);
  assert.ok(topics.some((item) => item.topicKey === 'ai/them-moi'));
});

test('V21-G install-skill writes two equal copies and doctor reports a changed one', async (t) => {
  const { root, config } = await setup(t);
  await mkdir(join(root, 'ws'));
  const data = await installSkill(config, { workspace: 'ws' });
  assert.deepEqual(data.paths.map((path) => path.slice(path.indexOf('/ws/'))),
    ['/ws/.claude/skills/trend-research', '/ws/.agents/skills/trend-research']);
  for (const file of ['SKILL.md', 'references/report-schema.json', 'references/scoring.md', '.digest']) {
    assert.equal(await readFile(join(data.paths[0], file), 'utf8'), await readFile(join(data.paths[1], file), 'utf8'));
  }
  assert.equal((await readFile(join(data.paths[0], '.digest'), 'utf8')).trim(), data.digest);
  const check = async () => (await doctor(config, async () => Response.json({ entries: [] })))
    .checks.find((item) => item.name === 'trend-skill');
  assert.equal((await check()).state, 'ok');
  await writeFile(join(data.paths[1], 'SKILL.md'), 'changed');
  const stale = await check();
  assert.deepEqual([stale.state, stale.required], ['unavailable', false]);
  assert.match(stale.detail, /\.agents/);
  await installSkill(config, { workspace: 'ws' });
  assert.equal((await check()).state, 'ok');
});

test('V21-G a skill directory that leaves the workspace is refused', async (t) => {
  const { root, config } = await setup(t);
  await mkdir(join(root, 'ws'));
  await mkdir(join(root, 'outside'));
  await symlink(join(root, 'outside'), join(root, 'ws', '.claude'));
  await assert.rejects(installSkill(config, { workspace: 'ws' }), /leaves its root/);
  assert.deepEqual(await readdir(join(root, 'outside', 'skills')), []);
});

test('V21-G the bundled report schema equals the pinned contract', async () => {
  const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.equal(await read('skills/trend-research/references/report-schema.json'),
    await read('src/contracts/trend-report.v1.schema.json'));
  assert.ok(JSON.parse(await read('package.json')).files.includes('skills'));
});

test('V21-H research_unsupported with required fails without a second call', async (t) => {
  const { config, store } = await setup(t, { research: 'required', profiles: ['codex', 'claude'] });
  const gateway = fakeGateway(() => reply(422, 'research_unsupported'));
  await assert.rejects(run(config, gateway), { code: 'trend_research_unsupported' });
  assert.equal(gateway.posts.length, 1);
  await noReports(store);
});

test('V22-B pins of C++, C# and .NET in one group get their own topicKey', async (t) => {
  const { root, config, store } = await setup(t);
  const pins = ['C++', 'C#', '.NET', 'open weights'].map((keyword) => ({ action: 'pin', topicGroup: 'ai', keyword }));
  await run(config, fakeGateway(() => answer()), { overrides: await overrides(root, pins) });

  const keys = topicsOf(await readReport('latest', store)).filter((item) => item.pinned).map((item) => item.topicKey);
  assert.deepEqual(keys.sort(), ['ai/c-plus-plus', 'ai/c-sharp', 'ai/dot-net', 'ai/open-weights']);
});

const hangUp = () => { throw new Error('socket hang up'); };
const running = (post) => completed(post, { state: 'running', outcome_confirmed: false });

test('V21-I a lost research response is polled until the attempt ends, past failed lookups', async (t) => {
  const { config } = await setup(t);
  const gateway = fakeGateway(hangUp, {
    attempt: (post, n) => {
      if (n === 2) return new Response('', { status: 502 });
      return n < 8 ? running(post) : completed(post, { text: JSON.stringify(answer()) });
    },
  });
  assert.equal((await run(config, gateway)).topicCount, 1);
  assert.equal(gateway.posts.length, 1);
  assert.equal(gateway.gets.length, 8);
});

test('V21-I an HTTP deadline still reads the attempt once', async (t) => {
  const { config } = await setup(t, { timeoutSeconds: 0.1 });
  let post;
  const fetch = async (url, init) => {
    if (init.method !== 'POST') return completed(post, { text: JSON.stringify(answer()) });
    post = { attemptId: init.headers['X-Attempt-Id'] };
    // Keeps the loop alive while the unref'ed deadline runs.
    const alive = setInterval(() => {}, 1000);
    return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => {
      clearInterval(alive);
      reject(init.signal.reason);
    }));
  };
  assert.equal((await run(config, { fetch })).topicCount, 1);
});

test('V21-I polling stops at the profile deadline with reconcile_pending', async (t) => {
  const { config, store } = await setup(t, { timeoutSeconds: 0.2, profiles: ['codex', 'claude'] });
  const gateway = fakeGateway(hangUp, { attempt: running });
  await assert.rejects(run(config, gateway), { code: 'reconcile_pending' });
  assert.ok(gateway.gets.length > 3);
  assert.equal(gateway.posts.length, 1);
  await noReports(store);
});

test('V21-I a Gateway that does not hold the attempt, or a read_only run, is not polled for long', async (t) => {
  const { config } = await setup(t);
  const missing = fakeGateway(hangUp);
  await assert.rejects(run(config, missing), { code: 'reconcile_pending' });
  assert.equal(missing.gets.length, 3);

  const readOnly = fakeGateway((body) => (body.policy === 'research' ? reply(422, 'research_unsupported') : hangUp()),
    { attempt: running });
  await assert.rejects(run(config, readOnly, { requestId: 'req-ro' }), { code: 'reconcile_pending' });
  assert.equal(readOnly.gets.length, 1 + config.aiRouting.reconcile.lookupPollAttempts);
});

test('V21-I recoveryPollSeconds defaults to 15 and the CLI stays alive between polls', async (t) => {
  const { root } = await setup(t);
  const yaml = await readFile(join(root, 'contentkit.yaml'), 'utf8');
  await writeFile(join(root, 'default.yaml'), yaml.replace('  recoveryPollSeconds: 0.01\n', '  geo: VN\n'));
  assert.equal((await loadConfig('default.yaml', { cwd: root })).trends.recoveryPollSeconds, 15);

  await writeFile(join(root, 'contentkit.yaml'), yaml.replace('0.01', '0.3'));
  let attemptId;
  let gets = 0;
  const server = createServer((request, response) => {
    response.shouldKeepAlive = false;
    request.resume();
    if (request.method === 'POST') {
      attemptId = request.headers['x-attempt-id'];
      request.socket.destroy();
      return;
    }
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({
      attempt_id: attemptId, run_id: 'run-lost', workspace_id: 'research', provider: 'codex',
      ...(++gets < 3 ? { state: 'running' } : { state: 'completed', text: JSON.stringify(answer()) }),
    }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const env = {
    ...process.env, CONTENT_AI_TOKEN: 'fixture-token',
    CONTENTKIT_AI_BASE_URL: `http://127.0.0.1:${server.address().port}`,
  };
  const { stdout } = await promisify(execFile)(process.execPath,
    [cliPath, 'trends', 'analyze', '--evidence-id', EVIDENCE_ID, '--json'], { cwd: root, env })
    .catch((error) => error);
  assert.equal(JSON.parse(stdout).data?.topicCount, 1, stdout);
});

test('V21-J --research-workspace is checked before the Gateway is called', async (t) => {
  const { root, config } = await setup(t);
  const gateway = fakeGateway(() => answer());
  const notReady = async (missing) => assert.rejects(run(config, gateway, { researchWorkspace: 'ws' }), (error) => {
    assert.equal(error.code, 'trend_research_workspace_not_ready');
    assert.equal(error.retryable, false);
    assert.equal(error.details.missing.length, missing.length, JSON.stringify(error.details));
    missing.forEach((part, i) => assert.ok(error.details.missing[i].includes(part), error.details.missing[i]));
    return true;
  });
  await notReady([`evidence/${EVIDENCE_ID}.json`, '.claude/skills/trend-research', '.agents/skills/trend-research']);
  await mkdir(join(root, 'ws', 'evidence'), { recursive: true });
  await writeFile(join(root, 'ws', 'evidence', `${EVIDENCE_ID}.json`), '{}');
  const { paths } = await installSkill(config, { workspace: 'ws' });
  await writeFile(join(paths[1], 'SKILL.md'), 'changed');
  await notReady(['.agents/skills/trend-research']);
  assert.equal(gateway.posts.length, 0);
  await installSkill(config, { workspace: 'ws' });
  assert.equal((await run(config, gateway, { researchWorkspace: 'ws' })).topicCount, 1);

  const cli = await promisify(execFile)(process.execPath, [cliPath, 'trends', 'analyze', '--evidence-id', EVIDENCE_ID,
    '--research-workspace', 'nowhere', '--json'], { cwd: root }).catch((error) => error);
  assert.equal(JSON.parse(cli.stdout).error.code, 'trend_research_workspace_not_ready');
});

test('V21-K long agent text is cut, with one kit warning', async (t) => {
  const { config, store } = await setup(t);
  const long = 'ă'.repeat(1000);
  const web = { origin: 'agent_web', source: long, url: 'https://example.com/a', title: long };
  const data = await run(config, fakeGateway(() => answer(
    [topic('ai/x', { suggestedAngles: Array(9).fill(long), evidence: [web] })],
    { warnings: Array(30).fill({ code: 'a'.repeat(200), message: long, source: long }) },
  )));
  const [kept] = topicsOf(await readReport('latest', store));
  assert.deepEqual(kept.suggestedAngles.map((item) => item.length), Array(5).fill(200));
  assert.deepEqual([kept.evidence[0].title.length, kept.evidence[0].source.length], [300, 100]);
  assert.equal(data.warnings.length, 11);
  // trend-report.v1 limits a code to 64 characters.
  assert.deepEqual([data.warnings[0].code.length, data.warnings[0].message.length, data.warnings[0].source.length],
    [64, 300, 100]);
  assert.deepEqual(data.warnings.at(-1), { code: 'report_text_truncated' });

  const short = await run(config, fakeGateway(() => answer(undefined, {
    warnings: [{ code: 'report_text_truncated' }],
  })), { requestId: 'req-short' });
  assert.deepEqual(short.warnings, []);
});

test('V21-L an invalid report file is skipped by latest and list', async (t) => {
  const { store } = await setup(t);
  await writeReport({ ...answer(), trendReportId: 'tr_good', provider: 'codex' }, store);
  await writeFile(join(store.dir, 'reports', 'tr_broken.json'), '{ "schemaVersion": 1');
  const skipped = [];
  const onInvalid = (name) => skipped.push(name);
  assert.equal((await readReport('latest', { ...store, onInvalid })).trendReportId, 'tr_good');
  assert.deepEqual((await listReports({ ...store, onInvalid })).map((item) => item.trendReportId), ['tr_good']);
  assert.deepEqual(skipped, ['tr_broken.json', 'tr_broken.json']);
});

test('V21-M the skill allows read commands and explains warnings, dropped topics, sources and scores', async () => {
  const read = (path) => readFile(new URL(`../skills/trend-research/${path}`, import.meta.url), 'utf8');
  const skill = await read('SKILL.md');
  assert.doesNotMatch(skill, /no shell/i);
  assert.match(skill, /read-only commands/);
  assert.match(skill, /`warnings: \[\]`/);
  assert.match(skill, /domain name/);
  assert.match(skill, /`droppedOffNiche` is/);
  assert.match(await read('references/scoring.md'), /\| Independent sources \|/);
});

test('V21-N researchMode evidence_only, timeoutSeconds, check-skill and supportsTrendOptions', async (t) => {
  const { root, config, store } = await setup(t);
  const ws = join(root, 'ws-check');
  await mkdir(ws, { recursive: true });

  const before = JSON.parse((await promisify(execFile)(
    process.execPath, [cliPath, 'trends', 'check-skill', '--workspace', ws, '--json'], { cwd: root },
  )).stdout);
  assert.equal(before.ok, true);
  assert.equal(before.data.ready, false);
  assert.equal(before.data.stalePaths.length, 2);

  await installSkill(config, { workspace: ws });
  const after = JSON.parse((await promisify(execFile)(
    process.execPath, [cliPath, 'trends', 'check-skill', '--workspace', ws, '--json'], { cwd: root },
  )).stdout);
  assert.equal(after.ok, true);
  assert.equal(after.data.ready, true);
  assert.deepEqual(after.data.stalePaths, []);

  const profiles = JSON.parse((await promisify(execFile)(
    process.execPath, [cliPath, 'ai-profiles', '--json'], { cwd: root },
  )).stdout);
  assert.equal(profiles.ok, true);
  assert.equal(profiles.data.supportsTrendOptions, true);

  const gateway = fakeGateway(() => answer());
  const data = await run(config, gateway, {
    requestId: 'req-evidence-only',
    researchMode: 'evidence_only',
    timeoutSeconds: 960,
  });
  assert.equal(gateway.posts.length, 1);
  assert.equal(gateway.posts[0].body.policy, 'read_only');
  assert.equal(data.researchMode, 'evidence_only');
  assert.deepEqual(data.warnings, []);
  const saved = await readReport(data.trendReportId, store);
  assert.equal(saved.researchMode, 'evidence_only');
});
