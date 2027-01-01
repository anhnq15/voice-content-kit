// Ranks templates for one snapshot. It answers what suits the content; the caller makes the choice.
import { CliError } from './cli-v1.mjs';
import { CONTENT_KINDS, profileOf } from './content-profile.mjs';
import { contentSourceType } from './content-units.mjs';
import { sha256 } from './files.mjs';
import { checkTemplateCapability } from './template.mjs';
import { assertTrendingSource } from './trending-editorial.mjs';

export const MAX_CANDIDATES = 20;
export const MAX_RECENT = 10;
/** Points for a template that suits the first, second, third and fourth kind. */
const MATCH = [100, 60, 40, 20];
/** Points lost for each of the last three videos that used the template. Places add up. */
const PENALTY = [30, 20, 10];
const MIXED_PROFILE = { 'repo-howto': 'cli', 'news-data': 'news', 'cve-digest': 'news', 'weekly-digest': 'news' };
const TEMPLATE_REF = /^[a-z][a-z0-9-]{0,63}@(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

const idOf = (reference) => reference.split('@', 1)[0];
const ascending = (a, b) => (a < b ? -1 : Number(a > b));
const invalid = (message) => new CliError('invalid_arguments', message, { exitCode: 2, retryable: false });

function validateInput({ candidates, recent, angle }) {
  for (const [name, list, min, max] of [['candidates', candidates, 1, MAX_CANDIDATES], ['recent', recent, 0, MAX_RECENT]]) {
    if (!Array.isArray(list) || list.length < min || list.length > max) throw invalid(`--${name} must hold ${min} to ${max} templates`);
    const malformed = list.find((item) => typeof item !== 'string' || !TEMPLATE_REF.test(item));
    if (malformed !== undefined) throw invalid(`--${name} must be a comma-separated list of ID@VERSION`);
  }
  if (new Set(candidates).size !== candidates.length) throw invalid('--candidates must not repeat a template');
  if (angle !== null && !CONTENT_KINDS.includes(angle)) throw invalid(`--angle must be one of: ${CONTENT_KINDS.join(', ')}`);
}

/** Why this template cannot render the snapshot, or null. Trending rules come from the function that `run` calls. */
function rejectionReason(template, snapshot) {
  const { manifest } = template;
  if (!manifest.inputs.includes(snapshot.kind)) return 'source_kind_unsupported';
  // `run` still accepts such a pair; only the recommendation leaves it out.
  if ((manifest.repoMode || manifest.renderer?.repoCard) && contentSourceType(snapshot) !== 'repo') return 'repository_required';
  try {
    assertTrendingSource(snapshot, template, true);
  } catch (error) {
    if (error?.code === 'invalid_arguments') return 'trending_unsupported';
    if (error?.code === 'source_needs_review') return 'readme_too_short';
    throw error;
  }
  return null;
}

/** Suggested `videoSettings` of one template. Consumers apply only the keys they know. */
function suggestedSettings({ slideStyle }, matchedKind) {
  const mixedProfile = slideStyle === 'mixed-a' ? MIXED_PROFILE[matchedKind] : undefined;
  return { ...(mixedProfile && { mixedProfile }) };
}

/**
 * Score and order template manifests for `kinds`, best fit first. `recent` holds ID@VERSION, newest first.
 * Equal scores follow a hash of the source, so a source always gives one order and no template is always last.
 */
export function rankTemplates({ sourceKey, kinds, manifests, recent = [] }) {
  const recentIds = recent.slice(0, PENALTY.length).map(idOf);
  return manifests.map((manifest) => {
    const { id, version, bestFor = [] } = manifest;
    const place = kinds.findIndex((kind) => bestFor.includes(kind));
    const match = place < 0 ? 0 : MATCH[place];
    const penalty = recentIds.reduce((sum, recentId, index) => sum + (recentId === id ? PENALTY[index] : 0), 0);
    const matchedKind = place < 0 ? null : kinds[place];
    return {
      tie: sha256(`${sourceKey}\n${id}`),
      id,
      candidate: {
        template: `${id}@${version}`,
        rank: 0,
        // A match stays above no match, however often it was used.
        score: match ? Math.max(1, match - penalty) : 0 - penalty,
        match,
        penalty,
        matchedKind,
        settings: suggestedSettings(manifest, matchedKind),
      },
    };
  }).sort((a, b) => b.candidate.score - a.candidate.score || ascending(a.tie, b.tie) || ascending(a.id, b.id)
    || ascending(a.candidate.template, b.candidate.template))
    .map(({ candidate }, index) => ({ ...candidate, rank: index + 1 }));
}

/** Read-only: `templates recommend`. A snapshot that fits no candidate is an answer, not an error. */
export async function recommendTemplates(config, { getSnapshot }, { snapshotId, candidates, recent = [], angle = null }) {
  validateInput({ candidates, recent, angle });
  const snapshot = await getSnapshot(snapshotId, { allowNeedsReview: false });
  const { profile, profileSource } = profileOf(snapshot);

  const manifests = [];
  const rejected = [];
  for (const reference of candidates) {
    let template;
    const capability = await checkTemplateCapability(reference, config, {
      requireVideo: true, onTemplate: (selected) => { template = selected; },
    });
    const reason = capability.available ? rejectionReason(template, snapshot) : capability.reason;
    if (reason) rejected.push({ template: reference, reason });
    else manifests.push(template.manifest);
  }

  // An angle the content does not hold is ignored: a how-to needs commands in the source.
  const applied = angle !== null && profile.kinds.includes(angle);
  const kinds = applied ? [angle, ...profile.kinds.filter((kind) => kind !== angle)] : profile.kinds;
  const ranked = rankTemplates({ sourceKey: snapshot.sourceKey, kinds, manifests, recent });
  return {
    snapshotId: snapshot.snapshotId,
    profile,
    profileSource,
    angle: angle === null ? null : { kind: angle, applied },
    recommended: ranked[0]?.template ?? null,
    candidates: ranked,
    rejected,
  };
}
