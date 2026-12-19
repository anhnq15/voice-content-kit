// Ported verbatim from legacy src/voice/chibi-ad-content.mjs (87f26b2): the price, promotion and
// call-to-buy filter of advertising Frame videos.
import { load } from 'cheerio';

const COMMERCIAL_CLAUSE = /(?:\b(?:giá\s*(?::|là|chỉ|gốc|bán|niêm\s*yết|\d)|chỉ\s+còn|sale|giảm\s*giá|ưu\s*đãi|khuyến\s*mãi|voucher|coupon|mã\s+giảm|freeship|free\s+ship|mua\s+ngay|đặt\s+(?:hàng|ngay)|chốt\s+đơn|inbox|nhắn\s+tin|bấm\s+link|click\s+link|link\s+bio|sở\s+hữu\s+ngay)\b|\d+(?:[.,]\d+)*\s*(?:₫|đ(?:ồng)?|vnd|usd|\$)(?!\p{L})|\d+\s*%\s*(?:off|giảm)?)/iu;

const splitClauses = (line) => String(line ?? "")
  .split(/\s*(?:\||•|·|–|—|\s-\s)\s*/u)
  .map((clause) => clause.trim())
  .filter(Boolean);

export const containsForbiddenChibiAdContent = (input) => String(input ?? "")
  .split(/\r?\n/u)
  .flatMap(splitClauses)
  .some((clause) => COMMERCIAL_CLAUSE.test(clause));

/** Inspect only user-visible HTML text, never CSS/JS source syntax. */
export const containsForbiddenChibiAdHtml = (html) => {
  const $ = load(String(html ?? ""));
  $("script,style,noscript,svg").remove();
  return containsForbiddenChibiAdContent($("body").text());
};

/** Keep product facts/features while removing price, promotion and CTA clauses. */
export const sanitizeChibiAdSource = (input) => String(input ?? "")
  .split(/\r?\n/u)
  .flatMap(splitClauses)
  .filter((clause) => !COMMERCIAL_CLAUSE.test(clause))
  .join("\n")
  .replace(/\n{3,}/gu, "\n\n")
  .trim();
