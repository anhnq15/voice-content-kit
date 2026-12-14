---
title: M0 · Baseline voice-content-kit
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# M0 · Baseline voice-content-kit

Mốc M0 đã có schema Slide V1, fixture URL/text/Slide/Frame, phản hồi Codex hợp lệ, WAV và MP4 tham chiếu. Môi trường macOS Apple Silicon đã chạy media offline với model trong cache. Kiểm kê máy Linux x86_64 và ghim tên model Codex cho lần nghiệm thu phát hành còn mở.

## Snapshot nguồn

| Nguồn | Snapshot đã đối chiếu |
|---|---|
| Video | `87f26b21a55d1881cd088311d0c0c59d04023591`. Worktree báo hai file bị xóa [docs/portable-content-kit-design.md](../../06-specs/03-portable-kit-design.md) và [docs/portable-content-kit-plan.md](../06-archive/10-portable-kit-plan.md). Các file code baseline được đọc từ worktree này. |
| Wrapper | Checkout không có metadata Git. Bản tham chiếu M0 là `dist/ai-cli-wrapper-kit-0.1.0.tar.gz` có SHA-256 `e7a05b4b0d1b3e0e96db2a7e5c4f3092a7105845c0a47ffe00f96898435c6567`. `pyproject.toml`, `uv.lock`, `api.py`, `config.py`, `runner.py` và `kit.py` trong tarball khớp từng byte với checkout. Cần chốt repository quản lý source wrapper trước khi phát hành một bản khác. |
| VieNeu | Checkout `04044e1b8f822f946bafb2c88b716459f4164152`, SDK `3.2.3`, ONNX Runtime `1.24.4`. Model Turbo `61b85e3d937fbbacb387714180e8182823512523`. Cache codec MOSS ONNX `ceff0d0749bfb3fa2d61149794ec6feef0d1e1ae`. |

## Gateway và ngân sách prompt

Nguồn cho cả bốn payload là [bản tóm tắt fixture](../../../fixtures/m0/source.txt) và URL đã xác minh. Slide V1 dùng prompt rút gọn, schema dạng compact, một plan mẫu và nguồn. Ba payload legacy được dựng theo biểu thức ghép prompt trong hai generator, với input URL, không repo directive, không asset tùy chọn và một brief HTML nhỏ. Các số này áp dụng cho fixture này. [URL fixture](https://example.com/), [mô tả của IANA](https://www.iana.org/help/example-domains)

| Payload | Unicode code point | UTF-8 byte | Wrapper demo |
|---|---:|---:|---|
| Slide V1 | 3.480 | 3.749 | HTTP 200, SSE kết thúc |
| Slide legacy | 23.617 | 25.581 | HTTP 422 |
| Frame plan legacy | 16.028 | 19.344 | HTTP 422 |
| Frame HTML legacy với template fixture | 10.797 | 12.687 | HTTP 200, SSE kết thúc |

Demo xác nhận 12.000 ký tự `ệ` được nhận và 12.001 ký tự trả 422. M1 dùng Slide V1 và kiểm ngân sách sau khi ghép đủ schema, ví dụ và nguồn. M4 cần thu gọn Frame plan, rồi đo lại từng template và payload HTML có inlined source. Giới hạn stdout 2.000.000 byte và timeout 120 giây, trần 1.800 giây thuộc wrapper. Client legacy có mặc định 3.600 giây, riêng generator Slide truyền 600 giây.

Với một slot và subprocess fixture, yêu cầu đồng thời trả 429 qua JSON, hoặc HTTP 200 và `error: busy` qua SSE. Timeout cấu hình 1 giây trả 504 qua JSON hoặc `error: timeout` sau `run.started`. Subprocess vượt ngưỡng stdout trả `error: output_limit`. Khi đứt kết nối quanh thời điểm gửi, M1 phải giữ attempt ở `dispatch_unknown` nếu chưa xác minh được kết quả. `run.started` chỉ cấp ID. Commit plan cần `run.completed` và schema hợp lệ.

Một request có xác thực qua wrapper, workspace tạm `m0` và Codex CLI native 0.173.0 trả [plan hợp lệ](../../../fixtures/m0/slide/live-plan.json) gồm 1.613 byte nội dung. `run.started` ở 0,5 ms, delta đầu ở 13,185 giây, và `run.completed` ở 13,828 giây. Điểm đo là ASGI, nên số liệu xác nhận chạy provider thật và quyền workspace, còn socket/proxy hai máy thuộc M3. CLI dùng model mặc định và SSE của wrapper chỉ công bố provider.

## Artifact legacy quan sát được

Các tên dưới đây là biến thể `vi`. Các mode hỗ trợ `en` chèn `.en` trước phần mở rộng đầu tiên của tên file nội dung. Stickman, Algo và Mixed đi qua họ Slide với schema/layout riêng.

| Mode | Thứ tự stage trong baseline | Artifact cần đối chiếu |
|---|---|---|
| Slide, Stickman, Algo, Mixed | config → voice → word-sync → sync | `video-config.json`, `audio.wav`, `audio.slides.json`, `audio.json`, `title.md`, composition Studio. Config mang layout, thứ tự, narration, caption và metadata. |
| Tour | HTML/config → voice → word-sync → sync | HTML, `html-tour.config.json`, `audio.tour.wav`, `audio.tour.slides.json`, `audio.tour.json`, `title.tour.md` và composition Studio. Giữ camera/bbox của walkthrough. |
| Ads | config → voice → word-sync → sync | `ads.config.json`, `audio.ads.wav`, `audio.ads.json`, `audio.ads.subs.json`, `title.ads.md` và composition Studio. Giữ profile giọng và thông số composition. |
| Frame | plan/HTML → voice → word-sync → render | `frame.config.json`, HTML tự chứa theo frame ID, `audio.frame.wav`, `audio.frame.slides.json`, `audio.frame.json`, `title.frame.md`, `out/<leaf>-vi-frame.mp4`. Giữ readability, template, audio mix và outro. |
| Manim | plan → verify → voice/timeline → scene/policy → render | `manim.plan.json`, `manim.verify.json`, `audio.manim.wav`, `manim.timeline.json`, `scene.py`, `scene.validation.json`, `render.raw.mp4`, `title.manim.md`, MP4 cuối. |

## Schema và timeline

[Schema Slide V1](../../../src/contracts/slide-plan.v1.schema.json) chốt tiếng Việt cho nội dung và lời đọc, metadata title/description/hashtags và scene có layout `title`, `bullets` hoặc `image`. Kiểm tra ngữ nghĩa yêu cầu scene ID duy nhất và `assetId` tồn tại trong catalog đã resolve. Caption profile giữ ngôn ngữ riêng. Fixture có [Slide pack](../../../fixtures/m0/slide/template.yaml) và [Frame pack](../../../fixtures/m0/frame/template.json) tự tạo.

- Dùng số mẫu nguyên theo WAV cuối sau concat, đổi tempo và chuẩn hóa. Interval là `[startSample, endSample)`, theo thứ tự scene và trong WAV. Padding intro, outro và gap sử dụng số frame nguyên. Trong fixture 48 kHz/30 fps, mỗi frame là 1.600 samples, intro 15 frame, gap 6 frame, outro 15 frame.
- Tại M2, với điểm biên `sample`, lấy `ceil(sample × fps / sampleRate)` để xác định frame đầu tiên tại hoặc sau biên. Trong gap, giữ layout scene trước và hết cue theo timestamp. Lấy `ceil(lastEndSample × fps / sampleRate) + outroFrames` cho tổng frame và pad audio đến cuối frame cuối. Với các tốc độ FPS không chia hết sample rate, đổi vị trí frame tích lũy sang mẫu gần nhất để giới hạn sai số dưới một sample tại từng biên.
- [Timing tham chiếu](../../../fixtures/m0/slide/reference-timing.json) và [cue theo đoạn](../../../fixtures/m0/slide/reference-captions.srt) ghi lần chạy WAV 11,00 giây. MP4 tham chiếu FFmpeg có H.264 1080×1920, 30 fps, 330 frame, AAC 48 kHz dài 11,00 giây và track phụ đề `mov_text`. Tấm nền màu của MP4 dùng để đối chiếu track và thời lượng. Kiểm bố cục, asset và composition Remotion thuộc M2.
- Whisper.cpp 1.9.1, model medium, CPU chạy khoảng 29,87 giây trên WAV trên. Ba interval nhận dạng lần lượt là 0–2,48; 2,48–5,84; 5,84–10,44 giây, trong khi WAV có lời từ 0,50; 2,70; 6,10 giây theo manifest. Kết quả Whisper này là transcription theo đoạn. Gate cue theo từ ở M2 cần kiểm tra aligner và timestamp riêng.
- Ba lần VieNeu trên cùng câu cho WAV mono 48 kHz. Model default dài 4,80 giây, preset Phạm Tuyên dài 5,60 giây, và reference dài 5,12 giây. Reference dùng WAV do model default sinh và chuyển file tiền xử lý vào vùng tạm của spike. SDK hiện có cảnh báo watermark thiếu dependency `resemble-perth`. WAV và model chỉ nằm tại máy chạy.

## Scheduler và playback

Định danh export V1 đề xuất cho M4 là `SHA-256(UTF8(JSON.stringify(["contentkit-export/v1", mp4Sha256, metadataSha256])))`. Hai hash đầu vào lấy từ byte file đã validate. Reservation dùng cặp workspace đích và artifact ID. Slug dành cho lookup là `<tên-ascii>-<16 ký tự hex đầu của artifact ID>`, có đối chiếu toàn bộ ID trong reservation và từ chối mọi xung đột. Basename Slide là `<slug>-<vi|en>.mp4`. Các mode có suffix legacy dùng `<slug>-<vi|en>-<mode>.mp4`. Export metadata theo tên tương ứng, dòng đầu title, dòng thứ hai hashtags, phần còn lại là mô tả. Commit metadata trước khi rename MP4, lấy mtime từ reservation và dùng lại khi export lặp.

[Snapshot suggestions](../../../fixtures/m0/voice-ui/scheduler-suggestions.json) đi qua `JobStore` tạm và `suggestSchedule` của baseline với đồng hồ cố định. Bài thử xác nhận nguồn tên thời điểm từ API, hai video `scheduled`/`uncertain` bị loại, mục loại thủ công còn trong `excluded`, và loader tìm title theo cutoff mtime. [SSE Studio](../../../fixtures/m0/voice-ui/slide-studio.sse) ghi hợp đồng cũ và [SSE MP4](../../../fixtures/m0/voice-ui/slide-mp4.sse) ghi hợp đồng đích. Player hiện xây URL `/frame-video` từ slug. M4 phải xác nhận playback Slide và fixture publisher trước khi bật export.

## Runtime và phân phối

| Capability | Đã quan sát ở macOS 26.7.3 arm64 | Quyết định đóng gói |
|---|---|---|
| AI/content | Node 25.9.0, Python wrapper 3.13.5, uv 0.8.0 | Wrapper phát hành độc lập, CLI provider và auth do operator cài. Dùng Node LTS đã nghiệm thu cho bản phát hành. |
| Voice | Python media 3.12.11, VieNeu/ONNX/codec đã ghim, FFmpeg/FFprobe 8.1.1 | Python helper đi với kit sau khi xác nhận quyền mã nguồn. Operator cài runtime, model và cache. Bản model Turbo hiện công bố Apache 2.0. [Model card](https://huggingface.co/pnnbao-ump/VieNeu-TTS-v3-Turbo) |
| Caption | whisper.cpp 1.9.1, model medium SHA-256 `6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208` | Operator cài binary/model theo profile. |
| Render | Remotion 4.0.462, Playwright pin Chromium headless 148.0.7778.96, cache revision 1223 có sẵn. Fontsource Be Vietnam Pro 5.2.8, OFL 1.1. | Chốt điều kiện dùng Remotion trước phát hành. Giữ copyright/OFL khi nhúng font. [Điều khoản Remotion](https://www.remotion.dev/license) |
| Template và branding | Repo video khai báo `UNLICENSED`. Frame có NOTICE theo từng pack. Fixture M0 dùng HTML, text và ảnh màu tự tạo. | Đóng gói fixture và template đã kiểm kê. Nhạc, logo, ảnh, ref giọng, dữ liệu và model cache ở host hoặc có quyền sử dụng được xác nhận riêng. |
| Máy thứ hai | Docker daemon cục bộ báo `linux/arm64`. | Chưa có inventory hoặc lần chạy trên Linux x86_64. M3 cần kiểm đúng kiến trúc dự kiến trước khi công bố hỗ trợ. |

## Tái hiện

Chạy từ root repo. Các kết quả tại máy chạy được ghi dưới `.scratch/m0`.

```sh
node scripts/m0-fixtures.mjs
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=../ai-cli-wrapper/src \
  ../ai-cli-wrapper/.venv/bin/python scripts/m0-wrapper.py
python3 scripts/m0-media.py ../VieNeu-TTS/.venv/bin/python \
  ../create-video-from-md/my-ai-news-video/scripts/vieneu-infer-batch.py
whisper-cli -m ../create-video-from-md/my-ai-news-video/whisper.cpp/ggml-medium.bin \
  -l vi -ng -ojf -of .scratch/m0/media/whisper -f .scratch/m0/media/audio.wav
```

Đo provider thật bằng `scripts/m0-wrapper.py --live /path/to/native/codex /path/to/auth.json` sau khi sinh prompt, với Python của wrapper như ở trên. Lệnh dùng credential trong home provider tạm, gửi prompt chứa dữ liệu công khai và chỉ ghi plan cùng số đo. Provider Codex native cần đường dẫn binary chạy được trong môi trường cô lập của wrapper.
