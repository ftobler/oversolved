import math

import cairo

from icon_cairo import px, stroke


# ctx is from pycairo
# coordinates are normalized (0 to 1).
# stroke widths: 2 primary, 1.5 secondary, 1.0 accent.


def draw_dotted_line(ctx, x0, y0, x1, y1, num_dots):
    for i in range(num_dots):
        t0 = i / num_dots
        t1 = (i + 0.5) / num_dots
        ctx.move_to(x0 + (x1 - x0) * t0, y0 + (y1 - y0) * t0)
        ctx.line_to(x0 + (x1 - x0) * t1, y0 + (y1 - y0) * t1)
    stroke(ctx, 1.5)


def _draw_x(ctx):
    # X shape: two crossing diagonal lines.
    ctx.move_to(0.2, 0.2)
    ctx.line_to(0.8, 0.8)
    stroke(ctx, 2)
    ctx.move_to(0.8, 0.2)
    ctx.line_to(0.2, 0.8)
    stroke(ctx, 2)


def _draw_plane_grid(ctx, x0, y0, x1, y1, x2, y2, x3, y3):
    # Tilted 3x2 plane: perimeter, 2 vertical and 1 horizontal internal lines.
    # Corners are bottom-left, bottom-right, top-right, top-left (isometric view).
    ctx.move_to(x0, y0)
    ctx.line_to(x1, y1)
    ctx.line_to(x2, y2)
    ctx.line_to(x3, y3)
    ctx.close_path()
    stroke(ctx, 1.5)

    N = 2  # internal vertical lines for 3 columns
    for i in range(1, N):
        t = i / N
        left_x = x0 + (x3 - x0) * t
        left_y = y0 + (y3 - y0) * t
        right_x = x1 + (x2 - x1) * t
        right_y = y1 + (y2 - y1) * t
        ctx.move_to(left_x, left_y)
        ctx.line_to(right_x, right_y)
    stroke(ctx, 1.5)

    M = 2  # internal horizontal line for 2 rows
    for i in range(1, M):
        t = i / M
        bottom_x = x0 + (x1 - x0) * t
        bottom_y = y0 + (y1 - y0) * t
        top_x = x3 + (x2 - x3) * t
        top_y = y3 + (y2 - y3) * t
        ctx.move_to(bottom_x, bottom_y)
        ctx.line_to(top_x, top_y)
    stroke(ctx, 1.5)


def _arrowhead(ctx, x, y, angle, size):
    """Draw a filled arrowhead at (x, y) pointing at angle (degrees). Uses size for the head length."""
    rad = math.radians(angle)
    # Arrowhead points: tip, left, right
    tip = (x, y)
    left = (
        x + size * math.cos(rad + math.radians(150)),
        y + size * math.sin(rad + math.radians(150)),
    )
    right = (
        x + size * math.cos(rad - math.radians(150)),
        y + size * math.sin(rad - math.radians(150)),
    )
    ctx.move_to(*tip)
    ctx.line_to(*left)
    ctx.line_to(*right)
    ctx.close_path()
    ctx.fill()


def _draw_arrow(ctx, x0, y0, x1, y1, arr):
    """Draw a dimension arrow from (x0, y0) to (x1, y1) with arrowheads at both ends."""
    # Draw main line (between arrowhead tips)
    dx, dy = x1 - x0, y1 - y0
    length = math.hypot(dx, dy)
    if length == 0:
        return
    ux, uy = dx / length, dy / length
    # Shorten line so arrowheads are outside
    start_x = x0 + ux * (arr / 2)
    start_y = y0 + uy * (arr / 2)
    end_x = x1 - ux * (arr / 2)
    end_y = y1 - uy * (arr / 2)
    ctx.move_to(start_x, start_y)
    ctx.line_to(end_x, end_y)
    stroke(ctx, 1.5)

    # Arrowheads
    angle0 = math.degrees(math.atan2(uy, ux))
    _arrowhead(ctx, x0, y0, angle0 + 180, arr)
    _arrowhead(ctx, x1, y1, angle0, arr)


def _draw_arc_arrow(ctx, cx, cy, r, start_deg, end_deg, arr):
    """Draw an angular dimension arc from start_deg to end_deg (increasing angle)
    with an arrowhead at each end, tangent to the arc and pointing outward at the
    legs it measures."""
    a0, a1 = math.radians(start_deg), math.radians(end_deg)
    # Shorten the arc so the heads sit outside the stroke, as the straight arrow
    # does, but never eat a short arc whole: a 45 degree span barely has room for
    # the two heads, so it is drawn tip to tip.
    inset = (arr / 2) / r
    if a1 - a0 <= 4 * inset:
        inset = 0
    ctx.arc(cx, cy, r, a0 + inset, a1 - inset)
    stroke(ctx, 1.5)

    sx, sy = cx + r * math.cos(a0), cy + r * math.sin(a0)
    ex, ey = cx + r * math.cos(a1), cy + r * math.sin(a1)
    # Outward at the start is the reverse of the travel tangent; outward at the
    # end is the travel tangent itself.
    _arrowhead(ctx, sx, sy, math.degrees(a0) - 90, arr)
    _arrowhead(ctx, ex, ey, math.degrees(a1) + 90, arr)


def _draw_rect_outline(ctx, x0, x1, y0, y1):
    """Draw a rectangle outline from (x0, y0) to (x1, y1)."""
    ctx.move_to(x0, y0)
    ctx.line_to(x1, y0)
    ctx.line_to(x1, y1)
    ctx.line_to(x0, y1)
    ctx.close_path()
    stroke(ctx, 2)


def _pencil(ctx):
    # Sketch/pencil icon (horizontal)
    # Pencil shaft
    x0, y0 = 0.15, 0.5
    x1, y1 = 0.85, 0.5

    # Draw pencil shaft as a rectangle
    shaft_thickness = 0.25
    tip_size = 0.25
    ctx.move_to(x0, y0 - shaft_thickness / 2)
    ctx.line_to(x1 - tip_size, y1 - shaft_thickness / 2)
    ctx.line_to(x1 - tip_size, y1 + shaft_thickness / 2)
    ctx.line_to(x0, y0 + shaft_thickness / 2)
    ctx.close_path()
    stroke(ctx, 2)

    # Pencil tip (small triangle at the right end)
    tip_thickness = shaft_thickness
    ctx.move_to(x1, y1)
    ctx.line_to(x1 - tip_size, y1 - tip_thickness * 0.5)
    ctx.line_to(x1 - tip_size, y1 + tip_thickness * 0.5)
    ctx.close_path()
    ctx.stroke()


def _copy_icon_back_rect(ctx, bx0, by0, bx1, by1, fx0, fy0, fx1, fy1):
    """Draw the back rectangle of a copy icon, clipped by the front rectangle.
    Only the portions of the back rect not covered by the front rect are drawn."""
    # Visible: left edge top portion (by0 → fy0), top edge, right edge, bottom edge right portion (fx1 → bx1)
    ctx.move_to(bx0, fy0)
    ctx.line_to(bx0, by0)
    ctx.line_to(bx1, by0)
    ctx.line_to(bx1, by1)
    ctx.line_to(fx1, by1)
    stroke(ctx, 1.5)


def _draw_iso_cube(ctx, cx, cy, radius):
    """One isometric cube outline, the glyph the part and import icons share.

    `radius` is the hexagon's half-width, so the cube spans 2*radius across and
    the same down; the three visible edges meet at its centre.
    """
    top = (cx, cy - radius)
    top_right = (cx + radius, cy - radius / 2)
    bottom_right = (cx + radius, cy + radius / 2)
    bottom = (cx, cy + radius)
    bottom_left = (cx - radius, cy + radius / 2)
    top_left = (cx - radius, cy - radius / 2)

    ctx.move_to(*top)
    for point in (top_right, bottom_right, bottom, bottom_left, top_left):
        ctx.line_to(*point)
    ctx.close_path()
    stroke(ctx, 1.5)

    for point in (top_right, bottom_right, top_left):
        ctx.move_to(cx, cy)
        ctx.line_to(*point)
    stroke(ctx, 1.2)


def _part_cube(ctx, cx=0.5, cy=0.45, radius=0.3, outline=2.0, inner=1.5):
    """The part icon's isometric box, as the Parts tree draws a part.

    `radius` is the hexagon's half-width; the outline is the box silhouette and
    the three inner edges meet at the centre. Delete Part and Split draw this
    same box so the three always read as one object.
    """
    top = (cx, cy - radius)
    top_right = (cx + radius, cy - radius / 2)
    bottom_right = (cx + radius, cy + radius / 2)
    bottom = (cx, cy + radius)
    bottom_left = (cx - radius, cy + radius / 2)
    top_left = (cx - radius, cy - radius / 2)

    ctx.move_to(*top)
    for point in (top_right, bottom_right, bottom, bottom_left, top_left):
        ctx.line_to(*point)
    ctx.close_path()
    stroke(ctx, outline)

    for point in (top_right, bottom, top_left):
        ctx.move_to(cx, cy)
        ctx.line_to(*point)
    stroke(ctx, inner)


def _face_quad_path(ctx, dx=0.0, dy=0.0):
    """The Move Face face, a parallelogram in perspective, as a path only.

    Move Face and Delete Face both draw this face; the caller strokes it.
    """
    ctx.move_to(0.18 + dx, 0.62 + dy)
    ctx.line_to(0.58 + dx, 0.72 + dy)
    ctx.line_to(0.82 + dx, 0.44 + dy)
    ctx.line_to(0.42 + dx, 0.34 + dy)
    ctx.close_path()


def _delete_badge(ctx, cx=0.78, cy=0.78, r=0.19):
    """The delete mark laid on a thing: a circle with an X inside.

    Sized to be read first; it may touch or slightly overlap its base (the
    user's call: a bold badge over a clear gap).
    """
    ctx.arc(cx, cy, r, 0, 2 * math.pi)
    stroke(ctx, 1.5)
    arm = r * 0.45
    ctx.move_to(cx - arm, cy - arm)
    ctx.line_to(cx + arm, cy + arm)
    ctx.move_to(cx + arm, cy - arm)
    ctx.line_to(cx - arm, cy + arm)
    stroke(ctx, 1.5)


def _draw_dash_dot_line(ctx, x0, y0, x1, y1, dash=0.13, gap=0.05, width=1.0):
    """A drafting centre line: long dash, gap, dot, gap, repeated.

    Every mark is drawn with a round cap, and all lengths here are what shows:
    a dash's cap is inside its `dash`, and the dot is a near-zero stroke whose
    cap makes a round dot one line width across, centred between equal gaps.
    The line starts and ends on a long dash; `gap` is the smallest gap, the
    actual one stretches so the marks fill the line exactly. A line too short
    for one dash, dot, dash is drawn solid.
    """
    length = math.hypot(x1 - x0, y1 - y0)
    if length == 0:
        return
    ux, uy = (x1 - x0) / length, (y1 - y0) / length
    dot = px(width)
    cap = dot / 2

    def point(t):
        return x0 + ux * t, y0 + uy * t

    # `count` dot slots between `count + 1` dashes; the gaps take the rest.
    count = int((length - dash) // (dash + dot + 2 * gap))
    ctx.save()
    ctx.set_line_cap(cairo.LineCap.ROUND)
    if count < 1:
        ctx.move_to(*point(cap))
        ctx.line_to(*point(length - cap))
        stroke(ctx, width)
        ctx.restore()
        return
    gap = (length - (count + 1) * dash - count * dot) / (2 * count)
    t = 0.0
    for _ in range(count):
        ctx.move_to(*point(t + cap))
        ctx.line_to(*point(t + dash - cap))
        t += dash + gap
        centre = t + dot / 2
        ctx.move_to(*point(centre))
        ctx.line_to(*point(centre + dot * 0.01))
        t += dot + gap
    ctx.move_to(*point(t + cap))
    ctx.line_to(*point(length - cap))
    stroke(ctx, width)
    ctx.restore()


def _chevron(ctx, tip_x, tip_y, angle, size, width=1.5):
    """An open arrowhead: two strokes meeting at the tip, pointing along `angle`
    (degrees, screen space). The extrude, revolve and sweep icons share it, so
    their arrows read as one family.
    """
    rad = math.radians(angle)
    cos_a, sin_a = math.cos(rad), math.sin(rad)

    def back(side):
        # A point `size` back along the travel and 0.6 * size to one side.
        bx = -size
        by = side * size * 0.6
        return tip_x + cos_a * bx - sin_a * by, tip_y + sin_a * bx + cos_a * by

    # One polyline through the tip, so the line join shapes the point.
    ctx.move_to(*back(-1))
    ctx.line_to(tip_x, tip_y)
    ctx.line_to(*back(1))
    stroke(ctx, width)


# ─── Pattern icons ───

# One box for every pattern icon. The copies are 1.5 outlines; the filled source
# is drawn to the copies' outer edge, so it reads the same size instead of a
# stroke width smaller. The size is set by the tightest icon, the linear row of
# three, which must still show its path between the boxes.
PATTERN_BOX = 0.14
PATTERN_BOX_STROKE = 1.5


def _pattern_box_outer():
    return PATTERN_BOX + px(PATTERN_BOX_STROKE)


def _pattern_box(ctx, cx, cy, source):
    """One patterned box centred at (cx, cy): the source filled, a copy outlined."""
    if source:
        side = _pattern_box_outer()
        ctx.rectangle(cx - side / 2, cy - side / 2, side, side)
        ctx.fill()
    else:
        # A mitred outline keeps square outer corners, like the filled source;
        # the default round join would round the copies' corners only.
        ctx.save()
        ctx.set_line_join(cairo.LineJoin.MITER)
        ctx.rectangle(cx - PATTERN_BOX / 2, cy - PATTERN_BOX / 2, PATTERN_BOX, PATTERN_BOX)
        stroke(ctx, PATTERN_BOX_STROKE)
        ctx.restore()


def _stroke_outside_boxes(ctx, points, centres, width=1.2, clearance=None):
    """Stroke a sampled path, leaving it out wherever it is inside a box.

    `points` is the path as a polyline, `centres` the pattern boxes on it. A
    sample inside a box's outer square plus `clearance` is dropped, so the path
    stops at every box edge and resumes after it: each box cuts the path
    instead of the path running through it. Pure geometry, so the SVG stays a
    plain vector mask.
    """
    if clearance is None:
        clearance = px(1)
    half = _pattern_box_outer() / 2 + clearance

    def outside(point):
        return all(abs(point[0] - x) > half or abs(point[1] - y) > half for x, y in centres)

    run: list[tuple[float, float]] = []
    for point in points:
        if outside(point):
            run.append(point)
            continue
        if len(run) >= 2:
            ctx.move_to(*run[0])
            for p in run[1:]:
                ctx.line_to(*p)
        run = []
    if len(run) >= 2:
        ctx.move_to(*run[0])
        for p in run[1:]:
            ctx.line_to(*p)
    stroke(ctx, width)


def _trashcan(ctx):
    """Icon for Delete context menu entry: trash can."""
    # Body of trash can
    ctx.move_to(0.3, 0.35)
    ctx.line_to(0.35, 0.8)
    ctx.line_to(0.65, 0.8)
    ctx.line_to(0.7, 0.35)
    ctx.close_path()
    stroke(ctx, 1.5)

    # Lid
    ctx.move_to(0.22, 0.35)
    ctx.line_to(0.78, 0.35)
    stroke(ctx, 1.5)

    # Handle on lid
    ctx.move_to(0.4, 0.35)
    ctx.line_to(0.4, 0.25)
    ctx.line_to(0.6, 0.25)
    ctx.line_to(0.6, 0.35)
    stroke(ctx, 1.5)


def _rotation_arc(ctx, cx, cy, r, start_deg=-60, end_deg=170, arr=None):
    """Open arc with an arrowhead at its end: the 'rotates' glyph."""
    if arr is None:
        arr = px(5)
    a0, a1 = math.radians(start_deg), math.radians(end_deg)
    ctx.arc(cx, cy, r, a0, a1)
    stroke(ctx, 1.5)
    ex = cx + r * math.cos(a1)
    ey = cy + r * math.sin(a1)
    # Arrowhead along the arc tangent (cairo sweeps clockwise on screen).
    _arrowhead(ctx, ex, ey, math.degrees(a1) + 90, arr)


def _gear(ctx, cx, cy, tip, root, teeth=8, turn_deg=0.0, width=1.25):
    """A gear outline with a filled hub dot.

    `tip` and `root` are the radii at the tooth tops and between the teeth. One
    tooth points along `turn_deg` (degrees, screen space).
    """
    pitch = 2 * math.pi / teeth
    # Half widths of a tooth in pitches: narrower at the tip than at the root,
    # so the flanks lean in and a mating tooth has room.
    corners = ((root, -0.29), (tip, -0.17), (tip, 0.17), (root, 0.29))
    for tooth in range(teeth):
        for r, offset in corners:
            angle = math.radians(turn_deg) + (tooth + offset) * pitch
            ctx.line_to(cx + r * math.cos(angle), cy + r * math.sin(angle))
    ctx.close_path()
    stroke(ctx, width)

    ctx.arc(cx, cy, 0.055, 0, 2 * math.pi)
    ctx.fill()


def _question_mark(ctx, cx, cy, r):
    """The hook and dot of a question mark inside a circle of radius r."""
    ctx.arc(cx, cy + r * 0.4, px(2), 0, 2 * math.pi)
    ctx.fill()

    ctx.move_to(cx - r * 0.2, cy - r * 0.15)
    ctx.line_to(cx - r * 0.2, cy - r * 0.35)
    ctx.arc(cx, cy - r * 0.35, r * 0.2, math.pi, 0)
    ctx.line_to(cx + r * 0.2, cy - r * 0.05)
    stroke(ctx, 1.5)
