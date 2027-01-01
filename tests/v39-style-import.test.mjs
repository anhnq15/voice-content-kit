// V39: three pack styles, library styles and the import tool (docs/07-implementation/05-tasks/25-V39.md).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { openBrowser } from '@remotion/renderer';
import { contrast, mix, stylePairs } from '../runtime/visual-style.mjs';
import { loadClips, slideClipPlan } from '../scripts/compare-renders.mjs';
import { adopt, scan, sheet } from '../scripts/import-design-style.mjs';
import { brandHit, brandWords, catalogFamily, formatStyle, LIBRARY_FONTS, parseDesign, scanDesigns, toVisualStyle } from '../scripts/lib/design-style.mjs';
import { contentProfile } from '../src/services/content-profile.mjs';
import { sha256 } from '../src/services/files.mjs';
import { generatedTourPage } from '../src/services/media/generated-tour.mjs';
import { PRESENTER_ZONE } from '../src/services/media/presenter-zone.mjs';
import { findBrowser } from '../src/services/media/settings.mjs';
import { auditTourTiles } from '../src/services/media/tour-audit.mjs';
import { normalizeTourColors } from '../src/services/media/tour-colors.mjs';
import { styleTourCss } from '../src/services/media/tour-design.mjs';
import { FONT_CATALOG, stageStyleFonts, styleFontCss } from '../src/services/style-fonts.mjs';
import { builtInStyles, listVisualStyles, loadVisualStyle, PREVIEW_SURFACES, previewFile, styleProblems } from '../src/services/visual-styles.mjs';
import { styleProject } from './support/style-project.mjs';

const exec = promisify(execFile);
const kit = fileURLToPath(new URL('../', import.meta.url));
const fixtures = join(kit, 'fixtures/v1/design-import');
const studioFixtures = join(kit, '../content-studio-ui/contracts/fixtures/v1/valid/content-lineup');
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const exists = (path) => stat(path).then(() => true, () => false);

// Awaited before the first test: a test file that waits between its tests can end before the later ones start.
const clips = await loadClips();
const shared = await realpath(await mkdtemp(join(tmpdir(), 'contentkit-v39-')));
after(() => rm(shared, { recursive: true, force: true }));
const listed = await listVisualStyles();
const browserExecutable = await findBrowser(process.env);

const PACKS = ['poster', 'electric', 'organic'];
const LIBRARY = ['copper-serif', 'mint-pop', 'night-coral', 'phosphor', 'plum-serif', 'signal-orange'];
/** The fixture catalog has one font without Vietnamese letters. */
const catalog = { ...LIBRARY_FONTS, Quarnel: { package: '@fontsource/quarnel', weights: [400], subsets: ['latin'] } };

// ----------------------------------------------------------------- scan ----

const scanned = join(shared, 'scan');
const report = await scan({ source: fixtures, out: scanned }, { catalog });
const draftDir = join(scanned, 'drafts', report.accepted[0]?.draftId ?? '-');

test('V39-A: a library file becomes a draft or is rejected with its reason', async () => {
  assert.deepEqual(report.counts, { files: 4, accepted: 1, rejected: 3 });
  assert.deepEqual(report.accepted.map(({ draftId, file, derived }) => [draftId, file, derived]), [['dark-orange-001', 'zorvex.md', []]]);
  assert.equal(report.accepted[0].sha256, sha256(await readFile(join(fixtures, 'zorvex.md'))));
  assert.deepEqual(report.rejected.map(({ file, reason, path, actual }) => [file, reason, path, typeof actual === 'number' ? actual.toFixed(1) : actual]), [
    ['brunfeld.md', 'contrast', 'colors.text', '3.9'], ['kelmora.md', 'font_vietnamese', 'fonts.body', 'Quarnel'], ['oskarine.md', 'contrast', 'colors.accent', '2.4'],
  ]);
  assert.deepEqual(await json(join(scanned, 'report.json')), report);
  const { colors } = parseDesign(await readFile(join(fixtures, 'zorvex.md'), 'utf8'));
  for (const name of await readdir(join(scanned, 'drafts'), { recursive: true })) {
    const path = join(scanned, 'drafts', name);
    const text = `${name}\n${(await stat(path)).isFile() ? await readFile(path, 'utf8') : ''}`.toLowerCase();
    for (const word of ['zorvex', ...colors.map((color) => color.name.toLowerCase())]) assert.ok(!text.includes(word), `${name}: ${word}`);
  }
});

const cli = (...args) => exec(process.execPath, [join(kit, 'scripts/import-design-style.mjs'), ...args]).then(
  ({ stdout }) => ({ code: 0, stdout }), ({ code, stderr }) => ({ code, stderr }));
const texts = { title: 'Đêm cam', description: 'Nền xanh đen, nhấn cam.', bestFor: ['news-brief'] };

test('V39-C: output that names a source is refused inside a Git work tree', async () => {
  // A source that cannot be listed shows that nothing was read first.
  const source = join(shared, 'missing');
  for (const args of [
    ['scan', '--source', source, '--out', join(kit, 'dist/scan')],
    ['sheet', '--styles', source, '--out', join(kit, 'dist/sheet'), '--browser', source],
    ['adopt', '--draft', source, '--id', 'night-orange', '--title', texts.title, '--description', texts.description, '--best-for', 'news-brief',
      '--provenance', join(kit, 'docs/kit-styles.json'), '--browser', source],
  ]) {
    const { code, stderr } = await cli(...args);
    assert.equal(code, 2, args[0]);
    assert.match(stderr, /must be outside a Git work tree/u);
  }
  assert.equal((await cli('scan', '--source', fixtures)).code, 2, 'a missing flag');
  await assert.rejects(scan({ source: fixtures, out: scanned }), /--out exists/u);
});

test('V39-B: adopt refuses names of the source and notes it outside the repository', { timeout: 900_000 }, async () => {
  const stylesDir = join(shared, 'adopted');
  await mkdir(stylesDir);
  const provenance = join(shared, 'kit-styles.json');
  const run = (changes) => adopt({ draft: draftDir, id: 'night-orange', ...texts, provenance, browser: browserExecutable, ...changes }, { stylesDir });
  await assert.rejects(run({ title: 'Zorvex tối' }), ({ code, message }) => code === 'brand_name' && message === 'brand_name: zorvex');
  await assert.rejects(run({ description: 'Màu của Zorvex Flame.' }), { code: 'brand_name' });
  await assert.rejects(run({ bestFor: ['something'] }), /bestFor/u);
  assert.deepEqual([await readdir(stylesDir), await exists(provenance)], [[], false]);

  const target = await run();
  assert.equal(target, join(stylesDir, 'night-orange'));
  assert.deepEqual(await readdir(stylesDir), ['night-orange']);
  assert.deepEqual((await readdir(target)).sort(), ['preview-paper.jpg', 'preview-slide.jpg', 'preview-tour.jpg', 'previews.json', 'visual-style.json']);
  const [style] = await listVisualStyles({ stylesDir });
  assert.ok(PREVIEW_SURFACES.every((surface) => style.previews[surface]), 'the previews match the file');
  assert.deepEqual([style.title, style.description, style.bestFor], [texts.title, texts.description, texts.bestFor]);
  const { styles: [{ adoptedAt, kitSha, ...entry }, ...others] } = await json(provenance);
  assert.deepEqual([entry, others], [{ styleId: 'night-orange', sourceFile: 'zorvex.md', sourceSha256: report.accepted[0].sha256 }, []]);
  assert.ok(!Number.isNaN(Date.parse(adoptedAt)));
  assert.match(kitSha, /^[0-9a-f]{40}$/u);
  for (const name of ['visual-style.json', 'previews.json']) assert.doesNotMatch(await readFile(join(target, name), 'utf8'), /zorvex/iu);

  // The same command again is refused, unless only the note is missing.
  await assert.rejects(run(), /The style night-orange exists/u);
  await rm(provenance);
  await run();
  assert.equal((await json(provenance)).styles.length, 1);
  await assert.rejects(run({ title: 'Đêm khác' }), /exists/u);

  // Without the note there is no style either.
  const readOnly = join(shared, 'read-only');
  await mkdir(readOnly);
  await chmod(readOnly, 0o500);
  await assert.rejects(run({ id: 'late-orange', provenance: join(readOnly, 'kit-styles.json') }), { code: 'EACCES' });
  await chmod(readOnly, 0o700);
  assert.deepEqual(await readdir(stylesDir), ['night-orange']);
});

// ---------------------------------------------------------------- rules ----

/** A small design file. `colors`: [name, value, role]; `fonts`: [name, substitute, role]; `short`: [label, value]. */
function design({ title = 'Zorvex — Style Reference', colors, fonts = [['Inter', 'system-ui', 'Headings and body text']], short = [], surfaces = [], radius = [] }) {
  const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((row) => `| ${row.join(' | ')} |`)];
  return [
    `# ${title}`, '', '## Tokens — Colors', '', ...(colors ? table(['Name', 'Value', 'Token', 'Role'], colors.map(([name, value, role]) => [name, `\`${value}\``, '`--c`', role])) : []),
    '', '## Tokens — Typography', '', ...fonts.flatMap(([name, substitute, role]) => [`### ${name} — ${role} · \`--f\``, `- **Substitute:** ${substitute}`, `- **Role:** ${role}`, '']),
    '## Tokens — Spacing & Shapes', '', '### Spacing Scale', '', ...table(['Name', 'Value', 'Token'], [['8', '8px', '`--s`']]),
    '', '### Border Radius', '', ...table(['Element', 'Value'], radius),
    ...(surfaces.length ? ['', '## Surfaces', '', ...table(['Level', 'Name', 'Value', 'Purpose'], surfaces.map(([level, value]) => [level, 'Layer', `\`${value}\``, 'A layer']))] : []),
    '', '## Agent Prompt Guide', '', 'Quick Color Reference:', ...short.map(([label, value]) => `- ${label}: ${value}`), '', 'Example Component Prompts:', '1. accent: #123456', '',
  ].join('\n');
}
const PAGE = ['Page', '#FFFFFF', 'Page background'];
const INK = ['Ink', '#101010', 'Primary text'];
const BLUE = ['Blue', '#1D4ED8', 'Primary action'];
const base = [PAGE, INK, BLUE];
const convert = (input) => toVisualStyle(parseDesign(design(input)), { catalog });

test('V39-D: each token follows its rule', async (t) => {
  const pick = (style, path) => path.split('.').reduce((value, key) => value?.[key], style);
  const cases = {
    'background from the short list': [{ colors: [...base, ['Cream', '#FFF8E7', 'Panels']], short: [['background', '#FFF8E7'], ['text', '#101010']] }, { 'colors.background': '#FFF8E7' }],
    'background from canvas in the short list': [{ colors: base, short: [['Canvas', '#FAFAFA']] }, { 'colors.background': '#FAFAFA' }],
    'background from level 0': [{ colors: [INK, BLUE], surfaces: [[0, '#F5F5F5'], [1, '#FFFFFF']] }, { 'colors.background': '#F5F5F5', 'colors.surface': '#FFFFFF' }],
    'background from a role': [{ colors: base }, { 'colors.background': '#FFFFFF', mode: 'light', emphasis: 'flat' }],
    'dark mode': [{ colors: [['Page', '#0A0A0A', 'Page background'], ['Ink', '#FFFFFF', 'Primary text'], ['Sky', '#60A5FA', 'Accent']] },
      { mode: 'dark', emphasis: 'glow', 'colors.ok': '#34D399', 'colors.fail': '#F87171', 'colors.warn': '#FBBF24', 'code.background': mix('#0A0A0A', '#FFFFFF', 0.06) }],
    'text from the short list': [{ colors: base, short: [['text (primary)', '#222222'], ['text (secondary)', '#444444']] }, { 'colors.text': '#222222', 'colors.muted': '#444444' }],
    'text from a heading role': [{ colors: [PAGE, ['Ink', '#111111', 'Headings'], BLUE] }, { 'colors.text': '#111111' }],
    'card from a role': [{ colors: [...base, ['Mist', '#F0F0F0', 'Card background']] }, { 'colors.surface': '#F0F0F0' }],
    'a card far from the page is no card': [{ colors: [...base, ['Coal', '#333333', 'Card background']] }, { 'colors.surface': '#FFFFFF' }],
    'accent from the action before the table': [{ colors: [PAGE, INK, ['Red', '#B91C1C', 'Links'], BLUE] }, { 'colors.accent': '#1D4ED8', 'colors.accent2': '#B91C1C' }],
    'a weak accent is skipped': [{ colors: [...base, ['Green', '#15803D', 'Links']], short: [['primary action', '#FACC15'], ['accent', '#15803D']] }, { 'colors.accent': '#15803D' }],
    'an error color is no accent': [{ colors: [PAGE, INK, ['Red', '#B91C1C', 'Error states'], BLUE] }, { 'colors.accent': '#1D4ED8', 'colors.accent2': undefined }],
    'a near hue is no second accent': [{ colors: [...base, ['Navy', '#1E3A8A', 'Links']] }, { 'colors.accent2': undefined, 'chart.1': '#101010' }],
    'white on a dark accent': [{ colors: base }, { 'colors.onAccent': '#FFFFFF' }],
    'text on a light accent': [{ colors: [['Page', '#0A0A0A', 'Page background'], ['Ink', '#FAFAFA', 'Primary text'], ['Lime', '#BEF264', 'Accent']] }, { 'colors.onAccent': '#0A0A0A' }],
    'the weakest quiet color that reads': [{ colors: [...base, ['A', '#333333', 'Secondary text'], ['B', '#666666', 'Muted text'], ['C', '#AAAAAA', 'Caption']] }, { 'colors.muted': '#666666' }],
    'a missing quiet color': [{ colors: base }, { 'colors.muted': mix('#101010', '#FFFFFF', 0.32) }, ['colors.muted']],
    'fixed status and chart colors': [{ colors: base }, { 'colors.ok': '#1B7A43', 'colors.fail': '#C0271D', 'colors.warn': '#A85A00', 'chart.0': '#1D4ED8', 'chart.2': '#3F6FA8', 'chart.7': '#5E6B7D' }],
    'code follows the page': [{ colors: base }, { 'code.background': mix('#FFFFFF', '#101010', 0.06), 'code.text': '#101010', 'code.string': '#1B7A43', 'code.keyword': '#1D4ED8', 'code.number': '#A85A00' }],
    'fonts by role': [{ colors: base, fonts: [['Grotto', 'Open Sans', 'Body copy'], ['Fancy', 'Playfair Display, Lora', 'Hero headlines']] },
      { 'fonts.heading': 'Playfair Display', 'fonts.body': 'Open Sans', 'fonts.mono': 'JetBrains Mono' }],
    'mono only without another font': [{ colors: base, fonts: [['Codey', 'Space Mono', 'Display and body'], ['Inter', '-', 'Headings and body text']] }, { 'fonts.heading': 'Inter', 'fonts.body': 'Inter' }],
    'mono as the only font': [{ colors: base, fonts: [['Codey', 'Space Mono', 'Display and body']] }, { 'fonts.heading': 'Space Mono', 'fonts.body': 'Space Mono' }],
    'card radius': [{ colors: base, radius: [['default', '4px'], ['cards', '20px']] }, { 'shape.radius': 0.85, 'shape.shadow': 'soft', 'shape.stroke': 1 }],
    'default radius': [{ colors: base, radius: [['buttons', '9px'], ['default', '0px']] }, { 'shape.radius': 0, 'shape.shadow': 'none' }],
    'large radius': [{ colors: base, radius: [['cards', '80px']] }, { 'shape.radius': 1.5 }],
    'no radius': [{ colors: base, radius: [['buttons', '9px']] }, { 'shape.radius': 1 }],
  };
  for (const [name, [input, expected, derived]] of Object.entries(cases)) {
    await t.test(name, () => {
      const result = convert(input);
      assert.ok(result.style, JSON.stringify(result.problem));
      assert.deepEqual(Object.fromEntries(Object.keys(expected).map((path) => [path, pick(result.style, path)])), expected);
      if (derived) assert.deepEqual(result.derived, derived);
      const own = new Set(design(input).match(/#[0-9A-F]{6}/gu));
      for (const key of ['background', 'text', 'accent']) assert.ok(own.has(result.style.colors[key]), key);
      assert.deepEqual(styleProblems(result.style, { catalog }), []);
    });
  }
  assert.deepEqual(parseDesign(design({ colors: base, radius: [['cards', '20px']] })).spacing, [8]);
});

test('V39-E: the same files give the same drafts and report', async () => {
  const names = await readdir(fixtures);
  const files = await Promise.all(names.map(async (name) => {
    const data = await readFile(join(fixtures, name));
    return { name, sha256: sha256(data), text: data.toString('utf8') };
  }));
  // A second valid file with the same colors.
  files.push({ ...files.find(({ name }) => name === 'zorvex.md'), name: 'aaa.md', sha256: '0'.repeat(64) });
  const text = (list) => {
    const { drafts, report: result } = scanDesigns(list, { catalog });
    return JSON.stringify([result, [...drafts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, style]) => [id, formatStyle(style)])]);
  };
  assert.equal(text(files), text([...files].reverse()));
  await scan({ source: fixtures, out: join(shared, 'scan-2') }, { catalog });
  for (const name of ['report.json', `drafts/${report.accepted[0].draftId}/visual-style.json`]) {
    assert.equal(await readFile(join(shared, 'scan-2', name), 'utf8'), await readFile(join(scanned, name), 'utf8'));
  }
});

test('V39-F: a file that cannot be used has one reason', () => {
  const files = {
    'a-no-table': design({}), 'b-no-title': design({ title: 'Zorvex', colors: base }), 'c-middle': design({ colors: [['Page', '#808080', 'Page background'], INK, BLUE] }),
    'd-gray': design({ colors: [PAGE, INK, ['Gray', '#777777', 'Primary action']] }), 'e-helvetica': design({ colors: base, fonts: [['Helvetica', 'sans-serif', 'Headings and body text']] }),
    'f-unknown': design({ colors: base, fonts: [['Grotto', 'system-ui', 'Headings and body text']] }), 'g-no-page': design({ colors: [INK, BLUE] }),
  };
  const { drafts, report: result } = scanDesigns(Object.entries(files).map(([name, text]) => ({ name: `${name}.md`, sha256: sha256(text), text })), { catalog });
  assert.deepEqual(result.rejected.map(({ file, reason, path }) => [file, reason, path]), [
    ['a-no-table.md', 'format', undefined], ['b-no-title.md', 'format', undefined], ['c-middle.md', 'contrast', 'colors.background'],
    ['d-gray.md', 'no_accent', 'colors.accent'], ['f-unknown.md', 'font_unknown', 'fonts.heading'], ['g-no-page.md', 'color_missing', 'colors.background'],
  ]);
  assert.deepEqual([...drafts.values()].map(({ fonts }) => fonts.heading), ['Arimo']);
  assert.deepEqual(['Inter Variable', 'Inter (Google Fonts)', 'Inter 700', 'Inter Tight', 'Playfair Display Italic'].map((name) => catalogFamily(name)),
    ['Inter', 'Inter', 'Inter', undefined, 'Playfair Display']);
});

test('V39: brand words are found without case and marks', () => {
  const source = { ...parseDesign(design({ colors: [['Ember Glow', '#1D4ED8', 'Accent'], PAGE], fonts: [['Grotto Sans', 'Inter', 'Body'], ['Inter', '-', 'Body']] })), title: 'Mộc Lan™', similar: ['Mori Vale', 'Ad'] };
  const names = { brandWords: brandWords(source, 'Moc_Lan_12.md'), colorNames: source.colors.map(({ name }) => name) };
  assert.deepEqual(names.brandWords, ['grotto', 'grottosans', 'moclan', 'mori', 'morivale', 'sans', 'vale']);
  for (const [text, hit] of [['GROTTO đậm', 'grotto'], ['moclan', 'moclan'], ['morivale-night', 'morivale'], ['Ánh ember-glow', 'Ember Glow'], ['Nền tối, ember, inter', null]]) {
    assert.equal(brandHit(['Êm', text], names), hit, text);
  }
});

test('V39: a file that is too large or has a long run of spaces does not stop the scan', async () => {
  const source = join(shared, 'odd');
  await mkdir(source);
  await cp(join(fixtures, 'zorvex.md'), join(source, 'zorvex.md'));
  await writeFile(join(source, 'large.md'), ' '.repeat(1_000_001));
  await writeFile(join(source, 'spaces.md'), design({ colors: base }).replace('Quick Color Reference:', `Quick Color Reference:\n${' '.repeat(100_000)}`));
  const started = performance.now();
  const { counts, rejected } = await scan({ source, out: join(shared, 'scan-odd') });
  assert.ok(performance.now() - started < 5_000);
  assert.deepEqual([counts, rejected], [{ files: 3, accepted: 2, rejected: 1 }, [{ file: 'large.md', reason: 'too_large' }]]);
});

// --------------------------------------------------------------- styles ----

/** Lowest contrast of each row of the table in the specification. */
function lowest(file) {
  const groups = {
    text: ['colors.text', 'overrides.paper.ink', 'overrides.tour.ink'], muted: ['colors.muted', 'overrides.paper.muted', 'overrides.tour.dim'],
    accent: ['colors.accent', 'overrides.paper.accent', 'overrides.tour.accentText'], accent2: ['overrides.tour.accent2Text'],
    onAccent: ['colors.onAccent', 'overrides.paper.onAccent'], status: ['colors.ok', 'colors.fail', 'colors.warn'], chartAndCode: [/^chart\./u, /^code\.(?!text)/u, /^overrides\.paper\.code\.gutter/u],
  };
  const pairs = stylePairs(file);
  return Object.fromEntries(Object.entries(groups).map(([name, paths]) => [name, Math.min(...pairs
    .filter(({ path }) => paths.some((wanted) => (typeof wanted === 'string' ? wanted === path : wanted.test(path))))
    .flatMap(({ color, on }) => on.map((ground) => contrast(color, ground)))).toFixed(2)]));
}

test('V39-G: every style passes its checks and the pack styles have the contrast of the specification', async () => {
  assert.deepEqual(listed.map(({ id }) => id), ['classic', ...[...PACKS, ...LIBRARY, 'swiss'].sort()]);
  for (const id of [...PACKS, ...LIBRARY]) {
    const file = await json(join(builtInStyles, id, 'visual-style.json'));
    assert.deepEqual(styleProblems(file, { directory: id }), [], id);
    assert.equal(await readFile(join(builtInStyles, id, 'visual-style.json'), 'utf8'), formatStyle(file), `${id}: format`);
    const { previews } = listed.find((style) => style.id === id);
    assert.ok(PREVIEW_SURFACES.every((surface) => previews[surface]), `${id}: previews`);
  }
  const expected = {
    poster: { text: '13.02', muted: '5.51', accent: '3.39', accent2: '15.01', onAccent: '5.35', status: '3.27', chartAndCode: '4.39' },
    electric: { text: '14.29', muted: '6.80', accent: '3.94', accent2: '18.16', onAccent: '5.02', status: '3.72', chartAndCode: '3.81' },
    organic: { text: '10.38', muted: '5.01', accent: '3.22', accent2: '3.89', onAccent: '4.25', status: '3.08', chartAndCode: '3.54' },
  };
  for (const id of PACKS) assert.deepEqual(lowest(await json(join(builtInStyles, id, 'visual-style.json'))), expected[id], id);
});

test('V39: the success line of the terminal tile has a contrast of 4.5 in every style', async () => {
  for (const { id } of listed.slice(1)) {
    const { tokens } = await loadVisualStyle(id);
    const color = /--ds-term-ok: (#[0-9A-F]{6});/iu.exec(await styleTourCss(tokens))[1];
    assert.ok(contrast(color, tokens.code.background) >= 4.5, `${id}: ${color}`);
    assert.equal(color === tokens.colors.ok, contrast(tokens.colors.ok, tokens.code.background) >= 4.5, id);
  }
});

/** The last frame of a scene in which it is alone, when everything is at rest. */
const atRest = (lines, id) => lines.filter(({ slides }) => slides.length === 1 && slides[0].id === id).at(-1);

/** Texts of a rendered clip that leave the frame, the free area above `bottom` or the box they are drawn in. */
function misplaced(lines, scenes, { width, bottom }) {
  return scenes.flatMap(({ id }) => {
    const own = atRest(lines, id).style.texts.filter(({ slideId }) => slideId === id);
    assert.ok(own.length, id);
    return own.filter(({ bounds, line: [left, right], box }) => bounds.x < -0.5 || bounds.right > width + 0.5 || bounds.y < -0.5 || bounds.bottom > bottom + 0.5
      || left < -0.5 || right > width + 0.5 || (box && (left < box[0] - 1 || right > box[1] + 1)))
      .map(({ text, bounds, line, box }) => `${id} "${text}" ${JSON.stringify({ bounds, line, box })}`);
  });
}

const tourSource = (await readFile(join(kit, 'fixtures/visual/mattpocock-skills/tour.page.html'), 'utf8'))
  .replace(/\s*<script src="[^"]*tailwind-browser\.js"><\/script>/u, '').replace(/\s*<link rel="stylesheet" href="[^"]*ds\.css">/u, '');

for (const id of [...PACKS, ...LIBRARY]) {
  test(`V39-G: texts of ${id} stay in their place in Slide and paper Slide`, { timeout: 1_800_000 }, async (t) => {
    const { clips: all } = clips;
    const slides = { ...all['slide-a'], scenes: [...all['slide-a'].scenes, ...all['slide-b'].scenes].map((scene) => ({ ...scene, narration: `[SEC=2.5] ${scene.narration}` })) };
    for (const [size, list] of [[{ width: 540, height: 960, fps: 10 }, [slides, all['paper-a']]], [{ width: 1080, height: 1920, fps: 10 }, [all['slide-repo']]]]) {
      const p = await styleProject(t, { size });
      for (const clip of list) {
        // The presenter band is known only at the full size.
        const chibi = clip.template === 'repo-card';
        await p.app.renderPlan(slideClipPlan(clips, clip), await p.pack(clip.template), { videoSettings: { styleId: id }, ...(chibi && { chibi: true }) });
        assert.deepEqual(misplaced(await p.probed(), clip.scenes, { width: size.width, bottom: chibi ? PRESENTER_ZONE.band.y : size.height }), [], clip.template);
      }
    }
  });

  test(`V39-G: a Tour page passes the audit in ${id}`, { timeout: 300_000 }, async () => {
    const { tokens } = await loadVisualStyle(id);
    const { html } = normalizeTourColors(tourSource);
    for (const theme of ['repo', 'stat', 'terminal']) {
      const { pages, tiles, viewport } = await generatedTourPage(html, { theme, tokens });
      for (const chibi of [false, true]) {
        assert.deepEqual(await auditTourTiles(pages.get('generated-page'), tiles, viewport, { browserExecutable, chibi }), [], `${theme} ${chibi}`);
      }
    }
  });
}

// ---------------------------------------------------------------- fonts ----

/** Open HTML from a local server and run `probe` in it. */
async function inPage(html, probe, ...args) {
  const server = createServer((_, res) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const browser = await openBrowser('chrome', { browserExecutable });
  try {
    const tab = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    await tab.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
    await tab.goto({ url: `http://127.0.0.1:${server.address().port}/`, timeout: 20_000 });
    return await tab.evaluate(probe, ...args);
  } finally {
    await browser.close({ silent: true });
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}
const fontPage = async (family) =>
  `<!DOCTYPE html><style>${await styleFontCss({ id: 'font-test', fonts: { heading: family, body: 'Be Vietnam Pro', mono: 'system' } })}</style><body></body>`;

/** Widths and pixels of a line: a false bold has the width of its font and thicker strokes. */
async function measureWeights(family) {
  const line = 'Ứng dụng đường truyền mã hóa';
  const context = Object.assign(document.createElement('canvas'), { width: 2400, height: 160 }).getContext('2d', { willReadFrequently: true });
  const draw = async (weight) => {
    context.clearRect(0, 0, 2400, 160);
    context.font = `${weight} 100px "${family}", monospace`;
    await document.fonts.load(context.font, line);
    context.fillText(line, 10, 120);
    return { width: context.measureText(line).width, pixels: context.getImageData(0, 0, 2400, 160).data.join() };
  };
  const [regular, black] = [await draw(400), await draw(900)];
  context.font = '900 100px monospace';
  return { widths: [regular.width, black.width, context.measureText(line).width], same: regular.pixels === black.pixels };
}

test('V39-H: the one face of Bungee serves every weight without a false bold', { timeout: 1_800_000 }, async (t) => {
  const { widths: [regular, black, fallback], same } = await inPage(await fontPage('Bungee'), measureWeights, 'Bungee');
  assert.equal(black, regular);
  assert.ok(same, 'weight 900 draws the same pixels as weight 400');
  assert.ok(Math.abs(regular - fallback) > 10);

  const { tokens } = await loadVisualStyle('poster');
  // Only capitals: at full size the tone marks of a second line touch the first one.
  const [face] = await stageStyleFonts(tokens, await mkdtemp(join(shared, 'fonts-')));
  assert.deepEqual([face.family, face.weight, face.sizeAdjust], ['Bungee', '100 900', '82%']);
  assert.match(await styleFontCss(tokens), /"Bungee"[^}]*font-weight: 100 900[^}]*size-adjust: 82%/u);
  const p = await styleProject(t);
  const clip = clips.clips['slide-a'];
  await p.app.renderPlan(slideClipPlan(clips, clip), await p.pack(clip.template), { videoSettings: { styleId: 'poster' } });
  const lines = await p.probed();
  for (const { id, layout } of clip.scenes) {
    assert.match(atRest(lines, id).style.texts.find(({ text }) => text === layout.heading).font, /^"?Bungee"?,/u, id);
  }
  assert.deepEqual(misplaced(lines, clip.scenes, { width: 540, bottom: 960 }), []);
  const { pages } = await generatedTourPage(normalizeTourColors(tourSource).html, { theme: 'repo', tokens });
  const faces = await inPage(pages.get('generated-page'), async () => {
    await document.fonts.ready;
    const { fontFamily: title, webkitBackgroundClip: clip } = getComputedStyle(document.querySelector('.ds-title'));
    return { title, clip,
      bungee: [...document.fonts].filter(({ family, status }) => family.replaceAll('"', '') === 'Bungee' && status === 'loaded').map(({ weight }) => weight) };
  });
  assert.match(faces.title, /^"?Bungee"?,/u);
  assert.deepEqual([...new Set(faces.bungee)], ['100 900']);
  assert.equal(faces.clip, 'border-box', 'the box of the text does not cut off its tone marks');
});

/** Letters that do not come from the font, for each weight, and the signs that come from Be Vietnam Pro. */
async function measureLetters(family, weights) {
  const tones = ['', '\u0300', '\u0301', '\u0303', '\u0309', '\u0323'];
  const plain = new Set('aeiouy');
  const letters = [...'aăâeêioôơuưy'].flatMap((vowel) => tones.map((tone) => (vowel + tone).normalize('NFC'))).filter((letter) => !plain.has(letter)).concat('đ')
    .flatMap((letter) => [letter, letter.toUpperCase()]);
  const canvas = Object.assign(document.createElement('canvas'), { width: 220, height: 220 });
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const draw = (letter, font) => {
    context.clearRect(0, 0, 220, 220);
    context.font = font;
    context.fillText(letter, 30, 150);
    return context.getImageData(0, 0, 220, 220).data.join();
  };
  const line = 'Ứng dụng đường truyền mã hóa';
  const found = { count: letters.length, different: [], fallback: [], dong: [] };
  for (const weight of weights) {
    const font = (stack) => `${weight} 100px ${stack}`;
    await document.fonts.load(font(`"${family}"`), letters.join(''));
    await document.fonts.load(font('"Be Vietnam Pro"'), '₫');
    for (const letter of letters) {
      const shape = draw(letter, font(`"${family}", serif`));
      if (shape !== draw(letter, font(`"${family}", monospace`)) || shape === draw(' ', font('serif'))) found.different.push(letter + weight);
    }
    const width = (stack) => { context.font = font(stack); return context.measureText(line).width; };
    // A font may share the width of one fallback by chance, as JetBrains Mono does, but not of both.
    if (['monospace', 'serif'].every((fallback) => Math.abs(width(`"${family}", ${fallback}`) - width(fallback)) <= 10)) found.fallback.push(weight);
    const own = draw('₫', font(`"${family}", serif`)) === draw('₫', font(`"${family}", monospace`));
    const stacked = draw('₫', font(`"${family}", "Be Vietnam Pro", serif`));
    found.dong.push(own ? 'own' : stacked === draw('₫', font('"Be Vietnam Pro"')) ? 'Be Vietnam Pro' : 'host');
  }
  return found;
}

test('V39-I: every font of the catalog has the Vietnamese letters in each weight', { timeout: 600_000 }, async (t) => {
  assert.deepEqual(Object.keys(FONT_CATALOG).filter((family) => !catalogFamily(family)), []);
  for (const [family, { weights }] of Object.entries(FONT_CATALOG)) {
    await t.test(family, async () => {
      const { count, different, fallback, dong } = await inPage(await fontPage(family), measureLetters, family, weights);
      assert.equal(count, 134);
      assert.deepEqual([different, fallback], [[], []]);
      assert.ok(!dong.includes('host'), `₫: ${dong}`);
      if (family === 'Lora' || family === 'Playfair Display') assert.deepEqual(new Set(dong), new Set(['Be Vietnam Pro']));
    });
  }
});

// ---------------------------------------------------------- suggestions ----

test('V39-J: each kind has at least three styles besides classic', () => {
  const kinds = ['repo-intro', 'repo-howto', 'repo-compare', 'compare', 'news-brief', 'news-data', 'news-explainer', 'cve-alert', 'cve-digest', 'weekly-digest'];
  for (const kind of kinds) {
    const fitting = listed.filter(({ id, bestFor }) => id !== 'classic' && bestFor.includes(kind)).map(({ id }) => id);
    assert.ok(fitting.length >= 3, `${kind}: ${fitting}`);
  }
});

test('V39-K: thirty explainers never have one style twice in a row', async (t) => {
  const p = await styleProject(t);
  const entries = await json(join(kit, 'fixtures/v1/content-profile/snapshots.json'));
  const { snapshot } = entries.find(({ kinds }) => kinds.length === 1 && kinds[0] === 'news-explainer');
  await mkdir(join(p.root, 'data/snapshots'), { recursive: true });
  let recentStyles = [];
  const seen = new Set();
  for (let index = 0; index < 30; index++) {
    const own = { ...snapshot, snapshotId: `snap-v39-${index}`, sourceKey: `https://news.example.com/explainer-${index}` };
    await writeFile(join(p.root, 'data/snapshots', `${own.snapshotId}.json`), JSON.stringify({ profile: contentProfile(own), ...own }));
    const { candidates: [{ settings: { styleId } }] } = await p.app.recommendTemplates({ snapshotId: own.snapshotId, candidates: ['slide-mixed-a@1.0.0'], recentStyles });
    assert.notEqual(styleId, recentStyles[0], `video ${index}`);
    seen.add(styleId);
    recentStyles = [styleId, ...recentStyles].slice(0, 10);
  }
  assert.ok(seen.size >= 4, [...seen].join());
});

// ---------------------------------------------------------------- sheet ----

test('V39-L: the sheet shows classic, the pack styles and three drafts', { timeout: 1_800_000 }, async () => {
  const styles = join(shared, 'drafts-3');
  const draft = await json(join(draftDir, 'visual-style.json'));
  const names = ['dark-orange-001', 'dark-orange-002', 'dark-orange-003'];
  for (const [index, id] of names.entries()) {
    await mkdir(join(styles, id), { recursive: true });
    await writeFile(join(styles, id, 'visual-style.json'), formatStyle({ ...draft, id, title: `Mẫu ${index + 1}` }));
  }
  const file = await sheet({ styles, out: join(shared, 'sheet'), browser: browserExecutable });
  const html = await readFile(file, 'utf8');
  const cards = [...html.matchAll(/<article class="card" data-style="([^"]+)">([\s\S]*?)<\/article>/gu)];
  assert.deepEqual(cards.map(([, id]) => id), ['classic', 'swiss', ...PACKS, ...names]);
  for (const [, id, content] of cards) {
    const pictures = [...content.matchAll(/<img src="([^"]+)"/gu)].map(([, src]) => src);
    assert.deepEqual(pictures, PREVIEW_SURFACES.map((surface) => `${id}/${previewFile(surface)}`));
    for (const picture of pictures) assert.ok(await exists(join(shared, 'sheet', picture)), picture);
    assert.match(content, /Nền (?:tối|sáng) · /u);
    assert.equal(content.match(/<i style="background:#[0-9A-F]{6}"/giu).length, 5);
  }
  assert.match(cards.at(-1)[2], /3\. Mẫu 3/u);
  assert.doesNotMatch(html, /https?:|\/\/|@import|zorvex/iu);
  const choice = await inPage(html, () => {
    const boxes = [...document.querySelectorAll('input[type=checkbox]')];
    boxes[0].click();
    boxes[2].click();
    return [document.getElementById('choice').textContent, document.getElementById('hint').textContent];
  });
  assert.deepEqual(choice, ['Chọn: 1, 3', 'Đang có 2 nền tối và 0 nền sáng. Nên chọn 3 và 3.']);
});

// --------------------------------------------------------------- replay ----

test('V39-M: a replay finds the page that a wider font breaks', { timeout: 300_000 }, async (t) => {
  const p = await styleProject(t);
  const page = (line) => `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>Trang</title></head><body><main id="all-scenes">${[1, 2].map((tile) =>
    `<section id="tile-${tile}" class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-start px-16 pt-16 pb-96"><h2 class="ds-title text-7xl">Trang ${tile}</h2><p class="text-5xl whitespace-nowrap">${tile === 2 ? line : 'Nội dung ngắn.'}</p></section>`).join('')}</main></body></html>`;
  const pages = { 'run-plain': page('Một dòng ngắn.'), 'run-narrow': page('Dòng này chỉ vừa khi phông chữ hẹp và gọn') };
  for (const [id, html] of Object.entries(pages)) {
    await mkdir(p.runDir(id), { recursive: true });
    await writeFile(join(p.runDir(id), 'run.json'), JSON.stringify({ id, attempts: [], generation: { styleId: 'swiss', styleHash: 'x', tourTheme: 'repo', tourPage: { html, sha256: sha256(html) } } }));
  }
  const state = async () => Promise.all((await readdir(p.root, { recursive: true })).sort().map(async (name) => {
    const file = join(p.root, name);
    return [name, (await stat(file)).isFile() ? sha256(await readFile(file)) : null];
  }));
  const before = await state();
  const replay = async (style) => (await exec(process.execPath, [join(kit, 'scripts/tour-style-report.mjs'), '--replay', '--style', style, '--run-id', Object.keys(pages).join()], { cwd: p.root })).stdout;
  assert.match(await replay('swiss'), /Pages that keep their layout: 2 of 2/u);
  const wide = await replay('phosphor');
  assert.match(wide, /Pages that keep their layout: 1 of 2/u);
  assert.match(wide, /\| run-narrow \| phosphor \| broken \| tile-2 \(outside-viewport\) \|/u);
  assert.equal(p.state.prompts.length, 0, 'no Gateway call');
  assert.deepEqual(await state(), before);
  await assert.rejects(exec(process.execPath, [join(kit, 'scripts/tour-style-report.mjs'), '--replay', '--run-id', 'run-plain'], { cwd: p.root }), /usage/u);
});

// --------------------------------------------------------------- Studio ----

test('V39: the Studio fixture has every style', { timeout: 60_000 }, async (t) => {
  const fixture = await json(join(studioFixtures, 'styles-list.json')).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
  if (!fixture || fixture.data.styles.length < 3) return t.skip('the Studio checkout next to this repository has no V39 fixture');
  const shape = (styles) => styles.map(({ hash, previews, ...style }) => ({ ...style, hash: typeof hash, previews: Object.keys(previews ?? {}) }));
  assert.deepEqual(shape(listed), shape(fixture.data.styles));
});
