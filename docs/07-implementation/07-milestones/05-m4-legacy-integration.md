---
title: M4 · Trial integration with Voice UI and the scheduler
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# M4 · Trial integration with Voice UI and the scheduler

The Node package exports `createVoiceUiBridge`, `readLegacyContent`, `resolveLegacyFrameTemplate`, and `createSchedulerExporter` from the main entry point. The current acceptance state covers the Slide adapter via an HTTP fixture and real media, reading legacy artifacts, and handing off the MP4 through a scheduler fixture. Rollout into the running Voice UI and media parity for the old modes are still open.

## Connect the Slide adapter to a trial workspace

Create one bridge per workspace, using the kit configuration and a trial data root. `isEnabled` reads the server-side flag each time a job is received. `template` is an ID or `id@version` from the workspace configuration. The template, voice profile, caption, and gateway configuration must match the choices the trial workspace advertises.

- In the `POST /pipeline` branch, use the host's `contentPathFrom` to get the slug, after the research, repo, and special-mode branches. Call `tryStart({ mode, language, slug, source, sourceSummary, eligible })` before writing `input.txt`. Return the accepted JSON from the adapter if there is one. If the result is `null`, continue with the existing handler.
- `source` is `{ kind, value }` from normalized user data, with `kind` being `text`, `topic`, or `url`. Set `eligible` for a Vietnamese Slide request with new text or URL whose configuration matches the trial workspace's profile/resolution/caption. Requests that choose a CLI, resolution, caption style, or workflow the trial configuration does not yet match go through the old handler. Manual, batch routes, and old content keep the old engine during the trial.
- Feed `log` events into `pushLog('pipeline', data.line)` so `/logs` can replay them. Add `bridge.running()` to the job count of the `pipeline` section in the snapshot and when emitting aggregated `status` or `done`. Call `bridge.stop(section)` in `POST /stop` and add the number of stopped jobs per the current route contract.
- Call `await bridge.serveVideo(req, res, url)` at the start of the `GET /frame-video` branch, before the old Frame path. Return immediately when the function returns `true`. The bridge uses the exact slug of the completed job and supports HTTP Range and `download=1`. The in-process preview map serves SSE reconnects and needs to be restored from run manifests if the host wants to keep these URLs across restarts.
- When connecting into the existing HTML, filter `PIPELINE_RESULT` by `window.__pipelineSlug` before updating the shared card, including the error branch and the Studio branch. Replay the Studio and MP4 fixtures together before trying two jobs with different slugs.

Turning the trial flag off while a job is running changes the engine of later jobs. Jobs the bridge has already accepted keep updating SSE, support stopping, and serve previews. The Voice UI host still needs to be connected in a trial staging environment.

Run `node scripts/check-m4-slide.mjs /path/to/media-config.yaml` to check from the bridge through the core with a fake gateway, VieNeu, and Remotion. The trial produces an H.264 1080×1920, 30 fps MP4 with AAC 48 kHz. The video part is 11.333333 seconds long, the audio part 11.333 seconds. When the flag is turned off while a run is in progress, new jobs return to the legacy path and the accepted job returns HTTP 206 with the first bytes of the MP4.

## Read legacy content

`readLegacyContent(contentsDir, { mode, date, slug, language })` reads from `public/contents` of the specified workspace. `date` has the form `YYYY/MM/DD`. Modes with a current mapping are Slide, Frame, Tour, Ads, and Manim. The result returns the artifact's relative paths, metadata, and plan JSON with a structure per mode. The `en` variant uses a suffix right after the first name segment, for example `html-tour.en.config.json` and `title.en.tour.md`. There is no migration that writes data yet.

`resolveLegacyFrameTemplate(templateRoot, id)` captures the manifest, HTML entry, composition, directly referenced local scripts and stylesheets, and the `assets` tree. The adapter uses the current pack's assets first and records the manifests of `assetTemplate` packs when needed. Script or stylesheet URLs are mapped through `vendor` to bundled local assets. Chibi Frame packs keep the outro-off rule. The hash changes when an asset changes. This step prepares input for an independent Frame renderer. Acceptance of offline Frame, readability, audio mixing, outro rules, render cancel, and video/audio parity at transition markers is still open. Tour, Ads, and the special modes also need media fixtures before switching engines.

`node scripts/check-m4-frame-baseline.mjs` renders the reference with the legacy renderer in a shadow checkout with offline Chromium, synthetic input, and a temporary MP4 destination. Both samples produce H.264 720×1280 and AAC. Regular Frame has an outro, a 3.967-second video track, and a 3.969-second audio track. Frame using the Chibi rule has a 2.933-second video track and a 2.922-second audio track. The colors in the two scenes are RGB `[23,52,83]` and `[161,33,51]` respectively. These numbers belong to the reference fixture and will be used for comparison when connecting the new Frame renderer.

## Hand off the MP4 through the scheduler fixture

`createSchedulerExporter({ runsDir, workspace, scheduler })` returns a function that exports by run ID. `workspace` provides `id`, `root`, and its own `isEnabled()` for export. `scheduler` provides `loadJobs()` and `findTitle({ contentsDir, videoName, videoModifiedAt })`. Use the actual legacy lookup to return the absolute title path, or `null` if missing. Specify `{ date, slug }` when calling the exporter. `date` uses the content date; `slug` can be omitted to take it from the title.

The exporter takes the MP4 from the checkpoint of a completed run and checks the hashes of both the metadata and the MP4. The reservation keeps the basename, lookup slug, date, and mtime. The exporter registers the target per workspace, validates `title*.md` through the legacy lookup first, then publishes the MP4 with a hard link on the same filesystem. This publishing method is atomic like rename and reports a conflict if another process has already created the basename. A repeated call confirms the bytes and mtime before accepting an existing artifact. Publisher remains part of the scheduler. The kit's export branch currently accepts Vietnamese Slide runs. The English case uses a video and legacy title in the fixture to check lookup and keeping the old schedule.

```sh
npm test
node scripts/check-m4-scheduler.mjs
```

The second test needs the baseline video checkout and FFmpeg. You can set `M0_VIDEO_BASELINE` if the checkout is elsewhere. The script creates a test MP4 and uses a temporary `JobStore`. It runs the schedule suggestion script over loopback HTTP on an automatically assigned test port, calls four fake publishers, and cleans up all data when done. The fixture checks two renders with the same slug on different dates, keeping `scheduled` and `uncertain` jobs, two concurrent exporters, a process dying after writing the title, restoring a reservation when the MP4 is already seen, keeping the mtime on a repeated call, and the `postNow: false` payload.

Default acceptance of M4 still needs an A–Z run on a staging workspace using the real Voice UI host, re-enabling after rollback while a job is running, and media comparison for each mode. The scheduler fixture only confirms the handoff contract and payload. The 17:30 schedule has not had export enabled.
