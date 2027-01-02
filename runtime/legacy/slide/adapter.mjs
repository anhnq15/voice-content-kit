// Kit slide-plan/v1 → props of the legacy SlideVideo (runtime/legacy/slide/index.tsx).
// The legacy components draw the slides; this file only renames fields and
// computes the legacy SlideWindow timeline from the kit's measured timing.
// Pure JavaScript: the composition and the Node tests both import it.
import { captionTokens, legacyWindows } from '../../legacy-timeline.mjs';

const LETTERS = ['A', 'B', 'C', 'D'];
// Kit Slide style → legacy visualStyle: Mixed A is the paper style of stickman-to-slides.md,
// Algorithm keeps the dark slides of algo-to-slides.md.
const VISUAL_STYLE = { standard: 'standard', 'mixed-a': 'mixed', algorithm: 'standard' };

const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

/** 352300 → "352.3k", 29872 → "29.9k", 1200000 → "1.2M": the short counts legacy hero cards show. */
export function compactCount(value) {
  if (value === undefined) return undefined;
  for (const [size, suffix] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']]) {
    if (value >= size) return `${(value / size).toFixed(1).replace(/\.0$/u, '')}${suffix}`;
  }
  return String(value);
}

const hero = (layout) => defined({
  eyebrow: layout.eyebrow, badge: layout.badge, badges: layout.badges, command: layout.command, stat: layout.stat,
});

/** One kit scene layout → legacy { type, data }. */
export function legacySlideData(layout, assets, plan) {
  switch (layout.kind) {
    case 'title':
      return { type: 'title', data: defined({ heading: layout.heading, subheading: layout.subheading, ...hero(layout) }) };
    case 'repo':
      return { type: 'title', data: defined({
        heading: layout.heading, subheading: layout.subheading === layout.heading ? undefined : layout.subheading,
        repoPath: layout.repository, language: layout.language, stars: compactCount(layout.stars), forks: compactCount(layout.forks),
        ...hero(layout),
      }) };
    case 'bullets':
      return { type: 'bullets', data: { heading: layout.heading, items: layout.items.map((item) => (typeof item === 'string'
        ? { text: item, status: 'none' } : defined({ text: item.text, status: item.status ?? 'none', emoji: item.emoji }))) } };
    case 'workflow': {
      const ids = layout.steps.map((step, index) => step.id ?? `step-${index + 1}`);
      // Kit steps are listed in order: without edges they run one after another.
      const edges = layout.edges ?? ids.slice(1).map((to, index) => ({ from: ids[index], to }));
      return { type: 'workflow', data: {
        heading: layout.heading,
        nodes: layout.steps.map((step, index) => defined({
          id: ids[index], label: step.title, sub: step.detail === step.title ? undefined : step.detail, status: step.status ?? 'pending',
        })),
        edges,
      } };
    }
    case 'code':
      return { type: 'code', data: defined({ heading: layout.heading, lang: layout.lang ?? 'plain', filename: layout.filename,
        lines: layout.lines, highlight: layout.highlight }) };
    case 'comparison':
      return { type: 'comparison', data: { heading: layout.heading, left: layout.left, right: layout.right } };
    case 'quiz':
      return { type: 'quiz', data: { question: layout.heading, options: layout.options.map((option, index) => (typeof option === 'string'
        ? { key: LETTERS[index], text: option } : option)) } };
    case 'image':
      return { type: 'image', data: defined({ src: assets[layout.assetId], heading: layout.heading, fit: layout.fit, motion: layout.motion }) };
    case 'stat':
      return { type: 'stat', data: defined({ tag: layout.tag, value: layout.value, unit: layout.unit, prefix: layout.prefix,
        label: layout.label, sub: layout.sub }) };
    case 'timeline':
      return { type: 'timeline', data: { heading: layout.heading,
        items: layout.items.map((item) => defined({ ...item, status: item.status ?? 'none' })) } };
    case 'chart':
      return { type: 'chart', data: defined({ heading: layout.heading, kind: layout.chart, unit: layout.unit, items: layout.items }) };
    case 'logos':
      return { type: 'logos', data: defined({ heading: layout.heading, subheading: layout.subheading,
        items: layout.items.map(({ label, assetId }) => defined({ label, src: assetId ? assets[assetId] : undefined })) }) };
    case 'kinetic':
      return { type: 'kinetic', data: defined({ heading: layout.heading, phrases: layout.phrases }) };
    case 'terminal': {
      const { kind, sourceLabel, ...data } = layout;
      return { type: kind, data: defined({ ...data, sourceLabel: shownSource(sourceLabel) }) };
    }
    case 'stickman':
    case 'sketch': {
      const { kind, ...data } = layout;
      return { type: kind, data };
    }
    case 'flow':
      // Kit addition: the three-card flow board, drawn by runtime/slide-flow.jsx with legacy theme tokens.
      return { type: 'flow', data: { ...plan.flow, step: layout.step } };
    default:
      throw new Error(`Unknown slide layout ${layout.kind}`);
  }
}

// The writer names its own prompt file when the source has no URL. Viewers must not see that name.
const shownSource = (value) => (/^(?:.*[\\/])?input\.txt$/iu.test(value?.trim() ?? '') ? undefined : value);

/**
 * planToSlideProps(plan, renderer, style, { timing, cues, assets, outro, slideStyle, branding })
 * → { config, windows, slidesTotalFrames, endVideoFrames, captions, imageDims }
 *
 * `plan` is the render plan (scenes, metadata, flow, hero, captions, browserIntro).
 * Branding (label, avatar, background) comes from renderer.repoCard and the run style, or from
 * `branding`, the resolved brand of a branded run.
 */
export function planToSlideProps(plan, renderer, style = {}, { timing, cues = [], assets = {}, outro, slideStyle, branding } = {}) {
  const card = renderer.repoCard;
  const label = style.brandLabel ?? card?.label;
  const windows = legacyWindows(plan.scenes, timing).map(({ fromFrame, durationInFrames }) => ({ fromFrame, durationInFrames }));
  const config = {
    lang: 'vi',
    visualStyle: VISUAL_STYLE[slideStyle ?? 'standard'] ?? 'standard',
    template: plan.hero ?? 'repo-card',
    title: plan.metadata.title,
    fps: renderer.fps,
    captions: { enabled: plan.captions !== false && cues.length > 0 },
    branding: branding ? { ...branding, endVideo: outro?.src } : defined({
      label: label || undefined,
      avatar: card ? assets[card.avatarAssetId] : undefined,
      background: card ? assets[card.backgroundAssetId] : undefined,
      endVideo: outro?.src,
    }),
    ...(plan.browserIntro && { browserIntro: plan.browserIntro }),
    slides: plan.scenes.map((scene) => {
      const sourceRef = shownSource(scene.sourceRef);
      return defined({
        id: scene.id, narration: scene.narration, role: scene.role, motion: scene.motion, theme: scene.theme,
        scenePlan: scene.focusText || sourceRef ? defined({ focusText: scene.focusText, sourceRef }) : undefined,
        ...legacySlideData(scene.layout, assets, plan),
      });
    }),
    tiktokMetadata: { title: plan.metadata.title, hashtags: plan.metadata.hashtags.map((tag) => tag.replace(/^#/u, '')),
      description: plan.metadata.description },
  };
  return {
    config,
    windows,
    slidesTotalFrames: timing.totalFrames,
    endVideoFrames: outro?.frames ?? 0,
    captions: captionTokens(cues, timing),
    imageDims: {},
  };
}
