import { posix, sep } from 'node:path';
import { load } from 'cheerio';
import postcss from 'postcss';
import parseValue from 'postcss-value-parser';

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.avif': 'image/avif',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};
const TAGS = new Set(('html head body title meta link style main section article header footer nav aside ' +
  'div span p h1 h2 h3 h4 h5 h6 a img figure figcaption picture ul ol li dl dt dd ' +
  'table caption colgroup col thead tbody tfoot tr td th small strong b em i s u mark ' +
  'code pre kbd samp var blockquote cite q abbr sub sup time br hr wbr ' +
  // Inline vector marks such as the GitHub logo. foreignObject, use, image and script stay out.
  'svg g path circle rect ellipse line polyline polygon').split(' '));
const ATTRIBUTES = new Set(('id class style title lang dir role width height alt align valign ' +
  'colspan rowspan span start reversed scope datetime translate hidden ' +
  'xmlns viewBox d fill stroke stroke-width stroke-linecap stroke-linejoin fill-rule clip-rule opacity ' +
  'cx cy r rx ry x y x1 y1 x2 y2 points').split(' '));
// The Tour design layer inlines its own fonts. Font data cannot reach the network.
const FONT_DATA_URL = /^data:font\/woff2;base64,[A-Za-z0-9+/]+={0,2}$/;
const LOCAL_PATH = /^[A-Za-z0-9._ /-]+$/;
const MAX_PREPARED_BYTES = 96_000_000;
const CSP = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const STATIC_CSS = '*, *::before, *::after { animation: none !important; transition: none !important; }' +
  // Pages taller than the frame keep their scroll height but never paint a scrollbar.
  'html, body { scrollbar-width: none; } html::-webkit-scrollbar, body::-webkit-scrollbar { display: none; width: 0; height: 0; }' +
  '[data-contentkit-line] { background: #794d14 !important; color: #fff !important; }' +
  '[data-contentkit-emphasis] { box-shadow: inset 0 0 0 4px #ffd575, inset 0 0 32px #fdb35755 !important; }' +
  '[data-contentkit-hidden] { visibility: hidden !important; opacity: 0 !important; }';

function fail(owner, reason) {
  throw new Error(`Tour pack ${owner}: ${reason}`);
}

export function prepareTourPack(assets, snapshot) {
  const files = new Map(Object.values(assets).map((file) => [file.split(sep).join('/'), snapshot.get(file)]));
  const styles = new Map();
  const urls = new Map();
  const pages = new Map();
  let budget = 0;
  function spend(text) {
    budget += Buffer.byteLength(text);
    if (budget > MAX_PREPARED_BYTES) fail('assets', 'expanded assets exceed the offline snapshot limit');
    return text;
  }

  function resolveAsset(owner, path) {
    if (!path || !LOCAL_PATH.test(path) || path.startsWith('/') || path.trim() !== path) {
      fail(owner, `expected a relative snapshot asset: ${path}`);
    }
    const name = posix.join(posix.dirname(owner), path);
    if (!files.get(name)?.length) fail(owner, `missing snapshot asset: ${path}`);
    return name;
  }

  function dataUrl(owner, path, imageOnly = false) {
    const name = resolveAsset(owner, path);
    const mime = MIME[posix.extname(name).toLowerCase()];
    if (!mime || (imageOnly && !mime.startsWith('image/'))) fail(owner, `unsupported snapshot asset: ${path}`);
    if (!urls.has(name)) urls.set(name, `data:${mime};base64,${files.get(name).toString('base64')}`);
    return spend(urls.get(name));
  }

  function rewriteUrls(owner, value) {
    const parsed = parseValue(value);
    parsed.walk((node) => {
      if (node.type !== 'function') return;
      const name = node.value.toLowerCase();
      if (name.includes('\\') || ['image-set', '-webkit-image-set', 'image', 'src', 'local', 'expression'].includes(name)) {
        fail(owner, `unsupported CSS function: ${name}`);
      }
      if (name !== 'url') return;
      const items = node.nodes.filter(({ type }) => type !== 'space');
      if (node.unclosed || items.length !== 1 || !['string', 'word'].includes(items[0].type) || items[0].unclosed) {
        fail(owner, 'invalid CSS url()');
      }
      if (FONT_DATA_URL.test(items[0].value)) return false;
      node.nodes = [{ type: 'string', quote: '"', value: dataUrl(owner, items[0].value) }];
      return false;
    });
    return parsed.toString();
  }

  function stylesheet(name, parents) {
    if (parents.includes(name) || parents.length >= 12) fail(name, 'stylesheet import cycle or depth limit');
    if (!styles.has(name)) {
      styles.set(name, transformCss(name, files.get(name).toString('utf8'), [...parents, name]));
    }
    return spend(styles.get(name));
  }

  function transformCss(owner, source, parents, inline = false) {
    // Parse inline declarations using a wrapper, which must remain the only rule.
    const root = postcss.parse(inline ? `x{${source}}` : source, { from: owner });
    if (inline && (root.nodes.length !== 1 || root.first.selector !== 'x' ||
        root.first.nodes.some(({ type }) => !['decl', 'comment'].includes(type)))) {
      fail(owner, 'invalid style attribute');
    }
    root.walkDecls((decl) => {
      decl.value = rewriteUrls(owner, decl.value);
      delete decl.raws.value;
    });
    root.walkAtRules((rule) => {
      if (rule.name.includes('\\')) fail(owner, 'escaped CSS at-rule is unsupported');
      if (rule.name.toLowerCase() !== 'import') {
        rule.params = rewriteUrls(owner, rule.params);
        return;
      }
      let path = parseValue(rule.params).nodes;
      if (path.length === 1 && path[0].type === 'function' && path[0].value.toLowerCase() === 'url' && !path[0].unclosed) {
        path = path[0].nodes.filter(({ type }) => type !== 'space');
      }
      if (path.length !== 1 || !['string', 'word'].includes(path[0].type) || path[0].unclosed) {
        fail(owner, 'expected an unconditional local CSS import');
      }
      const name = resolveAsset(owner, path[0].value);
      if (posix.extname(name).toLowerCase() !== '.css') fail(owner, `expected a CSS import: ${path[0].value}`);
      rule.replaceWith(postcss.parse(stylesheet(name, parents)).nodes);
    });
    const text = inline ? root.first.nodes.map((node) => node.toString()).join(';') : root.toString();
    return text.replace(/<\/style/gi, '<\\/style');
  }

  for (const [id, file] of Object.entries(assets)) {
    const name = file.split(sep).join('/');
    if (posix.extname(name).toLowerCase() !== '.html') continue;
    if (!files.get(name)?.length) fail(name, 'empty HTML page');
    const $ = load(files.get(name).toString('utf8'));
    $('*').each((_, element) => {
      const tag = element.name;
      const node = $(element);
      if (!TAGS.has(tag)) fail(name, `unsupported element <${tag}>`);
      if (tag === 'meta') {
        if (element.attribs['http-equiv']) fail(name, 'meta http-equiv is unsupported');
        node.remove();
        return;
      }
      if (tag === 'link') {
        const href = element.attribs.href;
        if (element.attribs.rel?.toLowerCase() !== 'stylesheet' || !href ||
            Object.keys(element.attribs).some((key) => !['rel', 'href', 'media', 'type'].includes(key))) {
          fail(name, 'only local stylesheet links are supported');
        }
        const path = resolveAsset(name, href);
        if (posix.extname(path).toLowerCase() !== '.css') fail(name, `expected a stylesheet: ${href}`);
        const style = $('<style></style>').text(stylesheet(path, []));
        if (element.attribs.media) style.attr('media', element.attribs.media);
        node.replaceWith(style);
        return;
      }
      for (const [key, value] of Object.entries(element.attribs)) {
        if (key.startsWith('data-contentkit-')) fail(name, `reserved attribute ${key}`);
        if (tag === 'img' && key === 'src') node.attr(key, dataUrl(name, value, true));
        else if (tag === 'a' && key === 'href' && value.startsWith('#')) node.removeAttr(key);
        else if (key === 'style') node.attr(key, transformCss(name, value, [], true));
        else if (!ATTRIBUTES.has(key) && !key.startsWith('aria-') && !key.startsWith('data-')) {
          fail(name, `unsupported <${tag}> attribute ${key}`);
        }
      }
      if (tag === 'img' && !element.attribs.src) fail(name, 'an image requires a snapshot asset');
      if (tag === 'style') node.text(transformCss(name, node.text(), []));
    });
    $('head').prepend($('<meta>').attr({ 'http-equiv': 'Content-Security-Policy', content: CSP }));
    $('head').prepend($('<meta>').attr('charset', 'utf-8'));
    $('head').append($('<style>').text(STATIC_CSS));
    pages.set(id, spend($.html()));
  }
  if (!pages.size) fail('assets', 'at least one HTML page is required');
  return pages;
}

export function resolveTourScenes(plan, template, location, { preparePages = false } = {}) {
  const pages = new Map();
  const selectors = new Map();
  const renderer = template.manifest.renderer;
  const hasPresenter = plan.scenes.some(({ chibi }) => chibi);
  if (hasPresenter && !renderer.chibi) throw new Error(`${location}/scenes/chibi requires template renderer/chibi`);
  if (plan.camera.padding * 2 >= Math.min(renderer.width, renderer.height)) {
    throw new Error(`${location}/camera/padding leaves no room for the focus box`);
  }
  const scenes = plan.scenes.map((scene, index) => {
    const field = `${location}/scenes/${index}`;
    const html = template.tourPages.get(scene.page);
    if (html === undefined) throw new Error(`${field}/page is not a snapshot HTML page`);
    const { focus, viewport, chibi } = scene;
    if (focus.x + focus.width > viewport.width || focus.y + focus.height > viewport.height) {
      throw new Error(`${field}/focus leaves the snapshot viewport`);
    }
    if (scene.cursor && [scene.cursor.from, scene.cursor.to].some(({ x, y }) => x >= viewport.width || y >= viewport.height)) {
      throw new Error(`${field}/cursor leaves the snapshot viewport`);
    }
    if ((scene.lineFocus || scene.emphasis) && !focus.selector) {
      throw new Error(`${field}/focus/selector is required for line focus or emphasis`);
    }
    // A targetId highlight is measured in Chromium before render; a box must stay within the focus.
    const box = chibi?.highlight && 'x' in chibi.highlight ? chibi.highlight : null;
    if (box && (box.x < focus.x || box.y < focus.y
      || box.x + box.width > focus.x + focus.width || box.y + box.height > focus.y + focus.height)) {
      throw new Error(`${field}/chibi/highlight must stay within the camera focus`);
    }
    if (!focus.selector) return scene;
    if (!pages.has(scene.page)) pages.set(scene.page, load(html));
    const $ = pages.get(scene.page);
    const key = JSON.stringify([scene.page, focus.selector]);
    if (!selectors.has(key)) {
      let match;
      try {
        match = $('body').find(focus.selector);
      } catch (error) {
        throw new Error(`${field}/focus/selector cannot be parsed`, { cause: error });
      }
      if (match.length !== 1 || match[0].name === 'style') {
        throw new Error(`${field}/focus/selector must match one snapshot element`);
      }
      const id = match.attr('data-contentkit-focus') ?? scene.id;
      match.attr('data-contentkit-focus', id);
      selectors.set(key, id);
    }
    if (scene.lineFocus) {
      const target = pages.get(scene.page)(focus.selector);
      const lines = target.find('[data-line]');
      const plain = target.is('pre') ? target : target.find('pre').first();
      if (scene.lineFocus.some((line) => lines.length ? !lines.filter(`[data-line="${line}"]`).length
        : line > plain.text().split('\n').length || !plain.length)) {
        throw new Error(`${field}/lineFocus names a missing code line in the focus element`);
      }
    }
    return { ...scene, focusId: selectors.get(key) };
  });
  if (!preparePages) return;
  const files = new Map();
  for (const id of new Set(scenes.map(({ page }) => page))) {
    const $ = pages.get(id) ?? load(template.tourPages.get(id));
    if (plan.camera.theme) $('body').attr('data-theme', plan.camera.theme);
    files.set(id, $.html());
  }
  return { scenes, files };
}
