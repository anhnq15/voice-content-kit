import type { SlideTemplate, SlideTemplateKey } from "./types";
import { repoCard } from "./repoCard";
import { bigStat } from "./bigStat";
import { terminal } from "./terminal";

export type { SlideTemplate, SlideTemplateKey };
export { SlideTemplateContext, useSlideTemplate } from "./SlideTemplateContext";

export const TEMPLATES: Record<SlideTemplateKey, SlideTemplate> = {
  "repo-card": repoCard,
  "big-stat": bigStat,
  terminal,
};

// Must match TEMPLATE_ORDER in src/voice/slideTemplate.mjs + the schema enum.
export const TEMPLATE_ORDER: SlideTemplateKey[] = ["repo-card", "big-stat", "terminal"];

export const getSlideTemplate = (key: string | undefined): SlideTemplate =>
  TEMPLATES[(key ?? "repo-card") as SlideTemplateKey] ?? repoCard;
