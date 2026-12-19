// Chromium layout audit shared by Tour and Frame pages.
//
// auditPage(page, { chibi }) measures, after web fonts are ready, every element
// with an `id` and every element that holds text inside the tile under audit,
// and reports what a viewer would not see or what the presenter would cover:
//   hidden                   display:none, visibility:hidden, opacity 0 or zero size
//   outside-viewport         reaches past the tile edges
//   too-small                rendered smaller than MIN_SIZE px on either side
//   overlaps-presenter-band  reaches into y >= 1536 while Chibi is on
// `page` is any Puppeteer/Playwright-style page with `evaluate(fn, arg)`.
import { PRESENTER_ZONE } from '../src/services/media/presenter-zone.mjs';

export const MIN_SIZE = 12;

/**
 * Runs inside the page. Kept self-contained: it is serialised by evaluate().
 * Coordinates are relative to the audited tile, which is `root` (a selector)
 * or the whole document.
 */
async function auditInPage({ root: rootSelector, width: viewWidth, height: viewHeight, chibi, bandY, bandHeight, minSize }) {
  if (document.fonts?.ready) await document.fonts.ready;
  const root = rootSelector ? document.querySelector(rootSelector) : document.documentElement;
  if (!root) throw new Error(`layout audit root not found: ${rootSelector}`);
  const origin = rootSelector ? root.getBoundingClientRect() : { x: -window.scrollX, y: -window.scrollY };
  const width = viewWidth ?? (rootSelector ? origin.width : window.innerWidth);
  const height = viewHeight ?? (rootSelector ? origin.height : window.innerHeight);
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'TITLE']);
  const hasText = (element) => Array.from(element.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
  const isHidden = (element) => {
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0) return true;
    if (typeof element.checkVisibility === 'function') return !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    return false;
  };
  const measured = [];
  let textIndex = 0;
  const walk = (element, hiddenAncestor) => {
    if (skip.has(element.tagName)) return;
    const own = element !== root && (element.id || hasText(element));
    const hidden = hiddenAncestor || isHidden(element);
    if (own) {
      const id = element.id || `text-${++textIndex}`;
      const rect = element.getBoundingClientRect();
      const box = { x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width, height: rect.height };
      const text = hasText(element) ? element.textContent.replace(/\s+/g, ' ').trim().slice(0, 80) : undefined;
      measured.push({ element, id, box, text, hidden, topHidden: hidden && !hiddenAncestor });
    }
    for (const child of element.children) walk(child, hidden);
  };
  walk(root, false);
  const boxes = {};
  const violations = [];
  const report = (entry, reason) => violations.push({ id: entry.id, reason, box: entry.box, ...(entry.text && { text: entry.text }) });
  for (const entry of measured) {
    if (entry.element.id) boxes[entry.id] = entry.box;
    if (entry.hidden) {
      // Every hidden element with an id is reported, so a pointer target is never silently gone.
      if (entry.topHidden || entry.element.id) report(entry, 'hidden');
      continue;
    }
    const { x, y, width: w, height: h } = entry.box;
    if (w === 0 || h === 0) {
      report(entry, 'hidden');
      continue;
    }
    // Containers are judged through the elements they hold.
    const leaf = !measured.some((other) => other !== entry && !other.hidden && entry.element.contains(other.element));
    if (!leaf) continue;
    if (x < -0.5 || y < -0.5 || x + w > width + 0.5 || y + h > height + 0.5) report(entry, 'outside-viewport');
    else if (chibi && y + h > bandY + 0.5 && y < bandY + bandHeight) report(entry, 'overlaps-presenter-band');
    if (w < minSize || h < minSize) report(entry, 'too-small');
  }
  return { boxes, violations };
}

/**
 * Audit one page (or one tile of it). Options:
 *   chibi   boolean  the presenter band must stay clear (default false)
 *   root    string   selector of the tile to audit; coordinates become tile-relative
 *   width / height   tile size; defaults to the root box, or the viewport for the document
 * Resolves with { boxes: Record<id, Box>, violations: { id, reason, box, text? }[] }.
 */
export async function auditPage(page, { chibi = false, root, width, height, zone = PRESENTER_ZONE, minSize = MIN_SIZE } = {}) {
  return page.evaluate(auditInPage, {
    root: root ?? null, width: width ?? null, height: height ?? null, chibi: Boolean(chibi),
    bandY: zone.band.y, bandHeight: zone.band.height, minSize,
  });
}

/**
 * Runs inside a Frame library page. The presenter zone is the part of the
 * frame the visible presenter art covers: the opaque pixels of each visible
 * <img> in the stage, mapped through object-fit: contain and object-position.
 * Text outside the stage must stay clear of it, and it must stay in frame.
 */
async function presenterAuditInPage({ selector, width, height }) {
  if (document.fonts?.ready) await document.fonts.ready;
  const stage = document.querySelector(selector);
  if (!stage) return { zone: null, violations: [{ id: selector, reason: 'hidden' }] };
  const visible = (element) => {
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    return typeof element.checkVisibility === 'function'
      ? element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true;
  };
  const opaqueBox = (image) => {
    const box = image.getBoundingClientRect();
    const { naturalWidth: nw, naturalHeight: nh } = image;
    if (!nw || !nh) return null;
    const canvas = document.createElement('canvas');
    canvas.width = nw;
    canvas.height = nh;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, nw, nh);
    let left = nw;
    let top = nh;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < nh; y += 1) {
      for (let x = 0; x < nw; x += 1) {
        if (data[(y * nw + x) * 4 + 3] > 16) {
          if (x < left) left = x;
          if (x > right) right = x;
          if (y < top) top = y;
          if (y > bottom) bottom = y;
        }
      }
    }
    if (right < 0) return null;
    const style = getComputedStyle(image);
    const scale = style.objectFit === 'contain' ? Math.min(box.width / nw, box.height / nh) : 1;
    const sx = style.objectFit === 'contain' ? scale : box.width / nw;
    const sy = style.objectFit === 'contain' ? scale : box.height / nh;
    const [px, py] = style.objectPosition.split(' ').map((value) => (value.endsWith('%') ? Number.parseFloat(value) / 100 : 0.5));
    const offsetX = box.x + (box.width - nw * sx) * px;
    const offsetY = box.y + (box.height - nh * sy) * py;
    return { x: offsetX + left * sx, y: offsetY + top * sy, width: (right - left + 1) * sx, height: (bottom - top + 1) * sy };
  };
  const boxes = [...stage.querySelectorAll('img')].filter(visible).map(opaqueBox).filter(Boolean);
  if (!boxes.length) return { zone: null, violations: [] };
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  const zone = { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
  const violations = [];
  if (zone.x < -0.5 || zone.y < -0.5 || zone.x + zone.width > width + 0.5 || zone.y + zone.height > height + 0.5) {
    violations.push({ id: selector, reason: 'outside-viewport', box: zone });
  }
  const hasText = (element) => Array.from(element.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
  let index = 0;
  for (const element of document.body.querySelectorAll('*')) {
    if (stage.contains(element) || ['SCRIPT', 'STYLE'].includes(element.tagName) || !hasText(element) || !visible(element)) continue;
    index += 1;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    if (rect.x < zone.x + zone.width && rect.x + rect.width > zone.x && rect.y < zone.y + zone.height && rect.y + rect.height > zone.y) {
      violations.push({
        id: element.id || `text-${index}`, reason: 'overlaps-presenter-zone',
        box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        text: element.textContent.replace(/\s+/g, ' ').trim().slice(0, 80),
      });
    }
  }
  return { zone, violations };
}

/**
 * Presenter audit of a Frame library page with Chibi (pack.json presenterZone,
 * e.g. { selector: '.presenter-stage' }). Resolves with
 * { zone: Box | null, violations: { id, reason, box, text? }[] } where reason is
 * overlaps-presenter-zone (text outside the stage under the presenter art),
 * outside-viewport (the art leaves the frame) or hidden (no stage).
 */
export async function auditLibraryPresenter(page, presenterZone, { width = 1080, height = 1920 } = {}) {
  if (!presenterZone || typeof presenterZone !== 'object') throw new Error('auditLibraryPresenter needs a pack presenter zone');
  return page.evaluate(presenterAuditInPage, { selector: presenterZone.selector, width, height });
}
