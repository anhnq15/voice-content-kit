import { realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { CliError } from '../cli-v1.mjs';

/** Real path of an existing research workspace directory named on the command line. */
export async function resolveWorkspace(config, path, option = '--research-workspace') {
  try {
    const real = await realpath(resolve(config.cwd, path));
    if ((await stat(real)).isDirectory()) return real;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  throw new CliError('invalid_arguments', `${option} must be an existing directory`, { exitCode: 2 });
}
