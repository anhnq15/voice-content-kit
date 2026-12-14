---
title: Cấu hình gateway cho Voice Content Kit
type: how-to
audience: [dev, ops]
sources:
  - src/config/index.mjs
  - src/adapters/ai.mjs
  - src/app/cli.mjs
last_verified: 2026-12-13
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

Đổi endpoint trong `baseUrl`. Đổi giao thức qua `ai.active`. Hai override hạ tầng là `CONTENTKIT_AI_BASE_URL` và `CONTENTKIT_AI_PROFILE`. Run giữ profile đã chọn và đọc token theo tên biến khi gửi. Có thể bật Firecrawl cho URL public bằng `source.firecrawl.tokenEnv`. Bộ đọc dùng HTML hoặc RSS khi Firecrawl gặp lỗi.
