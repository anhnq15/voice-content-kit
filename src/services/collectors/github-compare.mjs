// Two Trending repositories that are worth comparing, as one snapshot. The pair is chosen by rules, without AI.
import { CliError } from '../cli-v1.mjs';
import { COMPARE_KEY_PREFIX, formatComparison } from '../compare-editorial.mjs';
import { trendingReadmeReady } from '../trending-editorial.mjs';
import { makeSnapshot, usedSourceCheck } from './common.mjs';
import { MAX_API_REQUESTS, repoFacts } from './github-repo.mjs';
import {
  assertWindowRead, fetchRepoReadme, normalizeGitHubTrendingInput, readTrendingWindow, repoProvenance,
} from './github-trending.mjs';

const DEFAULT_WINDOWS = ['weekly', 'daily'];
/** One API request each. */
const MAX_CANDIDATES = MAX_API_REQUESTS;
const MAX_PAIRS_TRIED = 5;
const DAY_MS = 86_400_000;

// Review the topic lists and the thresholds after four weeks of real pairs.
/** Topics that say nothing about the job of a repository. */
const IGNORED_TOPICS = new Set(['python', 'python3', 'typescript', 'javascript', 'rust', 'go', 'golang', 'java', 'nodejs',
  'hacktoberfest', 'open-source', 'opensource', 'awesome', 'awesome-list', 'self-hosted', 'cli', 'linux', 'macos', 'windows']);
/** Topics that fit too many repositories to make a pair without a contrast. */
const BROAD_TOPICS = new Set(['ai', 'llm', 'llms', 'llm-tools', 'generative-ai', 'agent', 'agents', 'ai-agent', 'ai-agents',
  'agentic-ai', 'agent-skill', 'agent-skills', 'ai-skills', 'claude-skills', 'skills', 'machine-learning', 'deep-learning', 'gpt',
  'chatgpt', 'openai', 'anthropic', 'claude', 'claude-code', 'codex', 'copilot', 'cursor', 'gemini', 'antigravity', 'langchain',
  'langgraph', 'mcp', 'rag', 'automation', 'security', 'cybersecurity', 'web', 'react']);
const UNDERDOG_STAR_RATIO = 5;
const NEWCOMER_MAX_DAYS = 180;
const ESTABLISHED_MIN_DAYS = 730;
const CLOSE_RACE = { minGained: 500, maxPercent: 115 };

const ascending = (a, b) => (a < b ? -1 : Number(a > b));

/** The contrast codes of two repositories. Only `underdog` and `newcomer` can help to make a pair. */
export function repoContrasts(a, b) {
  const codes = [];
  if (a.starsGained !== undefined && b.starsGained !== undefined && a.starsWindow === b.starsWindow) {
    const gainedMore = (x, y) => x.starsGained > y.starsGained;
    // A Trending row without a star count reads as 0.
    const underdog = (x, y) => x.stars > 0 && x.stars * UNDERDOG_STAR_RATIO <= y.stars && gainedMore(x, y);
    const newcomer = (x, y) => x.ageDays <= NEWCOMER_MAX_DAYS && y.ageDays >= ESTABLISHED_MIN_DAYS && gainedMore(x, y);
    const [low, high] = [a.starsGained, b.starsGained].sort((x, y) => x - y);
    if (underdog(a, b) || underdog(b, a)) codes.push('underdog');
    if (newcomer(a, b) || newcomer(b, a)) codes.push('newcomer');
    if (low >= CLOSE_RACE.minGained && high * 100 <= low * CLOSE_RACE.maxPercent) codes.push('close_race');
  }
  if (a.language && b.language && a.language.toLowerCase() !== b.language.toLowerCase()) codes.push('language');
  return codes;
}

/**
 * The pair of two repositories, or null when nothing makes them worth comparing. A repository has `owner`,
 * `repo`, `topics`, `stars`, `starsGained`, `starsWindow`, `ageDays` and `language`. Side A is the first of the key.
 */
export function comparePair(first, second) {
  const nameOf = ({ owner, repo }) => `${owner}/${repo}`.toLowerCase();
  const repos = [first, second].sort((x, y) => ascending(nameOf(x), nameOf(y)));
  const others = new Set(repos[1].topics.map((topic) => topic.toLowerCase()));
  const shared = [...new Set(repos[0].topics.map((topic) => topic.toLowerCase()))]
    .filter((topic) => others.has(topic) && !IGNORED_TOPICS.has(topic)).sort(ascending);
  const broad = shared.filter((topic) => BROAD_TOPICS.has(topic));
  const specific = shared.filter((topic) => !BROAD_TOPICS.has(topic));
  const contrasts = repoContrasts(...repos);
  const strong = contrasts.filter((code) => code === 'underdog' || code === 'newcomer').length;
  const pairReason = specific.length ? 'shared_topic' : broad.length >= 2 && strong ? 'contrast' : null;
  if (!pairReason) return null;
  return {
    sourceKey: `${COMPARE_KEY_PREFIX}${repos.map(nameOf).join('+')}`,
    repos,
    sharedTopics: [...specific, ...broad],
    pairReason,
    contrasts,
    pairScore: 10 * specific.length + broad.length + 5 * strong,
  };
}

/** All pairs of `repos`, which are in order of popularity, best first. */
export function rankPairs(repos) {
  return repos.flatMap((first, index) => repos.slice(index + 1).flatMap((second, offset) => {
    const pair = comparePair(first, second);
    return pair ? [{ ...pair, position: index + (index + 1 + offset) }] : [];
  })).sort((a, b) => b.pairScore - a.pairScore || a.position - b.position || ascending(a.sourceKey, b.sourceKey));
}

export function normalizeGitHubCompareInput(input = {}, config = {}) {
  if (input.limit !== undefined && input.limit !== 1) {
    throw new CliError('invalid_arguments', '--limit must be 1 for the github-compare collector', { exitCode: 2, retryable: false });
  }
  if (input.angle !== undefined || input.recentDays !== undefined) {
    throw new CliError('invalid_arguments', '--angle and --recent-days require --collector github-trending', { exitCode: 2, retryable: false });
  }
  // The language and windows of `source.githubTrending` are meant for introductions.
  return normalizeGitHubTrendingInput({
    ...input, limit: 1, windows: input.windows ?? DEFAULT_WINDOWS, language: input.language ?? null,
  }, config);
}

async function readCandidates(normalized, ctx) {
  const windows = [];
  const candidates = new Map();
  for (const spec of normalized.windows) {
    ctx.signal?.throwIfAborted();
    const { entry, candidates: rows } = await readTrendingWindow(spec, normalized, ctx);
    for (const row of rows) {
      if (candidates.has(row.sourceKey)) {
        entry.duplicatesSkipped += 1;
      } else {
        candidates.set(row.sourceKey, row);
        entry.newCandidatesAdded += 1;
      }
    }
    windows.push(entry);
  }
  assertWindowRead('github-compare', windows);
  return { windows, candidates: [...candidates.values()].slice(0, MAX_CANDIDATES) };
}

export async function collectGitHubCompare(input, ctx) {
  const { config, isReserved, now, check, buildExcerpt, snapshotsDir, writeVerifiedSnapshot, formatSnapshotItem } = ctx;
  const normalized = normalizeGitHubCompareInput(input, config);
  const isUsed = await usedSourceCheck({ ...normalized, collector: 'github-compare' }, { config, isReserved });

  const { windows, candidates } = await readCandidates(normalized, ctx);
  const { facts, warnings } = await repoFacts(candidates, { ...ctx, cacheDir: config.paths.cacheDir });
  const collectedMs = now();
  const pairs = rankPairs(candidates.flatMap((candidate) => {
    const known = facts.get(candidate.sourceKey);
    return known && !known.archived
      ? [{ ...candidate, ...known, ageDays: Math.max(0, Math.floor((collectedMs - Date.parse(known.createdAt)) / DAY_MS)) }] : [];
  }));

  const readmes = new Map();
  /** The README of a repository, read once; null when it is too short for a comparison. */
  const readmeOf = async (repo) => {
    if (!readmes.has(repo.sourceKey)) {
      const { readmeText, readmeUrl } = await fetchRepoReadme(repo, normalized, ctx);
      readmes.set(repo.sourceKey, readmeText && trendingReadmeReady('github-readme', readmeText) ? { readme: readmeText, readmeUrl } : null);
    }
    return readmes.get(repo.sourceKey);
  };

  const dropped = [];
  let tried = 0;
  for (const pair of pairs) {
    if (isUsed(pair.sourceKey)) {
      dropped.push({ reason: 'already_used', sourceKey: pair.sourceKey });
      continue;
    }
    if (tried === MAX_PAIRS_TRIED) break;
    tried += 1;
    const repos = [];
    for (const repo of pair.repos) {
      const readme = await readmeOf(repo);
      if (!readme) break;
      repos.push({ ...repo, ...readme });
    }
    const snapshot = repos.length === 2 && pairSnapshot({ ...pair, repos }, {
      fetchedAt: new Date(collectedMs).toISOString(), windows, warnings, buildExcerpt,
    });
    if (snapshot) check?.(snapshot);
    if (snapshot?.state !== 'ready') {
      dropped.push({ reason: 'readme_insufficient', sourceKey: pair.sourceKey });
      continue;
    }
    await writeVerifiedSnapshot(snapshotsDir, snapshot);
    return { collector: 'github-compare', items: [formatSnapshotItem(snapshot)], dropped, warnings };
  }

  const reason = tried ? 'readme_insufficient' : pairs.length ? 'all_pairs_used'
    : candidates.length >= 2 && facts.size < 2 ? 'repo_facts_unavailable' : 'no_pair';
  return {
    collector: 'github-compare',
    items: [],
    dropped,
    warnings,
    provenance: {
      collector: 'github-compare', candidates: candidates.length, pairs: pairs.length, shortfall: { requested: 1, ready: 0, reason },
    },
  };
}

function pairSnapshot({ sourceKey, repos, sharedTopics, pairScore, pairReason, contrasts }, { fetchedAt, windows, warnings, buildExcerpt }) {
  const snapshot = makeSnapshot({
    sourceKey,
    kind: 'text',
    state: 'ready',
    text: formatComparison({ repos, sharedTopics, contrasts }),
    fetchedAt,
    reader: 'github-readme',
    provenance: {
      collector: 'github-compare',
      title: `${repos[0].displayName} and ${repos[1].displayName}`,
      sharedTopics,
      pairScore,
      pairReason,
      contrasts,
      repos: repos.map((repo) => ({
        ...repoProvenance(repo), topics: repo.topics, license: repo.license, createdAt: repo.createdAt, pushedAt: repo.pushedAt,
        readmeUrl: repo.readmeUrl,
      })),
      citations: [
        ...repos.flatMap((repo) => [
          { url: repo.canonicalUrl, role: 'repo', title: repo.displayName, excerpt: buildExcerpt(repo.description || repo.readme) },
          { url: repo.readmeUrl, role: 'readme', excerpt: buildExcerpt(repo.readme) },
        ]),
        ...windows.filter(({ status }) => status === 'ok').map(({ finalUrl, window }) => ({ url: finalUrl, role: 'trending-feed', window })),
      ],
      windows,
      warnings,
      fallbackReason: null,
      reasonCode: null,
    },
  });
  return { ...snapshot, collector: 'github-compare' };
}
