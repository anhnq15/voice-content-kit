import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { CliError, sanitizeMessage } from './cli-v1.mjs';

const execFileAsync = promisify(execFile);

export const LOCK_SCHEMA_VERSION = 1;
export const LOCK_BUSY_EXIT_CODE = 3;
export const DEFAULT_GRACE_MS = 2000;
export const DEFAULT_POLL_INTERVAL_MS = 40;
export const DEFAULT_STOP_VERIFY_TIMEOUT_MS = 5000;

export const ENV_LOCK_FILE = 'CONTENT_STUDIO_LOCK_FILE';
export const ENV_LOCK_STATE_DIR = 'CONTENT_STUDIO_LOCK_STATE_DIR';
export const ENV_LOCK_TOKEN = 'CONTENT_STUDIO_LOCK_TOKEN';

const SENSITIVE_KEY_RE = /token|secret|password|credential|authorization|cookie|api[_-]?key/i;

const FLOCK_HOLDER_PY = `
import fcntl, os, sys
lock_path = sys.argv[1]
fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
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

const FLOCK_PROBE_PY = `
import fcntl, os, sys
lock_path = sys.argv[1]
fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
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

const activeMediaScope = new AsyncLocalStorage();

export function registerMediaSubprocess(entry) {
  const scope = activeMediaScope.getStore();
  if (!scope) return () => {};
  scope.children.add(entry);
  if (Number.isInteger(entry.pgid) && entry.pgid > 1) {
    scope.pgids.add(entry.pgid);
  }
  return () => {
    scope.children.delete(entry);
  };
}

function toCanonicalUtcMs(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  return value.toISOString();
}

function sanitizeAuditValue(value, depth = 0) {
  if (depth > 6) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeMessage(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizeAuditValue(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = SENSITIVE_KEY_RE.test(key) ? '[REDACTED]' : sanitizeAuditValue(item, depth + 1);
    }
    return out;
  }
  return String(value);
}

export function resolveHostLockConfig(options = {}, env = process.env) {
  const defaultRoot = join(homedir(), 'content-studio-data', 'locks');
  const lockFile = resolve(
    options.lockFile || env[ENV_LOCK_FILE] || join(defaultRoot, 'heavy-work.lock'),
  );
  const stateDir = resolve(
    options.stateDir || env[ENV_LOCK_STATE_DIR] || join(defaultRoot, 'state'),
  );
  return {
    lockFile,
    stateDir,
    recordFile: join(stateDir, 'active-lock.json'),
    auditFile: join(stateDir, 'lock-audit.jsonl'),
  };
}

export function ensureLockDirectories(config) {
  mkdirSync(dirname(config.lockFile), { recursive: true });
  mkdirSync(config.stateDir, { recursive: true });
}

export function hashDelegationToken(token) {
  if (typeof token !== 'string' || token.length === 0) return null;
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generateDelegationToken() {
  return `cslk_${randomBytes(24).toString('hex')}`;
}

export function verifyDelegationTokenHash(token, expectedHash) {
  if (typeof token !== 'string' || typeof expectedHash !== 'string' || !token || !expectedHash) {
    return false;
  }
  const actualHash = hashDelegationToken(token);
  if (!actualHash || actualHash.length !== expectedHash.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(actualHash, 'utf8'), Buffer.from(expectedHash, 'utf8'));
}

let cachedBootId = null;

export async function getHostBootId(options = {}) {
  if (cachedBootId && !options.bypassCache) return cachedBootId;

  if (process.platform === 'linux') {
    const bootIdPath = '/proc/sys/kernel/random/boot_id';
    if (existsSync(bootIdPath)) {
      const raw = readFileSync(bootIdPath, 'utf8').trim();
      if (raw) {
        cachedBootId = raw;
        return cachedBootId;
      }
    }
  }

  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('sysctl', ['-n', 'kern.bootsessionuuid'], {
        encoding: 'utf8',
      });
      const raw = stdout.trim();
      if (raw) {
        cachedBootId = raw;
        return cachedBootId;
      }
    } catch {
      // fall through
    }
  }

  throw new CliError('lock_recovery_blocked', `Unable to determine host bootId on platform ${process.platform}`, {
    exitCode: LOCK_BUSY_EXIT_CODE,
    retryable: false,
  });
}

export function writeJsonAtomic(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, filePath);
}

export function readDurableLockRecord(recordFile) {
  if (!existsSync(recordFile)) return null;
  const raw = readFileSync(recordFile, 'utf8');
  if (!raw.trim()) return null;
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Corrupt durable lock record at ${recordFile}`);
  }
  return parsed;
}

export function removeDurableLockRecord(recordFile) {
  try {
    unlinkSync(recordFile);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
}

export function appendLockAudit(auditFile, entry) {
  mkdirSync(dirname(auditFile), { recursive: true });
  const safeDetails = entry.details !== undefined ? sanitizeAuditValue(entry.details) : undefined;
  const record = {
    at: toCanonicalUtcMs(entry.at ?? new Date()),
    event: String(entry.event ?? 'unknown'),
    jobId: entry.jobId ?? null,
    invocationId: entry.invocationId ?? null,
    ownerKind: entry.ownerKind ?? null,
    waitMs: typeof entry.waitMs === 'number' ? entry.waitMs : null,
    pgid: entry.pgid ?? null,
    pid: entry.pid ?? null,
    bootId: entry.bootId ?? null,
    reason: entry.reason ?? null,
    ...(safeDetails !== undefined ? { details: safeDetails } : {}),
  };
  appendFileSync(auditFile, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
  return record;
}

export function queryLockAudit(options = {}) {
  const auditFile = options.auditFile || resolveHostLockConfig({ stateDir: options.stateDir }).auditFile;
  if (!existsSync(auditFile)) return [];
  const lines = readFileSync(auditFile, 'utf8').split('\n').filter(Boolean);
  const out = [];
  for (const line of lines) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (options.jobId && parsed.jobId !== options.jobId) continue;
    if (options.invocationId && parsed.invocationId !== options.invocationId) continue;
    if (options.event && parsed.event !== options.event) continue;
    out.push(parsed);
  }
  if (typeof options.limit === 'number' && options.limit > 0 && out.length > options.limit) {
    return out.slice(-options.limit);
  }
  return out;
}

export function tryAcquireOsFlock(lockFile, options = {}) {
  mkdirSync(dirname(lockFile), { recursive: true });
  const pythonBin = options.pythonBin || process.env.PYTHON3_BIN || 'python3';

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(pythonBin, ['-u', '-c', FLOCK_HOLDER_PY, lockFile], {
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
        finish(resolvePromise, { acquired: false, reason: 'busy' });
        return;
      }
      if (line.startsWith('ACQUIRED:')) {
        const holderPid = Number.parseInt(line.slice('ACQUIRED:'.length), 10);
        finish(resolvePromise, {
          acquired: true,
          holderPid: Number.isFinite(holderPid) ? holderPid : child.pid,
          release,
        });
        return;
      }
      finish(
        rejectPromise,
        new Error(`Unexpected flock holder response: ${line} (stderr: ${stderrBuf.trim()})`),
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
          finish(resolvePromise, { acquired: false, reason: 'busy' });
        } else {
          finish(
            rejectPromise,
            new Error(`flock holder exited unexpectedly (code=${code}, signal=${signal}): ${stderrBuf.trim()}`),
          );
        }
      }
    });
  });
}

export function isOsFlockHeld(lockFile, options = {}) {
  mkdirSync(dirname(lockFile), { recursive: true });
  const pythonBin = options.pythonBin || process.env.PYTHON3_BIN || 'python3';

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(pythonBin, ['-u', '-c', FLOCK_PROBE_PY, lockFile], {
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
        rejectPromise(new Error(`flock probe failed (code=${code}): ${stderr.trim()}`));
      }
    });
  });
}

function readLinuxProcStartTime(pid) {
  if (process.platform !== 'linux') return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const closeParen = stat.lastIndexOf(')');
    if (closeParen === -1) return null;
    const fields = stat.slice(closeParen + 2).trim().split(/\s+/);
    const starttime = fields[19];
    return starttime ? `linux-ticks:${starttime}` : null;
  } catch {
    return null;
  }
}

export function createPosixProcessInspector() {
  async function listProcesses() {
    const psArgs = process.platform === 'linux'
      ? ['-eo', 'pid=,pgid=,ppid=,lstart=']
      : ['-axo', 'pid=,pgid=,ppid=,lstart='];
    const { stdout } = await execFileAsync('ps', psArgs, {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    });
    const list = [];
    for (const rawLine of stdout.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const match = /^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      if (!match) continue;
      const pid = Number.parseInt(match[1], 10);
      const pgid = Number.parseInt(match[2], 10);
      const ppid = Number.parseInt(match[3], 10);
      const lstart = match[4].trim();
      const linuxStart = readLinuxProcStartTime(pid);
      list.push({
        pid,
        pgid,
        ppid,
        startFingerprint: linuxStart || `lstart:${lstart}`,
      });
    }
    return list;
  }

  return {
    listProcesses,
    async getProcessInfo(pid) {
      if (!Number.isInteger(pid) || pid <= 0) return null;
      const all = await listProcesses();
      return all.find((p) => p.pid === pid) ?? null;
    },
    async listGroupMembers(pgid) {
      if (!Number.isInteger(pgid) || pgid <= 0) return [];
      const all = await listProcesses();
      return all.filter((p) => p.pgid === pgid);
    },
    async isProcessInScope(pid, { targetPid, targetPgid, supervisorPid }) {
      if (!Number.isInteger(pid) || pid <= 0) return false;
      const all = await listProcesses();
      const byPid = new Map(all.map((p) => [p.pid, p]));
      const self = byPid.get(pid);
      if (!self) return false;

      if (targetPid && self.pid === targetPid) return true;
      if (targetPgid && self.pgid === targetPgid) return true;

      const visited = new Set();
      let cursor = self;
      while (cursor && !visited.has(cursor.pid)) {
        visited.add(cursor.pid);
        if (targetPid && cursor.ppid === targetPid) return true;
        if (supervisorPid && cursor.ppid === supervisorPid) return true;
        if (cursor.ppid <= 1) break;
        cursor = byPid.get(cursor.ppid);
      }
      return false;
    },
    signalGroup(pgid, signal) {
      if (!Number.isInteger(pgid) || pgid <= 1) {
        throw new Error(`Refusing to signal invalid process group: ${pgid}`);
      }
      try {
        process.kill(-pgid, signal);
        return true;
      } catch (err) {
        if (err?.code === 'ESRCH') return false;
        throw err;
      }
    },
  };
}

function sleep(ms) {
  return new Promise((res) => setTimeout(res, ms));
}

function sleepWithSignal(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolvePromise, rejectPromise) => {
    const onAbort = () => {
      clearTimeout(timer);
      rejectPromise(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolvePromise();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function terminateProcessGroup({
  pgid,
  graceMs = DEFAULT_GRACE_MS,
  verifyTimeoutMs = DEFAULT_STOP_VERIFY_TIMEOUT_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  processInspector = createPosixProcessInspector(),
}) {
  if (!Number.isInteger(pgid) || pgid <= 1) {
    return { alreadyStopped: true, verifiedStopped: true, remainingPids: [] };
  }
  let members = await processInspector.listGroupMembers(pgid);
  if (members.length === 0) {
    return { alreadyStopped: true, verifiedStopped: true, remainingPids: [] };
  }
  processInspector.signalGroup(pgid, 'SIGTERM');
  const graceDeadline = Date.now() + Math.max(0, graceMs);
  while (Date.now() < graceDeadline) {
    await sleep(pollIntervalMs);
    members = await processInspector.listGroupMembers(pgid);
    if (members.length === 0) {
      return { alreadyStopped: false, verifiedStopped: true, remainingPids: [] };
    }
  }
  processInspector.signalGroup(pgid, 'SIGKILL');
  const verifyDeadline = Date.now() + Math.max(100, verifyTimeoutMs);
  while (Date.now() < verifyDeadline) {
    await sleep(pollIntervalMs);
    members = await processInspector.listGroupMembers(pgid);
    if (members.length === 0) {
      return { alreadyStopped: false, verifiedStopped: true, remainingPids: [] };
    }
  }
  return {
    alreadyStopped: false,
    verifiedStopped: false,
    remainingPids: members.map((m) => m.pid),
  };
}

async function reconcileStaleRecord({
  config,
  currentBootId,
  incomingJobId,
  incomingInvocationId,
  incomingOwnerKind,
  processInspector,
}) {
  let record;
  try {
    record = readDurableLockRecord(config.recordFile);
  } catch (err) {
    appendLockAudit(config.auditFile, {
      event: 'lock.recovery_blocked',
      jobId: incomingJobId,
      invocationId: incomingInvocationId,
      ownerKind: incomingOwnerKind,
      bootId: currentBootId,
      reason: 'corrupt_record',
      details: { error: err?.message ?? String(err) },
    });
    throw new CliError('lock_recovery_blocked', 'Durable lock record is corrupt; refusing to grant heavy-work lock', {
      exitCode: LOCK_BUSY_EXIT_CODE,
      retryable: false,
      details: { reason: 'corrupt_record' },
    });
  }

  if (!record || record.state === 'released') {
    if (record) removeDurableLockRecord(config.recordFile);
    return { recovered: false, reason: 'clean' };
  }

  // Previous boot: never signal any PID/PGID.
  if (record.bootId !== currentBootId) {
    appendLockAudit(config.auditFile, {
      event: 'lock.stale_boot_closed',
      jobId: record.jobId ?? incomingJobId,
      invocationId: record.invocationId ?? null,
      ownerKind: record.ownerKind ?? null,
      pgid: record.pgid ?? null,
      pid: record.pid ?? null,
      bootId: currentBootId,
      reason: 'prior_boot_id',
      details: { previousBootId: record.bootId, recoveredByJobId: incomingJobId },
    });
    removeDurableLockRecord(config.recordFile);
    return { recovered: true, reason: 'stale_boot' };
  }

  if (!record.pgid) {
    appendLockAudit(config.auditFile, {
      event: 'lock.stale_record_closed',
      jobId: record.jobId ?? incomingJobId,
      invocationId: record.invocationId ?? null,
      ownerKind: record.ownerKind ?? null,
      bootId: currentBootId,
      reason: 'crashed_before_spawn',
    });
    removeDurableLockRecord(config.recordFile);
    return { recovered: true, reason: 'crashed_before_spawn' };
  }

  // Shared/inherited PGID (e.g., direct CLI run inside a shell or test runner where pgid !== pid):
  // verify the recorded PID directly without ever signaling the caller's shared PGID.
  if (record.scopeType === 'pid' || (record.pid && record.pgid !== record.pid)) {
    let prevProc;
    try {
      prevProc = await processInspector.getProcessInfo(record.pid);
    } catch (err) {
      appendLockAudit(config.auditFile, {
        event: 'lock.recovery_blocked',
        jobId: incomingJobId,
        invocationId: incomingInvocationId,
        ownerKind: incomingOwnerKind,
        pgid: record.pgid,
        pid: record.pid,
        bootId: currentBootId,
        reason: 'process_inspection_failed',
        details: { error: err?.message ?? String(err) },
      });
      throw new CliError('lock_recovery_blocked', 'Unable to inspect previous process during lock recovery; failing closed', {
        exitCode: LOCK_BUSY_EXIT_CODE,
        retryable: false,
        details: { reason: 'process_inspection_failed', pid: record.pid },
      });
    }

    if (!prevProc) {
      appendLockAudit(config.auditFile, {
        event: 'lock.stale_record_closed',
        jobId: record.jobId ?? incomingJobId,
        invocationId: record.invocationId ?? null,
        ownerKind: record.ownerKind ?? null,
        pgid: record.pgid,
        pid: record.pid,
        bootId: currentBootId,
        reason: 'previous_process_already_stopped',
      });
      removeDurableLockRecord(config.recordFile);
      return { recovered: true, reason: 'previous_process_already_stopped' };
    }

    if (!record.processStartFingerprint || !prevProc.startFingerprint) {
      appendLockAudit(config.auditFile, {
        event: 'lock.recovery_blocked',
        jobId: incomingJobId,
        invocationId: incomingInvocationId,
        ownerKind: incomingOwnerKind,
        pgid: record.pgid,
        pid: record.pid,
        bootId: currentBootId,
        reason: 'unverifiable_pid_ownership',
      });
      throw new CliError('lock_recovery_blocked', 'Cannot verify ownership of live process; failing closed', {
        exitCode: LOCK_BUSY_EXIT_CODE,
        retryable: false,
        details: { reason: 'unverifiable_pid_ownership', pid: record.pid },
      });
    }

    if (prevProc.startFingerprint !== record.processStartFingerprint) {
      appendLockAudit(config.auditFile, {
        event: 'lock.stale_record_closed',
        jobId: record.jobId ?? incomingJobId,
        invocationId: record.invocationId ?? null,
        ownerKind: record.ownerKind ?? null,
        pgid: record.pgid,
        pid: record.pid,
        bootId: currentBootId,
        reason: 'pid_recycled',
      });
      removeDurableLockRecord(config.recordFile);
      return { recovered: true, reason: 'pid_recycled' };
    }

    appendLockAudit(config.auditFile, {
      event: 'lock.recovery_blocked',
      jobId: incomingJobId,
      invocationId: incomingInvocationId,
      ownerKind: incomingOwnerKind,
      pgid: record.pgid,
      pid: record.pid,
      bootId: currentBootId,
      reason: 'previous_process_still_alive',
    });
    throw new CliError('lock_recovery_blocked', `Previous lock holder PID ${record.pid} is still alive`, {
      exitCode: LOCK_BUSY_EXIT_CODE,
      retryable: false,
      details: { reason: 'previous_process_still_alive', pid: record.pid },
    });
  }

  let members;
  try {
    members = await processInspector.listGroupMembers(record.pgid);
    if (!Array.isArray(members)) {
      throw new Error('Process inspector returned non-array member list');
    }
  } catch (err) {
    appendLockAudit(config.auditFile, {
      event: 'lock.recovery_blocked',
      jobId: incomingJobId,
      invocationId: incomingInvocationId,
      ownerKind: incomingOwnerKind,
      pgid: record.pgid,
      pid: record.pid,
      bootId: currentBootId,
      reason: 'process_inspection_failed',
      details: { error: err?.message ?? String(err) },
    });
    throw new CliError('lock_recovery_blocked', 'Unable to inspect previous process group during lock recovery; failing closed', {
      exitCode: LOCK_BUSY_EXIT_CODE,
      retryable: false,
      details: { reason: 'process_inspection_failed', pgid: record.pgid },
    });
  }

  if (members.length === 0) {
    appendLockAudit(config.auditFile, {
      event: 'lock.stale_record_closed',
      jobId: record.jobId ?? incomingJobId,
      invocationId: record.invocationId ?? null,
      ownerKind: record.ownerKind ?? null,
      pgid: record.pgid,
      pid: record.pid,
      bootId: currentBootId,
      reason: 'previous_group_already_stopped',
    });
    removeDurableLockRecord(config.recordFile);
    return { recovered: true, reason: 'previous_group_already_stopped' };
  }

  const leader = members.find((m) => m.pid === record.pid);
  if (leader) {
    if (!record.processStartFingerprint || !leader.startFingerprint) {
      appendLockAudit(config.auditFile, {
        event: 'lock.recovery_blocked',
        jobId: incomingJobId,
        invocationId: incomingInvocationId,
        ownerKind: incomingOwnerKind,
        pgid: record.pgid,
        pid: record.pid,
        bootId: currentBootId,
        reason: 'unverifiable_pid_ownership',
      });
      throw new CliError('lock_recovery_blocked', 'Cannot verify ownership of live process group; failing closed', {
        exitCode: LOCK_BUSY_EXIT_CODE,
        retryable: false,
        details: { reason: 'unverifiable_pid_ownership', pgid: record.pgid },
      });
    }
    if (leader.startFingerprint !== record.processStartFingerprint) {
      appendLockAudit(config.auditFile, {
        event: 'lock.stale_record_closed',
        jobId: record.jobId ?? incomingJobId,
        invocationId: record.invocationId ?? null,
        ownerKind: record.ownerKind ?? null,
        pgid: record.pgid,
        pid: record.pid,
        bootId: currentBootId,
        reason: 'pid_recycled',
      });
      removeDurableLockRecord(config.recordFile);
      return { recovered: true, reason: 'pid_recycled' };
    }
  }

  // Never signal our own process group!
  const selfInfo = await processInspector.getProcessInfo(process.pid);
  if (selfInfo && selfInfo.pgid === record.pgid) {
    appendLockAudit(config.auditFile, {
      event: 'lock.recovery_blocked',
      jobId: incomingJobId,
      invocationId: incomingInvocationId,
      ownerKind: incomingOwnerKind,
      pgid: record.pgid,
      pid: record.pid,
      bootId: currentBootId,
      reason: 'self_process_group_conflict',
    });
    throw new CliError('lock_recovery_blocked', 'Stale lock record points to current process group; failing closed', {
      exitCode: LOCK_BUSY_EXIT_CODE,
      retryable: false,
      details: { reason: 'self_process_group_conflict', pgid: record.pgid },
    });
  }

  const reap = await terminateProcessGroup({
    pgid: record.pgid,
    processInspector,
  });
  if (!reap.verifiedStopped) {
    appendLockAudit(config.auditFile, {
      event: 'lock.recovery_blocked',
      jobId: incomingJobId,
      invocationId: incomingInvocationId,
      ownerKind: incomingOwnerKind,
      pgid: record.pgid,
      pid: record.pid,
      bootId: currentBootId,
      reason: 'previous_group_still_alive',
      details: { remainingPids: reap.remainingPids },
    });
    throw new CliError('lock_recovery_blocked', `Previous process group ${record.pgid} did not stop cleanly`, {
      exitCode: LOCK_BUSY_EXIT_CODE,
      retryable: false,
      details: { remainingPids: reap.remainingPids },
    });
  }

  appendLockAudit(config.auditFile, {
    event: 'lock.recovery_reaped',
    jobId: record.jobId ?? incomingJobId,
    invocationId: record.invocationId ?? null,
    ownerKind: record.ownerKind ?? null,
    pgid: record.pgid,
    pid: record.pid,
    bootId: currentBootId,
    reason: 'supervisor_crash_reclaimed',
  });
  removeDurableLockRecord(config.recordFile);
  return { recovered: true, reason: 'reaped' };
}

/**
 * Acquire or verify the S03 host heavy-work resource lock for media execution
 * (TTS, captions, Remotion render).
 *
 * - Delegated invocation (`CONTENT_STUDIO_LOCK_TOKEN` set): strictly verifies
 *   active `flock(2)`, `active-lock.json` `delegationTokenHash`, `bootId`, and
 *   POSIX process-lineage/PGID scope without self-deadlocking. Forged or
 *   independent callers are rejected with exit 3 (`lock_busy` when locked,
 *   `lock_delegation_invalid` when unlocked).
 * - Direct invocation (no token): acquires OS `flock(2)`, reconciles any stale
 *   lock record safely, writes durable `active-lock.json`, and returns a
 *   `release()` handle. Fails immediately with `lock_busy` (exit 3) if held.
 */
export async function acquireMediaHostLock({
  jobId,
  studioJobId = null,
  ownerKind = 'render',
  env = process.env,
  lockFile,
  stateDir,
  processInspector = createPosixProcessInspector(),
  bootIdProvider,
  pythonBin,
  waitTimeoutMs = 0,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  signal,
} = {}) {
  signal?.throwIfAborted();
  const effectiveJobId = jobId || `render_${randomUUID().slice(0, 12)}`;
  const config = resolveHostLockConfig({ lockFile, stateDir }, env);
  ensureLockDirectories(config);

  const invocationId = `inv_${randomUUID().slice(0, 12)}`;
  const bootId = bootIdProvider ? await bootIdProvider() : await getHostBootId();
  const delegationToken = env[ENV_LOCK_TOKEN] || null;

  // 1. Studio-delegated invocation via CONTENT_STUDIO_LOCK_TOKEN
  if (delegationToken) {
    let record = null;
    let rejectReason = null;

    try {
      record = readDurableLockRecord(config.recordFile);
    } catch {
      rejectReason = 'corrupt_record';
    }

    if (!rejectReason && (!record || record.state !== 'active')) {
      rejectReason = 'no_active_lock_record';
    }
    if (!rejectReason && record.bootId !== bootId) {
      rejectReason = 'boot_id_mismatch';
    }
    if (!rejectReason && !verifyDelegationTokenHash(delegationToken, record.delegationTokenHash)) {
      rejectReason = 'token_hash_mismatch';
    }
    if (!rejectReason && studioJobId && record.jobId && studioJobId !== record.jobId) {
      rejectReason = 'job_id_mismatch';
    }
    if (!rejectReason) {
      const flockHeld = await isOsFlockHeld(config.lockFile, { pythonBin });
      if (!flockHeld) {
        rejectReason = 'os_lock_not_held';
      }
    }
    if (!rejectReason) {
      let inScope = false;
      try {
        inScope = await processInspector.isProcessInScope(process.pid, {
          targetPid: record.pid,
          targetPgid: record.pgid,
          supervisorPid: record.supervisorPid,
        });
      } catch {
        inScope = false;
      }
      if (!inScope) {
        rejectReason = 'caller_outside_process_scope';
      }
    }

    if (rejectReason) {
      appendLockAudit(config.auditFile, {
        event: 'lock.delegation_rejected',
        jobId: effectiveJobId,
        invocationId,
        ownerKind,
        pid: process.pid,
        bootId,
        reason: rejectReason,
      });

      const busy = await isOsFlockHeld(config.lockFile, { pythonBin });
      if (busy) {
        throw new CliError('lock_busy', `Host lock is held by another job; delegation rejected (${rejectReason})`, {
          exitCode: LOCK_BUSY_EXIT_CODE,
          retryable: true,
          details: { reason: 'delegation_rejected', detail: rejectReason },
        });
      }
      throw new CliError('lock_delegation_invalid', `Delegation token rejected (${rejectReason})`, {
        exitCode: LOCK_BUSY_EXIT_CODE,
        retryable: false,
        details: { reason: rejectReason },
      });
    }

    appendLockAudit(config.auditFile, {
      event: 'lock.delegated',
      jobId: effectiveJobId,
      invocationId,
      ownerKind,
      waitMs: 0,
      pgid: record.pgid,
      pid: process.pid,
      bootId,
      reason: 'authorized_child_invocation',
      details: { parentInvocationId: record.invocationId },
    });

    return {
      delegated: true,
      jobId: effectiveJobId,
      invocationId,
      ownerKind,
      lockFile: config.lockFile,
      stateDir: config.stateDir,
      record,
      async release() {
        // Delegated child does not release the parent's OS flock or durable record.
      },
    };
  }

  // 2. Direct CLI invocation: compete for OS-level exclusive flock(2)
  const waitStart = Date.now();
  const effectiveWaitMs = Number.isFinite(waitTimeoutMs) && waitTimeoutMs > 0 ? waitTimeoutMs : 0;
  const waitDeadline = waitStart + effectiveWaitMs;
  const effectivePollMs = Number.isFinite(pollIntervalMs) && pollIntervalMs > 0
    ? pollIntervalMs
    : DEFAULT_POLL_INTERVAL_MS;
  let osLock;
  while (true) {
    signal?.throwIfAborted();
    osLock = await tryAcquireOsFlock(config.lockFile, { pythonBin });
    if (osLock.acquired) break;
    const remaining = waitDeadline - Date.now();
    if (remaining <= 0) {
      const waitedMs = Date.now() - waitStart;
      appendLockAudit(config.auditFile, {
        event: 'lock.busy',
        jobId: effectiveJobId,
        invocationId,
        ownerKind,
        waitMs: waitedMs,
        pid: process.pid,
        bootId,
        reason: 'lock_busy',
      });
      throw new CliError('lock_busy', 'Host heavy-work resource lock is currently held by another invocation', {
        exitCode: LOCK_BUSY_EXIT_CODE,
        retryable: true,
        details: { lockFile: config.lockFile, waitedMs },
      });
    }
    await sleepWithSignal(Math.min(effectivePollMs, remaining), signal);
  }
  const acquiredWaitMs = Date.now() - waitStart;

  try {
    signal?.throwIfAborted();
    const recovery = await reconcileStaleRecord({
      config,
      currentBootId: bootId,
      incomingJobId: effectiveJobId,
      incomingInvocationId: invocationId,
      incomingOwnerKind: ownerKind,
      processInspector,
    });

    const selfInfo = await processInspector.getProcessInfo(process.pid);
    signal?.throwIfAborted();
    const freshToken = generateDelegationToken();
    const selfPgid = selfInfo?.pgid ?? process.pid;
    const record = {
      schemaVersion: LOCK_SCHEMA_VERSION,
      state: 'active',
      jobId: effectiveJobId,
      invocationId,
      ownerKind,
      bootId,
      supervisorPid: process.pid,
      flockHolderPid: osLock.holderPid,
      scopeType: selfPgid === process.pid ? 'pgid' : 'pid',
      pgid: selfPgid,
      pid: process.pid,
      processStartFingerprint: selfInfo?.startFingerprint ?? null,
      startedAt: toCanonicalUtcMs(),
      delegationTokenHash: hashDelegationToken(freshToken),
    };

    writeJsonAtomic(config.recordFile, record);
    appendLockAudit(config.auditFile, {
      event: 'lock.acquired',
      jobId: effectiveJobId,
      invocationId,
      ownerKind,
      waitMs: acquiredWaitMs,
      pgid: record.pgid,
      pid: record.pid,
      bootId,
      reason: recovery.recovered ? `recovered:${recovery.reason}` : 'acquired',
    });

    let released = false;
    return {
      delegated: false,
      jobId: effectiveJobId,
      invocationId,
      ownerKind,
      lockFile: config.lockFile,
      stateDir: config.stateDir,
      record,
      async release(reason = 'completed') {
        if (released) return;
        released = true;
        try {
          removeDurableLockRecord(config.recordFile);
          appendLockAudit(config.auditFile, {
            event: 'lock.released',
            jobId: effectiveJobId,
            invocationId,
            ownerKind,
            pgid: record.pgid,
            pid: record.pid,
            bootId,
            reason,
          });
        } finally {
          await osLock.release();
        }
      },
    };
  } catch (err) {
    await osLock.release();
    throw err;
  }
}

/**
 * Executes `fn(lease, scopedSignal)` under the S03 host heavy-work lock and guarantees
 * all spawned child media subprocess groups are terminated and reaped before releasing
 * the lock.
 */
export async function withMediaHostLock(options, fn) {
  const processInspector = options?.processInspector ?? createPosixProcessInspector();
  const lease = await acquireMediaHostLock({ ...options, processInspector });
  const scope = { children: new Set(), pgids: new Set() };
  const innerAbort = new AbortController();
  const outerSignal = options?.signal;
  const onOuterAbort = () => innerAbort.abort(outerSignal.reason);
  if (outerSignal) {
    if (outerSignal.aborted) innerAbort.abort(outerSignal.reason);
    else outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }

  let releaseReason = 'completed';
  try {
    return await activeMediaScope.run(scope, () => fn(lease, innerAbort.signal));
  } catch (err) {
    releaseReason = innerAbort.signal.aborted ? 'cancelled' : 'error';
    throw err;
  } finally {
    if (outerSignal) outerSignal.removeEventListener('abort', onOuterAbort);
    // Reap/terminate any active or lingering child media subprocess groups before releasing the lock.
    if (!innerAbort.signal.aborted && scope.children.size > 0) {
      innerAbort.abort(new Error('Media host lock scope exiting'));
    }
    for (const child of scope.children) {
      try {
        child.kill?.('SIGTERM');
      } catch {
        // ignore
      }
    }
    await Promise.allSettled([...scope.children].map((child) => child.done));
    if (process.platform !== 'win32' && scope.pgids.size > 0) {
      const selfInfo = await processInspector.getProcessInfo(process.pid).catch(() => null);
      for (const pgid of scope.pgids) {
        if (selfInfo && pgid === selfInfo.pgid) continue;
        await terminateProcessGroup({
          pgid,
          graceMs: 500,
          verifyTimeoutMs: 3000,
          processInspector,
        }).catch(() => {});
      }
    }
    await lease.release(releaseReason);
  }
}
