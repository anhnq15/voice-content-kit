import { mkdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWrite, containedPath, readBounded, sha256 } from '../files.mjs';
import { CliError } from '../cli-v1.mjs';

const allowed = ['neutral', 'point-left', 'point-right'];
const viewKeys = ['front', 'three-quarter-left', 'three-quarter-right', 'left-profile', 'right-profile', 'rear-three-quarter', 'back'];
export const MOTION_CHIBI_RIG = 'chibi-2d-v1';
export const motionChibiParts = [
  'human-head', 'human-head-blink', 'torso', 'pelvis', 'shoe',
  'upper-arm', 'forearm', 'hand-relaxed', 'hand-open', 'thigh', 'shin',
];
const builtInRegistry = fileURLToPath(new URL('../../../templates/chibi-profiles.json', import.meta.url));
const selectorId = /^[a-z0-9][a-z0-9-]{0,79}$/;
const maxBytes = 2 * 1024 * 1024;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function dimensions(bytes, extension) {
  if (extension === 'png' && bytes.length >= 33 && bytes.subarray(0, 8).equals(pngSignature)
      && bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR') {
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  if (extension !== 'webp' || bytes.length < 30 || bytes.toString('ascii', 0, 4) !== 'RIFF'
      || bytes.readUInt32LE(4) + 8 !== bytes.length || bytes.toString('ascii', 8, 12) !== 'WEBP') return [];
  const chunk = bytes.toString('ascii', 12, 16);
  if (chunk === 'VP8X' && !(bytes[20] & 2)) return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
  if (chunk === 'VP8L' && bytes[20] === 0x2f) {
    const size = bytes.readUInt32LE(21);
    return [(size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1];
  }
  if (chunk === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) {
    return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
  }
  return [];
}

export const isChibiProfilePath = (selector) => isAbsolute(selector) || /^\.{1,2}[\\/]|\.json$/i.test(selector);

function validName(name) {
  return typeof name === 'string' && name.trim() && name.length <= 80 && !/[\x00-\x1f\x7f]/.test(name);
}

function isImageMap(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every((key) => keys.includes(key) && typeof value[key] === 'string');
}

async function readImages(root, files, keys) {
  const images = {};
  for (const key of keys.filter((name) => Object.hasOwn(files, name))) {
    const file = files[key];
    const extension = extname(file).slice(1);
    if (!['png', 'webp'].includes(extension) || isAbsolute(file)) throw new Error(`Invalid Chibi image path: ${key}`);
    const bytes = await readBounded(await containedPath(root, file), maxBytes);
    const size = dimensions(bytes, extension);
    if (size.length !== 2 || size.some((n) => n < 1 || n > 4096)) {
      throw new Error(`Chibi image ${key} requires a static PNG or WebP up to 4096 pixels per side`);
    }
    images[key] = { extension, bytes, hash: sha256(bytes) };
  }
  return images;
}

const imageHashes = (images) => Object.entries(images).map(([key, { hash }]) => [key, hash]);
const invalid = (error) => new CliError('invalid_arguments', error.message, { exitCode: 2, retryable: false });

export async function readChibiProfile(path) {
  try {
    const root = await realpath(dirname(path));
    const { name, poses } = JSON.parse(await readBounded(await containedPath(root, basename(path)), 8_000));
    if (!validName(name) || !isImageMap(poses, allowed) || !Object.hasOwn(poses, 'neutral')) {
      throw new Error('Chibi profile requires a name and a neutral image');
    }
    const images = {};
    for (const pose of allowed.filter((key) => Object.hasOwn(poses, key))) {
      const file = poses[pose];
      if (file !== pose + '.png' && file !== pose + '.webp') throw new Error(`Invalid Chibi profile image filename for ${pose}`);
      const extension = file.split('.').at(-1);
      const bytes = await readBounded(await containedPath(root, file), maxBytes);
      const size = dimensions(bytes, extension);
      if (size.length !== 2 || size.some((n) => n < 1 || n > 4096)) {
        throw new Error(`Chibi pose ${pose} requires a static PNG or WebP image up to 4096 pixels per side`);
      }
      images[pose] = { extension, bytes, hash: sha256(bytes) };
    }
    return { name: name.trim(), hash: sha256(JSON.stringify(imageHashes(images))), images };
  } catch (error) {
    throw invalid(error);
  }
}

const normalizeSelector = (value) => value.trim().normalize('NFC').toLocaleLowerCase('vi');

async function catalog(path, optional = false) {
  let entries;
  let root;
  try {
    root = await realpath(dirname(path));
    entries = JSON.parse(await readBounded(await containedPath(root, basename(path)), 64_000));
  } catch (error) {
    if (optional && error.code === 'ENOENT') return [];
    throw error;
  }
  if (!Array.isArray(entries) || entries.length > 128) throw new Error('Invalid Chibi profile catalog');
  return entries.map((entry) => {
    const { id, name, aliases = [], poses, views = {}, motion } = entry ?? {};
    if (typeof id !== 'string' || !selectorId.test(id) || !validName(name)
      || !Array.isArray(aliases) || aliases.length > 8 || aliases.some((alias) => typeof alias !== 'string' || !selectorId.test(alias))
      || !isImageMap(poses, allowed) || !Object.hasOwn(poses, 'neutral') || !isImageMap(views, viewKeys)
      || (motion !== undefined && (motion?.rig !== MOTION_CHIBI_RIG
        || !isImageMap(motion.parts, motionChibiParts) || motionChibiParts.some((key) => !Object.hasOwn(motion.parts, key))))) {
      throw new Error(`Invalid Chibi catalog entry: ${id ?? '(missing ID)'}`);
    }
    return { id, name: name.trim(), aliases, poses, views, motion, root };
  });
}

async function readCatalog(config) {
  const builtIn = await catalog(builtInRegistry);
  const project = config.paths.chibiProfiles && config.paths.chibiProfiles !== builtInRegistry
    ? await catalog(config.paths.chibiProfiles, true) : [];
  const profiles = new Map();
  for (const entry of [...builtIn, ...project]) {
    for (const key of new Set([entry.id, entry.name, ...entry.aliases].map(normalizeSelector))) {
      if (profiles.has(key)) throw new Error(`Duplicate Chibi catalog selector: ${key}`);
      profiles.set(key, entry);
    }
  }
  return profiles;
}

function summary({ id, name, aliases, poses, views, motion }) {
  return { id, name, aliases, poses: Object.keys(poses), views: Object.keys(views), rig: motion?.rig ?? null };
}

export async function listChibiProfiles(config) {
  try {
    return [...new Set((await readCatalog(config)).values())].map(summary);
  } catch (error) {
    throw invalid(error);
  }
}

export async function resolveChibiProfile(config, selector, { rig, inspect = false } = {}) {
  try {
    const path = resolve(config.cwd, selector);
    const entry = isChibiProfilePath(selector) ? undefined : (await readCatalog(config)).get(normalizeSelector(selector));
    if (!entry && (isChibiProfilePath(selector)
      || (await stat(path).catch((error) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
        throw error;
      }))?.isFile())) {
      if (rig) throw new Error(`Chibi rig ${rig} requires a catalog profile`);
      const profile = await readChibiProfile(path);
      return inspect ? { name: profile.name, poses: Object.keys(profile.images), hash: profile.hash } : profile;
    }
    if (!entry) throw new Error(`Unknown Chibi profile: ${selector}`);
    if (rig && entry.motion?.rig !== rig) throw new Error(`Chibi profile ${entry.id} needs rig ${rig}`);
    const motion = (rig || inspect) && entry.motion
      ? { rig: entry.motion.rig, parts: await readImages(entry.root, entry.motion.parts, motionChibiParts) } : null;
    const images = await readImages(entry.root, entry.poses, allowed);
    const hash = sha256(JSON.stringify([
      ...imageHashes(images), ...(motion ? [[motion.rig, imageHashes(motion.parts)]] : []),
    ]));
    if (inspect) {
      await readImages(entry.root, entry.views, viewKeys);
      return { ...summary(entry), hash };
    }
    return { id: entry.id, name: entry.name, hash, images, ...(motion && { motion }) };
  } catch (error) {
    throw invalid(error);
  }
}

async function writeImages(root, images) {
  const assets = {};
  for (const [pose, { extension, hash, bytes }] of Object.entries(images)) {
    const file = `chibi-${hash}.${extension}`;
    await atomicWrite(join(root, file), bytes);
    assets[pose] = { file, extension, hash };
  }
  return assets;
}

export async function writeChibiSnapshot(directory, profile) {
  const root = join(directory, 'references');
  await mkdir(root, { recursive: true, mode: 0o700 });
  return {
    ...(profile.id && { id: profile.id }), name: profile.name, hash: profile.hash,
    assets: await writeImages(root, profile.images),
    ...(profile.motion && { motion: { rig: profile.motion.rig, parts: await writeImages(root, profile.motion.parts) } }),
  };
}

async function readSnapshotImages(directory, assets, keys) {
  const images = {};
  for (const [pose, { file, extension, hash }] of Object.entries(assets)) {
    if (!keys.includes(pose) || !/^[a-f0-9]{64}$/.test(hash) || !['png', 'webp'].includes(extension)
        || file !== `chibi-${hash}.${extension}`) throw new Error('Invalid Chibi snapshot manifest');
    const bytes = await readBounded(join(directory, 'references', file), maxBytes);
    if (sha256(bytes) !== hash) throw new Error('Chibi snapshot integrity mismatch');
    images[pose] = { extension, bytes };
  }
  return images;
}

export async function readChibiSnapshot(directory, profile) {
  const images = await readSnapshotImages(directory, profile.assets, allowed);
  if (!images.neutral) throw new Error('Chibi snapshot is missing its neutral image');
  if (profile.motion) {
    if (profile.motion.rig !== MOTION_CHIBI_RIG
      || motionChibiParts.some((key) => !Object.hasOwn(profile.motion.parts, key))) {
      throw new Error('Invalid Chibi motion snapshot');
    }
    images.motion = { rig: profile.motion.rig, parts: await readSnapshotImages(directory, profile.motion.parts, motionChibiParts) };
  }
  return images;
}
