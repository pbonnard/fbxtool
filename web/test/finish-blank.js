/* A metallic-roughness map that decoded to nothing wearable.
 *
 *   node web/test/finish-blank.js
 *
 * glTF's own default for an absent metalness is chosen for a surface that
 * never said, but a *bound* metallic-roughness texture is read straight —
 * roughness out of green, metalness out of blue — and a texel of zero states
 * both as literally as a texel that varies does. The 2005 Chrysler Crossfire
 * SRT6's own body wears a 2048-square metallic-roughness map that is
 * `rgba(0, 0, 0, 0)` corner to corner, a bake that never wrote rather than a
 * colour anyone painted, and trusted as stated it turns a paint the file's
 * own factors call 90% metal and 80% rough into a mirror-smooth dielectric —
 * black wherever the room around it is, whatever the metalness says.
 *
 * A map that carries real variation is kept exactly as before; only one that
 * is blank throughout is dropped, back to the flat factors beside it.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const zlib = require('zlib');
const { chromium } = require('playwright');
const { launch } = require('./chromium');

const ROOT = path.resolve(__dirname, '..', '..');
const PAGE = path.join(ROOT, 'web', 'dist', 'fbxview.html');

let failures = 0;

function check(label, condition, detail = '') {
  if (!condition) failures++;
  console.log(`  ${condition ? 'ok  ' : 'FAIL'} ${label}${detail ? `  — ${detail}` : ''}`);
}

/** A minimal 8-bit RGBA PNG, built by hand so this needs nothing beyond Node. */
function encodePng(width, height, rgba) {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([head, typeBuf, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // 8 bits per channel
  ihdr[9] = 6;  // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;  // no filter
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

const dataUri = (buf, mime) => `data:${mime};base64,${buf.toString('base64')}`;

/** A one-triangle document wearing one material bound to one map. */
function document(mrPng) {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  return {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    buffers: [{
      uri: dataUri(Buffer.from(positions.buffer), 'application/octet-stream'),
      byteLength: positions.buffer.byteLength,
    }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.buffer.byteLength }],
    accessors: [{
      bufferView: 0, componentType: 5126, count: 3, type: 'VEC3',
      min: [0, 0, 0], max: [1, 1, 0],
    }],
    images: [{ uri: dataUri(mrPng, 'image/png') }],
    textures: [{ source: 0 }],
    materials: [{
      name: 'body',
      pbrMetallicRoughness: {
        metallicFactor: 0.9,
        roughnessFactor: 0.8,
        metallicRoughnessTexture: { index: 0 },
      },
    }],
  };
}

async function main() {
  if (!fs.existsSync(PAGE)) {
    console.error(`${PAGE} is missing — run: python3 web/build.py`);
    process.exit(2);
  }
  const blankPng = encodePng(2, 2, Buffer.alloc(2 * 2 * 4, 0));
  // Real variation, and opaque throughout — a texture actually worth reading.
  const realPng = encodePng(2, 2, Buffer.from([
    0, 200, 255, 255, 60, 160, 255, 255,
    120, 100, 255, 255, 200, 40, 255, 255,
  ]));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finish-blank-'));
  const blankPath = path.join(dir, 'blank.gltf');
  const realPath = path.join(dir, 'real.gltf');
  fs.writeFileSync(blankPath, JSON.stringify(document(blankPng)));
  fs.writeFileSync(realPath, JSON.stringify(document(realPng)));

  const browser = await launch(chromium);
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`file://${PAGE}`);
  await page.waitForFunction(() => document.body.dataset.ready === 'true', { timeout: 20000 });

  const load = async (file) => {
    const before = await page.evaluate(() => window.fbxtool.loadCount);
    await page.setInputFiles('#file-input', []);
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction((seen) => window.fbxtool.loadCount > seen, before,
      { timeout: 20000 });
    await page.waitForTimeout(300);
    return page.evaluate(() => ({
      blank: window.fbxtool.blankTextures,
      body: window.fbxtool.palette.find((m) => m.name === 'body'),
    }));
  };

  const blank = await load(blankPath);
  check('a blank metallic-roughness map is named as dropped',
    blank.blank.length === 1, JSON.stringify(blank.blank));
  check('and its layer is dropped from the material that wore it',
    !!blank.body && blank.body.finishLayer === -1,
    blank.body ? String(blank.body.finishLayer) : 'no body material');

  const real = await load(realPath);
  check('a map with real variation is not called blank',
    real.blank.length === 0, JSON.stringify(real.blank));
  check('and keeps its layer',
    !!real.body && real.body.finishLayer === 0,
    real.body ? String(real.body.finishLayer) : 'no body material');

  check('no page errors', errors.length === 0, errors.join(' | ') || 'clean');

  await browser.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
