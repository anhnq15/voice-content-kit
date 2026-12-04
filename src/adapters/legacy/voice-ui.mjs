import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { validate } from '../../contracts/index.mjs';

const slideSlug = /^(?:slide|slides)\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9][a-z0-9-]*$/;
const progress = { plan: 'config', voice: 'voice', captions: 'word-sync', render: 'render' };

export function createVoiceUiBridge({ app, isEnabled, template, emit }) {
  const active = new Map();
  const outputs = new Map();

  function tryStart({ mode, language = 'vi', slug, source, sourceSummary = null, eligible }) {
    if (!isEnabled() || !eligible || mode !== 'slides' || language !== 'vi' ||
        !['topic', 'text', 'url'].includes(source?.kind)) return null;
    if (typeof slug !== 'string' || !slideSlug.test(slug)) throw new Error('Invalid Slide content path');
    const request = validate('request/v1', { language, template, source });
    if (active.has(slug)) throw new Error('Slide content already has a running pipeline');
    const abort = new AbortController();
    active.set(slug, abort);
    const status = () => emit('status', { running: { pipeline: active.size } });
    status();
    const log = (line) => emit('log', { section: 'pipeline', line: `[${slug.split('/').at(-1)}] ${line}` });
    const run = app.run.bind(app);

    // Publish status and return the accepted request before starting the run.
    setImmediate(async () => {
      let stage = 'plan';
      const setStage = (name) => {
        stage = name;
        log(`[pipeline] ▶ ${progress[name]}:`);
      };
      const result = { type: 'slides', slug, studio: null };
      try {
        abort.signal.throwIfAborted();
        setStage('plan');
        const completed = await run(request, {
          signal: abort.signal,
          onEvent(event) {
            if (event.state === 'prepared') log(`[pipeline] Run ${event.runId}`);
          },
          onVideoStage(name) {
            if (Object.hasOwn(progress, name)) setStage(name);
          },
        });
        if (completed.video?.state !== 'completed' || typeof completed.video.output !== 'string') {
          throw new Error('Slide pipeline returned no MP4');
        }
        outputs.set(slug, completed.video.output);
        Object.assign(result, { ok: true, video: `/frame-video?contentPath=${encodeURIComponent(slug)}` });
      } catch {
        Object.assign(result, { ok: false, video: null, failedStage: progress[stage] === 'config' ? 'plan' : progress[stage],
          error: abort.signal.aborted ? 'Pipeline đã dừng.' : 'Không thể hoàn tất bước ' + progress[stage] + '.' });
      } finally {
        active.delete(slug);
        log('PIPELINE_RESULT ' + JSON.stringify(result));
        emit('done', { section: 'pipeline', code: result.ok ? 0 : 1, tag: null, left: active.size });
        status();
      }
    });
    return { started: true, slug, mode, section: 'pipeline', source: sourceSummary };
  }

  function stop(section) {
    if (section && section !== 'pipeline') return 0;
    for (const abort of active.values()) abort.abort();
    return active.size;
  }

  async function serveVideo(req, res, url) {
    const slug = url.searchParams.get('contentPath');
    const path = outputs.get(slug);
    if (!path || (url.searchParams.has('lang') && url.searchParams.get('lang') !== 'vi')) return false;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!file) return false;
    try {
      const stat = await file.stat();
      const { size } = stat;
      if (!stat.isFile() || !size) return false;
      const headers = { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };
      if (url.searchParams.get('download') === '1') {
        headers['Content-Disposition'] = `attachment; filename="${slug.split('/').at(-1)}-vi.mp4"`;
      }
      let [start, end] = [0, size - 1];
      const range = req.headers.range;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (match?.[1]) {
          start = Number(match[1]);
          end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
        } else if (match?.[2]) {
          start = Math.max(0, size - Number(match[2]));
        } else {
          start = size;
        }
        if (start > end || start >= size) {
          res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` }).end();
          return true;
        }
        headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
      }
      res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') res.end();
      else await pipeline(file.createReadStream({ start, end, autoClose: false }), res);
      return true;
    } finally {
      await file.close();
    }
  }

  return { tryStart, running: () => active.size, stop, serveVideo };
}
