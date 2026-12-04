import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

async function release(path, owner) {
  try {
    await unlink(join(path, owner));
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  await rmdir(path).catch((error) => {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
  });
}

function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

export async function withRunLock(path, work, { wait = false, signal } = {}) {
  const owner = `${process.pid}-${randomUUID()}`;
  const stage = `${path}.${owner}`;
  await mkdir(stage, { mode: 0o700 });
  try {
    await writeFile(join(stage, owner), '', { flag: 'wx' });
    while (true) {
      signal?.throwIfAborted();
      try {
        await rename(stage, path);
        break;
      } catch (error) {
        if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
        const entries = await readdir(path).catch((failure) => {
          if (failure.code === 'ENOENT') return [];
          throw failure;
        });
        if (!entries.length) continue;
        const match = /^([1-9][0-9]{0,9})-[a-f0-9-]{36}$/.exec(entries[0]);
        if (entries.length !== 1 || !match) throw new Error('Invalid run lock');
        if (processExists(Number(match[1]))) {
          if (!wait) throw new Error('Run is active in another process or request');
          await setTimeout(150, undefined, { signal });
          continue;
        }
        // The owner filename is unique. Only the contender that unlinks it can remove the empty directory.
        await release(path, entries[0]);
      }
    }
    try {
      return await work();
    } finally {
      await release(path, owner);
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
