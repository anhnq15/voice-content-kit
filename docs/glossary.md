---
title: Thuật ngữ Voice Content Kit
type: reference
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/contracts/run.v1.schema.json
  - src/services/artifacts.mjs
  - src/services/template.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
last_verified: 2026-12-26
---

# Thuật ngữ Voice Content Kit

| Thuật ngữ | Nghĩa |
|---|---|
| `contentkit` | CLI tạo dự án, chọn template, thu thập nguồn, sinh nội dung, dựng video và dọn dữ liệu. |
| Template pack | Thư mục có `template.yaml`, prompt, plan ví dụ và assets tùy chọn. Kit giữ bản chụp pack trong mỗi run. |
| Run | Một lần thực hiện có ID. `run.json` giữ trạng thái và thông tin đầu ra. |
| Plan | JSON mô tả lời đọc, bố cục từng cảnh và metadata. Mỗi loại video có schema riêng: `slide-plan/v1`, `tour-plan/v1`, `frame-plan/v1` hoặc `ads-plan/v1`. |
| Snapshot | Bản chụp nguồn do `collect` lưu, hoặc bản chụp nguồn và template trong một run. Nội dung không đổi khi trang gốc thay đổi. |
| Checkpoint | File trung gian đã kiểm hash để `resume` có thể dùng lại. |
| `dispatch_unknown` | Kit chưa xác nhận được kết quả của lần gửi AI. Hành vi tiếp theo phụ thuộc số profile và trạng thái đã lưu. |
| Artifact | MP4 cùng metadata đăng bài và manifest có hash. ID artifact tính từ 2 hash. |
| Receipt | File JSON do Publisher phát hành, xác nhận trạng thái từng đích đăng. `cleanup` kiểm file này trước khi dọn. |
| Khoá máy dựng | Khoá chung cho kit và Studio, để mỗi máy chỉ dựng 1 video tại một thời điểm. |
| Export | MP4 được công bố trong output root. Kết quả đo và hash được ghi dưới `video` trong manifest run. |
| Gói bằng chứng | File `evidence.json` do `trends collect` ghi, chứa các tín hiệu về chủ đề đang được quan tâm. Mỗi tín hiệu có một `ref`. |
| Báo cáo xu hướng | File theo `trend-report.v1` do `trends analyze` ghi, xếp chủ đề theo mảng kèm điểm và bằng chứng. |
| `topicKey` | Khoá ổn định của một chủ đề qua các báo cáo, gồm mảng nội dung và tên rút gọn không dấu. Ghim và chặn dùng khoá này. |
| Workspace nghiên cứu | Workspace trên Gateway bật `allow_research`, chỉ chứa skill `trend-research` và gói bằng chứng. |
