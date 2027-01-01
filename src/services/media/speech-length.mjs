// How long a narration is when it is read aloud. The voice reads "8.4.4" as five syllables and a CVE ID as
// sixteen, so a count of words between spaces says too little about a script with many numbers.
import { normalizeSpeechText } from './speech-normalize.mjs';

/** Syllables of up to three digits. `full` reads the missing hundreds too: 026 is "không trăm hai mươi sáu". */
function groupSyllables(value, full) {
  const hundreds = Math.floor(value / 100);
  const tens = Math.floor(value / 10) % 10;
  const units = value % 10;
  const head = hundreds || full ? 2 : 0;
  if (!tens) return head + (units ? (head ? 2 : 1) : 0); // "một trăm linh năm"
  return head + (tens === 1 ? 1 : 2) + (units ? 1 : 0); // "mười lăm", "hai mươi sáu"
}

/** Syllables of a whole number as a Vietnamese reader says it; a code such as 007 is read digit by digit. */
export function numberSyllables(digits) {
  if (/^0\d/u.test(digits) || digits.length > 12) return digits.length;
  let total = 0;
  for (let rest = Number(digits), scale = 0; rest > 0; rest = Math.floor(rest / 1000), scale++) {
    const group = rest % 1000;
    if (group) total += groupSyllables(group, rest >= 1000) + (scale ? 1 : 0); // nghìn, triệu, tỷ
  }
  return total || 1;
}

/** "3.800" is one number, "5.3" is "năm chấm ba", "10.0.19045" is read part by part. */
function figureSyllables(figure) {
  const parts = figure.split(/[.,]/u);
  const thousands = parts.length > 1 && /^[1-9]\d{0,2}$/u.test(parts[0]) && parts.slice(1).every((part) => part.length === 3);
  if (thousands) return numberSyllables(parts.join(''));
  return parts.reduce((sum, part) => sum + numberSyllables(part), parts.length - 1);
}

const SYMBOLS = { '%': 2, '$': 2, '€': 1, '°': 1, '₫': 1, '+': 1, '×': 1, '±': 2, '~': 1, '<': 2, '>': 2, '=': 1, '/': 1, '-': 1, '–': 1, ':': 1 };
// Units after a number; any other word counts as one syllable, as in plain prose.
const UNITS = new Map(Object.entries({
  kb: 3, mb: 3, gb: 3, tb: 3, pb: 3, kbps: 5, mbps: 5, gbps: 5, khz: 3, mhz: 3, ghz: 3, ms: 3, kg: 3, km: 3, cm: 3, mm: 3, kw: 3, kwh: 4,
  usd: 2, vnd: 3, fps: 5,
}));
const SPELLED = new Map([['cve', 3], ['cvss', 4]]);

const wordSyllables = (word, afterNumber) => SPELLED.get(word.toLowerCase()) ?? (afterNumber ? UNITS.get(word.toLowerCase()) : undefined) ?? 1;

function tokenSyllables(token, afterNumber) {
  if (!/\p{Nd}/u.test(token)) {
    const word = token.replace(/^[^\p{L}%$€₫]+|[^\p{L}%$€₫]+$/gu, '');
    return SYMBOLS[word] ?? wordSyllables(word, afterNumber);
  }
  let total = 0;
  let number = false;
  // A dash, slash, colon or equals sign is read only between or before figures, not as punctuation.
  for (const [piece] of token.matchAll(/\d+(?:[.,]\d+)*|[\p{L}\p{M}]+|[%$€°₫×±]|[-–+~<>=/:](?=[$\d])/gu)) {
    if (/^\d/u.test(piece)) total += figureSyllables(piece);
    else total += SYMBOLS[piece] ?? wordSyllables(piece, number);
    number = /^\d/u.test(piece);
  }
  return total;
}

/** Syllables of a narration in the form the voice step sends to the reader. Plain prose has one per word. */
export function spokenSyllables(text) {
  const tokens = normalizeSpeechText(text).split(/\s+/u).filter(Boolean);
  return tokens.reduce((sum, token, index) => sum + tokenSyllables(token, /\d\p{P}*$/u.test(tokens[index - 1] ?? '')), 0);
}
