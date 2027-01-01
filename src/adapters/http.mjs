import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';

/** Most bytes kept of an error answer. A body that fills it may have been cut. */
export const ERROR_BODY_LIMIT = 65_536;

export async function* responseChunks(body, limit) {
  if (!body) return;
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.byteLength;
    if (bytes > limit) throw new Error('Response exceeds byte limit');
    yield Buffer.from(chunk);
  }
}

export async function readResponse(body, limit) {
  const chunks = [];
  for await (const chunk of responseChunks(body, limit)) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** The first `limit` bytes of a body; the rest is not read. */
export async function readCapped(body, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of body ?? []) {
    chunks.push(Buffer.from(chunk));
    bytes += chunk.byteLength;
    if (bytes >= limit) break;
  }
  return Buffer.concat(chunks).subarray(0, limit).toString('utf8');
}

export function deadline(signal, milliseconds) {
  const timeout = AbortSignal.timeout(milliseconds);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** Time as the source readers see it, so a test can replace it. `deadline` also follows `signal`. */
export const systemClock = Object.freeze({
  now: () => performance.now(),
  /** The date, in milliseconds since 1970. `now` only measures durations. */
  wall: () => Date.now(),
  deadline,
  async sleep(milliseconds, signal) {
    signal?.throwIfAborted();
    try {
      await delay(milliseconds, undefined, { signal });
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    }
  },
});

export async function untilAborted(promise, signal) {
  signal.throwIfAborted();
  let abort;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

// Node's built-in fetch (undici) caps headersTimeout/bodyTimeout at 300s.
// Long-running non-streaming Gateway runs (>240s wait) use node:http/https so only `signal` governs the deadline.
export function requestWithoutHeaderTimeout(url, { method = 'POST', headers = {}, body = '', signal } = {}) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const target = new URL(url);
  const transport = target.protocol === 'https:' ? https : target.protocol === 'http:' ? http : null;
  if (!transport) return Promise.reject(new TypeError(`Unsupported protocol: ${target.protocol}`));
  const payload = Buffer.from(body, 'utf8');
  return new Promise((resolve, reject) => {
    const req = transport.request(target, {
      method,
      headers: { ...headers, 'Content-Length': String(payload.byteLength) },
      signal,
      timeout: 0,
    }, (res) => {
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (Array.isArray(value)) {
          for (const item of value) responseHeaders.append(key, item);
        } else if (value !== undefined) {
          responseHeaders.set(key, value);
        }
      }
      const status = res.statusCode ?? 0;
      resolve({
        ok: status >= 200 && status < 300,
        status,
        headers: responseHeaders,
        body: Readable.toWeb(res),
      });
    });
    req.setTimeout(0);
    req.on('error', reject);
    req.end(payload);
  });
}
