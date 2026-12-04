import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createSchedulerExporter, readLegacyContent, resolveTemplate } from '../src/app/index.mjs';
import { createArtifactService } from '../src/services/artifacts.mjs';
import { json } from '../src/services/files.mjs';
import { hashFile, keyFor } from '../src/services/media/store.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const baseline = resolve(root, process.env.M0_VIDEO_BASELINE ?? '../create-video-from-md/my-ai-news-video');
const legacy = (path) => import(pathToFileURL(join(baseline, path)));
const runCommand = promisify(execFile);
const { CONTENT_TYPE_DIRS } = await legacy('src/voice/contents.mjs');
const { JobStore } = await legacy('src/voice/scheduler/job-store.mjs');
const { suggestSchedule, SCHEDULE_TIMEZONE } = await legacy('src/voice/scheduler/native-schedule.mjs');
const { buildJobsFromRequest, executeBatch, validateScheduleRequest } =
  await legacy('src/voice/scheduler/scheduler-core.mjs');
const { schedulerVideoMetadataLookup, findSchedulerTitleFile, loadSchedulerVideoMetadata } =
  await legacy('src/voice/scheduler-publish-metadata.mjs');

function findTitle({ contentsDir, videoName, videoModifiedAt }, onCandidate) {
  const { slugCandidates, contentTypes, titleFileNames } = schedulerVideoMetadataLookup(videoName);
  for (const slug of slugCandidates) {
    for (const contentType of contentTypes) {
      const typePath = join(contentsDir, CONTENT_TYPE_DIRS[contentType]);
      const title = findSchedulerTitleFile({ typePath, slug, titleFileNames, videoModifiedAt });
      if (title) {
        onCandidate?.(title, videoModifiedAt);
        return title;
      }
    }
  }
  return null;
}

const worker = process.argv[2] === '--worker';
if (worker) {
  const [, , , directory, runId, date, action] = process.argv;
  const exporter = fixtureExporter(directory, {
    onCandidate: (title, cutoff) => {
      if (action === 'kill' && cutoff < 8_640_000_000_000_000) {
        // The title exists and passed the exact lookup. The MP4 is still staged.
        assert(title.endsWith('title.md'));
        process.kill(process.pid, 'SIGKILL');
      }
    },
  });
  console.log(JSON.stringify(await exporter(runId, { slug: 'same-topic', date })));
} else {
  await check();
}

function fixtureExporter(directory, options = {}) {
  const jobs = new JobStore({ root: directory });
  return createSchedulerExporter({
    runsDir: join(directory, 'runs'),
    workspace: { id: 'm4-fixture', root: directory, isEnabled: options.enabled ?? (() => true) },
    scheduler: { findTitle: (args) => findTitle(args, options.onCandidate), loadJobs: () => jobs.load() },
  });
}

async function check() {
  const fixture = await realpath(await mkdtemp(join(tmpdir(), 'm4-scheduler-')));
  let server;
  try {
    const now = Date.now();
    const runs = createArtifactService(join(fixture, 'runs'));
    const template = await resolveTemplate(join(root, 'fixtures/m0/slide'));
    const plan = JSON.parse(await readFile(join(root, 'fixtures/m0/slide/plan.json')));
    const testMp4 = join(fixture, 'input.mp4');
    await runCommand('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=d=0.4:s=160x288',
      '-f', 'lavfi', '-i', 'sine=frequency=400:duration=0.4', '-c:v', 'libx264', '-c:a', 'aac', testMp4]);
    const videoHash = await hashFile(testMp4);
    async function commitFixtureVideo(title) {
      const id = await runs.prepare({ text: title }, template, { ai: {}, generation: {} });
      const run = await runs.load(id);
      const attempt = { id: randomUUID(), startedAt: new Date().toISOString(), state: 'completed',
        promptChars: 0, promptBytes: 0, omittedSourceChars: 0 };
      run.attempts.push(attempt);
      run.artifacts = await runs.commit(run, attempt, { ...plan, metadata: { ...plan.metadata, title } });
      const key = keyFor(['m4-render', videoHash]);
      const dir = join(runs.runPath(id), 'media', 'render-' + key);
      const render = { key, dir, hashes: { 'video.mp4': videoHash } };
      await mkdir(dir, { recursive: true });
      await copyFile(testMp4, join(dir, 'video.mp4'));
      await writeFile(join(dir, 'commit.json'), json({ key, hashes: render.hashes }));
      run.state = 'completed';
      run.video = { state: 'completed', settings: {}, sha256: videoHash, checkpoints: { render } };
      await runs.save(run);
      return run;
    }
    const older = await commitFixtureVideo('Tiêu đề cũ');
    const newer = await commitFixtureVideo('Tiêu đề mới');
    const blocked = await commitFixtureVideo('Đã có lịch');
    const jobs = new JobStore({ root: fixture });
    const out = join(fixture, 'out');
    const contents = join(fixture, 'public', 'contents');
    const registry = join(fixture, '.contentkit-export');
    const oldVideo = { name: 'same-topic-en.mp4', modifiedAt: now - 10_000 };
    await mkdir(out);
    const enTitle = join(contents, 'slide', '2026/12/01/same-topic/title.en.md');
    await mkdir(dirname(enTitle), { recursive: true });
    await writeFile(enTitle, 'English publication\n#Example\nEnglish description\n');
    await utimes(enTitle, new Date(now - 6000), new Date(now - 6000));
    await copyFile(testMp4, join(out, oldVideo.name));
    await utimes(join(out, oldVideo.name), new Date(now - 5000), new Date(now - 5000));
    const beforeJobs = [
      { id: 'existing-en', videoName: oldVideo.name, videoModifiedAt: (await stat(join(out, oldVideo.name))).mtimeMs,
        platform: 'youtube', status: 'uncertain', scheduledTime: now + 60_000, createdAt: now },
      { id: 'missing-vi', videoName: 'same-topic-' + keyFor(['contentkit-export/v1', videoHash,
        blocked.artifacts['metadata.json']]).slice(0, 16) + '-vi.mp4', platform: 'threads',
      status: 'scheduled', scheduledTime: now + 120_000, createdAt: now },
    ];
    await jobs.save(beforeJobs);
    const enumerate = async () => Promise.all((await readdir(out, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith('.mp4')).map(async ({ name }) =>
        ({ name, modifiedAt: (await stat(join(out, name))).mtimeMs })));
    const suggest = async () => Object.fromEntries(suggestSchedule(await enumerate(), await jobs.loadForSuggestions(), now));
    assert.deepEqual(await suggest(), {});
    assert.equal((await readLegacyContent(contents, { mode: 'slides', date: '2026/12/01',
      slug: 'same-topic', language: 'en' })).metadata.title, 'English publication');

    const firstDate = '2026/12/02';
    const secondDate = '2026/12/03';
    const workerArgs = (run, date, action) => [fileURLToPath(import.meta.url), '--worker', fixture, run.id, date, action];
    const child = spawn(process.execPath, workerArgs(older, firstDate, 'kill'), { stdio: ['ignore', 'ignore', 'inherit'] });
    assert.deepEqual(await once(child, 'exit'), [null, 'SIGKILL']);
    assert.deepEqual(await suggest(), {});
    const [a, b] = await Promise.all(['one', 'two'].map(async (action) =>
      JSON.parse((await runCommand(process.execPath, workerArgs(older, firstDate, action))).stdout)));
    assert.deepEqual(a, b);
    const exporter = fixtureExporter(fixture);
    const second = await exporter(newer.id, { slug: 'same-topic', date: secondDate });
    assert.notEqual(a.basename, second.basename);
    assert.equal(await hashFile(a.video), videoHash);
    assert.equal(await hashFile(second.video), videoHash);
    const receiptPath = join(registry, a.artifactId + '.json');
    const receipt = JSON.parse(await readFile(receiptPath));
    await writeFile(receiptPath, json({ ...receipt, state: 'reserved' }));
    assert.deepEqual(await exporter(older.id, { slug: 'different', date: secondDate }), a);
    assert.equal((await stat(a.video)).mtimeMs, a.mtimeMs);
    assert.equal(JSON.parse(await readFile(receiptPath)).state, 'committed');
    await assert.rejects(exporter(blocked.id, { slug: 'same-topic', date: secondDate }), /existing export or job/);
    const suggested = await suggest();
    assert.deepEqual(new Set(Object.keys(suggested)), new Set([a.basename, second.basename]));

    const platforms = ['instagram', 'threads', 'youtube', 'tiktok'];
    const requests = [];
    const uploads = [];
    const registryStub = Object.fromEntries(platforms.map((platform) => [platform, {
      isExpired: () => false,
      upload: async (payload) => {
        uploads.push({ platform, ...payload });
        return { postId: 'fixture-' + randomUUID() };
      },
    }]));
    server = createServer(async (req, res) => {
      const send = (data, code = 200) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
      try {
        const videos = await enumerate();
        if (req.url === '/scheduler/suggestions') return send({ suggestions: await suggest(), timezone: SCHEDULE_TIMEZONE });
        if (req.url === '/scheduler/platforms') return send(platforms.map((platform) => ({ platform, connected: true, authMethod: 'browser' })));
        if (req.url === '/scheduler/videos') {
          return send(videos.map(({ name, modifiedAt }) => ({ name, metadata: loadSchedulerVideoMetadata({
            videoName: name,
            findArtifact: ({ contentType, slug, titleFileNames }) => {
              const file = findSchedulerTitleFile({ typePath: join(contents, CONTENT_TYPE_DIRS[contentType]),
                slug, titleFileNames, videoModifiedAt: modifiedAt });
              return file ? readFileSync(file, 'utf8') : null;
            },
          }) })));
        }
        if (req.url === '/schedule' && req.method === 'POST') {
          const parts = [];
          for await (const part of req) parts.push(part);
          const request = JSON.parse(Buffer.concat(parts));
          requests.push(request);
          const validation = validateScheduleRequest(request, now, videos.map(({ name }) => name), platforms);
          if (!validation.ok) return send(validation, 400);
          const video = videos.find(({ name }) => name === request.videoName);
          const pending = buildJobsFromRequest(request, now, randomUUID).map((job) =>
            ({ ...job, videoModifiedAt: video.modifiedAt, nativeSchedule: true }));
          const completed = await executeBatch(pending, registryStub, () => ({ meta: { authMethod: 'browser' } }), now, {
            resolveVideoPath: (job) => join(out, job.videoName),
          });
          assert(completed.every((job) => job.status === 'succeeded'));
          await jobs.save([...(await jobs.load()), ...pending]);
          return send({ jobs: pending });
        }
        send({ error: 'Unknown fixture route' }, 404);
      } catch (error) {
        send({ error: error.message }, 500);
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const env = { ...process.env, VOICE_UI_PORT: String(server.address().port) };
    await runCommand(process.execPath, [join(baseline, 'scripts/schedule-suggested-videos.mjs')], { env });
    assert.equal(requests.length, 2);
    assert.equal(uploads.length, 8);
    for (const [item, title] of [[a, 'Tiêu đề cũ'], [second, 'Tiêu đề mới']]) {
      const request = requests.find(({ videoName }) => videoName === item.basename);
      assert.equal(request.postNow, false);
      for (const platform of platforms) {
        const received = uploads.find((upload) => upload.platform === platform && upload.videoPath === item.video);
        assert.equal(received.publishAt, request.scheduledTime);
        assert.equal(received.metadata.title, title);
        assert.deepEqual(received.metadata.hashtags, plan.metadata.hashtags);
      }
    }

    await assert.rejects(fixtureExporter(fixture, { enabled: () => false })(older.id, { date: firstDate }), /disabled/);
    assert.deepEqual(await exporter(older.id, { date: firstDate }), a);
    assert.equal((await stat(a.video)).mtimeMs, a.mtimeMs);
    assert.deepEqual(await suggest(), {});
    assert.deepEqual((await jobs.load()).slice(0, 2).map(({ id, status }) => ({ id, status })),
      beforeJobs.map(({ id, status }) => ({ id, status })));
    assert.equal(findTitle({ contentsDir: contents, videoName: oldVideo.name, videoModifiedAt: oldVideo.modifiedAt }), null);
    assert.equal(findTitle({ contentsDir: contents, videoName: oldVideo.name, videoModifiedAt: Date.now() }), enTitle);
    await writeFile(a.title, 'Wrong title\n');
    await assert.rejects(exporter(older.id, { date: firstDate }), /metadata conflicts/);
    console.log('M4 scheduler fixture passed. Two MP4s, retained legacy jobs, eight fake native publisher calls.');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await rm(fixture, { recursive: true, force: true });
  }
}
