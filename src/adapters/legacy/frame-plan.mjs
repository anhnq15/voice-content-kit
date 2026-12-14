import { validateTemplatePlan } from '../../services/template.mjs';

function cleanText(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text || fallback;
}

/**
 * Map a legacy Frame config (`frame.config.json`) to a validated `frame-plan/v1` plan.
 * Keeps `src/adapters/legacy/frame-template.mjs` untouched for existing M4 callers.
 */
export function mapLegacyFramePlan(legacy, template, { pageMap = {} } = {}) {
  if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy) || !Array.isArray(legacy.frames) || !legacy.frames.length) {
    throw new Error('Legacy Frame plan must contain at least one frame in frames[]');
  }
  const title = cleanText(legacy.tiktokMetadata?.title ?? legacy.metadata?.title ?? legacy.title, 'Frame video');
  const description = cleanText(legacy.tiktokMetadata?.description ?? legacy.metadata?.description ?? legacy.description, title);
  const rawTags = legacy.tiktokMetadata?.hashtags ?? legacy.metadata?.hashtags ?? [];
  const hashtags = Array.isArray(rawTags)
    ? [...new Set(rawTags.map((tag) => String(tag).trim()).filter(Boolean).map((tag) => (tag.startsWith('#') ? tag : `#${tag}`)))]
    : [];

  const scenes = legacy.frames.map((frame, index) => {
    const id = cleanText(frame?.id, `frame-${index + 1}`);
    const mappedPage = Object.hasOwn(pageMap, id) ? pageMap[id] : (frame?.page ?? id);
    const narration = cleanText(frame?.narration ?? frame?.text ?? frame?.caption, title);
    const transition = typeof frame?.transition === 'string'
      ? { kind: frame.transition }
      : frame?.transition;
    const captions = frame?.captionStyle || frame?.safeZoneProfile
      ? {
        ...(frame.captionStyle ? { style: frame.captionStyle } : {}),
        ...(frame.safeZoneProfile ? { safeZoneProfile: frame.safeZoneProfile } : {}),
      }
      : undefined;
    return {
      id,
      narration,
      page: mappedPage,
      ...(frame?.caption ? { caption: frame.caption } : {}),
      ...(captions ? { captions } : {}),
      ...(transition ? { transition } : {}),
    };
  });

  const plan = {
    schemaVersion: 1,
    language: 'vi',
    narration: { language: 'vi' },
    metadata: { title, description, hashtags },
    ...(legacy.captions?.enabled === false ? { captions: false } : {}),
    ...(legacy.branding?.endVideo === false ? { outro: { enabled: false } } : {}),
    scenes,
  };

  return validateTemplatePlan(template, plan, 'legacy frame plan');
}
