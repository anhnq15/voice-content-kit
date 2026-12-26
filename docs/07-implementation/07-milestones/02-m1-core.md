---
title: M1 · Core sinh nội dung
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# M1 · Core sinh nội dung

CLI chạy với template tích hợp hoặc template do người dùng tạo. Cả hai transport dùng chung pipeline. Hai schema nội dung hỗ trợ trong M1 là `slide-plan/v1` và `content/v1`. [Cách cài và chạy CLI](../../../README.md)

| Gate | Kết quả |
|---|---|
| Contract và source | 22 bài kiểm thử qua. Các ca bao gồm file và template có tên Unicode, DNS hỗn hợp IP public/private, kiểm tra lại redirect, giới hạn request, fallback Firecrawl, kiểm tra symlink, wrapper JSON/SSE và chat-completions JSON/SSE. |
| Phục hồi | Ba ca mất kết nối trước `run.started`, sau `run.started` và sau khi nhận toàn bộ text nhưng thiếu `run.completed` đều lưu `dispatch_unknown`. Số lần gọi gateway vẫn là 1 sau `resume` thông thường và tăng lên 2 sau khi xác nhận gửi lại. |
| Cài thử | Tarball 27 file cài vào prefix tạm. Smoke gọi CLI từ thư mục ngoài repo qua `init`, `templates list/check`, `doctor`, `generate`, `status` và `resume`. |
| Wrapper và provider thật | Template khởi tạo chạy qua SSE của wrapper baseline với Codex trong workspace cô lập. CLI ghi plan đã validate sau 14,735 giây. Payload có 3.650 ký tự Unicode và 3.917 byte UTF-8. |
| URL công khai | `https://example.com/` chạy qua reader thật và wrapper baseline, với provider fixture trả plan M0. Manifest lưu URL cuối. Payload có 3.694 ký tự Unicode và 3.903 byte UTF-8. |

Lần chạy cục bộ dùng macOS arm64 và Node 25.9.0. Workflow CI lúc đó cấu hình Node 22 và 24, và đã được gỡ ở `f38408c`. Gate cài sạch video trên Linux x86_64, kết nối hai máy và kiểm tra runtime media thuộc M3.

## Tái hiện

```sh
npm ci
npm test
npm run test:pack
env PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=../ai-cli-wrapper/src \
  ../ai-cli-wrapper/.venv/bin/python scripts/check-m1-wrapper.py --url https://example.com/
```

Thay `--url` bằng `--live-binary /path/to/native/codex --auth /path/to/auth.json` để kiểm tra Codex thật với văn bản fixture công khai M0. Script khởi động wrapper trên cổng loopback động, tạo workspace và token tạm, dùng credential trong home tạm của provider rồi dọn sau khi kiểm tra.
