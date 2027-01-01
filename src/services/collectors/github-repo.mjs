// Repository facts that the Trending page does not show, read from the GitHub API and kept for a day.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWrite, json, readBounded, sha256 } from '../files.mjs';

const API_BASE_URL = 'https://api.github.com/repos';
export const MAX_API_REQUESTS = 20;
const FRESH_MS = 24 * 3_600_000;
const STALE_MS = 7 * 24 * 3_600_000;
const CACHE_FILE_LIMIT = 64_000;
/** Answers that say the repository is not there, so an older copy must not be used. */
const GONE = new Set([404, 410, 451]);

const isTime = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const textOrNull = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

function parseFacts(body) {
  const repo = JSON.parse(body);
  if (!isTime(repo?.created_at)) throw new Error('GitHub API answer has no creation time');
  const license = textOrNull(repo.license?.spdx_id);
  return {
    topics: (Array.isArray(repo.topics) ? repo.topics : []).filter((topic) => typeof topic === 'string').map((topic) => topic.toLowerCase()),
    license: license === 'NOASSERTION' ? null : license,
    createdAt: repo.created_at,
    pushedAt: isTime(repo.pushed_at) ? repo.pushed_at : null,
    archived: repo.archived === true,
  };
}

/** A cache file as `{ facts, age }`; null when it is missing, unreadable or from the future. */
async function readCache(path, now) {
  try {
    const { topics, license, createdAt, pushedAt, archived, fetchedAt } = JSON.parse((await readBounded(path, CACHE_FILE_LIMIT)).toString('utf8'));
    const age = now - Date.parse(fetchedAt);
    if (!(age >= 0) || !isTime(createdAt) || typeof archived !== 'boolean'
        || !Array.isArray(topics) || !topics.every((topic) => typeof topic === 'string')) return null;
    return { facts: { topics, license: textOrNull(license), createdAt, pushedAt: isTime(pushedAt) ? pushedAt : null, archived, fetchedAt }, age };
  } catch {
    return null;
  }
}

/**
 * Facts of `repos` ({ owner, repo, sourceKey }) as `{ facts: Map<sourceKey, RepoFacts>, warnings }`. A
 * repository without facts is missing from the map. After HTTP 403 or 429 only the cache is used.
 */
export async function repoFacts(repos, { cacheDir, readPageSafe, now, signal }) {
  const dir = join(cacheDir, 'github-repos');
  const facts = new Map();
  const warnings = [];
  let requests = 0;
  let limited = false;
  for (const { owner, repo, sourceKey } of repos) {
    signal?.throwIfAborted();
    const name = `${owner}/${repo}`.toLowerCase();
    const path = join(dir, `${sha256(name)}.json`);
    const cached = await readCache(path, now());
    if (cached && cached.age < FRESH_MS) {
      facts.set(sourceKey, { ...cached.facts, stale: false });
      continue;
    }
    let gone = false;
    if (!limited && requests < MAX_API_REQUESTS) {
      requests += 1;
      try {
        const page = await readPageSafe(`${API_BASE_URL}/${name}`, signal);
        const fresh = { ...parseFacts(page.body), fetchedAt: new Date(now()).toISOString() };
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await atomicWrite(path, json(fresh));
        facts.set(sourceKey, { ...fresh, stale: false });
        continue;
      } catch (error) {
        if (error?.sourceSecurity === true) throw error;
        signal?.throwIfAborted();
        limited = error?.statusCode === 403 || error?.statusCode === 429;
        gone = GONE.has(error?.statusCode);
        warnings.push(limited ? { code: 'github_rate_limited' } : { code: 'github_repo_unavailable', sourceKey });
      }
    }
    if (cached && !gone && cached.age <= STALE_MS) facts.set(sourceKey, { ...cached.facts, stale: true });
  }
  return { facts, warnings };
}
