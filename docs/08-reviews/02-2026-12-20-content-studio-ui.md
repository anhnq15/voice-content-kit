---
title: Content Studio review and rework plan
type: reference
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/config/index.mjs
  - src/pipeline/video.mjs
last_verified: 2026-12-20
---

# Content Studio review and rework plan

Replace **Video & duyệt** (Video & approval) with **Thư viện nội dung** (Content library). The operator finds and manages posts in a table, and opens a modal to view the script, listen to the voice-over, watch the video, and act on each version. Add an **AI** menu item to connect accounts, check authentication, and choose how accounts are used. Prioritize the library and the rebuild actions because they are the daily working path.

## Verified current state

| Area | Current state and problem |
|---|---|
| Trend videos, 2026-12-30 | Studio can send a fixed editorial focus to the script prompt. Verified locally with the V22 fixture. Live validation pending. |
| GitHub Trending | Local check passed on 2026-12-27. Collection uses the same uploaded Chibi hash as rendering. Live check pending. |
| Video & duyệt | The screen loads all runs and artifacts through a snapshot, then builds cards from newest to oldest. The list API only filters by execution state and schedule. It lacks title search, time filters, pagination, and a single entry representing the versions of the same post. [List](../../../content-studio-ui/src/ui/app.js#L1068) · [Snapshot](../../../content-studio-ui/src/services/studio-service.mjs#L1851) · [API](../../../content-studio-ui/src/server/app.mjs#L827) |
| Content cleanup | **Xóa video** (Delete video) cleans up the MP4 and media of a run. Studio keeps the run with a deleted state, so the list keeps growing. A separate action is needed to move a post to the trash and delete the post's content data when eligible. [Delete video](../../../content-studio-ui/src/services/studio-service.mjs#L1567) · [Cleanup policy](../06-specs/02-cleanup-policy.md) |
| Editing and rebuilding | The new-post form already has voice, speed, and caption mode. **Render lại từ checkpoint** (Re-render from checkpoint) accepts a voice and reference audio, while caption mode comes from the old run. Voice Kit already has `generate`, `render`, and separate checkpoint keys for voice-over, captions, and video. Each action needs to be brought onto the same screen and show that action's output version. [Form](../../../content-studio-ui/src/ui/index.html#L71) · [Rebuild](../../../content-studio-ui/src/services/studio-service.mjs#L440) · [Checkpoint](../../src/pipeline/video.mjs#L144) |
| Approval | The system already ties approval to the exact artifact and set of posting accounts. The UI uses the label **Phê duyệt tập đích** (Approve target set) and puts it next to the **Bàn giao Publisher** (Hand off to Publisher) button, so users can hardly tell what each button does. Show the video version, account, posting time, and state of each target before handoff. [Current approval section](../../../content-studio-ui/src/ui/app.js#L1308) · [Approval check at handoff](../../../content-studio-ui/src/services/studio-service.mjs#L897) |
| AI | **Token quan sát** (Observer token) only reads the catalog, history, and statistics. The address is set by server configuration, and the **Kết nối sinh nội dung** (Content generation connection) block only displays configuration. The Gateway currently accepts one configuration for each name `codex`, `antigravity`, `claude`. Voice Kit can prioritize or rotate **AI profiles** through YAML. Multiple accounts for the same provider need to be managed in the Gateway, plus a policy screen in the corresponding owner. [Studio settings](../../../content-studio-ui/src/services/gateway-settings.mjs#L47) · [Gateway config](https://github.com/anhnq15/ai-cli-wrapper/blob/7879a6d/src/ai_cli_wrapper/config.py#L121) · [Voice Kit routing](../../src/config/index.mjs#L93) |

## Menu after the rework

| Menu | Screen and actions |
|---|---|
| **Tổng quan** (Overview) | Running, pending approval, errors, and pending reconciliation. Each figure opens a filtered list. Shows the next render and posting times, Gateway status, render host, and disk usage. |
| **Tạo nội dung** (Create content) | Choose a saved source, URL, text, file, or a supported research source. Choose type and template, then **Tạo bản nháp** (Create draft) or **Tạo và dựng video** (Create and render video). Voice, Chibi, and captions have visible defaults. Audio parameters, size, and FPS are in an expandable section. |
| **Thư viện** (Library) | Search table, pagination, runs in progress, archive, and trash. Each row opens a modal with script, voice and captions, video, publishing, and history. |
| **Lịch dựng** (Render schedule) | List of schedules by source and template. Create, edit, pause, run now, view time zone, next run, and latest result. Clicking a result opens the right post in the library. |
| **Xuất bản** (Publishing) | Tabs **Chờ duyệt** (Pending approval), **Lịch đăng** (Posting schedule), and **Tài khoản đăng** (Posting accounts). Filter by platform, account, date, and state. View the approved version, posting time, and errors for each target. Schedule edits and reconciliation go through Publisher. |
| **AI** | Tabs **Tài khoản AI** (AI accounts), **Cách chọn tài khoản** (Account selection), and **Nhật ký AI** (AI log). Manage Codex, Antigravity, Claude, the selection order, and authentication check results. The log is searchable by date, provider, account used, post, and error code. |
| **Cấu hình** (Settings) | Saved sources and shared resources, including templates, reference voices, Chibi, and music. Plus post creation defaults, time zone, connections between kits, and version information. Manage resources here; pick resources directly in the create form and the modal. |

## Library and modal

**One row is one post**, even when the post has several scripts, voice synthesis runs, and MP4 versions. A post has a fixed code. History links versions by ID and parent-child relations. When importing old data, merge only runs whose lineage can be confirmed. Other runs stay as independent posts, even when they share a URL.

```text
Thư viện nội dung                                      [ + Tạo nội dung ]
[ Tìm tiêu đề, repo, URL, mã… ] [ Từ ngày ] [ Đến ngày ] [ Bộ lọc ]
Tất cả      Chờ duyệt      Đang xử lý      Lưu trữ      Thùng rác

☐  Tiêu đề / nguồn       Kiểu       Cập nhật       Trạng thái    ⋯
☐  google/GNM            Slide      20/12 14:30    Chờ duyệt     ⋯

Đã chọn 1 bài                                        [ Đưa vào thùng rác ]
```

The mockup shows the Vietnamese UI labels: Content library, Create content; search by title, repo, URL, or code, From date, To date, Filters; All, Pending approval, Processing, Archive, Trash; Title / source, Type, Updated, State; 1 post selected, Move to trash.

- Search by title, repo name, URL, and code. Filter by creation or update date, state, type/template, source/schedule, and posting target when available. Filtering runs on the server in the display time zone, with the most recently updated first by default. Pagination has a stable order. The URL keeps the filters, page, and open post so you can return to the same place.
- Clicking a title or **Xem chi tiết** (View details) opens the modal. The modal can be opened by link, supports the keyboard, and is full screen on phones. Progress updates for the run the user is viewing. Closing the modal returns to the selected row. The **⋯** button has actions based on state, with a reason if the post is blocked.

| Modal tab | Content and actions |
|---|---|
| **Tổng quan** (Overview) | Current video, origin, and progress. Jump straight to the error at the relevant step or pick a previous version to view. |
| **Kịch bản** (Script) | View the captured source, title, narration per scene, and metadata. **Sửa và lưu bản nháp** (Edit and save draft) or **Tạo lại nội dung** (Regenerate content), using the old source by default. There is an option to fetch the source again when the operator explicitly asks. |
| **Giọng & phụ đề** (Voice & captions) | Listen to the current voice sample, change the profile/reference audio, speed, and pauses. **Tạo lại giọng** (Regenerate voice) can request a new synthesis with the same profile. **Tạo giọng và dựng lại** (Generate voice and rebuild) runs both steps in one action. Choose captions **Bật / Tắt** (On / Off), and choose segment or Whisper timing when the kit reports support. |
| **Video** | Watch the MP4, download it, pick another version, change supported parameters, and **Dựng lại video** (Rebuild video). The button shows which step will rerun. The new version replaces the current one only after it is exported successfully and passes the artifact check. |
| **Xuất bản** (Publishing) | Edit posting metadata according to permissions, choose accounts and the planned time. **Duyệt bản này** (Approve this version) confirms the exact version and the exact selected accounts. **Bàn giao để đăng** (Hand off for posting) sends the request to Publisher. Shows the confirmation time and the state of each target. |
| **Lịch sử** (History) | Scripts, voice-overs, configurations, and video versions over time. Shows who acted, which version was approved, which schedule was handed off, and reconciliation codes when needed. |

| Action | Processing scope |
|---|---|
| **Tạo lại nội dung** | Generates a draft from the selected snapshot. The user reviews it and chooses to render. A new draft keeps a link to the post and the previous version. |
| **Tạo lại giọng** | Uses the saved script, creates WAV for the selected voice configuration, and updates timing. Enabled captions are rebuilt from the new WAV. The render button publishes the corresponding MP4. |
| **Đổi phụ đề** (Change captions) | Saves the new mode and rebuilds the video. Voice Kit reuses the WAV when the narration and voice parameters match. Off removes the caption layer; on uses a matching checkpoint or creates new cues. |
| **Dựng lại video** | Uses the script, voice-over, and cues that are still valid. Keeps the current configuration and applies the selected changes. |

A draft can exist alongside an approved video version. Changing the video or posting metadata creates an export that needs approval again. A schedule already handed off keeps referring to the version that was sent. Changing or canceling a schedule is an action in **Xuất bản**.

### Deletion and reducing clutter

- **Đưa vào Thùng rác** (Move to trash) is the delete action in the table, supporting one or many posts. The post disappears from the default library immediately. **Khôi phục** (Restore) brings the post back with its history. **Lưu trữ** (Archive) is for posts you want to keep for reference, with a separate filter.
- **Xóa vĩnh viễn** (Delete permanently) is inside the trash. The confirmation dialog lists the scripts, metadata, private snapshots, and media versions that will be cleaned up, along with items held by a run, preview, schedule, or another version. Each kit performs the cleanup of what it owns. Studio shows the result for each post in a bulk action and keeps failed posts for retry. Select all applies to the current page by default and shows the count before confirmation.
- **Xóa file video** (Delete video file) remains a disk-freeing action in the modal. It keeps the post so the script can still be viewed or the video rebuilt while the required data exists. Permanent deletion cleans up the content for real once no references remain. Audit and dedup records after deletion keep only identifiers/hashes and the action information needed for lookup. User uploads and shared resources have their own lifecycle. Scheduled or posted versions are still managed in Publisher.
- A running post has a cancel action according to the kit's capability. If the result of an AI submission or a post is unclear, Studio shows **Chờ đối soát** (Pending reconciliation). Cleanup of referenced files runs only after the owner returns sufficient evidence. [Recovery and approval rules](../../../content-studio-ui/docs/06-specs/02-studio-v1.md#ui-01-queue-and-recovery) · [Voice Kit data cleanup](../06-specs/02-cleanup-policy.md)

## AI configuration

**Current use.** The field in the screenshot uses the observer token issued by the Gateway. The accounts that run AI are declared on the Gateway host in `wrapper.toml` and the caller's allowlist. Codex uses `./kit.sh login codex` or an API key, Antigravity uses `./kit.sh login antigravity`, an API key, or ADC depending on configuration, and Claude uses a Console key through `./kit.sh set-key claude` in the existing adapter. After the providers are granted access, Voice Kit selects with `ai.profiles`, `ai.active`, `ai.order`, and `ai.strategy: fixed | round-robin`. An entry in `ai.order` is an AI call configuration. Rotating through those entries is an existing feature for the configured providers. Multiple accounts of the same provider need separate profile management in the Gateway. [Gateway guide](https://github.com/anhnq15/ai-cli-wrapper/blob/7879a6d/docs/01-setup/04-server-kit.md#kết-nối-thêm-provider) · [Provider config](https://github.com/anhnq15/ai-cli-wrapper/blob/7879a6d/src/ai_cli_wrapper/config.py#L127) · [Voice Kit config](../../src/contracts/config.v1.schema.json#L171)

**Proposed UI.** In **AI → Tài khoản AI**, click **Thêm tài khoản** (Add account), choose a provider, give it a recognizable name, then complete authentication through the Gateway. The table shows name, provider, workspaces allowed, enabled/disabled, the latest authentication check result, and why it is paused from accepting runs. It offers **Kiểm tra kết nối** (Test connection), **Kết nối lại** (Reconnect), **Tắt cho lượt mới** (Disable for new runs), and **Gỡ tài khoản khi hết lượt đang dùng** (Remove account once no runs use it). Report missing or expired authentication clearly with the next step. For Claude, the first phase supports a Console key through the current adapter.

In **AI → Cách chọn tài khoản**, the user chooses the default configuration for a workspace or schedule.

| Mode | Behavior |
|---|---|
| **Dùng tài khoản cố định** (Use a fixed account) | Choose one verified account. If the account cannot be used, show a clear error. |
| **Ưu tiên rồi dự phòng** (Priority then fallback) | Use the first suitable choice. Move to the next choice on a confirmed error that falls under the failover policy. |
| **Xoay vòng** (Round-robin) | Change the first choice between new runs. Prefer accounts that are enabled, authorized, and eligible under provider limits. |

The Gateway selects the account within a provider and keeps the selection by `attemptId`. Voice Kit selects the provider/profile and owns the failover decision between providers. If the UI pins exactly one account, Voice Kit sends that ID as a constraint. A disabled account stops accepting new work; submitted runs are still looked up by the old ID. Store the policy version with each run so you can review why an account was chosen. With `dispatch_unknown`, reconcile before creating another submission.

The Gateway directly holds the CLI profiles and secrets. Studio receives the ID, friendly name, status, and check time. Connecting uses an authentication flow driven by the Gateway or a guided authentication step on the host when the provider needs it. Separate the permissions for account administration, content generation, and observation. An authentication check has its own result, distinct from whether the provider actually processes a prompt. [Current permissions](https://github.com/anhnq15/ai-cli-wrapper/blob/7879a6d/src/ai_cli_wrapper/config.py#L10) · [Attempt contract](https://github.com/anhnq15/ai-cli-wrapper/blob/7879a6d/docs/07-implementation/06-archive/02-G02.md)

## Contracts between the parts

```mermaid
flowchart LR
    UI[Browser] <-->|JSON and SSE| Studio[Content Studio]
    Studio <-->|Commands by version, ID, and result| Voice[Voice Kit]
    Voice <-->|Requests and results by attemptId| AI[AI Gateway]
    Studio <-->|Permissioned AI administration| AI
    Studio <-->|Approved artifacts and receipt| Pub[Publisher]
```

- **Studio** owns posts, display state, actions, render schedules, and approval. The browser sends IDs, choices, and actions. Lists and the UI get action state from the Studio API. Studio does not need to know CLI execution scripts, cache paths, or profile directory names.
- **Voice Kit** owns source snapshots, scripts, voice-over, cues, rendering, and cleanup of the kit's data. Extend the interface to read drafts, redo the right step, and clean up private content by ID. Return capability, version IDs, progress, coded errors, and manifests. Keep CLI V1 and the current adapter as the compatibility path. The decision on which checkpoint is valid lives in Voice Kit.
- **Gateway** owns accounts, login, limits, and attempt reconciliation. **Publisher** owns posting accounts, per-target schedules, received copies, and receipts. Studio administers through the owner's interface and joins data by ID.
- Reuse `requestId`, `runId`, `artifactId`, `attemptId`, and `handoffId`. Long operations return an ID early, the UI follows through SSE and can reload state. The same request code with the same input gives the same result. Edit, approve, or delete actions check the expected version to detect changes from another tab. The API publishes capability, fields, errors, and versions through a schema with shared fixtures.
- Today preview validates the manifest and reads artifacts under the export root set by server configuration. The first wave keeps this path behind an adapter. To split hosts or change the transport, the adapter reads media by ID and byte stream, and rechecks the hash when sending an export to Publisher. The browser only uses preview URLs by ID. [CLI and manifest V1](../../../content-studio-ui/contracts/README.md) · [Artifact import](../../../content-studio-ui/src/adapters/voice-kit.mjs)

| Example action | Input sent to the owner | Output used in Studio |
|---|---|---|
| Render a Slide with captions off | Request code, script/version ID, caption mode, and configuration to apply | Run ID, state and progress per step, ID of the MP4 and manifest on completion |
| Check an AI account | Account ID, workspace, and suitable admin permission | Authentication state, filtered error code, check time, and remaining usable capability |
| Hand off an approved version | MP4 ID, intent and posting time, approved accounts, manifest hash | Handoff ID, state of each target, and receipt used for reconciliation/video cleanup |

## UI/UX requirements for implementation

### Shared interface and accessibility

- Use a dashboard layout so the operator can quickly scan titles, states, and next steps. Each screen or tab has one primary action for its context. Reuse Studio's HTML, JavaScript, and CSS variables for text color, background, borders, and states. Standardize buttons, state labels, inputs, notifications, and dialogs within the library wave itself. Check Vietnamese diacritics and line wrapping for long titles, URLs, and codes.
- On desktop, the library uses a table with column headers and checkboxes labeled with the post name. On narrow screens, each post stacks vertically, keeping title, state, update time, checkbox, and action menu. Move secondary filters into **Bộ lọc** (Filters) and keep applied filters visible. The page fits the screen width, even with enlarged text. Tap targets for primary controls on phones aim for 44 × 44 CSS px.
- Normal text has a contrast of at least 4.5:1 and large text 3:1. State labels have text, and icon-only buttons have accessible names. Tab order follows the interface, focus is visible, and fixed bars leave room for the focused element. Respect `prefers-reduced-motion`. Forms have visible labels and inline field errors. When submitting a form with several errors, move focus to a summary that links to each invalid field.

### Library and post details

- Distinguish first load, an empty library, no filter results, and load errors. An empty library offers a path to **Tạo nội dung**. With no results, allow clearing filters. A network error has a **Thử lại** (Retry) button and keeps the filters. Search has a short debounce between keystrokes, and old responses are ignored if there is a newer query. Changing filters goes back to the first page and clears bulk selections outside the page. After moving all posts on the last page to the trash, go to the previous page if data remains.
- The detail dialog is named after the post, takes focus on open, traps Tab inside, and supports a **Đóng** (Close) button and Escape. On close, return focus to the button that opened the post. With a direct link, or when the row has disappeared from the list, return focus to the library heading. Keep filters, pagination, and scroll position on return. If there are unsaved edits, let the user choose **Tiếp tục sửa** (Keep editing) or **Bỏ thay đổi** (Discard changes) before closing or switching versions.
- Show the version being viewed and a **Bản hiện hành** (Current version) label if it matches. Each rebuild action states the input in use, the step that will rerun, and the expected output before sending. MP4 and WAV have play/pause controls, load when the corresponding view opens, and play only on user request. If media is not ready or has been cleaned up, show the reason and the available actions.
- After sending an action, block duplicate submissions while waiting for the response and show progress right next to the action. SSE updates the run being viewed. On disconnect, show reconnecting and sync state from the server when the connection returns. Notify screen readers at step changes, completion, or errors, without moving focus. On a version conflict, keep the content being edited and allow loading the new version to compare. For **Chờ đối soát**, show the reason and the next step based on server state.

### AI and publishing

- The AI screen shows the latest authentication result, check time, and whether new runs are accepted separately. During a check, the feedback is on the account's row. Priority order and round-robin choices have keyboard-operable **Lên** (Up) and **Xuống** (Down) buttons if the interface has drag and drop. The Gateway authentication flow tells the user what to do next and shows the result on return to Studio.
- The approval screen shows the MP4 version, accounts, and time in the display time zone before confirmation. At handoff, show the result for each target and allow retrying failed targets when Publisher returns the corresponding action. Error messages and per-target results remain visible after reloading the page.

The dashboard direction, content priority order, and requirements for focus, asynchronous feedback, and form errors reference the [ui-ux-pro-max skill](../../.agents/skills/ui-ux-pro-max/SKILL.md). The basis for reusing the interface is [Studio's CSS](../../../content-studio-ui/src/ui/styles.css) at `5e51bbc`.

## Implementation order and acceptance

| Wave | Owning repo and work | Done when |
|---|---|---|
| **1. Library** | Studio builds the read model, table, search/filter/pagination, modal, archive, and trash. Import and group old runs by lineage. Keep the existing buttons in the modal. | The right post is found by repo and date range, and opening/closing the modal keeps position. Bulk delete moves the right posts to the trash, they stay hidden after refresh, and can be restored. Keyboard and mobile checked. |
| **2. Rebuild and content deletion** | Studio brings caption and voice options into the modal through the current adapter. Voice Kit adds draft creation, voice resynthesis, reading by ID, and cleanup of private content. Studio shows actions according to each post's capabilities and conditions. | Changing captions creates a new MP4 and reuses the right WAV, changing voice updates timing, regenerating creates a draft and keeps the old version usable. Permanent deletion cleans up exactly the confirmed data, keeps shared inputs, and retries safely when interrupted. |
| **3. AI accounts** | Gateway adds per-provider account management and authentication. Voice Kit stores and applies the AI call policy. Studio builds the accounts page, selection configuration, and log links. | Fixtures cover two accounts of the same provider, three providers, fixed/priority/round-robin, disabled or failed-authentication accounts, concurrent runs, and lost responses after dispatch. State is recorded back to the right post and account. |
| **4. Finalize the operating flow** | Studio adjusts Overview, Create content, Settings, Render schedule, and Publishing to the new menu. Check media transport through the adapter and cross-check the whole flow with a Publisher fixture. | One post goes from source to preview, approval, handoff, and cleanup by receipt. Verified with the kits on two independent data roots, along with old data, SSE reconnect, missing capability on old versions, and migration rollback. |

Work wave by wave with fixtures and temporary data. Before deploying on real data, rehearse the migration on a DB copy and check both producer and consumer against the same schema/fixtures. The choices in this design include deletion through the trash by default, using drafts to check new content, and prioritizing Slide for the first acceptance case. [SDD process](../../../content-studio-ui/docs/07-implementation/03-task-plan.md)

### UI/UX acceptance cases by wave

| Wave | Browser test case with fixtures |
|---|---|
| **1. Library** | Check at 375, 768, and 1440 CSS px, plus 200% zoom. Use the keyboard from search to pagination, open the detail tabs, and close with Escape. Check focus when opened by direct link and after a row disappears. Try first load, empty data, filters with no results, load errors, out-of-order search responses, and bulk actions scoped to the right page. |
| **2. Rebuild and content deletion** | Change voice and toggle captions on the right version, view the expected steps, then check progress when SSE drops/reconnects. Check unsaved changes on close, conflicts from another tab, and preview with missing media. In the trash, check delete confirmation, blocked posts, partial success results, and the retry button for failed posts. |
| **3. AI accounts** | Check two accounts of the same provider, successful/expired authentication, a disabled account still shown in old runs, and a blocked account with a reason. Use the keyboard to change the priority order. Check that when authentication is canceled or an action returns an error, the interface states the next step clearly. |
| **4. Finalize the operating flow** | Go from **Tạo nội dung** to approval and handoff using the keyboard. Check that forms keep data on error, the approval table has the right version and time zone, mixed results per target, page reload, and reconciliation. Use a screen reader on the flow of opening details, changing task state, and reading form errors. |

Record the test cases, viewports, fixture states, and keyboard evidence or screenshots in the acceptance record of the Studio task.

Static cross-check against checkouts of Studio `e0730bb`, Voice Kit `2b71ae8`, Gateway `7879a6d`, and Publisher `ba5ef48`.

## UI recheck on source dated 2026-12-21

S14–S17 are on Studio's `main`. The fix uses a light focus outline on the dark-background menu. Chrome passes at 375, 768, and 1440 CSS px and at true 200% zoom. The accessibility tree shows the correct dialog names and tab names. Screen reader acceptance and acceptance on the target machine are still open. [Chrome results](../../../content-studio-ui/docs/07-implementation/08-evidence/02-s14-local-acceptance.md)
