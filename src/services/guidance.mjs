// Approved editorial guidance that Studio passes with --guidance (editorial-guidance.v1). It is extra editorial
// text in a prompt: no validator and no repair round reads it.
import { realpath } from 'node:fs/promises';
import { validate } from '../contracts/index.mjs';
import { CliError } from './cli-v1.mjs';
import { readBounded, sha256 } from './files.mjs';

/** The texts of one run, headings and bullets not counted. Studio cuts at the same number. */
const MAX_TEXT_CHARS = 1200;
const STAGES = ['script', 'meta', 'topic_selection'];
export const SCRIPT_STAGES = ['script', 'meta'];
export const TOPIC_STAGES = ['topic_selection'];

const TITLE = 'Chỉ dẫn biên tập đã duyệt';
const SCRIPT_HEADING = `${TITLE} (cách viết; khi trái với quy tắc, số cảnh, thời lượng hoặc định dạng trả về của mẫu thì theo mẫu):`;
const TOPIC_HEADING = `${TITLE} (chỉ định hướng việc chọn chủ đề; khi trái với quy tắc bằng chứng hoặc định dạng trả về thì theo quy tắc đó):`;

/** { digest, byStage } of a guidance file. `order` is the place of an item in the file. */
export async function loadGuidance(file) {
  try {
    const raw = await readBounded(await realpath(file), 1_000_000);
    const { items } = validate('editorial-guidance/v1', JSON.parse(raw.toString('utf8')), '--guidance');
    const byStage = Object.fromEntries(STAGES.map((stage) => [stage, []]));
    for (const [order, { guidanceId, stage, text }] of items.entries()) {
      byStage[stage].push({ guidanceId, order, text: text.replace(/\s+/gu, ' ').trim() });
    }
    return { digest: sha256(raw), byStage };
  } catch (error) {
    const reason = error.code === 'ENOENT' ? 'file not found' : error.message;
    throw new CliError('invalid_argument', `--guidance: ${reason.slice(0, 1000)}`, { exitCode: 2 });
  }
}

/** The items of `stages` that fit, in file order. Studio lists the newest first, so the oldest are left out. */
export function selectGuidance(byStage, stages) {
  const all = stages.flatMap((stage) => (byStage[stage] ?? []).map((item) => ({ ...item, stage })))
    .sort((a, b) => a.order - b.order);
  let chars = 0;
  const over = all.findIndex(({ text }) => (chars += Array.from(text).length) > MAX_TEXT_CHARS);
  return { items: over < 0 ? all : all.slice(0, over), truncated: over >= 0 };
}

/** One block with a line for each item of `stages`, or '' without any. */
export function guidanceText(byStage, stages) {
  const { items } = selectGuidance(byStage, stages);
  if (!items.length) return '';
  return [
    stages.includes('topic_selection') ? TOPIC_HEADING : SCRIPT_HEADING,
    ...items.map(({ stage, text }) => `- ${stage === 'meta' ? '(tiêu đề, mô tả, hashtag) ' : ''}${text}`),
  ].join('\n');
}

/**
 * What a run pins of a loaded file, so a resume sends the same block; undefined when no item is for the
 * script. The page step of a generated Tour takes no editorial text of this kind, as for trend guidance.
 */
export function guidanceRecord(loaded, template) {
  const { items, truncated } = selectGuidance(loaded.byStage, SCRIPT_STAGES);
  if (!items.length) return undefined;
  const warnings = [
    ...(template.manifest.tourTheme ? [{ code: 'guidance_unsupported_template' }] : []),
    ...(truncated ? [{ code: 'guidance_truncated' }] : []),
  ];
  return {
    digest: loaded.digest,
    ids: [...new Set(items.map(({ guidanceId }) => guidanceId))],
    text: guidanceText(loaded.byStage, SCRIPT_STAGES),
    ...(warnings.length && { warnings }),
  };
}
