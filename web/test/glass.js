/* What a sheet of glass says about itself, and whether it survives being
 * written out again.
 *
 *   node web/test/glass.js <glass.glb>
 *
 * glTF states transparency in two places that mean different things. The alpha
 * of the base colour says how much of the surface is there at all; the
 * transmission extension says how much of the light goes through the part that
 * is. A windscreen out of Sketchfab states both — a quarter alpha under full
 * transmission — and a reader folding them into one number keeps neither: the
 * export then carries an alpha of nought, no extension beside it, and a sheet
 * that is not there at all.
 *
 * So this asks for the two apart where they are read, together where something
 * is drawn, and apart again in the file that comes out.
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

/** The JSON chunk of a .glb. */
function glbJson(file) {
  const bytes = fs.readFileSync(file);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 12;
  while (at < bytes.length) {
    const length = view.getUint32(at, true);
    const kind = view.getUint32(at + 4, true);
    if (kind === 0x4e4f534a) {
      return JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset + at + 8, length)
        .toString('utf8'));
    }
    at += 8 + length;
  }
  throw new Error('no JSON chunk');
}

async function main() {
  const model = process.argv[2];
  if (!model) {
    console.error('usage: node web/test/glass.js <glass.glb>');
    process.exit(2);
  }
  const outDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'fbxglass-'));
  const browser = await launch(chromium);
  const page = await browser.newPage({ viewport: { width: 800, height: 600 },
    acceptDownloads: true });
  // The File System Access API's own Save dialog is native, and Playwright has
  // no way to drive one — asked to behave the way a browser without the API
  // already does, which falls through to the anchor download these tests wait
  // for. `addInitScript` reapplies on every navigation this page makes.
  await page.addInitScript(() => { delete window.showSaveFilePicker; });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`file://${PAGE}`);
  await page.waitForFunction(() => document.body.dataset.ready === 'true', { timeout: 20000 });

  const written = [];
  page.on('download', async (download) => {
    const to = path.join(outDir, download.suggestedFilename());
    await download.saveAs(to);
    written.push(to);
  });

  const before = await page.evaluate(() => window.fbxtool.loadCount);
  await page.setInputFiles('#file-input', [model]);
  await page.waitForFunction((seen) => window.fbxtool.loadCount > seen, before,
    { timeout: 60000 });
  await page.waitForTimeout(600);

  const read = await page.evaluate(() => {
    const material = window.fbxtool.palette[0];
    return { opacity: material.opacity, transmission: material.transmission };
  });
  check('the alpha is read as the alpha the file stated',
    Math.abs(read.opacity - 0.25) < 1e-6, String(read.opacity));
  check('and what it lets through is kept beside it rather than folded in',
    Math.abs(read.transmission - 1) < 1e-6, String(read.transmission));

  // Together, they are what the surface hides — which is nothing, so the sheet
  // is drawn by what it reflects and by nothing else.
  const drawn = await page.evaluate(() => {
    const canvas = document.getElementById('viewport');
    const gl = canvas.getContext('webgl2');
    const pixels = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const background = [pixels[0], pixels[1], pixels[2]];
    let lit = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.abs(pixels[i] - background[0]) + Math.abs(pixels[i + 1] - background[1])
        + Math.abs(pixels[i + 2] - background[2]) > 8) lit++;
    }
    return { lit, seeThrough: document.getElementById('mesh-info').textContent };
  });
  check('the sheet is still drawn, by what it reflects', drawn.lit > 100,
    `${drawn.lit} lit sample(s)`);
  check('and the file is reported as see-through',
    /see-through/.test(drawn.seeThrough), drawn.seeThrough.trim());

  // ---- and out again, where the two have to part company once more.
  await page.selectOption('#export-format', 'glb');
  await page.click('#export-gltf');
  if (!(await page.evaluate(() => document.getElementById('export-menu').hidden))) {
    await page.click('#export-confirm');
  }
  const until = Date.now() + 120000;
  while (!written.length && Date.now() < until) await page.waitForTimeout(150);
  if (!written.length) {
    check('a .glb was written', false, 'nothing arrived');
  } else {
    const json = glbJson(written[0]);
    const material = json.materials[0];
    const alpha = (material.pbrMetallicRoughness.baseColorFactor || [1, 1, 1, 1])[3];
    const extension = (material.extensions || {}).KHR_materials_transmission;
    check('the alpha comes back as the alpha, not as nought',
      Math.abs(alpha - 0.25) < 1e-3, String(alpha));
    check('what it lets through comes back in the extension glTF keeps it in',
      !!extension && Math.abs(extension.transmissionFactor - 1) < 1e-3,
      extension ? String(extension.transmissionFactor) : 'no extension');
    check('and the extension is declared',
      (json.extensionsUsed || []).includes('KHR_materials_transmission'),
      (json.extensionsUsed || []).join(', ') || 'none');
    check('the blend mode the file asked for stands',
      material.alphaMode === 'BLEND', String(material.alphaMode));
  }

  // FBX has one field for the two, so there they are multiplied together.
  written.length = 0;
  await page.selectOption('#export-format', 'fbx');
  await page.click('#export-gltf');
  if (!(await page.evaluate(() => document.getElementById('export-menu').hidden))) {
    await page.click('#export-confirm');
  }
  const untilFbx = Date.now() + 120000;
  while (!written.length && Date.now() < untilFbx) await page.waitForTimeout(150);
  if (!written.length) {
    check('an .fbx was written', false, 'nothing arrived');
  } else {
    const seen = await page.evaluate(() => window.fbxtool.loadCount);
    await page.setInputFiles('#file-input', [written[0]]);
    await page.waitForFunction((was) => window.fbxtool.loadCount > was, seen,
      { timeout: 60000 });
    await page.waitForTimeout(400);
    const back = await page.evaluate(() => window.fbxtool.palette[0].opacity);
    check('an .fbx, which has one field for the two, gets them multiplied',
      back < 1e-3, String(back));
  }

  check('no page errors', errors.length === 0, errors.join(' | ') || 'clean');
  await browser.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
