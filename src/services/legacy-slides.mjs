// Legacy Voice UI slide config (prompts/script-to-slides.md output, `slides[]`
// with type/data) → kit slide-plan/v1. The kit schema holds every field the
// legacy SlideVideo draws; runtime/legacy/slide/adapter.mjs turns the plan back
// into SlideVideo props.

const ID = /^[a-z][a-z0-9-]{0,63}$/;
export const toId = (value, fallback) => {
  const id = String(value ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 64);
  return ID.test(id) ? id : fallback;
};
const text = (value) => (typeof value === 'string' ? value.trim() : '');
export const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== ''));
const basename = (path) => String(path).split('/').at(-1);

/** "352.3k" → 352300, "1.2M" → 1200000, "29,872" → 29872. */
export function parseCount(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
  const match = /^\s*([0-9][0-9.,]*)\s*([kmb])?\b/i.exec(String(value ?? ''));
  if (!match) return undefined;
  const scale = { k: 1e3, m: 1e6, b: 1e9 }[match[2]?.toLowerCase()] ?? 1;
  const number = Number(scale === 1 ? match[1].replaceAll(',', '') : match[1].replace(',', '.'));
  return Number.isFinite(number) ? Math.round(number * scale) : undefined;
}

/** Kit asset id for a legacy public/ path ("images/foo.png" → "foo"). */
export const assetIdFor = (src) => toId(basename(src).replace(/\.[^.]+$/, ''), 'image');

/**
 * Fields the kit takes from elsewhere instead of the plan: the template picks
 * the visual style and fps, TTS measures the timing, the run produces the
 * audio and the template carries the branding.
 */
const SETTINGS = ['lang', 'visualStyle', 'mixedProfile', 'fps', 'audio', 'branding'];
const SLIDE_SETTINGS = ['estSeconds'];
// scenePlan notes that only guide the writer; focusText and sourceRef reach the screen.
const PLAN_NOTES = ['purpose', 'reason', 'sourceQuote', 'claims'];
const LETTERS = ['A', 'B', 'C', 'D'];

function tracker() {
  const list = [];
  const add = (scene, path, value) => {
    if (value !== undefined) list.push(scene ? { scene, path, value } : { path, value });
  };
  /** Record every key of `object` not in `used`. */
  add.rest = (scene, prefix, object, used) => {
    for (const [key, value] of Object.entries(object ?? {})) {
      if (!used.includes(key)) add(scene, prefix ? `${prefix}.${key}` : key, value);
    }
  };
  return { list, add };
}

const cap = (scene, path, items, max, add) => {
  if (items.length > max) add(scene, path, items.slice(max));
  return items.slice(0, max);
};

const HERO = ['eyebrow', 'badge', 'badges', 'command', 'stat'];
const heroFields = (data) => defined(Object.fromEntries(HERO.map((key) => [key, data[key]])));

function slideLayout(slide, add) {
  const { id, type } = slide;
  const data = slide.data ?? {};
  const rest = (used) => add.rest(id, 'data', data, used);
  switch (type) {
    case 'title':
      if (text(data.repoPath)) {
        rest(['heading', 'subheading', 'repoPath', 'language', 'stars', 'forks', ...HERO]);
        return defined({
          kind: 'repo', heading: data.heading, repository: data.repoPath, subheading: text(data.subheading) || data.heading,
          language: text(data.language) || undefined, stars: parseCount(data.stars), forks: parseCount(data.forks), ...heroFields(data),
        });
      }
      rest(['heading', 'subheading', ...HERO]);
      return defined({ kind: 'title', heading: data.heading, subheading: text(data.subheading) || undefined, ...heroFields(data) });
    case 'bullets':
      rest(['heading', 'items']);
      data.items.forEach((item, index) => add.rest(id, `data.items.${index}`, item, ['text', 'status', 'emoji']));
      return {
        kind: 'bullets', heading: data.heading,
        // Legacy defaults status to none: such a bullet stays a plain string.
        items: cap(id, 'data.items', data.items.map((item) => ((item.status ?? 'none') === 'none' && !item.emoji ? item.text
          : defined({ text: item.text, status: item.status, emoji: item.emoji }))), 6, add),
      };
    case 'workflow': {
      rest(['heading', 'nodes', 'edges']);
      data.nodes.forEach((node, index) => add.rest(id, `data.nodes.${index}`, node, ['id', 'label', 'sub', 'status']));
      const ids = new Map(data.nodes.map((node, index) => [node.id, toId(node.id, `step-${index + 1}`)]));
      const edges = (data.edges ?? []).map((edge, index) => {
        add.rest(id, `data.edges.${index}`, edge, ['from', 'to', 'broken', 'label']);
        return defined({ from: ids.get(edge.from) ?? edge.from, to: ids.get(edge.to) ?? edge.to, broken: edge.broken, label: edge.label });
      });
      return defined({
        kind: 'workflow', heading: data.heading,
        steps: cap(id, 'data.nodes', data.nodes.map((node) => defined({
          id: ids.get(node.id), title: node.label, detail: text(node.sub) || node.label, status: node.status,
        })), 4, add),
        edges: edges.length ? edges : undefined,
      });
    }
    case 'code':
      rest(['heading', 'filename', 'lines', 'highlight', 'lang']);
      return defined({
        kind: 'code', heading: text(data.heading) || text(data.filename) || 'Code', lang: data.lang === 'plain' ? undefined : data.lang,
        filename: data.filename, lines: cap(id, 'data.lines', data.lines, 14, add),
        highlight: data.highlight?.filter((line) => line <= 14),
      });
    case 'comparison':
      rest(['heading', 'left', 'right']);
      return {
        kind: 'comparison', heading: data.heading,
        left: { title: data.left.title, points: cap(id, 'data.left.points', data.left.points, 3, add) },
        right: { title: data.right.title, points: cap(id, 'data.right.points', data.right.points, 3, add) },
      };
    case 'quiz': {
      rest(['question', 'options']);
      const options = cap(id, 'data.options', data.options, 4, add);
      // Options keyed A, B, C, D in order stay plain strings; other keys are kept.
      const lettered = options.every((option, index) => option.key === LETTERS[index]);
      return { kind: 'quiz', heading: data.question, options: options.map((option) => (lettered ? option.text : { key: option.key, text: option.text })) };
    }
    case 'stat':
      rest(['tag', 'value', 'unit', 'prefix', 'label', 'sub']);
      return defined({
        kind: 'stat', heading: text(data.tag) || text(data.label) || String(data.value), value: data.value, unit: data.unit, prefix: data.prefix,
        label: text(data.label) || text(data.tag) || String(data.value), sub: data.sub, tag: data.tag,
      });
    case 'timeline':
      rest(['heading', 'items']);
      return {
        kind: 'timeline', heading: data.heading,
        items: cap(id, 'data.items', data.items.map((item) => defined({ time: item.time, label: item.label, sub: item.sub, status: item.status, emoji: item.emoji })), 6, add),
      };
    case 'chart':
      rest(['heading', 'kind', 'unit', 'items']);
      return defined({ kind: 'chart', heading: data.heading, chart: data.kind ?? 'bar', unit: data.unit, items: cap(id, 'data.items', data.items, 6, add) });
    case 'logos':
      rest(['heading', 'subheading', 'items']);
      return defined({
        kind: 'logos', heading: text(data.heading) || text(data.subheading) || 'Logos', subheading: data.subheading,
        items: cap(id, 'data.items', data.items.map((item) => defined({ label: item.label, assetId: item.src ? assetIdFor(item.src) : undefined })), 9, add),
      });
    case 'image':
      rest(['heading', 'src', 'fit', 'motion']);
      return defined({
        kind: 'image', heading: text(data.heading) || basename(data.src), assetId: assetIdFor(data.src),
        alt: text(data.heading) || basename(data.src), fit: data.fit, motion: data.motion,
      });
    case 'kinetic':
      rest(['heading', 'phrases']);
      return defined({ kind: 'kinetic', heading: text(data.heading) || undefined, phrases: data.phrases });
    case 'stickman':
    case 'terminal':
    case 'sketch':
      return { kind: type, ...data };
    default:
      throw new Error(`legacy slide ${id} has unknown type ${type}`);
  }
}

function metadataOf(config) {
  const meta = config.tiktokMetadata ?? {};
  const title = text(meta.title) || text(config.title) || 'Untitled';
  const hashtags = [...new Set((meta.hashtags ?? []).map((tag) => String(tag).trim()).filter(Boolean)
    .map((tag) => (tag.startsWith('#') ? tag : `#${tag}`)))];
  return { title, description: text(meta.description) || title, hashtags };
}

/**
 * Map a legacy slide config to a kit plan (not yet validated). Returns
 * { plan, unmapped } where unmapped lists legacy fields the plan cannot hold.
 */
export function legacySlidesToPlan(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('legacy slide config must be an object');
  if ((config.lang ?? 'vi') !== 'vi') throw new Error('legacy slide narration must be Vietnamese (lang=vi)');
  if (!Array.isArray(config.slides) || config.slides.length === 0) throw new Error('legacy slide config needs slides[]');
  const { list, add } = tracker();
  const metadata = metadataOf(config);
  add.rest(null, '', config, [...SETTINGS, 'tiktokMetadata', 'title', 'slides', 'template', 'captions', 'browserIntro', 'contentPoints']);
  if (text(config.title) && text(config.title) !== metadata.title) add(null, 'title', config.title);
  const intro = config.browserIntro;
  for (const key of ['page', 'loadingPage', 'favicon']) if (intro?.[key]) add(null, `browserIntro.${key}`, intro[key]);
  const scenes = config.slides.map((slide, index) => {
    const id = toId(slide.id, `scene-${index + 1}`);
    if (id !== slide.id) add(slide.id, 'id', slide.id);
    add.rest(slide.id, '', slide, ['id', 'type', 'narration', 'data', 'role', 'pointIds', 'motion', 'theme', 'scenePlan', ...SLIDE_SETTINGS,
      ...(slide.caption === slide.narration ? ['caption'] : [])]);
    add.rest(slide.id, 'scenePlan', slide.scenePlan, ['focusText', 'sourceRef', ...PLAN_NOTES]);
    return defined({
      id, narration: slide.narration, role: slide.role, pointIds: slide.pointIds, motion: slide.motion, theme: slide.theme,
      focusText: slide.scenePlan?.focusText, sourceRef: slide.scenePlan?.sourceRef, layout: slideLayout(slide, add),
    });
  });
  const plan = defined({
    schemaVersion: 1, language: 'vi', narration: { language: 'vi' }, metadata,
    hero: config.template, captions: config.captions?.enabled,
    browserIntro: intro && defined({ url: intro.url, title: intro.title, stars: intro.stars, forks: intro.forks, durationSeconds: intro.durationSeconds }),
    contentPoints: config.contentPoints,
    scenes,
  });
  return { plan, unmapped: list };
}
