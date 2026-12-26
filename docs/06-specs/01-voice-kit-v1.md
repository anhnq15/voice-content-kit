---
title: Đặc tả Voice Content Kit V1
type: reference
audience: [dev]
sources:
  - src/app/cli.mjs
  - src/contracts/tour-plan.v1.schema.json
  - src/services/cleanup.mjs
last_verified: 2026-12-26
---

# Đặc tả Voice Content Kit V1

Đặc tả gồm thu thập nguồn, chống trùng, dựng video và quản lý vòng đời artifact. Các phần này đã triển khai, và [trạng thái](../07-implementation/02-status.md) ghi bằng chứng từng task. [Nghiệm thu Slide](../07-implementation/07-milestones/03-m2-video.md) · [Tích hợp thử legacy](../07-implementation/07-milestones/05-m4-legacy-integration.md) · [Đặc tả tích hợp](../../../content-studio-ui/docs/06-specs/01-system-v1.md)

## VCK-01. Nguồn và Lazy Reader

Mỗi adapter trả các mục với `sourceKey`, URL gốc, URL cuối nếu có, loại nguồn, `fetchedAt`, cách đọc, `sourceHash` và độ dài. Repo GitHub dùng `github:<owner>/<repo>` ở dạng chữ thường. Mục CVE dùng ID định danh, báo tuần dùng ID kỳ + nhóm chủ đề, bài URL dùng URL canonical đã kiểm tra. Giữ các query thay đổi nội dung. Bản chụp đi cùng các URL trích dẫn và lý do fallback. Thu thập và rút HTML sang văn bản không gọi AI.

V1 chấp nhận file/text và URL/RSS. Với URL, dùng HTTP reader hiện có, tiếp tục kiểm DNS/IP trước kết nối, ghim IP, kiểm từng redirect, và giữ các trần timeout, byte và redirect. RSS có sẵn cung cấp snippet nếu HTTP thiếu bài. Khi cả hai thiếu nội dung dùng được, trả `needs_review` kèm lý do và bỏ bước AI. HTTP `401/403` hoặc trang yêu cầu đăng nhập dẫn sang RSS hoặc review. Firecrawl là lựa chọn chủ động, tắt mặc định, và giữ cấu hình tương thích cho caller cũ. Trước khi đổi thứ tự đọc của cấu hình đã kích hoạt Firecrawl, thêm fixture tương thích và công bố migration.

Chromium tùy chọn chỉ dùng khi trang công khai phụ thuộc JavaScript. Chạy dưới khóa tài nguyên và context tạm riêng. Chính sách ở lớp mạng chặn truy cập tới loopback, LAN, Tailscale và dải nội bộ. Browser chỉ được điều hướng qua HTTP(S); điều kiện áp dụng cho resolve lại, redirect, worker và request con. Browser dùng profile riêng với quyền tối thiểu và không nhận credential Gateway. Giữ ngân sách chung cho toàn lần đọc và đóng context khi hủy. Văn bản web được đưa vào prompt như nguồn, sau đó plan phải qua schema. URL, thời điểm lấy và đoạn nguồn cần nối lại được khi review tin tức hoặc CVE. [OWASP về SSRF](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)

Collect theo từng adapter sau MVP. GitHub Trending dùng một nguồn và áp chính sách template riêng cho Slide, HTML Tour hoặc Frame. `weekly`, `tech24` và `cve` giữ quy tắc lọc thời gian, nguồn gốc và lượng mục riêng. Mục thiếu thông tin nguồn chuyển `needs_review`; fixture dùng snapshot ngoài mạng.

## VCK-02. Dedup và khôi phục AI

Dùng SQLite ngoài repo. Mặc định reserve theo `(sourceKey, templateId, language)` trước dispatch AI. Policy `source_only` có phạm vi riêng của workflow nếu lịch muốn khóa trùng xuyên template. Template version được ghi vào run; nâng version không tự tạo lần đăng mới cho cùng dedup key. Adapter file/text chưa có danh tính khác dùng hash nội dung chuẩn hóa làm `sourceKey`. Chỉ giải phóng reservation khi đã xác nhận kết thúc và chính sách cho phép thử một run mới. Một lần retry stage tiếp tục run cũ. Trạng thái `dispatch_unknown` giữ reservation đến khi đối soát hoặc người vận hành quyết định. Đường rerender có chủ đích giữ liên kết tới bản trước và cấp ID mới khi tạo run mới.

Voice Kit tạo `attemptId` trước khi gửi Gateway. Lỗi được phép failover gồm lỗi cấu hình/provider trước khi dispatch hoặc `provider_failed`, `empty_output`, `invalid_plan` đã kết thúc rõ và nằm trong allowlist; giới hạn lượt thử theo cấu hình. `busy` giữ nguyên attempt để queue chờ và retry sau tín hiệu chưa nhận. Lỗi quyền hoặc schema dừng để sửa cấu hình. Khi mất phản hồi, bị ngắt hoặc timeout mà Gateway chưa xác nhận outcome, ghi `dispatch_unknown`, chặn failover và tra bằng `attemptId`. Trường hợp Gateway xác nhận hoàn tất nhưng không còn kết quả để lấy, giữ việc để người vận hành quyết định. `resume --resend-unknown` ghi hành động có chủ đích, cấp attempt mới và giữ lịch sử cũ. Fixture phải mô phỏng hai provider, mất trước và sau `run.started`, lỗi `busy`, và lỗi kết thúc rõ.

## VCK-03. Render và export

V1 ưu tiên Slide qua VieNeu, captions và Remotion. Kiểm profile `reference`, `preset` và `model-default` theo capability đã cài. `narration-ref` dùng audio tham chiếu đặt ngoài Git. Ads dùng `ads-default` với VieNeu `model-default` khi caller chưa chỉ định profile, rồi ghim profile đã chọn cho run và các lần resume. `doctor` báo phụ thuộc theo capability. Test ref voice trên Linux CPU ghi phiên bản VieNeu, công cụ media và dependency phiên bản đã kiểm chứng, gồm `torch`/`torchaudio` nếu cấu hình encoder cần chúng. Caption lấy timing từ WAV cuối. Dùng fixture cũ để so khung hình, tiếng, phụ đề, asset, profile, quy tắc intro/outro và hủy.

Studio dùng CLI V1 cho `collect`, `run`, `render`, `status`, `resume`, `history` và `cleanup`. `run` và `render` đều hỗ trợ `--voice-profile` và giữ các tham số cũ; nếu truyền đồng thời `--voice-ref` và `--voice-profile`, `--voice-ref` được ưu tiên cho lượt chạy đó. Progress có thể dùng qua stderr. Bản cũ và node API được kiểm hồi quy. Artifact mới dùng manifest và sidecar V1, công bố nguyên tử và lưu path tương đối. Pack thêm layout hoặc asset theo renderer đã đăng ký. Slide dùng `slide-plan/v1`. HTML Tour tĩnh dùng `tour-plan/v1` và kiểm đủ HTML, CSS, ảnh, font trong snapshot trước khi bật Chromium. Adapter legacy giữ lời đọc đầy đủ cho phụ đề và chỉ ánh xạ phần camera được hỗ trợ. Ads dùng `ads-plan/v1`; preflight kiểm plan, ảnh và font cục bộ trong snapshot trước khi chạy VieNeu hoặc Chromium. Frame có đặc tả và ca nghiệm thu riêng. [Đặc tả CLI và artifact](../../../content-studio-ui/docs/06-specs/01-system-v1.md) · [Hướng dẫn Ads](../01-setup/04-prepare-media.md#render-ads-và-profile-ads-default)

[Cấu hình pack và chạy HTML Tour](../01-setup/04-prepare-media.md#render-html-tour-từ-snapshot) · [Hợp đồng plan Tour](../../src/contracts/tour-plan.v1.schema.json)

Studio dùng `inspect-content --run-id ID --json` để đọc snapshot, plan đã commit và capability. Với Slide, `revise-draft --run-id ID --plan FILE --request-id ID` tạo bản con từ plan đã kiểm và `regenerate-draft --run-id ID --request-id ID` sinh bản con từ nguồn và template của cha. Bản cha giữ nội dung và artifact. `prepare-voice` tạo WAV và cue, giữ bản xuất hiện hành. `preview-voice` kiểm hash và trả tham chiếu file cho adapter Studio trên server. Giữ cùng lựa chọn giọng, FPS và `--voice-revision` khi dựng từ giọng vừa chuẩn bị. [Hợp đồng phiên bản và fixture V17](../07-implementation/05-tasks/03-V17.md)

## VCK-04. Cleanup và retention

`contentkit cleanup --run-id <id> --receipt <path> [--dry-run]` kiểm run, artifact, trạng thái handoff và manifest. Lệnh nhận receipt theo đường nội bộ của `SYS-04`, kiểm file nằm trong root receipt được cấu hình, schema, digest tập đích, hash artifact và ID. Quyền ghi root receipt dành cho service điều phối. Tiến trình tương tác và timer chỉ đọc receipt đã có khi xét điều kiện. Cleanup ghi danh sách file sở hữu, khóa run/artifact và kiểm pin từ preview, retry, handoff và input tham chiếu. Đường dẫn đã giải symlink phải thuộc root lưu trữ cho phép. Lượt dọn lặp tiếp tục khi một file đã mất và giữ bản ghi `cleaned` cùng dedup.

Timer chỉ xét run mồ côi đã xác minh, không còn claim hoặc tham chiếu. Mốc dự kiến là 7 ngày cho run mồ côi và 14 ngày cho cache WAV không còn dùng. File nguồn người dùng, profile trình duyệt, file giọng mẫu và cache model nằm ngoài vùng dọn. Thư mục source snapshot/pipeline input thuộc run có thể dọn khi tham chiếu về 0. Mục chờ duyệt hoặc `uncertain` tạo cảnh báo dung lượng nếu quá tuổi; giữ artifact hoặc chuyển sang vị trí lưu được operator xác nhận.

## Ca nghiệm thu

| Mã | Điều kiện đạt |
|---|---|
| `VCK-A01` | HTTP tốt, HTML rỗng, timeout và 403 cho kết quả đã quy định; RSS thiếu snippet không gọi provider. Nhánh Chromium kiểm egress bằng fixture riêng trước khi bật. |
| `VCK-A02` | Hai process tranh cùng khóa dedup chỉ có một dispatch. Cùng repo với 2 template cho kết quả theo policy của lịch. |
| `VCK-A03` | Fixture 2 provider ghi `dispatch_unknown` và giữ số lượt gọi bằng 1 nếu mất phản hồi chưa được đối soát. |
| `VCK-A04` | MP4, sidecar và manifest khớp hash. Voice ref và model-default chạy theo cấu hình, `ffprobe` đối chiếu định dạng và thời lượng với fixture. |
| `VCK-A05` | Cleanup dry-run không ghi dữ liệu. Dọn tiếp sau gián đoạn, không xóa input chung hoặc artifact còn pin và giữ dedup sau khi hoàn tất. |

## V19 · Thiết lập từ Studio

CLI validate-profile, profile-save và preview-source nhận JSON qua stdin, dùng --config, --request-id và --json. Lệnh kiểm trả checks.tts, checks.aiConfigured, checks.captionsConfigured, checks.runPermission. Gateway cũ hoặc không truy cập được có thể trả unknown. Phân biệt với denied và allowed. Không xem kiểm tra cục bộ là bằng chứng gọi AI thành công.

profile-save nhận profileId, expectedRevision và patch cho voiceProfile, engine, aiProfileId. Cùng requestId và nội dung trả lại revision đã ghi. Khi chạy, ghim --profile-id và --profile-revision. Lưu phiên bản trong studio-profiles.v1.json cạnh thư mục runs, cần sao lưu cùng state. Không hạ phiên bản kit khi còn job đòi hỏi phiên bản profile.

preview-source đọc tối đa 10 mục theo URL hay RSS. Nguồn collector được phân giải ở collect. Nghiên cứu chỉ trả thông tin đề tài khi xem thử. collect --selected-source-stdin nhận kind, value, itemId và expectedDigest. Khi dữ liệu thay đổi, source_changed buộc chọn lại. Không dùng thông tin xác thực trong URL. Tham khảo [ca kiểm V19](../../tests/v19-studio.test.mjs).

**Đối chiếu V19 ngày 22/12/2026.** Gói studio-9ce13bd-fd43bbf-20261222T132535 trên anhnq-sv ghim fd43bbf. Studio báo cấu hình giọng và quyền chạy AI sẵn sàng. Đã khôi phục thử DB lịch sử schema 1 ở vùng tách biệt, checksum khớp. Khi status theo requestId trả not_found, Studio giữ job chờ đối soát. Còn kiểm chuyển tài khoản AI thật và khôi phục đồng thời file media, profile và DB.

## V20 · Gom tín hiệu xu hướng

`contentkit trends collect` chạy các adapter tín hiệu và ghi một gói bằng chứng theo `trend-evidence.v1`. Một adapter lỗi chỉ sinh cảnh báo. Lệnh trả `trend_no_signals` và không ghi gói khi không adapter nào có tín hiệu. Cùng `--request-id` và cùng tham số trả lại gói cũ. API key của YouTube chỉ đọc từ `CONTENTKIT_YOUTUBE_API_KEY` và không nằm trong gói, log hay `url` của tín hiệu. [Luồng và giới hạn](../02-architecture/03-data-flow.md#gom-tín-hiệu-xu-hướng)

## V21 · Phân tích xu hướng

`contentkit trends analyze --evidence-id <id>` gửi gói bằng chứng cho agent nghiên cứu qua AI Gateway và ghi báo cáo theo `trend-report.v1`. Lệnh nhận thêm `--overrides <file>` theo `trend-overrides.v1`, `--previous-report <id|latest>` và `--ai-account-policy <json>` cùng dạng với `generate` và `run`. `data` gồm `trendReportId`, `digest`, `validUntilUtc`, `researchMode`, `topicCount` và `warnings`. `digest` là SHA-256 của file báo cáo đã ghi.

| Lệnh | `data` |
|---|---|
| `trends show (--id <id> \| --latest)` | Toàn bộ báo cáo `trend-report.v1`. |
| `trends list [--limit <n>]` | `items[]` gồm `trendReportId`, `generatedAtUtc`, `validUntilUtc`, `provider`, `researchMode`, `topicCount`. Mặc định 20 báo cáo mới nhất. |
| `trends install-skill --workspace <path>` | `paths[]` của hai bản chép và `digest` của skill. |

Quy tắc của `analyze`:

- Câu trả lời phải là đúng một object JSON, hoặc một khối code duy nhất chiếm cả câu trả lời.
- Voice Kit tự ghi `trendReportId`, `topicId`, `generatedAtUtc`, `validUntilUtc`, `provider` và `pinned`. Với bằng chứng `signal`, `source` và `url` lấy từ gói bằng chứng.
- Báo cáo bị từ chối bằng `trend_report_invalid` khi sai schema, sai `evidenceId`, trùng `topicGroup`, có `ref` không nằm trong gói, có `topicKey` không cùng mảng với nhóm chứa nó, `warnings` không phải mảng, có đường dẫn không bắt đầu bằng `http://` hay `https://`, hoặc agent tự khai bằng chứng `operator`. Khi đó không file nào được ghi.
- Chủ đề bị chặn bị loại. Chủ đề được ghim còn thiếu được thêm với `pinned: true` (`topicKey` tạo từ từ khoá viết `+` thành `-plus`, `#` thành `-sharp`, dấu `.` đầu từ thành `dot-`), `score: 0` và bằng chứng `origin: "operator"`. Chủ đề vừa ghim vừa chặn bị loại. Chủ đề chỉ có bằng chứng `agent_web` nhận `confidence: "low"`.
- Với `trends.research: preferred` và lỗi `research_unsupported`, lệnh gọi lại một lần bằng `policy: "read_only"`, ghi `researchMode: "evidence_only"` và cảnh báo `research_downgraded`. Với `required`, lệnh trả `trend_research_unsupported`. Lỗi `research_not_allowed` luôn thành `trend_research_not_allowed` và không gọi lại.
- Ghim quá 15 chủ đề trong một mảng trả `invalid_arguments` trước khi gọi Gateway.
- Cùng `--request-id` và cùng tham số trả lại báo cáo cũ. Báo cáo trước được chốt ở lần gọi đầu, nên lần gọi lại gửi cùng prompt.
- Khi mất phản hồi, lệnh đọc `GET /v1/attempts/{id}`. Nếu lượt chạy chưa xong, lệnh trả `reconcile_pending`, và lần gọi sau với cùng `--request-id` lấy kết quả của lượt đó.
- Khi lượt chạy hết giờ, lỗi chưa được xác nhận hoặc ở trạng thái không rõ, lần gọi lại với cùng `--request-id` không mở lượt mới. Muốn chạy lại thì dùng `--request-id` khác.
- Gateway chỉ giữ câu trả lời của lượt `research`. Khi lệnh đã hạ xuống `read_only` mà mất phản hồi thì không lấy lại được: lệnh trả `completed_payload_missing`, và lần gọi sau mở lượt mới.

## V22 · Xếp hạng bài theo xu hướng

`contentkit collect` xếp được bài theo một báo cáo xu hướng khi `sortOrder` là `trend_score`. Đặt giá trị này bằng cờ `--sort-order trend_score` hoặc khoá `sortOrder` trong `--collector-config`. Chỉ `tech24` và `weekly` nhận `trend_score`. Collector `cve` và `github-trending` trả `invalid_arguments` với thông báo `Unsupported sortOrder: trend_score`.

| Cờ của `collect` | Ý nghĩa |
|---|---|
| `--trend-report <id\|latest>` | Báo cáo dùng để chấm điểm, mặc định `latest`. |
| `--overrides <file>` | Danh sách ghim và chặn theo `trend-overrides.v1`. File này thay cho trạng thái ghim đã lưu trong báo cáo. |

Hai cờ trên chỉ dùng được cùng `trend_score`, nếu không lệnh trả `invalid_arguments`.

Quy tắc chấm điểm:

- Lệnh không gọi AI. Từ khoá và tiêu đề, tóm tắt bài được chuẩn hoá Unicode NFC và chuyển chữ thường. Từ khoá khớp khi đứng trọn giữa hai ranh giới từ, nên `AI` không khớp `said` và `chip` không khớp `chips`. Dấu tiếng Việt được giữ nguyên khi so.
- Dấu `+` và `#` đi liền sau từ, cùng dấu `.` đứng đầu từ, là một phần của từ. Phần đứng sau các dấu đó là một từ khác, nên `C++` khớp `C++26`. Vì vậy `C++`, `C#`, `F#` và `.NET` không bị hiểu thành `c`, `f` hay `net`. Từ khoá `.NET` không khớp `ASP.NET`, nên muốn bắt cả hai thì chủ đề cần thêm từ khoá `ASP.NET`.
- Từ khoá viết tắt gồm 2 hoặc 3 chữ cái viết hoa, ví dụ `AI`, `VR`, `GPU`, được so có phân biệt hoa thường, nên `AI` không khớp chữ "ai" trong "ai cũng biết". Mọi từ khoá khác, kể cả `ai` viết thường, không phân biệt hoa thường. Quy tắc này áp dụng cả cho từ khoá trong file ghim, chặn của `collect` và `trends analyze`.
- Điểm của bài là điểm cao nhất trong các chủ đề nó khớp. Bài khớp chủ đề được ghim xếp đầu, rồi đến bài khớp khác theo điểm giảm dần, rồi bài không khớp. Bài bằng điểm xếp theo ngày đăng giảm dần.
- Bài chỉ khớp chủ đề bị chặn được chấm như bài không khớp.
- Việc xếp hạng diễn ra trước khi cắt theo `--limit`.
- Báo cáo không tìm thấy, hoặc có `validUntilUtc` trước mốc `--now` của lượt cào, thì lệnh xếp theo `published_desc`, trả `data.warnings: [{"code": "trend_report_stale"}]` và vẫn thành công.

Snapshot của `tech24` có `provenance.trend` gồm `trendReportId`, `reportDigest`, `score`, `matchedTopicKeys` (điểm cao đứng trước) và `matchedKeywords`. Snapshot của `weekly` gom nhiều bài, nên mỗi phần tử trong `provenance.items` có `trend` riêng, còn `provenance.trend` gộp các chủ đề của cả bản tin. Phần `trend` không được đưa vào prompt. Digest của báo cáo và của file ghim, chặn nằm trong payload idempotency, nên cùng `--request-id` mà báo cáo đã đổi thì lệnh trả lỗi xung đột.

`tech24` và `weekly` nhận `--only-new`, bắt buộc kèm `--template ID` (thiếu thì trả `invalid_arguments`), và thêm `--chibi`, `--workflow-scope`, `--dedup-policy` khi cần, giống collector `github-trending`. Bài đã được giữ chỗ bị bỏ qua khi cào, ghi trong `dropped` với lý do `already_used`, và bài kế tiếp được lấy thay. Khi không có `--only-new`, lệnh không đọc lịch sử. Cờ này không áp dụng cho collector `cve`: lệnh nhận cờ và bỏ qua.

Bản tin `weekly` được giữ chỗ theo `weekly:<period>:<group>`, không theo URL từng bài. Vì vậy `--only-new` với `weekly` chỉ bỏ qua bài đã được dùng bởi một lượt `url` hoặc `tech24`. Bài đã nằm trong một bản tin tuần trước không bị bỏ qua.

`contentkit run` nhận `--trend-report <id|latest>` cùng `--trend-topic <topicKey>`, ví dụ `--trend-report latest --trend-topic ai/open-model`. Từ khoá và góc khai thác của chủ đề được đưa vào phần hướng dẫn biên tập của prompt, và được lưu cùng run để `resume` dùng lại. Hai cờ phải đi cùng nhau. Khi chủ đề không có trong báo cáo, `run` chạy không có hướng dẫn và trả cảnh báo `trend_topic_not_found`. Khi báo cáo đã quá hạn, `run` vẫn dùng chủ đề đã chỉ định và trả thêm `trend_report_stale`. Cảnh báo của `run` nằm trong `data.warnings` của mọi kết quả thành công, gồm cả `rendered`, và được trả lại khi gọi lại cùng `--request-id`, khi đọc bằng `status` hoặc `resume`. Cảnh báo của `collect` được trả lại khi gọi lại cùng `--request-id`. Template `frame-ai`, `repo-frame` chưa nhận hướng dẫn này. Tour sinh tự động chỉ nhận ở bước viết lời đọc, còn bước sinh trang thì không. Với các template đó, `run` vẫn chạy và trả cảnh báo `trend_topic_unsupported_template`.
