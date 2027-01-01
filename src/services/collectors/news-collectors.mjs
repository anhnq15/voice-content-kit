import { realpath } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { CliError } from '../cli-v1.mjs';
import { readBounded } from '../files.mjs';
import { loadTrend } from '../trends/scoring.mjs';
import { validateSortOrder } from './common.mjs';
import { collectCve, normalizeCveId, sanitizeDefensiveText } from './cve.mjs';
import { collectCveWeekly } from './cve-weekly.mjs';
import { collectTech24 } from './tech24.mjs';
import { collectTrendTopic, normalizeTrendTopicInput } from './trend-topic.mjs';
import { collectWeekly, normalizeWeeklySourceKey } from './weekly.mjs';

export const SUPPORTED_COLLECTORS = Object.freeze(['weekly', 'tech24', 'cve', 'cve-weekly', 'trend-topic']);

const COLLECTOR_CONFIG_LIMIT = 1_000_000;

export async function runNewsCollector(input, ctx) {
  const collector = typeof input?.collector === 'string' ? input.collector.trim().toLowerCase() : '';
  if (collector === 'weekly') {
    return collectWeekly(input, ctx);
  }
  if (collector === 'tech24') {
    return collectTech24(input, ctx);
  }
  if (collector === 'cve') {
    return collectCve(input, ctx);
  }
  if (collector === 'cve-weekly') {
    return collectCveWeekly(input, { ...ctx, collector });
  }
  if (collector === 'trend-topic') {
    return collectTrendTopic(input, ctx);
  }
  throw new CliError(
    'invalid_arguments',
    `Unsupported collector: ${input?.collector ?? 'missing'}. Use one of: ${SUPPORTED_COLLECTORS.join(', ')}`,
    { exitCode: 2, retryable: false },
  );
}

// Every other flag is meant for feeds or repositories.
const TREND_TOPIC_FLAGS = new Set(['config', 'json', 'request-id', 'correlation-id', 'collector', 'trend-topic', 'trend-report',
  'topic-group', 'exclude-topics', 'recent-days', 'only-new', 'template', 'action', 'chibi', 'workflow-scope', 'dedup-policy',
  'duration-policy', 'now', 'clock']);

function parseTrendTopicInput(values) {
  const unused = Object.keys(values).filter((flag) => values[flag] !== undefined && !TREND_TOPIC_FLAGS.has(flag));
  if (unused.length) {
    throw new CliError('invalid_arguments', `The trend-topic collector does not accept: ${unused.map((flag) => `--${flag}`).join(', ')}`, {
      exitCode: 2, retryable: false,
    });
  }
  const input = {
    kind: 'collector',
    collector: 'trend-topic',
    trendTopic: values['trend-topic'],
    trendReport: values['trend-report'],
    topicGroup: values['topic-group'],
    excludeTopics: values['exclude-topics'],
    recentDays: values['recent-days'],
    onlyNew: values['only-new'],
    workflowScope: values['workflow-scope'],
    dedupPolicy: values['dedup-policy'],
    template: values.template,
    action: values.action,
    ...(values.chibi !== undefined && { presentation: { chibi: values.chibi === 'true' } }),
    referenceTimeUtc: values.now ?? values.clock,
  };
  return { input, normalizedPayload: normalizeTrendTopicInput(input) };
}

function parseFeedsFlag(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const trimmed = String(raw).trim();
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      throw new CliError('invalid_arguments', '--feeds JSON value must be an array', {
        exitCode: 2,
        retryable: false,
      });
    }
    return parsed;
  }
  return trimmed.split(',').map((entry) => entry.trim()).filter(Boolean);
}

async function readCollectorConfigFile(configPath, cwd) {
  const resolved = resolve(cwd, configPath);
  const ext = extname(resolved).toLowerCase();
  if (!['.json', '.yaml', '.yml'].includes(ext)) {
    throw new CliError('invalid_arguments', '--collector-config must be a .json, .yaml, or .yml file', {
      exitCode: 2,
      retryable: false,
    });
  }
  const real = await realpath(resolved);
  const raw = (await readBounded(real, COLLECTOR_CONFIG_LIMIT)).toString('utf8');
  const parsed = ext === '.json'
    ? JSON.parse(raw)
    : parseYaml(raw, { maxAliasCount: 0 });
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CliError('invalid_arguments', 'Collector config file must contain a JSON/YAML object', {
      exitCode: 2,
      retryable: false,
    });
  }
  return { resolved: real, config: parsed };
}

/** `config` is needed to read the trend report of a trend_score collection. */
export async function parseCollectorCliInput(values, cwd = process.cwd(), config = undefined) {
  if (values.now !== undefined && values.clock !== undefined && values.now !== values.clock) {
    throw new CliError('invalid_arguments', '--now and --clock cannot specify different timestamps', {
      exitCode: 2,
      retryable: false,
    });
  }

  let fileConfig = {};
  let configPath = null;
  if (values['collector-config'] !== undefined) {
    const loaded = await readCollectorConfigFile(values['collector-config'], cwd);
    fileConfig = loaded.config;
    configPath = loaded.resolved;
  }

  const collector = (values.collector ?? fileConfig.collector ?? '').trim().toLowerCase();
  if (!SUPPORTED_COLLECTORS.includes(collector)) {
    throw new CliError(
      'invalid_arguments',
      `Unsupported collector: ${collector || 'missing'}. Use one of: ${SUPPORTED_COLLECTORS.join(', ')}`,
      { exitCode: 2, retryable: false },
    );
  }

  if (collector === 'trend-topic') return parseTrendTopicInput(values);
  if (values['trend-topic'] !== undefined || values['exclude-topics'] !== undefined) {
    throw new CliError('invalid_arguments', '--trend-topic and --exclude-topics require --collector trend-topic', {
      exitCode: 2,
      retryable: false,
    });
  }

  const cliFeeds = parseFeedsFlag(values.feeds);
  const referenceTimeUtc = values.now ?? values.clock ?? fileConfig.referenceTimeUtc ?? fileConfig.now ?? fileConfig.clock;

  const input = {
    ...fileConfig,
    kind: 'collector',
    collector,
    ...(cliFeeds !== undefined ? { feeds: cliFeeds } : {}),
    ...(values.period !== undefined ? { periodId: values.period } : {}),
    ...(values.timezone !== undefined ? { timezone: values.timezone } : {}),
    ...(values['topic-group'] !== undefined ? { topicGroup: values['topic-group'] } : {}),
    ...(referenceTimeUtc !== undefined ? { referenceTimeUtc } : {}),
    ...(values['window-start'] !== undefined ? { windowStartUtc: values['window-start'] } : {}),
    ...(values['window-end'] !== undefined ? { windowEndUtc: values['window-end'] } : {}),
    ...(values['window-hours'] !== undefined ? { windowHours: Number(values['window-hours']) } : {}),
    ...(values.limit !== undefined ? { limit: Number.parseInt(values.limit, 10) } : {}),
    ...(values['sort-order'] !== undefined ? { sortOrder: values['sort-order'] } : {}),
    ...(values['trend-report'] !== undefined ? { trendReport: values['trend-report'] } : {}),
    ...(values.overrides !== undefined ? { overrides: values.overrides } : {}),
    ...(values['only-new'] ? {
      onlyNew: true, workflowScope: values['workflow-scope'], dedupPolicy: values['dedup-policy'],
      ...(values.template !== undefined && { template: values.template }),
      ...(values.action !== undefined && { action: values.action }),
      ...(values.chibi !== undefined && { presentation: { chibi: values.chibi === 'true' } }),
    } : {}),
  };

  delete input.trend; // only loadTrend fills it
  if (input.sortOrder === 'trend_score') {
    // The CVE collectors reject the value here, before any report is read.
    validateSortOrder(input.sortOrder, undefined, { trend: ['tech24', 'weekly'].includes(collector) });
    input.trend = await loadTrend(config, input);
  } else if (values['trend-report'] !== undefined || values.overrides !== undefined) {
    throw new CliError('invalid_arguments', '--trend-report and --overrides require sortOrder trend_score', {
      exitCode: 2,
      retryable: false,
    });
  }

  const normalizedPayload = {
    kind: 'collector',
    collector,
    ...(configPath ? { collectorConfig: configPath } : {}),
    ...(input.periodId !== undefined ? { periodId: input.periodId } : {}),
    ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
    ...(input.topicGroup !== undefined ? { topicGroup: input.topicGroup } : {}),
    ...(input.referenceTimeUtc !== undefined ? { referenceTimeUtc: input.referenceTimeUtc } : {}),
    ...(input.windowStartUtc !== undefined ? { windowStartUtc: input.windowStartUtc } : {}),
    ...(input.windowEndUtc !== undefined ? { windowEndUtc: input.windowEndUtc } : {}),
    ...(input.windowHours !== undefined ? { windowHours: input.windowHours } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
    ...(cliFeeds !== undefined ? { feeds: cliFeeds } : {}),
    ...(values['sort-order'] !== undefined || input.trend ? { sortOrder: input.sortOrder } : {}),
    ...(input.trend && {
      trendReport: input.trendReport ?? 'latest',
      trendReportDigest: input.trend.reportDigest,
      overridesDigest: input.trend.overridesDigest,
    }),
    ...(input.onlyNew && {
      onlyNew: true, workflowScope: input.workflowScope, dedupPolicy: input.dedupPolicy,
      template: input.template, action: input.action, presentation: input.presentation,
    }),
  };

  return { input, normalizedPayload };
}

export {
  collectWeekly,
  collectTech24,
  collectCve,
  collectCveWeekly,
  normalizeWeeklySourceKey,
  normalizeCveId,
  sanitizeDefensiveText,
};
