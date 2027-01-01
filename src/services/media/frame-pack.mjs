import { extname, posix, sep } from 'node:path';
import { load } from 'cheerio';
import postcss from 'postcss';
import parseValue from 'postcss-value-parser';
import { sha256 } from '../files.mjs';
import {
  DEFAULT_AUDIO_RULES,
  DEFAULT_TRANSITION,
  chibiPoseAssetKey,
  frameCaptionDefaults,
  normalizeChibiPose,
  normalizeTransition,
} from '../../../runtime/frame-timeline.mjs';

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3']);
const VIDEO_EXTENSIONS = new Set(['.mp4']);
export const FRAME_AVATAR_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif']);

const TAGS = new Set((
  'html head body title meta link style main section article header footer nav aside ' +
  'div span p h1 h2 h3 h4 h5 h6 a img figure figcaption picture ul ol li dl dt dd ' +
  'table caption colgroup col thead tbody tfoot tr td th small strong b em i s u mark ' +
  'code pre kbd samp var blockquote cite q abbr sub sup time br hr wbr svg g path ' +
  'rect circle ellipse line polyline polygon defs lineargradient radialgradient stop text tspan'
).split(' '));

const ATTRIBUTES = new Set((
  'id class style title lang dir role width height alt align valign ' +
  'colspan rowspan span start reversed scope datetime translate hidden ' +
  'viewbox xmlns fill stroke stroke-width stroke-linecap stroke-linejoin d cx cy r rx ry x y x1 y1 x2 y2 points opacity offset stop-color stop-opacity'
).split(' '));

const LOCAL_PATH = /^[A-Za-z0-9._ /-]+$/;
const MAX_PREPARED_BYTES = 96_000_000;
const CSP = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const STATIC_CSS = '*, *::before, *::after { animation: none !important; transition: none !important; }' +
  'html { overflow: hidden !important; }' +
  '[data-contentkit-highlighted="true"] { outline: 4px solid var(--kit-accent, #89ead1) !important; outline-offset: 2px !important; box-shadow: 0 0 28px var(--kit-accent, #89ead1) !important; }';

const ADS_CHIBI_LAYOUT_GUARD_CSS = `
html[data-position="right"] .product-card { left: 76px !important; width: 500px !important; }
html[data-position="right"] .presenter-stage { right: 0 !important; left: auto !important; width: 490px !important; height: 900px !important; }
html[data-position="left"] .product-card { left: 504px !important; right: auto !important; width: 500px !important; }
html[data-position="left"] .presenter-stage { left: 0 !important; right: auto !important; width: 490px !important; height: 900px !important; }
html[data-position="center"] .presenter-stage { left: 50% !important; right: auto !important; bottom: 180px !important; width: 520px !important; height: 520px !important; transform: translateX(-50%) !important; }
.presenter-stage { z-index: 14 !important; }
.persona-tabs { display: none !important; }
.brand-bar { left: 300px !important; right: 300px !important; bottom: 72px !important; height: 64px !important; min-height: 64px !important; padding: 10px 18px !important; }
.brand-copy { font-size: 17px !important; }
#product-card .product-hero-img { width: 210px !important; height: 240px !important; object-fit: contain !important; }
#product-card .hero-media-wrapper, #product-card .hero-media-container { min-height: 340px !important; }
#product-card .hero-media-img, #product-card .hero-image, #product-card .hero-media-container img { object-fit: contain !important; background: rgba(8, 8, 18, 0.72) !important; }
`.trim();

function fail(owner, reason) {
  throw new Error(`Frame pack ${owner}: ${reason}`);
}

export function normalizeHexColor(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.startsWith('#')) {
    const digits = trimmed.slice(1);
    if (/^[0-9a-f]{3,4}$/.test(digits)) {
      return `#${[...digits.slice(0, 3)].map((d) => d + d).join('')}`;
    }
    if (/^[0-9a-f]{6}([0-9a-f]{2})?$/.test(digits)) {
      return `#${digits.slice(0, 6)}`;
    }
    return null;
  }
  if (/^hsla?\(/i.test(trimmed)) return null;
  if (/^rgba?\(/i.test(trimmed)) {
    const parts = trimmed.match(/[\d.]+/g)?.map(Number) ?? [];
    if (parts.length < 3) return null;
    return `#${parts.slice(0, 3).map((p) => Math.max(0, Math.min(255, Math.round(p))).toString(16).padStart(2, '0')).join('')}`;
  }
  return null;
}

function rgbFromHex(hex) {
  const norm = normalizeHexColor(hex);
  if (!norm) return null;
  return [
    parseInt(norm.slice(1, 3), 16),
    parseInt(norm.slice(3, 5), 16),
    parseInt(norm.slice(5, 7), 16),
  ];
}

function relativeLuminance(rgb) {
  return rgb
    .map((part) => {
      const c = part / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    })
    .reduce((sum, val, idx) => sum + val * [0.2126, 0.7152, 0.0722][idx], 0);
}

export function contrastRatio(hexA, hexB) {
  const rgbA = rgbFromHex(hexA);
  const rgbB = rgbFromHex(hexB);
  if (!rgbA || !rgbB) return null;
  const l1 = relativeLuminance(rgbA);
  const l2 = relativeLuminance(rgbB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function validateCssPalette(cssText, palette, owner) {
  const allowed = new Set(palette.map(normalizeHexColor).filter(Boolean));
  const stripped = String(cssText).replace(/\/\*[\s\S]*?\*\//g, '');
  const colors = stripped.match(/#[\da-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi) ?? [];
  for (const raw of colors) {
    const norm = normalizeHexColor(raw);
    if (!norm || !allowed.has(norm)) {
      fail(owner, `readability palette violation: ${raw}`);
    }
  }
}

export function validateStaticContrast(cssText, minContrast, owner) {
  const root = postcss.parse(cssText, { from: owner });
  let bodyBg = null;
  let bodyColor = null;
  root.walkRules((rule) => {
    const selectors = rule.selector.split(',').map((s) => s.trim().toLowerCase());
    if (!selectors.includes('body')) return;
    rule.walkDecls((decl) => {
      const prop = decl.prop.toLowerCase();
      if (prop === 'background' || prop === 'background-color') {
        const match = decl.value.match(/#[\da-f]{3,8}\b|rgba?\([^)]*\)/i);
        if (match) bodyBg = normalizeHexColor(match[0]);
      } else if (prop === 'color') {
        const match = decl.value.match(/#[\da-f]{3,8}\b|rgba?\([^)]*\)/i);
        if (match) bodyColor = normalizeHexColor(match[0]);
      }
    });
  });
  if (bodyBg && bodyColor) {
    const ratio = contrastRatio(bodyBg, bodyColor);
    if (ratio !== null && ratio < minContrast) {
      fail(owner, `readability contrast ${ratio.toFixed(2)}:1 between ${bodyColor} and ${bodyBg} is below ${minContrast}:1`);
    }
  }
}

/**
 * Merge renderer.frame rules from dependency packs (lowest priority) to own pack (highest priority).
 */
export function mergeFrameConfig(layerConfigs = []) {
  const merged = {
    variant: 'standard',
    outro: { policy: 'optional' },
    branding: { enabled: true },
    audio: {
      bgm: {
        enabled: true,
        baseVolume: DEFAULT_AUDIO_RULES.bgmBaseVolume,
        duckedVolume: DEFAULT_AUDIO_RULES.bgmDuckedVolume,
      },
      sfx: {
        enabled: true,
        transitionAssetIds: [],
        volume: DEFAULT_AUDIO_RULES.sfxVolume,
      },
    },
    captions: {
      enabled: true,
      style: 'kinetic',
      safeZoneProfile: 'universal-short',
    },
    transition: { ...DEFAULT_TRANSITION },
    palette: null,
    chibiLayout: null,
    readability: {},
    vendor: {},
  };

  for (const layer of layerConfigs) {
    if (!layer) continue;
    if (layer.variant) merged.variant = layer.variant;
    if (layer.outro) merged.outro = { ...merged.outro, ...layer.outro };
    if (layer.branding) merged.branding = { ...merged.branding, ...layer.branding };
    if (layer.audio?.bgm) merged.audio.bgm = { ...merged.audio.bgm, ...layer.audio.bgm };
    if (layer.audio?.sfx) {
      merged.audio.sfx = {
        ...merged.audio.sfx,
        ...layer.audio.sfx,
        ...(layer.audio.sfx.transitionAssetIds ? { transitionAssetIds: [...layer.audio.sfx.transitionAssetIds] } : {}),
      };
    }
    if (layer.captions) merged.captions = { ...merged.captions, ...layer.captions };
    if (layer.transition) merged.transition = normalizeTransition(layer.transition, merged.transition);
    if (layer.palette) merged.palette = { ...(merged.palette ?? {}), ...layer.palette };
    if (layer.chibiLayout) merged.chibiLayout = { ...(merged.chibiLayout ?? {}), ...layer.chibiLayout };
    if (layer.readability) {
      merged.readability = {
        ...merged.readability,
        ...layer.readability,
      };
    }
    if (layer.vendor) merged.vendor = { ...merged.vendor, ...layer.vendor };
    // Absent unless a pack declares it, so the rules digest of every other pack stays the same.
    for (const [mode, parts] of Object.entries(layer.overlayLayout ?? {})) {
      merged.overlayLayout = { ...merged.overlayLayout, [mode]: { ...merged.overlayLayout?.[mode], ...parts } };
    }
  }

  // Chibi ads packs strictly disable outro regardless of inherited outro defaults.
  if (merged.variant === 'ads-chibi' || merged.outro.policy === 'disabled') {
    merged.outro = { policy: 'disabled', assetId: null };
  }

  return merged;
}

function assertSnapshotAsset(id, assets, snapshot, allowedExtensions, label, owner) {
  const file = assets[id];
  if (!file || !snapshot.get(file)?.length) {
    fail(owner, `missing snapshot ${label} asset: ${id}`);
  }
  const ext = extname(file).toLowerCase();
  if (!allowedExtensions.has(ext)) {
    fail(owner, `unsupported ${label} asset type (${ext}): ${id}`);
  }
  return file;
}

export function prepareFramePack({ manifest, virtualFiles, declaredAssetPaths, assets, assetOwners, snapshot, frameConfig }) {
  const files = new Map();
  for (const [virtualPath, entry] of virtualFiles.entries()) {
    files.set(virtualPath, entry.data);
  }
  const vendor = frameConfig.vendor ?? {};
  const readability = frameConfig.readability ?? {};
  const styles = new Map();
  const urls = new Map();
  const pages = new Map();
  const highlightTargets = new Map();
  let budget = 0;

  function spend(text) {
    budget += Buffer.byteLength(text);
    if (budget > MAX_PREPARED_BYTES) fail('assets', 'expanded assets exceed the offline snapshot limit');
    return text;
  }

  function manifestAssetPath(path) {
    const normalized = path.split(sep).join('/');
    return declaredAssetPaths.get(normalized) ?? normalized;
  }

  function resolveAsset(owner, rawPath) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
      fail(owner, `expected a relative snapshot asset: ${rawPath}`);
    }
    if (/^[a-z][a-z0-9+.-]*:|^\//i.test(rawPath)) {
      const mapped = Object.hasOwn(vendor, rawPath) ? vendor[rawPath] : null;
      const logicalPath = typeof mapped === 'string' && manifestAssetPath(mapped);
      if (!files.get(logicalPath)?.length) {
        fail(owner, `external or non-snapshot asset is not allowed: ${rawPath}`);
      }
      return logicalPath;
    }
    if (!LOCAL_PATH.test(rawPath) || rawPath.trim() !== rawPath || /(^|\/)\.\.?(\/|$)/.test(rawPath)) {
      fail(owner, `expected a relative snapshot asset: ${rawPath}`);
    }
    const name = posix.join(posix.dirname(owner), rawPath);
    if (!files.get(name)?.length) {
      fail(owner, `missing snapshot asset: ${rawPath}`);
    }
    return name;
  }

  function dataUrl(owner, path, imageOnly = false) {
    const name = resolveAsset(owner, path);
    const mime = MIME[posix.extname(name).toLowerCase()];
    if (!mime || (imageOnly && !mime.startsWith('image/'))) {
      fail(owner, `unsupported snapshot asset: ${path}`);
    }
    if (!urls.has(name)) {
      urls.set(name, `data:${mime};base64,${files.get(name).toString('base64')}`);
    }
    return spend(urls.get(name));
  }

  function rewriteUrls(owner, value) {
    const parsed = parseValue(value);
    parsed.walk((node) => {
      if (node.type !== 'function') return;
      const name = node.value.toLowerCase();
      if (name.includes('\\') || ['image-set', '-webkit-image-set', 'image', 'src', 'local', 'expression'].includes(name)) {
        fail(owner, `unsupported CSS function: ${name}`);
      }
      if (name !== 'url') return;
      const items = node.nodes.filter(({ type }) => type !== 'space');
      if (node.unclosed || items.length !== 1 || !['string', 'word'].includes(items[0].type) || items[0].unclosed) {
        fail(owner, 'invalid CSS url()');
      }
      node.nodes = [{ type: 'string', quote: '"', value: dataUrl(owner, items[0].value) }];
      return false;
    });
    return parsed.toString();
  }

  function stylesheet(name, parents) {
    if (parents.includes(name) || parents.length >= 12) {
      fail(name, 'stylesheet import cycle or depth limit');
    }
    if (!styles.has(name)) {
      styles.set(name, transformCss(name, files.get(name).toString('utf8'), [...parents, name]));
    }
    return spend(styles.get(name));
  }

  function transformCss(owner, source, parents, inline = false) {
    const root = postcss.parse(inline ? `x{${source}}` : source, { from: owner });
    if (inline && (root.nodes.length !== 1 || root.first.selector !== 'x' ||
      root.first.nodes.some(({ type }) => !['decl', 'comment'].includes(type)))) {
      fail(owner, 'invalid style attribute');
    }
    root.walkDecls((decl) => {
      decl.value = rewriteUrls(owner, decl.value);
      delete decl.raws.value;
    });
    root.walkAtRules((rule) => {
      if (rule.name.includes('\\')) fail(owner, 'escaped CSS at-rule is unsupported');
      if (rule.name.toLowerCase() !== 'import') {
        rule.params = rewriteUrls(owner, rule.params);
        return;
      }
      let path = parseValue(rule.params).nodes;
      if (path.length === 1 && path[0].type === 'function' && path[0].value.toLowerCase() === 'url' && !path[0].unclosed) {
        path = path[0].nodes.filter(({ type }) => type !== 'space');
      }
      if (path.length !== 1 || !['string', 'word'].includes(path[0].type) || path[0].unclosed) {
        fail(owner, 'expected an unconditional local CSS import');
      }
      const name = resolveAsset(owner, path[0].value);
      if (posix.extname(name).toLowerCase() !== '.css') fail(owner, `expected a CSS import: ${path[0].value}`);
      rule.replaceWith(postcss.parse(stylesheet(name, parents)).nodes);
    });
    const text = inline ? root.first.nodes.map((node) => node.toString()).join(';') : root.toString();
    return text.replace(/<\/style/gi, '<\\/style');
  }

  // Validate pack-declared requiredAssets before HTML parsing.
  for (const requiredRef of readability.requiredAssets ?? []) {
    const normalized = manifestAssetPath(requiredRef);
    if (!files.has(normalized) && !Object.hasOwn(assets, requiredRef)) {
      fail(manifest.id, `missing required snapshot asset: ${requiredRef}`);
    }
  }

  // Validate pack-level media assets (outro, bgm, sfx, branding avatar).
  if (frameConfig.outro.policy !== 'disabled') {
    if (frameConfig.outro.policy === 'enabled' && !frameConfig.outro.assetId) {
      fail(manifest.id, 'outro policy is enabled but no outro assetId is configured');
    }
    if (frameConfig.outro.assetId) {
      assertSnapshotAsset(frameConfig.outro.assetId, assets, snapshot, VIDEO_EXTENSIONS, 'outro', manifest.id);
    }
  }
  if (frameConfig.audio.bgm.assetId) {
    assertSnapshotAsset(frameConfig.audio.bgm.assetId, assets, snapshot, AUDIO_EXTENSIONS, 'bgm', manifest.id);
  }
  for (const sfxId of frameConfig.audio.sfx.transitionAssetIds ?? []) {
    assertSnapshotAsset(sfxId, assets, snapshot, AUDIO_EXTENSIONS, 'sfx', manifest.id);
  }
  if (frameConfig.branding.avatarAssetId) {
    assertSnapshotAsset(frameConfig.branding.avatarAssetId, assets, snapshot, FRAME_AVATAR_EXTENSIONS, 'avatar', manifest.id);
  }

  // Prepare every HTML page in resolved pack (own pack first, then dependency packs).
  for (const [id, snapshotKey] of Object.entries(assets)) {
    const rawExt = extname(snapshotKey).toLowerCase();
    if (rawExt !== '.html') continue;
    // Locate the logical virtual path for this asset ID so relative URLs resolve naturally.
    let virtualName = null;
    for (const [vPath, entry] of virtualFiles.entries()) {
      if (entry.key === snapshotKey) {
        virtualName = vPath;
        break;
      }
    }
    if (!virtualName) continue;
    const rawHtml = files.get(virtualName);
    if (!rawHtml?.length) fail(virtualName, 'empty HTML page');
    const $ = load(rawHtml.toString('utf8'));
    const collectedCss = [];

    $('*').each((_, element) => {
      const tag = element.name.toLowerCase();
      const node = $(element);
      if (tag === 'script') {
        const src = element.attribs.src;
        if (src) {
          fail(virtualName, `external or non-snapshot script is not allowed: ${src}`);
        }
        fail(virtualName, 'inline <script> is not allowed in offline Frame snapshot');
      }
      if (!TAGS.has(tag)) fail(virtualName, `unsupported element <${tag}>`);
      if (tag === 'meta') {
        if (element.attribs['http-equiv']) fail(virtualName, 'meta http-equiv is unsupported');
        node.remove();
        return;
      }
      if (tag === 'link') {
        const href = element.attribs.href;
        if (element.attribs.rel?.toLowerCase() !== 'stylesheet' || !href ||
          Object.keys(element.attribs).some((key) => !['rel', 'href', 'media', 'type'].includes(key))) {
          fail(virtualName, 'only local stylesheet links are supported');
        }
        const path = resolveAsset(virtualName, href);
        if (posix.extname(path).toLowerCase() !== '.css') fail(virtualName, `expected a stylesheet: ${href}`);
        const css = stylesheet(path, []);
        collectedCss.push(css);
        const style = $('<style></style>').text(css);
        if (element.attribs.media) style.attr('media', element.attribs.media);
        node.replaceWith(style);
        return;
      }
      for (const [key, value] of Object.entries(element.attribs)) {
        const lowerKey = key.toLowerCase();
        if (lowerKey.startsWith('on')) fail(virtualName, `event handler attribute ${key} is not allowed`);
        if (lowerKey.startsWith('data-contentkit-')) fail(virtualName, `reserved attribute ${key}`);
        if (tag === 'img' && lowerKey === 'src') node.attr(key, dataUrl(virtualName, value, true));
        else if (tag === 'a' && lowerKey === 'href' && value.startsWith('#')) node.removeAttr(key);
        else if (lowerKey === 'style') {
          const transformed = transformCss(virtualName, value, [], true);
          collectedCss.push(`inline { ${transformed} }`);
          node.attr(key, transformed);
        } else if (!ATTRIBUTES.has(lowerKey) && !lowerKey.startsWith('aria-') && !lowerKey.startsWith('data-')) {
          fail(virtualName, `unsupported <${tag}> attribute ${key}`);
        }
      }
      if (tag === 'img' && !element.attribs.src) fail(virtualName, 'an image requires a snapshot asset');
      if (tag === 'style') {
        const css = transformCss(virtualName, node.text(), []);
        collectedCss.push(css);
        node.text(css);
      }
    });

    const combinedCss = collectedCss.join('\n');
    if (readability.palette?.length) {
      validateCssPalette(combinedCss, readability.palette, virtualName);
    }
    if (readability.minContrast) {
      validateStaticContrast(combinedCss, readability.minContrast, virtualName);
    }
    if (virtualFiles.get(virtualName)?.owner === manifest.id) {
      for (const elementId of readability.requiredElementIds ?? []) {
        if (!$(`#${elementId}`).length) {
          fail(virtualName, `missing required element #${elementId}`);
        }
      }
    }

    const pageIds = new Set();
    $('[id]').each((_, el) => {
      const elId = el.attribs?.id;
      if (elId && /^[a-z][a-z0-9-]{0,63}$/.test(elId)) pageIds.add(elId);
    });
    highlightTargets.set(id, pageIds);

    $('head').prepend($('<meta>').attr({ 'http-equiv': 'Content-Security-Policy', content: CSP }));
    $('head').prepend($('<meta>').attr('charset', 'utf-8'));
    $('head').append($('<style>').text(STATIC_CSS));
    if (frameConfig.variant === 'ads-chibi') {
      $('head').append($('<style data-chibi-ads-layout-guard></style>').text(ADS_CHIBI_LAYOUT_GUARD_CSS));
    }
    pages.set(id, spend($.html()));
  }

  if (!pages.size) fail(manifest.id, 'at least one HTML page is required in pack or dependency packs');

  const rulesDigest = sha256(JSON.stringify({
    config: frameConfig,
    assetOwners,
    virtualFiles: [...virtualFiles.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([vPath, entry]) => [vPath, entry.owner, entry.key]),
  }));

  return {
    config: frameConfig,
    pages,
    highlightTargets,
    assetOwners,
    rulesDigest,
  };
}

export function resolveOutroRule(packOutro, planOutro, variant) {
  if (variant === 'ads-chibi' || packOutro?.policy === 'disabled') {
    return { enabled: false, assetId: null, reason: 'pack_disabled' };
  }
  if (planOutro?.enabled === false) {
    return { enabled: false, assetId: null, reason: 'plan_disabled' };
  }
  const assetId = planOutro?.assetId ?? packOutro?.assetId ?? null;
  if (!assetId) {
    if (packOutro?.policy === 'enabled') {
      throw new Error('Frame pack requires an outro assetId');
    }
    return { enabled: false, assetId: null, reason: 'no_outro_asset' };
  }
  return { enabled: true, assetId, reason: 'enabled' };
}

/** `branded` is frameBranding() of a run with a brand: it replaces the branding and outro of the pack and the plan. */
export function resolveFrameScenes(plan, template, location, { preparePages = false, branded = null } = {}) {
  const framePack = template.framePack;
  if (!framePack) throw new Error(`${location}: template is not a Frame pack`);
  const packConfig = framePack.config;
  const renderer = template.manifest.renderer;
  const chibiConfig = renderer?.chibi ?? null;
  const designWidth = 1080;
  const designHeight = renderer?.width && renderer?.height
    ? Math.round(renderer.height * designWidth / renderer.width)
    : 1920;
  const sceneIds = new Set(plan.scenes.map(({ id }) => id));

  const validateChibiPose = (rawPose, fieldPath) => {
    const normalized = normalizeChibiPose(rawPose);
    if (!normalized) {
      throw new Error(`${fieldPath}: unsupported chibi pose ${rawPose}`);
    }
    const assetKey = chibiPoseAssetKey(normalized);
    const assetId = chibiConfig?.[assetKey];
    if (!assetId) {
      throw new Error(`${fieldPath}: pose ${rawPose} requires template renderer/chibi/${assetKey}`);
    }
    assertSnapshotAsset(assetId, template.assets, template.files, FRAME_AVATAR_EXTENSIONS, `chibi pose (${normalized})`, fieldPath);
    return normalized;
  };

  const validateChibiHighlight = (highlight, $, pageId, fieldPath) => {
    if (!highlight) return null;
    if (highlight.targetId) {
      if (!$(`#${highlight.targetId}`).length) {
        throw new Error(`${fieldPath}/targetId (#${highlight.targetId}) is not found in Frame page ${pageId}`);
      }
    }
    if (highlight.x !== undefined || highlight.y !== undefined
      || highlight.width !== undefined || highlight.height !== undefined) {
      if (highlight.x < 0 || highlight.y < 0
        || highlight.x + highlight.width > designWidth
        || highlight.y + highlight.height > designHeight) {
        throw new Error(`${fieldPath}: highlight box leaves Frame canvas (${designWidth}x${designHeight})`);
      }
    }
    return highlight;
  };

  const scenes = plan.scenes.map((scene, index) => {
    const field = `${location}/scenes/${index}`;
    const pageHtml = framePack.pages.get(scene.page);
    if (!pageHtml) {
      throw new Error(`${field}/page is not a snapshot Frame HTML page: ${scene.page}`);
    }
    const sceneChibi = template.frameLibrary ? null : scene.chibi;
    const needsDomCheck = Boolean(packConfig.readability?.requiredElementIds?.length || sceneChibi);
    const $ = needsDomCheck ? load(pageHtml) : null;
    if (packConfig.readability?.requiredElementIds?.length) {
      for (const elementId of packConfig.readability.requiredElementIds) {
        if (!$(`#${elementId}`).length) {
          throw new Error(`${field}/page (${scene.page}) missing required element #${elementId}`);
        }
      }
    }
    if (sceneChibi) {
      if (!chibiConfig) {
        throw new Error(`${field}/chibi requires template renderer/chibi`);
      }
      if (sceneChibi.pose !== undefined) {
        validateChibiPose(sceneChibi.pose, `${field}/chibi/pose`);
      }
      if (sceneChibi.highlight) {
        validateChibiHighlight(sceneChibi.highlight, $, scene.page, `${field}/chibi/highlight`);
      }
      for (const [segIdx, seg] of (sceneChibi.segments ?? []).entries()) {
        validateChibiPose(seg.pose, `${field}/chibi/segments/${segIdx}/pose`);
        if (seg.highlight) {
          validateChibiHighlight(seg.highlight, $, scene.page, `${field}/chibi/segments/${segIdx}/highlight`);
        }
      }
    }
    if (scene.sfx) {
      assertSnapshotAsset(scene.sfx.assetId, template.assets, template.files, AUDIO_EXTENSIONS, 'sfx', field);
    }
    return scene;
  });

  // Branding resolution & validation
  const branding = branded?.branding ?? {
    ...packConfig.branding,
    ...(plan.branding ?? {}),
  };
  if (branding.avatarAssetId && !branding.avatarAssetId.startsWith('brand:')) {
    assertSnapshotAsset(branding.avatarAssetId, template.assets, template.files, FRAME_AVATAR_EXTENSIONS, 'avatar', location);
  }

  // Audio BGM & SFX resolution & validation
  const bgm = {
    ...packConfig.audio.bgm,
    ...(plan.audio?.bgm ?? {}),
  };
  if (bgm.enabled !== false && bgm.assetId) {
    assertSnapshotAsset(bgm.assetId, template.assets, template.files, AUDIO_EXTENSIONS, 'bgm', location);
  }

  const sfxAssetIds = new Set();
  const sfxEnabled = plan.audio?.sfx?.enabled ?? packConfig.audio.sfx.enabled ?? true;
  if (sfxEnabled) {
    for (const scene of scenes) {
      if (scene.sfx?.assetId) sfxAssetIds.add(scene.sfx.assetId);
    }
    for (const cue of plan.audio?.sfx?.cues ?? []) {
      if (cue.frameId && !sceneIds.has(cue.frameId)) {
        throw new Error(`${location}/audio/sfx/cues references unknown frameId: ${cue.frameId}`);
      }
      assertSnapshotAsset(cue.assetId, template.assets, template.files, AUDIO_EXTENSIONS, 'sfx', location);
      sfxAssetIds.add(cue.assetId);
    }
    if (!plan.audio?.sfx?.cues?.length) {
      for (const id of packConfig.audio.sfx.transitionAssetIds ?? []) {
        assertSnapshotAsset(id, template.assets, template.files, AUDIO_EXTENSIONS, 'sfx', location);
        sfxAssetIds.add(id);
      }
    }
  }

  // Outro rule resolution & validation
  const outro = branded ? branded.outro : resolveOutroRule(packConfig.outro, plan.outro, packConfig.variant);
  if (outro.enabled && !outro.assetId.startsWith('brand:')) {
    assertSnapshotAsset(outro.assetId, template.assets, template.files, VIDEO_EXTENSIONS, 'outro', location);
  }

  // Captions resolution
  const captions = frameCaptionDefaults(plan.captions, packConfig.captions);

  if (!preparePages) return { scenes, outro, bgm, branding, captions };

  const files = new Map();
  for (const id of new Set(scenes.map(({ page }) => page))) {
    files.set(id, framePack.pages.get(id));
  }
  return {
    scenes,
    files,
    frameConfig: {
      variant: packConfig.variant,
      branding,
      captions,
      transition: packConfig.transition,
      ...(packConfig.palette && { palette: packConfig.palette }),
      ...(packConfig.chibiLayout && { chibiLayout: packConfig.chibiLayout }),
      audio: {
        bgm,
        sfx: {
          ...packConfig.audio.sfx,
          ...(plan.audio?.sfx ?? {}),
          enabled: sfxEnabled,
        },
      },
      outro,
    },
    outro,
    bgm: bgm.enabled !== false && bgm.assetId ? bgm : null,
    sfxAssetIds: [...sfxAssetIds],
  };
}
