import { realpath } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { CliError } from '../cli-v1.mjs';
import { readBounded } from '../files.mjs';
import { collectCve, normalizeCveId, sanitizeDefensiveText } from './cve.mjs';
import { collectTech24 } from './tech24.mjs';
import { collectWeekly, normalizeWeeklySourceKey } from './weekly.mjs';

export const SUPPORTED_COLLECTORS = Object.freeze(['weekly', 'tech24', 'cve']);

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
  throw new CliError(
    'invalid_arguments',
    `Unsupported collector: ${input?.collector ?? 'missing'}. Use one of: ${SUPPORTED_COLLECTORS.join(', ')}`,
    { exitCode: 2, retryable: false },
  );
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

export async function parseCollectorCliInput(values, cwd = process.cwd()) {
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

  const cliFeeds = parseFeedsFlag(values.feeds);
  const referenceTimeUtc = values.now ?? values.clock ?? fileConfig.referenceTimeUtc ?? fileConfig.now ?? fileConfig.clock;

  const input = {
    ...fileConfig,
    kind: 'collector',
    collector,
    ...(cliFeeds !== undefined ? { feeds: cliFeeds } : {}),
    ...(values.period !== undefined ? { periodId: values.period } : {}),
    ...(values['topic-group'] !== undefined ? { topicGroup: values['topic-group'] } : {}),
    ...(referenceTimeUtc !== undefined ? { referenceTimeUtc } : {}),
    ...(values['window-start'] !== undefined ? { windowStartUtc: values['window-start'] } : {}),
    ...(values['window-end'] !== undefined ? { windowEndUtc: values['window-end'] } : {}),
    ...(values['window-hours'] !== undefined ? { windowHours: Number(values['window-hours']) } : {}),
    ...(values.limit !== undefined ? { limit: Number.parseInt(values.limit, 10) } : {}),
  };

  const normalizedPayload = {
    kind: 'collector',
    collector,
    ...(configPath ? { collectorConfig: configPath } : {}),
    ...(input.periodId !== undefined ? { periodId: input.periodId } : {}),
    ...(input.topicGroup !== undefined ? { topicGroup: input.topicGroup } : {}),
    ...(input.referenceTimeUtc !== undefined ? { referenceTimeUtc: input.referenceTimeUtc } : {}),
    ...(input.windowStartUtc !== undefined ? { windowStartUtc: input.windowStartUtc } : {}),
    ...(input.windowEndUtc !== undefined ? { windowEndUtc: input.windowEndUtc } : {}),
    ...(input.windowHours !== undefined ? { windowHours: input.windowHours } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
    ...(cliFeeds !== undefined ? { feeds: cliFeeds } : {}),
  };

  return { input, normalizedPayload };
}

export {
  collectWeekly,
  collectTech24,
  collectCve,
  normalizeWeeklySourceKey,
  normalizeCveId,
  sanitizeDefensiveText,
};
