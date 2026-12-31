import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { load } from 'cheerio';
import { stringify } from 'yaml';
import { createApp, ENV_LOCK_FILE, ENV_LOCK_STATE_DIR, loadConfig, resolveTemplate } from '../src/app/index.mjs';
import { serviceParallelCapacity } from '../src/adapters/ai.mjs';
import {
  applyPresenterSegments,
  assembleFrameHtmlPrompt,
  assembleFramePlanPrompt,
  computeReviewBatches,
  frameAiRender,
  frameAiStep,
  frameNarrativePolicy,
  prepareFrameAiPage,
  validateFrameNarrativeContract,
  validateGeneratedFrameHtml,
} from '../src/services/media/frame-ai.mjs';
import { validateFrameLayoutMeasurements, validateSplitFramePalette } from '../src/services/media/frame-layout-audit.mjs';
import { frameGalleryPage } from '../src/services/media/frame-library.mjs';
import { PRESENTER_ZONE } from '../src/services/media/presenter-zone.mjs';
import * as frameTimeline from '../runtime/frame-timeline.mjs';

const libraryDir = fileURLToPath(new URL('../templates/frame-library/', import.meta.url));

test('V26: frameNarrativePolicy scales dynamically with tempo, contentMode, editorial and adFilter', () => {
  const legacy = frameNarrativePolicy();
  assert.equal(legacy.narrationWordBudget, 390);
  assert.deepEqual(legacy.roleLimits, { hook: 32, body: 42, takeaway: 48 });

  const short13 = frameNarrativePolicy({ contentMode: 'short', explicitContentMode: 'short', tempo: 1.3 });
  assert.ok(short13.narrationWordBudget >= 550, `tempo 1.3 budget ${short13.narrationWordBudget} must allow ~488 words`);
  assert.ok(short13.roleLimits.body >= 65, `tempo 1.3 body limit ${short13.roleLimits.body} should comfortably hold ~60 words`);
  assert.ok(short13.suggestedMinFrames >= 7 && short13.suggestedMinFrames <= 9, `expected 7-9 frames, got ${short13.suggestedMinFrames}`);

  const short15 = frameNarrativePolicy({ contentMode: 'short', explicitContentMode: 'short', tempo: 1.5 });
  assert.ok(short15.narrationWordBudget >= 640);
  assert.ok(short15.roleLimits.body >= 75);

  const long8 = frameNarrativePolicy({ contentMode: 'long', targetMinutes: 8, tempo: 1.3 });
  assert.equal(long8.targetSeconds, 480);
  assert.ok(long8.narrationWordBudget >= 1800);
  assert.ok(long8.roleLimits.body >= 90);

  const trending = frameNarrativePolicy({ editorial: true, tempo: 1.5 });
  assert.equal(trending.targetSeconds, 165);
  assert.ok(trending.narrationWordBudget >= 700);

  const ad = frameNarrativePolicy({ adFilter: true });
  assert.equal(ad.adFilter, true);
  assert.equal(ad.targetSeconds, 45);
  assert.equal(ad.customized, false);

  const adShort13 = frameNarrativePolicy({ adFilter: true, contentMode: 'short', explicitContentMode: 'short', tempo: 1.3 });
  assert.equal(adShort13.adFilter, true, 'explicit short mode keeps adFilter enabled');
  assert.equal(adShort13.customized, true, 'explicit short mode overrides 45s ad default');
  assert.equal(adShort13.targetSeconds, 150);
  assert.ok(adShort13.narrationWordBudget >= 550);
  assert.ok(adShort13.suggestedMinFrames >= 7);

  const adLong = frameNarrativePolicy({ adFilter: true, contentMode: 'long', targetMinutes: 6, tempo: 1.2 });
  assert.equal(adLong.adFilter, true);
  assert.equal(adLong.targetSeconds, 360);

  // Verify validateFrameNarrativeContract uses the dynamic policy instead of hardcoded 390 / 42
  const sampleFrames = Array.from({ length: 10 }, (_, idx) => {
    const words = Array.from({ length: idx === 0 ? 36 : idx === 9 ? 50 : 48 }, (_v, w) => `từ${w}`).join(' ');
    return {
      id: `s-${idx}`,
      role: idx === 0 ? 'hook' : idx === 9 ? 'takeaway' : 'body',
      narration: idx === 9 ? words : `${words} tiếp theo.`,
      ...(idx === 9 ? {} : { boundaryAfter: { kind: 'flow', bridge: 'tiếp theo.' } }),
    };
  });
  const cfg = { narrativeContractVersion: 1, frames: sampleFrames };
  assert.ok(validateFrameNarrativeContract(cfg).length > 0, 'strict legacy 390 cap rejects 480-word script');
  assert.deepEqual(validateFrameNarrativeContract(cfg, short13), [], 'tempo=1.3 short policy accepts ~480-word script');
});

test('V26: dual frame-takram-organic resolves frameLibrary + frameAi, preserves Gallery, accepts trend guidance, inlines Manrope and exempts fill-box SVG scale', async () => {
  const tpl = await resolveTemplate(join(libraryDir, 'frame-takram-organic'));
  assert.ok(tpl.frameLibrary, 'keeps frameLibrary for Gallery preview & metadata');
  assert.ok(tpl.frameAi, 'enables 4-phase frameAi generation');
  assert.equal(tpl.framePack, undefined, 'dual template must not construct static framePack');
  assert.ok(tpl.files.has('.prompts/input-to-frames.md'), 'embeds shared plan prompt in snapshot');
  assert.ok(tpl.files.has('.prompts/frame-html.md'), 'embeds shared html prompt in snapshot');

  // Gallery preview continues working
  const galleryHtml = frameGalleryPage(tpl);
  assert.match(galleryHtml, /contentkit\.gallery\.play/u);

  // Plan prompt receives trend guidance, contentMode override and planning stats
  const policy = frameNarrativePolicy({ contentMode: 'short', explicitContentMode: 'short', tempo: 1.3 });
  const planPrompt = assembleFramePlanPrompt(
    { text: 'Anthropic dừng kiểm tra thiết bị Umber Finch trên Claude Desktop.', provenance: {} },
    tpl,
    { maxPromptChars: 12000 },
    { guidance: 'Từ khoá: ["Umber Finch","Claude Desktop"]', policy },
  );
  assert.match(planPrompt.prompt, /Umber Finch/);
  assert.match(planPrompt.prompt, /NARRATIVE BUDGET OVERRIDE/);
  assert.ok(planPrompt.promptChars < 65_536);

  // SVG group CSS scale with transform-box: fill-box (as in frame-takram-organic) is allowed
  const svgHtml = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>
    .node { transform-box: fill-box; transform-origin: center; transform: scale(0); }
    body { font-family: 'Manrope', sans-serif; }
  </style></head><body><svg viewBox="0 0 100 100"><g class="node"><circle cx="50" cy="50" r="10"/></g></svg></body></html>`;
  assert.deepEqual(validateGeneratedFrameHtml(svgHtml), []);

  // window.__kitInput is rejected
  assert.ok(validateGeneratedFrameHtml('<!DOCTYPE html><script>const x = window.__kitInput.title;</script>').some((e) => /__kitInput/u.test(e)));

  // Offline Manrope font CSS and charset are inlined into prepared HTML
  const prepared = await prepareFrameAiPage(svgHtml, tpl.frameAi.design);
  assert.match(prepared, /<meta charset="utf-8">/i);
  assert.ok(prepared.indexOf('<meta charset="utf-8">') < prepared.indexOf('<script'));
  assert.match(prepared, /Manrope/u);
  assert.match(prepared, /data:font\/woff2;base64,/u);
});

test('V26: frame-product-promo-30s compacts TEMPLATE SOURCE below 65536-char Gateway cap and preserves warm-pad BGM', async () => {
  const tpl = await resolveTemplate(join(libraryDir, 'frame-product-promo-30s'));
  assert.ok(tpl.frameAi.design.source.length <= 33_000, `design source compacted (${tpl.frameAi.design.source.length} chars)`);
  const htmlPrompt = assembleFrameHtmlPrompt(tpl, {
    id: 'hero-1', role: 'hook', layout: 'hero', motion: 'punch', transition: 'cut',
    brief: 'Giới thiệu nhanh tính năng nổi bật.', narration: 'Đây là điểm nổi bật nhất.',
  });
  assert.ok(htmlPrompt.promptChars < 65_536, `HTML prompt (${htmlPrompt.promptChars}) must stay under ai-cli-wrapper 65536 cap`);

  const html = '<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"></head><body><h1>Promo</h1></body></html>';
  const rendered = await frameAiRender(
    {
      schemaVersion: 1, language: 'vi', narration: { language: 'vi' },
      metadata: { title: 'Promo', description: 'Promo', hashtags: ['#dev'] },
      scenes: [{ id: 'hero-1', narration: 'Lời đọc mẫu.', page: 'hero-1' }],
    },
    { ...tpl, frameAi: { ...tpl.frameAi, pages: new Map([['hero-1', html]]) } },
    tpl.manifest.renderer,
    {},
  );
  assert.equal(rendered.bgm?.assetId, 'warm-pad');
  assert.equal(rendered.frameConfig.audio.bgm.enabled, true);
});

test('V26: computeReviewBatches splits large frame sets under 48000 chars and frameAiStep skips story for adFilter', () => {
  const bigHtml = '<!DOCTYPE html><body>' + 'a'.repeat(16_000) + '</body>';
  const frames = Array.from({ length: 8 }, (_, i) => ({ id: `f-${i}` }));
  const pages = new Map(frames.map(({ id }) => [id, bigHtml]));
  const batches = computeReviewBatches(frames, pages);
  assert.ok(batches.length >= 3, `expected >= 3 review batches, got ${batches.length}`);
  assert.deepEqual(batches.flat(), frames.map(({ id }) => id));

  const adGen = { frameAi: { config: { frames: [{ id: 'ad-1' }] }, pages: {} } };
  assert.equal(frameAiStep(adGen, { adFilter: true }).kind, 'html', 'ads-chibi skips story review phase');
  assert.equal(frameAiStep(adGen, { adFilter: false }).kind, 'story');
});

test('V26: Tailwind CDN packs compile dynamic Tailwind v4 utilities offline', async () => {
  const tpl = await resolveTemplate(join(libraryDir, 'frame-data-chart-nyt'));
  const html = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8">
    <script src="https://cdn.tailwindcss.com"></script>
  </head><body class="bg-slate-950 text-white p-12"><div class="grid grid-cols-2 gap-6"><span class="text-4xl font-bold">150+</span></div></body></html>`;
  const prepared = await prepareFrameAiPage(html, tpl.frameAi.design);
  assert.doesNotMatch(prepared, /cdn\.tailwindcss\.com/u);
  assert.match(prepared, /grid-template-columns/u);
});

test('V26: Frame captions stay clear of page content, and Chibi layouts keep their own caption place', () => {
  const captions = { bottomPx: 360 };
  const place = (options) => {
    const { topPx, bottomPx, left } = frameTimeline.captionPlacement(captions, options);
    return { topPx, bottomPx, left };
  };
  assert.deepEqual(place({ captionTop: 1576 }), { topPx: 1576, bottomPx: 360, left: undefined }, 'page without Chibi');
  assert.deepEqual(place({ captionTop: 1576, zone: PRESENTER_ZONE }), { topPx: 1560, bottomPx: 360, left: 290 }, 'Chibi in the presenter zone');
  assert.deepEqual(place({ captionBottom: 105 }), { topPx: undefined, bottomPx: 105, left: undefined }, 'compare-a-b with Chibi');
  assert.deepEqual(place({}), { topPx: undefined, bottomPx: 360, left: undefined }, 'older Frame packs');
});

test('V26: frame-ads-chibi puts the caption at the bottom edge with Chibi and below the content without it', async () => {
  const tpl = await resolveTemplate(join(libraryDir, 'frame-ads-chibi'));
  const html = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"></head><body>
    <div class="presenter-stage"><img id="presenter-tech" src="assets/presenter-tech.png"></div></body></html>`;
  const plan = {
    schemaVersion: 1, language: 'vi', narration: { language: 'vi' },
    metadata: { title: 'Ads', description: 'Ads', hashtags: ['#ads'] },
    scenes: [{ id: 's1', narration: 'Mở đầu.', page: 's1' }],
  };
  const render = async (chibi) => (await frameAiRender(plan,
    { ...tpl, presentation: { chibi }, frameAi: { ...tpl.frameAi, pages: new Map([['s1', html]]) } }, tpl.manifest.renderer, {})).frameConfig;
  const on = await render(true);
  assert.deepEqual([on.captionBottom, on.captionTop], [105, undefined]);
  const off = await render(false);
  assert.deepEqual([off.captionBottom, off.captionTop], [undefined, 1576]);
});

test('V26: compare-a-b presenterSegments, captionBottom=105, layout audit & Electric Studio palette audit', async () => {
  const frame = {
    presenterSegments: [
      { state: 'neutral', text: 'Mở đầu so sánh.' },
      { state: 'a', text: 'Bên A nhanh hơn nhiều.' },
      { state: 'b', text: 'Bên B tiết kiệm bộ nhớ.' },
    ],
  };
  applyPresenterSegments(frame);
  assert.equal(frame.narration, 'Mở đầu so sánh. Bên A nhanh hơn nhiều. Bên B tiết kiệm bộ nhớ.');
  assert.equal(frame.presenterTimeline.length, 3);
  assert.equal(frame.presenterTimeline[0].at, 0);
  assert.equal(frame.presenterTimeline[1].state, 'a');
  assert.equal(frame.presenterTimeline[2].state, 'b');

  // Compare A/B layout measurements catch unequal column widths and explainer overlap
  const layoutErrors = validateFrameLayoutMeasurements({
    sideA: { width: 460 },
    sideB: { width: 490 },
    explainer: { bottom: 1360 },
    presenters: [{ top: 1340 }],
    primaryLabels: [],
  }, { equalColumnTolerancePx: 2, minimumVerticalGapPx: 8 });
  assert.equal(layoutErrors.length, 2);

  // Split-panel palette audit rejects off-palette colors on Electric Studio
  const paletteErrors = validateSplitFramePalette(
    '<style>body{background:#ffffff;color:#ff00aa}</style>',
    ['#ffffff', '#4361ee', '#0a0a0a'],
  );
  assert.equal(paletteErrors.length, 1);

  // Compare A/B frameAiRender sets captionBottom=105 when Chibi is on, omits when Chibi is off
  const tpl = await resolveTemplate(join(libraryDir, 'frame-compare-a-b'));
  const html = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"></head><body>
    <div id="card-a"></div><div id="card-b"></div><div class="explainer-callout"></div>
    <div class="presenter-stage"><img id="presenter-neutral" src="assets/center.png"><img id="presenter-a" src="assets/left.png"><img id="presenter-b" src="assets/right.png"></div>
  </body></html>`;
  const on = await frameAiRender(
    {
      schemaVersion: 1, language: 'vi', narration: { language: 'vi' },
      metadata: { title: 'AB', description: 'AB', hashtags: ['#ab'] },
      scenes: [{ id: 's1', narration: 'Mở đầu.', page: 's1' }],
    },
    { ...tpl, presentation: { chibi: true }, frameAi: { ...tpl.frameAi, pages: new Map([['s1', html]]) } },
    tpl.manifest.renderer,
    {},
  );
  assert.equal(on.frameConfig.captionBottom, 105);

  const off = await frameAiRender(
    {
      schemaVersion: 1, language: 'vi', narration: { language: 'vi' },
      metadata: { title: 'AB', description: 'AB', hashtags: ['#ab'] },
      scenes: [{ id: 's1', narration: 'Mở đầu.', page: 's1' }],
    },
    { ...tpl, presentation: { chibi: false }, frameAi: { ...tpl.frameAi, pages: new Map([['s1', html]]) } },
    tpl.manifest.renderer,
    {},
  );
  assert.equal(off.frameConfig.captionBottom, undefined);
  // Without Chibi the caption sits below the page content, which may reach y=1560 (frame-html.md).
  assert.equal(on.frameConfig.captionTop, undefined);
  assert.equal(off.frameConfig.captionTop, 1576);
  const $off = load(off.files.get('s1'));
  assert.match($off.html(), /\.presenter-stage.*display:\s*none\s*!important/u);
});

test('V26: legacy snapshot without frameAi remains backward-compatible and uncommitted frameAi exposes preview via inspectContent', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'contentkit-v26-compat-'));
  t.after(() => rm(work, { recursive: true, force: true }));

  // 1. Copy frame-takram-organic and strip frameAi to simulate an old server run snapshot
  const legacyDir = join(work, 'templates', 'legacy-takram');
  await cp(join(libraryDir, 'frame-takram-organic'), legacyDir, { recursive: true });
  await writeFile(join(legacyDir, 'template.yaml'),
    (await readFile(join(legacyDir, 'template.yaml'), 'utf8'))
      .replace(/^id: .*$/mu, 'id: legacy-takram')
      .replace(/\nframeAi:\n(?:  .*\n)*/u, '\n'));
  const legacyTpl = await resolveTemplate(legacyDir);
  assert.equal(legacyTpl.frameAi, undefined);
  assert.ok(legacyTpl.frameLibrary);
  assert.ok(legacyTpl.framePack);

  // 2. Uncommitted frameAi run exposes read-only preview via inspectContent
  const configPath = join(work, 'contentkit.yaml');
  await writeFile(configPath, stringify({
    schemaVersion: 1,
    ai: { active: 'fixture', profiles: {
      fixture: { transport: 'chat-completions', model: 'fixture', baseUrl: 'http://127.0.0.1:9' },
    } },
  }));
  const config = await loadConfig(configPath, {
    cwd: work, env: { ...process.env, [ENV_LOCK_FILE]: join(work, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(work, 'lock-state') },
  });
  let calls = 0;
  const app = createApp(config, {
    fetch: async (_url, req) => {
      calls += 1;
      const prompt = JSON.parse(req.body).messages.at(-1).content;
      if (prompt.includes('input-to-frames')) {
        return Response.json({
          choices: [{
            message: {
              content: JSON.stringify({
                title: 'Umber Finch Preview',
                narrativeContractVersion: 1,
                hookVariants: [
                  { id: 'question', text: 'Umber Finch thu thập dữ liệu gì?' },
                  { id: 'result', text: 'Anthropic dừng kiểm tra thiết bị' },
                  { id: 'contrarian', text: 'Mã kiểm tra rộng hơn công bố' },
                ],
                selectedHook: 'question',
                sourceCoverage: [{ topic: 'Umber Finch', frameIds: ['scene-1'] }],
                frames: [{
                  id: 'scene-1', role: 'takeaway', layout: 'hero', motion: 'calm', transition: 'cut',
                  narration: 'Kiểm tra phiên bản Claude Desktop ngay hôm nay để đảm bảo đã gỡ mã.',
                  brief: 'Thẻ kiểm tra 3 mốc phiên bản Stable, Latest, Staggered.',
                }],
                tiktokMetadata: { title: 'Umber Finch Preview', hashtags: ['devnguoilao', 'anhnq41'], description: 'Phân tích Umber Finch.' },
              }),
            },
          }],
        });
      }
      if (prompt.includes('narrative quality gate')) {
        return Response.json({ choices: [{ message: { content: JSON.stringify({ status: 'pass', fixes: [], summary: 'ok' }) } }] });
      }
      // Fail on HTML phase so the run stops mid-generation with saved plan/story!
      return new Response('simulated failure', { status: 500 });
    },
  });

  let failedRunId;
  await assert.rejects(app.generate({
    template: 'frame-takram-organic',
    language: 'vi',
    source: { kind: 'text', value: 'Anthropic dừng kiểm tra thiết bị Umber Finch.' },
  }), (err) => {
    failedRunId = err.runId;
    return Boolean(failedRunId);
  });
  assert.ok(calls >= 3);
  const inspected = await app.inspectContent(failedRunId);
  assert.equal(inspected.preview, true);
  assert.equal(inspected.planSha256, null);
  assert.equal(inspected.capabilities.reviseDraft, false);
  assert.equal(inspected.plan.metadata.title, 'Umber Finch Preview');
  assert.equal(inspected.plan.scenes.length, 1);
});

test('V26: serviceParallelCapacity queries ai-cli-wrapper /v1/service/parallel and falls back safely to 1', async () => {
  const seen = [];
  const cap = await serviceParallelCapacity(
    async (url, init) => {
      seen.push({ url, auth: init?.headers?.Authorization });
      return Response.json({ schemaVersion: 1, maxParallel: 10, defaultMaxParallel: 2, overridden: true, inUse: 2 });
    },
    { transport: 'ai-cli-wrapper', baseUrl: 'http://127.0.0.1:8893' },
    'secret-token',
  );
  assert.deepEqual(cap, { maxParallel: 10, inUse: 2, supported: true });
  assert.equal(seen[0].url, 'http://127.0.0.1:8893/v1/service/parallel');
  assert.equal(seen[0].auth, 'Bearer secret-token');

  // Non-wrapper transport falls back to 1 without hitting network
  const nonWrapper = await serviceParallelCapacity(
    async () => { throw new Error('must not fetch'); },
    { transport: 'chat-completions', baseUrl: 'http://127.0.0.1:9' },
    'tok',
  );
  assert.deepEqual(nonWrapper, { maxParallel: 1, inUse: 0, supported: false });

  // 404 or network failure falls back safely to 1
  const missing = await serviceParallelCapacity(
    async () => new Response('not found', { status: 404 }),
    { transport: 'ai-cli-wrapper', baseUrl: 'http://127.0.0.1:8893' },
    'tok',
  );
  assert.deepEqual(missing, { maxParallel: 1, inUse: 0, supported: false });
});

test('V26: parallel frame.html and frame.review execute concurrently via Gateway maxParallel and preserve multi-batch fixes', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'contentkit-v26-parallel-'));
  t.after(() => rm(work, { recursive: true, force: true }));

  const configPath = join(work, 'contentkit.yaml');
  await writeFile(configPath, stringify({
    schemaVersion: 1,
    ai: {
      active: 'wrapper',
      profiles: {
        wrapper: {
          transport: 'ai-cli-wrapper',
          baseUrl: 'http://127.0.0.1:9',
          workspaceId: 'content-generation',
          provider: 'codex',
          agent: 'default',
          stream: false,
          tokenEnv: 'CONTENT_AI_TOKEN',
        },
      },
    },
  }));
  const env = {
    ...process.env,
    CONTENT_AI_TOKEN: 'test-token',
    CONTENTKIT_BROWSER_BIN: '',
    [ENV_LOCK_FILE]: join(work, 'host.lock'),
    [ENV_LOCK_STATE_DIR]: join(work, 'lock-state'),
  };
  const config = await loadConfig(configPath, { cwd: work, env });

  const frameIds = ['f-1', 'f-2', 'f-3', 'f-4', 'f-5', 'f-6'];
  const buildPlan = () => ({
    title: 'Parallel Test Video',
    narrativeContractVersion: 1,
    hookVariants: [
      { id: 'question', text: 'Hook 1' },
      { id: 'result', text: 'Hook 2' },
      { id: 'contrarian', text: 'Hook 3' },
    ],
    selectedHook: 'question',
    sourceCoverage: [{ topic: 'Parallelism', frameIds }],
    frames: frameIds.map((id, idx) => ({
      id,
      role: idx === 0 ? 'hook' : idx === frameIds.length - 1 ? 'takeaway' : 'body',
      layout: 'hero',
      motion: 'calm',
      transition: 'cut',
      narration: idx === frameIds.length - 1
        ? `Cảnh ${idx + 1} chốt lại toàn bộ quy trình dựng song song.`
        : `Cảnh ${idx + 1} giải thích phần nội dung chi tiết tiếp theo.`,
      brief: `Bố cục cảnh ${idx + 1} cho ${id}.`,
      ...(idx === frameIds.length - 1 ? {} : { boundaryAfter: { kind: 'flow', bridge: 'tiếp theo.' } }),
    })),
    tiktokMetadata: { title: 'Parallel Test Video', hashtags: ['dev'], description: 'Mô tả song song.' },
  });

  // Large ~17 KB HTML per frame so 6 frames force >= 3 review batches under 48 KB cap!
  const pad = 'x'.repeat(17_000);
  const makeHtml = (id, tag = 'initial') => `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>body{background:#fff;color:#111}</style></head><body><h1>${id}-${tag}</h1><!-- ${pad} --></body></html>`;

  let inFlightHtml = 0;
  let maxInFlightHtml = 0;
  let inFlightReview = 0;
  let maxInFlightReview = 0;
  let runSeq = 0;
  const progressEvents = [];

  const app = createApp(config, {
    fetch: async (url, req) => {
      if (String(url).endsWith('/v1/service/parallel')) {
        return Response.json({ schemaVersion: 1, maxParallel: 4, defaultMaxParallel: 1, overridden: true, inUse: 0 });
      }
      const body = JSON.parse(req.body);
      const prompt = body.prompt;
      const runId = `gw-run-${++runSeq}`;
      if (prompt.includes('input-to-frames')) {
        return Response.json({ run_id: runId, provider: 'codex', text: JSON.stringify(buildPlan()) });
      }
      if (prompt.includes('narrative quality gate')) {
        return Response.json({ run_id: runId, provider: 'codex', text: JSON.stringify({ status: 'pass', fixes: [], summary: 'ok' }) });
      }
      if (prompt.includes('final UI quality gate')) {
        inFlightReview++;
        maxInFlightReview = Math.max(maxInFlightReview, inFlightReview);
        try {
          await new Promise((resolve) => setTimeout(resolve, 60));
          const jsonStart = prompt.indexOf('## GENERATED FRAMES\n');
          const batchFrames = JSON.parse(prompt.slice(jsonStart + '## GENERATED FRAMES\n'.length));
          // Fix the first frame in each batch to verify parallel review fixes from multiple batches are all preserved!
          const first = batchFrames[0];
          return Response.json({
            run_id: runId,
            provider: 'codex',
            text: JSON.stringify({
              status: 'fixed',
              fixes: [{ id: first.id, html: makeHtml(first.id, 'reviewed') }],
              summary: `Fixed ${first.id}`,
            }),
          });
        } finally {
          inFlightReview--;
        }
      }
      // HTML generation call
      const idMatch = prompt.match(/Bố cục cảnh \d+ cho (f-\d+)/u);
      const frameId = idMatch?.[1] ?? 'f-1';
      inFlightHtml++;
      maxInFlightHtml = Math.max(maxInFlightHtml, inFlightHtml);
      try {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return Response.json({ run_id: runId, provider: 'codex', text: makeHtml(frameId, 'initial') });
      } finally {
        inFlightHtml--;
      }
    },
  });

  const run = await app.generate({
    template: 'frame-takram-organic',
    language: 'vi',
    source: { kind: 'text', value: 'Kiểm thử dựng khung hình song song và rà soát UI song song.' },
  }, {
    onEvent: (ev) => { if (ev.type === 'frame.progress') progressEvents.push(ev); },
  });

  assert.equal(run.state, 'completed');
  assert.ok(maxInFlightHtml >= 3, `expected >= 3 concurrent HTML calls (maxParallel=4), got ${maxInFlightHtml}`);
  assert.ok(maxInFlightReview >= 2, `expected >= 2 concurrent review batch calls, got ${maxInFlightReview}`);
  assert.ok(progressEvents.some((e) => e.stage === 'frame.html' && /song song/u.test(e.message)));
  assert.ok(progressEvents.some((e) => e.stage === 'frame.review' && /song song/u.test(e.message)));

  // Verify every reviewed batch fix was preserved on disk AND passes snapshot/commit integrity checks!
  const inspected = await app.inspectContent(run.id);
  assert.equal(inspected.plan.scenes.length, 6);
  const f1Disk = await readFile(join(config.paths.runsDir, run.id, 'frame-ai', 'f-1.html'), 'utf8');
  assert.match(f1Disk, /f-1-reviewed/u);
  const reviewedCount = (await Promise.all(
    frameIds.map((id) => readFile(join(config.paths.runsDir, run.id, 'frame-ai', `${id}.html`), 'utf8')),
  )).filter((html) => html.includes('-reviewed')).length;
  assert.ok(reviewedCount >= 2, `expected fixes from >= 2 parallel review batches on disk, got ${reviewedCount}`);
});

test('V26: partial failure in parallel frame.html preserves completed checkpoints and resume skips already-saved frames', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'contentkit-v26-parallel-resume-'));
  t.after(() => rm(work, { recursive: true, force: true }));

  const configPath = join(work, 'contentkit.yaml');
  await writeFile(configPath, stringify({
    schemaVersion: 1,
    ai: {
      active: 'wrapper',
      profiles: {
        wrapper: {
          transport: 'ai-cli-wrapper',
          baseUrl: 'http://127.0.0.1:9',
          workspaceId: 'content-generation',
          provider: 'codex',
          agent: 'default',
          stream: false,
          tokenEnv: 'CONTENT_AI_TOKEN',
        },
      },
    },
  }));
  const env = {
    ...process.env,
    CONTENT_AI_TOKEN: 'test-token',
    CONTENTKIT_BROWSER_BIN: '',
    [ENV_LOCK_FILE]: join(work, 'host.lock'),
    [ENV_LOCK_STATE_DIR]: join(work, 'lock-state'),
  };
  const config = await loadConfig(configPath, { cwd: work, env });

  const frameIds = ['f-1', 'f-2', 'f-3', 'f-4'];
  let failF3 = true;
  let runSeq = 0;
  const htmlCallsByFrame = new Map();

  const makeHtml = (id) => `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>body{background:#fff;color:#111}</style></head><body><h1>${id}</h1></body></html>`;

  const app = createApp(config, {
    fetch: async (url, req) => {
      if (String(url).endsWith('/v1/service/parallel')) {
        return Response.json({ schemaVersion: 1, maxParallel: 4, defaultMaxParallel: 1, overridden: true, inUse: 0 });
      }
      const prompt = JSON.parse(req.body).prompt;
      const runId = `gw-run-${++runSeq}`;
      if (prompt.includes('input-to-frames')) {
        return Response.json({
          run_id: runId,
          provider: 'codex',
          text: JSON.stringify({
            title: 'Partial Resume Test',
            narrativeContractVersion: 1,
            hookVariants: [
              { id: 'question', text: 'H1' },
              { id: 'result', text: 'H2' },
              { id: 'contrarian', text: 'H3' },
            ],
            selectedHook: 'question',
            sourceCoverage: [{ topic: 'Resume', frameIds }],
            frames: frameIds.map((id, idx) => ({
              id,
              role: idx === 0 ? 'hook' : idx === frameIds.length - 1 ? 'takeaway' : 'body',
              layout: 'hero',
              motion: 'calm',
              transition: 'cut',
              narration: idx === frameIds.length - 1
                ? `Cảnh ${idx + 1} kết thúc kiểm thử.`
                : `Cảnh ${idx + 1} chuẩn bị bước tiếp theo.`,
              brief: `Bố cục cho ${id}.`,
              ...(idx === frameIds.length - 1 ? {} : { boundaryAfter: { kind: 'flow', bridge: 'tiếp theo.' } }),
            })),
            tiktokMetadata: { title: 'Partial Resume Test', hashtags: ['dev'], description: 'Resume test.' },
          }),
        });
      }
      if (prompt.includes('narrative quality gate') || prompt.includes('final UI quality gate')) {
        return Response.json({ run_id: runId, provider: 'codex', text: JSON.stringify({ status: 'pass', fixes: [], summary: 'ok' }) });
      }
      const frameId = prompt.match(/Bố cục cho (f-\d+)/u)?.[1] ?? 'f-1';
      htmlCallsByFrame.set(frameId, (htmlCallsByFrame.get(frameId) ?? 0) + 1);
      await new Promise((resolve) => setTimeout(resolve, 40));
      if (frameId === 'f-3' && failF3) {
        return Response.json(
          { detail: { code: 'provider_failed', message: 'Simulated transient error on f-3' } },
          { status: 502 },
        );
      }
      return Response.json({ run_id: runId, provider: 'codex', text: makeHtml(frameId) });
    },
  });

  let failedRunId;
  await assert.rejects(app.generate({
    template: 'frame-takram-organic',
    language: 'vi',
    source: { kind: 'text', value: 'Kiểm thử khôi phục checkpoint khi 1 cảnh trong đợt song song bị lỗi.' },
  }), (err) => {
    failedRunId = err.runId;
    return Boolean(failedRunId);
  });

  const failedStatus = await app.status(failedRunId);
  assert.equal(failedStatus.state, 'failed');
  // Sibling frames f-1, f-2, f-4 completed and checkpointed on disk!
  assert.deepEqual(Object.keys(failedStatus.generation.frameAi.pages).sort(), ['f-1', 'f-2', 'f-4']);

  // Now fix f-3 and resume: ONLY f-3 should call HTML generation!
  failF3 = false;
  const resumed = await app.resume(failedRunId);
  assert.equal(resumed.state, 'completed');
  assert.equal(htmlCallsByFrame.get('f-1'), 1, 'f-1 must not be regenerated on resume');
  assert.equal(htmlCallsByFrame.get('f-2'), 1, 'f-2 must not be regenerated on resume');
  assert.equal(htmlCallsByFrame.get('f-4'), 1, 'f-4 must not be regenerated on resume');
  assert.equal(htmlCallsByFrame.get('f-3'), 2, 'f-3 should run once during initial wave and once on resume');

  const inspected = await app.inspectContent(failedRunId);
  assert.equal(inspected.plan.scenes.length, 4);
});

async function parallelWaveHarness(t, { frameIds, onHtml, onLookup }) {
  const work = await mkdtemp(join(tmpdir(), 'contentkit-v26-wave-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const configPath = join(work, 'contentkit.yaml');
  await writeFile(configPath, stringify({
    schemaVersion: 1,
    ai: {
      active: 'wrapper',
      profiles: {
        wrapper: {
          transport: 'ai-cli-wrapper', baseUrl: 'http://127.0.0.1:9', workspaceId: 'content-generation',
          provider: 'codex', agent: 'default', stream: false, tokenEnv: 'CONTENT_AI_TOKEN',
        },
      },
    },
  }));
  const env = {
    ...process.env,
    CONTENT_AI_TOKEN: 'test-token',
    CONTENTKIT_BROWSER_BIN: '',
    [ENV_LOCK_FILE]: join(work, 'host.lock'),
    [ENV_LOCK_STATE_DIR]: join(work, 'lock-state'),
  };
  const config = await loadConfig(configPath, { cwd: work, env });
  const makeHtml = (id) => `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>body{background:#fff;color:#111}</style></head><body><h1>page-of-${id}</h1></body></html>`;
  let runSeq = 0;
  const app = createApp(config, {
    fetch: async (url, req) => {
      const href = String(url);
      if (href.endsWith('/v1/service/parallel')) {
        return Response.json({ schemaVersion: 1, maxParallel: 4, defaultMaxParallel: 1, overridden: true, inUse: 0 });
      }
      if (req.method === 'GET' && href.includes('/v1/attempts/')) {
        return onLookup(decodeURIComponent(href.split('/v1/attempts/')[1].split('?')[0]), makeHtml);
      }
      const prompt = JSON.parse(req.body).prompt;
      const runId = `gw-run-${++runSeq}`;
      if (prompt.includes('input-to-frames')) {
        return Response.json({
          run_id: runId,
          provider: 'codex',
          text: JSON.stringify({
            title: 'Wave Reconcile Test',
            narrativeContractVersion: 1,
            hookVariants: [{ id: 'question', text: 'H1' }, { id: 'result', text: 'H2' }, { id: 'contrarian', text: 'H3' }],
            selectedHook: 'question',
            sourceCoverage: [{ topic: 'Reconcile', frameIds }],
            frames: frameIds.map((id, idx) => ({
              id,
              role: idx === 0 ? 'hook' : idx === frameIds.length - 1 ? 'takeaway' : 'body',
              layout: 'hero',
              motion: 'calm',
              transition: 'cut',
              narration: idx === frameIds.length - 1 ? `Cảnh ${idx + 1} kết thúc kiểm thử.` : `Cảnh ${idx + 1} chuẩn bị bước tiếp theo.`,
              brief: `Bố cục cho ${id}.`,
              ...(idx === frameIds.length - 1 ? {} : { boundaryAfter: { kind: 'flow', bridge: 'tiếp theo.' } }),
            })),
            tiktokMetadata: { title: 'Wave Reconcile Test', hashtags: ['dev'], description: 'Reconcile test.' },
          }),
        });
      }
      if (prompt.includes('narrative quality gate') || prompt.includes('final UI quality gate')) {
        return Response.json({ run_id: runId, provider: 'codex', text: JSON.stringify({ status: 'pass', fixes: [], summary: 'ok' }) });
      }
      const frameId = prompt.match(/Bố cục cho (f-\d+)/u)?.[1];
      await new Promise((resolve) => setTimeout(resolve, 30));
      return onHtml(frameId, { runId, attemptId: req.headers['X-Attempt-Id'], makeHtml });
    },
  });
  const pageOf = (runId, id) => readFile(join(config.paths.runsDir, runId, 'frame-ai', `${id}.html`), 'utf8');
  const request = {
    template: 'frame-takram-organic',
    language: 'vi',
    source: { kind: 'text', value: 'Kiểm thử đối soát các attempt chưa rõ kết quả trong đợt dựng song song.' },
  };
  return { app, config, request, pageOf };
}

test('V26: resume reconciles every dispatch_unknown attempt of a parallel wave into its own frame', async (t) => {
  const frameIds = ['f-1', 'f-2', 'f-3', 'f-4', 'f-5'];
  const lost = new Map(); // attemptId -> frameId
  const htmlCalls = new Map();
  let firstWave = true;
  const { app, request, pageOf } = await parallelWaveHarness(t, {
    frameIds,
    onHtml: (frameId, { runId, attemptId, makeHtml }) => {
      htmlCalls.set(frameId, (htmlCalls.get(frameId) ?? 0) + 1);
      if (firstWave && frameId === 'f-2') {
        return Response.json({ detail: { code: 'provider_failed', message: 'confirmed failure on f-2' } }, { status: 502 });
      }
      if (firstWave && (frameId === 'f-3' || frameId === 'f-5')) {
        lost.set(attemptId, frameId);
        throw new Error('socket hang up');
      }
      return Response.json({ run_id: runId, provider: 'codex', text: makeHtml(frameId) });
    },
    onLookup: (attemptId, makeHtml) => {
      if (firstWave || !lost.has(attemptId)) return new Response('missing', { status: 404 });
      return Response.json({
        attempt_id: attemptId, workspace_id: 'content-generation', provider: 'codex', run_id: `gw-lost-${lost.get(attemptId)}`,
        state: 'completed', outcome_confirmed: true, text: makeHtml(lost.get(attemptId)),
      });
    },
  });

  let runId;
  await assert.rejects(app.generate(request), (err) => { runId = err.runId; return Boolean(runId); });
  const held = await app.status(runId);
  assert.equal(held.state, 'dispatch_unknown');
  const unknown = held.attempts.filter(({ state }) => state === 'dispatch_unknown');
  assert.deepEqual(unknown.map(({ task }) => task.frameId).sort(), ['f-3', 'f-5']);
  assert.ok(held.attempts.every(({ finishedAt, state }) => state === 'dispatch_unknown' || typeof finishedAt === 'string'));

  firstWave = false;
  const resumed = await app.resume(runId);
  assert.equal(resumed.state, 'completed');
  for (const id of frameIds) assert.match(await pageOf(runId, id), new RegExp(`page-of-${id}<`, 'u'), `${id} must show its own page`);
  assert.equal(htmlCalls.get('f-3'), 1, 'f-3 is recovered from the Gateway, not dispatched again');
  assert.equal(htmlCalls.get('f-5'), 1, 'f-5 is recovered from the Gateway, not dispatched again');
  assert.equal(htmlCalls.get('f-2'), 2, 'only the confirmed failure is dispatched again');
  assert.ok(resumed.attempts.every(({ state }) => state !== 'dispatch_unknown'));
});

test('V26: a parallel wave attempt the Gateway cannot confirm holds the run until --resend-unknown', async (t) => {
  const frameIds = ['f-1', 'f-2', 'f-3'];
  const htmlCalls = new Map();
  let lose = true;
  const { app, request, pageOf } = await parallelWaveHarness(t, {
    frameIds,
    onHtml: (frameId, { runId, makeHtml }) => {
      htmlCalls.set(frameId, (htmlCalls.get(frameId) ?? 0) + 1);
      if (lose && frameId === 'f-2') throw new Error('socket hang up');
      return Response.json({ run_id: runId, provider: 'codex', text: makeHtml(frameId) });
    },
    onLookup: () => new Response('missing', { status: 404 }),
  });
  let runId;
  await assert.rejects(app.generate(request), (err) => { runId = err.runId; return Boolean(runId); });
  lose = false;
  await assert.rejects(app.resume(runId), /dispatch_unknown|resend-unknown/u);
  assert.equal(htmlCalls.get('f-2'), 1, 'an unconfirmed attempt is not dispatched again without the operator');
  assert.equal((await app.status(runId)).state, 'dispatch_unknown');

  const resumed = await app.resume(runId, { resendUnknown: true });
  assert.equal(resumed.state, 'completed');
  assert.equal(htmlCalls.get('f-2'), 2);
  assert.match(await pageOf(runId, 'f-2'), /page-of-f-2</u);
  const resent = resumed.attempts.find(({ resentFromAttemptId }) => resentFromAttemptId);
  assert.equal(resent.task.frameId, 'f-2');
  assert.equal(resumed.operatorDecisions.filter(({ action }) => action === 'resend_unknown').length, 1);
});
