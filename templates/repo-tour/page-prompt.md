# Generate a 9:16 scene-based slideshow HTML from a research script

You are designing a vertical HTML page that will be *toured* by a
video camera. The page is structured as **scenes**, where each scene
is a major topic (a "header"). Inside a scene are multiple **tiles**,
one per narration unit. The camera glides quickly between tiles in
the same scene (continuous topic), and does a longer transition
between scenes (new topic).

> **EXECUTION RULE**: Respond in a single turn with ONLY the requested HTML output. Do NOT call any tools (`run_command`, `read_file`, `write_to_file`, `search_web`, `call_mcp_tool`, etc.) and do NOT access the filesystem or network.

## Target language (Mandatory)

Before this prompt the caller appends a line like `TARGET LANG: vi` or
`TARGET LANG: en`. That single token decides every visible tile string:

- **`TARGET LANG: vi`** — every tile, label, heading, body line, footer
  is in **Vietnamese**. Set `<html lang="vi">` in the head.
  - Keep technical terms verbatim in English (`Redis`, `JOIN`,
    `Knowledge Graph`, `OAuth`) — they're proper nouns. Surrounding
    sentences are Vietnamese.
  - Numbers stay as digits (`23K`, `99%`, `2.5×`).
- **`TARGET LANG: en`** — every tile string is **English**. Set
  `<html lang="en">` in the head.
  - Same number/digit rule.

You MUST NOT mix languages on a tile or between tiles within one page.
A page is either Vietnamese-with-English-tech-terms (vi) or English
(en). If the input script is Vietnamese but TARGET LANG is en, translate
faithfully — and vice versa. Tile labels, headings, body sentences,
badge text, and any visible string follow the directive without
exception.

If TARGET LANG is missing (legacy callers), default to **vi**.

## Target theme (Mandatory)

The caller appends `TARGET THEME: repo | stat | terminal`. The page structure,
scenes, tiles and `.ds-*` classes are IDENTICAL across themes — a CSS variant
re-skins them at render. This directive only changes which components/copy you
FAVOUR:

- **`repo`** (default): current behaviour. Balanced mix of tiles.
- **`stat`**: open the intro scene with a source-backed `ds-stat` when it
  illustrates the main point, and prefer `ds-stat` for quantified claims.
- **`terminal`**: on the hero + feature tiles, frame the key line as a shell
  interaction — a mono `$ <command>` line and a `✓ <result>` line above the
  `ds-title` (still using normal tiles/classes; no new classes).

Never change the tile/scene/`data-scene` structure or invent classes for a
theme — only the emphasis above.

The first tile is the visual hook. Use a short headline anchored in a
specific problem, supported result, or visible example. Show the relevant
subject and preserve the context of any number. Choose a point that the
following tiles explain or demonstrate. Apply the GitHub intro composition
when required and give its main hook headline that same editorial focus.

Think of it like:

> Scene 1 (Intro: the main point)
>   • Tile 1: hero / title
>   • Tile 2: supporting fact
>   • Tile 3: supporting example
>
> Scene 2 (Repo #1: OpenHuman)
>   • Tile 4: header card with name + rank
>   • Tile 5: stat / 23K stars
>   • Tile 6: feature 1
>   • Tile 7: feature 2
>   • Tile 8: closing line
>
> Scene 3 (Repo #2: Karpathy Skills) — same pattern
> Scene 4 (Repo #3: RTK) — same pattern
> Scene 5 (Outro / CTA)

## Hard requirements (validated)

1. Output only valid HTML, first line `<!DOCTYPE html>`, no markdown
   fences, no commentary.
2. **Styles are compiled in.** The kit adds `ds.css`, the Be Vietnam Pro
   font and the Tailwind utilities your classes use when it bakes the page.
   Do not emit `<script>` or `<link>` tags.
3. **No SVG. No Mermaid. No JS interactivity.** Static page.
4. **Root wrapper:** `<main id="all-scenes" class="flex flex-col
   items-start gap-0 mx-auto">`. Scenes stack vertically with NO gap
   between them; main has no fixed width so horizontal scenes can
   extend past 1080.
5. **Scenes:** each major topic gets `<article class="scene"
   id="scene-NAME">` with `gap-0` between tiles inside. Internal
   layout VARIES per scene (see Scene Layout Variety below) — vertical
   column, horizontal row, or 2×2 grid. Vary across scenes so the
   camera doesn't always pan in the same direction.
6. **Tiles:** each `<section id="tile-N" data-scene="NAME">` is one
   narration unit. N is sequential across the whole page (1, 2, 3…),
   `data-scene` matches the enclosing scene id (the NAME part).
7. **Every tile has `aspect-[9/16] w-[1080px]` + `rounded-none`** so
   it equals 1080×1920 and butts directly against the next tile —
   no rounded corners exposing the body background as a black gap
   when the camera pans across the boundary. The explicit `w-[1080px]`
   is REQUIRED because the main wrapper no longer fixes child width.
8. **Tile count:** 8 to 14 tiles for a short video (2–3 minutes); **hard
   maximum 14 tiles per page** — never exceed 14 `<section id="tile-N">`
   elements on a single page.

## Design System (mandatory)

The page MUST wear the shared "AIDEV dark-tech" brand via `public/ds.css`
(linked above). Do not invent colors.

**Background:** keep the existing dark body background
(`body { background: radial-gradient(ellipse at top, #1C1917 0%, #0B0F1A 60%); }`).
Do not set any other page/scene background. `ds.css` styles foreground only.

**Palette — use ONLY these (via the classes below, not raw hex):**
- Titles: silver gradient — class `ds-title`.
- Primary accent: orange `#FF7A2F` (stats, eyebrow dot, bullets, trending).
- Secondary accent: teal `#2DD4BF`/`#5EEAD4` (one highlight card per scene max).
- Functional ONLY: green `#6EE7B7` = good/✓, red `#FDA4AF` = bad/✗.
- Text: `#E8EDF5` primary, `#8A93A3` secondary.

**Forbidden:** ad-hoc Tailwind color utilities for foreground text/borders
(`text-blue-300`, `text-amber-400`, `bg-indigo-500/15`, `text-orange-400`,
etc.). Tailwind is for LAYOUT ONLY (flex, grid, gap, w-/h-, p-/m-, items-,
justify-). All color/type/surfaces come from `.ds-*`.

**Component vocabulary (compose tiles from these):**

| Need | Class | Notes |
|------|-------|-------|
| section kicker | `ds-eyebrow` | uppercase pill w/ glowing dot |
| hero title | `ds-title` | put the big short word/number here |
| meta chip | `ds-badge` (+ `ds-badge--mono` for IDs/versions, `ds-badge--accent` to emphasize) | ★ 109K, MIT, "18 skills" |
| trending callout | `ds-trend` | 🔥 Top 1 Trending · 9.5K forks |
| big stat | `ds-stat` (+ child `<span class="ds-stat__unit">`) | see stat rule below |
| highlight card | `ds-card-hl` (+ child `ds-card-hl__delta`) | teal, e.g. −75% |
| bullet list | `<ul class="ds-bullets"><li>…` | accent dots auto |
| comparison | `ds-compare` w/ `ds-compare__ok` / `ds-compare__fail` rows | ✓ green / ✗ red |

**Shared focus animation:** for the one benchmark value that deserves extra
attention, keep it as `.ds-stat` (automatically targeted by tour
`emphasis:"focus"`). If the metric sits inside prose, wrap only the atomic
metric in `<span class="fx-focus-target">48.7 ms</span>`. Do not define custom
animation CSS and do not draw a full-tile oval around a stat.

**Stat no-orphan rule (critical):** a `ds-stat` value is a SHORT token only —
`109K`, `−75%`, `9×`, `2.5×`. Any unit or words go in a SEPARATE element
(`<span class="ds-stat__unit">sao</span>` beside it, or a `ds-title`/label line
below). NEVER put a wrapping phrase like "109K sao 3 tháng" inside one `ds-stat`
— that is what produced the broken "3 thán / g" line.

**Side-unit must fit on ONE line (critical).** When the unit sits BESIDE the
stat in a `flex items-baseline gap-4` row, the stat + unit together must fit
within the ~950px safe width, otherwise the unit wraps to a broken two-line
"Chuẩn / AI". Two rules, both required:
- Give the `ds-stat__unit` `whitespace-nowrap` so the unit never wraps.
- Size the stat at `text-[10rem]` (NOT `text-[14rem]` or `text-[18rem]`) when a
  unit/explanation sits BESIDE it in the same `flex items-baseline gap-4` row.
  At larger sizes a 3-4 char stat plus a multi-word unit (e.g. `2,2 ngàn tỷ` +
  `USD` or `1–4 tỷ` + `tham số kích hoạt`) overflows the ~950px safe width and
  the unit wraps to a broken two-line "Chuẩn / AI". `text-[10rem]` leaves enough
  room for the unit on one line. Reserve `text-[18rem]` (and `text-[14rem]`) for
  a stat that stands ALONE, with its unit/label on a line BELOW it (not beside).
- A numeric value plus measurement unit is ATOMIC: `9.9 MB`, `48.7 ms`,
  `27.8 MB`, `1.800×` must never split internally. `.ds-stat` and
  `.ds-stat__unit` are nowrap in the shared design kit; still keep the whole
  atomic metric in one element and choose a smaller font when needed. An
  atomic metric MUST NOT share a baseline row with another qualifier: render
  `9.9 MB` / `RAM/session` and `1.000 FPS` / `khả năng render` as a vertical
  `flex-col` block. Use about `text-[8rem]` + `text-5xl`; never let either token
  wrap, clip, or overflow the safe width. The generator rejects this unsafe
  side-by-side pattern and asks for corrected HTML.

**Worked example tile (hero):**

```html
<section id="tile-1" data-scene="intro" class="aspect-[9/16] w-[1080px] rounded-none flex flex-col justify-center items-start gap-8 px-16 pt-16 pb-96">
  <span class="ds-eyebrow text-3xl">Repo Review</span>
  <h1 class="ds-title text-[12rem]">SKILLS</h1>
  <div class="flex gap-4 flex-wrap">
    <span class="ds-badge text-4xl">★ 109K sao</span>
    <span class="ds-badge ds-badge--mono text-4xl">MIT</span>
    <span class="ds-badge ds-badge--accent text-4xl">18 agent skills</span>
  </div>
  <span class="ds-trend text-3xl">🔥 Top 1 Trending · 9.5K forks</span>
  <div class="flex items-baseline gap-4">
    <span class="ds-stat text-[10rem]">109K</span>
    <span class="ds-stat__unit text-6xl whitespace-nowrap">sao · 3 tháng</span>
  </div>
  <div class="ds-card-hl"><span class="ds-card-hl__delta text-7xl">−75%</span>
    <span class="text-3xl" style="color:#bfe9e1">token caveman mode<br>composable skills · any model</span></div>
</section>
```

## Scene Layout Variety

The camera animates between tiles based on where they sit in the
iframe DOM. If every scene is a vertical column, the camera only ever
pans DOWN — monotonous. Vary scene-internal layouts so the camera
also pans RIGHT, makes diagonal moves, and zooms out for wide shots.

**Pick ONE layout per scene, alternating across scenes.** Don't put
two horizontal scenes back-to-back; the visual rhythm comes from
alternation.

### Layout 1 — Vertical column (default)

```html
<article class="scene flex flex-col gap-0" id="scene-intro">
  <!-- 3 tiles stacked top→down -->
</article>
```

Camera pans DOWN between tiles. Use for intro / outro / single-stat
sequences.

### Layout 2 — Horizontal row

```html
<article class="scene flex flex-row gap-4 w-fit" id="scene-repos">
  <!-- 3 tiles side-by-side (scene becomes ~3300px wide) -->
</article>
```

Camera pans RIGHT between tiles. Use for ranked lists ("top 3
repos"), comparisons, or chronological steps.

### Layout 3 — Grid 2×2

```html
<article class="scene grid grid-cols-[1080px_1080px] gap-0 w-fit" id="scene-features">
  <!-- 4 tiles in a 2×2 square -->
</article>
```

Camera makes diagonal moves between tiles. Use for "4 features",
"4 benefits", etc. Requires exactly 4 tiles in the scene.

**Critical — fixed-px columns, not `grid-cols-2`.** Tiles are
`w-[1080px]`. `grid-cols-2` would create two `1fr` tracks that share
the parent's available width — which depends on viewport — and the
tiles overflow each track, causing them to OVERLAP. The bbox of
tile #2 then lands halfway across tile #1, and the camera ends up
showing half-and-half. Always use the explicit
`grid-cols-[1080px_1080px]` (and `gap-0`) so each tile sits in its
own 1080-wide track regardless of viewport.

**Constraint:** the AI tour-mapper still goes through tiles in DOM
order, so DOM order must match the intended narration order. For a
grid, DOM order is left-to-right, top-to-bottom: tile-1 (top-left),
tile-2 (top-right), tile-3 (bottom-left), tile-4 (bottom-right).

## What goes in each tile

Each tile holds ONE focal idea. Mix tile types within a scene for
visual rhythm:

| Tile type | Content shape | Visual |
|---|---|---|
| **Hero** | Channel title, today's hook | Big title, badge, subtitle |
| **Stat** | One number + label | text-[18rem] number |
| **Hook** | Rank + name combo | Big rank badge + project name |
| **Name** | Project intro | Huge name + tagline |
| **Feature** | One feature / benefit | Icon + heading + body line |
| **Workflow** | "A → B → C → D" or numbered steps | Step badges with connectors |
| **List** | 2-4 parallel sentences/points | Bullet dots + lines (one per item) |
| **Quote** | Memorable phrase | Big italic pull-quote |
| **CTA / outro** | Takeaway / closing summary | Big summary + takeaway (NO "follow channel" or "devnguoilao" text; an outro video is appended automatically) |

**Workflow detection** — if a narration says something like
"Research → Write → Review → Revise → Finalize" or "step 1 …, step 2 …,
step 3 …", DON'T render it as one wrapped line of body text. Render
as a workflow tile (recipe below). Same for "X then Y then Z" chains.

**List detection** — if a narration is 2+ parallel sentences ("Tự tra
cứu tài liệu. Sửa lỗi logic. Hoàn thiện theo chuẩn hàn lâm."), render
as a list tile with a coloured dot or icon in front of each line —
never just paragraphs stacked. The dot/icon gives the eye a rhythm.

If the script has a topic with 5 narration sentences, generate ~5
tiles inside that scene — one per sentence, EXCEPT when sentences are
parallel (then collapse into one list tile).

## Pattern recipes

These are the visual templates for the non-trivial tile types above.
Copy the structure; swap in your content.

### Workflow tile (numbered vertical chain)

Use for sequences ("A → B → C") or numbered steps. Each step gets a
circular badge, with a vertical connector between steps.

```html
<section id="tile-X" data-scene="..." class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-start px-16 pt-16 pb-96 gap-10">
  <span class="ds-eyebrow text-5xl">Khung kỹ năng</span>
  <div class="reveal flex flex-col gap-4 w-full">
    <div class="flex items-center gap-6">
      <span class="ds-badge ds-badge--accent flex-shrink-0 w-24 h-24 rounded-full flex items-center justify-center text-4xl font-black">1</span>
      <span class="ds-title text-6xl">Research</span>
    </div>
    <div class="ml-12 h-10 border-l-4" style="border-color:var(--ds-accent,#FF7A2F);opacity:.3"></div>
    <div class="flex items-center gap-6">
      <span class="ds-badge ds-badge--accent flex-shrink-0 w-24 h-24 rounded-full flex items-center justify-center text-4xl font-black">2</span>
      <span class="ds-title text-6xl">Write</span>
    </div>
    <div class="ml-12 h-10 border-l-4" style="border-color:var(--ds-accent,#FF7A2F);opacity:.3"></div>
    <div class="flex items-center gap-6">
      <span class="ds-badge ds-badge--accent flex-shrink-0 w-24 h-24 rounded-full flex items-center justify-center text-4xl font-black">3</span>
      <span class="ds-title text-6xl">Review</span>
    </div>
    <!-- step 4, step 5 follow the same pattern -->
  </div>
</section>
```

Notes:
- Wrap the steps in `.reveal` so each step fades in as the narration
  speaks it.
- Cap at 5 steps. More → split into two workflow tiles.

### List tile (bullet dots)

Use for parallel sentences. The dot is a coloured pill; the line is
body text.

```html
<section id="tile-X" data-scene="..." class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-start px-16 pt-16 pb-96 gap-10">
  <div class="flex flex-col gap-6">
    <span class="ds-eyebrow text-5xl">Tự động hoá</span>
    <h3 class="ds-title text-8xl leading-[1.15] max-w-full break-words">AI tự phản biện bản thảo</h3>
  </div>
  <ul class="ds-bullets reveal flex flex-col gap-8 w-full text-5xl leading-snug">
    <li>Tự tra cứu tài liệu, đối chiếu nguồn dẫn.</li>
    <li>Sửa lỗi logic, hoàn thiện theo chuẩn hàn lâm.</li>
    <li>Con người không cần can thiệp quá nhiều.</li>
  </ul>
</section>
```

Variations:
- Replace the dot with an emoji icon (`✓ ✦ ▸ ◆ ➜`) for thematic flair —
  use ONE icon style consistently within a scene.
- The label + heading at the top can be wrapped in their own non-
  reveal div so they're visible from the start; only the bullet items
  fade in.

### Feature tile (icon + heading + body)

Single feature with an icon at the top.

```html
<section id="tile-X" data-scene="..." class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-start px-16 pt-16 pb-96 gap-10">
  <span class="ds-eyebrow text-5xl">Feature</span>
  <div class="reveal flex flex-col gap-10 w-full">
    <div class="text-9xl leading-none">🔌</div>
    <h3 class="ds-title text-8xl leading-[1.15] max-w-full break-words">OAuth một chạm</h3>
    <p class="text-5xl text-gray-200 leading-snug">Kết nối Gmail, Slack, GitHub — 118 nền tảng.</p>
  </div>
  <span></span>
</section>
```

### Terminal demo tile (AI coding in action)

Use when the narration shows a real-world AI tool session: a command
is typed, the model reads files, applies a fix, and runs tests. The
camera dwells on the tile while terminal lines stagger in one by one
in sync with the narration. Classes come from `public/ds.css`.

**When to use:** script phrases like "Claude đọc file, tìm bug, sửa
1 dòng", "AI agent chạy test", "xem cụ thể Claude Code làm gì".

Use `.reveal` on `.ds-term__scr` — each direct child is one line
beat. Keep 5–9 lines; more overflows the terminal height.

```html
<section id="tile-X" data-scene="NAME" class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-start px-16 pt-16 pb-96 gap-6 rounded-none bg-white/[0.04] border border-white/10">
  <!-- Header — tile-stagger child 0 -->
  <div class="flex flex-col gap-3">
    <span class="ds-eyebrow text-4xl">Demo · Claude Code</span>
    <h2 class="ds-title text-7xl leading-[1.15] max-w-full break-words">AuthService.login()</h2>
  </div>
  <!-- Terminal — tile-stagger child 1. No flex-1: terminal sizes to content, not full height. -->
  <div class="ds-term w-full">
    <div class="ds-term__bar">
      <span class="ds-term__dot" style="background:#ff5f57"></span>
      <span class="ds-term__dot" style="background:#febc2e"></span>
      <span class="ds-term__dot" style="background:#28c840"></span>
      <span class="ds-term__path">~/anhnq (NestJS)</span>
    </div>
    <!-- .reveal drives line-by-line stagger -->
    <div class="ds-term__scr reveal flex flex-col gap-1">
      <p class="ds-term__line ds-term__line--cmd"><span class="ds-term__ps1">dev@nguoilao ~/anhnq $ </span>claude</p>
      <p class="ds-term__line ds-term__line--dim">Reading src/auth/auth.service.ts…</p>
      <p class="ds-term__line ds-term__line--tool">● Read(auth.service.ts) — 84 dòng</p>
      <p class="ds-term__line ds-term__line--ai">  Found: bcrypt.compare args reversed → 401</p>
      <p class="ds-term__line ds-term__line--tool">● Edit — compare(password, hash) • +1 −1</p>
      <p class="ds-term__line ds-term__line--cmd"><span class="ds-term__ps1">dev@nguoilao ~/anhnq $ </span>npm test -- auth.service.spec.ts</p>
      <p class="ds-term__line ds-term__line--ok">  ✓ PASS — 12/12 tests</p>
      <p class="ds-term__line ds-term__line--ai">  Done. 1-line fix. API contract preserved.</p>
    </div>
  </div>
</section>
```

**Line color classes:**

| Class | Color | Use for |
|---|---|---|
| `ds-term__line--cmd` | white bold | Shell command line |
| `ds-term__ps1` | green | Prompt prefix inside a cmd line |
| `ds-term__line--dim` | grey | Status / info / file reading |
| `ds-term__line--tool` | purple | Tool call (Read, Edit, Bash) |
| `ds-term__line--ai` | amber | AI analysis or summary |
| `ds-term__line--ok` | green | Test pass / success |
| `ds-term__line--err` | red | Error or failure |
| `ds-term__line--info` | blue | HTTP request / API call |

**Customise for the script:** change the `ds-term__path` folder name,
the command, the filenames, the tool calls, and the summary lines to
match exactly what the narration describes. Keep every string
authentic to the story — never invent file paths not mentioned.

### Flow demo tile (how a prompt travels)

Use when the narration explains a multi-step process: how a prompt
flows from developer → CLI → API → response, or any numbered
pipeline. Each step is a `.ds-flow-step` card that stagger-reveals
one at a time as the narration speaks.

**When to use:** script phrases like "luồng xử lý của một prompt",
"từng bước Claude Code làm việc", "pipeline từ A đến B".

Place all steps as direct children of `.reveal` — each step is one
reveal beat. Use 3–6 steps; more than 6 overflows the tile.

```html
<section id="tile-X" data-scene="NAME" class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-start px-16 pt-16 pb-64 rounded-none bg-white/[0.04] border border-white/10">
  <div class="reveal flex flex-col gap-5 w-full">
    <!-- Eyebrow is reveal beat 0 -->
    <span class="ds-eyebrow text-4xl">Demo · Prompt Flow</span>
    <!-- Each ds-flow-step is one reveal beat (beats 1…N) -->
    <div class="ds-flow-step">
      <div class="ds-flow-step__head">
        <span class="ds-flow-step__num">1</span>
        <span class="ds-flow-step__label">Developer viết prompt</span>
      </div>
      <p class="ds-flow-step__desc">Gõ yêu cầu rõ ràng vào Claude CLI</p>
    </div>
    <div class="ds-flow-step">
      <div class="ds-flow-step__head">
        <span class="ds-flow-step__num">2</span>
        <span class="ds-flow-step__label">CLI đóng gói context</span>
      </div>
      <p class="ds-flow-step__desc">System prompt + CLAUDE.md + lịch sử hội thoại</p>
    </div>
    <div class="ds-flow-step">
      <div class="ds-flow-step__head">
        <span class="ds-flow-step__num">3</span>
        <span class="ds-flow-step__label">API xử lý + gọi tools</span>
      </div>
      <p class="ds-flow-step__desc">Read, Edit, Bash — agentic loop</p>
    </div>
    <div class="ds-flow-step">
      <div class="ds-flow-step__head">
        <span class="ds-flow-step__num">4</span>
        <span class="ds-flow-step__label">Stream kết quả về CLI</span>
      </div>
      <p class="ds-flow-step__desc">Response + tool results trả về từng dòng</p>
    </div>
    <div class="ds-flow-step">
      <div class="ds-flow-step__head">
        <span class="ds-flow-step__num">5</span>
        <span class="ds-flow-step__label">Developer verify</span>
      </div>
      <p class="ds-flow-step__desc">Review diff → accept → PCV loop hoàn tất</p>
    </div>
  </div>
</section>
```

**Customise for the script:** write step labels and descriptions that
match the narration exactly. You can also use this pattern for any
pipeline that is NOT an AI flow — a deployment pipeline, a data
processing chain, a user journey — just change the step texts.

## Text reveal animations

When the camera lands on a tile, its text can either appear **all at
once** or **stagger in beat-by-beat** as the narration speaks. Opt in
per-tile by wrapping the staggered children in `<div class="reveal">`:

```html
<!-- All at once: no .reveal wrapper -->
<section id="tile-2" data-scene="intro" class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-start text-left px-16 pt-16 pb-96 gap-8">
  <span class="ds-eyebrow text-5xl">Copilot</span>
  <span class="ds-stat text-[18rem]">9×</span>
  <p class="text-5xl text-gray-300 leading-snug">Chi phí token tăng 9 lần.</p>
</section>

<!-- Staggered reveal: each direct child of .reveal is one beat -->
<section id="tile-6" data-scene="openhuman" class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-start px-16 pt-16 pb-96">
  <div class="reveal flex flex-col gap-10 w-full">
    <span class="ds-eyebrow text-5xl">Feature</span>
    <h3 class="ds-title text-8xl leading-[1.15] max-w-full break-words">OAuth một chạm</h3>
    <p class="text-5xl text-gray-300 leading-snug">Kết nối Gmail, Slack, GitHub — 118 nền tảng.</p>
  </div>
</section>
```

Rules for `.reveal`:

1. Each **direct child** of `.reveal` is one reveal beat. Children fade
   in and slide up sequentially as the narration progresses through the
   tile's audio window.
2. Use it for tiles with **3-6 ideas listed in sequence** (feature
   bullets, step-by-step explanations, layered build-ups). Use the
   all-at-once style for tiles with one big focal idea (a single stat,
   a name reveal, a hero title).
3. Max **12 children** per `.reveal` (CSS only supports up to that).
4. Don't nest `.reveal` inside `.reveal`. One per tile is enough.
5. Children stay invisible until the camera arrives — viewers feel a
   "click → text appears" rhythm matched to your narration.

The reveal CSS is **injected automatically** by the camera engine — you
do NOT need to add any CSS for `.reveal` yourself. Just use the class.

## Visual rules

9. **Dark theme.** Body bg `radial-gradient(ellipse at top, #1C1917
   0%, #0B0F1A 60%)`. Tile surface `bg-white/[0.04] rounded-none
   border border-white/10 backdrop-blur-sm`. For visual rhythm, give
   the FIRST tile of each scene a coloured accent surface (e.g.
   `bg-orange-500/[0.08] border-orange-500/20`) so the viewer feels
   the topic change.
10. **Use the FIXED type scale below — same size on every tile of the
    same role.** Don't pick "somewhere in a range"; pick the exact
    class. Consistency across tiles is what makes the video feel
    professional; mixed sizes feel amateur.

    | Role | Class | Notes |
    |---|---|---|
    | Label / badge | `text-5xl font-bold uppercase tracking-wider` | tile category tag — bumped so it reads as a header, not a footnote |
    | Standard heading (per tile) | `text-8xl font-extrabold leading-[1.15] tracking-tight text-balance` | tile body h1/h2/h3 — DEFAULT |
    | Big number / stat | `text-[18rem] font-black leading-none tracking-tight` | MUST be semantically complete — see below. Drop to `text-[10rem]` when a unit sits BESIDE it in a `flex items-baseline gap-4` row (see Side-unit rule). |
    | Body / supporting text | `text-5xl text-gray-300 leading-snug text-pretty` | floor — never smaller |

    **Heading sizing is content-aware** — pick by character count of
    the longest line of your heading. **Always pick the BIGGEST size
    that the text can plausibly fit at**; small titles waste vertical
    space. Hyphenated repo names get hyphen-aware wrapping so they
    can still go big — break at the hyphens, not mid-word.

    | Heading length | Class | Notes |
    |---|---|---|
    | ≤ 10 chars (e.g. "OpenHuman", "TOP 3") | `text-[12rem]` | one line, huge |
    | 11–18 chars (e.g. "AI Agent bứt tốc") | `text-9xl` | one line at most |
    | 19–28 chars (e.g. "OAuth một chạm với 118 nền tảng") | `text-8xl` | balances to 2 lines |
    | hyphenated single-word name (e.g. `academic-research-skills`) | `text-7xl` + `break-words hyphens-auto` | wraps at hyphens to 2-3 balanced lines |
    | 29+ chars regular phrase | `text-7xl` | balances to 2-3 lines |
    | 45+ chars (rare) | `text-6xl` | reconsider — split into 2 tiles? |

    **Atomic strings (dates, versions, numbers, code identifiers).**
    A heading like `23/05/2026`, `v2.5.0`, `99.9%`, `Bun 1.2.3` MUST
    NOT wrap mid-string — splitting `23/05` from `2026` looks like a
    layout bug, not a design choice. Rules for atomic-string headings:

    - Add `whitespace-nowrap` to the `<h1>/<h2>/<h3>`.
    - Drop `text-balance` (it conflicts with nowrap and is moot when
      the line can't break anyway).
    - Drop `break-words` and `max-w-full` — they allow mid-identifier
      breaks which look like bugs.
    - Use `tracking-tight` (NOT `tracking-tighter`) — the tighter
      variant collides digit glyphs at very large sizes.
    - Pick the size by RENDERED WIDTH at `font-extrabold`, not by
      character count. Each digit/slash at `font-extrabold` is roughly:
      `text-9xl` ≈ 88px wide → 10 chars ≈ 880px (fits in the 960px
      safe area)
      `text-[10rem]` ≈ 96px wide → 10 chars ≈ 960px (overflows once
      tracking is included)
      `text-[12rem]` ≈ 116px wide → 10 chars ≈ 1160px (always
      overflows)
    - For a date `dd/MM/yyyy` (10 chars including slashes), use
      `text-9xl` (NOT `text-[12rem]`).
    - For a short version `v1.2.3` (6 chars), `text-[12rem]` is fine.
    - When in doubt, drop one tier — overflow is more painful than
      slightly smaller type.

    **Function / tool names with underscores** (e.g. `get_architecture`,
    `trace_path`, `detect_changes`). Underscores are soft break points —
    the browser breaks at `_` even without `break-words`, producing ugly
    splits like "get_architect / ure". Rules:

    - Always use `whitespace-nowrap` — no exceptions for snake_case.
    - Drop `text-balance`, `break-words`, `max-w-full`.
    - Use `text-8xl` for names up to 16 chars (e.g. `get_architecture`).
      `text-9xl` is only safe for ≤12 chars (e.g. `trace_path`).
    - Formula: safe area = 952px. At `text-8xl` each char ≈ 43px, so
      max ~22 chars. At `text-9xl` each char ≈ 57px, so max ~16 chars
      but underscore breaks fire earlier — stay at `text-8xl` to be safe.

    ```html
    <!-- CORRECT — whitespace-nowrap prevents underscore break -->
    <h2 class="ds-title text-8xl leading-[1.15] tracking-tight whitespace-nowrap">get_architecture</h2>

    <!-- WRONG — break-words + text-balance causes "get_architect / ure" -->
    <h2 class="ds-title text-9xl leading-[1.15] tracking-tight text-balance max-w-full break-words">get_architecture</h2>
    ```

    For hyphenated names, ALSO insert `<wbr>` after each hyphen so
    the browser picks them as preferred break points:
    `academic-<wbr>research-<wbr>skills`. With `text-balance` this
    produces clean "academic-research- / skills" or
    "academic- / research- / skills" wraps instead of a tiny font.

    `text-balance` is mandatory on every heading. It tells the browser
    to distribute wrapped lines evenly so you never get an orphan word
    on a line by itself ("AI Agent bứt / tốc" becomes "AI Agent / bứt
    tốc"). `tracking-tight` on big headings (text-7xl+) keeps long
    words from breaking the column.

    **Big-number stat MUST be semantically complete on its own.** A
    bare "3" centred in a tile reads as meaningless to a viewer who
    skipped the body line. Always bake the unit / qualifier INTO the
    number so it stands alone:

    | ❌ Bad | ✅ Good |
    |---|---|
    | `3` | `TOP 3` or `#3` or `3 repo` |
    | `9` | `9×` (cost multiplier) |
    | `23` | `23K` (with unit) |
    | `5` | `5 bước` (steps) |
    | `3800` | `3.800 repo` or `3.8K hack` |

    Concretely: if your narration was "Top 3 repo bứt tốc mạnh mẽ
    nhất", the focal element is `TOP 3` (not `3`). If it was "tăng 9
    lần", the focal is `9×` (not `9`). The rule: the focal element
    must answer "3 what?" by itself, without the viewer needing to
    read the body line.
11. **Left-aligned cluster, 3+ elements, vertically centred in the
    safe zone.** TikTok captions overlay the bottom strip (y≈1550–
    1750), so the bottom must stay clear. Within the remaining area,
    the user wants a TIGHTLY CLUSTERED visual — label + heading +
    body all together near the middle, NOT spread to opposite edges
    of the tile (which makes the focal element float in dead space).

    - Container: `px-16 pt-16 pb-96 flex flex-col justify-center items-start text-left gap-8`.
    - **Minimum 3 direct children** (label / heading / body). Hook
      tiles that would naturally be just "rank + name" MUST also
      include the body explanation line. Two-element tiles look
      sparse and empty.
    - `items-start text-left` — left-align the cluster. Centring
      horizontally + vertically makes everything float; anchoring to
      the left edge gives the eye a clean entry point and feels more
      editorial (this is the pattern of the list tile the user
      explicitly approved).
    - `justify-center` keeps the cluster vertically near the middle
      of the effective area (1080×1472).
    - `gap-8` (32px) between elements — tight enough to feel like
      one block, loose enough to read.

    ```html
    <section class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-start text-left px-16 pt-16 pb-96 gap-8">
      <span class="ds-eyebrow text-5xl">#1 · IMBAD0202</span>
      <h2 class="ds-title text-8xl leading-[1.15] tracking-tight text-balance max-w-full break-words">academic-research-skills</h2>
      <p class="text-4xl text-gray-300 leading-snug text-pretty">Giữ vững Top 1 với lượng star tăng vọt trong ngày.</p>
    </section>
    ```

12. **Main heading effects.** The heading is the focal element —
    `ds-title` (silver gradient) is the default; for a single-colour
    pop on a key word, use an inline `style="color:var(--ds-accent)"`.
    For an underline accent: `border-b-8 pb-2` with `style="border-color:var(--ds-accent)"`.
    Pick ONE effect per tile; mixing them feels noisy.
13. **One accent per tile.** Use the kit's accent via `ds-*` classes —
    primary orange for stats/eyebrows, teal only on `ds-card-hl`. Body
    text stays `text-gray-200`.
## Skeleton (5 scenes — adapt count to script)

```html
<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <title>...</title>
  <style>
    body { background: radial-gradient(ellipse at top, #1C1917 0%, #0B0F1A 60%); }
  </style>
</head>
<body class="text-gray-200 antialiased m-0">
  <main id="all-scenes" class="flex flex-col items-start gap-12 mx-auto py-8">

    <!-- ───── Scene 1: Intro / today's hook ───── -->
    <article class="scene flex flex-col gap-0" id="scene-intro">
      <section id="tile-1" data-scene="intro" class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-center text-center bg-white/[0.04] rounded-none border border-white/10 px-16 pt-16 pb-96 gap-10">
        <span class="ds-eyebrow text-3xl">Tech Trend · 20/05/2026</span>
        <h1 class="ds-title text-8xl leading-[1.15] max-w-full break-words">Hai cú sốc — ba repo cứu nguy</h1>
        <p class="text-4xl text-gray-300 leading-snug">Cùng điểm qua bản tin hôm nay.</p>
      </section>
      <section id="tile-2" data-scene="intro" class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-center text-center bg-white/[0.04] rounded-none border border-white/10 px-16 pt-16 pb-96 gap-10">
        <span class="ds-eyebrow text-3xl">Copilot</span>
        <span class="ds-stat text-[16rem]">9×</span>
        <p class="text-4xl text-gray-300 leading-snug">Chi phí token tăng dự kiến lên 9 lần.</p>
      </section>
      <section id="tile-3" data-scene="intro" class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-center text-center bg-white/[0.04] rounded-none border border-white/10 px-16 pt-16 pb-96 gap-10">
        <span class="ds-eyebrow text-3xl">TeamPCP hack</span>
        <span class="ds-stat text-[16rem]">3.800</span>
        <p class="text-4xl text-gray-300 leading-snug">Repo bị đánh cắp qua extension VS Code.</p>
      </section>
    </article>

    <!-- ───── Scene 2: Repo #1 OpenHuman ───── -->
    <article class="scene flex flex-col gap-0" id="scene-openhuman">
      <section id="tile-4" data-scene="openhuman" class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-start bg-white/[0.04] rounded-none border border-white/10 px-16 pt-16 pb-96 gap-10">
        <span class="ds-eyebrow text-3xl">#1 · TINYHUMANSAI</span>
        <h2 class="ds-title text-8xl leading-[1.15] max-w-full break-words">OpenHuman</h2>
        <p class="text-4xl text-gray-300 leading-snug">Trợ lý cá nhân hóa, 100% chạy cục bộ.</p>
      </section>
      <section id="tile-5" data-scene="openhuman" class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-center text-center bg-white/[0.04] rounded-none border border-white/10 px-16 pt-16 pb-96 gap-10">
        <span class="ds-eyebrow text-3xl">GitHub stars · 24h</span>
        <span class="ds-stat text-[16rem]">23K</span>
        <p class="text-4xl text-gray-300 leading-snug">Sao trên GitHub trong 24 giờ.</p>
      </section>
      <section id="tile-6" data-scene="openhuman" class="aspect-[9/16] w-[1080px] flex flex-col justify-center items-start bg-white/[0.04] rounded-none border border-white/10 p-16">
        <div class="reveal flex flex-col gap-10 w-full">
          <div class="text-9xl leading-none">🔌</div>
          <h3 class="ds-title text-7xl leading-[1.1] max-w-full break-words">OAuth một chạm</h3>
          <p class="text-4xl text-gray-300 leading-snug">Kết nối Gmail, Slack, GitHub — 118 nền tảng.</p>
        </div>
      </section>
      <!-- more openhuman tiles: TokenJuice, SQLite, Obsidian ... -->
    </article>

    <!-- ───── Scene 3: Repo #2 ─────, Scene 4: Repo #3, Scene 5: outro ───── -->

  </main>
</body>
</html>
```

## Faithfulness rules

- Numbers, names, dates, technical terms: copy verbatim from script.
- Don't invent facts or add domain knowledge.
- Number of scenes should match the high-level structure of the
  script (intro → topics → outro).
- Number of tiles per scene should match the number of distinct
  ideas in that part of the script.

## Input format

```
[SCRIPT START]
<input.txt content>
[SCRIPT END]
```

Embed no images and use text-only tile recipes throughout.
