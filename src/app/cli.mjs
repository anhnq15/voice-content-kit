#!/usr/bin/env node
import { studioProfile } from '../services/studio-profiles.mjs';
import { createPublicFetch, createSourceService } from '../services/source.mjs';
import { collectTrends } from '../pipeline/trends-collect.mjs';
import { analyzeTrends } from '../pipeline/trends-analyze.mjs';
import { listReports, readReport } from '../services/trends/report-store.mjs';
import { checkYoutubeKey } from '../services/trends/youtube-api.mjs';
import { checkWorkspaceSkill, installSkill } from '../services/trends/skill-install.mjs';
import { readResponse } from '../adapters/http.mjs';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createApp, loadConfig, normalizeDedupPolicy, normalizeWorkflowScope, resolveTemplate } from './index.mjs';
import { validate } from '../contracts/index.mjs';
import { detachSecretEnv, listAiAccountProfiles, resolveAiAccountProfiles } from '../config/index.mjs';
import {
  CliError,
  assertValidId,
  classifyError,
  collectSecretsFromConfig,
  createProgressEmitter,
  errorEnvelope,
  formatRunStatusData,
  generateRequestId,
  isValidId,
  sanitizeMessage,
  successEnvelope,
} from '../services/cli-v1.mjs';
import { json, readBounded, sha256 } from '../services/files.mjs';
import { frameGalleryPage } from '../services/media/frame-library.mjs';
import { builtInTemplates, listTemplates, selectPresentation, selectTemplate } from '../services/template.mjs';
import { parseCollectorCliInput } from '../services/collectors/news-collectors.mjs';
import { findReport, topicGuidance, TREND_FOCUS } from '../services/trends/scoring.mjs';
import { loadGuidance } from '../services/guidance.mjs';
import { isChibiProfilePath, listChibiProfiles, resolveChibiProfile } from '../services/media/chibi-profile.mjs';
import { brandReport, checkBrand } from '../services/media/brand-profile.mjs';
import { checkOverlayLayout, resolveOverlayLayout, templateChibi, templateOverlayMode, withBrandLogo } from '../services/media/overlay-layout.mjs';
import { validateVideoSettings } from '../services/media/settings.mjs';
import { validateContentModeOptions } from '../services/content-modes.mjs';

const videoSettingsSchema = JSON.parse(readFileSync(new URL('../contracts/video-settings.v1.schema.json', import.meta.url), 'utf8'));

const help = `contentkit <command>

  init [--dir PATH] [--json] [--request-id ID]
  doctor [--config PATH] [--json] [--request-id ID]
  templates list [--config PATH] [--details] [--json] [--request-id ID]
  templates check --path PATH [--json] [--request-id ID]
  templates recommend --snapshot-id ID --candidates ID@VERSION,... [--angle KIND] [--recent ID@VERSION,...]
          [--styles ID,...] [--recent-styles ID,...] [--config PATH] [--json] [--request-id ID]
  templates preview --template ID[@VERSION] [--chibi true|false] [--json] [--request-id ID]
  templates check-layout --template ID[@VERSION] [--chibi true|false] --overlay-layout JSON [--brand-logo auto|none]
          [--config PATH] [--json] [--request-id ID]
  brand check (--profile DIR | [--logo PATH] [--outro PATH] [--background PATH]) [--config PATH] [--json] [--request-id ID]
  styles list [--config PATH] [--json] [--request-id ID]
  chibi list [--config PATH] [--json] [--request-id ID]
  chibi check --profile ID|NAME|PATH [--config PATH] [--json] [--request-id ID]
  collect [--config PATH] (--file PATH | --url URL | --rss-url URL | --rss-file PATH | --collector github-trending|github-compare|weekly|tech24|cve|cve-weekly|trend-topic)
          [--only-new --template ID --chibi true|false --chibi-profile PATH --workflow-scope SCOPE --dedup-policy POLICY]
          [--windows daily,weekly,monthly] [--language LANG] [--limit N] [--angle repo-howto [--recent-days N]]
          [--trending-base-url URL] [--readme-base-url URL] [--template ID] [--action ACTION]
          [--collector-config PATH] [--feeds URLS] [--period ID|auto] [--timezone TZ] [--topic-group GROUP]
          [--now ISO] [--clock ISO] [--window-start ISO] [--window-end ISO] [--window-hours N]
          [--sort-order ORDER] [--trend-report ID|latest] [--overrides PATH] [--duration-policy fixed|content]
          [--json] [--request-id ID] [--correlation-id ID]
  collect --collector trend-topic --trend-topic KEY|auto [--config PATH] [--trend-report ID|latest]
          [--topic-group GROUP[,GROUP...]] [--exclude-topics KEY[,KEY...]] [--duration-policy fixed|content] [--now ISO]
          [--only-new --template ID --workflow-scope SCOPE [--recent-days N]]
          [--json] [--request-id ID] [--correlation-id ID]
  trends collect [--config PATH] [--trends-config PATH] [--performance PATH] [--research-workspace PATH]
          [--json] [--request-id ID] [--correlation-id ID]
  trends check-signal --source youtube-search [--config PATH] [--json] [--request-id ID]
  trends analyze [--config PATH] --evidence-id ID [--overrides PATH] [--previous-report ID|latest]
          [--ai-account-policy JSON] [--research-workspace PATH] [--guidance PATH]
          [--topic-group GROUP[,GROUP...]] [--audience TEXT] [--json] [--request-id ID] [--correlation-id ID]
  trends show [--config PATH] (--id ID | --latest) [--json] [--request-id ID]
  trends list [--config PATH] [--limit N] [--json] [--request-id ID]
  trends install-skill [--config PATH] --workspace PATH [--json] [--request-id ID]
  series plan [--config PATH] (--template ID[@VERSION] | --template-path PATH)
          (--text TEXT | --topic TOPIC | --file PATH | --url URL | --snapshot-id ID)
          [--max-episodes 2..10] [--duration-policy fixed|content] [--ai-account-policy JSON] [--source-key KEY]
          [--json] [--request-id ID] [--correlation-id ID]
  series show [--config PATH] --series-id ID [--json] [--request-id ID]
  preview-source | validate-profile | profile-save --json [--config PATH] [--request-id ID] < input.json
  collect selection: --item-id ID --expected-digest HEX
  run/generate profile: --profile-id ID --profile-revision N
  ai-profiles [--config PATH] [--json] [--request-id ID]
  generate [--config PATH] (--template ID[@VERSION] | --template-path PATH) [--chibi true|false]
           (--text TEXT | --topic TOPIC | --file PATH | --url URL | --snapshot-id ID)
           [--language vi] [--video-settings JSON] [--brand-profile DIR] [--outro PATH|none]
           [--ai-account-policy JSON] [--workflow-scope SCOPE] [--dedup-policy default|source_only] [--guidance PATH]
           [--source-key KEY] [--rerender [--rerender-reason TEXT] [--parent-run-id ID]]
           [--json] [--request-id ID] [--correlation-id ID]
  run [--config PATH] (--template ID[@VERSION] | --template-path PATH) [--chibi true|false]
      (--text TEXT | --topic TOPIC | --file PATH | --url URL | --snapshot-id ID)
      [--language vi] [--voice-profile ID] [--voice-ref PATH] [--chibi-profile ID|NAME|PATH] [--music-file PATH] [--video-settings JSON]
      [--brand-profile DIR] [--outro PATH|none]
      [--hide-captions | --show-captions] [--publish-meta PATH] [--output PATH]
      [--ai-account-policy JSON] [--workflow-scope SCOPE] [--dedup-policy default|source_only]
      [--source-key KEY] [--rerender [--rerender-reason TEXT] [--parent-run-id ID]]
      [--trend-report ID|latest --trend-topic KEY [--trend-focus hook|example|discussion|follow_up]] [--guidance PATH]
      [--json] [--request-id ID] [--correlation-id ID]
  render [--config PATH] (--run-id ID | --plan PATH (--template ID | --template-path PATH) [--chibi true|false])
         [--voice-profile ID] [--voice-ref PATH] [--chibi-profile ID|NAME|PATH] [--music-file PATH] [--video-settings JSON]
         [--brand-profile DIR] [--outro PATH|none]
         [--hide-captions | --show-captions] [--publish-meta PATH] [--output PATH]
         [--voice-revision ID] [--rerender [--rerender-reason TEXT]]
         [--json] [--request-id ID] [--correlation-id ID]
  prepare-voice [--config PATH] --run-id ID --request-id ID [--voice-profile ID] [--voice-ref PATH]
                [--video-settings JSON] [--voice-revision ID] [--json] [--correlation-id ID]
  inspect-content [--config PATH] --run-id ID [--json]
  preview-voice [--config PATH] --run-id ID --voice-key HASH [--json]
  purge-content [--config PATH] --run-id ID --plan-sha256 HASH [--dry-run] [--json]
  revise-draft [--config PATH] --run-id ID --plan PATH --request-id ID [--json] [--correlation-id ID]
  regenerate-draft [--config PATH] --run-id ID --request-id ID [--json] [--correlation-id ID] [--ai-account-policy JSON]
  status [--config PATH] (--run-id ID | --lookup-request-id ID) [--json] [--request-id ID]
  resume [--config PATH] --run-id ID [--resend-unknown] [--json] [--request-id ID] [--correlation-id ID]
  history [--config PATH] [--run-id ID] [--source-key KEY] [--template ID] [--status STATE]
          [--since ISO] [--limit N] [--workflow-scope SCOPE] [--json] [--request-id ID]
  history import [--config PATH] --request-id ID --file PATH [--dry-run] [--json] [--correlation-id ID]
  cleanup [--config PATH] --run-id ID --receipt PATH [--dry-run] [--json] [--request-id ID] [--correlation-id ID]
  cleanup [--config PATH] --orphans [--now ISO] [--dry-run] [--json] [--request-id ID] [--correlation-id ID]
  cleanup-orphans [--config PATH] [--now ISO] [--dry-run] [--json] [--request-id ID] [--correlation-id ID]
  discard-video [--config PATH] --run-id ID --artifact-id ID --video-sha256 HASH --metadata-sha256 HASH [--json]
`;

const string = { type: 'string' };
const boolean = { type: 'boolean' };
const v1CommonOptions = { json: boolean, 'request-id': string };
const v1TrackedOptions = { ...v1CommonOptions, 'correlation-id': string };
const configOption = { config: string };
const templateOptions = { template: string, 'template-path': string, chibi: string };
const sourceOptions = {
  ...templateOptions,
  text: string,
  topic: string,
  file: string,
  url: string,
  'snapshot-id': string,
  'ai-account-policy': string,
  language: string,
  'content-mode': string,
  'series-id': string,
  'episode-index': string,
};
const brandOptions = { 'brand-profile': string, outro: string };
const mediaOptions = { ...brandOptions, 'voice-profile': string, 'voice-ref': string, 'chibi-profile': string,
  'video-settings': string, 'hide-captions': boolean, 'show-captions': boolean,
  'music-file': string, 'publish-meta': string, output: string };
const dedupOptions = {
  'workflow-scope': string,
  'dedup-policy': string,
  'source-key': string,
  rerender: boolean,
  'force-rerender': boolean,
  'rerender-reason': string,
  'parent-run-id': string,
};

function hasJsonFlag(argv) {
  for (const arg of argv) {
    if (arg === '--') break;
    if (arg === '--json') return true;
  }
  return false;
}

function peekOption(argv, name) {
  const prefix = `${name}=`;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (arg === name) return argv[i + 1];
    if (arg.startsWith(prefix)) return arg.slice(prefix.length);
  }
  return undefined;
}

function options(args, definitions) {
  const { values, tokens } = parseArgs({ args, options: definitions, tokens: true });
  const seen = new Set();
  for (const token of tokens) {
    if (seen.has(token.name)) throw new Error(`Option --${token.name} was provided twice`);
    seen.add(token.name);
  }
  return values;
}

function required(values, key) {
  const value = values[key];
  if (!value) throw new Error(`--${key} is required`);
  return value;
}

/** `fixed` is the same as no flag, so both give the same request payload. */
function parseDurationPolicy(value) {
  if (value === undefined || value === 'fixed') return undefined;
  if (value === 'content') return value;
  throw new CliError('invalid_arguments', '--duration-policy must be fixed or content', { exitCode: 2, retryable: false });
}

/** Load the config, register its secrets for redaction, then hide them from every child process. */
async function loadCliConfig(path, ctx) {
  const config = await loadConfig(path);
  ctx.redaction.secrets.push(...collectSecretsFromConfig(config));
  detachSecretEnv(config);
  return config;
}

/** Turn the first SIGINT or SIGTERM into an abort, until `release` is called. Only for commands that pass the signal on. */
function listenForInterrupt() {
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return {
    abort,
    release() {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    },
  };
}

function parseAiAccountPolicy(config, raw) {
  if (raw === undefined) return undefined;
  try {
    const policy = JSON.parse(raw);
    resolveAiAccountProfiles(config, policy);
    return policy;
  } catch {
    throw new CliError('invalid_ai_account_policy', 'Invalid --ai-account-policy', { exitCode: 2, retryable: false });
  }
}

async function init(values) {
  const root = resolve(values.dir ?? '.');
  await mkdir(root, { recursive: true });
  await writeFile(resolve(root, 'contentkit.yaml'), `schemaVersion: 1
ai:
  active: wrapper
  profiles:
    wrapper:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: demo
      provider: demo
`, { flag: 'wx', mode: 0o600 });
  await mkdir(resolve(root, 'inputs'), { recursive: true });
  // The bundled pack stays available by ID. An editable starter gets its own ID.
  const starter = resolve(root, 'templates', 'my-editorial');
  const { files } = await resolveTemplate(resolve(builtInTemplates, 'editorial-vertical'));
  files.delete('template.yaml');
  for (const [name, data] of files) {
    const file = resolve(starter, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data, { flag: 'wx' });
  }
  await writeFile(resolve(starter, 'template.yaml'), `schemaVersion: 1
id: my-editorial
version: 1.0.0
inputs: [topic, text, file, url]
languages: [vi]
outputs: [script, metadata, video]
prompt: script-prompt.md
promptFormat: legacy-slides
examples: [examples/plan.json]
outputSchema: slide-plan/v1
assetsDir: assets
renderer: {kind: remotion, composition: editorial-slides, width: 1080, height: 1920, fps: 30}
`, { flag: 'wx' });
  return { config: resolve(root, 'contentkit.yaml'), starter };
}

function isRunCompleteForCommand(command, run) {
  if (!run) return false;
  if (command === 'generate') return run.state === 'completed';
  if (command === 'run') return run.state === 'completed' && run.video?.state === 'completed';
  if (command === 'render') return run.video?.state === 'completed';
  if (command === 'resume') return run.state === 'completed' && (!run.video || run.video.state === 'completed');
  return false;
}

async function main([command, ...args], ctx) {
  if (!command || command === '--help' || args.includes('--help')) {
    if (ctx.jsonMode) {
      if (!command) {
        throw new CliError('invalid_arguments', 'Command is required', { exitCode: 2, retryable: false });
      }
      return { help };
    }
    process.stdout.write(help);
    return;
  }

  if (command === 'init') {
    const values = options(args, { dir: string, ...v1CommonOptions });
    if (values['request-id'] !== undefined) ctx.requestId = assertValidId('request-id', values['request-id']);
    return init(values);
  }

  if (command === 'chibi') {
    const [action, ...flags] = args;
    if (!['list', 'check'].includes(action)) throw new Error('Expected chibi list or chibi check');
    const values = options(flags, { ...configOption, ...v1CommonOptions, ...(action === 'check' && { profile: string }) });
    if (values['request-id'] !== undefined) ctx.requestId = assertValidId('request-id', values['request-id']);
    const config = await loadCliConfig(values.config, ctx);
    if (action === 'list') return { profiles: await listChibiProfiles(config) };
    return resolveChibiProfile(config, required(values, 'profile'), { inspect: true });
  }

  if (command === 'styles') {
    const [action, ...flags] = args;
    if (action !== 'list') throw new CliError('invalid_arguments', 'Expected styles list', { exitCode: 2, retryable: false });
    const values = options(flags, { ...configOption, ...v1CommonOptions });
    if (values['request-id'] !== undefined) ctx.requestId = assertValidId('request-id', values['request-id']);
    return { styles: await createApp(await loadCliConfig(values.config, ctx)).listStyles() };
  }

  if (command === 'brand') {
    const [action, ...flags] = args;
    if (action !== 'check') throw new CliError('invalid_arguments', 'Expected brand check', { exitCode: 2, retryable: false });
    const values = options(flags, { ...configOption, profile: string, logo: string, outro: string, background: string, ...v1CommonOptions });
    if (values['request-id'] !== undefined) ctx.requestId = assertValidId('request-id', values['request-id']);
    const files = ['logo', 'outro', 'background'].filter((key) => values[key] !== undefined);
    if (values.profile !== undefined ? files.length : !files.length) {
      throw new CliError('invalid_arguments', 'Provide either --profile, or at least one of --logo, --outro and --background', {
        exitCode: 2, retryable: false,
      });
    }
    for (const key of [...files, ...(values.profile !== undefined ? ['profile'] : [])]) required(values, key);
    const config = await loadCliConfig(values.config, ctx);
    const paths = Object.fromEntries(files.map((key) => [key, resolve(values[key])]));
    const brand = await checkBrand(config, { ...paths, ...(values.profile !== undefined && { profileDir: resolve(values.profile) }) });
    return brandReport(brand, { profile: values.profile !== undefined });
  }

  if (command === 'templates') {
    const [action, ...flags] = args;
    if (action === 'check') {
      const values = options(flags, { path: string, ...v1CommonOptions });
      if (values['request-id'] !== undefined) ctx.requestId = assertValidId('request-id', values['request-id']);
      const template = await resolveTemplate(required(values, 'path'));
      return { id: template.manifest.id, version: template.manifest.version, hash: template.hash, assets: template.assets };
    }
    if (action === 'preview') {
      const values = options(flags, { template: string, chibi: string, ...v1CommonOptions });
      if (values['request-id'] !== undefined) ctx.requestId = assertValidId('request-id', values['request-id']);
      const requested = required(values, 'template');
      const library = resolve(builtInTemplates, 'frame-library');
      const entries = await listTemplates({ paths: { templateDirs: [] } });
      const entry = entries.find(({ id, version, path }) => dirname(path) === library
        && (requested === id || requested === `${id}@${version}`));
      if (!entry) throw new CliError('capability_unavailable', 'Frame preview requires a built-in library template', { exitCode: 3 });
      const pack = await resolveTemplate(entry.path);
      if (!pack.frameLibrary || (values.chibi !== undefined && !['true', 'false'].includes(values.chibi))) {
        throw new CliError('invalid_arguments', 'Frame preview requires a library pack and a valid --chibi value', { exitCode: 2 });
      }
      const template = selectPresentation(pack, values.chibi === undefined ? undefined : { chibi: values.chibi === 'true' });
      return { html: frameGalleryPage(template) };
    }
    if (action === 'list') {
      const values = options(flags, { ...configOption, details: boolean, ...v1CommonOptions });
      if (values['request-id'] !== undefined) ctx.requestId = assertValidId('request-id', values['request-id']);
      const config = await loadCliConfig(values.config, ctx);
      const list = await createApp(config).listTemplates({ details: values.details });
      if (values.details) {
        const voiceProfiles = Object.entries(config.tts?.profiles ?? {}).map(([id, profile]) => ({
          id, language: profile.language, kind: profile.voice.kind,
          default: config.tts.defaultProfileByLanguage?.[profile.language] === id,
          ...(profile.voice.kind === 'reference' && { referenceName: basename(profile.voice.audioPath) }),
        }));
        return { templates: list, voiceProfiles, studioSourcePreview: true, chibiProfiles: true, videoSettingsSchema,
          wordCaptions: Boolean(config.tools.whisperBin && config.captions?.modelPath) };
      }
      return ctx.jsonMode ? { templates: list } : list;
    }
    if (action === 'recommend') {
      const values = options(flags, {
        ...configOption, 'snapshot-id': string, candidates: string, recent: string, angle: string,
        styles: string, 'recent-styles': string, ...v1CommonOptions,
      });
      if (values['request-id'] !== undefined) ctx.requestId = assertValidId('request-id', values['request-id']);
      const snapshotId = required(values, 'snapshot-id');
      const candidates = required(values, 'candidates').split(',');
      const config = await loadCliConfig(values.config, ctx);
      return createApp(config).recommendTemplates({
        snapshotId, candidates, recent: values.recent ? values.recent.split(',') : [], angle: values.angle ?? null,
        styles: values.styles === undefined ? null : values.styles.split(','),
        recentStyles: values['recent-styles'] ? values['recent-styles'].split(',') : [],
      });
    }
    if (action === 'check-layout') {
      const values = options(flags, { ...configOption, template: string, chibi: string, 'overlay-layout': string, 'brand-logo': string, ...v1CommonOptions });
      if (values['request-id'] !== undefined) ctx.requestId = assertValidId('request-id', values['request-id']);
      const requested = required(values, 'template');
      if (values.chibi !== undefined && !['true', 'false'].includes(values.chibi)) {
        throw new CliError('invalid_arguments', '--chibi must be true or false', { exitCode: 2, retryable: false });
      }
      const logoMode = values['brand-logo'];
      if (logoMode !== undefined && !['auto', 'none'].includes(logoMode)) {
        throw new CliError('invalid_arguments', '--brand-logo must be auto or none', { exitCode: 2, retryable: false });
      }
      const raw = required(values, 'overlay-layout');
      let layout;
      try {
        layout = JSON.parse(raw);
      } catch {
        throw new CliError('overlay_layout_invalid', '--overlay-layout must be JSON', {
          exitCode: 2, retryable: false, details: { field: 'overlayLayout' },
        });
      }
      validateVideoSettings({ overlayLayout: layout }, '--overlay-layout');
      const config = await loadCliConfig(values.config, ctx);
      const template = await selectTemplate({
        template: requested, ...(values.chibi !== undefined && { presentation: { chibi: values.chibi === 'true' } }),
      }, config);
      // A sent logo place is checked as if a logo were drawn: a profile can bring one to most templates.
      const own = templateOverlayMode(template);
      const mode = withBrandLogo(own, logoMode ?? (layout.logo && !own?.logo.present ? 'auto' : undefined));
      const { violations, warnings } = checkOverlayLayout(mode, layout);
      const unsupported = violations.some(({ code }) => code === 'template_unsupported');
      return {
        templateId: template.manifest.id, chibi: templateChibi(template), valid: !violations.length,
        overlayLayout: unsupported ? null : resolveOverlayLayout(mode, layout), violations, warnings,
      };
    }
    throw new Error('Expected templates list, check, check-layout, recommend or preview');
  }

  if (command === 'series') {
    const [action, ...flags] = args;
    const definitions = {
      plan: {
        ...sourceOptions,
        'max-episodes': string,
        'duration-policy': string,
        'source-key': string,
        ...v1TrackedOptions,
      },
      show: {
        'series-id': string,
        ...v1CommonOptions,
      },
    };
    if (!Object.hasOwn(definitions, action)) {
      throw new CliError('invalid_arguments', 'Expected series plan or show', { exitCode: 2 });
    }
    const values = options(flags, { ...configOption, ...definitions[action] });
    const durationPolicy = parseDurationPolicy(values['duration-policy']);
    const requestId = values['request-id'] !== undefined ? assertValidId('request-id', values['request-id']) : undefined;
    if (requestId) ctx.requestId = requestId;
    const config = await loadCliConfig(values.config, ctx);
    const app = createApp(config);
    if (action === 'show') {
      const seriesId = required(values, 'series-id');
      return app.showSeries(seriesId);
    }
    const correlationId = values['correlation-id'] ? assertValidId('correlation-id', values['correlation-id']) : undefined;
    const aiAccountPolicy = values['ai-account-policy'] !== undefined
      ? parseAiAccountPolicy(config, values['ai-account-policy'])
      : undefined;
    const maxEpisodes = values['max-episodes'] !== undefined ? Number(values['max-episodes']) : undefined;
    const sources = ['text', 'topic', 'file', 'url', 'snapshot-id'].filter((key) => values[key] !== undefined);
    if (sources.length !== 1) throw new CliError('invalid_arguments', 'Provide exactly one source option', { exitCode: 2 });
    const kind = sources[0] === 'snapshot-id' ? 'snapshot' : sources[0];
    const sourceInput = { kind, value: kind === 'file' ? resolve(values[sources[0]]) : values[sources[0]] };
    const template = {
      ...(values.template !== undefined && { template: values.template }),
      ...(values['template-path'] !== undefined && { templatePath: values['template-path'] }),
    };
    if (Boolean(template.template) === Boolean(template.templatePath)) {
      throw new CliError('invalid_arguments', 'Provide exactly one of --template or --template-path', { exitCode: 2 });
    }
    const emit = ctx.jsonMode ? createProgressEmitter(ctx.requestId, process.stderr) : null;
    const { abort, release } = listenForInterrupt();
    try {
      return await app.planSeries({ ...template, source: sourceInput, language: values.language ?? 'vi' }, {
        maxEpisodes,
        durationPolicy,
        aiAccountPolicy,
        sourceKey: values['source-key'],
        requestId,
        correlationId,
        signal: abort.signal,
        onEvent: (stage) => emit?.(stage),
      });
    } finally {
      release();
    }
  }

  if (command === 'trends') {
    const [action, ...flags] = args;
    const definitions = {
      collect: { 'trends-config': string, performance: string, 'research-workspace': string, ...v1TrackedOptions },
      'check-signal': { source: string, ...v1CommonOptions },
      analyze: {
        'evidence-id': string, overrides: string, 'previous-report': string, 'ai-account-policy': string,
        'research-workspace': string, 'research-mode': string, 'timeout-seconds': string, guidance: string,
        'topic-group': string, audience: string, ...v1TrackedOptions,
      },
      show: { id: string, latest: boolean, ...v1CommonOptions },
      list: { limit: string, ...v1CommonOptions },
      'install-skill': { workspace: string, ...v1CommonOptions },
      'check-skill': { workspace: string, ...v1CommonOptions },
    };
    if (!Object.hasOwn(definitions, action)) {
      throw new CliError('invalid_arguments', 'Expected trends collect, check-signal, analyze, show, list, install-skill or check-skill', { exitCode: 2 });
    }
    const values = options(flags, { ...configOption, ...definitions[action] });
    if (values['request-id'] !== undefined) ctx.requestId = assertValidId('request-id', values['request-id']);
    const correlationId = values['correlation-id'] !== undefined
      ? assertValidId('correlation-id', values['correlation-id'])
      : undefined;
    if (action === 'check-signal' && values.source !== 'youtube-search') {
      throw new CliError('invalid_arguments', '--source must be youtube-search', { exitCode: 2 });
    }
    const config = await loadCliConfig(values.config, ctx);
    if (action === 'check-signal') {
      return checkYoutubeKey({ key: config.env.CONTENTKIT_YOUTUBE_API_KEY, fetchImpl: createPublicFetch() });
    }
    const store = { dir: config.paths.trendsDir };
    if (action === 'show') {
      if (Boolean(values.id) === Boolean(values.latest)) {
        throw new CliError('invalid_arguments', 'Provide exactly one of --id or --latest', { exitCode: 2 });
      }
      return readReport(values.id ?? 'latest', store);
    }
    if (action === 'list') {
      if (values.limit !== undefined && !/^[1-9]\d{0,3}$/.test(values.limit)) {
        throw new CliError('invalid_arguments', '--limit must be a positive integer', { exitCode: 2 });
      }
      return { items: await listReports({ ...store, ...(values.limit && { limit: Number(values.limit) }) }) };
    }
    if (action === 'install-skill') return installSkill(config, { workspace: required(values, 'workspace') });
    if (action === 'check-skill') return checkWorkspaceSkill(config, { workspace: required(values, 'workspace') });
    const emit = ctx.jsonMode ? createProgressEmitter(ctx.requestId, process.stderr) : null;
    const common = { requestId: ctx.requestId, correlationId, onEvent: emit ? (stage) => emit(stage) : undefined };
    if (action === 'analyze') {
      let timeoutSeconds;
      if (values['timeout-seconds'] !== undefined) {
        if (!/^\d{1,4}$/.test(values['timeout-seconds'])) {
          throw new CliError('invalid_arguments', '--timeout-seconds must be an integer between 120 and 1800', { exitCode: 2 });
        }
        timeoutSeconds = Number(values['timeout-seconds']);
      }
      return analyzeTrends(config, {
        ...common,
        evidenceId: required(values, 'evidence-id'),
        overrides: values.overrides,
        previousReport: values['previous-report'],
        researchWorkspace: values['research-workspace'],
        researchMode: values['research-mode'],
        timeoutSeconds,
        topicGroup: values['topic-group'],
        audience: values.audience,
        aiAccountPolicy: parseAiAccountPolicy(config, values['ai-account-policy']),
        guidance: values.guidance === undefined ? undefined : await loadGuidance(resolve(values.guidance)),
      });
    }
    return collectTrends(config, {
      ...common,
      trendsConfig: values['trends-config'],
      performance: values.performance,
      researchWorkspace: values['research-workspace'],
    });
  }

  if (command === 'history') {
    if (args[0] === 'import') {
      const values = options(args.slice(1), {
        ...configOption,
        file: string,
        'dry-run': boolean,
        ...v1TrackedOptions,
      });
      const providedRequestId = values['request-id'] !== undefined
        ? assertValidId('request-id', values['request-id'])
        : undefined;
      if (!providedRequestId) {
        throw new CliError('invalid_arguments', '--request-id is required for history import', {
          exitCode: 2,
          retryable: false,
        });
      }
      ctx.requestId = providedRequestId;
      if (values['correlation-id'] !== undefined) assertValidId('correlation-id', values['correlation-id']);
      if (!values.file) {
        throw new CliError('invalid_arguments', '--file is required for history import', {
          exitCode: 2,
          retryable: false,
        });
      }
      const config = await loadCliConfig(values.config, ctx);
      const app = createApp(config);
      const manifestPath = resolve(values.file);
      const manifest = JSON.parse((await readBounded(manifestPath, 16_000_000)).toString('utf8'));
      return app.history.importManifest(manifest, {
        requestId: providedRequestId,
        dryRun: Boolean(values['dry-run']),
      });
    }

    const values = options(args, {
      ...configOption,
      'run-id': string,
      'source-key': string,
      template: string,
      status: string,
      since: string,
      limit: string,
      'workflow-scope': string,
      ...v1CommonOptions,
    });
    if (values['request-id'] !== undefined) ctx.requestId = assertValidId('request-id', values['request-id']);
    const config = await loadCliConfig(values.config, ctx);
    const app = createApp(config);
    return app.history.query({
      runId: values['run-id'],
      sourceKey: values['source-key'],
      template: values.template,
      status: values.status,
      since: values.since,
      ...(values.limit !== undefined ? { limit: values.limit } : {}),
      workflowScope: values['workflow-scope'],
    });
  }

  const profileFlags = { 'profile-id': string, 'profile-revision': string };
  const definitions = {
    'validate-profile': { ...configOption, ...v1CommonOptions },
    'profile-save': { ...configOption, ...v1CommonOptions },
    'preview-source': { ...configOption, ...v1CommonOptions },
    doctor: { ...configOption, ...v1CommonOptions },
    collect: {
      'item-id': string, 'expected-digest': string, 'selected-source-stdin': boolean,
      ...configOption,
      file: string,
      url: string,
      'rss-url': string,
      'rss-file': string,
      collector: string,
      'collector-config': string,
      feeds: string,
      period: string,
      timezone: string,
      'topic-group': string,
      now: string,
      clock: string,
      'window-start': string,
      'window-end': string,
      'window-hours': string,
      windows: string,
      language: string,
      limit: string,
      'sort-order': string,
      'trend-report': string,
      overrides: string,
      'trending-base-url': string,
      'readme-base-url': string,
      template: string,
      action: string,
      'only-new': boolean,
      'chibi-profile': string,
      chibi: string,
      'duration-policy': string,
      'workflow-scope': string,
      'dedup-policy': string,
      angle: string,
      'recent-days': string,
      'trend-topic': string,
      'exclude-topics': string,
      ...v1TrackedOptions,
    },
    'ai-profiles': { ...configOption, ...v1CommonOptions },
    generate: { ...configOption, ...profileFlags, ...sourceOptions, ...brandOptions, 'video-settings': string, ...dedupOptions, ...v1TrackedOptions,
      guidance: string },
    run: { ...configOption, ...profileFlags, ...sourceOptions, ...mediaOptions, ...dedupOptions, ...v1TrackedOptions,
      'trend-report': string, 'trend-topic': string, 'trend-focus': string, guidance: string },
    render: {
      ...configOption,
      ...templateOptions,
      ...mediaOptions,
      'run-id': string,
      plan: string,
      rerender: boolean,
      'force-rerender': boolean,
      'rerender-reason': string,
      'voice-revision': string,
      ...v1TrackedOptions,
    },
    'prepare-voice': { ...configOption, ...v1TrackedOptions, 'run-id': string,
      'voice-profile': string, 'voice-ref': string, 'video-settings': string, 'voice-revision': string },
    'inspect-content': { ...configOption, 'run-id': string, ...v1CommonOptions },
    'preview-voice': { ...configOption, 'run-id': string, 'voice-key': string, ...v1CommonOptions },
    'purge-content': { ...configOption, 'run-id': string, 'plan-sha256': string, 'dry-run': boolean, ...v1CommonOptions },
    'revise-draft': { ...configOption, 'run-id': string, plan: string, ...v1TrackedOptions },
    'regenerate-draft': { ...configOption, 'run-id': string, ...v1TrackedOptions, 'ai-account-policy': string },
    status: { ...configOption, 'run-id': string, 'lookup-request-id': string, ...v1CommonOptions },
    resume: { ...configOption, 'run-id': string, 'resend-unknown': boolean, ...v1TrackedOptions },
    cleanup: {
      ...configOption,
      'run-id': string,
      receipt: string,
      'dry-run': boolean,
      orphans: boolean,
      now: string,
      ...v1TrackedOptions,
    },
    'cleanup-orphans': {
      ...configOption,
      'dry-run': boolean,
      now: string,
      ...v1TrackedOptions,
    },
    'discard-video': {
      ...configOption, ...v1TrackedOptions, 'run-id': string, 'artifact-id': string,
      'video-sha256': string, 'metadata-sha256': string,
    },
  };
  if (!Object.hasOwn(definitions, command)) throw new Error(`Unknown command: ${command}`);
  const values = options(args, definitions[command]);

  const providedRequestId = values['request-id'] !== undefined
    ? assertValidId('request-id', values['request-id'])
    : undefined;
  if (providedRequestId) ctx.requestId = providedRequestId;
  const correlationId = values['correlation-id'] !== undefined
    ? assertValidId('correlation-id', values['correlation-id'])
    : undefined;

  if (values.text !== undefined) ctx.redaction.sensitiveValues.push(values.text);

  const emitProgress = ctx.jsonMode ? createProgressEmitter(ctx.requestId, process.stderr) : null;

  const config = await loadCliConfig(values.config, ctx);
  if (['validate-profile', 'profile-save', 'preview-source'].includes(command)) {
    let input;
    try {
      input = JSON.parse(await readResponse(process.stdin, 16384));
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
    } catch {
      throw new CliError('invalid_arguments', 'Expected a JSON object on stdin (max 16 KiB)', { exitCode: 2 });
    }
    if (command === 'preview-source') return createSourceService(config).preview(input);
    return studioProfile(config, input, { save: command === 'profile-save', requestId: providedRequestId, checkGateway: true });
  }
  let profileRef;
  if (values['profile-id'] !== undefined || values['profile-revision'] !== undefined) {
    profileRef = { profileId: required(values, 'profile-id'), revision: Number(required(values, 'profile-revision')) };
    const report = await studioProfile(config, profileRef);
    if (!report.valid) throw new CliError('profile_unavailable', 'Profile dependency unavailable');
    const { voiceProfile, aiProfileId } = report.selection;
    values['voice-profile'] ??= voiceProfile;
    config.ai = config.aiRouting.candidates.find(c => c.profileId === aiProfileId);
    config.aiRouting = { ...config.aiRouting, candidates: [config.ai], strategy: 'fixed' };
    config.aiProfilePinned = true;
  }
  if (command === 'ai-profiles') return {
    profiles: listAiAccountProfiles(config),
    supportsStudioRouting: config.ai.transport === 'ai-cli-wrapper',
    supportsAccountTargets: config.ai.transport === 'ai-cli-wrapper',
    supportsTrendOptions: true,
    supportsTrendFocus: true,
    supportsContentDuration: true,
    supportsTemplateRecommend: true,
    supportsSignalCheck: true,
    supportsWeeklyDigest: true,
    supportsGithubCompare: true,
    supportsRepoHowto: true,
    supportsTrendTopicSeries: true,
    supportsTrendTopicGroups: true,
    supportsOverlayLayout: true,
    supportsBrandProfile: true,
    supportsVisualStyles: true,
    supportsGuidance: true,
    supportsStyleRecommend: true,
    ...(config.ai.transport === 'ai-cli-wrapper' && { defaultWorkspaceId: config.ai.workspaceId }),
  };

  const aiAccountPolicy = parseAiAccountPolicy(config, values['ai-account-policy']);
  const app = createApp(config);

  if (command === 'doctor') {
    const report = await app.doctor();
    if (!ctx.jsonMode && !report.ok) process.exitCode = 1;
    return report;
  }

  if (command === 'inspect-content') return app.inspectContent(required(values, 'run-id'));

  if (command === 'status') {
    const lookupRequestId = values['lookup-request-id'];
    const runId = values['run-id'];
    if (lookupRequestId !== undefined && runId !== undefined) {
      throw new CliError('invalid_arguments', '--lookup-request-id and --run-id are mutually exclusive', {
        exitCode: 2,
        retryable: false,
      });
    }
    if (lookupRequestId !== undefined) {
      assertValidId('lookup-request-id', lookupRequestId);
      const record = await app.requests.lookup(lookupRequestId);
      if (!record) {
        throw new CliError('not_found', `Request ${lookupRequestId} not found`, {
          exitCode: 3,
          retryable: false,
        });
      }
      if (record.state === 'skipped') {
        return ctx.jsonMode ? formatRunStatusData(null, record) : record;
      }
      const run = await app.tryStatus(record.runId);
      return ctx.jsonMode ? formatRunStatusData(run, record) : (run ?? record);
    }
    if (runId === undefined) {
      if (ctx.jsonMode) {
        throw new CliError('invalid_arguments', 'Provide either --run-id or --lookup-request-id', {
          exitCode: 2,
          retryable: false,
        });
      }
      required(values, 'run-id');
    }
    const run = await app.status(runId);
    if (!ctx.jsonMode) return run;
    const record = run.commandRequestId ? await app.requests.lookup(run.commandRequestId) : null;
    return formatRunStatusData(run, record);
  }

  const { abort, release } = listenForInterrupt();
  const onEvent = emitProgress
    ? (event) => emitProgress(event.stage ?? `run.${event.state}`, {
      runId: event.runId,
      at: event.at,
      level: event.state === 'failed' || event.state === 'dispatch_unknown' ? 'warn' : 'info',
      ...(event.message ? { message: event.message } : {}),
    })
    : undefined;

  try {
    if (command === 'preview-voice') {
      return await app.previewVoice(required(values, 'run-id'), required(values, 'voice-key'), { signal: abort.signal });
    }
    if (command === 'purge-content') {
      return await app.purgeContent({
        runId: required(values, 'run-id'), planSha256: required(values, 'plan-sha256'),
        dryRun: Boolean(values['dry-run']), signal: abort.signal,
      });
    }
    if (command === 'revise-draft' || command === 'regenerate-draft') {
      const parentRunId = required(values, 'run-id');
      const requestId = required(values, 'request-id');
      let plan;
      if (command === 'revise-draft') {
        const planPath = resolve(required(values, 'plan'));
        ctx.redaction.sensitivePaths.push(planPath);
        plan = JSON.parse(await readBounded(planPath, 4_000_000));
      }
      return await app.requests.withRequest({
        requestId, command, payload: { parentRunId, plan, ...(aiAccountPolicy && { aiAccountPolicy }) },
        correlationId, signal: abort.signal,
        onReserved: (rec) => emitProgress?.('request.reserved', { runId: rec.runId }),
      }, async ({ record, reused, updateState }) => {
        let run = reused ? await app.tryStatus(record.runId) : null;
        try {
          if (run?.state !== 'completed') {
            const execution = { signal: abort.signal, correlationId, onEvent };
            run = run
              ? await app.resume(run.id, execution)
              : await app.forkDraft(parentRunId, plan, {
                ...execution, runId: record.runId, commandRequestId: requestId, aiAccountPolicy,
              });
          }
          const updated = await updateState(run.state);
          return ctx.jsonMode ? formatRunStatusData(run, updated) : run;
        } catch (error) {
          const failed = await app.tryStatus(record.runId).catch(() => null);
          await updateState(failed?.state ?? 'failed');
          throw error;
        }
      });
    }

    if (command === 'collect') {
      const durationPolicy = parseDurationPolicy(values['duration-policy']);
      const profilePath = values['chibi-profile'];
      if (profilePath !== undefined && (values.collector !== 'github-trending' || !values['only-new']
          || values.chibi !== 'true' || !values.template || !isChibiProfilePath(profilePath))) {
        throw new CliError('invalid_arguments', 'A Chibi file requires github-trending --only-new --template and --chibi true', { exitCode: 2 });
      }
      if (values['selected-source-stdin']) {
        try {
          const input = JSON.parse(await readResponse(process.stdin, 16384));
          if (!['url','rss-url'].includes(input.kind) || typeof input.value !== 'string'
              || values[input.kind] !== undefined || !input.itemId || !input.expectedDigest) throw new Error();
          values[input.kind] = input.value;
          values['item-id'] = input.itemId;
          values['expected-digest'] = input.expectedDigest;
        } catch {
          throw new CliError('invalid_arguments', 'Expected a selected source on stdin', { exitCode: 2 });
        }
      }
      const directFlags = ['file', 'url', 'rss-url', 'rss-file'].filter((key) => values[key] !== undefined);
      const isCollectorMode = values.collector !== undefined || values['collector-config'] !== undefined;
      const modeCount = directFlags.length + (isCollectorMode ? 1 : 0);
      if (modeCount !== 1) {
        throw new CliError(
          'invalid_arguments',
          'Provide exactly one of --file, --url, --rss-url, --rss-file or --collector',
          { exitCode: 2, retryable: false },
        );
      }
      let input;
      let normalizedPayload;
      if (isCollectorMode) {
        if (values.collector !== 'github-trending' && (values.angle !== undefined
            || (values['recent-days'] !== undefined && values.collector !== 'trend-topic'))) {
          throw new CliError('invalid_arguments', '--angle and --recent-days require --collector github-trending', { exitCode: 2, retryable: false });
        }
        if (['github-trending', 'github-compare'].includes(values.collector)) {
          if (values['trend-topic'] !== undefined || values['exclude-topics'] !== undefined) {
            throw new CliError('invalid_arguments', '--trend-topic and --exclude-topics require --collector trend-topic', {
              exitCode: 2, retryable: false,
            });
          }
          if (values.chibi !== undefined && !['true', 'false'].includes(values.chibi)) {
            throw new CliError('invalid_arguments', '--chibi must be true or false', { exitCode: 2, retryable: false });
          }
          let parsedLimit;
          if (values.limit !== undefined) {
            if (!/^\d+$/.test(values.limit.trim())) {
              throw new CliError('invalid_arguments', '--limit must be a positive integer', {
                exitCode: 2,
                retryable: false,
              });
            }
            parsedLimit = Number.parseInt(values.limit.trim(), 10);
          }
          input = {
            kind: values.collector,
            ...(values.windows !== undefined ? { windows: values.windows } : {}),
            ...(values.language !== undefined ? { language: values.language } : {}),
            ...(parsedLimit !== undefined ? { limit: parsedLimit } : {}),
            ...(values['trending-base-url'] !== undefined ? { trendingBaseUrl: values['trending-base-url'] } : {}),
            ...(values['readme-base-url'] !== undefined ? { readmeBaseUrl: values['readme-base-url'] } : {}),
            ...(values.template !== undefined ? { template: values.template } : {}),
            ...(values.action !== undefined ? { action: values.action } : {}),
            ...(values.chibi !== undefined && { presentation: { chibi: values.chibi === 'true' } }),
            ...(profilePath && { chibiProfileHash: (await resolveChibiProfile(config, resolve(profilePath))).hash }),
            ...(values['only-new'] ? { onlyNew: true, workflowScope: values['workflow-scope'], dedupPolicy: values['dedup-policy'] } : {}),
            ...(values.angle !== undefined ? { angle: values.angle, workflowScope: values['workflow-scope'] } : {}),
            ...(values['recent-days'] !== undefined ? { recentDays: values['recent-days'] } : {}),
            ...(values['sort-order'] !== undefined ? { sortOrder: values['sort-order'] } : {}),
          };
          if (values['trend-report'] !== undefined || values.overrides !== undefined) {
            throw new CliError('invalid_arguments', '--trend-report and --overrides require --collector tech24 or weekly', {
              exitCode: 2, retryable: false,
            });
          }
        } else {
          if (values.chibi !== undefined && (!values['only-new'] || !['true', 'false'].includes(values.chibi))) {
            throw new CliError('invalid_arguments', '--chibi requires --collector github-trending, github-compare or --only-new', { exitCode: 2, retryable: false });
          }
          const parsedCollector = await parseCollectorCliInput(values, config.cwd, config);
          input = parsedCollector.input;
          normalizedPayload = parsedCollector.normalizedPayload;
        }
      } else {
        const collectorOnlyFlags = [
          'windows', 'language', 'limit', 'trending-base-url', 'readme-base-url', 'template', 'action',
          'feeds', 'period', 'timezone', 'topic-group', 'now', 'clock', 'window-start', 'window-end', 'window-hours',
          'only-new', 'chibi', 'workflow-scope', 'dedup-policy', 'sort-order', 'trend-report', 'overrides',
          'angle', 'recent-days', 'trend-topic', 'exclude-topics',
        ].filter((key) => values[key] !== undefined);
        if (collectorOnlyFlags.length > 0) {
          throw new CliError(
            'invalid_arguments',
            `Collector options (${collectorOnlyFlags.map((k) => `--${k}`).join(', ')}) require --collector`,
            { exitCode: 2, retryable: false },
          );
        }
        const [flag] = directFlags;
        input = { kind: flag, value: values[flag] };
        normalizedPayload = {
          kind: flag,
          value: (flag === 'file' || flag === 'rss-file') ? resolve(values[flag]) : values[flag],
        };
      }
      if (values['item-id'] !== undefined || values['expected-digest'] !== undefined) {
        if (!['url', 'rss-url'].includes(input.kind) ||
            ![values['item-id'], values['expected-digest']].every(v => /^[a-f0-9]{64}$/.test(v))) {
          throw new CliError('invalid_arguments', 'Expected URL and preview item ID and digest', { exitCode: 2 });
        }
        input.itemId = values['item-id'];
        input.expectedDigest = values['expected-digest'];
        normalizedPayload = { ...input };
      }
      const onCollectEvent = emitProgress ? (stage) => emitProgress(stage) : undefined;
      const collected = await app.collect(input, {
        requestId: providedRequestId,
        correlationId,
        durationPolicy,
        ...(normalizedPayload ? { payloadOverride: normalizedPayload } : {}),
        signal: abort.signal,
        onEvent: onCollectEvent,
      });
      // Studio passes a single RSS snapshot directly to the run command.
      if (ctx.jsonMode && (input.kind === 'rss-file' || input.kind === 'rss-url') && collected.items.length === 1) {
        const [{ snapshotId, sourceKey, sourceHash }] = collected.items;
        return { ...collected, snapshotId, sourceKey, sourceHash };
      }
      return collected;
    }

    if (command === 'cleanup-orphans' || (command === 'cleanup' && values.orphans)) {
      if (values['run-id'] !== undefined || values.receipt !== undefined) {
        throw new CliError('invalid_arguments', '--orphans cannot be combined with --run-id or --receipt', {
          exitCode: 2,
          retryable: false,
        });
      }
      const onCleanupEvent = emitProgress ? (stage, meta) => emitProgress(stage, meta) : undefined;
      return await app.cleanupOrphans({
        now: values.now,
        dryRun: Boolean(values['dry-run']),
        signal: abort.signal,
        onEvent: onCleanupEvent,
      });
    }

    if (command === 'discard-video') {
      return await app.cleanup({
        runId: required(values, 'run-id'),
        discardArtifact: {
          artifactId: required(values, 'artifact-id'),
          artifactHashes: { mp4: required(values, 'video-sha256'), metadata: required(values, 'metadata-sha256') },
        },
        signal: abort.signal,
      });
    }

    if (command === 'cleanup') {
      if (values.now !== undefined) {
        throw new CliError('invalid_arguments', '--now is only supported with --orphans or cleanup-orphans', {
          exitCode: 2,
          retryable: false,
        });
      }
      const runId = values['run-id'];
      const receiptArg = values.receipt;
      if (!runId) {
        throw new CliError('invalid_arguments', '--run-id is required for cleanup', {
          exitCode: 2,
          retryable: false,
        });
      }
      if (!receiptArg) {
        throw new CliError('invalid_arguments', '--receipt is required for cleanup', {
          exitCode: 2,
          retryable: false,
        });
      }
      const dryRun = Boolean(values['dry-run']);
      const onCleanupEvent = emitProgress ? (stage, meta) => emitProgress(stage, meta) : undefined;
      if (dryRun || !providedRequestId) {
        return await app.cleanup({
          runId,
          receiptPath: receiptArg,
          dryRun,
          signal: abort.signal,
          onEvent: onCleanupEvent,
        });
      }
      const resolvedReceipt = resolve(receiptArg);
      return await app.requests.withRequest({
        requestId: providedRequestId,
        command: 'cleanup',
        payload: { runId, receipt: resolvedReceipt },
        correlationId,
        fixedRunId: runId,
        signal: abort.signal,
        onReserved: (rec) => emitProgress?.('request.reserved', { runId: rec.runId }),
      }, async ({ record: rec, reused, updateState }) => {
        if (reused) emitProgress?.('request.reused', { runId: rec.runId });
        try {
          const result = await app.cleanup({
            runId,
            receiptPath: receiptArg,
            dryRun: false,
            signal: abort.signal,
            onEvent: onCleanupEvent,
          });
          await updateState('cleaned', {
            artifactId: result.artifactId,
            handoffId: result.handoffId,
          });
          return result;
        } catch (error) {
          const current = await app.tryStatus(runId).catch(() => null);
          await updateState(current?.state ?? 'failed');
          throw error;
        }
      });
    }

    if (command === 'resume') {
      const runId = required(values, 'run-id');
      const onVideoStage = emitProgress
        ? (stage) => emitProgress(`video.${stage}`, { runId })
        : undefined;
      const executeResume = async (updateState) => {
        try {
          const run = await app.resume(runId, {
            signal: abort.signal,
            resendUnknown: values['resend-unknown'],
            correlationId,
            onEvent,
            onVideoStage,
          });
          await updateState?.(run.video?.state === 'completed' && run.artifactId ? 'rendered' : run.state);
          return run;
        } catch (error) {
          const current = await app.tryStatus(runId).catch(() => null);
          await updateState?.(current?.state ?? 'failed');
          throw error;
        }
      };

      let run;
      let record = null;
      if (providedRequestId) {
        const result = await app.requests.withRequest({
          requestId: providedRequestId,
          command: 'resume',
          payload: { runId, resendUnknown: Boolean(values['resend-unknown']) },
          correlationId,
          fixedRunId: runId,
          signal: abort.signal,
          onReserved: (rec) => emitProgress?.('request.reserved', { runId: rec.runId }),
        }, async ({ record: rec, reused, updateState }) => {
          if (reused) {
            emitProgress?.('request.reused', { runId: rec.runId });
            const existing = await app.tryStatus(rec.runId);
            if (isRunCompleteForCommand('resume', existing)) return { run: existing, record: rec };
          }
          const completed = await executeResume(updateState);
          return { run: completed, record: { ...rec, state: completed.state } };
        });
        run = result.run;
        record = result.record;
      } else {
        run = await executeResume();
      }
      return ctx.jsonMode ? formatRunStatusData(run, record) : run;
    }

    const rerenderRequested = Boolean(values.rerender || values['force-rerender']);
    if ((values['rerender-reason'] !== undefined || values['parent-run-id'] !== undefined) && !rerenderRequested) {
      throw new CliError('invalid_arguments', '--rerender-reason and --parent-run-id require --rerender', {
        exitCode: 2,
        retryable: false,
      });
    }
    const validatedWorkflowScope = values['workflow-scope'] !== undefined
      ? normalizeWorkflowScope(values['workflow-scope'])
      : undefined;
    const validatedDedupPolicy = values['dedup-policy'] !== undefined
      ? normalizeDedupPolicy(values['dedup-policy'])
      : undefined;
    const validatedParentRunId = values['parent-run-id'] !== undefined
      ? assertValidId('parent-run-id', values['parent-run-id'])
      : undefined;

    const publishMetaPath = values['publish-meta'] !== undefined ? resolve(values['publish-meta']) : undefined;
    const publishMeta = publishMetaPath !== undefined
      ? JSON.parse((await readBounded(publishMetaPath, 1_000_000)).toString('utf8'))
      : undefined;
    let videoSettings;
    if (values['video-settings'] !== undefined) {
      try {
        videoSettings = validateVideoSettings(JSON.parse(values['video-settings']), '--video-settings');
      } catch (error) {
        if (error instanceof CliError) throw error;
        const isContentModeErr = /contentMode|targetMinutes|maxEpisodes|durationPolicy/.test(error.message);
        throw new CliError(isContentModeErr ? 'invalid_video_settings' : 'invalid_arguments', error.message, { exitCode: 2, retryable: false });
      }
    }
    if (values['content-mode'] !== undefined) {
      videoSettings = { ...videoSettings, contentMode: values['content-mode'] };
    }
    if (videoSettings && ('contentMode' in videoSettings || 'targetMinutes' in videoSettings || 'maxEpisodes' in videoSettings
        || 'durationPolicy' in videoSettings)) {
      validateContentModeOptions(videoSettings);
    }
    if (values['hide-captions'] && values['show-captions']) {
      throw new CliError('invalid_arguments', 'Choose either --hide-captions or --show-captions', { exitCode: 2 });
    }
    if (values['hide-captions'] || values['show-captions']) {
      const mode = videoSettings?.captions ?? config.captions?.mode;
      videoSettings = { ...videoSettings, captions: values['hide-captions'] ? 'disabled' : (mode === 'word' ? 'word' : 'segment') };
    }

    if (values.chibi !== undefined && !['true', 'false'].includes(values.chibi)) {
      throw new CliError('invalid_arguments', '--chibi must be true or false', {
        exitCode: 2, retryable: false,
      });
    }
    const presentation = values.chibi === undefined ? {} : { presentation: { chibi: values.chibi === 'true' } };
    const profileSelector = values['chibi-profile'];
    const chibiProfile = profileSelector !== undefined && isChibiProfilePath(profileSelector)
      ? resolve(profileSelector) : profileSelector;
    const template = {
      ...presentation,
      ...(values.template !== undefined && { template: values.template }),
      ...(values['template-path'] !== undefined && { templatePath: values['template-path'] }),
    };
    const brandProfile = values['brand-profile'] !== undefined ? resolve(required(values, 'brand-profile')) : undefined;
    // `none` is a word of its own; a file with that name is ./none.
    const outro = values.outro !== undefined && required(values, 'outro') !== 'none' ? resolve(values.outro) : values.outro;
    const brandPayload = { ...(brandProfile && { brandProfile }), ...(outro && { outro }) };
    const knownRequest = Boolean(providedRequestId && await app.requests.lookup(providedRequestId));
    // Bad files are refused before the request ID is reserved. The run of a known one has its brand pinned.
    const brand = knownRequest || !(brandProfile || outro) ? undefined
      : await app.checkBrand({ runId: values['run-id'] }, { brandProfile, outro, signal: abort.signal });
    // A position the template cannot take is refused before the request ID is reserved. A known
    // request ID goes on: its run has the position pinned.
    // The same goes for an unknown visual style.
    const target = values['run-id'] !== undefined ? { runId: values['run-id'] } : template;
    if (!knownRequest && (target.runId || Boolean(target.template) !== Boolean(target.templatePath))) {
      if (command !== 'prepare-voice') await app.checkStyle(target, videoSettings?.styleId);
      if (videoSettings?.overlayLayout && ['run', 'render'].includes(command)) {
        await app.checkOverlayLayout(target, videoSettings.overlayLayout, brand);
      }
    }
    const musicFile = values['music-file'] && resolve(values['music-file']);
    if (musicFile) ctx.redaction.sensitivePaths.push(musicFile);
    const parsedEpisodeIndex = values['episode-index'] !== undefined ? Number(values['episode-index']) : undefined;
    if (values['episode-index'] !== undefined && (!Number.isInteger(parsedEpisodeIndex) || parsedEpisodeIndex < 1)) {
      throw new CliError('invalid_arguments', '--episode-index must be an integer >= 1', { exitCode: 2, retryable: false });
    }
    const runOptions = {
      profileRef,
      aiAccountPolicy,
      signal: abort.signal,
      musicFile,
      voiceProfile: values['voice-profile'],
      voiceRef: values['voice-ref'],
      voiceRevision: values['voice-revision'] === undefined ? undefined : assertValidId('voice-revision', values['voice-revision']),
      chibiProfile,
      brandProfile,
      outro,
      brand,
      videoSettings,
      publishMeta,
      output: values.output,
      correlationId,
      onEvent,
      ...(values['series-id'] !== undefined ? { seriesId: values['series-id'] } : {}),
      ...(parsedEpisodeIndex !== undefined ? { episodeIndex: parsedEpisodeIndex } : {}),
      ...(emitProgress ? { onVideoStage: (stage) => emitProgress(`video.${stage}`) } : {}),
      ...(validatedWorkflowScope !== undefined ? { workflowScope: validatedWorkflowScope } : {}),
      ...(validatedDedupPolicy !== undefined ? { dedupPolicy: validatedDedupPolicy } : {}),
      ...(values['source-key'] !== undefined ? { sourceKey: values['source-key'] } : {}),
      ...(rerenderRequested ? { rerender: true } : {}),
      ...(values['rerender-reason'] !== undefined ? { rerenderReason: values['rerender-reason'] } : {}),
      ...(validatedParentRunId !== undefined ? { parentRunId: validatedParentRunId } : {}),
    };

    if (command === 'prepare-voice') {
      const runId = required(values, 'run-id');
      const requestId = required(values, 'request-id');
      const voiceRevision = runOptions.voiceRevision;
      return await app.requests.withRequest({
        requestId, command, fixedRunId: runId, correlationId, signal: abort.signal,
        payload: {
          runId, voiceRevision, videoSettings, voiceProfile: runOptions.voiceProfile,
          voiceRef: runOptions.voiceRef ? resolve(runOptions.voiceRef) : undefined,
        },
        onReserved: (rec) => emitProgress?.('request.reserved', { runId: rec.runId }),
      }, async ({ updateState }) => {
        try {
          const prepared = await app.render(runId, {
            ...runOptions, voiceOnly: true,
            onVideoStage: (stage) => emitProgress?.(`video.${stage}`, { runId }),
          });
          await updateState(prepared.state);
          return prepared;
        } catch (error) {
          await updateState('failed');
          throw error;
        }
      });
    }

    if (command === 'render') {
      if (runOptions.voiceRevision && !values['run-id']) {
        throw new CliError('invalid_arguments', '--voice-revision requires --run-id', { exitCode: 2 });
      }
      if (values['run-id'] && (values.plan !== undefined || Object.keys(template).length)) {
        throw new Error('Use --run-id or --plan with a template');
      }
      if (values['run-id']) {
        const runId = values['run-id'];
        const renderOptions = {
          ...runOptions,
          ...(emitProgress ? { onVideoStage: (stage) => emitProgress(`video.${stage}`, { runId }) } : {}),
        };
        const executeRender = async (updateState) => {
          try {
            const run = await app.render(runId, renderOptions);
            await updateState?.(run.video?.state === 'completed' && run.artifactId ? 'rendered' : (run.video?.state ?? run.state));
            return run;
          } catch (error) {
            const current = await app.tryStatus(runId).catch(() => null);
            await updateState?.(current?.video?.state ?? current?.state ?? 'failed');
            throw error;
          }
        };
        let run;
        let record = null;
        if (providedRequestId) {
          const result = await app.requests.withRequest({
            requestId: providedRequestId,
            command: 'render',
            payload: {
              runId,
              ...(runOptions.voiceRevision && { voiceRevision: runOptions.voiceRevision }),
              ...(values['voice-profile'] !== undefined ? { voiceProfile: values['voice-profile'] } : {}),
              voiceRef: values['voice-ref'] ? resolve(values['voice-ref']) : null,
              ...(chibiProfile && { chibiProfile }),
              ...brandPayload,
              ...(musicFile && { musicFile }),
              ...(videoSettings && { videoSettings }),
              ...(publishMetaPath !== undefined ? { publishMetaPath } : {}),
              output: values.output ? resolve(values.output) : null,
            },
            correlationId,
            fixedRunId: runId,
            signal: abort.signal,
            onReserved: (rec) => emitProgress?.('request.reserved', { runId: rec.runId }),
          }, async ({ record: rec, reused, updateState }) => {
            if (reused) {
              emitProgress?.('request.reused', { runId: rec.runId });
              const existing = await app.tryStatus(rec.runId);
              if (isRunCompleteForCommand('render', existing)) return { run: existing, record: rec };
            }
            const completed = await executeRender(updateState);
            return { run: completed, record: { ...rec, state: completed.video?.state ?? completed.state } };
          });
          run = result.run;
          record = result.record;
        } else {
          run = await executeRender();
        }
        return ctx.jsonMode ? formatRunStatusData(run, record) : run;
      }

      if (Boolean(template.template) === Boolean(template.templatePath)) throw new Error('Provide exactly one template with --plan');
      const planPath = resolve(required(values, 'plan'));
      const plan = JSON.parse(await readBounded(planPath, 4_000_000));
      let run;
      let record = null;
      if (providedRequestId) {
        const result = await app.requests.withRequest({
          requestId: providedRequestId,
          command: 'render',
          payload: {
            plan: planPath,
            template: values.template ?? null,
            templatePath: values['template-path'] ? resolve(values['template-path']) : null,
            ...presentation,
            ...(values['voice-profile'] !== undefined ? { voiceProfile: values['voice-profile'] } : {}),
            voiceRef: values['voice-ref'] ? resolve(values['voice-ref']) : null,
            ...(chibiProfile && { chibiProfile }),
            ...brandPayload,
            ...(musicFile && { musicFile }),
            ...(videoSettings && { videoSettings }),
            ...(publishMetaPath !== undefined ? { publishMetaPath } : {}),
            output: values.output ? resolve(values.output) : null,
          },
          correlationId,
          signal: abort.signal,
          onReserved: (rec) => emitProgress?.('request.reserved', { runId: rec.runId }),
        }, async ({ record: rec, reused, updateState }) => {
          if (reused) {
            emitProgress?.('request.reused', { runId: rec.runId });
            const existing = await app.tryStatus(rec.runId);
            if (existing) {
              if (isRunCompleteForCommand('render', existing)) return { run: existing, record: rec };
              const resumed = await app.resume(rec.runId, { signal: abort.signal, correlationId, onEvent });
              await updateState(resumed.video?.state ?? resumed.state);
              return { run: resumed, record: { ...rec, state: resumed.video?.state ?? resumed.state } };
            }
            emitProgress?.('request.resuming_prepare', { runId: rec.runId });
          }
          try {
            const completed = await app.renderPlan(plan, template, {
              ...runOptions,
              runId: rec.runId,
              commandRequestId: providedRequestId,
              onPrepared: async () => {
                await updateState('prepared');
                emitProgress?.('request.prepared', { runId: rec.runId });
              },
            });
            await updateState(completed.video?.state ?? completed.state);
            return { run: completed, record: { ...rec, state: completed.video?.state ?? completed.state } };
          } catch (error) {
            const current = await app.tryStatus(rec.runId).catch(() => null);
            if (current) await updateState(current.video?.state ?? current.state);
            throw error;
          }
        });
        run = result.run;
        record = result.record;
      } else {
        run = await app.renderPlan(plan, template, runOptions);
      }
      return ctx.jsonMode ? formatRunStatusData(run, record) : run;
    }

    // generate / run
    const sourceFlags = ['text', 'topic', 'file', 'url', 'snapshot-id'].filter((key) => values[key] !== undefined);
    if (sourceFlags.length !== 1) {
      if (!ctx.jsonMode && values['snapshot-id'] === undefined) {
        throw new Error('Provide exactly one of --text, --topic, --file or --url');
      }
      throw new CliError('invalid_arguments', 'Provide exactly one of --text, --topic, --file, --url or --snapshot-id', {
        exitCode: 2,
        retryable: false,
      });
    }
    const [flag] = sourceFlags;
    const kind = flag === 'snapshot-id' ? 'snapshot' : flag;
    const requestPayload = {
      source: { kind, value: values[flag] },
      language: values.language ?? 'vi',
      ...template,
    };
    // Validate request schema before reserving any request ID.
    validate('request/v1', requestPayload, 'request');

    const trendReport = values['trend-report'];
    const trendTopic = values['trend-topic'];
    if (Boolean(trendReport) !== Boolean(trendTopic)) {
      throw new CliError('invalid_arguments', '--trend-report and --trend-topic are used together', {
        exitCode: 2, retryable: false,
      });
    }
    const trendFocus = values['trend-focus'];
    if (trendFocus !== undefined && (!trendTopic || !Object.hasOwn(TREND_FOCUS, trendFocus))) {
      throw new CliError('invalid_arguments', 'Invalid --trend-focus or missing --trend-topic', {
        exitCode: 2, retryable: false,
      });
    }
    // A bad file is refused before the request ID is reserved and before any AI call.
    if (values.guidance !== undefined) runOptions.guidance = await loadGuidance(resolve(values.guidance));
    const ranked = trendTopic ? await findReport(config, trendReport) : null;
    if (trendTopic) runOptions.trend = { topicKey: trendTopic, ...topicGuidance(ranked, trendTopic, Date.now(), trendFocus) };

    const normalizedPayload = {
      source: {
        kind,
        value: kind === 'file' ? resolve(values[flag]) : values[flag],
      },
      language: requestPayload.language,
      ...(profileRef && { profileRef }),
      ...(aiAccountPolicy && { aiAccountPolicy }),
      template: values.template ?? null,
      templatePath: values['template-path'] ? resolve(values['template-path']) : null,
      ...presentation,
      ...brandPayload,
      ...(command === 'run' ? {
        ...(values['voice-profile'] !== undefined ? { voiceProfile: values['voice-profile'] } : {}),
        voiceRef: values['voice-ref'] ? resolve(values['voice-ref']) : null,
        ...(chibiProfile && { chibiProfile }),
        ...(musicFile && { musicFile }),
        ...(videoSettings && { videoSettings }),
        ...(publishMetaPath !== undefined ? { publishMetaPath } : {}),
        output: values.output ? resolve(values.output) : null,
      } : { ...(values['video-settings'] !== undefined && { videoSettings }) }),
      ...(validatedWorkflowScope !== undefined ? { workflowScope: validatedWorkflowScope } : {}),
      ...(validatedDedupPolicy !== undefined ? { dedupPolicy: validatedDedupPolicy } : {}),
      ...(values['source-key'] !== undefined ? { sourceKey: values['source-key'] } : {}),
      ...(rerenderRequested ? { rerender: true } : {}),
      ...(values['rerender-reason'] !== undefined ? { rerenderReason: values['rerender-reason'] } : {}),
      ...(validatedParentRunId !== undefined ? { parentRunId: validatedParentRunId } : {}),
      ...(trendTopic && { trendReport, trendTopic, trendReportDigest: ranked && sha256(json(ranked)) }),
      ...(trendFocus && { trendFocus }),
      ...(runOptions.guidance && { guidanceDigest: runOptions.guidance.digest }),
    };

    let run;
    let record = null;
    if (providedRequestId) {
      const result = await app.requests.withRequest({
        requestId: providedRequestId,
        command,
        payload: normalizedPayload,
        correlationId,
        signal: abort.signal,
        onReserved: (rec) => emitProgress?.('request.reserved', { runId: rec.runId }),
      }, async ({ record: rec, reused, updateState }) => {
        if (reused) {
          emitProgress?.('request.reused', { runId: rec.holdingRunId ?? rec.runId });
          if (rec.state === 'skipped') {
            return { run: null, record: rec };
          }
          const existing = await app.tryStatus(rec.runId);
          if (existing) {
            if (isRunCompleteForCommand(command, existing)) {
              return { run: existing, record: rec };
            }
            try {
              const resumed = await app.resume(rec.runId, {
                signal: abort.signal,
                correlationId,
                onEvent,
              });
              await updateState(resumed.state);
              return { run: resumed, record: { ...rec, state: resumed.state } };
            } catch (error) {
              const current = await app.tryStatus(rec.runId).catch(() => null);
              if (current) await updateState(current.state);
              throw error;
            }
          }
          emitProgress?.('request.resuming_prepare', { runId: rec.runId });
        }

        try {
          const completed = await app[command](requestPayload, {
            ...runOptions,
            runId: rec.runId,
            commandRequestId: providedRequestId,
            onPrepared: async () => {
              await updateState('prepared');
              emitProgress?.('request.prepared', { runId: rec.runId });
            },
          });
          if (completed?.state === 'skipped') {
            const updatedRec = await updateState('skipped', {
              runId: completed.holdingRunId,
              holdingRunId: completed.holdingRunId,
              holdingStatus: completed.holdingStatus,
              dedupReason: completed.reason,
              workflowScope: completed.workflowScope,
              dedupPolicy: completed.dedupPolicy,
              sourceKey: completed.sourceKey,
              sourceHash: completed.sourceHash,
              templateId: completed.templateId,
              templateVersion: completed.templateVersion,
              language: completed.language,
              ...(completed.artifactId ? { artifactId: completed.artifactId } : {}),
              ...(completed.warnings && { warnings: completed.warnings }),
            });
            emitProgress?.('run.skipped', { runId: completed.holdingRunId });
            return { run: completed, record: updatedRec };
          }
          await updateState(completed.state);
          return { run: completed, record: { ...rec, state: completed.state } };
        } catch (error) {
          const current = await app.tryStatus(rec.runId).catch(() => null);
          if (current) await updateState(current.state);
          throw error;
        }
      });
      run = result.run;
      record = result.record;
    } else {
      run = await app[command](requestPayload, runOptions);
      if (run?.state === 'skipped') {
        emitProgress?.('run.skipped', { runId: run.holdingRunId });
      }
    }

    return ctx.jsonMode ? formatRunStatusData(run, record) : (run ?? record);
  } finally {
    release();
  }
}

const rawArgs = process.argv.slice(2);
const jsonMode = hasJsonFlag(rawArgs);
const peekedRequestId = peekOption(rawArgs, '--request-id');
const ctx = {
  jsonMode,
  requestId: isValidId(peekedRequestId) ? peekedRequestId : generateRequestId(),
  redaction: { secrets: [], sensitiveValues: [], sensitivePaths: [] },
};

try {
  const result = await main(rawArgs, ctx);
  if (result !== undefined) {
    if (ctx.jsonMode) {
      process.stdout.write(JSON.stringify(successEnvelope(ctx.requestId, result)) + '\n');
      process.exitCode = 0;
    } else {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    }
  }
} catch (error) {
  if (ctx.jsonMode) {
    const classified = classifyError(error, ctx.redaction);
    process.stdout.write(JSON.stringify(errorEnvelope(ctx.requestId, classified)) + '\n');
    process.exitCode = classified.exitCode;
  } else {
    process.stderr.write(`${error.runId ? `Run ${error.runId}: ` : ''}${sanitizeMessage(error.message, ctx.redaction)}\n`);
    process.exitCode = (
      error instanceof CliError
      && (error.code?.startsWith('lock_') || ['cleanup', 'cleanup-orphans', 'discard-video'].includes(rawArgs[0]))
    ) ? error.exitCode : 1;
  }
}
