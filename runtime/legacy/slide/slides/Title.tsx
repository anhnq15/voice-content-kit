import React from "react";
import type { TitleData } from "../../schema";
import { useSlideTemplate } from "../templates";

// The hero is bespoke per template — Title delegates to the active
// template's Hero.
export const Title: React.FC<{ data: TitleData }> = ({ data }) => {
  const tpl = useSlideTemplate();
  return <tpl.Hero data={data} />;
};
