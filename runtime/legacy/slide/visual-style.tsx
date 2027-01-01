// Kit addition: the visual style the slides and the shared overlays draw with.
// Values are plain JavaScript, not CSS variables, because interpolateColors and
// color suffixes such as `${accent}22` need real values.
import React, { createContext, useContext, useMemo, useState } from "react";
import { cancelRender, continueRender, delayRender, staticFile } from "remotion";
import classic from "../../styles/classic/visual-style.json";
import { expandVisualStyle, fontStack, onPaper, styleHelpers } from "../../visual-style.mjs";

type StyleFace = { family: string; weight: string; unicodeRange: string; src: string; sizeAdjust?: string };

const styleOf = (tokens: any, paper = false) => ({
  tokens,
  /** True for a scene of the dark Slide on the paper sheet. */
  paper,
  ...styleHelpers(tokens),
  /** The family for code and labels. `stack` is the component's own list of system fonts. */
  mono: (stack: string): string => (tokens.fonts.mono === "system" ? stack : fontStack(tokens.fonts.mono, stack)),
});

export type VisualStyle = ReturnType<typeof styleOf>;

// Without a provider (Frame, html-tour-chibi) and without `styleTokens` everything draws `classic`.
const CLASSIC: VisualStyle = styleOf(expandVisualStyle(classic));
const VisualStyleContext = createContext<VisualStyle>(CLASSIC);

export const useVisualStyle = (): VisualStyle => useContext(VisualStyleContext);

// A missing font must not fall back to another one without notice, so a failed load ends the render.
const loadFaces = (faces: StyleFace[]): void => {
  if (!faces.length) return;
  const handle = delayRender("Load the fonts of the visual style");
  Promise.all(faces.map(({ family, weight, unicodeRange, src, sizeAdjust }) =>
    new FontFace(family, `url(${staticFile(src)}) format("woff2")`, { weight, unicodeRange, ...(sizeAdjust && { sizeAdjust }) } as FontFaceDescriptors).load().then(
      (face) => document.fonts.add(face),
      (error) => { throw new Error(`Font ${family} ${weight} could not be loaded from ${src}: ${error.message}`); },
    ))).then(() => continueRender(handle), cancelRender);
};

/** `tokens` and `faces` are the render props `styleTokens` and `styleFonts`. */
export const VisualStyleProvider: React.FC<{ tokens?: any; faces?: StyleFace[]; children: React.ReactNode }> = ({
  tokens, faces = [], children,
}) => {
  const style = useMemo(() => (tokens ? styleOf(tokens) : CLASSIC), [tokens]);
  useState(() => loadFaces(faces));
  return <VisualStyleContext.Provider value={style}>{children}</VisualStyleContext.Provider>;
};

/** Draws a scene that has no paper version, such as quiz, with the colors of the paper sheet it lies on. */
export const PaperSurface: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { tokens } = useVisualStyle();
  const style = useMemo(() => styleOf(onPaper(tokens), true), [tokens]);
  return <VisualStyleContext.Provider value={style}>{children}</VisualStyleContext.Provider>;
};
