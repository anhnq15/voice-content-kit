import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWrite, json, readBounded, sha256 } from './files.mjs';
import { withRunLock } from './lock.mjs';
import { CliError } from './cli-v1.mjs';

const NOW = () => new Date().toISOString();

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) out[key] = canonicalize(value[key]);
  }
  return out;
}

export function computePayloadDigest(command, payload) {
  return sha256(JSON.stringify(canonicalize({ command, payload })));
}

export function createRequestIndex(runsDir) {
  const dir = join(runsDir, '.requests');

  function keyFor(requestId) {
    return sha256(String(requestId));
  }

  function recordPath(requestId) {
    return join(dir, `${keyFor(requestId)}.json`);
  }

  function lockPath(requestId) {
    return join(dir, `${keyFor(requestId)}.lock`);
  }

  async function lookup(requestId) {
    try {
      const raw = await readBounded(recordPath(requestId), 65_536);
      const parsed = JSON.parse(raw.toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || parsed.requestId !== requestId) {
        throw new Error('Request index record mismatch');
      }
      return parsed;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function saveRecord(record) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await atomicWrite(recordPath(record.requestId), json(record));
    return record;
  }

  function assertCompatible(existing, command, digest, guided) {
    if (existing.command !== command || existing.payloadDigest !== digest) {
      const message = 'Request ID is already bound to a different command or payload';
      // A call with --guidance reports the conflict under the name its contract uses; other calls keep theirs.
      // The record says so too, so a repeat that leaves the flag out gets the same name.
      if (guided || existing.guided) throw new CliError('request_conflict', message, { exitCode: 3, retryable: false });
      throw new CliError('conflict', message, { exitCode: 3, retryable: false });
    }
  }

  async function withRequest({
    requestId,
    command,
    payload,
    correlationId,
    fixedRunId,
    signal,
    onReserved,
  }, work) {
    const digest = computePayloadDigest(command, payload);
    const guided = payload?.guidanceDigest !== undefined;

    // Fast-path conflict check before waiting on another process's lock.
    const precheck = await lookup(requestId);
    if (precheck) assertCompatible(precheck, command, digest, guided);

    await mkdir(dir, { recursive: true, mode: 0o700 });
    return withRunLock(lockPath(requestId), async () => {
      let record = await lookup(requestId);
      let reused = false;
      if (record) {
        assertCompatible(record, command, digest, guided);
        reused = true;
      } else {
        const now = NOW();
        record = {
          schemaVersion: 1,
          requestId,
          command,
          payloadDigest: digest,
          ...(guided && { guided: true }),
          runId: fixedRunId ?? randomUUID(),
          ...(correlationId ? { correlationId } : {}),
          state: 'reserved',
          createdAt: now,
          updatedAt: now,
        };
        await saveRecord(record);
        await onReserved?.(record);
      }

      const updateState = async (state, extra = {}) => {
        record = {
          ...record,
          ...extra,
          state,
          updatedAt: NOW(),
        };
        await saveRecord(record);
        return record;
      };

      return work({ record, reused, updateState });
    }, { wait: true, signal });
  }

  return { dir, lookup, saveRecord, withRequest };
}
