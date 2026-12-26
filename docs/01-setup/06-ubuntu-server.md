---
title: Cài Ubuntu Server trực tiếp cho Voice Content Kit
type: how-to
audience: [dev, ops]
sources:
  - scripts/prepare-ubuntu-server-usb.ps1
  - scripts/setup-contentkit-ubuntu.sh
  - scripts/build-release.sh
last_verified: 2026-12-26
---

# Cài Ubuntu Server trực tiếp cho Voice Content Kit

Quy trình dành cho PC chạy riêng video và AI gateway. Bản cài là Ubuntu Server 26.04.1 LTS amd64, boot từ USB. Bộ cài ứng dụng dùng hai gói phát hành và chạy native trên server. Cần Git nếu muốn clone hoặc sửa source. Có thể triển khai từ gói có sẵn mà không cần GitHub hay Docker. [Ubuntu Server](https://ubuntu.com/download/server)

## 1. Chuẩn bị trên Windows

Sao lưu dữ liệu cần giữ sang ổ khác hoặc máy khác trước khi thay Windows. Để giữ project video, sao lưu ít nhất `inputs`, `templates` và `exports` từ thư mục project. Đường dẫn công cụ trong cấu hình Windows sẽ được thay bằng cấu hình Linux khi cài.

Chạy script trong PowerShell. Mặc định script lưu ISO và Rufus vào `%USERPROFILE%\ubuntu-server-install`, kiểm tra SHA-256 của ISO theo Canonical và chữ ký của Rufus.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\prepare-ubuntu-server-usb.ps1
```

Cắm USB trống từ 8 GB. Mở `rufus-4.16p.exe`, chọn USB theo tên và dung lượng, rồi chọn file `ubuntu-26.04.1-live-server-amd64.iso`. Với PC đang boot UEFI, chọn `GPT / UEFI`. Bấm `Start` và chọn `ISO Image mode` nếu Rufus hỏi. Rufus sẽ ghi đè dữ liệu trên USB đã chọn. [Tạo USB từ Windows](https://ubuntu.com/desktop/docs/en/26.04/how-to/create-a-bootable-usb-stick/#on-windows) · [Checksum ISO](https://releases.ubuntu.com/resolute/SHA256SUMS) · [Rufus](https://rufus.ie/en/)

## 2. Boot và cài hệ điều hành

1. Cắm dây mạng, gắn màn hình và bàn phím, rồi khởi động lại. Mở menu boot của bo mạch bằng phím ghi trong sổ tay, rồi chọn mục `UEFI` của USB. Orca Remote đang chạy trên Windows sẽ mất kết nối khi PC khởi động lại.
2. Chọn cài Ubuntu Server. Trong phần Storage, đối chiếu model và dung lượng của ổ đích. Chỉ xác nhận `Use an entire disk` sau khi đã sao lưu và kiểm tra lại ổ đích. Bước này xóa Windows và dữ liệu trên ổ đã chọn.
3. Tạo tài khoản Linux thường, chẳng hạn `video`, và hostname, chẳng hạn `voicekit`. Chọn `Install OpenSSH server` để tiếp tục cấu hình từ Mac. Sau khi cài xong, rút USB và reboot theo hướng dẫn trên màn hình. [Quy trình cài Ubuntu Server](https://ubuntu.com/server/docs/tutorial/basic-installation/)
4. Đăng nhập tại màn hình Ubuntu và chạy `hostname -I` để lấy IP LAN. Mở SSH từ Mac bằng `ssh video@IP_UBUNTU`, thay tên người dùng và IP theo kết quả thực tế. [OpenSSH trên Ubuntu](https://ubuntu.com/server/docs/how-to/security/openssh-server/)

## 3. Cài ContentKit và gateway

Bộ cài là file `contentkit-ubuntu-server.zip`, gồm script cài, 2 gói phát hành và `SHA256SUMS`. Repo không kèm file này. Trên Mac, [build 2 gói phát hành](05-install-release.md#hai-artifact) vào `./dist`, rồi tạo ZIP từ root checkout. Lưu ZIP ở máy khác trước khi xóa Windows.

```bash
mkdir -p ./dist/ubuntu-server
zip -j ./dist/ubuntu-server/contentkit-ubuntu-server.zip \
  ./scripts/setup-contentkit-ubuntu.sh ./dist/SHA256SUMS \
  ./dist/voice-content-kit-0.1.0.tgz ./dist/ai-cli-wrapper-kit-0.1.0.tar.gz
```

Chép bộ cài sang Ubuntu sau khi SSH đã hoạt động.

```bash
scp ./dist/ubuntu-server/contentkit-ubuntu-server.zip video@IP_UBUNTU:~/
```

Trong Ubuntu, đăng nhập bằng tài khoản thường và chạy các lệnh sau. Script chỉ dùng `sudo` khi cài gói hệ thống. Nó kiểm tra checksum, cài Node, uv, FFmpeg, Bubblewrap, Chromium headless, Python media và cache model, rồi chuẩn bị project và workspace của wrapper.

```bash
sudo apt-get update
sudo apt-get install -y unzip
mkdir -p ~/contentkit-ubuntu-server
unzip ~/contentkit-ubuntu-server.zip -d ~/contentkit-ubuntu-server
bash ~/contentkit-ubuntu-server/setup-contentkit-ubuntu.sh ~/contentkit-ubuntu-server
```

```text
~/voice-content-kit/
  env.sh                         PATH, HF_HOME và Python cho từng terminal
  install/0.1.0/                 ContentKit đã cài
  gateway/
    ai-cli-wrapper-kit-0.1.0/    wrapper.toml, kit.sh và state của Codex
    workspace/                   Workspace riêng cho việc sinh kịch bản
  tools/                         Node, uv, Chromium và Python media
  cache/huggingface/             Model VieNeu và MOSS
  projects/video-vi/
    contentkit.yaml              Gateway, browser, giọng và phụ đề
    inputs/                      Markdown đầu vào
    templates/my-editorial/      Template 720×1280, 24 fps
    data/runs/                   Plan, metadata, kịch bản, WAV và checkpoint
    exports/                     MP4 hoàn chỉnh
```

## 4. Bật gateway và chạy lần đầu

Trong terminal SSH thứ nhất, đăng nhập Codex bằng mã thiết bị, kiểm tra và khởi động wrapper.

```bash
cd ~/voice-content-kit
source ./env.sh
cd gateway/ai-cli-wrapper-kit-0.1.0
bash ./kit.sh login codex
bash ./kit.sh doctor
bash ./kit.sh serve
```

Gateway nghe ở `127.0.0.1:8893`. Profile `content-generation` với provider `codex` đã có trong `contentkit.yaml`. Giữ bearer key trong biến `CONTENT_AI_TOKEN` của tiến trình; thông tin đăng nhập Codex nằm trong state riêng của wrapper. Máy 8 GB bắt đầu với một yêu cầu AI và một video tại một thời điểm. [Gateway cùng máy](03-configure-gateway.md#gateway-cùng-máy) · [Đăng nhập Codex headless](https://learn.chatgpt.com/docs/auth?surface=cli)

Trong terminal SSH thứ hai, lấy key của wrapper, chạy clip mẫu và kiểm tra lời đọc, rồi chạy full flow với Markdown.

```bash
cd ~/voice-content-kit
source ./env.sh
project="$PWD/projects/video-vi"
export CONTENT_AI_TOKEN="$(bash "$PWD/gateway/ai-cli-wrapper-kit-0.1.0/kit.sh" caller-key)"

contentkit doctor --config "$project/contentkit.yaml"
time contentkit render --config "$project/contentkit.yaml" \
  --template my-editorial --plan "$project/templates/my-editorial/examples/plan.json"

cat > "$project/inputs/la-cay.md" <<'EOF'
Lá cây có màu xanh vì chứa chất diệp lục. Diệp lục hấp thụ mạnh ánh sáng đỏ và xanh lam để quang hợp, còn ánh sáng xanh lục bị phản xạ nhiều hơn. Vào mùa thu, diệp lục ở nhiều loài cây phân hủy, nên các sắc tố vàng và cam hiện ra.
EOF
time contentkit run --config "$project/contentkit.yaml" \
  --template my-editorial --file "$project/inputs/la-cay.md"
```

Để dùng nội dung của bạn, đặt file Markdown trong `inputs/` rồi đổi đường dẫn ở `--file`. MP4 nằm trong `projects/video-vi/exports`. Nghe track tiếng và ghi lại thời gian dựng trước khi chốt chạy lâu dài.
