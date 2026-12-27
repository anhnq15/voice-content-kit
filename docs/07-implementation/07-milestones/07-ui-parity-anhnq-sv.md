---
title: Visual parity and presenter zone acceptance on anhnq-sv
type: reference
audience: [dev]
sources:
  - docs/07-implementation/05-tasks/02-ui-parity-and-chibi.md
  - tests/v10-html-tour.test.mjs
  - tests/v11-frame-renderer.test.mjs
  - tests/v13-frame-chibi.test.mjs
  - tests/v14-template-parity.test.mjs
  - tests/v15-visual-baseline.test.mjs
  - tests/v16-presenter-zone.test.mjs
  - tests/frame-library-media.mjs
last_verified: 2026-12-19
---

# Visual parity and presenter zone acceptance on anhnq-sv

This is the record of Task 5.1 in the [plan to restore the video look](../05-tasks/02-ui-parity-and-chibi.md), run on 2026-12-19. The goal is to check what git cannot capture: the fonts installed on Ubuntu, and the Chromium and `ffmpeg` builds on the render host. Visual comparison tests run on macOS only prove that the kit matches the legacy golden images on that same Mac. This run shows whether the real render host produces the same images.

## How it was run

The installation running on `anhnq-sv`, Studio data, services, systemd units, cron, and configuration were all left untouched. No system packages were installed and no services were restarted.

1. On the Mac, export the `feat/ui-parity-chibi` branch with `git archive` (the first time at commit `b66e38b`), then copy it to a temporary directory created with `mktemp -d` in the home directory on `anhnq-sv`. The git export includes `tests/` and `fixtures/`, while the `npm pack` tarball does not, so `git archive` replaces the `npm run test:pack` that the plan lists in step 1.
2. In the temporary directory, run `npm ci` with the Node already on the machine, with a private npm cache in the temporary directory.
3. Use the `chrome-headless-shell` that the installation uses (the `tools.browserBin` value in the Studio configuration), put into the run's `PATH` through a symlink in the temporary directory. The `TMPDIR` variable points into the temporary directory.
4. Run `tests/v15-visual-baseline.test.mjs`, `tests/v16-presenter-zone.test.mjs`, `tests/v10-html-tour.test.mjs`, `tests/v14-template-parity.test.mjs`, `tests/v11-frame-renderer.test.mjs`, `tests/v13-frame-chibi.test.mjs`, and `tests/frame-library-media.mjs`, with `CONTENTKIT_VISUAL_OUT` to keep the extracted frames. The Ubuntu frames are copied to the Mac and compared by SSIM with the frames from the same tests on macOS.
5. After each fix, copy the changed files to the temporary directory and rerun the related tests.
6. Delete the temporary directory when done.

## Environment

| Component | `anhnq-sv` | Mac used to capture golden images and run tests |
|---|---|---|
| Operating system | Ubuntu 26.04.1 LTS, x86_64 | macOS |
| Node | v24.24.0 | v25.9.0 |
| Chromium | Chrome for Testing 160.0.8195.19 (the installation's `chrome-headless-shell`) | Google Chrome 159.0.8154.108 |
| `ffmpeg` | 8.0.1 (Ubuntu package) | 8.1.1 |
| System fonts | 58 font files. `fc-match` resolves `system-ui`, `SF Pro`, and `Menlo` to DejaVu Sans, `Helvetica` to Liberation Sans, `monospace` to DejaVu Sans Mono | Has SF Pro, SF Mono, Menlo, Helvetica |
| Reduce motion option | Off | "Reduce motion" on |

The machine was not missing any tool needed for these tests. Chromium is not in the system `PATH`, so the kit needs `tools.browserBin` in the configuration, as the installation does.

## Results

SSIM measures the structural similarity between two images, from 0 to 1. The passing threshold is 0.90 for each frame against the legacy golden image. The "Ubuntu vs. macOS" column compares the frames of the same test on the two machines. The plan set a target of 0.98 for this column.

| Test suite | Ubuntu vs. golden images | Ubuntu vs. macOS |
|---|---|---|
| `v15-visual-baseline` (visual comparison harness) | 8/8 tests pass | Not applicable |
| `v16-presenter-zone` (layout audit) | 6/6 tests pass | Not applicable |
| Slide `repo-card` | 8/8 frames pass. Lowest 0.9359 (frame 75), average 0.9544. macOS: lowest 0.9246, average 0.9581. All 30 tests of `v14-template-parity` pass | 0.9307 to 0.9636. Layout and line breaks are identical. The differences are the blurred background and glass (blur), plus monospace text: macOS draws with SF Mono, Ubuntu with the packaged JetBrains Mono |
| `repo-frame` | 8/8 frames pass. Lowest 0.9021 (frame 602, macOS 0.9003), average 0.9387. All 15 tests of `v11-frame-renderer` pass | 0.9326 to 0.9890. Layout is identical; only text anti-aliasing differs |
| `repo-frame` with Chibi, region y < 1536 vs. the version without Chibi | 1.0000, 0.9793, 0.9932 (threshold 0.95). All 9 tests of `v13-frame-chibi` pass | Not applicable |
| HTML Tour `repo-tour`, first run | 11/12 tests pass. The visual comparison test has 3 frames below the threshold: 525 (0.8986), 1575 (0.8801), 1720 (0.8911) | 0.8856 to 0.9884 |
| HTML Tour `repo-tour`, after the fixes | Of the 9 frames without `knownDifference`, 8 pass, lowest 0.9464 (frame 75). Frame 1720 (end card) is still 0.8903 | 0.9681 to 0.9884, except frame 1720 (0.9018) |
| Frame library, first run | 2 frames below the threshold: `frame-bold-poster` frame 38 (0.8922), `frame-pentagram-stat` frame 30 (0.8674) | Not measured |
| Frame library, after the fix | 28/28 packs pass, 48/48 tests pass. Frames without `knownDifference`: lowest 0.9009 (`frame-product-promo-30s` frame 810), average 0.9700. macOS: lowest 0.9243, average 0.9781 | `frame-product-promo-30s` 0.90 to 0.91: the thin perspective grid on a black background is anti-aliased differently |
| Frame library, Arimo instead of Helvetica | The test `swiss-grid and vignelli bring their own Helvetica stand-in` passes: all three names Helvetica, Helvetica Neue, and Arial load from the packaged font, not the machine's Liberation Sans | Not applicable |

## Problems found and how they were handled

1. **Plain text on Tour pages picked up system fonts.** Text without a `ds-*` class uses Tailwind's default font stack (`ui-sans-serif, system-ui`). On Ubuntu this stack resolves to DejaVu Sans, which is wider than SF Pro, so bullets and caption lines wrapped differently from macOS. Commit `083e83b` makes plain text on Tour pages use the packaged Be Vietnam Pro, and declares the name `Menlo` as the packaged JetBrains Mono for monospace text. After the fix, both machines produce the same images (0.97 to 0.99). The golden images were captured on the Mac with SF Pro, so frames 525 and 1575 now differ from the golden images on both machines (0.9014 and 0.8843 on macOS). These two frames are marked `knownDifference` in commits `083e83b` and `2e86f2c`.
2. **Nine library packs stopped their animation when the machine had "Reduce motion" on.** These packs have a `@media (prefers-reduced-motion: reduce)` block that puts every animation into its final state. Chromium takes this option from the machine. The Mac that captured the golden images had it on, so both the golden images and the kit pages on the Mac were static and matched each other, while Ubuntu played the real animation. Commit `2e86f2c` changes this block to `@media not all` in the pack pages, sets `prefers-reduced-motion: no-preference` when capturing, and recaptures the golden images of the nine packs from legacy `87f26b2`.
3. **The end card arrow picked up a system font.** Be Vietnam Pro has no `↓` glyph, so the arrow in the follow invitation on the end card was bold SF Pro on macOS and thin DejaVu Sans on Ubuntu. Commit `2a35f88` takes the arrow from the packaged JetBrains Mono. The fix makes the invitation identical on both machines but does not bring frame 1720 up to the threshold.

## Open items

- **HTML Tour frame 1720 on Ubuntu reaches 0.8903.** This frame is the end card, which plays the video `templates/repo-tour/assets/channel-outro.mp4` at 1440×2560. Chromium downscales the video to 1080×1920, and decoding and downscaling differ between the two machines, so the whole background differs slightly (Ubuntu vs. macOS 0.9018). Both machines pick the same video frame. The problem is not caused by fonts. One option is to prepare the video at exactly 1080×1920 in advance, but that changes a template asset, so it has not been done.
- The Slide repo card uses the symbols `★`, `⑂`, and `●`, which Be Vietnam Pro does not have. These symbols still come from the machine's fonts. The Slide frames still pass on Ubuntu.
- The 0.98 target between Ubuntu and macOS is met only by HTML Tour after the fix. Slide and `repo-frame` sit at 0.93 to 0.99 because of the blurred background, monospace text, and anti-aliasing, although the layout is identical.
- Step 3 of Task 5.1, rendering through Studio for `repo-card`, `repo-tour`, `repo-frame`, and one library pack with and without Chibi, has not been done. The scope of this run did not allow updating the installation or touching Studio on `anhnq-sv`.
