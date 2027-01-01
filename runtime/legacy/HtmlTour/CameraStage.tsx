// src/HtmlTour/CameraStage.tsx

import React, {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AbsoluteFill,
  IFrame,
  delayRender,
  continueRender,
  useCurrentFrame,
  staticFile,
} from "remotion";
import {
  cameraAtFrame,
  itemsRevealedAt,
  pickActiveSegmentIdx,
  shutterBell,
  SHUTTER_PEAK_OPACITY,
  transitionInfoAtFrame,
  type CamSegment,
  type TransitionInfo,
  type Viewport,
} from "./focus-math";
import { useVisualStyle, type VisualStyle } from "../slide/visual-style";
import { alpha, rgbOf } from "../../visual-style.mjs";

const OUTPUT: Viewport = { w: 1080, h: 1920 };

// CSS injected into the iframe head on first load. Three things:
//
// 1. Tile masking via `data-tour-active`. Inactive tiles are hidden so
//    the camera can never reveal a neighbour mid-frame.
//
// 2. Tile-stagger: a continuous `--tile-revealed` variable on the
//    active tile (set per frame from React) drives a fade + slide on
//    each direct child by index. Same pattern as `.reveal` — proven,
//    smooth, and free of the ramp/end clamping issues a per-child
//    division would introduce. NO scale on the children: scale + a
//    free-floating transform-origin caused horizontal wobble at
//    sub-frame resolution; pure fade + Y-translate is clean.
//
// 3. `.reveal` opt-in for nested lists inside a tile. Same math,
//    different scope — author wraps a list in `<div class="reveal">`
//    when they want bullets to stagger after the tile itself has
//    settled.
//
// Everything is `transform-origin: 0 0` so motion is parallel to the
// camera's own origin — no rotational drift between layers.
//
// Kit port: the colors come from the visual style; `classic` gives the legacy
// text. The mask and card over photos and the .fx-glow ring stay fixed, because
// generated pages use none of them.
const injectCss = ({ tokens, lit, shade }: VisualStyle): string => {
  const { mark, tour: { focus, star, pulse } } = tokens.overrides;
  const [first, second, last] = focus;
  // The opacity of a light that swells with --pulse.
  const swell = (opacity: string) => (tokens.emphasis === "flat" ? "0" : `calc(${opacity})`);
  return `
/* Hide the iframe's native scrollbar — at scale it shows up as a
   vertical line. */
html, body { scrollbar-width: none; -ms-overflow-style: none; }
html::-webkit-scrollbar, body::-webkit-scrollbar { display: none; width: 0; height: 0; }

/* Tour tile masking. Default: hidden. */
[data-tour-tile] {
  visibility: hidden;
  opacity: 0;
}
[data-tour-tile][data-tour-active="true"] {
  visibility: visible;
  opacity: 1;
}

/* Tile-stagger entrance. CameraStage sets --tile-revealed on the
   active tile from 0 (just appeared) to N (fully settled) over the
   first ~60% of the segment, where N is the tile's direct child count.
   Each child reveals continuously when --tile-revealed crosses its
   index; same monotonic clamp as .reveal (no per-child ramp shrinkage
   so child #10 doesn't pop in 1/10 the time of child #1). */
[data-tour-tile][data-tour-active="true"] {
  --tile-revealed: 0;
}
[data-tour-tile][data-tour-active="true"] > * {
  --tile-i: 0;
  --tile-t: clamp(0, calc(var(--tile-revealed) - var(--tile-i)), 1);
  opacity: var(--tile-t);
  /* Pure fade + Y-translate. Scale removed — it caused horizontal
     wobble at sub-frame resolution against transform-origin. */
  transform-origin: 0 0;
  transform: translateY(calc((1 - var(--tile-t)) * 18px));
  /* Disable any pre-existing CSS transitions inside the page so the
     reveal is purely frame-driven (Remotion-pure, no animation
     non-determinism). */
  transition: none !important;
  animation: none !important;
}

/* Per-tile entrance variant — buildTileCache stamps each tile with
   data-tour-variant in {up,left,right,zoom} hashed from its selector
   so adjacent tiles rarely share a direction. Avoids the "every tile
   slides up the same way" feel without sacrificing determinism.

   "up" is the default (matches the rule above; left blank for
   compatibility with any tile that might be stamped manually).
   The other variants override only the transform property. */
[data-tour-tile][data-tour-active="true"][data-tour-variant="left"] > * {
  transform: translateX(calc((1 - var(--tile-t)) * -22px));
}
[data-tour-tile][data-tour-active="true"][data-tour-variant="right"] > * {
  transform: translateX(calc((1 - var(--tile-t)) * 22px));
}
[data-tour-tile][data-tour-active="true"][data-tour-variant="zoom"] > * {
  transform-origin: 50% 100%;
  transform: scale(calc(0.92 + 0.08 * var(--tile-t)));
}
[data-tour-tile][data-tour-active="true"] > *:nth-child(1)  { --tile-i: 0; }
[data-tour-tile][data-tour-active="true"] > *:nth-child(2)  { --tile-i: 1; }
[data-tour-tile][data-tour-active="true"] > *:nth-child(3)  { --tile-i: 2; }
[data-tour-tile][data-tour-active="true"] > *:nth-child(4)  { --tile-i: 3; }
[data-tour-tile][data-tour-active="true"] > *:nth-child(5)  { --tile-i: 4; }
[data-tour-tile][data-tour-active="true"] > *:nth-child(6)  { --tile-i: 5; }
[data-tour-tile][data-tour-active="true"] > *:nth-child(7)  { --tile-i: 6; }
[data-tour-tile][data-tour-active="true"] > *:nth-child(8)  { --tile-i: 7; }
[data-tour-tile][data-tour-active="true"] > *:nth-child(9)  { --tile-i: 8; }
[data-tour-tile][data-tour-active="true"] > *:nth-child(10) { --tile-i: 9; }

/* Inner-list reveal (.reveal opt-in). Same math, scoped to a
   .reveal container so authors can sequence bullet rows AFTER
   the tile has settled. */
.reveal { --items-revealed: 0; }
.reveal > *:nth-child(1)  { --i: 0; }
.reveal > *:nth-child(2)  { --i: 1; }
.reveal > *:nth-child(3)  { --i: 2; }
.reveal > *:nth-child(4)  { --i: 3; }
.reveal > *:nth-child(5)  { --i: 4; }
.reveal > *:nth-child(6)  { --i: 5; }
.reveal > *:nth-child(7)  { --i: 6; }
.reveal > *:nth-child(8)  { --i: 7; }
.reveal > *:nth-child(9)  { --i: 8; }
.reveal > *:nth-child(10) { --i: 9; }
.reveal > *:nth-child(11) { --i: 10; }
.reveal > *:nth-child(12) { --i: 11; }
.reveal > * {
  --t: clamp(0, calc(var(--items-revealed) - var(--i)), 1);
  opacity: var(--t);
  transform-origin: 0 0;
  transform: translateY(calc((1 - var(--t)) * 22px));
  transition: none !important;
  animation: none !important;
}

/* === Image hero tile helpers (Option B) ============================
   Three classes the prompt instructs the AI to emit. Behaviour is
   defined HERE (one source of truth) so authors only opt in by class
   name. All animation is driven from the existing --tile-revealed
   variable so it stays frame-deterministic for headless render —
   no CSS transitions or keyframes (those would render non-
   deterministically frame-by-frame in Chromium headless).
   ================================================================ */

/* Full-bleed background image. Pinned to the tile's bounds with
   object-cover so any image aspect drops in cleanly. The .fx-bg /
   .fx-mask classes are direct children of the tile, which means the
   tile-stagger rule above (the > * selector) would fade and translate
   them. We kill those overrides here so the background stays solid
   from frame 0 — only the foreground (.reveal) inside the tile uses
   stagger. transform:none is overridden again by .fx-zoom-in below
   for the image (allowed: .fx-zoom-in only sets transform with
   !important, so opacity:1 from this rule still wins). */
[data-tour-tile][data-tour-active="true"] > .fx-bg,
[data-tour-tile][data-tour-active="true"] > .fx-mask {
  opacity: 1 !important;
  transform: none;
}
.fx-bg {
  position: absolute !important;
  inset: 0 !important;
  width: 100% !important;
  height: 100% !important;
  object-fit: cover !important;
  z-index: 0;
}

/* Gradient mask: transparent across the upper half so any image
   detail there reads fully, then ramps to ~60% black at the very
   bottom — just enough contrast for the heading + body text that
   sits over the bottom strip, without flattening a screenshot's
   middle section into a grey wash. Lowered from the previous
   85%-from-bottom mask which was fine for photography but
   obliterated structured screenshots (GitHub README, dashboards).
   If a specific tile needs a heavier mask for legibility, override. fx-mask inline on that tile or add a tile-scoped CSS rule. */
.fx-mask {
  position: absolute !important;
  inset: 0 !important;
  background: linear-gradient(
    to top,
    rgba(0, 0, 0, 0.60) 0%,
    rgba(0, 0, 0, 0.35) 25%,
    rgba(0, 0, 0, 0.10) 55%,
    rgba(0, 0, 0, 0)    80%
  );
  z-index: 1;
  pointer-events: none;
}

/* === Image-bg tile layout & foreground card ====================
   When a tile contains an .fx-bg image background, two readability
   problems show up in practice:
   - Authors typically write the section with justify-end so the
     foreground sits at the bottom of the frame, but the bottom
     strip of the image is often the most detailed part (white
     panels, code, charts), wrecking contrast.
   - Even centered, white text on top of a busy screenshot is hard
     to read; .fx-mask helps but cannot darken enough without
     obliterating the image.
   Fix both UNIFORMLY here so the AI page generator (or hand-
   written HTML) does not need to remember per-tile card markup:
   1. Force justify-content:center on any image-bg tile so the
      foreground lands in the middle of the frame regardless of the
      author's flex alignment.
   2. Wrap every direct child that is not .fx-bg/.fx-mask in a
      semi-transparent dark card — gives heading/caption a solid
      backdrop. We add it via CSS (not HTML) so old generated pages
      pick it up retroactively.
   Uses :has() — Chromium 105+, well within Remotion's bundled
   Chrome range. */
[data-tour-tile]:has(> .fx-bg) {
  justify-content: center !important;
}
[data-tour-tile]:has(> .fx-bg) > *:not(.fx-bg):not(.fx-mask) {
  background-color: rgba(0, 0, 0, 0.75);
  border-radius: 1.5rem;
  padding: 2.5rem;
  border: 1px solid rgba(255, 255, 255, 0.10);
}

/* Slow zoom-in tied to --tile-revealed. We use child count >= 1
   on the active tile to drive a 1.05 → 1.10 scale across the tile's
   reveal window (same window the in-tile stagger runs over).
   transform-origin: center center so it zooms into the middle of
   the image, not a corner.

   --tile-revealed is the SAME var the tile-stagger uses, but here we
   normalise to [0,1] regardless of child count by dividing by a
   reasonable cap (4). Since --tile-revealed grows linearly from 0
   to childCount, dividing by 4 gives a safe normalisation that hits
   1.0 well before the reveal completes (most hero tiles have 3-5
   direct children).

   "important" on transform because the tile-stagger > * rule
   targets the same direct child with the same specificity and would
   otherwise win on cascade order. */
[data-tour-tile][data-tour-active="true"] .fx-zoom-in {
  --zoom-progress: clamp(0, calc(var(--tile-revealed, 0) / 4), 1);
  transform-origin: center center;
  transform: scale(calc(1.05 + 0.05 * var(--zoom-progress))) !important;
  transition: none !important;
  animation: none !important;
}

/* Soft glow ring around a tile — opt-in for a callout/highlight tile.
   Scoped to active so it doesn't bleed when the tile is hidden. */
[data-tour-tile][data-tour-active="true"].fx-glow,
[data-tour-tile][data-tour-active="true"] .fx-glow {
  box-shadow: 0 0 80px 20px rgba(255, 165, 0, 0.18);
}

/* Metric focus — preferred over a full-tile hand-drawn circle for evidence
   segments. The config uses emphasis:"focus"; normal stat tiles need no
   extra markup, while a number inside prose can opt in with
   .fx-focus-target. The target enters with the tile's existing reveal. */
[data-tour-tile][data-tour-active="true"][data-tour-emphasis="focus"] .ds-stat,
[data-tour-tile][data-tour-active="true"][data-tour-emphasis="focus"] .fx-focus-target {
  display: inline-block;
  white-space: nowrap;
  padding-bottom: 14px;
  background-image: linear-gradient(90deg, ${first} 0%, ${second} 48%, ${last} 100%);
  background-repeat: no-repeat;
  background-position: left bottom;
  background-size: 100% 7px;
  text-shadow: 0 0 26px ${lit(alpha(first, 0.42))},
    0 0 54px ${lit(alpha(last, 0.22))};
  filter: drop-shadow(0 0 10px ${lit(alpha(first, 0.48))})
    drop-shadow(0 0 18px ${lit(alpha(last, 0.25))});
  transition: none !important;
  animation: none !important;
}

/* === Line-focus inside a code tile ================================
   Authors set lineFocus: [3, 7, 8] on a segment to call out specific
   lines of code inside the focused tile. CameraStage stamps
   data-line-focus="3,7,8" onto the active tile. The CSS below tints
   matching pre/code/div children at those 1-based positions, dimming
   the rest. Each line element should carry data-line="N" so the AI
   prompt can emit them; matched ones get the .line-focus class which
   lights them up.
   ================================================================ */
[data-tour-tile][data-line-focus] [data-line] {
  opacity: 0.4;
  transition: none !important;
}
[data-tour-tile][data-line-focus] [data-line].line-focus {
  opacity: 1;
  background-color: ${alpha(mark, 0.14)};
  border-left: 4px solid ${mark};
  padding-left: 6px;
  margin-left: -10px;
}

/* === Stars-emphasis pulse =========================================
   Author tags a segment with emphasis: "stars" (or
   inject-repo-pages.mjs auto-detects it from narration). CameraStage
   stamps that segment's anchor tile with data-tour-emphasis="stars"
   AND drives a frame-deterministic --pulse variable from 0..1 that
   cycles every ~1s for the duration of the hold (computed in JS so
   we don't depend on CSS modulo support).

   What it does, visually:
   - A bright amber/gold ring scales 1.0 → 1.05 and back to 1.0
   - Tile gets a glowing box-shadow that swells and fades
   - Number content (any element with class .stars-count) pulses
     in size (1.0 → 1.10 → 1.0)

   Why not a CSS @keyframes animation: would render
   non-deterministically frame-by-frame in headless Chromium.
   ================================================================ */
[data-tour-tile][data-tour-active="true"][data-tour-emphasis="stars"] {
  --pulse: 0;
  box-shadow: 0 0 calc(20px + 60px * var(--pulse))
    calc(8px + 16px * var(--pulse))
    rgba(${rgbOf(pulse)}, ${swell("0.10 + 0.30 * var(--pulse)")});
}

/* Optional opt-in inside the tile: any element marked .stars-count
   gets a synchronised number-pulse. The tour author (or AI prompt)
   wraps the star count in <span class="stars-count">...</span>
   when authoring text-content tiles for repo scenes. */
[data-tour-tile][data-tour-active="true"][data-tour-emphasis="stars"] .stars-count {
  display: inline-block;
  transform: scale(calc(1 + 0.10 * var(--pulse, 0)));
  transform-origin: center center;
  color: ${star};
  text-shadow:
    0 0 calc(8px + 32px * var(--pulse, 0)) rgba(${rgbOf(star)}, ${swell("0.4 + 0.5 * var(--pulse, 0)")}),
    0 0 4px ${shade(0.6)};
  transition: none !important;
  animation: none !important;
}
`;
};

// Per-tile DOM lookup cache. Built ONCE on iframe load so per-frame
// updates never call querySelector again — that was the biggest
// contributor to the "giật" feeling, since each frame triggered a
// full style recalc on every tile lookup.
type TileEntry = {
  el: HTMLElement;
  // Number of *visible* direct children, used as the upper bound for
  // --tile-revealed. We snapshot this at build time; tiles inside the
  // iframe don't change child count once Chart.js settles.
  childCount: number;
  // Optional `.reveal` containers nested inside this tile, with their
  // own child counts so we can drive --items-revealed without another
  // querySelector at runtime.
  reveals: Array<{ el: HTMLElement; childCount: number }>;
};

function buildTileCache(
  doc: Document,
  segments: CamSegment[],
): Map<string, TileEntry> {
  const map = new Map<string, TileEntry>();
  for (const seg of segments) {
    if (!seg.selector || map.has(seg.selector)) continue;
    let el: HTMLElement | null = null;
    try {
      el = doc.querySelector<HTMLElement>(seg.selector);
    } catch {
      continue;
    }
    if (!el) continue;
    el.setAttribute("data-tour-tile", "");
    // Per-tile entrance variant — deterministic hash on the selector
    // so the same tile always uses the same variant across renders,
    // and adjacent tiles usually differ. "up" is the default and
    // shares the base CSS rule (no override needed). Dropped "zoom"
    // from the pool: scale-based entrance vs the three translate
    // variants made adjacent tiles look like they came from different
    // animation systems; the CSS rule for it is kept below so a
    // future tile can opt in manually via data-tour-variant="zoom".
    const VARIANTS = ["up", "left", "right"];
    let h = 0;
    for (let i = 0; i < seg.selector.length; i++) {
      h = (Math.imul(31, h) + seg.selector.charCodeAt(i)) | 0;
    }
    el.setAttribute("data-tour-variant", VARIANTS[Math.abs(h) % VARIANTS.length]);
    const reveals = Array.from(el.querySelectorAll<HTMLElement>(".reveal")).map(
      (r) => ({ el: r, childCount: r.children.length }),
    );
    map.set(seg.selector, {
      el,
      childCount: el.children.length,
      reveals,
    });
  }
  return map;
}

// ─── Multi-page tour grouping ───────────────────────────────────────
//
// Each segment can opt into its own `htmlPage` + `viewport`; consecutive
// segments sharing the same effective page form a "page run" that mounts
// one iframe. Cross-page boundaries get the same shutter dip as any
// other boundary (transitionInfoAtFrame is computed on the FULL
// segment list, not per page run, so the shutter never misses a seam).
//
// Why "consecutive same-page → one run" rather than "one run per
// distinct page": coalescing keeps the iframe count minimal and means
// a typical use case (most tiles on the default page, a handful of
// segments deep-diving into a saved github page, then back to the
// default) only spawns one iframe per distinct visit, not one per
// segment. Determinism: the run order is the segment order.
type PageRun = {
  htmlPage: string;
  viewport: Viewport;
  segments: CamSegment[];
  startFrame: number;
  endFrame: number;
};

function groupByPage(
  segments: CamSegment[],
  defaultPage: string,
  defaultViewport: Viewport,
): PageRun[] {
  if (segments.length === 0) return [];
  const runs: PageRun[] = [];
  let cur: PageRun | null = null;
  for (const seg of segments) {
    const page = seg.htmlPage ?? defaultPage;
    const viewport = seg.viewport ?? defaultViewport;
    const segEnd = seg.startFrame + seg.durationInFrames;
    if (cur && cur.htmlPage === page) {
      cur.segments.push(seg);
      cur.endFrame = segEnd;
      continue;
    }
    cur = {
      htmlPage: page,
      viewport,
      segments: [seg],
      startFrame: seg.startFrame,
      endFrame: segEnd,
    };
    runs.push(cur);
  }
  return runs;
}

function pickActivePageRunIdx(frame: number, runs: PageRun[]): number {
  if (runs.length === 0) return -1;
  if (frame < runs[0].startFrame) return 0;
  for (let i = 0; i < runs.length; i++) {
    if (frame < runs[i].endFrame) return i;
  }
  return runs.length - 1;
}

// ─── PageStage: single iframe + camera for ONE page run ─────────────
//
// Renders the iframe for `pageRun.htmlPage`, drives the in-iframe
// reveal/tile cache the same way the legacy single-page CameraStage
// did, and applies the camera transform computed against
// `pageRun.segments`. When inactive, the wrapper hides via
// display:none so it stops compositing — but the iframe stays
// mounted, so subsequent activations don't re-load the page.
//
// `transition` is computed once at the parent level (over the FULL
// segment list) so cross-page boundaries get a clean shutter just
// like in-page ones. Each PageStage applies the cinematic kick
// (jitter+filter) only when it's the active page.
const PageStage: React.FC<{
  pageRun: PageRun;
  active: boolean;
  transition: TransitionInfo;
  padding: number;
  transitionFrames: number;
  fps: number;
  // Optional: enable subtle ken-burns drift on every held tile in
  // this page. Forwarded to `cameraAtFrame` so the hold portion
  // gets a deterministic per-segment drift instead of a frozen
  // hard-cut. Defaults to false so older tours keep their look.
  kenBurns?: boolean;
  // Theme variant stamped onto the iframe <body> as data-theme so ds.css
  // [data-theme="…"] re-skins the page. Defaults to "repo" (base look).
  theme?: "repo" | "stat" | "terminal";
}> = ({
  pageRun,
  active,
  // The Remotion lint rule fires on this prop because `progress`
  // inside TransitionInfo is frame-derived; we receive it from the
  // parent so all PageStages stay in lockstep. Acceptable since the
  // parent itself reads useCurrentFrame() at the top of the render
  // pass.
  // eslint-disable-next-line @remotion/non-pure-animation
  transition,
  padding,
  transitionFrames,
  fps,
  kenBurns = false,
  theme = "repo",
}) => {
  // Read frame here (not via prop) to satisfy Remotion's
  // non-pure-animation lint — it expects every frame-derived value
  // to trace back to useCurrentFrame() in the SAME component, even
  // though passing a frame prop is mathematically equivalent. Cheap
  // since useCurrentFrame is just a context read.
  const globalFrame = useCurrentFrame();
  const visualStyle = useVisualStyle();
  const segments = pageRun.segments;
  const iframeViewport = pageRun.viewport;

  const [handle] = useState(() =>
    delayRender(`HtmlTour iframe ${pageRun.htmlPage}`),
  );
  const released = useRef(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const cssInjected = useRef(false);
  const tileCache = useRef<Map<string, TileEntry> | null>(null);
  // Track which segments array the cache was built against. When the
  // reference changes (Studio scrub or hot-reload re-passes a new
  // array) we rebuild the cache so a stale selector list doesn't
  // leak `data-tour-tile`/`data-tour-active` attributes onto tiles
  // that no longer belong to any segment. Without this, the stale
  // cache also tries to write `--tile-revealed` to elements that
  // were removed from the segment list, masking authoring mistakes.
  const cacheBuiltFor = useRef<CamSegment[] | null>(null);

  const onLoad = useCallback(() => {
    if (released.current) return;
    released.current = true;
    const doc = iframeRef.current?.contentDocument;
    if (doc && !cssInjected.current) {
      cssInjected.current = true;
      // Kit port: the page arrives with ds.css, Be Vietnam Pro and its
      // Tailwind utilities compiled in (src/services/media/tour-design.mjs),
      // so the Tailwind browser runtime and the ds.css link legacy injected
      // here are not needed. The rest of the injection is unchanged.
      const style = doc.createElement("style");
      style.textContent = injectCss(visualStyle);
      doc.head.appendChild(style);
      doc.body.setAttribute("data-theme", theme);
    }
    // 1500ms warmup AFTER injection so the Tailwind browser runtime has time
    // to load, scan the DOM and generate its stylesheet, and the data-tour-tile
    // visibility is applied, before frame capture. Raised from 800ms now that
    // Tailwind is injected here (and must fetch + JIT) rather than parsed from a
    // <head> <script>. Each PageStage holds its own delayRender, so the
    // multi-page case still stalls only until the SLOWEST page is ready.
    setTimeout(() => continueRender(handle), 1500);
  }, [handle, theme, visualStyle]);

  const t = useMemo(
    () =>
      cameraAtFrame(globalFrame, segments, {
        viewport: iframeViewport,
        output: OUTPUT,
        padding,
        transitionFrames,
        fps,
        kenBurns,
      }),
    [globalFrame, segments, iframeViewport, padding, transitionFrames, fps, kenBurns],
  );

  // Drive the in-iframe reveal/active state ONLY while this page is
  // active. Inactive pages keep their last applied state under
  // display:none, so nothing re-paints when we're not on screen.
  useLayoutEffect(() => {
    if (!active) return;
    const doc = iframeRef.current?.contentDocument;
    if (!doc || !released.current) return;

    if (!tileCache.current || cacheBuiltFor.current !== segments) {
      // Strip stale tour attributes from tiles in the previous segment
      // list before rebuilding — otherwise a removed segment's
      // selector keeps data-tour-active="false" applied, and the
      // CSS rule that hides inactive tiles makes that DOM node
      // invisible to the new tour. Clearing here is cheap because
      // the cache itself records exactly which elements were stamped.
      if (tileCache.current) {
        for (const entry of tileCache.current.values()) {
          entry.el.removeAttribute("data-tour-tile");
          entry.el.removeAttribute("data-tour-active");
          entry.el.removeAttribute("data-tour-variant");
          entry.el.removeAttribute("data-tour-emphasis");
          entry.el.removeAttribute("data-line-focus");
          entry.el.style.removeProperty("--tile-revealed");
          entry.el.style.removeProperty("--pulse");
          for (const r of entry.reveals) {
            r.el.style.removeProperty("--items-revealed");
          }
        }
      }
      tileCache.current = buildTileCache(doc, segments);
      cacheBuiltFor.current = segments;
    }
    const cache = tileCache.current;

    const activeIdx = pickActiveSegmentIdx(globalFrame, segments);

    const seg = segments[activeIdx];
    const continuesTile = !!seg?.selector && segments[activeIdx - 1]?.selector === seg.selector;
    const local = seg ? (globalFrame - seg.startFrame) / Math.max(1, seg.durationInFrames) : 0;

    // Multiple narration segments can share one tile. Each tile gets one
    // update per frame, driven by the active segment alone.
    for (const [selector, entry] of cache) {
      const isActive = selector === seg?.selector;
      const want = isActive ? "true" : "false";
      if (entry.el.getAttribute("data-tour-active") !== want) {
        entry.el.setAttribute("data-tour-active", want);
      }

      // Emphasis stamp (e.g. "stars") drives the pulse CSS rule on
      // the active tile only — strip from inactive tiles so the
      // glow doesn't bleed during cross-fades. We only set it on
      // the segment that's currently active; if multiple segments
      // share the same selector (rare, but possible), the active
      // one wins.
      const emphasisAttr =
        isActive ? seg?.emphasis ?? null : null;
      if (emphasisAttr) {
        if (entry.el.getAttribute("data-tour-emphasis") !== emphasisAttr) {
          entry.el.setAttribute("data-tour-emphasis", emphasisAttr);
        }
      } else if (entry.el.hasAttribute("data-tour-emphasis")) {
        entry.el.removeAttribute("data-tour-emphasis");
      }

      // Line-focus stamp + .line-focus class on the matching
      // children. Only the ACTIVE segment owns this state — other
      // tiles' children stay neutral. We always clear the attr +
      // class on inactive tiles so a stale focus from a previous
      // frame doesn't carry over.
      if (isActive && seg?.lineFocus?.length) {
        const focusList = seg.lineFocus.join(",");
        if (entry.el.getAttribute("data-line-focus") !== focusList) {
          entry.el.setAttribute("data-line-focus", focusList);
        }
        const focusSet = new Set(seg.lineFocus.map(String));
        const lineEls = entry.el.querySelectorAll<HTMLElement>("[data-line]");
        lineEls.forEach((lineEl) => {
          const n = lineEl.getAttribute("data-line") ?? "";
          const want = focusSet.has(n);
          const has = lineEl.classList.contains("line-focus");
          if (want && !has) lineEl.classList.add("line-focus");
          else if (!want && has) lineEl.classList.remove("line-focus");
        });
      } else {
        if (entry.el.hasAttribute("data-line-focus")) {
          entry.el.removeAttribute("data-line-focus");
          entry.el
            .querySelectorAll<HTMLElement>("[data-line].line-focus")
            .forEach((el) => el.classList.remove("line-focus"));
        }
      }

      const tileRevealed = isActive
        ? continuesTile ? entry.childCount : itemsRevealedAt(local, entry.childCount, { delay: 0, end: 0.6 })
        : 0;
      entry.el.style.setProperty("--tile-revealed", String(tileRevealed));

      // Stars pulse: only on the active emphasis segment. Frame-driven
      // sin so the value is fully deterministic — each frame produces
      // the same --pulse value across re-renders. Period chosen so the
      // viewer sees ~2-3 pulses over a typical 5-8s held tile.
      if (isActive && seg?.emphasis === "stars") {
        const PULSE_PERIOD_SEC = 1.2;
        const localSec = (globalFrame - seg.startFrame) / fps;
        const phase = (localSec % PULSE_PERIOD_SEC) / PULSE_PERIOD_SEC;
        // |sin(phase * π)| ∈ [0,1], symmetric swell-and-recede.
        const pulse = Math.sin(phase * Math.PI);
        entry.el.style.setProperty("--pulse", pulse.toFixed(3));
      } else if (entry.el.style.getPropertyValue("--pulse")) {
        entry.el.style.removeProperty("--pulse");
      }

      for (const r of entry.reveals) {
        const revealed = isActive
          ? continuesTile ? r.childCount : itemsRevealedAt(local, r.childCount)
          : 0;
        r.el.style.setProperty("--items-revealed", String(revealed));
      }
    }
  }, [active, globalFrame, segments, fps]);

  // Cinematic kick — only on the active page during cross-scene
  // boundaries. Inactive pages aren't visible so the kick never
  // bleeds across.
  const bell =
    active && transition.kind !== "none"
      ? shutterBell(transition.progress)
      : 0;
  const cinematicKickPx =
    active && transition.kind === "cross-scene" ? bell * 3 : 0;
  const cinematicKickFilter =
    active && transition.kind === "cross-scene"
      ? `saturate(${1 + bell * 0.3}) contrast(${1 + bell * 0.15})`
      : undefined;

  return (
    <AbsoluteFill
      style={{
        width: OUTPUT.w,
        height: OUTPUT.h,
        overflow: "hidden",
        // Inactive pages stay mounted but hidden — keeps the iframe
        // alive so re-activation doesn't re-load (which would reset
        // any frame-deterministic state Chart.js might have settled).
        display: active ? "block" : "none",
      }}
    >
      <div
        style={{
          width: iframeViewport.w,
          height: iframeViewport.h,
          transformOrigin: "0 0",
          transform: `translate3d(${t.tx + cinematicKickPx}px, ${t.ty}px, 0) scale(${t.scale})`,
          willChange: "transform",
          filter: cinematicKickFilter,
        }}
      >
        <IFrame
          ref={iframeRef}
          src={staticFile(pageRun.htmlPage)}
          onLoad={onLoad}
          style={{
            width: iframeViewport.w,
            height: iframeViewport.h,
            border: 0,
            display: "block",
          }}
        />
      </div>
    </AbsoluteFill>
  );
};

// ─── CameraStage (orchestrator) ─────────────────────────────────────
export const CameraStage: React.FC<{
  htmlPage: string;
  iframeViewport: Viewport;
  segments: CamSegment[];
  transitionFrames: number;
  padding: number;
  fps: number;
  // Optional: enable subtle ken-burns drift on every held tile. When
  // omitted, defaults to false to preserve the existing hard-cut feel
  // for older tours. Plumbed down to the per-page CameraStage which
  // forwards it to `cameraAtFrame`. See schema.tour.ts → kenBurns.
  kenBurns?: boolean;
  // Theme variant stamped onto the iframe <body> as data-theme so ds.css
  // [data-theme="…"] re-skins the page. Defaults to "repo" (base look).
  theme?: "repo" | "stat" | "terminal";
}> = ({
  htmlPage,
  iframeViewport,
  segments,
  transitionFrames,
  padding,
  fps,
  kenBurns = false,
  theme = "repo",
}) => {
  const frame = useCurrentFrame();
  const { vignette, shutter } = useVisualStyle().tokens.overrides.tour;

  const runs = useMemo(
    () => groupByPage(segments, htmlPage, iframeViewport),
    [segments, htmlPage, iframeViewport],
  );
  const activeRunIdx = pickActivePageRunIdx(frame, runs);

  const transition = useMemo(
    () => transitionInfoAtFrame(frame, segments, transitionFrames),
    [frame, segments, transitionFrames],
  );

  // Shutter (dip-to-black) at boundaries — drawn at the orchestrator
  // level so it blankets EVERY boundary, including cross-page ones.
  // Bell-shaped over the transition window so the boundary frame
  // itself is fully opaque.
  const bell =
    transition.kind === "none" ? 0 : shutterBell(transition.progress);
  const shutterOpacity =
    transition.kind === "none"
      ? 0
      : bell * SHUTTER_PEAK_OPACITY[transition.kind];

  return (
    <AbsoluteFill
      style={{ width: OUTPUT.w, height: OUTPUT.h, overflow: "hidden" }}
    >
      {runs.map((run, i) => (
        <PageStage
          // Keying on the page path keeps a given iframe alive across
          // re-activations (Studio scrubbing, render re-mount). Two
          // runs that load the same page would share the key — that's
          // OK because their content is identical; React reconciles
          // and reuses the iframe. Using the index instead would
          // remount on every Studio edit and reset Chart.js state.
          key={`${i}-${run.htmlPage}`}
          pageRun={run}
          active={i === activeRunIdx}
          transition={transition}
          padding={padding}
          transitionFrames={transitionFrames}
          fps={fps}
          kenBurns={kenBurns}
          theme={theme}
        />
      ))}

      {/* Static vignette — covers the rectangle border between tiles
          if anything ever leaks past the mask, and adds production
          gloss. Pointer-events off so it doesn't interfere with
          Remotion Studio interaction. */}
      <AbsoluteFill
        style={{
          background:
            `radial-gradient(ellipse at center, transparent 55%, ${alpha("#000000", vignette)} 100%)`,
          pointerEvents: "none",
          zIndex: 5,
        }}
      />

      {shutterOpacity > 0 ? (
        <AbsoluteFill
          style={{
            backgroundColor: shutter,
            opacity: shutterOpacity,
            pointerEvents: "none",
            zIndex: 6,
          }}
        />
      ) : null}
    </AbsoluteFill>
  );
};
