---
title: Mở rộng mẫu video theo Voice UI gốc
type: reference
audience: [dev]
sources:
  - src/services/media/frame-library.mjs
  - src/services/slide-options.mjs
  - tests/v14-template-parity.test.mjs
last_verified: 2026-12-26
---

# Mở rộng mẫu video theo Voice UI gốc

Đối chiếu `create-video-from-md/my-ai-news-video` tại `87f26b2`, Voice Kit tại `8b4e468` và Studio tại `e9319f0`. Mục tiêu là dùng được các mẫu và cách viết nội dung đã có của Voice UI gốc trong Studio, kể cả khi nguồn là GitHub Trending.

## Frame và thư viện mẫu

- Giữ nguyên ID của 28 pack đã chuyển, dữ liệu riêng của từng pack và timeline animation hiện có. Danh mục Studio trả về mẫu tương thích theo nguồn. Cả Tạo video lẫn Lịch sinh nội dung giữ đúng ID đã chọn.
- Với GitHub Trending, mỗi cảnh giữ dữ kiện biên tập và dữ liệu theo schema của pack. Kiểm tên repo, lệnh trích README, số cảnh và độ dài lời đọc như các mẫu Trending đang có. Cảnh cài đặt phải hiển thị lệnh đã kiểm tra. Kiểm thời lượng bằng WAV và MP4, tính cả outro khi pack có outro.
- Thêm gallery có tên, nhóm Frame thường, Compare A/B và Quảng cáo Chibi, poster và xem trước chuyển động từ pack. Chọn tự động trong nhóm lưu lại ID đã chốt để retry và lịch dùng đúng mẫu.
- Nghiệm thu toàn bộ 28 ID qua catalog và schema. Render mẫu typography, Compare A/B có và không Chibi, mẫu biểu đồ và mẫu promo có SFX. Đối chiếu video với bố cục pack, phát lại từ checkpoint và thử nhận kịch bản quá ngắn.

## Slide

- Đối chiếu 15 loại cảnh trong schema gốc với schema tạo nội dung và composition. Chuyển thêm comparison, quiz, stat, timeline, chart, logos, stickman, terminal, kinetic và sketch. Giữ các cảnh repo và flow hiện có.
- Đưa ba cách viết Slide thường, Hỗn hợp A và Algorithm vào danh mục. Mỗi cách có prompt, ràng buộc bố cục và renderer phù hợp. Nguồn GitHub Trending giữ mốc thời lượng chung.
- Nghiệm thu đủ các loại cảnh bằng fixture, gồm dữ liệu nguồn có hoặc không có số liệu, và kiểm hiển thị code, terminal, chart cùng phụ đề.

## HTML Tour

- Thêm luồng sinh trang theo nội dung và theme, sau đó sinh camera plan bám vùng focus của trang. HTML do AI sinh đi qua kiểm tra cấu trúc, tài nguyên và chính sách offline trước khi Chromium mở. Lưu trang và camera trong snapshot để chạy lại.
- Chuyển cursor, annotation, emphasis và tô sáng dòng code từ renderer gốc. Giữ luồng nhận trang HTML cục bộ.
- Nghiệm thu bằng hai trang có bố cục khác nhau cùng focus, lời đọc, phụ đề và giá trị timing. Chạy cả hai đường tạo mới và resume, kiểm Chromium không cần HTTP ngoài máy.

## Kiểm tra xuyên suốt

Kiểm qua CLI độc lập và Studio dùng store fixture. Chạy `npm test`, `npm run test:frame-library` cho phần Frame và `npm run test:pack` cho bản cài độc lập. Dùng `ffprobe` ghi thời lượng, tracks và phân giải của clip thử. Giữ chính sách dedup theo mẫu, dữ liệu lịch hiện có và khả năng khôi phục artifact.

## Tiến độ

Đã hoàn tất cả ba phần ở mức hợp đồng. Nghiệm thu của task này chỉ kiểm schema, số frame, track âm thanh và việc hai frame có khác nhau hay không, trên clip thu nhỏ 360×640 ở 3 đến 6 fps. Nghiệm thu không so hình với video của Voice UI gốc, nên không bắt được các lỗi giao diện như panel kế bên lộ vào khung HTML Tour, Slide là bản rút gọn của legacy, iframe Frame bị cắt ở y≈640 và các pack thư viện mất A-roll. Các lỗi này được sửa và nghiệm thu bằng so hình SSIM với ảnh mẫu legacy ở 1080×1920 trong task [Khôi phục giao diện video theo Voice UI gốc và đồng bộ Chibi](02-ui-parity-and-chibi.md).

- **Frame:** danh mục 28 ID nối với GitHub Trending ở đường tạo video và lưu lịch. `contentkit templates preview` trả về trang gallery HTML từ chính pack, danh mục có tên và nhóm (Frame thường, Compare A/B, Quảng cáo Chibi). Studio có gallery với poster, preview chuyển động và chọn xoay vòng trong nhóm, lưu ID đã chốt. `test:frame-library` render cả 28 ID, Compare A/B có và không Chibi, mẫu promo có SFX, và phát lại từ snapshot. Mẫu Kinetic Type xuất MP4 150 giây 1080×1920 có tiếng.
- **Slide:** 15 loại cảnh có trong schema, renderer và prompt. Ba cách viết `editorial-vertical` (Slide thường), `slide-mixed-a` và `slide-algorithm` giới hạn đúng loại cảnh. `tests/v14-template-parity.test.mjs` render đủ loại cảnh, kiểm khung hình code, terminal và chart, chạy nguồn GitHub Trending có và không có số liệu, và từ chối số liệu biểu đồ ngoài README.
- **HTML Tour:** mẫu `html-tour-generated` sinh trang theo nội dung và theme, rồi sinh camera bám các vùng `data-tour-focus`. Trang đi qua kiểm tra cấu trúc và offline trước khi mở Chromium, và được lưu trong snapshot. Test chạy hai trang bố cục khác nhau cùng focus ID, cursor, annotation, tô sáng dòng code, đường tạo mới và đường resume sau khi pha camera lỗi (không hỏi lại trang).

Studio lấy loại đầu vào từ danh mục Voice Kit để lọc theo nguồn. Các lựa chọn GitHub Trending đã ghim phiên bản được kiểm lại khi chạy. Nếu phiên bản đã chọn không còn trong danh mục, Studio báo lỗi để người vận hành chọn lại. Poster và chuyển động Compare A/B đã được kiểm qua Chromium với Studio và CLI cục bộ.

### Kết quả media

| Fixture | Thời lượng | Kích thước | Track |
|---|---:|---|---|
| GitHub Trending · Frame Kinetic Type | 150,000 giây | 1080 × 1920 | H.264, AAC |
| Frame typography, Compare A/B bật và tắt Chibi, NYT Chart và promo có SFX | 1,400 giây mỗi clip | 1080 × 1920 | H.264, AAC |
| Slide Hỗn hợp A · 15 loại cảnh | 12,333 giây | 360 × 640 | H.264, AAC |
| GitHub Trending · Algorithm và Hỗn hợp A | 170,167 giây mỗi clip | 360 × 640 | H.264, AAC |
| HTML Tour sinh trang · 3 cảnh | 3,167 giây | 360 × 640 | H.264, AAC và 3 cue khớp timing WAV |

Các clip dùng fixture. Clip Trending Kinetic Type chạy ở 3 fps và các clip Slide, HTML Tour mới dùng 6 fps. Hai fixture HTML Tour có cùng ID vùng focus với bố cục khác nhau, được chạy qua Chromium. Ca resume hỏi lại camera một lần và dùng trang đã lưu.

[Nghiệm thu Frame](../../../tests/frame-library-media.mjs) · [Nghiệm thu Slide và HTML Tour](../../../tests/v14-template-parity.test.mjs) · [Lệnh chạy và chọn mẫu](../../01-setup/04-prepare-media.md#mẫu-slide-frame-và-html-tour-của-studio)

### Bộ kiểm tra cục bộ

| Lệnh | Kết quả trên macOS, Node 25.9.0 |
|---|---|
| Voice Kit `npm test` | 132 đạt, 1 ca dành cho Linux được bỏ qua |
| Voice Kit `npm run test:frame-library` | 35 đạt, bao gồm 28 ID thư viện |
| Voice Kit `npm run test:pack` | Cài và chạy gói 731 file |
| Studio `npm test` | 88 đạt, gồm store fixture cho tạo video và chạy lịch |

## Bổ sung ngày 2026-12-20: hai lựa chọn Slide còn thiếu

Lần đối chiếu Studio với Voice UI gốc `87f26b2` ngày 2026-12-20 cho thấy Frame và HTML Tour đã đủ mẫu, còn Slide thiếu hai lựa chọn. Anh AnhNQ duyệt bổ sung cả hai trên `main` của Voice Kit và Studio.

| Lựa chọn | Bản gốc | Trước bản sửa | Sau bản sửa |
|---|---|---|---|
| Kiểu nội dung hỗn hợp của Hỗn hợp A | Ô chọn `mixed-profile` trong `voice-ui.html` (dòng 1324–1327) với `auto`, `algorithm`, `cli`, `news`. `gen-config.mjs` thêm `mixedProfileDirective` vào prompt và lưu `mixedProfile` trong config. | Voice Kit chỉ đọc `mixedProfile` khi nhập config cũ (`src/services/legacy-slides.mjs`). Template và Studio không có chỗ chọn. | `video-settings/v1` có `mixedProfile`. Với `slide-mixed-a`, prompt nhận đúng đoạn chỉ dẫn của bản gốc và run ghi `generation.mixedProfile`. Template khác bị từ chối bằng `invalid_arguments`. Studio có ô **Kiểu nội dung hỗn hợp**, chỉ hiện khi chọn Slide Hỗn hợp A. |
| Bố cục mở đầu luân phiên | `gen-config.mjs` (dòng 480–495) xoay `repo-card`, `big-stat`, `terminal` theo con trỏ `SLIDE_TEMPLATE_CURSOR`. Video repo luôn dùng `repo-card`. | Renderer có đủ ba bố cục, nhưng run mới không đặt `hero`, nên video Slide mới luôn ra `repo-card`. | Run Slide mới đặt `generation.slideHero` theo số run của cùng template trong lịch sử, rồi ghi vào `hero` của plan. Nguồn GitHub Trending giữ `repo-card`. |

Bản gốc dùng một con trỏ chung cho mọi video Slide. Voice Kit đếm theo từng ID template, giống cách HTML Tour xoay theme, vì lịch sử run đã có sẵn trong SQLite và không cần thêm file trạng thái.

### Ca nghiệm thu

1. `slideHeroFor` trả `repo-card`, `big-stat`, `terminal` rồi lặp lại, và schema plan nhận cả ba giá trị `hero`.
2. Ba run `editorial-vertical` liên tiếp với ba nguồn khác nhau cho plan có `hero` lần lượt `repo-card`, `big-stat`, `terminal`. Frame đầu của ba MP4 khác nhau.
3. Prompt `slide-mixed-a` có đoạn `# Mixed content profile: <profile>` giống từng ký tự với chỉ dẫn của bản gốc, đặt sau prompt phong cách. `auto` và template khác không có đoạn này.
4. `contentkit run --video-settings '{"mixedProfile":"cli"}'` trên `slide-mixed-a` gửi đoạn chỉ dẫn cho Gateway, ghi `generation.mixedProfile` và xuất MP4 có tiếng. Cùng giá trị trên `editorial-vertical` dừng với `invalid_arguments` và không gọi AI.
5. Studio nhận `videoSettings.mixedProfile` cho `slide-mixed-a`, truyền nguyên cho Voice Kit khi chạy job, và từ chối giá trị khác `auto` trên mẫu khác bằng `invalid_video_settings`.
6. Trên trình duyệt, ô **Kiểu nội dung hỗn hợp** chỉ hiện với Slide Hỗn hợp A, có bốn lựa chọn của bản gốc. Job tạo từ Hỗn hợp A gửi `mixedProfile`, job từ Slide thường không gửi.

Ca 1 đến 4 nằm cuối [tests/v14-template-parity.test.mjs](../../../tests/v14-template-parity.test.mjs). Ca 5 và phần tĩnh của ca 6 nằm trong `tests/content-workspace.test.mjs` của Studio.

### Kết quả

| Lệnh hoặc bước kiểm | Kết quả trên macOS, Node 25.9.0 |
|---|---|
| Voice Kit `npm test` | 189 đạt, 1 ca dành cho Linux được bỏ qua. Ca `wrapper SSE` của `tests/m1.test.mjs` nay kỳ vọng plan có `hero: 'repo-card'`, vì đó là run Slide đầu tiên của template. |
| Voice Kit `npm run test:pack` | Cài và chạy gói đạt |
| Studio `npm test` | 91 đạt |
| Render thử ba bố cục | Ba MP4 `editorial-vertical` 360×640 cho slide mở đầu khác nhau: `repo-card` là thẻ kính, `big-stat` là tiêu đề lớn không khung, `terminal` là cửa sổ terminal có dòng `$ npx run`. |
| Studio trên Chromium | Ô **Kiểu nội dung hỗn hợp** ẩn với Slide thường và Slide Algorithm, hiện với Slide Hỗn hợp A. Job Hỗn hợp A gửi `{"mixedProfile":"cli"}`, job Slide thường không gửi trường này. |

Phần render thử chạy bằng Gateway và VieNeu fixture, chưa chạy trên `anhnq-sv` hay qua Studio thật.
