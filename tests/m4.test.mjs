import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createVoiceUiBridge, readLegacyContent, resolveLegacyFrameTemplate } from '../src/app/index.mjs';

test('legacy content reads the requested mode and language under the configured root', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'm4-content-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const request = { mode: 'tour', date: '2026/12/04', slug: 'Đồ họa', language: 'en' };
  const relative = 'html/2026/12/04/Đồ họa';
  const leaf = join(root, relative);
  await mkdir(leaf, { recursive: true });
  await writeFile(join(leaf, 'html-tour.en.config.json'), '{"camera":{"bbox":[1,2,3,4]}}');
  await writeFile(join(leaf, 'title.en.tour.md'), 'English title\r\n#One Two\r\nDescription\r\n');
  await writeFile(join(leaf, 'title.tour.md'), 'Tiêu đề\n\nMô tả\n');
  const output = await readLegacyContent(root, request);
  assert.deepEqual(output.plan.camera.bbox, [1, 2, 3, 4]);
  assert.deepEqual(output.metadata, { title: 'English title', hashtags: ['#One', '#Two'], description: 'Description' });
  assert.equal(output.artifacts.title, relative + '/title.en.tour.md');
  assert.equal((await readLegacyContent(root, { ...request, language: 'vi' })).metadata.title, 'Tiêu đề');
  await assert.rejects(readLegacyContent(root, { ...request, date: '2026/02/30' }), /date/);
  await symlink('/etc/passwd', join(leaf, 'audio.en.tour.wav'));
  await assert.rejects(readLegacyContent(root, request), /regular legacy artifact/);
});

test('Voice UI bridge replays legacy SSE, retains accepted engine on rollback and serves Slide MP4', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'm4-ui-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'preview.mp4');
  await writeFile(output, 'test-preview');
  const events = [];
  const jobs = new Map();
  let enabled = false;
  const bridge = createVoiceUiBridge({
    app: { run: ({ source }, { signal, onVideoStage }) => new Promise((resolve, reject) => {
      onVideoStage(source.value === 'second' ? 'captions' : 'voice');
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      jobs.set(source.value, { resolve, reject });
    }) },
    isEnabled: () => enabled, template: 'editorial-vertical',
    emit: (type, data) => events.push({ type, data }),
  });
  const legacyResult = async (kind) => {
    const sse = await readFile(new URL(`../fixtures/m0/voice-ui/slide-${kind}.sse`, import.meta.url), 'utf8');
    return JSON.parse(sse.split('\n').find((line) => line.includes('PIPELINE_RESULT')).slice(6));
  };
  const studio = await legacyResult('studio');
  const mp4 = await legacyResult('mp4');
  const legacyCalls = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (req.method === 'POST' && url.pathname === '/pipeline') {
        const parts = [];
        for await (const part of req) parts.push(part);
        const input = JSON.parse(Buffer.concat(parts));
        const accepted = bridge.tryStart(input);
        if (!accepted) {
          legacyCalls.push(input.slug);
          events.push({ type: 'log', data: studio });
        }
        res.end(JSON.stringify(accepted ?? { started: true, engine: 'legacy' }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/stop') {
        res.end(JSON.stringify({ stopped: bridge.stop(url.searchParams.get('section')) }));
        return;
      }
      if (req.method === 'POST' && ['/ai', '/run/gen-frame-config', '/batch/voice'].includes(url.pathname)) {
        legacyCalls.push(url.pathname);
        res.end(JSON.stringify({ started: true, engine: 'legacy' }));
        return;
      }
      if (url.pathname === '/logs') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('retry: 2000\n\n' + events.map(({ type, data }) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`).join(''));
        return;
      }
      if (url.pathname === '/frame-video' && await bridge.serveVideo(req, res, url)) return;
      res.writeHead(404).end();
    } catch (error) {
      res.destroy(error);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const slug = 'slides/2026/12/03/m0-domain';
  const post = async (path, body) => (await fetch(origin + path, { method: 'POST', body: body && JSON.stringify(body) })).json();
  const input = { mode: 'slides', eligible: true, slug, source: { kind: 'text', value: 'first' } };
  assert.equal((await post('/pipeline', input)).engine, 'legacy');
  enabled = true;
  assert.equal((await post('/pipeline', input)).section, 'pipeline');
  await post('/pipeline', { ...input, slug: slug + '-two', source: { kind: 'text', value: 'second' } });
  assert.equal(bridge.running(), 2);
  await post('/pipeline', { ...input, mode: 'frame', slug: slug + '-frame' });
  await post('/ai');
  await post('/run/gen-frame-config');
  await post('/batch/voice');
  enabled = false;
  assert.deepEqual(await post('/stop?section=voice'), { stopped: 0 });
  assert.equal((await post('/pipeline', { ...input, slug: slug + '-new' })).engine, 'legacy');
  jobs.get('first').resolve({ video: { state: 'completed', output } });
  while (bridge.running() === 2) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await post('/stop?section=pipeline'), { stopped: 1 });
  while (bridge.running()) await new Promise((resolve) => setImmediate(resolve));
  const sse = await (await fetch(origin + '/logs')).text();
  assert.equal(await (await fetch(origin + '/logs')).text(), sse);
  assert(sse.includes(JSON.stringify(studio)));
  const results = events.filter(({ data }) => data.line?.includes('PIPELINE_RESULT')).map(({ data }) =>
    JSON.parse(data.line.split('PIPELINE_RESULT ')[1]));
  const expected = JSON.parse(mp4.line.split('PIPELINE_RESULT ')[1]);
  assert.deepEqual(results.find((result) => result.slug === slug && result.video), {
    ...expected, video: '/frame-video?contentPath=' + encodeURIComponent(slug),
  });
  assert(results.some((result) => result.slug.endsWith('-two') && result.failedStage === 'word-sync' && !result.ok));
  assert.deepEqual(legacyCalls, [slug, slug + '-frame', '/ai', '/run/gen-frame-config', '/batch/voice', slug + '-new']);
  const video = await fetch(origin + '/frame-video?contentPath=' + encodeURIComponent(slug) + '&download=1', {
    headers: { Range: 'bytes=-7' },
  });
  assert.equal(video.status, 206);
  assert.equal(video.headers.get('content-disposition'), 'attachment; filename="m0-domain-vi.mp4"');
  assert.equal(await video.text(), 'preview');
  const arbitrary = await fetch(origin + '/frame-video?contentPath=' + encodeURIComponent(output));
  assert.equal(arbitrary.status, 404);
});

test('Frame pack snapshot retains assetTemplate and template-specific settings', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'm4-frame-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ordinary = join(root, 'm0-domain-card');
  const special = join(root, 'frame-ads-chibi');
  await mkdir(join(ordinary, 'assets'), { recursive: true });
  await mkdir(special);
  const manifest = JSON.parse(await readFile(new URL('../fixtures/m0/frame/template.json', import.meta.url)));
  const html = await readFile(new URL('../fixtures/m0/frame/index.html', import.meta.url));
  await writeFile(join(ordinary, 'template.json'), JSON.stringify(manifest));
  await writeFile(join(ordinary, 'index.html'), html);
  await writeFile(join(ordinary, 'assets', 'brand.css'), 'main { color: white; }');
  const variant = { ...manifest, id: 'frame-ads-chibi', assetTemplate: manifest.id,
    readabilityContract: { type: 'split-panel-readability' } };
  await writeFile(join(special, 'template.json'), JSON.stringify(variant));
  await writeFile(join(special, 'index.html'), html);
  const snapshot = await resolveLegacyFrameTemplate(root, variant.id);
  assert.equal(snapshot.assetTemplate, manifest.id);
  assert.equal(snapshot.endVideo, null);
  assert.equal((await resolveLegacyFrameTemplate(root, manifest.id)).endVideo, 'end-video.mp4');
  assert.deepEqual(snapshot.manifest.readabilityContract, variant.readabilityContract);
  assert.deepEqual(snapshot.files.get(snapshot.entry), html);
  assert(snapshot.files.has('.frame/m0-domain-card/template.json'));
  await writeFile(join(ordinary, 'assets', 'brand.css'), 'main { color: black; }');
  assert.notEqual((await resolveLegacyFrameTemplate(root, variant.id)).hash, snapshot.hash);
  assert.equal(snapshot.files.get('assets/brand.css').toString(), 'main { color: white; }');
  const remoteScript = 'https://example.invalid/vendor.js';
  await writeFile(join(special, 'index.html'), `<script src="${remoteScript}"></script>`);
  await assert.rejects(resolveLegacyFrameTemplate(root, variant.id), /requires a bundled asset/);
  await writeFile(join(ordinary, 'assets', 'vendor.js'), 'document.body.dataset.loaded = "yes"');
  const offline = await resolveLegacyFrameTemplate(root, variant.id, { vendor: { [remoteScript]: 'assets/vendor.js' } });
  assert.match(offline.files.get(offline.entry).toString(), /src="assets\/vendor.js"/);
  await symlink('/etc/passwd', join(ordinary, 'assets', 'leak.json'));
  await assert.rejects(resolveLegacyFrameTemplate(root, variant.id), /Symlink leaves its root/);
});
