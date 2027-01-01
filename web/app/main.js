/* UI wiring: file input, drag and drop, geometry selection and viewport
 * controls.
 */
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);

  const dom = {
    drop: $('drop'),
    fileInput: $('file-input'),
    folderInput: $('folder-input'),
    picker: $('picker'),
    pickerFolder: $('picker-folder'),
    panel: $('panel'),
    status: $('status'),
    canvas: $('viewport'),
    meshInfo: $('mesh-info'),
    geometrySelect: $('geometry-select'),
    skinSelect: $('skin-select'),
    animSelect: $('anim-select'),
    animControls: $('anim-controls'),
    animSlider: $('anim-slider'),
    animPlay: $('anim-play'),
    modeSelect: $('mode-select'),
    envSelect: $('env-select'),
    subdivSelect: $('subdiv-select'),
    upSelect: $('up-select'),
    flipButtons: [$('flip-x'), $('flip-y'), $('flip-z')],
    turnButton: $('turn-button'),
    explodeSlider: $('explode-slider'),
    partInfo: $('part-info'),
    partName: $('part-name'),
    partMaterial: $('part-material'),
    partDetail: $('part-detail'),
    partSplit: $('part-split'),
    partSplitMaterial: $('part-split-material'),
    partSplitPanels: $('part-split-panels'),
    splitPanels: $('split-panels'),
    groupParts: $('group-parts'),
    partGroup: $('part-group'),
    partMerge: $('part-merge'),
    partDelete: $('part-delete'),
    viewToggle: $('view-toggle'),
    viewTools: $('view-tools'),
    undo: $('undo'),
    redo: $('redo'),
    restoreAll: $('restore-all'),
    spinToggle: $('spin-toggle'),
    groundToggle: $('ground-toggle'),
    lightsToggle: $('lights-toggle'),
    lightsLabel: $('lights-label'),
    shadersToggle: $('shaders-toggle'),
    shadersLabel: $('shaders-label'),
    textureToggle: $('texture-toggle'),
    resetView: $('reset-view'),
    exportGltf: $('export-gltf'),
    exportFormat: $('export-format'),
    exportMenu: $('export-menu'),
    exportShadersRow: $('export-shaders-row'),
    exportShadersToggle: $('export-shaders-toggle'),
    exportMenuWarnings: $('export-menu-warnings'),
    exportCancel: $('export-cancel'),
    exportConfirm: $('export-confirm'),
    tabs: document.querySelectorAll('.tab'),
    tree: $('tree'),
    stage: $('stage'),
    materials: $('materials'),
    materialsStatus: $('materials-status'),
    materialsSave: $('materials-save'),
    materialsClear: $('materials-clear'),
  };

  let viewer = null;
  let currentDoc = null;
  let currentAnalysis = null;
  let currentGeometry = null;
  let lastSceneFile = null;
  let sceneParts = [];
  /** Bumped once a file is fully read, reported and drawn. */
  let loadCount = 0;
  /** How many rounds of Catmull-Clark to put the mesh through, 0 for none. */
  let subdivisionLevel = 0;
  /** Parts that would not fit through it, counted for the one build. */
  let unsmoothedParts = 0;
  /** What the file asked for, where that was more than was drawn unasked. */
  let heldBackSmoothing = 0;
  /** Whether the shading mode on screen is the user's choice or ours. */
  let modeChosen = false;
  /** The same, for the up axis — remembered per file, so reopening a model
   *  that the viewer reads wrongly does not need correcting twice. */
  let upAxisChosen = false;
  /** An assignment dropped before there was a model to put it on, or with the
   *  model it belongs to: either way it is applied once the model is loaded. */
  let pendingAssignment = null;
  /* A second file, read for its materials, waiting for the scene it dresses. */
  let pendingDonor = null;
  /* What a drop of several formats was found to hold, for the record. */
  let lastSurvey = null;
  /** Image files the user supplied, keyed by lowercased basename. */
  const suppliedImages = new Map();
  /** Skin folders the user supplied, keyed by the folder's own name. */
  const suppliedSkins = new Map();

  /** The `.ksanim` files the user supplied, keyed by their own name. */
  const suppliedClips = new Map();
  /** Every clip worth offering for the car that is open. */
  let clipsOffered = [];
  /** The clip that is on, with its keys decoded, or null for none. */
  let clipWorn = null;
  /** How far through it, 0 to 1 — a position and not a time, which is how the
   *  game drives one: how far the wheel is turned, how far the door is open. */
  let clipPosition = 0;
  /** The scene's frames and where each part stood before any clip went on,
   *  settled once per car because none of it changes while one plays. */
  let clipBase = null;
  /** The handle of the loop stepping the position along, when it is running. */
  let clipPlaying = 0;
  /** The one that is on, read and held against the car it is for. */
  let wearing = null;
  /** Every skin worth offering for the car that is open. */
  let skinsOffered = [];
  /** What the car's own extension config calls its paint, for skins that
   *  do not say — read from beside the car rather than from inside the game. */
  let carPaintNames = [];
  /** What its `[SHADER_REPLACEMENT_*]` sections restate about its materials,
   *  which is put in place as the model is read. */
  let carShaders = new Map();
  /** And every ini beside the car, kept as it was read. Some of what they say
   *  is stated per skin, so it cannot be settled once for the whole car. */
  let carConfigs = [];
  //: Mesh name -> the colour of the lens it is, out of the car's lighting
  //: config. `SURFACE` there names a mesh and not a material, and on a
  //: Renault 5 the two do not line up.
  let lensColours = new Map();
  /** What the same config says lights up when the car's lights are on, and
   *  the lamps it carries as lights rather than as surfaces. */
  let carLamps = new Map();
  let carLightSources = [];
  /** Material libraries the user supplied, keyed by lowercased basename. */
  const suppliedMaterials = new Map();
  /* What a BeamNG car keeps beside its model: `main.materials.json` and the
   * `skin.materials.json` for its liveries, which is where a `.dae` puts what
   * its surfaces actually are. Kept like a `.mtl`, and read the same way —
   * with the model, before it, or dropped in afterwards. */
  const suppliedDressing = new Map();
  /** Binary payloads a .gltf points at, keyed the same way. */
  const suppliedBuffers = new Map();
  let missingTextures = [];
  /** Named, supplied, and still not an image this can draw. */
  let unreadableTextures = [];
  /** Named, supplied, decoded — and carrying nothing, so dropped. */
  let blankTextures = [];
  /** The palette on screen, its materials grouped, and the user's edits. */
  let currentPalette = [];
  let materialGroups = [];
  /** The list the material rows on screen were drawn from. */
  let renderedGroups = null;
  /** Triangles per palette slot, counted once per mesh: grouping the list
   *  again after a rename must not walk half a million triangles to do it. */
  let slotTriangles = [];
  let materialOverrides = {};
  /** The mesh on screen, kept for the glTF export. */
  let currentMesh = null;
  /** The parts of what is on screen, and which one the mouse picked. */
  let partTable = [];
  let selectedPart = -1;
  // Every part picked out, the one the readout describes last. A single-part
  // edit acts on that one; a merge acts on all of them.
  let selectedParts = [];
  /* What a part with no name of its own is shown as. It is a stand-in and not
   * a name, so the field offers it as a placeholder rather than as a word that
   * would have to be deleted before anything could be typed. */
  const UNNAMED = '<unnamed>';
  // What the last export wrote under a name given here, as `was → is now`.
  let renamedNodes = [];
  /** The pieces the last build produced, one per part, holes and all: an edit
   *  regroups what is already built rather than building it again. */
  let builtPieces = null;
  /** What the scene is made of after the edits, or null for the file as read,
   *  and the way back — every edit pushes what it replaced. */
  let segments = null;
  let baseSegments = null;
  const history = { past: [], future: [] };
  //: How many edits can be taken back. The oldest is let go past that, and the
  //: way back from further on is Restore all.
  const UNDO_LEVELS = 5;
  /** Materials added to the file's own, and how many of them the scene is
   *  currently using: undo hides the last one rather than renumbering the
   *  palette underneath the parts that were assigned earlier slots. */
  let extraMaterials = [];
  let extraCount = 0;
  /** How many of them the file arrived with, so that a material restored from
   *  a saved assignment reads as part of the scene and not as an edit to it. */
  let baseExtras = 0;
  /** Which part wears which material, as a saved assignment records it:
   *  the model's key against the name the material is filed under. */
  let partAssignments = {};
  /** Segments are told apart by identity, which the glTF export needs to keep
   *  instancing: two parts cut from one geometry share a mesh only while
   *  neither has been edited. */
  let segmentSerial = 0;
  let lastExport = null;
  /** The empty state of each panel, as the page was served. */
  const placeholders = {
    report: dom.panel.innerHTML,
    records: dom.tree.innerHTML,
    materials: dom.materials.innerHTML,
  };

  function setStatus(text, kind = '') {
    dom.status.textContent = text || '';
    dom.status.title = text || ''; // the header may not have room for all of it
    dom.status.className = `status ${kind}`;
  }

  /* --------------------------------------------------------------- loading */

  /* -------------------------------------------------------- dropped folders
   *
   * A model downloaded as a folder keeps its images in a subfolder beside it —
   * a Sketchfab glTF has `textures/`, and the document names them by relative
   * path. `dataTransfer.files` does not go into a folder, so dropping the
   * folder used to hand over the document and nothing else: the model arrived
   * with none of its images, and every material fell back to whatever it
   * states on its own. On a car that is a set of white chrome tyres, because
   * glTF's default for a metalness a file leaves out is 1 and the map that
   * qualifies it was in the folder that did not come.
   */

  //: Enough for any model's texture folder, and a stop on a whole disk.
  const DROP_LIMIT = 512;
  const DROP_DEPTH = 8;

  //: What this reads, for telling the model in a folder from what is beside it.
  const MODEL_NAMES = /\.(fbx|obj|dae|gltf|glb|blend|max|kn5)$/i;

  /** The filesystem entries of a drop, taken before the transfer empties.
   *
   * Chromium hands a folder drop over through `webkitGetAsEntry`, which
   * answers synchronously; Firefox has no such method and offers
   * `getAsFileSystemHandle()` instead, which answers with a promise. Both are
   * accepted here, and the walker below settles whichever it is given.
   */
  function droppedEntries(transfer) {
    if (!transfer.items) return [];
    const out = [];
    for (const item of Array.from(transfer.items)) {
      if (typeof item.webkitGetAsEntry === 'function') {
        const entry = item.webkitGetAsEntry();
        if (entry) { out.push(entry); continue; }
      }
      if (typeof item.getAsFileSystemHandle === 'function') {
        out.push(item.getAsFileSystemHandle());
      }
    }
    return out;
  }

  /* Where a dropped file was, which a `File` on its own does not know.
   *
   * A directory picker fills in `webkitRelativePath`; a folder drop hands over
   * entries and the path has to be kept as they are walked. It matters because
   * a car's skins are told apart by the folder they are in and by nothing
   * else: every one of them holds a `leather_1.dds`. */
  const droppedPaths = new WeakMap();

  const pathOf = (file) => file.webkitRelativePath || droppedPaths.get(file) || file.name;

  /** Every file under what was dropped, folders walked through. */
  async function collectDropped(entries, plain) {
    if (!entries.length) return plain;
    const out = [];
    const fileOf = (entry) => new Promise((resolve) => entry.file(resolve, () => resolve(null)));

    const walk = async (entry, depth, under) => {
      if (out.length >= DROP_LIMIT || depth > DROP_DEPTH) return;
      // Firefox's handle comes back as a promise; Chromium's entry is ready.
      if (entry && typeof entry.then === 'function') {
        try { entry = await entry; } catch (error) { return; }
      }
      if (!entry) return;
      const file = entry.isFile
        ? await fileOf(entry)
        : entry.kind === 'file'
          ? await entry.getFile().catch(() => null)
          : null;
      if (file) {
        droppedPaths.set(file, under ? `${under}/${file.name}` : file.name);
        out.push(file);
        return;
      }
      if (!entry.isDirectory && entry.kind !== 'directory') return;
      const inside = under ? `${under}/${entry.name}` : entry.name;
      if (entry.isDirectory) {
        const reader = entry.createReader();
        // readEntries hands back a batch at a time and an empty one at the
        // end, so it has to be asked until it says there is no more.
        for (;;) {
          const batch = await new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));
          if (!batch.length) break;
          for (const child of batch) await walk(child, depth + 1, inside);
          if (out.length >= DROP_LIMIT) break;
        }
        return;
      }
      for await (const [, child] of entry.entries()) {
        await walk(child, depth + 1, inside);
      }
    };

    for (const entry of entries) await walk(entry, 0, '');
    return out.length ? out : plain;
  }

  //: What counts as something a model needs rather than something beside it.
  const COMPANION_NAMES = /\.(png|jpe?g|gif|bmp|webp|tga|ktx2|psd|dds|mtl|bin|json|ini|ksanim)$/i;

  /**
   * As much of a folder as is worth reading, models and their companions first.
   *
   * A folder picked by hand can be a whole library rather than one car, and
   * every `.mtl` is read as text and every `.bin` into memory on the way in.
   * What is left out is said out loud: a truncated set that loads quietly is
   * indistinguishable from a complete one that is missing something.
   */
  function withinLimit(list) {
    if (list.length <= DROP_LIMIT) return { list, left: 0 };
    const wanted = (f) => MODEL_NAMES.test(f.name) || COMPANION_NAMES.test(f.name);
    const kept = [...list.filter(wanted), ...list.filter((f) => !wanted(f))]
      .slice(0, DROP_LIMIT);
    return { list: kept, left: list.length - kept.length };
  }

  /* -------------------------------------------------- numbered OBJ fragments
   *
   * See objmerge.js for why this exists: a per-part OBJ dump arrives as many
   * small files, none of them the whole model, and the multi-format picker
   * below would otherwise keep the single richest one and discard the rest.
   */

  /** Read a fragment group's files and fold each into one merged synthetic
   * `.obj` File, so the picker below sees one candidate instead of hundreds. */
  async function mergeFragmentGroups(files) {
    const objNames = files.filter((f) => /\.obj$/i.test(f.name)).map((f) => f.name);
    const { fragments } = FbxObjMerge.groupFragments(objNames);
    if (!fragments.length) return files;
    const byName = new Map(files.map((f) => [f.name, f]));
    const merging = new Set(fragments.flatMap((g) => g.names));
    const out = files.filter((f) => !merging.has(f.name));
    for (const group of fragments) {
      setStatus(`Merging ${group.names.length.toLocaleString()} "${group.stem}" fragments…`);
      await nextFrame();
      const texts = [];
      for (const name of group.names) texts.push({ name, text: await byName.get(name).text() });
      const merged = FbxObjMerge.mergeObjText(texts);
      out.push(new File([merged], `${group.stem}.obj`, { type: 'text/plain' }));
    }
    return out;
  }

  /* ------------------------------------------------- several formats at once
   *
   * A model is often downloaded as the same scene saved several ways, and the
   * ways disagree about what survived. Across eleven cars saved as `.max`,
   * `.fbx` and `.obj` together: the `.obj` never carried a usable material —
   * 3ds Max's exporter writes `wire_204204204` placeholders and no maps — one
   * `.max` had 215,558 vertices beside an `.fbx` with none but 162 textures,
   * and another had a subdividing modifier on 121 parts beside an `.fbx` that
   * held the only textures. Neither format wins; each file is asked what it
   * has.
   */

  /** What a parsed document holds, for choosing between files. */
  function holdingsOf(doc, info) {
    let vertices = 0;
    const objects = FbxAnalyze.child(doc.root, 'Objects');
    for (const entry of (objects ? objects.children : [])) {
      if (entry.name !== 'Geometry' && entry.name !== 'Model') continue;
      const held = FbxAnalyze.arrayLength(FbxAnalyze.child(entry, 'Vertices'));
      if (held) vertices += Math.floor(held / 3);
    }
    const count = (type) => info.objects.filter((o) => o.nodeType === type).length;
    return {
      vertices,
      materials: count('Material'),
      textures: count('Texture') + count('Video'),
      // A cage with a subdividing modifier on it is worth what it becomes, not
      // what it stores: each level roughly quadruples the faces, which is how
      // a 217,930-vertex `.max` outruns the 1,912,893-vertex `.obj` baked from
      // it — the tool subdivides further than the export did.
      smoothing: (doc.extra && doc.extra.smoothing) || 0,
    };
  }

  const richness = (m) => m.vertices * (4 ** Math.min(m.smoothing || 0, 3));

  /** Read every model in a drop, so the best of them can be picked. */
  async function surveyModels(candidates) {
    const out = [];
    for (const file of candidates) {
      setStatus(`Reading ${file.name}…`);
      await nextFrame();
      let doc = null;
      try {
        doc = await parseModel(file);
      } catch (error) {
        console.warn(`${file.name}: ${error.message}`);
      }
      if (!doc) continue;
      const info = FbxAnalyze.analyze(doc);
      out.push({ file, doc, info, ...holdingsOf(doc, info) });
    }
    return out;
  }

  /**
   * Which file to open, and which — if any — to take materials from.
   *
   * Geometry decides the first, and decides it well: there is no repairing a
   * mesh that is not there, and a vertex count is a fact rather than a
   * judgement.
   *
   * Which file has the *better* materials is not a fact, and counting does not
   * find it. A Ferrari saved both ways has 47 materials in the `.max` under
   * names of the reader's own making, and 58 in the `.fbx` under real ones —
   * `Carpaint Blue`, `Chrome Satin Clean`, `Aluminium Brushed` — with more
   * texture records besides. Taking the `.fbx`'s on the strength of any of
   * that turns a white car grey: they are V-Ray materials, and the Phong
   * approximation left in the FBX beside them is empty. `Carpaint Blue` reads
   * as 0.16 grey and `Aluminium Clean` as black.
   *
   * So a donor is used only where the base has no maps at all — an `.obj`
   * whose exporter wrote `wire_204204204` and nothing else, or a `.max` that
   * kept none. Then anything the other file has is more than nothing, and the
   * question of which is better does not arise.
   */
  function chooseSources(survey) {
    const usable = survey.filter((m) => m.vertices > 0);
    if (!usable.length) return { base: survey[0] || null, donor: null };
    const most = usable.reduce((best, m) => (richness(m) > richness(best) ? m : best));
    /* Geometry decides, but not by a hair. Two savings of the same scene
     * differ by a rounding when they differ at all — one Smart's `.obj` has
     * 497,850 vertices against its `.max`'s 486,057, two per cent — and a
     * mesh chosen on that margin can arrive with nothing on it: that `.obj`
     * carries two `wire_` placeholders where the `.max` has 25 materials and
     * two textures. Anything within a tenth is the same mesh, and then what
     * each file carries besides is what separates them. */
    const close = usable.filter((m) => richness(m) * 1.1 >= richness(most));
    const base = close.reduce((best, m) => {
      if (m.textures !== best.textures) return m.textures > best.textures ? m : best;
      if (m.materials !== best.materials) return m.materials > best.materials ? m : best;
      return richness(m) > richness(best) ? m : best;
    });
    /* Images are the only thing counted for. Having more materials is not
     * having better ones, which this cost a car to learn twice: a Smart's
     * `.obj` carries three `wire_` greys against eighteen in the `.fbx` beside
     * it, and every one of those eighteen reads as pure black — a V-Ray
     * export whose Phong block was left empty. Merging on the strength of
     * eighteen against three turns a white car black. An image is a fact; a
     * count is not. */
    const donor = base.textures > 0 ? null : survey
      .filter((m) => m !== base && m.textures > 0)
      .reduce((best, m) => (!best || m.textures > best.textures ? m : best), null);
    return { base, donor };
  }

  /** Take a drop or a multi-select: one FBX plus any images it needs. */
  async function loadFiles(files) {
    const { list, left } = withinLimit(Array.from(files));
    if (left) {
      setStatus(`That is ${(list.length + left).toLocaleString()} files — reading the `
        + `first ${DROP_LIMIT.toLocaleString()}, models and their images first.`, 'warn');
    }
    // KTX2 is a texture rather than a picture, and a .psd is a document rather
    // than either; no browser makes an image of one — but both are images this
    // tool decodes, so they arrive the same way as the rest rather than being
    // taken for the model.
    const images = list.filter(
      (f) => /\.(png|jpe?g|gif|bmp|webp|tga|ktx2|psd|dds)$/i.test(f.name));
    const libraries = list.filter((f) => /\.mtl$/i.test(f.name));
    // A .gltf keeps its vertices in a .bin beside it, the way an .obj keeps its
    // colours in an .mtl.
    const payloads = list.filter((f) => /\.bin$/i.test(f.name));
    const assignments = list.filter((f) => /\.json$/i.test(f.name));
    for (const image of images) suppliedImages.set(image.name.toLowerCase(), image);

    /* A new model is a new car, and what stood beside the last one does not
     * stand beside this one: skins left in the picker would offer another
     * car's paint, and its `extension/ext_config.ini` would name another car's
     * materials. What arrives *without* a model is an addition to whatever is
     * open — a texture that was missing, a skin folder dropped afterwards — so
     * only something that could be a model clears them.
     */
    if (list.some((file) => !COMPANION_NAMES.test(file.name))) {
      suppliedSkins.clear();
      suppliedClips.clear();
      suppliedDressing.clear();
      carPaintNames = [];
      carShaders = new Map();
      carConfigs = [];
    }
    // The paint jobs beside the car, kept apart by the folder each was in.
    for (const [name, skin] of FbxSkins.group(list, pathOf)) suppliedSkins.set(name, skin);
    /* And the clips, which live in `animations/` beside the car. Taken from
     * wherever in the drop they turned up rather than from that folder alone:
     * the folder is where a car keeps them and is what this is written for,
     * but somebody dropping a model and one clip on top of it means the clip,
     * and a picker that ignored it would be a tool arguing about filing. */
    for (const file of list) {
      if (/\.ksanim$/i.test(file.name)) suppliedClips.set(baseName(file.name), file);
    }
    /* And the car's own `extension/ext_config.ini`, since half of them declare
     * which material is the paint once for the whole car rather than once per
     * skin — a Renault 5 names `body`, `body2` and `rim_colored` there and its
     * skins name none. */
    lensColours = new Map();
      carLamps = new Map();
      carLightSources = [];
    for (const file of list) {
      const where = pathOf(file).replace(/\\/g, '/');
      if (!/(^|\/)extension\/[^/]+\.ini$/i.test(where)) {
        continue;
      }
      const text = await file.text();
      if (/(^|\/)extension\/ext_config\.ini$/i.test(where)) {
        carPaintNames = FbxSkins.paintMaterials(text);
      }
      /* And what colour each lamp lens is. A car's lighting lives in
       * whichever files its author split it across — this one pulls in a
       * `lights.ini` beside its `ext_config.ini` — so the whole of the
       * folder is read rather than the includes followed. */
      for (const [mesh, colour] of FbxKn5.lensColours(text)) {
        if (!lensColours.has(mesh)) lensColours.set(mesh, colour);
      }
      /* Every ini beside the car, kept whole: an author splits the
       * description across as many files as suits them and includes them from
       * the one, so the folder is read rather than the includes followed. It
       * is kept rather than folded down because some of what these say is
       * stated per skin, and the answer changes with the skin that is on. */
      carConfigs.push(text);
      for (const [material, said] of FbxSkins.carReplacements(text, '').shaders) {
        carShaders.set(material, said);
      }
      const lighting = FbxKn5.carLighting(text);
      for (const [mesh, lamp] of lighting.lamps) {
        if (!carLamps.has(mesh)) carLamps.set(mesh, lamp);
      }
      carLightSources = carLightSources.concat(lighting.lights);
    }
    for (const library of libraries) {
      suppliedMaterials.set(library.name.toLowerCase(), await library.text());
    }
    for (const file of list) {
      if (!/\.materials\.json$/i.test(file.name)) continue;
      suppliedDressing.set(file.name.toLowerCase(), await file.text());
    }
    for (const payload of payloads) {
      suppliedBuffers.set(payload.name.toLowerCase(),
        new Uint8Array(await payload.arrayBuffer()));
    }
    // A saved material assignment is read now and put on once there is a model
    // to put it on, which may be the one arriving in this same drop.
    const dropped = [];
    for (const file of assignments) {
      try {
        dropped.push({ name: file.name, saved: FbxPalette.parse(await file.text()) });
      } catch (error) {
        setStatus(`${file.name}: ${error.message}`, 'error');
      }
    }
    if (dropped.length) {
      pendingAssignment = {
        names: dropped.map((entry) => entry.name),
        // Several at once fold together, the last word winning; what they say
        // stands on its own rather than on top of what was remembered.
        saved: {
          materials: Object.assign({}, ...dropped.map((entry) => entry.saved.materials)),
          parts: Object.assign({}, ...dropped.map((entry) => entry.saved.parts)),
        },
      };
    }

    const companions = new Set([...images, ...libraries, ...payloads, ...assignments]);
    // A folder brings whatever else is in it — a licence, a readme — and any
    // of those would otherwise be taken for the model on the strength of being
    // first. Something that names itself a model is preferred; a file with no
    // extension worth the name still gets its turn, since that is how a model
    // saved under an odd name has always been opened.
    const candidates = list.filter((f) => !companions.has(f));
    const rawModels = candidates.filter((f) => MODEL_NAMES.test(f.name));
    const models = await mergeFragmentGroups(rawModels);
    // Several savings of the same scene: read them all and open the one with
    // the most to draw, taking materials from whichever has the most maps.
    if (models.length > 1) {
      const survey = await surveyModels(models);
      const { base, donor } = chooseSources(survey);
      // What each file was found to hold, and which was picked for what.
      lastSurvey = {
        files: survey.map((m) => ({
          name: m.file.name, vertices: m.vertices, materials: m.materials,
          textures: m.textures, smoothing: m.smoothing,
        })),
        base: base && base.file.name,
        donor: donor && donor.file.name,
      };
      if (base) {
        await loadFile(base.file, { donor });
        applyPending();
        return;
      }
    }
    const scene = models[0] || candidates[0];
    if (scene) {
      await loadFile(scene);
      // Opening a model starts from whatever was remembered for it, so an
      // assignment dropped alongside goes on after that and not before: it is
      // the one thing loading the file would otherwise throw away.
      applyPending();
      return;
    }

    const added = companions.size;
    if (!currentDoc) {
      setStatus(added === assignments.length
        ? `Read ${added} assignment(s) — now open a model.`
        : `Added ${added} companion file(s) — now open a model.`);
      return;
    }
    // Companions arriving after the scene: reload so they take effect. An .mtl
    // or a .bin changes what the file itself reads as, so re-read it.
    if (images.length || libraries.length || payloads.length) {
      setStatus(`Added ${added} companion file(s), applying…`);
      if (lastSceneFile && (libraries.length || payloads.length)) await loadFile(lastSceneFile);
      else if (currentGeometry) await showGeometry(currentGeometry);
      else if (sceneParts.length) await showScene();
    }
    applyPending();
  }

  /* ------------------------------------------------- materials from a donor
   *
   * The two files hold the same scene, so their parts answer to the same
   * names — `desirefx.me_002` in the `.max` is `desirefx_me_002` in the `.obj`,
   * the exporter having replaced what a name cannot hold. Matched with the
   * punctuation taken out, 164 of 164 parts line up; on the other cars 93 of
   * 94, 118 of 125, 220 of 220.
   *
   * Materials are matched through the parts rather than by their own names,
   * which do not survive: a `.max` gives them names of its own making —
   * `material1001` — where the `.fbx` beside it has `Aluminium Brushed`.
   */

  const plainPart = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '');

  /** What each of a donor's parts wears, by the name the part goes by. */
  function donorMaterials(donor) {
    const index = buildObjectIndex(donor.info.objects);
    const out = new Map();
    for (const part of collectParts(donor.info, index)) {
      const name = plainPart(part.model.displayName);
      const material = part.materials[0];
      if (!name || !material || out.has(name)) continue;
      out.set(name, materialEntry(material, donor.info, index));
    }
    return out;
  }

  /**
   * Dress the scene on screen in the donor's materials.
   *
   * Each donor material becomes one palette entry however many parts wear it,
   * and every part that answers to a matching name is put in it — through the
   * same assignment a part given a material by hand uses, so it undoes, saves
   * into an assignment and exports like anything else.
   */
  function applyDonor(donor) {
    if (!donor || !builtPieces) return null;
    const wanted = donorMaterials(donor);
    if (!wanted.size) return null;
    /* A scene of one part matched against a donor of many is not a merge: the
     * whole model comes out in whatever that one name happens to wear. A
     * Wavefront `.obj` reads as one part however many groups it was written
     * with, so this is what it hits — and one material over a whole car is
     * worse than the placeholders it replaced. */
    if (partTable.length === 1 && wanted.size > 1) {
      console.info(`${donor.file.name}: ${wanted.size} parts to match against one, `
        + 'so its materials were left where they were');
      return null;
    }

    const slotOf = new Map();
    extraMaterials = extraMaterials.slice(0, extraCount);
    const base = builtPieces.palette.length;
    const next = [];
    let dressed = 0;
    for (const segment of currentSegments()) {
      const part = partTable.find((entry) => entry.segment === segment);
      const found = part ? wanted.get(plainPart(part.name)) : null;
      if (!found) { next.push(segment); continue; }
      if (!slotOf.has(found.name)) {
        slotOf.set(found.name, base + extraMaterials.length);
        extraMaterials.push(found);
      }
      next.push({ ...segment, material: slotOf.get(found.name) });
      dressed++;
    }
    if (!dressed) return null;
    applyEdit({ segments: next, extras: extraMaterials.length }, null);
    return { dressed, materials: slotOf.size, of: currentSegments().length };
  }

  /**
   * Decode whatever the palette on screen wears, and hand it to the viewer.
   *
   * The layer each material samples is part of the palette, so that goes up
   * again after the images are in: the entries were uploaded before there was
   * anything for them to point at.
   */
  async function refreshTextures() {
    const textures = await resolveTextures(currentPalette);
    missingTextures = textures.missing;
    unreadableTextures = textures.unreadable;
    blankTextures = textures.blank;
    await viewer.setTextures(textures.images);
    await viewer.setFinishTextures(textures.finish);
    await viewer.setBumpTextures(textures.bump);
    await viewer.setDetailTextures(textures.detail);
    await viewer.setGlowTextures(textures.glow);
    await viewer.setNormalDetailTextures(textures.detailNormal);
    await viewer.setAcMapsTextures(textures.acMaps);
    viewer.setPalette(currentPalette);
    dom.textureToggle.disabled = textures.images.length === 0
      && textures.finish.length === 0 && textures.bump.length === 0
      && textures.detail.length === 0 && textures.glow.length === 0;
    return textures;
  }

  /**
   * Put the donor's materials on, once there is a scene to put them on, and
   * say what came from where.
   *
   * Which file was opened and which was read for its materials is not a
   * detail: the scene on screen is two files, and an export of it is neither
   * of them. Saying so is the difference between a merge and a mystery.
   */
  async function dressFromDonor() {
    const donor = pendingDonor;
    pendingDonor = null;
    if (!donor || !currentDoc) return;
    setStatus(`Reading materials from ${donor.file.name}…`);
    await nextFrame();
    let put = null;
    try {
      put = applyDonor(donor);
      // An edit normally introduces no image — a material added by hand is a
      // plain colour — so rebuilding the scene does not go looking for one.
      // These arrive wearing the donor's, which have never been decoded.
      if (put) await refreshTextures();
    } catch (error) {
      console.error(error);
    }
    const opened = `${currentDoc.fileName} for its geometry`;
    if (!put) {
      setStatus(`Opened ${opened}. Nothing in ${donor.file.name} answered to the `
        + 'same part names, so its materials were left where they were.', 'warn');
      return;
    }
    // The textures the donor names are files like any other, and are looked
    // for the same way, so a folder that holds them has already supplied them.
    setStatus(`Opened ${opened}, wearing ${put.materials} material(s) from `
      + `${donor.file.name} on ${put.dressed} of ${put.of} parts — `
      + 'Ctrl+Z puts the file\'s own back.', 'ok');
  }

  /** Put a dropped assignment on the model, once there is one to put it on. */
  function applyPending() {
    if (!pendingAssignment || !currentDoc) return false;
    const { names, saved } = pendingAssignment;
    pendingAssignment = null;
    useAssignment(saved);
    setStatus(`Applied ${names.join(', ')}.`, 'ok');
    return true;
  }

  /**
   * Everything on screen describes the file that was open. Put it all back to
   * empty before reading another one, so nothing that fails to load — or that
   * loads with nothing in it — leaves the last file's report, records,
   * materials or mesh sitting there as if they belonged to it.
   */
  function clearDocument() {
    currentDoc = null;
    currentAnalysis = null;
    // What the last file asked for is nothing to do with the next one, and
    // neither is how far it was smoothed: leaving the level set meant the next
    // file never chose its own, since choosing one is skipped when there is
    // already a level to keep.
    heldBackSmoothing = 0;
    if (!modeChosen) {
      subdivisionLevel = 0;
      if (dom.subdivSelect) dom.subdivSelect.value = '0';
    }
    currentGeometry = null;
    currentMesh = null;
    currentPalette = [];
    materialGroups = [];
    sceneParts = [];
    builtPieces = null;
    renamedNodes = [];
    resetEdits();
    setSelectedPart(-1);
    partTable = [];
    modeChosen = false;
    upAxisChosen = false;
    flips = [false, false, false];
    objectIndex = emptyIndex();
    missingTextures = [];
    unreadableTextures = [];
    blankTextures = [];

    dom.panel.innerHTML = placeholders.report;
    dom.tree.innerHTML = placeholders.records;
    dom.materials.innerHTML = placeholders.materials;
    dom.materialsStatus.textContent = 'Nothing loaded yet';
    dom.materialsSave.disabled = true;
    dom.materialsClear.disabled = true;
    dom.exportGltf.disabled = true;
    dom.geometrySelect.innerHTML = '';
    dom.geometrySelect.disabled = true;
    dom.skinSelect.innerHTML = '';
    dom.skinSelect.hidden = true;
    skinsOffered = [];
    wearing = null;
    stopClip();
    dom.animSelect.innerHTML = '';
    dom.animSelect.hidden = true;
    dom.animControls.hidden = true;
    dom.animSlider.value = '0';
    clipsOffered = [];
    clipWorn = null;
    clipBase = null;
    clipPosition = 0;
    dom.explodeSlider.value = '0';
    dom.explodeSlider.disabled = true;
    dom.meshInfo.textContent = 'no file loaded';
    if (viewer) {
      viewer.clear();
      viewer.setHighlight(-1);
      applyFlips();
      heading = 0;
      applyHeading();
    }
  }

  /**
   * One file as a document, whichever format it turns out to be.
   *
   * Nothing here touches what is on screen, so a second file can be read to
   * see what it holds without disturbing the one that is open.
   */
  async function parseModel(file) {
    const buffer = new Uint8Array(await file.arrayBuffer());
    const started = performance.now();

    let doc = null;
    if (FbxKn5.looksLikeKn5(buffer)) {
      // Six bytes at the head say so, and nothing else here begins "sc6969".
      /* With whatever the car's config restates about its materials. Read
       * from the folder before the model is opened, which is the order these
       * arrive in anyway. */
      doc = FbxKn5.parse(buffer, { shaders: carShaders });
    } else if (FbxMax.looksLikeMax(buffer)) {
      // A .max is a compound file, which nothing else here reads, so the
      // eight bytes of its container are enough to know it.
      doc = FbxMax.parse(buffer);
    } else if (FbxBlend.looksLikeBlend(buffer)) {
      doc = FbxBlend.parse(buffer);
    } else if (FbxGltfIn.looksLikeGltf(buffer)) {
      // Both containers, .glb and .gltf, are recognised from the bytes.
      doc = FbxGltfIn.parse(buffer, { files: suppliedBuffers });
    } else {
      doc = FbxWasm.parseBinary(buffer);
    }
    if (!doc) {
      // Not binary — try the text formats.
      const text = new TextDecoder('utf-8').decode(buffer);
      if (FbxAscii.looksLikeAscii(text)) doc = FbxAscii.parse(text);
      // Asked before OBJ, which is the looser test of the two: a COLLADA
      // document is XML and says so in its root element, while an OBJ is
      // recognised by the statements it happens to open with.
      else if (FbxDae.looksLikeDae(text)) doc = FbxDae.parse(text, { materials: suppliedDressing });
      else if (FbxObj.looksLikeObj(text)) {
        doc = FbxObj.parse(text, { materials: suppliedMaterials });
      } else return null;
    } else if (doc.format !== 'blend' && doc.format !== 'gltf' && doc.format !== 'kn5'
        && doc.format !== 'dae') {
      doc.versionSource = 'header';
    }
    doc.fileName = file.name;
    doc.fileSize = file.size;
    doc.parseMilliseconds = performance.now() - started;
    return doc;
  }

  async function loadFile(file, { donor = null } = {}) {
    setStatus(`Reading ${file.name}…`);
    clearDocument();
    try {
      const doc = await parseModel(file);
      if (!doc) {
        setStatus(`${file.name} is not a model we recognise — not FBX `
          + '(binary or ASCII), OBJ, glTF, .blend, .max or .kn5.', 'error');
        return;
      }
      pendingDonor = donor;
      lastSceneFile = file;
      currentDoc = doc;
      /* How many of the car's lamps its own lighting gives a colour to, which
       * the report says and the model itself does not hold. */
      const lit = countLenses(doc);
      if (lit) doc.extra = Object.assign({}, doc.extra, { lenses: lit });
      currentAnalysis = FbxAnalyze.analyze(doc);
      // Whatever was assigned to this file last time it was open.
      const remembered = FbxPalette.load(doc.fileName);
      materialOverrides = remembered.materials;
      partAssignments = remembered.parts;
      const savedAxis = recallUpAxis(doc.fileName);
      if (savedAxis) {
        dom.upSelect.value = savedAxis;
        upAxisChosen = true;
      }
      flips = recallFlips(doc.fileName);
      applyFlips();
      // Before the mesh is framed, so the first view is the remembered one.
      heading = recallHeading(doc.fileName);
      applyHeading();
      objectIndex = buildObjectIndex(currentAnalysis.objects);

      renderReport();
      dom.tree.innerHTML = FbxReport.recordTree(doc.root);
      document.body.classList.add('loaded');
      // Taken out of the layout rather than faded: assembling a large scene
      // blocks the main thread for long enough that a CSS transition can sit
      // at full opacity over the model for seconds.
      dom.drop.hidden = true;

      const what = doc.format === 'obj' ? 'Wavefront OBJ'
        : doc.format === 'blend' ? `Blender ${doc.extra.blenderVersionText || '?'}`
        : doc.format === 'gltf'
          ? `glTF ${doc.extra.gltfVersion || '2.0'} ${doc.encoding === 'binary' ? '.glb' : '.gltf'}`
        : doc.format === 'max' ? `3ds Max ${doc.extra.buildText || ''}`
        : `FBX ${doc.version || '?'} ${doc.encoding}`;
      const label = `${what} · ${currentAnalysis.totalRecords.toLocaleString()} records · `
        + `${doc.parseMilliseconds.toFixed(0)} ms`;
      setStatus(label, doc.warnings.length ? 'warn' : 'ok');
      // Last, and awaited: building a scene is the slow half of a load.
      await populateSkins(doc);
      await populateGeometry(doc);
      // Last of all: a clip moves parts, so there have to be parts.
      await populateClips(doc);
    } catch (error) {
      console.error(error);
      setStatus(`Could not read ${file.name}: ${error.message}`, 'error');
    } finally {
      loadCount += 1;
    }
  }

  /* ----------------------------------------------------------------- scene */

  /**
   * The renderable parts of a scene: every model that owns a geometry, with
   * its own properties and its materials in slot order. Where each one stands
   * is composed separately, up the chain of frames.
   *
   * A mesh is stored in its model's local space, so a scene only assembles
   * correctly once each part is placed by its model's world matrix.
   */
  /**
   * How many of a car's lamps the lighting beside it gives a colour to.
   *
   * The count the Python reader states, which counts by lens name rather than
   * by record — a lamp is often a mesh inside a node of the same name, and it
   * is one lens either way.
   */
  function countLenses(doc) {
    if (!doc || doc.format !== 'kn5' || !lensColours.size) return 0;
    const objects = FbxAnalyze.child(doc.root, 'Objects');
    const named = new Set((objects ? objects.children : [])
      .filter((entry) => entry.name === 'Model')
      .map((entry) => String(entry.props[1].value).split('\u0000')[0].toLowerCase()));
    let found = 0;
    for (const mesh of lensColours.keys()) if (named.has(mesh)) found += 1;
    return found;
  }

  function collectParts(analysis, index) {
    const info = analysis || currentAnalysis;
    if (!info) return [];
    const { keyOf, resolve } = index || objectIndex;

    // Keyed by model, not by geometry: one mesh is often shared by several
    // models — four wheels from one wheel — and each of those is its own part.
    const parts = new Map();          // model key -> part
    const add = (model, geometry) => {
      const key = keyOf(model);
      if (key === null || parts.has(key)) return;
      parts.set(key, {
        key,
        model,
        geometry,
        materials: [],
        properties: FbxAnalyze.resolvedProperties(model, info.templates),
      });
    };

    // 7.x keeps the mesh in a Geometry record connected to the Model.
    for (const conn of info.connections) {
      if (conn.kind !== 'OO') continue;
      const geometry = resolve(conn.src);
      const model = resolve(conn.dst);
      if (geometry && geometry.nodeType === 'Geometry'
        && model && model.nodeType === 'Model') add(model, geometry);
    }
    // 6.x puts it on the Model itself, so every mesh-bearing model is a part.
    for (const obj of info.objects) {
      if (obj.nodeType === 'Model' && FbxAnalyze.child(obj.node, 'Vertices')) add(obj, obj);
    }

    for (const conn of info.connections) {
      if (conn.kind !== 'OO') continue;
      const source = resolve(conn.src);
      const target = resolve(conn.dst);
      const part = target ? parts.get(keyOf(target)) : null;
      if (part && source && source.nodeType === 'Material') part.materials.push(source);
    }
    const hidden = hiddenModels(info, { keyOf, resolve });
    return [...parts.values()].filter((part) => !hidden.has(part.key));
  }

  /**
   * The models a file says are not to be drawn, and everything under them.
   *
   * A scene is not only the geometry it holds: it is the geometry it holds
   * *switched on*. An Assetto Corsa car ships with its own spares — a shattered
   * windscreen behind the clear one, a blurred disc inside each wheel, a
   * low-detail cockpit inside the real one — all of them switched off until the
   * game wants them. Drawn anyway, the Mercedes comes out with cracked glass in
   * every window and two cockpits.
   *
   * Visibility descends: a node the file switched off takes what hangs below it
   * with it, which is how the four blurred wheels are turned off by four nodes
   * rather than by the twelve meshes under them.
   */
  function hiddenModels(info, { keyOf, resolve }) {
    const own = new Map();
    for (const obj of info.objects) {
      if (obj.nodeType !== 'Model') continue;
      const key = keyOf(obj);
      if (key === null || own.has(key)) continue;
      const visibility = FbxAnalyze.resolvedProperties(obj, info.templates).Visibility;
      own.set(key, visibility === 0 || visibility === false);
    }
    const parent = new Map();
    for (const conn of info.connections) {
      if (conn.kind !== 'OO') continue;
      const source = resolve(conn.src);
      const target = resolve(conn.dst);
      if (!source || !target || source === target) continue;
      if (source.nodeType !== 'Model' || target.nodeType !== 'Model') continue;
      const key = keyOf(source);
      if (key !== null && !parent.has(key)) parent.set(key, keyOf(target));
    }
    const answered = new Map();
    const walk = (key, depth) => {
      if (key === null || key === undefined || depth > 128) return false;
      if (answered.has(key)) return answered.get(key);
      answered.set(key, false);          // a cycle in a malformed file
      const result = own.get(key) === true
        || walk(parent.has(key) ? parent.get(key) : null, depth + 1);
      answered.set(key, result);
      return result;
    };
    const out = new Set();
    for (const key of own.keys()) if (walk(key, 0)) out.add(key);
    return out;
  }

  /**
   * Every model's local placement and its parent, whether or not it holds a
   * mesh of its own.
   *
   * A part's transform is composed up this chain rather than through the parts
   * alone: a model that carries nothing but a transform is a real link in it —
   * a rig, a pivot, or the root node a glTF hangs its axis and unit conversion
   * on — and skipping it leaves everything below in the wrong place.
   */
  function collectFrames() {
    const info = currentAnalysis;
    if (!info) return new Map();
    const { keyOf, resolve } = objectIndex;

    const frames = new Map();
    for (const obj of info.objects) {
      if (obj.nodeType !== 'Model') continue;
      const key = keyOf(obj);
      if (key === null || frames.has(key)) continue;
      frames.set(key, {
        key,
        model: obj,
        parent: null,
        properties: FbxAnalyze.resolvedProperties(obj, info.templates),
      });
    }
    for (const conn of info.connections) {
      if (conn.kind !== 'OO') continue;
      const source = resolve(conn.src);
      const target = resolve(conn.dst);
      if (!source || !target || source === target) continue;
      if (source.nodeType !== 'Model' || target.nodeType !== 'Model') continue;
      const frame = frames.get(keyOf(source));
      if (frame && frame.parent === null) frame.parent = keyOf(target);
    }
    return frames;
  }

  /**
   * A frame's world matrix, composed up the parent chain.
   *
   * *override* is where an animation puts the nodes it names — a clip states a
   * node's whole local placement per key, so it stands in for what the file
   * said rather than being composed with it, and everything under that node
   * follows because the chain is walked either way.
   */
  function worldMatrix(frame, frames, cache, override) {
    if (cache.has(frame.key)) return cache.get(frame.key);
    // Guard against a cycle in a malformed file: claim the identity first.
    cache.set(frame.key, FbxTransform.identity());
    let matrix = (override && override.get(frame.key))
      || FbxTransform.localMatrix(frame.properties);
    if (frame.parent !== null && frames.has(frame.parent)) {
      matrix = FbxTransform.multiply(
        worldMatrix(frames.get(frame.parent), frames, cache, override), matrix);
    }
    cache.set(frame.key, matrix);
    return matrix;
  }

  /** Whether a part's transform chain moves it at all. */
  function isPlaced(part) {
    const frames = collectFrames();
    const frame = frames.get(part.key);
    if (!frame) return false;
    const world = worldMatrix(frame, frames, new Map());
    const geometric = FbxTransform.geometricMatrix(part.properties);
    const matrix = geometric ? FbxTransform.multiply(world, geometric) : world;
    const identity = FbxTransform.identity();
    return matrix.some((value, index) => Math.abs(value - identity[index]) > 1e-9);
  }

  /**
   * Build every part, placed in world space, one piece each.
   *
   * The palette is filled for every part whether or not that part draws, so a
   * material slot means the same thing before and after an edit: the textures
   * resolved for it stay resolved, and the Materials tab stays where it is.
   * Parts that build nothing keep their place in the list as a hole, so a
   * piece can always be found by the part it came from.
   */
  function buildPieces(parts) {
    const frames = collectFrames();
    const cache = new Map();
    const pieces = [];
    const palette = [];
    unsmoothedParts = 0;

    // Everything a part allocates is scratch once its result is copied out.
    const heapMark = FbxWasm.mark();
    for (const part of parts) {
      const frame = frames.get(part.key);
      const world = frame ? worldMatrix(frame, frames, cache) : FbxTransform.identity();
      const geometric = FbxTransform.geometricMatrix(part.properties);
      const placement = geometric ? FbxTransform.multiply(world, geometric) : world;
      const materialBase = palette.length;
      palette.push(...part.materials.map((m) => materialEntry(m)));

      let mesh;
      try {
        mesh = buildMesh(part.geometry.node, {
          transform: placement,
          normalTransform: FbxTransform.normalMatrix(placement),
          // A mirroring transform reverses facing, so the winding follows.
          flipWinding: FbxTransform.determinant3(placement) < 0,
          materialBase,
        });
      } catch (error) {
        console.warn(`skipped ${part.model.displayName}: ${error.message}`);
      }
      if (!mesh || !mesh.triangleCount) { pieces.push(null); continue; }
      // Copy out now: the next build may grow memory and detach these views.
      const named = String(part.model.displayName
        || part.geometry.displayName || '');
      pieces.push({
        positions: mesh.positions.slice(),
        normals: mesh.normals.slice(),
        materials: mesh.materials.slice(),
        uvs: mesh.uvs.slice(),
        hasUv: mesh.hasUv,
        triangleCount: mesh.triangleCount,
        polygonCount: mesh.polygonCount,
        min: mesh.min,
        max: mesh.max,
        name: named || 'part',
        /* Which node of the scene placed it, so that something moving that
         * node — an animation beside the car — can find the part again. */
        key: part.key,
        materialNames: part.materials.map((material) => material.displayName),
        /* And the colour of the lens this part is, where the car's lighting
         * config says it is one. It belongs to the part and not to the
         * material: a Renault 5's `glass_fog` mesh wears the material its
         * `glass_platelight` mesh wears, and the two are given different
         * colours.
         *
         * Looked up under the name the part is shown under, which is the
         * model's where there is one and the geometry's where there is not.
         * Under the model's alone, a mesh whose name is on its geometry is a
         * mesh the config can never name. */
        lens: lensColours.get(named.toLowerCase()) || null,

      });
      FbxWasm.release(heapMark);
    }
    return { pieces, palette };
  }

  /**
   * One mesh out of the parts the scene still holds.
   *
   * What it holds is a list of segments rather than the parts themselves: a
   * segment names a part and, when it has been split, which of that part's
   * triangles it kept. A part deleted is a segment gone from the list.
   */
  function assemble(built, segments) {
    // Materials added by hand sit after the file's own, so a slot means the
    // same thing however many are added.
    const palette = built.palette.concat(extraMaterials.slice(0, extraCount));
    const pieces = [];
    const kept = [];
    for (const segment of segments) {
      const cut = [];
      for (const piece of cutsOf(segment)) {
        const source = built.pieces[piece.source];
        if (!source) continue;
        let slice = FbxEdits.slice(source, piece.faces);
        if (!slice.triangleCount) continue;
        /* A cut wears what it was wearing when it was merged, unless the part
         * it is now part of has been given something of its own — which the
         * whole of it wears, cuts and all. */
        const worn = segment.material != null ? segment.material : piece.material;
        if (worn != null && palette[worn]) {
          slice = FbxEdits.paint(slice, worn);
          // Under the name it was read by, like every other part: what it is
          // called now is looked up when it is shown.
          slice.materialNames = [palette[worn].fromFile.name || palette[worn].name];
        }
        cut.push(slice);
      }
      if (!cut.length) continue;
      const piece = cut.length === 1 ? cut[0] : FbxEdits.join(cut);
      pieces.push(segment.name ? { ...piece, name: segment.name } : piece);
      kept.push(segment);
    }
    if (!pieces.length) return null;

    const triangleCount = pieces.reduce((sum, p) => sum + p.triangleCount, 0);
    const polygonCount = pieces.reduce((sum, p) => sum + p.polygonCount, 0);
    const positions = new Float32Array(triangleCount * 9);
    const normals = new Float32Array(triangleCount * 9);
    const uvs = new Float32Array(triangleCount * 6);
    const materials = new Float32Array(triangleCount * 3);
    // Which part each corner belongs to: what the explode moves and what a
    // click reports.
    const partOf = new Float32Array(triangleCount * 3);
    const table = [];
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];

    let vertexAt = 0;
    let cornerAt = 0;
    pieces.forEach((piece, index) => {
      positions.set(piece.positions, vertexAt);
      normals.set(piece.normals, vertexAt);
      uvs.set(piece.uvs, cornerAt * 2);
      materials.set(piece.materials, cornerAt);
      partOf.fill(index, cornerAt, cornerAt + piece.materials.length);
      vertexAt += piece.positions.length;
      cornerAt += piece.materials.length;
      for (let k = 0; k < 3; k++) {
        if (piece.min[k] < min[k]) min[k] = piece.min[k];
        if (piece.max[k] > max[k]) max[k] = piece.max[k];
      }
      table.push({
        name: piece.name,
        /* Read off the piece this segment was cut from rather than the cut
         * itself: splitting a part in two leaves both halves placed by the
         * node that placed the whole, and both have to move with it.
         *
         * A merge is placed by no one node — its triangles came from several,
         * and they are held in world space where they already agree. So it has
         * no key, and an animation that would have moved one of the parts it
         * was made of leaves the merge where it stands. */
        key: kept[index].cuts ? undefined
          : (built.pieces[kept[index].source] || {}).key,
        centre: [0, 1, 2].map((k) => (piece.min[k] + piece.max[k]) / 2),
        min: piece.min.slice(),
        max: piece.max.slice(),
        triangles: piece.triangleCount,
        materials: piece.materialNames,
        // The colour of the lens it is, where the car's lighting says it is one.
        lens: piece.lens || null,
        // What to edit when this is the part under the mouse.
        segment: kept[index],
      });
    });

    return {
      mesh: {
        triangleCount, polygonCount, min, max,
        hasUv: pieces.some((p) => p.hasUv),
        positions, normals, uvs, materials,
        parts: partOf,
        degenerate: 0,
      },
      palette,
      parts: pieces.length,
      table,
    };
  }

  /* ----------------------------------------------------------------- edits */

  /**
   * A part removed, or cut into the pieces it is really made of.
   *
   * Nothing here touches the file, and nothing rebuilds geometry: the scene is
   * described as a list of segments over the pieces already built, so an edit
   * is a new list and undo is the list it replaced. What is on screen, what an
   * export writes and what the report counts all read the same list.
   */

  const newSegment = (source, name, faces, material = null) => (
    { id: ++segmentSerial, source, name, faces, material });

  /**
   * A part made of several at once.
   *
   * A merge is the one edit that cannot be said as `source` and `faces`: what
   * it holds spans parts that were never one array, so it keeps a list of cuts
   * instead — each of them a source and, where it was split first, the
   * triangles of that source it brought with it. A cut carries the material it
   * was wearing, so merging parts that were painted separately does not undress
   * them; the segment's own `material`, where it has one, is worn by all of it.
   *
   * It has no `source`, deliberately. Everything that files a part under the
   * one it came from — the assignment, the node that placed it, the mesh an
   * export writes in that node's own space — has no answer for a merge, and a
   * missing source is how it says so rather than naming one of them and being
   * wrong about the rest.
   */
  const mergedSegment = (name, cuts, material = null) => (
    { id: ++segmentSerial, source: null, name, faces: null, material, cuts });

  /** The cuts a segment is made of: one, unless it is a merge. */
  const cutsOf = (segment) => segment.cuts || [{
    source: segment.source,
    faces: segment.faces,
    material: segment.material,
    name: segment.name,
    panel: segment.panel,
  }];

  /** Everything an edit can change, and everything undo has to put back. */
  const snapshot = () => ({ segments, extras: extraCount });

  function restore(state) {
    segments = state.segments;
    extraCount = state.extras;
  }

  /**
   * Number the parts afresh: the scene exactly as the file holds it.
   *
   * The list is kept, not rebuilt on demand, because a segment is known by its
   * identity — the part under the mouse is a segment in this list, and an edit
   * is this list with one entry gone or several in its place.
   */
  function resetSegments() {
    baseSegments = builtPieces
      ? builtPieces.pieces
        .map((piece, source) => (piece
          ? newSegment(source, null, null, restoredSlot(source)) : null))
        .filter(Boolean)
      : [];
    segments = baseSegments;
    baseExtras = extraCount;
    history.past.length = 0;
    history.future.length = 0;
  }

  const currentSegments = () => segments || [];

  /**
   * Whether what is on screen still is what the file — and the assignment
   * saved for it — says it should be.
   */
  const edited = () => (segments !== null && segments !== baseSegments)
    || extraCount !== baseExtras;

  function resetEdits() {
    segments = null;
    baseSegments = null;
    extraMaterials = [];
    extraCount = 0;
    baseExtras = 0;
    history.past.length = 0;
    history.future.length = 0;
  }

  /** Every material the file itself holds, whatever part of it is on screen. */
  function fileMaterialNames() {
    const names = new Set();
    for (const object of (currentAnalysis && currentAnalysis.objects) || []) {
      if (object.nodeType === 'Material') names.add(object.displayName);
    }
    return names;
  }

  /**
   * Build the materials an assignment names that the file does not hold.
   *
   * Nothing else would ever make them, so without this the assignment keeps a
   * colour for a material that is not there — and a part wearing it comes back
   * undressed. Whether anything wears it does not come into it: a material
   * that was added is part of the palette in its own right, and a list of
   * materials is what an assignment is. The `added` flag records where one
   * came from; it is not what makes it real, so an assignment written by hand,
   * or by a version that did not write the flag, is honoured just the same.
   */
  function restoreAddedMaterials() {
    const inFile = fileMaterialNames();
    const made = new Set();
    extraMaterials = [];
    for (const [name, set] of Object.entries(materialOverrides)) {
      if (!set || inFile.has(name)) continue;
      // A material added here and then exported comes back inside the file
      // under the name it goes by rather than the one it is filed under, so
      // building it again from the assignment would make two of it.
      const goesBy = set && typeof set.name === 'string' && set.name ? set.name : name;
      if (inFile.has(goesBy) || made.has(goesBy)) continue;
      made.add(goesBy);
      extraMaterials.push(newMaterial(name));
    }
    extraCount = extraMaterials.length;
  }

  /** The slot a saved assignment puts on a part, or null. */
  function restoredSlot(source) {
    // Only a whole scene has parts a saved assignment can name.
    if (currentGeometry || !builtPieces) return null;
    const part = sceneParts[source];
    const wanted = part ? partAssignments[String(part.key)] : null;
    if (!wanted) return null;
    const palette = builtPieces.palette.concat(extraMaterials.slice(0, extraCount));
    const at = palette.findIndex((material) => originOf(material) === wanted);
    return at >= 0 ? at : null;
  }

  /** The name a material is filed under: what the file called it. */
  const originOf = (material) => (material.fromFile && material.fromFile.name) || material.name;

  /**
   * Which part wears what, for the assignment file.
   *
   * Only whole parts: a piece of a split has no name to file it under, and a
   * merge is filed under none of the several it came from — neither outlives
   * the session. Parts that are not in the scene as it stands — deleted, split
   * or merged away — keep whatever was saved for them, so taking a part out
   * for a moment does not forget how it was dressed.
   */
  function partMap() {
    if (currentGeometry || !builtPieces) return partAssignments;
    const palette = builtPieces.palette.concat(extraMaterials.slice(0, extraCount));
    const out = Object.assign({}, partAssignments);
    for (const segment of currentSegments()) {
      if (segment.cuts) continue;
      const part = sceneParts[segment.source];
      if (!part || segment.faces) continue;
      const material = segment.material != null ? palette[segment.material] : null;
      if (material) out[String(part.key)] = originOf(material);
      else delete out[String(part.key)];
    }
    return out;
  }

  /** Remember the materials, and who is wearing them, against this file. */
  function persist() {
    if (!currentDoc) return;
    if (builtPieces) reconcileAddedMaterials();
    partAssignments = partMap();
    FbxPalette.save(currentDoc.fileName, materialOverrides, partAssignments);
  }

  /**
   * Keep the record of what was added in step with what is actually built.
   *
   * A material undone is no longer part of the scene, so its settings should
   * not outlive it and come back on the next opening; one that a redo brought
   * back needs its record again. The file's own materials are never in
   * question here — they exist whether anything is set on them or not.
   */
  function reconcileAddedMaterials() {
    const inFile = fileMaterialNames();
    const live = new Set(extraMaterials.slice(0, extraCount).map(originOf));
    for (const key of Object.keys(materialOverrides)) {
      if (!inFile.has(key) && !live.has(key)) delete materialOverrides[key];
    }
    for (const key of live) {
      if (!materialOverrides[key]) materialOverrides[key] = { added: true };
    }
  }

  /** What has been done to the scene, for the readout and for the report. */
  function editSummary() {
    if (!edited() || !builtPieces) return null;
    /* Which segments hold something of each part. A merge is entered against
     * every part it took a cut from, so a part merged away still counts as
     * still being in the scene — it is, under another name. */
    const perSource = new Map();
    for (const segment of segments) {
      for (const cut of cutsOf(segment)) {
        if (!perSource.has(cut.source)) perSource.set(cut.source, []);
        perSource.get(cut.source).push({ segment, cut });
      }
    }
    const removed = [];
    const split = [];
    const assigned = segments.filter((segment) => segment.material != null).length;
    const merged = segments.filter((segment) => segment.cuts);
    const renamed = segments.filter((segment) => segment.renamed);
    // The models themselves, not their names or their keys: the report holds
    // the same objects, so identity is the one test that cannot drift.
    const removedModels = new Set();
    const editedModels = new Set();
    builtPieces.pieces.forEach((piece, source) => {
      if (!piece) return;
      const here = perSource.get(source) || [];
      const model = sceneParts[source] ? sceneParts[source].model : null;
      const held = here.reduce(
        (sum, entry) => sum + (entry.cut.faces ? entry.cut.faces.length : piece.triangleCount), 0);
      if (!here.length) {
        removed.push({ name: piece.name, triangles: piece.triangleCount });
        if (model) removedModels.add(model);
        return;
      }
      if (here.length > 1) split.push({ name: piece.name, into: here.length });
      if (model && (here.length > 1 || held < piece.triangleCount
        || here.some((entry) => entry.segment.cuts)
        || here.some((entry) => entry.segment.renamed)
        || here.some((entry) => entry.segment.material != null))) editedModels.add(model);
    });
    if (!removed.length && !split.length && !merged.length && !renamed.length
      && !assigned && !extraCount) {
      return null;
    }
    return {
      removed,
      split,
      merged: merged.map((segment) => ({
        name: segment.name,
        from: segment.cuts.length,
      })),
      renamed: renamed.map((segment) => ({
        was: segment.was || (builtPieces.pieces[cutsOf(segment)[0].source] || {}).name || '',
        name: segment.name,
      })),
      assigned,
      added: extraMaterials.slice(baseExtras, extraCount).map((material) => material.name),
      removedModels,
      editedModels,
      parts: partTable.length,
      triangles: partTable.reduce((sum, part) => sum + part.triangles, 0),
    };
  }

  /**
   * What every ini beside the car comes to, read the same way and folded
   * together in the order they were found.
   *
   * A later file's word on a material stands over an earlier one's, which is
   * the order they would have been included in — and *read* rather than kept,
   * because some of what these say is stated per skin and the answer changes
   * with the skin that is on.
   */
  function merged(read) {
    const out = new Map();
    for (const text of carConfigs) {
      for (const [key, value] of read(text)) {
        const held = out.get(key);
        out.set(key, held && typeof held === 'object' && !Array.isArray(held)
          && typeof value === 'object' ? { ...held, ...value } : value);
      }
    }
    return out;
  }

  /** The same, for the readers that answer with a set rather than a map. */
  function mergedSet(read) {
    const out = new Set();
    for (const text of carConfigs) for (const one of read(text)) out.add(one);
    return out;
  }
  /**
   * Settle what the car's own config says about each of its parts: which are
   * lamps, which are lenses, and which the car takes away — and offer the
   * switch for the first of those where it brought a config that says so.
   *
   * The switch is hidden for everything that did not, which is every format
   * but a `.kn5` with an `extension` folder beside it and most of those. It
   * starts off: a car photographed in a showroom has its lamps dark, and
   * turning them on is a thing to ask for rather than to be given.
   *
   * One switch rather than a dashboard. A file says whether each lamp follows
   * the headlights, the brakes, the indicators or a door, and what this
   * offers is the car with its lights on — all of them at once.
   */
  function settleParts() {
    /* Put each lamp on the part that wears it here rather than where the
     * geometry is built: a scene assembled part by part and a single geometry
     * opened on its own arrive at the part table by different roads, and this
     * is where the two meet. The lens is filled in the same pass for the same
     * reason — down the second road it was never being looked up at all. */
    const gone = new Set([
      ...mergedSet((text) => FbxSkins.carReplacements(
        text, wearing ? wearing.name : '').hidden),
      ...((wearing && wearing.hidden) || new Set())]);
    //: The picture each material wears, for the hides that name one.
    const pictureOf = new Map((currentPalette || []).map((entry) => [
      String(entry.name || '').toLowerCase(),
      entry.texture ? baseName(entry.texture.path || entry.texture.name || '') : '']));
    let found = 0;
    for (const part of partTable || []) {
      const named = String(part.name || '').toLowerCase();
      part.lamp = carLamps.get(named) || null;
      if (part.lamp) found += 1;
      if (!part.lens) part.lens = lensColours.get(named) || null;
      /* And whether the car takes this part away. By its own name, or by the
       * picture it wears: a `HIDE` names meshes almost always and a texture
       * now and then, and a plate hidden by the file it is printed on is the
       * same plate. */
      part.hidden = gone.has(named)
        || (part.materials || []).some((one) => gone.has(pictureOf.get(
          String(one).toLowerCase()) || ''));
    }
    const has = found > 0 || carLightSources.length > 0;
    viewer.setParts(partTable);
    resettleClip();
    dom.lightsLabel.hidden = !has;
    if (!has) dom.lightsToggle.checked = false;
    viewer.setLightSources(carLightSources);
    viewer.setLightsOn(has && dom.lightsToggle.checked);
    return found;
  }
  /**
   * Draw the scene the segments now describe.
   *
   * The palette is not rebuilt and the textures are not decoded again — an
   * edit moves triangles about, it does not change what a material is — and
   * the camera and the up axis are left where they are, so a deleted part does
   * not send the model spinning off to a new frame.
   */
  function refreshEdited(note) {
    if (!builtPieces) return;
    const built = assemble(builtPieces, currentSegments());
    if (!built) {
      partTable = [];
      setSelectedPart(-1);
      viewer.clear();
      viewer.setParts([]);
      dom.meshInfo.textContent = 'every part has been deleted — undo with Ctrl+Z';
      currentMesh = null;
      dom.exportGltf.disabled = true;
      updateEditControls();
      renderReport();
      if (note) setStatus(note, 'ok');
      return;
    }
    viewer.setMesh(built.mesh, { keepCamera: true });
    partTable = built.table || [];
    viewer.setParts(partTable);
    settleParts();
    // The parts are numbered afresh, so a selection that has fallen off the
    // end of the list is no selection at all.
    setSelectedPart(selectedPart < partTable.length ? selectedPart : -1);
    installPalette(built.palette, built.mesh);
    viewer.setExplode(Number(dom.explodeSlider.value) / 100);
    dom.explodeSlider.disabled = partTable.length < 2;
    dom.exportGltf.disabled = false;

    const size = [0, 1, 2].map((i) => (built.mesh.max[i] - built.mesh.min[i]));
    dom.meshInfo.textContent = `${built.parts} part${built.parts === 1 ? '' : 's'} · `
      + `${built.mesh.triangleCount.toLocaleString()} triangles · ${measure(size)} units`
      + editNote() + drawNote();
    updateEditControls();
    renderReport();
    // How a part is dressed belongs to the file, the way its colours do.
    persist();
    if (note) setStatus(note, 'ok');
  }

  /**
   * What the viewer could not draw, where it could not.
   *
   * A scene of several million triangles is hundreds of megabytes of vertex
   * buffers — this one is 558 MB, against 106 MB for its largest single part,
   * which is why a card can hold one and not the other. That failure has no
   * other symptom: the model reads, the parts are counted, the status says how
   * many triangles are in it, and the viewport stays empty.
   */
  function drawNote() {
    if (!viewer || !viewer.uploadError) return '';
    const mb = (viewer.uploadBytes / 1048576).toFixed(0);
    return ` · nothing is drawn — ${viewer.uploadError} (${mb} MiB of vertex buffers).`
      + ' Pick one part from the list, or turn the smoothing down.';
  }

  /** What the mesh line says about the state of the edits. */
  function editNote() {
    const summary = editSummary();
    if (!summary) return '';
    const bits = [];
    if (summary.removed.length) bits.push(`${summary.removed.length} removed`);
    if (summary.split.length) bits.push(`${summary.split.length} split`);
    if (summary.merged.length) bits.push(`${summary.merged.length} merged`);
    if (summary.renamed.length) bits.push(`${summary.renamed.length} renamed`);
    if (summary.assigned) bits.push(`${summary.assigned} reassigned`);
    if (summary.added.length) bits.push(`${summary.added.length} new material`
      + (summary.added.length === 1 ? '' : 's'));
    return ` · ${bits.join(', ')} — Ctrl+Z to undo`;
  }

  /**
   * Put a new scene in place, keeping the way back to the old one. A plain
   * list of segments leaves the palette alone; an edit that adds a material
   * passes both halves of the state.
   */
  function applyEdit(next, note) {
    history.past.push(snapshot());
    if (history.past.length > UNDO_LEVELS) history.past.shift();
    history.future.length = 0;
    restore(Array.isArray(next) ? { segments: next, extras: extraCount } : next);
    refreshEdited(note);
  }

  /**
   * Take parts out of the scene.
   *
   * Everything picked goes, not only the last of them: once there is a way to
   * pick more than one part, a selection is what an edit acts on.
   */
  function deleteParts(indices) {
    const chosen = (indices || [])
      .map((index) => partTable[index])
      .filter((part) => part && part.segment);
    if (!chosen.length) return;
    const gone = new Set(chosen.map((part) => part.segment));
    const triangles = chosen.reduce((sum, part) => sum + part.triangles, 0);
    setSelection([]);
    applyEdit(currentSegments().filter((segment) => !gone.has(segment)),
      `Removed ${chosen.length === 1 ? chosen[0].name : `${chosen.length} parts`} — `
      + `${triangles.toLocaleString()} triangles.`);
  }

  const deletePart = (index) => deleteParts([index]);

  /**
   * A part as one piece of geometry, with the way back to what it is made of.
   *
   * An ordinary part is one cut and the piece is that cut; a merge is several
   * laid end to end. Either way what comes back can be split, because the
   * splits read a piece and answer in that piece's own numbering.
   */
  const partGeometry = (segment) => FbxEdits.gather(cutsOf(segment),
    (source) => builtPieces.pieces[source]);

  /** What a list of cuts comes to: a plain part, or a merge of several. */
  const segmentFor = (name, cuts) => (cuts.length === 1
    ? newSegment(cuts[0].source, name, cuts[0].faces,
      cuts[0].material == null ? null : cuts[0].material)
    : mergedSegment(name, cuts));

  /**
   * Cut one part into several.
   *
   * `shells` follows the geometry — triangles that share a vertex stay
   * together, which is how a wheel saved as one mesh comes apart into rim,
   * tyre and hub — and `material` follows the file's own grouping.
   *
   * A part that was merged comes apart into the parts it was merged from
   * instead. That is what taking it apart means for a merge, and it is the
   * only reading of it that can work: once the triangles are one list, no
   * amount of looking at the geometry finds the seam again.
   */
  function splitPart(index, by = 'shells') {
    const part = partTable[index];
    if (!part || !part.segment || !builtPieces) return;
    if (by === 'shells' && part.segment.cuts) { unmergePart(index); return; }
    const geometry = partGeometry(part.segment);
    if (!geometry) return;

    let groups = [];
    if (by === 'material') {
      groups = FbxEdits.byMaterial(geometry.piece).map(({ slot, faces }) => ({
        name: `${part.name} · ${nameOfSlot(slot)}`,
        faces,
      }));
    } else {
      groups = FbxEdits.shells(geometry.piece).map((faces, at) => ({
        name: `${part.name} #${at + 1}`,
        faces,
      }));
    }
    if (groups.length < 2) {
      setStatus(by === 'material'
        ? `${part.name} wears one material — nothing to split by.`
        : `${part.name} is one connected piece — nothing to split.`, 'warn');
      return;
    }

    // The lists come back as triangles of the piece on screen; a segment keeps
    // them as triangles of the parts they were cut from, so a split of a split
    // still points at the one mesh underneath.
    const made = groups.map((group) =>
      segmentFor(group.name, FbxEdits.apart(geometry, group.faces)));
    // A piece of a panel is still a part in its own right, and goes out as one.
    if (part.segment.panel) for (const segment of made) segment.panel = true;
    const next = [];
    for (const segment of currentSegments()) {
      if (segment === part.segment) next.push(...made);
      else next.push(segment);
    }
    applyEdit(next, `Split ${part.name} into ${made.length} `
      + `${by === 'material' ? 'materials' : 'pieces'}.`);
    // Leave the largest of them picked, so it is clear where the part went.
    setSelectedPart(partTable.findIndex((entry) => entry.segment === made[0]));
  }

  /**
   * Which end of the car the person looking has said is the front.
   *
   * Only where they have said it: a model turned by hand until its nose shows
   * has had its front pointed out, and one left as it opened has not. The view
   * is from a corner, so it shows one end whichever axis the car is long on,
   * and the answer is that end for each of them.
   */
  function facingByHand() {
    if (!heading) return null;
    const [x, z] = [[1, 1], [1, -1], [-1, -1], [-1, 1]][heading];
    // A Z-up file is stood up by sending its Y away from the camera.
    const shown = dom.upSelect.value === 'z' ? [x, -z, 0] : [x, 0, z];
    return shown.map((sign, axis) => (flips[axis] ? -sign : sign));
  }

  /**
   * Cut bodywork into its panels: the whole car's, or only the parts picked.
   *
   * For the whole car the bodywork is found rather than asked for — it is the
   * paint that covers most of what can be seen — and panels already cut are
   * left alone, so asking twice does nothing the second time.
   *
   * What comes out are parts like any other, to be renamed, repainted, merged
   * or deleted. The one difference is the export: pieces of an ordinary split
   * go out as one mesh under the node they came from, and a panel is given a
   * node of its own, since a door that cannot be found is a door nobody can
   * open.
   */
  async function splitPanels(indices = null) {
    if (!builtPieces || !partTable.length) return;
    const before = segments;
    setStatus('Looking for the panels…');
    await nextFrame();
    // Another file or another edit may have arrived while the page was drawn.
    if (!builtPieces || segments !== before) return;

    const shown = partTable.map((part, index) => ({ part, index }))
      .filter(({ part }) => part.segment && !part.hidden);
    const gathered = shown.map(({ part }) => partGeometry(part.segment));
    const pieces = gathered.map(({ piece }, at) => {
      const { part } = shown[at];
      const worn = part.segment.material;
      return { ...(worn == null ? piece : FbxEdits.paint(piece, worn)), name: part.name };
    });
    const picked = indices ? shown.map((_, at) => at)
      .filter((at) => indices.includes(shown[at].index)) : null;
    if (picked && !picked.length) return;
    const clear = (slot) => {
      const entry = currentPalette[slot];
      return !!entry && (entry.opacity < 0.95 || entry.transmission > 0.05
        || /glass|window|windscreen|vitre|verre/i.test(entry.name || ''));
    };
    const found = FbxPanels.find(pieces, {
      up: dom.upSelect.value === 'z' ? 2 : 1,
      facing: facingByHand(),
      mirrored: flips.filter(Boolean).length % 2 === 1,
      clear,
      nameOf: nameOfSlot,
      only: picked,
      skip: shown.map((_, at) => at).filter((at) => shown[at].part.segment.panel),
      taken: partTable.map((part) => part.name),
      edits: FbxEdits,
    });

    const smoothed = subdivisionLevel > 0
      ? ' Smoothing rounds off the folds this cuts along — turn it down and try again.' : '';
    if (!found.cuts.length) {
      const what = picked
        ? (picked.length === 1 ? `${shown[picked[0]].part.name} is` : 'Each part picked is')
        : 'Every painted part is';
      setStatus(`${what} one panel already, or its shut lines are drawn on rather `
        + `than modelled — nothing to cut along.${smoothed}`, 'warn');
      return;
    }

    const madeOf = new Map();
    let count = 0;
    for (const { which, panels, rest } of found.cuts) {
      const { segment, name } = shown[which].part;
      const cutOut = (called, faces) => {
        const made = segmentFor(called, FbxEdits.apart(gathered[which], faces));
        if (segment.material != null) made.material = segment.material;
        return made;
      };
      const made = panels.map((panel) => {
        const one = cutOut(panel.name, panel.faces);
        one.panel = true;
        return one;
      });
      count += made.length;
      // What is left keeps the name and the node: it is the part, less its paint.
      if (rest) {
        const left = cutOut(segment.name || (segment.cuts ? name : null), rest);
        if (segment.panel) left.panel = true;
        made.push(left);
      }
      madeOf.set(segment, made);
    }
    setSelection([]);
    applyEdit(currentSegments().flatMap((segment) => madeOf.get(segment) || [segment]),
      `Cut ${found.cuts.length === 1 ? shown[found.cuts[0].which].part.name
        : `${found.cuts.length} parts`} into ${count} panels.`
      + (found.frame.why === 'guess' ? ' Nothing says which end is the front, so front and rear'
        + ' may be swapped — undo, turn the model to face you, and cut again.' : '') + smoothed);
    if (picked) {
      const first = madeOf.get(shown[found.cuts[0].which].part.segment)[0];
      setSelectedPart(partTable.findIndex((entry) => entry.segment === first));
    }
  }

  /**
   * Several parts as one.
   *
   * The inverse of a split, and it reaches further than one: a split can only
   * give back pieces of the mesh it cut, while a merge joins parts the file
   * never had together. Nothing moves — what is on screen is already in world
   * space, so the join is a copy of triangles that already agree — and nothing
   * is welded: two parts that meet keep both their surfaces.
   *
   * What it costs is the two things a part gets from the node that placed it.
   * A merge is filed under none of them, so the assignment does not remember
   * what it wears; and it is placed by none of them, so a clip that moved one
   * of the parts it was made of no longer reaches it. The second is said in
   * the status where a clip is on, since that is when it shows.
   */
  function mergeParts(indices) {
    const chosen = (indices || [])
      .map((index) => partTable[index])
      .filter((part) => part && part.segment);
    if (!builtPieces) return;
    /* Saying so rather than doing nothing. A merge is the one edit here that
     * needs more than the part under the mouse, and the way to pick a second
     * one is a held key — which nothing on screen would otherwise mention. */
    if (chosen.length < 2) {
      setStatus(chosen.length
        ? `${chosen[0].name} is the only part picked — ctrl-click another to `
          + 'merge it with this one.'
        : 'Nothing is picked — click a part, then ctrl-click another to merge them.',
      'warn');
      return;
    }
    // Cut by cut, so merging a merge is a merge of everything underneath
    // rather than a merge holding a merge: what a cut is stays flat.
    const cuts = chosen.flatMap((part) => cutsOf(part.segment));
    const name = `${chosen[0].name} + ${chosen.length - 1}`;
    const merged = mergedSegment(name, cuts);
    const gone = new Set(chosen.map((part) => part.segment));
    const next = [];
    for (const segment of currentSegments()) {
      if (!gone.has(segment)) next.push(segment);
      // In the place the first of them held, so the list keeps its order.
      else if (segment === chosen[0].segment) next.push(merged);
    }
    const triangles = chosen.reduce((sum, part) => sum + part.triangles, 0);
    applyEdit(next, `Merged ${chosen.length} parts into ${name} — `
      + `${triangles.toLocaleString()} triangles.`
      + (clipWorn ? ' A merge is placed by no one node, so the clip that is on'
        + ' no longer moves it.' : ''));
    setSelectedPart(partTable.findIndex((entry) => entry.segment === merged));
  }

  /** Put a merged part back into the parts it was made of. */
  function unmergePart(index) {
    const part = partTable[index];
    if (!part || !part.segment || !part.segment.cuts) return;
    // Each cut kept the name it went by and what it was wearing, so what comes
    // out is what went in — not a numbered set of pieces.
    const made = part.segment.cuts.map((cut) => {
      const segment = newSegment(cut.source, cut.name, cut.faces, cut.material);
      if (cut.panel) segment.panel = true;
      return segment;
    });
    const next = [];
    for (const segment of currentSegments()) {
      if (segment === part.segment) next.push(...made);
      else next.push(segment);
    }
    applyEdit(next, `${part.name} put back into ${made.length} parts.`);
    setSelection(made
      .map((segment) => partTable.findIndex((entry) => entry.segment === segment))
      .filter((at) => at >= 0));
  }

  /**
   * Call a part something else.
   *
   * The name belongs to the segment and not to the file: nothing here rewrites
   * the record the model was read from, and the way back is Ctrl+Z like any
   * other edit. What it does reach is the export, which writes the new name on
   * the node — and that is the point of it, since a name is what a car's own
   * config, the animations beside it and the game itself look a part up by.
   *
   * Cleared, it goes back to whatever it was called before: the file's name for
   * a whole part, and for a piece of a split the numbered one it was given.
   */
  function renamePart(index, value) {
    const part = partTable[index];
    if (!part || !part.segment) return;
    const wanted = String(value == null ? '' : value).trim().slice(0, 120);
    // Typed and left as it was found is not an edit; put the field back in case
    // it was only whitespace that differed.
    if (wanted === part.name) { setSelectedPart(index); return; }

    const was = part.segment;
    const made = { ...was };
    if (wanted) {
      // What it was called before, so that clearing the field can give it back.
      if (!made.renamed) made.was = was.name === undefined ? null : was.name;
      made.name = wanted;
      made.renamed = true;
    } else {
      made.name = made.renamed ? (made.was === undefined ? null : made.was) : null;
      delete made.renamed;
      delete made.was;
    }
    const next = currentSegments().map((segment) => (segment === was ? made : segment));

    /* Two things worth saying while saying the rename. A name is how a part is
     * found by everything downstream, so two parts sharing one is worth
     * knowing; and a piece of a split has no node of its own to carry a name
     * out on, since the pieces go out as one mesh under the node they were cut
     * from. */
    const clash = wanted && partTable.some((entry, at) => at !== index && entry.name === wanted);
    const shared = wanted && !was.cuts && !was.panel
      && currentSegments().filter((one) => (
        !one.cuts && !one.panel && one.source === was.source)).length > 1;
    applyEdit(next, (wanted
      ? `${part.name} is now called ${wanted}.`
      : `${part.name} goes back to ${made.name || 'the name the file gave it'}.`)
      + (clash ? ' Another part is called that too.' : '')
      + (shared ? ' It is one piece of a split, so the export keeps the file’s'
        + ' name on the node the pieces share.' : ''));
    setSelectedPart(partTable.findIndex((entry) => entry.segment === made));
  }

  /**
   * Give a part a different material.
   *
   * The whole part takes it — a part wearing several materials is one part,
   * and this is what it wears now. To repaint only some of it, split it by
   * material first and assign to the piece.
   */
  function assignMaterial(index, slot) {
    const part = partTable[index];
    if (!part || !part.segment) return;
    const name = nameOfSlot(slot);
    const next = currentSegments().map((segment) => (segment === part.segment
      ? { ...segment, material: slot } : segment));
    applyEdit(next, `${part.name} wears ${name}.`);
    setSelectedPart(index);
  }

  /** Put the part back in whatever the file dressed it in. */
  function unassignMaterial(index) {
    const part = partTable[index];
    if (!part || !part.segment || part.segment.material == null) return;
    const next = currentSegments().map((segment) => (segment === part.segment
      ? { ...segment, material: null } : segment));
    applyEdit(next, `${part.name} is back in the file's own materials.`);
    setSelectedPart(index);
  }

  /**
   * A material that is not in the file, added to the palette and put on the
   * part that asked for it.
   *
   * It starts as a plain mid-grey rather than a copy of what the part wore, so
   * that adding one shows: the Materials tab is where it becomes what it needs
   * to be, and it is edited there like any other.
   */
  /** A plain material of our own, under a name the file has not used. */
  function newMaterial(name) {
    const colour = [0.55, 0.55, 0.55];
    return {
      name,
      uid: null,
      mapKey: mapKeyOf(null, name),
      colour: colour.slice(),
      specular: [0.04, 0.04, 0.04],
      roughness: 0.4,
      opacity: 1,
      metallic: 0,
      emissive: [0, 0, 0],
      alphaMode: null,
      alphaCutoff: null,
      // Nothing in the file to go back to, so its own values stand as that.
      fromFile: {
        name,
        colour: colour.slice(),
        base: colour.slice(),
        specular: [0.04, 0.04, 0.04],
        emissive: [0, 0, 0],
        roughness: 0.4,
        opacity: 1,
        metallic: 0,
        alphaMode: null,
        alphaCutoff: null,
      },
      texture: null,
      textures: {},
      layer: -1,
    };
  }

  function addMaterial(index) {
    if (!builtPieces) return;
    /* Both names of everything already here, and every name the assignment has
     * settings under. A material restored from an assignment goes by one name
     * and is filed under another, and taking the one it is filed under would
     * make the two of them one material: same origin, same settings, merged
     * into a single row, and nothing to show for the click. */
    const taken = new Set(Object.keys(materialOverrides));
    for (const material of [...builtPieces.palette, ...extraMaterials]) {
      taken.add(material.name);
      taken.add(originOf(material));
    }
    let name = 'New material';
    for (let n = 2; taken.has(name); n++) name = `New material ${n}`;
    // Kept beyond an undo so that the slots handed out earlier keep pointing
    // at the same material; how many count is what undo puts back.
    extraMaterials = extraMaterials.slice(0, extraCount);
    // That it was made here is written down when the edit is remembered,
    // along with everything else the scene now holds.
    extraMaterials.push(newMaterial(name));
    const slot = builtPieces.palette.length + extraMaterials.length - 1;

    const part = partTable[index];
    const next = part && part.segment
      ? currentSegments().map((segment) => (segment === part.segment
        ? { ...segment, material: slot } : segment))
      : currentSegments();
    applyEdit({ segments: next, extras: extraMaterials.length },
      `Added ${name}${part ? ` and put it on ${part.name}` : ''} `
      + '— the Materials tab is where to colour it.');
    if (index >= 0) setSelectedPart(index);
  }

  /**
   * What a material read out of the file is called now. A part carries the
   * names it was built with, and a rename must not make it look like the part
   * wears something that is no longer there.
   */
  function shownMaterial(name) {
    const set = materialOverrides[name];
    return set && typeof set.name === 'string' && set.name ? set.name : name;
  }

  /** What the material in a slot is called, for naming a split. */
  function nameOfSlot(slot) {
    const entry = currentPalette[slot]
      || (builtPieces && builtPieces.palette.concat(extraMaterials)[slot]);
    return (entry && entry.name) || `material ${slot}`;
  }

  function undoEdit() {
    if (!history.past.length) return;
    history.future.push(snapshot());
    restore(history.past.pop());
    setSelectedPart(-1);
    refreshEdited(edited() ? 'Undone.' : 'Back to the scene as the file holds it.');
  }

  function redoEdit() {
    if (!history.future.length) return;
    history.past.push(snapshot());
    restore(history.future.pop());
    setSelectedPart(-1);
    refreshEdited('Redone.');
  }

  function restoreAll() {
    if (!edited()) return;
    setSelectedPart(-1);
    applyEdit({ segments: baseSegments, extras: baseExtras },
      'Every part put back, as the file and its assignment have it.');
  }

  /**
   * Join up the pieces of things: all over the car, or round the parts given.
   *
   * Which go together is `FbxGroups`' to say, and joining them is a merge like
   * one made by hand - the same segment, taken apart again by the same button
   * - only made for every group at once, so that one undo takes back the lot.
   */
  function groupParts(indices = null) {
    if (!builtPieces || !partTable.length) return;
    const shown = partTable.map((part, index) => ({ part, index }))
      .filter(({ part }) => part.segment && !part.hidden);
    const pieces = shown.map(({ part }) => ({
      ...partGeometry(part.segment).piece, name: part.name }));
    const picked = indices ? shown.map((_, at) => at)
      .filter((at) => indices.includes(shown[at].index)) : null;
    if (picked && !picked.length) return;
    const frame = FbxPanels.frameOf(pieces, {
      up: dom.upSelect.value === 'z' ? 2 : 1,
      facing: facingByHand(),
      mirrored: flips.filter(Boolean).length % 2 === 1,
    });
    const found = FbxGroups.find(shown.map(({ part }, at) => ({
      name: part.name,
      materials: part.materials,
      triangles: part.triangles,
      min: pieces[at].min,
      max: pieces[at].max,
    })), {
      frame,
      within: FbxPanels.within,
      only: picked,
      // A panel was cut out on purpose, and a group already made is not half of
      // another - unless it is the one that was picked.
      skip: shown.map((_, at) => at).filter((at) => !(picked && picked.includes(at))
        && (shown[at].part.segment.panel || (!picked && shown[at].part.segment.cuts))),
      taken: partTable.map((part) => part.name),
    });
    if (!found.length) {
      setStatus(picked
        ? `Nothing beside ${picked.length === 1 ? shown[picked[0]].part.name : 'the picked parts'}`
          + ' wears the same material, or what does runs on across the car — nothing to group.'
        : 'No part here is in pieces that lie together and wear one material — nothing to group.'
          + ' To gather what is round one part, pick it and press Group.', 'warn');
      return;
    }

    const joined = new Map(); // the first of each group -> what stands in its place
    const gone = new Set();
    for (const { which, name } of found) {
      const segmentsIn = which.map((at) => shown[at].part.segment);
      joined.set(segmentsIn[0], mergedSegment(name, segmentsIn.flatMap(cutsOf)));
      segmentsIn.forEach((segment) => gone.add(segment));
    }
    const first = joined.get(shown[found[0].which[0]].part.segment);
    const next = currentSegments().flatMap((segment) => (
      joined.has(segment) ? [joined.get(segment)] : (gone.has(segment) ? [] : [segment])));
    const named = found.slice(0, 4).map(({ name }) => name).join(', ');
    setSelection([]);
    applyEdit(next, `Grouped ${gone.size.toLocaleString()} parts into ${found.length === 1 ? 'one' : found.length} — ${named}`
      + (found.length > 4 ? ` and ${found.length - 4} more.` : '.')
      + (frame.why === 'guess' ? ' Nothing says which end is the front, so front and rear'
        + ' may be swapped — undo, turn the model to face you, and group again.' : '')
      + (clipWorn ? ' A group is placed by no one node, so the clip that is on'
        + ' no longer moves it.' : ''));
    if (picked) setSelectedPart(partTable.findIndex((entry) => entry.segment === first));
  }

  /** Offer the edit controls only where they mean something. */
  function updateEditControls() {
    const part = selectedPart >= 0 ? partTable[selectedPart] : null;
    const splittable = !!(part && part.segment && builtPieces);
    /* Offered from the first part picked rather than the second, though it
     * takes two. A control that is dead until a gesture nobody has been told
     * about is one that reads as broken: pressed with one part picked it says
     * what the second would take, which is the only place that gets said. */
    const mergeable = selectedParts.length > 0 && !!builtPieces
      && selectedParts.every((index) => partTable[index] && partTable[index].segment);
    dom.partMerge.disabled = !mergeable;
    dom.partMerge.title = selectedParts.length > 1
      ? `Join the ${selectedParts.length} picked parts into one (J)`
      : 'Join several parts into one — ctrl-click another part to pick it too (J)';
    /* A merged part comes apart into what it was made of rather than into
     * pieces of itself, and the button says which of the two it is about to
     * do — the edit is not the same one under a different name. */
    const joined = !!(part && part.segment && part.segment.cuts);
    dom.partSplit.textContent = joined ? 'Unmerge' : 'Split';
    dom.partSplit.title = joined
      ? 'Put this part back into the parts it was merged from (S)'
      : 'Cut this part into the loose pieces it is made of (S)';
    dom.partSplit.disabled = !splittable;
    dom.partSplitMaterial.disabled = !splittable
      || (part.materials || []).length < 2;
    dom.partSplitPanels.disabled = !splittable;
    dom.splitPanels.disabled = !builtPieces || !partTable.length;
    dom.groupParts.disabled = !builtPieces || partTable.length < 2;
    dom.partGroup.disabled = !splittable || partTable.length < 2;
    dom.partDelete.disabled = !part;
    dom.partMaterial.disabled = !splittable;
    /* One part at a time has a name; several picked have a count instead. A
     * field that will not take a word is worth a reason, since the way out of
     * it — click one part on its own — is not what a dead box suggests. */
    dom.partName.disabled = !part || selectedParts.length > 1;
    dom.partName.title = selectedParts.length > 1
      ? `${selectedParts.length} parts are picked — click one on its own to rename it`
      : 'What this part is called — Enter to keep it, Escape to leave it';
    fillMaterialChoices(part);
    const steps = (button, held, word, key) => {
      button.disabled = !held.length || !builtPieces;
      button.title = held.length
        ? `${word} — ${held.length} step${held.length === 1 ? '' : 's'} (${key})`
        : `Nothing to ${word.toLowerCase()} (${key})`;
    };
    steps(dom.undo, history.past, 'Undo', 'Ctrl+Z');
    steps(dom.redo, history.future, 'Redo', 'Ctrl+Y');
    dom.restoreAll.disabled = !edited();
  }

  /**
   * The materials a part could wear: one entry per material rather than one
   * per slot, since a file gives every part its own copy of the same few.
   */
  function fillMaterialChoices(part) {
    const worn = part && part.segment ? part.segment.material : null;
    const own = ((part && part.materials) || []).map(shownMaterial);
    // What the list should be sitting on: the material given by hand, or the
    // one the file gave it where there is only one to name.
    let chosen = -1;
    if (worn != null && currentPalette[worn]) chosen = currentPalette[worn].group;
    else if (own.length === 1) {
      const group = materialGroups.find((entry) => entry.name === own[0]);
      chosen = group ? group.index : -1;
    }
    const first = worn != null ? 'as the file has it'
      : (own.length > 1 ? `${own.length} materials` : '—');
    const options = [{ value: '', label: first }];
    for (const group of materialGroups) {
      options.push({ value: String(group.slots[0]), label: group.name, group: group.index });
    }
    options.push({ value: 'new', label: '+ new material' });

    const shape = options.map((o) => `${o.value}:${o.label}`).join('|');
    if (dom.partMaterial.dataset.shape !== shape) {
      dom.partMaterial.innerHTML = '';
      for (const option of options) {
        const element = document.createElement('option');
        element.value = option.value;
        element.textContent = option.label;
        dom.partMaterial.appendChild(element);
      }
      dom.partMaterial.dataset.shape = shape;
    }
    const wearing = chosen >= 0
      ? options.find((option) => option.group === chosen) : null;
    dom.partMaterial.value = wearing ? wearing.value : '';
    dom.partMaterial.title = part && worn != null
      ? `Wearing ${nameOfSlot(worn)} — assigned here, not in the file`
      : 'The material this part wears';
  }

  /** The report, with whatever has been done to the scene since it was read. */
  function renderReport() {
    if (!currentAnalysis) return;
    currentAnalysis.edits = editSummary();
    dom.panel.innerHTML = FbxReport.render(currentAnalysis);
  }

  /* -------------------------------------------------------------- geometry */

  /**
   * Decide which axis points up, preferring the file's declaration but
   * overriding it when the vertex data clearly disagrees: a model resting on a
   * ground plane has its minimum at zero along the up axis.
   */
  function guessUpAxis(min, max, declared) {
    const score = (i) => {
      const extent = max[i] - min[i];
      return extent > 0 ? Math.abs(min[i]) / extent : Infinity;
    };
    const scores = [0, 1, 2].map(score);
    const best = scores.indexOf(Math.min(...scores));
    const declaredIndex = declared === 'z' ? 2 : 1;
    if ((best === 1 || best === 2) && scores[best] < 0.05 && scores[declaredIndex] > 0.2) {
      return { axis: best === 2 ? 'z' : 'y', fromGeometry: true };
    }
    return { axis: declared, fromGeometry: false };
  }

  /* Which way up a file is drawn is remembered per file: the declaration is
   * often wrong, the geometry is only a guess, and correcting the same model
   * on every open is worse than either. */
  const upAxisKey = (name) => `fbxtool:upaxis:${name || 'unnamed'}`;

  function rememberUpAxis(axis) {
    if (!currentDoc) return;
    try {
      window.localStorage.setItem(upAxisKey(currentDoc.fileName), axis);
    } catch (error) {
      /* Storage can be unavailable; the choice still holds for the session. */
    }
  }

  function recallUpAxis(fileName) {
    try {
      const saved = window.localStorage.getItem(upAxisKey(fileName));
      return saved === 'y' || saved === 'z' ? saved : null;
    } catch (error) {
      return null;
    }
  }

  /* Which axes are mirrored, remembered the same way and for the same reason:
   * a model that arrives handed the wrong way round arrives that way every
   * time, and the fix should not have to be found again.
   *
   * A mirror is not a view setting. It is written into the export, on the root
   * node's matrix beside the up axis and the units � so what leaves is what is
   * on screen, and nothing downstream has to be told about it. */
  const AXES = ['x', 'y', 'z'];
  let flips = [false, false, false];

  const flipKey = (name) => `fbxtool:flip:${name || 'unnamed'}`;

  function rememberFlips() {
    if (!currentDoc) return;
    try {
      const on = AXES.filter((_, i) => flips[i]).join('');
      if (on) window.localStorage.setItem(flipKey(currentDoc.fileName), on);
      else window.localStorage.removeItem(flipKey(currentDoc.fileName));
    } catch (error) {
      /* Storage can be unavailable; the choice still holds for the session. */
    }
  }

  function recallFlips(fileName) {
    try {
      const saved = window.localStorage.getItem(flipKey(fileName)) || '';
      return AXES.map((axis) => saved.includes(axis));
    } catch (error) {
      return [false, false, false];
    }
  }

  /* Which way round a model is looked at, remembered per file for the third
   * time and the same reason: nothing in the file says which end is the front,
   * so a car laid out across the format's idea of forward opens showing its
   * back, and it will do so again tomorrow.
   *
   * Unlike a mirror this is not written into the export. Turning the camera
   * round leaves the model exactly where the file put it. */
  let heading = 0;

  const headingKey = (name) => `fbxtool:heading:${name || 'unnamed'}`;

  function rememberHeading() {
    if (!currentDoc) return;
    try {
      if (heading) window.localStorage.setItem(headingKey(currentDoc.fileName), String(heading));
      else window.localStorage.removeItem(headingKey(currentDoc.fileName));
    } catch (error) {
      /* Storage can be unavailable; the choice still holds for the session. */
    }
  }

  function recallHeading(fileName) {
    try {
      const saved = Number(window.localStorage.getItem(headingKey(fileName)));
      return Number.isInteger(saved) && saved > 0 && saved < 4 ? saved : 0;
    } catch (error) {
      return 0;
    }
  }

  /* Whether a game's own material model is used, remembered per file the way
   * the up axis, the mirrors and the heading are.
   *
   * Per file rather than globally, because it is a fact about the file: a car
   * reopened after being looked at the other way should come back the way it
   * was left, and a `.blend` opened after a car should not inherit a switch
   * that means nothing to it.
   *
   * On by default where the file states a game's material at all — the whole
   * point of the switch is that the game's own reading is the better one for a
   * car, and off is the escape hatch and the comparison. */
  const shadersKey = (name) => `fbxtool:shaders:${name || 'unnamed'}`;

  function rememberShaders() {
    if (!currentDoc) return;
    try {
      window.localStorage.setItem(shadersKey(currentDoc.fileName),
        dom.shadersToggle.checked ? 'on' : 'off');
    } catch (error) {
      /* Storage can be unavailable; the choice still holds for the session. */
    }
  }

  function recallShaders(fileName) {
    try {
      return window.localStorage.getItem(shadersKey(fileName)) !== 'off';
    } catch (error) {
      return true;
    }
  }

  /**
   * Whether the palette holds a game's material, and the switch that says so.
   *
   * Hidden for every file that states none — a `.blend`, an `.obj`, an `.fbx`
   * that came from neither — since a switch with nothing to switch to is worse
   * than no switch. Unticked with it, so that what the exporter reads is what
   * the toolbar shows.
   */
  function applyShaders(palette) {
    const has = (palette || []).some((entry) => entry && entry.ac);
    dom.shadersLabel.hidden = !has;
    if (!has) dom.shadersToggle.checked = false;
    else if (currentDoc) dom.shadersToggle.checked = recallShaders(currentDoc.fileName);
    viewer.setAcShaders(has && dom.shadersToggle.checked);
    return has;
  }

  /** Whether a car is being written as the game states it rather than derived. */
  const shadersOn = () => !dom.shadersLabel.hidden && dom.shadersToggle.checked;

  /** Put the heading on the camera and on the button that says so. */
  function applyHeading() {
    viewer.setHeading(heading);
    if (dom.turnButton) dom.turnButton.setAttribute('aria-pressed', heading ? 'true' : 'false');
  }

  /** Put the mirrors on the model and on the buttons that say so. */
  function applyFlips() {
    viewer.setFlips(flips);
    dom.flipButtons.forEach((button, axis) => {
      if (button) button.setAttribute('aria-pressed', flips[axis] ? 'true' : 'false');
    });
  }

  /**
   * Choose the up axis for a freshly built mesh and put the viewer on it —
   * unless the axis on screen was picked by hand, which outranks both the
   * file's declaration and our reading of the geometry. Files get this wrong
   * often enough that having the answer undone by a rebuild is worse than
   * guessing again.
   */
  function applyUpAxis(mesh) {
    if (upAxisChosen) {
      viewer.setUpAxis(dom.upSelect.value);
      return { axis: dom.upSelect.value, fromGeometry: false, byHand: true };
    }
    // A .blend has no axis declaration — Blender is natively Z-up — so there
    // is nothing to disagree with there.
    const declared = currentAnalysis.globalSettings.upAxis
      || (currentDoc.format === 'blend' ? '+Z' : null);
    const declaredAxis = (declared || '+Y').includes('Z') ? 'z' : 'y';
    const chosen = guessUpAxis(mesh.min, mesh.max, declaredAxis);
    dom.upSelect.value = chosen.axis;
    viewer.setUpAxis(chosen.axis);
    return chosen;
  }

  /* ------------------------------------------------------------- materials */

  /**
   * How to find an object a connection names, rebuilt with each file.
   *
   * FBX 7.x addresses objects by UID and 6.x by name, with the class after a
   * separator, so connections carry numbers in one and strings in the other.
   */
  let objectIndex = emptyIndex();

  function emptyIndex() {
    return { keyOf: () => null, resolve: () => undefined };
  }

  function buildObjectIndex(objects) {
    const byKey = new Map();
    const keyOf = (obj) => (obj && obj.uid !== null && obj.uid !== undefined
      ? obj.uid : (obj ? obj.name : null));
    for (const obj of objects) {
      const key = keyOf(obj);
      if (key !== null && key !== '' && !byKey.has(key)) byKey.set(key, obj);
      // A 6.x name is only unique within its class — one Ferrari has a Video
      // and a Texture both called BM — so index the class-qualified name too.
      const qualified = `${obj.name}\u0000\u0001${obj.className || obj.nodeType}`;
      if (!byKey.has(qualified)) byKey.set(qualified, obj);
    }
    return {
      keyOf,
      resolve: (value) => {
        if (typeof value !== 'string') return byKey.get(value);
        return byKey.get(value) || byKey.get(FbxAnalyze.splitObjectName(value)[0]);
      },
    };
  }

  /**
   * Start a file in the mode that suits it — clay when it has no colours of
   * its own — but never take the choice back once it has been made, or
   * smoothing and dropped textures would keep resetting it.
   */
  function defaultShadingMode(hasColours) {
    if (modeChosen) return;
    dom.modeSelect.value = hasColours ? '0' : '2';
    viewer.setMode(Number(dom.modeSelect.value));
  }

  /** Build whatever is on screen again, after a setting that changes the mesh. */
  function redraw() {
    // Whatever is on screen is rebuilt where the camera already is. A scene is
    // what is showing whenever no single geometry was picked, however few
    // parts it has.
    if (currentGeometry) return showGeometry(currentGeometry, { keepCamera: true });
    if (sceneParts.length) return showScene({ keepCamera: true });
    return Promise.resolve();
  }

  /** A measurement with enough digits to be worth reading: a model a fifth of
   *  a unit across should not be reported as "0.0". */
  const measure = (size) => size
    .map((v) => v.toFixed(Math.abs(v) >= 1 ? 1 : 3))
    .join(' × ');

  /** What the viewport should say about smoothing, if anything. */
  function smoothingNote(mesh) {
    if (!(subdivisionLevel > 0 && mesh && mesh.triangleCount)) {
      return heldBackSmoothing
        ? ` · not smoothed — the file asks for ×${heldBackSmoothing}, which is more`
          + ' than is worth drawing unasked; turn it up if your card can take it' : '';
    }
    return ` · smoothed ×${subdivisionLevel}`
      + (heldBackSmoothing ? ` of the ×${heldBackSmoothing} the file asks —`
        + ' turn it up if your card can take it' : '')
      + (unsmoothedParts ? ` · ${unsmoothedParts} too large to smooth` : '');
  }

  /**
   * What became of the maps that did not arrive, in the words that fit.
   *
   * A file nobody supplied is answered by supplying it, and saying so is
   * useful.  A file that is sitting in the folder and will not decode is a
   * different thing, and telling someone to drop in what they have already
   * dropped in reads as the tool not knowing what it has been given.
   */
  function textureNote(textures) {
    let text = '';
    if (textures.missing.length) {
      text += ` · missing: ${textures.missing.join(', ')}`
        + ' — drop the folder in, or use Open folder';
    }
    if ((textures.unreadable || []).length) {
      text += ` · supplied but unreadable: ${textures.unreadable.join(', ')}`
        + ' — save as PNG or JPEG';
    }
    if ((textures.blank || []).length) {
      text += ` · blank, so dropped: ${textures.blank.join(', ')}`
        + ' — the flat factor beside it is drawn instead';
    }
    return text;
  }

  /** How many of a palette's materials the file marks as see-through.
   *
   * Either way it said so: how much of the surface is there, and how much of
   * the light goes through what is. Glass is routinely written as the second
   * over a surface that is fully the first.
   */
  function seeThrough(palette) {
    const count = palette.filter(
      (m) => m.opacity * (1 - (m.transmission || 0)) < 0.996).length;
    return count ? ` · ${count} see-through` : '';
  }

  /* --------------------------------------------------- material assignment */

  /** Triangles drawn with each palette slot, for sorting the material list. */
  function trianglesPerSlot(mesh, size) {
    const counts = new Array(size).fill(0);
    if (!mesh || !mesh.materials) return counts;
    // One value per vertex, three to a triangle.
    for (let i = 0; i < mesh.materials.length; i += 3) {
      const slot = Math.round(mesh.materials[i]);
      if (slot >= 0 && slot < size) counts[slot]++;
    }
    return counts;
  }

  /**
   * Group a freshly built palette by material, fold in the user's assignment,
   * upload it and list it in the sidebar.
   */
  function installPalette(palette, mesh) {
    currentPalette = palette;
    currentMesh = mesh;
    dom.exportGltf.disabled = !mesh || !mesh.triangleCount;
    // The skin's paint under the user's own edits and over the file's: a car
    // wears what it was given until somebody says otherwise.
    paintFromSkin(palette);
    finishFromConfig(palette);
    // Settings first, grouping second: a renamed material has to be grouped
    // and sorted under the name it now goes by.
    FbxPalette.apply(palette, materialOverrides);
    // Before the palette is uploaded, so the first frame is drawn the way the
    // file will be written.
    applyShaders(palette);
    slotTriangles = trianglesPerSlot(mesh, palette.length);
    materialGroups = FbxPalette.groups(palette, slotTriangles);
    viewer.setPalette(palette);
    renderMaterials();
  }

  /**
   * Put the colour a skin states on the material it names.
   *
   * A skin's `cm_skin.json` gives the paint as `#AARRGGBB` and its
   * `ext_config.ini` says which of the car's materials that paint is —
   * `booody_aooo` on an Audi S8, which is the name somebody typed once and
   * the game has used ever since. Both are the skin's own, so a car and the
   * folder it came in are enough; nothing here needs the game installed.
   *
   * A skin that says its paint is off keeps the colour in its texture instead,
   * and one whose config was copied from another car names a material this one
   * has not got. Neither is painted over — they still bring their pictures.
   */
  function paintFromSkin(palette) {
    /* Keyed by the name folded down, since the two spellings meeting here
     * come from different files and need not agree on case: a config saying
     * `carpaint03` and a model wearing `carPaint03` are the same material,
     * and matched letter for letter the car simply stays unpainted. */
    const paints = new Map(((wearing && wearing.paints) || [])
      .map((paint) => [String(paint.material).toLowerCase(), paint]));
    for (const entry of palette) {
      const file = entry.fromFile;
      if (!file) continue;
      // What the car was before any skin went on, so taking one off puts it
      // back rather than leaving the last one's colour behind.
      if (!entry.unpainted) {
        entry.unpainted = { colour: file.colour.slice(), base: file.base.slice(),
          tint: entry.tintTexture === true };
      }
      const paint = paints.get(String(file.name).toLowerCase());
      if (paint) {
        /* The paint goes on over what the material already was, rather than
         * in place of it. A car's body states how much of the light it takes
         * the same as every other material does — an Audi's is 0.4 and 0.4,
         * three-quarters of a plainly lit surface — and a skin says what
         * colour it is, not how bright. Taken as a replacement, painting a
         * car white makes it brighter than the car it was painted on. */
        const weight = entry.unpainted.colour;
        /* And at the brightness the file states for it, which is part of the
         * colour rather than a finish on top of it. A Jaguar C-X75's Silver
         * states `#FFFFFF` and 0.66, and the two together are what silver is;
         * the white alone is a different car. */
        const scale = typeof paint.scale === 'number' ? paint.scale : 1;
        /* And undone the way the thing it came from is written. A paint a
         * config states is the game's own multiplier and is the number it
         * says; a colour read off a livery chip is a picture of a swatch and
         * is a display colour. Read the first through the sRGB curve and a
         * Mercedes GL63's carmine — `#5E0000` — arrives at a third of itself
         * and the car comes out a dusty mauve. */
        const stated = paint.picture
          ? FbxPalette.fromHex(paint.hex) : FbxPalette.fromStatedHex(paint.hex);
        const colour = stated
          .map((c, at) => c * scale * (weight[at] === undefined ? 1 : weight[at]));
        file.colour = colour.slice();
        file.base = colour.slice();
        /* And it tints the texture rather than replacing it.
         *
         * The map under a car's paint is the panels in white on black — an
         * Audi's `Skin_00.dds` is exactly that — because the colour is what
         * the game multiplies through it. Replaced by the colour the shut
         * lines and the badge go with it; replaced by the map the car is
         * white whichever skin is on. */
        entry.tintTexture = true;
      } else {
        file.colour = entry.unpainted.colour.slice();
        file.base = entry.unpainted.base.slice();
        // Back to whichever way round the file itself said, which for a
        // game's material is through the picture either way.
        entry.tintTexture = entry.unpainted.tint;
      }
    }
  }

  /**
   * Put what the car's config says its surfaces are made of on them.
   *
   * `Reflectance`, `Smoothness` and `Metalness` are the three numbers this
   * viewer already has a slot for, and on a Custom Shaders Patch car they are
   * where the material lives. What the `.kn5` carries is the same surface as
   * it was before the author moved the description out to `[Material_Metal]`
   * and the rest — so read from the model alone a car is read as the car it
   * used to be, and the chrome it was given comes back as plastic.
   *
   * The skin's own config over the car's, the same way a paint is, and the
   * whole thing undone from `unfinished` each time so that taking a skin off
   * puts back what was underneath rather than leaving the last one's.
   *
   * A metalness has to be split into the two halves the shader shades with,
   * since a metal has no diffuse of its own and reflects its own colour. That
   * is the same arithmetic the Materials tab does when the metalness is set by
   * hand, and it runs after the paint so that a painted body is split on the
   * colour it was painted.
   */
  function finishFromConfig(palette) {
    const skin = (wearing && wearing.finish) || new Map();
    // The car's own, read for whichever skin is on: a config states some of
    // what it says per skin, so once for the car is once for no skin at all.
    const said0 = merged((text) => FbxSkins.materialFinish(
      text, wearing ? wearing.name : ''));
    for (const entry of palette) {
      const file = entry.fromFile;
      if (!file) continue;
      if (!entry.unfinished) {
        entry.unfinished = { roughness: file.roughness, metallic: file.metallic || 0,
          specular: file.specular.slice(), ac: entry.ac };
      }
      const named = String(file.name || '').toLowerCase();
      const said = { ...(said0.get(named) || {}), ...(skin.get(named) || {}) };
      file.roughness = typeof said.smoothness === 'number'
        ? Math.min(1, Math.max(0.05, 1 - said.smoothness)) : entry.unfinished.roughness;
      if (typeof said.reflectance !== 'number' && typeof said.metalness !== 'number') {
        file.specular = entry.unfinished.specular.slice();
        file.metallic = entry.unfinished.metallic;
        // Nothing spoke for this one, so the game's own reading is back on
        // offer — a skin whose config named it may have been taken off again.
        entry.ac = entry.unfinished.ac;
        continue;
      }
      /* And the switch has nothing to offer here.
       *
       * What it turns off is *this tool's* inference — a metalness guessed
       * from how much a surface reflects facing you, because a `.kn5` states
       * none. A config that names the surface is not that guess: it is the
       * car's own files saying outright that this material is polished metal
       * at this reflectance, which is as much the game's own statement as
       * `fresnelC` is and a good deal less ambiguous.
       *
       * So a material the config has spoken for keeps what the config said
       * whichever way the switch is thrown. Left in, the switch flattened
       * every chrome a car declared back to a dielectric. */
      entry.ac = null;
      const metal = typeof said.metalness === 'number'
        ? said.metalness : entry.unfinished.metallic;
      // A dielectric reflects four per cent facing you unless the file says
      // otherwise, which is the same floor every other reader here works to.
      const facing = typeof said.reflectance === 'number' ? said.reflectance : 0.04;
      const base = (file.base || file.colour).slice();
      file.colour = base.map((c) => c * (1 - metal));
      file.specular = base.map((c) => facing * (1 - metal) + c * metal);
      file.metallic = metal;
    }
  }
  /** Group the palette again, without counting the triangles again. */
  function regroup() {
    materialGroups = FbxPalette.groups(currentPalette, slotTriangles);
  }

  /** Re-upload after an edit. The mesh is untouched: this is a few texels. */
  function refreshPalette() {
    FbxPalette.apply(currentPalette, materialOverrides);
    viewer.setPalette(currentPalette);
    dom.meshInfo.textContent = dom.meshInfo.textContent
      .replace(/ · \d+ see-through/, '') + seeThrough(currentPalette);
  }

  function renderMaterials() {
    // Whichever rows were open stay open, as long as this is the same list
    // being drawn again: the markup is rebuilt from scratch for anything a
    // patch in place cannot cover, and a row folding itself away under the
    // hand that was working in it is its own small betrayal. A new file gets a
    // new list of groups, and that one opens closed.
    const open = materialGroups === renderedGroups
      ? new Set([...dom.materials.querySelectorAll('.material[open]')]
        .map((row) => row.dataset.key))
      : new Set();
    renderedGroups = materialGroups;
    dom.materials.innerHTML = FbxPalette.render(materialGroups, materialOverrides,
      { supplied: new Set(suppliedImages.keys()) });
    if (open.size) {
      dom.materials.querySelectorAll('.material').forEach((row) => {
        if (open.has(row.dataset.key)) row.open = true;
      });
    }
    const edited = Object.keys(materialOverrides).length;
    dom.materialsSave.disabled = !edited;
    dom.materialsClear.disabled = !edited;
    if (!materialGroups.length) {
      dom.materialsStatus.textContent = 'No materials in this file';
      return;
    }
    const slots = materialGroups.reduce((sum, g) => sum + g.slots.length, 0);
    const count = materialGroups.length;
    const parts = slots > count ? ` across ${slots} slots` : '';
    dom.materialsStatus.textContent = `${count} material${count === 1 ? '' : 's'}${parts}`
      + (edited ? ` · ${edited} assigned` : '');
  }

  /** Change one field of one material and show it straight away. */
  function editMaterial(name, changes) {
    const set = Object.assign({}, materialOverrides[name], changes);
    materialOverrides[name] = set;
    refreshPalette();

    const row = dom.materials.querySelector(`.material[data-key="${CSS.escape(name)}"]`);
    if (row) {
      const group = materialGroups.find((g) => g.origin === name);
      const settings = FbxPalette.settingsFor(group, materialOverrides);
      row.classList.add('edited');
      const swatch = row.querySelector('.swatch');
      const colour = row.querySelector('input[type="color"]');
      const hex = FbxPalette.toHex(settings.colour);
      if (swatch) swatch.style.background = hex;
      if (colour && colour.value !== hex) colour.value = hex;
      row.querySelectorAll('input[type="range"]').forEach((input) => {
        const value = settings[input.dataset.field];
        if (typeof value !== 'number') return;
        input.value = value.toFixed(2);
        const output = input.parentElement.querySelector('output');
        if (output) output.textContent = value.toFixed(2);
      });
    }
    persist();
    dom.materialsSave.disabled = false;
    dom.materialsClear.disabled = false;
  }

  /**
   * Call a material something else.
   *
   * The name is what the export writes and what the model is read by, but it
   * is not what the material is filed under: settings stay under the name the
   * file gave it, so renaming loses nothing and *From file* undoes it with
   * everything else. An empty name means the file's own.
   *
   * Two materials of the same name are one material to a glTF, so a rename
   * onto a name already in use is refused rather than quietly merging them.
   */
  function renameMaterial(key, value) {
    const group = materialGroups.find((entry) => entry.origin === key);
    if (!group) return;
    const wanted = String(value || '').trim().slice(0, 120);
    if (wanted === group.name) return;
    const clash = materialGroups.find((entry) => entry !== group && entry.name === wanted);
    if (clash) {
      setStatus(`Another material is already called ${wanted}.`, 'warn');
      renderMaterials();
      return;
    }
    // Renaming to what the file called it is the same as not renaming it.
    const set = Object.assign({}, materialOverrides[key]);
    if (!wanted || wanted === key) delete set.name;
    else set.name = wanted;
    if (Object.keys(set).length) materialOverrides[key] = set;
    else delete materialOverrides[key];

    FbxPalette.apply(currentPalette, materialOverrides);
    viewer.setPalette(currentPalette);
    regroup();
    renderMaterials();
    // The readout names the part's materials, so it has to hear about it.
    if (selectedPart >= 0) setSelectedPart(selectedPart);
    persist();
    setStatus(wanted && wanted !== key
      ? `${key} is now called ${wanted}.`
      : `${group.name} goes back to ${key}.`, 'ok');
  }

  /** Put every material back to what the file said. */
  function clearMaterials() {
    materialOverrides = {};
    partAssignments = {};
    // Everything the file did not say goes: the settings, the names, the
    // materials added here and the parts wearing them.
    if (builtPieces && currentSegments().some((segment) => segment.material != null)) {
      setSelectedPart(-1);
      applyEdit({
        segments: currentSegments().map((segment) => (segment.material == null
          ? segment : Object.assign({}, segment, { material: null }))),
        extras: 0,
      });
    }
    persist();
    refreshPalette();
    // Names go back to the file's along with everything else.
    regroup();
    renderMaterials();
    if (selectedPart >= 0) setSelectedPart(selectedPart);
  }

  /** Apply a saved assignment, from storage or a dropped file. */
  function useAssignment(saved) {
    // A saved assignment used to be nothing but material settings, so one that
    // still is — an older file, or a caller passing the map on its own — is
    // read as having nobody wearing anything.
    const incoming = saved && saved.materials
      ? saved : { materials: saved || {}, parts: {} };
    materialOverrides = incoming.materials;
    partAssignments = incoming.parts || {};

    // Materials it names that the file has not got have to be built, and the
    // parts dressed in them again: both are read while the scene is put
    // together. One geometry on its own has no parts to dress, but it has the
    // same palette, so it goes the same way.
    if (builtPieces) {
      restoreAddedMaterials();
      resetSegments();
      setSelectedPart(-1);
      refreshEdited();
      return;
    }
    persist();
    if (currentPalette.length) refreshPalette();
    regroup();
    renderMaterials();
    if (selectedPart >= 0) setSelectedPart(selectedPart);
  }

  /** What a save dialog calls the format, and the extension it files it under. */
  const SAVE_TYPES = {
    fbx: { description: 'FBX model', ext: '.fbx' },
    glb: { description: 'glTF binary', ext: '.glb' },
    gltf: { description: 'glTF JSON', ext: '.gltf' },
    bin: { description: 'glTF buffer', ext: '.bin' },
    zip: { description: 'Zip archive', ext: '.zip' },
    json: { description: 'Material assignment', ext: '.json' },
  };

  /**
   * Hand the browser a file to save — asking where, when the browser can ask.
   *
   * The File System Access API puts up the same Save dialog a desktop
   * application would and hands back a handle to write into; Chromium has it,
   * Firefox and Safari do not. Where it is missing, or where the user's own
   * Cancel in that dialog is the answer, the fall-through is an anchor with a
   * `download` attribute — the browser's own choice of folder, the one this
   * always did before there was a dialog to ask instead.
   *
   * A `showSaveFilePicker` call only carries the click that led to it for a
   * few seconds; a big model whose textures take longer than that to encode
   * would lose it before the byte string is ready to save. That failure and
   * an unsupported browser look the same from here, and are treated the same
   * way — quietly, since the file the anchor produces underneath is the same
   * file either way. Only the user's own Cancel is worth telling the caller
   * about, since that is the one case where nothing should be saved at all.
   */
  async function download(blob, name) {
    if (window.showSaveFilePicker) {
      const ext = (name.match(/\.[^.]+$/) || [''])[0].slice(1).toLowerCase();
      const kind = SAVE_TYPES[ext] || { description: 'File', ext: ext ? `.${ext}` : '' };
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: name,
          types: [{
            description: kind.description,
            accept: { [blob.type || 'application/octet-stream']: [kind.ext] },
          }],
        });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return;
      } catch (error) {
        if (error && error.name === 'AbortError') throw error;
        // Any other failure — the gesture the click carried has run out, the
        // permission was refused, a corner this API has not shipped yet —
        // falls through to the anchor below rather than losing the export.
      }
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function saveAssignment() {
    download(new Blob([FbxPalette.serialise(materialOverrides, partMap())],
      { type: 'application/json' }),
      `${(currentDoc && currentDoc.fileName) || 'model'}.materials.json`);
  }

  /* ------------------------------------------------------------- exporting */

  /** glTF embeds PNG and JPEG only, so the bytes have to say which they are. */
  function imageType(bytes) {
    if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50
      && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
    return null;
  }

  //: One context for reading pixels back, made when something first needs it.
  let readback = null;

  /**
   * The pixels of a decoded image, with the colour still on them.
   *
   * There is no way to ask a 2D canvas for these. It holds what it is given
   * premultiplied, so a texel at zero alpha comes back black however it was
   * put in — and a `.dds` out of Assetto Corsa routinely carries an alpha
   * channel of nothing beside a picture that matters. The upload path has
   * avoided the canvas for a while; the export was still going through one,
   * and a Renault 5's rubber, carpet, brass and interior panels came out of it
   * as squares of black.
   *
   * A GL texture keeps the two apart when it is told to, and reading it back
   * through a framebuffer gives the image as it was decoded. Row zero is the
   * top of the picture, which is the order a PNG is written in: the source is
   * not turned over on the way in, so it does not have to be turned back.
   */
  function pixelsOf(image) {
    const width = image && image.width;
    const height = image && image.height;
    if (!width || !height) return null;
    if (readback === null) {
      const canvas = document.createElement('canvas');
      readback = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: false })
        || false;
    }
    const gl = readback;
    if (!gl) return null;
    if (width > gl.getParameter(gl.MAX_TEXTURE_SIZE)
      || height > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return null;
    const texture = gl.createTexture();
    const frame = gl.createFramebuffer();
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0,
        gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D, texture, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
      const out = new Uint8ClampedArray(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
      return gl.getError() === gl.NO_ERROR ? out : null;
    } catch (error) {
      return null;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(frame);
      gl.deleteTexture(texture);
    }
  }

  /** An image as PNG bytes, and whether any of it is see-through. */
  async function encodePng(image) {
    if (!image) return null;
    const pixels = pixelsOf(image);
    if (pixels) {
      const written = await FbxPng.encode(pixels, image.width, image.height);
      if (written) return { bytes: written, hasAlpha: anyAlpha(pixels) };
    }
    /* Failing that, the canvas after all.
     *
     * Somewhere with no WebGL2 and no `CompressionStream` is somewhere the
     * viewer barely runs, and a picture whose empty texels are black beats no
     * picture at all — but it is the second answer and not the first. */
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    // A canvas always encodes RGBA, so the header alone would call every one
    // of these transparent. The pixels themselves settle it.
    const drawn = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return blob
      ? { bytes: new Uint8Array(await blob.arrayBuffer()), hasAlpha: anyAlpha(drawn) } : null;
  }

  /** Whether any texel of an RGBA run is less than solid. */
  function anyAlpha(pixels) {
    for (let at = 3; at < pixels.length; at += 4) if (pixels[at] !== 255) return true;
    return false;
  }

  /**
   * Whether a decoded image is actually meant to be seen through, read texel
   * by texel rather than asked of its format.
   *
   * A PNG's header only says an alpha channel could be there — colour type 6
   * is what a DDS-to-PNG conversion writes for every picture regardless of
   * what is in it, so an Assetto Corsa diffuse map routinely carries one at
   * 255 throughout. Taken at the header's word, a whole car turns up drawn
   * `BLEND` and, undrawn in the depth buffer, shows every panel through every
   * other. Only a channel actually in use is worth that.
   *
   * Actually in use is not the same as `anyAlpha`'s any at all, either. A disc
   * or an alcantara weave baked with a channel nobody reads settles a few
   * points under 255 across a stray corner of itself — compression noise
   * rather than a hole — and a badge or a decal cut into its picture is
   * neither stray nor a few points off; it is a real span of texels down at
   * the transparent end. So what is asked here is whether a meaningful share
   * of the picture is meaningfully below solid, which a decal answers yes to
   * and a baked channel's grain answers no to.
   */
  function realAlpha(image) {
    if (!image) return false;
    const pixels = pixelsOf(image) || (() => {
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, canvas.width, canvas.height).data;
    })();
    if (!pixels) return false;
    let low = 0;
    for (let at = 3; at < pixels.length; at += 4) if (pixels[at] < 250) low++;
    return low > Math.max(8, pixels.length / 4 / 1000);
  }

  /**
   * A height map turned into the tangent-space normal map it stands for.
   *
   * A surface raised by a height `h` has the normal `(-dh/du, -dh/dv, 1)`
   * normalised, which is one central difference per axis and no more. Both are
   * "the texel before minus the texel after", `v` running down the image as
   * glTF has it — so a ramp getting brighter to the right leaves red below the
   * middle, and one getting brighter downwards leaves green below it.
   *
   * The differences and the strength are the viewer's own, so the file that
   * comes out is shaded the way the screen shaded it rather than merely
   * plausibly. The edges wrap, which is right for a tiling map and invisible
   * on one that does not tile.
   */
  async function encodeNormals(image, strength) {
    if (!image) return null;
    const width = image.width;
    const height = image.height;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    // Read the same way the colour is — a height map under an empty alpha is
    // flat black through a canvas, and a flat height map is no relief at all.
    let read = pixelsOf(image);
    if (!read) {
      context.drawImage(image, 0, 0);
      read = context.getImageData(0, 0, width, height).data;
    }
    const source = { data: read };
    const out = context.createImageData(width, height);
    // The red channel is the height: a bump map is grey, and where it is not,
    // red is the channel every convention agrees on.
    const heightAt = (x, y) => source.data[
      (((y + height) % height) * width + ((x + width) % width)) * 4] / 255;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const du = (heightAt(x - 1, y) - heightAt(x + 1, y)) * strength;
        const dv = (heightAt(x, y - 1) - heightAt(x, y + 1)) * strength;
        const length = Math.hypot(du, dv, 1);
        const at = (y * width + x) * 4;
        out.data[at] = Math.round(((du / length) * 0.5 + 0.5) * 255);
        out.data[at + 1] = Math.round(((dv / length) * 0.5 + 0.5) * 255);
        out.data[at + 2] = Math.round(((1 / length) * 0.5 + 0.5) * 255);
        out.data[at + 3] = 255;
      }
    }
    context.putImageData(out, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return blob ? { bytes: new Uint8Array(await blob.arrayBuffer()), hasAlpha: false } : null;
  }

  /**
   * Whether an image *could* carry transparency of its own, from its header
   * alone — a channel being there and a channel being used are different
   * questions, and this answers only the first. A caller that needs the
   * second reads `realAlpha` behind it.
   *
   * A JPEG has no alpha channel at all. A PNG says so in its header — colour
   * types 4 and 6 carry one — or through a tRNS chunk, which is how a palette
   * or a greyscale image names the colour it leaves out.
   */
  function imageHasAlpha(bytes, mimeType) {
    if (mimeType !== 'image/png' || bytes.length < 26) return false;
    const colourType = bytes[25];
    if (colourType === 4 || colourType === 6) return true;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 8;
    while (at + 8 <= bytes.length) {
      const length = view.getUint32(at);
      const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
      if (type === 'tRNS') return true;
      if (type === 'IDAT' || type === 'IEND') return false;
      at += 12 + length;
    }
    return false;
  }

  /* sRGB both ways, as tables. A 2048-pixel bake is four million texels and
   * three transfers each, and the curve is a `pow`: read from a table it is a
   * second's work rather than a minute's. The way back is quantised to a
   * sixteen-bit step, which lands within a twentieth of the byte it writes. */
  let srgbTables = null;

  function srgb() {
    if (srgbTables) return srgbTables;
    const linear = new Float32Array(256);
    for (let i = 0; i < 256; i++) linear[i] = FbxPalette.fromSrgb(i / 255);
    const encoded = new Uint8Array(65536);
    for (let i = 0; i < 65536; i++) {
      encoded[i] = Math.round(FbxPalette.toSrgb(i / 65535) * 255);
    }
    srgbTables = { linear, encoded };
    return srgbTables;
  }

  /**
   * A grain resolved down to the size one tile of it will occupy.
   *
   * A grain 512 pixels square tiled twenty-five times across a 2048-pixel paint
   * map has eighty-two pixels to say itself in. Point-sampled it comes out as
   * noise — five texels in six thrown away — where on screen the card would
   * have averaged the ones it skipped. So they are averaged here, which is the
   * same answer by the same means, and a grain finer than the room left for it
   * arrives as what it averages rather than as speckle.
   *
   * In linear light, because that is where the multiply happens.
   */
  function resolveGrain(pixels, width, height, wide, tall) {
    const { linear } = srgb();
    // Four channels rather than three: this is uploaded to a card as it is,
    // and a fourth channel is what spares it a repacking on the way.
    const out = new Float32Array(wide * tall * 4);
    const counts = new Float32Array(wide * tall);
    for (let y = 0; y < height; y++) {
      const row = Math.min(tall - 1, Math.floor(y * tall / height)) * wide;
      for (let x = 0; x < width; x++) {
        const at = (x + y * width) * 4;
        const cell = row + Math.min(wide - 1, Math.floor(x * wide / width));
        for (let k = 0; k < 3; k++) out[cell * 4 + k] += linear[pixels[at + k]];
        counts[cell] += 1;
      }
    }
    for (let cell = 0; cell < counts.length; cell++) {
      const many = counts[cell] || 1;
      for (let k = 0; k < 3; k++) out[cell * 4 + k] /= many;
      out[cell * 4 + 3] = 1;
    }
    return out;
  }

  /* The multiply itself, on the card that was going to draw it anyway.
   *
   * Written as a fragment shader because that is what it is: one output texel
   * per fragment, reading one texel of the picture and one of the grain. Done
   * in JS it is the slowest thing in an export — two seconds of an Audi's five
   * and a half, four of a Renault's eight — and it is the one part of the work
   * a card does without being asked twice.
   *
   * The light comes out right for free here. Both pictures are uploaded as
   * `SRGB8_ALPHA8`, so the sampler decodes them; the target is `SRGB8_ALPHA8`
   * too, so the write encodes the answer back. Which is the same arrangement
   * the viewer draws under, and the reason this agrees with the screen.
   */
  const BAKE_VERTEX = `#version 300 es
    void main() {
      /* One triangle covering the target, from the vertex number alone: there
       * is nothing to send and nothing to bind. */
      vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
    }`;

  const BAKE_FRAGMENT = `#version 300 es
    precision highp float;
    uniform highp sampler2D uPicture;
    uniform highp sampler2D uTile;
    uniform vec2 uOut;
    uniform vec2 uPictureSize;
    uniform vec2 uTileSize;
    uniform float uRepeats;
    uniform float uStrength;
    out vec4 colour;
    void main() {
      /* Both texels chosen by the same arithmetic the fallback uses, so the
       * two paths write the same file. A fetch rather than a sample: the
       * picture is resized by which texel is asked for, and the grain has
       * already been resolved to the size one tile of it has room for. */
      ivec2 at = ivec2(gl_FragCoord.xy);
      ivec2 from = ivec2(vec2(at) * uPictureSize / uOut);
      vec4 base = texelFetch(uPicture,
        min(from, ivec2(uPictureSize) - 1), 0);
      vec2 tiled = (vec2(at) + 0.5) / uOut * uRepeats;
      ivec2 cell = ivec2(fract(tiled) * uTileSize);
      vec3 grain = texelFetch(uTile, min(cell, ivec2(uTileSize) - 1), 0).rgb;
      colour = vec4(base.rgb * min(vec3(4.0), grain * uStrength), base.a);
    }`;

  //: The context the bake runs in, and what it needs bound. Made once.
  let baker = null;

  function bakeContext() {
    if (baker !== null) return baker;
    baker = false;
    const gl = document.createElement('canvas')
      .getContext('webgl2', { alpha: true, premultipliedAlpha: false });
    if (!gl) return baker;
    const compile = (kind, source) => {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
    };
    const vertex = compile(gl.VERTEX_SHADER, BAKE_VERTEX);
    const fragment = compile(gl.FRAGMENT_SHADER, BAKE_FRAGMENT);
    if (!vertex || !fragment) return baker;
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return baker;
    const at = (name) => gl.getUniformLocation(program, name);
    baker = {
      gl,
      program,
      vao: gl.createVertexArray(),
      uniforms: {
        picture: at('uPicture'), tile: at('uTile'), out: at('uOut'),
        pictureSize: at('uPictureSize'), tileSize: at('uTileSize'),
        repeats: at('uRepeats'), strength: at('uStrength'),
      },
    };
    return baker;
  }

  /**
   * The picture and its grain multiplied together on the card.
   *
   * Hands back the same bytes the fallback below would, or nothing at all if
   * anything about the card says no — a context that will not be made, a
   * picture past what it will hold, a framebuffer it will not complete. There
   * is no half-done state to unpick: the answer is read back or it is not.
   */
  function bakeOnCard(picture, tile, wide, tall, width, height, repeats, strength) {
    const made = bakeContext();
    if (!made) return null;
    const { gl, program, uniforms } = made;
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if (Math.max(width, height, picture.width, picture.height, wide, tall) > limit) {
      return null;
    }
    const pictureTexture = gl.createTexture();
    const tileTexture = gl.createTexture();
    const target = gl.createTexture();
    const frame = gl.createFramebuffer();
    try {
      gl.bindTexture(gl.TEXTURE_2D, pictureTexture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      // Decoded by the sampler, which is where the light gets sorted out.
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, picture.width, picture.height,
        0, gl.RGBA, gl.UNSIGNED_BYTE, picture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

      // The grain already resolved and already linear, so it goes up as it is.
      gl.bindTexture(gl.TEXTURE_2D, tileTexture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, wide, tall, 0,
        gl.RGBA, gl.FLOAT, tile);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

      gl.bindTexture(gl.TEXTURE_2D, target);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, width, height, 0,
        gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D, target, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        return null;
      }

      gl.useProgram(program);
      gl.bindVertexArray(made.vao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, pictureTexture);
      gl.uniform1i(uniforms.picture, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, tileTexture);
      gl.uniform1i(uniforms.tile, 1);
      gl.uniform2f(uniforms.out, width, height);
      gl.uniform2f(uniforms.pictureSize, picture.width, picture.height);
      gl.uniform2f(uniforms.tileSize, wide, tall);
      gl.uniform1f(uniforms.repeats, repeats);
      gl.uniform1f(uniforms.strength, strength);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.SCISSOR_TEST);
      gl.viewport(0, 0, width, height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      const out = new Uint8ClampedArray(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
      return gl.getError() === gl.NO_ERROR ? out : null;
    } catch (error) {
      return null;                       // a card that will not: the loop will
    } finally {
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.activeTexture(gl.TEXTURE0);
      gl.deleteTexture(pictureTexture);
      gl.deleteTexture(tileTexture);
      gl.deleteTexture(target);
      gl.deleteFramebuffer(frame);
    }
  }

  /** The same multiply where there is no card to do it: texel by texel. */
  function bakeInJs(base, picture, tile, wide, tall, width, height, repeats, strength) {
    const { linear, encoded } = srgb();
    const out = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      const from = Math.min(picture.height - 1,
        Math.floor(y * picture.height / height)) * picture.width;
      /* Where in its own tile the grain has got to. Both pictures are read the
       * same way up, so this is the shader's `vUv * tiling` said in rows and
       * columns, and no flip enters into it. */
      const gv = (y + 0.5) / height * repeats;
      const row = Math.min(tall - 1, Math.floor((gv - Math.floor(gv)) * tall)) * wide;
      for (let x = 0; x < width; x++) {
        const at = (from + Math.min(picture.width - 1,
          Math.floor(x * picture.width / width))) * 4;
        const gu = (x + 0.5) / width * repeats;
        const cell = (row + Math.min(wide - 1,
          Math.floor((gu - Math.floor(gu)) * wide))) * 4;
        const to = (x + y * width) * 4;
        for (let k = 0; k < 3; k++) {
          const lit = linear[base[at + k]] * Math.min(4, tile[cell + k] * strength);
          out[to + k] = encoded[lit >= 1 ? 65535 : (lit * 65535) | 0];
        }
        out[to + 3] = base[at + 3];
      }
    }
    return out;
  }

  /**
   * The grain a surface is tiled over with, multiplied into its own picture.
   *
   * A game's material wears two: the picture that says where the panels are,
   * and a grain tiled twenty-five or a hundred times across it that says what
   * the surface feels like. Neither glTF nor FBX has a second set of
   * coordinates to tile a map by, so an export carrying only the first is a car
   * whose leather, carpet and carbon have all come out flat — and baked in is
   * the only way the second travels at all.
   *
   * The two are multiplied here exactly as the shader multiplies them, and in
   * the same light: both pictures speak sRGB, the card decodes both before it
   * multiplies, and the grain is taken as neutral at its own average — which is
   * what `scale` is, and why a paint whose grain averages 0.24 does not turn a
   * white car graphite.
   *
   * What is lost is the tiling, and it cannot be otherwise: having its own
   * repeat is the whole reason a grain was allowed to be small. So the bake is
   * done at whichever picture is larger, and one tile of the grain gets the
   * room that leaves it.
   *
   * Nothing is handed back where nothing needed doing — a grain with no room
   * left to say anything in, which is what a tiling in the thousands comes to
   * — and the caller writes the picture it already had.
   */
  async function bakeGrain(picture, grain, tiling, scale) {
    const over = pixelsOf(grain);
    if (!over) return null;
    const width = Math.min(BAKE_LIMIT, Math.max(picture.width, grain.width));
    const height = Math.min(BAKE_LIMIT, Math.max(picture.height, grain.height));
    const repeats = Math.max(tiling, 1e-4);
    // One tile of the grain, at the size it has room for and no larger.
    const wide = Math.max(1, Math.min(grain.width, Math.round(width / repeats)));
    const tall = Math.max(1, Math.min(grain.height, Math.round(height / repeats)));
    const tile = resolveGrain(over, grain.width, grain.height, wide, tall);
    /* Held between the same two ends the viewer holds it between, and read
     * from there rather than repeated here, since what is being written out is
     * what is on screen. An Audi S8's paint wears a grain averaging a tenth,
     * which asks for ten and gets eight. */
    const strength = Math.min(FbxViewer.GRAIN_CEILING,
      Math.max(FbxViewer.GRAIN_FLOOR, scale));
    /* A grain that resolved to one texel of its own average is no grain: every
     * output texel would be multiplied by the same number, and that number is
     * one, because dividing a thing by its own average is what `strength` is.
     * Cars tile grains up to 250,000 times across a panel, so this is not a
     * corner — it is most of what a tiling that high means. The picture goes
     * out as it already was, encoded once, rather than being copied. */
    if (wide === 1 && tall === 1 && flatEnough(tile, strength)) return null;
    let out = bakeOnCard(picture, tile, wide, tall, width, height, repeats, strength);
    if (!out) {
      const base = pixelsOf(picture);
      if (!base) return null;
      out = bakeInJs(base, picture, tile, wide, tall, width, height, repeats, strength);
    }
    const bytes = await FbxPng.encode(out, width, height);
    return bytes ? { bytes, hasAlpha: anyAlpha(out) } : null;
  }

  /**
   * The same bake done both ways, for holding the two against each other.
   *
   * A card and a loop are two implementations of one multiply, and the file
   * that leaves depends on which of them ran. So the loaded car's grained
   * materials are baked twice here and the answers compared texel by texel —
   * the shape of check the rest of this tool applies to its pairs of readers,
   * pointed at the one pair that is chosen by what the machine happens to
   * have.
   *
   * They differ where the sRGB curve is quantised on the way out, and by no
   * more than that: the card walks the real curve, the loop reads a table of
   * sixteen-bit steps. Anything past a step of eight bits is a disagreement.
   */
  async function bakeBothWays(limit = 4) {
    const out = [];
    for (const entry of currentPalette || []) {
      if (out.length >= limit) break;
      const request = entry.textures && entry.textures.detail;
      if (!request || !entry.texture || !(entry.detailTiling > 0)) continue;
      const picture = await decodeTexture(entry.texture, suppliedImages);
      const grain = await decodeTexture(request, suppliedImages);
      const over = picture && grain && pixelsOf(grain);
      const base = over && pixelsOf(picture);
      if (!base) continue;
      const width = Math.min(BAKE_LIMIT, Math.max(picture.width, grain.width));
      const height = Math.min(BAKE_LIMIT, Math.max(picture.height, grain.height));
      const repeats = Math.max(entry.detailTiling, 1e-4);
      const wide = Math.max(1, Math.min(grain.width, Math.round(width / repeats)));
      const tall = Math.max(1, Math.min(grain.height, Math.round(height / repeats)));
      const tile = resolveGrain(over, grain.width, grain.height, wide, tall);
      const strength = Math.min(FbxViewer.GRAIN_CEILING, Math.max(
        FbxViewer.GRAIN_FLOOR,
        typeof entry.detailScale === 'number' ? entry.detailScale : 1));
      const card = bakeOnCard(picture, tile, wide, tall, width, height, repeats, strength);
      if (!card) { out.push({ name: entry.name, card: false }); continue; }
      const loop = bakeInJs(base, picture, tile, wide, tall, width, height,
        repeats, strength);
      let worst = 0;
      let total = 0;
      for (let at = 0; at < loop.length; at++) {
        const gap = Math.abs(card[at] - loop[at]);
        if (gap > worst) worst = gap;
        total += gap;
      }
      out.push({
        name: entry.name, card: true, width, height, tile: `${wide}x${tall}`,
        worst, mean: +(total / loop.length).toFixed(3),
      });
    }
    return out;
  }

  /**
   * Whether a grain resolved to a single texel changes anything at all.
   *
   * Within half a step of eight bits at the brightest a picture goes, which is
   * where a factor shows first. A grain resolved to one texel is *usually*
   * exactly neutral — its one texel is its own average and `strength` is one
   * over that — but a grain whose average was clamped at either end is not,
   * and that one has to be drawn.
   */
  function flatEnough(tile, strength) {
    for (let k = 0; k < 3; k++) {
      if (Math.abs(Math.min(4, tile[k] * strength) - 1) > 1 / 512) return false;
    }
    return true;
  }

  /**
   * Each material's images, ready for a glTF.
   *
   * glTF takes PNG and JPEG and nothing else, so bytes already in one of those
   * are passed through untouched. Anything else — a KTX2 this tool decoded
   * itself, most often — is drawn once and encoded as a PNG, which is the
   * difference between exporting the model and exporting it with its
   * textures.
   *
   * The base colour comes back on its own because it is the one this tool
   * shows and edits; everything else comes back as a list of maps to write
   * straight out again. Each source image is read once however many materials
   * wear it, so the same bytes reach the writer as the same array and are
   * stored once.
   */
  async function textureBytes(palette) {
    const images = new Map();
    const textures = new Map();
    const read = new Map();

    //: Which picture a request is for, so two materials wearing the same one
    //: read it once and reach the writer as the same bytes.
    const keyOf = (request) => `${wearing ? wearing.name : ''}:`
      + (request.embedded ? `embedded:${request.name}` : `file:${baseName(request.path)}`);

    /* What the cache holds is the work, not what it came to.
     *
     * The pictures are read at the same time as each other below, so two
     * materials wearing one can ask for it before either answer exists. Held
     * as results, both would miss and the picture would be decoded and encoded
     * twice; held as promises, the second asker waits on the first's. */
    const once = (key, work) => {
      if (!read.has(key)) read.set(key, work());
      return read.get(key);
    };

    const bytesFor = (request) => once(keyOf(request), async () => {
      /* The skin's own picture first, where it has one for this texture.
       *
       * A picture already in a format glTF allows is written straight across
       * below, without being decoded — so taken from the file rather than from
       * the skin, a car exports wearing whichever of its textures the skin
       * happened not to replace. Every `.dds` goes the long way round and
       * picks the skin up there; a `.png` or a `.jpg` would not. */
      const worn = wearing && wearing.images.get(baseName(request.path || request.name));
      let bytes = worn ? new Uint8Array(await worn.arrayBuffer()) : request.embedded;
      if (!bytes) {
        const file = suppliedImages.get(baseName(request.path));
        if (file) bytes = new Uint8Array(await file.arrayBuffer());
      }
      let image = null;
      const mimeType = bytes && imageType(bytes);
      if (mimeType) {
        // The header only says a channel could be there; only a texel that
        // actually uses it earns BLEND, so a maybe from the header is
        // decoded and looked at before it is believed.
        const hasAlpha = imageHasAlpha(bytes, mimeType)
          && realAlpha(await decodeTexture(request, suppliedImages));
        image = { bytes, mimeType, hasAlpha };
      } else {
        const encoded = await encodePng(await decodeTexture(request, suppliedImages));
        if (encoded) {
          image = { bytes: encoded.bytes, mimeType: 'image/png', hasAlpha: encoded.hasAlpha };
        }
      }
      return image;
    });

    /* The picture with what the record said about reading it: how it wraps,
     * and where on it the surface is read for a file that moves the map. Both
     * belong to the binding rather than to the bytes, and both are a visible
     * change on the car if they are dropped — a tiling tread comes back
     * clamped, and a panel addressed through an atlas comes back tiled. */
    const withWrap = (image, request) => ({
      ...image,
      wrapS: request.wrapS,
      wrapT: request.wrapT,
      uvScale: request.uvScale || null,
      uvOffset: request.uvOffset || null,
    });

    /**
     * A material's picture with its grain baked into it.
     *
     * Held against the two pictures and the tiling rather than against the
     * material, because that is what the answer depends on: a car's interior
     * is one atlas with one grain over it worn by thirty-eight materials, and
     * a bake per material would write that same picture out thirty-eight
     * times.
     */
    const grainedFor = (entry, request) => {
      const tiling = entry.detailTiling;
      const scale = typeof entry.detailScale === 'number' ? entry.detailScale : 1;
      const key = `grain:${keyOf(entry.texture)}:${keyOf(request)}:${tiling}:${scale}`;
      return once(key, async () => {
        let image = null;
        const picture = await decodeTexture(entry.texture, suppliedImages);
        const grain = await decodeTexture(request, suppliedImages);
        if (picture && grain) {
          const baked = await bakeGrain(picture, grain, tiling, scale);
          if (baked) {
            image = {
              bytes: baked.bytes, mimeType: 'image/png', hasAlpha: baked.hasAlpha,
            };
          }
        }
        /* A grain that will not decode, or one with nothing left to say,
         * leaves the picture as it was — which is the picture without it
         * rather than no picture at all, and is fetched under the picture's
         * own key, so a car whose grains all come to nothing writes each of
         * its pictures once. */
        if (!image) image = await bytesFor(entry.texture);
        return image;
      });
    };

    /** A height map as the normal map glTF's normal slot has to hold. */
    const normalsFor = (request) => once(
      `normal:${request.embedded || baseName(request.path)}`, async () => {
        const encoded = await encodeNormals(
          await decodeTexture(request, suppliedImages), BUMP_RELIEF);
        return encoded
          ? { bytes: encoded.bytes, mimeType: 'image/png', hasAlpha: false } : null;
      });

    /* Which material's pictures are read, decided here and in order.
     *
     * Once per material and not once per name. A palette holds an entry per
     * part, so the same material arrives many times over and its pictures are
     * worth reading once — but two materials that merely share a name are two
     * materials, and filing their pictures together gives whichever spoke
     * first the say over the paint of every panel called what it is called.
     * Settled before any of the work starts, so the file does not depend on
     * which picture finished decoding first. */
    const spoken = new Set();
    const mapped = new Set();
    const work = [];
    for (const entry of palette) {
      const known = entry.mapKey || `name:${entry.name}`;
      // An image left out of the palette is left out of the file: that is what
      // dropping it was for.
      const writes = !!(entry.texture && wanted(entry, 'baseColor')
        && !spoken.has(known));
      if (writes) spoken.add(known);
      const maps = !!(entry.textures && !mapped.has(known));
      if (maps) mapped.add(known);
      if (writes || maps) work.push({ entry, known, writes, maps });
    }

    async function forMaterial({ entry, known, writes, maps }) {
      /* Whether this material's grain is going into its picture. Neither glTF
       * nor FBX has a slot to tile a second map by, so baked in is the only
       * way it travels — and left out entirely a car's leather, carpet and
       * carbon all arrive flat. */
      const grain = entry.textures && entry.textures.detail;
      const bakes = !!(grain && entry.texture && entry.detailTiling > 0
        && wanted(entry, 'detail') && wanted(entry, 'baseColor'));
      if (writes) {
        const image = bakes ? await grainedFor(entry, grain) : await bytesFor(entry.texture);
        if (image) images.set(known, withWrap(image, entry.texture));
      }
      if (maps) {
        const written = [];
        for (const [slot, request] of Object.entries(entry.textures)) {
          if (!wanted(entry, slot)) continue;
          // A grain already multiplied into the picture is not sent a second
          // time: there is nothing at the far end that would tile it, and sent
          // twice it is only weight.
          if (slot === 'detail' && bakes) continue;
          // glTF's normal texture is a direction, and a height map is not one:
          // written straight out it says every surface faces the way its own
          // brightness points. Turned into the normals it stands for, by the
          // same differences the viewer shades it with, it says what it meant.
          const image = slot === 'normal' && !entry.bumpIsNormalMap
            ? await normalsFor(request) : await bytesFor(request);
          if (image) written.push({ slot, ...withWrap(image, request) });
        }
        if (written.length) textures.set(known, written);
      }
    }

    /* Several at a time, because the slow part is not this thread.
     *
     * Every picture that is not already a PNG or a JPEG goes out through
     * `CompressionStream`, which is the platform deflating on a thread of its
     * own — and awaited one after another, that thread does one picture while
     * nothing else happens. A car has a hundred of them. Bounded rather than
     * let loose: each one in flight is holding a decoded picture and a baked
     * one, and a car whose pictures are 2048 square would otherwise have a
     * hundred of each in the air at once. */
    const AT_ONCE = 6;
    let next = 0;
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      while (next < work.length) await forMaterial(work[next++]);
    }));
    return { images, textures };
  }

  /**
   * The scene as glTF wants it: every mesh once, and a tree of nodes placing
   * them.
   *
   * A mesh is built in its own local space — only the geometric offset, which
   * a child does not inherit, is baked in — so a geometry used by several
   * models is written once and pointed at from each. What a node carries is
   * its own local transform, exactly as the file wrote it.
   */
  function exportScene() {
    const frames = collectFrames();
    const meshes = [];
    const meshOf = new Map();
    const heapMark = FbxWasm.mark();

    // What each part still holds after the edits: no entry at all means the
    // part was deleted, and a list of triangles means it was split and only
    // some of it is left. A part nobody touched keeps `null` — all of it — so
    // untouched instances of one geometry go on sharing a mesh.
    /* A part the car's own config takes away is not part of the car, so it
     * does not go out either. That is a `HIDE` in a model replacement — a
     * number plate a livery does not want — and what leaves has to be what is
     * on the screen rather than what was in the file before it was read. */
    const gone = new Set((partTable || [])
      .filter((part) => part.hidden).map((part) => part.segment));
    /* A merge is not filed under any of the parts it took from, and that is
     * what makes the sums work out: a part every one of whose triangles went
     * into a merge has no entry left here, so it is written as deleted — which
     * it is, as a part. What is left of a part that was split before it was
     * merged is still its own, and still goes out under its own node. */
    const kept = new Map();
    // The panels a part was cut into, which go out as parts of their own.
    const panels = new Map();
    const merges = [];
    for (const segment of currentSegments()) {
      if (gone.has(segment)) continue;
      if (segment.cuts) { merges.push(segment); continue; }
      const into = segment.panel ? panels : kept;
      const here = into.get(segment.source) || [];
      here.push(segment);
      into.set(segment.source, here);
    }
    const facesOf = (here) => {
      if (!here) return undefined;
      if (here.some((segment) => !segment.faces)) return null;
      /* Sized and filled rather than spread into. `push(...faces)` hands every
       * triangle over as an argument of its own, and an argument list of much
       * past a hundred thousand overflows the stack — which is not a limit a
       * car has to be unusual to reach: split one body by material and the
       * paint alone is that, so the export threw where the viewer had just
       * drawn the thing. Typed the whole way, which also sorts numerically
       * without a comparator to say so. */
      let total = 0;
      for (const segment of here) total += segment.faces.length;
      const all = new Int32Array(total);
      let at = 0;
      for (const segment of here) {
        all.set(segment.faces, at);
        at += segment.faces.length;
      }
      return all.sort();
    };

    /**
     * Which material each of a part's triangles was given by hand, in the
     * part's own numbering. -1 where the file's own material still stands.
     */
    const assignedOf = (here, count) => {
      if (!count || !here.some((segment) => segment.material != null)) return null;
      const slots = new Int32Array(count).fill(-1);
      for (const segment of here) {
        if (segment.material == null) continue;
        const faces = segment.faces || FbxEdits.every(count);
        for (const face of faces) slots[face] = segment.material;
      }
      return slots;
    };

    const meshFor = (part, index, here, name = null) => {
      const faces = facesOf(here);
      if (faces === undefined) return -1;         // deleted
      const geometric = FbxTransform.geometricMatrix(part.properties);
      /* Keyed by what would actually be written: the geometry, the materials
       * the part wears, the geometric offset that gets baked in, and what any
       * edit left of the part. Four wheels cut from one mesh share all of
       * that, so they share a mesh; a wheel cut down, or repainted, no longer
       * does.
       *
       * The materials by their own ids and not by their names. A name is not
       * an identity — a 3ds Max scene can call every material in a car after
       * the car — and two parts of one geometry wearing two materials that
       * merely share a name are two meshes, not one. */
      const touched = here.some((segment) => segment.faces || segment.material != null);
      const key = [
        objectIndex.keyOf(part.geometry),
        part.materials.map((material) => material.uid).join(','),
        geometric ? geometric.join(',') : '',
        subdivisionLevel,
        touched ? here.map((segment) => segment.id).join('+') : 'all',
      ].join('|');
      if (meshOf.has(key)) return meshOf.get(key);

      let mesh = null;
      try {
        mesh = buildMesh(part.geometry.node, geometric ? {
          transform: geometric,
          normalTransform: FbxTransform.normalMatrix(geometric),
          flipWinding: FbxTransform.determinant3(geometric) < 0,
        } : {});
      } catch (error) {
        console.warn(`skipped ${part.model.displayName}: ${error.message}`);
      }
      let at = -1;
      if (mesh && mesh.triangleCount) {
        // Copied out: the next build may grow memory and detach these views.
        let written = {
          triangleCount: mesh.triangleCount,
          hasUv: mesh.hasUv,
          positions: mesh.positions.slice(),
          normals: mesh.normals.slice(),
          uvs: mesh.uvs.slice(),
          materials: mesh.materials.slice(),
        };
        // The triangles an edit named are the triangles of this same mesh:
        // both builds triangulate the same record the same way, and only the
        // transform differs. If the two ever disagreed on how many there are,
        // the numbering would mean nothing, so the whole part is written.
        const source = builtPieces && builtPieces.pieces[index];
        const matched = source && source.triangleCount === written.triangleCount;
        /* The materials as the file has them, with the skin's paint on and the
         * assignments over that — which is the order the screen puts them in.
         *
         * Painted here rather than taken from the palette on screen because
         * this one is per part and that one is per scene, and a skin's colour
         * is the one thing on screen that is not in the file: exported without
         * it, a car wearing Sakhir Orange comes out the grey it was unpainted
         * while its textures come out orange. */
        const fresh = part.materials.map((m) => materialEntry(m));
        paintFromSkin(fresh);
        finishFromConfig(fresh);
        let palette = FbxPalette.apply(fresh, materialOverrides);

        // A material given to a part by hand is not one of that part's own, so
        // it goes on the end of its palette and the triangles are pointed at
        // it. This happens before the slice, while the numbering is still the
        // part's own.
        const assigned = matched ? assignedOf(here, written.triangleCount) : null;
        if (assigned) {
          const local = new Map();
          for (let face = 0; face < written.triangleCount; face++) {
            const slot = assigned[face];
            if (slot < 0 || !currentPalette[slot]) continue;
            if (!local.has(slot)) {
              local.set(slot, palette.length);
              palette = palette.concat([currentPalette[slot]]);
            }
            const at3 = face * 3;
            written.materials[at3] = local.get(slot);
            written.materials[at3 + 1] = local.get(slot);
            written.materials[at3 + 2] = local.get(slot);
          }
        }
        if (faces && matched) {
          written = FbxEdits.slice(written, faces);
        } else if (faces || (touched && !matched)) {
          console.warn(`${part.model.displayName}: exported whole — `
            + 'the edited mesh and the one being written do not match');
        }
        if (written.triangleCount) {
          at = meshes.length;
          meshes.push({
            name: name || part.geometry.displayName || part.model.displayName,
            mesh: written,
            palette,
          });
        }
      }
      FbxWasm.release(heapMark);
      meshOf.set(key, at);
      return at;
    };

    /**
     * A merged part as one mesh, and the point its node stands at.
     *
     * Every other mesh here is rebuilt from the file's own record and written
     * in its node's local space, which is what lets four wheels cut from one
     * mesh share it. A merge has no such node — its triangles came from
     * several — so it is written as it is drawn instead: taken from the pieces
     * already built, which are in world space, and hung at the root.
     *
     * Under a node of its own that stands at the middle of it, with the mesh
     * written from there. Nothing moves for that, and a wheel put together
     * here can be turned by turning its node, which about the middle of the
     * car would swing it off the axle.
     */
    const mergedMesh = (segment) => {
      const cut = [];
      for (const piece of segment.cuts) {
        const source = builtPieces && builtPieces.pieces[piece.source];
        if (!source) continue;
        let slice = FbxEdits.slice(source, piece.faces);
        if (!slice.triangleCount) continue;
        const worn = segment.material != null ? segment.material : piece.material;
        if (worn != null && currentPalette[worn]) slice = FbxEdits.paint(slice, worn);
        cut.push(slice);
      }
      if (!cut.length) return null;
      const joined = cut.length === 1 ? cut[0] : FbxEdits.join(cut);
      /* The slots on those triangles are the scene's, and a mesh carries a
       * palette of its own. So what it actually uses is gathered, in the order
       * it is met, and the triangles are pointed at that. */
      const local = new Map();
      const palette = [];
      const materials = new Float32Array(joined.materials.length);
      for (let i = 0; i < joined.materials.length; i++) {
        const slot = Math.round(joined.materials[i]);
        if (!local.has(slot)) {
          const entry = currentPalette[slot] || palette[0] || currentPalette[0];
          if (!entry) { local.set(slot, 0); } else {
            local.set(slot, palette.length);
            palette.push(entry);
          }
        }
        materials[i] = local.get(slot);
      }
      const at = meshes.length;
      const pivot = FbxEdits.pivotOf(joined);
      meshes.push({
        name: segment.name || 'merged',
        mesh: {
          triangleCount: joined.triangleCount,
          hasUv: joined.hasUv,
          positions: FbxEdits.about(joined.positions, pivot),
          normals: joined.normals,
          uvs: joined.uvs,
          materials,
        },
        palette,
      });
      return { at, pivot };
    };

    // A node for every model, whether or not it holds a mesh: a rig or a pivot
    // is where its children hang from.
    const nodes = new Map();
    for (const [key, frame] of frames) {
      nodes.set(key, {
        name: frame.model ? frame.model.displayName : '',
        matrix: FbxTransform.localMatrix(frame.properties),
        mesh: null,
        children: [],
      });
    }
    const renames = [];
    sceneParts.forEach((part, index) => {
      const node = nodes.get(part.key);
      if (!node) return;
      const at = meshFor(part, index, kept.get(index));
      if (at >= 0) node.mesh = at;
      /* A panel hangs under the node its part was cut from, at no offset of its
       * own: the mesh is in that node's space already, and whatever moves the
       * node goes on moving every panel of it. */
      for (const panel of panels.get(index) || []) {
        const mesh = meshFor(part, index, [panel], panel.name);
        if (mesh < 0) continue;
        node.children.push({
          name: panel.name || node.name,
          matrix: FbxTransform.identity(),
          mesh,
          children: [],
        });
      }
      /* A part renamed here is renamed in what goes out — but only where the
       * node still stands for one part. The pieces of a split share the node
       * they were cut from and go out as one mesh under it, so there is one
       * name to be had between them and the file's is the only one that can
       * speak for all of them. A name a split gave itself is not a rename and
       * is not written: nobody asked for it. */
      const here = kept.get(index) || [];
      if (at >= 0 && here.length === 1 && here[0].renamed && here[0].name) {
        renames.push(`${node.name} → ${here[0].name}`);
        node.name = here[0].name;
      }
    });

    const roots = [];
    for (const [key, frame] of frames) {
      const node = nodes.get(key);
      const parent = frame.parent !== null ? nodes.get(frame.parent) : null;
      if (parent && parent !== node) parent.children.push(node);
      else roots.push(node);
    }

    // Drop the branches that hold nothing: an empty node is only worth keeping
    // for what hangs off it.
    const keep = (node) => {
      node.children = node.children.filter(keep);
      return node.mesh !== null || node.children.length > 0;
    };
    // The merges go on the end, one root node each, standing where it turns.
    const joined = [];
    for (const segment of merges) {
      const made = mergedMesh(segment);
      if (!made) continue;
      const matrix = Array.from(FbxTransform.identity());
      made.pivot.forEach((value, k) => { matrix[12 + k] = value; });
      joined.push({
        name: segment.name || 'merged',
        matrix,
        mesh: made.at,
        children: [],
      });
    }
    return { meshes, nodes: roots.filter(keep).concat(joined), renamed: renames };
  }

  /**
   * What the file had and the export does not.
   *
   * Most of what goes missing is meant to: removing a number plate here is
   * better than removing it at runtime. What is not acceptable is that it
   * happens in silence — a material merged away by accident leaves a car that
   * cannot be painted, and a node that loses its name leaves whatever looks
   * that name up with nothing to find. So the export says what it dropped and
   * the removal reads as a list of expected names rather than as nothing.
   */
  /**
   * Maps a material names that the export could not write.
   *
   * This is the one omission that changes what the remaining values mean. A
   * factor is a multiplier over its map: `metallicFactor` with no
   * `metallicRoughnessTexture` beside it asserts a surface the file never
   * claimed, and glTF's default for the factor is 1, so a tyre whose map went
   * missing exports as a mirror — permanently, in a file nothing downstream
   * can correct. Supplying the images and exporting again is the fix, which
   * needs saying rather than leaving to be noticed.
   */
  function unwrittenMaps(images, textures) {
    const out = [];
    const seen = new Set();
    for (const entry of currentPalette) {
      const known = entry.mapKey || `name:${entry.name}`;
      if (seen.has(known)) continue;
      seen.add(known);
      const written = new Set([
        ...(images.has(known) ? ['baseColor'] : []),
        ...(textures.get(known) || []).map((map) => map.slot),
      ]);
      const declared = [
        ...(entry.texture ? ['baseColor'] : []),
        ...Object.keys(entry.textures || {}),
      ].filter((slot) => wanted(entry, slot));
      for (const slot of declared) {
        if (!written.has(slot)) out.push(`${entry.name} ${slot}`);
      }
    }
    return out;
  }

  function reportDropped(stats, maps) {
    const info = currentAnalysis;
    if (!info) return null;
    const written = new Set(stats.materialNames);
    const placed = new Set(stats.nodeNames);
    const named = (type) => [...new Set(info.objects
      .filter((o) => o.nodeType === type && o.name)
      .map((o) => o.name))];
    // A renamed material is written under the name it now goes by, so it is
    // not a removal; it is listed separately, since the name is the key the
    // game files paint and colour charts against.
    const materials = named('Material').filter((name) => !written.has(shownMaterial(name)));
    /* And a renamed part is the same story told about a node. Its old name is
     * not in what went out, and calling that a dropped node would be a lie
     * about what became of it. */
    const wasCalled = new Set(renamedNodes.map((entry) => entry.split(' → ')[0]));
    const nodes = named('Model')
      .filter((name) => !placed.has(name) && !wasCalled.has(name));
    const renamed = Object.entries(materialOverrides)
      .filter(([origin, set]) => typeof set.name === 'string' && set.name
        && set.name !== origin && written.has(set.name))
      .map(([origin, set]) => `${origin} → ${set.name}`)
      .concat(renamedNodes);
    const dropped = { materials, nodes, renamed, maps: maps || [] };
    if (materials.length || nodes.length || renamed.length || dropped.maps.length) {
      console.info('glTF export:'
        + (materials.length ? `\n  ${materials.length} material(s) dropped: ${materials.join(', ')}` : '')
        + (nodes.length ? `\n  ${nodes.length} node(s) dropped: ${nodes.join(', ')}` : '')
        + (renamed.length ? `\n  ${renamed.length} renamed: ${renamed.join(', ')}` : '')
        + (dropped.maps.length ? `\n  ${dropped.maps.length} map(s) named but not supplied, so `
          + `the factors beside them now stand alone: ${dropped.maps.join(', ')}` : ''));
    }
    return dropped;
  }

  /** The same, as the one line that goes on the end of the status. */
  function describeDropped(dropped) {
    if (!dropped) return '';
    const some = (names, what) => {
      if (!names.length) return null;
      const shown = names.slice(0, 3).join(', ');
      const more = names.length > 3 ? `, +${names.length - 3}` : '';
      return `${names.length} ${what} (${shown}${more})`;
    };
    const parts = [
      some(dropped.materials, dropped.materials.length === 1 ? 'material' : 'materials'),
      some(dropped.nodes, dropped.nodes.length === 1 ? 'node' : 'nodes'),
    ].filter(Boolean);
    const renamed = dropped.renamed.length
      ? ` · ${dropped.renamed.length} renamed` : '';
    // The one omission worth shouting about: a factor without the map it
    // multiplies asserts a surface the file never claimed.
    const maps = (dropped.maps || []).length
      ? ` · ${dropped.maps.length} map(s) missing — supply the images and export again` : '';
    if (!parts.length) return `${renamed || ' · nothing dropped'}${maps}`;
    return ` · dropped ${parts.join(' and ')}${renamed}${maps}`;
  }

  //: What each spelling is called, for the status line and for the failure.
  const EXPORT_NAMES = { glb: 'glTF', gltf: 'glTF', fbx: 'FBX' };

  /**
   * Write what is on screen out, in whichever spelling was asked for.
   *
   * All three are the same scene: the same meshes, the same node tree, the
   * same materials and the same pictures, gathered once and handed to whichever
   * writer. A `.glb` is one file; a `.gltf` is that file's JSON beside its
   * buffer, which is two downloads and the browser asking whether you meant
   * it; an `.fbx` is what the rest of this tool reads, written back out.
   */
  async function exportGltf(options) {
    if (!currentMesh) return;
    const format = (dom.exportFormat && dom.exportFormat.value) || 'glb';
    /* Asked for explicitly by the export menu, which is where this is
     * actually decided now — the viewport's own switch answers a different
     * question and is only where the choice defaults from. */
    const acShaders = options && typeof options.acShaders === 'boolean'
      ? options.acShaders : shadersOn();
    try {
      dom.exportGltf.disabled = true;
      setStatus(`Writing ${EXPORT_NAMES[format] || 'the model'}…`);
      await nextFrame();
      const { images, textures } = await textureBytes(currentPalette);
      const settings = (currentAnalysis && currentAnalysis.globalSettings) || {};
      // FBX counts centimetres per unit; glTF counts metres.
      const centimetres = typeof settings.unitScale === 'number' ? settings.unitScale : 1;
      const stem = ((currentDoc && currentDoc.fileName) || 'scene').replace(/\.[^.]+$/, '');
      const started = performance.now();
      // Whatever is on screen: the whole scene as a tree, or the one geometry
      // picked from the list, which has no tree to keep.
      const scene = currentGeometry
        ? {
          meshes: [{ name: stem, mesh: currentMesh, palette: currentPalette }],
          nodes: [{ name: stem, matrix: FbxTransform.identity(), mesh: 0, children: [] }],
        }
        : exportScene();
      // Which nodes went out under a name given here, so the report can tell a
      // rename from a removal.
      renamedNodes = scene.renamed || [];
      const common = {
        name: stem,
        meshes: scene.meshes,
        nodes: scene.nodes,
        images,
        textures,
        upAxis: dom.upSelect.value,
        flips: flips.slice(),
        // Which reading of a game's material is the one being written, asked
        // for in the export menu rather than taken from the viewport.
        acShaders,
      };
      let stats;
      if (format === 'fbx') {
        /* FBX is the format the axis and the units are *stated* in, so they go
         * into `GlobalSettings` where they came from and the geometry is
         * written exactly as it stands. glTF has no such field, which is why
         * the other two put the same difference on the root node's matrix. */
        const built = FbxOut.build(Object.assign({}, common, {
          settings: { unitScale: centimetres },
        }));
        const bytes = await FbxOut.serialise(built.tree);
        await download(new Blob([bytes], { type: 'application/octet-stream' }), `${stem}.fbx`);
        stats = built.stats;
        stats.bytes = bytes.length;
        stats.files = [`${stem}.fbx`];
      } else {
        const built = FbxGltf.build(Object.assign({}, common, {
          unitScale: centimetres / 100,
        }));
        stats = built.stats;
        if (format === 'gltf') {
          /* Two files, handed over as one.
           *
           * A browser downloads one thing at a time, so a pair means it
           * stopping to ask whether you meant it and then two files that have
           * to stay together and are easy to part. Zipped, it is one download
           * and arrives as what it is — and the JSON still names the buffer
           * beside it, which is where an extraction puts it. */
          const { gltf, bin } = FbxGltf.separate(built, `${stem}.bin`);
          const text = new TextEncoder().encode(gltf);
          const archive = await FbxZip.write([
            { name: `${stem}.gltf`, bytes: text },
            { name: `${stem}.bin`, bytes: bin },
          ]);
          if (archive) {
            await download(new Blob([archive], { type: 'application/zip' }), `${stem}.zip`);
            stats.bytes = archive.length;
            stats.files = [`${stem}.zip`];
          } else {
            // Somewhere with no deflate to offer: the two files separately
            // beats an archive nothing can open.
            await download(new Blob([bin], { type: 'application/octet-stream' }), `${stem}.bin`);
            await download(new Blob([text], { type: 'model/gltf+json' }), `${stem}.gltf`);
            stats.bytes = text.length + bin.length;
            stats.files = [`${stem}.gltf`, `${stem}.bin`];
          }
        } else {
          await download(new Blob([built.glb], { type: 'model/gltf-binary' }), `${stem}.glb`);
          stats.files = [`${stem}.glb`];
        }
      }
      const missingMaps = unwrittenMaps(images, textures);
      stats.format = format;
      stats.acShaders = acShaders;
      stats.dropped = currentGeometry ? null : reportDropped(stats, missingMaps);
      lastExport = stats;
      const instanced = stats.triangles > stats.stored
        ? `, ${stats.stored.toLocaleString()} stored` : '';
      setStatus(`Exported ${stats.triangles.toLocaleString()} triangles${instanced} as `
        + `${stats.files.join(' + ')} — `
        + `${stats.meshes} mesh(es) in ${stats.nodes} node(s), `
        + `${stats.vertices.toLocaleString()} vertices, `
        + `${(stats.bytes / 1048576).toFixed(1)} MiB`
        + `${stats.images ? ` with ${stats.images} image(s)` : ''} · `
        + `${(performance.now() - started).toFixed(0)} ms`
        + (stats.acShaders === undefined ? ''
          : ` · ${stats.acShaders ? "the game's own materials"
            : 'materials approximated'}`)
        + describeDropped(stats.dropped), 'ok');
    } catch (error) {
      // The save dialog's own Cancel, not a failure to write anything — there
      // is nothing wrong to report, only nothing that happened.
      if (error && error.name === 'AbortError') {
        setStatus('Export cancelled.');
      } else {
        console.error(error);
        setStatus(`Could not write the ${EXPORT_NAMES[format] || 'model'}: `
          + `${error.message}`, 'error');
      }
    } finally {
      dom.exportGltf.disabled = !currentMesh;
    }
  }

  /**
   * What the format picked in the export menu cannot carry, for the scene
   * about to be written.
   *
   * Some of this is true of every export this tool writes, whatever the
   * format: the car's own light sources and its animation clips are read for
   * the viewport alone, and no writer here has ever put either into a file.
   * The rest genuinely depends on the format, or on what the scene actually
   * has to lose — a car with no detail map loses nothing by the detail map
   * having nowhere to keep its own tiling.
   */
  function exportWarnings(format) {
    const warnings = [
      "the car's own light sources — read for the viewport, never written out",
      'animation clips — the clip slider is a preview; no writer here puts one in a file',
    ];
    if (format === 'fbx') {
      warnings.push('opacity and transmission share FBX\'s one field for how much of a '
        + 'surface is there — a windscreen at a quarter alpha and full transmission comes '
        + 'out as the product of the two, not as either on its own');
    } else {
      warnings.push('a game\'s own shader parameters beyond glTF\'s material fields — its '
        + 'stated reflectance, a clear coat, per-map tiling — are kept in `extras`, which a '
        + "viewer that only knows plain glTF ignores");
    }
    if ((currentPalette || []).some((entry) => entry.textures && entry.textures.detail)) {
      warnings.push('a detail map\'s own tiling — neither format has a second set of '
        + 'coordinates to tile it by, so it is baked into the base picture at whichever size '
        + 'fits and cannot be retiled on its own afterwards');
    }
    if (currentGeometry) {
      warnings.push('the rest of the scene — only the geometry picked from the list above is '
        + 'written, not the whole file');
    }
    return warnings;
  }

  /**
   * Ask, at the moment of export, which reading of a game's material to
   * write — rather than silently taking whatever the viewport happens to be
   * shaded with — and say plainly what the chosen format cannot carry either
   * way, so exporting is a decision rather than a surprise read out of a
   * README later.
   *
   * The game-material row only appears where there is a choice to make: a
   * file with nothing the game's own shading applies to gets no row. Where it
   * does, it defaults to whatever the viewport currently shows — the least
   * surprising guess — and can be changed for this export alone without
   * touching the viewport at all. The warnings below it stand regardless, and
   * update if the format is changed with the menu still open.
   */
  function bindExportMenu() {
    const renderWarnings = () => {
      const format = (dom.exportFormat && dom.exportFormat.value) || 'glb';
      dom.exportMenuWarnings.replaceChildren(...exportWarnings(format).map((text) => {
        const item = document.createElement('li');
        item.textContent = text;
        return item;
      }));
    };
    /**
     * Where the menu lands, worked out from the button rather than trusted to
     * CSS: fixed positioning answers to the viewport and not to `.stage`'s
     * clip or the toolbar's own wrap, so nothing upstream can still cut the
     * confirm button off — but nothing upstream is telling it where the
     * button ended up either, and that has to be measured instead.
     */
    const positionMenu = () => {
      const margin = 8;
      const button = dom.exportGltf.getBoundingClientRect();
      const width = dom.exportMenu.offsetWidth;
      let left = button.right - width;
      left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
      let top = button.bottom + 6;
      const height = dom.exportMenu.offsetHeight;
      // Below the button by default; above it instead where below would run
      // off the bottom of the window, which a tall list of warnings can do on
      // a short one.
      if (top + height > window.innerHeight - margin) {
        top = Math.max(margin, button.top - 6 - height);
      }
      dom.exportMenu.style.left = `${left}px`;
      dom.exportMenu.style.top = `${top}px`;
    };
    const openMenu = () => {
      if (!currentMesh) return;
      const has = !dom.shadersLabel.hidden;
      dom.exportShadersRow.hidden = !has;
      if (has) dom.exportShadersToggle.checked = dom.shadersToggle.checked;
      renderWarnings();
      dom.exportMenu.hidden = false;
      positionMenu();
    };
    const closeMenu = () => { dom.exportMenu.hidden = true; };

    dom.exportGltf.addEventListener('click', openMenu);
    dom.exportFormat.addEventListener('change', () => {
      if (!dom.exportMenu.hidden) renderWarnings();
    });
    dom.exportCancel.addEventListener('click', closeMenu);
    dom.exportConfirm.addEventListener('click', () => {
      const acShaders = !dom.exportShadersRow.hidden && dom.exportShadersToggle.checked;
      closeMenu();
      exportGltf({ acShaders });
    });
    // A click anywhere else is the same answer as Cancel — the menu is a
    // question, not a mode to leave open over the rest of the toolbar.
    document.addEventListener('pointerdown', (event) => {
      if (dom.exportMenu.hidden) return;
      if (event.target.closest('.export-wrap')) return;
      closeMenu();
    });
    document.addEventListener('keydown', (event) => {
      if (!dom.exportMenu.hidden && event.key === 'Escape') closeMenu();
    });
  }

  /**
   * Say which parts the mouse has picked, and pick them out on the model.
   *
   * A part is one model's mesh: what the file calls a part, not a material and
   * not a triangle. Several can be picked at once, because merging them is an
   * edit over more than one — the last one picked is the one the readout
   * describes and the one a single-part edit acts on. An empty list is nothing
   * selected.
   */
  /** Open or fold the row of view settings, which only a narrow stage folds. */
  function unfoldView(open) {
    dom.viewTools.classList.toggle('open', open);
    dom.viewToggle.setAttribute('aria-expanded', String(open));
  }

  function setSelection(indices) {
    // What was picked is told where a narrow stage has the view's settings.
    unfoldView(false);
    const seen = new Set();
    selectedParts = indices.filter((index) => {
      if (!Number.isInteger(index) || index < 0 || index >= partTable.length) return false;
      if (seen.has(index)) return false;
      seen.add(index);
      return true;
    });
    selectedPart = selectedParts.length ? selectedParts[selectedParts.length - 1] : -1;
    if (viewer) viewer.setSelectedParts(selectedParts);
    if (selectedPart < 0) {
      dom.partInfo.hidden = true;
      dom.partName.value = '';
      dom.partDetail.textContent = '';
      updateEditControls();
      return;
    }
    // Exporters write names like a filing system; show enough to recognise the
    // part and keep the whole of it for the tooltip.
    const shorten = (text) => (text.length > 44 ? `${text.slice(0, 43)}…` : text);
    const part = partTable[selectedPart];
    /* The field is the name, so it holds the name and nothing else — and it
     * holds the whole of it, however long, because what is in it is what will
     * be kept if it is typed into. Only the line beside it is shortened. */
    const nameless = part.name === UNNAMED;
    dom.partName.value = nameless ? '' : part.name;
    dom.partName.placeholder = nameless ? `${UNNAMED} — type a name` : '';
    if (selectedParts.length > 1) {
      const chosen = selectedParts.map((index) => partTable[index]);
      const triangles = chosen.reduce((sum, entry) => sum + entry.triangles, 0);
      dom.partDetail.textContent = `and ${chosen.length - 1} more · `
        + `${triangles.toLocaleString()} triangles picked · `
        + 'click one part on its own to rename it';
      dom.partDetail.title = chosen.map((entry) => entry.name).join('\n');
      dom.partInfo.hidden = false;
      updateEditControls();
      return;
    }
    const size = [0, 1, 2].map((k) => part.max[k] - part.min[k]);
    const materials = (part.materials || []).filter(Boolean).map(shownMaterial);
    dom.partDetail.textContent = `${part.triangles.toLocaleString()} triangles · `
      + `${size.map((v) => (Math.abs(v) >= 1 ? v.toFixed(1) : v.toFixed(3))).join(' × ')} units`
      + (materials.length ? ` · ${shorten(materials.slice(0, 2).join(', '))}` : '');
    dom.partDetail.title = materials.join(', ');
    dom.partInfo.hidden = false;
    updateEditControls();
  }

  /** Pick one part and nothing else, or -1 for nothing at all. */
  function setSelectedPart(index) {
    setSelection(index >= 0 ? [index] : []);
  }

  /**
   * Add a part to what is picked, or take it back out.
   *
   * What a modified click does, and the only way to reach a merge: there is no
   * list of parts to tick, so the model itself is the list.
   */
  function togglePart(index) {
    if (!Number.isInteger(index) || index < 0) {
      setSelection([]);
      return;
    }
    setSelection(selectedParts.includes(index)
      ? selectedParts.filter((entry) => entry !== index)
      : [...selectedParts, index]);
  }

  /** Mark on the model whichever material the pointer or the open row names. */
  function updateHighlight() {
    if (!viewer) return;
    const open = dom.materials.querySelector('.material[open]');
    const hovered = dom.materials.querySelector('.material:hover');
    const row = hovered || open;
    viewer.setHighlight(row ? Number(row.dataset.index) : -1);
  }

  function bindMaterials() {
    const keyOf = (event) => {
      const row = event.target.closest('.material');
      return row ? row.dataset.key : null;
    };

    dom.materials.addEventListener('input', (event) => {
      const field = event.target.dataset.field;
      const name = keyOf(event);
      if (!name || !field || field === 'name') return;
      if (field === 'colour') editMaterial(name, { colour: FbxPalette.fromHex(event.target.value) });
      else editMaterial(name, { [field]: Number(event.target.value) });
    });

    // A name is committed when it is finished with, not letter by letter: the
    // list is rebuilt around it, and rebuilding it under a half-typed name
    // would take the field away mid-word.
    dom.materials.addEventListener('change', (event) => {
      if (event.target.dataset.field !== 'name') return;
      const key = keyOf(event);
      if (key) renameMaterial(key, event.target.value);
    });
    dom.materials.addEventListener('keydown', (event) => {
      if (event.target.dataset.field !== 'name') return;
      if (event.key === 'Enter') event.target.blur();
      else if (event.key === 'Escape') {
        event.target.value = event.target.defaultValue;
        event.target.blur();
      }
    });

    dom.materials.addEventListener('change', (event) => {
      if (event.target.dataset.field !== 'preset') return;
      const name = keyOf(event);
      const chosen = FbxPalette.preset(event.target.value);
      if (!name || !chosen) return;
      const { id, label, ...values } = chosen;
      editMaterial(name, values);
      event.target.value = '';
    });

    /* Leaving an image out, or taking that back.
     *
     * A model arrives with whatever its folder held, and not all of it is
     * wanted: a normal map that fights the geometry, a lightmap baked for
     * another renderer. Dropping one here keeps it out of the viewport and out
     * of the export, and the row goes on saying which file the material names
     * so the choice can be undone. */
    dom.materials.addEventListener('click', (event) => {
      const button = event.target.closest('[data-action="drop"]');
      if (!button) return;
      const name = button.dataset.key;
      const slot = button.dataset.slot;
      if (!name || !slot) return;
      const set = materialOverrides[name] || {};
      const dropped = new Set(set.dropped || []);
      if (dropped.has(slot)) dropped.delete(slot);
      else dropped.add(slot);
      const next = Object.assign({}, set);
      if (dropped.size) next.dropped = [...dropped];
      else delete next.dropped;
      // A material with nothing set on it at all is not an assignment.
      if (Object.keys(next).length) materialOverrides[name] = next;
      else delete materialOverrides[name];
      refreshPalette();
      persist();
      renderMaterials();
      refreshTextures();
    });

    dom.materials.addEventListener('click', (event) => {
      if (event.target.dataset.action !== 'reset') return;
      const name = keyOf(event);
      if (!name) return;
      delete materialOverrides[name];
      persist();
      refreshPalette();
      renderMaterials();
    });

    ['pointerover', 'pointerout', 'toggle'].forEach((type) => {
      dom.materials.addEventListener(type, updateHighlight, true);
    });
    dom.materials.addEventListener('pointerleave', () => {
      if (viewer) viewer.setHighlight(-1);
    });

    dom.materialsSave.addEventListener('click', saveAssignment);
    dom.materialsClear.addEventListener('click', clearMaterials);
  }

  /* The FBX properties a material is expected to have, so that what is left
   * over is what the file said in its own words. Every reader here writes
   * these; a game's own parameters — `fresnelEXP`, `ksDiffuse`, `isAdditive` —
   * are the ones with nowhere standard to sit. */
  const STANDARD_PROPERTIES = new Set([
    'ShadingModel', 'MultiLayer', 'EmissiveColor', 'EmissiveFactor', 'AmbientColor',
    'AmbientFactor', 'DiffuseColor', 'DiffuseFactor', 'TransparentColor',
    'TransparencyFactor', 'Opacity', 'NormalMap', 'Bump', 'BumpFactor',
    'DisplacementColor', 'DisplacementFactor', 'VectorDisplacementColor',
    'VectorDisplacementFactor', 'SpecularColor', 'SpecularFactor', 'Shininess',
    'ShininessExponent', 'ReflectionColor', 'ReflectionFactor', 'Metallic',
    'Roughness', 'AlphaMode', 'AlphaCutoff', 'Transmission', 'TintsTexture',
    'ShaderName',
    /* The clear coat among them, which is read into `coat` and written back
     * from there. Left out of this list it is carried twice — once as the
     * reflectance the reading came to, once as the tint and the index of
     * refraction a 3ds Max Physical Material states it with — and the second
     * pair is applied to the first: a coat read at the 4% a lacquer has comes
     * back at 0.0016, and a car's paint loses the sharp mirror that makes it
     * paint after one trip through this tool. */
    'CoatColor', 'CoatIor', 'CoatShininess',
  ]);

  /**
   * What a file said about a material in its own words.
   *
   * A game states a surface in parameters of its own — `fresnelEXP` for how
   * fast a reflection comes up, `isAdditive` for how it is put back,
   * `detailUVMultiplier` for how often a grain is tiled — and most of them
   * have nowhere standard to sit in an FBX or a glTF. They are read here, and
   * carried through the palette so that an export can put them back where the
   * format allows it: a car written out and opened again is then the car that
   * went in rather than a PBR approximation of it.
   */
  function statedProperties(props) {
    const out = {};
    for (const [key, value] of Object.entries(props)) {
      if (STANDARD_PROPERTIES.has(key)) continue;
      if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
      else if (Array.isArray(value) && value.every((v) => typeof v === 'number')) {
        out[key] = value.slice();
      }
    }
    return out;
  }
  /**
   * The surface as the game itself states it, for a material that came from a
   * `.kn5`, or null for one that did not.
   *
   * Two numbers are the whole of it. `weight` is how much of the light the
   * surface takes — `ksAmbient` and `ksDiffuse` against the pair most
   * materials state, which is what the picture is read through. `facing` is
   * what it reflects head-on — `fresnelC` held under `fresnelMaxLevel`, which
   * is what the Schlick term is built on.
   *
   * Neither is split between a diffuse and a conductor, because the game does
   * not split them: it shades a car with a Blinn-Phong highlight and a Fresnel
   * over it, and chrome is a material whose reflection an artist set high
   * rather than a metal. The split is this tool's reading of that, and it is
   * what the switch turns off.
   *
   * A file with no shader name is not a game's material and gets nothing here
   * — its `fresnelC` would be a parameter it never wrote.
   *
   * Nor is a name that merely looks like one. `ShaderName` is filled in from a
   * `.kn5`'s own field, but also from a glTF's `extras.shader` on the way back
   * in — and this project writes that `extras` field on every material it
   * exports, game or not, so the name survives round-trips of its own. Worse,
   * some Sketchfab downloads arrive already carrying a cosmetic label there —
   * a BMW's glass stated `PBR_Blend(d_glass)`, put there by whatever exporter
   * made the file, months before this tool ever saw it. Read at face value
   * that is a `ShaderName` with no `ks` in it anywhere, and every one of
   * `fresnelC`, `ksAmbient`, `ksDiffuse` a scalar reads off it is a default
   * this material never asked for — a stated `metallicFactor` of 1 came back
   * exported as 0, the real number thrown away for one nobody wrote. `ks`,
   * or a house alias of it, is what every shader the game ships actually
   * starts with; nothing else is asked to mean one.
   */
  function acSurface(props) {
    if (typeof props.ShaderName !== 'string' || !props.ShaderName) return null;
    if (!FbxAcShaders.alias(props.ShaderName).startsWith('ks')) return null;
    const scalar = FbxAcShaders.statedScalar(props);
    return {
      weight: FbxAcShaders.lightWeight(scalar),
      facing: FbxAcShaders.reflectance(scalar),
      /* And how many times each of its two pictures is tiled across it, where
       * the shader is one that states them apart.
       *
       * `ksPerPixelNM_UVMult` gives the colour and the relief a multiplier
       * each — 32 materials across the cars to hand, at a median of 12.5 and
       * 195 — which is how a tyre sidewall carries lettering at one scale and
       * a grain at another off two pictures that are otherwise the same size.
       *
       * A stated nought is a multiplier nobody set rather than one set to
       * nothing: half of them write it for the colour, and taken literally it
       * would collapse the whole picture into its first texel. */
      diffuseTiling: FbxAcShaders.tiling(scalar, 'diffuseMult'),
      normalTiling: FbxAcShaders.tiling(scalar, 'normalMult'),
    };
  }

  /** One palette entry: how a material shades, and the image it wears. */
  /**
   * What tells one material from another, for everything filed per material.
   *
   * The file's own id where there is one, and the name only for a material
   * added here, which has no id and is unique by name anyway. Not the name
   * alone: a 3ds Max scene can file every material in a car under the car's
   * own name, and a name taken for an identity then makes one material of a
   * paint, a leather and a chrome — or, once they are written apart, hands all
   * three the first one's pictures.
   */
  const mapKeyOf = (uid, name) => (uid == null ? `name:${name}` : `uid:${uid}`);

  function materialEntry(material, analysis, index) {
    const info = analysis || currentAnalysis;
    const resolve = (index || objectIndex).resolve;
    // Template defaults sit underneath, so a material with no Properties70
    // still gets the colour and finish its type declares.
    const props = FbxAnalyze.resolvedProperties(material, info.templates);
    const look = FbxAnalyze.materialAppearance(props);
    const maps = materialTextures(material, resolve, info.connections);
    const { baseColor, ...rest } = maps;
    /* Where on their pictures this material's maps are read.
     *
     * Stated per map by both formats that state it at all, and taken here
     * from whichever of them says so — the base colour first, since that is
     * the one that is drawn. A material's maps share the surface's own
     * coordinates and a file that moves one moves all of them: this TVR's
     * body states the same twentieth-scale on its paint as on the panel map
     * beside it, and Blender and Sketchfab both write it that way round.
     * One placement per material is what the shader can carry, and carrying
     * the base colour's is carrying the one that would otherwise be wrong. */
    const placement = [baseColor, ...Object.values(rest)]
      .find((map) => map && map.uvScale) || null;
    /* And whether the picture repeats past its own edges, taken the same way
     * round and for the same reason.
     *
     * A coordinate that runs outside 0 to 1 means one thing under a repeating
     * texture and another under a clamped one, and a file states which per
     * texture. This car's sunstrip carries UVs from -0.36 to 1.36 with the
     * picture clamped: read as repeating, the word across the top of the
     * windscreen is drawn three times over and none of them where it belongs. */
    const bound = baseColor || Object.values(rest).find(Boolean) || null;
    return {
      name: material.displayName,
      uid: material.uid,
      // What the pictures it wears are filed under, which its name cannot be.
      mapKey: mapKeyOf(material.uid, material.displayName),
      // Values are linear, which is what the shader works in.
      colour: look.colour,
      specular: look.specular,
      roughness: look.roughness,
      // The clear coat over it: a sharp mirror laid on a base that need not be
      // sharp at all, which is what makes car paint read as car paint.
      coat: look.coat,
      coatRoughness: look.coatRoughness,
      opacity: look.opacity,
      /* And how much of the light goes through rather than off it, which is
       * what a sheet of glass is. Read but never edited, like the blend mode
       * beside it: it is carried so an export can put it back. */
      transmission: look.transmission,
      // Whatever the file says it is: a .blend and a glTF state a metalness
      // outright, and so does an FBX written from a Physical Material or a
      // standardSurface. A plain Phong material states none, and is a
      // dielectric.
      metallic: look.metallic,
      // Read but never edited: what the surface gives off, and how the file
      // asked to be blended. Both are carried so an export can put them back.
      emissive: look.emissive.slice(),
      alphaMode: look.alphaMode,
      alphaCutoff: look.alphaCutoff,
      // Kept so an assignment can always be undone back to the file itself —
      // the name included, since a material can be renamed and its settings
      // still have to be found under what the file called it.
      fromFile: {
        name: material.displayName,
        colour: look.colour.slice(),
        // The colour before a metalness split it between diffuse and
        // reflectance, which is what the Materials tab edits.
        base: look.base.slice(),
        specular: look.specular.slice(),
        emissive: look.emissive.slice(),
        roughness: look.roughness,
        opacity: look.opacity,
        transmission: look.transmission,
        metallic: look.metallic,
        alphaMode: look.alphaMode,
        alphaCutoff: look.alphaCutoff,
      },
      texture: baseColor || null,
      // How that picture is placed on the surface, where the file moves it.
      uvScale: placement ? placement.uvScale.slice() : null,
      uvOffset: placement ? placement.uvOffset.slice() : null,
      // And whether it repeats past its edges or is held to them.
      wrapS: bound ? bound.wrapS : 10497,
      wrapT: bound ? bound.wrapT : 10497,
      /* How many times the grain is tiled across the surface.
       *
       * The game states it beside the map, and it is the whole of what makes a
       * detail map a detail: the same leather at 1 is a stretched sheet and at
       * 60 is leather. A material that says it wears none has none, whatever
       * map it also names — an Audi S8 has four such, and drawn they would be
       * a sheet of carbon over a plain grey panel. */
      detailTiling: props.useDetail === 0 ? 0
        : (typeof props.detailUVMultiplier === 'number'
          ? props.detailUVMultiplier : 1),
      /* How much of the slope of that grain is taken. A game states it
       * beside the map, and it is the difference between leather and a
       * photograph of leather on something flat. */
      detailNormalBlend: typeof props.detailNormalBlend === 'number'
        ? props.detailNormalBlend : 1,
      // How much of the sun's highlight the surface takes, where it says.
      specularWeight: look.specularWeight,
      /* And the shape of what it returns of the world: how fast the
       * reflection rises as the surface turns away, and how far it is let
       * get. A game states both; nothing else states either, and then the
       * plain Schlick stands. */
      fresnelExp: look.fresnelExp,
      fresnelCeiling: look.fresnelCeiling,
      /* How tight it answers a light with, where it says so apart from how
       * rough it is, and whether what it returns is added on top of what is
       * behind it rather than covering it. */
      sunRoughness: look.sunRoughness,
      additive: look.additive,
      /* Whether the colour is read through the picture or replaced by it.
       *
       * Most files mean the second: a flat colour is a stand-in for the map
       * that was not written beside it. A game's material means the first —
       * everything it states about a surface is stated for the whole of it,
       * and the picture is the pattern rather than the paint. An Audi S8's
       * wheels are a grey panel map at three per cent of the light, and drawn
       * either way round they are the difference between black rims and
       * white ones. */
      tintTexture: props.TintsTexture === 1 || props.TintsTexture === true,
      /* And what the file said in its own words, kept so an export can put it
       * back: a game states most of a surface in parameters no format has a
       * slot for, its own shading model among them. */
      shader: typeof props.ShaderName === 'string' ? props.ShaderName : null,
      /* And what that name comes to, which is the part worth reading at a
       * glance: `ksPerPixelMultiMap_AT_NMDetail` and `ksPerPixelMultiMap` are
       * the same surface with different suffixes, and a list of thirty
       * materials wants the family rather than thirty long names.
       *
       * Worked out here rather than where the list is drawn, because the list
       * is drawn by a module that is loaded on its own by the unit harness and
       * has no shader table to ask. */
      shaderFamily: typeof props.ShaderName === 'string' && props.ShaderName
        ? FbxAcShaders.describe(props.ShaderName).family : null,
      stated: statedProperties(props),
      /* And the same surface as the game states it, beside the one derived
       * from it above.
       *
       * Both are carried so the switch between them costs a uniform rather
       * than a rebuild: a palette re-derived per click would have to be
       * regrouped, re-sorted and re-uploaded, and a material crossing between
       * the opaque and the blended halves would re-sort half a million
       * triangles and the sun's view with them.
       *
       * What differs is the metalness. A kn5 states none, and the reader
       * infers one from how much the surface reflects facing you — which is
       * the approximation this switch exists to be able to turn off. With it
       * off there is no conductor and no split: the albedo is the whole of the
       * light the surface takes, and the reflection is the Fresnel the file
       * stated, uncapped by what a dielectric is allowed. */
      ac: acSurface(props),
      // The maps this tool does not show, kept as they were read.
      textures: rest,
      layer: -1,
    };
  }

  /**
   * The real colours of the materials this geometry uses.
   *
   * A per-polygon material index does not name a material directly: it indexes
   * the materials connected to the *model* that owns the geometry, in the
   * order those connections appear. So the palette has to be resolved through
   * the connection graph rather than read off the geometry record.
   */
  function materialPalette(entry) {
    const info = currentAnalysis;
    if (!info || !info.connections.length) return [];
    const { resolve } = objectIndex;
    let model = info.objects.find((o) => o.node === entry);
    if (!model) return [];

    // A Model may hold its own geometry; otherwise walk Geometry -> Model.
    if (model.nodeType !== 'Model') {
      const geometry = model;
      const link = info.connections.find((c) => c.kind === 'OO' && resolve(c.src) === geometry);
      model = link ? resolve(link.dst) : null;
      if (!model) return [];
    }

    return info.connections
      .filter((c) => c.kind === 'OO' && resolve(c.dst) === model)
      .map((c) => resolve(c.src))
      .filter((o) => o && o.nodeType === 'Material')
      .map((m) => materialEntry(m));
  }

  /* --------------------------------------------------------------- textures */

  /** Basename of a path written with either separator, lowercased. */
  function baseName(path) {
    return String(path).split(/[\\/]/).pop().toLowerCase();
  }

  /**
   * The supplied file a texture record names, by name and then by stem.
   *
   * A model usually names the picture it wants and the picture is there. A
   * BeamNG car names the one its artist authored — `bolide_main_b.color.png` —
   * and ships the one the game converted, `bolide_main_b.color.DDS`, so an
   * exact match finds nothing and every surface of the car comes up bare.
   * Falling back to the name without its extension finds it, and is the same
   * kind of allowance as matching by name rather than by path: what a file is
   * called is what it is, and which encoder last touched it is not.
   *
   * Only where the exact name is not there, so a folder holding both keeps
   * whichever the model actually asked for.
   */
  function suppliedFor(supplied, path) {
    const name = baseName(path);
    const exact = supplied.get(name);
    if (exact) return exact;
    const stem = name.replace(/\.[^.]*$/, '');
    if (!stem || stem === name) return undefined;
    for (const [key, file] of supplied) {
      if (key.replace(/\.[^.]*$/, '') === stem) return file;
    }
    return undefined;
  }

  /** A record's own image: embedded bytes, or the file it names. */
  function imageOf(object) {
    const node = object.node;
    const content = node.children.find((c) => c.name === 'Content');
    const bytes = content && content.props.find((p) => p.value instanceof Uint8Array);
    if (bytes && bytes.value.length) {
      return { name: object.displayName, path: '', embedded: bytes.value };
    }
    const path = FbxAnalyze.pathValue(node, ['RelativeFilename'])
      || FbxAnalyze.pathValue(node, ['FileName'])
      || FbxAnalyze.pathValue(node, ['Filename']);
    if (typeof path === 'string' && path) {
      return { name: object.displayName, path, embedded: null };
    }
    return null;
  }

  /**
   * Follow a texture down to the image it ends at.
   *
   * A Texture may hold the image itself, or name a Video clip that does — and
   * a 3ds Max export can put several nodes in between, colour-correcting or
   * mixing one texture into another, with the bitmap several links down.
   * Anything that ends at no image at all is a procedural map we cannot draw.
   */
  function imageBehind(object, resolve, connections, seen) {
    const found = [];
    (function walk(node) {
      if (!node || seen.has(node) || seen.size > 64) return;
      seen.add(node);
      const own = imageOf(node);
      if (own) found.push(own);
      for (const conn of connections) {
        if (resolve(conn.dst) === node) walk(resolve(conn.src));
      }
    })(object);
    // A Texture that names a file may still have the bytes on the Video clip
    // below it, so what is embedded anywhere in the chain wins.
    return found.find((image) => image.embedded) || found[0] || null;
  }

  /**
   * Every texture bound to a material, by the glTF map it fills.
   *
   * A Texture attaches to a Material through an object-to-property connection
   * naming the property it drives. The base colour, the metallic-roughness
   * map and the one that shapes the surface are drawn; the rest are read all
   * the same, so that an export can put them back where it found them rather
   * than write a car with every shut line painted on.
   *
   * The wrap modes come off the bound Texture record rather than the image:
   * a tiling tread that comes back clamped is a visible change on a wheel.
   */
  function materialTextures(material, resolve, connections) {
    const out = {};
    for (const link of connections) {
      if (link.kind !== 'OP' || resolve(link.dst) !== material) continue;
      const slot = FbxAnalyze.textureSlot(link.prop);
      if (!slot || out[slot]) continue;
      const bound = resolve(link.src);
      if (!bound) continue;
      const image = imageBehind(bound, resolve, connections, new Set());
      if (!image) continue;
      const placed = FbxAnalyze.properties(bound.node);
      const wrap = FbxAnalyze.wrapModes(placed);
      out[slot] = {
        ...image, ...wrap, ...(FbxAnalyze.uvTransform(placed) || {}),
        name: bound.displayName,
      };
    }
    return out;
  }

  /** Decode one image, from embedded bytes or a file the user supplied. */
  const KTX2_MAGIC = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

  /* Every texture is decoded with its colour and its alpha kept apart.
   *
   * Multiplied together — which is what a browser does by default, and what a
   * 2D canvas can only do — a texel at zero alpha loses its colour outright,
   * since dividing it back out is a division by nothing. That costs nothing on
   * a texel nobody sees, and everything on a material that never asked for
   * alpha in the first place: a `.dds` out of this game routinely carries an
   * alpha channel of nothing beside a picture that matters. One default
   * anywhere in the chain throws the colour away before the next call can
   * ask for it back. */
  const UNMULTIPLIED = { premultiplyAlpha: 'none' };

  const looksLikeKtx2 = (bytes) => bytes && bytes.length > 12
    && KTX2_MAGIC.every((byte, i) => bytes[i] === byte);

  /**
   * A KTX2 texture, decoded here rather than by the browser.
   *
   * KTX2 is not an image format: it holds blocks meant for a GPU, and no
   * browser will make a picture of it. Ours comes back as pixels, which are
   * handed on as an ImageBitmap like any other texture.
   */
  async function decodeKtx2(bytes) {
    const mark = FbxWasm.mark();
    try {
      const image = FbxWasm.decodeKtx2(bytes);
      return await createImageBitmap(
        new ImageData(image.rgba, image.width, image.height), UNMULTIPLIED);
    } catch (error) {
      console.warn('KTX2:', error.message);
      return null;
    } finally {
      FbxWasm.release(mark);
    }
  }

  /**
   * The flattened picture inside a Photoshop document.
   *
   * Same case as a KTX2: no browser will make an image of one, and 3ds Max
   * scenes name them freely — a tyre whose tread lives in a `.psd` is a plain
   * black ring without this.
   */
  async function decodePsd(bytes) {
    try {
      const image = FbxPsd.decode(bytes);
      if (!image) return null;
      return await createImageBitmap(
        new ImageData(image.rgba, image.width, image.height), UNMULTIPLIED);
    } catch (error) {
      console.warn('PSD:', error.message);
      return null;
    }
  }

  /**
   * The picture inside a DirectDraw Surface.
   *
   * Same case again: no browser will make an image of a `.dds`, and Assetto
   * Corsa keeps almost every texture in one — 111 of the 135 in a single car —
   * so a `.kn5` without this opens as a grey model with its paint, its badges
   * and its dials all missing.
   */
  async function decodeDds(bytes) {
    try {
      const image = FbxDds.decode(bytes);
      if (!image) return null;
      return await createImageBitmap(
        new ImageData(image.rgba, image.width, image.height), UNMULTIPLIED);
    } catch (error) {
      console.warn('DDS:', error.message);
      return null;
    }
  }

  async function decodeTexture(request, supplied) {
    /* The skin first, if one is on.
     *
     * This is the one place a supplied file beats an embedded one, and it is
     * the game's own rule rather than a preference: a `.kn5` holds the car
     * unpainted and everything under `skins/<name>/` replaces the texture of
     * that name for as long as that skin is chosen. Which skin is the question
     * the folder is asking, so nothing is chosen here until somebody does.
     */
    const wornFile = wearing && wearing.images.get(baseName(request.path || request.name));
    if (wornFile) {
      const painted = await decodeSupplied(wornFile);
      if (painted) return painted;
    }
    if (request.embedded) {
      if (looksLikeKtx2(request.embedded)) return decodeKtx2(request.embedded);
      if (FbxPsd.looksLikePsd(request.embedded)) return decodePsd(request.embedded);
      if (FbxDds.looksLikeDds(request.embedded)) return decodeDds(request.embedded);
      const blob = new Blob([request.embedded]);
      try {
        return await createImageBitmap(blob, UNMULTIPLIED);
      } catch (error) {
        return null;                       // an image format the browser refuses
      }
    }
    const file = suppliedFor(supplied, request.path);
    return file ? decodeSupplied(file) : null;
  }

  /** One file from disk as an image, whichever of the four kinds it is. */
  async function decodeSupplied(file) {
    if (/\.ktx2$/i.test(file.name)) {
      return decodeKtx2(new Uint8Array(await file.arrayBuffer()));
    }
    if (/\.psd$/i.test(file.name)) {
      return decodePsd(new Uint8Array(await file.arrayBuffer()));
    }
    if (/\.dds$/i.test(file.name)) {
      return decodeDds(new Uint8Array(await file.arrayBuffer()));
    }
    try {
      return await createImageBitmap(file, UNMULTIPLIED);
    } catch (error) {
      return null;
    }
  }

  /**
   * Decode each distinct image of one kind once and assign it an array layer,
   * dropping any that could not be loaded so the shader falls back to what the
   * material states on its own.
   */
  async function resolveLayer(palette, pick, field) {
    const requests = [];
    const layerOf = new Map();
    for (const material of palette) {
      const request = pick(material);
      material[field] = -1;
      if (!request) continue;
      const key = request.embedded
        ? `embedded:${request.name}` : `file:${baseName(request.path)}`;
      if (!layerOf.has(key)) {
        layerOf.set(key, requests.length);
        requests.push(request);
      }
      material[field] = layerOf.get(key);
    }
    if (!requests.length) {
      return { images: [], names: [], missing: [], unreadable: [], requested: 0 };
    }

    const named = (request) => baseName(request.path) || request.name;
    const decoded = await Promise.all(requests.map((r) => decodeTexture(r, suppliedImages)));

    // Compact the layers so only successfully decoded images take a slot.
    const remap = new Map();
    const images = [];
    const names = [];
    decoded.forEach((image, index) => {
      if (image) {
        remap.set(index, images.length);
        images.push(image);
        names.push(named(requests[index]));
      }
    });
    for (const material of palette) {
      material[field] = remap.has(material[field]) ? remap.get(material[field]) : -1;
    }
    // Two different things go wrong here and they need different words. A file
    // nobody supplied is answered by supplying it; a file that is sitting in
    // the folder and will not decode is not, and telling someone to drop in
    // what they have already dropped in is the tool being wrong about its own
    // state rather than about theirs.
    const failed = requests.filter((_, index) => !decoded[index]);
    const absent = (request) =>
      !request.embedded && !suppliedFor(suppliedImages, named(request));
    return {
      images,
      names,
      missing: failed.filter(absent).map(named),
      unreadable: failed.filter((r) => !absent(r)).map(named),
      requested: requests.length,
    };
  }

  /**
   * How far a height map is allowed to tilt a normal, as the slope it stands
   * for. A bump map says how high the surface is and not which way it faces,
   * so the slope has to be read off the neighbouring texels and scaled by
   * something; four is what makes a leather grain read as grain and a tyre's
   * lettering stand off its sidewall without either turning to gravel.
   */
  const BUMP_RELIEF = 4;

  /**
   * How large a picture the grain may be baked into.
   *
   * Two thousand and forty-eight is what the paint maps to hand are: a car
   * whose body is 2048 and whose grain is 512 comes out at 2048, the size it
   * already was. It is a ceiling rather than a target — a 256-pixel badge with
   * a 512-pixel grain over it comes out at 512 and no more.
   */
  const BAKE_LIMIT = 2048;

  /**
   * The images the viewer draws with: the base colour, the map that says how
   * metallic and how rough the surface is at each texel, and the map that says
   * what shape it is between its own vertices.
   *
   * Only the first is a picture. A metallic-roughness map is read so that a
   * material stating one metalness for the whole of itself, over a map that
   * varies it, is drawn as the map has it — a tyre whose file leaves
   * `metallicFactor` out takes glTF's default of 1, and drawn at that it is a
   * white mirror with its tread cancelled. A bump or normal map is read so
   * that a surface modelled flat and detailed by its maps is not drawn flat.
   */
  const wanted = (entry, slot) => !(entry.droppedMaps || []).includes(slot);

  /**
   * Whether the skin that is on is what supplies a texture, rather than the
   * car itself.
   *
   * The same question `decodeTexture` asks before it reaches for the embedded
   * picture, asked here of a request that has not been decoded yet — a skin
   * replaces the texture of a name and a material names one, so the answer is
   * in the two names and needs neither picture.
   */
  const fromSkin = (request) => !!(wearing && request
    && wearing.images.has(baseName(request.path || request.name)));

  /**
   * Whether an image states a direction or a height.
   *
   * The same slot carries both. A tangent-space normal map is three channels
   * of a unit vector, and since most of a surface faces roughly the way it
   * already did, it comes out overwhelmingly blue with red and green around
   * the middle. A bump map is a height, which is to say grey. Told apart the
   * wrong way round, a normal map read as a height gives a surface shaped by
   * its own blue channel and a bump map read as a direction tips every normal
   * towards the same corner.
   *
   * Decided on a thumbnail rather than the whole image: this is a question
   * about the image as a whole, and a 32-pixel square answers it.
   */
  function looksLikeNormalMap(image, edge = 32) {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = edge;
      canvas.height = edge;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(image, 0, 0, edge, edge);
      const pixels = context.getImageData(0, 0, edge, edge).data;
      let red = 0;
      let green = 0;
      let blue = 0;
      const count = pixels.length / 4;
      for (let i = 0; i < pixels.length; i += 4) {
        red += pixels[i];
        green += pixels[i + 1];
        blue += pixels[i + 2];
      }
      red /= count * 255;
      green /= count * 255;
      blue /= count * 255;
      // Blue well ahead of the other two is the tell, and it is the one a grey
      // image cannot fake however bright or dark it is.
      return blue - Math.max(red, green) > 0.1
        && Math.abs(red - 0.5) < 0.25 && Math.abs(green - 0.5) < 0.25;
    } catch (error) {
      return false;                // unreadable pixels: treat it as a height
    }
  }

  /**
   * How bright a detail texture is on average, as a thumbnail sees it.
   *
   * A detail map is a *grain*: what it says is where the surface is lighter or
   * darker than itself, tiled dozens of times across a panel. What it does not
   * say is how much of it the game mixes in, and the two readings are far
   * apart — a Mercedes E63's paint wears one averaging 0.24, so multiplied
   * straight its white body comes out graphite, and an Audi's leather wears
   * one at 0.28. So each is taken as neutral at its own average, and only what
   * differs from that shows. The colour a car was authored stays where it was,
   * and the grain and the cast of the picture arrive on top of it.
   *
   * `flat` for a picture that is one colour from corner to corner, which as a
   * grain is not a grain at all: nothing about it differs from its own
   * average, so there is nothing for it to say. A third of the detail maps in
   * the 67 cars to hand are that — `NULL.dds`, `PURE_RED.dds`, a numbered
   * `2.dds` — the slot filled in and never authored. Taken as a grain, the
   * greys among them come out as the nothing they are, and the 55 that are a
   * flat saturated colour repaint whatever wears them: a Jaguar Mk2 whose
   * paint names a sixteen-pixel square of pure red draws red under every skin
   * it has, liveries and previews notwithstanding.
   *
   * Which is why the flag is separate from the number rather than standing in
   * for it: whether a flat picture is a placeholder or the paint is not a
   * question about the picture, and the caller is the one that can tell.
   */
  function detailScale(image, edge = 32) {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = edge;
      canvas.height = edge;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(image, 0, 0, edge, edge);
      const pixels = context.getImageData(0, 0, edge, edge).data;
      /* Averaged in linear light, which is where the shader multiplies.
       *
       * A canvas hands back what the file holds — display-encoded — and the
       * sampler undoes that encoding before the shader sees it. Averaged as
       * read, a grain at 0.24 comes out five times too dark once its own
       * average is divided back out, and a white Mercedes draws graphite. */
      let total = 0;
      let flat = true;
      for (let i = 0; i < pixels.length; i += 4) {
        total += (FbxPalette.fromSrgb(pixels[i] / 255)
          + FbxPalette.fromSrgb(pixels[i + 1] / 255)
          + FbxPalette.fromSrgb(pixels[i + 2] / 255)) / 3;
        /* Held against the first texel exactly rather than within a
         * tolerance. Scaling a picture that is one colour leaves it that
         * colour, so a flat file answers this whatever size it was; a grain
         * fine enough to average away over 32 pixels still lands a texel or
         * two off, and stays a grain. */
        if (flat && (pixels[i] !== pixels[0] || pixels[i + 1] !== pixels[1]
          || pixels[i + 2] !== pixels[2])) flat = false;
      }
      const mean = total / (pixels.length / 4);
      // A map that reads as nothing at all is left alone rather than dividing
      // by it: an alpha of zero comes back black through a canvas.
      return { scale: mean > 0.02 ? 1 / mean : 1, flat };
    } catch (error) {
      // unreadable pixels: take it as it comes, and as a grain
      return { scale: 1, flat: false };
    }
  }

  /**
   * Whether a metallic-roughness picture carries nothing at all, rather than
   * a texel this reader should trust.
   *
   * A grain neutralises itself at its own average, so a flat one costs
   * nothing to keep — but this map is read straight, roughness out of green
   * and metalness out of blue, and a flat texel of zero states both as
   * literally as a texel that varies does. The 2005 Chrysler Crossfire
   * SRT6's own body wears a 2048-square metallic-roughness map that is
   * `rgba(0, 0, 0, 0)` corner to corner — every channel, alpha included,
   * which is not a colour anyone painted but a bake that never wrote — and
   * trusted as stated it turns a paint the file's own factor says is 96%
   * metal and fully rough into a mirror-smooth dielectric, ready to throw
   * back whatever the room around it is however dark. Dropped instead, the
   * material falls back to the flat factors it states beside the map, the
   * same as a material that bound no map at all.
   *
   * Held to alpha alone rather than to colour: a texture properly baked
   * black — metalness and roughness both meant as zero — still says so with
   * an opaque alpha, since nothing else would composite correctly. Zero
   * alpha across the whole of it is what a failed write leaves behind, not
   * what an author sets out to draw.
   */
  function imageIsBlank(image, edge = 32) {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = edge;
      canvas.height = edge;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(image, 0, 0, edge, edge);
      const pixels = context.getImageData(0, 0, edge, edge).data;
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] !== 0) return false;
      }
      return true;
    } catch (error) {
      return false;                // unreadable pixels: take it as it comes
    }
  }

  /**
   * The colour of a skin's paint chip, from the file it came in.
   *
   * Drawn at its own size and read back straight: a chip is sixty-four pixels
   * square and the point of it is the one flat colour most of it is, which a
   * resize would blend away. A canvas premultiplies, so the transparent
   * rounding at its corners comes back as black — which is why the reading
   * skips anything not solidly there.
   */
  async function chipColour(file) {
    try {
      const image = await decodeSupplied(file);
      if (!image) return null;
      const width = Math.min(image.width || 0, 2048);
      const height = Math.min(image.height || 0, 2048);
      if (!width || !height) return null;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, width, height).data;
      return FbxSkins.chipColour(pixels, width, height);
    } catch (error) {
      return null;                        // unreadable picture: nothing stated
    }
  }

  async function resolveTextures(palette) {
    /* The tiling each material states, put back before its grain is looked at
     * again.
     *
     * A picture refused as no grain takes the tiling with it, since that is
     * what the export asks before baking a grain into a picture. But this runs
     * again every time a skin goes on or comes off, and a slot switched off
     * last time is one the new picture would never be asked for — so a skin
     * bringing the paint for a slot the car had filled with a placeholder
     * would arrive too late to be looked at at all. What the file said is
     * remembered once and restored each pass, and the refusal is made afresh
     * against whichever picture is actually there. */
    for (const material of palette) {
      if (material.statedDetailTiling === undefined) {
        material.statedDetailTiling = material.detailTiling;
      }
      material.detailTiling = material.statedDetailTiling;
    }
    const base = await resolveLayer(palette,
      (m) => (wanted(m, 'baseColor') ? m.texture : null), 'layer');
    const finish = await resolveLayer(palette,
      (m) => (wanted(m, 'metallicRoughness') && m.textures
        ? m.textures.metallicRoughness : null), 'finishLayer');
    const relief = await resolveLayer(palette,
      (m) => (wanted(m, 'normal') && m.textures ? m.textures.normal : null), 'bumpLayer');
    const grain = await resolveLayer(palette,
      (m) => (wanted(m, 'detail') && m.detailTiling && m.textures
        ? m.textures.detail : null), 'detailLayer');
    /* And the picture of what a surface gives off, for the ones that give off
     * anything at all. A material stating no emission needs no map of it: a
     * brake disc binds one and states its heat as nought, and that layer would
     * be a square of atlas multiplied by black. */
    const glow = await resolveLayer(palette,
      (m) => (wanted(m, 'emissive') && m.emissive && m.emissive.some((v) => v > 0)
        && m.textures ? m.textures.emissive : null), 'emissiveLayer');
    /* And the grain's own relief, which is tiled by the same number and so is
     * worth nothing without it. Every one of the 575 materials to hand that
     * binds one binds the grain as well. */
    const fine = await resolveLayer(palette,
      (m) => (wanted(m, 'detail') && m.detailTiling && m.textures
        ? m.textures.detailNormal : null), 'detailNormalLayer');
    /* And the game's own per-texel finish, which 201 of the 528 materials
     * across the cars to hand bind — every `ksPerPixelMultiMap`, which is what
     * a car's body wears. Resolved whichever way the switch is set: it is one
     * array texture either way, and re-uploading it per click is the one thing
     * the switch was built not to do. */
    const finish2 = await resolveLayer(palette,
      (m) => (wanted(m, 'acMaps') && m.textures ? m.textures.acMaps : null),
      'acMapsLayer');
    // Which kind each layer turned out to be, and how hard to take it. A
    // normal map states its own slopes and is taken as written; a height has
    // to be turned into one, and the strength is what says how deep it reads.
    const kinds = relief.images.map((image) => looksLikeNormalMap(image));
    const scales = grain.images.map((image) => detailScale(image));
    // A metallic-roughness map that decoded to nothing wearable, unlike a
    // grain's flat colour, is not something a factor beside it can neutralise
    // — dropped here so the shader falls back to those factors outright.
    const finishBlank = finish.images.map((image) => imageIsBlank(image));
    for (const material of palette) {
      const layer = material.bumpLayer;
      material.bumpIsNormalMap = layer >= 0 ? kinds[layer] : false;
      material.bumpStrength = material.bumpIsNormalMap ? 1 : BUMP_RELIEF;
      if (material.finishLayer >= 0 && finishBlank[material.finishLayer]) {
        material.finishLayer = -1;
      }
      const read = material.detailLayer >= 0 ? scales[material.detailLayer] : null;
      /* A picture that turned out to be no grain is dropped rather than
       * multiplied in. The tiling goes with it, since that is what the export
       * asks before baking a grain into a picture — left set, a car would
       * leave carrying the flat colour the viewer had just refused to draw.
       *
       * Unless the skin that is on brought it, in which case the flat colour
       * is the paint and dropping it is what leaves the car white. A BMW Z3
       * states its paint nowhere — no `cm_skin.json`, and seven
       * `[Material_CarPaint*]` sections that name their skins and state no
       * colour — because the colour is the detail map: `body` is a
       * `ksPerPixelMultiMap` over one grey ambient-occlusion sheet every skin
       * shares, and each skin lays its own `metal_detail.dds` over it. Six of
       * the twelve are a single repeated block — pure red for Hellrot, black
       * for Schwarz, #cdae29 for Dakargelb — and refused as placeholders all
       * six draw the same white as the sheet underneath.
       *
       * So where a flat picture came from is what says what it is. The car's
       * own is the slot filled in and never authored, and is the same picture
       * under every skin it has — a Jaguar Mk2's sixteen-pixel square of pure
       * red, which its four skins do not replace and three of which are pale
       * green. One the worn skin carries is the one thing that changes when
       * the skin does, which is the definition of the paint. */
      const placeholder = read && read.flat
        && !fromSkin(material.textures && material.textures.detail);
      if (placeholder) {
        material.detailLayer = -1;
        material.detailTiling = 0;
      }
      material.detailScale = read ? read.scale : 1;
    }
    return {
      images: base.images,
      requested: base.requested,
      // A map that was named and did not arrive is worth saying so about,
      // whichever of the three it was.
      missing: [...new Set([...base.missing, ...finish.missing, ...relief.missing,
        ...grain.missing, ...glow.missing, ...fine.missing, ...finish2.missing])],
      unreadable: [...new Set([...base.unreadable, ...finish.unreadable,
        ...relief.unreadable, ...grain.unreadable, ...glow.unreadable,
        ...fine.unreadable, ...finish2.unreadable])],
      // Named, decoded, and dropped for carrying nothing — a metal-rough map
      // corner-to-corner at rgba(0,0,0,0), say.
      blank: [...new Set(finish.names.filter((_, index) => finishBlank[index]))],
      finish: finish.images,
      bump: relief.images,
      detail: grain.images,
      glow: glow.images,
      detailNormal: fine.images,
      acMaps: finish2.images,
    };
  }

  /**
   * Offer the skins that came with the car, and say what each one brings.
   *
   * A skin is worth offering for the pictures it replaces even when it says
   * nothing else, so what is counted is how many of the textures this model
   * names it has — a skin holding fifteen of an Audi's hundred and nineteen is
   * the fifteen that make it Alpine White. One that brings none of them is
   * for another car and is left out.
   */
  async function populateSkins(doc) {
    dom.skinSelect.innerHTML = '';
    wearing = null;
    if (!suppliedSkins.size || !doc || doc.format !== 'kn5') {
      dom.skinSelect.hidden = true;
      return;
    }
    const objects = FbxAnalyze.child(doc.root, 'Objects');
    const named = (type) => (objects ? objects.children : [])
      .filter((entry) => entry.name === type)
      .map((entry) => String(entry.props[1].value).split('\u0000')[0]);
    const worn = new Set(named('Video').map((n) => n.toLowerCase()));
    /* Which picture each material wears, which is what says whether a skin has
     * already painted it. The base colour alone: a skin replacing a normal map
     * has not painted anything.
     *
     * Read from the document rather than from the palette, since the palette is
     * built later than this and would be the last car's. */
    const pictures = new Map();
    for (const name of named('Material')) pictures.set(name.toLowerCase(), '');
    const info = currentAnalysis;
    if (info) {
      const { resolve } = objectIndex;
      for (const link of info.connections) {
        if (link.kind !== 'OP' || FbxAnalyze.textureSlot(link.prop) !== 'baseColor') continue;
        const material = resolve(link.dst);
        const bound = resolve(link.src);
        if (!material || !bound || material.nodeType !== 'Material') continue;
        const key = String(material.displayName || '').toLowerCase();
        if (pictures.get(key)) continue;
        pictures.set(key, baseName(String(bound.displayName || '')).toLowerCase());
      }
    }

    const read = [];
    for (const skin of suppliedSkins.values()) {
      read.push(await FbxSkins.read(skin, { worn }));
    }
    FbxSkins.settle(read, { pictures, fallback: carPaintNames, materialNames: named('Material'),
      brightness: (skin) => merged((text) => FbxSkins.paintBrightness(text, skin)) });
    /* And, for the ones still stating no colour, the chip they carry a picture
     * of — which is the only thing left saying what colour they are. Settled
     * first, since whether it is worth reading depends on which material the
     * car calls its paint and what picture that material wears. */
    for (const state of read) {
      if (state.wantsChip) {
        FbxSkins.fromChip(state, await chipColour(state.livery), pictures);
      }
    }
    const offered = read.filter((skin) => skin.replaces > 0)
      .sort((a, b) => b.replaces - a.replaces || a.name.localeCompare(b.name));
    if (!offered.length) {
      dom.skinSelect.hidden = true;
      return;
    }
    skinsOffered = offered;
    const bare = document.createElement('option');
    bare.value = '';
    bare.textContent = 'No skin — as the file has it';
    dom.skinSelect.appendChild(bare);
    for (const skin of offered) {
      const option = document.createElement('option');
      option.value = skin.name;
      option.textContent = `${skin.name} — ${skin.replaces} texture`
        + `${skin.replaces === 1 ? '' : 's'}`
        + (skin.paints.length ? ` + ${skin.paints.length} paint`
          + `${skin.paints.length === 1 ? '' : 's'}` : '');
      if (skin.paintLost) {
        option.textContent += ' · paint not placed';
        option.title = 'This skin states a colour, but no file among those '
          + 'dropped says which material it is — usually the car\'s own '
          + 'extension/ext_config.ini. Bring that with the car and the colour '
          + 'lands on the body.';
      } else if (skin.paintSuspect) {
        const { stated, corrected } = skin.paintSuspect;
        if (corrected) {
          option.textContent += ' · paint corrected';
          option.title = `The car's own config points its paint at ${stated.join(', ')}, `
            + 'which reads like rim, brake, glass or cabin shading rather than the '
            + `body, so its colour was put on ${corrected.join(', ')} instead — the `
            + 'car\'s own material that reads like paint.';
        } else {
          option.textContent += ' · paint may be misplaced';
          option.title = `The car's own config points its paint at ${stated.join(', ')}, `
            + 'which reads like rim, brake, glass or cabin shading rather than the '
            + 'body, and nothing else on the car reads like paint clearly enough to '
            + 'use instead.';
        }
      }
      dom.skinSelect.appendChild(option);
    }
    dom.skinSelect.hidden = false;
    dom.skinSelect.value = '';
  }

  /* ---------------------------------------------------- the car's own moving
   *
   * Everything under `animations/` beside a `.kn5` is one clip: `steer`,
   * `car_door_L`, `car_wiper`, `capote`. A clip names some of the model's
   * nodes and gives each of them a row of placements, and it is played by
   * *position* rather than by time — the steering wheel is however far through
   * `steer.ksanim` the front wheels are turned. So what is offered here is a
   * slider from nought to one, and the button beside it sweeps that slider.
   */

  //: What a part that is not going anywhere comes out as.
  const IDENTITY_4 = FbxTransform.identity();

  /**
   * Offer the clips that came with the car, and say what each one moves.
   *
   * A clip is read for what it says and then held against the model rather
   * than believed, which is the rule the skins are read by and is here for the
   * same reason. Of 123 clips across the 22 cars to hand, 48 name nothing but
   * `DRIVER:` nodes — the driver's rig, which is a separate model living
   * inside the game rather than beside the car — and 2 name nothing the car
   * has at all, which is a clip copied from another car. Neither is a fault in
   * the file, and neither has anything to move here, so both are counted and
   * left out of the picker rather than offered and found to do nothing.
   */
  async function populateClips(doc) {
    dom.animSelect.innerHTML = '';
    stopClip();
    clipWorn = null;
    clipsOffered = [];
    clipBase = null;
    clipPosition = 0;
    dom.animControls.hidden = true;
    if (!suppliedClips.size || !doc) {
      dom.animSelect.hidden = true;
      return;
    }
    const objects = FbxAnalyze.child(doc.root, 'Objects');
    const nodes = new Set((objects ? objects.children : [])
      .filter((entry) => entry.name === 'Model')
      .map((entry) => String(entry.props[1].value).split('\u0000')[0]));

    const read = [];
    for (const file of suppliedClips.values()) {
      let clip;
      try {
        /* Decoded for this car's nodes and no others, which is most of the
         * work saved: a steering clip names 270 and thirteen of them are here.
         * Read in full at the picker rather than when one is chosen, because
         * whether a clip is worth offering is a question about its keys. */
        clip = FbxKsanim.parse(new Uint8Array(await file.arrayBuffer()),
          { name: file.name.replace(/\.ksanim$/i, ''), loadKeys: true, only: nodes });
      } catch (error) {
        /* Not a clip, whatever it is called. A folder zipped on a Mac carries
         * an `._name.ksanim` beside every real one, and eleven of the 1,461
         * files in the cars to hand are exactly that. */
        continue;
      }
      const landed = clip.tracks.filter((track) => nodes.has(track.name));
      read.push({
        file,
        clip,
        matched: landed.length,
        moved: landed.filter((track) => FbxKsanim.moves(track)).length,
      });
    }
    /* Offered for what it moves rather than for what it names. A clip written
     * for one car and dropped beside another names some of the same nodes and
     * holds every one of them still — five of a BMW Z3's thirteen are that,
     * `steer.ksanim` among them — and offering one is offering a slider that
     * does nothing. */
    const offered = read.filter((entry) => entry.moved > 0)
      .sort((a, b) => a.clip.name.localeCompare(b.clip.name));
    const drivers = read.filter((entry) => entry.clip.driverOnly).length;
    const still = read.filter((entry) => entry.matched && !entry.moved).length;
    const stray = read.length - offered.length - drivers - still;
    if (!offered.length) {
      dom.animSelect.hidden = true;
      if (read.length) {
        console.info(`${read.length} animation(s) beside this car and none of them `
          + `moves it: ${drivers} the driver's rig, ${still} naming nodes here and `
          + `moving none of them, ${stray} naming nothing it has`);
      }
      return;
    }
    clipsOffered = offered;

    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'Not moving — as the file has it';
    dom.animSelect.appendChild(none);
    for (const entry of offered) {
      const option = document.createElement('option');
      option.value = entry.clip.name;
      option.textContent = `${entry.clip.name} — ${entry.moved} node`
        + `${entry.moved === 1 ? '' : 's'}`;
      if (entry.matched < entry.clip.tracks.length || entry.moved < entry.matched) {
        option.title = `${entry.clip.name} names ${entry.clip.tracks.length} node(s): `
          + `${entry.matched} are on this car and ${entry.moved} of those move`;
      }
      dom.animSelect.appendChild(option);
    }
    if (drivers || stray || still) {
      const note = document.createElement('option');
      note.disabled = true;
      note.textContent = `(${drivers + stray + still} more move nothing here`
        + (drivers ? ` — ${drivers} the driver's rig` : '') + ')';
      dom.animSelect.appendChild(note);
    }
    dom.animSelect.hidden = false;
    dom.animSelect.value = '';
  }

  /**
   * The scene's frames and where each part stood before anything moved it.
   *
   * Settled once per car and held: none of it changes while a clip plays, and
   * the inverse of each part's own placement is what turns an animated world
   * matrix into the difference the shader is handed.
   */
  function clipFoundation() {
    const frames = collectFrames();
    const cache = new Map();
    const inverse = new Map();
    for (const part of partTable || []) {
      if (part.key === undefined || inverse.has(part.key)) continue;
      const frame = frames.get(part.key);
      inverse.set(part.key, frame
        ? FbxTransform.invert(worldMatrix(frame, frames, cache)) : null);
    }
    return { frames, inverse };
  }

  /**
   * Where the clip that is on puts every part, as the viewer wants it.
   *
   * The vertices were baked into the model's own space by the placement the
   * file had, so what the shader is handed is the difference: the animated
   * world matrix over the inverse of the original. A part the clip does not
   * reach comes back null and is left exactly where it is — which is most of
   * a car, since a steering clip names 270 nodes and a door names two.
   */
  function clipPose() {
    if (!clipWorn || !(partTable || []).length) return null;
    if (!clipBase) clipBase = clipFoundation();
    const { frames, inverse } = clipBase;
    const placed = FbxKsanim.poseAt(clipWorn, clipPosition);
    const override = new Map();
    for (const [key, frame] of frames) {
      const matrix = placed.get(String(frame.model.displayName || ''));
      if (matrix) override.set(key, matrix);
    }
    if (!override.size) return null;
    const cache = new Map();
    let moved = 0;
    const poses = partTable.map((part) => {
      const frame = part.key === undefined ? null : frames.get(part.key);
      const was = frame ? inverse.get(part.key) : null;
      if (!frame || !was) return null;
      const now = worldMatrix(frame, frames, cache, override);
      const delta = FbxTransform.multiply(now, was);
      if (delta.every((value, at) => Math.abs(value - IDENTITY_4[at]) < 1e-7)) {
        return null;
      }
      moved += 1;
      return { matrix: delta, normal: FbxTransform.normalMatrix(delta) };
    });
    return moved ? poses : null;
  }

  /** Draw the car where the clip and the position now put it. */
  function refreshClip() {
    viewer.setAnimation(clipPose());
  }

  /**
   * The parts have been built again, so what a clip was measured against is
   * gone: a skin hiding a number plate, an edit splitting a door in two, a
   * different geometry chosen. The foundation is dropped and the clip put back
   * on top of whatever the car is now.
   */
  function resettleClip() {
    clipBase = null;
    if (clipWorn) refreshClip();
  }

  /** Put a clip on, or take the one that is on off, and draw it again. */
  async function wearClip(name) {
    stopClip();
    const entry = clipsOffered.find((one) => one.clip.name === name) || null;
    clipPosition = 0;
    dom.animSlider.value = '0';
    dom.animControls.hidden = !entry;
    if (!entry) {
      clipWorn = null;
      viewer.setAnimation(null);
      setStatus('The car as the file has it.');
      return;
    }
    clipWorn = entry.clip;
    refreshClip();
    const missing = clipWorn.tracks.length - entry.matched;
    const held = entry.matched - entry.moved;
    setStatus(`${clipWorn.name}: ${entry.moved} node(s) of this car moved over `
      + `${clipWorn.keys} position(s)`
      + (held ? `, ${held} it names here and holds still` : '')
      + (missing ? `, and ${missing} it names that this car has not got` : ''));
  }

  /* How long one sweep of the slider takes, in milliseconds. A clip has no
   * duration of its own — the game drives it from a wheel or a door rather
   * than from a clock — so this is a speed to watch it at and nothing the
   * file said. */
  const CLIP_SWEEP = 2500;

  function stopClip() {
    if (clipPlaying) cancelAnimationFrame(clipPlaying);
    clipPlaying = 0;
    dom.animPlay.textContent = 'Play';
  }

  /** Sweep the position back and forth, which is what watching one is. */
  function playClip() {
    if (!clipWorn) return;
    stopClip();
    dom.animPlay.textContent = 'Stop';
    let last = null;
    /* Back and forth rather than round and round: both ends of a clip are the
     * ends of something — shut and open, straight ahead and full lock — and a
     * door that springs shut every two seconds reads as a fault. */
    let way = clipPosition >= 1 ? -1 : 1;
    const step = (now) => {
      if (last === null) last = now;
      const by = ((now - last) / CLIP_SWEEP) * way;
      last = now;
      let next = clipPosition + by;
      if (next >= 1) { next = 1; way = -1; } else if (next <= 0) { next = 0; way = 1; }
      clipPosition = next;
      dom.animSlider.value = String(Math.round(next * 1000));
      refreshClip();
      clipPlaying = requestAnimationFrame(step);
    };
    clipPlaying = requestAnimationFrame(step);
  }

  /** Put a skin on, or take the one that is on off, and draw it again. */
  async function wearSkin(name) {
    wearing = skinsOffered.find((skin) => skin.name === name) || null;
    if (!currentPalette.length) return;
    setStatus(wearing ? `Putting ${wearing.name} on…` : 'Taking the skin off…');
    const textures = await refreshTextures();
    // A skin has its own word on which parts the car wears, so the parts are
    // settled again rather than only the pictures.
    settleParts();
    // The paint is a palette setting rather than a texture, so it goes on with
    // the palette rather than with the images.
    paintFromSkin(currentPalette);
    finishFromConfig(currentPalette);
    FbxPalette.apply(currentPalette, materialOverrides);
    viewer.setPalette(currentPalette);
    renderMaterials();
    setStatus(wearing
      ? `${wearing.name}: ${wearing.replaces} texture(s) over the top of the car`
        + (wearing.paints.length
          ? `, and its paint on ${wearing.paints.map((p) => p.material).join(', ')}`
            + (wearing.paintSuspect && wearing.paintSuspect.corrected
              ? ` — corrected from ${wearing.paintSuspect.stated.join(', ')}, which `
                + 'reads like rim, brake, glass or cabin shading'
              : '')
          : (wearing.paintLost
            ? ', but its paint stayed off — no file among those dropped says '
              + 'which material it is (usually the car\'s extension/ext_config.ini)'
            : (wearing.paintSuspect
              ? `, but its stated material — ${wearing.paintSuspect.stated.join(', ')} — `
                + 'reads like rim, brake, glass or cabin shading rather than paint, and '
                + 'nothing else on the car reads like paint clearly enough to use instead'
              : '')))
      : 'The car as the file has it.');
    return textures;
  }

  function populateGeometry(doc) {
    const candidates = FbxAnalyze.findAllGeometry(doc);
    sceneParts = collectParts();
    // Which needs the parts, since what is drawn is the parts and not the
    // meshes they share.
    applySceneSmoothing(doc, sceneParts);
    dom.geometrySelect.innerHTML = '';
    if (!candidates.length) {
      dom.geometrySelect.disabled = true;
      // A file can hold no mesh for a reason worth reading — compressed with
      // something we cannot undo, most often — so say which rather than
      // leaving an empty stage and a report to go looking through.
      const reason = (doc.warnings || []).find((w) => /compress|decode|no data/i.test(w));
      dom.meshInfo.textContent = reason
        ? `nothing to draw — ${reason}` : 'no renderable geometry in this file';
      // Say so in the materials list too, rather than leaving it looking
      // like nothing has been opened at all.
      renderMaterials();
      viewer.clear();
      return;
    }

    // One part is normally shown as the mesh it is, which is cheaper and reads
    // better — but not when its placement is doing real work. A glTF hangs its
    // axis and unit conversion on the node above the mesh, and a file with a
    // single part would otherwise come out lying on its side.
    const placed = sceneParts.length === 1 && isPlaced(sceneParts[0]);

    // A scene is only itself once every part is placed, so that comes first.
    if (sceneParts.length > 1 || placed) {
      const whole = document.createElement('option');
      whole.value = 'scene';
      whole.textContent = sceneParts.length > 1
        ? `Whole scene — ${sceneParts.length} parts` : 'Whole scene — as placed';
      dom.geometrySelect.appendChild(whole);
    }
    dom.geometrySelect.disabled = candidates.length === 1 && !placed
      && sceneParts.length <= 1;
    candidates.forEach((entry, index) => {
      const [name] = FbxAnalyze.splitObjectName(
        entry.props.map((p) => p.value).find((v) => typeof v === 'string') || '',
      );
      const vertices = Math.floor(
        (FbxAnalyze.arrayLength(entry.children.find((c) => c.name === 'Vertices')) || 0) / 3,
      );
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = `${name || entry.name} — ${vertices.toLocaleString()} vertices`;
      dom.geometrySelect.appendChild(option);
    });
    dom.geometrySelect.dataset.count = String(candidates.length);
    // Materials from a second file are matched part by part, so the scene is
    // what they are put on — even where one part on its own would otherwise be
    // shown as the mesh it is.
    const merging = pendingDonor && sceneParts.length > 0;
    return sceneParts.length > 1 || placed || merging
      ? showScene() : showGeometry(candidates[0]);
  }

  /**
   * Start where the file says it was modelled.
   *
   * A 3ds Max scene built with TurboSmooth stores the cage, and drawing the
   * cage is drawing something nobody modelled — so the smoothing control opens
   * on the rounds the modifier asks for. It is a control like any other and
   * can be turned down; what it must not do is override a choice already made.
   */
  /* What a scene costs to draw, and what to spend without being asked.
   *
   * The mesh is unindexed and carries thirty floats a triangle — position,
   * normal, texture coordinate, material and part, three corners each — so its
   * weight on the card is a straight multiple of its triangles. A Pontiac
   * whose file asks for one round of subdivision is 4.65 million triangles and
   * 533 MiB of vertex buffers, and a card that cannot find the room draws
   * nothing at all: the model still reads, the parts are still counted, and
   * the viewport is empty.
   *
   * So the level the file asks for is a ceiling rather than an instruction.
   * The budget is what a machine can be assumed to take rather than what any
   * particular one will: 384 MiB, against the 533 that drew nothing on a real
   * Firefox and the 134 that drew. Turning it up by hand is one click away,
   * which is the right way round for a choice nobody asked for.
   */
  const DRAW_BYTES_PER_TRIANGLE = 30 * 4;
  const AUTO_DRAW_BUDGET = 384 * 1048576;

  /**
   * How many triangles the scene on screen becomes after so many rounds.
   *
   * Counted over the parts that are drawn rather than the meshes that are
   * stored — a car of 58 parts is often 40 meshes, four wheels being one — and
   * from corners rather than faces, since a cage of five-sided faces subdivides
   * to more than one of quads. A face of n corners fans to n-2 triangles and
   * subdivides into n quads, each of which is two triangles from then on.
   */
  function trianglesAfter(parts, level) {
    let corners = 0;
    let faces = 0;
    for (const part of parts) {
      const run = FbxAnalyze.child(part.geometry.node, 'PolygonVertexIndex');
      const held = FbxAnalyze.arrayLength(run) || 0;
      corners += held;
      // Every polygon ends on a complemented index, so the run says how many
      // there are without reading a single number of it.
      faces += Math.max(1, Math.round(held / 4));
    }
    if (!corners) return 0;
    if (level < 1) return Math.max(0, corners - 2 * faces);
    return 2 * corners * (4 ** (level - 1));
  }

  function applySceneSmoothing(doc, parts) {
    if (modeChosen || subdivisionLevel) return;
    const rounds = (doc.extra && doc.extra.smoothing) || 0;
    const smoothed = (doc.extra && doc.extra.smoothed) || 0;
    if (!rounds || !smoothed) return;
    const asked = Math.min(rounds, 2);
    let wanted = asked;
    while (wanted > 0
      && trianglesAfter(parts, wanted) * DRAW_BYTES_PER_TRIANGLE > AUTO_DRAW_BUDGET) {
      wanted--;
    }
    heldBackSmoothing = wanted < asked ? asked : 0;
    dom.subdivSelect.value = String(wanted);
    subdivisionLevel = wanted;
  }

  /** Yield long enough for the browser to paint pending UI changes. */
  const nextFrame = () => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });

  /** Render every part of the scene, each placed by its model's transform. */
  async function showScene({ keepCamera = false } = {}) {
    currentGeometry = null;
    try {
      dom.meshInfo.textContent = `assembling ${sceneParts.length} `
        + `part${sceneParts.length === 1 ? '' : 's'}…`;
      // Assembling a large scene blocks the main thread, so let the overlay
      // fade and the status update land first.
      await nextFrame();
      const started = performance.now();
      // Building the geometry again renumbers its triangles, so the edits made
      // to the last build no longer describe anything: the scene comes back
      // whole, which is said out loud rather than left to be noticed.
      const hadEdits = edited();
      builtPieces = buildPieces(sceneParts);
      // The materials a saved assignment added come back before the scene is
      // put together, since the parts are dressed out of the same palette.
      restoreAddedMaterials();
      resetSegments();
      const built = assemble(builtPieces, currentSegments());
      if (!built) {
        dom.meshInfo.textContent = 'no triangles in this scene';
        viewer.clear();
        return;
      }
      if (hadEdits) setStatus('The scene was rebuilt, so every part is back.', 'warn');
      const elapsed = performance.now() - started;
      viewer.setMesh(built.mesh, { keepCamera });
      partTable = built.table || [];
      viewer.setParts(partTable);
      resettleClip();
      settleParts();
      setSelectedPart(-1);
      // Only a scene of several parts has anything to pull apart.
      dom.explodeSlider.disabled = partTable.length < 2;
      if (dom.explodeSlider.disabled) dom.explodeSlider.value = '0';
      viewer.setExplode(Number(dom.explodeSlider.value) / 100);
      updateEditControls();

      const textures = await resolveTextures(built.palette);
      missingTextures = textures.missing;
      unreadableTextures = textures.unreadable;
      blankTextures = textures.blank;
      installPalette(built.palette, built.mesh);
      await viewer.setTextures(textures.images);
      await viewer.setFinishTextures(textures.finish);
      await viewer.setBumpTextures(textures.bump);
      await viewer.setDetailTextures(textures.detail);
      await viewer.setGlowTextures(textures.glow);
      await viewer.setNormalDetailTextures(textures.detailNormal);
      await viewer.setAcMapsTextures(textures.acMaps);
      defaultShadingMode(built.palette.length > 0);
      dom.textureToggle.disabled = textures.images.length === 0
        && textures.finish.length === 0 && textures.bump.length === 0
        && textures.detail.length === 0 && textures.glow.length === 0;
      applyUpAxis(built.mesh);

      const size = [0, 1, 2].map((i) => (built.mesh.max[i] - built.mesh.min[i]));
      let text = `${built.parts} part${built.parts === 1 ? '' : 's'} · `
        + `${built.mesh.triangleCount.toLocaleString()} `
        + `triangles · ${measure(size)} units · `
        + `${elapsed.toFixed(0)} ms · ${built.palette.length} material colours`;
      text += smoothingNote(built.mesh);
      if (currentDoc.format === 'max' && currentDoc.extra.smoothed && subdivisionLevel) {
        text += ` — ${currentDoc.extra.smoothed} part(s) were modelled with it`;
      }
      text += seeThrough(built.palette);
      if (textures.requested) {
        text += ` · ${textures.images.length}/${textures.requested} textures`;
      }
      text += textureNote(textures);
      text += drawNote();
      dom.meshInfo.textContent = text;
      // The scene is whole now, so the parts are there to be dressed. This
      // rebuilds it, which is why it comes last rather than in the middle.
      await dressFromDonor();
    } catch (error) {
      console.error(error);
      dom.meshInfo.textContent = `could not assemble the scene: ${error.message}`;
      viewer.clear();
    }
  }


  /**
   * A record's numbers, in WebAssembly memory, however the file stored them.
   *
   * Binary 7.x holds one array property, which is inflated in place; ASCII
   * decodes its array while parsing, so it is copied in; and 6.x writes one
   * property per number, which is gathered and copied in as well.
   */
  function upload(node, asFloat) {
    if (!node) return null;
    const direct = node.props.find((p) => p.array);
    const inner = direct || (node.children.find((c) => c.name === 'a') || { props: [] })
      .props.find((p) => p.array);
    if (inner) {
      if (inner.values) {
        return asFloat ? FbxWasm.uploadFloat64(inner.values) : FbxWasm.uploadInt32(inner.values);
      }
      return asFloat ? FbxWasm.asFloat64(inner) : FbxWasm.asInt32(inner);
    }
    const scalars = FbxAnalyze.scalarValues(node);
    if (!scalars) return null;
    return asFloat ? FbxWasm.uploadFloat64(scalars) : FbxWasm.uploadInt32(scalars);
  }

  const floatsOf = (node) => upload(node, true);
  const intsOf = (node) => upload(node, false);

  /** Pull the arrays a geometry record needs and hand them to the WASM core. */
  function buildMesh(entry, placement = {}) {
    const child = (name) => entry.children.find((c) => c.name === name);

    const positions = floatsOf(child('Vertices'));
    const polygons = intsOf(child('PolygonVertexIndex'));
    if (!positions || !polygons) return null;

    let normals = null;
    let normalIndex = null;
    let mapping = 'none';
    let normalReference = 'direct';
    const normalLayer = entry.children.find((c) => c.name === 'LayerElementNormal');
    if (normalLayer) {
      const mapType = FbxAnalyze.pathValue(normalLayer, ['MappingInformationType']);
      const refType = String(FbxAnalyze.pathValue(normalLayer, ['ReferenceInformationType']) || 'Direct');
      if (mapType === 'ByPolygonVertex') mapping = 'byPolygonVertex';
      else if (mapType === 'ByVertice' || mapType === 'ByVertex') mapping = 'byVertex';
      if (mapping !== 'none') {
        normals = floatsOf(normalLayer.children.find((c) => c.name === 'Normals'));
        if (normals && (refType.startsWith('IndexToDirect') || refType === 'Index')) {
          normalIndex = intsOf(normalLayer.children.find((c) => c.name === 'NormalsIndex'
            || c.name === 'NormalIndex'));
          if (normalIndex) normalReference = 'indexToDirect';
          else normals = null;             // indexed but no index array; use faces
        }
      }
    }

    let materials = null;
    const materialLayer = entry.children.find((c) => c.name === 'LayerElementMaterial');
    if (materialLayer) {
      materials = intsOf(materialLayer.children.find((c) => c.name === 'Materials'));
    }

    /* Which faces share a smooth normal, where the file says so. A 3ds Max
     * scene stores no normals at all — only the cage — and without this the
     * mesh can only be shaded flat, whatever it is subdivided to. */
    let smoothing = null;
    const smoothingLayer = entry.children.find((c) => c.name === 'LayerElementSmoothing');
    if (smoothingLayer) {
      const byPolygon = FbxAnalyze.pathValue(smoothingLayer, ['MappingInformationType']);
      // Per edge is the other way FBX writes them, and is not what this reads.
      if (byPolygon === 'ByPolygon') {
        smoothing = intsOf(smoothingLayer.children.find((c) => c.name === 'Smoothing'));
      }
    }

    let uvs = null;
    let uvIndex = null;
    let uvMapping = 'none';
    let uvReference = 'direct';
    const uvLayer = entry.children.find((c) => c.name === 'LayerElementUV');
    if (uvLayer) {
      const mapType = FbxAnalyze.pathValue(uvLayer, ['MappingInformationType']);
      const refType = String(FbxAnalyze.pathValue(uvLayer, ['ReferenceInformationType']) || 'Direct');
      if (mapType === 'ByPolygonVertex') uvMapping = 'byPolygonVertex';
      else if (mapType === 'ByVertice' || mapType === 'ByVertex') uvMapping = 'byVertex';
      if (uvMapping !== 'none') {
        uvs = floatsOf(uvLayer.children.find((c) => c.name === 'UV'));
        if (uvs && (refType.startsWith('IndexToDirect') || refType === 'Index')) {
          uvIndex = intsOf(uvLayer.children.find((c) => c.name === 'UVIndex'));
          if (uvIndex) uvReference = 'indexToDirect';
          else uvs = null;                 // indexed but no index array to follow
        }
      }
    }

    let spec = {
      positions, indices: polygons,
      normals, normalMapping: mapping, normalReference: normalReference,
      normalIndex,
      uvs, uvIndex, uvMapping, uvReference,
      materials, smoothing,
    };
    // Smoothing happens on the polygons, before anything is triangulated. A
    // mesh too big to smooth is drawn as it came rather than dropped: one
    // part of a car at its cage density is better than a hole where it was.
    if (subdivisionLevel > 0) {
      try {
        const smoothed = FbxWasm.subdivide(spec, subdivisionLevel);
        if (smoothed) spec = smoothed;
      } catch (error) {
        unsmoothedParts++;
      }
    }
    return FbxWasm.buildMesh({ ...spec, ...placement });
  }

  async function showGeometry(entry, { keepCamera = false } = {}) {
    currentGeometry = entry;
    try {
      const started = performance.now();
      unsmoothedParts = 0;
      // Building the geometry again renumbers its triangles, so the edits made
      // to the last build no longer describe anything.
      const hadEdits = edited();
      const palette = materialPalette(entry);
      const raw = buildMesh(entry);
      if (!raw || !raw.triangleCount) {
        dom.meshInfo.textContent = 'this record has no triangles';
        viewer.clear();
        return;
      }
      // One geometry on its own is still one part — clicking it should say
      // what it is, and splitting it should give the pieces it is made of —
      // but there is nothing to pull it apart from until it is split.
      const [name] = FbxAnalyze.splitObjectName(
        entry.props.map((prop) => prop.value).find((v) => typeof v === 'string') || '');
      builtPieces = {
        palette,
        // Copied out of WebAssembly memory, which the next build may move.
        pieces: [{
          positions: raw.positions.slice(),
          normals: raw.normals.slice(),
          materials: raw.materials.slice(),
          uvs: raw.uvs.slice(),
          hasUv: raw.hasUv,
          triangleCount: raw.triangleCount,
          polygonCount: raw.polygonCount,
          min: raw.min.slice(),
          max: raw.max.slice(),
          name: name || entry.name,
          materialNames: palette.map((material) => material.name),
        }],
      };
      // One geometry has no parts for an assignment to dress, but the
      // materials it names are the same materials, so they are built here too.
      restoreAddedMaterials();
      resetSegments();
      const built = assemble(builtPieces, currentSegments());
      const mesh = built.mesh;
      const elapsed = performance.now() - started;
      viewer.setMesh(mesh, { keepCamera });
      partTable = built.table;
      viewer.setParts(partTable);
      resettleClip();
      settleParts();
      setSelectedPart(-1);
      dom.explodeSlider.disabled = true;
      dom.explodeSlider.value = '0';
      viewer.setExplode(0);
      updateEditControls();
      if (hadEdits) setStatus('The mesh was rebuilt, so every part is back.', 'warn');

      const textures = await resolveTextures(palette);
      missingTextures = textures.missing;
      unreadableTextures = textures.unreadable;
      blankTextures = textures.blank;
      // The assembled palette, not the geometry's own: an assignment can add
      // materials to it, and the mesh was put together against that one.
      installPalette(built.palette, mesh);
      await viewer.setTextures(textures.images);
      await viewer.setFinishTextures(textures.finish);
      await viewer.setBumpTextures(textures.bump);
      await viewer.setDetailTextures(textures.detail);
      await viewer.setGlowTextures(textures.glow);
      await viewer.setNormalDetailTextures(textures.detailNormal);
      await viewer.setAcMapsTextures(textures.acMaps);
      defaultShadingMode(palette.length > 0);
      dom.textureToggle.disabled = textures.images.length === 0
        && textures.finish.length === 0 && textures.bump.length === 0
        && textures.detail.length === 0 && textures.glow.length === 0;

      const chosen = applyUpAxis(mesh);

      const size = [0, 1, 2].map((i) => (mesh.max[i] - mesh.min[i]));
      let text = `${mesh.triangleCount.toLocaleString()} triangles from `
        + `${mesh.polygonCount.toLocaleString()} polygons · `
        + `${measure(size)} units · ${elapsed.toFixed(0)} ms`;
      text += palette.length
        ? ` · ${palette.length} material colours`
        : ' · no material colours in this file';
      text += smoothingNote(mesh);
      text += seeThrough(palette);
      if (textures.requested) {
        text += ` · ${textures.images.length}/${textures.requested} textures`;
        if (!mesh.hasUv) text += ' (no UVs in this mesh)';
      }
      text += textureNote(textures);
      if (chosen.fromGeometry) {
        text += ` · ${chosen.axis.toUpperCase()} up from the geometry`;
        if (currentAnalysis.globalSettings.upAxis) {
          text += `, though the file declares ${currentAnalysis.globalSettings.upAxis}`;
        }
      }
      text += drawNote();
      dom.meshInfo.textContent = text;
    } catch (error) {
      console.error(error);
      dom.meshInfo.textContent = `could not build the mesh: ${error.message}`;
      viewer.clear();
    }
  }

  /* ------------------------------------------------------------------ init */

  function bindUi() {
    dom.picker.addEventListener('click', () => dom.fileInput.click());
    dom.pickerFolder.addEventListener('click', () => dom.folderInput.click());
    dom.folderInput.addEventListener('change', () => {
      if (dom.folderInput.files.length) loadFiles(dom.folderInput.files);
      dom.folderInput.value = '';
    });
    dom.fileInput.addEventListener('change', () => {
      if (dom.fileInput.files.length) loadFiles(dom.fileInput.files);
    });

    ['dragenter', 'dragover'].forEach((type) => {
      document.addEventListener(type, (event) => {
        event.preventDefault();
        // Back into the layout, so there is something to drop onto.
        dom.drop.hidden = false;
        dom.drop.classList.add('active');
      });
    });
    ['dragleave', 'drop'].forEach((type) => {
      document.addEventListener(type, (event) => {
        event.preventDefault();
        if (type === 'drop' || event.relatedTarget === null) {
          dom.drop.classList.remove('active');
          if (currentDoc) dom.drop.hidden = true;
        }
      });
    });
    document.addEventListener('drop', (event) => {
      if (!event.dataTransfer) return;
      // The entries have to be taken while the event is still being handled;
      // the transfer is emptied the moment it returns.
      const dropped = droppedEntries(event.dataTransfer);
      const plain = Array.from(event.dataTransfer.files || []);
      if (!dropped.length && !plain.length) return;
      collectDropped(dropped, plain).then((files) => {
        if (files.length) loadFiles(files);
      });
    });

    dom.geometrySelect.addEventListener('change', () => {
      if (dom.geometrySelect.value === 'scene') { showScene(); return; }
      const candidates = FbxAnalyze.findAllGeometry(currentDoc);
      const entry = candidates[Number(dom.geometrySelect.value)];
      if (entry) showGeometry(entry);
    });
    dom.animSelect.addEventListener('change', () => {
      wearClip(dom.animSelect.value).catch((error) => {
        setStatus(`could not play that: ${error.message}`, 'error');
      });
    });
    dom.animSlider.addEventListener('input', () => {
      // Dragging it is the other way of playing one, so the sweep gives way.
      stopClip();
      clipPosition = Number(dom.animSlider.value) / 1000;
      refreshClip();
    });
    dom.animPlay.addEventListener('click', () => {
      if (clipPlaying) stopClip(); else playClip();
    });
    dom.skinSelect.addEventListener('change', () => {
      wearSkin(dom.skinSelect.value).catch((error) => {
        setStatus(`could not put that skin on: ${error.message}`, 'error');
      });
    });
    dom.modeSelect.addEventListener('change', () => {
      modeChosen = true;
      viewer.setMode(Number(dom.modeSelect.value));
    });
    dom.envSelect.addEventListener('change', () => {
      if (!viewer) return;
      viewer.setEnvironment(dom.envSelect.value);
      try { window.localStorage.setItem('fbxtool.env', dom.envSelect.value); } catch (error) { /* no storage */ }
    });
    dom.subdivSelect.addEventListener('change', () => {
      subdivisionLevel = Number(dom.subdivSelect.value) || 0;
      redraw();
    });
    dom.upSelect.addEventListener('change', () => {
      upAxisChosen = true;
      viewer.setUpAxis(dom.upSelect.value);
      rememberUpAxis(dom.upSelect.value);
    });
    dom.flipButtons.forEach((button, axis) => {
      if (!button) return;
      button.addEventListener('click', () => {
        flips[axis] = !flips[axis];
        applyFlips();
        rememberFlips();
      });
    });
    if (dom.turnButton) {
      dom.turnButton.addEventListener('click', () => {
        heading = (heading + 1) % 4;
        applyHeading();
        rememberHeading();
      });
    }
    dom.explodeSlider.addEventListener('input',
      () => viewer.setExplode(Number(dom.explodeSlider.value) / 100));

    // A click picks a part; a drag is the camera, so the two are told apart by
    // how far the pointer travelled between going down and coming up.
    let pressedAt = null;
    dom.canvas.addEventListener('pointerdown', (event) => {
      pressedAt = { x: event.clientX, y: event.clientY };
    });
    dom.canvas.addEventListener('pointerup', (event) => {
      const from = pressedAt;
      pressedAt = null;
      if (!from || event.button !== 0) return;
      if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > 4) return;
      const box = dom.canvas.getBoundingClientRect();
      const picked = viewer.pickPart(event.clientX - box.left, event.clientY - box.top);
      /* Ctrl adds to what is picked rather than replacing it, which is how a
       * merge is asked for: the model is the list of parts.
       *
       * Ctrl and not shift, though shift is the obvious second choice: shift
       * and the pointer is already how the camera is panned, and a pan that
       * happens to end where it started is a click. Sharing the key meant
       * panning quietly picked a second part, and a second part picked is a
       * part that can no longer be renamed — a control going dead for a reason
       * nothing on screen mentions. */
      if (event.ctrlKey || event.metaKey) togglePart(picked);
      else setSelectedPart(picked);
    });
    dom.partMaterial.addEventListener('change', () => {
      const chosen = dom.partMaterial.value;
      if (selectedPart < 0) return;
      if (chosen === 'new') addMaterial(selectedPart);
      else if (chosen === '') unassignMaterial(selectedPart);
      else assignMaterial(selectedPart, Number(chosen));
    });
    dom.partSplit.addEventListener('click', () => splitPart(selectedPart, 'shells'));
    dom.partSplitMaterial.addEventListener('click', () => splitPart(selectedPart, 'material'));
    dom.partSplitPanels.addEventListener('click', () => splitPanels(selectedParts.slice()));
    dom.splitPanels.addEventListener('click', () => splitPanels());
    dom.groupParts.addEventListener('click', () => groupParts());
    dom.partGroup.addEventListener('click', () => groupParts(selectedParts.slice()));
    /* Taken when the field is finished with, not letter by letter: the scene
     * is rebuilt around the new name, and rebuilding it under a half-typed one
     * would take the field away mid-word. Escape puts back what was there. */
    dom.partName.addEventListener('change', () => {
      if (selectedPart >= 0) renamePart(selectedPart, dom.partName.value);
    });
    dom.partName.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') dom.partName.blur();
      else if (event.key === 'Escape') {
        dom.partName.value = selectedPart >= 0 ? partTable[selectedPart].name : '';
        dom.partName.blur();
      }
    });
    dom.partMerge.addEventListener('click', () => mergeParts(selectedParts));
    dom.partDelete.addEventListener('click', () => deleteParts(selectedParts));
    dom.viewToggle.addEventListener('click', () => {
      unfoldView(!dom.viewTools.classList.contains('open'));
    });
    dom.undo.addEventListener('click', undoEdit);
    dom.redo.addEventListener('click', redoEdit);
    dom.restoreAll.addEventListener('click', restoreAll);

    document.addEventListener('keydown', (event) => {
      // Typing into the panel is not a shortcut: a colour field or a select
      // has first claim on every key that reaches it.
      const target = event.target;
      if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
      const key = event.key.toLowerCase();
      if (event.ctrlKey || event.metaKey) {
        if (key === 'z' && !event.shiftKey) { event.preventDefault(); undoEdit(); }
        else if (key === 'y' || (key === 'z' && event.shiftKey)) {
          event.preventDefault();
          redoEdit();
        }
        return;
      }
      if (event.key === 'Escape' && selectedParts.length) { setSelection([]); return; }
      if (selectedPart < 0) return;
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        deleteParts(selectedParts);
      } else if (key === 'j') mergeParts(selectedParts);
      else if (key === 's') splitPart(selectedPart, 'shells');
      else if (key === 'm') splitPart(selectedPart, 'material');
      else if (key === 'p') splitPanels(selectedParts.slice());
      else if (key === 'g') groupParts(selectedParts.slice());
    });

    dom.spinToggle.addEventListener('change', () => viewer.setAutoRotate(dom.spinToggle.checked));
    dom.groundToggle.addEventListener('change',
      () => viewer.setShowGround(dom.groundToggle.checked));
    dom.lightsToggle.addEventListener('change',
      () => viewer.setLightsOn(dom.lightsToggle.checked));
    dom.shadersToggle.addEventListener('change', () => {
      viewer.setAcShaders(dom.shadersToggle.checked);
      rememberShaders();
    });
    dom.textureToggle.addEventListener('change',
      () => viewer.setShowTextures(dom.textureToggle.checked));
    dom.resetView.addEventListener('click', () => viewer.resetView());
    bindExportMenu();

    bindMaterials();

    dom.tabs.forEach((tab, at) => {
      // One stop for the keyboard, and the arrows between them.
      tab.addEventListener('keydown', (event) => {
        const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const next = dom.tabs[(at + step + dom.tabs.length) % dom.tabs.length];
        next.focus();
        next.click();
      });
      tab.addEventListener('click', () => {
        dom.tabs.forEach((t) => {
          t.classList.toggle('active', t === tab);
          t.setAttribute('aria-selected', String(t === tab));
          t.tabIndex = t === tab ? 0 : -1;
        });
        document.querySelectorAll('.tab-panel').forEach((p) => {
          p.classList.toggle('active', p.id === tab.dataset.target);
        });
      });
    });
  }

  async function start() {
    try {
      await FbxWasm.init(WASM_BASE64);
    } catch (error) {
      setStatus(`WebAssembly failed to load: ${error.message}`, 'error');
      return;
    }
    try {
      viewer = new FbxViewer.Viewer(dom.canvas);
      // The environment is a preference about the room the model stands in,
      // so it is remembered between visits and applied to every file.
      const savedEnv = (() => {
        try { return window.localStorage.getItem('fbxtool.env'); } catch (error) { return null; }
      })();
      if (savedEnv && Array.from(dom.envSelect.options)
        .some((option) => option.value === savedEnv)) {
        dom.envSelect.value = savedEnv;
      }
      viewer.setEnvironment(dom.envSelect.value);
      /* A scene too big to draw has no other symptom: the model reads, the
       * parts are counted, the line says how many triangles are in it, and the
       * viewport stays empty. The card gives way a frame or more after the
       * upload, so this is said when it happens rather than when it is asked
       * for. */
      viewer.onDrawFailure = (why, bytes) => {
        const note = `Nothing is drawn — ${why} `
          + `(${(bytes / 1048576).toFixed(0)} MiB of vertex buffers). `
          + 'Turn the smoothing down, or pick one part from the list.';
        setStatus(note, 'error');
        if (dom.meshInfo && !/Nothing is drawn/.test(dom.meshInfo.textContent)) {
          dom.meshInfo.textContent += ` · ${note}`;
        }
      };
    } catch (error) {
      dom.stage.classList.add('no-webgl');
      dom.meshInfo.textContent = error.message;
    }
    bindUi();
    setStatus('Ready — drop an .fbx file, ASCII or binary. '
      + 'Drop image files alongside it for textures it references.');
    window.fbxtool = {
      get doc() { return currentDoc; },
      get analysis() { return currentAnalysis; },
      get viewer() { return viewer; },
      get missingTextures() { return missingTextures; },
      get unreadableTextures() { return unreadableTextures; },
      get blankTextures() { return blankTextures; },
      get loadCount() { return loadCount; },
      get palette() { return currentPalette; },
      get parts() { return sceneParts.length; },
      get partTable() { return partTable; },
      /*: The clips the folder brought and what each moves, and how far
       *  through the one that is on the car currently stands. */
      get clips() {
        return clipsOffered.map((entry) => ({
          name: entry.clip.name,
          version: entry.clip.version,
          nodes: entry.clip.tracks.length,
          keys: entry.clip.keys,
          matched: entry.matched,
          moved: entry.moved,
        }));
      },
      get clipPosition() { return clipWorn ? clipPosition : null; },
      //: The skins the folder brought, and what each paints.
      get skins() { return skinsOffered.slice(); },
      //: The two ways a grain is baked into a picture, held against each
      //: other on whichever car is loaded. See `bakeBothWays`.
      bakeBothWays,
      get selectedPart() { return selectedPart; },
      get selectedParts() { return selectedParts.slice(); },
      selectPart: setSelectedPart,
      selectParts: setSelection,
      togglePart,
      get edits() { return editSummary(); },
      get segments() { return currentSegments(); },
      deletePart,
      deleteParts,
      renamePart,
      splitPart,
      splitPanels,
      groupParts,
      mergeParts,
      unmergePart,
      assignMaterial,
      unassignMaterial,
      addMaterial,
      undo: undoEdit,
      redo: redoEdit,
      restoreAll,
      get flips() { return flips.slice(); },
      get heading() { return heading; },
      get lastExport() { return lastExport; },
      get lastSurvey() { return lastSurvey; },
      exportMesh: () => currentMesh,
      exportGltf,
      get materials() { return materialGroups; },
      get overrides() { return materialOverrides; },
      loadFile,
      loadFiles,
      editMaterial,
      renameMaterial,
      useAssignment,
      clearMaterials,
    };
    document.body.dataset.ready = 'true';
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
