#!/usr/bin/env python3
"""Batch VieNeu v3 Turbo voice cloning for the video TTS pipeline.

This accepts the same JSONL/result-directory contract as the OmniVoice runner:
each row needs ``id`` and ``text`` with optional ``ref_audio`` and produces
``<res_dir>/<id>.wav``. The reference is enrolled once and then reused for all
segments, so every slide is anchored to the same cloned speaker.

Adapted from the baseline video pipeline.
"""

import argparse
import json
import os
from importlib.metadata import version
from pathlib import Path
import sys

import soundfile as sf
from huggingface_hub import snapshot_download, try_to_load_from_cache
from vieneu import Vieneu

from media_pins import CODEC_REPO, CODEC_REVISION, MODEL


def parse_args():
    parser = argparse.ArgumentParser(description="VieNeu v3 Turbo batch clone")
    parser.add_argument("--check", action="store_true", help="check the pinned media runtime")
    parser.add_argument("--test_list", help="JSONL jobs")
    parser.add_argument("--res_dir", help="output WAV directory")
    parser.add_argument("--model", default=MODEL)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--style", default="tu_nhien")
    parser.add_argument("--repetition-penalty", type=float, default=1.35)
    parser.add_argument(
        "--voice",
        help="VieNeu preset voice name. Omit with no ref_audio to use the model default.",
    )
    denoise = parser.add_mutually_exclusive_group()
    denoise.add_argument("--denoise", dest="denoise", action="store_true")
    denoise.add_argument("--no-denoise", dest="denoise", action="store_false")
    parser.set_defaults(denoise=True)
    return parser.parse_args()


def main():
    args = parse_args()
    model = args.model
    if not Path(model).is_absolute():
        model = snapshot_download(repo_id=model, revision=args.revision, local_files_only=True)
    graph_dir = Path(model) / "onnx_int8"
    for name in ("vieneu_prefill.onnx", "vieneu_decode_step.onnx", "vieneu_acoustic_cached.onnx",
                 "vieneu_backbone_shared.data", "vieneu_v3_heads.npz", "config.json", "tokenizer.json"):
        if not (graph_dir / name).is_file():
            raise FileNotFoundError(graph_dir / name)
    for name in ("moss_audio_tokenizer_decode_full.onnx", "moss_audio_tokenizer_encode.onnx",
                 "moss_audio_tokenizer_decode_shared.data", "moss_audio_tokenizer_encode.data"):
        pinned = try_to_load_from_cache(CODEC_REPO, name, revision=CODEC_REVISION)
        if not isinstance(pinned, str) or try_to_load_from_cache(CODEC_REPO, name) != pinned:
            raise RuntimeError(f"Install the pinned MOSS ONNX codec revision {CODEC_REVISION}: {name}")
    if args.check:
        print(f'{version("vieneu")}/onnxruntime-{version("onnxruntime")}/codec-{CODEC_REVISION}')
        return 0
    if not args.test_list or not args.res_dir:
        raise ValueError("A batch requires --test_list and --res_dir")
    with open(args.test_list, encoding="utf-8") as handle:
        jobs = [json.loads(line) for line in handle if line.strip()]
    if not jobs:
        raise ValueError("VieNeu needs at least one narration segment")

    ref_audio = jobs[0].get("ref_audio")
    if any(job.get("ref_audio") != ref_audio for job in jobs):
        raise ValueError("all VieNeu jobs must use the same reference")
    if ref_audio and args.voice:
        raise ValueError("choose either a preset or a reference")

    tts = Vieneu(mode="v3turbo", backbone_repo=model, onnx_dir=str(graph_dir),
                 device="cpu", backend="onnx", precision="int8")

    voice_name = args.voice
    if voice_name and tts.resolve_voice_name(voice_name) is None:
        raise ValueError(f"unknown VieNeu preset: {voice_name}")
    if ref_audio:
        voice_name = "__contentkit_reference__"
        tts.add_voice(voice_name, ref_audio, denoise=args.denoise, save=False)

    for job in jobs:
        audio = tts.infer(job["text"], voice=voice_name, style=args.style,
                          repetition_penalty=args.repetition_penalty)
        sf.write(os.path.join(args.res_dir, f'{job["id"]}.wav'), audio, tts.sample_rate)


if __name__ == "__main__":
    sys.exit(main())
