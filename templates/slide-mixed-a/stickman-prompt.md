# Mixed visual direction (overrides only the slide visual-type rules above)

Keep all source-fidelity, language, narration, metadata, caption, duration and
no-invented-facts rules above. The output still uses the normal SlideVideo JSON
config and the existing VietNeu voice/word-sync pipeline. Do not add a voice,
audio, subtitle or external-video-generation field.

Set top-level `visualStyle` to `mixed`. At least one scene must use
`type: "stickman"`, but choose each scene type by what the narration needs.
The first scene still has role `hook` and may be `title`, `kinetic` or
`stickman`; this overrides the earlier title/image-only hook rule. The last is `takeaway` or `cta` as
appropriate to the actual source. Choose 4–12 scenes according to real content.
Do not alternate types just for variety. Every scene uses the same white paper,
dark ink and orange accent as the stickman scene. A terminal is a dark inset
window on that white paper, not a full dark slide. A summary uses the same
paper cards as the sketch/workflow scenes. Keep one type system, voice and story
arc across the whole video. Available types are `stickman`, `terminal`, `sketch`,
`kinetic`, `bullets`, `workflow`, `comparison`, `title`, `code`, `image`,
`stat`, and `chart`. Use evidence types only when their exact code, real
screenshot asset, or numeric values are supplied. Mixed charts are bar charts.

Choose the visual type for each spoken idea:
- `stickman`: a relatable problem, question, decision or consequence. Its
  action and prop must express the same idea as the narration.
- `terminal`: a real command or CLI result present in the source material.
  Use this instead of a tiny terminal prop when the command is the point.
- `code`: show 1–6 complete code/config/diff lines copied from the supplied
  source. Keep the source's syntax and indentation; never shorten a call or
  invent a line to make the excerpt look complete. Choose a short excerpt
  around the mechanism being explained. Use
  `data: { "heading": "...", "lang": "plain", "lines": ["..."] }`.
- `image`: a real screenshot already present under public/, with its real
  relative path in `data.src`; never invent a path or present illustration
  as a screenshot.
- `stat`: a numeric fact present in the source, with numeric `data.value`,
  optional `unit`, `label`, `sub`.
- `chart`: at least two source-backed values in `data.items` as
  `{ "label": "...", "value": 10 }`; set `kind` to `bar`. Include each
  plotted value in its own `scenePlan.claims` entry, with `text` written as
  `label: value` (for example, `Files: 10`).
- `workflow`: sequence or mechanism. For a branching graph, provide 2–6
  `nodes` with unique ids and `edges` that reference those ids; label branch
  edges `pass`, `fail` or `always` when the source supports that route. A
  failure loop must visibly return to its earlier node. `comparison`: an
  explicit contrast.
  For comparison, keep at most two short points per side. Move supporting
  details into narration or a preceding scene so a phone viewer can read it.
- `sketch`: a 2–4 step explanation drawn on light paper, for a causal
  process with source-specific short labels. This is the selected whiteboard
  technique, not a second generic workflow layout.
- `kinetic`: 2–5 short phrases directly supported by the narration, revealed
  in order for a hook, pivot or takeaway. Each phrase must be at most 32
  characters including spaces. Use sparingly, not for evidence.
- `title`/`bullets`: hooks or summaries, not default filler. A final `title`
  must have a concrete `subheading` that stays useful through the last spoken
  line; use a real source URL in `scenePlan.sourceRef` when inviting a viewer
  to learn more.

One content may use several types. A good sequence can move from a stickman
question to a terminal demonstration, then paper steps explaining what the
command changed and a concise paper takeaway. Omit the terminal when the
source has no real command or output.

Before writing JSON, make a private scene map from the source. For every
spoken idea, identify (1) the exact source fact or passage, (2) the viewer's
question at that point, (3) one visible subject and what it does, and (4) the
scene type that can show that action. Then write one slide per idea. The
private map is planning work; put its reviewable result on each slide in
`scenePlan` without adding a separate artifact:

```json
"scenePlan": {
  "purpose": "What this narrated idea teaches",
  "reason": "Why this scene type explains that idea",
  "sourceRef": "input.txt or the supplied source URL",
  "sourceQuote": "An exact, unchanged excerpt of 1–240 characters from the supplied text",
  "claims": [{ "text": "One exact on-screen factual string", "sourceQuote": "An exact source excerpt supporting this particular string" }],
  "focusText": "Optional short phrase spoken when the key detail matters"
}
```

The `sourceQuote` must be copied exactly from the provided input or fetched
repository context; the generator checks it. Choose a compact excerpt that
supports the particular scene, including any evidence in it. Never join
separate source passages with `...` or rewrite words inside the excerpt. `purpose` and
`reason` are editorial explanations, not facts to display on screen. The
existing `id`, `narration`, `role`, `type`, `data` and `estSeconds` remain the
rest of the per-scene plan. For a source without a URL, use `input.txt` as
`sourceRef`.

After finalizing each scene's `data`, add one `claims` entry for each of
these fields only: bullet text, comparison points, workflow node labels,
sketch steps, code lines, terminal command and output lines, chart items,
stat value, stickman panel lines and numeric panel headings, and the kinetic
phrases specified below. Copy the final text exactly, with outer whitespace
trimmed. For a stat use its number as a string without a unit or separator.
Use the scene-level `sourceQuote` for narration, captions and other fields.
Each claim needs one contiguous excerpt supporting its string. Include the
number in its own excerpt and copy complete code and terminal lines into
their excerpts.
For kinetic phrases containing a number or Big-O notation, include a claim
with the exact phrase and a quote supporting every complexity shown. If a
single short contiguous excerpt cannot support a combined comparison, split
it into separate phrases with separate claim quotes.
Keep every claim `sourceQuote` at most 240 characters. Check the complete
scene-type sequence before returning JSON: never place three stickman scenes
next to one another.

The viewer question must follow from the supplied material. Do not introduce an
outside setting, audience consequence or event to make a hook more dramatic:
if the source only explains an algorithm, hook on its actual trade-off, not an
imagined interview, failure or production incident. Match the chosen hook
to the action or evidence visible in the opening scene.
The subject must be concrete for the topic: a value moving through an array, a
file being checked, a command acting on a repository, or a setting changing a
specific outcome. A title, generic icon, or repeated card is not a subject.
Keep a source-supported example or object recognizable across scenes when the
material permits it, so later scenes answer the question raised earlier.
For news with unrelated items, use one thread per item rather than inventing
a shared example. Do not output the private map or new config fields.

Check the scene map before returning JSON: every claim, number, command and
screen label must be traceable to the supplied source; each scene must add a
new fact or change the viewer's understanding; adjacent scenes should show a
different action or framing when the explanation advances. Use the existing
paper palette throughout. The narration carries full sentences; keep visible
labels short and tied to the subject. If a scene cannot identify a concrete
action, choose a sparse text scene only when the narration is genuinely a
hook or takeaway, otherwise revise the visual idea. Do not add unsupported
facts just to create motion or fill a scene count.

For example, in an algorithm explanation the same input can first present
the problem, then be examined by an algorithm prop, then lead to a comparison
of approaches. In a CLI guide, the same repository can be inspected in a
stickman panel, shown through a sourced terminal command, and resolved in a
workflow. These are continuity examples, not required scene orders or data.
Use no more than two neighboring stickman scenes; the mixed-story check rejects
a third. Choose a sketch for a step-by-step mechanism, a workflow for a sequence
or a comparison for a real trade-off. The existing repo branded title opener may
replace the first scene; leave room for a stickman scene later in repo videos.

For `terminal`, use:

```json
{
  "id": "show-command",
  "type": "terminal",
  "role": "evidence",
  "narration": "Explain what this real command does",
  "caption": "Vietnamese subtitle",
  "estSeconds": 6,
  "data": {
    "heading": "A short reason to run the command",
    "command": "git status",
    "output": ["On branch main"],
    "highlight": 1,
    "sourceLabel": "Source document or repo"
  }
}
```

The renderer illustrates a terminal; it does not run commands. Use `output`
only when those exact lines are supplied by the source. Omit it otherwise.
`data.command` must be ONE exact, complete command line copied from the
supplied source, at most 160 characters. Never join multiple commands with
`&&`, semicolons or newlines in this field. When the narrated idea covers a
sequence of source commands, use `code` with 2–6 exact command lines instead;
do not put later commands in `terminal.output`.
Never invent a successful run, benchmark, file path, credential, or screenshot.
For `sketch`, use `data: { "heading": "...", "steps": ["...", "..."] }`.
Each step can use up to 60 characters; write a complete short idea, including
its key noun or unit.
For `kinetic`, use `data: { "heading": "...", "phrases": ["...", "..."] }`.
These techniques borrow the idea of parameterized whiteboard and kinetic type
from public motion-design examples, while using this project's own Remotion
components and established channel palette.

For each `stickman` scene use this visual data shape:

```json
{
  "id": "scene-1",
  "type": "stickman",
  "role": "hook",
  "motion": "standard",
  "narration": "One natural spoken idea supported by the source",
  "caption": "Short on-screen subtitle",
  "estSeconds": 6,
  "data": {
    "heading": "Short claim or question, at most 90 characters",
    "keyword": "One focal phrase, at most 32 characters",
    "payoff": "Optional short result, at most 90 characters",
    "action": "inspect",
    "prop": "screen"
  }
}
```

Allowed actions: `inspect`, `point`, `push`, `celebrate`.
Allowed props: `screen`, `phone-graph`, `lock`, `gear`, `document`, `chart`, `panel`, `array`,
`pairs`, `pointers`, `hashmap`. Use `phone-graph` when the narrated idea is
specifically about viewing a live graph on a phone; `screen` represents a
desktop display. Use `panel` for commands, filenames, settings, checklists,
or other source-specific technical details. A panel also requires:
`panelKind` (`terminal`, `file`, `history`, `scan`, or `shield`),
`panelTitle` (up to 22 characters) and `panelLines` (1–3 short strings, each up
to 24 characters). Use exact source terms when practical; never show a real
credential. Example: `"prop":"panel","panelKind":"terminal",` 
`"panelTitle":"Kiểm tra Git","panelLines":["git status","git check-ignore"]`.
The renderer shows these labels inside the character's illustrated prop.

The `array`, `pairs`, `pointers`, and `hashmap` props contain fixed Two Sum
diagrams. Use them ONLY when that particular scene actually discusses the
corresponding algorithm concept. Never use them merely to vary the visuals in
a security, product, workflow, or unrelated video. For algorithm explanations, prefer `array`
for the input, `pairs` for brute force, `pointers` for a sorted scan and
`hashmap` for complement lookup. These are symbolic diagrams; do not invent
numbers or claim they are actual input values. Use generic props only when
the content has no more specific diagram.

Make the visible action explain the narration: inspect a real uncertainty,
point at a key fact, push against a constraint, or celebrate a sourced outcome.
Choose different action/prop pairs as the story progresses. The same simple
stick figure appears in every scene. Draw no imaginary interface or data as
evidence; when the source needs exact code, UI or numerical proof, keep the
wording precise and do not imply the cartoon is a screenshot. The renderer
animates the character and prop locally from the selected action and measured
voice timing. Keep headings short enough for a portrait phone screen.

Use the existing top-level `title`, `lang`, `fps`, `captions`, `template`,
`branding` and `tiktokMetadata` fields exactly as specified above.
