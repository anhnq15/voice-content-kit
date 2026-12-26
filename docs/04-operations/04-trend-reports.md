---
title: Làm mới báo cáo xu hướng
type: how-to
audience: [ops, dev]
sources:
  - src/pipeline/trends-analyze.mjs
  - src/services/trends/report-store.mjs
  - src/services/trends/skill-install.mjs
last_verified: 2026-12-26
---

# Làm mới báo cáo xu hướng

Trang này chạy một lần làm mới bằng tay. Trước đó cần [tạo workspace nghiên cứu](../01-setup/03-configure-gateway.md#workspace-nghiên-cứu-cho-phân-tích-xu-hướng).

1. Gom tín hiệu và chép gói bằng chứng vào workspace. Ghi lại `data.evidenceId`.

```sh
contentkit trends collect --config ./research.yaml --trends-config ./trends.json \
  --research-workspace ./trend-research --json --request-id collect-2026-12-26
```

2. Phân tích gói đó.

```sh
contentkit trends analyze --config ./research.yaml --evidence-id ev_... \
  --previous-report latest --research-workspace ./trend-research --json --request-id analyze-2026-12-26
```

`--research-workspace` kiểm gói bằng chứng và skill trong workspace trước khi gọi Gateway. Lệnh có thể chờ tới hết `timeoutSeconds` của profile.

3. Đọc kết quả.

```sh
contentkit trends show --config ./research.yaml --latest --json
```

Nếu `analyze` trả `reconcile_pending`, Voice Kit chưa biết kết quả của lượt chạy. Đợi vài phút rồi chạy lại đúng lệnh cũ với cùng `--request-id`. Nếu lệnh trả `timeout` hoặc `dispatch_unknown`, chạy lại với `--request-id` mới sau khi xem trạng thái lượt chạy trên Gateway. Khi lượt đã hạ xuống `read_only` mà mất phản hồi, câu trả lời không lấy lại được. Nếu `researchMode` là `evidence_only`, agent chỉ phân tích gói bằng chứng. Khi `warnings` có `research_downgraded`, nguyên nhân là provider không tìm được web.

Gói bằng chứng và báo cáo nằm trong `data/trends/`. Sao lưu thư mục này cùng `data/` còn lại. Kit không tự xoá báo cáo cũ.

Lần thử với Gateway và provider thật chưa được thực hiện. Các bước trên mới được kiểm bằng Gateway giả.
