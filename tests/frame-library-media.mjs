import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { stringify } from 'yaml';
import { frameGalleryPage, frameLibrarySound, frameSamplePage } from '../src/services/media/frame-library.mjs';
import { libraryClock, libraryTimeAt } from '../runtime/frame-timeline.mjs';
import { auditLibraryPresenter } from '../runtime/layout-audit.mjs';
import { createApp, ENV_LOCK_FILE, ENV_LOCK_STATE_DIR, loadConfig, resolveTemplate } from '../src/app/index.mjs';
import { compareLibraryPack } from './support/frame-library-golden.mjs';
import { kitClockSeek, launchBrowser } from './support/page-capture.mjs';

const catalog = [
  'frame-ads-chibi', 'frame-bold-poster', 'frame-bold-signal', 'frame-build-minimal',
  'frame-compare-a-b', 'frame-compare-a-b-cobalt', 'frame-compare-a-b-editorial',
  'frame-compare-a-b-forest', 'frame-compare-a-b-sunset', 'frame-creative-voltage',
  'frame-data-chart-nyt', 'frame-decision-tree', 'frame-electric-studio', 'frame-glitch-title',
  'frame-kinetic-type', 'frame-light-leak-cinema', 'frame-liquid-bg-hero', 'frame-logo-outro',
  'frame-nyt-graph', 'frame-pentagram-stat', 'frame-play-mode', 'frame-product-promo',
  'frame-product-promo-30s', 'frame-swiss-grid', 'frame-takram-organic', 'frame-vignelli',
  'frame-warm-grain', 'vfx-text-cursor',
];
const library = fileURLToPath(new URL('../templates/frame-library/', import.meta.url));
const goldens = fileURLToPath(new URL('../fixtures/visual-golden/frame-library/', import.meta.url));
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));

const fixtureVoice = `#!/usr/bin/env node
const {readFileSync} = require('node:fs');
const {execFileSync} = require('node:child_process');
const {join} = require('node:path');
const args = process.argv.slice(3);
const arg = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) {
  console.log('vieneu-frame-library-fixture');
} else {
  for (const line of readFileSync(arg('--test_list'), 'utf8').trim().split('\\n')) {
    const {id} = JSON.parse(line);
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
      'sine=frequency=480:sample_rate=24000', '-t', '0.4', join(arg('--res_dir'), id + '.wav')]);
  }
}`;

/**
 * An app over the built-in templates (and `<work>/templates`) with the fixture voice and a
 * fake gateway that answers every prompt with `answer()`. `onPrompt` sees each prompt.
 */
async function libraryApp(work, answer, onPrompt = () => {}) {
  const voice = join(work, 'voice.cjs');
  await writeFile(voice, fixtureVoice, { mode: 0o700 });
  const configPath = join(work, 'contentkit.yaml');
  await writeFile(configPath, stringify({
    schemaVersion: 1,
    ai: { active: 'fixture', profiles: {
      fixture: { transport: 'chat-completions', model: 'frame-fixture', baseUrl: 'http://127.0.0.1:9' },
    } },
    captions: { mode: 'segment', language: 'vi' },
    tts: {
      defaultProfileByLanguage: { vi: 'fixture' },
      profiles: { fixture: {
        engine: 'vieneu', language: 'vi', pythonBin: voice,
        model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo', voice: { kind: 'model-default' },
      } },
    },
  }));
  const config = await loadConfig(configPath, {
    cwd: work, env: { ...process.env, [ENV_LOCK_FILE]: join(work, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(work, 'lock-state') },
  });
  return createApp(config, { fetch: async (_url, req) => {
    const promptText = JSON.parse(req.body).messages.at(-1).content;
    onPrompt(promptText);
    const out = answer(promptText);
    return Response.json({ choices: [{ message: { content: typeof out === 'string' ? out : JSON.stringify(out) } }] });
  } });
}

const libraryRequest = (template, chibi) => ({
  template,
  language: 'vi',
  ...(chibi === undefined ? {} : { presentation: { chibi } }),
  source: { kind: 'text', value: `Dữ liệu mẫu cho ${template}.` },
});

/** One video frame as raw RGB bytes (1080x1920). */
async function videoFrame(video, frame) {
  const { stdout } = await promisify(execFile)('ffmpeg', ['-nostdin', '-v', 'error', '-i', video,
    '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
  { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}

test('Frame library catalog, gateway, offline layouts, narration, captions and snapshot recovery', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'contentkit-frame-library-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const buildFrameAiConfig = (template) => {
    const compare = template.startsWith('frame-compare-a-b');
    const ads = template === 'frame-ads-chibi';
    return {
      title: `Video mẫu ${template}`,
      ...(ads ? {} : { narrativeContractVersion: 1 }),
      musicMood: 'technology',
      hookVariants: [
        { id: 'question', text: 'Điểm chính cần biết là gì?' },
        { id: 'result', text: 'Kết quả rõ ràng trong một cảnh' },
        { id: 'contrarian', text: 'Góc nhìn khác biệt về giải pháp này' },
      ],
      selectedHook: 'question',
      sourceCoverage: [{ topic: template, frameIds: ['takeaway-1'] }],
      frames: [{
        id: 'takeaway-1',
        role: 'takeaway',
        layout: compare ? 'comparison' : 'hero',
        motion: 'calm',
        transition: 'cut',
        captionStyle: 'kinetic',
        safeZoneProfile: 'universal-short',
        ...(compare ? {
          presenterSegments: [
            { state: 'neutral', text: `So sánh nhanh cho ${template}.` },
            { state: 'a', text: 'Phương án A gọn nhẹ.' },
            { state: 'b', text: 'Phương án B linh hoạt.' },
          ],
          narration: `So sánh nhanh cho ${template}. Phương án A gọn nhẹ. Phương án B linh hoạt.`,
        } : {
          narration: `Tổng hợp thông tin trực quan và rõ ràng cho mẫu ${template}.`,
        }),
        brief: `Hiển thị thông tin chính của ${template} trong khung 1080x1920.`,
      }],
      tiktokMetadata: { title: `Video ${template}`, hashtags: ['devnguoilao', 'anhnq41'], description: `Mô tả ngắn cho ${template}.` },
    };
  };
  const buildFrameAiHtml = (template) => {
    if (template.startsWith('frame-compare-a-b')) {
      return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{width:1080px;height:1920px;background:#0a0f1c;color:#fff;font-family:sans-serif;position:relative;overflow:hidden}
.board{position:absolute;left:48px;top:180px;width:984px;display:grid;grid-template-columns:1fr 1fr;gap:24px}
.choice-card{background:#152238;border-radius:24px;padding:32px}
.explainer-callout{position:absolute;left:48px;top:900px;width:984px;padding:24px;background:#152238;border-radius:16px}
.presenter-stage{position:absolute;left:0;right:0;bottom:260px;height:320px;display:flex;justify-content:center}
.presenter-stage img{height:320px;width:auto;opacity:0}
</style></head><body>
<div class="board"><div id="card-a" class="choice-card"><div class="choice-title">Bên A</div></div><div id="card-b" class="choice-card"><div class="choice-title">Bên B</div></div></div>
<div class="explainer-callout">Điểm khác biệt cốt lõi giữa A và B.</div>
<div class="presenter-stage"><img id="presenter-neutral" src="assets/center.png" alt=""><img id="presenter-a" src="assets/left.png" alt=""><img id="presenter-b" src="assets/right.png" alt=""></div>
<script>const tl=gsap.timeline({paused:true});tl.to('#presenter-neutral',{opacity:1,duration:0.2});window.__timelines=window.__timelines||{};window.__timelines.main=tl;window.__hvPlayAll=()=>tl.play(0);</script>
</body></html>`;
    }
    if (template === 'frame-ads-chibi') {
      return `<!DOCTYPE html><html lang="vi" data-persona="fashion"><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{width:1080px;height:1920px;background:#111827;color:#fff;font-family:sans-serif;position:relative;overflow:hidden}
.product-card{position:absolute;left:64px;top:240px;width:500px;padding:36px;background:#1f2937;border-radius:24px}
.presenter-stage{position:absolute;right:40px;bottom:200px;width:420px;height:680px}
.presenter-stage img{position:absolute;right:0;bottom:0;height:620px;width:auto;opacity:0}
</style></head><body>
<div class="product-card"><h1>Áo khoác thoáng khí</h1><p>Chất liệu nhẹ, dễ phối đồ hằng ngày.</p></div>
<div class="presenter-stage"><img id="presenter-fashion" src="assets/presenter-fashion.png" alt=""><img id="presenter-beauty" src="assets/presenter-beauty.png" alt=""><img id="presenter-tech" src="assets/presenter-tech.png" alt=""></div>
<script>const tl=gsap.timeline({paused:true});tl.to('#presenter-fashion',{opacity:1,duration:0.2});window.__timelines=window.__timelines||{};window.__timelines.main=tl;window.__hvPlayAll=()=>tl.play(0);</script>
</body></html>`;
    }
    if (template === 'frame-electric-studio') {
      return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{width:1080px;height:1920px;background:#ffffff;color:#0a0a0a;font-family:sans-serif;position:relative;overflow:hidden}
.top-panel{position:absolute;left:0;top:0;width:1080px;height:960px;background:#ffffff;padding:200px 96px}
.bottom-panel{position:absolute;left:0;top:960px;width:1080px;height:960px;background:#4361ee;padding:120px 96px;color:#ffffff}
h1{font-size:64px;font-weight:800;color:#0a0a0a}
p{font-size:36px;font-weight:700;color:#ffffff}
</style></head><body>
<div class="top-panel"><h1>Thông tin rõ ràng</h1></div>
<div class="bottom-panel"><p>Tương phản cao và cách ranh giới an toàn.</p></div>
<script>const tl=gsap.timeline({paused:true});tl.to('h1',{opacity:1,duration:0.2});window.__timelines=window.__timelines||{};window.__timelines.main=tl;window.__hvPlayAll=()=>tl.play(0);</script>
</body></html>`;
    }
    return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{width:1080px;height:1920px;background:#EFEAE0;color:#2E2E28;font-family:sans-serif;padding:200px 96px}
h1{font-size:60px;font-weight:700}
</style></head><body><h1>${template}</h1><p>Nội dung hiển thị trực quan cho từng cảnh.</p>
<script>const tl=gsap.timeline({paused:true});tl.fromTo('h1',{opacity:0},{opacity:1,duration:0.3});window.__timelines=window.__timelines||{};window.__timelines.main=tl;window.__hvPlayAll=()=>tl.play(0);</script>
</body></html>`;
  };
  let activeTemplate = null;
  let plan;
  let prompt;
  let gatewayCalls = 0;
  const app = await libraryApp(work, (promptText) => {
    if (activeTemplate && activeTemplate !== 'frame-logo-outro') {
      if (promptText.includes('input-to-frames')) return buildFrameAiConfig(activeTemplate);
      if (promptText.includes('narrative quality gate') || promptText.includes('final UI quality gate')) {
        return { status: 'pass', fixes: [], summary: 'ok' };
      }
      return buildFrameAiHtml(activeTemplate);
    }
    return plan;
  }, (text) => {
    gatewayCalls += 1;
    prompt = text;
  });
  const installed = await app.listTemplates();
  assert.deepEqual(installed.filter(({ path }) => path.startsWith(library)).map(({ id }) => id), catalog);
  const details = (await app.listTemplates({ details: true })).filter(({ framePreview }) => framePreview);
  assert.deepEqual(details.map(({ id }) => id), catalog);
  assert.ok(details.every(({ title }) => title));
  assert.deepEqual(new Set(details.map(({ frameLibraryGroup }) => frameLibraryGroup)), new Set(['standard', 'compare', 'ads']));
  for (const template of details) {
    const html = frameGalleryPage(await resolveTemplate(join(library, template.id)));
    assert.match(html, /contentkit\.gallery\.play/u);
    assert.match(html, /Content-Security-Policy/u);
  }
  const request = libraryRequest;

  await assert.rejects(app.generate(request('frame-swiss-grid', true)), { code: 'chibi_unsupported_for_pack' });
  await assert.rejects(app.generate(request('frame-warm-grain', true)), { code: 'chibi_unsupported_for_pack' });
  assert.equal(gatewayCalls, 0);

  for (const template of catalog) {
    const compare = template.startsWith('frame-compare-a-b');
    const isStaticPack = template === 'frame-logo-outro';
    for (const chibi of (compare || template === 'frame-ads-chibi') ? [undefined, false] : [undefined]) {
      await t.test(`${template}${chibi === false ? ' without Chibi' : ''}`, async () => {
        activeTemplate = template;
        plan = await json(join(library, template, 'plan.json'));
        if (chibi === false) delete plan.scenes[0].chibi;
        const generated = await app.generate(request(template, chibi));
        assert.equal(generated.state, 'completed');
        assert.equal(generated.presentation.chibi, chibi ?? (compare || template === 'frame-ads-chibi'));
        if (isStaticPack) {
          assert.match(prompt, /"data":\{"type":"object","additionalProperties":false/);
        } else {
          assert.match(prompt, /final UI quality gate/u);
        }
        if (template === 'frame-swiss-grid') {
          await assert.rejects(app.render(generated.id, { chibiProfile: 'chibi-bac-ha' }), { code: 'chibi_unsupported_for_pack' });
        }
        const customChibi = template === 'frame-compare-a-b' && chibi === undefined;
        const run = await app.render(generated.id, customChibi ? { chibiProfile: 'chibi-bac-ha' } : undefined);
        assert.equal(run.video.state, 'completed');
        if (customChibi) assert.equal(run.video.settings.chibiProfile.name, 'Chibi Bạc Hà');
        const render = run.video.checkpoints.render;
        assert.ok(render.hashes['video.mp4']);
        const timing = await json(join(run.video.checkpoints.voice.dir, 'timing.json'));
        const captions = await json(join(run.video.checkpoints.captions.dir, 'captions.json'));
        const media = await json(join(render.dir, 'media.json'));
        assert.equal(media.frames, timing.totalFrames);
        assert.equal(media.hasAudio, true);
        assert.equal(media.width, 1080);
        assert.equal(media.height, 1920);
        if (['frame-kinetic-type', 'frame-compare-a-b', 'frame-data-chart-nyt', 'frame-product-promo-30s'].includes(template)) {
          t.diagnostic(`${media.durationSeconds}s ${media.width}x${media.height} ${media.videoCodec}/${media.audioCodec}`);
        }
        assert.equal(captions.cues[0].startSample, timing.scenes[0].startSample);
        assert.equal(captions.cues[0].endSample, timing.scenes[0].endSample);
        if (template === 'frame-product-promo-30s') {
          assert.equal(media.audioMix.bgm.assetId, 'warm-pad');
          assert.deepEqual(media.audioMix.sfx ?? [], []);
        }
        if (template === 'frame-compare-a-b' && chibi === false) {
          // Force the video checkpoint to be rebuilt from the frozen snapshot.
          await rm(render.dir, { recursive: true });
          await mkdir(render.dir);
          const restored = await app.render(run.id);
          assert.equal(restored.presentation.chibi, false);
          assert.equal(restored.video.state, 'completed');
          assert.equal((await app.resume(run.id)).video.state, 'completed');
        }
      });
    }
  }
  assert.ok(gatewayCalls > 100);
});

test('libraryClock bounds the timeline stretch to 0.5-2x', () => {
  assert.equal(libraryClock(1.4, 15).rate, 2);
  assert.equal(libraryClock(1.4, 15).holdFrom, undefined, 'a short scene plays the start of the pack at 2x');
  assert.deepEqual(libraryClock(150, 15), { rate: 0.5, holdFrom: 30 });
  assert.deepEqual(libraryClock(15, 15), { rate: 1 });
  assert.deepEqual(libraryClock(10, 15), { rate: 1.5 });
  assert.deepEqual(libraryClock(30, 15), { rate: 0.5 });
  // Pack time at a scene time: never faster than 2x, held on the last frame after holdFrom.
  assert.equal(libraryTimeAt(1.4, libraryClock(1.4, 15), 15), 2.8);
  assert.equal(libraryTimeAt(20, libraryClock(150, 15), 15), 10);
  assert.ok(libraryTimeAt(120, libraryClock(150, 15), 15) < 15);
  assert.ok(libraryTimeAt(120, libraryClock(150, 15), 15) > 14.99);
});

test('pack sound effects follow the bounded clock and drop past the end of the scene', () => {
  const pack = { seconds: 30, soundEffects: [
    { assetId: 'sfx-whoosh-1', at: 3.8, volume: 0.2 }, { assetId: 'sfx-whoosh-2', at: 6, volume: 0.2 },
    { assetId: 'sfx-twinkle', at: 8.3, volume: 0.2 },
  ] };
  const timing = (seconds) => ({ fps: 30, sampleRate: 48000, totalFrames: seconds * 30,
    scenes: [{ startSample: 0, endSample: seconds * 48000 }] });
  const offsets = (seconds) => frameLibrarySound(pack, [{ id: 'one' }], timing(seconds), {}).sfx.cues.map(({ offsetMs }) => offsetMs);
  assert.deepEqual(offsets(15), [1900, 3000, 4150], 'a 15 s scene plays the 30 s pack at 2x');
  assert.deepEqual(offsets(61), [7600, 12000, 16600], 'a 61 s scene plays it at 0.5x');
  assert.deepEqual(offsets(3.5), [1900, 3000], 'a 3.5 s scene reaches 7 s of the pack');
});

test('every pack page declares UTF-8 before the inlined runtime, so __kitInput text is not sniffed as Latin-1', async () => {
  for (const id of catalog) {
    const html = frameSamplePage(await resolveTemplate(join(library, id)));
    const charset = html.search(/<meta charset="utf-8">/i);
    assert.ok(charset >= 0 && charset < html.indexOf('<script'), `${id}: <meta charset> must come before the first script`);
    assert.ok(charset < 1024, `${id}: <meta charset> must sit in the first 1024 bytes`);
  }
});

test('a Chibi profile replaces only the presenter of the selected ads persona', async () => {
  const template = await resolveTemplate(join(library, 'frame-ads-chibi'));
  const profile = Buffer.from('profile-neutral-pose');
  const chibiImages = { neutral: { extension: 'png', bytes: profile } };
  const { load } = await import('cheerio');
  const $ = load(frameSamplePage(template, { chibiImages }));
  const art = async (persona) => `data:image/png;base64,${(await readFile(join(library, 'frame-ads-chibi', 'library', 'assets', `presenter-${persona}.png`))).toString('base64')}`;
  assert.equal(template.frameLibrary.sample.data.persona, 'fashion');
  assert.equal($('#presenter-fashion').attr('src'), `data:image/png;base64,${profile.toString('base64')}`);
  assert.ok($('#presenter-beauty').attr('src') === await art('beauty'), 'beauty keeps its own art');
  assert.ok($('#presenter-tech').attr('src') === await art('tech'), 'tech keeps its own art');
});

// Task 5.2: the persona fix reaches the video only when a run picks a Chibi profile, because
// preflight resolves the profile images only then. Render the pack both ways and compare.
test('frame-ads-chibi rendered with a Chibi profile changes only the selected persona in the presenter stage', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'contentkit-ads-profile-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const adsPlan = {
    title: 'Quảng cáo sản phẩm',
    musicMood: 'product',
    hookVariants: [
      { id: 'question', text: 'Bạn cần mẫu áo thoáng mát?' },
      { id: 'result', text: 'Thoáng khí suốt ngày dài' },
      { id: 'contrarian', text: 'Đừng chọn chất vải bí nóng' },
    ],
    selectedHook: 'question',
    sourceCoverage: [{ topic: 'Áo khoác', frameIds: ['scene-1'] }],
    frames: [{
      id: 'scene-1', role: 'takeaway', layout: 'hero', motion: 'calm', transition: 'cut',
      captionStyle: 'clean', safeZoneProfile: 'universal-short',
      narration: 'Thiết kế gọn nhẹ, thoáng khí và dễ phối đồ hằng ngày.',
      brief: 'Hiển thị áo khoác thoáng khí cùng presenter fashion.',
    }],
    tiktokMetadata: { title: 'Áo khoác', hashtags: ['devnguoilao', 'anhnq41'], description: 'Giới thiệu áo khoác.' },
  };
  const adsHtml = `<!DOCTYPE html><html lang="vi" data-persona="fashion"><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{width:1080px;height:1920px;background:#111827;color:#fff;font-family:sans-serif;position:relative;overflow:hidden}
.product-card{position:absolute;left:48px;top:220px;width:420px;padding:36px;background:#1f2937;border-radius:24px}
.presenter-stage{position:absolute;left:590px;top:845px;width:440px;height:900px}
.presenter-stage img{position:absolute;right:0;bottom:0;height:820px;width:auto;opacity:0}
</style></head><body>
<div class="product-card"><h1>Áo khoác thoáng khí</h1><p>Chất liệu nhẹ và thoáng mát.</p></div>
<div class="presenter-stage"><img id="presenter-fashion" src="assets/presenter-fashion.png" alt=""><img id="presenter-beauty" src="assets/presenter-beauty.png" alt=""><img id="presenter-tech" src="assets/presenter-tech.png" alt=""></div>
<script>const tl=gsap.timeline({paused:true});tl.to('#presenter-fashion',{opacity:1,duration:0.1});window.__timelines=window.__timelines||{};window.__timelines.main=tl;window.__hvPlayAll=()=>tl.play(0);</script>
</body></html>`;
  const app = await libraryApp(work, (promptText) => {
    if (promptText.includes('input-to-frames')) return adsPlan;
    if (promptText.includes('final UI quality gate')) return { status: 'pass', fixes: [], summary: 'ok' };
    return adsHtml;
  });
  const generated = await app.generate(libraryRequest('frame-ads-chibi'));
  assert.equal(generated.presentation.chibi, true);
  const videoAt = async (options) => {
    const run = await app.render(generated.id, options);
    assert.equal(run.video.state, 'completed');
    const media = await json(join(run.video.checkpoints.render.dir, 'media.json'));
    return { run, frame: await videoFrame(join(run.video.checkpoints.render.dir, 'video.mp4'), Math.floor(media.frames / 2)) };
  };
  const own = await videoAt(undefined);
  assert.equal(own.run.video.settings.chibiProfile, undefined, 'no profile: the persona keeps its own art');
  const profiled = await videoAt({ chibiProfile: 'chibi-bac-ha' });
  assert.equal(profiled.run.video.settings.chibiProfile.name, 'Chibi Bạc Hà');
  // Pixels that differ between the two renders: the profile art replaces the fashion persona,
  // inside the stage on the right (x >= 590, y 845-1745) and its drop shadow; nothing else moves.
  let changed = 0;
  let outside = 0;
  for (let index = 0; index < own.frame.length; index += 3) {
    const delta = Math.abs(own.frame[index] - profiled.frame[index]) + Math.abs(own.frame[index + 1] - profiled.frame[index + 1])
      + Math.abs(own.frame[index + 2] - profiled.frame[index + 2]);
    if (delta < 60) continue;
    changed += 1;
    const x = (index / 3) % 1080;
    const y = Math.floor(index / 3 / 1080);
    if (x < 490 || y < 745 || y > 1860) outside += 1;
  }
  t.diagnostic(`${changed} px changed, ${outside} outside the stage`);
  assert.ok(changed > 20000, `the profile art is drawn in the stage (${changed} px changed)`);
  assert.ok(outside / changed < 0.01, `only the presenter stage changes (${outside} of ${changed} px outside)`);
});

// Task 5.2: Chibi on a library pack is audited at render time. Text the pack places under the
// presenter art stops the render with layout_violation instead of drawing Chibi over it.
test('a library page with Chibi whose text meets the presenter art stops the render with layout_violation', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'contentkit-library-violation-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const pack = join(work, 'templates', 'frame-compare-stray');
  await cp(join(library, 'frame-compare-a-b'), pack, { recursive: true });
  // Strip frameAi so this regression specifically exercises the legacy frameLibrary-only render audit path.
  await writeFile(join(pack, 'template.yaml'),
    (await readFile(join(pack, 'template.yaml'), 'utf8'))
      .replace(/^id: .*$/mu, 'id: frame-compare-stray')
      .replace(/\nframeAi:\n(?:  .*\n)*/u, '\n'));
  const page = join(pack, 'library', 'index.html');
  await writeFile(page, (await readFile(page, 'utf8')).replace('<div class="safe-bottom"',
    '<p id="stray-note" style="position:absolute;left:400px;top:1480px;margin:0;font-size:32px;color:#fff;z-index:9">Chữ lạc vào vùng presenter</p>\n      <div class="safe-bottom"'));
  const plan = await json(join(pack, 'plan.json'));
  const app = await libraryApp(work, () => plan);
  const generated = await app.generate(libraryRequest('frame-compare-stray'));
  assert.equal(generated.presentation.chibi, true);
  await assert.rejects(app.render(generated.id), (error) => {
    assert.match(error.message, /layout_violation: Frame library content meets the presenter: [^\n]*stray-note \(overlaps-presenter-zone\)/u);
    return true;
  });
});

// Task 5.1 (anhnq-sv): nine packs stop every animation at its end state under
// @media (prefers-reduced-motion: reduce). Chromium takes that setting from the host, so a render
// host with "Reduce motion" on (the macOS that shot the goldens) drew a still page while Ubuntu
// drew the animation. Pack pages now play their animation whatever the host asks for.
test('pack pages animate even when the host asks for reduced motion', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'contentkit-reduced-motion-'));
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close({ silent: true });
    await rm(work, { recursive: true, force: true });
  });
  const html = frameSamplePage(await resolveTemplate(join(library, 'frame-pentagram-stat')));
  assert.doesNotMatch(html, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/u);
  await writeFile(join(work, 'page.html'), html);
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  try {
    await page._client().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
    await page.goto({ url: pathToFileURL(join(work, 'page.html')).href, timeout: 30000 });
    await page.evaluate(kitClockSeek, 1);
    const state = await page.evaluate(() => ({
      reduce: matchMedia('(prefers-reduced-motion: reduce)').matches,
      // The subtitle fades in from 1.15 s: at 1 s it is still transparent.
      subtitle: Number(getComputedStyle(document.querySelector('.subtitle')).opacity),
    }));
    assert.equal(state.reduce, true, 'the host asks for reduced motion');
    assert.equal(state.subtitle, 0, 'the animation is seeked, not stopped at its end state');
  } finally {
    await page.close();
  }
});

test('swiss-grid and vignelli bring their own Helvetica stand-in instead of the host fonts', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'contentkit-helvetica-'));
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close({ silent: true });
    await rm(work, { recursive: true, force: true });
  });
  for (const id of ['frame-swiss-grid', 'frame-vignelli']) {
    await writeFile(join(work, `${id}.html`), frameSamplePage(await resolveTemplate(join(library, id))));
    const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    try {
      await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
      await page.goto({ url: pathToFileURL(join(work, `${id}.html`)).href, timeout: 30000 });
      await page.evaluate(kitClockSeek, 1);
      const faces = await page.evaluate(async () => {
        await document.fonts.load('700 40px Helvetica', 'HYPERFRAMES Đồ họa');
        await document.fonts.load('400 40px "Helvetica Neue"', 'HYPERFRAMES Đồ họa');
        await document.fonts.load('400 40px Arial', 'HYPERFRAMES Đồ họa');
        return [...document.fonts].filter(({ status }) => status === 'loaded').map(({ family, weight }) => `${family.replace(/"/g, '')} ${weight}`);
      });
      for (const family of ['Helvetica', 'Helvetica Neue', 'Arial']) {
        assert.ok(faces.some((face) => face.startsWith(`${family} `)), `${id}: ${family} is a bundled face (${faces.join(', ')})`);
      }
    } finally {
      await page.close();
    }
  }
});

test('NOTICE gives the source of every pack and the changes the kit made', async () => {
  const notice = await readFile(join(library, 'NOTICE.md'), 'utf8');
  const missing = catalog.filter((id) => !notice.includes(`\`${id}\``));
  assert.deepEqual(missing, [], 'every pack is named in NOTICE.md');
  for (const change of ['1080×1920', 'Vietnamese', 'pack.json', 'seconds', 'Arimo', 'A-roll', 'captions']) {
    assert.ok(notice.includes(change), `NOTICE.md records: ${change}`);
  }
  assert.doesNotMatch(notice, /Redistributed unmodified|HTML \+ composition files unchanged/);
  // The MIT sources of the nexu-io packs ship their license text with the kit.
  for (const [file, holder] of [['LICENSE-MIT-frontend-slides', 'Zara Zhang'], ['LICENSE-MIT-huashu-design', 'alchaincyf']]) {
    assert.ok(notice.includes(`\`${file}\``), `NOTICE.md names ${file}`);
    const text = await readFile(join(library, file), 'utf8');
    assert.match(text, new RegExp(`^MIT License\\n\\nCopyright \\(c\\) \\d{4} ${holder}`, 'u'));
    assert.match(text, /The above copyright notice and this permission notice shall be included/u);
  }
});

const chibiPacks = catalog.filter((id) => id.startsWith('frame-compare-a-b') || id === 'frame-ads-chibi');

test('every pack declares a presenter zone or none; only packs with a zone offer Chibi', async () => {
  for (const id of catalog) {
    const { presenterZone, presentation } = JSON.parse(await readFile(join(library, id, 'library', 'pack.json'), 'utf8'));
    if (chibiPacks.includes(id)) assert.deepEqual(presenterZone, { selector: '.presenter-stage' }, id);
    else assert.equal(presenterZone, 'none', id);
    assert.equal(presentation.modes.includes(true), chibiPacks.includes(id), id);
  }
});

test('compare-a-b and ads packs with Chibi pass the presenter audit; text in the zone does not', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'contentkit-presenter-audit-'));
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close({ silent: true });
    await rm(work, { recursive: true, force: true });
  });
  for (const id of chibiPacks) {
    const template = await resolveTemplate(join(library, id));
    assert.equal(template.presentation.chibi, true);
    await writeFile(join(work, `${id}.html`), frameSamplePage(template));
    const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    try {
      await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
      await page.goto({ url: pathToFileURL(join(work, `${id}.html`)).href, timeout: 30000 });
      for (const point of [0.25, 0.5, 0.9]) {
        await page.evaluate(kitClockSeek, template.frameLibrary.seconds * point);
        const { zone, violations } = await auditLibraryPresenter(page, template.frameLibrary.presenterZone);
        assert.ok(zone && zone.width > 0 && zone.height > 0, `${id}: the presenter art is measured`);
        assert.deepEqual(violations, [], `${id} at ${point}`);
      }
      if (id === 'frame-compare-a-b') {
        const { zone } = await auditLibraryPresenter(page, template.frameLibrary.presenterZone);
        await page.evaluate(({ x, y }) => {
          const note = document.createElement('p');
          note.id = 'stray-note';
          note.textContent = 'Chữ lạc vào vùng presenter';
          note.style.cssText = `position:absolute;left:${x}px;top:${y + 20}px;margin:0;font-size:32px;z-index:9`;
          document.body.append(note);
        }, zone);
        const { violations } = await auditLibraryPresenter(page, template.frameLibrary.presenterZone);
        assert.deepEqual(violations.map(({ id: element, reason }) => `${element}:${reason}`), ['stray-note:overlaps-presenter-zone']);
      }
    } finally {
      await page.close();
    }
  }
});

const aRollPacks = ['frame-kinetic-type', 'frame-play-mode', 'frame-swiss-grid', 'frame-vignelli', 'frame-warm-grain'];

test('A-roll packs keep their <video>: the pack poster, or a local clip the pack declares, seeked with the page clock', async (t) => {
  for (const id of aRollPacks) {
    const html = frameSamplePage(await resolveTemplate(join(library, id)));
    assert.ok(/<video\b[^>]*\bposter="data:image\/jpeg;base64,/.test(html), `${id}: A-roll shows the pack poster`);
    assert.ok(!/<video\b[^>]*\bsrc=/.test(html), `${id}: no clip declared, no src`);
  }
  const work = await mkdtemp(join(tmpdir(), 'contentkit-a-roll-'));
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close({ silent: true });
    await rm(work, { recursive: true, force: true });
  });
  const pack = join(work, 'frame-warm-grain');
  await cp(join(library, 'frame-warm-grain'), pack, { recursive: true });
  await promisify(execFile)('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=540x960:r=30:d=4',
    '-c:v', 'libvpx-vp9', '-b:v', '300k', '-pix_fmt', 'yuv420p', join(pack, 'library', 'assets', 'a-roll.webm')]);
  const manifest = JSON.parse(await readFile(join(pack, 'library', 'pack.json'), 'utf8'));
  manifest.aRoll.video = 'assets/a-roll.webm';
  await writeFile(join(pack, 'library', 'pack.json'), JSON.stringify(manifest));
  const html = frameSamplePage(await resolveTemplate(pack));
  assert.ok(/<video\b[^>]*\bsrc="data:video\/webm;base64,/.test(html), 'the declared clip is inlined');
  assert.ok(/media-src data:/.test(html), 'the CSP admits the inlined clip');
  await writeFile(join(work, 'page.html'), html);
  const state = await (async () => {
    const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    try {
      await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
      await page.goto({ url: pathToFileURL(join(work, 'page.html')).href, timeout: 30000 });
      await page.evaluate(kitClockSeek, 2.5);
      return await page.evaluate(() => {
        const video = document.querySelector('video');
        return { readyState: video.readyState, currentTime: video.currentTime, paused: video.paused };
      });
    } finally {
      await page.close();
    }
  })();
  assert.ok(state.readyState >= 2, 'the clip has a decoded frame');
  assert.ok(Math.abs(state.currentTime - 2.5) < 0.05, `the clip follows the page clock (${state.currentTime})`);
  assert.equal(state.paused, true);
});

test('28 packs match the golden frames of the legacy pack at their sample data (SSIM >= 0.90)', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'contentkit-frame-library-golden-'));
  const browser = await launchBrowser();
  t.after(async () => {
    await browser.close({ silent: true });
    await rm(work, { recursive: true, force: true });
  });
  const failing = [];
  const scores = [];
  for (const id of catalog) {
    const results = await compareLibraryPack(browser, await resolveTemplate(join(library, id)), join(goldens, id), join(work, id));
    scores.push(...results.map(({ ssim }) => ssim));
    for (const { frame, ssim, diff, knownDifference } of results) {
      t.diagnostic(`${id} frame ${frame}: ssim ${ssim.toFixed(4)}${knownDifference ? ' (known difference)' : ''}`);
      if (diff && !knownDifference) failing.push(`${id} frame ${frame}: ssim ${ssim.toFixed(4)} (diff ${diff})`);
    }
  }
  t.diagnostic(`ssim min ${Math.min(...scores).toFixed(4)} avg ${(scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(4)}`);
  assert.deepEqual(failing, [], `packs below SSIM 0.90:\n${failing.join('\n')}`);
});
