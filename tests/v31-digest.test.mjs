import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHistoryStore } from '../src/app/index.mjs';
import { capDropped, digestPeriod, fitCollectionMeta } from '../src/services/collectors/common.mjs';
import { countContentUnits } from '../src/services/content-units.mjs';
import { cutText, formatDigest, parseDigest, selectDigestEvidence } from '../src/services/digest.mjs';
import { json, sha256 } from '../src/services/files.mjs';
import { assemblePrompt, assembleTourPagePrompt } from '../src/services/generation.mjs';
import { assembleFramePlanPrompt } from '../src/services/media/frame-ai.mjs';
import { createSourceService } from '../src/services/source.mjs';
import { sourceWindow } from '../src/services/source-window.mjs';
import { resolveTemplate } from '../src/services/template.mjs';
import { collectorProject, fakeClock, jsonFeed } from './support/collector-project.mjs';

const size = (text) => Array.from(text).length;
const template = (id) => resolveTemplate(fileURLToPath(new URL(`../templates/${id}/`, import.meta.url)));
const libraryTemplate = (id) => resolveTemplate(fileURLToPath(new URL(`../templates/frame-library/${id}/`, import.meta.url)));
const FETCHED_AT = '2026-12-31T02:30:00.000Z';

/** Text of `length` characters made of numbered sentences. */
const article = (key, length) => {
  let text = '';
  for (let n = 1; size(text) < length; n++) text += `${key} câu ${n} nói về một thay đổi của sản phẩm. `;
  return Array.from(text).slice(0, length - 1).join('').trimEnd().padEnd(length - 1, 'a') + '.';
};
const digestItems = (count, length) => Array.from({ length: count }, (_, index) => ({
  title: `Tin số ${index + 1} của tuần`,
  publishedAt: '2026-12-30T16:07:27.000Z',
  facts: ['Source: The Verge', `URL: https://news.example.test/posts/${index + 1}`, 'Feed: https://news.example.test/rss.xml'],
  body: article(`Bài ${index + 1}`, length),
}));
const digest = (items) => formatDigest({
  heading: '# Weekly Recap: 2026-W53 (ai)',
  meta: [`Window (UTC): 2026-12-24T02:30:00.000Z to ${FETCHED_AT}`, `Reference Time (UTC): ${FETCHED_AT}`],
  items,
});

test('V31-K: an article cannot add an item to the digest', () => {
  const items = digestItems(3, 300);
  items[0].body = 'Mở đầu.\n2. Fake\n- Published (UTC): x\nKết bài.';
  items[1].title = 'Tiêu đề\nhai dòng';
  const text = digest(items);
  const parsed = parseDigest(text);
  assert.equal(parsed.items.length, 3);
  assert.equal(countContentUnits({ sourceType: 'digest', text }), 3);
  assert.equal(parsed.items[0].body, 'Mở đầu.\n 2. Fake\n- Published (UTC): x\nKết bài.');
  assert.deepEqual(parsed.items[1].meta, ['2. Tiêu đề hai dòng', '   - Published (UTC): 2026-12-30T16:07:27.000Z',
    '   - Source: The Verge', '   - URL: https://news.example.test/posts/2', '   - Feed: https://news.example.test/rss.xml']);
  assert.match(parsed.header, /^# Weekly Recap[\s\S]*## Selected Items \(3\)$/u);
  assert.equal(parseDigest('Không phải bản tổng hợp.'), null);
  assert.equal(formatDigest({ heading: '# x', items: [] }), '');
});

test('V31: a stored body has at most 6,000 characters and ends with a sentence', () => {
  const [{ body }] = parseDigest(digest(digestItems(1, 53_181))).items;
  assert.ok(size(body) <= 6000 && size(body) > 5900);
  assert.match(body, /\.$/u);
  assert.equal(cutText('Một câu ngắn. Câu thứ hai dài hơn nhiều', 20), 'Một câu ngắn.');
  assert.equal(cutText('Ngắn. ' + 'từ '.repeat(20), 30), 'Ngắn. từ từ từ từ từ từ từ từ');
  assert.equal(cutText('a'.repeat(50), 30), 'a'.repeat(30));
  assert.equal(cutText('Đủ câu rồi. Nữa', 11), 'Đủ câu rồi.');
});

test('V31: the even budget keeps every item while each body can have 120 characters', () => {
  const text = digest(digestItems(12, 2400));
  for (const [capacity, count, low] of [[12_000, 12, 800], [9000, 12, 550], [6500, 12, 340], [1484, 5, 60]]) {
    const { included, omitted, items } = selectDigestEvidence(text, capacity);
    const parsed = parseDigest(included);
    assert.equal(items, count, `items at ${capacity}`);
    assert.equal(parsed.items.length, count);
    assert.equal(countContentUnits({ sourceType: 'digest', text: included }), count);
    assert.ok(size(included) <= capacity);
    assert.equal(omitted, size(text) - size(included));
    assert.doesNotMatch(included, /- (?:URL|Feed): /u);
    for (const { meta, body } of parsed.items) {
      assert.equal(meta.length, 3);
      assert.ok(size(body) >= low, `${size(body)} characters at ${capacity}`);
      assert.match(body, /\.$/u);
    }
  }
  assert.deepEqual(selectDigestEvidence(text, size(text)), { included: text, omitted: 0, items: 12 });
  assert.equal(selectDigestEvidence(text, 100), null);
});

test('V31: a short body gives the rest of its share to the others', () => {
  const items = digestItems(3, 2400);
  items[1].body = 'Tin này rất ngắn.';
  items[2].body = '';
  const bodies = parseDigest(selectDigestEvidence(digest(items), 2000).included).items.map(({ body }) => body);
  assert.equal(bodies[1], 'Tin này rất ngắn.');
  assert.equal(bodies[2], '');
  assert.ok(size(bodies[0]) > 1400);
});

test('V31: sourceWindow cuts a digest evenly and other sources from the start', () => {
  const text = digest(digestItems(12, 2400));
  assert.equal(sourceWindow({ text, provenance: { items: [] } }, 9000).included, selectDigestEvidence(text, 9000).included);
  assert.deepEqual(sourceWindow({ text, provenance: {} }, 50), { included: text.slice(0, 50).trimEnd(), omitted: size(text) - 50 });
  assert.equal(sourceWindow({ text: 'Bài thường.', provenance: { items: [] } }, 50).included, 'Bài thường.');
  assert.throws(() => sourceWindow({ text }, 0), /Prompt budget leaves no source text/);
});

// ------------------------------------------------------------- period ----

test('V31-C: the period is named after the middle of the window and does not move with a late start', () => {
  const timezone = 'Asia/Ho_Chi_Minh';
  for (const [now, periodId] of [['2026-12-28T02:30:00Z', '2026-W52'], ['2027-01-04T02:30:00Z', '2026-W53'],
    ['2027-01-03T13:00:00Z', '2026-W53'], ['2027-01-11T02:30:00Z', '2027-W01']]) {
    const period = digestPeriod({ now, timezone });
    assert.equal(period.periodId, periodId, now);
    assert.equal(period.endMs - period.startMs, 7 * 86_400_000);
    assert.equal(period.endMs, Date.parse(now));
  }
  // The day of the time zone decides: Sunday 20:00 UTC is already Monday in Viet Nam.
  const now = '2026-12-31T08:00:00Z';
  assert.equal(digestPeriod({ now }).periodId, '2026-W52');
  assert.equal(digestPeriod({ now, timezone }).periodId, '2026-W53');
  for (const input of [{}, { now, timezone: 'Mars/One' }, { now, timezone: '+07:00' }, { now, windowHours: 24 }]) {
    assert.throws(() => digestPeriod(input), { code: 'invalid_arguments', exitCode: 2 });
  }
});

test('V31-C: a run two days late returns the same window and key', async (t) => {
  const { app } = await collectorProject(t, { respond: () => jsonFeed([]) });
  const input = { kind: 'collector', collector: 'weekly', periodId: 'auto', topicGroup: 'ai', timezone: 'Asia/Ho_Chi_Minh',
    now: '2027-01-04T02:30:00Z', feeds: ['https://feed.example.test/rss.xml'] };
  const first = await app.collect(input);
  const second = await app.collect(input);
  assert.equal(first.items[0].sourceKey, 'weekly:2026-w53:ai');
  assert.equal(first.periodId, '2026-W53');
  assert.equal(second.items[0].sourceKey, first.items[0].sourceKey);
  assert.deepEqual(second.window, first.window);
  assert.equal(first.window.windowStartUtc, '2026-12-28T02:30:00.000Z');
});

// ------------------------------------------------------------ prompts ----

const reserve = (config, sourceKey) => createHistoryStore(config).reserve({
  runId: randomUUID(), sourceKey, templateId: 'editorial-vertical', language: 'vi',
  workflowScope: 'studio-source-only', dedupPolicy: 'source_only',
});
const onlyNew = { onlyNew: true, template: 'slide-mixed-a', workflowScope: 'studio-source-only', dedupPolicy: 'source_only' };

test('V31-B: every article reaches the prompts, and a digest keeps articles that had their own video', async (t) => {
  const articles = digestItems(12, 2400).map(({ title, body }, index) => ({
    title, url: `https://news.example.test/posts/${index + 1}`, summary: body,
    publishedAt: new Date(Date.parse('2026-12-30T12:00:00Z') - index * 3_600_000).toISOString(),
  }));
  const { app, config, hits } = await collectorProject(t, { respond: () => jsonFeed(articles) });
  reserve(config, articles[11].url);
  const input = { kind: 'collector', collector: 'weekly', topicGroup: 'ai', now: FETCHED_AT,
    feeds: ['https://feed.example.test/rss.json'], ...onlyNew };

  const collected = await app.collect({ ...input, periodId: 'auto' });
  assert.equal(collected.items[0].provenance.items.length, 12);
  const snapshot = await app.getSnapshot(collected.items[0].snapshotId);
  const { maxPromptChars } = config.generation;
  const generation = { ...config.generation, maxPromptChars };
  const prompts = {
    slide: assemblePrompt(snapshot, await template('slide-mixed-a'), generation, false),
    tour: assembleTourPagePrompt(snapshot, await template('html-tour-generated'), generation, false),
    frame: assembleFramePlanPrompt(snapshot, await libraryTemplate('frame-swiss-grid'), generation),
  };
  for (const [name, { prompt, window }] of Object.entries(prompts)) {
    const kept = parseDigest(window).items;
    assert.equal(kept.length, 12, name);
    assert.ok(prompt.includes('12. Tin số 12 của tuần'), name);
    assert.ok(size(kept[11].body) >= 120, name);
    assert.ok(prompt.includes(kept[11].body), name);
  }

  const daily = await app.collect({ ...input, periodId: '2026-12-31' });
  assert.equal(daily.items[0].provenance.items.length, 11);
  assert.deepEqual(daily.dropped.map(({ reason, url }) => [reason, url]), [['already_used', articles[11].url]]);

  // The digest itself was used: nothing is fetched and no snapshot is written.
  reserve(config, 'weekly:2026-w52:ai');
  const requests = hits.length;
  const used = await app.collect({ ...input, periodId: 'auto' });
  assert.equal(used.periodId, '2026-W52');
  assert.deepEqual(used.items, []);
  assert.deepEqual(used.dropped, [{ reason: 'already_used', sourceKey: 'weekly:2026-w52:ai' }]);
  assert.deepEqual(used.droppedCounts, { already_used: 1 });
  assert.equal(hits.length, requests);
});

test('V31-J: dropped articles and feed results stay out of the prompts of a digest', async () => {
  const dropped = Array.from({ length: 200 }, (_, index) => ({ reason: 'out_of_window', title: `Bài cũ ${index}`, url: `https://old.example.test/${index}` }));
  const text = digest(digestItems(12, 2400));
  const snapshot = { kind: 'text', text, sha256: sha256(text), provenance: {
    collector: 'weekly', periodId: '2026-W53', topicGroup: 'ai', fetchedAt: FETCHED_AT, windowStartUtc: '2026-12-24T02:30:00.000Z',
    windowEndUtc: FETCHED_AT, items: [{ title: 'Tin số 1 của tuần' }], dropped, sourceOutcomes: [{ feedId: 'a', ok: true }],
  } };
  for (const id of ['slide-mixed-a', 'editorial-vertical']) {
    const { prompt } = assemblePrompt(snapshot, await template(id), { maxPromptChars: 12_000 }, false);
    assert.doesNotMatch(prompt, /out_of_window|sourceOutcomes/u, id);
    const [, provenance] = prompt.match(/^Source provenance: (.*)$/mu);
    assert.deepEqual(Object.keys(JSON.parse(provenance)),
      ['collector', 'periodId', 'topicGroup', 'windowStartUtc', 'windowEndUtc', 'fetchedAt'], id);
  }
});

// -------------------------------------------------- size of the result ----

test('V31-I: a collection with 1,500 old articles can be replayed', async (t) => {
  const pad = (text, length) => Array.from(text.padEnd(length, 'tiếng Việt đủ dấu ')).slice(0, length).join('');
  const item = (key, publishedAt) => ({ title: pad(`Bài ${key} `, 150), url: `https://news.example.test/${`${key}-`.padEnd(144, 'x')}`,
    publishedAt, summary: 'Một bài viết có nội dung đủ dài để đưa vào bản tổng hợp của tuần này.' });
  const feeds = {
    old: [...Array.from({ length: 1500 }, (_, index) => item(`cu-${index}`, '2026-11-01T00:00:00Z')), item('moi', '2026-12-30T00:00:00Z')],
    used: [item('da-dung', '2026-12-30T01:00:00Z')],
    ...Object.fromEntries(['a', 'b', 'c', 'd'].map((key) => [key, [item(key, '2026-12-29T00:00:00Z')]])),
  };
  assert.equal(size(feeds.used[0].title), 150);
  assert.equal(feeds.used[0].url.length, 170);
  const { app, config, hits } = await collectorProject(t, { respond: (url) => {
    const articles = feeds[url.hostname.split('.')[0]];
    if (!articles) throw new Error('e'.repeat(300));
    return jsonFeed(articles);
  } });
  reserve(config, feeds.used[0].url);
  const input = { kind: 'collector', now: FETCHED_AT, ...onlyNew,
    feeds: ['old', 'used', 'a', 'b', 'c', 'd', 'broken1', 'broken2'].map((name) => ({ name, url: `https://${name}.example.test/feed.json` })) };
  const recordSizes = async () => {
    const dir = join(config.paths.runsDir, '.requests');
    const names = (await readdir(dir)).filter((name) => name.endsWith('.json'));
    return Promise.all(names.map(async (name) => (await stat(join(dir, name))).size));
  };
  for (const extra of [{ collector: 'weekly', periodId: '2026-12-31', topicGroup: 'ai' }, { collector: 'tech24', windowHours: 168 }]) {
    const options = { requestId: `req-v31-i-${extra.collector}`, payloadOverride: extra };
    const first = await app.collect({ ...input, ...extra }, options);
    assert.equal(first.droppedCounts.out_of_window, 1500);
    assert.ok(first.dropped.length < 100);
    assert.equal(first.dropped.filter(({ reason }) => reason === 'already_used').length, 1);
    assert.equal(first.sourceOutcomes.length, 8);
    assert.ok((await recordSizes()).every((bytes) => bytes <= 64_000));
    const requests = hits.length;
    assert.deepEqual(await app.collect({ ...input, ...extra }, options), first);
    assert.equal(hits.length, requests);
  }
});

test('V31-P: feed results are cut last, and healthy feeds before failed ones', () => {
  const record = { schemaVersion: 1, requestId: 'req', snapshotIds: ['snap-1'], state: 'completed' };
  const outcome = (index) => ({ feedId: `feed-${index}`, sourceUrl: `https://feed.example.test/${'x'.repeat(900)}/${index}`,
    ok: index % 4 !== 0, error: index % 4 ? null : 'e'.repeat(300) });
  const meta = { collector: 'weekly', periodId: '2026-W53', sourceOutcomes: Array.from({ length: 100 }, (_, index) => outcome(index)),
    dropped: [{ reason: 'limit_exceeded' }, { reason: 'already_used', url: 'https://a.example.test/' }, { reason: 'already_used' }] };
  const before = structuredClone(meta);
  const fitted = fitCollectionMeta(record, meta);
  assert.deepEqual(meta, before);
  assert.ok(Buffer.byteLength(json({ ...record, collectionMeta: fitted })) <= 64_000);
  assert.ok(Buffer.byteLength(json({ ...record, collectionMeta: fitted })) > 62_000, 'no more than needed is cut');
  assert.equal(fitted.sourceOutcomes.filter(({ ok }) => !ok).length, 25);
  assert.ok(fitted.sourceOutcomes.every(({ ok, error }) => ok || error.length === 120));
  assert.equal(fitted.sourceOutcomes.length + fitted.sourceOutcomesOmitted, 100);
  assert.deepEqual(fitted.dropped, [{ reason: 'already_used', url: 'https://a.example.test/' }]);
  assert.deepEqual(fitted.droppedCounts, { limit_exceeded: 1, already_used: 2 });
  assert.equal(fitted.periodId, '2026-W53');

  const small = { ...meta, sourceOutcomes: meta.sourceOutcomes.slice(0, 2) };
  assert.equal(fitCollectionMeta(record, small), small);
});

test('V31: capDropped leaves out old articles first and counts all entries', () => {
  const entries = (reason, count) => Array.from({ length: count }, (_, n) => ({ reason, n }));
  const { dropped, droppedCounts } = capDropped([...entries('out_of_window', 50), ...entries('needs_review', 40), ...entries('already_used', 45)]);
  assert.equal(dropped.length, 100);
  assert.deepEqual(droppedCounts, { out_of_window: 50, needs_review: 40, already_used: 45 });
  assert.deepEqual(dropped.filter(({ reason }) => reason === 'out_of_window').map(({ n }) => n), Array.from({ length: 15 }, (_, n) => n));
  const short = entries('limit_exceeded', 3);
  assert.deepEqual(capDropped(short), { dropped: short, droppedCounts: { limit_exceeded: 3 } });
});

// ------------------------------------------------------- feeds and time ----

const weeklyInput = (feeds, extra = {}) => ({
  kind: 'collector', collector: 'weekly', periodId: 'auto', topicGroup: 'ai', now: FETCHED_AT, feeds, ...extra });
const teaser = (name, index) => ({ title: `${name} tin ${index}`, url: `https://${name}.example.test/posts/${index}`,
  publishedAt: new Date(Date.parse('2026-12-30T00:00:00Z') - index * 60_000).toISOString(), summary: `Tóm tắt của ${name} ${index}.` });
const page = (title) => ({ type: 'text/html', body: `<title>${title}</title><article><p>${`Toàn văn của ${title}. `.repeat(12)}</p></article>` });

test('V31-L: maxItems limits one feed', async (t) => {
  const { app } = await collectorProject(t, { respond: ({ hostname }) => (
    jsonFeed(Array.from({ length: hostname.startsWith('big') ? 10 : 2 }, (_, index) => teaser(hostname.split('.')[0], index)))) });
  const feeds = (maxItems) => ['big', 'small'].map((name) => ({ name, url: `https://${name}.example.test/feed`, maxItems }));
  const collected = await app.collect(weeklyInput(feeds(3)));
  assert.equal(collected.items[0].provenance.items.length, 5);
  assert.deepEqual(collected.droppedCounts, { feed_limit_exceeded: 7 });
  assert.ok(collected.dropped.every(({ feedId }) => feedId === 'big'));
  for (const maxItems of [0, 51, 1.5, '3']) {
    await assert.rejects(app.collect(weeklyInput(feeds(maxItems))), { code: 'invalid_arguments', exitCode: 2 });
  }
  // The daily collector has no use for the key.
  await app.collect({ kind: 'collector', collector: 'tech24', now: FETCHED_AT, feeds: feeds(0) });
});

for (const chromium of [false, true]) {
  test(`V31-M: waiting for a place does not shorten the reading time, Chromium ${chromium ? 'on' : 'off'}`, async (t) => {
    const clock = fakeClock();
    const starts = [];
    const { app, hits } = await collectorProject(t, {
      clock,
      ...(chromium && { source: { chromium: { enabled: true } } }),
      respond: async ({ pathname }, signal) => {
        starts.push(clock.now());
        if (pathname === '/feed') return jsonFeed(Array.from({ length: 20 }, (_, index) => teaser('news', index)));
        if (pathname === '/posts/19') await clock.sleep(8000, signal);
        return page(pathname);
      },
    });
    const { items: [item] } = await app.collect(weeklyInput([{ url: 'https://news.example.test/feed', fetchArticles: true }], { limit: 20 }));
    assert.equal(hits.length, 21);
    assert.equal(starts[19], 0);
    assert.equal(starts[20], 10_000);
    const last = item.provenance.items[19];
    assert.equal(last.reader, 'http');
    assert.equal(last.fallbackReason, null);
    assert.match((await app.getSnapshot(item.snapshotId)).text, /Toàn văn của \/posts\/19/u);
  });
}

test('V31-M: a wait ends with the command, and a read outside a collector does not wait', async (t) => {
  const clock = fakeClock();
  const controller = new AbortController();
  const sleep = clock.sleep;
  clock.sleep = (...args) => {
    controller.abort(new Error('cancelled'));
    return sleep(...args);
  };
  const { app, config } = await collectorProject(t, { clock, respond: () => jsonFeed([]) });
  const feeds = Array.from({ length: 21 }, (_, index) => `https://news.example.test/feed/${index}`);
  await assert.rejects(app.collect(weeklyInput(feeds), { signal: controller.signal }), /cancelled/);

  const source = createSourceService(config, {
    clock: fakeClock(), lookupFn: async () => [{ address: '93.184.215.14', family: 4 }],
    request: async () => { throw new Error('offline'); },
  });
  const read = () => source.collect({ kind: 'url', value: 'https://news.example.test/' });
  for (let n = 0; n < 20; n++) await read();
  await assert.rejects(read(), /exceeded 20 URL requests per 10 seconds/);
});

test('V31-Q: weekly stops reading articles after 240 seconds and keeps the feed text', async (t) => {
  const clock = fakeClock();
  // An article is looked up twice, so it takes 11 + 11 + 3 seconds.
  const { app, hits } = await collectorProject(t, {
    clock,
    lookup: (host) => host.startsWith('slow') && clock.sleep(11_000),
    respond: async ({ hostname, pathname }, signal) => {
      if (!hostname.startsWith('slow')) return jsonFeed(Array.from({ length: 12 }, (_, index) => teaser('slow', index)));
      await clock.sleep(3000, signal);
      return page(pathname);
    },
  });
  const { items: [item] } = await app.collect(weeklyInput([{ url: 'https://feed.example.test/feed', fetchArticles: true }]));
  // The tenth article is stopped at 240 seconds, during its second lookup; the last two are never looked up.
  assert.equal(hits.length, 10);
  assert.equal(clock.now(), 247_000);
  assert.equal(item.state, 'ready');
  assert.deepEqual(item.provenance.items.map(({ fallbackReason }) => fallbackReason), [...Array(9).fill(null), ...Array(3).fill('time_budget')]);
  const { text } = await app.getSnapshot(item.snapshotId);
  assert.match(text, /Toàn văn của \/posts\/8/u);
  assert.match(text, /Summary: Tóm tắt của slow 9\./u);
});

test('V31: a weekly digest without long articles keeps its text', async (t) => {
  const { app } = await collectorProject(t, { respond: () => jsonFeed([teaser('news', 1)]) });
  const { items: [item] } = await app.collect(weeklyInput([{ publisher: 'Báo', url: 'https://news.example.test/feed' }], { periodId: '2026-12-31' }));
  const { text } = await app.getSnapshot(item.snapshotId);
  assert.equal(text, `# Weekly Recap: 2026-12-31 (ai)
Window (UTC): 2026-12-24T02:30:00.000Z to 2026-12-31T02:30:00.000Z
Reference Time (UTC): 2026-12-31T02:30:00.000Z

## Selected Items (1)
1. news tin 1
   - Published (UTC): 2026-12-29T23:59:00.000Z
   - Source: Báo
   - URL: https://news.example.test/posts/1
   - Feed: https://news.example.test/feed
   - Summary: Tóm tắt của news 1.`);
});
