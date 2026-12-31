// Chromium layout audit of a generated Tour page, run while the page is still
// being generated so the AI can repair it (runtime/layout-audit.mjs does the
// measuring). Every tile is audited in tile coordinates.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { auditPage } from '../../../runtime/layout-audit.mjs';
import { layoutViolationError } from './presenter-zone.mjs';

// Reasons that make a tile unreadable in the video. Hidden or tiny decorations are left alone.
const BLOCKING = new Set(['outside-viewport', 'overlaps-presenter-band']);

/**
 * Tiles the renderer cannot frame. The render viewport is one 1080 px column
 * (tourViewportFor), so a tile beside another one lies outside it even when its
 * own content is fine. auditTourPage in runtime/render.mjs stops on the same boxes.
 */
async function tilesOutsidePage(page, tiles, viewport) {
  const boxes = await page.evaluate((ids) => ids.map((id) => {
    const { x, y, width, height } = document.getElementById(id).getBoundingClientRect();
    return { x: x + window.scrollX, y: y + window.scrollY, width, height };
  }), tiles.map(({ id }) => id));
  return tiles.flatMap(({ id }, index) => {
    const box = boxes[index];
    if (box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width + 0.01 && box.y + box.height <= viewport.height + 0.01) return [];
    return [{
      id, tile: id, reason: 'tile-outside-page', box,
      text: `tile is at x=${Math.round(box.x)}, y=${Math.round(box.y)}, outside the ${viewport.width}x${viewport.height} page; stack every tile in one vertical column with no gaps, no rows and no grids`,
    }];
  });
}

/**
 * Audit every tile of a prepared page: its place on the page, then its content.
 * Resolves with the blocking violations, each tagged with its tile ID.
 */
export async function auditTourTiles(html, tiles, viewport, { browserExecutable, chibi = false }) {
  const { openBrowser } = await import('@remotion/renderer');
  const dir = await mkdtemp(join(tmpdir(), 'contentkit-tour-audit-'));
  const browser = await openBrowser('chrome', { browserExecutable });
  try {
    const file = join(dir, 'page.html');
    await writeFile(file, html);
    const page = await browser.newPage({
      context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {},
    });
    await page.setViewport({ ...viewport, deviceScaleFactor: 1 });
    await page.goto({ url: pathToFileURL(file).href, timeout: 20000 });
    const violations = await tilesOutsidePage(page, tiles, viewport);
    for (const { id } of tiles) {
      const result = await auditPage(page, { chibi, root: `#${id}`, width: 1080, height: 1920 });
      for (const violation of result.violations) {
        if (BLOCKING.has(violation.reason)) violations.push({ ...violation, tile: id });
      }
    }
    return violations;
  } finally {
    await browser.close({ silent: true });
    await rm(dir, { recursive: true, force: true });
  }
}

/** Throw layout_violation when a generated page fails the audit. */
export async function assertTourLayout({ pages, pageViewports, tiles, viewport }, options) {
  for (const [pageId, html] of pages.entries()) {
    const pageTiles = tiles.filter((tile) => (tile.pageId ?? pageId) === pageId);
    const vp = pageViewports?.get(pageId) ?? viewport;
    const violations = await auditTourTiles(html, pageTiles, vp, options);
    if (violations.length) throw layoutViolationError(violations, { page: `generated Tour page (${pageId})` });
  }
}
