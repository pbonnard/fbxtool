/* Merge a numbered-fragment OBJ export into one document.
 *
 * Some downloads split one model into many small `.obj` files instead of one
 * with several `o`/`g` parts — a raw OBJ dump of Sketchfab's "9T" arrived as
 * 361 `model_N.obj` files, none of them the whole car (the largest held 1.1%
 * of the combined 11.4M vertices). `chooseSources` in main.js is built for a
 * different shape entirely — a handful of files that are each a COMPLETE
 * alternate export of the same scene (a `.max` beside an `.fbx` beside an
 * `.obj`) — so pointed at a per-part dump it keeps the one fragment with the
 * most geometry and throws the other 360 away, which is indistinguishable
 * from the drop not working at all.
 *
 * A numbered-fragment group is found by name and merged into one OBJ
 * document before it ever reaches that picker: OBJ already supports many
 * parts in one file through repeated `o`/`g` lines (obj.js starts a new part
 * at every name change), so merging only has to concatenate the fragments'
 * text with their vertex/UV/normal indices renumbered onto the combined
 * file's running counts. No change to the OBJ reader itself is needed.
 *
 * Each fragment is also welded before it is merged in: a raw per-part dump
 * can write a fresh vertex/UV/normal record for every face corner even where
 * many corners share the exact same one, and at real scale that redundancy
 * is the difference between a model that loads and a browser tab that runs
 * out of memory before it does. See weldFragmentText below.
 *
 * Pure text in, text out — no DOM, no File API — so this is exercised
 * directly under Node in web/test/units.js. The browser-facing half (turning
 * a FileList into merged synthetic Files) lives in main.js beside the picker
 * it feeds.
 */
'use strict';

const FbxObjMerge = (function () {
  // Below this many files sharing a stem, treat them as alternates (two LOD
  // exports, a couple of differently-dated saves) rather than fragments of
  // one model — a genuine per-part dump runs to dozens or hundreds of files,
  // not two or three.
  const MIN_GROUP = 5;

  /** A file's basename split into a shared stem and its trailing number —
   * `model_12.obj` -> { stem: 'model', index: 12 } — or null if the name
   * (extension aside) does not end in one. */
  function fragmentKey(name) {
    const base = name.replace(/\.[^./\\]+$/, '');
    const m = /^(.*?)[-_. ]?(\d+)$/.exec(base);
    if (!m) return null;
    return { stem: m[1].toLowerCase(), index: Number(m[2]) };
  }

  /**
   * Split a list of `.obj` file names into fragment groups worth merging and
   * everything else, passed through untouched.
   *
   * Returns `{ fragments, passthrough }`: `fragments` is
   * `[{ stem, names }]` with `names` in ascending index order, ready to read
   * and merge; `passthrough` is every other name, in the order it was given.
   */
  function groupFragments(names) {
    const groups = new Map();
    const passthrough = [];
    for (const name of names) {
      if (!/\.obj$/i.test(name)) { passthrough.push(name); continue; }
      const key = fragmentKey(name);
      if (!key) { passthrough.push(name); continue; }
      if (!groups.has(key.stem)) groups.set(key.stem, []);
      groups.get(key.stem).push({ name, index: key.index });
    }
    const fragments = [];
    for (const [stem, files] of groups) {
      if (files.length < MIN_GROUP) { passthrough.push(...files.map((f) => f.name)); continue; }
      files.sort((a, b) => a.index - b.index);
      fragments.push({ stem, names: files.map((f) => f.name) });
    }
    return { fragments, passthrough };
  }

  /**
   * Weld exact-duplicate vertex/UV/normal records within one fragment's own
   * text, before it ever reaches the cross-fragment offset shift.
   *
   * A raw per-part OBJ dump can write a fresh record for every face corner
   * even where two corners share the exact same point — one part of the "9T"
   * dump held 131,066 position records for only 13,272 distinct points, and
   * across the whole 361-file drop positions ran 3-to-1 redundant, normals
   * almost 5-to-1. That is the difference between a model that loads and one
   * that runs the browser tab out of memory before it does.
   *
   * Position, UV and normal are welded as three independent pools — exactly
   * how OBJ already indexes them per corner (`v/vt/vn`) — so two corners
   * merge whenever the pool they are looking at matches, even if another of
   * their three attributes differs. Matched on exact text, not proximity: two
   * records merge only when byte-identical, so this can never close a UV seam
   * or a hard-normal edge the source file meant to keep open.
   */
  function weldFragmentText(text) {
    const vLines = []; const vtLines = []; const vnLines = [];
    const vMap = new Map(); const vtMap = new Map(); const vnMap = new Map();
    // 1-based, so remap[0] is an unused placeholder and remap[n] is n's new index.
    const vRemap = [0]; const vtRemap = [0]; const vnRemap = [0];
    const outLines = [];

    const pool = (stripped, lines, map, remap) => {
      let idx = map.get(stripped);
      if (idx === undefined) { idx = lines.length + 1; lines.push(stripped); map.set(stripped, idx); }
      remap.push(idx);
    };
    // A negative index counts backward from how many of that pool are
    // declared so far — resolved here, before welding, against the ORIGINAL
    // count at this point in the file, then looked up like any other index.
    const resolve = (token, remap, countSoFar) => {
      if (!token) return token;
      const n = parseInt(token, 10);
      if (!Number.isFinite(n) || n === 0) return token;
      return String(n > 0 ? remap[n] : remap[countSoFar + n + 1]);
    };

    for (const raw of text.split(/\r?\n/)) {
      const stripped = raw.trim();
      if (stripped.startsWith('v ')) { pool(stripped, vLines, vMap, vRemap); continue; }
      if (stripped.startsWith('vt ')) { pool(stripped, vtLines, vtMap, vtRemap); continue; }
      if (stripped.startsWith('vn ')) { pool(stripped, vnLines, vnMap, vnRemap); continue; }
      if (stripped.startsWith('f ')) {
        const corners = stripped.slice(2).trim().split(/\s+/).map((corner) => {
          const parts = corner.split('/');
          if (parts[0]) parts[0] = resolve(parts[0], vRemap, vRemap.length - 1);
          if (parts.length > 1 && parts[1]) parts[1] = resolve(parts[1], vtRemap, vtRemap.length - 1);
          if (parts.length > 2 && parts[2]) parts[2] = resolve(parts[2], vnRemap, vnRemap.length - 1);
          return parts.join('/');
        });
        outLines.push(`f ${corners.join(' ')}`);
        continue;
      }
      outLines.push(raw);
    }
    // Where in the file the deduped pools land does not matter to obj.js —
    // only the order of `o`/`g`/`f` lines relative to each other does, and
    // that is exactly what outLines kept.
    return [...vLines, ...vtLines, ...vnLines, ...outLines].join('\n');
  }

  /** Shift one face-corner index onto the merged file's running count. A
   * positive index is local to its own fragment (OBJ counts from 1 at the
   * top of the file it was written in) and moves by that fragment's starting
   * offset; a negative one already counts backward from "vertices declared
   * so far", which is still the right answer once "so far" spans the whole
   * merged file rather than just this fragment. */
  function shiftIndex(token, base, countSoFar) {
    if (!token) return token;
    const n = parseInt(token, 10);
    if (!Number.isFinite(n) || n === 0) return token;
    return String(n > 0 ? n + base : countSoFar + n + 1);
  }

  /** Rewrite one `f` line's indices, preserving its `v`, `v/vt` or `v//vn`
   * shape exactly — an empty UV or normal field must stay empty. */
  function rewriteFace(line, counts, base) {
    const corners = line.slice(2).trim().split(/\s+/);
    const out = corners.map((corner) => {
      const parts = corner.split('/');
      if (parts[0]) parts[0] = shiftIndex(parts[0], base.v, counts.v);
      if (parts.length > 1 && parts[1]) parts[1] = shiftIndex(parts[1], base.vt, counts.vt);
      if (parts.length > 2 && parts[2]) parts[2] = shiftIndex(parts[2], base.vn, counts.vn);
      return parts.join('/');
    });
    return `f ${out.join(' ')}`;
  }

  /**
   * Concatenate fragments' OBJ text into one valid multi-part OBJ.
   *
   * `texts` is `[{ name, text }]` in the order to combine. `mtllib` and
   * `usemtl` lines pass through unchanged — a shared material name across
   * fragments already resolves to one material in obj.js's own reader — and
   * so does everything else that is not a vertex pool or a face.
   */
  function mergeObjText(texts) {
    const counts = { v: 0, vt: 0, vn: 0 };
    const usedNames = new Set();
    const parts = [];
    for (const { text } of texts) {
      const base = { v: counts.v, vt: counts.vt, vn: counts.vn };
      const lines = weldFragmentText(text).split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const stripped = lines[i].trim();
        if (stripped.startsWith('v ')) { counts.v++; continue; }
        if (stripped.startsWith('vt ')) { counts.vt++; continue; }
        if (stripped.startsWith('vn ')) { counts.vn++; continue; }
        if (stripped.startsWith('o ') || stripped.startsWith('g ')) {
          // Two fragments naming the same part would otherwise be read as one
          // part split across the file — obj.js only starts a new piece when
          // the name changes — so a repeat gets disambiguated here.
          const wanted = stripped.slice(2).trim();
          let unique = wanted;
          let n = 2;
          while (usedNames.has(unique)) unique = `${wanted} (${n++})`;
          usedNames.add(unique);
          lines[i] = `${stripped[0]} ${unique}`;
          continue;
        }
        if (stripped.startsWith('f ')) lines[i] = rewriteFace(stripped, counts, base);
      }
      parts.push(lines.join('\n'));
    }
    return parts.join('\n');
  }

  return { MIN_GROUP, fragmentKey, groupFragments, weldFragmentText, mergeObjText };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = FbxObjMerge;
