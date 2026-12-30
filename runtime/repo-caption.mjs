const PUNCTUATION_PAUSE_RE = /[,;:.!?…]$/u;
const SENTENCE_END_RE = /[.!?…]$/u;

function wordWeight(word) {
  const clean = word.replace(/[^\p{L}\p{N}]/gu, '');
  let w = Math.max(2, clean.length || word.length);
  if (SENTENCE_END_RE.test(word)) w += 3.5;
  else if (PUNCTUATION_PAUSE_RE.test(word)) w += 2;
  return w;
}

function splitIntoPages(words, { maxWords = 8, maxChars = 42 } = {}) {
  const pages = [];
  let current = [];
  let chars = 0;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const nextChars = chars + (current.length ? 1 : 0) + word.length;
    const wouldOverflow = current.length > 0 && (current.length >= maxWords || nextChars > maxChars);
    if (wouldOverflow) {
      pages.push(current);
      current = [];
      chars = 0;
    }
    current.push(word);
    chars += (current.length > 1 ? 1 : 0) + word.length;
    const isLast = i === words.length - 1;
    if (!isLast && (
      (SENTENCE_END_RE.test(word) && current.length >= 3) ||
      (PUNCTUATION_PAUSE_RE.test(word) && (current.length >= 5 || chars >= Math.round(maxChars * 0.58)))
    )) {
      pages.push(current);
      current = [];
      chars = 0;
    }
  }
  if (current.length) pages.push(current);
  return pages;
}

/**
 * Adaptive font scale for a 1-2 line karaoke caption page.
 * Longer phrases shrink slightly so captions stay within 1-2 compact lines.
 */
export function captionFontScale(words, { maxChars = 42 } = {}) {
  if (!Array.isArray(words) || !words.length) return 1;
  const len = words.join(' ').length;
  const longestWord = words.reduce((max, w) => Math.max(max, w.length), 0);
  let factor = 1;
  if (len > Math.round(maxChars * 0.85)) factor = 0.78;
  else if (len > Math.round(maxChars * 0.65)) factor = 0.86;
  else if (len > Math.round(maxChars * 0.48)) factor = 0.93;
  if (longestWord > 16) factor = Math.min(factor, 0.76);
  else if (longestWord > 12) factor = Math.min(factor, 0.84);
  return factor;
}

/**
 * Build a 1-2 line karaoke caption window for the current audio sample.
 * Supports both Whisper word-level cues and segment-level narration cues.
 */
export function karaokeCaption(cues, activeCue, sample, { maxWords = 8, maxChars = 42 } = {}) {
  const list = Array.isArray(cues) ? cues : [];
  if (!activeCue && !list.length) return null;

  const sceneId = activeCue?.sceneId
    ?? list.find((c) => c.startSample <= sample && sample < c.endSample)?.sceneId
    ?? list.filter((c) => c.startSample <= sample).at(-1)?.sceneId;
  const sceneCues = sceneId ? list.filter((c) => c.sceneId === sceneId) : [];
  const isWordLevel = sceneCues.length > 1 && sceneCues.every((c) => !/\s/u.test(String(c.text ?? '').trim()));

  if (isWordLevel) {
    const spanStart = sceneCues[0].startSample;
    const spanEnd = sceneCues[sceneCues.length - 1].endSample;
    if (sample < spanStart || sample >= spanEnd) return null;
    const words = sceneCues.map((c) => String(c.text ?? '').trim());
    const pages = splitIntoPages(words, { maxWords, maxChars });
    let activeGlobal = sceneCues.findIndex((c) => c.startSample <= sample && sample < c.endSample);
    if (activeGlobal === -1) {
      for (let i = sceneCues.length - 1; i >= 0; i -= 1) {
        if (sample >= sceneCues[i].startSample) {
          activeGlobal = i;
          break;
        }
      }
    }
    if (activeGlobal < 0) activeGlobal = 0;
    const activeToken = sceneCues[activeGlobal];
    const span = Math.max(1, activeToken.endSample - activeToken.startSample);
    const progress = Math.max(0, Math.min(1, (sample - activeToken.startSample) / span));

    let offset = 0;
    for (const page of pages) {
      if (activeGlobal < offset + page.length) {
        return {
          words: page,
          active: activeGlobal - offset,
          progress,
          fontScale: captionFontScale(page, { maxChars }),
        };
      }
      offset += page.length;
    }
    return null;
  }

  if (!activeCue || !String(activeCue.text ?? '').trim()) return null;
  const words = String(activeCue.text).trim().split(/\s+/u).filter(Boolean);
  if (!words.length) return null;
  const weights = words.map(wordWeight);
  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || 1;
  const totalSpan = Math.max(1, activeCue.endSample - activeCue.startSample);
  const clamped = Math.max(0, Math.min(totalSpan - 1e-6, sample - activeCue.startSample));
  const targetWeight = (clamped / totalSpan) * totalWeight;

  let acc = 0;
  let activeGlobal = words.length - 1;
  let progress = 1;
  for (let i = 0; i < words.length; i += 1) {
    const w = weights[i];
    if (targetWeight < acc + w || i === words.length - 1) {
      activeGlobal = i;
      progress = Math.max(0, Math.min(1, (targetWeight - acc) / w));
      break;
    }
    acc += w;
  }

  const pages = splitIntoPages(words, { maxWords, maxChars });
  let offset = 0;
  for (const page of pages) {
    if (activeGlobal < offset + page.length) {
      return {
        words: page,
        active: activeGlobal - offset,
        progress,
        fontScale: captionFontScale(page, { maxChars }),
      };
    }
    offset += page.length;
  }
  const last = pages[pages.length - 1];
  return {
    words: last,
    active: last.length - 1,
    progress: 1,
    fontScale: captionFontScale(last, { maxChars }),
  };
}

export function repoCaption(cue, sample) {
  return karaokeCaption(null, cue, sample, { maxWords: 6, maxChars: 38 });
}
