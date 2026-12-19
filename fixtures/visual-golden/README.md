# Ảnh mẫu legacy để so hình

Thư mục này chứa ảnh mẫu (golden frame) chụp từ video do Voice UI gốc render, tức project `create-video-from-md/my-ai-news-video` ở commit `87f26b2`. Test của kit render cùng nội dung rồi so từng ảnh với ảnh mẫu bằng chỉ số SSIM. SSIM đo độ giống nhau về cấu trúc giữa hai ảnh, từ 0 đến 1, và một ảnh so với chính nó cho kết quả 1. Ngưỡng đạt là 0,90 cho mỗi frame.

## Cấu trúc

Mỗi bộ ảnh mẫu nằm ở `fixtures/visual-golden/<renderer>/<case>/`, trong đó `renderer` là `slide`, `tour` hoặc `frame`, còn `case` là tên fixture nội dung trong `fixtures/visual/`. Fixture `mattpocock-skills` lấy kịch bản của run `c416a55c` (repo `mattpocock/skills`). Mỗi thư mục gồm các file PNG 1080×1920 tên `frame-<số frame>.png` và một file `golden.json` với các trường sau:

| Trường | Ý nghĩa |
|---|---|
| `legacySha` | SHA đầy đủ của commit legacy đã dùng để render. |
| `command` | Lệnh render đã chạy trong bản xuất của legacy, ví dụ `npx remotion render src/index.ts SlideVideo-mattpocock-skills out/mattpocock-skills-vi.mp4 --bundle-cache=false`. |
| `capturedAt` | Thời điểm chụp, theo giờ UTC. |
| `assets` | Hai file runtime không nằm trong git của legacy (`public/avatar.webp`, `public/end-video.mp4`) kèm mã SHA-256, để biết lần chụp dùng đúng bản nào. |
| `timing` | Nhịp của fixture: 30 fps, mỗi cảnh 150 frame (5 giây), 11 cảnh. |
| `frames` | Danh sách `{ frame, file, note }`. `frame` là số thứ tự frame trong video, đếm từ 0. `note` ghi frame đó là giữa cảnh nào hoặc là điểm chuyển cảnh nào. |
| `knownDifference` | Trường không bắt buộc, đặt trong từng phần tử của `frames`. Trường này ghi lý do khi frame mẫu chứa một lỗi của legacy mà kit cố ý không chép theo. Test vẫn đo SSIM và tạo ảnh diff cho frame đó, nhưng không đánh trượt vì frame này. Hiện chỉ frame 36 của Tour có trường này: legacy nạp trang vào browser intro mà thiếu Tailwind và `ds.css`, nên trang hiện ra không có style, còn kit hiện trang có style đầy đủ. |

Mỗi renderer có 8 frame: giữa 6 cảnh đại diện cho các loại bố cục (repo, bullets, workflow, code, workflow, title) và 2 điểm chuyển cảnh. Điểm chuyển cảnh lệch khỏi ranh giới cảnh một khoảng khác nhau theo renderer, vì hiệu ứng chuyển cảnh của mỗi renderer dài khác nhau: Slide lệch 4 frame (crossfade 8 frame), Tour lệch 12 frame (chuyển cảnh 800 ms) và Frame lệch 2 frame (lớp phủ fade 180 ms). Tour có thêm 4 frame để kiểm lớp trình bày của legacy: browser intro ở frame 36, dải chip chủ đề (chip rail) ở frame 525, phụ đề đang tô từ được đọc ở frame 825 và end card ở frame 1720. Để có browser intro, file `tour.legacy.json` của fixture khai báo `browserIntro` dài 1,5 giây. Legacy mặc định 5,2 giây, nhưng intro dài như vậy sẽ che frame 75, là frame giữa cảnh 1.

## Dùng trong test

`tests/support/visual.mjs` có ba hàm. `extractFrames(video, frames, outDir)` cắt các frame thành PNG 1080×1920 và từ chối video có kích thước khác. `ssim(a, b)` đọc giá trị `All:` từ bộ lọc `ssim` của ffmpeg. `assertMatchesGolden(video, goldenDir, { threshold })` cắt đúng các frame trong `golden.json` rồi so với ảnh mẫu. Khi có frame dưới ngưỡng, hàm báo lỗi kèm điểm SSIM và đường dẫn ảnh diff do bộ lọc `blend=all_mode=difference` tạo ra.

## Chụp lại ảnh mẫu

Cần chụp lại khi legacy đổi giao diện, hoặc khi fixture trong `fixtures/visual/<case>/` đổi nội dung. Các bước như sau.

1. Đưa checkout legacy về commit muốn dùng. Script chỉ chạy khi `git rev-parse HEAD` của legacy bắt đầu bằng hằng `LEGACY_SHA` trong `scripts/capture-legacy-golden.mjs`. Khi chuyển sang commit khác, sửa hằng này trước.
2. Chạy lệnh dưới đây từ thư mục gốc của kit, mỗi renderer một lần:

   ```sh
   node scripts/capture-legacy-golden.mjs slide mattpocock-skills --legacy ../create-video-from-md/my-ai-news-video
   node scripts/capture-legacy-golden.mjs tour mattpocock-skills --legacy ../create-video-from-md/my-ai-news-video
   node scripts/capture-legacy-golden.mjs frame mattpocock-skills --legacy ../create-video-from-md/my-ai-news-video
   ```

   Script xuất các file đã commit của legacy bằng `git archive HEAD` sang một thư mục tạm, nên thay đổi chưa commit trong checkout legacy không lọt vào ảnh mẫu. Các package trong `node_modules` được link từ checkout. Script đặt nội dung fixture vào đúng chỗ legacy đọc: `src/data/contents*.generated.json` cho Slide và Tour, `public/contents/frame/2026/12/19/<case>/` cho Frame. Riêng Frame cần thêm một file âm thanh im lặng và phụ đề chia đều theo `frame.audio.slides.json`. Sau đó script chạy lệnh render của legacy, cắt các frame có trong `golden.json`, nén PNG không mất dữ liệu và ghi lại `golden.json`. Thư mục tạm bị xoá khi chạy xong. Thêm `--keep` để giữ lại video legacy cho việc so bằng mắt.
3. Xem ảnh mới trước khi commit, và ghi trong commit message lý do chụp lại.

Muốn đổi danh sách frame thì sửa `frames` trong `golden.json`, giữ trường `note`, rồi chạy lại bước 2.

Render Frame của legacy là quay thời gian thực bằng Playwright, nên điểm chuyển cảnh có thể lệch một hai frame giữa các lần chụp. Slide và Tour render bằng Remotion nên lần nào cũng ra cùng một kết quả.
