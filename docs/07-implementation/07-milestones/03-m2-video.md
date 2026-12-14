---
title: M2 · Video Slide headless
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# M2 · Video Slide headless

`run` đi từ nguồn tới MP4. `render` dùng plan đã commit trong run hoặc nhập plan JSON từ file. `resume` dùng snapshot nguồn, template, cấu hình media và audio tham chiếu đã ghi trong run. Khi lần gọi AI có trạng thái `dispatch_unknown`, CLI cần `--resend-unknown` để thực hiện attempt mới. [Cách cấu hình CLI](../../../README.md)

## Hợp đồng media

- VieNeu tạo một WAV cho mỗi scene qua batch JSONL. FFmpeg áp dụng tempo, chuẩn hóa loudness rồi đưa giọng về PCM mono 48 kHz. Timeline ghi theo số mẫu ở WAV cuối. Với 30 fps, policy M0 dành 15 frame intro, 6 frame giữa scene và 15 frame outro. Scene đầu phủ intro, scene trước phủ khoảng nghỉ và scene cuối phủ outro.
- Caption `segment` hoặc bản dịch có sẵn truyền vào CaptionService dùng timing xấp xỉ theo scene. `word` lấy timestamp từ Whisper.cpp trên phần WAV cuối của từng scene. `disabled` vẫn sinh timing. CLI M2 nghiệm thu giọng và caption tiếng Việt.
- Composition `editorial-slides` nhận kích thước và fps từ manifest, số frame từ timing và ảnh PNG, JPEG hoặc WebP từ snapshot template. MP4 dùng H.264 và AAC. Cue được hiển thị trong khung hình và giữ dưới dạng JSON/SRT ở checkpoint. `ffprobe` đối chiếu số frame, thời lượng, kích thước và track audio, với sai số tối đa một frame sau khi tính padding AAC.
- Mỗi run có checkpoint media riêng. Các run cùng cache có thể tái sử dụng voice và Remotion bundle. Khóa kiểm tra PID trên cùng máy, kiểm tra hash trước khi dùng lại checkpoint và publish file MP4 bằng thao tác atomic trong thư mục đích. TTS, caption và render có slot độc lập theo cache cục bộ. Gateway wrapper quản lý capacity AI. Export M2 dùng đường dẫn MP4 của kit.

## Môi trường đã kiểm chứng

macOS arm64, Node 25.9.0, Python 3.12, VieNeu 3.2.3, ONNX Runtime 1.24.4, FFmpeg/FFprobe 8.1.1, Remotion 4.0.548, Chrome Headless Shell và Whisper.cpp 1.9.1 với model multilingual `ggml-small.bin`. Bundle đóng gói font Be Vietnam Pro 5.2.8. VieNeu đọc Turbo revision `61b85e3d937fbbacb387714180e8182823512523` và codec ONNX revision `ceff0d0749bfb3fa2d61149794ec6feef0d1e1ae` từ cache đã chuẩn bị. M3 nghiệm thu cài sạch, tạo artifact phát hành và cấu hình hai máy. Override trong repo ghim `ws` ở 8.23.1. Bản cài trực tiếp từ tarball M2 vẫn resolve 8.21.0 theo dependency của Remotion, cần đưa bản vá vào quy trình đóng gói phát hành. [Advisory của ws](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)

## Kết quả

`npm test` qua 30 bài. Smoke từ tarball kiểm tra bundle Remotion từ prefix đã cài và các lệnh CLI sinh nội dung.

| Ca kiểm tra | Kết quả |
|---|---|
| Fixture Slide M0 | 1080×1920, 30 fps, 330 frame. Hình và tiếng cùng dài 11,00 giây trong lần đối chiếu. |
| URL công khai qua wrapper | `https://example.com/` qua reader và wrapper baseline với provider fixture. MP4 1080×1920, 30 fps, 332 frame. Hình dài 11,066667 giây, tiếng dài 11,066 giây. Resume giữ một attempt AI. |
| Giọng và phụ đề | Model default, preset Phạm Tuyên và hai nội dung audio tham chiếu ở cùng một đường dẫn đều xuất MP4. Một lần chạy preset sinh 39 cue Whisper. Khi tắt caption, WAV và timeline vẫn phục vụ render. |
| Cài thử từ tarball Node | Cài vào prefix tạm có dấu cách rồi chạy CLI ngoài checkout. Fixture MP4 từ bản cài có 332 frame. Hình dài 11,066667 giây và tiếng dài 11,066 giây. |
| Checkpoint và asset | Đổi màu chỉ tạo checkpoint render mới. Đổi nội dung audio ref tạo checkpoint voice, caption và render mới. Hai template có `domain-card.png` cùng tên cho pixel RGB khác nhau ở frame của scene ảnh. |
| Phục hồi và xuất file | CLI thứ hai bị từ chối khi một process đang render cùng run. SIGTERM hủy stage và resume xuất lại từ plan đã commit. Test dùng SIGKILL giữa lúc ghi cache/MP4 staging và xác minh không publish file dở. Hai exporter tranh một đích chỉ commit một nội dung. |

## Tái hiện

```sh
npm ci
npm test
npm run test:pack
node src/app/cli.mjs render --config /path/to/contentkit.yaml \
  --plan ./fixtures/m0/slide/plan.json --template-path ./fixtures/m0/slide
```

Dùng file cấu hình media có đường dẫn runtime tuyệt đối ở dạng JSON cho bài URL → MP4 sau. Script ghép cấu hình này vào project tạm có wrapper loopback và provider fixture.

```sh
env PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=../ai-cli-wrapper/src \
  ../ai-cli-wrapper/.venv/bin/python scripts/check-m1-wrapper.py \
  --url https://example.com/ --media-config /path/to/media.json
```

Với caption `word`, tải `ggml-small.bin` vào thư mục cache media ngoài run và kiểm SHA-256 `1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b`. Dùng đường dẫn đó cho `captions.modelPath` và `whisper-cli` 1.9.1 cho `tools.whisperBin`. [Model Whisper.cpp ghim theo revision](https://huggingface.co/ggerganov/whisper.cpp/blob/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-small.bin)

```sh
node scripts/check-m2-media.mjs /path/to/media.json /path/to/cache/ggml-small.bin
```

Script in đường dẫn thư mục tạm chứa MP4, checkpoint và config fixture. Các lệnh media dùng cache model đã chuẩn bị trước. Bài URL qua wrapper cần mạng để đọc nguồn public.
