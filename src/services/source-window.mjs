import { isComparison, selectCompareEvidence } from './compare-editorial.mjs';
import { selectDigestEvidence } from './digest.mjs';
import { selectReadmeEvidence } from './trending-editorial.mjs';

/**
 * The part of a source that a prompt of `capacity` characters can hold: README sections for the Trending
 * editorial, an equal share per README for two repositories, an equal share per item for a digest, otherwise the first characters. `sections` is there only
 * when the text was picked from a README.
 */
export function sourceWindow(source, capacity, { editorial = false } = {}) {
  const size = Math.max(0, capacity);
  const { included, omitted, sections } = (editorial && selectReadmeEvidence(source.text, size))
    || (isComparison(source) && selectCompareEvidence(source.text, size))
    || (Array.isArray(source.provenance?.items) && selectDigestEvidence(source.text, size))
    || firstCharacters(source.text, size);
  if (!included) throw new Error('Prompt budget leaves no source text');
  return { included, omitted, ...(sections && { sections }) };
}

function firstCharacters(text, size) {
  const points = Array.from(text);
  const included = points.slice(0, size).join('').trimEnd();
  return { included, omitted: points.length - Array.from(included).length };
}
