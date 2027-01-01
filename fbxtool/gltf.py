"""Reader for glTF 2.0 — the ``.gltf`` document and the ``.glb`` container.

glTF describes the same scene an FBX file does, but stores it the way a
graphics API wants it: vertex attributes in a flat buffer, addressed by
*accessors* that say where each stream starts, how wide its elements are and
how far apart they sit.  Nothing is duplicated per polygon, meshes are already
triangulated, and the units are metres with Y up.

As with the OBJ reader, the file is normalised into the record tree the FBX
readers produce, so the existing report and scene analysis apply unchanged:

================================  ==========================================
glTF                              record
================================  ==========================================
one primitive                     one ``Geometry`` and one ``Model``
``POSITION`` / ``NORMAL``         ``Vertices`` / ``LayerElementNormal``
``TEXCOORD_0``                    ``LayerElementUV`` (V flipped)
``indices`` (mode 4, triangles)   ``PolygonVertexIndex``
``indices`` (mode 1, lines)       ``PointsIndex``, class ``Line`` not ``Mesh``
``pbrMetallicRoughness``          ``DiffuseColor``, ``SpecularColor``, ``Metallic``
specular-glossiness               the same, read from the extension
``images``                        ``Texture`` + ``Video``
a node's matrix or its TRS        ``Lcl Translation`` / ``Rotation`` / ``Scaling``
================================  ==========================================

Accessors are decoded only when arrays are asked for; otherwise their lengths
are reported from the accessor headers alone, which is what makes ``--brief``
cheap on a large file.  The buffers themselves are always gathered, since a
document that names a ``.bin`` it has not got is worth reporting either way,
and an embedded image is carried as a raw property, as an embedded FBX texture
is.

A ``.gltf`` keeps its vertices in a separate file, named by a relative URI.
That file is read from beside the document, the way an ``.obj``'s ``.mtl`` is.
"""

from __future__ import annotations

import base64
import binascii
import json
import math
import os
import re
import struct
import urllib.parse
from typing import Sequence

from .model import ArrayInfo, Document, Node, ParseError, Property

__all__ = ["MAGIC", "is_gltf", "parse_gltf", "read_container", "starts_json_object"]

MAGIC = b"glTF"
_JSON_CHUNK = 0x4E4F534A
_BIN_CHUNK = 0x004E4942

#: componentType -> (struct code, size in bytes)
_COMPONENT = {
    5120: ("b", 1), 5121: ("B", 1), 5122: ("h", 2),
    5123: ("H", 2), 5125: ("I", 4), 5126: ("f", 4),
}
_COMPONENT_NAMES = {
    5120: "int8", 5121: "uint8", 5122: "int16",
    5123: "uint16", 5125: "uint32", 5126: "float32",
}
_WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}


def starts_json_object(data: bytes) -> bool:
    """True when *data* begins a JSON object, whitespace and a BOM aside."""
    return data.lstrip(b"\xef\xbb\xbf \t\r\n")[:1] == b"{"


def is_gltf(data: bytes) -> bool:
    """True when *data* is a glTF file, either container.

    A ``.glb`` says so in its first four bytes.  A ``.gltf`` is JSON, and the
    only thing that tells it apart from any other JSON is the ``asset`` block
    the specification requires — so that is what is looked for, rather than a
    stray document being claimed.

    It is looked for in the whole of *data*, not in a head: JSON has no
    prescribed key order, and an exporter that sorts its keys puts ``accessors``
    before ``asset``.  Pretty-printed one number to a line, that array is
    132 KB in a Sketchfab export of an E-Type, which is a long way past any
    sniffing window worth reading.  A caller that has only the head of a file
    will get ``False`` here and should ask again with the rest of it.
    """
    if data[:4] == MAGIC:
        return True
    if not starts_json_object(data):
        return False
    at = data.find(b'"asset"')
    while at >= 0:
        # `version` is a member of `asset`, so it follows the key it belongs to.
        # A generous window covers a `generator` and a `copyright` beside it.
        window = data[at:at + 4096].decode("utf-8", "replace")
        if re.search(r'"version"\s*:\s*"2', window):
            return True
        at = data.find(b'"asset"', at + 1)
    return False


def read_container(data: bytes) -> tuple[dict, bytes | None, list[str]]:
    """Split a file into its JSON and its binary chunk.

    A ``.gltf`` has no binary chunk; a ``.glb`` carries one after the JSON.
    """
    warnings: list[str] = []
    if data[:4] != MAGIC:
        try:
            return json.loads(data.decode("utf-8-sig")), None, warnings
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise ParseError(f"not a readable glTF document: {error}") from error

    if len(data) < 12:
        raise ParseError("truncated glTF container")
    version, total = struct.unpack_from("<II", data, 4)
    if version != 2:
        warnings.append(f"glTF container version {version}, not 2")
    if total != len(data):
        warnings.append(f"the header says {total} bytes, the file has {len(data)}")

    document: dict | None = None
    binary: bytes | None = None
    at = 12
    while at + 8 <= len(data):
        length, kind = struct.unpack_from("<II", data, at)
        start = at + 8
        end = min(start + length, len(data))
        if end - start < length:
            warnings.append("a chunk runs past the end of the file")
        if kind == _JSON_CHUNK:
            try:
                document = json.loads(data[start:end].decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as error:
                raise ParseError(f"the JSON chunk does not parse: {error}") from error
        elif kind == _BIN_CHUNK:
            binary = data[start:end]
        at = start + length + (-length % 4)
    if document is None:
        raise ParseError("this .glb has no JSON chunk")
    return document, binary, warnings


def _decode_uri(uri: str, path: str | None, doc: Document) -> bytes | None:
    """Bytes for a buffer or image URI: inline data, or a file beside *path*."""
    if uri.startswith("data:"):
        head, _, payload = uri.partition(",")
        if not _:
            return None
        if head.endswith(";base64"):
            try:
                return base64.b64decode(payload)
            except (binascii.Error, ValueError):
                doc.warn("a data: URI does not decode as base64")
                return None
        return urllib.parse.unquote_to_bytes(payload)
    if path is None:
        doc.warn(f"{uri} is beside the document, which was read without a path")
        return None
    beside = os.path.join(os.path.dirname(os.path.abspath(path)),
                          urllib.parse.unquote(uri).replace("\\", "/"))
    try:
        with open(beside, "rb") as handle:
            return handle.read()
    except OSError:
        doc.warn(f"{uri} was not found beside the document")
        return None


class _Accessors:
    """Reads accessor values, de-interleaving whatever byteStride asks for."""

    def __init__(self, json_doc: dict, buffers: Sequence[bytes | None], doc: Document):
        self.json = json_doc
        self.buffers = buffers
        self.doc = doc

    def count(self, index: int | None) -> int:
        """How many values an accessor holds, without reading any of them."""
        accessor = self._accessor(index)
        if accessor is None:
            return 0
        return int(accessor.get("count", 0)) * _WIDTH.get(accessor.get("type"), 0)

    def _accessor(self, index: int | None) -> dict | None:
        if index is None:
            return None
        table = self.json.get("accessors") or []
        if not 0 <= index < len(table):
            self.doc.warn(f"accessor {index} is named but not defined")
            return None
        return table[index]

    def read(self, index: int | None) -> list | None:
        accessor = self._accessor(index)
        if accessor is None:
            return None
        component = _COMPONENT.get(accessor.get("componentType"))
        width = _WIDTH.get(accessor.get("type"))
        if component is None or width is None:
            self.doc.warn(f"accessor {index} has a component type this reader does not know")
            return None
        # An accessor with neither a view nor a sparse override has nothing
        # behind it — which is how a compressed file describes what it took
        # away. Reading it as zeros would describe a mesh that is not there.
        if accessor.get("bufferView") is None and not accessor.get("sparse"):
            self.doc.warn(f"accessor {index} has no data behind it")
            return None
        code, size = component
        count = int(accessor.get("count", 0))
        values: list = [0] * (count * width)

        view = self._view(accessor.get("bufferView"))
        if view is not None:
            data, base, stride = view
            stride = stride or width * size
            layout = struct.Struct(f"<{width}{code}")
            at = base + int(accessor.get("byteOffset", 0))
            for i in range(count):
                if at + width * size > len(data):
                    self.doc.warn(f"accessor {index} runs past its buffer")
                    break
                values[i * width:(i + 1) * width] = layout.unpack_from(data, at)
                at += stride

        sparse = accessor.get("sparse")
        if sparse:
            self._apply_sparse(sparse, values, width, code, size)
        return values

    def _view(self, index: int | None) -> tuple[bytes, int, int] | None:
        """(buffer bytes, offset of the view, byteStride) for a bufferView."""
        if index is None:
            return None
        views = self.json.get("bufferViews") or []
        if not 0 <= index < len(views):
            self.doc.warn(f"bufferView {index} is named but not defined")
            return None
        view = views[index]
        data = self.buffers[view.get("buffer", 0)] if view.get("buffer", 0) < len(self.buffers) \
            else None
        if data is None:
            return None
        return data, int(view.get("byteOffset", 0)), int(view.get("byteStride", 0))

    def _apply_sparse(self, sparse: dict, values: list, width: int,
                      code: str, size: int) -> None:
        """A sparse accessor replaces some of what the bufferView held."""
        count = int(sparse.get("count", 0))
        indices = sparse.get("indices") or {}
        source = sparse.get("values") or {}
        index_component = _COMPONENT.get(indices.get("componentType"))
        index_view = self._view(indices.get("bufferView"))
        value_view = self._view(source.get("bufferView"))
        if index_component is None or index_view is None or value_view is None:
            self.doc.warn("a sparse accessor could not be applied")
            return
        index_code, index_size = index_component
        index_data, index_base, _ = index_view
        value_data, value_base, _ = value_view
        index_at = index_base + int(indices.get("byteOffset", 0))
        value_at = value_base + int(source.get("byteOffset", 0))
        layout = struct.Struct(f"<{width}{code}")
        for i in range(count):
            (where,) = struct.unpack_from(f"<{index_code}", index_data,
                                          index_at + i * index_size)
            if (where + 1) * width > len(values):
                continue
            values[where * width:(where + 1) * width] = \
                layout.unpack_from(value_data, value_at + i * width * size)


def _euler_from_matrix(m: Sequence[float]) -> tuple[float, float, float]:
    """Euler angles in degrees for R = Rz * Ry * Rx, FBX's XYZ order.

    *m* is a column-major 4x4, as glTF writes it; any scale is divided out
    first so a scaled node still reports the rotation it turns through.
    """
    columns = []
    for c in range(3):
        column = [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]]
        length = math.sqrt(sum(v * v for v in column)) or 1.0
        columns.append([v / length for v in column])
    # r[row][col]
    r = [[columns[c][row] for c in range(3)] for row in range(3)]
    sy = -max(-1.0, min(1.0, r[2][0]))
    y = math.asin(sy)
    if abs(r[2][0]) < 0.99999:
        x = math.atan2(r[2][1], r[2][2])
        z = math.atan2(r[1][0], r[0][0])
    else:  # looking straight up or down: x and z are the same turn
        x = math.atan2(-r[1][2], r[1][1])
        z = 0.0
    return tuple(math.degrees(v) for v in (x, y, z))  # type: ignore[return-value]


def _placement(node: dict) -> tuple[list[float], list[float], list[float]]:
    """A node's translation, rotation in degrees, and scale."""
    if "matrix" in node:
        m = [float(v) for v in node["matrix"]]
        translation = [m[12], m[13], m[14]]
        columns = [[m[c * 4 + k] for k in range(3)] for c in range(3)]
        scale = [math.sqrt(sum(v * v for v in column)) or 1.0 for column in columns]
        # A negative determinant is a mirror — a RenderDoc rip's usual way of
        # reconciling the source game's handedness with glTF's — and no three
        # Euler angles can stand for one: they only ever compose to a proper
        # rotation, so read off this basis unmodified they come back some
        # *other*, wrong rotation, one that does not reproduce the matrix at
        # all rather than merely dropping the mirror. Kept as a negative scale
        # on the first axis instead, with that column negated before the
        # angles are read, so `_euler_from_matrix` is handed a proper rotation
        # and gets back the turn the matrix actually makes. The same fix as
        # `dae.py`'s `_decompose`, which a mirrored COLLADA node needed first.
        basis = [[v / scale[i] for v in column] for i, column in enumerate(columns)]
        determinant = (
            basis[0][0] * (basis[1][1] * basis[2][2] - basis[1][2] * basis[2][1])
            - basis[1][0] * (basis[0][1] * basis[2][2] - basis[0][2] * basis[2][1])
            + basis[2][0] * (basis[0][1] * basis[1][2] - basis[0][2] * basis[1][1])
        )
        if determinant < 0:
            scale[0] = -scale[0]
            m = list(m)
            m[0], m[1], m[2] = -m[0], -m[1], -m[2]
        return translation, list(_euler_from_matrix(m)), scale

    translation = [float(v) for v in node.get("translation", (0.0, 0.0, 0.0))]
    scale = [float(v) for v in node.get("scale", (1.0, 1.0, 1.0))]
    rotation = [0.0, 0.0, 0.0]
    if "rotation" in node:
        x, y, z, w = (float(v) for v in node["rotation"])
        # The quaternion as a matrix, then the same angles as above.
        m = [
            1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
            2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
            2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
            0, 0, 0, 1,
        ]
        rotation = list(_euler_from_matrix(m))
    return translation, rotation, scale


# --------------------------------------------------------------- record tree

def _node(name: str, props: list[Property] | None = None,
          children: list[Node] | None = None) -> Node:
    return Node(name=name, props=props or [], children=children or [])


def _s(value: str) -> Property:
    return Property("S", value)


def _i(value: int) -> Property:
    return Property("I", int(value))


def _l(value: int) -> Property:
    return Property("L", int(value))


def _d(value: float) -> Property:
    return Property("D", float(value))


def _p70(name: str, kind: str, *values: Property) -> Node:
    return _node("P", [_s(name), _s(kind), _s(""), _s("A"), *values])


def _array(code: str, values: list | None, length: int) -> Property:
    """An array property, with its values only when they were read."""
    size = 8 if code in ("d", "l") else 4
    info = ArrayInfo(length=length, encoding=0, byte_length=length * size)
    return Property(code, list(values) if values is not None else None, info)


class _Builder:
    """Assembles the record tree, handing out UIDs as it goes."""

    def __init__(self) -> None:
        self.objects: list[Node] = []
        self.connections: list[Node] = []
        self._next = 1000

    def uid(self) -> int:
        self._next += 1
        return self._next

    def connect(self, kind: str, source: int, target: int, *extra: str) -> None:
        props = [_s(kind), _l(source), _l(target), *(_s(e) for e in extra)]
        self.connections.append(_node("C", props))


def _materials(json_doc: dict, build: _Builder, buffers: Sequence[bytes | None],
               doc: Document) -> list[int]:
    uids: list[int] = []
    for index, material in enumerate(json_doc.get("materials") or []):
        uid = build.uid()
        uids.append(uid)
        extensions = material.get("extensions") or {}
        pbr = material.get("pbrMetallicRoughness") or {}
        base = [float(v) for v in pbr.get("baseColorFactor", (1.0, 1.0, 1.0, 1.0))]
        while len(base) < 4:
            base.append(1.0)
        metallic = float(pbr.get("metallicFactor", 1.0))
        roughness = float(pbr.get("roughnessFactor", 1.0))
        # That default is the spec's own, but it is chosen for a surface that
        # never said — and a blended one that states no metalness of its own
        # either is far more often glass left at the default than a metal
        # meant to be seen through.  A file that means the metal states one,
        # or a texture; one that states neither is read toward the
        # dielectric it more likely is, and it's worth a warning since the
        # file itself doesn't record which one was meant.
        if "metallicFactor" not in pbr and "metallicRoughnessTexture" not in pbr \
                and material.get("alphaMode") == "BLEND":
            metallic = 0.0
            doc.warn(f"material {material.get('name') or index} is blended and states no "
                     "metalness of its own — read as a dielectric rather than the spec's "
                     "default metal, since a blended surface asking for neither a factor "
                     "nor a texture is far more often glass")
        # A dielectric reflects 4% at normal incidence, which is an index of
        # refraction of 1.5.  KHR_materials_ior states another, and the same
        # formula turns it back into a reflectance.
        ior = (extensions.get("KHR_materials_ior") or {}).get("ior")
        dielectric = ((ior - 1) / (ior + 1)) ** 2 if isinstance(ior, (int, float)) \
            and ior > 0 else 0.04
        # Metal takes its reflectance from the base colour, a dielectric that
        # 4% — unless KHR_materials_specular says otherwise, which is the one
        # place metallic-roughness glTF records a reflectance of its own.
        extension = extensions.get("KHR_materials_specular") or {}
        tint = extension.get("specularColorFactor", (1.0, 1.0, 1.0))
        strength = float(extension.get("specularFactor", 1.0))
        specular = [dielectric * float(tint[k]) * strength * (1 - metallic)
                    + base[k] * metallic for k in range(3)]
        diffuse = [base[k] * (1 - metallic) for k in range(3)]

        # An older exporter writes specular-glossiness instead, and then the
        # metallic-roughness block beside it is a stand-in the extension is
        # meant to override.  Its three values are the surface itself: a
        # diffuse colour, a reflectance, and a glossiness — roughness the
        # other way round.
        gloss = extensions.get("KHR_materials_pbrSpecularGlossiness")
        if gloss:
            tinted = [float(v) for v in gloss.get("diffuseFactor", (1.0, 1.0, 1.0, 1.0))]
            while len(tinted) < 4:
                tinted.append(1.0)
            diffuse = tinted[:3]
            specular = [float(v) for v in gloss.get("specularFactor", (1.0, 1.0, 1.0))][:3]
            roughness = 1.0 - float(gloss.get("glossinessFactor", 1.0))
            metallic = 0.0
            base[3] = tinted[3]

        # Glass is written as transmission over an opaque material, and the
        # two are not the same statement: an alpha says how much of the
        # surface is there at all, a transmission how much of the light goes
        # through the part that is.  Folded into one number here, both are
        # lost — a Honda Civic's windscreen states a quarter alpha and full
        # transmission and came back stating neither, so it went out again as
        # a sheet at alpha nought with nothing left to say why.  They are
        # carried apart and put together only where something has to be drawn.
        through = (extensions.get("KHR_materials_transmission") or {}).get("transmissionFactor")
        transmission = (min(max(float(through), 0.0), 1.0)
                        if isinstance(through, (int, float)) else 0.0)
        # The factor itself, not what it does under whichever mode the file
        # declared.  glTF has OPAQUE and MASK ignore it at render time, but
        # ignoring it here as well would mean a file that states one and
        # declares OPAQUE — the two disagreeing, which is the file's business
        # and not this reader's to referee — reads back as though it never
        # stated an alpha at all.
        opacity = float(base[3])

        # What the surface gives off on its own, and how the file asked to be
        # blended.  Neither is edited anywhere; both are lost if not read.
        glow = [float(v) for v in material.get("emissiveFactor", (0.0, 0.0, 0.0))]
        while len(glow) < 3:
            glow.append(0.0)
        strength = (extensions.get("KHR_materials_emissive_strength")
                    or {}).get("emissiveStrength")
        if isinstance(strength, (int, float)):
            glow = [c * float(strength) for c in glow]

        props = [
            _p70("DiffuseColor", "Color", *(_d(c) for c in diffuse)),
            # And that the factors above are read through the pictures rather
            # than replaced by them, which is what glTF means: base colour is
            # `baseColorFactor` times `baseColorTexture`, said in as many
            # words.  Most files state a factor of one and nothing turns on it
            # — but a car exported wearing a skin states its paint there, and
            # read the other way round it comes back the grey it was
            # unpainted.
            _p70("TintsTexture", "Bool", _i(1)),
            _p70("SpecularColor", "Color", *(_d(c) for c in specular)),
            # Roughness back to the exponent an FBX material carries.
            # An exponent, which is what an FBX material states.  The two meet
            # through the microfacet alpha — `alpha = roughness squared` and
            # `alpha = sqrt(2 / (n + 2))` — so the exponent is two over the
            # fourth power, and squaring once instead loses the round trip.
            _p70("ShininessExponent", "Number", _d(2 / max(roughness ** 4, 1e-6) - 2)),
            _p70("Metallic", "Number", _d(metallic)),
            _p70("Opacity", "Number", _d(opacity)),
            _p70("EmissiveColor", "Color", *(_d(c) for c in glow[:3])),
            _p70("EmissiveFactor", "Number", _d(1.0)),
            _p70("AlphaMode", "KString", _s(material.get("alphaMode") or "OPAQUE")),
        ]
        if material.get("alphaCutoff") is not None:
            props.append(_p70("AlphaCutoff", "Number", _d(material["alphaCutoff"])))
        if transmission > 0:
            props.append(_p70("Transmission", "Number", _d(transmission)))
        # The clear coat over the paint, where the file states one.  A car's
        # body is two surfaces and not one: a coloured base with a sharp clear
        # mirror over it, and read as the base alone it comes out as flat
        # plastic.  Written in the `Coat` spelling an FBX Physical Material
        # uses, which is where the reader beyond this looks for it, with the
        # roughness back to an exponent the way every other one here is.
        clearcoat = extensions.get("KHR_materials_clearcoat") or {}
        coat_factor = clearcoat.get("clearcoatFactor")
        coat = (min(max(float(coat_factor), 0.0), 1.0)
                if isinstance(coat_factor, (int, float)) else 0.0)
        if coat > 0:
            coat_rough_factor = clearcoat.get("clearcoatRoughnessFactor")
            coat_roughness = (min(max(float(coat_rough_factor), 0.0), 1.0)
                              if isinstance(coat_rough_factor, (int, float)) else 0.0)
            # With the index of refraction the coat is defined at beside it:
            # the extension states how much coat there is and fixes what it
            # reflects at the 4% of a clear lacquer, and the reading beyond
            # this multiplies the two.  Written without the second, a full
            # coat comes back a mirror.
            props.append(_p70("CoatColor", "Color", _d(coat), _d(coat), _d(coat)))
            props.append(_p70("CoatIor", "Number", _d(1.5)))
            props.append(_p70("CoatShininess", "Number",
                              _d(2 / max(coat_roughness ** 4, 1e-6) - 2)))
        name = material.get("name") or f"material{index}"
        build.objects.append(
            _node("Material", [_l(uid), _s(f"{name}\x00\x01Material"), _s("")], [
                _node("Version", [_i(102)]),
                _node("ShadingModel", [_s("phong")]),
                _node("Properties70", [], props),
            ])
        )
        # Every map the material wears, under the FBX property name for the
        # slot it fills — the base colour under the extension's own name for it
        # when the extension is what states the surface.  Only the base colour
        # is ever drawn; the rest are read so that nothing reading this tree
        # has to pretend the file had no normal map.
        wears = (
            ((gloss or {}).get("diffuseTexture") or pbr.get("baseColorTexture"), "DiffuseColor"),
            (material.get("normalTexture"), "NormalMap"),
            (material.get("occlusionTexture"), "AmbientOcclusion"),
            (material.get("emissiveTexture"), "EmissiveColor"),
            (pbr.get("metallicRoughnessTexture"), "MetallicRoughness"),
        )
        for map_entry, property_name in wears:
            _texture_for(json_doc, map_entry, build, buffers, uid, doc, property_name)
        # And whether those maps agree about where they sit.  glTF states a
        # placement per map, and what is drawn from a tree like this is one per
        # material: a surface has one set of coordinates, and a map and the
        # relief that goes with it have to land on the same texels.  Every
        # writer that states a placement states the same one across a
        # material's maps — it is the material's packing, not the map's — so
        # this is said rather than worked around.
        #
        # A map that states no placement states the identity, and is counted as
        # such rather than passed over: a base colour left where it was beside
        # a normal map scaled to a twentieth is exactly this disagreement, and
        # it is the worse way round of it — the base colour's placement is the
        # one drawn, so it is the relief that ends up tiled across the panel.
        # Only a map the material does not wear at all is left out.
        placements = {str(_uv_transform(entry)) for entry, _ in wears if entry}
        if len(placements) > 1:
            doc.warn(f"material {index} places its maps on their pictures "
                     "differently from one another — the placement its base "
                     "colour states is the one drawn")
    return uids


def _uv_transform(entry: dict) -> tuple[list[float], list[float]] | None:
    """
    How a map is placed on the surface, where the file moves it.

    ``KHR_texture_transform`` scales and shifts the coordinates a map is read
    at, and a file that uses it means its UVs to be read no other way: a
    Sketchfab car's body is one 2048 atlas its paint occupies a twentieth of,
    with UVs running 0 to 20 across and a scale of 0.05 to bring them back.
    Ignored, the atlas tiles twenty times over every panel and the car comes
    up in noise rather than in its livery.

    The two spaces differ in which way V runs, so the transform is restated in
    the one it will be read in rather than copied across: a coordinate flipped
    on the way in makes the same scale with the offset measured from the far
    edge.  A rotation has no such restatement — it would need a matrix where
    this carries two pairs of numbers — and is not carried.
    """
    stated = (entry.get("extensions") or {}).get("KHR_texture_transform")
    if not stated:
        return None
    # The extension's own defaults for anything it leaves out, so a
    # half-written transform moves the map rather than collapsing it into its
    # first texel.
    def at(values, index, fallback):
        try:
            return float(values[index])
        except (TypeError, ValueError, IndexError, KeyError):
            return fallback

    sx = at(stated.get("scale"), 0, 1.0)
    sy = at(stated.get("scale"), 1, 1.0)
    ox = at(stated.get("offset"), 0, 0.0)
    oy = at(stated.get("offset"), 1, 0.0)
    if (sx, sy, ox, oy) == (1.0, 1.0, 0.0, 0.0):
        return None
    return [sx, sy], [ox, 1.0 - oy - sy]


def _texture_for(json_doc: dict, entry: dict | None, build: _Builder,
                 buffers: Sequence[bytes | None], material_uid: int,
                 doc: Document, property_name: str = "DiffuseColor") -> None:
    """One glTF texture as the Texture and Video pair an FBX file holds."""
    if not entry:
        return
    textures = json_doc.get("textures") or []
    index = entry.get("index")
    if index is None or not 0 <= index < len(textures):
        doc.warn("a material names a texture that is not there")
        return
    images = json_doc.get("images") or []
    # A texture names its image directly, or through the extension that says
    # the image is a KTX2 rather than a PNG.
    texture = textures[index]
    source = texture.get("source")
    if source is None:
        source = ((texture.get("extensions") or {})
                  .get("KHR_texture_basisu") or {}).get("source")
    if source is None or not 0 <= source < len(images):
        return
    image = images[source]

    uri = image.get("uri") or ""
    # A URI escapes what it cannot hold — a space becomes %20, and so does every
    # byte of a name that is not ASCII — and the file on disk has no escapes in
    # it.  The record carries the name, so it carries the name.
    filename = "" if uri.startswith("data:") else urllib.parse.unquote(uri)
    name = image.get("name") or filename or f"image{source}"
    texture_uid = build.uid()
    video_uid = build.uid()
    # FBX counts 0 for repeat and 1 for clamp; glTF writes the GL enums.  A
    # sampler it leaves out repeats, which is glTF's own default, and mirrored
    # repeat has no FBX spelling so a file that had one comes back repeating.
    sampler_index = texture.get("sampler")
    samplers = json_doc.get("samplers") or []
    sampler = samplers[sampler_index] if isinstance(sampler_index, int) \
        and 0 <= sampler_index < len(samplers) else {}
    placed = [
        _p70("WrapModeU", "enum", _i(1 if sampler.get("wrapS") == 33071 else 0)),
        _p70("WrapModeV", "enum", _i(1 if sampler.get("wrapT") == 33071 else 0)),
    ]
    moved = _uv_transform(entry)
    if moved:
        scale, offset = moved
        placed.append(_p70("Scaling", "Vector", _d(scale[0]), _d(scale[1]), _d(1.0)))
        placed.append(_p70("Translation", "Vector",
                           _d(offset[0]), _d(offset[1]), _d(0.0)))
    # A rotation is said to be lost whether or not anything else moved.  A
    # transform that only turns the map round leaves the scale and the offset
    # at the identity, so it is carried as nothing at all — and a livery read
    # back lying on its side with the file saying nothing is worse than one
    # lying on its side with the file saying so.
    if ((entry.get("extensions") or {})
            .get("KHR_texture_transform", {}).get("rotation")):
        doc.warn("a texture is placed with a rotation, which this reader "
                 "does not turn round — its scale and offset are read")
    build.objects.append(
        _node("Texture", [_l(texture_uid), _s(f"{name}\x00\x01Texture"), _s("")], [
            _node("Type", [_s("TextureVideoClip")]),
            _node("Version", [_i(202)]),
            _node("FileName", [_s(filename)]),
            _node("RelativeFilename", [_s(filename)]),
            _node("Properties70", [], placed),
        ])
    )

    video_children = [
        _node("Type", [_s("Clip")]),
        _node("FileName", [_s(filename)]),
        _node("RelativeFilename", [_s(filename)]),
    ]
    _length, content = _image_bytes(json_doc, image, buffers)
    if content:
        # Carried as a raw property, the way an embedded texture arrives in an
        # FBX file. An image in a buffer that was not read is simply absent.
        video_children.append(_node("Content", [Property("R", content)]))
    build.objects.append(
        _node("Video", [_l(video_uid), _s(f"{name}\x00\x01Video"), _s("Clip")], video_children))
    build.connect("OP", texture_uid, material_uid, property_name)
    build.connect("OO", video_uid, texture_uid)


def _image_bytes(json_doc: dict, image: dict,
                 buffers: Sequence[bytes | None]) -> tuple[int, bytes | None]:
    """How big an image inside the file is, and its bytes when they were read."""
    if image.get("bufferView") is None:
        return 0, None
    views = json_doc.get("bufferViews") or []
    index = image["bufferView"]
    if not 0 <= index < len(views):
        return 0, None
    view = views[index]
    length = int(view.get("byteLength", 0))
    data = buffers[view.get("buffer", 0)] if view.get("buffer", 0) < len(buffers) else None
    if data is None:
        return length, None
    start = int(view.get("byteOffset", 0))
    return length, data[start:start + length]


#: Returned instead of a UID by a primitive whose geometry is compressed away.
COMPRESSED = object()


def _geometry(primitive: dict, name: str, accessors: _Accessors, build: _Builder,
              doc: Document, *, load_arrays: bool):
    """One primitive as a Geometry record; returns its UID.

    ``COMPRESSED`` comes back when the geometry is Draco's rather than the
    file's own, and ``None`` when there is nothing to read at all.
    """
    mode = primitive.get("mode", 4)
    if mode not in (1, 4):
        doc.warn(f"{name} uses drawing mode {mode}, which this reader does not "
                 "turn into polygons")
        return None
    # Draco replaces the vertex streams with its own compressed block, so the
    # accessors it leaves behind describe a mesh that is not there.
    if (primitive.get("extensions") or {}).get("KHR_draco_mesh_compression"):
        return COMPRESSED
    attributes = primitive.get("attributes") or {}
    position = attributes.get("POSITION")
    if position is None:
        return None
    vertex_count = accessors.count(position) // 3
    if not vertex_count:
        return None

    positions = accessors.read(position) if load_arrays else None
    index_accessor = primitive.get("indices")
    corners = accessors.count(index_accessor) if index_accessor is not None else vertex_count

    # A run, as FBX stores it: the last of each face's corners — or, for a
    # line list, the second point of each segment — is stored as its
    # complement, which is how a reader tells one run from the next without a
    # count beside it.
    run_length = 2 if mode == 1 else 3
    runs = None
    if load_arrays:
        indices = accessors.read(index_accessor) if index_accessor is not None \
            else list(range(vertex_count))
        runs = list(indices)
        for i in range(run_length - 1, len(runs), run_length):
            runs[i] = ~runs[i]

    if mode == 1:
        # LINES has no faces to shade, so there is nothing here beyond the
        # points themselves: no normals, no UVs, no material layer.
        uid = build.uid()
        build.objects.append(
            _node("Geometry", [_l(uid), _s(f"{name}\x00\x01Geometry"), _s("Line")], [
                _node("Vertices", [_array("d", positions, vertex_count * 3)]),
                _node("PointsIndex", [_array("i", runs, corners)]),
                _node("GeometryVersion", [_i(124)]),
            ]))
        return uid

    children = [
        _node("Vertices", [_array("d", positions, vertex_count * 3)]),
        _node("PolygonVertexIndex", [_array("i", runs, corners)]),
        _node("GeometryVersion", [_i(124)]),
    ]

    normal = attributes.get("NORMAL")
    if normal is not None and accessors.count(normal) == vertex_count * 3:
        children.append(_node("LayerElementNormal", [_i(0)], [
            _node("Version", [_i(101)]),
            _node("MappingInformationType", [_s("ByVertice")]),
            _node("ReferenceInformationType", [_s("Direct")]),
            _node("Normals", [_array("d", accessors.read(normal) if load_arrays else None,
                                     vertex_count * 3)]),
        ]))

    uv = attributes.get("TEXCOORD_0")
    if uv is not None and accessors.count(uv) == vertex_count * 2:
        values = None
        if load_arrays:
            read = accessors.read(uv) or []
            # glTF measures V downwards from the top; FBX upwards.
            values = [v if i % 2 == 0 else 1 - v for i, v in enumerate(read)]
        children.append(_node("LayerElementUV", [_i(0)], [
            _node("Version", [_i(101)]),
            _node("Name", [_s("map1")]),
            _node("MappingInformationType", [_s("ByVertice")]),
            _node("ReferenceInformationType", [_s("Direct")]),
            _node("UV", [_array("d", values, vertex_count * 2)]),
        ]))

    children.append(_node("LayerElementMaterial", [_i(0)], [
        _node("Version", [_i(101)]),
        _node("MappingInformationType", [_s("AllSame")]),
        _node("ReferenceInformationType", [_s("IndexToDirect")]),
        _node("Materials", [_array("i", [0] if load_arrays else None, 1)]),
    ]))
    children.append(_node("Layer", [_i(0)], [_node("Version", [_i(100)])]))

    uid = build.uid()
    build.objects.append(
        _node("Geometry", [_l(uid), _s(f"{name}\x00\x01Geometry"), _s("Mesh")], children))
    return uid


def parse_gltf(
    data: bytes,
    *,
    path: str | None = None,
    load_arrays: bool = False,
) -> Document:
    """Parse a glTF document or container into a Document."""
    doc = Document(root=Node(""), encoding="binary" if data[:4] == MAGIC else "ascii",
                   path=path, file_size=len(data))
    doc.format = "gltf"
    doc.version = None
    doc.version_source = None

    json_doc, binary, warnings = read_container(data)
    for warning in warnings:
        doc.warn(warning)
    asset = json_doc.get("asset") or {}
    if not str(asset.get("version", "")).startswith("2"):
        doc.warn(f"glTF version {asset.get('version')} — this reads 2.x")

    # Buffers: the container's own, a data: URI, or a file beside the document.
    buffers: list[bytes | None] = []
    external: list[str] = []
    for index, buffer in enumerate(json_doc.get("buffers") or []):
        uri = buffer.get("uri")
        if uri is None:
            buffers.append(binary)
            continue
        if not uri.startswith("data:"):
            external.append(uri)
        # Buffers are gathered whatever is asked for — a file that names one it
        # has not got is worth saying so about even in a listing — while what
        # costs real time, decoding the accessors, waits for load_arrays.
        buffers.append(_decode_uri(uri, path, doc))
        if buffers[-1] is None:
            doc.warn(f"buffer {index} could not be read, so its arrays are empty")

    accessors = _Accessors(json_doc, buffers, doc)
    build = _Builder()
    material_uids = _materials(json_doc, build, buffers, doc)

    # One Geometry per primitive, keyed by the mesh that owns it.
    mesh_parts: list[list[tuple[int, int | None, str]]] = []
    compressed = 0
    for mesh_index, mesh in enumerate(json_doc.get("meshes") or []):
        primitives = mesh.get("primitives") or []
        label = mesh.get("name") or f"mesh{mesh_index}"
        parts: list[tuple[int, int | None, str]] = []
        for at, primitive in enumerate(primitives):
            name = f"{label}/{at}" if len(primitives) > 1 else label
            uid = _geometry(primitive, name, accessors, build, doc, load_arrays=load_arrays)
            if uid is COMPRESSED:
                compressed += 1
            elif uid is not None:
                parts.append((uid, primitive.get("material"), name))
        mesh_parts.append(parts)

    if compressed:
        doc.warn(f"{compressed} mesh part(s) are compressed with Draco "
                 "(KHR_draco_mesh_compression), which this reader cannot "
                 "decompress — their geometry is not in the file in any other "
                 "form")
    basis = sum(1 for image in json_doc.get("images") or []
                if image.get("mimeType") == "image/ktx2")
    if basis:
        doc.warn(f"{basis} texture(s) are KTX2 / Basis Universal "
                 "(KHR_texture_basisu) — the viewer decodes those, this "
                 "report does not")

    # Nodes: the hierarchy, and where each mesh sits in it.
    nodes = json_doc.get("nodes") or []
    node_uids = [build.uid() for _ in nodes]
    for index, gltf_node in enumerate(nodes):
        uid = node_uids[index]
        translation, rotation, scale = _placement(gltf_node)
        parts = mesh_parts[gltf_node["mesh"]] if gltf_node.get("mesh") is not None \
            and gltf_node["mesh"] < len(mesh_parts) else []
        build.objects.append(
            _node("Model", [_l(uid), _s(f"{gltf_node.get('name') or f'node{index}'}"
                                        "\x00\x01Model"),
                            _s("Mesh" if parts else "Null")], [
                _node("Version", [_i(232)]),
                _node("Properties70", [], [
                    _p70("Lcl Translation", "Lcl Translation", *(_d(v) for v in translation)),
                    _p70("Lcl Rotation", "Lcl Rotation", *(_d(v) for v in rotation)),
                    _p70("Lcl Scaling", "Lcl Scaling", *(_d(v) for v in scale)),
                ]),
            ])
        )
        # A node with several primitives becomes one model per primitive, each
        # hanging off it, so every one keeps its own material.
        for geometry_uid, material, name in parts:
            owner = uid
            if len(parts) > 1:
                owner = build.uid()
                build.objects.append(
                    _node("Model", [_l(owner), _s(f"{name}\x00\x01Model"), _s("Mesh")], [
                        _node("Version", [_i(232)]),
                    ])
                )
                build.connect("OO", owner, uid)
            build.connect("OO", geometry_uid, owner)
            if material is not None and 0 <= material < len(material_uids):
                build.connect("OO", material_uids[material], owner)

    for index, gltf_node in enumerate(nodes):
        for child in gltf_node.get("children") or []:
            if 0 <= child < len(node_uids):
                build.connect("OO", node_uids[child], node_uids[index])
    scenes = json_doc.get("scenes") or []
    scene_index = json_doc.get("scene", 0)
    scene = scenes[scene_index] if 0 <= scene_index < len(scenes) else {}
    for root_node in scene.get("nodes") or []:
        if 0 <= root_node < len(node_uids):
            build.connect("OO", node_uids[root_node], 0)

    _assemble(doc, json_doc, build, asset)
    doc.extra.update({
        "generator": asset.get("generator", ""),
        "gltf_version": asset.get("version", ""),
        "copyright": asset.get("copyright", ""),
        "meshes": len(json_doc.get("meshes") or []),
        "primitives": sum(len(mesh.get("primitives") or [])
                          for mesh in json_doc.get("meshes") or []),
        "draco_primitives": compressed,
        "nodes": len(nodes),
        "materials": len(json_doc.get("materials") or []),
        "images": len(json_doc.get("images") or []),
        "buffers": len(json_doc.get("buffers") or []),
        "buffer_views": len(json_doc.get("bufferViews") or []),
        "accessors": len(json_doc.get("accessors") or []),
        "animations": len(json_doc.get("animations") or []),
        "skins": len(json_doc.get("skins") or []),
        "cameras": len(json_doc.get("cameras") or []),
        "extensions_used": list(json_doc.get("extensionsUsed") or []),
        "extensions_required": list(json_doc.get("extensionsRequired") or []),
        "external_buffers": external,
        "component_types": sorted({
            _COMPONENT_NAMES.get(a.get("componentType"), str(a.get("componentType")))
            for a in json_doc.get("accessors") or []
        }),
        "triangles": sum(
            (accessors.count(p.get("indices")) if p.get("indices") is not None
             else accessors.count((p.get("attributes") or {}).get("POSITION")) // 3) // 3
            for mesh in json_doc.get("meshes") or []
            for p in mesh.get("primitives") or []
        ),
    })
    if json_doc.get("extensionsRequired"):
        doc.warn("this file requires extensions: "
                 + ", ".join(json_doc["extensionsRequired"]))
    return doc


def _assemble(doc: Document, json_doc: dict, build: _Builder, asset: dict) -> None:
    generator = asset.get("generator") or "glTF 2.0"
    root = doc.root
    root.children.append(_node("FBXHeaderExtension", [], [
        _node("FBXVersion", [_i(7400)]),
        _node("Creator", [_s(generator)]),
    ]))
    root.children.append(_node("Creator", [_s(generator)]))
    root.children.append(_node("GlobalSettings", [], [
        _node("Version", [_i(1000)]),
        _node("Properties70", [], [
            # glTF is Y up, right handed, in metres.
            _node("P", [_s("UpAxis"), _s("int"), _s("Integer"), _s(""), _i(1)]),
            _node("P", [_s("UpAxisSign"), _s("int"), _s("Integer"), _s(""), _i(1)]),
            _node("P", [_s("FrontAxis"), _s("int"), _s("Integer"), _s(""), _i(2)]),
            _node("P", [_s("FrontAxisSign"), _s("int"), _s("Integer"), _s(""), _i(1)]),
            _node("P", [_s("CoordAxis"), _s("int"), _s("Integer"), _s(""), _i(0)]),
            _node("P", [_s("CoordAxisSign"), _s("int"), _s("Integer"), _s(""), _i(1)]),
            _node("P", [_s("UnitScaleFactor"), _s("double"), _s("Number"), _s(""), _d(100.0)]),
        ]),
    ]))

    counts: dict[str, int] = {}
    for entry in build.objects:
        counts[entry.name] = counts.get(entry.name, 0) + 1
    root.children.append(_node("Definitions", [], [
        _node("Version", [_i(100)]),
        _node("Count", [_i(len(build.objects))]),
        *[_node("ObjectType", [_s(name)], [_node("Count", [_i(count)])])
          for name, count in counts.items()],
    ]))
    root.children.append(_node("Objects", [], build.objects))
    root.children.append(_node("Connections", [], build.connections))
