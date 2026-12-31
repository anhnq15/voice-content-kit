---
title: Upgrade or roll back VieNeu on the Ubuntu render host
type: how-to
audience: [ops, dev]
sources:
  - runtime/media_pins.py
  - runtime/media-requirements.txt
  - runtime/vieneu-infer-batch.py
  - src/services/media/settings.mjs
last_verified: 2026-12-31
---

# Upgrade or roll back VieNeu on Ubuntu

The render project's `tts.profiles.*.pythonBin` selects the VieNeu runtime. A pull in the Mac VieNeu-TTS checkout affects consumers of its editable Python install. Ubuntu imports VieNeu from its own venv. The [media installer requirements](../../runtime/media-requirements.txt) describe the package baseline.

## Deployment on anhnq-sv

Connect with `ssh anhnq-sv-ts` over Tailscale. On the server, the runtime root is `~/voice-content-kit`, the CLI points to the checkout at `~/repos/voice-content-kit`, and the project config is `projects/video-vi/contentkit.yaml` under the runtime root.

The 2026-12-31 deployment uses VieNeu `3.9.2`, Python `3.12.11`, ONNX Runtime `1.24.4`, and the existing [Turbo and MOSS revisions](../../runtime/media_pins.py). Both `narration` and `ads-default` use the `Phạm Tuyên` preset with `tools/media-venv-vieneu-3.9.2/bin/python`. VieNeu changed its built-in default from Phạm Tuyên to Hải Đăng. Define `ads-default` explicitly to preserve the speaker for Ads, which otherwise derives a `model-default` profile.

The previous `3.2.3` venv is `tools/media-venv`. The pre-upgrade config and test outputs are under `tools/vieneu-ab.726yZZ/`. Use `contentkit.before-vieneu-3.9.2.yaml` in that directory for rollback.

## 1. Inventory the baseline

Run on the Ubuntu host. Record the active profiles, preset or reference, runtime versions, model and codec revisions, and required checks that already fail. Read each active `pythonBin` from the project config and resolve relative paths from the project's directory.

```bash
kit="$HOME/voice-content-kit"
source "$kit/env.sh"
config="$kit/projects/video-vi/contentkit.yaml"
contentkit doctor --config "$config" --json
```

Check `capabilities.voice.profiles` in the report. If the CLI fails during import, run `npm ls --depth=0` from its checkout and compare missing dependencies against the npm lockfile. In this rollout, the checkout needed its locked `tailwindcss` and `@fontsource/jetbrains-mono` packages.

## 2. Install the candidate beside the active venv

Read the target VieNeu release and its lockfile. Pin the candidate and the dependencies needed for a reproducible install. Reuse the current model and codec revisions to isolate the SDK change.

The following command reproduces the tested `3.9.2` install in a fresh venv. For the next release, replace the candidate path and resolve the pins for that release. Set `baseline` to the active interpreter for that upgrade.

```bash
baseline="$kit/tools/media-venv/bin/python"
candidate="$kit/tools/media-venv-vieneu-3.9.2"
uv="$kit/tools/uv/bin/uv"
"$uv" venv --python "$baseline" "$candidate"
"$uv" pip install --python "$candidate/bin/python" --only-binary :all: \
  'vieneu==3.9.2' 'sea-g2p==0.13.0' 'onnxruntime==1.24.4' \
  'huggingface-hub==1.13.0' 'soundfile==0.13.1' 'tokenizers==0.23.3' \
  'numpy==2.3.4' 'numba==0.62.1' 'llvmlite==0.45.1'
"$uv" pip check --python "$candidate/bin/python"
```

The NumPy, Numba, and llvmlite pins above came from VieNeu's lockfile. An unconstrained install selected a llvmlite release incompatible with Python 3.12.

## 3. Compare WAVs and captions

1. Use an isolated copy of `HF_HOME` for candidate tests. Confirm the pinned codec snapshot includes `moss_audio_tokenizer_decode_step.onnx` and `codec_browser_onnx_meta.json` with a `streaming_decode` entry. Fetch missing files with `huggingface_hub.hf_hub_download` at the exact `CODEC_REVISION` from [media pins](../../runtime/media_pins.py). Both files are needed for VieNeu's lower-memory ONNX decode path.
2. Run the kit's `runtime/vieneu-infer-batch.py` sequentially with each interpreter and `HF_HUB_OFFLINE=1`. Use identical JSONL input, including a short scene and a long passage, and separate output directories. Each JSONL row has `id` and `text` and can include `ref_audio`. Pass `--revision` with the active model revision, `--test_list`, `--res_dir`, and `--voice` for a preset. For an A/B measurement, set `/usr/bin/time -f 'elapsed_s=%e peak_rss_kib=%M'` before the interpreter.
3. Check the speaker, pronunciation, missing or extra words, elapsed time, and peak RSS. Use `ffprobe` to check duration and 48 kHz mono audio. Run the candidate through the kit's voice and caption stages on the same plan and check that every caption cue stays within the corresponding scene in the final WAV. Review differences before changing the live profile.

## 4. Switch the project and verify

1. Back up the live config in the upgrade work directory. Make a candidate config in the same project directory so relative paths resolve the same way. Change the relevant `pythonBin` values to the candidate. Pin the intended preset wherever an SDK default could otherwise change it, including the effective Ads profile.
2. Populate the production `HF_HOME` with any missing files at the pinned revisions. Run `contentkit doctor --config CANDIDATE_CONFIG --json`. Verify the candidate version and preset for each affected profile. Compare any failed required checks with the baseline. An unrelated gateway failure can leave the overall report false even when voice is ready.
3. Atomically replace the live config with the verified candidate in the same directory. Keep the previous venv for rollback and existing runs that pinned its interpreter. Run `doctor` again on the live config and synthesize a short WAV using the production cache in offline mode. Record the observed version, profile, comparison results, and any remaining checks in the [implementation status](../07-implementation/02-status.md).

## Roll back

Restore the pre-upgrade config by copying it to a temporary file in the project directory, preserving the live file's permissions, and renaming it over `contentkit.yaml`. If the project config has changed since the upgrade, revert only the voice changes and preserve the later edits. Run `doctor` on the restored config and synthesize a short WAV with the restored profile. Verify that the reported runtime and preset match the baseline.
