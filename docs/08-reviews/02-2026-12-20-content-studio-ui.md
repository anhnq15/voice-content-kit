---
title: Review và kế hoạch làm lại Content Studio
type: reference
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/config/index.mjs
  - src/pipeline/video.mjs
last_verified: 2026-12-20
---

# Review và kế hoạch làm lại Content Studio

Thay **Video & duyệt** bằng **Thư viện nội dung**. Người vận hành tìm và quản lý bài trong bảng, mở một modal để xem kịch bản, nghe giọng, xem video và thao tác trên từng phiên bản. Thêm mục **AI** để kết nối tài khoản, kiểm tra xác thực và chọn cách dùng tài khoản. Ưu tiên Thư viện và các thao tác dựng lại vì đây là đường làm việc hằng ngày.

## Hiện trạng đã kiểm tra

| Khu vực | Hiện trạng và vấn đề |
|---|---|
| Video & duyệt | Màn hình tải toàn bộ lượt dựng và artifact qua snapshot, rồi dựng các thẻ theo thứ tự mới đến cũ. API danh sách mới lọc theo trạng thái thực thi và lịch. Thiếu tìm theo tiêu đề, lọc thời gian, phân trang và một mục đại diện cho các phiên bản của cùng bài. [Danh sách](../../../content-studio-ui/src/ui/app.js#L1068) · [Snapshot](../../../content-studio-ui/src/services/studio-service.mjs#L1851) · [API](../../../content-studio-ui/src/server/app.mjs#L827) |
| Dọn nội dung | **Xóa video** dọn MP4 và media của lượt dựng. Studio giữ lượt dựng cùng trạng thái đã xóa nên danh sách tiếp tục dài ra. Cần thao tác riêng để đưa bài vào Thùng rác và xóa dữ liệu nội dung thuộc bài khi đủ điều kiện. [Xóa video](../../../content-studio-ui/src/services/studio-service.mjs#L1567) · [Chính sách dọn](../06-specs/02-cleanup-policy.md) |
| Chỉnh sửa và dựng lại | Form tạo mới đã có giọng, tốc độ và chế độ phụ đề. **Render lại từ checkpoint** nhận giọng và audio tham chiếu, còn chế độ phụ đề lấy từ lượt dựng cũ. Voice Kit đã có `generate`, `render` và khóa checkpoint riêng cho giọng, phụ đề, video. Cần đưa từng hành động lên cùng một màn hình và hiện bản đầu ra của hành động đó. [Form](../../../content-studio-ui/src/ui/index.html#L71) · [Dựng lại](../../../content-studio-ui/src/services/studio-service.mjs#L440) · [Checkpoint](../../src/pipeline/video.mjs#L144) |
| Phê duyệt | Hệ thống đã gắn duyệt với đúng artifact và tập tài khoản đăng. UI dùng nhãn **Phê duyệt tập đích** và đặt cạnh nút **Bàn giao Publisher**, khiến người dùng khó nhận ra mỗi nút có tác dụng gì. Hiển thị bản video, tài khoản, giờ đăng và trạng thái của từng đích trước khi bàn giao. [Phần duyệt hiện tại](../../../content-studio-ui/src/ui/app.js#L1308) · [Kiểm phê duyệt khi bàn giao](../../../content-studio-ui/src/services/studio-service.mjs#L897) |
| AI | **Token quan sát** chỉ đọc catalog, lịch sử và thống kê. Địa chỉ do server cấu hình, khối **Kết nối sinh nội dung** chỉ hiển thị cấu hình. Gateway hiện nhận một cấu hình cho mỗi tên `codex`, `antigravity`, `claude`. Voice Kit có thể ưu tiên hoặc xoay vòng **profile gọi AI** bằng YAML. Cần bổ sung quản lý nhiều tài khoản cho cùng provider ở Gateway và màn lưu chính sách ở owner tương ứng. [Cài đặt Studio](../../../content-studio-ui/src/services/gateway-settings.mjs#L47) · [Config Gateway](https://github.com/anhnq15/ai-cli-wrapper/blob/7879a6d/src/ai_cli_wrapper/config.py#L121) · [Routing Voice Kit](../../src/config/index.mjs#L93) |

## Menu sau khi làm lại

| Menu | Màn hình và thao tác |
|---|---|
| **Tổng quan** | Đang chạy, chờ duyệt, lỗi và chờ đối soát. Mỗi số liệu mở danh sách đã lọc. Hiện giờ dựng và giờ đăng kế tiếp, trạng thái Gateway, máy dựng và dung lượng. |
| **Tạo nội dung** | Chọn nguồn đã lưu, URL, văn bản, file hoặc nguồn nghiên cứu được hỗ trợ. Chọn kiểu và mẫu, rồi **Tạo bản nháp** hoặc **Tạo và dựng video**. Giọng, chibi và phụ đề có mặc định nhìn thấy ngay. Thông số âm thanh, kích thước và FPS nằm trong mục mở rộng. |
| **Thư viện** | Bảng tìm kiếm, phân trang, các lượt đang xử lý, lưu trữ và Thùng rác. Mỗi hàng mở modal gồm kịch bản, giọng và phụ đề, video, xuất bản và lịch sử. |
| **Lịch dựng** | Danh sách lịch theo nguồn và mẫu. Tạo, sửa, tạm dừng, chạy ngay, xem múi giờ, lần kế tiếp và kết quả gần nhất. Click kết quả mở đúng bài trong Thư viện. |
| **Xuất bản** | Tab **Chờ duyệt**, **Lịch đăng** và **Tài khoản đăng**. Lọc theo nền tảng, tài khoản, ngày và trạng thái. Xem bản đã duyệt, giờ đăng và lỗi theo từng đích. Thao tác sửa lịch hoặc đối soát chạy qua Publisher. |
| **AI** | Tab **Tài khoản AI**, **Cách chọn tài khoản** và **Nhật ký AI**. Quản lý Codex, Antigravity, Claude, thứ tự chọn và kết quả kiểm tra xác thực. Nhật ký tìm theo ngày, provider, tài khoản được dùng, bài và mã lỗi. |
| **Cấu hình** | Nguồn đã lưu và tài nguyên dùng chung gồm mẫu, giọng tham chiếu, chibi, nhạc. Kèm mặc định tạo bài, múi giờ, kết nối giữa các kit và thông tin phiên bản. Quản lý tài nguyên ở đây, chọn tài nguyên ngay trong form tạo và modal. |

## Thư viện và modal

**Một dòng là một bài**, kể cả khi bài có nhiều kịch bản, lượt tổng hợp giọng và bản MP4. Bài có mã cố định. Lịch sử nối các phiên bản bằng ID và quan hệ cha con. Khi nhập dữ liệu cũ, chỉ gộp các lượt có lineage xác nhận được. Các lượt khác giữ thành bài độc lập, kể cả khi cùng URL.

```text
Thư viện nội dung                                      [ + Tạo nội dung ]
[ Tìm tiêu đề, repo, URL, mã… ] [ Từ ngày ] [ Đến ngày ] [ Bộ lọc ]
Tất cả      Chờ duyệt      Đang xử lý      Lưu trữ      Thùng rác

☐  Tiêu đề / nguồn       Kiểu       Cập nhật       Trạng thái    ⋯
☐  google/GNM            Slide      20/12 14:30    Chờ duyệt     ⋯

Đã chọn 1 bài                                        [ Đưa vào thùng rác ]
```

- Tìm theo tiêu đề, tên repo, URL và mã. Lọc ngày tạo hoặc ngày cập nhật, trạng thái, kiểu/mẫu, nguồn/lịch và đích đăng khi có. Lọc ở server theo múi giờ hiển thị, mặc định mới cập nhật lên đầu. Phân trang có thứ tự ổn định. URL giữ bộ lọc, trang và bài đang mở để quay lại đúng vị trí.
- Click tiêu đề hoặc **Xem chi tiết** mở modal. Modal có thể mở bằng link, hỗ trợ bàn phím và hiển thị toàn màn hình trên điện thoại. Tiến độ cập nhật theo lượt mà người dùng đang xem. Đóng modal quay về dòng đã chọn. Nút **⋯** có thao tác theo trạng thái, kèm lý do nếu bài đang bị chặn.

| Tab modal | Nội dung và thao tác |
|---|---|
| **Tổng quan** | Video hiện tại, nguồn gốc và tiến độ. Mở ngay lỗi ở bước tương ứng hoặc chọn phiên bản trước để xem. |
| **Kịch bản** | Xem nguồn đã chụp, tiêu đề, lời đọc theo cảnh và metadata. **Sửa và lưu bản nháp** hoặc **Tạo lại nội dung**, mặc định dùng nguồn cũ. Có lựa chọn lấy nguồn mới khi người vận hành yêu cầu rõ. |
| **Giọng & phụ đề** | Nghe mẫu giọng hiện tại, đổi profile/audio tham chiếu, tốc độ và khoảng nghỉ. **Tạo lại giọng** có thể yêu cầu tổng hợp mới với cùng profile. **Tạo giọng và dựng lại** chạy cả hai bước trong một thao tác. Chọn **Bật / Tắt** phụ đề, và chọn timing theo đoạn hoặc Whisper khi kit báo hỗ trợ. |
| **Video** | Xem MP4, tải xuống, chọn bản khác, đổi thông số hỗ trợ và **Dựng lại video**. Nút hiện bước sẽ chạy lại. Bản mới chỉ thay bản hiện hành sau khi xuất thành công và qua kiểm tra artifact. |
| **Xuất bản** | Sửa metadata đăng theo quyền, chọn tài khoản và giờ dự kiến. **Duyệt bản này** xác nhận đúng bản và đúng các tài khoản đã chọn. **Bàn giao để đăng** gửi yêu cầu sang Publisher. Hiện giờ xác nhận và trạng thái từng đích. |
| **Lịch sử** | Kịch bản, giọng, cấu hình và bản video theo thời điểm. Hiện ai thao tác, phiên bản nào đã duyệt, lịch nào đã bàn giao và mã đối soát khi cần. |

| Thao tác | Phạm vi xử lý |
|---|---|
| **Tạo lại nội dung** | Sinh một bản nháp từ snapshot đã chọn. Người dùng xem và chọn dựng. Một bản nháp mới giữ liên kết tới bài và phiên bản trước. |
| **Tạo lại giọng** | Dùng kịch bản đã lưu, tạo WAV cho cấu hình giọng đã chọn và cập nhật timing. Phụ đề bật được làm lại theo WAV mới. Nút dựng phát hành bản MP4 tương ứng. |
| **Đổi phụ đề** | Lưu chế độ mới và dựng lại video. Voice Kit tái dùng WAV khi lời đọc và thông số giọng khớp. Tắt bỏ lớp phụ đề, bật dùng checkpoint phù hợp hoặc tạo cue mới. |
| **Dựng lại video** | Dùng kịch bản, giọng và cue còn hợp lệ. Giữ cấu hình hiện tại và áp các thay đổi đã chọn. |

Một bản nháp có thể tồn tại cạnh bản video đã duyệt. Thay video hoặc metadata đăng tạo bản xuất cần duyệt lại. Lịch đã bàn giao tiếp tục tham chiếu bản đã gửi. Việc đổi hoặc hủy lịch là một thao tác ở **Xuất bản**.

### Xóa và giảm bừa bộn

- **Đưa vào Thùng rác** là thao tác xóa ở bảng, hỗ trợ từng bài và nhiều bài. Bài biến khỏi Thư viện mặc định ngay. **Khôi phục** đưa bài trở lại cùng lịch sử. **Lưu trữ** dành cho bài muốn giữ để tra cứu, có một bộ lọc riêng.
- **Xóa vĩnh viễn** nằm trong Thùng rác. Hộp xác nhận liệt kê kịch bản, metadata, snapshot riêng và những bản media sẽ dọn, cùng mục đang bị giữ bởi lượt dựng, preview, lịch hoặc bản khác. Mỗi kit thực hiện phần dọn do mình sở hữu. Studio hiện kết quả từng bài trong thao tác hàng loạt và giữ các bài lỗi để thử lại. Chọn tất cả mặc định áp dụng trang đang xem và hiện số lượng trước khi xác nhận.
- **Xóa file video** vẫn là hành động giải phóng đĩa trong modal. Hành động này giữ bài để có thể xem kịch bản hoặc dựng lại khi dữ liệu cần thiết còn. Xóa vĩnh viễn dọn nội dung thực sự khi hết tham chiếu. Bản ghi audit và chống trùng sau khi xóa chỉ giữ định danh/hash và thông tin thao tác cần tra. Dữ liệu người dùng tải lên hoặc tài nguyên dùng chung có vòng đời riêng. Bản đã lên lịch hoặc đăng vẫn được quản lý trong Publisher.
- Bài đang chạy có hành động hủy theo khả năng của kit. Nếu kết quả gửi AI hoặc đăng bài chưa rõ, Studio hiện **Chờ đối soát**. Dọn file đang được tham chiếu chỉ chạy sau khi owner trả đủ bằng chứng. [Quy tắc phục hồi và duyệt](../../../content-studio-ui/docs/06-specs/02-studio-v1.md#ui-01-queue-và-phục-hồi) · [Dọn dữ liệu Voice Kit](../06-specs/02-cleanup-policy.md)

## Cấu hình AI

**Dùng hiện tại.** Ô trong ảnh dùng token quan sát do Gateway cấp. Tài khoản chạy AI khai báo trên host Gateway trong `wrapper.toml` và allowlist của caller. Codex dùng `./kit.sh login codex` hoặc API key, Antigravity dùng `./kit.sh login antigravity`, API key hoặc ADC theo cấu hình, và Claude dùng key Console qua `./kit.sh set-key claude` trong adapter hiện có. Sau khi các provider được cấp quyền, Voice Kit chọn bằng `ai.profiles`, `ai.active`, `ai.order` và `ai.strategy: fixed | round-robin`. Một mục trong `ai.order` là cấu hình gọi AI. Quay vòng các mục đó là tính năng hiện có với các provider đã cấu hình. Nhiều tài khoản của cùng provider cần quản lý profile riêng ở Gateway. [Hướng dẫn Gateway](https://github.com/anhnq15/ai-cli-wrapper/blob/7879a6d/docs/01-setup/04-server-kit.md#kết-nối-thêm-provider) · [Config provider](https://github.com/anhnq15/ai-cli-wrapper/blob/7879a6d/src/ai_cli_wrapper/config.py#L127) · [Config Voice Kit](../../src/contracts/config.v1.schema.json#L171)

**UI đề xuất.** Trong **AI → Tài khoản AI**, bấm **Thêm tài khoản**, chọn provider, đặt tên dễ nhận ra, rồi hoàn tất xác thực qua Gateway. Bảng hiện tên, provider, workspace được dùng, bật/tắt, kết quả kiểm tra xác thực gần nhất và lý do tạm ngừng nhận lượt. Có **Kiểm tra kết nối**, **Kết nối lại**, **Tắt cho lượt mới** và **Gỡ tài khoản khi hết lượt đang dùng**. Báo rõ lỗi thiếu xác thực hoặc hết hạn và bước xử lý. Với Claude, giai đoạn đầu hỗ trợ key Console theo adapter hiện tại.

Trong **AI → Cách chọn tài khoản**, người dùng chọn cấu hình mặc định cho workspace hoặc lịch.

| Chế độ | Hành vi |
|---|---|
| **Dùng tài khoản cố định** | Chọn một tài khoản đã kiểm tra. Nếu tài khoản không dùng được, hiện lỗi rõ. |
| **Ưu tiên rồi dự phòng** | Dùng lựa chọn đầu tiên phù hợp. Chuyển lựa chọn tiếp theo với lỗi đã xác nhận thuộc chính sách failover. |
| **Xoay vòng** | Đổi lựa chọn đầu tiên giữa các lượt mới. Ưu tiên tài khoản đã bật, đủ quyền và đủ điều kiện theo giới hạn provider. |

Gateway chọn tài khoản trong provider và giữ kết quả chọn theo `attemptId`. Voice Kit chọn provider/profile và sở hữu quyết định failover giữa các provider. Nếu UI đặt đúng một tài khoản, Voice Kit gửi ID đó như ràng buộc. Tài khoản bị tắt ngừng nhận việc mới, lượt đã gửi tiếp tục được tra bằng ID cũ. Lưu phiên bản chính sách với mỗi lượt để xem lại vì sao tài khoản được chọn. Với `dispatch_unknown`, đối soát trước khi tạo lượt gửi khác.

Gateway trực tiếp giữ profile CLI và bí mật. Studio nhận ID, tên gợi nhớ, tình trạng và thời điểm kiểm tra. Việc kết nối dùng quy trình xác thực do Gateway điều khiển hoặc bước xác thực có hướng dẫn trên host khi provider cần. Tách quyền quản trị tài khoản, quyền gọi sinh nội dung và quyền quan sát. Kiểm tra xác thực có kết quả riêng với thực tế provider xử lý prompt. [Quyền hiện tại](https://github.com/anhnq15/ai-cli-wrapper/blob/7879a6d/src/ai_cli_wrapper/config.py#L10) · [Hợp đồng attempt](https://github.com/anhnq15/ai-cli-wrapper/blob/7879a6d/docs/07-implementation/06-archive/02-G02.md)

## Hợp đồng giữa các phần

```mermaid
flowchart LR
    UI[Trình duyệt] <-->|JSON và SSE| Studio[Content Studio]
    Studio <-->|Lệnh theo phiên bản, ID và kết quả| Voice[Voice Kit]
    Voice <-->|Yêu cầu và kết quả theo attemptId| AI[AI Gateway]
    Studio <-->|Quản trị AI theo quyền| AI
    Studio <-->|Artifact đã duyệt và receipt| Pub[Publisher]
```

- **Studio** sở hữu bài, trạng thái hiển thị, thao tác, lịch dựng và duyệt. Browser gửi ID, lựa chọn và thao tác. Danh sách và UI lấy trạng thái hành động từ API Studio. Studio không cần biết script thực thi CLI, đường dẫn cache hay tên thư mục profile.
- **Voice Kit** sở hữu nguồn snapshot, kịch bản, giọng, cue, render và dọn phần dữ liệu của kit. Mở rộng interface cho đọc bản nháp, tạo lại đúng bước và dọn nội dung riêng theo ID. Trả capability, ID phiên bản, tiến độ, lỗi có mã và manifest. Giữ CLI V1 và adapter hiện tại làm đường tương thích. Quyết định checkpoint nào hợp lệ nằm trong Voice Kit.
- **Gateway** sở hữu account, đăng nhập, hạn mức và đối soát attempt. **Publisher** sở hữu tài khoản đăng, lịch từng đích, bản sao nhận được và receipt. Studio quản trị bằng interface của owner, ghép dữ liệu qua ID.
- Tái dùng `requestId`, `runId`, `artifactId`, `attemptId` và `handoffId`. Thao tác dài trả ID sớm, UI theo dõi qua SSE và có thể tải lại trạng thái. Cùng mã yêu cầu với cùng input cho cùng kết quả. Thao tác sửa, duyệt hoặc xóa kiểm phiên bản kỳ vọng để phát hiện thay đổi từ tab khác. API công bố capability, fields, lỗi và phiên bản qua schema có fixture chung.
- Hôm nay preview xác thực manifest và đọc artifact dưới export root do server cấu hình. Đợt đầu giữ đường này sau adapter. Để tách host hoặc đổi cách truyền, adapter đọc media qua ID và luồng bytes, kiểm lại hash khi chuyển bản xuất sang Publisher. Browser chỉ dùng URL xem trước theo ID. [CLI và manifest V1](../../../content-studio-ui/contracts/README.md) · [Nhập artifact](../../../content-studio-ui/src/adapters/voice-kit.mjs)

| Ví dụ thao tác | Input gửi owner | Output dùng ở Studio |
|---|---|---|
| Dựng Slide với phụ đề tắt | Mã yêu cầu, ID kịch bản/phiên bản, chế độ phụ đề và cấu hình cần áp | ID lượt dựng, trạng thái và progress theo bước, ID bản MP4 cùng manifest khi hoàn tất |
| Kiểm tra một tài khoản AI | ID tài khoản, workspace và quyền quản trị phù hợp | Trạng thái xác thực, mã lỗi đã lọc, thời điểm kiểm và capability còn dùng được |
| Bàn giao một bản đã duyệt | ID bản MP4, ý định và thời điểm đăng, tài khoản đã duyệt, hash manifest | ID bàn giao, trạng thái từng đích và receipt dùng đối soát/dọn video |

## Yêu cầu UI/UX khi triển khai

### Giao diện và khả năng truy cập dùng chung

- Dùng bố cục bảng điều hành để người vận hành quét nhanh tiêu đề, trạng thái và bước tiếp theo. Mỗi màn hình hoặc tab có một hành động chính theo ngữ cảnh. Dùng lại HTML, JavaScript và các biến CSS của Studio cho màu chữ, nền, viền và trạng thái. Chuẩn hóa nút, nhãn trạng thái, ô nhập, thông báo và hộp thoại ngay trong đợt Thư viện. Kiểm dấu tiếng Việt và cách xuống dòng của tiêu đề, URL và mã dài.
- Ở desktop, Thư viện dùng bảng có tiêu đề cột và checkbox được gắn tên bài. Ở màn hình hẹp, mỗi bài xếp thành một mục dọc, giữ tiêu đề, trạng thái, thời gian cập nhật, checkbox và menu thao tác. Đưa các bộ lọc phụ vào **Bộ lọc** và giữ bộ lọc đang áp dụng ở nơi nhìn thấy được. Trang vừa chiều rộng màn hình, kể cả khi tăng cỡ chữ. Vùng bấm các điều khiển chính trên điện thoại hướng tới 44 × 44 CSS px.
- Chữ thường đạt tương phản tối thiểu 4,5:1 và chữ lớn đạt 3:1. Nhãn trạng thái có chữ và nút chỉ có biểu tượng có tên truy cập được. Thứ tự Tab theo giao diện, focus nhìn thấy được và thanh cố định chừa chỗ cho phần tử đang focus. Tôn trọng `prefers-reduced-motion`. Biểu mẫu có nhãn hiển thị và lỗi ngay tại trường. Khi gửi biểu mẫu có nhiều lỗi, chuyển focus đến phần tóm tắt có liên kết về từng trường lỗi.

### Thư viện và chi tiết bài

- Phân biệt đang tải lần đầu, thư viện chưa có bài, không có kết quả lọc và lỗi tải. Thư viện trống có lối tới **Tạo nội dung**. Không có kết quả thì cho xóa bộ lọc. Lỗi mạng có nút **Thử lại** và giữ bộ lọc. Tìm kiếm có độ trễ ngắn giữa các lần gõ, phản hồi cũ bị bỏ qua nếu đã có truy vấn mới. Đổi bộ lọc đưa về trang đầu và bỏ lựa chọn hàng loạt ngoài trang. Sau khi chuyển hết bài ở trang cuối vào Thùng rác, về trang liền trước nếu còn dữ liệu.
- Hộp chi tiết có tên theo bài, đưa focus vào khi mở, giữ Tab trong hộp và hỗ trợ nút **Đóng** cùng Escape. Khi đóng, trả focus về nút đã mở bài. Với link trực tiếp hoặc khi dòng đã biến mất khỏi danh sách, trả focus về tiêu đề Thư viện. Giữ bộ lọc, phân trang và vị trí cuộn khi quay lại. Nếu còn sửa đổi chưa lưu, cho người dùng chọn **Tiếp tục sửa** hoặc **Bỏ thay đổi** trước khi đóng hoặc đổi phiên bản.
- Hiện phiên bản đang xem và nhãn **Bản hiện hành** nếu trùng. Mỗi thao tác dựng lại cho biết đầu vào đang dùng, bước sẽ chạy lại và đầu ra dự kiến trước khi gửi. MP4 và WAV có điều khiển phát/dừng, tải khi mở phần xem tương ứng và chỉ phát khi người dùng yêu cầu. Nếu media chưa sẵn sàng hoặc đã được dọn, hiện lý do và thao tác khả dụng.
- Sau khi gửi thao tác, chặn gửi lặp trong lúc chờ phản hồi và hiển thị tiến độ ngay cạnh hành động. SSE cập nhật đúng lượt đang xem. Khi mất kết nối, hiển thị đang kết nối lại và đồng bộ trạng thái từ server khi kết nối trở lại. Thông báo cho trình đọc màn hình theo mốc đổi bước, hoàn tất hoặc lỗi, giữ nguyên focus. Với xung đột phiên bản, giữ nội dung đang sửa và cho tải phiên bản mới để đối chiếu. Với **Chờ đối soát**, hiện lý do và bước tiếp theo theo trạng thái server.

### AI và xuất bản

- Màn hình AI hiển thị riêng kết quả xác thực gần nhất, thời điểm kiểm tra và trạng thái nhận lượt mới. Trong khi kiểm tra, phản hồi nằm ở đúng hàng tài khoản. Các lựa chọn thứ tự ưu tiên và xoay vòng có nút **Lên** và **Xuống** dùng được bằng bàn phím nếu giao diện có kéo thả. Luồng xác thực qua Gateway cho biết người dùng cần làm gì tiếp theo và hiển thị kết quả khi quay về Studio.
- Màn hình duyệt hiển thị bản MP4, tài khoản và giờ theo múi giờ hiển thị trước khi xác nhận. Khi bàn giao, hiện kết quả từng đích và cho thực hiện lại với đích lỗi khi Publisher trả về thao tác tương ứng. Thông báo lỗi và kết quả từng đích vẫn xem được sau khi tải lại trang.

Định hướng bảng điều hành, thứ tự ưu tiên nội dung và các yêu cầu về focus, phản hồi bất đồng bộ và lỗi biểu mẫu tham chiếu [skill ui-ux-pro-max](../../.agents/skills/ui-ux-pro-max/SKILL.md). Cơ sở tái sử dụng giao diện là [CSS của Studio](../../../content-studio-ui/src/ui/styles.css) tại `5e51bbc`.

## Thứ tự triển khai và nghiệm thu

| Đợt | Repo sở hữu và công việc | Đạt khi |
|---|---|---|
| **1. Thư viện** | Studio làm read model, bảng, tìm kiếm/lọc/phân trang, modal, lưu trữ và Thùng rác. Nhập và ghép lượt dựng cũ theo lineage. Giữ các nút hiện có trong modal. | Tìm đúng bài theo repo và khoảng ngày, mở/đóng modal giữ vị trí. Xóa hàng loạt đưa đúng bài vào Thùng rác, refresh vẫn ẩn, khôi phục được. Kiểm bàn phím và mobile. |
| **2. Dựng lại và xóa nội dung** | Studio đưa tùy chọn phụ đề và giọng vào modal qua adapter hiện tại. Voice Kit bổ sung tạo bản nháp, tổng hợp lại giọng, đọc theo ID và dọn nội dung riêng. Studio hiển thị các thao tác theo capability và điều kiện từng bài. | Đổi phụ đề tạo MP4 mới và tái dùng đúng WAV, đổi giọng cập nhật timing, sinh lại tạo bản nháp và giữ bản cũ dùng được. Xóa vĩnh viễn dọn đúng dữ liệu đã xác nhận, giữ input dùng chung và thử lại an toàn khi bị gián đoạn. |
| **3. Tài khoản AI** | Gateway bổ sung quản lý account theo provider và xác thực. Voice Kit lưu và sử dụng chính sách gọi AI. Studio làm trang tài khoản, cấu hình chọn và liên kết nhật ký. | Fixture có hai tài khoản cùng provider, ba provider, cố định/ưu tiên/xoay vòng, account tắt hoặc xác thực lỗi, đồng thời nhiều lượt và mất phản hồi sau dispatch. Trạng thái được ghi về đúng bài và tài khoản. |
| **4. Chốt luồng vận hành** | Studio chỉnh Tổng quan, Tạo nội dung, Cấu hình, Lịch dựng và Xuất bản theo menu mới. Kiểm truyền media qua adapter và đối chiếu cả luồng với Publisher fixture. | Một bài đi từ nguồn đến preview, duyệt, bàn giao và dọn theo receipt. Kiểm với các kit ở hai root dữ liệu độc lập, cùng với dữ liệu cũ, SSE reconnect, capability thiếu ở bản cũ và rollback migration. |

Làm từng đợt với fixture và dữ liệu tạm. Trước khi triển khai dữ liệu thật, diễn tập migration trên bản sao DB và kiểm cả producer lẫn consumer với cùng bộ schema/fixture. Các lựa chọn trong bản thiết kế này gồm mặc định xóa qua Thùng rác, dùng bản nháp để kiểm nội dung mới và ưu tiên Slide cho ca nghiệm thu đầu tiên. [Quy trình SDD](../../../content-studio-ui/docs/07-implementation/03-task-plan.md)

### Ca nghiệm thu UI/UX theo đợt

| Đợt | Ca kiểm trên trình duyệt với fixture |
|---|---|
| **1. Thư viện** | Kiểm ở 375, 768 và 1440 CSS px, thêm mức zoom 200%. Dùng bàn phím từ tìm kiếm đến phân trang, mở tab chi tiết và đóng bằng Escape. Kiểm focus khi mở qua link trực tiếp và sau khi hàng biến mất. Thử lần tải đầu, dữ liệu trống, lọc không có kết quả, lỗi tải, phản hồi tìm kiếm về sai thứ tự và thao tác hàng loạt đúng phạm vi trang. |
| **2. Dựng lại và xóa nội dung** | Đổi giọng và bật/tắt phụ đề trên đúng bản, xem bước dự kiến rồi kiểm tiến độ khi mất/kết nối lại SSE. Kiểm chưa lưu khi đóng, xung đột từ tab khác và preview thiếu media. Trong Thùng rác, kiểm xác nhận xóa, bài bị chặn, kết quả thành công một phần và nút thử lại cho bài lỗi. |
| **3. Tài khoản AI** | Kiểm hai tài khoản cùng provider, xác thực thành công/hết hạn, tài khoản tắt vẫn hiện trong lượt cũ và tài khoản bị chặn có lý do. Dùng bàn phím để đổi thứ tự ưu tiên. Kiểm khi xác thực bị hủy và khi thao tác trả lỗi, giao diện chỉ rõ bước kế tiếp. |
| **4. Chốt luồng vận hành** | Đi từ **Tạo nội dung** đến duyệt và bàn giao bằng bàn phím. Kiểm biểu mẫu giữ dữ liệu khi lỗi, bảng duyệt đúng phiên bản và múi giờ, kết quả hỗn hợp theo đích, tải lại trang và đối soát. Kiểm bằng trình đọc màn hình luồng mở chi tiết, đổi trạng thái tác vụ và đọc lỗi biểu mẫu. |

Ghi ca kiểm, viewport, trạng thái fixture và bằng chứng bàn phím hoặc ảnh chụp vào hồ sơ nghiệm thu của task Studio.

Đối chiếu tĩnh tại các checkout Studio `e0730bb`, Voice Kit `2b71ae8`, Gateway `7879a6d` và Publisher `ba5ef48`.

## Kiểm tra lại UI trên source ngày 2026-12-21

S14–S17 đã có trên `main` của Studio. Bản sửa dùng viền focus màu sáng ở menu nền tối. Chrome đạt ở 375, 768, 1440 CSS px và zoom thật 200%. Cây trợ năng hiển thị đúng tên hộp thoại và tên tab. Nghiệm thu bằng trình đọc màn hình và nghiệm thu trên máy đích vẫn mở. [Kết quả Chrome](../../../content-studio-ui/docs/07-implementation/08-evidence/02-s14-local-acceptance.md)
