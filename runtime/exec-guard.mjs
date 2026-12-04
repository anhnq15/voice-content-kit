import { spawn } from 'node:child_process';

const [executable, ...args] = process.argv.slice(2);
const child = spawn(executable, args, { stdio: ['ignore', 'inherit', 'inherit'] });

process.stdin.once('end', () => {
  // The parent keeps the pipe open while it owns the stage. An abrupt exit closes it.
  if (process.platform === 'win32') child.kill('SIGKILL');
  else process.kill(-process.pid, 'SIGKILL');
});
process.stdin.resume();
child.once('error', (error) => {
  process.stderr.write(error.message + '\n');
});
child.once('close', (code) => {
  process.stdin.destroy();
  process.exitCode = code ?? 1;
});
