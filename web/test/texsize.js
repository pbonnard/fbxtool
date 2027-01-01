/* How big a layer of the texture array is, and whether a picture's own
 * resolution survives the trip to the GPU.
 *
 *   node web/test/texsize.js
 *
 * Every picture on a model is a layer of one array so the whole mesh stays a
 * single draw call, and the layers of an array all have to be the same size.
 * That one size used to be a 1024 square whatever the pictures were: a body
 * atlas written at 4096 arrived at a quarter of its width and a sixteenth of
 * its texels — a number plate you cannot read, a sponsor's name that is a
 * smear — and a 2048 by 512 strip was stretched into a square costing four
 * times what the picture holds.
 *
 * A model is a poor witness for this. A blurred atlas still draws a car, and
 * how blurred it looks depends on where the camera is; nothing fails, nothing
 * warns, and the only tell is reading a plate you have to already know the
 * answer to. So the size is asked for directly — over a table of the shapes
 * that matter — and the array is then read back through a framebuffer, which
 * is the one place a picture's width can be measured rather than judged.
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

/* Each row is a set of pictures and the layer size it should be given, with
 * the budget at 48M texels and the floor at the 1024 square this used to ask
 * for unconditionally. */
const SHAPES = [
  ['one 4096 sheet is carried whole', [[4096, 4096]], [4096, 4096]],
  ['seven of them come down a step, not to the floor',
    Array(7).fill([4096, 4096]), [2048, 2048]],
  ['a hundred 1024 squares are what they always were',
    Array(100).fill([1024, 1024]), [1024, 1024]],
  ['a wide strip keeps its width and is not squared up',
    [[2048, 512], [2048, 512]], [2048, 512]],
  ['the widest and the tallest of a mixed set each stand',
    [[4096, 1024], [256, 256]], [4096, 1024]],
  ['a size that is not a power of two rounds up',
    [[1000, 600]], [1024, 1024]],
  ['the wider axis is the one that gives first',
    Array(8).fill([4096, 2048]), [2048, 2048]],
  ['a picture smaller than the floor is not blown up to it',
    [[256, 128]], [256, 128]],
];

/**
 * A picture 2048 wide and 8 tall, black but for one white column.
 *
 * The column is a single texel, three quarters of the way across. Read back
 * off the GPU it says the width outright: at 2048 it is where it was put, and
 * at anything less it has moved and been averaged into its neighbours.
 */
const LINE_WIDTH = 2048;
const LINE_AT = 1536;

async function main() {
  if (!fs.existsSync(PAGE)) {
    console.error(`${PAGE} is missing — run: python3 web/build.py`);
    process.exit(2);
  }
  const browser = await launch(chromium);
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`file://${PAGE}`);
  await page.waitForFunction(() => document.body.dataset.ready === 'true', { timeout: 20000 });

  console.log('the size a set of pictures is given');
  const sized = await page.evaluate((shapes) => {
    const { viewer } = window.fbxtool;
    return {
      cap: viewer.gl.getParameter(viewer.gl.MAX_TEXTURE_SIZE),
      given: shapes.map(([, images]) => viewer._layerSize(
        images.map(([width, height]) => ({ width, height })))),
    };
  }, SHAPES.map(([label, images]) => [label, images]));
  check('the GPU can hold a 4096 square at all', sized.cap >= 4096, `cap ${sized.cap}`);
  SHAPES.forEach(([label, , expected], i) => {
    const got = sized.given[i];
    check(label, got[0] === expected[0] && got[1] === expected[1],
      `${got[0]}x${got[1]}, wanted ${expected[0]}x${expected[1]}`);
  });

  console.log('\na 2048-wide picture, read back off the GPU');
  const read = await page.evaluate(async ({ width, at }) => {
    const height = 8;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const to = (y * width + x) * 4;
        const lit = x === at ? 255 : 0;
        rgba[to] = lit; rgba[to + 1] = lit; rgba[to + 2] = lit; rgba[to + 3] = 255;
      }
    }
    const image = await createImageBitmap(new ImageData(rgba, width, height),
      { premultiplyAlpha: 'none' });

    const { viewer } = window.fbxtool;
    await viewer.setTextures([image]);

    const gl = viewer.gl;
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
      viewer.textureArray, 0, 0);
    // The whole of the row the column crosses, so where it landed and how wide
    // it spread are both answerable rather than only one of them.
    const row = new Uint8Array(width * 4);
    gl.readPixels(0, 4, width, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
    let brightest = -1;
    let peak = -1;
    let above = 0;
    for (let x = 0; x < width; x++) {
      const value = row[x * 4];
      if (value > peak) { peak = value; brightest = x; }
      if (value > 32) above++;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { brightest, peak, above, error: gl.getError() };
  }, { width: LINE_WIDTH, at: LINE_AT });

  check('the column is where the picture put it', read.brightest === LINE_AT,
    `at ${read.brightest}, wanted ${LINE_AT}`);
  check('and is still a full-strength texel', read.peak > 200, `${read.peak} of 255`);
  check('and is still one texel wide', read.above === 1, `${read.above} texel(s) lit`);
  check('no GL error', read.error === 0, String(read.error));
  check('no page errors', errors.length === 0, errors.join(' | ') || 'clean');

  await browser.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
