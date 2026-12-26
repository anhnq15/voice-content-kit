import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { validate } from '../../contracts/index.mjs';
import { CliError } from '../cli-v1.mjs';
import { atomicWrite, containedPath, json, readBounded } from '../files.mjs';

const EVIDENCE_LIMIT = 4_000_000;
/** Store used when a caller names none; the CLI passes `config.paths.trendsDir`. */
export const DEFAULT_TRENDS_DIR = 'data/trends';

export function evidencePath(evidenceId, { dir = DEFAULT_TRENDS_DIR } = {}) {
  if (!/^ev_[A-Za-z0-9_-]{1,125}$/.test(evidenceId)) {
    throw new CliError('invalid_arguments', 'Invalid evidence ID', { exitCode: 2 });
  }
  return join(dir, evidenceId, 'evidence.json');
}

export async function readEvidence(evidenceId, options) {
  const raw = await readBounded(evidencePath(evidenceId, options), EVIDENCE_LIMIT);
  return validate('trend-evidence/v1', JSON.parse(raw.toString('utf8')), 'evidence');
}

export async function writeEvidence(evidence, options) {
  validate('trend-evidence/v1', evidence, 'evidence');
  const path = evidencePath(evidence.evidenceId, options);
  await mkdir(join(path, '..'), { recursive: true, mode: 0o700 });
  await atomicWrite(path, json(evidence));
  return path;
}

/** Copy for the research agent; an `evidence` symlink that leaves the workspace is refused. */
export async function copyToWorkspace(evidence, workspace) {
  await mkdir(join(workspace, 'evidence'), { recursive: true, mode: 0o700 });
  const path = join(await containedPath(workspace, 'evidence'), `${evidence.evidenceId}.json`);
  await atomicWrite(path, json(evidence));
  return path;
}
