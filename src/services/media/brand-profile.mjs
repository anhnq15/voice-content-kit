// The brand of one run: channel label, logo, hashtags, background and end video ("outro"), read from
// --brand-profile and --outro, checked, pinned in the run and read back. resolveBranding is the only
// place that chooses between the run and the template.
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { resolveExecutable, runProcess } from '../../adapters/process.mjs';
import { secretEnvNames } from '../../config/index.mjs';
import { CliError } from '../cli-v1.mjs';
import { atomicWrite, readBounded, sha256 } from '../files.mjs';
import { mergeFrameConfig, resolveOutroRule } from './frame-pack.mjs';
import { hashFile } from './store.mjs';

const IMAGE_BYTES = 2_000_000;
const OUTRO_BYTES = 8_000_000;
const MAX_SIDE = 4096;
const OUTRO = { width: [540, 2160], seconds: [1, 10], tolerance: 0.05, fps: [10, 120] };
const FILES = {
  logo: { names: ['logo.png', 'logo.webp'], formats: ['png', 'webp'], bytes: IMAGE_BYTES, side: 256 },
  background: { names: ['background.jpg', 'background.png', 'background.webp'], formats: ['jpg', 'png', 'webp'], bytes: IMAGE_BYTES, side: 540 },
  outro: { names: ['outro.mp4'], formats: ['mp4'], bytes: OUTRO_BYTES },
};
const PROFILE_KEYS = ['schemaVersion', 'label', 'hashtags', 'logo', 'outro', 'background'];
const PINNED_EXTENSIONS = { png: 'png', webp: 'webp', jpg: 'jpg', mp4: 'mp4' };
/** The tags the template prompts ask the AI for. */
const PROMPT_TAGS = new Set(['#devnguoilao', '#anhnq41']);
const MAX_TAGS = 30;

const problem = (file, reason, actual, expected) => ({
  file, reason, ...(actual !== undefined && { actual }), ...(expected !== undefined && { expected }),
});
const invalid = (problems) => new CliError('brand_profile_invalid',
  `Brand files cannot be used: ${problems.map(({ file, reason }) => `${file} (${reason})`).join(', ')}`,
  { exitCode: 2, retryable: false, details: { problems } });

// ---------------------------------------------------------------- files ----

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function pngInfo(bytes) {
  if (bytes.length < 33 || bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
  let animated = false;
  for (let at = 8; at + 12 <= bytes.length; at += bytes.readUInt32BE(at) + 12) {
    const type = bytes.toString('ascii', at + 4, at + 8);
    if (type === 'acTL') animated = true;
    if (type === 'IDAT') break;
  }
  return { format: 'png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), animated };
}

function webpInfo(bytes) {
  const chunk = bytes.length >= 30 ? bytes.toString('ascii', 12, 16) : '';
  const info = (width, height, animated = false) => ({ format: 'webp', width, height, animated });
  if (chunk === 'VP8X') return info(bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1, Boolean(bytes[20] & 2));
  if (chunk === 'VP8L' && bytes[20] === 0x2f) {
    const size = bytes.readUInt32LE(21);
    return info((size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1);
  }
  if (chunk === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) {
    return info(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
  }
  return null;
}

function jpegInfo(bytes) {
  for (let at = 2; at + 9 <= bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) { at += 1; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { format: 'jpg', width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5), animated: false };
    }
    at += marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) ? 2 : 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
}

/** { format, width, height, animated }, null for another format, or undefined when the header is broken. */
function imageInfo(bytes) {
  const read = bytes.subarray(0, 8).equals(PNG) ? pngInfo
    : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? webpInfo
      : bytes[0] === 0xff && bytes[1] === 0xd8 ? jpegInfo : null;
  return read ? read(bytes) ?? undefined : null;
}

const input = (path) => ['-protocol_whitelist', 'file', '-i', path];

/** Decode the whole file once: a damaged file is found here and not during a render. */
const decodes = (path, { tools, env, signal }, options = []) => runProcess(tools.ffmpegBin,
  ['-nostdin', '-v', 'error', '-xerror', ...options, ...input(path), '-f', 'null', '-'], { env, signal, label: 'Decode brand file' })
  .then(() => true, () => { signal?.throwIfAborted(); return false; });

async function checkImage(file, path, bytes, context) {
  const { formats, side } = FILES[file];
  const info = imageInfo(bytes);
  if (info === undefined) return { problems: [problem(file, 'unreadable')] };
  if (!info || !formats.includes(info.format)) return { problems: [problem(file, 'format', info?.format, formats.join(', '))] };
  const { format, width, height, animated } = info;
  const problems = [];
  if (animated) problems.push(problem(file, 'animated'));
  if (Math.min(width, height) < side || Math.max(width, height) > MAX_SIDE) {
    problems.push(problem(file, 'dimensions', `${width}x${height}`, `${side}-${MAX_SIDE}`));
  }
  if (!problems.length && !await decodes(path, context)) problems.push(problem(file, 'unreadable'));
  return { problems, entry: { format, width, height } };
}

const rate = (value) => {
  const [count, scale] = String(value ?? '').split('/').map(Number);
  return scale ? count / scale : Number.NaN;
};
const round = (value, digits = 3) => Number(value.toFixed(digits));

async function checkOutro(file, path, _bytes, context) {
  let parsed;
  try {
    const { stdout } = await runProcess(context.tools.ffprobeBin,
      ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', ...input(path)], { ...context, label: 'Probe outro' });
    parsed = JSON.parse(stdout);
  } catch {
    context.signal?.throwIfAborted();
    return { problems: [problem(file, 'unreadable')] };
  }
  // The demuxer and not the `ftyp` brand: a QuickTime export has the brand `qt` and plays like any MP4.
  const demuxers = (parsed.format?.format_name ?? '').split(',');
  if (!demuxers.includes('mp4')) return { problems: [problem(file, 'format', demuxers[0], 'mp4')] };
  const streams = parsed.streams ?? [];
  const videos = streams.filter(({ codec_type: type, disposition }) => type === 'video' && !disposition?.attached_pic);
  const audios = streams.filter(({ codec_type: type }) => type === 'audio');
  const problems = [];
  if (videos.length !== 1 || audios.length > 1) {
    problems.push(problem(file, 'streams', `${videos.length} video, ${audios.length} audio`, '1 video, 0-1 audio'));
  }
  const [video] = videos;
  const [audio] = audios;
  if (!video) return { problems };
  const { width, height } = video;
  const rotated = (video.side_data_list ?? []).some(({ rotation }) => Number(rotation)) || Number(video.tags?.rotate);
  const aspect = video.sample_aspect_ratio;
  const square = !aspect || ['1:1', '0:1'].includes(aspect);
  const between = (value, [min, max], slack = 0) => value >= min - slack && value <= max + slack;
  // The stored size of a rotated clip says nothing about its picture.
  if (rotated) problems.push(problem(file, 'rotated'));
  else {
    if (!square || Math.abs((width * 16) / (height * 9) - 1) > 0.01) {
      problems.push(problem(file, 'ratio', `${width}x${height}${square ? '' : ` (pixels ${aspect})`}`, '9:16'));
    }
    if (!between(width, OUTRO.width)) problems.push(problem(file, 'dimensions', `${width}x${height}`, `${OUTRO.width.join('-')} wide`));
  }
  if (video.codec_name !== 'h264' || !['yuv420p', 'yuvj420p'].includes(video.pix_fmt)) {
    problems.push(problem(file, 'codec', `${video.codec_name} ${video.pix_fmt}`, 'h264 yuv420p'));
  }
  const durationSeconds = Number(video.duration ?? parsed.format?.duration);
  // A hair of slack for the time base: 10.05 is stored as 10.050000 or 10.049999.
  if (!between(durationSeconds, OUTRO.seconds, OUTRO.tolerance + 1e-6)) {
    problems.push(problem(file, 'duration', Number.isFinite(durationSeconds) ? round(durationSeconds) : undefined, OUTRO.seconds.join('-')));
  }
  const fps = rate(video.avg_frame_rate);
  if (!between(fps, OUTRO.fps, 0.01)) problems.push(problem(file, 'frame_rate', Number.isFinite(fps) ? round(fps) : undefined, OUTRO.fps.join('-')));
  if (audio && !['aac', 'mp3'].includes(audio.codec_name)) problems.push(problem(file, 'audio_codec', audio.codec_name, 'aac, mp3'));
  if (!problems.length && !await decodes(path, context)) problems.push(problem(file, 'unreadable'));
  return { problems, entry: {
    format: 'mp4', width, height, fps: round(fps), durationSeconds, videoCodec: video.codec_name,
    hasAudio: Boolean(audio), ...(audio && { audioCodec: audio.codec_name }),
  } };
}

/** Read and check one file: { entry, problems }. `entry.data` holds the checked bytes. */
async function readFileEntry(file, path, context) {
  const { bytes: limit } = FILES[file];
  try {
    const info = await lstat(path);
    if (!info.isFile()) return { problems: [problem(file, 'unsafe_path')] };
    if (info.size > limit) return { problems: [problem(file, 'too_large', info.size, limit)] };
    // A copy: readBounded gives a view of a buffer as large as the limit.
    const data = Buffer.from(await readBounded(path, limit));
    const { entry, problems } = await (file === 'outro' ? checkOutro : checkImage)(file, path, data, context);
    const hash = sha256(data);
    // FFmpeg read the path, so the file must still be the one that is pinned.
    if (!problems.length && await hashFile(path) !== hash) problems.push(problem(file, 'unreadable'));
    return { problems, entry: entry && { ...entry, bytes: data.length, sha256: hash, data } };
  } catch (error) {
    context.signal?.throwIfAborted();
    const reason = ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'missing' : error.code === 'ELOOP' ? 'unsafe_path' : 'unreadable';
    return { problems: [problem(file, reason)] };
  }
}

// ------------------------------------------------------------ brand.json ----

const hasText = (value) => typeof value === 'string';

/** { profile, problems } of brand.json. Broken fields are left out of `profile`. */
function parseManifest(raw) {
  const problems = [];
  const add = (actual, expected) => problems.push(problem('profile', 'manifest', actual, expected));
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    add(undefined, 'JSON');
    return { profile: {}, problems };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    add(undefined, 'an object');
    return { profile: {}, problems };
  }
  const profile = {};
  for (const key of Object.keys(value).filter((name) => !PROFILE_KEYS.includes(name))) add(key.slice(0, 80), PROFILE_KEYS.join(', '));
  if (value.schemaVersion !== 1) add('schemaVersion', '1');
  if (!PROFILE_KEYS.slice(1).some((key) => Object.hasOwn(value, key))) add(undefined, 'at least one field');
  if (Object.hasOwn(value, 'label')) {
    const label = hasText(value.label) ? value.label.normalize('NFC') : null;
    if (label === null || [...label].length > 80 || /\p{Cc}/u.test(label)) add('label', 'up to 80 characters');
    else profile.label = label;
  }
  if (Object.hasOwn(value, 'hashtags')) {
    const tags = Array.isArray(value.hashtags) ? value.hashtags.map((tag) => (hasText(tag) ? tag.normalize('NFC') : '')) : null;
    if (!tags || tags.length > 5 || tags.some((tag) => !/^[\p{L}\p{M}\p{N}_]{1,40}$/u.test(tag))
      || new Set(tags.map((tag) => tag.toLowerCase())).size !== tags.length) {
      add('hashtags', '0-5 unique items of 1-40 letters, digits or _');
    } else profile.hashtags = tags;
  }
  for (const [key, { names }] of Object.entries(FILES)) {
    if (!Object.hasOwn(value, key)) continue;
    if (value[key] !== null && !names.includes(value[key])) add(key, `${names.join(', ')} or null`);
    else profile[key] = value[key];
  }
  return { profile, problems };
}

/** The text fields and file hashes. A missing key and `null` give different hashes. */
function brandHash({ label, hashtags, logo, outro, background }) {
  const file = (entry) => entry && entry.sha256;
  return sha256(JSON.stringify({ version: 1, label, hashtags, logo: file(logo), outro: file(outro), background: file(background) }));
}

async function brandTools(config) {
  const env = { ...config.env };
  for (const name of secretEnvNames(config)) delete env[name];
  const [ffmpegBin, ffprobeBin] = await Promise.all(['ffmpegBin', 'ffprobeBin'].map((key) => resolveExecutable(config.tools[key], env)));
  return { env, tools: { ffmpegBin, ffprobeBin } };
}

/**
 * Check the brand of one run. `outro` is a path or 'none' and wins over the profile; `logo` and
 * `background` are single files for `brand check`. Every problem is reported at once. A key that is
 * missing from the result comes from the template, `null` means "none".
 */
export async function checkBrand(config, { profileDir, outro, logo, background, signal } = {}) {
  const paths = { logo, outro, background };
  const problems = [];
  let profile = {};
  if (profileDir !== undefined) {
    const root = await realpath(resolve(config.cwd, profileDir)).catch(() => null);
    const raw = root && await readBounded(join(root, 'brand.json'), 16_000).catch((error) => error);
    if (!root || raw instanceof Error) {
      const unsafe = raw?.code === 'ELOOP' || /regular file/u.test(raw?.message ?? '');
      problems.push(problem('profile', !root || ['ENOENT', 'ENOTDIR'].includes(raw.code) ? 'missing'
        : unsafe ? 'unsafe_path' : /exceeds/u.test(raw.message) ? 'too_large' : 'unreadable'));
    } else {
      const parsed = parseManifest(raw.toString('utf8'));
      profile = parsed.profile;
      problems.push(...parsed.problems);
      for (const key of Object.keys(FILES)) {
        if (profile[key]) paths[key] ??= join(root, profile[key]);
      }
    }
  }
  const brand = { version: 1,
    ...(profile.label !== undefined && { label: profile.label }), ...(profile.hashtags && { hashtags: profile.hashtags }) };
  const given = Object.keys(FILES).filter((key) => paths[key] !== undefined && !(key === 'outro' && paths[key] === 'none'));
  const context = given.length ? { ...await brandTools(config), signal } : null;
  for (const key of Object.keys(FILES)) {
    if (given.includes(key)) {
      const read = await readFileEntry(key, resolve(config.cwd, paths[key]), context);
      problems.push(...read.problems);
      brand[key] = read.entry;
    } else if (paths[key] === 'none' || profile[key] === null) brand[key] = null;
  }
  if (problems.length) throw invalid(problems);
  const warnings = brand.logo && brand.logo.width !== brand.logo.height ? ['logo_not_square'] : [];
  return { ...brand, hash: brandHash(brand), warnings };
}

/** The brand the options of a command ask for: already checked, from the flags, or undefined without them. */
export async function requestedBrand(config, { brand, brandProfile, outro, signal } = {}) {
  if (brand) return brand;
  if (brandProfile === undefined && outro === undefined) return undefined;
  return checkBrand(config, { profileDir: brandProfile, outro, signal });
}

/** The answer of `brand check`. */
export function brandReport(brand, { profile = true } = {}) {
  const file = ({ data: _data, durationSeconds, ...entry }) => ({
    ...entry, ...(durationSeconds !== undefined && { durationSeconds: round(durationSeconds) }),
  });
  return {
    ...(profile && { hash: brand.hash }),
    ...(brand.label !== undefined && { label: brand.label }), ...(brand.hashtags && { hashtags: brand.hashtags }),
    ...Object.fromEntries(['logo', 'outro', 'background'].filter((key) => brand[key]).map((key) => [key, file(brand[key])])),
    warnings: brand.warnings,
  };
}

// --------------------------------------------------------------- pinning ----

/** Copy the files into references/ of a run. Resolves to the record kept as `run.generation.brand`. */
export async function pinBrand(runDir, brand) {
  const root = join(runDir, 'references');
  const record = { ...brand };
  for (const key of Object.keys(FILES)) {
    if (!brand[key]) continue;
    const { data, ...entry } = brand[key];
    await mkdir(root, { recursive: true, mode: 0o700 });
    const file = `brand-${entry.sha256}.${PINNED_EXTENSIONS[entry.format]}`;
    await atomicWrite(join(root, file), data);
    record[key] = { ...entry, file };
  }
  return record;
}

/** The pinned brand with its bytes. A changed file or record stops the run. */
export async function readBrandSnapshot(runDir, record) {
  const brand = { ...record };
  for (const key of Object.keys(FILES)) {
    if (!record[key]) continue;
    const { file, format, sha256: hash } = record[key];
    if (!/^[a-f0-9]{64}$/u.test(hash) || !Object.hasOwn(PINNED_EXTENSIONS, format) || file !== `brand-${hash}.${PINNED_EXTENSIONS[format]}`) {
      throw new Error('Invalid brand snapshot record');
    }
    const data = Buffer.from(await readBounded(join(runDir, 'references', file), FILES[key].bytes));
    if (sha256(data) !== hash) throw new Error(`Brand snapshot integrity mismatch: ${key}`);
    brand[key] = { ...record[key], data };
  }
  if (brandHash(brand) !== record.hash) throw new Error('Brand snapshot integrity mismatch: record');
  return brand;
}

/** A finished run keeps its brand: its length was checked against the pinned outro. */
export function assertPinnedBrand(record, requested) {
  if (!requested || requested.hash === record?.hash) return;
  throw new CliError('brand_profile_conflict', 'The run has another brand. A new brand needs a new run.', {
    exitCode: 3, retryable: false, details: { pinned: record?.hash ?? null, requested: requested.hash },
  });
}

// ------------------------------------------------------------- templates ----

const isAds = ({ outputSchema, renderer, frameAi }) => outputSchema === 'ads-plan/v1' || renderer?.composition === 'ads-video'
  || renderer?.frame?.variant === 'ads-chibi' || Boolean(frameAi?.adFilter);

/** Only dark Slide templates draw a background picture. */
const showsBackground = ({ renderer, slideStyle }) => renderer?.composition === 'editorial-slides' && slideStyle !== 'mixed-a';

/** What a template can show. `config` is the merged Frame config of a pack with dependencies. */
export function brandSupport(manifest, config = mergeFrameConfig([manifest.renderer?.frame])) {
  if (!manifest.renderer || isAds(manifest) || config.variant === 'ads-chibi') return { logo: false, label: false, outro: false };
  const branding = config.branding?.enabled !== false;
  return { logo: branding, label: branding, outro: config.outro?.policy !== 'disabled' };
}

/** What a brand says about the logo of a run: 'auto', 'none', or undefined for the template's own. */
export const brandLogo = (brand) => (!brand || brand.logo === undefined ? undefined : brand.logo ? 'auto' : 'none');

/** brand_not_applied: the template shows nothing of this brand. */
export function brandWarnings(brand, manifest, config) {
  const support = brandSupport(manifest, config);
  const has = (...keys) => keys.some((key) => brand[key] !== undefined);
  const background = support.logo && showsBackground(manifest) && has('background');
  const visible = has('label', 'logo', 'background', 'outro');
  const applied = visible
    ? (support.logo && has('label', 'logo')) || background || (support.outro && has('outro'))
    : !isAds(manifest);
  return [...new Set([...brand.warnings, ...(applied ? [] : ['brand_not_applied'])])];
}

/** The profile's hashtags first, without the two tags of the prompts and without repeats. */
export function applyBrandHashtags(plan, hashtags) {
  const own = plan.metadata.hashtags.filter((tag) => !PROMPT_TAGS.has(tag.toLowerCase()));
  const tags = new Map();
  for (const tag of [...hashtags.map((name) => `#${name}`), ...own]) {
    const key = tag.normalize('NFC').toLowerCase();
    if (!tags.has(key)) tags.set(key, tag);
  }
  return { ...plan, metadata: { ...plan.metadata, hashtags: [...tags.values()].slice(0, MAX_TAGS) } };
}

/** A generated plan as it is stored: with the hashtags of the run's brand. Ads keep their own. */
export function brandedPlan(run, template, plan) {
  const hashtags = run.generation.brand?.hashtags;
  return hashtags && !isAds(template.manifest) ? applyBrandHashtags(plan, hashtags) : plan;
}

/** The branding (when the template takes one) and the outro of a branded run, as a Frame config holds them. */
export function frameBranding(resolved) {
  const { support, branding, label, logo, outro } = resolved;
  return {
    ...(support.logo && { branding: { enabled: true, ...branding, label, avatarAssetId: logo?.assetId, resolved: true } }),
    outro: { enabled: outro.source !== 'none', assetId: outro.assetId, reason: 'brand' },
  };
}

/** What the template itself shows, as before there were brands. */
function templateBranding(template, plan, renderer) {
  const card = renderer.repoCard;
  const config = renderer.composition === 'frame' ? template.framePack?.config ?? mergeFrameConfig([renderer.frame]) : null;
  if (card) {
    return { config, label: card.label, logo: card.avatarAssetId, background: card.backgroundAssetId, outro: card.outroAssetId };
  }
  if (!config) return { config };
  const branding = { ...config.branding, ...(template.framePack && plan?.branding) };
  const outro = resolveOutroRule(config.outro, plan?.outro, config.variant);
  return { config, branding, label: branding.label, logo: branding.avatarAssetId, outro: outro.enabled ? outro.assetId : undefined };
}

/**
 * What one render shows. Files of the run have `source: 'file'` and an asset ID that starts with
 * `brand:`, which no template asset ID can contain. `brand` is a pinned record or a read snapshot.
 * `visualStyle` are the tokens of a visual style; a style without `backdrop.photo` hides the background.
 *   label       text; '' or undefined draws none
 *   logo        { source, assetId } or null
 *   background  { source, assetId } or null; dark Slide templates only
 *   outro       { source: 'file' | 'template' | 'none', assetId, entry }
 */
export function resolveBranding({ template, plan, renderer = template.manifest.renderer, brand, style, visualStyle }) {
  const own = templateBranding(template, plan, renderer);
  const support = brandSupport(template.manifest, own.config ?? undefined);
  const pick = (key, allowed) => {
    const entry = brand?.[key];
    if (brand && allowed && entry !== undefined) return entry ? { source: 'file', assetId: `brand:${key}`, entry } : null;
    return own[key] ? { source: 'template', assetId: own[key] } : null;
  };
  // An empty setting cannot hide the label of a profile.
  const profileLabel = support.label ? brand?.label : undefined;
  const setting = style?.brandLabel === '' && profileLabel !== undefined ? undefined : style?.brandLabel;
  const planOff = Boolean(brand) && plan?.outro?.enabled === false;
  const background = pick('background', support.logo && showsBackground(template.manifest));
  const hidden = visualStyle?.overrides.backdrop.photo === false;
  return {
    branded: Boolean(brand),
    support,
    branding: own.branding,
    label: support.label ? setting ?? profileLabel ?? own.label : own.label,
    logo: pick('logo', support.logo),
    background: hidden ? null : background,
    outro: (!planOff && pick('outro', support.outro)) || { source: 'none', assetId: null },
    warnings: [...(brand ? brandWarnings(brand, template.manifest, own.config ?? undefined) : []),
      ...(hidden && background?.source === 'file' ? ['background_hidden_by_style'] : [])],
  };
}
