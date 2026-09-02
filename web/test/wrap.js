/* Whether a picture repeats past its own edges, or is held to them.
 *
 *   node web/test/wrap.js
 *
 * A file states this per texture, and a coordinate that stays inside 0 to 1
 * never notices. Plenty do not stay inside: this Subaru's sunstrip runs its
 * UVs from -0.36 to 1.36 across a picture the file clamped, which draws the
 * word once in the middle with the edge colour either side of it. Read as
 * repeating instead, the word is drawn three times over and none of them where
 * it belongs — which is what the car came up wearing.
 *
 * It is easy to lose because of how the pictures reach the GPU. Every texture
 * on a model is a layer of one array so the whole mesh is one draw call, and
 * an array has a single sampler across all of its layers — which has to be
 * REPEAT, since a grain tiled sixty times across a seat is most of what it
 * carries. So a clamp cannot be a sampler setting here and has to be answered
 * on the coordinate, in the shader, per material.
 *
 * The fixture is a quad wearing a picture that is red down its first quarter
 * and white after it, with UVs running -1 to 2 across it. Repeating, that is
 * three red bands; clamped it is one, since everything left of the picture
 * takes the first column's red and everything right of it the last column's
 * white. Counting the bands tells the two apart without depending on where
 * exactly the quad lands on screen.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { chromium } = require('playwright');
const { launch } = require('./chromium');

const ROOT = path.resolve(__dirname, '..', '..');
const PAGE = path.join(ROOT, 'web', 'dist', 'fbxview.html');

const REPEAT = 10497;
const CLAMP_TO_EDGE = 33071;

let failures = 0;

function check(label, condition, detail = '') {
  if (!condition) failures++;
  console.log(`  ${condition ? 'ok  ' : 'FAIL'} ${label}${detail ? `  — ${detail}` : ''}`);
}

/** A PNG, red down its first quarter and white across the rest. */
function stripePng(size = 16) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    const row = y * (size * 3 + 1);
    raw[row] = 0;                                   // filter: none
    for (let x = 0; x < size; x++) {
      const at = row + 1 + x * 3;
      const red = x < size / 4;
      raw[at] = 255;
      raw[at + 1] = red ? 0 : 255;
      raw[at + 2] = red ? 0 : 255;
    }
  }
  const chunk = (type, body) => {
    const out = Buffer.alloc(body.length + 12);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, 'ascii');
    body.copy(out, 8);
    out.writeInt32BE(zlib.crc32
      ? zlib.crc32(Buffer.concat([Buffer.from(type, 'ascii'), body])) | 0
      : crc32(Buffer.concat([Buffer.from(type, 'ascii'), body])), body.length + 8);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;                                    // 8 bits a channel
  header[9] = 2;                                    // truecolour, no alpha
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The CRC every PNG chunk carries, for a Node without `zlib.crc32`. */
function crc32(bytes) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc | 0;
}

/**
 * A quad wearing that picture, with its coordinates running off both ends.
 *
 * Written by hand rather than exported, since what is being tested is a
 * sampler setting our own exporter would only ever write back the way it read
 * it.
 */
function quadGltf(wrap) {
  const corners = [[-2, -1, 0], [2, -1, 0], [2, 1, 0], [-2, 1, 0]];
  // V runs down a glTF picture, so the top row of the quad is V=0.
  const uvs = [[-1, 1], [2, 1], [2, 0], [-1, 0]];
  const buffer = Buffer.alloc(4 * 8 * 4 + 12);
  let at = 0;
  for (const [x, y, z] of corners) {
    buffer.writeFloatLE(x, at); buffer.writeFloatLE(y, at + 4); buffer.writeFloatLE(z, at + 8);
    at += 12;
  }
  for (let i = 0; i < 4; i++) {
    buffer.writeFloatLE(0, at); buffer.writeFloatLE(0, at + 4); buffer.writeFloatLE(1, at + 8);
    at += 12;
  }
  for (const [u, v] of uvs) {
    buffer.writeFloatLE(u, at); buffer.writeFloatLE(v, at + 4);
    at += 8;
  }
  const indicesAt = at;
  for (const i of [0, 1, 2, 0, 2, 3]) { buffer.writeUInt16LE(i, at); at += 2; }

  return {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'strip' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{
      name: 'strip',
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        baseColorTexture: { index: 0 },
        metallicFactor: 0,
        roughnessFactor: 0.9,
      },
      doubleSided: true,
    }],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ wrapS: wrap, wrapT: wrap }],
    images: [{ uri: `data:image/png;base64,${stripePng().toString('base64')}` }],
    buffers: [{
      uri: `data:application/octet-stream;base64,${buffer.toString('base64')}`,
      byteLength: buffer.length,
    }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 48 },
      { buffer: 0, byteOffset: 48, byteLength: 48 },
      { buffer: 0, byteOffset: 96, byteLength: 32 },
      { buffer: 0, byteOffset: indicesAt, byteLength: 12 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-2, -1, 0], max: [2, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 4, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
  };
}

/** How many separate red bands lie across the middle of the quad. */
function redBands(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById('viewport');
    const gl = canvas.getContext('webgl2');
    const row = Math.round(canvas.height / 2);
    const pixels = new Uint8Array(canvas.width * 4);
    gl.readPixels(0, row, canvas.width, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let bands = 0;
    let inside = false;
    let lit = 0;
    for (let x = 0; x < canvas.width; x++) {
      const r = pixels[x * 4], g = pixels[x * 4 + 1], b = pixels[x * 4 + 2];
      if (r + g + b > 90) lit++;
      // Red where the red channel runs well clear of the other two, which the
      // white of the picture and the dark of the room both fail.
      const red = r > 60 && r > g * 2 && r > b * 2;
      if (red && !inside) bands++;
      inside = red;
    }
    return { bands, lit, width: canvas.width };
  });
}

async function main() {
  if (!fs.existsSync(PAGE)) {
    console.error(`${PAGE} is missing — run: python3 web/build.py`);
    process.exit(2);
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fbxwrap-'));
  const browser = await launch(chromium);
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`file://${PAGE}`);
  await page.waitForFunction(() => document.body.dataset.ready === 'true', { timeout: 20000 });

  for (const [name, wrap, expected] of [
    ['clamped', CLAMP_TO_EDGE, 1],
    ['repeating', REPEAT, 3],
  ]) {
    const file = path.join(directory, `${name}.gltf`);
    fs.writeFileSync(file, JSON.stringify(quadGltf(wrap)));
    const before = await page.evaluate(() => window.fbxtool.loadCount);
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction((seen) => window.fbxtool.loadCount > seen, before,
      { timeout: 60000 });
    // Square on to the quad, far enough back that the whole of it is in frame.
    await page.evaluate(() => {
      const { viewer } = window.fbxtool;
      viewer.spin = false;
      viewer.target[0] = 0; viewer.target[1] = 0; viewer.target[2] = 0;
      viewer.yaw = 0; viewer.pitch = 0; viewer.distance = 4.5;
      viewer.dirty = true;
    });
    await page.waitForTimeout(400);

    const stated = await page.evaluate(() => window.fbxtool.palette.map(
      (entry) => [entry.wrapS, entry.wrapT]));
    const drawn = await redBands(page);
    console.log(`${name} — the file says ${wrap}`);
    check('the wrap reached the material', stated.some(([s, t]) => s === wrap && t === wrap),
      JSON.stringify(stated));
    check('the quad is on screen', drawn.lit > drawn.width / 4, `${drawn.lit} lit pixels`);
    check(`the picture is drawn ${expected === 1 ? 'once' : `${expected} times`} across it`,
      drawn.bands === expected, `${drawn.bands} red band(s)`);
  }
  check('no page errors', errors.length === 0, errors.join(' | ') || 'clean');

  await browser.close();
  fs.rmSync(directory, { recursive: true, force: true });
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
