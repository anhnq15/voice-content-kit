import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contentDurationFeedback, contentDurationGuidance, estimateSpeech, scriptSecondsPerWord } from '../src/services/content-duration.mjs';
import { planWordCount } from '../src/services/content-modes.mjs';
import { frameNarrativePolicy } from '../src/services/media/frame-ai.mjs';
import { numberSyllables, spokenSyllables } from '../src/services/media/speech-length.mjs';

const plan = (...narrations) => ({ scenes: narrations.map((narration) => ({ narration })) });

test('numberSyllables reads whole numbers as Vietnamese does', () => {
  const cases = { 0: 1, 7: 1, 10: 1, 15: 2, 21: 3, 40: 2, 100: 2, 105: 4, 115: 4, 2026: 7, 1000: 2, 1005: 6, 162744: 11, 1000000: 2, '007': 3 };
  for (const [digits, expected] of Object.entries(cases)) assert.equal(numberSyllables(digits), expected, digits);
});

test('spokenSyllables counts versions, CVE IDs, percentages and units as they are read', () => {
  const cases = {
    '8.4.4': 5, 'v2.13': 4, 'từ 6.0.0 đến 8.4.3': 12, '6.0.0-8.4.3': 11, 'CVE-2026-162744': 16, 'CVE 2026 162744': 21, 'CVSS 9.8': 7,
    '40%': 4, 'tăng 40 % so với': 7, '0.15 USD': 6, '$0.15': 6, '9.9 MB': 6, '40ms': 5, '3.800 sao': 5, '8/10': 3, '17:30': 5, '-14 LUFS': 4,
    'Foo 2, rồi': 3, 'năm 2026.': 8,
  };
  for (const [text, expected] of Object.entries(cases)) assert.equal(spokenSyllables(text), expected, text);
});

test('plain prose keeps the estimate it had within 2 percent, numbers make it longer', () => {
  const prose = 'Nhóm kỹ sư viết lại phần đồng bộ dữ liệu, vì bản cũ hay khóa bảng khi có nhiều người dùng. Họ tách việc ghi nhật ký '
    + 'ra một tiến trình riêng – nhờ vậy máy chủ chính luôn phản hồi ngay. OpenAI và Google cũng chọn cách này cho hệ thống nội bộ. '
    + 'Bạn nên thử trên máy phụ trước, rồi mới áp dụng cho hệ thống thật! "Chậm mà chắc" là lời khuyên của nhóm.';
  const plain = plan(prose, prose, prose);
  for (const tempo of [1, 1.3]) {
    const before = planWordCount(plain) / (2.5 * tempo);
    assert.ok(Math.abs(estimateSpeech(plain, tempo) / before - 1) <= 0.02, `${estimateSpeech(plain, tempo)} against ${before}`);
  }
  const dense = plan('Lỗ hổng CVE-2026-162744 đạt CVSS 9.8, có trong bản 6.0.0 và 8.4.3.');
  assert.ok(estimateSpeech(dense, 1) > 2 * planWordCount(dense) / 2.5);
});

test('after a script, word targets in the prompt and the feedback use its own pace and agree', () => {
  const secondsPerWord = scriptSecondsPerWord(plan(Array(290).fill('từ').join(' ')), 213.8);
  const budget = { applies: true, minPoints: 3, maxPoints: 8, minScenes: 5, maxScenes: 12 };
  const block = (pace) => contentDurationGuidance({ phase: 'slides', budget, tempo: 1, sourceType: 'cve', secondsPerWord: pace });
  assert.match(block(), /8 ý khoảng 290 tiếng/u);
  assert.match(block(secondsPerWord), /8 ý khoảng 157 tiếng/u);
  for (const kind of ['measured', 'estimated']) {
    assert.match(contentDurationFeedback({ kind, speechSeconds: 213.8, points: 8, maxPoints: 8, words: 290, tempo: 1 }), /khoảng 157 tiếng/u);
  }
  const policy = (pace) => frameNarrativePolicy({ tempo: 1, contentPoints: 8, secondsPerWord: pace });
  assert.equal(policy(secondsPerWord).targetWords, 157);
  assert.equal(policy(secondsPerWord).narrationWordBudget, policy().narrationWordBudget, 'the hard cap stays that of plain prose');
  // A fast voice needs more words than plain prose, so the cap makes room for the target.
  const fast = policy(0.25);
  assert.ok(fast.targetWords <= fast.narrationWordBudget, `${fast.targetWords} over ${fast.narrationWordBudget}`);
});
