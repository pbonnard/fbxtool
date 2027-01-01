/* A headlight's glass, and whether it is there at all.
 *
 *   node web/test/ribs.js <ribbed.glb> <plain.glb>
 *
 * A clear lens states full transmission and no colour, so there is nothing it
 * hides and next to nothing it reflects: drawn as a film over what stands
 * behind it, a Renault 5's headlights came out as bare reflectors, the same
 * with their glass as without it. What makes one visible is its shape — every
 * rib throws its own sliver of the reflector aside.
 *
 * Both files stand the same glass in front of a wall that is dark to the left
 * and light to the right, so there is one straight edge to look for. Through
 * ribs it is broken into several; through a plain sheet it stays one edge in
 * the one place, which is what keeps this out of every windscreen.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const { launch } = require('./chromium');

const ROOT = path.resolve(__dirname, '..', '..');
const PAGE = path.join(ROOT, 'web', 'dist', 'fbxview.html');

let failures = 0;

function check(label, condition, detail = '') {
  if (!condition) failures++;
  console.log(`  ${condition ? 'ok  ' : 'FAIL'} ${label}${detail ? `  — ${detail}` : ''}`);
}

async function load(page, file) {
  const before = await page.evaluate(() => window.fbxtool.loadCount);
  await page.setInputFiles('#file-input', [file]);
  await page.waitForFunction((seen) => window.fbxtool.loadCount > seen, before,
    { timeout: 120000 });
  await page.waitForTimeout(400);
  // A wall is thinnest front to back, which reads as lying on the floor.
  await page.selectOption('#up-select', 'y');
  // Square on to it, so the edge is upright and down the middle.
  await page.evaluate(() => {
    const viewer = window.fbxtool.viewer;
    viewer.yaw = 0;
    viewer.pitch = 0;
    viewer.target = [0, 0, 0];
    viewer.distance = viewer.radius * 1.6;
    viewer.dirty = true;
  });
  await page.waitForTimeout(500);
}

/** One row across the middle of the canvas: how bright, and how often it
 *  crosses from dark to light or back. */
async function across(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById('viewport');
    const gl = canvas.getContext('webgl2');
    const half = Math.round(canvas.width * 0.12);
    const pixels = new Uint8Array(half * 2 * 4);
    gl.readPixels(Math.round(canvas.width / 2) - half, Math.round(canvas.height * 0.5),
      half * 2, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const row = [];
    for (let i = 0; i < pixels.length; i += 4) row.push(pixels[i + 1]);
    const middle = (Math.min(...row) + Math.max(...row)) / 2;
    let edges = 0;
    let first = -1;
    for (let i = 1; i < row.length; i++) {
      if ((row[i] > middle) !== (row[i - 1] > middle)) {
        edges++;
        if (first < 0) first = i - half;
      }
    }
    return { edges, first, left: row[2], right: row[row.length - 3], error: gl.getError() };
  });
}

async function main() {
  const [ribbedFile, plainFile] = process.argv.slice(2);
  if (!ribbedFile || !plainFile) {
    console.error('usage: node web/test/ribs.js <ribbed.glb> <plain.glb>');
    process.exit(2);
  }
  if (!fs.existsSync(PAGE)) {
    console.error(`${PAGE} is missing — run: python3 web/build.py`);
    process.exit(2);
  }

  const browser = await launch(chromium);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`file://${PAGE}`);
  await page.waitForFunction(() => document.body.dataset.ready === 'true', { timeout: 20000 });

  console.log('ribs');
  await load(page, ribbedFile);
  const ribbed = await across(page);
  check('a ribbed lens breaks up the edge behind it', ribbed.edges >= 3,
    `${ribbed.edges} crossing(s)`);
  check('and the wall is still seen through it, dark one side and light the other',
    ribbed.right - ribbed.left > 60, `${ribbed.left} against ${ribbed.right}`);
  check('and the frame was copied without an error', ribbed.error === 0, String(ribbed.error));

  // The relief is a picture, so turning pictures off has to turn it off too.
  await page.evaluate(() => {
    const viewer = window.fbxtool.viewer;
    viewer.showTextures = false;
    viewer.dirty = true;
  });
  await page.waitForTimeout(400);
  const bare = await across(page);
  check('with textures off the ribs go and the glass does not', bare.edges === 1
    && bare.right - bare.left > 60, `${bare.edges} crossing(s), ${bare.left} against ${bare.right}`);
  await page.evaluate(() => { window.fbxtool.viewer.showTextures = true; });

  await load(page, plainFile);
  const plain = await across(page);
  check('a plain sheet leaves the edge as one edge', plain.edges === 1,
    `${plain.edges} crossing(s)`);
  check('and where it stands', Math.abs(plain.first) <= 3, `${plain.first}px off centre`);

  check('no page errors', errors.length === 0, errors.join(' | ') || 'clean');

  await browser.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
