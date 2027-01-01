import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { validate } from '../contracts/index.mjs';
import { scriptFor } from './generation.mjs';
import { resolveTemplate, selectPresentation } from './template.mjs';
import { atomicWrite, json, readBounded, sha256 } from './files.mjs';
import { attachGeneratedTour } from './media/generated-tour.mjs';
import { styleTourCss } from './media/tour-design.mjs';
import { withRunLock } from './lock.mjs';
import { readPinnedStyle } from './visual-styles.mjs';

const FINAL_FILES = ['plan.json', 'script.md', 'metadata.json'];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const NOW = () => new Date().toISOString();

export function canPurgeContent(run) {
  return run.state === 'completed' && Boolean(run.artifacts?.['plan.json'])
    && !run.video && !run.artifactId
    && run.attempts.every(({ state }) => state !== 'dispatch_unknown' && state !== 'dispatching');
}

export function createArtifactService(root, { stylesDir } = {}) {
  function runPath(id) {
    if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Invalid run ID');
    return join(root, id);
  }

  function schemaFor(run) {
    return run?.schemaVersion === 1 ? 'run/v1' : 'run/v2';
  }

  async function save(run) {
    run.updatedAt = NOW();
    validate(schemaFor(run), run);
    await atomicWrite(join(runPath(run.id), 'run.json'), json(run));
  }

  async function load(id) {
    const file = join(runPath(id), 'run.json');
    const parsed = JSON.parse(await readBounded(file, 2_000_000));
    const schema = parsed?.schemaVersion === 1 ? 'run/v1' : 'run/v2';
    const run = validate(schema, parsed, file);
    if (run.id !== id) throw new Error('Run manifest ID mismatch');
    return run;
  }

  async function tryLoad(id) {
    try {
      return await load(id);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function prepare(source, template, config, setup, options = {}) {
    const id = options.id ?? randomUUID();
    if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Invalid run ID');
    const run = {
      id, schemaVersion: 2, state: 'prepared', updatedAt: NOW(),
      ...(options.commandRequestId ? { commandRequestId: options.commandRequestId } : {}),
      ...(options.correlationId ? { correlationId: options.correlationId } : {}),
      ...(options.sourceKey ? { sourceKey: options.sourceKey } : {}),
      ...(options.workflowScope ? { workflowScope: options.workflowScope } : {}),
      ...(options.dedupPolicy ? { dedupPolicy: options.dedupPolicy } : {}),
      ...(options.lineage ? { lineage: options.lineage } : {}),
      sourceHash: sha256(json(source)), templateHash: template.hash,
      ...(template.presentation && { presentation: template.presentation }),
      template: `${template.manifest.id}@${template.manifest.version}`,
      ai: config.ai, generation: config.generation, attempts: [],
    };
    await mkdir(root, { recursive: true, mode: 0o700 });
    const stage = join(root, `.${id}.prepare`);
    await rm(stage, { recursive: true, force: true });
    await mkdir(stage, { mode: 0o700 });
    try {
      await writeFile(join(stage, 'source.json'), json(source), { mode: 0o600 });
      await setup?.(stage, run);
      await writeFile(join(stage, 'run.json'), json(validate('run/v2', run)), { mode: 0o600 });
      for (const [name, data] of template.files) {
        const path = join(stage, 'template', name);
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await writeFile(path, data, { mode: 0o600, flag: 'wx' });
      }
      await rename(stage, runPath(id));
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
    return id;
  }

  // frame-ai pages live beside run.json; each must match its recorded hash and the attempt that wrote it.
  const FRAME_PAGE_CODES = new Set(['frame_html_completed', 'frame_review_batch_completed', 'frame_review_completed', 'imported_plan']);
  async function attachFramePages(run, template, records) {
    const pages = new Map();
    for (const [id, { sha256: hash, attemptId }] of Object.entries(records)) {
      const attempt = run.attempts.find((entry) => entry.id === attemptId && FRAME_PAGE_CODES.has(entry.code)
        && (entry.state === 'completed' || entry.code === 'frame_review_completed'));
      const html = (await readBounded(join(runPath(run.id), 'frame-ai', `${id}.html`), 4_000_000)).toString('utf8');
      if (!/^[a-z][a-z0-9-]{0,63}$/u.test(id) || !attempt || sha256(html) !== hash) {
        throw new Error(`Run generated Frame page snapshot hash or attempt mismatch: ${id}`);
      }
      pages.set(id, html);
    }
    return { ...template, frameAi: { ...template.frameAi, pages } };
  }

  /** { source, template, visualStyle } of a run, each checked against its recorded hash. */
  async function snapshots(run) {
    const visualStyle = await readPinnedStyle(runPath(run.id), run.generation, { stylesDir }).catch((error) => {
      // Cleanup took the file of a cleaned run. Its content can still be read; a render asks again below.
      if (run.state === 'cleaned' && error.code === 'visual_style_missing') return null;
      throw error;
    });
    return { ...await contentSnapshots(run, visualStyle?.tokens), visualStyle };
  }

  async function contentSnapshots(run, tokens) {
    const dir = runPath(run.id);
    const source = JSON.parse(await readBounded(join(dir, 'source.json'), 12_100_000));
    const pack = await resolveTemplate(join(dir, 'template'), { snapshotOnly: true });
    const template = selectPresentation(pack, run.presentation);
    if (sha256(json(source)) !== run.sourceHash || sha256(source.text) !== source.sha256 || template.hash !== run.templateHash) {
      throw new Error('Run source or template snapshot hash mismatch');
    }
    const framePages = run.generation.frameAi?.pages;
    if (template.frameAi) return { source, template: await attachFramePages(run, template, framePages ?? {}) };
    if (framePages) throw new Error('Run generated Frame pages need a frame-ai template snapshot');
    const page = run.generation.tourPage;
    if (!page) {
      // A font that cannot be read stops the run here, before the AI writes a page for it.
      if (template.manifest.tourTheme && tokens) await styleTourCss(tokens);
      return { source, template };
    }
    const attempt = run.attempts.find(({ id, code, state }) =>
      id === page.attemptId && code === 'tour_page_completed' && state === 'completed');
    if (!template.manifest.tourTheme || !attempt || typeof page.html !== 'string' || sha256(page.html) !== page.sha256) {
      throw new Error('Run generated Tour page snapshot hash or attempt mismatch');
    }
    return {
      source,
      template: await attachGeneratedTour(template, page.html, {
        theme: run.generation.tourTheme,
        contentMode: run.generation.contentMode ?? 'short',
        tokens,
      }),
    };
  }

  async function commit(run, attempt, plan, dir = runPath(run.id)) {
    const stage = join(dir, `.generation-${attempt.id}`);
    const contents = { 'plan.json': json(plan), 'script.md': scriptFor(plan), 'metadata.json': json(plan.metadata) };
    const hashes = Object.fromEntries(Object.entries(contents).map(([name, data]) => [name, sha256(data)]));
    await mkdir(stage, { mode: 0o700 });
    try {
      for (const [name, data] of Object.entries(contents)) {
        await writeFile(join(stage, name), data, { mode: 0o600, flag: 'wx' });
      }
      await writeFile(join(stage, 'commit.json'), json({ attemptId: attempt.id, hashes }), { mode: 0o600, flag: 'wx' });
      await rename(stage, join(dir, 'generation'));
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
    return hashes;
  }

  async function committed(run) {
    const dir = join(runPath(run.id), 'generation');
    let receipt;
    try {
      receipt = JSON.parse(await readBounded(join(dir, 'commit.json'), 4096));
    } catch (error) {
      if (error.code === 'ENOENT' && run.state !== 'completed') return null;
      throw error;
    }
    if (receipt.attemptId !== run.attempts.at(-1)?.id) throw new Error('Generation attempt ID mismatch');
    for (const name of FINAL_FILES) {
      const data = await readBounded(join(dir, name), 4_000_000);
      if (sha256(data) !== receipt.hashes?.[name] || (run.artifacts && run.artifacts[name] !== receipt.hashes[name])) {
        throw new Error(`Artifact hash mismatch: ${name}`);
      }
    }
    return receipt.hashes;
  }

  return {
    runPath, prepare, save, load, tryLoad, snapshots, commit, committed,
    lock: (id, work, options) => withRunLock(join(runPath(id), '.lock'), work, options),
  };
}
