"""Tests for the glTF 2.0 reader.

The fixture is deliberately awkward — interleaved attributes, 16-bit indices,
a sparse accessor, a primitive with no indices, a node placed by a quaternion
and another by a matrix — because a reader that only handles what a simple
exporter writes passes on anything easier.
"""

from __future__ import annotations

import json
import math
import struct

import pytest

import fbxbuild as fb

from fbxtool import ParseError, analyze, detect_format, parse_bytes, read_model
from fbxtool.gltf import is_gltf, parse_gltf, read_container
from fbxtool.report import render_text


@pytest.fixture
def glb() -> bytes:
    return fb.build_glb()


@pytest.fixture
def gltf_pair(tmp_path):
    """A .gltf document and the .bin beside it, written to disk."""
    document, buffer = fb.build_gltf()
    (tmp_path / "scene.gltf").write_bytes(document)
    (tmp_path / "scene.bin").write_bytes(buffer)
    return tmp_path / "scene.gltf", tmp_path / "scene.bin"


def child(node, name):
    return next(c for c in node.children if c.name == name)


def objects_of(doc, kind):
    root = child(doc.root, "Objects")
    return [c for c in root.children if c.name == kind]


def values(node, name):
    return child(node, name).props[0].value


# ------------------------------------------------------------------ detection

def test_a_glb_is_recognised_from_its_magic(glb):
    assert is_gltf(glb)
    assert detect_format(glb[:8192]) == "gltf"


def test_a_gltf_document_is_recognised_from_its_asset_block():
    document, _ = fb.build_gltf()
    assert is_gltf(document)
    assert detect_format(document[:8192]) == "gltf"


def _asset_pushed_past_the_sniffing_window() -> bytes:
    """A .gltf written the way a real exporter writes one.

    JSON has no prescribed key order, and an exporter that sorts its keys puts
    `accessors` before `asset`.  Pretty-printed one number to a line that array
    is 132 KB in a Sketchfab export of an E-Type, so the one block that names
    the file a glTF sits a long way past anything worth sniffing.
    """
    document = json.loads(fb.build_gltf()[0])
    ordered = {"accessors": document["accessors"]}
    ordered.update({k: v for k, v in document.items() if k != "accessors"})
    text = json.dumps(ordered, indent=4)
    padding = " " * max(0, 200_000 - text.index('"asset"'))
    # Pretty-printing a fixture this small is not enough on its own, so the
    # accessors are padded out to the distance a real one puts between them.
    return text.replace('"accessors": [', f'"accessors": [{padding}', 1).encode()


def test_a_gltf_is_recognised_however_far_in_its_asset_block_sits():
    data = _asset_pushed_past_the_sniffing_window()
    assert data.index(b'"asset"') > 8192
    assert is_gltf(data)
    assert detect_format(data) == "gltf"


def test_such_a_document_reads_from_disk_and_from_memory(tmp_path):
    data = _asset_pushed_past_the_sniffing_window()
    (tmp_path / "scene.gltf").write_bytes(data)
    (tmp_path / "scene.bin").write_bytes(fb.build_gltf()[1])
    assert read_model(tmp_path / "scene.gltf").format == "gltf"
    assert parse_bytes(data).format == "gltf"


def test_a_stray_json_file_is_still_not_claimed():
    """The asset block is what tells a glTF from any other JSON, so a document
    without one stays unrecognised however long it is."""
    other = json.dumps({"materials": {f"m{n}": {"opacity": 1} for n in range(5000)}})
    assert not is_gltf(other.encode())
    assert detect_format(other.encode()) == "unknown"


def test_a_leading_byte_order_mark_or_whitespace_does_not_hide_it():
    document, _ = fb.build_gltf()
    assert is_gltf(b"\xef\xbb\xbf" + document)
    assert is_gltf(b"\n\t  " + document)


def test_other_json_is_not_claimed():
    """A saved material assignment is JSON too, and must not be read as glTF."""
    assignment = json.dumps({"materials": {"paint": {"colour": [1, 0, 0]}}}).encode()
    assert not is_gltf(assignment)
    assert detect_format(assignment) == "unknown"


# -------------------------------------------------------------- the container

def test_the_binary_chunk_is_found(glb):
    document, binary, warnings = read_container(glb)
    assert warnings == []
    assert document["asset"]["version"] == "2.0"
    assert binary is not None and len(binary) % 4 == 0


def test_a_wrong_length_in_the_header_is_reported(glb):
    stated = struct.unpack_from("<I", glb, 8)[0]
    broken = glb[:8] + struct.pack("<I", stated + 16) + glb[12:]
    _, _, warnings = read_container(broken)
    assert any("the header says" in w for w in warnings)


def test_a_container_without_json_is_an_error():
    empty = struct.pack("<4sII", b"glTF", 2, 12)
    with pytest.raises(ParseError):
        read_container(empty)


def test_json_that_does_not_parse_is_an_error():
    payload = b"{ not json"
    payload += b" " * (-len(payload) % 4)
    data = struct.pack("<4sII", b"glTF", 2, 20 + len(payload))
    data += struct.pack("<II", len(payload), 0x4E4F534A) + payload
    with pytest.raises(ParseError):
        read_container(data)


# ------------------------------------------------------------------ the scene

def test_the_document_describes_the_file(glb):
    doc = parse_bytes(glb)
    assert doc.format == "gltf"
    assert doc.encoding == "binary"
    assert doc.warnings == []
    assert doc.extra["gltf_version"] == "2.0"
    assert doc.extra["generator"] == "fbxtool test fixture"
    assert doc.extra["triangles"] == fb.GLTF_TRIANGLES
    assert doc.extra["primitives"] == fb.GLTF_PRIMITIVES
    assert doc.extra["nodes"] == fb.GLTF_NODES
    assert doc.extra["component_types"] == ["float32", "uint16"]


def test_every_primitive_becomes_a_geometry_and_a_model(glb):
    doc = parse_bytes(glb)
    info = analyze(doc)
    assert len(objects_of(doc, "Geometry")) == fb.GLTF_PRIMITIVES
    # Three nodes, and no extra model since neither mesh has two primitives.
    assert len(objects_of(doc, "Model")) == fb.GLTF_NODES
    names = {obj.display_name for obj in info.objects}
    assert {"box", "speck", "rig", fb.GLTF_MATERIAL} <= names


def test_the_hierarchy_follows_the_scene_graph(glb):
    text = render_text(analyze(parse_bytes(glb)), show_hierarchy=True)
    # The rig holds both parts, and each part holds its own geometry.
    assert "rig" in text and "box" in text and "speck" in text
    assert text.index("rig") < text.index("box") < text.index("speck")
    assert "[Geometry] box" in text and "[Material] paint" in text


def test_the_triangles_are_a_polygon_run(glb):
    doc = parse_bytes(glb, load_arrays=True)
    box = objects_of(doc, "Geometry")[0]
    run = values(box, "PolygonVertexIndex")
    assert len(run) == fb.GLTF_TRIANGLES * 3 - 3      # the speck is separate
    # Every third index is stored as its complement, and nothing else is.
    assert all(v < 0 for v in run[2::3])
    assert all(v >= 0 for i, v in enumerate(run) if i % 3 != 2)


def test_a_primitive_without_indices_still_has_polygons(glb):
    doc = parse_bytes(glb, load_arrays=True)
    speck = objects_of(doc, "Geometry")[1]
    assert values(speck, "PolygonVertexIndex") == [0, 1, ~2]


def test_interleaved_attributes_are_taken_apart(glb):
    doc = parse_bytes(glb, load_arrays=True)
    box = objects_of(doc, "Geometry")[0]
    positions = values(box, "Vertices")
    normals = values(child(box, "LayerElementNormal"), "Normals")
    assert len(positions) == 8 * 3
    # Every normal is +Y; reading the stride wrongly would mix in positions.
    assert normals == [0.0, 1.0, 0.0] * 8


def test_the_sparse_accessor_moves_the_corner_it_names(glb):
    doc = parse_bytes(glb, load_arrays=True)
    positions = values(objects_of(doc, "Geometry")[0], "Vertices")
    depth = max(positions[2::3]) - min(positions[2::3])
    assert depth == pytest.approx(fb.GLTF_BOX_LOCAL[2])
    assert positions[:3] == [-1.0, -0.5, -3.0]


def test_arrays_are_only_read_when_they_are_asked_for(glb):
    doc = parse_bytes(glb)
    box = objects_of(doc, "Geometry")[0]
    vertices = child(box, "Vertices").props[0]
    assert vertices.value is None
    # The lengths still come out, from the accessor headers alone.
    assert vertices.array.length == 8 * 3
    assert child(box, "PolygonVertexIndex").props[0].array.length == 36


# -------------------------------------------------------------- placement

def test_a_quaternion_becomes_the_euler_angles_fbx_uses(glb):
    doc = parse_bytes(glb)
    box = next(m for m in objects_of(doc, "Model")
               if m.props[1].value.startswith("box"))
    props = {p.props[0].value: [q.value for q in p.props[4:]]
             for p in child(box, "Properties70").children}
    assert props["Lcl Translation"] == pytest.approx(list(fb.GLTF_BOX_TRANSLATION))
    assert props["Lcl Scaling"] == pytest.approx(list(fb.GLTF_BOX_SCALE))
    assert props["Lcl Rotation"] == pytest.approx(list(fb.GLTF_BOX_ROTATION), abs=1e-4)


def test_a_matrix_is_taken_apart_the_same_way(glb):
    doc = parse_bytes(glb)
    rig = next(m for m in objects_of(doc, "Model")
               if m.props[1].value.startswith("rig"))
    props = {p.props[0].value: [q.value for q in p.props[4:]]
             for p in child(rig, "Properties70").children}
    assert props["Lcl Translation"] == pytest.approx([0.0, 0.0, 0.0])
    assert props["Lcl Rotation"] == pytest.approx([0.0, 0.0, 0.0])
    assert props["Lcl Scaling"] == pytest.approx([1.0, 1.0, 1.0])


def test_a_mirrored_matrix_keeps_its_scale_negative():
    """A negative determinant is a mirror — a RenderDoc rip's usual way of
    reconciling the source game's handedness with glTF's — and no three Euler
    angles can stand for one: they only ever compose to a proper rotation, so
    read off this basis unmodified they come back some *other* rotation, one
    that does not reproduce the matrix at all. `dae.py`'s `_decompose` needed
    the same fix first, for a mirrored COLLADA node.

    Built as a mirror across X *and* a turn about Y in the one matrix, rather
    than a mirror alone, because the two kept apart is the whole of what the
    fix has to get right — a mirror alone cannot tell a negated scale from a
    negated, and wrongly rotated, basis.
    """
    angle = math.radians(90.0)
    cos, sin = math.cos(angle), math.sin(angle)
    mirror = [[-1, 0, 0], [0, 1, 0], [0, 0, 1]]
    turn = [[cos, 0, sin], [0, 1, 0], [-sin, 0, cos]]
    combined = [[sum(turn[row][k] * mirror[k][col] for k in range(3)) for col in range(3)]
                for row in range(3)]
    matrix = []
    for c in range(3):
        matrix += [combined[row][c] for row in range(3)] + [0.0]
    matrix += [0.0, 0.0, 0.0, 1.0]

    document = json.loads(fb.build_gltf()[0])
    rig = next(n for n in document["nodes"] if n.get("name") == "rig")
    rig["matrix"] = matrix
    doc = parse_gltf(json.dumps(document).encode())
    model = next(m for m in objects_of(doc, "Model") if m.props[1].value.startswith("rig"))
    props = {p.props[0].value: [q.value for q in p.props[4:]]
             for p in child(model, "Properties70").children}
    assert props["Lcl Scaling"] == pytest.approx([-1.0, 1.0, 1.0])
    assert props["Lcl Rotation"] == pytest.approx([0.0, 90.0, 0.0], abs=1e-4)


@pytest.mark.parametrize("axis,angle", [
    ((1, 0, 0), 30.0), ((0, 1, 0), -45.0), ((0, 0, 1), 120.0),
])
def test_a_rotation_about_one_axis_comes_back_as_itself(axis, angle):
    """The angles are for R = Rz * Ry * Rx, so a single-axis turn is exact."""
    half = math.radians(angle) / 2
    quaternion = [a * math.sin(half) for a in axis] + [math.cos(half)]
    document = json.loads(fb.build_gltf()[0])
    document["nodes"][0]["rotation"] = quaternion
    doc = parse_gltf(json.dumps(document).encode())
    box = next(m for m in objects_of(doc, "Model")
               if m.props[1].value.startswith("box"))
    rotation = next([q.value for q in p.props[4:]]
                    for p in child(box, "Properties70").children
                    if p.props[0].value == "Lcl Rotation")
    wanted = [angle * a for a in axis]
    assert rotation == pytest.approx(wanted, abs=1e-4)


# -------------------------------------------------------------- materials

def test_metallic_roughness_becomes_the_material_fbx_carries(glb):
    doc = parse_bytes(glb)
    material = objects_of(doc, "Material")[0]
    assert material.props[1].value.startswith(fb.GLTF_MATERIAL)
    props = {p.props[0].value: [q.value for q in p.props[4:]]
             for p in child(material, "Properties70").children}

    metallic = fb.GLTF_METALLIC
    base = fb.GLTF_BASE_COLOR
    assert props["Metallic"] == pytest.approx([metallic])
    # Metal takes its reflectance from the base colour, a dielectric 4%.
    assert props["DiffuseColor"] == pytest.approx([c * (1 - metallic) for c in base[:3]])
    assert props["SpecularColor"] == pytest.approx(
        [0.04 * (1 - metallic) + c * metallic for c in base[:3]])
    # Roughness back to the exponent the viewer and the report expect.
    #
    # Two squarings sit between the two: `alpha = sqrt(2 / (n + 2))` relates
    # the lobes, and `alpha = roughness squared` is what the word means, so
    # the exponent is two over the fourth power.  It has to be the inverse of
    # what the readers turn it back into, or a glTF roughness comes out
    # shinier than the file wrote it.
    wanted = 2 / fb.GLTF_ROUGHNESS ** 4 - 2
    assert props["ShininessExponent"] == pytest.approx([wanted])


def test_opacity_is_the_stated_alpha_whichever_mode_declares_it(glb):
    """glTF has OPAQUE and MASK ignore `baseColorFactor`'s alpha at render
    time, but that is a rule about drawing the material, not about what the
    file states — and reading it as 1.0 whenever the mode says so would lose
    a number the file plainly wrote, with no way to tell a genuine white full
    alpha apart from one silently substituted for something else."""
    doc = parse_bytes(glb)
    opacity = next([q.value for q in p.props[4:]]
                   for p in child(objects_of(doc, "Material")[0], "Properties70").children
                   if p.props[0].value == "Opacity")
    assert opacity == pytest.approx([fb.GLTF_BASE_COLOR[3]])

    document = json.loads(fb.build_gltf()[0])
    document["materials"][0]["alphaMode"] = "OPAQUE"
    doc = parse_gltf(json.dumps(document).encode())
    opacity = next([q.value for q in p.props[4:]]
                   for p in child(objects_of(doc, "Material")[0], "Properties70").children
                   if p.props[0].value == "Opacity")
    assert opacity == pytest.approx([fb.GLTF_BASE_COLOR[3]])


def test_a_reflectance_of_its_own_comes_from_the_specular_extension():
    """glTF fixes a dielectric at 4% unless KHR_materials_specular says
    otherwise, which is the one place a file can state a tinted reflectance."""
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0]["pbrMetallicRoughness"]["metallicFactor"] = 0.0
    document["materials"][0]["extensions"] = {
        "KHR_materials_specular": {"specularColorFactor": [3.0, 2.0, 1.0]},
    }
    doc = parse_gltf(json.dumps(document).encode())
    specular = next([q.value for q in p.props[4:]]
                    for p in child(objects_of(doc, "Material")[0], "Properties70").children
                    if p.props[0].value == "SpecularColor")
    assert specular == pytest.approx([0.12, 0.08, 0.04])


def test_the_specular_strength_scales_it():
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0]["pbrMetallicRoughness"]["metallicFactor"] = 0.0
    document["materials"][0]["extensions"] = {
        "KHR_materials_specular": {"specularFactor": 0.5},
    }
    doc = parse_gltf(json.dumps(document).encode())
    specular = next([q.value for q in p.props[4:]]
                    for p in child(objects_of(doc, "Material")[0], "Properties70").children
                    if p.props[0].value == "SpecularColor")
    assert specular == pytest.approx([0.02, 0.02, 0.02])


def _material_props(doc):
    return {p.props[0].value: [q.value for q in p.props[4:]]
            for p in child(objects_of(doc, "Material")[0], "Properties70").children}


def test_specular_glossiness_is_read_where_a_file_states_it():
    """An older exporter writes KHR_materials_pbrSpecularGlossiness, and the
    metallic-roughness block beside it is the stand-in the extension is meant
    to override — so it is the extension that says what the surface is."""
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0]["extensions"] = {
        "KHR_materials_pbrSpecularGlossiness": {
            "diffuseFactor": [0.1, 0.2, 0.3, 1.0],
            "specularFactor": [0.5, 0.4, 0.3],
            "glossinessFactor": 0.75,
        },
    }
    props = _material_props(parse_gltf(json.dumps(document).encode()))
    assert props["DiffuseColor"] == pytest.approx([0.1, 0.2, 0.3])
    assert props["SpecularColor"] == pytest.approx([0.5, 0.4, 0.3])
    assert props["Metallic"] == pytest.approx([0.0])
    # Glossiness is roughness the other way round.
    assert props["ShininessExponent"] == pytest.approx([2 / 0.25 ** 4 - 2])


def test_an_index_of_refraction_sets_what_a_dielectric_reflects():
    """4% is an index of refraction of 1.5; KHR_materials_ior states another,
    and the same formula turns it back into a reflectance."""
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0]["pbrMetallicRoughness"]["metallicFactor"] = 0.0
    document["materials"][0]["extensions"] = {"KHR_materials_ior": {"ior": 1.8}}
    props = _material_props(parse_gltf(json.dumps(document).encode()))
    assert props["SpecularColor"] == pytest.approx([(0.8 / 2.8) ** 2] * 3)


def test_what_a_material_lets_through_is_kept_beside_its_opacity():
    """Glass is written as transmission over a material that may not even be
    blended, so a reader that looks only at alpha draws it solid.

    The two are kept apart rather than folded together because they answer
    different questions — how much of the surface is there, and how much of the
    light goes through the part that is — and a file stating both has to get
    both back when it is written again.  Multiplied, they are what the surface
    hides, which is all a renderer wants and all an FBX has room for.
    """
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0]["alphaMode"] = "OPAQUE"
    document["materials"][0]["extensions"] = {
        "KHR_materials_transmission": {"transmissionFactor": 0.9},
    }
    props = _material_props(parse_gltf(json.dumps(document).encode()))
    # Not blended, so `baseColorFactor`'s alpha has no say in what is drawn —
    # but it is what the file states, and states it still; nine tenths of the
    # light goes through whatever amount of the surface that alpha leaves.
    assert props["Opacity"] == pytest.approx([fb.GLTF_BASE_COLOR[3]])
    assert props["Transmission"] == pytest.approx([0.9])

    # And a windscreen stating both, which is what a Sketchfab car writes: a
    # quarter alpha under full transmission, and neither survives being folded
    # into the other.
    document["materials"][0]["alphaMode"] = "BLEND"
    document["materials"][0]["pbrMetallicRoughness"]["baseColorFactor"] = [0, 0, 0, 0.25]
    document["materials"][0]["extensions"] = {
        "KHR_materials_transmission": {"transmissionFactor": 1.0},
    }
    props = _material_props(parse_gltf(json.dumps(document).encode()))
    assert props["Opacity"] == pytest.approx([0.25])
    assert props["Transmission"] == pytest.approx([1.0])

    # A material with no extension states no transmission at all, and carries
    # no property saying so.
    document["materials"][0].pop("extensions")
    props = _material_props(parse_gltf(json.dumps(document).encode()))
    assert "Transmission" not in props


def test_a_factor_a_file_leaves_out_is_the_one_the_spec_names():
    """A material with no factors at all is a white, fully metallic, fully
    rough surface — not a grey one. That default holds because this material
    is OPAQUE, the mode the spec's default was chosen for; the glass
    correction below is scoped to BLEND and leaves this one alone."""
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0] = {"name": "bare"}
    doc = parse_gltf(json.dumps(document).encode())
    props = _material_props(doc)
    assert props["Metallic"] == pytest.approx([1.0])
    assert props["SpecularColor"] == pytest.approx([1.0, 1.0, 1.0])
    assert props["DiffuseColor"] == pytest.approx([0.0, 0.0, 0.0])
    assert not any("no metalness" in w for w in doc.warnings)


def test_a_blended_material_with_no_metalness_of_its_own_reads_as_glass():
    """The Audi e-tron GT's rear glass states BLEND, an alpha of 0.39, and no
    `metallicFactor` at all — the spec's default reads it as a mirror rather
    than the pane it is, and boosted further by this reader's own
    reflectance-boosted opacity it draws opaque. Left to the default it would
    say nothing about which the file meant; read as a dielectric instead, and
    said so in a warning."""
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0] = {
        "name": "RearRightDoorPartGlass1Mtl",
        "alphaMode": "BLEND",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.6, 1.0, 0.83, 0.39],
            "roughnessFactor": 0.0,
        },
    }
    doc = parse_gltf(json.dumps(document).encode())
    props = _material_props(doc)
    assert props["Metallic"] == pytest.approx([0.0])
    assert any("RearRightDoorPartGlass1Mtl" in w and "no metalness" in w for w in doc.warnings)


def test_an_unnamed_blended_material_is_warned_about_by_its_index():
    """A material with no name of its own has nothing else to call it by."""
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0] = {
        "alphaMode": "BLEND",
        "pbrMetallicRoughness": {"baseColorFactor": [0.6, 1.0, 0.83, 0.39]},
    }
    doc = parse_gltf(json.dumps(document).encode())
    assert any("material 0" in w and "no metalness" in w for w in doc.warnings)


def test_a_blended_material_that_states_its_own_metalness_is_believed():
    """A factor or a texture is the file actually saying so, and is read as
    stated rather than second-guessed toward glass."""
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0]["alphaMode"] = "BLEND"
    document["materials"][0]["pbrMetallicRoughness"]["metallicFactor"] = 1.0
    doc = parse_gltf(json.dumps(document).encode())
    props = _material_props(doc)
    assert props["Metallic"] == pytest.approx([1.0])
    assert not any("no metalness" in w for w in doc.warnings)


def test_an_embedded_image_travels_as_raw_content(glb):
    doc = parse_bytes(glb)
    video = objects_of(doc, "Video")[0]
    content = child(video, "Content").props[0]
    assert content.code == "R"
    assert content.value == fb.checker_png()
    texture = objects_of(doc, "Texture")[0]
    # It is in the container, so there is no file to name.
    assert values(texture, "RelativeFilename") == ""
    assert texture.props[1].value.startswith(fb.GLTF_IMAGE)


def test_the_texture_is_connected_to_the_material_it_colours(glb):
    info = analyze(parse_bytes(glb))
    kinds = {(c.kind, c.prop) for c in info.connections}
    assert ("OP", "DiffuseColor") in kinds


def test_an_escaped_uri_names_the_file_it_actually_is():
    """glTF names what sits beside it with a URI, and a URI escapes what it
    cannot hold — a space becomes %20, and so does every byte of a name that is
    not ASCII.  The file on disk has no escapes in it."""
    document = json.loads(fb.build_gltf()[0])
    document["images"] = [{"uri": "textures/tyre%20map%C3%A9.png"}]
    document["textures"] = [{"source": 0}]
    doc = parse_gltf(json.dumps(document).encode())
    texture = objects_of(doc, "Texture")[0]
    assert values(texture, "RelativeFilename") == "textures/tyre mapé.png"


def _texture_props(doc):
    return {p.props[0].value: [q.value for q in p.props[4:]]
            for p in child(objects_of(doc, "Texture")[0], "Properties70").children}


def test_where_a_map_sits_on_the_surface_is_read():
    """A Sketchfab car's body is one atlas its paint occupies a twentieth of,
    with UVs running across the whole of it and KHR_texture_transform stating
    the scale that brings them back.  Dropped, the atlas tiles twenty times
    over every panel and the car draws as noise rather than as its livery.

    The two formats run V opposite ways, so the transform is restated rather
    than copied: the same scale, with the offset measured from the far edge.
    """
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"] = {
        "index": 0,
        "extensions": {"KHR_texture_transform": {"scale": [0.25, 0.25],
                                                 "offset": [0.5, 0.1]}},
    }
    props = _texture_props(parse_gltf(json.dumps(document).encode()))
    assert props["Scaling"][:2] == pytest.approx([0.25, 0.25])
    # 1 - 0.1 - 0.25: the same window on the picture, from the other edge.
    assert props["Translation"][:2] == pytest.approx([0.5, 0.65])


def test_a_map_the_file_does_not_move_states_no_placement():
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"] = {"index": 0}
    props = _texture_props(parse_gltf(json.dumps(document).encode()))
    assert "Scaling" not in props and "Translation" not in props


def test_a_placement_that_turns_the_map_round_is_said_to_be_lost():
    """A rotation would need a matrix where this carries two pairs of numbers,
    so it is reported rather than quietly applied as if it were not there."""
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"] = {
        "index": 0,
        "extensions": {"KHR_texture_transform": {"scale": [0.5, 0.5], "rotation": 0.5}},
    }
    doc = parse_gltf(json.dumps(document).encode())
    assert any("rotation" in w for w in doc.warnings)


#: What a material wears, for the checks below: a slot left out is a map it has
#: not got, and ``_PLAIN`` is one it has and does not move.
_PLAIN = "plain"


def _said(worn: dict, what: str) -> int:
    """How many times one material wearing *worn* says *what*."""
    def placed(transform):
        if transform is _PLAIN:
            return {"index": 0}
        return {"index": 0, "extensions": {"KHR_texture_transform": transform}}

    document = json.loads(fb.build_gltf()[0])
    material = document["materials"][0]
    material["pbrMetallicRoughness"].pop("baseColorTexture", None)
    if "base" in worn:
        material["pbrMetallicRoughness"]["baseColorTexture"] = placed(worn["base"])
    if "normal" in worn:
        material["normalTexture"] = placed(worn["normal"])
    warnings = parse_gltf(json.dumps(document).encode()).warnings
    return len([w for w in warnings if what in w])


_TWENTIETH = {"scale": [0.05, 0.05], "offset": [0, 0]}
_HALF = {"scale": [0.5, 0.5], "offset": [0, 0]}


def test_maps_placed_two_different_ways_are_said_to_disagree():
    assert _said({"base": _TWENTIETH, "normal": _HALF}, "differently") == 1


def test_maps_placed_the_same_way_say_nothing():
    assert _said({"base": _TWENTIETH, "normal": _TWENTIETH}, "differently") == 0


def test_a_map_left_where_it_was_disagrees_with_one_that_was_moved():
    """An absent placement is the identity and not the absence of one.

    This is the way round of it that actually draws wrong: the base colour's
    placement is the one that stands, so a base colour left where it was
    carries the relief with it and the normal map tiles twenty times across
    the panel.  Counted only for the maps the material wears — a placed base
    colour with no normal map beside it disagrees with nothing.
    """
    assert _said({"base": _PLAIN, "normal": _TWENTIETH}, "differently") == 1
    assert _said({"base": _TWENTIETH, "normal": _PLAIN}, "differently") == 1
    assert _said({"base": _TWENTIETH}, "differently") == 0


def test_a_placement_that_only_turns_the_map_round_is_still_said_to_be_lost():
    """A rotation with nothing beside it leaves the scale and the offset at the
    identity, so it is carried as nothing at all — which is the case most worth
    saying, not the one to pass over.  Read as part of the placement it was
    silent, because there was no placement left to report it against."""
    assert _said({"base": {"rotation": 0.5}}, "rotation") == 1


def test_the_clear_coat_over_the_paint_is_read():
    """A car's body is two surfaces: a coloured base with a sharp clear mirror
    over it.  The extension says how much coat there is and fixes what it
    reflects at the 4% of a clear lacquer, so both are written — a coat carried
    as the factor alone comes back a mirror."""
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0]["extensions"] = {
        "KHR_materials_clearcoat": {"clearcoatFactor": 1.0,
                                    "clearcoatRoughnessFactor": 0.04},
    }
    props = _material_props(parse_gltf(json.dumps(document).encode()))
    assert props["CoatColor"] == pytest.approx([1.0, 1.0, 1.0])
    assert props["CoatIor"] == pytest.approx([1.5])
    # The roughness back to the exponent an FBX material carries.
    assert props["CoatShininess"] == pytest.approx([2 / 0.04 ** 4 - 2])


def test_a_material_with_no_coat_states_none():
    props = _material_props(parse_gltf(fb.build_gltf()[0]))
    assert "CoatColor" not in props


def test_a_buffer_named_the_same_way_is_read_from_beside_the_document(tmp_path):
    document, buffer = fb.build_gltf(buffer_uri="my%20scene.bin")
    (tmp_path / "scene.gltf").write_bytes(document)
    (tmp_path / "my scene.bin").write_bytes(buffer)
    doc = read_model(tmp_path / "scene.gltf", load_arrays=True)
    assert doc.warnings == []
    positions = values(objects_of(doc, "Geometry")[0], "Vertices")
    assert positions[:3] == [-1.0, -0.5, -3.0]


def _document_wearing_every_map() -> dict:
    """One material with a map in each of the slots glTF keeps."""
    document = json.loads(fb.build_gltf()[0])
    document["images"] = document["images"] * 4
    document["samplers"] = [{"wrapS": 10497, "wrapT": 10497},
                            {"wrapS": 33071, "wrapT": 33071}]
    document["textures"] = [{"sampler": 1, "source": 0}, {"sampler": 0, "source": 1},
                            {"sampler": 0, "source": 2}, {"sampler": 0, "source": 3}]
    material = document["materials"][0]
    material["pbrMetallicRoughness"]["baseColorTexture"] = {"index": 0}
    material["pbrMetallicRoughness"]["metallicRoughnessTexture"] = {"index": 3}
    material["normalTexture"] = {"index": 1}
    material["emissiveTexture"] = {"index": 2}
    return document


def test_every_map_a_material_wears_comes_across():
    """Only the base colour is ever drawn, but a normal map that is not read is
    a normal map that cannot be written out again — and on a body panel that is
    the difference between a shut line and a stripe painted on."""
    document = _document_wearing_every_map()
    info = analyze(parse_gltf(json.dumps(document).encode()))
    bound = {c.prop for c in info.connections if c.kind == "OP"}
    assert bound == {"DiffuseColor", "NormalMap", "EmissiveColor", "MetallicRoughness"}


def test_a_clamped_sampler_stays_clamped():
    """A tiling trim or tread that comes back clamped is a visible change."""
    document = _document_wearing_every_map()
    doc = parse_gltf(json.dumps(document).encode())
    wraps = []
    for texture in objects_of(doc, "Texture"):
        props = {p.props[0].value: p.props[4].value
                 for p in child(texture, "Properties70").children}
        wraps.append((props["WrapModeU"], props["WrapModeV"]))
    # The base colour is the clamped one; the other three repeat.
    assert sorted(wraps) == [(0, 0), (0, 0), (0, 0), (1, 1)]


def test_what_a_material_gives_off_is_read():
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0]["emissiveFactor"] = [0.5, 0.25, 0.0]
    document["materials"][0]["extensions"] = {
        "KHR_materials_emissive_strength": {"emissiveStrength": 2.0},
    }
    props = _material_props(parse_gltf(json.dumps(document).encode()))
    assert props["EmissiveColor"] == pytest.approx([1.0, 0.5, 0.0])


def test_a_declared_alpha_mode_survives_beside_its_own_alpha():
    """A cutout tests `baseColorFactor`'s alpha against the cutoff rather than
    blending by it, but the reader states the factor as it was written and
    lets the mode and the cutoff stand beside it, not in place of it."""
    document = json.loads(fb.build_gltf()[0])
    document["materials"][0]["alphaMode"] = "MASK"
    document["materials"][0]["alphaCutoff"] = 0.3
    props = _material_props(parse_gltf(json.dumps(document).encode()))
    assert props["AlphaMode"] == ["MASK"]
    assert props["AlphaCutoff"] == pytest.approx([0.3])
    assert props["Opacity"] == pytest.approx([fb.GLTF_BASE_COLOR[3]])


# ------------------------------------------------------- buffers beside it

def test_a_gltf_reads_the_bin_beside_it(gltf_pair):
    document, _ = gltf_pair
    doc = read_model(document, load_arrays=True)
    assert doc.encoding == "ascii"
    assert doc.warnings == []
    assert doc.extra["external_buffers"] == ["scene.bin"]
    positions = values(objects_of(doc, "Geometry")[0], "Vertices")
    assert positions[:3] == [-1.0, -0.5, -3.0]


def test_a_missing_bin_is_said_plainly(gltf_pair):
    document, buffer = gltf_pair
    buffer.unlink()
    doc = read_model(document, load_arrays=True)
    assert any("scene.bin" in w and "not found" in w for w in doc.warnings)
    # The structure is still readable — only the numbers are missing.
    assert len(objects_of(doc, "Geometry")) == fb.GLTF_PRIMITIVES
    assert doc.extra["triangles"] == fb.GLTF_TRIANGLES


def test_a_listing_says_the_bin_is_missing_too(gltf_pair):
    """Even without the arrays, a document that names a file it has not got
    should say so — that is exactly what someone listing a directory wants."""
    document, buffer = gltf_pair
    buffer.unlink()
    doc = read_model(document)
    assert any("scene.bin" in w for w in doc.warnings)
    assert doc.extra["triangles"] == fb.GLTF_TRIANGLES


def test_a_buffer_in_a_data_uri_is_decoded():
    document, buffer = fb.build_gltf()
    import base64
    json_doc = json.loads(document)
    json_doc["buffers"][0]["uri"] = ("data:application/octet-stream;base64,"
                                     + base64.b64encode(buffer).decode())
    doc = parse_gltf(json.dumps(json_doc).encode(), load_arrays=True)
    assert doc.warnings == []
    assert doc.extra["external_buffers"] == []
    assert values(objects_of(doc, "Geometry")[0], "Vertices")[:3] == [-1.0, -0.5, -3.0]


# ------------------------------------------------------------ what it refuses

def test_a_drawing_mode_that_is_not_triangles_or_lines_is_reported():
    document = json.loads(fb.build_gltf()[0])
    document["meshes"][0]["primitives"][0]["mode"] = 5      # TRIANGLE_STRIP
    doc = parse_gltf(json.dumps(document).encode())
    assert any("drawing mode 5" in w for w in doc.warnings)
    assert len(objects_of(doc, "Geometry")) == fb.GLTF_PRIMITIVES - 1


def test_a_drawing_mode_of_lines_becomes_line_geometry():
    """LINES has no faces, so it comes across as its own kind of geometry —
    ``Line`` rather than ``Mesh`` — with the pairs FBX's own complement
    convention marks off exactly as it marks off a triangle's last corner."""
    import base64

    document, buffer = fb.build_gltf()
    json_doc = json.loads(document)
    json_doc["meshes"][0]["primitives"][0]["mode"] = 1       # LINES
    json_doc["buffers"][0]["uri"] = ("data:application/octet-stream;base64,"
                                     + base64.b64encode(buffer).decode())
    doc = parse_gltf(json.dumps(json_doc).encode(), load_arrays=True)
    assert doc.warnings == []
    assert len(objects_of(doc, "Geometry")) == fb.GLTF_PRIMITIVES

    lines = objects_of(doc, "Geometry")[0]
    assert lines.props[2].value == "Line"
    assert not any(c.name in ("PolygonVertexIndex", "LayerElementMaterial", "Layer")
                  for c in lines.children)

    points_index = values(lines, "PointsIndex")
    assert len(points_index) == 36                          # the box's 12 triangles' indices
    # Every second index — the second point of a segment — comes back negated
    # one past its true value, the same convention a triangle's last corner
    # uses; every first index is untouched.
    for i in range(0, len(points_index), 2):
        assert points_index[i] >= 0
        assert points_index[i + 1] < 0


def test_a_version_that_is_not_two_is_reported():
    document = json.loads(fb.build_gltf()[0])
    document["asset"]["version"] = "1.0"
    doc = parse_gltf(json.dumps(document).encode())
    assert any("this reads 2.x" in w for w in doc.warnings)


def test_extensions_the_file_insists_on_are_reported():
    document = json.loads(fb.build_gltf()[0])
    document["extensionsRequired"] = ["KHR_draco_mesh_compression"]
    document["extensionsUsed"] = ["KHR_draco_mesh_compression"]
    doc = parse_gltf(json.dumps(document).encode())
    assert any("KHR_draco_mesh_compression" in w for w in doc.warnings)
    assert doc.extra["extensions_required"] == ["KHR_draco_mesh_compression"]


def test_an_accessor_that_is_not_there_is_reported():
    document = json.loads(fb.build_gltf()[0])
    document["meshes"][0]["primitives"][0]["attributes"]["POSITION"] = 99
    doc = parse_gltf(json.dumps(document).encode())
    assert any("accessor 99" in w for w in doc.warnings)


# -------------------------------------------------------------- the report

def test_the_report_names_the_format_and_what_is_in_it(glb, tmp_path, capsys):
    from fbxtool.cli import main

    path = tmp_path / "scene.glb"
    path.write_bytes(glb)
    assert main([str(path)]) == 0
    out = capsys.readouterr().out
    assert "glTF 2.0" in out
    assert "binary (.glb" in out
    assert f"{fb.GLTF_TRIANGLES} triangles" in out
    assert "fbxtool test fixture" in out
    assert "up +Y" in out                       # glTF is Y up, in metres
    assert "100 cm per unit" in out


def test_the_brief_listing_names_the_container(glb, tmp_path, capsys):
    from fbxtool.cli import main

    path = tmp_path / "scene.glb"
    path.write_bytes(glb)
    assert main([str(path), "--brief"]) == 0
    out = capsys.readouterr().out
    assert "glTF 2.0" in out and ".glb" in out
