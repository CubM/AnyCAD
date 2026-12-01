"""Compile dimensioned assembly features to the normal native CAD source format."""

import json
from itertools import product
from math import isclose
from pathlib import Path
import shutil
import sys

from plan import compile_source


class AssemblyPlan:
    def __init__(self, request):
        self.request = request
        self.steps = []

    def add(self, name, op, **values):
        self.steps.append({"name": name, "op": op, **values})
        return name

    def stock(self, name, section):
        return self.add(name, "stock", width=section["width"], depth=section["depth"],
                        height=section["z1"] - section["z0"], bottom=section["z0"])

    def cut(self, name, body, *items):
        return self.add(name, "cut", body=body, items=list(items))

    def fuse(self, name, body, *items):
        return self.add(name, "fuse", body=body, items=list(items))

    def z_pattern(self, prefix, pattern, z0, z1):
        centers = dict.fromkeys(product(pattern["x_centers"], pattern["y_centers"]))
        return [self.add(f"{prefix}_{index}", "cylinder_z", diameter=pattern["diameter"],
                         z0=z0, z1=z1, x=x, y=y)
                for index, (x, y) in enumerate(centers)]

    def width_profile(self, name, x0, x1, sections):
        right = [[width / 2, z] for z, width in sections]
        left = [[-y, z] for y, z in reversed(right)]
        return self.add(name, "prism_x", x0=x0, x1=x1, yz_points=right + left)

    def assemble(self, parts, void):
        result = self.add("complete_assembly", "assembly", parts=parts)
        return {
            "steps": self.steps, "result": result,
            "parameter": self.request["parameter"], "void": void,
        }


def split_support(request):
    p = AssemblyPlan(request)
    base_spec = request["base"]
    bridge_spec = request["bridge"]
    barrel_spec = request["barrel"]
    base = p.stock("base", base_spec)
    pedestal = p.stock("pedestal", request["pedestal"])
    bridge = p.stock("bridge", bridge_spec)
    barrel = p.add("barrel", "cylinder_y", **barrel_spec)
    body = p.fuse("joined", base, pedestal, bridge, barrel)
    body = p.add("slotted", "cut_slots_y", body=body, **request["base_slots"],
                 z0=base_spec["z0"] - 1, z1=base_spec["z1"] + 1)
    body = p.add("shaft_bore", "drill_through_y", body=body, x=barrel_spec["x"],
                 z=barrel_spec["z"], diameter=request["parameter"]["name"])
    seat = request["shaft_seat"]
    if not request["parameter"]["default"] < seat["diameter"] < barrel_spec["diameter"]:
        raise ValueError("The shaft-seat diameter must be between the shaft bore and the barrel diameters.")
    if not 0 < seat["depth"] < barrel_spec["y1"] - barrel_spec["y0"]:
        raise ValueError("Use the counterbore depth from its opening, within the barrel length.")
    if isclose(seat["entry_y"], barrel_spec["y0"]):
        y0, y1 = barrel_spec["y0"] - 1, barrel_spec["y0"] + seat["depth"]
    elif isclose(seat["entry_y"], barrel_spec["y1"]):
        y0, y1 = barrel_spec["y1"] - seat["depth"], barrel_spec["y1"] + 1
    else:
        raise ValueError("The shaft-seat entry Y must be one of the barrel's two end coordinates.")
    seat_tool = p.add("shaft_seat_tool", "cylinder_y", x=barrel_spec["x"], z=barrel_spec["z"],
                      diameter=seat["diameter"], y0=y0, y1=y1)
    body = p.cut("seated", body, seat_tool)
    bolts = request["clamp_bolts"]
    bores = p.z_pattern("bolt", bolts, bridge_spec["z0"] - 1, bridge_spec["z1"] + 1)
    seats = p.z_pattern("bolt_seat", {**bolts, "diameter": bolts["counter_diameter"]},
                        bridge_spec["z1"] - bolts["counter_depth"], bridge_spec["z1"] + 1)
    body = p.cut("bolted", body, *bores, *seats)
    split = request["split"]
    lower = p.add("lower_half", "half_z", body=body, plane_z=split["z"], upper=False)
    upper = p.add("upper_half", "half_z", body=body, plane_z=split["z"], upper=True)
    slots = request["base_slots"]
    base_middle = (base_spec["z0"] + base_spec["z1"]) / 2
    bridge_middle = (bridge_spec["z0"] + bridge_spec["z1"]) / 2
    barrel_middle = (barrel_spec["y0"] + barrel_spec["y1"]) / 2
    void = [[x, y, base_middle] for x, y in product(slots["x_centers"], slots["y_centers"])]
    void.extend([x, y, bridge_middle] for x, y in product(bolts["x_centers"], bolts["y_centers"]))
    void.append([barrel_spec["x"], barrel_middle, barrel_spec["z"]])
    return p.assemble({split["lower_name"]: lower, split["upper_name"]: upper}, void)


def dovetail_carriage(request):
    p = AssemblyPlan(request)
    base_spec = request["guide_base"]
    rail_spec = request["rail"]
    slider_spec = request["slider_plate"]
    groove_spec = request["groove"]
    tongue_spec = request["tongue"]
    floor_z, opening_z = groove_spec["floor_z"], groove_spec["opening_z"]
    floor_width, opening_width = groove_spec["floor_width"], groove_spec["opening_width"]
    bottom_z, shoulder_z, top_z = tongue_spec["bottom_z"], tongue_spec["shoulder_z"], tongue_spec["top_z"]
    bottom_width, neck_width = tongue_spec["bottom_width"], tongue_spec["neck_width"]
    if not 0 < opening_width < floor_width < rail_spec["depth"]:
        raise ValueError(f"Groove floor and opening use full Y widths. Got floor {floor_width:g}, "
                         f"opening {opening_width:g}, and the rail is only {rail_spec['depth']:g} wide along Y.")
    if not rail_spec["z0"] <= floor_z < opening_z or not isclose(opening_z, rail_spec["z1"]):
        raise ValueError("Set the floor inside the rail and the opening at the rail's top Z.")
    if not 0 < neck_width < bottom_width < floor_width or neck_width >= opening_width:
        raise ValueError("Use full Y widths for the tongue and keep it narrower than the groove.")
    if not floor_z <= bottom_z < shoulder_z <= top_z < slider_spec["z1"] or top_z < slider_spec["z0"]:
        raise ValueError("Use the tongue's absolute bottom, shoulder and top heights. The top must reach the top plate.")
    groove_sections = [(floor_z, floor_width), (opening_z, opening_width)]
    tongue_sections = [(bottom_z, bottom_width), (shoulder_z, neck_width)]
    if top_z > shoulder_z:
        tongue_sections.append((top_z, neck_width))
    guide = p.fuse("guide_stock", p.stock("base", base_spec), p.stock("rail", rail_spec))
    groove = p.width_profile("groove", -rail_spec["width"] / 2 - 1, rail_spec["width"] / 2 + 1,
                             groove_sections)
    guide = p.cut("grooved_guide", guide, groove)
    mounts = request["guide_mounts"]
    guide = p.cut(
        "guide_with_mounts", guide,
        *p.z_pattern("mount", mounts, base_spec["z0"] - 1, base_spec["z1"] + 1),
        *p.z_pattern("mount_seat", {**mounts, "diameter": mounts["counter_diameter"]},
                     base_spec["z1"] - mounts["counter_depth"], base_spec["z1"] + 1),
    )
    tongue = p.width_profile("tongue", -slider_spec["width"] / 2, slider_spec["width"] / 2,
                             tongue_sections)
    slider = p.fuse("slider_stock", tongue, p.stock("slider_plate", slider_spec))
    holes = request["slider_holes"]
    pin = request["transverse_hole"]
    cross = p.add("cross_tool", "cylinder_y", diameter=pin["diameter"], x=pin["x"], z=pin["z"],
                  y0=-slider_spec["depth"] / 2 - 1, y1=slider_spec["depth"] / 2 + 1)
    slider = p.cut(
        "drilled_slider", slider, cross,
        *p.z_pattern("slider_hole", holes, bottom_z - 1, slider_spec["z1"] + 1),
        *p.z_pattern("slider_seat", {**holes, "diameter": holes["counter_diameter"]},
                     slider_spec["z1"] - holes["counter_depth"], slider_spec["z1"] + 1),
    )
    slider = p.add("placed_slider", "translate", body=slider, dx=request["parameter"]["name"], dy=0, dz=0)
    void = [[mounts["x_centers"][0], mounts["y_centers"][0], (base_spec["z0"] + base_spec["z1"]) / 2]]
    return p.assemble({request["guide_name"]: guide, request["slider_name"]: slider}, void)


def main():
    root = Path.cwd()
    request = json.loads((root / "geometry-plan.json").read_text(encoding="utf-8"))
    kind = {"split_support": split_support, "dovetail": dovetail_carriage}[request["kind"]]
    source = compile_source(kind(request), 2)
    output = root / "src/model.py"
    output.parent.mkdir(exist_ok=True)
    shutil.copyfile(Path(__file__).with_name("cad_primitives.py"), output.with_name("cad_primitives.py"))
    output.write_text(source, encoding="utf-8")
    print("Saved native src/model.py with two geometry-checked parts.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError) as error:
        sys.exit(str(error))
