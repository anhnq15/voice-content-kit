// Colors the AI writes on a Tour page although the prompt forbids them. A page in a visual style other than
// `classic` loses them before it is checked and stored, so a style also holds where the answer ignored the prompt.
import { load } from 'cheerio';
import postcss from 'postcss';
import parseValue from 'postcss-value-parser';

// ------------------------------------------------------------- literals ----

const COLOR_NAMES = new Set(('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood '
  + 'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey '
  + 'darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey '
  + 'darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite '
  + 'gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon '
  + 'lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue '
  + 'lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid '
  + 'mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin '
  + 'navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff '
  + 'peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver '
  + 'skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow '
  + 'yellowgreen').split(' '));
const COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'device-cmyk']);
// A color name is an ordinary word in the value of these properties.
const WORD_PROPERTY = /^(?:font|grid|animation|transition|counter|container|view-transition|will-change|content$|quotes$|page$)/u;

/** True when a CSS value holds a fixed color. Colors made from a --ds-* variable follow the style. */
function hasColor(value) {
  const inNodes = (nodes) => nodes.some((node) => {
    if (node.type === 'word') return /^#[0-9a-f]{3,8}$/iu.test(node.value) || COLOR_NAMES.has(node.value.toLowerCase());
    if (node.type !== 'function') return false;
    const name = node.value.toLowerCase();
    if (name === 'url') return false;
    if (name === 'var') {
      const variable = node.nodes[0]?.value ?? '';
      // The fallback of a --ds-* variable is never drawn. Tailwind keeps its palette in --color-*.
      return !variable.startsWith('--ds-') && (variable.startsWith('--color-') || inNodes(node.nodes.slice(1)));
    }
    if (COLOR_FUNCTIONS.has(name)) return !/var\(\s*--ds-/u.test(parseValue.stringify(node.nodes));
    return inNodes(node.nodes);
  });
  return inNodes(parseValue(value).nodes);
}

// -------------------------------------------------------------- classes ----

const NEUTRAL = new Set(['slate', 'gray', 'zinc', 'neutral', 'stone']);
const GREEN = new Set(['green', 'emerald', 'lime']);
const RED = new Set(['red', 'rose']);
const SHADE = /^(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(\d{2,3})$/u;
const DROPPED = /^(?:from|via|to|ring|ring-offset|inset-ring|shadow|inset-shadow|drop-shadow|text-shadow|outline|divide|decoration|fill|stroke|caret|placeholder|accent)-/u;
const GRADIENT = /^bg-(?:gradient-to-|linear-|radial(?:-|$)|conic(?:-|$))/u;
// The classes of ds.css that set the color of text.
const DS_TEXT = /^ds-(?:eyebrow|title|badge|badge--accent|trend|stat|stat__unit|card-hl__delta|compare__(?:ok|fail)|term__(?:path|line|ps1)|term__line--[a-z]+|flow-step__(?:num|label|desc)|ink|body|dim|ok|fail|accent-text)$/u;

/** Split a class at the colons outside brackets: the variants and the utility. */
function splitVariants(name) {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < name.length; index++) {
    if ('[('.includes(name[index])) depth++;
    else if ('])'.includes(name[index])) depth--;
    else if (name[index] === ':' && depth === 0) start = index + 1;
  }
  return { variant: start > 0, utility: name.slice(start).replace(/^!|!$/gu, '') };
}

/**
 * The color of a Tailwind color value: { family, shade }, or null when the value is no fixed color.
 * `family` is 'white', 'black', a palette name, or 'fixed' for a value in brackets.
 */
function classColor(value) {
  const arbitrary = /^\[(.+)\](?:\/.+)?$/u.exec(value)?.[1] ?? /^(\(--.+\))(?:\/.+)?$/u.exec(value)?.[1];
  if (arbitrary) {
    const css = arbitrary.startsWith('(') ? `var${arbitrary}` : arbitrary.replace(/^[a-z-]+:/u, '').replaceAll('_', ' ');
    return hasColor(css) ? { family: 'fixed' } : null;
  }
  const name = value.replace(/\/.+$/u, '');
  if (name === 'white' || name === 'black') return { family: name };
  const [, family, shade] = SHADE.exec(name) ?? [];
  return family ? { family, shade: Number(shade) } : null;
}

const isNeutral = ({ family }) => family === 'white' || family === 'black' || NEUTRAL.has(family);

/** What a class becomes: undefined when it is kept, null when it goes, or the ds-* class in its place. */
function replacementFor(name) {
  const { variant, utility } = splitVariants(name);
  const result = (() => {
    // [color:#fff] and [--x:red]
    const property = /^\[(-{0,2}[a-z][\w-]*):(.+)\]$/iu.exec(utility);
    if (property) return !WORD_PROPERTY.test(property[1]) && hasColor(property[2].replaceAll('_', ' ')) ? null : undefined;
    if (GRADIENT.test(utility)) return null;
    const dropped = DROPPED.exec(utility);
    if (dropped) return classColor(utility.slice(dropped[0].length)) ? null : undefined;
    const [, kind, value] = /^(text|bg|border(?:-[xytrblse])?)-(.+)$/u.exec(utility) ?? [];
    if (!kind) return undefined;
    // Text clipped to a gradient that is gone would be invisible.
    if (kind === 'text' && value === 'transparent') return 'ds-accent-text';
    const color = classColor(value);
    if (!color) return undefined;
    if (kind === 'bg') return /^\[.*gradient\(/u.test(value) ? null : isNeutral(color) ? 'ds-tile' : 'ds-tile--accent';
    if (kind !== 'text') return isNeutral(color) ? 'ds-tile-edge' : 'ds-accent-edge';
    if (GREEN.has(color.family)) return 'ds-ok';
    if (RED.has(color.family)) return 'ds-fail';
    if (!isNeutral(color)) return 'ds-accent-text';
    return color.family === 'white' || color.shade <= 300 ? 'ds-body' : 'ds-dim';
  })();
  return result !== undefined && variant ? null : result;
}

// ----------------------------------------------------------------- page ----

/** Elements that lie under the whole page: the kit paints what is behind the tiles. */
const PAGE = 'html, body, main, article';
/** With the tiles, which have a surface by class only. */
const GROUND = `${PAGE}, section`;
const GROUND_SELECTOR = /(?:^|[\s>+~,])(?:html|body|main|article|section)(?![\w-])[^\s>+~,]*(?=,|$)/iu;
const COMPLETE = /^\s*(?:<!doctype html>\s*)?<html[\s>][\s\S]*<\/html>\s*$/iu;

/** Remove fixed colors from a CSS block. `onGround` says which rule draws the page ground. */
function cleanCss(root, onGround, found) {
  root.walkDecls((decl) => {
    if (decl.parent.selector?.includes('.ds-term__dot')) return;
    const property = decl.prop.toLowerCase();
    const background = /^background(?:-color|-image)?$/u.test(property);
    if (!(background && onGround(decl.parent)) && (WORD_PROPERTY.test(property) || !hasColor(decl.value))) return;
    const siblings = decl.parent.nodes;
    found(decl);
    decl.remove();
    // Text clipped to the removed background would be invisible.
    if (background) {
      for (const clipped of siblings.filter(({ type, prop = '', value }) => type === 'decl'
        && /^(?:color|-webkit-text-fill-color)$/iu.test(prop) && value.trim().toLowerCase() === 'transparent')) {
        found(clipped);
        clipped.remove();
      }
    }
  });
}

function parseCss(source) {
  try {
    return postcss.parse(source);
  } catch (error) {
    if (error.name === 'CssSyntaxError') return null; // the sanitizer of the page reports it
    throw error;
  }
}

/** Clean a page. `found` names every color, `fixes` counts them by where they stood. */
function clean(html) {
  const fixes = { classes: 0, inline: 0, css: 0, attributes: 0 };
  const found = [];
  // Cheerio closes an answer that was cut off, which generatedTourPage must still see and refuse.
  if (typeof html !== 'string' || !COMPLETE.test(html)) return { html, fixes, found };
  const $ = load(html);
  const count = (kind, text) => {
    fixes[kind]++;
    found.push(text);
  };
  const matches = (selector) => {
    try {
      return $(selector).is(GROUND);
    } catch {
      return false; // a selector cheerio cannot read, such as body::before
    }
  };

  $('style').each((_, element) => {
    const root = parseCss($(element).text());
    if (!root) return;
    const before = fixes.css;
    cleanCss(root, ({ selector }) => Boolean(selector) && (GROUND_SELECTOR.test(selector) || matches(selector)), (decl) => count('css', `${decl}`));
    if (fixes.css > before) $(element).text(root.toString());
  });

  $('*').each((_, element) => {
    const node = $(element);
    const dot = node.hasClass('ds-term__dot');
    if (element.attribs.class && !dot) {
      const names = element.attribs.class.split(/\s+/u).filter(Boolean);
      const kept = [];
      let changed = false;
      const wanted = names.map((name) => ({ name, to: replacementFor(name) }));
      let hasText = wanted.some(({ name, to }) => to === undefined && DS_TEXT.test(name));
      for (const { name, to } of wanted) {
        if (to === undefined) {
          kept.push(name);
          continue;
        }
        changed = true;
        count('classes', name);
        const text = to && DS_TEXT.test(to);
        if (!to || (text && hasText) || kept.includes(to) || names.includes(to) || (to.startsWith('ds-tile') && !to.endsWith('edge') && node.is(PAGE))) continue;
        hasText ||= text;
        kept.push(to);
      }
      if (changed) node.attr('class', kept.join(' '));
    }
    if (element.attribs.style && !dot) {
      const root = parseCss(`x{${element.attribs.style}}`);
      if (root?.nodes.length === 1) {
        const before = fixes.inline;
        cleanCss(root, () => node.is(GROUND), (decl) => count('inline', `${decl}`));
        if (fixes.inline > before) {
          const rest = (root.first.nodes ?? []).map(String).join(';');
          if (rest) node.attr('style', rest);
          else node.removeAttr('style');
        }
      }
    }
    for (const key of ['fill', 'stroke']) {
      if (element.attribs[key] && hasColor(element.attribs[key])) {
        count('attributes', `${key}="${element.attribs[key]}"`);
        node.attr(key, 'currentColor');
      }
    }
  });
  return { html: found.length ? $.html() : html, fixes, found };
}

/** Put the colors of the style in place of fixed colors: { html, fixes: { classes, inline, css, attributes } }. */
export function normalizeTourColors(html) {
  const { html: cleaned, fixes } = clean(html);
  return { html: cleaned, fixes };
}

/** Every fixed color and page background still on a page, as it is written there. [] after normalizeTourColors. */
export const tourColorLiterals = (html) => clean(html).found;
