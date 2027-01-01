import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { createApp, loadConfig } from '../src/app/index.mjs';
import { cameraAnswer, facts, tourPage } from './support/content-plans.mjs';
import { validateSeriesPlan } from '../src/services/series-store.mjs';

const REPO_TEMPLATES = fileURLToPath(new URL('../templates', import.meta.url));

function makeTourHtml(tileCount) {
  const tiles = [];
  for (let i = 1; i <= tileCount; i++) {
    tiles.push(
      `<section id="tile-${i}" data-scene="s1" class="aspect-[9/16] w-[1080px] rounded-none flex flex-col justify-center px-16 pt-16 pb-96 gap-6">`
      + `<h2 id="t${i}-h" class="ds-title text-7xl">Ý ${i}</h2><p class="text-5xl">Mô tả ${i}.</p></section>`,
    );
  }
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>Series Ep</title></head><body><main id="all-scenes">${tiles.join('')}</main></body></html>`;
}

function makeFakeVoiceScript() {
  return `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) {
  console.log('vieneu-v25-fixture');
  process.exit(0);
}
const jobs = readFileSync(value('--test_list'), 'utf8').trim().split('\\n').map(JSON.parse);
for (const { id, text } of jobs) {
  const match = /\\[SEC=([0-9.]+)\\]/.exec(text);
  const sec = match ? Number(match[1]) : 75;
  execFileSync('ffmpeg', [
    '-nostdin', '-v', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000',
    '-t', String(sec),
    join(value('--res_dir'), id + '.wav'),
  ]);
}
`;
}

function makeSeriesDraft(count) {
  const episodes = [];
  for (let i = 1; i <= count; i++) {
    episodes.push({
      episodeIndex: i,
      title: `Phân tích kiến trúc (Tập ${i}/${count})`,
      focusSummary: `Trọng tâm của tập ${i}`,
      keyPoints: [`Ý chính ${i}.1`, `Ý chính ${i}.2`],
      sourceExcerpts: [`Trích đoạn nguồn tập ${i}`],
      openingBridge: i === 1 ? null : `Nối tiếp từ Tập ${i - 1}`,
      closingHook: i === count ? 'Theo dõi kênh để xem series tiếp theo.' : `Đón xem Tập ${i + 1}!`,
      targetSeconds: i === count ? 100 : 150,
    });
  }
  return JSON.stringify({
    seriesTitle: 'Phân tích kiến trúc hệ thống',
    episodeCount: count,
    episodes,
  });
}

function makeCameraPlan(secPerScene, label) {
  return JSON.stringify({
    schemaVersion: 1,
    language: 'vi',
    narration: { language: 'vi' },
    metadata: { title: label, description: label, hashtags: ['#series'] },
    camera: { padding: 0, transitionMs: 400, kenBurns: false, theme: 'repo' },
    scenes: [
      { id: 's1', narration: `[SEC=${secPerScene}] Mở đầu ${label}`, focus: { selector: '#tile-1' } },
      { id: 's2', narration: `[SEC=${secPerScene}] Chi tiết ${label}`, focus: { selector: '#tile-2' } },
    ],
  });
}

async function setupSeriesProject(t) {
  const dir = await mkdtemp(join(tmpdir(), 'contentkit-v25-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'inputs'), { recursive: true });
  await mkdir(join(dir, 'assets'), { recursive: true });
  const lockDir = join(dir, 'locks');
  await mkdir(lockDir, { recursive: true });
  await writeFile(join(dir, 'inputs', 'deep-dive.txt'), 'Bài phân tích sâu về kiến trúc distributed consensus, WAL, replication, sharding và vận hành.\n');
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
          tokenEnv: 'V25_TOKEN',
          workspaceId: 'ws',
          provider: 'antigravity',
          stream: false,
        },
        codex: {
          transport: 'ai-cli-wrapper',
          baseUrl: 'http://127.0.0.1:8893',
          tokenEnv: 'V25_TOKEN',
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
    tools: { ffmpegBin: 'ffmpeg', ffprobeBin: 'ffprobe' },
  }));

  const config = await loadConfig(configPath, {
    cwd: dir,
    env: {
      ...process.env,
      V25_TOKEN: 'v25-secret-token',
      CONTENT_STUDIO_LOCK_FILE: join(lockDir, 'heavy-work.lock'),
      CONTENT_STUDIO_LOCK_STATE_DIR: lockDir,
    },
  });
  return { dir, config };
}

test('V25-A & V25-B: planSeries repairs invalid JSON/count on active provider and replays idempotently by requestId', async (t) => {
  const { config } = await setupSeriesProject(t);
  let calls = 0;
  const providers = [];

  const app = createApp(config, {
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      providers.push(body.provider);
      calls++;
      if (calls === 1) {
        // Round 0 exceeds maxEpisodes=5 -> triggers same-provider repair
        return Response.json({ run_id: 'gw-sp-1', provider: 'antigravity', text: makeSeriesDraft(6) }, { status: 200 });
      }
      return Response.json({ run_id: 'gw-sp-2', provider: 'antigravity', text: makeSeriesDraft(3) }, { status: 200 });
    },
  });

  const first = await app.planSeries(
    { source: { kind: 'file', value: 'inputs/deep-dive.txt' }, template: 'html-tour-generated', language: 'vi' },
    { maxEpisodes: 5, requestId: 'req-series-plan-1' },
  );
  assert.equal(first.episodeCount, 3);
  assert.equal(calls, 2);
  assert.deepEqual(providers, ['antigravity', 'antigravity'], 'must repair on antigravity without calling codex');

  // Replay with same requestId -> 0 extra AI calls
  const replay = await app.planSeries(
    { source: { kind: 'file', value: 'inputs/deep-dive.txt' }, template: 'html-tour-generated', language: 'vi' },
    { maxEpisodes: 5, requestId: 'req-series-plan-1' },
  );
  assert.equal(replay.seriesId, first.seriesId);
  assert.equal(calls, 2);

  // showSeries reads stored plan
  const shown = await app.showSeries(first.seriesId);
  assert.equal(shown.seriesId, first.seriesId);
  assert.equal(shown.episodes.length, 3);
});

test('V29-R: a content series gets targetSeconds from its key points and accepts 55-second episodes', async (t) => {
  const { dir, config } = await setupSeriesProject(t);
  await writeFile(join(dir, 'inputs', 'deep-dive.txt'), facts.join(' '));
  const keyPoints = [5, 2, 3];
  const draft = JSON.parse(makeSeriesDraft(3));
  draft.episodes.forEach((episode, index) => { episode.keyPoints = Array.from({ length: keyPoints[index] }, (_, point) => `Ý ${index + 1}.${point + 1}`); });
  const prompts = [];
  const app = createApp(config, {
    fetch: async (_url, init) => {
      const { prompt } = JSON.parse(init.body);
      prompts.push(prompt);
      const answer = prompt.includes('[SOURCE START]') ? JSON.stringify(draft)
        : prompt.includes('Page phase.') ? tourPage(5) : cameraAnswer({ points: 3, words: 135, seconds: 55 });
      return Response.json({ run_id: `gw-${prompts.length}`, provider: 'antigravity', text: answer });
    },
  });
  const source = { kind: 'file', value: 'inputs/deep-dive.txt' };
  const plan = (options) => app.planSeries({ source, template: 'html-tour-generated', language: 'vi' }, { maxEpisodes: 5, requestId: 'req-v29-r', ...options });
  const planned = await plan({ durationPolicy: 'content' });
  assert.deepEqual(planned.plan.episodes.map(({ targetSeconds }) => targetSeconds), [77, 51, 51]);
  assert.match(prompts[0], /mảng 3–8 ý chính/u);
  assert.equal((await plan({ durationPolicy: 'content' })).seriesId, planned.seriesId);
  assert.equal(prompts.length, 1);
  await assert.rejects(plan({}), { code: 'conflict' });

  const episode = async (episodeIndex, durationPolicy) => {
    let id;
    const result = await app.run({ source, template: 'html-tour-generated', language: 'vi' }, {
      videoSettings: { contentMode: 'short_series', durationPolicy }, seriesId: planned.seriesId, episodeIndex, voiceOnly: true,
      workflowScope: `v29-${durationPolicy}`, onPrepared: (value) => { id = value; },
    }).catch((error) => error);
    return { result, record: (await app.status(id)).generation.durationPolicy };
  };
  for (const index of [1, 3]) {
    const { result, record } = await episode(index, 'content');
    assert.equal(result.state, 'voice_prepared', result.message);
    assert.deepEqual([record.outcome, record.points, record.maxPoints], ['on_target', 3, 3], `episode ${index}`);
    assert.match(prompts.at(-1), new RegExp(`TẬP ${index}/3`, 'u'));
    assert.doesNotMatch(prompts.at(-1), /bắt buộc (?:120|60)–180 giây/u);
    const fixed = await episode(index, 'fixed');
    assert.equal(fixed.result.code, 'duration_out_of_range', `episode ${index}`);
    assert.deepEqual(fixed.record, { policy: 'fixed' });
  }
});

test('V25-C, V25-D & V25-E: episodes 1..3 share sourceKey without dedup collision, enforce per-episode duration gates, and block duplicate episode re-run', async (t) => {
  const { config } = await setupSeriesProject(t);
  let ep2CamCalls = 0;

  const app = createApp(config, {
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.prompt.includes('Short Series')) {
        return Response.json({ run_id: 'gw-plan', provider: 'antigravity', text: makeSeriesDraft(3) }, { status: 200 });
      }
      if (body.prompt.includes('Page phase.')) {
        return Response.json({ run_id: 'gw-page', provider: 'antigravity', text: makeTourHtml(2) }, { status: 200 });
      }
      if (body.prompt.includes('TẬP 2/3')) {
        ep2CamCalls++;
        // First attempt 196s (>180s -> repair), second attempt 150s -> pass
        return Response.json({
          run_id: `gw-ep2-${ep2CamCalls}`,
          provider: 'antigravity',
          text: makeCameraPlan(ep2CamCalls === 1 ? 98 : 75, 'Tập 2/3'),
        }, { status: 200 });
      }
      if (body.prompt.includes('TẬP 3/3')) {
        // Final episode 96s (60..180s -> allowed!)
        return Response.json({
          run_id: 'gw-ep3',
          provider: 'antigravity',
          text: makeCameraPlan(48, 'Tập 3/3'),
        }, { status: 200 });
      }
      // Episode 1: 140s
      return Response.json({
        run_id: 'gw-ep1',
        provider: 'antigravity',
        text: makeCameraPlan(70, 'Tập 1/3'),
      }, { status: 200 });
    },
  });

  const planned = await app.planSeries(
    { source: { kind: 'file', value: 'inputs/deep-dive.txt' }, template: 'html-tour-generated', language: 'vi' },
    { maxEpisodes: 5, requestId: 'req-sp-cde' },
  );

  for (const epIdx of [1, 2, 3]) {
    const res = await app.run({
      source: { kind: 'file', value: 'inputs/deep-dive.txt' },
      template: 'html-tour-generated',
      language: 'vi',
    }, {
      videoSettings: { contentMode: 'short_series' },
      seriesId: planned.seriesId,
      episodeIndex: epIdx,
      commandRequestId: `req-ep-${epIdx}`,
      voiceOnly: true,
    });
    assert.equal(res.state, 'voice_prepared', `Episode ${epIdx} should prepare voice without dedup collision`);
    const stored = await app.status(res.id ?? res.runId);
    assert.equal(stored.generation.series.seriesId, planned.seriesId);
    assert.equal(stored.generation.series.episodeIndex, epIdx);
    assert.equal(stored.generation.series.episodeTotal, 3);
  }
  assert.equal(ep2CamCalls, 2, 'Episode 2 must repair once when >180s');

  // V25-E: re-running episode 2 under a NEW requestId is blocked by episode-scoped dedup
  const dup = await app.run({
    source: { kind: 'file', value: 'inputs/deep-dive.txt' },
    template: 'html-tour-generated',
    language: 'vi',
  }, {
    videoSettings: { contentMode: 'short_series' },
    seriesId: planned.seriesId,
    episodeIndex: 2,
    commandRequestId: 'req-ep-2-duplicate',
    voiceOnly: true,
  });
  assert.equal(dup.skipped, true);
  assert.ok(['dedup_completed', 'dedup_reserved'].includes(dup.reason), `unexpected dedup reason: ${dup.reason}`);
});

test('S36-E: pinned series-plan schema accepts a 45 second episode and rejects 44', async () => {
  const schema = await readFile(new URL('../src/contracts/series-plan.v1.schema.json', import.meta.url));
  assert.equal(createHash('sha256').update(schema).digest('hex'),
    'efe4c0f85368e1fa15e2f698a86754e03f57980cab66fffdb5c75a93fd009110');
  const plan = (targetSeconds) => {
    const draft = JSON.parse(makeSeriesDraft(2));
    draft.episodes[1].targetSeconds = targetSeconds;
    return {
      schemaVersion: 1,
      seriesId: 'ser_s36_boundary_01',
      sourceKey: 'url:https://example.com/cli-guide',
      sourceHash: 'a'.repeat(64),
      templateId: 'html-tour-generated@1.0.0',
      maxEpisodes: 5,
      createdAtUtc: '2026-12-31T00:00:00Z',
      warnings: [],
      ...draft,
    };
  };
  assert.equal(validateSeriesPlan(plan(45)).episodes[1].targetSeconds, 45);
  assert.throws(() => validateSeriesPlan(plan(44)), { code: 'series_plan_invalid', exitCode: 4 });
});
