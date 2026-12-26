---
title: Vận hành Voice Content Kit
type: reference
audience: [ops, dev]
sources:
  - scripts/deploy-studio-server.sh
  - src/app/cli.mjs
last_verified: 2026-12-26
---

# Vận hành Voice Content Kit

1. [Triển khai và quay lui trên máy Studio](01-deploy-rollback.md). Đưa commit mới của kit và Studio lên máy render, rồi khôi phục bản trước khi cần.
2. [Thu thập nguồn](02-collect-sources.md). Đọc URL, RSS, GitHub Trending và các collector tin tức thành snapshot.
3. [Dọn dữ liệu và sao lưu](03-cleanup-backup.md). Giải phóng ổ đĩa theo receipt và sao lưu dữ liệu không tạo lại được.
4. [Làm mới báo cáo xu hướng](04-trend-reports.md). Gom tín hiệu, phân tích bằng agent nghiên cứu và đọc báo cáo.

> TODO(docs): Repo chưa có cấu hình giám sát, ngưỡng cảnh báo và người trực. Cần người vận hành cung cấp.
