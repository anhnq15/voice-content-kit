import { access, mkdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, dirname, join, sep } from 'node:path';
import { tokenFor } from '../config/index.mjs';
import { readResponse } from '../adapters/http.mjs';
import { CliError } from './cli-v1.mjs';
import { atomicWrite, json, readBounded, sha256 } from './files.mjs';
import { withRunLock } from './lock.mjs';
import { checkTemplateCapability } from './template.mjs';

const fields = ['voiceProfile', 'engine', 'aiProfileId'];
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(value);
function invalid() {
  throw new CliError('invalid_arguments', 'Invalid Studio profile selection', { exitCode: 2 });
}

async function executable(bin, env) {
  if (!bin) return false;
  const paths = bin.includes(sep) ? [bin] : (env.PATH ?? '').split(delimiter).filter(Boolean).map(d => join(d, bin));
  for (const file of paths) {
    if (await access(file, constants.X_OK).then(() => true, () => false)) return true;
  }
  return false;
}

async function runPermission(config, ai) {
  try {
    const token = tokenFor(ai, config.env);
    if (!token) return 'unknown';
    const url = new URL(ai.baseUrl + '/v1/setup/status');
    url.searchParams.set('workspaceId', ai.workspaceId);
    const result = await fetch(url, {
      signal: AbortSignal.timeout(3000), redirect: 'error', headers: { Authorization: 'Bearer ' + token },
    });
    if (result.status === 401 || result.status === 403) return 'denied';
    if (!result.ok) return 'unknown';
    const data = JSON.parse(await readResponse(result.body, 262144));
    if (data.schemaVersion !== 1 || data.workspaceId !== ai.workspaceId) return 'unknown';
    const provider = data.providers.find(p => p.provider === ai.provider);
    return data.permissions?.run && provider?.allowed && provider.enabled && provider.installed ? 'allowed' : 'denied';
  } catch {
    return 'unknown';
  }
}

async function validate(config, selection, templateId, checkGateway) {
  const errors = [];
  const voice = Object.hasOwn(config.tts?.profiles ?? {}, selection.voiceProfile)
    ? config.tts.profiles[selection.voiceProfile] : undefined;
  const ai = config.aiRouting.candidates.find(c => c.profileId === selection.aiProfileId);
  if (!voice) errors.push({ field: 'voiceProfile', code: 'voice_missing' });
  else {
    if (selection.engine !== voice.engine || !(await executable(voice.pythonBin, config.env))) {
      errors.push({ field: 'engine', code: 'engine_unavailable' });
    }
    if (voice.model?.startsWith(sep) && !await access(voice.model).then(() => true, () => false)) {
      errors.push({ field: 'voiceProfile', code: 'model_missing' });
    }
    if (voice.voice.kind === 'reference' && !await access(voice.voice.audioPath).then(() => true, () => false)) {
      errors.push({ field: 'voiceProfile', code: 'reference_missing' });
    }
  }
  if (!ai || ai.transport !== 'ai-cli-wrapper' || (ai.tokenEnv && !config.env[ai.tokenEnv])) {
    errors.push({ field: 'aiProfileId', code: 'ai_unavailable' });
  }
  if (templateId && !(await checkTemplateCapability(templateId, config, { requireVideo: true })).available) {
    errors.push({ field: 'templateId', code: 'template_unavailable' });
  }
  const permission = checkGateway && ai?.transport === 'ai-cli-wrapper' ? await runPermission(config, ai) : 'unknown';
  if (permission === 'denied') errors.push({ field: 'aiProfileId', code: 'run_denied' });
  const checks = {
    tts: !errors.some(e => ['voiceProfile', 'engine'].includes(e.field)),
    aiConfigured: !errors.some(e => e.field === 'aiProfileId'),
    runPermission: permission,
    template: templateId ? !errors.some(e => e.field === 'templateId') : null,
    captionsConfigured: Boolean(config.captions),
  };
  return { valid: errors.length === 0, checks, errors };
}

export async function studioProfile(config, input, { save = false, requestId, checkGateway = false } = {}) {
  const { profileId = 'default', revision, expectedRevision, templateId } = input;
  const allowed = save ? ['profileId', 'patch', 'expectedRevision'] : ['profileId', 'revision', 'templateId', ...fields];
  if (Object.keys(input).some(key => !allowed.includes(key))) invalid();
  const patch = save ? input.patch : Object.fromEntries(fields.filter(k => Object.hasOwn(input, k)).map(k => [k, input[k]]));
  if (!validId(profileId) || (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1))
      || !patch || typeof patch !== 'object' || Array.isArray(patch)
      || Object.keys(patch).some(k => !fields.includes(k) || !validId(patch[k]))
      || (save && (!requestId || !input.profileId || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || revision !== undefined))) invalid();

  const root = dirname(config.paths.runsDir);
  const file = join(root, 'studio-profiles.v1.json');
  const limit = 4 * 1024 * 1024;
  async function transact() {
    let records;
    try {
      records = JSON.parse(await readBounded(file, limit));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      records = [];
    }
    const fingerprint = sha256(json([profileId, expectedRevision, ...fields.map(k => patch[k])]));
    const prior = save && records.find(r => r.requestId === requestId);
    if (prior && prior.fingerprint !== fingerprint) throw new CliError('request_conflict', 'Profile request already used');
    if (prior) return prior.result;
    const latest = new Map(records.map(r => [r.result.profileId, r.result]));
    const current = revision === undefined ? latest.get(profileId)
      : records.find(r => r.result.profileId === profileId && r.result.revision === revision)?.result;
    if (revision !== undefined && !current) throw new CliError('profile_unavailable', 'Unknown profile revision');
    const version = current?.revision ?? 0;
    if (save && version !== expectedRevision) throw new CliError('revision_conflict', 'Reload the profile before saving');
    const selection = {
      voiceProfile: config.tts?.defaultProfileByLanguage?.vi,
      engine: 'vieneu',
      aiProfileId: config.ai?.profileId,
      ...current?.selection,
      ...patch,
    };
    const report = await validate(config, selection, templateId, checkGateway);
    if (!save) return {
      profileId, revision: version, selection, ...report,
      profiles: [...latest.values()],
      voiceProfiles: Object.keys(config.tts?.profiles ?? {}),
      aiProfiles: config.aiRouting.candidates.filter(c => c.transport === 'ai-cli-wrapper').map(c => c.profileId),
    };
    if (!report.valid) throw new CliError('profile_unavailable', 'Profile dependency unavailable', { details: { errors: report.errors } });
    const result = { profileId, revision: version + 1, selection };
    records.push({ requestId, fingerprint, result });
    const serialized = json(records);
    if (Buffer.byteLength(serialized) > limit) throw new CliError('profile_capacity', 'Profile registry is full');
    await atomicWrite(file, serialized);
    return result;
  }
  if (!save) return transact();
  await mkdir(root, { recursive: true });
  return withRunLock(file + '.lock', transact, { wait: true });
}
