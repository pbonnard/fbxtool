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
        size.push(Math.hypot(...[0, 1, 2].map((k) => (
          piece.positions[corner * 3 + k] - piece.positions[other * 3 + k]))));
      }
      next[corner] = head[edge];
      head[edge] = corner;
    }
    const meeting = (edge) => {
      const faces = [];
      for (let use = head[edge]; use >= 0; use = next[use]) faces.push((use / 3) | 0);
      return faces;
    };
    return { count: head.length, size, meeting };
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
  function gatherUnits(piece, label, areas, normals, seen) {
    const units = new Map();
    for (let face = 0; face < piece.triangleCount; face++) {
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
    const sub = (i, q) => [0, 1, 2].map((k) => positions[at + i * 3 + k] - q[k]);
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const origin = [positions[at], positions[at + 1], positions[at + 2]];
    const ab = sub(1, origin);
    const ac = sub(2, origin);
    const ap = [0, 1, 2].map((k) => p[k] - origin[k]);
    const d00 = dot(ab, ab);
    const d01 = dot(ab, ac);
    const d11 = dot(ac, ac);
    const d20 = dot(ap, ab);
    const d21 = dot(ap, ac);
    const det = d00 * d11 - d01 * d01;
    const to = (s, t) => {
      const gap = [0, 1, 2].map((k) => ap[k] - ab[k] * s - ac[k] * t);
      return dot(gap, gap);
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

    // Then the skins: across every edge that does not fold.
    const limit = Math.cos((CREASE * Math.PI) / 180);
    const skins = sets(piece.triangleCount);
    for (let edge = 0; edge < edges.count; edge++) {
      const faces = edges.meeting(edge);
      for (let i = 0; i < faces.length; i++) {
        for (let j = i + 1; j < faces.length; j++) {
          const a = faces[i];
          const b = faces[j];
          const turn = normals[a * 3] * normals[b * 3]
            + normals[a * 3 + 1] * normals[b * 3 + 1]
            + normals[a * 3 + 2] * normals[b * 3 + 2];
          // A triangle with no area faces nowhere, and parts nothing.
          if (turn > limit || !areas[a] || !areas[b] || compact(a)) skins.join(a, b);
        }
      }
    }
    const units = [...gatherUnits(piece, skins.find, areas, normals, seen).values()];
    for (const unit of units) for (let k = 0; k < 3; k++) unit.centre[k] /= unit.area || 1;
    const unitOf = new Int32Array(piece.triangleCount);
    units.forEach((unit, at) => { for (const face of unit.faces) unitOf[face] = at; });

    // The ones that show enough to be a panel, biggest first, with the two
    // sides of one sheet taken as the one panel they are.
    const panelOf = new Int32Array(units.length).fill(-1);
    const panels = [];
    const order = units.map((_, at) => at).filter((at) => units[at].seen >= least)
      .sort((a, b) => units[b].seen - units[a].seen);
    for (const at of order) {
      const same = panels.findIndex(
        (panel) => outline(panel.skin, units[at], frame) > SAME_OUTLINE);
      panelOf[at] = same >= 0 ? same : panels.length;
      if (same < 0) panels.push({ skin: units[at] });
    }
    if (panels.length < 2) {
      return panels.map(({ skin }) => ({ skin, faces: everyFace(piece.triangleCount) }));
    }

    /* The rest go to the panel they are joined to, along the most edge. Worked
     * outwards a ring at a time, so the wall of a groove follows the skin it
     * folds down from and not the wall it meets at the bottom. */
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
    const skinFaces = panels.map(({ skin }) => skin.faces);
    units.forEach((unit, at) => {
      if (panelOf[at] >= 0) return;
      let best = -1;
      let most = SAME_OUTLINE;
      panels.forEach(({ skin }, panel) => {
        const agreed = outline(skin, unit, frame);
        if (agreed > most) { most = agreed; best = panel; }
      });
      if (best < 0) {
        let nearest = Infinity;
        skinFaces.forEach((faces, panel) => {
          for (const face of faces) {
            const gap = distance(unit.centre, piece.positions, face * 9);
            if (gap < nearest) { nearest = gap; best = panel; }
          }
        });
      }
      panelOf[at] = best;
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

  /** What a panel is, from where it sits and the way it lies. */
  function kindOf(skin, frame) {
    const { along, across, high } = within(skin, frame);
    const long = along[1] - along[0];
    const wide = across[1] - across[0];
    const tall = high[1] - high[0];
    const centre = (along[0] + along[1]) / 2;
    const middle = (across[0] + across[1]) / 2;
    const sided = wide < 0.45 && Math.abs(middle - 0.5) > 0.15;

    if (sided) {
      const side = middle < 0.5 ? 'left' : 'right';
      if (long < 0.1 && wide < 0.25 && tall < 0.35 && high[0] > 0.35 && centre > 0.45
        && Math.abs(middle - 0.5) > 0.35) return { kind: 'mirror', side };
      if (long > 0.25 && high[1] < (long > 0.4 ? 0.5 : 0.35)) return { kind: 'sill', side };
      if (long > 0.12 && long < 0.42 && centre > 0.28 && centre < 0.72 && tall > 0.3
        && along[0] > 0.18 && along[1] < 0.8) return { kind: 'door', side };
      if (long < 0.12 && tall < 0.25 && centre < 0.4 && high[0] > 0.3) return { kind: 'fuel flap', side };
      if (tall > 0.25 && centre > 0.6) return { kind: 'front fender', side };
      if (tall > 0.25 && centre < 0.55) return { kind: 'rear quarter', side };
      return { kind: 'panel', side };
    }
    if (long > 0.55) return { kind: 'body shell', side: null };
    if (centre > 0.6) return { kind: high[0] > 0.22 ? 'hood' : 'front bumper', side: null };
    if (centre < 0.35) {
      if (long < 0.2 && high[0] > 0.7) return { kind: 'rear spoiler', side: null };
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
   */
  function label(panels, frame, taken = []) {
    const used = new Set([...taken].map((name) => String(name).toLowerCase()));
    const read = panels.map((panel) => ({ panel, ...kindOf(panel.skin, frame) }));
    for (const side of ['left', 'right']) {
      const doors = read.filter((entry) => entry.kind === 'door' && entry.side === side)
        .sort((a, b) => b.panel.skin.seen - a.panel.skin.seen).slice(0, 2);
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
    for (const entry of [...read].sort((a, b) => b.panel.skin.seen - a.panel.skin.seen)) {
      const plain = `${entry.side ? `${entry.side} ` : ''}${entry.kind}`;
      const name = plain[0].toUpperCase() + plain.slice(1);
      let wanted = name;
      for (let n = 2; used.has(wanted.toLowerCase()); n++) wanted = `${name} ${n}`;
      used.add(wanted.toLowerCase());
      entry.name = wanted;
    }
    return read.map(({ panel, name }) => ({ ...panel, name }));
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
    const left = new Set(skip);
    const wanted = only || body.map(({ which }) => which).filter((which) => !left.has(which));
    for (const which of wanted) {
      const { piece, faces } = slices.get(which) || { piece: pieces[which], faces: null };
      const pixels = faces ? Uint32Array.from(faces, (face) => seen[which][face]) : seen[which];
      const panels = cut(piece, pixels, frame, { least, weld: edits.weldCorners });
      if (panels.length < 2) continue;
      for (const panel of panels) if (faces) panel.faces = edits.through(faces, panel.faces);
      const inside = new Set(faces || []);
      const rest = faces && faces.length < pieces[which].triangleCount
        ? everyFace(pieces[which].triangleCount).filter((face) => !inside.has(face)) : null;
      cuts.push({ which, panels, rest });
    }
    const named = label(cuts.flatMap(({ panels }) => panels), frame, taken);
    let at = 0;
    for (const entry of cuts) {
      entry.panels = entry.panels.map(() => named[at++]);
    }
    return { cuts, frame, materials: [...materials], looked: wanted.length };
  }

  return { find, cut, frameOf, visibility, bodyMaterials, kindOf, label, within };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = FbxPanels;
