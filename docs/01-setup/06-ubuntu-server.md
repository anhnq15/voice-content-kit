---
title: Install Ubuntu Server on bare metal for Voice Content Kit
type: how-to
audience: [dev, ops]
sources:
  - scripts/prepare-ubuntu-server-usb.ps1
  - scripts/setup-contentkit-ubuntu.sh
  - scripts/build-release.sh
last_verified: 2026-12-26
---

# Install Ubuntu Server on bare metal for Voice Content Kit

This procedure is for a PC dedicated to video and the AI gateway. The installation is Ubuntu Server 26.04.1 LTS amd64, booted from USB. The application installer bundle uses two release packages and runs natively on the server. You need Git only if you want to clone or edit the source. You can deploy from prebuilt packages without GitHub or Docker. [Ubuntu Server](https://ubuntu.com/download/server)

## 1. Prepare on Windows

Before you replace Windows, back up the data you want to keep to another drive or another machine. To keep the video project, back up at least `inputs`, `templates`, and `exports` from the project directory. The tool paths in the Windows configuration are replaced with a Linux configuration during setup.

Run the script in PowerShell. By default, the script saves the ISO and Rufus to `%USERPROFILE%\ubuntu-server-install`, checks the ISO's SHA-256 against Canonical, and checks the Rufus signature.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\prepare-ubuntu-server-usb.ps1
```

Plug in an empty USB drive of 8 GB or more. Open `rufus-4.16p.exe`, select the USB drive by name and capacity, then select the `ubuntu-26.04.1-live-server-amd64.iso` file. On a PC that currently boots UEFI, choose `GPT / UEFI`. Click `Start` and choose `ISO Image mode` if Rufus asks. Rufus overwrites the data on the selected USB drive. [Create a USB drive from Windows](https://ubuntu.com/desktop/docs/en/26.04/how-to/create-a-bootable-usb-stick/#on-windows) · [ISO checksums](https://releases.ubuntu.com/resolute/SHA256SUMS) · [Rufus](https://rufus.ie/en/)

## 2. Boot and install the operating system

1. Connect the network cable, attach a monitor and keyboard, then restart. Open the motherboard boot menu with the key listed in its manual, then choose the `UEFI` entry for the USB drive. Orca Remote running on Windows loses its connection when the PC restarts.
2. Choose to install Ubuntu Server. In the Storage section, check the model and capacity of the target drive. Confirm `Use an entire disk` only after you have backed up and rechecked the target drive. This step erases Windows and the data on the selected drive.
3. Create a regular Linux account, such as `video`, and a hostname, such as `voicekit`. Select `Install OpenSSH server` so you can continue the configuration from a Mac. When the installation finishes, remove the USB drive and reboot as the screen instructs. [Ubuntu Server installation tutorial](https://ubuntu.com/server/docs/tutorial/basic-installation/)
4. Log in at the Ubuntu console and run `hostname -I` to get the LAN IP. Open SSH from the Mac with `ssh video@IP_UBUNTU`, replacing the username and IP with the actual values. [OpenSSH on Ubuntu](https://ubuntu.com/server/docs/how-to/security/openssh-server/)

## 3. Install ContentKit and the gateway

The installer bundle is the `contentkit-ubuntu-server.zip` file, which contains the setup script, 2 release packages, and `SHA256SUMS`. The repo does not include this file. On the Mac, [build the 2 release packages](05-install-release.md#two-artifacts) into `./dist`, then create the ZIP from the checkout root. Store the ZIP on another machine before you erase Windows.

```bash
mkdir -p ./dist/ubuntu-server
zip -j ./dist/ubuntu-server/contentkit-ubuntu-server.zip \
  ./scripts/setup-contentkit-ubuntu.sh ./dist/SHA256SUMS \
  ./dist/voice-content-kit-0.1.0.tgz ./dist/ai-cli-wrapper-kit-0.1.0.tar.gz
```

Copy the installer bundle to Ubuntu once SSH works.

```bash
scp ./dist/ubuntu-server/contentkit-ubuntu-server.zip video@IP_UBUNTU:~/
```

On Ubuntu, log in with the regular account and run the following commands. The script uses `sudo` only to install system packages. It checks the checksums; installs Node, uv, FFmpeg, Bubblewrap, headless Chromium, the Python media packages, and the model cache; then prepares the project and the wrapper workspace.

```bash
sudo apt-get update
sudo apt-get install -y unzip
mkdir -p ~/contentkit-ubuntu-server
unzip ~/contentkit-ubuntu-server.zip -d ~/contentkit-ubuntu-server
bash ~/contentkit-ubuntu-server/setup-contentkit-ubuntu.sh ~/contentkit-ubuntu-server
```

```text
~/voice-content-kit/
  env.sh                         PATH, HF_HOME, and Python for each terminal
  install/0.1.0/                 Installed ContentKit
  gateway/
    ai-cli-wrapper-kit-0.1.0/    wrapper.toml, kit.sh, and Codex state
    workspace/                   Dedicated workspace for script generation
  tools/                         Node, uv, Chromium, and Python media
  cache/huggingface/             VieNeu and MOSS models
  projects/video-vi/
    contentkit.yaml              Gateway, browser, voice, and captions
    inputs/                      Input Markdown
    templates/my-editorial/      720×1280, 24 fps template
    data/runs/                   Plans, metadata, scripts, WAV files, and checkpoints
    exports/                     Finished MP4 files
```

## 4. Start the gateway and do the first run

In the first SSH terminal, log in to Codex with a device code, check the setup, and start the wrapper.

```bash
cd ~/voice-content-kit
source ./env.sh
cd gateway/ai-cli-wrapper-kit-0.1.0
bash ./kit.sh login codex
bash ./kit.sh doctor
bash ./kit.sh serve
```

The gateway listens on `127.0.0.1:8893`. The `content-generation` profile with the `codex` provider is already in `contentkit.yaml`. Keep the bearer key in the process's `CONTENT_AI_TOKEN` variable; the Codex login information is in the wrapper's own state. An 8 GB machine starts with one AI request and one video at a time. [Gateway on the same machine](03-configure-gateway.md#gateway-on-the-same-machine) · [Headless Codex login](https://learn.chatgpt.com/docs/auth?surface=cli)

In the second SSH terminal, get the wrapper key, run the sample clip and check the narration, then run the full flow with Markdown.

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

To use your own content, put a Markdown file in `inputs/` and change the path in `--file`. The MP4 is in `projects/video-vi/exports`. Listen to the audio track and record the render time before you commit to long-term operation.

For an existing installation, use the [VieNeu runtime upgrade and rollback runbook](../04-operations/05-upgrade-vieneu.md).
