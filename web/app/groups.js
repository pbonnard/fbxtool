/* Putting back together what an exporter broke up.
 *
 * A wheel is one thing, and a file may hold it as two hundred: every face that
 * shared no edge with the next written out as a mesh of its own, all of them
 * hung off the root beside the doors. Nothing in the file says which of them
 * were one wheel. What they have in common does - the material they wear, and
 * that they are all at the same corner of the car.
 *
 * This only says which parts go together and what to call them. It reads names,
 * materials and boxes and never a triangle, and the joining is the same merge
 * that is done by hand.
 */
'use strict';

const FbxGroups = (function () {
  /** The most of the car's length a group may reach over. A wheel is a sixth;
   *  a body whose panels touch all the way round is the whole of it. */
  const REACH = 0.3;
  /** How near is near, in car lengths: four centimetres, and then less, for
   *  what runs into its neighbours at that. */
  const GAPS = [0.01, 0.002, 0];

  /** What a group may be called, by the words that give it away. In order: a
   *  steering wheel is not a wheel, nor a brake disc only a brake. */
  const CALLED = [
    ['steering wheel', ['steering']],
    ['tire', ['tire', 'tires', 'tyre', 'tyres', 'pneu', 'pneus', 'reifen']],
    ['brake caliper', ['caliper', 'calipers', 'calliper', 'callipers']],
    ['brake disc', ['disc', 'discs', 'disk', 'disks', 'rotor', 'rotors']],
    ['brake', ['brake', 'brakes']],
    ['rim', ['rim', 'rims', 'jante', 'jantes', 'felge', 'felgen']],
    ['wheel', ['wheel', 'wheels', 'roue', 'roues']],
    ['headlight', ['headlight', 'headlights', 'headlamp']],
    ['taillight', ['taillight', 'taillights', 'taillamp']],
    ['light', ['light', 'lights', 'lamp', 'lamps']],
    ['mirror', ['mirror', 'mirrors']],
    ['seat', ['seat', 'seats']],
    ['badge', ['badge', 'badges', 'emblem', 'logo']],
    ['grille', ['grille', 'grill']],
    ['exhaust', ['exhaust', 'exhausts']],
  ];

  const words = (text) => (String(text || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z]+/g) || []);

  /** Without the `.001` Blender gives the second of two things called the same. */
  const plain = (name) => String(name || '').replace(/\.\d{3}(?!\d)/g, '');

  /** A name without its numbers, which is what an exporter tells pieces of one
   *  thing apart by. */
  const stem = (name) => plain(name).toLowerCase().replace(/\d+/g, '#');

  const wearing = (part) => [...new Set((part.materials || []).map(plain))].sort().join('\n');

  function boxOf(parts) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const part of parts) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], part.min[k]);
        max[k] = Math.max(max[k], part.max[k]);
      }
    }
    return { min, max };
  }

  /** Sort parts into lots, each within `gap` of another in its own. */
  function lots(parts, gap, axis) {
    const order = [...parts].sort((a, b) => a.min[axis] - b.min[axis]);
    const parent = order.map((_, i) => i);
    const root = (i) => {
      while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
      return i;
    };
    let open = [];
    order.forEach((part, i) => {
      // Whatever ended before this one began is out of reach of all the rest.
      open = open.filter((j) => order[j].max[axis] + gap >= part.min[axis]);
      for (const j of open) {
        const near = [0, 1, 2].every((k) => order[j].min[k] - gap <= part.max[k]
          && part.min[k] - gap <= order[j].max[k]);
        if (near) parent[root(i)] = root(j);
      }
      open.push(i);
    });
    const found = new Map();
    order.forEach((part, i) => {
      const at = root(i);
      if (found.has(at)) found.get(at).push(part);
      else found.set(at, [part]);
    });
    return [...found.values()];
  }

  /** The start of a material's name that says which car and not which material:
   *  `Alpine_A110_2018` of `Alpine_A110_2018Paint_Material`. */
  function sharedStart(name, all) {
    const ends = [];
    for (let at = 4; at < name.length; at++) {
      if (/[^a-z]/i.test(name[at - 1]) && /[A-Za-z]/.test(name[at])) ends.push(at);
    }
    for (const at of ends.reverse()) {
      const start = name.slice(0, at);
      if (all.filter((other) => other.startsWith(start)).length >= Math.max(3, all.length / 3)) {
        return at;
      }
    }
    return 0;
  }

  function calledAfter(parts, materials) {
    for (const source of [parts[0].materials || [], [parts[0].name]]) {
      const said = new Set(source.flatMap(words));
      const match = CALLED.find(([, signs]) => signs.some((sign) => said.has(sign)));
      if (match) return match[0];
      // `SPLITWHEEL_LF_part2` and `Combined3DWheel`, which are one word each.
      if ([...said].some((word) => /wheels?$/.test(word))) return 'wheel';
    }
    const name = (parts[0].materials || [])[0];
    if (!name) return 'parts';
    const bare = plain(name.slice(sharedStart(name, materials)))
      .replace(/[_ ]*(material|mtl|mat)$/i, '').replace(/^[_ .]+|[_ .]+$/g, '');
    // A word is a word in the middle of a name; a code is left as it is spelled.
    return /^[A-Z][a-z]+$/.test(bare) ? bare.toLowerCase() : bare || name;
  }

  /** Where on the car a box is: `left front`, `rear`, or nothing for the middle. */
  function placeOf(box, frame, within) {
    const { along, across } = within(box, frame);
    const middle = ([a, b]) => (a + b) / 2;
    const side = middle(across) < 0.4 ? 'left' : (middle(across) > 0.6 ? 'right' : '');
    const end = middle(along) > 0.6 ? 'front' : (middle(along) < 0.4 ? 'rear' : '');
    return [side, end].filter(Boolean).join(' ');
  }

  /**
   * Find the parts that belong together.
   *
   * `parts` are `{name, materials, min, max, triangles}`. Left to itself it
   * takes only parts whose names differ by a number, so that an arm and the
   * damper beside it stay two things though both are cast of one metal. With
   * `only`, a list of indices, it gathers round each of those and does not ask
   * about names, unless not asking would run on across the car.
   *
   * Answers `[{which, name}]`, the biggest group first, each `which` in the
   * order the parts came in.
   */
  function find(parts, { frame, within, only = null, skip = [], taken = [] }) {
    const axis = frame.length;
    const length = (frame.max[axis] - frame.min[axis]) || 1;
    const small = (box) => [0, 1, 2].every((k) => box.max[k] - box.min[k] <= REACH * length);
    const left = new Set(skip);
    // One as long as the car cannot be in a group, and would join up all the rest.
    const free = parts.map((part, at) => ({ ...part, at }))
      .filter((part) => !left.has(part.at) && small(part));
    const found = [];

    if (only) {
      const done = new Set();
      for (const at of only) {
        const part = free.find((one) => one.at === at);
        if (!part || done.has(at)) continue;
        const alike = free.filter((one) => !done.has(one.at) && wearing(one) === wearing(part));
        const named = alike.filter((one) => stem(one.name) === stem(part.name));
        const tries = [alike, named].flatMap((list) => GAPS.map((gap) => [list, gap]));
        for (const [list, gap] of tries) {
          const lot = lots(list, gap * length, axis).find((one) => one.includes(part));
          if (lot.length < 2 || !small(boxOf(lot))) continue;
          lot.forEach((one) => done.add(one.at));
          found.push(lot);
          break;
        }
      }
    } else {
      const alike = new Map();
      for (const part of free) {
        const key = `${wearing(part)}\n\n${stem(part.name)}`;
        if (alike.has(key)) alike.get(key).push(part);
        else alike.set(key, [part]);
      }
      const gather = (list, step) => {
        for (const lot of lots(list, GAPS[step] * length, axis)) {
          if (lot.length < 2) continue;
          if (small(boxOf(lot))) found.push(lot);
          else if (step + 1 < GAPS.length) gather(lot, step + 1);
        }
      };
      for (const list of alike.values()) gather(list, 0);
    }

    const weight = (lot) => lot.reduce((sum, part) => sum + part.triangles, 0);
    found.sort((a, b) => weight(b) - weight(a));
    const materials = [...new Set(parts.flatMap((part) => part.materials || []))];
    const used = new Set(taken.map((name) => name.toLowerCase()));
    return found.map((lot) => {
      const box = boxOf(lot);
      const said = [placeOf(box, frame, within), calledAfter(lot, materials)]
        .filter(Boolean).join(' ');
      const base = said[0].toUpperCase() + said.slice(1);
      let name = base;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`;
      used.add(name.toLowerCase());
      return { which: lot.map((part) => part.at).sort((a, b) => a - b), name };
    });
  }

  return { find, stem };
}());

if (typeof module !== 'undefined' && module.exports) module.exports = FbxGroups;
