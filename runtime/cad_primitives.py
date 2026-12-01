"""Reusable dimensions-first helpers over the installed build123d solids."""

import build123d as bd


def stock(width, depth, height, bottom=0, x=0, y=0):
    return bd.Pos(x, y, bottom + height / 2) * bd.Box(width, depth, height)


def block(x0, x1, y0, y1, z0, z1):
    return stock(x1 - x0, y1 - y0, z1 - z0, z0, (x0 + x1) / 2, (y0 + y1) / 2)


def cylinder_z(diameter, z0, z1, x=0, y=0):
    return bd.Pos(x, y, (z0 + z1) / 2) * bd.Cylinder(diameter / 2, z1 - z0)


def cylinder_y(diameter, y0, y1, x=0, z=0):
    return bd.Pos(x, (y0 + y1) / 2, z) * bd.Rot(90, 0, 0) * bd.Cylinder(diameter / 2, y1 - y0)


def cylinder_x(diameter, x0, x1, y=0, z=0):
    return bd.Pos((x0 + x1) / 2, y, z) * bd.Rot(0, 90, 0) * bd.Cylinder(diameter / 2, x1 - x0)


def drill_through_z(body, diameter, x=0, y=0):
    bounds = body.bounding_box()
    return body.cut(cylinder_z(diameter, bounds.min.Z - 1, bounds.max.Z + 1, x, y))


def drill_through_y(body, diameter, x=0, z=0):
    bounds = body.bounding_box()
    return body.cut(cylinder_y(diameter, bounds.min.Y - 1, bounds.max.Y + 1, x, z))


def drill_through_x(body, diameter, y=0, z=0):
    bounds = body.bounding_box()
    return body.cut(cylinder_x(diameter, bounds.min.X - 1, bounds.max.X + 1, y, z))


def round_all(body, radius):
    return bd.fillet(body.edges(), radius)


def round_vertical(body, radius):
    return bd.fillet(body.edges().filter_by(bd.Axis.Z), radius)


def rounded_prism(width, depth, radius, z0, z1):
    return bd.Pos(0, 0, z0) * bd.extrude(bd.RectangleRounded(width, depth, radius), amount=z1 - z0)


def slot_y(overall_length, width, x, y, z0, z1):
    outline = bd.SlotOverall(overall_length, width, rotation=90)
    return bd.Pos(x, y, z0) * bd.extrude(outline, amount=z1 - z0)


def drill_pattern_z(body, diameter, x_centers, y_centers):
    bounds = body.bounding_box()
    cutters = [cylinder_z(diameter, bounds.min.Z - 1, bounds.max.Z + 1, x, y)
               for x in x_centers for y in y_centers]
    return body.cut(*cutters)


def counterbore_z(body, diameter, floor, x=0, y=0):
    return body.cut(cylinder_z(diameter, floor, body.bounding_box().max.Z + 1, x, y))


def drill_from_positive_x(body, diameter, stop, y, z):
    end = body.bounding_box().max.X + 1
    return body.cut(cylinder_x(diameter, stop, end, y, z))


def drill_pattern_y(body, diameter, x_centers, z_centers):
    bounds = body.bounding_box()
    cutters = [cylinder_y(diameter, bounds.min.Y - 1, bounds.max.Y + 1, x, z)
               for x in x_centers for z in z_centers]
    return body.cut(*cutters)


def cut_slots_y(body, overall_length, width, x_centers, y_centers, z0, z1):
    cutters = [slot_y(overall_length, width, x, y, z0, z1)
               for x in x_centers for y in y_centers]
    return body.cut(*cutters)


def prism_x(yz_points, x0, x1):
    wire = bd.Wire.make_polygon([(x0, y, z) for y, z in yz_points], close=True)
    return bd.extrude(bd.Face(wire), amount=x1 - x0, dir=(1, 0, 0))


def half_z(body, plane_z, upper):
    keep = bd.Keep.TOP if upper else bd.Keep.BOTTOM
    return body.split(bd.Plane.XY.offset(plane_z), keep=keep)


def assembly(**parts):
    for label, part in parts.items():
        part.label = label
    return bd.Compound(children=list(parts.values()))


def checked(body, *, solids=1, material=(), void=()):
    occurrences = list(body.solids())
    assert body.is_valid and len(occurrences) == solids, "Invalid geometry or unexpected solid count"
    for point in material:
        assert any(part.is_inside(point) for part in occurrences), f"Expected material at {point}"
    for point in void:
        assert not any(part.is_inside(point) for part in occurrences), f"Expected void at {point}"
    return body
