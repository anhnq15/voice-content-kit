---
title: Chẩn đoán Voice Content Kit
type: explanation
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/app/doctor.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
last_verified: 2026-12-13
---

# Chẩn đoán Voice Content Kit

```mermaid
flowchart TD
  Symptom["CLI lỗi hoặc chưa có MP4"] --> Local["Config, template hoặc media"]
  Symptom --> Source["Nguồn URL hoặc file"]
  Symptom --> Run["Gateway hoặc trạng thái run"]
```

| Nhóm | Phép kiểm đầu tiên |
|---|---|
| Config/template/media | Chạy `contentkit doctor --config ./contentkit.yaml`. Kết quả chia check bắt buộc và check tùy capability. Với source checkout thay `contentkit` bằng `node src/app/cli.mjs`. |
| Nguồn | Kiểm số cờ nguồn, đuôi file, input root hoặc URL công khai. [Tra thông báo](01-error-codes.md) |
| Gateway/run | Dùng `contentkit status --config ./contentkit.yaml --run-id RUN_ID`. Xem state, attempt và mã lỗi đã lưu trước khi quyết định gửi lại. |
