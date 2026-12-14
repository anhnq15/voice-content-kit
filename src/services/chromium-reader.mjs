import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { deadline, untilAborted } from '../adapters/http.mjs';
import { registerMediaSubprocess, withMediaHostLock } from './host-lock.mjs';

const BWRAP = '/usr/bin/bwrap';
const BROWSER = '/usr/lib/chromium/chromium';

export const chromiumError = (code) => Object.assign(new Error(code), { code });

async function sandboxCommand(browserBin) {
  const browser = browserBin ?? BROWSER;
  if (process.platform !== 'linux' || !isAbsolute(browser)
      || !['/usr/lib/', '/opt/contentkit-reader/'].some((prefix) => resolve(browser).startsWith(prefix))) {
    throw chromiumError('chromium_isolation_unavailable');
  }
  try {
    await Promise.all([access(BWRAP, constants.X_OK), access(browser, constants.X_OK)]);
  } catch {
    throw chromiumError('chromium_isolation_unavailable');
  }
  return [
    '--unshare-all', '--unshare-user', '--disable-userns', '--die-with-parent', '--clearenv',
    '--ro-bind', '/usr', '/usr',
    '--tmpfs', '/usr/local',
    '--ro-bind-try', '/opt/contentkit-reader', '/opt/contentkit-reader',
    '--ro-bind-try', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
    '--ro-bind-try', '/etc/fonts', '/etc/fonts',
    '--proc', '/proc', '--dev', '/dev',
    '--tmpfs', '/tmp', '--dir', '/tmp/home', '--chdir', '/tmp',
    '--setenv', 'HOME', '/tmp/home', '--setenv', 'PATH', '/usr/bin',
    '--setenv', 'LANG', 'C.UTF-8',
    // Browser and its renderers all run inside the outer filesystem, PID and network sandbox.
    '--', browser, '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--disable-background-networking', '--disable-extensions', '--disable-sync', '--no-first-run',
    '--disable-breakpad', '--no-default-browser-check', '--disable-component-update',
    '--remote-debugging-pipe', '--user-data-dir=/tmp/chromium-profile', 'about:blank',
  ];
}

function connectPipe(child, signal, frameLimit) {
  const incoming = child.stdio[4];
  const outgoing = child.stdio[3];
  const pending = new Map();
  let listener;
  let sequence = 0;
  let fragments = [];
  let size = 0;
  let failure;

  function fail(error) {
    failure ??= error;
    for (const { reject } of pending.values()) reject(failure);
    pending.clear();
  }
  function receive(chunk) {
    if (failure) return;
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(0, start);
      const fragment = chunk.subarray(start, end === -1 ? chunk.length : end);
      size += fragment.length;
      if (size > frameLimit) {
        fail(chromiumError('chromium_byte_limit'));
        return;
      }
      fragments.push(fragment);
      if (end === -1) return;
      let message;
      try {
        message = JSON.parse(Buffer.concat(fragments, size).toString('utf8'));
      } catch {
        fail(chromiumError('chromium_protocol_error'));
        return;
      }
      fragments = [];
      size = 0;
      start = end + 1;
      const entry = pending.get(message.id);
      if (entry) {
        pending.delete(message.id);
        if (message.error) entry.reject(chromiumError('chromium_protocol_error'));
        else entry.resolve(message.result);
      } else if (message.method) {
        listener?.(message);
      }
    }
  }

  incoming.on('data', receive);
  incoming.on('error', () => fail(chromiumError('chromium_isolation_unavailable')));
  outgoing.on('error', () => fail(chromiumError('chromium_isolation_unavailable')));
  incoming.once('end', () => fail(chromiumError('chromium_isolation_unavailable')));

  return {
    onEvent(fn) { listener = fn; },
    async send(method, params = {}, sessionId) {
      signal.throwIfAborted();
      if (failure) throw failure;
      const id = ++sequence;
      try {
        return await untilAborted(new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
          outgoing.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
        }), signal);
      } finally {
        pending.delete(id);
      }
    },
  };
}

async function renderPage(protocol, url, { signal, loadResource, maxBytes, settleMs }) {
  const { browserContextId } = await protocol.send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await protocol.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await protocol.send('Target.attachToTarget', { targetId, flatten: true });
  const requested = new Set();
  const active = new Set();
  let requestFailure;
  const documentLoaded = new Promise((resolve) => {
    protocol.onEvent((message) => {
      if (message.sessionId !== sessionId) return;
      if (message.method === 'Page.loadEventFired') resolve();
      if (message.method !== 'Fetch.requestPaused') return;
      const { requestId, request, resourceType } = message.params;
      const operation = (async () => {
        try {
          const resource = await loadResource(request, resourceType);
          if (resourceType === 'Document') requested.add(resource.url);
          await protocol.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: resource.status,
            responseHeaders: Object.entries(resource.headers).map(([name, value]) => ({ name, value })),
            body: resource.body.toString('base64'),
          }, sessionId);
        } catch (error) {
          if (error.code !== 'chromium_resource_unsupported') requestFailure ??= error;
          await protocol.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, sessionId)
            .catch(() => {});
        }
      })();
      active.add(operation);
      void operation.finally(() => active.delete(operation));
    });
  });

  await protocol.send('Page.enable', {}, sessionId);
  await protocol.send('Network.setBypassServiceWorker', { bypass: true }, sessionId);
  await protocol.send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
  await protocol.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
  const navigation = await protocol.send('Page.navigate', { url }, sessionId);
  if (requestFailure) throw requestFailure;
  if (navigation.errorText) throw chromiumError('chromium_navigation_failed');
  await untilAborted(documentLoaded, signal);
  await delay(settleMs, undefined, { signal });
  await untilAborted(Promise.all(active), signal);
  if (requestFailure) throw requestFailure;
  const { frameTree } = await protocol.send('Page.getFrameTree', {}, sessionId);
  const { executionContextId } = await protocol.send('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id, worldName: 'contentkit-reader',
  }, sessionId);
  const evaluation = await protocol.send('Runtime.evaluate', {
    contextId: executionContextId,
    expression: `(() => {
      const html = document.documentElement?.outerHTML ?? '';
      return { url: location.href, html: html.length <= ${maxBytes} ? html : null };
    })()`,
    returnByValue: true,
  }, sessionId);
  const result = evaluation.result?.value;
  if (requestFailure) throw requestFailure;
  if (!result || !requested.has(result.url.split('#')[0])) throw chromiumError('chromium_navigation_failed');
  if (result.html === null || Buffer.byteLength(result.html, 'utf8') > maxBytes) {
    throw chromiumError('chromium_byte_limit');
  }
  await protocol.send('Target.disposeBrowserContext', { browserContextId });
  return { finalUrl: result.url, body: result.html };
}

export async function runIsolatedChromium(url, options) {
  const args = await sandboxCommand(options.browserBin);
  options.signal.throwIfAborted();
  const child = spawn(BWRAP, args, {
    detached: true, env: {}, cwd: '/', stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
  });
  const done = new Promise((resolve) => {
    child.once('error', resolve);
    child.once('close', resolve);
  });
  function stop() {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    // Closing the namespace init also kills every descendant in its PID namespace.
    try { process.kill(-child.pid, 'SIGKILL'); } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  const unregister = registerMediaSubprocess({ pgid: child.pid, kill: stop, done });
  const protocol = connectPipe(child, options.signal, options.maxBytes * 6 + 65536);
  try {
    const result = await renderPage(protocol, url, options);
    // Let the browser exit and the namespace init reap children on the successful path.
    void protocol.send('Browser.close').catch(() => {});
    await Promise.race([done, delay(400, undefined, { ref: false })]);
    return result;
  } finally {
    try {
      stop();
      await done;
    } finally {
      unregister();
    }
  }
}

export async function readInChromium(config, url, { signal, createLoader, runBrowser = runIsolatedChromium }) {
  const settings = config.source.chromium;
  const readerSignal = deadline(signal, settings.timeoutMs ?? 5000);
  return withMediaHostLock({
    ownerKind: 'chromium-reader',
    env: config.env,
    waitTimeoutMs: settings.lockWaitMs ?? 0,
    signal: readerSignal,
  }, (_lease, scopedSignal) => runBrowser(url, {
    loadResource: createLoader(scopedSignal),
    browserBin: settings.browserBin,
    maxBytes: settings.maxBytes ?? 2_000_000,
    settleMs: settings.settleMs ?? 250,
    signal: scopedSignal,
  }));
}
