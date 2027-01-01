// Turns one file of a design library into a draft of a visual style (docs/07-implementation/05-tasks/25-V39.md).
// Pure functions: no file, network or AI. Only colors, font names, spacing and corner radius are read.
import { contrast, contrastProblems, mix } from '../../runtime/visual-style.mjs';
import { FONT_CATALOG } from '../../src/services/style-fonts.mjs';
import { styleProblems } from '../../src/services/visual-styles.mjs';

/**
 * Fonts a draft may name: those of the kit and the last font of the fixed set for library styles, which no style
 * of the kit uses yet. Move its entry to FONT_CATALOG and add the package (5.3.1) with the first style that does.
 */
export const LIBRARY_FONTS = {
  ...FONT_CATALOG,
  'Open Sans': { package: '@fontsource/open-sans', weights: [400, 700, 800], subsets: ['latin', 'vietnamese'] },
};

// -------------------------------------------------------------- reading ----

const TITLE = /^# (.+?) — Style Reference\s*$/u;
const HEX = /#(?:[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-f])/iu;

/** '#RRGGBB' of the first color in a text, or null. */
function hexOf(text) {
  const hex = HEX.exec(text)?.[0].slice(1).toUpperCase();
  return hex ? `#${hex.length === 3 ? [...hex].map((digit) => digit + digit).join('') : hex}` : null;
}

/** The lines below a heading up to the next one of the same or a higher level. */
function section(lines, heading) {
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) return [];
  const level = /^#+/u.exec(lines[start])[0].length;
  const end = lines.findIndex((line, index) => index > start && (/^(#+) /u.exec(line)?.[1].length ?? 9) <= level);
  return lines.slice(start + 1, end < 0 ? undefined : end);
}

/** Cells of the rows of the first Markdown table, without its head. */
function tableRows(lines) {
  const start = lines.findIndex((line) => /^\s*\|/u.test(line));
  if (start < 0) return [];
  const length = lines.slice(start).findIndex((line) => !/^\s*\|/u.test(line));
  return lines.slice(start, length < 0 ? undefined : start + length).slice(2)
    .map((line) => line.trim().replace(/^\||\|$/gu, '').split('|').map((cell) => cell.trim()));
}

/** `label: #color` lines before the example prompts of the prompt guide. */
function shortColorList(lines) {
  const guide = section(lines, /^## Agent Prompt Guide/u);
  const end = guide.findIndex((line) => /Example Component Prompts/iu.test(line));
  return guide.slice(0, end < 0 ? undefined : end).flatMap((line) => {
    // The pattern below is slow on a long run of spaces, and no entry is this long.
    if (line.length > 500) return [];
    const [, label, value] = /^[\s*-]*([^:#]{2,60}?)\**\s*:\**\s*(.+)$/u.exec(line) ?? [];
    const color = value && hexOf(value);
    return color ? [{ label: label.trim().toLowerCase(), color }] : [];
  });
}

function typography(lines) {
  const entries = [];
  for (const line of section(lines, /^## Tokens — Typography/u)) {
    if (/^#{2,3} /u.test(line)) {
      const [, name, role] = /^### (.+?) — (.*)$/u.exec(line) ?? [];
      entries.push(name ? { name, role: role.replace(/·\s*`[^`]*`\s*$/u, '').trim(), substitutes: [] } : null);
    } else if (entries.at(-1)) {
      const [, key, value] = /^- \*\*(Substitute|Role):\*\* (.+)$/u.exec(line) ?? [];
      if (key === 'Substitute') entries.at(-1).substitutes = value.split(/,|\bor\b/u).map((part) => part.trim());
      if (key === 'Role') entries.at(-1).role = value.trim();
    }
  }
  return entries.filter(Boolean);
}

/** { element: value } of a table of sizes; the first number in px counts. */
const sizes = (rows) => rows.flatMap(([name, value = '']) => {
  const [, number] = /^([\d.]+(?:e[+-]?\d+)?)\s*(?:-\s*[\d.]+\s*)?px/iu.exec(value) ?? [];
  return number === undefined ? [] : [[name.toLowerCase(), Number(number)]];
});

/**
 * What the tool reads of a design file, or null when it has no title of the known form or no color table.
 * `similar` is used only to recognize brand names.
 */
export function parseDesign(markdown) {
  const lines = markdown.split(/\r?\n/u);
  const title = TITLE.exec(lines[0].replace(/^\uFEFF/u, ''))?.[1];
  const colors = tableRows(section(lines, /^## Tokens — Colors/u))
    .flatMap(([name, value = '', , role = '']) => (/^`?#[0-9a-f]{3}(?:[0-9a-f]{3})?`?$/iu.test(value) ? [{ name, color: hexOf(value), role }] : []));
  if (!title || !colors.length) return null;
  const surfaces = tableRows(section(lines, /^## Surfaces/u))
    .flatMap(([level, , value = '']) => (hexOf(value) ? [{ level: Number(level), color: hexOf(value) }] : []));
  return {
    title, colors, surfaces, short: shortColorList(lines), fonts: typography(lines),
    spacing: sizes(tableRows(section(lines, /^### Spacing Scale/u))).map(([, px]) => px),
    radius: sizes(tableRows(section(lines, /^### Border Radius/u))),
    similar: section(lines, /^## Similar Brands/u).flatMap((line) => /^- \*\*(.+?)\*\*/u.exec(line)?.[1] ?? []),
  };
}

// --------------------------------------------------------------- colors ----

const rgb = (color) => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16) / 255);
const spread = (color) => Math.max(...rgb(color)) - Math.min(...rgb(color));
/** Relative luminance: a color has contrast (L + 0.05) / 0.05 on black. */
const luminance = (color) => contrast(color, '#000000') * 0.05 - 0.05;

/** Hue in degrees of a color that is not gray. */
export function hue(color) {
  const [r, g, b] = rgb(color);
  const [max, range] = [Math.max(r, g, b), spread(color)];
  const sector = max === r ? (g - b) / range : max === g ? 2 + (b - r) / range : 4 + (r - g) / range;
  return (sector * 60 + 360) % 360;
}
const hueDistance = (a, b) => Math.min(Math.abs(hue(a) - hue(b)), 360 - Math.abs(hue(a) - hue(b)));

const HUES = [[15, 'red'], [45, 'orange'], [70, 'yellow'], [165, 'green'], [200, 'cyan'], [255, 'blue'], [290, 'violet'], [345, 'pink'], [360, 'red']];
/** Name of the hue of a color, for a draft ID. */
export const hueName = (color) => HUES.find(([end]) => hue(color) < end)[1];

const STATUS = {
  light: { ok: '#1B7A43', fail: '#C0271D', warn: '#A85A00' },
  dark: { ok: '#34D399', fail: '#F87171', warn: '#FBBF24' },
};
const CHART = {
  light: ['#3F6FA8', '#C0271D', '#1B7A43', '#6B5B95', '#A85A00', '#5E6B7D'],
  dark: ['#60A5FA', '#F87171', '#34D399', '#C4B5FD', '#FBBF24', '#94A3B8'],
};

/** `color`, moved toward `text` in steps of 10% until it has a contrast of 3 on every ground, by at most half. */
function readable(color, text, grounds) {
  const steps = [0, 1, 2, 3, 4, 5].map((step) => (step ? mix(color, text, step / 10) : color));
  return steps.find((value) => grounds.every((ground) => contrast(value, ground) >= 3)) ?? steps.at(-1);
}

const firstColor = (colors, role) => colors.find((entry) => role.test(entry.role))?.color;
const inShort = (short, label) => short.find((entry) => label.test(entry.label))?.color;

/** Labels of the short list. A word in brackets may say which kind of page or text is meant, but not a part of a page. */
const PAGE = /^(?:(?:primary|page|main|canvas|body) )?(?:background|canvas)(?: (?:primary|canvas|page|main))?(?: \((?!.*(?:card|section|cta|button|input|surface|hero|footer|elevated|secondary|alt)).*\))?$/u;
const TEXT = /^(?:(?:primary|body|main) )?text(?: (?:primary|main|body))?(?: \((?!.*(?:secondary|tertiary|muted|on |dark|cta|button|link|inverse)).*\))?(?: \/ headings?)?$/u;
const ACTION = [/^(?:filled )?(?:primary (?:action|cta|button)|cta\b(?!.*(?:text|border|secondary)))/u, /\baccent\b/u, /\bbrand\b/u];
const ACTION_ROLE = [/\bprimary (?:call[- ]to[- ]action|action|cta|button)/iu, /\baccent\b/iu, /\bbrand\b/iu];
const STATE = /\b(?:error|warning|success|danger|destructive)\b/iu;

function pageColors({ colors, surfaces, short }) {
  const background = inShort(short, PAGE) ?? surfaces.find(({ level }) => level === 0)?.color
    ?? firstColor(colors, /\b(?:page|primary|main|site|body|canvas|base)(?: \w+)? backgrounds?\b|\bbackgrounds?\b[^.,;]*\bpages?\b/iu);
  const text = inShort(short, TEXT) ?? firstColor(colors.filter(({ color }) => color !== background), /\bprimary text\b|\bbody text\b|\bheadings?\b|\bheadlines?\b/iu);
  return { background, text };
}

function cardColor({ colors, surfaces }, background) {
  const close = (color) => color !== background && contrast(color, background) < 2;
  const levels = surfaces.slice(surfaces.findIndex(({ color }) => color === background) + 1).map(({ color }) => color);
  return levels.find(close) ?? colors.find(({ role, color }) => /\bcards?\b/iu.test(role) && close(color))?.color ?? background;
}

/** Colors that could be the accent, best first, each once. */
function accentCandidates({ colors, short }) {
  const states = new Set(colors.filter(({ role, name }) => STATE.test(role.replace(/\bnot as a status color\b/iu, '')) || STATE.test(name)).map(({ color }) => color));
  return [...new Set([
    ...ACTION.flatMap((label) => short.filter((entry) => label.test(entry.label) && !STATE.test(entry.label)).map(({ color }) => color)),
    ...ACTION_ROLE.flatMap((role) => colors.filter((entry) => role.test(entry.role)).map(({ color }) => color)),
    ...colors.map(({ color }) => color),
  ])].filter((color) => spread(color) >= 0.25 && !states.has(color));
}

// ---------------------------------------------------------------- fonts ----

const SAME_WIDTHS = new Map(['Arial', 'Helvetica', 'Helvetica Neue'].map((name) => [name.toLowerCase(), 'Arimo']));
/** What follows a family name: a weight, a cut or a remark. */
const CUT = /\s*(?:\(.*\)|\b(?:var|variable|vf|thin|light|regular|book|medium|semi-?bold|demi|bold|extra-?bold|black|italic)|\b(?:at )?weight \d+|\b[1-9]00)\s*$/iu;

/** The catalog family a font name stands for, or undefined. */
export function catalogFamily(name, catalog = LIBRARY_FONTS) {
  const families = new Map(Object.keys(catalog).map((family) => [family.toLowerCase(), family]));
  if (name.length > 200) return undefined;
  for (let rest = name.replace(/["'`]/gu, '').trim(); rest; ) {
    const family = families.get(rest.toLowerCase()) ?? families.get(SAME_WIDTHS.get(rest.toLowerCase())?.toLowerCase());
    const shorter = rest.replace(CUT, '');
    if (family || shorter === rest) return family;
    rest = shorter;
  }
  return undefined;
}

function chooseFonts({ fonts }, catalog) {
  const plain = fonts.filter(({ name, role, substitutes }) => !/\bmono(?:space(?:d)?)?\b|mono$/iu.test([name, substitutes[0], role].join('\n')));
  const pool = plain.length ? plain : fonts;
  const heading = pool.find(({ role }) => /\b(?:display|hero|headings?|headlines?)\b/iu.test(role));
  const body = pool.find(({ role }) => /\bbody\b/iu.test(role));
  return Object.entries({ heading: heading ?? body ?? pool[0], body: body ?? heading ?? pool[0] }).map(([key, entry]) => {
    const names = entry ? [entry.name, ...entry.substitutes] : [];
    return { key, name: names[0], family: names.map((name) => catalogFamily(name, catalog)).find(Boolean) };
  });
}

// ---------------------------------------------------------------- draft ----

const rejected = (reason, path, rest = {}) => ({ problem: { reason, ...(path && { path }), ...rest } });
const floor = (ratio) => Math.floor(ratio * 100) / 100;

/**
 * A style file from a parsed design: { style, derived } or { problem: { reason, path?, actual?, expected? } }.
 * Background, text and accent are colors of the design, unchanged. `catalog` holds the fonts to allow.
 */
export function toVisualStyle(design, { catalog = LIBRARY_FONTS } = {}) {
  const { background, text } = pageColors(design);
  if (!background || !text) return rejected('color_missing', background ? 'colors.text' : 'colors.background');
  const light = luminance(background);
  if (light > 0.08 && light < 0.6) return rejected('contrast', 'colors.background', { actual: floor(contrast(background, text)), expected: 4.5 });
  const mode = light >= 0.6 ? 'light' : 'dark';
  const surface = cardColor(design, background);
  const tile = mix(background, text, 0.04);
  const codeGround = mix(background, text, 0.06);
  const grounds = [background, surface, tile, codeGround];

  const textOn = Math.min(...grounds.map((ground) => contrast(text, ground)));
  if (textOn < 4.5) return rejected('contrast', 'colors.text', { actual: floor(textOn), expected: 4.5 });

  const onAccentFor = (accent) => {
    const choices = ['#FFFFFF', background, text];
    return choices.find((color) => contrast(color, accent) >= 4.5) ?? choices.find((color) => contrast(color, accent) >= 3) ?? '#FFFFFF';
  };

  // The weakest color with a quiet role that can still be read, or a mix of text and page.
  const quiet = (color) => [background, surface, tile].every((ground) => contrast(color, ground) >= 4.5);
  const listed = [
    ...design.short.filter(({ label }) => /\b(?:muted|secondary|tertiary|caption)\b/u.test(label) && /\btext\b/u.test(label)).map(({ color }) => color),
    ...design.colors.filter(({ role }) => /\b(?:muted|secondary|tertiary|captions?)\b/iu.test(role)).map(({ color }) => color),
  ].filter((color) => color !== text && quiet(color)).sort((a, b) => contrast(a, background) - contrast(b, background));
  const muted = listed[0] ?? [0.32, 0.22, 0.12].map((share) => mix(text, background, share)).find(quiet) ?? text;

  const status = Object.fromEntries(Object.entries(STATUS[mode]).map(([key, color]) => [key, readable(color, text, grounds)]));
  const radius = design.radius.find(([name]) => /^cards?$/u.test(name)) ?? design.radius.find(([name]) => name === 'default');
  const factor = radius ? Number((Math.round(Math.min(1.5, radius[1] / 24) * 20) / 20).toFixed(2)) : 1;

  function build({ accent, accent2, fonts = { heading: 'Be Vietnam Pro', body: 'Be Vietnam Pro' } }) {
    return {
      schemaVersion: 1, id: 'draft', title: 'Bản nháp', description: 'Bản nháp của công cụ nhập phong cách.', bestFor: [], mode,
      colors: { background, surface, text, muted, accent, ...(accent2 && { accent2 }), onAccent: onAccentFor(accent), ...status },
      chart: [accent, accent2 ?? text, ...CHART[mode].map((color) => readable(color, text, [background]))],
      code: { background: codeGround, text, comment: muted, string: status.ok, keyword: accent, number: status.warn, punctuation: muted },
      fonts: { ...fonts, mono: 'JetBrains Mono' },
      shape: { radius: factor, stroke: 1, shadow: factor === 0 ? 'none' : 'soft' },
      emphasis: mode === 'dark' ? 'glow' : 'flat', motion: { entrance: 'spring', pace: 1 },
    };
  }

  const candidates = accentCandidates(design);
  if (!candidates.length) return rejected('no_accent', 'colors.accent');
  // Everything else already reads, so what is left over is the fault of the accent.
  const accent = candidates.find((color) => !contrastProblems(build({ accent: color })).length);
  if (!accent) {
    const [{ actual, expected }] = contrastProblems(build({ accent: candidates[0] }));
    return rejected('contrast', 'colors.accent', { actual, expected });
  }
  const accent2 = candidates.find((color) => hueDistance(color, accent) >= 30 && !contrastProblems(build({ accent, accent2: color })).length);

  const fonts = chooseFonts(design, catalog);
  const unknown = fonts.find(({ family }) => !family);
  if (unknown) return rejected('font_unknown', `fonts.${unknown.key}`, { actual: unknown.name ?? null });

  const style = build({ accent, accent2, fonts: Object.fromEntries(fonts.map(({ key, family }) => [key, family])) });
  const [problem] = styleProblems(style, { catalog });
  if (problem) return { problem };
  return { style, derived: listed.length ? [] : ['colors.muted'] };
}

// --------------------------------------------------------------- brands ----

/** Words of a text: lower case, without marks. */
const words = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/gu, 'd').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const letters = (word) => word.replace(/[^\p{L}]/gu, '').length;
const squashed = (text) => words(text).join('');

/** CSS names of system fonts, which are no brands. */
const GENERIC = /^(?:sans-serif|serif|monospace|cursive|system-ui|-apple-system|ui-.*)$/iu;

/** Names a style must not carry: the brand, its file name, similar brands and fonts outside the catalog. */
export function brandWords({ title, similar, fonts }, fileName, catalog = LIBRARY_FONTS) {
  const names = [title, fileName.replace(/\.md$/iu, '').replace(/_\d+$/u, ''), ...similar,
    ...fonts.map(({ name }) => name).filter((name) => !catalogFamily(name, catalog) && !GENERIC.test(name))];
  // "Mori Vale" is found as "morivale" too.
  return [...new Set(names.flatMap((name) => [...words(name), squashed(name)]))].filter((word) => letters(word) >= 4).sort();
}

/** The first brand word or color name of the source in one of the texts, or null. */
export function brandHit(texts, { brandWords: brands, colorNames }) {
  for (const own of texts.map(words)) {
    const word = own.find((candidate) => brands.includes(candidate));
    if (word) return word;
    const phrase = colorNames.find((name) => words(name).length && ` ${own.join(' ')} `.includes(` ${words(name).join(' ')} `));
    if (phrase) return phrase;
  }
  return null;
}

// ---------------------------------------------------------------- files ----

/** A style file as text: one key per line, and lists on one line. */
export const formatStyle = (style) => `${JSON.stringify(style, null, 2)
  .replace(/\[\n\s+([^\]]*?)\n\s+\]/gu, (_, items) => `[${items.replace(/,\n\s+/gu, ', ')}]`)}\n`;

const ascending = (a, b) => (a < b ? -1 : Number(a > b));

/**
 * Drafts and report of a library: `files` is { name, sha256, text }[] in any order, without `text` when the file
 * is too large to read.
 * Returns { drafts: Map of draft ID to style, report }. Equal input gives equal output.
 */
export function scanDesigns(files, { catalog = LIBRARY_FONTS } = {}) {
  const accepted = [];
  const rejectedFiles = [];
  for (const { name, sha256, text } of [...files].sort((a, b) => ascending(a.name, b.name))) {
    if (text === undefined) {
      rejectedFiles.push({ file: name, reason: 'too_large' });
      continue;
    }
    const design = parseDesign(text);
    const { style, derived, problem } = design ? toVisualStyle(design, { catalog }) : { problem: { reason: 'format' } };
    if (style) accepted.push({ name, sha256, style, derived, brandWords: brandWords(design, name, catalog), colorNames: [...new Set(design.colors.map((color) => color.name))] });
    else rejectedFiles.push({ file: name, ...problem });
  }
  const key = ({ style: { colors }, sha256 }) => `${colors.background} ${colors.accent} ${sha256}`;
  accepted.sort((a, b) => ascending(key(a), key(b)));
  const numbers = new Map();
  const drafts = new Map();
  const entries = accepted.map(({ name, sha256, style, ...rest }) => {
    const group = `${style.mode}-${hueName(style.colors.accent)}`;
    numbers.set(group, (numbers.get(group) ?? 0) + 1);
    const draftId = `${group}-${String(numbers.get(group)).padStart(3, '0')}`;
    drafts.set(draftId, { ...style, id: draftId, title: `Bản nháp ${draftId}` });
    return { draftId, file: name, sha256, ...rest };
  }).sort((a, b) => ascending(a.draftId, b.draftId));
  return { drafts, report: {
    counts: { files: files.length, accepted: entries.length, rejected: rejectedFiles.length }, accepted: entries, rejected: rejectedFiles,
  } };
}
