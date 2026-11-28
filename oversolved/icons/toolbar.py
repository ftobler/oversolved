import math

from icon_cairo import icon, px, stroke

from .helpers import _arrowhead, _draw_rect_outline, _pencil, _question_mark, draw_dotted_line


# Toolbar icons
@icon(
    "frontend/src/assets/icons/toolbar-select.svg", angle=-30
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


@icon("frontend/src/assets/icons/toolbar-menu.svg")
def toolbar_menu(ctx):
    # Hamburger menu icon (three horizontal lines)
    y_positions = [0.25, 0.5, 0.75]
    x0, x1 = 0.2, 0.8
    for y in y_positions:
        ctx.move_to(x0, y)
        ctx.line_to(x1, y)
    stroke(ctx, 2)


@icon("frontend/src/assets/icons/toolbar-line.svg")
def toolbar_line(ctx):
    # Simple diagonal line
    ctx.move_to(0.2, 0.8)
    ctx.line_to(0.8, 0.2)
    stroke(ctx, 2)


@icon("frontend/src/assets/icons/toolbar-rectangle.svg")
def toolbar_rectangle(ctx):
    # Rectangle
    x0, x1 = 0.2, 0.8
    y0, y1 = 0.3, 0.7
    _draw_rect_outline(ctx, x0, x1, y0, y1)


@icon("frontend/src/assets/icons/toolbar-center-rectangle.svg")
def toolbar_center_rectangle(ctx):
    # Center-point rectangle: rectangle outline with center point marked
    x0, x1 = 0.2, 0.8
    y0, y1 = 0.3, 0.7
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2

    _draw_rect_outline(ctx, x0, x1, y0, y1)

    # Center point (filled dot)
    ctx.arc(cx, cy, px(2.5), 0, 2 * math.pi)
    ctx.fill()


@icon("frontend/src/assets/icons/toolbar-circle.svg")
def toolbar_circle(ctx):
    # Circle
    cx, cy = 0.5, 0.5
    r = 0.3
    ctx.arc(cx, cy, r, 0, 2 * math.pi)
    stroke(ctx, 2)


@icon("frontend/src/assets/icons/toolbar-arc.svg")
def toolbar_arc(ctx):
    # Arc
    cx, cy = 0.5, 0.5
    r = 0.3
    ctx.arc(cx, cy, r, math.pi, 2 * math.pi)
    stroke(ctx, 2)


@icon("frontend/src/assets/icons/toolbar-point.svg")
def toolbar_point(ctx):
    # Point (circle)
    cx, cy = 0.5, 0.5
    r = px(3)
    ctx.arc(cx, cy, r, 0, 2 * math.pi)
    ctx.fill()


@icon("frontend/src/assets/icons/toolbar-help.svg")
def toolbar_help(ctx):
    # Question mark
    cx, cy = 0.5, 0.5
    r = 0.25

    # Circle outline
    ctx.arc(cx, cy, r, 0, 2 * math.pi)
    stroke(ctx, 1.5)

    _question_mark(ctx, cx, cy, r)


@icon("frontend/src/assets/icons/feature-extrude.svg")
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

    # Arrow head
    arrow_size = 0.2
    ctx.move_to(arrow_end - arrow_size, arrow_y - arrow_size * 0.6)
    ctx.line_to(arrow_end, arrow_y)
    ctx.line_to(arrow_end - arrow_size, arrow_y + arrow_size * 0.6)
    stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/feature-revolve.svg")
def toolbar_revolve(ctx):
    # Revolve icon: a profile rectangle with a curved arrow indicating rotation
    # Base rectangle (profile)
    x0, x1 = 0.15, 0.40
    y0, y1 = 0.25, 0.75

    ctx.move_to(x0, y0)
    ctx.line_to(x1, y0)
    ctx.line_to(x1, y1)
    ctx.line_to(x0, y1)
    ctx.close_path()
    stroke(ctx, 1.5)

    # Curved arrow around the right side of the rectangle
    arc_radius = 0.28
    start_angle = math.radians(-90)
    end_angle = math.radians(60)

    ctx.arc(0.5, 0.5, arc_radius, start_angle, end_angle)
    stroke(ctx, 1.5)

    end_x = 0.5 + arc_radius * math.cos(end_angle)
    end_y = 0.5 + arc_radius * math.sin(end_angle)
    _arrowhead(ctx, end_x - 0.13, end_y + 0.08, math.degrees(end_angle) + 80, px(8))


@icon("frontend/src/assets/icons/feature-sweep.svg")
def toolbar_sweep(ctx):
    # Sweep icon: a profile rectangle swept along a curved path arrow
    # Profile rectangle at the start of the path
    x0, x1 = 0.12, 0.34
    y0, y1 = 0.18, 0.50
    ctx.move_to(x0, y0)
    ctx.line_to(x1, y0)
    ctx.line_to(x1, y1)
    ctx.line_to(x0, y1)
    ctx.close_path()
    stroke(ctx, 1.5)

    # Curved path the profile follows, from the rectangle down and to the right
    ctx.move_to(0.23, 0.50)
    ctx.curve_to(0.23, 0.80, 0.55, 0.85, 0.82, 0.70)
    stroke(ctx, 1.5)
    _arrowhead(ctx, 0.82, 0.70, -25, px(8))


@icon("frontend/src/assets/icons/feature-wrap.svg")
def toolbar_wrap(ctx):
    # Wrap icon: a cylinder seen from the side with a label band bent onto it
    x0, x1 = 0.25, 0.75
    y0, y1 = 0.18, 0.82
    # Cylinder silhouette: two sides, the top ellipse and the front bottom arc
    ctx.move_to(x0, y0)
    ctx.line_to(x0, y1)
    ctx.move_to(x1, y0)
    ctx.line_to(x1, y1)
    stroke(ctx, 1.5)
    for y, start, end in ((y0, 0, 2 * math.pi), (y1, 0, math.pi)):
        ctx.save()
        ctx.translate(0.5, y)
        ctx.scale(0.25, 0.07)
        ctx.arc(0, 0, 1, start, end)
        ctx.restore()
        stroke(ctx, 1.5)
    # The band: two parallel arcs across the front, curved like the surface
    for y in (0.42, 0.60):
        ctx.save()
        ctx.translate(0.5, y)
        ctx.scale(0.25, 0.07)
        ctx.arc(0, 0, 1, 0, math.pi)
        ctx.restore()
        stroke(ctx, 2.5)


@icon("frontend/src/assets/icons/feature-sketch.svg", angle=120)
def toolbar_sketch(ctx):
    _pencil(ctx)


@icon("frontend/src/assets/icons/toolbar-project.svg")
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


@icon("frontend/src/assets/icons/toolbar-fit-spline.svg")
def toolbar_fit_spline(ctx):
    """Interpolating spline: a smooth curve through its fit points."""
    ctx.move_to(0.12, 0.78)
    ctx.curve_to(0.35, 0.08, 0.65, 0.92, 0.88, 0.22)
    stroke(ctx, 2)
    for x, y in ((0.12, 0.78), (0.5, 0.5), (0.88, 0.22)):
        ctx.arc(px(x * 24), px(y * 24), px(3.6), 0, 2 * math.pi)
        ctx.fill()


@icon("frontend/src/assets/icons/toolbar-ellipse.svg")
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


@icon("frontend/src/assets/icons/toolbar-ngon.svg")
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


@icon("frontend/src/assets/icons/toolbar-offset.svg")
def toolbar_offset(ctx):
    # The source outline, and the dashed offset it will follow.
    ctx.rectangle(0.166667, 0.166667, 0.666666, 0.666666)
    stroke(ctx, 2)

    ctx.set_dash([px(2), px(1.5)])
    ctx.rectangle(0.333333, 0.333333, 0.333334, 0.333334)
    stroke(ctx, 1.5)
    ctx.set_dash([])


@icon("frontend/src/assets/icons/toolbar-split.svg")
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


@icon("frontend/src/assets/icons/toolbar-trim.svg")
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


@icon("frontend/src/assets/icons/toolbar-extend.svg")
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


@icon("frontend/src/assets/icons/toolbar-import-dxf.svg")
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


@icon("frontend/src/assets/icons/toolbar-spline.svg")
def toolbar_spline(ctx):
    # A cubic spline between its two control points.
    ctx.move_to(0.125, 0.791667)
    ctx.curve_to(0.125, 0.291667, 0.875, 0.708333, 0.875, 0.208333)
    stroke(ctx, 2)
    for x, y in ((0.125, 0.791667), (0.875, 0.208333)):
        ctx.arc(x, y, px(1.8), 0, 2 * math.pi)
        ctx.fill()
