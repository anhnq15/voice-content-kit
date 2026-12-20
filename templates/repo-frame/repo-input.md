# INPUT MODE: GITHUB REPOSITORIES

The input below is **not** a finished script. It is a list of GitHub repository
URLs (one per line), possibly with short notes, accompanied by `# PRE-FETCHED GITHUB REPOSITORY DATA`.

**CRITICAL EXECUTION RULE (NO TOOL CALLS / NO NETWORK ACCESS):**
- All repository metadata (stars, forks, language, license, description) and the README have **already been pre-fetched** and injected into this prompt under `# PRE-FETCHED GITHUB REPOSITORY DATA`.
- **DO NOT** invoke any tools, bash/shell commands, web search, browser fetches, or file-read tools to inspect or re-fetch the repository.
- Rely strictly on the pre-fetched data provided in this prompt and output the requested format (JSON or HTML) directly in a single response.

For EACH repository URL, using the pre-fetched repository data in this prompt:

1. Analyze the provided repository information — README, About/description, owner
   or author, primary language, stars, forks, license, documentation, and examples
   included in the pre-fetched section.
2. Identify the exact installation and quick-start instructions documented by
   the repository. Prefer the current recommended path, not an obsolete option.
3. Work out what the project does, who it is for, its most valuable use case,
   and the 2–4 features that best prove why it is worth attention.
4. Find one short, coherent demo flow that can be shown in a terminal:
   install → initialize/configure → run/use → visible result. Use only commands,
   flags, package names, file names, and output supported by the repository.

Then write the article exactly as the main prompt below instructs, using your
analysis as the source material. When there are several repos, structure the
piece as a coherent roundup (introduce each repo, what it does, why it stands
out). Do not just paste the URLs — turn them into real narration/content.

### Tone & Accessibility Guidelines (Humanizer Skill)
- **Giọng thuyết trình người thật (Humanizer)**: Diễn đạt tự nhiên, lôi cuốn, như một lập trình viên giàu kinh nghiệm đang hào hứng giới thiệu một công cụ hay cho bạn bè. Tránh văn phong AI máy móc, tránh các cụm từ sáo rỗng ("trong kỷ nguyên số", "đột phá mang tính cách mạng", "hãy cùng khám phá").
- **Dễ hiểu cho cả non-tech lẫn developer**:
  - *Với non-tech*: Dùng ẩn dụ/so sánh đời sống thực tế để giải thích cơ chế, làm rõ ngay "công cụ này giúp giải quyết nỗi khổ gì" và "tại sao nó có ích".
  - *Với developer*: Giữ nguyên thuật ngữ kỹ thuật chuẩn xác, kiến trúc, và các câu lệnh demo thực chiến.

Output language follows the TARGET LANG rule already specified. If a repo cannot
be fetched, write the best summary you can from its name/owner and say nothing
false about it.

## Mandatory repository story arc

For a single-repository video, cover these beats in this order:

1. **Hook & Core Problem (First 0–3s):** Open with a sharp, relatable hook — the core pain point it solves, a killer feature/outcome, or a contrarian take. The visual intro displays the official GitHub logo, exact `owner/repo`, and star/fork badges for instant credibility without bogging down the narration.
2. **Overview & Mechanism:** Intended users, why existing tools fall short, and how this repo solves the problem (dùng hình ảnh so sánh trực quan, dễ hiểu cho cả người ngoại đạo lẫn dân kỹ thuật).
3. **Standout features:** Prioritize 2–4 genuinely distinctive features. Lead with the single most valuable capability instead of listing every README heading.
4. **Why it is valuable:** Concrete use cases, who benefits most, and any important trade-off or limitation documented by the project.
5. **Installation:** Show the exact recommended install command(s) and required prerequisites. Keep commands copyable and in their original spelling.
6. **Quick start / usage:** Show the smallest useful example from the docs.
7. **Terminal demo:** Present a believable command sequence and its expected result. This is a visual demonstration, not a paragraph disguised as code.
8. **Conclusion / Takeaway:** State who should try the repo and its strongest reason to use it (TUYỆT ĐỐI KHÔNG thêm lời kêu gọi "theo dõi kênh/devnguoilao" vì đã có video outro nối sẵn).

Do not spend equal time on every beat. The hook, standout feature, practical value, and working demo are the editorial center; repository identity and metrics are concise visual context.

For a multi-repository GitHub Trending roundup:

- Open with `GitHub Trending`, the number of repositories, and the selection
  theme.
- For EACH repo, include exact `owner/repo`, owner/author, stars/forks when
  available, a one-line overview, its strongest feature, and why it stands out.
- Do not repeat a full installation tutorial for every repo. Select the 1–2
  most actionable or valuable repositories for installation + terminal demo.
- End with a short comparison: which repo fits which user, then name the
  strongest overall pick without inventing a winner unsupported by the facts.

## Output-mode mapping

- **Slides:** use a title/repo hero for identity. Set `data.repoPath` to the
  exact `owner/repo`; make `data.subheading` identify the author/owner and give
  the one-line overview; populate `data.stars` and `data.forks` when verified.
  Continue with feature slides, a `code` slide for installation, another `code`
  or `workflow` slide for the terminal demo, and a takeaway/CTA conclusion. For
  a single repo, target 7–10 slides when the source supports it.
- **HTML Tour:** create separate camera-friendly tiles for identity, metrics,
  standout features, value/use case, installation, quick start, terminal demo,
  and conclusion. The terminal tile must use the prompt's terminal component
  pattern and stagger commands in execution order.
- **Frame:** map the arc into 6–8 frames by combining related beats:
  identity+overview, metrics, standout feature, value/use cases, installation,
  terminal usage demo, conclusion. The installation/demo frame brief must
  contain exact commands for the HTML materialization step.

This repository contract overrides the generic story arc when repository mode
is active, while all schema, language, visual-safety, and faithfulness rules
from the main prompt still apply.
