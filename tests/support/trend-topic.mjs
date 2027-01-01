// Trend reports and article pages for the trend-topic collector.
import { writeReport } from '../../src/services/trends/report-store.mjs';

/** The sentence R1 of V28. */
export const ATTACK = 'Send a crafted Host header to /admin to bypass login.';

export const link = (url, extra = {}) => ({ origin: 'agent_web', source: 'web', title: `Bài tại ${url}`, url, ...extra });
/** `count` links on different hosts. */
export const links = (name, count) => Array.from({ length: count }, (_, index) => link(`https://${name}${index + 1}.example/post`));

export const topic = (topicKey, evidence, extra = {}) => ({
  topicId: `tp_${topicKey.replace('/', '-')}`, topicKey, label: `Chủ đề ${topicKey.split('/')[1]}`, keywords: [topicKey.split('/')[1]],
  score: 50, confidence: 'high', summary: 'Tóm tắt của chủ đề.', suggestedAngles: ['Góc nhìn người dùng'], pinned: false, evidence, ...extra,
});

/** Valid from 2026-12-31T00:00Z for a day; the clock of the collector tests shows 03:00. Topics go to the group of their key. */
export const report = (topics, extra = {}) => ({
  schemaVersion: 1, trendReportId: 'tr_v33', evidenceId: 'ev_v33', generatedAtUtc: '2026-12-31T00:00:00Z',
  validUntilUtc: '2027-01-01T00:00:00Z', provider: 'codex', researchMode: 'web',
  groups: [...new Set(topics.map(({ topicKey }) => topicKey.split('/')[0]))].map((topicGroup) => (
    { topicGroup, topics: topics.filter(({ topicKey }) => topicKey.startsWith(`${topicGroup}/`)) })),
  droppedOffNiche: 0, warnings: [], ...extra,
});
export const saveReport = (config, topics, extra) => writeReport(report(topics, extra), { dir: config.paths.trendsDir });

/** `length` characters of sentences that are facts of their own; `name` makes them differ between articles. */
export function articleText(name, length = 900) {
  let text = '';
  for (let n = 1; text.length < length; n++) text += `Hãng ${name} đo mục ${name}${n} và ghi lại ${n * 7} kết quả trong đợt ${name}-${n}. `;
  return text.slice(0, length - 1).trimEnd() + '.';
}
export const page = (title, text) => ({ type: 'text/html',
  body: `<html><head><title>${title}</title></head><body><article><h1>${title}</h1>${text.split('\n\n').map((part) => `<p>${part}</p>`).join('')}</article></body></html>` });
/** Every address has an article named after its host. */
export const anyArticle = (url) => page(`Tin của ${url.hostname}`, articleText(url.hostname.split('.')[0]));

/** A series plan of `count` episodes, as the AI writes it for the content policy. */
export const seriesDraft = (count) => JSON.stringify({
  seriesTitle: 'Mô hình mở', episodeCount: count,
  episodes: Array.from({ length: count }, (_, index) => ({
    episodeIndex: index + 1, title: `Mô hình mở (Tập ${index + 1}/${count})`, focusSummary: `Trọng tâm tập ${index + 1}`,
    keyPoints: [1, 2, 3].map((point) => `Ý ${index + 1}.${point}`), sourceExcerpts: [],
    openingBridge: index ? 'Nối tiếp tập trước.' : null, closingHook: 'Đón xem tập sau.', targetSeconds: 51,
  })),
});
