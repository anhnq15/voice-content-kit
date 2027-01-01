// Who the channel is for: the content groups it covers and its viewers. The operator sets both in Studio.
import { CliError } from '../cli-v1.mjs';

/** As in trend-report.v1.schema.json. */
export const TOPIC_GROUPS = Object.freeze(['tech', 'ai', 'chips', 'security', 'github', 'science', 'life']);
export const DEFAULT_AUDIENCE = 'Kênh tiếng Việt cho lập trình viên và người làm công nghệ';
export const MAX_AUDIENCE_CHARS = 300;

const invalid = (message) => new CliError('invalid_arguments', message, { exitCode: 2, retryable: false });

/** The groups of a comma-separated `--topic-group`, without repeats and in the order of `TOPIC_GROUPS`. */
export function parseTopicGroups(raw) {
  const names = typeof raw === 'string' ? raw.split(',') : [];
  if (!names.length || names.some((name) => !TOPIC_GROUPS.includes(name))) {
    throw invalid(`--topic-group must be one of: ${TOPIC_GROUPS.join(', ')}, or several separated by commas`);
  }
  return TOPIC_GROUPS.filter((name) => names.includes(name));
}

/** One line of plain text: control and invisible characters, and line breaks, become single spaces. */
export function parseAudience(raw) {
  const text = typeof raw === 'string' ? raw.normalize('NFC').replace(/[\p{C}\s]+/gu, ' ').trim() : '';
  if (!text || Array.from(text).length > MAX_AUDIENCE_CHARS) {
    throw invalid(`--audience must be 1 to ${MAX_AUDIENCE_CHARS} characters`);
  }
  return text;
}
