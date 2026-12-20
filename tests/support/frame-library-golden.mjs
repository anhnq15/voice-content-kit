// Compare a Frame library pack, filled with its pack.json sample, against the
// golden frames shot from the legacy pack (scripts/capture-legacy-golden.mjs frame-library).
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { frameSamplePage } from '../../src/services/media/frame-library.mjs';
import { capturePage, kitClockSeek } from './page-capture.mjs';
import { diffImage, readGolden, ssim } from './visual.mjs';

export async function compareLibraryPack(browser, template, goldenDir, outDir, { threshold = 0.90, chibiImages } = {}) {
  const golden = await readGolden(goldenDir);
  await mkdir(outDir, { recursive: true });
  const page = join(outDir, 'page.html');
  await writeFile(page, frameSamplePage(template, { chibiImages }));
  const shots = await capturePage(browser, pathToFileURL(page).href, golden.frames.map(({ seconds }) => seconds), outDir, {
    seek: kitClockSeek, name: (_time, index) => `kit-${golden.frames[index].file}`,
  });
  const results = [];
  for (const [index, { frame, seconds, file, knownDifference }] of golden.frames.entries()) {
    const expected = resolve(goldenDir, file);
    const score = await ssim(shots[index], expected);
    const result = { frame, seconds, ssim: score, ...(knownDifference && { knownDifference }) };
    if (score < threshold) result.diff = await diffImage(shots[index], expected, join(outDir, `diff-${file}`));
    results.push(result);
  }
  return results;
}
