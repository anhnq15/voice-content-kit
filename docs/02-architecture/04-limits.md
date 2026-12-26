---
title: Giới hạn Voice Content Kit
type: reference
audience: [dev, ops]
sources:
  - src/services/source.mjs
  - src/config/index.mjs
  - src/adapters/ai.mjs
  - src/pipeline/generate.mjs
  - src/services/host-lock.mjs
  - src/contracts/config.v1.schema.json
last_verified: 2026-12-26
---

# Giới hạn Voice Content Kit

| Giới hạn | Giá trị hiện có | Phạm vi | Nguồn |
|---|---|---|---|
| File đầu vào | 240.000 byte | Đọc file nguồn. | [SourceService](../../src/services/source.mjs) |
| HTTP response và nguồn chuẩn hóa | 2.000.000 byte | Đọc HTML/RSS và kiểm size. | [SourceService](../../src/services/source.mjs) |
| URL HTTP | 4 redirect, tối đa 4 request đang chạy và 20 lượt đọc trong 10 giây | Cửa sổ tính trong một SourceService. DNS và redirect đều được kiểm. | [SourceService](../../src/services/source.mjs) |
| Prompt | Tối đa 12.000 ký tự mặc định | `generation.maxPromptChars` theo schema. | [Schema config](../../src/contracts/config.v1.schema.json) |
| Sửa plan | Từ 0 đến 2 lần, tuỳ template | `generation.repairAttempts` và mức tối thiểu ở mục dưới. | [Pipeline generate](../../src/pipeline/generate.mjs) |
| Dựng video | 1 lượt trên mỗi máy | Lượt thứ 2 báo `lock_busy` ngay. | [Khoá máy dựng](../../src/services/host-lock.mjs) |
| Timeout AI | 120 giây mặc định; giá trị cấu hình đến 3.600 giây | `timeoutSeconds` theo profile. | [Config](../../src/config/index.mjs) · [Schema](../../src/contracts/config.v1.schema.json) |
| Phản hồi AI | 12.000.000 byte trên wire và 2.000.000 byte text | Áp cho transport phía client. | [AI adapter](../../src/adapters/ai.mjs) |

## Số lần sửa plan

Khi AI trả plan sai schema hoặc trang sai bố cục, kit gửi lại lỗi để AI sửa. `generation.repairAttempts` mặc định là 0, nhưng một số loại nội dung có mức tối thiểu. Kit dùng số lớn hơn giữa config và mức này, nên đặt 0 không tắt được các lượt gọi thêm.

| Loại nội dung | Số lần sửa tối thiểu |
|---|---|
| Template có `promptFormat: legacy-slides`, gồm `my-editorial` do `init` tạo | 1 |
| Bước sinh trang của HTML Tour do AI viết | 1 |
| Frame AI, tính riêng cho bước lập plan, duyệt câu chuyện và sinh HTML | 2 |
| Nguồn GitHub Trending | 2 |
| Loại khác | 0 |
