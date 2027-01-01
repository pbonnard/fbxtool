/* A tail lamp's lens, and whether its colour reaches the screen.
 *
 *   node web/test/lens.js <lens.glb> <glass.glb>
 *
 * A Sketchfab export writes a lamp's lens as a saturated red under a quarter
 * alpha and full transmission — the Carrera GT's `C1_Vidiro_Rojo` is exactly
 * that material. Those two say different things and multiplied into how much
 * of what stands behind it the surface hides they come to nought, so the lens
 * is drawn by what it reflects and its red never arrives: a car with the fault
 * has clear rear lamps.
 *
 * A colour everything comes through is a filter, and a filter covers what is
 * behind it. So the red one is asked to be red, and the colourless one beside
 * it — the same statement without a colour in it — is asked to still be the
 * sheet of glass it was, which is what keeps the first from being a rule that
 * turns every windscreen into a wall.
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

/** Average colour of a square of canvas pixels, in 0-255. */
async function sample(page, fx, fy, halfSize) {
  return page.evaluate(({ x, y, half }) => {
    const canvas = document.getElementById('viewport');
    const gl = canvas.getContext('webgl2');
    const cx = Math.round(canvas.width * x);
    // readPixels counts from the bottom, the page from the top.
    const cy = Math.round(canvas.height * (1 - y));
    const size = half * 2;
    const pixels = new Uint8Array(size * size * 4);
    gl.readPixels(cx - half, cy - half, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const total = [0, 0, 0];
    for (let i = 0; i < pixels.length; i += 4) {
      total[0] += pixels[i]; total[1] += pixels[i + 1]; total[2] += pixels[i + 2];
    }
    const count = pixels.length / 4;
    return total.map((v) => Math.round(v / count));
  }, { x: fx, y: fy, half: halfSize });
}

async function load(page, file) {
  const before = await page.evaluate(() => window.fbxtool.loadCount);
  await page.setInputFiles('#file-input', [file]);
  await page.waitForFunction((seen) => window.fbxtool.loadCount > seen, before,
    { timeout: 120000 });
  await page.waitForTimeout(500);
}

async function main() {
  const [lensFile, glassFile] = process.argv.slice(2);
  if (!lensFile || !glassFile) {
    console.error('usage: node web/test/lens.js <lens.glb> <glass.glb>');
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

  console.log('lens');
  await load(page, lensFile);

  // The two are still read apart, which is what the shader needs to tell a
  // filter from a film. Folded on the way in there is nothing left to ask.
  const read = await page.evaluate(() => {
    const material = window.fbxtool.palette[0];
    return { opacity: material.opacity, transmission: material.transmission,
      colour: material.colour };
  });
  check('the alpha is read as the alpha the file stated',
    Math.abs(read.opacity - 0.25) < 1e-6, String(read.opacity));
  check('and what it lets through is kept beside it',
    Math.abs(read.transmission - 1) < 1e-6, String(read.transmission));
  check('and the red is the material\'s own',
    read.colour && read.colour[0] > 0.5 && read.colour[1] < 0.01,
    JSON.stringify(read.colour));

  /* Drawn at a coverage of nothing the lens is still faintly red — what it
   * reflects is its own colour, and a hundredth of a surface is not nothing.
   * So the question is not whether any red arrives but whether it arrives at
   * strength: the fault reads rgb(61, 28, 29) here and a lens that covers what
   * is behind it reads rgb(170, 59, 63), against a backdrop of 8. */
  const middle = await sample(page, 0.5, 0.5, 20);
  const backdrop = await sample(page, 0.04, 0.5, 6);
  check('the lens is drawn red rather than left to what it reflects',
    middle[0] > 110 && middle[0] > middle[1] + 60 && middle[0] > middle[2] + 60,
    `centre rgb(${middle.join(', ')}) against backdrop rgb(${backdrop.join(', ')})`);
  check('and it is a lens rather than a wall, so the room is still behind it',
    middle[1] > 4 || middle[2] > 4, `centre rgb(${middle.join(', ')})`);

  // And the same statement with no colour in it, which is a windscreen. A rule
  // that read the alpha and the transmission together for everything would
  // frost this one over; only a colour of its own makes a surface a filter.
  await load(page, glassFile);
  const sheet = await sample(page, 0.5, 0.5, 20);
  const behind = await sample(page, 0.04, 0.5, 6);
  check('a colourless sheet is still a sheet you see through',
    Math.abs(sheet[0] - behind[0]) < 40 && Math.abs(sheet[2] - behind[2]) < 40,
    `centre rgb(${sheet.join(', ')}) against backdrop rgb(${behind.join(', ')})`);
  check('and it is not tinted by the rule the lens goes through',
    Math.abs(sheet[0] - sheet[2]) < 24, `centre rgb(${sheet.join(', ')})`);

  check('no page errors', errors.length === 0, errors.join(' | ') || 'clean');

  await browser.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
