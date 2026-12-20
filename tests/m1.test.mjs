import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { stringify } from 'yaml';
import { createApp, createSourceService, loadConfig, resolveTemplate } from '../src/app/index.mjs';

const fixturePlan = JSON.parse(await readFile(new URL('../fixtures/m0/slide/plan.json', import.meta.url)));
const utf8 = new TextEncoder();
const request = { template: 'editorial-vertical', source: { kind: 'text', value: 'Nội dung thử nghiệm' }, language: 'vi' };
const wrap = (transport, extra) => ({
  active: 'work',
  profiles: { work: transport === 'ai-cli-wrapper'
    ? { transport, baseUrl: 'http://fixture.invalid/proxy/v1/runs/', workspaceId: 'test', provider: 'codex',
      tokenEnv: 'TEST_TOKEN', ...extra }
    : { transport, baseUrl: 'http://fixture.invalid/proxy/', model: 'codex', projectRef: 'content', ...extra } },
});
const jsonResponse = (data, status = 200) => Response.json(data, { status });
const frame = (event, data) => `event: ${event}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`;
const started = frame('run.started', { run_id: 'request-1', provider: 'codex' });
const delta = frame('text.delta', { text: JSON.stringify(fixturePlan) });
const completed = frame('run.completed', { run_id: 'request-1' });

async function project(t, custom = {}, env = { TEST_TOKEN: 'fixture-key' }) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit dữ liệu '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'cấu hình', 'contentkit.yaml');
  await mkdir(dirname(path));
  await writeFile(path, stringify({ schemaVersion: 1, ai: wrap('ai-cli-wrapper'), ...custom }));
  const config = await loadConfig(path, { cwd: root, env });
  return { config, path, root };
}

function chunkedSse(text) {
  const bytes = utf8.encode(text);
  let index = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      if (index === bytes.length) controller.close();
      else controller.enqueue(bytes.subarray(index, ++index));
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
}

function page(body, headers = {}, statusCode = 200) {
  return Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers });
}

const lookupFn = async () => [{ address: '93.184.215.14', family: 4 }];
const html = '<main><h1>Example Domain</h1><p>' + 'Đây là nguồn tham chiếu công khai về tên miền ví dụ. '.repeat(8) + '</p></main>';

test('HTTP wrapper JSON through an outside-directory custom template, file and URL provenance', async (t) => {
  const seen = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    seen.push({ url: req.url, token: req.headers.authorization, body: JSON.parse(body) });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ run_id: 'req-01', provider: 'codex', text: '\x60\x60\x60json\n' + JSON.stringify(fixturePlan) + '\n\x60\x60\x60' }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { config, root } = await project(t, {
    ai: wrap('ai-cli-wrapper'),
  }, { TEST_TOKEN: 'fixture-key', CONTENTKIT_AI_BASE_URL: `http://127.0.0.1:${server.address().port}/edge/` });
  const pack = join(root, 'mẫu của tôi');
  await mkdir(join(pack, 'assets'), { recursive: true });
  await writeFile(join(pack, 'template.yaml'), stringify({
    schemaVersion: 1, id: 'custom', version: '1.0.0', prompt: 'lời nhắc.md', assetsDir: 'assets',
    inputs: ['file', 'url', 'text'], languages: ['vi'], outputs: ['script', 'metadata'], outputSchema: 'slide-plan/v1',
  }));
  await writeFile(join(pack, 'lời nhắc.md'), 'Hãy soạn nội dung tiếng Việt.');
  await writeFile(join(pack, 'assets', 'domain-card.png'), 'test');
  await mkdir(config.paths.inputDirs[0]);
  const file = join(config.paths.inputDirs[0], 'văn bản.md');
  await writeFile(file, 'Bài viết ngày hôm nay');
  const app = createApp(config, { source: { lookupFn, request: async (url, address) => {
    assert.equal(address.address, '93.184.215.14');
    if (url.pathname === '/') return page('', { location: '/article' }, 302);
    return page(html, { 'content-type': 'text/html' });
  } } });
  for (const source of [
    { kind: 'file', value: file },
    { kind: 'url', value: 'https://example.com/' },
    { kind: 'text', value: 'Nội dung trực tiếp' },
  ]) {
    const run = await app.generate({ templatePath: pack, language: 'vi', source });
    assert.equal(run.state, 'completed');
    assert.equal(run.attempts[0].requestId, 'req-01');
    const directory = join(config.paths.runsDir, run.id);
    const snapshot = JSON.parse(await readFile(join(directory, 'source.json'), 'utf8'));
    assert.equal(snapshot.kind, source.kind);
    if (source.kind === 'url') {
      assert.equal(snapshot.provenance.finalUrl, 'https://example.com/article');
      assert.equal(snapshot.provenance.title, 'Example Domain');
    }
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'generation', 'metadata.json'))), fixturePlan.metadata);
    assert.equal((await app.resume(run.id)).attempts.length, 1);
    assert.doesNotMatch(await readFile(join(directory, 'run.json'), 'utf8'), /fixture-key/);
  }
  assert.equal(seen.length, 3);
  for (const call of seen) {
    assert.equal(call.url, '/edge/v1/runs');
    assert.equal(call.token, 'Bearer fixture-key');
    assert.equal(call.body.workspace_id, 'test');
    assert.equal(call.body.provider, 'codex');
    assert.equal(call.body.stream, false);
  }
});

test('wrapper SSE decodes fragmented UTF-8, CRLF, and commits only at completion', async (t) => {
  const { config } = await project(t, { ai: wrap('ai-cli-wrapper', { stream: true }) });
  const app = createApp(config, { fetch: async (url, { body }) => {
    assert.equal(url, 'http://fixture.invalid/proxy/v1/runs');
    assert.equal(JSON.parse(body).stream, true);
    return chunkedSse(started + delta + completed);
  } });
  const run = await app.generate(request);
  assert.equal(run.state, 'completed');
  assert.equal(run.attempts[0].requestId, 'request-1');
  // The first Slide run of the template wears the first hero skin of the legacy round-robin.
  assert.deepEqual(JSON.parse(await readFile(join(config.paths.runsDir, run.id, 'generation', 'plan.json'))),
    { ...fixturePlan, hero: 'repo-card' });
});

for (const [name, seen, expectedId] of [
  ['before run.started', '', undefined],
  ['after run.started', started, 'request-1'],
  ['after provider produced the full plan', started + delta, 'request-1'],
]) {
  test(`dispatch_unknown ${name} blocks automatic replay`, async (t) => {
    const { config } = await project(t, { ai: wrap('ai-cli-wrapper', { stream: true }) });
    let gatewayCalls = 0;
    const app = createApp(config, { fetch: async (url, init) => {
      if (init?.method === 'GET' && String(url).includes('/v1/attempts/')) {
        return jsonResponse({ detail: 'Attempt not found.' }, 404);
      }
      gatewayCalls++;
      if (gatewayCalls > 1) return chunkedSse(started + delta + completed);
      if (!seen) throw new Error('connection dropped');
      return chunkedSse(seen);
    } });
    let id;
    await assert.rejects(app.generate(request), (error) => {
      id = error.runId;
      return error.uncertain;
    });
    const run = await app.status(id);
    assert.equal(run.state, 'dispatch_unknown');
    assert.equal(run.attempts[0].requestId, expectedId);
    await assert.rejects(readFile(join(config.paths.runsDir, id, 'generation', 'plan.json')), { code: 'ENOENT' });
    await assert.rejects(app.resume(id), /resend-unknown/);
    assert.equal(gatewayCalls, 1);
    const repaired = await app.resume(id, { resendUnknown: true });
    assert.equal(repaired.state, 'completed');
    assert.equal(gatewayCalls, 2);
    assert.equal(repaired.attempts.length, 2);
  });
}

for (const status of [401, 403, 422, 429]) {
  test(`wrapper HTTP ${status} is recorded as a gateway rejection`, async (t) => {
    const { config } = await project(t);
    const app = createApp(config, { fetch: async () => jsonResponse({ detail: 'untrusted error body' }, status) });
    let id;
    await assert.rejects(app.generate(request), (error) => {
      id = error.runId;
      return error.code === (status === 429 ? 'busy' : `http_${status}`) && !error.uncertain;
    });
    assert.equal((await app.status(id)).state, 'failed');
  });
}

test('wrapper SSE busy keeps the ID without creating a plan', async (t) => {
  const { config } = await project(t, { ai: wrap('ai-cli-wrapper', { stream: true }) });
  const app = createApp(config, { fetch: async () => chunkedSse(frame('error', { run_id: 'busy-1', code: 'busy' })) });
  let id;
  await assert.rejects(app.generate(request), (error) => {
    id = error.runId;
    return error.code === 'busy';
  });
  const run = await app.status(id);
  assert.equal(run.state, 'failed');
  assert.equal(run.attempts[0].requestId, 'busy-1');
});

test('wrapper timeout and oversized response never commit a plan', async (t) => {
  const { config } = await project(t, { ai: wrap('ai-cli-wrapper', { timeoutSeconds: 0.05 }) });
  const app = createApp(config, { fetch: async (_, { signal }) => new Promise((_, reject) => {
    const hold = setInterval(() => {}, 50);
    signal.addEventListener('abort', () => {
      clearInterval(hold);
      reject(signal.reason);
    }, { once: true });
  }) });
  await assert.rejects(app.generate(request), { code: 'timeout', uncertain: true });
  const oversized = createApp(config, {
    fetch: async () => jsonResponse({ run_id: 'large', provider: 'codex', text: 'é'.repeat(1_000_001) }),
  });
  await assert.rejects(
    oversized.generate({ ...request, source: { kind: 'text', value: 'Nội dung thử nghiệm oversized' } }),
    { code: 'output_limit', uncertain: true },
  );
});

test('legacy JSON and SSE use configured prefix, model, project, and terminal behavior', async (t) => {
  for (const stream of [false, true]) {
    const { config } = await project(t, { ai: wrap('chat-completions', { stream }) });
    const app = createApp(config, { fetch: async (url, { body, headers }) => {
      assert.equal(url, 'http://fixture.invalid/proxy/v1/chat/completions');
      assert.equal(headers['X-Project'], 'content');
      assert.equal(JSON.parse(body).model, 'codex');
      if (!stream) return jsonResponse({ choices: [{ message: { content: JSON.stringify(fixturePlan) } }] });
      return chunkedSse(`data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(fixturePlan) } }] })}\n\ndata: [DONE]\n\n`);
    } });
    assert.equal((await app.generate(request)).state, 'completed');
  }
});

test('generation uses the three-beat plan only for a chibi-enabled template', async (t) => {
  const { config } = await project(t, { ai: wrap('chat-completions', { stream: false }) });
  const chibiPlan = JSON.parse(await readFile(
    new URL('../templates/editorial-chibi-vertical/examples/plan.json', import.meta.url),
  ));
  const prompts = [];
  const app = createApp(config, { fetch: async (_, { body }) => {
    const { messages } = JSON.parse(body);
    const prompt = messages.map(({ content }) => content).join('\n');
    prompts.push(prompt);
    const plan = prompts.length === 1 ? chibiPlan : fixturePlan;
    return jsonResponse({ choices: [{ message: { content: JSON.stringify(plan) } }] });
  } });
  const run = await app.generate({ ...request, template: 'editorial-chibi-vertical' });
  const saved = join(config.paths.runsDir, run.id, 'generation', 'plan.json');
  assert.deepEqual(JSON.parse(await readFile(saved, 'utf8')), chibiPlan);
  assert.equal((await app.generate(request)).state, 'completed');
  const chibiSchema = JSON.parse(prompts[0].match(/^Schema: (.+)$/m)[1]);
  assert.ok(chibiSchema.required.includes('flow'));
  assert.doesNotMatch(prompts[1], /flowLayout|^flow =/mu);
});

test('legacy accepts settled complete text when the server leaves SSE open', async (t) => {
  const { config } = await project(t, { ai: wrap('chat-completions', { stream: true, completeSettleSeconds: 0.02 }) });
  const app = createApp(config, { fetch: async (_, { signal }) => new Response(new ReadableStream({
    start(controller) {
      const hold = setInterval(() => {}, 50);
      controller.enqueue(utf8.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(fixturePlan) } }] })}\n\n`));
      signal.addEventListener('abort', () => {
        clearInterval(hold);
        controller.error(signal.reason);
      }, { once: true });
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } }) });
  assert.equal((await app.generate(request)).state, 'completed');
});

test('repair is bounded and truncation preserves full source snapshot', async (t) => {
  const { config } = await project(t, { generation: { maxPromptChars: 5000, repairAttempts: 1 } });
  const value = 'Việt Nam 🙌 '.repeat(1500);
  // The legacy slide prompt is fixed text; the budget bounds everything else, source included.
  const fixed = [...(await readFile(new URL('../templates/editorial-vertical/script-prompt.md', import.meta.url), 'utf8')).trim()].length;
  let calls = 0;
  const app = createApp(config, { fetch: async (_url, { body }) => {
    assert.ok([...JSON.parse(body).prompt].length - fixed <= 5000);
    calls++;
    return jsonResponse({ run_id: `request-${calls}`, provider: 'codex', text: calls === 1 ? '{}' : JSON.stringify(fixturePlan) });
  } });
  const run = await app.generate({ ...request, source: { kind: 'text', value } });
  assert.equal(run.attempts[0].code, 'invalid_plan');
  assert.ok(run.attempts[0].omittedSourceChars > 0);
  assert.equal(calls, 2);
  const snapshot = JSON.parse(await readFile(join(config.paths.runsDir, run.id, 'source.json')));
  assert.equal(snapshot.text, value.trim());
});

test('source blocks unsafe DNS and redirect destinations and falls back when Firecrawl fails', async (t) => {
  const { config } = await project(t, { source: { firecrawl: { tokenEnv: 'FIRE_KEY' } } }, { FIRE_KEY: 'raw-fire-key' });
  let direct = 0;
  const read = createSourceService(config, {
    lookupFn: async (name) => name === 'mixed.invalid' ? [{ address: '93.184.215.14' }, { address: '::ffff:127.0.0.1' }] : lookupFn(),
    fetchFn: async (_url, { headers }) => {
      assert.equal(headers.Authorization, 'Bearer raw-fire-key');
      return jsonResponse({}, 503);
    },
    request: async (url) => {
      direct++;
      if (url.pathname === '/redirection') return page('', { location: 'http://169.254.169.254/latest' }, 302);
      return page(html, { 'content-type': 'text/html' });
    },
  });
  await assert.rejects(read({ kind: 'url', value: 'https://mixed.invalid' }), /public IP/);
  await assert.rejects(read({ kind: 'url', value: 'http://[::1]/' }), /public IP/);
  await assert.rejects(read({ kind: 'url', value: 'https://example.com/redirection' }), /public IP/);
  const snapshot = await read({ kind: 'url', value: 'https://example.com/article' });
  assert.equal(snapshot.provenance.reader, 'direct');
  assert.equal(direct, 2);
});

test('file and pack symlinks cannot escape configured roots', async (t) => {
  const { config, root } = await project(t);
  await mkdir(config.paths.inputDirs[0]);
  const outside = join(root, 'outside.md');
  await writeFile(outside, 'unsafe');
  await symlink(outside, join(config.paths.inputDirs[0], 'inside.md'));
  const read = createSourceService(config);
  await assert.rejects(read({ kind: 'file', value: join(config.paths.inputDirs[0], 'inside.md') }), /outside configured/);
  const pack = join(root, 'pack');
  await mkdir(pack);
  await writeFile(join(pack, 'template.yaml'), stringify({
    schemaVersion: 1, id: 'outside', version: '1.0.0', inputs: ['text'], languages: ['vi'],
    outputs: ['script', 'metadata'], prompt: 'inside.md', outputSchema: 'content/v1',
  }));
  await symlink(outside, join(pack, 'inside.md'));
  await assert.rejects(resolveTemplate(pack), /Symlink leaves its root/);
});

test('source bounds response size, DNS deadline and concurrent readers', async (t) => {
  const { config } = await project(t);
  const url = { kind: 'url', value: 'https://example.com/' };
  const oversized = createSourceService(config, {
    lookupFn, request: async () => page('A'.repeat(2_000_001), { 'content-type': 'text/html' }),
  });
  await assert.rejects(oversized(url), /byte limit/);
  const timeout = createSourceService(config, { timeoutMs: 20, lookupFn: () => new Promise(() => {}) });
  const hold = setInterval(() => {}, 50);
  try {
    await assert.rejects(timeout(url), { name: 'TimeoutError' });
  } finally {
    clearInterval(hold);
  }
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const limited = createSourceService(config, {
    lookupFn, request: async () => {
      await gate;
      return page(html, { 'content-type': 'text/html' });
    },
  });
  const pending = Array.from({ length: 4 }, () => limited(url));
  await assert.rejects(limited(url), /four active/);
  release();
  await Promise.all(pending);
});

test('resume uses the captured template and atomically excludes a second owner', async (t) => {
  const { config, root } = await project(t);
  const pack = join(root, 'my-content');
  await mkdir(pack);
  await writeFile(join(pack, 'template.yaml'), stringify({
    schemaVersion: 1, id: 'content', version: '1.0.0', inputs: ['text'], languages: ['vi'],
    outputs: ['script', 'metadata'], prompt: 'prompt.md', outputSchema: 'content/v1',
  }));
  await writeFile(join(pack, 'prompt.md'), 'Original instructions');
  let calls = 0;
  let startedCall;
  let releaseCall;
  const startedGate = new Promise((resolve) => { startedCall = resolve; });
  const responseGate = new Promise((resolve) => { releaseCall = resolve; });
  const app = createApp(config, { fetch: async (_url, { body }) => {
    calls++;
    assert.match(JSON.parse(body).prompt, /Original instructions/);
    assert.doesNotMatch(JSON.parse(body).prompt, /Modified instructions/);
    if (calls === 1) return jsonResponse({}, 429);
    startedCall();
    await responseGate;
    return jsonResponse({
      run_id: 'content-v1', provider: 'codex',
      text: JSON.stringify({ schemaVersion: 1, language: 'vi', script: 'Nội dung cơ bản.', metadata: fixturePlan.metadata }),
    });
  } });
  let id;
  await assert.rejects(app.generate({ templatePath: pack, source: request.source, language: 'vi' }), (error) => {
    id = error.runId;
    return error.code === 'busy';
  });
  await writeFile(join(pack, 'prompt.md'), 'Modified instructions');
  const pending = app.resume(id);
  await startedGate;
  try {
    await assert.rejects(app.resume(id), /active in another/);
  } finally {
    releaseCall();
  }
  const result = await pending;
  assert.equal(result.state, 'completed');
  assert.equal(calls, 2);
  assert.equal(await readFile(join(config.paths.runsDir, id, 'generation', 'script.md'), 'utf8'), 'Nội dung cơ bản.\n');
});

test('duplicate installed and configured template versions fail before gateway dispatch', async (t) => {
  const { config } = await project(t);
  const pack = join(config.paths.templateDirs[0], 'duplicate');
  await mkdir(pack, { recursive: true });
  await writeFile(join(pack, 'template.yaml'), await readFile(new URL('../fixtures/m0/slide/template.yaml', import.meta.url)));
  const app = createApp(config, { fetch: () => assert.fail('duplicate template must fail before gateway dispatch') });
  await assert.rejects(app.generate(request), /Duplicate template editorial-vertical@1.0.0/);
});

test('wrapper terminal timeout is distinguished from an intermediary timeout', async (t) => {
  const { config } = await project(t);
  const wrapper = createApp(config, { fetch: async () => jsonResponse({ detail: { code: 'timeout', message: 'timed out' } }, 504) });
  await assert.rejects(wrapper.generate(request), { code: 'timeout', uncertain: false });
  const intermediary = createApp(config, { fetch: async () => new Response('<h1>Gateway timeout</h1>', { status: 504 }) });
  await assert.rejects(
    intermediary.generate({ ...request, source: { kind: 'text', value: 'Nội dung thử nghiệm intermediary' } }),
    { code: 'http_504', uncertain: true },
  );
});

test('doctor checks wrapper workspace rights and reports optional media diagnostics', async (t) => {
  const { config } = await project(t, {
    tts: {
      defaultProfileByLanguage: { vi: 'voice' },
      profiles: { voice: {
        engine: 'vieneu', language: 'vi', pythonBin: './bin/python', model: 'fixture-model',
        voice: { kind: 'reference', audioPath: './giọng/voice.wav' },
      } },
    },
  });
  await mkdir(dirname(config.tts.profiles.voice.voice.audioPath));
  await writeFile(config.tts.profiles.voice.voice.audioPath, 'fixture');
  const authorized = createApp(config, { fetch: async (url) => {
    assert.equal(url, 'http://fixture.invalid/proxy/v1/catalog');
    return jsonResponse({ entries: [{ workspace_id: 'test', provider: 'codex', status: 'configured' }] });
  } });
  const report = await authorized.doctor();
  assert.ok(report.ok);
  assert.equal(report.checks.find(({ name }) => name === 'tts.voice.voice.audioPath').state, 'ok');
  assert.equal(report.checks.find(({ name }) => name === 'tts.voice.pythonBin').state, 'unavailable');
  const unauthorized = createApp(config, { fetch: async () => jsonResponse({ entries: [] }) });
  assert.equal((await unauthorized.doctor()).ok, false);
});

test('source rate limit bounds sequential fetches in one app', async (t) => {
  const { config } = await project(t);
  const get = createSourceService(config, {
    lookupFn, request: async () => page(html, { 'content-type': 'text/html' }),
  });
  for (let index = 0; index < 20; index++) {
    await get({ kind: 'url', value: 'https://example.com/' });
  }
  await assert.rejects(get({ kind: 'url', value: 'https://example.com/' }), /20 URL requests/);
});

test('slide-plan/v1 keeps old plans valid and accepts the legacy role, motion, theme and hero fields', async () => {
  const { validate } = await import('../src/contracts/index.mjs');
  // A plan written before the legacy fields existed.
  assert.ok(validate('slide-plan/v1', structuredClone(fixturePlan)));
  const legacyShaped = {
    schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, hero: 'big-stat', captions: true,
    metadata: { title: 'Mẫu', description: 'Mẫu đầy đủ trường legacy.', hashtags: ['#Kit'] },
    scenes: [
      { id: 'hook', narration: 'Mở đầu.', role: 'hook', motion: 'punch', theme: 'release',
        layout: { kind: 'repo', heading: 'Một câu lệnh', repository: 'org/tool', subheading: 'Công cụ', stars: 4000, forks: 280,
          eyebrow: 'AIDEV REPO · TOOL', badge: 'MỚI', command: 'npx tool init',
          badges: [{ text: 'MIT', variant: 'mono' }, { text: 'Claude Code', variant: 'accent' }],
          stat: { value: '4000', unit: '★', label: 'sao GitHub' } } },
      { id: 'list', narration: 'Danh sách.', role: 'problem', motion: 'standard',
        layout: { kind: 'bullets', heading: 'Vấn đề', items: ['Chuỗi cũ', { text: 'Có trạng thái', status: 'fail', emoji: '⚠️' }] } },
      { id: 'flow', narration: 'Luồng.', role: 'mechanism', motion: 'standard',
        layout: { kind: 'workflow', heading: 'Luồng', steps: [
          { id: 'step-1', title: 'Nhận', detail: 'Nhận dữ liệu', status: 'ok' },
          { id: 'step-2', title: 'Ghi', detail: 'Ghi xuống đĩa', status: 'fail' }],
        edges: [{ from: 'step-1', to: 'step-2', broken: true, label: 'fail' }] } },
      { id: 'code', narration: 'Mã.', role: 'example', motion: 'calm',
        layout: { kind: 'code', heading: 'Mã', lang: 'ts', lines: Array.from({ length: 14 }, (_, index) => `line(${index});`),
          highlight: [13, 14] } },
      { id: 'quiz', narration: 'Câu hỏi.', role: 'cta', motion: 'punch',
        layout: { kind: 'quiz', heading: 'Chọn?', options: [{ key: 'A', text: 'Một' }, { key: 'B', text: 'Hai' }] } },
      { id: 'image', narration: 'Ảnh.', role: 'evidence',
        layout: { kind: 'image', heading: 'Ảnh', assetId: 'domain-card', alt: 'Ảnh', fit: 'cover-top', motion: 'still' } },
      { id: 'history', narration: 'Lịch sử.', role: 'context',
        layout: { kind: 'timeline', heading: 'Lịch sử', items: Array.from({ length: 6 }, (_, index) => ({ time: `v${index}`, label: 'Bản', emoji: '🚀' })) } },
      { id: 'words', narration: 'Từ khóa.', role: 'takeaway', layout: { kind: 'kinetic', phrases: ['Nhanh', 'Gọn'] } },
    ],
  };
  assert.ok(validate('slide-plan/v1', legacyShaped));
  for (const [path, value] of [['scenes/0/role', 'intro'], ['scenes/0/motion', 'fast'], ['scenes/0/theme', 'red'], ['hero', 'poster']]) {
    const broken = structuredClone(legacyShaped);
    const keys = path.split('/');
    keys.slice(0, -1).reduce((node, key) => node[key], broken)[keys.at(-1)] = value;
    assert.throws(() => validate('slide-plan/v1', broken), new RegExp(keys.at(-1)), path);
  }
});
