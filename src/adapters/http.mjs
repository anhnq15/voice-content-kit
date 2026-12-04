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

export function deadline(signal, milliseconds) {
  const timeout = AbortSignal.timeout(milliseconds);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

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
