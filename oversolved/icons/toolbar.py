import math

from icon_cairo import icon, px, stroke

from .helpers import _arrowhead, _chevron, _draw_rect_outline, _pencil, _question_mark, draw_dotted_line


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
    """Revolve: a profile turned along a C.

    The arc runs the long way round, open on the right like the letter C, and
    the open chevron sits on its end along the tangent, so the arrow carries the
    turn on instead of pointing across it.
    """
    # The profile, centred in the C.
    ctx.rectangle(0.41, 0.33, 0.18, 0.34)
    stroke(ctx, 1.5)

    cx, cy, r = 0.5, 0.5, 0.36
    start, end = math.radians(-40), math.radians(40)
    # Decreasing angle is counter-clockwise on screen: up over the top, down the
    # left side and back along the bottom.
    ctx.arc_negative(cx, cy, r, start, end)
    stroke(ctx, 1.5)
    # The travel direction at the end of a counter-clockwise sweep.
    tangent = math.degrees(math.atan2(-math.cos(end), math.sin(end)))
    _chevron(ctx, cx + r * math.cos(end), cy + r * math.sin(end), tangent, 0.16)


@icon("app/src/assets/icons/feature-sweep.svg")
def toolbar_sweep(ctx):
    """Sweep: a profile carried along a two-bend path.

    The path runs the way an S does, top to bottom crossing left to right, with
    only two bends, and is built from straight runs and true quarter circles
    that meet tangent: down, a bend right, across, a bend down, then the open
    chevron.
    """
    # The profile at the start of the path.
    ctx.rectangle(0.1, 0.1, 0.2, 0.26)
    stroke(ctx, 1.5)

    x_start, bend = 0.2, 0.14
    y_turn1 = 0.42  # where the first straight run ends and the bend starts
    x_turn2 = 0.66  # where the run across ends and the second bend starts
    tip_y = 0.92
    ctx.move_to(x_start, 0.36)
    ctx.line_to(x_start, y_turn1)
    # Quarter circle from heading down to heading right (counter-clockwise).
    ctx.arc_negative(x_start + bend, y_turn1, bend, math.pi, math.pi / 2)
    ctx.line_to(x_turn2, y_turn1 + bend)
    # Quarter circle from heading right to heading down (clockwise).
    ctx.arc(x_turn2, y_turn1 + 2 * bend, bend, -math.pi / 2, 0)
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
    stroke(ctx, 2.0)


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
