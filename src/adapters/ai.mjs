import { deadline, readResponse, responseChunks } from './http.mjs';

const MAX_WIRE_BYTES = 12_000_000;
const MAX_TEXT_BYTES = 2_000_000;
const SAFE_REJECTIONS = new Set([400, 401, 403, 422, 429]);
const WRAPPER_FAILURES = {
  502: ['invalid_workspace', 'start_failed', 'output_limit', 'provider_failed', 'empty_output'],
  503: ['binary_missing', 'credential_missing', 'settings_missing'],
  504: ['timeout'],
};
const WRAPPER_EVENT_FAILURES = new Set(['busy', ...Object.values(WRAPPER_FAILURES).flat()]);

export class GatewayError extends Error {
  constructor(code, message, { uncertain = false, requestId } = {}) {
    super(message);
    this.name = 'GatewayError';
    this.code = code;
    this.uncertain = uncertain;
    this.requestId = requestId;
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

export function createGateway(fetchFn = fetch) {
  return async function generate({ prompt, profile, token, signal, onDelta, onStarted }) {
    signal?.throwIfAborted();
    const wrapper = profile.transport === 'ai-cli-wrapper';
    const controller = new AbortController();
    const requestSignal = deadline(signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal, Math.ceil(profile.timeoutSeconds * 1000));
    const endpoint = wrapper ? 'v1/runs' : 'v1/chat/completions';
    const body = wrapper
      ? { workspace_id: profile.workspaceId, provider: profile.provider, agent: profile.agent, prompt, stream: profile.stream }
      : { model: profile.model, messages: [{ role: 'user', content: prompt }], stream: profile.stream };
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (!wrapper && profile.projectRef) headers['X-Project'] = profile.projectRef;

    let requestId;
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
      await onStarted?.(id);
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
      const response = await fetchFn(`${profile.baseUrl}/${endpoint}`, {
        method: 'POST', redirect: 'manual', headers, body: JSON.stringify(body), signal: requestSignal,
      });
      if (!response.ok) {
        let code = response.status === 429 ? 'busy' : `http_${response.status}`;
        let rejected = SAFE_REJECTIONS.has(response.status);
        const expected = wrapper ? WRAPPER_FAILURES[response.status] : undefined;
        if (expected && response.headers.get('content-type')?.includes('application/json')) {
          try {
            const reported = JSON.parse(await readResponse(response.body, 8192)).detail?.code;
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
        throw new GatewayError(code, `Gateway HTTP ${response.status}`, {
          uncertain: !rejected,
        });
      }
      if (!profile.stream) {
        const data = JSON.parse(await readResponse(response.body, MAX_WIRE_BYTES));
        if (wrapper) {
          await remember(data.run_id);
          if (data.provider !== profile.provider) throw new Error('Gateway returned an unexpected provider');
          await append(data.text);
        } else {
          if (data.id !== undefined) await remember(data.id);
          await append(data.choices?.[0]?.message?.content);
        }
        return { text: chunks.join(''), requestId };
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
            return { text: chunks.join(''), requestId };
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
  };
}
