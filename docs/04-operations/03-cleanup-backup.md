---
title: Dọn dữ liệu và sao lưu
type: how-to
audience: [ops]
sources:
  - src/app/cli.mjs
  - src/services/cleanup.mjs
  - src/services/history-store.mjs
  - src/services/studio-profiles.mjs
  - src/config/index.mjs
last_verified: 2026-12-26
---

# Dọn dữ liệu và sao lưu

Kit không tự dọn theo lịch. Người vận hành hoặc Studio gọi các lệnh dưới đây. [Chính sách cleanup](../06-specs/02-cleanup-policy.md) ghi loại dữ liệu nào được giữ.

## Chọn lệnh dọn

| Tình huống | Lệnh |
|---|---|
| Video đã bàn giao và có receipt | `cleanup` |
| Run hỏng, bỏ dở và cache WAV cũ | `cleanup-orphans` |
| Video chưa bàn giao mà không cần giữ | `discard-video` |
| Bản nháp chưa từng dựng video | `purge-content` |

## Dọn video đã bàn giao

Receipt là file JSON do Publisher phát hành để xác nhận từng đích đăng. File phải nằm trong `paths.receiptsDir`, mặc định là `data/receipts`.

1. Xem trước. Lệnh này không xoá file.

   ```sh
   contentkit cleanup --config ./contentkit.yaml --run-id RUN_ID \
     --receipt ./data/receipts/RECEIPT.json --dry-run --json
   ```

2. Đối chiếu danh sách file, rồi chạy lại lệnh và bỏ `--dry-run`.

Nếu lệnh bị ngắt giữa chừng, chạy lại với cùng receipt. Kit đọc nhật ký dọn và làm tiếp. Lịch sử chống trùng vẫn được giữ sau khi dọn.

## Dọn run bỏ dở và cache

```sh
contentkit cleanup-orphans --config ./contentkit.yaml --dry-run --json
contentkit cleanup-orphans --config ./contentkit.yaml --json
```

Trong kết quả, `toDelete` là phần sẽ xoá, `kept` là phần được giữ kèm lý do. `triage` là phần cần người xem, chẳng hạn run còn `dispatch_unknown` hoặc video chưa có receipt. Thời hạn mặc định là 7 ngày với run và 14 ngày với cache WAV. Đổi thời hạn bằng `cleanup.orphanDays` và `cleanup.wavCacheDays`.

## Xoá bản chưa bàn giao

`discard-video` không có bước xem trước. Lấy ID và 2 hash từ manifest của artifact.

```sh
contentkit discard-video --config ./contentkit.yaml --run-id RUN_ID \
  --artifact-id sha256:HASH --video-sha256 HASH_MP4 --metadata-sha256 HASH_METADATA --json
contentkit purge-content --config ./contentkit.yaml --run-id RUN_ID \
  --plan-sha256 HASH_PLAN --dry-run --json
```

`planSha256` có trong kết quả của `contentkit inspect-content`.

## Sao lưu

Kit chưa có lệnh sao lưu. Dừng các lượt chạy trước khi chép để dữ liệu khớp nhau.

| Dữ liệu | Vị trí mặc định | Mất thì ảnh hưởng gì |
|---|---|---|
| Lịch sử và chống trùng | `data/state/history.db` | Nguồn cũ có thể bị dựng lại. |
| Nhật ký dọn | `data/state/cleanup` | Không làm tiếp được lượt dọn dở. |
| Run và checkpoint | `data/runs` | Không `resume` hoặc dựng lại được. |
| Snapshot nguồn | `data/snapshots` | Không dùng lại được `--snapshot-id`. |
| Receipt | `data/receipts` | Không dọn được video đã bàn giao. |
| Profile của Studio | `data/studio-profiles.v1.json` | Job đã ghim phiên bản profile không chạy được. |
| Video | `exports` | Mất MP4 chưa bàn giao. |
| Cấu hình, template, giọng mẫu | `contentkit.yaml`, `templates`, nơi đặt giọng mẫu | Phải cấu hình lại. |

`history.db` dùng chế độ WAL, nên thay đổi mới có thể còn nằm trong file `history.db-wal`. Dùng lệnh sao lưu của SQLite thay vì chỉ chép file `.db`:

```sh
sqlite3 ./data/state/history.db ".backup './history-backup.db'"
sqlite3 ./history-backup.db "PRAGMA integrity_check;"
```

Lệnh kiểm phải in `ok`. Không cần sao lưu `data/cache` vì kit tạo lại được. Bản sao có thể chứa nội dung nguồn, nên giữ ở nơi giới hạn quyền đọc.

## Khi gặp lỗi

Mỗi lỗi dọn có mã riêng, ví dụ `artifact_pinned` nghĩa là video đang được xem hoặc bàn giao. [Bảng lỗi dọn dữ liệu](../05-troubleshooting/01-error-codes.md#dọn-dữ-liệu) ghi cách xử lý từng mã.
