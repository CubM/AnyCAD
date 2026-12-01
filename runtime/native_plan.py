"""Compile a workflow-authored plan to a normal editable text-to-CAD source."""

import json
from itertools import product
from pathlib import Path
import shutil
import sys

from plan import compile_source


def fused_plan(plan):
    stocks = []
    supplied = plan["stocks"]
    if isinstance(supplied, dict):
        supplied = list(supplied.values())
    for stock in supplied:
        if plan.get("corner_default") and stock["op"] == "rounded_prism":
            radius = round(min(stock["width"], stock["depth"]) / 10, 3)
            print(f"Default vertical corner radius: {radius:g} mm.")
            stocks.append({**stock, "radius": radius})
        elif stock["op"] == "symmetric_prisms_x":
            half = stock["thickness"] / 2
            stocks.extend({"op": "prism_x", "yz_points": stock["yz_points"],
                           "x0": center - half, "x1": center + half}
                          for center in stock["x_centers"])
        else:
            stocks.append(stock)
    steps = [{"name": f"stock_{index}", **stock} for index, stock in enumerate(stocks)]
    last = steps[0]["name"]
    if len(steps) > 1:
        steps.append({"name": "joined", "op": "fuse", "body": last,
                      "items": [step["name"] for step in steps[1:]]})
        last = "joined"
    cuts = plan["cuts"]
    probes = list(plan.get("void", []))
    if plan.get("centered_bore"):
        if len(stocks) != 1 or stocks[0]["op"] not in ("stock", "rounded_prism", "block"):
            raise ValueError("A centered through-hole needs one block or rounded stock.")
        stock = stocks[0]
        x = (stock["x0"] + stock["x1"]) / 2 if stock["op"] == "block" else 0
        y = (stock["y0"] + stock["y1"]) / 2 if stock["op"] == "block" else 0
        cuts = [{**cut, "x_centers": [x], "y_centers": [y]} for cut in cuts]
        if "clearance" in plan:
            diameter = plan["clearance"]
            cuts = [{**cut, "diameter": diameter} for cut in cuts]
            print(f"Centered through-hole diameter: {diameter:g} mm including bolt clearance.")
    stock_roles = plan["stocks"] if isinstance(plan["stocks"], dict) else {}
    base = stock_roles.get("base") or stock_roles.get("foot")
    if not base and len(stocks) == 1 and stocks[0]["op"] in ("stock", "block", "rounded_prism"):
        base = stocks[0]
    upright = stock_roles.get("upright")
    if base:
        if base["op"] == "stock":
            base_middle = base.get("bottom", 0) + base["height"] / 2
        else:
            base_middle = (base["z0"] + base["z1"]) / 2
    else:
        base_middle = None
    if isinstance(cuts, dict):
        axial = cuts.get("axial_bore")
        side = cuts.get("positive_x_port")
        if axial and side and "stop" not in side:
            cuts = {
                **cuts,
                "positive_x_port": {**side, "stop": axial["x"]},
            }
        cuts = list(cuts.values())
    for index, cut in enumerate(cuts):
        name = f"cut_{index}"
        if cut["op"] == "rounded_prism":
            tool = f"tool_{index}"
            steps.append({"name": tool, **cut})
            steps.append({"name": name, "op": "cut", "body": last, "items": [tool]})
        else:
            steps.append({"name": name, "body": last, **cut})
        if cut["op"] in ("drill_pattern_z", "cut_slots_y") and base_middle is not None:
            probes.extend([x, y, base_middle] for x, y in product(cut["x_centers"], cut["y_centers"]))
        if cut["op"] == "drill_pattern_y" and upright:
            middle_y = (upright["y0"] + upright["y1"]) / 2
            probes.extend([x, middle_y, z] for x, z in product(cut["x_centers"], cut["z_centers"]))
        last = name
    return {**plan, "steps": steps, "result": last, "void": [list(point) for point in dict.fromkeys(map(tuple, probes))]}


def write_centered_brief(path, plan):
    stock, hole = plan["steps"]
    if stock["op"] == "block":
        width, depth = stock["x1"] - stock["x0"], stock["y1"] - stock["y0"]
    else:
        width, depth = stock["width"], stock["depth"]
    if stock["op"] == "stock":
        z0 = stock.get("bottom", 0)
        z1 = z0 + stock["height"]
    else:
        z0, z1 = stock["z0"], stock["z1"]
    x, y = hole["x_centers"][0], hole["y_centers"][0]
    profile = f" with R{stock['radius']:g} vertical corners" if stock["op"] == "rounded_prism" else ""
    path.write_text(
        "# CAD design brief\n\n"
        "A flat-based block with one centered through bore.\n\n"
        "## Dimensions and feature order\n\n"
        f"1. Build {width:g} × {depth:g} × {z1 - z0:g} mm stock{profile}. "
        f"The bore axis is X={x:g}, Y={y:g} mm.\n"
        f"2. Drill a Ø{hole['diameter']:g} mm through bore along Z from {z0:g} to {z1:g} mm.\n\n"
        "## Assumptions and checks\n\n"
        "- Z is vertical and the bottom face is the resting surface.\n"
        "- The build checks that the result is one valid solid and that its bore centerline is open.\n"
        "- Inspect the dimensions and export the verified model to STEP.\n",
        encoding="utf-8",
    )
    print("Saved the resolved design brief in src/design.md.")


def main():
    root = Path.cwd()
    path = root / "geometry-plan.json"
    plan = json.loads(path.read_text(encoding="utf-8"))
    if "stocks" in plan:
        plan = fused_plan(plan)
    number_of_solids = plan.get("solids", 1)
    if type(number_of_solids) is not int or number_of_solids < 1:
        raise ValueError("solids must be a positive whole number")
    code = compile_source(plan, number_of_solids)
    target = root / "src/model.py"
    target.parent.mkdir(exist_ok=True)
    if plan.get("design_brief"):
        write_centered_brief(target.with_name("design.md"), plan)
    shutil.copyfile(Path(__file__).with_name("cad_primitives.py"), target.with_name("cad_primitives.py"))
    target.write_text(code, encoding="utf-8")
    print(f"Saved src/model.py with {len(plan['steps'])} features and {number_of_solids} expected solids.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        sys.exit(str(error))
