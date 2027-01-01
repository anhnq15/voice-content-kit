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
  const { tour, ...rest } = overrides;
  const filled = { ...style, overrides: Object.fromEntries(Object.entries({ ...defaults, ...rest })
    .map(([key, value]) => [key, isGroup(value) ? { ...defaults[key], ...value } : value])) };
  filled.overrides.tour = { ...tourDefaults(filled), ...tour };
  return structuredClone(filled);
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

/** One `contrast` problem per color that is too close to a background, with its lowest ratio. */
export function contrastProblems(file) {
  const tokens = expandVisualStyle(file);
  const tooClose = (pairs) => pairs.flatMap(({ path, color, on, minimum }) => {
    const lowest = Math.min(...on.map((background) => contrast(color, background)));
    // Rounded down, so a value just under the limit is not reported as equal to it.
    return lowest >= minimum ? [] : [{ color, problem: { path, reason: 'contrast', actual: Math.floor(lowest * 100) / 100, expected: minimum } }];
  });
  const core = tooClose(contrastPairs(tokens));
  // A Tour color taken from a core color that already failed is the same problem.
  const reported = new Set(core.map(({ color }) => color));
  return [...core, ...tooClose(tourPairs(tokens)).filter(({ color }) => !reported.has(color))].map(({ problem }) => problem);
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
