# Trạng thái triển khai Voice Content Kit

Ảnh chụp ngày 2026-12-13. Các mốc portable kit mô tả kết quả đã ghi trong repo. Lộ trình tích hợp Content Studio có tiêu chí riêng.

| Mốc hoặc năng lực | Trạng thái | Bằng chứng và phạm vi |
|---|---|---|
| M0: baseline | Đã ghi bằng chứng | [Snapshot, contract và fixture](milestones/m0-baseline.md). |
| M1: nội dung | Đã kiểm core | [Nghiệm thu M1](milestones/m1-core.md) ghi schema, Gateway và CLI. |
| M2: Slide | Đã kiểm render headless | [Nghiệm thu M2](milestones/m2-video.md) ghi tiếng Việt, timing và MP4. |
| M3: gói phát hành | Đã thử bản đóng gói | [Nghiệm thu M3](milestones/m3-release.md) và [OrbStack ARM64](milestones/ubuntu-arm64-acceptance.md) ghi môi trường kiểm. |
| M4: tích hợp legacy | Đạt ở fixture theo phạm vi đã ghi | [Nghiệm thu M4](milestones/m4-legacy-integration.md) ghi bridge, export và các mục rollout còn mở. |
| Content Studio V1 | Kế hoạch | [Đặc tả V1](../specs/voice-kit-v1.md) và [lộ trình](roadmap.md) quy định collect, dedup, failover, receipt và cleanup. |

Khi cập nhật trạng thái, dẫn tới ca nghiệm thu, môi trường chạy và merge SHA tương ứng.

## Nhật ký task

| `taskId` | Trạng thái | Spec SHA | Merge SHA | Môi trường kiểm | Bằng chứng |
|---|---|---|---|---|---|
| `V01` | đã nghiệm thu | `2d53471` | `5bda30e` | macOS, Node v25.9.0 (`npm test`) | 40/40 pass (`V01-A01`–`V01-A04` + hồi quy), [tests/v01-cli-contract.test.mjs](../../tests/v01-cli-contract.test.mjs) |
| `V02` | đã nghiệm thu | `2d53471` | `f45b55b` | macOS, Node v25.9.0 (`npm test`) | 52/52 pass (`V02-A01`–`V02-A05` / `VCK-A03` + hồi quy), [tests/v02-ai-reconcile.test.mjs](../../tests/v02-ai-reconcile.test.mjs) |
| `V03` | đã nghiệm thu | `2d53471` | `0d48188` | macOS, Node v25.9.0 (`npm test`) | 46/46 pass (`V03-A01`–`V03-A05` / `VCK-A01` HTTP/RSS), [tests/v03-collect.test.mjs](../../tests/v03-collect.test.mjs) |
| `V04` | đã nghiệm thu | `2d53471` | `f082f73` | macOS, Node v25.9.0 (`npm test`) | 60/60 pass (`V04-A01`–`V04-A05` / `VCK-A02` + hồi quy), [tests/v04-dedup-history.test.mjs](../../tests/v04-dedup-history.test.mjs) |
| `V05` | đã nghiệm thu | `2d53471` | `eaf04f7` | macOS, Node v25.9.0 (`npm test`, Remotion + `ffmpeg`/`ffprobe` + `flock`) | 77/77 pass (`V05-A01`–`V05-A05` / `VCK-A04` + hồi quy), [tests/v05-render-artifact.test.mjs](../../tests/v05-render-artifact.test.mjs) |
| `V06` | đã nghiệm thu | `2d53471` | `6c61ec5` | macOS, Node v25.9.0 (`npm test`) | 83/83 pass (`V06-A01`–`V06-A05` / `VCK-A05` + hồi quy), [tests/v06-cleanup.test.mjs](../../tests/v06-cleanup.test.mjs) |
| `V08` | đã nghiệm thu | `2d53471` | `7fedddc` | macOS, Node v25.9.0 (`npm test`) | 65/65 pass (`V08-A01`–`V08-A04` + hồi quy), [tests/v08-github-trending.test.mjs](../../tests/v08-github-trending.test.mjs) |
| `V09` | đã nghiệm thu | `2d53471` | `4c79cb1` | macOS, Node v25.9.0 (`npm test`) | 71/71 pass (`V09-A01`–`V09-A04` + hồi quy), [tests/v09-news-collectors.test.mjs](../../tests/v09-news-collectors.test.mjs) |
| `V10` | đã nghiệm thu | `2d53471` | `6e66b94` | macOS, `npm test` và `npm run test:pack`, review độc lập APPROVE | 86/86 pass. `V10-A01`–`V10-A04` kiểm camera legacy `87f26b2`, media offline, asset thiếu và hủy/resume với Chromium thật. Tarball chỉ đọc bundle được cả Slide và Tour. [Ca nghiệm thu](../../tests/v10-html-tour.test.mjs) · [Hướng dẫn Tour](../01-setup/prepare-media.md#render-html-tour-từ-snapshot) |
