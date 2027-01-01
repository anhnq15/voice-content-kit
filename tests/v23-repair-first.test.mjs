import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { createApp, loadConfig, resolveTemplate } from '../src/app/index.mjs';
import { decodePlan } from '../src/services/generation.mjs';

const REPO_TEMPLATES = fileURLToPath(new URL('../templates', import.meta.url));
const PAGE_PROMPT_PATH = fileURLToPath(new URL('../templates/repo-tour/page-prompt.md', import.meta.url));

function makeTourHtml(tileCount) {
  const tiles = [];
  for (let i = 1; i <= tileCount; i++) {
    if (i === 1) {
      tiles.push(
        `<section id="tile-1" data-scene="intro" class="aspect-[9/16] w-[1080px] rounded-none flex flex-col justify-center px-16 pt-16 pb-96 gap-6">`
        + `<div class="github-intro"><svg width="48" height="48" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>`
        + `<span class="github-repo-name">demo/tool</span><h1 id="t1-h" class="ds-title text-7xl">Demo Tool</h1>`
        + `<span>10k stars · 1k forks</span></div></section>`,
      );
    } else {
      tiles.push(
        `<section id="tile-${i}" data-scene="body" class="aspect-[9/16] w-[1080px] rounded-none flex flex-col justify-center px-16 pt-16 pb-96 gap-6">`
        + `<h2 id="t${i}-h" class="ds-title text-7xl">Ý chính ${i}</h2><p class="text-5xl">Mô tả kỹ thuật chi tiết cho tile ${i}.</p></section>`,
      );
    }
  }
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>Demo</title></head><body><main id="all-scenes">${tiles.join('')}</main></body></html>`;
}

function makeCameraPlan(tileCount) {
  const scenes = [];
  for (let i = 1; i <= tileCount; i++) {
    scenes.push({
      id: `s${i}`,
      narration: `Lời đọc cho tile số ${i} về công cụ demo.`,
      focus: { selector: `#tile-${i}` },
    });
  }
  return JSON.stringify({
    schemaVersion: 1,
    language: 'vi',
    narration: { language: 'vi' },
    metadata: { title: 'Demo Tool', description: 'Giới thiệu Demo Tool', hashtags: ['#demo'] },
    camera: { padding: 0, transitionMs: 400, kenBurns: false, theme: 'repo' },
    scenes,
  });
}

async function setupProject(t, { failoverAfterRepairExhausted = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'contentkit-v23-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'inputs'), { recursive: true });
  await mkdir(join(dir, 'assets'), { recursive: true });
  await writeFile(join(dir, 'inputs', 'article.txt'), 'Demo Tool là công cụ CLI mã nguồn mở giúp kiểm thử tự động nhanh chóng.\n');

  const configPath = join(dir, 'contentkit.yaml');
  await writeFile(configPath, stringify({
    schemaVersion: 1,
    paths: {
      inputDirs: ['inputs'],
      assetDirs: ['assets'],
      templateDirs: [REPO_TEMPLATES],
      runsDir: 'data/runs',
      cacheDir: 'data/cache',
      outputDir: 'exports',
    },
    ai: {
      active: 'agy',
      strategy: 'fixed',
      order: ['agy', 'codex'],
      failoverAfterRepairExhausted,
      profiles: {
        agy: {
          transport: 'ai-cli-wrapper',
          baseUrl: 'http://127.0.0.1:8893',
          tokenEnv: 'V23_TOKEN',
          workspaceId: 'ws',
          provider: 'antigravity',
          stream: false,
        },
        codex: {
          transport: 'ai-cli-wrapper',
          baseUrl: 'http://127.0.0.1:8893',
          tokenEnv: 'V23_TOKEN',
          workspaceId: 'ws',
          provider: 'codex',
          stream: false,
        },
      },
    },
  }));

  const config = await loadConfig(configPath, {
    cwd: dir,
    env: { ...process.env, V23_TOKEN: 'v23-secret-token' },
  });
  return { dir, config };
}

test('V23-A: content-gate invalid_plan repairs on active provider (antigravity) with feedback and never calls codex', async (t) => {
  const { config } = await setupProject(t);
  const calls = [];
  let pageRound = 0;

  const app = createApp(config, {
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ provider: body.provider, prompt: body.prompt });
      if (body.provider === 'codex') {
        return Response.json({ detail: { code: 'usage_limit_exceeded', message: 'out of credits' } }, { status: 429 });
      }
      if (body.prompt.includes('Page phase.')) {
        pageRound++;
        const html = pageRound === 1 ? makeTourHtml(16) : makeTourHtml(8);
        return Response.json({ run_id: `gw-agy-page-${pageRound}`, provider: 'antigravity', text: html }, { status: 200 });
      }
      return Response.json({ run_id: 'gw-agy-cam-1', provider: 'antigravity', text: makeCameraPlan(8) }, { status: 200 });
    },
  });

  const run = await app.generate({
    source: { kind: 'file', value: 'inputs/article.txt' },
    template: 'html-tour-generated',
    language: 'vi',
  });

  assert.equal(run.state, 'completed');
  assert.equal(calls.filter((c) => c.provider === 'codex').length, 0, 'codex must not be called on content-gate repair');
  assert.equal(calls.filter((c) => c.provider === 'antigravity').length, 3, '2 page attempts (initial + repair) + 1 camera attempt');
  assert.match(calls[1].prompt, /Tour page requires 2 to 14 tiles/);
  assert.equal(run.attempts[0].provider, 'antigravity');
  assert.equal(run.attempts[0].code, 'invalid_plan');
  assert.equal(run.attempts[1].provider, 'antigravity');
  assert.equal(run.attempts[1].code, 'tour_page_completed');
});

test('V23-B: infrastructure/quota errors (429 usage_limit_exceeded, 502 provider_failed) fail over immediately to provider 2', async (t) => {
  for (const [status, code, msg] of [
    [429, 'usage_limit_exceeded', 'Your workspace is out of credits.'],
    [502, 'provider_failed', 'Upstream error'],
  ]) {
    const { config } = await setupProject(t);
    const providers = [];
    const app = createApp(config, {
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        providers.push(body.provider);
        if (body.provider === 'antigravity') {
          return Response.json({ detail: { code, message: msg } }, { status });
        }
        if (body.prompt.includes('Page phase.')) {
          return Response.json({ run_id: 'gw-codex-page', provider: 'codex', text: makeTourHtml(6) }, { status: 200 });
        }
        return Response.json({ run_id: 'gw-codex-cam', provider: 'codex', text: makeCameraPlan(6) }, { status: 200 });
      },
    });

    const run = await app.generate({
      source: { kind: 'file', value: 'inputs/article.txt' },
      template: 'html-tour-generated',
      language: 'vi',
    });

    assert.equal(run.state, 'completed');
    assert.equal(providers[0], 'antigravity');
    assert.equal(providers[1], 'codex');
    assert.equal(run.attempts[0].code, code);
  }
});

test('V23-C: exhausting repair rounds on invalid_plan stops with concrete gate error and never calls codex by default', async (t) => {
  const { config } = await setupProject(t, { failoverAfterRepairExhausted: false });
  const providers = [];
  const app = createApp(config, {
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      providers.push(body.provider);
      if (body.provider === 'codex') {
        throw new Error('codex should never be invoked');
      }
      return Response.json({ run_id: `gw-agy-bad-${providers.length}`, provider: 'antigravity', text: makeTourHtml(16) }, { status: 200 });
    },
  });

  await assert.rejects(
    () => app.generate({
      source: { kind: 'file', value: 'inputs/article.txt' },
      template: 'html-tour-generated',
      language: 'vi',
    }),
    /Tour page requires 2 to 14 tiles/,
  );

  assert.deepEqual(providers, ['antigravity', 'antigravity', 'antigravity'], 'initial + 2 repair rounds on antigravity only');
});

test('V23-D: repo-tour page-prompt.md aligns tile count with maxTiles = 14', async () => {
  const prompt = await readFile(PAGE_PROMPT_PATH, 'utf8');
  assert.doesNotMatch(prompt, /15-25/);
  assert.match(prompt, /8 to 14 tiles/i);
  assert.match(prompt, /hard\s+maximum 14 tiles/i);
});

/** A legacy slide answer whose types never repeat three times in a row. */
function makeSlideAnswer(count, narration = (index) => `Lời đọc của cảnh số ${index + 1}.`) {
  const data = [
    ['title', { heading: 'Mở đầu ngắn', subheading: 'Giới thiệu nhanh' }],
    ['bullets', { heading: 'Hai ý chính', items: [{ text: 'Một ý', status: 'none' }, { text: 'Hai ý', status: 'ok' }] }],
    ['code', { heading: 'Mã nguồn', lang: 'ts', lines: ['const a = 1;', 'run(a);'] }],
    ['workflow', { heading: 'Luồng xử lý', nodes: [{ id: 'a', label: 'Nhận', status: 'ok' }, { id: 'b', label: 'Ghi', status: 'pending' }],
      edges: [{ from: 'a', to: 'b' }] }],
  ];
  return JSON.stringify({
    lang: 'vi', title: 'Demo Tool', fps: 30, captions: { enabled: true },
    tiktokMetadata: { title: 'Demo Tool', hashtags: ['demo'], description: 'Giới thiệu Demo Tool.' },
    slides: Array.from({ length: count }, (_, index) => ({
      id: `slide-${index + 1}`, type: data[index % 4][0], data: structuredClone(data[index % 4][1]),
      role: index === 0 ? 'hook' : index === count - 1 ? 'takeaway' : 'context', motion: index === 0 ? 'punch' : 'standard',
      narration: narration(index), caption: narration(index), estSeconds: 3,
    })),
  });
}

test('V28-C: a thin source with 4 valid slides completes in one call, and the Tour page prompt states the 14-tile limit', async (t) => {
  const { config } = await setupProject(t);
  let calls = 0;
  const narration = (index) => `Ý số ${index + 1}. ${'Demo Tool giúp nhóm kiểm thử tự động nhanh hơn. '.repeat(9)}`.trim();
  const app = createApp(config, {
    fetch: async () => {
      calls++;
      return Response.json({ run_id: `gw-slide-${calls}`, provider: 'antigravity', text: makeSlideAnswer(4, narration) }, { status: 200 });
    },
  });
  const run = await app.generate({ source: { kind: 'file', value: 'inputs/article.txt' }, template: 'slide-mixed-a', language: 'vi' });
  assert.equal(run.state, 'completed', JSON.stringify(run.attempts));
  const plan = JSON.parse(await readFile(join(config.paths.runsDir, run.id, 'generation', 'plan.json'), 'utf8'));
  assert.equal(plan.scenes.length, 4);
  assert.equal(calls, 1);

  const prompt = await readFile(join(REPO_TEMPLATES, 'html-tour-generated', 'page-prompt.md'), 'utf8');
  assert.match(prompt, /8 to 14 tiles/);
  assert.match(prompt, /maximum 14 tiles/);
  assert.doesNotMatch(prompt, /15[-–]25/);
});

test('V28-H: slide answers pass from 4 to 12 slides, and slide-algorithm keeps its minimum of 6', async () => {
  const editorial = await resolveTemplate(join(REPO_TEMPLATES, 'editorial-vertical'));
  for (const count of [4, 12]) assert.equal(decodePlan(makeSlideAnswer(count), editorial).scenes.length, count);
  for (const count of [3, 13]) {
    assert.throws(() => decodePlan(makeSlideAnswer(count), editorial), new RegExp(`có ${count} slide\\. Luật: từ 4 đến 12 slide\\.`, 'u'));
  }
  // Six slides pass, so the minimum is the only rule that the five-slide answer breaks.
  const algorithm = await resolveTemplate(join(REPO_TEMPLATES, 'slide-algorithm'));
  assert.equal(decodePlan(makeSlideAnswer(6), algorithm).scenes.length, 6);
  assert.throws(() => decodePlan(makeSlideAnswer(5), algorithm), /có 5 slide\. Luật: từ 6 đến 12 slide\./u);
});
