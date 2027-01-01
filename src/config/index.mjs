import { realpath } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { parse } from 'yaml';
import { validate } from '../contracts/index.mjs';
import { readBounded } from '../services/files.mjs';
import { ENV_LOCK_TOKEN } from '../services/host-lock.mjs';

export const defaultProfile = {
  transport: 'ai-cli-wrapper',
  baseUrl: 'http://127.0.0.1:8893',
  workspaceId: 'demo',
  provider: 'demo',
  stream: false,
};

export const DEFAULT_FAILOVER_ALLOWLIST = [
  'binary_missing',
  'settings_missing',
  'credential_missing',
  'account_unavailable',
  'disabled',
  'not_authenticated',
  'start_failed',
  'provider_failed',
  'usage_limit_exceeded',
  'rate_limited',
  'empty_output',
];

export const DEFAULT_RECONCILE_POLICY = {
  busyRetries: 0,
  busyRetryDelayMs: 100,
  lookupPollAttempts: 3,
  lookupPollIntervalMs: 50,
  lookupTimeoutSeconds: 5,
};

export function gatewayBase(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('ai.baseUrl must be an HTTP(S) URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('ai.baseUrl must be an HTTP(S) URL without credentials, query or fragment');
  }
  url.pathname = url.pathname.replace(/\/(?:v1\/(?:runs|chat\/completions)\/?)?$/, '').replace(/\/+$/, '');
  return url.href.replace(/\/$/, '');
}

function copyEnv(env) {
  const copy = { ...env };
  // `process.env` ignores case on Windows but a plain copy does not, and the variable is usually named `Path` there.
  if (process.platform === 'win32' && !Object.hasOwn(copy, 'PATH') && env.PATH !== undefined) {
    for (const name of Object.keys(copy)) if (name.toUpperCase() === 'PATH') delete copy[name];
    copy.PATH = env.PATH;
  }
  return copy;
}

/** Names of the variables that hold a secret of this config. No child process may receive them. */
export function secretEnvNames(config) {
  const profiles = [
    config.ai, ...Object.values(config.aiProfiles ?? {}), ...(config.aiRouting?.candidates ?? []),
    config.source?.firecrawl,
  ];
  return [...new Set([
    'CONTENTKIT_YOUTUBE_API_KEY', 'CONTENTKIT_DATAFORSEO_LOGIN', 'CONTENTKIT_DATAFORSEO_PASSWORD', ENV_LOCK_TOKEN, ...profiles.map((profile) => profile?.tokenEnv).filter(Boolean),
  ])];
}

/** Remove those variables from `target`, which children without an explicit `env` inherit. `config.env` keeps them. */
export function detachSecretEnv(config, target = process.env) {
  for (const name of secretEnvNames(config)) delete target[name];
}

export async function loadConfig(path = 'contentkit.yaml', { cwd = process.cwd(), env: sourceEnv = process.env } = {}) {
  const env = copyEnv(sourceEnv);
  const configPath = resolve(cwd, path);
  const text = (await readBounded(await realpath(configPath), 128_000)).toString('utf8');
  const raw = validate('config/v1', parse(text, { maxAliasCount: 0 }), configPath);
  const root = dirname(configPath);
  const paths = {};
  for (const [key, fallback] of Object.entries({
    inputDirs: ['inputs'], assetDirs: ['assets'], templateDirs: ['templates'],
    runsDir: 'data/runs', cacheDir: 'data/cache', outputDir: 'exports', chibiProfiles: 'chibi-profiles.json',
  })) {
    const value = raw.paths?.[key] ?? fallback;
    paths[key] = Array.isArray(value) ? value.map((item) => resolve(root, item)) : resolve(root, value);
  }
  const dataRoot = dirname(paths.runsDir);
  paths.historyDb = env.CONTENTKIT_HISTORY_DB
    ? resolve(cwd, env.CONTENTKIT_HISTORY_DB)
    : (raw.paths?.historyDb
      ? resolve(root, raw.paths.historyDb)
      : resolve(dataRoot, 'state', 'history.db'));
  paths.receiptsDir = env.CONTENTKIT_RECEIPTS_DIR
    ? resolve(cwd, env.CONTENTKIT_RECEIPTS_DIR)
    : (raw.paths?.receiptsDir
      ? resolve(root, raw.paths.receiptsDir)
      : resolve(dataRoot, 'receipts'));
  paths.pinsDir = env.CONTENTKIT_PINS_DIR
    ? resolve(cwd, env.CONTENTKIT_PINS_DIR)
    : (raw.paths?.pinsDir
      ? resolve(root, raw.paths.pinsDir)
      : resolve(dataRoot, 'pins'));
  paths.cleanupDir = env.CONTENTKIT_CLEANUP_DIR
    ? resolve(cwd, env.CONTENTKIT_CLEANUP_DIR)
    : (raw.paths?.cleanupDir
      ? resolve(root, raw.paths.cleanupDir)
      : (raw.cleanup?.cleanupDir
        ? resolve(root, raw.cleanup.cleanupDir)
        : resolve(dataRoot, 'state', 'cleanup')));
  paths.trendsDir = resolve(dataRoot, 'trends');
  paths.seriesDir = resolve(dataRoot, 'series');
  const trends = {
    adapters: ['google-trends-rss', 'feed-cooccurrence', 'github-trending', 'hackernews', 'autocomplete',
      'youtube-search', 'own-performance'],
    geo: 'VN',
    validityHours: 24,
    research: 'preferred',
    recoveryPollSeconds: 15,
    ...raw.trends,
    dataforseo: {
      maxRequestsPerRun: 12,
      dailyBudgetUsd: 1,
      locationCode: 2704, // Vietnam
      languageCode: 'vi',
      ...raw.trends?.dataforseo,
    },
  };
  const cleanup = {
    orphanDays: raw.cleanup?.orphanDays ?? 7,
    wavCacheDays: raw.cleanup?.wavCacheDays ?? 14,
    cleanupDir: paths.cleanupDir,
  };
  const dedup = {
    workflowScope: raw.dedup?.workflowScope ?? 'default',
    policy: raw.dedup?.policy === 'source_only' ? 'source_only' : 'default',
    releaseOnVerifiedPreEffectFailure: Boolean(raw.dedup?.releaseOnVerifiedPreEffectFailure),
  };
  const profiles = raw.ai?.profiles ?? { wrapper: defaultProfile };
  const profileId = env.CONTENTKIT_AI_PROFILE ?? raw.ai?.active ?? 'wrapper';
  if (!Object.hasOwn(profiles, profileId)) throw new Error(`ai.active selects unknown profile ${profileId}`);
  const normalizeProfile = (id, profile) => ({
    timeoutSeconds: 120, stream: false, ...profile, profileId: id,
    baseUrl: gatewayBase(env.CONTENTKIT_AI_BASE_URL ?? profile.baseUrl),
  });
  const aiProfiles = Object.fromEntries(
    Object.entries(profiles).map(([id, profile]) => [id, normalizeProfile(id, profile)]),
  );
  const orderIds = env.CONTENTKIT_AI_PROFILE
    ? [profileId]
    : (raw.ai?.order ?? [profileId]);
  for (const id of orderIds) {
    if (!Object.hasOwn(aiProfiles, id)) throw new Error(`ai.order selects unknown profile ${id}`);
  }
  const aiRouting = {
    strategy: env.CONTENTKIT_AI_PROFILE ? 'fixed' : (raw.ai?.strategy ?? 'fixed'),
    candidates: orderIds.map((id) => aiProfiles[id]),
    failoverAllowlist: raw.ai?.failoverAllowlist ?? [...DEFAULT_FAILOVER_ALLOWLIST],
    failoverAfterRepairExhausted: Boolean(raw.ai?.failoverAfterRepairExhausted),
    ...(raw.ai?.maxFailovers !== undefined ? { maxFailovers: raw.ai.maxFailovers } : {}),
    reconcile: {
      ...DEFAULT_RECONCILE_POLICY,
      ...(raw.ai?.reconcile ?? {}),
    },
  };
  const tools = {};
  for (const [key, fallback] of Object.entries({ ffmpegBin: 'ffmpeg', ffprobeBin: 'ffprobe', browserBin: null, whisperBin: 'whisper-cli' })) {
    const value = raw.tools?.[key] ?? fallback;
    tools[key] = value?.includes(sep) ? resolve(root, value) : value;
  }
  let tts;
  if (raw.tts) {
    const { defaultProfileByLanguage, defaultProfileByMode } = raw.tts;
    for (const id of Object.values(defaultProfileByLanguage)) {
      if (!Object.hasOwn(raw.tts.profiles, id)) throw new Error(`tts.defaultProfileByLanguage selects unknown profile ${id}`);
    }
    for (const id of Object.values(defaultProfileByMode ?? {})) {
      if (!Object.hasOwn(raw.tts.profiles, id)) throw new Error(`tts.defaultProfileByMode selects unknown profile ${id}`);
    }
    tts = {
      defaultProfileByLanguage,
      ...(defaultProfileByMode ? { defaultProfileByMode } : {}),
      profiles: Object.fromEntries(Object.entries(raw.tts.profiles).map(([id, profile]) => [id, {
        ...profile,
        model: profile.model.startsWith('.') ? resolve(root, profile.model) : profile.model,
        pythonBin: profile.pythonBin.includes(sep) ? resolve(root, profile.pythonBin) : profile.pythonBin,
        voice: profile.voice.kind === 'reference'
          ? { ...profile.voice, audioPath: resolve(root, profile.voice.audioPath) }
          : profile.voice,
      }])),
    };
  }
  const source = raw.source ? { ...raw.source } : {};
  if (source.chromium) {
    source.chromium = {
      ...source.chromium,
      ...(source.chromium.browserBin?.includes(sep)
        ? { browserBin: resolve(root, source.chromium.browserBin) }
        : {}),
    };
  }
  return {
    root, cwd, paths, dedup, cleanup, trends, tools, tts, render: raw.render, captions: raw.captions && {
      ...raw.captions,
      ...(raw.captions.modelPath && { modelPath: resolve(root, raw.captions.modelPath) }),
    }, source, capabilities: raw.capabilities ?? {}, env,
    generation: { maxPromptChars: 12000, repairAttempts: 0, ...raw.generation },
    ai: aiProfiles[profileId],
    aiProfiles,
    aiProfilePinned: Boolean(env.CONTENTKIT_AI_PROFILE),
    aiRouting,
  };
}

export function listAiAccountProfiles(config) {
  return Object.values(config.aiProfilePinned ? { pinned: config.ai } : config.aiProfiles ?? {})
    .filter(({ transport }) => transport === 'ai-cli-wrapper')
    .map(({ profileId, workspaceId, provider, accountPolicy }) => ({
      profileId, workspaceId, provider, ...(accountPolicy && { accountPolicy }),
    }));
}

export function resolveAiAccountProfile(config, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) {
    throw new Error('Expected a Voice Kit profile and account policy');
  }
  if (Object.hasOwn(override, 'provider')) {
    const { provider, workspaceId, model, ...accountPolicy } = override;
    if (config.ai?.transport !== 'ai-cli-wrapper'
      || !['codex', 'antigravity', 'claude'].includes(provider)
      || typeof workspaceId !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(workspaceId)
      || (model !== undefined && (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,119}$/.test(model)))) {
      throw new Error('Studio AI routing requires a Gateway connection, provider, workspace and valid model');
    }
    const hasAccountPolicy = Object.keys(accountPolicy).length > 0;
    if (hasAccountPolicy) validate('ai-account-policy/v1', accountPolicy, 'account policy');
    const { baseUrl, tokenEnv, timeoutSeconds, stream } = config.ai;
    return {
      transport: 'ai-cli-wrapper', baseUrl, tokenEnv, timeoutSeconds, stream, provider, workspaceId,
      ...(model && { model }), ...(hasAccountPolicy && { accountPolicy }),
    };
  }
  const { profileId, ...accountPolicy } = override;
  const profile = typeof profileId === 'string' && Object.hasOwn(config.aiProfiles ?? {}, profileId)
    ? config.aiProfiles[profileId] : undefined;
  if (profile?.transport !== 'ai-cli-wrapper' || (config.aiProfilePinned && profileId !== config.ai.profileId)) {
    throw new Error('Account policy requires an available ai-cli-wrapper profile');
  }
  validate('ai-account-policy/v1', accountPolicy, 'account policy');
  return { ...profile, accountPolicy };
}

export function resolveAiAccountProfiles(config, policy) {
  if (!Object.hasOwn(policy ?? {}, 'targets')) return [resolveAiAccountProfile(config, policy)];
  const { strategy, workspaceId, targets } = policy;
  if (!Array.isArray(targets) || targets.length < 1 || targets.length > 64
    || (strategy === 'priority' ? targets.length < 2
      : strategy === 'default' ? targets.length !== 1
        : strategy !== 'round-robin')
    || !targets.every((target) => target && typeof target.accountId === 'string')
    || new Set(targets.map(({ accountId }) => accountId)).size !== targets.length) {
    throw new Error('Invalid Studio account targets');
  }
  return targets.map(({ accountId, provider, model }) => ({
    ...resolveAiAccountProfile(config, {
      provider, workspaceId, model, strategy: 'fixed', accountIds: [accountId],
    }),
    profileId: accountId,
  }));
}

export function tokenFor(profile, env) {
  if (!profile.tokenEnv) return undefined;
  const token = Object.hasOwn(env, profile.tokenEnv) ? env[profile.tokenEnv] : undefined;
  if (!token || !/^[\x21-\x7e]+$/.test(token)) throw new Error(`Missing or invalid environment variable ${profile.tokenEnv}`);
  return token;
}
