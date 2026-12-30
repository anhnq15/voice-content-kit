import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { load } from 'cheerio';
import { stringify } from 'yaml';
import { createApp, ENV_LOCK_FILE, ENV_LOCK_STATE_DIR, loadConfig, resolveTemplate } from '../src/app/index.mjs';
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

const libraryDir = fileURLToPath(new URL('../templates/frame-library/', import.meta.url));

test('V26: frameNarrativePolicy scales dynamically with tempo, contentMode, editorial and adFilter', () => {
  const legacy = frameNarrativePolicy();
  assert.equal(legacy.narrationWordBudget, 390);
  assert.deepEqual(legacy.roleLimits, { hook: 32, body: 42, takeaway: 48 });

  const short13 = frameNarrativePolicy({ contentMode: 'short', explicitContentMode: 'short', tempo: 1.3 });
  assert.ok(short13.narrationWordBudget >= 550, `tempo 1.3 budget ${short13.narrationWordBudget} must allow ~488 words`);
  assert.ok(short13.roleLimits.body >= 50);
  assert.ok(short13.suggestedMinFrames >= 9);

  const short15 = frameNarrativePolicy({ contentMode: 'short', explicitContentMode: 'short', tempo: 1.5 });
  assert.ok(short15.narrationWordBudget >= 640);
  assert.ok(short15.roleLimits.body >= 58);

  const long8 = frameNarrativePolicy({ contentMode: 'long', targetMinutes: 8, tempo: 1.3 });
  assert.equal(long8.targetSeconds, 480);
  assert.ok(long8.narrationWordBudget >= 1800);
  assert.ok(long8.roleLimits.body >= 90);

  const trending = frameNarrativePolicy({ editorial: true, tempo: 1.5 });
  assert.equal(trending.targetSeconds, 165);
  assert.ok(trending.narrationWordBudget >= 700);

  const ad = frameNarrativePolicy({ adFilter: true });
  assert.equal(ad.adFilter, true);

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
