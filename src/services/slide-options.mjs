// Slide choices ported from legacy create-video-from-md/my-ai-news-video at 87f26b2:
// the hero skin round-robin (src/voice/slideTemplate.mjs) and the mixed content
// profiles of Mixed A (src/voice/mixed-profile.mjs).

/** Hero skins in legacy TEMPLATE_ORDER. The renderer draws repo-card when a plan names none. */
export const SLIDE_HEROES = Object.freeze(['repo-card', 'big-stat', 'terminal']);

/** Hero skin for the next run of a slide template that already has `previousRuns` runs. */
export function slideHeroFor(previousRuns = 0) {
  const count = Number.isFinite(previousRuns) && previousRuns >= 0 ? Math.trunc(previousRuns) : 0;
  return SLIDE_HEROES[count % SLIDE_HEROES.length];
}

export const MIXED_PROFILES = Object.freeze(['auto', 'algorithm', 'cli', 'news']);

const guidance = {
  algorithm: 'Explain the problem and constraints before comparing approaches. Show a concrete source-supported example, the mechanism of each relevant approach, and its real time/space trade-off. Use array, pointer, hashmap, sketch, code or comparison scenes only when those concepts occur in the input. Never copy the Two Sum demo\'s scene order into another problem.',
  cli: 'Teach one practical task from prerequisites to a checkable result. Show exact source commands one at a time in terminal scenes, explain what each command checks or changes, and include failure/recovery steps only when sourced. Never invent command output or imply that a command was executed for this video.',
  news: 'Lead with the verified development and its scope. Separate reported measurements, caveats and practical implications; explain the causal mechanism before the takeaway. Use sourced stats/charts for exact numbers and avoid turning the report into an unsupported how-to or adding commands solely for visual variety.',
};

/** Prompt block for a Mixed A profile; `auto` and unknown profiles add nothing. */
export function mixedProfileDirective(profile = 'auto') {
  if (!Object.hasOwn(guidance, profile)) return '';
  return `# Mixed content profile: ${profile}\n${guidance[profile]}\nKeep the selected editorial direction and the white-paper visual language. Choose scenes from the actual source, not a fixed template.`;
}
