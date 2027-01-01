// The color text of a Tour page prompt. page-prompt.md holds {{style:NAME}} markers: `classic` gets the words
// that always stood there, every other style gets variables and ds-* classes and never a color value.

const MARKER = /\{\{style:([^{}]*)\}\}/gu;

const CLASSIC = {
  brand: 'shared "AIDEV dark-tech" brand',
  pageBackground: `keep the existing dark body background
(\`body { background: radial-gradient(ellipse at top, #1C1917 0%, #0B0F1A 60%); }\`).
Do not set any other page/scene background. \`ds.css\` styles foreground only.`,
  palette: `- Titles: silver gradient — class \`ds-title\`.
- Primary accent: orange \`#FF7A2F\` (stats, eyebrow dot, bullets, trending).
- Secondary accent: teal \`#2DD4BF\`/\`#5EEAD4\` (one highlight card per scene max).
- Functional ONLY: green \`#6EE7B7\` = good/✓, red \`#FDA4AF\` = bad/✗.
- Text: \`#E8EDF5\` primary, \`#8A93A3\` secondary.`,
  accent2Note: 'teal, e.g. −75%',
  compareNote: '✓ green / ✗ red',
  exampleDim: 'class="text-3xl" style="color:#bfe9e1"',
  accentBorder: 'var(--ds-accent,#FF7A2F)',
  inkStrong: 'text-gray-200',
  inkBody: 'text-gray-300',
  tileFill: 'bg-white/[0.04]',
  tileEdge: 'border-white/10',
  terminalColors: `| \`ds-term__line--cmd\` | white bold | Shell command line |
| \`ds-term__ps1\` | green | Prompt prefix inside a cmd line |
| \`ds-term__line--dim\` | grey | Status / info / file reading |
| \`ds-term__line--tool\` | purple | Tool call (Read, Edit, Bash) |
| \`ds-term__line--ai\` | amber | AI analysis or summary |
| \`ds-term__line--ok\` | green | Test pass / success |
| \`ds-term__line--err\` | red | Error or failure |
| \`ds-term__line--info\` | blue | HTTP request / API call |`,
  surfaceRule: `**Dark theme.** Body bg \`radial-gradient(ellipse at top, #1C1917
   0%, #0B0F1A 60%)\`. Tile surface \`bg-white/[0.04] rounded-none
   border border-white/10 backdrop-blur-sm\`. For visual rhythm, give
   the FIRST tile of each scene a coloured accent surface (e.g.
   \`bg-orange-500/[0.08] border-orange-500/20\`) so the viewer feels
   the topic change.`,
  titleEffect: '`ds-title` (silver gradient) is the default',
  accentRule: 'primary orange for stats/eyebrows, teal only on `ds-card-hl`',
  skeletonBackground: 'body { background: radial-gradient(ellipse at top, #1C1917 0%, #0B0F1A 60%); }',
};

/** The same text for every style except the mode of the page. */
const styled = ({ mode }) => ({
  brand: 'shared design system',
  pageBackground: `the kit paints the page background. Set no background on
\`body\`, \`main\`, \`article\` or \`section\`; a tile gets its surface only from the
\`ds-tile\` classes of rule 9. The page is \`${mode}\`.`,
  palette: `- Titles: class \`ds-title\`.
- Primary accent: \`var(--ds-accent)\` (stats, eyebrow dot, bullets, trending).
- Secondary accent: \`var(--ds-accent2)\` (one highlight card per scene max).
- Functional ONLY: \`var(--ds-ok)\` = good/✓, \`var(--ds-fail)\` = bad/✗.
- Text: \`var(--ds-ink)\` primary, \`var(--ds-dim)\` secondary.`,
  accent2Note: 'second accent, e.g. −75%',
  compareNote: '✓ good / ✗ bad',
  exampleDim: 'class="text-3xl ds-dim"',
  accentBorder: 'var(--ds-accent)',
  inkStrong: 'ds-ink',
  inkBody: 'ds-body',
  tileFill: 'ds-tile',
  tileEdge: 'ds-tile-edge',
  terminalColors: `| \`ds-term__line--cmd\` | main text, bold | Shell command line |
| \`ds-term__ps1\` | prompt | Prompt prefix inside a cmd line |
| \`ds-term__line--dim\` | secondary text | Status / info / file reading |
| \`ds-term__line--tool\` | tool | Tool call (Read, Edit, Bash) |
| \`ds-term__line--ai\` | highlight | AI analysis or summary |
| \`ds-term__line--ok\` | success | Test pass / success |
| \`ds-term__line--err\` | failure | Error or failure |
| \`ds-term__line--info\` | info | HTTP request / API call |`,
  surfaceRule: `**Tile surface.** Give every tile the classes \`ds-tile rounded-none
   border ds-tile-edge\`. For visual rhythm, also give the FIRST tile of
   each scene \`ds-tile--accent\`, a surface in the accent, so the viewer
   feels the topic change.`,
  titleEffect: '`ds-title` is the default',
  accentRule: 'the accent for stats and eyebrows, the second accent only on `ds-card-hl`',
  skeletonBackground: '/* The kit paints the page. */',
});

/** Names of the markers in a page prompt. */
export const stylePromptMarkers = (text) => new Set([...text.matchAll(MARKER)].map(([, name]) => name));

/** Markers that do not exist, so the AI would read them as text. */
export const unknownPromptMarkers = (text) => [...stylePromptMarkers(text)].filter((name) => !Object.hasOwn(CLASSIC, name));

/** Put the color text of a style in the markers of a page prompt. `style` is its tokens, or null for `classic`. */
export function stylePagePrompt(text, style) {
  const words = style ? styled(style) : CLASSIC;
  return text.replace(MARKER, (marker, name) => {
    if (!Object.hasOwn(words, name)) throw new Error(`Unknown style marker in the page prompt: ${marker}`);
    return words[name];
  });
}
