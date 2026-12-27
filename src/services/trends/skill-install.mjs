import { mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWrite, containedPath, json, readBounded, sha256 } from '../files.mjs';
import { resolveWorkspace } from './workspace.mjs';

const SOURCE = fileURLToPath(new URL('../../../skills/trend-research/', import.meta.url));
const PARENTS = [['.claude', 'skills'], ['.agents', 'skills']];
const FILE_LIMIT = 256_000;

const recordPath = (config) => join(config.paths.trendsDir, 'skill-workspaces.json');

async function readSkill(root) {
  const names = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name !== '.digest')
    .map((entry) => join(entry.parentPath, entry.name).slice(join(root, sep).length).split(sep).join('/'))
    .sort();
  return Promise.all(names.map(async (name) => [name, await readBounded(join(root, name), FILE_LIMIT)]));
}

const digestOf = (files) => sha256(JSON.stringify(files.map(([name, data]) => [name, sha256(data)])));

async function installedWorkspaces(config) {
  try {
    return JSON.parse((await readBounded(recordPath(config), FILE_LIMIT)).toString('utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

/** Copy the skill for claude (`.claude`) and for codex and antigravity (`.agents`). */
export async function installSkill(config, { workspace }) {
  const root = await resolveWorkspace(config, workspace, '--workspace');
  const files = await readSkill(SOURCE);
  const digest = digestOf(files);
  const paths = [];
  for (const parent of PARENTS) {
    await mkdir(join(root, ...parent), { recursive: true });
    const target = join(await containedPath(root, join(...parent)), 'trend-research');
    await rm(target, { recursive: true, force: true });
    for (const [name, data] of [...files, ['.digest', `${digest}\n`]]) {
      await mkdir(dirname(join(target, name)), { recursive: true });
      await atomicWrite(join(target, name), data);
    }
    paths.push(target);
  }
  // Remembered so `doctor` can tell which copies are out of date.
  const known = new Set(await installedWorkspaces(config));
  await mkdir(config.paths.trendsDir, { recursive: true, mode: 0o700 });
  await atomicWrite(recordPath(config), json([...known.add(root)]));
  return { paths, digest };
}

/** Skill directories of a workspace that are missing or differ from the kit. */
export async function staleSkillCopies(workspace, digest) {
  const expected = digest ?? digestOf(await readSkill(SOURCE));
  const stale = [];
  for (const parent of PARENTS) {
    const target = join(workspace, ...parent, 'trend-research');
    const current = await readBounded(join(target, '.digest'), FILE_LIMIT)
      .then(async (recorded) => recorded.toString('utf8').trim() === expected && digestOf(await readSkill(target)) === expected)
      .catch(() => false);
    if (!current) stale.push(target);
  }
  return stale;
}

/** Check whether a workspace already has the current skill copies installed. */
export async function checkWorkspaceSkill(config, { workspace }) {
  const root = await resolveWorkspace(config, workspace, '--workspace');
  const expected = digestOf(await readSkill(SOURCE));
  const stalePaths = await staleSkillCopies(root, expected);
  return {
    workspace: root,
    ready: stalePaths.length === 0,
    stalePaths,
    digest: expected,
  };
}

/** `null` when the skill was never installed from this configuration. */
export async function checkSkillInstalls(config) {
  const workspaces = await installedWorkspaces(config);
  if (!workspaces.length) return null;
  const digest = digestOf(await readSkill(SOURCE));
  const stale = [];
  for (const workspace of workspaces) stale.push(...await staleSkillCopies(workspace, digest));
  if (stale.length) {
    throw new Error(`Skill trend-research differs from the kit, run trends install-skill again: ${stale.join(', ')}`);
  }
  return `${workspaces.length} workspace(s) up to date`;
}
