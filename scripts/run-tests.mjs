#!/usr/bin/env node
// Runs one tier of the test suite: `fast` or `render`. `npm test` still runs everything.
// `render v10` runs one render file; `matrix` prints the render files as JSON for CI.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Files that render real video or frames. A new test file is in the fast tier unless it is listed here.
const render = /^v(05|1[0-6])-/;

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
  console.log(JSON.stringify(all.filter((name) => render.test(name)).map((name) => name.split('-')[0])));
  process.exit(0);
}

const files = all
  .filter((name) => render.test(name) === (tier === 'render') && (!only || name.startsWith(`${only}-`)))
  .map((name) => `tests/${name}`);
// Without files, `node --test` would search the whole repository.
if (!files.length) {
  console.error(`no ${tier} test file matches ${only}`);
  process.exit(2);
}

const { status } = spawnSync(process.execPath, ['--test', ...files], { cwd: root, stdio: 'inherit' });
process.exit(status ?? 1);
