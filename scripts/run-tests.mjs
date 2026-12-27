#!/usr/bin/env node
// Runs one tier of the test suite: `fast` or `render`. `npm test` still runs everything.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Files that render real video or frames. A new test file is in the fast tier unless it is listed here.
const render = /^v(05|1[0-6])-/;

const tier = process.argv[2];
if (tier !== 'fast' && tier !== 'render') {
  console.error('usage: run-tests.mjs fast|render');
  process.exit(2);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const files = readdirSync(new URL('../tests/', import.meta.url))
  .filter((name) => name.endsWith('.test.mjs') && render.test(name) === (tier === 'render'))
  .sort()
  .map((name) => `tests/${name}`);

const { status } = spawnSync(process.execPath, ['--test', ...files], { cwd: root, stdio: 'inherit' });
process.exit(status ?? 1);
