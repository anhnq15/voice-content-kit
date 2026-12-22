import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createSourceService } from '../src/services/source.mjs';
import { studioProfile } from '../src/services/studio-profiles.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'v19-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, paths: { runsDir: join(root, 'runs') } };
}
const page = (text, statusCode = 200, headers = {}) => Object.assign(Readable.from([Buffer.from(text)]), { statusCode, headers });
const lookupFn = async () => [{ address: '93.184.215.14', family: 4 }];
test('V19-A01 select second RSS entry with unchanged digest, reject changed source without writing', async t => {
  const config = await fixture(t);
  let suffix = 'ABC';
  const source = createSourceService(config, { lookupFn, request: async () => page('<rss><channel>' +
    [1,2,3].map(i => '<item><guid>item-' + i + '</guid><title>Title ' + i + '</title><description>' +
      'item body '.repeat(12) + suffix + '</description></item>').join('') + '</channel></rss>') });
  const input = { kind: 'rss-url', value: 'https://example.com/feed' };
  const { items } = await source.preview(input);
  assert.equal(items.length, 3);
  const selected = { ...input, itemId: items[1].itemId, expectedDigest: items[1].digest };
  suffix = 'DEF';
  await assert.rejects(source.collect(selected), { code: 'source_changed' });
  assert.deepEqual(await readdir(config.root), []);
  suffix = 'ABC';
  const result = await source.collect(selected);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].sourceKey, 'item-2');
  assert.equal((await source.getSnapshot(result.items[0].snapshotId)).provenance.title, 'Title 2');
});
test('V19-A02 private redirect blocked before second connection', async t => {
  let calls = 0;
  const source = createSourceService(await fixture(t), { lookupFn, request: async () => {
    calls++;
    return page('', 302, { location: 'http://127.0.0.1/' });
  } });
  await assert.rejects(source.preview({ kind: 'url', value: 'https://example.com/' }), { code: 'source_blocked' });
  await assert.rejects(source.preview({ kind: 'url', value: 'https://example.com/?token=fixture' }), { code: 'source_blocked' });
  assert.equal(calls, 1);
});
test('V19 immutable profile revisions, idempotent retry, unavailable engine', async t => {
  const config = await fixture(t);
  config.ai = { profileId: 'gw', transport: 'ai-cli-wrapper' };
  config.aiRouting = { candidates: [config.ai] };
  config.env = {};
  config.tts = { profiles: { vi: { pythonBin: process.execPath, engine: 'vieneu', voice: { kind: 'preset' } } } };
  const input = { profileId: 'demo', expectedRevision: 0, patch: { voiceProfile: 'vi' } };
  const opts = { save: true, requestId: 'p1' };
  const result = await studioProfile(config, input, opts);
  assert.equal(result.revision, 1);
  assert.deepEqual(await studioProfile(config, input, opts), result);
  await assert.rejects(studioProfile(config, input, { ...opts, requestId: 'p2' }), { code: 'revision_conflict' });
  config.tts.profiles.vi.pythonBin = '/missing/python';
  const check = await studioProfile(config, { profileId: 'demo', revision: 1 });
  assert.equal(check.errors[0].field, 'engine');
});
test('V19 CLI research preview accepts bounded JSON stdin', async t => {
  const { root } = await fixture(t);
  const path = join(root, 'config.yaml');
  await writeFile(path, 'schemaVersion: 1\n');
  const result = spawnSync(process.execPath, ['src/app/cli.mjs','preview-source','--json','--config',path], {
    input: JSON.stringify({ research: { topic:'AI', category:'weekly' } }), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout);
  assert.equal(JSON.parse(result.stdout).data.selectionMode, 'research');
});

test('V19 checks actual Voice run permission without dispatch, settings remain secret', async t => {
  const { createServer } = await import('node:http');
  const server = createServer((req, res) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/v1/setup/status?workspaceId=demo');
    assert.equal(req.headers.authorization, 'Bearer fixture-v19');
    res.end(JSON.stringify({ schemaVersion: 1, workspaceId: 'demo', permissions: { run: false }, providers: [] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const config = await fixture(t);
  config.ai = { profileId: 'gw', transport: 'ai-cli-wrapper', provider: 'codex', workspaceId: 'demo',
    tokenEnv: 'V19_KEY', baseUrl: 'http://127.0.0.1:' + server.address().port };
  config.aiRouting = { candidates: [config.ai] };
  config.env = { V19_KEY: 'fixture-v19' };
  const result = await studioProfile(config, {}, { checkGateway: true });
  assert.equal(result.checks.runPermission, 'denied');
  assert.equal(result.errors.some(e => e.code === 'run_denied'), true);
  assert.equal(JSON.stringify(result).includes('fixture-v19'), false);
});

test('V19 direct URL selection snapshots the same article only after verification', async t => {
  const config = await fixture(t);
  const source = createSourceService(config, { lookupFn, request: async () =>
    page('<article><h1>Article</h1><p>' + 'body '.repeat(36) + '</p></article>') });
  const input = { kind: 'url', value: 'https://example.com/story' };
  const { items: [article] } = await source.preview(input);
  assert.equal(article.title, 'Article');
  assert.equal(article.ready, true);
  assert.deepEqual(await readdir(config.root), []);
  const result = await source.collect({ ...input, itemId: article.itemId, expectedDigest: article.digest });
  const snapshot = await source.getSnapshot(result.items[0].snapshotId);
  assert.equal(snapshot.sourceKey, input.value);
  assert.match(snapshot.text, /body body/);
});
