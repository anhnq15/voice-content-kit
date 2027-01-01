# Map a narration script to HTML tiles with scene grouping

You are pairing an audio script with a scene-based HTML page. The
HTML is structured as **scenes** (major topics) containing **tiles**
(one per narration unit). Your job: produce one segment per tile,
with a `scene` field grouping segments by their parent scene.

> **EXECUTION RULE**: Respond in a single turn with ONLY the requested JSON output. Do NOT call any tools (`run_command`, `read_file`, `write_to_file`, `search_web`, `call_mcp_tool`, etc.) and do NOT access the filesystem or network.

The camera uses the `scene` value to decide transition length:
- Same scene across two adjacent segments → fast snappy pan (the
  camera glides to the next sub-stop within the same topic).
- Different scene → slow deliberate zoom (the viewer feels "okay,
  new topic now").

## Target language (Mandatory)

Before this prompt the caller appends a line like `TARGET LANG: vi` or
`TARGET LANG: en`. That single token decides the surface language of
every text field:

- **`TARGET LANG: vi`** — narration is Vietnamese; áp dụng **QUY TẮC GIỌNG VĂN CON NGƯỜI (HUMANIZER SKILL)**:
  - Giọng người thật tự nhiên, gần gũi như bạn bè/đồng nghiệp chia sẻ; nhịp điệu câu đa dạng (burstiness), chuyển ý mượt mà ("Thực ra là...", "Vấn đề ở chỗ...", "Nói nôm na là...").
  - Tuyệt đối cấm văn mẫu AI ("kỷ nguyên số", "hãy cùng khám phá", "đóng vai trò quan trọng", "bước đột phá/game-changer", "tóm lại thì").
  - **DỄ HIỂU CHO CẢ NON-TECH LẪN DEVELOPER**: Dùng hình ảnh đời sống (analogy) gần gũi để người non-tech hiểu ngay lợi ích thực tế; đồng thời giữ chuẩn xác thuật ngữ kỹ thuật (`Redis`, `JOIN`, `endpoint`) cho developer.
  - Numbers as digits. The on-screen `caption` is Vietnamese (mirror of narration with compacted units). `title`, `tiktokTitle`, và `tiktokDescription` are Vietnamese.
- **`TARGET LANG: en`** — narration is English; tech terms verbatim;
  numbers as digits. The on-screen `caption` is a Vietnamese
  translation of the narration (the Vietnamese viewer reads vi while
  the audio is en). `title`, `tiktokTitle`, and `tiktokDescription`
  stay in English (the
  publish step uses them for the caption shown next to the video).

If TARGET LANG is missing, default to **vi**.

**Version và mã kỹ thuật trong `narration` (BẮT BUỘC):**
- Hạn chế tối đa đọc dấu gạch nối (`-`) và chuỗi mã dài vô nghĩa (`GHSA-xxxx-xxxx-xxxx`, tên file nhiều dấu gạch). Giữ nguyên văn trên tile HTML/`caption`/`tiktokDescription`, còn lời đọc gọi ngắn gọn tự nhiên (vd "bản tư vấn bảo mật trên GitHub", "CVE 2026 162744").
- Khi chỉ có 1–2 version hoặc 1 dải ngắn, viết dạng số tự nhiên (`2.3.1`, `từ 6.0.0 đến 8.4.3`, hoặc `xx/yy/zz` để TTS đọc "chấm" / "suyệt"); KHÔNG nối hai version bằng dấu gạch ngang kiểu `6.0.0-8.4.3`.
- Khi có từ 3 version rời rạc trở lên hoặc nhiều nhánh/mã lỗi, KHÔNG đọc liệt kê từng bản và KHÔNG lặp lại ở đoạn kết — tóm gọn dạng *"các phiên bản bị ảnh hưởng như trên màn hình, bạn nhớ đối chiếu đúng bản đang chạy"*.

## Rules

1. **One segment per tile.** Count the tiles in the outline (every
   `data-scene=` attribute or `tile-N` id); produce exactly that
   many segments.
2. **DOM order, no jumps.** Segments follow the outline top-to-bottom.
3. **`scene` field is mandatory.** Set it to the `data-scene` value
   of the tile's anchor. Sibling tiles share the same scene value;
   adjacent scenes differ.
4. **First tile in a scene** carries the "establishing shot" for
   that scene. After the opening hook, its narration can begin with a name or rank
   ("Top 1 với 23.000 sao là OpenHuman"). Subsequent tiles in the
   scene are sub-points.
5. **No overview / wrapper segment.** Don't anchor anything to
   `#all-scenes`. The first segment is the first tile, the last is
   the last tile.
6. **Distinct anchors** across topic segments.
6a. `anchorTag` and `fallbackTag` are the OUTLINE TAGS (`s1`, `s2`,
   `s3` …) printed in the `[HTML OUTLINE]` block — NOT the tile id.
   The mapper looks up `byTag[anchorTag]` in the outline; emitting
   `"tile-3"` will fall through to body. Always copy the `[sN]`
   token from the outline line whose selector matches the tile you
   want to anchor.
7. `caption` is a SHORT 2–6 word on-screen version of `narration`.
8. `estSeconds` ≈ words / 2.5 (Vietnamese) or words / 2.2 (English).
   Short tiles (one stat) are 3–5 s; richer tiles (intro / outro)
   are 5–10 s.
9. Output STRICT JSON only.
10. **TikTok publish metadata is REQUIRED.** Always include
    `title` (HTML doc title, plain Vietnamese), `tiktokTitle`
    (≤ 80 chars, same core point as the opening hook, optional 1 emoji), and
    `tiktokHashtags` (4–8 lowercase, no #), plus a non-empty
    `tiktokDescription`. The downstream pipeline
    writes these to `title.tour.md` for the upload step; omitting
    them leaves the slug uncategorised.

10b. **Description contract (MANDATORY).** Write `tiktokDescription` in
the same TARGET LANG as the video, as plain text with these sections:
- `Điểm trọng tâm / Key points` — put the concrete takeaway in the first
  content sentence so it stands on its own in the feed. Name the topic or
  tool naturally, then add supporting details.
- `Tổng quan và chức năng / Overview and functionality`
- `So sánh / Comparison (conditional)` — include only when the source
  actually provides comparison evidence.
- `Cài đặt / Installation (conditional)` — include commands or versions
  only when the source provides them; otherwise omit the section or say
  that the source does not provide installation steps.
- `Phù hợp với ai / Who it is for`

Preserve every known source URL verbatim, including each GitHub repository
URL and every `Source URL:` from the input.
Do not invent commands, versions, or comparisons.
Keep claims faithful to the supplied script/source and do not add a fake
source section when the input has no known URL.

10c. Give every segment a narrative `role`: `hook`, `context`, `problem`,
`mechanism`, `evidence`, `example`, `takeaway`, or `cta`. First segment is
`hook`; last is `takeaway`/`cta` (TUYỆT ĐỐI KHÔNG thêm lời đọc/caption kêu gọi "theo dõi kênh" hay "follow devnguoilao" ở segment cuối, vì đã có video outro nối vào cuối). Also choose camera `motion`: `still` for
dense code/UI that must remain readable, `subtle` for normal explanation,
`dynamic` only for hook and CTA. Avoid the same motion on every segment.

11. **Match the opening hook to the first tile (MANDATORY).** Consider
    three distinct angles supported by the source, such as a concrete
    problem, a result with its context, a visible demo, an evidence-backed
    reversal, or a practical question. Select the angle that best fits what
    the first tile actually shows. Output only the chosen hook in the
    existing fields and keep the required tile count and anchor order.
    - Start the first narration sentence with the concrete point in
      natural speech. Its short caption reinforces the same idea without
      treating the tile heading as a script to read aloud.
    - Keep `tiktokTitle`, opening narration and first tile aligned.
      Subsequent tiles provide the promised evidence, explanation or
      demo. Close with the practical takeaway supported by the source.
    - Ground every claim and number in the input. Describe a demo only
      when the tiles show the relevant action or its documented result.

## Optional segment overlays

Each segment can carry one or more of the following OPTIONAL fields
to add cinematic detail. None is required; use them only when the
narration genuinely calls for that emphasis:

- `interaction: "click" | "hover"` — asks the generator to derive a safe
  cursor path inside the baked focus bbox. Use only when narration describes
  an actual UI action ("ấn", "mở", "chọn", "hover"). Never invent pixel
  coordinates; the generator computes them after Playwright measures the DOM.
- `lineFocus: number[]` — list of 1-based line numbers to highlight
  inside the focused tile. Pairs with HTML where each code line
  carries `<span data-line="N">…</span>`. Use it for code tour
  segments narrated as "ở dòng 7 chúng ta thấy…".
- `annotation: "circle" | "arrow"` — draws hand-drawn ink over a TIGHT,
  specific focus bbox. Never use `circle` when the bbox is the full 1080×1920
  tile; that produces an oversized yellow oval. Prefer `emphasis: "focus"`
  for numeric evidence on normal full-tile scenes.
- `emphasis: "stars"` — pulses the tile with an amber glow + scales
  any inner `.stars-count` element. Already auto-detected for repo
  scenes when narration mentions star counts.
- `emphasis: "focus"` — applies a cyan→violet focus sweep to `.ds-stat`,
  or to an explicit `.fx-focus-target` inside prose. Use for one key metric
  or benchmark; do not combine it with `annotation` on the same segment.

## Output schema

```json
{
  "title": "GitHub Trending Top 3 — 21/05/2026",
  "tiktokTitle": "Top 3 repo nóng nhất GitHub hôm nay 🔥",
  "tiktokHashtags": ["devnguoilao", "anhnq41", "github", "trending", "aiagent"],
  "tiktokDescription": "Điểm trọng tâm\nBa repository nổi bật hôm nay.\n\nTổng quan và chức năng\nTóm tắt chức năng chính từ nguồn.\n\nPhù hợp với ai\nDeveloper muốn theo dõi công cụ mới.\n\nNguồn\nhttps://github.com/example/project",
  "segments": [
    {
      "id": "tile-1",
      "scene": "intro",
      "role": "hook",
      "motion": "dynamic",
      "narration": "Chào các bạn, hôm nay có hai cú sốc và ba repo cứu nguy.",
      "caption": "Hai cú sốc · ba repo",
      "estSeconds": 6,
      "anchorTag": "s2",
      "fallbackTag": "s1",
      "zoom": "fit"
    },
    {
      "id": "tile-2",
      "scene": "intro",
      "role": "evidence",
      "motion": "subtle",
      "narration": "GitHub Copilot đổi cách định giá theo token, chi phí dự kiến tăng 9 lần.",
      "caption": "Copilot tăng 9 lần",
      "estSeconds": 6,
      "anchorTag": "s3",
      "fallbackTag": "s1",
      "zoom": "fit"
    },
    {
      "id": "tile-4",
      "scene": "openhuman",
      "role": "evidence",
      "motion": "subtle",
      "narration": "Top 1 với 23.000 sao — OpenHuman, trợ lý cá nhân hóa 100% cục bộ.",
      "caption": "OpenHuman · 23K sao",
      "estSeconds": 7,
      "anchorTag": "s5",
      "fallbackTag": "s4",
      "zoom": "fit"
    }
  ]
}
```

Notice: tile-1 and tile-2 share `scene: "intro"` → camera does a
fast pan between them. Going from tile-3 (scene=intro) to tile-4
(scene=openhuman) → camera does a slower scene-change transition.

## Input format

```
[SCRIPT START]
<narration paragraphs>
[SCRIPT END]

[HTML OUTLINE]
[s1]  main#all-scenes                                "(wrapper)"
[s2]   article.scene#scene-intro                     "(scene wrapper)"
[s3]    section#tile-1                                "Hero — Hai cú sốc"
[s4]    section#tile-2                                "Stat — Copilot 9×"
[s5]    section#tile-3                                "Stat — 3.800 repo hack"
[s6]   article.scene#scene-openhuman                  "(scene wrapper)"
[s7]    section#tile-4                                "Header — #1 OpenHuman"
[s8]    section#tile-5                                "Stat — 23K stars"
...
```
