"""Seed the VieNeu CPU fixture cache from the revisions used by the renderer."""

from pathlib import Path

from huggingface_hub import snapshot_download

from media_pins import CODEC_REPO, CODEC_REVISION, MODEL, REVISION



def main():
    snapshot_download(
        MODEL,
        revision=REVISION,
        allow_patterns=["onnx_int8/*", "config.json", "voices_v3_turbo.json",
                        "speaker_encoder.onnx", "denoiser.onnx"],
    )
    codec = Path(snapshot_download(
        CODEC_REPO,
        revision=CODEC_REVISION,
        allow_patterns=["*.onnx", "*.data"],
    ))
    # VieNeu 3.2.3 looks up the codec at main. In this dedicated cache, use the
    # validated snapshot even if the upstream branch moves.
    refs = codec.parents[1] / "refs"
    refs.mkdir(exist_ok=True)
    (refs / "main").write_text(CODEC_REVISION, encoding="utf-8")


if __name__ == "__main__":
    main()
