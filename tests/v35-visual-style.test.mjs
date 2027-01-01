// V35: visual style files and dark Slide tokens (docs/07-implementation/05-tasks/21-V35.md).
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { expandVisualStyle, opaque, styleHelpers } from '../runtime/visual-style.mjs';
import { builtInStyles, styleProblems } from '../src/services/visual-styles.mjs';

const kit = fileURLToPath(new URL('../', import.meta.url));
const fixtureStyles = `${kit}fixtures/v1/visual-styles/`;
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const styleFile = (id, dir = fixtureStyles) => json(`${dir}${id}/visual-style.json`);

test('V35-C: classic holds the values of the components before there were styles', async () => {
  const tokens = expandVisualStyle(await styleFile('classic', builtInStyles));
  const { title: _title, description: _description, ...values } = tokens;
  // Copied by hand from runtime/legacy at edbff42.
  const palette = (bg, panel, chrome, accent, text, muted) => ({ bg, panel, chrome, accent, text, muted });
  assert.deepEqual(values, {
    schemaVersion: 1, id: 'classic', bestFor: [], mode: 'dark',
    colors: {
      background: '#080B16', surface: 'rgba(36, 42, 70, 0.62)', text: '#FFFFFF', muted: '#A0AEC0', accent: '#FF7A2F', accentEnd: '#FFB061',
      accent2: '#2DD4BF', onAccent: '#FFFFFF', line: 'rgba(255, 255, 255, 0.12)', ok: '#10B981', fail: '#EF4444', warn: '#F59E0B',
    },
    chart: ['#6366F1', '#A855F7', '#06B6D4', '#10B981', '#F59E0B', '#EF4444', '#0EA5E9', '#EC4899'],
    code: {
      background: 'rgba(10, 14, 28, 0.85)', bar: 'rgba(15, 23, 42, 0.85)', text: '#E2E8F0', comment: '#6B7280', string: '#FBBF24',
      keyword: '#C4B5FD', number: '#F87171', punctuation: '#94A3B8',
    },
    fonts: { heading: 'Be Vietnam Pro', body: 'Be Vietnam Pro', mono: 'system' },
    shape: { radius: 1, stroke: 1, shadow: 'soft' }, emphasis: 'glow', motion: { entrance: 'spring', pace: 1 },
    overrides: {
      tint: '#FFFFFF', gloss: 1, shade: 1, halo: '#6366F1', mark: '#FBBF24',
      title: { slide: ['#FFFFFF', '#AAB4C4', '#6F7888'], hero: ['#FFFFFF', '#AEB7C6', '#79828F'], shadow: 0.7 },
      backdrop: {
        glow: '#1A1F35', blobs: ['rgba(99, 102, 241, 0.28)', 'rgba(168, 85, 247, 0.22)', 'rgba(56, 189, 248, 0.18)'],
        photo: true, scrim: 'rgba(8, 11, 22, 0.40)',
      },
      overlay: { caption: 'rgba(36, 42, 70, 0.62)', card: 'rgba(8, 11, 22, 0.78)' },
      hero: {
        name: '#F4F7FB', soft: '#CDD6E3', muted: '#9AA3B2', eyebrow: '#F0A35A', eyebrowDot: '#FF8A3C', star: '#FFD479',
        chipAccent: '#F3A35A', chipBase: '#FF8C28', language: '#3B82F6',
      },
      terminal: {
        background: '#0B0F17', tint: '#FFFFFF', label: '#8B93A3', text: '#CDD6E3', prompt: '#5EEAD4', ok: '#6EE7B7', comment: '#7E8696',
        title: ['#FFFFFF', '#AEB7C6', '#79828F'],
      },
      browser: {
        repo: palette('#080B16', '#11182B', '#19233A', '#8B5CF6', '#F8FAFC', '#94A3B8'),
        stat: palette('#140A0A', '#211111', '#311918', '#F97316', '#FFF7ED', '#D6A68E'),
        terminal: palette('#030A08', '#07130F', '#0C2018', '#34D399', '#ECFDF5', '#86A99C'),
        popover: 'rgba(15, 23, 42, 0.92)',
      },
      confetti: ['#F59E0B', '#EF4444', '#10B981', '#0EA5E9', '#A855F7', '#FBBF24', '#FFFFFF'],
      tour: { focus: ['#22d3ee', '#60a5fa', '#a78bfa'], star: '#ffd166', pulse: '#ffc850', vignette: 0.55, shutter: '#000000' },
    },
  });
  assert.deepEqual(expandVisualStyle(tokens), tokens, 'expanding twice changes nothing');
});

test('V35-C: a style without overrides fills every key from its core', async () => {
  const tokens = expandVisualStyle(await styleFile('test-light'));
  const classic = expandVisualStyle(await styleFile('classic', builtInStyles));
  const keys = (value) => (value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, keys(item)])) : true);
  // `classic` leaves the page of a Tour to ds.css.
  const tourPage = keys({ page: 1, ink: 1, dim: 1, accentText: 1, accent2Text: 1, panel: 1, panelEdge: 1, tile: 1, tileEdge: 1 });
  assert.deepEqual(keys(tokens), { ...keys(classic), overrides: {
    ...keys(classic).overrides, presenter: true, tour: { ...keys(classic).overrides.tour, ...tourPage },
  } });
  const { colors, overrides } = tokens;
  assert.equal(colors.accentEnd, colors.accent);
  assert.equal(colors.line, 'rgba(27, 31, 36, 0.14)');
  assert.equal(overrides.shade, 0.35);
  assert.equal(overrides.backdrop.photo, false);
  assert.deepEqual(overrides.backdrop.blobs, ['rgba(29, 78, 137, 0.09)', 'rgba(29, 78, 137, 0.06)', 'rgba(29, 78, 137, 0.05)']);
  // A group that is set in part keeps the defaults of its other keys.
  const part = expandVisualStyle({ ...await styleFile('test-light'), overrides: { hero: { star: '#123456' } } });
  assert.deepEqual(part.overrides.hero, { ...overrides.hero, star: '#123456' });
});

test('V35-C: helpers apply shape and emphasis', async () => {
  const classic = expandVisualStyle(await styleFile('classic', builtInStyles));
  const same = styleHelpers(classic);
  assert.deepEqual([same.r(32), same.r(999), same.border(1.5), same.glow(0.45), same.halo(0.2), same.tint(0.06), same.shade(0.37), same.shadow('0 0 1px red')],
    [32, 999, 1.5, 'rgba(255, 122, 47, 0.45)', 'rgba(99, 102, 241, 0.2)', 'rgba(255, 255, 255, 0.06)', 'rgba(0, 0, 0, 0.37)', '0 0 1px red']);
  const flat = styleHelpers({ ...classic, shape: { radius: 0, stroke: 0.5, shadow: 'hard' }, emphasis: 'flat' });
  assert.deepEqual([flat.r(32), flat.r(999), flat.border(1), flat.border(8), flat.glow(0.45), flat.shadow('x')],
    [0, 0, 1, 4, 'rgba(255, 122, 47, 0)', '10px 10px 0 rgba(255, 255, 255, 0.12)']);
  assert.equal(styleHelpers({ ...classic, shape: { radius: 1.5, stroke: 1, shadow: 'none' } }).r(999), 999);
  assert.equal(opaque(classic.colors.surface, classic.colors.background), '#191E34');
});

test('V35-F: styleProblems names each problem once', async () => {
  const base = await styleFile('test-light');
  const edit = (change) => { const file = structuredClone(base); change(file); return file; };
  const cases = [
    ['unknown key', edit((file) => { file.colors.glow = '#FFFFFF'; }), 'colors.glow', 'schema'],
    ['chart of 7', edit((file) => { file.chart.pop(); }), 'chart', 'schema'],
    ['CSS in a color', edit((file) => { file.colors.surface = 'linear-gradient(red, blue)'; }), 'colors.surface', 'schema'],
    ['reserved ID', edit((file) => { file.id = 'auto'; }), 'id', 'schema'],
    ['unknown font', edit((file) => { file.fonts.heading = 'Comic Sans MS'; }), 'fonts.heading', 'font_unknown'],
    ['muted with 3.9', edit((file) => { file.colors.muted = '#787878'; }), 'colors.muted', 'contrast'],
  ];
  for (const [name, file, path, reason] of cases) {
    const problems = styleProblems(file);
    assert.deepEqual(problems.map((entry) => [entry.path, entry.reason]), [[path, reason]], name);
  }
  const [muted] = styleProblems(cases.at(-1)[1]);
  assert.equal(muted.expected, 4.5);
  assert.ok(muted.actual >= 3.9 && muted.actual < 4, String(muted.actual));
  assert.deepEqual(styleProblems(base, { directory: 'other' }), [{ path: 'id', reason: 'schema', actual: 'test-light', expected: 'other' }]);
});

test('V35-F: every built-in style and both fixtures are usable', async () => {
  for (const dir of [builtInStyles, fixtureStyles]) {
    for (const id of await readdir(dir)) assert.deepEqual(styleProblems(await styleFile(id, dir), { directory: id }), [], id);
  }
});
