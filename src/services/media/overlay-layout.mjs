// Caption and logo position of Frame templates: the default of every template mode, the
// per-run override (`videoSettings.overlayLayout`) and the checks on it. Every number is a
// design pixel of the 1080x1920 frame, measured from its top left corner. No browser or file
// access: render.mjs resolves the positions once and runtime/frame.jsx only draws them.
import { chibiLayoutGeometry, SAFE_ZONE_BOTTOM } from '../../../runtime/frame-timeline.mjs';
import { CliError } from '../cli-v1.mjs';
import { brandSupport } from './brand-profile.mjs';
import { LOGO_SIZE, logoCorner, overlaps, placeLogo } from './brand-layout.mjs';
import { mergeFrameConfig } from './frame-pack.mjs';
import { PRESENTER_ZONE } from './presenter-zone.mjs';

const FRAME = Object.freeze({ width: 1080, height: 1920 });
const LOGO = Object.freeze(logoCorner(FRAME.height));
/** The largest two-line caption box (style `impact`), reserved whatever style the plan picks. */
const CAPTION_HEIGHT = 152;
const CAPTION = Object.freeze({ minWidth: 600, maxX: 480, reservedHeight: CAPTION_HEIGHT, maxLines: 2 });
/** The area the apps leave free, as templates/frame-ai/frame-html.md states it. */
const SAFE_AREA = Object.freeze({
  left: 96, right: 920, top: 160,
  bottom: Object.freeze(Object.fromEntries(['tiktok', 'reels', 'shorts'].map((name) => [name, FRAME.height - SAFE_ZONE_BOTTOM[name]]))),
});

/** Where AI pages end without Chibi: the 360 px bottom safe zone of their prompt. */
const AI_CONTENT_BOTTOM = 1560;
/**
 * The centered default caption. `lineWidth` is the widest its box has ever been drawn: an
 * absolutely positioned `fit-content` box at left 50% only got half of the frame.
 */
const CENTERED = Object.freeze({ x: 130, width: 820, lineWidth: 540 });
/** Chibi inside the pack's own page: the compare stage and the three places an ads page picks from. */
const COMPARE_BOX = Object.freeze({ x: 364, y: 1340, width: 320, height: 320, fixed: true });
const ADS_BOXES = Object.freeze([
  { x: 590, y: 845, width: 490, height: 900, fixed: false },
  { x: 0, y: 845, width: 490, height: 900, fixed: false },
  { x: 280, y: 1220, width: 520, height: 520, fixed: false },
]);

const pick = (value, keys) => Object.fromEntries(keys.map((key) => [key, value[key]]));
const CAPTION_KEYS = ['anchor', 'y', 'x', 'width'];
const LOGO_KEYS = ['x', 'y'];
const samePart = (a, b, keys) => keys.every((key) => a[key] === b[key]);

/**
 * The default caption and logo of one template mode, with the facts a caller cannot change.
 *   manifest   template.yaml
 *   presenter  the presenter the pack draws in its own page: compare, ads or nothing
 *   config     mergeFrameConfig() of the pack
 *   chibi      Chibi on or off
 * renderer.frame.overlayLayout of the pack wins over the built-in values, part by part.
 */
export function overlayMode({ manifest, presenter = null, config = {}, chibi = false }) {
  const { width, height } = manifest.renderer;
  const designHeight = Math.round(height * FRAME.width / width);
  const shift = designHeight - FRAME.height;
  const ai = Boolean(manifest.frameAi);
  const declared = config.overlayLayout?.[chibi ? 'chibiOn' : 'chibiOff'] ?? {};
  const zoned = ai && chibi && !presenter;

  let caption;
  if (chibi && (presenter === 'compare' || (presenter && ai))) {
    // The pack draws Chibi low in its own page: the caption goes to the bottom edge, under it.
    caption = { anchor: 'bottom', y: 1815, ...CENTERED };
  } else if (zoned) {
    caption = { anchor: 'top', y: PRESENTER_ZONE.band.y + 24, x: PRESENTER_ZONE.caption.x, width: PRESENTER_ZONE.caption.width };
  } else if (ai) {
    caption = { anchor: 'top', y: 1576, ...CENTERED };
  } else {
    const bottomPx = SAFE_ZONE_BOTTOM[config.captions?.safeZoneProfile] ?? SAFE_ZONE_BOTTOM['universal-short'];
    caption = { anchor: 'bottom', y: FRAME.height - bottomPx, ...CENTERED, followsSafeZone: true };
  }

  let boxes = [];
  if (chibi && presenter === 'compare') boxes = [COMPARE_BOX];
  else if (chibi && presenter === 'ads') boxes = ADS_BOXES;
  else if (zoned) boxes = [{ ...PRESENTER_ZONE.chibi, fixed: true }];
  else if (chibi && !presenter) {
    const { left, top, width: w, height: h } = chibiLayoutGeometry(config.chibiLayout ?? {}, FRAME.width, FRAME.height, PRESENTER_ZONE);
    boxes = [{ x: left, y: top, width: w, height: h, fixed: true }];
  }
  const moved = (part) => ({ ...part, y: part.y + shift });
  return {
    chibi,
    designHeight,
    caption: {
      editable: true,
      default: declared.caption ? { ...declared.caption } : moved(caption),
      fit: zoned ? 'fill' : 'shrink',
    },
    logo: {
      // A brand profile can bring a logo to a template without one.
      editable: brandSupport(manifest, config).logo,
      present: hasLogo(manifest, config),
      default: declared.logo ? { ...declared.logo } : moved(LOGO),
    },
    presenter: boxes.map(moved),
    contentBottom: ai ? (zoned ? PRESENTER_ZONE.band.y : AI_CONTENT_BOTTOM) + shift : null,
    // The compare audit keeps page text above Chibi, so an automatic logo next to Chibi covers none.
    autoContentBottom: ai ? (zoned ? PRESENTER_ZONE.band.y : chibi && presenter === 'compare' ? COMPARE_BOX.y : AI_CONTENT_BOTTOM) + shift : null,
  };
}

/**
 * The mode of a run whose brand profile decides about the logo: `auto` draws the profile's logo, at an
 * automatic place unless there is a custom one, and `none` hides the template's. undefined changes nothing.
 */
export function withBrandLogo(mode, brandLogo) {
  if (!mode || !brandLogo || !mode.logo.editable) return mode;
  return { ...mode, logo: { ...mode.logo, present: brandLogo === 'auto', auto: brandLogo === 'auto' } };
}

function hasLogo(manifest, { branding } = {}) {
  return Boolean(manifest.renderer.repoCard?.avatarAssetId || (branding?.enabled !== false && branding?.avatarAssetId));
}

const presenterOf = (template) => template.frameAi?.design?.presenter ?? template.frameLibrary?.presenter ?? null;

/** Whether Chibi is on for a resolved template. */
export function templateChibi(template) {
  return template.presentation?.chibi ?? Boolean(template.manifest.renderer?.chibi || presenterOf(template));
}

/**
 * The mode of a resolved template, or null when it is not a Frame template. With `plan`, Chibi of
 * an AI page counts as on only when a scene has a presenter cue: the renderer draws it only then.
 */
export function templateOverlayMode(template, { plan } = {}) {
  const { manifest } = template;
  if (manifest.renderer?.composition !== 'frame') return null;
  const presenter = presenterOf(template);
  const cued = !plan || !manifest.frameAi || Boolean(presenter) || plan.scenes.some(({ chibi }) => chibi);
  return overlayMode({
    manifest, presenter, chibi: templateChibi(template) && cued,
    config: template.framePack?.config ?? mergeFrameConfig([manifest.renderer.frame]),
  });
}

/** The custom parts only: a part equal to the default is dropped, and nothing left is `undefined`. */
export function normalizeOverlayLayout(mode, layout) {
  const caption = layout?.caption && !samePart(layout.caption, mode.caption.default, CAPTION_KEYS)
    ? pick(layout.caption, CAPTION_KEYS) : undefined;
  const logo = layout?.logo && mode.logo.present && !samePart(layout.logo, mode.logo.default, LOGO_KEYS)
    ? pick(layout.logo, LOGO_KEYS) : undefined;
  return caption || logo ? { ...(caption && { caption }), ...(logo && { logo }) } : undefined;
}

/**
 * The caption and logo to draw, each with its `source`. The logo is the custom position, then
 * `logoFallback` (an automatic choice), then the default; null when the template draws none.
 */
export function resolveOverlayLayout(mode, layout, { logoFallback } = {}) {
  const custom = normalizeOverlayLayout(mode, layout);
  const captionAt = custom?.caption ?? mode.caption.default;
  logoFallback ??= mode.logo.auto ? autoLogo(mode, captionAt) : undefined;
  const logo = custom?.logo ? { ...custom.logo, source: 'custom' }
    : logoFallback ? { ...pick(logoFallback, LOGO_KEYS), source: 'auto' }
      : { ...pick(mode.logo.default, LOGO_KEYS), source: 'default' };
  return {
    caption: custom?.caption ? { ...custom.caption, source: 'custom' }
      : { ...pick(mode.caption.default, CAPTION_KEYS), source: 'default' },
    logo: mode.logo.present ? logo : null,
  };
}

/** The automatic place of a logo next to a caption. */
function autoLogo(mode, caption) {
  return placeLogo(overlayObstacles(mode, caption), { contentBottom: mode.autoContentBottom, height: mode.designHeight });
}

/** What runtime/frame.jsx draws (`frameConfig.overlay`). The logo place is given even without a template logo: a plan may bring its own. */
export function overlayForRender(mode, layout, options) {
  const { caption, logo } = resolveOverlayLayout(mode, layout, options);
  const { lineWidth, followsSafeZone } = caption.source === 'default' ? mode.caption.default : {};
  return {
    caption: {
      ...pick(caption, CAPTION_KEYS), fit: mode.caption.fit,
      ...(lineWidth && { lineWidth }), ...(followsSafeZone && { followsSafeZone }),
    },
    logo: pick(logo ?? mode.logo.default, LOGO_KEYS),
  };
}

function captionBox({ anchor, y, x, width }) {
  return { x, y: anchor === 'bottom' ? y - CAPTION_HEIGHT : y, width, height: CAPTION_HEIGHT };
}

const logoBox = ({ x, y }) => ({ x, y, width: LOGO_SIZE, height: LOGO_SIZE });
const plainBox = (box) => pick(box, ['x', 'y', 'width', 'height']);

/** The boxes a logo must stay clear of: the reserved caption box and the presenter boxes. */
export function overlayObstacles(mode, caption) {
  return [captionBox(caption), ...mode.presenter.map(plainBox)];
}

/**
 * Check `layout` on one template mode (null: not a Frame template). A finding blocks only when a
 * custom element is part of it: two defaults that overlap today stay a warning.
 */
export function checkOverlayLayout(mode, layout, options) {
  const violations = [];
  const warnings = [];
  if (!mode || mode.designHeight !== FRAME.height) return { violations: [{ code: 'template_unsupported' }], warnings };
  const { caption, logo } = resolveOverlayLayout(mode, layout, options);
  const captionAt = captionBox(caption);
  const logoAt = logo && logoBox(logo);
  const add = (blocking, finding) => (blocking ? violations : warnings).push(finding);
  const customCaption = caption.source === 'custom';
  const customLogo = logo?.source === 'custom';

  if (captionAt.x < 0 || captionAt.y < 0
    || captionAt.x + captionAt.width > FRAME.width || captionAt.y + captionAt.height > FRAME.height) {
    add(true, { code: 'caption_outside_frame', element: 'caption', box: captionAt });
  }
  if (logoAt && overlaps(captionAt, logoAt)) {
    // A place the kit chose by itself is never the caller's mistake.
    add(customLogo || (customCaption && logo.source !== 'auto'),
      { code: 'caption_overlaps_logo', element: 'caption', box: captionAt, other: logoAt });
  }
  for (const [element, box, custom] of [['caption', captionAt, customCaption], ['logo', logoAt, customLogo]]) {
    const other = box && mode.presenter.find((item) => overlaps(box, item));
    if (other) add(custom && other.fixed, { code: `${element}_overlaps_presenter`, element, box, other: plainBox(other) });
  }
  for (const [element, box, bottom] of [['caption', captionAt, mode.contentBottom],
    ['logo', logoAt, logo?.source === 'auto' ? mode.autoContentBottom : mode.contentBottom]]) {
    if (box && bottom !== null && box.y < bottom) {
      add(false, { code: `${element}_over_content`, element, box });
    }
  }
  const platforms = Object.entries(SAFE_AREA.bottom).filter(([, bottom]) => captionAt.x < SAFE_AREA.left
    || captionAt.x + captionAt.width > SAFE_AREA.right || captionAt.y < SAFE_AREA.top
    || captionAt.y + captionAt.height > bottom).map(([name]) => name);
  if (platforms.length) add(false, { code: 'outside_safe_area', element: 'caption', box: captionAt, platforms });
  if (layout?.logo && !mode.logo.present) add(false, { code: 'logo_not_drawn', element: 'logo', box: logoBox(layout.logo) });
  return { violations, warnings };
}

/**
 * The setting of one run: the value to pin (`layout`) and what the run reports about it
 * (`report`: the resolved positions with the warning codes). Throws overlay_layout_invalid
 * on a violation. `{}` asks for the defaults and is valid everywhere.
 */
export function prepareOverlayLayout(template, layout, { brandLogo } = {}) {
  if (!layout || !Object.keys(layout).length) return {};
  const mode = withBrandLogo(templateOverlayMode(template), brandLogo);
  const { violations } = checkOverlayLayout(mode, layout);
  if (violations.length) {
    const { id, version } = template.manifest;
    throw new CliError('overlay_layout_invalid',
      `Caption or logo position cannot be used with template ${id}: ${violations.map(({ code }) => code).join(', ')}`, {
        exitCode: 2, retryable: false,
        details: { template: `${id}@${version}`, chibi: templateChibi(template), violations },
      });
  }
  return describeOverlayLayout(mode, layout);
}

/** prepareOverlayLayout without the refusal, for a value that a run already pinned. */
export function pinnedOverlayLayout(template, layout, { brandLogo } = {}) {
  const mode = layout && withBrandLogo(templateOverlayMode(template), brandLogo);
  return mode ? { ...describeOverlayLayout(mode, layout), layout } : {};
}

function describeOverlayLayout(mode, layout) {
  const stored = normalizeOverlayLayout(mode, layout);
  const warnings = checkOverlayLayout(mode, layout).warnings.map(({ code }) => code);
  if (stored) return { layout: stored, report: { ...resolveOverlayLayout(mode, stored), warnings } };
  return warnings.includes('logo_not_drawn') ? { report: { warnings: ['logo_not_drawn'] } } : {};
}

/** Refuse a pack whose declared default (renderer.frame.overlayLayout) breaks a check. */
export function assertDeclaredOverlayLayout({ manifest, presenter, config }, location) {
  for (const [key, layout] of Object.entries(config?.overlayLayout ?? {})) {
    const { overlayLayout: _declared, ...rest } = config;
    const mode = overlayMode({ manifest, presenter, config: rest, chibi: key === 'chibiOn' });
    const { violations } = checkOverlayLayout(mode, layout);
    if (violations.length) {
      throw new Error(`${location}/renderer/frame/overlayLayout/${key} is not usable: ${violations.map(({ code }) => code).join(', ')}`);
    }
  }
}

/** The `overlayLayout` entry of `templates list --details`, or undefined when the template has none. */
export function overlayDetails({ manifest, presenter, config, modes }) {
  if (manifest.renderer?.composition !== 'frame') return undefined;
  const list = modes.map((chibi) => overlayMode({ manifest, presenter, config, chibi }));
  if (list.some(({ designHeight }) => designHeight !== FRAME.height)) return undefined;
  return {
    frame: { ...FRAME },
    caption: { ...CAPTION },
    logo: { size: LOGO_SIZE },
    safeArea: { ...SAFE_AREA, bottom: { ...SAFE_AREA.bottom } },
    modes: list.map((mode) => ({
      chibi: mode.chibi,
      caption: { ...mode.caption, default: pick(mode.caption.default, CAPTION_KEYS) },
      logo: { ...mode.logo, auto: mode.logo.editable ? pick(autoLogo(mode, mode.caption.default), LOGO_KEYS) : null },
      presenter: mode.presenter,
      contentBottom: mode.contentBottom,
      warnings: checkOverlayLayout(mode).warnings.map(({ code }) => code),
    })),
  };
}
