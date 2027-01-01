/* Cutting a car's bodywork into the panels it is made of.
 *
 * A car usually arrives with its paint as one mesh: hood, doors, wings and
 * bumpers together, because they wear one material. Some of those are loose
 * pieces and `FbxEdits.shells` finds them, but it finds every badge and handle
 * beside them, and it cannot part two panels whose shut line is modelled — the
 * skin folds down into the groove, across the bottom and up the other side, so
 * the whole car is one connected piece.
 *
 * That fold is what this reads. A panel's skin bends gently; at its edge it
 * turns through most of a right angle. Flooding across every edge that does not
 * turn that sharply gives the skins, and what is left over — groove walls,
 * folded lips, the inside of a door — is handed back to the skin it belongs to.
 *
 * Nothing here touches the DOM, and like the other splits the answer is lists
 * of triangles rather than new geometry. A car whose shut lines are only drawn
 * on its texture has nothing to cut along, and comes back as it went in.
 */
'use strict';

const FbxPanels = (function () {
  //: How far a surface may turn at an edge and still be the same skin. A
  //: coarse bumper turns twenty-odd degrees between triangles; the fold into a
  //: shut line turns sixty and more.
  const CREASE = 35;
  //: Where a side is too long to be one door, the folds to try next. The gap
  //: between two doors is often a good deal shallower than the one round them.
  const SHALLOWER = [CREASE, 25, 18, 12];
  //: The longest a door gets, as a share of the car.
  const DOOR = 0.34;
  //: A loose piece longer than this share of the car is several panels. One
  //: shorter was made as a panel, and is kept whole, creases and all.
  const COMPACT = 0.5;
  //: The least of the visible bodywork a skin can be and still be a panel.
  const LEAST = 0.008;
  //: How much two outlines must agree to be two sides of one panel.
  const SAME_OUTLINE = 0.55;
  //: And how nearly they must face one way, as the cosine between them.
  const SAME_WAY = 0.85;
  //: Pixels along the car when asking what can be seen from outside.
  const RESOLUTION = 320;

  /* ---------------------------------------------------------------- words */

  const PAINTED = /paint|body|carros|carroc|carroz|karos|(^|[^b])lack|hood|bonnet|bumper|fender|coachwork/;
  const UNPAINTED = new RegExp('glass|window|vitre|verre|inter|(^|[^a-z])int([^a-z]|$)|cabin|cockpit'
    + '|leather|seat|carpet|tyre|tire|tread|wheel|(^|[^a-z])rims?([^a-z]|$)|brake|calip|disc|engine'
    + '|chassis|under|light|lamp|lens|grill|chrome|rubber|plast|trim|mirror|logo|badge|shadow|ground');

  /* What a name says about which end it is at. Whole words only: `gear` is not
   * the rear, and `boot` inside another word is not a luggage compartment. */
  const AHEAD = new Set(['front', 'hood', 'bonnet', 'capot', 'motorhaube', 'cofano', 'headlight',
    'headlights', 'headlamp', 'headlamps', 'phare', 'phares', 'windshield', 'windscreen',
    'radiator', 'fl', 'fr', 'lf', 'rf']);
  const BEHIND = new Set(['rear', 'back', 'trunk', 'boot', 'coffre', 'tailgate', 'hatch', 'kofferraum',
    'heck', 'taillight', 'taillights', 'taillamp', 'tail', 'exhaust', 'muffler', 'diffuser',
    'spoiler', 'rl', 'rr', 'lr']);

  const words = (name) => String(name || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);

  /* ---------------------------------------------------------------- frame */

  /**
   * Which way a car stands: the axis it is long on, which end of that is the
   * front, and which side is its left.
   *
   * Nothing in a file says where the front is, so it is read from what does
   * give it away: the names of parts that only go at one end, then the shape,
   * since a car is lower over its nose than over its tail. `facing` is what the
   * person looking has already said by turning the model — which end of each
   * axis they are looking at — and outranks both.
   */
  function frameOf(pieces, { up = 1, facing = null, mirrored = false } = {}) {
    const { min, max } = bounds(pieces);
    const flat = [0, 1, 2].filter((axis) => axis !== up);
    const length = max[flat[0]] - min[flat[0]] > max[flat[1]] - min[flat[1]] ? flat[0] : flat[1];
    const side = flat[0] === length ? flat[1] : flat[0];
    const extent = (max[length] - min[length]) || 1;
    const middle = (min[length] + max[length]) / 2;

    let front = 0;
    let why = '';
    if (facing && facing[length]) { front = facing[length]; why = 'turned'; }
    if (!front) {
      let votes = 0;
      for (const piece of pieces) {
        const offset = ((piece.min[length] + piece.max[length]) / 2 - middle) / extent;
        if (Math.abs(offset) < 0.1) continue;
        const named = new Set(words(piece.name));
        const ahead = [...named].some((word) => AHEAD.has(word));
        const behind = [...named].some((word) => BEHIND.has(word));
        // A name saying both says neither.
        if (ahead !== behind) votes += Math.sign(offset) * (ahead ? 1 : -1);
      }
      if (votes) { front = Math.sign(votes); why = 'names'; }
    }
    if (!front) {
      const top = [-Infinity, -Infinity];
      for (const piece of pieces) {
        for (let at = 0; at < piece.triangleCount * 9; at += 3) {
          const along = (piece.positions[at + length] - min[length]) / extent;
          const end = along < 0.12 ? 0 : (along > 0.88 ? 1 : -1);
          if (end >= 0) top[end] = Math.max(top[end], piece.positions[at + up]);
        }
      }
      const step = (top[0] - top[1]) / ((max[up] - min[up]) || 1);
      if (Math.abs(step) > 0.04) { front = step > 0 ? 1 : -1; why = 'shape'; }
    }
    if (!front) { front = 1; why = 'guess'; }

    // Up crossed with forward is left, for a car whose axes are right-handed —
    // and its right for one being looked at in a mirror.
    const handed = (length - up + 3) % 3 === 1 ? 1 : -1;
    const left = handed * front * (mirrored ? -1 : 1);
    return { up, length, side, front, left, min, max, why };
  }

  function bounds(pieces) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const piece of pieces) {
      for (let k = 0; k < 3; k++) {
        if (piece.min[k] < min[k]) min[k] = piece.min[k];
        if (piece.max[k] > max[k]) max[k] = piece.max[k];
      }
    }
    return { min, max };
  }

  /** A box in the car's own terms: 0 is the tail, the left and the floor. */
  function within(box, frame) {
    const read = (axis, forward) => {
      const size = (frame.max[axis] - frame.min[axis]) || 1;
      const a = (box.min[axis] - frame.min[axis]) / size;
      const b = (box.max[axis] - frame.min[axis]) / size;
      return forward ? [a, b] : [1 - b, 1 - a];
    };
    return {
      along: read(frame.length, frame.front > 0),
      across: read(frame.side, frame.left < 0),
      high: read(frame.up, true),
    };
  }

  /* -------------------------------------------------------- what is seen */

  /**
   * How much of each triangle can be seen from outside, in pixels, looking at
   * the car from both sides, both ends and above.
   *
   * It is what tells paint from everything else without trusting a name, and a
   * door's skin from the back of it. `clear` says which material slots are seen
   * through, since a windscreen hides nothing.
   */
  function visibility(pieces, frame, clear = () => false) {
    const counts = pieces.map((piece) => new Uint32Array(piece.triangleCount));
    const starts = [];
    let total = 0;
    for (const piece of pieces) { starts.push(total); total += piece.triangleCount; }
    const { min, max } = bounds(pieces);
    const scale = RESOLUTION / (Math.max(...[0, 1, 2].map((k) => max[k] - min[k])) || 1);

    const views = [
      [frame.length, frame.up, frame.side, 1], [frame.length, frame.up, frame.side, -1],
      [frame.side, frame.up, frame.length, 1], [frame.side, frame.up, frame.length, -1],
      [frame.length, frame.side, frame.up, 1],
    ];
    for (const [u, v, w, sign] of views) {
      const width = Math.ceil((max[u] - min[u]) * scale) + 1;
      const height = Math.ceil((max[v] - min[v]) * scale) + 1;
      const depth = new Float32Array(width * height).fill(-Infinity);
      const owner = new Int32Array(width * height).fill(-1);
      pieces.forEach((piece, which) => {
        const { positions, materials } = piece;
        for (let face = 0; face < piece.triangleCount; face++) {
          if (clear(materials[face * 3])) continue;
          const at = face * 9;
          const ax = (positions[at + u] - min[u]) * scale;
          const ay = (positions[at + v] - min[v]) * scale;
          const bx = (positions[at + 3 + u] - min[u]) * scale;
          const by = (positions[at + 3 + v] - min[v]) * scale;
          const cx = (positions[at + 6 + u] - min[u]) * scale;
          const cy = (positions[at + 6 + v] - min[v]) * scale;
          const twice = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
          if (!twice) continue;
          const az = positions[at + w] * sign;
          const bz = positions[at + 3 + w] * sign;
          const cz = positions[at + 6 + w] * sign;
          const x1 = Math.floor(Math.max(ax, bx, cx));
          const y1 = Math.floor(Math.max(ay, by, cy));
          for (let y = Math.ceil(Math.min(ay, by, cy)); y <= y1; y++) {
            for (let x = Math.ceil(Math.min(ax, bx, cx)); x <= x1; x++) {
              const b = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / twice;
              const c = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / twice;
              if (b < 0 || c < 0 || b + c > 1) continue;
              const z = az + b * (bz - az) + c * (cz - az);
              const pixel = y * width + x;
              if (z > depth[pixel]) { depth[pixel] = z; owner[pixel] = starts[which] + face; }
            }
          }
        }
      });
      let which = 0;
      for (const face of owner) {
        if (face < 0) continue;
        while (face < starts[which]) which--;
        while (which + 1 < starts.length && face >= starts[which + 1]) which++;
        counts[which][face - starts[which]]++;
      }
    }
    return counts;
  }

  /**
   * The materials the bodywork wears, by name.
   *
   * The one that covers most of what can be seen, and beside it any other that
   * is called after paint or a panel and covers enough to be one: a BMW gives
   * its hood and its bumpers a material each. A name only ever breaks a tie —
   * it can rule a surface out of leading, never make an unseen one lead.
   */
  function bodyMaterials(pieces, seen, nameOf) {
    const shown = new Map();
    let total = 0;
    pieces.forEach((piece, which) => {
      for (let face = 0; face < piece.triangleCount; face++) {
        const pixels = seen[which][face];
        if (!pixels) continue;
        const name = nameOf(piece.materials[face * 3]);
        shown.set(name, (shown.get(name) || 0) + pixels);
        total += pixels;
      }
    });
    const ranked = [...shown.entries()].sort((a, b) => b[1] - a[1]);
    const plain = ranked.filter(([name]) => !UNPAINTED.test(String(name).toLowerCase()));
    const lead = plain[0] || ranked[0];
    if (!lead) return new Set();
    return new Set([lead[0], ...plain
      .filter(([name, pixels]) => pixels > total * 0.01 && PAINTED.test(String(name).toLowerCase()))
      .map(([name]) => name)]);
  }

  /* -------------------------------------------------------------- cutting */

  /** A union-find over `count` things. */
  function sets(count) {
    const parent = new Int32Array(count);
    for (let i = 0; i < count; i++) parent[i] = i;
    const find = (start) => {
      let node = start;
      while (parent[node] !== node) {
        parent[node] = parent[parent[node]];
        node = parent[node];
      }
      return node;
    };
    return { find, join: (a, b) => { parent[find(b)] = find(a); } };
  }

  /** The edges of a piece, each with the triangles that meet at it. */
  function edgesOf(piece, ids, vertexCount) {
    const corners = piece.triangleCount * 3;
    const known = new Map();
    const head = [];                                 // edge -> its last use
    const next = new Int32Array(corners).fill(-1);   // use -> the one before
    const size = [];
    const edgeAt = new Int32Array(corners).fill(-1); // corner -> the edge it starts
    for (let corner = 0; corner < corners; corner++) {
      const other = corner % 3 === 2 ? corner - 2 : corner + 1;
      const a = ids[corner];
      const b = ids[other];
      if (a === b) continue;
      const key = a < b ? a * vertexCount + b : b * vertexCount + a;
      let edge = known.get(key);
      if (edge === undefined) {
        known.set(key, edge = head.length);
        head.push(-1);
        const p = piece.positions;
        const x = p[corner * 3] - p[other * 3];
        const y = p[corner * 3 + 1] - p[other * 3 + 1];
        const z = p[corner * 3 + 2] - p[other * 3 + 2];
        size.push(Math.sqrt(x * x + y * y + z * z));
      }
      edgeAt[corner] = edge;
      next[corner] = head[edge];
      head[edge] = corner;
    }
    const meeting = (edge) => {
      const faces = [];
      for (let use = head[edge]; use >= 0; use = next[use]) faces.push((use / 3) | 0);
      return faces;
    };
    return { count: head.length, size, meeting, edgeAt };
  }

  /** The way each triangle really faces, and its area. */
  function facesOf({ positions: p, triangleCount }) {
    const normals = new Float32Array(triangleCount * 3);
    const areas = new Float64Array(triangleCount);
    for (let face = 0; face < triangleCount; face++) {
      const at = face * 9;
      const ux = p[at + 3] - p[at];
      const uy = p[at + 4] - p[at + 1];
      const uz = p[at + 5] - p[at + 2];
      const vx = p[at + 6] - p[at];
      const vy = p[at + 7] - p[at + 1];
      const vz = p[at + 8] - p[at + 2];
      const x = uy * vz - uz * vy;
      const y = uz * vx - ux * vz;
      const z = ux * vy - uy * vx;
      const twice = Math.hypot(x, y, z);
      areas[face] = twice / 2;
      if (!twice) continue;
      normals[face * 3] = x / twice;
      normals[face * 3 + 1] = y / twice;
      normals[face * 3 + 2] = z / twice;
    }
    return { normals, areas };
  }

  /** Put triangles that share a set together, measured as they are gathered. */
  function gatherUnits(piece, label, areas, normals, seen, only = null) {
    const units = new Map();
    const count = only ? only.length : piece.triangleCount;
    for (let i = 0; i < count; i++) {
      const face = only ? only[i] : i;
      const key = label(face);
      let unit = units.get(key);
      if (!unit) {
        units.set(key, unit = {
          faces: [], seen: 0, area: 0, centre: [0, 0, 0], facing: [0, 0, 0],
          min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity],
        });
      }
      unit.faces.push(face);
      unit.seen += seen[face];
      unit.area += areas[face];
      for (let k = 0; k < 3; k++) {
        // Without its sign: a triangle wound the wrong way still lies the way
        // it lies, and lying flat is what tells a hood from a bumper.
        unit.facing[k] += Math.abs(normals[face * 3 + k]) * areas[face];
        for (let corner = 0; corner < 3; corner++) {
          const value = piece.positions[face * 9 + corner * 3 + k];
          unit.centre[k] += value * areas[face] / 3;
          if (value < unit.min[k]) unit.min[k] = value;
          if (value > unit.max[k]) unit.max[k] = value;
        }
      }
    }
    return units;
  }

  /**
   * How far two outlines agree, 0 to 1, seen square on.
   *
   * The two sides of a door are the same outline a hand's width apart, and a
   * door standing in the quarter panel that wraps it is not — which is why this
   * is how much they share of what they both cover, and not whether one is
   * inside the other. They lie the same way too: from above, a hood is the
   * outline of the wings and bumper standing round it.
   */
  function outline(a, b, frame) {
    const along = a.facing.reduce((sum, value, k) => sum + value * b.facing[k], 0);
    if (along < SAME_WAY * Math.hypot(...a.facing) * Math.hypot(...b.facing)) return 0;
    const size = (k) => a.max[k] - a.min[k];
    const thin = [0, 1, 2].reduce((best, k) => (size(k) < size(best) ? k : best), 0);
    const apart = Math.max(a.min[thin] - b.max[thin], b.min[thin] - a.max[thin]);
    if (apart > (frame.max[frame.length] - frame.min[frame.length]) * 0.04) return 0;
    let shared = 1;
    let first = 1;
    let second = 1;
    for (let k = 0; k < 3; k++) {
      if (k === thin) continue;
      shared *= Math.max(0, Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]));
      first *= size(k);
      second *= b.max[k] - b.min[k];
    }
    const covered = first + second - shared;
    return covered > 0 ? shared / covered : 0;
  }

  /** The squared distance from a point to a triangle. */
  function distance(p, positions, at) {
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const ox = positions[at];
    const oy = positions[at + 1];
    const oz = positions[at + 2];
    const ab = [positions[at + 3] - ox, positions[at + 4] - oy, positions[at + 5] - oz];
    const ac = [positions[at + 6] - ox, positions[at + 7] - oy, positions[at + 8] - oz];
    const ap = [p[0] - ox, p[1] - oy, p[2] - oz];
    const d00 = dot(ab, ab);
    const d01 = dot(ab, ac);
    const d11 = dot(ac, ac);
    const d20 = dot(ap, ab);
    const d21 = dot(ap, ac);
    const det = d00 * d11 - d01 * d01;
    const to = (s, t) => {
      const x = ap[0] - ab[0] * s - ac[0] * t;
      const y = ap[1] - ab[1] * s - ac[1] * t;
      const z = ap[2] - ab[2] * s - ac[2] * t;
      return x * x + y * y + z * z;
    };
    if (det > 0) {
      const s = (d11 * d20 - d01 * d21) / det;
      const t = (d00 * d21 - d01 * d20) / det;
      if (s >= 0 && t >= 0 && s + t <= 1) return to(s, t);
    }
    const clamp = (x) => Math.max(0, Math.min(1, x));
    const onBc = clamp((d11 - d01 + d20 - d21) / ((d00 - 2 * d01 + d11) || 1));
    return Math.min(to(clamp(d20 / (d00 || 1)), 0), to(0, clamp(d21 / (d11 || 1))),
      to(onBc, 1 - onBc));
  }

  /**
   * Which of several lists of triangles comes nearest to a point.
   *
   * Filed by where they are, in cubes `cell` across, and looked for outwards
   * from the point. A detailed car has thousands of bolts and badges to place
   * and a million triangles to place them by, and trying each against all of
   * them is a page that never comes back.
   */
  function nearestPanel(piece, lists, cell) {
    const cubes = new Map();
    const p = piece.positions;
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    const key = (x, y, z) => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);
    const cube = (value) => Math.max(-511, Math.min(511, Math.floor(value / cell)));
    // Counted from a corner of the piece, which may be modelled far from nought.
    const from = [0, 1, 2].map((k) => piece.min[k]);
    lists.forEach((faces, list) => {
      for (const face of faces) {
        const a = [0, 0, 0];
        const b = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
          const at = face * 9 + k;
          a[k] = cube(Math.min(p[at], p[at + 3], p[at + 6]) - from[k]);
          b[k] = cube(Math.max(p[at], p[at + 3], p[at + 6]) - from[k]);
          if (a[k] < low[k]) low[k] = a[k];
          if (b[k] > high[k]) high[k] = b[k];
        }
        for (let x = a[0]; x <= b[0]; x++) {
          for (let y = a[1]; y <= b[1]; y++) {
            for (let z = a[2]; z <= b[2]; z++) {
              const at = key(x, y, z);
              const held = cubes.get(at);
              if (held) held.push(face, list);
              else cubes.set(at, [face, list]);
            }
          }
        }
      }
    });
    return (point) => {
      const home = point.map((value, k) => cube(value - from[k]));
      const last = Math.max(...home.map((value, k) => (
        Math.max(Math.abs(value - low[k]), Math.abs(high[k] - value)))));
      let best = 0;
      let nearest = Infinity;
      // Whatever is further out than this ring is at least this far away.
      for (let ring = 0; ring <= last && nearest > ((ring - 1) * cell) ** 2; ring++) {
        for (let x = Math.max(home[0] - ring, low[0]); x <= Math.min(home[0] + ring, high[0]); x++) {
          for (let y = Math.max(home[1] - ring, low[1]); y <= Math.min(home[1] + ring, high[1]); y++) {
            const face2 = Math.abs(x - home[0]) === ring || Math.abs(y - home[1]) === ring;
            for (let z = home[2] - ring; z <= home[2] + ring; z += face2 || !ring ? 1 : ring * 2) {
              const held = cubes.get(key(x, y, z));
              if (!held) continue;
              for (let i = 0; i < held.length; i += 2) {
                const gap = distance(point, p, held[i] * 9);
                // The bigger panel where two are as near, whichever cube came first.
                if (gap < nearest || (gap === nearest && held[i + 1] < best)) {
                  nearest = gap;
                  best = held[i + 1];
                }
              }
            }
          }
        }
      }
      return best;
    };
  }

  /**
   * Cut a piece into panels. Every triangle is in exactly one of them.
   *
   * `seen` is the pixels each triangle shows and `least` how many make a panel.
   * A piece that is one panel, or none that shows, comes back as one or none.
   */
  function cut(piece, seen, frame, { least = 1, weld } = {}) {
    const { ids, vertexCount } = weld(piece);
    const edges = edgesOf(piece, ids, vertexCount);
    const { normals, areas } = facesOf(piece);

    // The loose pieces first, by shared edges: two panels that only touch at a
    // corner are not one panel.
    const loose = sets(piece.triangleCount);
    for (let edge = 0; edge < edges.count; edge++) {
      const faces = edges.meeting(edge);
      for (let i = 1; i < faces.length; i++) loose.join(faces[0], faces[i]);
    }
    const shells = gatherUnits(piece, loose.find, areas, normals, seen);
    const whole = frame.max[frame.length] - frame.min[frame.length];
    const compact = (face) => {
      const shell = shells.get(loose.find(face));
      return shell.max[frame.length] - shell.min[frame.length] <= whole * COMPACT;
    };

    // Then the skins: across every edge that does not fold. A triangle with no
    // area faces nowhere, and parts nothing.
    const turned = (a, b) => (!areas[a] || !areas[b] ? 1
      : normals[a * 3] * normals[b * 3]
        + normals[a * 3 + 1] * normals[b * 3 + 1]
        + normals[a * 3 + 2] * normals[b * 3 + 2]);
    const limit = Math.cos((CREASE * Math.PI) / 180);
    const skins = sets(piece.triangleCount);
    for (let edge = 0; edge < edges.count; edge++) {
      const faces = edges.meeting(edge);
      for (let i = 0; i < faces.length; i++) {
        for (let j = i + 1; j < faces.length; j++) {
          const a = faces[i];
          const b = faces[j];
          if (turned(a, b) > limit || compact(a)) skins.join(a, b);
        }
      }
    }

    /* A whole side in one: two doors made as one loose piece, or parted by a
     * gap too shallow to have counted. Looked at again with less of a fold
     * asked for each time, until it comes apart into panels standing end to end
     * with a door among them. A crease pressed along a door parts it into
     * strips lying one above the other, which is how the two are told apart. */
    const again = (unit) => {
      const box = within(unit, frame);
      const size = ([from, to]) => to - from;
      if (unit.seen < least || !besides(box) || size(box.high) < 0.3
        || size(box.along) <= DOOR) return [unit];
      const inside = new Uint8Array(piece.triangleCount);
      for (const face of unit.faces) inside[face] = 1;
      for (const angle of SHALLOWER) {
        const least2 = Math.max(least, unit.seen * 0.15);
        const bend = Math.cos((angle * Math.PI) / 180);
        const finer = sets(piece.triangleCount);
        // Only the edges of this unit: the rest of the car may be a million.
        for (const face of unit.faces) {
          for (let corner = face * 3; corner < face * 3 + 3; corner++) {
            if (edges.edgeAt[corner] < 0) continue;
            for (const other of edges.meeting(edges.edgeAt[corner])) {
              if (other > face && inside[other] && turned(face, other) > bend) {
                finer.join(face, other);
              }
            }
          }
        }
        const parts = [...gatherUnits(piece, finer.find, areas, normals, seen, unit.faces)
          .values()];
        const main = parts.filter((part) => part.seen >= least2)
          .map((part) => ({ part, box: within(part, frame) }))
          .filter((entry) => size(entry.box.high) > 0.3)
          .sort((a, b) => a.box.along[0] - b.box.along[0]);
        const apart = main.every((entry, i) => !i || (
          main[i - 1].box.along[1] - entry.box.along[0]
            < 0.3 * Math.min(size(entry.box.along), size(main[i - 1].box.along))));
        if (main.length > 1 && apart
          && main.some(({ part }) => kindOf(part, frame).kind === 'door')) return parts;
      }
      return [unit];
    };
    const units = [...gatherUnits(piece, skins.find, areas, normals, seen).values()]
      .flatMap(again);
    for (const unit of units) for (let k = 0; k < 3; k++) unit.centre[k] /= unit.area || 1;
    const unitOf = new Int32Array(piece.triangleCount);
    units.forEach((unit, at) => { for (const face of unit.faces) unitOf[face] = at; });

    // Which of them are joined, and along how much edge.
    const borders = new Map();
    for (let edge = 0; edge < edges.count; edge++) {
      const meeting = new Set(edges.meeting(edge).map((face) => unitOf[face]));
      if (meeting.size < 2) continue;
      for (const a of meeting) {
        for (const b of meeting) {
          if (a === b) continue;
          if (!borders.has(a)) borders.set(a, new Map());
          const border = borders.get(a);
          border.set(b, (border.get(b) || 0) + edges.size[edge]);
        }
      }
    }

    // The ones that show enough to be a panel, biggest first, with the two
    // sides of one sheet taken as the one panel they are.
    // The frame the doors hang in is the body shell, where the two are joined.
    const framing = (a, b) => {
      const border = borders.get(a);
      if (!border || !border.has(b)) return false;
      const kinds = [kindOf(units[a], frame).kind, kindOf(units[b], frame).kind];
      return kinds.includes('body shell') && kinds.includes('side');
    };
    const panelOf = new Int32Array(units.length).fill(-1);
    const panels = [];
    const boxes = units.map((unit) => within(unit, frame));
    // A sill is mostly in the door's shadow, and shows less than it is.
    const enough = units.map((unit, at) => !strip(boxes[at]) && (unit.seen >= least
      || (unit.seen >= least / 2 && kindOf(unit, frame).kind === 'sill')));
    // What is a panel on one side is one on the other, however it was lit upon.
    const both = units.map((unit, at) => enough[at] || (unit.seen >= least / 3
      && besides(boxes[at]) && boxes.some((box, other) => enough[other]
        && twins(box, boxes[at]))));
    const order = units.map((_, at) => at).filter((at) => both[at])
      .sort((a, b) => units[b].seen - units[a].seen);
    for (const at of order) {
      const same = panels.findIndex(
        (panel) => outline(panel.skin, units[at], frame) > SAME_OUTLINE
          || framing(panel.at, at));
      panelOf[at] = same >= 0 ? same : panels.length;
      if (same < 0) panels.push({ skin: units[at], at });
    }
    if (panels.length < 2) {
      return panels.map(({ skin }) => ({ skin, faces: everyFace(piece.triangleCount) }));
    }

    /* The rest go to the panel they are joined to, along the most edge. Worked
     * outwards a ring at a time, so the wall of a groove follows the skin it
     * folds down from and not the wall it meets at the bottom. */
    for (let moved = true; moved;) {
      const ring = [];
      for (const [at, border] of borders) {
        if (panelOf[at] >= 0) continue;
        const shares = new Map();
        for (const [other, size] of border) {
          const panel = panelOf[other];
          if (panel >= 0) shares.set(panel, (shares.get(panel) || 0) + size);
        }
        if (shares.size) ring.push([at, [...shares].sort((a, b) => b[1] - a[1])[0][0]]);
      }
      for (const [at, panel] of ring) panelOf[at] = panel;
      moved = ring.length > 0;
    }
    // And what is joined to nothing — a handle, a badge, the loose inside of a
    // door — to the panel with its outline, or failing that the nearest.
    const closest = nearestPanel(piece, panels.map(({ skin }) => skin.faces),
      (frame.max[frame.length] - frame.min[frame.length]) / 48);
    units.forEach((unit, at) => {
      if (panelOf[at] >= 0) return;
      let best = -1;
      let most = SAME_OUTLINE;
      panels.forEach(({ skin }, panel) => {
        const agreed = outline(skin, unit, frame);
        if (agreed > most) { most = agreed; best = panel; }
      });
      panelOf[at] = best < 0 ? closest(unit.centre) : best;
    });

    const held = panels.map(() => []);
    for (let face = 0; face < piece.triangleCount; face++) held[panelOf[unitOf[face]]].push(face);
    return panels.map(({ skin }, panel) => ({ skin, faces: Int32Array.from(held[panel]) }));
  }

  function everyFace(count) {
    const faces = new Int32Array(count);
    for (let i = 0; i < count; i++) faces[i] = i;
    return faces;
  }

  /* --------------------------------------------------------------- naming */

  /** Whether a box is on one side of the car, rather than across it. */
  const besides = ({ across }) => across[1] - across[0] < 0.45
    && Math.abs((across[0] + across[1]) / 2 - 0.5) > 0.15;

  /** Whether it is a thin length of something inside the body: a rib, a seam. */
  const strip = ({ across, high }) => across[1] - across[0] < 0.12
    && high[1] - high[0] < 0.12 && Math.abs((across[0] + across[1]) / 2 - 0.5) < 0.35;

  /** Whether two boxes are each other's reflection, left for right. */
  function twins(a, b) {
    const near = (x, y, far) => Math.abs(x - y) < far;
    return (a.across[0] + a.across[1] - 1) * (b.across[0] + b.across[1] - 1) < 0
      && [0, 1].every((end) => near(a.along[end], b.along[end], 0.03)
        && near(a.high[end], b.high[end], 0.05)
        && near(a.across[end], 1 - b.across[1 - end], 0.08));
  }

  /** What a panel is, from where it sits and the way it lies. */
  function kindOf(skin, frame) {
    const box = within(skin, frame);
    const { along, across, high } = box;
    const long = along[1] - along[0];
    const wide = across[1] - across[0];
    const tall = high[1] - high[0];
    const centre = (along[0] + along[1]) / 2;
    const middle = (across[0] + across[1]) / 2;

    if (besides(box)) {
      const side = middle < 0.5 ? 'left' : 'right';
      if (long < 0.1 && wide < 0.25 && tall < 0.35 && high[0] > 0.35 && centre > 0.45
        && Math.abs(middle - 0.5) > 0.35) return { kind: 'mirror', side };
      if (long > 0.25 && high[1] < (long > 0.4 ? 0.5 : 0.35)) return { kind: 'sill', side };
      if (long > 0.12 && long < DOOR + 0.03 && centre > 0.28 && centre < 0.72 && tall > 0.3
        && along[0] > 0.18 && along[1] < 0.8) return { kind: 'door', side };
      if (long < 0.12 && tall < 0.25 && centre < 0.4 && high[0] > 0.3) return { kind: 'fuel flap', side };
      // Doors that would not part, or the frame they hang in.
      if (long > DOOR && tall > 0.3 && along[0] > 0.25 && along[0] < 0.5) return { kind: 'side', side };
      if (tall > 0.25 && centre > 0.6) return { kind: 'front fender', side };
      if (tall > 0.25 && centre < 0.55) return { kind: 'rear quarter', side };
      return { kind: 'panel', side };
    }
    if (long > 0.55) return { kind: 'body shell', side: null };
    if (centre > 0.6) return { kind: high[0] > 0.22 ? 'hood' : 'front bumper', side: null };
    if (centre < 0.35) {
      if (long < 0.2 && high[0] > 0.7) return { kind: 'rear spoiler', side: null };
      // A pickup's stands well below its cab, and its tail is a door in it.
      if (long > 0.2 && wide > 0.8 && tall > 0.3 && high[1] < 0.68) return { kind: 'bed', side: null };
      if (long < 0.1 && tall > 0.3 && wide < 0.8) return { kind: 'tailgate', side: null };
      // Wings, deck and bumper in one, the way a mid-engined car opens.
      if (long > 0.25 && wide > 0.8 && tall > 0.5) return { kind: 'rear clamshell', side: null };
      if (high[0] < 0.35 && wide > 0.75) return { kind: 'rear bumper', side: null };
      return { kind: high[1] > 0.85 ? 'tailgate' : 'trunk lid', side: null };
    }
    if (high[0] > 0.6) return { kind: 'roof', side: null };
    return { kind: tall > 0.4 && wide > 0.7 ? 'body shell' : 'panel', side: null };
  }

  /**
   * Name every panel of the car, no two alike and none already taken.
   *
   * Two doors on one side are its front and its rear one — where the front one
   * stops at the middle of the car. A door reaching further back than that is
   * the only door, and what is behind it is the quarter. Two of anything else
   * are numbered, the one that shows most first.
   *
   * `whole` is the bodywork that did not need cutting. It keeps its own names,
   * but a door among it is a door, and what looks like one beside it is not.
   */
  function label(panels, frame, taken = [], whole = []) {
    const used = new Set([...taken].map((name) => String(name).toLowerCase()));
    const read = [...panels, ...whole].map((panel) => ({
      panel, box: within(panel.skin, frame), ...kindOf(panel.skin, frame),
    }));
    // A hair's breadth either side of a rule is no reason for a car to have a
    // fender on its left and something else on its right.
    for (const entry of read) {
      const other = entry.side && read.find((one) => one.side && one !== entry
        && twins(one.box, entry.box) && one.panel.skin.seen > entry.panel.skin.seen);
      if (other) entry.kind = other.kind;
    }
    for (const side of ['left', 'right']) {
      const like = read.filter((entry) => entry.kind === 'door' && entry.side === side)
        .sort((a, b) => b.panel.skin.seen - a.panel.skin.seen);
      const doors = like.filter((entry, i) => i < 2
        && entry.panel.skin.seen >= like[0].panel.skin.seen * 0.42);
      // A scrap the height and the place of a door, and not one.
      for (const entry of like) {
        if (doors.includes(entry)) continue;
        const { along, high } = entry.box;
        if (high[1] < 0.45) entry.kind = 'sill';
        else entry.kind = along[0] + along[1] > 1.1 ? 'front fender' : 'rear quarter';
      }
      const back = ({ panel: { skin } }) => within(skin, frame).along[0];
      doors.sort((a, b) => back(b) - back(a));
      if (doors.length === 2) {
        const four = back(doors[0]) > 0.42;
        doors[0].kind = four ? 'front door' : 'door';
        doors[1].kind = four ? 'rear door' : 'rear quarter';
      } else if (doors.length && back(doors[0]) < 0.28) {
        // The front one is a part of its own already.
        doors[0].kind = 'rear door';
      }
    }
    const naming = read.slice(0, panels.length);
    for (const entry of [...naming].sort((a, b) => b.panel.skin.seen - a.panel.skin.seen)) {
      const plain = `${entry.side ? `${entry.side} ` : ''}${entry.kind}`;
      const name = plain[0].toUpperCase() + plain.slice(1);
      let wanted = name;
      for (let n = 2; used.has(wanted.toLowerCase()); n++) wanted = `${name} ${n}`;
      used.add(wanted.toLowerCase());
      entry.name = wanted;
    }
    return naming.map(({ panel, name }) => ({ ...panel, name }));
  }

  /* ---------------------------------------------------------- the whole car */

  /**
   * Every panel of a car's bodywork, named.
   *
   * `pieces` is everything in the scene, since what hides a surface need not be
   * bodywork. `only` keeps the cutting to the pieces it names by index. One that
   * wears no paint is then cut whole, since somebody has pointed at it and said
   * it is body; one that does still has only its paint cut, or a car that is a
   * single mesh would have its seats and wheels called panels too. `skip` is the other way about:
   * pieces to measure the car by and leave alone.
   *
   * Answers with `cuts`, one for each piece that came apart — its panels, and
   * in `rest` whatever it held that is not bodywork — and with what was looked
   * at on the way, so that finding nothing can be explained.
   */
  function find(pieces, {
    up = 1, facing = null, mirrored = false, clear = () => false,
    nameOf = String, only = null, skip = [], taken = [], edits,
  } = {}) {
    const rough = frameOf(pieces, { up, facing, mirrored });
    const seen = visibility(pieces, rough, clear);
    const materials = bodyMaterials(pieces, seen, nameOf);

    const body = [];
    pieces.forEach((piece, which) => {
      const faces = [];
      for (let face = 0; face < piece.triangleCount; face++) {
        if (materials.has(nameOf(piece.materials[face * 3]))) faces.push(face);
      }
      if (faces.length) body.push({ which, faces: Int32Array.from(faces) });
    });
    const slices = new Map(body.map(({ which, faces }) => [which, {
      faces, piece: edits.slice(pieces[which], faces),
    }]));
    // Measured against the bodywork and not the scene, so that a floor under
    // the car or a wheel beside it does not move what counts as its middle.
    const shape = slices.size ? bounds([...slices.values()].map(({ piece }) => piece)) : rough;
    const frame = { ...rough, min: shape.min, max: shape.max };
    let shown = 0;
    for (const { which, faces } of body) for (const face of faces) shown += seen[which][face];
    const least = Math.max(1, shown * LEAST);

    const cuts = [];
    const whole = [];
    const left = new Set(skip);
    const wanted = only || body.map(({ which }) => which).filter((which) => !left.has(which));
    for (const which of wanted) {
      const { piece, faces } = slices.get(which) || { piece: pieces[which], faces: null };
      const pixels = faces ? Uint32Array.from(faces, (face) => seen[which][face]) : seen[which];
      const panels = cut(piece, pixels, frame, { least, weld: edits.weldCorners });
      if (panels.length < 2) { whole.push(...panels); continue; }
      for (const panel of panels) if (faces) panel.faces = edits.through(faces, panel.faces);
      const inside = new Uint8Array(pieces[which].triangleCount);
      for (const face of faces || []) inside[face] = 1;
      const rest = faces && faces.length < pieces[which].triangleCount
        ? everyFace(pieces[which].triangleCount).filter((face) => !inside[face]) : null;
      cuts.push({ which, panels, rest });
    }
    const named = label(cuts.flatMap(({ panels }) => panels), frame, taken, whole);
    let at = 0;
    for (const entry of cuts) {
      entry.panels = entry.panels.map(() => named[at++]);
    }
    return { cuts, frame, materials: [...materials], looked: wanted.length };
  }

  return { find, cut, frameOf, visibility, bodyMaterials, kindOf, label, within };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = FbxPanels;
