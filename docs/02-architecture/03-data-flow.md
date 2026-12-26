---
title: Luồng nguồn, plan và MP4
type: explanation
audience: [dev]
sources:
  - src/app/cli.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
  - src/services/artifacts.mjs
  - src/services/source.mjs
  - src/adapters/ai.mjs
  - src/services/history-store.mjs
  - src/services/host-lock.mjs
  - src/services/cleanup.mjs
last_verified: 2026-12-26
---

# Luồng nguồn, plan và MP4

## Sinh plan

```mermaid
sequenceDiagram
  participant CLI as CLI
  participant Gen as Pipeline generate
  participant Source as SourceService
  participant Hist as Lịch sử SQLite
  participant GW as AI gateway
  participant Store as Artifact store
  CLI->>Gen: Request và template
  Gen->>Source: Đọc và chuẩn hóa nguồn
  Gen->>Hist: Giữ chỗ chống trùng
  Gen->>Store: Lưu bản chụp nguồn và pack
  Gen->>GW: Gửi prompt theo profile
  GW-->>Gen: JSON hoặc SSE
  Gen->>Store: Commit plan và metadata khi hợp lệ
```

| Bước | Dữ liệu | Trường hợp lỗi | Căn cứ |
|---|---|---|---|
| Đọc nguồn | Text, Markdown, file hoặc URL thành văn bản chuẩn hóa. | URL hoặc file ngoài phạm vi cho phép bị từ chối. | [SourceService](../../src/services/source.mjs) |
| Chống trùng | Khoá gồm nguồn, template, ngôn ngữ và lựa chọn Chibi. | Lượt trùng trả `skipped` và không gọi AI. | [History store](../../src/services/history-store.mjs) |
| Gọi AI | Prompt theo template và profile; xử lý JSON/SSE. | Mất phản hồi thì run chuyển sang `dispatch_unknown` và kit không chuyển profile. Lỗi đã xác nhận và nằm trong `ai.failoverAllowlist` thì kit thử profile tiếp theo. | [AI adapter](../../src/adapters/ai.mjs) · [Generate](../../src/pipeline/generate.mjs) |
| Lưu plan | `plan.json`, `script.md` và `metadata.json`. | Schema hoặc asset reference sai sẽ chặn commit plan. | [Artifact store](../../src/services/artifacts.mjs) |

## Dựng video

Slide, HTML Tour, Frame và Ads đi qua cùng các bước dưới đây, chỉ khác renderer.

```mermaid
sequenceDiagram
  participant CLI as CLI
  participant Video as Pipeline video
  participant Store as Artifact store
  participant Lock as Khoá máy dựng
  participant Media as Media services
  CLI->>Video: Run ID hoặc plan
  Video->>Store: Kiểm snapshot và checkpoint
  Video->>Lock: Lấy khoá
  Video->>Media: TTS, timeline, caption, render
  Media-->>Video: MP4 và kết quả đo
  Video->>Store: Lưu trạng thái, hash và manifest
  Video->>Lock: Nhả khoá
```

Pipeline đo timing từ WAV đã chuẩn hóa và chỉ dùng lại checkpoint khi dữ liệu còn khớp. Nếu render dở, manifest giữ thông tin resume. Khi media hợp lệ, MP4 được công bố vào output root. [Pipeline video](../../src/pipeline/video.mjs)

## Dọn sau khi bàn giao

1. Publisher phát hành receipt ghi trạng thái từng đích đăng.
2. `cleanup` kiểm receipt, ID artifact, hash và khoá đang giữ artifact.
3. Kit ghi nhật ký, xoá file thuộc run, rồi chuyển run sang `cleaned`.
4. Lịch sử chống trùng vẫn còn, nên nguồn cũ không bị dựng lại ngoài ý muốn.

Nếu bị ngắt ở bước 3, lần chạy sau đọc nhật ký và làm tiếp. [Cleanup](../../src/services/cleanup.mjs)

## Gom tín hiệu xu hướng

`contentkit trends collect` lấy tín hiệu về các chủ đề đang được quan tâm và ghi thành một gói bằng chứng theo `trend-evidence.v1`. Lệnh không gọi AI Gateway.

```sh
contentkit trends collect --config ./contentkit.yaml --trends-config ./trends.json \
  --performance ./performance.json --research-workspace ./research --json --request-id trends-2026-12-26
```

File `--trends-config` theo `trend-config.v1`. File này liệt kê quốc gia (`geo`), các mảng nội dung kèm từ khoá gốc và feed, cùng danh sách adapter được chạy. Khi bỏ cờ này, lệnh dùng `trends.geo` và `trends.adapters` trong `contentkit.yaml` và không có mảng nội dung nào, nên 3 adapter cần feed hoặc từ khoá gốc báo `source_not_configured`. File `--performance` theo `topic-performance.v1`. Thư mục `--research-workspace` phải có sẵn.

| Adapter | Lấy gì | `metric.name` |
|---|---|---|
| `google-trends-rss` | Từ khoá trong RSS xu hướng tìm kiếm của quốc gia `geo` | `approx_traffic` |
| `feed-cooccurrence` | Tin trong 72 giờ từ các feed của từng mảng, gộp tin có tiêu đề gần giống, tối đa 30 tin mỗi mảng | `feed_count` |
| `github-trending` | Repo trên trang GitHub Trending theo ngày và theo tuần, đọc bằng parser của collector `github-trending` | `stars` |
| `hackernews` | 30 bài đầu của Hacker News | `score` |
| `autocomplete` | Gợi ý tìm kiếm của Google cho tối đa 10 từ khoá gốc mỗi mảng | `rank` |
| `youtube-search` | Video đăng trong 7 ngày có nhiều lượt xem, tối đa 2 từ khoá gốc mỗi mảng để giữ quota | `view_count` |
| `own-performance` | Từng chủ đề trong file `--performance`, `title` là `topicKey` | `views` |

Adapter chỉ chạy khi có tên trong danh sách `adapters`. Vì vậy `--performance` chỉ có tác dụng khi danh sách có `own-performance`.

Gói bằng chứng nằm ở `data/trends/<evidenceId>/evidence.json`, trong đó `data` là thư mục cha của `paths.runsDir`. Khi có `--research-workspace`, lệnh chép thêm một bản vào `<workspace>/evidence/<evidenceId>.json`. Với `--json`, `data` gồm `evidenceId`, `evidencePath`, `workspaceEvidencePath`, `signalCounts` và `warnings`.

Một nguồn lỗi không làm lệnh thất bại. Lệnh ghi cảnh báo vào `warnings` với một trong 3 mã:

| Mã cảnh báo | Nghĩa | Cách xử lý |
|---|---|---|
| `source_unavailable` | Không đọc được nguồn do lỗi mạng, lỗi HTTP hoặc địa chỉ bị chặn. | Chạy lại sau với `--request-id` mới. Với feed, mở URL để kiểm. |
| `source_format_changed` | Nguồn trả nội dung không đúng dạng mà adapter đọc được. | Mở URL nguồn để so. Nếu nguồn đã đổi dạng thì phải sửa adapter. |
| `source_not_configured` | Thiếu feed, từ khoá gốc, `CONTENTKIT_YOUTUBE_API_KEY` hoặc file `--performance`. | Bổ sung phần còn thiếu, hoặc bỏ adapter khỏi danh sách. |

Khi không adapter nào trả tín hiệu, lệnh trả lỗi `trend_no_signals` và không ghi gói. Gọi lại cùng `--request-id` và cùng tham số sau một lần thành công thì lệnh trả gói cũ mà không gọi mạng. Feed và GitHub chỉ được đọc từ địa chỉ IP công khai, mỗi phản hồi tối đa 2 MB và 15 giây.

## Phân tích xu hướng

`contentkit trends analyze` biến một gói bằng chứng thành báo cáo xu hướng. Agent chạy trong workspace nghiên cứu trên máy Gateway, đọc skill `trend-research` và file `evidence/<evidenceId>.json`, rồi trả về một object JSON.

```sh
contentkit trends analyze --config ./research.yaml --evidence-id ev_... \
  --overrides ./overrides.json --previous-report latest \
  --research-workspace ./trend-research --json --request-id analyze-2026-12-26
```

1. Lệnh đọc gói bằng chứng tại `data/trends/<evidenceId>/evidence.json`. Có `--research-workspace` thì lệnh kiểm luôn bản chép của gói và skill trong workspace.
2. Lệnh dựng prompt ngắn hơn 12.000 ký tự. Prompt nêu tên skill, đường dẫn gói trong workspace, danh sách ghim và chặn, cùng `topicKey` và nhãn của báo cáo trước. Nội dung gói không nằm trong prompt. Khi danh sách quá dài, prompt bỏ bớt phần cuối, còn ghim và chặn vẫn được áp lại lên câu trả lời.
3. Lệnh gửi `POST /v1/runs` với `policy: "research"` và `output_schema`. Profile được chọn và chuyển dự phòng theo `ai.order`, `ai.strategy` và `ai.failoverAllowlist` như khi sinh nội dung. Profile `chat-completions` bị bỏ qua vì không có workspace. Mọi profile `ai-cli-wrapper` dùng cho lệnh này, kể cả profile dự phòng, phải trỏ tới workspace nghiên cứu. Khi có `--ai-account-policy`, tài khoản, provider, model và workspace lấy theo policy.
4. Lệnh cắt phần văn bản quá dài của agent, kiểm câu trả lời, áp ghim và chặn, rồi ghi `data/trends/reports/<trendReportId>.json`.

Báo cáo còn hiệu lực trong `trends.validityHours` giờ. `trends show` và `trends list` đọc các file trong `data/trends/reports/`.

Câu trả lời sai được tính như lỗi `invalid_plan`: nếu còn profile dự phòng thì lệnh chuyển sang profile đó, còn không thì trả `trend_report_invalid`. Gọi lại cùng `--request-id` sau một lỗi đã xác nhận sẽ mở lượt chạy mới. Lượt hết giờ hoặc không rõ kết quả thì được giữ nguyên theo cùng quy tắc với `generate`. Quy tắc này nằm ở [`src/services/attempts.mjs`](../../src/services/attempts.mjs).

Phần bị cắt gồm cảnh báo (tối đa 10, `code` 64 ký tự, `message` 300), góc khai thác (5 mục, mỗi mục 200), tiêu đề bằng chứng (300) và `source` (100). Khi có cắt, báo cáo thêm cảnh báo `report_text_truncated`.

Khi lượt `research` mất phản hồi, lệnh hỏi lại Gateway mỗi `trends.recoveryPollSeconds` giây tới khi lượt kết thúc hoặc quá `timeoutSeconds` của profile, rồi trả `reconcile_pending` nếu vẫn chưa rõ.

`latest` bỏ qua file báo cáo hỏng trong `data/trends/reports/`.

Gateway chỉ giữ câu trả lời của lượt `research`. Lượt đã hạ xuống `read_only` mà mất phản hồi thì không lấy lại được qua `GET /v1/attempts/{id}`.

## Dùng báo cáo khi cào và viết kịch bản

Báo cáo xu hướng được dùng ở hai chỗ, cả hai đều không gọi thêm AI. `collect` với `sortOrder: trend_score` chấm từng bài bằng từ khoá của các chủ đề rồi xếp trước khi cắt `--limit`. Phép chấm nằm ở [`src/services/trends/scoring.mjs`](../../src/services/trends/scoring.mjs). `run --trend-topic` thêm từ khoá và góc khai thác của một chủ đề vào prompt sinh kịch bản. Quy tắc đầy đủ nằm ở [đặc tả V22](../06-specs/01-voice-kit-v1.md#v22--xếp-hạng-bài-theo-xu-hướng).
