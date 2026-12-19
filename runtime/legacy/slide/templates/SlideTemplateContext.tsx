import { createContext, useContext } from "react";
import type { SlideTemplate } from "./types";
import { repoCard } from "./repoCard";

export const SlideTemplateContext = createContext<SlideTemplate>(repoCard);
export const useSlideTemplate = (): SlideTemplate => useContext(SlideTemplateContext);
