---
title: Expand video templates to match the original Voice UI
type: reference
audience: [dev]
sources:
  - src/services/media/frame-library.mjs
  - src/services/slide-options.mjs
  - tests/v14-template-parity.test.mjs
last_verified: 2026-12-26
---

# Expand video templates to match the original Voice UI

Compared `create-video-from-md/my-ai-news-video` at `87f26b2`, Voice Kit at `8b4e468`, and Studio at `e9319f0`. The goal is to make the original Voice UI's existing templates and writing styles usable in Studio, including when the source is GitHub Trending.

## Frame and template library

- Keep the IDs of the 28 migrated packs, each pack's own data, and the existing animation timelines. The Studio catalog returns templates compatible with the source. Both `Tạo video` (create video) and `Lịch sinh nội dung` (content generation schedule) keep the exact selected ID.
- For GitHub Trending, each scene keeps the editorial facts and data following the pack's schema. Check the repo name, the command excerpted from the README, the scene count, and narration length as for the existing Trending templates. The install scene must show the verified command. Check duration with WAV and MP4, including the outro when the pack has one.
- Add a gallery with names; `Frame thường` (standard Frame), Compare A/B, and `Quảng cáo Chibi` (Chibi ads) groups; posters; and motion previews from the pack. Automatic selection within a group stores the chosen ID so retries and schedules use the same template.
- Accept all 28 IDs through the catalog and schema. Render a typography template, Compare A/B with and without Chibi, a chart template, and a promo template with SFX. Compare the video with the pack layout, replay from a checkpoint, and try a script that is too short.

## Slide

- Compare the 15 scene types in the original schema with the content generation schema and composition. Also migrate comparison, quiz, stat, timeline, chart, logos, stickman, terminal, kinetic, and sketch. Keep the existing repo and flow scenes.
- Add three writing styles to the catalog: standard Slide, `Hỗn hợp A` (Mixed A), and Algorithm. Each has a suitable prompt, layout constraints, and renderer. The GitHub Trending source keeps the shared duration target.
- Accept all scene types with fixtures, including source data with and without figures, and check the display of code, terminal, chart, and captions.

## HTML Tour

- Add a flow that generates a page from the content and theme, then generates a camera plan that follows the page's focus areas. AI-generated HTML goes through structure, resource, and offline policy checks before Chromium opens it. Save the page and camera in the snapshot for reruns.
- Migrate the cursor, annotation, emphasis, and code line highlighting from the original renderer. Keep the flow that accepts a local HTML page.
- Accept with two pages that have different layouts but the same focus, narration, captions, and timing values. Run both the create and resume paths, and check that Chromium needs no HTTP off the machine.

## End-to-end checks

Test through the standalone CLI and Studio using a fixture store. Run `npm test`, `npm run test:frame-library` for the Frame part, and `npm run test:pack` for the standalone installation. Use `ffprobe` to record duration, tracks, and resolution of the test clips. Keep the per-template dedup policy, existing schedule data, and artifact recovery ability.

## Progress

All three parts are complete at the contract level. This task's acceptance only checked schema, frame count, audio track, and whether two frames differ, on reduced 360×640 clips at 3 to 6 fps. Acceptance did not compare visuals with videos from the original Voice UI, so it did not catch UI bugs such as the adjacent panel leaking into the HTML Tour frame, Slide being a cut-down version of legacy, the Frame iframe clipped at y≈640, and library packs losing A-roll. These bugs were fixed and accepted by SSIM image comparison against legacy reference images at 1080×1920 in the task [Restore the video appearance of the original Voice UI and sync Chibi](02-ui-parity-and-chibi.md).

- **Frame:** the 28-ID catalog is wired to GitHub Trending in both the video creation and schedule saving paths. `contentkit templates preview` returns a gallery HTML page from the pack itself; the catalog has names and groups (`Frame thường`, Compare A/B, `Quảng cáo Chibi`). Studio has a gallery with posters, motion previews, and rotation within a group, and saves the chosen ID. `test:frame-library` renders all 28 IDs, Compare A/B with and without Chibi, the promo template with SFX, and replay from a snapshot. The Kinetic Type template exports a 150-second 1080×1920 MP4 with sound.
- **Slide:** all 15 scene types are in the schema, renderer, and prompt. The three writing styles `editorial-vertical` (standard Slide), `slide-mixed-a`, and `slide-algorithm` restrict scene types correctly. `tests/v14-template-parity.test.mjs` renders all scene types, checks the code, terminal, and chart frames, runs a GitHub Trending source with and without figures, and rejects chart figures not found in the README.
- **HTML Tour:** the `html-tour-generated` template generates a page from the content and theme, then generates a camera that follows the `data-tour-focus` areas. The page passes structure and offline checks before Chromium opens, and is saved in the snapshot. The test runs two pages with different layouts and the same focus IDs, cursor, annotation, code line highlighting, the create path, and the resume path after the camera phase fails (without asking for the page again).

Studio takes the input type from the Voice Kit catalog to filter by source. Version-pinned GitHub Trending selections are checked again at run time. If the selected version is no longer in the catalog, Studio reports an error so the operator can select again. Compare A/B posters and motion were checked in Chromium with a local Studio and CLI.

### Media results

| Fixture | Duration | Size | Tracks |
|---|---:|---|---|
| GitHub Trending · Frame Kinetic Type | 150.000 seconds | 1080 × 1920 | H.264, AAC |
| Frame typography, Compare A/B with Chibi on and off, NYT Chart, and promo with SFX | 1.400 seconds per clip | 1080 × 1920 | H.264, AAC |
| Slide `Hỗn hợp A` · 15 scene types | 12.333 seconds | 360 × 640 | H.264, AAC |
| GitHub Trending · Algorithm and `Hỗn hợp A` | 170.167 seconds per clip | 360 × 640 | H.264, AAC |
| Generated-page HTML Tour · 3 scenes | 3.167 seconds | 360 × 640 | H.264, AAC, and 3 cues matching WAV timing |

The clips use fixtures. The Trending Kinetic Type clip ran at 3 fps and the new Slide and HTML Tour clips used 6 fps. The two HTML Tour fixtures have the same focus area IDs with different layouts and were run through Chromium. The resume case asked for the camera again once and used the saved page.

[Frame acceptance](../../../tests/frame-library-media.mjs) · [Slide and HTML Tour acceptance](../../../tests/v14-template-parity.test.mjs) · [Run commands and template selection](../../01-setup/04-prepare-media.md#slide-frame-and-html-tour-templates-in-studio)

### Local test suite

| Command | Result on macOS, Node 25.9.0 |
|---|---|
| Voice Kit `npm test` | 132 passed, 1 Linux-only case skipped |
| Voice Kit `npm run test:frame-library` | 35 passed, including the 28 library IDs |
| Voice Kit `npm run test:pack` | Installed and ran the 731-file package |
| Studio `npm test` | 88 passed, including the fixture store for video creation and scheduled runs |

## Addition on 2026-12-20: the two missing Slide options

The comparison of Studio with the original Voice UI `87f26b2` on 2026-12-20 showed that Frame and HTML Tour had all templates, while Slide was missing two options. AnhNQ approved adding both on `main` of Voice Kit and Studio.

| Option | Original | Before the fix | After the fix |
|---|---|---|---|
| Mixed content type of `Hỗn hợp A` | The `mixed-profile` select in `voice-ui.html` (lines 1324–1327) with `auto`, `algorithm`, `cli`, `news`. `gen-config.mjs` adds `mixedProfileDirective` to the prompt and saves `mixedProfile` in the config. | Voice Kit only read `mixedProfile` when importing old config (`src/services/legacy-slides.mjs`). Templates and Studio had no place to choose it. | `video-settings/v1` has `mixedProfile`. With `slide-mixed-a`, the prompt receives the original directive text exactly and the run records `generation.mixedProfile`. Other templates are rejected with `invalid_arguments`. Studio has a **Kiểu nội dung hỗn hợp** (mixed content type) field, shown only when Slide `Hỗn hợp A` is selected. |
| Rotating opening layout | `gen-config.mjs` (lines 480–495) rotates `repo-card`, `big-stat`, `terminal` by the `SLIDE_TEMPLATE_CURSOR` cursor. Repo videos always use `repo-card`. | The renderer had all three layouts, but new runs did not set `hero`, so new Slide videos always came out as `repo-card`. | A new Slide run sets `generation.slideHero` from the number of runs of the same template in history, then writes it into the plan's `hero`. The GitHub Trending source keeps `repo-card`. |

The original uses one shared cursor for all Slide videos. Voice Kit counts per template ID, the same way HTML Tour rotates themes, because run history is already in SQLite and no extra state file is needed.

### Acceptance cases

1. `slideHeroFor` returns `repo-card`, `big-stat`, `terminal` and then repeats, and the plan schema accepts all three `hero` values.
2. Three consecutive `editorial-vertical` runs with three different sources produce plans whose `hero` is `repo-card`, `big-stat`, `terminal` in turn. The first frames of the three MP4s differ.
3. The `slide-mixed-a` prompt has a `# Mixed content profile: <profile>` section that matches the original directive character for character, placed after the style prompt. `auto` and other templates do not have this section.
4. `contentkit run --video-settings '{"mixedProfile":"cli"}'` on `slide-mixed-a` sends the directive to the Gateway, records `generation.mixedProfile`, and exports an MP4 with sound. The same value on `editorial-vertical` stops with `invalid_arguments` and does not call the AI.
5. Studio accepts `videoSettings.mixedProfile` for `slide-mixed-a`, passes it unchanged to Voice Kit when running the job, and rejects values other than `auto` on other templates with `invalid_video_settings`.
6. In the browser, the **Kiểu nội dung hỗn hợp** field appears only with Slide `Hỗn hợp A` and has the original's four options. A job created from `Hỗn hợp A` sends `mixedProfile`; a job from standard Slide does not.

Cases 1 to 4 are at the end of [tests/v14-template-parity.test.mjs](../../../tests/v14-template-parity.test.mjs). Case 5 and the static part of case 6 are in Studio's `tests/content-workspace.test.mjs`.

### Results

| Command or check | Result on macOS, Node 25.9.0 |
|---|---|
| Voice Kit `npm test` | 189 passed, 1 Linux-only case skipped. The `wrapper SSE` case in `tests/m1.test.mjs` now expects the plan to have `hero: 'repo-card'`, because it is the template's first Slide run. |
| Voice Kit `npm run test:pack` | Package install and run passed |
| Studio `npm test` | 91 passed |
| Trial render of the three layouts | Three 360×640 `editorial-vertical` MP4s produced different opening slides: `repo-card` is a glass card, `big-stat` is a large title without a frame, `terminal` is a terminal window with a `$ npx run` line. |
| Studio on Chromium | The **Kiểu nội dung hỗn hợp** field is hidden for standard Slide and Slide Algorithm and shown for Slide `Hỗn hợp A`. A `Hỗn hợp A` job sends `{"mixedProfile":"cli"}`; a standard Slide job does not send this field. |

The trial renders ran with a fixture Gateway and VieNeu; they have not been run on `anhnq-sv` or through the real Studio.
