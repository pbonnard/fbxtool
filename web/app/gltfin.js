/* Read glTF 2.0 — a .glb container or a .gltf document — into the record tree
 * every other reader produces, so the report, the viewer, the material list
 * and the exporter all work on it unchanged.
 *
 * The two formats disagree about almost everything, and the mapping is where
 * the work is:
 *
 *   glTF                              here
 *   ------------------------------    ------------------------------------
 *   one primitive, one material       one Geometry and one Model each
 *   indices into shared attributes    a polygon run, every third index negated
 *   normals and UVs per vertex        layer elements mapped ByVertice
 *   a node's matrix or its TRS        Lcl Translation / Rotation / Scaling
 *   metallic-roughness               DiffuseColor, SpecularColor, Metallic
 *   specular-glossiness              the same, read from the extension
 *   Y up, metres                      declared as such in GlobalSettings
 *
 * Buffers may be inside the .glb, spelled out in a data: URI, or in a .bin
 * file beside the document — which the caller supplies, the way an .mtl or a
 * texture is supplied.
 */
'use strict';

const FbxGltfIn = (function () {
  const CLASS_SEP = '\u0000\u0001';
  const MAGIC = 0x46546c67;                     // "glTF"

  const node = (name, props = [], children = []) => ({ name, props, children });
  const S = (value) => ({ code: 'S', typeName: 'string', value: String(value) });
  const I = (value) => ({ code: 'I', typeName: 'int32', value: value | 0 });
  const L = (value) => ({ code: 'L', typeName: 'int64', value });
  const D = (value) => ({ code: 'D', typeName: 'float64', value: Number(value) });

  function array(code, values) {
    const size = code === 'd' ? 8 : 4;
    return {
      code,
      typeName: `${code === 'd' ? 'float64' : 'int32'}[]`,
      array: { length: values.length, encoding: 0, byteLength: values.length * size, dataOffset: 0 },
      values,
      value: null,
    };
  }

  const p70 = (name, kind, ...values) =>
    node('P', [S(name), S(kind), S(''), S('A'), ...values]);

  /** Where a run of bytes next occurs, or -1. Searched without decoding. */
  function findBytes(bytes, pattern, from) {
    const last = bytes.length - pattern.length;
    for (let at = from; at <= last; at++) {
      let k = 0;
      while (k < pattern.length && bytes[at + k] === pattern[k]) k++;
      if (k === pattern.length) return at;
    }
    return -1;
  }

  const ASSET = [0x22, 0x61, 0x73, 0x73, 0x65, 0x74, 0x22];   // "asset"

  /**
   * A .glb starts with its magic; a .gltf is JSON, whitespace aside.
   *
   * Only a document that says what it is, so a stray JSON file is not claimed
   * — and the thing that says so is the `asset` block the specification
   * requires. It is looked for in the whole file rather than in a head: JSON
   * has no key order, and an exporter that sorts its keys writes `accessors`
   * first. Pretty-printed one number to a line, that array runs to 132 KB in a
   * Sketchfab export of an E-Type, which is a long way past any window worth
   * reading. The search is over the bytes, so a fifty-megabyte document is not
   * decoded into a string to answer a yes or no.
   */
  function looksLikeGltf(bytes) {
    if (!bytes || bytes.length < 12) return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 12));
    if (view.getUint32(0, true) === MAGIC) return true;
    // The opening brace is what keeps this cheap: every file the page opens is
    // offered here, and a binary FBX is turned away on its first byte rather
    // than scanned.
    let opens = false;
    for (let i = 0; i < Math.min(bytes.length, 64); i++) {
      const c = bytes[i];
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0xef
        || c === 0xbb || c === 0xbf) continue;
      opens = c === 0x7b;                        // "{"
      break;
    }
    if (!opens) return false;
    const decoder = new TextDecoder('utf-8');
    // `version` is a member of `asset`, so it follows the key it belongs to;
    // the window is wide enough for a `generator` and a `copyright` beside it.
    for (let at = findBytes(bytes, ASSET, 0); at >= 0;
      at = findBytes(bytes, ASSET, at + 1)) {
      const near = decoder.decode(bytes.subarray(at, Math.min(at + 4096, bytes.length)));
      if (/"version"\s*:\s*"2/.test(near)) return true;
    }
    return false;
  }

  /** Split a .glb into its JSON and its binary chunk. */
  function readContainer(bytes, warnings) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== MAGIC) {
      return { json: JSON.parse(new TextDecoder('utf-8').decode(bytes)), binary: null };
    }
    const version = view.getUint32(4, true);
    if (version !== 2) warnings.push(`glTF container version ${version}, not 2`);
    const total = view.getUint32(8, true);
    if (total !== bytes.length) {
      warnings.push(`the header says ${total} bytes, the file has ${bytes.length}`);
    }
    let json = null;
    let binary = null;
    let at = 12;
    while (at + 8 <= bytes.length) {
      const length = view.getUint32(at, true);
      const kind = view.getUint32(at + 4, true);
      const start = at + 8;
      const end = Math.min(start + length, bytes.length);
      if (kind === 0x4e4f534a) json = JSON.parse(new TextDecoder('utf-8').decode(bytes.subarray(start, end)));
      else if (kind === 0x004e4942) binary = bytes.subarray(start, end);
      at = start + length + ((4 - (length % 4)) % 4);
    }
    if (!json) throw new Error('this .glb has no JSON chunk');
    return { json, binary };
  }

  const BASE64 = /^data:[^;,]*;base64,/i;

  /** Decode a data: URI into bytes. */
  function fromDataUri(uri) {
    const comma = uri.indexOf(',');
    if (comma < 0) return null;
    if (BASE64.test(uri)) {
      const text = atob(uri.slice(comma + 1));
      const out = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
      return out;
    }
    return new TextEncoder().encode(decodeURIComponent(uri.slice(comma + 1)));
  }

  const baseName = (path) => String(path).split(/[\\/]/).pop().toLowerCase();

  /**
   * A URI as the name of a file.
   *
   * glTF names what sits beside it with a URI, which escapes anything a URI
   * cannot hold — a space becomes `%20`, and so does every byte of a name that
   * is not ASCII. The file on disk has no escapes in it, so a document written
   * by an exporter that escapes properly names an image nothing can match
   * until they are undone. A stray `%` that is not an escape is left alone
   * rather than throwing.
   */
  function fromUri(uri) {
    try {
      return decodeURIComponent(uri);
    } catch (error) {
      return uri;
    }
  }

  const COMPONENT = {
    5120: { array: Int8Array, size: 1 },
    5121: { array: Uint8Array, size: 1 },
    5122: { array: Int16Array, size: 2 },
    5123: { array: Uint16Array, size: 2 },
    5125: { array: Uint32Array, size: 4 },
    5126: { array: Float32Array, size: 4 },
  };
  const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
  /* What this reader does something with. Everything else a file may declare
   * is read past: an extension it merely uses is a refinement of what is there
   * anyway, and ignoring one leaves a model that draws. */
  const KNOWN_EXTENSIONS = new Set([
    'KHR_draco_mesh_compression', 'KHR_texture_basisu', 'KHR_materials_ior',
    'KHR_materials_specular', 'KHR_materials_transmission',
    'KHR_materials_emissive_strength', 'KHR_materials_pbrSpecularGlossiness',
    'KHR_texture_transform', 'KHR_materials_clearcoat',
  ]);

  const COMPONENT_NAMES = {
    5120: 'int8', 5121: 'uint8', 5122: 'int16',
    5123: 'uint16', 5125: 'uint32', 5126: 'float32',
  };

  /** How many values an accessor holds, without reading any of them. */
  function accessorLength(json, index) {
    const accessor = index === undefined ? null : (json.accessors || [])[index];
    if (!accessor) return 0;
    return (accessor.count || 0) * (COMPONENTS[accessor.type] || 0);
  }

  /** An accessor's values, de-interleaved into a plain array. */
  function readAccessor(json, buffers, index, warnings) {
    const accessor = json.accessors && json.accessors[index];
    if (!accessor) return null;
    const type = COMPONENT[accessor.componentType];
    const width = COMPONENTS[accessor.type];
    if (!type || !width) {
      warnings.push(`accessor ${index} has a component type this reader does not know`);
      return null;
    }
    // An accessor with neither a view nor a sparse override has nothing behind
    // it — which is how a compressed file describes what it took away. Reading
    // it as zeros would build a mesh with every vertex at the origin: present,
    // counted, and invisible.
    if (accessor.bufferView === undefined && !accessor.sparse) {
      warnings.push(`accessor ${index} has no data behind it`);
      return null;
    }
    const out = new Array(accessor.count * width).fill(0);
    const view = accessor.bufferView !== undefined
      ? json.bufferViews[accessor.bufferView] : null;
    if (view) {
      const bytes = buffers[view.buffer || 0];
      if (!bytes) {
        warnings.push('a buffer this file names was not supplied');
        return null;
      }
      const stride = view.byteStride || width * type.size;
      const base = (view.byteOffset || 0) + (accessor.byteOffset || 0);
      for (let i = 0; i < accessor.count; i++) {
        const at = base + i * stride;
        if (at + width * type.size > bytes.byteLength) break;
        const slice = new type.array(bytes.buffer, bytes.byteOffset + at, width);
        for (let k = 0; k < width; k++) out[i * width + k] = slice[k];
      }
    }
    // A sparse accessor overrides some of what the view holds.
    if (accessor.sparse) {
      const { count, indices, values } = accessor.sparse;
      const indexType = COMPONENT[indices.componentType];
      const indexView = json.bufferViews[indices.bufferView];
      const valueView = json.bufferViews[values.bufferView];
      const indexBytes = buffers[indexView.buffer || 0];
      const valueBytes = buffers[valueView.buffer || 0];
      if (indexType && indexBytes && valueBytes) {
        const at = new indexType.array(indexBytes.buffer,
          indexBytes.byteOffset + (indexView.byteOffset || 0) + (indices.byteOffset || 0), count);
        const to = new type.array(valueBytes.buffer,
          valueBytes.byteOffset + (valueView.byteOffset || 0) + (values.byteOffset || 0),
          count * width);
        for (let i = 0; i < count; i++) {
          for (let k = 0; k < width; k++) out[at[i] * width + k] = to[i * width + k];
        }
      }
    }
    return out;
  }

  /* ------------------------------------------------------------ transforms */

  /** Euler angles in degrees for R = Rz * Ry * Rx, which is FBX's XYZ order. */
  function eulerFromMatrix(m) {
    // Column-major, the upper-left 3x3 with any scale divided out first.
    const scale = [0, 1, 2].map((c) => Math.hypot(m[c * 4], m[c * 4 + 1], m[c * 4 + 2]) || 1);
    const r = [0, 1, 2].map((c) => [0, 1, 2].map((k) => m[c * 4 + k] / scale[c]));
    const sy = -r[0][2];
    const clamp = Math.min(1, Math.max(-1, sy));
    const y = Math.asin(clamp);
    let x;
    let z;
    if (Math.abs(clamp) < 0.999999) {
      x = Math.atan2(r[1][2], r[2][2]);
      z = Math.atan2(r[0][1], r[0][0]);
    } else {
      x = Math.atan2(-r[2][1], r[1][1]);
      z = 0;
    }
    const degrees = 180 / Math.PI;
    return { rotation: [x * degrees, y * degrees, z * degrees], scale };
  }

  /** A node's placement, however it was written. */
  function placementOf(gltfNode) {
    if (Array.isArray(gltfNode.matrix) && gltfNode.matrix.length === 16) {
      const m = gltfNode.matrix;
      const { rotation, scale } = eulerFromMatrix(m);
      return { translation: [m[12], m[13], m[14]], rotation, scale };
    }
    const t = gltfNode.translation || [0, 0, 0];
    const s = gltfNode.scale || [1, 1, 1];
    const q = gltfNode.rotation || [0, 0, 0, 1];
    // Quaternion to the same rotation matrix, then to Euler.
    const [x, y, z, w] = q;
    const m = [
      1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
      2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
      2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
      0, 0, 0, 1,
    ];
    return { translation: t, rotation: eulerFromMatrix(m).rotation, scale: s };
  }

  /**
   * A Draco-compressed primitive, decompressed into the same arrays the plain
   * path reads from accessors.
   *
   * The block holds the whole primitive — its triangles and every attribute —
   * so the accessors are only consulted for which unique id is which
   * attribute. What comes back is copied out of the module's memory before it
   * is handed anything else to do.
   */
  function decompress(json, buffers, draco, warnings) {
    const view = (json.bufferViews || [])[draco.bufferView];
    const bytes = view ? buffers[view.buffer || 0] : null;
    if (!view || !bytes) {
      warnings.push('a Draco block points at a buffer that was not supplied');
      return null;
    }
    const start = view.byteOffset || 0;
    const block = bytes.subarray(start, start + view.byteLength);

    const mark = FbxWasm.mark();
    try {
      const out = FbxWasm.decodeDraco(block);
      const take = (name, components) => {
        const id = (draco.attributes || {})[name];
        if (id === undefined) return null;
        const found = out.attributes.find((a) => a.uniqueId === id);
        if (!found) {
          warnings.push(`a Draco block has no ${name} where the file says it does`);
          return null;
        }
        if (components && found.components !== components) return null;
        return found.values.slice();          // out of the module's memory
      };
      return {
        positions: take('POSITION', 3),
        normals: take('NORMAL', 3),
        uvs: take('TEXCOORD_0', 2),
        indices: Array.from(out.indices),
        vertexCount: out.numPoints,
      };
    } catch (error) {
      warnings.push(`a Draco block would not decompress: ${error.message}`);
      return null;
    } finally {
      FbxWasm.release(mark);
    }
  }

  /* --------------------------------------------------------------- reading */

  /**
   * Parse a glTF document or container.
   *
   * `options.files` maps a lowercased basename to bytes, for the `.bin` and
   * images a `.gltf` refers to by name.
   */
  function parse(bytes, options = {}) {
    const warnings = [];
    const supplied = options.files || new Map();
    const { json, binary } = readContainer(bytes, warnings);
    if (!json.asset || !/^2\./.test(String(json.asset.version || ''))) {
      warnings.push(`glTF version ${json.asset && json.asset.version} — this reads 2.x`);
    }

    // Buffers: the container's own, a data: URI, or a file dropped alongside.
    const external = [];
    const buffers = (json.buffers || []).map((buffer, index) => {
      if (buffer.uri === undefined) return binary;
      if (/^data:/i.test(buffer.uri)) return fromDataUri(buffer.uri);
      const named = fromUri(buffer.uri);
      external.push(buffer.uri);
      const file = supplied.get(baseName(named));
      if (!file) {
        warnings.push(`buffer ${index} is in ${named}, which was not supplied`
          + ' — drop it in beside the model');
        return null;
      }
      return file;
    });

    const objects = [];
    const connections = [];
    let nextUid = 1000;
    const uid = () => ++nextUid;

    /**
     * How a map is placed on the surface, where the file moves it.
     *
     * `KHR_texture_transform` scales and shifts the coordinates a map is read
     * at, and a file that uses it means its UVs to be read no other way: this
     * TVR's body is one 2048 atlas its paint occupies a twentieth of, with
     * UVs running 0 to 20 across and -39 to -19 down and a scale of 0.05 to
     * bring them back. Ignored, the atlas tiles twenty times over every panel
     * and the car comes up in noise rather than in its livery — 2 materials
     * of its 40, and they are the body and the wing.
     *
     * The two spaces differ in which way V runs, and the transform has to be
     * restated in the one it will be read in rather than copied across. A
     * coordinate is flipped on the way in, so `v` here is `1 - v` there, and
     * a scale and offset applied the other way round come out as the same
     * scale with the offset measured from the far edge.
     *
     * A rotation has no such restatement — it would need a matrix where this
     * carries two pairs of numbers — so one is said to be lost rather than
     * quietly applied as if it were not there. Said by the caller and not
     * here: this answers the same map twice, once as it is written and once
     * as the material's maps are held against one another, and a warning
     * raised from inside it would arrive twice for the one texture.
     */
    function uvTransform(entry) {
      const stated = ((entry || {}).extensions || {}).KHR_texture_transform;
      if (!stated) return null;
      // The extension's own defaults for anything it leaves out, so a
      // half-written transform moves the map rather than collapsing it into
      // its first texel.
      const at = (values, index, fallback) => {
        const value = Array.isArray(values) ? Number(values[index]) : NaN;
        return Number.isFinite(value) ? value : fallback;
      };
      const sx = at(stated.scale, 0, 1);
      const sy = at(stated.scale, 1, 1);
      const ox = at(stated.offset, 0, 0);
      const oy = at(stated.offset, 1, 0);
      if (sx === 1 && sy === 1 && ox === 0 && oy === 0) return null;
      return { scale: [sx, sy], offset: [ox, 1 - oy - sy] };
    }

    /** One glTF texture as the Texture and Video pair an FBX file holds. */
    function emitTexture(entry, property, materialUid) {
      const textureIndex = entry && entry.index;
      const texture = textureIndex !== undefined && json.textures
        ? json.textures[textureIndex] : null;
      if (!texture) return;
      // A texture names its image directly, or through the extension that
      // says the image is a KTX2 rather than a PNG.
      const source = texture.source !== undefined ? texture.source
        : ((texture.extensions || {}).KHR_texture_basisu || {}).source;
      const image = source !== undefined && json.images ? json.images[source] : null;
      if (!image) return;

      const textureUid = uid();
      const videoUid = uid();
      // An image spelled out in the document itself has no file name.
      const filename = image.uri && !/^data:/i.test(image.uri) ? fromUri(image.uri) : '';
      const name = image.name || filename || `image${source}`;
      // FBX counts 0 for repeat and 1 for clamp; glTF writes the GL enums.
      // A sampler it leaves out repeats, which is glTF's own default.
      const sampler = (json.samplers || [])[texture.sampler];
      const wrap = (mode) => I(mode === 33071 ? 1 : 0);
      const placed = [
        p70('WrapModeU', 'enum', wrap(sampler && sampler.wrapS)),
        p70('WrapModeV', 'enum', wrap(sampler && sampler.wrapT)),
      ];
      const uv = uvTransform(entry);
      if (uv) {
        placed.push(p70('Scaling', 'Vector', D(uv.scale[0]), D(uv.scale[1]), D(1)));
        placed.push(p70('Translation', 'Vector',
          D(uv.offset[0]), D(uv.offset[1]), D(0)));
      }
      /* And a rotation said to be lost, here, where a texture is written
       * once — whether or not anything else moved. A transform that only
       * turns the map round leaves the scale and the offset at the identity,
       * so it is carried as nothing at all, and a livery read back lying on
       * its side with the file saying nothing is worse than one lying on its
       * side with the file saying so. */
      if (((entry.extensions || {}).KHR_texture_transform || {}).rotation) {
        warnings.push('a texture is placed with a rotation, which this reader'
          + ' does not turn round — its scale and offset are read');
      }
      objects.push(node('Texture', [L(textureUid), S(`${name}${CLASS_SEP}Texture`), S('')], [
        node('Type', [S('TextureVideoClip')]),
        node('Version', [I(202)]),
        node('FileName', [S(filename)]),
        node('RelativeFilename', [S(filename)]),
        node('Properties70', [], placed),
      ]));
      const video = [
        node('Type', [S('Clip')]),
        node('FileName', [S(filename)]),
        node('RelativeFilename', [S(filename)]),
      ];
      // An image inside the container travels with it, as embedded content.
      let content = null;
      if (image.bufferView !== undefined && json.bufferViews) {
        const view = json.bufferViews[image.bufferView];
        const bytesFor = buffers[view.buffer || 0];
        if (bytesFor) {
          content = bytesFor.subarray(view.byteOffset || 0,
            (view.byteOffset || 0) + view.byteLength);
        }
      } else if (image.uri && /^data:/i.test(image.uri)) {
        content = fromDataUri(image.uri);
      }
      if (content && content.length) {
        video.push(node('Content', [{ code: 'R', typeName: 'raw', value: content }]));
      }
      objects.push(node('Video', [L(videoUid), S(`${name}${CLASS_SEP}Video`), S('Clip')], video));
      connections.push(node('C', [S('OP'), L(textureUid), L(materialUid), S(property)]));
      connections.push(node('C', [S('OO'), L(videoUid), L(textureUid)]));
    }

    /* ---- materials */
    const materialUids = (json.materials || []).map((material, index) => {
      const id = uid();
      const extensions = material.extensions || {};
      const pbr = material.pbrMetallicRoughness || {};
      // The spec's own defaults, which are what a file leaving a factor out
      // is asking for: a white base, fully metallic, fully rough.
      const base = pbr.baseColorFactor || [1, 1, 1, 1];
      let metallic = pbr.metallicFactor === undefined ? 1 : pbr.metallicFactor;
      let roughness = pbr.roughnessFactor === undefined ? 1 : pbr.roughnessFactor;
      /* That default is the spec's own, but it is chosen for a surface that
       * never said — and a blended one that states no metalness of its own
       * either is far more often glass left at the default than a metal
       * meant to be seen through. Read as stated, glass like that comes
       * back a mirror behind this reader's own reflectance-boosted opacity,
       * where the metal a factor actually asks for would already look
       * right. A file that means the metal states one, or a texture; one
       * that states neither is read toward the dielectric it more likely
       * is, and it's worth a warning since the file itself doesn't record
       * which one was meant. */
      if (pbr.metallicFactor === undefined && pbr.metallicRoughnessTexture === undefined
        && material.alphaMode === 'BLEND') {
        metallic = 0;
        warnings.push(`material ${material.name || index} is blended and states no metalness `
          + 'of its own — read as a dielectric rather than the spec\'s default metal, since a '
          + 'blended surface asking for neither a factor nor a texture is far more often glass');
      }
      // A dielectric reflects 4% at normal incidence, which is an index of
      // refraction of 1.5. KHR_materials_ior states another, and the same
      // formula turns it back into a reflectance.
      const ior = (extensions.KHR_materials_ior || {}).ior;
      const dielectric = typeof ior === 'number' && ior > 0
        ? ((ior - 1) / (ior + 1)) ** 2 : 0.04;
      // Metal takes its reflectance from the base colour, a dielectric that
      // 4% — unless KHR_materials_specular says otherwise, which is the one
      // place metallic-roughness glTF records a reflectance of its own.
      const extension = extensions.KHR_materials_specular || {};
      const tint = extension.specularColorFactor || [1, 1, 1];
      const strength = extension.specularFactor === undefined ? 1 : extension.specularFactor;
      let specular = [0, 1, 2].map((k) =>
        dielectric * tint[k] * strength * (1 - metallic) + base[k] * metallic);
      let diffuse = [0, 1, 2].map((k) => base[k] * (1 - metallic));

      /* An older exporter writes specular-glossiness instead, and then the
       * metallic-roughness block beside it is a stand-in the extension is
       * meant to override. Its three values are the surface itself: a diffuse
       * colour, a reflectance and a glossiness, which is roughness the other
       * way round. */
      const sg = extensions.KHR_materials_pbrSpecularGlossiness;
      if (sg) {
        const tinted = sg.diffuseFactor || [1, 1, 1, 1];
        diffuse = [0, 1, 2].map((k) => tinted[k]);
        specular = (sg.specularFactor || [1, 1, 1]).slice(0, 3);
        roughness = 1 - (sg.glossinessFactor === undefined ? 1 : sg.glossinessFactor);
        metallic = 0;
        if (tinted[3] !== undefined) base[3] = tinted[3];
      }

      /* Glass is written as transmission over an opaque material, and the two
       * are not the same statement: an alpha says how much of the surface is
       * there at all, a transmission how much of the light goes through the
       * part that is. Folded into one number here, both are lost — a Honda
       * Civic's windscreen states a quarter alpha and full transmission and
       * came back stating neither, so it went out again as a sheet at alpha
       * nought, invisible, with nothing left to say why. They are carried
       * apart and put together only where something has to be drawn. */
      const through = (extensions.KHR_materials_transmission || {}).transmissionFactor;
      const transmission = typeof through === 'number'
        ? Math.min(Math.max(through, 0), 1) : 0;
      /* The factor itself, not what it does under whichever mode the file
       * declared. glTF has OPAQUE and MASK ignore it at render time, but
       * ignoring it here as well would mean a file that states one and
       * declares OPAQUE — the two disagreeing, which is the file's business
       * and not this reader's to referee — reads back as though it never
       * stated an alpha at all. */
      const opacity = typeof base[3] === 'number' ? base[3] : 1;

      // What the surface gives off on its own, and how the file asked to be
      // blended. Neither is edited here; both are lost if they are not read.
      const glow = material.emissiveFactor || [0, 0, 0];
      const glowStrength = (extensions.KHR_materials_emissive_strength || {}).emissiveStrength;
      const emissive = [0, 1, 2].map((k) =>
        (glow[k] || 0) * (typeof glowStrength === 'number' ? glowStrength : 1));

      /* The clear coat over the paint, where the file states one.
       *
       * A car's body is two surfaces and not one: a coloured base with a
       * sharp clear mirror laid over it, and read as the base alone it comes
       * out as flat plastic. glTF states it in an extension, an FBX in the
       * `Coat` properties a Physical Material carries, and the reader beyond
       * this takes it from those — so it is written in their spelling rather
       * than kept in the extension's.
       *
       * The roughness goes back to an exponent the same way every other
       * roughness here does, so the one reading serves both. */
      const clearcoat = extensions.KHR_materials_clearcoat || {};
      const coat = typeof clearcoat.clearcoatFactor === 'number'
        ? Math.min(Math.max(clearcoat.clearcoatFactor, 0), 1) : 0;
      const coatRoughness = typeof clearcoat.clearcoatRoughnessFactor === 'number'
        ? Math.min(Math.max(clearcoat.clearcoatRoughnessFactor, 0), 1) : 0;

      const props = [
        p70('DiffuseColor', 'Color', ...diffuse.map(D)),
        /* And that the factors above are read through the pictures rather
         * than replaced by them, which is what glTF means: base colour is
         * `baseColorFactor` times `baseColorTexture`, said in as many words.
         * Most files state a factor of one and nothing turns on it — but a car
         * exported wearing a skin states the paint there, and read the other
         * way round it comes back the grey it was unpainted. */
        p70('TintsTexture', 'Bool', I(1)),
        p70('SpecularColor', 'Color', ...specular.map(D)),
        // Roughness back to the exponent an FBX material carries.
        p70('ShininessExponent', 'Number',
          D(2 / Math.max(roughness ** 4, 1e-6) - 2)),
        p70('Metallic', 'Number', D(metallic)),
        p70('Opacity', 'Number', D(opacity)),
        p70('EmissiveColor', 'Color', ...emissive.map(D)),
        p70('EmissiveFactor', 'Number', D(1)),
        p70('AlphaMode', 'KString', S(material.alphaMode || 'OPAQUE')),
      ];
      if (material.alphaCutoff !== undefined) {
        props.push(p70('AlphaCutoff', 'Number', D(material.alphaCutoff)));
      }
      if (transmission > 0) props.push(p70('Transmission', 'Number', D(transmission)));
      if (coat > 0) {
        /* With the index of refraction the coat is defined at beside it. The
         * extension states how much coat there is and fixes what it reflects
         * at the 4% of a clear lacquer; the reading beyond this multiplies the
         * two, and a coat written without the second comes back a mirror —
         * this TVR's paint states a full coat, and read that way the car is
         * chrome with a livery somewhere under it. */
        props.push(p70('CoatColor', 'Color', D(coat), D(coat), D(coat)));
        props.push(p70('CoatIor', 'Number', D(1.5)));
        props.push(p70('CoatShininess', 'Number',
          D(2 / Math.max(coatRoughness ** 4, 1e-6) - 2)));
      }
      /* And whatever the writer put under `extras`, which is where a material
       * richer than glTF describes keeps the rest of itself.
       *
       * This tool writes it there and reads it back here, so a car goes out
       * and comes in as the same surface rather than as a PBR approximation
       * of one. `stated` is what its own file said, under the names it said
       * them with, and everything derived from those is derived again by the
       * same code that read them the first time — so nothing has to be
       * carried twice or kept in step.
       */
      const extras = material.extras || {};
      if (typeof extras.shader === 'string' && extras.shader) {
        props.push(p70('ShaderName', 'KString', S(extras.shader)));
      }
      /* The reflectance the file stated, over the one `KHR_materials_specular`
       * carries. That extension is held at the 4% a dielectric has, which is
       * what the pipelines want and not what the material said. */
      if (Array.isArray(extras.reflectance) && extras.reflectance.length === 3
        && extras.reflectance.every((c) => typeof c === 'number')) {
        for (const entry of props) {
          if (entry.props[0].value !== 'SpecularColor') continue;
          for (let k = 0; k < 3; k++) entry.props[4 + k] = D(extras.reflectance[k]);
        }
      }
      for (const [key, value] of Object.entries(extras.stated || {})) {
        if (typeof value === 'number') props.push(p70(key, 'Number', D(value)));
        else if (typeof value === 'boolean') props.push(p70(key, 'Bool', I(value ? 1 : 0)));
        else if (Array.isArray(value) && value.length === 3
          && value.every((c) => typeof c === 'number')) {
          props.push(p70(key, 'Color', ...value.map(D)));
        }
      }
      objects.push(node('Material',
        [L(id), S(`${material.name || `material${index}`}${CLASS_SEP}Material`), S('')], [
          node('Version', [I(102)]),
          node('ShadingModel', [S('phong')]),
          node('Properties70', [], props),
        ]));

      /* Every map this material wears, under the FBX property name for the
       * slot it fills. Only the base colour is drawn — the rest are read so
       * that an export can put them back where it found them, which is the
       * difference between re-exporting a car and stripping it. */
      const maps = [
        [(sg && sg.diffuseTexture) || pbr.baseColorTexture, 'DiffuseColor'],
        [material.normalTexture, 'NormalMap'],
        [material.occlusionTexture, 'AmbientOcclusion'],
        [material.emissiveTexture, 'EmissiveColor'],
        [pbr.metallicRoughnessTexture, 'MetallicRoughness'],
        // The grain's own relief, which glTF has no slot of its own for and
        // which the writer names from `extras`.
        [(material.extras || {}).detailNormalTexture, 'detailNormal'],
      ];
      for (const [entry, property] of maps) {
        emitTexture(entry, property, id);
      }
      /* And whether they agree about where they sit.
       *
       * glTF states a placement per map, and what is drawn from here on is one
       * per material: a surface has one set of coordinates, and the map and
       * the relief that goes with it have to land on the same texels. Every
       * writer that states a placement states the same one across a material's
       * maps — it is the material's own packing, not the map's — so this is
       * said rather than worked around, and the base colour's is the one that
       * stands.
       *
       * A map that states no placement states the identity, and is counted as
       * such rather than passed over: a base colour left where it was beside
       * a normal map scaled to a twentieth is exactly this disagreement, and
       * it is the worse way round of it — the base colour's is the placement
       * that stands, so it is the relief that ends up tiled across the panel.
       * Only a map the material does not wear at all is left out. */
      const placements = maps.filter(([entry]) => entry).map(([entry]) => {
        const uv = uvTransform(entry);
        return uv ? uv.scale.concat(uv.offset).join() : 'identity';
      });
      if (new Set(placements).size > 1) {
        warnings.push(`material ${index} places its maps on their pictures`
          + ' differently from one another — the placement its base colour'
          + ' states is the one drawn');
      }
      return id;
    });

    /* ---- meshes: one Geometry and one Model per primitive */
    let triangleless = 0;
    let draconic = 0;
    let compressed = 0;
    const meshParts = (json.meshes || []).map((mesh, meshIndex) =>
      (mesh.primitives || []).map((primitive, primitiveIndex) => {
        const mode = primitive.mode === undefined ? 4 : primitive.mode;
        if (mode !== 4 && mode !== 1) {
          warnings.push(`mesh ${meshIndex} uses drawing mode ${mode}, which this reader `
            + 'does not turn into polygons');
          return null;
        }
        // Draco replaces the vertex streams with a compressed block of its
        // own: the accessors it leaves behind describe a mesh that is not
        // there, so everything comes out of the block instead.
        const draco = (primitive.extensions || {}).KHR_draco_mesh_compression;
        if (draco) draconic++;
        const decoded = draco ? decompress(json, buffers, draco, warnings) : null;
        if (draco && !decoded) {
          compressed++;
          return null;
        }

        const positions = decoded ? decoded.positions
          : readAccessor(json, buffers, primitive.attributes.POSITION, warnings);
        if (!positions || !positions.length) return null;

        const vertexCount = positions.length / 3;
        let indices = decoded ? decoded.indices
          : (primitive.indices !== undefined
            ? readAccessor(json, buffers, primitive.indices, warnings) : null);
        if (!indices) {
          indices = new Array(vertexCount);
          for (let i = 0; i < vertexCount; i++) indices[i] = i;
        }
        // A run, as FBX stores it: the last of each face's corners — or, for
        // a line list, the second point of each segment — is its complement,
        // which is how a reader tells one run from the next without a count
        // beside it.
        const runLength = mode === 1 ? 2 : 3;
        if (indices.length < runLength) {
          triangleless++;
          return null;
        }
        const runs = new Array(indices.length);
        for (let i = 0; i + runLength - 1 < indices.length; i += runLength) {
          for (let j = 0; j < runLength - 1; j++) runs[i + j] = indices[i + j];
          runs[i + runLength - 1] = ~indices[i + runLength - 1];
        }

        if (mode === 1) {
          // LINES has no faces to shade, so there is nothing here beyond the
          // points themselves: no normals, no UVs, no material layer.
          const label = mesh.name || `mesh${meshIndex}`;
          const suffix = (mesh.primitives || []).length > 1 ? `/${primitiveIndex}` : '';
          const geometryUid = uid();
          objects.push(node('Geometry',
            [L(geometryUid), S(`${label}${suffix}${CLASS_SEP}Geometry`), S('Line')], [
              node('Vertices', [array('d', positions)]),
              node('PointsIndex', [array('i', runs)]),
              node('GeometryVersion', [I(124)]),
            ]));
          return { geometryUid, material: primitive.material, label: label + suffix };
        }

        const geometry = [
          node('Vertices', [array('d', positions)]),
          node('PolygonVertexIndex', [array('i', runs)]),
          node('GeometryVersion', [I(124)]),
        ];
        const normals = decoded ? decoded.normals
          : (primitive.attributes.NORMAL !== undefined
            ? readAccessor(json, buffers, primitive.attributes.NORMAL, warnings) : null);
        if (normals && normals.length === positions.length) {
          geometry.push(node('LayerElementNormal', [I(0)], [
            node('Version', [I(101)]),
            node('MappingInformationType', [S('ByVertice')]),
            node('ReferenceInformationType', [S('Direct')]),
            node('Normals', [array('d', normals)]),
          ]));
        }
        const uvs = decoded ? decoded.uvs
          : (primitive.attributes.TEXCOORD_0 !== undefined
            ? readAccessor(json, buffers, primitive.attributes.TEXCOORD_0, warnings) : null);
        if (uvs && uvs.length === vertexCount * 2) {
          // glTF measures V downwards from the top; FBX upwards.
          const flipped = new Array(uvs.length);
          for (let i = 0; i < uvs.length; i += 2) {
            flipped[i] = uvs[i];
            flipped[i + 1] = 1 - uvs[i + 1];
          }
          geometry.push(node('LayerElementUV', [I(0)], [
            node('Version', [I(101)]),
            node('Name', [S('map1')]),
            node('MappingInformationType', [S('ByVertice')]),
            node('ReferenceInformationType', [S('Direct')]),
            node('UV', [array('d', flipped)]),
          ]));
        }
        geometry.push(node('LayerElementMaterial', [I(0)], [
          node('Version', [I(101)]),
          node('MappingInformationType', [S('AllSame')]),
          node('ReferenceInformationType', [S('IndexToDirect')]),
          node('Materials', [array('i', [0])]),
        ]));
        geometry.push(node('Layer', [I(0)], [node('Version', [I(100)])]));

        const label = mesh.name || `mesh${meshIndex}`;
        const suffix = (mesh.primitives || []).length > 1 ? `/${primitiveIndex}` : '';
        const geometryUid = uid();
        objects.push(node('Geometry',
          [L(geometryUid), S(`${label}${suffix}${CLASS_SEP}Geometry`), S('Mesh')], geometry));
        return { geometryUid, material: primitive.material, label: label + suffix };
      }).filter(Boolean));

    /* ---- nodes: the hierarchy, and where each mesh sits in it */
    const nodeUids = (json.nodes || []).map(() => uid());
    (json.nodes || []).forEach((gltfNode, index) => {
      const id = nodeUids[index];
      const { translation, rotation, scale } = placementOf(gltfNode);
      const props = [
        p70('Lcl Translation', 'Lcl Translation', ...translation.map(D)),
        p70('Lcl Rotation', 'Lcl Rotation', ...rotation.map(D)),
        p70('Lcl Scaling', 'Lcl Scaling', ...scale.map(D)),
      ];
      const parts = gltfNode.mesh !== undefined ? (meshParts[gltfNode.mesh] || []) : [];
      objects.push(node('Model',
        [L(id), S(`${gltfNode.name || `node${index}`}${CLASS_SEP}Model`),
          S(parts.length ? 'Mesh' : 'Null')], [
          node('Version', [I(232)]),
          node('Properties70', [], props),
        ]));

      // A node with several primitives becomes one model per primitive, each
      // hanging off it, so every one keeps its own material.
      parts.forEach((part, at) => {
        let owner = id;
        if (parts.length > 1) {
          owner = uid();
          objects.push(node('Model',
            [L(owner), S(`${part.label}${CLASS_SEP}Model`), S('Mesh')], [
              node('Version', [I(232)]),
              node('Properties70', [], []),
            ]));
          connections.push(node('C', [S('OO'), L(owner), L(id)]));
        }
        connections.push(node('C', [S('OO'), L(part.geometryUid), L(owner)]));
        if (part.material !== undefined && materialUids[part.material] !== undefined) {
          connections.push(node('C', [S('OO'), L(materialUids[part.material]), L(owner)]));
        }
        if (at > 0 && parts.length === 1) warnings.push('a node names more than one mesh');
      });
    });

    (json.nodes || []).forEach((gltfNode, index) => {
      for (const child of gltfNode.children || []) {
        if (nodeUids[child] !== undefined) {
          connections.push(node('C', [S('OO'), L(nodeUids[child]), L(nodeUids[index])]));
        }
      }
    });
    // Whatever the scene lists at the top level hangs off the root.
    const scene = json.scenes && json.scenes[json.scene === undefined ? 0 : json.scene];
    for (const root of (scene && scene.nodes) || []) {
      if (nodeUids[root] !== undefined) {
        connections.push(node('C', [S('OO'), L(nodeUids[root]), L(0)]));
      }
    }
    /* Off the accessors, so it counts what the file says it holds — including
     * the primitives whose geometry never made it through. */
    const triangles = (json.meshes || []).reduce((sum, mesh) =>
      sum + (mesh.primitives || []).reduce((count, primitive) => count + Math.floor(
        (primitive.indices !== undefined
          ? accessorLength(json, primitive.indices)
          : Math.floor(accessorLength(json, (primitive.attributes || {}).POSITION) / 3)
        ) / 3), 0), 0);

    if (triangleless) warnings.push(`${triangleless} primitive(s) held too few indices to draw`);
    if (compressed) {
      warnings.push(`${compressed} mesh part(s) are compressed with Draco and `
        + 'would not decompress, so their geometry is missing');
    }
    /* An extension a file *requires* is one it cannot be read without. Only
     * the ones this reader does not know are worth saying so about: a Draco
     * block or a KTX2 image is decompressed here, so demanding them is not a
     * problem — it is a description of the file, which the report already
     * gives under Extensions required. */
    const unknown = (json.extensionsRequired || []).filter((name) => !KNOWN_EXTENSIONS.has(name));
    if (unknown.length) {
      warnings.push('this file requires extensions this reader does not know: '
        + unknown.join(', '));
    }

    /* ---- the document */
    const generator = (json.asset && json.asset.generator) || 'glTF 2.0';
    const root = { name: '', props: [], children: [] };
    root.children.push(node('FBXHeaderExtension', [], [
      node('FBXVersion', [I(7400)]),
      node('Creator', [S(generator)]),
    ]));
    root.children.push(node('Creator', [S(generator)]));
    root.children.push(node('GlobalSettings', [], [
      node('Version', [I(1000)]),
      node('Properties70', [], [
        // glTF is Y up, right handed, in metres.
        node('P', [S('UpAxis'), S('int'), S('Integer'), S(''), I(1)]),
        node('P', [S('UpAxisSign'), S('int'), S('Integer'), S(''), I(1)]),
        node('P', [S('FrontAxis'), S('int'), S('Integer'), S(''), I(2)]),
        node('P', [S('FrontAxisSign'), S('int'), S('Integer'), S(''), I(1)]),
        node('P', [S('CoordAxis'), S('int'), S('Integer'), S(''), I(0)]),
        node('P', [S('CoordAxisSign'), S('int'), S('Integer'), S(''), I(1)]),
        node('P', [S('UnitScaleFactor'), S('double'), S('Number'), S(''), D(100)]),
      ]),
    ]));

    const counts = new Map();
    for (const entry of objects) counts.set(entry.name, (counts.get(entry.name) || 0) + 1);
    root.children.push(node('Definitions', [], [
      node('Version', [I(100)]),
      node('Count', [I(objects.length)]),
      ...[...counts].map(([name, count]) =>
        node('ObjectType', [S(name)], [node('Count', [I(count)])])),
    ]));
    root.children.push(node('Objects', [], objects));
    root.children.push(node('Connections', [], connections));

    return {
      root,
      format: 'gltf',
      encoding: binary ? 'binary' : 'text',
      version: null,
      versionSource: null,
      wideOffsets: false,
      hasFooter: false,
      footerVersion: null,
      warnings,
      extra: {
        generator,
        gltfVersion: (json.asset && json.asset.version) || '',
        copyright: (json.asset && json.asset.copyright) || '',
        meshes: (json.meshes || []).length,
        /* Counted off the document rather than off what was built, so a
         * primitive this reader turned away is still in the total. */
        primitives: (json.meshes || []).reduce(
          (sum, mesh) => sum + (mesh.primitives || []).length, 0),
        triangles,
        dracoPrimitives: draconic,
        dracoUnread: compressed,
        nodes: (json.nodes || []).length,
        materials: (json.materials || []).length,
        images: (json.images || []).length,
        buffers: (json.buffers || []).length,
        bufferViews: (json.bufferViews || []).length,
        accessors: (json.accessors || []).length,
        animations: (json.animations || []).length,
        skins: (json.skins || []).length,
        cameras: (json.cameras || []).length,
        extensions: json.extensionsUsed || [],
        extensionsRequired: json.extensionsRequired || [],
        externalBuffers: external,
        componentTypes: [...new Set((json.accessors || []).map(
          (a) => COMPONENT_NAMES[a.componentType] || String(a.componentType)))].sort(),
      },
    };
  }

  return { looksLikeGltf, parse, eulerFromMatrix, placementOf, readContainer };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = FbxGltfIn;
