import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
export const json = (data) => JSON.stringify(data, null, 2) + '\n';

export function isWithin(root, path) {
  const remainder = relative(root, path);
  return remainder !== '..' && !remainder.startsWith('..' + sep) && !isAbsolute(remainder);
}

export async function containedPath(root, path) {
  const target = resolve(root, path);
  if (!isWithin(root, target)) throw new Error(`Path leaves its root: ${path}`);
  const real = await realpath(target);
  if (!isWithin(root, real)) throw new Error(`Symlink leaves its root: ${path}`);
  return real;
}

export async function readBounded(path, limit) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error(`Expected a regular file: ${path}`);
    if (stat.size > limit) throw new Error(`File exceeds ${limit} bytes: ${path}`);
    const data = Buffer.allocUnsafe(limit + 1);
    let length = 0;
    while (length < data.length) {
      const { bytesRead } = await handle.read(data, length, data.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > limit) throw new Error(`File exceeds ${limit} bytes: ${path}`);
    return data.subarray(0, length);
  } finally {
    await handle.close();
  }
}

export async function atomicWrite(path, data) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, data, { flag: 'wx', mode: 0o600 });
    await rename(temp, path);
  } finally {
    await unlink(temp).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}
