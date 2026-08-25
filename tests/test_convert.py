"""Tests for the command-line car converter.

The converter is split down the middle: this half reads the car, lists its
skins and settles which one, and ``tools/kn5_to_gltf.js`` drives the exporter in
the page.  Most of what can go wrong is on this side and needs no browser — a
car folder with no model in it, a skin named that is not there, an answer typed
at the prompt — so most of these run without one.

The last one does not.  It converts a two-skin car end to end and reads the
glTF back, because everything above it is a claim about what would be exported
and only that one is evidence.
"""

from __future__ import annotations

import json
import os
import shutil
import struct
import subprocess
import sys
from pathlib import Path

import pytest

import fbxbuild as fb
from fbxtool import convert

ROOT = Path(__file__).resolve().parent.parent
NL = chr(10)

needs_clang = pytest.mark.skipif(shutil.which("clang") is None,
                                 reason="clang is required")
needs_node = pytest.mark.skipif(shutil.which("node") is None,
                                reason="node is required")

IDENTITY = (1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0,
            0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0)


def _car(folder: Path, skins: dict[str, bytes] | None = None) -> Path:
    """A car of one cube wearing one texture, with however many skins."""
    folder.mkdir(parents=True, exist_ok=True)
    white = fb.dds_bgra(4, 4, bytes([255, 255, 255, 255]) * 16)
    material = fb.kn5_material("carpaint", "ksPerPixelMultiMap",
                               properties=fb.kn5_property("fresnelC", 0.05),
                               property_count=1,
                               slots=(("txDiffuse", 0, "paint.dds"),))
    vertices, indices = fb.kn5_cube(1.0)
    (folder / "car.kn5").write_bytes(fb.build_kn5(
        6, textures=[("paint.dds", white)], materials=[material],
        tree=fb.kn5_dummy("car", IDENTITY,
                          fb.kn5_mesh("body", vertices, indices), 1)))
    # A lower detail level and the collision shape, which every car ships and
    # neither of which is the car.
    (folder / "car_lod_d.kn5").write_bytes(fb.build_kn5(
        6, textures=[], materials=[material],
        tree=fb.kn5_dummy("car", IDENTITY, b"", 0)))
    for name, meta in (skins or {}).items():
        skin = folder / "skins" / name
        skin.mkdir(parents=True)
        (skin / "paint.dds").write_bytes(white)
        (skin / "cm_skin.json").write_bytes(meta)
        # The pictures a skin carries that no model names, which is most of a
        # real one: a driver's suit, a helmet, a preview.
        (skin / "preview.jpg").write_bytes(b"not really a jpeg")
        (skin / "2016_Suit_DIFF.dds").write_bytes(white)
    return folder / "car.kn5"


def test_the_model_is_found_among_everything_else_a_car_ships(tmp_path):
    """A car ships its model beside its own lower detail levels and its
    collision shape, all of them `.kn5`.  Which is which is the page's question
    and it answers it by what each one holds, so all are offered and the
    largest is only what the listing leads with."""
    _car(tmp_path / "car")

    found = convert.car_models(str(tmp_path / "car"))

    assert found[0] == "car.kn5"
    assert set(found) == {"car.kn5", "car_lod_d.kn5"}
    assert convert.car_models(str(tmp_path / "nothing here")) == []


def test_the_skins_listed_are_the_ones_the_report_names(tmp_path):
    """Read through the car rather than by listing the folder: a skin is worth
    offering for the textures the *model* names, and a folder of pictures for
    another car is not a skin of this one."""
    _car(tmp_path / "car", {
        "Rosso": b'{"carPaint": {"color": "#FFDD2010"}}',
        "Nero": b'{"carPaint": {"color": "#FF101010"}}',
    })
    # And one that brings nothing this model has ever heard of.
    stranger = tmp_path / "car" / "skins" / "Someone Else's"
    stranger.mkdir(parents=True)
    (stranger / "another_car.dds").write_bytes(fb.dds_bgra(4, 4, bytes(64)))

    named = [skin["name"] for skin in convert.skins_of(str(tmp_path / "car"))]

    assert sorted(named) == ["Nero", "Rosso"]


def test_a_folder_is_staged_down_to_what_is_worth_reading(tmp_path):
    """The page reads at most 512 files out of a drop and a real car folder is
    often more — a BMW Z3's is 636 — so the skins at the end of the alphabet
    are dropped before anything sees them.  For a converter being *asked* for
    one of those skins that is not an acceptable way to be wrong."""
    car = tmp_path / "car"
    _car(car, {"Rosso": b'{"carPaint": {"color": "#FFDD2010"}}',
               "Nero": b'{"carPaint": {"color": "#FF101010"}}'})
    (car / "sfx").mkdir()
    (car / "sfx" / "engine.bank").write_bytes(b"a hundred megabytes of noise")
    (car / "extension").mkdir()
    (car / "extension" / "ext_config.ini").write_text(
        "CarPaintMaterial = carpaint" + NL, encoding="utf-8")

    into = tmp_path / "staged"
    convert.stage(str(car), str(into), "Rosso")
    staged = {str(p.relative_to(into)).replace(chr(92), "/")
              for p in into.rglob("*") if p.is_file()}

    assert "car.kn5" in staged
    assert "extension/ext_config.ini" in staged
    # The chosen skin, whole.
    assert "skins/Rosso/paint.dds" in staged
    assert "skins/Rosso/preview.jpg" in staged
    # And every other skin's settings but none of its pictures: those two files
    # are what a car's paint material is settled across when it names one
    # nowhere, and leaving them out would change the colour of the answer.
    assert "skins/Nero/cm_skin.json" in staged
    assert "skins/Nero/paint.dds" not in staged
    # Nothing that cannot reach a glTF.
    assert not any(name.startswith("sfx/") for name in staged)


def test_staging_a_car_costs_nothing_to_copy(tmp_path):
    """A model is two hundred megabytes and the staging is per conversion, so
    it is linked where the file system allows it."""
    car = tmp_path / "car"
    _car(car)
    into = tmp_path / "staged"
    convert.stage(str(car), str(into), None)

    source = car / "car.kn5"
    staged = into / "car.kn5"
    assert staged.read_bytes() == source.read_bytes()
    if hasattr(os, "link"):  # pragma: no branch - every platform here has it
        assert staged.stat().st_size == source.stat().st_size


# ------------------------------------------------------- being asked

def _answer(monkeypatch, *said: str) -> None:
    replies = list(said)
    monkeypatch.setattr(sys.stdin, "isatty", lambda: True, raising=False)
    monkeypatch.setattr("builtins.input", lambda _prompt="": replies.pop(0))


SKINS = [{"name": "Rosso Corsa", "replaces": 4, "paints": []},
         {"name": "Nero Daytona", "replaces": 3, "paints": []}]


def test_a_skin_is_asked_for_by_number(monkeypatch, capsys):
    _answer(monkeypatch, "2")
    assert convert._ask(SKINS) == "Nero Daytona"
    shown = capsys.readouterr().out
    assert "Rosso Corsa" in shown and "Nero Daytona" in shown


def test_or_by_name_however_it_is_capitalised(monkeypatch):
    _answer(monkeypatch, "rosso corsa")
    assert convert._ask(SKINS) == "Rosso Corsa"


def test_nothing_typed_takes_the_first(monkeypatch):
    """Which is what a list with a default in the prompt promises."""
    _answer(monkeypatch, "")
    assert convert._ask(SKINS) == "Rosso Corsa"


def test_nought_is_the_car_as_the_file_has_it(monkeypatch):
    _answer(monkeypatch, "0")
    assert convert._ask(SKINS) is None


def test_an_answer_that_is_not_one_of_them_is_asked_again(monkeypatch, capsys):
    """Rather than taken as the default, which would convert the wrong car and
    say it had done what was asked."""
    _answer(monkeypatch, "17", "Verde", "2")
    assert convert._ask(SKINS) == "Nero Daytona"
    assert capsys.readouterr().out.count("Not one of those") == 2


def test_with_nobody_there_to_ask_the_skins_are_listed_and_it_stops(monkeypatch, capsys):
    """A converter that blocks on a prompt in a script is a converter that
    hangs, and the list is still the useful half of the answer."""
    monkeypatch.setattr(sys.stdin, "isatty", lambda: False, raising=False)

    with pytest.raises(SystemExit) as stopped:
        convert._ask(SKINS)

    assert stopped.value.code == 2
    shown = capsys.readouterr()
    assert "Rosso Corsa" in shown.out
    assert "--skin" in shown.err


# ------------------------------------------------------- the command itself

def test_listing_the_skins_and_stopping(tmp_path, capsys):
    _car(tmp_path / "car", {"Rosso": b'{"carPaint": {"color": "#FFDD2010"}}'})

    assert convert.main([str(tmp_path / "car"), "--list"]) == 0

    assert "Rosso" in capsys.readouterr().out


def test_a_folder_with_no_car_in_it_says_so(tmp_path, capsys):
    (tmp_path / "empty").mkdir()

    assert convert.main([str(tmp_path / "empty")]) == 2

    assert ".kn5" in capsys.readouterr().err


def test_a_skin_this_car_has_not_got_is_refused_with_the_ones_it_has(tmp_path, capsys):
    """Named rather than guessed at: a converter that quietly wrote the car
    unpainted would look exactly like one that had done as it was told."""
    _car(tmp_path / "car", {"Rosso": b'{"carPaint": {"color": "#FFDD2010"}}'})

    assert convert.main([str(tmp_path / "car"), "--skin", "Verde"]) == 2

    said = capsys.readouterr().err
    assert "no skin called Verde" in said and "Rosso" in said


def test_a_page_that_was_never_built_is_said_rather_than_run(tmp_path, capsys):
    _car(tmp_path / "car")

    code = convert.main([str(tmp_path / "car"), "--no-skin",
                         "--page", str(tmp_path / "nothing.html")])

    assert code == 2
    assert "web/build.py" in capsys.readouterr().err


# --------------------------------------------------- and out the other side

def _glb_json(path: Path) -> dict:
    data = path.read_bytes()
    assert data[:4] == b"glTF", f"{path} is not a .glb"
    length, kind = struct.unpack_from("<II", data, 12)
    assert kind == 0x4E4F534A
    return json.loads(data[20:20 + length])


@needs_clang
@needs_node
def test_a_car_is_converted_wearing_the_skin_it_was_asked_for(built, tmp_path):
    """The whole of it, end to end, twice.

    Everything above this is a claim about what would be written.  This is the
    one that opens what was written and reads the colour off it — and it is two
    skins rather than one because a converter that ignores the skin and writes
    the car unpainted passes every check that only ever asks for one.
    """
    try:
        probe = subprocess.run(["node", "-e", "require('playwright')"],
                               capture_output=True, env=convert._node_env())
        if probe.returncode != 0:
            pytest.skip("playwright is not installed for node")
    except OSError:  # pragma: no cover
        pytest.skip("node is unavailable")

    car = tmp_path / "car"
    _car(car, {"Rosso": b'{"carPaint": {"color": "#FFDD2010"}}',
               "Nero": b'{"carPaint": {"color": "#FF101010"}}'})
    (car / "extension").mkdir()
    (car / "extension" / "ext_config.ini").write_text(
        "CarPaintMaterial = carpaint" + NL, encoding="utf-8")

    written = {}
    for skin in ("Rosso", "Nero"):
        out = tmp_path / skin
        code = convert.main([str(car), "--skin", skin, "-o", str(out), "--quiet"])
        assert code == 0, f"{skin} would not convert"
        made = sorted(out.glob("*.glb"))
        assert len(made) == 1, f"{skin} wrote {made}"
        written[skin] = _glb_json(made[0])

    def paint(doc):
        found = [m for m in doc["materials"] if m["name"].lower() == "carpaint"]
        assert found, [m["name"] for m in doc["materials"]]
        return found[0]["pbrMetallicRoughness"]["baseColorFactor"]

    red, black = paint(written["Rosso"]), paint(written["Nero"])
    # The skin reached the file: red is red and black is not, and the two are
    # not the same white the model wears with neither of them on.
    assert red[0] > red[1] * 4 and red[0] > red[2] * 4, red
    assert max(black[:3]) < red[0], (black, red)
    assert red[:3] != black[:3]
    # And it is a whole model, not an empty scene that happens to parse.
    assert written["Rosso"]["meshes"] and written["Rosso"]["accessors"]


@needs_clang
@needs_node
def test_the_shaders_switch_reaches_the_file_that_is_written(built, tmp_path):
    """`--shaders` writes the game's own reading of a material rather than the
    PBR one derived from it.  What tells them apart in every case is the note
    in `extras`; the core moves only on the materials the reader inferred a
    metalness for, since a dielectric reads the same either way."""
    try:
        probe = subprocess.run(["node", "-e", "require('playwright')"],
                               capture_output=True, env=convert._node_env())
        if probe.returncode != 0:
            pytest.skip("playwright is not installed for node")
    except OSError:  # pragma: no cover
        pytest.skip("node is unavailable")

    car = tmp_path / "car"
    _car(car)

    for flag, expected in (([], "pbr"), (["--shaders"], "ac")):
        out = tmp_path / (expected)
        assert convert.main([str(car), "--no-skin", "-o", str(out),
                             "--quiet", *flag]) == 0
        doc = _glb_json(sorted(out.glob("*.glb"))[0])
        stated = doc["materials"][0].get("extras", {})
        assert stated.get("shaderModel") == expected, stated
        # Either way the game's own numbers travel, which is the point of the
        # switch being a reading rather than a loss.
        assert "fresnelC" in (stated.get("stated") or {}), stated


@needs_clang
@needs_node
def test_a_gltf_arrives_as_two_files_side_by_side(built, tmp_path):
    """The page hands a `.gltf` over as one archive, because a browser
    downloads one thing at a time. On a command line the pair is what was asked
    for, and the JSON names the buffer beside it."""
    try:
        probe = subprocess.run(["node", "-e", "require('playwright')"],
                               capture_output=True, env=convert._node_env())
        if probe.returncode != 0:
            pytest.skip("playwright is not installed for node")
    except OSError:  # pragma: no cover
        pytest.skip("node is unavailable")

    car = tmp_path / "car"
    _car(car)
    out = tmp_path / "pair"

    assert convert.main([str(car), "--no-skin", "--format", "gltf",
                         "-o", str(out), "--quiet"]) == 0

    names = sorted(p.name for p in out.iterdir())
    assert names == ["car.bin", "car.gltf"], names
    doc = json.loads((out / "car.gltf").read_text(encoding="utf-8"))
    assert doc["buffers"][0]["uri"] == "car.bin"
    assert doc["buffers"][0]["byteLength"] == (out / "car.bin").stat().st_size
