import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const exec = promisify(execFile);
const repo = fileURLToPath(new URL('..', import.meta.url));
const work = await mkdtemp(join(tmpdir(), 'contentkit đóng gói '));
const fixtures = JSON.parse(await readFile(join(repo, 'fixtures/m0/slide/plan.json'), 'utf8'));
// As `styles list` orders them: `classic` first.
const styleIds = ['classic', 'copper-serif', 'electric', 'mint-pop', 'night-coral', 'organic', 'phosphor', 'plum-serif', 'poster', 'signal-orange', 'swiss'];
let providerCalls = 0;
let framePlan;
const comparePlan = {
  title: 'So sánh A và B',
  narrativeContractVersion: 1,
  musicMood: 'technology',
  hookVariants: [
    { id: 'question', text: 'Chọn A hay B tốt hơn?' },
    { id: 'result', text: 'A nhanh hơn nhưng B rẻ hơn' },
    { id: 'contrarian', text: 'Không phải lúc nào A cũng thắng' },
  ],
  selectedHook: 'question',
  sourceCoverage: [{ topic: 'So sánh A và B', frameIds: ['intro', 'verdict'] }],
  frames: [
    {
      id: 'intro', role: 'hook', layout: 'comparison', motion: 'punch', transition: 'cut',
      captionStyle: 'impact', safeZoneProfile: 'universal-short',
      presenterSegments: [
        { state: 'neutral', text: 'So sánh nhanh hai phương án.' },
        { state: 'a', text: 'Phương án A chạy nhanh.' },
        { state: 'b', text: 'Phương án B tiết kiệm.' },
      ],
      narration: 'So sánh nhanh hai phương án. Phương án A chạy nhanh. Phương án B tiết kiệm.',
      boundaryAfter: { kind: 'payoff', bridge: 'Phương án B tiết kiệm.' },
      brief: 'Hai cột so sánh A và B kèm nhãn rõ ràng.',
    },
    {
      id: 'verdict', role: 'takeaway', layout: 'cta', motion: 'calm', transition: 'fade',
      captionStyle: 'clean', safeZoneProfile: 'universal-short',
      presenterSegments: [{ state: 'neutral', text: 'Chọn A khi cần tốc độ, chọn B khi tối ưu chi phí.' }],
      narration: 'Chọn A khi cần tốc độ, chọn B khi tối ưu chi phí.',
      brief: 'Kết luận chọn phương án theo mục tiêu.',
    },
  ],
  tiktokMetadata: { title: 'So sánh A và B', hashtags: ['devnguoilao', 'anhnq41'], description: 'So sánh nhanh A và B.' },
};
const compareHtml = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
body{width:1080px;height:1920px;background:#0a0f1c;color:#fff;font-family:sans-serif;position:relative;overflow:hidden}
.board{position:absolute;left:48px;top:180px;width:984px;display:grid;grid-template-columns:1fr 1fr;gap:24px}
.choice-card{background:#152238;border-radius:24px;padding:32px}
.explainer-callout{position:absolute;left:48px;top:900px;width:984px;padding:24px;background:#152238;border-radius:16px}
.presenter-stage{position:absolute;left:0;right:0;bottom:260px;height:320px;display:flex;justify-content:center}
.presenter-stage img{height:320px;width:auto;opacity:0}
</style></head><body>
<div class="board"><div id="card-a" class="choice-card"><div class="choice-title">Phương án A</div></div><div id="card-b" class="choice-card"><div class="choice-title">Phương án B</div></div></div>
<div class="explainer-callout">So sánh trực tiếp hai lựa chọn.</div>
<div class="presenter-stage"><img id="presenter-neutral" src="assets/center.png" alt=""><img id="presenter-a" src="assets/left.png" alt=""><img id="presenter-b" src="assets/right.png" alt=""></div>
<script>const tl=gsap.timeline({paused:true});tl.to('#presenter-neutral',{opacity:1,duration:0.2});window.__timelines=window.__timelines||{};window.__timelines.main=tl;window.__hvPlayAll=()=>tl.play(0);</script>
</body></html>`;
const server = createServer(async (req, res) => {
  if (req.url === '/fixture/health') {
    res.end('{"status":"ok"}');
    return;
  }
  if (req.url === '/fixture/v1/runs' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk.toString('utf8');
    providerCalls++;
    let text;
    if (body.includes('input-to-frames')) text = JSON.stringify(comparePlan);
    else if (body.includes('narrative quality gate') || body.includes('final UI quality gate')) {
      text = JSON.stringify({ status: 'pass', fixes: [], summary: 'ok' });
    } else if (body.includes('frame-html')) text = compareHtml;
    else text = JSON.stringify(fixtures);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      run_id: `pack-smoke-${providerCalls}`,
      provider: 'demo',
      text,
    }));
    return;
  }
  res.writeHead(404).end();
});

try {
  const { stdout } = await exec(process.execPath, [join(repo, 'scripts/pack-release.mjs'), work], { cwd: work });
  const [tarball] = JSON.parse(stdout);
  const files = new Set(tarball.files.map(({ path }) => path));
  for (const path of [
    'src/app/cli.mjs', 'src/contracts/slide-plan.v1.schema.json', 'templates/editorial-vertical/assets/domain-card.png',
    'templates/editorial-chibi-vertical/assets/chibi-neutral.webp',
    'templates/editorial-chibi-vertical/assets/chibi-point-right.webp',
    'templates/editorial-chibi-vertical/examples/plan.json',
    'templates/html-tour-chibi/assets/api-summary.html',
    'templates/html-tour-chibi/assets/chibi-neutral.webp',
    'templates/html-tour-chibi/assets/chibi-point-right.webp',
    'templates/html-tour-chibi/examples/plan.json',
    'templates/slide-mixed-a/template.yaml', 'templates/slide-algorithm/script-prompt.md',
    'templates/html-tour-generated/template.yaml',
    'templates/frame-ai/template.yaml', 'templates/frame-ai/frame-html.md', 'templates/frame-ai/input-to-frames.md',
    'templates/frame-ai/design/index.html', 'templates/frame-ai/design/assets/swiss-grid.svg',
    'templates/repo-frame/design/template.json', 'templates/repo-frame/github-repo-intro.md',
    'src/services/media/frame-ai.mjs', 'src/services/media/frame-layout-audit.mjs', 'src/services/media/chibi-ad-content.mjs', 'runtime/frame-library-clock.js',
    'templates/frame-chibi/template.yaml',
    'templates/frame-chibi/script-prompt.md',
    'templates/frame-chibi/assets/api-flow.html',
    'templates/frame-chibi/assets/chibi-neutral.webp',
    'templates/frame-chibi/assets/chibi-point-right.webp',
    'templates/frame-chibi/examples/plan.json',
    'templates/frame-story-mascot/template.yaml',
    'templates/frame-story-mascot/library/pack.json',
    'templates/frame-story-mascot/library/index.html',
    'templates/frame-story-mascot/library/assets/cat-body.webp',
    'templates/chibi-profiles.json',
    'templates/chibi/compare-ab/rig/human-head.webp',
    'templates/chibi/compare-ab/views/three-quarter-left.webp',
    'templates/frame-story-mascot/plan.json',
    'runtime/vieneu-infer-batch.py', 'runtime/editorial-slides.jsx', 'runtime/render.mjs',
    'runtime/slide-flow.jsx', 'runtime/presenter.jsx', 'runtime/legacy-timeline.mjs', 'runtime/legacy/slide/index.tsx',
    'runtime/legacy/slide/adapter.mjs', 'runtime/legacy/slide/slides/Workflow.tsx', 'runtime/legacy/shared/LowerThird.tsx',
    'src/services/legacy-slides.mjs', 'src/services/slide-targets.mjs', 'templates/slide-mixed-a/stickman-prompt.md', 'runtime/exec-guard.mjs',
    'runtime/release-lock.json', 'runtime/install.sh', 'runtime/setup-media.sh', 'runtime/cache-media.py',
    'runtime/media_pins.py', 'runtime/media-requirements.txt',
    'runtime/html-tour.jsx', 'runtime/tour-camera.mjs', 'src/contracts/tour-plan.v1.schema.json',
    'runtime/tour-design/ds.css', 'src/services/media/tour-design.mjs',
    ...styleIds.flatMap((id) => ['visual-style.json', 'previews.json', 'preview-slide.jpg', 'preview-paper.jpg', 'preview-tour.jpg']
      .map((name) => `runtime/styles/${id}/${name}`)),
    'templates/frame-library/frame-compare-a-b/library/pack.json',
    'templates/frame-library/frame-decision-tree/library/compositions/decision_tree.html',
    'templates/frame-library/LICENSE-Apache-2.0', 'templates/frame-library/LICENSE-MIT-frontend-slides',
    'templates/frame-library/LICENSE-MIT-huashu-design', 'runtime/frame-library-clock.js',
    'runtime/frame.jsx', 'runtime/frame-timeline.mjs', 'src/contracts/frame-plan.v1.schema.json',
    'runtime/ads-video.jsx', 'runtime/ads-layout.mjs', 'src/contracts/ads-plan.v1.schema.json',
    'src/services/media/ads-pack.mjs', 'src/adapters/legacy/ads-plan.mjs',
    'templates/ads-vertical/template.yaml', 'templates/ads-vertical/examples/plan.json',
    'templates/ads-vertical/assets/hero-product.png', 'templates/ads-vertical/assets/detail-benefit.png',
    'templates/ads-vertical/assets/lifestyle-proof.png',
  ]) {
    assert.ok(files.has(path), `Tarball missing ${path}`);
  }
  assert.ok(![...files].some((path) => /^(fixtures|tests|scripts|\.scratch)\//.test(path)));
  const installed = join(work, 'Bộ cài');
  await mkdir(installed);
  await exec('tar', ['-xzf', join(work, tarball.filename), '--strip-components=1', '-C', installed], { cwd: work });
  await exec('bash', [join(installed, 'runtime', 'install.sh')], {
    cwd: work, env: { ...process.env, npm_config_cache: join(work, 'npm-cache') },
  });
  const lock = JSON.parse(await readFile(join(installed, 'package-lock.json'), 'utf8'));
  await exec(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    const rendererRequire = createRequire(require.resolve('@remotion/renderer'));
    assert.equal(rendererRequire('ws/package.json').version, process.argv[1]);
  `, lock.packages['node_modules/ws'].version], { cwd: installed });
  // Tour pages compile ds.css, Be Vietnam Pro and Tailwind from the installed dependencies.
  await exec(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    const { compileTourCss } = await import(process.argv[1]);
    const css = await compileTourCss('<html><body><section class="aspect-[9/16] w-[1080px]"><h1 class="ds-title">Tiêu đề</h1></section></body></html>');
    assert.match(css, /data:font\\/woff2;base64,/);
    assert.ok(css.includes('aspect-ratio: 9/16'), 'Tailwind utilities compile');
  `, pathToFileURL(join(installed, 'src', 'services', 'media', 'tour-design.mjs')).href], { cwd: work });
  await exec('chmod', ['-R', 'a-w', installed]);
  await exec(process.execPath, [join(installed, 'runtime', 'render.mjs'), 'bundle', join(work, 'bundle')], { cwd: work });
  await exec(process.execPath, [join(installed, 'runtime', 'render.mjs'), 'bundle', join(work, 'tour-bundle'), 'html-tour'], { cwd: work });
  await exec(process.execPath, [join(installed, 'runtime', 'render.mjs'), 'bundle', join(work, 'frame-bundle'), 'frame'], { cwd: work });
  await exec(process.execPath, [join(installed, 'runtime', 'render.mjs'), 'bundle', join(work, 'ads-bundle'), 'ads-video'], { cwd: work });
  const cli = join(installed, 'bin', 'contentkit');
  const run = async (args) => JSON.parse((await exec(cli, args, { cwd: work })).stdout);
  const init = await run(['init', '--dir', 'Dự án thử']);
  await appendFile(join(init.starter, 'script-prompt.md'), '\n');
  const config = ['--config', init.config];
  const check = await run(['templates', 'check', '--path', init.starter]);
  assert.equal(check.id, 'my-editorial');
  const templates = await run(['templates', 'list', ...config]);
  const { styles } = await run(['styles', 'list', ...config]);
  assert.deepEqual(styles.map(({ id }) => id), styleIds);
  for (const { id, previews } of styles) {
    for (const surface of ['slide', 'paper', 'tour']) {
      assert.equal(await realpath(previews[surface]), await realpath(join(installed, 'runtime', 'styles', id, `preview-${surface}.jpg`)));
    }
  }
  // The fonts of every style are among the installed packages.
  const { loadVisualStyle } = await import(pathToFileURL(join(installed, 'src/services/visual-styles.mjs')).href);
  const { styleFontHashes } = await import(pathToFileURL(join(installed, 'src/services/style-fonts.mjs')).href);
  for (const id of styleIds.slice(1)) assert.ok((await styleFontHashes((await loadVisualStyle(id)).tokens)).length >= 4, id);
  const libraryIds = [...files].flatMap((path) => {
    const match = /^templates\/frame-library\/([^/]+)\/template\.yaml$/.exec(path);
    return match ? [match[1]] : [];
  });
  assert.equal(libraryIds.length, 28);
  assert.deepEqual(templates.map(({ id }) => id), [
    'ads-vertical', 'editorial-chibi-vertical', 'editorial-vertical', 'frame-ai', 'frame-chibi', 'frame-story-mascot',
    'html-tour-chibi', 'html-tour-generated', 'repo-card', 'repo-frame', 'repo-tour', 'slide-algorithm', 'slide-mixed-a', check.id,
    ...libraryIds,
  ].sort((a, b) => a.localeCompare(b)));
  const compare = join(installed, 'templates', 'frame-library', 'frame-compare-a-b');
  const mascot = await run(['chibi', 'check', ...config, '--profile', 'Chibi Compare A/B']);
  assert.equal(mascot.rig, 'chibi-2d-v1');
  assert.equal(mascot.views.length, 6);
  const { profiles: chibiProfiles } = await run(['chibi', 'list', ...config]);
  for (const [alias, name] of [['chibi-bac-ha', 'Chibi Bạc Hà'], ['chibi-ho-phach', 'Chibi Hổ Phách']]) {
    const checked = await run(['chibi', 'check', ...config, '--profile', alias]);
    assert.equal(checked.name, name);
    assert.deepEqual(checked.poses, ['neutral', 'point-left', 'point-right']);
    assert.ok(chibiProfiles.some((profile) => profile.id === checked.id && profile.name === name));
  }
  assert.equal((await run(['templates', 'check', '--path', compare])).id, 'frame-compare-a-b');
  assert.match((await run(['templates', 'preview', '--template', 'frame-compare-a-b', '--chibi', 'false'])).html,
    /contentkit\.gallery\.play/u);
  framePlan = JSON.parse(await readFile(join(compare, 'plan.json'), 'utf8'));
  delete framePlan.scenes[0].chibi;
  for (const id of ['ads-vertical', 'editorial-chibi-vertical', 'frame-ai', 'frame-chibi', 'frame-story-mascot', 'html-tour-chibi',
    'repo-card', 'repo-frame', 'repo-tour']) {
    const checked = await run(['templates', 'check', '--path', join(installed, 'templates', id)]);
    assert.equal(checked.id, id);
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const initial = await readFile(init.config, 'utf8');
  await writeFile(init.config, initial.replace('http://127.0.0.1:8893', `http://127.0.0.1:${server.address().port}/fixture`));
  assert.equal((await run(['doctor', ...config])).ok, true);
  const generated = await run(['generate', ...config, '--template', check.id, '--topic', 'Tên miền ví dụ']);
  assert.equal(generated.state, 'completed');
  assert.equal((await run(['status', ...config, '--run-id', generated.id])).id, generated.id);
  assert.equal((await run(['resume', ...config, '--run-id', generated.id])).state, 'completed');
  const frame = await run(['generate', ...config, '--template', 'frame-compare-a-b', '--chibi', 'false', '--topic', 'So sánh A và B']);
  assert.equal(frame.state, 'completed');
  assert.equal((await run(['status', ...config, '--run-id', frame.id])).presentation.chibi, false);
  // 1 call for starter slide + 5 calls for frame-compare-a-b (plan + story + 2 html + review)
  assert.equal(providerCalls, 6);
  console.log(`Installed tarball smoke passed (${tarball.filename}, ${files.size} files)`);
} finally {
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  try {
    await exec('chmod', ['-R', 'u+w', work]);
  } finally {
    await rm(work, { force: true, recursive: true });
  }
}
