# Legacy presentation layer

The files in this folder are copied from the legacy Voice UI project
`create-video-from-md/my-ai-news-video` at commit
`87f26b21a55d1881cd088311d0c0c59d04023591` (`87f26b2`). They render the
HTML Tour and the slides exactly as legacy did.

| Kit path | Legacy path |
|---|---|
| `shared/TopicChipRail.tsx`, `Watermark.tsx`, `ProgressBar.tsx`, `BrowserIntro.tsx`, `EndCardCTA.tsx`, `ConfettiBurst.tsx` | `src/shared/` |
| `HtmlTour/CameraStage.tsx`, `CursorOverlay.tsx`, `AnnotationInk.tsx`, `RepoLabelOverlay.tsx`, `focus-math.ts` | `src/HtmlTour/` |
| `NarrationCaption.tsx` | `src/SlideVideo/NarrationCaption.tsx` |
| `slide/theme.ts`, `slide/timing.ts`, `slide/AvatarOverlay.tsx`, `slide/fonts.ts` | `src/SlideVideo/` |
| `slide/SlideRenderer.tsx`, `SlideTransition.tsx`, `AmbientBackground.tsx`, `paperTheme.ts`, `slides/*`, `templates/*` | `src/SlideVideo/` |
| `slide/index.tsx` (the `SlideVideo` composition body) | `src/SlideVideo/index.tsx` |
| `shared/LowerThird.tsx` | `src/shared/` |
| `data/branding.json` | `src/data/branding.json` |

Changes from the legacy files:

- Import paths: `../SlideVideo/` became `../slide/`, and `NarrationCaption.tsx`
  imports `./slide/…`.
- `slide/fonts.ts` loads Be Vietnam Pro 400/700/800/900 from the bundled
  `@fontsource/be-vietnam-pro` files instead of `@remotion/google-fonts`, which
  downloads at render time. The family name stays `Be Vietnam Pro`.
- `HtmlTour/CameraStage.tsx` no longer injects `tailwind-browser.js` and a
  `ds.css` link into the page. Kit pages carry ds.css, the fonts and their
  compiled Tailwind utilities already (`src/services/media/tour-design.mjs`).
  The injected tile, reveal and emphasis CSS is unchanged.
- `data/branding.json` has an empty label and avatar. The kit passes the
  channel label and avatar from the template (`renderer.repoCard`).
- `slide/fonts.ts` also declares `Menlo` as the system Menlo when present and
  the bundled JetBrains Mono (`@fontsource/jetbrains-mono`, OFL-1.1) otherwise.
  The legacy monospace stacks (`ui-monospace, SFMono-Regular, Menlo, …`) are
  unchanged, so macOS still draws SF Mono and Linux gets a known font instead
  of whatever `monospace` maps to.
- `slide/index.tsx` keeps the legacy `SlideVideo` body (background, ambient
  blobs, avatar, progress bar, chip rail, lower third, slide transitions,
  watermark, confetti, karaoke caption, end card with CTA and flash). Kit changes:
  - The metadata and preview helpers (`calculateSlideVideoMetadata`,
    `buildPreviewProps`, `previewTotalFrames`) are gone. They parsed the config
    with the zod schema and read the audio manifest and image sizes in the
    browser; `slide/adapter.mjs` builds the same props from the kit plan and
    measured timing, and `runtime/editorial-slides.jsx` measures image sizes.
  - No `<Audio>` or `BackgroundMusic`: the kit muxes narration and music with
    ffmpeg after the render.
  - The background image is `config.branding.background` (the template's
    background asset, the same file as legacy `916-bg.jpg`) and is skipped when
    the template has none. The end card is `config.branding.endVideo` (the
    template outro) instead of a default `end-video.mp4`.
  - The lower third and the watermark show `config.branding.label` and are
    skipped without a label; legacy always showed `@anhnq41`.
  - Each slide is wrapped in an `AbsoluteFill` carrying `data-slide-kind` and
    `data-slide-id`; `renderKitSlide` draws kit-only slide types (the flow
    board in `runtime/slide-flow.jsx`), `renderPresenter` adds the presenter
    layer (Chibi of the presenter zone, `runtime/presenter.jsx`) and
    `captionBox` moves the caption right of the presenter
    (`PRESENTER_ZONE.caption`).
- The colors, fonts, shapes and entrances of the slides and the shared overlays come from a visual style
  (`runtime/styles/`, `slide/visual-style.tsx`). `classic` holds the legacy values, so the picture is
  unchanged. `slide/theme.ts` computes `COLORS`, `GLASS_STYLE`, `TITLE_GRADIENT` and the entrance
  functions inside `useTheme()`; `slideAccent` is gone, because every slide theme had the same accent.
  These files read the theme: `NarrationCaption.tsx`, all files of `shared/`, `HtmlTour/RepoLabelOverlay.tsx`,
  `slide/index.tsx`, `slide/AmbientBackground.tsx`, `slide/templates/*`, and the files of `slide/slides/`.
  Five of them, `EditorialScenes.tsx`, `PaperEvidence.tsx`, `PaperScenes.tsx`, `Stickman.tsx` and
  `Terminal.tsx`, read the paper colors (`overrides.paper`) through `usePaper()` in `slide/paperTheme.ts`,
  which replaces the constants `PAPER` and `paperCanvas`. Their shapes, positions and timing are the
  legacy ones. `data-motion` marks the figure, the typed command and the active phrase for the render probe.
  The Tour overlays `HtmlTour/CameraStage.tsx`, `CursorOverlay.tsx`, `AnnotationInk.tsx` and `RepoLabelOverlay.tsx`
  read the tokens with `useVisualStyle()`; the CSS that `CameraStage.tsx` injects is a function of them and
  gives the legacy text for `classic`.
  In a style other than `classic`, a hero title of one color is drawn without a gradient, whose box cut the
  tails of letters in some fonts, and the cards of `slides/Quiz.tsx` keep the shadow of the other cards.
- On the paper sheet, `Quiz.tsx`, `Timeline.tsx` and `Logos.tsx` draw with the paper colors and cards
  (`PaperSurface` in `slide/visual-style.tsx`). Legacy drew their headings in white on the white sheet.
  Text on the accent uses `onAccent`, and the heading over a photo in `ImageSlide.tsx` is always white.
- `SlideTemplate` lost the fields `titleStyle`, `bodyStyle`, `accent` and `accentRgb`, which nothing read.
- A run with `--brand-profile` or `--outro` passes its resolved brand. `EndCardCTA`
  is drawn only in runs without these flags, in `slide/index.tsx` and in
  `runtime/legacy-tour.jsx`. In a branded Slide run the clip also starts without the
  cross-fade and the flash, and the logo is drawn above all slides (legacy: `zIndex`
  15, below the sixth slide and later ones) and ends with the narration.
  `slide/AvatarOverlay.tsx` takes an optional `position` for it.
- Elements the presenter may point at carry a `data-slide-el` attribute (no
  style change): `heading` in `slides/Bullets.tsx`, `slides/Workflow.tsx`,
  `slides/Code.tsx`, `slides/ImageSlide.tsx` and the three hero templates;
  `bullet-N`, `step-N` (position in `data.nodes`), `code-line-N`, and `repo`
  and `stats` in `templates/repoCard.tsx`. `src/services/slide-targets.mjs`
  lists them per scene kind.

`runtime/legacy-tour.jsx` and `slide/adapter.mjs` (with `runtime/editorial-slides.jsx`)
adapt kit render props to these components and add no visuals of their own,
apart from the kit flow slide and the presenter.
Type-only imports of legacy modules that were not
copied (`../schema`, `../schema.tour`, `@remotion/captions`) are removed by
the bundler.
