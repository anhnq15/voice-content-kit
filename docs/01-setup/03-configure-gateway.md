---
title: Cấu hình gateway cho Voice Content Kit
type: how-to
audience: [dev, ops]
sources:
  - src/config/index.mjs
  - src/adapters/ai.mjs
  - src/app/cli.mjs
last_verified: 2026-12-26
---

# Cấu hình gateway cho Voice Content Kit

## Gateway cùng máy

```sh
tar -xzf ai-cli-wrapper-kit-0.1.0.tar.gz
cd ai-cli-wrapper-kit-0.1.0
./kit.sh setup --workspace /path/to/dedicated/workspace --workspace-id content-generation --provider codex
./kit.sh login codex
./kit.sh doctor
./kit.sh serve
```

Cài CLI Codex trên máy gateway trước bước login hoặc dùng `--install-clis` trong setup. `./kit.sh serve --demo` kiểm tra kết nối ban đầu. Để chạy `generate`, dùng provider và model có thể trả JSON đúng schema của template. Chọn model trên máy gateway qua `providers.codex.model` trong cấu hình wrapper khi cần ghim model. Đưa giá trị từ `./kit.sh caller-key` vào secret store hay biến môi trường của tiến trình gọi CLI.

Từ thư mục dữ liệu khác thư mục cài, chạy `contentkit init --dir ./my-content`. Trong config, đặt `workspaceId: content-generation`, `provider: codex`, `tokenEnv: CONTENT_AI_TOKEN` và dùng `baseUrl: http://127.0.0.1:8893`. Sau đó chạy:

```sh
contentkit doctor --config ./my-content/contentkit.yaml
contentkit generate --config ./my-content/contentkit.yaml \
  --template my-editorial --topic 'Tên miền ví dụ dùng để làm gì?'
```

## Gateway qua TLS

Giữ wrapper ở loopback trên máy gateway. Chạy reverse proxy bên cạnh wrapper, với DNS và chứng thư TLS mà máy video tin cậy. Cấu hình nginx bên dưới thay tiền tố `/gateway/` trước khi chuyển tới wrapper. Giữ dấu gạch cuối trong `proxy_pass` và tắt buffering để CLI nhận SSE từng event. [Tài liệu ngx_http_proxy_module](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)

```nginx
server {
    listen 443 ssl;
    server_name gateway.example.internal;
    ssl_certificate /path/to/fullchain.pem;
    ssl_certificate_key /path/to/key.pem;

    location /gateway/ {
        proxy_pass http://127.0.0.1:8893/;
        proxy_http_version 1.1;
        proxy_buffering off;
        proxy_read_timeout 135s;
    }
}
```

Trên máy video đổi `baseUrl` thành `https://gateway.example.internal/gateway` và đặt `timeoutSeconds: 150` nếu wrapper dùng `[service].timeout_seconds = 120`. Đặt timeout của provider thấp hơn proxy và giới hạn toàn request của CLI. `proxy_read_timeout` đo khoảng im lặng giữa hai lần đọc. Nếu dùng CA nội bộ, cung cấp PEM CA bằng `NODE_EXTRA_CA_CERTS` trước khi khởi động CLI. Giữ bearer key trong cấu hình secret của hai tiến trình, còn file YAML chỉ ghi tên biến. Dữ liệu file đầu vào được đọc trên máy video và gửi dưới dạng nội dung prompt tới workspace trên gateway.

Wrapper dùng `[service].max_parallel` để giới hạn số lần chạy đồng thời. JSON báo hết slot bằng HTTP 429 và timeout provider bằng HTTP 504. SSE báo qua event `error` với code `busy` hoặc `timeout`. CLI chỉ commit plan khi nhận xong response theo giao thức, kể cả khi SSE đã có `run.started`. Sau khi mất phản hồi, kiểm tra manifest và xử lý trạng thái `dispatch_unknown` theo quy trình `resume`.

## Chọn gateway

```yaml
schemaVersion: 1
ai:
  active: wrapper
  profiles:
    wrapper:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: content-generation
      provider: codex
      tokenEnv: CONTENT_AI_TOKEN
      timeoutSeconds: 120
      stream: true
    legacy:
      transport: chat-completions
      baseUrl: http://127.0.0.1:8889/gateway
      model: codex
      tokenEnv: LEGACY_AI_TOKEN
      projectRef: content-generation
generation:
  maxPromptChars: 12000
  repairAttempts: 1
```

Đổi endpoint trong `baseUrl`. Đổi giao thức qua `ai.active`. 2 biến thay cấu hình khi chạy là `CONTENTKIT_AI_BASE_URL` và `CONTENTKIT_AI_PROFILE`. Run giữ profile đã chọn và đọc token theo tên biến khi gửi. Để có Gateway dự phòng, khai báo thứ tự trong `ai.order`. Đặt `ai.strategy: round-robin` nếu muốn đổi profile bắt đầu ở mỗi run mới. [Bảng tra contentkit.yaml](08-config-reference.md#sinh-nội-dung-và-chọn-gateway) ghi các lỗi cho phép chuyển profile. Có thể bật Firecrawl cho URL public bằng `source.firecrawl.tokenEnv`. Bộ đọc dùng HTML hoặc RSS khi Firecrawl gặp lỗi.

## Đọc trang công khai cần JavaScript

`contentkit collect --url` ưu tiên HTML đã có nội dung. Khi HTML mỏng hoặc yêu cầu JavaScript, có thể bật Reader Chromium trên Linux qua file cấu hình.

```yaml
source:
  chromium:
    enabled: true
    browserBin: /opt/contentkit-reader/chrome-linux/chrome
```

Máy chạy cần Bubblewrap tại `/usr/bin/bwrap`, quyền tạo user namespace, và binary Chromium đã cài trong `/usr/lib/` hoặc `/opt/contentkit-reader/`. Đường mặc định là `/usr/lib/chromium/chromium`. Giữ `/opt/contentkit-reader/` chỉ cho bản cài Chromium.

Reader lấy khóa host S03 trước khi mở Chromium. Mỗi lượt có profile tạm trong namespace riêng. Tiến trình Chromium không có đường mạng ra ngoài. Voice Kit chỉ chuyển tiếp yêu cầu GET đã kiểm DNS và địa chỉ đích theo chính sách V03. Trang cần đăng nhập, trang thiếu nội dung sau khi render hoặc môi trường thiếu sandbox tiếp tục qua RSS hoặc `needs_review`. Kiểm trường `reader` và `provenance.attempts` trong snapshot để biết đường đọc đã dùng. Cờ mặc định tắt.

Chạy `node --test tests/v07-chromium-reader.test.mjs` để kiểm fixture. Trên Linux, đặt `V07_LINUX_BROWSER_BIN` thành đường dẫn Chromium đã cài để chạy thêm ca với Chromium và Bubblewrap thật.

## Chọn tài khoản trong một provider

Với Gateway hỗ trợ chọn tài khoản (task G04 của `ai-cli-wrapper`, không có trong bản wrapper `14696b4` của gói phát hành 0.1.0), đặt `accountPolicy` trong profile `ai-cli-wrapper`.

```yaml
accountPolicy:
  strategy: round-robin
  accountIds: [codex-one, codex-two]
```

`fixed` dùng đúng một tài khoản. `priority` chọn theo thứ tự. `round-robin` đổi tài khoản bắt đầu cho các lượt mới. Gateway quản lý profile, xác thực và điều kiện nhận lượt. Voice Kit tiếp tục quyết định failover giữa các profile khi kết quả đã xác nhận.

`contentkit ai-profiles --json` báo khả năng nhận cấu hình của Studio và workspace mặc định khi profile đang hoạt động dùng `ai-cli-wrapper`. Studio gửi lựa chọn theo lượt qua `generate`, `run` hoặc `regenerate-draft`, chẳng hạn `--ai-account-policy '{"provider":"antigravity","workspaceId":"content-generation","model":"gemini-3-flash-preview"}'`. Voice Kit dùng URL và token của kết nối đang hoạt động. Nếu không có `strategy` và `accountIds`, Gateway chọn tài khoản mặc định. Policy cũ có `profileId` vẫn dùng được. Lượt giữ cấu hình đã chọn khi đối soát. `status --json` trả `gatewayAccountId` nếu Gateway đã xác định tài khoản.

Với chính sách theo tài khoản của Studio, `--ai-account-policy` nhận `workspaceId`, `strategy` và `targets`. Mỗi target có `accountId`, `provider` và `model` tùy chọn. Studio gửi đúng một target cho `default` và lượt đã chọn bằng `round-robin`. Với `priority`, Voice Kit thử các target theo thứ tự, chuyển tiếp khi lỗi được xác nhận đủ điều kiện. Mất phản hồi và timeout sau dispatch tiếp tục đối soát attempt cũ. Từng lời gọi gửi `account_id` cho Gateway.

## Workspace nghiên cứu cho phân tích xu hướng

`contentkit trends analyze` cần một workspace riêng trên Gateway, vì agent ở đó được đọc web. Workspace này chỉ chứa skill và gói bằng chứng, không chứa mã nguồn, cấu hình hay bí mật. Gateway phải là bản có chính sách `research` (task G07 của `ai-cli-wrapper`). Các bước dưới đây áp dụng khi Voice Kit và Gateway chạy cùng máy, vì `install-skill` và `collect --research-workspace` ghi thẳng vào thư mục workspace.

1. Trên máy Gateway, tạo thư mục rỗng, ví dụ `./trend-research`.
2. Trong cấu hình TOML của Gateway, khai báo workspace và thêm `research` vào `workspaces` của client gọi nó, rồi khởi động lại Gateway. Chỉ provider `claude` và `codex` tìm được web.

```toml
[service]
timeout_seconds = 900

[workspaces.research]
path = "./trend-research"
allow_research = true
```

3. Cạnh `contentkit.yaml`, tạo `research.yaml`. Hai file ở cùng thư mục nên dùng chung dữ liệu trong `data/`. Đặt `timeout_seconds` của Gateway từ 900 giây trở lên, tối đa 1800, vì một lượt nghiên cứu chạy lâu. `timeoutSeconds` của profile phía Voice Kit phải bằng hoặc lớn hơn giá trị đó, nên để dư vài chục giây. Khi truyền `--ai-account-policy` theo `provider` hoặc `targets`, lệnh lấy `timeoutSeconds` của profile đang hoạt động trong file config.

```yaml
schemaVersion: 1
ai:
  active: research
  profiles:
    research:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: research
      provider: claude
      tokenEnv: CONTENT_AI_TOKEN
      timeoutSeconds: 960
trends:
  research: preferred
  recoveryPollSeconds: 15
```

Một lượt `research` có thể mất phản hồi HTTP trước khi Gateway chạy xong. Khi đó `trends analyze` hỏi lại `GET /v1/attempts/{id}` mỗi `trends.recoveryPollSeconds` giây (mặc định 15) cho tới khi lượt kết thúc hoặc quá `timeoutSeconds` tính từ lúc gửi. Token phải có quyền `attempts:read`. Hết thời hạn mà chưa rõ kết quả thì lệnh trả `reconcile_pending`, và gọi lại cùng `--request-id` không mở lượt mới. Nếu Gateway trả 404 liên tiếp đủ `ai.reconcile.lookupPollAttempts` lần, lệnh dừng hỏi sớm vì Gateway không giữ lượt nào.

4. Chép skill vào workspace, rồi kiểm lại bằng `doctor`.

```sh
contentkit trends install-skill --config ./research.yaml --workspace ./trend-research
contentkit doctor --config ./research.yaml
```

Thêm `--research-workspace ./trend-research` vào `trends analyze` để lệnh kiểm workspace trước khi gọi Gateway. Lệnh đòi file `evidence/<evidenceId>.json` và hai bản skill khớp với Voice Kit, thiếu thì trả `trend_research_workspace_not_ready`.

`install-skill` chép cùng một bản vào `.claude/skills/trend-research/` cho claude và `.agents/skills/trend-research/` cho codex và antigravity, kèm file `.digest`. Sau khi nâng cấp Voice Kit, mục `trend-skill` của `doctor` báo `unavailable` nếu bản trong workspace đã cũ. Vì vậy hãy chạy lại `contentkit trends install-skill` sau mỗi lần nâng cấp Voice Kit.

Mọi profile `ai-cli-wrapper` trong `ai.order` của file này phải trỏ tới workspace nghiên cứu, vì lệnh có thể chuyển dự phòng sang bất kỳ profile nào trong đó. Với `--ai-account-policy`, `workspaceId` trong policy cũng phải là workspace nghiên cứu. Nếu trỏ sang workspace khác, lệnh trả `trend_research_not_allowed` hoặc agent không thấy gói bằng chứng.

Biến `CONTENTKIT_AI_PROFILE=research` cũng chọn được profile này từ `contentkit.yaml`, nhưng khi đó lệnh không chuyển dự phòng sang profile khác.
