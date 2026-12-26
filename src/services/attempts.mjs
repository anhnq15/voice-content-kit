/** Rules for an attempt the Gateway already holds, shared by generation and trend analysis. */

export const PRE_DISPATCH_PROVIDER_ERRORS = new Set([
  'binary_missing',
  'settings_missing',
  'credential_missing',
  'start_failed',
  'account_unavailable',
  'disabled',
  'not_authenticated',
  'account_disabled',
  'account_not_found',
]);

export const CONFIG_STOP_ERRORS = new Set([
  'http_400',
  'http_401',
  'http_403',
  'http_422',
  'attempt_conflict',
  'invalid_workspace',
]);

export async function sleep(ms, signal) {
  if (!ms || ms <= 0) return;
  signal?.throwIfAborted();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const pending = (record) => record.state === 'accepted' || record.state === 'running';

/** `hold_unknown` means the outcome is not known well enough to dispatch again. */
function classify(record, allowlist) {
  const hold = (code) => ({ outcome: 'hold_unknown', code });
  if (pending(record)) return hold('reconcile_pending');
  if (record.state === 'completed') {
    return typeof record.text === 'string' && record.text.length > 0
      ? { outcome: 'completed_text', text: record.text }
      : hold('completed_payload_missing');
  }
  if (record.state === 'busy') return { outcome: 'busy', code: 'busy' };
  if (record.state === 'not_dispatched') {
    return record.errorCode && PRE_DISPATCH_PROVIDER_ERRORS.has(record.errorCode) && allowlist.has(record.errorCode)
      ? { outcome: 'failover_eligible', code: record.errorCode }
      : hold(record.errorCode ?? 'not_dispatched');
  }
  if (record.state === 'failed') {
    const code = record.errorCode ?? 'provider_failed';
    if (record.outcomeConfirmed && !CONFIG_STOP_ERRORS.has(code) && allowlist.has(code)) {
      return { outcome: 'failover_eligible', code };
    }
    if (record.outcomeConfirmed) return { outcome: 'terminal_stop', code };
    return hold(record.errorCode ?? 'dispatch_unknown');
  }
  if (record.state === 'timeout') return hold('timeout');
  return hold(record.errorCode ?? 'dispatch_unknown');
}

/**
 * Poll an attempt while the Gateway still works on it, then classify it.
 * `lookup` is omitted when the attempt cannot be read again; `onRecord` sees every record.
 * @returns {Promise<{outcome: string, code?: string, text?: string, record: object, lookupLost?: true}>}
 */
export async function evaluateAttempt(initialRecord, { lookup, onRecord, policy, allowlist, signal }) {
  let record = initialRecord;
  onRecord?.(record);
  let polls = 0;
  while (pending(record) && polls < policy.lookupPollAttempts) {
    if (!lookup || signal?.aborted) break;
    polls++;
    await sleep(policy.lookupPollIntervalMs, signal);
    const found = await lookup();
    if (!found.found) return { outcome: 'hold_unknown', code: 'reconcile_pending', record, lookupLost: true };
    record = found.attempt;
    onRecord?.(record);
  }
  return { ...classify(record, allowlist), record };
}
