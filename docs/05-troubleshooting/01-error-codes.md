---
title: Tra lỗi Voice Content Kit
type: reference
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/services/cli-v1.mjs
  - src/app/doctor.mjs
  - src/config/index.mjs
  - src/adapters/ai.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
  - src/services
last_verified: 2026-12-26
---

# Tra lỗi Voice Content Kit

## Nơi đọc lỗi

Khi chạy không có `--json`, CLI in thông báo ra stderr. Khi có `--json`, lỗi nằm trong đối tượng JSON trên stdout, ở `error.code`, `error.message`, `error.retryable` và `error.details`. stderr lúc đó chỉ có tiến độ. Ví dụ khi chọn template không tồn tại:

```json
{"schemaVersion":1,"requestId":"req-…","ok":false,"error":{"code":"capability_unavailable","message":"Unknown template nope","retryable":false,"details":{"template":"nope","reason":"template_not_installed"}}}
```

`retryable: true` nghĩa là có thể chạy lại cùng lệnh sau khi điều kiện tạm thời đã hết. Nếu thông báo có run ID, chạy `contentkit status --run-id RUN_ID` để biết lỗi ở bước nào.

## Mã thoát

| Mã thoát với `--json` | Nghĩa |
|---|---|
| 0 | Lệnh chạy xong. Với `doctor`, vẫn phải đọc `data.ok`, vì lệnh trả 0 cả khi có mục chưa đạt. |
| 2 | Tham số, JSON hoặc nguồn không hợp lệ. Sửa lệnh trước khi chạy lại. |
| 3 | Thiếu điều kiện để chạy, chẳng hạn khoá đang bận, thiếu token hoặc run chưa sẵn sàng. |
| 4 | Lỗi khi thực thi, gồm lỗi Gateway và lỗi render. |

Khi không có `--json`, lệnh lỗi trả 1. Ngoại lệ là các lỗi có mã bắt đầu bằng `lock_` và lỗi có mã của `cleanup`, `cleanup-orphans`, `discard-video`, chúng giữ mã thoát trong các bảng dưới.

## Thông báo thường gặp

| Thông báo | Nguyên nhân | Cách xử lý |
|---|---|---|
| `Provide exactly one of --text, --topic, --file or --url` | Thiếu nguồn hoặc truyền nhiều nguồn. | Giữ 1 cờ nguồn. |
| `Source file is outside configured inputDirs` | File nằm ngoài thư mục đầu vào được phép. | Chuyển file vào `inputs` hoặc thêm thư mục vào `paths.inputDirs`. |
| `Page has insufficient readable article content` | Trang không có đủ nội dung bài đọc được. | Chọn URL khác, hoặc lưu bài thành file Markdown rồi dùng `--file`. |
| `Missing or invalid environment variable <tên>` | Biến ghi ở `tokenEnv` chưa có hoặc chứa ký tự không hợp lệ. | Đặt biến cho tiến trình gọi CLI. |
| `Configure tools.browserBin or install Chromium on PATH` | Không tìm thấy trình duyệt. | Đặt `tools.browserBin` rồi chạy `doctor`. |
| `captions.modelPath and tools.whisperBin are required for word captions` | Chế độ phụ đề `word` thiếu model hoặc chương trình Whisper. | Đặt cả hai khoá này, hoặc đổi `captions.mode` thành `segment`. |
| Bắt đầu bằng `layout_violation:` khi render | Chữ của trang lấn vào chỗ của Chibi. | Rút ngắn chữ của cảnh được nêu tên. [Quy tắc bố cục](../02-architecture/05-video-layout.md) |

## Lệnh, cấu hình và template

| Mã | Mã thoát | Nguyên nhân | Cách xử lý |
|---|---|---|---|
| `invalid_arguments` | 2 | Tham số sai, thiếu hoặc mâu thuẫn. | Đọc `error.message` để biết tham số cần sửa. |
| `invalid_json` | 2 | File hoặc tham số JSON sai cú pháp. | Sửa JSON. |
| `invalid_ai_account_policy` | 2 | Giá trị `--ai-account-policy` không đúng dạng. | Đối chiếu mục chọn tài khoản trong [hướng dẫn Gateway](../01-setup/03-configure-gateway.md#chọn-tài-khoản-trong-một-provider). |
| `invalid_plan` | 2 | Plan Ads chọn kiểu hiển thị mà pack không cho phép. Khi AI sinh plan sai, mã này nằm trong attempt của run. | Chọn kiểu có trong pack, hoặc sinh lại nội dung. |
| `invalid_asset` | 2 | Ảnh hoặc font của pack Ads thiếu, sai loại hoặc nằm ngoài snapshot. | Sửa file được nêu trong `error.details`. |
| `capability_unavailable` | 3 | Template hoặc renderer không có, bị tắt hoặc không hỗ trợ lựa chọn. | Xem `details.reason`, rồi kiểm `templates list` và nhóm `capabilities` trong config. |
| `chibi_unsupported_for_pack` | 3 | Pack trong thư viện Frame không có chỗ cho Chibi. | Tắt Chibi, hoặc chọn pack Compare A/B hay `frame-ads-chibi`. |
| `renderer_version_mismatch` | 3 | Run được tạo cho phiên bản renderer khác bản đang cài. | Tạo run mới từ cùng nguồn. |
| `preflight_failed` | 3 | Thiếu giọng, model hoặc công cụ media. | Chạy `doctor` và sửa mục `unavailable`. |
| `precondition_failed` | 3 | Render khi run chưa có plan. | Chạy `resume` để sinh xong nội dung. |
| `layout_violation` | 4 | Trang do AI sinh vẫn sai bố cục sau các lần sửa. | Rút ngắn nguồn rồi tạo lượt mới. |
| `execution_error` | 4 | Lỗi thực thi chưa có mã riêng. | Đọc `error.message` và trạng thái run. |

## Gom tín hiệu xu hướng

| Mã | Mã thoát | Nguyên nhân | Cách xử lý |
|---|---|---|---|
| `trend_no_signals` | 4 | Không adapter nào của `trends collect` trả tín hiệu. | Đọc `error.details.warnings` để biết từng nguồn lỗi gì, sửa rồi chạy lại. [Mã cảnh báo](../02-architecture/03-data-flow.md#gom-tín-hiệu-xu-hướng) |
| `trend_evidence_not_found` | 3 | `trends analyze` không thấy `data/trends/<evidenceId>/evidence.json`. | Kiểm `--evidence-id` và `--config`, hoặc chạy lại `trends collect`. |
| `trend_report_invalid` | 4 | Câu trả lời của agent không phải đúng một object JSON hợp lệ, hoặc bằng chứng không truy được. | Đọc `error.message`. Kiểm gói bằng chứng đã nằm trong `<workspace>/evidence/` và skill không cũ, rồi chạy lại. |
| `trend_research_not_allowed` | 3 | Workspace của profile chưa bật `allow_research`. | Bật `allow_research = true` cho workspace đó trên Gateway và khởi động lại. |
| `trend_research_workspace_not_ready` | 3 | `--research-workspace` thiếu file `evidence/<evidenceId>.json`, hoặc thiếu skill, hoặc skill khác bản của kit. Gateway chưa được gọi. | Đọc `error.details.missing`. Chạy `trends collect --research-workspace` và `trends install-skill`. |
| `trend_research_unsupported` | 3 | Provider không tìm được web và `trends.research` là `required`, hoặc không có profile `ai-cli-wrapper`. | Dùng provider `claude` hoặc `codex`, hoặc đặt `trends.research: preferred`. |

`trends analyze` còn có thể trả `reconcile_pending` khi chưa rõ kết quả của lượt chạy trên Gateway, kể cả khi hỏi lại attempt cũng lỗi. Gọi lại cùng `--request-id`. Với `timeout` và `dispatch_unknown`, gọi lại cùng `--request-id` không mở lượt mới, nên hãy kiểm Gateway rồi dùng `--request-id` khác. `completed_payload_missing` nghĩa là Gateway không giữ câu trả lời, và lần gọi lại sẽ chạy lại. Cảnh báo `research_downgraded` trong báo cáo nghĩa là agent chạy không có công cụ tìm web. Cảnh báo `report_text_truncated` nghĩa là Voice Kit đã cắt bớt văn bản quá dài của agent.

`collect` và `run` trả 4 cảnh báo trong `data.warnings`, và lệnh không thất bại vì chúng.

| Cảnh báo | Ý nghĩa | Cách xử lý |
|---|---|---|
| trend_report_stale | Báo cáo không tìm thấy hoặc đã quá `validUntilUtc`. `collect` đã xếp theo `published_desc`. | Chạy lại `trends collect` rồi `trends analyze`, sau đó cào lại. |
| trend_report_unreadable | `collect` gặp file báo cáo hỏng, tên file nằm ở `source`, và đã bỏ qua file đó. Lệnh `run`, `trends show`, `trends list` và `analyze` chỉ in cảnh báo ra stderr. | Xoá hoặc khôi phục file trong `data/trends/reports/`. |
| trend_topic_not_found | `--trend-topic` không có trong báo cáo, nên `run` chạy không có hướng dẫn xu hướng. | Lấy `topicKey` đúng bằng `contentkit trends show --latest`. |
| trend_topic_unsupported_template | Template là Frame AI hoặc Tour sinh tự động, nên hướng dẫn xu hướng không vào được mọi bước. Lượt chạy vẫn tiếp tục. | Dùng template Slide khi cần kịch bản bám từ khoá. |

## Nguồn

| Mã | Mã thoát | Nguyên nhân | Cách xử lý |
|---|---|---|---|
| `unsafe_source` | 2 | URL có thông tin đăng nhập hoặc trỏ tới địa chỉ nội bộ, hoặc file nằm ngoài thư mục cho phép. | Dùng URL công khai hoặc chuyển file vào `inputs`. |
| `source_blocked` | 4 | `preview-source` hoặc bước chọn mục gặp URL không được phép. | Chọn nguồn công khai khác. |
| `source_unavailable` | 4 | Không đọc được nguồn đã chọn. | Thử lại sau hoặc chọn nguồn khác. |
| `source_changed` | 4 | Nội dung đã đổi sau lần xem trước. | Chạy lại `preview-source` rồi chọn lại mục. |
| `source_needs_review` | 3 | README không đủ dữ kiện cho video GitHub Trending. | Chọn repo khác. |
| `trending_needs_review` | 3 | Kịch bản hoặc thời lượng video GitHub Trending chưa đạt sau các lần sửa. | Xem lại kịch bản, tốc độ giọng, hoặc tạo lượt mới. |
| `collector_fetch_failed` | 4 | Mọi trang GitHub Trending đều tải lỗi. | Chạy lại khi mạng ổn định. |
| `snapshot_not_found` | 3 | Không có snapshot với ID đã nhập. | Lấy lại `snapshotId` từ kết quả `collect`. |
| `snapshot_corrupt` | 3 | Snapshot hỏng hoặc sai hash. | Chạy lại `collect`. |
| `snapshot_needs_review` | 3 | Snapshot thiếu nội dung nên không được gửi cho AI. | Xem `details.reasonCode`, rồi chọn nguồn đủ nội dung. |

## AI Gateway

| Mã | Mã thoát | Nguyên nhân | Cách xử lý |
|---|---|---|---|
| `credential_missing` | 3 | Thiếu token hoặc Gateway báo chưa có thông tin xác thực. | Kiểm biến ở `tokenEnv` và đăng nhập provider trên máy Gateway. |
| `busy` | 4 | Gateway hết chỗ chạy. | Chờ rồi chạy `resume`. |
| `timeout` | 4 | Hết thời gian chờ Gateway. | Kiểm `status` trước khi gửi lại, vì Gateway có thể vẫn đang chạy. |
| `response_lost` | 4 | Mất kết nối trước khi nhận đủ kết quả. | Kiểm `status` và nhật ký Gateway theo `attemptId`. |
| `output_limit` | 4 | Phản hồi vượt 2.000.000 byte văn bản. | Rút ngắn nguồn hoặc đổi model. |
| `legacy_error` | 4 | Gateway kiểu `chat-completions` trả lỗi trong luồng SSE. | Xem nhật ký Gateway. |
| `dispatch_unknown` | 3 | Kit chưa biết Gateway đã xử lý lượt gửi hay chưa. | Đối chiếu `status` với nhật ký Gateway. Chỉ dùng `resume --resend-unknown` khi chấp nhận gửi thêm một lượt. |
| `reconcile_pending` | 3 | Gateway báo lượt gửi vẫn đang chạy hoặc chưa có kết luận. | Chờ rồi chạy `resume`. |
| `completed_payload_missing` | 3 | Gateway báo đã xong nhưng không còn giữ kết quả. | Người vận hành quyết định có gửi lại hay không. |

Gateway trả HTTP lỗi mà không kèm mã riêng thì mã có dạng `http_502`.

## Run, bản nháp và profile

| Mã | Mã thoát | Nguyên nhân | Cách xử lý |
|---|---|---|---|
| `not_found` | 3 | Không có run, request hoặc file được nêu. | Kiểm ID và đường dẫn. |
| `run_active` | 3 | Tiến trình khác đang xử lý run này. | Chờ tiến trình đó xong. |
| `conflict` | 3 | `--request-id` đã dùng cho lệnh hoặc nội dung khác. | Dùng request ID mới. |
| `unsupported_schema_version` | 3 | DB lịch sử do bản kit mới hơn tạo. | Dùng bản kit mới hơn. Không sửa DB bằng tay. |
| `content_unavailable` | 3 | Run chưa có plan hoặc nội dung đã bị xoá. | Chạy `resume`, hoặc tạo run mới nếu nội dung đã xoá. |
| `content_action_unsupported` | 3 | Thao tác chỉ dành cho Slide. | Dùng template Slide. |
| `voice_unavailable` | 3 | Không có WAV khớp `--voice-key`. | Chạy lại `prepare-voice`. |
| `profile_unavailable` | 4 | Profile của Studio thiếu giọng hoặc tuyến AI, hoặc phiên bản không tồn tại. | Chạy `validate-profile` để xem trường bị lỗi. |
| `revision_conflict` | 4 | Profile đã được lưu ở phiên bản mới hơn. | Tải lại profile rồi lưu lại. |
| `request_conflict` | 4 | Request ID đã dùng để lưu profile khác. | Dùng request ID mới. |
| `profile_capacity` | 4 | File profile vượt 4 MB. | Lưu trữ file cũ và liên hệ người phụ trách kit. |

## Khoá máy dựng

Mỗi máy chỉ dựng 1 video tại một thời điểm. Lệnh dựng thứ 2 báo lỗi ngay mà không xếp hàng.

| Mã | Mã thoát | Nguyên nhân | Cách xử lý |
|---|---|---|---|
| `lock_busy` | 3 | Lượt dựng khác đang giữ khoá. | Chờ lượt đó xong rồi chạy lại. |
| `lock_recovery_blocked` | 3 | Kit không xác minh được lượt trước đã dừng. Trên Windows, lỗi này luôn xảy ra vì khoá chỉ hỗ trợ Linux và macOS. | Xem `details.reason`, kiểm tiến trình của lượt trước. Trên Windows, chuyển bước dựng sang Linux hoặc macOS. |
| `lock_delegation_invalid` | 3 | Token khoá mà Studio truyền không còn hợp lệ. | Chạy lại từ Studio. |

## Dọn dữ liệu

Khi gặp lỗi trong nhóm này, kit dừng trước khi xoá file đang kiểm. Không sửa nhật ký hoặc receipt bằng tay để lệnh chạy tiếp.

| Mã | Mã thoát | Nguyên nhân | Cách xử lý |
|---|---|---|---|
| `receipt_not_found` | 3 | Không có file receipt. | Kiểm đường dẫn trong `paths.receiptsDir`. |
| `receipt_outside_root` | 3 | Receipt nằm ngoài `paths.receiptsDir`. | Dùng receipt do Studio đặt trong thư mục này. |
| `invalid_receipt` | 3 | Receipt sai JSON hoặc sai schema. | Xuất lại receipt. |
| `cleanup_not_eligible` | 3 | Receipt ghi chưa được phép dọn. | Chờ Publisher xác nhận đủ các đích. |
| `target_not_eligible` | 3 | Một đích đăng chưa ở trạng thái cho phép dọn. | Hoàn tất hoặc đối soát đích đó. |
| `target_digest_mismatch` | 3 | Danh sách đích không khớp digest trong receipt. | Xuất lại receipt. |
| `incomplete_target_evidence` | 3 | Đích thiếu ID, URL hoặc thời điểm xác nhận. | Đối soát đích trên Publisher. |
| `staged_evidence_mismatch` | 3 | Bản sao Publisher nhận không khớp hash. | Bàn giao lại đúng artifact. |
| `invalid_artifact_id` | 3 | ID artifact không có dạng `sha256:<64 ký tự hex>`. | Lấy lại ID từ `status`. |
| `artifact_id_mismatch` | 3 | Receipt thuộc artifact khác. | Dùng receipt của đúng run. |
| `artifact_not_found` | 3 | Run chưa có artifact. | Kiểm lại run ID. |
| `artifact_pinned` | 3 | Artifact đang được xem trước hoặc bàn giao. | Chờ thao tác đó xong rồi chạy lại. |
| `manifest_not_found` | 3 | Không có manifest trong thư mục xuất. | Kiểm `paths.outputDir`. |
| `artifact_integrity_mismatch` | 3 | Artifact trên đĩa không qua được bước kiểm. | Giữ file và điều tra trước khi dọn. |
| `artifact_hash_mismatch` | 3 | Hash trong receipt khác hash trên đĩa. | Kiểm receipt có thuộc đúng bản video. |
| `file_hash_mismatch` | 3 | Một file của run đã bị thay đổi. | Giữ file và điều tra. |
| `invalid_ownership_record` | 3 | `ownership.json` của run hỏng. | Khôi phục file từ bản sao lưu. |
| `owned_file_missing` | 3 | Một file của run mất trước khi dọn. | Kiểm có tiến trình khác đã xoá file. |
| `invalid_file_type` | 3 | Thư mục run chứa mục không phải file thường. | Kiểm và chuyển mục đó ra ngoài. |
| `path_outside_root` | 3 | Đường dẫn cần dọn nằm ngoài vùng lưu trữ. | Kiểm lại nhóm `paths` trong config. |
| `protected_path_violation` | 3 | Đường dẫn thuộc template, giọng mẫu, cache model hoặc profile trình duyệt. | Tách vùng này khỏi thư mục run. |
| `symlink_not_allowed` | 3 | Có symlink trong thư mục cần dọn. | Thay symlink bằng file thật. |
| `symlink_escape` | 3 | Symlink dẫn ra ngoài vùng lưu trữ. | Gỡ symlink đó. |
| `cleanup_file_conflict` | 3 | File đã bị thay sau khi kit ghi nhật ký dọn. | Giữ file mới và điều tra. |
| `cleanup_journal_conflict` | 3 | Nhật ký dọn thuộc receipt hoặc plan khác. | Dùng lại đúng receipt hoặc hash ban đầu. |
| `cleanup_journal_corrupt` | 3 | Không đọc được nhật ký dọn. | Khôi phục nhật ký từ bản sao lưu. |
| `content_purge_blocked` | 3 | Bản nháp đã thay đổi, đã từng dựng hoặc có file được run khác dùng. | Dùng quy trình dọn video cho run đã dựng. |
