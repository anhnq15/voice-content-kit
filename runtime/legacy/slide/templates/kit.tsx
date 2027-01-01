import type { CSSProperties, FC, ReactNode } from "react";
import { alpha } from "../../../visual-style.mjs";
import { useTheme } from "../theme";

const MONO_STACK = "'Space Mono', ui-monospace, SFMono-Regular, Menlo, monospace";

/** The theme with the two styles every hero uses. */
export const useHeroTheme = () => {
  const theme = useTheme();
  const { tokens: { overrides }, headingFont, mono, shade } = theme;
  return {
    ...theme,
    MONO: mono(MONO_STACK),
    // Silver-gradient title applied to a whole text block (no per-word transform,
    // so background-clip:text holds).
    silverTitle: ([top, middle, bottom]: string[] = overrides.title.hero): CSSProperties => ({
      fontFamily: headingFont,
      fontWeight: 900,
      letterSpacing: "-1px",
      lineHeight: 0.98,
      // One color needs no gradient, whose box is a line high and cuts the tails of g and y in some fonts.
      ...(top === middle && middle === bottom ? { color: top } : {
        background: `linear-gradient(180deg, ${top} 0%, ${middle} 52%, ${bottom} 100%)`,
        WebkitBackgroundClip: "text",
        backgroundClip: "text",
        color: "transparent",
      }),
      filter: `drop-shadow(0 2px 10px ${shade(overrides.title.shadow)})`,
    }),
  };
};

export const Eyebrow: FC<{ children: ReactNode }> = ({ children }) => {
  const { tokens: { overrides: { hero } }, MONO, r, border, tint, lit } = useHeroTheme();
  return (
  <div style={{
    display: "inline-flex", alignItems: "center", gap: 12,
    fontFamily: MONO, fontWeight: 700, fontSize: 26, letterSpacing: 3,
    textTransform: "uppercase", color: hero.eyebrow,
    background: tint(0.05), border: `${border(1)}px solid ${tint(0.1)}`,
    padding: "12px 22px", borderRadius: r(999), alignSelf: "flex-start",
  }}>
    <span style={{ width: 12, height: 12, borderRadius: "50%", background: hero.eyebrowDot, boxShadow: `0 0 12px ${lit(hero.eyebrowDot)}` }} />
    {children}
  </div>
  );
};

export const Chip: FC<{ children: ReactNode; variant?: "default" | "mono" | "accent" }> = ({
  children, variant = "default",
}) => {
  const { tokens: { overrides: { hero } }, MONO, bodyFont, r, border, tint } = useHeroTheme();
  const base: CSSProperties = {
    fontFamily: bodyFont, fontWeight: 800, fontSize: 30, padding: "12px 22px",
    borderRadius: r(16), whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", gap: 8,
  };
  const variants: Record<string, CSSProperties> = {
    default: { color: hero.star, background: tint(0.06), border: `${border(1)}px solid ${tint(0.11)}` },
    mono: { fontFamily: MONO, fontWeight: 700, color: hero.soft, background: tint(0.06), border: `${border(1)}px solid ${tint(0.11)}` },
    accent: { color: hero.chipAccent, background: alpha(hero.chipBase, 0.12), border: `${border(1)}px solid ${alpha(hero.chipBase, 0.42)}` },
  };
  return <span style={{ ...base, ...variants[variant] }}>{children}</span>;
};

export const PlainFrame: FC<{ children: ReactNode }> = ({ children }) => <>{children}</>;

export const CardFrame: FC<{ children: ReactNode }> = ({ children }) => {
  const { r, border, tint, shade, shadow } = useTheme();
  return (
  <div style={{
    background: tint(0.035), border: `${border(1)}px solid ${tint(0.1)}`,
    borderRadius: r(36), padding: 56, boxShadow: shadow(`0 30px 80px ${shade(0.45)}`),
    backdropFilter: "blur(10px)", WebkitBackdropFilter: "blur(10px)",
  }}>
    {children}
  </div>
  );
};

export const TerminalFrame: FC<{ children: ReactNode; label?: string }> = ({ children, label = "~/repo" }) => {
  const { tokens: { overrides: { terminal } }, MONO, r, border, shade, shadow } = useHeroTheme();
  return (
  <div style={{
    background: terminal.background, border: `${border(1)}px solid ${alpha(terminal.tint, 0.12)}`, borderRadius: r(28),
    overflow: "hidden", boxShadow: shadow(`0 30px 80px ${shade(0.55)}`),
  }}>
    <div style={{
      display: "flex", alignItems: "center", gap: 14, padding: "22px 28px",
      background: alpha(terminal.tint, 0.04), borderBottom: `${border(1)}px solid ${alpha(terminal.tint, 0.08)}`,
    }}>
      <span style={{ width: 20, height: 20, borderRadius: "50%", background: "#FF5F57" }} />
      <span style={{ width: 20, height: 20, borderRadius: "50%", background: "#FEBC2E" }} />
      <span style={{ width: 20, height: 20, borderRadius: "50%", background: "#28C840" }} />
      <span style={{ fontFamily: MONO, fontSize: 24, color: terminal.label, marginLeft: 12 }}>{label}</span>
    </div>
    <div style={{ padding: 40 }}>{children}</div>
  </div>
  );
};
