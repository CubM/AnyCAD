"""Look up build123d usage from the installed CAD runtime and local text-to-CAD docs."""

import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess

from build_model import run_cad


RECIPES = {
    "extrude": (
        ("extrude", "RectangleRounded", "Wire.make_polygon"),
        "rounded = bd.extrude(bd.RectangleRounded(width, depth, corner_radius), amount=height)\n"
        "pocket = bd.Pos(0, 0, floor_z) * rounded\n"
        "wire = bd.Wire.make_polygon([(x0, y, z) for y, z in yz_points], close=True)\n"
        "prism = bd.extrude(bd.Face(wire), amount=length, dir=(1, 0, 0))",
    ),
    "loft": (
        ("loft", "Circle", "Pos"),
        "lower = bd.Circle(base_radius)\n"
        "upper = bd.Pos(0, 0, height) * bd.Circle(top_radius)\n"
        "body = bd.loft([lower, upper])",
    ),
    "revolve": (
        ("revolve", "Plane"),
        "with bd.BuildSketch(bd.Plane.XZ) as profile:\n"
        "    with bd.Locations((radius / 2, height / 2)):\n"
        "        bd.Rectangle(radius, height)\n"
        "body = bd.revolve(profile.sketch, axis=bd.Axis.Z, revolution_arc=360)",
    ),
    "sweep": (
        ("sweep", "Edge.make_line", "Circle"),
        "path = bd.Edge.make_line((0, 0, 0), (0, 0, height))\n"
        "body = bd.sweep(sections=bd.Circle(radius), path=path)",
    ),
    "helix": (
        ("Helix",),
        "path = bd.Helix(pitch=pitch, height=height, radius=radius)",
    ),
    "fillet": (
        ("fillet", "ShapeList.filter_by"),
        "result = bd.fillet(body.edges().filter_by(bd.Axis.Z), radius)",
    ),
    "chamfer": (
        ("chamfer", "ShapeList.group_by"),
        "bottom_edges = body.edges().group_by(bd.Axis.Z)[0]\n"
        "result = bd.chamfer(bottom_edges, length=chamfer_size)",
    ),
    "box": (
        ("Box", "Pos"),
        "body = bd.Pos(cx, cy, (z0 + z1) / 2) * bd.Box(width, depth, z1 - z0)",
    ),
    "cylinder": (
        ("Cylinder", "Rot"),
        "z_cutter = bd.Pos(cx, cy, (z0 + z1) / 2) * bd.Cylinder(radius, z1 - z0)\n"
        "y_cutter = bd.Pos(cx, (y0 + y1) / 2, cz) * bd.Rot(90, 0, 0) * bd.Cylinder(radius, y1 - y0)\n"
        "x_cutter = bd.Pos((x0 + x1) / 2, cy, cz) * bd.Rot(0, 90, 0) * bd.Cylinder(radius, x1 - x0)",
    ),
    "slot": (
        ("SlotOverall", "extrude"),
        "profile = bd.SlotOverall(overall_length, slot_width, rotation=90)\n"
        "y_slot = bd.Pos(cx, cy, z0) * bd.extrude(profile, amount=z1 - z0)",
    ),
    "split": (
        ("Solid.split", "Compound"),
        "lower = body.split(bd.Plane.XY.offset(seam_z), keep=bd.Keep.BOTTOM)\n"
        "upper = body.split(bd.Plane.XY.offset(seam_z), keep=bd.Keep.TOP)",
    ),
    "assembly": (
        ("Compound",),
        "first.label = 'first'\nsecond.label = 'second'\nassembly = bd.Compound(children=[first, second])",
    ),
    "parameter": (
        ("model.param",),
        'width = model.param("width", 18.0, min=12.0, max=26.0, unit="mm")',
    ),
    "probe": (
        ("Solid.is_inside", "Shape.bounding_box"),
        "solid = body.solids()[0]\nassert solid.is_valid\nassert solid.is_inside(material_point)\n"
        "assert not solid.is_inside(void_point)\nbox = solid.bounding_box()",
    ),
    "boolean": (
        ("Solid.cut", "Solid.fuse"),
        "one_solid = base.fuse(boss)\npart = one_solid.cut(cutter_1, cutter_2)",
    ),
}
ALIASES = {
    "pocket": "extrude", "rounded pocket": "extrude", "rectanglerounded": "extrude",
    "polygon": "extrude", "wire": "extrude", "gusset": "extrude", "dovetail": "extrude",
    "round": "fillet", "hole": "cylinder", "counterbore": "cylinder", "rotation": "cylinder",
    "slotoverall": "slot", "compound": "assembly", "interference": "assembly",
    "param": "parameter", "model.param": "parameter", "bounds": "probe", "is_inside": "probe",
    "cut": "boolean", "fuse": "boolean",
}


def api_probe(symbols):
    snippet = f"""\
import inspect
import build123d as bd
from cad import model
for symbol in {symbols!r}:
    target = model if symbol.startswith("model.") else bd
    try:
        for field in symbol.removeprefix("model.").split("."):
            target = getattr(target, field)
        if inspect.isclass(target):
            target = target.__init__
        signature = str(inspect.signature(target))
        print(symbol + signature.replace("(self, ", "(", 1))
    except (AttributeError, TypeError, ValueError):
        print(symbol + ": no callable signature found in this CAD runtime")
"""
    return run_cad(Path.cwd(), "run", "-c", snippet).strip()


def local_matches(docs, keywords):
    rg = shutil.which("rg")
    if not docs.is_dir():
        return []
    pattern = r"(?i)\b(?:" + "|".join(re.escape(word) for word in keywords) + r")\b"
    if rg:
        common_refs = ("build123d-modeling.md", "model-contract.md", "positioning.md", "inspection-and-validation.md")
        globs = [item for name in common_refs for item in ("-g", name)]
        process = subprocess.run(
            [rg, "--no-heading", "-n", "-m", "4", *globs, "-e", pattern, str(docs)],
            text=True, encoding="utf-8", errors="replace", capture_output=True, check=False,
        )
        lines = sorted(process.stdout.splitlines(), key=lambda line: (
            0 if "`bd." in line or "model.param(" in line else 1, line.casefold()
        ))
        return [line.replace(str(docs) + os.sep, "")[:260] for line in lines[:4]]
    expression = re.compile(pattern)
    return [
        f"{path.relative_to(docs)}:{number}:{line[:200]}"
        for path in sorted(docs.rglob("*.md"))
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1)
        if expression.search(line)
    ][:4]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("keywords", nargs="+", help="Operations such as extrude, fillet, or SlotOverall.")
    default_docs = Path(__file__).resolve().parents[1] / "vendor/text-to-cad/skills/cad"
    parser.add_argument("--docs", type=Path, default=default_docs)
    args = parser.parse_args()
    operations = dict.fromkeys(ALIASES.get(word.casefold(), word.casefold()) for word in args.keywords)
    symbols = dict.fromkeys(
        symbol for operation, (names, _) in RECIPES.items() if operation in operations for symbol in names
    )
    for word in args.keywords:
        if ALIASES.get(word.casefold(), word.casefold()) in RECIPES:
            continue
        if re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*", word):
            symbols[word.removeprefix("bd.")] = None
    if symbols:
        try:
            print(api_probe(list(symbols)))
        except (RuntimeError, subprocess.TimeoutExpired) as error:
            print("CAD API lookup failed:", str(error)[-450:])
    for operation in operations:
        if operation in RECIPES:
            print(f"\n{operation} example\n{RECIPES[operation][1]}")
    matches = local_matches(args.docs, list(operations) + args.keywords)
    if matches:
        print("\nInstalled text-to-CAD references\n" + "\n".join(matches))


if __name__ == "__main__":
    main()
