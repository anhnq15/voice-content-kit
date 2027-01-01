import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { validate } from '../contracts/index.mjs';
import { CliError } from './cli-v1.mjs';
import { atomicWrite, json, readBounded } from './files.mjs';
import { CONTENT_MAX_SECONDS, CONTENT_MIN_SECONDS } from './content-duration.mjs';
import { SHORT_MAX_SECONDS, SHORT_MIN_SECONDS, SHORT_TARGET_SECONDS } from './content-modes.mjs';

export const SERIES_ID_RE = /^ser_[A-Za-z0-9_-]{4,64}$/;
export const EPISODE_FINAL_MIN_SECONDS = 60;

export function assertSeriesId(seriesId) {
  if (typeof seriesId !== 'string' || !SERIES_ID_RE.test(seriesId)) {
    throw new CliError('invalid_arguments', `Invalid seriesId: ${seriesId}`, {
      exitCode: 2,
      retryable: false,
    });
  }
  return seriesId;
}

export function episodeScopeKey(seriesId, episodeIndex) {
  return `series:${assertSeriesId(seriesId)}:ep${episodeIndex}`;
}

export function validateSeriesPlan(plan) {
  try {
    validate('series-plan/v1', plan, 'series-plan/v1');
  } catch (error) {
    throw new CliError('series_plan_invalid', error.message, {
      exitCode: 4,
      retryable: false,
    });
  }
  if (plan.episodeCount > plan.maxEpisodes) {
    throw new CliError('series_plan_invalid', `episodeCount (${plan.episodeCount}) exceeds maxEpisodes (${plan.maxEpisodes})`, {
      exitCode: 4,
      retryable: false,
    });
  }
  if (plan.episodes.length !== plan.episodeCount) {
    throw new CliError('series_plan_invalid', `episodes.length (${plan.episodes.length}) does not match episodeCount (${plan.episodeCount})`, {
      exitCode: 4,
      retryable: false,
    });
  }
  const seen = new Set();
  for (let i = 0; i < plan.episodes.length; i++) {
    const ep = plan.episodes[i];
    const expected = i + 1;
    if (seen.has(ep.episodeIndex) || ep.episodeIndex !== expected) {
      throw new CliError('series_plan_invalid', `episodes[${i}].episodeIndex must be sequential (${expected}), got ${ep.episodeIndex}`, {
        exitCode: 4,
        retryable: false,
      });
    }
    seen.add(ep.episodeIndex);
    if (i === 0 && ep.openingBridge !== null) {
      throw new CliError('series_plan_invalid', 'Episode 1 openingBridge must be null', {
        exitCode: 4,
        retryable: false,
      });
    }
  }
  return plan;
}

export function seriesPlanPath(seriesDir, seriesId) {
  return join(seriesDir, assertSeriesId(seriesId), 'plan.json');
}

export async function writeSeriesPlan(seriesDir, plan) {
  const valid = validateSeriesPlan(plan);
  const dir = join(seriesDir, valid.seriesId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'plan.json');
  await atomicWrite(file, json(valid), { mode: 0o600 });
  return file;
}

export async function readSeriesPlan(seriesDir, seriesId) {
  const file = seriesPlanPath(seriesDir, seriesId);
  let raw;
  try {
    raw = (await readBounded(file, 2_000_000)).toString('utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new CliError('series_not_found', `Series plan not found: ${seriesId}`, {
        exitCode: 3,
        retryable: false,
      });
    }
    throw error;
  }
  return validateSeriesPlan(JSON.parse(raw));
}

/** With `content` every episode, the last one too, has the range of a Short that follows its source. */
export function episodeDurationBounds({ episodeIndex, episodeTotal }, policy = 'fixed') {
  if (policy === 'content') return { minSeconds: CONTENT_MIN_SECONDS, maxSeconds: CONTENT_MAX_SECONDS };
  const isFinal = episodeIndex >= episodeTotal;
  return {
    minSeconds: isFinal ? EPISODE_FINAL_MIN_SECONDS : SHORT_MIN_SECONDS,
    maxSeconds: SHORT_MAX_SECONDS,
  };
}

export function episodeDurationInRange(seconds, { episodeIndex, episodeTotal }) {
  if (!Number.isFinite(seconds)) return false;
  const { minSeconds, maxSeconds } = episodeDurationBounds({ episodeIndex, episodeTotal });
  return seconds >= minSeconds && seconds <= maxSeconds;
}

export function episodeDurationFeedback(seconds, outroSeconds, words, { episodeIndex, episodeTotal }) {
  const { minSeconds, maxSeconds } = episodeDurationBounds({ episodeIndex, episodeTotal });
  const target = Math.min(maxSeconds - 15, Math.max(minSeconds + 15, SHORT_TARGET_SECONDS));
  const speechSeconds = Math.max(1, seconds - outroSeconds);
  const targetSpeech = Math.max(30, target - outroSeconds);
  const suggestedWords = Math.max(90, Math.round((words || 280) * targetSpeech / speechSeconds));
  const direction = seconds < minSeconds
    ? 'quá ngắn — hãy bổ sung phân tích, ví dụ hoặc dữ kiện của tập này'
    : 'quá dài — hãy bỏ ý lặp, giữ đúng phạm vi tập này và rút gọn câu';
  return `Tập ${episodeIndex}/${episodeTotal} đo được ${seconds.toFixed(1)} giây (yêu cầu từ ${minSeconds} đến ${maxSeconds} giây). `
    + `Bản trước có khoảng ${words} tiếng lời đọc, ${direction} về khoảng ${suggestedWords} tiếng.`;
}

/** With `content` the block describes the episode only; contentDurationGuidance gives its length. */
export function episodePromptGuidance(plan, episode, { tempo = 1.3, phase = 'script', feedback = '', content = false } = {}) {
  const { minSeconds, maxSeconds } = episodeDurationBounds({
    episodeIndex: episode.episodeIndex,
    episodeTotal: plan.episodeCount,
  });
  const targetSeconds = Math.min(maxSeconds - 10, Math.max(minSeconds, episode.targetSeconds ?? SHORT_TARGET_SECONDS));
  const targetWords = Math.round(targetSeconds * 2.5 * tempo);
  const lines = [
    content ? `CHẾ ĐỘ SHORT DÀI TẬP — TẬP ${episode.episodeIndex}/${plan.episodeCount}.` : phase === 'tour-page'
      ? `CONTENT MODE: SHORT SERIES EPISODE ${episode.episodeIndex}/${plan.episodeCount} (strictly ${minSeconds}–${maxSeconds} seconds, hard maximum 14 tiles).`
      : `CHẾ ĐỘ SHORT DÀI TẬP — TẬP ${episode.episodeIndex}/${plan.episodeCount} (bắt buộc ${minSeconds}–${maxSeconds} giây, tối đa 3 phút; hướng tới ~${targetWords} tiếng lời đọc).`,
    `Series: ${plan.seriesTitle}`,
    `Tiêu đề tập: ${episode.title}`,
    `Trọng tâm tập này: ${episode.focusSummary}`,
    `Các ý chính bắt buộc phủ: ${JSON.stringify(episode.keyPoints)}`,
    ...(episode.sourceExcerpts?.length ? [`Trích đoạn nguồn liên quan: ${JSON.stringify(episode.sourceExcerpts)}`] : []),
    ...(episode.openingBridge
      ? [`Cầu nối mở đầu từ tập trước: ${episode.openingBridge}`]
      : ['Đây là Tập 1: mở đầu thu hút giới thiệu bối cảnh toàn series và trọng tâm Tập 1.']),
    `Câu kết / dẫn nối: ${episode.closingHook}`,
    'Chỉ trình bày phần nội dung thuộc tập này, không ôm đồm nội dung của các tập khác trong series.',
  ];
  if (feedback) lines.push(`[SỬA THỜI LƯỢNG BẢN TRƯỚC]\n${feedback}`);
  return lines.join('\n');
}
