import type { CSSProperties, FC, ReactNode } from "react";
import { fontFamily } from "../fonts";

export const MONO = "'Space Mono', ui-monospace, SFMono-Regular, Menlo, monospace";
export const TITLE_SILVER =
  "linear-gradient(180deg, #FFFFFF 0%, #AEB7C6 52%, #79828F 100%)";

// Silver-gradient title applied to a whole text block (no per-word transform,
// so background-clip:text holds).
export const silverTitle: CSSProperties = {
  fontFamily,
  fontWeight: 900,
  letterSpacing: "-1px",
  lineHeight: 0.98,
  background: TITLE_SILVER,
  WebkitBackgroundClip: "text",
  backgroundClip: "text",
  color: "transparent",
  filter: "drop-shadow(0 2px 10px rgba(0,0,0,0.7))",
};

export const Eyebrow: FC<{ children: ReactNode }> = ({ children }) => (
  <div style={{
    display: "inline-flex", alignItems: "center", gap: 12,
    fontFamily: MONO, fontWeight: 700, fontSize: 26, letterSpacing: 3,
    textTransform: "uppercase", color: "#F0A35A",
    background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.10)",
    padding: "12px 22px", borderRadius: 999, alignSelf: "flex-start",
  }}>
    <span style={{ width: 12, height: 12, borderRadius: "50%", background: "#FF8A3C", boxShadow: "0 0 12px #FF8A3C" }} />
    {children}
  </div>
);

export const Chip: FC<{ children: ReactNode; variant?: "default" | "mono" | "accent" }> = ({
  children, variant = "default",
}) => {
  const base: CSSProperties = {
    fontFamily, fontWeight: 800, fontSize: 30, padding: "12px 22px",
    borderRadius: 16, whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", gap: 8,
  };
  const variants: Record<string, CSSProperties> = {
    default: { color: "#FFD479", background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.11)" },
    mono: { fontFamily: MONO, fontWeight: 700, color: "#CDD6E3", background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.11)" },
    accent: { color: "#F3A35A", background: "rgba(255,140,40,0.12)", border: "1px solid rgba(255,140,40,0.42)" },
  };
  return <span style={{ ...base, ...variants[variant] }}>{children}</span>;
};

export const PlainFrame: FC<{ children: ReactNode }> = ({ children }) => <>{children}</>;

export const CardFrame: FC<{ children: ReactNode }> = ({ children }) => (
  <div style={{
    background: "rgba(255,255,255,0.035)", border: "1px solid rgba(255,255,255,0.10)",
    borderRadius: 36, padding: 56, boxShadow: "0 30px 80px rgba(0,0,0,0.45)",
    backdropFilter: "blur(10px)", WebkitBackdropFilter: "blur(10px)",
  }}>
    {children}
  </div>
);

export const TerminalFrame: FC<{ children: ReactNode; label?: string }> = ({ children, label = "~/repo" }) => (
  <div style={{
    background: "#0B0F17", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 28,
    overflow: "hidden", boxShadow: "0 30px 80px rgba(0,0,0,0.55)",
  }}>
    <div style={{
      display: "flex", alignItems: "center", gap: 14, padding: "22px 28px",
      background: "rgba(255,255,255,0.04)", borderBottom: "1px solid rgba(255,255,255,0.08)",
    }}>
      <span style={{ width: 20, height: 20, borderRadius: "50%", background: "#FF5F57" }} />
      <span style={{ width: 20, height: 20, borderRadius: "50%", background: "#FEBC2E" }} />
      <span style={{ width: 20, height: 20, borderRadius: "50%", background: "#28C840" }} />
      <span style={{ fontFamily: MONO, fontSize: 24, color: "#8B93A3", marginLeft: 12 }}>{label}</span>
    </div>
    <div style={{ padding: 40 }}>{children}</div>
  </div>
);
