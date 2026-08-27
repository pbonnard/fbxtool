/* Scene-level interpretation of a parsed record tree — the browser counterpart
 * of fbxtool/analyze.py, working on whichever reader produced the tree.
 */
'use strict';

const FbxAnalyze = (function () {
  const NAME_CLASS_SEPARATOR = '\u0000\u0001';  // binary form; ASCII writes Class::Name instead
  const FBX_TIME_UNIT = 46186158000;

  const KNOWN_VERSIONS = {
    5000: ['FBX 5.0', 'pre-Autodesk Kaydara format'],
    5800: ['FBX 5.8', 'pre-Autodesk Kaydara format'],
    6000: ['FBX 6.0', 'legacy layout: Objects hold names instead of UIDs'],
    6100: ['FBX 2009 / 2010', 'legacy layout: Objects hold names instead of UIDs'],
    7000: ['FBX 2010', 'first release of the modern 7.x layout'],
    7100: ['FBX 2011', ''],
    7200: ['FBX 2012', ''],
    7300: ['FBX 2013', ''],
    7400: ['FBX 2014 / 2015', 'most widely supported version'],
    7500: ['FBX 2016 / 2017', 'binary node offsets widen to 64 bits'],
    7600: ['FBX 2018', ''],
    7700: ['FBX 2019 / 2020', ''],
  };

  const TIME_MODES = {
    0: 'DefaultMode', 1: '120 fps', 2: '100 fps', 3: '60 fps', 4: '50 fps',
    5: '48 fps', 6: '30 fps', 7: '30 fps (drop)', 8: 'NTSC drop frame',
    9: 'NTSC full frame', 10: 'PAL (25 fps)', 11: '24 fps (cinema)',
    12: '1000 fps', 13: 'cinema (drop)', 14: 'custom', 15: '96 fps',
    16: '72 fps', 17: '59.94 fps',
  };

  const AXIS_NAMES = { 0: 'X', 1: 'Y', 2: 'Z' };
  const UNITS = {
    1: 'centimetres', 2.54: 'inches', 30.48: 'feet', 100: 'metres',
    0.1: 'millimetres', 91.44: 'yards', 10: 'decimetres',
  };
  const TYPES_OUTSIDE_OBJECTS = new Set(['GlobalSettings']);

  function describeVersion(stamp) {
    if (stamp === null || stamp === undefined) return null;
    const major = Math.floor(stamp / 1000);
    const minor = Math.floor((stamp % 1000) / 100);
    const patch = stamp % 100;
    const dotted = `${major}.${minor}.${patch}`;
    const known = KNOWN_VERSIONS[stamp];
    return {
      stamp,
      dotted,
      product: known ? known[0] : null,
      notes: known ? known[1] : '',
      legacyLayout: stamp < 7000,
      wideOffsets: stamp >= 7500,
      label: known
        ? `${stamp} (FBX ${dotted} — ${known[0]})`
        : `${stamp} (FBX ${dotted} — unrecognised, newer than this tool)`,
    };
  }

  function splitObjectName(raw) {
    if (typeof raw !== 'string') return ['', ''];
    const sep = raw.indexOf(NAME_CLASS_SEPARATOR);
    if (sep >= 0) return [raw.slice(0, sep), raw.slice(sep + 2)];
    const colons = raw.indexOf('::');
    if (colons >= 0) return [raw.slice(colons + 2), raw.slice(0, colons)];
    return [raw, ''];
  }

  const child = (node, name) => (node ? node.children.find((c) => c.name === name) : undefined);
  const childAll = (node, name) => (node ? node.children.filter((c) => c.name === name) : []);
  const value = (node, index = 0) => (node && node.props[index] ? node.props[index].value : undefined);

  function pathValue(node, names, index = 0) {
    let cursor = node;
    for (const name of names) {
      cursor = child(cursor, name);
      if (!cursor) return undefined;
    }
    return value(cursor, index);
  }

  /** Flatten a Properties70/Properties60 block into a plain object. */
  function properties(node) {
    if (!node) return {};
    const block = child(node, 'Properties70') || child(node, 'Properties60');
    if (!block) return {};
    const out = {};
    for (const entry of block.children) {
      if (entry.name !== 'P' && entry.name !== 'Property') continue;
      const values = entry.props.map((p) => p.value);
      if (!values.length || typeof values[0] !== 'string') continue;
      // 7.x writes P: name, type, subtype, flags, value...
      // 6.x writes Property: name, type, flags, value...
      let payload = entry.name === 'P' ? values.slice(4) : values.slice(3);
      if (!payload.length) payload = values.slice(1);
      out[values[0]] = payload.length === 1 ? payload[0] : payload;
    }
    return out;
  }

  /**
   * The numbers a record holds when they are written one property at a time
   * rather than as a single array — which is how FBX 6.x stores vertices,
   * polygon indices and layer data. Returns null when the record carries an
   * array instead, which the caller should read the fast way.
   */
  function scalarValues(node) {
    if (!node || !node.props.length) return null;
    const out = new Array(node.props.length);
    for (let i = 0; i < node.props.length; i++) {
      const prop = node.props[i];
      if (prop.array) return null;
      const value = prop.value;
      if (typeof value === 'number') out[i] = value;
      else if (typeof value === 'bigint') out[i] = Number(value);
      else return null;
    }
    return out;
  }

  function arrayLength(node) {
    if (!node) return null;
    for (const prop of node.props) {
      if (prop.array) return prop.array.length;
      if (prop.code === '*' && typeof prop.value === 'number') return prop.value;
    }
    const values = child(node, 'a');
    if (values && values.props[0] && values.props[0].array) return values.props[0].array.length;
    // A run of scalars is still a list of numbers, and 6.x files are full of them.
    const scalars = scalarValues(node);
    return scalars ? scalars.length : null;
  }

  function countRecords(node) {
    let total = 0;
    for (const c of node.children) total += 1 + countRecords(c);
    return total;
  }

  function depthOf(node) {
    if (!node.children.length) return 0;
    let best = 0;
    for (const c of node.children) best = Math.max(best, depthOf(c));
    return best + 1;
  }

  function formatTimestamp(node) {
    if (!node) return '';
    const part = (name) => {
      const v = pathValue(node, [name]);
      return typeof v === 'number' ? v : 0;
    };
    const pad = (n, w = 2) => String(n).padStart(w, '0');
    const year = part('Year');
    if (!year) return '';
    return `${pad(year, 4)}-${pad(part('Month'))}-${pad(part('Day'))} `
      + `${pad(part('Hour'))}:${pad(part('Minute'))}:${pad(part('Second'))}`
      + `.${pad(part('Millisecond'), 3)}`;
  }

  function readSceneInfo(node) {
    const props = properties(node);
    const info = {};
    const map = {
      DocumentUrl: 'documentUrl',
      SrcDocumentUrl: 'sourceDocumentUrl',
      'Original|ApplicationVendor': 'originalVendor',
      'Original|ApplicationName': 'originalApplication',
      'Original|ApplicationVersion': 'originalVersion',
      'Original|DateTime_GMT': 'originalDateTime',
      'Original|FileName': 'originalFilename',
      'LastSaved|ApplicationVendor': 'lastSavedVendor',
      'LastSaved|ApplicationName': 'lastSavedApplication',
      'LastSaved|ApplicationVersion': 'lastSavedVersion',
      'LastSaved|DateTime_GMT': 'lastSavedDateTime',
    };
    for (const [key, label] of Object.entries(map)) {
      if (props[key] !== undefined && props[key] !== '') info[label] = props[key];
    }
    const meta = child(node, 'MetaData');
    if (meta) {
      for (const name of ['Title', 'Subject', 'Author', 'Keywords', 'Revision', 'Comment']) {
        const v = pathValue(meta, [name]);
        if (v) info[name.toLowerCase()] = v;
      }
    }
    return info;
  }

  function describeObject(entry, subclass) {
    if ((entry.name === 'Geometry' || entry.name === 'Model') && child(entry, 'Vertices')) {
      const bits = [];
      const verts = arrayLength(child(entry, 'Vertices'));
      if (verts !== null) bits.push(`${Math.floor(verts / 3)} vertices`);
      const indices = arrayLength(child(entry, 'PolygonVertexIndex'));
      if (indices !== null) bits.push(`${indices} polygon indices`);
      const layers = childAll(entry, 'Layer').length;
      if (layers) bits.push(`${layers} layer${layers === 1 ? '' : 's'}`);
      const uvs = childAll(entry, 'LayerElementUV').length;
      if (uvs) bits.push(`${uvs} UV set${uvs === 1 ? '' : 's'}`);
      return bits.join(', ');
    }
    if (entry.name === 'Texture' || entry.name === 'Video') {
      for (const key of ['RelativeFilename', 'FileName', 'Filename']) {
        const v = pathValue(entry, [key]);
        if (typeof v === 'string' && v) return v;
      }
      return '';
    }
    if (entry.name === 'Material') {
      const shading = pathValue(entry, ['ShadingModel']);
      return shading ? `shading: ${shading}` : '';
    }
    if (entry.name === 'Deformer' && subclass === 'Cluster') {
      const n = arrayLength(child(entry, 'Indexes'));
      return n === null ? '' : `${n} weighted vertices`;
    }
    if (entry.name === 'AnimationCurve') {
      const n = arrayLength(child(entry, 'KeyTime'));
      return n === null ? '' : `${n} keys`;
    }
    if (entry.name === 'NodeAttribute') {
      const flags = pathValue(entry, ['TypeFlags']);
      return flags ? `flags: ${flags}` : '';
    }
    return '';
  }

  /**
   * Default property values per object type, from Definitions.
   *
   * A property a file does not set is not unset — it takes the value from that
   * type's PropertyTemplate. Exporters lean on this: a material with no
   * Properties70 at all still has a colour.
   */
  function propertyTemplates(root) {
    const definitions = child(root, 'Definitions');
    if (!definitions) return {};
    const out = {};
    for (const entry of childAll(definitions, 'ObjectType')) {
      const template = child(entry, 'PropertyTemplate');
      const name = value(entry);
      if (template && typeof name === 'string' && name) out[name] = properties(template);
    }
    return out;
  }

  /** An object's properties, with its type's template defaults underneath. */
  function resolvedProperties(obj, templates) {
    return Object.assign({}, (templates || {})[obj.nodeType] || {}, properties(obj.node));
  }

  /**
   * Which map a connection's property name drives.
   *
   * Standard FBX writes `DiffuseColor`; exporters write their own renderer's
   * name for the same thing, such as `3dsMax|CoronaMtlPb|texmapDiffuse` or
   * `Maya|baseColor`, so the vendor prefix is dropped before matching. The
   * names are glTF's, because that is what an export has to fill in — only the
   * base colour is drawn here, but the rest are carried across rather than
   * dropped on the floor.
   *
   * `Bump` is read as a normal map, which is an assumption rather than a fact:
   * the slot holds a height map in principle and a tangent-space normal map in
   * practice, and every exporter that writes `texmapBump` on a car has a
   * normal map behind it. A property this does not name drives nothing an
   * export can place — a glossiness map has no glTF slot of its own — and is
   * left where it was.
   */
  const TEXTURE_SLOTS = [
    ['baseColor', /^(diffuse|diffusecolor|basecolor|base_color|texmapdiffuse|color)$/i],
    ['normal', /^(normal|normalmap|normal_map|normalcamera|bump|bumpmap|texmapbump|texmapnormal)$/i],
    ['emissive', /^(emissive|emissivecolor|emission|emissioncolor|selfillumcolor|texmapselfillum|txemissive)$/i],
    ['occlusion', /^(occlusion|occlusiontexture|ambientocclusion|ambient_occlusion|texmapao)$/i],
    ['metallicRoughness', /^(metallicroughness|metallic_roughness|metalroughness)$/i],
    ['detail', /^(txdetail|detail|detailmap|detailtexture)$/i],
    // The shape that goes with that grain. A game spells it one way and
    // keeps it in a slot of its own; nothing else writes one at all.
    ['detailNormal', /^(txnormaldetail|detailnormal|detailnormalmap)$/i],
    /* The game's own per-texel finish, which is not a metallic-roughness map
     * however much it looks like one: its channels drive a Blinn-Phong
     * highlight rather than a PBR one, so read as `metallicRoughness` it is a
     * map taken from the wrong end. It gets a slot of its own instead.
     *
     * 201 of the 528 materials across the cars to hand bind one — every
     * `ksPerPixelMultiMap`, which is what a car's body wears — and with no
     * pattern here it matched nothing, never reached the palette and never
     * reached an export either. It was the largest single thing a car lost on
     * the way through. Accepted under the game's name and under this one, so
     * that a file written here reads back as what it was. */
    ['acMaps', /^(txmaps|acmaps)$/i],
    /* A VRayBlendMtl layers a coat over a base material rather than stating
     * one surface's own maps, and what mixes the two is this — most often a
     * tinted glass or a grime mask. The layering itself is not read: only
     * `baseMtl`, `coatMtl` and this blend stay as connections nothing here
     * follows, so a windscreen built this way is read for whichever material
     * carries the properties directly and drawn with the blend map standing
     * in for a base colour, which is closer than the flat grey it draws as
     * with nothing read from it at all. */
    ['baseColor', /^texmapblend\d*$/i],
  ];

  /**
   * A property name reduced to what it says.
   *
   * The vendor prefix goes, and so does every separator: renderers spell the
   * same slot `texmapDiffuse`, `texmap_diffuse` and `base_color` depending on
   * which of them wrote the file, and V-Ray and Corona both write the
   * underscored form — `3dsMax|maps|texmap_diffuse` — so a match that wants
   * the letters run together finds all of them.
   */
  const plainName = (name) => String(name).split('|').pop()
    .trim().toLowerCase().replace(/[^a-z0-9]+/g, '');

  /** The glTF map a property drives, or null for one that drives none. */
  function textureSlot(prop) {
    if (typeof prop !== 'string' || !prop) return null;
    const plain = plainName(prop);
    const found = TEXTURE_SLOTS.find(([, pattern]) => pattern.test(plain));
    return found ? found[0] : null;
  }

  function drivesBaseColour(prop) {
    return textureSlot(prop) === 'baseColor';
  }

  /**
   * The index of refraction a material states beside its reflection.
   *
   * Spelt three ways for the same thing — V-Ray's `reflection_ior`, Corona's
   * `fresnelIor`, and this project's own `ReflectionIor` — so it is matched
   * the way a texture slot is, on the letters with the vendor and the
   * separators taken out. The map slots that merely *drive* one are named
   * `texmapFresnelIor` and the like, and do not match; nor does the
   * refraction's own `ior`, which is a different number about a different
   * thing.
   */
  function reflectionIor(source) {
    for (const key of Object.keys(source)) {
      const plain = plainName(key);
      if (plain !== 'reflectionior' && plain !== 'fresnelior') continue;
      const raw = source[key];
      const v = Number(Array.isArray(raw) ? raw[0] : raw);
      // Below one is not an index of refraction; a renderer writes 1 for "no
      // Fresnel at all", which is a mirror and not a surface at zero per cent.
      if (Number.isFinite(v) && v > 1) return v;
    }
    return null;
  }

  /* The same two thresholds a kn5's own reflectance is judged against
   * (`fbxtool/kn5.py`'s `_metalness`): no dielectric reflects past the
   * first, seventeen per cent, and nothing but a dull conductor — iron,
   * chromium — sits below the second, fifty. */
  const DIELECTRIC_CEILING = 0.17;
  const METAL_FLOOR = 0.5;

  /**
   * A colour-valued property, matched the way a texture slot is: on the
   * letters with the vendor prefix and the separators taken out.
   */
  function flatColour(source, name) {
    for (const key of Object.keys(source)) {
      if (plainName(key) === name && Array.isArray(source[key])) return source[key];
    }
    return null;
  }

  /**
   * The most visible glossiness a VRayMtl or a VRayCarPaint states, read
   * where nothing states a roughness in the terms already read above.
   *
   * Glossiness runs the other way round from roughness — 1 is a mirror and
   * 0 is a wall — so this is `1 - glossiness` rather than the number itself.
   * A car's own paint is VRayCarPaint, which has no shininess exponent a
   * Phong reader could stand in for at all; 3ds Max's own FBX exporter
   * writes one anyway, close to nought, and read as an ordinary highlight
   * the paint comes back rough enough to scatter the whole room across it —
   * which is the whole of what a washed-out car turns out to be.
   *
   * A coat over a base is the paint's whole point, so the coat's own
   * glossiness is what is actually seen and is read first — ahead of a
   * plain VRayMtl's reflection, which is itself ahead of the highlight alone
   * and of a VRayCarPaint's base underneath its own coat.
   */
  const GLOSSINESS_PRIORITY = [
    'coatglossiness', 'reflectionglossiness', 'hilightglossiness',
    'baseglossiness', 'glossiness',
  ];
  function vrayRoughness(source) {
    for (const wanted of GLOSSINESS_PRIORITY) {
      for (const key of Object.keys(source)) {
        if (plainName(key) !== wanted) continue;
        const v = Number(Array.isArray(source[key]) ? source[key][0] : source[key]);
        if (Number.isFinite(v)) return 1 - v;
      }
    }
    return null;
  }

  /**
   * How much a reflection with no Fresnel curve at all actually returns.
   *
   * `reflection_fresnel: 0` switches a VRayMtl's or a CoronaMtl's Fresnel
   * term off entirely, so its `reflection_ior` no longer shapes anything and
   * its `reflection` colour is drawn at every angle rather than only at a
   * graze. A chrome stating a flat 0.72 this way means "this is a mirror"
   * exactly as plainly as a Fresnel-driven one does — capped at a
   * dielectric's 16% the way an ordinary Phong reflectance is, it comes back
   * dull grey plastic instead.
   *
   * Null off any material that has not switched the curve off, which leaves
   * it to the ordinary index-driven reading beside this.
   */
  function flatReflectance(source) {
    const fresnelOff = Object.keys(source).some(
      (key) => plainName(key) === 'reflectionfresnel' && Number(source[key]) === 0);
    if (!fresnelOff) return null;
    const tint = flatColour(source, 'reflection');
    return tint ? { facing: Math.max(...tint.map(Number)), tint } : null;
  }

  /**
   * A texture's wrap modes as glTF numbers them.
   *
   * FBX writes 0 for repeat and 1 for clamp; glTF writes the GL enums. Mirrored
   * repeat has no FBX spelling, so a file that had one comes back repeating.
   */
  function wrapModes(props) {
    const gl = (mode) => (mode === 1 ? 33071 : 10497);
    return { wrapS: gl(props.WrapModeU), wrapT: gl(props.WrapModeV) };
  }

  /**
   * Where on the picture a texture is read, where the file moves it.
   *
   * An FBX texture states a `Scaling` and a `Translation` of its own, in the
   * texture's space rather than the model's: the coordinate a surface carries
   * is multiplied by the one and shifted by the other before the picture is
   * sampled. It is how a map covering a twentieth of an atlas is addressed by
   * UVs that run across the whole of it — glTF says the same thing under
   * `KHR_texture_transform`, and a reader that drops it draws the atlas tiled
   * twenty times over instead of the panel that was meant.
   *
   * Only the two axes that mean anything for a picture are read. Null for a
   * texture that states neither, and for one that states the identity, so
   * nothing downstream has to tell "placed where it was" from "not placed".
   */
  function uvTransform(props) {
    const pair = (value, fallback) => {
      if (typeof value === 'number') return [value, value];
      if (!Array.isArray(value)) return null;
      const x = typeof value[0] === 'number' ? value[0] : fallback;
      const y = typeof value[1] === 'number' ? value[1] : fallback;
      return [x, y];
    };
    const scale = pair(props.Scaling, 1) || [1, 1];
    const offset = pair(props.Translation, 0) || [0, 0];
    if (scale[0] === 1 && scale[1] === 1 && offset[0] === 0 && offset[1] === 0) return null;
    return { uvScale: scale, uvOffset: offset };
  }

  /**
   * The physically based parameters, under the names exporters spell them.
   *
   * A material carries its renderer's own parameter block beside the Phong
   * one: a 3ds Max Physical Material writes `3dsMax|main|base_color`,
   * `3dsMax|main|roughness` and `3dsMax|main|metalness`, Maya's standardSurface
   * and Arnold write `Maya|baseColor`, `Maya|specularRoughness`,
   * `Maya|metalness`, and Stingray `Maya|base_color`, `Maya|roughness`,
   * `Maya|metallic`. Those are the numbers the artist set. The Phong values
   * next to them are the exporter's approximation of the same surface, so
   * where the file states the parameter itself, that is what is read.
   */
  const PBR_NAMES = new Map([
    ['base_color', 'colour'], ['basecolor', 'colour'],
    ['roughness', 'roughness'],
    ['specularroughness', 'roughness'], ['specular_roughness', 'roughness'],
    ['metalness', 'metalness'], ['metallic', 'metalness'],
    ['opacity', 'opacity'],
    ['transparency', 'transparency'],
  ]);

  /**
   * What an exporter's own block says, by what each value means.
   *
   * Only prefixed names are read here: a bare `Opacity` or `Metallic` is the
   * standard FBX property, which is read on its own terms further down.
   */
  function pbrValues(source) {
    const out = {};
    for (const key of Object.keys(source)) {
      if (key.indexOf('|') < 0) continue;
      const slot = PBR_NAMES.get(plainName(key));
      if (slot && out[slot] === undefined) out[slot] = source[key];
    }
    return out;
  }

  /**
   * What a renderer needs from a material's resolved properties.
   *
   * FBX materials are Lambert or Phong: a diffuse colour and a specular colour,
   * each with a factor, plus a shininess exponent. Physically based shading
   * wants a roughness instead, and the standard mapping from a Blinn-Phong
   * exponent is `roughness = sqrt(2 / (exponent + 2))` — so the Mercedes'
   * shininess of 25 becomes 0.27, about right for car paint. That conversion
   * is the fallback, not the first choice: a file that states its roughness,
   * metalness and base colour is read for those instead.
   *
   * Colours are linear; that is what exporters write and what the shader wants.
   */
  /* What a surface stating a plain highlight states. The commonest value by a
   * wide margin across the cars to hand: 559 of 2006 materials say 0.1, and
   * the median of the ones saying anything at all is 0.2. */
  const SPECULAR_REFERENCE = 0.1;

  /**
   * A Phong exponent as the roughness a microfacet model works in.
   *
   * The usual relation is `alpha = sqrt(2 / (n + 2))`, and *alpha* is what a
   * GGX distribution takes. But the roughness a material carries here is the
   * one every modern renderer means — Disney's, where `alpha = roughness *
   * roughness` — so handing the first straight over as the second squares it
   * twice and the lobe comes out far sharper than the file asked for.
   *
   * It is worst where the file is shiniest, which is where it shows least: an
   * exponent of 20 was being drawn as 240 and one of 650 as 212,000, a
   * highlight so tight it lands between the pixels. A Renault 5's headlight
   * glass states 650, and read that way its lens has no highlight at all and
   * reads as a hole rather than as glass.
   */
  function fromShininess(exponent) {
    return Math.sqrt(Math.sqrt(2 / (Math.max(exponent, 0) + 2)));
  }

  function materialAppearance(props) {
    const source = props || {};
    const vector = (value, fallback) => {
      if (Array.isArray(value)) return [0, 1, 2].map((i) => Number(value[i]) || 0);
      if (typeof value === 'number') return [value, value, value];
      return fallback.slice();
    };
    const number = (value, fallback) => (typeof value === 'number' ? value : fallback);
    const scalar = (value) => {
      const v = Array.isArray(value) ? Number(value[0]) : Number(value);
      return Number.isFinite(v) ? v : null;
    };
    const scale = (rgb, by) => rgb.map((v) => Math.max(0, v * by));
    const clamp = (v, low, high) => Math.min(high, Math.max(low, v));

    const pbr = pbrValues(source);
    const diffuse = source.DiffuseColor !== undefined ? source.DiffuseColor : source.Diffuse;
    const specular = source.SpecularColor !== undefined ? source.SpecularColor : source.Specular;
    // A base colour is the surface itself, so no diffuse factor stands in
    // front of it; a Phong diffuse is a colour times its factor.
    let albedo = pbr.colour !== undefined
      ? vector(pbr.colour, [0.72, 0.73, 0.76])
      : scale(vector(diffuse, [0.72, 0.73, 0.76]), number(source.DiffuseFactor, 1));

    // A metalness the file states is folded in here, the way every renderer
    // folds it: a metal reflects its own colour and keeps no diffuse, a
    // dielectric reflects 4%. A bare `Metallic` is left alone — that is what
    // this project's own importers write, after folding it themselves.
    const metalness = pbr.metalness !== undefined ? scalar(pbr.metalness) : null;
    // The colour before the split, which is the one an artist set and the one
    // the Materials tab has to show: a full metal's diffuse is black, and a
    // colour picker offering black for chrome is offering the wrong thing.
    let base = albedo.slice();
    let specularRgb;
    // A car built before a VRayMtl or a CoronaMtl had a metalness slider
    // states none at all, and is read here instead for a reflection that
    // means the same thing — set only inside the branch below, from
    // whichever reflectance actually shaped `specularRgb`, and read at the
    // very end where `metallic` is written.
    let inferredMetal = null;
    if (metalness !== null) {
      const m = clamp(metalness, 0, 1);
      specularRgb = albedo.map((c) => 0.04 * (1 - m) + c * m);
      albedo = albedo.map((c) => c * (1 - m));
    } else {
      // A Lambert material has no specular at all; 0.04 is the usual
      // reflectance of a dielectric at normal incidence.
      specularRgb = scale(vector(specular, [0.04, 0.04, 0.04]),
        number(source.SpecularFactor, 1));
      /* A Phong specular colour scales a highlight; it is not a Fresnel
       * reflectance, and taken literally it turns every surface into a mirror
       * — OBJ material libraries habitually write `Ks 0.9 0.9 0.9`. Cap it at
       * the brightest a dielectric reaches.
       *
       * Except where the file declines to name a shading model at all, which
       * is what a renderer's own material exports as, and there the number is
       * a reflectance that was measured rather than a highlight that was
       * guessed. 3ds Max writes a V-Ray or Corona reflection straight into
       * `SpecularColor` and marks the model `unknown`; its chrome states 1.0
       * and means it, and capped to 0.16 it draws as white plastic. Ordinary
       * exports say `Phong` — the Mercedes and the Shelby in `samples/` both
       * do, and sixteen of the Mercedes' twenty-three materials are over the
       * cap, which is exactly the habit it is there for.
       *
       * A stated metalness is the same case: computed, not inferred. */
      /* Unless the file states the index of refraction that shapes it, which
       * turns the number into one worth having: the reflection colour is only
       * the tint, and how much comes back facing you is `((n-1)/(n+1))**2` of
       * it.
       *
       * This is the whole of what tells a mirror from a windscreen, and both
       * renderers state it per material. On one Audi: chrome and the clear
       * coat over its paint say 999, which is an artist writing "metal" and
       * comes to 0.996; its glass, its gloss black and its plastic all say
       * 1.52, the index of glass, which comes to 0.043; the paint under the
       * coat says 8. Its chrome capped to 0.16 draws as white plastic, and its
       * windscreen taken at face value draws as a sheet of chrome.
       *
       * With no index beside it the cap stands, and it has to: a legacy 6.x
       * export carries the reflection without it, and that same car's every
       * material states 1.0 — taken at face value the whole of it turns to
       * mirror and a dark blue Ferrari comes out grey. */
      const peak = Math.max(specularRgb[0], specularRgb[1], specularRgb[2]);
      let facing = null;
      // A reflection with its Fresnel curve switched off entirely — VRayMtl
      // and CoronaMtl both allow it — is not judged by an index at all, its
      // own or the project's: the `reflection` colour it states is what
      // comes back at every angle, rather than only at a graze, and any
      // index sitting beside it is left over from before the curve was
      // switched off. A chrome relying on this instead of an index means it
      // exactly as plainly.
      const flat = flatReflectance(source);
      const ior = flat ? null : reflectionIor(source);
      if (flat) {
        facing = flat.facing;
        specularRgb = vector(flat.tint, specularRgb);
      } else if (ior !== null) {
        facing = ((ior - 1) / (ior + 1)) ** 2;
        specularRgb = specularRgb.map((v) => v * facing);
      } else if (source.Metallic === undefined && peak > 0.16) {
        specularRgb = specularRgb.map((v) => v * (0.16 / peak));
      }
      /* Where that facing reflectance is one nothing but a conductor
       * reaches, the surface is read as metal after all — a rim's
       * `reflection_ior` of 15 or a chrome's flat 0.72 with no Fresnel curve
       * both cross the same seventeen per cent no dielectric passes. Nothing
       * here is read off a surface that also refracts: light still goes
       * through a windscreen whatever its reflection states, and no
       * conductor's does. */
      const refraction = flatColour(source, 'refraction');
      const seesThrough = refraction && Math.max(...refraction.map(Number)) > 0.01;
      if (facing !== null && facing > DIELECTRIC_CEILING && !seesThrough) {
        inferredMetal = Math.min(1, (facing - DIELECTRIC_CEILING) / (METAL_FLOOR - DIELECTRIC_CEILING));
        albedo = albedo.map((c) => c * (1 - inferredMetal));
      }
      // A bare `Metallic` arrives already split — this project's own importers
      // write it that way — so the colour before the split has to be put back
      // together from the two halves it was split into.
      const stated = number(source.Metallic, inferredMetal || 0);
      if (stated > 0) {
        base = stated >= 0.999 ? specularRgb.slice()
          : albedo.map((c) => Math.min(c / (1 - stated), 1));
      }
    }

    const shininess = number(source.ShininessExponent, number(source.Shininess, 20));
    const stated = pbr.roughness !== undefined ? scalar(pbr.roughness) : null;
    const glossRoughness = stated === null ? vrayRoughness(source) : null;
    // Clamped away from a perfect mirror, which no shading model handles well.
    const roughness = clamp(stated !== null ? stated
      : (glossRoughness !== null ? glossRoughness : fromShininess(shininess)), 0.05, 1);

    /* How much of the sun's highlight the surface takes, and how tight.
     *
     * `ksSpecular` is the peak of the Blinn-Phong highlight a game's shader
     * adds, and it is the third of a trio: `ksAmbient` and `ksDiffuse` weigh
     * the two halves of the light a surface takes in, and this weighs what it
     * throws back. 277 of the 2006 materials across the cars to hand state
     * zero, and given a highlight anyway a windscreen seal and a rubber gaiter
     * both come up polished.
     *
     * The commonest value by a wide margin is 0.1 — 559 of them — and that is
     * read as a surface taking the whole of the highlight this renderer's own
     * energy-conserving lobe gives it. Above that there is nothing more to
     * give: the peak of an additive Blinn-Phong term is in the game's own
     * light units and means nothing here, and the 100 that one material states
     * cannot be honoured by a lobe that conserves energy at all. So this only
     * ever takes a highlight away and never invents one.
     *
     * `sunSpecular` is the same number written for the sun alone, and where a
     * material states one it is the one that belongs here: `ksSpecular` then
     * describes the surface generally — what it returns of the room — and this
     * describes the one light in the sky. 868 materials state it and 846 of
     * those state something other than their `ksSpecular`, 403 of them nought:
     * a surface that reflects its surroundings and takes no highlight, which
     * read off `ksSpecular` alone comes up polished.
     *
     * `sunSpecularEXP` goes with it and is the width of that lobe rather than
     * of the surface. Its median is 90 against the 20 or so a `ksSpecularEXP`
     * usually is, and 852 of the 868 differ — so a car's paint answers the sun
     * with a tighter highlight than the roughness it shows the room. Null
     * where nothing says, and then the surface's own roughness stands.
     *
     * A file that states none of it — which is every file but a `.kn5` — keeps
     * the whole of the highlight at the roughness it is.
     */
    const sunPeak = number(source.sunSpecular, null);
    const stray = sunPeak === null ? number(source.ksSpecular, null) : sunPeak;
    const specularWeight = stray === null ? 1
      : clamp(stray / SPECULAR_REFERENCE, 0, 1);
    const sunShininess = number(source.sunSpecularEXP, null);
    const sunRoughness = sunShininess === null || sunShininess <= 0 ? null
      : clamp(fromShininess(sunShininess), 0.05, 1);

    /* Whether what this surface returns is added on top of it or taken out of
     * it. `isAdditive` is how a game's shader is told to put a reflection back
     * — over the surface, or in place of some of it — and on a surface that is
     * see-through it is the difference between a lamp's glow lying on what is
     * behind it and hiding it. 1109 materials state one; 1015 of those are
     * opaque, where there is nothing behind to add to and whatever the number
     * means there it is not this, so only the 94 that also blend are taken.
     */
    const additive = number(source.isAdditive, 0) > 0;

    /* How much of the surface is there.
     *
     * `Opacity` says it outright and is read first, because
     * `TransparencyFactor` does not always mean what it reads as. The SDK
     * defines the transparency as `TransparentColor` multiplied by that
     * factor, and exporters split on it: the Mercedes writes the transparency
     * into the factor and a tint into the colour — 0.749 against an opacity
     * of 0.251 — while a Maya export writes the transparency into the colour
     * and leaves the factor at 1 throughout, glass and body panel alike. Read
     * as the transparency itself, that second file is a car with every one of
     * its 65 materials seen through.
     *
     * Both state `Opacity`, and on both it is right. Only where nothing does
     * is the factor read on its own — which is what a file states when it has
     * a single sheet of glass and nothing else to say about it.
     */
    let opacity;
    if (pbr.opacity !== undefined && scalar(pbr.opacity) !== null) {
      opacity = scalar(pbr.opacity);
    } else if (pbr.transparency !== undefined && scalar(pbr.transparency) !== null) {
      opacity = 1 - scalar(pbr.transparency);
    } else {
      opacity = number(source.Opacity, 1 - number(source.TransparencyFactor, 0));
    }


    /* How that reflection rises as the surface turns away, and how far it is
     * let get.
     *
     * A Schlick term has one shape: a base at nothing rising to a mirror over
     * a fifth power. The game's is the same sentence with both numbers loose
     * — an exponent of its own, and a ceiling over the whole term — and a
     * `.kn5` spends them. Of the 3427 materials across the 67 cars to hand
     * that state a Fresnel, the exponent is 3.5 on car paint, 0 on the 626
     * that write it that way, and fifteen other values besides; an exponent
     * of nought is the term at its ceiling from every angle, and the median
     * ceiling of that group is nothing at all.
     *
     * Both are needed or neither is worth reading. Left out, the fifth power
     * says a rubber seal turns to chrome at its edge while the file's ceiling
     * of 0.1 — the median across all of them — says it does not; and a
     * windscreen whose base is nought and whose exponent is a half is a sheet
     * of glass the whole way across, drawn matte.
     *
     * Null where nothing says so, which is every file but a `.kn5`, and then
     * the plain unbounded Schlick every other reader means.
     */
    const fresnelExp = number(source.fresnelEXP, null);
    const fresnelCeiling = number(source.fresnelMaxLevel, null);

    /* The clear coat over it, where the file states one.
     *
     * A car's paint is two surfaces and not one: a dark, half-rough base with
     * a sharp mirror laid over it. Reading only the base is what makes paint
     * come out as flat plastic. A coat is clear, so all that is needed of it
     * is how much it reflects and how polished it is; the tint is dropped by
     * taking the strongest channel, which for a coat is all of them.
     */
    const coatColour = vector(source.CoatColor, [0, 0, 0]);
    const coatIor = Number(Array.isArray(source.CoatIor) ? source.CoatIor[0] : source.CoatIor);
    const coatFacing = Number.isFinite(coatIor) && coatIor > 1
      ? ((coatIor - 1) / (coatIor + 1)) ** 2 : 1;
    const coat = clamp(Math.max(...coatColour) * coatFacing, 0, 1);
    const coatShininess = number(source.CoatShininess, 1024);
    const coatRoughness = clamp(fromShininess(coatShininess), 0.05, 1);

    /* What the surface gives off on its own. Nothing here edits it, but a
     * material carrying an emissive map and no colour beside it is a map that
     * can never light anything, so the two travel together.
     *
     * Not held under white, which a colour is and a light is not: a game
     * states 15 for a dash LED and 10 for a display, and those are how much
     * brighter than the scene the thing is meant to read rather than a shade
     * of paint. glTF's factor has to be inside the unit range and is clamped
     * where it is written; FBX has no such rule and neither has the viewer,
     * and clamping here made every LED merely white. */
    const emissive = scale(vector(source.EmissiveColor, [0, 0, 0]),
      number(source.EmissiveFactor, 1));

    return {
      colour: albedo.map((v) => Math.max(0, v)),
      base: base.map((v) => Math.max(0, v)),
      specular: specularRgb.map((v) => clamp(v, 0, 1)),
      emissive: emissive.map((v) => Math.max(0, v)),
      roughness,
      specularWeight,
      sunRoughness,
      additive,
      fresnelExp,
      fresnelCeiling,
      coat,
      coatRoughness,
      opacity: clamp(opacity, 0, 1),
      /* How much of the light goes through the surface rather than off it,
       * which is what glass is and what an alpha does not say. Kept beside the
       * opacity rather than folded into it: the two answer different questions
       * and a file stating both has to get both back. */
      transmission: clamp(number(source.Transmission, 0), 0, 1),
      metallic: metalness !== null ? clamp(metalness, 0, 1)
        : clamp(number(source.Metallic, inferredMetal || 0), 0, 1),
      // How the file itself asked to be blended, where it said so at all — an
      // opacity factor is not the only place transparency lives, and a badge
      // keeps its in the alpha channel of its own texture.
      alphaMode: typeof source.AlphaMode === 'string' && source.AlphaMode
        ? source.AlphaMode : null,
      alphaCutoff: typeof source.AlphaCutoff === 'number' ? source.AlphaCutoff : null,
    };
  }

  function analyze(doc) {
    const root = doc.root;
    const out = {
      doc,
      version: describeVersion(doc.version),
      header: {},
      sceneInfo: {},
      globalSettings: {},
      definitions: [],
      definitionsCount: null,
      definitionsOutsideObjects: 0,
      objects: [],
      objectCounts: new Map(),
      connections: [],
      connectionCounts: new Map(),
      sections: root.children.map((c) => [c.name, countRecords(c) + 1]),
      totalRecords: countRecords(root),
      maxDepth: depthOf(root),
      propertyCounts: new Map(),
      arrayBytes: 0,
      media: [],
      animation: {},
      roots: [],
      orphans: [],
      templates: propertyTemplates(root),
      warnings: doc.warnings.slice(),
    };

    (function countProps(node) {
      for (const c of node.children) {
        for (const prop of c.props) {
          const key = prop.typeName || prop.code;
          out.propertyCounts.set(key, (out.propertyCounts.get(key) || 0) + 1);
          if (prop.array) out.arrayBytes += prop.array.byteLength;
        }
        countProps(c);
      }
    })(root);

    // ---- header ----
    const ext = child(root, 'FBXHeaderExtension');
    if (ext) {
      out.header.headerVersion = pathValue(ext, ['FBXHeaderExtensionVersion'])
        ?? pathValue(ext, ['FBXHeaderVersion']);
      out.header.encryption = pathValue(ext, ['EncryptionType']);
      out.header.creator = pathValue(ext, ['Creator']);
      out.header.creationTime = formatTimestamp(child(ext, 'CreationTimeStamp'));
      const sceneInfo = child(ext, 'SceneInfo');
      if (sceneInfo) out.sceneInfo = readSceneInfo(sceneInfo);
    }
    if (!out.header.creator) out.header.creator = pathValue(root, ['Creator']);
    if (!out.header.creationTime) out.header.creationTime = pathValue(root, ['CreationTime']);
    const fileId = child(root, 'FileId');
    if (fileId && fileId.props.length) {
      const raw = fileId.props[0].value;
      if (raw instanceof Uint8Array) {
        out.header.fileId = Array.from(raw, (b) => b.toString(16).padStart(2, '0')).join('');
      } else if (raw !== null && raw !== undefined) {
        out.header.fileId = String(raw);
      }
    }

    // ---- global settings ----
    const settingsNode = child(root, 'GlobalSettings');
    if (settingsNode) {
      const props = properties(settingsNode);
      const settings = {};
      for (const axis of ['Up', 'Front', 'Coord']) {
        const idx = props[`${axis}Axis`];
        const sign = props[`${axis}AxisSign`];
        if (typeof idx === 'number') {
          const letter = AXIS_NAMES[idx] !== undefined ? AXIS_NAMES[idx] : String(idx);
          settings[`${axis.toLowerCase()}Axis`] = (typeof sign === 'number' && sign < 0 ? '-' : '+') + letter;
        }
      }
      const scale = props.UnitScaleFactor;
      if (typeof scale === 'number') {
        settings.unitScale = scale;
        settings.units = UNITS[Math.round(scale * 100000) / 100000] || 'custom';
      }
      if (typeof props.OriginalUnitScaleFactor === 'number') {
        settings.originalUnitScale = props.OriginalUnitScaleFactor;
      }
      if (typeof props.TimeMode === 'number') {
        settings.timeMode = TIME_MODES[props.TimeMode] || `mode ${props.TimeMode}`;
      }
      if (typeof props.CustomFrameRate === 'number' && props.CustomFrameRate > 0) {
        settings.customFrameRate = props.CustomFrameRate;
      }
      const start = props.TimeSpanStart;
      const stop = props.TimeSpanStop;
      if (typeof start === 'number' && typeof stop === 'number' && stop >= start) {
        settings.timeSpanSeconds = (stop - start) / FBX_TIME_UNIT;
      }
      out.globalSettings = settings;
    }

    // ---- definitions ----
    const definitions = child(root, 'Definitions');
    if (definitions) {
      const count = pathValue(definitions, ['Count']);
      if (typeof count === 'number') out.definitionsCount = count;
      for (const entry of childAll(definitions, 'ObjectType')) {
        const template = child(entry, 'PropertyTemplate');
        const typeName = value(entry) || '';
        const typeCount = pathValue(entry, ['Count']) || 0;
        if (TYPES_OUTSIDE_OBJECTS.has(typeName)) out.definitionsOutsideObjects += typeCount;
        out.definitions.push({
          type: typeName,
          count: typeCount,
          template: template ? value(template) : null,
          templateProperties: template ? Object.keys(properties(template)).length : 0,
        });
      }
    }
    out.expectedObjectCount = out.definitionsCount === null
      ? null : out.definitionsCount - out.definitionsOutsideObjects;

    // ---- objects ----
    const objects = child(root, 'Objects');
    if (objects) {
      for (const entry of objects.children) {
        const values = entry.props.map((p) => p.value);
        let uid = null;
        let rawName = '';
        let subclass = '';
        if (values.length && typeof values[0] === 'number') {
          uid = values[0];
          rawName = typeof values[1] === 'string' ? values[1] : '';
          subclass = typeof values[2] === 'string' ? values[2] : '';
        } else {
          rawName = typeof values[0] === 'string' ? values[0] : '';
          subclass = typeof values[1] === 'string' ? values[1] : '';
        }
        const [name, className] = splitObjectName(rawName);
        const obj = {
          nodeType: entry.name,
          uid,
          name,
          className: className || entry.name,
          subclass,
          detail: describeObject(entry, subclass),
          node: entry,
          get displayName() { return this.name || '<unnamed>'; },
          get kind() { return this.subclass ? `${this.nodeType} (${this.subclass})` : this.nodeType; },
        };
        out.objects.push(obj);
        out.objectCounts.set(obj.kind, (out.objectCounts.get(obj.kind) || 0) + 1);
        if ((obj.nodeType === 'Texture' || obj.nodeType === 'Video') && obj.detail) {
          out.media.push({ type: obj.nodeType, name: obj.displayName, path: obj.detail });
        }
      }
    }

    // ---- connections ----
    const connections = child(root, 'Connections') || child(root, 'Relations');
    if (connections) {
      for (const entry of connections.children) {
        if (entry.name !== 'C' && entry.name !== 'Connect') continue;
        const values = entry.props.map((p) => p.value);
        if (values.length < 3) continue;
        const kind = typeof values[0] === 'string' ? values[0] : '??';
        out.connections.push({
          kind,
          src: values[1],
          dst: values[2],
          prop: typeof values[3] === 'string' ? values[3] : null,
        });
        out.connectionCounts.set(kind, (out.connectionCounts.get(kind) || 0) + 1);
      }
    }

    // ---- animation ----
    const byType = new Map();
    for (const obj of out.objects) byType.set(obj.nodeType, (byType.get(obj.nodeType) || 0) + 1);
    for (const key of ['AnimationStack', 'AnimationLayer', 'AnimationCurve', 'AnimationCurveNode']) {
      if (byType.get(key)) out.animation[key] = byType.get(key);
    }
    const stacks = out.objects.filter((o) => o.nodeType === 'AnimationStack');
    if (stacks.length) {
      out.animation.stacks = stacks.map((stack) => {
        const props = properties(stack.node);
        const entry = { name: stack.displayName };
        if (typeof props.LocalStart === 'number' && typeof props.LocalStop === 'number'
            && props.LocalStop >= props.LocalStart) {
          entry.durationSeconds = (props.LocalStop - props.LocalStart) / FBX_TIME_UNIT;
        }
        return entry;
      });
    }
    const takes = child(root, 'Takes');
    if (takes) {
      const names = childAll(takes, 'Take').map((t) => value(t)).filter((n) => typeof n === 'string');
      if (names.length) out.animation.takes = names;
      const current = pathValue(takes, ['Current']);
      if (current) out.animation.currentTake = current;
    }

    buildHierarchy(out);
    return out;
  }

  function buildHierarchy(out) {
    const models = out.objects.filter((o) => o.nodeType === 'Model');
    if (!models.length) return;

    const byKey = new Map();
    for (const obj of out.objects) {
      if (obj.uid !== null && !byKey.has(obj.uid)) byKey.set(obj.uid, obj);
      const named = `${obj.className}::${obj.name}`;
      if (obj.name && !byKey.has(named)) byKey.set(named, obj);
    }

    const children = new Map();
    const parents = new Map();
    for (const conn of out.connections) {
      if (conn.kind !== 'OO' && conn.kind !== 'OP') continue;
      const kid = byKey.get(conn.src);
      if (!kid) continue;
      if (!children.has(conn.dst)) children.set(conn.dst, []);
      children.get(conn.dst).push(kid);
      if (!parents.has(kid)) parents.set(kid, []);
      parents.get(kid).push(conn.dst);
    }

    const visited = new Set();
    const keyOf = (obj) => (obj.uid !== null ? obj.uid : `${obj.className}::${obj.name}`);

    function attach(parentNode, obj, depth) {
      if (visited.has(obj) || depth > 128) return;
      visited.add(obj);
      const node = { obj, children: [], attachments: [] };
      parentNode.children.push(node);
      for (const kid of children.get(keyOf(obj)) || []) {
        if (kid.nodeType === 'Model') attach(node, kid, depth + 1);
        else if (['Geometry', 'Material', 'NodeAttribute'].includes(kid.nodeType)) {
          node.attachments.push(kid);
        }
      }
    }

    const sceneRoot = { obj: null, children: [], attachments: [], label: 'RootNode' };
    for (const key of [0, 'Model::Scene', 'Model::SceneRoot']) {
      for (const kid of children.get(key) || []) {
        if (kid.nodeType === 'Model') attach(sceneRoot, kid, 0);
      }
    }
    if (sceneRoot.children.length) out.roots.push(sceneRoot);

    if (!out.roots.length) {
      const modelSet = new Set(models);
      const floating = { obj: null, children: [], attachments: [], label: 'Models (no scene root record)' };
      for (const obj of models) {
        const parentObjs = (parents.get(obj) || []).map((k) => byKey.get(k));
        if (!parentObjs.some((p) => p && modelSet.has(p))) attach(floating, obj, 0);
      }
      if (floating.children.length) out.roots.push(floating);
      out.orphans = models.filter((m) => !visited.has(m));
    } else {
      out.orphans = models.filter((m) => !visited.has(m) && !(parents.get(m) || []).length);
    }
  }

  /** Pick the mesh geometry worth rendering: the one with the most vertices. */
  function findGeometry(doc) {
    const objects = doc.root.children.find((c) => c.name === 'Objects');
    if (!objects) return null;
    let best = null;
    let bestSize = -1;
    for (const entry of objects.children) {
      if (entry.name !== 'Geometry' && entry.name !== 'Model') continue;
      const vertices = entry.children.find((c) => c.name === 'Vertices');
      const indices = entry.children.find((c) => c.name === 'PolygonVertexIndex');
      if (!vertices || !indices) continue;
      const size = arrayLength(vertices) || 0;
      if (size > bestSize) { bestSize = size; best = entry; }
    }
    return best;
  }

  /** Every renderable geometry record, largest first. */
  function findAllGeometry(doc) {
    const objects = doc.root.children.find((c) => c.name === 'Objects');
    if (!objects) return [];
    return objects.children
      .filter((entry) => (entry.name === 'Geometry' || entry.name === 'Model')
        && entry.children.some((c) => c.name === 'Vertices')
        && entry.children.some((c) => c.name === 'PolygonVertexIndex'))
      .sort((a, b) => (arrayLength(a.children.find((c) => c.name === 'Vertices')) || 0)
        < (arrayLength(b.children.find((c) => c.name === 'Vertices')) || 0) ? 1 : -1);
  }

  return {
    analyze, describeVersion, splitObjectName, properties, arrayLength, scalarValues,
    child, childAll, pathValue, findGeometry, findAllGeometry, FBX_TIME_UNIT,
    propertyTemplates, resolvedProperties, materialAppearance, drivesBaseColour,
    textureSlot, wrapModes, uvTransform,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = FbxAnalyze;
