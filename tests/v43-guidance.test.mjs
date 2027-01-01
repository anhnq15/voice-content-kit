// V43: approved editorial guidance (docs/07-implementation/05-tasks/29-V43.md).
// The render half of V43-A, V43-E and V43-F is in v05-render-artifact.test.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { loadConfig } from '../src/config/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import { analyzeTrends } from '../src/pipeline/trends-analyze.mjs';
import { guidanceText, loadGuidance } from '../src/services/guidance.mjs';
import { buildPublishMeta } from '../src/services/media/artifact-v1.mjs';
import { writeEvidence } from '../src/services/trends/evidence-store.mjs';
import { buildPrompt } from '../src/services/trends/prompt.mjs';
import { cameraAnswer, facts, frameHtml, framePlanAnswer, slideAnswer, storyAnswer, tourPage } from './support/content-plans.mjs';

const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const TITLE = 'Chỉ dẫn biên tập đã duyệt';

const item = (guidanceId, stage, text) => ({ guidanceId, stage, text });
const ITEMS = [
  item('eg_open', 'script', 'Câu đầu nêu thẳng kết quả, không chào hỏi.'),
  item('eg_topic', 'topic_selection', 'Ưu tiên chủ đề có số đo cụ thể.'),
  item('eg_close', 'script', 'Câu kết là một câu hỏi.'),
];
const META = item('eg_title', 'meta', 'Tiêu đề có một con số.');

const slides = () => slideAnswer({ points: 6, words: 150 });
const answers = (prompt) => {
  if (prompt.includes('[HTML OUTLINE]') || prompt.includes('Camera phase.')) return cameraAnswer({ points: 6, words: 150 });
  if (prompt.includes('Page phase.')) return tourPage(8);
  if (prompt.includes('narrative quality gate') || prompt.includes('final UI quality gate')) return storyAnswer();
  if (prompt.includes('## PLANNING STATS')) return framePlanAnswer({ points: 6, words: 150 });
  if (prompt.includes('Frame')) return frameHtml;
  return slides();
};

/** A project, a fake Gateway that records every prompt, and the CLI. */
async function project(t, { answer = answers } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v43-'));
  const state = { answer, prompts: [] };
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url === '/v1/catalog') return res.end(JSON.stringify({ entries: [{ workspace_id: 'v43', provider: 'codex', status: 'ready' }] }));
    if (req.method === 'GET') return res.writeHead(404).end(JSON.stringify(req.url.startsWith('/v1/attempts/') ? { detail: 'Attempt not found.' } : { max_parallel: 1 }));
    const { prompt } = JSON.parse(body);
    state.prompts.push(prompt);
    return res.end(JSON.stringify({ run_id: `v43-${state.prompts.length}`, provider: 'codex', text: await state.answer(prompt, state.prompts.length) }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(root, 'contentkit.yaml'), stringify({
    schemaVersion: 1,
    ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: `http://127.0.0.1:${server.address().port}`, provider: 'codex', workspaceId: 'v43', stream: false,
    } } },
  }));
  async function cli(...args) {
    const child = spawn(process.execPath, [cliPath, ...args, '--json'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const [code] = await once(child, 'close');
    assert.ok(stdout.trim(), stderr);
    return { code, output: validate('command-result/v1', JSON.parse(stdout)), stderr };
  }
  const file = async (name, value) => {
    await writeFile(join(root, name), typeof value === 'string' ? value : JSON.stringify(value));
    return join(root, name);
  };
  const guidance = (name, items) => file(name, { schemaVersion: 1, revision: 1, items });
  /** `generate` of one template; the prompts it sent and its envelope. */
  async function generate(template, ...flags) {
    // Content mode refuses a source of fewer than three facts.
    const text = flags.includes('--video-settings') ? facts.join(' ') : 'Nội dung nguồn cố định.';
    const before = state.prompts.length;
    const result = await cli('generate', '--template', template, '--text', text, '--rerender', ...flags);
    return { ...result, data: result.output.data, prompts: state.prompts.slice(before) };
  }
  const saved = async (id) => JSON.parse(await readFile(join(root, 'data/runs', id, 'run.json'), 'utf8'));
  return { root, state, cli, file, guidance, generate, saved };
}

const blockOf = (prompt) => prompt.slice(prompt.indexOf(TITLE)).split('\n\n')[0];
// A Frame plan puts a rule under its extra blocks. Without another extra block, the rule comes with this one.
const without = (prompt, plain) => {
  const block = `${blockOf(prompt)}\n\n`;
  const removed = stable(prompt.replace(block, ''));
  return removed === stable(plain) ? removed : stable(prompt.replace(`${block}---\n\n`, ''));
};
const stable = (prompt) => prompt.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/gu, 'TIME');

test('V43: loadGuidance keeps file order and guidanceText holds at most 1.200 characters of text', async (t) => {
  const p = await project(t);
  const path = await p.guidance('all.json', [META, ...ITEMS, item('eg_lines', 'script', 'Dòng một.\n\n  Dòng hai.')]);
  const loaded = await loadGuidance(path);
  assert.equal(loaded.digest, createHash('sha256').update(await readFile(path)).digest('hex'));
  const lines = guidanceText(loaded.byStage, ['script', 'meta']).split('\n');
  assert.ok(lines[0].startsWith(TITLE));
  assert.deepEqual(lines.slice(1), ['- (tiêu đề, mô tả, hashtag) Tiêu đề có một con số.', '- Câu đầu nêu thẳng kết quả, không chào hỏi.',
    '- Câu kết là một câu hỏi.', '- Dòng một. Dòng hai.']);
  assert.match(guidanceText(loaded.byStage, ['topic_selection']), /số đo cụ thể/u);
  assert.equal(guidanceText(loaded.byStage, ['nothing']), '');

  // The four items of 300 characters Studio may send all fit; a fifth one does not.
  const long = (n) => item(`eg_${n}`, 'script', `${n}`.repeat(300));
  const five = await loadGuidance(await p.guidance('five.json', [1, 2, 3, 4, 5].map(long)));
  assert.equal(guidanceText(five.byStage, ['script']).split('\n').length, 5);
});

test('V43-A: generate puts the script and meta items in the prompt, not the topic_selection item', async (t) => {
  const p = await project(t);
  const path = await p.guidance('g.json', [...ITEMS, META]);
  const run = await p.generate('slide-mixed-a', '--guidance', path);
  assert.equal(run.code, 0, JSON.stringify(run.output));
  const [prompt] = run.prompts;
  for (const text of [ITEMS[0].text, ITEMS[2].text, META.text]) assert.ok(prompt.includes(text), text);
  assert.ok(!prompt.includes(ITEMS[1].text));
  assert.deepEqual(run.data.guidanceIds, ['eg_open', 'eg_close', 'eg_title']);
  assert.equal(run.data.guidanceDigest, createHash('sha256').update(await readFile(path)).digest('hex'));
  assert.equal(run.data.warnings, undefined);
  const status = await p.cli('status', '--run-id', run.data.runId);
  assert.deepEqual(status.output.data.guidanceIds, run.data.guidanceIds);
});

for (const [template, extra] of [['slide-mixed-a', []], ['editorial-vertical', []], ['frame-ai', []],
  ['slide-mixed-a', ['--video-settings', '{"durationPolicy":"content"}']],
  ['frame-ai', ['--video-settings', '{"durationPolicy":"content"}']]]) {
  test(`V43-B: ${template} ${extra.join(' ')} sends the same prompt but the block`, async (t) => {
    const p = await project(t);
    const path = await p.guidance('g.json', ITEMS);
    const plain = await p.generate(template, ...extra);
    const guided = await p.generate(template, ...extra, '--guidance', path);
    assert.ok(plain.prompts.length && !plain.prompts.some((prompt) => prompt.includes(TITLE)));
    assert.ok(guided.prompts[0].includes(TITLE), 'the first prompt holds the block');
    assert.equal(without(guided.prompts[0], plain.prompts[0]), stable(plain.prompts[0]));
    // The narrative review of a Frame plan takes it too; the page design steps do not.
    if (template === 'frame-ai') {
      assert.ok(guided.prompts.some((prompt) => prompt.includes('narrative quality gate') && prompt.includes(ITEMS[0].text)));
      for (const prompt of guided.prompts) {
        assert.equal(prompt.includes(TITLE), /## PLANNING STATS|narrative quality gate/u.test(prompt), prompt.slice(0, 200));
      }
    }
    for (const key of ['guidanceDigest', 'guidanceIds']) assert.equal(plain.data?.[key], undefined, key);
  });
}

test('V43-B: a file with no item for the script changes nothing, and the trend prompt is unchanged', async (t) => {
  const p = await project(t);
  const plain = await p.generate('slide-mixed-a');
  const topicOnly = await p.generate('slide-mixed-a', '--guidance', await p.guidance('g.json', [ITEMS[1]]));
  assert.equal(stable(topicOnly.prompts[0]), stable(plain.prompts[0]));
  assert.equal(topicOnly.data.guidanceIds, undefined);
  assert.equal((await p.saved(topicOnly.data.runId)).generation.guidance, undefined);
  const input = { evidenceId: 'ev_1', research: true };
  assert.equal(buildPrompt({ ...input, guidance: '' }), buildPrompt(input));
});

test('V43-C: a bad file is refused before a request ID is taken and before the AI is called', async (t) => {
  const p = await project(t);
  const files = [
    await p.guidance('long.json', [item('eg_1', 'script', 'a'.repeat(301))]),
    await p.guidance('stage.json', [item('eg_1', 'story', 'Một.')]),
    await p.guidance('id.json', [item('x', 'script', 'Một.')]),
    await p.file('extra.json', { schemaVersion: 1, revision: 1, items: [], note: 'x' }),
    await p.file('broken.json', '{'),
    join(p.root, 'absent.json'),
  ];
  for (const [index, path] of files.entries()) {
    for (const command of [['run', '--template', 'slide-mixed-a', '--text', 'Nội dung.'], ['generate', '--template', 'slide-mixed-a', '--text', 'Nội dung.'],
      ['trends', 'analyze', '--evidence-id', 'ev_1']]) {
      const id = `v43-c-${index}-${command[0]}`;
      const { code, output } = await p.cli(...command, '--guidance', path, '--request-id', id);
      assert.deepEqual([code, output.error.code], [2, 'invalid_argument'], `${command[0]} ${path}`);
      assert.equal((await p.cli('status', '--lookup-request-id', id)).output.error.code, 'not_found');
    }
  }
  assert.equal(p.state.prompts.length, 0);
});

test('V43-D: guidance against the template does not relax the plan check', async (t) => {
  const short = JSON.parse(slides());
  short.slides = short.slides.slice(0, 2);
  const p = await project(t, { answer: (_prompt, call) => (call === 1 ? JSON.stringify(short) : slides()) });
  const path = await p.guidance('g.json', [item('eg_one', 'script', 'Chỉ viết đúng hai cảnh.')]);
  const run = await p.generate('slide-mixed-a', '--guidance', path);
  assert.equal(run.code, 0, JSON.stringify(run.output));
  assert.equal(run.prompts.length, 2, 'the short plan goes to the repair round');
  assert.match(run.prompts[1], /CORRECTION/u);
  assert.ok(run.prompts[1].includes('Chỉ viết đúng hai cảnh.'));
  assert.ok(run.prompts[0].includes('theo mẫu'), 'the block says the rules of the template win');
});

test('V43-E: the same request ID with another file is a conflict', async (t) => {
  const p = await project(t);
  const one = await p.guidance('one.json', ITEMS);
  const two = await p.guidance('two.json', [META]);
  const send = (...flags) => p.cli('generate', '--template', 'slide-mixed-a', '--text', 'Nội dung.', '--request-id', 'v43-e', ...flags);
  const first = await send('--guidance', one);
  assert.equal(first.code, 0, JSON.stringify(first.output));
  const other = await send('--guidance', two);
  assert.deepEqual([other.code, other.output.error.code], [3, 'request_conflict']);
  const bare = await send();
  assert.deepEqual([bare.code, bare.output.error.code], [3, 'request_conflict'], 'the bound request had guidance');
  const again = await send('--guidance', one);
  assert.equal(again.output.data.runId, first.output.data.runId);
  assert.deepEqual(again.output.data.guidanceIds, first.output.data.guidanceIds);
  assert.equal(p.state.prompts.length, 1);
});

test('V43-E: a request of a run without guidance keeps its payload digest', async (t) => {
  const p = await project(t);
  assert.equal((await p.cli('generate', '--template', 'slide-mixed-a', '--text', 'Nội dung.', '--request-id', 'v43-old')).code, 0);
  const [name] = (await readdir(join(p.root, 'data/runs/.requests'))).filter((entry) => entry.endsWith('.json'));
  const record = JSON.parse(await readFile(join(p.root, 'data/runs/.requests', name), 'utf8'));
  // The digest the kit wrote before V43 for this command.
  assert.equal(record.payloadDigest, createHash('sha256').update(JSON.stringify({ command: 'generate', payload: {
    language: 'vi', source: { kind: 'text', value: 'Nội dung.' }, template: 'slide-mixed-a', templatePath: null } })).digest('hex'));
});

test('V43-F: publish-meta takes the IDs from the run, not from --publish-meta', () => {
  const plan = { metadata: { title: 'T', description: 'D', hashtags: [] } };
  const guidance = { digest: 'a'.repeat(64), ids: ['eg_1'] };
  const forged = { guidanceDigest: 'b'.repeat(64), guidanceIds: ['eg_forged'] };
  const meta = buildPublishMeta(plan, forged, { guidance });
  assert.deepEqual([meta.guidanceDigest, meta.guidanceIds], [guidance.digest, guidance.ids]);
  assert.deepEqual(Object.keys(buildPublishMeta(plan, forged)), ['schemaVersion', 'title', 'description', 'hashtags']);
});

test('V43-G: a generated Tour takes the guidance in the narration step, not in the page step, and says so', async (t) => {
  const p = await project(t);
  const path = await p.guidance('g.json', ITEMS);
  // The theme of a Tour rotates with the history, so the run to compare with has a project of its own.
  const plain = await (await project(t)).generate('html-tour-generated');
  const guided = await p.generate('html-tour-generated', '--guidance', path);
  assert.equal(guided.code, 0, JSON.stringify(guided.output));
  assert.equal(stable(guided.prompts[0]), stable(plain.prompts[0]), 'the page prompt is unchanged');
  assert.ok(guided.prompts[1].includes(ITEMS[0].text));
  assert.deepEqual(guided.data.warnings, [{ code: 'guidance_unsupported_template' }]);
  assert.equal(plain.data.warnings, undefined);
  const topicOnly = await p.generate('html-tour-generated', '--guidance', await p.guidance('t.json', [ITEMS[1]]));
  assert.equal(topicOnly.data.warnings, undefined);
});

test('V43: items over the limit are left out with guidance_truncated', async (t) => {
  const p = await project(t);
  const long = (n) => item(`eg_${n}`, 'script', `${n}`.repeat(300));
  const run = await p.generate('slide-mixed-a', '--guidance', await p.guidance('g.json', [1, 2, 3, 4, 5].map(long)));
  assert.deepEqual(run.data.guidanceIds, ['eg_1', 'eg_2', 'eg_3', 'eg_4']);
  assert.deepEqual(run.data.warnings, [{ code: 'guidance_truncated' }]);
  assert.ok(!run.prompts[0].includes('5'.repeat(300)));
});

test('V43: resume and regenerate-draft keep the guidance the run started with', async (t) => {
  let broken = true;
  const p = await project(t, { answer: () => (broken ? 'không phải JSON' : slides()) });
  const path = await p.guidance('g.json', ITEMS);
  const failed = await p.cli('generate', '--template', 'slide-mixed-a', '--text', 'Nội dung.', '--guidance', path, '--request-id', 'v43-r');
  assert.notEqual(failed.code, 0);
  const runId = (await p.cli('status', '--lookup-request-id', 'v43-r')).output.data.runId;
  await p.guidance('g.json', [item('eg_new', 'script', 'Chỉ dẫn viết sau khi run đã tạo.')]);
  broken = false;
  const before = p.state.prompts.length;
  const resumed = await p.cli('resume', '--run-id', runId);
  assert.equal(resumed.code, 0, JSON.stringify(resumed.output));
  assert.ok(p.state.prompts[before].includes(ITEMS[0].text) && !p.state.prompts[before].includes('sau khi run đã tạo'));
  assert.deepEqual(resumed.output.data.guidanceIds, ['eg_open', 'eg_close']);

  const child = await p.cli('regenerate-draft', '--run-id', runId, '--request-id', 'v43-child');
  assert.equal(child.code, 0, JSON.stringify(child.output));
  assert.ok(p.state.prompts.at(-1).includes(ITEMS[0].text));
  assert.deepEqual((await p.saved(child.output.data.runId)).generation.guidance.ids, ['eg_open', 'eg_close']);

  const plan = await p.file('edited.json', await readFile(join(p.root, 'data/runs', runId, 'generation/plan.json'), 'utf8'));
  const edited = await p.cli('revise-draft', '--run-id', runId, '--plan', plan, '--request-id', 'v43-edit');
  assert.equal(edited.code, 0, JSON.stringify(edited.output));
  assert.deepEqual((await p.saved(edited.output.data.runId)).generation.guidance.ids, ['eg_open', 'eg_close']);
});

test('V43: a series episode takes the guidance through its run, and series plan takes no flag', async (t) => {
  const draft = JSON.stringify({ seriesTitle: 'Chuỗi', episodeCount: 2, episodes: [1, 2].map((index) => ({
    episodeIndex: index, title: `Tập ${index}/2`, focusSummary: `Trọng tâm ${index}`, keyPoints: [`Ý ${index}`], sourceExcerpts: [],
    openingBridge: index === 1 ? null : 'Nối tiếp.', closingHook: 'Đón xem.', targetSeconds: 120,
  })) });
  const p = await project(t, { answer: (prompt) => (prompt.includes('lập dàn ý') ? draft : slides()) });
  const path = await p.guidance('g.json', ITEMS);
  const source = ['--template', 'slide-mixed-a', '--text', 'Bài dài về hệ thống.'];
  assert.equal((await p.cli('series', 'plan', ...source, '--guidance', path)).output.error.code, 'invalid_arguments');
  const { seriesId } = (await p.cli('series', 'plan', ...source)).output.data;
  const before = p.state.prompts.length;
  await p.cli('generate', ...source, '--video-settings', '{"contentMode":"short_series"}', '--series-id', seriesId, '--episode-index', '2',
    '--guidance', path);
  assert.ok(p.state.prompts[before].includes(ITEMS[0].text));
});

test('V43: ai-profiles reports supportsGuidance', async (t) => {
  const p = await project(t);
  assert.equal((await p.cli('ai-profiles')).output.data.supportsGuidance, true);
});

// ---------------------------------------------------------------- trends ----

const EVIDENCE = { schemaVersion: 1, evidenceId: 'ev_43', collectedAtUtc: '2026-12-26T00:00:00Z', configDigest: 'a'.repeat(64),
  signals: [], warnings: [] };
const REPORT = { schemaVersion: 1, trendReportId: 'tr_x', evidenceId: 'ev_43', generatedAtUtc: '2026-12-26T00:00:00Z',
  validUntilUtc: '2026-12-27T00:00:00Z', provider: 'codex', researchMode: 'web', groups: [], droppedOffNiche: 0, warnings: [] };

test('V43-A V43-B V43-E: trends analyze takes the topic_selection items only', async (t) => {
  const p = await project(t);
  const config = await loadConfig('contentkit.yaml', { cwd: p.root, env: {} });
  await writeEvidence(EVIDENCE, { dir: config.paths.trendsDir });
  const path = await p.guidance('g.json', [...ITEMS, META]);
  p.state.answer = () => JSON.stringify(REPORT);
  const analyze = async (requestId, file) => analyzeTrends(config, { evidenceId: 'ev_43', requestId,
    ...(file && { guidance: await loadGuidance(file) }) });
  await analyze('v43-plain');
  await analyze('v43-guided', path);
  const [plain, guided] = p.state.prompts;
  assert.ok(guided.includes(ITEMS[1].text));
  for (const text of [ITEMS[0].text, ITEMS[2].text, META.text]) assert.ok(!guided.includes(text), text);
  assert.equal(guided.replace(`\n${blockOf(guided)}\n\n`, ''), plain);
  assert.equal(plain, buildPrompt({ evidenceId: 'ev_43', research: true }));
  await assert.rejects(analyze('v43-guided', await p.guidance('o.json', [META])), { code: 'request_conflict' });

  // The CLI passes the flag on.
  const { code, output } = await p.cli('trends', 'analyze', '--evidence-id', 'ev_43', '--guidance', path, '--request-id', 'v43-cli');
  assert.equal(code, 0, JSON.stringify(output));
  assert.equal(p.state.prompts.at(-1), guided);
});
