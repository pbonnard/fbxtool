/* Cutting a car's bodywork into its panels, and getting them out again.
 *
 *   node web/test/panels.js <car.fbx> [more...]
 *
 * Which panel is which is a judgement, and a picture is the way to check it.
 * What can be held to here is everything round it: no triangle goes missing,
 * no two panels share a name, left is opposite right, asking twice changes
 * nothing, undo gives back the car, and an export read back in has every panel
 * as a part of its own, standing exactly where it stood.
 */
'use strict';

const fs = require('fs');
const os = require('os');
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

const state = (page) => page.evaluate(() => ({
  parts: window.fbxtool.partTable.map((part) => ({
    name: part.name,
    panel: !!(part.segment && part.segment.panel),
    triangles: part.triangles,
    min: [...part.min],
    max: [...part.max],
  })),
  triangles: window.fbxtool.partTable.reduce((sum, part) => sum + part.triangles, 0),
  drawn: window.fbxtool.viewer.triangleCount,
  edited: !!window.fbxtool.edits,
  status: document.getElementById('status').textContent,
}));

async function open(page, file) {
  const seen = await page.evaluate(() => window.fbxtool.loadCount);
  await page.setInputFiles('#file-input', []);
  await page.setInputFiles('#file-input', [file]);
  await page.waitForFunction((count) => window.fbxtool.loadCount > count, seen,
    { timeout: 300000 });
  await page.waitForTimeout(300);
}

/** Press a button and wait for the cut to have been made, or refused. */
async function press(page, selector) {
  await page.click(selector);
  await page.waitForFunction(
    () => !document.getElementById('status').textContent.startsWith('Looking'),
    null, { timeout: 120000 });
}

async function main() {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error('usage: node web/test/panels.js <car.fbx> [...]');
    process.exit(2);
  }
  const browser = await launch(chromium);
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  // No way to drive a native Save dialog from here; without it the page falls
  // back to the download this waits for.
  await page.addInitScript(() => { delete window.showSaveFilePicker; });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`file://${PAGE}`);
  await page.waitForFunction(() => document.body.dataset.ready === 'true', { timeout: 20000 });
  check('there is nothing to cut before a file is open',
    await page.isDisabled('#split-panels'));

  for (const file of files) {
    console.log(path.basename(file));
    await open(page, file);
    const start = await state(page);
    const from = Date.now();
    await press(page, '#split-panels');
    const took = Date.now() - from;
    const cut = await state(page);
    const panels = cut.parts.filter((part) => part.panel);
    const names = panels.map((part) => part.name);

    check('the bodywork comes apart into panels', panels.length > 1,
      `${panels.length} in ${took} ms: ${names.join(', ')}`);
    check('with every triangle still there',
      cut.triangles === start.triangles && cut.drawn === start.drawn,
      `${cut.triangles} of ${start.triangles}`);
    check('no two of them called the same, or the same as another part',
      names.every((name) => cut.parts.filter((part) => part.name === name).length === 1));
    const middle = (part) => [0, 1, 2].map((k) => (part.min[k] + part.max[k]) / 2);
    const pairs = panels.filter((part) => part.name.startsWith('Left '))
      .map((left) => [left, panels.find((right) => (
        right.name === left.name.replace('Left', 'Right')))]);
    check('and a right for every left, as far from the middle the other way',
      pairs.length > 0 && pairs.every(([left, right]) => {
        if (!right) return false;
        const apart = middle(left).map((value, k) => Math.abs(value - middle(right)[k]));
        // Apart across the car, and level with each other along it and up it.
        return apart.filter((gap) => gap > Math.max(...apart) * 0.15).length === 1;
      }), `${pairs.length} pair(s)`);

    await press(page, '#split-panels');
    const again = await state(page);
    check('cutting it twice does nothing the second time',
      again.parts.length === cut.parts.length && /nothing to cut/.test(again.status), again.status);

    // ---- out, and back in
    const renamed = await page.evaluate(() => {
      const at = window.fbxtool.partTable.findIndex((part) => part.segment.panel);
      window.fbxtool.renamePart(at, 'DOOR_TEST');
      return window.fbxtool.partTable[at].name;
    });
    const out = await state(page);
    for (const format of ['glb', 'fbx']) {
      await page.selectOption('#export-format', format);
      await page.click('#export-gltf');
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 300000 }), page.click('#export-confirm')]);
      const saved = path.join(os.tmpdir(), `fbxtool-panels-${process.pid}.${format}`);
      await download.saveAs(saved);
      const other = await browser.newPage();
      other.on('pageerror', (error) => errors.push(String(error)));
      await other.goto(`file://${PAGE}`);
      await other.waitForFunction(() => document.body.dataset.ready === 'true');
      await open(other, saved);
      const read = await state(other);
      fs.unlinkSync(saved);
      await other.close();
      check(`the .${format} holds the whole car`, read.triangles === out.triangles,
        `${read.triangles} triangles in ${read.parts.length} parts`);

      /* Measured against the car and not in units: glTF is in metres, and the
       * file this came from need not be. */
      const box = (scene) => [0, 1, 2].map((k) => [
        Math.min(...scene.parts.map((part) => part.min[k])),
        Math.max(...scene.parts.map((part) => part.max[k]))]);
      const here = box(out);
      const there = box(read);
      const place = (part, all) => [...part.min, ...part.max]
        .map((value, i) => (value - all[i % 3][0]) / ((all[i % 3][1] - all[i % 3][0]) || 1));
      const astray = out.parts.filter((part) => part.panel).filter((part) => {
        const twin = read.parts.find((one) => one.name === part.name);
        if (!twin || twin.triangles !== part.triangles) return true;
        const a = place(part, here);
        return place(twin, there).some((value, i) => Math.abs(value - a[i]) > 1e-3);
      });
      check('with each panel a part of its own, by name, where it stood', !astray.length,
        astray.length ? astray.map((part) => part.name).join(', ')
          : `${panels.length} of them, ${renamed} among them`);
    }

    // ---- a panel is a part like any other
    const pieces = await page.evaluate(() => {
      const { fbxtool } = window;
      const at = fbxtool.partTable.findIndex((part) => part.segment.panel);
      const two = [at, fbxtool.partTable.findIndex((part, i) => i > at && part.segment.panel)];
      fbxtool.mergeParts(two);
      const merged = fbxtool.partTable.findIndex((part) => part.segment.cuts);
      fbxtool.unmergePart(merged);
      return fbxtool.partTable.filter((part) => part.segment.panel).length;
    });
    check('merged and put back, they are still panels', pieces === panels.length);

    for (let i = 0; i < 10 && (await state(page)).edited; i++) {
      await page.evaluate(() => window.fbxtool.undo());
    }
    const back = await state(page);
    check('undo gives back the car as it was opened',
      !back.edited && back.parts.length === start.parts.length
      && back.triangles === start.triangles, `${back.parts.length} parts`);

    // ---- one part, pointed at
    const target = await page.evaluate((wanted) => {
      const at = window.fbxtool.partTable.findIndex((part) => part.name === wanted);
      window.fbxtool.selectPart(at);
      return at;
    }, start.parts.find((part) => !cut.parts.some((one) => (
      one.name === part.name && one.triangles === part.triangles))).name);
    await press(page, '#part-split-panels');
    const one = await state(page);
    check('a picked part is cut on its own',
      target >= 0 && one.parts.length > start.parts.length && one.triangles === start.triangles,
      one.status);
    check('and only its bodywork, as the whole car was',
      one.parts.filter((part) => part.panel).length <= panels.length);
  }

  /* The last car again, looked at from each corner. Turning it says which end is
   * the front, so the two corners at one end agree and the other two do not. */
  await open(page, files[files.length - 1]);
  const sides = [];
  for (let turn = 1; turn <= 3; turn++) {
    await page.click('#turn-button');
    await press(page, '#split-panels');
    sides.push(await page.evaluate(() => {
      const { partTable, undo } = window.fbxtool;
      // All of that side and not one panel of it: which panels a car has varies.
      const left = partTable.filter((part) => part.segment.panel && /^Left /.test(part.name));
      const at = [0, 1, 2].map((k) => left
        .reduce((sum, part) => sum + part.min[k] + part.max[k], 0) / (left.length || 1));
      undo();
      return at.map((value) => value.toFixed(3)).join(' ');
    }));
  }
  await page.click('#turn-button');
  check('turning the car round swaps its left for its right',
    new Set(sides).size === 2, sides.join(' | '));

  check('nothing was thrown along the way', !errors.length, errors.slice(0, 3).join(' | '));
  await browser.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(1); });
