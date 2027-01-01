/* Joining the loose pieces of a thing back into one part.
 *
 *   node web/test/groups.js [car.glb ...]
 *
 * Which pieces belong together is held to in units.js. This is the rest of the
 * way: the buttons, what an export of it holds, and the way back. The car is
 * made here - a body, four wheels of a dozen pieces each, and two arms that
 * are neither - and any named on the command line are put through it as well.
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

/** A .glb of one box per part. */
function carOf(parts) {
  const cube = [];
  for (const axis of [0, 1, 2]) {
    for (const side of [0, 1]) {
      const at = (u, v) => {
        const p = [0, 0, 0];
        p[axis] = side; p[(axis + 1) % 3] = u; p[(axis + 2) % 3] = v;
        return p;
      };
      const [a, b, c, d] = [at(0, 0), at(1, 0), at(1, 1), at(0, 1)];
      cube.push(...(side ? [a, b, c, a, c, d] : [a, c, b, a, d, c]));
    }
  }
  const materials = [...new Set(parts.map((part) => part.material))];
  const bytes = Buffer.alloc(parts.length * 36 * 12);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: parts.map((_, i) => i) }],
    nodes: [], meshes: [], accessors: [], bufferViews: [],
    buffers: [{ byteLength: bytes.length }],
    materials: materials.map((name, i) => ({ name,
      pbrMetallicRoughness: { baseColorFactor: [i / 4, 0.5, 0.5, 1], metallicFactor: 0 } })),
  };
  parts.forEach(({ name, material, at, size }, i) => {
    cube.forEach((corner, c) => corner.forEach((value, k) => (
      bytes.writeFloatLE(at[k] + value * size[k], i * 432 + c * 12 + k * 4))));
    json.bufferViews.push({ buffer: 0, byteOffset: i * 432, byteLength: 432 });
    json.accessors.push({ bufferView: i, componentType: 5126, count: 36, type: 'VEC3',
      min: at, max: at.map((value, k) => value + size[k]) });
    json.meshes.push({ name, primitives: [{ attributes: { POSITION: i },
      material: materials.indexOf(material) }] });
    json.nodes.push({ name, mesh: i });
  });
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const word = (...values) => {
    const out = Buffer.alloc(values.length * 4);
    values.forEach((value, i) => out.writeUInt32LE(value, i * 4));
    return out;
  };
  return Buffer.concat([word(0x46546c67, 2, 28 + text.length + bytes.length),
    word(text.length, 0x4e4f534a), text, word(bytes.length, 0x004e4942), bytes]);
}

function brokenCar() {
  const parts = [{ name: 'Hood', material: 'Paint', at: [-0.9, 0.5, 0.8], size: [1.8, 0.2, 1.2] },
    { name: 'Body', material: 'Paint', at: [-0.9, 0.3, -2], size: [1.8, 0.9, 2.8] },
    { name: 'Lower_Arm', material: 'Steel', at: [0.3, 0.2, 1.1], size: [0.3, 0.05, 0.1] },
    { name: 'Damper', material: 'Steel', at: [0.35, 0.25, 1.1], size: [0.1, 0.3, 0.1] }];
  let serial = 1;
  for (const x of [0.75, -0.9]) {
    for (const z of [1.0, -1.5]) {
      for (let i = 0; i < 12; i++) {
        parts.push({ name: `polySurface${serial++}_Wheel`, material: 'Wheel1A_Material',
          at: [x, 0.15 * Math.floor(i / 4), z + 0.15 * (i % 4)], size: [0.15, 0.14, 0.14] });
      }
    }
  }
  return carOf(parts);
}

/** How many triangles each named node of a .glb draws. A mesh in two materials
 *  is two primitives, which is two parts to this page and one node to a game. */
function nodesOf(file) {
  const bytes = fs.readFileSync(file);
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
  return json.nodes.filter((node) => node.mesh != null).map((node) => ({
    name: node.name,
    stands: node.matrix ? node.matrix.slice(12, 15) : [0, 0, 0],
    // What the mesh says of itself, which for a wheel is a wheel round nought.
    spans: json.accessors[json.meshes[node.mesh].primitives[0].attributes.POSITION],
    triangles: json.meshes[node.mesh].primitives.reduce((sum, { indices, attributes }) => (
      sum + json.accessors[indices == null ? attributes.POSITION : indices].count / 3), 0),
  }));
}

const state = (page) => page.evaluate(() => ({
  parts: window.fbxtool.partTable.map(({ name, triangles, materials, min, max }) => ({
    name, triangles, materials: [...new Set(materials)].sort().join(), min: [...min], max: [...max] })),
  triangles: window.fbxtool.partTable.reduce((sum, part) => sum + part.triangles, 0),
  drawn: window.fbxtool.viewer.triangleCount,
  status: document.getElementById('status').textContent,
}));

async function open(page, file) {
  const seen = await page.evaluate(() => window.fbxtool.loadCount);
  await page.setInputFiles('#file-input', [file]);
  await page.waitForFunction((count) => window.fbxtool.loadCount > count, seen, { timeout: 120000 });
  await page.waitForTimeout(300);
}

async function main() {
  const made = path.join(os.tmpdir(), `fbxtool-groups-${process.pid}.glb`);
  fs.writeFileSync(made, brokenCar());
  const browser = await launch(chromium);
  const newPage = async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(() => { delete window.showSaveFilePicker; });
    page.on('pageerror', (error) => check('no errors on the page', false, String(error)));
    await page.goto(`file://${PAGE}`);
    await page.waitForFunction(() => document.body.dataset.ready === 'true', null, { timeout: 20000 });
    return page;
  };
  const page = await newPage();

  for (const file of [made, ...process.argv.slice(2)]) {
    console.log(`\n${file === made ? 'a car in pieces' : path.basename(file)}`);
    await open(page, file);
    const start = await state(page);
    await page.click('#group-parts');
    const after = await state(page);
    check('there are fewer parts, and no triangle fewer', after.parts.length < start.parts.length
      && after.triangles === start.triangles && after.drawn === start.drawn,
    `${start.parts.length} -> ${after.parts.length}: ${after.status}`);
    check('every part has a name of its own',
      new Set(after.parts.map(({ name }) => name)).size === after.parts.length || file !== made);
    if (file === made) {
      check('one wheel a corner, and the rest as it was',
        after.parts.map(({ name }) => name).sort().join(', ')
          === 'Body, Damper, Hood, Left front wheel, Left rear wheel, Lower_Arm, '
            + 'Right front wheel, Right rear wheel', after.parts.map(({ name }) => name).join(', '));
    }

    for (const format of ['glb', 'fbx']) {
      await page.selectOption('#export-format', format);
      await page.click('#export-gltf');
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 120000 }), page.click('#export-confirm')]);
      const saved = path.join(os.tmpdir(), `fbxtool-groups-out-${process.pid}.${format}`);
      await download.saveAs(saved);
      const other = await newPage();
      await open(other, saved);
      const read = await state(other);
      const nodes = format === 'glb' ? nodesOf(saved) : read.parts;
      await other.close();
      fs.unlinkSync(saved);
      const wheels = after.parts.filter(({ name }) => / wheel$/.test(name));
      const kept = wheels.filter((wheel) => nodes.some((node) => node.name === wheel.name
        && node.triangles === wheel.triangles));
      // Moved nowhere by it: read back, every one is where it was on screen.
      const spanOf = (parts, called) => [0, 1, 2].flatMap((k) => {
        const own = parts.filter(({ name }) => name === called);
        return [Math.min(...own.map(({ min }) => min[k])), Math.max(...own.map(({ max }) => max[k]))];
      });
      const size = Math.max(...wheels[0].max.map((value, k) => value - wheels[0].min[k]));
      const astray = format === 'glb' ? wheels.filter(({ name }) => {
        const was = spanOf(after.parts, name);
        const { stands } = nodes.find((node) => node.name === name);
        return stands.some((value, k) => (
          Math.abs(value - (was[k * 2] + was[k * 2 + 1]) / 2) > size * 0.03));
      }) : wheels.filter(({ name }) => {
        const [was, now] = [spanOf(after.parts, name), spanOf(read.parts, name)];
        const scale = (now[1] - now[0]) / (was[1] - was[0]);
        return was.some((value, i) => Math.abs(now[i] / scale - value) > size * 0.001);
      });
      check(format === 'glb' ? 'under a node that stands at the middle of it'
        : 'and each is still where it stood', !astray.length, astray.map(({ name }) => name).join());
      check(`the .${format} holds each wheel as one part, and the whole car`,
        kept.length === wheels.length && read.triangles === after.triangles,
        `${kept.length} of ${wheels.length}, ${read.triangles} triangles in ${read.parts.length} parts`);
    }

    await page.click('#group-parts');
    const again = await state(page);
    check('asking twice changes nothing', again.parts.length === after.parts.length
      && /nothing to group/.test(again.status), again.status);
    await page.click('#undo');
    const undone = await state(page);
    check('one undo puts every piece back',
      JSON.stringify(undone.parts) === JSON.stringify(start.parts));

    if (file !== made) continue;
    await page.evaluate(() => {
      const { partTable, selectPart } = window.fbxtool;
      selectPart(partTable.findIndex(({ name }) => name.startsWith('polySurface14_')));
    });
    await page.click('#part-group');
    const one = await state(page);
    check('one piece picked gathers its own wheel and leaves the others',
      one.parts.length === start.parts.length - 11
      && await page.inputValue('#part-name') === 'Left rear wheel', one.status);
    await page.keyboard.press('s');
    check('which comes apart again like any merge',
      (await state(page)).parts.length === start.parts.length);
  }
  fs.unlinkSync(made);
  await browser.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(1); });
