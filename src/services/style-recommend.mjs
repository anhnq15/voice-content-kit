// Chooses a visual style for the kinds of a source. Like the template ranking, it only suggests; the caller decides.
import { DEFAULT_STYLE_ID } from '../../runtime/visual-style.mjs';
import { sha256 } from './files.mjs';

/** Points for a style or template that suits the first, second, third and fourth kind. */
export const MATCH = [100, 60, 40, 20];
/** Points lost for each of the last three videos that used it. Places add up. */
export const PENALTY = [30, 20, 10];
/** `classic` fits everything, but only when nothing fits better. */
const CLASSIC_MATCH = 10;

export const ascending = (a, b) => (a < b ? -1 : Number(a > b));

/** Points lost by `id` for its places in `recentIds`, newest first. */
export const recentPenalty = (id, recentIds) =>
  PENALTY.reduce((sum, points, index) => sum + (recentIds[index] === id ? points : 0), 0);

/**
 * Pick one of `styles` ({ id, bestFor }[]) for `kinds`, most important kind first. `recent` holds the style IDs
 * of the last videos, newest first. Without any style the answer is `classic`.
 */
export function recommendStyle({ kinds, styles, recent = [], sourceKey }) {
  const scored = (styles.length ? styles : [{ id: DEFAULT_STYLE_ID }]).map(({ id, bestFor = [] }) => {
    const place = kinds.slice(0, MATCH.length).findIndex((kind) => bestFor.includes(kind));
    const match = place < 0 ? (id === DEFAULT_STYLE_ID ? CLASSIC_MATCH : 0) : MATCH[place];
    const penalty = recentPenalty(id, recent);
    return {
      match, tie: sha256(`${sourceKey}\n${id}`),
      result: { styleId: id, score: match ? Math.max(1, match - penalty) : 0 - penalty, matchedKind: place < 0 ? null : kinds[place] },
    };
  });
  // With few styles the penalty alone would repeat the only one that fits. `match` of `classic` is never 0.
  const others = scored.filter(({ result }) => result.styleId !== recent[0]);
  const pool = others.some(({ match }) => match > 0) ? others : scored;
  const [best] = pool.sort((a, b) => b.result.score - a.result.score || ascending(a.tie, b.tie) || ascending(a.result.styleId, b.result.styleId));
  return best.result;
}
