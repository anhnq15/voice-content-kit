import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { posix as path } from 'node:path';
import Ajv from 'ajv';
import { load } from 'cheerio';
import { frameWindows, libraryClock, resolveChibiSegmentsForWindow } from '../../../runtime/frame-timeline.mjs';
import { MOTION_CHIBI_RIG, motionChibiParts } from './chibi-profile.mjs';

const require = createRequire(import.meta.url);
const gsap = readFileSync(require.resolve('gsap/dist/gsap.min.js'), 'utf8');
const clock = readFileSync(new URL('../../../runtime/frame-library-clock.js', import.meta.url), 'utf8');
const types = {
  '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webm': 'video/webm', '.mp4': 'video/mp4',
};
const ajv = new Ajv({ allErrors: true });
// Several packs stop every animation at its end state under prefers-reduced-motion: reduce.
// Chromium takes that preference from the render host, so a host with "Reduce motion" on drew a
// still page. A video is not interactive, so pack pages always play their animation.
const REDUCED_MOTION = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/gu;

export function framePresentation(pack, id) {
  const { modes, default: selected } = pack.presentation ?? {};
  if (!Array.isArray(modes) || !modes.every((mode) => typeof mode === 'boolean') || !modes.includes(selected)) {
    throw new Error(`Invalid Frame library presentation: ${id}`);
  }
  return { modes, default: selected };
}

export function prepareFrameLibrary(manifest, files) {
  const prefix = manifest.frameLibrary + '/';
  const read = (file) => {
    const bytes = files.get(prefix + file);
    if (!bytes) throw new Error(`Missing Frame library resource: ${file}`);
    return bytes;
  };
  const pack = JSON.parse(read('pack.json'));
  const { modes } = framePresentation(pack, manifest.id);
  if (!Number.isFinite(pack.seconds) || pack.seconds <= 0) {
    throw new Error(`Invalid Frame library configuration: ${manifest.id}`);
  }
  if (pack.playback !== undefined && pack.playback !== 'real-time') {
    throw new Error(`Invalid Frame library playback: ${manifest.id}`);
  }
  const check = ajv.compile(pack.schema);
  ajv.removeSchema(pack.schema);
  const library = { ...pack, read, has: (file) => files.has(prefix + file), check,
    html: read(pack.entry).toString('utf8') };
  if (pack.character !== undefined) {
    const { profile, rig } = pack.character ?? {};
    const $ = load(library.html);
    if (typeof profile !== 'string' || !profile.trim() || rig !== MOTION_CHIBI_RIG
      || motionChibiParts.some((part) => $(`svg image#skin-${part}`).length !== 1)) {
      throw new Error(`Invalid Frame library Chibi rig slots: ${manifest.id}`);
    }
  }
  // presenterZone: { selector } of the element that holds the presenter, or "none" (the default):
  // Chibi is only drawn on packs that declare a zone.
  const zone = pack.presenterZone ?? 'none';
  if (zone !== 'none' && !(zone && typeof zone === 'object' && typeof zone.selector === 'string' && zone.selector.trim())) {
    throw new Error(`Invalid Frame library presenterZone ("none" or { selector }): ${manifest.id}`);
  }
  if (modes.includes(true) && zone === 'none') throw new Error(`Frame library Chibi needs a presenter zone: ${manifest.id}`);
  if (modes.includes(true)) {
    if (load(library.html)(zone.selector).length !== 1) throw new Error(`Missing presenter zone ${zone.selector}: ${manifest.id}`);
    const poses = {
      compare: ['neutral', 'a', 'b'],
      ads: ['fashion', 'beauty', 'tech'],
    }[pack.presenter];
    const $ = load(library.html);
    if (!poses || $('.presenter-stage').length !== 1) throw new Error(`Missing Chibi layout: ${manifest.id}`);
    for (const pose of poses) {
      const images = $(`.presenter-stage img#presenter-${pose}`);
      const src = images.attr('src');
      if (images.length !== 1 || !src || !['.png', '.webp'].includes(path.extname(src))
          || !resolveAssetFile(library, library.entry, src).bytes.length) {
        throw new Error(`Missing Chibi pose ${pose}: ${manifest.id}`);
      }
    }
  }
  return library;
}

export function validateFrameLibraryPlan(template, plan, location) {
  const { frameLibrary: pack, presentation } = template;
  for (const [i, scene] of plan.scenes.entries()) {
    const field = `${location}/scenes/${i}`;
    if (!pack.check(scene.data)) {
      throw new Error(`${field}/data ${ajv.errorsText(pack.check.errors)}`);
    }
    if (presentation.chibi && pack.presenter === 'compare') {
      const segments = scene.chibi?.segments;
      if (!segments || scene.chibi.pose || scene.chibi.highlight
          || segments.some(({ at, highlight }) => at !== undefined || highlight)
          || segments.map(({ text }) => text.trim()).join(' ').replace(/\s+/g, ' ') !== scene.narration.trim().replace(/\s+/g, ' ')) {
        throw new Error(`${field}/chibi/segments must partition the narration in order and contain only pose and text`);
      }
    } else if (scene.chibi) {
      throw new Error(`${field}/chibi is unavailable in this template presentation`);
    }
  }
}

function scriptJSON(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function scriptText(source) {
  return source.replace(/<\/script/gi, '<\\/script');
}

function resolveAssetFile(pack, owner, value) {
  const local = path.normalize(path.join(path.dirname(owner), value));
  const file = pack.has(local) ? local : value.replace(/^\.\.\//, '');
  const type = types[path.extname(file)];
  if (!type || /^(?:[./]|\w+:)/.test(value) && !value.startsWith('../') && !value.startsWith('./')) {
    throw new Error(`Unsupported Frame library resource: ${value}`);
  }
  return { type, bytes: pack.read(file) };
}

function assetURL(pack, owner, value) {
  if (value.startsWith('#') || value.startsWith('data:')) return value;
  const { type, bytes } = resolveAssetFile(pack, owner, value);
  return `data:${type};base64,${bytes.toString('base64')}`;
}

function cssAssets(pack, owner, css) {
  return css
    .replace(/@import\s+(?:url\([^)]*\)|"[^"]*"|'[^']*')[^;]*;/gi, '')
    .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (_match, _quote, value) => {
      if (value === 'https://www.transparenttextures.com/patterns/natural-paper.png') {
        return 'repeating-linear-gradient(128deg, transparent 0 2px, #7a5e471e 2px 3px)';
      }
      return `url("${assetURL(pack, owner, value)}")`;
    });
}

function setCopy($, selector, value = '') {
  const targets = $(selector);
  targets.each((i, element) => {
    const target = $(element);
    if (Array.isArray(value) && targets.length === 1) {
      target.empty();
      value.forEach((line, index) => {
        if (index) target.append('<br>');
        target.append($('<span>').text(String(line)));
      });
      return;
    }
    const copy = Array.isArray(value) ? value[i] ?? '' : value;
    target.text(String(copy));
    if (target.attr('data-text') !== undefined) target.attr('data-text', String(copy));
  });
}

function bindFields($, pack, owner, data) {
  for (const [selector, key] of Object.entries(pack.bindings[owner] ?? {})) {
    const value = key.split('.').reduce((object, part) => object?.[part], data);
    setCopy($, selector, value);
  }
}

function prepareMarkup($, owner, pack, data, depth = 0) {
  if (depth > 8) throw new Error('Frame library composition nesting exceeds limit');
  bindFields($, pack, owner, data);
  // Sound belongs to the pipeline mixer.
  $('audio, iframe, base, object, embed, [data-composition-src$="/captions.html"]').remove();
  // A-roll: the pack's own <video> stays, with the clip the pack declares (pack.json aRoll.video)
  // or, without one, the pack's poster frame. Remote or placeholder sources are never loaded.
  $('video').each((_, element) => {
    const video = $(element);
    const { poster, video: clip } = pack.aRoll ?? {};
    if (!poster) throw new Error(`Frame library A-roll needs aRoll.poster in pack.json: ${owner}`);
    video.removeAttr('src').removeAttr('autoplay').removeAttr('crossorigin').removeAttr('loop')
      .attr({ muted: '', playsinline: '', preload: 'auto', poster: assetURL(pack, 'pack.json', poster) });
    if (clip) video.attr('src', assetURL(pack, 'pack.json', clip));
  });
  $('link, meta[http-equiv]').remove();
  $('script[src]').each((_, element) => {
    const script = $(element);
    const src = script.attr('src');
    if (!/^https:\/\/(?:cdn\.jsdelivr\.net\/npm\/gsap@3\.14\.2\/dist\/gsap\.min\.js|cdn\.tailwindcss\.com)\/?$/.test(src)) {
      throw new Error(`Unsupported Frame library script: ${src}`);
    }
    script.remove();
  });
  $('script').each((_, element) => {
    const script = $(element);
    if (script.attr('type') && script.attr('type') !== 'text/javascript') return;
    script.html(`(() => {\n${script.html()}\n})();`);
  });
  $('[src]').each((_, element) => {
    const node = $(element);
    node.attr('src', assetURL(pack, owner, node.attr('src')));
  });
  $('svg use[href], svg image[href], svg use[xlink\\:href], svg image[xlink\\:href]').each((_, element) => {
    const node = $(element);
    for (const attribute of ['href', 'xlink:href']) {
      if (node.attr(attribute)) node.attr(attribute, assetURL(pack, owner, node.attr(attribute)));
    }
  });
  $('style').each((_, element) => $(element).html(cssAssets(pack, owner, $(element).html())));
  $('[style]').each((_, element) => $(element).attr('style', cssAssets(pack, owner, $(element).attr('style'))));
  for (const suffix of ['-fonts.css', '-utilities.css']) {
    const css = owner.replace(/\.html$/, suffix);
    if (pack.has(css)) {
      const style = $('<style>').html(cssAssets(pack, owner, pack.read(css).toString('utf8')));
      if ($('head').length) $('head').prepend(style);
      else $.root().prepend(style);
    }
  }
  $('[data-composition-src]').each((_, element) => {
    const node = $(element);
    const file = path.normalize(path.join(path.dirname(owner), node.attr('data-composition-src')));
    const fragment = load(pack.read(file).toString('utf8').replaceAll('__VIDEO_DURATION__', String(pack.seconds)), {}, false);
    const body = load(fragment('template').first().html() ?? fragment.html(), {}, false);
    prepareMarkup(body, file, pack, data, depth + 1);
    node.attr('data-kit-composition', '').removeAttr('data-composition-src').append(body.html());
  });
}

function preparePage(template, window, timing, cues, chibiImages, gallery = false) {
  const { frameLibrary: pack, presentation } = template;
  const segments = pack.presenter === 'compare' && presentation.chibi
    ? resolveChibiSegmentsForWindow(window, cues, timing).map(({ startFrame, pose }) => ({
      at: (startFrame - window.startFrame) / Math.max(1, window.endFrame - window.startFrame - 1),
      state: { neutral: 'neutral', 'point-left': 'a', 'point-right': 'b' }[pose],
    }))
    : [];
  return libraryPage(template, window.data, segments, chibiImages, gallery);
}

/**
 * The pack page filled with the pack's own sample (pack.json `sample`: the
 * upstream copy as data, plus the upstream presenter timeline for compare
 * packs). Golden-frame tests compare it with the legacy pack.
 */
export function frameSamplePage(template, { chibiImages } = {}) {
  const { sample } = template.frameLibrary;
  if (!sample?.data) throw new Error(`Frame library pack has no sample: ${template.manifest.id}`);
  return libraryPage(template, sample.data, template.presentation.chibi ? sample.presenter ?? [] : [], chibiImages);
}

function libraryPage(template, input, segments, chibiImages, gallery = false) {
  const { frameLibrary: pack, presentation } = template;
  const $ = load(pack.html.replaceAll('__VIDEO_DURATION__', String(pack.seconds)).replace(REDUCED_MOTION, '@media not all'));
  if (pack.character) {
    const snapshot = chibiImages?.motion;
    if (snapshot?.rig !== pack.character.rig) throw new Error('Frame library Chibi rig is missing from the run snapshot');
    for (const part of motionChibiParts) {
      const image = snapshot.parts[part];
      $(`#skin-${part}`).attr('href', `data:image/${image.extension};base64,${image.bytes.toString('base64')}`);
    }
  }
  if (pack.presenter && !presentation.chibi) $('.presenter-stage img').removeAttr('src');
  if (pack.presenter && presentation.chibi && chibiImages) {
    // Ads: the profile stands in for the persona the scene selects; the other personas keep their own art.
    const spriteNames = pack.presenter === 'compare'
      ? { neutral: 'neutral', a: 'point-left', b: 'point-right' }
      : { [input.persona]: 'neutral' };
    for (const [sprite, pose] of Object.entries(spriteNames)) {
      const image = chibiImages[pose] ?? chibiImages.neutral;
      $(`#presenter-${sprite}`).attr('src', `data:image/${image.extension};base64,${image.bytes.toString('base64')}`);
    }
  }
  if (pack.presenter === 'compare') {
    setCopy($, '#card-a .tech-mark', [...input.sideA.title][0]);
    setCopy($, '#card-b .tech-mark', [...input.sideB.title][0]);
    $('.comparison-board').attr('aria-label', `${input.sideA.title} và ${input.sideB.title}`);
  }
  const data = pack.presenter === 'ads' && !presentation.chibi
    ? { ...input, presenterPosition: 'center' } : input;
  prepareMarkup($, pack.entry, pack, data);
  const scripts = `window.__kitInput = ${scriptJSON(data)}; window.__kitPresenter = ${scriptJSON(segments)};
    window.__hvPlayed = true; window.__timelines = {};
    window.__kitGallery = ${gallery ? pack.seconds : 'null'};
    window.addEventListener('error', (event) => { window.__kitError = event.message; });`;
  $('head').prepend(
    $('<meta>').attr({
      'http-equiv': 'Content-Security-Policy',
      content: `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:;${pack.aRoll?.video ? ' media-src data:;' : ''} base-uri 'none'; form-action 'none'`,
    }),
    $('<script>').html(scriptText(scripts)),
    $('<script>').html(scriptText(gsap)),
  );
  // The inlined runtime is ~70 kB: declare the charset first, inside the 1024-byte prescan,
  // or Chromium sniffs the page and may read UTF-8 strings in scripts as Latin-1.
  $('meta[charset]').remove();
  $('head').prepend($('<meta>').attr('charset', 'utf-8'));
  $('body').append($('<script>').html(scriptText(clock)));
  if (pack.presenter && !presentation.chibi) {
    const adLayout = pack.presenter === 'ads' ? `
      html[data-position="center"] .product-card { top: 690px; }
      html[data-position="center"] .benefits { grid-template-columns: 1fr; gap: 14px; }
      html[data-position="center"] .benefit { justify-content: flex-start; font-size: 26px; }
    ` : '';
    $('head').append($('<style>').html('.presenter-stage { display: none !important }' + adLayout));
  }
  return $.html();
}

export function renderFrameLibrary(template, scenes, timing, cues, chibiImages) {
  const { seconds, playback, presenter } = template.frameLibrary;
  const files = new Map();
  const windows = frameWindows(scenes, timing);
  for (const window of windows) {
    const duration = (window.endFrame - window.startFrame) / timing.fps;
    if (playback === 'real-time' && duration < seconds) {
      throw new Error(`Frame library scene ${window.id} requires at least ${seconds}s for real-time playback (${duration.toFixed(2)}s available)`);
    }
    files.set(window.id, preparePage(template, window, timing, cues, chibiImages));
  }
  return {
    files,
    library: {
      seconds,
      ...(playback && { playback }),
      ...(template.presentation.chibi && presenter === 'compare' && { captionBottom: 105 }),
      ...(template.presentation.chibi && typeof template.frameLibrary.presenterZone === 'object'
        && { presenterZone: template.frameLibrary.presenterZone }),
    },
  };
}

export function frameGalleryPage(template) {
  const scene = template.examples[0]?.scenes[0];
  if (!scene) throw new Error('Frame preview requires a plan example');
  const fps = 30;
  const sampleRate = 48000;
  const { seconds } = template.frameLibrary;
  const timing = {
    sampleRate, fps, totalFrames: Math.ceil(seconds * fps),
    scenes: [{ startSample: 0, endSample: Math.ceil(seconds * sampleRate) }],
  };
  const [window] = frameWindows([scene], timing);
  return preparePage(template, window, timing, [], undefined, true);
}

export function frameLibrarySound(pack, scenes, timing, audio) {
  if (!pack.soundEffects?.length || audio?.sfx?.cues || audio?.sfx?.enabled === false) return audio;
  // Sound effects follow the pack clock (libraryClock): a cue the scene never reaches is dropped.
  const cues = frameWindows(scenes, timing).flatMap((window) => {
    const sceneMs = window.endMs - window.startMs;
    const { rate } = pack.playback === 'real-time' ? { rate: 1 }
      : libraryClock(Math.max(1, window.endFrame - window.startFrame - 1) / timing.fps, pack.seconds);
    return pack.soundEffects
      .map(({ assetId, at, volume }) => ({ frameId: window.id, assetId, volume, offsetMs: Math.round(at / rate * 1000) }))
      .filter(({ offsetMs }) => offsetMs < sceneMs);
  });
  return { ...audio, sfx: { ...audio?.sfx, cues } };
}
