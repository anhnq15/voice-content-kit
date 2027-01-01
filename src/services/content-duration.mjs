// `durationPolicy: content`: the length of a Short follows how many facts its source holds.
// Pure rules only; src/pipeline/generate.mjs runs the repair flow and keeps the run record.
import { countWords, evidenceOverlap, matchEvidence, normalizeEvidence, splitSentences } from './content-units.mjs';
import { CliError } from './cli-v1.mjs';
import { planWordCount } from './content-modes.mjs';
import { spokenSyllables } from './media/speech-length.mjs';
import { maxScenes } from './trending-editorial.mjs';

// Starting values; V29-H calibrates them after seven days of real runs.
const BASE_SECONDS = 12;
const SECONDS_PER_POINT = 13;
/** A word of plain prose is one spoken syllable. */
const SYLLABLES_PER_SECOND = 2.5;
export const MIN_POINTS = 3;
const MAX_POINTS = 10;
const TOPIC_POINTS = 6;
export const CONTENT_MIN_SECONDS = 45;
export const CONTENT_MAX_SECONDS = 180;
/** Fewest tiles of a generated Tour page: opening, three points, conclusion. */
export const CONTENT_MIN_TILES = MIN_POINTS + 2;
export const HEADLINE_MAX_WORDS = 9;
const BODY_MIN_WORDS = 18;
const CONCLUSION_MIN_WORDS = 12;
export const MAX_ESTIMATED_REPAIRS = 1;
export const MAX_DURATION_REPAIRS = 2;

const round2 = (value) => Math.round(value * 100) / 100;

/** Templates that cannot follow the source: ad packs, and fixed pages outside GitHub Trending. */
function followsContent(template, editorial) {
  if (template.manifest.outputSchema === 'ads-plan/v1' || template.frameAi?.adFilter) return false;
  const fixedPages = (template.tourPages && !template.manifest.tourTheme) || (template.framePack && !template.frameAi);
  return editorial || !fixedPages;
}

/** `units` is null for a topic. `episode` is the episode of a series plan. */
export function contentBudget({ template, source, units, episode, editorial = false }) {
  const limit = Math.min(maxScenes(template), template.tourTiles?.length || Infinity);
  const facts = episode ? Math.max(MIN_POINTS, episode.keyPoints?.length ?? 0)
    : source?.kind === 'topic' || units === null || units === undefined ? TOPIC_POINTS : units;
  return {
    applies: followsContent(template, editorial),
    minPoints: MIN_POINTS,
    maxPoints: Math.min(MAX_POINTS, facts, limit - 2),
    minScenes: MIN_POINTS + 2,
    maxScenes: limit,
  };
}

export const insufficientContentError = (sourceType, units) => new CliError('source_needs_review',
  `Nguồn chỉ có ${units} dữ kiện, cần ít nhất ${MIN_POINTS} để viết video dài theo nội dung. Hãy chọn nguồn dài hơn hoặc đặt durationPolicy là fixed.`,
  { exitCode: 3, retryable: false, details: { reasonCode: 'insufficient_content', sourceType, units } });

/** The record of a new run. An exempt template keeps only the maximum length. */
export const newDurationRecord = ({ sourceType, units, applies }) => ({
  policy: 'content', sourceType, units,
  maxPoints: null, points: null, coverage: null, evidence: sourceType === 'topic' || !applies ? 'unverified' : 'verified',
  targetSpeechSeconds: null, estimatedSpeechSeconds: null, speechSeconds: null, outroSeconds: null, totalSeconds: null,
  repairs: { estimated: 0, measured: 0, replans: 0 },
  ...(!applies && { outcome: 'not_applicable' }),
});

/** Seconds of narration, without the outro. */
export const speechTarget = (points) => BASE_SECONDS + SECONDS_PER_POINT * points;

export function speechBand(points, outroSeconds = 0) {
  const target = speechTarget(points);
  return {
    min: Math.max(0.75 * target, CONTENT_MIN_SECONDS - outroSeconds),
    max: Math.min(1.25 * target, CONTENT_MAX_SECONDS - outroSeconds),
  };
}
export const inSpeechBand = (seconds, points, outroSeconds = 0) => {
  const { min, max } = speechBand(points, outroSeconds);
  return seconds >= min && seconds <= max;
};

/** The hard gate of the whole video. An exempt template has only the maximum. */
export const contentDurationInRange = (seconds, { applies = true } = {}) => (
  Number.isFinite(seconds) && seconds <= CONTENT_MAX_SECONDS && (!applies || seconds >= CONTENT_MIN_SECONDS)
);

/** Seconds of narration, from the syllables the voice will read. */
export const estimateSpeech = (plan, tempo) => (plan?.scenes ?? [])
  .reduce((sum, { narration }) => sum + spokenSyllables(narration), 0) / (SYLLABLES_PER_SECOND * tempo);

/**
 * The AI counts words, so its targets stay in words. Before its first script a word is one syllable. After that,
 * `secondsPerWord` is what a word of its own last script took, measured or estimated, numbers included: a
 * script of the suggested size and the same style then passes the check that asked for it.
 */
export const plainSecondsPerWord = (tempo) => 1 / (SYLLABLES_PER_SECOND * tempo);
export const scriptSecondsPerWord = (plan, seconds) => seconds / Math.max(1, planWordCount(plan));
export const speechWords = (seconds, tempo, secondsPerWord = plainSecondsPerWord(tempo)) => Math.round(seconds / secondsPerWord);

// ---------------------------------------------------------- content rules ----

const quoted = (text) => (text.length > 80 ? `"${text.slice(0, 77)}..."` : `"${text}"`);

function pointIssues(points, { budget, window, sourceType, evidence, add }) {
  if (points.length < budget.minPoints || points.length > budget.maxPoints) {
    add(`Kịch bản có ${points.length} ý trong contentPoints. Luật: từ ${budget.minPoints} đến ${budget.maxPoints} ý.`);
  }
  const claims = new Map();
  const ids = new Set();
  const matched = [];
  for (const { id, claim, evidence: quote } of points) {
    if (ids.has(id)) add(`Ý ${id}: trùng id với một ý khác.`);
    ids.add(id);
    const key = normalizeEvidence(claim);
    if (claims.has(key)) add(`Ý ${id}: lặp lại nội dung của ý ${claims.get(key)}. Luật: mỗi ý nói một điều khác nhau.`);
    else claims.set(key, id);
    if (evidence === 'unverified') continue;
    const match = quote ? matchEvidence(quote, window ?? '', { sourceType }) : 'missing';
    if (match === 'missing') add(`Ý ${id}: thiếu evidence chép từ văn bản nguồn.`);
    else if (match === 'too_short') add(`Ý ${id}: evidence ${quoted(quote)} quá ngắn. Luật: chép nguyên văn ít nhất 6 từ liền nhau.`);
    else if (match === 'not_found') add(`Ý ${id}: không tìm thấy evidence ${quoted(quote)} trong văn bản nguồn đã gửi. Chép nguyên văn, giữ ngôn ngữ gốc.`);
    else {
      const other = matched.find((entry) => evidenceOverlap(entry.match, match, window) > 0.5);
      if (other) add(`Ý ${id}: evidence trùng hơn một nửa với evidence của ý ${other.id}. Luật: mỗi ý dựa vào một đoạn riêng.`);
      matched.push({ id, match });
    }
  }
  return ids;
}

/**
 * Every broken rule as { message, soft }. A soft rule is one the story review of AI Frame can still
 * fix: word minimum, sentence count and repeated sentences.
 *   headline   text of the opening headline; undefined skips the check, null means a required one is missing
 *   firstTile  ID of the first tile of a generated Tour page
 */
export function contentPlanIssues(plan, {
  budget, window, sourceType, evidence = sourceType === 'topic' ? 'unverified' : 'verified',
  headline = plan?.scenes?.[0]?.layout?.heading, firstTile,
}) {
  const issues = [];
  const add = (message, soft = false) => issues.push({ message, soft });
  const scenes = plan?.scenes ?? [];
  const points = plan?.contentPoints ?? [];
  const first = scenes[0];
  const last = scenes.at(-1);
  if (!first) return [{ message: 'Kịch bản không có cảnh nào.', soft: false }];

  // Opening
  if (first.role !== 'hook') add(`Cảnh ${first.id}: cảnh mở đầu phải có role hook.`);
  const opening = splitSentences(first.narration).length;
  if (opening > 2) add(`Cảnh ${first.id}: lời mở đầu có ${opening} câu. Luật: tối đa 2 câu.`, true);
  if (headline === null) add(`Cảnh ${first.id}: thiếu tiêu đề mở đầu trong hookVariants.`);
  else if (headline && countWords(headline) > HEADLINE_MAX_WORDS) {
    add(`Cảnh ${first.id}: tiêu đề mở đầu ${quoted(headline)} có ${countWords(headline)} từ. Luật: tối đa ${HEADLINE_MAX_WORDS} từ.`);
  }
  if (firstTile && first.tileId !== firstTile) add(`Cảnh ${first.id}: cảnh mở đầu phải chiếu tile đầu tiên (${firstTile}).`);

  // Structure
  const minimum = Math.max(budget.minPoints, points.length) + 2;
  if (scenes.length < minimum || scenes.length > budget.maxScenes) {
    add(`Kịch bản có ${scenes.length} cảnh cho ${points.length} ý. Luật: từ ${minimum} đến ${budget.maxScenes} cảnh (số ý cộng 2 trở lên).`);
  }
  if (!['takeaway', 'cta'].includes(last.role)) add(`Cảnh ${last.id}: cảnh cuối phải có role takeaway hoặc cta.`);
  for (const scene of scenes.slice(1)) {
    if (scene.role === 'hook') add(`Cảnh ${scene.id}: chỉ cảnh đầu tiên được có role hook.`);
  }

  // Evidence and padding
  const body = scenes.slice(1, -1);
  if (!points.length) add('Kịch bản thiếu contentPoints: liệt kê các ý lấy từ nguồn và gắn pointIds cho từng cảnh thân.');
  else {
    const ids = pointIssues(points, { budget, window, sourceType, evidence, add });
    for (const scene of body) {
      const unknown = (scene.pointIds ?? []).filter((id) => !ids.has(id));
      if (!scene.pointIds?.length) add(`Cảnh ${scene.id}: thiếu pointIds. Luật: mỗi cảnh thân trình bày ít nhất một ý.`);
      else if (unknown.length) add(`Cảnh ${scene.id}: pointIds nhắc tới ý không tồn tại (${unknown.join(', ')}).`);
    }
    const used = new Set(body.flatMap(({ pointIds }) => pointIds ?? []));
    for (const id of ids) if (!used.has(id)) add(`Ý ${id}: không có cảnh thân nào trình bày ý này.`);
  }
  const spoken = new Map();
  for (const scene of scenes) {
    for (const sentence of splitSentences(scene.narration)) {
      const key = normalizeEvidence(sentence).replace(/[\p{P}\s]+$/u, '');
      if (countWords(key) < 4) continue;
      if (spoken.has(key)) add(`Cảnh ${scene.id}: câu ${quoted(sentence)} lặp lại câu ở cảnh ${spoken.get(key)}.`, true);
      else spoken.set(key, scene.id);
    }
  }

  // Not cut short
  for (const scene of body) {
    const words = countWords(scene.narration);
    if (words < BODY_MIN_WORDS) add(`Cảnh ${scene.id}: lời đọc có ${words} từ. Luật: cảnh thân có ít nhất ${BODY_MIN_WORDS} từ.`, true);
  }
  if (scenes.length > 1 && countWords(last.narration) < CONCLUSION_MIN_WORDS) {
    add(`Cảnh ${last.id}: lời kết có ${countWords(last.narration)} từ. Luật: ít nhất ${CONCLUSION_MIN_WORDS} từ.`, true);
  }
  return issues;
}

/** One Vietnamese line per broken rule, naming the scene or the point. */
export const contentPlanViolations = (plan, options) => contentPlanIssues(plan, options).map(({ message }) => message);

/** What the run record says about a plan. */
export function planSummary(plan, { budget, tempo }) {
  const points = plan.contentPoints?.length ?? 0;
  return {
    maxPoints: budget.maxPoints,
    points,
    coverage: round2(points / budget.maxPoints),
    targetSpeechSeconds: speechTarget(points),
    estimatedSpeechSeconds: round2(estimateSpeech(plan, tempo)),
  };
}

export const measurementRecord = ({ seconds, outroSeconds }) => ({
  speechSeconds: round2(seconds - outroSeconds), outroSeconds: round2(outroSeconds), totalSeconds: round2(seconds),
});

/** The record of a draft a person edited: its points and estimate are new, nothing is measured or checked. */
export function editedDurationRecord(parent, plan, tempo) {
  const points = plan.contentPoints?.length ?? null;
  return {
    ...newDurationRecord({ sourceType: parent.sourceType, units: parent.units, applies: parent.outcome !== 'not_applicable' }),
    evidence: 'unverified',
    maxPoints: parent.maxPoints,
    estimatedSpeechSeconds: round2(estimateSpeech(plan, tempo)),
    ...(points && { points, targetSpeechSeconds: speechTarget(points), coverage: parent.maxPoints ? round2(points / parent.maxPoints) : null }),
    outcome: parent.outcome === 'not_applicable' ? 'not_applicable' : 'not_measured',
  };
}

/** The record after a render measured the video. A plan without points has no target to compare with. */
export function renderedDurationRecord(record, measured) {
  const { points } = record;
  const speech = measured.seconds - measured.outroSeconds;
  return {
    ...record, ...measurementRecord(measured),
    ...(record.outcome !== 'not_applicable' && points && {
      outcome: inSpeechBand(speech, points, measured.outroSeconds) ? 'on_target' : 'accepted_off_target',
    }),
  };
}

// ---------------------------------------------------------------- prompts ----

const SCENE_LIST = { slides: 'slides', scenes: 'scenes', 'tour-camera': 'segments', 'frame-plan': 'frames' };

/**
 * The length and content block of one prompt. Phases: `slides`, `scenes`, `tour-page`, `tour-camera`,
 * `frame-plan`, and `frame-story` (which needs `points`, the number of points of the plan under review).
 */
export function contentDurationGuidance({ phase, budget, tempo, sourceType, feedback = '', points, secondsPerWord }) {
  const { minPoints, maxPoints, maxScenes: sceneLimit } = budget;
  const words = (count) => speechWords(speechTarget(count), tempo, secondsPerWord);
  const fix = feedback ? [`[SỬA BẢN TRƯỚC]\n${feedback}`] : [];
  const range = minPoints === maxPoints ? `đúng ${minPoints}` : `từ ${minPoints} đến ${maxPoints}`;
  const title = 'THỜI LƯỢNG THEO NỘI DUNG. Khối này thay cho mọi con số về số slide, tile, frame, cảnh, số từ và số giây ở các phần khác của yêu cầu.';
  const lengths = `Tổng lời đọc: ${minPoints} ý khoảng ${words(minPoints)} tiếng${maxPoints > minPoints ? `, ${maxPoints} ý khoảng ${words(maxPoints)} tiếng` : ''}`
    + ` (12 giây cho mở và kết, 13 giây cho mỗi ý, tốc độ đọc ${tempo}).`
    + ' Số, phiên bản và mã như CVE đọc dài hơn một tiếng, nên lời đọc có nhiều số cần ít tiếng hơn.';
  const honest = 'Lấy đủ các ý riêng biệt mà nguồn có. Không thêm ý ngoài nguồn, không lặp ý cũ để kéo dài.';

  if (phase === 'tour-page') {
    return [title,
      `Trang có từ ${budget.minScenes} đến ${maxPoints + 2} tile: một tile mở đầu, mỗi ý của nguồn một tile, một tile kết. Mỗi tile chỉ trình bày một ý.`,
      `Chọn ${range} ý. ${honest}`, lengths,
      `Tiêu đề (h1–h3) của tile đầu tiên có tối đa ${HEADLINE_MAX_WORDS} từ.`, ...fix].join('\n');
  }
  if (phase === 'frame-story') {
    return [title,
      `Kịch bản có ${points} ý. Tổng lời đọc sau khi sửa khoảng ${words(points)} tiếng. Giữ nguyên các ý, dữ kiện và vai trò của từng frame.`,
      `Frame đầu có tối đa 2 câu. Mỗi frame thân có ít nhất ${BODY_MIN_WORDS} từ, frame cuối ít nhất ${CONCLUSION_MIN_WORDS} từ. Không lặp lại nguyên câu giữa các frame.`,
      ...fix].join('\n');
  }

  const list = SCENE_LIST[phase];
  const topic = sourceType === 'topic';
  const shape = { id: 'p1', claim: 'ý chính bằng tiếng Việt, tối đa 200 ký tự', ...(!topic && { evidence: 'đoạn chép nguyên văn từ nguồn, tối đa 600 ký tự' }) };
  return [title,
    `Chọn ${range} ý. ${honest}`,
    `Số phần tử của ${list} bằng số ý cộng 2 trở lên, tối đa ${sceneLimit}: một cảnh mở đầu, ít nhất một cảnh thân cho mỗi ý, một cảnh kết.`,
    lengths,
    `Thêm trường "contentPoints" ở cấp ngoài cùng của JSON: [${JSON.stringify(shape)}, …] với id từ p1 đến p${maxPoints}.`,
    topic ? 'Nguồn chỉ là một chủ đề nên không ghi evidence.'
      : 'evidence phải chép đúng từng chữ từ phần văn bản nguồn, giữ ngôn ngữ gốc, liền một đoạn và dài ít nhất 6 từ. Không lấy từ hướng dẫn, ví dụ hay thông tin nguồn nằm ngoài văn bản. Hai ý không dùng chung một đoạn.'
        + (sourceType === 'cve' ? ' Với dòng ngắn như "Severity: HIGH / CVSS 8.8", chép trọn cả dòng.' : ''),
    `Mỗi cảnh thân trong ${list} có "pointIds" gồm 1–3 id, ví dụ ["p1"]. Ý nào cũng phải có cảnh thân trình bày.`,
    `"role" của cảnh đầu là "hook", của cảnh cuối là ${phase === 'frame-plan' ? '"takeaway"' : '"takeaway" hoặc "cta"'}. Cảnh thân dùng context, problem, mechanism, evidence hoặc example.`,
    `Cảnh mở đầu có 1–2 câu, tiêu đề tối đa ${HEADLINE_MAX_WORDS} từ${phase === 'tour-camera' ? ', và chiếu tile đầu tiên' : ''}. Mỗi cảnh thân đọc ít nhất ${BODY_MIN_WORDS} từ, cảnh kết ít nhất ${CONCLUSION_MIN_WORDS} từ. Không lặp lại nguyên câu giữa các cảnh.`,
    ...fix].join('\n');
}

/** Feedback of a duration repair. `facts` are the facts of the source that no point cites yet. */
export function contentDurationFeedback({ kind, speechSeconds, points, maxPoints, words, tempo, outroSeconds = 0, facts = [] }) {
  const target = speechTarget(points);
  const { min, max } = speechBand(points, outroSeconds);
  const short = speechSeconds < target;
  const secondsPerWord = Math.max(1, speechSeconds) / Math.max(1, words);
  const suggested = speechWords(target, tempo, secondsPerWord);
  const unused = Math.max(0, maxPoints - points);
  const lines = [
    `Lời đọc bản trước ${kind === 'measured' ? 'đo được' : 'ước tính'} ${speechSeconds.toFixed(1)} giây với ${words} tiếng cho ${points} ý. `
      + `${points} ý cần khoảng ${target} giây (từ ${min.toFixed(1)} đến ${max.toFixed(1)} giây), tức khoảng ${suggested} tiếng.`,
  ];
  if (!short) lines.push('Bản trước quá dài. Hãy viết ngắn hơn: bỏ phần diễn giải lặp và rút gọn câu, giữ các ý chính.');
  else if (unused) {
    lines.push(`Bản trước quá ngắn. Nguồn còn ${unused} dữ kiện chưa dùng: thêm ý từ các dữ kiện này (mỗi ý thêm khoảng ${speechWords(SECONDS_PER_POINT, tempo, secondsPerWord)} tiếng), hoặc giải thích kỹ hơn các ý đang có.`);
    lines.push(...facts.slice(0, unused).map((fact) => `- ${fact.replace(/\s+/gu, ' ').trim().slice(0, 200)}`));
  } else lines.push('Bản trước quá ngắn. Hãy giải thích kỹ hơn từng ý bằng chi tiết có trong nguồn, không thêm ý ngoài nguồn và không lặp câu.');
  return lines.join('\n');
}
