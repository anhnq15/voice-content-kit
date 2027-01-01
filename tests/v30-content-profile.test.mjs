import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { createApp, loadConfig } from '../src/app/index.mjs';
import { validate } from '../src/contracts/index.mjs';
import { CONTENT_KINDS, contentProfile, PROFILE_VERSION } from '../src/services/content-profile.mjs';
import { contentFacts } from '../src/services/content-units.mjs';
import { sha256 } from '../src/services/files.mjs';
import { builtInTemplates, selectTemplate } from '../src/services/template.mjs';
import { rankTemplates } from '../src/services/template-recommend.mjs';
import { assertTrendingSource } from '../src/services/trending-editorial.mjs';

const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const fixture = async (name) => JSON.parse(await readFile(new URL(`../fixtures/v1/content-profile/${name}.json`, import.meta.url), 'utf8'));
const entries = await fixture('snapshots');
/** Entry by its number in the spec. */
const entry = (number) => structuredClone(entries[number - 1].snapshot);
const withText = (snapshot, text) => ({
  ...snapshot, text, sha256: sha256(text), sourceHash: sha256(text), textBytes: Buffer.byteLength(text),
});
const article = (title, text) => contentProfile({ sourceKey: 'https://news.example.com/x', kind: 'url', provenance: { title }, text });
const refs = (...ids) => ids.map((id) => `${id}@${{ 'repo-card': '1.1.0', 'repo-tour': '2.0.0', 'repo-frame': '2.0.0' }[id] ?? '1.0.0'}`);

const BEST_FOR = {
  'repo-card': ['repo-intro'],
  'repo-frame': ['repo-intro'],
  'frame-build-minimal': ['repo-intro'],
  'repo-tour': ['repo-intro', 'repo-howto'],
  'slide-mixed-a': ['repo-howto', 'news-data', 'cve-alert', 'cve-digest', 'weekly-digest'],
  'frame-decision-tree': ['repo-howto'],
  'vfx-text-cursor': ['repo-howto'],
  'frame-compare-a-b': ['repo-compare', 'compare'],
  'frame-compare-a-b-cobalt': ['repo-compare', 'compare'],
  'frame-compare-a-b-editorial': ['repo-compare', 'compare'],
  'frame-compare-a-b-forest': ['repo-compare', 'compare'],
  'frame-compare-a-b-sunset': ['repo-compare', 'compare'],
  'frame-kinetic-type': ['news-brief'],
  'frame-bold-signal': ['news-brief'],
  'editorial-chibi-vertical': ['news-brief'],
  'frame-glitch-title': ['news-brief', 'cve-alert'],
  'frame-bold-poster': ['cve-alert'],
  'frame-pentagram-stat': ['news-data', 'cve-alert'],
  'frame-data-chart-nyt': ['news-data', 'cve-digest', 'weekly-digest'],
  'frame-nyt-graph': ['news-data'],
  'html-tour-generated': ['news-explainer', 'cve-digest', 'weekly-digest'],
  'frame-takram-organic': ['news-explainer'],
  'frame-swiss-grid': ['news-explainer'],
  'editorial-vertical': ['news-brief', 'weekly-digest'],
  'frame-ai': ['news-brief', 'news-explainer'],
  'frame-electric-studio': ['news-brief'],
  'frame-creative-voltage': ['news-brief'],
  'frame-vignelli': ['news-brief'],
};

function runCli(args, { cwd, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.resume();
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, ...validate('command-result/v1', JSON.parse(stdout), 'command-result/v1') }));
  });
}

async function createProject(t, { templateDirs, dependencies } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-v30-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'inputs'), { recursive: true });
  const configPath = join(root, 'contentkit.yaml');
  await writeFile(configPath, stringify({
    schemaVersion: 1,
    ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: 'http://127.0.0.1:1', workspaceId: 'v30-test', provider: 'codex', tokenEnv: 'TEST_V30_TOKEN', stream: false,
    } } },
    ...(templateDirs && { paths: { templateDirs } }),
  }));
  const env = { TEST_V30_TOKEN: 'secret-v30-token' };
  const config = await loadConfig(configPath, { cwd: root, env });
  const snapshotsDir = join(root, 'data', 'snapshots');
  const app = createApp(config, dependencies);
  const fileOf = (snapshotId) => join(snapshotsDir, `${snapshotId}.json`);
  /** Store a snapshot as `collect` would, or without its profile when `profile` is null. */
  const store = async (snapshot, profile = contentProfile(snapshot)) => {
    await mkdir(snapshotsDir, { recursive: true });
    await writeFile(fileOf(snapshot.snapshotId), JSON.stringify({ ...snapshot, ...(profile !== null && { profile }) }));
    return snapshot.snapshotId;
  };
  const recommend = async (snapshot, candidates, options = {}) => app.recommendTemplates({
    snapshotId: await store(snapshot), candidates, ...options,
  });
  const cli = (...args) => runCli([...args, '--config', configPath, '--json'], { cwd: root, env });
  return { root, app, config, store, recommend, cli, fileOf, snapshotsDir };
}

const scores = ({ candidates }) => Object.fromEntries(candidates.map(({ template, score }) => [template.split('@')[0], score]));
const reasons = ({ rejected }) => Object.fromEntries(rejected.map(({ template, reason }) => [template.split('@')[0], reason]));

test('V30-A: the 20 labeled snapshots get their kinds in order', () => {
  assert.equal(entries.length, 20);
  for (const { name, snapshot, kinds } of entries) {
    const before = JSON.stringify(snapshot);
    const profile = contentProfile(snapshot);
    assert.deepEqual(profile.kinds, kinds, name);
    assert.equal(profile.version, PROFILE_VERSION);
    assert.equal(Object.keys(profile.signals).length, 10, name);
    assert.equal(JSON.stringify(snapshot), before, 'the function is pure');
  }
  const signals = (number) => contentProfile(entry(number)).signals;
  assert.equal(signals(13).numbers, 5);
  assert.equal(signals(15).numbers, 0, 'versions, years, dates and CVE IDs are not figures');
  assert.equal(signals(6).items, 2);
  assert.equal(signals(10).items, 6);
  assert.deepEqual([signals(4).hasInstallCommand, signals(4).hasRunCommand], [true, false]);
});

test('V30-A: figures, commands and titles follow the rules', () => {
  const numbers = (text) => article('Plain', text).signals.numbers;
  for (const [text, expected] of [
    ['$57 billion, € 12 and £3.50', 3],
    ['40 nghìn, 3 triệu, 1,5 tỷ, 70B and 10k', 5],
    ['20 %, 5‰, 12 percent, 7 phần trăm, 3 times, 2 lần, 4x', 7],
    ['16 GB, 5 ms, 3 nm, 5 GHz, 65 W, 75 kWh, 400 km, 2 kg, 5000 mAh', 9],
    ['300 users, 12 công ty, 9 người dùng, 5 jobs', 4],
    ['24.990.000 and 1,250 and 12345', 3],
    ['34% then 34 % again', 1],
    ['In 2026 people bought iPhone 18. Năm 2025 công ty ra mắt GPT-5 users. Galaxy S27, v1.20 x and 26.1.0', 0],
    ['https://example.com/50% `30%` CVE-2026-12345 2026-12-30', 0],
  ]) assert.equal(numbers(text), expected, text);

  const commands = (text) => {
    const { hasInstallCommand, hasRunCommand } = article('Plain', text).signals;
    return [hasInstallCommand, hasRunCommand];
  };
  const shell = (label, ...lines) => ['```' + label, ...lines, '```'].join('\n');
  for (const [text, expected] of [
    ['Run `npm install` first.', [false, false]],
    [shell('bash', '$ npm i foo', '# comment', 'cd foo', 'export A=1', 'mkdir x', 'source .env'), [true, false]],
    [shell('sh', 'git clone https://example.com/a', 'cd a', 'npm install'), [true, false]],
    [shell('console', '$ pip install foo', '$ foo --help'), [true, true]],
    [shell('sh', 'pip install \\', '  foo bar'), [true, false]],
    [shell('python', 'pip install foo', 'import foo'), [true, false]],
    [shell('', 'foo init', 'npm install -g foo'), [true, false]],
    ['Use `uvx foo` or nothing.', [true, true]],
    [['```pip install foo```', '', shell('sh', 'pip install foo', 'foo init')].join('\n'), [true, true]],
    [shell('`md', '```sh', 'npm install foo', '```', '# x').replace(/```$/u, '````'), [true, false]],
    [shell('', 'docker compose up'), [true, true]],
    [shell('sh', 'curl -fsSL https://example.com/i.sh | sh'), [true, false]],
    [shell('sh', 'curl https://example.com/api'), [false, true]],
    [shell('sh', 'npm run build'), [false, true]],
  ]) assert.deepEqual(commands(text), expected, text);

  const figures = 'Revenue rose 34% at Example Labs to $57 billion. GitHub sold 6 million units in Berlin.';
  const span = article('Plain', `\`\`\`pip install foo\`\`\`\n\n${figures}`);
  assert.deepEqual([span.signals.numbers, span.signals.contentUnits, span.signals.hasInstallCommand], [3, 2, true],
    'a one-line span in three backticks does not open a block');

  const long = 'Nothing special happens in this line of plain words. '.repeat(20);
  for (const [title, kind] of [
    ['Profit compared with last year', 'news-brief'],
    ['CVS opens a shop', 'news-brief'],
    ['However small, it counts', 'news-brief'],
    ['A head-to-head of two phones', 'compare'],
    ['“Why” is a fair question', 'news-explainer'],
    ['Mã hóa đầu cuối LÀ GÌ', 'news-explainer'],
  ]) assert.deepEqual(article(title, long).kinds, [kind], title);
  assert.deepEqual(contentProfile({ sourceKey: 'x', kind: 'file', provenance: {}, text: `\n# How it works\n\n${long}` }).kinds,
    ['news-explainer'], 'without a title the first line counts');
});

test('V30-A: a long source is profiled in a moment and repeats are still found', () => {
  const sentences = Array.from({ length: 8000 }, (_, index) => `Foo${index} sells 12 items to Team${index} near Lake${index} every week.`);
  const text = [...sentences, sentences[0], sentences[1].replace('week', 'month')].join(' ');
  const started = performance.now();
  assert.equal(contentFacts({ sourceType: 'article', text }).length, 8000);
  article('Long', text);
  // One line each, as a hostile page could send them.
  for (const line of ['.'.repeat(40_000), `${'a'.repeat(40_000)} b. C`, 'Mr. A '.repeat(8_000)]) article('Long', line);
  assert.ok(performance.now() - started < 10_000);
});

test('V30-B: a CVE and a data article get a fitting template, and the last one used drops behind', async (t) => {
  const { recommend } = await createProject(t);
  const candidates = refs('frame-compare-a-b', 'editorial-chibi-vertical', 'slide-mixed-a', 'frame-data-chart-nyt', 'frame-pentagram-stat');
  const cve = await recommend(entry(7), candidates);
  assert.notEqual(cve.recommended, 'frame-compare-a-b@1.0.0');
  assert.equal(scores(cve)['frame-compare-a-b'], 0);

  const data = await recommend(entry(13), candidates, { styles: ['classic', 'swiss'] });
  assert.deepEqual(data.candidates.slice(0, 3).map(({ matchedKind }) => matchedKind), Array(3).fill('news-data'));
  assert.deepEqual(data.candidates.find(({ template }) => template.startsWith('slide-mixed-a')).settings, { mixedProfile: 'news', styleId: 'swiss' });
  assert.deepEqual(data.candidates.map(({ rank }) => rank), [1, 2, 3, 4, 5]);

  const again = await recommend(entry(13), candidates, { recent: [data.recommended] });
  assert.equal(again.candidates[2].template, data.recommended);
  assert.equal(again.candidates[2].score, 70);
});

test('V30-C: candidates that cannot show a news article are rejected with a reason', async (t) => {
  const { recommend } = await createProject(t);
  const result = await recommend(entry(13), [...refs('repo-card', 'ads-vertical', 'html-tour-chibi', 'frame-swiss-grid'), 'nope@1.0.0']);
  assert.deepEqual(result.rejected, [
    { template: 'repo-card@1.1.0', reason: 'repository_required' },
    { template: 'html-tour-chibi@1.0.0', reason: 'source_kind_unsupported' },
    { template: 'nope@1.0.0', reason: 'template_not_installed' },
  ]);
  assert.equal(scores(result)['ads-vertical'], 0);
  assert.deepEqual(reasons(await recommend(entry(13), refs('repo-tour', 'repo-frame'))),
    { 'repo-tour': 'repository_required', 'repo-frame': 'repository_required' });
});

test('V30-C: a broken pack is rejected and the others are ranked', async (t) => {
  const packs = await mkdtemp(join(tmpdir(), 'contentkit-v30-packs-'));
  t.after(() => rm(packs, { recursive: true, force: true }));
  await cp(join(builtInTemplates, 'slide-algorithm'), join(packs, 'broken'), { recursive: true });
  const file = join(packs, 'broken', 'template.yaml');
  await writeFile(file, (await readFile(file, 'utf8')).replace('id: slide-algorithm', 'id: broken').replace(/^prompt: .*$/mu, 'prompt: missing.md'));
  const { recommend } = await createProject(t, { templateDirs: [packs] });
  const result = await recommend(entry(13), refs('broken', 'slide-mixed-a'));
  assert.deepEqual(reasons(result), { broken: 'capability_unavailable' });
  assert.equal(result.recommended, 'slide-mixed-a@1.0.0');
});

test('V30-D: Trending rejections equal the check that run makes', async (t) => {
  const { recommend, config } = await createProject(t);
  const words = (count) => Array.from({ length: count }, (_, index) => `word${index}`).join(' ');
  const readme = withText(entry(1), `# Layout\n\n${words(129)}`);
  const candidates = refs('repo-card', 'repo-tour', 'frame-ai', 'editorial-chibi-vertical');
  for (const [snapshot, expected] of [
    [readme, { 'frame-ai': 'trending_unsupported', 'editorial-chibi-vertical': 'trending_unsupported' }],
    [entry(5), { 'repo-card': 'readme_too_short', 'frame-ai': 'trending_unsupported', 'editorial-chibi-vertical': 'trending_unsupported' }],
  ]) {
    assert.deepEqual(reasons(await recommend(snapshot, candidates)), expected);
    for (const reference of candidates) {
      const template = await selectTemplate({ template: reference }, config);
      const check = () => assertTrendingSource(snapshot, template, true);
      if (expected[reference.split('@')[0]]) assert.throws(check, reference);
      else assert.doesNotThrow(check, reference);
    }
  }
});

test('V30-E: an angle moves its kind to the front only when the content holds it', async (t) => {
  const { recommend } = await createProject(t);
  const candidates = refs('repo-card', 'repo-tour', 'slide-mixed-a');
  const plain = await recommend(entry(2), candidates);
  assert.equal(plain.angle, null);
  assert.equal(scores(plain)['slide-mixed-a'], 60);

  const howto = await recommend(entry(2), candidates, { angle: 'repo-howto', styles: ['classic', 'swiss'] });
  assert.deepEqual(howto.angle, { kind: 'repo-howto', applied: true });
  assert.deepEqual(scores(howto), { 'slide-mixed-a': 100, 'repo-tour': 100, 'repo-card': 60 });
  assert.deepEqual(howto.candidates.find(({ template }) => template.startsWith('slide-mixed-a')).settings, { mixedProfile: 'cli', styleId: 'classic' });
  assert.deepEqual(howto.profile, plain.profile, 'the profile itself does not change');

  const ignored = await recommend(entry(1), candidates, { angle: 'repo-howto' });
  assert.deepEqual(ignored.angle, { kind: 'repo-howto', applied: false });
  assert.deepEqual(ignored.candidates, (await recommend(entry(1), candidates)).candidates);
});

test('V30-F: a template used twice in the last three videos falls behind the second kind', async (t) => {
  const { recommend } = await createProject(t);
  const snapshot = { ...entry(2), sourceKey: 'github:acme/notes' };
  const result = await recommend(snapshot, refs('repo-tour', 'repo-card', 'slide-mixed-a'), { recent: refs('repo-tour', 'repo-tour', 'repo-card') });
  assert.deepEqual(scores(result), { 'repo-card': 90, 'slide-mixed-a': 60, 'repo-tour': 50 });
  assert.equal(result.recommended, 'repo-card@1.1.0');
});

test('V30-G: a match always stays above no match', () => {
  const manifests = [{ id: 'other', version: '1.0.0' }, { id: 'fits', version: '2.0.0', bestFor: ['news-brief'] }];
  const recent = ['fits@1.0.0', 'fits@2.0.0', 'fits@1.0.0'];
  const rank = (kinds, extra = {}) => rankTemplates({ sourceKey: 'x', kinds, manifests, recent, ...extra }).map(({ template, score }) => [template, score]);
  assert.deepEqual(rank(['news-brief']), [['fits@2.0.0', 40], ['other@1.0.0', 0]]);
  assert.deepEqual(rank(['compare', 'news-explainer', 'news-data', 'news-brief']), [['fits@2.0.0', 1], ['other@1.0.0', 0]]);
  assert.deepEqual(rank(['news-brief'], { recent: ['gone@1.0.0', 'other@1.0.0', 'x@1.0.0', 'fits@2.0.0'] }), [['fits@2.0.0', 100], ['other@1.0.0', -20]],
    'only three places count, and an unknown name has no effect');
});

test('V30-H: equal templates share the videos, whatever the order of the candidates', () => {
  const manifests = ['slide-mixed-a', 'frame-glitch-title', 'frame-bold-poster', 'frame-pentagram-stat']
    .map((id) => ({ id, version: '1.0.0', bestFor: BEST_FOR[id] }));
  const wins = new Map();
  let recent = [];
  for (let index = 0; index < 300; index++) {
    const input = { sourceKey: `CVE-2026-${1000 + index}`, kinds: ['cve-alert'], recent };
    const ranked = rankTemplates({ ...input, manifests });
    assert.deepEqual(rankTemplates({ ...input, manifests: [...manifests].reverse() }), ranked);
    const winner = ranked[0].template;
    wins.set(winner, (wins.get(winner) ?? 0) + 1);
    recent = [winner, ...recent].slice(0, 10);
  }
  assert.equal(wins.size, 4);
  for (const [template, count] of wins) assert.ok(count >= 60, `${template} won ${count} times`);
});

test('V30-I: a missing, old or damaged profile is computed in memory and the file stays as it is', async (t) => {
  const { app, store, fileOf } = await createProject(t);
  const snapshot = entry(13);
  const good = contentProfile(snapshot);
  const rank = async (profile) => {
    const snapshotId = await store(snapshot, profile);
    const before = await readFile(fileOf(snapshotId));
    const result = await app.recommendTemplates({ snapshotId, candidates: ['slide-mixed-a@1.0.0'] });
    assert.deepEqual(await readFile(fileOf(snapshotId)), before);
    return result;
  };
  for (const profile of [null, { ...good, version: 0 }, { ...good, kinds: 'x' }, { ...good, kinds: [] }, { ...good, kinds: ['news'] },
    { ...good, signals: { ...good.signals, words: '200' } }, { version: 1, kinds: ['news-brief'] }, 'x']) {
    const result = await rank(profile);
    assert.equal(result.profileSource, 'computed', JSON.stringify(profile));
    assert.deepEqual(result.profile, good);
  }
  assert.equal((await rank({ ...good, signals: { ...good.signals, later: 1 } })).profileSource, 'snapshot', 'new signals keep the version');
});

test('V30-J: every collector stores the profile it returns, and no prompt holds it', async (t) => {
  const now = '2026-12-31T12:00:00.000Z';
  const body = 'Example Labs shipped 40 devices to Berlin and Hanoi this week. The team at GitHub checked 12 reports before the launch.';
  const feed = (title) => `<rss version="2.0"><channel><title>Feed</title><item><title>${title}</title><guid isPermaLink="false">${title}</guid>
    <link>https://news.example.test/${title.length}</link><pubDate>Thu, 31 Dec 2026 01:00:00 GMT</pubDate><description>${body}</description></item></channel></rss>`;
  const readme = `# Demo\n\n${'Demo reads a project folder and writes one clear report for the team. '.repeat(12)}\n\n\`\`\`sh\nnpx demo init\n\`\`\``;
  const prompts = [];
  const { root, app, fileOf } = await createProject(t, { dependencies: {
    fetch: async (url, options) => {
      if (options?.body) prompts.push(String(options.body));
      return new Response('{}', { status: 400, headers: { 'content-type': 'application/json' } });
    },
    source: {
      lookupFn: async () => [{ address: '93.184.215.14', family: 4 }],
      request: async (url) => {
        const trending = url.hostname === 'github.com';
        const text = trending ? '<html><body><article class="Box-row"><h2 class="h3"><a href="/org/demo">org / demo</a></h2><p>Demo tool</p></article></body></html>'
          : url.hostname.includes('githubusercontent') ? readme : `<main><h1>Example</h1><p>${body}</p></main>`;
        return Object.assign(Readable.from([Buffer.from(text)]), {
          statusCode: 200, headers: { 'content-type': text === readme ? 'text/plain' : 'text/html' },
        });
      },
    },
  } });
  await writeFile(join(root, 'inputs', 'brief.md'), `# How it works\n\n${body}`);
  await writeFile(join(root, 'inputs', 'empty.md'), ' ');
  await writeFile(join(root, 'inputs', 'feed.xml'), feed('Example item'));
  await writeFile(join(root, 'inputs', 'cve.json'), JSON.stringify({ advisories: [{
    cveId: 'CVE-2026-10001', title: 'CVE-2026-10001: Example flaw', publishedAt: '2026-12-31T01:00:00Z', severity: 'high', cvssScore: 8.8,
    summary: 'Example Gateway before 2.0 mishandles session tokens.',
    advisoryUrl: 'https://nvd.nist.gov/vuln/detail/CVE-2026-10001', remediationUrl: 'https://vendor.example.test/patches/1',
  }] }));
  const news = { kind: 'collector', referenceTimeUtc: now, feeds: [{ id: 'feed', file: 'inputs/feed.xml' }] };
  for (const [input, kind, template] of [
    [{ kind: 'file', value: 'inputs/brief.md' }, 'news-explainer', 'slide-mixed-a'],
    [{ kind: 'file', value: 'inputs/empty.md' }, 'news-brief', null],
    [{ kind: 'rss-file', value: 'inputs/feed.xml' }, 'news-brief', 'html-tour-generated'],
    [{ ...news, collector: 'tech24' }, 'news-brief', 'frame-ai'],
    [{ ...news, collector: 'weekly', periodId: '2026-W53', topicGroup: 'ai' }, 'weekly-digest', 'editorial-vertical'],
    [{ ...news, collector: 'cve', feeds: [{ id: 'cve', file: 'inputs/cve.json' }] }, 'cve-alert', 'slide-mixed-a'],
    [{ kind: 'github-trending', limit: 1 }, 'repo-intro', 'repo-card'],
  ]) {
    const label = JSON.stringify(input);
    const { items } = await app.collect(input);
    assert.equal(items.length, 1, label);
    const [item] = items;
    const file = JSON.parse(await readFile(fileOf(item.snapshotId), 'utf8'));
    assert.deepEqual(item.profile, file.profile, label);
    assert.deepEqual(file.profile, contentProfile(file), label);
    assert.equal(item.profile.kinds[0], kind, label);
    assert.ok(Number.isInteger(item.profile.signals.contentUnits), label);
    assert.equal('contentUnits' in item || 'contentUnits' in file, false, label);
    assert.equal('profile' in file.provenance, false);
    if (!template) {
      assert.equal(item.state, 'needs_review');
      continue;
    }
    assert.equal(item.state, 'ready', label);
    const before = prompts.length;
    await assert.rejects(app.generate({ template, language: 'vi', source: { kind: 'snapshot', value: item.snapshotId } }), label);
    assert.ok(prompts.length > before, `a prompt was sent for ${label}`);
  }
  for (const prompt of prompts) assert.doesNotMatch(prompt, /\\*"(?:kinds|hasInstallCommand)\\*"/u);

  const checked = await app.collect({ kind: 'file', value: 'inputs/brief.md' }, { durationPolicy: 'content' });
  assert.equal(checked.items[0].profile.signals.contentUnits, checked.items[0].contentUnits, 'the counted value is copied');
});

test('V30-K: no candidate left is an answer and matches the Studio fixture', async (t) => {
  const { store, cli } = await createProject(t);
  const snapshotId = await store(entry(12));
  const { code, ...envelope } = await cli('templates', 'recommend', '--snapshot-id', snapshotId,
    '--candidates', 'repo-card@1.1.0,html-tour-chibi@1.0.0', '--request-id', 'v30-no-candidate');
  assert.equal(code, 0);
  assert.equal(envelope.data.recommended, null);
  assert.deepEqual(envelope.data.candidates, []);
  assert.deepEqual(envelope, await fixture('templates-recommend.no-candidate'));
});

test('V30-L: bad flags exit with 2, an unusable snapshot with 3, and nothing is written', async (t) => {
  const { root, store, cli, snapshotsDir } = await createProject(t);
  const snapshotId = await store(entry(13));
  const held = await store({ ...entry(12), state: 'needs_review' });
  const before = await readdir(join(root, 'data'), { recursive: true });
  const mixed = 'slide-mixed-a@1.0.0';
  const call = async (...flags) => {
    const { code, ok, error } = await cli('templates', 'recommend', ...flags);
    return ok ? [code] : [code, error.code];
  };
  const bad = [2, 'invalid_arguments'];
  for (const flags of [
    [],
    ['--candidates', Array.from({ length: 21 }, (_, index) => `pack-${index}@1.0.0`).join()],
    ['--candidates', `${mixed},${mixed}`],
    ['--candidates', 'slide-mixed-a'],
    ['--candidates', mixed, '--angle', 'funny'],
    ['--candidates', mixed, '--recent', Array(11).fill(mixed).join()],
    ['--candidates', mixed, '--recent', 'slide-mixed-a'],
  ]) assert.deepEqual(await call('--snapshot-id', snapshotId, ...flags), bad, flags.join(' '));
  assert.deepEqual(await call('--candidates', mixed), bad, 'no snapshot');
  const angle = await cli('templates', 'recommend', '--snapshot-id', snapshotId, '--candidates', mixed, '--angle', 'funny');
  assert.equal(angle.error.message, `--angle must be one of: ${CONTENT_KINDS.join(', ')}`);
  assert.deepEqual(await call('--snapshot-id', 'snap-unknown', '--candidates', mixed), [3, 'snapshot_not_found']);
  assert.deepEqual(await call('--snapshot-id', held, '--candidates', mixed), [3, 'snapshot_needs_review']);

  const repeat = ['--snapshot-id', snapshotId, '--candidates', mixed, '--recent', '', '--request-id', 'v30-repeat'];
  assert.deepEqual(await call(...repeat), [0]);
  assert.deepEqual(await call(...repeat), [0]);
  assert.deepEqual(await readdir(join(root, 'data'), { recursive: true }), before, 'the command only reads');

  const file = join(snapshotsDir, `${snapshotId}.json`);
  await writeFile(file, (await readFile(file, 'utf8')).replace('Revenue', 'Income'));
  assert.deepEqual(await call('--snapshot-id', snapshotId, '--candidates', mixed), [3, 'snapshot_corrupt']);
});

test('V30-M: the built-in templates declare bestFor as listed, and the flag is on', async (t) => {
  const { cli } = await createProject(t);
  const { data } = await cli('templates', 'list', '--details');
  assert.equal(data.templates.length, 41);
  assert.equal(Object.keys(BEST_FOR).length, 28);
  for (const { id, bestFor } of data.templates) assert.deepEqual(bestFor, BEST_FOR[id] ?? [], id);
  for (const kind of CONTENT_KINDS) {
    assert.ok(data.templates.filter(({ bestFor }) => bestFor.includes(kind)).length >= 3, kind);
  }
  const schema = JSON.parse(await readFile(new URL('../src/contracts/template.v1.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(schema.properties.bestFor.items.enum, CONTENT_KINDS);
  assert.equal((await cli('ai-profiles')).data.supportsTemplateRecommend, true);
});

test('V30-N: templates check names a wrong bestFor value and accepts a pack without the field', async (t) => {
  const { root } = await createProject(t);
  const pack = join(root, 'pack');
  await cp(join(builtInTemplates, 'slide-mixed-a'), pack, { recursive: true });
  const file = join(pack, 'template.yaml');
  const { bestFor, ...manifest } = parse(await readFile(file, 'utf8'));
  assert.ok(bestFor);
  const check = async (value) => {
    await writeFile(file, stringify({ ...manifest, ...(value && { bestFor: value }) }));
    return runCli(['templates', 'check', '--path', pack, '--json'], { cwd: root });
  };
  const rejected = await check(['news']);
  assert.equal(rejected.ok, false);
  assert.match(rejected.error.message, /\/bestFor\/0/u);
  assert.equal((await check()).ok, true);
});

test('V30-O: the example of the spec equals the Studio fixture', async (t) => {
  const { store, cli } = await createProject(t);
  const snapshotId = await store(entry(7));
  const { code, ...envelope } = await cli('templates', 'recommend', '--snapshot-id', snapshotId, '--candidates',
    refs('repo-card', 'frame-compare-a-b', 'html-tour-generated', 'slide-mixed-a', 'frame-glitch-title').join(),
    '--recent', 'slide-mixed-a@1.0.0', '--request-id', 'v30-example');
  assert.equal(code, 0);
  const expected = await fixture('templates-recommend.ranked');
  // The fixture is the answer of a kit without V38, which adds a style.
  for (const candidate of envelope.data.candidates) {
    delete candidate.style;
    delete candidate.settings.styleId;
  }
  assert.deepEqual({ ...envelope, requestId: expected.requestId }, expected);
});
