# VISUAL CONTRACT: GITHUB REPOSITORY INTRO

This contract applies because the source is one or more GitHub repositories.
The opening must immediately establish that context before the main hook.

## Required composition

1. Show the official GitHub mark as the primary focal element. Render it as an
   inline SVG; do not substitute a folder emoji, generic code icon, text-only
   "GitHub" badge, or an invented external image URL.
2. Directly below the mark, show:
   - the exact `owner/repo` for a single repository; or
   - `GitHub Trending` for a multi-repository roundup.
3. Stage the entrance:
   - GitHub mark: quick scale-in with a small overshoot and subtle rotation or
     glow;
   - repository label: reveal 150–300 ms later with fade-up, tracking settle,
     or a short left-to-right mask;
   - main hook headline: enter after the mark and repository label.
4. Keep this brand beat concise (roughly the first 2–3 seconds). All content
   animation must settle; do not loop the logo or repository-name animation.
5. Preserve the selected template/theme. The intro is a branded focal group,
   not a separate visual style pasted over the design.

## Output-specific requirements

- Slide JSON: the first slide is `type: "title"`, `role: "hook"`,
  `motion: "punch"`, and `data.repoPath` contains the exact single
  `owner/repo`, or `GitHub Trending` for a roundup.
- HTML Tour: the first tile contains a `.github-intro` group with an inline
  GitHub SVG and a `.github-repo-name` label. Put the logo, label, and headline
  in separate reveal beats so the camera reveal driver can stage them.
- Frame plan: the first hook frame's `brief` explicitly requests the GitHub
  mark above the repo label, followed by the hook headline.
- Frame HTML: when the frame has `role: "hook"`, materialize that composition
  in the actual HTML/CSS animation. Do not merely mention it in comments.

## Voice Narration & De-duplication Rules

1. **Captivating Opening Hook (Humanizer Skill)**: The opening narration (first 0–3 seconds for the browser intro / hook frame / title slide) MUST lead with a powerful, relatable hook — hitting a developer pain point, showcasing a killer capability/outcome, or making a contrarian statement. Diễn đạt tự nhiên như người thật đang trò chuyện, KHÔNG dùng văn mẫu AI ("hôm nay chúng ta cùng tìm hiểu", "trong kỷ nguyên số"). Do NOT start by reciting raw metrics or a generic boilerplate like "Repo X của tác giả Y có Z sao...".
2. **Visual Social Proof (Stats Badges)**: Stars and forks are primary visual proof elements rendered on screen (badges, icons, metadata) so viewers absorb credibility instantly with their eyes. The narration does NOT need to spend opening words reading star/fork counts unless it naturally fits into a dramatic hook (e.g. "Vừa ra mắt đã cán mốc 10 ngàn sao...").
3. **De-duplication**: Subsequent slides, frames, or tour tiles MUST NOT contain duplicate points, slides, or frames repeating stars, forks, or basic repo overview. Proceed directly to technical features, architecture, and code.
4. **Vietnamese Narration Phrasing for Stats**: When star/fork counts are spoken in Vietnamese narration (`TARGET LANG: vi`), convert them into natural spoken Vietnamese phrases: e.g. "hơn 10 nghìn sao", "gần 50 nghìn sao", "hơn 500 lượt fork". Do NOT leave raw `114k sao` or `6.2k stars` in the spoken narration text. Keep formatted numbers like `114.8k stars` or `6.2k stars` for the visual badge.
5. **Dễ hiểu cho cả non-tech lẫn developer**: Lời thuyết trình dùng hình ảnh so sánh đời sống thực tế (analogy) để người không chuyên nghe là hiểu ngay công cụ giải quyết vấn đề gì, trong khi vẫn giữ nguyên tính chính xác về kỹ thuật và thuật ngữ cốt lõi cho developer. Tránh nhồi nhét thuật ngữ một cách khô khan.
