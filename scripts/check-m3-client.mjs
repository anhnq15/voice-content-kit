import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const [binary, endpoint, directory] = process.argv.slice(2);
const token = process.env.CONTENT_AI_TOKEN;
assert.ok(binary && endpoint && directory && token,
  'Usage: CONTENT_AI_TOKEN=... node check-m3-client.mjs CONTENTKIT BASE_URL WORK_DIR');

const cli = resolve(binary);
const work = resolve(directory);
await mkdir(work, { recursive: true });
const exec = promisify(execFile);
const run = async (...args) => {
  const result = await exec(cli, args, { cwd: work, timeout: 30_000 });
  assert.equal(result.stdout.includes(token) || result.stderr.includes(token), false);
  return JSON.parse(result.stdout);
};
const init = await run('init', '--dir', 'Dự án M3');
const options = ['--config', init.config];
const config = {
  schemaVersion: 1,
  ai: {
    active: 'wrapper',
    profiles: {
      wrapper: {
        transport: 'ai-cli-wrapper', baseUrl: endpoint, workspaceId: 'm3',
        provider: 'codex', tokenEnv: 'CONTENT_AI_TOKEN', stream: true, timeoutSeconds: 10,
      },
    },
  },
};
await writeFile(init.config, JSON.stringify(config));
await writeFile(join(work, 'Dự án M3', 'inputs', 'brief.md'), 'Nội dung từ tệp của máy video.');
const doctor = await run('doctor', ...options);
assert.equal(doctor.ok, true);
for (const stream of [true, false]) {
  config.ai.profiles.wrapper.stream = stream;
  await writeFile(init.config, JSON.stringify(config));
  const generated = await run('generate', ...options, '--template-path', init.starter, '--file',
    join(work, 'Dự án M3', 'inputs', 'brief.md'));
  assert.equal(generated.state, 'completed');
  assert.ok(generated.attempts[0].requestId);
  const resumed = await run('resume', ...options, '--run-id', generated.id);
  assert.equal(resumed.attempts.length, 1);
}

async function post(body = {}, bearer = token) {
  return fetch(endpoint + '/v1/runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + bearer },
    body: JSON.stringify({ workspace_id: 'm3', provider: 'codex', prompt: 'M3 fixture', ...body }),
    signal: AbortSignal.timeout(10_000),
  });
}

for (const [body, bearer, status] of [
  [{}, 'invalid', 401],
  [{ workspace_id: 'private' }, token, 403],
  [{ prompt: 'x'.repeat(12001) }, token, 422],
]) {
  const response = await post(body, bearer);
  assert.equal(response.status, status);
  await response.body.cancel();
}
const blocked = await post({ stream: true, prompt: 'M3_BLOCK_PROVIDER' });
const reader = blocked.body.getReader();
const decoder = new TextDecoder();
let events = '';
while (!events.includes('event: run.started')) {
  const { done, value } = await reader.read();
  assert.equal(done, false, 'Expected the real wrapper to dispatch the blocking fixture');
  events += decoder.decode(value, { stream: true });
}
const jsonBusy = await post();
assert.equal(jsonBusy.status, 429);
await jsonBusy.body.cancel();
const sseBusy = await post({ stream: true });
assert.equal(sseBusy.status, 200);
assert.match(await sseBusy.text(), /"code":\s*"busy"/);
while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  events += decoder.decode(value, { stream: true });
}
assert.match(events, /"code":\s*"timeout"/);
const jsonTimeout = await post({ prompt: 'M3_BLOCK_PROVIDER' });
assert.equal(jsonTimeout.status, 504);
await jsonTimeout.body.cancel();

console.log(JSON.stringify({ doctor, generation: ['SSE', 'JSON'], status: [401, 403, 422, 429, 504],
  sseErrors: ['busy', 'timeout'] }, null, 2));
