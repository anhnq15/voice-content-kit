---
title: Thiết kế tách Voice UI thành bộ sinh nội dung có thể cài độc lập
type: reference
audience: [dev]
sources:
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
  - src/services/template.mjs
last_verified: 2026-12-14
---

# Thiết kế tách Voice UI thành bộ sinh nội dung có thể cài độc lập

## Kiến trúc đề xuất

Tạo repo Git độc lập `voice-content-kit` bên cạnh `create-video-from-md` và `ai-cli-wrapper`. Repo mới cung cấp package Node.js, CLI `contentkit`, API nội bộ cho UI và toàn bộ pipeline từ nguồn tới MP4. `ai-cli-wrapper` là package Python đã có, chạy các AI CLI trên máy đặt gateway. Hai package phân phối riêng và giao tiếp qua HTTP. Người dùng có thể cài cả hai cùng máy hoặc trỏ package Node.js sang gateway ở máy khác. Giọng đọc, phụ đề, Remotion và các công cụ media chạy trên máy cài `voice-content-kit`.

```mermaid
flowchart LR
    U[CLI hoặc Voice UI] --> P[Pipeline của voice-content-kit]
    S[URL, chủ đề, văn bản hoặc file] --> P
    T[Template pack của người dùng] --> P
    P -->|Prompt và dữ liệu nguồn qua HTTP| A[ai-cli-wrapper hoặc gateway tương thích]
    A -->|Văn bản AI| P
    P --> V[VieNeu hoặc TTS được cấu hình]
    P --> R[Remotion hoặc renderer Frame]
    P --> O[Script, metadata, phụ đề và MP4]
```

CLI và Voice UI gọi cùng một hàm `runContent()`. UI có thể chọn nguồn, template, ngôn ngữ, giọng và xem tiến độ. Luồng CLI hoạt động khi UI, Edge và scheduler đăng bài đều tắt. Có thể chạy `generate` để lấy nội dung, `render` để xuất video từ plan có sẵn hoặc `run` để chạy từ nguồn tới MP4.

## Đối chiếu với code hiện tại

| Phần | Code hiện tại | Hệ quả khi đóng gói |
|---|---|---|
| Nhập liệu | `POST /pipeline` trong `voice-ui.mjs` lưu `input.txt`, gọi `gen-pipeline.mjs`. `src/voice/content-source.mjs` có reader URL, kiểm tra URL public, Firecrawl tùy chọn và fallback HTML/RSS. | Dùng lại reader nhưng đưa lựa chọn nguồn, giới hạn và kết quả chuẩn hóa ra khỏi HTTP route. |
| Gọi AI | `src/voice/call-ai.mjs` nhận chuỗi lệnh CLI, phân tích cú pháp rồi gửi `/v1/chat/completions`, truyền model và ngữ cảnh qua `X-Project`. Một số lệnh rơi về CLI local. | Cần hợp đồng gọi AI có kiểu dữ liệu rõ và adapter cho từng giao thức. CLI local phục vụ tương thích hiện tại. |
| Prompt và mẫu | Slide đọc prompt dưới `prompts/`. Frame đọc `templates/frame/<id>/template.json`, mẫu HTML và assets. Tour tạo HTML hoặc nhận HTML theo đường dẫn riêng. | Chuẩn hóa manifest, tách prompt, ví dụ và renderer. Có bộ chuyển cho template Frame hiện có. |
| Giọng | `voice-config.mjs` mặc định VieNeu, Python trỏ vào thư mục cá nhân. `gen-voice.mjs` dùng preset hoặc ref audio, có concat, chuẩn hóa và cache. `scripts/vieneu-infer-batch.py` nhận JSONL và xuất WAV. | Giữ xử lý giọng hiện có ở adapter, truyền cấu hình đã resolve vào từng job và cung cấp môi trường Python riêng trên máy đích. |
| Phụ đề | `sub.mjs` dùng Whisper.cpp cho tiếng Việt. Luồng legacy audio tiếng Anh tạo caption tiếng Việt xấp xỉ theo mốc đoạn. | Tách ngôn ngữ nội dung, giọng đọc và phụ đề. Công bố rõ phụ đề theo từ hay xấp xỉ theo đoạn. |
| Render | Slide, Tour, Ads đăng ký composition từ manifest dùng chung trong `src/Root.tsx`. `gen-pipeline.mjs` đồng bộ manifest để mở Studio cho các mode đó. Frame dùng `render-frame.mjs`, Playwright và FFmpeg để xuất MP4. | Bổ sung lệnh xuất MP4 headless cho Remotion từ props của từng run. Frame là renderer khác sau cùng một interface. |
| Dữ liệu | Nội dung dưới `public/contents/`, video dưới `out/`, cache và một số manifest phụ thuộc `cwd`. Scheduler dùng danh sách MP4 và metadata hiện tại. | Tách vùng dữ liệu khỏi package cài đặt. Nếu tích hợp lại scheduler, export MP4 và sidecar qua adapter tương thích. |

## Skeleton repo độc lập

```text
voice-content-kit/                # repo mới, ngang cấp với hai project đang dùng
  package.json                    # bin, exports và allowlist cho npm pack
  src/
    app/                          # lắp service, CLI, HTTP/UI local
    contracts/                    # schema, artifact, lỗi và event dùng chung
    config/                       # precedence, path resolution, diagnostics
    pipeline/                     # orchestration, checkpoint, resume
    services/
      source/                     # text, topic, file, URL public
      template/                   # manifest, registry, template validation
      generation/                 # ghép prompt, gọi AI, kiểm tra plan
      voice/                      # TTS, WAV theo đoạn, concat và timing
      captions/                   # Whisper, caption theo đoạn, disabled
      render/                     # Remotion headless, Frame khi migrate
      artifacts/                  # run store, kiểm tra và xuất artifact
    adapters/                     # AI transports, subprocess, media và legacy export
  runtime/                        # VieNeu helper, Remotion entry point và compositions
  templates/                      # template mẫu có quyền phân phối
  tests/                          # tests theo service, contract, e2e và cài từ tarball
  fixtures/                       # nguồn, phản hồi gateway, audio và plan thử nghiệm
ai-cli-wrapper/
  src/ai_cli_wrapper/             # giữ service, CLI, runner và kit hiện tại
  tests/                          # thêm contract cho workload dài nếu spike yêu cầu
```

Thư mục `runtime/` chứa mã và asset đi kèm phiên bản package. Project tự đóng gói được mà không cần checkout `create-video-from-md`, kể cả khi chạy sinh giọng và render. Setup trên máy đích cung cấp Python, VieNeu/model, Chromium và FFmpeg theo phiên bản đã nghiệm thu. Voice profile, model path và thư mục cache có thể thay bằng config.

## Ranh giới module service

Thiết kế theo modular monolith. Các service chạy trong cùng ứng dụng Node.js, có thể gọi và kiểm thử riêng. Gateway AI là ranh giới HTTP. VieNeu, Whisper và công cụ render được gọi qua adapter subprocess hoặc API thư viện theo engine. CLI và UI dùng chung composition root để lắp service, nên mỗi máy chỉ cần cấu hình dependency một lần.

| Service | Nhận | Trả | Kiểm chứng độc lập |
|---|---|---|---|
| `SourceService` | Đặc tả nguồn và root cho phép | `SourceSnapshot` có provenance | URL fixture, text, file và redirect |
| `TemplateService` | Template ID hoặc thư mục | `ResolvedTemplate` đã kiểm tra | Manifest, renderer capability và asset path |
| `GenerationService` | Nguồn, template và AI profile | `ContentPlan`, script, metadata | Fake gateway trước, contract thật sau |
| `VoiceService` | Đoạn lời đọc và voice profile | WAV, timing đã đo | Fixture plan qua VieNeu với preset và ref |
| `CaptionService` | Audio, timing và caption profile | Cue có ngôn ngữ và độ chính xác timing | Đối chiếu cue với WAV fixture |
| `RenderService` | Plan, audio, cue, renderer profile | MP4 và thông số đã kiểm tra | Render từ fixture local, xác nhận bằng `ffprobe` |
| `ArtifactService` | Run ID, kết quả và trạng thái stage | Manifest, checkpoint, bản export | Ghi atomic, resume và hai run đồng thời |

`pipeline` sở hữu thứ tự stage, hủy, retry và resume. Mỗi service xử lý một công việc, nhận cấu hình và adapter qua tham số. Service dùng các hợp đồng chung để trao đổi và có thể được gọi với fixture đầu vào mà không cần chạy các stage trước. Chỉ `app/` chọn implementation theo cấu hình máy. Các dependency cài trên host và tài nguyên runtime phải được mô tả, pin phiên bản và kiểm tra bằng `doctor`.

## Cấu hình và đường dẫn

Ví dụ cấu hình mục tiêu trên máy đích. Tên lệnh và khóa dưới đây là contract đề xuất.

```yaml
schemaVersion: 1
paths:
  inputDirs: [./inputs]
  assetDirs: [./assets]
  runsDir: ./data/runs
  outputDir: ./exports
  cacheDir: ./data/cache
  templateDirs: [./templates, /srv/content/shared-templates]
tools:
  ffmpegBin: /usr/bin/ffmpeg
  ffprobeBin: /usr/bin/ffprobe
ai:
  active: wrapper
  profiles:
    wrapper:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      tokenEnv: CONTENT_AI_TOKEN
      workspaceId: content-generation
      provider: codex
      timeoutSeconds: 300
    existing:
      transport: chat-completions
      baseUrl: http://127.0.0.1:8889
      tokenEnv: LEGACY_AI_GATEWAY_KEY
      model: codex
      projectRef: content-generation
tts:
  defaultProfileByLanguage: { vi: vi-reference }
  profiles:
    vi-reference:
      engine: vieneu
      language: vi
      pythonBin: ./.venv-media/bin/python
      model: pnnbao-ump/VieNeu-TTS-v3-Turbo
      backend: onnx
      device: cpu
      precision: int8
      voice: { kind: reference, audioPath: ./voices/vi.wav }
captions: { mode: word, language: vi }
```

- Giá trị mặc định của package → template → cấu hình project → tùy chọn cho run. Env cung cấp token và các override hạ tầng có tên cụ thể. Giá trị hiệu lực được ghi vào manifest sau khi loại khóa bí mật.
- Path trong config tương đối theo thư mục chứa config. Path trong template tương đối theo template pack. Path đối số CLI tương đối theo thư mục gọi lệnh. Hỗ trợ absolute path do operator cấu hình. UI/API chỉ dùng các ID và root đã được cấu hình.
- Giữ đuôi URL khi gateway nằm sau reverse proxy, chuẩn hóa dấu `/`, ghép endpoint đúng một lần và báo lỗi rõ nếu URL, transport hoặc credential sai. Có thể thay `baseUrl` cùng giao thức hoặc đổi `ai.active` khi giao thức khác. URL bài viết và URL gateway có cấu hình riêng.
- `tts.voice` nhận `model-default`, `preset` với `name`, hoặc `reference` với `audioPath`. Hai nhánh đầu chạy khi máy không có file ref. VieNeu enroll một audio ref mỗi batch và không nhận `textPath` trong adapter V1. Engine khác chỉ nhận transcript nếu contract của engine khai báo hỗ trợ. Audio ref theo run ghi đè profile. Không đem file ref vào tarball hoặc gửi sang gateway.
- `language` của nội dung, `narration.language` và `captions.language` là lựa chọn độc lập. Gói đầu tiên xác nhận tiếng Việt bằng VieNeu. Tiếng Anh được mở khi profile được kiểm thử, có thể dùng engine khác. `word` chỉ bật khi có aligner phù hợp. `segment` xuất timing theo đoạn đã đo, kể cả trường hợp caption dịch. Kết hợp chưa hỗ trợ phải báo lỗi trước khi gọi AI.

## Template do người dùng cung cấp

```text
templates/editorial-vertical/
  template.yaml
  prompts/script.md
  examples/expected-plan.json
  assets/brand-mark.png
```

```yaml
schemaVersion: 1
id: editorial-vertical
version: 1.0.0
inputs: [topic, text, file, url]
languages: [vi]
outputs: [script, metadata, video]
prompt: prompts/script.md
examples: [examples/expected-plan.json]
outputSchema: slide-plan/v1
renderer: { kind: remotion, composition: editorial-slides, width: 1080, height: 1920, fps: 30 }
assetsDir: assets
```

`contentkit templates check --path ./templates/editorial-vertical` xác thực manifest, nội dung ví dụ, asset và renderer đã đăng ký. CLI có thể dùng `--template <id>` từ các thư mục cấu hình hoặc `--template-path <dir>` để chạy một template được đưa trực tiếp. Prompt chứa hướng dẫn nội dung, cấu trúc đầu ra và mục tiêu. Ví dụ ảnh hưởng cách viết và hình thức, còn nguồn của run cung cấp dữ kiện. Một template nội dung khác có thể dùng `content/v1` để xuất script, tiêu đề, mô tả, hashtag mà không cần TTS hay render. Bộ template đầu tiên cho phép thay prompt, ví dụ, màu, typography, bố cục đã hỗ trợ và asset. Template HTML Frame và plugin renderer có executable code là các bước tích hợp riêng. Asset của template phải nằm trong pack sau khi resolve symlink. Chế độ UI giới hạn template theo các root đã cấu hình. URL nguồn và output AI được coi là dữ liệu, không dùng để quyết định lệnh shell hoặc đường dẫn ghi file.

`slide-plan/v1` có `schemaVersion`, ngôn ngữ, metadata và danh sách scene có thứ tự. Mỗi scene có ID ổn định, lời đọc, dữ liệu layout theo union của renderer và các `assetId` lấy từ catalog đã xác thực. Chốt schema máy đọc và fixture hợp lệ ở M0. Khi resolve pack, từ chối trùng `id@version` giữa các root và ghi bản sao manifest, prompt, example, font và asset đã resolve kèm hash. Resume dùng đúng snapshot đó. Một pack đã sửa được chọn ở run mới. Với Frame, adapter resolve `assetTemplate` thành dependency đã khai báo và chụp tài nguyên theo cùng quy tắc.

## Hợp đồng giữa hai package

`generate({ prompt, profile, signal, onDelta }) → { text, requestId }` là biên transport. Builder ghép prompt, schema, dữ liệu nguồn và ví dụ vào payload đã đo kích thước. AI trả nội dung cho bộ kiểm tra schema bên Node.js. Gateway chỉ cần nhận văn bản qua mạng, kể cả khi nguồn là file local của máy sinh video.

| Transport | Gửi | Nhận |
|---|---|---|
| `ai-cli-wrapper` | `POST /v1/runs` với `workspace_id`, `provider`, `prompt`, `stream`, `agent` tùy chọn. Bearer token theo quyền workspace/provider. | JSON `{run_id,provider,text}` hoặc SSE `run.started`, `text.delta`, `run.completed`, `error`. Chỉ ghi kết quả hoàn chỉnh sau event kết thúc. Model được cấu hình tại provider bên wrapper. |
| `chat-completions` | `POST /v1/chat/completions` với `model`, `messages` và header tương thích của gateway cũ. | Nội dung completion và sự kiện stream theo adapter gateway cũ. Giữ hành vi kết thúc stream đặc thù ở adapter này. |

Wrapper hiện giới hạn prompt 12.000 ký tự, stdout theo ngưỡng 2.000.000 byte, timeout mặc định 120 giây và cấu hình được đến 1.800 giây, parallel mặc định 2. Đo từng template bằng fixture thật trước khi chốt gói. Nếu vượt giới hạn, ưu tiên tách stage hoặc rút gọn phần được phép theo budget minh bạch. Wrapper bind loopback. Với gateway ở máy khác, dùng reverse proxy có TLS và xác thực hoặc tunnel trong mạng riêng, giữ path prefix và tắt buffering/retry POST ở proxy. Đặt timeout kết nối, timeout nhàn rỗi của stream và tổng deadline đủ rõ ở client, proxy và provider. `doctor` và `/health` xác minh điều kiện cục bộ. Một request có xác thực từ máy video mới xác minh được quyền provider/workspace và đường truyền thực tế. Token chỉ nằm phía CLI/server.

Mất phản hồi AI. Pipeline ghi attempt trước khi gửi. JSON chỉ cấp `run_id` khi có kết quả. SSE cấp ID qua `run.started` và chỉ được commit plan sau `run.completed` và schema pass. `429` của JSON và `error: busy` của SSE là trường hợp wrapper báo chưa chạy provider. Khi kết nối đứt và chưa thể chứng minh request chưa tới gateway, kể cả trước `run.started`, ghi `dispatch_unknown`, giữ ID nếu đã có và chặn `resume` tự gửi lại. Wrapper hiện chưa có tra cứu kết quả hoặc idempotency. Người dùng xác nhận gửi lại qua lựa chọn rõ ràng, và lần gửi mới có attempt riêng. Tự động nối lại cần cả tra cứu trạng thái lẫn idempotency ở wrapper. Legacy giữ quy tắc nhận kết quả riêng của adapter.

Với job từ Studio, `--ai-account-policy` có thể mang `provider`, `workspaceId`, `model` tùy chọn và cặp `strategy`/`accountIds` tùy chọn. Voice Kit lấy kết nối từ profile Wrapper đang hoạt động rồi ghi snapshot cấu hình đã chọn vào run. Lựa chọn theo lượt được chuyển thành `workspace_id`, `provider`, `model` và chính sách tài khoản trong API Gateway. Lượt dùng cấu hình YAML và policy cũ theo `profileId` tiếp tục được hỗ trợ.

Hợp đồng danh sách tài khoản nhận `targets` có `accountId`, `provider` và model. Khi Studio đã chọn tài khoản theo cursor xoay vòng, Voice Kit ghim target đó như chế độ mặc định. Với danh sách ưu tiên, từng target tạo một candidate riêng, kể cả khi chung provider. Replay đối chiếu bằng candidate và Gateway attempt để tránh gửi lại khi trạng thái chưa xác định.

## Stage, run và artifact

1. Resolve source. `topic` là chủ đề do người dùng đưa, `text` là nội dung tự nhập, `file` đọc `.txt`/`.md`, `url` lấy nội dung từ bài viết public. Lưu nguồn đã chuẩn hóa và provenance gồm URL cuối, tiêu đề nguồn, thời điểm lấy và hash. Chủ đề không có URL tự động chỉ sinh từ dữ liệu đã cung cấp. Tra cứu bổ sung là capability riêng của source adapter.
2. Generate and validate. Chọn template/version, tạo prompt, gọi AI, kiểm tra plan theo schema, lưu `plan.json`, `script.md` và `metadata.json`. Giữ mapping tiêu đề, mô tả và hashtag để có thể xuất `title*.md` theo format cũ.
3. Narrate and caption. Ghép và xử lý WAV rồi đo timing từ WAV cuối sau khi concat và đổi tempo. `timing.json` gắn scene ID với khoảng thời gian trên track cuối. Cue phụ đề phải có thứ tự và nằm trong WAV cuối. Cache gồm phiên bản engine/model, hash ref, lời đọc và tham số giọng. Đổi giọng vô hiệu hóa voice/caption/render. Chế độ `disabled` giữ timing mà không cần Whisper.
4. Render and export. Remotion headless có entry point và composition ID ổn định, nhận plan đã validate, `timing.json`, WAV, cue khi bật phụ đề và catalog asset theo run. Manifest template quyết định `width`, `height`, `fps` trong phạm vi renderer công bố. Giá trị không hỗ trợ, timing thiếu hoặc asset bắt buộc thiếu làm render cuối thất bại. Tính số frame trước khi render theo timing đã đo và policy intro, outro, khoảng nghỉ; đóng gói entry point độc lập với manifest generated của Studio. Hai run dùng asset trùng tên có đường dẫn riêng. Gate M2 đo sai lệch timeline và track bằng `ffprobe`, với mục tiêu tối đa một frame sau khi tính padding encoder.

Mỗi run có `runs/<runId>/run.json`, nguồn/plan, audio/caption, render tạm và log riêng. `ArtifactService` sở hữu commit atomic, lock qua process theo run, khóa theo cache key và đích export. Ghi file tạm, kiểm tra nội dung rồi publish vào cùng filesystem. Lease ghi định danh tiến trình và cơ chế nhận biết owner còn sống. Chỉ thu hồi khi xác minh owner đã chết, sau đó kiểm tra hoặc dọn staging; tuổi lock không đủ để thu hồi. `resume` dùng snapshot nguồn/template đã ghi và tiếp tục từ checkpoint hợp lệ theo chính sách AI ở trên. Một rerun chủ động có thể đổi nguồn, style hoặc giọng. Chỉ tái sử dụng checkpoint có hash đầu vào khớp.

## Bàn giao MP4 cho scheduler ở M4

Dùng định danh artifact ổn định từ manifest đã xác thực, gồm hash MP4 và metadata. Export lưu reservation theo workspace đích và artifact, giữ cùng basename, legacy slug và mtime khi chạy lại. Cấp basename và lookup slug riêng theo render, tương thích quy ước loại và hậu tố ngôn ngữ của loader cũ. Từ chối xung đột với file hoặc metadata khác, kể cả khi file đích có job đang chờ hoặc cần xác minh. Trong cùng lock đích, kiểm tra `title*.md` bằng lookup legacy theo đúng mtime MP4 dự kiến. Ghi metadata trước, sau đó đổi tên MP4 từ staging cùng filesystem vào `out/`. Nếu chết sau rename và trước commit, lần chạy sau đối chiếu hash với reservation rồi ghi nhận file đang có, giữ nguyên mtime. Chỉ bật thủ công theo workspace sau kiểm thử với store và publisher riêng.

## Ranh giới bản cài đầu

- Mốc đầu hỗ trợ tạo script/metadata hoặc MP4 dọc từ CLI bằng template Slide, với `vi`, VieNeu CPU, preset/ref và tùy chọn phụ đề. Người dùng thử trên cả URL, text và template tự tạo.
- Voice UI hiện tại chuyển dần sang gọi core. Sau đó chuyển template Frame, Tour, Ads và các nhánh render chuyên biệt. Giữ các route, định dạng dữ liệu và scheduler hiện tại hoạt động trong giai đoạn chuyển đổi. Phần đăng bài là tích hợp tùy chọn trên workspace đang dùng, với bàn giao artifact rõ ràng.
- `ai-cli-wrapper` đã có `pyproject.toml`, `uv.lock` và kit tarball. Package video hiện `private: true`, `UNLICENSED`, và chưa có CLI đóng gói. Bản phân phối nội bộ chỉ mang runtime, template và asset đã kiểm kê. File ref giọng, credential, models đã tải, MP4 và dữ liệu cá nhân nằm ở host vận hành.

Kế hoạch triển khai, kiểm thử và mốc nghiệm thu nằm trong [portable-content-kit-plan.md](../07-implementation/06-archive/10-portable-kit-plan.md).
