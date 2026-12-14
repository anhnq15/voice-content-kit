---
title: M3 · Cài từ hai artifact phát hành
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# M3 · Cài từ hai artifact phát hành

Bản 0.1.0 được lắp từ `voice-content-kit-0.1.0.tgz` và `ai-cli-wrapper-kit-0.1.0.tar.gz`. Script phát hành dùng `npm pack` và `kit.sh build`, kiểm tra wrapper vẫn dùng đúng `uv.lock` của baseline rồi ghi `SHA256SUMS`. Archive Node mang lockfile cài đặt, toàn bộ schema, template và asset mẫu, helper Python, recipe cài media và entry point Remotion. Font và compositor theo nền tảng được cài từ các dependency trong lockfile.

| Bài kiểm tra | Bằng chứng |
|---|---|
| Smoke bản cài Node | `npm test` qua 30 bài. `npm run test:pack` cài với npm cache riêng, xác nhận Remotion nạp `ws` 8.23.1, bundle renderer, dùng CLI trên package chỉ đọc và kiểm tra template starter vẫn sửa được. `resume` giữ một lần gọi provider fixture. |
| Cùng máy | Cài cả hai archive ở thư mục tạm ngoài checkout với cache npm và uv mới trên macOS arm64. Node 22.23.4, Python wrapper 3.13.5, uv 0.8.0. `doctor` đạt cả ba check bắt buộc. `generate` từ URL `https://example.com/` lưu đúng URL cuối. Workspace fixture chạy cả JSON và SSE. |
| Tách máy | Dùng container Linux arm64 riêng cho Node 24.22.1, wrapper Python 3.12 và nginx 1.31.4. Mạng riêng chỉ mở cho các container thử. Client với filesystem chỉ đọc và thư mục dữ liệu riêng, không có binary provider hay media, gọi thành công qua TLS CA thử và prefix `/gateway`. Stub Codex trên gateway xác nhận workspace và model `fixture-slide`. |
| Contract qua mạng | `doctor` xác nhận quyền với workspace `m3`. Các ca xác thực, quyền workspace và schema lần lượt trả HTTP 401, 403 và 422. Hết slot trả 429 ở JSON và SSE `busy`. Timeout trả 504 ở JSON và SSE `timeout`. Thử nghiệm đặt giới hạn provider 3 giây, proxy chờ 8 giây và client chờ tối đa 10 giây. |
| Media | Chuẩn bị venv Python 3.12.11 mới, cài VieNeu 3.2.3 và ONNX Runtime 1.24.4, tải lại model/codec vào cache riêng và tải mới Chrome Headless Shell 154.0.8037.57. FFmpeg/FFprobe 8.1.1 từ host. Khi render chỉ giữ mạng loopback cho browser. |
| Kết quả render từ tarball | MP4 có H.264 1080×1920 ở 30 fps, 371 frame và AAC 48 kHz. FFprobe đo hình 12,366667 giây và tiếng 12,366 giây. Hai ảnh cùng basename cho pixel RGB `[22,51,83]` và `[254,0,0]` tại giây thứ 4. `resume` giữ nguyên SHA-256 của MP4. |

Cache Python riêng được bổ sung wheel PyPI đã tải trước vì lượt tải trực tiếp chậm. Installer từ tarball chạy với cache đó và snapshot model đã tải vào cache riêng.

Nghiệm thu hai topology dùng provider fixture với bearer key sinh riêng. Linux arm64 được kiểm tra ở vai trò client sinh nội dung và gateway trong container. Media được kiểm tra trên macOS arm64. Linux x86_64, WSL2 và provider thật qua tuyến TLS thuộc các môi trường chưa nghiệm thu trong M3.

## Tái hiện

1. Chạy `bash scripts/build-release.sh ../ai-cli-wrapper ./dist`. Kiểm checksum và theo [hướng dẫn cài](../../01-setup/05-install-release.md) để tách prefix cài đặt khỏi thư mục dữ liệu.
2. Dùng Python từ wrapper đã cài để chạy `scripts/check-m1-wrapper.py --cli /path/to/contentkit-install/bin/contentkit --url https://example.com/`. Lệnh dùng wrapper thật với provider fixture và cổng loopback tạm.
3. Để kiểm thử proxy, đặt `CONTENT_AI_TOKEN` bằng một key thử ở mỗi tiến trình fixture và chạy các lệnh dưới. Dùng Python của wrapper trên máy gateway. Cấu hình proxy và CA nội bộ theo hướng dẫn cài, sau đó chạy lệnh Node trên máy video. Tạo thư mục dữ liệu mới cho mỗi lần thử vì `init` tránh ghi đè.
4. Chuẩn bị media trên máy video, ngắt mạng ngoài và giữ loopback. Từ CLI đã cài, render `examples/plan.json` của template đi kèm rồi lưu kết quả `ffprobe`. Có thể dùng một bản sao template chứa `domain-card.png` với nội dung màu khác để kiểm tra ảnh của hai run tại frame scene ảnh.

```sh
/path/to/wrapper/.venv/bin/python scripts/serve-m3-gateway-fixture.py fixtures/m0/slide/plan.json
```

```sh
NODE_EXTRA_CA_CERTS=/path/to/test-ca.pem node scripts/check-m3-client.mjs \
  /path/to/contentkit-install/bin/contentkit https://gateway.example.internal/gateway \
  ./m3-data
```
