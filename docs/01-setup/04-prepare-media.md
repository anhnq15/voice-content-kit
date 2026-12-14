---
title: Chuẩn bị media và render video
type: how-to
audience: [dev, ops]
sources:
  - runtime/setup-media.sh
  - runtime/media_pins.py
  - src/services/media/settings.mjs
  - src/pipeline/video.mjs
last_verified: 2026-12-13
---

# Chuẩn bị media và render video

## Yêu cầu

| Capability | Công cụ và bản tham chiếu |
|---|---|
| Giọng Việt CPU | Python 3.12.11, VieNeu 3.2.3, ONNX Runtime 1.24.4, model Turbo và MOSS codec theo [revision trong gói](../../runtime/media_pins.py). |
| Render Slide | FFmpeg/FFprobe 8.1.1 và Chrome Headless Shell 154.0.8037.57 là bản tham chiếu macOS arm64. npm lockfile ghim Remotion 4.0.548 và font Be Vietnam Pro 5.2.8. [FFmpeg](https://ffmpeg.org/download.html) · [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) |
| Caption | `segment` và `disabled` dùng timeline WAV. `word` thêm Whisper.cpp 1.9.1 và model `ggml-small.bin`. [Whisper.cpp](https://github.com/ggml-org/whisper.cpp/tree/v1.9.1) · [Model ghim theo revision](https://huggingface.co/ggerganov/whisper.cpp/blob/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-small.bin) |

SHA-256 của `ggml-small.bin` là `1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b`.

## Chuẩn bị render offline

Thực hiện trên máy video khi còn mạng. Chọn cache Hugging Face riêng cho kit và giữ cùng `HF_HOME` lúc render. Script tải hai snapshot đã ghim vào cache và chuẩn bị venv; môi trường này tách biệt với Python của gateway.

```sh
export HF_HOME="$PWD/my-content/cache/huggingface"
bash ./contentkit-install/runtime/setup-media.sh "$PWD/my-content/.venv-media"
```

Cài FFmpeg/FFprobe và Chrome Headless Shell theo bảng trên. Ví dụ cài Chrome bản tham chiếu trên macOS arm64 vào một thư mục runtime của bạn:

```sh
chrome_version=154.0.8037.57
curl -fL "https://storage.googleapis.com/chrome-for-testing-public/$chrome_version/mac-arm64/chrome-headless-shell-mac-arm64.zip" -o ./chrome.zip
unzip ./chrome.zip -d ./browser
```

## Xuất video Slide

Cấu hình Python có VieNeu và ONNX Runtime, model và codec đã cài vào cache Hugging Face, FFmpeg/FFprobe và Chromium. Tra [phiên bản Python media](../../runtime/media-requirements.txt) và [revision model](../../runtime/media_pins.py) đi kèm gói. Lệnh `generate` chỉ cần gateway.

Thêm phần cấu hình media vào `contentkit.yaml` của project.

```yaml
tools:
  ffmpegBin: ffmpeg
  ffprobeBin: ffprobe
  browserBin: /path/to/chromium
tts:
  defaultProfileByLanguage: {vi: narration}
  profiles:
    narration:
      engine: vieneu
      language: vi
      pythonBin: ./.venv-media/bin/python
      model: pnnbao-ump/VieNeu-TTS-v3-Turbo
      voice: {kind: model-default}
captions: {mode: segment, language: vi}
```

`voice` cũng nhận `{kind: preset, name: 'Phạm Tuyên'}` hoặc `{kind: reference, audioPath: ./voices/reference.wav}`. Dùng `--voice-ref PATH` để chọn audio tham chiếu riêng cho lần chạy. `captions.mode` mặc định là `segment` và ghi timing xấp xỉ theo đoạn. `word` dùng `tools.whisperBin` và `captions.modelPath` để lấy timestamp từng từ trên WAV cuối. `disabled` giữ WAV và timing của scene.

Đặt `tools.browserBin` thành đường dẫn tới executable đã cài. Với render offline, dùng plan của run đã sinh hoặc ví dụ nằm trong template. Remotion phục vụ bundle cho trình duyệt qua loopback. Giữ kết nối loopback khi tắt mạng ngoài.

```sh
contentkit render --config ./my-content/contentkit.yaml \
  --template editorial-vertical \
  --plan ./contentkit-install/templates/editorial-vertical/examples/plan.json
```

Sau lệnh render, kiểm `video.media` trong `run.json` hoặc dùng `ffprobe -v error -show_streams -of json PATH.mp4`. Fixture Slide có H.264 và AAC, 1080×1920, 30 fps, audio 48 kHz.

```sh
contentkit run --config ./contentkit.yaml --template my-editorial --url https://example.com/
contentkit render --config ./contentkit.yaml --run-id RUN_ID --voice-ref 'Giọng mẫu.wav'
contentkit render --config ./contentkit.yaml --template my-editorial --plan ./plan.json
contentkit resume --config ./contentkit.yaml --run-id RUN_ID
```

Output mặc định nằm trong `paths.outputDir` (`exports`). Dùng `--output PATH.mp4` để chọn đích riêng. Manifest ghi kết quả video dưới `video`, gồm đường dẫn MP4, hash, thông số đã đo và các checkpoint WAV, timing, caption. `render --run-id` áp dụng cấu hình media hiện tại lên plan và template đã lưu. Đổi `render.background` hoặc `render.accent` để render lại với màu mới và dùng lại WAV, cue đã kiểm chứng. `resume` tiếp tục bằng cấu hình media cùng bản sao audio tham chiếu đã ghi cho lần chạy đó.


## Render HTML Tour từ snapshot

Dùng pack `outputSchema: tour-plan/v1` với `renderer.kind: remotion` và
`renderer.composition: html-tour`. Đặt HTML, CSS, ảnh và font trong
`assetsDir`. Mỗi ID asset là tên file bỏ phần mở rộng và phải duy nhất trong
pack. Timeline dùng thứ tự segment trong `scenes`. Mỗi segment chỉ định
`page` bằng ID HTML, `viewport` tính bằng pixel và `focus` bằng bbox nằm
trong viewport. Có thể thêm selector phải khớp duy nhất trong trang để che các
vùng khác có selector đã khai báo. Camera giữ vùng theo mốc của WAV cuối,
chuyển vùng tại mốc segment tiếp theo và dùng `transitionMs` cho hiệu ứng
tối ở biên.

```sh
contentkit templates check --path ./pack-tour
contentkit render --template-path ./pack-tour --plan ./tour-plan.json --json
contentkit resume --run-id <run-id> --json
```

`contentkit run --template-path ./pack-tour --text ...` dùng cùng contract
cho output AI. Một bản render với camera đã sửa cần một lượt gọi render mới.
Resume đọc lại pack và plan đã chụp trong run, dùng lại checkpoint giọng và
phụ đề đã kiểm hash. Có thể đặt `capabilities.disabledRenderers: [html-tour]`
để dừng nhận Tour mới và tiếp tục các run đã chuẩn bị.

Snapshot là HTML tĩnh với CSS cục bộ, bao gồm `@import` không có điều kiện và
`url(...)` trỏ tới ảnh hoặc font trong pack. Remotion dựng trang đã xử lý
trong iframe tắt script với CSP cấm tải tài nguyên ngoài; ảnh và font được
nhúng từ snapshot. Chuẩn bị sẵn HTML và CSS của trang dùng Tailwind,
JavaScript, SVG động, iframe hoặc tài nguyên mạng trước khi đóng pack.
Ảnh tĩnh hỗ trợ PNG, JPEG, WebP và AVIF. Font hỗ trợ WOFF, WOFF2, TTF và OTF.

Lệnh `render --plan` cũng nhận config legacy có `segments`; basename của
trang legacy phải khớp ID HTML trong pack và fps phải khớp renderer nếu đã
khai báo. Adapter `mapLegacyTourPlan` nhận thêm `pageMap` khi cần đổi tên
trang. Adapter kiểm bbox, selector và các tính năng live trước khi mở browser.
Chế độ giọng và caption của kit được áp dụng trên WAV do kit tạo. Các cue
legacy lấy lời đọc đầy đủ từ `narration`; nội dung nhãn ngắn trên tile giữ
trong HTML đã chụp. Plan Tour mới có thể đặt `scenes[].caption` để ghi đè
nội dung cue ở chế độ phụ đề theo đoạn. Intro trình duyệt, avatar, outro, overlay repo, chú thích và con trỏ từ legacy
chưa được ánh xạ trong Tour tĩnh.

Fixture `fixtures/v1/html-tour` ghi lại mốc camera theo legacy `87f26b2`,
màu ảnh tại bốn frame, dung sai màu mỗi kênh là 8 và dung sai mốc chuyển cảnh
là một frame. Bài `tests/v10-html-tour.test.mjs` dùng Chromium, FFmpeg và WAV
sin cố định thay cho model TTS để kiểm camera, caption, artifact V1 và
cancel/resume. Mẫu này đối chiếu camera và cue của hai đoạn tĩnh.
