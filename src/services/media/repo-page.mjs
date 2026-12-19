import { extname } from 'node:path';

const PANEL_WIDTH = 1080;
const TOUR_STRIDE = 1120;
const PANEL_BOX = { x: 38, y: 47, width: 1004, height: 1026 };
const imageMime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const escape = (value) => String(value ?? '').replace(/[&<>"']/gu,
  (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const image = (template, id) => {
  const path = template.assets[id];
  const mime = path && imageMime[extname(path).toLowerCase()];
  if (!mime) throw new Error(`Unsupported repository page image ${id}`);
  return `data:${mime};base64,${template.files.get(path).toString('base64')}`;
};

function visual(layout, template) {
  switch (layout.kind) {
    case 'repo':
      return `<p class="repo">${escape(layout.repository)}</p><p>${escape(layout.subheading)}</p>
        <p class="metrics">${[
          layout.language, layout.stars !== undefined ? `${layout.stars.toLocaleString('vi-VN')} sao` : null,
          layout.forks !== undefined ? `${layout.forks.toLocaleString('vi-VN')} fork` : null,
        ].filter(Boolean).map(escape).join(' · ')}</p>`;
    case 'code':
      return `<pre><code>${escape(layout.lines.join('\n'))}</code></pre>`;
    case 'workflow':
      return `<ol class="workflow">${layout.steps.map(({ title, detail }) =>
        `<li><strong>${escape(title)}</strong><span>${escape(detail)}</span></li>`).join('')}</ol>`;
    case 'bullets':
      return `<ul>${layout.items.map((item) => `<li>${escape(item)}</li>`).join('')}</ul>`;
    case 'image':
      return `<img src="${image(template, layout.assetId)}" alt="${escape(layout.alt)}">`;
    default:
      return layout.subheading ? `<p>${escape(layout.subheading)}</p>` : '';
  }
}

function page(panels, { tour, label }) {
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <style>
      * { box-sizing: border-box }
      html,body { margin: 0; width: 1080px; overflow: hidden; color: #f4f7fa; background: #0b1323;
        font: 42px/1.34 system-ui, "DejaVu Sans", sans-serif; }
      main { width: 1080px }
      section { height: ${tour ? TOUR_STRIDE : 1920}px; position: relative; padding: 47px 38px;
        background: radial-gradient(ellipse at 78% 6%, #1a3c50, transparent 54%), #0b1323; }
      .panel { border: 2px solid #45617b; border-radius: 34px; padding: 52px 54px; width: 100%;
        height: ${tour ? PANEL_BOX.height : 1240}px; background: #111e31; overflow: hidden;
        display: flex; flex-direction: column; justify-content: center; }
      .kicker { margin: 0 0 22px; font-size: 25px; font-weight: 700; letter-spacing: .09em; color: #8ae7cb; }
      h1 { font-size: 63px; line-height: 1.12; margin: 0 0 28px; overflow-wrap: anywhere; }
      p { margin: 0 0 20px; overflow-wrap: anywhere }
      ul, ol { margin: 0; padding-left: 49px; }
      li { font-size: 35px; margin-bottom: 15px; overflow-wrap: anywhere }
      li:last-child { margin-bottom: 0 }
      li span { display: block; color: #becfe0; font-size: 29px }
      .repo { font: 34px ui-monospace, monospace; color: #8ae7cb }
      .metrics { font-size: 30px; color: #ccd8eb }
      pre { white-space: pre-wrap; overflow-wrap: anywhere; background: #08111e; padding: 25px;
        border-radius: 20px; font: 29px/1.34 ui-monospace, monospace; margin: 0; color: #93e9cc }
      img { max-height: 420px; max-width: 100%; object-fit: contain }
      footer { position: absolute; bottom: ${tour ? 14 : 180}px; right: 44px; font-size: 23px; color: #96afc1 }
    </style></head><body><main>${panels}</main><footer>${escape(label)}</footer></body></html>`;
}

export function repositoryPages(plan, template, renderer, style) {
  const isTour = renderer.composition === 'html-tour';
  const label = style?.brandLabel ?? renderer.repoCard.label;
  const files = new Map();
  const panels = plan.scenes.map(({ layout, id }, index) =>
    `<section><article class="panel" id="repo-panel-${id}"><p class="kicker">GITHUB TRENDING · ${index + 1}/${plan.scenes.length}${label ? ` · ${escape(label)}` : ''}</p>
      <h1>${escape(layout.heading)}</h1>${visual(layout, template)}</article></section>`);
  if (isTour) files.set('repository', page(panels.join(''), { tour: true, label }));
  const scenes = plan.scenes.map(({ id, narration, layout }, index) => {
    const pose = ['workflow', 'code'].includes(layout.kind) ? 'point-right' : 'neutral';
    if (isTour) {
      const focus = { ...PANEL_BOX, y: PANEL_BOX.y + index * TOUR_STRIDE };
      const highlight = { x: focus.x + 12, y: focus.y + 12, width: focus.width - 24, height: focus.height - 24 };
      return { id, narration, page: 'repository', viewport: { width: PANEL_WIDTH, height: panels.length * TOUR_STRIDE },
        focus, motion: 'subtle', ...(renderer.chibi && { chibi: { pose, ...(pose === 'point-right' && { highlight }) } }) };
    }
    files.set(id, page(panels[index], { tour: false, label }));
    return { id, narration, page: id, ...(renderer.chibi && { chibi: { pose,
      ...(pose === 'point-right' && { highlight: { targetId: `repo-panel-${id}` } }) } }) };
  });
  return isTour ? { files, scenes, camera: { padding: 26, transitionMs: 160, kenBurns: true, panFrames: Math.round(renderer.fps * 0.4) } }
    : { files, scenes, frameConfig: { ...renderer.frame, captions: { enabled: true, style: 'clean' } } };
}
