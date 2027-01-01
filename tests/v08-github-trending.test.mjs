import assert from 'node:assert/strict';
import { TrendingRevision, trendingPrompt, validateTrendingPlan } from '../src/services/trending-editorial.mjs';
import { spawn } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import {
  canonicalizeGitHubRepo,
  createApp,
  createHistoryStore,
  loadConfig,
  normalizeSourceText,
  parseGitHubTrendingHtml,
  resolveTemplate,
  SourceSecurityError,
} from '../src/app/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import { sha256 } from '../src/services/files.mjs';
import { builtInTemplates } from '../src/services/template.mjs';

const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const fixtureSlidePlan = JSON.parse(await readFile(new URL('../fixtures/m0/slide/plan.json', import.meta.url), 'utf8'));
const publicLookup = async () => [{ address: '93.184.215.14', family: 4 }];

const fixtureContentPlan = {
  schemaVersion: 1,
  language: 'vi',
  metadata: {
    title: 'Khám phá kho lưu trữ org/demo trên GitHub Trending',
    description: 'Bản tổng hợp nội dung kỹ thuật cho chế độ HTML Tour và Frame.',
    hashtags: ['#github', '#trending', '#opensource'],
  },
  script: 'Đây là kịch bản nội dung tiếng Việt được tạo từ README chuẩn hóa của kho lưu trữ org/demo.',
};

test('Repo Card reads later README sections and revises a short GitHub Trending plan', async (t) => {
  const command = 'npm install @org/demo';
  const readme = [
    '# Demo', 'Demo kiểm tra nội dung từ kho lưu trữ và đưa kết quả về quy trình review.',
    '## Features', 'Demo phân tích đường dẫn nguồn và xác thực đầu ra. '.repeat(360),
    '## Installation', '```sh', `${command} # npm package`, '```',
    '## Quick start', 'Chạy `/demo-check` trước khi mở pull request để kiểm tra báo cáo và xem lỗi theo từng tệp.',
    '## Benchmark', 'Fixture ghi nhận 12 kết quả hợp lệ và 7 kết quả cần xem lại.',
    '## Limitations', 'The offline mode requires a previously downloaded repository.',
  ].join('\n');
  const fixture = await createFixtureHttpServer(t, async ({ host, url, res }) => {
    res.setHeader('Content-Type', host === 'github.com' ? 'text/html' : 'text/plain');
    res.end(host === 'github.com'
      ? renderTrendingHtml([{ owner: 'org', repo: url.startsWith('/trending/python') ? 'next' : 'demo', description: 'Demo repository' }])
      : readme);
  });
  const description = 'Demo kiểm tra đầu vào và trả báo cáo theo từng tệp để người duyệt xác định phần thay đổi cần xem lại.';
  const scenes = [
    { kind: 'repo', heading: 'Demo', repository: 'org/demo', subheading: 'Kiểm tra trước khi review' },
    { kind: 'workflow', heading: 'Quy trình kiểm tra', steps: [
      { title: 'Đầu vào', detail: 'Mã nguồn' }, { title: 'Đầu ra', detail: 'Báo cáo' },
    ] },
    { kind: 'code', heading: 'Cài đặt và chạy thử', lines: [command, '/demo-check'] },
    ...['Tình huống', 'Thao tác', 'Kết quả', 'Giới hạn', 'Kết luận'].map((heading) => ({ kind: 'title', heading })),
  ].map((layout, index) => ({
    id: `scene-${index}`,
    narration: `${layout.heading} ${Array(3).fill(description).join(' ')}`,
    layout,
  }));
  const plan = {
    schemaVersion: 1, language: 'vi', narration: { language: 'vi' },
    metadata: fixtureContentPlan.metadata, scenes,
  };
  const compareAiPlan = {
    title: 'So sánh org/demo',
    narrativeContractVersion: 1,
    musicMood: 'technology',
    hookVariants: [
      { id: 'question', text: 'org/demo xử lý kiểm tra mã ra sao?' },
      { id: 'result', text: 'Kiểm tra đầu vào tự động bằng một lệnh' },
      { id: 'contrarian', text: 'Đừng duyệt tay từng tệp như trước nữa' },
    ],
    selectedHook: 'question',
    sourceCoverage: [{ topic: 'org/demo', frameIds: ['intro', 'verdict'] }],
    frames: [
      {
        id: 'intro', role: 'hook', layout: 'comparison', motion: 'punch', transition: 'cut',
        captionStyle: 'impact', safeZoneProfile: 'universal-short',
        presenterSegments: [
          { state: 'neutral', text: 'Đối chiếu quy trình kiểm tra mã nguồn.' },
          { state: 'a', text: 'Cách cũ mất công duyệt từng tệp.' },
          { state: 'b', text: 'org/demo tự chạy qua npm install.' },
        ],
        narration: 'Đối chiếu quy trình kiểm tra mã nguồn. Cách cũ mất công duyệt từng tệp. org/demo tự chạy qua npm install.',
        boundaryAfter: { kind: 'payoff', bridge: 'org/demo tự chạy qua npm install.' },
        brief: 'Hai cột so sánh quy trình cũ và org/demo kèm lệnh cài đặt.',
      },
      {
        id: 'verdict', role: 'takeaway', layout: 'cta', motion: 'calm', transition: 'fade',
        captionStyle: 'clean', safeZoneProfile: 'universal-short',
        presenterSegments: [{ state: 'neutral', text: 'Dùng org/demo cho nhóm cần kiểm tra trước khi review.' }],
        narration: 'Dùng org/demo cho nhóm cần kiểm tra trước khi review.',
        brief: 'Kết luận ai nên dùng org/demo.',
      },
    ],
    tiktokMetadata: { title: 'org/demo', hashtags: ['devnguoilao', 'anhnq41'], description: 'Giới thiệu org/demo.' },
  };
  const compareAiHtml = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{width:1080px;height:1920px;background:#0a0f1c;color:#fff;font-family:sans-serif;position:relative;overflow:hidden}
.board{position:absolute;left:48px;top:180px;width:984px;display:grid;grid-template-columns:1fr 1fr;gap:24px}
.choice-card{background:#152238;border-radius:24px;padding:32px}
.explainer-callout{position:absolute;left:48px;top:900px;width:984px;padding:24px;background:#152238;border-radius:16px}
.presenter-stage{position:absolute;left:0;right:0;bottom:260px;height:320px;display:flex;justify-content:center}
.presenter-stage img{height:320px;width:auto;opacity:0}
</style></head><body>
<div class="board"><div id="card-a" class="choice-card"><div class="choice-title">Cách cũ</div></div><div id="card-b" class="choice-card"><div class="choice-title">org/demo</div></div></div>
<div class="explainer-callout">So sánh trực tiếp quy trình kiểm tra mã nguồn.</div>
<div class="presenter-stage"><img id="presenter-neutral" src="assets/center.png" alt=""><img id="presenter-a" src="assets/left.png" alt=""><img id="presenter-b" src="assets/right.png" alt=""></div>
<script>const tl=gsap.timeline({paused:true});tl.to('#presenter-neutral',{opacity:1,duration:0.2});window.__timelines=window.__timelines||{};window.__timelines.main=tl;window.__hvPlayAll=()=>tl.play(0);</script>
</body></html>`;
  const chartAiHtml = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{width:1080px;height:1920px;background:#f7f5ef;color:#111;font-family:sans-serif;padding:200px 96px}
</style></head><body><h1>Kết quả kiểm tra</h1><p>12 tệp hợp lệ · 7 mục cần xem lại</p></body></html>`;
  let frameMode = null;
  const gw = await createMockGateway(t, async ({ req, res, callIndex }) => {
    const prompt = String(gw.dispatches.at(-1)?.body?.prompt ?? '');
    let text;
    if (frameMode) {
      if (prompt.includes('input-to-frames')) text = JSON.stringify(compareAiPlan);
      else if (prompt.includes('narrative quality gate') || prompt.includes('final UI quality gate')) {
        text = JSON.stringify({ status: 'pass', fixes: [], summary: 'ok' });
      } else {
        text = frameMode === 'compare' ? compareAiHtml : chartAiHtml;
      }
    } else {
      const answer = { ...plan, scenes: callIndex === 1 ? [{ ...scenes[0], narration: 'Chỉ một cảnh.' }] : scenes };
      text = JSON.stringify(answer);
    }
    res.end(JSON.stringify({ run_id: `repo-card-${callIndex}`, provider: 'codex', text }));
  });
  const project = await createTempProject(t, { baseUrl: gw.baseUrl });
  const app = createApp(project.config, { source: { lookupFn: publicLookup, request: fixture.bridgeRequest } });
  const { items: [item] } = await app.collect({ kind: 'github-trending', limit: 1 });
  const request = { source: { kind: 'snapshot', value: item.snapshotId }, language: 'vi' };
  await assert.rejects(app.generate({ ...request, template: 'editorial-chibi-vertical' }), /repo-card/);
  assert.equal(gw.getCalls(), 0);
  // The plan is written for tempo 1.5; a draft without a voice profile would be written for 1.
  const run = await app.generate({ ...request, template: 'repo-card' }, { videoSettings: { tempo: 1.5 } });
  assert.equal(run.state, 'completed');
  assert.equal(gw.getCalls(), 2);
  assert.match(gw.dispatches[0].body.prompt, /npm install @org\/demo/);
  assert.match(gw.dispatches[0].body.prompt, /offline mode requires a previously downloaded repository/);
  assert.match(gw.dispatches[1].body.prompt, /1 cảnh/);
  // repo-tour and repo-frame generate AI pages in repo mode; their prompts are covered in v14 and v11.
  const next = await app.collect({ kind: 'github-trending', limit: 1, action: 'render', template: 'repo-card', onlyNew: true });
  assert.equal(next.items[0].sourceKey, 'github:org/next');
  assert.equal(next.items[0].provenance.window, 'daily:python');
  assert.equal(next.provenance.alreadyUsedCount, 1);
  const chibiProfileHash = sha256('presenter A');
  const history = createHistoryStore(project.config);
  history.reserve({ runId: 'held-tour', workflowScope: 'studio-test', sourceKey: 'github:org/demo',
    templateId: 'repo-tour', language: 'vi', presentation: { chibi: true, chibiProfileHash } });
  history.updateStatus('held-tour', 'failed');
  for (const hash of [chibiProfileHash, sha256('presenter B')]) {
    const picked = await app.collect({ kind: 'github-trending', limit: 1, action: 'render', template: 'repo-tour',
      workflowScope: 'studio-test', onlyNew: true, presentation: { chibi: true }, chibiProfileHash: hash });
    assert.equal(picked.items[0].sourceKey, hash === chibiProfileHash ? 'github:org/next' : 'github:org/demo');
  }
  const catalog = await app.listTemplates({ details: true });
  assert.equal(catalog.filter(({ id, composition, githubTrendingEditorial }) => composition === 'frame'
    && githubTrendingEditorial && id !== 'repo-frame').length, 28);
  frameMode = 'compare';
  const template = 'frame-compare-a-b';
  const presentation = { chibi: false };
  const callsBeforeCompare = gw.getCalls();
  const native = await app.generate({ ...request, template, presentation });
  assert.equal(native.state, 'completed');
  assert.equal(native.template, 'frame-compare-a-b@1.0.0');
  assert.match(gw.dispatches[callsBeforeCompare].body.prompt, /npm install @org\/demo/);
  assert.match(gw.dispatches[callsBeforeCompare].body.prompt, /presenterSegments/);
  for (const chibi of [false, true]) {
    const result = await app.collect({ kind: 'github-trending', limit: 1, action: 'render', template, onlyNew: true, presentation: { chibi } });
    assert.equal(result.items[0].sourceKey, chibi ? 'github:org/demo' : 'github:org/next');
  }
  frameMode = 'chart';
  const chart = { ...request, template: 'frame-data-chart-nyt' };
  assert.equal((await app.generate(chart)).state, 'completed');
});

test('Trending accepts documented plugin installers and preserves exact command evidence in the prompt', () => {
  const command = 'claude plugin install sample-plugin@official';
  const source = {
    sourceKey: 'github:org/sample',
    provenance: { repo: { displayName: 'org/sample' } },
    text: `# Demo\nUse the installer for your editor.\n\n\`\`\`sh\n${command}\n\`\`\`\n`,
  };
  const plan = { scenes: [
    { kind: 'repo', repository: 'org/sample' },
    { kind: 'workflow' },
    { kind: 'code', lines: [command] },
    ...Array.from({ length: 4 }, () => ({ kind: 'title' })),
  ].map((layout, index) => ({ layout, narration: `Một ví dụ ở cảnh ${index}.` })) };
  assert.ok(validateTrendingPlan(plan, source, 1.5, true) > 0);
  assert.ok(trendingPrompt(1.5, '', source.text).includes(command));
  plan.scenes[2].layout.lines = ['claude plugin install different-plugin@official'];
  assert.throws(() => validateTrendingPlan(plan, source, 1.5, true), /chép nguyên văn/u);
});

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

function renderTrendingHtml(entries) {
  const articles = entries.map((entry) => {
    const href = entry.href ?? `/${entry.owner}/${entry.repo}`;
    const label = entry.label ?? `${entry.owner} / ${entry.repo}`;
    const desc = entry.description !== undefined ? `<p class="col-9 color-fg-muted my-1 pr-4">${entry.description}</p>` : '';
    const lang = entry.language ? `<span itemprop="programmingLanguage">${entry.language}</span>` : '';
    const stars = entry.stars !== undefined
      ? `<a href="/${entry.owner}/${entry.repo}/stargazers">${entry.stars}</a>`
      : '';
    return `<article class="Box-row">
  <h2 class="h3 lh-condensed"><a href="${href}">${label}</a></h2>
  ${desc}
  ${lang}
  ${stars}
</article>`;
  }).join('\n');
  return `<!doctype html><html><body>${articles}</body></html>`;
}

async function createFixtureHttpServer(t, handler) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const host = req.headers['x-fixture-host'] ?? req.headers.host ?? '';
    requests.push({ method: req.method, host, url: req.url });
    await handler({ req, res, host, url: req.url, requests });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;

  // Routes validated public URLs (after publicAddress SSRF check) to our real local HTTP server.
  function bridgeRequest(url, address, signal) {
    assert.equal(address.address, '93.184.215.14', 'publicAddress must validate & pin public IP before request');
    return new Promise((resolve, reject) => {
      const req = httpRequest({
        hostname: '127.0.0.1',
        port,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        signal,
        headers: {
          Host: url.host,
          'x-fixture-host': url.host,
          Accept: 'text/html,text/plain,text/markdown',
          'Accept-Encoding': 'identity',
        },
      }, resolve);
      req.on('error', reject);
      req.end();
    });
  }

  return { port, requests, bridgeRequest };
}

async function createMockGateway(t, handler) {
  let calls = 0;
  const dispatches = [];
  const server = createServer(async (req, res) => {
    calls++;
    let body = '';
    for await (const chunk of req) body += chunk;
    const parsedBody = body ? JSON.parse(body) : null;
    dispatches.push({ callIndex: calls, body: parsedBody });
    await handler({ req, res, body: parsedBody, callIndex: calls });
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

async function createTemplatePack(destDir, { id, version = '1.0.0', withVideo = true, promptText } = {}) {
  await mkdir(destDir, { recursive: true });
  if (withVideo) {
    const base = await resolveTemplate(join(builtInTemplates, 'editorial-vertical'));
    for (const [name, data] of base.files) {
      if (name === 'template.yaml' || name === 'script-prompt.md') continue;
      const target = join(destDir, name);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
    }
    await writeFile(join(destDir, 'script-prompt.md'), promptText ?? `Prompt cho template ${id}.`, 'utf8');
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
  } else {
    await writeFile(join(destDir, 'prompt.md'), promptText ?? `Prompt cho template ${id}.`, 'utf8');
    await writeFile(join(destDir, 'template.yaml'), stringify({
      schemaVersion: 1,
      id,
      version,
      inputs: ['topic', 'text', 'file', 'url'],
      languages: ['vi'],
      outputs: ['script', 'metadata'],
      prompt: 'prompt.md',
      outputSchema: 'content/v1',
    }), 'utf8');
  }
  return destDir;
}

async function createTempProject(t, { baseUrl = 'http://127.0.0.1:1', extraConfig = {}, env = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v08-'));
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
          workspaceId: 'v08-test',
          provider: 'codex',
          tokenEnv: 'TEST_V08_TOKEN',
          stream: false,
        },
      },
    },
    ...extraConfig,
  }), 'utf8');
  const mergedEnv = { TEST_V08_TOKEN: 'secret-v08-token', ...env };
  const config = await loadConfig(configPath, { cwd: root, env: mergedEnv });
  return {
    root,
    configPath,
    config,
    env: mergedEnv,
    runsDir: config.paths.runsDir,
    snapshotsDir: join(dirname(config.paths.runsDir), 'snapshots'),
  };
}

test('V08-A01: deduplicates daily/weekly repos with mixed casing and URL trailing slash, keeps fallback order, window provenance, and normalized README hash', async (t) => {
  const demoReadmeRaw = '\uFEFF# Org/Demo Framework\r\n\r\n'
    + 'A high-performance open-source toolkit for deterministic content pipelines, reproducible snapshots, and reliable workflows.\r\n';
  const expectedDemoHash = sha256(normalizeSourceText(demoReadmeRaw));

  const alphaReadmeRaw = '# Acme Alpha\n\n'
    + 'An extensible static analyzer and code-indexing library written in Python with zero runtime overhead for teams.\n';
  const expectedAlphaHash = sha256(normalizeSourceText(alphaReadmeRaw));

  const fixture = await createFixtureHttpServer(t, async ({ host, url, res }) => {
    if (host === 'github.com' && url === '/trending?since=daily') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(renderTrendingHtml([
        {
          owner: 'Org',
          repo: 'Demo',
          href: '/Org/Demo',
          description: 'Deterministic toolkit',
          language: 'TypeScript',
          stars: '12,345',
        },
      ]));
      return;
    }
    if (host === 'github.com' && url === '/trending?since=weekly') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(renderTrendingHtml([
        {
          owner: 'org',
          repo: 'demo',
          href: '/org/demo/?tab=readme#top',
          description: 'Same repo different casing and trailing slash',
          language: 'TypeScript',
          stars: '12,400',
        },
        {
          owner: 'ORG',
          repo: 'DEMO',
          href: 'https://github.com/ORG/DEMO.git/',
          description: 'Same repo with .git suffix',
          language: 'TypeScript',
          stars: '12,400',
        },
        {
          owner: 'Acme',
          repo: 'Alpha',
          href: '/Acme/Alpha/',
          description: 'Fast Python static analyzer',
          language: 'Python',
          stars: '4,321',
        },
      ]));
      return;
    }
    if (host === 'github.com' && url === '/trending?since=monthly') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(renderTrendingHtml([
        { owner: 'Should', repo: 'NotFetch', description: 'Monthly should not be fetched once limit is met' },
      ]));
      return;
    }
    if (host === 'raw.githubusercontent.com' && url === '/org/demo/HEAD/README.md') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(demoReadmeRaw);
      return;
    }
    if (host === 'raw.githubusercontent.com' && url === '/acme/alpha/HEAD/README.md') {
      res.statusCode = 404;
      res.end('Not Found');
      return;
    }
    if (host === 'raw.githubusercontent.com' && url === '/acme/alpha/main/README.md') {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.end(alphaReadmeRaw);
      return;
    }
    res.statusCode = 404;
    res.end('Not Found');
  });

  let aiCalls = 0;
  const proj = await createTempProject(t);
  const app = createApp(proj.config, {
    fetch: async () => { aiCalls++; throw new Error('AI must never be called during collect'); },
    source: { lookupFn: publicLookup, request: fixture.bridgeRequest },
  });

  const result = await app.collect({
    kind: 'github-trending',
    windows: ['daily', 'weekly', 'monthly'],
    limit: 2,
  });

  assert.equal(aiCalls, 0, 'collect must make 0 AI calls');
  assert.equal(result.collector, 'github-trending');
  assert.equal(result.items.length, 2);

  // Deterministic order: daily first, then weekly; monthly NOT fetched once limit=2 is reached.
  const [first, second] = result.items;
  assert.equal(first.sourceKey, 'github:org/demo');
  assert.equal(first.state, 'ready');
  assert.equal(first.reader, 'github-readme');
  assert.equal(first.sourceHash, expectedDemoHash);
  assert.equal(first.provenance.window, 'daily');
  assert.equal(first.provenance.windowRank, 1);
  assert.equal(first.provenance.windowUrl, 'https://github.com/trending?since=daily');
  assert.equal(first.provenance.repoUrl, 'https://github.com/org/demo');
  assert.equal(first.provenance.readmeUrl, 'https://raw.githubusercontent.com/org/demo/HEAD/README.md');
  assert.equal(first.provenance.readmeHash, expectedDemoHash);
  assert.ok(first.provenance.excerpt.includes('Org/Demo Framework'));

  assert.equal(second.sourceKey, 'github:acme/alpha');
  assert.equal(second.state, 'ready');
  assert.equal(second.reader, 'github-readme');
  assert.equal(second.sourceHash, expectedAlphaHash);
  assert.equal(second.provenance.window, 'weekly');
  assert.equal(second.provenance.windowRank, 3);
  assert.equal(second.provenance.windowUrl, 'https://github.com/trending?since=weekly');
  assert.equal(second.provenance.repoUrl, 'https://github.com/acme/alpha');
  assert.equal(second.provenance.readmeUrl, 'https://raw.githubusercontent.com/acme/alpha/main/README.md');

  // Verify provenance tracks daily + weekly, skips 2 duplicate variants of org/demo, and never fetches monthly.
  assert.equal(result.provenance.windows.length, 2);
  assert.equal(result.provenance.windows[0].window, 'daily');
  assert.equal(result.provenance.windows[0].status, 'ok');
  assert.equal(result.provenance.windows[1].window, 'weekly');
  assert.equal(result.provenance.windows[1].status, 'ok');
  assert.equal(result.provenance.windows[1].duplicatesSkipped, 2);
  assert.equal(result.provenance.shortfall, null);
  assert.equal(
    fixture.requests.some((r) => r.url.includes('since=monthly')),
    false,
    'monthly window must not be fetched once limit is satisfied',
  );

  // Persisted snapshot on disk matches normalized UTF-8 README text and hash.
  const persisted = await app.getSnapshot(first.snapshotId);
  assert.equal(persisted.text, normalizeSourceText(demoReadmeRaw));
  assert.equal(persisted.text.includes('\r'), false);
  assert.equal(persisted.sourceHash, expectedDemoHash);
});

test('V08-A02: same valid repo with slide/html-tour/frame packs shares github:org/demo, honors V04 default vs source_only dedup, and enforces capability check before AI dispatch', async (t) => {
  const readmeBody = '# Org/Demo\n\n'
    + 'Một thư viện mã nguồn mở giúp xây dựng quy trình xử lý nội dung có thể kiểm chứng, tách biệt nguồn và mẫu hiển thị.\n';

  const fixture = await createFixtureHttpServer(t, async ({ host, url, res }) => {
    if (host === 'github.com' && url === '/trending?since=daily') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(renderTrendingHtml([
        { owner: 'Org', repo: 'Demo', description: 'Open-source content workflow toolkit', language: 'JavaScript', stars: '9,001' },
      ]));
      return;
    }
    if (host === 'raw.githubusercontent.com' && url === '/org/demo/HEAD/README.md') {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.end(readmeBody);
      return;
    }
    res.statusCode = 404;
    res.end('Not Found');
  });

  const gw = await createMockGateway(t, async ({ body, res, callIndex }) => {
    const prompt = String(body?.prompt ?? '');
    const isSlide = prompt.includes('PROMPT_MARKER_SLIDE');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: `gw-v08-a02-${callIndex}`,
      provider: 'codex',
      text: JSON.stringify(isSlide ? fixtureSlidePlan : fixtureContentPlan),
    }));
  });

  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  await createTemplatePack(join(proj.root, 'templates', 'slide'), {
    id: 'slide',
    version: '1.0.0',
    withVideo: true,
    promptText: 'PROMPT_MARKER_SLIDE: Tạo kịch bản slide tiếng Việt.',
  });
  await createTemplatePack(join(proj.root, 'templates', 'html-tour'), {
    id: 'html-tour',
    version: '1.0.0',
    withVideo: false,
    promptText: 'PROMPT_MARKER_HTML_TOUR: Tạo kịch bản HTML Tour tiếng Việt.',
  });
  await createTemplatePack(join(proj.root, 'templates', 'frame'), {
    id: 'frame',
    version: '1.0.0',
    withVideo: false,
    promptText: 'PROMPT_MARKER_FRAME: Tạo kịch bản Frame tiếng Việt.',
  });

  const app = createApp(proj.config, {
    source: { lookupFn: publicLookup, request: fixture.bridgeRequest },
  });

  // 1. Collect once via GitHub Trending adapter (0 AI calls).
  const collected = await app.collect({
    kind: 'github-trending',
    windows: ['daily'],
    limit: 1,
    template: 'slide',
    action: 'generate',
  });
  assert.equal(gw.getCalls(), 0);
  assert.equal(collected.items.length, 1);
  assert.equal(collected.selection.template, 'slide');
  assert.equal(collected.selection.capability.available, true);
  const [item] = collected.items;
  assert.equal(item.sourceKey, 'github:org/demo');

  // 2. Default V04 dedup policy in wf-multi-template -> all 3 modes (slide, html-tour, frame) share github:org/demo and succeed.
  const modes = [
    { template: 'slide', marker: 'PROMPT_MARKER_SLIDE' },
    { template: 'html-tour', marker: 'PROMPT_MARKER_HTML_TOUR' },
    { template: 'frame', marker: 'PROMPT_MARKER_FRAME' },
  ];
  const defaultRunIds = {};
  for (const mode of modes) {
    const res = await runCli([
      'generate', '--config', proj.configPath, '--json',
      '--request-id', `req-def-${mode.template}`,
      '--workflow-scope', 'wf-multi-template',
      '--snapshot-id', item.snapshotId,
      '--template', mode.template,
    ], { cwd: proj.root, env: proj.env });
    const env = assertValidV1Envelope(res.stdout, res.code);
    assert.equal(env.ok, true);
    assert.equal(env.data.state, 'completed');
    assert.equal(env.data.sourceKey, 'github:org/demo');
    assert.equal(env.data.run.template, `${mode.template}@1.0.0`);
    defaultRunIds[mode.template] = env.data.runId;
  }
  assert.equal(gw.getCalls(), 3);
  assert.match(gw.dispatches[0].body.prompt, /PROMPT_MARKER_SLIDE/);
  assert.match(gw.dispatches[1].body.prompt, /PROMPT_MARKER_HTML_TOUR/);
  assert.match(gw.dispatches[2].body.prompt, /PROMPT_MARKER_FRAME/);

  // Re-running slide in wf-multi-template is skipped by V04 default policy.
  const dupSlide = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-def-slide-dup',
    '--workflow-scope', 'wf-multi-template',
    '--snapshot-id', item.snapshotId,
    '--template', 'slide',
  ], { cwd: proj.root, env: proj.env });
  const dupSlideEnv = assertValidV1Envelope(dupSlide.stdout, dupSlide.code);
  assert.equal(dupSlideEnv.data.state, 'skipped');
  assert.equal(dupSlideEnv.data.holdingRunId, defaultRunIds.slide);
  assert.equal(gw.getCalls(), 3);

  // 3. source_only V04 dedup policy in wf-source-only -> slide runs once, html-tour and frame are skipped with 0 extra AI calls.
  const soSlide = await runCli([
    'generate', '--config', proj.configPath, '--json',
    '--request-id', 'req-so-slide',
    '--workflow-scope', 'wf-source-only',
    '--dedup-policy', 'source_only',
    '--snapshot-id', item.snapshotId,
    '--template', 'slide',
  ], { cwd: proj.root, env: proj.env });
  const soSlideEnv = assertValidV1Envelope(soSlide.stdout, soSlide.code);
  assert.equal(soSlideEnv.data.state, 'completed');
  assert.equal(soSlideEnv.data.sourceKey, 'github:org/demo');
  assert.equal(gw.getCalls(), 4);

  for (const blockedTpl of ['html-tour', 'frame']) {
    const res = await runCli([
      'generate', '--config', proj.configPath, '--json',
      '--request-id', `req-so-${blockedTpl}`,
      '--workflow-scope', 'wf-source-only',
      '--dedup-policy', 'source_only',
      '--snapshot-id', item.snapshotId,
      '--template', blockedTpl,
    ], { cwd: proj.root, env: proj.env });
    const env = assertValidV1Envelope(res.stdout, res.code);
    assert.equal(env.ok, true);
    assert.equal(env.data.state, 'skipped');
    assert.equal(env.data.reason, 'dedup_source_only');
    assert.equal(env.data.holdingRunId, soSlideEnv.data.runId);
  }
  assert.equal(gw.getCalls(), 4, 'source_only must prevent extra AI dispatches across templates');

  // 4. Capability checks:
  //    a) Uninstalled template: collect still stores item for review; run fails capability check before AI dispatch.
  const collectMissing = await app.collect({
    kind: 'github-trending',
    windows: ['daily'],
    limit: 1,
    template: 'uninstalled-pack',
    action: 'run',
  });
  assert.equal(collectMissing.items.length, 1);
  assert.equal(collectMissing.items[0].state, 'ready');
  assert.equal(collectMissing.selection.capability.available, false);
  assert.equal(collectMissing.selection.capability.reason, 'template_not_installed');

  const runMissing = await runCli([
    'run', '--config', proj.configPath, '--json',
    '--request-id', 'req-cap-missing',
    '--snapshot-id', collectMissing.items[0].snapshotId,
    '--template', 'uninstalled-pack',
  ], { cwd: proj.root, env: proj.env });
  const runMissingEnv = assertValidV1Envelope(runMissing.stdout, runMissing.code);
  assert.equal(runMissing.code, 3);
  assert.equal(runMissingEnv.ok, false);
  assert.equal(runMissingEnv.error.code, 'capability_unavailable');
  assert.equal(gw.getCalls(), 4, 'missing template must fail before AI dispatch');

  //    b) Template without video renderer on `run`: fails capability check before AI dispatch.
  const runNoVideo = await runCli([
    'run', '--config', proj.configPath, '--json',
    '--request-id', 'req-cap-no-video',
    '--snapshot-id', item.snapshotId,
    '--template', 'html-tour',
  ], { cwd: proj.root, env: proj.env });
  const runNoVideoEnv = assertValidV1Envelope(runNoVideo.stdout, runNoVideo.code);
  assert.equal(runNoVideo.code, 3);
  assert.equal(runNoVideoEnv.ok, false);
  assert.equal(runNoVideoEnv.error.code, 'capability_unavailable');
  assert.equal(runNoVideoEnv.error.details.reason, 'renderer_unavailable');
  assert.equal(gw.getCalls(), 4, 'missing renderer on run must fail before AI dispatch');

  //    c) Explicitly disabled template in config: collect still saves item for review; run/generate fails capability check before AI dispatch.
  const disabledProj = await createTempProject(t, {
    baseUrl: gw.baseUrl,
    extraConfig: {
      capabilities: {
        disabledTemplates: ['frame'],
        disabledRenderers: ['remotion'],
      },
    },
  });
  await createTemplatePack(join(disabledProj.root, 'templates', 'frame'), { id: 'frame', withVideo: false });
  await createTemplatePack(join(disabledProj.root, 'templates', 'slide'), { id: 'slide', withVideo: true });
  const disabledApp = createApp(disabledProj.config, {
    source: { lookupFn: publicLookup, request: fixture.bridgeRequest },
  });
  const collectedDisabled = await disabledApp.collect({
    kind: 'github-trending',
    windows: ['daily'],
    limit: 1,
    template: 'frame',
    action: 'generate',
  });
  assert.equal(collectedDisabled.items.length, 1);
  assert.equal(collectedDisabled.selection.capability.available, false);
  assert.equal(collectedDisabled.selection.capability.reason, 'template_disabled');

  const genDisabled = await runCli([
    'generate', '--config', disabledProj.configPath, '--json',
    '--request-id', 'req-cap-disabled-tpl',
    '--snapshot-id', collectedDisabled.items[0].snapshotId,
    '--template', 'frame',
  ], { cwd: disabledProj.root, env: disabledProj.env });
  const genDisabledEnv = assertValidV1Envelope(genDisabled.stdout, genDisabled.code);
  assert.equal(genDisabled.code, 3);
  assert.equal(genDisabledEnv.error.code, 'capability_unavailable');
  assert.equal(genDisabledEnv.error.details.reason, 'template_disabled');

  const runDisabledRenderer = await runCli([
    'run', '--config', disabledProj.configPath, '--json',
    '--request-id', 'req-cap-disabled-renderer',
    '--snapshot-id', collectedDisabled.items[0].snapshotId,
    '--template', 'slide',
  ], { cwd: disabledProj.root, env: disabledProj.env });
  const runDisabledRendererEnv = assertValidV1Envelope(runDisabledRenderer.stdout, runDisabledRenderer.code);
  assert.equal(runDisabledRenderer.code, 3);
  assert.equal(runDisabledRendererEnv.error.code, 'capability_unavailable');
  assert.equal(runDisabledRendererEnv.error.details.reason, 'renderer_disabled');
  assert.equal(gw.getCalls(), 4, 'disabled template/renderer must never dispatch AI');
});

test('V08-A03: repo with missing or unreadable README and too-short description is marked needs_review and blocks run/generate with 0 AI calls', async (t) => {
  const fixture = await createFixtureHttpServer(t, async ({ host, url, res }) => {
    if (host === 'github.com' && url === '/trending?since=daily') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(renderTrendingHtml([
        { owner: 'SparseOrg', repo: 'NoReadme', description: 'Short desc', language: 'Rust', stars: '120' },
        { owner: 'LockedOrg', repo: 'ForbiddenReadme', description: '', language: 'Go', stars: '85' },
      ]));
      return;
    }
    if (host === 'raw.githubusercontent.com' && url.startsWith('/lockedorg/forbiddenreadme/')) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }
    res.statusCode = 404;
    res.end('Not Found');
  });

  const gw = await createMockGateway(t, async ({ res }) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ run_id: 'should-never-run', provider: 'codex', text: JSON.stringify(fixtureSlidePlan) }));
  });

  const proj = await createTempProject(t, { baseUrl: gw.baseUrl });
  const app = createApp(proj.config, {
    source: { lookupFn: publicLookup, request: fixture.bridgeRequest },
  });

  const collected = await app.collect({
    kind: 'github-trending',
    windows: ['daily'],
    limit: 2,
  });

  assert.equal(gw.getCalls(), 0);
  assert.equal(collected.items.length, 2);

  const [missingItem, forbiddenItem] = collected.items;
  assert.equal(missingItem.sourceKey, 'github:sparseorg/noreadme');
  assert.equal(missingItem.state, 'needs_review');
  assert.equal(missingItem.reader, 'none');
  assert.equal(missingItem.provenance.fallbackReason, 'http_404');
  assert.equal(missingItem.provenance.reasonCode, 'readme_missing_insufficient_description');
  assert.equal(missingItem.provenance.readmeUrl, null);
  assert.equal(missingItem.provenance.repoUrl, 'https://github.com/sparseorg/noreadme');
  assert.equal(missingItem.provenance.window, 'daily');
  assert.equal(missingItem.provenance.attempts.length, 3);

  assert.equal(forbiddenItem.sourceKey, 'github:lockedorg/forbiddenreadme');
  assert.equal(forbiddenItem.state, 'needs_review');
  assert.equal(forbiddenItem.reader, 'none');
  assert.equal(forbiddenItem.provenance.fallbackReason, 'http_403');
  assert.equal(forbiddenItem.provenance.reasonCode, 'readme_unreadable_insufficient_description');
  assert.equal(forbiddenItem.provenance.attempts.length, 1, '403 must stop without retrying extra branches');

  assert.equal(collected.provenance.shortfall.reason, 'insufficient_valid_items');
  assert.equal(collected.provenance.shortfall.ready, 0);
  assert.equal(collected.provenance.shortfall.needsReview, 2);

  // Attempting BOTH `run` and `generate` on needs_review snapshots MUST fail before AI dispatch (0 calls).
  for (const cmd of ['run', 'generate']) {
    const res = await runCli([
      cmd, '--config', proj.configPath, '--json',
      '--request-id', `req-a03-${cmd}`,
      '--snapshot-id', missingItem.snapshotId,
      '--template', 'editorial-vertical',
    ], { cwd: proj.root, env: proj.env });
    const env = assertValidV1Envelope(res.stdout, res.code);
    assert.equal(res.code, 3);
    assert.equal(env.ok, false);
    assert.equal(env.error.code, 'snapshot_needs_review');
    assert.equal(env.error.details.reasonCode, 'readme_missing_insufficient_description');
  }
  assert.equal(gw.getCalls(), 0, 'provider must NEVER be called for needs_review repo');
});

test('V08-A04: partial window failure retains valid daily candidates with shortfall provenance; same requestId replays identical order and IDs without duplicate snapshots', async (t) => {
  let feedVersion = 1;
  const dailyReadmeV1 = '# DailyOrg/One\n\n'
    + 'Comprehensive README for DailyOrg/One covering architecture, installation, and deterministic CLI execution.\n';
  const dailyReadmeV2 = '# FreshOrg/Two\n\n'
    + 'Brand new README returned only when a new requestId triggers a fresh GitHub Trending collection.\n';

  const fixture = await createFixtureHttpServer(t, async ({ host, url, res }) => {
    if (host === 'github.com' && url === '/trending?since=daily') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (feedVersion === 1) {
        res.end(renderTrendingHtml([
          { owner: 'DailyOrg', repo: 'One', description: 'Reliable daily candidate', language: 'TypeScript', stars: '550' },
        ]));
      } else {
        res.end(renderTrendingHtml([
          { owner: 'FreshOrg', repo: 'Two', description: 'Fresh candidate on new request', language: 'Go', stars: '999' },
        ]));
      }
      return;
    }
    if (host === 'github.com' && url === '/trending?since=weekly') {
      res.statusCode = 500;
      res.end('Upstream Trending Error');
      return;
    }
    if (host === 'github.com' && url === '/trending?since=monthly') {
      res.statusCode = 503;
      res.end('Service Unavailable');
      return;
    }
    if (host === 'raw.githubusercontent.com' && url === '/dailyorg/one/HEAD/README.md') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(dailyReadmeV1);
      return;
    }
    if (host === 'raw.githubusercontent.com' && url === '/freshorg/two/HEAD/README.md') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(dailyReadmeV2);
      return;
    }
    res.statusCode = 404;
    res.end('Not Found');
  });

  const proj = await createTempProject(t);
  const app = createApp(proj.config, {
    source: { lookupFn: publicLookup, request: fixture.bridgeRequest },
  });

  const collectInput = {
    kind: 'github-trending',
    windows: ['daily', 'weekly', 'monthly'],
    limit: 3,
  };

  // 1. First fetch: daily yields 1 valid repo, weekly (500) and monthly (503) fail.
  const first = await app.collect(collectInput, { requestId: 'req-v08-a04' });
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].sourceKey, 'github:dailyorg/one');
  assert.equal(first.items[0].state, 'ready');
  assert.equal(first.provenance.windows.length, 3);
  assert.equal(first.provenance.windows[0].status, 'ok');
  assert.equal(first.provenance.windows[1].window, 'weekly');
  assert.equal(first.provenance.windows[1].status, 'error');
  assert.equal(first.provenance.windows[1].errorCode, 'http_500');
  assert.equal(first.provenance.windows[2].window, 'monthly');
  assert.equal(first.provenance.windows[2].status, 'error');
  assert.equal(first.provenance.windows[2].errorCode, 'http_503');
  assert.deepEqual(first.provenance.shortfall, {
    requested: 3,
    ready: 1,
    collected: 1,
    needsReview: 0,
    reason: 'fallback_window_error',
    failedWindows: ['weekly', 'monthly'],
  });

  const requestsAfterFirst = fixture.requests.length;
  const snapshotsAfterFirst = (await readdir(proj.snapshotsDir)).filter((f) => f.endsWith('.json'));
  assert.equal(snapshotsAfterFirst.length, 1);

  // 2. Mutate upstream feed and retry with the SAME requestId -> MUST replay identical order, IDs, and provenance with 0 fetches & 0 new snapshots.
  feedVersion = 2;
  const replayedEvents = [];
  const replay = await app.collect(collectInput, {
    requestId: 'req-v08-a04',
    onEvent: (stage) => replayedEvents.push(stage),
  });
  assert.deepEqual(replay, first);
  assert.equal(fixture.requests.length, requestsAfterFirst, 'retry with same requestId must not re-fetch');
  const snapshotsAfterReplay = (await readdir(proj.snapshotsDir)).filter((f) => f.endsWith('.json'));
  assert.deepEqual(snapshotsAfterReplay, snapshotsAfterFirst, 'retry with same requestId must not create duplicate snapshots');
  assert.ok(replayedEvents.includes('request.reused'));

  // 3. Reusing the SAME requestId with different payload -> exitCode 3 conflict.
  await assert.rejects(
    app.collect({ ...collectInput, limit: 4 }, { requestId: 'req-v08-a04' }),
    (err) => err.code === 'conflict' && err.exitCode === 3,
  );

  // 4. Using a NEW requestId performs a fresh fetch and returns the new candidate.
  const fresh = await app.collect(collectInput, { requestId: 'req-v08-a04-fresh' });
  assert.equal(fresh.items.length, 1);
  assert.equal(fresh.items[0].sourceKey, 'github:freshorg/two');
  assert.notEqual(fresh.items[0].snapshotId, first.items[0].snapshotId);
  assert.ok(fixture.requests.length > requestsAfterFirst);
});

test('V08 extra: SSRF blocking, CLI validation, description fallback, and repo key canonicalization edge cases', async (t) => {
  // 1. Canonicalization ignores casing, trailing slashes, query, fragment, and .git suffix.
  const variants = [
    '/Org/Demo',
    '/ORG/DEMO/',
    '/org/demo/?tab=readme#install',
    'https://github.com/Org/Demo.git/',
    { owner: 'Org', repo: 'Demo' },
  ];
  for (const variant of variants) {
    const parsed = canonicalizeGitHubRepo(variant);
    assert.equal(parsed.sourceKey, 'github:org/demo');
    assert.equal(parsed.canonicalUrl, 'https://github.com/org/demo');
  }
  assert.equal(canonicalizeGitHubRepo('/trending/python'), null);
  assert.equal(canonicalizeGitHubRepo('/sponsors/someone'), null);

  const proj = await createTempProject(t);

  // 2. CLI rejects localhost / private trending base URL as unsafe_source (SSRF guard preserved).
  const ssrfCli = await runCli([
    'collect', '--config', proj.configPath, '--json',
    '--request-id', 'req-v08-ssrf',
    '--collector', 'github-trending',
    '--trending-base-url', 'http://127.0.0.1:9999/trending',
    '--windows', 'daily',
    '--limit', '1',
  ], { cwd: proj.root, env: proj.env });
  const ssrfEnv = assertValidV1Envelope(ssrfCli.stdout, ssrfCli.code);
  assert.equal(ssrfCli.code, 2);
  assert.equal(ssrfEnv.error.code, 'unsafe_source');

  // 3. CLI argument validation for unsupported collector / invalid limit / invalid windows / conflicting flags.
  const badCollector = await runCli([
    'collect', '--config', proj.configPath, '--json',
    '--request-id', 'req-v08-bad-col',
    '--collector', 'unknown-source',
  ], { cwd: proj.root, env: proj.env });
  assert.equal(badCollector.code, 2);
  assert.equal(assertValidV1Envelope(badCollector.stdout, badCollector.code).error.code, 'invalid_arguments');

  const badLimit = await runCli([
    'collect', '--config', proj.configPath, '--json',
    '--request-id', 'req-v08-bad-limit',
    '--collector', 'github-trending',
    '--limit', '0',
  ], { cwd: proj.root, env: proj.env });
  assert.equal(badLimit.code, 2);
  assert.equal(assertValidV1Envelope(badLimit.stdout, badLimit.code).error.code, 'invalid_arguments');

  // 4. SSRF redirect on fallback window MUST throw SourceSecurityError (never swallowed as fallback error).
  const ssrfFixture = await createFixtureHttpServer(t, async ({ url, res }) => {
    if (url === '/trending?since=daily') {
      res.setHeader('Content-Type', 'text/html');
      res.end(renderTrendingHtml([]));
      return;
    }
    if (url === '/trending?since=weekly') {
      res.statusCode = 302;
      res.setHeader('Location', 'http://169.254.169.254/latest/meta-data');
      res.end();
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  const ssrfApp = createApp(proj.config, {
    source: { lookupFn: publicLookup, request: ssrfFixture.bridgeRequest },
  });
  await assert.rejects(
    ssrfApp.collect({ kind: 'github-trending', windows: ['daily', 'weekly'], limit: 1 }),
    (err) => err instanceof SourceSecurityError && err.code === 'unsafe_source',
  );

  // 5. Repo with 404 README but sufficiently detailed description falls back cleanly to github-description.
  const longDescription = 'A complete distributed workflow scheduler written in Rust with deterministic checkpoint recovery, SQLite state locking, and offline fixtures.';
  const descFixture = await createFixtureHttpServer(t, async ({ host, url, res }) => {
    if (host === 'github.com' && url === '/trending/rust?since=daily') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(renderTrendingHtml([
        { owner: 'DescOrg', repo: 'GoodSummary', description: longDescription, language: 'Rust', stars: '888' },
      ]));
      return;
    }
    res.statusCode = 404;
    res.end('Not Found');
  });
  const descApp = createApp(proj.config, {
    source: { lookupFn: publicLookup, request: descFixture.bridgeRequest },
  });
  const descRes = await descApp.collect({
    kind: 'github-trending',
    windows: ['daily'],
    language: 'rust',
    limit: 1,
  });
  assert.equal(descRes.items.length, 1);
  assert.equal(descRes.items[0].sourceKey, 'github:descorg/goodsummary');
  assert.equal(descRes.items[0].state, 'ready');
  assert.equal(descRes.items[0].reader, 'github-description');
  assert.equal(descRes.items[0].provenance.fallbackReason, 'http_404');
  assert.equal(descRes.items[0].provenance.readmeUrl, null);
  assert.equal(descRes.items[0].sourceHash, sha256(normalizeSourceText(longDescription)));
});

test('V28-I the Trending scene range fits the template in the prompt and in the validator', async () => {
  const slide = await resolveTemplate(join(builtInTemplates, 'slide-mixed-a'));
  const frame = await resolveTemplate(join(builtInTemplates, 'frame-library', 'frame-swiss-grid'));
  const source = {
    sourceKey: 'github:org/sample', provenance: { repo: { displayName: 'org/sample' } },
    text: '# Demo\nDemo checks a repository and writes a report.',
  };
  assert.match(trendingPrompt(1, '', source.text, slide), /gồm 7–12 cảnh/u);
  assert.match(trendingPrompt(1, '', source.text, frame), /gồm 7–14 cảnh/u);
  assert.match(trendingPrompt(1, '', source.text), /gồm 7–14 cảnh/u);

  const plan = (count) => ({ scenes: Array.from({ length: count }, (_, index) => ({
    layout: index === 0 ? { kind: 'repo', repository: 'org/sample' } : { kind: index === 1 ? 'workflow' : 'title' },
    data: {}, narration: `Một ví dụ ở cảnh ${index}.`,
  })) });
  const validate = (count, template) => validateTrendingPlan(plan(count), source, 1, true, template);
  assert.throws(() => validate(13, slide), (error) => error instanceof TrendingRevision && /13 cảnh.*7–12 cảnh/u.test(error.message));
  assert.ok(validate(12, slide) > 0);
  assert.ok(validate(13, frame) > 0);
  assert.throws(() => validate(15, frame), /7–14 cảnh/u);
});

test('V29-G: github-trending with the content policy skips a thin README before it counts toward the limit', async (t) => {
  const fixture = await createFixtureHttpServer(t, async ({ host, url, res }) => {
    res.setHeader('Content-Type', host === 'github.com' ? 'text/html' : 'text/plain');
    const body = 'Công cụ này đọc tệp cấu hình của dự án rồi ghi báo cáo cho nhóm. '.repeat(12);
    const thin = `# Thin\n\n${body}`;
    res.end(host === 'github.com'
      ? renderTrendingHtml([{ owner: 'org', repo: 'thin', description: 'Thin repository' }, { owner: 'org', repo: 'full', description: 'Full repository' }])
      : url.includes('/thin/') ? thin : `${thin}\n\n## Install\n\n\`\`\`sh\nnpm install full\n\`\`\`\n\n## How it works\n\n${body}`);
  });
  const project = await createTempProject(t);
  const app = createApp(project.config, { source: { lookupFn: publicLookup, request: fixture.bridgeRequest } });
  const shown = async (options) => (await app.collect({ kind: 'github-trending', limit: 1 }, options))
    .items.map(({ sourceKey, state, contentUnits }) => [sourceKey, state, contentUnits]);
  assert.deepEqual(await shown(), [['github:org/thin', 'ready', undefined]]);
  assert.deepEqual(await shown({ durationPolicy: 'content' }), [['github:org/thin', 'needs_review', 1], ['github:org/full', 'ready', 3]]);
});

test('V32-J: stars gained come from the row text, and a row without it has neither field', () => {
  const row = (name, gained) => `<article class="Box-row"><h2><a href="/org/${name}">${name}</a></h2><p>Got 99 stars today in a game</p>
    <a href="/org/${name}/stargazers">\n 12,345</a> <a href="/org/${name}/forks">812</a> ${gained ? `<span>\n ${gained}\n</span>` : ''}</article>`;
  const rows = parseGitHubTrendingHtml([row('a', '1,251 stars today'), row('b', '80 stars this week'), row('c', '1 star this month'), row('d')].join(''));
  assert.deepEqual(rows.map(({ starsGained, starsWindow }) => [starsGained, starsWindow]),
    [[1251, 'daily'], [80, 'weekly'], [1, 'monthly'], [undefined, undefined]]);
  assert.ok(!('starsGained' in rows[3]) && !('starsWindow' in rows[3]));
  assert.deepEqual([rows[0].stars, rows[0].forks], [12_345, 812]);
});
