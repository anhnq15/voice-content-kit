#!/usr/bin/env node
// Runs one tier of the test suite: `fast` or `render`. `npm test` still runs everything.
// `render v10` runs one render file, `render v14.2` one shard of it; `matrix` prints the CI jobs as JSON.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Files that render real video or frames. A new test file is in the fast tier unless it is listed here.
const render = /^(v(05|1[0-6]|3[4-7]|41)|render)-/;
// Files too slow for one CI job; each reads TEST_SHARD itself.
const shards = { v14: 3 };

const [tier, only] = process.argv.slice(2);
if (tier !== 'fast' && tier !== 'render' && tier !== 'matrix') {
  console.error('usage: run-tests.mjs fast|render [prefix]|matrix');
  process.exit(2);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const all = readdirSync(new URL('../tests/', import.meta.url))
  .filter((name) => name.endsWith('.test.mjs'))
  .sort();

if (tier === 'matrix') {
  console.log(JSON.stringify(all.filter((name) => render.test(name)).flatMap((name) => {
    const id = name.split('-')[0];
    return shards[id] ? Array.from({ length: shards[id] }, (_, index) => `${id}.${index + 1}`) : [id];
  })));
  process.exit(0);
}

const [prefix, shard] = only?.split('.') ?? [];
const files = all
  .filter((name) => render.test(name) === (tier === 'render') && (!prefix || name.startsWith(`${prefix}-`)))
  .map((name) => `tests/${name}`);
// Without files, `node --test` would search the whole repository.
if (!files.length) {
  console.error(`no ${tier} test file matches ${only}`);
  process.exit(2);
}

const { status } = spawnSync(process.execPath, ['--test', ...files], {
  cwd: root, stdio: 'inherit', env: { ...process.env, ...(shard && { TEST_SHARD: shard }) },
});
process.exit(status ?? 1);
