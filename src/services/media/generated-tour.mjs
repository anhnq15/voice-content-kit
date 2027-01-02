import { load } from 'cheerio';
import { prepareTourPack } from './tour-pack.mjs';
import { injectTourDesign } from './tour-design.mjs';
import { LONG_MAX_TOUR_PAGES } from '../content-modes.mjs';

export const tourPageId = 'generated-page';
/** One 9:16 tile of a generated page. The page stacks its tiles vertically. */
export const TOUR_TILE = Object.freeze({ width: 1080, height: 1920 });
export const tourViewport = TOUR_TILE;
const maxPageBytes = 100_000;
const maxTiles = 14;
const elementId = /^[a-z][a-z0-9-]{0,63}$/u;
const legacyTileId = /^tile-\d+$/u;

export function tourPageIdFor(pageIndex) {
  return pageIndex === 0 ? tourPageId : `${tourPageId}-${pageIndex + 1}`;
}

/** Viewport of a page with `tileCount` stacked 1080x1920 tiles. */
export function tourViewportFor(tileCount) {
  return { width: TOUR_TILE.width, height: TOUR_TILE.height * tileCount };
}

/**
 * Validate an AI-written Tour page and prepare its offline snapshot. The
 * design layer (ds.css, Be Vietnam Pro, compiled Tailwind) joins the page
 * before the sanitizer runs, so compiled utilities obey the same URL rules.
 *
 * A page is a column of 9:16 tiles, each a `section[data-tour-tile]` with a
 * unique lowercase ID. Pages written with the legacy prompt mark tiles as
 * `section#tile-N`; those are stamped with data-tour-tile here.
 */
/** Compact count as the legacy repo badges print it: 352271 → 352.3k, 29872 → 29.9k. */
export function compactCount(value) {
  if (!Number.isFinite(value)) return null;
  if (value < 1000) return String(value);
  const [divisor, suffix] = value >= 1e6 ? [1e6, 'M'] : [1e3, 'k'];
  return `${(value / divisor).toFixed(1).replace(/\.0$/u, '')}${suffix}`;
}

/**
 * Repo mode (legacy gen-html-page --repo): the first tile is the GitHub intro,
 * with the GitHub mark, the exact owner/repo and the source's star and fork counts.
 */
function assertRepositoryIntro($, repo) {
  const first = $('[data-tour-tile]').first();
  if (!first.find('.github-intro').length || !first.find('.github-repo-name').length || !first.find('svg').length) {
    throw new Error('GitHub repo input requires the first tile to contain .github-intro, .github-repo-name, and an inline <svg> GitHub mark');
  }
  const name = first.find('.github-repo-name').first().text().trim();
  if (repo.displayName && name.toLowerCase() !== repo.displayName.toLowerCase()) {
    throw new Error(`GitHub intro tile must name the repository ${repo.displayName}, not ${name}`);
  }
  const text = first.text().replace(/\s+/gu, ' ');
  const counts = [['stars', repo.stars], ['forks', repo.forks]].filter(([, value]) => Number.isSafeInteger(value));
  if (counts.some(([, value]) => !text.toLowerCase().includes(compactCount(value).toLowerCase()))) {
    throw new Error(`GitHub intro tile must show ${counts.map(([label, value]) => `${compactCount(value)} ${label}`).join(' and ')} from the source`);
  }
}

/** `tokens` are those of the visual style of the run, missing for `classic`. */
export async function generatedTourPage(html, { theme, repo, contentMode = 'short', tokens } = {}) {
  const isLong = contentMode === 'long';
  const maxAllowedTiles = isLong ? maxTiles * LONG_MAX_TOUR_PAGES : maxTiles;
  const maxAllowedBytes = isLong ? maxPageBytes * LONG_MAX_TOUR_PAGES : maxPageBytes;
  if (typeof html !== 'string' || Buffer.byteLength(html) > maxAllowedBytes
      || !/^\s*(?:<!doctype html>\s*)?<html[\s>]/iu.test(html) || !/<\/html>\s*$/iu.test(html)) {
    throw new Error(`Tour page must be a complete HTML document under ${Math.round(maxAllowedBytes / 1000)} KB`);
  }
  const unsafeStat = findUnsafeAtomicStatRow(html);
  if (unsafeStat) {
    throw new Error(`unsafe stat row: atomic metric "${unsafeStat.metric}" sits beside qualifier "${unsafeStat.qualifier}". `
      + 'Move the qualifier below the metric so both remain inside the 950px safe width.');
  }
  const source = load(html);
  if (!source('section[data-tour-tile]').length) {
    source('section[id]').filter((_, element) => legacyTileId.test(element.attribs.id)).attr('data-tour-tile', '');
  }
  const rawTileElements = source('[data-tour-tile]').toArray();
  const seenIds = new Set();
  for (const element of rawTileElements) {
    const node = source(element);
    const id = node.attr('id');
    if (element.name !== 'section' || !id || !elementId.test(id) || seenIds.has(id) || source(`[id="${id}"]`).length !== 1
      || !node.closest('body').length || node.parents('[data-tour-tile]').length || !node.text().trim()) {
      throw new Error('Each Tour tile must be a separate, nonempty section with a unique lowercase ID');
    }
    seenIds.add(id);
  }
  if (rawTileElements.length < 2 || rawTileElements.length > maxAllowedTiles) {
    throw new Error(`Tour page requires 2 to ${maxAllowedTiles} tiles`);
  }
  if (repo) assertRepositoryIntro(source, repo);

  const pages = new Map();
  const pageViewports = new Map();
  const targets = new Map();
  const tiles = [];

  if (!isLong || rawTileElements.length <= maxTiles) {
    const designed = await injectTourDesign(source.html(), theme, { tokens });
    const baked = prepareTourPack({ [tourPageId]: 'generated.html' }, new Map([['generated.html', Buffer.from(designed)]]));
    const pageHtml = baked.get(tourPageId);
    pages.set(tourPageId, pageHtml);
    const $ = load(pageHtml);
    const vp = tourViewportFor(rawTileElements.length);
    pageViewports.set(tourPageId, vp);
    $('[data-tour-tile]').each((indexInPage, element) => {
      const node = $(element);
      const id = node.attr('id');
      const children = node.find('[id]').map((__, child) => $(child).attr('id')).get().filter((child) => elementId.test(child));
      tiles.push({ id, children, pageId: tourPageId, indexInPage, viewport: vp });
      targets.set(`#${id}`, node.text().trim().replace(/\s+/gu, ' ').slice(0, 360));
    });
    return { pages, pageViewports, targets, tiles, viewport: vp };
  }

  // Long mode with > 14 tiles: paginate into <= 14-tile pages so every page stays under Chromium's 32,768 px limit.
  const allIds = rawTileElements.map((el) => source(el).attr('id'));
  const totalPages = Math.ceil(allIds.length / maxTiles);
  for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
    const chunkIds = new Set(allIds.slice(pageIdx * maxTiles, (pageIdx + 1) * maxTiles));
    const pageDoc = load(source.html());
    pageDoc('[data-tour-tile]').each((_, el) => {
      if (!chunkIds.has(pageDoc(el).attr('id'))) pageDoc(el).remove();
    });
    // Drop empty scene wrappers left after pruning tiles belonging to other pages.
    pageDoc('article.scene').each((_, el) => {
      if (!pageDoc(el).find('[data-tour-tile]').length) pageDoc(el).remove();
    });
    const pageHtmlSource = pageDoc.html();
    if (Buffer.byteLength(pageHtmlSource) > maxPageBytes) {
      throw new Error(`Tour page ${pageIdx + 1} exceeds 100 KB after pagination`);
    }
    const pageId = tourPageIdFor(pageIdx);
    const filename = `${pageId}.html`;
    const designed = await injectTourDesign(pageHtmlSource, theme, { tokens });
    const baked = prepareTourPack({ [pageId]: filename }, new Map([[filename, Buffer.from(designed)]]));
    const bakedHtml = baked.get(pageId);
    pages.set(pageId, bakedHtml);
    const vp = tourViewportFor(chunkIds.size);
    pageViewports.set(pageId, vp);
    const $ = load(bakedHtml);
    $('[data-tour-tile]').each((indexInPage, element) => {
      const node = $(element);
      const id = node.attr('id');
      const children = node.find('[id]').map((__, child) => $(child).attr('id')).get().filter((child) => elementId.test(child));
      tiles.push({ id, children, pageId, indexInPage, viewport: vp });
      targets.set(`#${id}`, node.text().trim().replace(/\s+/gu, ' ').slice(0, 360));
    });
  }
  return { pages, pageViewports, targets, tiles, viewport: pageViewports.get(tourPageId) };
}

/** Text of the first h1–h3 of the first tile; undefined when the tile has none. */
export function tourHeadline(pages) {
  const $ = load(pages.get(tourPageId) ?? '');
  return $('[data-tour-tile]').first().find('h1, h2, h3').first().text().trim().replace(/\s+/gu, ' ') || undefined;
}

/**
 * The theme of the next run: round-robin over `tourThemes` by the template's earlier runs. `terminal` asks for a
 * `$ command` line on every tile, so a source without a command skips it: the writer would make the commands up.
 */
export function tourThemeFor(manifest, previousRuns = 0, { hasCommands = true } = {}) {
  const all = manifest.tourThemes?.length ? manifest.tourThemes : [manifest.tourTheme];
  const usable = hasCommands ? all : all.filter((theme) => theme !== 'terminal');
  const themes = usable.length ? usable : all;
  return themes[Math.abs(Math.trunc(previousRuns)) % themes.length];
}

// Ported from legacy src/voice/html-layout.mjs (87f26b2).
const textContent = (html) =>
  html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const ATOMIC_MEASUREMENT_RE =
  /\d(?:[\d.,]*\d)?\s*(?:kb|mb|gb|tb|ms|fps|hz|khz|mhz|ghz|%|×)(?:\b|$)/i;

// A metric that already contains its measurement unit is wide and must not
// share a baseline row with another qualifier. Keeping the qualifier below is
// deterministic and avoids relying on the model to estimate rendered width.
export const findUnsafeAtomicStatRow = (html) => {
  const rows = html.matchAll(
    /<div\b[^>]*class=["'][^"']*\bitems-baseline\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi,
  );
  for (const row of rows) {
    const body = row[1];
    const metric = body.match(
      /<[^>]*class=["'][^"']*\bds-stat\b[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i,
    );
    const qualifier = body.match(
      /<[^>]*class=["'][^"']*\bds-stat__unit\b[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i,
    );
    if (!metric || !qualifier) continue;
    const metricText = textContent(metric[1]);
    if (ATOMIC_MEASUREMENT_RE.test(metricText)) {
      return { metric: metricText, qualifier: textContent(qualifier[1]) };
    }
  }
  return null;
};

export async function attachGeneratedTour(template, html, { theme = template.manifest.tourTheme, contentMode = 'short', tokens } = {}) {
  const { pages, pageViewports, targets, tiles, viewport } = await generatedTourPage(html, { theme, contentMode, tokens });
  return {
    ...template,
    tourTheme: theme,
    assetIds: new Set([...pages.keys()]),
    tourPages: pages,
    tourPageViewports: pageViewports,
    tourTargets: targets,
    tourTiles: tiles,
    tourViewport: viewport,
  };
}

export function mapGeneratedTourPlan(plan, template) {
  if (!Array.isArray(plan?.scenes) || !plan.camera || typeof plan.camera !== 'object') return plan;
  const selectors = new Set(plan.scenes.map((scene) => scene?.focus?.selector));
  if (selectors.size < 2) throw new Error('Generated Tour camera needs at least two tiles');
  const defaultViewport = template.tourViewport ?? tourViewportFor(template.tourTiles?.length ?? 1);
  const tileMeta = new Map((template.tourTiles ?? []).map((tile, idx) => [tile.id, { ...tile, globalIndex: idx }]));
  return {
    ...plan,
    // Each scene shows one whole tile: no padding, hard cuts between tiles.
    camera: { ...plan.camera, padding: 0, theme: template.tourTheme ?? template.manifest.tourTheme },
    scenes: plan.scenes.map((scene) => {
      const selector = scene?.focus?.selector;
      if (!template.tourTargets.has(selector)) throw new Error('Camera selector must name a generated Tour tile');
      if (Object.keys(scene.focus).length !== 1 || 'page' in scene || 'viewport' in scene || 'tileId' in scene) {
        throw new Error('Generated Tour camera must select a tile ID. Page geometry is measured during render.');
      }
      const tileId = selector.slice(1);
      const meta = tileMeta.get(tileId);
      const pageId = meta?.pageId ?? tourPageId;
      const viewport = meta?.viewport ?? template.tourPageViewports?.get(pageId) ?? defaultViewport;
      const indexInPage = meta?.indexInPage ?? meta?.globalIndex ?? 0;
      return {
        ...scene,
        page: pageId,
        viewport,
        tileId,
        focus: { selector, x: 0, y: indexInPage * TOUR_TILE.height, ...TOUR_TILE },
      };
    }),
  };
}

/**
 * The [HTML OUTLINE] block of the legacy camera prompt: one `[sN]` tag per
 * tile, in page order, with the start of its visible text.
 */
export function tourOutline(template) {
  const byTag = new Map();
  const lines = (template.tourTiles ?? []).map(({ id }, index) => {
    const tag = `s${index + 1}`;
    byTag.set(tag, id);
    const text = (template.tourTargets.get(`#${id}`) ?? '').slice(0, 80).replaceAll('"', "'");
    return `[${tag}]  section#${id}  "${text}"`;
  });
  return { text: lines.join('\n'), byTag };
}

const sceneId = (value, fallback) => {
  const id = String(value ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/gu, '').replace(/đ/gu, 'd')
    .replace(/[^a-z0-9-]+/gu, '-').replace(/^[^a-z]+/u, '').replace(/-+$/u, '').slice(0, 64);
  return elementId.test(id) ? id : fallback;
};

/**
 * A repository Tour opens on the browser intro and labels repo #1, as legacy
 * inject-repo-pages.mjs wrote them. Values in the answer win over the defaults.
 */
function repositoryIntro(legacy, repo) {
  if (!repo?.displayName) return {};
  const [owner, name] = repo.displayName.split('/');
  const url = repo.url ?? `https://github.com/${repo.displayName}`;
  return {
    browserIntro: { url, title: repo.displayName, durationSeconds: 5.2, ...legacy.browserIntro },
    repoLabels: legacy.repoLabels ?? { 1: { owner, repo: name } },
  };
}

/**
 * Turn the legacy camera answer of camera-prompt.md (title, tiktok*, segments
 * with anchorTag) into the kit camera plan that mapGeneratedTourPlan reads.
 */
export function mapLegacyCameraPlan(legacy, template, { repo } = {}) {
  const { byTag } = tourOutline(template);
  const tiles = new Set((template.tourTiles ?? []).map(({ id }) => id));
  const seen = new Set();
  const tileFor = (segment) => {
    for (const tag of [segment.anchorTag, segment.fallbackTag]) {
      if (byTag.has(tag)) return byTag.get(tag);
      // A tile ID in place of an outline tag still names one tile.
      const id = String(tag ?? '').replace(/^#/u, '');
      if (tiles.has(id)) return id;
    }
    throw new Error(`Camera segment ${segment.id} must anchor to an outline tile tag`);
  };
  const title = String(legacy.tiktokTitle || legacy.title || '').trim();
  return {
    schemaVersion: 1, language: 'vi', narration: { language: 'vi' },
    metadata: {
      title, description: String(legacy.tiktokDescription || title).trim(),
      hashtags: [...new Set((legacy.tiktokHashtags ?? []).map((tag) => `#${String(tag).trim().replace(/^#/u, '')}`))],
    },
    camera: { padding: 0, transitionMs: 800, kenBurns: true },
    ...(legacy.contentPoints !== undefined && { contentPoints: legacy.contentPoints }),
    ...repositoryIntro(legacy, repo),
    scenes: legacy.segments.map((segment, index) => {
      let id = sceneId(segment.id, `scene-${index + 1}`);
      if (seen.has(id)) id = `scene-${index + 1}`;
      seen.add(id);
      return {
        id, narration: segment.narration,
        ...(segment.caption && { caption: segment.caption }),
        ...(segment.scene && { group: String(segment.scene).slice(0, 100) }),
        ...Object.fromEntries(['motion', 'emphasis', 'annotation', 'lineFocus', 'chibi', 'role', 'pointIds']
          .filter((key) => segment[key] !== undefined).map((key) => [key, segment[key]])),
        focus: { selector: `#${tileFor(segment)}` },
      };
    }),
  };
}
