import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp, createVoiceUiBridge, loadConfig } from '../src/app/index.mjs';

const configFile = process.argv[2];
if (!configFile) throw new Error('Usage: node scripts/check-m4-slide.mjs MEDIA_CONFIG');
const root = await mkdtemp(join(tmpdir(), 'contentkit-m4-slide-'));
let server;
try {
  const config = await loadConfig(resolve(configFile));
  config.paths = { ...config.paths, templateDirs: [], cacheDir: join(root, 'cache'),
    runsDir: join(root, 'runs'), outputDir: join(root, 'exports') };
  config.ai = { transport: 'ai-cli-wrapper', baseUrl: 'http://127.0.0.1:1',
    workspaceId: 'm4-fixture', provider: 'demo', timeoutSeconds: 30, stream: false };
  const fixture = await readFile(new URL('../fixtures/m0/slide/plan.json', import.meta.url), 'utf8');
  const app = createApp(config, {
    fetch: async () => Response.json({ run_id: 'm4-slide-fixture', provider: 'demo', text: fixture }),
  });
  const events = [];
  let finished;
  const done = new Promise((resolve) => { finished = resolve; });
  let enabled = true;
  const bridge = createVoiceUiBridge({
    app: { run: (...args) => app.run(...args).catch((error) => {
      console.error(error.message);
      throw error;
    }) },
    template: 'editorial-vertical', isEnabled: () => enabled,
    emit(type, data) {
      events.push({ type, data });
      if (type === 'done') finished(data);
    },
  });
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/frame-video' && await bridge.serveVideo(req, res, url)) return;
      res.writeHead(404).end();
    } catch (error) {
      res.destroy(error);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const slug = 'slide/2026/12/04/m4-demo';
  const candidate = { mode: 'slides', slug, eligible: true, source: { kind: 'text', value: 'Tên miền dành riêng cho tài liệu.' } };
  assert.equal(bridge.tryStart(candidate).section, 'pipeline');
  enabled = false;
  assert.equal(bridge.tryStart({ ...candidate, slug: slug + '-after-rollback' }), null);
  const completed = await done;
  assert.equal(completed.code, 0, JSON.stringify(events));
  const runId = events.map(({ data }) => data.line?.match(/\[pipeline\] Run (.+)$/)?.[1]).find(Boolean);
  const video = (await app.status(runId)).video;
  assert.equal(video.state, 'completed');
  assert.equal(video.media.width, 1080);
  assert.equal(video.media.height, 1920);
  assert.equal(video.media.fps, 30);
  const response = await fetch(`http://127.0.0.1:${server.address().port}/frame-video?contentPath=${encodeURIComponent(slug)}`,
    { headers: { Range: 'bytes=0-15' } });
  assert.equal(response.status, 206);
  assert.equal(Buffer.from(await response.arrayBuffer()).subarray(4, 8).toString(), 'ftyp');
  console.log(JSON.stringify(video.media));
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
