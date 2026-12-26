---
title: Kế hoạch Voice Content Kit
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-26
---

# Kế hoạch Voice Content Kit

Voice Kit nhận nguồn, sinh kế hoạch nội dung và xuất video qua CLI hoặc Node API. Các mốc trong trang này đã triển khai và nghiệm thu bằng fixture, gồm thu thập nguồn, chống trùng, bàn giao, cleanup và 4 renderer. [Đặc tả Voice Kit V1](../06-specs/01-voice-kit-v1.md) ghi hành vi cần giữ. [Trạng thái](02-status.md) ghi phần còn phải kiểm với tài khoản và máy thật. [Nghiệm thu Slide](07-milestones/03-m2-video.md) · [Tích hợp legacy](07-milestones/05-m4-legacy-integration.md)

## Bản đầu

- Voice Kit đọc file hoặc HTTP. Khi thiếu nội dung, dùng snippet RSS hoặc trả `needs_review`. Chromium và Firecrawl là lựa chọn có cấu hình riêng. Chromium chỉ bật sau bài kiểm cách ly mạng, profile và khóa chung.
- SQLite giữ dedup reservation trước AI. Mặc định phân biệt theo nguồn, template và ngôn ngữ, với policy theo workflow nếu muốn dedup xuyên template.
- Round-robin chọn provider cho lượt mới. Khi lượt trước chưa rõ kết quả, giữ `dispatch_unknown` và tra Gateway theo `attemptId` trước khi xử lý tiếp.
- Xuất Slide tiếng Việt, manifest và metadata V1. Duy trì giọng tham chiếu qua `narration-ref` và kiểm CPU trên Ubuntu. Template có thể thêm pack bằng renderer đã đăng ký.
- Cleanup kiểm receipt, artifact đang được giữ và quyền sở hữu input. Dọn lặp được sau gián đoạn và giữ dedup. Timer xét orphan đã xác minh.

## Thứ tự mở rộng

| Mốc | Điều kiện bàn giao |
|---|---|
| CLI và nguồn | Giữ tham số CLI cũ, bổ sung JSON V1, provenance và fixture HTTP/RSS. |
| Phục hồi và render | Chặn failover khi mất phản hồi chưa đối soát, kiểm 2 provider, áp khóa host, xuất MP4 và manifest nguyên tử. |
| Cleanup | Qua fixture receipt, gián đoạn giữa chừng, input dùng chung và artifact đang preview. Giữ chế độ dry-run cho mốc tích hợp đầu. |
| Collector và browser | Port GitHub Trending, `weekly`, `tech24` và `cve` bằng snapshot test. Sau đó mở Chromium tùy chọn khi đạt kiểm cách ly. |
| Renderer và pack | Port HTML Tour, Frame và Ads theo adapter riêng. Frame giữ asset phụ thuộc, BGM và outro. Ads dùng profile `ads-default`. Kiểm parity media theo fixture cho từng mode. |
| Chibi dẫn chuyện | [Slide](../01-setup/04-prepare-media.md#slide-có-chibi) và [HTML Tour](../01-setup/04-prepare-media.md#html-tour-có-chibi) đã có template. [Frame](../01-setup/04-prepare-media.md#frame-có-chibi) cũng đã có template, theo [hồ sơ V13](06-archive/13-V13.md). |

Bản cài và media phụ thuộc vào runbook hiện có. Source, config, voice reference, model cache và artifact có vùng lưu riêng. Checkout hiện tại có baseline macOS và runbook Ubuntu; lấy số đo trên máy đích trước khi bật lịch tự động. [Cài Ubuntu](../01-setup/06-ubuntu-server.md) · [Vận hành 4 repo](../../../content-studio-ui/docs/06-specs/03-operations-v1.md) · [Kế hoạch task](../../../content-studio-ui/docs/07-implementation/03-task-plan.md)

## Profile Chibi dùng chung

Đã triển khai. Danh mục nhân vật nằm ở [`templates/chibi-profiles.json`](../../templates/chibi-profiles.json) và `chibi-profiles.json` của project. Slide, HTML Tour và Frame nhận `--chibi-profile` khi template có Chibi. Kit chép ảnh vào snapshot của run để `resume` giữ đúng nhân vật. [Cách dùng](../01-setup/04-prepare-media.md#thư-viện-chibi-dùng-chung)

## V19 · Tích hợp Studio ngày 22/12/2026

[Kiểm profile, xem trước nguồn và nghiên cứu tức thời](../07-implementation/05-tasks/05-V19.md) thuộc R2. Bản fd43bbf có trong gói đang chạy trên anhnq-sv. Studio báo cấu hình giọng và quyền chạy AI sẵn sàng.
