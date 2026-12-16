import { mkdir, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { atomicWrite, containedPath, readBounded, sha256 } from '../files.mjs';
import { CliError } from '../cli-v1.mjs';

const allowed = ['neutral', 'point-left', 'point-right'];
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

export async function readChibiProfile(path) {
  try {
    const root = await realpath(dirname(path));
    const { name, poses } = JSON.parse(await readBounded(await containedPath(root, basename(path)), 8_000));
    if (typeof name !== 'string' || !name.trim() || name.length > 80
        || !poses || !Object.hasOwn(poses, 'neutral') || Object.keys(poses).some((pose) => !allowed.includes(pose))) {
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
    return { name: name.trim(), hash: sha256(JSON.stringify(Object.entries(images).map(([pose, { hash }]) => [pose, hash]))), images };
  } catch (error) {
    throw new CliError('invalid_arguments', error.message, { exitCode: 2, retryable: false });
  }
}

export async function writeChibiSnapshot(directory, profile) {
  const root = join(directory, 'references');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const assets = {};
  for (const [pose, { extension, hash, bytes }] of Object.entries(profile.images)) {
    const file = `chibi-${hash}.${extension}`;
    await atomicWrite(join(root, file), bytes);
    assets[pose] = { file, extension, hash };
  }
  return { name: profile.name, hash: profile.hash, assets };
}

export async function readChibiSnapshot(directory, profile) {
  const images = {};
  for (const [pose, { file, extension, hash }] of Object.entries(profile.assets)) {
    if (!allowed.includes(pose) || !/^[a-f0-9]{64}$/.test(hash) || !['png', 'webp'].includes(extension)
        || file !== `chibi-${hash}.${extension}`) throw new Error('Invalid Chibi snapshot manifest');
    const bytes = await readBounded(join(directory, 'references', file), maxBytes);
    if (sha256(bytes) !== hash) throw new Error('Chibi snapshot integrity mismatch');
    images[pose] = { extension, bytes };
  }
  if (!images.neutral) throw new Error('Chibi snapshot is missing its neutral image');
  return images;
}
