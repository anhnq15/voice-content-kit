import { deadline, readResponse, requestWithoutHeaderTimeout, responseChunks } from './http.mjs';

const MAX_WIRE_BYTES = 12_000_000;
const MAX_TEXT_BYTES = 2_000_000;
const SAFE_REJECTIONS = new Set([400, 401, 403, 409, 422, 429]);
const WRAPPER_FAILURES = {
  403: ['research_not_allowed', 'agent_not_allowed'],
  409: ['attempt_conflict'],
  422: ['research_unsupported'],
  429: ['usage_limit_exceeded'],
  502: ['invalid_workspace', 'start_failed', 'output_limit', 'provider_failed', 'empty_output'],
  503: ['binary_missing', 'credential_missing', 'settings_missing', 'account_unavailable', 'disabled', 'not_authenticated'],
  504: ['timeout'],
};
const WRAPPER_EVENT_FAILURES = new Set(['busy', ...Object.values(WRAPPER_FAILURES).flat()]);

export class GatewayError extends Error {
  constructor(code, message, { uncertain = false, requestId, httpStatus } = {}) {
    super(message);
    this.name = 'GatewayError';
    this.code = code;
    this.uncertain = uncertain;
    this.requestId = requestId;
    if (httpStatus !== undefined) this.httpStatus = httpStatus;
  }
}

async function* sseEvents(body) {
  let buffer = '';
  let event = 'message';
  let data = [];
  let skipLF = false;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for await (const chunk of responseChunks(body, MAX_WIRE_BYTES)) {
    const text = decoder.decode(chunk, { stream: true });
    if (!text) continue;
    buffer += skipLF && text.startsWith('\n') ? text.slice(1) : text;
    skipLF = false;
    let offset = 0;
    const newlines = /\r\n|[\r\n]/g;
    let match;
    while ((match = newlines.exec(buffer))) {
      const line = buffer.slice(offset, match.index);
      offset = newlines.lastIndex;
      if (match[0] === '\r' && offset === buffer.length) skipLF = true;
      if (!line) {
        if (data.length) yield { event, data: data.join('\n') };
        event = 'message';
        data = [];
      } else {
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
        if (field === 'event') event = value;
        if (field === 'data') data.push(value);
      }
    }
    buffer = buffer.slice(offset);
  }
  decoder.decode();
}

function validId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value);
}

export function parsePlanText(text) {
  const input = text.trim();
  const fenced = /^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}[ \t]*$/i.exec(input);
  if (!input.startsWith('{') && !fenced) throw new SyntaxError('Expected a JSON object');
  return JSON.parse(fenced?.[1] ?? input);
}

function legacyComplete(text) {
  try {
    return Boolean(parsePlanText(text));
  } catch {
    return false;
  }
}

function responseAccount(data, profile, { required = false } = {}) {
  const id = data.account_id;
  const policy = profile.accountPolicy;
  if (id === undefined || id === null) {
    if (required && policy) throw new Error('Gateway omitted the selected account ID');
    return undefined;
  }
  if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(id) || (policy && !policy.accountIds.includes(id))) {
    throw new Error('Gateway returned an unexpected account ID');
  }
  return id;
}

function normalizeGatewayAttempt(data, fallback = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.state !== 'string' || !data.state) {
    throw new Error('Gateway returned an invalid attempt payload');
  }
  if (fallback.profile?.accountPolicy && (
    data.attempt_id !== fallback.attemptId ||
    data.workspace_id !== fallback.workspaceId ||
    data.provider !== fallback.provider
  )) throw new Error('Gateway returned an unexpected attempt identity');
  const outputText = typeof data.text === 'string'
    ? data.text
    : (typeof data.output === 'string' ? data.output : undefined);
  const accountId = responseAccount(data, fallback.profile ?? {}, {
    required: ['running', 'completed'].includes(data.state),
  });
  return {
    ...(accountId && { accountId }),
    runId: validId(data.run_id) ? data.run_id : fallback.runId,
    attemptId: typeof data.attempt_id === 'string' ? data.attempt_id : fallback.attemptId,
    workspaceId: typeof data.workspace_id === 'string' ? data.workspace_id : fallback.workspaceId,
    provider: typeof data.provider === 'string' ? data.provider : fallback.provider,
    state: data.state,
    errorCode: typeof data.error_code === 'string' && data.error_code ? data.error_code : null,
    outcomeConfirmed: Boolean(data.outcome_confirmed),
    correlationId: typeof data.correlation_id === 'string' ? data.correlation_id : fallback.correlationId,
    ...(outputText !== undefined ? { text: outputText } : {}),
  };
}

// Older Gateways do not advertise a workspace deadline. Keep the local profile in that case.
async function workspaceRunSettings(fetchFn, profile, token, signal) {
  const url = `${profile.baseUrl}/v1/workspaces/timeout?workspaceId=${encodeURIComponent(profile.workspaceId)}`;
  try {
    const response = await fetchFn(url, {
      method: 'GET', redirect: 'error', signal: deadline(signal, 3000),
      headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
    if (response.ok) {
      const data = JSON.parse(await readResponse(response.body, 4096));
      if (data.schemaVersion === 1 && data.workspaceId === profile.workspaceId &&
          Number.isInteger(data.timeoutSeconds) && data.timeoutSeconds >= 1 && data.timeoutSeconds <= 1800) {
        return { waitSeconds: data.timeoutSeconds + 60, allowAgent: data.allowAgent === true };
      }
    } else await response.body?.cancel();
  } catch {
    signal?.throwIfAborted();
  }
  return { waitSeconds: profile.timeoutSeconds, allowAgent: false };
}

export async function workspaceWaitSeconds(fetchFn, profile, token, signal) {
  return (await workspaceRunSettings(fetchFn, profile, token, signal)).waitSeconds;
}

// Query ai-cli-wrapper's configured parallel run limit so multi-frame generation
// auto-scales without exceeding the Gateway's concurrency cap.
export async function serviceParallelCapacity(fetchFn, profile, token, signal) {
  if (profile?.transport !== 'ai-cli-wrapper' || !profile.baseUrl) {
    return { maxParallel: 1, inUse: 0, supported: false };
  }
  const url = `${profile.baseUrl}/v1/service/parallel`;
  try {
    const response = await fetchFn(url, {
      method: 'GET',
      redirect: 'error',
      signal: deadline(signal, 3000),
      headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
    if (response.ok) {
      const data = JSON.parse(await readResponse(response.body, 4096));
      if (data.schemaVersion === 1 && Number.isInteger(data.maxParallel) && data.maxParallel >= 1 && data.maxParallel <= 64) {
        const inUse = Number.isInteger(data.inUse) && data.inUse >= 0 ? data.inUse : 0;
        return { maxParallel: data.maxParallel, inUse, supported: true };
      }
    } else {
      await response.body?.cancel().catch(() => {});
    }
  } catch {
    signal?.throwIfAborted();
  }
  return { maxParallel: 1, inUse: 0, supported: false };
}

export function createGateway(fetchFn = fetch) {
  async function generate({
    prompt, profile, token, signal, onDelta, onStarted, attemptId, correlationId, policy, outputSchema,
  }) {
    signal?.throwIfAborted();
    const wrapper = profile.transport === 'ai-cli-wrapper';
    const generation = wrapper && !policy && attemptId && profile.workspaceId === process.env.CONTENTKIT_AGENT_WORKSPACE;
    const settings = wrapper && policy !== 'research' && (generation || process.env.CONTENTKIT_WORKSPACE_TIMEOUT === '1')
      ? await workspaceRunSettings(fetchFn, profile, token, signal) : null;
    // Trends always supply their own policy, including their read-only fallback.
    const runPolicy = policy ?? (generation && settings?.allowAgent ? 'agent' : undefined);
    const waitMs = Math.ceil((settings?.waitSeconds ?? profile.timeoutSeconds) * 1000);
    const controller = new AbortController();
    const requestSignal = deadline(signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal, waitMs);
    const endpoint = wrapper ? 'v1/runs' : 'v1/chat/completions';
    const accountPolicy = wrapper ? profile.accountPolicy : undefined;
    if (accountPolicy && !attemptId) throw new Error('Gateway account policy requires an attempt ID');
    const account = !accountPolicy ? {}
      : accountPolicy.strategy === 'fixed' ? { account_id: accountPolicy.accountIds[0] }
        : { account_policy: { strategy: accountPolicy.strategy, account_ids: accountPolicy.accountIds } };
    const body = wrapper
      ? { workspace_id: profile.workspaceId, provider: profile.provider, agent: profile.agent, prompt,
        stream: profile.stream, ...(profile.model && { model: profile.model }), ...account,
        ...(runPolicy && { policy: runPolicy }), ...(outputSchema && { output_schema: outputSchema }) }
      : { model: profile.model, messages: [{ role: 'user', content: prompt }], stream: profile.stream };
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (wrapper) {
      if (attemptId) headers['X-Attempt-Id'] = attemptId;
      if (correlationId) headers['X-Correlation-Id'] = correlationId;
    } else if (profile.projectRef) {
      headers['X-Project'] = profile.projectRef;
    }

    let requestId;
    let accountId;
    let wrapperStarted = false;
    const chunks = [];
    let total = 0;
    let settleTimer;
    let settled = false;
    async function remember(id) {
      if (!validId(id)) throw new Error('Gateway returned an invalid request ID');
      if (requestId && id !== requestId) throw new Error('Gateway returned conflicting request IDs');
      if (requestId) return;
      requestId = id;
      await onStarted?.(id, accountId);
    }
    async function append(text) {
      if (typeof text !== 'string') throw new Error('Gateway returned an invalid text delta');
      total += Buffer.byteLength(text);
      if (total > MAX_TEXT_BYTES) throw new GatewayError('output_limit', 'Gateway text exceeds byte limit', { uncertain: true, requestId });
      if (!text) return;
      chunks.push(text);
      await onDelta?.(text);
      if (!wrapper && profile.stream) {
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
          if (!requestSignal.aborted) {
            settled = true;
            controller.abort();
          }
        }, 1000 * (legacyComplete(chunks.join(''))
          ? profile.completeSettleSeconds ?? 8
          : profile.settleSeconds ?? 45));
        settleTimer.unref();
      }
    }

    try {
      const send = fetchFn === fetch && waitMs > 240_000 ? requestWithoutHeaderTimeout : fetchFn;
      const response = await send(`${profile.baseUrl}/${endpoint}`, {
        method: 'POST', redirect: 'manual', headers, body: JSON.stringify(body), signal: requestSignal,
      });
      if (!response.ok) {
        let code = response.status === 429 ? 'busy' : `http_${response.status}`;
        let detailMessage = '';
        let rejected = SAFE_REJECTIONS.has(response.status);
        const expected = wrapper ? WRAPPER_FAILURES[response.status] : undefined;
        if (expected && response.headers.get('content-type')?.includes('application/json')) {
          try {
            const parsed = JSON.parse(await readResponse(response.body, 8192));
            const reported = parsed.detail?.code;
            if (typeof parsed.detail?.message === 'string' && parsed.detail.message.trim()) {
              detailMessage = parsed.detail.message.trim().slice(0, 400);
            }
            if (expected.includes(reported)) {
              code = reported;
              rejected = true;
            }
          } catch {
            // An intermediary can return its own error page. Treat its result as uncertain.
          }
        } else {
          await response.body?.cancel().catch(() => {});
        }
        throw new GatewayError(
          code,
          detailMessage ? `Gateway HTTP ${response.status}: ${detailMessage}` : `Gateway HTTP ${response.status}`,
          {
            uncertain: !rejected,
            httpStatus: response.status,
          },
        );
      }
      const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
      if (
        wrapper
        && (response.status === 200 || response.status === 202)
        && response.headers.get('x-attempt-replay')?.toLowerCase() === 'true'
        && contentType.includes('application/json')
      ) {
        const data = JSON.parse(await readResponse(response.body, MAX_WIRE_BYTES));
        const attempt = normalizeGatewayAttempt(data, {
          attemptId,
          profile,
          workspaceId: profile.workspaceId,
          provider: profile.provider,
          correlationId,
        });
        accountId = attempt.accountId;
        if (attempt.runId) await remember(attempt.runId);
        return {
          replay: true,
          status: response.status,
          requestId,
          attempt,
          ...(attempt.text !== undefined ? { text: attempt.text } : {}),
        };
      }
      if (!profile.stream) {
        const data = JSON.parse(await readResponse(response.body, MAX_WIRE_BYTES));
        if (wrapper) {
          if (data.provider !== profile.provider) throw new Error('Gateway returned an unexpected provider');
          accountId = responseAccount(data, profile, { required: true });
          await remember(data.run_id);
          await append(data.text);
        } else {
          if (data.id !== undefined) await remember(data.id);
          await append(data.choices?.[0]?.message?.content);
        }
        return { text: chunks.join(''), requestId, ...(accountId && { accountId }) };
      }

      if (!response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) {
        await response.body?.cancel().catch(() => {});
        throw new Error('Expected an SSE response');
      }
      for await (const message of sseEvents(response.body)) {
        if (!wrapper) {
          if (message.data === '[DONE]') break;
          const data = JSON.parse(message.data);
          if (data.error) throw new GatewayError('legacy_error', 'Legacy gateway returned an SSE error', { requestId });
          if (validId(data.id)) await remember(data.id);
          const delta = data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content;
          if (delta != null) await append(delta);
          continue;
        }
        const data = JSON.parse(message.data);
        switch (message.event) {
          case 'run.started':
            if (wrapperStarted || data.provider !== profile.provider) throw new Error('Invalid run.started event');
            accountId = responseAccount(data, profile, { required: true });
            await remember(data.run_id);
            wrapperStarted = true;
            break;
          case 'text.delta':
            if (!wrapperStarted) throw new Error('Received delta before run.started');
            await append(data.text);
            break;
          case 'run.completed':
            if (!wrapperStarted) throw new Error('Received completion before run.started');
            await remember(data.run_id);
            return { text: chunks.join(''), requestId, ...(accountId && { accountId }) };
          case 'error': {
            const code = WRAPPER_EVENT_FAILURES.has(data.code) ? data.code : 'provider_error';
            if (data.run_id) await remember(data.run_id);
            if ((code === 'busy') === wrapperStarted) throw new Error('Unexpected gateway error event');
            throw new GatewayError(code, `Wrapper error: ${code}`, { requestId });
          }
        }
      }
      if (wrapper || !chunks.length) throw new Error('SSE ended before completion');
      return { text: chunks.join(''), requestId };
    } catch (error) {
      if (!wrapper && settled) return { text: chunks.join(''), requestId };
      if (error instanceof GatewayError) throw error;
      const timedOut = requestSignal.reason?.name === 'TimeoutError';
      const canceled = signal?.aborted;
      const provider = profile.provider ?? profile.model;
      throw new GatewayError(timedOut ? 'timeout' : canceled ? 'aborted' : 'response_lost',
        `Gateway ${provider}: ${timedOut ? 'deadline exceeded' : canceled ? 'request canceled' : 'completion could not be verified'}`,
        { uncertain: true, requestId });
    } finally {
      clearTimeout(settleTimer);
      controller.abort();
    }
  }

  generate.lookupAttempt = async function lookupAttempt({ attemptId, profile, token, signal, timeoutSeconds = 5 }) {
    signal?.throwIfAborted();
    if (profile.transport !== 'ai-cli-wrapper') {
      return { found: false, unsupported: true, code: 'lookup_unsupported' };
    }
    const controller = new AbortController();
    const limitSeconds = Math.min(timeoutSeconds, profile.timeoutSeconds ?? timeoutSeconds);
    const requestSignal = deadline(signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal, Math.ceil(limitSeconds * 1000));
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const url = `${profile.baseUrl}/v1/attempts/${encodeURIComponent(attemptId)}?workspace_id=${encodeURIComponent(profile.workspaceId)}`;
    try {
      const response = await fetchFn(url, { method: 'GET', redirect: 'manual', headers, signal: requestSignal });
      if (response.status === 404) {
        await response.body?.cancel().catch(() => {});
        return { found: false, status: 404, code: 'attempt_not_found' };
      }
      const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
      if (response.status === 200 && contentType.includes('application/json')) {
        const data = JSON.parse(await readResponse(response.body, MAX_WIRE_BYTES));
        const attempt = normalizeGatewayAttempt(data, {
          attemptId,
          profile,
          workspaceId: profile.workspaceId,
          provider: profile.provider,
        });
        return { found: true, status: 200, attempt };
      }
      await response.body?.cancel().catch(() => {});
      return {
        found: false,
        status: response.status,
        uncertain: true,
        code: `http_${response.status}`,
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      const timedOut = requestSignal.reason?.name === 'TimeoutError';
      return {
        found: false,
        uncertain: true,
        code: timedOut ? 'lookup_timeout' : 'lookup_failed',
      };
    } finally {
      controller.abort();
    }
  };

  generate.parallelCapacity = async function parallelCapacity({ profile, token, signal }) {
    return serviceParallelCapacity(fetchFn, profile, token, signal);
  };

  return generate;
}
