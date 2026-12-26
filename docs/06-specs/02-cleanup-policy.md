---
title: Dữ liệu render và dọn file trên Ubuntu
type: reference
audience: [dev]
sources:
  - src/services/cleanup.mjs
  - src/services/artifact-pin.mjs
last_verified: 2026-12-26
---

# Dữ liệu render và dọn file trên Ubuntu

Ghi chú này nối yêu cầu tiết kiệm SSD trên `anhnq-sv` với thiết kế chống trùng và cleanup của Content Studio. Nghiệm thu một clip có hình, giọng và phụ đề trên máy đích trước khi bật lịch render. [Cài Voice Kit trên Ubuntu](../01-setup/06-ubuntu-server.md)

## Dữ liệu hiện có

Kho media ghi checkpoint theo run và video xuất hoàn chỉnh dưới export root. Sau một render có thể còn hai bản MP4, một trong `data/runs/<runId>/media/render-*/` và một ở `exports/`. WAV có thể nằm trong `data/cache/voice/` và checkpoint của run. `cleanup` dọn các bản này sau khi kiểm receipt, `discard-video` xoá bản chưa bàn giao, và `cleanup-orphans` dọn run bỏ dở cùng cache WAV cũ. Kit không tự chạy các lệnh này theo lịch. [Cách dùng](../04-operations/03-cleanup-backup.md) · [Cleanup](../../src/services/cleanup.mjs)

## Chính sách giữ và dọn

| Dữ liệu | Cách giữ và dọn |
|---|---|
| MP4, sidecar và checkpoint | Giữ khi chờ duyệt, chờ upload hoặc có một đích `uncertain`. Chỉ xét xóa sau khi Publisher đã xác nhận tất cả đích hoặc nhận bản sao bền vững. |
| Input | Input do pipeline tạo thuộc run được xét dọn khi hết tham chiếu. Giữ file nguồn người dùng và input dùng chung. |
| Cache WAV và run mồ côi | Xét cache WAV sau 14 ngày và run mồ côi sau 7 ngày khi không còn lock, pin, claim hoặc job tham chiếu. |
| Phụ thuộc và credential | Giữ `install/`, `tools/`, `cache/huggingface/`, `gateway/`, template, config và giọng tham chiếu ngoài vùng cleanup. |

Studio ghi `cleanup_pending` từ receipt trước khi gọi dọn. Lệnh dọn theo nhật ký, chạy lại được khi bị ngắt và giữ bản ghi `cleaned`. Kiểm thao tác bằng dry-run và fixture sau restart trước khi bật timer hoặc tự xóa. Mốc cảnh báo đĩa đề xuất là dưới 20 GB trống. Giữ thêm khoảng trống theo số đo file tạm trên máy đích.

Trong **Video & duyệt**, người vận hành có thể xác nhận xóa bản video chưa bàn giao. Voice Kit đối chiếu ID và hai hash của artifact, giữ khóa preview rồi dọn bản xuất và checkpoint media theo nhật ký. Lịch sinh nội dung và lịch đăng dẫn về đề xuất dọn của từng lượt dựng. Khi video đã bàn giao, Studio chỉ dọn sau khi kiểm receipt cho tất cả handoff đã biết của artifact. Lịch sử lượt dựng và chống trùng vẫn được lưu.

## Xóa bản nháp trong Thùng rác

Studio kiểm bài ở trong Thùng rác và hết lượt đang dùng trước khi gọi Voice Kit. `purge-content --run-id ID --plan-sha256 HASH --dry-run --json` kiểm hash plan mà người dùng đã xem. Lệnh xác nhận dùng cùng ID và hash, lưu nhật ký rồi dọn snapshot, plan và media riêng của run. Chạy lại sau gián đoạn với cùng ID và hash. Lệnh giữ file nguồn người dùng, tài nguyên dùng chung và bản ghi chống trùng. Run từng có trạng thái dựng hoặc artifact tiếp tục dùng quy trình dọn video theo bằng chứng của owner. [Phạm vi và ca nghiệm thu V17](../07-implementation/05-tasks/03-V17.md)

## Chống trùng

SQLite giữ `sourceKey`, mode, ngôn ngữ, run, artifact và trạng thái. Voice Kit giữ chỗ trước khi gọi AI. Retry tiếp tục run cũ khi còn checkpoint; trùng giữa các mode phụ thuộc cấu hình lịch. Lịch sử dedup vẫn được dùng sau khi dọn media. [Đặc tả Voice Kit](01-voice-kit-v1.md) · [Bàn giao legacy bằng fixture](../07-implementation/07-milestones/05-m4-legacy-integration.md)
