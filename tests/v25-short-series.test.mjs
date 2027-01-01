import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { createApp, loadConfig } from '../src/app/index.mjs';
import { fakeWeb } from './support/collector-project.mjs';
import { ATTACK, anyArticle, articleText, link, links, page, saveReport, seriesDraft, topic } from './support/trend-topic.mjs';
import { cameraAnswer, facts, tourPage } from './support/content-plans.mjs';
import { countContentUnits } from '../src/services/content-units.mjs';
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
  const match = /\\[SEC=([0-9.]+)\\]/.exec(text.replace(/[a-j](?=[a-j.]*\\])/g, (letter) => 'abcdefghij'.indexOf(letter)));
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

// ------------------------------------------------ series from a topic ----

const TOPIC = 'ai/open-model';
/** A project with one topic snapshot; `answers` are the series plans of the fake Gateway, the last one repeats. */
async function topicProject(t, { topics = [topic(TOPIC, links('a', 2))], respond = anyArticle, answers = [seriesDraft(1)], other } = {}) {
  const { dir, config } = await setupSeriesProject(t);
  const prompts = [];
  const app = createApp(config, {
    source: fakeWeb({ respond }),
    fetch: async (_url, init) => {
      const { prompt } = JSON.parse(init.body);
      prompts.push(prompt);
      const text = prompt.includes('[SOURCE START]') ? answers[Math.min(prompts.length, answers.length) - 1] : other(prompt);
      return Response.json({ run_id: `gw-${prompts.length}`, provider: 'antigravity', text });
    },
  });
  await saveReport(config, topics);
  const collect = (input) => app.collect({ kind: 'collector', collector: 'trend-topic', trendTopic: topics[0].topicKey, ...input });
  const { items: [{ snapshotId }] } = await collect();
  const source = { kind: 'snapshot', value: snapshotId };
  const plan = (options) => app.planSeries({ source, template: 'html-tour-generated', language: 'vi' }, { maxEpisodes: 5, durationPolicy: 'content', ...options });
  return { dir, config, app, prompts, collect, source, plan };
}
const between = (prompt, from, to) => prompt.slice(prompt.indexOf(from) + from.length, prompt.indexOf(to));
const length = (text) => Array.from(text).length;

test('V33-H: the planner prompt of a security topic holds no attack instruction', async (t) => {
  const { prompts, plan } = await topicProject(t, { topics: [topic('security/login', links('a', 2), {
    summary: `Lỗi đăng nhập. ${ATTACK}`, suggestedAngles: [ATTACK, 'Cách cập nhật'] })] });
  await plan();
  assert.doesNotMatch(prompts[0], /crafted Host header/u);
  assert.ok(prompts[0].includes('Chỉ nêu ảnh hưởng, phiên bản bị ảnh hưởng và cách khắc phục. Không mô tả cách khai thác.'));
  assert.match(prompts[0], /Lỗi đăng nhập\.[\s\S]*Cách cập nhật/u);
});

test('V33-H: a CVE named only in the texts of the topic turns the filter on', async (t) => {
  const cve = 'CVE-2026-10001';
  for (const named of [{ label: `Lỗi ${cve}` }, { summary: `${cve} ở Acme. ${ATTACK}` }, { keywords: [cve] }, { suggestedAngles: [ATTACK, `Cập nhật vì ${cve}`] }]) {
    const { app, source, prompts, plan } = await topicProject(t, { topics: [topic(TOPIC, links('a', 2), {
      summary: `Lỗi đăng nhập. ${ATTACK}`, suggestedAngles: [ATTACK], ...named })] });
    const snapshot = await app.getSnapshot(source.value);
    assert.equal(snapshot.provenance.defensiveOnly, true, JSON.stringify(named));
    assert.doesNotMatch(JSON.stringify(snapshot), /crafted Host header/u);
    await plan();
    assert.doesNotMatch(prompts[0], /crafted Host header/u);
    assert.match(prompts[0], /Không mô tả cách khai thác\./u);
  }
});

test('V33: another topic text under the same request ID is a conflict', async (t) => {
  const { app, config, source, plan } = await topicProject(t);
  await plan({ requestId: 'req-v33-digest' });
  const file = join(config.paths.runsDir, '..', 'snapshots', `${source.value}.json`);
  const snapshot = await app.getSnapshot(source.value);
  await writeFile(file, JSON.stringify({ ...snapshot, topic: { ...snapshot.topic, summary: 'Tóm tắt khác.' } }));
  await assert.rejects(plan({ requestId: 'req-v33-digest' }), { code: 'conflict' });
});

test('V33-I: every article is in the planner prompt, and the topic block stands before the source', async (t) => {
  const { prompts, plan } = await topicProject(t, {
    topics: [topic(TOPIC, links('bài', 6).map((item, index) => link(`https://n${index + 1}.example/`, { title: item.title })), {
      label: 'L'.repeat(120), keywords: Array.from({ length: 12 }, (_, index) => `${index}`.padEnd(60, 'k')), summary: 'Tóm tắt dài. '.repeat(46).trim(),
      suggestedAngles: Array.from({ length: 8 }, (_, index) => `Góc ${index} ${'x'.repeat(100)}`) })],
    respond: (url) => page(`Tiêu đề của ${url.hostname}`, articleText(url.hostname.split('.')[0], 5000)),
  });
  await plan();
  const [prompt] = prompts;
  const text = between(prompt, '[SOURCE START]\n\n', '\n\n[SOURCE END]');
  assert.ok(length(text) <= 9000 && length(text) > 8000, `${length(text)} characters`);
  for (let n = 1; n <= 6; n++) assert.ok(text.includes(`${n}. Tiêu đề của n${n}.example`));
  const start = prompt.indexOf('[TOPIC START]');
  const block = prompt.slice(start, prompt.indexOf('[TOPIC END]') + '[TOPIC END]'.length);
  assert.ok(start > 0 && start < prompt.indexOf('[SOURCE START]'));
  assert.ok(length(block) <= 1500 && length(block) > 1400, `${length(block)} characters`);
  assert.doesNotMatch(block, /Góc 0/u, 'angles go first');
  assert.match(block, /Tóm tắt dài\./u);
});

test('V33-J: the facts of the source limit the number of episodes', async (t) => {
  const nine = facts.slice(0, 9);
  const padding = ' và rồi mọi thứ vẫn tiếp tục như cũ trong nhiều ngày sau đó'.repeat(3);
  const { prompts, plan } = await topicProject(t, {
    respond: (url) => page('tin', `${(url.hostname.startsWith('a1') ? nine.slice(0, 5) : nine.slice(5)).join(' ')}\n\nkhông có gì thêm${padding}.`),
    answers: [seriesDraft(4), seriesDraft(2)],
  });
  const planned = await plan({ requestId: 'req-v33-j' });
  const window = between(prompts[0], '[SOURCE START]\n\n', '\n\n[SOURCE END]');
  assert.equal(countContentUnits({ sourceType: 'article', text: window }), 9);
  assert.match(prompts[0], /số nguyên từ 1 đến 2,/u);
  assert.match(prompts[1], /SỬA BẢN TRƯỚC[\s\S]*episodeCount \(4\) exceeds the 2 episodes/u);
  assert.deepEqual([prompts.length, planned.episodeCount, planned.maxEpisodes, planned.plan.maxEpisodes], [2, 2, 5, 5]);
  assert.equal((await plan({ requestId: 'req-v33-j' })).seriesId, planned.seriesId);
  assert.equal(prompts.length, 2);
});

test('V33-K: two episodes of a topic share its key, and the topic is then used', async (t) => {
  const { app, collect, source, plan } = await topicProject(t, {
    answers: [seriesDraft(2)], other: (prompt) => (prompt.includes('Page phase.') ? makeTourHtml(2) : makeCameraPlan(70, 'Tập')),
  });
  const planned = await plan({ durationPolicy: 'fixed' });
  for (const episodeIndex of [1, 2]) {
    const run = await app.run({ source, template: 'html-tour-generated', language: 'vi' }, {
      videoSettings: { contentMode: 'short_series' }, seriesId: planned.seriesId, episodeIndex, voiceOnly: true,
    });
    assert.equal(run.state, 'voice_prepared', `episode ${episodeIndex}`);
  }
  const db = new DatabaseSync(app.history.dbPath, { readOnly: true });
  const rows = db.prepare('SELECT source_key, dedup_key, run_id FROM run_history ORDER BY created_at').all();
  db.close();
  assert.deepEqual(rows.map(({ source_key: key }) => key), [`trend-topic:${TOPIC}`, `trend-topic:${TOPIC}`]);
  rows.forEach(({ dedup_key: key }, index) => assert.ok(key.includes(`series:${planned.seriesId}:ep${index + 1}`), key));
  assert.equal((await collect({ trendTopic: 'auto', onlyNew: true })).items.length, 1, 'a voice without a video does not count');
  // What the render step records.
  rows.forEach(({ run_id: runId }) => app.history.recordArtifact(runId, `artifact-${runId}`));
  const again = await collect({ trendTopic: 'auto', onlyNew: true });
  assert.deepEqual([again.items, again.reason, again.dropped[0].reason], [[], 'all_topics_used', 'already_used']);
});

test('V33-M: the prompt of a plain article is the one from before the topic block', async (t) => {
  let text = '';
  for (let n = 1; text.length < 20_000; n++) text += `Câu ${n} của bài viết nói về một thay đổi trong bản ${n}.0 của sản phẩm Acme.${n % 5 ? ' ' : '\n\n'}`;
  const { dir, config } = await setupSeriesProject(t);
  await writeFile(join(dir, 'inputs', 'long.txt'), text.slice(0, 20_000));
  for (const [durationPolicy, hash] of [
    ['fixed', '6d1120f64a2ee81165c741c48513ce66f4e455b090840db1eafef6d1a0173aef'],
    ['content', 'd16c1eae5968ea957724bdfd77534534fcb39a26e942eb55c456fffcc1aef66b']]) {
    let prompt;
    const app = createApp(config, { fetch: async (_url, init) => {
      ({ prompt } = JSON.parse(init.body));
      return Response.json({ run_id: 'gw-m', provider: 'antigravity', text: seriesDraft(2) });
    } });
    await app.planSeries({ source: { kind: 'file', value: 'inputs/long.txt' }, template: 'slide-mixed-a@1.0.0' }, { maxEpisodes: 5, durationPolicy });
    assert.equal(createHash('sha256').update(prompt).digest('hex'), hash, durationPolicy);
  }
});
