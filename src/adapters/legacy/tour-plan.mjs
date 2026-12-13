import { posix } from 'node:path';
import { validateTemplatePlan } from '../../services/template.mjs';

function mapFocus(focus, id) {
  const { bbox, selector, fallbackSelector, zoom = 'fit', anchor = 'center' } = focus ?? {};
  if (!bbox || zoom !== 'fit' || anchor !== 'center') {
    throw new Error(`Legacy Tour segment ${id} requires a centered fit bounding box`);
  }
  if (selector !== undefined && typeof selector !== 'string' ||
      fallbackSelector !== undefined && typeof fallbackSelector !== 'string') {
    throw new Error(`Legacy Tour segment ${id} has an invalid focus selector`);
  }
  return {
    ...((selector || fallbackSelector) && { selector: selector || fallbackSelector }),
    x: bbox.x, y: bbox.y, width: bbox.w, height: bbox.h,
  };
}

/**
 * Map a legacy Tour config or a readLegacyContent result to the validated
 * static Tour subset. Legacy paths identify assets already approved by
 * the template. The adapter does not read them from the legacy checkout.
 */
export function mapLegacyTourPlan(input, template, { pageMap = {} } = {}) {
  const legacy = input?.mode === 'tour' ? input.plan : input;
  if (!legacy || !Array.isArray(legacy.segments) || !template.tourPages) {
    throw new Error('A legacy Tour config and a resolved HTML Tour template are required');
  }
  if ((legacy.lang ?? input.language ?? 'vi') !== 'vi') throw new Error('Legacy Tour narration must be Vietnamese');
  if (legacy.fps !== undefined && legacy.fps !== template.manifest.renderer.fps) {
    throw new Error('Legacy Tour frame rate does not match the selected template');
  }
  if (legacy.browserIntro || legacy.branding?.avatar || legacy.branding?.endVideo || Object.keys(legacy.repoLabels ?? {}).length) {
    throw new Error('Legacy Tour intro, branding and repository overlays are unavailable in the static renderer');
  }
  const seenPages = new Map();
  function pageId(path) {
    if (typeof path !== 'string' || !/^[A-Za-z0-9._ /-]+\.html$/.test(path) ||
        path.startsWith('/') || path.split('/').includes('..')) throw new Error('Legacy Tour requires a local HTML page name');
    const id = Object.hasOwn(pageMap, path) ? pageMap[path] : posix.basename(path, '.html');
    if (!template.tourPages.has(id)) throw new Error(`Legacy Tour page is absent from the template: ${path}`);
    if (seenPages.has(id) && seenPages.get(id) !== path) throw new Error(`Multiple legacy Tour pages map to the same asset: ${id}`);
    seenPages.set(id, path);
    return id;
  }
  const meta = { ...(input.mode === 'tour' && input.metadata), ...legacy.tiktokMetadata };
  const title = meta.title || legacy.title;
  const plan = {
    schemaVersion: 1,
    language: 'vi',
    narration: { language: 'vi' },
    metadata: { title, description: meta.description || title, hashtags: meta.hashtags ?? [] },
    camera: {
      padding: legacy.fitPadding ?? 48,
      transitionMs: legacy.transitionMs ?? 800,
      kenBurns: legacy.kenBurns ?? true,
      ...(legacy.theme !== undefined && { theme: legacy.theme }),
    },
    ...(legacy.captions?.enabled !== undefined && { captions: legacy.captions.enabled }),
    scenes: legacy.segments.map((segment) => {
      const { id } = segment;
      if (segment.emphasis || segment.cursor || segment.annotation || segment.lineFocus?.length) {
        throw new Error(`Legacy Tour segment ${id} uses an unsupported annotation or overlay`);
      }
      // The legacy caption field is a tile label. Its subtitle uses the narration.
      return {
        id, narration: segment.narration,
        ...(segment.scene !== undefined && { group: segment.scene }),
        ...(segment.motion !== undefined && { motion: segment.motion }),
        page: pageId(segment.htmlPage ?? legacy.htmlPage),
        viewport: segment.viewport ?? legacy.viewport,
        focus: mapFocus(segment.focus, id),
      };
    }),
  };
  // Use an explicitly declared fallback only if the primary cannot be mapped.
  for (const [index, segment] of legacy.segments.entries()) {
    const fallback = segment.focus?.fallbackSelector;
    if (fallback) {
      const scene = plan.scenes[index];
      try {
        validateTemplatePlan(template, { ...plan, scenes: [scene] }, 'legacy tour');
      } catch (error) {
        if (!error.message.includes('/focus/selector')) throw error;
        scene.focus.selector = fallback;
      }
    }
  }
  return validateTemplatePlan(template, plan, 'legacy tour');
}
