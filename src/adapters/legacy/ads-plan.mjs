import { posix } from 'node:path';
import { CliError } from '../../services/cli-v1.mjs';
import { validateTemplatePlan } from '../../services/template.mjs';

const LOCAL_IMAGE_PATH = /^[A-Za-z0-9._ /-]+\.(?:png|jpe?g|webp)$/i;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const CSS_COLOR_CLEAN = /^(?:#[0-9a-fA-F]{6}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/;

function failLegacyAds(code, reason, message, extra = {}) {
  throw new CliError(code, message, {
    exitCode: 2,
    retryable: false,
    details: { stage: 'preflight', reason, ...extra },
  });
}

export function isLegacyAdsConfig(input) {
  return Boolean(
    input
    && typeof input === 'object'
    && !Array.isArray(input)
    && !('schemaVersion' in input)
    && (input.mode === 'ads' || ('product' in input && Array.isArray(input.scenes))),
  );
}

function normalizeHashtags(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const tag of raw) {
    if (typeof tag !== 'string') continue;
    const trimmed = tag.trim();
    if (!trimmed) continue;
    const normalized = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
    if (!/^#[^#\s]+$/.test(normalized) || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function mapTheme(rawTheme) {
  if (!rawTheme || typeof rawTheme !== 'object') return undefined;
  const theme = {};
  for (const key of ['background', 'titleColor', 'bodyColor', 'accentColor']) {
    if (rawTheme[key] !== undefined) {
      if (typeof rawTheme[key] !== 'string' || !HEX_COLOR.test(rawTheme[key])) {
        failLegacyAds('invalid_plan', 'invalid_theme_color', `Legacy Ads theme.${key} must be a 6-digit hex color`);
      }
      theme[key] = rawTheme[key];
    }
  }
  if (rawTheme.panelColor !== undefined) {
    if (typeof rawTheme.panelColor !== 'string' || !CSS_COLOR_CLEAN.test(rawTheme.panelColor)) {
      failLegacyAds('invalid_plan', 'invalid_theme_color', 'Legacy Ads theme.panelColor must be a hex or rgb(a) color');
    }
    theme.panelColor = rawTheme.panelColor;
  }
  return Object.keys(theme).length ? theme : undefined;
}

/**
 * Map a legacy Ads config (my-ai-news-video ads.config.json) or a
 * readLegacyContent(..., { mode: 'ads' }) result into a validated
 * ads-plan/v1 object. Legacy image filenames must map to approved image
 * assets inside the resolved template snapshot; external URLs and
 * out-of-snapshot paths fail before voice/render.
 */
export function mapLegacyAdsPlan(input, template, { assetMap = {} } = {}) {
  const legacy = input?.mode === 'ads' ? input.plan : input;
  if (!legacy || !Array.isArray(legacy.scenes) || !legacy.product || !template?.adsPack) {
    failLegacyAds('invalid_plan', 'invalid_legacy_ads', 'A legacy Ads config and a resolved Ads template are required');
  }
  if ((legacy.lang ?? input.language ?? 'vi') !== 'vi') {
    failLegacyAds('invalid_plan', 'unsupported_language', 'Legacy Ads narration must be Vietnamese');
  }
  if (legacy.fps !== undefined && legacy.fps !== template.manifest.renderer.fps) {
    failLegacyAds('invalid_plan', 'fps_mismatch', 'Legacy Ads frame rate does not match the selected template');
  }

  const seenAssets = new Map();
  function mapAssetId(path, field) {
    if (typeof path !== 'string' || !LOCAL_IMAGE_PATH.test(path)
      || path.startsWith('/') || path.split('/').includes('..') || path.includes('\\')) {
      failLegacyAds(
        'invalid_asset',
        'asset_outside_snapshot',
        `Legacy Ads ${field} requires a local snapshot image filename: ${path}`,
        { field, path },
      );
    }
    const ext = posix.extname(path);
    const id = Object.hasOwn(assetMap, path) ? assetMap[path] : posix.basename(path, ext);
    if (!template.adsPack.imageAssetIds.has(id)) {
      failLegacyAds(
        'invalid_asset',
        'asset_outside_snapshot',
        `Legacy Ads asset is absent from the template snapshot: ${path}`,
        { field, path, assetId: id },
      );
    }
    if (seenAssets.has(id) && seenAssets.get(id) !== path) {
      failLegacyAds(
        'invalid_asset',
        'asset_collision',
        `Multiple legacy Ads paths map to the same snapshot asset: ${id}`,
        { field, assetId: id },
      );
    }
    seenAssets.set(id, path);
    return id;
  }

  const meta = { ...(input.mode === 'ads' && input.metadata), ...legacy.tiktokMetadata };
  const title = (meta.title || legacy.title || legacy.product?.name || '').trim();
  const description = (meta.description || legacy.product?.tagline || title).trim();
  const hashtags = normalizeHashtags(meta.hashtags);
  const theme = mapTheme(legacy.theme);

  const product = {
    name: legacy.product.name,
    ...(legacy.product.tagline !== undefined && { tagline: legacy.product.tagline }),
    ...(legacy.product.price !== undefined && { price: legacy.product.price }),
    ...(legacy.product.originalPrice !== undefined && { originalPrice: legacy.product.originalPrice }),
    ...(legacy.product.discount !== undefined && { discount: legacy.product.discount }),
    ...(legacy.product.shopName !== undefined && { shopName: legacy.product.shopName }),
    ...(legacy.product.ctaText !== undefined && { ctaText: legacy.product.ctaText }),
  };

  const scenes = legacy.scenes.map((scene, index) => {
    const base = {
      id: scene?.id,
      type: scene?.type,
      narration: scene?.narration,
    };
    const data = scene?.data ?? {};
    const prefix = `scenes/${index}/data`;
    switch (scene?.type) {
      case 'hook':
        return {
          ...base,
          data: {
            hook: data.hook,
            ...(data.image !== undefined && { imageAssetId: mapAssetId(data.image, `${prefix}/image`) }),
          },
        };
      case 'problem':
        return {
          ...base,
          data: {
            heading: data.heading,
            pains: data.pains,
            ...(data.image !== undefined && { imageAssetId: mapAssetId(data.image, `${prefix}/image`) }),
          },
        };
      case 'product':
        return {
          ...base,
          data: {
            heading: data.heading,
            ...(data.tagline !== undefined && { tagline: data.tagline }),
            imageAssetId: mapAssetId(data.image, `${prefix}/image`),
          },
        };
      case 'benefits':
        return {
          ...base,
          data: {
            heading: data.heading,
            items: Array.isArray(data.items)
              ? data.items.map((item) => ({
                text: item?.text,
                ...(item?.emoji ? { badge: item.emoji } : {}),
              }))
              : data.items,
            ...(Array.isArray(data.images) && data.images.length > 0 && {
              imageAssetIds: data.images.map((img, i) => mapAssetId(img, `${prefix}/images/${i}`)),
            }),
          },
        };
      case 'social-proof':
        return {
          ...base,
          data: {
            heading: data.heading,
            quotes: data.quotes,
            ...(data.image !== undefined && { imageAssetId: mapAssetId(data.image, `${prefix}/image`) }),
          },
        };
      case 'cta':
        return {
          ...base,
          data: {
            heading: data.heading,
            ...(data.urgency !== undefined && { urgency: data.urgency }),
            ...(data.ctaText !== undefined && { ctaText: data.ctaText }),
            ...(data.image !== undefined && { imageAssetId: mapAssetId(data.image, `${prefix}/image`) }),
          },
        };
      default:
        failLegacyAds('invalid_plan', 'unsupported_scene_type', `Legacy Ads scene ${scene?.id ?? index} has unsupported type: ${scene?.type}`);
    }
  });

  const plan = {
    schemaVersion: 1,
    language: 'vi',
    narration: { language: 'vi' },
    metadata: { title, description, hashtags },
    template: legacy.template ?? template.adsPack.defaultVisualTemplate,
    ...(legacy.captions?.enabled !== undefined && { captions: Boolean(legacy.captions.enabled) }),
    ...(theme && { theme }),
    product,
    scenes,
  };

  return validateTemplatePlan(template, plan, 'legacy ads');
}
