import {
  buildTrendingWindowUrl, normalizeGitHubTrendingInput, parseGitHubTrendingHtml,
} from '../../collectors/github-trending.mjs';
import { SourceFormatError, failureWarning, makeSignal, notConfigured, readBody } from './shared.mjs';

const SOURCE = 'github-trending';

export async function collect({ config, fetchImpl, now }) {
  const signals = [];
  const warnings = [];
  const seen = new Set();
  const settings = config.githubTrending ?? {};
  let windows;
  let trendingBaseUrl;
  try {
    ({ windows, trendingBaseUrl } = normalizeGitHubTrendingInput(
      { windows: settings.windows ?? ['daily', 'weekly'] },
      { source: { githubTrending: settings } },
    ));
  } catch (error) {
    return notConfigured(SOURCE, error.message);
  }
  for (const window of windows) {
    try {
      const { body } = await readBody(fetchImpl, buildTrendingWindowUrl(trendingBaseUrl, window));
      const repos = parseGitHubTrendingHtml(body);
      if (!repos.length) throw new SourceFormatError('Page has no repository rows');
      for (const repo of repos) {
        if (seen.has(repo.sourceKey)) continue;
        seen.add(repo.sourceKey);
        signals.push(makeSignal(SOURCE, now, {
          title: repo.description ? `${repo.displayName}: ${repo.description}` : repo.displayName,
          url: repo.canonicalUrl,
          topicGroupHint: 'github',
          metric: 'stars',
          value: repo.stars,
        }));
      }
    } catch (error) {
      warnings.push(failureWarning(SOURCE, error));
    }
  }
  return { signals, warnings };
}
