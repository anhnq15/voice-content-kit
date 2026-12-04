import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { validate, validatePlan } from '../contracts/index.mjs';
import { containedPath, readBounded, sha256 } from './files.mjs';

export const builtInTemplates = fileURLToPath(new URL('../../templates/', import.meta.url));
const ASSET_LIMIT = 8_000_000;
const PACK_LIMIT = 32_000_000;

async function manifestAt(path) {
  const root = await realpath(path);
  const file = await containedPath(root, 'template.yaml');
  const raw = (await readBounded(file, 128_000)).toString('utf8');
  const manifest = validate('template/v1', parse(raw, { maxAliasCount: 0 }), file);
  const hasVideo = manifest.outputs.includes('video');
  if (!manifest.outputs.includes('script') || !manifest.outputs.includes('metadata')
      || (hasVideo !== Boolean(manifest.renderer)) || (hasVideo && manifest.outputSchema !== 'slide-plan/v1')) {
    throw new Error(`${file}/outputs or /renderer is incompatible with ${manifest.outputSchema}`);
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
  const prompt = await add(manifest.prompt, 128_000);
  if (!prompt.trim()) throw new Error(`${path}/${manifest.prompt} is empty`);
  const examples = [];
  for (const example of manifest.examples ?? []) {
    const rawExample = await add(example, 240_000);
    try {
      examples.push(validatePlan(manifest.outputSchema, JSON.parse(rawExample), assetIds, `${path}/${example}`));
    } catch (error) {
      throw new Error(`${example}: ${error.message}`);
    }
  }
  const hashes = Object.fromEntries([...files.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([name, data]) => [name, sha256(data)]));
  return { manifest, prompt, examples, assets, assetIds, files, hashes, hash: sha256(JSON.stringify(hashes)) };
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

export async function selectTemplate(request, config) {
  if (request.templatePath) return resolveTemplate(resolve(config.cwd, request.templatePath));
  const entries = await listTemplates(config);
  const matches = entries.filter(({ id, version }) => request.template === id || request.template === `${id}@${version}`);
  if (!matches.length) throw new Error(`Unknown template ${request.template}`);
  if (matches.length > 1) throw new Error(`Select ${request.template}@version because multiple versions exist`);
  return resolveTemplate(matches[0].path);
}
