export function repoCaption(cue, sample) {
  if (!cue) return null;
  const words = cue.text.trim().split(/\s+/u);
  const position = Math.floor(words.length * (sample - cue.startSample) / (cue.endSample - cue.startSample));
  const current = Math.max(0, Math.min(words.length - 1, position));
  const start = Math.floor(current / 6) * 6;
  return { words: words.slice(start, start + 6), active: current - start };
}
