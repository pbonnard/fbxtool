/* Write an Assetto Corsa car out as glTF, without a screen.
 *
 *   node tools/kn5_to_gltf.js --folder car/ --out . [--skin Rosso] [--shaders]
 *                             [--format glb|gltf] [--page web/dist/fbxview.html]
 *
 * The exporter is `web/app/gltf.js`, and there is only one of it. It runs in
 * the page, needs a canvas to decode a DDS and to bake a tiled grain into the
 * picture it multiplies, and is held to its output by `web/test/gltf.js` — so
 * this drives that exporter rather than growing a second one beside it. What
 * the command line converts and what the viewer exports are then the same file
 * by construction rather than by agreement.
 *
 * Chromium is asked for its software renderer, the same way the harnesses ask:
 * there is no GPU on a build machine, and the grain bake has a CPU path that
 * agrees with the card byte for byte.
 *
 * Everything it is told is settled by `fbxtool/convert.py`, which is the half
 * that reads the car, lists its skins and asks which one. This half is given a
 * folder that already holds exactly what should be read, and reports what it
 * did as JSON on stdout so the other half can say it in words.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const { launch } = require(path.join(__dirname, '..', 'web', 'test', 'chromium.js'));

function argue(argv) {
  const out = { format: 'glb', skin: '', shaders: false, timeout: 900000 };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i];
    if (name === '--shaders') { out.shaders = true; continue; }
    const value = argv[++i];
    if (name === '--folder') out.folder = value;
    else if (name === '--out') out.out = value;
    else if (name === '--page') out.page = value;
    else if (name === '--skin') out.skin = value;
    else if (name === '--format') out.format = value;
    else if (name === '--timeout') out.timeout = Number(value);
    else throw new Error(`unknown option ${name}`);
  }
  if (!out.folder || !out.out) throw new Error('--folder and --out are required');
  if (!out.page) out.page = path.join(__dirname, '..', 'web', 'dist', 'fbxview.html');
  return out;
}

async function main() {
  const options = argue(process.argv.slice(2));
  if (!fs.existsSync(options.page)) {
    throw new Error(`${options.page} is missing — run: python3 web/build.py`);
  }

  const browser = await launch(chromium);
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  const written = [];
  page.on('download', async (item) => {
    const saved = path.join(options.out, item.suggestedFilename());
    await item.saveAs(saved);
    written.push(saved);
  });

  await page.goto(`file://${options.page}`);
  await page.waitForFunction(() => document.body.dataset.ready === 'true', { timeout: 60000 });

  const before = await page.evaluate(() => window.fbxtool.loadCount);
  await page.setInputFiles('#folder-input', options.folder);
  await page.waitForFunction((seen) => window.fbxtool.loadCount > seen, before,
    { timeout: options.timeout });
  // The scene is built after the load counter moves; the export button is what
  // says it is ready to be written.
  await page.waitForFunction(
    () => !document.getElementById('export-gltf').disabled, null,
    { timeout: options.timeout });

  const loaded = await page.evaluate(() => ({
    model: (window.fbxtool.doc || {}).fileName || null,
    parts: window.fbxtool.parts,
    skins: [...document.getElementById('skin-select').options].map((o) => o.value)
      .filter(Boolean),
    warnings: ((window.fbxtool.doc || {}).warnings || []).slice(0, 8),
  }));

  if (options.skin) {
    if (!loaded.skins.includes(options.skin)) {
      throw new Error(`this car offers no skin called ${options.skin} — it has `
        + (loaded.skins.length ? loaded.skins.join(', ') : 'none'));
    }
    await page.selectOption('#skin-select', options.skin);
    // Putting a skin on re-resolves every texture it replaces, which is the
    // slow half of wearing one.
    await page.waitForTimeout(1500);
  }

  /* The switch that says which reading of the game's materials is written: the
   * game's own, or the PBR approximation derived from it. It is hidden on a
   * model that states none, and asking for it there is worth saying rather
   * than quietly writing the other thing. */
  const shaders = await page.evaluate((wanted) => {
    const label = document.getElementById('shaders-label');
    const box = document.getElementById('shaders-toggle');
    if (label.hidden) return { available: false, on: false };
    box.checked = wanted;
    box.dispatchEvent(new Event('change'));
    return { available: true, on: box.checked };
  }, options.shaders);

  await page.selectOption('#export-format', options.format);
  await Promise.all([
    page.waitForEvent('download', { timeout: options.timeout }),
    page.click('#export-gltf'),
  ]);
  // A `.gltf` is two files and arrives as one archive; a `.glb` is one. Either
  // way the download event has fired by now, but saving it is a promise of its
  // own and the file is not on disk until it settles.
  const until = Date.now() + 120000;
  while (!written.length && Date.now() < until) await page.waitForTimeout(100);

  const stats = await page.evaluate(() => window.fbxtool.lastExport);
  await browser.close();

  process.stdout.write(JSON.stringify({
    ok: written.length > 0,
    model: loaded.model,
    parts: loaded.parts,
    skin: options.skin || null,
    skins: loaded.skins,
    shaders,
    files: written,
    stats,
    warnings: loaded.warnings,
    errors,
  }));
  process.exit(written.length ? 0 : 1);
}

main().catch((error) => {
  process.stderr.write(String((error && error.message) || error) + '\n');
  process.exit(1);
});
