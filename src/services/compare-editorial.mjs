// A comparison of two repositories: its text, the part of it that fits a prompt, the writing rules, and
// the checks of a plan. The same file writes the text and reads it back.
import {
  documentedCode, howtoGuidance, isHowto, sceneCode, selectReadmeEvidence, stripShellPrompt,
} from './trending-editorial.mjs';

/** Starts the source key of every pair: `github-compare:<owner/repo>+<owner/repo>`. */
export const COMPARE_KEY_PREFIX = 'github-compare:';
const MAX_README_CHARS = 40_000;

const MARKER_LINE = /^=== REPOSITORY ([AB]): (\S+\/\S+) ===$/u;
const LIKE_MARKER = /^=== REPOSITORY [AB]:/u;
const SHARED_LINE = /^Shared topics: (.+)$/mu;
const CONTRAST_LINE = /^Contrast: .+$/gmu;
const SINCE = { daily: 'today', weekly: 'this week', monthly: 'this month' };

const codePoints = (text) => Array.from(text);
const number = (value) => value.toLocaleString('en-US');
const oneLine = (text) => String(text ?? '').replace(/\s+/gu, ' ').trim();

export const isComparison = (source) => source?.collector === 'github-compare' || source?.provenance?.collector === 'github-compare'
  || String(source?.sourceKey ?? '').startsWith(COMPARE_KEY_PREFIX);

// ---------------------------------------------------------------- text ----

const gainedBoth = ([a, b]) => `${a.displayName} gained ${number(a.starsGained)} stars ${SINCE[a.starsWindow]} and ${b.displayName} gained ${number(b.starsGained)}.`;

/** What each contrast code says, with the numbers of both sides. Side A always comes first. */
const CONTRAST_TEXT = {
  underdog: ([a, b]) => `${a.displayName} has ${number(a.stars)} stars and ${b.displayName} has ${number(b.stars)}; ${gainedBoth([a, b])}`,
  newcomer: ([a, b]) => `${a.displayName} is ${number(a.ageDays)} days old and ${b.displayName} is ${number(b.ageDays)} days old; ${gainedBoth([a, b])}`,
  close_race: gainedBoth,
  language: ([a, b]) => `${a.displayName} is written mainly in ${a.language} and ${b.displayName} in ${b.language}.`,
};

/** The first characters of a README up to a whole line, where no line can pass for the start of a side. */
function storedReadme(raw) {
  let text = raw;
  const points = codePoints(raw);
  if (points.length > MAX_README_CHARS) {
    const head = points.slice(0, MAX_README_CHARS).join('');
    const newline = head.lastIndexOf('\n');
    text = newline >= head.length / 2 ? head.slice(0, newline) : head;
  }
  text = text.trim().split('\n').map((line) => (LIKE_MARKER.test(line) ? ` ${line}` : line)).join('\n');
  return codePoints(text).slice(0, MAX_README_CHARS).join('');
}

function factLines(repo) {
  const gained = repo.starsGained === undefined ? '' : ` (+${number(repo.starsGained)} ${SINCE[repo.starsWindow]})`;
  return [
    repo.description && `Description: ${oneLine(repo.description)}`,
    repo.language && `Language: ${repo.language}`,
    `Stars: ${number(repo.stars)}${gained}`,
    repo.forks !== undefined && `Forks: ${number(repo.forks)}`,
    repo.license && `License: ${repo.license}`,
    `Created (UTC): ${repo.createdAt}`,
    repo.pushedAt && `Last push (UTC): ${repo.pushedAt}`,
  ].filter(Boolean);
}

/** `repos` holds side A and side B; each has the repository facts, `ageDays` and its `readme`. */
export function formatComparison({ repos, sharedTopics, contrasts }) {
  return [
    `# Repository comparison: ${repos[0].displayName} and ${repos[1].displayName}`,
    `Shared topics: ${sharedTopics.join(', ')}`,
    ...contrasts.map((code) => `Contrast: ${CONTRAST_TEXT[code](repos)}`),
    ...repos.flatMap((repo, index) => [
      '', `=== REPOSITORY ${'AB'[index]}: ${repo.displayName} ===`, ...factLines(repo), '', storedReadme(repo.readme),
    ]),
  ].join('\n').trim();
}

/** `{ header, sides: [{ name, facts, readme }] }` with side A first, or null when the text is not a comparison. */
export function parseComparison(text) {
  const lines = String(text ?? '').split('\n');
  const starts = [...lines.keys()].filter((index) => MARKER_LINE.test(lines[index]));
  if (starts.map((index) => lines[index].match(MARKER_LINE)[1]).join('') !== 'AB') return null;
  return {
    header: lines.slice(0, starts[0]).join('\n').trimEnd(),
    sides: starts.map((start, index) => {
      const block = lines.slice(start, starts[index + 1]);
      const blank = block.indexOf('');
      const end = blank < 0 ? block.length : blank;
      return { name: block[0].match(MARKER_LINE)[2], facts: block.slice(0, end).join('\n'), readme: block.slice(end + 1).join('\n').trimEnd() };
    }),
  };
}

const writeSides = (header, sides) => [header, ...sides.flatMap(({ facts, readme }) => [facts, readme])].join('\n\n').trimEnd();

/**
 * The part of a comparison that fits into `capacity` characters: the header and both fact blocks stay, and the
 * READMEs share the rest equally. What a short README leaves goes to the other one. Null when the text is not a
 * comparison or the facts alone do not fit. `sections` holds the kept README sections of each side.
 */
export function selectCompareEvidence(text, capacity) {
  const comparison = parseComparison(text);
  if (!comparison) return null;
  const { header, sides } = comparison;
  const total = codePoints(text).length;
  const sizes = sides.map(({ readme }) => codePoints(readme).length);
  // Everything fits, or the space that is left after the facts and the blank lines.
  const space = total <= capacity ? sizes[0] + sizes[1]
    : capacity - codePoints([header, ...sides.map(({ facts }) => facts)].join('\n\n')).length - 4;
  if (space < 0) return null;
  const half = Math.floor(space / 2);
  const shares = sizes.map((size, index) => (size <= half ? size : Math.max(half, space - sizes[1 - index])));
  const kept = sides.map(({ readme }, index) => selectReadmeEvidence(readme, shares[index]));
  const included = total <= capacity ? text
    : writeSides(header, sides.map(({ facts }, index) => ({ facts, readme: kept[index].included })));
  return { included, omitted: total - codePoints(included).length, sections: kept.map(({ sections }) => sections) };
}

// ------------------------------------------------------------- writing ----

/** The writing rules for a pair. `feedback` lists what the previous answer broke. */
export function compareGuidance(source, { feedback = '' } = {}) {
  const { header, sides } = parseComparison(source.text) ?? { header: '', sides: [] };
  const [a, b] = sides.length ? sides.map(({ name }) => name) : pairNames(source);
  const contrasts = header.match(CONTRAST_LINE) ?? [];
  const shared = header.match(SHARED_LINE)?.[1];
  return [
    `SO SÁNH HAI REPOSITORY. A là ${a}, B là ${b}.`,
    contrasts.length
      ? `1. Hai cảnh đầu nhắc tên cả hai repo. Mở đầu bằng điểm tương phản dưới đây, viết thành một câu hỏi hoặc một con số gây bất ngờ:\n${contrasts.join('\n')}`
      : `1. Hai cảnh đầu nhắc tên cả hai repo. Mở đầu bằng công việc mà cả hai cùng làm${shared ? ` (chủ đề chung: ${shared})` : ''}.`,
    '2. So sánh hai bên theo cùng tiêu chí: dùng để làm gì, cài đặt thế nào, điểm mạnh, giới hạn. Dữ kiện của bên nào chỉ lấy từ phần nguồn của bên đó. Mỗi repo được gọi tên trong ít nhất 2 cảnh thân. Lệnh và mã trong cảnh code phải chép nguyên văn từ nguồn.',
    '3. Không tuyên bố bên nào thắng chung cuộc. Cảnh cuối nói khi nào nên chọn A và khi nào nên chọn B, có tên cả hai repo.',
    '4. Số sao cho thấy mức độ được chú ý, không nói lên chất lượng.',
    '5. Ở mẫu có hai bên, A nằm bên trái và B nằm bên phải.',
    ...(feedback ? [`[SỬA BẢN TRƯỚC]\n${feedback}`] : []),
  ].join('\n');
}

/** The rules that depend on the source, for prompts outside the Trending contract; empty for most sources. */
export function sourceGuidance(source, { editorial = false, feedback } = {}) {
  if (isComparison(source)) return compareGuidance(source, { feedback });
  return isHowto(source) && !editorial ? howtoGuidance(source.text) : '';
}

// -------------------------------------------------------------- checks ----

const pairNames = (source) => parseComparison(source.text)?.sides.map(({ name }) => name)
  ?? String(source.sourceKey ?? '').slice(COMPARE_KEY_PREFIX.length).split('+');
const normalizeName = (text) => String(text).normalize('NFC').toLowerCase().replace(/[-_\s]+/gu, ' ');
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** A function that tells which sides, 0 and 1, a text names. */
function nameFinder(names) {
  const full = names.map(normalizeName);
  const bare = full.map((name) => name.slice(name.indexOf('/') + 1));
  const sideOf = new Map(full.map((name, side) => [name, side]));
  if (bare[0] !== bare[1]) bare.forEach((name, side) => sideOf.set(name, side));
  // The longest name first, so `foo-cli` does not count as `foo`.
  const options = [...sideOf.keys()].sort((a, b) => b.length - a.length).map(escapeRegex).join('|');
  const pattern = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${options})(?![\\p{L}\\p{M}\\p{N}])`, 'gu');
  return (text) => new Set(Array.from(normalizeName(text).matchAll(pattern), ([name]) => sideOf.get(name)));
}

// Fields of a scene that a viewer neither hears nor reads.
const HIDDEN_FIELDS = new Set(['id', 'role', 'pointIds', 'kind', 'page', 'tileId', 'focus', 'chibi', 'captions', 'transition', 'assetId']);

function sceneTexts(value) {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return (Array.isArray(value) ? value : Object.entries(value).filter(([key]) => !HIDDEN_FIELDS.has(key)).map(([, field]) => field))
    .flatMap(sceneTexts);
}

/** One Vietnamese line per broken rule of a plan that compares two repositories. */
export function comparePlanViolations(plan, source) {
  const scenes = plan?.scenes;
  if (!scenes?.length) return []; // a script without scenes has no order to check
  const names = pairNames(source);
  const find = nameFinder(names);
  const named = scenes.map((scene) => find(sceneTexts(scene).join(' | ')));
  const missing = (sets, minimum = 1) => names.filter((_, side) => sets.filter((set) => set.has(side)).length < minimum).join(' và ');
  const violations = [];
  const opening = missing(named.slice(0, 2));
  if (opening) violations.push(`Hai cảnh đầu chưa nhắc tên ${opening}. Luật: hai cảnh đầu nhắc tên cả hai repo.`);
  const body = missing(named.slice(1, -1), 2);
  if (body) violations.push(`Các cảnh thân nhắc tên ${body} chưa đủ. Luật: mỗi repo được gọi tên trong ít nhất 2 cảnh thân.`);
  const ending = missing(named.slice(-1));
  if (ending) violations.push(`Cảnh cuối chưa nhắc tên ${ending}. Luật: cảnh cuối nói khi nào nên chọn từng repo.`);
  const documented = documentedCode(source.text);
  const unknown = sceneCode(scenes).filter((line) => !documented.has(stripShellPrompt(line)));
  if (unknown.length) {
    violations.push(`Không tìm thấy trong nguồn: ${unknown.slice(0, 3).map((line) => `"${line.slice(0, 120)}"`).join(', ')}. Luật: chép nguyên văn từng dòng của cảnh code từ nguồn.`);
  }
  return violations;
}
