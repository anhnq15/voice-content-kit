import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  contentBudget, contentDurationGuidance, contentPlanViolations, speechBand, speechTarget,
} from '../src/services/content-duration.mjs';
import {
  contentSourceType, countContentUnits, evidenceOverlap, matchEvidence, splitSentences,
} from '../src/services/content-units.mjs';
import { selectReadmeEvidence } from '../src/services/trending-editorial.mjs';
import { facts } from './support/content-plans.mjs';

const count = (sourceType, text, sections) => countContentUnits({ sourceType, text, sections });
const words = (n, key) => Array.from({ length: n }, (_, index) => `${key}${index}`).join(' ');

test('V29-I: countContentUnits gives the listed counts for articles, README files, CVE records and digests', () => {
  assert.equal(count('article', 'OpenAI released Foo 2 on Tuesday. The model costs $0.15 per million tokens, e.g. half the price of Foo 1. '
    + 'It is faster and easier to use. Developers at Shopify tested it for three weeks. OpenAI released Foo 2 on Tuesday!'), 3);
  assert.equal(count('article', 'Google ra mắt công cụ mới cho lập trình viên. Công cụ này chạy nhanh hơn 40% so với bản cũ. '
    + 'Theo TS. Nguyễn Văn An, nhóm đã thử trên 12 dự án. Đây là một bước tiến rất lớn cho cộng đồng. '
    + 'Cài bằng `npm install foo-cli` rồi chạy thử ngay.'), 3);
  assert.equal(count('article', 'This is a great time to build software. Teams move fast and learn a lot. Everyone should try new tools.'), 0);
  assert.equal(count('article', ['The Verge reported that', 'Apple will open two stores.', '- Price: 99 USD per month for teams', '- Works offline',
    '```sh', '$ npm install foo', 'foo --help', '```'].join('\n')), 3);

  const license = '## License\n\n' + words(20, 'mit');
  const readme = ['# Foo', words(12, 'intro'), '## Install', '```sh\nnpm install foo\n```', '## How it works', words(16, 'step'),
    '## Demo', 'See it live', license].join('\n\n');
  assert.equal(count('repo', readme), 3);

  const cve = ['# CVE Advisory: CVE-2026-1', 'Published (UTC): 2026-12-30T00:00:00Z', 'Severity: HIGH / CVSS 8.8',
    'Known Exploited (CISA KEV): 2026-12-31', '', '## Impact Summary', 'Attackers can read files.', '',
    '## Affected Products & Versions', '- acme foo 1.0', '- acme foo 1.1', '- acme foo-server < 2.0', '',
    '## Defensive Guidance & Remediation', 'Update to 2.0.', '- Remediation: https://acme.example/fix', '',
    '## Verified Advisory Sources', '- https://acme.example/advisory'].join('\n');
  assert.equal(count('cve', cve), 6);
  assert.equal(count('cve', ['# CVE Advisory: CVE-2026-2', 'Published (UTC): unknown', 'Severity: HIGH', '', '## Impact Summary',
    'Pending verification from approved advisory sources.', '', '## Affected Products & Versions', '- Not specified in approved advisories.', '',
    '## Defensive Guidance & Remediation', '- Missing verified remediation advisory URL (requires review).'].join('\n')), 0);

  const digest = ['# Weekly Recap: W1 (ai)', 'Window (UTC): a to b', '', '1. Tin một', '   - Published (UTC): 2026-12-30', '   - Source: A', '',
    '2. Tin hai', '- Published (UTC): 2026-12-31', '', '3. Tin bị cắt'].join('\n');
  assert.equal(count('digest', digest), 2);
  assert.equal(count('topic', 'OpenAI released Foo 2 on Tuesday.'), null);
  for (let n = 1; n <= facts.length; n++) assert.equal(count('article', facts.slice(0, n).join(' ')), n, `fixture with ${n} facts`);
});

test('V29-I: an article stops at its references and skips headings, metadata, titles and abbreviations', () => {
  assert.equal(count('article', ['Published (UTC): 2026-12-30T00:00:00Z', 'Source: The Verge has 12 long words in it here', '# Foo 2 is here with 5 new features',
    'Foo 2 supports 12 languages from today.', '', '## Nguồn:', 'Foo 3 supports 99 other languages from today.'].join('\n')), 1);
  // A capitalized title has no plain name, and a month or "AI" is not a name.
  assert.equal(count('article', 'Why Every Team Should Learn Modern Software Design'), 0);
  assert.equal(count('article', 'This is what the AI team shared last Tuesday in May'), 0);
  assert.equal(count('article', 'This is what the Gemini team shared last week'), 1);
  assert.deepEqual(splitSentences('Theo PGS.TS. Trần B. Nam tại TP. Huế. "Rất tốt." Ông nói… Hết!'),
    ['Theo PGS.TS. Trần B. Nam tại TP. Huế.', '"Rất tốt."', 'Ông nói…', 'Hết!']);
});

test('V29-I: contentSourceType takes the first matching type, and a cut README is counted from its kept sections', () => {
  const type = (source) => contentSourceType(source);
  assert.equal(type({ kind: 'topic', collector: 'cve' }), 'topic');
  assert.equal(type({ kind: 'text', collector: 'weekly' }), 'digest');
  assert.equal(type({ kind: 'text', provenance: { items: [] } }), 'digest');
  assert.equal(type({ kind: 'url', collector: 'github-trending' }), 'repo');
  assert.equal(type({ kind: 'url', collector: 'cve' }), 'cve');
  assert.equal(type({ kind: 'url', provenance: { url: 'https://github.com/a/b' } }), 'article');

  const text = ['# Foo', words(300, 'intro'), '## Install', '```sh', 'npm install foo', ...Array.from({ length: 90 }, (_, index) => `line ${index}`), '```',
    '## Usage', words(200, 'usage')].join('\n');
  const cut = selectReadmeEvidence(text, 900);
  assert.equal(cut.sections.length, 3);
  assert.equal(cut.sections.join('\n\n'), cut.included);
  assert.equal(count('repo', cut.included, cut.sections), 3);
  assert.equal(selectReadmeEvidence(text, 1e6).sections.length, 3);
});

test('V29-D: matchEvidence finds copied text only, whatever its quotes, dashes, markup and line breaks', () => {
  const window = 'The model’s price — $0.15 per\nmillion tokens — is **half** the price of Foo 1.';
  assert.equal(typeof matchEvidence("The model's price - $0.15 per million tokens", window), 'object');
  assert.equal(matchEvidence('half the price of Foo', window), 'too_short');
  assert.equal(matchEvidence('is half the price of Foo 2', window), 'not_found');
  assert.equal(matchEvidence('he model’s price — $0.15 per million tokens', window), 'not_found', 'a match starts at a word');
  assert.equal(matchEvidence("The model's price - $0", window), 'too_short');
  assert.equal(matchEvidence('tokens now cost only about 0', 'Tokens now cost only about 0.15 USD'), 'not_found', 'a decimal number is not cut');
  assert.equal(typeof matchEvidence('“See the docs for all supported languages.”', '> - See [the docs](https://x.example/a) for <b>all</b> supported languages today'), 'object');

  const text = 'one two three four five six seven eight nine ten';
  const a = matchEvidence('one two three four five six', text);
  assert.ok(evidenceOverlap(a, matchEvidence('four five six seven eight nine', text), text) <= 0.5);
  assert.ok(evidenceOverlap(a, matchEvidence('three four five six seven eight', text), text) > 0.5);
});

test('V29-W: a CVE fact of 2 to 5 words is valid only when it is a whole line', () => {
  const window = '# CVE Advisory: CVE-2026-1\nSeverity: HIGH / CVSS 8.8\n\n## Impact Summary\nAttackers can read files.';
  assert.equal(typeof matchEvidence('Severity: HIGH / CVSS 8.8', window, { sourceType: 'cve' }), 'object');
  assert.equal(matchEvidence('CVSS 8.8', window, { sourceType: 'cve' }), 'too_short');
  assert.equal(matchEvidence('Severity: HIGH / CVSS 8.8', window), 'too_short', 'other types need 6 words');

  // A product line whose words also stand in the impact is its own passage, whatever its length.
  for (const product of ['Acme Foo 1.0', 'Acme Foo Enterprise Gateway Server 1.0']) {
    const impact = `${product} allows remote attackers to run code.`;
    const record = `# CVE Advisory: CVE-2026-1\n\n## Impact Summary\n${impact}\n\n## Affected Products & Versions\n- ${product}`;
    const [first, second] = [impact, `- ${product}`].map((evidence) => matchEvidence(evidence, record, { sourceType: 'cve' }));
    assert.ok(second.start >= first.end, product);
    assert.equal(evidenceOverlap(first, second, record), 0, product);
  }
});

const template = (manifest = {}, extra = {}) => ({ manifest: { outputSchema: 'slide-plan/v1', promptFormat: 'legacy-slides', ...manifest }, ...extra });

test('V29-I: the budget follows the facts, the template and the episode, and exempts ads and fixed pages', () => {
  const budget = (units, tpl = template(), rest = {}) => contentBudget({ template: tpl, source: { kind: 'text' }, units, ...rest });
  assert.deepEqual(budget(9), { applies: true, minPoints: 3, maxPoints: 9, minScenes: 5, maxScenes: 12 });
  assert.equal(budget(40).maxPoints, 10);
  assert.equal(budget(null, template(), { source: { kind: 'topic' } }).maxPoints, 6);
  assert.equal(budget(40, template(), { episode: { keyPoints: ['a', 'b'] } }).maxPoints, 3);
  assert.equal(budget(40, template(), { episode: { keyPoints: Array(5).fill('a') } }).maxPoints, 5);
  const tour = template({ outputSchema: 'tour-plan/v1', promptFormat: undefined, tourTheme: 'repo' }, { tourPages: new Map() });
  assert.equal(budget(12, tour).maxScenes, 14);
  assert.equal(budget(12, { ...tour, tourTiles: Array(7).fill({}) }).maxPoints, 5);
  assert.equal(budget(5, template({ outputSchema: 'ads-plan/v1' })).applies, false);
  assert.equal(budget(5, template({}, { frameAi: { adFilter: true } })).applies, false);
  assert.equal(budget(5, template({}, { framePack: {} })).applies, false);
  assert.equal(budget(5, template({}, { framePack: {} }), { editorial: true }).applies, true);
  assert.equal(budget(5, template({}, { framePack: {}, frameAi: {} })).applies, true);
  assert.equal(budget(5, template({}, { tourPages: new Map() })).applies, false);

  assert.deepEqual([3, 6, 10].map(speechTarget), [51, 90, 142]);
  const band = (points, outro) => Object.values(speechBand(points, outro)).map((value) => Number(value.toFixed(2)));
  assert.deepEqual([band(3, 2.63), band(6, 0), band(10, 10)], [[42.37, 63.75], [67.5, 112.5], [106.5, 170]]);
});

const body = (key) => `${words(17, key)} xong.`;
const validPlan = () => ({
  contentPoints: facts.slice(0, 3).map((evidence, index) => ({ id: `p${index + 1}`, claim: `Ý ${index + 1}`, evidence })),
  scenes: [
    { id: 's1', role: 'hook', narration: 'Mở đầu thật ngắn. Câu thứ hai.', layout: { heading: 'Tiêu đề ngắn' } },
    { id: 's2', role: 'context', pointIds: ['p1'], narration: body('a') },
    { id: 's3', role: 'mechanism', pointIds: ['p2'], narration: body('b') },
    { id: 's4', role: 'example', pointIds: ['p3'], narration: body('c') },
    { id: 's5', role: 'takeaway', narration: words(12, 'd') },
  ],
});

test('V29-V: a plan that breaks one content rule gets exactly one line, which names the scene or the point', () => {
  const options = {
    budget: { applies: true, minPoints: 3, maxPoints: 4, minScenes: 5, maxScenes: 7 }, sourceType: 'article', window: facts.join(' '),
  };
  assert.deepEqual(contentPlanViolations(validPlan(), options), []);
  const addScene = (plan, scene) => plan.scenes.splice(-1, 0, { role: 'example', pointIds: ['p1'], ...scene });
  const rules = {
    'opening role': [(plan) => { plan.scenes[0].role = 'context'; }, /s1.*hook/u],
    'opening sentences': [(plan) => { plan.scenes[0].narration += ' Câu thứ ba. '; }, /s1.*3 câu/u],
    'opening headline': [(plan) => { plan.scenes[0].layout.heading = words(10, 'h'); }, /s1.*10 từ/u],
    'too few scenes': [(plan) => { plan.scenes.splice(3, 1); plan.scenes[2].pointIds = ['p2', 'p3']; }, /4 cảnh/u],
    'too many scenes': [(plan) => { for (const key of ['x', 'y', 'z']) addScene(plan, { id: key, narration: body(key) }); }, /8 cảnh/u],
    'last role': [(plan) => { plan.scenes[4].role = 'evidence'; }, /s5.*takeaway/u],
    'second hook': [(plan) => { plan.scenes[2].role = 'hook'; }, /s3.*hook/u],
    'too few points': [(plan) => { plan.contentPoints.pop(); plan.scenes[3].pointIds = ['p1']; }, /2 ý/u],
    'too many points': [(plan) => {
      for (const [index, key] of ['x', 'y'].entries()) {
        plan.contentPoints.push({ id: `p${index + 4}`, claim: `Ý ${index + 4}`, evidence: facts[index + 3] });
        addScene(plan, { id: key, pointIds: [`p${index + 4}`], narration: body(key) });
      }
    }, /5 ý/u],
    'same claim': [(plan) => { plan.contentPoints[2].claim = '“Ý 1”'; }, /Ý p3.*p1/u],
    'missing evidence': [(plan) => { delete plan.contentPoints[1].evidence; }, /Ý p2.*thiếu evidence/u],
    'short evidence': [(plan) => { plan.contentPoints[1].evidence = 'Giá dịch vụ giảm còn 0.15'.split(' ').slice(0, 5).join(' '); }, /Ý p2.*quá ngắn/u],
    'invented evidence': [(plan) => { plan.contentPoints[1].evidence = 'Giá dịch vụ tăng gấp đôi trong năm nay'; }, /Ý p2.*không tìm thấy/u],
    'shared evidence': [(plan) => { plan.contentPoints[1].evidence = facts[0].split(' ').slice(2).join(' '); }, /Ý p2.*p1/u],
    'scene without a point': [(plan) => { addScene(plan, { id: 'x', pointIds: undefined, narration: body('x') }); }, /Cảnh x.*pointIds/u],
    'unknown point': [(plan) => { plan.scenes[1].pointIds.push('p9'); }, /s2.*p9/u],
    'unused point': [(plan) => { plan.scenes[3].pointIds = ['p1']; }, /Ý p3.*không có cảnh/u],
    'repeated sentence': [(plan) => { plan.scenes[3].narration = plan.scenes[1].narration.toUpperCase().replace('.', '!'); }, /s4.*lặp lại.*s2/u],
    'short body': [(plan) => { plan.scenes[2].narration = words(17, 'b'); }, /s3.*17 từ/u],
    'short conclusion': [(plan) => { plan.scenes[4].narration = words(11, 'd'); }, /s5.*11 từ/u],
  };
  for (const [name, [edit, expected]] of Object.entries(rules)) {
    const plan = validPlan();
    edit(plan);
    const lines = contentPlanViolations(plan, options);
    assert.equal(lines.length, 1, `${name}: ${JSON.stringify(lines)}`);
    assert.match(lines[0], expected, name);
  }
  assert.match(contentPlanViolations(validPlan(), { ...options, headline: null })[0], /s1.*hookVariants/u);
  assert.match(contentPlanViolations(validPlan(), { ...options, firstTile: 'tile-1' })[0], /s1.*tile-1/u);
  const topic = validPlan();
  for (const point of topic.contentPoints) delete point.evidence;
  assert.deepEqual(contentPlanViolations(topic, { ...options, sourceType: 'topic', window: undefined }), []);
});

test('V29-I: the prompt block gives the range of points, scenes and words and asks for copied evidence', () => {
  const budget = { applies: true, minPoints: 3, maxPoints: 9, minScenes: 5, maxScenes: 12 };
  const slides = contentDurationGuidance({ phase: 'slides', budget, tempo: 1.2, sourceType: 'article', feedback: 'SỬA Ý 2' });
  for (const part of ['từ 3 đến 9 ý', '153 tiếng', '387 tiếng', '"contentPoints"', 'chép đúng từng chữ', 'SỬA Ý 2']) assert.ok(slides.includes(part), part);
  assert.doesNotMatch(contentDurationGuidance({ phase: 'scenes', budget, tempo: 1, sourceType: 'topic' }), /chép đúng từng chữ/u);
  assert.match(contentDurationGuidance({ phase: 'tour-page', budget, tempo: 1, sourceType: 'article' }), /từ 5 đến 11 tile/u);
});
