import { spawn } from 'node:child_process';
import { access, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerMediaSubprocess } from '../services/host-lock.mjs';

const guard = fileURLToPath(new URL('../../runtime/exec-guard.mjs', import.meta.url));

export async function resolveExecutable(name, env) {
  const candidates = isAbsolute(name) ? [name] : (env.PATH ?? '').split(delimiter)
    .filter(Boolean).map((directory) => resolve(directory, name));
  for (const path of candidates) {
    try {
      await access(path, constants.X_OK);
      if ((await stat(path)).isFile()) return path; // Keep the venv launcher path.
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error;
    }
  }
  throw new Error(`Executable unavailable: ${name}`);
}

export async function regularFile(path) {
  const file = await realpath(path);
  if (!(await stat(file)).isFile()) throw new Error(`Expected a regular file: ${path}`);
  return file;
}

export function runProcess(bin, args, { cwd, env, signal, timeout = 600_000, label }) {
  const stopSignal = AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]);
  stopSignal.throwIfAborted();
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [guard, bin, ...args], { cwd, env, detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', stderrStart = '', killTimer, spawnError;
    const kill = (sig) => {
      if (!child.pid) return;
      try {
        process.kill(process.platform === 'win32' ? child.pid : -child.pid, sig);
      } catch (error) {
        if (error.code !== 'ESRCH') spawnError = error;
      }
    };
    const abort = () => {
      kill('SIGTERM');
      killTimer = setTimeout(() => kill('SIGKILL'), 2000);
      killTimer.unref();
    };
    let resolveDone;
    const done = new Promise((res) => { resolveDone = res; });
    const unregister = registerMediaSubprocess({
      pid: child.pid,
      pgid: process.platform !== 'win32' ? child.pid : null,
      kill,
      done,
    });
    stopSignal.addEventListener('abort', abort, { once: true });
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout = (stdout + chunk).slice(-256_000); });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-16_000);
      if (stderrStart.length < 4000) stderrStart = (stderrStart + chunk).slice(0, 4000);
    });
    child.on('error', (error) => { spawnError = error; });
    child.once('close', (code, sig) => {
      clearTimeout(killTimer);
      stopSignal.removeEventListener('abort', abort);
      if (process.platform !== 'win32' && child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // Process group already stopped.
        }
      }
      unregister();
      resolveDone();
      if (stopSignal.aborted) {
        kill('SIGKILL');
        reject(stopSignal.reason);
      } else if (spawnError || code !== 0) {
        const lines = stderr.trim().split('\n');
        const detail = lines.length <= 12 && stderr.length < 16_000
          ? lines.join('\n')
          : [...stderrStart.trim().split('\n').slice(0, 6), '…', ...lines.slice(-6)].join('\n');
        reject(new Error(`${label} failed (${spawnError?.message ?? (sig ?? code)}): ${detail}`));
      } else {
        resolveResult({ stdout, stderr });
      }
    });
  });
}
