import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, link, lstat, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { json, readBounded, sha256 } from '../files.mjs';
import { withRunLock } from '../lock.mjs';

export const keyFor = (inputs) => sha256(JSON.stringify(inputs));
export async function hashFile(file, signal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

export async function checkpoint(root, name, key, files, build, signal) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = join(root, `${name}-${key}`);
  return withRunLock(dir + '.lock', async () => {
    let receipt;
    try {
      receipt = JSON.parse(await readBounded(join(dir, 'commit.json'), 256_000));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const stage = dir + '.staging';
    await rm(stage, { recursive: true, force: true });
    if (!receipt) {
      const work = join(stage, randomUUID());
      await mkdir(work, { recursive: true, mode: 0o700 });
      try {
        await build(work);
        signal?.throwIfAborted();
        const hashes = Object.fromEntries(await Promise.all(files.map(async (file) => [file, await hashFile(join(work, file))])));
        receipt = { key, hashes };
        await writeFile(join(work, 'commit.json'), json(receipt), { mode: 0o600 });
        await rename(work, dir);
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
    }
    if (receipt.key !== key || Object.keys(receipt.hashes ?? {}).length !== files.length) {
      throw new Error(`Invalid ${name} checkpoint receipt`);
    }
    for (const file of files) {
      if (await hashFile(join(dir, file)) !== receipt.hashes[file]) throw new Error(`Invalid ${name} checkpoint: ${file}`);
    }
    return { dir, key, hashes: receipt.hashes };
  }, { wait: true, signal });
}

export async function publishVideo(source, dest, hash, signal) {
  const root = dirname(dest);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const stagingPrefix = `.${basename(dest)}.contentkit-`;
  return withRunLock(join(root, `.${basename(dest)}.lock`), async () => {
    for (const entry of await readdir(root)) {
      if (entry.startsWith(stagingPrefix) && /^[a-f0-9-]{36}$/.test(entry.slice(stagingPrefix.length))) {
        await rm(join(root, entry), { force: true });
      }
    }
    const existing = await readExistingHash(dest);
    if (existing !== undefined) {
      if (existing === hash) return;
      throw new Error(`Export destination already contains a different file: ${dest}`);
    }
    const staged = join(root, stagingPrefix + randomUUID());
    try {
      await copyFile(source, staged);
      if (await hashFile(staged) !== hash) throw new Error('Export copy failed integrity verification');
      signal?.throwIfAborted();
      try {
        await link(staged, dest);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const existing = await readExistingHash(dest);
        if (existing !== hash) throw new Error(`Export destination already contains a different file: ${dest}`);
      }
    } finally {
      await rm(staged, { force: true });
    }
  }, { wait: true, signal });
}

async function readExistingHash(file) {
  const info = await lstat(file).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (!info) return undefined;
  if (!info.isFile()) return null;
  return hashFile(file);
}

export async function hashTree(dir) {
  const hashes = {};
  async function visit(path) {
    const entries = await readdir(join(dir, path), { withFileTypes: true });
    for (const item of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const name = join(path, item.name);
      if (item.isDirectory()) await visit(name);
      else if (item.isFile()) hashes[name] = await hashFile(join(dir, name));
      else throw new Error(`Unexpected bundle entry: ${name}`);
    }
  }
  await visit('');
  return hashes;
}
