// Per-frame AI HTML for Frame videos, ported from the legacy Voice UI
// (gen-frame-config.mjs at 87f26b2). One video is one design template and N
// frames; the AI writes each frame's self-contained HTML in the design
// language of the template. Generation runs in four phases, each one AI call
// that the pipeline checkpoints like any other attempt:
//
//   plan    prompts/input-to-frames.md → legacy frame config (frames[], brief, narration, …)
//   story   one-pass narrative review of the whole plan (frame-narrative-review.mjs)
//   html    one call per frame with prompts/frame-html.md, validated and audited in Chromium
//   review  batched UI review over all pages (frame-ui-review.mjs), then the plan is committed
//
// Prompt text is legacy verbatim. Validation follows legacy frameConfig.mjs,
// frame-narrative-policy.mjs and chibi-ad-content.mjs; the layout audit is the
// kit's shared runtime/layout-audit.mjs plus compare-a-b / split-panel audits.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, posix as path } from 'node:path';
import { pathToFileURL } from 'node:url';
import { load } from 'cheerio';
import { auditPage } from '../../../runtime/layout-audit.mjs';
import { frameCaptionDefaults, frameWindows, resolveChibiSegmentsForWindow } from '../../../runtime/frame-timeline.mjs';
import { containsForbiddenChibiAdContent, containsForbiddenChibiAdHtml } from './chibi-ad-content.mjs';
import { describeViolations, FRAME_CAPTION_TOP, PRESENTER_ZONE } from './presenter-zone.mjs';
import { mergeFrameConfig, resolveOutroRule } from './frame-pack.mjs';
import { auditCompareABLayout, auditSplitPanelReadability } from './frame-layout-audit.mjs';
import { bundledBeVietnamProCss, compileTailwindUtilities } from './tour-design.mjs';
import { speechBand, speechTarget, speechWords } from '../content-duration.mjs';
import { selectReadmeEvidence } from '../trending-editorial.mjs';

const require = createRequire(import.meta.url);
const gsapSource = readFileSync(require.resolve('gsap/dist/gsap.min.js'), 'utf8');
const clockSource = readFileSync(new URL('../../../runtime/frame-library-clock.js', import.meta.url), 'utf8');
const codePoints = (text) => Array.from(String(text ?? ''));

// ---------------------------------------------------------------- policy ----
// legacy src/voice/frame-narrative-policy.mjs + dynamic tempo/contentMode policy

export const FRAME_NARRATIVE_CONTRACT_VERSION = 1;
export const FRAME_TARGET_SECONDS = 130;
export const FRAME_NARRATION_WORD_BUDGET = 390;
export const FRAME_ROLE_WORD_LIMITS = Object.freeze({ hook: 32, body: 42, takeaway: 48 });

export const PRESENTER_STATES = Object.freeze(['neutral', 'a', 'b']);

export const normalizeNarrativeText = (value) => String(value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ');
export const countNarrationWords = (value) => normalizeNarrativeText(value).match(/\S+/gu)?.length ?? 0;
export const narrationLimitForRole = (role, roleLimits = FRAME_ROLE_WORD_LIMITS) => (
  role === 'hook' ? roleLimits.hook
    : role === 'takeaway' ? roleLimits.takeaway : roleLimits.body
);
export const hasNarrativeBridgeSuffix = (narration, bridge) => {
  const text = normalizeNarrativeText(narration);
  const suffix = normalizeNarrativeText(bridge);
  return suffix.length > 0 && text.endsWith(suffix);
};

/**
 * Single source of truth for Frame AI narrative budgets across short, long,
 * short_series, GitHub Trending editorial and ads-chibi modes.
 * When called without explicit mode/tempo overrides (legacy default), preserves
 * the exact legacy 390-word / 32-42-48 limits.
 * `contentPoints` (durationPolicy content) is the number of points the length follows: the most the
 * source allows while planning, the real ones while reviewing the story.
 */
export function frameNarrativePolicy({
  contentMode = 'short',
  explicitContentMode,
  targetMinutes,
  tempo = 1.0,
  editorial = false,
  seriesCtx = null,
  adFilter = false,
  contentPoints,
} = {}) {
  const safeTempo = Number.isFinite(tempo) && tempo > 0 ? tempo : 1.0;
  if (contentPoints !== undefined) {
    return {
      adFilter: false,
      customized: true,
      followsContent: true,
      targetSeconds: speechTarget(contentPoints),
      targetWords: speechWords(speechTarget(contentPoints), safeTempo),
      narrationWordBudget: speechWords(speechBand(contentPoints).max, safeTempo),
      roleLimits: {
        hook: Math.round(Math.max(40, 34 * safeTempo)),
        body: Math.round(Math.max(64, 54 * safeTempo)),
        takeaway: Math.round(Math.max(68, 58 * safeTempo)),
      },
      suggestedMinFrames: 5,
      suggestedMaxFrames: contentPoints + 2,
    };
  }
  const isAdFilter = Boolean(adFilter);
  const hasExplicitDurationMode = contentMode === 'long'
    || (contentMode === 'short_series' && Boolean(seriesCtx))
    || editorial
    || explicitContentMode === 'short';
  if (isAdFilter && !hasExplicitDurationMode) {
    return {
      adFilter: true,
      customized: false,
      targetSeconds: 45,
      targetWords: 140,
      narrationWordBudget: 240,
      roleLimits: { hook: 40, body: 50, takeaway: 55 },
      suggestedMinFrames: 3,
      suggestedMaxFrames: 6,
    };
  }
  if (contentMode === 'long') {
    const mins = Math.min(15, Math.max(5, Number(targetMinutes) || 8));
    const targetSeconds = mins * 60;
    const targetWords = Math.round(targetSeconds * 2.5 * safeTempo);
    const narrationWordBudget = Math.round(targetWords * 1.2);
    const roleLimits = { hook: 50, body: 95, takeaway: 100 };
    const suggestedMinFrames = Math.max(10, Math.min(45, Math.ceil(targetWords / 72)));
    const suggestedMaxFrames = Math.min(60, suggestedMinFrames + 8);
    return {
      adFilter: isAdFilter,
      customized: true,
      targetSeconds,
      targetWords,
      narrationWordBudget,
      roleLimits,
      suggestedMinFrames,
      suggestedMaxFrames,
    };
  }
  if (contentMode === 'short_series' && seriesCtx) {
    const isFinal = seriesCtx.episodeIndex === seriesCtx.episodeTotal;
    const targetSeconds = isFinal ? 130 : 150;
    const targetWords = Math.round(targetSeconds * 2.5 * safeTempo);
    const roleLimits = {
      hook: Math.round(Math.max(40, 34 * safeTempo)),
      body: Math.round(Math.max(64, 54 * safeTempo)),
      takeaway: Math.round(Math.max(68, 58 * safeTempo)),
    };
    const narrationWordBudget = Math.max(FRAME_NARRATION_WORD_BUDGET, Math.round(targetWords * 1.18));
    const suggestedMinFrames = Math.max(6, Math.min(9, Math.ceil(targetWords / Math.max(50, roleLimits.body * 0.9))));
    return {
      adFilter: isAdFilter,
      customized: true,
      targetSeconds,
      targetWords,
      narrationWordBudget,
      roleLimits,
      suggestedMinFrames,
      suggestedMaxFrames: suggestedMinFrames + 2,
    };
  }
  if (editorial) {
    const targetSeconds = 165;
    const targetWords = Math.round(targetSeconds * 2.5 * safeTempo);
    const roleLimits = {
      hook: Math.round(Math.max(40, 34 * safeTempo)),
      body: Math.round(Math.max(64, 54 * safeTempo)),
      takeaway: Math.round(Math.max(68, 58 * safeTempo)),
    };
    const narrationWordBudget = Math.max(FRAME_NARRATION_WORD_BUDGET, Math.round(targetWords * 1.18));
    const suggestedMinFrames = Math.max(7, Math.min(10, Math.ceil(targetWords / Math.max(50, roleLimits.body * 0.9))));
    return {
      adFilter: isAdFilter,
      customized: true,
      targetSeconds,
      targetWords,
      narrationWordBudget,
      roleLimits,
      suggestedMinFrames,
      suggestedMaxFrames: Math.min(12, suggestedMinFrames + 2),
    };
  }
  if (explicitContentMode === 'short' || safeTempo > 1.1) {
    const targetSeconds = 150;
    const targetWords = Math.round(targetSeconds * 2.5 * safeTempo);
    const roleLimits = {
      hook: Math.round(Math.max(40, 34 * safeTempo)),
      body: Math.round(Math.max(64, 54 * safeTempo)),
      takeaway: Math.round(Math.max(68, 58 * safeTempo)),
    };
    const narrationWordBudget = Math.max(FRAME_NARRATION_WORD_BUDGET, Math.round(targetWords * 1.18));
    const suggestedMinFrames = Math.max(6, Math.min(9, Math.ceil(targetWords / Math.max(50, roleLimits.body * 0.9))));
    return {
      adFilter: isAdFilter,
      customized: isAdFilter || narrationWordBudget !== FRAME_NARRATION_WORD_BUDGET || roleLimits.body !== FRAME_ROLE_WORD_LIMITS.body,
      targetSeconds,
      targetWords,
      narrationWordBudget,
      roleLimits,
      suggestedMinFrames,
      suggestedMaxFrames: suggestedMinFrames + 2,
    };
  }
  return {
    adFilter: false,
    customized: false,
    targetSeconds: FRAME_TARGET_SECONDS,
    targetWords: 340,
    narrationWordBudget: FRAME_NARRATION_WORD_BUDGET,
    roleLimits: { ...FRAME_ROLE_WORD_LIMITS },
    suggestedMinFrames: null,
    suggestedMaxFrames: null,
  };
}

const BOUNDARY_KINDS = new Set(['flow', 'pivot', 'payoff']);
const validBoundary = (boundary) => boundary && typeof boundary === 'object' && !Array.isArray(boundary)
  && Object.keys(boundary).every((key) => key === 'kind' || key === 'bridge')
  && BOUNDARY_KINDS.has(boundary.kind) && typeof boundary.bridge === 'string' && boundary.bridge.trim().length > 0;

export function validateFrameNarrativeContract(config, policy = null) {
  if (config?.narrativeContractVersion === undefined) return [];
  if (config.narrativeContractVersion !== FRAME_NARRATIVE_CONTRACT_VERSION) {
    return [`narrativeContractVersion must be ${FRAME_NARRATIVE_CONTRACT_VERSION}`];
  }
  if (!Array.isArray(config.frames)) return [];
  const roleLimits = policy?.roleLimits ?? FRAME_ROLE_WORD_LIMITS;
  const wordBudget = policy?.narrationWordBudget ?? FRAME_NARRATION_WORD_BUDGET;
  const errors = [];
  let total = 0;
  config.frames.forEach((frame, index) => {
    const limit = narrationLimitForRole(frame?.role, roleLimits);
    const words = countNarrationWords(frame?.narration);
    total += words;
    if (words > limit) {
      errors.push(`frames[${index}].narration: ${words} words exceeds ${frame?.role === 'hook' || frame?.role === 'takeaway' ? frame.role : 'body'} limit ${limit}`);
    }
    if (index === config.frames.length - 1) {
      if (frame?.boundaryAfter !== undefined) errors.push(`frames[${index}].boundaryAfter forbidden on final frame`);
      return;
    }
    if (frame?.boundaryAfter === undefined) {
      errors.push(`frames[${index}].boundaryAfter required`);
      return;
    }
    if (!validBoundary(frame.boundaryAfter)) {
      errors.push(`frames[${index}].boundaryAfter invalid`);
      return;
    }
    if (!hasNarrativeBridgeSuffix(frame?.narration, frame.boundaryAfter.bridge)) {
      errors.push(`frames[${index}].boundaryAfter.bridge must be a narration suffix`);
    }
  });
  if (total > wordBudget) errors.push(`narration: ${total} words exceeds budget ${wordBudget}`);
  return errors;
}

// legacy src/voice/frame-presenter-plan.mjs
export function presenterTimelineFromSegments(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return [];
  const normalized = segments
    .map((segment) => ({ state: segment?.state, text: normalizeNarrativeText(segment?.text) }))
    .filter((segment) => PRESENTER_STATES.includes(segment.state) && segment.text);
  const totalWords = normalized.reduce((total, segment) => total + countNarrationWords(segment.text), 0);
  if (totalWords === 0) return [];
  let elapsedWords = 0;
  const timeline = [];
  for (const segment of normalized) {
    if (timeline[timeline.length - 1]?.state !== segment.state) {
      timeline.push({
        at: timeline.length === 0 ? 0 : Number((elapsedWords / totalWords).toFixed(4)),
        state: segment.state,
      });
    }
    elapsedWords += countNarrationWords(segment.text);
  }
  return timeline;
}

export function applyPresenterSegments(frame) {
  if (!Array.isArray(frame?.presenterSegments) || frame.presenterSegments.length === 0) return frame;
  const joined = frame.presenterSegments
    .map((segment) => normalizeNarrativeText(segment?.text))
    .filter(Boolean)
    .join(' ');
  if (joined) frame.narration = joined;
  frame.presenterTimeline = presenterTimelineFromSegments(frame.presenterSegments);
  return frame;
}

function presenterSegmentErrors(frames) {
  const errors = [];
  frames.forEach((frame, index) => {
    const segments = frame?.presenterSegments;
    if (!Array.isArray(segments) || segments.length === 0) {
      errors.push(`frames[${index}].presenterSegments is required for compare-a-b templates`);
      return;
    }
    for (const [sIdx, seg] of segments.entries()) {
      if (!PRESENTER_STATES.includes(seg?.state) || typeof seg?.text !== 'string' || !seg.text.trim()) {
        errors.push(`frames[${index}].presenterSegments[${sIdx}] must have state neutral|a|b and non-empty text`);
      }
    }
    const joined = segments.map((s) => normalizeNarrativeText(s?.text)).filter(Boolean).join(' ');
    if (joined !== normalizeNarrativeText(frame?.narration)) {
      errors.push(`frames[${index}].presenterSegments texts must concatenate to exact narration`);
    }
  });
  return errors;
}

// legacy src/voice/frame-content-plan.mjs
const REFERENCE_HEADING = /^(?:nguồn(?:\s+trích\s+dẫn)?|references?|sources?)\s*:?\s*$/imu;
export function framePlanningStats(inputText, policy = null) {
  const source = String(inputText ?? '');
  const match = REFERENCE_HEADING.exec(source);
  const body = match ? source.slice(0, match.index).trim() : source.trim();
  const bodyWordCount = body.match(/\S+/gu)?.length ?? 0;
  const nonEmptyParagraphs = body.split(/\n\s*\n/u).filter((paragraph) => paragraph.trim().length > 0).length;
  const baseMinimum = bodyWordCount <= 250 ? 3 : Math.max(4, Math.ceil(bodyWordCount / 650) + 2);
  const suggestedMinimumFrames = policy?.followsContent ? policy.suggestedMinFrames : policy?.suggestedMinFrames
    ? Math.max(baseMinimum, policy.suggestedMinFrames)
    : baseMinimum;
  const preferredUpperTarget = policy?.followsContent ? policy.suggestedMaxFrames : policy?.suggestedMaxFrames
    ? Math.max(suggestedMinimumFrames + 2, policy.suggestedMaxFrames)
    : suggestedMinimumFrames + 4;
  return {
    bodyWordCount,
    nonEmptyParagraphs,
    suggestedMinimumFrames,
    preferredUpperTarget,
    targetVideoSeconds: policy?.targetSeconds ?? FRAME_TARGET_SECONDS,
    narrationWordBudget: policy?.narrationWordBudget ?? FRAME_NARRATION_WORD_BUDGET,
  };
}

const FRAME_ID = /^[a-z][a-z0-9-]{0,63}$/u;

/** Errors that leave a plan unusable as a kit plan, whatever the narration. */
function structuralPlanErrors(plan) {
  if (!Array.isArray(plan?.frames) || plan.frames.length === 0) return ['frames must be a non-empty array'];
  const errors = [];
  const seen = new Set();
  plan.frames.forEach((frame, index) => {
    if (!FRAME_ID.test(frame?.id ?? '')) errors.push(`frames[${index}].id must match ${FRAME_ID.source}`);
    else if (seen.has(frame.id)) errors.push(`frames[${index}].id ${frame.id} is not unique`);
    seen.add(frame?.id);
    if (!String(frame?.narration ?? '').trim()) errors.push(`frames[${index}].narration is required`);
    if (!String(frame?.brief ?? '').trim()) errors.push(`frames[${index}].brief is required`);
  });
  if (plan.frames.length > 60) errors.push(`frames: ${plan.frames.length} frames exceeds 60`);
  return errors;
}

/** Plan errors the planner must fix: the legacy narration contract plus what the kit plan needs. */
export function framePlanErrors(plan, { adFilter = false, policy = null, requirePresenterSegments = false } = {}) {
  const structural = structuralPlanErrors(plan);
  if (!Array.isArray(plan?.frames) || plan.frames.length === 0) return structural;
  const errors = adFilter ? [] : validateFrameNarrativeContract(
    { ...plan, narrativeContractVersion: FRAME_NARRATIVE_CONTRACT_VERSION },
    policy,
  );
  if (!adFilter && plan.frames.at(-1)?.role !== 'takeaway') errors.push('the final frame must have role takeaway');
  if (requirePresenterSegments) errors.push(...presenterSegmentErrors(plan.frames));
  return [...structural, ...errors];
}

// ---------------------------------------------------------------- design ----

const MAX_DESIGN_SOURCE_CHARS = 32_000;

/**
 * Remove kit-only runtime input hooks (`window.__kitInput` / `window.__kitPresenter`)
 * from template source shown to the AI so generated frames hardcode concrete copy
 * from FRAME BRIEF instead of crashing on undefined kit globals.
 */
function sanitizeDesignSourceForPrompt(source, sampleData) {
  let text = String(source ?? '');
  if (/\bwindow\.__kitInput\b|\b__kitInput\b/u.test(text)) {
    const sampleComment = sampleData
      ? `/* Reference sample values (hardcode your real FRAME BRIEF values instead of reading window.__kitInput): ${JSON.stringify(sampleData).slice(0, 600)} */`
      : '/* Hardcode your real FRAME BRIEF values directly; NEVER read window.__kitInput */';
    text = text.replace(/window\.__kitInput/gu, `(${sampleComment} {})`);
  }
  return text;
}

/**
 * The design template a frame-ai pack writes in: template.json, the entry page,
 * compositions/, assets/, and bundled offline CSS/fonts.
 */
export function frameAiDesign(manifest, files, { frameLibrary } = {}) {
  const root = manifest.frameAi.design;
  const prefix = `${root}/`;
  const read = (file) => {
    const bytes = files.get(`${prefix}${file}`);
    if (!bytes) throw new Error(`Missing Frame design resource: ${prefix}${file}`);
    return bytes.toString('utf8');
  };
  const meta = JSON.parse(read('template.json'));
  const entry = meta.entry ?? 'index.html';
  const entryDir = path.dirname(entry);
  const entryHtml = read(entry);

  const compDirs = new Set([`${prefix}compositions/`]);
  if (entryDir !== '.') compDirs.add(`${prefix}${entryDir}/compositions/`);
  const compositions = [...files.keys()]
    .filter((name) => [...compDirs].some((dir) => name.startsWith(dir)) && name.endsWith('.html'))
    .map((name) => name.slice(prefix.length))
    .sort();

  const rawParts = [`<!-- FILE: ${entry} -->\n${entryHtml}`];
  for (const file of compositions) rawParts.push(`<!-- FILE: ${file} -->\n${read(file)}`);
  const fullRaw = rawParts.join('\n\n');

  // Compact multi-composition templates (e.g. frame-product-promo-30s at 60k chars)
  // so phase-3 HTML prompts stay safely below ai-cli-wrapper's 65,536-char limit.
  const keptParts = [sanitizeDesignSourceForPrompt(rawParts[0], frameLibrary?.sample?.data)];
  let totalChars = keptParts[0].length;
  const omittedComps = [];
  for (let i = 1; i < rawParts.length; i++) {
    const piece = sanitizeDesignSourceForPrompt(rawParts[i], frameLibrary?.sample?.data);
    if (totalChars + piece.length + 2 <= MAX_DESIGN_SOURCE_CHARS) {
      keptParts.push(piece);
      totalChars += piece.length + 2;
    } else {
      omittedComps.push(compositions[i - 1]);
    }
  }
  if (omittedComps.length) {
    keptParts.push(`<!-- Additional template compositions omitted for prompt budget (same design tokens): ${omittedComps.join(', ')} -->`);
  }

  const allFiles = new Map();
  const assets = new Map();
  for (const [name, bytes] of files.entries()) {
    if (!name.startsWith(prefix)) continue;
    const rel = name.slice(prefix.length);
    allFiles.set(rel, bytes);
    if (rel.startsWith('assets/')) assets.set(rel, bytes);
    if (entryDir !== '.' && rel.startsWith(`${entryDir}/assets/`)) {
      assets.set(rel.slice(entryDir.length + 1), bytes);
    }
  }
  const usesTailwind = /cdn\.tailwindcss\.com/iu.test(fullRaw)
    || allFiles.has(entry.replace(/\.html$/u, '-utilities.css'));
  const presenter = frameLibrary?.presenter
    ?? (meta.family === 'compare-a-b' ? 'compare' : meta.family === 'ads-chibi' ? 'ads' : null);

  return {
    root,
    entry,
    entryDir,
    meta,
    source: keptParts.join('\n\n'),
    assets,
    files: allFiles,
    usesTailwind,
    presenter,
    aRoll: frameLibrary?.aRoll ?? null,
    sample: frameLibrary?.sample ?? null,
  };
}

// ---------------------------------------------------------------- phases ----

const MAX_UI_REVIEW_PROMPT_CHARS = 48_000;
const UI_REVIEW_OVERHEAD_CHARS = 3_600;

/**
 * Partition frames into contiguous UI-review batches so every review prompt
 * stays safely below ai-cli-wrapper's 65,536-character Request cap.
 */
export function computeReviewBatches(frames = [], pages = null, maxChars = MAX_UI_REVIEW_PROMPT_CHARS) {
  if (!Array.isArray(frames) || frames.length === 0) return [];
  const budget = Math.max(8_000, maxChars - UI_REVIEW_OVERHEAD_CHARS);
  const batches = [];
  let current = [];
  let currentSize = 0;
  for (const frame of frames) {
    const html = pages instanceof Map ? (pages.get(frame.id) ?? '') : (pages?.[frame.id] ?? '');
    const entrySize = JSON.stringify({ id: frame.id, html }).length + 4;
    if (current.length > 0 && currentSize + entrySize > budget) {
      batches.push(current);
      current = [frame.id];
      currentSize = entrySize;
    } else {
      current.push(frame.id);
      currentSize += entrySize;
    }
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** The next AI call of a frame-ai run, from what `run.generation.frameAi` holds. */
export function frameAiStep(generation, { adFilter = false, pages = null } = {}) {
  const state = generation?.frameAi ?? {};
  if (!state.config) return { kind: 'plan' };
  if (!adFilter && !state.story) return { kind: 'story' };
  const missing = state.config.frames.find(({ id }) => !state.pages?.[id]);
  if (missing) {
    const index = state.config.frames.findIndex(({ id }) => id === missing.id);
    return { kind: 'html', frame: missing, index, total: state.config.frames.length };
  }
  const batches = state.reviewPlan ?? computeReviewBatches(state.config.frames, pages);
  const completed = state.reviewBatches ?? {};
  const nextBatchIndex = batches.findIndex((_ids, idx) => !completed[idx]);
  if (nextBatchIndex === -1) {
    const lastIdx = Math.max(0, batches.length - 1);
    return { kind: 'review', batchIndex: lastIdx, batchCount: batches.length || 1, frameIds: batches[lastIdx] ?? state.config.frames.map(({ id }) => id) };
  }
  return {
    kind: 'review',
    batchIndex: nextBatchIndex,
    batchCount: batches.length,
    frameIds: batches[nextBatchIndex],
  };
}

/** Code of the completed attempt of each phase; the final review batch commits the plan. */
export const FRAME_AI_CODES = Object.freeze({
  plan: 'frame_plan_completed',
  story: 'frame_story_completed',
  html: 'frame_html_completed',
  reviewBatch: 'frame_review_batch_completed',
});

const sourceText = (source, budget, { editorial = false } = {}) => {
  if (editorial) {
    const evidence = selectReadmeEvidence(source.text, Math.max(0, budget));
    if (!evidence.included) throw new Error('Prompt budget leaves no source text');
    return { included: evidence.included, omitted: evidence.omitted, sections: evidence.sections };
  }
  const text = codePoints(source.text);
  const included = text.slice(0, Math.max(0, budget)).join('').trimEnd();
  if (!included) throw new Error('Prompt budget leaves no source text');
  return { included, omitted: text.length - codePoints(included).length };
};
const sized = (prompt, omittedSourceChars = 0) => ({
  prompt, promptChars: codePoints(prompt).length, promptBytes: Buffer.byteLength(prompt), omittedSourceChars,
});

/** Verified repository facts of a GitHub source, as legacy fetchGitHubRepoContext prefixed them. */
function repositoryContext(source) {
  const repo = source.provenance?.repo ?? {};
  const line = (label, value) => (value === undefined || value === null || value === '' ? [] : [`${label}: ${value}`]);
  return ['# PRE-FETCHED GITHUB REPOSITORY DATA', '',
    ...line('Repository', repo.displayName ?? source.sourceKey?.replace(/^github:/u, '')),
    ...line('URL', repo.url ?? source.provenance?.repoUrl), ...line('Owner', repo.owner),
    ...line('Description', repo.description), ...line('Language', repo.language),
    ...line('Stars', repo.stars), ...line('Forks', repo.forks),
    '', 'The README is INPUT.TXT below.'].join('\n');
}

const repoPath = (source) => {
  const repo = source.provenance?.repo;
  if (repo?.owner && repo?.repo) return `${repo.owner}/${repo.repo}`;
  const match = /github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/u.exec(source.provenance?.repoUrl ?? source.provenance?.originalUrl ?? '');
  return match?.[1]?.replace(/\.git$/u, '') ?? source.sourceKey?.replace(/^github:/u, '');
};

/** Text of the hook headline a plan selected; null when it has none. */
export function frameHeadline(config) {
  const hooks = Array.isArray(config.hookVariants) ? config.hookVariants : [];
  return (hooks.find(({ id }) => id === config.selectedHook) ?? hooks[0])?.text || null;
}

function narrativeBudgetOverrideBlock(policy) {
  if (!policy?.customized) return '';
  const { targetSeconds, targetWords, narrationWordBudget, roleLimits, suggestedMinFrames, suggestedMaxFrames } = policy;
  return '\n\n## NARRATIVE BUDGET OVERRIDE (ÁP DỤNG THAY CHO CON SỐ 390 / 32-42-48 Ở TRÊN)\n'
    + `- Mục tiêu thời lượng video: ~${targetSeconds} giây (mục tiêu lời đọc ~${targetWords} từ, ngân sách tối đa cứng: ${narrationWordBudget} từ).\n`
    + `- Giới hạn từ cứng cho từng loại frame: hook ≤ ${roleLimits.hook} từ, body ≤ ${roleLimits.body} từ, takeaway ≤ ${roleLimits.takeaway} từ.\n`
    + (suggestedMinFrames ? `- Số frame khuyến nghị: ${suggestedMinFrames}–${suggestedMaxFrames ?? suggestedMinFrames + 4} frame để đủ chứa lời đọc mà không vượt trần từng frame.\n` : '')
    + (policy.followsContent ? '- Đây là mức cho số ý tối đa. Ít ý hơn thì ít frame và ngắn hơn, theo khối THỜI LƯỢNG THEO NỘI DUNG.\n' : '');
}

/** Phase 1: legacy plan prompt + trend/contentMode/editorial guidance and dynamic word budget. */
export function assembleFramePlanPrompt(source, template, config, {
  feedback = '',
  guidance = '',
  editorial = '',
  policy = null,
} = {}) {
  const { frameAi, repoPrompts, manifest } = template;
  const repoMode = Boolean(manifest.repoMode);
  const repoDirective = repoMode ? [...repoPrompts, '---', ''].join('\n\n') : '';
  const repoContext = repoMode ? repositoryContext(source) : '';
  const extraBlocks = [editorial, guidance].filter(Boolean).join('\n\n');
  const head = repoDirective
    + (repoContext ? `\n\n${repoContext}\n\n---\n\n` : '')
    + (extraBlocks ? `${extraBlocks}\n\n---\n\n` : '')
    + frameAi.planPrompt
    + narrativeBudgetOverrideBlock(policy)
    + '\n\n## TEMPLATE.JSON\n' + JSON.stringify(frameAi.design.meta, null, 2)
    + '\n\n## AVAILABLE MEDIA ASSETS\n' + JSON.stringify([], null, 2);
  const { included, omitted, sections } = sourceText(source, config.maxPromptChars, { editorial: Boolean(editorial) });
  const stats = framePlanningStats(repoContext ? `${included}\n\n${repoContext}` : included, policy);
  const prompt = head + '\n\n## PLANNING STATS\n' + JSON.stringify(stats, null, 2) + '\n\n## INPUT.TXT\n' + included
    + '\n\nTARGET LANG: vi' + feedback;
  return { ...sized(prompt, omitted), window: included, sections };
}

const planJson = (text) => {
  const match = String(text ?? '').match(/\{[\s\S]*\}/u);
  if (!match) throw Object.assign(new Error('Frame plan response contains no JSON object'), { feedback: '\n\nPREVIOUS PLAN WAS INVALID JSON: no JSON object. Return one complete valid JSON object.\n' });
  try {
    return JSON.parse(match[0]);
  } catch (error) {
    throw Object.assign(new Error(`Frame plan response is invalid JSON: ${error.message}`), {
      feedback: `\n\nPREVIOUS PLAN WAS INVALID JSON: ${error.message}. Return one complete valid JSON object.\n`,
    });
  }
};

const templateRequiresPresenterSegments = (template) => {
  const meta = template?.frameAi?.design?.meta;
  const req = meta?.inputsSchema?.required ?? [];
  return meta?.family === 'compare-a-b' || req.includes('presenterSegments');
};

/**
 * Decode the plan answer. A plan that breaks the narration contract throws
 * with `feedback` (the legacy "PREVIOUS PLAN FAILED VALIDATION" block) and,
 * when it parsed, `candidate`: the planner may hand its last parseable plan to
 * the story review, as legacy did when its corrections ran out.
 *
 * `check` (durationPolicy content) holds the finished config to the content rules and returns
 * [{ message, soft }]. Only its soft rules may be left to the story review.
 */
export function decodeFramePlan(text, template, { source, acceptInvalid = false, policy = null, check } = {}) {
  const parsed = planJson(text);
  const { adFilter = false } = template.frameAi;
  const requirePresenterSegments = templateRequiresPresenterSegments(template);
  const errors = framePlanErrors(parsed, { adFilter, policy, requirePresenterSegments });
  const structural = structuralPlanErrors(parsed).length === 0;
  const issues = check && structural ? check(finishFramePlan(parsed, template, source ?? { text: '' }, { content: true })) : [];
  errors.push(...issues.map(({ message }) => message));
  if (errors.length && !(acceptInvalid && structural && issues.every(({ soft }) => soft))) {
    throw Object.assign(new Error(`Frame plan failed validation:\n${errors.join('\n')}`), {
      feedback: `\n\nPREVIOUS PLAN FAILED VALIDATION:\n${errors.map((error) => `- ${error}`).join('\n')}\nRewrite the entire JSON. Keep the same sourced facts and coverage, but satisfy every frame role cap, exact bridge suffix, and total word budget. Count whitespace-separated words before replying. Do not pad or invent details.\n`,
      ...(structural && { candidate: true }),
    });
  }
  const config = finishFramePlan(parsed, template, source ?? { text: '' }, { content: Boolean(check) });
  if (adFilter && containsForbiddenChibiAdContent(config.frames.flatMap((frame) => [frame.brief, frame.narration]).join('\n'))) {
    throw Object.assign(new Error('Frame plan contains forbidden price, promotion, or CTA copy'), {
      feedback: '\n\nPREVIOUS PLAN FAILED VALIDATION:\n- plan contains forbidden price, promotion, or CTA copy\nRewrite the entire JSON without prices, promotions or calls to buy.\n',
    });
  }
  return config;
}

/** The legacy post-processing of a plan (gen-frame-config.mjs 340-428). */
function finishFramePlan(parsed, template, source, { content = false } = {}) {
  const { manifest, frameAi } = template;
  const cfg = structuredClone(parsed);
  if (!content) {
    // A stray answer cannot put content points into a plan that did not ask for them.
    delete cfg.contentPoints;
    for (const frame of cfg.frames) delete frame.pointIds;
  }
  cfg.template = frameAi.design.meta.id;
  cfg.templateFamily = frameAi.adFilter
    ? 'ads-chibi'
    : frameAi.design.meta.family === 'compare-a-b'
      ? 'compare-a-b'
      : 'standard';
  cfg.lang = 'vi';
  cfg.sourceFingerprint = createHash('sha256').update(String(source.text ?? '')).digest('hex');
  if (frameAi.adFilter) {
    delete cfg.narrativeContractVersion;
    for (const frame of cfg.frames) delete frame.boundaryAfter;
  } else {
    cfg.narrativeContractVersion = FRAME_NARRATIVE_CONTRACT_VERSION;
  }
  for (const frame of cfg.frames) {
    if (Array.isArray(frame.presenterSegments) && frame.presenterSegments.length) {
      applyPresenterSegments(frame);
    }
  }
  const repository = manifest.repoMode ? repoPath(source) : null;
  if (manifest.repoMode) {
    const label = repository ?? 'GitHub';
    const [first] = cfg.frames;
    first.role = 'hook';
    first.layout = 'hero';
    first.motion = 'punch';
    const brief = first.brief?.trim();
    first.brief = `GitHub repository intro: inline official GitHub SVG mark above "${label}", `
      + 'then reveal the hook headline. Logo pops in first; repo label fades up next. '
      + `Animation settles and does not loop.${brief ? ` ${brief}` : ''}`;
  }
  if (repository) {
    const repo = source.provenance?.repo ?? {};
    const stars = cfg.browserIntro?.stars ?? repo.stars;
    const forks = cfg.browserIntro?.forks ?? repo.forks;
    cfg.browserIntro = {
      url: `https://github.com/${repository}`, title: repository,
      stars: stars != null ? String(stars) : undefined, forks: forks != null ? String(forks) : undefined,
      durationSeconds: 5.2, ...cfg.browserIntro,
    };
    for (const key of Object.keys(cfg.browserIntro)) if (cfg.browserIntro[key] === undefined) delete cfg.browserIntro[key];
    cfg.frames = cfg.frames.filter((frame) => frame?.id !== 'social-proof' && frame?.role !== 'social-proof');
    if (Array.isArray(cfg.sourceCoverage)) cfg.sourceCoverage = cfg.sourceCoverage.filter((entry) => !entry.frameIds?.includes('social-proof'));
  }
  if (!cfg.tiktokMetadata || typeof cfg.tiktokMetadata !== 'object') cfg.tiktokMetadata = { title: cfg.title || 'Frame video', hashtags: [] };
  const hooks = Array.isArray(cfg.hookVariants) ? cfg.hookVariants : [];
  const selected = hooks.find(({ id }) => id === cfg.selectedHook) ?? hooks[0];
  if (selected) {
    cfg.selectedHook = selected.id;
    const brief = cfg.frames[0].brief?.trim();
    cfg.frames[0].brief = brief ? `Selected hook headline: "${selected.text}". ${brief}` : `Selected hook headline: "${selected.text}".`;
  }
  return cfg;
}

// ------------------------------------------------------------ story review ----
// legacy src/voice/frame-narrative-review.mjs, parameterized by policy

const narrativeProjection = (config) => ({
  narrativeContractVersion: config.narrativeContractVersion,
  sourceCoverage: config.sourceCoverage,
  frames: (config.frames ?? []).map((frame) => ({
    id: frame.id, role: frame.role, narration: frame.narration,
    ...(frame.presenterSegments === undefined ? {} : { presenterSegments: frame.presenterSegments }),
    ...(frame.boundaryAfter === undefined ? {} : { boundaryAfter: frame.boundaryAfter }),
  })),
});

const narrationTargets = (config, budget, roleLimits = FRAME_ROLE_WORD_LIMITS) => {
  const frames = config.frames ?? [];
  const perFrame = Math.floor((budget - 10) / Math.max(frames.length, 1));
  const current = frames.reduce((sum, frame) => sum + countNarrationWords(frame.narration), 0);
  const rows = frames.map((frame) => `${frame.id}: ${frame.role ?? 'body'}, ${countNarrationWords(frame.narration)} now, aim ≤${Math.min(narrationLimitForRole(frame.role, roleLimits), perFrame)} (hard ≤${narrationLimitForRole(frame.role, roleLimits)})`);
  return `Current total: ${current}; aim ≤${budget - 10}, hard cap ${budget}.\n${rows.join('\n')}`;
};

export const buildFrameNarrativeReviewPrompt = ({
  config,
  inputText,
  maxNarrationWords = FRAME_NARRATION_WORD_BUDGET,
  roleLimits = FRAME_ROLE_WORD_LIMITS,
  guidance = '',
}) => `
You are the narrative quality gate for a vertical Frame video.
Perform exactly ONE whole-plan narrative review over all adjacent frames.

Make the spoken flow engaging without changing facts or source coverage. Each
non-final frame must end with an exact bridge into the next frame; keep hook,
body and takeaway within ${roleLimits.hook}, ${roleLimits.body} and ${roleLimits.takeaway} words. Total narration across ALL frames
combined must strictly be within ${maxNarrationWords} words. If the plan has many frames or
the total words exceed ${maxNarrationWords}, tighten, synthesize and condense the narration text
across frames so that the total word count stays under budget while preserving key facts,
smooth spoken flow, and exact boundary bridges. For Compare A/B, use state
neutral for setup, bridges and verdicts. Use a or b only for side-specific
claims. Preserve frame ids and ordering.
Count whitespace-separated words before replying. Treat the targets below as
per-frame writing limits; keep enough sourced detail for the video.
${guidance ? `\n## EDITORIAL & MODE GUIDANCE\n${guidance}\n` : ''}
## CURRENT WORD COUNTS AND TARGETS
${narrationTargets(config, maxNarrationWords, roleLimits)}

Return only one JSON object, without markdown:
{"status":"pass","fixes":[],"summary":"short review summary"}
or
{"status":"fixed","fixes":[{"id":"known-id","narration":"complete replacement","presenterSegments":[{"state":"neutral","text":"..."}],"boundaryAfter":{"kind":"pivot","bridge":"exact narration suffix"}}],"summary":"short review summary"}

Include only changed frames. Never return role, brief, media, template, sourceCoverage,
visual fields or HTML. Never invent or repeat a frame id.

## SOURCE INPUT
${String(inputText ?? '').trim()}

## NARRATIVE PLAN
${JSON.stringify(narrativeProjection(config))}
`.trim();

const repairWordTargets = (config, budget, roleLimits = FRAME_ROLE_WORD_LIMITS) => {
  const frames = config.frames ?? [];
  const current = frames.reduce((sum, frame) => sum + countNarrationWords(frame.narration), 0);
  const targetTotal = Math.max(1, budget - 20);
  const perFrame = Math.floor(targetTotal / Math.max(1, frames.length));
  const rows = frames.map((frame) => `${frame.id}: ${countNarrationWords(frame.narration)} words now, target at most ${Math.min(perFrame, narrationLimitForRole(frame.role, roleLimits))}`);
  return `Current total: ${current} words. Target total: at most ${targetTotal} words; remove at least ${Math.max(0, current - targetTotal)} words.\n${rows.join('\n')}`;
};

const buildNarrativeRepairPrompt = ({
  config,
  inputText,
  error,
  maxNarrationWords = FRAME_NARRATION_WORD_BUDGET,
  roleLimits = FRAME_ROLE_WORD_LIMITS,
  guidance = '',
}) => `
${buildFrameNarrativeReviewPrompt({ config, inputText, maxNarrationWords, roleLimits, guidance })}

## REPAIR RETRY
The previous response failed validation. Correct every listed error and return
one complete replacement response. Include a fix for every frame above its target.
Adjust across the whole plan, preserving sourced facts and each exact bridge suffix.
Recheck word counts before answering.

## REQUIRED ADJUSTMENT
${repairWordTargets(config, maxNarrationWords, roleLimits)}

Validation failure:
${error}
`.trim();

/** Phase 2 prompt. With `repair` ({ config, error }) it is the legacy repair retry. */
export function assembleFrameStoryPrompt(source, config, generation, {
  repair,
  policy = null,
  guidance = '',
  editorial = false,
} = {}) {
  const { included, omitted } = sourceText(source, generation.maxPromptChars, { editorial });
  const maxNarrationWords = policy?.narrationWordBudget ?? FRAME_NARRATION_WORD_BUDGET;
  const roleLimits = policy?.roleLimits ?? FRAME_ROLE_WORD_LIMITS;
  const prompt = repair
    ? buildNarrativeRepairPrompt({ config: repair.config, inputText: included, error: repair.error, maxNarrationWords, roleLimits, guidance })
    : buildFrameNarrativeReviewPrompt({ config, inputText: included, maxNarrationWords, roleLimits, guidance });
  return sized(prompt, omitted);
}

const jsonPayload = (raw) => {
  const text = String(raw ?? '').trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/iu);
  return fenced ? fenced[1] : text;
};

function reviewPayload(raw, label) {
  let payload;
  try {
    payload = JSON.parse(jsonPayload(raw));
  } catch (error) {
    throw new Error(`${label} returned invalid JSON: ${error.message}`);
  }
  const fixes = payload?.fixes;
  if (!payload || typeof payload !== 'object' || !['pass', 'fixed'].includes(payload.status) || !Array.isArray(fixes)
      || (payload.status === 'pass' && fixes.length) || (payload.status === 'fixed' && !fixes.length)
      || (payload.summary !== undefined && typeof payload.summary !== 'string')
      || Object.keys(payload).some((key) => !['status', 'fixes', 'summary'].includes(key))) {
    throw new Error(`${label} response failed schema validation`);
  }
  return payload;
}

function checkFixIds(fixes, ids, label) {
  const seen = new Set();
  for (const fix of fixes) {
    if (!fix || !ids.has(fix.id)) throw new Error(`${label} returned unknown frame id '${fix?.id}'`);
    if (seen.has(fix.id)) throw new Error(`${label} returned duplicate frame id '${fix.id}'`);
    seen.add(fix.id);
  }
}

/**
 * Decode the story review against `config`. Resolves with the reviewed config;
 * a candidate that breaks the narration contract throws with `candidate`.
 */
export function decodeFrameStory(text, config, { policy = null, requirePresenterSegments = false } = {}) {
  const review = reviewPayload(text, 'Narrative review');
  for (const fix of review.fixes) {
    const keys = Object.keys(fix ?? {});
    if (keys.some((key) => !['id', 'narration', 'presenterSegments', 'boundaryAfter'].includes(key))
        || typeof fix.narration !== 'string' || !fix.narration.trim()
        || (fix.boundaryAfter !== undefined && !validBoundary(fix.boundaryAfter))) {
      throw new Error('Narrative review response failed schema validation');
    }
  }
  checkFixIds(review.fixes, new Set(config.frames.map(({ id }) => id)), 'Narrative review');
  const candidate = structuredClone(config);
  const byId = new Map(candidate.frames.map((frame) => [frame.id, frame]));
  for (const fix of review.fixes) {
    const frame = byId.get(fix.id);
    frame.narration = fix.narration;
    if (fix.presenterSegments !== undefined) frame.presenterSegments = fix.presenterSegments;
    if (fix.boundaryAfter !== undefined) frame.boundaryAfter = fix.boundaryAfter;
    if (Array.isArray(frame.presenterSegments) && frame.presenterSegments.length) {
      applyPresenterSegments(frame);
    }
  }
  const errors = [
    ...validateFrameNarrativeContract(candidate, policy),
    ...(requirePresenterSegments ? presenterSegmentErrors(candidate.frames) : []),
  ];
  if (errors.length) throw Object.assign(new Error(`Narrative review candidate failed validation: ${errors.join(', ')}`), { candidate });
  return { config: candidate, status: review.status, fixes: review.fixes.length };
}

// ----------------------------------------------------------------- html ----

const KIT_HTML_RULES = [
  'QUY TẮC TÍCH HỢP CONTENTKIT:',
  '- TUYỆT ĐỐI KHÔNG đọc `window.__kitInput` trong HTML/JS; viết trực tiếp mọi chữ, số liệu, nhãn từ FRAME BRIEF vào DOM.',
  '- Nếu mẫu gốc có thẻ `<video>` A-roll mà không có media riêng, ưu tiên dựng đồ họa HTML/CSS/SVG giàu thông tin từ FRAME BRIEF thay vì để khung video trống.',
].join('\n');

/** Phase 3 prompt for one frame (gen-frame-config.mjs 554-573). */
export function assembleFrameHtmlPrompt(template, frame, { feedback = '', chibi = false } = {}) {
  const { frameAi, manifest } = template;
  const prompt = (manifest.repoMode && frame.role === 'hook' ? `${template.repoPrompts[1]}\n\n` : '')
    + frameAi.htmlPrompt
    + '\n\n' + KIT_HTML_RULES
    + '\n\n## TEMPLATE SOURCE\n' + frameAi.design.source
    + '\n\n## TEMPLATE.JSON\n' + JSON.stringify(frameAi.design.meta, null, 2)
    + '\n\n## VISUAL DIRECTION\n' + JSON.stringify({
      role: frame.role, layout: frame.layout, motion: frame.motion, transition: frame.transition, beats: frame.beats,
      captionStyle: frame.captionStyle, safeZoneProfile: frame.safeZoneProfile, media: frame.media,
      presenterTimeline: frame.presenterTimeline,
    }, null, 2)
    + '\n\n## FRAME BRIEF\n' + frame.brief
    + '\n\n## NARRATION\n' + frame.narration
    + (chibi && !frameAi.design.presenter ? `\n\n## PRESENTER\n${presenterDirective()}` : '')
    + feedback;
  return sized(prompt);
}

/** What the HTML prompt adds when Chibi stands in the presenter band. */
export function presenterDirective(zone = PRESENTER_ZONE) {
  return `Chibi is on. The presenter band y ≥ ${zone.band.y} of the 1080×1920 frame (the bottom ${zone.band.height}px) must stay empty: `
    + 'no text, card, badge or decoration may reach into it; only the full-frame background may continue behind it. '
    + 'Give every element the presenter may point at (headline, bullet, step, metric, code block, card) a unique lowercase id, '
    + 'and mark the one element the narration is about with data-presenter-target.';
}

/** The HTML document of an answer, as legacy extractHtml read it; null when there is none. */
export function extractFrameHtml(raw) {
  let text = String(raw ?? '').trim();
  text = text.replace(/^```(?:html)?\s*/iu, '').replace(/```\s*$/iu, '');
  const index = text.search(/<!DOCTYPE html/iu);
  return index < 0 ? null : text.slice(index);
}

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
function unsafeSvgGroupCssScaleClasses(source) {
  const groupClasses = new Set([...source.matchAll(/<g\b[^>]*\bclass\s*=\s*["']([^"']+)["']/giu)]
    .flatMap((match) => match[1].split(/\s+/u)).filter(Boolean));
  const unsafe = new Set();
  for (const style of source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/giu)) {
    for (const rule of style[1].matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
      if (!/\btransform\s*:\s*[^;}]*\bscale\s*\(/iu.test(rule[2])) continue;
      // transform-box: fill-box anchors CSS scale around the group's own box safely in Chromium.
      if (/\btransform-box\s*:\s*fill-box\b/iu.test(rule[2])) continue;
      for (const selector of rule[1].split(',')) {
        const simple = selector.trim();
        if (/[ >+~]/u.test(simple)) continue;
        for (const match of simple.matchAll(/\.([\w-]+)/gu)) if (groupClasses.has(match[1])) unsafe.add(match[1]);
      }
    }
  }
  return [...unsafe];
}

/** legacy frameConfig.mjs validateGeneratedFrameHtml + kit runtime safety checks */
export function validateGeneratedFrameHtml(html, {
  requiredAssetSources = [],
  requiredElementIds = [],
  allowKitPresenter = false,
} = {}) {
  const source = String(html ?? '');
  const errors = [];
  if (/\b__kitInput\b/u.test(source)) {
    errors.push('must not reference window.__kitInput; embed concrete text/data from FRAME BRIEF directly');
  }
  if (!allowKitPresenter && /\b__kitPresenter\b/u.test(source)) {
    errors.push('must not reference window.__kitPresenter on this template');
  }
  if (/\bgsap\s*\./u.test(source)) {
    if (!/\bgsap\s*\.\s*timeline\s*\(\s*\{[\s\S]*?\bpaused\s*:\s*true/u.test(source)) errors.push('paused timeline');
    if (!/window\s*\.\s*__timelines\s*(?:\.\s*[A-Za-z_$][\w$]*|\[\s*["'`][^"'`]+["'`]\s*\])\s*=/u.test(source)) errors.push('window.__timelines registry');
    if (!/window\s*\.\s*__hvPlayAll\s*=/u.test(source)) errors.push('window.__hvPlayAll');
  }
  for (const className of unsafeSvgGroupCssScaleClasses(source)) {
    errors.push(`unsafe CSS scale on SVG group '.${className}' (can shift absolute SVG coordinates)`);
  }
  for (const asset of requiredAssetSources) if (!source.includes(asset)) errors.push(`required template asset '${asset}'`);
  for (const id of requiredElementIds) {
    if (!new RegExp(`\\bid\\s*=\\s*["']${escapeRegex(id)}["']`, 'u').test(source)) errors.push(`required template element '#${id}'`);
    if (new RegExp(`\\.\\s*from\\s*\\(\\s*["']#${escapeRegex(id)}["']\\s*,\\s*\\{[^}]*\\bopacity\\s*:\\s*0(?:\\s*[,}])`, 'u').test(source)) {
      errors.push(`unsafe visibility tween for '#${id}' (GSAP .from opacity: 0 can restore CSS opacity: 0)`);
    }
  }
  return errors;
}

// ----------------------------------------------------------------- page ----

const MIME = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.webm': 'video/webm',
};
const REMOTE_GSAP = /^https:\/\/(?:cdn\.jsdelivr\.net\/npm\/gsap@[^/]+\/dist|cdnjs\.cloudflare\.com\/ajax\/libs\/gsap\/[^/]+|unpkg\.com\/gsap@[^/]+\/dist)\/gsap(?:\.min)?\.js$/u;
const REMOTE_TAILWIND = /^https:\/\/cdn\.tailwindcss\.com\/?$/u;
const REDUCED_MOTION = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/gu;
const scriptText = (text) => text.replace(/<\/script/giu, '<\\/script');
const scriptJSON = (value) => JSON.stringify(value).replace(/</gu, '\\u003c');

function designAsset(design, value, owner = design.entry ?? 'index.html') {
  if (/^(?:data:|#)/u.test(value)) return value;
  const ownerDir = path.dirname(owner);
  const candidates = [];
  const cleaned = value.replace(/^\.\//u, '');
  if (ownerDir && ownerDir !== '.') candidates.push(path.normalize(path.join(ownerDir, value)));
  candidates.push(path.normalize(cleaned));
  if (value.startsWith('../')) candidates.push(path.normalize(value.replace(/^\.\.\//u, '')));

  for (const file of candidates) {
    if (file.startsWith('..')) continue;
    const bytes = design.files?.get(file) ?? design.assets?.get(file);
    const type = MIME[path.extname(file).toLowerCase()];
    if (bytes && type) return `data:${type};base64,${bytes.toString('base64')}`;
  }
  throw new Error(`unsupported resource '${value}': use only the template assets`);
}

const cssAssets = (design, css, owner = design.entry ?? 'index.html') => css
  .replace(/@import\s+(?:url\([^)]*\)|"[^"]*"|'[^']*')[^;]*;/giu, '')
  .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/giu, (_match, _quote, value) => {
    if (value === 'https://www.transparenttextures.com/patterns/natural-paper.png') {
      return 'repeating-linear-gradient(128deg, transparent 0 2px, #7a5e471e 2px 3px)';
    }
    return `url("${designAsset(design, value, owner)}")`;
  });

/**
 * The page a frame-ai HTML becomes for rendering: offline (pinned GSAP inline,
 * template assets + bundled offline fonts as data URLs, dynamic Tailwind v4 CSS
 * when used, Google Fonts links dropped, strict offline CSP) and seekable by
 * the Remotion clock (runtime/frame-library-clock.js).
 */
export async function prepareFrameAiPage(html, design, {
  chibi = true,
  chibiImages = null,
  presenterSegments = [],
} = {}) {
  const source = String(html ?? '').replace(REDUCED_MOTION, '@media not all');
  const $ = load(source);
  const owner = design.entry ?? 'index.html';
  let hasTailwindScript = false;

  $('base, iframe, object, embed, audio, meta[http-equiv], link').remove();
  $('video').each((_, element) => {
    const video = $(element);
    const poster = design.aRoll?.poster;
    if (!poster) {
      video.remove();
      return;
    }
    video.removeAttr('src').removeAttr('autoplay').removeAttr('crossorigin').removeAttr('loop')
      .attr({ muted: '', playsinline: '', preload: 'auto', poster: designAsset(design, poster, 'pack.json') });
    if (design.aRoll?.video) video.attr('src', designAsset(design, design.aRoll.video, 'pack.json'));
  });
  $('script[src]').each((_, element) => {
    const script = $(element);
    const src = script.attr('src') ?? '';
    if (REMOTE_GSAP.test(src)) {
      script.remove();
      return;
    }
    if (REMOTE_TAILWIND.test(src)) {
      hasTailwindScript = true;
      script.remove();
      return;
    }
    throw new Error(`external script '${src}' is not allowed`);
  });
  $('[data-composition-src]').each(() => {
    throw new Error('output is not self-contained');
  });

  // Presenter Chibi handling for compare-a-b and ads-chibi designs.
  if (design.presenter && !chibi) {
    $('.presenter-stage img, #presenter-neutral, #presenter-a, #presenter-b, #presenter-fashion, #presenter-beauty, #presenter-tech').removeAttr('src');
  } else if (design.presenter === 'compare' && chibiImages) {
    const spriteNames = { neutral: 'neutral', a: 'point-left', b: 'point-right' };
    for (const [sprite, pose] of Object.entries(spriteNames)) {
      const image = chibiImages[pose] ?? chibiImages.neutral;
      if (image) $(`#presenter-${sprite}`).attr('src', `data:image/${image.extension};base64,${image.bytes.toString('base64')}`);
    }
  } else if (design.presenter === 'ads' && chibiImages) {
    const activePersona = $('html').attr('data-persona')
      ?? $('.persona-tab.active').attr('data-tab');
    const targets = ['fashion', 'beauty', 'tech'].includes(activePersona)
      ? [activePersona]
      : ['fashion', 'beauty', 'tech'];
    const image = chibiImages.neutral;
    if (image) {
      for (const persona of targets) {
        $(`#presenter-${persona}`).attr('src', `data:image/${image.extension};base64,${image.bytes.toString('base64')}`);
      }
    }
  }
  if (design.presenter === 'ads' && !chibi) {
    $('html').attr('data-position', 'center');
  }

  $('[src]').each((_, element) => {
    const node = $(element);
    const val = node.attr('src');
    if (val) node.attr('src', designAsset(design, val, owner));
  });
  $('svg image[href], svg use[href], svg image[xlink\\:href], svg use[xlink\\:href]').each((_, element) => {
    for (const attribute of ['href', 'xlink:href']) {
      const value = $(element).attr(attribute);
      if (value) $(element).attr(attribute, designAsset(design, value, owner));
    }
  });
  $('style').each((_, element) => $(element).html(cssAssets(design, $(element).html(), owner)));
  $('[style]').each((_, element) => $(element).attr('style', cssAssets(design, $(element).attr('style'), owner)));

  if (!$('head').length) $('html').prepend('<head></head>');

  // Inject bundled offline template fonts/utilities + Be Vietnam Pro fallback + dynamic Tailwind v4 CSS.
  const injectedStyles = [];
  for (const suffix of ['-fonts.css', '-utilities.css']) {
    const cssKey = owner.replace(/\.html$/u, suffix);
    const cssBytes = design.files?.get(cssKey);
    if (cssBytes) {
      injectedStyles.push(cssAssets(design, cssBytes.toString('utf8'), cssKey));
    }
  }
  if (hasTailwindScript || design.usesTailwind) {
    const twCss = await compileTailwindUtilities($.html());
    if (twCss) injectedStyles.push(twCss);
  }
  const bvpCss = await bundledBeVietnamProCss();
  if (bvpCss) injectedStyles.push(bvpCss);

  for (const css of injectedStyles.reverse()) {
    $('head').prepend($('<style>').html(css));
  }

  const csp = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'`;
  const initScripts = `window.__hvPlayed = true; window.__timelines = window.__timelines || {};`
    + ` window.__kitPresenter = ${scriptJSON(presenterSegments)};`
    + ` window.addEventListener("error", (event) => { window.__kitError = event.message; });`;

  $('head').prepend(
    $('<meta>').attr({ 'http-equiv': 'Content-Security-Policy', content: csp }),
    $('<script>').html(scriptText(initScripts)),
    $('<script>').html(scriptText(gsapSource)),
  );
  // Keep charset declaration first (within Chromium's 1024-byte prescan window).
  $('meta[charset]').remove();
  $('head').prepend($('<meta>').attr('charset', 'utf-8'));

  if (design.presenter && !chibi) {
    const adLayout = design.presenter === 'ads' ? `
      html[data-position="center"] .product-card { top: 690px; }
      html[data-position="center"] .benefits { grid-template-columns: 1fr; gap: 14px; }
      html[data-position="center"] .benefit { justify-content: flex-start; font-size: 26px; }
    ` : '';
    $('head').append($('<style>').html('.presenter-stage, #presenter-neutral, #presenter-a, #presenter-b, #presenter-fashion, #presenter-beauty, #presenter-tech { display: none !important; }' + adLayout));
  }
  $('body').append($('<script>').html(scriptText(clockSource)));
  return $.html();
}

// ---------------------------------------------------------------- audit ----

const BLOCKING = new Set(['outside-viewport', 'overlaps-presenter-band', 'runtime-error']);
const backdrop = ({ text, box }) => !text && box && box.width >= 1079 && box.height >= 1919;

/** Seek every timeline and CSS animation to its end, check runtime errors, then audit the page. */
async function auditAtEnd(page, { chibi }) {
  const runtimeError = await page.evaluate(() => new Promise((resolve) => {
    const settle = () => {
      for (const timeline of Object.values(window.__timelines ?? {})) {
        timeline.pause();
        timeline.totalTime(timeline.totalDuration(), false);
      }
      for (const animation of document.getAnimations()) {
        try {
          animation.finish();
        } catch {
          // Infinite CSS @keyframes (e.g. floatY in frame-takram-organic) throw InvalidStateError on finish().
          animation.pause();
          try { animation.currentTime = 4500; } catch { /* ignore */ }
        }
      }
      resolve(window.__kitError ?? null);
    };
    if (document.readyState === 'complete') settle();
    else window.addEventListener('load', settle, { once: true });
  }));
  const result = await auditPage(page, { chibi, width: 1080, height: 1920 });
  if (runtimeError) {
    result.violations.push({ id: 'runtime-error', reason: 'runtime-error', detail: String(runtimeError) });
  }
  return result;
}

/** Audit one loaded frame page at its final hold: the blocking violations and the boxes of its ids. */
export async function auditFramePage(page, {
  chibi = false,
  layoutContract = null,
  readabilityContract = null,
  rawHtml = null,
  checkPresenter = true,
} = {}) {
  const audit = await auditAtEnd(page, { chibi });
  const violations = audit.violations.filter((entry) => BLOCKING.has(entry.reason) && !backdrop(entry));
  const extraErrors = [];
  if (layoutContract?.type === 'compare-a-b') {
    extraErrors.push(...await auditCompareABLayout(page, layoutContract, { checkPresenter }));
  }
  if (readabilityContract?.type === 'split-panel-readability' && rawHtml) {
    extraErrors.push(...await auditSplitPanelReadability(page, rawHtml, readabilityContract));
  }
  return { boxes: audit.boxes, violations, extraErrors };
}

/**
 * Load prepared frame pages in Chromium and report blocking layout violations,
 * runtime errors, compare-a-b layout defects, and split-panel readability defects.
 */
export async function auditFramePages(pages, {
  browserExecutable,
  chibi = false,
  layoutContract = null,
  readabilityContract = null,
  rawHtmlById = null,
  checkPresenter = true,
}) {
  const { openBrowser } = await import('@remotion/renderer');
  const dir = await mkdtemp(join(tmpdir(), 'contentkit-frame-audit-'));
  const browser = await openBrowser('chrome', { browserExecutable });
  try {
    const results = {};
    for (const [id, html] of pages) {
      const file = join(dir, `${id}.html`);
      await writeFile(file, html);
      const page = await browser.newPage({
        context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {},
      });
      try {
        await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
        await page.goto({ url: pathToFileURL(file).href, timeout: 20000 });
        results[id] = await auditFramePage(page, {
          chibi,
          layoutContract,
          readabilityContract,
          rawHtml: rawHtmlById instanceof Map ? rawHtmlById.get(id) : rawHtmlById?.[id],
          checkPresenter,
        });
      } finally {
        await page.close();
      }
    }
    return results;
  } finally {
    await browser.close({ silent: true });
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Shared lazy Chromium audit session for parallel frame generation/review waves.
 * Opens at most one browser per wave and serializes page audits to keep memory flat.
 */
export function createFrameAuditSession({ browserExecutable } = {}) {
  let browserPromise = null;
  let chain = Promise.resolve();

  const ensureBrowser = () => {
    if (!browserPromise) {
      browserPromise = import('@remotion/renderer').then(({ openBrowser }) =>
        openBrowser('chrome', { browserExecutable }));
    }
    return browserPromise;
  };

  return {
    browserExecutable,
    auditPages(pages, options = {}) {
      if (!browserExecutable) return Promise.resolve({});
      const runAudit = async () => {
        const browser = await ensureBrowser();
        const dir = await mkdtemp(join(tmpdir(), 'contentkit-frame-audit-'));
        try {
          const results = {};
          for (const [id, html] of pages) {
            const file = join(dir, `${id}.html`);
            await writeFile(file, html);
            const page = await browser.newPage({
              context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {},
            });
            try {
              await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
              await page.goto({ url: pathToFileURL(file).href, timeout: 20000 });
              results[id] = await auditFramePage(page, {
                chibi: options.chibi,
                layoutContract: options.layoutContract,
                readabilityContract: options.readabilityContract,
                rawHtml: options.rawHtmlById instanceof Map ? options.rawHtmlById.get(id) : options.rawHtmlById?.[id],
                checkPresenter: options.checkPresenter,
              });
            } finally {
              await page.close();
            }
          }
          return results;
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      };
      const next = chain.then(runAudit, runAudit);
      chain = next.catch(() => {});
      return next;
    },
    async close() {
      await chain.catch(() => {});
      if (browserPromise) {
        const browser = await browserPromise.catch(() => null);
        browserPromise = null;
        await browser?.close({ silent: true }).catch(() => {});
      }
    },
  };
}

/**
 * Every reason a generated frame page is rejected (legacy validateFrameHtml
 * plus the kit page preparation and Chromium audit). An empty list passes.
 */
export async function validateFrameHtml(html, template, frame, { audit } = {}) {
  const { design, adFilter } = template.frameAi;
  const allowKitPresenter = design.presenter === 'compare';
  const errors = validateGeneratedFrameHtml(html, {
    requiredAssetSources: design.meta.requiredAssetSources ?? [],
    requiredElementIds: design.meta.requiredElementIds ?? [],
    allowKitPresenter,
  });
  if (/data-composition-src/u.test(html)) errors.push('output is not self-contained');
  if (adFilter && containsForbiddenChibiAdHtml(html)) errors.push('forbidden price, promotion, or CTA copy');
  if (template.manifest.repoMode && frame?.role === 'hook' && (
    !/class=["'][^"']*\bgithub-intro\b/iu.test(html) || !/class=["'][^"']*\bgithub-repo-name\b/iu.test(html) || !/<svg\b/iu.test(html)
  )) errors.push('GitHub hook is missing .github-intro, .github-repo-name, or inline SVG');
  let prepared;
  const presentationChibi = template.presentation?.chibi !== false;
  try {
    prepared = await prepareFrameAiPage(html, design, { chibi: presentationChibi });
  } catch (error) {
    errors.push(error.message);
  }
  if (prepared && !errors.length && audit?.browserExecutable) {
    const auditOptions = {
      ...audit,
      // Only enforce presenter band on native-Chibi templates without their own presenter stage.
      chibi: Boolean(audit.chibi && !design.presenter),
      layoutContract: design.meta.layoutContract ?? null,
      readabilityContract: design.meta.readabilityContract ?? null,
      rawHtmlById: new Map([[frame.id, html]]),
      checkPresenter: presentationChibi,
    };
    const pagesMap = new Map([[frame.id, prepared]]);
    const result = (typeof audit.session?.auditPages === 'function'
      ? await audit.session.auditPages(pagesMap, auditOptions)
      : await auditFramePages(pagesMap, auditOptions))[frame.id];
    const runtimeViolations = result.violations.filter((v) => v.reason === 'runtime-error');
    const layoutViolations = result.violations.filter((v) => v.reason !== 'runtime-error');
    if (runtimeViolations.length) {
      errors.push(...runtimeViolations.map((v) => `frame script error: ${v.detail ?? 'runtime error'}`));
    }
    if (layoutViolations.length) errors.push(...describeViolations(layoutViolations).split('\n'));
    if (result.extraErrors?.length) errors.push(...result.extraErrors);
  }
  return errors;
}

/** The legacy retry feedback for a rejected answer (gen-frame-config.mjs 590-614). */
export function frameHtmlFeedback(errors) {
  if (!errors) return '\n\n## VALIDATION FEEDBACK\nReturn a complete standalone HTML document starting with <!DOCTYPE html>.';
  const diagnostics = [...new Set(errors.map((error) => error.replace(/, t=\d+ms\)/gu, ')')))];
  return '\n\n## VALIDATION FEEDBACK\n'
    + 'The previous HTML failed the rendered checks below. Correct these defects in the new complete HTML. '
    + 'For contrast failures, give the affected text an opaque foreground and an opaque contrasting background '
    + 'that stays behind the entire line throughout the animation. Preserve the frame brief and template contract.\n'
    + diagnostics.map((error) => `- ${error}`).join('\n');
}

/** Decode one frame's answer: the HTML, or an error carrying the legacy `feedback`. */
export async function decodeFrameHtml(text, template, frame, options) {
  const html = extractFrameHtml(text);
  if (!html) throw Object.assign(new Error(`Frame ${frame.id}: no <!DOCTYPE html document`), { feedback: frameHtmlFeedback(null) });
  const errors = await validateFrameHtml(html, template, frame, options);
  if (errors.length) {
    throw Object.assign(new Error(`Frame ${frame.id}: invalid generated HTML (${errors.join(', ')})`), { feedback: frameHtmlFeedback(errors) });
  }
  return html;
}

// --------------------------------------------------------------- review ----
// legacy src/voice/frame-ui-review.mjs, prompt text verbatim

export const buildFrameUiReviewPrompt = (frames) => `
You are the final UI quality gate for a vertical Frame video.
Perform exactly ONE review-and-fix pass over ALL generated frames below at 1080x1920.

Review only concrete UI defects: clipped or wrapped labels, overflow, collisions,
unsafe-edge placement, unreadable typography/contrast, inconsistent spacing or sizing,
and visual hierarchy mistakes. Fix only frames with a clear defect. Do not redesign
clean frames. Do not change facts, narration intent, assets, or animation timing.
Preserve each self-contained document, required IDs/classes, scripts, and media paths.

Mandatory readability checklist for EVERY frame (never infer the background from
class names such as on-blue or from the body color):
- Check each text line against the actual background behind its entire bounds.
  Require at least 4.5:1 contrast for normal text, 3:1 for large text (24px, or
  18.66px bold). Include inherited colors, opacity, alpha compositing, gradients,
  images, overlays, and highlight/dim states, including labels and attribution.
- No line may straddle a light/dark panel boundary with unreadable glyphs.
  Place the whole line inside its matching panel with padding, or give it an
  opaque contrasting backing that moves with the text. White-on-white is a
  defect even if only the upper half of a Vietnamese glyph disappears.
  - For a white/blue split, calculate the actual seam position and the full
    line box, including Vietnamese accents and reveal translation. Keep each
    line at least 40px clear of the seam on the side matching its text color.
    Never accept an on-blue class as proof that the line is over blue.
  - Compare neighboring frames against the selected template palette. For
    Electric Studio use only #ffffff, #4361ee and #0a0a0a (or their alpha
    variants); encode rumor/confirmed status through text, border or weight.
- Check start/mid/end of reveals, color/scale beats, panel transitions and the
  final hold. Backgrounds must be in place before readable text appears.
  Do not conceal defects using clipping, z-index or text-shadow.
- Perform static HTML/CSS/GSAP inspection only (DO NOT call any tools, DO NOT run
  browser/Playwright commands or write files). Recheck every fix for overflow,
  collisions and Vietnamese diacritics.
Summarize the contrast, panel-boundary and animation checks in the summary.

Return only one JSON object, without markdown:
{"status":"pass","fixes":[],"summary":"short review summary"}
or
{"status":"fixed","fixes":[{"id":"known-frame-id","html":"complete <!DOCTYPE html> document"}],"summary":"short fix summary"}

Include only changed frames in fixes. Every replacement must be the complete HTML file.
Never invent a frame id and never return the same id twice.

## GENERATED FRAMES
${JSON.stringify(frames, null, 2)}
`.trim();

export function assembleFrameUiReviewPrompt(frames) {
  return sized(buildFrameUiReviewPrompt(frames));
}

/** Decode the UI review: the fixed pages, each validated like a generated page. */
export async function decodeFrameUiReview(text, template, config, options = {}) {
  const review = reviewPayload(text, 'UI review');
  for (const fix of review.fixes) {
    if (!fix || typeof fix.html !== 'string' || !/^\s*<!DOCTYPE html>/iu.test(fix.html)
        || Object.keys(fix).some((key) => key !== 'id' && key !== 'html')) {
      throw new Error('UI review response failed schema validation: must contain complete <!DOCTYPE html>');
    }
  }
  const allowedIds = options.allowedIds
    ? new Set(options.allowedIds)
    : new Set(config.frames.map(({ id }) => id));
  checkFixIds(review.fixes, allowedIds, 'UI review');
  const frames = new Map(config.frames.map((frame) => [frame.id, frame]));
  for (const fix of review.fixes) {
    const errors = await validateFrameHtml(fix.html, template, frames.get(fix.id), options);
    if (errors.length) throw new Error(`UI review fix for '${fix.id}' failed validation: ${errors.join(', ')}`);
  }
  return review.fixes;
}

// ----------------------------------------------------------------- plan ----

/**
 * Presenter cue of a frame page: point at the element the page marks with
 * data-presenter-target (it must have an id), otherwise stand neutral.
 */
export function presenterCue(html) {
  const $ = load(html ?? '');
  const targetId = $('[data-presenter-target][id]').first().attr('id');
  return targetId ? { pose: 'point-right', highlight: { targetId } } : { pose: 'neutral' };
}

/** Give every scene of a frame-ai plan the presenter cue of its page (Chibi on). */
export function withPresenter(plan, pages) {
  return { ...plan, scenes: plan.scenes.map((scene) => ({ ...scene, chibi: presenterCue(pages.get(scene.page)) })) };
}

/** A presenter highlight must name an element of the scene's own page. */
export function validateFrameAiPlan(template, plan, location) {
  const { pages, design } = template.frameAi;
  const comparePresenter = design?.presenter === 'compare';
  for (const [index, scene] of plan.scenes.entries()) {
    if (scene.chibi && !template.manifest.renderer?.chibi && !comparePresenter) {
      throw new Error(`${location}/scenes/${index}/chibi requires template renderer/chibi`);
    }
    if (scene.chibi?.segments && !comparePresenter) {
      throw new Error(`${location}/scenes/${index}/chibi/segments are not available for generated Frame pages`);
    }
    const targetId = scene.chibi?.highlight?.targetId;
    if (targetId && pages && !load(pages.get(scene.page) ?? '')(`[id="${targetId}"]`).length) {
      throw new Error(`${location}/scenes/${index}/chibi/highlight/targetId ${targetId} is not an element of page ${scene.page}`);
    }
  }
}

const COMPARE_POSE = { neutral: 'neutral', a: 'point-left', b: 'point-right' };

/** Roles a plan scene can hold; the legacy `body` is left out. */
const FRAME_ROLES = new Set(['hook', 'context', 'problem', 'mechanism', 'evidence', 'example', 'takeaway', 'cta']);

/** The frame-plan/v1 plan of a reviewed legacy frame config: one scene per frame, drawn by its page. */
export function framePlanFromConfig(config, { chibi = false, pages, comparePresenter = false } = {}) {
  const clean = (value, fallback) => (typeof value === 'string' && value.trim() ? value.trim() : fallback);
  const title = clean(config.tiktokMetadata?.title ?? config.title, 'Frame video');
  const tags = Array.isArray(config.tiktokMetadata?.hashtags) ? config.tiktokMetadata.hashtags : [];
  const hashtags = [...new Set(tags.map((tag) => String(tag).trim()).filter(Boolean).map((tag) => (tag.startsWith('#') ? tag : `#${tag}`)))];
  const intro = config.browserIntro;
  return {
    schemaVersion: 1, language: 'vi', narration: { language: 'vi' },
    metadata: { title, description: clean(config.tiktokMetadata?.description, title), hashtags },
    ...(config.captions?.enabled === false && { captions: false }),
    ...(intro?.url && { browserIntro: Object.fromEntries(Object.entries({
      url: intro.url, title: intro.title, stars: intro.stars, forks: intro.forks, durationSeconds: intro.durationSeconds,
    }).filter(([, value]) => value !== undefined)) }),
    ...(config.contentPoints && { contentPoints: config.contentPoints }),
    scenes: config.frames.map((frame) => {
      const compareSegments = comparePresenter && chibi && Array.isArray(frame.presenterSegments) && frame.presenterSegments.length
        ? {
          segments: frame.presenterSegments.map(({ state, text }) => ({
            pose: COMPARE_POSE[state] ?? 'neutral',
            text: normalizeNarrativeText(text),
          })),
        }
        : null;
      return {
        id: frame.id, narration: clean(frame.narration, title), page: frame.id,
        ...(config.contentPoints && {
          ...(FRAME_ROLES.has(frame.role) && { role: frame.role }), ...(frame.pointIds && { pointIds: frame.pointIds }),
        }),
        ...(frame.captionStyle || frame.safeZoneProfile ? { captions: {
          ...(frame.captionStyle && { style: frame.captionStyle }), ...(frame.safeZoneProfile && { safeZoneProfile: frame.safeZoneProfile }),
        } } : {}),
        ...(frame.transition && { transition: typeof frame.transition === 'string' ? { kind: frame.transition } : frame.transition }),
        ...(compareSegments ? { chibi: compareSegments } : chibi && !comparePresenter && { chibi: presenterCue(pages?.get(frame.id)) }),
      };
    }),
  };
}

// ---------------------------------------------------------------- render ----

/**
 * Render inputs of a frame-ai plan: one prepared, seekable page per scene page
 * and the Frame config (branding, captions, transitions, bgm, outro).
 */
export async function frameAiRender(plan, template, renderer, style, { timing = null, cues = [], chibiImages = null } = {}) {
  const { pages, design } = template.frameAi;
  const presentationChibi = template.presentation?.chibi !== false;
  const pack = mergeFrameConfig([renderer.frame]);
  const windows = timing ? frameWindows(plan.scenes, timing, pack.transition) : null;
  const files = new Map();
  for (const [index, scene] of plan.scenes.entries()) {
    const { page } = scene;
    const html = pages?.get(page);
    if (!html) throw new Error(`render plan/scenes/${index}/page is not a generated Frame page: ${page}`);
    if (!files.has(page)) {
      const window = windows?.[index];
      const presenterSegments = design.presenter === 'compare' && presentationChibi && window && timing
        ? resolveChibiSegmentsForWindow(window, cues, timing).map(({ startFrame, pose }) => ({
          at: (startFrame - window.startFrame) / Math.max(1, window.endFrame - window.startFrame - 1),
          state: { neutral: 'neutral', 'point-left': 'a', 'point-right': 'b' }[pose] ?? 'neutral',
        }))
        : [];
      files.set(page, await prepareFrameAiPage(html, design, {
        chibi: presentationChibi,
        chibiImages,
        presenterSegments,
      }));
    }
  }
  const card = renderer.repoCard;
  const branding = card
    ? { enabled: true, label: style?.brandLabel ?? card.label, avatarAssetId: card.avatarAssetId }
    : { ...pack.branding, ...(style?.brandLabel !== undefined && { label: style.brandLabel }) };
  const outro = card ? { enabled: false, assetId: null, reason: 'repo_card' } : resolveOutroRule(pack.outro, plan.outro, pack.variant);
  const bgmEnabled = Boolean(pack.audio?.bgm?.enabled && pack.audio?.bgm?.assetId && template.assets?.[pack.audio.bgm.assetId]);
  const bgm = bgmEnabled ? { ...pack.audio.bgm } : null;
  // Packs that draw their own presenter (compare, ads) put the caption at the bottom edge, clear of its body.
  // Everywhere else it starts below the content, unless Chibi stands in the presenter zone.
  const captionBottom = design.presenter && presentationChibi ? 105 : undefined;
  const captionTop = captionBottom === undefined ? FRAME_CAPTION_TOP : undefined;
  return {
    scenes: plan.scenes,
    files,
    frameConfig: {
      variant: pack.variant,
      branding,
      captions: frameCaptionDefaults(plan.captions, pack.captions),
      ...(captionBottom !== undefined && { captionBottom }),
      ...(captionTop !== undefined && { captionTop }),
      transition: pack.transition,
      ...(pack.palette && { palette: pack.palette }),
      ...(pack.chibiLayout && { chibiLayout: pack.chibiLayout }),
      audio: {
        bgm: bgm ? { ...pack.audio.bgm, enabled: true } : { ...pack.audio.bgm, enabled: false },
        sfx: { ...pack.audio.sfx, enabled: false },
      },
      outro,
      scripted: true,
    },
    outro,
    bgm,
    sfxAssetIds: [],
    ...(plan.browserIntro && { browserIntro: plan.browserIntro }),
  };
}

/**
 * Import a legacy Voice UI frame config together with its frames/<id>.html
 * pages ({ ...frame.config.json, pages: { [frameId]: html } }) without the AI
 * phases. Each page must still prepare as an offline page.
 */
export async function importFramePages(input, template) {
  const { pages, ...config } = input;
  if (!pages || typeof pages !== 'object' || Array.isArray(pages)) throw new Error('A legacy frame config needs pages: { [frameId]: html }');
  const errors = structuralPlanErrors(config).filter((error) => !/brief is required/u.test(error));
  if (errors.length) throw new Error(`legacy frame config: ${errors.join('; ')}`);
  const map = new Map();
  for (const { id } of config.frames) {
    const html = extractFrameHtml(pages[id]);
    if (!html) throw new Error(`legacy frame config: page ${id} is missing or not an HTML document`);
    try {
      await prepareFrameAiPage(html, template.frameAi.design);
    } catch (error) {
      throw new Error(`legacy frame config: page ${id}: ${error.message}`);
    }
    map.set(id, html);
  }
  return { plan: framePlanFromConfig({ ...config, contentPoints: undefined }), pages: map };
}
