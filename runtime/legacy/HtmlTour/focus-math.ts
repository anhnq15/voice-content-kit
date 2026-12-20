// src/HtmlTour/focus-math.ts

export type Bbox = { x: number; y: number; w: number; h: number };
export type Viewport = { w: number; h: number };
export type Transform = { scale: number; tx: number; ty: number };

export const MAX_SCALE = 2.5;

/**
 * Fit `bbox` into the output viewport with breathing-room padding, and
 * compute the CSS transform (scale + translate) that places the bbox's
 * centre at the centre of the output.
 *
 * Cover-scale FLOOR: the iframe wrapper must always at least cover the
 * output frame in both axes, so the output is never letterboxed by
 * black bands. With the tile-grid HTML pattern (1080-wide root + 9:16
 * tiles) the iframe is 1080 wide → cover.w = 1.0, so the camera can
 * never zoom narrower than native. When the AI maps a segment to a
 * parent container instead of a single tile (huge bbox), the fit-scale
 * would dip well below 1.0 and expose black; clamping to cover keeps
 * the iframe filling the frame, and we just centre on the bbox centre
 * with the chosen region cropped to 9:16.
 *
 * The HTML still owns its own background and palette — clamping to
 * cover doesn't undo HTML-first; it just refuses to "show the HTML
 * smaller than the screen", which is a strict TikTok 9:16 invariant.
 */
export function fitTransform(
  bbox: Bbox,
  iframe: Viewport,
  output: Viewport = { w: 1080, h: 1920 },
  padding = 48,
): Transform {
  const fit = Math.min(
    (output.w - 2 * padding) / bbox.w,
    (output.h - 2 * padding) / bbox.h,
    MAX_SCALE,
  );
  const cover = Math.max(output.w / iframe.w, output.h / iframe.h);
  const scale = Math.max(cover, fit);
  const cx = bbox.x + bbox.w / 2;
  const cy = bbox.y + bbox.h / 2;
  const tx = output.w / 2 - cx * scale;
  const ty = output.h / 2 - cy * scale;
  // Always return a coverage-clamped transform. Centering on a bbox
  // near the iframe edge can push tx/ty past the valid coverage range
  // (iframe edge ends up inside the output rect, exposing the parent
  // black stage). Clamping sacrifices exact centering at edge tiles to
  // keep the 9:16 frame fully filled with iframe content — the user
  // enforces no-letterboxing as a hard invariant.
  return clampTransformToOutput({ scale, tx, ty }, iframe, output);
}

export function lerpTransform(a: Transform, b: Transform, t: number): Transform {
  return {
    scale: a.scale + (b.scale - a.scale) * t,
    tx: a.tx + (b.tx - a.tx) * t,
    ty: a.ty + (b.ty - a.ty) * t,
  };
}

/**
 * Lerp a→b with a subtle scale dip at the midpoint. Pure math, kept for
 * unit-test coverage and possible reuse — NOT used by cameraAtFrame
 * since the camera is now hard-cut between segments (cinematic shutter
 * dip handles the boundary).
 */
export function lerpWithPunch(
  a: Transform,
  b: Transform,
  t: number,
  dip = 0.05,
): Transform {
  const base = lerpTransform(a, b, t);
  const factor = 1 - dip * Math.sin(t * Math.PI);
  return { ...base, scale: base.scale * factor };
}

/**
 * Lerp a→midpoint→b. Pure math, kept for unit-test coverage and possible
 * reuse — NOT used by cameraAtFrame anymore.
 */
export function lerpScenic(
  a: Transform,
  mid: Transform,
  b: Transform,
  t: number,
): Transform {
  if (t <= 0.5) {
    return lerpTransform(a, mid, t * 2);
  }
  return lerpTransform(mid, b, (t - 0.5) * 2);
}

/**
 * Compute a "wide-shot" transform that frames both bboxes at once.
 * Pure math — kept for unit-test coverage; not consumed by cameraAtFrame.
 */
export function midpointTransform(
  aBbox: Bbox,
  bBbox: Bbox,
  iframe: Viewport,
  output: Viewport = { w: 1080, h: 1920 },
  padding = 48,
): Transform {
  const x = Math.min(aBbox.x, bBbox.x);
  const y = Math.min(aBbox.y, bBbox.y);
  const right = Math.max(aBbox.x + aBbox.w, bBbox.x + bBbox.w);
  const bottom = Math.max(aBbox.y + aBbox.h, bBbox.y + bBbox.h);
  const union: Bbox = { x, y, w: right - x, h: bottom - y };
  return fitTransform(union, iframe, output, padding * 1.5);
}

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Deterministic hash of a string → small non-negative integer. Used to
 * pick a per-segment drift variant so every tile gets its own motion
 * without authoring it by hand.
 */
function hashSeed(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

// Subtle ken-burns drift to keep held shots from feeling frozen.
// Variants picked deterministically per segment ID so adjacent segments
// usually differ. Magnitudes are deliberately small — visible but not
// distracting.
//
// Zoom-OUT variants intentionally removed: when a tile's bbox exactly
// matches the output (e.g. 1080×1920 tile on a 1080-wide tile-grid
// page), the fit scale is 1.0 and any sx:-1 drift drops scale below 1
// — the visible region then overflows the tile and uncovers the
// adjacent hidden tiles, painting black bands on the edges. The
// existing cover-floor only guards against the iframe being smaller
// than the output, not against the active tile being smaller. Keeping
// only zoom-IN variants makes drift structurally incapable of exposing
// the neighbour-mask gap regardless of bbox size.
const DRIFT_SCALE_DELTA = 0.04;        // 4% zoom over the hold
const DRIFT_TRANSLATE_PX = 24;          // 24px translate over the hold
type DriftDir = { sx: -1 | 0 | 1; dx: -1 | 0 | 1; dy: -1 | 0 | 1 };
const DRIFT_VARIANTS: DriftDir[] = [
  { sx:  1, dx: -1, dy:  0 }, // zoom-in + drift left
  { sx:  1, dx:  1, dy:  0 }, // zoom-in + drift right
  { sx:  1, dx:  0, dy: -1 }, // zoom-in + drift up
  { sx:  1, dx:  0, dy:  1 }, // zoom-in + drift down
];

function driftFor(segId: string): DriftDir {
  return DRIFT_VARIANTS[hashSeed(segId) % DRIFT_VARIANTS.length];
}

/**
 * Apply per-segment ken-burns drift to a base transform. `progress` is
 * 0..1 over the hold portion of the segment. At progress=0 the result
 * equals the base transform; at progress=1 it has drifted by the full
 * configured magnitudes. Centred on the bbox so the focused element
 * stays roughly framed.
 *
 * Cover-floor: drift can only multiply scale UP from cover, never down.
 * `fitTransform` clamps the base scale to `max(cover, fit)`, and the
 * drift now only multiplies UP (all DRIFT_VARIANTS have sx:1) — but we
 * keep the floor here as defence-in-depth: if a future variant
 * reintroduces sx:-1, a cover-tight iframe would otherwise expose
 * black bands. (Note: this floor protects against iframe-vs-output
 * uncoverage; tile-vs-output uncoverage is prevented upstream by
 * dropping the zoom-out variants — see DRIFT_VARIANTS.) The camera
 * caller still applies clampTransformToOutput on tx/ty afterwards.
 */
function applyHoldDrift(
  base: Transform,
  progress: number,
  bbox: Bbox,
  variant: DriftDir,
  iframe: Viewport,
  output: Viewport,
  intensity = 1,
): Transform {
  const eased = progress * progress * (3 - 2 * progress); // smoothstep
  const scaleMul = 1 + variant.sx * DRIFT_SCALE_DELTA * intensity * eased;
  const cover = Math.max(output.w / iframe.w, output.h / iframe.h);
  const scale = Math.max(cover, base.scale * scaleMul);
  // Re-centre the bbox at the same screen point after scale change, then
  // apply the small translate drift.
  const cx = bbox.x + bbox.w / 2;
  const cy = bbox.y + bbox.h / 2;
  // Where the base placed the bbox centre on screen.
  const screenCx = cx * base.scale + base.tx;
  const screenCy = cy * base.scale + base.ty;
  const tx =
    screenCx - cx * scale + variant.dx * DRIFT_TRANSLATE_PX * intensity * eased;
  const ty =
    screenCy - cy * scale + variant.dy * DRIFT_TRANSLATE_PX * intensity * eased;
  return { scale, tx, ty };
}

/**
 * Constrain a transform so the iframe wrapper always at least covers
 * the output rect — no black bars exposed on any side.
 */
export function clampTransformToOutput(
  t: Transform,
  iframe: Viewport,
  output: Viewport = { w: 1080, h: 1920 },
): Transform {
  const w = iframe.w * t.scale;
  const h = iframe.h * t.scale;
  const tx = Math.max(output.w - w, Math.min(0, t.tx));
  const ty = Math.max(output.h - h, Math.min(0, t.ty));
  return { scale: t.scale, tx, ty };
}

export type CamSegment = {
  id: string;
  bbox: Bbox;
  startFrame: number;
  durationInFrames: number;
  // Scene grouping — see schema.tour.ts. Two adjacent segments with
  // different `scene` values get a longer/more dramatic boundary
  // shutter (cross-scene); same `scene` gets a brief flash dip.
  scene?: string;
  // CSS selector for the tile DOM node inside the iframe. CameraStage
  // uses this to (a) drive per-frame text-reveal animations on `.reveal`
  // children, and (b) mark the active tile so non-active tiles can be
  // hidden — that's what eliminates "neighbouring tile bleed-through"
  // during transitions.
  selector?: string;
  // Optional per-segment HTML page + viewport (mirror of the schema
  // fields with the same names). When set, the camera unmounts the
  // default iframe and mounts this page instead while this segment
  // is active. The bbox/selector then refer to coordinates inside
  // THIS page, not the default page. Both fields default to the
  // tour-level page/viewport (set in CameraStage) when omitted.
  htmlPage?: string;
  viewport?: Viewport;
  // Optional emphasis tag — see schema.tour.ts. CameraStage stamps the
  // active tile with data-tour-emphasis so the matching frame-driven visual
  // treatment can fire.
  emphasis?: "stars" | "focus";
  // Optional 1-based line numbers to highlight on the active tile.
  // CameraStage stamps `data-line-focus="N,M,…"` on the tile and
  // ships CSS that tints matching `<pre data-line>` or `*:nth-child`
  // children. Used for code-tour content.
  lineFocus?: number[];
  // Per-segment camera energy. Undefined preserves the legacy global
  // Ken Burns strength; still disables drift for dense code/UI tiles.
  motion?: "still" | "subtle" | "dynamic";
};

// Text-reveal timing windows over a tile's local progress (0..1).
// During REVEAL_DELAY at the start nothing reveals — that buys the
// shutter time to clear before the items animate in. Between
// REVEAL_DELAY and REVEAL_END items progressively fade/slide in. After
// REVEAL_END everything is shown.
export const REVEAL_DELAY = 0.15;
export const REVEAL_END = 0.7;

/**
 * Continuous "how many items have been revealed" for a `.reveal` container
 * given the tile's local progress (0..1). Returns a fractional number in
 * [0, itemCount]; child k is fully visible when this value ≥ k+1.
 */
export function itemsRevealedAt(
  localProgress: number,
  itemCount: number,
  opts: { delay?: number; end?: number } = {},
): number {
  if (itemCount <= 0) return 0;
  const delay = opts.delay ?? REVEAL_DELAY;
  const end = opts.end ?? REVEAL_END;
  if (localProgress <= delay) return 0;
  if (localProgress >= end) return itemCount;
  const p = (localProgress - delay) / (end - delay);
  return p * itemCount;
}

export type CamOpts = {
  viewport: Viewport;
  output?: Viewport;
  padding?: number;
  // Base transition length used by `transitionInfoAtFrame`. Kept on
  // CamOpts so the camera + shutter share one source of truth.
  transitionFrames: number;
  fps: number;
  // Subtle ken-burns drift during hold portions. Default false so unit
  // tests and minimal cases get the raw fit transforms back. CameraStage
  // turns this on for real renders.
  kenBurns?: boolean;
};

/**
 * Pick the segment index that owns the given frame. Convention:
 *   frame ∈ [s.startFrame, s.startFrame + s.durationInFrames)
 * The boundary frame belongs to the NEXT segment — this is what makes
 * the "hard-cut at boundary" behavior deterministic.
 */
export function pickActiveSegmentIdx(
  frame: number,
  segs: CamSegment[],
): number {
  if (segs.length === 0) return -1;
  if (frame < segs[0].startFrame) return 0;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (frame < s.startFrame + s.durationInFrames) return i;
  }
  return segs.length - 1;
}

/**
 * Per-frame camera transform.
 *
 * HARD-CUT model (since 2026-05-22): the camera no longer interpolates
 * across segment boundaries. At every frame it returns the active
 * segment's fit transform (plus optional ken-burns drift over the
 * segment's hold). Visual smoothing of the boundary is handled OUT-OF-
 * BAND by `CameraStage` via:
 *   - Hiding non-active tiles inside the iframe (data-tour-active="false"
 *     → opacity:0 + visibility:hidden), so the camera position can never
 *     reveal a neighbouring tile.
 *   - A shutter overlay (dip-to-black) covering ±halfWindow frames
 *     around each boundary; same-scene = brief light dip, cross-scene =
 *     longer full dip. See `transitionInfoAtFrame`.
 *   - A subtle motion-blur on the iframe wrapper during the same window.
 *
 * Why hard-cut wins: panning between bbox A and bbox B was the root
 * cause of "I can see this is an HTML page" — neighbouring tiles
 * scrolled through the frame mid-transition. Hard-cut + masking +
 * shutter eliminates the bleed-through entirely while remaining
 * deterministic for headless rendering.
 */
export function cameraAtFrame(
  frame: number,
  segs: CamSegment[],
  opts: CamOpts,
): Transform {
  if (segs.length === 0) {
    return { scale: 1, tx: 0, ty: 0 };
  }
  const output = opts.output ?? { w: 1080, h: 1920 };
  const padding = opts.padding ?? 48;
  const idx = pickActiveSegmentIdx(frame, segs);
  const seg = segs[idx];
  const segT = fitTransform(seg.bbox, opts.viewport, output, padding);

  if (!opts.kenBurns || seg.motion === "still") {
    return segT;
  }

  // Ken-burns drift over the entire segment span (no leadIn/leadOut
  // carve-out — there's no transition window inside the segment now).
  const local = (frame - seg.startFrame) / Math.max(1, seg.durationInFrames);
  const progress = Math.max(0, Math.min(1, local));
  const drifted = applyHoldDrift(
    segT,
    progress,
    seg.bbox,
    driftFor(seg.id),
    opts.viewport,
    output,
    seg.motion === "subtle" ? 0.65 : seg.motion === "dynamic" ? 1.35 : 1,
  );
  return clampTransformToOutput(drifted, opts.viewport, output);
}

// Shutter window scaling. Same-scene boundaries get a brief flash
// (~half the configured base); cross-scene boundaries get the full
// configured length so topic shifts feel deliberate.
export const SAME_SCENE_SHUTTER_RATIO = 0.5;
export const CROSS_SCENE_SHUTTER_RATIO = 1.0;

export type TransitionInfo = {
  // "none"        → not within any boundary's shutter window.
  // "same-scene"  → adjacent segments share the same `scene` value.
  // "cross-scene" → adjacent segments differ in scene (or both undefined
  //                  is treated as cross-scene boundary so the FIRST
  //                  seam between two same-but-implicit groups still
  //                  reads as a transition; see notes below).
  kind: "none" | "same-scene" | "cross-scene";
  // 0 at window start, 0.5 at the boundary frame, 1 at window end.
  progress: number;
  // The frame at which segment `fromIdx` ends and `toIdx` begins.
  boundaryFrame: number;
  fromIdx: number;
  toIdx: number;
};

/**
 * For a given frame, return whether we're inside a transition shutter
 * window and how far through it we are. Pure function — used by
 * CameraStage to drive both the shutter overlay opacity and the
 * iframe wrapper's motion-blur intensity.
 *
 * The window is centred on each boundary (`segs[i].startFrame +
 * segs[i].durationInFrames`) and its full length is:
 *   - `baseTransitionFrames * SAME_SCENE_SHUTTER_RATIO` when both sides
 *     of the boundary share the same `scene` value (a sub-stop within
 *     one topic). A short, light flash is enough to mask the cut.
 *   - `baseTransitionFrames * CROSS_SCENE_SHUTTER_RATIO` otherwise. A
 *     deliberate, longer dip cues "we've moved to a new topic".
 *
 * Same-scene treatment is opt-IN: both sides must explicitly declare
 * the same scene. If either side has `scene === undefined`, the
 * boundary defaults to cross-scene — this matches author intent for
 * older configs that omitted the field (every cut is a topic cut) and
 * keeps the code conservative (when in doubt, dip harder).
 */
export function transitionInfoAtFrame(
  frame: number,
  segs: CamSegment[],
  baseTransitionFrames: number,
): TransitionInfo {
  const NONE: TransitionInfo = {
    kind: "none",
    progress: 0,
    boundaryFrame: 0,
    fromIdx: -1,
    toIdx: -1,
  };
  if (segs.length < 2 || baseTransitionFrames <= 0) return NONE;

  for (let i = 0; i < segs.length - 1; i++) {
    const a = segs[i];
    const b = segs[i + 1];
    const boundary = a.startFrame + a.durationInFrames;
    const sameScene =
      a.scene !== undefined && b.scene !== undefined && a.scene === b.scene;
    const winLen = Math.max(
      1,
      Math.round(
        baseTransitionFrames *
          (sameScene ? SAME_SCENE_SHUTTER_RATIO : CROSS_SCENE_SHUTTER_RATIO),
      ),
    );
    const half = winLen / 2;
    if (frame >= boundary - half && frame <= boundary + half) {
      const span = 2 * half;
      const progress = span > 0 ? (frame - (boundary - half)) / span : 0.5;
      return {
        kind: sameScene ? "same-scene" : "cross-scene",
        progress: Math.max(0, Math.min(1, progress)),
        boundaryFrame: boundary,
        fromIdx: i,
        toIdx: i + 1,
      };
    }
  }
  return NONE;
}

// Visual peaks for the shutter driven from TransitionInfo. Exposed so
// CameraStage and tests stay aligned.
//
// `SHUTTER_PEAK_BLUR_PX` is retained as a public constant but is NOT
// applied to the camera wrapper anymore: at scale (4320×23040 iframe)
// the filter cost spilled across frame budgets and made the captured
// output stutter. The shutter dip alone reads as a clean cut. We keep
// the values exported so tests and any future opt-in motion-blur
// experiments share one source of truth.
// Lowered same-scene peak from 0.65 → 0.4: at 0.65 the dip read as a
// near-full blackout on every sub-cut inside a topic, which looked
// like a flicker/error at TikTok scale. 0.4 is enough darkening to
// mask the bbox swap without telling the viewer "something broke".
// Cross-scene stays at 1.0 — those ARE topic shifts and should feel
// deliberate.
export const SHUTTER_PEAK_OPACITY = {
  "same-scene": 0.4,
  "cross-scene": 1.0,
} as const;

export const SHUTTER_PEAK_BLUR_PX = {
  "same-scene": 4,
  "cross-scene": 12,
} as const;

/**
 * Bell-curve opacity for the shutter overlay. 0 at window edges, peak
 * at the boundary. Caller multiplies by the kind-specific peak.
 */
export function shutterBell(progress: number): number {
  return Math.sin(Math.max(0, Math.min(1, progress)) * Math.PI);
}
