import React, { useMemo } from "react";
import {
  AbsoluteFill,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { CodeData } from "../../schema";
import { CONTENT_BOTTOM_SAFE, useTheme } from "../theme";

// ────────────────────────────────────────────────────────────────────
// Code slide — monospaced block with line-by-line reveal and a tiny
// in-house syntax tinter. We deliberately avoid Prism/Shiki at render
// time to keep the slide deterministic and bundle-light: the tinter
// runs at component-render time over a small set of regex patterns
// per language.
//
// Layout: filename badge above, glass card below holding the lines.
// Each line slides in on a 0.06s stagger and the lines NOT in
// `highlight` (when provided) dim slightly so the eye locks on the
// focal lines without the rest disappearing.
// ────────────────────────────────────────────────────────────────────

type Token = { text: string; color?: string; italic?: boolean };

// Per-language pattern set. Order matters — comments first, then
// strings, then keywords, numbers. Keywords are kept as a Set for
// constant-time lookup against word tokens.
const KEYWORDS: Record<string, Set<string>> = {
  ts: new Set([
    "abstract", "as", "async", "await", "break", "case", "catch", "class",
    "const", "continue", "default", "delete", "do", "else", "enum",
    "export", "extends", "false", "finally", "for", "from", "function",
    "if", "implements", "import", "in", "instanceof", "interface", "is",
    "keyof", "let", "namespace", "new", "null", "of", "private",
    "protected", "public", "readonly", "return", "static", "super",
    "switch", "this", "throw", "true", "try", "type", "typeof",
    "undefined", "var", "void", "while", "yield",
  ]),
  py: new Set([
    "False", "None", "True", "and", "as", "assert", "async", "await",
    "break", "class", "continue", "def", "del", "elif", "else", "except",
    "finally", "for", "from", "global", "if", "import", "in", "is",
    "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try",
    "while", "with", "yield",
  ]),
  go: new Set([
    "break", "case", "chan", "const", "continue", "default", "defer",
    "else", "fallthrough", "for", "func", "go", "goto", "if", "import",
    "interface", "map", "package", "range", "return", "select", "struct",
    "switch", "type", "var", "true", "false", "nil",
  ]),
  rs: new Set([
    "as", "async", "await", "break", "const", "continue", "crate", "dyn",
    "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in",
    "let", "loop", "match", "mod", "move", "mut", "pub", "ref", "return",
    "self", "Self", "static", "struct", "super", "trait", "true", "type",
    "unsafe", "use", "where", "while",
  ]),
  java: new Set([
    "abstract", "assert", "boolean", "break", "byte", "case", "catch",
    "char", "class", "const", "continue", "default", "do", "double",
    "else", "enum", "extends", "final", "finally", "float", "for", "goto",
    "if", "implements", "import", "instanceof", "int", "interface", "long",
    "native", "new", "null", "package", "private", "protected", "public",
    "return", "short", "static", "strictfp", "super", "switch",
    "synchronized", "this", "throw", "throws", "transient", "true", "try",
    "void", "volatile", "while",
  ]),
  sh: new Set([
    "if", "then", "else", "elif", "fi", "case", "esac", "for", "in",
    "while", "do", "done", "function", "return", "exit", "echo", "export",
    "local", "readonly",
  ]),
  sql: new Set([
    "SELECT", "FROM", "WHERE", "INSERT", "UPDATE", "DELETE", "JOIN",
    "LEFT", "RIGHT", "INNER", "OUTER", "ON", "GROUP", "BY", "ORDER",
    "HAVING", "AS", "AND", "OR", "NOT", "NULL", "TRUE", "FALSE", "INTO",
    "VALUES", "SET", "CREATE", "TABLE", "DROP", "ALTER", "INDEX", "VIEW",
    "LIMIT", "OFFSET", "DISTINCT", "COUNT", "SUM", "AVG", "MIN", "MAX",
  ]),
};

// Map alias -> canonical key so e.g. `tsx` shares the `ts` keyword set.
const LANG_ALIAS: Record<string, string> = {
  ts: "ts",
  tsx: "ts",
  js: "ts",
  jsx: "ts",
  py: "py",
  go: "go",
  rs: "rs",
  java: "java",
  c: "java",
  cpp: "java",
  cs: "java",
  rb: "py",
  sh: "sh",
  bash: "sh",
  json: "ts",
  yaml: "py",
  html: "ts",
  css: "ts",
  sql: "sql",
  plain: "plain",
};

// Token colours come from `code` of the visual style. In `classic`, strings
// = sand, comments = dim grey-blue, keywords = lavender, numbers =
// peach, types/identifiers default to white.
type Syntax = Record<"text" | "comment" | "string" | "keyword" | "number" | "punctuation", string>;

const MONO_STACK = "ui-monospace, SFMono-Regular, Menlo, Monaco, monospace";

// Tokenise one line. We strip out comment + string spans first (they
// take precedence), then pass the remainder through a word/non-word
// regex to colour keywords / numbers / punctuation.
function tokenise(line: string, langKey: string, syntax: Syntax): Token[] {
  const out: Token[] = [];
  // 1. Comment? Whole-line comment turns the entire line dim.
  // Different prefixes per language family.
  const commentPrefixes: Record<string, string[]> = {
    ts: ["//", "/*"],
    py: ["#"],
    go: ["//"],
    rs: ["//"],
    java: ["//", "/*"],
    sh: ["#"],
    sql: ["--"],
    plain: [],
  };
  const prefixes = commentPrefixes[langKey] ?? [];
  for (const p of prefixes) {
    const idx = line.indexOf(p);
    if (idx === 0) {
      return [{ text: line, color: syntax.comment, italic: true }];
    }
    if (idx > 0) {
      // Inline comment — colour the rest of the line.
      out.push(...tokenise(line.slice(0, idx), langKey, syntax));
      out.push({
        text: line.slice(idx),
        color: syntax.comment,
        italic: true,
      });
      return out;
    }
  }

  // 2. Strings (single, double, backtick). Walk left-to-right peeling
  // off strings; everything between strings goes through the keyword
  // pass.
  const stringRe = /(["'`])(?:\\.|(?!\1).)*\1?/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = stringRe.exec(line))) {
    if (m.index > last) {
      out.push(...keywordPass(line.slice(last, m.index), langKey, syntax));
    }
    out.push({ text: m[0], color: syntax.string });
    last = m.index + m[0].length;
  }
  if (last < line.length) {
    out.push(...keywordPass(line.slice(last), langKey, syntax));
  }
  return out;
}

function keywordPass(s: string, langKey: string, syntax: Syntax): Token[] {
  const set = KEYWORDS[langKey];
  if (!set) return [{ text: s, color: syntax.text }];
  const tokens: Token[] = [];
  // Word boundary regex captures words AND non-word runs as a unit so
  // we never lose whitespace/punct.
  const re = /([A-Za-z_$][\w$]*)|(\d[\d_.]*)|([^\w]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m[1]) {
      tokens.push({
        text: m[1],
        color: set.has(m[1]) ? syntax.keyword : syntax.text,
      });
    } else if (m[2]) {
      tokens.push({ text: m[2], color: syntax.number });
    } else if (m[3]) {
      tokens.push({ text: m[3], color: syntax.punctuation });
    }
  }
  return tokens;
}

const REVEAL_PER_LINE_SEC = 0.08;
const REVEAL_DURATION_SEC = 0.45;

const Line: React.FC<{
  text: string;
  index: number;
  total: number;
  highlighted: boolean;
  dimmed: boolean;
  langKey: string;
  frame: number;
  fps: number;
}> = ({
  text,
  index,
  total,
  highlighted,
  dimmed,
  langKey,
  frame,
  fps,
}) => {
  const { tokens: { code: syntax }, COLORS, pace, still, r, border, accentAt } = useTheme();
  const delaySec = 0.25 + index * REVEAL_PER_LINE_SEC;
  const progress = spring({
    frame: frame - Math.round(delaySec * pace * fps),
    fps,
    config: { damping: 18, stiffness: 140, mass: 0.7 },
    durationInFrames: Math.round(REVEAL_DURATION_SEC * pace * fps),
  });
  const tokens = useMemo(() => tokenise(text, langKey, syntax), [text, langKey, syntax]);

  return (
    <div
      data-slide-el={`code-line-${index + 1}`}
      style={{
        display: "flex",
        alignItems: "baseline",
        opacity: progress * (dimmed ? 0.45 : 1),
        transform: still ? undefined : `translateX(${(1 - progress) * -18}px)`,
        background: highlighted
          ? `linear-gradient(90deg, ${accentAt(0.18)}, ${accentAt(0)})`
          : undefined,
        borderLeft: highlighted
          ? `${border(4)}px solid ${COLORS.accent}`
          : `${border(4)}px solid transparent`,
        padding: "4px 12px",
        borderRadius: r(6),
      }}
    >
      <span
        style={{
          color: syntax.punctuation,
          opacity: 0.55,
          width: 56,
          flexShrink: 0,
          textAlign: "right",
          paddingRight: 18,
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {String(index + 1).padStart(String(total).length, " ")}
      </span>
      <span style={{ flex: 1, whiteSpace: "pre" }}>
        {tokens.map((t, i) => (
          <span
            key={i}
            style={{
              color: t.color,
              fontStyle: t.italic ? "italic" : undefined,
            }}
          >
            {t.text}
          </span>
        ))}
      </span>
    </div>
  );
};

export const Code: React.FC<{ data: CodeData }> = ({ data }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { tokens, classic, COLORS, GLASS_STYLE, headingFont, bodyFont, mono, r, border, glow, accentAt, fadeUp } = useTheme();
  const { code } = tokens;
  const langKey = LANG_ALIAS[data.lang] ?? "plain";
  const highlightSet = useMemo(
    () => new Set((data.highlight ?? []).map((n) => n - 1)),
    [data.highlight],
  );
  const hasFocus = highlightSet.size > 0;

  // Pick a font size that keeps long lines on one line when feasible.
  // Each character at fontSize=36 in a generic mono font averages
  // ~22px wide; the card has ~880px of inner width.
  const longest = data.lines.reduce(
    (acc, l) => Math.max(acc, l.length),
    0,
  );
  const fontSize = longest > 56 ? 28 : longest > 44 ? 32 : 38;

  return (
    <AbsoluteFill
      style={{
        fontFamily: bodyFont,
        padding: 70,
        paddingBottom: CONTENT_BOTTOM_SAFE,
        justifyContent: "center",
      }}
    >
      {data.heading ? (
        <div
          data-slide-el="heading"
          style={{
            ...fadeUp(frame, fps, 0),
            fontFamily: headingFont,
            color: COLORS.text,
            fontWeight: 900,
            fontSize: 64,
            lineHeight: 1.1,
            letterSpacing: "-1px",
            marginBottom: 24,
          }}
        >
          {data.heading}
        </div>
      ) : null}

      {data.filename ? (
        <div
          style={{
            ...fadeUp(frame, fps, 0.05),
            display: "inline-flex",
            alignItems: "center",
            gap: 12,
            padding: "10px 22px",
            borderRadius: r(12),
            backgroundColor: code.bar,
            border: `${border(1)}px solid ${accentAt(0.35)}`,
            // A light style can have dark code, so only `classic` uses the color of other texts here.
            color: classic ? COLORS.text : code.text,
            fontFamily: mono(MONO_STACK),
            fontWeight: 700,
            fontSize: 28,
            alignSelf: "flex-start",
            marginBottom: 12,
            boxShadow: `0 0 24px ${glow(0.25)}`,
          }}
        >
          <span
            style={{
              width: 12,
              height: 12,
              borderRadius: "50%",
              backgroundColor: COLORS.accent,
              boxShadow: `0 0 12px ${glow(0.8)}`,
            }}
          />
          {data.filename}
        </div>
      ) : null}

      <div
        style={{
          ...fadeUp(frame, fps, 0.15),
          ...GLASS_STYLE,
          padding: "28px 24px",
          borderRadius: r(24),
          backgroundColor: code.background,
          border: `${border(1)}px solid ${accentAt(0.22)}`,
          fontFamily: mono(MONO_STACK),
          fontSize,
          lineHeight: 1.45,
          fontWeight: 500,
          color: code.text,
          overflow: "hidden",
        }}
      >
        {data.lines.map((line, i) => (
          <Line
            key={i}
            text={line}
            index={i}
            total={data.lines.length}
            highlighted={highlightSet.has(i)}
            dimmed={hasFocus && !highlightSet.has(i)}
            langKey={langKey}
            frame={frame}
            fps={fps}
          />
        ))}
      </div>
    </AbsoluteFill>
  );
};
