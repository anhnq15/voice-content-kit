---
title: Tính năng Voice Content Kit
type: reference
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/app/index.mjs
  - src/config/index.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
  - src/services/media/render.mjs
last_verified: 2026-12-26
---

# Tính năng Voice Content Kit

Kit có 29 lệnh. Chạy `contentkit --help` để xem đủ tham số của từng lệnh. Mọi lệnh nhận `--json` để trả một đối tượng JSON trên stdout, dùng khi chương trình khác gọi kit. [`tests/docs-reference.test.mjs`](../../tests/docs-reference.test.mjs) so danh sách dưới đây với `src/app/cli.mjs`.

## Chuẩn bị và kiểm tra

| Lệnh | Việc thực hiện |
|---|---|
| `contentkit init` | Tạo `contentkit.yaml`, thư mục `inputs` và template `my-editorial` để sửa. |
| `contentkit doctor` | Kiểm thư mục run, template, Gateway và công cụ media trên máy hiện tại. |
| `contentkit templates` | `list` liệt kê template, `check` kiểm một pack, `preview` trả trang HTML xem thử của pack trong thư viện Frame. |
| `contentkit chibi` | `list` liệt kê nhân vật Chibi dùng chung, `check` kiểm một hồ sơ nhân vật. |
| `contentkit ai-profiles` | Liệt kê profile Gateway và cho biết kit có nhận lựa chọn tài khoản AI từ Studio hay không. |

## Nguồn và nội dung

| Lệnh | Việc thực hiện |
|---|---|
| `contentkit collect` | Đọc file, URL, RSS hoặc chạy collector `github-trending`, `weekly`, `tech24`, `cve`, rồi lưu snapshot. `tech24` và `weekly` xếp được bài theo báo cáo xu hướng. Lệnh không gọi AI. [Cách thu thập nguồn](../04-operations/02-collect-sources.md) |
| `contentkit generate` | Sinh plan, kịch bản và metadata từ một nguồn hoặc một snapshot. |
| `contentkit run` | Sinh nội dung rồi dựng MP4 trong cùng một run. `--trend-topic` đưa từ khoá của một chủ đề xu hướng vào prompt. |
| `contentkit status` | Đọc trạng thái theo `--run-id` hoặc `--lookup-request-id`. |
| `contentkit resume` | Tiếp tục run từ checkpoint còn hợp lệ. |
| `contentkit history` | Tra lịch sử run và chống trùng. `history import` nhập lịch sử từ manifest. |
| `contentkit trends collect` | Gom tín hiệu xu hướng từ 7 nguồn thành một gói bằng chứng. Lệnh không gọi AI. [Cách gom tín hiệu](03-data-flow.md#gom-tín-hiệu-xu-hướng) |
| `contentkit trends analyze` | Gửi gói bằng chứng cho agent nghiên cứu qua AI Gateway, kiểm câu trả lời và ghi báo cáo xu hướng. [Cách phân tích](03-data-flow.md#phân-tích-xu-hướng) |
| `contentkit trends show` | Đọc một báo cáo xu hướng theo `--id` hoặc `--latest`. |
| `contentkit trends list` | Liệt kê các báo cáo xu hướng, mới nhất trước. |
| `contentkit trends install-skill` | Chép skill `trend-research` vào workspace nghiên cứu. |

## Giọng đọc và video

| Lệnh | Việc thực hiện |
|---|---|
| `contentkit render` | Dựng MP4 từ run đã sinh hoặc từ một plan có sẵn. |
| `contentkit prepare-voice` | Tạo WAV và phụ đề cho một run Slide mà chưa xuất MP4. |
| `contentkit preview-voice` | Kiểm hash rồi trả đường dẫn WAV đã chuẩn bị. |

## Lệnh dành cho Studio

| Lệnh | Việc thực hiện |
|---|---|
| `contentkit preview-source` | Đọc JSON từ stdin và trả tối đa 10 mục của một URL hoặc RSS để chọn. |
| `contentkit validate-profile` | Đọc JSON từ stdin và kiểm một lựa chọn giọng cùng tuyến AI. |
| `contentkit profile-save` | Lưu lựa chọn đã kiểm thành một phiên bản profile mới. |
| `contentkit inspect-content` | Trả nguồn đã chụp, plan và các thao tác mà run cho phép. |
| `contentkit revise-draft` | Tạo bản nháp Slide con từ plan đã chỉnh. Bản cha giữ nguyên. |
| `contentkit regenerate-draft` | Sinh lại bản nháp Slide con từ nguồn và template của bản cha. |

## Dọn dữ liệu

| Lệnh | Việc thực hiện |
|---|---|
| `contentkit cleanup` | Dọn MP4 và dữ liệu riêng của một run sau khi kiểm receipt bàn giao. `--orphans` chạy cùng việc với `cleanup-orphans`. |
| `contentkit cleanup-orphans` | Dọn run hỏng hoặc bỏ dở quá 7 ngày và cache WAV không dùng quá 14 ngày. |
| `contentkit discard-video` | Xoá một bản video chưa bàn giao, sau khi đối chiếu ID và 2 hash. |
| `contentkit purge-content` | Xoá nội dung của một bản nháp chưa từng dựng video. |

Các lệnh dọn, trừ `discard-video`, có `--dry-run` để xem trước. [Cách dọn và sao lưu](../04-operations/03-cleanup-backup.md)

## Loại video

| Loại | `renderer.composition` | Schema của plan | Template tiêu biểu |
|---|---|---|---|
| Slide | `editorial-slides` | `slide-plan/v1` | `editorial-vertical`, `slide-mixed-a`, `slide-algorithm`, `repo-card` |
| HTML Tour | `html-tour` | `tour-plan/v1` | `html-tour-generated`, `html-tour-chibi`, `repo-tour` |
| Frame | `frame` | `frame-plan/v1` | `frame-ai`, `frame-chibi`, `repo-frame` và 28 pack trong `templates/frame-library` |
| Ads | `ads-video` | `ads-plan/v1` | `ads-vertical` |

Phụ đề có 3 chế độ: `segment` theo đoạn, `word` theo từng từ bằng Whisper, và `disabled` để tắt. Giọng lấy từ profile trong config hoặc từ audio tham chiếu của lượt chạy.

## Node API

`createApp(config)` trong [`src/app/index.mjs`](../../src/app/index.mjs) cung cấp cùng các thao tác cho chương trình Node. Module này cũng xuất các adapter đọc cấu hình của Voice UI và scheduler cũ.
