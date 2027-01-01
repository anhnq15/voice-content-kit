import { randomUUID } from 'node:crypto';
import { GatewayError } from '../adapters/ai.mjs';
import { validate } from '../contracts/index.mjs';
import { styleReport } from './visual-styles.mjs';

export const REQUEST_ID_RE = /^\S{1,128}$/;
const ERROR_CODE_RE = /^[a-z][a-z0-9_.-]{0,63}$/;
const RETRYABLE_GATEWAY_CODES = new Set([
  'busy',
  'timeout',
  'http_502',
  'http_503',
  'http_504',
  'response_lost',
]);

export class CliError extends Error {
  constructor(code, message, { exitCode = 4, retryable = false, details, runId } = {}) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.exitCode = exitCode;
    this.retryable = retryable;
    if (details !== undefined) this.details = details;
    if (runId !== undefined) this.runId = runId;
  }
}

export function generateRequestId() {
  return `req-${randomUUID()}`;
}

export function isValidId(value) {
  return typeof value === 'string' && REQUEST_ID_RE.test(value);
}

export function assertValidId(optionName, value) {
  if (!isValidId(value)) {
    throw new CliError('invalid_arguments', `--${optionName} must be 1-128 non-whitespace characters`, {
      exitCode: 2,
      retryable: false,
    });
  }
  return value;
}

export function collectSecretsFromConfig(config) {
  const secrets = [];
  if (!config?.env) return secrets;
  const candidates = [
    ...(config.aiProfiles ? Object.values(config.aiProfiles) : []),
    ...(config.ai ? [config.ai] : []),
  ];
  for (const profile of candidates) {
    if (profile?.tokenEnv && typeof config.env[profile.tokenEnv] === 'string' && config.env[profile.tokenEnv].length >= 4) {
      secrets.push(config.env[profile.tokenEnv]);
    }
  }
  const firecrawlEnv = config.source?.firecrawl?.tokenEnv;
  if (firecrawlEnv && typeof config.env[firecrawlEnv] === 'string' && config.env[firecrawlEnv].length >= 4) {
    secrets.push(config.env[firecrawlEnv]);
  }
  const youtubeKey = config.env.CONTENTKIT_YOUTUBE_API_KEY;
  if (typeof youtubeKey === 'string' && youtubeKey.length >= 4) {
    // The key travels in a query string, so an error text can hold its encoded form.
    secrets.push(encodeURIComponent(youtubeKey), youtubeKey);
  }
  const { CONTENTKIT_DATAFORSEO_LOGIN: login, CONTENTKIT_DATAFORSEO_PASSWORD: password } = config.env;
  if (login && password) secrets.push(Buffer.from(`${login}:${password}`).toString('base64'));
  secrets.push(...[login, password].filter((value) => typeof value === 'string' && value.length >= 4));
  return [...new Set(secrets)];
}

function redactCredentials(text) {
  return text
    .replace(/\bBearer\s+[^\s"']+/gi, 'Bearer [REDACTED]')
    .replace(/\bAuthorization\s*[:=]\s*[^\r\n,;]+/gi, 'Authorization: [REDACTED]')
    .replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1[REDACTED]:[REDACTED]@')
    // `key` as a query parameter, plain or percent-encoded; `sourceKey=` and `topic_key=` are kept.
    .replace(/(?<=^|[\s"'`(?&]|%3[Ff]|%26)key(?:=|%3[Dd])[^&\s"'`<>)]+/g, 'key=[REDACTED]');
}

/** Redact every string inside error details; structure, numbers and ordinary paths stay as they are. */
function redactDetails(value, secrets) {
  if (typeof value === 'string') {
    const text = secrets.reduce((result, secret) => (
      typeof secret === 'string' && secret.length >= 4 ? result.split(secret).join('[REDACTED]') : result), value);
    return redactCredentials(text);
  }
  if (Array.isArray(value)) return value.map((item) => redactDetails(item, secrets));
  if (value && typeof value === 'object' && typeof value.toJSON !== 'function') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDetails(item, secrets)]));
  }
  return value;
}

export function sanitizeMessage(raw, { secrets = [], sensitiveValues = [], sensitivePaths = [] } = {}) {
  let text = typeof raw === 'string' ? raw : String(raw ?? 'Command failed');

  // Redact explicit secret values and sensitive raw source/prompt values.
  for (const secret of [...secrets, ...sensitiveValues]) {
    if (typeof secret === 'string' && secret.length >= 4) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  for (const pathItem of sensitivePaths) {
    if (typeof pathItem === 'string' && pathItem.length >= 4) {
      text = text.split(pathItem).join('[REDACTED_PATH]');
    }
  }

  // Redact bearer tokens, authorization headers, URL credentials, and sensitive profile paths.
  text = redactCredentials(text)
    .replace(/(?:~|\/Users\/[^/\s]+|\/home\/[^/\s]+|[A-Za-z]:\\Users\\[^\\\s]+)(?:[/\\](?:\.ssh|\.aws|\.gnupg|\.config|Library\/Application Support|AppData|cookies|profiles?)[^\s"']*)/gi, '[REDACTED_PATH]')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ')
    .trim();

  if (!text || !/\S/.test(text)) return 'Command failed';
  if (text.length > 2000) return `${text.slice(0, 1997)}...`;
  return text;
}

function normalizeErrorCode(raw, fallback = 'execution_error') {
  if (typeof raw === 'string') {
    const lower = raw.toLowerCase().replace(/[^a-z0-9_.-]+/g, '_').replace(/^[^a-z]+/, '');
    if (ERROR_CODE_RE.test(lower)) return lower;
  }
  return fallback;
}

export function classifyError(error, redactionContext = {}) {
  const message = sanitizeMessage(error?.message ?? String(error), redactionContext);

  if (error instanceof CliError) {
    return {
      exitCode: error.exitCode,
      code: normalizeErrorCode(error.code, 'execution_error'),
      message,
      retryable: Boolean(error.retryable),
      ...(error.details ? { details: redactDetails(error.details, redactionContext.secrets ?? []) } : {}),
    };
  }

  if (error?.sourceSecurity === true || error?.name === 'SourceSecurityError') {
    return {
      exitCode: 2,
      code: normalizeErrorCode(error.code, 'unsafe_source'),
      message,
      retryable: false,
    };
  }

  if (typeof error?.code === 'string' && (error.code.startsWith('ERR_PARSE_ARGS') || error.code === 'ERR_INVALID_URL')) {
    return { exitCode: 2, code: 'invalid_arguments', message, retryable: false };
  }

  if (error instanceof SyntaxError) {
    return { exitCode: 2, code: 'invalid_json', message, retryable: false };
  }

  if (error instanceof GatewayError) {
    const code = normalizeErrorCode(error.code, 'gateway_error');
    if (code === 'reconcile_pending' || code === 'completed_payload_missing' || code === 'attempt_conflict') {
      return {
        exitCode: 3,
        code,
        message,
        retryable: false,
      };
    }
    return {
      exitCode: 4,
      code,
      message,
      retryable: RETRYABLE_GATEWAY_CODES.has(code),
    };
  }

  if (error?.code === 'ENOENT') {
    return { exitCode: 3, code: 'not_found', message, retryable: false };
  }

  const rawMsg = typeof error?.message === 'string' ? error.message : '';

  if (/dispatch_unknown|resend-unknown/i.test(rawMsg)) {
    return { exitCode: 3, code: 'dispatch_unknown', message, retryable: false };
  }
  if (/active in another/i.test(rawMsg)) {
    return { exitCode: 3, code: 'run_active', message, retryable: true };
  }
  if (/requires a committed plan/i.test(rawMsg)) {
    return { exitCode: 3, code: 'precondition_failed', message, retryable: false };
  }
  if (/Duplicate template/i.test(rawMsg)) {
    return { exitCode: 3, code: 'conflict', message, retryable: false };
  }
  if (/Missing or invalid environment variable/i.test(rawMsg)) {
    return { exitCode: 3, code: 'credential_missing', message, retryable: false };
  }
  if (/Configure a VieNeu voice profile|Voice reference|captions\.modelPath|Caption language|Executable unavailable|Configure tools\.browserBin|tts modelRevision is required/i.test(rawMsg)) {
    return { exitCode: 3, code: 'preflight_failed', message, retryable: false };
  }
  if (
    /Invalid run ID|is required|was provided twice|Unknown command|Unknown voice profile|Expected templates|Provide exactly one|Use --run-id or --plan|Template does not support|must be 1-128|mutually exclusive|Source file must be|Source file is outside|Source URL must|Source is empty|--output must be/i.test(rawMsg)
    || /^(?:request|config|plan|template|publish-meta|artifact-manifest)[/\s]/i.test(rawMsg)
  ) {
    return { exitCode: 2, code: 'invalid_arguments', message, retryable: false };
  }

  return { exitCode: 4, code: 'execution_error', message, retryable: false };
}

export function successEnvelope(requestId, data) {
  const safeId = isValidId(requestId) ? requestId : generateRequestId();
  const payload = data && typeof data === 'object' && !Array.isArray(data) ? data : { result: data };
  return validate('command-result/v1', {
    schemaVersion: 1,
    requestId: safeId,
    ok: true,
    data: payload,
  });
}

export function errorEnvelope(requestId, { code, message, retryable, details }) {
  const safeId = isValidId(requestId) ? requestId : generateRequestId();
  const error = {
    code: normalizeErrorCode(code, 'execution_error'),
    message: sanitizeMessage(message),
    retryable: Boolean(retryable),
    ...(details && typeof details === 'object' && !Array.isArray(details) ? { details } : {}),
  };
  return validate('command-result/v1', {
    schemaVersion: 1,
    requestId: safeId,
    ok: false,
    error,
  });
}

export function createProgressEmitter(requestId, stream = process.stderr) {
  const safeId = isValidId(requestId) ? requestId : generateRequestId();
  return function emit(stage, { level = 'info', runId, message, at = new Date().toISOString() } = {}) {
    const event = {
      requestId: safeId,
      stage: String(stage),
      at,
      level,
      ...(runId ? { runId } : {}),
      ...(message ? { message: sanitizeMessage(message) } : {}),
    };
    stream.write(JSON.stringify(event) + '\n');
  };
}

export function formatRunStatusData(run, record = null) {
  if (run?.state === 'skipped') {
    return {
      runId: run.holdingRunId ?? run.runId,
      state: 'skipped',
      skipped: true,
      reason: run.reason ?? run.dedupReason ?? 'dedup_reserved',
      dedupReason: run.dedupReason ?? run.reason ?? 'dedup_reserved',
      holdingRunId: run.holdingRunId ?? run.runId,
      holdingStatus: run.holdingStatus ?? null,
      workflowScope: run.workflowScope,
      dedupPolicy: run.dedupPolicy,
      sourceKey: run.sourceKey,
      sourceHash: run.sourceHash,
      templateId: run.templateId,
      templateVersion: run.templateVersion ?? null,
      language: run.language,
      ...(run.artifactId ? { artifactId: run.artifactId } : {}),
      ...(run.warnings && { warnings: run.warnings }),
      ...(record?.command ? { command: record.command } : {}),
      ...(record?.requestId ? { commandRequestId: record.requestId } : {}),
      ...(record?.correlationId ? { correlationId: record.correlationId } : {}),
    };
  }
  if (!run && record?.state === 'skipped') {
    return {
      runId: record.holdingRunId ?? record.runId,
      state: 'skipped',
      skipped: true,
      reason: record.dedupReason ?? 'dedup_reserved',
      dedupReason: record.dedupReason ?? 'dedup_reserved',
      holdingRunId: record.holdingRunId ?? record.runId,
      holdingStatus: record.holdingStatus ?? null,
      ...(record.workflowScope ? { workflowScope: record.workflowScope } : {}),
      ...(record.dedupPolicy ? { dedupPolicy: record.dedupPolicy } : {}),
      ...(record.sourceKey ? { sourceKey: record.sourceKey } : {}),
      ...(record.sourceHash ? { sourceHash: record.sourceHash } : {}),
      ...(record.templateId ? { templateId: record.templateId } : {}),
      ...(record.templateVersion !== undefined ? { templateVersion: record.templateVersion } : {}),
      ...(record.language ? { language: record.language } : {}),
      ...(record.artifactId ? { artifactId: record.artifactId } : {}),
      ...(record.warnings && { warnings: record.warnings }),
      ...(record.command ? { command: record.command } : {}),
      ...(record.requestId ? { commandRequestId: record.requestId } : {}),
      ...(record.correlationId ? { correlationId: record.correlationId } : {}),
      ...(record.updatedAt ? { updatedAt: record.updatedAt } : {}),
    };
  }
  const latestAttempt = Array.isArray(run?.attempts) && run.attempts.length
    ? run.attempts.at(-1)
    : undefined;
  const runId = run?.id ?? record?.runId;
  const artifactId = run?.artifactId ?? run?.video?.artifactId;
  const isCleaned = run?.state === 'cleaned';
  const manifestPath = isCleaned ? undefined : run?.video?.manifestPath;
  const isRendered = !isCleaned && run?.video?.state === 'completed' && Boolean(artifactId);
  const state = isCleaned ? 'cleaned' : (isRendered ? 'rendered' : (run?.state ?? record?.state ?? 'unknown'));
  const commandRequestId = run?.commandRequestId ?? record?.requestId;
  const correlationId = run?.correlationId ?? latestAttempt?.correlationId ?? record?.correlationId;
  const attemptId = latestAttempt?.id;
  const overlay = run?.video?.settings?.overlayReport;
  const warnings = [
    ...(run?.generation?.trend?.warnings ?? []),
    ...(run?.generation?.guidance?.warnings ?? []),
    ...(overlay && !overlay.caption ? overlay.warnings.map((code) => ({ code })) : []),
  ];
  const gatewayRunId = run?.gatewayRunId ?? latestAttempt?.gatewayRunId ?? latestAttempt?.requestId;
  // The source window, the kept plan and the repair feedback stay inside the run.
  const { window: _window, best: _best, feedback: _feedback, secondsPerWord: _pace, ...durationPolicy } = run?.generation?.durationPolicy ?? {};

  const pinnedBrand = run?.generation?.brand;
  const drawn = run?.video?.settings?.brandReport;
  // A logo and an outro are named only when a video shows them.
  const brand = pinnedBrand && {
    hash: pinnedBrand.hash,
    ...(pinnedBrand.label !== undefined && { label: pinnedBrand.label }),
    ...drawn,
    warnings: [...new Set([...pinnedBrand.warnings, ...(drawn?.warnings ?? [])])],
  };

  return {
    runId,
    state,
    snapshotReady: Boolean(run),
    ...(run?.presentation && { presentation: run.presentation }),
    ...(durationPolicy.policy && { durationPolicy }),
    ...(run?.generation?.guidance && {
      guidanceDigest: run.generation.guidance.digest, guidanceIds: run.generation.guidance.ids,
    }),
    ...(warnings.length && { warnings }),
    // Only a run with a custom position: everything else is drawn at the defaults.
    ...(overlay?.caption && { overlayLayout: overlay }),
    ...(brand && { brand }),
    ...styleReport(run?.generation),
    needsReconciliation: !run || state === 'dispatch_unknown' || state === 'dispatching',
    ...(record?.command ? { command: record.command } : {}),
    ...(commandRequestId ? { commandRequestId } : {}),
    ...(correlationId ? { correlationId } : {}),
    ...(attemptId ? { attemptId } : {}),
    ...(latestAttempt?.accountId ? { gatewayAccountId: latestAttempt.accountId } : {}),
    ...(gatewayRunId ? { gatewayRunId } : {}),
    ...(run?.sourceKey ? { sourceKey: run.sourceKey } : {}),
    ...(run?.workflowScope ? { workflowScope: run.workflowScope } : {}),
    ...(run?.dedupPolicy ? { dedupPolicy: run.dedupPolicy } : {}),
    ...(artifactId ? { artifactId } : {}),
    ...(manifestPath ? { manifestPath } : {}),
    ...(run?.lineage ? { lineage: run.lineage } : {}),
    ...(latestAttempt?.gatewayState ? { gatewayState: latestAttempt.gatewayState } : {}),
    ...(state === 'dispatch_unknown' && latestAttempt?.code ? { reconcileCode: latestAttempt.code } : {}),
    ...(run?.updatedAt ?? record?.updatedAt ? { updatedAt: run?.updatedAt ?? record?.updatedAt } : {}),
    ...(run?.artifacts ? { artifacts: run.artifacts } : {}),
    ...(run?.video ? { video: run.video } : {}),
    ...(run?.cleanup ? { cleanup: run.cleanup } : {}),
    run: run ?? null,
  };
}
