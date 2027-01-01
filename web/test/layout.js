/* Where the page's controls are, at the window sizes they are used at.
 *
 *   node web/test/layout.js samples/scene_parts.fbx
 *
 * Nothing else here looks at the page as a page: a script presses a button by
 * its id wherever it has ended up. So a class that gave a control a `display`
 * of its own, which outranks `hidden`, showed lamps and a clip on every model
 * that had neither, and every test passed.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { launch } = require('./chromium');

const ROOT = path.resolve(__dirname, '..', '..');
const PAGE = path.join(ROOT, 'web', 'dist', 'fbxview.html');
const SIZES = [[1920, 1000], [1440, 900], [1280, 720], [1000, 800], [768, 900], [390, 800],
  [390, 800, 'touch'], [820, 1180, 'touch']];
/** What only some files bring: a game car's skins, clips, lamps and shaders. */
const SOMETIMES = ['skin-select', 'anim-select', 'anim-controls', 'lights-label', 'shaders-label'];

let failures = 0;

function check(label, condition, detail = '') {
  if (!condition) failures++;
  console.log(`  ${condition ? 'ok  ' : 'FAIL'} ${label}${detail ? `  — ${detail}` : ''}`);
}

/** What is drawn past the edge of where it belongs, and what lies on what. */
const faults = () => {
  const shown = (el) => el.checkVisibility() && el.getBoundingClientRect().width > 0;
  const name = (el) => el.id || el.getAttribute('aria-label') || el.className;
  const stage = document.getElementById('stage').getBoundingClientRect();
  const out = [];
  for (const el of document.querySelectorAll('.bar :is(button, select), .viewport-controls :is(button, select, input), .readouts :is(p, button, select)')) {
    if (!shown(el)) continue;
    const box = el.getBoundingClientRect();
    const right = el.closest('.bar') ? window.innerWidth : stage.right;
    if (box.left < -0.5 || box.right > right + 0.5) out.push(`${name(el)} runs off`);
  }
  const blocks = [...document.querySelectorAll('.group, .view-toggle, .part-info, .mesh-info')].filter(shown);
  blocks.forEach((a, i) => blocks.slice(i + 1).forEach((b) => {
    const p = a.getBoundingClientRect();
    const q = b.getBoundingClientRect();
    if (p.left < q.right - 0.5 && q.left < p.right - 0.5
      && p.top < q.bottom - 0.5 && q.top < p.bottom - 0.5) out.push(`${name(a)} over ${name(b)}`);
  }));
  return out;
};

async function main() {
  const [file] = process.argv.slice(2);
  if (!file) {
    console.error('usage: node web/test/layout.js <scene.fbx>');
    process.exit(2);
  }
  if (!fs.existsSync(PAGE)) {
    console.error(`${PAGE} is missing — run: python3 web/build.py`);
    process.exit(2);
  }

  const browser = await launch(chromium);
  for (const [width, height, touch] of SIZES) {
    console.log(`\n${width} x ${height}${touch ? ', by touch' : ''}`);
    const page = await browser.newPage({
      viewport: { width, height }, hasTouch: !!touch, isMobile: !!touch });
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.goto(`file://${PAGE}`);
    await page.waitForFunction(() => document.body.dataset.ready === 'true', null, { timeout: 20000 });
    // The last line of what to do, which a phone has to scroll to.
    const reached = await page.evaluate(() => {
      const last = document.querySelector('.drop-inner').lastElementChild;
      last.scrollIntoView({ block: 'end' });
      const stage = document.getElementById('stage').getBoundingClientRect();
      const box = last.getBoundingClientRect();
      const first = document.querySelector('.drop-inner').offsetTop >= 0;
      return first && box.bottom <= stage.bottom + 1 && box.top >= stage.top;
    });
    check('everything the empty page says can be read', reached);
    await page.keyboard.press('Tab');
    const ring = await page.evaluate(() => {
      const style = getComputedStyle(document.activeElement);
      return `${style.outlineStyle} ${style.outlineColor}`;
    });
    check('and the keyboard shows where it is', ring === 'solid rgb(106, 169, 255)', ring);

    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(() => window.fbxtool.loadCount > 0, null, { timeout: 30000 });

    const ghosts = await page.evaluate((ids) => ids
      .filter((id) => document.getElementById(id).checkVisibility()), SOMETIMES);
    check('what the file has none of is not shown', !ghosts.length, ghosts.join(', '));

    const places = () => page.evaluate(() => [...document.querySelectorAll('.viewport-controls :is(button, select, input)')]
      .map((el) => { const box = el.getBoundingClientRect(); return `${el.id} ${box.left},${box.top}`; }).join('\n'));
    const before = await places();
    await page.evaluate(() => window.fbxtool.renamePart(0, 'renamed'));
    check('the first edit moves no control from under the mouse', await places() === before);
    await page.click('#restore-all');

    const narrow = await page.isVisible('#view-toggle');
    check(narrow ? 'the view folds away behind its button' : 'every control is out in the open',
      await page.isVisible('#mode-select') === !narrow && narrow === (width < 600));
    if (narrow) {
      await page.click('#view-toggle');
      check('and the button brings it back', await page.isVisible('#mode-select')
        && await page.getAttribute('#view-toggle', 'aria-expanded') === 'true');
      const open = await page.evaluate(faults);
      check('without lying over anything', !open.length, open.join('; '));
    }

    await page.evaluate(() => window.fbxtool.selectPart(0));
    if (narrow) {
      check('picking a part folds it again, to say what was picked',
        !await page.isVisible('#mode-select') && await page.isVisible('#part-delete'));
    }
    let found = await page.evaluate(faults);
    check('nothing runs off or lies over anything else', !found.length, found.join('; '));

    // The most a car from a game brings.
    await page.evaluate((ids) => {
      for (const id of ids) document.getElementById(id).hidden = false;
      document.getElementById('skin-select').add(new Option('01_a_livery_with_a_long_name_2021'));
      document.getElementById('anim-select').add(new Option('car_door_left.ksanim'));
    }, SOMETIMES);
    found = await page.evaluate(faults);
    check('nor with skins, a clip, lamps and shaders as well', !found.length, found.join('; '));

    await page.click('#export-gltf');
    const menu = await page.evaluate(() => {
      const box = document.getElementById('export-menu').getBoundingClientRect();
      const go = document.getElementById('export-confirm').getBoundingClientRect();
      const top = document.elementFromPoint(go.left + go.width / 2, go.top + go.height / 2);
      return { inside: box.left >= 0 && box.top >= 0 && box.right <= window.innerWidth
        && box.bottom <= window.innerHeight, reached: top && top.id };
    });
    check('the export menu is all in the window, with its button to press',
      menu.inside && menu.reached === 'export-confirm', JSON.stringify(menu));
    await page.keyboard.press('Escape');
    check('and goes away when it is not wanted', !await page.isVisible('#export-menu'));
    check('no errors on the page', !errors.length, errors.join('; '));
    await page.close();
  }
  await browser.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(1); });
