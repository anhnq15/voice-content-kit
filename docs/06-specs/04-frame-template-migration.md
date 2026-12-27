---
title: Migrate the Frame library to Voice Content Kit
type: reference
audience: [dev]
sources:
  - src/services/media/frame-library.mjs
  - runtime/frame-library-clock.js
  - templates/frame-library
last_verified: 2026-12-26
---

# Migrate the Frame library to Voice Content Kit

The reference source is the `my-ai-news-video/templates/frame/` directory at commit `87f26b2` of `create-video-from-md`. It has 28 templates. Voice Content Kit owns the migrated packs, the plan generation flow, and the renderer. Studio sends the template choice along with each job's presentation options. The Gateway keeps receiving content generation requests. Publisher keeps receiving MP4s and metadata through the handoff contract.

## Configuration per content generation

Example selection for a Frame job:

```yaml
template: frame-compare-a-b
presentation:
  chibi: false
```

`template` selects the pack. `presentation.chibi` selects the presentation for this generation. When the option is not passed, the pack default applies. Turning Chibi on requires a pack with layout rules and a compatible pose set. Turning Chibi off removes the pose and gesture requirements from the prompt and removes the character layer from the video export layout. If a pack supports only one mode, return an error before calling AI. Save the selected mode with the run snapshot so that render and resume reuse the same configuration.

The shared contract holds the source, language, voice, template, and presentation options. Each pack keeps its own prompt, content schema, and renderer. Frame uses HTML/CSS scenes, and some templates need a JavaScript timeline. HTML Tour uses HTML/CSS pages with a camera and highlight regions. Slide uses a React/Remotion composition with a Slide plan. The shared configuration does not force the renderers to use one scene schema.

## Frame migration scope

- Keep the source template IDs so that schedules and configurations can select the right pack. Package the prompt, sample data, parameter table, layout, dependencies, and licenses together with the pack version. The migrated pack parts run with a standalone Voice Content Kit checkout.
- Separate the content that AI generates according to each template's schema from the pack's code, HTML, CSS, and assets. For example, Compare A/B holds data for both sides and the narration. Audio-based cue points are computed from the measured narration.
- The source catalog has nine templates that use sub-compositions and six templates that have GSAP on the root page or in the presenter layer without using sub-compositions. Many samples also use CSS animation, a CDN, or network fonts. The kit packages these resources into the pack and seeks GSAP and CSS animation frame by frame, as described in [How rendering works](#how-rendering-works).

## Completion evidence

Check all 28 IDs in the catalog, then run the flow from plan generation to MP4 with a representative input for each template. Check presentation with and without Chibi for packs that support both. Compare layout, motion according to the chosen option, offline resources, narration timing, captions, and run recovery from a snapshot.

## Usage after migration

Voice Content Kit ships the catalog under `templates/frame-library`. `contentkit templates list` lists the source IDs. For a custom template with the same ID and version, the installed configuration keeps selecting the custom pack. Use `--template-path` when you need to point to the pack directory explicitly.

```sh
contentkit run --template frame-compare-a-b --chibi false --text "So sánh hai phương án triển khai"
contentkit render --run-id RUN_ID
contentkit resume --run-id RUN_ID
```

The API accepts `presentation.chibi` in `generate` or `run` requests, and in the template selection of `renderPlan`. The five Compare A/B variants, `frame-ads-chibi`, and the `frame-chibi` pack turn Chibi on by default and allow turning it off. The other 22 Frame packs use the regular layout. The run creation flow saves the selected mode into `run.json` along with a snapshot of the reference images so that render and resume use the same character. With the default dedup policy, the On/Off choices of a Chibi-capable template and custom character sets are evaluated per presentation.

## How rendering works

- The kit validates `scenes[].data` against the schema in each pack. The layout reads data fields through the pack's bindings. Compare A/B uses a list of narration segments with poses when Chibi is on. The kit determines pose change positions from word-level caption timestamps when available, and distributes them by narration over the measured WAV in segment caption mode.
- The kit loads sub-compositions into the scene layout, seeks GSAP and CSS animation according to the progress of the narration window, and captures each Chromium frame through Remotion. Chrome reads fonts, utility CSS, and assets from local data. The renderer uses the captions generated for the run. The Product Promo 30s pack uses packaged music and sound effects, with effect cue points scaled to the scene duration.
- The original layouts with A-roll sources keep their layout and animation on an internal background. Externally embedded sample videos or video placeholders provided by the old system are not in the pack. Warm Grain uses a CSS-generated texture. The web fonts include the Latin, Latin Extended, and Vietnamese subsets.

`npm run test:frame-library` uses a fixture gateway and voice to check the whole catalog, MP4 durations, caption cue points, both modes of the five Compare A/B packs, and render recovery from a snapshot.

Migration testing on macOS passed 33 plan generation and MP4 export runs with fixtures. A separate Chromium check opened and seeked 28 layouts with external HTTP blocked, with 0 external HTTP requests. A standalone installed tarball listed the full catalog and generated a Compare A/B plan with Chibi off through the CLI.
