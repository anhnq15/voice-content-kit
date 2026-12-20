import { continueRender, delayRender } from "remotion";
import "@fontsource/be-vietnam-pro/400.css";
import "@fontsource/be-vietnam-pro/700.css";
import "@fontsource/be-vietnam-pro/800.css";
import "@fontsource/be-vietnam-pro/900.css";
import monoLatin400 from "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2";
import monoLatin700 from "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2";
import monoVietnamese400 from "@fontsource/jetbrains-mono/files/jetbrains-mono-vietnamese-400-normal.woff2";
import monoVietnamese700 from "@fontsource/jetbrains-mono/files/jetbrains-mono-vietnamese-700-normal.woff2";

// Be Vietnam Pro ships full Vietnamese diacritics — required because
// narration/captions are Vietnamese (TheBoldFont lacks those glyphs).
//
// Kit port: legacy loaded the same family and weights through
// @remotion/google-fonts, which downloads at render time. The kit bundles
// the @fontsource files and holds the first frame until they are loaded.
export const fontFamily = "Be Vietnam Pro";

// Kit port: the legacy monospace stacks end in Menlo before the generic
// monospace. "Menlo" is declared here as the system Menlo when it exists
// (macOS, where ui-monospace already resolves first) and the bundled
// JetBrains Mono otherwise, so Linux renders code with a known font.
const LATIN = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const VIETNAMESE = "U+0102-0103,U+0110-0111,U+0128-0129,U+0168-0169,U+01A0-01A1,U+01AF-01B0,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+0329,U+1EA0-1EF9,U+20AB";
const monoFaces = [
  ["400", monoLatin400, LATIN, 'local("Menlo-Regular"), local("Menlo")'],
  ["700", monoLatin700, LATIN, 'local("Menlo-Bold")'],
  ["400", monoVietnamese400, VIETNAMESE, 'local("Menlo-Regular"), local("Menlo")'],
  ["700", monoVietnamese700, VIETNAMESE, 'local("Menlo-Bold")'],
].map(([weight, file, unicodeRange, system]) => new FontFace("Menlo", `${system}, url(${file}) format("woff2")`, { weight, unicodeRange }));
for (const face of monoFaces) document.fonts.add(face);

// Kit port: Be Vietnam Pro has no arrow glyphs, so "↓" of the end card CTA fell
// back to the host font (SF Pro bold on macOS, DejaVu Sans on Ubuntu) with a
// different width. The arrows come from the bundled JetBrains Mono instead.
export const symbolFamily = "Kit Symbols";
const symbolFace = new FontFace(symbolFamily, `url(${monoLatin700}) format("woff2")`, { weight: "100 900", unicodeRange: "U+2191,U+2193" });
document.fonts.add(symbolFace);

const weights = ["400", "700", "800", "900"];
const handle = delayRender("Load Be Vietnam Pro");
Promise.all([
  ...weights.map((weight) => document.fonts.load(`${weight} 40px "${fontFamily}"`, "Tiếng Việt")),
  ...monoFaces.map((face) => face.load()),
  symbolFace.load(),
]).then(
  () => continueRender(handle),
  () => continueRender(handle),
);
