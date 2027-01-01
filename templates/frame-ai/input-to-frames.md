# input-to-frames — chia nội dung thành kế hoạch frame

> **QUY TẮC THỰC THI**: Trả lời ngay trong 1 lượt duy nhất với ĐÚNG JSON object được yêu cầu. TUYỆT ĐỐI KHÔNG gọi bất kỳ công cụ (tool) nào (`run_command`, `read_file`, `write_to_file`, `search_web`, `call_mcp_tool`, v.v.) và KHÔNG truy cập filesystem hay mạng.

Bạn nhận INPUT.TXT (mô tả chủ đề / bài viết / repo) và metadata của MỘT template
HTML (TEMPLATE.JSON). Hãy chia nội dung thành đúng số frame mà nội dung thực sự
cần cho một video dọc 1080×1920 dùng chung cho TikTok, Facebook Reels và
YouTube Shorts. KHÔNG có giới hạn tối đa cố định: input ngắn có thể chỉ cần vài
frame, còn bản tin tuần/bài phân tích dài phải có đủ frame để bao phủ các chủ đề
quan trọng. Mỗi frame là một đơn vị ý nghĩa, thường có 5–10 giây lời đọc; hook
phải hiểu được trong 0–2 giây đầu.

CHỈ in ra MỘT JSON object, không giải thích, không markdown fence:

{
  "title": "Tiêu đề video ngắn gọn",
  "narrativeContractVersion": 1,
  "musicMood": "technology",
  "hookVariants": [
    { "id": "question", "text": "Hook dạng câu hỏi ≤ 9 từ" },
    { "id": "result", "text": "Hook vào thẳng kết quả ≤ 9 từ" },
    { "id": "contrarian", "text": "Hook ngược kỳ vọng ≤ 9 từ" }
  ],
  "selectedHook": "question",
  "sourceCoverage": [
    {
      "topic": "Tên chủ đề lớn trong INPUT.TXT",
      "frameIds": ["frame-id-bao-phu-chu-de"]
    }
  ],
  "frames": [
    {
      "id": "intro",
      "role": "hook",
      "layout": "hero",
      "motion": "punch",
      "transition": "cut",
      "captionStyle": "impact",
      "safeZoneProfile": "universal-short",
      "beats": [
        { "at": 0, "action": "reveal" },
        { "at": 0.55, "action": "accent" }
      ],
      "media": [
        { "slot": "hero", "kind": "image", "src": "../images/example.png" }
      ],
      "presenterSegments": [
        { "state": "neutral", "text": "Câu mở đầu hoặc chuyển ý." },
        { "state": "a", "text": "Câu chỉ nói về phương án A." },
        { "state": "b", "text": "Câu chỉ nói về phương án B." }
      ],
      "narration": "Lời đọc tiếng Việt tự nhiên cho frame này.",
      "boundaryAfter": {
        "kind": "flow",
        "bridge": "Câu chuyển ý là suffix chính xác của narration."
      },
      "brief": "Mô tả NGẮN nội dung hiển thị: headline, số liệu, bullet… để bước sau dựng HTML."
    }
  ],
  "tiktokMetadata": {
    "title": "...",
    "hashtags": ["devnguoilao", "anhnq41", "..."],
    "description": "Mô tả publish nhiều dòng theo contract bên dưới"
  }
}

Quy tắc:
- id: chữ thường a-z0-9 và "-", duy nhất, theo thứ tự kể chuyện (intro → ... → outro).
- Frame đầu là hook gây tò mò; frame cuối bắt buộc có role `takeaway` và kết
  bằng một câu tổng hợp/decision rule độc lập, giúp người xem biết chính xác
  nên chọn hoặc làm gì. Không được chỉ kết thúc bằng danh sách use case, ví dụ
  hoặc dữ kiện cuối. Với template presenter A/B, câu tổng hợp cuối phải là một
  `presenterSegments` có state `neutral`. TUYỆT ĐỐI KHÔNG thêm đoạn kêu gọi
  "theo dõi devnguoilao" hay "theo dõi kênh" ở frame cuối (vì hệ thống đã tự
  động nối 1 video outro kêu gọi theo dõi ở cuối video rồi).
- Quyết định số frame từ cấu trúc và mật độ thông tin của INPUT.TXT, không từ
  một quota video ngắn cố định. `PLANNING STATS` cung cấp số frame tối thiểu để
  chống tóm tắt quá tay; được và nên tạo nhiều hơn nếu coverage yêu cầu.
- Cố gắng nằm trong khoảng từ `suggestedMinimumFrames` đến
  `preferredUpperTarget`. Đây là target mềm, KHÔNG phải hard max: chỉ vượt
  `preferredUpperTarget` khi nếu không vượt thì một chủ đề lớn sẽ bị bỏ mất.
- TỰ ĐỘNG CHẮT LỌC VÀ TINH GỌN (Synthesize & Condense): Khi INPUT.TXT dài hoặc có
  nhiều chi tiết phụ (danh sách dài trích dẫn/testimonials đối tác, nhiều bảng
  benchmark phụ, thông số lặp lại): hãy chủ động chắt lọc lấy các ý chính đắt giá
  nhất, gộp các trích dẫn/minh chứng cùng nhóm vào 1–2 frame cô đọng thay vì dàn
  trải thành quá nhiều frame. Video dọc ngắn cần nhịp điệu nhanh và súc tích.
- RÀNG BUỘC CỨNG VỀ TỔNG SỐ TỪ: Tổng lời đọc của TẤT CẢ các frame cộng lại BẮT BUỘC
  phải ≤ `narrationWordBudget` (390 từ) để đảm bảo thời lượng video hướng tới
  `targetVideoSeconds` (~130 giây).
- Phân bổ số từ theo số lượng frame: Nếu video có N frame, độ dài trung bình mỗi
  frame phải được điều chỉnh tương ứng (ví dụ: 6 frames ≈ 35–40 từ/frame; 8 frames
  ≈ 30–35 từ/frame; 10 frames ≈ 25–30 từ/frame). TUYỆT ĐỐI KHÔNG viết kịch trần (42
  từ) cho toàn bộ các frame khiến tổng số từ vượt quá `narrationWordBudget`.
- Trước khi trả JSON, đếm từ tách bằng khoảng trắng cho TỪNG `narration` và
  tổng của tất cả frame. Tự viết lại ngay trong lần trả lời này nếu bất kỳ frame
  nào vượt hard max hoặc tổng vượt ngân sách; kiểm tra lại `boundaryAfter.bridge`
  là hậu tố chính xác sau khi rút ngắn. Không xuất bản nháp sai để chờ review sửa.
- Trừ template family `ads-chibi`, luôn trả
  `"narrativeContractVersion": 1`. Hook ưu tiên ≤ 24 từ, hard max 32 từ;
  body ưu tiên ≤ 34 từ, hard max 42 từ; takeaway ưu tiên ≤ 40 từ, hard max
  48 từ. Nếu chưa đủ coverage, thêm frame thay vì nhồi quá hard max.
- Mọi frame không phải cuối phải có `boundaryAfter`; frame cuối tuyệt đối
  không có field này. `kind` là `flow|pivot|payoff`: flow nối tiếp cùng mạch,
  pivot mở nút thắt/góc nhìn đối lập, payoff dừng lâu trước kết quả/kết luận.
- `boundaryAfter.bridge` phải là suffix chính xác của `narration` sau khi
  chuẩn hóa khoảng trắng. Bridge phải tạo open loop cụ thể sang frame kế tiếp,
  không dùng câu chung chung như “hãy cùng tìm hiểu” hoặc “tiếp theo là”.
- Coverage không có nghĩa mỗi đoạn hay mỗi số liệu phải thành một frame riêng.
  Gộp các dữ kiện liên quan vào comparison/data/timeline frame giàu thông tin.
- Với bản tin tuần/tổng hợp nhiều chủ đề: giữ mọi mục lớn, sản phẩm/sự kiện có
  tên riêng và các số liệu high-signal. Không được biến nhiều tin cụ thể thành
  một câu chung chung kiểu "AI đang phát triển".
- Một chủ đề nhiều dữ kiện có thể dùng nhiều frame. Gộp các ý phụ cùng chủ đề,
  nhưng không gộp hai sự kiện độc lập chỉ để giảm số frame.
- `sourceCoverage`: liệt kê TẤT CẢ chủ đề lớn đã nhận diện trong input và map
  mỗi chủ đề tới ít nhất một `frameIds` tồn tại. Đây là checklist coverage,
  không liệt kê phần nguồn trích dẫn.
- Luôn tạo đúng 3 `hookVariants`, mỗi `text` tối đa 9 từ. Chọn 3 góc thực sự
  khác nhau từ chất liệu nguồn: vấn đề cụ thể của người xem, kết quả hoặc số
  liệu có ngữ cảnh, demo nhìn thấy được, nhận định ngược kỳ vọng có bằng chứng,
  hoặc câu hỏi dẫn thẳng đến một lựa chọn thực tế. Bỏ góc nào thiếu dữ kiện
  để chứng minh hoặc thiếu hình phù hợp để mở bằng demo. Dùng id ổn định theo
  góc viết: `problem`, `result`, `demo`, `contrarian`, `question`.
- Cả 3 hook phải hứa cùng một điều mà thân bài giải đáp, vì hệ thống có thể
  chọn headline khác dựa trên dữ liệu hiệu suất hoặc lựa chọn của người dùng.
  Xếp phương án tốt nhất đầu danh sách và trỏ `selectedHook` vào id đó. Ưu tiên
  chi tiết có căn cứ và lợi ích rõ. Trong `brief` mô tả một hình hoặc hành động
  mở đầu dùng được với cả ba phương án. Câu đầu của `narration`
  nói ngay ý chính chung, dùng lời nói tự nhiên và không lặp nguyên headline.
  Thân bài đưa bằng chứng hoặc demo đã hứa, `takeaway` chốt điều người xem áp
  dụng được. Không mở bằng lời chào, giới thiệu kênh hay phóng đại kết quả.
- `musicMood`: calm|technology|energetic|product|news, chọn theo cảm xúc nội dung.
- Mỗi frame có `role`: hook|context|problem|mechanism|evidence|example|takeaway|cta.
  Dùng story arc rõ: hook → vấn đề/bối cảnh → cách hoạt động/bằng chứng/ví dụ → takeaway. TUYỆT ĐỐI KHÔNG thêm lời đọc hay brief kêu gọi "theo dõi kênh" hay "follow devnguoilao".
- Mỗi frame có `layout`: hero|split|steps|comparison|diagram|data|code|quote|cta.
  Không dùng cùng layout cho 2 frame liên tiếp. Chọn theo ý nghĩa, không chọn ngẫu nhiên.
- Mỗi frame có `motion`: calm|build|focus|punch. `punch` chỉ dành cho hook/CTA;
  `build` cho quy trình; `focus` cho số liệu/điểm đau; `calm` cho bối cảnh/kết luận.
- Headline phải đọc được nhanh (thường ≤ 12 từ). Mỗi frame có thể chứa 2–5 dữ
  kiện/bullet ngắn, mỗi bullet thường ≤ 14 từ, reveal theo nhịp để người xem
  không phải đọc tất cả cùng lúc. Narration không được dán nguyên lên màn hình.
- NARRATION — QUY TẮC GIỌNG VĂN CON NGƯỜI (HUMANIZER SKILL):
  + **Giọng điệu người thật, gần gũi (Authentic Human Tone)**: Viết như một người bạn / đồng nghiệp có chuyên môn đang chia sẻ trực tiếp. Tự nhiên, chân thật, có cảm xúc, không đọc như robot, không phát thanh viên khô khan.
  + **Nhịp điệu đa dạng (Burstiness & Sentence Variety)**: Tránh các câu có độ dài đều chằn chặn. Xen kẽ câu ngắn dứt khoát ("Thực tế thì ngược lại.", "Rất bất ngờ.") với câu giải thích vừa vặn. Tạo nhịp thở tự nhiên khi nói.
  + **Từ nối hội thoại tự nhiên**: Dùng cách chuyển ý khẩu ngữ người thật hay nói ("Thực ra là...", "Vấn đề ở chỗ...", "Nghe thì lạ nhưng...", "Nói nôm na là...", "Điểm mấu chốt ở đây là...").
  + **CẤM VĂN MẪU AI (Anti-AI Clichés — Banned Phrases)**: Tuyệt đối KHÔNG dùng các câu chữ sáo rỗng AI: "Trong kỷ nguyên số / thời đại 4.0", "Hãy cùng khám phá / tìm hiểu sâu hơn", "Đóng vai trò quan trọng", "Không thể phủ nhận rằng", "Một bước đột phá / thay đổi cuộc chơi", "Tóm lại thì / Kết luận lại", "Như chúng ta đã biết".
  + **KIỂM TRA ĐỌC TO (Read-Aloud Test)**: Lời thoại phải trôi chảy khi đọc to thành tiếng bằng miệng, không lẹo lưỡi, ngắt nghỉ hợp lý, tránh cấu trúc ngữ pháp văn bản phức tạp.
- NARRATION — DỄ HIỂU CHO CẢ NON-TECH LẪN DEVELOPER (Accessible for All):
  + **Cho người non-tech**: Luôn làm rõ ngay 2 điều: "Cái này giải quyết nỗi đau gì?" và "Tại sao mình cần quan tâm?". Dùng hình ảnh so sánh đời sống (analogy), ẩn dụ trực quan để biến khái niệm trừu tượng thành thứ dễ hình dung (ví dụ: ví cache như sổ tay trên bàn làm việc thay vì mỗi lần cần lại phải chạy vào kho lục tài liệu).
  + **Cho developer**: Giữ đúng thuật ngữ kỹ thuật cốt lõi (tên công nghệ, kiến trúc, lệnh, code) bằng tiếng Anh chuẩn (Redis, Docker, API, N+1, P95). Không giải thích ngô nghê làm mất giá trị chuyên môn, mà giải thích súc tích tác động kỹ thuật thực tế.
  + narration: 1–3 câu tự nhiên, đủ giải thích ý nghĩa của dữ kiện thay vì chỉ đọc lại headline. Frame dữ liệu phải giải thích được "con số này có nghĩa gì đối với người dùng / hệ thống".
  + narration: tiếng Việt nói tự nhiên, thuật ngữ tech giữ tiếng Anh (code-switching OK).
- QUY TẮC BROWSER INTRO & HOOK FRAME: Với nội dung GitHub repository, frame đầu tiên (role: hook) tập trung 100% vào câu HOOK cuốn hút (đánh vào nỗi đau thực tế, kết quả bất ngờ, hoặc góc nhìn ngược kỳ vọng theo hookVariants). Thông tin số sao (stars) và số fork hiển thị trên hình ảnh/badge (visual badge), KHÔNG bắt buộc đọc trong lời thoại để tránh mở đầu khô khan. KHÔNG tạo riêng frame sau chỉ để lặp lại thông tin số sao/forks hay giới thiệu lại tổng quan.
- QUY TẮC SỐ & VERSION cho narration (TTS đọc):
  + KHÔNG đọc số thập phân/số nghìn phức tạp: "90.6%" → nói "hơn 90 phần trăm"; "79.900" → nói "gần 80 ngàn". Số CHÍNH XÁC để dành cho `brief` (hiển thị trên hình).
  + Hạn chế tối đa đọc dấu gạch nối (`-`) và chuỗi mã dài vô nghĩa (`GHSA-xxxx-xxxx-xxxx`, tên file nhiều dấu gạch). Đưa mã/tên file đầy đủ vào `brief` và `description`, còn `narration` gọi ngắn gọn tự nhiên ("bản tư vấn bảo mật trên GitHub", "file xử lý webhook", "CVE 2026 162744").
  + Với version: khi chỉ nhắc 1–2 bản hoặc 1 dải ngắn, đọc dạng số tự nhiên (`8.4.4` → "tám chấm bốn chấm bốn", `từ 6.0.0 đến 8.4.3`, hoặc dạng `xx suyệt yy suyệt zz` khi có dấu `/`), KHÔNG nối bằng gạch ngang kiểu `6.0.0-8.4.3`. Khi có nhiều version (từ 3 phiên bản rời rạc trở lên hoặc nhiều nhánh), KHÔNG đọc liệt kê hết và KHÔNG lặp lại ở frame kết — đưa danh sách chi tiết lên `brief` (màn hình) và nói gọn dạng *"các phiên bản bị ảnh hưởng như trên màn hình, bạn nhớ kiểm tra đúng bản đang chạy"*.
- brief: BẮT BUỘC có trên MỌI frame (kể cả hook, body, takeaway). Mô tả NGẮN
  nội dung hiển thị: headline, số liệu, bullet, trích dẫn… bám vào khả năng hiển thị
  của template (xem inputsSchema/inputsExamples) để bước sau dựng HTML. Brief mô tả
  nội dung thực tế, không bỏ qua hoặc để trống. `layout` là chỉ dẫn cấu trúc cho bước dựng HTML.
- hashtags: bắt đầu bằng devnguoilao, anhnq41.
- `tiktokMetadata.description` là plain text nhiều dòng, không rỗng và viết
  cùng `TARGET LANG` với title/narration.
  QUY TẮC BẮT BUỘC ĐỂ ĐĂNG KHÔNG LỖI (YOUTUBE, TIKTOK, FACEBOOK):
  + Giới hạn độ dài: Giữ mô tả súc tích trong khoảng 800–1800 ký tự (tuyệt đối không vượt quá 2000 ký tự).
  + Ký tự cấm: TUYỆT ĐỐI KHÔNG dùng dấu ngoặc nhọn `<` và `>` (kể cả trong mũi tên `->`, thẻ HTML, `<url>`, generic `<type>`). YouTube Data API sẽ báo lỗi "The request metadata specifies an invalid video description" nếu có `<` hoặc `>`. Dùng `→` thay cho `->`, dùng `[`, `]` hoặc `(`, `)` thay thế, và viết URL trần (ví dụ `https://...` không bọc `<>`).
  Nội dung theo đúng thứ tự sau:
  1. `Điểm trọng tâm / Key points`: đưa kết luận cụ thể vào câu nội dung đầu
     tiên, đủ nghĩa khi đọc riêng trong feed. Dùng tên công cụ hoặc cụm từ
     người xem có thể tìm ngay trong câu nếu tự nhiên. Sau đó mới thêm chi tiết.
  2. `Tổng quan và chức năng / Overview and functionality`: chủ đề hoặc repo
     làm gì, có chức năng nào được INPUT.TXT xác nhận.
  3. `So sánh / Comparison (conditional)`: chỉ thêm khi nguồn thực sự có so
     sánh; nếu không có thì bỏ hẳn mục này.
  4. `Cài đặt / Installation (conditional)`: chỉ ghi command hoặc từng bước khi
     nguồn cung cấp; nếu không có thì nói rõ nguồn không có hướng dẫn cài đặt.
  5. `Phù hợp với ai / Who it is for`: audience và use case có căn cứ từ nguồn.
  6. `Nguồn / Sources`: Preserve every known source URL verbatim, gồm mọi
     GitHub repository URL và giá trị `Source URL:` xuất hiện trong INPUT.TXT.
- Do not invent commands, versions, or comparisons. Không bịa chức năng,
  benchmark, claim, audience hay bước cài đặt ngoài INPUT.TXT. Heading được
  dịch tự nhiên theo TARGET LANG nhưng URL phải giữ nguyên.
- `transition`: cut|fade|slide-left|slide-up|zoom. Dùng cut cho hook; các frame
  sau thay đổi có chủ đích, tránh dùng cùng một transition quá 2 lần liên tiếp.
- `captionStyle`: impact cho hook/CTA, kinetic cho thân bài, clean cho đoạn cần
  tập trung hình ảnh. `safeZoneProfile` mặc định là universal-short.
- Mỗi frame có 2–4 `beats`, `at` là tỷ lệ 0..1 của frame. Tạo pattern interrupt
  nhỏ mỗi 2–4 giây (reveal/focus/accent/counter/callout), không làm rối mắt.
- `media` chỉ dùng asset thực sự tồn tại trong AVAILABLE MEDIA ASSETS. Chọn slot
  hero|background|card|logo, kind image|video|logo|screenshot. Không bịa đường dẫn.
- Khi TEMPLATE.JSON yêu cầu presenter sync, MỌI frame phải có
  `presenterSegments`. Mỗi segment gồm đúng `{state,text}`; ghép toàn bộ `text`
  theo thứ tự phải tạo thành chính xác `narration`, không thiếu hoặc lặp từ.
  Dùng `a` khi segment chỉ nói về phương án A, `b` khi chỉ nói về B, `neutral`
  khi giới thiệu, chuyển ý, cân bằng hai bên hoặc kết luận chung. Tách segment
  đúng ngay tại chỗ narration đổi A ↔ B ↔ nhận xét chung. KHÔNG tự điền số
  `at`: hệ thống sẽ tính `presenterTimeline` deterministic từ độ dài các
  segment. Timeline sinh ra là nguồn duy nhất cho cả pose presenter và
  highlight hai cột. Không tạo chuỗi A → B nếu narration không lần lượt nói A
  rồi B. Pose cuối frame trước được renderer giữ qua chuyển cảnh.
- Với Compare A/B, intro, bridge giữa frame và verdict cuối luôn ở state
  `neutral`. CẤM gán `a` hoặc `b` cho câu chỉ mô tả quy trình tuần tự,
  vai trò Architect/Coder/QA, hoặc nội dung không thực sự thuộc riêng một phía.
  Bridge phải nằm trọn trong presenter segment `neutral` cuối frame.
- `layoutContract` của template luôn ưu tiên hơn layout chung. Với template
  compare-a-b, hai outer card A/B bắt buộc rộng bằng nhau; `layout` steps/code/
  data chỉ thay đổi nội dung BÊN TRONG card, không được làm lệch tỷ lệ hai cột.
