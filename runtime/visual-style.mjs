// Visual styles: one file of colors, fonts, shapes and motion (runtime/styles/<id>/visual-style.json)
// that several renderers read. Pure JavaScript: Node and the Remotion bundle both import it.
// src/services/visual-styles.mjs loads, checks and pins the files.

/** The look of the kit without a style. It keeps today's values where a default would change the picture. */
export const DEFAULT_STYLE_ID = 'classic';

// --------------------------------------------------------------- colors ----

const WHITE = '#FFFFFF';
const BLACK = '#000000';

/** [r, g, b, a] of `#RRGGBB` or `rgba(r, g, b, a)`. */
function channels(color) {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu.exec(color);
  if (hex) return [...hex.slice(1).map((part) => Number.parseInt(part, 16)), 1];
  const parts = /^rgba\(([^)]+)\)$/u.exec(color)?.[1].split(',').map(Number);
  if (parts?.length !== 4 || parts.some((part) => !Number.isFinite(part))) throw new Error(`Unknown color: ${color}`);
  return parts;
}

const toHex = (rgb) => `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('').toUpperCase()}`;

/** A color at opacity `a`: 'rgba(r, g, b, a)'. Floating point noise of a factor is cut off. */
export function alpha(color, a) {
  return `rgba(${channels(color).slice(0, 3).join(', ')}, ${Number(a.toFixed(4))})`;
}

/** 'r, g, b' of a color, for an opacity that CSS computes. */
export const rgbOf = (color) => channels(color).slice(0, 3).join(', ');

/** Hex of a translucent color on a background. */
export function opaque(color, background) {
  const [front, back] = [channels(color), channels(background)];
  return toHex(front.slice(0, 3).map((value, index) => value * front[3] + back[index] * (1 - front[3])));
}

/** Hex of the opaque color at share `t` of the way from `a` to `b`. */
export const mix = (a, b, t) => opaque(alpha(b, t), a);

/** WCAG contrast of two opaque colors, 1 to 21. */
export function contrast(a, b) {
  const [dark, light] = [a, b].map((color) => {
    const [r, g, blue] = channels(color).slice(0, 3)
      .map((value) => value / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  }).sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

// ------------------------------------------------------------ expansion ----

/** What `overrides` holds when a style does not set it. `style` already has its optional core keys. */
function overrideDefaults({ id, mode, colors, code }) {
  const light = mode === 'light';
  const { background, text, muted, accent, accentEnd, accent2, ok, warn } = colors;
  const surface = opaque(colors.surface, background);
  const palette = { bg: background, panel: surface, chrome: surface, accent, text, muted };
  const blob = (color, a) => alpha(color, light ? a / 2 : a);
  return {
    tint: text, gloss: 0, shade: light ? 0.35 : 1, halo: accent, mark: accent,
    title: { slide: [text, text, text], hero: [text, text, text], shadow: 0 },
    backdrop: {
      glow: background, blobs: [blob(accent, 0.18), blob(accent2, 0.12), blob(accent, 0.10)], photo: false, scrim: alpha(background, 0.40),
    },
    overlay: { caption: surface, card: surface },
    hero: {
      name: text, soft: text, muted, eyebrow: accent, eyebrowDot: accent, star: accent, chipAccent: accent, chipBase: accent, language: accent2,
    },
    terminal: {
      background: code.background, tint: code.text, label: code.comment, text: code.text, prompt: code.keyword, ok: code.string,
      comment: code.comment, title: [code.text, code.text, code.text],
    },
    browser: { repo: palette, stat: palette, terminal: palette, popover: surface },
    confetti: [accent, accentEnd, accent2, ok, warn, text, accent],
    // `classic` names no presenter color: Chibi keeps the accent of the video settings there.
    ...(id !== DEFAULT_STYLE_ID && { presenter: accent }),
  };
}

/**
 * What `overrides.tour` holds when a style does not set it, from a style whose other overrides are filled in.
 * `classic` has no page values: its page keeps the colors of runtime/tour-design/ds.css and of the page prompt.
 */
function tourDefaults({ id, mode, colors, overrides: { tint, backdrop } }) {
  const { background, text, muted, accent, accentEnd, accent2, line } = colors;
  const fill = alpha(tint, 0.04);
  return {
    ...(id !== DEFAULT_STYLE_ID && {
      page: [backdrop.glow, background], ink: text, dim: muted, accentText: accent, accent2Text: accent2,
      panel: fill, panelEdge: line, tile: fill, tileEdge: line,
    }),
    focus: [accent, accentEnd, accent2], star: accent, pulse: accent, vignette: mode === 'light' ? 0 : 0.55, shutter: background,
  };
}

/**
 * `overrides.paper` of a style: the keys it sets and defaults for the others. A default that is made from
 * another paper color follows the value the style set for that one.
 */
function paperTokens({ colors, code, shape }, { code: ownCode, terminal: ownTerminal, ...own } = {}) {
  const base = {
    background: colors.background, ink: colors.text, accent: colors.accent, onAccent: colors.onAccent, muted: colors.muted,
    card: opaque(colors.surface, own.background ?? colors.background), ...own,
  };
  const { background, ink, accent, card } = base;
  const block = opaque(code.background, background);
  const terminal = { background: block, bar: opaque(code.bar, block), text: code.text, ...ownTerminal };
  return {
    ...base, grid: alpha(ink, 0.05), track: mix(card, ink, 0.08), active: mix(card, accent, 0.18), step: mix(card, accent, 0.10),
    screen: mix(card, colors.accent2, 0.15), phone: mix(card, ink, 0.04), row: mix(card, ink, 0.04), idle: mix(card, ink, 0.12),
    floor: mix(background, ink, 0.25), cast: ink, shadow: shape.shadow, ...own,
    code: { background: block, text: code.text, gutter: code.comment, ...ownCode },
    terminal: { edge: mix(terminal.background, terminal.text, 0.25), ...terminal },
  };
}

/** Fill every optional key of a style file. The result is plain JSON of the same shape as the file. */
export function expandVisualStyle(file) {
  const { colors, code, overrides = {} } = file;
  const style = {
    ...file,
    colors: { ...colors, accentEnd: colors.accentEnd ?? colors.accent, accent2: colors.accent2 ?? colors.accent, line: colors.line ?? alpha(colors.text, 0.14) },
    code: { ...code, bar: code.bar ?? code.background },
  };
  const defaults = overrideDefaults(style);
  const isGroup = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const { paper, tour, ...rest } = overrides;
  const filled = { ...style, overrides: Object.fromEntries(Object.entries({ ...defaults, ...rest })
    .map(([key, value]) => [key, isGroup(value) ? { ...defaults[key], ...value } : value])) };
  filled.overrides.tour = { ...tourDefaults(filled), ...tour };
  filled.overrides.paper = paperTokens(style, paper);
  return structuredClone(filled);
}

/**
 * The tokens for a scene of the dark Slide that is drawn on the paper sheet: its core colors are those of
 * `overrides.paper`. Paper has no light, so halos and highlights are off.
 */
export function onPaper(tokens) {
  const { colors, shape, overrides } = tokens;
  const { background, card, ink, muted, accent, onAccent, shadow } = overrides.paper;
  return {
    ...tokens, emphasis: 'flat', shape: { ...shape, shadow },
    colors: { ...colors, background, surface: card, text: ink, muted, accent, accentEnd: accent, onAccent, line: alpha(ink, 0.14) },
    overrides: { ...overrides, tint: ink, gloss: 0 },
  };
}

// ------------------------------------------------------------- contrast ----

/** Pairs a style must keep readable: { path, color, on: [backgrounds], minimum } of expanded tokens. */
function contrastPairs({ colors, chart, code }) {
  const { background } = colors;
  const grounds = [background, opaque(colors.surface, background)];
  const codeGround = [opaque(code.background, background)];
  const pair = (path, color, on, minimum) => ({ path, color, on, minimum });
  return [
    ...['text', 'muted'].map((key) => pair(`colors.${key}`, colors[key], grounds, 4.5)),
    pair('code.text', code.text, codeGround, 4.5),
    ...['accent', 'ok', 'fail', 'warn'].map((key) => pair(`colors.${key}`, colors[key], grounds, 3)),
    pair('colors.onAccent', colors.onAccent, [colors.accent, colors.accentEnd], 3),
    ...['comment', 'string', 'keyword', 'number', 'punctuation'].map((key) => pair(`code.${key}`, code[key], codeGround, 3)),
    ...chart.map((color, index) => pair(`chart.${index}`, color, [background], 3)),
  ];
}

/** Text of a generated Tour on its page, on a tile and, for the result lines, on the terminal tile. */
function tourPairs({ colors, code, overrides: { tour } }) {
  const terminal = tour.page.map((ground) => opaque(code.background, ground));
  const tiles = tour.page.map((ground) => opaque(tour.tile, ground));
  return [
    ...['ink', 'dim'].map((key) => ({ path: `overrides.tour.${key}`, color: tour[key], on: [...tour.page, ...tiles], minimum: 4.5 })),
    ...['accentText', 'accent2Text'].map((key) => ({ path: `overrides.tour.${key}`, color: tour[key], on: tiles, minimum: 3 })),
    ...['ok', 'fail'].map((key) => ({ path: `colors.${key}`, color: colors[key], on: [...tiles, ...terminal], minimum: 3 })),
  ];
}

/** Backgrounds of the paper Slide that are made from `card` when a style does not set them. */
const CARD_SHADES = ['active', 'step', 'phone', 'row'];

/** As `contrastPairs`, for the paper Slide. `on` holds keys of the paper tokens. */
function paperPairs({ overrides: { paper } }) {
  const pair = (key, on, minimum) => ({ key, on, minimum });
  const value = (key) => key.split('.').reduce((group, part) => group[part], paper);
  return [
    pair('ink', ['background', 'card', ...CARD_SHADES], 4.5),
    pair('muted', ['background', 'card'], 4.5),
    pair('code.text', ['code.background'], 4.5),
    pair('terminal.text', ['terminal.background', 'terminal.bar'], 4.5),
    pair('accent', ['background', 'card', 'code.background', 'terminal.background'], 3),
    pair('onAccent', ['accent'], 3),
    pair('code.gutter', ['code.background'], 3),
  ].map(({ key, on, minimum }) => ({ key, color: value(key), on: on.map((ground) => [ground, value(ground)]), minimum }));
}

/**
 * Contrast problems of the paper Slide. A color that fails on every background is at fault itself; otherwise
 * the backgrounds it fails on are. A shade that only follows a failing `card` is not named.
 */
function paperProblems(tokens, own = {}) {
  const problems = new Map();
  for (const { key, color, on, minimum } of paperPairs(tokens)) {
    const failing = on.map(([ground, value]) => [ground, contrast(color, value)]).filter(([, ratio]) => ratio < minimum);
    const followsCard = (ground) => CARD_SHADES.includes(ground) && !Object.hasOwn(own, ground) && failing.some(([name]) => name === 'card');
    const named = failing.length === on.length ? [[key, Math.min(...failing.map(([, ratio]) => ratio))]] : failing.filter(([ground]) => !followsCard(ground));
    for (const [name, ratio] of named) {
      const path = `overrides.paper.${name}`;
      if (!(problems.get(path)?.ratio <= ratio)) problems.set(path, { path, color, ratio, minimum });
    }
  }
  return [...problems.values()];
}

/** Every pair a style is checked for: { path, color, on: [backgrounds], minimum }[]. `file` is a style file. */
export function stylePairs(file) {
  const tokens = expandVisualStyle(file);
  return [
    ...contrastPairs(tokens), ...tourPairs(tokens),
    ...paperPairs(tokens).map(({ key, color, on, minimum }) => ({ path: `overrides.paper.${key}`, color, on: on.map(([, value]) => value), minimum })),
  ];
}

/** One `contrast` problem per color that is too close to a background, with its lowest ratio. */
export function contrastProblems(file) {
  const tokens = expandVisualStyle(file);
  const tooClose = (pairs) => pairs.map(({ on, ...pair }) => ({ ...pair, ratio: Math.min(...on.map((background) => contrast(pair.color, background))) }))
    .filter(({ ratio, minimum }) => ratio < minimum);
  const core = tooClose(contrastPairs(tokens));
  // A paper or Tour color taken from a core color that already failed is the same problem.
  const reported = new Set(core.map(({ color }) => color));
  const derived = [...paperProblems(tokens, file.overrides?.paper), ...tooClose(tourPairs(tokens))].filter(({ color }) => !reported.has(color));
  // Rounded down, so a value just under the limit is not reported as equal to it.
  return [...core, ...derived].map(({ path, ratio, minimum }) => ({ path, reason: 'contrast', actual: Math.floor(ratio * 100) / 100, expected: minimum }));
}

// ---------------------------------------------------------------- fonts ----

/** In the page of every renderer, with all Vietnamese letters. */
const FALLBACK_FONT = 'Be Vietnam Pro';

/**
 * CSS font-family of a font of a style. A sign the font lacks comes from the bundled Be Vietnam Pro, never
 * from the host. `generic` ends the list: a generic family, or the system fonts a component names for code.
 */
export const fontStack = (family, generic = 'sans-serif') =>
  [...new Set([family, FALLBACK_FONT])].map((name) => `"${name}"`).concat(generic).join(', ');

// -------------------------------------------------------------- helpers ----

/** Functions that apply shape, emphasis and the factors of a style to one value of a component. */
export function styleHelpers({ colors, shape, emphasis, overrides }) {
  const glowing = (a) => (emphasis === 'flat' ? 0 : a);
  return {
    /** Corner radius. A pill (999) is square at factor 0 and round otherwise. */
    r: (px) => (px === 999 ? (shape.radius === 0 ? 0 : px) : px * shape.radius),
    /** Border width, at least 1. Factor 1 keeps the input. */
    border: (px) => (shape.stroke === 1 ? px : Math.max(1, px * shape.stroke)),
    /** Faint fills and lines. */
    tint: (a) => alpha(overrides.tint, a),
    /** White highlights. */
    gloss: (a) => alpha(WHITE, a * overrides.gloss),
    /** Black shadows. */
    shade: (a) => alpha(BLACK, a * overrides.shade),
    /** Accent light. */
    glow: (a) => alpha(colors.accent, glowing(a)),
    /** The accent as a fill or a border, which `flat` keeps. */
    accentAt: (a) => alpha(colors.accent, a),
    /** Light in any other color. */
    lit: (color) => (emphasis === 'flat' ? 'transparent' : color),
    /** Light of bars and cards. */
    halo: (a) => alpha(overrides.halo, glowing(a)),
    /** Shadow of a card or badge: `soft` is the shadow the component draws today. */
    shadow: (soft) => ({ soft, hard: `10px 10px 0 ${colors.line}`, none: 'none' })[shape.shadow],
  };
}
