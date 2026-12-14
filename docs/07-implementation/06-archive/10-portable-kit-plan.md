---
title: Kế hoạch triển khai bộ sinh nội dung có thể cài độc lập
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# Kế hoạch triển khai bộ sinh nội dung có thể cài độc lập

[Thiết kế, skeleton, cấu hình và hợp đồng template](../../06-specs/03-portable-kit-design.md)

## Thư mục làm việc

| Vai trò | Đường dẫn tương đối từ root của repo mới |
|---|---|
| Project cần triển khai | `.` |
| Source Voice UI và baseline media | `../create-video-from-md/my-ai-news-video` |
| Source gateway Python | `../ai-cli-wrapper` |

Khi mở agent từ repo này, đọc `AGENTS.md` ở root để xác định nhiệm vụ và phạm vi. Các đường dẫn source trong kế hoạch thuộc project được ghi ở bảng trên. Nếu hai project nguồn nằm chỗ khác trên máy đích, xác định lại checkout tương ứng trong phiên làm việc. Cấu hình lúc chạy dùng file config của kit và URL gateway.

## Mục tiêu bàn giao

Trên một máy sạch, người dùng cài `voice-content-kit` và dùng `ai-cli-wrapper` cài cùng máy hoặc đã triển khai ở chỗ khác. Họ đưa URL, chủ đề, văn bản hoặc file Markdown cùng một template tự tạo. CLI tạo script và metadata, hoặc xuất MP4 với giọng và phụ đề đã chọn. Đổi endpoint cùng giao thức chỉ sửa cấu hình. Dùng gateway khác giao thức bằng cách đổi profile đã khai báo.

Triển khai trong repo Git mới `voice-content-kit`, có lockfile, CI, lịch sử thay đổi và quy trình phát hành riêng. Repo nguồn `../create-video-from-md/my-ai-news-video` cung cấp baseline và fixture để kiểm chứng từng phần. Từng PR trong repo mới chuyển một ranh giới service hoặc một đường chạy nhỏ, kiểm chứng bằng dữ liệu tham chiếu trước khi nối service tiếp theo. Luồng production hiện tại tiếp tục hoạt động trong thời gian triển khai. Tên package, lệnh CLI và cấu hình trong hai tài liệu là đề xuất.

## Thứ tự và điều kiện bàn giao

| Mốc | Phụ thuộc | Phạm vi | Điều kiện qua mốc |
|---|---|---|---|
| M0. Đo baseline | Checkout hiện tại và wrapper | Fixture, contract gateway, đường dẫn, timing và định danh export | Có output tham chiếu, schema `slide-plan/v1` và số đo giới hạn thực tế |
| M1. Sinh nội dung | M0 | Config, nguồn, template, AI adapter, artifact và CLI | Chạy template tự tạo qua wrapper, đổi URL bằng config và qua test mất phản hồi mà không gửi trùng |
| M2. Sinh video | M1 | VieNeu, phụ đề, Remotion, resume | Lệnh headless tạo MP4 đúng thông số, timing và asset của từng run trong root ngoài repo |
| M3. Cài trên máy sạch | M2 | Package, installer, tài liệu, smoke test | Cài đúng hai artifact có checksum, chạy cùng máy và qua mạng riêng, render fixture offline sau setup |
| M4. Chuyển Voice UI và các mode cũ | M2 cho spike, M3 cho rollout | UI adapter, Frame, Tour, Ads, batch và export tương thích | UI có parity và rollback. Bật export riêng sau khi chứng minh lặp an toàn và giữ lịch cũ bằng fixture |

### M0. Đo baseline và kiểm tra tính khả thi

[Baseline M0 và lệnh tái hiện](../07-milestones/01-m0-baseline.md)

1. Chốt snapshot của checkout video và wrapper làm baseline theo commit hoặc hash, có danh sách thay đổi đang làm dở. Ghi fixture đủ cho text, một URL public, một template Slide và một template Frame. Fixture không chứa credential, dữ liệu cá nhân hay giọng chưa có quyền phân phối.
2. Ghi danh sách artifact và trường bắt buộc của từng mode. Chụp thứ tự stage, thời lượng audio, cue phụ đề, kích thước MP4, caption/hashtag, style và cách đặt tên. Chọn một fixture Slide để kiểm tra theo nội dung và thông số media. Hash video chỉ dùng trong môi trường cùng phiên bản renderer và font.
3. Đo prompt thực sau khi ghép template và URL, bao gồm ký tự/byte, JS output hoặc HTML trả về, thời gian tới event đầu/cuối, thông tin khi timeout và parallel. Dùng gateway demo để kiểm tra client, rồi một request thật ở wrapper workspace riêng để kiểm tra credential, model và giới hạn. Wrapper mặc định 120 giây, tối đa 1.800 giây theo config hiện tại. Pipeline cũ có thể chờ 3.600 giây cho stage dài. Nếu các fixture cần vượt giới hạn của wrapper, tách stage, giảm phần ví dụ theo budget hoặc thêm cấu hình server có trần và test cho trường hợp thật.
4. Kiểm kê runtime trên hai máy dự kiến gồm Node, Python, FFmpeg/FFprobe, Chromium, Whisper.cpp, font, model TTS và thư mục cache. Đo một đoạn VieNeu CPU cho từng loại `model-default`, `preset` và `reference`. Nếu cần giọng Anh đầy đủ từ bản đầu, chạy spike với engine phù hợp và kiểm tra riêng cue phụ đề. Gắn kết quả với phiên bản model và engine.
5. Kiểm kê nguồn và quyền phân phối của Remotion, model, font, asset template, nhạc/ảnh branding và model cache. Ghi rõ phần nào nhúng trong package, phần nào do operator cài trên máy. `ai-cli-wrapper` ở đường dẫn hiện tại có package và tarball nhưng checkout được cung cấp không có metadata Git. Chốt nguồn quản lý phiên bản của wrapper trước khi phát hành một bản phụ thuộc mới.
6. Ghim schema và fixture `slide-plan/v1`, quy tắc ánh xạ scene → WAV → frame, số frame của intro/outro/khoảng nghỉ và quy ước đặt basename/legacy slug export. Ghi snapshot `/scheduler/suggestions` với store fixture và xác định fixture response `/logs` và `PIPELINE_RESULT` cho preview Studio lẫn đường trả MP4. Dùng dữ liệu cách ly trong spike.

### M1. Tách core và giao thức

[Kết quả nghiệm thu M1](../07-milestones/02-m1-core.md)

1. Trong repo Git `voice-content-kit` đã khởi tạo, thêm package ESM, khóa dependency, `bin`, package exports và một build thử có allowlist `files`. Thiết lập CI chạy unit/contract test và smoke từ tarball. Tách các contract khỏi entry point, lắp service ở `src/app/` và tạo context riêng cho mỗi run. Không dùng `process.chdir()` để đổi root giữa hai job trong cùng server.
2. Viết schema cho config, template pack V1, request, event và artifact. Cố định precedence, validation path/symlink và giới hạn kích thước. `doctor` kiểm tra quyền ghi, file ref, template, binary, browser và khả năng truy cập gateway. Dùng ngữ cảnh config riêng cho mỗi test. `templates check` chỉ đọc, báo lỗi tới đúng trường/file.
3. Chuyển source resolver thành bước độc lập. Hỗ trợ text/topic/file và URL http(s) public. Giữ kiểm tra URL và redirect của reader, thêm test cho DNS, giới hạn tốc độ/kích thước/thời gian và fallback Firecrawl. URL dẫn tới repo, video hoặc trang có đăng nhập sẽ vào adapter tương ứng khi được hỗ trợ. Trong app local, chỉ mở file từ root được cấp hoặc file người dùng chọn trong cơ chế nhập liệu đã cấu hình.
4. Tách prompt assembly và kiểm tra đầu ra. Dùng schema có version, kiểm tra JSON có bao fence, báo lỗi trường cụ thể và có tối đa số vòng sửa đã cấu hình. Giữ source snapshot đầy đủ ở máy video. Nếu cần giảm prompt, báo phần đã lược và chỉ dùng nguồn đã xác thực. Xuất Markdown, plan và metadata qua atomic write.
5. Cài hai adapter AI từ cùng interface. Ưu tiên wrapper JSON ở spike rồi thêm SSE với parse chunk, event cuối, timeout, abort và lỗi HTTP có provider/run ID. Test `429` và SSE `error: busy`, token sai, response quá lớn, hai transport và reverse-proxy prefix. Với ca ngắt trước `run.started`, sau `run.started`, và sau khi provider hoàn tất nhưng trước khi nhận kết quả, đếm số lần gọi provider. Kết quả nghiệm thu là attempt được giữ, `resume` không gửi lặp ở `dispatch_unknown`, chỉ commit plan sau tín hiệu hoàn tất đúng adapter và schema pass.
6. Nối CLI `init`, `templates list/check`, `generate`, `status` và manifest lưu run. Đảm bảo `generate` chạy khi chưa cài TTS/Chromium. Thêm fixture template tự tạo đi từ text đến metadata, và URL tới cùng artifact. Gate kiểm tra CLI ở thư mục khác repo và cấu hình dùng path có dấu cách hoặc ký tự tiếng Việt.

### M2. Giọng, phụ đề, render headless và phục hồi

[Kết quả nghiệm thu M2](../07-milestones/03-m2-video.md)

1. Bọc VieNeu batch runner đang có. Nhận profile đã validate, sinh JSONL và đọc WAV theo từng đoạn. Tách thời gian đo, concat, loudness và cache hiện có ra khỏi file CLI. Model mặc định, preset và audio ref là ba đường riêng. Test ref không tồn tại, ref đổi nhưng tên file giữ nguyên, đổi engine/ngôn ngữ, audio im lặng và metadata timing sai. Lỗi ngôn ngữ chưa hỗ trợ xuất hiện ở preflight.
2. Dùng `ffmpeg` và `ffprobe` đã resolve từ config/PATH. Thay cách tạo `temp` dùng chung bằng thư mục tạm theo run. Khi bật word captions, cài model aligner có phiên bản qua bước setup, ghi cache ngoài run. Với caption dịch hoặc phân bố theo đoạn, metadata đánh dấu timing xấp xỉ. Tắt captions vẫn phải giữ timing voice cho renderer.
3. Tách composition Slide thành entry point đóng gói. Dùng props cuối và catalog asset theo run. Test thiếu timing, cue bắt buộc, asset và kích thước không hỗ trợ. Kiểm tra độ chính xác cue và timeline tại các mốc đã chốt M0 bằng fixture có intro, outro và khoảng nghỉ. Render hai run có asset trùng tên nhưng nội dung khác. Dùng bundle và cache có khóa theo phiên bản renderer/template.
4. Cài stage runner cho `generate`, `run`, `render`, `resume`. Hai process resume cùng ID chỉ có một owner. Commit checkpoint sau validation và giữ snapshot của run khi resume. Cùng plan hợp lệ thì không gọi AI lại. Một rerun đổi ref chỉ chạy lại voice, captions và render. Đổi style chỉ chạy lại render khi narration/timing khớp. Test riêng `dispatch_unknown` và rerun được xác nhận, kể cả adapter không trả được request ID.
5. Nghiệm thu hai process chung cache key, hai exporter tranh cùng đích, và dừng giữa lúc ghi cache hoặc MP4. Khóa qua process, thu hồi owner đã chết, staging và commit atomic phải đảm bảo không có file dở hoặc artifact của run lẫn vào nhau. Giới hạn AI/TTS/render độc lập, tôn trọng capacity của wrapper và kiểm tra shutdown/cancel.

Xác nhận lần lượt từng đoạn đường trong repo mới. Chạy `SourceService` và `TemplateService` với fixture dữ liệu, sau đó cho `GenerationService` tạo plan qua wrapper. Chạy `VoiceService` trực tiếp từ một plan đã chốt để kiểm tra WAV. Dùng WAV đó để kiểm tra `CaptionService`, rồi dùng plan/WAV/cue đã lưu để render Remotion. Sau khi từng service qua kiểm tra, mới chạy cùng ca thử xuyên từ URL tới MP4. Baseline và lệnh tái hiện đi cùng từng PR để review phần thay đổi cụ thể.

### M3. Đóng gói và hướng dẫn cài trên máy mới

[Hướng dẫn cài](../../01-setup/05-install-release.md) · [Kết quả nghiệm thu M3](../07-milestones/04-m3-release.md)

1. Tạo tarball Node bằng `npm pack` từ package đã build. Kiểm kê Python helper, template mẫu, schema, renderer entry point, font và asset runtime. Playwright, Whisper wrapper và font dùng khi chạy phải nằm trong package hoặc installer theo capability, kể cả khi hiện ở `devDependencies`. Xác nhận với package directory chỉ đọc, prefix và cache mới, ngoài checkout và không có manifest generated từ máy cũ.
2. Dùng bản kit Python hiện có qua `kit.sh build`. Cố định bản phân phối wrapper và lockfile đã nghiệm thu. Bổ sung recipe wheel nếu deployment cần pip hoặc registry nội bộ. Wrapper riêng có CLI provider, auth và workspace của host gateway. Máy video cài venv media riêng cho VieNeu, FFmpeg/FFprobe và Chromium. Whisper và model là tùy chọn setup theo profile.
3. Ghim phiên bản/nguồn cài theo capability `generate`, TTS, captions và render. Cài từ đúng hai artifact có checksum trên macOS Apple Silicon và Linux x86_64 CPU nếu công bố hỗ trợ cả hai. Windows qua WSL2 nghiệm thu riêng. Chạy `generate` trước khi cài media. Sau setup, tắt mạng rồi render fixture cục bộ. Ghi lệnh, log `doctor` và thông số MP4 cho từng máy.
4. Viết và chạy recipe hai package cùng máy và gateway máy khác qua TLS proxy hoặc tunnel. Test đổi base URL có prefix, xác thực bằng workspace/model đã cấu hình và request từ máy video không có CLI provider. Chốt hết slot JSON/SSE và timeout client/proxy/provider. Máy gateway không có quyền đọc file nguồn local của máy video. Kiểm tra token chỉ ở server hoặc CLI.

### M4. Chuyển Voice UI và workflow đang chạy

[Adapter, fixture và trạng thái nghiệm thu M4](../07-milestones/05-m4-legacy-integration.md)

1. Bật adapter `/pipeline` theo workspace thử. Ghim engine lúc nhận job, để tắt cờ chỉ đổi đường đi của job mới. Replay A–Z, manual, batch và `/stop` qua fixture. Kiểm tra `/logs`, `PIPELINE_RESULT`, reconnect, lỗi từng stage, hai job đồng thời, kết quả trả Studio và đường tải/xem MP4 Slide. Chỉ bật mặc định khi có parity và xác minh rollback khi đang có job.
2. Frame chuyển bằng manifest adapter, giữ dependency `assetTemplate`, layout/readability, audio mix và rule outro. Đóng gói hoặc cho phép rõ JS/asset đã khai báo, chạy offline với một Frame thường và một template có rule riêng. So hình ở mốc chuyển cảnh, đo tiếng/cue, kiểm dọn staging khi hủy và chỉ xuất sau khi media hợp lệ. Tour giữ pipeline HTML/camera và bbox. Ads giữ profile giọng và composition. Mixed/stickman/algo giữ schema riêng. Manim và batch chuyên biệt giữ entry point cũ tới khi fixture parity qua.
3. Hỗ trợ đọc thư mục nội dung cũ và các biến thể `vi`/`en` ở chế độ chỉ đọc trước. Nếu cần chuyển dữ liệu, công cụ migration có `--dry-run`, ghi tới root mới, so sánh mapping artifact/slug/metadata và mở plan cũ qua compatibility adapter. Mọi migration theo patch release có biên bản, lựa chọn rollback và backup output dùng chung.
4. Giữ checkout, port, store và flow Orca 17:30 hiện tại trong rollout. Nghiệm thu exporter với store/publisher giả cho TikTok, Instagram, Threads và YouTube. Case bắt buộc gồm hai video trùng slug khác ngày, bản `vi`/`en`, export cùng artifact hai lần, hai exporter song song, tiến trình chết giữa ghi metadata và commit, và lịch `scheduled`/`uncertain`. Snapshot đề xuất trước/sau phải giữ các video đã xử lý ngoài đề xuất, kiểm tra đúng `title*.md`, không đổi mtime khi export lặp và payload vẫn `postNow: false`. Tắt UI rollout hoặc export rồi xác minh đọc lại lịch cũ. Chỉ bật export thật sau nghiệm thu riêng cho workspace chọn dùng.

## Luồng nghiệm thu đề xuất

Ví dụ lệnh mục tiêu cho bản đóng gói, chạy từ thư mục dữ liệu của người dùng.

```bash
shasum -a 256 -c SHA256SUMS
mkdir ./contentkit-install
tar -xzf voice-content-kit-0.1.0.tgz --strip-components=1 -C ./contentkit-install
bash ./contentkit-install/runtime/install.sh
export PATH="$PWD/contentkit-install/bin:$PATH"
contentkit init --dir ./my-content
contentkit doctor --config ./my-content/contentkit.yaml
contentkit templates check --path ./my-content/templates/editorial-vertical
contentkit generate --config ./my-content/contentkit.yaml --template editorial-vertical --topic 'Giới thiệu Git worktree'
contentkit run --config ./my-content/contentkit.yaml --template editorial-vertical --url https://example.org/article --language vi
contentkit run --config ./my-content/contentkit.yaml --template-path ./my-content/templates/editorial-vertical --file ./my-content/inputs/brief.md --voice-ref ./my-content/voices/vi.wav --language vi
contentkit resume --config ./my-content/contentkit.yaml --run-id RUN_ID
```

URL trong ví dụ là placeholder. Acceptance dùng một URL public do nhóm chọn làm fixture, có nguồn ổn định hoặc HTTP fixture server cho CI. Nội dung thật dùng đúng workspace, token và giới hạn đã cấu hình trên wrapper. Smoke có cả template mẫu lẫn template tự viết, không cần mở UI khi chạy CLI.

| Nhóm | Bằng chứng cần giữ |
|---|---|
| Cài mới | Log install từ tarball/kit, `doctor` pass, output run ở thư mục trống ngoài repo, cùng phiên bản trên hai máy |
| Input/template | URL có provenance, text/topic/file được xử lý đúng, một template tự viết chạy chỉ bằng config, template sai bị chặn trước AI |
| Gateway | Hai base URL cùng giao thức, switching sang gateway cũ bằng config, remote không có shared filesystem, 401/403/422/429, timeout và SSE thiếu event kết thúc được phân loại đúng |
| Giọng/phụ đề | WAV và MP4 tiếng Việt với preset và ref riêng, cue khớp timing đã đo, ngôn ngữ không hỗ trợ fail ở preflight, caption tắt/word/segment xuất đúng |
| Render | MP4 có hai track đã kiểm tra, path có dấu cách, asset/font ổn định, batch không cần UI hoặc Edge và các render đồng thời không trộn dữ liệu |
| Khôi phục | Tắt giữa stage rồi resume, lỗi TTS giữ plan hợp lệ, token không rò vào log, retry không nhân đôi artifact, export lại không tạo đề xuất đăng trùng |
| Tích hợp | Voice UI legacy và batch qua cờ rollout, các fixture Slide/Frame/Tour/Ads pass, lịch đã xác nhận của workspace hiện tại vẫn đọc được |

## Việc kiểm tra trong đợt điều tra

- Đã đọc đường đi từ `POST /pipeline` qua `gen-pipeline.mjs`, các stage giọng/phụ đề và hai đường render. Đã kiểm tra cấu trúc kit tarball tại wrapper và chạy 11 bài kiểm thử hiện có của wrapper. Các bài đều qua, có một cảnh báo deprecation của Starlette TestClient.
- Kết quả triển khai sau đợt điều tra nằm trong [M0](../07-milestones/01-m0-baseline.md), [M1](../07-milestones/02-m1-core.md), [M2](../07-milestones/03-m2-video.md) và [M3](../07-milestones/04-m3-release.md).
- Mốc đầu giả định bản phân phối dùng nội bộ, template mẫu V1 dùng layout đã đăng ký và tiếng Việt là cấu hình đầu tiên được nghiệm thu. Nếu cần cho người dùng tự tải HTML/JS hoặc cần tiếng Anh cùng ngày phát hành, đưa hai capability này vào spike M0 để định lượng trước khi khóa phạm vi M1–M2.

## Theo dõi phát hiện review

| Review | Mốc phải qua |
|---|---|
| F01 · P0 | M1 chứng minh `dispatch_unknown` không tự gọi lại, M2 kiểm tra `resume` giữ nguyên chính sách |
| F02 · P0 | M4 chứng minh bàn giao MP4 lặp an toàn và khớp metadata trước khi bật export |
| F03 · P0 | M2 chốt timing và asset theo run, M3 chứng minh từ tarball trên máy sạch |
| F04 · P1 | M0 đo workload, M1 kiểm tra lỗi adapter, M3 kiểm tra đường truyền hai máy |
| F05 · P1 | M3 xác nhận dependency và smoke từ đúng hai artifact phân phối |
| F06 · P1 | M0/M1 khóa schema, ID, snapshot template và path, M4 giữ dependency Frame |
| F07 · P1 | M2 xác nhận ba loại voice profile và cue sau khi xử lý WAV cuối |
| F08 · P1 | M4 kiểm tra Frame offline, parity media, hủy và staging |
| F09 · P1 | M2 kiểm tra khóa qua process và cache, M4 kiểm tra khóa export ở scheduler |

M0 có thể bắt đầu bằng fixture. Các mục trên là điều kiện nghiệm thu triển khai. [Review độc lập](../../08-reviews/01-2026-12-03-portable-kit-design.md)
