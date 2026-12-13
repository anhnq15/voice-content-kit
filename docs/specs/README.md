# Đặc tả Voice Content Kit

- [Voice Kit V1](voice-kit-v1.md) quy định Lazy Reader, dedup, AI failover, render và cleanup trong luồng Content Studio.
- [Cleanup](cleanup-policy.md) ghi dữ liệu nào cần giữ trên máy render và khi nào đủ điều kiện dọn.
- [Thiết kế portable kit](portable-kit-design.md) giữ ranh giới service, template và artifact của đợt tách trước.

Dùng [mẫu đặc tả task](../../../content-studio-ui/docs/specs/task-template.md) cho `docs/specs/tasks/<task-id>.md`. Tóm tắt tiến độ và bằng chứng ở [implementation/](../implementation/README.md).

## Đặc tả từng task (`V01`–`V12`)

- [V01](tasks/V01.md) — Hợp đồng CLI và tra cứu lần chạy
- [V02](tasks/V02.md) — Đối soát attempt AI trước khi chuyển provider
- [V03](tasks/V03.md) — Thu thập nguồn file, HTTP và RSS
- [V04](tasks/V04.md) — Giữ chỗ nguồn trong SQLite trước khi gọi AI
- [V05](tasks/V05.md) — Dựng Slide và công bố artifact V1
- [V06](tasks/V06.md) — Dọn artifact sau khi kiểm receipt bàn giao
- [V07](tasks/V07.md) — Reader Chromium tùy chọn cho bài công khai
- [V08](tasks/V08.md) — Thu thập GitHub Trending và README
- [V09](tasks/V09.md) — Collector weekly, tech24 và cve
- [V10](tasks/V10.md) — Renderer HTML Tour từ snapshot đóng gói
- [V11](tasks/V11.md) — Renderer Frame và quy tắc pack
- [V12](tasks/V12.md) — Renderer Ads và profile giọng mặc định
