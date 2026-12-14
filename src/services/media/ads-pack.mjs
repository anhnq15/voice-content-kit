import { extname } from 'node:path';
import { CliError } from '../cli-v1.mjs';

export const ADS_VISUAL_TEMPLATES = Object.freeze(['glass', 'poster', 'minimal', 'pop', 'neon']);
export const ADS_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export const ADS_FONT_FORMATS = Object.freeze({
  '.woff2': 'woff2',
  '.woff': 'woff',
  '.ttf': 'truetype',
  '.otf': 'opentype',
});

/**
 * Pure workflow-level round-robin visual template selector (separated from
 * single-run rendering). Invalid cursors are normalized to 0.
 */
export function selectAdsVisualTemplate(cursor = 0, allowed = ADS_VISUAL_TEMPLATES) {
  const list = Array.isArray(allowed) && allowed.length > 0 ? allowed : ADS_VISUAL_TEMPLATES;
  for (const name of list) {
    if (!ADS_VISUAL_TEMPLATES.includes(name)) {
      throw new CliError('invalid_arguments', `Unsupported Ads visual template: ${name}`, {
        exitCode: 2,
        retryable: false,
        details: { stage: 'preflight', reason: 'unsupported_visual_template', visualTemplate: name },
      });
    }
  }
  const normalized = Number.isFinite(cursor) && cursor >= 0 ? Math.floor(cursor) : 0;
  return {
    template: list[normalized % list.length],
    next: normalized + 1,
  };
}

function failAdsPack(reason, message, extra = {}) {
  throw new CliError('invalid_asset', message, {
    exitCode: 2,
    retryable: false,
    details: { stage: 'preflight', reason, ...extra },
  });
}

export function prepareAdsPack(manifest, assets, files) {
  const adsConfig = manifest.renderer?.ads ?? {};
  const visualTemplates = adsConfig.visualTemplates?.length
    ? [...adsConfig.visualTemplates]
    : [...ADS_VISUAL_TEMPLATES];
  const defaultVisualTemplate = adsConfig.defaultVisualTemplate ?? visualTemplates[0];
  if (!visualTemplates.includes(defaultVisualTemplate)) {
    failAdsPack(
      'invalid_template_config',
      `Ads pack defaultVisualTemplate ${defaultVisualTemplate} is not listed in renderer.ads.visualTemplates`,
      { visualTemplate: defaultVisualTemplate },
    );
  }

  const imageAssetIds = new Set();
  const fontAssetIds = new Set();
  for (const [id, relPath] of Object.entries(assets)) {
    const ext = extname(relPath).toLowerCase();
    const data = files.get(relPath);
    if (!data?.length) continue;
    if (ADS_IMAGE_EXTENSIONS.has(ext)) imageAssetIds.add(id);
    if (Object.hasOwn(ADS_FONT_FORMATS, ext)) fontAssetIds.add(id);
  }

  let font = null;
  if (adsConfig.fontAssetId) {
    const relPath = assets[adsConfig.fontAssetId];
    const ext = relPath ? extname(relPath).toLowerCase() : '';
    if (!relPath || !fontAssetIds.has(adsConfig.fontAssetId) || !Object.hasOwn(ADS_FONT_FORMATS, ext)) {
      failAdsPack(
        'invalid_font_asset',
        `Ads pack fontAssetId ${adsConfig.fontAssetId} requires a bundled font asset (.woff2, .woff, .ttf, .otf)`,
        { assetId: adsConfig.fontAssetId },
      );
    }
    font = {
      assetId: adsConfig.fontAssetId,
      ext,
      format: ADS_FONT_FORMATS[ext],
      family: adsConfig.fontFamily ?? 'AdsPackFont',
    };
  }

  if (imageAssetIds.size === 0) {
    failAdsPack('missing_image_assets', 'Ads pack requires at least one bundled image asset (.png, .jpg, .jpeg, .webp)');
  }

  return {
    visualTemplates,
    defaultVisualTemplate,
    font,
    palette: adsConfig.palette ? { ...adsConfig.palette } : {},
    watermark: adsConfig.watermark ?? null,
    imageAssetIds,
    fontAssetIds,
  };
}

export function collectAdsImageAssetIds(plan) {
  const refs = [];
  for (const [index, scene] of (plan?.scenes ?? []).entries()) {
    if (scene?.data?.imageAssetId !== undefined) {
      refs.push({ assetId: scene.data.imageAssetId, field: `scenes/${index}/data/imageAssetId` });
    }
    if (Array.isArray(scene?.data?.imageAssetIds)) {
      for (const [assetIndex, assetId] of scene.data.imageAssetIds.entries()) {
        refs.push({ assetId, field: `scenes/${index}/data/imageAssetIds/${assetIndex}` });
      }
    }
  }
  return refs;
}

export function resolveAdsPlan(plan, template, location = 'plan') {
  const pack = template.adsPack;
  if (!pack) {
    failAdsPack('invalid_template_config', `${location}: template is not an Ads pack`);
  }
  if (!pack.visualTemplates.includes(plan.template)) {
    throw new CliError(
      'invalid_plan',
      `${location}/template (${plan.template}) is not allowed by template pack (${pack.visualTemplates.join(', ')})`,
      {
        exitCode: 2,
        retryable: false,
        details: { stage: 'preflight', reason: 'disallowed_visual_template', visualTemplate: plan.template },
      },
    );
  }

  const assets = {};
  const imageRefs = collectAdsImageAssetIds(plan);
  for (const { assetId, field } of imageRefs) {
    const file = template.assets[assetId];
    const ext = file ? extname(file).toLowerCase() : '';
    if (!file || !template.files.get(file)?.length) {
      failAdsPack(
        'asset_outside_snapshot',
        `${location}/${field} references asset outside template snapshot: ${assetId}`,
        { assetId, field },
      );
    }
    if (!ADS_IMAGE_EXTENSIONS.has(ext) || !pack.imageAssetIds.has(assetId)) {
      failAdsPack(
        'unsupported_asset_type',
        `${location}/${field} must reference an image asset (.png, .jpg, .jpeg, .webp): ${assetId}`,
        { assetId, field },
      );
    }
    assets[assetId] = `kit-assets/${assetId}${ext}`;
  }

  let font = null;
  if (pack.font) {
    const { assetId, ext, format, family } = pack.font;
    const file = template.assets[assetId];
    if (!file || !template.files.get(file)?.length) {
      failAdsPack(
        'asset_outside_snapshot',
        `${location}: configured font asset is missing from template snapshot: ${assetId}`,
        { assetId },
      );
    }
    const publicPath = `kit-assets/${assetId}${ext}`;
    assets[assetId] = publicPath;
    font = { assetId, file: publicPath, format, family };
  }

  let heroImageAssetId = null;
  for (const scene of plan.scenes) {
    if (scene.type === 'hook' && scene.data.imageAssetId) {
      heroImageAssetId = scene.data.imageAssetId;
      break;
    }
    if (scene.type === 'product' && scene.data.imageAssetId) {
      heroImageAssetId = scene.data.imageAssetId;
      break;
    }
  }

  const palette = {
    ...pack.palette,
    ...(plan.theme ?? {}),
  };

  return {
    assets,
    ads: {
      visualTemplate: plan.template,
      palette,
      watermark: pack.watermark,
      heroImageAssetId,
      font,
      product: plan.product,
    },
  };
}
