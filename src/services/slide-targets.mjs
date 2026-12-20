// Elements of a slide the presenter (Chibi) may point at. Each id is the
// data-slide-el attribute of that element in the rendered slide
// (runtime/legacy/slide and runtime/slide-flow.jsx); N counts from 1.

const numbered = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}`);

/** Target ids by layout kind, as the generation prompt lists them. */
export const SLIDE_TARGET_PATTERNS = Object.freeze({
  title: ['heading'],
  repo: ['heading', 'repo', 'stats'],
  bullets: ['heading', 'bullet-N'],
  workflow: ['heading', 'step-N'],
  code: ['heading', 'code-line-N'],
  image: ['heading'],
  flow: ['heading', 'step-1', 'step-2', 'step-3'],
});

/** The target ids one scene layout offers. Kinds without an entry offer none: Chibi stays neutral there. */
export function slideTargetIds(layout) {
  switch (layout.kind) {
    case 'title': return ['heading'];
    case 'repo': return ['heading', 'repo', ...(layout.language || layout.stars !== undefined || layout.forks !== undefined ? ['stats'] : [])];
    case 'bullets': return ['heading', ...numbered('bullet', layout.items.length)];
    case 'workflow': return ['heading', ...numbered('step', layout.steps.length)];
    case 'code': return ['heading', ...numbered('code-line', layout.lines.length)];
    case 'image': return ['heading'];
    case 'flow': return ['heading', ...numbered('step', 3)];
    default: return [];
  }
}
