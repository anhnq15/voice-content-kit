---
title: Trạng thái triển khai Voice Content Kit
type: reference
audience: [dev]
sources:
  - tests/v01-cli-contract.test.mjs
  - tests/v02-ai-reconcile.test.mjs
  - tests/v03-collect.test.mjs
  - tests/v04-dedup-history.test.mjs
  - tests/v05-render-artifact.test.mjs
  - tests/v06-cleanup.test.mjs
  - tests/v08-github-trending.test.mjs
  - tests/v09-news-collectors.test.mjs
  - tests/v10-html-tour.test.mjs
  - tests/v11-frame-renderer.test.mjs
  - tests/v12-ads-renderer.test.mjs
  - tests/v13-frame-chibi.test.mjs
  - tests/v07-chromium-reader.test.mjs
last_verified: 2026-12-14
---

# Trạng thái triển khai Voice Content Kit

Ảnh chụp các mốc portable kit ngày 2026-12-13. Phần chibi cập nhật ngày 2026-12-14. Lộ trình tích hợp Content Studio có tiêu chí riêng.

| Mốc hoặc năng lực | Trạng thái | Bằng chứng và phạm vi |
|---|---|---|
| M0: baseline | Đã ghi bằng chứng | [Snapshot, contract và fixture](07-milestones/01-m0-baseline.md). |
| M1: nội dung | Đã kiểm core | [Nghiệm thu M1](07-milestones/02-m1-core.md) ghi schema, Gateway và CLI. |
| M2: Slide | Đã kiểm render headless | [Nghiệm thu M2](07-milestones/03-m2-video.md) ghi tiếng Việt, timing và MP4. |
| M3: gói phát hành | Đã thử bản đóng gói | [Nghiệm thu M3](07-milestones/04-m3-release.md) và [OrbStack ARM64](07-milestones/06-ubuntu-arm64-acceptance.md) ghi môi trường kiểm. |
| M4: tích hợp legacy | Đạt ở fixture theo phạm vi đã ghi | [Nghiệm thu M4](07-milestones/05-m4-legacy-integration.md) ghi bridge, export và các mục rollout còn mở. |
| Content Studio V1 | Kế hoạch | [Đặc tả V1](../06-specs/01-voice-kit-v1.md) và [lộ trình](01-roadmap.md) quy định collect, dedup, failover, receipt và cleanup. |
| Chibi cho Slide và HTML Tour | Đã kiểm trong checkout | macOS, 90 bài kiểm thử và cài thử tarball. MP4 dọc có giọng VieNeu, khung nhấn đổi theo lời đọc. [Cách sinh nội dung Slide](../01-setup/04-prepare-media.md#slide-có-chibi) · [Cách sinh nội dung HTML Tour](../01-setup/04-prepare-media.md#html-tour-có-chibi) |
| Chibi cho Frame | Đã kiểm trong checkout và tarball | macOS, 108 bài kiểm thử và smoke tarball (`113 files`). Hỗ trợ mẫu 3 nhịp và A/B 3 pose đồng bộ theo cue lời đọc. [Cách sinh nội dung Frame có chibi](../01-setup/04-prepare-media.md#frame-có-chibi) |

Khi cập nhật trạng thái, dẫn tới ca nghiệm thu, môi trường chạy và merge SHA tương ứng.

## Nhật ký task

| `taskId` | Trạng thái | Spec SHA | Merge SHA | Môi trường kiểm | Bằng chứng |
|---|---|---|---|---|---|
| [`V01`](06-archive/01-V01.md) | đã nghiệm thu | `2d53471` | `5bda30e` | macOS, Node v25.9.0 (`npm test`) | 40/40 pass (`V01-A01`–`V01-A04` + hồi quy), [tests/v01-cli-contract.test.mjs](../../tests/v01-cli-contract.test.mjs) |
| [`V02`](06-archive/02-V02.md) | đã nghiệm thu | `2d53471` | `f45b55b` | macOS, Node v25.9.0 (`npm test`) | 52/52 pass (`V02-A01`–`V02-A05` / `VCK-A03` + hồi quy), [tests/v02-ai-reconcile.test.mjs](../../tests/v02-ai-reconcile.test.mjs) |
| [`V03`](06-archive/03-V03.md) | đã nghiệm thu | `2d53471` | `0d48188` | macOS, Node v25.9.0 (`npm test`) | 46/46 pass (`V03-A01`–`V03-A05` / `VCK-A01` HTTP/RSS), [tests/v03-collect.test.mjs](../../tests/v03-collect.test.mjs) |
| [`V04`](06-archive/04-V04.md) | đã nghiệm thu | `2d53471` | `f082f73` | macOS, Node v25.9.0 (`npm test`) | 60/60 pass (`V04-A01`–`V04-A05` / `VCK-A02` + hồi quy), [tests/v04-dedup-history.test.mjs](../../tests/v04-dedup-history.test.mjs) |
| [`V05`](06-archive/05-V05.md) | đã nghiệm thu | `2d53471` | `eaf04f7` | macOS, Node v25.9.0 (`npm test`, Remotion + `ffmpeg`/`ffprobe` + `flock`) | 77/77 pass (`V05-A01`–`V05-A05` / `VCK-A04` + hồi quy), [tests/v05-render-artifact.test.mjs](../../tests/v05-render-artifact.test.mjs) |
| [`V06`](06-archive/06-V06.md) | đã nghiệm thu | `2d53471` | `6c61ec5` | macOS, Node v25.9.0 (`npm test`) | 83/83 pass (`V06-A01`–`V06-A05` / `VCK-A05` + hồi quy), [tests/v06-cleanup.test.mjs](../../tests/v06-cleanup.test.mjs) |
| [`V08`](06-archive/07-V08.md) | đã nghiệm thu | `2d53471` | `7fedddc` | macOS, Node v25.9.0 (`npm test`) | 65/65 pass (`V08-A01`–`V08-A04` + hồi quy), [tests/v08-github-trending.test.mjs](../../tests/v08-github-trending.test.mjs) |
| [`V09`](06-archive/08-V09.md) | đã nghiệm thu | `2d53471` | `4c79cb1` | macOS, Node v25.9.0 (`npm test`) | 71/71 pass (`V09-A01`–`V09-A04` + hồi quy), [tests/v09-news-collectors.test.mjs](../../tests/v09-news-collectors.test.mjs) |
| [`V10`](06-archive/09-V10.md) | đã nghiệm thu | `2d53471` | `6e66b94` | macOS, `npm test` và `npm run test:pack`, review độc lập APPROVE | 86/86 pass. `V10-A01`–`V10-A04` kiểm camera legacy `87f26b2`, media offline, asset thiếu và hủy/resume với Chromium thật. Tarball chỉ đọc bundle được cả Slide và Tour. [Ca nghiệm thu](../../tests/v10-html-tour.test.mjs) · [Hướng dẫn Tour](../01-setup/04-prepare-media.md#render-html-tour-từ-snapshot) |
| [`V12`](06-archive/11-V12.md) | đã nghiệm thu | `2d53471` | `407f877` | macOS, Node v25.9.0, `npm test` và `npm run test:pack`, review độc lập APPROVE | 95/95 pass và smoke tarball đạt. `V12-A01`–`V12-A04` kiểm render Ads offline, profile `ads-default`, bố cục, preflight và hủy/resume. [Ca nghiệm thu](../../tests/v12-ads-renderer.test.mjs) · [Hướng dẫn Ads](../01-setup/04-prepare-media.md#render-ads-và-profile-ads-default) |
| [`V11`](06-archive/12-V11.md) | đã nghiệm thu | `2d53471` | `31fd60f` | macOS, Node v25.9.0, `npm test` và `npm run test:pack`, review độc lập APPROVE | 102/102 pass và smoke tarball đạt (`voice-content-kit-0.1.0.tgz`, 107 files). `V11-A01`–`V11-A04` kiểm render Frame offline, phụ thuộc pack, ưu tiên asset theo `assetsDir`, trộn BGM/SFX, ghép outro khớp frame và hủy/resume. [Ca nghiệm thu](../../tests/v11-frame-renderer.test.mjs) · [Hướng dẫn Frame](../01-setup/04-prepare-media.md) |
| [`V13`](06-archive/13-V13.md) | đã nghiệm thu | `2d53471` | `d4dc1ec` | macOS, Node v25.9.0, `npm test` và `npm run test:pack`, review độc lập APPROVE | 108/108 pass và smoke tarball đạt (`voice-content-kit-0.1.0.tgz`, 113 files). `V13-A01`–`V13-A05` kiểm sinh nội dung và render Frame có chibi 3 nhịp/A-B 3 pose, đồng bộ pose/highlight <= 1 frame, preflight, đổi riêng palette và hồi quy Slide/HTML Tour/Frame thường. [Ca nghiệm thu](../../tests/v13-frame-chibi.test.mjs) · [Hướng dẫn Frame có chibi](../01-setup/04-prepare-media.md#frame-có-chibi) |
| [`V07`](06-archive/14-V07.md) | đã nghiệm thu trên môi trường thử | `ef7ac5c` | `c7a7a66` | macOS, Node v25.9.0 và Ubuntu 24.04 ARM64 thử nghiệm, Node v24.18.1 | 115 pass, một ca Linux skip trên macOS. Ubuntu chạy đủ 8/8 ca V07 với Chromium và Bubblewrap, gồm khóa S03, giới hạn trước DNS, fallback RSS và giữ nội dung Unicode. [Ca nghiệm thu](../../tests/v07-chromium-reader.test.mjs) · [Cấu hình Reader](../01-setup/03-configure-gateway.md#đọc-trang-công-khai-cần-javascript) |
