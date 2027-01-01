/* Taking a part out of a scene, taking a part apart, and putting parts together.
 *
 * The geometry behind the two edits the viewer offers, kept away from the DOM
 * so it can be run on its own. A piece is a triangle soup — nine floats of
 * position per triangle, nine of normal, six of UV, three of material slot —
 * and both splits answer with lists of triangle indices into it rather than
 * with new vertex data. Nothing is copied until `slice`, so splitting a split
 * costs no more than splitting once.
 *
 * `join` runs the other way, taking pieces already cut and laying them end to
 * end as one. It is the only thing here that has to copy: a merge spans parts
 * that were never one array, so there is no numbering left to answer in.
 */
'use strict';

const FbxEdits = (function () {
  /**
   * Number the corners, welding the ones that stand at the same point.
   *
   * Exact equality is the right test here and not a tolerance: every corner of
   * a part came out of one triangulation of one vertex array through one
   * matrix, so two corners of the same vertex are the same bits. What differs
   * by a rounding step belongs to a different vertex, whatever it looks like on
   * screen. Zero is the one value with two spellings, so it is spelled once.
   */
  function weldCorners(piece) {
    const count = piece.triangleCount * 3;
    const positions = piece.positions;
    const bits = new Int32Array(positions.buffer, positions.byteOffset, count * 3);
    const ids = new Int32Array(count);
    /* Numbered by hashing the three words rather than by spelling them out.
     *
     * Writing the key as `${x},${y},${z}` is the same test and reads better,
     * and it costs a string per corner — a million of them on one car's body,
     * each thirty characters, all of them alive at once because the map is
     * holding them. Hashed instead, what the map holds is a number and a
     * handful of candidates to tell a collision from a match, which is what
     * the exporter's own weld has always done.
     */
    const kept = new Int32Array(count * 3);
    const buckets = new Map();
    let next = 0;
    for (let corner = 0; corner < count; corner++) {
      const at = corner * 3;
      // Zero is the one value with two spellings, so it is spelled once.
      const x = positions[at] === 0 ? 0 : bits[at];
      const y = positions[at + 1] === 0 ? 0 : bits[at + 1];
      const z = positions[at + 2] === 0 ? 0 : bits[at + 2];
      let hash = Math.imul(2166136261 ^ x, 16777619);
      hash = Math.imul(hash ^ y, 16777619);
      hash = Math.imul(hash ^ z, 16777619) >>> 0;
      let id = -1;
      const bucket = buckets.get(hash);
      if (bucket !== undefined) {
        for (let i = 0; i < bucket.length; i++) {
          const candidate = bucket[i];
          const to = candidate * 3;
          if (kept[to] === x && kept[to + 1] === y && kept[to + 2] === z) {
            id = candidate;
            break;
          }
        }
      }
      if (id < 0) {
        id = next++;
        const to = id * 3;
        kept[to] = x;
        kept[to + 1] = y;
        kept[to + 2] = z;
        if (bucket !== undefined) bucket.push(id);
        else buckets.set(hash, [id]);
      }
      ids[corner] = id;
    }
    return { ids, vertexCount: next };
  }

  /**
   * The loose pieces of a part: triangles joined through shared vertices, in
   * groups, biggest first. A wheel modelled as rim, tyre and hub and saved as
   * one mesh comes back as three.
   */
  function shells(piece) {
    const { ids, vertexCount } = weldCorners(piece);
    const parent = new Int32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) parent[i] = i;
    const find = (start) => {
      let node = start;
      while (parent[node] !== node) {
        parent[node] = parent[parent[node]];   // halve the path on the way up
        node = parent[node];
      }
      return node;
    };
    const join = (a, b) => {
      const rootA = find(a);
      const rootB = find(b);
      if (rootA !== rootB) parent[rootB] = rootA;
    };

    const faces = piece.triangleCount;
    for (let face = 0; face < faces; face++) {
      join(ids[face * 3], ids[face * 3 + 1]);
      join(ids[face * 3], ids[face * 3 + 2]);
    }

    const groups = new Map();
    for (let face = 0; face < faces; face++) {
      const root = find(ids[face * 3]);
      let group = groups.get(root);
      if (!group) groups.set(root, group = []);
      group.push(face);
    }
    return [...groups.values()]
      .sort((a, b) => b.length - a.length)
      .map((group) => Int32Array.from(group));
  }

  /**
   * The part grouped by the material each triangle wears, in slot order. One
   * mesh holding a car's body and its glass comes back as two.
   */
  function byMaterial(piece) {
    const groups = new Map();
    for (let face = 0; face < piece.triangleCount; face++) {
      const slot = piece.materials[face * 3];
      let group = groups.get(slot);
      if (!group) groups.set(slot, group = []);
      group.push(face);
    }
    return [...groups.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([slot, faces]) => ({ slot, faces: Int32Array.from(faces) }));
  }

  /** The named triangles of a piece, as a piece in their own right. */
  function slice(piece, faces) {
    if (!faces) return piece;
    const count = faces.length;
    const positions = new Float32Array(count * 9);
    const normals = new Float32Array(count * 9);
    const uvs = new Float32Array(piece.uvs && piece.uvs.length ? count * 6 : 0);
    const materials = new Float32Array(count * 3);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];

    for (let i = 0; i < count; i++) {
      const face = faces[i];
      for (let k = 0; k < 9; k++) {
        positions[i * 9 + k] = piece.positions[face * 9 + k];
        normals[i * 9 + k] = piece.normals[face * 9 + k];
      }
      for (let corner = 0; corner < 3; corner++) {
        for (let k = 0; k < 3; k++) {
          const value = positions[i * 9 + corner * 3 + k];
          if (value < min[k]) min[k] = value;
          if (value > max[k]) max[k] = value;
        }
      }
      if (uvs.length) {
        for (let k = 0; k < 6; k++) uvs[i * 6 + k] = piece.uvs[face * 6 + k];
      }
      for (let k = 0; k < 3; k++) materials[i * 3 + k] = piece.materials[face * 3 + k];
    }

    return {
      ...piece,
      positions,
      normals,
      uvs,
      materials,
      triangleCount: count,
      // A slice is counted in the triangles it kept: which polygons they were
      // cut from is a fact about the file, not about what is left of it.
      polygonCount: count,
      min,
      max,
    };
  }

  /**
   * Several pieces as one, in the order given: the counterpart of `slice`.
   *
   * A copy and not a weld. Two parts that meet keep both their surfaces, and
   * two that overlap keep both of those — a merge says the triangles are one
   * part from here on, not that the geometry has been made watertight. The
   * material slot rides on the triangle, so a merge of parts wearing different
   * materials still draws each of them in what it wore.
   */
  function join(pieces) {
    const kept = pieces.filter((piece) => piece && piece.triangleCount);
    if (kept.length < 2) return kept[0] || null;
    const triangleCount = kept.reduce((sum, piece) => sum + piece.triangleCount, 0);
    // One piece with UVs is enough to need room for them; the pieces without
    // leave nought where the others have theirs, which is what an untextured
    // part is drawn with anyway.
    const hasUv = kept.some((piece) => piece.uvs && piece.uvs.length);
    const positions = new Float32Array(triangleCount * 9);
    const normals = new Float32Array(triangleCount * 9);
    const uvs = new Float32Array(hasUv ? triangleCount * 6 : 0);
    const materials = new Float32Array(triangleCount * 3);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];

    let vertexAt = 0;
    let cornerAt = 0;
    for (const piece of kept) {
      positions.set(piece.positions.subarray(0, piece.triangleCount * 9), vertexAt);
      normals.set(piece.normals.subarray(0, piece.triangleCount * 9), vertexAt);
      if (uvs.length && piece.uvs && piece.uvs.length) {
        uvs.set(piece.uvs.subarray(0, piece.triangleCount * 6), cornerAt * 2);
      }
      materials.set(piece.materials.subarray(0, piece.triangleCount * 3), cornerAt);
      vertexAt += piece.triangleCount * 9;
      cornerAt += piece.triangleCount * 3;
      for (let k = 0; k < 3; k++) {
        if (piece.min[k] < min[k]) min[k] = piece.min[k];
        if (piece.max[k] > max[k]) max[k] = piece.max[k];
      }
    }

    return {
      ...kept[0],
      positions,
      normals,
      uvs,
      materials,
      hasUv,
      triangleCount,
      // Counted in triangles, like a slice: which polygons they were cut from
      // is a fact about the file, not about what has been made of them.
      polygonCount: triangleCount,
      min,
      max,
      materialNames: [...new Set(kept.flatMap((piece) => piece.materialNames || []))],
      /* A lens colour belongs to a part, and a merge is a new part. It keeps
       * one only where every piece of it was the same lens: otherwise a body
       * merged with a lamp would be tinted the colour of the lamp, over the
       * whole of it. */
      lens: kept.every((piece) => sameLens(piece.lens, kept[0].lens)) ? kept[0].lens : null,
    };
  }

  /** Whether two parts are lit as the same lens, either of them being none. */
  function sameLens(a, b) {
    if (!a || !b) return !a && !b;
    return a.length === b.length && a.every((value, at) => value === b[at]);
  }

  /**
   * The same piece wearing one material throughout.
   *
   * A copy rather than a repaint in place: a piece cut from a part that has
   * not been split is that part's own piece, and the part must still be there
   * to go back to.
   */
  function paint(piece, slot) {
    const materials = new Float32Array(piece.triangleCount * 3);
    materials.fill(slot);
    return { ...piece, materials };
  }

  /** Read a list of triangles back through the one it was taken from. */
  function through(outer, inner) {
    if (!outer) return inner;
    const out = new Int32Array(inner.length);
    for (let i = 0; i < inner.length; i++) out[i] = outer[inner[i]];
    return out;
  }

  /** Every triangle of a piece, in order — what a whole part stands for. */
  function every(count) {
    const faces = new Int32Array(count);
    for (let i = 0; i < count; i++) faces[i] = i;
    return faces;
  }

  /**
   * The cuts of a part as one piece, with the way back to what they came from.
   *
   * A cut is a part and, where it was split first, the triangles of that part
   * it brought: `{ source, faces }`, with `faces` null for the whole of it.
   * `pieceOf` answers with the piece a source names, or nothing where that part
   * is not in the scene — a cut of a part that is gone is dropped rather than
   * drawn empty.
   *
   * One cut comes back as itself, so an ordinary part costs no copy at all.
   */
  function gather(cuts, pieceOf) {
    const slices = [];
    const from = [];
    for (const cut of cuts) {
      const source = pieceOf(cut.source);
      if (!source) continue;
      const piece = slice(source, cut.faces);
      if (!piece.triangleCount) continue;
      slices.push(piece);
      from.push(cut);
    }
    if (!slices.length) return null;
    return { piece: slices.length === 1 ? slices[0] : join(slices), slices, from };
  }

  /**
   * Read a list of a gathered piece's triangles back into cuts of its parts.
   *
   * The pieces were laid end to end in the order they were gathered, so where
   * one run ends and the next begins is all it takes to sort a cut of the whole
   * back into a cut of each. What comes back is in each part's own numbering,
   * which is what a segment holds and what an export slices by.
   */
  function apart(gathered, faces) {
    const out = [];
    let at = 0;
    gathered.slices.forEach((piece, index) => {
      const start = at;
      at += piece.triangleCount;
      const local = [];
      for (const face of faces) if (face >= start && face < at) local.push(face - start);
      if (!local.length) return;
      out.push({
        source: gathered.from[index].source,
        faces: through(gathered.from[index].faces, Int32Array.from(local)),
      });
    });
    return out;
  }


  /** The corners of the outline round a set of flat points, in order. */
  function hull(points) {
    const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const half = (list) => {
      const out = [];
      for (const p of list) {
        while (out.length > 1) {
          const [a, b] = out.slice(-2);
          if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
          out.pop();
        }
        out.push(p);
      }
      return out.slice(0, -1);
    };
    const round = [...half(sorted), ...half(sorted.reverse())];
    return round.length ? round : sorted.slice(0, 1);
  }

  /** The middle of the smallest circle that holds every one of some points. */
  function circleRound(points) {
    const across = (a, b) => ({ x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2,
      r: Math.hypot(a[0] - b[0], a[1] - b[1]) / 2 });
    const through = (a, b, c) => {
      const [bx, by, cx, cy] = [b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]];
      const d = 2 * (bx * cy - by * cx);
      if (!d) return null; // in a line, which two of them already settle
      const x = (cy * (bx * bx + by * by) - by * (cx * cx + cy * cy)) / d;
      const y = (bx * (cx * cx + cy * cy) - cx * (bx * bx + by * by)) / d;
      return { x: a[0] + x, y: a[1] + y, r: Math.hypot(x, y) };
    };
    const outline = hull(points);
    const out = (circle, p) => Math.hypot(p[0] - circle.x, p[1] - circle.y)
      > circle.r * (1 + 1e-9) + 1e-12;
    let circle = { x: outline[0][0], y: outline[0][1], r: 0 };
    // Grown by whichever point is outside, which then has to be on the edge.
    for (let i = 1; i < outline.length; i++) {
      if (!out(circle, outline[i])) continue;
      circle = { x: outline[i][0], y: outline[i][1], r: 0 };
      for (let j = 0; j < i; j++) {
        if (!out(circle, outline[j])) continue;
        circle = across(outline[i], outline[j]);
        for (let k = 0; k < j; k++) {
          if (out(circle, outline[k])) {
            circle = through(outline[i], outline[j], outline[k]) || circle;
          }
        }
      }
    }
    return circle;
  }

  /**
   * The point a piece turns about, if it turns: a wheel's axle.
   *
   * Not the middle of its box. A rim of five spokes reaches further up than it
   * does down, and turned about the middle of that it wobbles; the circle it
   * turns inside has the axle at its middle however many spokes there are, and
   * a tire flattened where it stands does not move it. Looked at along the
   * way the piece is thinnest, which for a wheel is along the axle.
   */
  function pivotOf(piece) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    const p = piece.positions;
    for (let at = 0; at < p.length; at++) {
      min[at % 3] = Math.min(min[at % 3], p[at]);
      max[at % 3] = Math.max(max[at % 3], p[at]);
    }
    if (!p.length) return [0, 0, 0];
    const size = [0, 1, 2].map((k) => max[k] - min[k]);
    const axle = size.indexOf(Math.min(...size));
    const [u, v] = [0, 1, 2].filter((k) => k !== axle);
    const flat = [];
    for (let at = 0; at < p.length; at += 3) flat.push([p[at + u], p[at + v]]);
    const { x, y } = circleRound(flat);
    const pivot = [0, 0, 0];
    pivot[axle] = (min[axle] + max[axle]) / 2;
    pivot[u] = x;
    pivot[v] = y;
    return pivot;
  }

  /** A piece's positions as they are from a point, rather than from nought. */
  function about(positions, point) {
    const out = new Float32Array(positions.length);
    for (let at = 0; at < out.length; at++) out[at] = positions[at] - point[at % 3];
    return out;
  }

  return { shells, byMaterial, slice, join, gather, pivotOf, about, apart, paint, through, every, weldCorners };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = FbxEdits;
