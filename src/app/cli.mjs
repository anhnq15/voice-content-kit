#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createApp, loadConfig, resolveTemplate } from './index.mjs';
import { readBounded } from '../services/files.mjs';
import { builtInTemplates } from '../services/template.mjs';

const help = `contentkit <command>

  init [--dir PATH]
  doctor [--config PATH]
  templates list [--config PATH]
  templates check --path PATH
  generate [--config PATH] (--template ID[@VERSION] | --template-path PATH)
           (--text TEXT | --topic TOPIC | --file PATH | --url URL) [--language vi]
  run [--config PATH] (--template ID[@VERSION] | --template-path PATH)
      (--text TEXT | --topic TOPIC | --file PATH | --url URL) [--language vi]
      [--voice-ref PATH] [--output PATH]
  render [--config PATH] (--run-id ID | --plan PATH (--template ID | --template-path PATH))
         [--voice-ref PATH] [--output PATH]
  status [--config PATH] --run-id ID
  resume [--config PATH] --run-id ID [--resend-unknown]
`;
const string = { type: 'string' };
const configOption = { config: string };
const templateOptions = { template: string, 'template-path': string };
const sourceOptions = { ...templateOptions, text: string, topic: string, file: string, url: string, language: string };
const mediaOptions = { 'voice-ref': string, output: string };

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
examples: [examples/plan.json]
outputSchema: slide-plan/v1
assetsDir: assets
renderer: {kind: remotion, composition: editorial-slides, width: 1080, height: 1920, fps: 30}
`, { flag: 'wx' });
  return { config: resolve(root, 'contentkit.yaml'), starter };
}

async function main([command, ...args]) {
  if (!command || command === '--help' || args.includes('--help')) {
    process.stdout.write(help);
    return;
  }
  if (command === 'init') return init(options(args, { dir: string }));

  if (command === 'templates') {
    const [action, ...flags] = args;
    if (action === 'check') {
      const template = await resolveTemplate(required(options(flags, { path: string }), 'path'));
      return { id: template.manifest.id, version: template.manifest.version, hash: template.hash, assets: template.assets };
    }
    if (action === 'list') {
      const values = options(flags, configOption);
      return createApp(await loadConfig(values.config)).listTemplates();
    }
    throw new Error('Expected templates list or templates check');
  }

  const definitions = {
    doctor: configOption,
    generate: { ...configOption, ...sourceOptions },
    run: { ...configOption, ...sourceOptions, ...mediaOptions },
    render: { ...configOption, ...templateOptions, ...mediaOptions, 'run-id': string, plan: string },
    status: { ...configOption, 'run-id': string },
    resume: { ...configOption, 'run-id': string, 'resend-unknown': { type: 'boolean' } },
  };
  if (!Object.hasOwn(definitions, command)) throw new Error(`Unknown command: ${command}`);
  const values = options(args, definitions[command]);
  const app = createApp(await loadConfig(values.config));
  if (command === 'doctor') {
    const report = await app.doctor();
    if (!report.ok) process.exitCode = 1;
    return report;
  }
  if (command === 'status') return app.status(required(values, 'run-id'));

  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    if (command === 'resume') return await app.resume(required(values, 'run-id'), {
      signal: abort.signal, resendUnknown: values['resend-unknown'],
    });
    const template = {
      ...(values.template !== undefined && { template: values.template }),
      ...(values['template-path'] !== undefined && { templatePath: values['template-path'] }),
    };
    const runOptions = { signal: abort.signal, voiceRef: values['voice-ref'], output: values.output };
    if (command === 'render') {
      if (values['run-id'] && (values.plan !== undefined || Object.keys(template).length)) {
        throw new Error('Use --run-id or --plan with a template');
      }
      if (values['run-id']) return await app.render(values['run-id'], runOptions);
      if (Object.keys(template).length !== 1) throw new Error('Provide exactly one template with --plan');
      const plan = JSON.parse(await readBounded(resolve(required(values, 'plan')), 4_000_000));
      return await app.renderPlan(plan, template, runOptions);
    }
    const sources = ['text', 'topic', 'file', 'url'].filter((key) => values[key] !== undefined);
    if (sources.length !== 1) throw new Error('Provide exactly one of --text, --topic, --file or --url');
    const [kind] = sources;
    return await app[command]({
      source: { kind, value: values[kind] }, language: values.language ?? 'vi', ...template,
    }, runOptions);
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

try {
  const result = await main(process.argv.slice(2));
  if (result !== undefined) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} catch (error) {
  process.stderr.write(`${error.runId ? `Run ${error.runId}: ` : ''}${error.message}\n`);
  process.exitCode = 1;
}
