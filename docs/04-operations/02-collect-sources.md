---
title: Thu thập nguồn
type: how-to
audience: [ops, dev]
sources:
  - src/app/cli.mjs
  - src/services/source.mjs
  - src/services/collectors
  - src/services/history-store.mjs
last_verified: 2026-12-26
---

# Thu thập nguồn

`contentkit collect` đọc nguồn và lưu thành snapshot trong `data/snapshots`. Snapshot giữ văn bản, hash và nơi lấy, nên nội dung sinh ra sau đó không đổi theo trang gốc. Lệnh này không gọi AI.

## Đọc một nguồn

Chọn đúng 1 cờ nguồn cho mỗi lần chạy.

```sh
contentkit collect --config ./contentkit.yaml --file ./inputs/bai.md --json
contentkit collect --config ./contentkit.yaml --url https://example.com/ --json
contentkit collect --config ./contentkit.yaml --rss-url https://example.com/rss.xml --json
contentkit collect --config ./contentkit.yaml --rss-file ./inputs/feed.xml --json
```

Mỗi mục trong `data.items` có `snapshotId`, `sourceKey` và `state`. Khi `state` là `ready`, dùng snapshot để tạo video:

```sh
contentkit run --config ./contentkit.yaml --template my-editorial \
  --snapshot-id SNAPSHOT_ID --json
```

Khi `state` là `needs_review`, nguồn thiếu nội dung và kit không gửi cho AI. Lý do nằm ở `provenance.reasonCode`, ví dụ `insufficient_rss_snippet` là đoạn tóm tắt RSS quá ngắn. Chọn nguồn khác hoặc lưu bài thành file Markdown rồi dùng `--file`.

## GitHub Trending

```sh
contentkit collect --config ./contentkit.yaml --collector github-trending \
  --windows daily,weekly --limit 5 --json
```

Collector đọc trang Trending và README của từng repo. Mặc định, lệnh đọc 3 khoảng `daily`, `weekly`, `monthly` và trả tối đa 5 repo. Thêm `--only-new` cùng `--template ID` để bỏ qua repo đã được giữ chỗ cho template đó. Lỗi `collector_fetch_failed` nghĩa là mọi trang đều tải lỗi.

## Tin tức và lỗ hổng bảo mật

| Collector | Dùng để | Khoảng thời gian mặc định | Số mục mặc định |
|---|---|---|---|
| `weekly` | Gom tin theo tuần và nhóm chủ đề. | 7 ngày | 12 |
| `tech24` | Lấy tin công nghệ mới. | 24 giờ | 20 |
| `cve` | Lấy thông tin lỗ hổng CVE, bỏ phần hướng dẫn khai thác. | 24 giờ | 20 |

Các collector này chỉ đọc feed được khai báo. Ghi feed trong một file YAML hoặc JSON. Mỗi feed có đúng một trong hai khoá `url` hoặc `file`, và file phải nằm trong `paths.inputDirs`.

```yaml
collector: tech24
feeds:
  - id: mau
    publisher: Nguồn mẫu
    file: inputs/feed.xml
```

```sh
contentkit collect --config ./contentkit.yaml --collector tech24 \
  --collector-config ./tech24.yaml --json
```

Với `weekly`, thêm `--period 2026-W50` và `--topic-group ai`. Dùng `--window-hours`, hoặc `--window-start` cùng `--window-end`, để đổi khoảng thời gian. `--now` đặt mốc hiện tại khi cần chạy lại cho một thời điểm cũ.

## Xếp theo xu hướng

`tech24` và `weekly` đưa được bài khớp chủ đề đang được quan tâm lên đầu. Cần có sẵn [báo cáo xu hướng](04-trend-reports.md).

```sh
contentkit collect --config ./contentkit.yaml --collector tech24 \
  --collector-config ./tech24.yaml --sort-order trend_score \
  --trend-report latest --only-new --template my-editorial --json
```

`--only-new` bỏ qua bài đã được giữ chỗ cho template đó và lấy bài kế tiếp. Với `tech24` và `weekly`, cờ này bắt buộc kèm `--template`. Collector `cve` không áp dụng cờ này. Bản tin `weekly` được giữ chỗ theo `weekly:<period>:<group>`, nên `--only-new` ở đó chỉ bỏ qua bài đã dùng bởi lượt `url` hoặc `tech24`. Dựng video theo một chủ đề thì thêm `--trend-report latest --trend-topic ai/open-model` vào lệnh `run`. Khi `data.warnings` có `trend_report_stale`, lượt cào đã xếp theo ngày đăng, nên hãy làm mới báo cáo.

## Chống trùng

Trước khi gọi AI, `generate` và `run` giữ chỗ nguồn trong `data/state/history.db`. Mặc định, kit coi là trùng khi cùng nguồn, template, ngôn ngữ và lựa chọn bật tắt Chibi. Lượt trùng trả trạng thái `skipped` kèm run đang giữ chỗ. Ba cờ sau đổi cách xét:

- `--dedup-policy source_only` chỉ xét nguồn, nên đổi template vẫn bị coi là trùng.
- `--workflow-scope TÊN` tách phạm vi chống trùng cho từng lịch.
- `--rerender --rerender-reason 'Lý do'` cho phép tạo lại có chủ đích và giữ liên kết tới bản trước.

Tra lịch sử bằng `contentkit history --config ./contentkit.yaml --limit 20 --json`.
