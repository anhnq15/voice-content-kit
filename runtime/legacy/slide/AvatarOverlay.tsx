import React from "react";
import {
  AbsoluteFill,
  Img,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

const AVATAR_SIZE = 180;
const MARGIN = 60;

// Avatar mounts on the very first frame. A spring scale + opacity
// entrance over ~0.6s prevents the "phụt ra" feel without delaying
// presence — at frame ~0 the avatar is a tiny dot, at frame ~18 it
// has settled at its final faded state.
// Kit: `position` is the top left corner of a brand profile's logo; without it the corner stays.
export const AvatarOverlay: React.FC<{ src: string; position?: { x: number; y: number } }> = ({ src, position }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const progress = spring({
    frame,
    fps,
    config: { damping: 14, stiffness: 130, mass: 0.8 },
    durationInFrames: Math.round(0.6 * fps),
  });
  const scale = 0.6 + progress * 0.4; // 0.6 → 1.0
  // Previous look (0.4 opacity + 2px blur) read as a render glitch
  // rather than a watermark. Bumped to 0.5 and dropped the blur so
  // the channel face is recognisable but still subdued behind slide
  // content. If a future slide needs the corner clear for content
  // (e.g. a wide chart hugging the edge), the avatar can be hidden
  // per-composition rather than dimmed further.
  const opacity = progress * 0.5;

  const base: React.CSSProperties = {
    position: "absolute",
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: 9999,
    objectFit: "cover",
    opacity,
    transform: `scale(${scale})`,
    transformOrigin: "center center",
  };
  return (
    <AbsoluteFill>
      <Img
        src={staticFile(src)}
        style={{ ...base, ...(position ? { left: position.x, top: position.y } : { bottom: MARGIN, right: MARGIN }) }}
      />
    </AbsoluteFill>
  );
};
