"""Translate a model-authored CAD operation plan into editable build123d source."""

import json
import keyword
import math
import re


OPERATIONS = {
    "stock": ("width depth height", "bottom x y"),
    "block": ("x0 x1 y0 y1 z0 z1", ""),
    "cylinder_z": ("diameter z0 z1", "x y"),
    "cylinder_y": ("diameter y0 y1", "x z"),
    "cylinder_x": ("diameter x0 x1", "y z"),
    "round_all": ("body radius", ""),
    "round_vertical": ("body radius", ""),
    "drill_through_z": ("body diameter", "x y"),
    "drill_through_y": ("body diameter", "x z"),
    "drill_through_x": ("body diameter", "y z"),
    "drill_pattern_z": ("body diameter x_centers y_centers", ""),
    "counterbore_z": ("body diameter floor", "x y"),
    "drill_from_positive_x": ("body diameter stop y z", ""),
    "drill_pattern_y": ("body diameter x_centers z_centers", ""),
    "cut_slots_y": ("body overall_length width x_centers y_centers z0 z1", ""),
    "rounded_prism": ("width depth radius z0 z1", ""),
    "slot_y": ("overall_length width x y z0 z1", ""),
    "prism_x": ("yz_points x0 x1", ""),
    "half_z": ("body plane_z upper", ""),
    "cut": ("body items", ""),
    "fuse": ("body items", ""),
    "assembly": ("parts", ""),
    "translate": ("body dx dy dz", ""),
}
def identifier(name):
    return isinstance(name, str) and re.fullmatch(r"[a-z][a-z0-9_]*", name) and not keyword.iskeyword(name)


def number(value):
    return type(value) in (float, int) and math.isfinite(value)


def expression(value, known):
    if isinstance(value, str) and value in known:
        return value
    if value is True or value is False or number(value):
        return repr(value)
    if isinstance(value, list):
        return "[" + ", ".join(expression(item, known) for item in value) + "]"
    raise ValueError(f"Unknown reference or invalid argument {value!r}.")


def points(value):
    if not isinstance(value, list) or not all(
        isinstance(point, list) and len(point) == 3 and all(number(coordinate) for coordinate in point)
        for point in value
    ):
        raise ValueError("Check points must be lists of three numbers.")
    return [tuple(point) for point in value]


def references(value, known):
    if isinstance(value, str):
        return {value} if value in known else set()
    if isinstance(value, dict):
        value = list(value.values())
    return set().union(*(references(item, known) for item in value)) if isinstance(value, list) else set()


def read_plan(answer):
    start = answer.find("{")
    if start < 0:
        raise ValueError("Pi did not return a JSON plan.")
    return json.JSONDecoder().raw_decode(answer[start:])[0]


def compile_source(plan, expected_solids):
    if not isinstance(plan, dict) or not isinstance(plan.get("steps"), list):
        raise ValueError("Pi's plan must contain a steps array.")
    known = set()
    dependencies = {}
    lines = ["import build123d as bd", "from cad import model",
             "import cad_primitives as shapes", ""]
    parameter = plan.get("parameter")
    if parameter is not None:
        if not (isinstance(parameter, dict) and identifier(parameter.get("name")) and number(parameter.get("default"))):
            raise ValueError("The parameter needs a Python name and numeric default.")
        name = parameter["name"]
        known.add(name)
        lines += [f"{name} = model.param({name!r}, {parameter['default']!r}, unit='mm')", ""]
    lines += ["", "def geometry():"]
    for step in plan["steps"]:
        if not isinstance(step, dict):
            raise ValueError("Each step needs an object with a name, op and named arguments.")
        name, operation = step.get("name"), step.get("op")
        if not identifier(name) or name in known or name in ("model", "bd", "shapes"):
            raise ValueError(f"Invalid or duplicate step name {name!r}.")
        if not isinstance(operation, str) or operation not in OPERATIONS:
            raise ValueError(f"Unknown operation {operation!r}.")
        mandatory, optional = (set(names.split()) for names in OPERATIONS[operation])
        arguments = {key: value for key, value in step.items() if key not in ("name", "op")}
        missing, extra = mandatory - arguments.keys(), arguments.keys() - (mandatory | optional)
        if missing or extra:
            raise ValueError(f"{operation} is missing {sorted(missing)} and has unknown fields {sorted(extra)}.")
        if operation == "assembly":
            labels = arguments["parts"]
            if not isinstance(labels, dict) or not labels or not all(
                isinstance(label, str) and label.strip() for label in labels
            ):
                raise ValueError("Assembly takes a nonempty object mapping part labels to step names.")
            entries = ", ".join(f"{label!r}: {expression(reference, known)}"
                                for label, reference in labels.items())
            code = "shapes.assembly(**{" + entries + "})"
        elif operation in ("cut", "fuse"):
            body = expression(arguments["body"], known)
            items = arguments["items"]
            if not isinstance(items, list) or not items:
                raise ValueError("cut and fuse use a nonempty items array of step names.")
            cutters = ", ".join(expression(item, known) for item in items)
            code = f"{body}.{operation}({cutters})"
        elif operation == "translate":
            body = expression(arguments["body"], known)
            shift = ", ".join(expression(arguments[axis], known) for axis in ("dx", "dy", "dz"))
            code = f"bd.Pos({shift}) * {body}"
        else:
            args = [f"{key}={expression(value, known)}" for key, value in arguments.items()]
            code = f"shapes.{operation}({', '.join(args)})"
        lines.append(f"    {name} = {code}")
        dependencies[name] = references(arguments, known)
        known.add(name)

    result = expression(plan.get("result"), known)
    if result not in dependencies:
        raise ValueError("The result must be the name of a geometry step.")
    used = {result}
    for name in reversed(dependencies):
        if name in used:
            used.update(dependencies[name])
    unused = [name for name in dependencies if name not in used]
    if unused:
        raise ValueError("Connect these unused steps to the final result: " + ", ".join(unused))
    void = points(plan.get("void", []))
    material = points(plan.get("material", []))
    if not (void or material):
        raise ValueError("Pi's plan omitted a geometry probe.")
    lines += [f"    return shapes.checked({result}, solids={expected_solids}, material={material!r}, void={void!r})",
              "", "", "@model", "def part():", "    return geometry()", "", "",
              'if __name__ == "__main__":', "    part()", ""]
    return "\n".join(lines)
