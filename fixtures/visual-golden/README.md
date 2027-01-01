# Legacy golden frames for visual comparison

This directory holds golden frames captured from videos rendered by the original Voice UI, that is, the `create-video-from-md/my-ai-news-video` project at commit `87f26b2`. The kit tests render the same content and compare each image with its golden frame using the SSIM metric. SSIM measures the structural similarity of two images, from 0 to 1, and an image compared with itself scores 1. The pass threshold is 0.90 for each frame.

## Structure

Each golden set is in `fixtures/visual-golden/<renderer>/<case>/`, where `renderer` is `slide`, `tour`, or `frame`, and `case` is the name of a content fixture in `fixtures/visual/`. The `mattpocock-skills` fixture takes the script of run `c416a55c` (repo `mattpocock/skills`). Each directory contains 1080×1920 PNG files named `frame-<số frame>.png` (the frame number) and a `golden.json` file with these fields:

| Field | Meaning |
|---|---|
| `legacySha` | Full SHA of the legacy commit used for rendering. A set drawn by an earlier version of the kit has `kitSha` instead, see [Paper Slide](#paper-slide). |
| `command` | The render command run in the legacy export, for example `npx remotion render src/index.ts SlideVideo-mattpocock-skills out/mattpocock-skills-vi.mp4 --bundle-cache=false`. |
| `capturedAt` | Capture time, in UTC. |
| `assets` | Two runtime files that are not in the legacy git (`public/avatar.webp`, `public/end-video.mp4`) with their SHA-256, so you know the capture used the right versions. |
| `timing` | Fixture timing: 30 fps, 150 frames per scene (5 seconds), 11 scenes. |
| `frames` | List of `{ frame, file, note }`. `frame` is the frame index in the video, counted from 0. `note` says whether the frame is the middle of a scene or a scene transition. |
| `knownDifference` | Optional field, placed in individual elements of `frames`. It records the reason when the golden frame contains a legacy bug that the kit intentionally does not copy, or a place where the kit intentionally differs from legacy. The test still measures SSIM and creates a diff image for that frame, but does not fail because of it. Among the three renderers Slide, Tour, and Frame, only three Tour frames currently have this field. At frame 36, legacy loads the page into the browser intro without Tailwind and `ds.css`, so the page appears unstyled, while the kit shows the fully styled page. At frames 525 and 1575, the bullets and the caption line of the tile are plain text without a `ds-*` class. Legacy draws this text with the system font of the capture machine (SF Pro on macOS). The kit draws plain text on Tour pages with the bundled Be Vietnam Pro so that macOS and Ubuntu produce the same image. This font is wider, so one bullet at frame 525 and the caption line at frame 1575 wrap to two lines. The Frame library frames with this field are listed in the "Frame library" section below. |

Each renderer has 8 frames: the middle of 6 scenes representing the layout types (repo, bullets, workflow, code, workflow, title) and 2 scene transitions. A transition frame is offset from the scene boundary by a different amount per renderer, because each renderer's transition effect has a different length: Slide is offset 4 frames (8-frame crossfade), Tour 12 frames (800 ms transition), and Frame 2 frames (180 ms fade overlay). Tour has 4 extra frames to check the legacy presentation layer: the browser intro at frame 36, the topic chip rail at frame 525, the caption highlighting the word being read at frame 825, and the end card at frame 1720. To get the browser intro, the fixture's `tour.legacy.json` declares a 1.5-second `browserIntro`. Legacy defaults to 5.2 seconds, but an intro that long would cover frame 75, the middle frame of scene 1.

## Paper Slide

`paper/mixed-a/` protects the paper scenes of Slide, which the legacy sets do not show. Its 30 pictures come from the kit itself, from the commit before the paper scenes read visual styles. Each one is the last frame of a scene before the next scene fades in. The scenes are the six `paper-*` clips of `fixtures/visual/style-clips.json`, at 1080×1920 and 10 fps.

`golden.json` has `kitSha`, the full SHA of the kit commit that drew the pictures, with `command`, `browser`, `size` and `frames`. An entry of `frames` also names its `clip`. It has a `kitSha` of its own when it was taken later than the set.

```sh
node scripts/compare-renders.mjs --capture fixtures/visual-golden/paper/mixed-a --before <commit> --browser <chrome-headless-shell> --clip paper-e
```

The command draws the clips with the source of `--before`, not with the working tree, so a change must be committed before its pictures can be taken. Pictures of clips that are not named stay as they are. `tests/v36-paper-style.test.mjs` compares each picture with an SSIM of at least 0.98. CI skips it, because code and terminal use the monospace font of the Mac.

## Visual styles

`styles/<id>/` shows a visual style other than `classic`. No older version of such a look exists, so these pictures record what a person approved. Each is the last frame of a scene or tile before the next one starts. `styles/swiss/` has 17: four dark Slide layouts from the clip `slide-a`, five from `slide-b`, five paper Slides from `paper-a` and three tiles from `tour-repo`.

`golden.json` has the fields of the paper set, with `styleId` and `styleHash`, the SHA-256 of the style file. When the file changes, the test fails until you capture all clips again:

```sh
node scripts/compare-renders.mjs --capture fixtures/visual-golden/styles/swiss --style swiss --before <commit with the style file> \
  --browser <chrome-headless-shell> --clip slide-a,slide-b,paper-a,tour-repo
```

`--style ID` sends `styleId` with every clip and works only with `--capture`. In a golden picture each tile of a Tour has three seconds of narration, because the browser intro covers the start of the first one. Look at each picture before you commit it. `tests/v38-visual-style.test.mjs` compares them with an SSIM of at least 0.98, and CI skips it.

## Use in tests

`tests/support/visual.mjs` has three functions. `extractFrames(video, frames, outDir)` cuts the frames into 1080×1920 PNGs and rejects videos of a different size. `ssim(a, b)` reads the `All:` value from ffmpeg's `ssim` filter. `assertMatchesGolden(video, goldenDir, { threshold })` cuts exactly the frames in `golden.json` and compares them with the golden frames. When a frame is below the threshold, the function throws an error with the SSIM score and the path of the diff image created by the `blend=all_mode=difference` filter.

## Golden frames or the comparison tool

Golden frames show that the kit still draws like the original Voice UI. They cover a few scene kinds and allow an SSIM of 0.90, so a small change of color passes. When you change the renderer and the picture must stay the same, run `scripts/compare-renders.mjs`. It renders a clip with the old and the new source on the same machine, compares every frame by SSIM and color, and stores no picture. [Video layout](../../docs/02-architecture/05-video-layout.md#comparing-two-versions-of-the-renderer) describes the command.

## Recapture the golden frames

Recapture when the legacy UI changes, or when a fixture in `fixtures/visual/<case>/` changes content. The steps are as follows.

1. Check out the legacy commit you want to use. The script only runs when `git rev-parse HEAD` of legacy starts with the `LEGACY_SHA` constant in `scripts/capture-legacy-golden.mjs`. When switching to another commit, edit this constant first.
2. Run the command below from the kit root, once per renderer:

   ```sh
   node scripts/capture-legacy-golden.mjs slide mattpocock-skills --legacy ../create-video-from-md/my-ai-news-video
   node scripts/capture-legacy-golden.mjs tour mattpocock-skills --legacy ../create-video-from-md/my-ai-news-video
   node scripts/capture-legacy-golden.mjs frame mattpocock-skills --legacy ../create-video-from-md/my-ai-news-video
   ```

   The script exports the committed legacy files with `git archive HEAD` into a temporary directory, so uncommitted changes in the legacy checkout do not leak into the golden frames. Packages in `node_modules` are linked from the checkout. The script puts the fixture content where legacy reads it: `src/data/contents*.generated.json` for Slide and Tour, `public/contents/frame/2026/12/19/<case>/` for Frame. Frame also needs a silent audio file and captions split evenly according to `frame.audio.slides.json`. The script then runs the legacy render command, cuts the frames listed in `golden.json`, compresses the PNGs losslessly, and rewrites `golden.json`. The temporary directory is deleted when done. Add `--keep` to keep the legacy video for visual comparison.
3. Look at the new images before committing, and state the reason for recapturing in the commit message.

To change the frame list, edit `frames` in `golden.json`, keep the `note` field, and rerun step 2.

The legacy Frame render is a real-time Playwright recording, so transition frames can be off by one or two frames between captures. Slide and Tour render with Remotion, so they give the same result every time.

## Frame library

Golden frames for the 28 library packs are in `fixtures/visual-golden/frame-library/<pack>/`. Each pack has 3 images, captured at 25%, 50%, and 90% of the duration the kit gives the pack, that is, the `seconds` field in `pack.json`. The images are captured from the original legacy pack itself (`templates/frame/<pack>`), without going through kit code. The script builds the demo page with Voice UI's `buildFrameTemplatePreviewHtml`, which is also the page the legacy gallery shows. The demo page mounts the child compositions, then seeks the GSAP timeline and CSS animations to the time to capture. The compare and ads packs register their own timelines in `window.__timelines`. The script seeks these timelines to the same time too, the same way `render-frame.mjs` plays every timeline from t0.

The capture differs from the legacy demo in four ways:

- Duration. The demo infers duration from the `data-duration` attribute. For packs using `__VIDEO_DURATION__`, the inferred value is only the length of the first child composition, for example swiss-grid gets only 1.86 seconds. The script replaces `__VIDEO_DURATION__` with the kit's `seconds`. `golden.json` records both values, in `legacyDurationSec` and `seconds`.
- A-roll. The demo leaves `__VIDEO_SRC__` empty. The script substitutes a 2-second VP9 clip built from the image `fixtures/visual/frame-library/a-roll-poster.jpg`. The A-roll URL on S3 in kinetic-type is also replaced with this clip.
- Network. Fonts, Tailwind, and GSAP are loaded from CDNs as the pack declares, so the capture machine needs network access.
- Reduced motion. Nine packs (`frame-bold-poster`, `frame-bold-signal`, `frame-build-minimal`, `frame-creative-voltage`, `frame-electric-studio`, `frame-glitch-title`, `frame-liquid-bg-hero`, `frame-pentagram-stat`, `frame-takram-organic`) have an `@media (prefers-reduced-motion: reduce)` block that stops all animation at the final state. Chromium takes this preference from the machine, so a machine with "Reduce motion" on would capture a static page. `tests/support/page-capture.mjs` sets `prefers-reduced-motion: no-preference` for every capture, both golden frames and kit pages. On the kit side, pack pages also remove this block entirely (rewritten to `@media not all`), so videos always have animation whatever the render host has turned on.

On the kit side, `npm run test:frame-library` builds each pack's page with the `sample` data in `pack.json`. `sample.data` is the pack's original text, rewritten as data according to the pack's `bindings`. Compare packs also have `sample.presenter`, the original presenter timeline. The test opens the page in the same Chrome, seeks with the kit's clock (`runtime/frame-library-clock.js`), takes a screenshot, and computes SSIM against the golden frame.

Recapture command:

```sh
node scripts/capture-legacy-golden.mjs frame-library <pack|all> --legacy ../create-video-from-md/my-ai-news-video
```

The pass threshold is still SSIM 0.90 for each image. Three packs carry `knownDifference`:

- `frame-ads-chibi`, frame 216: the legacy demo rotates through three sample campaigns, 4 seconds each, so at second 7.2 it shows the second campaign. The kit shows only the campaign that the scene data selects, for the whole scene.
- `frame-play-mode`, all three frames: the pack's background and A-roll layers write their timelines into `window.__timelines` before this variable is created, so on the legacy page these two layers throw an error and stay frozen. The kit creates `window.__timelines` first, like the Hyperframes runtime, so both layers run as designed.
- `vfx-text-cursor`, frame 38: the kit types the text gradually at the `speed_cps` the template declares, while the legacy page shows the whole sentence from the start. At the 25% mark the kit is still typing.

The `frame/mattpocock-skills` set also carries it on frames 75 and 602: the kit starts the caption at y 1576, below the page content, while legacy ends it at y 1560.

When recapturing, the script keeps the `knownDifference` fields already recorded in `golden.json`.
