"""Tests for `fbx_build_mesh`'s winding correction under a mirrored transform.

The 2018 BMW M8 GTE's body renders as a dark, textureless mirror of itself in
the web viewer — its clearcoat losing to a Fresnel term fed a normal read
from behind, the same defect `viewer.js`'s own header describes for "a
converted scan states its normals the other way round from its winding".
Here the cause is one step further back: `buildMesh` in `main.js` correctly
finds the body's nodes carry a negative-determinant (mirrored) transform and
asks `fbx_build_mesh` to reverse their winding — the ordinary, spec-correct
compensation for a mirror. But this file's mirrored meshes are themselves
wound *backwards* relative to their own stated normal, in local space,
before any transform — a RenderDoc rip's leftover from whatever left-handed
convention the source engine used, relying on the node's own mirror alone to
come out right. Asking to flip a mesh that is already wound that way flips
it a second time, and every triangle reads its own normal from behind.

`fbx_build_mesh` now samples a mesh's own local winding against its own
local normal before deciding whether the caller's requested flip actually
applies — see the comment beside `flip_winding` in `fbx.c`. These hold that
decision to a triangle worked out by hand, both ways round, so a change here
is caught by arithmetic rather than by a car.
"""

from __future__ import annotations

import ctypes

import pytest

PARAM_FIELDS = [
    "pos_off", "pos_count", "idx_off", "idx_count",
    "nrm_off", "nrm_count", "nrm_index_off", "nrm_index_count", "nrm_mapping", "nrm_reference",
    "uv_off", "uv_count", "uv_index_off", "uv_index_count", "uv_mapping", "uv_reference",
    "mat_off", "mat_count",
    "xform_off", "normal_xform_off", "flip_winding", "material_base",
    "smooth_off", "smooth_count",
]

MAP_BY_VERTEX = 2
REF_DIRECT = 0

#: A mirror across X: `diag(-1, 1, 1)`, column-major, no rotation or offset.
MIRROR_X = [
    -1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
    0.0, 0.0, 0.0, 1.0,
]
#: The same matrix's own inverse transpose — self-inverse for a diagonal
#: +-1 scale, so the normal transform is identical to the position one's
#: upper-left 3x3.
MIRROR_X_NORMAL = [-1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]

#: One triangle, A/B/C at the origin, +X and +Y — its winding in that order
#: states +Z by the right-hand rule.
TRIANGLE = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]
#: FBX's own polygon convention: the last corner of each face is stored as
#: its complement so a reader can tell a face's end without a count beside
#: it. One triangle, corners 0, 1, 2.
ONE_FACE = [0, 1, ~2]

#: A stated normal at every corner, agreeing with `TRIANGLE`'s own winding.
NORMAL_AGREES = [0.0, 0.0, 1.0] * 3
#: The same triangle, stated backwards — what this file's own mirrored
#: meshes carry, in local space, before any transform.
NORMAL_BACKWARDS = [0.0, 0.0, -1.0] * 3


class MeshOut(ctypes.Structure):
    _fields_ = [
        ("triangle_count", ctypes.c_uint32),
        ("positions_off", ctypes.c_uint32),
        ("normals_off", ctypes.c_uint32),
        ("material_off", ctypes.c_uint32),
        ("min", ctypes.c_float * 3),
        ("max", ctypes.c_float * 3),
        ("polygon_count", ctypes.c_uint32),
        ("degenerate_count", ctypes.c_uint32),
        ("uv_off", ctypes.c_uint32),
        ("has_uv", ctypes.c_uint32),
    ]


@pytest.fixture(scope="module")
def mesher(lib):
    """`fbx_build_mesh`, with the calls it and its inputs need typed."""
    lib.fbx_alloc.restype = ctypes.c_uint32
    lib.fbx_alloc.argtypes = [ctypes.c_uint32]
    lib.test_heap_base.restype = ctypes.c_void_p
    lib.fbx_build_mesh.restype = ctypes.c_uint32
    lib.fbx_build_mesh.argtypes = [ctypes.c_uint32]
    lib.fbx_heap_mark.restype = ctypes.c_uint32
    lib.fbx_heap_release.argtypes = [ctypes.c_uint32]
    return lib


def _upload(mesher, base, values, ctype):
    n = len(values)
    at = mesher.fbx_alloc(max(n * ctypes.sizeof(ctype), 1))
    if n:
        ctypes.memmove(base + at, (ctype * n)(*values), n * ctypes.sizeof(ctype))
    return at


def build_mesh(mesher, *, positions, indices, normals, transform, normal_transform,
                flip_winding):
    """Call `fbx_build_mesh` on one small mesh; hand back its triangles as
    `(positions, normals)`, each a flat list of 9 floats per triangle.

    *transform* and *normal_transform* may be `None` for the identity — a
    zero offset is how `fbx.c` itself spells "no placement", the same as an
    empty upload would be read as sixteen garbage floats instead.
    """
    base = ctypes.c_void_p(mesher.test_heap_base()).value
    mark = mesher.fbx_heap_mark()
    try:
        values = {
            "pos_off": _upload(mesher, base, positions, ctypes.c_double),
            "pos_count": len(positions),
            "idx_off": _upload(mesher, base, indices, ctypes.c_int32),
            "idx_count": len(indices),
            "nrm_off": _upload(mesher, base, normals, ctypes.c_double),
            "nrm_count": len(normals),
            "nrm_index_off": 0, "nrm_index_count": 0,
            "nrm_mapping": MAP_BY_VERTEX, "nrm_reference": REF_DIRECT,
            "uv_off": 0, "uv_count": 0, "uv_index_off": 0, "uv_index_count": 0,
            "uv_mapping": 0, "uv_reference": 0,
            "mat_off": 0, "mat_count": 0,
            "xform_off": _upload(mesher, base, transform, ctypes.c_double) if transform else 0,
            "normal_xform_off": (
                _upload(mesher, base, normal_transform, ctypes.c_double) if normal_transform else 0
            ),
            "flip_winding": 1 if flip_winding else 0,
            "material_base": 0,
            "smooth_off": 0, "smooth_count": 0,
        }
        block = (ctypes.c_uint32 * len(PARAM_FIELDS))(*(values[name] for name in PARAM_FIELDS))
        params_at = mesher.fbx_alloc(ctypes.sizeof(block))
        ctypes.memmove(base + params_at, block, ctypes.sizeof(block))

        result_off = mesher.fbx_build_mesh(params_at)
        out = ctypes.cast(base + result_off, ctypes.POINTER(MeshOut)).contents
        n = out.triangle_count
        pos = ctypes.cast(base + out.positions_off, ctypes.POINTER(ctypes.c_float))
        nrm = ctypes.cast(base + out.normals_off, ctypes.POINTER(ctypes.c_float))
        return [pos[i] for i in range(n * 9)], [nrm[i] for i in range(n * 9)]
    finally:
        mesher.fbx_heap_release(mark)


def winding_agrees_with_normal(positions, normals) -> bool:
    """Whether triangle 0's own winding, by the right-hand rule, points the
    same way as the normal its first corner carries."""
    ax, ay, az, bx, by, bz, cx, cy, cz = positions[:9]
    e1 = (bx - ax, by - ay, bz - az)
    e2 = (cx - ax, cy - ay, cz - az)
    face = (
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
    )
    nx, ny, nz = normals[:3]
    dot = face[0] * nx + face[1] * ny + face[2] * nz
    return dot > 0


def test_a_mirror_still_needs_its_winding_flipped_when_the_source_agrees_with_it(mesher):
    """The ordinary case, and what `flip_winding` was built for: a properly
    wound mesh under a mirrored node. Unchanged by this fix — it flips
    because it was asked to, and the source data does not disagree."""
    positions, normals = build_mesh(
        mesher, positions=TRIANGLE, indices=ONE_FACE, normals=NORMAL_AGREES,
        transform=MIRROR_X, normal_transform=MIRROR_X_NORMAL, flip_winding=True,
    )
    assert winding_agrees_with_normal(positions, normals)


def test_a_mirror_needs_no_flip_when_the_source_is_already_wound_backwards(mesher):
    """The BMW M8 GTE's actual case: the mesh's own local winding already
    disagrees with its own local normal, so the mirror transform alone
    puts it right. Asking to flip it too, as the node's negative
    determinant alone would suggest, must not flip it a second time."""
    positions, normals = build_mesh(
        mesher, positions=TRIANGLE, indices=ONE_FACE, normals=NORMAL_BACKWARDS,
        transform=MIRROR_X, normal_transform=MIRROR_X_NORMAL, flip_winding=True,
    )
    assert winding_agrees_with_normal(positions, normals)


def test_an_unmirrored_backwards_mesh_is_left_exactly_as_asked(mesher):
    """No flip was requested — an unmirrored node's negative determinant
    check never asks for one — so a backwards-wound mesh stays backwards.
    Correcting that is a different, broader claim this fix deliberately
    does not make: only a flip already in flight gets re-examined."""
    positions, normals = build_mesh(
        mesher, positions=TRIANGLE, indices=ONE_FACE, normals=NORMAL_BACKWARDS,
        transform=None, normal_transform=None, flip_winding=False,
    )
    assert not winding_agrees_with_normal(positions, normals)
