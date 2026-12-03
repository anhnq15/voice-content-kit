"""Create a media reference from the M0 plan and isolated VieNeu WAV segments."""
import json
import os
import subprocess
import sys
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PLAN = ROOT / "fixtures/m0/slide/plan.json"
FPS = 30
RATE = 48_000
INTRO = 15
GAP = 6
OUTRO = 15


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")


def timestamp(samples):
    milliseconds = (samples * 1000 + RATE // 2) // RATE
    seconds, millis = divmod(milliseconds, 1000)
    minutes, seconds = divmod(seconds, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02}:{minutes:02}:{seconds:02},{millis:03}"


def main():
    if len(sys.argv) != 3:
        raise SystemExit("Usage: m0-media.py VIENEU_PYTHON BASELINE_BATCH_HELPER")
    python = Path(sys.argv[1]).absolute()
    helper = Path(sys.argv[2]).resolve()
    output = ROOT / ".scratch/m0/media"
    segments = output / "segments"
    segments.mkdir(parents=True, exist_ok=True)
    plan = json.loads(PLAN.read_text())
    jobs = output / "jobs.jsonl"
    with jobs.open("w") as handle:
        for scene in plan["scenes"]:
            handle.write(json.dumps({"id": scene["id"], "text": scene["narration"]}, ensure_ascii=False) + "\n")
    subprocess.run(
        [python, helper, "--test_list", jobs, "--res_dir", segments],
        cwd=output, env={**os.environ, "HF_HUB_OFFLINE": "1", "PYTHONDONTWRITEBYTECODE": "1"}, check=True,
    )

    samples_per_frame = RATE // FPS
    cursor = INTRO * samples_per_frame
    timeline = []
    captions = []
    wav_path = output / "audio.wav"
    with wave.open(str(wav_path), "wb") as target:
        target.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        target.writeframesraw(bytes(cursor * 2))
        for index, scene in enumerate(plan["scenes"]):
            if index:
                gap_samples = GAP * samples_per_frame
                target.writeframesraw(bytes(gap_samples * 2))
                cursor += gap_samples
            with wave.open(str(segments / (scene["id"] + ".wav")), "rb") as source:
                assert (source.getnchannels(), source.getsampwidth(), source.getframerate()) == (1, 2, RATE)
                start = cursor
                cursor += source.getnframes()
                target.writeframesraw(source.readframes(source.getnframes()))
            timeline.append({"sceneId": scene["id"], "startSample": start, "endSample": cursor})
            captions.append(f'{index + 1}\n{timestamp(start)} --> {timestamp(cursor)}\n{scene["narration"]}\n')
        body_frames = (cursor + samples_per_frame - 1) // samples_per_frame
        total_frames = body_frames + OUTRO
        padded_samples = total_frames * samples_per_frame
        target.writeframesraw(bytes((padded_samples - cursor) * 2))

    write_json(output / "timing.json", {"sampleRate": RATE, "totalSamples": padded_samples, "fps": FPS,
                                       "introFrames": INTRO, "gapFrames": GAP, "outroFrames": OUTRO,
                                       "totalFrames": total_frames, "scenes": timeline})
    (output / "captions.srt").write_text("\n".join(captions))
    subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-y",
         "-f", "lavfi", "-i", "color=c=0x163453:s=1080x1920:r=30",
         "-i", "audio.wav", "-i", "captions.srt", "-map", "0:v", "-map", "1:a", "-map", "2:s",
         "-frames:v", str(total_frames), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
         "-c:a", "aac", "-c:s", "mov_text", "-metadata:s:s:0", "language=vie", "reference.mp4"],
        cwd=output, check=True,
    )
    probe = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", "reference.mp4"],
        cwd=output, text=True,
    )
    write_json(output / "ffprobe.json", json.loads(probe))
    video, audio, subtitle = json.loads(probe)["streams"]
    assert (video["width"], video["height"], video["r_frame_rate"]) == (1080, 1920, "30/1")
    assert int(video["nb_frames"]) == total_frames
    assert audio["codec_type"] == "audio" and subtitle["codec_type"] == "subtitle"
    assert abs(float(audio["duration"]) - float(video["duration"])) <= 1 / FPS
    print((output / "timing.json").read_text())


if __name__ == "__main__":
    main()
