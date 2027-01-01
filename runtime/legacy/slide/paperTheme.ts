import type { CSSProperties } from "react";
import { fontStack } from "../../visual-style.mjs";
import { useVisualStyle, type VisualStyle } from "./visual-style";

// Kit: the paper Slide draws with `overrides.paper` of the visual style of the run. `classic` holds the
// legacy colors. Positions, paddings, the 64px grid cell and the timing of a scene belong to the drawing.
export const paperThemeOf = (style: VisualStyle) => {
  const { tokens, r, border, shade } = style;
  const { fonts, motion, overrides } = tokens;
  const PAPER = overrides.paper;
  const bodyFont = fontStack(fonts.body);

  const paperCanvas: CSSProperties = {
    backgroundColor: PAPER.background,
    backgroundImage: `linear-gradient(${PAPER.grid} 1px, transparent 1px), linear-gradient(90deg, ${PAPER.grid} 1px, transparent 1px)`,
    backgroundSize: "64px 64px",
    color: PAPER.ink,
    fontFamily: bodyFont,
  };

  /** Shadow of a card. `hard` keeps the offset of the scene that draws it. */
  const paperShadow = (x: number, y: number): string => ({
    hard: `${x}px ${y}px 0 ${PAPER.accent}`, soft: `0 8px 32px ${shade(0.2)}`, none: "none",
  } as Record<string, string>)[PAPER.shadow];

  /** Border, background and shadow of a card: `width` and `radius` in px before the factors of the style. */
  const paperCard = ({ width, radius, shadow, focused }: {
    width: number; radius: number; shadow: [number, number]; focused?: boolean;
  }): CSSProperties => ({
    border: `${border(width)}px solid ${focused ? PAPER.accent : PAPER.ink}`,
    borderRadius: r(radius), background: PAPER.card, boxShadow: paperShadow(...shadow),
  });

  return {
    ...style,
    PAPER,
    paperCanvas,
    paperCard,
    headingFont: fontStack(fonts.heading),
    bodyFont,
    /** Factor for the entrance of cards. */
    pace: motion.pace as number,
    /** False for `fade`, which keeps an entrance without its shift. */
    moves: motion.entrance !== "fade",
  };
};

const themes = new WeakMap<VisualStyle, ReturnType<typeof paperThemeOf>>();

/** The visual style of the run in the terms of the paper scenes. */
export const usePaper = () => {
  const style = useVisualStyle();
  let theme = themes.get(style);
  if (!theme) themes.set(style, (theme = paperThemeOf(style)));
  return theme;
};
