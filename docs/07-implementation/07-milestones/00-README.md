---
title: Bằng chứng nghiệm thu Voice Content Kit
type: reference
audience: [dev]
sources:
  - docs/07-implementation/07-milestones/01-m0-baseline.md
  - docs/07-implementation/07-milestones/02-m1-core.md
  - docs/07-implementation/07-milestones/03-m2-video.md
  - docs/07-implementation/07-milestones/04-m3-release.md
  - docs/07-implementation/07-milestones/05-m4-legacy-integration.md
  - docs/07-implementation/07-milestones/06-ubuntu-arm64-acceptance.md
  - docs/07-implementation/07-milestones/07-ui-parity-anhnq-sv.md
last_verified: 2026-12-19
---

# Bằng chứng nghiệm thu Voice Content Kit

- [M0 · Baseline](01-m0-baseline.md) giữ snapshot nguồn, fixture và giới hạn tham chiếu.
- [M1 · Core](02-m1-core.md) ghi kết quả CLI và Gateway.
- [M2 · Media](03-m2-video.md) ghi TTS, caption và Slide headless.
- [M3 · Phát hành](04-m3-release.md) ghi gói cài và phép thử. [Ubuntu ARM64 trong OrbStack](06-ubuntu-arm64-acceptance.md) ghi lại ca trên máy ảo.
- [M4 · Tích hợp legacy](05-m4-legacy-integration.md) ghi fixture bridge và bàn giao scheduler.
- [So hình và vùng presenter trên `anhnq-sv`](07-ui-parity-anhnq-sv.md) ghi kết quả SSIM của Slide, HTML Tour, `repo-frame` và thư viện Frame trên máy render Ubuntu, cùng ba lỗi phụ thuộc máy đã sửa.

[Trạng thái](../02-status.md) tóm tắt phạm vi đã có bằng chứng theo từng mốc.

Lệnh trong các biên bản giữ nguyên như lúc nghiệm thu, khi `ai-cli-wrapper` nằm cạnh repo này. Khi chạy lại, thay `../ai-cli-wrapper` bằng đường dẫn wrapper trên máy. Lệnh build gói cần commit wrapper `14696b4`.
