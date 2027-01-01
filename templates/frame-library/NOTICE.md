# Template attributions

Several templates in this directory are forked from upstream projects.
Original licenses apply; see each template's `template.html-video.yaml`
`assets_attribution` block for the canonical source URL.

## Apache-2.0 — `heygen-com/hyperframes` (registry/examples)

The following templates are forks of
[heygen-com/hyperframes](https://github.com/heygen-com/hyperframes/tree/main/registry/examples).
create-video-from-md reframed them from 1920×1080 to a 1080×1920 portrait
layout and translated the on-screen copy to Vietnamese; the Voice Content Kit
changes are listed at the end of this file:

- `frame-warm-grain` ← examples/warm-grain
- `frame-swiss-grid` ← examples/swiss-grid
- `frame-kinetic-type` ← examples/kinetic-type
- `frame-nyt-graph` ← examples/nyt-graph
- `frame-decision-tree` ← examples/decision-tree
- `frame-play-mode` ← examples/play-mode
- `frame-product-promo` ← examples/product-promo
- `frame-vignelli` ← examples/vignelli

Per the Apache-2.0 license:
- Copyright © Hyperframes / heygen-com.
- Redistributed with modifications (listed in this file), with the upstream
  LICENSE preserved as `LICENSE-Apache-2.0` and this NOTICE.md acknowledging
  the source.
- Each template's `template.html-video.yaml` records the upstream URL
  in `assets_attribution`.

## MIT — `nateherkai/hyperframes-student-kit`

The following templates derive from
[nateherkai/hyperframes-student-kit](https://github.com/nateherkai/hyperframes-student-kit/tree/main/video-projects).
We keep the composition layout + animation structure but replace
brand-specific copy / assets with generic placeholders so the agent
can repaint per-project content:

- `frame-product-promo-30s` ← video-projects/linear-promo-30s
  (Linear logo + screenshots replaced with placeholder SVGs / 1×1
  PNGs; sound effects kept; 30-second multi-scene promo flow
  preserved.)

Per the MIT license:
- Copyright © Nate Herk.
- We attribute the upstream URL in the template's
  `assets_attribution`.

## Apache-2.0 — `nexu-io` html-video templates

These were authored by [nexu-io](https://github.com/nexu-io) for html-video
and are licensed Apache-2.0 (`LICENSE-Apache-2.0`). Each
`library/template.html-video.yaml` records the author.

- `frame-data-chart-nyt`
- `frame-glitch-title`
- `frame-light-leak-cinema`
- `frame-liquid-bg-hero`
- `frame-logo-outro`
- `vfx-text-cursor`

The following nexu-io templates (Apache-2.0) turn a static design spec from an
MIT-licensed skill into an animated timeline; the `provenance` block of each
`library/template.html-video.yaml` names the source file:

- `frame-bold-poster` ← [zarazhangrui/frontend-slides](https://github.com/zarazhangrui/frontend-slides)
  (MIT, Zara Zhang), `bold-template-pack/templates/bold-poster/design.md`
- `frame-bold-signal` ← frontend-slides, `STYLE_PRESETS.md` preset "Bold Signal"
- `frame-creative-voltage` ← frontend-slides, `STYLE_PRESETS.md` preset "Creative Voltage"
- `frame-electric-studio` ← frontend-slides, `STYLE_PRESETS.md` preset "Electric Studio"
- `frame-build-minimal` ← [alchaincyf/huashu-design](https://github.com/alchaincyf/huashu-design)
  (MIT, alchaincyf), `assets/showcases/ppt/ppt-build.html`
- `frame-pentagram-stat` ← huashu-design, `assets/showcases/ppt/ppt-pentagram.html`
- `frame-takram-organic` ← huashu-design, `assets/showcases/ppt/ppt-takram.html`

The MIT license texts of both sources ship next to this notice:
`LICENSE-MIT-frontend-slides` (Copyright (c) 2025 Zara Zhang) and
`LICENSE-MIT-huashu-design` (Copyright (c) 2026 alchaincyf).

create-video-from-md translated their on-screen copy to Vietnamese.

Three visual styles of the kit take colors, fonts and shapes from the CSS of these
packs: `runtime/styles/poster` from `frame-bold-poster`, `runtime/styles/electric`
from `frame-electric-studio` and `runtime/styles/organic` from `frame-takram-organic`.

## create-video-from-md templates

These were authored in create-video-from-md itself (commits `978c783`,
`69c6e53` and `641b1ea`, August 2026), together with their presenter art, and
keep that project's terms:

- `frame-compare-a-b`, `frame-compare-a-b-cobalt`, `frame-compare-a-b-editorial`,
  `frame-compare-a-b-forest`, `frame-compare-a-b-sunset` (A/B comparison with a
  posing presenter)
- `frame-ads-chibi` (product ad with three Chibi personas)

## Adding a new template

When forking a new third-party template:

1. Copy source verbatim under `templates/frame-<slug>/`.
2. Write `template.html-video.yaml` with `license:` matching the
   upstream license, and an `assets_attribution` block pointing at
   the upstream URL.
3. Add a row to this file under the matching license section.
4. If the upstream license requires it (Apache-2.0, BSD, MPL), copy
   the license text as `templates/frame-<slug>/LICENSE`.

## Voice Content Kit migration

This distribution is based on the Frame directory in create-video-from-md
revision `87f26b21a55d1881cd088311d0c0c59d04023591`. Each pack lives under
`<pack>/library/` with a `pack.json` the kit added. Compared with that
revision the kit changed the following; golden frames of the unchanged legacy
packs (`fixtures/visual-golden/frame-library/` in the kit repository) check
that the result still looks the same.

- Frame and length. Every pack renders at 1080×1920. `pack.json` `seconds`
  fixes the pack timeline (it replaces `__VIDEO_DURATION__`), and the kit
  plays a scene on it at 0.5× to 2× speed, holding the last frame when the
  scene is longer than twice the pack.
- Copy. On-screen text comes from scene data through `pack.json` `bindings`,
  or through `window.__kitInput` in a few pack scripts (build-minimal,
  decision-tree, nyt-graph, vfx-text-cursor, data-chart-nyt, ads-chibi,
  compare). `pack.json` `sample` holds the upstream Vietnamese copy as data.
  data-chart-nyt draws its line chart from the data in the upstream geometry
  and drops its topic-specific callout; vfx-text-cursor types its text at
  `speed_cps` and takes its attribution line as data; ads-chibi shows the one
  campaign a scene selects instead of cycling three demo campaigns.
- Presenter. Compare packs take their presenter timeline from the narration;
  a Chibi profile replaces only the presenter of the selected ads persona.
- Captions and sound. Caption sub-compositions and `<audio>` are removed: the
  pipeline draws captions and mixes narration, music and sound effects.
- A-roll. `__VIDEO_SRC__` and remote A-roll URLs (kinetic-type's S3 clip) are
  not loaded. The `<video>` plays a local clip the pack declares in
  `pack.json` `aRoll.video`, or shows `aRoll.poster` (a neutral placeholder,
  `assets/a-roll-poster.jpg`, made for the kit).
- Offline assets. Google Fonts links became local copies in `*-fonts.css`
  and `offline-fonts/`; the Tailwind CDN became precompiled `*-utilities.css`;
  the GSAP CDN script became the pinned npm package; a remote paper texture
  became a CSS gradient.
- Fonts. swiss-grid and vignelli used the host's Helvetica, Helvetica Neue
  and Arial. They now get Arimo 400/700 (SIL OFL 1.1,
  `font-licenses/arimo.txt`), which is metric-compatible with Arial and
  Helvetica, so renders match across hosts.

Licenses:

- Apache-2.0 and MIT terms are included alongside this notice
  (`LICENSE-Apache-2.0`, `LICENSE-MIT-Nate-Herk`, `LICENSE-MIT-Tailwind`,
  `LICENSE-MIT-frontend-slides`, `LICENSE-MIT-huashu-design`). Refer to each
  pack's original `library/template.html-video.yaml` for upstream provenance.
- The Compare A/B poses and Ads Chibi illustrations come from the pinned source
  checkout and retain their original terms.
- Local CSS utility presets were generated using Tailwind CSS 3.4.17 under MIT.
- The included web fonts retain the licenses in `font-licenses/`.
- GSAP 3.14.2 is a pinned npm dependency under the standard GSAP license.
  https://gsap.com/standard-license/
