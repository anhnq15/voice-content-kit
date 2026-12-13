import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { CliError } from './cli-v1.mjs';
import { ARTIFACT_ID_RE, SHA256_HEX_RE } from './media/artifact-v1.mjs';

const FLOCK_PIN_HOLDER_PY = `
import fcntl, os, sys
lock_path = sys.argv[1]
mode = sys.argv[2]
flag = fcntl.LOCK_SH if mode == "shared" else fcntl.LOCK_EX
fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
try:
    fcntl.flock(fd, flag | fcntl.LOCK_NB)
except BlockingIOError:
    sys.stdout.write("BUSY\\n")
    sys.stdout.flush()
    os.close(fd)
    sys.exit(3)
except OSError as e:
    sys.stderr.write(f"LOCK_ERROR:{e.errno}:{e.strerror}\\n")
    sys.stderr.flush()
    os.close(fd)
    sys.exit(4)
sys.stdout.write(f"ACQUIRED:{os.getpid()}\\n")
sys.stdout.flush()
try:
    while True:
        chunk = sys.stdin.buffer.read(1)
        if not chunk:
            break
except Exception:
    pass
finally:
    try:
        fcntl.flock(fd, fcntl.LOCK_UN)
    except Exception:
        pass
    try:
        os.close(fd)
    except Exception:
        pass
`.trim();

const FLOCK_PIN_PROBE_PY = `
import fcntl, os, sys
lock_path = sys.argv[1]
if not os.path.exists(lock_path):
    sys.stdout.write("FREE\\n")
    sys.stdout.flush()
    sys.exit(0)
fd = os.open(lock_path, os.O_RDWR, 0o600)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.stdout.write("BUSY\\n")
    sys.stdout.flush()
    os.close(fd)
    sys.exit(3)
except OSError as e:
    sys.stderr.write(f"LOCK_ERROR:{e.errno}:{e.strerror}\\n")
    sys.stderr.flush()
    os.close(fd)
    sys.exit(4)
try:
    fcntl.flock(fd, fcntl.LOCK_UN)
finally:
    os.close(fd)
sys.stdout.write("FREE\\n")
sys.stdout.flush()
sys.exit(0)
`.trim();

/**
 * Extract the 64-char lowercase hex digest from an artifactId (`sha256:<hex>` or `<hex>`).
 */
export function extractArtifactHex(artifactId) {
  if (typeof artifactId === 'string') {
    if (ARTIFACT_ID_RE.test(artifactId)) return artifactId.slice('sha256:'.length);
    if (SHA256_HEX_RE.test(artifactId)) return artifactId;
  }
  throw new CliError('invalid_artifact_id', 'Artifact ID must match sha256:<64-lowercase-hex>', {
    exitCode: 3,
    retryable: false,
  });
}

/**
 * Resolve the shared S04/V06 pin lock file path: `<pinsDir>/<artifactId-hex>.lock`.
 */
export function artifactPinLockPath(pinsDir, artifactId) {
  const hex = extractArtifactHex(artifactId);
  return join(resolve(pinsDir), `${hex}.lock`);
}

/**
 * Non-blocking OS-level `flock(2)` acquisition on `<pinsDir>/<artifactId-hex>.lock`.
 * - `mode: 'shared'` uses `LOCK_SH | LOCK_NB` (compatible with S04 preview pin).
 * - `mode: 'exclusive'` uses `LOCK_EX | LOCK_NB` (required by V06 cleanup before deletion).
 */
export function tryAcquireArtifactPin(pinsDir, artifactId, options = {}) {
  const mode = options.mode === 'shared' ? 'shared' : 'exclusive';
  const lockFile = artifactPinLockPath(pinsDir, artifactId);
  mkdirSync(dirname(lockFile), { recursive: true, mode: 0o700 });
  const pythonBin = options.pythonBin || process.env.PYTHON3_BIN || 'python3';

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(pythonBin, ['-u', '-c', FLOCK_PIN_HOLDER_PY, lockFile, mode], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let settled = false;
    let stdoutBuf = '';
    let stderrBuf = '';

    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      fn(val);
    };

    const release = () => new Promise((res) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        res();
        return;
      }
      const done = () => {
        clearTimeout(timer);
        res();
      };
      child.once('exit', done);
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 1500);
      timer.unref?.();
      try {
        child.stdin.end();
      } catch {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    });

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk;
      const nlIdx = stdoutBuf.indexOf('\n');
      if (nlIdx === -1) return;
      const line = stdoutBuf.slice(0, nlIdx).trim();
      if (line === 'BUSY') {
        finish(resolvePromise, { acquired: false, reason: 'pinned', mode, lockFile });
        return;
      }
      if (line.startsWith('ACQUIRED:')) {
        const holderPid = Number.parseInt(line.slice('ACQUIRED:'.length), 10);
        finish(resolvePromise, {
          acquired: true,
          mode,
          lockFile,
          holderPid: Number.isFinite(holderPid) ? holderPid : child.pid,
          release,
        });
        return;
      }
      finish(
        rejectPromise,
        new Error(`Unexpected artifact pin flock response: ${line} (stderr: ${stderrBuf.trim()})`),
      );
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk;
    });

    child.on('error', (err) => finish(rejectPromise, err));
    child.on('exit', (code, signal) => {
      if (!settled) {
        if (code === 3 || stdoutBuf.trim() === 'BUSY') {
          finish(resolvePromise, { acquired: false, reason: 'pinned', mode, lockFile });
        } else {
          finish(
            rejectPromise,
            new Error(`Artifact pin flock exited unexpectedly (code=${code}, signal=${signal}): ${stderrBuf.trim()}`),
          );
        }
      }
    });
  });
}

/**
 * Non-mutating probe: checks whether any process holds `LOCK_SH` or `LOCK_EX` on
 * `<pinsDir>/<artifactId-hex>.lock`. Does not create the lock file if it does not exist.
 */
export function isArtifactPinned(pinsDir, artifactId, options = {}) {
  const lockFile = artifactPinLockPath(pinsDir, artifactId);
  if (!existsSync(lockFile)) return Promise.resolve(false);
  const pythonBin = options.pythonBin || process.env.PYTHON3_BIN || 'python3';

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(pythonBin, ['-u', '-c', FLOCK_PIN_PROBE_PY, lockFile], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', rejectPromise);
    child.on('exit', (code) => {
      if (code === 3 || stdout.trim() === 'BUSY') {
        resolvePromise(true);
      } else if (code === 0 && stdout.trim() === 'FREE') {
        resolvePromise(false);
      } else {
        rejectPromise(new Error(`Artifact pin probe failed (code=${code}): ${stderr.trim()}`));
      }
    });
  });
}

/**
 * Acquire exclusive non-blocking `flock(2)` on `<pinsDir>/<artifactId-hex>.lock` for cleanup.
 * Fails safely with exit 3 (`artifact_pinned`) if preview (`LOCK_SH`) or another cleanup (`LOCK_EX`) holds it.
 */
export async function withArtifactCleanupLock(pinsDir, artifactId, work, options = {}) {
  const lease = await tryAcquireArtifactPin(pinsDir, artifactId, { ...options, mode: 'exclusive' });
  if (!lease.acquired) {
    throw new CliError(
      'artifact_pinned',
      `Artifact ${artifactId} is currently pinned; halting cleanup before deleting any file`,
      {
        exitCode: 3,
        retryable: true,
        details: { artifactId },
      },
    );
  }
  try {
    return await work(lease);
  } finally {
    await lease.release();
  }
}
