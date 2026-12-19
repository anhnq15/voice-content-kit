import { load } from 'cheerio';
import { prepareTourPack } from './tour-pack.mjs';
import { injectTourDesign } from './tour-design.mjs';

export const tourPageId = 'generated-page';
export const tourViewport = { width: 1080, height: 1920 };
const maxPageBytes = 100_000;
const focusId = /^[a-z][a-z0-9-]{0,63}$/u;

/**
 * Validate an AI-written Tour page and prepare its offline snapshot. The
 * design layer (ds.css, Be Vietnam Pro, compiled Tailwind) joins the page
 * before the sanitizer runs, so compiled utilities obey the same URL rules.
 */
export async function generatedTourPage(html, { theme }) {
  if (typeof html !== 'string' || Buffer.byteLength(html) > maxPageBytes
      || !/^\s*(?:<!doctype html>\s*)?<html[\s>]/iu.test(html) || !/<\/html>\s*$/iu.test(html)) {
    throw new Error('Tour page must be a complete HTML document under 100 KB');
  }
  const designed = await injectTourDesign(html, theme);
  const pages = prepareTourPack({ [tourPageId]: 'generated.html' }, new Map([['generated.html', Buffer.from(designed)]]));
  const $ = load(pages.get(tourPageId));
  const targets = new Map();
  $('[data-tour-focus]').each((_, element) => {
    const node = $(element);
    const id = node.attr('id');
    if (!id || !focusId.test(id) || $(`[id="${id}"]`).length !== 1 || !node.closest('body').length
      || node.parents('[data-tour-focus]').length || !node.text().trim()) {
      throw new Error('Each Tour focus must be a separate, nonempty body element with a unique lowercase ID');
    }
    targets.set(`#${id}`, node.text().trim().replace(/\s+/gu, ' ').slice(0, 360));
  });
  if (targets.size < 2 || targets.size > 14) throw new Error('Tour page requires 2 to 14 focus regions');
  return { pages, targets };
}

export async function attachGeneratedTour(template, html) {
  const { pages, targets } = await generatedTourPage(html, { theme: template.manifest.tourTheme });
  return {
    ...template,
    assetIds: new Set([tourPageId]),
    tourPages: pages,
    tourTargets: targets,
  };
}

export function mapGeneratedTourPlan(plan, template) {
  if (!Array.isArray(plan?.scenes) || !plan.camera || typeof plan.camera !== 'object') return plan;
  const selectors = new Set(plan.scenes.map((scene) => scene?.focus?.selector));
  if (selectors.size < 2) throw new Error('Generated Tour camera needs at least two focus regions');
  return {
    ...plan,
    camera: { ...plan.camera, theme: template.manifest.tourTheme },
    scenes: plan.scenes.map((scene) => {
      const selector = scene?.focus?.selector;
      if (!template.tourTargets.has(selector)) throw new Error('Camera selector must name a generated Tour focus region');
      if (Object.keys(scene.focus).length !== 1 || 'page' in scene || 'viewport' in scene) {
        throw new Error('Generated Tour camera must select an ID. Page geometry is measured during render.');
      }
      return {
        ...scene,
        page: tourPageId,
        viewport: tourViewport,
        focus: { selector, x: 0, y: 0, width: tourViewport.width, height: tourViewport.height },
      };
    }),
  };
}
