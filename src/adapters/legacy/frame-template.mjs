import { readdir, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, posix } from 'node:path';
import { load as parseHtml } from 'cheerio';
import { containedPath, readBounded, sha256 } from '../../services/files.mjs';

const templateId = /^[a-z0-9][a-z0-9-]{0,63}$/;
const assetTypes = new Set(['.avif', '.gif', '.jpg', '.jpeg', '.png', '.webp', '.svg', '.woff', '.woff2',
  '.ttf', '.otf', '.css', '.js', '.mjs', '.json', '.wav', '.mp3', '.webm', '.mp4']);

export async function resolveLegacyFrameTemplate(templateRoot, id, { vendor = {} } = {}) {
  const root = await realpath(templateRoot);
  const files = new Map();
  const manifests = new Map();
  let bytes = 0;
  async function capture(name, pack, path, limit = 8_000_000) {
    if (typeof path !== 'string' || !path || isAbsolute(path) || /\\|(^|\/)(\.\.?)(\/|$)/.test(path)) {
      throw new Error(`Invalid Frame pack path: ${path}`);
    }
    const file = await containedPath(pack, path);
    const data = await readBounded(file, limit);
    bytes += data.length;
    if (files.size >= 264 || bytes > 32_000_000) throw new Error('Frame pack exceeds snapshot limit');
    files.set(name, data);
    return data;
  }

  async function load(packId) {
    if (typeof packId !== 'string' || !templateId.test(packId)) throw new Error('Invalid Frame template ID');
    const pack = await containedPath(root, packId);
    const raw = await capture('.frame/' + packId + '/template.json', pack, 'template.json', 128_000);
    const manifest = JSON.parse(raw);
    if (manifest?.id !== packId) throw new Error(`Frame manifest ID mismatch: ${packId}`);
    manifests.set(packId, manifest);
    return { pack, manifest };
  }

  async function assets(pack, folder, ancestors = new Set()) {
    const dir = await containedPath(pack, folder).catch((error) => {
      if (error.code === 'ENOENT' && folder === 'assets') return null;
      throw error;
    });
    if (!dir) return false;
    if (ancestors.has(dir) || ancestors.size >= 12) throw new Error(`Frame asset tree contains a cycle or is too deep: ${folder}`);
    const next = new Set([...ancestors, dir]);
    for (const name of await readdir(dir)) {
      const path = folder + '/' + name;
      const file = await containedPath(pack, path);
      if ((await stat(file)).isDirectory()) await assets(pack, path, next);
      else {
        if (!assetTypes.has(extname(name).toLowerCase())) throw new Error(`Unsupported Frame template asset: ${path}`);
        await capture(path, pack, path);
      }
    }
    return true;
  }

  async function captureAssets(pack, manifest) {
    if (await assets(pack, 'assets')) return manifest.id;
    if (!manifest.assetTemplate) return null;
    if (manifests.has(manifest.assetTemplate) || manifests.size >= 12) throw new Error('Frame assetTemplate dependency cycle or depth exceeded');
    const parent = await load(manifest.assetTemplate);
    const owner = await captureAssets(parent.pack, parent.manifest);
    if (!owner) throw new Error(`Frame assetTemplate has no assets: ${manifest.assetTemplate}`);
    return owner;
  }

  const { pack, manifest } = await load(id);
  const entry = manifest.entry ?? 'index.html';
  if (typeof entry !== 'string' || extname(entry) !== '.html') throw new Error('Frame entry must be an HTML file');
  const assetTemplate = await captureAssets(pack, manifest);
  const documents = new Set();
  async function captureHtml(path) {
    if (documents.has(path)) return;
    documents.add(path);
    const html = await capture(path, pack, path);
    const $ = parseHtml(html.toString('utf8'));
    let rewritten = false;
    for (const node of $('[data-composition-src], script[src], link[rel="stylesheet"][href]')) {
      const target = $(node);
      const attribute = target.is('[data-composition-src]') ? 'data-composition-src'
        : target.is('script') ? 'src' : 'href';
      const ref = target.attr(attribute);
      if (/^[a-z][a-z0-9+.-]*:|^\//i.test(ref)) {
        const installed = Object.hasOwn(vendor, ref) && vendor[ref];
        if (attribute === 'data-composition-src' || typeof installed !== 'string' ||
            !installed.startsWith('assets/') || !files.has(installed)) {
          throw new Error(`Frame resource requires a bundled asset: ${ref}`);
        }
        target.attr(attribute, posix.relative(posix.dirname(path), installed));
        rewritten = true;
        continue;
      }
      const local = posix.join(posix.dirname(path), ref);
      if (attribute === 'data-composition-src') {
        if (extname(local) !== '.html') throw new Error(`Invalid Frame composition path: ${ref}`);
        await captureHtml(local);
      } else if (!files.has(local)) {
        await capture(local, pack, local);
      }
    }
    if (rewritten) files.set(path, Buffer.from($.html()));
  }
  await captureHtml(entry);
  const hashes = Object.fromEntries([...files].sort(([left], [right]) => left < right ? -1 : 1)
    .map(([name, data]) => [name, sha256(data)]));
  return { manifest, entry, assetTemplate, files, hashes, hash: sha256(JSON.stringify(hashes)),
    endVideo: id === 'frame-ads-chibi' ? null : (manifest.branding?.endVideo ?? 'end-video.mp4') || null };
}
