import { CliError } from './cli-v1.mjs';
import { classifyCommands } from './content-profile.mjs';

export const TRENDING_MIN_SECONDS = 150;
export const TRENDING_LIMIT_SECONDS = 180;
const TARGET_SECONDS = 165;
const MIN_SCENES = 7;
/** The most scenes a template draws. Slide templates stop at the 12 slides that slideContentViolations accepts. */
export const maxScenes = (template) => (template?.manifest.promptFormat === 'legacy-slides' ? 12 : 14);
const words = (text) => text.trim().split(/\s+/u).filter(Boolean).length;
export const shellCommand = /^(?:(?:claude|copilot) plugin install|gemini skills install|npm (?:i|install|run)|npx|pnpm (?:add|install|run)|yarn (?:add|install)|uvx?|pipx? install|cargo (?:install|run)|git clone|docker (?:run|compose)|curl)\s+\S/u;
export const stripShellPrompt = (line) => line.trim().replace(/^\$\s+/u, '');
/**
 * A command without the comment after it. A line with quotes is left alone, because they can hold a `#`. The
 * search stops after 2,000 characters, because a long run of spaces would take too long.
 */
export const withoutShellComment = (line) => line.slice(0, 2000).match(/^([^"'#\x60]+?)\s+#(?:\s|$)/u)?.[1] ?? line;

export const trendingReadmeReady = (reader, text) => reader === 'github-readme' && words(text) >= 120;

export function supportsTrendingFrameLibrary({ manifest, frameLibrary }) {
  return Boolean(frameLibrary && !frameLibrary.playback && !frameLibrary.character
    && manifest.renderer?.composition === 'frame' && manifest.inputs.includes('url'));
}

export function supportsTrendingEditorial(template) {
  return template.manifest.githubTrendingEditorial === true || supportsTrendingFrameLibrary(template);
}

export function usesTrendingEditorial(source, template) {
  // A repository Tour follows the legacy repo-mode page and camera prompts instead of the slide editorial rules.
  return source.collector === 'github-trending' && supportsTrendingEditorial(template) && !template.manifest.repoMode;
}

export function assertTrendingSource(source, template, video = false) {
  if (source.collector !== 'github-trending') return;
  if (!template.manifest.inputs.includes(source.kind) || (video && !usesTrendingEditorial(source, template) && !template.manifest.repoMode)
      || template.manifest.id === 'editorial-chibi-vertical') {
    throw new CliError('invalid_arguments',
      'Chọn mẫu có hỗ trợ GitHub Trending, chẳng hạn repo-card, repo-tour, repo-frame hoặc mẫu thư viện Frame tương thích.', {
      exitCode: 2,
    });
  }
  if (usesTrendingEditorial(source, template) && !trendingReadmeReady(source.reader, source.text)) {
    throw new CliError('source_needs_review', 'README chưa đủ dữ kiện để viết video GitHub Trending dài từ 150 đến dưới 180 giây. Cần xem xét nguồn.', {
      exitCode: 3,
    });
  }
}

export const isHowto = (source) => source.angle === 'repo-howto';

const HOWTO_STEPS = 'Trình bày lần lượt: người xem có được gì khi làm xong, cần chuẩn bị gì trước, cách cài đặt, lần chạy đầu tiên, kết quả sẽ thấy, một lỗi hay gặp hoặc một giới hạn. '
  + 'Lệnh cài đặt phải xuất hiện trước lệnh chạy đầu tiên. Chép nguyên văn từng lệnh từ README. Phần nào README không nói tới thì bỏ qua, không tự thêm.';

const quotedCommands = (label, commands) => (commands.length ? [`${label}: ${JSON.stringify(commands)}`] : []);

/** The install guide for a template that does not use the Trending prompt. */
export function howtoGuidance(sourceText) {
  const { install, run } = classifyCommands(sourceText);
  return ['Dựng bài hướng dẫn cài đặt và chạy thử repo, mở đầu bằng đúng tên repository.', HOWTO_STEPS,
    ...quotedCommands('Lệnh cài đặt trong README', install.slice(0, 4)), ...quotedCommands('Lệnh chạy trong README', run.slice(0, 4)),
  ].join('\n');
}

const MAX_CODE_LINE = 120; // `lines` of a code scene in slide-plan.v1

/** Whether a code scene can show an install command of the README. One continued over several lines is shown line by line. */
export function hasShowableInstall(sourceText) {
  const documented = documentedCode(sourceText);
  return classifyCommands(sourceText).install.some((line) => line.length <= MAX_CODE_LINE || !documented.has(line));
}

function howtoPrompt(length, sourceText) {
  const documented = documentedCode(sourceText);
  const { install, run } = classifyCommands(sourceText);
  const usable = (commands) => commands.filter((line) => line.length <= MAX_CODE_LINE && documented.has(line)).slice(0, 4);
  return [
    `Dựng bài hướng dẫn cài đặt và chạy thử repo${length ? ` ${length}` : ''}, mở đầu bằng đúng tên repository.`,
    `${HOWTO_STEPS} Phải có cảnh workflow cho thấy các bước và cơ chế hoạt động.`,
    ...quotedCommands('Lệnh cài đặt để đưa vào cảnh code', usable(install)),
    ...quotedCommands('Lệnh chạy để đưa vào cảnh code', usable(run)),
  ];
}

/**
 * With `content` the number of scenes and the length come from the content block of the prompt instead.
 * `angle: 'repo-howto'` asks for an install guide instead of an introduction.
 */
export function trendingPrompt(tempo, feedback, sourceText = '', template, { content = false, angle } = {}) {
  const targetWords = Math.round(TARGET_SECONDS * 2.5 * tempo);
  const scenes = `${MIN_SCENES}–${maxScenes(template)} cảnh`;
  const pace = `Với tốc độ đọc đã chọn, bắt đầu khoảng ${targetWords} tiếng lời đọc (đếm theo khoảng trắng).`;
  const fix = feedback ? [`Sửa bản trước: ${feedback}`] : [];
  if (isHowto({ angle })) {
    const [opening, ...rest] = howtoPrompt(content ? '' : `dài 150 đến dưới 180 giây gồm ${scenes}`, sourceText);
    return [content ? opening : `${opening} ${pace}`, ...rest, ...fix].join('\n');
  }
  const commands = [...documentedCode(sourceText)].filter((line) => line.length <= 120 && shellCommand.test(line)).slice(0, 4);
  return [
    content ? 'Dựng bài giới thiệu repo, mở đầu bằng đúng tên repository.' : `Dựng bài giới thiệu repo 150 đến dưới 180 giây gồm ${scenes}. ${pace}`,
    'Dùng dữ kiện từ nhiều đoạn README. Phải có cảnh workflow giải thích cơ chế và một tình huống dùng cụ thể. Nếu README có lệnh cài hoặc chạy, chép nguyên văn vào cảnh code. Nêu hạn chế có căn cứ khi nguồn đề cập.',
    ...(commands.length ? [
      `Chọn ít nhất một lệnh sau cho cảnh cài đặt hoặc chạy thử. Chép nguyên văn, kể cả tên gói và đối số mẫu: ${JSON.stringify(commands)}`,
    ] : []),
    ...fix,
  ].join('\n');
}

export function readmeSections(text) {
  const sections = [];
  let section = [];
  let fence = '';
  for (const line of text.split('\n')) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/u)?.[1]?.[0];
    if (!fence && /^#{1,6}\s/u.test(line) && section.length) {
      sections.push(section.join('\n').trim());
      section = [];
    }
    section.push(line);
    if (marker) fence = fence === marker ? '' : (fence || marker);
  }
  sections.push(section.join('\n').trim());
  const nonempty = sections.filter(Boolean);
  return nonempty.length > 1 ? nonempty : text.split(/\n\s*\n/u).map((block) => block.trim()).filter(Boolean);
}

export function selectReadmeEvidence(text, capacity) {
  const points = Array.from(text);
  const sections = readmeSections(text);
  if (points.length <= capacity) return { included: text, omitted: 0, sections };
  const ranked = sections.map((body, index) => {
    const heading = body.split('\n', 1)[0];
    const important = /^#{1,6}\s.*(?:install|setup|quick.start|usage|example|demo|limit|feature|workflow|how it works|cài đặt|ví dụ|giới hạn)/iu;
    return { index, body, priority: Number(important.test(heading)) * 2 + Number(index === 0) };
  }).sort((a, b) => b.priority - a.priority || a.index - b.index);
  const selected = ranked.slice(0, Math.max(1, Math.floor(capacity / 200)));
  let remaining = capacity - (selected.length - 1) * 2;
  for (const [index, section] of selected.entries()) {
    const allotment = Math.floor(remaining / (selected.length - index));
    const chunk = Array.from(section.body).slice(0, allotment).join('');
    // Preserve complete lines when possible, especially commands inside code blocks.
    const newline = chunk.lastIndexOf('\n');
    section.excerpt = (chunk.length < section.body.length && newline >= chunk.length / 2
      ? chunk.slice(0, newline) : chunk).trimEnd();
    section.size = Array.from(section.excerpt).length;
    remaining -= section.size;
  }
  selected.sort((a, b) => a.index - b.index);
  return {
    included: selected.map(({ excerpt }) => excerpt).join('\n\n'),
    // The excerpts themselves: reading them back from `included` would trip over a code fence cut in half.
    sections: selected.map(({ excerpt }) => excerpt),
    omitted: points.length - selected.reduce((sum, { size }) => sum + size, 0),
  };
}

export class TrendingRevision extends Error {}

/** Every line and inline code of a source, as a scene may show it. */
export function documentedCode(text) {
  const literals = Array.from(text.matchAll(/(?<!\x60)\x60([^\x60\n]+)\x60(?!\x60)/gu), (match) => match[1]);
  const documented = new Set([...text.split('\n'), ...literals].map(stripShellPrompt));
  for (const line of [...documented]) {
    if (!shellCommand.test(line)) continue;
    documented.add(withoutShellComment(line));
  }
  return documented;
}

/** The lines of the code and terminal scenes of a plan. */
export const sceneCode = (scenes) => scenes.flatMap(({ layout }) => {
  if (layout?.kind === 'code') return layout.lines;
  if (layout?.kind === 'terminal') return [layout.command];
  return [];
});

/** Whether a plan shows how to run a repository before it shows how to install it, or without that. */
function runsBeforeInstall(scenes, sourceText) {
  const commands = classifyCommands(sourceText);
  const install = new Set(commands.install);
  const run = new Set(commands.run);
  // A command continued with a backslash is one command, as in the source.
  const lines = scenes.flatMap((scene) => sceneCode([scene]).join('\n').replace(/\\\n\s*/gu, ' ').split('\n'))
    .map((line) => withoutShellComment(stripShellPrompt(line.normalize('NFC'))));
  const first = lines.find((line) => install.has(line) || run.has(line));
  return first !== undefined && !install.has(first);
}

function frameDataCommands(data) {
  if (typeof data === 'string') return data.split('\n').map(stripShellPrompt).filter((line) => shellCommand.test(line));
  return data && typeof data === 'object' ? Object.values(data).flatMap(frameDataCommands) : [];
}

/** With `content` the fewest scenes follow the points of the plan, and the word count is not checked. */
export function validateTrendingPlan(plan, source, tempo, measuredRevision, template, { content = false } = {}) {
  const { scenes } = plan;
  const max = maxScenes(template);
  const min = content ? Math.max(3, plan.contentPoints?.length ?? 0) + 2 : MIN_SCENES;
  if (scenes.length < min || scenes.length > max) {
    throw new TrendingRevision(`Bản trước có ${scenes.length} cảnh. Hãy viết ${min}–${max} cảnh với các ý riêng biệt.`);
  }
  const repository = source.provenance.repo?.displayName
    ?? source.sourceKey.slice('github:'.length);
  if (scenes.some(({ layout }) => !layout)
      || scenes[0].layout.repository?.toLowerCase() !== repository.toLowerCase()
      || !scenes.some(({ layout }) => layout.kind === 'workflow')) {
    throw new TrendingRevision(`Mở đầu bằng đúng repo ${repository} và thêm cảnh workflow giải thích cơ chế.`);
  }
  const repo = source.provenance.repo;
  if (repo) {
    const layout = scenes[0].layout;
    layout.repository = repository;
    if (typeof repo.language === 'string' && repo.language.length <= 28) layout.language = repo.language;
    else delete layout.language;
    for (const key of ['stars', 'forks']) {
      if (Number.isSafeInteger(repo[key]) && repo[key] >= 0) layout[key] = repo[key];
      else delete layout[key];
    }
  }
  const sourceLines = documentedCode(source.text);
  const code = sceneCode(scenes);
  const isDocumentedCommand = (line) => {
    const command = stripShellPrompt(line);
    return shellCommand.test(command) && sourceLines.has(command);
  };
  const hasCommand = [...sourceLines].some((line) => line.length <= 120 && shellCommand.test(line));
  const embedded = template?.frameLibrary ? scenes.flatMap(({ data }) => frameDataCommands(data)) : [];
  if ((hasCommand && !code.some(isDocumentedCommand))
      || [...code, ...embedded].some((line) => !sourceLines.has(stripShellPrompt(line)))) {
    throw new TrendingRevision('Thêm cảnh cài đặt hoặc chạy thử và chép nguyên văn các dòng lệnh từ README.');
  }
  if (isHowto(source) && runsBeforeInstall(scenes, source.text)) {
    throw new TrendingRevision('Đưa lệnh cài đặt lên trước lệnh chạy đầu tiên.');
  }
  const chart = template?.manifest.id;
  const slideValues = scenes.flatMap(({ layout }) => layout.kind === 'stat' ? [layout.value]
    : layout.kind === 'chart' ? layout.items.map(({ value }) => value) : []);
  const frameValues = chart === 'frame-data-chart-nyt'
    ? scenes.flatMap(({ data }) => data.data.map(({ value }) => value))
    : chart === 'frame-nyt-graph' ? scenes.flatMap(({ data }) => [...data.values, ...data.rates]) : [];
  const chartValues = [...slideValues, ...frameValues];
  if (chartValues.length) {
    const available = new Set([repo?.stars, repo?.forks, repo?.starsGained]);
    for (const token of source.text.match(/-?\d+(?:[.,]\d+)*/gu) ?? []) {
      available.add(Number(token.replace(',', '.')));
      if (/^-?\d{1,3}(?:[.,]\d{3})+$/u.test(token)) available.add(Number(token.replace(/[.,]/gu, '')));
    }
    if (chartValues.some((value) => !available.has(value))) {
      throw new TrendingRevision('Chỉ điền số liệu biểu đồ đã có trong README hoặc thống kê repo. Nguồn thiếu số liệu cần được xem xét.');
    }
  }
  const narration = scenes.map(({ narration }) => narration.trim());
  if (new Set(narration.map((text) => text.toLowerCase())).size !== narration.length) {
    throw new TrendingRevision('Viết lời đọc riêng cho từng cảnh, mỗi cảnh giải thích một ý mới.');
  }
  const count = narration.reduce((sum, text) => sum + words(text), 0);
  const target = TARGET_SECONDS * 2.5 * tempo;
  if (!content && !measuredRevision && (count < target * 0.7 || count > target * 1.3)) {
    throw new TrendingRevision(`Bản trước có ${count} tiếng lời đọc. Viết khoảng ${Math.round(target)} tiếng, bám dữ kiện và tránh lặp ý.`);
  }
  return count;
}

export function durationInRange(seconds) {
  return seconds >= TRENDING_MIN_SECONDS && seconds < TRENDING_LIMIT_SECONDS;
}

export function reviseTrendingDuration(seconds, outroSeconds, count) {
  if (durationInRange(seconds)) return;
  const target = Math.round(count * (TARGET_SECONDS - outroSeconds) / (seconds - outroSeconds));
  throw new TrendingRevision(
    `Audio và outro đo được ${seconds.toFixed(1)} giây với ${count} tiếng. Sửa lời đọc về khoảng ${target} tiếng bằng cách ${seconds < TRENDING_MIN_SECONDS ? 'bổ sung dữ kiện hoặc giải thích ví dụ từ README' : 'bỏ ý trùng và rút gọn câu'}.`,
  );
}
