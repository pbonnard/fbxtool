/* Deleting a part out of a scene, cutting one into its pieces, putting
 * several back together as one, and calling one something else.
 *
 *   node web/test/edits.js <scene.fbx> [more...]
 *
 * What makes these checkable rather than merely visible is that nothing is
 * allowed to go missing: a delete takes exactly its own triangles out of the
 * screen, the report and the export, a split and a merge move none at all, and
 * undo puts the scene back to the count it started from. Every number is compared with
 * what the same page said a moment earlier, so a change of convention here
 * cannot quietly agree with itself.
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

/** Everything the page will admit to about the scene as it now stands. */
const state = (page) => page.evaluate(() => {
  const table = window.fbxtool.partTable;
  const report = document.getElementById('panel').textContent;
  return {
    parts: table.length,
    names: table.map((part) => part.name),
    triangles: table.reduce((sum, part) => sum + part.triangles, 0),
    drawn: window.fbxtool.viewer.triangleCount,
    edits: window.fbxtool.edits && {
      removed: window.fbxtool.edits.removed.map((r) => r.name),
      split: window.fbxtool.edits.split.length,
      merged: window.fbxtool.edits.merged.length,
      renamed: window.fbxtool.edits.renamed.length,
      assigned: window.fbxtool.edits.assigned,
      added: window.fbxtool.edits.added,
      parts: window.fbxtool.edits.parts,
      triangles: window.fbxtool.edits.triangles,
    },
    reported: report.includes('Edits'),
    marks: (report.match(/← (removed|edited)/g) || []).length,
    status: document.getElementById('status').textContent,
    restoreOffered: !document.getElementById('restore-all').disabled,
  };
});

/** Write a glTF and report what went into it. */
async function exported(page) {
  const before = await page.evaluate(() => {
    window.__stats = window.fbxtool.lastExport;
    window.fbxtool.exportGltf();
    return true;
  });
  if (!before) return null;
  await page.waitForFunction(
    () => window.fbxtool.lastExport && window.fbxtool.lastExport !== window.__stats,
    { timeout: 300000 },
  );
  return page.evaluate(() => window.fbxtool.lastExport);
}

/** Pick along a horizontal line, and report what was hit. */
const scanline = (page, samples = 41) => page.evaluate((n) => {
  const canvas = document.getElementById('viewport');
  const hits = [];
  for (let i = 0; i < n; i++) {
    hits.push(window.fbxtool.viewer.pickPart(
      (canvas.clientWidth * (i + 0.5)) / n, canvas.clientHeight * 0.5));
  }
  return hits;
}, samples);

/** Put a file on the page and wait for it to be there. */
async function reload(page, file) {
  const seen = await page.evaluate(() => window.fbxtool.loadCount);
  await page.setInputFiles('#file-input', []);
  await page.setInputFiles('#file-input', [file]);
  await page.waitForFunction((count) => window.fbxtool.loadCount > count, seen,
    { timeout: 300000 });
  await page.waitForTimeout(500);
}

async function main() {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error('usage: node web/test/edits.js <scene.fbx> [...]');
    process.exit(2);
  }
  if (!fs.existsSync(PAGE)) {
    console.error(`${PAGE} is missing — run: python3 web/build.py`);
    process.exit(2);
  }

  const browser = await launch(chromium);
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  // The File System Access API's own Save dialog is native, and Playwright has
  // no way to drive one — asked to behave the way a browser without the API
  // already does, which falls through to the anchor download these tests wait
  // for. `addInitScript` reapplies on every navigation this page makes.
  await page.addInitScript(() => { delete window.showSaveFilePicker; });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`file://${PAGE}`);
  await page.waitForFunction(() => document.body.dataset.ready === 'true', { timeout: 20000 });

  for (const file of files) {
    console.log(path.basename(file));
    await reload(page, file);

    const start = await state(page);
    check('the file opens with nothing edited',
      start.parts > 0 && !start.edits && !start.reported && !start.restoreOffered,
      `${start.parts} parts, ${start.triangles.toLocaleString()} triangles`);
    check('and the screen holds every triangle the parts do',
      start.drawn === start.triangles, `${start.drawn} drawn`);

    // ---- delete
    const biggest = await page.evaluate(() => {
      const table = window.fbxtool.partTable;
      let at = 0;
      table.forEach((part, index) => { if (part.triangles > table[at].triangles) at = index; });
      window.fbxtool.selectPart(at);
      return { at, name: table[at].name, triangles: table[at].triangles };
    });
    await page.click('#part-delete');
    await page.waitForTimeout(200);
    const cut = await state(page);
    check('deleting a part takes it out of the scene',
      cut.parts === start.parts - 1 && !cut.names.includes(biggest.name),
      `${biggest.name} — ${biggest.triangles.toLocaleString()} triangles`);
    check('and takes exactly its own triangles with it',
      cut.triangles === start.triangles - biggest.triangles && cut.drawn === cut.triangles,
      `${start.triangles.toLocaleString()} -> ${cut.triangles.toLocaleString()}`);
    check('the report says so, and marks the model it came from',
      cut.reported && cut.edits && cut.edits.removed.includes(biggest.name) && cut.marks > 0,
      `${cut.marks} mark(s)`);
    check('and there is a way to put it back', cut.restoreOffered);

    const written = await exported(page);
    check('an export writes what is on screen, not what the file held',
      written && written.triangles === cut.drawn,
      written ? `${written.triangles.toLocaleString()} written, `
        + `${written.meshes} mesh(es) in ${written.nodes} node(s)` : 'nothing written');

    // ---- undo
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(200);
    const back = await state(page);
    check('undo puts the part back where it was',
      back.parts === start.parts && back.triangles === start.triangles
      && back.names.join('|') === start.names.join('|'),
      `${back.parts} parts, ${back.triangles.toLocaleString()} triangles`);
    check('and the report stops describing an edit', !back.reported && !back.edits);

    /* ---- the buttons, and how far back they go. Seven renames are two more
     * than are kept, so five steps back is the second name and not the file's. */
    const limit = await page.evaluate(() => {
      const { fbxtool } = window;
      const undo = document.getElementById('undo');
      const redo = document.getElementById('redo');
      const named = () => fbxtool.partTable[0].name;
      const original = named();
      fbxtool.restoreAll();
      for (let i = 1; i <= 7; i++) fbxtool.renamePart(0, `step ${i}`);
      const fresh = { undo: undo.disabled, redo: redo.disabled };
      let back = 0;
      while (!undo.disabled && back < 20) { undo.click(); back++; }
      const oldest = named();
      let forward = 0;
      while (!redo.disabled && forward < 20) { redo.click(); forward++; }
      const newest = named();
      undo.click();
      fbxtool.renamePart(0, 'another way');
      const branched = redo.disabled;
      document.getElementById('restore-all').click();
      return { original, fresh, back, oldest, forward, newest, branched, restored: named() };
    });
    check('the undo button goes five edits back, and no further',
      !limit.fresh.undo && limit.fresh.redo && limit.back === 5 && limit.oldest === 'step 2',
      `${limit.back} steps, to ${limit.oldest}`);
    check('the redo button as many forward, until something else is done',
      limit.forward === 5 && limit.newest === 'step 7' && limit.branched);
    check('and restore all still reaches the file from beyond them',
      limit.restored === limit.original, limit.restored);
    await reload(page, file);
    check('a file freshly opened has nothing to undo or redo',
      await page.isDisabled('#undo') && await page.isDisabled('#redo'));

    // ---- split
    const splittable = await page.evaluate(() => {
      // Try the parts in turn: the first that comes apart is the one to use.
      const table = window.fbxtool.partTable;
      const order = table.map((part, index) => index)
        .sort((a, b) => table[b].triangles - table[a].triangles);
      for (const index of order.slice(0, 12)) {
        const was = window.fbxtool.partTable.length;
        window.fbxtool.selectPart(index);
        window.fbxtool.splitPart(index, 'shells');
        if (window.fbxtool.partTable.length > was) {
          const made = window.fbxtool.partTable.length - was + 1;
          return { index, name: table[index].name, triangles: table[index].triangles, made };
        }
      }
      return null;
    });

    if (splittable) {
      const split = await state(page);
      check('splitting a part cuts it into its loose pieces',
        split.parts === back.parts + splittable.made - 1,
        `${splittable.name} into ${splittable.made}`);
      check('and moves no triangles at all',
        split.triangles === back.triangles && split.drawn === back.drawn,
        `${split.triangles.toLocaleString()} still there`);
      const pieces = split.names.filter((name) => name.startsWith(`${splittable.name} #`));
      check('the pieces are named after the part they came out of',
        pieces.length === splittable.made, pieces.slice(0, 3).join(', '));
      const kept = await page.evaluate((name) => window.fbxtool.partTable
        .filter((part) => part.name.startsWith(`${name} #`))
        .reduce((sum, part) => sum + part.triangles, 0), splittable.name);
      check('and between them they hold the whole of it',
        kept === splittable.triangles,
        `${kept.toLocaleString()} of ${splittable.triangles.toLocaleString()}`);

      const hits = await scanline(page);
      check('a click still finds a part once the scene has been cut up',
        hits.some((hit) => hit >= 0) && hits.every((hit) => hit < split.parts),
        `${new Set(hits.filter((h) => h >= 0)).size} distinct part(s) along the middle`);

      // One of the new pieces can be taken out on its own.
      const piece = await page.evaluate((name) => {
        const at = window.fbxtool.partTable.findIndex((part) => part.name.startsWith(`${name} #`));
        window.fbxtool.selectPart(at);
        return { at, triangles: window.fbxtool.partTable[at].triangles };
      }, splittable.name);
      await page.keyboard.press('Delete');
      await page.waitForTimeout(200);
      const trimmed = await state(page);
      check('and deleted on its own, leaving the rest of the part behind',
        trimmed.triangles === split.triangles - piece.triangles
        && trimmed.parts === split.parts - 1,
        `${piece.triangles.toLocaleString()} triangles off one piece`);
      const half = await exported(page);
      check('which the export writes as the part it is now',
        half && half.triangles === trimmed.drawn,
        half ? `${half.triangles.toLocaleString()} written` : 'nothing written');
    } else {
      check('a part that is all one piece is left alone',
        (await state(page)).status.includes('nothing to split'),
        (await state(page)).status);
    }

    // ---- by material
    const byMaterial = await page.evaluate(() => {
      const table = window.fbxtool.partTable;
      const at = table.findIndex((part) => (part.materials || []).length > 1);
      if (at < 0) return null;
      const was = table.length;
      const name = table[at].name;
      const triangles = table[at].triangles;
      window.fbxtool.selectPart(at);
      window.fbxtool.splitPart(at, 'material');
      const made = window.fbxtool.partTable.length - was + 1;
      return made > 1 ? { name, triangles, made } : null;
    });
    if (byMaterial) {
      const kept = await page.evaluate((name) => window.fbxtool.partTable
        .filter((part) => part.name.startsWith(`${name} · `))
        .map((part) => ({ name: part.name, triangles: part.triangles })), byMaterial.name);
      check('a part can be cut up by the materials it wears',
        kept.length === byMaterial.made
        && kept.reduce((sum, part) => sum + part.triangles, 0) === byMaterial.triangles,
        kept.map((k) => `${k.name.split(' · ').pop()}:${k.triangles}`).join(', '));
    } else {
      console.log('  --   no part in this file wears more than one material');
    }

    // ---- merge
    /* The inverse of the split, and checked the same way: nothing may move and
     * nothing may go missing. What makes it worth a check of its own is that a
     * merge is the one part in the scene that no node placed, so the two things
     * a part gets from its node — the mesh written in that node's own space,
     * and the line drawn round it — both have to work without one. */
    await page.evaluate(() => window.fbxtool.restoreAll());
    await page.waitForTimeout(200);
    const intact = await state(page);
    /* Picked with the mouse, holding the key, rather than by calling the page's
     * own selectPart. A merge is the one edit that needs two parts, and the
     * only way to say so is a gesture — so the gesture is what has to be
     * checked. Asking the page to select for us would prove the edit and miss
     * the whole of the way in to it. */
    const spots = await page.evaluate(() => {
      const canvas = document.getElementById('viewport');
      const found = new Map();
      for (let y = 1; y < 24; y++) {
        for (let x = 1; x < 48; x++) {
          const at = [(canvas.clientWidth * x) / 48, (canvas.clientHeight * y) / 24];
          const hit = window.fbxtool.viewer.pickPart(at[0], at[1]);
          if (hit >= 0 && !found.has(hit)) found.set(hit, at);
        }
      }
      const box = canvas.getBoundingClientRect();
      return [...found].map(([index, at]) => ({ index, x: box.left + at[0], y: box.top + at[1] }));
    });
    if (intact.parts > 1 && spots.length > 1) {
      // Pressed with one part picked, it says what the second would take
      // rather than doing nothing — which is what a dead button looks like.
      await page.mouse.click(spots[0].x, spots[0].y);
      await page.waitForTimeout(150);
      await page.click('#part-merge');
      await page.waitForTimeout(200);
      const alone = await state(page);
      check('merging one part says what it would take, and changes nothing',
        alone.parts === intact.parts && /ctrl-click another/.test(alone.status),
        alone.status);

      await page.keyboard.down('Control');
      await page.mouse.click(spots[1].x, spots[1].y);
      await page.keyboard.up('Control');
      await page.waitForTimeout(150);
      const picked = await page.evaluate(() => {
        const table = window.fbxtool.partTable;
        const order = window.fbxtool.selectedParts;
        return {
          order,
          names: order.map((index) => table[index].name),
          triangles: order.reduce((sum, index) => sum + table[index].triangles, 0),
          picked: order,
        };
      });
      check('a modified click picks a second part without letting the first go',
        picked.picked.length === 2, picked.names.join(' + '));
      /* And shift does not, however tempting a second modifier is: shift and
       * the pointer is how the camera pans, and a pan that ends where it began
       * is a click. Sharing the key meant panning quietly picked a part, and a
       * second part picked is one that can no longer be renamed. */
      await page.keyboard.down('Shift');
      await page.mouse.move(spots[0].x, spots[0].y);
      await page.mouse.down();
      await page.mouse.move(spots[0].x + 2, spots[0].y + 1);
      await page.mouse.move(spots[0].x, spots[0].y);
      await page.mouse.up();
      await page.keyboard.up('Shift');
      await page.waitForTimeout(150);
      const panned = await page.evaluate(() => window.fbxtool.selectedParts.length);
      check('but panning the camera with shift does not pick anything else',
        panned <= 1, `${panned} part(s) picked after a shift pan`);
      // Put the two back, since the merge below is about them.
      await page.mouse.click(spots[0].x, spots[0].y);
      await page.keyboard.down('Control');
      await page.mouse.click(spots[1].x, spots[1].y);
      await page.keyboard.up('Control');
      await page.waitForTimeout(150);
      const ringed = await page.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => resolve()));
        await new Promise((resolve) => requestAnimationFrame(() => resolve()));
        const canvas = document.getElementById('viewport');
        const gl = canvas.getContext('webgl2');
        const pixels = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        // The line is drawn in one colour and nothing else in the scene is.
        let lit = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i] > 220 && pixels[i + 1] > 100 && pixels[i + 1] < 160
            && pixels[i + 2] < 60) lit++;
        }
        return lit;
      });
      check('and both of them are drawn round, not just the last',
        ringed > 0, `${ringed} pixel(s) of line`);

      await page.click('#part-merge');
      await page.waitForTimeout(200);
      const merged = await state(page);
      check('merging joins them into one part',
        merged.parts === intact.parts - 1, `${picked.names.length} into 1`);
      check('and moves no triangles at all',
        merged.triangles === intact.triangles && merged.drawn === intact.drawn,
        `${merged.triangles.toLocaleString()} still there`);
      const held = await page.evaluate((names) => {
        const part = window.fbxtool.partTable.find((entry) => !names.includes(entry.name)
          && entry.name.includes(' + '));
        return part ? { name: part.name, triangles: part.triangles } : null;
      }, picked.names);
      check('the part that is left holds the whole of both',
        held && held.triangles === picked.triangles,
        held ? `${held.name} — ${held.triangles.toLocaleString()} of `
          + `${picked.triangles.toLocaleString()}` : 'no merged part found');
      check('and the report says what was merged out of what',
        merged.reported && merged.edits && merged.edits.merged === 1,
        merged.status);

      const joined = await exported(page);
      check('an export writes the merge as the one mesh it now is',
        joined && joined.triangles === merged.drawn,
        joined ? `${joined.triangles.toLocaleString()} written, `
          + `${joined.meshes} mesh(es) in ${joined.nodes} node(s)` : 'nothing written');

      const hits = await scanline(page);
      check('a click finds the merged part like any other',
        hits.some((hit) => hit >= 0) && hits.every((hit) => hit < merged.parts),
        `${new Set(hits.filter((h) => h >= 0)).size} distinct part(s) along the middle`);

      // The split button becomes an unmerge on a part that was merged.
      await page.evaluate((name) => window.fbxtool.selectPart(
        window.fbxtool.partTable.findIndex((part) => part.name === name)), held.name);
      const label = await page.textContent('#part-split');
      check('the split button offers to undo the merge instead',
        label.trim() === 'Unmerge', label.trim());
      await page.click('#part-split');
      await page.waitForTimeout(200);
      const apart = await state(page);
      check('and taking it apart gives back the parts it was made of, by name',
        apart.parts === intact.parts
        && picked.names.every((name) => apart.names.includes(name)),
        apart.names.slice(0, 4).join(', '));
      check('with every triangle still where it was',
        apart.triangles === intact.triangles && apart.drawn === intact.drawn,
        `${apart.triangles.toLocaleString()} still there`);

      /* Merged once more, so the export of a merge can be read back. The
       * parts are found by name: an unmerge puts them back in the order the
       * merge held them, which is not the order they were picked in. */
      await page.evaluate((names) => {
        const table = window.fbxtool.partTable;
        const indices = names.map((name) => table.findIndex((part) => part.name === name));
        window.fbxtool.selectParts(indices);
        window.fbxtool.mergeParts(indices);
      }, picked.names);
      await page.waitForTimeout(200);

      /* And where it lands. Every other mesh here is written in its node's own
       * space and put where that node says; a merge is written in world space
       * under a node that says nothing. Getting those two the wrong way round
       * would move the part and would not change a single count, so the only
       * check that can see it is reading the export back and finding the scene
       * standing exactly where it stood. */
      /* Measured against the scene around it rather than in units of its own:
       * a glTF is written in metres and this file is in centimetres, so the
       * copy that comes back is a hundredth the size and every absolute number
       * differs. Where the part sits inside the whole does not. */
      const boxOf = (name) => page.evaluate((called) => {
        /* However many parts now go by that name. A mesh wearing several
         * materials is written as one mesh of a primitive each, and a
         * primitive is read back as a part of its own — so the merge comes
         * back as one part per material it wore, named after it. */
        const parts = window.fbxtool.partTable.filter((entry) => entry.name === called
          || entry.name.startsWith(`${called}/`));
        if (!parts.length) return null;
        const min = window.fbxtool.viewer.meshMin;
        const max = window.fbxtool.viewer.meshMax;
        const size = [0, 1, 2].map((k) => (max[k] - min[k]) || 1);
        const low = [0, 1, 2].map((k) => Math.min(...parts.map((part) => part.min[k])));
        const high = [0, 1, 2].map((k) => Math.max(...parts.map((part) => part.max[k])));
        return {
          box: [...low, ...high].map((value, at) => (value - min[at % 3]) / size[at % 3]),
          triangles: parts.reduce((sum, part) => sum + part.triangles, 0),
        };
      }, name);
      const stood = await boxOf(held.name);
      const copy = path.join(os.tmpdir(), 'fbxtool-merged.glb');
      const downloaded = page.waitForEvent('download', { timeout: 180000 });
      await page.click('#export-gltf');
      // A car with a game's own material asks, in a menu, which reading to
      // write; confirming whatever it defaults to (the view) is a plain
      // export in every way this file cares about.
      if (!(await page.evaluate(() => document.getElementById('export-menu').hidden))) {
        await page.click('#export-confirm');
      }
      const download = await downloaded;
      await download.saveAs(copy);
      await reload(page, copy);
      const round = await boxOf(held.name);
      const drawn = await page.evaluate(() => window.fbxtool.viewer.triangleCount);
      check('and comes back holding what it held',
        round && round.triangles === held.triangles && drawn === merged.drawn,
        round ? `${round.triangles.toLocaleString()} of `
          + `${held.triangles.toLocaleString()}` : 'nothing came back under that name');
      check('and stands where it stood, not where a node would have put it',
        stood && round
        && stood.box.every((value, at) => Math.abs(value - round.box[at]) < 5e-3),
        round ? `${round.box.map((v) => v.toFixed(3)).join(',')} against `
          + `${stood.box.map((v) => v.toFixed(3)).join(',')}` : 'nothing to compare');

      // The round trip left the exported copy on screen; this run is about the
      // file it came from.
      await reload(page, file);
    } else {
      console.log('  --   nothing here can be picked twice, so there is nothing to merge');
    }

    // ---- rename
    /* Typed into the field, the way a hand does it, because the field is the
     * whole of the gesture. What makes this worth checking past the readout is
     * where the name has to end up: on the node in the export, since a name is
     * what a car's config, the clips beside it and the game look a part up by.
     * A rename nobody can see downstream would be a rename in appearance only.
     */
    await page.evaluate(() => window.fbxtool.restoreAll());
    await page.waitForTimeout(200);
    const named = await state(page);
    await page.evaluate(() => window.fbxtool.selectPart(0));
    await page.waitForTimeout(150);
    const called = named.names[0];
    await page.fill('#part-name', 'DOOR_L');
    await page.press('#part-name', 'Enter');
    await page.waitForTimeout(300);
    const callsIt = await state(page);
    check('a part can be called something else',
      callsIt.names[0] === 'DOOR_L' && callsIt.parts === named.parts,
      callsIt.status);
    check('and nothing about the geometry moves with it',
      callsIt.triangles === named.triangles && callsIt.drawn === named.drawn,
      `${callsIt.triangles.toLocaleString()} still there`);
    check('the report calls it a rename and marks the model it is',
      callsIt.reported && callsIt.edits && callsIt.edits.renamed === 1
      && callsIt.marks > 0, `${callsIt.marks} mark(s)`);

    const under = await exported(page);
    check('an export writes the node under the name it now goes by',
      under && (under.nodeNames || []).includes('DOOR_L')
      && !(under.nodeNames || []).includes(called),
      (under.nodeNames || []).slice(0, 6).join(', '));
    check('and calls that a rename rather than a node it dropped',
      under && under.dropped
      && under.dropped.renamed.includes(`${called} → DOOR_L`)
      && !under.dropped.nodes.includes(called),
      under && under.dropped ? `renamed ${under.dropped.renamed.join(', ')}, `
        + `dropped ${under.dropped.nodes.length} node(s)` : 'nothing written');

    // Cleared, it goes back to what the file called it, and the edit is over.
    await page.evaluate(() => window.fbxtool.selectPart(0));
    await page.fill('#part-name', '');
    await page.press('#part-name', 'Enter');
    await page.waitForTimeout(300);
    const restored = await state(page);
    check('clearing the field gives the file’s own name back',
      restored.names[0] === called && !restored.edits && !restored.reported, restored.status);

    // Escape leaves the name alone, however much was typed over it.
    await page.evaluate(() => window.fbxtool.selectPart(0));
    await page.fill('#part-name', 'NOT_THIS');
    await page.press('#part-name', 'Escape');
    await page.waitForTimeout(250);
    const escaped = await state(page);
    check('and Escape gives up on what was typed',
      escaped.names[0] === called && !escaped.edits,
      await page.inputValue('#part-name'));

    // ---- materials
    const beforeMaterials = await state(page);
    const dressed = await page.evaluate(() => {
      const groups = window.fbxtool.materials;
      if (groups.length < 2) return null;
      const worn = (window.fbxtool.partTable[0].materials || [])[0];
      const target = groups.find((group) => group.name !== worn) || groups[0];
      window.fbxtool.selectPart(0);
      window.fbxtool.assignMaterial(0, target.slots[0]);
      return {
        name: target.name,
        wearing: window.fbxtool.partTable[0].materials,
        triangles: window.fbxtool.viewer.triangleCount,
        palette: window.fbxtool.palette.length,
      };
    });
    if (dressed) {
      const after = await state(page);
      check('a part can be given a different material',
        dressed.wearing.length === 1 && dressed.wearing[0] === dressed.name,
        `${after.names[0]} wears ${dressed.wearing.join(', ')}`);
      check('and the geometry is untouched by it',
        dressed.triangles === beforeMaterials.drawn && after.parts === beforeMaterials.parts,
        `${dressed.triangles.toLocaleString()} triangles, ${after.parts} parts`);
      check('the report counts it as a change to the scene',
        after.edits && after.edits.assigned === 1, `${after.edits && after.edits.assigned}`);
    }

    const added = await page.evaluate(() => {
      const before = window.fbxtool.palette.length;
      window.fbxtool.selectPart(0);
      window.fbxtool.addMaterial(0);
      const name = window.fbxtool.edits.added[0];
      const wearing = window.fbxtool.partTable[0].materials.slice();
      const grown = window.fbxtool.palette.length;
      window.fbxtool.undo();
      const undone = window.fbxtool.palette.length;
      window.fbxtool.redo();
      return { before, name, wearing, grown, undone, redone: window.fbxtool.palette.length };
    });
    check('a material that is not in the file can be added and worn',
      added.grown === added.before + 1 && added.wearing.length === 1
      && added.wearing[0] === added.name, `${added.name} on the first part`);
    check('undo takes it back off the palette, redo puts it back',
      added.undone === added.before && added.redone === added.before + 1,
      `${added.before} -> ${added.grown} -> ${added.undone} -> ${added.redone}`);
    // ---- renaming
    const renamed = await page.evaluate(async () => {
      const row = document.querySelector('.material');
      if (!row) return null;
      const was = row.dataset.key;
      const shown = row.querySelector('.material-name').textContent;
      // Through the field, the way it is actually used.
      row.open = true;
      const field = row.querySelector('input[data-field="name"]');
      field.value = 'Renamed by hand';
      field.dispatchEvent(new Event('change', { bubbles: true }));
      const after = document.querySelector(`.material[data-key="${CSS.escape(was)}"]`);
      // A setting made after the rename must land on the same material.
      window.fbxtool.editMaterial(was, { roughness: 0.77 });
      const wearing = window.fbxtool.palette
        .filter((material) => material.fromFile.name === was);
      return {
        was,
        shown,
        key: after && after.dataset.key,
        now: after && after.querySelector('.material-name').textContent,
        note: after && after.querySelector('.material-was')
          ? after.querySelector('.material-was').textContent : '',
        named: wearing.length && wearing.every((material) => material.name === 'Renamed by hand'),
        rough: wearing.length && wearing.every((material) => material.roughness === 0.77),
        override: JSON.stringify(window.fbxtool.overrides[was] || null),
      };
    });
    if (renamed) {
      check('a material can be called something else',
        renamed.now === 'Renamed by hand' && renamed.named,
        `${renamed.shown} -> ${renamed.now}`);
      check('while staying filed under the name the file gave it',
        renamed.key === renamed.was && renamed.rough
        && /"name":"Renamed by hand"/.test(renamed.override) && /0.77/.test(renamed.override),
        renamed.override);
      check('and the row says what it used to be called',
        renamed.note.includes(renamed.was), renamed.note);
      const clash = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('.material')];
        if (rows.length < 2) return null;
        window.fbxtool.renameMaterial(rows[1].dataset.key, 'Renamed by hand');
        return {
          status: document.getElementById('status').textContent,
          name: rows[1].querySelector('.material-name').textContent,
        };
      });
      if (clash) {
        check('but not the same thing as another material',
          /already called/.test(clash.status) && clash.name !== 'Renamed by hand',
          clash.status);
      }
    }

    const dressedExport = await exported(page);
    check('and an export writes the scene wearing it',
      dressedExport && dressedExport.triangles === (await state(page)).drawn,
      dressedExport ? `${dressedExport.triangles.toLocaleString()} written, `
        + `${dressedExport.materials} material(s)` : 'nothing written');

    // ---- restore
    // Whatever the file allowed above, leave the scene edited so that putting
    // it all back is the same test for every file.
    const offered = await page.evaluate(() => {
      if (!window.fbxtool.edits) {
        window.fbxtool.selectPart(0);
        window.fbxtool.deletePart(0);
      }
      return !!window.fbxtool.edits && !document.getElementById('restore-all').disabled;
    });
    check('an edited scene offers to put itself back', offered);
    await page.click('#restore-all');
    await page.waitForTimeout(300);
    const whole = await state(page);
    check('and everything goes back at once',
      whole.parts === start.parts && whole.triangles === start.triangles
      && !whole.edits && !whole.reported && whole.marks === 0,
      `${whole.parts} parts, ${whole.triangles.toLocaleString()} triangles`);
    const again = await exported(page);
    check('with the export writing the whole file once more',
      again && again.triangles === start.drawn,
      again ? `${again.triangles.toLocaleString()} written` : 'nothing written');
    console.log('');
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
