import { load } from 'cheerio';
import { prepareTourPack } from './tour-pack.mjs';
import { injectTourDesign } from './tour-design.mjs';

export const tourPageId = 'generated-page';
/** One 9:16 tile of a generated page. The page stacks its tiles vertically. */
export const TOUR_TILE = Object.freeze({ width: 1080, height: 1920 });
export const tourViewport = TOUR_TILE;
const maxPageBytes = 100_000;
const maxTiles = 14;
const elementId = /^[a-z][a-z0-9-]{0,63}$/u;
const legacyTileId = /^tile-\d+$/u;

/** Viewport of a page with `tileCount` stacked 1080x1920 tiles. */
export function tourViewportFor(tileCount) {
  return { width: TOUR_TILE.width, height: TOUR_TILE.height * tileCount };
}

/**
 * Validate an AI-written Tour page and prepare its offline snapshot. The
 * design layer (ds.css, Be Vietnam Pro, compiled Tailwind) joins the page
 * before the sanitizer runs, so compiled utilities obey the same URL rules.
 *
 * A page is a column of 9:16 tiles, each a `section[data-tour-tile]` with a
 * unique lowercase ID. Pages written with the legacy prompt mark tiles as
 * `section#tile-N`; those are stamped with data-tour-tile here.
 */
export async function generatedTourPage(html, { theme }) {
  if (typeof html !== 'string' || Buffer.byteLength(html) > maxPageBytes
      || !/^\s*(?:<!doctype html>\s*)?<html[\s>]/iu.test(html) || !/<\/html>\s*$/iu.test(html)) {
    throw new Error('Tour page must be a complete HTML document under 100 KB');
  }
  const source = load(html);
  if (!source('section[data-tour-tile]').length) {
    source('section[id]').filter((_, element) => legacyTileId.test(element.attribs.id)).attr('data-tour-tile', '');
  }
  const designed = await injectTourDesign(source.html(), theme);
  const pages = prepareTourPack({ [tourPageId]: 'generated.html' }, new Map([['generated.html', Buffer.from(designed)]]));
  const $ = load(pages.get(tourPageId));
  const targets = new Map();
  const tiles = [];
  $('[data-tour-tile]').each((_, element) => {
    const node = $(element);
    const id = node.attr('id');
    if (element.name !== 'section' || !id || !elementId.test(id) || $(`[id="${id}"]`).length !== 1 || !node.closest('body').length
      || node.parents('[data-tour-tile]').length || !node.text().trim()) {
      throw new Error('Each Tour tile must be a separate, nonempty section with a unique lowercase ID');
    }
    // IDs inside a tile are the elements a presenter can point at.
    const children = node.find('[id]').map((__, child) => $(child).attr('id')).get().filter((child) => elementId.test(child));
    tiles.push({ id, children });
    targets.set(`#${id}`, node.text().trim().replace(/\s+/gu, ' ').slice(0, 360));
  });
  if (tiles.length < 2 || tiles.length > maxTiles) throw new Error(`Tour page requires 2 to ${maxTiles} tiles`);
  return { pages, targets, tiles, viewport: tourViewportFor(tiles.length) };
}

export async function attachGeneratedTour(template, html) {
  const { pages, targets, tiles, viewport } = await generatedTourPage(html, { theme: template.manifest.tourTheme });
  return {
    ...template,
    assetIds: new Set([tourPageId]),
    tourPages: pages,
    tourTargets: targets,
    tourTiles: tiles,
    tourViewport: viewport,
  };
}

export function mapGeneratedTourPlan(plan, template) {
  if (!Array.isArray(plan?.scenes) || !plan.camera || typeof plan.camera !== 'object') return plan;
  const selectors = new Set(plan.scenes.map((scene) => scene?.focus?.selector));
  if (selectors.size < 2) throw new Error('Generated Tour camera needs at least two tiles');
  const viewport = template.tourViewport ?? tourViewportFor(template.tourTiles?.length ?? 1);
  const order = (template.tourTiles ?? []).map(({ id }) => id);
  return {
    ...plan,
    // Each scene shows one whole tile: no padding, hard cuts between tiles.
    camera: { ...plan.camera, padding: 0, theme: template.manifest.tourTheme },
    scenes: plan.scenes.map((scene) => {
      const selector = scene?.focus?.selector;
      if (!template.tourTargets.has(selector)) throw new Error('Camera selector must name a generated Tour tile');
      if (Object.keys(scene.focus).length !== 1 || 'page' in scene || 'viewport' in scene || 'tileId' in scene) {
        throw new Error('Generated Tour camera must select a tile ID. Page geometry is measured during render.');
      }
      const tileId = selector.slice(1);
      const index = Math.max(0, order.indexOf(tileId));
      return {
        ...scene,
        page: tourPageId,
        viewport,
        tileId,
        focus: { selector, x: 0, y: index * TOUR_TILE.height, ...TOUR_TILE },
      };
    }),
  };
}
