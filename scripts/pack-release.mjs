import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const output = resolve(process.argv[2] ?? 'dist');
const stage = await mkdtemp(join(tmpdir(), 'contentkit-release-'));

try {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  for (const entry of ['package.json', 'README.md', ...manifest.files]) {
    await cp(join(root, entry), join(stage, entry), { recursive: true });
  }
  // npm excludes the root package-lock.json from pack. The installer restores it before npm ci.
  await cp(join(root, 'package-lock.json'), join(stage, 'runtime', 'release-lock.json'));
  await mkdir(output, { recursive: true });
  const { stdout } = process.platform === 'win32'
    ? await exec('cmd.exe', ['/d', '/c', 'npm pack --ignore-scripts --json'], { cwd: stage })
    : await exec('npm', ['pack', '--ignore-scripts', '--json'], { cwd: stage });
  const [{ filename }] = JSON.parse(stdout);
  await cp(join(stage, filename), join(output, filename));
  process.stdout.write(stdout);
} finally {
  await rm(stage, { recursive: true, force: true });
}
