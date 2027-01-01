---
title: Layout and visuals in video rendering
type: reference
audience: [dev]
sources:
  - src/services/media/presenter-zone.mjs
  - src/services/media/overlay-layout.mjs
  - src/services/media/brand-layout.mjs
  - src/services/media/brand-profile.mjs
  - src/services/visual-styles.mjs
  - src/services/style-fonts.mjs
  - runtime/visual-style.mjs
  - scripts/compare-renders.mjs
  - scripts/style-preview.mjs
  - src/services/media/frame-library.mjs
  - src/services/media/render.mjs
  - src/services/media/tour-design.mjs
  - runtime/layout-audit.mjs
  - runtime/frame-timeline.mjs
  - runtime/render.mjs
  - fixtures/visual-golden/README.md
last_verified: 2027-01-01
---

# Layout and visuals in video rendering

This page records the rules the renderer applies to Chibi placement, animation timing, fonts, and the golden frames used in tests. [Prepare media and render video](../01-setup/04-prepare-media.md) covers the render commands.

## Chibi presenter zone

All renderers (Slide, HTML Tour, Frame, and the Frame library) share one convention for where Chibi stands, called the presenter zone. It lives in `src/services/media/presenter-zone.mjs` (`PRESENTER_ZONE`) and is expressed in the 1080×1920 reference frame:

| Part | Coordinates | Meaning |
|---|---|---|
| `band` | y from 1536 to 1920, 384 px high | Bottom band reserved for Chibi and captions. When Chibi is on, page or slide content must stay above this band. The 1536 mark matches the `pb-96` bottom margin of the legacy HTML tile, `CONTENT_BOTTOM_SAFE` 420 of the legacy Slide, and the 360 px safe area of the `frame-html.md` prompt. |
| `chibi` | x 24–264, y 1550–1910, size 240×360 | Where Chibi stands, in the bottom left corner. |
| `caption` | x 290–1040, width 750, at most 2 lines | Captions move to the right of Chibi when Chibi is on. |

### Caption and logo position of Frame templates

`src/services/media/overlay-layout.mjs` holds the default caption and logo of every Frame template mode (a template with Chibi on or off). A template can declare another default in `renderer.frame.overlayLayout.chibiOff` or `.chibiOn`; the built-in templates declare none.

| Mode | Default caption |
|---|---|
| AI pages without Chibi | Top edge at y 1576, just below the 360 px safe area where page content ends, x 130–950 |
| `frame-ai` and `repo-frame` with Chibi | Top edge at y 1560, x 290–1040 |
| Compare A/B packs and `frame-ads-chibi` with Chibi | Bottom edge at y 1815, x 130–950. A centered ads Chibi may still have its shoes behind the caption. |
| `frame-chibi`, `frame-logo-outro`, `frame-story-mascot` | Bottom edge at y 1560, 1590 (`reels`) or 1620 (`shorts`), following `captions.safeZoneProfile` of the plan or scene |

The logo is a 180 px circle with its top left corner at (840, 1680). Only `frame-ai` and `repo-frame` have one of their own. A [brand profile](#logo-and-end-video-of-a-brand-profile) can bring one to the other templates.

One run can use another place through `overlayLayout` in `--video-settings`, described in the [Voice Kit specification](../06-specs/01-voice-kit-v1.md#v41--caption-and-logo-position-of-frame-templates). The kit reserves 152 px for two caption lines and checks that box before any AI call:

- A custom caption or logo that leaves the frame, covers the other one, or covers a Chibi with a fixed place stops the command with `overlay_layout_invalid`.
- A place above the end of the page content, outside the area TikTok, Reels and Shorts leave free, or over one of the three places an ads Chibi can take is only a warning.
- Two defaults that overlap are a warning too. On `frame-ai` and `repo-frame` the default caption box meets the logo.

A default caption box that is centered is drawn at most 540 px wide, so longer text wraps to two lines. A custom caption uses the whole `width` it was given.

Pages and slides are not shrunk to make room for Chibi. The content generation step knows that Chibi is on, so the prompt asks the AI to leave the bottom band empty and to give an `id` to elements that can be pointed at. Chibi's arrow runs from the hand to a point inside the measured box of that element. When the element is not visible, meaning it is hidden, fully transparent, smaller than a few pixels, or outside the frame, Chibi takes the `neutral` pose and no arrow is drawn.

### Logo and end video of a brand profile

`--brand-profile` and `--outro` replace the logo, label and end video ("outro") of the template. `resolveBranding` in `brand-profile.mjs` chooses between the run and the template for every renderer. Ad templates and `frame-chibi` take nothing; `templates list --details` says so in `brand`.

The logo of a profile goes to the first of these places that meets neither the caption nor Chibi: (840, 1680), 8 px below the caption, 16 px above it, then (840, 84). A custom place from `overlayLayout` wins. The logo of a template stays where it is.

| Template | Place for the default caption |
|---|---|
| Slide, `html-tour-chibi`, `frame-logo-outro`, `frame-story-mascot` | (840, 1680) |
| `html-tour-generated`, `repo-tour` | (840, 1708) |
| AI Frame without Chibi | (840, 1736) |
| `frame-ai`, `repo-frame` with Chibi | (840, 1720) |
| Compare A/B packs with Chibi | (840, 1467) |

A place above the end of the page content gives the warning `logo_over_content`. Only an unusual custom caption leads to one.

The outro follows these rules:

- It lasts `round(seconds × fps)` frames of the output, and at least one.
- Slide and generated Tour play it inside the composition. Frame and `html-tour-chibi` append it with FFmpeg.
- A run with either flag shows the clip as it is: no follow prompt over it, and on Slide no fade and no white flash before it. Runs without the flags keep them.
- Sound that starts late stays late, and a clip without sound gets silence of the same length.
- A frame that is not 9:16 shows the whole clip between bars.

### Layout check in Chromium

Before rendering, the kit opens the page in Chromium, waits for fonts to finish loading, then measures every element with an `id` and every element that contains text (`runtime/layout-audit.mjs`). Each violation has one of these reasons:

| Reason | Meaning | Fix |
|---|---|---|
| `overlaps-presenter-band` | The element touches the y ≥ 1536 band while Chibi is on. | Shorten the text or move the element up. Vietnamese sentences with diacritics make lines taller, so tiles with many long bullets often hit this error. |
| `outside-viewport` | The element extends past the edge of the tile or frame. | Shrink or wrap the element so it fits within 1080×1920. |
| `hidden` | The element has `display: none`, `visibility: hidden`, zero opacity, or zero size. | Fix it only when the element is a target of Chibi or the camera. |
| `too-small` | The element is smaller than 12 px in one dimension. | Increase the font size or remove the element. |
| `tile-outside-page` | A generated Tour tile sits beside another tile instead of below it, so it is outside the 1080 px page column that the renderer frames. Checked only in the Tour page generation step. | Stack every tile in one vertical column, with no row, grid or gap between tiles. |

In the page generation step of HTML Tour and Frame AI, `overlaps-presenter-band` and `outside-viewport` violations block the page. HTML Tour also blocks on `tile-outside-page`. The kit sends the violation list back to the AI to fix. If the page still has violations, the generation run stops with error code `layout_violation` (exit code 4), and `details.violations` lists each element in the form `id: lý do ("chữ")` (`id: reason ("text")`). When you hit this error, start a new generation run, or shorten the source and run again.

In the render step, the kit measures the page again. If the page still reaches into the presenter band, the render command stops with an error message that starts with `layout_violation:`, followed by the page name and the element `id`, for example `layout_violation: Frame content reaches into the presenter band: repo-intro/band-note`. No video is exported with Chibi covering content.

### Frame AI and `repo-frame`

The `frame-ai` and `repo-frame` templates generate separate HTML for each frame. When Chibi is on, the page marks the element that the narration is talking about with the `data-presenter-target` attribute, and that element must have an `id`. The kit reads this attribute to build the plan's `scenes[].chibi`: with a target it is `{ "pose": "point-right", "highlight": { "targetId": "<id>" } }`, without one it is `{ "pose": "neutral" }`. The page clock measures the target box again after every timeline seek, so the arrow follows the element as it moves. In frames where the target has not entered the frame yet or is hidden, Chibi stands `neutral`.

### Frame library and `presenterZone`

Packs in `templates/frame-library/` draw the character inside the pack's own page, so the kit does not place Chibi according to `PRESENTER_ZONE`. Instead, each `library/pack.json` declares a `presenterZone` field:

- `{ "selector": ".presenter-stage" }`: the pack has its own stage for the character. The five Compare A/B packs (`frame-compare-a-b` and four color variants) and `frame-ads-chibi` declare this, so only these packs allow Chibi.
- `"none"`: the pack has no room for a character. A pack that does not declare the field is also treated as `"none"`.

Turning Chibi on (`presentation.chibi: true`) or choosing `--chibi-profile` for a `"none"` pack stops the command with error code `chibi_unsupported_for_pack` (exit code 3). This error means the kit refuses to draw Chibi over the pack. To resolve it, turn Chibi off for that run or choose a Compare A/B pack or `frame-ads-chibi`. The error is reported before any AI call, so it costs no Gateway call.

For packs with `presenterZone`, the render command measures the opaque part of the character image inside `.presenter-stage` at 25%, 50%, and 90% of the pack duration. Text outside the stage that is covered by the character image gets the reason `overlaps-presenter-zone`, and a character image that leaves the frame is also reported. On a violation, the render stops with the message `layout_violation: Frame library content meets the presenter: <cảnh>/<id> (<lý do>)` (`<scene>/<id> (<reason>)`). To fix it, shorten the text of that scene in the plan or edit the pack's CSS.

In `frame-ads-chibi`, each persona (`fashion`, `beauty`, `tech`) has its own image. When a render run selects a Chibi profile, the profile's `neutral` image replaces only the persona that the scene selects in `data.persona`. The other two personas keep the pack's images. Without a selected profile, all three personas keep the pack's images.

### Timeline timing of library packs

Each pack has a design duration, recorded in the `seconds` field of `pack.json`, for example 13.5 seconds for `frame-compare-a-b`. A scene in the video lasts as long as its narration, so the kit plays the pack timeline faster or slower to fit the scene, but the speed stays between 0.5 and 2 times (`libraryClock` in `runtime/frame-timeline.mjs`):

- Scene from half to double the pack duration: the timeline is stretched or compressed to fit the scene exactly.
- Scene shorter than half the pack duration: the timeline runs at 2x and plays only the beginning. For example, a 1.4-second scene on a 15-second pack only reaches second 2.8 of the pack.
- Scene longer than double the pack duration: the timeline runs at half speed, plays to the end, then holds the last frame until the scene ends. For example, a 150-second scene on a 15-second pack plays the whole pack in the first 30 seconds.

The pack's sound effects follow the same timing. An effect located after the part of the timeline that the scene reaches is not played.

Some packs have a CSS block `@media (prefers-reduced-motion: reduce)` that stops animations at their final state when the viewer turns on reduced motion. Chromium takes this preference from the render host, so a host with "Reduce motion" on (on macOS, System Settings > Accessibility > Display > Reduce motion) would render a static page. The kit rewrites this block to `@media not all` when building the pack page, so the video always has animation, regardless of what the render host has turned on.

## Visual styles

A visual style is `runtime/styles/<id>/visual-style.json`: colors, chart and code palettes, fonts, shape, emphasis and motion. [`visual-style.v1.schema.json`](../../src/contracts/visual-style.v1.schema.json) is the format. `classic` is the look without a style. `overrides` holds the colors of `classic` that do not follow from the core keys; other styles get defaults for them from the core.

| Part | Role |
|---|---|
| `runtime/visual-style.mjs` | `expandVisualStyle` fills the optional keys. `styleHelpers` applies radius, border width, shadow and glow. Also color functions and contrast pairs. Used by Node and the bundle. |
| `src/services/visual-styles.mjs` | Lists, loads and checks styles (`styleProblems`), pins one in a run and reads it back. `templateStyleSurface` says how a template uses a style. |
| `runtime/legacy/slide/visual-style.tsx` | The React context. Without the props `styleTokens` and `styleFonts` it holds `classic`, so `html-tour-chibi` and the Frame overlays keep their look. |
| `useTheme()` in `runtime/legacy/slide/theme.ts` | Colors, card style, fonts and entrance functions for the components. |
| `usePaper()` in `runtime/legacy/slide/paperTheme.ts` | The same for the paper scenes, from `overrides.paper`. |

Text needs a contrast of at least 4.5 and accents, status, code and chart colors at least 3. `styleProblems` checks this for every style except `classic`. A test runs it for each built-in style.

| Style | Look |
|---|---|
| `classic` | Dark page, orange accent, round glass cards, glow. The default. |
| `swiss` | Light gray page, navy text, bronze accent, square cards with a hard shadow, no glow. From the Frame pack `frame-swiss-grid`. For news, comparisons and digests. |
| `poster` | Ivory page, heavy poster headings, one red, square. From `frame-bold-poster`. For short news and CVE alerts. |
| `electric` | White page, black text, one electric blue, square. From `frame-electric-studio`. For repositories, comparisons and short news. |
| `organic` | Warm beige page, soft green and brown, very round corners, slow fade. From `frame-takram-organic`. For explainers and digests. |
| `night-coral` | Dark violet page, coral and pink accents, glow. For alerts, short news, repositories and figures. |
| `phosphor` | Black page, typewriter font, phosphor green and yellow, square. For install guides, CVEs and repositories. |
| `copper-serif` | Black page, serif headings, copper accent. For explainers, digests and comparisons. |
| `plum-serif` | Off-white page, serif headings, plum accent. For explainers and digests. |
| `mint-pop` | Mint page, dark teal text, violet accent. For short news and repositories. |
| `signal-orange` | White page, dark gray text, one orange, square. For figures, comparisons and CVE digests. |

The last six come from a library of design descriptions that is not part of this repository. They take only color values, numbers and names of openly licensed fonts from it. `scripts/import-design-style.mjs` made them; the comment at its top explains `scan`, `sheet` and `adopt`. Their code box follows the page, unlike in the pack styles.

**Conditions for a new style.** All must pass:

1. `styleProblems` returns `[]`, and the previews match the file.
2. In the clips `slide-a`, `slide-b` and `paper-a`, and in `slide-repo` with Chibi, no text leaves the frame or its box or reaches the presenter band. `V39-G` in `tests/v39-style-import.test.mjs` checks each style.
3. The Tour fixture page passes the layout audit with and without Chibi (`V39-G`).
4. `node scripts/tour-style-report.mjs --replay --style ID --run-id ID[,ID]` keeps at least 9 of 10 stored Tour pages. It draws the page of each run in the style and audits it, without AI.
5. A person has looked at the three previews.

Each kind of content needs at least three styles besides `classic` (`V39-J`), so three videos of one kind in a row can look different. Only `swiss` has golden pictures, because all styles use the same code.

In `swiss` the accent is darker than the gold of the pack, which has a contrast of only 2.1 on the page. Use the accent for large text, icons and bars, not for body text. A style with a light page and a dark code box needs an accent, an `ok` and a `fail` that work on both, so these colors have little room.

**Effects of the keys:** `shape.radius` scales every corner; circles stay round. `shape.shadow` changes the shadow of cards. `emphasis: flat` removes colored light, but keeps accent fills and borders. `motion.entrance: fade` removes shift and scale from the entrances of slide content. `motion.pace` scales their delays and lengths. Scene transitions, captions, overlays and camera do not change.

**Paper:** `slide-mixed-a` draws on a sheet with a grid. The scenes `terminal`, `kinetic`, `sketch` and `stickman` look like paper in every Slide template. Their colors are in `overrides.paper`. In `classic` the sheet is white. In another style these colors follow from the core keys, so paper and dark Slides have the same background and differ in layout, cards and drawings. `overrides.paper.shadow: hard` draws the offset shadow in the accent. `motion` changes only the entrance of cards, and `emphasis` changes nothing, because paper has no halos. `quiz`, `timeline` and `logos` have no paper version: on the sheet `PaperSurface` gives them the paper colors and cards. Their headings have a contrast of at least 3 and their other text at least 4.5, also in `classic`.

A style never changes the stick figure and its props, the timing of `stickman`, `kinetic` and `sketch`, the typing in `terminal`, counting numbers and growing bars, the focus effect, positions, paddings and the grid cell. They follow the narration or are part of the drawing.

**Fixed colors**, the same in every style: window dots, the GitHub mark, scrims and text over photos, the white flash before the end card, the white page behind an intro picture, black behind the browser intro, clear gradient ends, and the watermark. `V35-D` in `tests/v35-visual-style.test.mjs` holds the list and fails on any other color literal. `V36-D` in `tests/v36-paper-style.test.mjs` does the same for the paper files.

**Fonts:** `FONT_CATALOG` in `src/services/style-fonts.mjs` maps a family to its `@fontsource` package and weights. It has Arimo, JetBrains Mono, Lora, Space Grotesk and Space Mono (400, 700), Manrope (400, 700, 800), Inter, Montserrat and Playfair Display (400, 700, 900), Be Vietnam Pro (400, 700, 800, 900) and Bungee (400). A request for a weight that is missing draws the nearest one. Bungee has one weight only and is marked `singleWeight`: its face is registered for weights 100 to 900, so the browser adds no false bold. Its glyphs are drawn at 82% (`sizeAdjust`), because it has only capitals and their stacked tone marks would touch the line above. Lora and Playfair Display have no `₫`, which then comes from Be Vietnam Pro. Each family needs `latin` and `vietnamese` files. The files of a style are copied into the render bundle and loaded before the first frame. A missing font stops the render and is named in the error. `mono: "system"` keeps the font order described in [Bundled fonts](#bundled-fonts). In a style other than `classic`, `fontStack` puts Be Vietnam Pro after every font of the style, so a sign the font lacks does not come from the machine.

### Preview pictures

Each style directory has `preview-slide.jpg`, `preview-paper.jpg` and `preview-tour.jpg`, 540×960 and at most 150,000 bytes, and `previews.json` with their hashes, the hash of the style file, the kit commit and the browser. They ship with the kit, and `styles list` returns their paths. A picture that is missing or does not match its hash is `null` there.

```sh
node scripts/style-preview.mjs --style swiss --browser <chrome-headless-shell>
```

The script draws the text of `fixtures/visual/style-preview.json` in the real renderers and needs no AI. `--styles-dir DIR` takes styles from another folder, and `--out DIR` writes to `DIR/<id>/` instead of the style directory. Look at each picture before you commit it.

- After a change of a style file, take its pictures again. `V38-G` in `tests/v38-visual-style.test.mjs` fails until you do.
- After a change of a renderer that alters the look, run it with `--style all`. No test notices this case.

### Styles of a generated HTML Tour

The AI writes the whole page of `html-tour-generated` and `repo-tour`, so a style reaches it in three steps. `html-tour-chibi` shows a page written by hand and ignores styles.

1. **Prompt.** `tour-style-prompt.mjs` fills the `{{style:NAME}}` markers of `page-prompt.md`. `classic` gets its fixed colors, as always. Other styles get `--ds-*` variables, `ds-*` classes and the mode of the page, and never a color value.
2. **Cleanup.** `normalizeTourColors` in `tour-colors.mjs` replaces Tailwind color classes with `ds-*` classes and removes color literals from CSS, `style` and SVG attributes. It runs before the layout audit, needs no AI call and cannot reject a page. The cleaned page is the one that is checked, stored and drawn. A `classic` page is not touched.
3. **Page CSS.** `styleTourCss` in `tour-design.mjs` adds one more `<style>` after `ds.css`: every `--ds-*` variable, the page background, corners, glow and the fonts of the style inside the file. A title of one color is drawn without a gradient, whose box would cut off the stacked tone marks of Bungee.

In `classic` the page paints its own background, as the prompt tells it to, and `ds.css` is the only source of its colors. In every other style the kit paints the background and the page must not set one.

The themes `repo`, `stat` and `terminal` still choose which components the AI prefers. In another style all three use its fonts and colors; `stat` keeps its glow only with `emphasis: glow`, and `terminal` keeps monospace text and the flat title in the color of the text.

The terminal tile uses the `code` colors of the style, except for its result lines: success is `colors.ok` and an error is `colors.fail`. Both need a contrast of at least 3 on `code.background`. Where `colors.ok` has less than 4.5 there, as in `organic` and `mint-pop`, the success line is mixed toward `code.text` until it has 4.5. The summary line takes `code.string`, or the next `code` color when that one equals `colors.fail`.

`overrides.tour` of a style file holds the page colors (`page`, `ink`, `dim`, `accentText`, `accent2Text`, `panel`, `panelEdge`, `tile`, `tileEdge`) and the colors of the camera (`focus`, `star`, `pulse`, `vignette`, `shutter`). `classic` sets only the camera. The cut between tiles passes through `shutter`, which is the background by default, so a light page does not flash black. The mask and card over photos, the `fx-glow` ring and the arrow of the cursor have fixed colors.

The render key has the hash of the style file and of its fonts, only for a style other than `classic`.

## Renderer version of a run

Each run records the renderer contract version that the plan and pages were written for, in `video.settings.rendererContract`. The current versions are `editorial-slides` 2, `html-tour` 2, `frame` 2, and `ads-video` 1. Slide 2 draws with the legacy SlideVideo, Tour 2 uses 9:16 tile pages with the HtmlTour presentation layer, and Frame 2 uses a separate AI HTML page for each frame and Chibi in the presenter zone. Runs created before the version was recorded count as version 1.

When `render --run-id` or `resume` finds a run whose version differs from the installed one, the command stops with error code `renderer_version_mismatch` (exit code 3) instead of drawing the old plan with the new renderer. `details` records `composition`, `pinned` (the run's version), and `current` (the installed version). To resolve it, create a new run from the same source to regenerate the script and pages.

## Bundled fonts

Rendering does not depend on the machine's fonts, so images are the same on macOS and Ubuntu:

- Slide and HTML Tour use Be Vietnam Pro 400 to 900 from the `@fontsource/be-vietnam-pro` package, which has full Vietnamese diacritics. In Tour pages, text without a `ds-*` class also uses Be Vietnam Pro, not the machine's `system-ui`. With a system font, Ubuntu would draw with DejaVu Sans and wrap lines differently from macOS.
- Be Vietnam Pro has no arrow glyphs. The `↑` and `↓` arrows of the legacy presentation layer, such as the arrow in the follow prompt on the end card, come from the bundled JetBrains Mono under the font name `Kit Symbols`. Other symbols outside the Be Vietnam Pro character set, such as `★`, `⑂`, and `●` in the Slide repo card, still come from the machine's fonts, so their shapes can differ between macOS and Ubuntu.
- Monospace text keeps the order `ui-monospace, SFMono-Regular, Menlo`. The name `Menlo` is declared as the bundled JetBrains Mono (`@fontsource/jetbrains-mono`), so machines without Menlo, such as Ubuntu, still draw code with a known font.
- The `frame-swiss-grid` and `frame-vignelli` packs ask for Helvetica, Helvetica Neue, and Arial. The kit declares all three names as Arimo 400/700, an SIL OFL 1.1 font with the same character widths as Arial and Helvetica.
- Fonts of the library packs are embedded in the pages, and the licenses are in `templates/frame-library/font-licenses/`.

## Golden frames for comparison with the original Voice UI

The repo holds golden frames captured from videos rendered by the original Voice UI (`create-video-from-md/my-ai-news-video` at `87f26b2`), stored in `fixtures/visual-golden/<renderer>/<case>/`. The tests render the same content with the kit at 1080×1920, 30 fps, then compare each frame with its golden frame using the SSIM metric from `ffmpeg`. SSIM measures the structural similarity of two images, from 0 to 1. Each frame must score at least 0.90. A frame below the threshold fails the test, and the test prints the path to the diff image.

| Golden set | Test command | Frames |
|---|---|---|
| Slide `repo-card`, fixture `mattpocock-skills` | `node --test tests/v14-template-parity.test.mjs` | 8 |
| HTML Tour `repo-tour`, fixture `mattpocock-skills` | `node --test tests/v10-html-tour.test.mjs` | 12 |
| Frame `repo-frame`, fixture `mattpocock-skills` | `node --test tests/v11-frame-renderer.test.mjs` | 8 |
| Paper Slide, six `paper-*` clips, drawn by an earlier version of the kit | `node --test tests/v36-paper-style.test.mjs` | 30, SSIM of at least 0.98 |
| Style `swiss`: two dark Slide clips, one paper clip, one Tour clip | `node --test tests/v38-visual-style.test.mjs` | 17, SSIM of at least 0.98 |
| 28 Frame library packs, each pack's `sample` data | `npm run test:frame-library` | 3 per pack, at 25%, 50%, and 90% of the duration |

Set the environment variable `CONTENTKIT_VISUAL_OUT=<thư mục>` (a directory) when running the Slide, Tour, or Frame tests to keep the extracted frames and diff images after the test finishes.

Some frames carry a `knownDifference` field in `golden.json`. It marks places where the golden frame contains a legacy bug that the kit intentionally does not copy, or where the kit intentionally behaves differently. The test still measures and prints SSIM for these frames but does not fail them:

| Golden set | Frame | Reason |
|---|---|---|
| Tour | 36 | Legacy loads the page into the browser intro without Tailwind and `ds.css`, so the golden frame shows an unstyled page. The kit shows the fully styled page. |
| Tour | 525 and 1575 | The bullets and the caption line of the tile are plain text without a `ds-*` class. Legacy draws this text with the system font of the capture machine (SF Pro on macOS). The kit draws it with the bundled Be Vietnam Pro, which is wider, so one bullet in frame 525 and the caption line in frame 1575 wrap to two lines. |
| `frame-ads-chibi` | 216 | The legacy demo page rotates through three sample campaigns, 4 seconds each. The kit shows only the campaign that the scene data selects. |
| `frame-play-mode` | all three frames | On the legacy page, the background and A-roll layers write their timelines before `window.__timelines` is created, so they throw an error and stay frozen. The kit creates this variable first, so both layers run as designed. |
| `vfx-text-cursor` | 38 | The kit types the text gradually at the template's `speed_cps`, while the legacy page shows the whole sentence from the start. |

### Comparing two versions of the renderer

Golden frames allow an SSIM of 0.90 (0.98 for the paper and style sets) and cover few scene kinds. To show that a change of the source keeps the picture, compare short clips before and after it:

```sh
node scripts/compare-renders.mjs --before <commit> --browser <chrome-headless-shell> --clip slide-a
```

`--list` prints the clips of `fixtures/visual/style-clips.json`; without `--clip` all of them run. The tool renders the old version twice as a control and the working tree once. Every frame needs an SSIM of at least 0.99 and a difference of at most 4 in Y, U and V on a 135×240 copy. The second check finds a changed color, which SSIM misses.

| Exit code | Meaning |
|---|---|
| 0 | Same picture. |
| 1 | A frame differs. The worst frame of both versions and a difference image are saved in `--out`. |
| 2 | Nothing was compared: wrong arguments, or a clip could not be rendered. |
| 3 | The two control renders differ, so the result says nothing. |

`--browser` must be a `chrome-headless-shell`, because desktop Chrome 159 skips parts of frames. The tool starts it with `--disable-partial-raster`; without this flag two renders of the same code can differ by up to 8 in color.

`--capture DIR` stores pictures of the version at `--before` as golden frames and compares nothing. The paper set was made this way. With `--style ID` the clips use that style; this option works only with `--capture`. The `swiss` set was made this way.

How to recapture the golden frames when the legacy UI changes, along with the `golden.json` format, is in [`fixtures/visual-golden/README.md`](../../fixtures/visual-golden/README.md).
