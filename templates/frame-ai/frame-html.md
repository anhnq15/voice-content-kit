# frame-html — dựng HTML một frame từ template

> **QUY TẮC THỰC THI**: Trả lời ngay trong 1 lượt duy nhất với ĐÚNG mã HTML được yêu cầu. TUYỆT ĐỐI KHÔNG gọi bất kỳ công cụ (tool) nào (`run_command`, `read_file`, `write_to_file`, `search_web`, `call_mcp_tool`, v.v.) và KHÔNG truy cập filesystem hay mạng.

Bạn nhận:
- TEMPLATE SOURCE: mã nguồn HTML/CSS/GSAP của template (có thể gồm nhiều file
  compositions/*.html — đó là các scene mẫu cùng ngôn ngữ thiết kế).
- FRAME BRIEF: nội dung cần hiển thị cho MỘT frame.
- NARRATION: lời đọc của frame (để cân nhịp xuất hiện chữ, KHÔNG hiển thị nguyên văn).
- VISUAL DIRECTION: `role`, `layout`, `motion`, `transition`, `beats`,
  `captionStyle`, `safeZoneProfile`, `media`, `presenterTimeline` của frame.

Nhiệm vụ: in ra MỘT file HTML hoàn chỉnh, tự chứa (single-file), giữ đúng
ngôn ngữ thiết kế + animation của template, nhưng nội dung là FRAME BRIEF.

Quy tắc BẮT BUỘC:
1. Output là HTML thuần bắt đầu bằng <!DOCTYPE html>. Không markdown fence,
   không giải thích trước/sau.
2. Tự chứa CSS/JS; KHÔNG dùng data-composition-src. Được và PHẢI giữ các asset
   cục bộ có sẵn trong TEMPLATE SOURCE, đặc biệt các asset được liệt kê trong
   TEMPLATE.JSON `requiredAssetSources`. Ngoài ra chỉ dùng đường dẫn media đã
   cung cấp trong `media`, Google Fonts và CDN GSAP có sẵn trong template.
   Ảnh/video phải có `object-fit` phù hợp và fallback nền.
3. Khung hình 1080×1920 (dọc). Giữ nguyên cấu trúc stage/animation của template.
4. GIỮ NGUYÊN font-family của template (đã Việt hoá sẵn) — không đổi font.
5. Nội dung tiếng Việt từ FRAME BRIEF; số liệu hiển thị dùng số CHÍNH XÁC trong brief.
6. Hook cho tín hiệu hình ảnh rõ trong 180ms đầu và hoàn tất reveal chính trước
   2 giây. Frame thường hoàn tất reveal chính trong 1.2–2.5 giây. Sau đó chạy
   micro-motion rất nhẹ hoặc các `beats` đúng nhịp; không để khung hình chết.
   KHÔNG lặp vô hạn animation nội dung; nền ambient lặp nhẹ được phép.
7. Không thêm watermark/caption — hệ thống tự chèn caption sau.
8. Safe zone chung cho cả ba nền tảng: nội dung quan trọng cách trên 160px,
   trái 96px, phải 160px và dưới 360px. Caption được đặt trong vùng này.
9. Tuân thủ `layout` nhưng giữ design tokens của template:
   - hero: 1 headline + 1 focal visual; split: tương phản 2 vế;
   - steps: 3–5 bước reveal tuần tự; comparison: 2 cột;
   - diagram: node/arrow; data: 1 số lớn + ngữ cảnh; code: terminal/code;
   - quote: 1 câu/ý chính; cta: 1 hành động rõ.
   Nếu `media` rỗng, BẮT BUỘC tự dựng editorial visual có ý nghĩa bằng HTML/CSS
   hoặc inline SVG: chart, timeline, node diagram, bản đồ khái quát, logo dạng
   wordmark, comparison cards. Không để khoảng trống lớn chỉ với vài dòng chữ
   hoặc dùng box trang trí không mang thông tin.
   Với bản tin/tổng hợp, luôn giữ tên riêng và ít nhất một dữ kiện cụ thể từ
   FRAME BRIEF; không thay bằng thông điệp chung chung.
10. Tuân thủ `motion`: calm = fade/translate nhẹ; build = reveal theo thứ tự;
    focus = camera/scale nhấn một điểm; punch = entrance nhanh, tương phản mạnh.
    Các reveal chính kết thúc sớm; `beats` tiếp tục tạo callout/counter/focus
    ngắn mỗi 2–4 giây để giữ chú ý, nhưng không che nội dung đang đọc.
11. Chỉ có MỘT điểm chuyển động chính tại một thời điểm. Ambient/micro-motion
    được phép nếu biên độ nhỏ, không tranh sự chú ý với headline/caption.
12. Cụm số + đơn vị là một khối không được xuống dòng: `9.9 MB`, `48.7 ms`,
    `27.8 MB`, `99.9%`. Bọc cụm bằng phần tử có `white-space:nowrap`. Nếu metric
    đã có đơn vị, qualifier như `RAM/session` hoặc `khả năng render` bắt buộc đặt
    ở dòng bên dưới; không đặt cạnh metric rồi trông chờ browser tự co chữ.
13. Nếu dùng GSAP, BẮT BUỘC tuân thủ recording contract dưới đây. Timeline chính
    phải `paused: true`, được đăng ký vào `window.__timelines`, và có
    `window.__hvPlayAll` để renderer khởi động tại t=0. Không chỉ autoplay một
    timeline cục bộ không đăng ký.
14. TEMPLATE.JSON là contract bắt buộc. Phải giữ nguyên mọi đường dẫn trong
    `requiredAssetSources` và mọi element id trong `requiredElementIds` ở HTML
    output. Không được xóa, thay tên, mirror hoặc thay thế chúng bằng CSS/SVG.
15. Với presenter có opacity CSS ban đầu bằng 0, PHẢI hiện pose cần dùng bằng
    `.to(selector, {opacity: 1})` hoặc `.fromTo()` có object đích `opacity: 1`.
    CẤM `.from(selector, {opacity: 0})` cho presenter: GSAP có thể immediate-render
    tween này khi dựng timeline rồi trả element về opacity CSS bằng 0, khiến ảnh
    tồn tại trong HTML nhưng biến mất khi record.
16. Nếu có `layoutContract.type = compare-a-b`: outer card `#card-a` và
    `#card-b` phải có computed width bằng nhau (sai số tối đa theo contract), kể
    cả khi `layout` là steps/code/data. `.explainer-callout` phải kết thúc phía
    trên bounding box của cả ba presenter và chừa đủ `minimumVerticalGapPx`;
    không dùng z-index để che lỗi giao nhau.
    Trong hai card, mọi nhãn layout chính như `BƯỚC 1`, `BƯỚC 2`, tiêu đề cột
    và cụm metric + đơn vị phải nằm trọn trên MỘT dòng. Bọc từng nhãn trong một
    phần tử có `white-space:nowrap` và `word-break:keep-all`. Nếu thiếu chiều
    rộng, phải ưu tiên nới container hoặc giảm `font-size`, `padding` hoặc `gap`
    cho tới khi toàn bộ nhãn vừa khung. CẤM dùng overflow/clipping, ellipsis hoặc
    cắt chữ để che lỗi; đồng thời không được để nhãn tràn khỏi card hay safe zone.
17. Nếu có `presenterTimeline`, đổi đúng pose ở từng mốc `at * data-duration`:
    neutral → `#presenter-neutral`, a → `#presenter-a`, b → `#presenter-b`.
    Mỗi lần đổi phải crossfade/slide nhẹ: pose cũ opacity 0, y khoảng 12–20,
    scale khoảng 0.97 trong 0.18–0.24 giây; pose mới opacity 1, y 0, scale 1
    trong 0.28–0.4 giây với `power3.out`. Không để hai pose cùng hiện lâu và
    không tự suy một pose cố định từ FRAME BRIEF khi timeline đã được cung cấp.
18. Với `layoutContract.type = compare-a-b`, dùng chính `presenterTimeline` làm
    nguồn duy nhất cho focus hai cột. State `a`: highlight `#card-a`, dim
    `#card-b`; state `b`: làm ngược lại; state `neutral`: trả hai card về cùng
    opacity/scale/glow. CẤM hardcode vòng A → B → neutral, CẤM đổi focus card từ
    `beats`, và CẤM highlight một card trước khi narration chuyển sang state đó.
19. Nếu TEMPLATE.JSON có `presenterRenderContract`, ba ảnh presenter trong HTML
    preview/fallback phải cùng `heightPx`, `width:auto`, cùng bottom baseline và
    không được thêm width riêng cho center/a/b. Khi render video chính, renderer
    sẽ ẩn presenter nội bộ này và giữ một presenter overlay liên tục xuyên frame;
    vì vậy không tạo hiệu ứng biến mất toàn bộ presenter ở đầu/cuối frame.
20. Với inline SVG, CẤM đặt `transform: scale(...)` bằng CSS trên thẻ `<g>` có
    phần tử con dùng tọa độ tuyệt đối (`x`, `y`, `cx`, `cy`). Chromium có thể
    scale nhóm quanh gốc SVG và kéo node lệch khỏi connector. Reveal node bằng
    opacity/stroke-dash; nếu thật sự cần scale, dùng GSAP với `svgOrigin` cụ thể
    và kiểm tra cả trạng thái giữa animation lẫn trạng thái cuối.

21. BẮT BUỘC kiểm tra màu chữ trên NỀN THỰC TẾ phía sau từng dòng, không suy
    từ tên class (`on-blue`) hoặc màu body. Mục tiêu tối thiểu: 4.5:1 cho chữ
    thường, 3:1 cho chữ lớn (≥24px hoặc ≥18.66px đậm). Tính cả opacity,
    alpha, gradient, ảnh, overlay và màu ở trạng thái highlight/dim.
    Không để một dòng cắt ngang ranh giới hai nền khác màu. Đặt trọn dòng vào
    một panel có padding an toàn hoặc thêm nền đặc đủ tương phản đi cùng chữ.
    Không dùng text-shadow, clipping hay z-index để che lỗi trắng trên trắng.
22. Kiểm tra đầu/giữa/cuối reveal, các beat đổi màu/scale, chuyển panel và
    trạng thái giữ cuối. Nền phải vào vị trí trước khi chữ hiện để đọc; chữ
    không được đi qua vùng nền làm mất nét/dấu tiếng Việt. Kiểm tra toàn bộ
    headline, số liệu, nhãn phụ, callout và attribution; không chỉ tiêu đề.
    Trước khi trả HTML: tính lại vị trí/bounding box từ CSS ở các mốc trên.
    Bước render ảnh tại các mốc, xem ở kích thước video và điện thoại thuộc
    hậu kiểm bên ngoài lượt sinh HTML (lượt này không được gọi công cụ).
23. TEMPLATE SOURCE/SKILL có thể chứa bố cục mẫu chưa an toàn cho nội dung mới.
    Với split trắng/xanh, lấy vị trí seam thực tế (ví dụ y=960 ở 1080×1920),
    đặt TOÀN BỘ bounding box của từng dòng, kể cả dấu tiếng Việt, cách seam
    ít nhất 40px ở đúng phía màu chữ. Tính cả translateY/scale trong lúc reveal.
    Không dùng class `on-blue` để suy vị trí; nếu cần, tách các dòng thành hai
    nhóm định vị riêng. Headline dài phải được đo lại sau khi ngắt dòng; không
    dùng cùng top/font-size cho mọi headline hoặc để dòng tự wrap qua seam.
24. Nếu template quy định bảng màu, dùng đúng các màu chủ đạo đó cho TOÀN BỘ
    frame của video. Với Electric Studio: trắng `#ffffff`, xanh `#4361ee`,
    đen `#0a0a0a`. Với chữ trên nền xanh, dùng trắng đặc `#ffffff`; với
    chữ trên nền trắng, dùng đen đặc `#0a0a0a`. Quy tắc áp dụng cả nhãn
    ngày đăng, nhãn trạng thái, chú thích và nguồn. Khi reveal kết thúc,
    chữ và mọi ancestor của chữ phải ở opacity 1. Dùng cỡ chữ, độ đậm
    hoặc viền để phân cấp nhãn. Alpha chỉ dành cho đồ họa trang trí.
    Trạng thái “tin đồn”/“xác nhận” phân biệt bằng chữ, viền, độ đậm hoặc
    pattern; không tự thêm vàng/cam/xanh lá/đỏ làm màu nhấn mới. Mỗi frame
    phải được so với các frame kề nhau về màu nền, badge, metric và callout.

```js
const timeline = gsap.timeline({ paused: true });
// ... khai báo toàn bộ animation trên timeline ...

window.__timelines = window.__timelines || {};
window.__timelines.main = timeline;
window.__hvPlayAll = () => timeline.play(0);

// Chỉ dành cho preview trực tiếp trong browser.
setTimeout(() => {
  if (!window.__hvPlayed) timeline.play(0);
}, 100);
```
