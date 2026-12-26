---
review_format: "document-review/v1"
title: "Review độc lập thiết kế voice-content-kit"
date: "2026-12-03"
verdict: "revise"
scope: "Review tĩnh thiết kế và kế hoạch, đối chiếu source của my-ai-news-video và ai-cli-wrapper, kiểm kê tarball Python và đọc cấu hình Orca 17:30."
type: explanation
audience: [dev, pm]
sources:
  - docs/06-specs/03-portable-kit-design.md
  - docs/07-implementation/06-archive/10-portable-kit-plan.md
last_verified: 2026-12-14
---

# Review độc lập thiết kế voice-content-kit

## 1. Tổng quan

**Giữ kiến trúc hai package và có thể bắt đầu spike M0. Chưa nên chuyển Voice UI sang core mới hoặc đưa MP4 của kit vào lịch Orca 17:30.** Node sở hữu pipeline, media và artifact. Wrapper Python sở hữu việc gọi provider qua HTTP. Ba điểm chặn theo từng mốc là xử lý request AI mất phản hồi, contract timing và asset cho render độc lập, và bàn giao MP4 đúng phiên bản cho scheduler.

## 2. Tài liệu và phạm vi

- [Thiết kế](../06-specs/03-portable-kit-design.md) và [kế hoạch](../07-implementation/06-archive/10-portable-kit-plan.md) được đối chiếu với source của hai project.
- Phiên review gốc chỉ đọc source, kiểm kê tarball Python và đọc cấu hình automation Orca. Cài sạch, gọi provider, render và đặt lịch thật chưa được xác minh.

## 3. Phát hiện

### F01 | P0 | M1–M2 cần contract cho request AI mất phản hồi

**Vị trí:** [Wrapper API](https://github.com/anhnq15/ai-cli-wrapper/blob/14696b4/src/ai_cli_wrapper/api.py#L70), [kế hoạch resume](../07-implementation/06-archive/10-portable-kit-plan.md#m2-giọng-phụ-đề-render-headless-và-phục-hồi).

**Nhận xét:** JSON chỉ trả ID khi thành công. SSE cấp ID qua `run.started`. Wrapper chưa lưu kết quả theo ID và chưa có endpoint tra cứu hay khóa chống gửi lặp.

**Tác động:** Sau khi mất kết nối, `resume` thiếu căn cứ để biết provider đã chạy tới đâu. Tự động gửi lại có thể tạo lần gọi thứ hai.

**Đề xuất:** Ghi trạng thái chưa xác định sau dispatch, giữ ID nếu đã nhận và yêu cầu quyết định rõ ràng trước khi gửi lại. Nếu cần tự động nối lại, bổ sung contract tra cứu và idempotency phía wrapper. Nghiệm thu ba ca mất kết nối trước `run.started`, sau `run.started`, và sau khi provider hoàn tất nhưng trước khi client nhận kết quả. Đếm số lần gọi provider và xác nhận plan chỉ được commit khi hợp lệ.

### F02 | P0 | M4 cần bàn giao MP4 đúng phiên bản cho scheduler

**Vị trí:** [Quét MP4 và sinh đề xuất](../../../create-video-from-md/my-ai-news-video/voice-ui.mjs#L1135), [nhận diện phiên bản](../../../create-video-from-md/my-ai-news-video/src/voice/scheduler/native-schedule.mjs#L26), [tìm title theo mtime](../../../create-video-from-md/my-ai-news-video/src/voice/scheduler-publish-metadata.mjs#L113), [lưu lịch và gọi publisher](../../../create-video-from-md/my-ai-news-video/voice-ui.mjs#L1341).

**Nhận xét:** Scheduler quét trực tiếp `out/`, nhận diện phiên bản bằng basename và mtime, rồi tìm `title*.md` theo loại, slug, ngôn ngữ và thời điểm render. `POST /schedule` có thể kích hoạt `runTick()` ngay với job native khi `postNow: false`.

**Tác động:** Copy đè có thể đổi mtime và tạo lại đề xuất cho bản đã có lịch. Đưa MP4 ra trước metadata có thể khiến automation đọc thiếu title hoặc lấy title của lần render cũ.

**Đề xuất:** Export lặp an toàn theo định danh artifact và từ chối xung đột basename. Chuẩn bị metadata trước, rồi đổi tên MP4 từ staging cùng filesystem vào `out/`. Nghiệm thu hai video trùng slug khác ngày, bản `vi` và `en`, export cùng artifact hai lần, hai exporter đồng thời và job `scheduled` hoặc `uncertain`. Kiểm tra payload Instagram, Threads, YouTube và TikTok bằng store riêng và publisher giả.

### F03 | P0 | M2–M3 cần contract asset và timing cho Remotion headless

**Vị trí:** [Remotion Root](../../../create-video-from-md/my-ai-news-video/src/Root.tsx#L1), [Slide đọc timing và asset](../../../create-video-from-md/my-ai-news-video/src/SlideVideo/index.tsx#L134), [manifest renderer đề xuất](../06-specs/03-portable-kit-design.md#template-do-người-dùng-cung-cấp).

**Nhận xét:** Entry point hiện import ba manifest generated. Slide tìm timing, cue và ảnh qua `staticFile()`, có thể rơi về timing preview và trả kích thước từ hằng số composition.

**Tác động:** Video có thể xuất thành công với timing sai, thiếu cue hoặc bỏ qua kích thước trong template nếu chỉ truyền `plan.json` sang composition cũ.

**Đề xuất:** Dùng entry point headless riêng với composition ID ổn định và ánh xạ asset theo run. Quy định nguồn quyết định `width`, `height` và `fps`. Render cuối phải fail khi thiếu timing hoặc asset bắt buộc. Nghiệm thu từ tarball với hai run có asset trùng tên nhưng nội dung khác. Đo hình, tiếng, cue và thời lượng theo số frame sai lệch đã định, có tính intro, outro và khoảng nghỉ.

### F04 | P1 | Đổi gateway cần kiểm chứng contract, capacity và kết nối hai máy

**Vị trí:** [CLI wrapper](https://github.com/anhnq15/ai-cli-wrapper/blob/14696b4/src/ai_cli_wrapper/cli.py#L26), [API wrapper](https://github.com/anhnq15/ai-cli-wrapper/blob/14696b4/src/ai_cli_wrapper/api.py#L22), [giới hạn stdout](https://github.com/anhnq15/ai-cli-wrapper/blob/14696b4/src/ai_cli_wrapper/runner.py#L173), [stream legacy](../../../create-video-from-md/my-ai-news-video/src/voice/gateway-stream-runner.mjs#L99).

**Nhận xét:** Wrapper bind loopback. `doctor` kiểm tra binary và credential cục bộ. Request giới hạn 12.000 ký tự prompt và runner giới hạn 2.000.000 byte stdout. Khi hết slot, JSON trả `429`, SSE trả `error: busy` qua HTTP 200. Gateway cũ có cơ chế chờ output ổn định đặc thù.

**Tác động:** Hai profile cùng chạy được trên máy dev vẫn có thể khác nhau về địa chỉ tiếp cận, thời điểm kết thúc stream và lỗi có thể retry.

**Đề xuất:** Chốt recipe reverse proxy hoặc tunnel, timeout theo từng lớp và hành vi lỗi của từng adapter. Đo prompt sau khi ghép và stdout thực trên fixture M0. Test đổi base URL có prefix, đổi transport, đúng workspace/model, hết slot, stream dở dang và một request có quyền từ máy video không có CLI provider. Wrapper SSE chỉ commit sau `run.completed`.

### F05 | P1 | Cài sạch cần ma trận dependency theo capability

**Vị trí:** [Kit shell](https://github.com/anhnq15/ai-cli-wrapper/blob/14696b4/kit.sh#L7), [setup wrapper](https://github.com/anhnq15/ai-cli-wrapper/blob/14696b4/src/ai_cli_wrapper/kit.py#L108), [dependency video](../../../create-video-from-md/my-ai-news-video/package.json#L24), [kế hoạch đóng gói](../07-implementation/06-archive/10-portable-kit-plan.md#m3-đóng-gói-và-hướng-dẫn-cài-trên-máy-mới).

**Nhận xét:** Tarball wrapper đã có source, web assets và `uv.lock`. Host cần `uv`, binary provider và auth riêng. Baseline Node đặt Playwright, package Whisper và font trong `devDependencies`.

**Tác động:** Checkout phát triển có thể che thiếu dependency hoặc phụ thuộc đường dẫn máy cũ khi cài từ tarball.

**Đề xuất:** Chốt nguồn cài và phiên bản theo capability. Dùng đúng hai artifact có checksum với prefix/cache mới, ngoài checkout và package directory chỉ đọc. Nghiệm thu trên macOS Apple Silicon và Linux x86_64 nếu công bố hỗ trợ cả hai. `generate` chạy trước khi cài media. Sau setup, fixture render local chạy khi tắt mạng.

### F06 | P1 | Service và template cần quy tắc sở hữu dữ liệu rõ ràng

**Vị trí:** [Service và path đề xuất](../06-specs/03-portable-kit-design.md#ranh-giới-module-service), [Template V1](../06-specs/03-portable-kit-design.md#template-do-người-dùng-cung-cấp), [Frame asset fallback](../../../create-video-from-md/my-ai-news-video/src/voice/frameTemplate.mjs#L46).

**Nhận xét:** Tài liệu chưa chốt schema `slide-plan/v1`, cách xử lý trùng template ID/version và cách lưu snapshot khi pack thay đổi. Frame legacy có `assetTemplate` trỏ sang pack khác.

**Tác động:** Resume có thể dùng template khác lần chạy đầu. Adapter Frame có thể thiếu asset ngoài pack khi đóng gói.

**Đề xuất:** Pipeline sở hữu thứ tự, retry và chính sách vô hiệu hóa. Artifact service sở hữu lock và commit. Các service nhận context bất biến theo run. Snapshot tài nguyên đã resolve, kiểm tra containment cho prompt, example, ảnh, font và các path từ plan. Adapter Frame khai báo dependency giữa pack hoặc đóng gói asset vào pack. Test đổi `cwd`, Unicode, dấu cách, trùng ID và symlink ra ngoài root.

### F07 | P1 | VieNeu cần ba nhánh profile và caption cần đo theo WAV cuối

**Vị trí:** [Nhánh ref hiện tại](../../../create-video-from-md/my-ai-news-video/gen-voice.mjs#L348), [VieNeu helper](../../../create-video-from-md/my-ai-news-video/scripts/vieneu-infer-batch.py#L68), [Whisper](../../../create-video-from-md/my-ai-news-video/sub.mjs#L52), [caption dịch](../../../create-video-from-md/my-ai-news-video/sub.mjs#L204).

**Nhận xét:** Python helper hỗ trợ `model-default` khi thiếu preset và ref, nhưng Node buộc có ref nếu thiếu preset. VieNeu enroll audio trực tiếp. Phụ đề tiếng Việt có timestamp Whisper. Âm thanh tiếng Anh với caption Việt dùng timing xấp xỉ theo đoạn.

**Tác động:** Bọc nguyên CLI có thể làm sai contract `model-default`, vô hiệu hóa cache sai khi ref đổi hoặc xuất cue lệch sau khi concat và đổi tempo.

**Đề xuất:** Validate ba profile riêng theo model đã pin, một ref mỗi batch và hành vi rõ với `textPath`. Cache gồm revision model và hash nội dung ref. Test `model-default` và `preset` trên máy không có ref, thay ref giữ nguyên tên, cue có thứ tự và nằm trong WAV cuối, và `disabled` chạy được khi chưa cài Whisper nhưng vẫn có timing cho renderer.

### F08 | P1 | Frame headless còn phụ thuộc checkout và ghi vào đích xuất bản

**Vị trí:** [Headless và readability](../../../create-video-from-md/my-ai-news-video/render-frame.mjs#L512), [asset và đích ghi](../../../create-video-from-md/my-ai-news-video/render-frame.mjs#L641).

**Nhận xét:** Frame đã dùng Playwright headless. Renderer còn đọc template theo `cwd`, lấy nhạc, SFX và outro từ `public/`, và ghi đích cuối trong `out/`.

**Tác động:** Frame có thể hụt asset, mất parity bố cục hoặc để scheduler nhìn thấy file chưa hoàn chỉnh.

**Đề xuất:** Giữ Frame ở M4. Adapter phải giữ layout/readability, audio mix và rule outro theo template. Chốt HTML/JS và tài nguyên được phép tải. Nghiệm thu Frame thường và một template có rule riêng khi mạng tắt, so hình tại các mốc chuyển cảnh, kiểm tiếng và cue, kiểm dọn file tạm khi hủy và chỉ xuất sau validation media.

### F09 | P1 | Lock theo run chưa bao phủ cache và đích export

**Vị trí:** [Thư mục tạm phụ đề](../../../create-video-from-md/my-ai-news-video/sub.mjs#L97), [ghi cache voice](../../../create-video-from-md/my-ai-news-video/gen-voice.mjs#L723), [kế hoạch checkpoint](../07-implementation/06-archive/10-portable-kit-plan.md#m2-giọng-phụ-đề-render-headless-và-phục-hồi).

**Nhận xét:** Baseline phụ đề dùng thư mục `cwd/temp` chung và có nhánh xóa cả thư mục. Voice ghi trực tiếp vào cache. Kế hoạch chưa chốt cơ chế lock qua process và khi process chết.

**Tác động:** Run song song có thể đọc cache chưa hoàn chỉnh, xóa file của nhau hoặc tranh chấp cùng một đích export.

**Đề xuất:** Dùng staging theo run, commit sau validation và xác định quy tắc thu hồi lock. Test hai process `resume` cùng ID, hai run chung cache và dừng giữa lúc ghi rồi khởi động lại. Đổi ref chỉ chạy lại voice, caption và render. Đổi style chỉ chạy lại render khi narration và timing còn khớp.

## 4. Đối chiếu tài liệu

- M2/M3 nghiệm thu Slide headless. Frame, Tour, Ads và các nhánh chuyên biệt chuyển ở M4 theo fixture riêng. [Phạm vi bản đầu](../06-specs/03-portable-kit-design.md#ranh-giới-bản-cài-đầu), [bảng mốc](../07-implementation/06-archive/10-portable-kit-plan.md#thứ-tự-và-điều-kiện-bàn-giao)
- Adapter `/pipeline` bao phủ A–Z. Manual, batch và `/stop` vẫn cần parity riêng. UI đọc SSE `/logs` cùng `PIPELINE_RESULT`; Slide legacy trả link Studio, còn UI dùng `video` để mở `/frame-video`. Cần fixture cho cả hai kiểu kết quả trước khi đưa MP4 Slide vào UI. [Pipeline legacy](../../../create-video-from-md/my-ai-news-video/gen-pipeline.mjs#L364), [UI đọc SSE](../../../create-video-from-md/my-ai-news-video/voice-ui.html#L2849), [dừng theo section](../../../create-video-from-md/my-ai-news-video/voice-ui.mjs#L2072)
- Cấu hình Orca được xác nhận trong phiên review. Automation **Lên lịch video theo giờ đề xuất** bật hằng ngày lúc **17:30 `Asia/Ho_Chi_Minh`**, trên checkout chính. Prompt gọi `scripts/schedule-suggested-videos.mjs` bằng Node theo đường dẫn tuyệt đối. Script dùng Voice UI loopback, đối chiếu lại giờ đề xuất rồi gửi lịch. [Script Orca gọi](../../../create-video-from-md/my-ai-news-video/scripts/schedule-suggested-videos.mjs#L3)

## 5. Đề xuất cải thiện

- Ghim engine cho từng job tại thời điểm nhận. Tắt cờ rollout chỉ đổi đường đi của job mới. Replay request và SSE từ fixture để kiểm tra UI cũ, kể cả reconnect, stop, hai job đồng thời và hiển thị lỗi theo stage.
- Giữ automation, checkout, port và dữ liệu lịch hiện tại trong đợt chuyển core. Chạy kiểm thử bàn giao với store/publisher riêng. Sau rollback, lịch cũ vẫn đọc được, video đã có lịch vẫn bị loại khỏi đề xuất và payload fixture vẫn giữ đúng `postNow: false`.

## 6. Câu hỏi phản biện

| Câu hỏi | Bằng chứng cần chuẩn bị |
|---|---|
| Khi mất phản hồi AI, client dựa vào đâu để quyết định có gửi lại? | Kết quả ba ca ngắt kết nối và số lần gọi provider. |
| Kit có thể render từ đúng tarball trên máy sạch không? | Log cài và probe MP4 từ hai máy, fixture có asset trùng tên và thời lượng đã định. |
| Export lặp và rollback có giữ nguyên lịch 17:30 không? | Snapshot đề xuất trước/sau, payload bốn nền tảng qua publisher giả và kết quả đọc lịch cũ. |

## 7. Kế hoạch hành động

1. M0 đo workload và chốt contract gateway, template, renderer và định danh export.
2. M1–M3 nghiệm thu từng service bằng fixture rồi cài hai artifact độc lập trên máy sạch. Bản đầu tập trung Slide tiếng Việt và kiểm tra `generate`, `render`, `resume` qua đúng entry point đóng gói.
3. M4 bật Slide theo workspace thử. Xác nhận A–Z, manual, batch, SSE và rollback. Chuyển từng mode còn lại sau parity và bật export riêng sau khi qua fixture scheduler.

## 8. Nguồn tham khảo

Nguồn của review gồm hai tài liệu, các vị trí source được dẫn trong từng phát hiện, tarball `ai-cli-wrapper-kit-0.1.0.tar.gz` hiện có và cấu hình automation đọc qua Orca CLI.
