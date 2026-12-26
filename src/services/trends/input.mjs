import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validate } from '../../contracts/index.mjs';
import { CliError } from '../cli-v1.mjs';
import { readBounded } from '../files.mjs';

const INPUT_LIMIT = 1_000_000;

/** A JSON file named on the command line, checked against its contract. */
export async function readInput(config, file, schema, option) {
  try {
    const raw = await readBounded(await realpath(resolve(config.cwd, file)), INPUT_LIMIT);
    return validate(schema, JSON.parse(raw.toString('utf8')), option);
  } catch (error) {
    const reason = error.code === 'ENOENT' ? 'file not found' : error.message;
    throw new CliError('invalid_arguments', `${option}: ${reason}`, { exitCode: 2 });
  }
}
