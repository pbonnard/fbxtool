"""Turn an Assetto Corsa car folder into a glTF, one skin at a time.

    kn5togltf car/                      # list the skins, ask which one
    kn5togltf car/ --skin Rosso -o out/
    kn5togltf car/ --no-skin --shaders --format gltf

A car is a folder rather than a file: the ``.kn5`` holds it unpainted, and
everything under ``skins/<name>/`` replaces the textures of that name for as
long as that skin is chosen.  So converting one means answering which skin, and
a converter that never asks writes the car nobody drives.

The work is split down the middle, and along the seam the project already has.

This half reads the car — with the same reader ``fbxinfo`` uses, so the skins it
lists are the skins the report names — and settles everything that is a
question: which model in the folder, which skin, where the answer goes.

The other half is ``tools/kn5_to_gltf.js``, which drives the exporter in
``web/app/gltf.js`` through a headless Chromium.  There is only one exporter and
this is not a second one: it needs a canvas to decode a DDS and to bake a tiled
grain into the picture it multiplies, it is held to its output by
``web/test/gltf.js``, and what this command writes is therefore the same file
the viewer's Export button writes, by construction rather than by agreement.

Which is why a folder is staged rather than handed over whole.  The page reads
at most 512 files from a drop — a real car folder is often more than that, and a
BMW Z3's is 636 — so the skins at the end of the alphabet are dropped before
anything sees them, which for a converter being *asked* for one of those skins
is not an acceptable way to be wrong.  What is staged is the model, everything
the car's config says about itself, the chosen skin whole, and every other
skin's two settings files: those are what a car's paint material is settled
across when it names one nowhere, and leaving them out would change the colour
of the answer.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from typing import Sequence

from . import kn5
from .model import ParseError

__all__ = ["main", "car_models", "skins_of", "stage"]

#: What the page reads out of a folder before it stops, which is what the
#: staging is sized against.  Kept here as the number it is rather than shared:
#: the two live in different languages and the page's own limit is its business.
DROP_LIMIT = 512

#: Files beside the car worth staging with it, when they sit at the top level.
_COMPANIONS = (".png", ".jpg", ".jpeg", ".dds", ".ini", ".json", ".knh")

#: The two files a skin states itself in, both tiny.
_SKIN_SETTINGS = ("ext_config.ini", "cm_skin.json")


def car_models(folder: str) -> list[str]:
    """The ``.kn5`` files at the top of a car folder, largest first.

    A car ships its model beside its own lower detail levels and its collision
    shape.  Which of them is the car is the page's question and it already
    answers it by what each one holds, so all of them are staged and the order
    here is only what the listing shows.
    """
    try:
        entries = os.listdir(folder)
    except OSError:
        return []
    found = [name for name in entries if name.lower().endswith(".kn5")]
    return sorted(found, key=lambda n: -os.path.getsize(os.path.join(folder, n)))


def skins_of(folder: str) -> list[dict]:
    """Every skin beside the car, and how much of it each one paints.

    Read through the car itself rather than by listing the folder, because a
    skin is worth offering for the textures the *model* names and a folder of
    pictures for another car is not a skin of this one.  That is the reading
    ``fbxinfo`` prints, so the two agree by using the same one.
    """
    models = car_models(folder)
    if not models:
        return []
    for name in models:
        path = os.path.join(folder, name)
        try:
            with open(path, "rb") as handle:
                doc = kn5.parse_kn5(handle.read(), path=path)
        except (OSError, ParseError):
            continue
        skins = [skin for skin in (doc.extra.get("skins") or []) if skin["replaces"]]
        if skins:
            return skins
    return []


def _node_env() -> dict:
    """The environment node needs to find playwright where npm put it.

    Installed globally — which is how a machine that already runs this
    project's browser harnesses has it — playwright sits somewhere node does
    not look unless ``NODE_PATH`` says so.  npm is asked where that is, by the
    path ``shutil.which`` gives rather than by name: on Windows it is
    ``npm.cmd``, which ``CreateProcess`` will not run when asked for ``npm``.

    An environment that already names ``NODE_PATH`` is left alone, and so is a
    machine with no npm — a local install works without any of this.
    """
    env = dict(os.environ)
    if env.get("NODE_PATH"):
        return env
    npm = shutil.which("npm")
    if npm is None:
        return env
    try:
        found = subprocess.run([npm, "root", "-g"], capture_output=True,
                               timeout=60).stdout.decode("utf-8", "replace").strip()
    except (OSError, subprocess.SubprocessError):
        return env
    if found:
        env["NODE_PATH"] = found
    return env


def _link(source: str, target: str) -> None:
    """Put a file where the staging wants it, without copying 200 MB of car."""
    os.makedirs(os.path.dirname(target), exist_ok=True)
    try:
        os.link(source, target)
    except OSError:
        shutil.copy2(source, target)


def stage(folder: str, into: str, skin: str | None) -> int:
    """Lay out the part of a car folder that is worth reading, and count it.

    Everything here is what the page would have read anyway; what it leaves out
    is the sound, the previews, the driver position and the other skins'
    pictures, none of which reach a glTF.
    """
    kept = 0
    for name in os.listdir(folder):
        source = os.path.join(folder, name)
        if not os.path.isfile(source):
            continue
        if name.lower().endswith(".kn5") or name.lower().endswith(_COMPANIONS):
            _link(source, os.path.join(into, name))
            kept += 1

    # What the car says about its own materials — which one is the paint, what
    # colour each lamp lens is — which is read from the whole folder.
    extension = os.path.join(folder, "extension")
    if os.path.isdir(extension):
        for root, _, files in os.walk(extension):
            for name in files:
                source = os.path.join(root, name)
                target = os.path.join(into, "extension",
                                      os.path.relpath(source, extension))
                _link(source, target)
                kept += 1

    skins = os.path.join(folder, "skins")
    if os.path.isdir(skins):
        for name in sorted(os.listdir(skins)):
            inside = os.path.join(skins, name)
            if not os.path.isdir(inside):
                continue
            whole = skin is not None and name == skin
            for entry in sorted(os.listdir(inside)):
                source = os.path.join(inside, entry)
                if not os.path.isfile(source):
                    continue
                # Every skin's two settings files, because what a car calls its
                # paint is settled across the whole folder when it names one
                # nowhere: an Audi S8 has thirteen skins, five of them naming a
                # material it has not got, and the other eight are what answer
                # those five.  Only the chosen skin's pictures.
                if not whole and entry.lower() not in _SKIN_SETTINGS:
                    continue
                _link(source, os.path.join(into, "skins", name, entry))
                kept += 1
    return kept


def _ask(skins: Sequence[dict]) -> str | None:
    """Show what the folder brought and take an answer, or give up saying so."""
    print("This car has " + str(len(skins)) + " skin(s):" + chr(10))
    width = max(len(skin["name"]) for skin in skins)
    for index, skin in enumerate(skins, 1):
        paints = ", ".join(f"{p['material']} {p['colour']}"
                           for p in (skin.get("paints") or []))
        print(f"  {index:2d}. {skin['name']:<{width}}  "
              f"{skin['replaces']:>3} texture(s)"
              + (f" · {paints}" if paints else ""))
    print(f"  {0:2d}. " + "(none)".ljust(width) + " " * 6 + "the car as the file has it")
    print()
    if not sys.stdin.isatty():
        print("Nothing to ask: say --skin NAME or --no-skin.", file=sys.stderr)
        raise SystemExit(2)
    while True:
        try:
            said = input("Which one? [1] ").strip()
        except EOFError:
            raise SystemExit(2)
        if not said:
            said = "1"
        if said.isdigit():
            number = int(said)
            if number == 0:
                return None
            if 1 <= number <= len(skins):
                return skins[number - 1]["name"]
        else:
            for skin in skins:
                if skin["name"].lower() == said.lower():
                    return skin["name"]
        print("Not one of those. Say a number, or a name, or nothing for the first.")


def _unpack(archive: str, into: str) -> list[str]:
    """A `.gltf` leaves the page as one archive, because a browser downloads one
    thing at a time.  On a command line two files beside each other are what was
    asked for, so the pair is put back."""
    written = []
    with zipfile.ZipFile(archive) as zf:
        for name in zf.namelist():
            target = os.path.join(into, os.path.basename(name))
            with zf.open(name) as source, open(target, "wb") as handle:
                shutil.copyfileobj(source, handle)
            written.append(target)
    os.remove(archive)
    return written


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="kn5togltf",
        description="Convert an Assetto Corsa car folder to glTF, one skin at a time.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""examples:
  kn5togltf car/                        list the skins and ask which one
  kn5togltf car/ --list                 list them and stop
  kn5togltf car/ --skin Rosso -o out/   write out/<model>.glb wearing Rosso
  kn5togltf car/ --no-skin              the car as the file has it, unpainted
  kn5togltf car/ --shaders              write the game's own material model
  kn5togltf car/ --format gltf          a .gltf and its .bin, side by side
""")
    parser.add_argument("folder", metavar="FOLDER",
                        help="a car folder: a .kn5 with skins/ beside it")
    parser.add_argument("-o", "--out", default=".", metavar="DIR",
                        help="where to write it (default: the current folder)")
    skin = parser.add_mutually_exclusive_group()
    skin.add_argument("--skin", metavar="NAME",
                      help="which skin to wear; without it, the skins are "
                           "listed and one is asked for")
    skin.add_argument("--no-skin", action="store_true",
                      help="wear none — the car as the file has it")
    parser.add_argument("--shaders", action="store_true",
                        help="write the game's own material model rather than "
                             "the PBR reading derived from it; the game's own "
                             "numbers travel in extras either way")
    parser.add_argument("--format", choices=("glb", "gltf"), default="glb",
                        help="one self-contained file, or a .gltf beside its "
                             ".bin (default: glb)")
    parser.add_argument("--list", action="store_true",
                        help="list the skins and stop")
    parser.add_argument("--page", metavar="FILE",
                        help="the built viewer to run the exporter in "
                             "(default: web/dist/fbxview.html beside this)")
    parser.add_argument("--node", default="node", metavar="EXE",
                        help="the node to run it with (default: node)")
    parser.add_argument("--keep-staged", action="store_true",
                        help="leave the staged folder behind, and say where")
    parser.add_argument("--quiet", action="store_true",
                        help="say nothing but what went wrong")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    folder = os.path.abspath(args.folder)
    if not os.path.isdir(folder):
        print(f"{args.folder} is not a folder", file=sys.stderr)
        return 2

    models = car_models(folder)
    if not models:
        print(f"no .kn5 in {args.folder} — this converts a car folder, not a file",
              file=sys.stderr)
        return 2

    skins = skins_of(folder)
    if args.list:
        if not skins:
            print("No skins beside this car.")
            return 0
        for skin in skins:
            print(f"{skin['name']}\t{skin['replaces']} texture(s)")
        return 0

    if args.no_skin:
        chosen = None
    elif args.skin:
        found = [s for s in skins if s["name"].lower() == args.skin.lower()]
        if not found:
            print(f"this car has no skin called {args.skin}" + chr(10)
                  + "it has: " + (", ".join(s["name"] for s in skins) or "none"),
                  file=sys.stderr)
            return 2
        chosen = found[0]["name"]
    elif not skins:
        chosen = None
    else:
        chosen = _ask(skins)

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    page = args.page or os.path.join(here, "web", "dist", "fbxview.html")
    if not os.path.exists(page):
        print(f"{page} is missing — run: python3 web/build.py", file=sys.stderr)
        return 2
    bridge = os.path.join(here, "tools", "kn5_to_gltf.js")
    if not os.path.exists(bridge):
        print(f"{bridge} is missing", file=sys.stderr)
        return 2

    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)

    staged = tempfile.mkdtemp(prefix="kn5togltf-")
    try:
        kept = stage(folder, staged, chosen)
        if not args.quiet:
            print(f"Reading {kept} file(s) of {os.path.basename(folder)}"
                  + (f", wearing {chosen}" if chosen else ", unpainted") + "…")
        if kept > DROP_LIMIT:
            print(f"warning: {kept} files staged, and the page reads {DROP_LIMIT} "
                  "— some will be left out", file=sys.stderr)
        command = [args.node, bridge, "--folder", staged, "--out", out,
                   "--format", args.format, "--page", page]
        if chosen:
            command += ["--skin", chosen]
        if args.shaders:
            command.append("--shaders")
        try:
            done = subprocess.run(command, capture_output=True, env=_node_env())
        except OSError as error:
            print(f"could not run {args.node}: {error}" + chr(10)
                  + "the exporter runs in a headless Chromium, which needs node "
                  + "and playwright", file=sys.stderr)
            return 2
        if done.returncode != 0:
            sys.stderr.write(done.stderr.decode("utf-8", "replace"))
            return 1
        try:
            said = json.loads(done.stdout.decode("utf-8", "replace"))
        except ValueError:
            sys.stderr.write(done.stdout.decode("utf-8", "replace"))
            return 1
    finally:
        if args.keep_staged:
            print(f"staged in {staged}")
        else:
            shutil.rmtree(staged, ignore_errors=True)

    files = list(said.get("files") or [])
    if args.format == "gltf" and len(files) == 1 and files[0].endswith(".zip"):
        files = _unpack(files[0], out)
    if not files:
        print("nothing was written", file=sys.stderr)
        return 1

    if args.shaders and not (said.get("shaders") or {}).get("available"):
        print("note: --shaders was asked for and this model states none, so the "
              "reading is the derived one", file=sys.stderr)

    if not args.quiet:
        stats = said.get("stats") or {}
        for name in files:
            size = os.path.getsize(name)
            print(f"{name}  {size:,} bytes")
        detail = []
        if said.get("model"):
            detail.append(str(said["model"]))
        if stats.get("triangles"):
            detail.append(f"{stats['triangles']:,} triangles")
        if said.get("parts"):
            detail.append(f"{said['parts']} parts")
        detail.append(f"{said['skin']} skin" if said.get("skin") else "no skin")
        detail.append("the game's own materials" if (said.get("shaders") or {}).get("on")
                      else "materials derived as PBR")
        print(" · ".join(detail))
        for warning in said.get("warnings") or []:
            print(f"  ! {warning}", file=sys.stderr)
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
