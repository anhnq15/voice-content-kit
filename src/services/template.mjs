import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { validate, validatePlan } from '../contracts/index.mjs';
import { CliError } from './cli-v1.mjs';
import { containedPath, readBounded, sha256 } from './files.mjs';
import { prepareAdsPack, resolveAdsPlan } from './media/ads-pack.mjs';
import { prepareTourPack, resolveTourScenes } from './media/tour-pack.mjs';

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
    'ads-video': 'ads-plan/v1',
  };
  if (!manifest.outputs.includes('script') || !manifest.outputs.includes('metadata')
      || (hasVideo !== Boolean(manifest.renderer)) || (hasVideo && manifest.outputSchema !== rendererSchema[manifest.renderer.composition])
      || ((manifest.outputSchema === 'tour-plan/v1' || manifest.outputSchema === 'ads-plan/v1') && (!hasVideo || !manifest.assetsDir))) {
    throw new Error(`${file}/outputs or /renderer is incompatible with ${manifest.outputSchema}`);
  }
  if (manifest.renderer?.chibi && !manifest.assetsDir) {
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

export async function resolveTemplate(path) {
  const { root, manifest, raw } = await manifestAt(path);
  const files = new Map([['template.yaml', Buffer.from(raw)]]);
  let bytes = files.get('template.yaml').length;
  async function add(path, limit) {
    const file = await localPackPath(root, path);
    const data = await readBounded(file, limit);
    bytes += data.length;
    if (bytes > PACK_LIMIT || files.size >= 264) throw new Error('Template pack exceeds snapshot limit');
    files.set(relative(root, resolve(root, path)), data);
    return data.toString('utf8');
  }

  const assetIds = new Set();
  const assets = {};
  async function visit(dir, ancestors = new Set()) {
    const current = await localPackPath(root, dir);
    if (ancestors.has(current) || ancestors.size >= 12) throw new Error(`Template asset directory has a cycle or is too deep: ${dir}`);
    const next = new Set([...ancestors, current]);
    for (const entry of await readdir(current)) {
      const path = `${dir}/${entry}`;
      const target = await localPackPath(root, path);
      if ((await stat(target)).isDirectory()) {
        await visit(path, next);
        continue;
      }
      const extension = extname(path).toLowerCase();
      const id = basename(path, extname(path));
      if (!/^\.[a-z0-9]+$/.test(extension) || !/^[a-z][a-z0-9-]{0,63}$/.test(id) || assetIds.has(id)) {
        throw new Error(`Invalid or duplicate template asset ID: ${path}`);
      }
      assetIds.add(id);
      assets[id] = relative(root, resolve(root, path));
      await add(path, ASSET_LIMIT);
    }
  }
  if (manifest.assetsDir) await visit(manifest.assetsDir);
  const chibi = manifest.renderer?.chibi;
  if (chibi) {
    if (chibi.neutralAssetId === chibi.pointRightAssetId) {
      throw new Error(`${path}/renderer/chibi requires two distinct pose assets`);
    }
    for (const [pose, id] of Object.entries(chibi)) {
      const asset = assets[id];
      if (!assetIds.has(id) || !['.png', '.webp'].includes(extname(asset).toLowerCase()) || !files.get(asset)?.length) {
        throw new Error(`${path}/renderer/chibi/${pose} requires a PNG or WebP asset: ${id}`);
      }
    }
  }
  const prompt = await add(manifest.prompt, 128_000);
  if (!prompt.trim()) throw new Error(`${path}/${manifest.prompt} is empty`);
  const tourPages = manifest.outputSchema === 'tour-plan/v1' ? prepareTourPack(assets, files) : undefined;
  const adsPack = manifest.outputSchema === 'ads-plan/v1' ? prepareAdsPack(manifest, assets, files) : undefined;
  const template = {
    manifest, prompt, examples: [], assets, assetIds, files,
    ...(tourPages && { tourPages }),
    ...(adsPack && { adsPack }),
  };
  for (const example of manifest.examples ?? []) {
    const rawExample = await add(example, 240_000);
    try {
      template.examples.push(validateTemplatePlan(template, JSON.parse(rawExample), `${path}/${example}`));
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
  validatePlan(outputSchema, plan, template.assetIds, location);
  if (outputSchema === 'slide-plan/v1' && Boolean(plan.flow) !== Boolean(renderer?.chibi)) {
    throw new Error(`${location}/flow and template renderer/chibi must be used together`);
  }
  if (template.tourPages) resolveTourScenes(plan, template, location);
  return plan;
}

export async function listTemplates(config) {
  const entries = new Map();
  const roots = new Set();
  for (const candidate of [builtInTemplates, ...config.paths.templateDirs]) {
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
      if (entries.has(key)) throw new Error(`Duplicate template ${key} in configured roots`);
      entries.set(key, { id, version, path });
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

export async function checkTemplateCapability(templateSpec, config, { requireVideo = false } = {}) {
  if (!templateSpec || typeof templateSpec !== 'string') {
    return { available: false, reason: 'template_not_specified', template: null, renderer: null };
  }
  try {
    const template = await selectTemplate({ template: templateSpec }, config);
    assertTemplateCapability(template, config, { requireVideo });
    return {
      available: true,
      reason: null,
      template: template.manifest.id,
      version: template.manifest.version,
      renderer: template.manifest.renderer?.kind ?? null,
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

export async function selectTemplate(request, config) {
  let template;
  if (request.templatePath) {
    template = await resolveTemplate(resolve(config.cwd, request.templatePath));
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
    template = await resolveTemplate(matches[0].path);
  }
  return assertTemplateCapability(template, config);
}
