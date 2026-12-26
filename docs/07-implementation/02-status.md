---
title: Trạng thái triển khai Voice Content Kit
type: reference
audience: [dev]
sources:
  - tests/v01-cli-contract.test.mjs
  - tests/v02-ai-reconcile.test.mjs
  - tests/v03-collect.test.mjs
  - tests/v04-dedup-history.test.mjs
  - tests/v05-render-artifact.test.mjs
  - tests/v06-cleanup.test.mjs
  - tests/v08-github-trending.test.mjs
  - tests/v09-news-collectors.test.mjs
  - tests/v10-html-tour.test.mjs
  - tests/v11-frame-renderer.test.mjs
  - tests/v12-ads-renderer.test.mjs
  - tests/v13-frame-chibi.test.mjs
  - tests/v07-chromium-reader.test.mjs
  - tests/v15-visual-baseline.test.mjs
  - tests/v16-presenter-zone.test.mjs
  - tests/frame-library-media.mjs
  - tests/v14-template-parity.test.mjs
  - tests/ai-routing.test.mjs
  - tests/v19-studio.test.mjs
last_verified: 2026-12-26
---

# Trạng thái triển khai Voice Content Kit

Bảng đầu tóm tắt năng lực. Mục "Nhật ký task" ghi commit, môi trường và bằng chứng của từng task.

| Mốc hoặc năng lực | Trạng thái | Bằng chứng và phạm vi |
|---|---|---|
| M0: baseline | Đã ghi bằng chứng | [Snapshot, contract và fixture](07-milestones/01-m0-baseline.md). |
| M1: nội dung | Đã kiểm core | [Nghiệm thu M1](07-milestones/02-m1-core.md) ghi schema, Gateway và CLI. |
| M2: Slide | Đã kiểm render headless | [Nghiệm thu M2](07-milestones/03-m2-video.md) ghi tiếng Việt, timing và MP4. |
| M3: gói phát hành | Đã thử bản đóng gói | [Nghiệm thu M3](07-milestones/04-m3-release.md) và [OrbStack ARM64](07-milestones/06-ubuntu-arm64-acceptance.md) ghi môi trường kiểm. |
| M4: tích hợp legacy | Đạt ở fixture theo phạm vi đã ghi | [Nghiệm thu M4](07-milestones/05-m4-legacy-integration.md) ghi bridge, export và các mục rollout còn mở. |
| Content Studio V1 | Đã triển khai, nghiệm thu bằng fixture | V01 đến V13 gồm thu thập nguồn, chống trùng, đối soát AI, receipt và cleanup. Còn kiểm chuyển tài khoản AI thật và khôi phục đồng thời file media, profile và DB. [Đặc tả V1](../06-specs/01-voice-kit-v1.md) |
| Chibi cho Slide và HTML Tour | Đã kiểm trong checkout | macOS, 90 bài kiểm thử và cài thử tarball. MP4 dọc có giọng VieNeu, khung nhấn đổi theo lời đọc. [Cách sinh nội dung Slide](../01-setup/04-prepare-media.md#slide-có-chibi) · [Cách sinh nội dung HTML Tour](../01-setup/04-prepare-media.md#html-tour-có-chibi) |
| So hình với Voice UI gốc (V15) | Đã kiểm và merge qua `78a0b2e` | Slide, HTML Tour, `repo-frame` và 28 pack thư viện Frame được so với ảnh mẫu legacy `87f26b2` bằng SSIM, ngưỡng 0,90 mỗi frame. [Kế hoạch và sai khác](05-tasks/02-ui-parity-and-chibi.md) · [Kết quả trên `anhnq-sv`](07-milestones/07-ui-parity-anhnq-sv.md) · [Ảnh mẫu](../02-architecture/05-video-layout.md#ảnh-mẫu-để-so-hình-với-voice-ui-gốc) |
| Vùng presenter của Chibi (V16) | Đã kiểm và merge qua `78a0b2e` | Chibi đứng ở dải đáy y 1536–1920 trên cả bốn renderer, trỏ vào hộp đo được của phần tử, và trang lấn vào dải này bị chặn với `layout_violation`. Pack thư viện chỉ bật Chibi khi khai báo `presenterZone`. [Cách dùng](../02-architecture/05-video-layout.md#vùng-presenter-của-chibi) |
| Chibi cho Frame | Đã kiểm trong checkout và tarball | macOS, 108 bài kiểm thử và smoke tarball (`113 files`). Hỗ trợ mẫu 3 nhịp và A/B 3 pose đồng bộ theo cue lời đọc. [Cách sinh nội dung Frame có chibi](../01-setup/04-prepare-media.md#frame-có-chibi) |

Khi cập nhật trạng thái, dẫn tới ca nghiệm thu, môi trường chạy và merge SHA tương ứng.

## Nhật ký task

| `taskId` | Trạng thái | Spec SHA | Merge SHA | Môi trường kiểm | Bằng chứng |
|---|---|---|---|---|---|
| [`V01`](06-archive/01-V01.md) | đã nghiệm thu | `2d53471` | `5bda30e` | macOS, Node v25.9.0 (`npm test`) | 40/40 pass (`V01-A01`–`V01-A04` + hồi quy), [tests/v01-cli-contract.test.mjs](../../tests/v01-cli-contract.test.mjs) |
| [`V02`](06-archive/02-V02.md) | đã nghiệm thu | `2d53471` | `f45b55b` | macOS, Node v25.9.0 (`npm test`) | 52/52 pass (`V02-A01`–`V02-A05` / `VCK-A03` + hồi quy), [tests/v02-ai-reconcile.test.mjs](../../tests/v02-ai-reconcile.test.mjs) |
| [`V03`](06-archive/03-V03.md) | đã nghiệm thu | `2d53471` | `0d48188` | macOS, Node v25.9.0 (`npm test`) | 46/46 pass (`V03-A01`–`V03-A05` / `VCK-A01` HTTP/RSS), [tests/v03-collect.test.mjs](../../tests/v03-collect.test.mjs) |
| [`V04`](06-archive/04-V04.md) | đã nghiệm thu | `2d53471` | `f082f73` | macOS, Node v25.9.0 (`npm test`) | 60/60 pass (`V04-A01`–`V04-A05` / `VCK-A02` + hồi quy), [tests/v04-dedup-history.test.mjs](../../tests/v04-dedup-history.test.mjs) |
| [`V05`](06-archive/05-V05.md) | đã nghiệm thu | `2d53471` | `eaf04f7` | macOS, Node v25.9.0 (`npm test`, Remotion + `ffmpeg`/`ffprobe` + `flock`) | 77/77 pass (`V05-A01`–`V05-A05` / `VCK-A04` + hồi quy), [tests/v05-render-artifact.test.mjs](../../tests/v05-render-artifact.test.mjs) |
| [`V06`](06-archive/06-V06.md) | đã nghiệm thu | `2d53471` | `6c61ec5` | macOS, Node v25.9.0 (`npm test`) | 83/83 pass (`V06-A01`–`V06-A05` / `VCK-A05` + hồi quy), [tests/v06-cleanup.test.mjs](../../tests/v06-cleanup.test.mjs) |
| [`V08`](06-archive/07-V08.md) | đã nghiệm thu | `2d53471` | `7fedddc` | macOS, Node v25.9.0 (`npm test`) | 65/65 pass (`V08-A01`–`V08-A04` + hồi quy), [tests/v08-github-trending.test.mjs](../../tests/v08-github-trending.test.mjs) |
| [`V09`](06-archive/08-V09.md) | đã nghiệm thu | `2d53471` | `4c79cb1` | macOS, Node v25.9.0 (`npm test`) | 71/71 pass (`V09-A01`–`V09-A04` + hồi quy), [tests/v09-news-collectors.test.mjs](../../tests/v09-news-collectors.test.mjs) |
| [`V10`](06-archive/09-V10.md) | đã nghiệm thu | `2d53471` | `6e66b94` | macOS, `npm test` và `npm run test:pack`, review độc lập APPROVE | 86/86 pass. `V10-A01`–`V10-A04` kiểm camera legacy `87f26b2`, media offline, asset thiếu và hủy/resume với Chromium thật. Tarball chỉ đọc bundle được cả Slide và Tour. [Ca nghiệm thu](../../tests/v10-html-tour.test.mjs) · [Hướng dẫn Tour](../01-setup/04-prepare-media.md#render-html-tour-từ-snapshot) |
| [`V12`](06-archive/11-V12.md) | đã nghiệm thu | `2d53471` | `407f877` | macOS, Node v25.9.0, `npm test` và `npm run test:pack`, review độc lập APPROVE | 95/95 pass và smoke tarball đạt. `V12-A01`–`V12-A04` kiểm render Ads offline, profile `ads-default`, bố cục, preflight và hủy/resume. [Ca nghiệm thu](../../tests/v12-ads-renderer.test.mjs) · [Hướng dẫn Ads](../01-setup/04-prepare-media.md#render-ads-và-profile-ads-default) |
| [`V11`](06-archive/12-V11.md) | đã nghiệm thu | `2d53471` | `31fd60f` | macOS, Node v25.9.0, `npm test` và `npm run test:pack`, review độc lập APPROVE | 102/102 pass và smoke tarball đạt (`voice-content-kit-0.1.0.tgz`, 107 files). `V11-A01`–`V11-A04` kiểm render Frame offline, phụ thuộc pack, ưu tiên asset theo `assetsDir`, trộn BGM/SFX, ghép outro khớp frame và hủy/resume. [Ca nghiệm thu](../../tests/v11-frame-renderer.test.mjs) · [Hướng dẫn Frame](../01-setup/04-prepare-media.md) |
| [`V13`](06-archive/13-V13.md) | đã nghiệm thu | `2d53471` | `d4dc1ec` | macOS, Node v25.9.0, `npm test` và `npm run test:pack`, review độc lập APPROVE | 108/108 pass và smoke tarball đạt (`voice-content-kit-0.1.0.tgz`, 113 files). `V13-A01`–`V13-A05` kiểm sinh nội dung và render Frame có chibi 3 nhịp/A-B 3 pose, đồng bộ pose/highlight <= 1 frame, preflight, đổi riêng palette và hồi quy Slide/HTML Tour/Frame thường. [Ca nghiệm thu](../../tests/v13-frame-chibi.test.mjs) · [Hướng dẫn Frame có chibi](../01-setup/04-prepare-media.md#frame-có-chibi) |
| [`V07`](06-archive/14-V07.md) | đã nghiệm thu trên môi trường thử | `ef7ac5c` | `c7a7a66` | macOS, Node v25.9.0 và Ubuntu 24.04 ARM64 thử nghiệm, Node v24.18.1 | 115 pass, một ca Linux skip trên macOS. Ubuntu chạy đủ 8/8 ca V07 với Chromium và Bubblewrap, gồm khóa S03, giới hạn trước DNS, fallback RSS và giữ nội dung Unicode. [Ca nghiệm thu](../../tests/v07-chromium-reader.test.mjs) · [Cấu hình Reader](../01-setup/03-configure-gateway.md#đọc-trang-công-khai-cần-javascript) |
| `V15` so hình với legacy | đã kiểm và merge | `df8367c` | `78a0b2e` | macOS, Node v25.9.0, Chrome 159; `anhnq-sv` Ubuntu 26.04.1, Node v24.24.0, Chrome for Testing 160 | macOS: Slide 8/8 frame đạt (thấp nhất 0,9246), Tour 9/9 frame đạt ngoài 3 frame `knownDifference` (thấp nhất 0,9509), `repo-frame` 8/8 (thấp nhất 0,9003), thư viện 28/28 pack (trung bình 0,9592). `anhnq-sv`: kết quả và hai lỗi đã sửa ghi ở [biên bản nghiệm thu](07-milestones/07-ui-parity-anhnq-sv.md). [tests/v15-visual-baseline.test.mjs](../../tests/v15-visual-baseline.test.mjs) |
| `V16` vùng presenter | đã kiểm và merge | `df8367c` | `78a0b2e` | macOS, Node v25.9.0; `anhnq-sv` cho `tests/v16-presenter-zone.test.mjs` và `tests/v13-frame-chibi.test.mjs` | `npm test` 185 đạt, 1 ca Linux bỏ qua; `npm run test:frame-library` 48 đạt; `npm run test:pack` đạt (842 file). Ca biên Task 5.2: đích bị ẩn, chưa hiện hoặc ngoài khung thì Chibi đứng `neutral` trên Slide, Tour và Frame; pack thư viện có chữ dưới ảnh nhân vật dừng render với `layout_violation`. [tests/v16-presenter-zone.test.mjs](../../tests/v16-presenter-zone.test.mjs) |
| `V17` phiên bản Studio | đã kiểm bằng fixture và merge | `dc57772` | `1e298ba` | macOS, Node 25, gateway và VieNeu fixture | Ca V17 đọc và tạo bản nháp con, chuẩn bị và phát WAV theo hash, tái dùng WAV khi tắt phụ đề, và xóa tiếp bản nháp sau gián đoạn. [Đặc tả và phạm vi](05-tasks/03-V17.md) |
| `V18` định tuyến tài khoản AI | đã merge và kiểm local | `1c7745a` | `1e298ba` | macOS, Node v25.9.0 | Hồi quy tại `7ab4eca` đạt 195 ca, bỏ qua ca Chromium chỉ chạy trên Linux. [Đặc tả](05-tasks/04-V18.md) |
| `V18-A04` cấu hình AI từ Studio | đã merge, kiểm fixture local | `574c082` (baseline) | `02b39a5` | macOS, Node v25.9.0 | `npm test` đạt 195 ca, bỏ qua một ca Chromium chỉ chạy trên Linux. Kiểm riêng các thay đổi cuối bằng 12/12 ca định tuyến và hợp đồng CLI, gồm sinh lại bản nháp và replay. Chờ kiểm với provider thật trên bản phát hành đồng bộ. [Hướng dẫn Gateway](../01-setup/03-configure-gateway.md#chọn-tài-khoản-trong-một-provider) |
| `V18-A05` định tuyến danh sách tài khoản | đã merge, kiểm fixture local | `02b39a5` (baseline) | `d1705d7` | macOS, test định tuyến và hợp đồng CLI | 13/13 đạt, gồm dự phòng qua hai tài khoản cùng provider và một provider khác. Chờ nghiệm thu tài khoản thật. [Đặc tả V18](05-tasks/04-V18.md) |
| [Slide: kiểu nội dung hỗn hợp và bố cục mở đầu](05-tasks/01-video-template-parity.md#bổ-sung-ngày-2026-12-20-hai-lựa-chọn-slide-còn-thiếu) | đã kiểm | `78a0b2e` | commit trên `main` ngày 2026-12-20, cùng commit với dòng này; Studio commit trên `main` của `content-studio-ui` | macOS, Node v25.9.0, Chrome 159; Studio kiểm bằng Playwright Chromium | `video-settings/v1` có `mixedProfile`, prompt Hỗn hợp A nhận chỉ dẫn của bản gốc, run Slide mới luân phiên `hero` `repo-card` → `big-stat` → `terminal`. Ba MP4 360×640 cho ba frame mở đầu khác nhau. Voice Kit `npm test` 189 đạt, 1 ca Linux bỏ qua; `npm run test:pack` đạt. Studio `npm test` 91/91, trình duyệt hiện ô chỉ với Slide Hỗn hợp A và gửi `videoSettings.mixedProfile`. [tests/v14-template-parity.test.mjs](../../tests/v14-template-parity.test.mjs) |

## V19 · Tích hợp Studio ngày 22/12/2026

[Kiểm profile, xem trước nguồn và nghiên cứu tức thời](05-tasks/05-V19.md) đã merge ở `fd43bbf` trên nền `d1705d7`. Test kiểm chọn đúng bài RSS, thay đổi digest, chặn redirect nội bộ, revision và replay. Studio đã kiểm CLI thật với nghiên cứu, địa chỉ bị chặn và profile thiếu điều kiện.

**Đối chiếu V19 ngày 22/12/2026.** Gói studio-9ce13bd-fd43bbf-20261222T132535 trên anhnq-sv ghim fd43bbf. Studio báo cấu hình giọng và quyền chạy AI sẵn sàng. Đã khôi phục thử DB lịch sử schema 1 ở vùng tách biệt, checksum khớp. Khi status theo requestId trả not_found, Studio giữ job chờ đối soát. Còn kiểm chuyển tài khoản AI thật và khôi phục đồng thời file media, profile và DB.

Bộ npm test local đạt 203/204, bỏ qua một ca Chromium Linux. Chạy riêng tests/v07-chromium-reader.test.mjs trên bản sao fd43bbf tại anhnq-sv đạt 8/8, gồm ca sandbox bị bỏ qua trên macOS. Đã đo bốn lượt Slide 720×1280 ở 24 fps với VieNeu, xem biên bản S07 của Studio.

## Tài liệu ngày 26/12/2026

Docs đã được đối chiếu với code tại `eab50bb`. Đợt này thêm [vận hành](../04-operations/00-README.md), [bảng tra `contentkit.yaml`](../01-setup/08-config-reference.md) và [`tests/docs-reference.test.mjs`](../../tests/docs-reference.test.mjs). Trên macOS, Node v25.9.0, `npm test` đạt 207 ca và bỏ qua 1 ca, `npm run test:pack` đạt với gói 845 file. 2 điểm về code còn mở:

- Khoá máy dựng chưa hỗ trợ Windows, nên Windows chỉ sinh được nội dung.
- `scripts/build-release.sh` chỉ nhận wrapper `14696b4`. Chưa nghiệm thu bản wrapper mới cho gói phát hành 0.1.0.

## Phân tích xu hướng sau merge

`V20`, `V21` và `V22` đã merge local vào `main` ngày 26/12/2026 ở `ce323e1`, chưa push, chưa triển khai lên máy đích (nhánh `sdd/V22` tại `0e3e25d`). Bộ test đầy đủ trên macOS có 303 ca đạt, 0 lỗi, 1 bỏ qua (`V07 Linux Chromium`, chỉ chạy trên Linux). Các mục V20 đến V22 dưới đây ghi số liệu tại thời điểm làm từng task.

## V20 · Gom tín hiệu xu hướng ngày 26/12/2026

[Lệnh `trends collect` và 7 adapter](05-tasks/06-V20.md) đã làm trên nhánh `sdd/V20` ở commit `9344992`. Trên macOS, Node v25.9.0, `node --test` cho `tests/trends-collect.test.mjs`, `tests/docs-reference.test.mjs`, `tests/v01-cli-contract.test.mjs`, `tests/v03-collect.test.mjs` và `tests/v09-news-collectors.test.mjs` đạt 37/37. Bộ `npm test` đầy đủ chưa chạy. Mọi phép thử dùng fixture, nên còn phải chạy với nguồn thật và một API key YouTube. Sau lượt sửa theo review, `tests/trends-collect.test.mjs` đạt 24/24.

## V21 · Skill trend-research và phân tích xu hướng ngày 26/12/2026

[Lệnh `trends analyze`, `show`, `list`, `install-skill`](05-tasks/07-V21.md) đã làm trên nhánh `sdd/V21` ở commit `e1d07f4`. Trên macOS, Node v25.9.0, `tests/trends-analyze.test.mjs` đạt 28/28 với Gateway giả. Sau lượt sửa theo review ở commit `ddcbfa4`, file test này đạt 38/38. Lượt sửa thứ hai ở commit `f383ac7` giữ nguyên quy tắc đối soát của `generate`. Bộ `npm test` đầy đủ chưa chạy. Chưa chạy với Gateway và provider thật, nên chưa biết `claude` và `codex` có chấp nhận `output_schema` hay không, và chưa biết một lượt nghiên cứu mất bao lâu.

## V22 · Xếp hạng theo xu hướng ngày 26/12/2026

[`sortOrder: trend_score`, `--only-new` cho collector tin tức và `run --trend-topic`](05-tasks/08-V22.md) đã làm trên nhánh `sdd/V22` ở commit `d56e036`. Trên macOS, Node v25.9.0, `tests/trends-ranking.test.mjs` đạt 21/21 với feed và Gateway giả. Bộ `npm test` đầy đủ chưa chạy. Chưa chạy với feed thật, báo cáo do agent thật sinh và một lượt dựng video thật có `--trend-topic`.

## Lượt sửa sau review tổng phân tích xu hướng ngày 26/12/2026

Trên nhánh `sdd/V22`: `trends analyze` hỏi lại lượt `research` bị mất phản hồi theo `trends.recoveryPollSeconds`, trả `reconcile_pending` khi chưa rõ kết quả, có thêm `--research-workspace`, cắt văn bản quá dài của agent và bỏ qua file báo cáo hỏng. Skill `trend-research` đổi nội dung, nên workspace đã cài cần chạy lại `trends install-skill`. Kiểm bằng Gateway giả, chưa chạy với Gateway và provider thật.

## Chưa kiểm chứng với hệ thống thật

Mọi kiểm thử ngày 26/12/2026 chạy trên macOS với fixture và bản giả của repo kia.

- Chưa gọi nguồn thật: Google Trends, gợi ý tìm kiếm, YouTube, Hacker News.
- Chưa chạy `trends analyze` với Gateway và provider thật.
- `output_schema` rút gọn chưa thử với `claude` và `codex` thật.
