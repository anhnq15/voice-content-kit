---
title: Bố cục và hình ảnh khi dựng video
type: reference
audience: [dev]
sources:
  - src/services/media/presenter-zone.mjs
  - src/services/media/frame-library.mjs
  - src/services/media/render.mjs
  - src/services/media/tour-design.mjs
  - runtime/layout-audit.mjs
  - runtime/frame-timeline.mjs
  - runtime/render.mjs
  - fixtures/visual-golden/README.md
last_verified: 2026-12-26
---

# Bố cục và hình ảnh khi dựng video

Trang này ghi các quy tắc mà renderer áp dụng cho chỗ đứng của Chibi, nhịp animation, font và ảnh mẫu dùng khi kiểm thử. [Chuẩn bị media và render video](../01-setup/04-prepare-media.md) hướng dẫn các lệnh dựng.

## Vùng presenter của Chibi

Mọi renderer (Slide, HTML Tour, Frame và thư viện Frame) dùng chung một quy ước về chỗ đứng của Chibi, gọi là vùng presenter. Quy ước này nằm trong `src/services/media/presenter-zone.mjs` (`PRESENTER_ZONE`) và tính theo khung chuẩn 1080×1920:

| Phần | Toạ độ | Ý nghĩa |
|---|---|---|
| `band` | y từ 1536 đến 1920, cao 384 px | Dải đáy dành cho Chibi và phụ đề. Khi Chibi bật, nội dung trang hoặc slide phải nằm phía trên dải này. Mốc 1536 trùng với lề đáy `pb-96` của tile HTML legacy, `CONTENT_BOTTOM_SAFE` 420 của Slide legacy và vùng an toàn 360 px của prompt `frame-html.md`. |
| `chibi` | x 24–264, y 1550–1910, cỡ 240×360 | Chỗ đứng của Chibi ở góc trái dưới. |
| `caption` | x 290–1040, rộng 750, tối đa 2 dòng | Phụ đề dời sang bên phải Chibi khi Chibi bật. |

Trang và slide không bị co lại để nhường chỗ cho Chibi. Bước sinh nội dung biết Chibi đang bật, nên prompt yêu cầu AI để trống dải đáy và gắn `id` cho phần tử có thể được trỏ tới. Mũi tên của Chibi đi từ bàn tay tới một điểm nằm trong hộp đo được của phần tử đó. Khi phần tử không nhìn thấy được, tức là bị ẩn, mờ hẳn, nhỏ hơn vài pixel hoặc nằm ngoài khung, Chibi đứng tư thế `neutral` và không vẽ mũi tên.

### Kiểm bố cục trong Chromium

Trước khi render, kit mở trang trong Chromium, chờ font tải xong rồi đo mọi phần tử có `id` và mọi phần tử chứa chữ (`runtime/layout-audit.mjs`). Mỗi vi phạm có một trong bốn lý do sau:

| Lý do | Nghĩa | Cách sửa |
|---|---|---|
| `overlaps-presenter-band` | Phần tử chạm vào dải y ≥ 1536 trong khi Chibi bật. | Rút gọn chữ hoặc dời phần tử lên trên. Câu tiếng Việt có dấu làm dòng cao hơn, nên tile có nhiều bullet dài hay gặp lỗi này. |
| `outside-viewport` | Phần tử vượt ra ngoài mép tile hoặc khung. | Thu nhỏ hoặc xuống dòng để phần tử nằm gọn trong 1080×1920. |
| `hidden` | Phần tử có `display: none`, `visibility: hidden`, độ mờ 0 hoặc kích thước 0. | Chỉ cần sửa khi phần tử là đích của Chibi hoặc của camera. |
| `too-small` | Phần tử nhỏ hơn 12 px ở một chiều. | Tăng cỡ chữ hoặc bỏ phần tử. |

Ở bước sinh trang của HTML Tour và Frame AI, vi phạm `overlaps-presenter-band` và `outside-viewport` chặn trang. Kit gửi danh sách vi phạm lại cho AI để sửa. Nếu trang vẫn vi phạm, lượt sinh dừng với mã lỗi `layout_violation` (mã thoát 4), và `details.violations` liệt kê từng phần tử theo dạng `id: lý do ("chữ")`. Khi gặp lỗi này, tạo lại lượt sinh, hoặc sửa nguồn cho ngắn hơn rồi chạy lại.

Ở bước render, kit đo lại trang một lần nữa. Nếu trang vẫn lấn vào dải presenter, lệnh render dừng và thông báo lỗi bắt đầu bằng `layout_violation:`, kèm tên trang và `id` của phần tử, ví dụ `layout_violation: Frame content reaches into the presenter band: repo-intro/band-note`. Video không được xuất ra với Chibi che nội dung.

### Frame AI và `repo-frame`

Template `frame-ai` và `repo-frame` sinh HTML riêng cho từng frame. Khi Chibi bật, trang đánh dấu phần tử mà lời đọc đang nói tới bằng thuộc tính `data-presenter-target`, và phần tử đó phải có `id`. Kit đọc thuộc tính này để lập `scenes[].chibi` của plan: có đích thì `{ "pose": "point-right", "highlight": { "targetId": "<id>" } }`, không có thì `{ "pose": "neutral" }`. Đồng hồ của trang đo lại hộp của đích sau mỗi lần tua timeline, nên mũi tên đi theo phần tử khi nó chuyển động. Ở những frame mà đích chưa vào khung hoặc đang ẩn, Chibi đứng `neutral`.

### Thư viện Frame và `presenterZone`

Pack trong `templates/frame-library/` vẽ nhân vật trong chính trang của pack, nên kit không đặt Chibi theo `PRESENTER_ZONE`. Thay vào đó, mỗi `library/pack.json` khai báo trường `presenterZone`:

- `{ "selector": ".presenter-stage" }`: pack có sân khấu riêng cho nhân vật. Năm pack Compare A/B (`frame-compare-a-b` và bốn biến thể màu) và `frame-ads-chibi` khai báo như vậy, nên chỉ các pack này cho bật Chibi.
- `"none"`: pack không có chỗ cho nhân vật. Pack không khai báo trường này cũng được xem là `"none"`.

Bật Chibi (`presentation.chibi: true`) hoặc chọn `--chibi-profile` cho một pack `"none"` làm lệnh dừng với mã lỗi `chibi_unsupported_for_pack` (mã thoát 3). Lỗi này có nghĩa là kit từ chối vẽ Chibi đè lên pack. Để xử lý, tắt Chibi cho lượt đó hoặc chọn một pack Compare A/B hay `frame-ads-chibi`. Lỗi được báo trước khi gọi AI, nên không tốn lượt gọi Gateway.

Với pack có `presenterZone`, lệnh render đo phần ảnh nhân vật không trong suốt trong `.presenter-stage` ở các mốc 25%, 50% và 90% thời lượng pack. Chữ nằm ngoài sân khấu mà bị ảnh nhân vật che sẽ có lý do `overlaps-presenter-zone`, và ảnh nhân vật ra khỏi khung cũng bị báo. Khi có vi phạm, render dừng với thông báo `layout_violation: Frame library content meets the presenter: <cảnh>/<id> (<lý do>)`. Cách sửa là rút ngắn chữ của cảnh đó trong plan hoặc sửa CSS của pack.

Với `frame-ads-chibi`, mỗi persona (`fashion`, `beauty`, `tech`) có ảnh riêng. Khi lượt render chọn một profile Chibi, ảnh `neutral` của profile chỉ thay cho persona mà cảnh chọn trong `data.persona`. Hai persona còn lại giữ ảnh của pack. Không chọn profile thì cả ba persona giữ ảnh của pack.

### Nhịp timeline của pack thư viện

Mỗi pack có thời lượng thiết kế, ghi trong trường `seconds` của `pack.json`, ví dụ 13,5 giây với `frame-compare-a-b`. Cảnh trong video dài theo lời đọc, nên kit phát timeline của pack nhanh hoặc chậm hơn để khớp cảnh, nhưng tốc độ chỉ nằm trong khoảng 0,5 đến 2 lần (`libraryClock` trong `runtime/frame-timeline.mjs`):

- Cảnh dài từ một nửa đến gấp đôi thời lượng pack: timeline được kéo giãn hoặc nén vừa đúng cảnh.
- Cảnh ngắn hơn một nửa thời lượng pack: timeline chạy gấp 2 lần và chỉ phát đoạn đầu. Ví dụ cảnh 1,4 giây trên pack 15 giây chỉ đi tới giây thứ 2,8 của pack.
- Cảnh dài hơn gấp đôi thời lượng pack: timeline chạy bằng nửa tốc độ, phát hết rồi giữ frame cuối tới hết cảnh. Ví dụ cảnh 150 giây trên pack 15 giây phát hết pack trong 30 giây đầu.

Hiệu ứng âm thanh của pack theo cùng nhịp này. Hiệu ứng nằm sau đoạn timeline mà cảnh đi tới thì không được phát.

Một số pack có khối CSS `@media (prefers-reduced-motion: reduce)` để dừng animation ở trạng thái cuối khi người xem bật chế độ giảm chuyển động. Chromium lấy tuỳ chọn này từ máy render, nên máy bật "Reduce motion" (trên macOS là System Settings > Accessibility > Display > Reduce motion) sẽ render ra trang đứng yên. Kit đổi khối này thành `@media not all` khi dựng trang pack, nên video luôn có animation, bất kể máy render bật tuỳ chọn nào.

## Phiên bản renderer của lượt dựng

Mỗi lượt dựng ghi phiên bản hợp đồng renderer mà plan và trang được viết cho, trong `video.settings.rendererContract`. Phiên bản hiện tại là `editorial-slides` 2, `html-tour` 2, `frame` 2 và `ads-video` 1. Slide 2 vẽ bằng SlideVideo của legacy, Tour 2 dùng trang tile 9:16 cùng lớp trình bày HtmlTour, Frame 2 dùng trang HTML AI riêng cho từng frame và Chibi trong vùng presenter. Lượt dựng tạo trước khi ghi phiên bản được tính là phiên bản 1.

Khi `render --run-id` hoặc `resume` gặp lượt dựng có phiên bản khác bản cài, lệnh dừng với mã lỗi `renderer_version_mismatch` (mã thoát 3) thay vì vẽ plan cũ bằng renderer mới. `details` ghi `composition`, `pinned` (phiên bản của lượt dựng) và `current` (phiên bản của bản cài). Cách xử lý là tạo lượt dựng mới từ cùng nguồn để sinh lại kịch bản và trang.

## Font đóng gói

Render không phụ thuộc font của máy, nên ảnh trên macOS và Ubuntu giống nhau:

- Slide và HTML Tour dùng Be Vietnam Pro 400 đến 900 từ gói `@fontsource/be-vietnam-pro`, có đủ dấu tiếng Việt. Trong trang Tour, chữ không có lớp `ds-*` cũng dùng Be Vietnam Pro, không dùng `system-ui` của máy. Nếu dùng font hệ thống, Ubuntu sẽ vẽ bằng DejaVu Sans và xuống dòng khác macOS.
- Be Vietnam Pro không có glyph mũi tên. Mũi tên `↑` và `↓` của lớp trình bày legacy, như mũi tên trong lời mời theo dõi ở end card, lấy từ JetBrains Mono đóng gói qua tên font `Kit Symbols`. Các ký hiệu khác ngoài bảng chữ của Be Vietnam Pro, như `★`, `⑂` và `●` trong thẻ repo của Slide, vẫn lấy từ font của máy, nên hình dạng có thể khác giữa macOS và Ubuntu.
- Chữ monospace giữ thứ tự `ui-monospace, SFMono-Regular, Menlo`. Tên `Menlo` được khai báo là JetBrains Mono đóng gói sẵn (`@fontsource/jetbrains-mono`), nên máy không có Menlo, như Ubuntu, vẫn vẽ code bằng một font biết trước.
- Pack `frame-swiss-grid` và `frame-vignelli` yêu cầu Helvetica, Helvetica Neue và Arial. Kit khai báo cả ba tên là Arimo 400/700, font giấy phép SIL OFL 1.1 có cùng độ rộng ký tự với Arial và Helvetica.
- Font của các pack thư viện được nhúng vào trang, và giấy phép nằm trong `templates/frame-library/font-licenses/`.

## Ảnh mẫu để so hình với Voice UI gốc

Repo có ảnh mẫu (golden frame) chụp từ video do Voice UI gốc (`create-video-from-md/my-ai-news-video` tại `87f26b2`) render, đặt trong `fixtures/visual-golden/<renderer>/<case>/`. Test render cùng nội dung bằng kit ở 1080×1920, 30 fps, rồi so từng frame với ảnh mẫu bằng chỉ số SSIM của `ffmpeg`. SSIM đo độ giống nhau về cấu trúc giữa hai ảnh, từ 0 đến 1. Mỗi frame phải đạt ít nhất 0,90. Frame dưới ngưỡng làm test thất bại và test in đường dẫn ảnh khác biệt.

| Bộ ảnh mẫu | Lệnh test | Số frame |
|---|---|---|
| Slide `repo-card`, fixture `mattpocock-skills` | `node --test tests/v14-template-parity.test.mjs` | 8 |
| HTML Tour `repo-tour`, fixture `mattpocock-skills` | `node --test tests/v10-html-tour.test.mjs` | 12 |
| Frame `repo-frame`, fixture `mattpocock-skills` | `node --test tests/v11-frame-renderer.test.mjs` | 8 |
| 28 pack thư viện Frame, dữ liệu `sample` của từng pack | `npm run test:frame-library` | 3 mỗi pack, ở 25%, 50% và 90% thời lượng |

Đặt biến môi trường `CONTENTKIT_VISUAL_OUT=<thư mục>` khi chạy test Slide, Tour hoặc Frame để giữ lại các frame đã cắt và ảnh khác biệt sau khi test xong.

Một số frame mang trường `knownDifference` trong `golden.json`. Đó là chỗ ảnh mẫu chứa lỗi của legacy mà kit cố ý không chép, hoặc chỗ kit cố ý làm khác. Test vẫn đo và in SSIM của các frame này nhưng không đánh trượt:

| Bộ ảnh mẫu | Frame | Lý do |
|---|---|---|
| Tour | 36 | Legacy nạp trang vào browser intro mà thiếu Tailwind và `ds.css`, nên ảnh mẫu là trang chưa có style. Kit hiện trang có đủ style. |
| Tour | 525 và 1575 | Bullet và dòng phụ đề của tile là chữ thường không có lớp `ds-*`. Legacy vẽ phần chữ này bằng font hệ thống của máy chụp ảnh mẫu (SF Pro trên macOS). Kit vẽ bằng Be Vietnam Pro đóng gói, rộng hơn, nên một bullet ở frame 525 và dòng phụ đề ở frame 1575 xuống thành hai dòng. |
| `frame-ads-chibi` | 216 | Trang demo của legacy tự đổi qua ba chiến dịch mẫu, mỗi chiến dịch 4 giây. Kit chỉ hiện chiến dịch mà dữ liệu của cảnh chọn. |
| `frame-play-mode` | cả ba frame | Trên trang legacy, lớp nền và lớp A-roll ghi timeline trước khi `window.__timelines` được tạo, nên báo lỗi và đứng yên. Kit tạo biến này trước, nên hai lớp chạy đúng thiết kế. |
| `vfx-text-cursor` | 38 | Kit gõ dần chữ theo tốc độ `speed_cps` của template, còn trang legacy hiện cả câu ngay từ đầu. |

Cách chụp lại ảnh mẫu khi legacy đổi giao diện, cùng định dạng `golden.json`, nằm trong [`fixtures/visual-golden/README.md`](../../fixtures/visual-golden/README.md).
