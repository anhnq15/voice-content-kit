---
title: Giới hạn Voice Content Kit
type: reference
audience: [dev, ops]
sources:
  - src/services/source.mjs
  - src/config/index.mjs
  - src/adapters/ai.mjs
  - src/contracts/config.v1.schema.json
last_verified: 2026-12-13
---

# Giới hạn Voice Content Kit

| Giới hạn | Giá trị hiện có | Phạm vi | Nguồn |
|---|---|---|---|
| File đầu vào | 240.000 byte | Đọc file nguồn. | [SourceService](../../src/services/source.mjs) |
| HTTP response và nguồn chuẩn hóa | 2.000.000 byte | Đọc HTML/RSS và kiểm size. | [SourceService](../../src/services/source.mjs) |
| URL HTTP | 4 redirect, tối đa 4 request đang chạy và 20 lượt đọc trong 10 giây | Cửa sổ tính trong một SourceService. DNS và redirect đều được kiểm. | [SourceService](../../src/services/source.mjs) |
| Prompt | Tối đa 12.000 ký tự mặc định | `generation.maxPromptChars` theo schema. | [Schema config](../../src/contracts/config.v1.schema.json) |
| Sửa plan | Mặc định 0, tối đa 2 | `generation.repairAttempts`. | [Config](../../src/config/index.mjs) · [Schema](../../src/contracts/config.v1.schema.json) |
| Timeout AI | 120 giây mặc định; giá trị cấu hình đến 3.600 giây | `timeoutSeconds` theo profile. | [Config](../../src/config/index.mjs) · [Schema](../../src/contracts/config.v1.schema.json) |
| Phản hồi AI | 12.000.000 byte trên wire và 2.000.000 byte text | Áp cho transport phía client. | [AI adapter](../../src/adapters/ai.mjs) |
