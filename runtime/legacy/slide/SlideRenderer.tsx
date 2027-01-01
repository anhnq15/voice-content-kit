import type { Caption } from "@remotion/captions";
import React from "react";
import type { Slide, SlideVideoConfig } from "../schema";
import { PaperSurface } from "./visual-style";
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
  // Kit: these three have no paper version. On the sheet they draw with its colors.
  const onSheet = (scene: React.ReactElement) => (visualStyle === "mixed" ? <PaperSurface>{scene}</PaperSurface> : scene);
  switch (slide.type) {
    case "title":
      return visualStyle === "mixed" ? <PaperTitle data={slide.data} sourceRef={slide.role === "takeaway" || slide.role === "cta" ? slide.scenePlan?.sourceRef : undefined} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} /> : <Title data={slide.data} />;
    case "bullets":
      return visualStyle === "mixed" ? <PaperBullets data={slide.data} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} /> : <Bullets data={slide.data} />;
    case "workflow":
      return visualStyle === "mixed" ? <PaperWorkflow data={slide.data} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} /> : <Workflow data={slide.data} />;
    case "comparison":
      return visualStyle === "mixed" ? <PaperComparison data={slide.data} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} /> : <Comparison data={slide.data} />;
    case "quiz":
      return onSheet(
        <Quiz
          data={slide.data}
          captions={captions}
          startFrame={startFrame}
        />,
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
      return <Code data={slide.data} />;
    case "stat":
      if (visualStyle === "mixed") return <PaperStat data={slide.data} sourceRef={slide.scenePlan?.sourceRef} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} />;
      return <Stat data={slide.data} />;
    case "timeline":
      return onSheet(<Timeline data={slide.data} />);
    case "chart":
      if (visualStyle === "mixed") return <PaperChart data={slide.data} sourceRef={slide.scenePlan?.sourceRef} focusText={slide.scenePlan?.focusText} captions={captions} startFrame={startFrame} />;
      return <Chart data={slide.data} />;
    case "logos":
      return onSheet(<Logos data={slide.data} />);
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
