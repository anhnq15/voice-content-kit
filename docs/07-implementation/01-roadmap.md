---
title: Kế hoạch Voice Content Kit
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# Kế hoạch Voice Content Kit

Voice Kit nhận nguồn, sinh kế hoạch nội dung và xuất video qua CLI hoặc Node API. Checkout hiện có luồng Slide, checkpoint, hỗ trợ URL và bộ xuất thử sang scheduler cũ. Thu thập theo lịch, dedup bền, handoff mới và cleanup nằm trong [đặc tả Voice Kit V1](../06-specs/01-voice-kit-v1.md). [Nghiệm thu Slide](07-milestones/03-m2-video.md) · [Tích hợp legacy](07-milestones/05-m4-legacy-integration.md)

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
| Chibi dẫn chuyện | [Slide](../01-setup/04-prepare-media.md#slide-có-chibi) và [HTML Tour](../01-setup/04-prepare-media.md#html-tour-có-chibi) đã có template. [Frame có chibi](05-tasks/04-V13.md) triển khai sau khi V11 đạt nghiệm thu renderer. |

Bản cài và media phụ thuộc vào runbook hiện có. Source, config, voice reference, model cache và artifact có vùng lưu riêng. Checkout hiện tại có baseline macOS và runbook Ubuntu; lấy số đo trên máy đích trước khi bật lịch tự động. [Cài Ubuntu](../01-setup/06-ubuntu-server.md) · [Vận hành 4 repo](../../../content-studio-ui/docs/06-specs/03-operations-v1.md) · [Kế hoạch task](../../../content-studio-ui/docs/07-implementation/03-task-plan.md)

## Profile Chibi dùng chung

Đề xuất tách nhân vật khỏi template để Slide và HTML Tour dùng chung một bộ ảnh. Mỗi profile có ID, 2 ảnh pose và tọa độ đầu ngón tay theo tỷ lệ khung ảnh. Khi tạo hoặc render run, chọn template cho bố cục và một profile cho nhân vật. Kit chốt ảnh và tọa độ vào snapshot để lần resume giữ đúng nhân vật.

Hiện có thể [đổi nhân vật theo pack](../01-setup/04-prepare-media.md#đổi-nhân-vật-chibi). [V13](05-tasks/04-V13.md) theo dõi riêng phần Chibi cho Frame sau V11.

## V19 · Kế hoạch tích hợp Studio ngày 22/12/2026

[Kiểm profile, xem trước nguồn và nghiên cứu tức thời](../07-implementation/05-tasks/05-V19.md) thuộc R2. Bản fd43bbf có trong gói đang chạy trên anhnq-sv. Studio báo cấu hình giọng và quyền chạy AI sẵn sàng.
