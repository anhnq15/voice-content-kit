import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { createApp, loadConfig } from '../src/app/index.mjs';
import { attachGeneratedTour, generatedTourPage, mapGeneratedTourPlan } from '../src/services/media/generated-tour.mjs';
import { validateContentModeOptions } from '../src/services/content-modes.mjs';

const exec = promisify(execFile);
const REPO_TEMPLATES = fileURLToPath(new URL('../templates', import.meta.url));
const CLI = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));

function makeTourHtml(tileCount) {
  const tiles = [];
  for (let i = 1; i <= tileCount; i++) {
    tiles.push(
      `<section id="tile-${i}" data-scene="chapter-${Math.ceil(i / 4)}" class="aspect-[9/16] w-[1080px] rounded-none flex flex-col justify-center px-16 pt-16 pb-96 gap-6">`
      + `<h2 id="t${i}-h" class="ds-title text-7xl">Chương ${i}</h2><p class="text-5xl">Nội dung kỹ thuật cho tile ${i}.</p></section>`,
    );
  }
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>Tour</title></head><body><main id="all-scenes">${tiles.join('')}</main></body></html>`;
}

function makeFakeVoiceScript() {
  return `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) {
  console.log('vieneu-v24-fixture');
  process.exit(0);
}
const jobs = readFileSync(value('--test_list'), 'utf8').trim().split('\\n').map(JSON.parse);
for (const { id, text } of jobs) {
  // Parse explicit duration marker like "[SEC=102.5]" so tests control exact measured seconds deterministically.
  const match = /\\[SEC=([0-9.]+)\\]/.exec(text);
  const sec = match ? Number(match[1]) : 1.0;
  execFileSync('ffmpeg', [
    '-nostdin', '-v', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000',
    '-t', String(sec),
    join(value('--res_dir'), id + '.wav'),
  ]);
}
`;
}

function makeTourCameraPlan(tileCount, secPerScene) {
  const scenes = [];
  for (let i = 1; i <= tileCount; i++) {
    scenes.push({
      id: `s${i}`,
      narration: `[SEC=${secPerScene}] Lời đọc chi tiết cho tile số ${i} với đầy đủ thông tin kỹ thuật.`,
      focus: { selector: `#tile-${i}` },
    });
  }
  return JSON.stringify({
    schemaVersion: 1,
    language: 'vi',
    narration: { language: 'vi' },
    metadata: { title: 'Video Demo', description: 'Mô tả demo', hashtags: ['#demo'] },
    camera: { padding: 0, transitionMs: 400, kenBurns: false, theme: 'repo' },
    scenes,
  });
}

async function setupVoiceProject(t) {
  const dir = await mkdtemp(join(tmpdir(), 'contentkit-v24-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'inputs'), { recursive: true });
  await mkdir(join(dir, 'assets'), { recursive: true });
  await writeFile(join(dir, 'inputs', 'article.txt'), 'Bài phân tích kiến trúc hệ thống phân tán và cơ chế đồng bộ dữ liệu thực tế.\n');
  const pythonBin = join(dir, 'voice.cjs');
  await writeFile(pythonBin, makeFakeVoiceScript(), { mode: 0o700 });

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
      profiles: {
        agy: {
          transport: 'ai-cli-wrapper',
          baseUrl: 'http://127.0.0.1:8893',
          tokenEnv: 'V24_TOKEN',
          workspaceId: 'ws',
          provider: 'antigravity',
          stream: false,
        },
        codex: {
          transport: 'ai-cli-wrapper',
          baseUrl: 'http://127.0.0.1:8893',
          tokenEnv: 'V24_TOKEN',
          workspaceId: 'ws',
          provider: 'codex',
          stream: false,
        },
      },
    },
    tts: {
      defaultProfileByLanguage: { vi: 'narration' },
      profiles: {
        narration: {
          engine: 'vieneu',
          language: 'vi',
          pythonBin,
          model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
          voice: { kind: 'model-default' },
        },
      },
    },
    tools: {
      ffmpegBin: 'ffmpeg',
      ffprobeBin: 'ffprobe',
    },
  }));

  const lockDir = join(dir, 'locks');
  await mkdir(lockDir, { recursive: true });
  const config = await loadConfig(configPath, {
    cwd: dir,
    env: {
      ...process.env,
      V24_TOKEN: 'v24-secret-token',
      CONTENT_STUDIO_LOCK_FILE: join(lockDir, 'heavy-work.lock'),
      CONTENT_STUDIO_LOCK_STATE_DIR: lockDir,
    },
  });
  return { dir, configPath, config };
}

test('V24-C: long mode paginates 28-tile Tour HTML into 2 pages of <=14 tiles, each under 32,768 px viewport cap', async () => {
  const html28 = makeTourHtml(28);
  await assert.rejects(
    () => generatedTourPage(html28, { theme: 'repo', contentMode: 'short' }),
    /Tour page requires 2 to 14 tiles/,
  );

  const longPage = await generatedTourPage(html28, { theme: 'repo', contentMode: 'long' });
  assert.equal(longPage.pages.size, 2);
  assert.deepEqual([...longPage.pages.keys()], ['generated-page', 'generated-page-2']);
  assert.equal(longPage.tiles.length, 28);
  for (const vp of longPage.pageViewports.values()) {
    assert.equal(vp.width, 1080);
    assert.ok(vp.height <= 26880 && vp.height <= 32768, `viewport height ${vp.height} exceeds cap`);
  }

  const template = await attachGeneratedTour({
    manifest: { id: 'html-tour-generated', version: '1.0.0', tourTheme: 'repo' },
  }, html28, { theme: 'repo', contentMode: 'long' });
  assert.deepEqual([...template.assetIds], ['generated-page', 'generated-page-2']);

  const mapped = mapGeneratedTourPlan({
    schemaVersion: 1,
    language: 'vi',
    narration: { language: 'vi' },
    metadata: { title: 'Long Tour', description: 'Long Tour', hashtags: ['#long'] },
    camera: { padding: 0, transitionMs: 400, kenBurns: false },
    scenes: [
      { id: 's1', narration: 'Intro', focus: { selector: '#tile-1' } },
      { id: 's15', narration: 'Page 2 first tile', focus: { selector: '#tile-15' } },
      { id: 's28', narration: 'Page 2 last tile', focus: { selector: '#tile-28' } },
    ],
  }, template);

  assert.equal(mapped.scenes[0].page, 'generated-page');
  assert.equal(mapped.scenes[0].focus.y, 0);
  assert.equal(mapped.scenes[1].page, 'generated-page-2');
  assert.equal(mapped.scenes[1].focus.y, 0);
  assert.equal(mapped.scenes[2].page, 'generated-page-2');
  assert.equal(mapped.scenes[2].focus.y, 13 * 1920);
});

test('V24-A & V24-B: explicit short mode measures TTS (120-180s) and repairs on same provider when too long (205s) or too short (95s)', async (t) => {
  for (const [label, firstTotalSec, fixedTotalSec, expectedHint] of [
    ['too-long', 205, 150, /quá dài/],
    ['too-short', 95, 145, /quá ngắn/],
  ]) {
    const { config } = await setupVoiceProject(t);
    let camRound = 0;
    const prompts = [];
    const providers = [];

    const app = createApp(config, {
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        providers.push(body.provider);
        prompts.push(body.prompt);
        if (body.provider === 'codex') {
          throw new Error('codex must not be called for duration repair');
        }
        if (body.prompt.includes('Page phase.')) {
          return Response.json({ run_id: `gw-page-${label}`, provider: 'antigravity', text: makeTourHtml(2) }, { status: 200 });
        }
        camRound++;
        const perScene = (camRound === 1 ? firstTotalSec : fixedTotalSec) / 2;
        return Response.json({
          run_id: `gw-cam-${label}-${camRound}`,
          provider: 'antigravity',
          text: makeTourCameraPlan(2, perScene),
        }, { status: 200 });
      },
    });

    // Run prepare-voice / run pipeline up to committed plan via app.run with stubbed voiceOnly or generate+video preflight:
    // Use app.generate? Wait: TTS measurement runs when run.video is attached (app.run); verify plan commits after repair
    // and abort before Remotion browser render or inspect run state via voiceOnly!
    const run = await app.run({
      source: { kind: 'file', value: 'inputs/article.txt' },
      template: 'html-tour-generated',
      language: 'vi',
    }, {
      videoSettings: { contentMode: 'short' },
      voiceOnly: true,
    });

    assert.equal(run.state, 'voice_prepared');
    assert.equal(camRound, 2, `${label}: expected initial + 1 repair round`);
    assert.ok(providers.every((p) => p === 'antigravity'), `${label}: all calls stay on antigravity`);
    assert.match(prompts[prompts.length - 1], expectedHint);
    const stored = await app.status(run.id ?? run.runId);
    assert.equal(stored.generation.contentMode, 'short');
  }
});

test('V24-D: long mode allows 420s narration and >14 tiles without short duration rejection', async (t) => {
  const { config } = await setupVoiceProject(t);
  let sawLongDirective = false;

  const app = createApp(config, {
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.prompt.includes('Page phase.')) {
        if (body.prompt.includes('CONTENT MODE: LONG VIDEO')) sawLongDirective = true;
        return Response.json({ run_id: 'gw-long-page', provider: 'antigravity', text: makeTourHtml(20) }, { status: 200 });
      }
      return Response.json({
        run_id: 'gw-long-cam',
        provider: 'antigravity',
        text: makeTourCameraPlan(20, 21), // 20 * 21 = 420 seconds (7 minutes)
      }, { status: 200 });
    },
  });

  const run = await app.run({
    source: { kind: 'file', value: 'inputs/article.txt' },
    template: 'html-tour-generated',
    language: 'vi',
  }, {
    videoSettings: { contentMode: 'long', targetMinutes: 7 },
    voiceOnly: true,
  });

  assert.equal(run.state, 'voice_prepared');
  assert.equal(sawLongDirective, true);
  const stored = await app.status(run.id ?? run.runId);
  assert.equal(stored.generation.contentMode, 'long');
  assert.equal(stored.generation.targetMinutes, 7);
});

test('V24-F: invalid contentMode/targetMinutes/maxEpisodes combinations fail with invalid_video_settings', async (t) => {
  assert.throws(
    () => validateContentModeOptions({ contentMode: 'short', targetMinutes: 10 }),
    (err) => err.code === 'invalid_video_settings' && err.exitCode === 2,
  );
  assert.throws(
    () => validateContentModeOptions({ contentMode: 'long', targetMinutes: 30 }),
    (err) => err.code === 'invalid_video_settings' && err.exitCode === 2,
  );
  assert.throws(
    () => validateContentModeOptions({ contentMode: 'short', maxEpisodes: 4 }),
    (err) => err.code === 'invalid_video_settings' && err.exitCode === 2,
  );

  // Also verify via CLI --video-settings JSON
  const { configPath } = await setupVoiceProject(t);
  let stderr = '';
  let stdout = '';
  let exitCode = 0;
  try {
    const res = await exec(process.execPath, [
      CLI, 'run',
      '--config', configPath,
      '--template', 'html-tour-generated',
      '--file', 'inputs/article.txt',
      '--video-settings', JSON.stringify({ contentMode: 'short', targetMinutes: 10 }),
      '--json',
    ]);
    stdout = res.stdout;
  } catch (err) {
    exitCode = err.code;
    stdout = err.stdout;
    stderr = err.stderr;
  }
  assert.equal(exitCode, 2, stderr);
  const env = JSON.parse(stdout);
  assert.equal(env.ok, false);
  assert.equal(env.error.code, 'invalid_video_settings');
});

test('V24-video-options: ai-profiles / videoSettingsSchema advertises contentMode, targetMinutes, maxEpisodes', async () => {
  const schema = JSON.parse(
    await readFile(fileURLToPath(new URL('../src/contracts/video-settings.v1.schema.json', import.meta.url)), 'utf8'),
  );
  assert.deepEqual(schema.properties.contentMode.enum, ['short', 'long', 'short_series']);
  assert.equal(schema.properties.targetMinutes.minimum, 5);
  assert.equal(schema.properties.targetMinutes.maximum, 15);
  assert.equal(schema.properties.maxEpisodes.minimum, 2);
  assert.equal(schema.properties.maxEpisodes.maximum, 10);
});
