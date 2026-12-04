import { readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { containedPath, readBounded, sha256 } from '../../services/files.mjs';

export const legacyModes = Object.freeze({
  slides: { dir: 'slide', title: 'title.md', plan: 'video-config.json', audio: 'audio.wav',
    timing: 'audio.slides.json', cues: 'audio.json' },
  frame: { dir: 'frame', title: 'title.frame.md', plan: 'frame.config.json', audio: 'audio.frame.wav',
    timing: 'audio.frame.slides.json', cues: 'audio.frame.json' },
  tour: { dir: 'html', title: 'title.tour.md', plan: 'html-tour.config.json', audio: 'audio.tour.wav',
    timing: 'audio.tour.slides.json', cues: 'audio.tour.json' },
  ads: { dir: 'ads', title: 'title.ads.md', plan: 'ads.config.json', audio: 'audio.ads.wav',
    timing: 'audio.ads.json', cues: 'audio.ads.subs.json' },
  manim: { dir: 'manim', title: 'title.manim.md', plan: 'manim.plan.json', audio: 'audio.manim.wav',
    timing: 'manim.timeline.json' },
});

export function languageFile(name, language) {
  if (!['vi', 'en'].includes(language)) throw new Error('Expected legacy language vi or en');
  return language === 'en' ? name.replace('.', '.en.') : name;
}

export function legacyMode(mode) {
  if (!Object.hasOwn(legacyModes, mode)) throw new Error('Invalid legacy content mode');
  return legacyModes[mode];
}

export function dateParts(date) {
  if (typeof date !== 'string' || !/^\d{4}\/\d{2}\/\d{2}$/.test(date)) throw new Error('Invalid legacy content date');
  const iso = date.replaceAll('/', '-');
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) {
    throw new Error('Invalid legacy content date');
  }
  return date;
}

function parseMetadata(text) {
  const [title = '', hashtags = '', ...description] = text.replace(/\r\n?/g, '\n').split('\n');
  return { title: title.trim(), hashtags: hashtags.trim().split(/[\s,]+/).filter(Boolean)
    .map((tag) => tag.startsWith('#') ? tag : '#' + tag), description: description.join('\n').trim() };
}

// Preserve the legacy plan and its mode-specific shape for read-only consumers.
export async function readLegacyContent(contentsDir, { mode, date, slug, language = 'vi' }) {
  const { dir, ...names } = legacyMode(mode);
  if (typeof slug !== 'string' || !slug.trim() || /^\.{1,2}$|[/\\\x00-\x1f]/.test(slug)) {
    throw new Error('Invalid legacy content slug');
  }
  const root = await realpath(contentsDir);
  const relative = join(dir, dateParts(date), slug);
  const leaf = await containedPath(root, relative);
  const entries = new Map((await readdir(leaf, { withFileTypes: true })).map((entry) => [entry.name, entry]));
  const artifacts = {};
  for (const [kind, name] of Object.entries(names)) {
    const filename = languageFile(name, language);
    if (!entries.has(filename)) continue;
    if (!entries.get(filename).isFile()) throw new Error(`Expected a regular legacy artifact: ${filename}`);
    artifacts[kind] = join(relative, filename);
  }
  const read = async (kind) => readBounded(await containedPath(root, artifacts[kind]), 4_000_000);
  const title = artifacts.title && await read('title');
  const plan = artifacts.plan && await read('plan');
  return { mode, language, slug, date, artifacts,
    ...(title && { metadata: parseMetadata(title.toString('utf8')), metadataSha256: sha256(title) }),
    ...(plan && { plan: JSON.parse(plan), planSha256: sha256(plan) }) };
}
