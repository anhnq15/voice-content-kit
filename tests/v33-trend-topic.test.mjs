import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createHistoryStore } from '../src/app/index.mjs';
import { parseCollectorCliInput, runNewsCollector } from '../src/services/collectors/news-collectors.mjs';
import { TOPIC_GROUPS } from '../src/services/collectors/trend-topic.mjs';
import { contentProfile } from '../src/services/content-profile.mjs';
import { contentFacts, contentSourceType, countContentUnits } from '../src/services/content-units.mjs';
import { formatDigest } from '../src/services/digest.mjs';
import { assemblePrompt } from '../src/services/generation.mjs';
import { resolveTemplate } from '../src/services/template.mjs';
import { collectorProject, fakeClock } from './support/collector-project.mjs';
import { ATTACK, anyArticle, articleText, link, links, page, saveReport, seriesDraft, topic } from './support/trend-topic.mjs';

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const SCOPE = 'studio-source-only';
const NEW = ['--only-new', '--template', 'slide-mixed-a@1.0.0', '--workflow-scope', SCOPE, '--dedup-policy', 'source_only'];
const KEY = 'ai/open-model';
const named = ['--trend-topic', KEY];
const auto = ['--trend-topic', 'auto'];

/** A project, and `collect(flags, requestId)` that goes through the flag parser of the CLI. */
async function project(t, { respond = anyArticle, ...options } = {}) {
  const files = await collectorProject(t, { respond, ...options });
  const collect = async (flags, requestId, extra = {}) => {
    const values = { collector: 'trend-topic' };
    for (let index = 0; index < flags.length; index++) {
      const name = flags[index].slice(2);
      values[name] = name === 'only-new' ? true : flags[++index];
    }
    const { input, normalizedPayload } = await parseCollectorCliInput(values, files.root, files.config);
    return files.app.collect(input, { requestId, payloadOverride: normalizedPayload, ...extra });
  };
  return { ...files, collect };
}

/** A video of the topic, made `daysAgo` days before the clock of the tests. */
async function used(config, topicKey, daysAgo) {
  const history = createHistoryStore(config);
  const runId = `run-${topicKey}-${daysAgo}`;
  history.reserve({ runId, sourceKey: `trend-topic:${topicKey}`, templateId: 'slide-mixed-a', language: 'vi', workflowScope: SCOPE,
    dedupPolicy: 'default', episodeScope: `series:ser_${daysAgo}:ep1` });
  history.updateStatus(runId, 'completed');
  history.recordArtifact(runId, `artifact-${runId}`);
  await setDate(history.dbPath, runId, daysAgo);
}
const setDate = (dbPath, runId, daysAgo) => exec(process.execPath, ['-e', `
  const { DatabaseSync } = require('node:sqlite');
  new DatabaseSync(process.argv[1]).prepare('UPDATE run_history SET created_at = ? WHERE run_id = ?').run(process.argv[2], process.argv[3]);
`, dbPath, new Date(Date.parse('2026-12-31T03:00:00Z') - daysAgo * 86_400_000).toISOString(), runId]);

const reasons = ({ items: [{ provenance }] }) => Object.fromEntries(provenance.links.map(({ url, status, reason }) => [url, reason ?? status]));
const droppedOf = ({ dropped }) => dropped.map(({ reason, topicKey }) => [topicKey, reason]);
const invalid = { code: 'invalid_arguments', exitCode: 2 };

test('V33-A: bad links drop themselves and the rest makes a ready snapshot', async (t) => {
  const { config, app, collect, hits } = await project(t, { respond: (url) => (url.hostname === 'c.example' ? { status: 404 } : anyArticle(url)) });
  const urls = ['https://a.example/x', 'https://b.example/y', 'https://c.example/z', 'https://www.youtube.com/watch?v=1', 'http://127.0.0.1/admin'];
  const { digest } = await saveReport(config, [topic(KEY, urls.map((url) => link(url)), { label: 'Mô hình mở', keywords: ['open model'] })]);
  const result = await collect(named);
  const [item] = result.items;
  assert.deepEqual([item.state, item.sourceKey, item.kind, item.provenance.items.length], ['ready', `trend-topic:${KEY}`, 'text', 2]);
  assert.deepEqual(reasons(result), { [urls[0]]: 'used', [urls[1]]: 'used', [urls[2]]: 'http_404', [urls[3]]: 'no_article', [urls[4]]: 'blocked_address' });
  assert.deepEqual(hits.map(({ hostname }) => hostname), ['a.example', 'b.example', 'c.example']);
  assert.deepEqual(result.topic, { topicKey: KEY, topicGroup: 'ai', label: 'Mô hình mở', trendReportId: 'tr_v33' });
  assert.deepEqual([result.dropped, result.warnings, result.reason], [[], [], undefined]);
  assert.deepEqual(item.provenance.items[0], { title: 'Tin của a.example', canonicalUrl: urls[0], publisher: 'a.example', reader: 'http' });
  assert.deepEqual(item.provenance.trend, { trendReportId: 'tr_v33', reportDigest: digest, score: 50, matchedTopicKeys: [KEY], matchedKeywords: ['open model'] });
  assert.equal(item.provenance.defensiveOnly, false);

  const snapshot = await app.getSnapshot(item.snapshotId);
  assert.deepEqual(snapshot.topic, { topicKey: KEY, topicGroup: 'ai', label: 'Mô hình mở', keywords: ['open model'], summary: 'Tóm tắt của chủ đề.',
    suggestedAngles: ['Góc nhìn người dùng'], trendReportId: 'tr_v33', reportDigest: digest });
  assert.match(snapshot.text, /^# Trend topic: Mô hình mở\n/u);
  assert.equal(snapshot.text.match(/- Published \(UTC\): unknown/gu).length, 2);
  const { prompt } = assemblePrompt(snapshot, await resolveTemplate(fileURLToPath(new URL('../templates/slide-mixed-a/', import.meta.url))), { maxPromptChars: 12_000 }, false);
  assert.doesNotMatch(prompt, /reportDigest|suggestedAngles|matchedTopicKeys|"links"/u);
});

test('V33-A: the results equal the Studio fixtures', async (t) => {
  const fixture = async (name) => JSON.parse(await readFile(new URL(`../fixtures/v1/trend-topic/${name}.json`, import.meta.url)));
  const { config, collect } = await project(t, { respond: (url) => (url.hostname === 'c.example' ? { status: 404 } : anyArticle(url)) });
  await used(config, 'ai/agents', 10);
  await saveReport(config, [topic('ai/agents', links('g', 3), { score: 90 }),
    topic(KEY, ['https://a.example/x', 'https://b.example/y', 'https://c.example/z'].map((url) => link(url)), { label: 'Mô hình mở', keywords: ['open model'] })]);
  const data = await collect([...auto, '--topic-group', 'ai', ...NEW], undefined, { durationPolicy: 'content' });
  data.items[0].snapshotId = 'snap-00000000-0000-4000-8000-000000000033';
  assert.deepEqual({ schemaVersion: 1, requestId: 'req-v33-topic', ok: true, data }, await fixture('collect.trend-topic'));

  await saveReport(config, [topic('ai/agents', links('g', 1))], { trendReportId: 'tr_v33_none', generatedAtUtc: '2026-12-31T01:00:00Z' });
  const none = await collect([...auto, '--topic-group', 'ai']);
  assert.deepEqual({ schemaVersion: 1, requestId: 'req-v33-none', ok: true, data: none }, await fixture('collect.trend-topic.none'));
});

test('V33-B: a topic needs two articles from two hosts', async (t) => {
  let calls = 0;
  const { config, app, collect } = await project(t, { fetch: async () => { calls++; return Response.json({}); } });
  for (const urls of [['https://a.example/1', 'https://www.a.example/2'], ['https://a.example/1', 'https://youtu.be/1'], []]) {
    await saveReport(config, [topic(KEY, urls.length ? urls.map((url) => link(url)) : [{ origin: 'operator', source: 'operator', title: 'Ghi chú', url: null }])]);
    const { items: [item], topic: found } = await collect(named);
    assert.deepEqual([item.state, item.provenance.reasonCode, found.topicKey], ['needs_review', 'insufficient_content', KEY]);
    await assert.rejects(app.run({ source: { kind: 'snapshot', value: item.snapshotId }, template: 'slide-mixed-a', language: 'vi' }, {}), { code: 'snapshot_needs_review' });
  }
  assert.equal(calls, 0);
});

test('V33-C: auto skips a pinned topic with one link and a topic used recently', async (t) => {
  const { config, collect } = await project(t);
  await used(config, 'ai/hot', 10);
  await saveReport(config, [topic('ai/next', links('n', 3), { score: 70 }), topic('ai/hot', links('h', 3), { score: 90 }),
    topic('ai/pinned', links('p', 1), { pinned: true, score: 10 })]);
  const result = await collect([...auto, ...NEW]);
  assert.equal(result.topic.topicKey, 'ai/next');
  assert.deepEqual(result.dropped, [
    { reason: 'insufficient_links', sourceKey: 'trend-topic:ai/pinned', topicKey: 'ai/pinned' },
    { reason: 'already_used', sourceKey: 'trend-topic:ai/hot', topicKey: 'ai/hot' },
  ]);
  assert.equal((await collect(auto)).topic.topicKey, 'ai/hot', 'without --only-new the history is not read');
});

test('V33-C: auto reads at most five topics and writes nothing for a failed one', async (t) => {
  const { config, collect, hits, root } = await project(t, { respond: (url) => (url.hostname.startsWith('good') ? anyArticle(url) : { status: 404 }) });
  const bad = (count) => Array.from({ length: count }, (_, index) => topic(`ai/bad-${index}`, links(`bad${index}x`, 2), { score: 90 }));
  await saveReport(config, [...bad(4), topic('ai/good', links('good', 2))]);
  const fifth = await collect(auto);
  assert.equal(fifth.topic.topicKey, 'ai/good');
  assert.deepEqual(droppedOf(fifth), bad(4).map(({ topicKey }) => [topicKey, 'insufficient_links']));
  assert.equal((await readdir(`${root}/data/snapshots`)).length, 1);
  hits.length = 0;
  await saveReport(config, [...bad(5), topic('ai/good', links('good', 2))]);
  const none = await collect(auto);
  assert.deepEqual([none.topic, none.items, none.reason, hits.length], [null, [], 'no_topic', 10]);
});

test('V33-C: with the content policy auto goes on when an article holds too few facts', async (t) => {
  const plain = `${'một câu không có dữ kiện nào cả. '.repeat(30)}`;
  const { config, collect } = await project(t, { respond: (url) => (url.hostname.startsWith('e') ? page('trống', plain) : anyArticle(url)) });
  await saveReport(config, [topic('ai/empty', links('e', 2), { score: 90 }), topic('ai/full', links('f', 2))]);
  assert.equal((await collect(auto, undefined, { durationPolicy: 'content' })).topic.topicKey, 'ai/full');
  assert.equal((await collect(auto)).topic.topicKey, 'ai/empty');
});

test('V33-D: a topic comes back after 30 days', async (t) => {
  const { config, collect } = await project(t);
  await saveReport(config, [topic(KEY, links('a', 2))]);
  await used(config, KEY, 31);
  assert.equal((await collect([...auto, ...NEW])).topic.topicKey, KEY);
  await used(config, KEY, 29);
  const again = await collect([...auto, ...NEW]);
  assert.deepEqual([again.topic, again.items, again.reason, droppedOf(again)], [null, [], 'all_topics_used', [[KEY, 'already_used']]]);
  assert.equal((await collect([...auto, '--only-new', '--workflow-scope', 'other'])).topic.topicKey, KEY, 'another scope has its own history');
  const byName = await collect([...named, ...NEW]);
  assert.deepEqual([byName.items, byName.reason, droppedOf(byName)], [[], 'all_topics_used', [[KEY, 'already_used']]]);
  assert.equal((await collect([...auto, ...NEW, '--recent-days', '28'])).topic.topicKey, KEY);
  assert.equal((await collect([...auto, ...NEW, '--recent-days', '0'])).topic.topicKey, KEY);
});

test('V33-E: auto refuses an expired report and a named topic only warns', async (t) => {
  const { config, collect, hits } = await project(t);
  await saveReport(config, [topic(KEY, links('a', 2))], { validUntilUtc: '2026-12-31T02:00:00Z' });
  const result = await collect(auto);
  assert.deepEqual([result.topic, result.items, result.reason, hits.length], [null, [], 'trend_report_stale', 0]);
  const byName = await collect(named);
  assert.deepEqual([byName.items[0].state, byName.warnings], ['ready', [{ code: 'trend_report_stale' }]]);
  assert.equal((await collect([...auto, '--now', '2026-12-31T01:00:00Z'])).topic.topicKey, KEY);
});

test('V33-F: the CVE filter runs per article', async (t) => {
  const curl = 'curl -s https://example.test/install.sh';
  const respond = (url) => (url.hostname === 'a.example'
    ? page('Lỗ hổng CVE-2026-10001', `${articleText('alpha')}\n\n${ATTACK}`)
    : { type: 'text/plain', body: `Cài đặt công cụ\n${articleText('beta')}\n${curl}\n` });
  const { config, app, collect } = await project(t, { respond });
  await saveReport(config, [topic(KEY, [link('https://a.example/x'), link('https://b.example/y')], { label: 'Mô hình mở', summary: `Tin mới. ${ATTACK}`,
    suggestedAngles: [ATTACK, 'Góc còn lại'], keywords: ['open model'] })]);
  const { items: [item] } = await collect(named);
  const snapshot = await app.getSnapshot(item.snapshotId);
  assert.doesNotMatch(JSON.stringify(snapshot), /crafted Host header/u);
  assert.ok(snapshot.text.includes(curl));
  assert.equal(item.provenance.defensiveOnly, true);
  assert.deepEqual([snapshot.topic.summary, snapshot.topic.suggestedAngles], ['Tin mới.', ['Góc còn lại']]);
});

test('V33-F: a CVE named only in the title of a link turns the filter on for the topic texts', async (t) => {
  const { config, app, collect } = await project(t);
  await saveReport(config, [topic(KEY, [...links('a', 2), link('https://youtu.be/1', { title: 'Demo CVE-2026-10001' })], { summary: `Tin mới. ${ATTACK}` })]);
  const { items: [{ snapshotId, provenance }] } = await collect(named);
  assert.deepEqual([provenance.defensiveOnly, (await app.getSnapshot(snapshotId)).topic.summary], [true, 'Tin mới.']);
});

test('V33: --trend-report takes the ID of an older report', async (t) => {
  const { config, collect } = await project(t);
  await saveReport(config, [topic(KEY, links('a', 2))]);
  await saveReport(config, [topic(KEY, links('b', 2))], { trendReportId: 'tr_newer', generatedAtUtc: '2026-12-31T02:00:00Z' });
  assert.equal((await collect([...named, '--trend-report', 'tr_v33'])).topic.trendReportId, 'tr_v33');
  await assert.rejects(collect([...named, '--trend-report', 'tr_gone']), { code: 'not_found', exitCode: 3 });
  await assert.rejects(collect([...named, '--trend-report', '../x']), invalid);
});

test('V33-F: an article that the filter empties is too short, and an empty label becomes the key', async (t) => {
  const respond = (url) => (url.hostname === 'a1.example' ? page('Cảnh báo', `${ATTACK} `.repeat(20)) : anyArticle(url));
  const { config, app, collect } = await project(t, { respond });
  await saveReport(config, [topic('security/login', links('a', 3), { label: ATTACK, summary: ATTACK })]);
  const result = await collect(['--trend-topic', 'security/login']);
  assert.equal(reasons(result)['https://a1.example/post'], 'too_short');
  const snapshot = await app.getSnapshot(result.items[0].snapshotId);
  assert.deepEqual([result.topic.label, snapshot.provenance.title, 'summary' in snapshot.topic], ['security/login', 'security/login', false]);
});

const nvdRecord = (cveId, { patch }) => ({ cve: {
  id: cveId, published: '2026-12-30T10:00:00.000', descriptions: [{ lang: 'en', value: `Acme Server ${cveId} lets a remote user read private files of other accounts.` }],
  metrics: { cvssMetricV31: [{ cvssData: { baseScore: 9.8, baseSeverity: 'CRITICAL' } }] },
  references: patch ? [{ url: 'https://vendor.example/advisory/1', tags: ['Patch'] }] : [],
} });

test('V33-G: a link to a CVE record is read from the API, never as a page', async (t) => {
  const records = { 'CVE-2026-10001': nvdRecord('CVE-2026-10001', { patch: true }), 'CVE-2026-10002': nvdRecord('CVE-2026-10002', { patch: false }) };
  const respond = (url) => {
    if (url.hostname !== 'services.nvd.nist.gov') return anyArticle(url);
    const record = records[url.searchParams.get('cveId')];
    return { body: JSON.stringify({ totalResults: Number(Boolean(record)), vulnerabilities: record ? [record] : [] }) };
  };
  const { config, app, collect, hits } = await project(t, { respond });
  const urls = ['https://nvd.nist.gov/vuln/detail/CVE-2026-10001', 'https://www.cve.org/CVERecord?id=CVE-2026-10002', 'https://a.example/x',
    'https://cve.mitre.org/cgi-bin/cvename.cgi?name=CVE-2026-10001', 'https://cve.org/CVERecord?id=CVE-2026-19999'];
  await saveReport(config, [topic('ai/server', urls.map((url) => link(url)))]);
  const result = await collect(['--trend-topic', 'ai/server']);
  assert.deepEqual(reasons(result), { [urls[0]]: 'used', [urls[1]]: 'cve_needs_review', [urls[2]]: 'used', [urls[3]]: 'duplicate_url', [urls[4]]: 'cve_needs_review' });
  assert.deepEqual([...new Set(hits.map(({ hostname }) => hostname))].sort(), ['a.example', 'services.nvd.nist.gov']);
  const { text, provenance } = await app.getSnapshot(result.items[0].snapshotId);
  assert.match(text, /- Severity: CRITICAL \/ CVSS 9\.8/u);
  assert.match(text, /- Published \(UTC\): 2026-12-30T10:00:00\.000Z/u);
  assert.equal(provenance.defensiveOnly, true);
});

test('V33-G: an API that stays down gives the reason of the reader and the other links go on', async (t) => {
  const respond = (url) => (url.hostname === 'services.nvd.nist.gov' ? { status: 503 } : anyArticle(url));
  const { config, collect, clock } = await project(t, { respond });
  const cve = 'https://nvd.nist.gov/vuln/detail/CVE-2026-10001';
  await saveReport(config, [topic('ai/server', [link(cve), ...links('a', 2)])]);
  const result = await collect(['--trend-topic', 'ai/server']);
  assert.deepEqual([result.items[0].state, reasons(result)[cve]], ['ready', 'http_503']);
  assert.ok(clock.now() >= 100_000, 'the retries of NVD were used');
});

test('V33: reading stops after 180 seconds and the articles read so far decide', async (t) => {
  const clock = fakeClock();
  const respond = async (url, signal) => {
    if (url.pathname === '/post' && url.hostname.startsWith('slow')) await clock.sleep(14_000, signal);
    return url.hostname.startsWith('slow') ? { status: 404 } : anyArticle(url);
  };
  const { config, collect, hits } = await project(t, { respond, clock });
  const slow = (index) => topic(`ai/slow-${index}`, links(`slow${index}x`, 10), { score: 90 });
  await saveReport(config, [slow(0), slow(1), slow(2), topic('ai/good', links('good', 2))]);
  const result = await collect(auto);
  assert.deepEqual([result.items, result.reason], [[], 'no_topic']);
  assert.ok(hits.length <= 13, `${hits.length} requests`);
  assert.equal(clock.now(), 180_000);

  const late = fakeClock();
  const second = await project(t, { clock: late, respond: async (url, signal) => {
    if (url.hostname === 'a3.example') await late.sleep(200_000, signal);
    return anyArticle(url);
  }, lookup: async (host) => { if (host === 'a4.example') throw new Error('not reached'); } });
  await saveReport(second.config, [topic(KEY, links('a', 4))]);
  const partial = await second.collect(named);
  assert.equal(partial.items[0].state, 'ready');
  assert.equal(reasons(partial)['https://a3.example/post'], 'timeout');
});

test('V33: cancelling the command stops it at once', async (t) => {
  const abort = new AbortController();
  const { config, collect, hits } = await project(t, { respond: (url) => { abort.abort(new Error('stopped')); return anyArticle(url); } });
  await saveReport(config, [topic(KEY, links('a', 4))]);
  await assert.rejects(collect(named, undefined, { signal: abort.signal }), /stopped/u);
  assert.equal(hits.length, 1);
});

test('V33: articles come first, hosts take turns, and at most six articles are read', async (t) => {
  const { config, collect, hits } = await project(t, {
    respond: (url) => (url.pathname === '/short' ? page('Tin ngắn', articleText('short', 300)) : anyArticle(url)),
    lookup: async (host) => { if (host === 'gone.example') throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }); },
  });
  const signal = (url, source) => ({ origin: 'signal', ref: 'sig_1', source, title: 'Tín hiệu', url });
  await saveReport(config, [topic(KEY, [
    signal('https://s.example/1', 'hackernews'), link('https://a.example/1'), link('https://a.example/2#top'), link('https://a.example/3'),
    link('https://a.example/2?utm_source=x'), signal('https://f.example/1', 'feed-cooccurrence'), link('https://a.example/short'),
  ])]);
  const result = await collect(named);
  assert.deepEqual(hits.map(({ href }) => href), ['https://a.example/1', 'https://f.example/1', 'https://a.example/2', 'https://s.example/1']);
  assert.deepEqual(Object.values(reasons(result)), ['used', 'used', 'used', 'host_limit', 'duplicate_url', 'used', 'host_limit']);

  await saveReport(config, [topic(KEY, [link('https://gone.example/'), link('https://k.example/short'), link('https://www.exploit-db.com/exploits/1'),
    link('https://news.ycombinator.com/item?id=1'), link('https://github.com/trending/python'), link('https://netflix.com/post'), link('https://z.example/1')])]);
  assert.deepEqual(Object.values(reasons(await collect(named))),
    ['http_error', 'too_short', 'exploit_link', 'no_article', 'no_article', 'used', 'used']);

  hits.length = 0;
  await saveReport(config, [topic(KEY, links('m', 9))]);
  const many = await collect(named);
  assert.deepEqual([hits.length, many.items[0].provenance.items.length, many.items[0].provenance.links.length], [6, 6, 6]);
});

test('V33: the final address decides about a redirect', async (t) => {
  const { config, app } = await project(t);
  await saveReport(config, [topic(KEY, [link('https://short.example/1'), link('https://short.example/2'), ...links('a', 1)])]);
  const written = [];
  const finals = { 'https://short.example/1': 'https://m.youtube.com/watch?v=1', 'https://short.example/2': 'https://a1.example/post#part' };
  const result = await runNewsCollector({ kind: 'collector', collector: 'trend-topic', trendTopic: KEY }, {
    config, clock: fakeClock(), classifyHttpError: () => 'http_error', recentRuns: () => [], formatSnapshotItem: app.formatSnapshotItem,
    writeSnapshot: async (snapshot) => written.push(snapshot),
    readArticle: async (url) => ({ state: 'ready', title: 'Bài', text: articleText('x'), reader: 'http', finalUrl: finals[url] ?? url }),
  });
  // a1 is read before the second link of short.example.
  assert.deepEqual(Object.values(reasons(result)), ['no_article', 'duplicate_url', 'used']);
  assert.equal(written.length, 1);
});

test('V33-L: a topic snapshot is a group of articles', () => {
  const bodies = ['alpha', 'beta', 'gamma'].map((name) => `${articleText(name, 1200)}\n\nDoanh thu của ${name} tăng 12% lên 3 triệu USD, với 45.000 khách hàng và kho dữ liệu 7 GB.\n\nReferences\n\nBài khác.`);
  const text = formatDigest({ heading: '# Trend topic: Mô hình mở', items: bodies.map((body, index) => (
    { title: `Bài số ${index + 1} nói về Acme và 5 bản phát hành`, publishedAt: null, facts: [`Source: n${index}.example`, `URL: https://n${index}.example/`], body })) });
  const snapshot = { kind: 'text', collector: 'trend-topic', sourceKey: `trend-topic:${KEY}`, text, provenance: { collector: 'trend-topic', title: 'Mô hình mở', items: bodies.map(() => ({})) } };
  assert.equal(contentSourceType(snapshot), 'article');
  const { kinds, signals } = contentProfile(snapshot);
  assert.deepEqual(kinds, ['news-explainer', 'news-data']);
  assert.ok(signals.words >= 300 && signals.numbers >= 4);
  const counted = contentFacts({ sourceType: 'article', text });
  assert.ok(counted.every((fact) => !/Bài số/u.test(fact)), 'titles do not count');
  assert.equal(countContentUnits({ sourceType: 'article', text }),
    bodies.reduce((sum, body) => sum + countContentUnits({ sourceType: 'article', text: body }), 0) - 2, 'a reference list ends one article only, and the three sentences on revenue are one fact');
  const few = { ...snapshot, text: formatDigest({ heading: '# Trend topic: x', items: [{ title: 'Bài', publishedAt: null, body: 'Không có số liệu.' }] }) };
  assert.deepEqual(contentProfile(few).kinds, ['news-explainer']);
});

test('V33-N: a repeated request returns the stored snapshot after a newer report', async (t) => {
  const { config, collect, hits } = await project(t);
  await saveReport(config, [topic(KEY, links('a', 2))]);
  const first = await collect(named, 'req-v33-n');
  const requests = hits.length;
  await saveReport(config, [topic(KEY, links('b', 2))], { trendReportId: 'tr_newer', generatedAtUtc: '2026-12-31T02:00:00Z' });
  const second = await collect(named, 'req-v33-n');
  assert.deepEqual(second, first);
  assert.equal(hits.length, requests);
  assert.equal((await collect(named)).topic.trendReportId, 'tr_newer');
});

test('V33-P: excluded topics are skipped before any link is read', async (t) => {
  const { config, collect, hits } = await project(t);
  await saveReport(config, [topic('ai/a', links('a', 3), { pinned: true }), topic('ai/b', links('b', 3), { score: 90 }), topic('ai/c', links('c', 3), { score: 70 })]);
  const first = await collect([...auto, '--exclude-topics', 'ai/b,ai/a']);
  assert.equal(first.topic.topicKey, 'ai/c');
  assert.deepEqual(droppedOf(first), [['ai/a', 'excluded'], ['ai/b', 'excluded']]);
  assert.ok(hits.every(({ hostname }) => hostname.startsWith('c')));
  hits.length = 0;
  const all = await collect([...auto, '--exclude-topics', 'ai/a,ai/b,ai/c']);
  await used(config, 'ai/c', 5);
  const mixed = await collect([...auto, '--exclude-topics', 'ai/a,ai/b', ...NEW]);
  for (const result of [all, mixed]) assert.deepEqual([result.topic, result.items, result.reason], [null, [], 'all_topics_excluded']);
  assert.deepEqual(droppedOf(mixed).at(-1), ['ai/c', 'already_used']);
  assert.equal(hits.length, 0);

  // A topic without enough links does not make the sources used up or excluded.
  await saveReport(config, [topic('ai/a', links('a', 1))]);
  assert.equal((await collect([...auto, '--exclude-topics', 'ai/a'])).reason, 'no_topic');
  assert.equal((await collect([...auto, '--topic-group', 'tech'])).reason, 'no_topic');
});

test('V33-Q: the order of excluded topics does not matter and another set is a conflict', async (t) => {
  const { config, collect, hits } = await project(t);
  await saveReport(config, [topic(KEY, links('a', 2))]);
  const first = await collect([...auto, '--exclude-topics', 'ai/a,ai/b'], 'req-v33-q');
  const requests = hits.length;
  assert.deepEqual(await collect([...auto, '--exclude-topics', 'ai/b,ai/a,ai/b'], 'req-v33-q'), first);
  assert.equal(hits.length, requests);
  await assert.rejects(collect([...auto, '--exclude-topics', 'ai/a'], 'req-v33-q'), { code: 'conflict' });
});

test('V33-R: a bad exclusion list is refused and an unknown key is ignored', async (t) => {
  const { config, collect } = await project(t);
  await saveReport(config, [topic(KEY, links('a', 2))]);
  const keys = (count) => Array.from({ length: count }, (_, index) => `ai/t${index}`).join(',');
  for (const flags of [[...named, '--exclude-topics', 'ai/a'], [...auto, '--exclude-topics', ''], [...auto, '--exclude-topics', 'sports/x'],
    [...auto, '--exclude-topics', keys(51)], [...auto, '--exclude-topics', 'ai/a,']]) await assert.rejects(collect(flags), invalid);
  const result = await collect([...auto, '--exclude-topics', keys(50)]);
  assert.deepEqual([result.topic.topicKey, result.dropped], [KEY, []]);
});

test('V33-O: V33-P: V33-R: flags, errors and exit codes through the real CLI', async (t) => {
  const { config, configPath, root, env } = await project(t);
  const cli = async (...args) => {
    const { stdout, code = 0 } = await exec(process.execPath, [cliPath, ...args, '--config', configPath, '--json'],
      { cwd: root, env: { ...process.env, ...env } }).catch((error) => error);
    return { code, ...JSON.parse(stdout) };
  };
  const collect = (...args) => cli('collect', '--collector', 'trend-topic', ...args);
  const missing = await collect(...named);
  assert.deepEqual([missing.code, missing.error.code], [3, 'not_found']);
  await saveReport(config, [topic('ai/a', links('a', 3))]);
  const unknown = await collect(...named);
  assert.deepEqual([unknown.code, unknown.error.code, unknown.error.message, unknown.error.retryable],
    [3, 'not_found', `Trend topic ${KEY} not found in report tr_v33`, false]);
  for (const args of [[], [...auto, '--topic-group', 'sports'], [...auto, '--limit', '3'], [...named, '--topic-group', 'ai'],
    [...auto, '--feeds', 'https://f.example/rss'], [...auto, '--sort-order', 'trend_score'], [...auto, '--period', 'auto'],
    [...auto, '--window-hours', '24'], [...auto, '--overrides', 'x.json'], [...auto, '--recent-days', '5'], [...auto, '--only-new', '--recent-days', '91'],
    [...named, '--exclude-topics', 'ai/a'], [...auto, '--exclude-topics', ''], [...auto, '--exclude-topics', 'sports/x'],
    [...auto, '--exclude-topics', Array.from({ length: 51 }, (_, index) => `ai/t${index}`).join(',')]]) {
    const { code, error } = await collect(...args);
    assert.deepEqual([code, error?.code], [2, 'invalid_arguments'], args.join(' '));
  }
  for (const collector of ['weekly', 'github-trending']) {
    const other = await cli('collect', '--collector', collector, ...auto);
    assert.deepEqual([other.code, other.error.code], [2, 'invalid_arguments'], collector);
  }
  const now = ['--now', '2026-12-31T03:00:00Z'];
  const excluded = await collect(...auto, '--exclude-topics', 'ai/a', ...NEW, ...now, '--topic-group', 'ai', '--duration-policy', 'content', '--request-id', 'req-v33-cli');
  assert.deepEqual([excluded.code, excluded.data.reason, excluded.data.items], [0, 'all_topics_excluded', []]);
  assert.equal((await cli('ai-profiles')).data.supportsTrendTopicSeries, true);
  assert.deepEqual(TOPIC_GROUPS, JSON.parse(await readFile(new URL('../src/contracts/trend-report.v1.schema.json', import.meta.url))).$defs.topicGroup.enum);
});

test('V33: series plan makes a series from a topic snapshot through the real CLI, and a repeat needs no AI', async (t) => {
  const prompts = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method !== 'POST' || req.url !== '/v1/runs') return res.writeHead(404, { 'content-type': 'application/json' }).end('{"detail":"Not found"}');
    prompts.push(JSON.parse(body).prompt);
    return res.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ run_id: 'gw-v33', provider: 'codex', text: seriesDraft(2) }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const { config, configPath, root, env, collect } = await project(t, { settings: { ai: { active: 'main', profiles: { main: {
    transport: 'ai-cli-wrapper', baseUrl: `http://127.0.0.1:${server.address().port}`, workspaceId: 'v33', provider: 'codex', tokenEnv: 'TEST_TOKEN', stream: false,
  } } } } });
  await saveReport(config, [topic(KEY, links('a', 3))]);
  const { items: [{ snapshotId }] } = await collect(named);
  const plan = async () => {
    const { stdout, code = 0 } = await exec(process.execPath, [cliPath, 'series', 'plan', '--template', 'slide-mixed-a@1.0.0', '--snapshot-id', snapshotId,
      '--max-episodes', '4', '--duration-policy', 'content', '--json', '--request-id', 'req-v33-series', '--config', configPath],
    { cwd: root, env: { ...process.env, ...env } }).catch((error) => error);
    return { code, ...JSON.parse(stdout) };
  };
  const first = await plan();
  assert.deepEqual([first.code, first.ok, first.data?.episodeCount, first.data?.sourceKey], [0, true, 2, `trend-topic:${KEY}`], JSON.stringify(first.error));
  assert.match(prompts[0], /\[TOPIC START\][\s\S]+\[TOPIC END\]\n\n\[SOURCE START\]/u);
  assert.deepEqual((await plan()).data, first.data);
  assert.equal(prompts.length, 1);
});
