import { constants } from 'node:fs';
import { access, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deadline, readResponse } from '../adapters/http.mjs';
import { tokenFor } from '../config/index.mjs';
import { listTemplates, resolveTemplate } from '../services/template.mjs';
import { resolveExecutable, regularFile } from '../adapters/process.mjs';
import { findBrowser } from '../services/media/settings.mjs';

export async function doctor(config, fetchFn = fetch) {
  const checks = [];
  async function check(name, required, operation) {
    try {
      const detail = await operation();
      checks.push({ name, state: 'ok', required, ...(detail && { detail }) });
    } catch (error) {
      checks.push({ name, state: 'unavailable', required, detail: error.message });
    }
  }

  await check('runs', true, async () => {
    await mkdir(config.paths.runsDir, { recursive: true, mode: 0o700 });
    const probe = await mkdtemp(join(config.paths.runsDir, '.doctor-'));
    try {
      await writeFile(join(probe, 'write-probe'), 'ok');
    } finally {
      await rm(probe, { recursive: true, force: true });
    }
  });
  await check('templates', true, async () => {
    const entries = await listTemplates(config);
    for (const { path } of entries) await resolveTemplate(path);
    return `${entries.length} pack(s) validated`;
  });
  await check('gateway', true, async () => {
    const candidates = config.aiRouting?.candidates?.length ? config.aiRouting.candidates : [config.ai];
    async function probeProfile(profile) {
      const token = tokenFor(profile, config.env);
      const wrapper = profile.transport === 'ai-cli-wrapper';
      const endpoint = wrapper && token ? '/v1/catalog' : wrapper ? '/health' : '/v1/models';
      let response;
      try {
        response = await fetchFn(profile.baseUrl + endpoint, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          redirect: 'manual', signal: deadline(undefined, 5000),
        });
      } catch {
        throw new Error('Gateway connection failed');
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Gateway probe returned HTTP ${response.status}`);
      }
      if (wrapper && token) {
        const { entries } = JSON.parse(await readResponse(response.body, 128_000));
        const entry = Array.isArray(entries) && entries.find(({ workspace_id, provider }) =>
          workspace_id === profile.workspaceId && provider === profile.provider);
        if (!entry) throw new Error('Gateway token has no access to the configured workspace/provider');
        if (!['ready', 'configured'].includes(entry.status)) throw new Error('Gateway provider setup is incomplete');
        return `Workspace ${profile.workspaceId}, provider ${profile.provider}`;
      }
      await response.body?.cancel();
      return profile.profileId ?? profile.baseUrl;
    }
    if (candidates.length === 1) return probeProfile(candidates[0]);
    const results = [];
    let okCount = 0;
    for (const profile of candidates) {
      const label = profile.profileId ?? profile.provider ?? 'profile';
      try {
        await probeProfile(profile);
        okCount += 1;
        results.push(`${label}: ok`);
      } catch (error) {
        results.push(`${label}: ${error.message}`);
      }
    }
    if (okCount === 0) throw new Error(results.join('; '));
    const strategy = config.aiRouting?.strategy ?? 'fixed';
    return `${strategy} (${results.join(', ')})`;
  });
  for (const [key, binary] of Object.entries(config.tools)) {
    await check(key, false, () => binary ? resolveExecutable(binary, config.env) : findBrowser(config.env));
  }
  if (config.captions?.mode === 'word') {
    await check('captions.modelPath', false, () => {
      if (!config.captions.modelPath) throw new Error('Configure a Whisper model for word captions');
      return regularFile(config.captions.modelPath);
    });
  }
  for (const [id, profile] of Object.entries(config.tts?.profiles ?? {})) {
    await check(`tts.${id}.pythonBin`, false, () => resolveExecutable(profile.pythonBin, config.env));
    if (profile.voice.kind === 'reference') {
      await check(`tts.${id}.voice.audioPath`, false, async () => {
        const path = profile.voice.audioPath;
        if (!(await stat(path)).isFile()) throw new Error(`Expected a reference audio file: ${path}`);
        await access(path, constants.R_OK);
      });
    }
  }
  return { ok: checks.every((check) => !check.required || check.state === 'ok'), checks };
}
