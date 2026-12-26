---
title: Triển khai và quay lui trên máy Studio
type: how-to
audience: [ops]
sources:
  - scripts/deploy-studio-server.sh
last_verified: 2026-12-26
---

# Triển khai và quay lui trên máy Studio

`scripts/deploy-studio-server.sh` cập nhật một máy đang chạy Content Studio lên commit mới nhất trên `main` của Studio và Voice Kit. Script không dùng để cài máy mới. Máy mới cần [cài Ubuntu và kit](../01-setup/06-ubuntu-server.md) trước, sau đó dựng bản phát hành Studio đầu tiên theo tài liệu của repo `content-studio-ui`.

## Điều kiện

- Đăng nhập bằng tài khoản đang chạy service `content-studio-ui.service` ở chế độ `systemctl --user`, và service đang hoạt động.
- `~/repos/voice-content-kit` và `~/repos/content-studio-ui` ở nhánh `main`, không có thay đổi chưa commit.
- Bản đang chạy nằm trong `~/content-studio/releases/` và có cấu hình cùng tên trong `~/content-studio/config/`.
- Node 24.24.0 và uv nằm trong `~/voice-content-kit/tools/`.
- Studio không có job đang chạy.

Script lấy commit mới của Studio và Voice Kit. Commit của Gateway và Publisher giữ theo `package.json` trong cấu hình của bản trước.

## Triển khai

1. Đưa commit cần triển khai lên `main` của cả hai repo.
2. Chạy script trên máy Studio.

   ```bash
   bash ~/repos/voice-content-kit/scripts/deploy-studio-server.sh
   ```

3. Kiểm dòng cuối. `Deployed studio-<SHA Studio>-<SHA kit>-<thời điểm UTC>` nghĩa là bản mới đang chạy. `Studio already serves …` nghĩa là không có commit mới.

Script đóng gói bản mới, cài dependency, kiểm schema DB và sao lưu DB. Sau đó script đổi unit systemd, khởi động lại service rồi chờ API báo sẵn sàng và trả được danh sách template.

## Quay lui

Nếu lỗi xảy ra sau khi đổi unit, script tự khôi phục unit cũ và khởi động lại bản trước. Script in `Restoring prior Studio unit` và trả mã 1.

Để quay lui sau khi triển khai đã xong, dùng unit cũ được lưu trong thư mục cấu hình của bản mới. Thay `ID` bằng tên trong dòng `Deployed`.

```bash
config="$HOME/content-studio/config/ID"
install -m 0644 "$config/prior-content-studio-ui.service" \
  "$HOME/.config/systemd/user/content-studio-ui.service"
systemctl --user daemon-reload
systemctl --user restart content-studio-ui.service
systemctl --user status content-studio-ui.service
```

Các lệnh trên chỉ đổi phiên bản chương trình. Bản sao DB trước khi triển khai nằm ở `studio-before-deploy.db` trong cùng thư mục. Khôi phục DB này làm mất dữ liệu phát sinh sau khi triển khai, nên cần đối soát job và lịch đăng trước. Nếu DB lịch sử của Voice Kit đã lên schema mới hơn, bản kit cũ báo `unsupported_schema_version`.

## Khi gặp lỗi

| Thông báo | Cách xử lý |
|---|---|
| `Another Studio deployment is running` | Chờ lượt triển khai kia xong. |
| `Studio has a running job. Retry after it finishes.` | Chờ job xong rồi chạy lại. Service chưa bị thay đổi. |
| Script dừng ngay mà không in gì | Kiểm service đang chạy, 2 repo ở `main` và không có thay đổi chưa commit. |
| `Studio health check failed for the candidate release.` | Script đã khôi phục bản trước. Xem `journalctl --user -u content-studio-ui.service`. |
| Lỗi khi cài dependency | Xem `npm-ci.log` hoặc `uv-sync.log` trong thư mục cấu hình của bản mới. |
