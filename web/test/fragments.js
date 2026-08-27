/* A model split into many numbered `.obj` fragments, which is how a raw
 * per-part OBJ dump arrives — see objmerge.js for why this needs its own
 * path through the drop handler rather than the existing multi-format
 * picker, which was built for a handful of files that are each a COMPLETE
 * alternate save of the same scene.
 *
 *   node web/test/fragments.js
 *
 * No model file is needed on the command line: the fragments are synthetic,
 * built here, one triangle each and no shared vertices, so a correct merge
 * is a triangle count to add up rather than a shape to eyeball.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { launch } = require('./chromium');

const ROOT = path.resolve(__dirname, '..', '..');
const PAGE = path.join(ROOT, 'web', 'dist', 'fbxview.html');

let failures = 0;

function check(label, condition, detail = '') {
  if (!condition) failures++;
  console.log(`  ${condition ? 'ok  ' : 'FAIL'} ${label}${detail ? `  — ${detail}` : ''}`);
}

/** One fragment: a single triangle, offset so no two fragments share space,
 * named the way a real per-part export numbers them. */
function fragment(stem, index) {
  const x = index * 10;
  const text = `o ${stem}_${index}\n`
    + `v ${x} 0 0\nv ${x + 1} 0 0\nv ${x} 1 0\n`
    + 'f 1 2 3\n';
  return { name: `${stem}_${index}.obj`, data: Array.from(Buffer.from(text)) };
}

function dropFiles(page, files) {
  return page.evaluate((list) => {
    const event = new Event('drop', { bubbles: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: { items: [], files: list.map((f) => new File([new Uint8Array(f.data)], f.name)) },
    });
    document.dispatchEvent(event);
  }, files);
}

async function main() {
  if (!fs.existsSync(PAGE)) {
    console.error(`${PAGE} is missing — run: python3 web/build.py`);
    process.exit(2);
  }

  const browser = await launch(chromium);
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`file://${PAGE}`);
  await page.waitForFunction(() => document.body.dataset.ready === 'true', { timeout: 20000 });

  /* Six fragments, one triangle each, no .mtl anywhere — at or above
   * objmerge's MIN_GROUP, so this is the "per-part dump" shape rather than a
   * couple of alternate saves. Without the merge, main.js's multi-format
   * picker would keep the single richest file — one triangle — and drop the
   * other five; a correct merge sees all six. */
  console.log('six numbered fragments, dropped together');
  const six = Array.from({ length: 6 }, (_, i) => fragment('model', i));
  const before = await page.evaluate(() => window.fbxtool.loadCount);
  await dropFiles(page, six);
  await page.waitForFunction((seen) => window.fbxtool.loadCount > seen, before,
    { timeout: 60000 });
  await page.waitForTimeout(600);
  const merged = await page.evaluate(() => ({
    name: window.fbxtool.doc && window.fbxtool.doc.fileName,
    triangles: window.fbxtool.viewer.triangleCount,
  }));
  check('the merged file is opened, named after the shared stem',
    merged.name === 'model.obj', String(merged.name));
  check('every fragment\'s triangle made it in, not just the richest one\'s',
    merged.triangles === 6, `${merged.triangles} triangle(s)`);

  /* Two fragments — below MIN_GROUP — are left to the existing picker, which
   * keeps the richer of two candidates and does not merge them. This is the
   * regression check: the new grouping must not swallow the case main.js
   * already handled (a couple of alternate saves of the same scene). */
  console.log('\ntwo numbered files — too few to be a fragment dump');
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.ready === 'true', { timeout: 20000 });
  const two = [fragment('lod', 0), fragment('lod', 1)];
  const before2 = await page.evaluate(() => window.fbxtool.loadCount);
  await dropFiles(page, two);
  await page.waitForFunction((seen) => window.fbxtool.loadCount > seen, before2,
    { timeout: 60000 });
  await page.waitForTimeout(600);
  const unmerged = await page.evaluate(() => ({
    name: window.fbxtool.doc && window.fbxtool.doc.fileName,
    triangles: window.fbxtool.viewer.triangleCount,
  }));
  check('one of the two is opened on its own, not merged into a synthetic file',
    unmerged.name === 'lod_0.obj' || unmerged.name === 'lod_1.obj', String(unmerged.name));
  check('and it is that one file\'s single triangle',
    unmerged.triangles === 1, `${unmerged.triangles} triangle(s)`);

  check('no page errors', errors.length === 0, errors.join(' | ') || 'clean');
  await browser.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
