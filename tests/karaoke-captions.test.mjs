import test from 'node:test';
import assert from 'node:assert/strict';
import { captionFontScale, karaokeCaption, repoCaption } from '../runtime/repo-caption.mjs';

test('karaokeCaption splits long Vietnamese narration into compact 1-2 line pages with word progress', () => {
  const longText = [
    'Về thu thập thông tin hệ thống đã xác nhận, device telemetry gồm mã định danh máy,',
    'số sê-ri phần cứng và khóa chip bảo mật đã băm cục bộ; cấu hình máy, mã hóa đĩa,',
    'diệt vi-rút; cài đặt mạng, VPN, proxy, múi giờ và dấu hiệu công cụ che giấu thiết bị.',
    'Anthropic khẳng định không đọc trò chuyện hay nội dung gõ phím.',
  ].join(' ');
  const cue = { sceneId: 'telemetry', startSample: 0, endSample: 48000 * 14, text: longText };

  const seenPages = new Set();
  for (let sec = 0; sec < 14; sec += 0.25) {
    const state = karaokeCaption([cue], cue, sec * 48000, { maxWords: 8, maxChars: 42 });
    assert.ok(state, `expected caption state at ${sec}s`);
    assert.ok(state.words.length >= 1 && state.words.length <= 8, `too many words: ${state.words.length}`);
    assert.ok(state.words.join(' ').length <= 42, `page too long (${state.words.join(' ').length} chars): ${state.words.join(' ')}`);
    assert.ok(state.active >= 0 && state.active < state.words.length);
    assert.ok(state.progress >= 0 && state.progress <= 1);
    assert.ok(state.fontScale >= 0.76 && state.fontScale <= 1);
    seenPages.add(state.words.join(' '));
  }
  assert.ok(seenPages.size >= 6, `expected multiple compact pages across 14s narration, got ${seenPages.size}`);
});

test('captionFontScale shrinks slightly for longer phrases and long technical tokens', () => {
  const shortScale = captionFontScale(['Anthropic', 'xác', 'nhận']);
  const longScale = captionFontScale(['Cài', 'đặt', 'mạng,', 'VPN,', 'proxy,', 'múi', 'giờ', 'máy']);
  const tokenScale = captionFontScale(['superlongtechnicalidentifier']);
  assert.equal(shortScale, 1);
  assert.ok(longScale < shortScale, `expected ${longScale} < ${shortScale}`);
  assert.ok(tokenScale <= 0.76, `expected ${tokenScale} <= 0.76`);
});

test('karaokeCaption supports Whisper word-level cues and holds last word across short pauses', () => {
  const cues = [
    { sceneId: 's1', startSample: 0, endSample: 12000, text: 'Anthropic' },
    { sceneId: 's1', startSample: 15000, endSample: 27000, text: 'khẳng' },
    { sceneId: 's1', startSample: 27000, endSample: 40000, text: 'định.' },
  ];
  const midFirst = karaokeCaption(cues, cues[0], 6000);
  assert.deepEqual(midFirst.words, ['Anthropic', 'khẳng', 'định.']);
  assert.equal(midFirst.active, 0);
  assert.equal(midFirst.progress, 0.5);

  // During 12000..15000 pause, holds previous active word without flashing off
  const inPause = karaokeCaption(cues, null, 13500);
  assert.equal(inPause.active, 0);

  const onLast = karaokeCaption(cues, cues[2], 33500);
  assert.equal(onLast.active, 2);
  assert.equal(onLast.progress, 0.5);
});

test('repoCaption remains backwards-compatible', () => {
  const cue = { startSample: 0, endSample: 48000, text: 'Một hai ba bốn năm sáu bảy tám' };
  const result = repoCaption(cue, 1000);
  assert.ok(result.words.length <= 6);
  assert.equal(result.active, 0);
});
