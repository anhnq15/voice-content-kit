import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { createApp, loadConfig } from '../src/app/index.mjs';
import { attachGeneratedTour, generatedTourPage, mapGeneratedTourPlan } from '../src/services/media/generated-tour.mjs';
import { formatRunStatusData } from '../src/services/cli-v1.mjs';
import { validateContentModeOptions } from '../src/services/content-modes.mjs';
import {
  cameraAnswer, facts, frameHtml, framePlanAnswer, schemaAnswer, slideAnswer, storyAnswer, tourPage,
} from './support/content-plans.mjs';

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
  const match = /\\[SEC=([0-9.]+)\\]/.exec(text.replace(/[a-j](?=[a-j.]*\\])/g, (letter) => 'abcdefghij'.indexOf(letter)));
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

async function setupVoiceProject(t, { profile = {} } = {}) {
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
          ...profile,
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

test('V24-G: adFilter frame template (frame-ads-chibi) in explicit short mode enforces early TTS duration repair right after plan phase', async (t) => {
  const { config } = await setupVoiceProject(t);
  let planCalls = 0;
  let htmlCalls = 0;
  let htmlCallsBeforePlanPassed = 0;
  let sawBudgetOverride = false;
  let sawDurationFeedback = false;

  const makeAdFramePlan = (secPerScene) => JSON.stringify({
    title: 'Phân tích sự cố bảo mật',
    musicMood: 'news',
    hookVariants: [{ id: 'result', text: 'Sự cố bảo mật lớn' }],
    frames: [
      {
        id: 'intro', role: 'hook', layout: 'hero', motion: 'punch', transition: 'cut',
        brief: 'Mở đầu sự cố bảo mật',
        narration: `[SEC=${secPerScene}] Phân tích nguyên nhân sự cố xâm nhập hệ thống doanh nghiệp.`,
      },
      {
        id: 'impact', role: 'body', layout: 'metric', motion: 'rise', transition: 'fade',
        brief: 'Thiệt hại và tác động chính',
        narration: `[SEC=${secPerScene}] Thiệt hại tài chính và bài học quản trị quyền truy cập.`,
      },
      {
        id: 'takeaway', role: 'takeaway', layout: 'summary', motion: 'fade', transition: 'fade',
        brief: 'Khuyến nghị phòng thủ',
        narration: `[SEC=${secPerScene}] Kiểm soát chặt quyền truy cập và kịch bản ứng cứu sự cố.`,
      },
    ],
    sourceCoverage: [{ claim: 'Sự cố bảo mật', frameIds: ['intro', 'impact', 'takeaway'] }],
  });

  const makeSimpleHtml = (label) => `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;position:relative;width:1080px;height:1920px;overflow:hidden;background:#111;color:#fff;font-family:sans-serif}.title{position:absolute;left:120px;top:300px;width:840px;font-size:48px;line-height:1.3}.p{position:absolute;left:240px;top:760px;width:240px;height:240px;object-fit:contain}</style></head><body><div class="title">${label}</div><img class="p" id="presenter-fashion" src="assets/presenter-fashion.png" alt=""><img class="p" id="presenter-beauty" src="assets/presenter-beauty.png" alt=""><img class="p" id="presenter-tech" src="assets/presenter-tech.png" alt=""></body></html>`;

  const app = createApp(config, {
    fetch: async (url, init) => {
      if (String(url).endsWith('/v1/service/parallel')) {
        return Response.json({ max_parallel: 1 }, { status: 200 });
      }
      const body = JSON.parse(init.body);
      if (body.prompt.includes('final UI quality gate')) {
        return Response.json({ run_id: 'gw-ad-review', provider: 'antigravity', text: JSON.stringify({ status: 'pass', fixes: [], summary: 'ok' }) });
      }
      if (body.prompt.includes('## PLANNING STATS')) {
        planCalls++;
        if (body.prompt.includes('NARRATIVE BUDGET OVERRIDE')) sawBudgetOverride = true;
        if (body.prompt.includes('[SỬA THỜI LƯỢNG BẢN TRƯỚC]')) sawDurationFeedback = true;
        const sec = planCalls === 1 ? 15 : 65; // at tempo 1.3: 1st plan ~35s (too short), 2nd plan ~150s (within 120-180s)
        return Response.json({ run_id: `gw-ad-plan-${planCalls}`, provider: 'antigravity', text: makeAdFramePlan(sec) });
      }
      htmlCalls++;
      if (planCalls < 2) htmlCallsBeforePlanPassed++;
      return Response.json({ run_id: `gw-ad-html-${htmlCalls}`, provider: 'antigravity', text: makeSimpleHtml(`frame-${htmlCalls}`) });
    },
  });

  const run = await app.run({
    source: { kind: 'file', value: 'inputs/article.txt' },
    template: 'frame-ads-chibi',
    language: 'vi',
  }, {
    videoSettings: { contentMode: 'short', tempo: 1.3 },
    voiceOnly: true,
  });

  assert.equal(run.state, 'voice_prepared');
  assert.equal(planCalls, 2, 'must repair short plan immediately after plan phase');
  assert.equal(htmlCallsBeforePlanPassed, 0, 'must never dispatch frame.html before early duration check passes');
  assert.equal(sawBudgetOverride, true, 'frame-ads-chibi in explicit short mode must receive 150s narrative budget override');
  assert.equal(sawDurationFeedback, true, 'second plan attempt must receive measured duration repair feedback');
  assert.equal(htmlCalls, 3);
});

// ------------------------------------------- V29: durationPolicy content ----

/**
 * An app whose Gateway answers with `answer(prompt, calls)`, where `calls` counts the calls so far, this one
 * included. `run` resolves with { error, record, stored, status }.
 */
async function contentProject(t, { source = facts.slice(0, 9).join(' '), answer, profile, config: edit } = {}) {
  const project = await setupVoiceProject(t, { profile });
  await writeFile(join(project.dir, 'inputs', 'source.txt'), source);
  edit?.(project.config);
  const prompts = [];
  const ids = [];
  const appFor = (respond) => createApp(project.config, {
    fetch: async (url, init) => {
      if (String(url).endsWith('/v1/service/parallel')) return Response.json({ max_parallel: 1 });
      const { prompt } = JSON.parse(init.body);
      prompts.push(prompt);
      return Response.json({ run_id: `gw-${prompts.length}`, provider: 'antigravity', text: await respond(prompt, prompts.length) });
    },
  });
  const app = appFor(answer);
  const settle = async (work) => {
    let error;
    await work().catch((reason) => { error = reason; });
    const stored = ids[0] && await app.tryStatus(ids[0]);
    const syntheses = new Set((await readdir(join(project.dir, 'data', 'runs', ids[0] ?? 'none', 'media')).catch(() => []))
      .filter((name) => /^voice-[a-f0-9]{64}$/u.test(name))).size;
    const plan = stored?.artifacts
      ? JSON.parse(await readFile(join(project.dir, 'data', 'runs', stored.id, 'generation', 'plan.json'), 'utf8')) : undefined;
    return { error, stored, syntheses, plan, record: stored?.generation.durationPolicy };
  };
  const start = (command, template, { videoSettings = { durationPolicy: 'content' }, source: input = { kind: 'file', value: 'inputs/source.txt' }, templatePath, ...options } = {}) => (
    settle(() => app[command]({ source: input, ...(templatePath ? { templatePath } : { template }), language: 'vi' },
      { voiceOnly: true, videoSettings, onPrepared: (id) => { ids.unshift(id); }, ...options })));
  return { ...project, app, appFor, prompts, ids, settle, start, run: (...args) => start('run', ...args), generate: (...args) => start('generate', ...args) };
}

/** Every scene is rounded up to whole frames. */
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 0.35, `${label ?? ''} ${actual} is not ${expected}`);
const isPage = (prompt) => prompt.includes('Page phase.');
/** Answers in turn: `answers[i]` for the i-th call of its own kind, the last one again after that. */
const inTurn = (...answers) => {
  let index = 0;
  return () => answers[Math.min(index++, answers.length - 1)];
};
const tourAnswers = (pages, cameras) => {
  const page = inTurn(...pages);
  const camera = inTurn(...cameras);
  return (prompt) => (isPage(prompt) ? page() : camera());
};
const frameAnswers = (plans, stories = [storyAnswer()]) => {
  const plan = inTurn(...plans);
  const story = inTurn(...stories);
  return (prompt) => {
    if (prompt.includes('final UI quality gate')) return storyAnswer();
    if (prompt.includes('narrative quality gate')) return story();
    return prompt.includes('## PLANNING STATS') ? plan() : frameHtml;
  };
};
const planCalls = (prompts) => prompts.filter((prompt) => prompt.includes('## PLANNING STATS')).length;

test('V29-A: three facts make a video of 45 to 70 seconds on Slide, Tour and AI Frame, without a repair', async (t) => {
  const plan = { points: 3, words: 128, seconds: 51 };
  for (const [template, answer] of [
    ['slide-mixed-a', () => slideAnswer(plan)],
    ['html-tour-generated', tourAnswers([tourPage(5)], [cameraAnswer(plan)])],
    ['frame-swiss-grid', frameAnswers([framePlanAnswer(plan)])],
  ]) {
    const project = await contentProject(t, { source: facts.slice(0, 3).join(' '), answer });
    const { error, record, plan: committed, stored } = await project.run(template);
    assert.ifError(error);
    assert.ok(record.totalSeconds >= 45 && record.totalSeconds <= 70, `${template}: ${record.totalSeconds}`);
    assert.deepEqual([record.points, record.units, record.maxPoints, record.coverage, record.evidence, record.outcome],
      [3, 3, 3, 1, 'verified', 'on_target'], template);
    assert.deepEqual(record.repairs, { estimated: 0, measured: 0, replans: 0 }, template);
    assert.equal(committed.contentPoints.length, 3, template);
    assert.deepEqual(committed.scenes.map(({ role }) => role), ['hook', 'mechanism', 'mechanism', 'mechanism', 'takeaway'], template);
    assert.deepEqual(committed.scenes[1].pointIds, ['p1'], template);
    const { durationPolicy } = formatRunStatusData(stored);
    assert.deepEqual(Object.keys(durationPolicy).filter((key) => ['window', 'best', 'feedback'].includes(key)), [], template);
    assert.equal(durationPolicy.targetSpeechSeconds, 51, template);
  }
});

test('V29-B: a script that is too short by estimate is repaired before TTS, with the facts it left out', async (t) => {
  const { run, prompts } = await contentProject(t, {
    answer: inTurn(slideAnswer({ points: 6, words: 150 }), slideAnswer({ points: 9, words: 320, seconds: 128, tag: 'b' })),
  });
  const { error, record, syntheses, plan } = await run('slide-mixed-a');
  assert.ifError(error);
  assert.equal(prompts.length, 2);
  assert.equal(syntheses, 1);
  const feedback = prompts[1].split('[SỬA BẢN TRƯỚC]')[1].split('Source provenance:')[0];
  assert.match(feedback, /ước tính 60\.0 giây/u);
  assert.match(feedback, /67\.5 đến 112\.5 giây/u);
  assert.match(feedback, /còn 3 dữ kiện chưa dùng/u);
  for (const [index, fact] of facts.slice(0, 9).entries()) assert.equal(feedback.includes(fact), index >= 6, fact);
  assert.deepEqual(record.repairs, { estimated: 1, measured: 0, replans: 0 });
  assert.deepEqual([record.outcome, record.estimatedSpeechSeconds, record.points], ['on_target', 128, 9]);
  const sentences = plan.scenes.map(({ narration }) => narration);
  assert.equal(new Set(sentences).size, sentences.length);
});

test('V29-C: a script that is too long by estimate is repaired before TTS', async (t) => {
  const { run, prompts } = await contentProject(t, {
    source: facts.slice(0, 3).join(' '),
    answer: inTurn(slideAnswer({ points: 3, words: 375 }), slideAnswer({ points: 3, words: 128, seconds: 51, tag: 'b' })),
  });
  const { error, record, syntheses } = await run('slide-mixed-a');
  assert.ifError(error);
  assert.deepEqual([prompts.length, syntheses], [2, 1]);
  assert.match(prompts[1], /ước tính 150\.0 giây[\s\S]*viết ngắn hơn/u);
  assert.ok(record.speechSeconds >= 45 && record.speechSeconds <= 63.75, String(record.speechSeconds));
});

test('V29-D: evidence from the omitted part of the source, or of 5 words, is rejected as invalid_plan', async (t) => {
  const source = [...facts.slice(0, 8), 'Đoạn đệm không có dữ kiện nào đáng chú ý cả. '.repeat(400), facts[9]].join('\n\n');
  const plan = { points: 3, words: 128, seconds: 51 };
  const { run, prompts } = await contentProject(t, {
    source,
    answer: inTurn(slideAnswer({ ...plan, evidence: [facts[0], facts[9], facts[2]] }),
      slideAnswer({ ...plan, evidence: [facts[0], facts[1], facts[2].split(' ').slice(0, 5).join(' ')] }), slideAnswer(plan)),
  });
  const { error, stored, record } = await run('slide-mixed-a');
  assert.ifError(error);
  assert.deepEqual(stored.attempts.map(({ code }) => code), ['invalid_plan', 'invalid_plan', undefined]);
  assert.match(prompts[1], /Ý p2: không tìm thấy evidence/u);
  assert.match(prompts[2], /Ý p3: evidence .* quá ngắn/u);
  assert.match(prompts[1], /Độ dài ước tính của bản trước là 51\.2 giây/u, 'one round can fix both');
  assert.ok(stored.attempts[0].omittedSourceChars > 0);
  assert.ok(!record.window.text.includes(facts[9]) && prompts[2].includes(record.window.text));
  assert.equal(record.window.attemptId, stored.attempts[2].id);
  assert.deepEqual(record.repairs, { estimated: 0, measured: 0, replans: 0 }, 'content repairs are counted apart');
});

/** A GitHub Trending snapshot with a README of about 130 words in 3 sections. */
async function writeReadmeSnapshot(dir) {
  const words = (count, key) => Array.from({ length: count }, (_, index) => `${key}${index}`).join(' ');
  const text = ['# Demo', `Demo đọc tệp cấu hình của dự án rồi dựng báo cáo ${words(50, 'gioithieu')}`, '## Cài đặt', '```sh', 'npm install demo-kit', '```',
    '## Cách hoạt động', `Công cụ quét từng thư mục và ghi lại lỗi ${words(50, 'cachchay')}`].join('\n\n');
  const digest = createHash('sha256').update(text).digest('hex');
  const snapshotId = 'snap-4321e549-cd3e-4c57-9d21-de9db26a53f2';
  await mkdir(join(dir, 'data', 'snapshots'), { recursive: true });
  await writeFile(join(dir, 'data', 'snapshots', `${snapshotId}.json`), JSON.stringify({
    schemaVersion: 1, snapshotId, kind: 'url', collector: 'github-trending', state: 'ready', reader: 'github-readme',
    sourceKey: 'github:org/demo', sourceHash: digest, sha256: digest, provenance: { repo: { displayName: 'org/demo' } }, text,
  }));
  return { kind: 'snapshot', value: snapshotId };
}

test('V29-E: GitHub Trending follows its README and keeps the workflow scene', async (t) => {
  const plan = {
    points: 3, words: 128, seconds: 51,
    evidence: ['Demo đọc tệp cấu hình của dự án rồi dựng báo cáo', 'gioithieu10 gioithieu11 gioithieu12 gioithieu13 gioithieu14 gioithieu15',
      'Công cụ quét từng thư mục và ghi lại lỗi'],
  };
  const workflow = { kind: 'workflow', heading: 'Cách chạy', steps: [{ title: 'Quét', detail: 'Đọc thư mục' }, { title: 'Ghi', detail: 'Lưu lỗi' }] };
  const card = schemaAnswer({ ...plan, layouts: [{ kind: 'repo', heading: 'Demo', repository: 'org/demo', subheading: 'Báo cáo' },
    { kind: 'code', heading: 'Cài đặt', lines: ['npm install demo-kit'] }, workflow] });
  const slides = JSON.parse(slideAnswer(plan));
  slides.slides[0].data = { heading: 'Demo', subheading: 'Báo cáo', repoPath: 'org/demo' };
  Object.assign(slides.slides[1], { type: 'code', data: { heading: 'Cài đặt', lang: 'bash', lines: ['npm install demo-kit'] } });
  Object.assign(slides.slides[2], { type: 'workflow', data: { heading: 'Cách chạy', nodes: [{ id: 'a', label: 'Quét' }, { id: 'b', label: 'Ghi' }], edges: [] } });
  for (const [template, good] of [['repo-card', card], ['slide-mixed-a', JSON.stringify(slides)]]) {
    const noWorkflow = JSON.parse(good);
    (noWorkflow.scenes ?? noWorkflow.slides).splice(2, 1, { ...(noWorkflow.scenes ?? noWorkflow.slides)[3], id: 'x2', pointIds: ['p2'],
      narration: (noWorkflow.scenes ?? noWorkflow.slides)[2].narration });
    const project = await contentProject(t, { answer: inTurn(JSON.stringify(noWorkflow), good) });
    const source = await writeReadmeSnapshot(project.dir);
    const { error, record, plan: committed, stored } = await project.run(template, { source });
    assert.ifError(error);
    assert.ok(record.totalSeconds < 150 && record.totalSeconds >= 45, `${template}: ${record.totalSeconds}`);
    assert.deepEqual([record.sourceType, record.units, record.outcome], ['repo', 3, 'on_target'], template);
    assert.ok(committed.scenes.some(({ layout }) => layout.kind === 'workflow'), template);
    assert.equal(stored.attempts[0].code, 'invalid_plan', template);
    assert.match(project.prompts[1], /workflow giải thích cơ chế/u, template);
    assert.doesNotMatch(project.prompts[0], /150 đến dưới 180/u, template);
  }
});

test('V29-F: lengths outside 45-180 seconds fail, one inside is accepted off target after two measured repairs', async (t) => {
  for (const [points, words, seconds] of [[3, 128, 40], [10, 355, 185], [6, 225, 118.4]]) {
    let call = 0;
    const { run, prompts } = await contentProject(t, {
      source: facts.slice(0, points).join(' '), answer: () => slideAnswer({ points, words, seconds, tag: `v${++call}x` }),
    });
    const { error, record, stored, syntheses } = await run('slide-mixed-a');
    assert.deepEqual([prompts.length, syntheses], [3, 3], `${seconds}s`);
    assert.deepEqual(record.repairs, { estimated: 0, measured: 2, replans: 0 });
    if (seconds === 118.4) {
      assert.ifError(error);
      assert.deepEqual([record.outcome, record.outroSeconds], ['accepted_off_target', 0]);
      near(record.totalSeconds, 118.4);
      assert.deepEqual(stored.attempts.map(({ state, code }) => [state, code]),
        [['failed', 'duration_out_of_range'], ['failed', 'duration_out_of_range'], ['completed', 'duration_best_kept']]);
      assert.equal(record.best, undefined);
      assert.match(prompts[1], /đo được 118\.\d giây/u);
    } else {
      assert.deepEqual([error.code, error.exitCode, stored.state], ['duration_out_of_range', 3, 'failed'], `${seconds}s`);
    }
  }
});

test('V29-G: the outro takes its seconds from the band, so 171 seconds of narration is repaired and never kept', async (t) => {
  const plan = (seconds, tag) => framePlanAnswer({ points: 10, words: 355, seconds, tag });
  const { dir, run, prompts } = await contentProject(t, {
    source: facts.slice(0, 10).join(' '), answer: frameAnswers([plan(171, 'a')], [storyAnswer(), storyAnswer(plan(140, 'b'))]),
  });
  const pack = join(dir, 'frame-ai');
  await cp(join(REPO_TEMPLATES, 'frame-ai'), pack, { recursive: true });
  await exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=green:s=108x192:r=30', '-f', 'lavfi', '-i', 'sine=sample_rate=48000',
    '-t', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(pack, 'assets', 'channel-outro.mp4')]);
  const { error, record, stored } = await run(undefined, { templatePath: pack });
  assert.ifError(error);
  near(record.outroSeconds, 10);
  near(record.speechSeconds, 140);
  assert.deepEqual([record.outcome, record.points, record.repairs.measured], ['on_target', 10, 1]);
  assert.equal(stored.attempts[1].code, 'duration_out_of_range');
  assert.ok(prompts.some((prompt) => /REPAIR RETRY[\s\S]*đo được 171\.\d giây/u.test(prompt)));
});

/** Every body scene of a slide answer names a CVE ID and a version, in place of two plain words. */
const withCves = (answer) => {
  const config = JSON.parse(answer);
  config.slides.slice(1, -1).forEach((slide, index) => {
    const words = slide.narration.split(' ');
    words.splice(1, 2, `CVE-2026-16274${index}`, `8.4.${index}`);
    slide.narration = words.join(' ');
  });
  return JSON.stringify(config);
};

test('I1: after a measurement, a shorter script is measured and not rejected by the estimate', async (t) => {
  const { run, prompts } = await contentProject(t, {
    source: facts.slice(0, 8).join(' '),
    answer: inTurn(slideAnswer({ points: 8, words: 290, seconds: 213.8 }), slideAnswer({ points: 8, words: 165, seconds: 122, tag: 'b' }),
      slideAnswer({ points: 8, words: 290, seconds: 213.8, tag: 'c' })),
  });
  const { error, record, syntheses, stored } = await run('slide-mixed-a');
  assert.ifError(error);
  assert.deepEqual([prompts.length, syntheses], [2, 2]);
  assert.deepEqual(record.repairs, { estimated: 0, measured: 1, replans: 0 });
  assert.equal(record.outcome, 'on_target');
  near(record.totalSeconds, 122);
  assert.match(prompts[0], /8 ý khoảng 290 tiếng/u);
  assert.match(prompts[1], /8 ý khoảng 157 tiếng/u, 'the word target follows the pace that was measured');
  assert.doesNotMatch(prompts[1], /khoảng 290 tiếng/u);
  assert.equal(formatRunStatusData(stored).durationPolicy.secondsPerWord, undefined);
});

test('I1: an AI Frame story that was cut after a measurement is measured, not planned again', async (t) => {
  const { run, prompts } = await contentProject(t, {
    answer: frameAnswers([framePlanAnswer({ points: 6, words: 225, seconds: 165 })],
      [storyAnswer(), storyAnswer(framePlanAnswer({ points: 6, words: 135, seconds: 92, tag: 'b' }))]),
  });
  const { error, record } = await run('frame-swiss-grid');
  assert.ifError(error);
  assert.equal(planCalls(prompts), 1);
  assert.deepEqual(record.repairs, { estimated: 0, measured: 1, replans: 0 });
  assert.equal(record.outcome, 'on_target');
});

test('I1: a draft full of CVE IDs and versions is estimated as spoken and shortened before a person approves it', async (t) => {
  const { generate, prompts } = await contentProject(t, {
    source: facts.slice(0, 8).join(' '),
    answer: inTurn(withCves(slideAnswer({ points: 8, words: 290 })), withCves(slideAnswer({ points: 8, words: 165, tag: 'b' }))),
  });
  const { error, record } = await generate('slide-mixed-a');
  assert.ifError(error);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /ước tính 17\d\.\d giây với 290 tiếng[\s\S]*quá dài/u);
  assert.deepEqual([record.outcome, record.repairs.estimated], ['not_measured', 1]);
  assert.ok(record.estimatedSpeechSeconds > 116 && record.estimatedSpeechSeconds < 145, String(record.estimatedSpeechSeconds));
});

test('I1: an AI that follows the word target of the prompt ends on target after one repair', async (t) => {
  // The voice needs 0.55 seconds for each word of this writer, whatever the estimate says.
  const script = (words, tag) => slideAnswer({ points: 6, words, seconds: words * 0.55, tag });
  const { run, prompts } = await contentProject(t, {
    answer: (prompt, call) => script(call === 1 ? 225 : Number(/6 ý cần khoảng 90 giây [^\n]*tức khoảng (\d+) tiếng/u.exec(prompt)[1]), `v${call}`),
  });
  const { error, record } = await run('slide-mixed-a');
  assert.ifError(error);
  assert.equal(prompts.length, 2);
  assert.deepEqual([record.outcome, record.repairs.measured], ['on_target', 1]);
  near(record.speechSeconds, 90);
});

test('V29-J: a source with fewer than 3 facts stops before any AI call', async (t) => {
  const thin = await contentProject(t, { source: facts.slice(0, 2).join(' '), answer: () => assert.fail('no call') });
  const { error } = await thin.run('slide-mixed-a');
  assert.deepEqual([error.code, error.exitCode, error.details], ['source_needs_review', 3, { reasonCode: 'insufficient_content', sourceType: 'article', units: 2 }]);
  assert.match(error.message, /fixed/u);
  assert.equal(thin.ids.length, 0);
  assert.deepEqual(await readdir(join(thin.dir, 'data', 'runs')).then((names) => names.filter((name) => /^[0-9a-f-]{36}$/u.test(name)), () => []), []);
  assert.deepEqual(thin.app.history.query({}).items ?? [], []);

  for (const template of ['slide-mixed-a', 'html-tour-generated', 'frame-swiss-grid']) {
    const cut = await contentProject(t, {
      source: [...facts.slice(0, 2), 'Đoạn đệm không có dữ kiện nào đáng chú ý cả. '.repeat(400), ...facts.slice(2, 5)].join('\n\n'),
      answer: () => assert.fail('no call'),
    });
    const result = await cut.run(template);
    assert.deepEqual([result.error.code, result.error.details.units, result.stored.state, cut.prompts.length], ['source_needs_review', 2, 'failed', 0], template);
  }
});

test('V29-K: a topic allows 6 points without evidence, and 7 start a content repair', async (t) => {
  const source = { kind: 'topic', value: 'Cơ chế đồng thuận phân tán' };
  const good = slideAnswer({ points: 6, words: 225, seconds: 90, topic: true });
  const accepted = await contentProject(t, { answer: () => good });
  const { error, record } = await accepted.run('slide-mixed-a', { source });
  assert.ifError(error);
  assert.deepEqual([record.units, record.evidence, record.maxPoints, record.points], [null, 'unverified', 6, 6]);
  assert.equal(accepted.prompts.length, 1);

  const repaired = await contentProject(t, { answer: inTurn(slideAnswer({ points: 7, words: 257, seconds: 103, topic: true }), good) });
  const second = await repaired.run('slide-mixed-a', { source });
  assert.ifError(second.error);
  assert.equal(second.stored.attempts[0].code, 'invalid_plan');
  assert.match(repaired.prompts[1], /7 ý trong contentPoints\. Luật: từ 3 đến 6 ý/u);
});

test('V29-L: the tiles of the Tour page limit the points', async (t) => {
  const { run, prompts } = await contentProject(t, {
    source: facts.join(' '),
    answer: tourAnswers([tourPage(7)], [cameraAnswer({ points: 6, words: 225, seconds: 90, tiles: 7 }), cameraAnswer({ points: 5, words: 192, seconds: 77 })]),
  });
  const { error, record, stored } = await run('html-tour-generated');
  assert.ifError(error);
  assert.deepEqual(stored.attempts.map(({ code }) => code), ['tour_page_completed', 'invalid_plan', undefined]);
  assert.match(prompts[2], /6 ý trong contentPoints\. Luật: từ 3 đến 5 ý/u);
  assert.deepEqual([record.maxPoints, record.points, record.units], [5, 5, 12]);
});

test('V29-L: a content Tour page needs 5 tiles and a short headline, which the page step repairs', async (t) => {
  const long = tourPage(5).replace('>Trang 1<', '>Một hai ba bốn năm sáu bảy tám chín mười<');
  const { run, prompts } = await contentProject(t, {
    source: facts.slice(0, 3).join(' '), answer: tourAnswers([tourPage(4), long, tourPage(5)], [cameraAnswer({ points: 3, words: 128, seconds: 51 })]),
  });
  const { error } = await run('html-tour-generated');
  assert.ifError(error);
  assert.match(prompts[1], /requires 5 to 14 tiles/u);
  assert.match(prompts[2], /tile đầu tiên có 10 từ/u);
});

test('V29-M: one estimated and one measured repair, then the plan closer to its target is committed', async (t) => {
  const { run } = await contentProject(t, {
    answer: inTurn(slideAnswer({ points: 6, words: 150 }), slideAnswer({ points: 6, words: 225, seconds: 140, tag: 'b' }),
      slideAnswer({ points: 6, words: 225, seconds: 120, tag: 'c' })),
  });
  const { error, record, syntheses, plan } = await run('slide-mixed-a');
  assert.ifError(error);
  assert.deepEqual(record.repairs, { estimated: 1, measured: 1, replans: 0 });
  assert.equal(syntheses, 2);
  assert.equal(record.outcome, 'accepted_off_target');
  near(record.totalSeconds, 120);
  assert.match(plan.contentPoints[0].claim, /bản c/u);
});

test('V29-N: when both repairs are worse, the first plan is committed, and a Tour gets its first page back', async (t) => {
  const plans = [['a', 150], ['b', 185], ['c', 185]].map(([tag, seconds]) => ({ points: 6, words: 225, seconds, tag }));
  for (const [template, answer] of [
    ['slide-mixed-a', inTurn(...plans.map(slideAnswer))],
    ['html-tour-generated', tourAnswers(['Một', 'Hai', 'Ba'].map((label) => tourPage(8, label)), plans.map(cameraAnswer))],
  ]) {
    const { run } = await contentProject(t, { answer });
    const { error, record, plan, stored } = await run(template);
    assert.ifError(error);
    assert.equal(record.outcome, 'accepted_off_target', template);
  near(record.totalSeconds, 150, template);
    assert.match(plan.contentPoints[0].claim, /bản a/u, template);
    assert.equal(stored.attempts.at(-1).code, 'duration_best_kept', template);
    if (stored.generation.tourPage) {
      assert.equal(stored.generation.tourPage.html, tourPage(8, 'Một'));
      assert.equal(stored.generation.tourPage.attemptId, stored.attempts[0].id);
    }
  }
});

test('V29-O: a Tour that measures too short writes its page again with the measured length', async (t) => {
  const { run, prompts } = await contentProject(t, {
    answer: tourAnswers([tourPage(8), tourPage(8, 'Dài')], [cameraAnswer({ points: 6, words: 225, seconds: 60 }), cameraAnswer({ points: 6, words: 225, seconds: 92, tag: 'b' })]),
  });
  const { error, record, stored } = await run('html-tour-generated');
  assert.ifError(error);
  assert.deepEqual(prompts.map(isPage), [true, false, true, false]);
  for (const prompt of prompts.slice(2)) assert.match(prompt, /đo được 60\.\d giây/u);
  assert.equal(stored.generation.tourPage.html, tourPage(8, 'Dài'));
  assert.deepEqual([record.outcome, record.repairs.measured], ['on_target', 1]);
});

test('V29-P: an AI Frame plan that stays too short is planned twice at most and kept off target', async (t) => {
  const { run, prompts } = await contentProject(t, {
    answer: frameAnswers([framePlanAnswer({ points: 6, words: 225, seconds: 60 }), framePlanAnswer({ points: 6, words: 225, seconds: 62, tag: 'b' })]),
  });
  const { error, record, stored, plan } = await run('frame-swiss-grid');
  assert.ifError(error);
  assert.equal(planCalls(prompts), 2);
  assert.deepEqual(record.repairs, { estimated: 0, measured: 1, replans: 1 });
  assert.equal(record.outcome, 'accepted_off_target');
  near(record.totalSeconds, 62);
  assert.match(plan.contentPoints[0].claim, /bản b/u);
  const kinds = stored.attempts.map(({ code, task }) => task?.kind ?? code);
  assert.deepEqual(kinds.slice(0, 4), ['frame_plan_completed', 'duration_out_of_range', 'frame_plan_completed', 'duration_best_kept']);
  assert.ok(kinds.slice(4).every((kind) => ['html', 'review'].includes(kind)), 'no page before the length is settled');
  assert.match(prompts.find((prompt, index) => index > 0 && prompt.includes('## PLANNING STATS')), /đo được 60\.\d giây/u);
});

test('V29-P: an AI Frame plan that measures too long goes back to the story review, and an estimate to the plan', async (t) => {
  const long = framePlanAnswer({ points: 6, words: 225, seconds: 130 });
  const fixed = framePlanAnswer({ points: 6, words: 225, seconds: 95, tag: 'c' });
  const { run, prompts } = await contentProject(t, {
    answer: frameAnswers([framePlanAnswer({ points: 6, words: 150, tag: 'z' }), long], [storyAnswer(), 'không phải JSON', storyAnswer(fixed)]),
  });
  const { error, record, stored } = await run('frame-swiss-grid');
  assert.ifError(error);
  assert.equal(planCalls(prompts), 2);
  assert.deepEqual(record.repairs, { estimated: 1, measured: 1, replans: 0 });
  assert.equal(record.outcome, 'on_target');
  near(record.totalSeconds, 95);
  assert.deepEqual(stored.attempts.slice(0, 5).map(({ code }) => code),
    ['duration_out_of_range', 'frame_plan_completed', 'duration_out_of_range', 'invalid_plan', 'frame_story_completed']);
});

test('V29-D: an AI Frame plan with a field the plan schema forbids is repaired in the plan step, before any page', async (t) => {
  const good = framePlanAnswer({ points: 3, words: 128 });
  const rejected = {
    'long claim': [(plan) => { plan.contentPoints[0].claim = 'a'.repeat(210); }, /contentPoints\/0\/claim .*200/u],
    'long evidence': [(plan) => { plan.contentPoints[0].evidence += ` ${'a'.repeat(600)}`; }, /contentPoints\/0\/evidence .*600/u],
    'point id': [(plan) => {
      plan.contentPoints.forEach((point, index) => { point.id = `s${index}`; });
      plan.frames.slice(1, -1).forEach((frame, index) => { frame.pointIds = [`s${index}`]; });
    }, /contentPoints\/0\/id must match pattern/u],
    'extra key': [(plan) => { plan.contentPoints[0].source = 'x'; }, /contentPoints\/0\/source/u],
    'four pointIds': [(plan) => { plan.frames[1].pointIds = ['p1', 'p2', 'p3', 'p1']; }, /frames\/1\/pointIds must NOT have more than 3/u],
    'repeated pointIds': [(plan) => { plan.frames[1].pointIds = ['p1', 'p1']; }, /frames\/1\/pointIds must NOT have duplicate/u],
    'pointIds as text': [(plan) => { plan.frames[1].pointIds = 'p1'; }, /frames\/1\/pointIds must be array/u],
    'contentPoints as text': [(plan) => { plan.contentPoints = 'p1'; }, /contentPoints must be array/u],
  };
  for (const [name, [edit, expected]] of Object.entries(rejected)) {
    const plan = JSON.parse(good);
    edit(plan);
    const { generate, prompts } = await contentProject(t, {
      source: facts.slice(0, 3).join(' '), answer: frameAnswers([JSON.stringify(plan), good]),
    });
    const { error, stored } = await generate('frame-swiss-grid');
    assert.ifError(error);
    assert.deepEqual(stored.attempts.slice(0, 2).map(({ code }) => code), ['invalid_plan', 'frame_plan_completed'], name);
    assert.match(prompts[1].split('PREVIOUS PLAN FAILED VALIDATION')[1], expected, name);
    assert.equal(planCalls(prompts), 2, name);
  }
});

test('V29-S: a Tour that failed on length writes its page again on resume', async (t) => {
  let call = 0;
  const project = await contentProject(t, {
    answer: (prompt) => (isPage(prompt) ? tourPage(8) : cameraAnswer({ points: 6, words: 225, seconds: 185, tag: `v${++call}x` })),
  });
  const failed = await project.run('html-tour-generated');
  assert.equal(failed.error.code, 'duration_out_of_range');
  const before = project.prompts.length;
  const app = project.appFor((prompt) => (isPage(prompt) ? tourPage(8, 'Mới') : cameraAnswer({ points: 6, words: 225, seconds: 90, tag: 'z' })));
  const { error, record, stored } = await project.settle(() => app.resume(project.ids[0], { voiceOnly: true }));
  assert.ifError(error);
  assert.deepEqual(project.prompts.slice(before).map(isPage), [true, false]);
  assert.equal(stored.generation.tourPage.html, tourPage(8, 'Mới'));
  assert.deepEqual([record.outcome, record.repairs.measured], ['on_target', 2]);
});

test('V29-Q: an ad pack keeps its 45-second policy under content and has only the maximum length', async (t) => {
  const answers = () => frameAnswers([framePlanAnswer({ points: 3, words: 100, seconds: 46.1 })]);
  const html = frameHtml.replace('</body>', ['fashion', 'beauty', 'tech'].map((name) => `<img id="presenter-${name}" src="assets/presenter-${name}.png" alt="" style="position:absolute;left:240px;top:760px;width:240px;height:240px;object-fit:contain">`).join('') + '</body>');
  const respond = () => {
    const answer = answers();
    return (prompt) => { const text = answer(prompt); return text === frameHtml ? html : text; };
  };
  const content = await contentProject(t, { answer: respond() });
  const ok = await content.run('frame-ads-chibi', { videoSettings: { contentMode: 'short', durationPolicy: 'content' } });
  assert.ifError(ok.error);
  assert.deepEqual([ok.record.outcome, ok.record.points], ['not_applicable', null]);
  assert.match(content.prompts[0], /"targetVideoSeconds": 45/u);
  assert.doesNotMatch(content.prompts[0], /contentPoints|NARRATIVE BUDGET OVERRIDE/u);
  assert.equal(ok.plan.contentPoints, undefined);
  assert.equal(ok.plan.scenes[0].role, undefined);

  const fixed = await contentProject(t, { answer: respond() });
  const failed = await fixed.run('frame-ads-chibi', { videoSettings: { contentMode: 'short', durationPolicy: 'fixed' } });
  assert.equal(failed.error.code, 'duration_out_of_range');
  assert.deepEqual(failed.record, { policy: 'fixed' });
});

test('V29-S: a resume keeps the policy, the counters and the feedback, and has one duration repair left', async (t) => {
  const plans = [60, 62, 64].map((seconds, index) => slideAnswer({ points: 6, words: 225, seconds, tag: `v${index}x` }));
  const project = await contentProject(t, { answer: () => assert.fail('replaced') });
  const controller = new AbortController();
  const app = project.appFor((_prompt, call) => {
    if (call === 1) return plans[0];
    controller.abort(new Error('stopped'));
    throw new Error('stopped');
  });
  let id;
  await assert.rejects(app.run({ source: { kind: 'file', value: 'inputs/source.txt' }, template: 'slide-mixed-a', language: 'vi' }, {
    voiceOnly: true, videoSettings: { durationPolicy: 'content' }, signal: controller.signal, onPrepared: (value) => { id = value; },
  }));
  const before = await app.status(id);
  assert.deepEqual(before.generation.durationPolicy.repairs, { estimated: 0, measured: 1, replans: 0 });
  project.ids.unshift(id);
  const resumed = project.appFor(inTurn(plans[1], plans[2]));
  const { error, record, stored } = await project.settle(() => resumed.resume(id, { voiceOnly: true, resendUnknown: true }));
  assert.ifError(error);
  assert.equal(record.policy, 'content');
  assert.deepEqual(record.repairs, { estimated: 0, measured: 2, replans: 0 });
  assert.equal(record.outcome, 'accepted_off_target');
  near(record.totalSeconds, 64);
  assert.match(project.prompts[2], /đo được 60\.\d giây/u);
  assert.equal(stored.generation.contentMode, 'short');
});

test('V29-S: an answer recovered after an unknown dispatch is checked against its own window', async (t) => {
  const project = await contentProject(t, { answer: () => assert.fail('replaced') });
  let sent;
  const appFor = (respond) => createApp(project.config, { fetch: async (url, init) => respond(String(url), init) });
  const answer = slideAnswer({ points: 6, words: 225, seconds: 90 });
  let id;
  await assert.rejects(appFor((url, init) => {
    if (url.includes('/attempts/')) throw new Error('offline');
    sent = JSON.parse(init.body);
    throw new Error('connection lost');
  }).run({ source: { kind: 'file', value: 'inputs/source.txt' }, template: 'slide-mixed-a', language: 'vi' },
    { voiceOnly: true, videoSettings: { durationPolicy: 'content' }, onPrepared: (value) => { id = value; } }));
  assert.ok(sent);
  const lost = await project.app.status(id);
  assert.equal(lost.state, 'dispatch_unknown');
  const attemptId = lost.attempts[0].id;
  assert.equal(lost.generation.durationPolicy.window.attemptId, attemptId);
  project.ids.unshift(id);
  const { error, record } = await project.settle(() => appFor((url) => {
    assert.match(url, new RegExp(attemptId, 'u'));
    return Response.json({ attempt_id: attemptId, run_id: 'gw-1', state: 'completed', provider: 'antigravity', text: answer });
  }).resume(id, { voiceOnly: true }));
  assert.ifError(error);
  assert.equal(record.outcome, 'on_target');
  near(record.totalSeconds, 90);
});

test('V29-T: invalid policies are refused by the CLI with exit code 2', async (t) => {
  const { configPath } = await setupVoiceProject(t);
  const cli = async (...args) => {
    const result = await exec(process.execPath, [CLI, ...args, '--config', configPath, '--json'], { env: { ...process.env, V24_TOKEN: 'v24-secret-token' } }).catch((error) => error);
    return { exitCode: result.code ?? 0, output: JSON.parse(result.stdout) };
  };
  const run = (command, settings) => cli(command, '--template', 'slide-mixed-a', '--file', 'inputs/article.txt', '--video-settings', JSON.stringify(settings));
  for (const command of ['run', 'generate']) {
    for (const settings of [{ contentMode: 'long', durationPolicy: 'content' }, { durationPolicy: 'auto' }]) {
      const { exitCode, output } = await run(command, settings);
      assert.deepEqual([exitCode, output.error.code], [2, 'invalid_video_settings'], `${command} ${JSON.stringify(settings)}`);
    }
  }
  for (const args of [['collect', '--file', 'inputs/article.txt'], ['series', 'plan', '--template', 'slide-mixed-a', '--text', 'abc']]) {
    const { exitCode, output } = await cli(...args, '--duration-policy', 'auto');
    assert.deepEqual([exitCode, output.error.code], [2, 'invalid_arguments'], args[0]);
  }
  assert.equal(validateContentModeOptions({ contentMode: 'long', durationPolicy: 'fixed' }).durationPolicy, 'fixed');
  const profiles = await cli('ai-profiles');
  assert.equal(profiles.output.data.supportsContentDuration, true);
});

test('V29-U: a draft is written for the tempo of the voice profile, and both formats use the same value', async (t) => {
  const plan = { points: 3, words: 128 };
  for (const [profile, tempo, words] of [[{}, 1, 128], [{ tempo: 1.3 }, 1.3, 166]]) {
    for (const [template, build] of [['slide-mixed-a', slideAnswer], ['frame-swiss-grid', framePlanAnswer]]) {
      const answer = build({ ...plan, words });
      const project = await contentProject(t, {
        source: facts.slice(0, 3).join(' '), profile, answer: template === 'slide-mixed-a' ? () => answer : frameAnswers([answer]),
      });
      const { error, stored, record } = await project.generate(template);
      assert.ifError(error);
      assert.equal(stored.generation.tempo, tempo, template);
      assert.match(project.prompts[0], new RegExp(`3 ý khoảng ${words} tiếng`, 'u'), `${template} at ${tempo}`);
      assert.deepEqual([record.outcome, record.speechSeconds, record.points], ['not_measured', null, 3], template);
    }
  }
});

test('V29-U: draft edits keep the policy, tempo and content mode of their parent', async (t) => {
  const project = await contentProject(t, {
    answer: inTurn(slideAnswer({ points: 6, words: 293 }), slideAnswer({ points: 6, words: 293, tag: 'b' })),
  });
  const { error, stored: parent, plan } = await project.generate('slide-mixed-a', { videoSettings: { contentMode: 'short', durationPolicy: 'content', tempo: 1.3 } });
  assert.ifError(error);
  const edited = structuredClone(plan);
  edited.scenes[1].narration = 'Một câu do người viết sửa tay.';
  const revised = await project.app.forkDraft(parent.id, edited, {});
  const { durationPolicy, tempo, explicitContentMode } = revised.generation;
  assert.deepEqual([durationPolicy.policy, durationPolicy.outcome, durationPolicy.points, tempo, explicitContentMode], ['content', 'not_measured', 6, 1.3, 'short']);
  assert.ok(durationPolicy.estimatedSpeechSeconds < parent.generation.durationPolicy.estimatedSpeechSeconds);
  const again = await project.app.forkDraft(parent.id, undefined, {});
  assert.deepEqual([again.generation.durationPolicy.policy, again.generation.tempo, again.generation.explicitContentMode], ['content', 1.3, 'short']);
  assert.equal(project.prompts.length, 2);
});
