import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

async function sources() {
  const root = new URL('../src/', import.meta.url);
  const files = (await readdir(root, { recursive: true })).filter((name) => name.endsWith('.mjs'));
  return (await Promise.all(files.map((name) => read(`src/${name}`)))).join('\n');
}

function missing(expected, documented) {
  return [...expected].filter((item) => !documented.has(item)).sort();
}

test('the feature page lists exactly the commands of the CLI', async () => {
  const cli = await read('src/app/cli.mjs');
  const help = cli.match(/const help = `([\s\S]*?)`;/)[1];
  const commands = new Set();
  for (const line of help.split('\n').slice(1)) {
    // A command line is indented by two spaces; "collect selection:" and "run/generate profile:" are notes.
    const names = line.match(/^ {2}([a-z][a-z-]*(?: \| [a-z][a-z-]*)*)(?= |$)(?! selection:)/)?.[1];
    for (const name of names?.split(' | ') ?? []) commands.add(name);
  }
  assert.ok(commands.size > 20, 'the help text is parsed');
  const page = await read('docs/02-architecture/02-features.md');
  const documented = new Set([...page.matchAll(/^\| `contentkit ([a-z-]+)/gm)].map((match) => match[1]));
  assert.deepEqual(missing(commands, documented), [], 'commands missing from the page');
  assert.deepEqual(missing(documented, commands), [], 'commands the CLI does not have');
});

test('the error page lists every error code raised in src', async () => {
  const code = await sources();
  const codes = new Set([...code.matchAll(/(?:Cli|Gateway)Error\(\s*'([a-z][a-z0-9_]*)'/g)].map((match) => match[1]));
  assert.ok(codes.size > 40, 'error codes are parsed');
  const page = await read('docs/05-troubleshooting/01-error-codes.md');
  const documented = new Set([...page.matchAll(/^\| `([a-z][a-z0-9_]*)` \|/gm)].map((match) => match[1]));
  assert.deepEqual(missing(codes, documented), [], 'codes missing from the page');
  assert.deepEqual([...documented].filter((item) => !code.includes(`'${item}'`)), [], 'codes the kit never raises');
});

test('the environment page lists every variable the kit reads', async () => {
  const code = await sources();
  const names = new Set([...code.matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)].map((match) => match[1]));
  for (const [, name] of code.matchAll(/const ENV_[A-Z_]+ = '([A-Z][A-Z0-9_]+)'/g)) names.add(name);
  names.delete('PATH');
  assert.ok(names.size >= 10, 'variables are parsed');
  const page = await read('docs/01-setup/02-environment.md');
  assert.deepEqual(missing(names, new Set([...page.matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((match) => match[1]))), []);
});

test('the config page lists every key of config.v1.schema.json', async () => {
  const schema = JSON.parse(await read('src/contracts/config.v1.schema.json'));
  const maps = { 'ai.profiles': ['ai.profiles.*', 'profile'], 'tts.profiles': ['tts.profiles.*', 'voiceProfile'] };
  const keys = new Set();
  function walk(node, prefix) {
    for (const [name, child] of Object.entries(node.properties)) {
      const path = prefix ? `${prefix}.${name}` : name;
      if (maps[path]) walk(schema.definitions[maps[path][1]], maps[path][0]);
      else if (child.properties) walk(child, path);
      else keys.add(path);
    }
  }
  walk(schema, '');
  assert.ok(keys.size > 60, 'schema keys are parsed');
  const page = await read('docs/01-setup/08-config-reference.md');
  const documented = new Set([...page.matchAll(/^\| `([^`]+)` \|/gm)].map((match) => match[1]));
  assert.deepEqual(missing(keys, documented), [], 'keys missing from the page');
  assert.deepEqual(missing(documented, keys), [], 'keys the schema does not have');
});
