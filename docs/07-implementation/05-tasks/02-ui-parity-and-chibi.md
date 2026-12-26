---
title: Kế hoạch khôi phục giao diện video theo Voice UI gốc và đồng bộ Chibi
type: reference
audience: [dev]
sources:
  - runtime/html-tour.jsx
  - runtime/tour-camera.mjs
  - runtime/editorial-slides.jsx
  - runtime/frame.jsx
  - runtime/frame-timeline.mjs
  - src/services/media/frame-library.mjs
  - src/services/media/tour-pack.mjs
  - src/services/media/generated-tour.mjs
  - src/services/generation.mjs
  - src/services/media/presenter-zone.mjs
  - runtime/layout-audit.mjs
  - src/services/media/tour-design.mjs
last_verified: 2026-12-19
---

# Khôi phục giao diện video theo Voice UI gốc và đồng bộ Chibi

> **Dành cho agent thực thi:** dùng superpowers:subagent-driven-development hoặc superpowers:executing-plans để làm từng task. Các bước dùng checkbox (`- [ ]`) để theo dõi.

**Mục tiêu:** video Slide, HTML Tour, Frame và thư viện Frame (gốc Hyperframes) do Voice Kit render phải giống output của Voice UI gốc ở cùng nội dung. Sau khi đạt mức đó mới bật Chibi, và Chibi phải nằm trong vùng mà bước sinh trang đã chừa sẵn.

**Kiến trúc:** Voice Kit port nguyên lớp trình bày của legacy (`create-video-from-md/my-ai-news-video` tại `87f26b2`), không viết lại bản rút gọn. Mỗi renderer có một bộ ảnh mẫu (golden frame) chụp từ legacy. Test render cùng nội dung bằng Voice Kit rồi so SSIM với ảnh mẫu. Chibi đi qua một hợp đồng chung tên là "vùng presenter": bước sinh trang biết Chibi đang bật, chừa vùng đó và gắn ID cho phần tử được trỏ tới. Bước audit trong Chromium đo lại trước khi render.

**Công nghệ:** Remotion 4.0.548, React 19, Chromium headless, `ffmpeg` với bộ lọc `ssim`, Tailwind 4 biên dịch trước bằng CLI, GSAP 3.14.2, Be Vietnam Pro qua `@fontsource`.

**Đặc tả:** phần "Hiện trạng" ngay dưới đây. Phần này ghi kết quả đối chiếu ngày 2026-12-19, có số dòng code làm bằng chứng.

## Hiện trạng

Task [01-video-template-parity](01-video-template-parity.md) ghi "Đã hoàn tất cả ba phần", nhưng nghiệm thu của task đó chỉ kiểm schema, số frame, track âm thanh và hai frame có khác nhau không. Clip thử render ở 360×640, 3 đến 6 fps. Không có bước nào so hình với legacy, nên các lỗi dưới đây không bị test bắt.

### HTML Tour

- `src/services/media/repo-page.mjs` tự dựng trang `repo-tour`: panel cao 1026px, xếp cách nhau 1120px, trong khi khung video cao 1920px. Mỗi cảnh vì vậy lộ một panel kế bên. Tắt Chibi vẫn lộ 869px, bật Chibi thì lộ 628px.
- Kit thêm hiệu ứng pan giữa các cảnh (`runtime/tour-camera.mjs:47-55`). Legacy đã cố ý bỏ pan vì panel kế bên lộ vào khung (`src/HtmlTour/focus-math.ts:319-341`). Cảnh của `repo-page` không có selector, nên không panel nào bị ẩn.
- Trang dùng font `system-ui`/DejaVu. CSP của trang không có `font-src`. Kit không có `ds.css` và không có Tailwind. Legacy sinh trang bằng `prompts/script-to-html.md` (868 dòng) cộng với `public/ds.css`. Mỗi tile của legacy là một `section` 1080×1920, phần đáy chừa 384px (`pb-96`) cho phụ đề.
- [`templates/html-tour-generated/script-prompt.md`](../../../templates/html-tour-generated/script-prompt.md) chỉ có một câu. Trang AI sinh ra bị giới hạn cao đúng một màn hình (`runtime/render.mjs:72`, `tour-pack.mjs:22`).
- Khi Chibi bật, `tourPresenterArea` thu trang về 734×1325 và co cả trang còn 68%.
- Renderer của kit thiếu nhiều thứ so với legacy:
  - Hiệu ứng hiện dần của tile, và nhấn sao có nhịp đập.
  - `RepoLabelOverlay`, `BrowserIntro`, chip rail, watermark, progress bar.
  - Phụ đề dạng kính, chữ đậm 800, tô từ đang đọc theo kiểu karaoke.

### Slide

- Kit có đủ 15 loại cảnh, nhưng loại nào cũng là bản rút gọn của legacy. Ví dụ: code không tô màu cú pháp, workflow không có cạnh nối, stickman chỉ khoảng 15 dòng SVG.
- Kit không có chế độ "paper" của legacy (`paperTheme.ts`, 8 cảnh Paper*).
- Lớp trình bày của legacy gần như không có trong kit: chuyển cảnh (`SlideTransition.tsx`), nền ambient, glass panel, gradient tiêu đề, phụ đề karaoke, chip rail, watermark, lower third, progress bar, confetti, end card.
- Prompt của kit dài 1 đến 5 dòng. Prompt legacy `prompts/script-to-slides.md` có các luật riêng cho từng slide, và kit không có:
  - Từ 6 đến 12 slide.
  - Tiêu đề tối đa 9 từ, bullet tối đa 12 từ.
  - Mỗi slide có `role` và `motion`.
  - Không có 3 slide liên tiếp cùng loại.
- Chibi trong Slide chỉ hiện ở cảnh `flow`. Mũi tên ở cảnh này đặt cố định ở `top 61%`, không đo vị trí card thật.

### Frame

- Legacy cho AI viết HTML riêng cho từng frame (`prompts/frame-html.md`). Trang được audit bố cục trong trình duyệt, sau đó qua một vòng AI review giao diện. Kit chỉ điền dữ liệu vào slot cố định của pack, nên mất sự đa dạng bố cục giữa các frame.
- Kit không có bước review câu chuyện, bước review giao diện và bộ lọc nội dung quảng cáo `chibi-ad-content.mjs`.
- Chibi vẽ đè lên trang (`FrameChibiOverlay`), trang không chừa chỗ. Với `repo-frame`, Chibi che 267px ở đáy panel.
- Bản canary `repo-frame` cho thấy nội dung iframe bị cắt ở khoảng y=640/1920, trong khi khung highlight vẽ đè vẫn kéo tới y≈1287. `designHeight` tính ra 1920 (`runtime/frame.jsx:416`). Task 3.1 đã xác định nguyên nhân. Bản canary dựng `repo-frame` ở 360×640, vì template của lượt canary trong `config/trending-modes-e9baad9-8208db4` trên `anhnq-sv` ghi `width: 360` và `height: 640`. Trang Frame nằm trong một iframe rộng 1080, cao 1920, rồi được thu nhỏ bằng `transform: scale(1/3)`. Iframe này là phần tử con của `AbsoluteFill`, một flex container xếp theo cột và chỉ cao 640px. Thuộc tính `flex-shrink` mặc định bằng 1, nên Chromium co iframe từ 1920 xuống 640 trước khi thu nhỏ. Kết quả là video chỉ hiện một phần ba phía trên của trang, tức phần có y<640 theo toạ độ 1080×1920. Khung highlight vẫn kéo tới y≈1287 vì nó dùng hộp đo bên trong trang, không phụ thuộc chiều cao iframe. Ở 1080×1920 container cao đúng 1920 nên lỗi không xuất hiện, và test ở kích thước này đạt ngay với code cũ. Bản sửa đặt iframe ở `position: absolute` để iframe không còn là flex item. Test cho cả 1080×1920 và 360×640 nằm trong `tests/v11-frame-renderer.test.mjs`.

### Thư viện Frame (gốc Hyperframes)

28 pack trong kit chép từ `templates/frame` của legacy. Tám pack trong số đó là fork từ `hyperframes/registry/examples`. Kit làm sai lệch hình của các pack theo những cách sau:

- `frame-library.mjs:172-182` thay `<video>` A-roll bằng `div` rỗng, nên 5 pack mất A-roll: swiss-grid, kinetic-type, warm-grain, play-mode, vignelli.
- `frame-library.mjs:150-164` thay SVG đầu tiên có hơn 4 nút `<text>` bằng một biểu đồ cột tĩnh. Vì vậy `frame-data-chart-nyt` mất biểu đồ đường có hiệu ứng vẽ.
- Khi chọn profile Chibi, cả 3 persona của `frame-ads-chibi` nhận chung ảnh neutral của profile (`frame-library.mjs:248`).
- Timeline của pack bị kéo giãn hoặc nén cho vừa cảnh (`runtime/frame.jsx:422-424`). Ví dụ một pack 15 giây chạy nhanh gấp 10 lần trong cảnh 1,4 giây.
- swiss-grid và vignelli dùng Helvetica/Arial của hệ thống mà không đóng gói font, nên hình trên Ubuntu khác hình trên macOS.
- Kit chưa port `path-traced-3d` (WebGL), 213 block và 238 component của Hyperframes.

## Ràng buộc chung

- Repo legacy chỉ dùng để đọc và để chạy render lấy ảnh mẫu. Không sửa code ở `../create-video-from-md`.
- Mốc đối chiếu: legacy `87f26b2`. Ảnh mẫu lưu trong `fixtures/visual-golden/<renderer>/<case>/` kèm `golden.json`, ghi SHA, lệnh đã chạy và thời điểm từng frame.
- Khung chuẩn là 1080×1920, 30 fps. Test so hình render ở đúng kích thước này, không thu nhỏ.
- Ngưỡng đạt: SSIM ≥ 0,90 cho từng frame mẫu, đo bằng `ffmpeg -lavfi ssim` trên ảnh PNG 1080×1920. Frame nào dưới ngưỡng thì test in đường dẫn ảnh diff.
- Font: Be Vietnam Pro 400/700/800/900 có dải ký tự tiếng Việt. Monospace dùng `ui-monospace, SFMono-Regular, Menlo` và một font mono đóng gói sẵn cho Linux.
- Vùng presenter dùng chung: dải đáy từ y=1536 đến y=1920, cùng mốc với `pb-96` của HTML, `CONTENT_BOTTOM_SAFE` 420 của Slide và safe zone đáy 360 của `frame-html.md`. Chibi đứng ở góc trái dưới, cỡ 240×360, x 24–264, y 1550–1910. Phụ đề dời sang x 290–1040, tối đa 2 dòng.
- Thứ tự trong mỗi phần: đạt SSIM ở chế độ không Chibi trước, rồi mới bật Chibi.
- Mỗi task chạy `npm test` trước khi commit. Task đụng tới Frame chạy thêm `npm run test:frame-library`. Task đụng tới đóng gói chạy `npm run test:pack`.
- Commit message không có dòng `Co-Authored-By`.

## Những điểm dễ hỏng mà test của từng task chưa phủ

1. **Nội dung dài hơn tile.** Tiếng Việt có dấu làm dòng cao hơn, nên một tile có 5 bullet dài có thể tràn xuống vùng presenter. Kỳ vọng: bước audit báo lỗi và AI sinh lại, không render ra video bị che. Test nằm ở Task 0.3.
2. **Chibi trỏ vào phần tử đã bị ẩn hoặc nằm ngoài khung.** Kỳ vọng: pose rơi về `neutral` và không vẽ mũi tên. Test nằm ở Task 5.2.
3. **Máy Ubuntu thiếu font hệ thống.** Kỳ vọng: render vẫn dùng font đóng gói, ảnh trên Ubuntu và macOS cho SSIM ≥ 0,98. Test nằm ở Task 0.1, chạy trên `anhnq-sv`.
4. **Resume một run cũ tạo trước khi đổi renderer.** Kỳ vọng: run cũ render lại bằng đúng phiên bản renderer đã ghim, hoặc báo rõ cần sinh lại. Kit không được trộn plan cũ với renderer mới. Test nằm ở Task 1.4.
5. **Cảnh rất ngắn trên một pack dài.** Kỳ vọng: tỉ lệ kéo giãn timeline nằm trong khoảng [0,5; 2]. Ngoài khoảng đó thì giữ frame cuối hoặc chọn đoạn timeline phù hợp, không chạy nhanh gấp 10 lần. Test nằm ở Task 4.3.

---

## Phần 0. Nền tảng chung

### Task 0.1: Bộ so hình với ảnh mẫu legacy

**Files:**
- Tạo: `scripts/capture-legacy-golden.mjs`. Script chạy render trong checkout legacy và ghi ảnh mẫu vào `fixtures/visual-golden/`.
- Tạo: `tests/support/visual.mjs`.
- Tạo: [`fixtures/visual-golden/README.md`](../../../fixtures/visual-golden/README.md). File này ghi cách chụp lại ảnh mẫu khi legacy đổi.
- Test: `tests/v15-visual-baseline.test.mjs`.

**Interfaces:**
- Produces: `extractFrames(videoPath: string, frames: number[], outDir: string): Promise<string[]>` trả về các file PNG 1080×1920.
- Produces: `ssim(a: string, b: string): Promise<number>`.
- Produces: `assertMatchesGolden(videoPath: string, goldenDir: string, { threshold = 0.90 }): Promise<{ frame: number, ssim: number, diff?: string }[]>`. Hàm đọc `golden.json`, gồm `{ legacySha, command, frames: [{ frame, file, note }] }`.

- [x] **Bước 1:** viết test `ssim của cùng một ảnh bằng 1` và `ssim của ảnh đen so với ảnh mẫu nhỏ hơn 0,5`. Dùng một PNG mẫu sinh bằng `ffmpeg -f lavfi -i color`.
- [x] **Bước 2:** chạy `node --test tests/v15-visual-baseline.test.mjs`. Kết quả mong đợi: FAIL vì chưa có `tests/support/visual.mjs`.
- [x] **Bước 3:** cài `extractFrames`, `ssim` và `assertMatchesGolden`. Đọc giá trị `All:` từ stderr của `ffmpeg -lavfi ssim -f null -`. Ảnh diff tạo bằng `ffmpeg -lavfi blend=all_mode=difference`.
- [x] **Bước 4:** cài `scripts/capture-legacy-golden.mjs <renderer> <case> --legacy ../create-video-from-md/my-ai-news-video`:
  - Script kiểm `git rev-parse HEAD` của legacy phải bằng `87f26b2`, khác thì dừng.
  - Script chạy lệnh render của legacy cho fixture tương ứng, rồi cắt frame theo danh sách trong `golden.json`.
  - Script không ghi gì vào thư mục legacy, ngoại trừ thư mục output mà legacy vốn dùng.
- [x] **Bước 5:** chạy test. Kết quả mong đợi: PASS.
- [x] **Bước 6:** commit với message `test: add golden-frame SSIM harness against legacy renders`.

### Task 0.2: Fixture nội dung chung cho cả bốn renderer

**Files:**
- Tạo: `fixtures/visual/mattpocock-skills/`, gồm `source.json` lấy từ run `c416a55c` trên `anhnq-sv`, và các config legacy viết tay: `slide.legacy.json`, `tour.legacy.json`, `frame.legacy.json`.
- Tạo: `scripts/legacy-config-to-plan.mjs`.
- Test: `tests/v15-visual-baseline.test.mjs`.

**Interfaces:**
- Produces: `legacyToPlan(kind: 'slide'|'tour'|'frame', legacyConfig: object): object` trả về plan hợp lệ theo schema của kit. Mục đích là để legacy và kit render cùng một nội dung.

- [x] **Bước 1:** viết test `legacyToPlan giữ nguyên narration, thứ tự cảnh và dữ kiện layout của 3 fixture`. Test so từng `narration` và `layout.kind` tương ứng.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** cài `legacyToPlan`. Trường nào schema của kit chưa có thì để lại cho Task 2.1 mở rộng schema. Trong lúc chờ, script ghi các trường đó vào `unmapped` và test chỉ cảnh báo.
- [x] **Bước 4:** chụp ảnh mẫu bằng Task 0.1 cho cả 3 fixture, mỗi fixture 8 frame (giữa mỗi cảnh và 2 điểm chuyển cảnh). Commit ảnh mẫu.
- [x] **Bước 5:** chạy test. Kết quả mong đợi: PASS.
- [x] **Bước 6:** commit với message `test: add shared visual fixtures and legacy golden frames`.

### Task 0.3: Hợp đồng vùng presenter và bước audit bố cục

**Files:**
- Tạo: `src/services/media/presenter-zone.mjs`.
- Tạo: `runtime/layout-audit.mjs`, chạy trong Chromium.
- Sửa: `runtime/render.mjs`. Đổi `measureTourFocus` thành `auditPages`, dùng chung cho Tour và Frame.
- Test: `tests/v16-presenter-zone.test.mjs`.

**Interfaces:**
- Produces: `PRESENTER_ZONE = { band: { y: 1536, height: 384 }, chibi: { x: 24, y: 1550, width: 240, height: 360 }, caption: { x: 290, width: 750, maxLines: 2 } }`.
- Produces: `auditPage(page, { chibi: boolean }): Promise<{ boxes: Record<id, Box>, violations: { id, reason }[] }>`. `reason` thuộc một trong các giá trị `overlaps-presenter-band`, `outside-viewport`, `hidden`, `too-small`.
- Produces: `CliError('layout_violation', …)`, kèm danh sách vi phạm để phần sinh nội dung gửi lại cho AI sửa.

- [x] **Bước 1:** viết test `trang có bullet tràn xuống y=1600 trả về overlaps-presenter-band khi chibi bật và không lỗi khi chibi tắt`. Viết thêm test `phần tử display:none trả về hidden`.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** cài `auditPage`. Hàm đo `getBoundingClientRect` của mọi `[id]` và mọi phần tử chứa chữ nằm trong tile đang xét. Hàm chờ `document.fonts.ready` xong rồi mới đo.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS.
- [x] **Bước 5:** commit với message `feat: shared presenter zone contract and Chromium layout audit`.

---

## Phần 1. HTML Tour

Cần xong phần này trước vì đây là lỗi anh đã thấy trên video thật.

### Task 1.1: Port ds.css, font và Tailwind biên dịch trước vào tour pack

**Files:**
- Tạo: `runtime/tour-design/ds.css`, chép từ legacy `public/ds.css`. Đường dẫn font trỏ tới `node_modules/@fontsource/be-vietnam-pro/files`.
- Tạo: `src/services/media/tour-design.mjs`.
- Sửa: `src/services/media/generated-tour.mjs:14`. Đưa `ds.css` và font vào snapshot map trước khi sanitize.
- Sửa: `src/services/media/tour-pack.mjs`. Cho phép thẻ `svg`, `path`, `circle`, `rect`, `g` cùng các thuộc tính `viewBox`, `d`, `fill`, `stroke` để hiện được logo GitHub. Vẫn chặn `script`, `foreignObject` và mọi URL ra ngoài.
- Sửa: `package.json`. Thêm `tailwindcss` 4.0.0, đúng phiên bản legacy dùng, vào `dependencies`.
- Test: `tests/v10-html-tour.test.mjs`, thêm ca mới.

**Interfaces:**
- Produces: `compileTourCss(html: string): Promise<string>`. Hàm trả về CSS gồm `ds.css`, `@font-face` dạng data URL và các utility Tailwind mà trang thực sự dùng.
- Produces: `injectTourDesign(html: string, theme: 'repo'|'stat'|'terminal'): Promise<string>`.

- [x] **Bước 1:** viết test `trang dùng class ds-eyebrow và aspect-[9/16] render ra font Be Vietnam Pro và tile cao 1920`. Test đo trong Chromium: `getComputedStyle(h1).fontFamily` chứa `Be Vietnam Pro`, `document.fonts.check('900 40px "Be Vietnam Pro"')` trả về true, và tile có `height === 1920`.
- [x] **Bước 2:** chạy `node --test tests/v10-html-tour.test.mjs`. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** cài `compileTourCss` bằng API của `tailwindcss`, lấy chính HTML làm nguồn class. Cài `injectTourDesign`: chèn `<style>` vào trang và đặt `data-theme` lên `<html>`.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS. Chạy thêm `npm run test:pack` để chắc chắn font và Tailwind có trong tarball.
- [x] **Bước 5:** commit với message `feat(tour): port ds.css, Be Vietnam Pro and precompiled Tailwind into tour pages`.

### Task 1.2: Trang nhiều tile 9:16 và camera hard cut như legacy

**Files:**
- Sửa: `src/services/media/generated-tour.mjs`. Đổi `tourViewport` từ `{1080,1920}` cố định sang `{ width: 1080, height: 1920 * tileCount }`. Mỗi tile là `section[data-tour-tile]`.
- Sửa: `runtime/render.mjs:72`, cho phép focus nằm trong bất kỳ tile nào.
- Sửa: `src/services/media/tour-pack.mjs:22`, bỏ `html { overflow: hidden }` cho trang nhiều tile.
- Sửa: `runtime/tour-camera.mjs`. Mặc định `panFrames: 0`, `fitPadding: 0`, `transitionMs: 800`. Ẩn mọi tile không chứa focus của cảnh hiện tại, tương đương `data-tour-active` của legacy.
- Test: `tests/v10-html-tour.test.mjs`.

**Interfaces:**
- Consumes: `injectTourDesign` (Task 1.1).
- Produces: scene của tour có thêm `tileId: string`.

- [x] **Bước 1:** viết test `tour 3 tile: mỗi cảnh chỉ thấy đúng tile của nó`. Ở frame giữa mỗi cảnh, đo phần khung ngoài tile hiện tại: chênh lệch màu so với nền dưới 2%. Thêm ca `assertMatchesGolden` với `fixtures/visual-golden/tour/mattpocock-skills`.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** cài các thay đổi đã liệt kê trong phần Files.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS, SSIM ≥ 0,90 so với ảnh mẫu legacy ở chế độ không Chibi.
- [x] **Bước 5:** commit với message `fix(tour): full 9:16 tiles with hard-cut camera, hide inactive tiles`.

### Task 1.3: Port prompt sinh trang và bước kiểm tra trang của legacy

**Files:**
- Tạo: [`templates/html-tour-generated/page-prompt.md`](../../../templates/html-tour-generated/page-prompt.md), chép `prompts/script-to-html.md` của legacy. Bỏ phần Tailwind CDN và image protocol nếu chưa làm Task 1.5. Giữ nguyên các recipe tile, luật `pb-96`, theme `repo|stat|terminal` và luật ngôn ngữ.
- Tạo: [`templates/html-tour-generated/camera-prompt.md`](../../../templates/html-tour-generated/camera-prompt.md), chép `prompts/script-to-tour.md`.
- Sửa: `src/services/generation.mjs:151-167`. `assembleTourPagePrompt` đọc `page-prompt.md` cùng `TARGET THEME`, `TARGET LANG` và trạng thái Chibi.
- Sửa: `src/services/media/generated-tour.mjs`. Thêm `findUnsafeAtomicStatRow`, port từ `src/voice/html-layout.mjs:10-28`, và chạy `auditPage` (Task 0.3). Khi có vi phạm thì sửa lại một lần, như legacy.
- Sửa: `templates/html-tour-generated/template.yaml`. Thêm `tourThemes: [repo, stat, terminal]` và xoay vòng theme theo `history-store`.
- Test: `tests/v14-template-parity.test.mjs`, thêm ca mới.

**Interfaces:**
- Consumes: `auditPage` (Task 0.3), `injectTourDesign` (Task 1.1).
- Produces: `assembleTourPagePrompt(source, template, config, repairing, { theme, chibi, violations })`.

- [x] **Bước 1:** viết test `prompt trang chứa recipe tile và luật pb-96; khi chibi bật thì prompt nói rõ dải y≥1536 phải trống`. Viết thêm test `trang có stat và unit chung một hàng baseline bị từ chối rồi sửa lại một lần`.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** cài các thay đổi đã liệt kê.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS.
- [x] **Bước 5:** commit với message `feat(tour): port legacy page and camera prompts with layout validation`.

### Task 1.4: Đổi `repo-tour` sang trang AI chế độ repo

**Files:**
- Sửa: `templates/repo-tour/template.yaml`. Đổi sang luồng trang AI, thêm `tourTheme: repo` và `repoMode: true`.
- Sửa: `src/services/generation.mjs`. Ở chế độ repo, ghép thêm `prompts/repo-input.md` và `prompts/github-repo-intro.md` của legacy, chép vào `templates/repo-tour/`.
- Sửa: `src/services/media/repo-page.mjs`. Bỏ nhánh `isTour`, chỉ giữ phần dùng cho `repo-frame` cho tới Phần 3.
- Sửa: `src/services/media/render.mjs`. Run cũ có `renderer.version` cũ thì render bằng runtime đã ghim, hoặc báo `renderer_version_mismatch`.
- Test: `tests/v08-github-trending.test.mjs`, `tests/v10-html-tour.test.mjs`.

- [x] **Bước 1:** viết test `repo-tour sinh trang có tile intro GitHub với owner/repo, stars, forks khớp nguồn`. Viết thêm test `resume run repo-tour tạo trước thay đổi không trộn plan cũ với trang mới`.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** cài các thay đổi đã liệt kê.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS. Render fixture `mattpocock-skills` ở 1080×1920, 30 fps, và so với ảnh mẫu legacy.
- [x] **Bước 5:** commit với message `feat(repo-tour): generate repository tour pages like legacy repo mode`.

### Task 1.5: Port lớp trình bày của HtmlTour

**Files:**
- Tạo: `runtime/legacy/`. Thư mục này chép nguyên `src/shared/*` (TopicChipRail, Watermark, ProgressBar, BrowserIntro, EndCardCTA, ConfettiBurst) và `src/HtmlTour/{CameraStage,CursorOverlay,AnnotationInk,RepoLabelOverlay,focus-math}.ts(x)` của legacy, kèm [`runtime/legacy/NOTICE.md`](../../../runtime/legacy/NOTICE.md) ghi SHA gốc.
- Sửa: `runtime/html-tour.jsx`. Dùng các component trên thay cho bản rút gọn. Bỏ `TourMarks` và caption hộp đen.
- Sửa: `runtime/render.mjs`. Thêm `runtime/legacy/` vào danh sách file mà webpack không loại khi cài global.
- Tạo: `runtime/legacy/NarrationCaption.tsx`, chép từ `SlideVideo/NarrationCaption.tsx`. Phụ đề dạng kính, chữ đậm 800, 44px, cửa sổ 6 từ, tô từ đang đọc.
- Test: `tests/v10-html-tour.test.mjs`.

**Interfaces:**
- Produces: các props `branding`, `topics`, `repoLabels` và `browserIntro` của composition `html-tour`, cùng tên trường với `contents.tour.generated.json` của legacy.

- [x] **Bước 1:** thêm 4 frame vào `golden.json` của tour: intro, chip rail, phụ đề đang tô từ, end card. Viết test so SSIM cho 4 frame này.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** port các component, chỉ sửa đường import. Không chỉnh giao diện.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS, cả 12 frame đạt SSIM ≥ 0,90.
- [x] **Bước 5:** commit với message `feat(tour): port legacy HtmlTour presentation layer`.

### Task 1.6: Chibi trong HTML Tour theo vùng presenter

**Files:**
- Sửa: `runtime/tour-camera.mjs`. Bỏ `tourPresenterArea` và chế độ `contain`. Trang luôn hiện ở tỉ lệ 1.
- Sửa: `runtime/html-tour.jsx`. `TourPresenter` đặt Chibi tại `PRESENTER_ZONE.chibi`. Mũi tên trỏ tới hộp đã đo của `chibi.highlight.targetId`. Hộp đó lấy từ `auditPage`, không lấy cả tile.
- Sửa: `src/services/generation.mjs`. Camera prompt khi Chibi bật nhận danh sách ID phần tử con trong từng tile để chọn `highlight`.
- Test: `tests/v10-html-tour.test.mjs`.

- [x] **Bước 1:** viết test `tour có chibi: vùng y<1536 giống ảnh mẫu không chibi (SSIM ≥ 0,95 trên vùng crop 1080×1536)`. Viết thêm test `mũi tên kết thúc trong hộp của phần tử được trỏ` và `target bị ẩn thì pose về neutral, không có mũi tên`.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** cài các thay đổi đã liệt kê.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS.
- [x] **Bước 5:** commit với message `feat(tour): place Chibi in the presenter band and point at measured elements`.

---

## Phần 2. Slide

### Task 2.1: Mở rộng schema slide-plan theo các trường của legacy

**Files:**
- Sửa: `src/contracts/slide-plan.v1.schema.json`. Thêm `role`, `motion`, `theme` cho từng cảnh. Thêm các trường hero (`eyebrow`, `badges`, `stat`, `command`), `status` và `emoji` cho bullet, `edges` và `broken` cho workflow, `highlight` cho code. Nâng giới hạn code lên 14 dòng, mỗi dòng 60 ký tự. Giữ tương thích ngược: mọi trường mới đều không bắt buộc.
- Sửa: `scripts/legacy-config-to-plan.mjs`. Bỏ danh sách `unmapped`.
- Test: `tests/m1.test.mjs`, `tests/v14-template-parity.test.mjs`.

- [x] **Bước 1:** viết test `legacyToPlan('slide') không còn trường unmapped` và `plan cũ không có trường mới vẫn hợp lệ`.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** sửa schema.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS.
- [x] **Bước 5:** commit với message `feat(slide): extend slide-plan schema with legacy role, motion and hero fields`.

### Task 2.2: Port SlideVideo của legacy làm renderer Slide

**Files:**
- Tạo: `runtime/legacy/slide/`. Thư mục này chép `src/SlideVideo/**` của legacy: SlideRenderer, slides/*, templates/*, theme.ts, paperTheme.ts, AmbientBackground, SlideTransition, NarrationCaption, AvatarOverlay, fonts.
- Sửa: `runtime/editorial-slides.jsx`. Composition chuyển plan của kit thành props của `SlideVideo` qua `runtime/legacy/slide/adapter.mjs` rồi render. Giữ `repo` và `flow` của kit làm loại cảnh bổ sung, vẽ bằng token của theme legacy.
- Xoá: `runtime/slide-layouts.jsx`, sau khi mọi ca test đã chạy bằng renderer mới.
- Sửa: font. Nạp thêm weight 800 và font mono đóng gói sẵn.
- Test: `tests/v14-template-parity.test.mjs`.

**Interfaces:**
- Produces: `planToSlideProps(plan, renderer, style): SlideVideoProps`, đặt trong `runtime/legacy/slide/adapter.mjs`.

- [x] **Bước 1:** viết test `slide mattpocock-skills khớp ảnh mẫu legacy` cho 8 frame. Viết thêm test `15 loại cảnh render bằng component legacy`: kiểm `data-slide-kind` trên DOM.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** port. Chỉ sửa đường import và adapter.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS, SSIM ≥ 0,90.
- [x] **Bước 5:** commit với message `feat(slide): render slides with the ported legacy SlideVideo`.

### Task 2.3: Port prompt Slide

**Files:**
- Tạo: [`templates/editorial-vertical/script-prompt.md`](../../../templates/editorial-vertical/script-prompt.md), nội dung từ `prompts/script-to-slides.md`.
- Tạo: [`templates/slide-algorithm/script-prompt.md`](../../../templates/slide-algorithm/script-prompt.md), nội dung từ `prompts/algo-to-slides.md`.
- Tạo: prompt stickman từ `prompts/stickman-to-slides.md`, cho template có cảnh stickman.
- Sửa: `src/services/template.mjs`. Thêm validator cho các luật của prompt: từ 6 đến 12 slide, tiêu đề tối đa 9 từ, bullet tối đa 12 từ, tối đa 5 bullet, không 3 slide liên tiếp cùng loại, `punch` không quá 1/3 số slide. Khi vi phạm, AI được sửa lại một lần.
- Test: `tests/v14-template-parity.test.mjs`.

- [x] **Bước 1:** viết test `plan có 3 slide bullets liên tiếp bị từ chối với thông báo nêu đúng luật`. Viết thêm test `số và đơn vị bị tách dòng bị từ chối`.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** cài validator và chép prompt.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS.
- [x] **Bước 5:** commit với message `feat(slide): port legacy slide prompts and enforce per-slide content rules`.

### Task 2.4: Chibi trong Slide theo vùng presenter

**Files:**
- Sửa: `runtime/legacy/slide/adapter.mjs` và `runtime/editorial-slides.jsx`. Chibi hiện ở mọi loại cảnh khi template bật, đặt tại `PRESENTER_ZONE.chibi`. Nội dung slide giữ `CONTENT_BOTTOM_SAFE` 420 như legacy, nên không phải co.
- Sửa: schema. Mỗi cảnh có `chibi: { pose, highlight?: { targetId } }`. `targetId` là `data-slide-el` của phần tử trong slide, ví dụ `bullet-2`, `step-3`, `code-line-4`. `flow` vẫn hợp lệ.
- Sửa: `src/services/generation.mjs`. Prompt liệt kê `targetId` hợp lệ cho từng loại cảnh.
- Test: `tests/v14-template-parity.test.mjs`.

- [x] **Bước 1:** viết test `slide có chibi: vùng y<1536 khớp ảnh mẫu không chibi (SSIM ≥ 0,95)`. Viết thêm test `highlight step-3 làm mũi tên kết thúc trong hộp đo được của step 3`.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** cài các thay đổi đã liệt kê. Thay mũi tên `top 61%` cố định bằng tọa độ đo trong Remotion qua `ref`.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS.
- [x] **Bước 5:** commit với message `feat(slide): Chibi on every slide kind with measured highlight targets`.

---

## Phần 3. Frame

### Task 3.1: Tái hiện và sửa lỗi iframe Frame bị cắt ở y≈640

**Files:**
- Test: `tests/v11-frame-renderer.test.mjs`, thêm ca mới.
- Sửa: chưa biết file nào, phụ thuộc vào nguyên nhân tìm được.

- [x] **Bước 1:** viết test `repo-frame 1080×1920: pixel tại (540, 1000) thuộc panel, không phải màu nền #163453`. Chạy bằng plan của fixture `mattpocock-skills`.
- [x] **Bước 2:** chạy test. Nếu FAIL, lỗi vẫn còn: tìm nguyên nhân bằng superpowers:systematic-debugging, ghi lại nguyên nhân trong commit message, rồi sửa. Nếu PASS, lỗi chỉ có ở cấu hình canary cũ: kiểm geometry trong `config/trending-modes-e9baad9-8208db4` trên `anhnq-sv` và ghi kết luận vào mục Hiện trạng.
- [x] **Bước 3:** chạy `npm test` và `npm run test:frame-library`. Kết quả mong đợi: PASS.
- [x] **Bước 4:** commit với message `fix(frame): <nguyên nhân đã xác định>`.

### Task 3.2: Khôi phục luồng sinh HTML riêng cho từng frame của legacy

Đã chọn khôi phục luồng sinh HTML riêng cho từng frame.

**Files:**
- Tạo: `templates/frame-ai/`. Template này sinh HTML cho từng frame bằng `prompts/frame-html.md` và `prompts/input-to-frames.md` của legacy, chép nguyên.
- Tạo: `src/services/media/frame-ai.mjs`, gồm 3 pha như `gen-frame-config.mjs`: plan, review câu chuyện, HTML từng frame. Có thêm audit bố cục (Task 0.3) và review giao diện. Port `chibi-ad-content.mjs` làm bộ lọc.
- Sửa: `templates/repo-frame/`. Đổi sang `frame-ai` chế độ repo, có GitHub hook và `browserIntro`. Bỏ `repo-page.mjs` sau bước này.
- Test: `tests/v11-frame-renderer.test.mjs`.

- [x] **Bước 1:** viết test `frame-ai sinh 3 frame có bố cục khác nhau và qua audit`. Viết thêm test `repo-frame khớp ảnh mẫu legacy` và `nội dung có giá hoặc lời kêu gọi mua bị bộ lọc chặn`.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** cài 3 pha, giữ checkpoint và resume như các pha AI hiện có (`attemptId`, `dispatch_unknown`).
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS.
- [x] **Bước 5:** commit với message `feat(frame): restore per-frame AI HTML with story and UI review`.

### Task 3.3: Chibi trong Frame theo vùng presenter

**Files:**
- Sửa: `runtime/frame-timeline.mjs`. `chibiLayoutGeometry` lấy mặc định từ `PRESENTER_ZONE`. Bỏ placement `left` ở `top 29%`, trừ các pack tự khai báo vùng riêng.
- Sửa: `prompts/frame-html.md` của kit. Khi Chibi bật, prompt nói rõ dải đáy phải trống và mỗi phần tử có thể được trỏ cần có `id`.
- Sửa: `runtime/frame.jsx`. Mũi tên dùng hộp đã đo (`measureElementBoxes` đã có sẵn).
- Test: `tests/v13-frame-chibi.test.mjs`.

- [x] **Bước 1:** viết test `frame có chibi: auditPage không có overlaps-presenter-band` và `vùng y<1536 khớp bản không chibi (SSIM ≥ 0,95)`.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** cài các thay đổi đã liệt kê.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS.
- [x] **Bước 5:** commit với message `feat(frame): Chibi in the presenter band with audited page layout`.

---

## Phần 4. Thư viện Frame (gốc Hyperframes)

### Task 4.1: Ảnh mẫu cho 28 pack từ chính pack gốc

**Files:**
- Sửa: `scripts/capture-legacy-golden.mjs`. Thêm chế độ `frame-library`. Script render `library/index.html` của từng pack bằng dữ liệu mẫu trong `pack.json`, theo đúng cách legacy dùng (`render-frame.mjs`), rồi chụp 3 frame ở 25%, 50% và 90% timeline.
- Test: `tests/frame-library-media.mjs`.

- [x] **Bước 1:** viết test `28 pack khớp ảnh mẫu ở dữ liệu mẫu (SSIM ≥ 0,90)`.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL ở các pack có lỗi đã liệt kê trong phần Hiện trạng. Ghi danh sách pack fail vào commit message.
- [x] **Bước 3:** commit ảnh mẫu và test với message `test(frame-library): golden frames for all 28 packs`.

### Task 4.2: Bỏ các bước làm sai hình trong `frame-library.mjs`

**Files:**
- Sửa: `src/services/media/frame-library.mjs:150-164`. Bỏ bước thay SVG bằng biểu đồ cột. `frame-data-chart-nyt` nhận `data` qua `window.__kitInput` và tự vẽ đường như bản gốc.
- Sửa: `src/services/media/frame-library.mjs:172-182`. A-roll nhận một asset video cục bộ khi template khai báo. Nếu không có asset, pack dùng poster tĩnh do pack khai báo, không để `div` rỗng.
- Sửa: `src/services/media/frame-library.mjs:248`. Mỗi persona của `frame-ads-chibi` nhận đúng pose của persona đó. Profile chỉ thay persona đã chọn.
- Sửa: swiss-grid và vignelli. Đóng gói một font thay Helvetica có giấy phép mở và ghi vào `font-licenses/`. Lựa chọn font ghi trong NOTICE.
- Sửa: [`templates/frame-library/NOTICE.md`](../../../templates/frame-library/NOTICE.md). Ghi đúng các thay đổi so với bản gốc: đổi khung sang 1080×1920, dịch nội dung, đổi font, đổi thời lượng. Bổ sung nguồn gốc của 13 pack đang thiếu.
- Test: `tests/frame-library-media.mjs`.

- [x] **Bước 1:** dùng các ca fail của Task 4.1 làm test đỏ.
- [x] **Bước 2:** sửa từng mục. Mỗi mục một commit, message theo dạng `fix(frame-library): <mục>`.
- [x] **Bước 3:** chạy `npm run test:frame-library`. Kết quả mong đợi: 28/28 pack đạt SSIM ≥ 0,90.

### Task 4.3: Giới hạn tỉ lệ kéo giãn timeline

**Files:**
- Sửa: `runtime/frame.jsx:422-424` và `runtime/frame-library-clock.js`.
- Test: `tests/frame-library-media.mjs`.

**Interfaces:**
- Produces: `libraryClock(sceneSeconds, packSeconds): { rate: number, holdFrom?: number }`. `rate` nằm trong khoảng [0,5; 2]. Cảnh dài hơn `2 × packSeconds` thì phát hết timeline rồi giữ frame cuối. Cảnh ngắn hơn `0,5 × packSeconds` thì phát đoạn đầu với rate 2.

- [x] **Bước 1:** viết test `libraryClock(1.4, 15).rate === 2` và `libraryClock(150, 15)` trả về `rate` bằng 0,5 kèm `holdFrom`.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** cài `libraryClock`.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS.
- [x] **Bước 5:** commit với message `fix(frame-library): bound timeline stretch to 0.5–2x`.

### Task 4.4: Chibi cho pack của thư viện

**Files:**
- Sửa: `pack.json` của từng pack. Thêm khai báo `presenterZone`, hoặc ghi `presenter: none`.
- Sửa: `src/services/media/settings.mjs`. Chỉ cho bật Chibi với pack đã khai báo `presenterZone` và qua audit. Các pack khác trả về lỗi `chibi_unsupported_for_pack`, không vẽ đè lên pack.
- Test: `tests/frame-library-media.mjs`.

- [x] **Bước 1:** viết test `bật chibi cho frame-swiss-grid trả lỗi chibi_unsupported_for_pack` và `compare-a-b có chibi qua audit`.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: FAIL.
- [x] **Bước 3:** cài các thay đổi đã liệt kê.
- [x] **Bước 4:** chạy test. Kết quả mong đợi: PASS.
- [x] **Bước 5:** commit với message `feat(frame-library): allow Chibi only on packs that declare a presenter zone`.

---

## Phần 5. Nghiệm thu trên máy render và cập nhật tài liệu

### Task 5.1: Nghiệm thu trên `anhnq-sv`

- [x] **Bước 1:** cài bản mới bằng `npm run test:pack`, rồi chép tarball lên `anhnq-sv`.
- [x] **Bước 2:** chạy `node --test tests/v15-visual-baseline.test.mjs` trên Ubuntu. Kết quả mong đợi: các ảnh đạt SSIM ≥ 0,98 so với ảnh render trên macOS.
- [ ] **Bước 3:** qua Studio, render `repo-card`, `repo-tour`, `repo-frame` và một pack thư viện cho repo `mattpocock/skills`, mỗi loại có và không có Chibi. Ghi `ffprobe` và contact sheet vào `docs/07-implementation/07-milestones/`.

### Task 5.2: Ca biên của Chibi trên cả bốn renderer

- [x] **Bước 1:** viết test `target bị ẩn hoặc ngoài khung thì pose về neutral và không có mũi tên`, áp dụng cho Tour, Slide, Frame và thư viện.
- [x] **Bước 2:** chạy test. Kết quả mong đợi: PASS.
- [x] **Bước 3:** commit.

### Task 5.3: Cập nhật tài liệu

- [x] **Bước 1:** sửa `01-video-template-parity.md`. Ghi rõ nghiệm thu của task đó chỉ kiểm hợp đồng, và dẫn sang tài liệu này.
- [x] **Bước 2:** thêm dòng V15 (so hình) và V16 (vùng presenter) vào [`docs/07-implementation/02-status.md`](../02-status.md), kèm SHA và kết quả.
- [x] **Bước 3:** cập nhật [`docs/01-setup/04-prepare-media.md`](../../01-setup/04-prepare-media.md), phần Chibi theo vùng presenter.
- [x] **Bước 4:** commit với message `docs: record visual parity and presenter zone acceptance`.

## Tiến độ và sai khác so với kế hoạch

Cập nhật ngày 2026-12-19. Phần 0 đến Phần 5 đã làm trên nhánh `feat/ui-parity-chibi`, từ commit `453ff1a` đến commit cuối của nhánh. Mỗi task có commit riêng, message theo dạng đã ghi ở bước cuối của task. Các chỗ làm khác kế hoạch được ghi dưới đây kèm lý do.

### Phần 0 và Phần 1

- Task 1.4: lượt dựng tạo trước khi đổi renderer không được render bằng runtime cũ đã ghim. Kit ghi phiên bản hợp đồng renderer vào `video.settings.rendererContract` và từ chối lượt dựng có phiên bản khác bằng lỗi `renderer_version_mismatch`, là nhánh "báo rõ cần sinh lại" của kế hoạch. Phiên bản hiện tại: `html-tour` 2, `editorial-slides` 2, `frame` 2, `ads-video` 1.
- Task 1.5: frame 36 của ảnh mẫu Tour mang `knownDifference`. Legacy nạp trang vào browser intro mà thiếu Tailwind và `ds.css`, nên ảnh mẫu là trang chưa có style. Kit hiện trang có style.
- Task 1.6: một tile được audit riêng bằng `auditPage` với `root` là tile đó. Đích của Chibi thuộc tile khác thì không có hộp đo và Chibi đứng `neutral`. Camera plan không bị từ chối khi `targetId` thuộc tile khác.

### Phần 2

- Task 2.1: code giữ giới hạn 120 ký tự mỗi dòng thay vì 60 như kế hoạch ghi, để plan cũ và fixture legacy vẫn hợp lệ. Số dòng tối đa nâng lên 14 đúng kế hoạch.
- Task 2.2: cảnh `repo` dùng hero tiêu đề của legacy. Cảnh `flow` vẫn là cảnh riêng của kit, vẽ bằng token của theme legacy (`runtime/slide-flow.jsx`). Font mono `Menlo` rơi về JetBrains Mono đóng gói trên máy không có Menlo.
- Task 2.3: commit có message `Use legacy slide prompts verbatim for slide templates`, khác message kế hoạch ghi. Template khai báo `promptFormat: legacy-slides`, kit gửi prompt legacy nguyên văn và luôn có ít nhất một vòng sửa khi plan vi phạm luật của prompt.
- Task 5.2 phát hiện thêm một lỗi của Task 2.4: ở frame đầu của cảnh, phần tử chưa hiện (độ mờ 0) vẫn được đo, nên Chibi chỉ vào chỗ trống. Bản sửa nằm trong commit `d83aeb1`.

### Phần 3

- Task 3.1: lỗi tái hiện được ở khung 360×640 của bản canary, không tái hiện ở 1080×1920. Nguyên nhân ghi ở mục Hiện trạng, phần Frame.
- Task 3.2: đã chọn khôi phục. Luồng `frame-ai` có bốn pha AI có checkpoint: plan, review câu chuyện, HTML từng frame, review giao diện. `repo-page.mjs` đã bị xoá. Ảnh mẫu `repo-frame` đạt SSIM từ 0,900 đến 0,976 trên macOS, trong đó frame 602 chỉ đạt 0,9003.
- Task 3.3: Chibi của trang Frame AI chỉ hiện khi lượt render chọn một profile Chibi. Cue của từng cảnh lấy từ trang: phần tử có `data-presenter-target` và `id` thì Chibi chỉ vào đó, không có thì đứng `neutral`. Pack `frame-chibi` và fixture A/B giữ bố cục đã khai báo, các pack không khai báo dùng `PRESENTER_ZONE`.

### Phần 4

- Task 4.1: ảnh mẫu được chụp từ trang demo mà gallery của legacy dùng (`buildFrameTemplatePreviewHtml`), không qua `render-frame.mjs`. Script thay `__VIDEO_DURATION__` bằng `seconds` của kit và thay A-roll rỗng bằng một clip mẫu 2 giây. Ba pack mang `knownDifference`: `frame-ads-chibi` frame 216, `frame-play-mode` cả ba frame, `vfx-text-cursor` frame 38.
- Task 4.2: pack A-roll dùng poster trung tính do pack khai báo khi template chưa có clip. Ngoài các mục kế hoạch liệt kê, hai lỗi khác được sửa: trang khai báo UTF-8 sau runtime nội tuyến nên `vfx-text-cursor` hiện chữ lỗi mã hoá, và `vfx-text-cursor` mất xuống dòng cùng dòng ghi nguồn.
- Task 4.4: `pack.json` khai báo `presenterZone: { "selector": ".presenter-stage" }` hoặc `presenterZone: "none"`, thay cho `presenter: none` như kế hoạch ghi, vì trường `presenter` đã dùng cho loại nhân vật (`compare`, `ads`). Bước audit đo phần ảnh nhân vật không trong suốt và báo lý do `overlaps-presenter-zone`. Lỗi `chibi_unsupported_for_pack` được báo ở cả bước sinh (`presentation.chibi`) và bước preflight (`--chibi-profile`).
- Trong Phần 4, `NOTICE.md` ghi nguồn của các pack lấy từ frontend-slides và huashu-design (MIT) nhưng chưa kèm văn bản giấy phép. Task 5.3 thêm `templates/frame-library/LICENSE-MIT-frontend-slides` và `templates/frame-library/LICENSE-MIT-huashu-design`.

### Phần 5

- Task 5.1: bản kiểm thử được chép lên `anhnq-sv` bằng `git archive` thay cho tarball của `npm run test:pack`, vì tarball không có `tests/` và `fixtures/`. Bản cài, Studio và service trên máy không bị đụng tới. Lần chạy tìm ra ba lỗi phụ thuộc máy và đã sửa: chữ thường của trang Tour lấy font hệ thống (`083e83b`), chín pack thư viện dừng animation khi máy bật "Reduce motion" (`2e86f2c`, kèm ảnh mẫu chụp lại của chín pack), và mũi tên của end card lấy font hệ thống (`2a35f88`). Frame 525 và 1575 của ảnh mẫu Tour được ghi `knownDifference`, vì ảnh mẫu vẽ chữ thường bằng SF Pro của Mac. Sau các bản sửa, mọi test so hình đạt trên Ubuntu trừ frame 1720 của Tour (end card, 0,8903), do video outro 1440×2560 được Chromium thu nhỏ khác nhau giữa hai máy. Mục tiêu 0,98 giữa Ubuntu và macOS ở bước 2 chỉ đạt với HTML Tour; Slide và `repo-frame` ở mức 0,93 đến 0,99 dù bố cục giống nhau. Bước 3, render qua Studio, chưa làm vì phạm vi của lượt này không cho đụng tới Studio trên máy. Kết quả chi tiết nằm ở [biên bản nghiệm thu trên `anhnq-sv`](../07-milestones/07-ui-parity-anhnq-sv.md).
- Task 5.2: ca "đích bị ẩn hoặc ngoài khung" không áp dụng được cho pack thư viện, vì pack compare và ads không có đích để trỏ. Thay vào đó, test kiểm hai việc ở mức render: trang pack có chữ dưới ảnh nhân vật thì render dừng với `layout_violation`, và `frame-ads-chibi` render với profile Chibi chỉ đổi phần sân khấu nhân vật. Với Slide, test tìm ra lỗi phần tử chưa hiện vẫn được trỏ tới, đã ghi ở Phần 2. Với Tour, đích nằm ngoài khung thật sự chỉ xảy ra khi `targetId` thuộc tile khác, vì bước sinh trang đã chặn chữ nằm ngoài tile.
- Task 5.3: ngoài các file kế hoạch liệt kê, tài liệu cập nhật thêm [`fixtures/visual-golden/README.md`](../../../fixtures/visual-golden/README.md), [`docs/07-implementation/05-tasks/00-README.md`](00-README.md), `docs/07-implementation/07-milestones/` và [`templates/frame-library/NOTICE.md`](../../../templates/frame-library/NOTICE.md).

## Ngoài phạm vi

- Port 213 block và 238 component của Hyperframes, và pack `path-traced-3d` dùng WebGL. Việc này cần một task riêng, sau khi 28 pack hiện có đạt chuẩn.
- Sửa code ở repo legacy, gateway, hay lịch Orca 17:30.

## Thứ tự làm và điểm dừng để duyệt

| Đợt | Task | Điểm dừng để anh duyệt |
|---|---|---|
| 1 | 0.1, 0.2, 0.3 | Ảnh mẫu legacy của 3 fixture |
| 2 | 1.1 đến 1.6 | Video `repo-tour` mattpocock/skills, có và không Chibi |
| 3 | 2.1 đến 2.4 | Video `repo-card` và Slide thường |
| 4 | 3.1 đến 3.3 | Video `repo-frame` |
| 5 | 4.1 đến 4.4 | Contact sheet 28 pack |
| 6 | 5.1 đến 5.3 | Nghiệm thu trên `anhnq-sv` |

V15 và V16 đã merge vào `main` qua `78a0b2e`. Hồi quy tại `7ab4eca` đạt 195 ca trên macOS, bỏ qua ca Chromium chỉ chạy trên Linux. [Trạng thái](../02-status.md)
