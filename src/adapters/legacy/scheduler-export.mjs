import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createArtifactService } from '../../services/artifacts.mjs';
import { atomicWrite, containedPath, json, readBounded, sha256 } from '../../services/files.mjs';
import { withRunLock } from '../../services/lock.mjs';
import { hashFile, keyFor } from '../../services/media/store.mjs';
import { dateParts, languageFile, legacyMode } from './contents.mjs';

const hash = /^[0-9a-f]{64}$/;

async function regularFile(path) {
  const stat = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (stat && !stat.isFile()) throw new Error(`Expected a regular file: ${path}`);
  return stat;
}

async function ensureDir(root, relative) {
  let path = root;
  for (const name of relative.split('/')) {
    path = join(path, name);
    await mkdir(path, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (!(await lstat(path)).isDirectory()) throw new Error(`Expected a destination directory: ${path}`);
  }
  return path;
}

function legacyTitle({ title, description, hashtags }) {
  if (typeof title !== 'string' || !title.trim() || /[\r\n]/.test(title) ||
      typeof description !== 'string' || !Array.isArray(hashtags) ||
      hashtags.some((tag) => typeof tag !== 'string' || !/^#[^#\s,]+$/.test(tag))) {
    throw new Error('Metadata cannot be represented in the legacy title file');
  }
  return [title.trim(), hashtags.join(' '), description.trim()].join('\n') + '\n';
}

export function createSchedulerExporter({ runsDir, workspace, scheduler }) {
  const artifacts = createArtifactService(resolve(runsDir));
  if (typeof workspace?.isEnabled !== 'function' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(workspace.id ?? '') ||
      typeof scheduler?.findTitle !== 'function' || typeof scheduler?.loadJobs !== 'function') {
    throw new Error('Configure a scheduler workspace, legacy title lookup and job reader');
  }

  return async function exportRun(id, { slug, date, signal } = {}) {
    if (!workspace.isEnabled()) throw new Error('Scheduler export is disabled for this workspace');
    dateParts(date);
    const run = await artifacts.load(id);
    return artifacts.lock(run.id, async () => {
      const current = await artifacts.load(id);
      if (current.state !== 'completed' || current.video?.state !== 'completed') {
        throw new Error('Scheduler export requires a completed video run');
      }
      await artifacts.committed(current);
      const runDir = await realpath(artifacts.runPath(id));
      const render = current.video.checkpoints?.render;
      const videoHash = current.video.sha256;
      if (!hash.test(videoHash) || render?.hashes?.['video.mp4'] !== videoHash || !hash.test(render.key)) {
        throw new Error('Invalid render checkpoint');
      }
      const renderDir = await containedPath(runDir, `media/render-${render.key}`);
      const receipt = JSON.parse(await readBounded(join(renderDir, 'commit.json'), 4096));
      if (receipt.key !== render.key || receipt.hashes?.['video.mp4'] !== videoHash) {
        throw new Error('Invalid render checkpoint receipt');
      }
      const rendered = join(renderDir, 'video.mp4');
      const metadata = await readBounded(join(runDir, 'generation', 'metadata.json'), 4_000_000);
      const plan = JSON.parse(await readBounded(join(runDir, 'generation', 'plan.json'), 4_000_000));
      const metadataHash = sha256(metadata);
      if (metadataHash !== current.artifacts?.['metadata.json']) throw new Error('Metadata hash mismatch');
      return publish({ rendered, videoHash, metadataHash, metadata: JSON.parse(metadata),
        mode: 'slides', language: plan.language, slug, date, signal });
    }, { wait: true, signal });
  };

  async function publish({ rendered, videoHash, metadataHash, metadata, mode, language, slug, date, signal }) {
    if (!await regularFile(rendered) || await hashFile(rendered, signal) !== videoHash) {
      throw new Error('Rendered video hash mismatch');
    }
    const { dir, title } = legacyMode(mode);
    const content = legacyTitle(metadata);
    const artifactId = keyFor(['contentkit-export/v1', videoHash, metadataHash]);
    const stem = (slug ?? metadata.title).normalize('NFKD').toLowerCase().replaceAll('đ', 'd')
      .replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').slice(0, 64).replace(/^-+|-+$/g, '') || 'content';
    const lookupSlug = `${stem}-${artifactId.slice(0, 16)}`;
    const titleName = languageFile(title, language);
    const root = await realpath(workspace.root);
    const registry = await ensureDir(root, '.contentkit-export');
    return withRunLock(join(registry, '.lock'), async () => {
      if (!workspace.isEnabled()) throw new Error('Scheduler export is disabled for this workspace');
      const out = await ensureDir(root, 'out');
      const contents = await ensureDir(root, 'public/contents');
      const workspaceFile = join(registry, 'workspace');
      if (!await regularFile(workspaceFile)) await atomicWrite(workspaceFile, workspace.id);
      if ((await readBounded(workspaceFile, 64)).toString() !== workspace.id) {
        throw new Error('Scheduler destination belongs to another workspace');
      }

      const receiptPath = join(registry, artifactId + '.json');
      const existing = await regularFile(receiptPath);
      const allocation = existing ? JSON.parse(await readBounded(receiptPath, 4096)) : {
        artifactId, videoHash, metadataHash, workspace: workspace.id, lookupSlug, mode, language, date,
        mtimeMs: Math.floor(Date.now() / 1000) * 1000, state: 'reserved',
      };
      if (allocation.artifactId !== artifactId || allocation.videoHash !== videoHash ||
          allocation.metadataHash !== metadataHash || allocation.workspace !== workspace.id ||
          allocation.mode !== mode || allocation.language !== language ||
          !/^[a-z0-9][a-z0-9-]{0,63}-[a-f0-9]{16}$/.test(allocation.lookupSlug) ||
          !allocation.lookupSlug.endsWith('-' + artifactId.slice(0, 16)) ||
          !Number.isSafeInteger(allocation.mtimeMs) || allocation.mtimeMs <= 0 ||
          !['reserved', 'committed'].includes(allocation.state)) throw new Error('Invalid scheduler reservation');

      const legacyPath = `${dir}/${dateParts(allocation.date)}/${allocation.lookupSlug}`;
      const basename = `${allocation.lookupSlug}-${language}${mode === 'slides' ? '' : '-' + mode}.mp4`;
      const dest = join(out, basename);
      const titlePath = join(contents, legacyPath, titleName);
      const lookup = (videoModifiedAt) => scheduler.findTitle({ contentsDir: contents, videoName: basename, videoModifiedAt });
      const staged = join(out, `.contentkit-${artifactId}.staging`);
      const videoStat = await regularFile(dest);
      if (videoStat && !existing) throw new Error(`Scheduler video destination already exists: ${basename}`);
      if (videoStat && (allocation.mtimeMs !== videoStat.mtimeMs || await hashFile(dest, signal) !== videoHash)) {
        throw new Error(`Scheduler video conflicts with its reservation: ${basename}`);
      }
      if (!videoStat) {
        const jobs = await scheduler.loadJobs();
        if (allocation.state === 'committed' || jobs.some((job) => job.videoName === basename)) {
          throw new Error(`Scheduler video is missing for an existing export or job: ${basename}`);
        }
      }

      const titleDir = join(contents, legacyPath);
      const titleStat = await regularFile(titlePath);
      const priorTitle = await lookup(8_640_000_000_000_000);
      if ((priorTitle && priorTitle !== titlePath) || (titleStat &&
           (!existing || (await readBounded(titlePath, 4_000_000)).toString() !== content))) {
        throw new Error(`Scheduler metadata conflicts with its reservation: ${basename}`);
      }
      // Keep the full ID beside the title so a truncated-ID collision cannot
      // adopt another artifact's title even when its contents match.
      const ownerPath = join(titleDir, '.contentkit-artifact');
      if (!existing && (await regularFile(ownerPath))) throw new Error('Scheduler metadata destination is reserved');
      const claimPath = join(registry, basename + '.owner');
      if (!await regularFile(claimPath)) await atomicWrite(claimPath, artifactId);
      if ((await readBounded(claimPath, 64)).toString() !== artifactId) throw new Error('Scheduler basename is reserved');
      if (!existing) await atomicWrite(receiptPath, json(allocation));
      await ensureDir(contents, legacyPath);
      if (!await regularFile(ownerPath)) await atomicWrite(ownerPath, artifactId);
      if ((await readBounded(ownerPath, 64)).toString() !== artifactId) throw new Error('Scheduler metadata destination is reserved');

      await rm(staged, { recursive: true, force: true });
      try {
        if (!titleStat) {
          if (videoStat) throw new Error('Scheduler metadata is missing for a visible video');
          const titleStage = join(titleDir, '.contentkit-title.staging');
          await rm(titleStage, { force: true });
          try {
            await writeFile(titleStage, content, { flag: 'wx' });
            const time = new Date(allocation.mtimeMs);
            await utimes(titleStage, time, time);
            await link(titleStage, titlePath);
          } finally {
            await rm(titleStage, { force: true });
          }
        }
        if (await lookup(allocation.mtimeMs) !== titlePath) throw new Error('Legacy scheduler lookup did not select the export title');
        if (!videoStat) {
          await mkdir(staged, { mode: 0o700 });
          const stagedVideo = join(staged, 'video.mp4');
          await copyFile(rendered, stagedVideo, constants.COPYFILE_EXCL);
          if (await hashFile(stagedVideo, signal) !== videoHash) throw new Error('Scheduler video copy failed integrity verification');
          const time = new Date(allocation.mtimeMs);
          await utimes(stagedVideo, time, time);
          signal?.throwIfAborted();
          if (!workspace.isEnabled()) throw new Error('Scheduler export is disabled for this workspace');
          // Same-filesystem publication with no replacement of a competing file.
          await link(stagedVideo, dest);
        }
        if (allocation.state !== 'committed') {
          await atomicWrite(receiptPath, json({ ...allocation, state: 'committed' }));
        }
        return { artifactId, basename, lookupSlug: allocation.lookupSlug, mtimeMs: allocation.mtimeMs, video: dest, title: titlePath };
      } finally {
        await rm(staged, { recursive: true, force: true });
      }
    }, { wait: true, signal });
  }
}
