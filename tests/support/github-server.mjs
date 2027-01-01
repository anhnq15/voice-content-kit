// A fixture of the three GitHub hosts that the collectors read.

const words = (key, count) => Array.from({ length: count }, (_, index) => `${key}${index + 1}`).join(' ');
const daysBefore = (date, days) => new Date(date - days * 86_400_000).toISOString().replace('.000Z', 'Z');

/** A README of well over 120 words with four sections: what it is, install and first run, how it works, limits. */
export const readmeOf = (name, { commands = [`npm install -g ${name}`, `${name} init`] } = {}) => [
  `# ${name}`, `${name} reads scanned files and writes clean text for the whole team. ${words(`${name}intro`, 40)}.`,
  ...(commands.length ? ['## Install', ['```sh', ...commands, '```'].join('\n')] : []),
  '## How it works', `${name} splits every page into blocks and sorts them by position. ${words(`${name}step`, 40)}.`,
  '## Limits', `${name} needs at least eight gigabytes of memory for large files. ${words(`${name}limit`, 40)}.`,
].join('\n\n');

/**
 * `respond` for collectorProject. A repository is { name: 'owner/repo', topics, stars, gained, language, ageDays,
 * description, archived, readme }. `pages` maps `daily`, `weekly` or `monthly` to repositories; a page without an
 * entry is empty. `api(repo, count)` may return the answer of one API request instead of the facts.
 */
export function githubServer({ pages, date = Date.parse('2026-12-31T03:00:00Z'), api }) {
  const all = new Map(Object.values(pages).flat().map((repo) => [repo.name.toLowerCase(), repo]));
  let apiRequests = 0;
  const since = { daily: 'today', weekly: 'this week', monthly: 'this month' };
  return (url) => {
    if (url.hostname === 'github.com') {
      const window = url.searchParams.get('since');
      return { type: 'text/html', body: `<html><body>${(pages[window] ?? []).map((repo) => {
        const gained = repo.gained?.[window] ?? (typeof repo.gained === 'number' ? repo.gained : undefined);
        return `<article class="Box-row"><h2><a href="/${repo.name}">${repo.name}</a></h2><p>${repo.description ?? 'Reads files.'}</p>
          ${repo.language === null ? '' : `<span itemprop="programmingLanguage">${repo.language ?? 'Python'}</span>`}
          <a href="/${repo.name}/stargazers">${(repo.stars ?? 1000).toLocaleString('en-US')}</a> <a href="/${repo.name}/forks">${repo.forks ?? 12}</a>
          ${gained === undefined ? '' : `<span>${gained.toLocaleString('en-US')} stars ${since[window]}</span>`}</article>`;
      }).join('')}</body></html>` };
    }
    const [, first, second, third] = url.pathname.split('/');
    if (url.hostname === 'api.github.com') {
      const repo = all.get(`${second}/${third}`);
      return api?.(repo, ++apiRequests) || { body: JSON.stringify({
        topics: repo.topics ?? [], license: { spdx_id: 'MIT' }, archived: repo.archived ?? false,
        created_at: daysBefore(date, repo.ageDays ?? 400), pushed_at: daysBefore(date, 1),
      }) };
    }
    const repo = all.get(`${first}/${second}`);
    const readme = repo?.readme ?? readmeOf(second);
    return readme ? { type: 'text/plain', body: readme } : { status: 404 };
  };
}

export const hitsOf = (hits, host) => hits.filter(({ hostname }) => hostname === host).length;
