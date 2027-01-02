---
title: Plan to restore the video look of the original Voice UI and sync Chibi
type: reference
audience: [dev]
sources:
  - runtime/html-tour.jsx
  - runtime/tour-camera.mjs
  - runtime/editorial-slides.jsx
  - runtime/frame.jsx
  - runtime/frame-timeline.mjs
  - src/services/media/frame-library.mjs
  - src/services/media/tour-pack.mjs
  - src/services/media/generated-tour.mjs
  - src/services/generation.mjs
  - src/services/media/presenter-zone.mjs
  - runtime/layout-audit.mjs
  - src/services/media/tour-design.mjs
last_verified: 2026-12-19
---

# Restore the video look of the original Voice UI and sync Chibi

> **For the implementing agent:** use superpowers:subagent-driven-development or superpowers:executing-plans to work through each task. Steps use checkboxes (`- [ ]`) for tracking.

**Goal:** Slide, HTML Tour, Frame, and Frame library (originally Hyperframes) videos rendered by Voice Kit must match the output of the original Voice UI for the same content. Only after reaching that level, turn on Chibi, and Chibi must sit in the area that the page generation step has reserved.

**Architecture:** Voice Kit ports the legacy presentation layer (`create-video-from-md/my-ai-news-video` at `87f26b2`) as is, without rewriting a reduced version. Each renderer has a set of golden frames captured from legacy. Tests render the same content with Voice Kit and compare SSIM against the golden frames. Chibi goes through a shared contract called the "presenter zone": the page generation step knows Chibi is on, reserves that zone, and assigns IDs to the elements to be pointed at. An audit step in Chromium measures again before rendering.

**Tech stack:** Remotion 4.0.548, React 19, headless Chromium, `ffmpeg` with the `ssim` filter, Tailwind 4 precompiled with the CLI, GSAP 3.14.2, Be Vietnam Pro via `@fontsource`.

**Specification:** the "Current state" section right below. It records the results of the comparison on 2026-12-19, with code line numbers as evidence.

## Current state

Task [01-video-template-parity](01-video-template-parity.md) says "All three parts are done", but that task's acceptance only checks the schema, frame count, audio track, and whether two frames differ. The trial clips rendered at 360×640, 3 to 6 fps. No step compared images against legacy, so the defects below were not caught by tests.

### HTML Tour

- `src/services/media/repo-page.mjs` builds the `repo-tour` page itself: panels 1026px tall, spaced 1120px apart, while the video frame is 1920px tall. So each scene exposes a neighboring panel. With Chibi off, 869px still shows; with Chibi on, 628px shows.
- The kit adds a pan effect between scenes (`runtime/tour-camera.mjs:47-55`). Legacy deliberately removed panning because the neighboring panel bleeds into the frame (`src/HtmlTour/focus-math.ts:319-341`). The `repo-page` scenes have no selector, so no panel gets hidden.
- The page uses the `system-ui`/DejaVu fonts. The page's CSP has no `font-src`. The kit has no `ds.css` and no Tailwind. Legacy generates the page with `prompts/script-to-html.md` (868 lines) plus `public/ds.css`. Each legacy tile is a 1080×1920 `section`, with 384px at the bottom (`pb-96`) reserved for captions.
- [`templates/html-tour-generated/script-prompt.md`](../../../templates/html-tour-generated/script-prompt.md) has only one sentence. The AI-generated page is limited to exactly one screen of height (`runtime/render.mjs:72`, `tour-pack.mjs:22`).
- When Chibi is on, `tourPresenterArea` shrinks the page to 734×1325 and scales the whole page down to 68%.
- The kit renderer lacks many things compared with legacy:
  - Tile fade-in effects and the pulsing star highlight.
  - `RepoLabelOverlay`, `BrowserIntro`, chip rail, watermark, progress bar.
  - Glass-style captions, weight 800 text, karaoke-style highlighting of the current word.

### Slide

- The kit has all 15 scene types, but each is a reduced version of legacy. For example: code has no syntax highlighting, workflow has no connecting edges, stickman is only about 15 lines of SVG.
- The kit lacks legacy's "paper" mode (`paperTheme.ts`, 8 Paper* scenes).
- Legacy's presentation layer is almost entirely missing from the kit: transitions (`SlideTransition.tsx`), ambient background, glass panel, title gradient, karaoke captions, chip rail, watermark, lower third, progress bar, confetti, end card.
- The kit's prompts are 1 to 5 lines long. The legacy prompt `prompts/script-to-slides.md` has specific rules for each slide that the kit lacks:
  - 6 to 12 slides.
  - Titles of at most 9 words, bullets of at most 12 words.
  - Each slide has a `role` and `motion`.
  - No 3 consecutive slides of the same type.
- Chibi in Slide appears only in the `flow` scene. The arrow in this scene is fixed at `top 61%` and does not measure the real card position.

### Frame

- Legacy has AI write separate HTML for each frame (`prompts/frame-html.md`). The page gets a layout audit in the browser, then a round of AI UI review. The kit only fills data into the pack's fixed slots, so it loses the layout variety between frames.
- The kit has no story review step, no UI review step, and no `chibi-ad-content.mjs` ad content filter.
- Chibi is drawn on top of the page (`FrameChibiOverlay`), and the page reserves no space. With `repo-frame`, Chibi covers 267px at the bottom of the panel.
- The `repo-frame` canary shows the iframe content cut off around y=640/1920, while the overlaid highlight box still extends to y≈1287. `designHeight` computes to 1920 (`runtime/frame.jsx:416`). Task 3.1 identified the cause. The canary renders `repo-frame` at 360×640, because the canary run's template in `config/trending-modes-e9baad9-8208db4` on `anhnq-sv` sets `width: 360` and `height: 640`. The Frame page sits in an iframe 1080 wide and 1920 tall, then gets scaled down with `transform: scale(1/3)`. This iframe is a child of `AbsoluteFill`, a column flex container only 640px tall. The `flex-shrink` property defaults to 1, so Chromium shrinks the iframe from 1920 to 640 before scaling it down. As a result, the video shows only the top third of the page, that is, the part with y<640 in 1080×1920 coordinates. The highlight box still extends to y≈1287 because it uses the box measured inside the page and does not depend on the iframe height. At 1080×1920 the container is exactly 1920 tall, so the defect does not appear, and the test at that size passes even with the old code. The fix sets the iframe to `position: absolute` so that it is no longer a flex item. Tests for both 1080×1920 and 360×640 are in `tests/v11-frame-renderer.test.mjs`.

### Frame library (originally Hyperframes)

The 28 packs in the kit are copied from legacy's `templates/frame`. Eight of them are forks from `hyperframes/registry/examples`. The kit distorts the packs' visuals in the following ways:

- `frame-library.mjs:172-182` replaces the A-roll `<video>` with an empty `div`, so 5 packs lose their A-roll: swiss-grid, kinetic-type, warm-grain, play-mode, vignelli.
- `frame-library.mjs:150-164` replaces the first SVG with more than 4 `<text>` nodes with a static bar chart. So `frame-data-chart-nyt` loses its animated line chart.
- When a Chibi profile is selected, all 3 personas of `frame-ads-chibi` get the profile's same neutral image (`frame-library.mjs:248`).
- The pack timeline is stretched or compressed to fit the scene (`runtime/frame.jsx:422-424`). For example, a 15-second pack plays 10 times faster in a 1.4-second scene.
- swiss-grid and vignelli use the system Helvetica/Arial without packaging the font, so the images on Ubuntu differ from those on macOS.
- The kit has not ported `path-traced-3d` (WebGL), the 213 blocks, or the 238 components of Hyperframes.

## Global constraints

- The legacy repo is only for reading and for running renders to get golden images. Do not modify code in `../create-video-from-md`.
- Reference point: legacy `87f26b2`. Golden images are stored in `fixtures/visual-golden/<renderer>/<case>/` with a `golden.json` that records the SHA, the command run, and the time of each frame.
- The standard frame is 1080×1920, 30 fps. Tests compare images rendered at exactly this size, without downscaling.
- Passing threshold: SSIM ≥ 0.90 for each golden frame, measured with `ffmpeg -lavfi ssim` on 1080×1920 PNG images. For any frame below the threshold, the test prints the diff image path.
- Font: Be Vietnam Pro 400/700/800/900 has the Vietnamese character range. Monospace uses `ui-monospace, SFMono-Regular, Menlo` and a pre-packaged mono font for Linux.
- Shared presenter zone: the bottom band from y=1536 to y=1920, the same boundary as HTML's `pb-96`, Slide's `CONTENT_BOTTOM_SAFE` 420, and the 360 bottom safe zone of `frame-html.md`. Chibi stands in the bottom-left corner, size 240×360, x 24–264, y 1550–1910. Captions move to x 290–1040, at most 2 lines.
- Order within each part: reach SSIM without Chibi first, then turn on Chibi.
- Each task runs `npm test` before committing. Tasks that touch Frame also run `npm run test:frame-library`. Tasks that touch packaging run `npm run test:pack`.
- Commit messages have no `Co-Authored-By` line.

## Failure points that the per-task tests do not yet cover

1. **Content longer than the tile.** Vietnamese diacritics make lines taller, so a tile with 5 long bullets can overflow into the presenter zone. Expectation: the audit step reports an error and AI regenerates; no occluded video is rendered. The test is in Task 0.3.
2. **Chibi points at an element that is hidden or outside the frame.** Expectation: the pose falls back to `neutral` and no arrow is drawn. The test is in Task 5.2.
3. **The Ubuntu machine lacks system fonts.** Expectation: the render still uses the packaged fonts, and images on Ubuntu and macOS give SSIM ≥ 0.98. The test is in Task 0.1, run on `anhnq-sv`.
4. **Resuming an old run created before the renderer change.** Expectation: the old run re-renders with exactly the pinned renderer version, or reports clearly that it must be regenerated. The kit must not mix an old plan with a new renderer. The test is in Task 1.4.
5. **A very short scene on a long pack.** Expectation: the timeline stretch ratio stays within [0.5; 2]. Outside that range, hold the last frame or choose a suitable timeline segment instead of playing 10 times faster. The test is in Task 4.3.

---

## Part 0. Shared foundation

### Task 0.1: Visual comparison harness with legacy golden images

**Files:**
- Create: `scripts/capture-legacy-golden.mjs`. The script runs the render in the legacy checkout and writes golden images to `fixtures/visual-golden/`.
- Create: `tests/support/visual.mjs`.
- Create: [`fixtures/visual-golden/README.md`](../../../fixtures/visual-golden/README.md). This file records how to recapture golden images when legacy changes.
- Test: `tests/v15-visual-baseline.test.mjs`.

**Interfaces:**
- Produces: `extractFrames(videoPath: string, frames: number[], outDir: string): Promise<string[]>` returns 1080×1920 PNG files.
- Produces: `ssim(a: string, b: string): Promise<number>`.
- Produces: `assertMatchesGolden(videoPath: string, goldenDir: string, { threshold = 0.90 }): Promise<{ frame: number, ssim: number, diff?: string }[]>`. The function reads `golden.json`, which contains `{ legacySha, command, frames: [{ frame, file, note }] }`.

- [x] **Step 1:** write the tests `ssim của cùng một ảnh bằng 1` (SSIM of the same image equals 1) and `ssim của ảnh đen so với ảnh mẫu nhỏ hơn 0,5` (SSIM of a black image against the sample image is below 0.5). Use a sample PNG generated with `ffmpeg -f lavfi -i color`.
- [x] **Step 2:** run `node --test tests/v15-visual-baseline.test.mjs`. Expected result: FAIL because `tests/support/visual.mjs` does not exist yet.
- [x] **Step 3:** implement `extractFrames`, `ssim`, and `assertMatchesGolden`. Read the `All:` value from the stderr of `ffmpeg -lavfi ssim -f null -`. Create the diff image with `ffmpeg -lavfi blend=all_mode=difference`.
- [x] **Step 4:** implement `scripts/capture-legacy-golden.mjs <renderer> <case> --legacy ../create-video-from-md/my-ai-news-video`:
  - The script checks that legacy's `git rev-parse HEAD` equals `87f26b2`, and stops otherwise.
  - The script runs the legacy render command for the corresponding fixture, then extracts frames according to the list in `golden.json`.
  - The script writes nothing into the legacy directory, except the output directory that legacy already uses.
- [x] **Step 5:** run the tests. Expected result: PASS.
- [x] **Step 6:** commit with message `test: add golden-frame SSIM harness against legacy renders`.

### Task 0.2: Shared content fixtures for all four renderers

**Files:**
- Create: `fixtures/visual/mattpocock-skills/`, containing `source.json` taken from run `c416a55c` on `anhnq-sv`, and hand-written legacy configs: `slide.legacy.json`, `tour.legacy.json`, `frame.legacy.json`.
- Create: `scripts/legacy-config-to-plan.mjs`.
- Test: `tests/v15-visual-baseline.test.mjs`.

**Interfaces:**
- Produces: `legacyToPlan(kind: 'slide'|'tour'|'frame', legacyConfig: object): object` returns a plan valid under the kit schema. The purpose is for legacy and the kit to render the same content.

- [x] **Step 1:** write the test `legacyToPlan giữ nguyên narration, thứ tự cảnh và dữ kiện layout của 3 fixture` (legacyToPlan keeps the narration, scene order and layout data of the 3 fixtures). The test compares each corresponding `narration` and `layout.kind`.
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** implement `legacyToPlan`. Leave fields that the kit schema does not have yet for Task 2.1 to add to the schema. In the meantime, the script records those fields in `unmapped` and the test only warns.
- [x] **Step 4:** capture golden images with Task 0.1 for all 3 fixtures, 8 frames per fixture (the middle of each scene and 2 transition points). Commit the golden images.
- [x] **Step 5:** run the tests. Expected result: PASS.
- [x] **Step 6:** commit with message `test: add shared visual fixtures and legacy golden frames`.

### Task 0.3: Presenter zone contract and layout audit step

**Files:**
- Create: `src/services/media/presenter-zone.mjs`.
- Create: `runtime/layout-audit.mjs`, which runs in Chromium.
- Modify: `runtime/render.mjs`. Change `measureTourFocus` into `auditPages`, shared by Tour and Frame.
- Test: `tests/v16-presenter-zone.test.mjs`.

**Interfaces:**
- Produces: `PRESENTER_ZONE = { band: { y: 1536, height: 384 }, chibi: { x: 24, y: 1550, width: 240, height: 360 }, caption: { x: 290, width: 750, maxLines: 2 } }`.
- Produces: `auditPage(page, { chibi: boolean }): Promise<{ boxes: Record<id, Box>, violations: { id, reason }[] }>`. `reason` is one of `overlaps-presenter-band`, `outside-viewport`, `hidden`, `too-small`.
- Produces: `CliError('layout_violation', …)`, with the list of violations so that content generation can send them back to AI for fixing.

- [x] **Step 1:** write the test `trang có bullet tràn xuống y=1600 trả về overlaps-presenter-band khi chibi bật và không lỗi khi chibi tắt` (a page with a bullet overflowing to y=1600 returns overlaps-presenter-band when chibi is on and no error when chibi is off). Also write the test `phần tử display:none trả về hidden` (a display:none element returns hidden).
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** implement `auditPage`. The function measures `getBoundingClientRect` of every `[id]` and every text-bearing element in the tile under consideration. It waits for `document.fonts.ready` before measuring.
- [x] **Step 4:** run the tests. Expected result: PASS.
- [x] **Step 5:** commit with message `feat: shared presenter zone contract and Chromium layout audit`.

---

## Part 1. HTML Tour

Finish this part first, because this is the defect you saw in the real video.

### Task 1.1: Port ds.css, fonts, and precompiled Tailwind into the tour pack

**Files:**
- Create: `runtime/tour-design/ds.css`, copied from legacy `public/ds.css`. Font paths point to `node_modules/@fontsource/be-vietnam-pro/files`.
- Create: `src/services/media/tour-design.mjs`.
- Modify: `src/services/media/generated-tour.mjs:14`. Add `ds.css` and the fonts into the snapshot map before sanitizing.
- Modify: `src/services/media/tour-pack.mjs`. Allow the `svg`, `path`, `circle`, `rect`, `g` tags along with the `viewBox`, `d`, `fill`, `stroke` attributes so the GitHub logo can show. Still block `script`, `foreignObject`, and every external URL.
- Modify: `package.json`. Add `tailwindcss` 4.0.0, the exact version legacy uses, to `dependencies`.
- Test: `tests/v10-html-tour.test.mjs`, add new cases.

**Interfaces:**
- Produces: `compileTourCss(html: string): Promise<string>`. The function returns CSS containing `ds.css`, `@font-face` as data URLs, and the Tailwind utilities the page actually uses.
- Produces: `injectTourDesign(html: string, theme: 'repo'|'stat'|'terminal'): Promise<string>`.

- [x] **Step 1:** write the test `trang dùng class ds-eyebrow và aspect-[9/16] render ra font Be Vietnam Pro và tile cao 1920` (a page using the classes ds-eyebrow and aspect-[9/16] renders the Be Vietnam Pro font and a tile 1920 high). The test measures in Chromium: `getComputedStyle(h1).fontFamily` contains `Be Vietnam Pro`, `document.fonts.check('900 40px "Be Vietnam Pro"')` returns true, and the tile has `height === 1920`.
- [x] **Step 2:** run `node --test tests/v10-html-tour.test.mjs`. Expected result: FAIL.
- [x] **Step 3:** implement `compileTourCss` with the `tailwindcss` API, using the HTML itself as the class source. Implement `injectTourDesign`: insert `<style>` into the page and set `data-theme` on `<html>`.
- [x] **Step 4:** run the tests. Expected result: PASS. Also run `npm run test:pack` to make sure the fonts and Tailwind are in the tarball.
- [x] **Step 5:** commit with message `feat(tour): port ds.css, Be Vietnam Pro and precompiled Tailwind into tour pages`.

### Task 1.2: Pages with multiple 9:16 tiles and a hard-cut camera like legacy

**Files:**
- Modify: `src/services/media/generated-tour.mjs`. Change `tourViewport` from a fixed `{1080,1920}` to `{ width: 1080, height: 1920 * tileCount }`. Each tile is a `section[data-tour-tile]`.
- Modify: `runtime/render.mjs:72`, allow focus to be in any tile.
- Modify: `src/services/media/tour-pack.mjs:22`, remove `html { overflow: hidden }` for multi-tile pages.
- Modify: `runtime/tour-camera.mjs`. Default `panFrames: 0`, `fitPadding: 0`, `transitionMs: 800`. Hide every tile that does not contain the current scene's focus, equivalent to legacy's `data-tour-active`.
- Test: `tests/v10-html-tour.test.mjs`.

**Interfaces:**
- Consumes: `injectTourDesign` (Task 1.1).
- Produces: tour scenes gain `tileId: string`.

- [x] **Step 1:** write the test `tour 3 tile: mỗi cảnh chỉ thấy đúng tile của nó` (3-tile tour: each scene shows only its own tile). At the middle frame of each scene, measure the part of the frame outside the current tile: color difference from the background below 2%. Add an `assertMatchesGolden` case with `fixtures/visual-golden/tour/mattpocock-skills`.
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** implement the changes listed under Files.
- [x] **Step 4:** run the tests. Expected result: PASS, SSIM ≥ 0.90 against the legacy golden images without Chibi.
- [x] **Step 5:** commit with message `fix(tour): full 9:16 tiles with hard-cut camera, hide inactive tiles`.

### Task 1.3: Port legacy's page generation prompt and page validation step

**Files:**
- Create: [`templates/html-tour-generated/page-prompt.md`](../../../templates/html-tour-generated/page-prompt.md), copied from legacy's `prompts/script-to-html.md`. Drop the Tailwind CDN and image protocol parts if Task 1.5 is not done yet. Keep the tile recipes, the `pb-96` rule, the `repo|stat|terminal` themes, and the language rules as they are.
- Create: [`templates/html-tour-generated/camera-prompt.md`](../../../templates/html-tour-generated/camera-prompt.md), copied from `prompts/script-to-tour.md`.
- Modify: `src/services/generation.mjs:151-167`. `assembleTourPagePrompt` reads `page-prompt.md` along with `TARGET THEME`, `TARGET LANG`, and the Chibi state.
- Modify: `src/services/media/generated-tour.mjs`. Add `findUnsafeAtomicStatRow`, ported from `src/voice/html-layout.mjs:10-28`, and run `auditPage` (Task 0.3). On a violation, repair once, as legacy does.
- Modify: `templates/html-tour-generated/template.yaml`. Add `tourThemes: [repo, stat, terminal]` and rotate themes based on `history-store`.
- Test: `tests/v14-template-parity.test.mjs`, add new cases.

**Interfaces:**
- Consumes: `auditPage` (Task 0.3), `injectTourDesign` (Task 1.1).
- Produces: `assembleTourPagePrompt(source, template, config, repairing, { theme, chibi, violations })`.

- [x] **Step 1:** write the test `prompt trang chứa recipe tile và luật pb-96; khi chibi bật thì prompt nói rõ dải y≥1536 phải trống` (the page prompt contains the tile recipe and the pb-96 rule; when chibi is on the prompt states that the y≥1536 band must be empty). Also write the test `trang có stat và unit chung một hàng baseline bị từ chối rồi sửa lại một lần` (a page with stat and unit on one baseline row is rejected, then fixed once).
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** implement the listed changes.
- [x] **Step 4:** run the tests. Expected result: PASS.
- [x] **Step 5:** commit with message `feat(tour): port legacy page and camera prompts with layout validation`.

### Task 1.4: Switch `repo-tour` to the AI page in repo mode

**Files:**
- Modify: `templates/repo-tour/template.yaml`. Switch to the AI page flow, add `tourTheme: repo` and `repoMode: true`.
- Modify: `src/services/generation.mjs`. In repo mode, also append legacy's `prompts/repo-input.md` and `prompts/github-repo-intro.md`, copied into `templates/repo-tour/`.
- Modify: `src/services/media/repo-page.mjs`. Remove the `isTour` branch, keeping only the part used by `repo-frame` until Part 3.
- Modify: `src/services/media/render.mjs`. An old run with an old `renderer.version` renders with the pinned runtime, or reports `renderer_version_mismatch`.
- Test: `tests/v08-github-trending.test.mjs`, `tests/v10-html-tour.test.mjs`.

- [x] **Step 1:** write the test `repo-tour sinh trang có tile intro GitHub với owner/repo, stars, forks khớp nguồn` (repo-tour generates a page with a GitHub intro tile whose owner/repo, stars and forks match the source). Also write the test `resume run repo-tour tạo trước thay đổi không trộn plan cũ với trang mới` (resuming a repo-tour run created before the change does not mix the old plan with the new page).
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** implement the listed changes.
- [x] **Step 4:** run the tests. Expected result: PASS. Render the `mattpocock-skills` fixture at 1080×1920, 30 fps, and compare with the legacy golden images.
- [x] **Step 5:** commit with message `feat(repo-tour): generate repository tour pages like legacy repo mode`.

### Task 1.5: Port the HtmlTour presentation layer

**Files:**
- Create: `runtime/legacy/`. This directory copies legacy's `src/shared/*` (TopicChipRail, Watermark, ProgressBar, BrowserIntro, EndCardCTA, ConfettiBurst) and `src/HtmlTour/{CameraStage,CursorOverlay,AnnotationInk,RepoLabelOverlay,focus-math}.ts(x)` as is, along with [`runtime/legacy/NOTICE.md`](../../../runtime/legacy/NOTICE.md) recording the original SHA.
- Modify: `runtime/html-tour.jsx`. Use the components above instead of the reduced versions. Remove `TourMarks` and the black-box captions.
- Modify: `runtime/render.mjs`. Add `runtime/legacy/` to the list of files that webpack does not exclude on global installs.
- Create: `runtime/legacy/NarrationCaption.tsx`, copied from `SlideVideo/NarrationCaption.tsx`. Glass-style captions, weight 800, 44px, a 6-word window, highlighting the current word.
- Test: `tests/v10-html-tour.test.mjs`.

**Interfaces:**
- Produces: the `branding`, `topics`, `repoLabels`, and `browserIntro` props of the `html-tour` composition, with the same field names as legacy's `contents.tour.generated.json`.

- [x] **Step 1:** add 4 frames to the tour's `golden.json`: intro, chip rail, caption mid-highlight, end card. Write the SSIM comparison test for these 4 frames.
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** port the components, changing only import paths. Do not adjust the visuals.
- [x] **Step 4:** run the tests. Expected result: PASS, all 12 frames reach SSIM ≥ 0.90.
- [x] **Step 5:** commit with message `feat(tour): port legacy HtmlTour presentation layer`.

### Task 1.6: Chibi in HTML Tour per the presenter zone

**Files:**
- Modify: `runtime/tour-camera.mjs`. Remove `tourPresenterArea` and the `contain` mode. The page always displays at scale 1.
- Modify: `runtime/html-tour.jsx`. `TourPresenter` places Chibi at `PRESENTER_ZONE.chibi`. The arrow points at the measured box of `chibi.highlight.targetId`. That box comes from `auditPage`, not the whole tile.
- Modify: `src/services/generation.mjs`. When Chibi is on, the camera prompt receives the list of child element IDs in each tile to choose the `highlight` from.
- Test: `tests/v10-html-tour.test.mjs`.

- [x] **Step 1:** write the test `tour có chibi: vùng y<1536 giống ảnh mẫu không chibi (SSIM ≥ 0,95 trên vùng crop 1080×1536)` (tour with chibi: the y<1536 region matches the sample without chibi (SSIM ≥ 0.95 on the 1080×1536 crop)). Also write the tests `mũi tên kết thúc trong hộp của phần tử được trỏ` (the arrow ends inside the box of the pointed element) and `target bị ẩn thì pose về neutral, không có mũi tên` (when the target is hidden the pose returns to neutral, with no arrow).
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** implement the listed changes.
- [x] **Step 4:** run the tests. Expected result: PASS.
- [x] **Step 5:** commit with message `feat(tour): place Chibi in the presenter band and point at measured elements`.

---

## Part 2. Slide

### Task 2.1: Extend the slide-plan schema with legacy fields

**Files:**
- Modify: `src/contracts/slide-plan.v1.schema.json`. Add `role`, `motion`, `theme` per scene. Add the hero fields (`eyebrow`, `badges`, `stat`, `command`), `status` and `emoji` for bullets, `edges` and `broken` for workflow, `highlight` for code. Raise the code limit to 14 lines of 60 characters each. Keep backward compatibility: every new field is optional.
- Modify: `scripts/legacy-config-to-plan.mjs`. Remove the `unmapped` list.
- Test: `tests/m1.test.mjs`, `tests/v14-template-parity.test.mjs`.

- [x] **Step 1:** write the tests `legacyToPlan('slide') không còn trường unmapped` (legacyToPlan('slide') has no unmapped field anymore) and `plan cũ không có trường mới vẫn hợp lệ` (an old plan without the new fields is still valid).
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** modify the schema.
- [x] **Step 4:** run the tests. Expected result: PASS.
- [x] **Step 5:** commit with message `feat(slide): extend slide-plan schema with legacy role, motion and hero fields`.

### Task 2.2: Port legacy SlideVideo as the Slide renderer

**Files:**
- Create: `runtime/legacy/slide/`. This directory copies legacy's `src/SlideVideo/**`: SlideRenderer, slides/*, templates/*, theme.ts, paperTheme.ts, AmbientBackground, SlideTransition, NarrationCaption, AvatarOverlay, fonts.
- Modify: `runtime/editorial-slides.jsx`. The composition converts the kit plan into `SlideVideo` props through `runtime/legacy/slide/adapter.mjs` and renders them. Keep the kit's `repo` and `flow` as additional scene types, drawn with legacy theme tokens.
- Delete: `runtime/slide-layouts.jsx`, after all test cases run on the new renderer.
- Modify: fonts. Load weight 800 as well and the pre-packaged mono font.
- Test: `tests/v14-template-parity.test.mjs`.

**Interfaces:**
- Produces: `planToSlideProps(plan, renderer, style): SlideVideoProps`, located in `runtime/legacy/slide/adapter.mjs`.

- [x] **Step 1:** write the test `slide mattpocock-skills khớp ảnh mẫu legacy` (the mattpocock-skills slide matches the legacy sample images) for 8 frames. Also write the test `15 loại cảnh render bằng component legacy` (15 scene types render with legacy components): check `data-slide-kind` on the DOM.
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** port. Change only import paths and the adapter.
- [x] **Step 4:** run the tests. Expected result: PASS, SSIM ≥ 0.90.
- [x] **Step 5:** commit with message `feat(slide): render slides with the ported legacy SlideVideo`.

### Task 2.3: Port the Slide prompts

**Files:**
- Create: [`templates/editorial-vertical/script-prompt.md`](../../../templates/editorial-vertical/script-prompt.md), content from `prompts/script-to-slides.md`.
- Create: [`templates/slide-algorithm/script-prompt.md`](../../../templates/slide-algorithm/script-prompt.md), content from `prompts/algo-to-slides.md`.
- Create: a stickman prompt from `prompts/stickman-to-slides.md`, for templates with stickman scenes.
- Modify: `src/services/template.mjs`. Add a validator for the prompt's rules: 6 to 12 slides, titles of at most 9 words, bullets of at most 12 words, at most 5 bullets, no 3 consecutive slides of the same type, `punch` in no more than 1/3 of the slides. On a violation, AI gets one chance to repair.
- Test: `tests/v14-template-parity.test.mjs`.

- [x] **Step 1:** write the test `plan có 3 slide bullets liên tiếp bị từ chối với thông báo nêu đúng luật` (a plan with 3 consecutive bullet slides is rejected with a message naming the rule). Also write the test `số và đơn vị bị tách dòng bị từ chối` (a number and unit split across lines is rejected).
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** implement the validator and copy the prompts.
- [x] **Step 4:** run the tests. Expected result: PASS.
- [x] **Step 5:** commit with message `feat(slide): port legacy slide prompts and enforce per-slide content rules`.

### Task 2.4: Chibi in Slide per the presenter zone

**Files:**
- Modify: `runtime/legacy/slide/adapter.mjs` and `runtime/editorial-slides.jsx`. Chibi appears in every scene type when the template enables it, placed at `PRESENTER_ZONE.chibi`. Slide content keeps `CONTENT_BOTTOM_SAFE` 420 as in legacy, so nothing has to shrink.
- Modify: schema. Each scene has `chibi: { pose, highlight?: { targetId } }`. `targetId` is the `data-slide-el` of an element in the slide, for example `bullet-2`, `step-3`, `code-line-4`. `flow` remains valid.
- Modify: `src/services/generation.mjs`. The prompt lists the valid `targetId` values for each scene type.
- Test: `tests/v14-template-parity.test.mjs`.

- [x] **Step 1:** write the test `slide có chibi: vùng y<1536 khớp ảnh mẫu không chibi (SSIM ≥ 0,95)` (slide with chibi: the y<1536 region matches the sample without chibi (SSIM ≥ 0.95)). Also write the test `highlight step-3 làm mũi tên kết thúc trong hộp đo được của step 3` (highlighting step-3 makes the arrow end inside the measured box of step 3).
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** implement the listed changes. Replace the fixed `top 61%` arrow with coordinates measured in Remotion through a `ref`.
- [x] **Step 4:** run the tests. Expected result: PASS.
- [x] **Step 5:** commit with message `feat(slide): Chibi on every slide kind with measured highlight targets`.

---

## Part 3. Frame

### Task 3.1: Reproduce and fix the Frame iframe cut off at y≈640

**Files:**
- Test: `tests/v11-frame-renderer.test.mjs`, add new cases.
- Modify: file not yet known; depends on the cause found.

- [x] **Step 1:** write the test `repo-frame 1080×1920: pixel tại (540, 1000) thuộc panel, không phải màu nền #163453` (1080×1920 repo-frame: the pixel at (540, 1000) belongs to the panel, not the #163453 background color). Run it with the plan of the `mattpocock-skills` fixture.
- [x] **Step 2:** run the test. If FAIL, the defect is still there: find the cause with superpowers:systematic-debugging, record the cause in the commit message, then fix it. If PASS, the defect exists only in the old canary configuration: check the geometry in `config/trending-modes-e9baad9-8208db4` on `anhnq-sv` and write the conclusion in the Current state section.
- [x] **Step 3:** run `npm test` and `npm run test:frame-library`. Expected result: PASS.
- [x] **Step 4:** commit with message `fix(frame): <nguyên nhân đã xác định>` (`<nguyên nhân đã xác định>` is the identified cause).

### Task 3.2: Restore legacy's per-frame HTML generation flow

The decision was to restore the flow that generates separate HTML for each frame.

**Files:**
- Create: `templates/frame-ai/`. This template generates HTML for each frame with legacy's `prompts/frame-html.md` and `prompts/input-to-frames.md`, copied as is.
- Create: `src/services/media/frame-ai.mjs`, with 3 phases like `gen-frame-config.mjs`: plan, story review, per-frame HTML. It adds a layout audit (Task 0.3) and a UI review. Port `chibi-ad-content.mjs` as the filter.
- Modify: `templates/repo-frame/`. Switch to `frame-ai` in repo mode, with the GitHub hook and `browserIntro`. Remove `repo-page.mjs` after this step.
- Test: `tests/v11-frame-renderer.test.mjs`.

- [x] **Step 1:** write the test `frame-ai sinh 3 frame có bố cục khác nhau và qua audit` (frame-ai generates 3 frames with different layouts that pass the audit). Also write the tests `repo-frame khớp ảnh mẫu legacy` (repo-frame matches the legacy sample images) and `nội dung có giá hoặc lời kêu gọi mua bị bộ lọc chặn` (content with a price or a call to buy is blocked by the filter).
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** implement the 3 phases, keeping checkpoints and resume like the existing AI phases (`attemptId`, `dispatch_unknown`).
- [x] **Step 4:** run the tests. Expected result: PASS.
- [x] **Step 5:** commit with message `feat(frame): restore per-frame AI HTML with story and UI review`.

### Task 3.3: Chibi in Frame per the presenter zone

**Files:**
- Modify: `runtime/frame-timeline.mjs`. `chibiLayoutGeometry` takes its defaults from `PRESENTER_ZONE`. Remove the `left` placement at `top 29%`, except for packs that declare their own zone.
- Modify: the kit's `prompts/frame-html.md`. When Chibi is on, the prompt states that the bottom band must be empty and every element that can be pointed at needs an `id`.
- Modify: `runtime/frame.jsx`. The arrow uses the measured box (`measureElementBoxes` already exists).
- Test: `tests/v13-frame-chibi.test.mjs`.

- [x] **Step 1:** write the tests `frame có chibi: auditPage không có overlaps-presenter-band` (frame with chibi: auditPage has no overlaps-presenter-band) and `vùng y<1536 khớp bản không chibi (SSIM ≥ 0,95)` (the y<1536 region matches the version without chibi (SSIM ≥ 0.95)).
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** implement the listed changes.
- [x] **Step 4:** run the tests. Expected result: PASS.
- [x] **Step 5:** commit with message `feat(frame): Chibi in the presenter band with audited page layout`.

---

## Part 4. Frame library (originally Hyperframes)

### Task 4.1: Golden images for the 28 packs from the original packs

**Files:**
- Modify: `scripts/capture-legacy-golden.mjs`. Add a `frame-library` mode. The script renders each pack's `library/index.html` with the sample data in `pack.json`, exactly the way legacy uses it (`render-frame.mjs`), then captures 3 frames at 25%, 50%, and 90% of the timeline.
- Test: `tests/frame-library-media.mjs`.

- [x] **Step 1:** write the test `28 pack khớp ảnh mẫu ở dữ liệu mẫu (SSIM ≥ 0,90)` (28 packs match the sample images on sample data (SSIM ≥ 0.90)).
- [x] **Step 2:** run the test. Expected result: FAIL for the packs with the defects listed in the Current state section. Record the list of failing packs in the commit message.
- [x] **Step 3:** commit the golden images and test with message `test(frame-library): golden frames for all 28 packs`.

### Task 4.2: Remove the visual-distorting steps in `frame-library.mjs`

**Files:**
- Modify: `src/services/media/frame-library.mjs:150-164`. Remove the step that replaces the SVG with a bar chart. `frame-data-chart-nyt` receives `data` through `window.__kitInput` and draws the line itself as the original does.
- Modify: `src/services/media/frame-library.mjs:172-182`. A-roll accepts a local video asset when the template declares one. Without an asset, the pack uses a static poster it declares instead of leaving an empty `div`.
- Modify: `src/services/media/frame-library.mjs:248`. Each persona of `frame-ads-chibi` gets that persona's correct pose. A profile replaces only the selected persona.
- Modify: swiss-grid and vignelli. Package an openly licensed font in place of Helvetica and record it in `font-licenses/`. Record the font choice in NOTICE.
- Modify: [`templates/frame-library/NOTICE.md`](../../../templates/frame-library/NOTICE.md). Record accurately the changes from the originals: frame changed to 1080×1920, content translated, fonts changed, durations changed. Add the origin of the 13 packs that lack it.
- Test: `tests/frame-library-media.mjs`.

- [x] **Step 1:** use the failing cases from Task 4.1 as the red tests.
- [x] **Step 2:** fix item by item. One commit per item, with messages of the form `fix(frame-library): <mục>` (`<mục>` is the item).
- [x] **Step 3:** run `npm run test:frame-library`. Expected result: 28/28 packs reach SSIM ≥ 0.90.

### Task 4.3: Bound the timeline stretch ratio

**Files:**
- Modify: `runtime/frame.jsx:422-424` and `runtime/frame-library-clock.js`.
- Test: `tests/frame-library-media.mjs`.

**Interfaces:**
- Produces: `libraryClock(sceneSeconds, packSeconds): { rate: number, holdFrom?: number }`. `rate` is within [0.5; 2]. A scene longer than `2 × packSeconds` plays the whole timeline and then holds the last frame. A scene shorter than `0,5 × packSeconds` plays the first segment at rate 2.

- [x] **Step 1:** write the test `libraryClock(1.4, 15).rate === 2` and `libraryClock(150, 15)` returns a `rate` of 0.5 with `holdFrom`.
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** implement `libraryClock`.
- [x] **Step 4:** run the tests. Expected result: PASS.
- [x] **Step 5:** commit with message `fix(frame-library): bound timeline stretch to 0.5–2x`.

### Task 4.4: Chibi for library packs

**Files:**
- Modify: each pack's `pack.json`. Add a `presenterZone` declaration, or set `presenter: none`.
- Modify: `src/services/media/settings.mjs`. Allow Chibi only for packs that declare a `presenterZone` and pass the audit. Other packs return the `chibi_unsupported_for_pack` error and are not drawn over.
- Test: `tests/frame-library-media.mjs`.

- [x] **Step 1:** write the tests `bật chibi cho frame-swiss-grid trả lỗi chibi_unsupported_for_pack` (enabling chibi for frame-swiss-grid returns the error chibi_unsupported_for_pack) and `compare-a-b có chibi qua audit` (compare-a-b with chibi passes the audit).
- [x] **Step 2:** run the test. Expected result: FAIL.
- [x] **Step 3:** implement the listed changes.
- [x] **Step 4:** run the tests. Expected result: PASS.
- [x] **Step 5:** commit with message `feat(frame-library): allow Chibi only on packs that declare a presenter zone`.

---

## Part 5. Acceptance on the render host and documentation update

### Task 5.1: Acceptance on `anhnq-sv`

- [x] **Step 1:** build the new version with `npm run test:pack`, then copy the tarball to `anhnq-sv`.
- [x] **Step 2:** run `node --test tests/v15-visual-baseline.test.mjs` on Ubuntu. Expected result: images reach SSIM ≥ 0.98 against the images rendered on macOS.
- [ ] **Step 3:** through Studio, render `repo-card`, `repo-tour`, `repo-frame`, and one library pack for the `mattpocock/skills` repo, each with and without Chibi. Record `ffprobe` output and a contact sheet in `docs/07-implementation/07-milestones/`.

### Task 5.2: Chibi edge cases on all four renderers

- [x] **Step 1:** write the test `target bị ẩn hoặc ngoài khung thì pose về neutral và không có mũi tên` (when the target is hidden or out of frame the pose returns to neutral and there is no arrow), applied to Tour, Slide, Frame, and the library.
- [x] **Step 2:** run the test. Expected result: PASS.
- [x] **Step 3:** commit.

### Task 5.3: Update documentation

- [x] **Step 1:** edit `01-video-template-parity.md`. State clearly that that task's acceptance only checks the contract, and link to this document.
- [x] **Step 2:** add rows V15 (visual comparison) and V16 (presenter zone) to [`docs/07-implementation/02-status.md`](../02-status.md), with SHAs and results.
- [x] **Step 3:** update [`docs/01-setup/04-prepare-media.md`](../../01-setup/04-prepare-media.md), the section on Chibi per the presenter zone.
- [x] **Step 4:** commit with message `docs: record visual parity and presenter zone acceptance`.

## Progress and deviations from the plan

Updated on 2026-12-19. Part 0 through Part 5 were done on branch `feat/ui-parity-chibi`, from commit `453ff1a` to the last commit of the branch. Each task has its own commit, with a message in the form given in the task's last step. Deviations from the plan are recorded below with reasons.

### Part 0 and Part 1

- Task 1.4: renders created before the renderer change are not rendered with the old pinned runtime. The kit records the renderer contract version in `video.settings.rendererContract` and rejects a render with a different version with the `renderer_version_mismatch` error, which is the plan's "report clearly that it must be regenerated" branch. Current versions: `html-tour` 2, `editorial-slides` 2, `frame` 2, `ads-video` 1.
- Task 1.5: frame 36 of the Tour golden images carries `knownDifference`. Legacy loads the page into the browser intro without Tailwind and `ds.css`, so the golden image is an unstyled page. The kit shows a styled page.
- Task 1.6: a tile is audited on its own with `auditPage` using that tile as `root`. A Chibi target in another tile has no measured box, and Chibi stands `neutral`. The camera plan is not rejected when `targetId` belongs to another tile.

### Part 2

- Task 2.1: code keeps the limit of 120 characters per line instead of the 60 the plan states, so that old plans and legacy fixtures stay valid. The maximum number of lines was raised to 14 as planned.
- Task 2.2: the `repo` scene uses legacy's title hero. The `flow` scene remains the kit's own scene, drawn with legacy theme tokens (`runtime/slide-flow.jsx`). The `Menlo` mono font falls back to the packaged JetBrains Mono on machines without Menlo.
- Task 2.3: the commit has the message `Use legacy slide prompts verbatim for slide templates`, which differs from the message in the plan. The template declares `promptFormat: legacy-slides`, the kit sends the legacy prompt verbatim, and there is always at least one repair round when a plan violates the prompt's rules.
- Task 5.2 found one more defect in Task 2.4: at the first frame of a scene, an element not yet visible (opacity 0) was still measured, so Chibi pointed at empty space. The fix is in commit `d83aeb1`.

### Part 3

- Task 3.1: the defect reproduced at the canary's 360×640 frame and did not reproduce at 1080×1920. The cause is recorded in the Current state section, Frame part.
- Task 3.2: the decision was to restore. The `frame-ai` flow has four checkpointed AI phases: plan, story review, per-frame HTML, UI review. `repo-page.mjs` was deleted. The `repo-frame` golden images reach SSIM from 0.900 to 0.976 on macOS, of which frame 602 reaches only 0.9003.
- Task 3.3: Chibi on Frame AI pages appears only when the render selects a Chibi profile. Each scene's cue comes from the page: if there is an element with `data-presenter-target` and an `id`, Chibi points at it; otherwise it stands `neutral`. The `frame-chibi` pack and the A/B fixtures keep their declared layout; packs without a declaration use `PRESENTER_ZONE`.

### Part 4

- Task 4.1: golden images were captured from the demo page that legacy's gallery uses (`buildFrameTemplatePreviewHtml`), not through `render-frame.mjs`. The script replaces `__VIDEO_DURATION__` with the kit's `seconds` and replaces the empty A-roll with a 2-second sample clip. Three packs carry `knownDifference`: `frame-ads-chibi` frame 216, all three frames of `frame-play-mode`, `vfx-text-cursor` frame 38.
- Task 4.2: A-roll packs use a neutral poster declared by the pack when the template has no clip yet. Besides the items listed in the plan, two other defects were fixed: a page declared UTF-8 after the inlined runtime, so `vfx-text-cursor` showed garbled text, and `vfx-text-cursor` lost its line breaks and attribution line.
- Task 4.4: `pack.json` declares `presenterZone: { "selector": ".presenter-stage" }` or `presenterZone: "none"`, instead of `presenter: none` as the plan states, because the `presenter` field is already used for the character type (`compare`, `ads`). The audit step measures the opaque part of the character image and reports the reason `overlaps-presenter-zone`. The `chibi_unsupported_for_pack` error is reported at both the generation step (`presentation.chibi`) and the preflight step (`--chibi-profile`).
- In Part 4, `NOTICE.md` records the origin of the packs taken from frontend-slides and huashu-design (MIT) but does not yet include the license text. Task 5.3 adds `templates/frame-library/LICENSE-MIT-frontend-slides` and `templates/frame-library/LICENSE-MIT-huashu-design`.

### Part 5

- Task 5.1: the test build was copied to `anhnq-sv` with `git archive` instead of the `npm run test:pack` tarball, because the tarball has no `tests/` and `fixtures/`. The installation, Studio, and services on the machine were not touched. The run found three machine-dependent defects, now fixed: plain text on Tour pages picked up system fonts (`083e83b`), nine library packs stopped their animation when the machine had "Reduce motion" on (`2e86f2c`, with recaptured golden images for the nine packs), and the end card arrow picked up a system font (`2a35f88`). Frames 525 and 1575 of the Tour golden images are marked `knownDifference`, because the golden images draw plain text with the Mac's SF Pro. After the fixes, all visual comparison tests pass on Ubuntu except Tour frame 1720 (end card, 0.8903), because Chromium downscales the 1440×2560 outro video differently on the two machines. The 0.98 target between Ubuntu and macOS in step 2 is met only by HTML Tour; Slide and `repo-frame` sit at 0.93 to 0.99 although the layout is identical. Step 3, rendering through Studio, was not done because the scope of this run did not allow touching Studio on the machine. Detailed results are in the [acceptance record on `anhnq-sv`](../07-milestones/07-ui-parity-anhnq-sv.md).
- Task 5.2: the "target hidden or outside the frame" case does not apply to library packs, because the compare and ads packs have no target to point at. Instead, the tests check two things at the render level: a pack page with text under the character image stops rendering with `layout_violation`, and `frame-ads-chibi` rendered with a Chibi profile changes only the character stage. For Slide, the test found the defect of a not-yet-visible element still being pointed at, recorded in Part 2. For Tour, a target outside the frame can really happen only when `targetId` belongs to another tile, because page generation already rejects text outside the tile.
- Task 5.3: besides the files listed in the plan, the documentation update also covers [`fixtures/visual-golden/README.md`](../../../fixtures/visual-golden/README.md), [`docs/07-implementation/05-tasks/00-README.md`](00-README.md), `docs/07-implementation/07-milestones/`, and [`templates/frame-library/NOTICE.md`](../../../templates/frame-library/NOTICE.md).

## Out of scope

- Porting the 213 blocks and 238 components of Hyperframes, and the `path-traced-3d` pack that uses WebGL. This needs a separate task, after the 28 existing packs meet the bar.
- Changing code in the legacy repo, the gateway, or the 17:30 Orca schedule.

## Order of work and review stops

| Batch | Task | Stop for your review |
|---|---|---|
| 1 | 0.1, 0.2, 0.3 | Legacy golden images of the 3 fixtures |
| 2 | 1.1 to 1.6 | `repo-tour` mattpocock/skills video, with and without Chibi |
| 3 | 2.1 to 2.4 | `repo-card` and regular Slide videos |
| 4 | 3.1 to 3.3 | `repo-frame` video |
| 5 | 4.1 to 4.4 | Contact sheet of 28 packs |
| 6 | 5.1 to 5.3 | Acceptance on `anhnq-sv` |

V15 and V16 are merged into `main` through `78a0b2e`. The regression at `7ab4eca` passed 195 cases on macOS, skipping the Chromium case that runs only on Linux. [Status](../02-status.md)
