import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { stringify } from 'yaml';
import { frameGalleryPage, frameSamplePage } from '../src/services/media/frame-library.mjs';
import { createApp, ENV_LOCK_FILE, ENV_LOCK_STATE_DIR, loadConfig, resolveTemplate } from '../src/app/index.mjs';
import { compareLibraryPack } from './support/frame-library-golden.mjs';
import { launchBrowser } from './support/page-capture.mjs';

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

test('Frame library catalog, gateway, offline layouts, narration, captions and snapshot recovery', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'contentkit-frame-library-'));
  t.after(() => rm(work, { recursive: true, force: true }));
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
  let plan;
  let prompt;
  let gatewayCalls = 0;
  const app = createApp(config, { fetch: async (_url, req) => {
    gatewayCalls += 1;
    prompt = JSON.parse(req.body).messages.at(-1).content;
    return Response.json({ choices: [{ message: { content: JSON.stringify(plan) } }] });
  } });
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
  const request = (template, chibi) => ({
    template,
    language: 'vi',
    ...(chibi === undefined ? {} : { presentation: { chibi } }),
    source: { kind: 'text', value: `Dữ liệu mẫu cho ${template}.` },
  });

  await assert.rejects(app.generate(request('frame-warm-grain', true)), /presentation.chibi=true/);
  assert.equal(gatewayCalls, 0);

  for (const template of catalog) {
    const compare = template.startsWith('frame-compare-a-b');
    for (const chibi of (compare || template === 'frame-ads-chibi') ? [undefined, false] : [undefined]) {
      await t.test(`${template}${chibi === false ? ' without Chibi' : ''}`, async () => {
        plan = await json(join(library, template, 'plan.json'));
        if (chibi === false) delete plan.scenes[0].chibi;
        const generated = await app.generate(request(template, chibi));
        assert.equal(generated.state, 'completed');
        assert.equal(generated.presentation.chibi, chibi ?? (compare || template === 'frame-ads-chibi'));
        assert.match(prompt, /"data":\{"type":"object","additionalProperties":false/);
        if (chibi === false) assert.doesNotMatch(prompt, /chibiPose|Chibi segments|point-left|point-right|presenterTimeline/);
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
          assert.equal(media.audioMix.sfx.length, 3);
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
  assert.equal(gatewayCalls, 34);
});

test('every pack page declares UTF-8 before the inlined runtime, so __kitInput text is not sniffed as Latin-1', async () => {
  for (const id of catalog) {
    const html = frameSamplePage(await resolveTemplate(join(library, id)));
    const charset = html.search(/<meta charset="utf-8">/i);
    assert.ok(charset >= 0 && charset < html.indexOf('<script'), `${id}: <meta charset> must come before the first script`);
    assert.ok(charset < 1024, `${id}: <meta charset> must sit in the first 1024 bytes`);
  }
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
