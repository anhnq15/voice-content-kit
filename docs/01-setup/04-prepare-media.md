---
title: Chuẩn bị media và render video
type: how-to
audience: [dev, ops]
sources:
  - runtime/setup-media.sh
  - runtime/media_pins.py
  - runtime/editorial-slides.jsx
  - runtime/html-tour.jsx
  - runtime/frame.jsx
  - runtime/ads-video.jsx
  - src/services/template.mjs
  - src/services/artifacts.mjs
  - src/services/media/settings.mjs
  - src/services/slide-options.mjs
  - src/services/media/ads-pack.mjs
  - src/pipeline/video.mjs
  - templates/ads-vertical/template.yaml
  - templates/editorial-chibi-vertical/template.yaml
  - templates/frame-chibi/template.yaml
  - templates/html-tour-chibi/template.yaml
  - src/services/media/presenter-zone.mjs
  - runtime/layout-audit.mjs
  - runtime/frame-timeline.mjs
  - src/services/media/render.mjs
  - src/services/media/tour-design.mjs
  - src/services/media/frame-library.mjs
  - fixtures/visual-golden/README.md
last_verified: 2026-12-19
---

# Chuẩn bị media và render video

## GitHub Trending

Trong Studio, chọn **GitHub Trending**, rồi chọn Slide (`repo-card`), HTML Tour (`repo-tour`) hoặc Frame (`repo-frame`). HTML Tour tạo trang riêng cho repo và di chuyển camera giữa các phần. Frame dựng từng phần thành một khung riêng. Hai kiểu này cho phép bật hoặc tắt Chibi.

Ba kiểu dùng chung nội dung từ nhiều mục README, dàn ý từ 7 đến 14 cảnh và kiểm tra lệnh với tài liệu nguồn. Khi nguồn daily thiếu repo đủ dùng, bộ thu thập mở rộng qua weekly, monthly và feed theo ngôn ngữ. Studio bỏ qua repo đã giữ chỗ trong cùng phạm vi chống trùng và tiếp tục tìm repo khác.

Trước khi dựng hình, Voice Kit đo timeline từ WAV đã xử lý ở tốc độ giọng được chọn và cộng thời lượng outro. Một lượt thử có thể yêu cầu viết lại tối đa hai lần theo cấu hình mặc định. Artifact chỉ được bàn giao khi MP4 dài từ 150 đến dưới 180 giây. Nếu hết lượt sửa mà vẫn lệch mốc, Studio hiển thị lỗi yêu cầu xem xét.

## Yêu cầu

| Capability | Công cụ và bản tham chiếu |
|---|---|
| Giọng Việt CPU | Python 3.12.11, VieNeu 3.2.3, ONNX Runtime 1.24.4, model Turbo và MOSS codec theo [revision trong gói](../../runtime/media_pins.py). |
| Render Slide | FFmpeg/FFprobe 8.1.1 và Chrome Headless Shell 154.0.8037.57 là bản tham chiếu macOS arm64. npm lockfile ghim Remotion 4.0.548 và font Be Vietnam Pro 5.2.8. [FFmpeg](https://ffmpeg.org/download.html) · [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) |
| Caption | `segment` và `disabled` dùng timeline WAV. `word` thêm Whisper.cpp 1.9.1 và model `ggml-small.bin`. [Whisper.cpp](https://github.com/ggml-org/whisper.cpp/tree/v1.9.1) · [Model ghim theo revision](https://huggingface.co/ggerganov/whisper.cpp/blob/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-small.bin) |

SHA-256 của `ggml-small.bin` là `1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b`.

## Chuẩn bị render offline

Thực hiện trên máy video khi còn mạng. Chọn cache Hugging Face riêng cho kit và giữ cùng `HF_HOME` lúc render. Script tải hai snapshot đã ghim vào cache và chuẩn bị venv; môi trường này tách biệt với Python của gateway.

```sh
export HF_HOME="$PWD/my-content/cache/huggingface"
bash ./contentkit-install/runtime/setup-media.sh "$PWD/my-content/.venv-media"
```

Cài FFmpeg/FFprobe và Chrome Headless Shell theo bảng trên. Ví dụ cài Chrome bản tham chiếu trên macOS arm64 vào một thư mục runtime của bạn:

```sh
chrome_version=154.0.8037.57
curl -fL "https://storage.googleapis.com/chrome-for-testing-public/$chrome_version/mac-arm64/chrome-headless-shell-mac-arm64.zip" -o ./chrome.zip
unzip ./chrome.zip -d ./browser
```

## Xuất video Slide

Cấu hình Python có VieNeu và ONNX Runtime, model và codec đã cài vào cache Hugging Face, FFmpeg/FFprobe và Chromium. Tra [phiên bản Python media](../../runtime/media-requirements.txt) và [revision model](../../runtime/media_pins.py) đi kèm gói. Lệnh `generate` chỉ cần gateway.

Thêm phần cấu hình media vào `contentkit.yaml` của project.

```yaml
tools:
  ffmpegBin: ffmpeg
  ffprobeBin: ffprobe
  browserBin: /path/to/chromium
tts:
  defaultProfileByLanguage: {vi: narration}
  profiles:
    narration:
      engine: vieneu
      language: vi
      pythonBin: ./.venv-media/bin/python
      model: pnnbao-ump/VieNeu-TTS-v3-Turbo
      voice: {kind: model-default}
captions: {mode: segment, language: vi}
```

`voice` cũng nhận `{kind: preset, name: 'Phạm Tuyên'}` hoặc `{kind: reference, audioPath: ./voices/reference.wav}`. Dùng `--voice-ref PATH` để chọn audio tham chiếu riêng cho lần chạy. `captions.mode` mặc định là `segment` và ghi timing xấp xỉ theo đoạn. `word` dùng `tools.whisperBin` và `captions.modelPath` để lấy timestamp từng từ trên WAV cuối. `disabled` giữ WAV và timing của scene.

Khi tạo Slide trong Content Studio, vào **Thông số dựng video → Phụ đề** để chọn **Bật theo lời đọc**, **Canh từng từ bằng Whisper** hoặc **Tắt**. Với CLI, dùng `--hide-captions` hoặc `--show-captions` trên `run` và `render`. Để đổi phụ đề cho Slide đã tạo, dùng `contentkit render --run-id RUN_ID --rerender --hide-captions` hoặc thay bằng `--show-captions` để bật lại.

Đặt `tools.browserBin` thành đường dẫn tới executable đã cài. Với render offline, dùng plan của run đã sinh hoặc ví dụ nằm trong template. Remotion phục vụ bundle cho trình duyệt qua loopback. Giữ kết nối loopback khi tắt mạng ngoài.

```sh
contentkit render --config ./my-content/contentkit.yaml \
  --template editorial-vertical \
  --plan ./contentkit-install/templates/editorial-vertical/examples/plan.json
```

Sau lệnh render, kiểm `video.media` trong `run.json` hoặc dùng `ffprobe -v error -show_streams -of json PATH.mp4`. Fixture Slide có H.264 và AAC, 1080×1920, 30 fps, audio 48 kHz.

```sh
contentkit run --config ./contentkit.yaml --template my-editorial --url https://example.com/
contentkit render --config ./contentkit.yaml --run-id RUN_ID --voice-ref 'Giọng mẫu.wav'
contentkit render --config ./contentkit.yaml --template my-editorial --plan ./plan.json
contentkit resume --config ./contentkit.yaml --run-id RUN_ID
```

Output mặc định nằm trong `paths.outputDir` (`exports`). Dùng `--output PATH.mp4` để chọn đích riêng. Manifest ghi kết quả video dưới `video`, gồm đường dẫn MP4, hash, thông số đã đo và các checkpoint WAV, timing, caption. `render --run-id` áp dụng cấu hình media hiện tại lên plan và template đã lưu. Đổi `render.background` hoặc `render.accent` để render lại với màu mới và dùng lại WAV, cue đã kiểm chứng. `resume` tiếp tục bằng cấu hình media cùng bản sao audio tham chiếu đã ghi cho lần chạy đó.

### Slide có chibi

Chọn `editorial-chibi-vertical` và cung cấp chủ đề, văn bản, file hoặc URL để sinh kịch bản, metadata và một sơ đồ ba bước. Nguồn nên có một ví dụ đi xuyên suốt từ tình huống ban đầu, qua hành động chính, đến kết quả. Chẳng hạn, cùng một dòng văn bản xuất hiện trong biên bản họp, được gửi tới API, rồi thành danh sách việc cần làm.

- Trong `slide-plan/v1`, khai báo sơ đồ một lần ở `flow`. Mỗi thẻ có nhãn, tiêu đề và chi tiết cụ thể.
- Viết ba cảnh `layout.kind: flow` liên tiếp với `layout.step` lần lượt là 1, 2 và 3. Lời đọc của mỗi cảnh nói về thẻ tương ứng. Có thể đặt cảnh mở và kết khác bố cục ở ngoài chuỗi.
- Renderer giữ sơ đồ và nhân vật ở cùng vị trí. Thẻ sáng theo mốc lời đọc đo trên WAV. Cảnh `flow` không khai báo `chibi` thì Chibi đứng ở bước 1 và 3, chỉ vào thẻ của bước 2.
- Khi template bật Chibi, Chibi hiện ở mọi loại cảnh Slide, không chỉ cảnh `flow`. Mỗi cảnh có thể khai báo `scenes[].chibi` gồm `pose` (`neutral` hoặc `point-right`) và `highlight.targetId`. `targetId` là tên một phần tử của chính cảnh đó: `heading`, `bullet-N`, `step-N`, `code-line-N`, `repo` hoặc `stats`, tuỳ loại cảnh. Plan có `targetId` mà cảnh không có thì bị từ chối ở bước kiểm plan. Renderer đo vị trí thật của phần tử trên từng frame và vẽ mũi tên tới đó. Nếu phần tử chưa hiện (đang mờ hẳn ở đầu cảnh), bị ẩn, quá nhỏ hoặc nằm ngoài khung, Chibi đứng tư thế `neutral` và không có mũi tên. Cách bố trí chung nằm ở mục [Vùng presenter của Chibi](#vùng-presenter-của-chibi).

```sh
contentkit generate --config ./contentkit.yaml --template editorial-chibi-vertical \
  --text 'Ứng dụng đọc biên bản họp, gửi văn bản qua API, rồi nhận bản tóm tắt.'
contentkit render --config ./contentkit.yaml --run-id RUN_ID
```

Dùng `contentkit run` với cùng nguồn để sinh nội dung và xuất MP4 trong một lượt. Khi cần kiểm bố cục từ plan mẫu, dùng lệnh render trực tiếp dưới đây.

```sh
contentkit render --config ./contentkit.yaml --template editorial-chibi-vertical \
  --plan ./contentkit-install/templates/editorial-chibi-vertical/examples/plan.json
```

Để tùy chỉnh màu, đặt `render.background` và `render.accent` trong config. [Đổi nhân vật Chibi](#đổi-nhân-vật-chibi) hướng dẫn cách giữ bố cục ba bước và thay riêng bộ ảnh. [Prompt của Slide](../../templates/editorial-chibi-vertical/script-prompt.md) · [Plan mẫu](../../templates/editorial-chibi-vertical/examples/plan.json)

## Render HTML Tour từ snapshot

Dùng pack `outputSchema: tour-plan/v1` với `renderer.kind: remotion` và
`renderer.composition: html-tour`. Đặt HTML, CSS, ảnh và font trong
`assetsDir`. Mỗi ID asset là tên file bỏ phần mở rộng và phải duy nhất trong
pack. Timeline dùng thứ tự segment trong `scenes`. Mỗi segment chỉ định
`page` bằng ID HTML, `viewport` tính bằng pixel và `focus` bằng bbox nằm
trong viewport. Có thể thêm selector phải khớp duy nhất trong trang để che các
vùng khác có selector đã khai báo. Camera giữ vùng theo mốc của WAV cuối,
chuyển vùng tại mốc segment tiếp theo và dùng `transitionMs` cho hiệu ứng
tối ở biên.

```sh
contentkit templates check --path ./pack-tour
contentkit render --template-path ./pack-tour --plan ./tour-plan.json --json
contentkit resume --run-id <run-id> --json
```

`contentkit run --template-path ./pack-tour --text ...` dùng cùng contract
cho output AI. Một bản render với camera đã sửa cần một lượt gọi render mới.
Resume đọc lại pack và plan đã chụp trong run, dùng lại checkpoint giọng và
phụ đề đã kiểm hash. Có thể đặt `capabilities.disabledRenderers: [html-tour]`
để dừng nhận Tour mới và tiếp tục các run đã chuẩn bị.

Snapshot là HTML tĩnh với CSS cục bộ, bao gồm `@import` không có điều kiện và
`url(...)` trỏ tới ảnh hoặc font trong pack. Remotion dựng trang đã xử lý
trong iframe tắt script với CSP cấm tải tài nguyên ngoài; ảnh và font được
nhúng từ snapshot. Chuẩn bị sẵn HTML và CSS của trang dùng Tailwind,
JavaScript, SVG động, iframe hoặc tài nguyên mạng trước khi đóng pack.
Ảnh tĩnh hỗ trợ PNG, JPEG, WebP và AVIF. Font hỗ trợ WOFF, WOFF2, TTF và OTF.

Lệnh `render --plan` cũng nhận config legacy có `segments`; basename của
trang legacy phải khớp ID HTML trong pack và fps phải khớp renderer nếu đã
khai báo. Adapter `mapLegacyTourPlan` nhận thêm `pageMap` khi cần đổi tên
trang. Adapter kiểm bbox, selector và các tính năng live trước khi mở browser.
Chế độ giọng và caption của kit được áp dụng trên WAV do kit tạo. Các cue
legacy lấy lời đọc đầy đủ từ `narration`; nội dung nhãn ngắn trên tile giữ
trong HTML đã chụp. Plan Tour mới có thể đặt `scenes[].caption` để ghi đè
nội dung cue ở chế độ phụ đề theo đoạn. Intro trình duyệt, avatar, outro, overlay repo, chú thích và con trỏ từ legacy
chưa được ánh xạ trong Tour tĩnh.

Fixture `fixtures/v1/html-tour` ghi lại mốc camera theo legacy `87f26b2`,
màu ảnh tại bốn frame, dung sai màu mỗi kênh là 8 và dung sai mốc chuyển cảnh
là một frame. Bài `tests/v10-html-tour.test.mjs` dùng Chromium, FFmpeg và WAV
sin cố định thay cho model TTS để kiểm camera, caption, artifact V1 và
cancel/resume. Mẫu này đối chiếu camera và cue của hai đoạn tĩnh.

### HTML Tour có chibi

Chọn `html-tour-chibi` để sinh lời dẫn, phụ đề và plan cho snapshot mẫu về API tóm tắt. Template có sẵn trang `api-summary` và nhận nguồn `--text` để hướng dẫn cách kể. Khi đổi chủ đề hoặc giao diện, chuẩn bị snapshot HTML tĩnh cùng prompt và tọa độ mới trong pack riêng. [Prompt của HTML Tour](../../templates/html-tour-chibi/script-prompt.md) · [Snapshot mẫu](../../templates/html-tour-chibi/assets/api-summary.html)

```sh
contentkit generate --config ./contentkit.yaml --template html-tour-chibi \
  --text 'Giải thích cách một dòng trong biên bản đi qua body.text và trở thành bản tóm tắt.'
contentkit render --config ./contentkit.yaml --run-id RUN_ID
```

Để xem ví dụ đã chốt lời đọc và bố cục, có thể render thẳng plan mẫu.

```sh
contentkit render --config ./contentkit.yaml --template html-tour-chibi \
  --plan ./contentkit-install/templates/html-tour-chibi/examples/plan.json --json
```

Đưa nhãn giao diện, ID trang và bbox cần kể vào prompt hoặc plan mẫu để gateway có dữ liệu chọn đúng điểm nhấn. Renderer đọc HTML từ snapshot của pack. Khi chỉ cần thay hình người dẫn, làm theo [cách đổi nhân vật Chibi](#đổi-nhân-vật-chibi) và giữ nguyên snapshot HTML, viewport và focus.

- Trong `tour-plan/v1`, giữ cùng `page`, `viewport` và `focus` khi câu chuyện đi qua nhiều vùng trên một trang. Dùng `camera.kenBurns: false` và `camera.transitionMs: 0` để giữ máy quay đứng yên và hình liền qua ba nhịp.
- Đặt `scenes[].chibi.pose` thành `neutral` hoặc `point-right`. `scenes[].chibi.highlight` nhận bbox theo tọa độ viewport và nằm trong `focus`. Pose `point-right` dùng vùng `focus` nếu bỏ qua `highlight`. Bản mẫu lần lượt làm nổi tệp đầu vào, `body.text` và `response.summary`.
- Renderer giữ snapshot ở tỉ lệ 1 và đặt Chibi ở góc trái dải presenter phía đáy khung, đè lên phần đáy của snapshot. Vì vậy snapshot cần để trống dải y từ 1536 đến 1920. Khung nhấn đổi theo đoạn lời đọc. Màu khung nhấn và viền nhân vật lấy từ `render.accent`, nền ngoài trang lấy từ `render.background`. Màu giao diện bên trong lấy từ CSS của snapshot.
- Với trang do AI sinh (`html-tour-generated`, `repo-tour`), camera plan chọn `scenes[].chibi.highlight.targetId` là ID một phần tử trong tile của cảnh. Trước khi render, Chromium đo hộp của phần tử đó trong tile. Nếu phần tử bị ẩn, quá nhỏ, nằm ngoài tile hoặc thuộc một tile khác, Chibi đứng `neutral` và không có mũi tên. Trang có chữ lấn vào dải presenter thì bị từ chối, xem mục [Vùng presenter của Chibi](#vùng-presenter-của-chibi).

## Đổi nhân vật Chibi

Một pack Chibi chọn 2 asset trong `renderer.chibi` ở `template.yaml`. `neutralAssetId` là dáng đứng, còn `pointRightAssetId` là dáng chỉ tay sang phải. ID là tên file bỏ phần mở rộng. Đặt 2 ảnh PNG hoặc WebP có nền trong suốt trong `assetsDir` của pack. Giữ cùng tỉ lệ khung, đường chân và vị trí tương đối của đầu ngón tay vì renderer dùng vị trí cố định để nối đường chỉ.

Để đổi hình cho một pack, thay 2 file ảnh cùng tên hoặc cập nhật 2 asset ID. Để giữ nhiều nhân vật, sao chép pack thành các pack có ID riêng. Giữ prompt, bố cục và quy tắc chỉ tay, rồi thay bộ ảnh trong từng pack. Slide và HTML Tour hiện lưu bộ ảnh trong từng pack.

```sh
contentkit templates check --path ./pack-chibi-robot
contentkit render --config ./contentkit.yaml --template-path ./pack-chibi-robot \
  --plan ./plan.json --output ./robot.mp4
```

Dùng plan đã có nếu nó tương thích với renderer và asset ID của pack mới. Mỗi run lưu snapshot của pack, gồm cả ảnh Chibi. `resume` và `render --run-id` dùng snapshot cũ. Để xuất lại cùng nội dung với nhân vật khác, dùng `render --plan` với pack mới.

[Lộ trình Chibi](../07-implementation/01-roadmap.md#profile-chibi-dùng-chung) ghi đề xuất dùng chung một profile nhân vật giữa Slide và HTML Tour, cùng phạm vi Frame ở V13.

## Render Frame từ snapshot và quy tắc pack

Dùng pack `outputSchema: frame-plan/v1` với `renderer.kind: remotion` và
`renderer.composition: frame`. Pack có thể khai báo `assetTemplate` hoặc
`assetTemplates` để kế thừa asset cục bộ từ pack phụ thuộc. Khi resolve, asset
trong pack hiện tại luôn được ưu tiên trước các pack phụ thuộc theo thứ tự khai
báo. Phụ thuộc thiếu, vòng lặp hoặc tài nguyên ngoài snapshot bị chặn ngay ở bước
preflight trước khi mở Chromium.

Trang Frame dùng HTML và CSS tĩnh. Ảnh, font và stylesheet phải nằm trong
snapshot. Đường dẫn trong trang được tính từ file HTML hoặc CSS đang dùng. Nếu
các pack khai báo `assetsDir` khác nhau, chúng vẫn so đường dẫn tương đối bên
trong mỗi thư mục asset để chọn file ưu tiên. Khi mang trang legacy sang pack,
dùng HTML đã kết xuất phần bố cục và các thành phần hiển thị.

- Mỗi frame trong `scenes` khai báo `id`, `narration`, `page` (ID trang HTML trong
  snapshot), cùng tùy chọn `transition` (`cut`, `fade`, `slide-left`, `slide-up`,
  `zoom`), `captions` (`kinetic`, `impact`, `clean`, `safeZoneProfile`), `sfx` và
  `overlay`.
- Khung thời gian lấy lời đọc (narration WAV) làm mốc chính. BGM tự động duck từ
  `baseVolume` (mặc định `0.14`) xuống `duckedVolume` (mặc định `0.07`) theo các
  khoảng lời đọc; SFX được đặt tại mốc chuyển cảnh hoặc mốc chỉ định với bộ giới
  hạn đỉnh chống vỡ tiếng.
- Khi pack bật `renderer.frame.outro.policy: enabled` cùng asset `.mp4` hợp lệ
  trong snapshot, outro được nối sau thân video và kiểm `ffprobe` khớp tổng số
  frame. Khi pack Chibi đặt `renderer.frame.outro.policy: disabled` (hoặc
  `variant: ads-chibi`), video luôn kết thúc đúng theo timeline nội dung và không
  nối outro.

```sh
contentkit templates check --path ./pack-frame
contentkit render --config ./contentkit.yaml --template-path ./pack-frame --plan ./frame-plan.json --json
contentkit resume --config ./contentkit.yaml --run-id <run-id> --json
```

Đặt `capabilities.disabledRenderers: [frame]` để tắt Frame cho các run mới.
[Hợp đồng plan Frame](../../src/contracts/frame-plan.v1.schema.json) · [Đặc tả V11](../07-implementation/05-tasks/02-V11.md)

### Frame có chibi

Chọn `frame-chibi` để sinh kịch bản, metadata và render Frame ba nhịp **Đầu vào → Gửi đi → Trả về** từ cùng một dòng biên bản họp. Pack đi kèm trang tĩnh `api-flow`, hai pose `chibi-neutral` và `chibi-point-right`, cùng plan mẫu. [Prompt của Frame chibi](../../templates/frame-chibi/script-prompt.md) · [Plan mẫu](../../templates/frame-chibi/examples/plan.json)

```sh
contentkit generate --config ./contentkit.yaml --template frame-chibi \
  --text 'Ứng dụng đọc dòng biên bản họp từ meeting.txt, gửi qua body.text tới POST /summary rồi nhận response.summary.'
contentkit render --config ./contentkit.yaml --run-id RUN_ID
```

Để render trực tiếp từ pack đã cài ngoài checkout bằng plan mẫu:

```sh
contentkit render --config ./contentkit.yaml --template frame-chibi \
  --plan ./contentkit-install/templates/frame-chibi/examples/plan.json --json
```

- Trong `frame-plan/v1`, mỗi nhịp khai báo `scenes[].chibi` gồm `pose` (`neutral`, `point-right`, hoặc `point-left` khi pack có `pointLeftAssetId`) và `highlight` (`targetId` thuộc HTML snapshot và/hoặc tọa độ hộp). Với cảnh A/B đổi pose giữa lời đọc, khai báo `scenes[].chibi.segments` để renderer căn mốc đổi pose và thẻ nhấn theo cùng một mốc lời đọc đã đo.
- Preflight kiểm toàn bộ pose và `targetId` trước khi mở Chromium; pack thiếu pose hoặc trỏ tới đích nhấn ngoài snapshot sẽ báo lỗi và không công bố artifact.
- Để đổi riêng màu nền và màu nhấn, cập nhật `render.background` / `render.accent` trong config rồi gọi lại `contentkit render --run-id RUN_ID`; kit dùng lại checkpoint giọng nói và phụ đề còn hợp lệ và xuất bản render mới.

### Frame truyện có mascot chuyển động

`frame-story-mascot` chọn Chibi Compare A/B mặc định từ thư viện dùng chung. Mèo đen thuộc cảnh `cat-encounter`. Chọn cảnh bằng `scenes[].page: "layout"` và `scenes[].data.preset: "cat-encounter"`. Kit lưu các lớp Chibi được chọn vào snapshot của run, rồi dùng chung renderer Frame, WAV, phụ đề và artifact V1.

```sh
contentkit render --config ./contentkit.yaml --template frame-story-mascot \
  --plan ./templates/frame-story-mascot/plan.json --chibi-profile 'Chibi Compare A/B' --json
contentkit resume --config ./contentkit.yaml --run-id RUN_ID --json
```

Luồng nhập plan dựng từ snapshot cục bộ. Kit vẫn cần profile giọng và công cụ media đã cấu hình. Pack phát chuyển động ở nhịp đã duyệt 6,25 giây và giữ dáng cuối nếu cảnh dài hơn. Cảnh phải có ít nhất 6,25 giây trên timeline đo từ WAV. Nếu báo thiếu thời gian, tăng độ dài lời đọc hoặc chọn tốc độ giọng chậm hơn để có đủ thời lượng. [Plan mẫu](../../templates/frame-story-mascot/plan.json)

### Thư viện Chibi dùng chung

`--chibi-profile` nhận ID, tên hiển thị hoặc bí danh. Bộ Compare A/B đi kèm bí danh `chibi-compare-ab`, sáu ảnh góc nhìn và các lớp của rig `chibi-2d-v1`. Frame dùng ảnh pose vẫn hỗ trợ đường dẫn đến `profile.json` như trước.

Trong Content Studio, chọn mẫu Frame, bật **Chibi** rồi chọn **Chibi Bạc Hà** (`chibi-bac-ha`) hoặc **Chibi Hổ Phách** (`chibi-ho-phach`). Cả hai có pose đứng, chỉ trái và chỉ phải. Để phối màu khung video, dùng `frame-compare-a-b-forest` với Bạc Hà và `frame-compare-a-b-sunset` với Hổ Phách.

```sh
contentkit chibi list --config ./contentkit.yaml --json
contentkit chibi check --config ./contentkit.yaml --profile chibi-compare-ab --json
contentkit render --config ./contentkit.yaml --run-id RUN_ID --chibi-profile 'Tên Chibi mới' --json
```

Để thêm nhân vật, tạo mảng `chibi-profiles.json` bên cạnh `contentkit.yaml`, hoặc đặt đường dẫn bằng `paths.chibiProfiles`. Lấy hồ sơ Compare A/B làm ví dụ, đổi `id`, `name` và trỏ các đường dẫn ảnh tương đối từ file danh mục. Tên, ID và bí danh cần duy nhất trong hai danh mục cài sẵn và dự án.

- `poses.neutral` là ảnh đứng bắt buộc. Có thể thêm `poses.point-left` và `poses.point-right` để dùng với Frame dạng pose.
- `views` là ảnh tham chiếu cho các góc của nhân vật. Cảnh chuyển động `cat-encounter` yêu cầu `motion.rig: "chibi-2d-v1"` và bộ `motion.parts` tương thích. Các lớp đã gắn sẵn cho rig nhìn sang phải.
- `render --run-id ... --chibi-profile ...` chọn lại bộ Chibi. `resume` và render cùng run khi để trống tùy chọn lấy ảnh đã lưu trong snapshot.

[Danh mục Chibi cài sẵn](../../templates/chibi-profiles.json)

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

### Phiên bản renderer của lượt dựng

Mỗi lượt dựng ghi phiên bản hợp đồng renderer mà plan và trang được viết cho, trong `video.settings.rendererContract`. Phiên bản hiện tại là `editorial-slides` 2, `html-tour` 2, `frame` 2 và `ads-video` 1. Slide 2 vẽ bằng SlideVideo của legacy, Tour 2 dùng trang tile 9:16 cùng lớp trình bày HtmlTour, Frame 2 dùng trang HTML AI riêng cho từng frame và Chibi trong vùng presenter. Lượt dựng tạo trước khi ghi phiên bản được tính là phiên bản 1.

Khi `render --run-id` hoặc `resume` gặp lượt dựng có phiên bản khác bản cài, lệnh dừng với mã lỗi `renderer_version_mismatch` (mã thoát 3) thay vì vẽ plan cũ bằng renderer mới. `details` ghi `composition`, `pinned` (phiên bản của lượt dựng) và `current` (phiên bản của bản cài). Cách xử lý là tạo lượt dựng mới từ cùng nguồn để sinh lại kịch bản và trang.

### Font đóng gói

Render không phụ thuộc font của máy, nên ảnh trên macOS và Ubuntu giống nhau:

- Slide và HTML Tour dùng Be Vietnam Pro 400 đến 900 từ gói `@fontsource/be-vietnam-pro`, có đủ dấu tiếng Việt. Trong trang Tour, chữ không có lớp `ds-*` cũng dùng Be Vietnam Pro, không dùng `system-ui` của máy. Nếu dùng font hệ thống, Ubuntu sẽ vẽ bằng DejaVu Sans và xuống dòng khác macOS.
- Be Vietnam Pro không có glyph mũi tên. Mũi tên `↑` và `↓` của lớp trình bày legacy, như mũi tên trong lời mời theo dõi ở end card, lấy từ JetBrains Mono đóng gói qua tên font `Kit Symbols`. Các ký hiệu khác ngoài bảng chữ của Be Vietnam Pro, như `★`, `⑂` và `●` trong thẻ repo của Slide, vẫn lấy từ font của máy, nên hình dạng có thể khác giữa macOS và Ubuntu.
- Chữ monospace giữ thứ tự `ui-monospace, SFMono-Regular, Menlo`. Tên `Menlo` được khai báo là JetBrains Mono đóng gói sẵn (`@fontsource/jetbrains-mono`), nên máy không có Menlo, như Ubuntu, vẫn vẽ code bằng một font biết trước.
- Pack `frame-swiss-grid` và `frame-vignelli` yêu cầu Helvetica, Helvetica Neue và Arial. Kit khai báo cả ba tên là Arimo 400/700, font giấy phép SIL OFL 1.1 có cùng độ rộng ký tự với Arial và Helvetica.
- Font của các pack thư viện được nhúng vào trang, và giấy phép nằm trong `templates/frame-library/font-licenses/`.

### Ảnh mẫu để so hình với Voice UI gốc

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

Cách chụp lại ảnh mẫu khi legacy đổi giao diện, cùng định dạng `golden.json`, nằm trong `fixtures/visual-golden/README.md`.

## Mẫu Slide, Frame và HTML Tour của Studio

Chạy `contentkit templates list --details --json` để xem ID, phiên bản, loại nguồn và tùy chọn Chibi. Slide có ba cách viết với ID `editorial-vertical`, `slide-mixed-a` và `slide-algorithm`. Với nguồn GitHub Trending, Voice Kit kiểm tên repo, lệnh trong README và thời lượng MP4 từ 150 đến dưới 180 giây.

Mỗi run Slide mới đổi bố cục mở đầu theo thứ tự `repo-card`, `big-stat`, `terminal`, như `gen-config.mjs` của Voice UI gốc. Bố cục này là lớp vỏ của cả video: khung, kiểu chữ, màu nhấn và slide mở đầu. Voice Kit đếm số run đã có của cùng ID template trong lịch sử, chọn bố cục theo số đó, rồi ghi vào `generation.slideHero` của run và trường `hero` của plan, nên resume và render lại giữ nguyên bố cục. Video từ nguồn GitHub Trending luôn dùng `repo-card`. Plan đã có `hero`, ví dụ config nhập từ bản gốc, giữ giá trị của nó.

Mẫu `slide-mixed-a` nhận thêm kiểu nội dung hỗn hợp qua `--video-settings`. Trường `mixedProfile` nhận `auto` (tự chọn theo nguồn, mặc định), `algorithm` (giải thích thuật toán), `cli` (hướng dẫn công cụ hoặc CLI) và `news` (tin công nghệ hoặc báo cáo). Ba giá trị khác `auto` thêm đúng đoạn chỉ dẫn của `src/voice/mixed-profile.mjs` bản gốc vào prompt, sau prompt phong cách Hỗn hợp A, và được ghi vào `generation.mixedProfile` của run. Template khác nhận `mixedProfile` khác `auto` thì lệnh dừng với `invalid_arguments` trước khi gọi AI. Studio hiện ô **Kiểu nội dung hỗn hợp** khi người vận hành chọn mẫu Slide Hỗn hợp A.

```sh
contentkit run --config ./contentkit.yaml --template slide-mixed-a \
  --text 'Cách cài và kiểm tra một công cụ dòng lệnh' --video-settings '{"mixedProfile":"cli"}' --json
```

Gallery Frame hiển thị poster và chuyển động từ chính pack. Nút **Chọn xoay vòng** chọn một mẫu cụ thể trong nhóm đang hiển thị. Studio lưu `ID@VERSION` khi tạo video hoặc lưu lịch và dùng lại lựa chọn đó khi chạy. Để lấy trang preview độc lập, chạy `contentkit templates preview --template frame-compare-a-b@1.0.0 --chibi false --json`.

Mẫu `html-tour-generated` nhận chủ đề, văn bản, Markdown hoặc URL. Voice Kit sinh HTML tĩnh theo `tourTheme` của pack, kiểm tài nguyên cục bộ, sau đó yêu cầu camera plan tham chiếu các vùng `data-tour-focus` đã lưu. Chromium đo vùng focus trong snapshot. `resume` dùng lại trang đã lưu nếu pha camera cần chạy lại.

```sh
contentkit run --config ./contentkit.yaml --template html-tour-generated \
  --topic 'Cách kiểm tra kết quả của một phép tính' --json
```

## Nhạc nền tùy chọn

Studio có thể lưu các bản MP3 hoặc WAV tối đa 8 MB cho mục **Tạo video**. Chọn một bản, chọn **Ngẫu nhiên** để Studio chọn từ thư viện, hoặc chọn **Không thêm**. Studio lưu ID bản nhạc ngay khi tạo job. Voice Kit chụp bản nhạc vào run để retry dùng cùng bản. Với nguồn tin tức, mẫu hỗ trợ Chibi dùng Chibi Compare A/B làm mặc định. Có thể đổi nhân vật hoặc tắt Chibi.

Volume mặc định là 14% theo Voice UI gốc và hạ còn một nửa trong các khoảng có lời. Nhạc lặp theo clip, vào dần trong giây đầu và tắt dần trong 1,5 giây cuối, kể cả khi có outro. Khi chọn nhạc riêng cho Frame, Voice Kit dùng bản đó và giữ SFX của mẫu.

```sh
contentkit run --config ./contentkit.yaml --template editorial-vertical \
  --topic 'Tìm hiểu quy trình dựng video' --music-file ./nhac-nen.mp3 \
  --video-settings '{"musicVolume":10}' --json
```

## Render Ads và profile `ads-default`

Dùng pack `outputSchema: ads-plan/v1` với `renderer.kind: remotion` và `renderer.composition: ads-video` (pack dựng sẵn `ads-vertical` hoặc pack tùy chỉnh khai báo `assetsDir`). Các tùy chọn template đã đăng ký (`glass`, `poster`, `minimal`, `pop`, `neon`), font cục bộ (`renderer.ads.fontAssetId`), bảng màu (`renderer.ads.palette`) và toàn bộ ảnh sản phẩm được snapshot theo run và kiểm tra trước bước giọng nói/render. Bộ chọn xoay vòng visual template cho workflow (`selectAdsVisualTemplate`) tách riêng khỏi lệnh render một lần; mỗi run ghim chính xác visual template trong `plan.json`.

- Khi workflow Ads không chỉ định `--voice-profile`, Voice Kit tự chọn `ads-default` (dùng VieNeu `model-default` theo model/revision hiệu lực của project, không cần file giọng mẫu nếu project cấu hình profile mặc định khác kiểu `reference`).
- Khi truyền `--voice-profile <id>` hợp lệ, profile được resolve và ghim vào `run.json` trước TTS. Khi truyền cả `--voice-profile` và `--voice-ref`, `--voice-ref` được ưu tiên cho lượt chạy đó.
- `resume` luôn dùng lại profile, pack snapshot, palette, schema, timing và model revision đã ghim trong run cũ kể cả khi cấu hình mặc định thay đổi hoặc khi rollback bằng `capabilities.disabledRenderers: [ads-video]` để chặn job Ads mới.

```sh
contentkit templates check --path ./templates/ads-vertical
contentkit render --config ./contentkit.yaml --template ads-vertical \
  --plan ./templates/ads-vertical/examples/plan.json --json
contentkit resume --config ./contentkit.yaml --run-id RUN_ID --json
```

Lệnh `render --plan` cũng nhận config Ads legacy (`ads.config.json`) thông qua adapter `mapLegacyAdsPlan`. Mọi đường dẫn ảnh ngoài snapshot, URL mạng, sai kiểu file hoặc schema lỗi đều dừng ở stage `preflight` trước khi chạy VieNeu/Chromium và không công bố manifest. Artifact hoàn chỉnh được probe bằng `ffprobe`, ghi sidecar `publish-meta/v1` và manifest V1 khớp cả hai hash SHA-256 của MP4 và sidecar.
