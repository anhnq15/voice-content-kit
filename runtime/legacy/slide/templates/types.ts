import type { CSSProperties, FC, ReactNode } from "react";
import type { TitleData } from "../../schema";

export type SlideTemplateKey = "repo-card" | "big-stat" | "terminal";

// A SlideTemplate is a full-video visual skin. Non-hero slides keep their
// layout and wear the Frame + typography + accent; the hero (Title) is a
// bespoke layout per template.
export interface SlideTemplate {
  key: SlideTemplateKey;
  titleStyle: CSSProperties;
  bodyStyle: CSSProperties;
  accent: string;
  accentRgb: string;
  Frame: FC<{ children: ReactNode; slideType: string }>;
  Eyebrow: FC<{ children: ReactNode }>;
  Chip: FC<{ children: ReactNode; variant?: "default" | "mono" | "accent" }>;
  Hero: FC<{ data: TitleData }>;
}
