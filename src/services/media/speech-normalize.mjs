export const SPEECH_NORMALIZER_VERSION = 1;

export const SPOKEN_VERSION_PROMPT_GUIDANCE = [
  'QUY TẮC ĐỌC VERSION VÀ MÃ KỸ THUẬT TRONG NARRATION (BẮT BUỘC):',
  '- Hạn chế tối đa dấu gạch nối (`-`) và chuỗi mã dài vô nghĩa trong `narration`. KHÔNG đọc nguyên văn mã dạng `GHSA-xxxx-xxxx-xxxx` hay tên file dài nhiều dấu gạch (`get-all-webhooks-by-event-trigger.ts`); giữ nguyên văn trên màn hình (slide/`brief`/`description`), còn trong lời đọc chỉ gọi ngắn gọn tự nhiên (ví dụ "bản tư vấn bảo mật trên GitHub", "file xử lý webhook", "CVE 2026 162744" hoặc "lỗ hổng này").',
  '- Khi chỉ nhắc 1–2 phiên bản hoặc 1 dải ngắn, đọc gọn dạng số (`8.4.4` đọc "tám chấm bốn chấm bốn", `từ 6.0.0 đến 8.4.3`, hoặc dạng `xx suyệt yy suyệt zz` nếu nguồn dùng dấu `/`). KHÔNG ghép hai phiên bản bằng dấu gạch ngang kiểu `6.0.0-8.4.3` — hãy viết "từ 6.0.0 đến 8.4.3".',
  '- Khi có nhiều phiên bản (từ 3 phiên bản rời rạc trở lên hoặc nhiều nhánh/mã lỗi), KHÔNG đọc liệt kê từng phiên bản một và KHÔNG đọc lặp lại danh sách ở đoạn kết. Hãy đưa danh sách phiên bản đầy đủ lên màn hình (slide/`brief`/`description`), còn trong `narration` chỉ tóm gọn kiểu "ảnh hưởng nhiều phiên bản như trên màn hình, bạn nhớ đối chiếu đúng bản hệ thống đang chạy".',
].join('\n');

const isVietnameseThousands = (raw) => {
  const parts = raw.split('.');
  return parts.length >= 2 && parts[0].length <= 3 && parts.slice(1).every((p) => p.length === 3);
};

const formatDottedVersion = (rawVersion, prerelease, prereleaseNum) => {
  const spoken = rawVersion.split('.').join(' chấm ');
  if (!prerelease) return spoken;
  const tag = prerelease.toUpperCase();
  return prereleaseNum !== undefined && prereleaseNum !== ''
    ? `${spoken} ${tag} ${prereleaseNum}`
    : `${spoken} ${tag}`;
};

/**
 * Normalize narration text right before sending to VieNeu TTS so version numbers,
 * version ranges, slash-separated numeric versions, and hyphenated technical IDs
 * never get read aloud as "gạch nối" / "gạch ngang" / "dash" or break sentence flow.
 *
 * Keep on-screen captions / slide text untouched; apply only to TTS input.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeSpeechText(text) {
  let out = String(text ?? '');
  if (!out) return out;

  // 0. CVE identifiers (`CVE-2026-162744` -> `CVE 2026, 1 6 2 7 4 4`): read year cleanly,
  //    pause slightly, then read the sequence digits without "gạch nối" or giant numbers.
  out = out.replace(
    /\bCVE-(\d{4})-(\d{4,7})\b/gi,
    (_, year, seq) => `CVE ${year}, ${seq.split('').join(' ')}`,
  );

  // 1. Version ranges joined by hyphen / en-dash / em-dash (e.g. `6.0.0-8.4.3`, `v2.13–v2.23`).
  out = out.replace(
    /(?<![\p{L}\p{N}._/])v?(\d{1,4}(?:\.\d{1,4})+)\s*[-–—]\s*v?(\d{1,4}(?:\.\d{1,4})+)(?![\p{L}\p{N}_/])(?!\.[\p{L}\p{N}])/gu,
    (match, left, right) => {
      if (isVietnameseThousands(left) && isVietnameseThousands(right)) return match;
      return `${left} đến ${right}`;
    },
  );

  // 2. Slash-separated version / numeric chains (`xx/yy/zz`, `2.1/2.2`, `v8.3/v8.4`).
  //    Skip URLs (`://`) and keep 2-part integer ratios/scores (`8/10`, `24/7`, `9/16`) untouched.
  out = out.replace(
    /(?<![\p{L}\p{N}._/:])(v?\d{1,4}(?:\.\d{1,4})*(?:\/v?\d{1,4}(?:\.\d{1,4})*)+)(?![\p{L}\p{N}_/:])(?!\.[\p{L}\p{N}])/gu,
    (match) => {
      const segments = match.split('/');
      const hasDottedOrV = segments.some((seg) => seg.includes('.') || /^[vV]/.test(seg));
      if (segments.length < 3 && !hasDottedOrV) return match;
      return segments.map((seg) => seg.replace(/^[vV](?=\d)/, '')).join(' suyệt ');
    },
  );

  // 3a. Multi-dot versions (3+ numeric components, optional prerelease like `-rc.1`, `-beta.2`, `-alpha`).
  out = out.replace(
    /(?<![\p{L}\p{N}._/])([vV])?(\d{1,4}(?:\.\d{1,4}){2,})(?:[-_]([a-zA-Z]+)(?:\.?(\d{1,4}))?)?(?![\p{L}\p{N}_/])(?!\.[\p{L}\p{N}])/gu,
    (match, vPrefix, ver, pre, preNum) => {
      if (!vPrefix && !pre && isVietnameseThousands(ver)) return match;
      return formatDottedVersion(ver, pre, preNum);
    },
  );

  // 3b. Two-part versions explicitly prefixed with `v`/`V` or carrying a prerelease suffix
  //     (e.g. `v2.13`, `v8.4-rc.1`, `2.13-beta.1`). Plain decimals like `5.3` stay as digits.
  out = out.replace(
    /(?<![\p{L}\p{N}._/])([vV])(\d{1,4}\.\d{1,4})(?:[-_]([a-zA-Z]+)(?:\.?(\d{1,4}))?)?(?![\p{L}\p{N}_/])(?!\.[\p{L}\p{N}])/gu,
    (_, _vPrefix, ver, pre, preNum) => formatDottedVersion(ver, pre, preNum),
  );
  out = out.replace(
    /(?<![\p{L}\p{N}._/])(\d{1,4}\.\d{1,4})[-_]([a-zA-Z]+)(?:\.?(\d{1,4}))?(?![\p{L}\p{N}_/])(?!\.[\p{L}\p{N}])/gu,
    (_, ver, pre, preNum) => formatDottedVersion(ver, pre, preNum),
  );

  // 3c. Common source-file extensions (`foo-bar.ts` -> `foo bar chấm ts`) so VieNeu does not
  //     split the sentence at the dot before `.ts` / `.js` / `.mjs` / `.py` / `.json` / `.yaml`.
  out = out.replace(
    /(?<![\p{L}\p{N}_/])([a-zA-Z0-9][a-zA-Z0-9_-]*)\.(ts|tsx|js|jsx|mjs|cjs|py|json|ya?ml|toml|sql|sh|go|rs)\b/gu,
    '$1 chấm $2',
  );

  // 4. Replace internal hyphens between alphanumeric tokens with spaces so VieNeu never reads
  //    "gạch ngang" / "gạch nối" / "dash" (e.g. `CVE-2026-162744`, `GHSA-vc88-qfxp-vm28`,
  //    `server-only`, `get-all-webhooks-by-event-trigger.ts`). Preserves negative numbers (`-14`).
  let prev;
  do {
    prev = out;
    out = out.replace(/([\p{L}\p{N}])-([\p{L}\p{N}])/gu, '$1 $2');
  } while (out !== prev);

  return out.replace(/[ \t]{2,}/g, ' ').trim();
}
