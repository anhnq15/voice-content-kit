#!/usr/bin/env node
// Turn a legacy Voice UI config (slide video-config, html-tour config or
// frame.config.json) into a kit plan with the same narration, scene order and
// layout facts, so legacy and kit can render the same content.
//
//   node scripts/legacy-config-to-plan.mjs <slide|tour|frame> <config.json> [--pages <frame-html-dir>]
//
// `legacyToPlan` returns a plan that validates against the kit schema
// (slide-plan/v1, tour-plan/v1, frame-plan/v1). Legacy fields the kit schema
// cannot hold yet are listed on the non-enumerable `unmapped` property of the
// returned plan ({ scene?, path, value }[]), so the plan itself stays valid JSON.
import { readdir, readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { validate } from '../src/contracts/index.mjs';

export const PLAN_SCHEMA = { slide: 'slide-plan/v1', tour: 'tour-plan/v1', frame: 'frame-plan/v1' };

const ID = /^[a-z][a-z0-9-]{0,63}$/;
const toId = (value, fallback) => {
  const id = String(value ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 64);
  return ID.test(id) ? id : fallback;
};
const text = (value) => (typeof value === 'string' ? value.trim() : '');
const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== ''));

/** "352.3k" → 352300, "1.2M" → 1200000, "29,872" → 29872. */
export function parseCount(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
  const match = /^\s*([0-9][0-9.,]*)\s*([kmb])?\b/i.exec(String(value ?? ''));
  if (!match) return undefined;
  const scale = { k: 1e3, m: 1e6, b: 1e9 }[match[2]?.toLowerCase()] ?? 1;
  const number = Number(scale === 1 ? match[1].replaceAll(',', '') : match[1].replace(',', '.'));
  return Number.isFinite(number) ? Math.round(number * scale) : undefined;
}

function metadataOf(config) {
  const meta = config.tiktokMetadata ?? {};
  const title = text(meta.title) || text(config.title) || 'Untitled';
  const hashtags = [...new Set((meta.hashtags ?? []).map((tag) => String(tag).trim()).filter(Boolean)
    .map((tag) => (tag.startsWith('#') ? tag : `#${tag}`)))];
  return { title, description: text(meta.description) || title, hashtags };
}

function tracker() {
  const list = [];
  const add = (scene, path, value) => {
    if (value !== undefined) list.push(scene ? { scene, path, value } : { path, value });
  };
  /** Record every key of `object` not in `used`. */
  add.rest = (scene, prefix, object, used) => {
    for (const [key, value] of Object.entries(object ?? {})) {
      if (!used.includes(key)) add(scene, prefix ? `${prefix}.${key}` : key, value);
    }
  };
  return { list, add };
}

function attach(plan, unmapped, kind) {
  validate(PLAN_SCHEMA[kind], plan, `legacy ${kind}`);
  Object.defineProperty(plan, 'unmapped', { value: unmapped, enumerable: false });
  return plan;
}

function requireVietnamese(config, kind) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`legacy ${kind} config must be an object`);
  if ((config.lang ?? 'vi') !== 'vi') throw new Error(`legacy ${kind} narration must be Vietnamese (lang=vi)`);
}

function keepTop(config, metadata, add, used) {
  add.rest(null, '', config, ['lang', 'tiktokMetadata', ...used]);
  if (text(config.title) && text(config.title) !== metadata.title) add(null, 'title', config.title);
}

// ---------------------------------------------------------------- slide ----

const cap = (scene, path, items, max, add) => {
  if (items.length > max) add(scene, path, items.slice(max));
  return items.slice(0, max);
};

function slideLayout(slide, add) {
  const { id, type } = slide;
  const data = slide.data ?? {};
  const rest = (used) => add.rest(id, 'data', data, used);
  switch (type) {
    case 'title':
      if (text(data.repoPath)) {
        rest(['heading', 'subheading', 'repoPath', 'language', 'stars', 'forks']);
        return defined({
          kind: 'repo', heading: data.heading, repository: data.repoPath, subheading: text(data.subheading) || data.heading,
          language: text(data.language) || undefined, stars: parseCount(data.stars), forks: parseCount(data.forks),
        });
      }
      rest(['heading', 'subheading']);
      return defined({ kind: 'title', heading: data.heading, subheading: text(data.subheading) || undefined });
    case 'bullets':
      rest(['heading', 'items']);
      data.items.forEach((item, index) => add.rest(id, `data.items.${index}`, item, item.status === 'none' ? ['text', 'status'] : ['text']));
      return { kind: 'bullets', heading: data.heading, items: cap(id, 'data.items', data.items.map((item) => item.text), 6, add) };
    case 'workflow':
      rest(['heading', 'nodes']);
      data.nodes.forEach((node, index) => add.rest(id, `data.nodes.${index}`, node, ['label', 'sub']));
      return {
        kind: 'workflow', heading: data.heading,
        steps: cap(id, 'data.nodes', data.nodes.map((node) => ({ title: node.label, detail: text(node.sub) || node.label })), 4, add),
      };
    case 'code':
      rest(['heading', 'filename', 'lines', 'highlight', ...(data.lang === 'plain' ? [] : ['lang'])]);
      if (data.lang === 'plain') add(id, 'data.lang', data.lang);
      return defined({
        kind: 'code', heading: text(data.heading) || text(data.filename) || 'Code', lang: data.lang === 'plain' ? undefined : data.lang,
        filename: data.filename, lines: cap(id, 'data.lines', data.lines, 6, add),
        highlight: data.highlight?.filter((line) => line <= 6),
      });
    case 'comparison':
      rest(['heading', 'left', 'right']);
      return {
        kind: 'comparison', heading: data.heading,
        left: { title: data.left.title, points: cap(id, 'data.left.points', data.left.points, 3, add) },
        right: { title: data.right.title, points: cap(id, 'data.right.points', data.right.points, 3, add) },
      };
    case 'quiz':
      rest(['question', 'options']);
      data.options.forEach((option, index) => add(id, `data.options.${index}.key`, option.key));
      return { kind: 'quiz', heading: data.question, options: cap(id, 'data.options', data.options.map((option) => option.text), 4, add) };
    case 'stat':
      rest(['tag', 'value', 'unit', 'prefix', 'label', 'sub']);
      return defined({
        kind: 'stat', heading: text(data.tag) || text(data.label) || String(data.value), value: data.value, unit: data.unit, prefix: data.prefix,
        label: text(data.label) || text(data.tag) || String(data.value), sub: data.sub, tag: data.tag,
      });
    case 'timeline':
      rest(['heading', 'items']);
      data.items.forEach((item, index) => add(id, `data.items.${index}.emoji`, item.emoji));
      return {
        kind: 'timeline', heading: data.heading,
        items: cap(id, 'data.items', data.items.map((item) => defined({ time: item.time, label: item.label, sub: item.sub, status: item.status })), 5, add),
      };
    case 'chart':
      rest(['heading', 'kind', 'unit', 'items']);
      return defined({ kind: 'chart', heading: data.heading, chart: data.kind ?? 'bar', unit: data.unit, items: cap(id, 'data.items', data.items, 6, add) });
    case 'logos':
      rest(['heading', 'subheading', 'items']);
      data.items.forEach((item, index) => add(id, `data.items.${index}.src`, item.src));
      return defined({
        kind: 'logos', heading: text(data.heading) || text(data.subheading) || 'Logos', subheading: data.subheading,
        items: cap(id, 'data.items', data.items.map((item) => ({ label: item.label })), 6, add),
      });
    case 'image':
      rest(['heading']);
      add(id, 'data.src', data.src);
      return {
        kind: 'image', heading: text(data.heading) || basename(data.src), assetId: toId(basename(data.src).replace(/\.[^.]+$/, ''), 'image'),
        alt: text(data.heading) || basename(data.src),
      };
    case 'kinetic':
      rest(['heading', 'phrases']);
      return { kind: 'kinetic', heading: text(data.heading) || data.phrases[0], phrases: data.phrases };
    case 'stickman':
    case 'terminal':
    case 'sketch':
      return { kind: type, ...data };
    default:
      throw new Error(`legacy slide ${id} has unknown type ${type}`);
  }
}

function slideToPlan(config) {
  requireVietnamese(config, 'slide');
  if (!Array.isArray(config.slides) || config.slides.length === 0) throw new Error('legacy slide config needs slides[]');
  const { list, add } = tracker();
  const metadata = metadataOf(config);
  keepTop(config, metadata, add, ['title', 'slides']);
  const scenes = config.slides.map((slide, index) => {
    const id = toId(slide.id, `scene-${index + 1}`);
    if (id !== slide.id) add(slide.id, 'id', slide.id);
    add.rest(slide.id, '', slide, ['id', 'type', 'narration', 'data', ...(slide.caption === slide.narration ? ['caption'] : [])]);
    return { id, narration: slide.narration, layout: slideLayout(slide, add) };
  });
  const plan = { schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata, scenes };
  return attach(plan, list, 'slide');
}

// ----------------------------------------------------------------- tour ----

function tourToPlan(config, { pageId } = {}) {
  requireVietnamese(config, 'tour');
  if (!Array.isArray(config.segments) || config.segments.length === 0) throw new Error('legacy tour config needs segments[]');
  const { list, add } = tracker();
  const metadata = metadataOf(config);
  keepTop(config, metadata, add, ['title', 'segments', 'theme', 'htmlPage', 'viewport', 'transitionMs', 'fitPadding', 'kenBurns', 'captions',
    'browserIntro', 'repoLabels']);
  // A local intro page or loading image is a legacy asset path the kit plan cannot carry.
  for (const key of ['page', 'loadingPage', 'favicon']) if (config.browserIntro?.[key]) add(null, `browserIntro.${key}`, config.browserIntro[key]);
  const pageOf = (path) => {
    const fallback = toId(basename(path ?? '', '.html'), 'page');
    return typeof pageId === 'function' ? pageId(path) : pageId ?? fallback;
  };
  if (config.htmlPage) add(null, 'htmlPage', config.htmlPage);
  const scenes = config.segments.map((segment, index) => {
    const id = toId(segment.id, `scene-${index + 1}`);
    if (id !== segment.id) add(segment.id, 'id', segment.id);
    const focus = segment.focus ?? {};
    if (!focus.bbox) throw new Error(`legacy tour segment ${segment.id} has no focus.bbox`);
    add.rest(segment.id, '', segment, ['id', 'narration', 'scene', 'motion', 'emphasis', 'cursor', 'annotation', 'lineFocus', 'htmlPage', 'viewport', 'focus']);
    add.rest(segment.id, 'focus', focus, ['selector', 'bbox', ...(focus.zoom === undefined || focus.zoom === 'fit' ? ['zoom'] : []), ...(focus.anchor === undefined || focus.anchor === 'center' ? ['anchor'] : [])]);
    if (segment.htmlPage) add(segment.id, 'htmlPage', segment.htmlPage);
    return defined({
      id, narration: segment.narration, group: segment.scene, motion: segment.motion, emphasis: segment.emphasis,
      annotation: segment.annotation, lineFocus: segment.lineFocus,
      cursor: segment.cursor && defined({ from: segment.cursor.from, to: segment.cursor.to, kind: segment.cursor.kind }),
      page: pageOf(segment.htmlPage ?? config.htmlPage),
      viewport: segment.viewport ?? config.viewport,
      focus: defined({ selector: text(focus.selector) || text(focus.fallbackSelector) || undefined, x: focus.bbox.x, y: focus.bbox.y, width: focus.bbox.w, height: focus.bbox.h }),
    });
  });
  const plan = {
    schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata,
    camera: defined({ padding: config.fitPadding ?? 48, transitionMs: config.transitionMs ?? 800, kenBurns: config.kenBurns ?? true, theme: config.theme }),
    ...(config.captions?.enabled !== undefined && { captions: config.captions.enabled }),
    ...(config.browserIntro && { browserIntro: defined({ url: config.browserIntro.url, title: config.browserIntro.title,
      stars: config.browserIntro.stars, forks: config.browserIntro.forks, durationSeconds: config.browserIntro.durationSeconds }) }),
    ...(config.repoLabels && Object.keys(config.repoLabels).length && { repoLabels: config.repoLabels }),
    scenes,
  };
  return attach(plan, list, 'tour');
}

// ---------------------------------------------------------------- frame ----

/** Read kit layout facts back out of a legacy frame page. */
export function layoutFromFrameHtml(html) {
  const $ = load(html);
  const clean = (node) => $(node).text().replace(/\s+/g, ' ').trim();
  const heading = clean($('h1').first()) || clean($('h2').first()) || clean($('title'));
  const repo = clean($('#repo-name, .repo-name, .github-repo-name').first());
  if (repo) {
    const stat = (name) => clean($(`[data-stat="${name}"]`).first());
    return defined({
      kind: 'repo', heading, repository: repo, subheading: clean($('.subtitle').first()) || heading,
      language: stat('language') || undefined, stars: parseCount(stat('stars').replace(/^[^0-9]*/, '')), forks: parseCount(stat('forks')),
    });
  }
  const steps = $('.step').toArray();
  if (steps.length) {
    return { kind: 'workflow', heading, steps: steps.map((step) => ({ title: clean($(step).find('.step-title')), detail: clean($(step).find('.step-detail')) })) };
  }
  const code = $('pre code, pre').first();
  if (code.length) {
    const lang = code.closest('[data-lang]').attr('data-lang');
    return defined({ kind: 'code', heading, lang, lines: code.text().split('\n') });
  }
  const points = $('.point-text').toArray();
  const items = points.length ? points : $('main li').toArray();
  if (items.length) return { kind: 'bullets', heading, items: items.map(clean) };
  return defined({ kind: 'title', heading, subheading: clean($('.subtitle').first()) || undefined });
}

function frameToPlan(config, { pages = {} } = {}) {
  requireVietnamese(config, 'frame');
  if (!Array.isArray(config.frames) || config.frames.length === 0) throw new Error('legacy frame config needs frames[]');
  const { list, add } = tracker();
  const metadata = metadataOf(config);
  keepTop(config, metadata, add, ['title', 'frames', 'captions']);
  const scenes = config.frames.map((frame, index) => {
    const id = toId(frame.id, `frame-${index + 1}`);
    if (id !== frame.id) add(frame.id, 'id', frame.id);
    add.rest(frame.id, '', frame, ['id', 'narration', 'transition', 'captionStyle', 'safeZoneProfile']);
    const html = pages[frame.id];
    if (html === undefined) add(frame.id, 'html', `frames/${frame.id}.html`);
    const captions = defined({ style: frame.captionStyle, safeZoneProfile: frame.safeZoneProfile });
    return defined({
      id, narration: frame.narration, page: id,
      layout: html === undefined ? undefined : layoutFromFrameHtml(html),
      transition: frame.transition === undefined ? undefined : typeof frame.transition === 'string' ? { kind: frame.transition } : frame.transition,
      captions: Object.keys(captions).length ? captions : undefined,
    });
  });
  const plan = {
    schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata,
    ...(config.captions?.enabled !== undefined && { captions: config.captions.enabled }),
    scenes,
  };
  return attach(plan, list, 'frame');
}

/**
 * legacyToPlan('slide'|'tour'|'frame', legacyConfig, options?) → kit plan.
 * Options: tour `{ pageId }` (string or path → id), frame `{ pages: { [frameId]: html } }`
 * to recover layout facts from the per-frame HTML legacy renders.
 */
export function legacyToPlan(kind, legacyConfig, options = {}) {
  if (kind === 'slide') return slideToPlan(legacyConfig);
  if (kind === 'tour') return tourToPlan(legacyConfig, options);
  if (kind === 'frame') return frameToPlan(legacyConfig, options);
  throw new Error(`kind must be slide, tour or frame, got ${kind}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const option = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const [kind, file] = args.filter((arg, index) => !arg.startsWith('--') && !['--pages'].includes(args[index - 1]));
  try {
    const config = JSON.parse(await readFile(file, 'utf8'));
    const options = {};
    if (option('--pages')) {
      const dir = option('--pages');
      options.pages = Object.fromEntries(await Promise.all((await readdir(dir)).filter((name) => name.endsWith('.html'))
        .map(async (name) => [name.slice(0, -5), await readFile(join(dir, name), 'utf8')])));
    }
    const plan = legacyToPlan(kind, config, options);
    for (const { scene, path, value } of plan.unmapped) {
      console.error(`[legacy-config-to-plan] unmapped ${scene ? `${scene}: ` : ''}${path} = ${JSON.stringify(value)}`);
    }
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
  } catch (error) {
    console.error(`[legacy-config-to-plan] ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
