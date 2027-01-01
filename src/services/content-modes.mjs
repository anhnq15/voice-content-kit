import { CliError } from './cli-v1.mjs';

export const CONTENT_MODES = Object.freeze(['short', 'long', 'short_series']);
/** `fixed` keeps one length range per mode; `content` lets the length follow the facts of the source. */
export const DURATION_POLICIES = Object.freeze(['fixed', 'content']);
export const SHORT_MIN_SECONDS = 120;
export const SHORT_MAX_SECONDS = 180;
export const SHORT_TARGET_SECONDS = 150;
export const LONG_DEFAULT_TARGET_MINUTES = 8;
export const LONG_MIN_MINUTES = 5;
export const LONG_MAX_MINUTES = 15;
export const LONG_MAX_DURATION_SECONDS = 1800;
export const LONG_MAX_TOUR_PAGES = 6;
export const SERIES_DEFAULT_MAX_EPISODES = 5;
export const SERIES_MIN_EPISODES = 2;
export const SERIES_MAX_EPISODES = 10;

const countWords = (text) => String(text ?? '').trim().split(/\s+/u).filter(Boolean).length;

export function normalizeContentMode(value) {
  if (value === undefined || value === null || value === '') return 'short';
  if (CONTENT_MODES.includes(value)) return value;
  throw new CliError('invalid_video_settings', `Unsupported contentMode: ${value}`, {
    exitCode: 2,
    retryable: false,
  });
}

export function validateContentModeOptions({ contentMode, targetMinutes, maxEpisodes, durationPolicy } = {}) {
  const mode = normalizeContentMode(contentMode);
  if (durationPolicy !== undefined) {
    if (!DURATION_POLICIES.includes(durationPolicy)) {
      throw new CliError('invalid_video_settings', `durationPolicy must be one of: ${DURATION_POLICIES.join(', ')}`, {
        exitCode: 2,
        retryable: false,
      });
    }
    if (durationPolicy === 'content' && mode === 'long') {
      throw new CliError('invalid_video_settings', 'durationPolicy content is not available when contentMode is long', {
        exitCode: 2,
        retryable: false,
      });
    }
  }
  if (targetMinutes !== undefined) {
    if (mode !== 'long') {
      throw new CliError('invalid_video_settings', 'targetMinutes is only allowed when contentMode is long', {
        exitCode: 2,
        retryable: false,
      });
    }
    if (!Number.isInteger(targetMinutes) || targetMinutes < LONG_MIN_MINUTES || targetMinutes > LONG_MAX_MINUTES) {
      throw new CliError('invalid_video_settings', `targetMinutes must be an integer between ${LONG_MIN_MINUTES} and ${LONG_MAX_MINUTES}`, {
        exitCode: 2,
        retryable: false,
      });
    }
  }
  if (maxEpisodes !== undefined) {
    if (mode !== 'short_series') {
      throw new CliError('invalid_video_settings', 'maxEpisodes is only allowed when contentMode is short_series', {
        exitCode: 2,
        retryable: false,
      });
    }
    if (!Number.isInteger(maxEpisodes) || maxEpisodes < SERIES_MIN_EPISODES || maxEpisodes > SERIES_MAX_EPISODES) {
      throw new CliError('invalid_video_settings', `maxEpisodes must be an integer between ${SERIES_MIN_EPISODES} and ${SERIES_MAX_EPISODES}`, {
        exitCode: 2,
        retryable: false,
      });
    }
  }
  return {
    contentMode: mode,
    ...(mode === 'long' ? { targetMinutes: targetMinutes ?? LONG_DEFAULT_TARGET_MINUTES } : {}),
    ...(mode === 'short_series' ? { maxEpisodes: maxEpisodes ?? SERIES_DEFAULT_MAX_EPISODES } : {}),
    ...(durationPolicy !== undefined ? { durationPolicy } : {}),
  };
}

export function shortDurationInRange(seconds) {
  return Number.isFinite(seconds) && seconds >= SHORT_MIN_SECONDS && seconds <= SHORT_MAX_SECONDS;
}

export function planWordCount(plan) {
  return (plan?.scenes ?? []).reduce((sum, scene) => sum + countWords(scene?.narration), 0);
}

export function shortDurationFeedback(seconds, outroSeconds, words) {
  const speechSeconds = Math.max(1, seconds - outroSeconds);
  const targetSpeech = Math.max(30, SHORT_TARGET_SECONDS - outroSeconds);
  const suggestedWords = Math.max(120, Math.round((words || 300) * targetSpeech / speechSeconds));
  const direction = seconds < SHORT_MIN_SECONDS
    ? 'quá ngắn — hãy bổ sung phân tích, ví dụ hoặc dữ kiện từ nguồn'
    : 'quá dài — hãy bỏ ý lặp và rút gọn câu';
  return `Thời lượng đo được ${seconds.toFixed(1)} giây (yêu cầu Short từ ${SHORT_MIN_SECONDS} đến ${SHORT_MAX_SECONDS} giây). `
    + `Bản trước có khoảng ${words} tiếng lời đọc, ${direction} về khoảng ${suggestedWords} tiếng.`;
}

export function contentModePromptGuidance({
  contentMode = 'short',
  targetMinutes = LONG_DEFAULT_TARGET_MINUTES,
  tempo = 1.3,
  phase = 'script',
  feedback = '',
} = {}) {
  const lines = [];
  if (contentMode === 'long') {
    const mins = Math.min(LONG_MAX_MINUTES, Math.max(LONG_MIN_MINUTES, targetMinutes));
    const targetWords = Math.round(mins * 60 * 2.5 * tempo);
    if (phase === 'tour-page') {
      lines.push(
        `CONTENT MODE: LONG VIDEO (~${mins} minutes, 5–15 minutes range, no 3-minute short-form cap). `
        + `You may emit between 16 and 84 tiles across distinct scenes/chapters (Voice Kit automatically paginates tiles into ≤14-tile pages during bake). `
        + 'Cover the topic in depth with background, architecture, concrete examples, tradeoffs, and takeaway.',
      );
    } else {
      lines.push(
        `CHẾ ĐỘ VIDEO DÀI (~${mins} phút, phạm vi 5–15 phút, không bị giới hạn 3 phút). `
        + `Với tốc độ đọc đã chọn, hướng tới khoảng ${targetWords} tiếng lời đọc có chiều sâu, chia rõ các phần bối cảnh, cơ chế/kiến trúc, ví dụ thực tế, hạn chế và kết luận.`,
      );
    }
  } else if (contentMode === 'short') {
    const targetWords = Math.round(SHORT_TARGET_SECONDS * 2.5 * tempo);
    if (phase === 'tour-page') {
      lines.push(
        'CONTENT MODE: SHORT VIDEO (strictly 2 to 3 minutes: 120–180 seconds). '
        + 'Emit 8 to 14 tiles (hard maximum 14 tiles). Keep each tile focused on one crisp idea.',
      );
    } else {
      lines.push(
        `CHẾ ĐỘ SHORT VIDEO (bắt buộc từ ${SHORT_MIN_SECONDS} đến ${SHORT_MAX_SECONDS} giây — trên 2 phút và dưới 3 phút). `
        + `Với tốc độ đọc đã chọn, viết khoảng ${targetWords} tiếng lời đọc súc tích, đúng dữ kiện nguồn.`,
      );
    }
  }
  if (feedback) {
    lines.push(`[SỬA THỜI LƯỢNG BẢN TRƯỚC]\n${feedback}`);
  }
  return lines.join('\n');
}
