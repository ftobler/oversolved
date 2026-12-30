import math

import cairo

from icon_cairo import icon, px, stroke

from .helpers import _arrowhead, _chevron, _draw_rect_outline, _part_cube, _pencil, _question_mark, draw_dotted_line


# Toolbar icons
@icon(
    "app/src/assets/icons/toolbar-select.svg", angle=-30
)  # double use: constraint-horizontal (normal)
def toolbar_select(ctx):
    """Select tool icon: simple cursor arrow pointing up-left."""
    # Arrow pointing up-left (like a mouse cursor)

    # Arrow shaft/line from bottom-right to top-left
    ctx.move_to(0.49, 0.8)
    ctx.line_to(0.49, 0.4)
    stroke(ctx, 3.5)

    # Arrowhead at the top-left
    _arrowhead(ctx, 0.5, 0.2, 270, px(10))


@icon("app/src/assets/icons/toolbar-menu.svg")
def toolbar_menu(ctx):
    # Hamburger menu icon (three horizontal lines)
    y_positions = [0.25, 0.5, 0.75]
    x0, x1 = 0.2, 0.8
    for y in y_positions:
        ctx.move_to(x0, y)
        ctx.line_to(x1, y)
    stroke(ctx, 2)


@icon("app/src/assets/icons/toolbar-line.svg")
def toolbar_line(ctx):
    # Simple diagonal line
    ctx.move_to(0.2, 0.8)
    ctx.line_to(0.8, 0.2)
    stroke(ctx, 2)


@icon("app/src/assets/icons/toolbar-rectangle.svg")
def toolbar_rectangle(ctx):
    # Rectangle
    x0, x1 = 0.2, 0.8
    y0, y1 = 0.3, 0.7
    _draw_rect_outline(ctx, x0, x1, y0, y1)


@icon("app/src/assets/icons/toolbar-center-rectangle.svg")
def toolbar_center_rectangle(ctx):
    # Center-point rectangle: rectangle outline with center point marked
    x0, x1 = 0.2, 0.8
    y0, y1 = 0.3, 0.7
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2

    _draw_rect_outline(ctx, x0, x1, y0, y1)

    # Center point (filled dot)
    ctx.arc(cx, cy, px(2.5), 0, 2 * math.pi)
    ctx.fill()


@icon("app/src/assets/icons/toolbar-circle.svg")
def toolbar_circle(ctx):
    # Circle
    cx, cy = 0.5, 0.5
    r = 0.3
    ctx.arc(cx, cy, r, 0, 2 * math.pi)
    stroke(ctx, 2)


@icon("app/src/assets/icons/toolbar-arc.svg")
def toolbar_arc(ctx):
    # Arc
    cx, cy = 0.5, 0.5
    r = 0.3
    ctx.arc(cx, cy, r, math.pi, 2 * math.pi)
    stroke(ctx, 2)


@icon("app/src/assets/icons/toolbar-point.svg")
def toolbar_point(ctx):
    # Point (circle)
    cx, cy = 0.5, 0.5
    r = px(3)
    ctx.arc(cx, cy, r, 0, 2 * math.pi)
    ctx.fill()


@icon("app/src/assets/icons/toolbar-help.svg")
def toolbar_help(ctx):
    # Question mark
    cx, cy = 0.5, 0.5
    r = 0.25

    # Circle outline
    ctx.arc(cx, cy, r, 0, 2 * math.pi)
    stroke(ctx, 1.5)

    _question_mark(ctx, cx, cy, r)


@icon("app/src/assets/icons/feature-extrude.svg")
def toolbar_extrude(ctx):
    # Extrude icon: a rectangle with an arrow pointing outward
    # Base rectangle
    x0, x1 = 0.15, 0.45
    y0, y1 = 0.25, 0.75

    ctx.move_to(x0, y0)
    ctx.line_to(x1, y0)
    ctx.line_to(x1, y1)
    ctx.line_to(x0, y1)
    ctx.close_path()
    stroke(ctx, 1.5)

    # Arrow pointing out to the right
    arrow_start = x1 + 0.1
    arrow_end = 0.9
    arrow_y = (y0 + y1) / 2

    # Arrow shaft
    ctx.move_to(arrow_start, arrow_y)
    ctx.line_to(arrow_end, arrow_y)
    stroke(ctx, 1.5)

    # Arrow head, the open chevron revolve and sweep share.
    _chevron(ctx, arrow_end, arrow_y, 0, 0.2)


@icon("app/src/assets/icons/feature-revolve.svg")
def toolbar_revolve(ctx):
    """Revolve: a solid in the middle of being revolved.

    The part already revolved is a band outline, an annular sector whose two
    straight ends are the profile where it started and where it is now; the
    turn still to come carries on from there as a thin arc to the open
    chevron, along its tangent (user's sketch, 2026-12-17).
    """
    # Centre right of middle: the ink is all on the left of the centre.
    cx, cy = 0.62, 0.5
    inner, outer = 0.26, 0.42
    path_r = (inner + outer) / 2
    # Decreasing angle is counter-clockwise on screen: from the top, round the
    # left side, toward the bottom.
    start, now, end = math.radians(-65), math.radians(-195), math.radians(-270)

    ctx.save()
    ctx.set_line_join(cairo.LineJoin.MITER)
    ctx.arc_negative(cx, cy, outer, start, now)
    ctx.line_to(cx + inner * math.cos(now), cy + inner * math.sin(now))
    ctx.arc(cx, cy, inner, now, start)
    ctx.close_path()
    stroke(ctx, 1.5)
    ctx.restore()

    ctx.arc_negative(cx, cy, path_r, now, end)
    stroke(ctx, 1.5)
    # Aim along the chord the head spans, not the tip's tangent: the arc keeps
    # curving under the head, so a tangent-aimed head looks turned off the arc.
    # The chord over an arc of angle a sits a / 2 back from the end tangent.
    head = 0.16
    tangent = math.degrees(math.atan2(-math.cos(end), math.sin(end)))
    chord = tangent + math.degrees(head / path_r) / 2
    _chevron(ctx, cx + path_r * math.cos(end), cy + path_r * math.sin(end), chord, head)


@icon("app/src/assets/icons/feature-sweep.svg")
def toolbar_sweep(ctx):
    """Sweep: a profile carried along a two-bend path.

    The path runs the way an S does, top to bottom crossing left to right, with
    only two bends, and is built from straight runs and true quarter circles
    that meet tangent: down, a bend right, across, a bend down, then the open
    chevron.

    The sweep is part way done (user's sketch, 2026-12-17): the solid made so
    far is a band outline from the start, down and round the first bend, ending
    in the profile, which stands across the run; the path still to go carries
    on from the profile as a thin line to the chevron.
    """
    x_start, bend = 0.21, 0.16
    y_turn1 = 0.2  # where the first straight run ends and the bend starts
    x_turn2 = 0.66  # where the run across ends and the second bend starts
    run_y = y_turn1 + bend
    tip_y = 0.9
    top = 0.06
    w = 0.12  # the band's half-width, the profile's half-height
    corner = (x_start + bend, y_turn1)  # the first bend's centre

    # The swept band: down the outer side, round the bend, along to its closed
    # end (the profile, where it stands now), back along the inner side and up.
    profile_x = 0.5
    ctx.save()
    ctx.set_line_join(cairo.LineJoin.MITER)
    ctx.move_to(x_start + w, top)
    ctx.line_to(x_start - w, top)
    ctx.line_to(x_start - w, y_turn1)
    ctx.arc_negative(corner[0], corner[1], bend + w, math.pi, math.pi / 2)
    ctx.line_to(profile_x, run_y + w)
    ctx.line_to(profile_x, run_y - w)
    ctx.line_to(corner[0], run_y - w)
    ctx.arc(corner[0], corner[1], bend - w, math.pi / 2, math.pi)
    ctx.close_path()
    stroke(ctx, 1.5)
    ctx.restore()

    # The path still to go.
    ctx.move_to(profile_x, run_y)
    ctx.line_to(x_turn2, run_y)
    # Quarter circle from heading right to heading down (clockwise).
    ctx.arc(x_turn2, run_y + bend, bend, -math.pi / 2, 0)
    ctx.line_to(x_turn2 + bend, tip_y)
    stroke(ctx, 1.5)
    _chevron(ctx, x_turn2 + bend, tip_y, 90, 0.16)


@icon("app/src/assets/icons/feature-wrap.svg")
def toolbar_wrap(ctx):
    """Wrap: a sheet draped over a round object, after Blender's Shrinkwrap.

    The circle is the target (a cylinder seen end on); the sheet hugs its upper
    half at a small gap and runs on down both sides, flaring a little at the
    ends like cloth.
    """
    cx, cy = 0.5, 0.56
    ctx.arc(cx, cy, 0.2, 0, 2 * math.pi)
    stroke(ctx, 1.5)

    sheet = 0.32
    flare = 0.06
    ctx.move_to(cx - sheet - flare, cy + 0.26)
    ctx.line_to(cx - sheet, cy)
    ctx.arc(cx, cy, sheet, math.pi, 2 * math.pi)
    ctx.line_to(cx + sheet + flare, cy + 0.26)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/feature-sketch.svg", angle=120)
def toolbar_sketch(ctx):
    _pencil(ctx)


@icon("app/src/assets/icons/toolbar-project.svg")
def toolbar_project(ctx):
    """Icon for Project tool"""
    r = 0.3

    # dashed lines on top and bottom
    draw_dotted_line(ctx, 0.5 - r, 0.5 - r, 0.5 + r, 0.5 - r, 3)
    draw_dotted_line(ctx, 0.5 - r, 0.5 + r, 0.5 + r, 0.5 + r, 3)

    # Solid projected line on right side
    ctx.move_to(0.5 + r, 0.5 - (r + 0.03))
    ctx.line_to(0.5 + r, 0.5 + (r + 0.03))
    stroke(ctx, 2)


@icon("app/src/assets/icons/toolbar-fit-spline.svg")
def toolbar_fit_spline(ctx):
    """Interpolating spline: a smooth curve through its fit points."""
    ctx.move_to(0.12, 0.78)
    ctx.curve_to(0.35, 0.08, 0.65, 0.92, 0.88, 0.22)
    stroke(ctx, 2)
    for x, y in ((0.12, 0.78), (0.5, 0.5), (0.88, 0.22)):
        ctx.arc(px(x * 24), px(y * 24), px(3.6), 0, 2 * math.pi)
        ctx.fill()


@icon("app/src/assets/icons/toolbar-ellipse.svg")
def toolbar_ellipse(ctx):
    # Ellipse drawn point by point: a scaled arc would distort the stroke.
    cx, cy = 0.5, 0.5
    rx, ry = 0.4, 0.25
    steps = 72
    for i in range(steps + 1):
        t = 2 * math.pi * i / steps
        x, y = cx + rx * math.cos(t), cy + ry * math.sin(t)
        if i == 0:
            ctx.move_to(x, y)
        else:
            ctx.line_to(x, y)
    ctx.close_path()
    stroke(ctx, 2)


@icon("app/src/assets/icons/toolbar-ngon.svg")
def toolbar_ngon(ctx):
    # Regular hexagon: pointy top and bottom, flat left and right.
    cx, cy, r = 0.5, 0.5, 0.333333
    for i in range(6):
        t = math.pi / 6 + i * math.pi / 3
        x, y = cx + r * math.cos(t), cy + r * math.sin(t)
        if i == 0:
            ctx.move_to(x, y)
        else:
            ctx.line_to(x, y)
    ctx.close_path()
    stroke(ctx, 2)


@icon("app/src/assets/icons/toolbar-offset.svg")
def toolbar_offset(ctx):
    # The source outline, and the dashed offset it will follow.
    ctx.rectangle(0.166667, 0.166667, 0.666666, 0.666666)
    stroke(ctx, 2)

    ctx.set_dash([px(2), px(1.5)])
    ctx.rectangle(0.333333, 0.333333, 0.333334, 0.333334)
    stroke(ctx, 1.5)
    ctx.set_dash([])


@icon("app/src/assets/icons/toolbar-split.svg")
def toolbar_split(ctx):
    # One line cut in two: the halves stop short of the split point, which a
    # perpendicular cut mark crosses.
    ctx.move_to(0.15, 0.85)
    ctx.line_to(0.42, 0.58)
    ctx.move_to(0.58, 0.42)
    ctx.line_to(0.85, 0.15)
    stroke(ctx, 2)

    ctx.move_to(0.34, 0.34)
    ctx.line_to(0.66, 0.66)
    stroke(ctx, 1.5)

    ctx.arc(0.5, 0.5, px(2), 0, 2 * math.pi)
    ctx.fill()


@icon("app/src/assets/icons/toolbar-trim.svg")
def toolbar_trim(ctx):
    # A horizontal line crossed by two verticals; the piece between them is the
    # one the tool removes, so it is drawn dashed.
    ctx.move_to(0.32, 0.18)
    ctx.line_to(0.32, 0.82)
    ctx.move_to(0.68, 0.18)
    ctx.line_to(0.68, 0.82)
    stroke(ctx, 1.5)

    ctx.move_to(0.1, 0.5)
    ctx.line_to(0.32, 0.5)
    ctx.move_to(0.68, 0.5)
    ctx.line_to(0.9, 0.5)
    stroke(ctx, 2)

    ctx.set_dash([px(2), px(1.5)])
    ctx.move_to(0.36, 0.5)
    ctx.line_to(0.64, 0.5)
    stroke(ctx, 1.5)
    ctx.set_dash([])


@icon("app/src/assets/icons/toolbar-extend.svg")
def toolbar_extend(ctx):
    # A horizontal line stops short of a vertical wall; the continuation up to
    # the wall is dashed, the piece the tool adds.
    ctx.move_to(0.7, 0.18)
    ctx.line_to(0.7, 0.82)
    stroke(ctx, 1.5)

    ctx.move_to(0.1, 0.5)
    ctx.line_to(0.42, 0.5)
    stroke(ctx, 2)

    ctx.set_dash([px(2), px(1.5)])
    ctx.move_to(0.42, 0.5)
    ctx.line_to(0.7, 0.5)
    stroke(ctx, 1.5)
    ctx.set_dash([])


@icon("app/src/assets/icons/toolbar-import-dxf.svg")
def toolbar_import_dxf(ctx):
    """Import DXF: a picture, a framed image with mountains and a sun."""
    # The frame keeps viewport-reset's 0.12 margin so the two icons sit on the
    # same grid at 16 px.
    x0, x1 = 0.12, 0.88
    y0, y1 = 0.2, 0.8
    ctx.move_to(x0, y0)
    ctx.line_to(x1, y0)
    ctx.line_to(x1, y1)
    ctx.line_to(x0, y1)
    ctx.close_path()
    stroke(ctx, 1.5)

    # Two peaks rise from the frame's bottom edge, the larger one left of
    # centre; the valley between them keeps the outline legible at 16 px.
    ctx.move_to(0.2, y1)
    ctx.line_to(0.38, 0.48)
    ctx.line_to(0.5, 0.66)
    ctx.line_to(0.6, 0.56)
    ctx.line_to(0.8, y1)
    stroke(ctx, 1.5)

    # The sun, clear of the smaller peak's right slope.
    ctx.arc(0.7, 0.34, 0.07, 0, 2 * math.pi)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/toolbar-spline.svg")
def toolbar_spline(ctx):
    # A cubic spline between its two control points.
    ctx.move_to(0.125, 0.791667)
    ctx.curve_to(0.125, 0.291667, 0.875, 0.708333, 0.875, 0.208333)
    stroke(ctx, 2)
    for x, y in ((0.125, 0.791667), (0.875, 0.208333)):
        ctx.arc(x, y, px(1.8), 0, 2 * math.pi)
        ctx.fill()


@icon("app/src/assets/icons/feature-derive-part.svg")
def derive_part(ctx):
    """Derive Part: one derived copy with a curved arrow from the empty upper left."""
    # The derived copy alone, bottom-right, in the part cube the family shares.
    _part_cube(ctx, cx=0.72, cy=0.64, radius=0.2, outline=1.8, inner=1.2)
    # The arrow sweeps from the empty upper left down to the cube's upper-left
    # edge, stopping about 0.04 clear of the outline; its head follows the
    # curve's end tangent, from the last control point to the tip.
    start = (0.16, 0.2)
    control1 = (0.22, 0.52)
    control2 = (0.38, 0.68)
    end = (0.48, 0.62)
    ctx.move_to(*start)
    ctx.curve_to(*control1, *control2, *end)
    stroke(ctx, 1.5)
    tangent = math.degrees(math.atan2(end[1] - control2[1], end[0] - control2[0]))
    _chevron(ctx, end[0], end[1], tangent, 0.14)
