import type { Caption } from "@remotion/captions";
import React from "react";
import type { Slide, SlideVideoConfig } from "../schema";
import { Bullets } from "./slides/Bullets";
import { Chart } from "./slides/Chart";
import { Code } from "./slides/Code";
import { Comparison } from "./slides/Comparison";
import { ImageSlide } from "./slides/ImageSlide";
import { Logos } from "./slides/Logos";
import { Quiz } from "./slides/Quiz";
import { Stat } from "./slides/Stat";
import { Timeline } from "./slides/Timeline";
import { Title } from "./slides/Title";
import { Workflow } from "./slides/Workflow";
import { Stickman } from "./slides/Stickman";
import { Terminal } from "./slides/Terminal";
import { Kinetic, Sketch } from "./slides/EditorialScenes";
import { PaperBullets, PaperComparison, PaperTitle, PaperWorkflow } from "./slides/PaperScenes";
import { PaperChart, PaperCode, PaperImage, PaperStat } from "./slides/PaperEvidence";

export const SlideRenderer: React.FC<{
  slide: Slide;
  visualStyle?: SlideVideoConfig["visualStyle"];
  durationInFrames?: number;
  imageDims?: { w: number; h: number };
  // Captions/startFrame propagate down so Quiz can sync the active
  // option to whichever option the voice is currently reading. Other
  // slide types ignore them.
  captions?: Caption[];
  startFrame?: number;
}> = ({ slide, visualStyle, durationInFrames, imageDims, captions, startFrame }) => {
  // `slide.theme` is shared across many slide types (per-slide accent
  // override). Each renderer that uses it accepts it as an optional
  // prop and falls back to the indigo default when omitted.
  const theme = slide.theme;
  switch (slide.type) {
    case "title":
      return visualStyle === "mixed" ? <PaperTitle data={slide.data} sourceRef={slide.role === "takeaway" || slide.role === "cta" ? slide.scenePlan?.sourceRef : undefined} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} /> : <Title data={slide.data} theme={theme} />;
    case "bullets":
      return visualStyle === "mixed" ? <PaperBullets data={slide.data} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} /> : <Bullets data={slide.data} theme={theme} />;
    case "workflow":
      return visualStyle === "mixed" ? <PaperWorkflow data={slide.data} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} /> : <Workflow data={slide.data} theme={theme} />;
    case "comparison":
      return visualStyle === "mixed" ? <PaperComparison data={slide.data} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} /> : <Comparison data={slide.data} theme={theme} />;
    case "quiz":
      return (
        <Quiz
          data={slide.data}
          theme={theme}
          captions={captions}
          startFrame={startFrame}
        />
      );
    case "image":
      if (visualStyle === "mixed") return <PaperImage data={slide.data} sourceRef={slide.scenePlan?.sourceRef} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} />;
      return (
        <ImageSlide
          data={slide.data}
          imgW={imageDims?.w}
          imgH={imageDims?.h}
          durationInFrames={durationInFrames}
        />
      );
    case "code":
      if (visualStyle === "mixed") return <PaperCode data={slide.data} sourceRef={slide.scenePlan?.sourceRef} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} />;
      return <Code data={slide.data} theme={theme} />;
    case "stat":
      if (visualStyle === "mixed") return <PaperStat data={slide.data} sourceRef={slide.scenePlan?.sourceRef} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} />;
      return <Stat data={slide.data} theme={theme} />;
    case "timeline":
      return <Timeline data={slide.data} theme={theme} />;
    case "chart":
      if (visualStyle === "mixed") return <PaperChart data={slide.data} sourceRef={slide.scenePlan?.sourceRef} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} />;
      return <Chart data={slide.data} theme={theme} />;
    case "logos":
      return <Logos data={slide.data} theme={theme} />;
    case "stickman":
      return <Stickman data={slide.data} durationInFrames={durationInFrames ?? 120} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} />;
      case "terminal":
        return <Terminal data={slide.data} focusText={slide.scenePlan?.focusText} sourceRef={slide.scenePlan?.sourceRef} captions={captions} startFrame={startFrame} />;
      case "kinetic":
        return <Kinetic data={slide.data} durationInFrames={durationInFrames ?? 120} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} />;
      case "sketch":
        return <Sketch data={slide.data} durationInFrames={durationInFrames ?? 120} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} />;
  }
};
