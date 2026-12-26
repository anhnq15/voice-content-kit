---
title: Bảng tra contentkit.yaml
type: reference
audience: [dev, ops]
sources:
  - src/contracts/config.v1.schema.json
  - src/contracts/ai-account-policy.v1.schema.json
  - src/config/index.mjs
  - src/adapters/ai.mjs
  - src/services/template.mjs
  - src/services/collectors/github-trending.mjs
last_verified: 2026-12-26
---

# Bảng tra contentkit.yaml

`contentkit init` tạo file này. Kit từ chối khoá không có trong bảng và giá trị sai kiểu. Đường dẫn tương đối tính từ thư mục chứa `contentkit.yaml`. Sau khi sửa, chạy `contentkit doctor --config ./contentkit.yaml` để kiểm lại.

Ví dụ thêm Gateway dự phòng, giữ dữ liệu ở ổ khác và tắt loại video Ads:

```yaml
schemaVersion: 1
paths:
  runsDir: /srv/contentkit/data/runs
  outputDir: /srv/contentkit/exports
capabilities:
  disabledRenderers: [ads-video]
ai:
  active: chinh
  strategy: fixed
  order: [chinh, du-phong]
  profiles:
    chinh:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: content-generation
      provider: codex
      tokenEnv: CONTENT_AI_TOKEN
    du-phong:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: content-generation
      provider: claude
      tokenEnv: CONTENT_AI_TOKEN
```

[`tests/docs-reference.test.mjs`](../../tests/docs-reference.test.mjs) so các khoá dưới đây với schema.

## Phiên bản và đường dẫn

"Thư mục dữ liệu" là thư mục cha của `paths.runsDir`.

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `schemaVersion` | Bắt buộc, bằng 1 | Phiên bản định dạng của file. |
| `paths.inputDirs` | `[inputs]` | Các thư mục mà `--file` được đọc. |
| `paths.assetDirs` | `[assets]` | Các thư mục tài nguyên mà lệnh dọn không được xoá. |
| `paths.templateDirs` | `[templates]` | Các thư mục chứa template riêng. |
| `paths.runsDir` | `data/runs` | Nơi giữ run và checkpoint. |
| `paths.outputDir` | `exports` | Nơi xuất MP4. |
| `paths.cacheDir` | `data/cache` | Cache giọng và bundle render. |
| `paths.historyDb` | `state/history.db` trong thư mục dữ liệu | SQLite giữ lịch sử và chống trùng. |
| `paths.receiptsDir` | `receipts` trong thư mục dữ liệu | Receipt bàn giao dùng khi dọn. |
| `paths.pinsDir` | `pins` trong thư mục dữ liệu | Khoá giữ artifact đang dùng. |
| `paths.cleanupDir` | `state/cleanup` trong thư mục dữ liệu | Nhật ký dọn. |
| `paths.chibiProfiles` | `chibi-profiles.json` | Danh mục nhân vật Chibi của project. |

## Dọn dữ liệu và chống trùng

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `cleanup.orphanDays` | 7 | Số ngày trước khi xét dọn run hỏng hoặc bỏ dở. |
| `cleanup.wavCacheDays` | 14 | Số ngày trước khi xét dọn cache WAV không dùng. |
| `cleanup.cleanupDir` | Không đặt | Tên cũ của `paths.cleanupDir`, chỉ dùng khi khoá kia để trống. |
| `dedup.workflowScope` | `default` | Phạm vi chống trùng. Hai lịch dùng tên khác nhau thì không chặn nhau. |
| `dedup.policy` | `default` | `default` chống trùng theo nguồn, template và ngôn ngữ. `source_only` chỉ xét nguồn. `source_template_language` có tác dụng như `default`. |
| `dedup.releaseOnVerifiedPreEffectFailure` | `false` | Khi bật, nhả chỗ đã giữ nếu run lỗi trước khi gửi cho AI. |

## Công cụ, giọng và phụ đề

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `tools.ffmpegBin` | `ffmpeg` | Chương trình FFmpeg. |
| `tools.ffprobeBin` | `ffprobe` | Chương trình FFprobe. |
| `tools.browserBin` | Tự tìm trong `PATH` | Chromium hoặc Chrome Headless Shell. |
| `tools.whisperBin` | `whisper-cli` | Chương trình Whisper.cpp cho phụ đề `word`. |
| `tts.defaultProfileByLanguage.vi` | Không có | ID profile giọng mặc định cho tiếng Việt. |
| `tts.defaultProfileByMode.ads` | `ads-default` | ID profile giọng mặc định cho video Ads. |
| `tts.profiles.*.engine` | Bắt buộc, bằng `vieneu` | Bộ tổng hợp giọng. |
| `tts.profiles.*.language` | Bắt buộc, bằng `vi` | Ngôn ngữ của giọng. |
| `tts.profiles.*.pythonBin` | Bắt buộc | Python trong môi trường media đã chuẩn bị. |
| `tts.profiles.*.model` | Bắt buộc | Tên model hoặc thư mục model bắt đầu bằng dấu chấm. |
| `tts.profiles.*.modelRevision` | Bản ghim của kit | Commit 40 ký tự của model. Bắt buộc với model khác model đi kèm. |
| `tts.profiles.*.tempo` | 1 | Tốc độ đọc, từ 0,5 đến 2. |
| `tts.profiles.*.backend` | `onnx` | Chỉ nhận `onnx`. |
| `tts.profiles.*.device` | `cpu` | Chỉ nhận `cpu`. |
| `tts.profiles.*.precision` | `int8` | Chỉ nhận `int8`. |
| `tts.profiles.*.voice.kind` | Bắt buộc | `model-default`, `preset` hoặc `reference`. |
| `tts.profiles.*.voice.name` | Không có | Tên giọng có sẵn, bắt buộc với `preset`. |
| `tts.profiles.*.voice.audioPath` | Không có | File giọng mẫu, bắt buộc với `reference`. |
| `captions.mode` | `segment` | `segment`, `word` hoặc `disabled`. |
| `captions.language` | `vi` | Phải trùng ngôn ngữ lời đọc khi bật phụ đề. |
| `captions.modelPath` | Không có | Model Whisper, bắt buộc với `word`. |
| `render.background` | `#163453` | Màu nền dạng `#RRGGBB`. Pack có thể đặt màu mặc định riêng. |
| `render.accent` | `#89ead1` | Màu nhấn dạng `#RRGGBB`. Pack có thể đặt màu mặc định riêng. |

Khi đã khai báo nhóm `captions`, phải ghi cả `mode` và `language`.

## Đọc nguồn

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `source.firecrawl.enabled` | Bật khi có `tokenEnv` | Đặt `false` để tạm tắt Firecrawl. |
| `source.firecrawl.tokenEnv` | Không có | Tên biến môi trường giữ token Firecrawl. |
| `source.chromium.enabled` | `false` | Đọc trang cần JavaScript bằng Chromium trên Linux. |
| `source.chromium.timeoutMs` | 5000 | Thời gian tối đa của một lần đọc, tính bằng mili giây. |
| `source.chromium.lockWaitMs` | 0 | Thời gian chờ khoá máy dựng. |
| `source.chromium.settleMs` | 250 | Thời gian chờ trang ổn định. |
| `source.chromium.maxBytes` | 2000000 | Số byte tối đa của một lần đọc. |
| `source.chromium.maxRedirects` | 4 | Số lần chuyển hướng tối đa. |
| `source.chromium.maxSubresources` | 60 | Số tài nguyên phụ tối đa của trang. |
| `source.chromium.browserBin` | `/usr/lib/chromium/chromium` | Phải nằm trong `/usr/lib/` hoặc `/opt/contentkit-reader/`. |
| `source.githubTrending.windows` | `[daily, weekly, monthly]` | Các khoảng thời gian cần đọc. Có thể ghi kèm ngôn ngữ như `daily:python`. |
| `source.githubTrending.language` | Mọi ngôn ngữ | Lọc theo ngôn ngữ lập trình. |
| `source.githubTrending.limit` | 5 | Số repo tối đa, từ 1 đến 50. |
| `source.githubTrending.trendingBaseUrl` | `https://github.com/trending` | Địa chỉ trang Trending. |
| `source.githubTrending.readmeBaseUrl` | `https://raw.githubusercontent.com` | Địa chỉ tải README. |
| `source.githubTrending.minDescriptionChars` | 80 | Số ký tự mô tả tối thiểu. |
| `source.githubTrending.minReadableChars` | 80 | Số ký tự README đọc được tối thiểu. |

## Giới hạn template và renderer

Danh sách renderer nhận `editorial-slides`, `html-tour`, `frame`, `ads-video` hoặc `remotion`. Run đã chuẩn bị vẫn chạy tiếp khi renderer bị tắt.

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `capabilities.enabledTemplates` | Không giới hạn | Khi có, chỉ các ID này được dùng. |
| `capabilities.disabledTemplates` | Không có | Các ID template bị tắt. |
| `capabilities.enabledRenderers` | Không giới hạn | Khi có, chỉ các renderer này được dùng. |
| `capabilities.disabledRenderers` | Không có | Các renderer bị tắt. |

## Sinh nội dung và chọn Gateway

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `generation.maxPromptChars` | 12000 | Số ký tự tối đa của prompt, cũng là mức cao nhất. |
| `generation.repairAttempts` | 0 | Số lần nhờ AI sửa plan sai, từ 0 đến 2. Một số template có [mức tối thiểu riêng](../02-architecture/04-limits.md#số-lần-sửa-plan). |
| `ai.active` | `wrapper` | Profile đang dùng. |
| `ai.strategy` | `fixed` | `fixed` luôn bắt đầu từ mục đầu trong `ai.order`. `round-robin` đổi mục bắt đầu ở mỗi run mới. |
| `ai.order` | `[<ai.active>]` | Thứ tự profile khi chuyển dự phòng. |
| `ai.failoverAllowlist` | 10 mã lỗi | Các mã lỗi cho phép chuyển sang profile sau. |
| `ai.maxFailovers` | Số profile trừ 1 | Số lần chuyển tối đa trong một run. |
| `ai.reconcile.busyRetries` | 0 | Số lần thử lại khi Gateway hết chỗ. |
| `ai.reconcile.busyRetryDelayMs` | 100 | Thời gian chờ giữa hai lần thử lại. |
| `ai.reconcile.lookupPollAttempts` | 3 | Số lần tra kết quả của lượt gửi chưa rõ. |
| `ai.reconcile.lookupPollIntervalMs` | 50 | Thời gian chờ giữa hai lần tra. |
| `ai.reconcile.lookupTimeoutSeconds` | 5 | Thời gian tối đa của một lần tra. |

10 mã mặc định của `ai.failoverAllowlist` là `binary_missing`, `settings_missing`, `credential_missing`, `account_unavailable`, `disabled`, `not_authenticated`, `start_failed`, `provider_failed`, `empty_output` và `invalid_plan`. Khi kết quả của lượt gửi còn là `dispatch_unknown`, kit không chuyển profile.

## Profile Gateway

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `ai.profiles.*.transport` | Bắt buộc | `ai-cli-wrapper` hoặc `chat-completions`. |
| `ai.profiles.*.baseUrl` | Bắt buộc | URL gốc của Gateway, không kèm thông tin đăng nhập. |
| `ai.profiles.*.tokenEnv` | Không có | Tên biến môi trường giữ token. |
| `ai.profiles.*.stream` | `false` | Nhận kết quả qua SSE. |
| `ai.profiles.*.timeoutSeconds` | 120 | Thời gian chờ tối đa, đến 3600 giây. |
| `ai.profiles.*.workspaceId` | Bắt buộc với `ai-cli-wrapper` | Workspace trên Gateway. |
| `ai.profiles.*.provider` | Bắt buộc với `ai-cli-wrapper` | `demo`, `codex`, `claude` hoặc `antigravity`. |
| `ai.profiles.*.agent` | Không có | ID agent trên Gateway, chỉ dùng với `ai-cli-wrapper`. |
| `ai.profiles.*.accountPolicy` | Tài khoản mặc định của Gateway | `strategy` và `accountIds`, chỉ dùng với `ai-cli-wrapper`. |
| `ai.profiles.*.model` | Bắt buộc với `chat-completions` | Tên model. Profile `ai-cli-wrapper` không nhận khoá này. |
| `ai.profiles.*.projectRef` | Không có | Tên project gửi cho Gateway, chỉ dùng với `chat-completions`. |
| `ai.profiles.*.settleSeconds` | 45 | Thời gian im lặng trước khi kết thúc luồng SSE, chỉ dùng với `chat-completions`. |
| `ai.profiles.*.completeSettleSeconds` | 8 | Thời gian im lặng khi nội dung đã đủ, chỉ dùng với `chat-completions`. |

## Gom tín hiệu xu hướng

Các khoá này là giá trị mặc định khi dùng Voice Kit độc lập. Khi có `--trends-config`, `geo` và `adapters` lấy từ file đó. API key của YouTube đặt bằng [biến `CONTENTKIT_YOUTUBE_API_KEY`](02-environment.md), không ghi vào file này.

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `trends.adapters` | Cả 7 adapter | Các adapter chạy khi `trends collect` không có `--trends-config`. |
| `trends.geo` | `VN` | Mã quốc gia 2 chữ cái, dùng khi không có `--trends-config`. |
| `trends.validityHours` | `24` | Số giờ một báo cáo của `trends analyze` còn hiệu lực. |
| `trends.research` | `preferred` | `preferred` cho `trends analyze` chạy lại không tìm web khi provider không hỗ trợ. `required` làm lệnh trả lỗi. |
| `trends.recoveryPollSeconds` | `15` | Số giây giữa hai lần `trends analyze` hỏi lại một lượt `research` bị mất phản hồi. Lệnh hỏi tới khi lượt kết thúc hoặc quá `timeoutSeconds` của profile, tính từ lúc gửi. |
