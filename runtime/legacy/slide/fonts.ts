import { continueRender, delayRender } from "remotion";
import "@fontsource/be-vietnam-pro/400.css";
import "@fontsource/be-vietnam-pro/700.css";
import "@fontsource/be-vietnam-pro/800.css";
import "@fontsource/be-vietnam-pro/900.css";

// Be Vietnam Pro ships full Vietnamese diacritics — required because
// narration/captions are Vietnamese (TheBoldFont lacks those glyphs).
//
// Kit port: legacy loaded the same family and weights through
// @remotion/google-fonts, which downloads at render time. The kit bundles
// the @fontsource files and holds the first frame until they are loaded.
export const fontFamily = "Be Vietnam Pro";

const weights = ["400", "700", "800", "900"];
const handle = delayRender("Load Be Vietnam Pro");
Promise.all(
  weights.map((weight) => document.fonts.load(`${weight} 40px "${fontFamily}"`, "Tiếng Việt")),
).then(
  () => continueRender(handle),
  () => continueRender(handle),
);
