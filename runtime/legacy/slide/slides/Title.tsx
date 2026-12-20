import React from "react";
import type { SlideTheme, TitleData } from "../../schema";
import { useSlideTemplate } from "../templates";

// The hero is bespoke per template — Title delegates to the active
// template's Hero. `theme` is accepted for API compatibility with
// SlideRenderer but the template owns the hero's look.
export const Title: React.FC<{ data: TitleData; theme?: SlideTheme }> = ({ data }) => {
  const tpl = useSlideTemplate();
  return <tpl.Hero data={data} />;
};
