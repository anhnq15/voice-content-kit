import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { slideLayouts } from '../contracts/slide-styles.mjs';
import { validate, validatePlan } from '../contracts/index.mjs';
import { CliError } from './cli-v1.mjs';
import { containedPath, readBounded, sha256 } from './files.mjs';
import { prepareAdsPack, resolveAdsPlan } from './media/ads-pack.mjs';
import { mergeFrameConfig, prepareFramePack, resolveFrameScenes } from './media/frame-pack.mjs';
import { frameAiDesign, framePresenter, validateFrameAiPlan } from './media/frame-ai.mjs';
import { brandSupport } from './media/brand-profile.mjs';
import { assertDeclaredOverlayLayout, overlayDetails } from './media/overlay-layout.mjs';
import { framePresentation, prepareFrameLibrary, validateFrameLibraryPlan } from './media/frame-library.mjs';
import { prepareTourPack, resolveTourScenes } from './media/tour-pack.mjs';
import { unknownPromptMarkers } from './media/tour-style-prompt.mjs';
import { supportsTrendingEditorial } from './trending-editorial.mjs';
import { slideTargetIds } from './slide-targets.mjs';
import { templateStyleSurface } from './visual-styles.mjs';

export const builtInTemplates = fileURLToPath(new URL('../../templates/', import.meta.url));
const ASSET_LIMIT = 8_000_000;
const PACK_LIMIT = 32_000_000;

async function manifestAt(path) {
  const root = await realpath(path);
  const file = await containedPath(root, 'template.yaml');
  const raw = (await readBounded(file, 128_000)).toString('utf8');
  const manifest = validate('template/v1', parse(raw, { maxAliasCount: 0 }), file);
  const hasVideo = manifest.outputs.includes('video');
  const rendererSchema = {
    'editorial-slides': 'slide-plan/v1',
    'html-tour': 'tour-plan/v1',
    frame: 'frame-plan/v1',
    'ads-video': 'ads-plan/v1',
  };
  const { slideStyle, tourTheme } = manifest;
  // A repository Tour is a generated Tour in repo mode; repoCard carries its branding and outro.
  const repoTour = Boolean(tourTheme && manifest.repoMode);
  // A repository Frame writes one AI page per frame in legacy repo mode (frameAi).
  const frameAi = Boolean(manifest.frameAi);
  const frameAiPromptsValid = !frameAi || manifest.frameAi.prompts === 'default'
    || Boolean(manifest.frameAi.planPrompt && manifest.frameAi.htmlPrompt);
  const repoFrame = frameAi && Boolean(manifest.repoMode);
  const repoVideo = manifest.githubTrendingEditorial && manifest.renderer?.repoCard && !repoTour && !repoFrame;
  const hasFrameDeps = Boolean(manifest.assetTemplate || manifest.assetTemplates?.length);
  if (!manifest.outputs.includes('script') || !manifest.outputs.includes('metadata')
      || (hasVideo !== Boolean(manifest.renderer))
      || (hasVideo && manifest.outputSchema !== (repoVideo ? 'slide-plan/v1' : rendererSchema[manifest.renderer.composition]))
      || (['tour-plan/v1', 'ads-plan/v1'].includes(manifest.outputSchema) && (!hasVideo || (!manifest.assetsDir && !tourTheme)))
      || (manifest.outputSchema === 'frame-plan/v1' && (!hasVideo || (!manifest.assetsDir && !hasFrameDeps && !manifest.frameLibrary && !frameAi)))
      || (frameAi && (manifest.outputSchema !== 'frame-plan/v1' || manifest.renderer?.composition !== 'frame'
        || !frameAiPromptsValid || hasFrameDeps || tourTheme || (manifest.examples?.length && !manifest.frameLibrary)))
      || (manifest.frameLibrary && (manifest.outputSchema !== 'frame-plan/v1' || hasFrameDeps || manifest.renderer?.chibi))
      || (manifest.renderer?.frame && manifest.renderer.composition !== 'frame')
      || (manifest.renderer?.repoCard && (!manifest.assetsDir || manifest.renderer.composition === 'ads-video'
        || (!repoVideo && !repoTour && !repoFrame && (manifest.renderer.composition !== 'editorial-slides' || manifest.renderer.chibi))))
      || (manifest.githubTrendingEditorial && ((!repoVideo && !slideStyle && !repoTour && !repoFrame) || !manifest.inputs.includes('url')))
      || ((manifest.repoMode || manifest.repoPrompts) && !tourTheme && !frameAi)
      || (repoFrame && manifest.repoPrompts?.length !== 2)
      || (slideStyle && (manifest.renderer?.composition !== 'editorial-slides' || manifest.renderer.chibi || manifest.renderer.repoCard))
      || (tourTheme && (manifest.outputSchema !== 'tour-plan/v1' || manifest.renderer?.composition !== 'html-tour'
        || (manifest.assetsDir && !repoTour && !manifest.renderer?.chibi) || manifest.examples?.length))
      || (hasFrameDeps && manifest.outputSchema !== 'frame-plan/v1')
      || ((manifest.promptFormat || manifest.stylePrompt) && (manifest.outputSchema !== 'slide-plan/v1'
        || manifest.renderer?.composition !== 'editorial-slides' || manifest.renderer.chibi))
      || (manifest.stylePrompt && manifest.promptFormat !== 'legacy-slides')) {
    throw new Error(`${file}/outputs or /renderer is incompatible with ${manifest.outputSchema}`);
  }
  if (manifest.renderer?.chibi && !manifest.assetsDir && !hasFrameDeps) {
    throw new Error(`${file}/renderer/chibi requires an assetsDir`);
  }
  return { root, manifest, raw };
}

function localPackPath(root, path) {
  if (isAbsolute(path) || path.split(/[\\/]/).includes('..') || path.includes('\\')) {
    throw new Error(`Template path must be relative to its pack: ${path}`);
  }
  return containedPath(root, path);
}

function declaredFrameDeps(manifest) {
  const deps = [];
  if (manifest.assetTemplate) deps.push(manifest.assetTemplate);
  for (const id of manifest.assetTemplates ?? []) {
    if (!deps.includes(id)) deps.push(id);
  }
  return deps;
}

async function locateFrameDep(depId, snapshotRoot, searchRoots) {
  // 1. Check self-contained run snapshot `.deps/<depId>` first.
  const embedded = await containedPath(snapshotRoot, `.deps/${depId}`).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (embedded && (await stat(embedded)).isDirectory()) {
    const entry = await manifestAt(embedded);
    if (entry.manifest.id !== depId) throw new Error(`Frame dependency manifest ID mismatch: expected ${depId}, got ${entry.manifest.id}`);
    return entry;
  }

  // 2. Search sibling directory, configured templateDirs, and built-in templates.
  const seen = new Set();
  for (const candidate of searchRoots) {
    if (!candidate) continue;
    const base = await realpath(candidate).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!base || seen.has(base)) continue;
    seen.add(base);
    const depPath = await containedPath(base, depId).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!depPath || !(await stat(depPath)).isDirectory()) continue;
    const entry = await manifestAt(depPath);
    if (entry.manifest.id !== depId) throw new Error(`Frame dependency manifest ID mismatch: expected ${depId}, got ${entry.manifest.id}`);
    return entry;
  }

  throw new Error(`Missing Frame dependency pack: ${depId}`);
}

export async function resolveTemplate(path, { templateRoots = [], snapshotOnly = false } = {}) {
  const { root, manifest, raw } = await manifestAt(path);
  const files = new Map([['template.yaml', Buffer.from(raw)]]);
  let bytes = files.get('template.yaml').length;
  async function addAt(packRoot, relPath, snapshotKey, limit) {
    const file = await localPackPath(packRoot, relPath);
    const data = await readBounded(file, limit);
    if (!files.has(snapshotKey)) {
      bytes += data.length;
      if (bytes > PACK_LIMIT || files.size >= 264) throw new Error('Template pack exceeds snapshot limit');
      files.set(snapshotKey, data);
    }
    return data;
  }
  async function add(relPath, limit) {
    const key = relative(root, resolve(root, relPath));
    return (await addAt(root, relPath, key, limit)).toString('utf8');
  }

  const assetIds = new Set();
  const assets = {};
  const assetOwners = {};
  const virtualFiles = new Map();
  const declaredAssetPaths = new Map();

  async function visitPackAssets(packRoot, dir, ownerId, keyPrefix, allowOverride) {
    const localIds = new Set();
    const assetRoot = resolve(packRoot, dir);
    async function visit(currentDir, ancestors = new Set()) {
      const current = await localPackPath(packRoot, currentDir);
      if (ancestors.has(current) || ancestors.size >= 12) {
        throw new Error(`Template asset directory has a cycle or is too deep: ${currentDir}`);
      }
      const next = new Set([...ancestors, current]);
      for (const entry of (await readdir(current)).sort()) {
        const rel = `${currentDir}/${entry}`;
        const target = await localPackPath(packRoot, rel);
        if ((await stat(target)).isDirectory()) {
          await visit(rel, next);
          continue;
        }
        const extension = extname(rel).toLowerCase();
        const id = basename(rel, extname(rel));
        if (!/^\.[a-z0-9]+$/.test(extension) || !/^[a-z][a-z0-9-]{0,63}$/.test(id) || localIds.has(id)) {
          throw new Error(`Invalid or duplicate template asset ID: ${rel}`);
        }
        if (!allowOverride && assetIds.has(id)) {
          throw new Error(`Invalid or duplicate template asset ID: ${rel}`);
        }
        localIds.add(id);
        const assetPath = resolve(packRoot, rel);
        const normalizedRel = relative(packRoot, assetPath);
        const snapshotKey = keyPrefix ? `${keyPrefix}/${normalizedRel}` : normalizedRel;
        const data = await addAt(packRoot, rel, snapshotKey, ASSET_LIMIT);
        // Overlay by path within each pack's asset root while retaining the physical snapshot key.
        const logicalPath = relative(assetRoot, assetPath).split(sep).join('/');
        if (!virtualFiles.has(logicalPath)) {
          virtualFiles.set(logicalPath, { key: snapshotKey, data, owner: ownerId });
        }
        const declaredPath = normalizedRel.split(sep).join('/');
        if (!declaredAssetPaths.has(declaredPath)) declaredAssetPaths.set(declaredPath, logicalPath);
        if (!assetIds.has(id)) {
          assetIds.add(id);
          assets[id] = snapshotKey;
          assetOwners[id] = ownerId;
        }
      }
    }
    await visit(dir);
  }

  if (manifest.assetsDir) {
    await visitPackAssets(root, manifest.assetsDir, manifest.id, '', false);
  }

  // Resolve Frame dependency packs in declared priority order (own pack assets win).
  const resolvedDeps = [];
  if (manifest.outputSchema === 'frame-plan/v1') {
    const searchRoots = snapshotOnly ? [] : [dirname(root), ...templateRoots, builtInTemplates];
    const visitedDeps = new Set();
    async function loadDeps(parentManifest, stack) {
      for (const depId of declaredFrameDeps(parentManifest)) {
        if (stack.includes(depId)) {
          throw new Error(`Circular Frame pack dependency: ${[...stack, depId].join(' -> ')}`);
        }
        if (stack.length >= 12) {
          throw new Error(`Frame pack dependency depth exceeded: ${[...stack, depId].join(' -> ')}`);
        }
        if (visitedDeps.has(depId)) continue;
        const dep = await locateFrameDep(depId, root, searchRoots);
        if (dep.manifest.outputSchema !== 'frame-plan/v1') {
          throw new Error(`Frame dependency pack ${depId} must use frame-plan/v1`);
        }
        visitedDeps.add(depId);
        const prefix = `.deps/${depId}`;
        await addAt(dep.root, 'template.yaml', `${prefix}/template.yaml`, 128_000);
        if (dep.manifest.assetsDir) {
          await visitPackAssets(dep.root, dep.manifest.assetsDir, depId, prefix, true);
        }
        resolvedDeps.push(dep);
        await loadDeps(dep.manifest, [...stack, depId]);
      }
    }
    await loadDeps(manifest, [manifest.id]);
  }

  const chibi = manifest.renderer?.chibi;
  const repoCard = manifest.renderer?.repoCard;
  if (repoCard) {
    for (const [key, extension] of [['backgroundAssetId', '.jpg'], ['avatarAssetId', '.webp'], ['outroAssetId', '.mp4']]) {
      const asset = assets[repoCard[key]];
      if (!asset || extname(asset).toLowerCase() !== extension || !files.get(asset)?.length) {
        throw new Error(`${path}/renderer/repoCard/${key} requires a ${extension} asset`);
      }
    }
  }
  if (chibi) {
    const poseEntries = Object.entries(chibi).filter(([, id]) => typeof id === 'string');
    const poseIds = poseEntries.map(([, id]) => id);
    if (new Set(poseIds).size !== poseIds.length) {
      throw new Error(`${path}/renderer/chibi requires distinct pose assets`);
    }
    for (const [pose, id] of poseEntries) {
      const asset = assets[id];
      if (!assetIds.has(id) || !['.png', '.webp'].includes(extname(asset).toLowerCase()) || !files.get(asset)?.length) {
        throw new Error(`${path}/renderer/chibi/${pose} requires a PNG or WebP asset: ${id}`);
      }
    }
  }
  const prompt = await add(manifest.prompt, 128_000);
  if (!prompt.trim()) throw new Error(`${path}/${manifest.prompt} is empty`);
  // Generated Tours carry the legacy page and camera prompts next to the script prompt.
  const tourPrompts = {};
  for (const key of ['pagePrompt', 'cameraPrompt']) {
    if (!manifest[key]) continue;
    if (!manifest.tourTheme) throw new Error(`${path}/${key} requires tourTheme`);
    tourPrompts[key] = await add(manifest[key], 128_000);
    if (!tourPrompts[key].trim()) throw new Error(`${path}/${manifest[key]} is empty`);
  }
  const unknownMarkers = unknownPromptMarkers(tourPrompts.pagePrompt ?? '');
  if (unknownMarkers.length) {
    throw new Error(`${path}/${manifest.pagePrompt} has an unknown style marker: ${unknownMarkers.map((name) => `{{style:${name}}}`).join(', ')}`);
  }
  // Slide templates in the legacy prompt format may add a style override (legacy stickman-to-slides.md).
  if (manifest.stylePrompt) {
    tourPrompts.stylePrompt = await add(manifest.stylePrompt, 128_000);
    if (!tourPrompts.stylePrompt.trim()) throw new Error(`${path}/${manifest.stylePrompt} is empty`);
  }
  if (manifest.repoPrompts) {
    tourPrompts.repoPrompts = [];
    for (const name of manifest.repoPrompts) {
      const text = await add(name, 64_000);
      if (!text.trim()) throw new Error(`${path}/${name} is empty`);
      tourPrompts.repoPrompts.push(text);
    }
  }
  let frameLibrary;
  if (manifest.frameLibrary) {
    async function visitLibrary(dir, depth = 0) {
      if (depth > 8) throw new Error('Frame library directory exceeds depth limit');
      const current = await localPackPath(root, dir);
      for (const item of (await readdir(current, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const file = `${dir}/${item.name}`;
        if (item.isDirectory()) await visitLibrary(file, depth + 1);
        else if (item.isFile()) await addAt(root, file, file, ASSET_LIMIT);
        else throw new Error(`Invalid Frame library resource: ${file}`);
      }
    }
    await visitLibrary(manifest.frameLibrary);
    frameLibrary = prepareFrameLibrary(manifest, files);
    assetIds.add('layout');
    assets.layout = `${manifest.frameLibrary}/${frameLibrary.entry}`;
    for (const name of ['warm-pad', 'sfx-whoosh-1', 'sfx-whoosh-2', 'sfx-twinkle']) {
      const key = `${manifest.frameLibrary}/assets/${name}.mp3`;
      if (files.has(key)) {
        assetIds.add(name);
        assets[name] = key;
      }
    }
  }
  // Per-frame AI HTML (frame-ai): the legacy plan and frame prompts and the design template the pages copy.
  let frameAi;
  if (manifest.frameAi) {
    const { prompts, planPrompt, htmlPrompt, design, adFilter } = manifest.frameAi;
    const designRoot = relative(root, resolve(root, design)).split(sep).join('/');
    if (designRoot !== manifest.frameLibrary) {
      async function visitDesign(dir, depth = 0) {
        if (depth > 6) throw new Error('Frame design directory exceeds depth limit');
        for (const item of (await readdir(await localPackPath(root, dir), { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
          const file = `${dir}/${item.name}`;
          if (item.isDirectory()) await visitDesign(file, depth + 1);
          else if (item.isFile()) await addAt(root, file, file, ASSET_LIMIT);
          else throw new Error(`Invalid Frame design resource: ${file}`);
        }
      }
      await visitDesign(designRoot);
    }
    async function loadSharedPrompt(name) {
      const snapKey = `.prompts/${name}`;
      const embedded = await containedPath(root, snapKey).catch((error) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (embedded && await stat(embedded).then((s) => s.isFile(), () => false)) {
        return (await addAt(root, snapKey, snapKey, 128_000)).toString('utf8');
      }
      if (snapshotOnly) throw new Error(`Missing embedded Frame AI prompt in snapshot: ${snapKey}`);
      const sharedRoot = await realpath(resolve(builtInTemplates, 'frame-ai'));
      return (await addAt(sharedRoot, name, snapKey, 128_000)).toString('utf8');
    }
    const loadedPlanPrompt = prompts === 'default'
      ? await loadSharedPrompt('input-to-frames.md')
      : await add(planPrompt, 128_000);
    const loadedHtmlPrompt = prompts === 'default'
      ? await loadSharedPrompt('frame-html.md')
      : await add(htmlPrompt, 128_000);
    const designObj = frameAiDesign(
      { ...manifest, frameAi: { ...manifest.frameAi, design: designRoot } },
      files,
      { frameLibrary },
    );
    frameAi = {
      planPrompt: loadedPlanPrompt,
      htmlPrompt: loadedHtmlPrompt,
      adFilter: Boolean(adFilter ?? designObj.meta.family === 'ads-chibi'),
      design: designObj,
    };
    if (!frameAi.planPrompt.trim() || !frameAi.htmlPrompt.trim()) throw new Error(`${path}/frameAi prompts must not be empty`);
  }
  const tourPages = manifest.outputSchema === 'tour-plan/v1' && !manifest.tourTheme ? prepareTourPack(assets, files) : undefined;
  const framePack = frameLibrary && !frameAi ? {
    pages: new Map([['layout', frameLibrary.html]]),
    config: mergeFrameConfig([manifest.renderer.frame]),
    rulesDigest: sha256(raw),
  } : manifest.outputSchema === 'frame-plan/v1' && !frameAi
    ? prepareFramePack({
      manifest,
      virtualFiles,
      declaredAssetPaths,
      assets,
      assetOwners,
      snapshot: files,
      frameConfig: mergeFrameConfig([
        ...[...resolvedDeps].reverse().map((dep) => dep.manifest.renderer?.frame),
        manifest.renderer?.frame,
      ]),
    })
    : undefined;
  const adsPack = manifest.outputSchema === 'ads-plan/v1' ? prepareAdsPack(manifest, assets, files) : undefined;
  const template = {
    manifest,
    prompt,
    ...tourPrompts,
    examples: [],
    assets,
    assetIds,
    files,
    ...(frameLibrary && { frameLibrary, presentation: { chibi: frameLibrary.presentation.default } }),
    ...(tourPages && { tourPages }),
    ...(framePack && { framePack, assetOwners, dependencies: resolvedDeps.map((dep) => dep.manifest.id) }),
    ...(adsPack && { adsPack }),
    ...(frameAi && { frameAi }),
  };
  if (manifest.renderer?.composition === 'frame') {
    assertDeclaredOverlayLayout({
      manifest, presenter: frameAi?.design.presenter ?? frameLibrary?.presenter,
      config: framePack?.config ?? mergeFrameConfig([manifest.renderer.frame]),
    }, path);
  }
  for (const example of manifest.examples ?? []) {
    const rawExample = await add(example, 240_000);
    try {
      const parsed = JSON.parse(rawExample);
      if (frameLibrary && frameAi) {
        validatePlan(manifest.outputSchema, parsed, template.assetIds, `${path}/${example}`);
        validateFrameLibraryPlan(template, parsed, `${path}/${example}`);
        template.examples.push(parsed);
      } else {
        template.examples.push(validateTemplatePlan(template, parsed, `${path}/${example}`));
      }
    } catch (error) {
      throw new Error(`${example}: ${error.message}`);
    }
  }
  const hashes = Object.fromEntries([...files.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([name, data]) => [name, sha256(data)]));
  return { ...template, hashes, hash: sha256(JSON.stringify(hashes)) };
}

export function validateTemplatePlan(template, plan, location) {
  const { outputSchema, renderer } = template.manifest;
  if (outputSchema === 'ads-plan/v1') {
    try {
      validatePlan(outputSchema, plan, template.assetIds, location);
    } catch (error) {
      if (error instanceof CliError) throw error;
      const isAsset = /absent from template assets/.test(error.message);
      throw new CliError(isAsset ? 'invalid_asset' : 'invalid_plan', error.message, {
        exitCode: 2,
        retryable: false,
        details: { stage: 'preflight', reason: isAsset ? 'asset_outside_snapshot' : 'schema_invalid' },
      });
    }
    resolveAdsPlan(plan, template, location);
    return plan;
  }
  // A frame-ai scene is drawn by the page generated for it, not by a template asset.
  const pageIds = template.frameAi ? new Set([...template.assetIds, ...(template.frameAi.pages?.keys() ?? [])]) : template.assetIds;
  validatePlan(outputSchema, plan, pageIds, location);
  if (outputSchema === 'slide-plan/v1' && Boolean(plan.flow) !== Boolean(renderer?.chibi && !renderer.repoCard)) {
    throw new Error(`${location}/flow and template renderer/chibi must be used together`);
  }
  if (outputSchema === 'slide-plan/v1') {
    // A presenter highlight names a data-slide-el of its own scene (src/services/slide-targets.mjs).
    for (const [index, { chibi, layout }] of plan.scenes.entries()) {
      const targetId = chibi?.highlight?.targetId;
      if (targetId && !slideTargetIds(layout).includes(targetId)) {
        throw new Error(`${location}/scenes/${index}/chibi/highlight/targetId ${targetId} is not an element of this ${layout.kind} scene`);
      }
    }
    if (renderer?.repoCard && plan.scenes.some(({ layout }) => !['repo', 'title', 'bullets', 'image', 'workflow', 'code'].includes(layout.kind))) {
      throw new Error(`${location}/scenes uses layouts outside the Repo Card template`);
    }
    if (renderer?.repoCard && plan.scenes[0].layout.kind !== 'repo') {
      throw new Error(`${location}/scenes/0 must be the repository opening for Repo Card`);
    }
    const { slideStyle } = template.manifest;
    if (slideStyle) {
      const allowed = slideLayouts[slideStyle];
      if (plan.scenes.some(({ layout }, index) => !allowed.includes(layout.kind)
          && !(index === 0 && layout.kind === 'repo' && template.manifest.githubTrendingEditorial))) {
        throw new Error(`${location}/scenes has a layout outside ${slideStyle}`);
      }
      if (slideStyle === 'algorithm' && (!plan.scenes.some(({ layout }) => ['workflow', 'sketch', 'stickman'].includes(layout.kind))
        || !plan.scenes.some(({ layout }) => ['code', 'terminal'].includes(layout.kind)))) {
        throw new Error(`${location}/scenes requires an algorithm walkthrough and a code or terminal example`);
      }
    }
    if (!slideStyle && !renderer?.repoCard && plan.scenes.some(({ layout }) => ['repo', 'workflow', 'code', ...slideLayouts['mixed-a'].slice(5)].includes(layout.kind))) {
      throw new Error(`${location}/scenes uses layouts that require a Repo Card template`);
    }
  }
  if (template.tourPages) resolveTourScenes(plan, template, location);
  if (template.frameLibrary && !template.frameAi) validateFrameLibraryPlan(template, plan, location);
  else if (outputSchema === 'frame-plan/v1' && plan.scenes.some(({ data }) => data !== undefined)) {
    throw new Error(`${location}/scenes/data requires a Frame library template`);
  }
  if (template.framePack) resolveFrameScenes(plan, template, location);
  if (template.frameAi) validateFrameAiPlan(template, plan, location);
  return plan;
}

// --- legacy slide prompt rules (prompts/script-to-slides.md "Output rules") ---

const words = (text) => String(text ?? '').trim().split(/\s+/u).filter(Boolean).length;
// Measurement units that legacy treats as one display token with their number ("9.9 MB", "48.7 ms", "99.9%").
const UNIT = '(?:%|‰|×|x|ms|µs|ns|s|sec|min|h|KB|MB|GB|TB|PB|kB|Kb|Mb|Gb|KiB|MiB|GiB|TiB|k|K|M|B|px|fps|Hz|kHz|MHz|GHz|°C|°F|USD|VND|đ)';
const LEADING_UNIT = new RegExp(`^\\s*${UNIT}(?![\\p{L}\\p{N}])`, 'u');
const SPLIT_INSIDE = new RegExp(`\\d\\s*\\n\\s*${UNIT}(?![\\p{L}\\p{N}])`, 'u');
const TRAILING_NUMBER = /\d(?:[.,]\d+)?\s*$/u;
const legacyType = (kind) => (kind === 'repo' ? 'title' : kind);

/** Visible text of a layout, in reading order. */
function layoutTexts(layout) {
  const text = (value) => (typeof value === 'string' ? value : value?.text);
  switch (layout.kind) {
    case 'bullets': return [layout.heading, ...layout.items.map(text)];
    case 'workflow': return [layout.heading, ...layout.steps.flatMap(({ title, detail }) => [title, detail])];
    case 'timeline': return [layout.heading, ...layout.items.flatMap(({ time, label, sub }) => [time, label, sub])];
    case 'comparison': return [layout.heading, layout.left.title, ...layout.left.points, layout.right.title, ...layout.right.points];
    case 'quiz': return [layout.heading, ...layout.options.map(text)];
    case 'stat': return [layout.tag, layout.label, layout.sub];
    case 'chart': return [layout.heading, ...layout.items.map(({ label }) => label)];
    default: return [layout.heading, layout.subheading];
  }
}

/**
 * The per-slide rules of the legacy slide prompts: `minSlides` to 12 slides, headings
 * of at most 9 words, at most 5 bullets of at most 12 words, never 3 consecutive
 * slides of one type, `punch` on at most a third of the slides, and a number
 * kept on one line with its unit. Returns one Vietnamese line per broken rule.
 */
export function slideContentViolations(plan, { minSlides = 4 } = {}) {
  const { scenes } = plan;
  const issues = [];
  const at = (index) => `cảnh ${index + 1} (${scenes[index].id})`;
  if (scenes.length < minSlides || scenes.length > 12) {
    issues.push(`Kịch bản có ${scenes.length} slide. Luật: từ ${minSlides} đến 12 slide.`);
  }
  for (const [index, { layout }] of scenes.entries()) {
    if (layout.heading && words(layout.heading) > 9) {
      issues.push(`${at(index)}: tiêu đề "${layout.heading}" có ${words(layout.heading)} từ. Luật: tiêu đề tối đa 9 từ.`);
    }
    if (layout.kind === 'bullets') {
      if (layout.items.length > 5) issues.push(`${at(index)}: có ${layout.items.length} bullet. Luật: tối đa 5 bullet.`);
      for (const item of layout.items) {
        const text = typeof item === 'string' ? item : item.text;
        if (words(text) > 12) issues.push(`${at(index)}: bullet "${text}" có ${words(text)} từ. Luật: bullet tối đa 12 từ.`);
      }
    }
    const texts = layoutTexts(layout).filter(Boolean);
    const split = texts.some((text) => SPLIT_INSIDE.test(text))
      || texts.some((text, position) => position > 0 && TRAILING_NUMBER.test(texts[position - 1]) && LEADING_UNIT.test(text))
      || (layout.kind === 'stat' && !layout.unit && [layout.label, layout.sub].some((text) => text && LEADING_UNIT.test(text)));
    if (split) issues.push(`${at(index)}: số và đơn vị nằm trên hai dòng. Luật: giữ số và đơn vị đo thành một cụm trên cùng một dòng (ví dụ 9.9 MB), phần mô tả để ở nhãn riêng.`);
  }
  // One line per run of three or more slides of the same legacy type.
  for (let start = 0; start < scenes.length;) {
    const kind = legacyType(scenes[start].layout.kind);
    let end = start;
    while (end + 1 < scenes.length && legacyType(scenes[end + 1].layout.kind) === kind) end++;
    if (end - start >= 2) {
      const numbers = Array.from({ length: end - start + 1 }, (_, offset) => start + offset + 1).join(', ');
      issues.push(`Cảnh ${numbers} cùng loại ${kind}. Luật: không dùng 3 slide liên tiếp cùng loại.`);
    }
    start = end + 1;
  }
  const punch = scenes.filter(({ motion }) => motion === 'punch').length;
  if (punch * 3 > scenes.length) issues.push(`Có ${punch}/${scenes.length} slide motion punch. Luật: punch tối đa một phần ba số slide.`);
  return issues;
}

function presentationModes(manifest, library) {
  if (library) return library.presentation;
  const enabled = Boolean(manifest.renderer?.chibi);
  const optional = enabled && (manifest.renderer.composition === 'frame' || manifest.githubTrendingEditorial);
  const defaultChibi = enabled && !(manifest.githubTrendingEditorial && manifest.renderer.composition === 'editorial-slides');
  return { modes: optional ? [false, true] : [enabled], default: defaultChibi };
}

async function listedOverlayLayout(path, manifest, pack, modes, { paths }) {
  if (manifest.renderer?.composition !== 'frame') return undefined;
  let presenter = pack?.presenter;
  let config = mergeFrameConfig([manifest.renderer.frame]);
  // A pack that lacks a file it needs cannot be used, so it gets no positions; the list itself still works.
  if (declaredFrameDeps(manifest).length) {
    const template = await resolveTemplate(path, { templateRoots: paths.templateDirs }).catch(() => null);
    if (!template) return undefined;
    config = template.framePack.config;
  } else if (manifest.frameAi && !pack) {
    const meta = await localPackPath(path, `${manifest.frameAi.design}/template.json`)
      .then((file) => readBounded(file, 128_000)).then(JSON.parse).catch(() => null);
    if (!meta) return undefined;
    presenter = framePresenter(meta);
  }
  return overlayDetails({ manifest, presenter, config, modes });
}

export async function listTemplates(config, { details = false } = {}) {
  const entries = new Map();
  const roots = new Set();
  const library = resolve(builtInTemplates, 'frame-library');
  for (const candidate of [builtInTemplates, ...config.paths.templateDirs, library]) {
    const root = await realpath(candidate).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!root || roots.has(root)) continue;
    roots.add(root);
    for (const item of await readdir(root, { withFileTypes: true })) {
      if (!item.isDirectory() && !item.isSymbolicLink()) continue;
      const path = await containedPath(root, item.name);
      if (!(await stat(path)).isDirectory()) continue;
      let entry;
      try {
        entry = await manifestAt(path);
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      const { id, version } = entry.manifest;
      const key = `${id}@${version}`;
      if (entries.has(key) && root === library) continue;
      if (entries.has(key)) throw new Error(`Duplicate template ${key} in configured roots`);
      if (!details) {
        entries.set(key, { id, version, path });
        continue;
      }
      const { inputs, languages, renderer, frameLibrary, title, slideStyle, tourTheme, bestFor = [] } = entry.manifest;
      const pack = frameLibrary
        ? JSON.parse(await readBounded(await localPackPath(path, `${frameLibrary}/pack.json`), 128_000)) : null;
      if (pack) pack.presentation = framePresentation(pack, id);
      const libraryMeta = pack && root === library ? JSON.parse(await readBounded(
        await localPackPath(path, `${frameLibrary}/template.json`), 128_000)) : null;
      const displayTitle = title ?? libraryMeta?.name;
      const presentation = presentationModes(entry.manifest, pack);
      // As in listedOverlayLayout: a pack whose prompt cannot be read has no style surface, and the list still works.
      const pagePrompt = entry.manifest.pagePrompt && await localPackPath(path, entry.manifest.pagePrompt)
        .then((file) => readBounded(file, 128_000)).then(String).catch(() => undefined);
      const overlayLayout = await listedOverlayLayout(path, entry.manifest, pack, presentation.modes, config);
      entries.set(key, { id, version, inputs, languages, bestFor, composition: renderer?.composition ?? null, chibi: presentation,
        ...(displayTitle && { title: displayTitle }), ...(slideStyle && { slideStyle }), ...(tourTheme && { tourTheme }),
        ...(pack && { frameLibraryGroup: pack.presenter ?? 'standard' }),
        ...(libraryMeta && { framePreview: true }),
        ...(overlayLayout && { overlayLayout }),
        ...(renderer && { brand: brandSupport(entry.manifest) }),
        styleSurface: templateStyleSurface(entry.manifest, pagePrompt),
        ...(presentation.modes.includes(true) && (renderer?.chibi || renderer?.composition === 'frame') && { customChibi: true }),
        ...(supportsTrendingEditorial({ manifest: entry.manifest, frameLibrary: pack }) && { githubTrendingEditorial: true }) });
    }
  }
  return [...entries.values()].sort((a, b) => a.id.localeCompare(b.id) || a.version.localeCompare(b.version));
}

export function assertTemplateCapability(template, config, { requireVideo = false } = {}) {
  const capabilities = config?.capabilities ?? {};
  const id = template.manifest.id;
  const rendererKind = template.manifest.renderer?.kind ?? null;
  const composition = template.manifest.renderer?.composition;

  if (Array.isArray(capabilities.disabledTemplates) && capabilities.disabledTemplates.includes(id)) {
    throw new CliError('capability_unavailable', `Template ${id} is disabled`, {
      exitCode: 3,
      retryable: false,
      details: { template: id, reason: 'template_disabled' },
    });
  }
  if (Array.isArray(capabilities.enabledTemplates) && !capabilities.enabledTemplates.includes(id)) {
    throw new CliError('capability_unavailable', `Template ${id} is not enabled`, {
      exitCode: 3,
      retryable: false,
      details: { template: id, reason: 'template_disabled' },
    });
  }
  if (requireVideo && !rendererKind) {
    throw new CliError('capability_unavailable', 'Template does not support video', {
      exitCode: 3,
      retryable: false,
      details: { template: id, reason: 'renderer_unavailable' },
    });
  }
  if (rendererKind) {
    if (Array.isArray(capabilities.disabledRenderers)
        && (capabilities.disabledRenderers.includes(rendererKind) || capabilities.disabledRenderers.includes(composition))) {
      throw new CliError('capability_unavailable', `Renderer ${rendererKind} is disabled for template ${id}`, {
        exitCode: 3,
        retryable: false,
        details: { template: id, renderer: rendererKind, reason: 'renderer_disabled' },
      });
    }
    if (Array.isArray(capabilities.enabledRenderers)
        && !capabilities.enabledRenderers.includes(rendererKind) && !capabilities.enabledRenderers.includes(composition)) {
      throw new CliError('capability_unavailable', `Renderer ${rendererKind} is not enabled for template ${id}`, {
        exitCode: 3,
        retryable: false,
        details: { template: id, renderer: rendererKind, reason: 'renderer_disabled' },
      });
    }
  }
  return template;
}

export async function checkTemplateCapability(templateSpec, config, { requireVideo = false, presentation, onTemplate } = {}) {
  if (!templateSpec || typeof templateSpec !== 'string') {
    return { available: false, reason: 'template_not_specified', template: null, renderer: null };
  }
  try {
    const template = await selectTemplate({ template: templateSpec, presentation }, config);
    onTemplate?.(template);
    assertTemplateCapability(template, config, { requireVideo });
    const reservationPresentation = dedupPresentation(template, true);
    return {
      available: true,
      reason: null,
      template: template.manifest.id,
      version: template.manifest.version,
      renderer: template.manifest.renderer?.kind ?? null,
      ...(supportsTrendingEditorial(template) && { githubTrendingEditorial: true }),
      ...(reservationPresentation && { dedupPresentation: reservationPresentation }),
      ...(template.frameLibrary && {
        presentation: template.presentation, chibiModes: template.frameLibrary.presentation.modes,
      }),
    };
  } catch (error) {
    return {
      available: false,
      reason: error?.details?.reason ?? 'capability_unavailable',
      code: error?.code ?? 'capability_unavailable',
      message: error?.message ?? 'Template capability unavailable',
      template: templateSpec,
      renderer: error?.details?.renderer ?? null,
    };
  }
}

export function dedupPresentation(template, editorial) {
  const presenter = template.frameLibrary?.presenter;
  const separate = presenter === 'compare'
    || (template.presentation?.chibi === false && (presenter === 'ads' || (template.nativeChibiDisabled && !editorial)));
  return separate ? template.presentation : undefined;
}

export function selectPresentation(template, request) {
  if (request === undefined) request = {};
  if (!request || typeof request !== 'object' || Array.isArray(request)
      || Object.keys(request).some((key) => key !== 'chibi')
      || (Object.hasOwn(request, 'chibi') && typeof request.chibi !== 'boolean')) {
    throw new Error('presentation accepts a boolean chibi option');
  }
  const { modes: possible, default: defaultChibi } = presentationModes(template.manifest, template.frameLibrary);
  const chibi = request.chibi ?? template.presentation?.chibi
    ?? (possible.length > 1 && !defaultChibi ? defaultChibi : undefined);
  if (chibi === undefined) return template;
  if (chibi && template.frameLibrary && typeof template.frameLibrary.presenterZone !== 'object') {
    throw new CliError('chibi_unsupported_for_pack',
      `Frame library pack ${template.manifest.id} declares no presenter zone, so Chibi is unavailable for it`, {
        exitCode: 3, retryable: false,
        details: { template: template.manifest.id, reason: 'chibi_unsupported_for_pack' },
      });
  }
  if (!possible.includes(chibi)) {
    throw new CliError('capability_unavailable',
      `Template ${template.manifest.id} does not support presentation.chibi=${chibi}`, {
        exitCode: 3, retryable: false,
        details: { template: template.manifest.id, reason: 'presentation_unsupported' },
      });
  }
  const hideNative = !chibi && Boolean(template.manifest.renderer?.chibi)
    && (template.manifest.renderer.composition === 'frame' || template.manifest.githubTrendingEditorial);
  const examples = !chibi && (hideNative || template.frameLibrary?.presenter === 'compare')
    ? template.examples.map((example) => ({
      ...example, scenes: example.scenes.map(({ chibi, ...scene }) => scene),
    }))
    : template.examples;
  const presentation = { chibi };
  let manifest = template.manifest;
  if (hideNative) {
    const { chibi: _poses, ...renderer } = manifest.renderer;
    manifest = { ...manifest, renderer };
  }
  return { ...template, manifest, examples, presentation,
    ...(hideNative && manifest.renderer.composition === 'frame' && { nativeChibiDisabled: true }),
    hash: sha256(JSON.stringify([template.hash, presentation])) };
}

export async function selectTemplate(request, config) {
  let template;
  const templateRoots = config?.paths?.templateDirs ?? [];
  if (request.templatePath) {
    template = await resolveTemplate(resolve(config.cwd, request.templatePath), { templateRoots });
  } else {
    const entries = await listTemplates(config);
    const matches = entries.filter(({ id, version }) => request.template === id || request.template === `${id}@${version}`);
    if (!matches.length) {
      throw new CliError('capability_unavailable', `Unknown template ${request.template}`, {
        exitCode: 3,
        retryable: false,
        details: { template: request.template, reason: 'template_not_installed' },
      });
    }
    if (matches.length > 1) throw new Error(`Select ${request.template}@version because multiple versions exist`);
    template = await resolveTemplate(matches[0].path, { templateRoots });
  }
  return selectPresentation(assertTemplateCapability(template, config), request.presentation);
}
