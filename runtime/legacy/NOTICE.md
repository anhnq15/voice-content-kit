# Legacy presentation layer

The files in this folder are copied from the legacy Voice UI project
`create-video-from-md/my-ai-news-video` at commit
`87f26b21a55d1881cd088311d0c0c59d04023591` (`87f26b2`). They render the
HTML Tour exactly as legacy did. The Slide port (Phase 2) adds its files
under `slide/`.

| Kit path | Legacy path |
|---|---|
| `shared/TopicChipRail.tsx`, `Watermark.tsx`, `ProgressBar.tsx`, `BrowserIntro.tsx`, `EndCardCTA.tsx`, `ConfettiBurst.tsx` | `src/shared/` |
| `HtmlTour/CameraStage.tsx`, `CursorOverlay.tsx`, `AnnotationInk.tsx`, `RepoLabelOverlay.tsx`, `focus-math.ts` | `src/HtmlTour/` |
| `NarrationCaption.tsx` | `src/SlideVideo/NarrationCaption.tsx` |
| `slide/theme.ts`, `slide/timing.ts`, `slide/AvatarOverlay.tsx`, `slide/fonts.ts` | `src/SlideVideo/` |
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

`runtime/legacy-tour.jsx` adapts kit render props to these components and
adds no visuals of its own. Type-only imports of legacy modules that were not
copied (`../schema`, `../schema.tour`, `@remotion/captions`) are removed by
the bundler.
