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
