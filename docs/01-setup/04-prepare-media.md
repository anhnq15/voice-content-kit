---
title: Prepare media and render video
type: how-to
audience: [dev, ops]
sources:
  - runtime/setup-media.sh
  - runtime/media_pins.py
  - runtime/editorial-slides.jsx
  - runtime/html-tour.jsx
  - runtime/frame.jsx
  - runtime/ads-video.jsx
  - src/services/template.mjs
  - src/services/artifacts.mjs
  - src/services/media/settings.mjs
  - src/services/slide-options.mjs
  - src/services/media/ads-pack.mjs
  - src/pipeline/video.mjs
  - templates/ads-vertical/template.yaml
  - templates/editorial-chibi-vertical/template.yaml
  - templates/frame-chibi/template.yaml
  - templates/html-tour-chibi/template.yaml
  - src/services/media/render.mjs
  - src/services/media/frame-library.mjs
last_verified: 2027-01-01
---

# Prepare media and render video

## GitHub Trending

In Studio, choose **GitHub Trending**, then choose Slide (`repo-card`), HTML Tour (`repo-tour`), or Frame (`repo-frame`). HTML Tour creates a dedicated page for the repo and moves the camera between sections. Frame renders each section as a separate frame. These two styles let you turn Chibi on or off.

All three styles share content drawn from multiple README sections, a 7 to 14 scene outline, and a check of commands against the source document. When the daily source does not have enough usable repos, the collector expands to the weekly, monthly, and per-language feeds. Studio skips repos already reserved within the same dedup scope and keeps looking for another one.

Before rendering images, Voice Kit measures the timeline from the processed WAV at the selected voice speed and adds the outro duration. By default, one attempt can request a rewrite at most twice. The artifact is handed off only when the MP4 is at least 150 and under 180 seconds long. If the repair attempts run out and the length is still off, Studio shows an error that asks for review.

## Requirements

| Capability | Tools and reference versions |
|---|---|
| Vietnamese CPU voice | The installer baseline uses Python 3.12.11, VieNeu 3.2.3, ONNX Runtime 1.24.4, and the pinned Turbo model and MOSS codec. [Model and codec revisions](../../runtime/media_pins.py) · [Ubuntu runtime upgrades](../04-operations/05-upgrade-vieneu.md) |
| Render Slide | FFmpeg/FFprobe 8.1.1 and Chrome Headless Shell 154.0.8037.57 are the macOS arm64 reference versions. The npm lockfile pins Remotion 4.0.548 and the Be Vietnam Pro 5.2.8 font. [FFmpeg](https://ffmpeg.org/download.html) · [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) |
| Caption | `segment` and `disabled` use the WAV timeline. `word` adds Whisper.cpp 1.9.1 and the `ggml-small.bin` model. [Whisper.cpp](https://github.com/ggml-org/whisper.cpp/tree/v1.9.1) · [Model pinned by revision](https://huggingface.co/ggerganov/whisper.cpp/blob/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-small.bin) |

The SHA-256 of `ggml-small.bin` is `1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b`.

## Prepare for offline rendering

Do this on the video machine while it still has network access. Pick a Hugging Face cache dedicated to the kit and keep the same `HF_HOME` at render time. The script downloads 2 pinned snapshots into the cache and prepares a venv. This environment is separate from the gateway's Python. The script stops if `HF_HUB_CACHE` is set, so unset that variable first.

```sh
unset HF_HUB_CACHE
export HF_HOME="$PWD/my-content/cache/huggingface"
bash ./contentkit-install/runtime/setup-media.sh "$PWD/my-content/.venv-media"
```

Install FFmpeg/FFprobe and Chrome Headless Shell as listed in the table above. For example, install the reference Chrome on macOS arm64 into a runtime directory of your own:

```sh
chrome_version=154.0.8037.57
curl -fL "https://storage.googleapis.com/chrome-for-testing-public/$chrome_version/mac-arm64/chrome-headless-shell-mac-arm64.zip" -o ./chrome.zip
unzip ./chrome.zip -d ./browser
```

## Export Slide video

The render step runs only on Linux and macOS, and needs `python3` in `PATH` to hold the render lock. Each machine renders 1 video at a time; a 2nd attempt reports `lock_busy`.

Configure a Python that has VieNeu and ONNX Runtime, the model and codec installed into the Hugging Face cache, FFmpeg/FFprobe, and Chromium. See the [media Python versions](../../runtime/media-requirements.txt) and [model revisions](../../runtime/media_pins.py) shipped with the package. The `generate` command needs only the gateway.

Add the media configuration to the project's `contentkit.yaml`.

```yaml
tools:
  ffmpegBin: ffmpeg
  ffprobeBin: ffprobe
  browserBin: /path/to/chromium
tts:
  defaultProfileByLanguage: {vi: narration}
  profiles:
    narration:
      engine: vieneu
      language: vi
      pythonBin: ./.venv-media/bin/python
      model: pnnbao-ump/VieNeu-TTS-v3-Turbo
      voice: {kind: model-default}
captions: {mode: segment, language: vi}
```

`voice` also accepts `{kind: preset, name: 'Phạm Tuyên'}` or `{kind: reference, audioPath: ./voices/reference.wav}`. Use `--voice-ref PATH` to pick separate reference audio for one run. `captions.mode` defaults to `segment` and records approximate timing per segment. `word` uses `tools.whisperBin` and `captions.modelPath` to get per-word timestamps on the final WAV. `disabled` keeps the WAV and scene timing.

When you create a Slide in Content Studio, go to **Thông số dựng video → Phụ đề** (Video render settings → Captions) and choose **Bật theo lời đọc** (On, following the narration), **Canh từng từ bằng Whisper** (Align word by word with Whisper), or **Tắt** (Off). With the CLI, use `--hide-captions` or `--show-captions` on `run` and `render`. To change captions on an existing Slide, use `contentkit render --run-id RUN_ID --rerender --hide-captions`, or `--show-captions` to turn them back on.

Set `tools.browserBin` to the path of the installed executable. For offline rendering, use the plan from a generated run or an example inside the template. Remotion serves the bundle to the browser over loopback. Keep loopback connections open when you cut external network access.

### Choose the browser

Chrome Headless Shell is the recommended browser. Full Chrome, including Chrome for Testing, also works. Its real window stays at 756×556 whatever the video size is, and it can capture a frame before the layers below that window are painted. Captions and logos near the bottom edge then disappear on some frames, more often with several render tabs. The kit therefore opens the browser with a window larger than the video (`windowFlags` in `runtime/render.mjs`).

The fault and the fix were measured on macOS arm64 with Chrome 159 and Chrome for Testing 161. After you install or upgrade a full Chrome on a render host, check it from a source checkout of the kit. The test needs FFmpeg and takes about 30 seconds.

```sh
RENDER_WINDOW_BROWSER=/usr/local/bin/chromium node --test tests/render-window.test.mjs
```

A failure lists the frames that lost the caption or the logo. In that case set `tools.browserBin` to a `chrome-headless-shell`.

```sh
contentkit render --config ./my-content/contentkit.yaml \
  --template editorial-vertical \
  --plan ./contentkit-install/templates/editorial-vertical/examples/plan.json
```

After the render command, check `video.media` in `run.json` or use `ffprobe -v error -show_streams -of json PATH.mp4`. The Slide fixture has H.264 and AAC, 1080×1920, 30 fps, 48 kHz audio.

```sh
contentkit run --config ./contentkit.yaml --template my-editorial --url https://example.com/
contentkit render --config ./contentkit.yaml --run-id RUN_ID --voice-ref 'Giọng mẫu.wav'
contentkit render --config ./contentkit.yaml --template my-editorial --plan ./plan.json
contentkit resume --config ./contentkit.yaml --run-id RUN_ID
```

Output goes to `paths.outputDir` (`exports`) by default. Use `--output PATH.mp4` to choose a different destination. The manifest records the video result under `video`, including the MP4 path, hash, measured properties, and the WAV, timing, and caption checkpoints. `render --run-id` applies the current media configuration to the saved plan and template. Change `render.background` or `render.accent` to re-render with new colors and reuse the verified WAV and cues. `resume` continues with the media configuration and the copy of the reference audio recorded for that run.

### Slide with Chibi

Choose `editorial-chibi-vertical` and provide a topic, text, file, or URL to generate a script, metadata, and a three-step diagram. The source should carry one example all the way from the starting situation, through the main action, to the result. For instance, the same line of text appears in meeting minutes, is sent to an API, and then becomes a to-do list.

- In `slide-plan/v1`, declare the diagram once in `flow`. Each card has a label, a title, and a concrete detail.
- Write three consecutive `layout.kind: flow` scenes with `layout.step` set to 1, 2, and 3. The narration of each scene talks about the matching card. You can put opening and closing scenes with other layouts outside the sequence.
- The renderer keeps the diagram and the character in the same position. Cards light up at narration cue points measured on the WAV. When a `flow` scene does not declare `chibi`, Chibi stands at steps 1 and 3 and points at the card for step 2.
- When the template enables Chibi, Chibi appears in every Slide scene type, not only `flow` scenes. Each scene can declare `scenes[].chibi` with `pose` (`neutral` or `point-right`) and `highlight.targetId`. `targetId` is the name of an element in that same scene: `heading`, `bullet-N`, `step-N`, `code-line-N`, `repo`, or `stats`, depending on the scene type. A plan with a `targetId` that the scene does not have is rejected at the plan check. The renderer measures the element's actual position on each frame and draws an arrow to it. If the element is not visible yet (fully faded at the start of the scene), hidden, too small, or outside the frame, Chibi stands in the `neutral` pose with no arrow. The shared layout rules are in [Chibi presenter area](#chibi-presenter-area).

```sh
contentkit generate --config ./contentkit.yaml --template editorial-chibi-vertical \
  --text 'Ứng dụng đọc biên bản họp, gửi văn bản qua API, rồi nhận bản tóm tắt.'
contentkit render --config ./contentkit.yaml --run-id RUN_ID
```

Use `contentkit run` with the same source to generate content and export the MP4 in one pass. To check the layout from the sample plan, use the direct render command below.

```sh
contentkit render --config ./contentkit.yaml --template editorial-chibi-vertical \
  --plan ./contentkit-install/templates/editorial-chibi-vertical/examples/plan.json
```

To customize colors, set `render.background` and `render.accent` in the config. [Swap the Chibi character](#swap-the-chibi-character) explains how to keep the three-step layout and replace only the image set. [Slide prompt](../../templates/editorial-chibi-vertical/script-prompt.md) · [Sample plan](../../templates/editorial-chibi-vertical/examples/plan.json)

## Render HTML Tour from a snapshot

Use a pack with `outputSchema: tour-plan/v1`, `renderer.kind: remotion`, and
`renderer.composition: html-tour`. Put HTML, CSS, images, and fonts in
`assetsDir`. Each asset ID is the file name without its extension and must be
unique within the pack. The timeline follows the order of segments in `scenes`.
Each segment specifies `page` as an HTML ID, `viewport` in pixels, and `focus`
as a bbox inside the viewport. You can add a selector, which must match exactly
one element on the page, to mask other regions that have declared selectors. The
camera holds a region according to the cue points of the final WAV, moves to the
next region at the next segment cue point, and uses `transitionMs` for the
darkening effect at boundaries.

```sh
contentkit templates check --path ./pack-tour
contentkit render --template-path ./pack-tour --plan ./tour-plan.json --json
contentkit resume --run-id <run-id> --json
```

`contentkit run --template-path ./pack-tour --text ...` uses the same contract
for AI output. A render with a corrected camera needs a new render invocation.
Resume rereads the pack and plan snapshotted in the run and reuses the
hash-checked voice and caption checkpoints. You can set
`capabilities.disabledRenderers: [html-tour]` to stop accepting new Tours while
prepared runs continue.

A snapshot is static HTML with local CSS, including unconditional `@import` and
`url(...)` pointing to images or fonts in the pack. Remotion renders the
processed page in a script-disabled iframe with a CSP that blocks loading
external resources; images and fonts are embedded from the snapshot. For pages
that use Tailwind, JavaScript, animated SVG, iframes, or network resources,
prepare their HTML and CSS before packaging the pack. Static images support PNG,
JPEG, WebP, and AVIF. Fonts support WOFF, WOFF2, TTF, and OTF.

The `render --plan` command also accepts a legacy config with `segments`; the
basename of the legacy page must match the HTML ID in the pack, and fps must
match the renderer if declared. The `mapLegacyTourPlan` adapter also takes
`pageMap` when you need to rename pages. The adapter checks bboxes, selectors,
and live features before it opens the browser. The kit's voice and caption modes
apply to the WAV that the kit creates. Legacy cues take the full narration from
`narration`; short label text on tiles stays in the snapshotted HTML. A new Tour
plan can set `scenes[].caption` to override cue text in per-segment caption mode.
The legacy browser intro, avatar, outro, repo overlay, annotations, and cursor
are not yet mapped in static Tour.

The `fixtures/v1/html-tour` fixture records camera cue points from legacy
`87f26b2` and image colors at four frames, with a per-channel color tolerance of
8 and a scene transition cue tolerance of one frame. The
`tests/v10-html-tour.test.mjs` test uses Chromium, FFmpeg, and a fixed sine WAV
in place of the TTS model to check camera, caption, the V1 artifact, and
cancel/resume. This sample compares the camera and cues of two static segments.

### HTML Tour with Chibi

Choose `html-tour-chibi` to generate narration, captions, and a plan for the sample snapshot about a summarization API. The template ships with the `api-summary` page and takes a `--text` source to guide the storytelling. When you change the topic or the interface, prepare a static HTML snapshot along with a new prompt and coordinates in a separate pack. [HTML Tour prompt](../../templates/html-tour-chibi/script-prompt.md) · [Sample snapshot](../../templates/html-tour-chibi/assets/api-summary.html)

```sh
contentkit generate --config ./contentkit.yaml --template html-tour-chibi \
  --text 'Giải thích cách một dòng trong biên bản đi qua body.text và trở thành bản tóm tắt.'
contentkit render --config ./contentkit.yaml --run-id RUN_ID
```

To see an example with finalized narration and layout, render the sample plan directly.

```sh
contentkit render --config ./contentkit.yaml --template html-tour-chibi \
  --plan ./contentkit-install/templates/html-tour-chibi/examples/plan.json --json
```

Put the UI labels, page ID, and bbox you want narrated into the prompt or sample plan so the gateway has the data to pick the right highlight. The renderer reads HTML from the pack snapshot. When you only need to change the presenter image, follow [Swap the Chibi character](#swap-the-chibi-character) and keep the HTML snapshot, viewport, and focus unchanged.

- In `tour-plan/v1`, keep the same `page`, `viewport`, and `focus` while the story moves through several regions of one page. Use `camera.kenBurns: false` and `camera.transitionMs: 0` to keep the camera still and the picture continuous across the three beats.
- Set `scenes[].chibi.pose` to `neutral` or `point-right`. `scenes[].chibi.highlight` takes a bbox in viewport coordinates that lies within `focus`. The `point-right` pose uses the `focus` region if you omit `highlight`. The sample highlights the input file, `body.text`, and `response.summary` in turn.
- The renderer keeps the snapshot at scale 1 and places Chibi in the left corner of the presenter band at the bottom of the frame, overlapping the bottom of the snapshot. So the snapshot must leave the y band from 1536 to 1920 empty. The highlight box changes with the narration segment. The highlight box and character border colors come from `render.accent`, and the background outside the page comes from `render.background`. The interface colors inside come from the snapshot's CSS.
- For AI-generated pages (`html-tour-generated`, `repo-tour`), the camera plan sets `scenes[].chibi.highlight.targetId` to the ID of an element in the scene's tile. Before rendering, Chromium measures that element's box in the tile. If the element is hidden, too small, outside the tile, or belongs to another tile, Chibi stands `neutral` with no arrow. A page whose text intrudes into the presenter band is rejected; see [Chibi presenter area](#chibi-presenter-area).

## Swap the Chibi character

A Chibi pack selects 2 assets in `renderer.chibi` in `template.yaml`. `neutralAssetId` is the standing pose, and `pointRightAssetId` is the pose pointing to the right. The ID is the file name without its extension. Put 2 PNG or WebP images with transparent backgrounds in the pack's `assetsDir`. Keep the same aspect ratio, foot line, and relative fingertip position, because the renderer uses a fixed position to connect the pointer line.

To change the images for one pack, replace the 2 image files under the same names or update the 2 asset IDs. To keep several characters, copy the pack into packs with their own IDs. Keep the prompt, layout, and pointing rules, then replace the image set in each pack. When you only need a different character for one render, use `--chibi-profile` with the [shared Chibi library](#shared-chibi-library) without editing the pack.

```sh
contentkit templates check --path ./pack-chibi-robot
contentkit render --config ./contentkit.yaml --template-path ./pack-chibi-robot \
  --plan ./plan.json --output ./robot.mp4
```

Use an existing plan if it is compatible with the renderer and asset IDs of the new pack. Each run saves a snapshot of the pack, including the Chibi images. `resume` and `render --run-id` use the old snapshot. To export the same content with a different character, use `render --plan` with the new pack.

## Render Frame from a snapshot and pack rules

Use a pack with `outputSchema: frame-plan/v1`, `renderer.kind: remotion`, and
`renderer.composition: frame`. A pack can declare `assetTemplate` or
`assetTemplates` to inherit local assets from a dependency pack. At resolve time,
assets in the current pack always take priority over dependency packs, in
declaration order. A missing dependency, a cycle, or a resource outside the
snapshot is blocked at the preflight step before Chromium opens.

Frame pages use static HTML and CSS. Images, fonts, and stylesheets must be in
the snapshot. Paths in a page are resolved from the HTML or CSS file in use. If
packs declare different `assetsDir` values, they still compare the relative path
inside each asset directory to choose the file that takes priority. When you
move a legacy page into a pack, use HTML that has the layout and display
components already rendered.

- Each frame in `scenes` declares `id`, `narration`, `page` (ID of an HTML page
  in the snapshot), plus optional `transition` (`cut`, `fade`, `slide-left`,
  `slide-up`, `zoom`), `captions` (`kinetic`, `impact`, `clean`,
  `safeZoneProfile`), `sfx`, and `overlay`.
- The timeline uses the narration WAV as its primary reference. BGM
  automatically ducks from `baseVolume` (default `0.14`) down to `duckedVolume`
  (default `0.07`) during narration spans; SFX are placed at scene transition
  points or specified cue points, with a peak limiter to prevent clipping.
- When the pack enables `renderer.frame.outro.policy: enabled` with a valid
  `.mp4` asset in the snapshot, the outro is appended after the video body, and
  `ffprobe` checks that the total frame count matches. When a Chibi pack sets
  `renderer.frame.outro.policy: disabled` (or `variant: ads-chibi`), the video
  always ends exactly with the content timeline and no outro is appended.

```sh
contentkit templates check --path ./pack-frame
contentkit render --config ./contentkit.yaml --template-path ./pack-frame --plan ./frame-plan.json --json
contentkit resume --config ./contentkit.yaml --run-id <run-id> --json
```

Set `capabilities.disabledRenderers: [frame]` to turn Frame off for new runs.
[Frame plan contract](../../src/contracts/frame-plan.v1.schema.json) · [V11 specification](../07-implementation/06-archive/12-V11.md)

### Frame with Chibi

Choose `frame-chibi` to generate a script and metadata and render a three-beat Frame **Đầu vào → Gửi đi → Trả về** (Input → Send → Return) from the same line of meeting minutes. The pack ships with the static page `api-flow`, two poses `chibi-neutral` and `chibi-point-right`, and a sample plan. [Frame Chibi prompt](../../templates/frame-chibi/script-prompt.md) · [Sample plan](../../templates/frame-chibi/examples/plan.json)

```sh
contentkit generate --config ./contentkit.yaml --template frame-chibi \
  --text 'Ứng dụng đọc dòng biên bản họp từ meeting.txt, gửi qua body.text tới POST /summary rồi nhận response.summary.'
contentkit render --config ./contentkit.yaml --run-id RUN_ID
```

To render directly from the pack installed outside a checkout, using the sample plan:

```sh
contentkit render --config ./contentkit.yaml --template frame-chibi \
  --plan ./contentkit-install/templates/frame-chibi/examples/plan.json --json
```

- In `frame-plan/v1`, each beat declares `scenes[].chibi` with `pose` (`neutral`, `point-right`, or `point-left` when the pack has `pointLeftAssetId`) and `highlight` (`targetId` in the HTML snapshot and/or box coordinates). For A/B scenes that change pose mid-narration, declare `scenes[].chibi.segments` so the renderer aligns the pose change and the highlight card to the same measured narration cue points.
- Preflight checks every pose and `targetId` before Chromium opens; a pack that is missing a pose or points to a highlight target outside the snapshot reports an error and publishes no artifact.
- To change only the background and accent colors, update `render.background` / `render.accent` in the config and run `contentkit render --run-id RUN_ID` again; the kit reuses the voice and caption checkpoints that are still valid and publishes a new render.

### Story Frame with an animated mascot

`frame-story-mascot` selects Chibi Compare A/B from the shared library by default. The black cat belongs to the `cat-encounter` scene. Select the scene with `scenes[].page: "layout"` and `scenes[].data.preset: "cat-encounter"`. The kit saves the selected Chibi layers into the run snapshot, then uses the same Frame renderer, WAV, captions, and V1 artifact.

```sh
contentkit render --config ./contentkit.yaml --template frame-story-mascot \
  --plan ./templates/frame-story-mascot/plan.json --chibi-profile 'Chibi Compare A/B' --json
contentkit resume --config ./contentkit.yaml --run-id RUN_ID --json
```

The plan input flow renders from a local snapshot. The kit still needs a configured voice profile and media tools. The pack plays the motion at the approved 6.25 second beat and holds the last pose if the scene runs longer. The scene must be at least 6.25 seconds on the timeline measured from the WAV. If it reports not enough time, make the narration longer or choose a slower voice speed to get enough duration. [Sample plan](../../templates/frame-story-mascot/plan.json)

### Shared Chibi library

`--chibi-profile` accepts an ID, display name, or alias. Slide, HTML Tour, and Frame can use this flag when the template has `renderer.chibi` and Chibi is on. If a character lacks a pose, the kit uses the `neutral` pose. The Compare A/B set comes with the alias `chibi-compare-ab`, six view images, and the layers of the `chibi-2d-v1` rig. A Frame that uses pose images still supports a path to `profile.json` as before.

In Content Studio, choose a Frame template, turn on **Chibi**, then choose **Chibi Bạc Hà** (Mint Chibi, `chibi-bac-ha`) or **Chibi Hổ Phách** (Amber Chibi, `chibi-ho-phach`). Both have standing, point-left, and point-right poses. To coordinate the video frame colors, use `frame-compare-a-b-forest` with Bạc Hà and `frame-compare-a-b-sunset` with Hổ Phách.

```sh
contentkit chibi list --config ./contentkit.yaml --json
contentkit chibi check --config ./contentkit.yaml --profile chibi-compare-ab --json
contentkit render --config ./contentkit.yaml --run-id RUN_ID --chibi-profile 'Tên Chibi mới' --json
```

To add a character, create a `chibi-profiles.json` array next to `contentkit.yaml`, or set its path with `paths.chibiProfiles`. Take the Compare A/B profile as an example, change `id` and `name`, and point the image paths relative to the catalog file. Names, IDs, and aliases must be unique across both the built-in and project catalogs.

- `poses.neutral` is the required standing image. You can add `poses.point-left` and `poses.point-right` for use with pose-based Frame.
- `views` holds reference images for the character's angles. The `cat-encounter` motion scene requires `motion.rig: "chibi-2d-v1"` and a compatible `motion.parts` set. The layers prebuilt for the rig face right.
- `render --run-id ... --chibi-profile ...` reselects the Chibi set. `resume` and renders of the same run with the option left empty use the images saved in the snapshot.

[Built-in Chibi catalog](../../templates/chibi-profiles.json)

## Chibi presenter area

When Chibi is on, the bottom band of the 1080×1920 frame, from y 1536 to 1920, is reserved for the character and captions. Page content must sit above this band. If text intrudes, the command stops with `layout_violation` and names the offending element. Shorten the text of that scene and run again.

In the Frame library, only the 5 Compare A/B packs and `frame-ads-chibi` allow Chibi. Other packs return `chibi_unsupported_for_pack`. A run created with an older renderer version returns `renderer_version_mismatch`, and you need to create a new run from the same source.

[Video layout and visuals](../02-architecture/05-video-layout.md) records coordinates, timeline pacing, bundled fonts, and how to compare reference images.

## Slide, Frame, and HTML Tour templates in Studio

Run `contentkit templates list --details --json` to see IDs, versions, source types, and Chibi options. Slide has three writing styles with the IDs `editorial-vertical`, `slide-mixed-a`, and `slide-algorithm`. For GitHub Trending sources, Voice Kit checks the repo name, the commands in the README, and an MP4 duration of at least 150 and under 180 seconds.

To let `templates recommend` pick a custom pack for fitting content, add `bestFor` to its `template.yaml`:

```yaml
bestFor: [news-data, weekly-digest]
```

The field is optional and takes 1 to 10 unique values: `repo-intro`, `repo-howto`, `repo-compare`, `compare`, `news-brief`, `news-data`, `news-explainer`, `cve-alert`, `cve-digest`, and `weekly-digest`. Their order has no meaning. A pack without `bestFor` is still ranked, but below every pack that fits. An older kit rejects a pack that has this field, so remove it before you roll back. `templates list --details` shows the values of every template, or `[]`. [What each kind means](../04-operations/02-collect-sources.md#read-a-source)

Each new Slide run rotates the opening layout in the order `repo-card`, `big-stat`, `terminal`, like `gen-config.mjs` of the original Voice UI. This layout is the shell of the whole video: frame, typography, accent color, and opening slide. Voice Kit counts the existing runs with the same template ID in history, picks the layout from that count, then records it in the run's `generation.slideHero` and the plan's `hero` field, so resume and re-render keep the same layout. Videos from GitHub Trending sources always use `repo-card`. A plan that already has `hero`, such as a config imported from the original, keeps its value.

The `slide-mixed-a` template additionally accepts a mixed content style through `--video-settings`. The `mixedProfile` field accepts `auto` (choose based on the source, the default), `algorithm` (explain an algorithm), `cli` (guide to a tool or CLI), and `news` (tech news or report). The three values other than `auto` add exactly the instruction text from the original `src/voice/mixed-profile.mjs` to the prompt, after the Mixed A style prompt, and are recorded in the run's `generation.mixedProfile`. If another template receives a `mixedProfile` other than `auto`, the command stops with `invalid_arguments` before calling the AI. Studio shows the **Kiểu nội dung hỗn hợp** (Mixed content style) field when the operator selects the Mixed A Slide template.

```sh
contentkit run --config ./contentkit.yaml --template slide-mixed-a \
  --text 'Cách cài và kiểm tra một công cụ dòng lệnh' --video-settings '{"mixedProfile":"cli"}' --json
```

### Let the length follow the source

By default a Short lasts 120 to 180 seconds, whatever its source holds. Set `durationPolicy` to `content` to make the length follow the number of facts in the source, from 45 to 180 seconds:

```sh
contentkit run --config ./contentkit.yaml --template slide-mixed-a \
  --file ./inputs/bai.md --video-settings '{"durationPolicy":"content"}' --json
```

The script then lists its points with a quote from the source for each, and the kit checks every quote. A source with fewer than 3 facts returns `source_needs_review` before the kit calls AI. The result has `data.durationPolicy` with the number of facts and points, the target and measured lengths, and `outcome`. `accepted_off_target` means that the video is inside 45 to 180 seconds but not close to its target. The setting works with `short` and `short_series`, also in `generate --video-settings`. It is not available with `long`. Ad packs and templates with fixed pages keep their own length, up to 180 seconds.

The Frame gallery shows a poster and motion from the pack itself. The **Chọn xoay vòng** (Pick in rotation) button selects one specific template in the group being shown. Studio saves `ID@VERSION` when you create a video or save a schedule, and reuses that choice at run time. To get a standalone preview page, run `contentkit templates preview --template frame-compare-a-b@1.0.0 --chibi false --json`.

Frame templates accept another caption or logo place for one run. Coordinates are pixels of the 1080×1920 frame. Check the place first, then send the same value as `overlayLayout`:

```sh
contentkit templates check-layout --config ./contentkit.yaml --template frame-swiss-grid \
  --overlay-layout '{"caption":{"anchor":"top","y":1400,"x":130,"width":820}}' --json
contentkit run --config ./contentkit.yaml --template frame-swiss-grid \
  --topic 'Cách đọc một biểu đồ' \
  --video-settings '{"overlayLayout":{"caption":{"anchor":"top","y":1400,"x":130,"width":820}}}' --json
```

`render --run-id` keeps the place of the run. Send a new value to move it, or `{"overlayLayout":{}}` to go back to the template's default.

The `html-tour-generated` template accepts a topic, text, Markdown, or URL. Voice Kit generates static HTML following the pack's `tourTheme`, checks local resources, then asks for a camera plan that references the saved `data-tour-focus` regions. Chromium measures the focus regions in the snapshot. `resume` reuses the saved page if the camera phase needs to run again.

```sh
contentkit run --config ./contentkit.yaml --template html-tour-generated \
  --topic 'Cách kiểm tra kết quả của một phép tính' --json
```

## Visual style

Slide templates and the generated HTML Tours can draw with another visual style. List the styles, then send the ID as `styleId`:

```sh
contentkit styles list --config ./contentkit.yaml --json
contentkit run --config ./contentkit.yaml --template editorial-vertical \
  --topic 'Cách đọc một biểu đồ' --video-settings '{"styleId":"swiss"}' --json
```

`classic` is the default look. The others with a light page are `swiss`, `poster`, `electric`, `organic`, `plum-serif`, `mint-pop` and `signal-orange`, and those with a dark page are `night-coral`, `phosphor` and `copper-serif`. `styles list` returns preview pictures of each style. `templates recommend` suggests one that fits a collected source. Templates with `styleSurface: null` in `templates list --details` keep their own look and ignore the setting. `render --run-id` keeps the style of the run. On a Slide, send another ID to replace it, or `classic` to go back to the default. A generated HTML Tour needs a new run for another style.

## Channel logo, label, hashtags and end video

A brand profile is a directory with `brand.json` and its files. One profile works with every template:

```json
{ "schemaVersion": 1, "label": "@anhnq41", "hashtags": ["devnguoilao", "anhnq41"],
  "logo": "logo.webp", "outro": "outro.mp4", "background": "background.jpg" }
```

Each field except `schemaVersion` is optional, and at least one is needed. A missing field keeps what the template has. `null`, `""` or `[]` means "none". The file names are fixed:

| File | Accepted |
|---|---|
| `logo.png`, `logo.webp` | Static image up to 2,000,000 bytes, sides 256–4096 px. Use a square: the logo is cut to a circle. |
| `background.jpg`, `.png`, `.webp` | Up to 2,000,000 bytes, sides 540–4096 px. Only dark Slide templates show it. |
| `outro.mp4` | Up to 8,000,000 bytes, 9:16, H.264 `yuv420p`, 540–2160 px wide, 1–10 seconds, 10–120 fps, no rotation metadata, at most one AAC or MP3 audio stream. |

Check the profile, then use it:

```sh
contentkit brand check --config ./contentkit.yaml --profile ./brand --json
contentkit run --config ./contentkit.yaml --template slide-mixed-a \
  --topic 'Cách đọc một biểu đồ' --brand-profile ./brand --json
```

`--outro ./other.mp4` replaces the end video for one run, with or without a profile, and `--outro none` leaves it out. The end video counts toward the length of the video, so a long one leaves less time for the narration.

The kit copies the files into the run. `resume` and `render --run-id` keep that brand, and `render --run-id` with another one returns `brand_profile_conflict`. When you change a file, give it a new path if you also reuse request IDs: a request remembers paths, not contents.

## Optional background music

Studio can store MP3 or WAV tracks of up to 8 MB for **Tạo video** (Create video). Pick a track, choose **Ngẫu nhiên** (Random) to let Studio pick from the library, or choose **Không thêm** (Do not add). Studio saves the track ID as soon as it creates the job. Voice Kit snapshots the track into the run so retries use the same track. For news sources, Chibi-capable templates use Chibi Compare A/B by default. You can change the character or turn Chibi off.

The default volume is 14%, following the original Voice UI, and drops to half during narration. The music loops to fit the clip, fades in during the first second, and fades out over the last 1.5 seconds, including when there is an outro. When you choose separate music for Frame, Voice Kit uses that track and keeps the template's SFX.

```sh
contentkit run --config ./contentkit.yaml --template editorial-vertical \
  --topic 'Tìm hiểu quy trình dựng video' --music-file ./nhac-nen.mp3 \
  --video-settings '{"musicVolume":10}' --json
```

## Render Ads and the `ads-default` profile

Use a pack with `outputSchema: ads-plan/v1`, `renderer.kind: remotion`, and `renderer.composition: ads-video` (the prebuilt `ads-vertical` pack or a custom pack that declares `assetsDir`). The registered template options (`glass`, `poster`, `minimal`, `pop`, `neon`), local font (`renderer.ads.fontAssetId`), color palette (`renderer.ads.palette`), and all product images are snapshotted per run and checked before the voice/render step. The visual template rotation selector for workflows (`selectAdsVisualTemplate`) is separate from the one-off render command; each run pins the exact visual template in `plan.json`.

- When an Ads workflow does not specify `--voice-profile`, Voice Kit selects `ads-default` (it uses VieNeu `model-default` with the project's effective model/revision, and needs no reference voice file if the project's configured default profile is not of the `reference` kind).
- When you pass a valid `--voice-profile <id>`, the profile is resolved and pinned into `run.json` before TTS. When you pass both `--voice-profile` and `--voice-ref`, `--voice-ref` takes priority for that run.
- `resume` always reuses the profile, pack snapshot, palette, schema, timing, and model revision pinned in the old run, even if the default configuration changes or you roll back with `capabilities.disabledRenderers: [ads-video]` to block new Ads jobs.

```sh
contentkit templates check --path ./templates/ads-vertical
contentkit render --config ./contentkit.yaml --template ads-vertical \
  --plan ./templates/ads-vertical/examples/plan.json --json
contentkit resume --config ./contentkit.yaml --run-id RUN_ID --json
```

The `render --plan` command also accepts a legacy Ads config (`ads.config.json`) through the `mapLegacyAdsPlan` adapter. Any image path outside the snapshot, network URL, wrong file type, or schema error stops at the `preflight` stage before VieNeu/Chromium runs, and no manifest is published. A completed artifact is probed with `ffprobe`, and the kit writes a `publish-meta/v1` sidecar and a V1 manifest that matches both SHA-256 hashes of the MP4 and the sidecar.

## GitHub Trending with an uploaded Chibi profile

For a video using an uploaded profile, pass the same JSON file to collection and rendering. Use `collect --collector github-trending --only-new --template repo-tour --chibi true --chibi-profile ./profile.json` with the same workflow scope and dedup policy as the run. The profile hash participates in the reservation lookup. A held source is skipped before fetching its README. Draft generation omits the file.
