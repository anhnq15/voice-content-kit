import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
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

async function setup(t, { research, profiles = ['codex'] } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'trends-analyze-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const yaml = profiles.map((name) => `    ${name}:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: research
      provider: ${name}
      tokenEnv: CONTENT_AI_TOKEN
`).join('');
  await writeFile(join(root, 'contentkit.yaml'), `schemaVersion: 1
${research ? `trends:\n  research: ${research}\n` : ''}ai:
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
  const { config } = await setup(t);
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

test('V21-F a settled attempt without an answer lets the same requestId run again', async (t) => {
  const { config } = await setup(t);
  const gateway = fakeGateway((_body, n) => {
    if (n === 1) throw new Error('socket hang up');
    return answer();
  }, { attempt: (post) => completed(post, { state: 'timeout', outcome_confirmed: false }) });
  await assert.rejects(run(config, gateway), { code: 'timeout' });
  assert.equal((await run(config, gateway)).topicCount, 1);
  assert.notEqual(gateway.posts[1].attemptId, gateway.posts[0].attemptId);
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
