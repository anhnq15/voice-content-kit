# Voice Content Kit

CLI Node.js tạo kịch bản, metadata và video Slide có giọng đọc tiếng Việt từ chủ đề, văn bản, Markdown hoặc URL công khai. Kit hỗ trợ hai giao thức gateway, template riêng và phục hồi từ snapshot của từng run.

[Hướng dẫn cài hai artifact, chuẩn bị media và cấu hình TLS](docs/install.md)

[Đóng gói và chạy video trực tiếp trên Windows](docs/windows.md)

[Cài Ubuntu Server trực tiếp và chạy gateway cùng video](docs/ubuntu-server.md)

## Sinh nội dung

```sh
contentkit init --dir './Dự án nội dung'
contentkit templates check --path './Dự án nội dung/templates/my-editorial'
```

Trong `contentkit.yaml`, đổi `workspaceId` và `provider` sang workspace và provider có quyền trên wrapper, rồi đặt `tokenEnv: CONTENT_AI_TOKEN` và cung cấp token qua biến môi trường. Profile demo dùng để kiểm tra kết nối wrapper. Chọn provider trả JSON theo schema của template để chạy `generate`.

```sh
contentkit doctor --config './Dự án nội dung/contentkit.yaml'
contentkit generate --config './Dự án nội dung/contentkit.yaml' \
  --template my-editorial --topic 'Tên miền ví dụ dùng để làm gì?'
contentkit status --config './Dự án nội dung/contentkit.yaml' --run-id RUN_ID
contentkit resume --config './Dự án nội dung/contentkit.yaml' --run-id RUN_ID
```

Dùng đúng một nguồn trong `--topic`, `--text`, `--file`, `--url`. Đường dẫn trong config lấy thư mục chứa config làm gốc. `--file` và `--template-path` lấy thư mục gọi CLI làm gốc. File nguồn phải thuộc một trong các `paths.inputDirs`. Khi template có nhiều phiên bản, chọn `--template ID@VERSION`.

`paths.runsDir` mặc định là `data/runs` bên cạnh config. Mỗi run có `run.json`, `source.json`, snapshot template và thư mục `generation` chứa `plan.json`, `script.md`, `metadata.json` khi hoàn tất. Manifest ghi số ký tự/byte đã gửi và số ký tự nguồn được lược để giữ ngân sách prompt. Khi trạng thái là `dispatch_unknown`, chỉ dùng `resume --resend-unknown` sau khi quyết định gửi một lần mới.

## Chọn gateway

```yaml
schemaVersion: 1
ai:
  active: wrapper
  profiles:
    wrapper:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: content-generation
      provider: codex
      tokenEnv: CONTENT_AI_TOKEN
      timeoutSeconds: 120
      stream: true
    legacy:
      transport: chat-completions
      baseUrl: http://127.0.0.1:8889/gateway
      model: codex
      tokenEnv: LEGACY_AI_TOKEN
      projectRef: content-generation
generation:
  maxPromptChars: 12000
  repairAttempts: 1
```

Đổi endpoint trong `baseUrl`. Đổi giao thức qua `ai.active`. Hai override hạ tầng là `CONTENTKIT_AI_BASE_URL` và `CONTENTKIT_AI_PROFILE`. Run giữ profile đã chọn và đọc token theo tên biến khi gửi. Có thể bật Firecrawl cho URL public bằng `source.firecrawl.tokenEnv`. Bộ đọc dùng HTML hoặc RSS khi Firecrawl gặp lỗi.

## Xuất video Slide

Cấu hình Python có VieNeu và ONNX Runtime, model và codec đã cài vào cache Hugging Face, FFmpeg/FFprobe và Chromium. Các phiên bản và model đã kiểm chứng được ghi trong [nghiệm thu M2](docs/m2-video.md). `generate` vẫn chỉ cần gateway.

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

```sh
contentkit run --config ./contentkit.yaml --template my-editorial --url https://example.com/
contentkit render --config ./contentkit.yaml --run-id RUN_ID --voice-ref 'Giọng mẫu.wav'
contentkit render --config ./contentkit.yaml --template my-editorial --plan ./plan.json
contentkit resume --config ./contentkit.yaml --run-id RUN_ID
```

Output mặc định nằm trong `paths.outputDir` (`exports`). Dùng `--output PATH.mp4` để chọn đích riêng. Manifest ghi kết quả video dưới `video`, gồm đường dẫn MP4, hash, thông số đã đo và các checkpoint WAV, timing, caption. `render --run-id` áp dụng cấu hình media hiện tại lên plan và template đã lưu. Đổi `render.background` hoặc `render.accent` để render lại với màu mới và dùng lại WAV, cue đã kiểm chứng. `resume` tiếp tục bằng cấu hình media cùng bản sao audio tham chiếu đã ghi cho lần chạy đó.

## Kiểm thử

`npm test` kiểm tra contract, timing, phục hồi và tranh chấp giữa các tiến trình. `npm run test:pack` dùng installer của tarball với npm cache mới. Bài kiểm thử chạy CLI ngoài repo, dùng package chỉ đọc và xác nhận chỉ gọi provider fixture một lần.

[Thiết kế](docs/portable-content-kit-design.md) · [Kế hoạch](docs/portable-content-kit-plan.md) · [Baseline M0](docs/m0-baseline.md) · [Nghiệm thu M2](docs/m2-video.md)
