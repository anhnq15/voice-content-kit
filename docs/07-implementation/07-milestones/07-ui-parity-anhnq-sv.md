---
title: Nghiệm thu so hình và vùng presenter trên anhnq-sv
type: reference
audience: [dev]
sources:
  - docs/07-implementation/05-tasks/02-ui-parity-and-chibi.md
  - tests/v10-html-tour.test.mjs
  - tests/v11-frame-renderer.test.mjs
  - tests/v13-frame-chibi.test.mjs
  - tests/v14-template-parity.test.mjs
  - tests/v15-visual-baseline.test.mjs
  - tests/v16-presenter-zone.test.mjs
  - tests/frame-library-media.mjs
last_verified: 2026-12-19
---

# Nghiệm thu so hình và vùng presenter trên anhnq-sv

Đây là biên bản của Task 5.1 trong [kế hoạch khôi phục giao diện video](../05-tasks/02-ui-parity-and-chibi.md), chạy ngày 2026-12-19. Mục đích là kiểm những thứ mà git không giữ được: font cài trên Ubuntu, bản Chromium và `ffmpeg` của máy render. Test so hình chạy trên macOS chỉ chứng minh kit giống ảnh mẫu legacy trên chính máy Mac đó. Lần chạy này cho biết máy render thật có ra cùng hình hay không.

## Cách chạy

Bản cài đang chạy trên `anhnq-sv`, dữ liệu Studio, service, systemd unit, cron và cấu hình đều không bị đụng tới. Không có gói hệ thống nào được cài thêm và không có service nào được khởi động lại.

1. Trên Mac, xuất nhánh `feat/ui-parity-chibi` bằng `git archive` (lần đầu ở commit `b66e38b`) rồi chép sang một thư mục tạm tạo bằng `mktemp -d` trong thư mục nhà trên `anhnq-sv`. Bản xuất từ git có cả `tests/` và `fixtures/`, còn tarball của `npm pack` thì không, nên kế hoạch ghi `npm run test:pack` ở bước 1 được thay bằng `git archive`.
2. Trong thư mục tạm, chạy `npm ci` bằng Node đã có sẵn trên máy, với cache npm riêng trong thư mục tạm.
3. Dùng `chrome-headless-shell` mà bản cài đang dùng (giá trị `tools.browserBin` trong cấu hình Studio), đặt vào `PATH` của lần chạy qua một symlink trong thư mục tạm. Biến `TMPDIR` trỏ vào thư mục tạm.
4. Chạy `tests/v15-visual-baseline.test.mjs`, `tests/v16-presenter-zone.test.mjs`, `tests/v10-html-tour.test.mjs`, `tests/v14-template-parity.test.mjs`, `tests/v11-frame-renderer.test.mjs`, `tests/v13-frame-chibi.test.mjs` và `tests/frame-library-media.mjs`, với `CONTENTKIT_VISUAL_OUT` để giữ frame đã cắt. Frame của Ubuntu được chép về Mac và so SSIM với frame của cùng test trên macOS.
5. Sau mỗi bản sửa, chép các file đã đổi sang thư mục tạm và chạy lại test liên quan.
6. Xoá thư mục tạm khi xong.

## Môi trường

| Thành phần | `anhnq-sv` | Mac dùng để chụp ảnh mẫu và chạy test |
|---|---|---|
| Hệ điều hành | Ubuntu 26.04.1 LTS, x86_64 | macOS |
| Node | v24.24.0 | v25.9.0 |
| Chromium | Chrome for Testing 160.0.8195.19 (`chrome-headless-shell` của bản cài) | Google Chrome 159.0.8154.108 |
| `ffmpeg` | 8.0.1 (gói Ubuntu) | 8.1.1 |
| Font hệ thống | 58 file font. `fc-match` trả `system-ui`, `SF Pro` và `Menlo` về DejaVu Sans, `Helvetica` về Liberation Sans, `monospace` về DejaVu Sans Mono | Có SF Pro, SF Mono, Menlo, Helvetica |
| Tuỳ chọn giảm chuyển động | Không bật | Bật "Reduce motion" |

Máy không thiếu công cụ nào cho các test này. Chromium không nằm trong `PATH` của hệ thống, nên kit cần `tools.browserBin` trong cấu hình, như bản cài đang làm.

## Kết quả

SSIM đo độ giống nhau về cấu trúc giữa hai ảnh, từ 0 đến 1. Ngưỡng đạt là 0,90 cho mỗi frame so với ảnh mẫu legacy. Cột "Ubuntu so với macOS" so frame của cùng một test trên hai máy. Kế hoạch đặt mục tiêu 0,98 cho cột này.

| Bộ test | Ubuntu so với ảnh mẫu | Ubuntu so với macOS |
|---|---|---|
| `v15-visual-baseline` (harness so hình) | 8/8 test đạt | Không áp dụng |
| `v16-presenter-zone` (audit bố cục) | 6/6 test đạt | Không áp dụng |
| Slide `repo-card` | 8/8 frame đạt. Thấp nhất 0,9359 (frame 75), trung bình 0,9544. macOS: thấp nhất 0,9246, trung bình 0,9581. Cả 30 test của `v14-template-parity` đạt | 0,9307 đến 0,9636. Bố cục và xuống dòng giống nhau. Phần khác là nền mờ và kính (blur), cùng chữ monospace: macOS vẽ bằng SF Mono, Ubuntu bằng JetBrains Mono đóng gói |
| `repo-frame` | 8/8 frame đạt. Thấp nhất 0,9021 (frame 602, macOS 0,9003), trung bình 0,9387. Cả 15 test của `v11-frame-renderer` đạt | 0,9326 đến 0,9890. Bố cục giống nhau, chỉ khác cách khử răng cưa của chữ |
| `repo-frame` có Chibi, vùng y < 1536 so với bản không Chibi | 1,0000, 0,9793, 0,9932 (ngưỡng 0,95). Cả 9 test của `v13-frame-chibi` đạt | Không áp dụng |
| HTML Tour `repo-tour`, lần chạy đầu | 11/12 test đạt. Test so hình có 3 frame dưới ngưỡng: 525 (0,8986), 1575 (0,8801), 1720 (0,8911) | 0,8856 đến 0,9884 |
| HTML Tour `repo-tour`, sau các bản sửa | 9 frame không mang `knownDifference` thì 8 frame đạt, thấp nhất 0,9464 (frame 75). Frame 1720 (end card) còn 0,8903 | 0,9681 đến 0,9884, trừ frame 1720 (0,9018) |
| Thư viện Frame, lần chạy đầu | 2 frame dưới ngưỡng: `frame-bold-poster` frame 38 (0,8922), `frame-pentagram-stat` frame 30 (0,8674) | Không đo |
| Thư viện Frame, sau bản sửa | 28/28 pack đạt, 48/48 test đạt. Frame không mang `knownDifference`: thấp nhất 0,9009 (`frame-product-promo-30s` frame 810), trung bình 0,9700. macOS: thấp nhất 0,9243, trung bình 0,9781 | `frame-product-promo-30s` 0,90 đến 0,91: lưới phối cảnh mảnh trên nền đen được khử răng cưa khác nhau |
| Thư viện Frame, Arimo thay Helvetica | Test `swiss-grid and vignelli bring their own Helvetica stand-in` đạt: cả ba tên Helvetica, Helvetica Neue và Arial nạp từ font đóng gói, không lấy Liberation Sans của máy | Không áp dụng |

## Lỗi tìm thấy và cách xử lý

1. **Chữ thường của trang Tour lấy font hệ thống.** Chữ không có lớp `ds-*` dùng chuỗi font mặc định của Tailwind (`ui-sans-serif, system-ui`). Trên Ubuntu chuỗi này ra DejaVu Sans, rộng hơn SF Pro, nên bullet và dòng phụ đề xuống dòng khác macOS. Commit `083e83b` cho chữ thường của trang Tour dùng Be Vietnam Pro đóng gói, và khai báo tên `Menlo` là JetBrains Mono đóng gói cho chữ monospace. Sau bản sửa, hai máy cho cùng hình (0,97 đến 0,99). Ảnh mẫu được chụp trên Mac với SF Pro, nên frame 525 và 1575 giờ khác ảnh mẫu trên cả hai máy (0,9014 và 0,8843 trên macOS). Hai frame này được ghi `knownDifference` trong commit `083e83b` và `2e86f2c`.
2. **Chín pack thư viện dừng animation khi máy bật "Reduce motion".** Các pack này có khối `@media (prefers-reduced-motion: reduce)` đưa mọi animation về trạng thái cuối. Chromium lấy tuỳ chọn này từ máy. Mac chụp ảnh mẫu bật tuỳ chọn này, nên cả ảnh mẫu lẫn trang kit trên Mac đều là trang đứng yên và khớp nhau, còn Ubuntu phát animation thật. Commit `2e86f2c` đổi khối này thành `@media not all` trong trang pack, đặt `prefers-reduced-motion: no-preference` khi chụp, và chụp lại ảnh mẫu của chín pack từ legacy `87f26b2`.
3. **Mũi tên của end card lấy font hệ thống.** Be Vietnam Pro không có glyph `↓`, nên mũi tên trong lời mời theo dõi ở end card là SF Pro đậm trên macOS và DejaVu Sans mảnh trên Ubuntu. Commit `2a35f88` lấy mũi tên từ JetBrains Mono đóng gói. Bản sửa làm phần lời mời giống nhau trên hai máy, nhưng không đưa frame 1720 lên ngưỡng.

## Việc còn mở

- **Frame 1720 của HTML Tour trên Ubuntu đạt 0,8903.** Frame này là end card, phát video `templates/repo-tour/assets/channel-outro.mp4` cỡ 1440×2560. Chromium thu video xuống 1080×1920, và cách giải mã và thu nhỏ khác nhau giữa hai máy, nên toàn bộ nền khác nhẹ (Ubuntu so với macOS 0,9018). Hai máy chọn cùng một frame của video. Lỗi này không do font. Một hướng xử lý là chuẩn bị sẵn video ở đúng 1080×1920, nhưng cách này đổi asset của template nên chưa làm.
- Thẻ repo của Slide dùng các ký hiệu `★`, `⑂` và `●` không có trong Be Vietnam Pro. Các ký hiệu này vẫn lấy từ font của máy. Frame của Slide vẫn đạt trên Ubuntu.
- Mục tiêu 0,98 giữa Ubuntu và macOS chỉ đạt ở HTML Tour sau bản sửa. Slide và `repo-frame` ở mức 0,93 đến 0,99 vì nền mờ, chữ monospace và khử răng cưa, dù bố cục giống nhau.
- Bước 3 của Task 5.1, render qua Studio cho `repo-card`, `repo-tour`, `repo-frame` và một pack thư viện có và không có Chibi, chưa làm. Phạm vi của lượt này không cho phép cập nhật bản cài hay đụng tới Studio trên `anhnq-sv`.
