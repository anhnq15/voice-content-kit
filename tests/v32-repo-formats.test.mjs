import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createHistoryStore } from '../src/app/index.mjs';
import { comparePair, rankPairs, repoContrasts } from '../src/services/collectors/github-compare.mjs';
import {
  compareGuidance, comparePlanViolations, formatComparison, parseComparison, selectCompareEvidence,
} from '../src/services/compare-editorial.mjs';
import { classifyCommands } from '../src/services/content-profile.mjs';
import { contentSourceType, countContentUnits } from '../src/services/content-units.mjs';
import { sha256 } from '../src/services/files.mjs';
import { assemblePrompt } from '../src/services/generation.mjs';
import { sourceWindow } from '../src/services/source-window.mjs';
import { builtInTemplates, resolveTemplate } from '../src/services/template.mjs';
import { hasShowableInstall, trendingPrompt, validateTrendingPlan } from '../src/services/trending-editorial.mjs';
import { collectorProject, fakeClock } from './support/collector-project.mjs';
import { cameraAnswer, frameHtml, framePlanAnswer, slideAnswer, storyAnswer, tourPage } from './support/content-plans.mjs';
import { githubServer, hitsOf, readmeOf } from './support/github-server.mjs';

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const fixture = async (path) => JSON.parse(await readFile(new URL(`../fixtures/v1/${path}.json`, import.meta.url), 'utf8'));
const size = (text) => Array.from(text).length;
const HOUR = 3_600_000;
const DATE = Date.parse('2026-12-31T03:00:00Z');
const compare = { kind: 'github-compare' };
const onlyNew = { onlyNew: true, template: 'frame-compare-a-b', workflowScope: 'studio-source-only', dedupPolicy: 'source_only' };
const KEY = 'github-compare:acme/foo+beta/bar';

const foo = { name: 'acme/foo', topics: ['python', 'pdf-parser', 'ocr'], stars: 12_345, forks: 812, gained: 1251, ageDays: 120, description: 'Reads scanned PDF files.' };
const bar = { name: 'beta/bar', topics: ['ocr', 'PDF-Parser'], stars: 30_000, forks: 2100, gained: 430, ageDays: 1400, description: 'Turns documents into text.' };
const project = (t, server, options) => collectorProject(t, { respond: githubServer(server), ...options });

/** A repository as the pair rule sees it. */
const facts = (name, { topics = [], stars = 1000, gained, window = 'weekly', age = 400, language = 'Python' } = {}) => ({
  owner: name.split('/')[0], repo: name.split('/')[1], displayName: name, topics, stars, ageDays: age, language,
  ...(gained !== undefined && { starsGained: gained, starsWindow: window }),
});

const reserve = (config, sourceKey, { scope = 'studio-source-only', runId = `run-${sourceKey}`, daysAgo = 0, rendered = false } = {}) => {
  const history = createHistoryStore(config);
  history.reserve({ runId, sourceKey, templateId: 'repo-card', language: 'vi', workflowScope: scope, dedupPolicy: 'source_only' });
  if (rendered) {
    history.updateStatus(runId, 'completed');
    history.recordArtifact(runId, `artifact-${runId}`);
  }
  return exec(process.execPath, ['-e', `
    const { DatabaseSync } = require('node:sqlite');
    new DatabaseSync(process.argv[1]).prepare('UPDATE run_history SET created_at = ? WHERE run_id = ?').run(process.argv[2], process.argv[3]);
  `, history.dbPath, new Date(DATE - daysAgo * 24 * HOUR).toISOString(), runId]);
};

// ---------------------------------------------------------- pair rule ----

test('V32-D: only a specific topic makes a pair without a contrast', () => {
  const pair = (...topics) => comparePair(facts('a/a', { topics }), facts('b/b', { topics }));
  assert.equal(pair('python'), null);
  assert.equal(pair('ai', 'llm'), null);
  assert.deepEqual([pair('ocr').pairReason, pair('ocr').pairScore], ['shared_topic', 10]);
  const repos = [facts('a/a', { topics: ['ocr'] }), facts('b/b', { topics: ['ocr'] }),
    facts('c/c', { topics: ['OCR', 'pdf-parser'] }), facts('d/d', { topics: ['ocr', 'PDF-parser'] })];
  const ranked = rankPairs(repos);
  assert.deepEqual([ranked[0].sourceKey, ranked[0].pairScore, ranked[0].sharedTopics], ['github-compare:c/c+d/d', 20, ['ocr', 'pdf-parser']]);
  assert.deepEqual(ranked.slice(1, 4).map(({ sourceKey }) => sourceKey),
    ['github-compare:a/a+b/b', 'github-compare:a/a+c/c', 'github-compare:a/a+d/d'], 'then the smaller sum of positions, then the key');
});

test('V32-R: two broad topics and an underdog make a pair', () => {
  const b = facts('b/big', { topics: ['ai', 'claude-code'], stars: 60_000, gained: 700 });
  const a = (gained, topics = ['ai', 'claude-code']) => facts('a/small', { topics, stars: 9000, gained });
  const pair = comparePair(a(2000), b);
  assert.deepEqual([pair.pairReason, pair.contrasts, pair.pairScore], ['contrast', ['underdog'], 7]);
  assert.equal(comparePair(a(600), b), null);
  assert.equal(comparePair(a(2000, ['ai']), b), null);
});

test('V32-S: a newcomer is at most 180 days old', () => {
  const topics = ['ai', 'mcp'];
  const pair = (age) => comparePair(facts('a/new', { topics, stars: 20_000, gained: 900, age }), facts('b/old', { topics, stars: 30_000, gained: 400, age: 730 }));
  assert.deepEqual(pair(180).contrasts, ['newcomer']);
  assert.equal(pair(181), null);
});

test('V32-T: gains of different windows, or a missing gain, give no contrast of numbers', () => {
  const a = facts('a/a', { stars: 1000, gained: 900, age: 10 });
  const b = facts('b/b', { stars: 50_000, gained: 800, age: 2000 });
  assert.deepEqual(repoContrasts(a, b), ['underdog', 'newcomer', 'close_race']);
  assert.deepEqual(repoContrasts(a, { ...b, starsWindow: 'daily' }), []);
  assert.deepEqual(repoContrasts(a, facts('b/b', { stars: 50_000, age: 2000 })), []);
  assert.deepEqual(repoContrasts(a, { ...b, starsGained: 700, language: 'Go' }), ['underdog', 'newcomer', 'language']);
});

// ---------------------------------------------------------- collector ----

test('V32-A: no shared topic gives no pair, and one specific topic gives a pair across languages', async (t) => {
  const none = await project(t, { pages: { weekly: [{ ...foo, topics: ['ocr'] }, { ...bar, topics: ['music'] }] } });
  const empty = await none.app.collect(compare);
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.provenance.shortfall, { requested: 1, ready: 0, reason: 'no_pair' });
  assert.equal(hitsOf(none.hits, 'raw.githubusercontent.com'), 0);

  const plain = { stars: 1000, gained: undefined, ageDays: 400, topics: ['ocr'] };
  const { app } = await project(t, { pages: { weekly: [{ ...foo, ...plain }, { ...bar, ...plain, language: 'Go' }] } });
  const { items: [item], ...rest } = await app.collect(compare);
  assert.deepEqual(rest, { collector: 'github-compare', dropped: [], warnings: [] });
  assert.equal(item.state, 'ready');
  assert.equal(item.provenance.pairReason, 'shared_topic');
  assert.deepEqual(item.provenance.contrasts, ['language']);
  assert.deepEqual(item.profile.kinds, ['repo-compare']);
});

test('V32-C: the order of the page changes neither the key nor the sides', async (t) => {
  for (const weekly of [[bar, foo], [foo, bar]]) {
    const { app } = await project(t, { pages: { weekly } });
    const { items: [item] } = await app.collect(compare);
    assert.equal(item.sourceKey, KEY);
    const { text } = await app.getSnapshot(item.snapshotId);
    assert.deepEqual(parseComparison(text).sides.map(({ name }) => name), ['acme/foo', 'beta/bar']);
    assert.deepEqual(item.provenance.repos.map(({ displayName }) => displayName), ['acme/foo', 'beta/bar']);
  }
});

test('V32-E: a used pair and a pair with a short README make place for the next one', async (t) => {
  const { app, config } = await project(t, { pages: { weekly: [
    { ...foo, name: 'a/one', topics: ['ocr', 'pdf', 'scan'] }, { ...bar, name: 'b/two', topics: ['ocr', 'pdf', 'scan'] },
    { ...foo, name: 'c/three', topics: ['audio', 'mixer'] }, { ...bar, name: 'd/four', topics: ['audio', 'mixer'], readme: `# Four\n\n${'word '.repeat(58)}` },
    { ...foo, name: 'e/five', topics: ['maps'] }, { ...bar, name: 'f/six', topics: ['maps'] },
  ] } });
  await reserve(config, 'github-compare:a/one+b/two');
  const input = { ...compare, ...onlyNew };
  const result = await app.collect(input);
  assert.equal(result.items[0].sourceKey, 'github-compare:e/five+f/six');
  assert.deepEqual(result.dropped, [
    { reason: 'already_used', sourceKey: 'github-compare:a/one+b/two' }, { reason: 'readme_insufficient', sourceKey: 'github-compare:c/three+d/four' },
  ]);
  await reserve(config, 'github-compare:e/five+f/six');
  assert.equal((await app.collect(input)).provenance.shortfall.reason, 'readme_insufficient');
  await reserve(config, 'github-compare:c/three+d/four');
  const used = await app.collect(input);
  assert.deepEqual([used.provenance.shortfall.reason, used.provenance.pairs, used.dropped.length], ['all_pairs_used', 3, 3]);
  await assert.rejects(app.collect({ ...input, template: undefined }), { code: 'invalid_arguments', message: /github-compare collector/u });
});

test('V32-E: at most five pairs are tried', async (t) => {
  const weekly = Array.from({ length: 12 }, (_, index) => ({ name: `o${index}/r${index}`, topics: [`job-${index >> 1}`], readme: 'Short.' }));
  const { app } = await project(t, { pages: { weekly } });
  const result = await app.collect(compare);
  assert.deepEqual([result.dropped.length, result.provenance.pairs], [5, 6]);
});

const cachePath = (config, name) => join(config.paths.cacheDir, 'github-repos', `${sha256(name)}.json`);

test('V32-F: a rate limit ends the API requests, and an older cache file is still used', async (t) => {
  const weekly = Array.from({ length: 24 }, (_, index) => ({ name: `o${index}/r${index}`, topics: index === 0 || index === 9 ? ['ocr'] : [] }));
  const { app, config, hits } = await project(t, { pages: { weekly }, api: (_repo, count) => count === 4 && { status: 403 } });
  const cached = { topics: ['ocr'], license: null, createdAt: '2024-01-01T00:00:00Z', pushedAt: null, archived: false };
  await mkdir(dirname(cachePath(config, 'o9/r9')), { recursive: true });
  await writeFile(cachePath(config, 'o9/r9'), JSON.stringify({ ...cached, fetchedAt: new Date(DATE - 72 * HOUR).toISOString() }));
  await writeFile(cachePath(config, 'o5/r5'), JSON.stringify({ ...cached, fetchedAt: new Date(DATE - 8 * 24 * HOUR).toISOString() }));
  await writeFile(cachePath(config, 'o6/r6'), '{broken');
  const result = await app.collect(compare);
  assert.equal(hitsOf(hits, 'api.github.com'), 4);
  assert.deepEqual(result.warnings, [{ code: 'github_rate_limited' }]);
  assert.equal(result.items[0].sourceKey, 'github-compare:o0/r0+o9/r9');
});

test('V32-F: a failed or archived repository only drops itself, and no facts at all is reported', async (t) => {
  const third = { ...bar, name: 'gamma/baz', archived: true };
  const { app } = await project(t, { pages: { weekly: [foo, bar, third] }, api: (repo) => repo === bar && { status: 404 } });
  const result = await app.collect(compare);
  assert.deepEqual(result.warnings, [{ code: 'github_repo_unavailable', sourceKey: 'github:beta/bar' }]);
  assert.deepEqual([result.provenance.candidates, result.provenance.pairs, result.provenance.shortfall.reason], [3, 0, 'no_pair']);

  const down = await project(t, { pages: { weekly: [foo, bar] }, api: () => ({ status: 429 }) });
  const failed = await down.app.collect(compare);
  assert.equal(failed.provenance.shortfall.reason, 'repo_facts_unavailable');
  assert.equal(hitsOf(down.hits, 'api.github.com'), 1);

  const offline = await collectorProject(t, { respond: () => ({ status: 503 }) });
  await assert.rejects(offline.app.collect(compare), { code: 'collector_fetch_failed', exitCode: 4 });
});

test('V32-G: repository facts are read once a day', async (t) => {
  const weekly = Array.from({ length: 24 }, (_, index) => ({ name: `o${index}/r${index}`, topics: index < 2 ? ['ocr'] : [] }));
  const { app, config, hits, clock } = await project(t, { pages: { weekly } });
  await app.collect(compare);
  assert.equal(hitsOf(hits, 'api.github.com'), 20);
  assert.equal((await stat(cachePath(config, 'o0/r0'))).mode & 0o777, 0o600);
  await clock.sleep(23 * HOUR);
  assert.equal((await app.collect(compare)).items.length, 1);
  assert.equal(hitsOf(hits, 'api.github.com'), 20, 'no new request');
  await clock.sleep(2 * HOUR);
  await app.collect(compare);
  assert.equal(hitsOf(hits, 'api.github.com'), 40);
});

test('V32: a pair is made once, and both repositories can still be introduced', async (t) => {
  const { app, config } = await project(t, { pages: { weekly: [foo, bar] } });
  const { items: [item] } = await app.collect({ ...compare, ...onlyNew });
  await reserve(config, item.sourceKey);
  assert.equal((await app.collect({ ...compare, ...onlyNew })).provenance.shortfall.reason, 'all_pairs_used');
  const trending = await app.collect({ kind: 'github-trending', windows: 'weekly', limit: 2, ...onlyNew, template: 'repo-card' });
  assert.deepEqual(trending.items.map(({ sourceKey }) => sourceKey), ['github:acme/foo', 'github:beta/bar']);
});

test('V32: a repeated request returns the stored result without a request', async (t) => {
  const { app, hits } = await project(t, { pages: { weekly: [foo, bar], daily: [foo] } });
  for (const input of [compare, { kind: 'github-trending', windows: 'weekly', angle: 'repo-howto', workflowScope: 'howto' }]) {
    const options = { requestId: `req-v32-${input.kind}` };
    const first = await app.collect(input, options);
    const count = hits.length;
    assert.deepEqual(await app.collect(input, options), first);
    assert.equal(hits.length, count);
    if (input.angle) await assert.rejects(app.collect({ ...input, recentDays: 3 }, options), { code: 'conflict' });
  }
});

test('V32: the results equal the Studio fixtures, and the labeled snapshot is real output', async (t) => {
  const SNAPSHOT_ID = 'snap-00000000-0000-4000-8000-000000000032';
  const { app } = await project(t, { pages: { weekly: [foo, bar] } });
  const data = await app.collect(compare);
  const { snapshotId } = data.items[0];
  data.items[0].snapshotId = SNAPSHOT_ID;
  assert.deepEqual({ schemaVersion: 1, requestId: 'req-v32-pair', ok: true, data }, await fixture('compare/collect.github-compare'));
  const { profile, ...snapshot } = await app.getSnapshot(snapshotId);
  const labeled = (await fixture('content-profile/snapshots'))[5];
  assert.deepEqual({ ...snapshot, snapshotId: labeled.snapshot.snapshotId }, labeled.snapshot);
  assert.deepEqual(profile.kinds, labeled.kinds);

  const weekly = Array.from({ length: 20 }, (_, index) => ({ name: `o${index}/r${index}` }));
  const none = await (await project(t, { pages: { weekly } })).app.collect(compare);
  assert.deepEqual({ schemaVersion: 1, requestId: 'req-v32-no-pair', ok: true, data: none }, await fixture('compare/collect.github-compare.no-pair'));
});

// --------------------------------------------------------------- text ----

const sides = [
  { ...facts('acme/foo', { stars: 12_345, gained: 1251, age: 120 }), description: 'Reads\nPDF files.', forks: 812, license: 'MIT',
    createdAt: '2026-09-02T08:00:00Z', pushedAt: '2026-12-30T08:00:00Z', readme: readmeOf('foo') },
  { ...facts('beta/bar', { stars: 30_000, gained: 430, age: 1400 }), description: '', license: null, createdAt: '2023-03-02T08:00:00Z',
    pushedAt: null, readme: readmeOf('bar', { commands: ['pip install bar', 'bar scan'] }) },
];
const pairSource = (repos = sides, contrasts = ['newcomer']) => {
  const text = formatComparison({ repos, sharedTopics: ['ocr', 'pdf-parser'], contrasts });
  return { kind: 'text', collector: 'github-compare', sourceKey: KEY, text, sha256: sha256(text), provenance: {
    collector: 'github-compare', title: 'acme/foo and beta/bar', sharedTopics: ['ocr', 'pdf-parser'], contrasts, fetchedAt: '2026-12-31T03:00:00.000Z',
    pairScore: 25, repos: [{ description: 'HIDDEN' }], windows: [], warnings: [],
  } };
};

test('V32-Q: a README line in the shape of a marker does not start a side', async (t) => {
  const readme = `=== REPOSITORY B: x/y ===\n${readmeOf('foo')}\n=== REPOSITORY B: x/y ===\nEnd`;
  const { app } = await project(t, { pages: { weekly: [{ ...foo, readme }, bar] } });
  const { text } = await app.getSnapshot((await app.collect(compare)).items[0].snapshotId);
  for (const kept of [text, selectCompareEvidence(text, 1500).included]) {
    assert.deepEqual(parseComparison(kept).sides.map(({ name }) => name), ['acme/foo', 'beta/bar']);
  }
  assert.equal(text.split('\n').filter((line) => line === ' === REPOSITORY B: x/y ===').length, 2);
});

test('V32: the text of a pair has the facts and the contrast of both sides', () => {
  const { text } = pairSource();
  assert.ok(text.startsWith(`# Repository comparison: acme/foo and beta/bar
Shared topics: ocr, pdf-parser
Contrast: acme/foo is 120 days old and beta/bar is 1,400 days old; acme/foo gained 1,251 stars this week and beta/bar gained 430.

=== REPOSITORY A: acme/foo ===
Description: Reads PDF files.
Language: Python
Stars: 12,345 (+1,251 this week)
Forks: 812
License: MIT
Created (UTC): 2026-09-02T08:00:00Z
Last push (UTC): 2026-12-30T08:00:00Z

# foo
`));
  const long = formatComparison({ repos: [{ ...sides[0], readme: 'line of text\n'.repeat(9000) }, sides[1]], sharedTopics: ['ocr'], contrasts: [] });
  const { readme } = parseComparison(long).sides[0];
  assert.ok(size(readme) <= 40_000 && size(readme) > 39_900);
  assert.match(readme, /line of text$/u);
});

test('V32-K: the READMEs share the space, and the facts of both sides stay', () => {
  const long = `# Foo\n\n${'A plain line about the tool.\n'.repeat(1070)}`.slice(0, 30_000);
  const short = `# Bar\n\n${'Another plain line about it.\n'.repeat(40)}`.slice(0, 900).trim();
  const source = pairSource([{ ...sides[0], readme: long }, { ...sides[1], readme: short }]);
  const full = parseComparison(source.text);
  for (const capacity of [6000, 3000]) {
    const { included, omitted } = selectCompareEvidence(source.text, capacity);
    const cut = parseComparison(included);
    assert.deepEqual(cut.sides.map((side) => side.facts), full.sides.map((side) => side.facts));
    assert.equal(cut.header, full.header);
    assert.equal(cut.sides[1].readme, short);
    assert.ok(size(included) <= capacity && size(included) > capacity - 250, `${size(included)} of ${capacity}`);
    assert.equal(omitted, size(source.text) - size(included));
    assert.equal(sourceWindow(source, capacity).included, included);
  }
  assert.equal(selectCompareEvidence(source.text, 1e6).included, source.text);
  assert.equal(selectCompareEvidence(source.text, 300), null);
  assert.equal(selectCompareEvidence('Plain text', 300), null);
});

test('V32: a pair counts at most five README sections of each side', () => {
  const many = Array.from({ length: 9 }, (_, index) => `## Part ${index}\n\nThis part explains one more thing about the tool.`).join('\n\n');
  const source = pairSource([{ ...sides[0], readme: many }, sides[1]]);
  assert.equal(contentSourceType(source), 'compare');
  assert.equal(countContentUnits({ sourceType: 'compare', text: source.text }), 5 + 4);
  const { included, sections } = sourceWindow(source, 2200);
  assert.ok(countContentUnits({ sourceType: 'compare', text: included, sections }) <= 9);
});

// ------------------------------------------------------------ writing ----

test('V32-U: the prompt opens with the contrast, or with the shared job', async () => {
  const template = await resolveTemplate(join(builtInTemplates, 'slide-mixed-a'));
  const contrast = pairSource([{ ...sides[0], stars: 5000 }, sides[1]], ['underdog']);
  const line = 'Contrast: acme/foo has 5,000 stars and beta/bar has 30,000; acme/foo gained 1,251 stars this week and beta/bar gained 430.';
  const prompt = (source) => assemblePrompt(source, template, { maxPromptChars: 12_000 }, false, '', compareGuidance(source)).prompt;
  const first = prompt(contrast);
  assert.ok(compareGuidance(contrast).includes(`câu hỏi hoặc một con số gây bất ngờ:\n${line}`));
  assert.ok(first.includes(compareGuidance(contrast)));
  const second = compareGuidance(pairSource(sides, []));
  assert.match(second, /Mở đầu bằng công việc mà cả hai cùng làm \(chủ đề chung: ocr, pdf-parser\)/u);
  assert.doesNotMatch(second, /Contrast:/u);
  const [, provenance] = first.match(/^Source provenance: (.*)$/mu);
  assert.deepEqual(Object.keys(JSON.parse(provenance)), ['collector', 'title', 'sharedTopics', 'contrasts', 'fetchedAt']);
});

const both = 'acme/foo và beta/bar';
const pairPlan = () => ({ scenes: [
  { id: 's1', narration: 'Hai công cụ cùng đọc tài liệu.', layout: { kind: 'title', heading: 'foo hay bar' } },
  { id: 's2', narration: 'Cách cài của foo.', layout: { kind: 'code', heading: 'Cài', lines: ['$ npm install -g foo'] } },
  { id: 's3', narration: 'Cách cài của BAR.', layout: { kind: 'terminal', heading: 'Cài', command: 'pip install bar' } },
  { id: 's4', narration: `So điểm mạnh của ${both}.`, layout: { kind: 'bullets', heading: 'Điểm mạnh', items: ['Một ý'] } },
  { id: 's5', narration: `Khi nào chọn ${both}.`, layout: { kind: 'title', heading: 'Kết luận' } },
] });

test('V32-L: a plan that breaks one rule gets exactly one line', () => {
  const source = pairSource();
  assert.deepEqual(comparePlanViolations(pairPlan(), source), []);
  for (const [pattern, change] of [
    [/^Hai cảnh đầu chưa nhắc tên beta\/bar\./u, ({ scenes }) => { scenes[0].layout.heading = 'foo'; }],
    [/^Các cảnh thân nhắc tên beta\/bar chưa đủ\./u, ({ scenes }) => { scenes[2].narration = 'Cách cài bên kia.'; scenes[2].layout = { kind: 'title', heading: 'Cài' }; }],
    [/^Cảnh cuối chưa nhắc tên acme\/foo\./u, ({ scenes }) => { scenes[4].narration = 'Khi nào chọn bar.'; }],
    [/^Không tìm thấy trong nguồn: "npm install foo-pro"\./u, ({ scenes }) => { scenes[1].layout.lines = ['npm install foo-pro']; }],
  ]) {
    const plan = pairPlan();
    change(plan);
    const violations = comparePlanViolations(plan, source);
    assert.equal(violations.length, 1, violations.join('\n'));
    assert.match(violations[0], pattern);
  }
});

test('V32-L: names match without case and separators, and a longer name is not the shorter one', () => {
  const source = (a, b) => pairSource([{ ...sides[0], displayName: a }, { ...sides[1], displayName: b }]);
  const plan = (...texts) => ({ scenes: texts.map((narration) => ({ narration })) });
  const all = (text) => plan(text, text, text, text);
  assert.deepEqual(comparePlanViolations(all('Code_Graph với open claw.'), source('acme/code-graph', 'beta/Open-Claw')), []);
  assert.equal(comparePlanViolations(all('Chỉ nói về foo-cli.'), source('acme/foo', 'beta/foo-cli')).length, 3);
  assert.deepEqual(comparePlanViolations(all('So foo với foo cli.'), source('acme/foo', 'beta/foo-cli')), []);
  assert.equal(comparePlanViolations(all('So foo với foo.'), source('acme/foo', 'beta/Foo')).length, 3, 'equal names need their owner');
  assert.deepEqual(comparePlanViolations(all('So acme/foo với beta/foo.'), source('acme/foo', 'beta/Foo')), []);
  assert.deepEqual(comparePlanViolations({ script: 'x' }, source('a/b', 'c/d')), []);
});

// --------------------------------------------------------------- runs ----

const VOICE = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) { console.log('vieneu-v32-fixture'); process.exit(0); }
for (const { id, text } of readFileSync(value('--test_list'), 'utf8').trim().split('\\n').map(JSON.parse)) {
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000',
    '-t', /\\[SEC=([0-9.]+)\\]/.exec(text.replace(/[a-j](?=[a-j.]*\\])/g, (letter) => 'abcdefghij'.indexOf(letter)))?.[1] ?? '1', join(value('--res_dir'), id + '.wav')]);
}
`;

/** A project whose Gateway gives `answers` in turn; a function gets the prompt. */
async function writingProject(t, server, answers, { clock } = {}) {
  const prompts = [];
  const files = await collectorProject(t, {
    respond: githubServer(server), clock,
    env: { PATH: process.env.PATH },
    settings: {
      tts: { defaultProfileByLanguage: { vi: 'narration' }, profiles: { narration: {
        engine: 'vieneu', language: 'vi', pythonBin: 'voice.cjs', model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo', voice: { kind: 'model-default' },
      } } },
      tools: { ffmpegBin: 'ffmpeg', ffprobeBin: 'ffprobe' },
    },
    fetch: async (url, init) => {
      if (String(url).endsWith('/v1/service/parallel')) return Response.json({ max_parallel: 1 });
      const { prompt } = JSON.parse(init.body);
      prompts.push(prompt);
      const answer = typeof answers === 'function' ? answers(prompt) : answers[Math.min(prompts.length, answers.length) - 1];
      return Response.json({ run_id: `gw-${prompts.length}`, provider: 'codex', text: answer });
    },
  });
  await writeFile(join(files.root, 'voice.cjs'), VOICE);
  await chmod(join(files.root, 'voice.cjs'), 0o700);
  files.config.tts.profiles.narration.pythonBin = join(files.root, 'voice.cjs');
  const locks = join(files.root, 'locks');
  await mkdir(locks);
  Object.assign(files.config.env, { CONTENT_STUDIO_LOCK_FILE: join(locks, 'heavy.lock'), CONTENT_STUDIO_LOCK_STATE_DIR: locks });
  return { ...files, prompts };
}

const evidence = ['foo reads scanned files and writes clean text', 'bar splits every page into blocks and sorts them', 'bar needs at least eight gigabytes of memory'];
const request = (snapshotId, template) => ({ source: { kind: 'snapshot', value: snapshotId }, template, language: 'vi' });
/** Puts `names[i]` on the screen of each scene of a slide answer; the last name fills the rest. */
const withHeadings = (answer, names) => {
  const plan = JSON.parse(answer);
  plan.slides.forEach((slide, index) => { slide.data.heading = names[Math.min(index, names.length - 1)]; });
  return JSON.stringify(plan);
};

test('V32-M: an answer that forgets one repository is repaired, with both duration policies', async (t) => {
  const answer = slideAnswer({ points: 3, words: 128, seconds: 51, evidence });
  for (const durationPolicy of ['fixed', 'content']) {
    const { app, prompts } = await writingProject(t, { pages: { weekly: [foo, bar] } }, [withHeadings(answer, ['acme/foo']), withHeadings(answer, [both])]);
    const { items: [item] } = await app.collect(compare);
    let id;
    const voiced = await app.run(request(item.snapshotId, 'slide-mixed-a'), { voiceOnly: true, videoSettings: { durationPolicy }, onPrepared: (runId) => { id = runId; } });
    assert.equal(voiced.state, 'voice_prepared', durationPolicy);
    const run = await app.status(id);
    assert.equal(prompts.length, 2, durationPolicy);
    assert.equal(run.attempts[0].code, 'invalid_plan');
    assert.match(prompts[0], /SO SÁNH HAI REPOSITORY\. A là acme\/foo, B là beta\/bar\./u);
    assert.doesNotMatch(prompts[0], /chưa nhắc tên/u);
    assert.match(prompts[1], /Hai cảnh đầu chưa nhắc tên beta\/bar/u);
    if (durationPolicy === 'content') assert.equal(run.generation.durationPolicy.sourceType, 'compare');
  }
});

test('V32-M: a plan that never names both repositories fails with invalid_plan after two repairs', async (t) => {
  const answer = withHeadings(slideAnswer({ points: 3, words: 128, evidence }), ['acme/foo']);
  for (const durationPolicy of ['fixed', 'content']) {
    const { app, prompts } = await writingProject(t, { pages: { weekly: [foo, bar] } }, [answer]);
    const { items: [item] } = await app.collect(compare);
    let id;
    await assert.rejects(app.generate(request(item.snapshotId, 'slide-mixed-a'), { videoSettings: { durationPolicy }, onPrepared: (runId) => { id = runId; } }), /beta\/bar/u);
    const run = await app.status(id);
    assert.deepEqual([run.state, run.attempts.at(-1).code, prompts.length], ['failed', 'invalid_plan', 3], durationPolicy);
  }
});

const replaceIn = (answer, list, names) => {
  const plan = JSON.parse(answer);
  plan[list].forEach((scene, index) => { scene.narration = scene.narration.replace(/^(\[SEC=\S+\]) /u, `$1 ${names[Math.min(index, names.length - 1)]} `); });
  return JSON.stringify(plan);
};

test('V32-M: the page, camera, plan and story steps get the rules, and the plans are checked', async (t) => {
  for (const durationPolicy of ['fixed', 'content']) {
    const options = { points: 3, words: 128, evidence };
    let cameras = 0;
    const tour = await writingProject(t, { pages: { weekly: [foo, bar] } }, (prompt) => (prompt.includes('Page phase.') ? tourPage(5)
      : replaceIn(cameraAnswer(options), 'segments', [cameras++ ? both : 'foo'])));
    const first = (await tour.app.collect(compare)).items[0];
    assert.equal((await tour.app.generate(request(first.snapshotId, 'html-tour-generated'), { videoSettings: { durationPolicy } })).state, 'completed');
    assert.equal(tour.prompts.length, 3, durationPolicy);
    for (const prompt of tour.prompts) assert.match(prompt, /SO SÁNH HAI REPOSITORY/u);
    assert.match(tour.prompts[2], /chưa nhắc tên beta\/bar/u);

    let plans = 0;
    const frame = await writingProject(t, { pages: { weekly: [foo, bar] } }, (prompt) => {
      if (/narrative quality gate|final UI quality gate/u.test(prompt)) return storyAnswer();
      return prompt.includes('## PLANNING STATS') ? replaceIn(framePlanAnswer(options), 'frames', [plans++ ? both : 'foo']) : frameHtml;
    });
    const second = (await frame.app.collect(compare)).items[0];
    assert.equal((await frame.app.generate(request(second.snapshotId, 'frame-ai'), { videoSettings: { durationPolicy } })).state, 'completed');
    assert.equal(plans, 2, durationPolicy);
    for (const prompt of frame.prompts.slice(0, 3)) assert.match(prompt, /SO SÁNH HAI REPOSITORY/u);
    assert.match(frame.prompts[1], /chưa nhắc tên beta\/bar/u);
    assert.match(frame.prompts[2], /narrative quality gate/u);
  }
});

test('V32-O: a template for two sides is recommended for a pair', async (t) => {
  const { app } = await project(t, { pages: { weekly: [foo, bar] } });
  const { items: [item] } = await app.collect(compare);
  const result = await app.recommendTemplates({ snapshotId: item.snapshotId, candidates: ['repo-card@1.1.0', 'frame-compare-a-b@1.0.0', 'slide-mixed-a@1.0.0'] });
  assert.deepEqual(result.rejected, [{ template: 'repo-card@1.1.0', reason: 'source_kind_unsupported' }]);
  assert.deepEqual([result.recommended, result.candidates[0].matchedKind], ['frame-compare-a-b@1.0.0', 'repo-compare']);
  assert.equal(result.profileSource, 'snapshot');
});

// -------------------------------------------------------------- howto ----

const howto = { kind: 'github-trending', windows: 'weekly', angle: 'repo-howto', workflowScope: 'studio-repo-howto' };
const howtoNew = { ...howto, limit: 1, onlyNew: true, template: 'slide-mixed-a', action: 'run', dedupPolicy: 'source_only' };

/** An install video: `order` gives the lines of the two code scenes. */
const installAnswer = (order) => {
  const scenes = [
    { type: 'title', data: { heading: 'foo', subheading: 'Hướng dẫn cài', repoPath: 'acme/foo' } },
    { type: 'workflow', data: { heading: 'Các bước', nodes: [{ id: 'a', label: 'Cài' }, { id: 'b', label: 'Chạy' }], edges: [] } },
    ...order.map((line) => ({ type: 'code', data: { heading: 'Lệnh', lang: 'bash', lines: [line] } })),
    ...Array.from({ length: 4 }, (_, index) => (index % 2 ? { type: 'title', data: { heading: `Ý ${index}`, subheading: 'Chi tiết' } }
      : { type: 'bullets', data: { heading: `Ý ${index}`, items: [{ text: 'Một ý' }] } })),
  ];
  return JSON.stringify({
    lang: 'vi', title: 'Cài foo', tiktokMetadata: { title: 'Cài foo', hashtags: ['kit'], description: 'Mô tả.' },
    slides: scenes.map((scene, index) => ({ id: `s${index + 1}`, motion: 'standard', ...scene,
      narration: `${Array.from({ length: 50 }, (_, word) => `s${index}từ${word}`).join(' ')}.` })),
  });
};

test('V32-I: only a repository with an install and a run command is returned', async (t) => {
  const { app, root } = await project(t, { pages: { weekly: [
    { ...foo, name: 'a/none', readme: readmeOf('none', { commands: [] }) }, { ...foo, name: 'a/lib', readme: readmeOf('lib', { commands: ['pip install foo'] }) }, foo,
  ] } });
  const result = await app.collect({ ...howto, limit: 3 });
  assert.deepEqual(result.items.map(({ sourceKey }) => sourceKey), ['github:acme/foo']);
  assert.equal(result.provenance.angleMismatchCount, 2);
  assert.equal((await readdir(join(root, 'data', 'snapshots'))).length, 1);
  assert.equal((await app.getSnapshot(result.items[0].snapshotId)).angle, 'repo-howto');
  assert.deepEqual(classifyCommands(readmeOf('foo')), { install: ['npm install -g foo'], run: ['foo init'] });
  assert.deepEqual(classifyCommands('```sh\nnpx foo # start\n```'), { install: ['npx foo'], run: ['npx foo'] });
});

test('V32-I: nothing left is no_angle_match, and at most 15 READMEs are read', async (t) => {
  const weekly = Array.from({ length: 18 }, (_, index) => ({ name: `o${index}/r${index}`, readme: readmeOf('x', { commands: [] }) }));
  const { app, hits } = await project(t, { pages: { weekly } });
  const result = await app.collect(howto);
  assert.deepEqual([result.items, result.provenance.shortfall.reason], [[], 'no_angle_match']);
  assert.equal(hitsOf(hits, 'raw.githubusercontent.com'), 15);
});

test('V32-B: a repository with a video of the last seven days waits, and each gets one install video', async (t) => {
  const { app, config, prompts, clock } = await writingProject(t, { pages: { weekly: [bar, foo] } },
    [installAnswer(['npm install -g foo', 'foo init'])], { clock: fakeClock({ date: DATE }) });
  await reserve(config, 'github:acme/foo', { daysAgo: 8, rendered: true });
  await reserve(config, 'github:beta/bar', { rendered: true });
  const first = await app.collect(howtoNew);
  assert.deepEqual(first.items.map(({ sourceKey }) => sourceKey), ['github:acme/foo']);
  assert.equal(first.provenance.recentlyUsedCount, 1);
  const options = { workflowScope: 'studio-repo-howto', dedupPolicy: 'source_only' };
  assert.equal((await app.generate(request(first.items[0].snapshotId, 'slide-mixed-a'), options)).state, 'completed');
  assert.match(prompts[0], /hướng dẫn cài đặt/u);

  const second = await app.collect(howtoNew);
  assert.deepEqual([second.items, second.provenance.alreadyUsedCount, second.provenance.recentlyUsedCount, second.provenance.shortfall.reason], [[], 1, 1, 'no_angle_match']);
  assert.equal((await app.collect({ ...howtoNew, recentDays: 0 })).items[0].sourceKey, 'github:beta/bar');
  await clock.sleep(8 * 24 * HOUR);
  const later = await app.collect(howtoNew);
  assert.equal(later.items[0].sourceKey, 'github:beta/bar');
  await app.generate(request(later.items[0].snapshotId, 'repo-card'), options).catch(() => {});
  const used = await app.collect(howtoNew);
  assert.deepEqual([used.provenance.alreadyUsedCount, used.provenance.shortfall.reason], [2, 'sources_exhausted'], 'every repository has its install video');
});

test('V32-N: an install video shows the install command first', async (t) => {
  const { app, prompts } = await writingProject(t, { pages: { weekly: [foo] } },
    [installAnswer(['foo init', 'npm install -g foo']), installAnswer(['npm install -g foo', 'foo init'])]);
  const { items: [item] } = await app.collect(howto);
  assert.equal((await app.generate(request(item.snapshotId, 'slide-mixed-a'))).state, 'completed');
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /Dựng bài hướng dẫn cài đặt và chạy thử repo dài 150 đến dưới 180 giây gồm 7–12 cảnh/u);
  assert.match(prompts[0], /Lệnh chạy để đưa vào cảnh code: \["foo init"\]/u);
  assert.doesNotMatch(prompts[0], /bài giới thiệu repo/u);
  assert.match(prompts[1], /Đưa lệnh cài đặt lên trước lệnh chạy đầu tiên/u);
});

const blocks = (...list) => `# foo\n\n${list.map(([label, ...lines]) => ['```' + label, ...lines, '```'].join('\n')).join('\n\nThen:\n\n')}`;

test('V32-N: usage in a later block is a run command, and output is not', () => {
  const run = (text) => classifyCommands(text).run;
  assert.deepEqual(run(blocks(['sh', 'npm install -g foo'], ['bash', 'foo init'], ['sh', 'npm run dev'])), ['foo init', 'npm run dev']);
  assert.deepEqual(run(blocks(['sh', 'foo init'], ['sh', 'npm install -g foo'])), [], 'before the install it is unknown');
  assert.deepEqual(run(blocks(['sh', 'npm install -g foo'], ['console', '$ foo scan', 'found 3 files'])), ['foo scan']);
  assert.deepEqual(run(blocks(['sh', 'npm install -g foo'], ['', 'src/', '  index.js'], ['', '$ foo init'], ['json', '{}'])), ['foo init']);
  assert.deepEqual(run('Install with `pip install foo`.\n\n```sh\nfoo scan\n```'), ['foo scan']);
  assert.deepEqual(run('```sh\nfoo scan\n```\nInstall with `pip install foo`.'), []);

  const source = { angle: 'repo-howto', sourceKey: 'github:acme/foo', provenance: { repo: { displayName: 'acme/foo' } },
    text: blocks(['sh', 'npm install -g foo'], ['sh', 'foo init']) };
  const plan = (...lines) => ({ scenes: [{ kind: 'repo', repository: 'acme/foo' }, { kind: 'workflow' }, ...lines.map((line) => ({ kind: 'code', lines: [line] })),
    ...Array.from({ length: 4 }, () => ({ kind: 'title' }))].map((layout, index) => ({ layout, narration: `Cảnh ${index}.` })) });
  assert.ok(validateTrendingPlan(plan('npm install -g foo', 'foo init'), source, 1, true) > 0);
  assert.throws(() => validateTrendingPlan(plan('foo init', 'npm install -g foo'), source, 1, true), /Đưa lệnh cài đặt lên trước/u);
});

test('V32-I: a repository whose install commands are too long for a code scene is skipped', async (t) => {
  const long = `npm install ${'@acme/long-package-name '.repeat(6)}`.trim();
  const { app } = await project(t, { pages: { weekly: [
    { ...foo, name: 'a/long', readme: readmeOf('long', { commands: [long, 'npm run dev'] }) },
    { ...foo, name: 'a/both', readme: readmeOf('both', { commands: [long, 'pip install both', 'both init'] }) },
  ] } });
  const result = await app.collect({ ...howto, limit: 2 });
  assert.deepEqual([result.items.map(({ sourceKey }) => sourceKey), result.provenance.angleMismatchCount], [['github:a/both'], 1]);
  assert.equal(hasShowableInstall(`\`\`\`sh\nnpm install \\\n  ${'@acme/long-package-name \\\n  '.repeat(6)}foo\n\`\`\``), true, 'several short lines fit');
});

test('V32-N: the install guide reaches both steps of repo-tour, and other snapshots keep their prompt', async (t) => {
  const camera = JSON.parse(cameraAnswer({ points: 3, words: 128 }));
  delete camera.contentPoints;
  const page = tourPage(5).replace('<h2', '<div class="github-intro"><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg><p class="github-repo-name text-5xl">acme/foo</p><p class="text-5xl">12.3k stars</p><p class="text-5xl">812 forks</p></div><h2');
  const { app, prompts } = await writingProject(t, { pages: { weekly: [foo] } }, (prompt) => (prompt.includes('Page phase.') ? page : JSON.stringify(camera)));
  const { items: [item] } = await app.collect(howto);
  assert.equal((await app.generate(request(item.snapshotId, 'repo-tour'))).state, 'completed');
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /Page phase\./u);
  assert.match(prompts[0], /Dựng bài hướng dẫn cài đặt và chạy thử repo/u);
  assert.match(prompts[0], /Stars gained \(weekly\): 1251/u);
  assert.match(prompts[1], /Camera phase\./u);
  assert.match(prompts[1], /Dựng bài hướng dẫn cài đặt và chạy thử repo/u);
  assert.match(trendingPrompt(1, '', readmeOf('foo')), /^Dựng bài giới thiệu repo 150/u);
  assert.match(trendingPrompt(1, '', readmeOf('foo'), undefined, { content: true, angle: 'repo-howto' }), /^Dựng bài hướng dẫn cài đặt và chạy thử repo, mở đầu/u);
});

test('V32: the stars gained can stand in a chart', () => {
  const source = { sourceKey: 'github:acme/foo', provenance: { repo: { displayName: 'acme/foo', stars: 1, starsGained: 1251 } }, text: '# Foo' };
  const plan = (value) => ({ scenes: [{ kind: 'repo', repository: 'acme/foo' }, { kind: 'workflow' }, { kind: 'stat', value },
    ...Array.from({ length: 4 }, () => ({ kind: 'title' }))].map((layout, index) => ({ layout, narration: `Cảnh ${index}.` })) });
  assert.ok(validateTrendingPlan(plan(1251), source, 1, true) > 0);
  assert.throws(() => validateTrendingPlan(plan(1252), source, 1, true), /số liệu biểu đồ/u);
});

test('V32-P: bad flags exit with 2 before any request', async (t) => {
  const { configPath, root, env } = await collectorProject(t);
  const cli = async (...args) => {
    const { stdout, code = 0 } = await exec(process.execPath, [cliPath, ...args, '--config', configPath, '--json'],
      { cwd: root, env: { ...process.env, ...env } }).catch((error) => error);
    return { code, ...JSON.parse(stdout) };
  };
  const trending = ['collect', '--collector', 'github-trending'];
  const scoped = [...trending, '--angle', 'repo-howto', '--workflow-scope', 'howto'];
  // A request would reach this private address and fail with unsafe_source.
  const noRequest = ['--trending-base-url', 'http://127.0.0.1:1/trending'];
  for (const [args, message] of [
    [[...trending, '--angle', 'repo-howto'], '--angle requires --workflow-scope other than default'],
    [[...trending, '--angle', 'repo-howto', '--workflow-scope', 'default'], '--angle requires --workflow-scope other than default'],
    [[...trending, '--angle', 'news', '--workflow-scope', 'howto'], '--angle must be repo-howto'],
    [[...scoped, '--recent-days', '91'], '--recent-days must be an integer between 0 and 90'],
    [[...scoped, '--recent-days', '1.5'], '--recent-days must be an integer between 0 and 90'],
    [[...trending, '--recent-days', '7'], '--recent-days requires --angle'],
    [['collect', '--collector', 'github-compare', '--angle', 'repo-howto', '--workflow-scope', 'howto'], '--angle and --recent-days require --collector github-trending'],
    [['collect', '--collector', 'github-compare', '--limit', '2'], '--limit must be 1 for the github-compare collector'],
  ]) {
    const { code, error } = await cli(...args, ...noRequest);
    assert.deepEqual([code, error?.code, error?.message], [2, 'invalid_arguments', message]);
  }
  const weekly = await cli('collect', '--collector', 'weekly', '--angle', 'repo-howto', '--workflow-scope', 'howto');
  assert.deepEqual([weekly.code, weekly.error.code], [2, 'invalid_arguments']);
  const { data } = await cli('ai-profiles');
  assert.deepEqual([data.supportsGithubCompare, data.supportsRepoHowto], [true, true]);
});
