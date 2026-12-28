import math

from icon_cairo import icon, px, stroke

from .helpers import _arrowhead, _draw_arrow, _draw_x, _page, _part_cube


@icon("app/src/assets/icons/viewport-reset.svg")
def viewport_reset(ctx):
    # Square outline
    m = 0.12
    ctx.move_to(m, m)
    ctx.line_to(1 - m, m)
    ctx.line_to(1 - m, 1 - m)
    ctx.line_to(m, 1 - m)
    ctx.close_path()
    stroke(ctx, 1.5)

    n = m + 0.05
    _draw_arrow(ctx, n, 0.5, 1 - n, 0.5, px(6))


@icon("app/src/assets/icons/measurement.svg", angle=90)
def measurement(ctx):
    # Ruler icon with tick marks (centered)
    x_start, x_end = 0.12, 0.87

    # Ruler body (centered, rectangular outline)
    y_top, y_bottom = 0.35, 0.65
    ctx.move_to(x_start, y_top)
    ctx.line_to(x_end, y_top)
    ctx.line_to(x_end, y_bottom)
    ctx.line_to(x_start, y_bottom)
    ctx.close_path()
    stroke(ctx, 1.5)

    # Tick marks (ruler scale) - 4 equal ticks
    tick_positions = [0.25, 0.4167, 0.5833, 0.75]
    tick_height = 0.18

    for x in tick_positions:
        ctx.move_to(x, y_top)
        ctx.line_to(x, y_top + tick_height)
        stroke(ctx, 1.5)


@icon("app/src/assets/icons/dialog-ok.svg")
def dialog_ok(ctx):
    # Checkmark
    ctx.move_to(0.15, 0.5)
    ctx.line_to(0.4, 0.75)
    ctx.line_to(0.85, 0.25)
    stroke(ctx, 2)


@icon("app/src/assets/icons/dialog-cancel.svg")
def dialog_cancel(ctx):
    _draw_x(ctx)


@icon("app/src/assets/icons/dimension-flip.svg")
def dimension_flip(ctx):
    """Flip side of a dimension: two parallel diagonal strokes with opposed half
    arrowheads, point-symmetric about the centre, after the user's sketch."""
    r = math.sqrt(0.5)
    d = (r, -r)  # along the strokes, lower left to upper right (y runs down)
    n = (-r, -r)  # across them, towards the upper left
    offset, half_len, head_len, barb = 0.09, 0.45, 0.22, 0.13
    shaft_half = px(2) / 2

    def half_arrow(sign):
        # sign +1 is the upper stroke (head at its upper-right tip), -1 the
        # lower one (head at its lower-left tip); the barb always sits on the
        # outer side, away from the other stroke.
        cx = 0.5 + sign * offset * n[0]
        cy = 0.5 + sign * offset * n[1]
        tip = (cx + sign * half_len * d[0], cy + sign * half_len * d[1])
        base = (tip[0] - sign * head_len * d[0], tip[1] - sign * head_len * d[1])
        tail = (cx - sign * half_len * d[0], cy - sign * half_len * d[1])
        ctx.move_to(*tail)
        ctx.line_to(*base)
        stroke(ctx, 2)
        # The head's inner edge carries on from the shaft's inner edge, so the
        # stroke and its barb read as one half arrow.
        ctx.move_to(*tip)
        ctx.line_to(base[0] - sign * shaft_half * n[0], base[1] - sign * shaft_half * n[1])
        ctx.line_to(base[0] + sign * barb * n[0], base[1] + sign * barb * n[1])
        ctx.close_path()
        ctx.fill()

    half_arrow(1)
    half_arrow(-1)


@icon("app/src/assets/icons/direction-reverse.svg")
def direction_reverse(ctx):
    """Reverse a length's direction: an arrow up beside an arrow down."""
    head = px(7)
    for x, tip, tail in ((0.32, 0.14, 0.74), (0.68, 0.86, 0.26)):
        towards = math.copysign(1, tip - tail)
        ctx.move_to(x, tail)
        ctx.line_to(x, tip - towards * head / 2)
        stroke(ctx, 1.5)
        _arrowhead(ctx, x, tip, towards * 90, head)


@icon("app/src/assets/icons/angle-add-90.svg")
def angle_add_90(ctx):
    """Add 90 degrees to an angle: a clockwise turn, its first half dotted."""
    r = 0.34
    base, tip = 38, 74
    # The stroke stops inside the head, which lies along the arc's chord, so the
    # tip stays sharp on so tight a curve.
    ctx.arc(0.5, 0.5, r, math.radians(-112), math.radians(base + 6))
    stroke(ctx, 1.5)
    chord = 2 * r * math.sin(math.radians((tip - base) / 2))
    x, y = 0.5 + r * math.cos(math.radians(tip)), 0.5 + r * math.sin(math.radians(tip))
    _arrowhead(ctx, x, y, (base + tip) / 2 + 90, chord / math.cos(math.radians(30)))
    # The dots carry the circle on from the head back to the start.
    for deg in (106, 133, 160, 187, 214):
        a = math.radians(deg)
        ctx.arc(0.5 + r * math.cos(a), 0.5 + r * math.sin(a), px(1.0), 0, 2 * math.pi)
        ctx.fill()


@icon("app/src/assets/icons/angle-reset.svg")
def angle_reset(ctx):
    """Set an angle back to 0: a swing that lands on the zero line.

    The line is what tells it from undo and from the add-90 turn, which are both
    a bare curved arrow at the size of a field button.
    """
    zero_y = 0.8
    ctx.move_to(0.1, zero_y)
    ctx.line_to(0.9, zero_y)
    stroke(ctx, 1.5)
    # The swing turns about the line's left end; its tip touches the line's top.
    cx, cy, r = 0.12, zero_y - px(1.5) / 2, 0.64
    base = -19
    # As in add-90, the stroke stops inside a head that lies along the chord.
    ctx.arc(cx, cy, r, math.radians(-84), math.radians(base + 3))
    stroke(ctx, 1.5)
    chord = 2 * r * math.sin(math.radians(-base / 2))
    _arrowhead(ctx, cx + r, cy, base / 2 + 90, chord / math.cos(math.radians(30)))


@icon("app/src/assets/icons/bug-report.svg")
def bug_report(ctx):
    """Icon for Report a bug: a beetle silhouette, so the card's white tint
    reads the same as every feature icon beside it."""
    cx, cy, rx, ry = 0.5, 0.60, 0.17, 0.22
    k = 0.5523

    # Body: a vertical oval from head to tail, drawn as four bezier quarters.
    ctx.move_to(cx, cy - ry)
    ctx.curve_to(cx + rx * k, cy - ry, cx + rx, cy - ry * k, cx + rx, cy)
    ctx.curve_to(cx + rx, cy + ry * k, cx + rx * k, cy + ry, cx, cy + ry)
    ctx.curve_to(cx - rx * k, cy + ry, cx - rx, cy + ry * k, cx - rx, cy)
    ctx.curve_to(cx - rx, cy - ry * k, cx - rx * k, cy - ry, cx, cy - ry)
    ctx.close_path()
    stroke(ctx, 1.5)

    # The wing split keeps the oval from reading as a plain disc at 20px; a thin
    # line leaves the body's fill area open at icon size.
    ctx.move_to(cx, 0.42)
    ctx.line_to(cx, 0.78)
    stroke(ctx, 1.0)

    # Head, filled so it stays a separate lobe from the body, and big enough
    # that a 20px card still shows two shapes rather than one blob.
    ctx.arc(cx, 0.30, 0.07, 0, 2 * math.pi)
    ctx.fill()

    # Antennae.
    for x_end in (0.38, 0.62):
        ctx.move_to(cx + (x_end - cx) * 0.5, 0.24)
        ctx.line_to(x_end, 0.13)
    stroke(ctx, 1.5)

    # Three legs a side, splayed from the body's own edge.
    for start, end in (
        ((0.36, 0.49), (0.22, 0.42)),
        ((0.33, 0.60), (0.19, 0.60)),
        ((0.36, 0.71), (0.22, 0.79)),
        ((0.64, 0.49), (0.78, 0.42)),
        ((0.67, 0.60), (0.81, 0.60)),
        ((0.64, 0.71), (0.78, 0.79)),
    ):
        ctx.move_to(*start)
        ctx.line_to(*end)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/icon-eye.svg")
def icon_eye(ctx):
    """Icon for Eye symbol: visible state."""
    x = 0.5
    y = 0.3
    r = 0.4
    angle = 0.15

    # Eye outline bottom half
    ctx.arc(x, y, r, math.pi * angle, math.pi * (1 - angle))
    stroke(ctx, 1.5)

    # Eye outline top half
    ctx.arc(x, 1 - y, r, math.pi * (1 + angle), math.pi * (1 - (1 + angle)))
    stroke(ctx, 1.5)

    # Pupil (small filled circle)
    pup_r = 0.1
    ctx.arc(0.5, 0.5, pup_r, 0, 2 * math.pi)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/icon-eye-off.svg")
def icon_eye_off(ctx):
    """Icon for Eye with strikethrough: hidden state, with eyelids."""
    x = 0.5
    y = 0.3
    r = 0.4
    angle = 0.15
    eyelid_angle = 0.25
    eyelid_len = 0.15

    # Eye outline bottom half
    ctx.arc(x, y, r, math.pi * angle, math.pi * (1 - angle))
    stroke(ctx, 1.5)

    # Strikethrough line
    strike = 0.25
    ctx.move_to(strike, strike)
    ctx.line_to(1 - strike, 1 - strike)
    stroke(ctx, 1.0)

    # Eyelids: small lines at the arc, parametric
    n_lids = 5
    arc_start = math.pi * eyelid_angle
    arc_end = math.pi * (1 - eyelid_angle)
    for i in range(n_lids):
        t = i / (n_lids - 1) if n_lids > 1 else 0.5
        theta = arc_start + (arc_end - arc_start) * t
        # Start point on arc
        px0 = x + r * math.cos(theta)
        py0 = y + r * math.sin(theta)
        # Outward normal direction
        nx = math.cos(theta)
        ny = math.sin(theta)
        # End point (short line outward)
        px1 = px0 + eyelid_len * nx
        py1 = py0 + eyelid_len * ny
        ctx.move_to(px0, py0)
        ctx.line_to(px1, py1)
        stroke(ctx, 1.5)


@icon("app/src/assets/icons/icon-upload.svg")
def icon_upload(ctx):
    """Icon for Upload: upward arrow from a bracket."""
    # Left bracket
    box_top = 0.65
    box_bottom = 0.8
    box_left = 0.25
    box_right = 1 - box_left
    ctx.move_to(box_left, box_top)
    ctx.line_to(box_left, box_bottom)
    ctx.line_to(box_right, box_bottom)
    ctx.line_to(box_right, box_top)
    stroke(ctx, 1.5)

    # Upward arrow
    ctx.move_to(0.5, 0.35)
    ctx.line_to(0.5, 0.6)
    stroke(ctx, 1.5)
    _arrowhead(ctx, 0.5, 0.20, -90, px(6))


@icon("app/src/assets/icons/icon-download.svg", angle=180)
def icon_download(ctx):
    """Icon for Download: downward arrow from a bracket (flipped upload)."""
    icon_upload(ctx)


@icon("app/src/assets/icons/assembly.svg")
def assembly(ctx):
    """An assembly document: three equal part boxes as a standing L, one on top
    of the corner box and one in front of it to the right."""
    r = 0.25
    # Centres the L, whose span is -1..2 across and -2..1.5 down in box units.
    cx, cy = 0.5 - r / 2, 0.5 + r / 4

    def trace(*points):
        ctx.move_to(cx + points[0][0] * r, cy + points[0][1] * r)
        for x, y in points[1:]:
            ctx.line_to(cx + x * r, cy + y * r)

    # One silhouette, no hidden edges. Lighter than the part icon's 2: at that
    # width boxes this small clog at 18 px.
    trace((0, -2), (1, -1.5), (1, -0.5), (2, 0), (2, 1), (1, 1.5), (0, 1), (-1, 0.5), (-1, -1.5))
    ctx.close_path()
    stroke(ctx, 1.5)

    trace((-1, -1.5), (0, -1), (1, -1.5))
    trace((0, -1), (0, 1))
    trace((-1, -0.5), (0, 0), (1, -0.5))
    trace((0, 0), (1, 0.5), (2, 0))
    trace((1, 0.5), (1, 1.5))
    stroke(ctx, 1.25)


@icon("app/src/assets/icons/import-assembly.svg")
def import_assembly(ctx):
    """Icon for importing a STEP as an assembly: one part sitting in a holder."""
    _part_cube(ctx, 0.5, 0.37, 0.21, outline=1.5, inner=1.2)
    # The holder is the assembly: a bracket under the part, the upload glyph's
    # shape so a container reads as a container rather than as a second part.
    ctx.move_to(0.2, 0.64)
    ctx.line_to(0.2, 0.84)
    ctx.line_to(0.8, 0.84)
    ctx.line_to(0.8, 0.64)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/import-assembly-parts.svg")
def import_assembly_parts(ctx):
    """Icon for importing a STEP as a part per solid: several parts in a holder."""
    for cx in (0.18, 0.5, 0.82):
        _part_cube(ctx, cx, 0.37, 0.115, outline=1.5, inner=1.2)
    ctx.move_to(0.14, 0.64)
    ctx.line_to(0.14, 0.84)
    ctx.line_to(0.86, 0.84)
    ctx.line_to(0.86, 0.64)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/import-file.svg")
def import_file(ctx):
    """Icon for the workspace import menu's Import file: one sheet, with an
    arrow coming down into it, so the three import sources share the arrow and
    differ only in what they bring in."""
    _page(ctx, 0.22, 0.12, 0.78, 0.88, 0.2)
    ctx.move_to(0.5, 0.36)
    ctx.line_to(0.5, 0.64)
    stroke(ctx, 1.5)
    _arrowhead(ctx, 0.5, 0.74, 90, px(5))


@icon("app/src/assets/icons/import-folder.svg")
def import_folder(ctx):
    """Icon for Import folder: a folder with its tab, the same arrow inside."""
    ctx.move_to(0.1, 0.82)
    ctx.line_to(0.1, 0.18)
    ctx.line_to(0.4, 0.18)
    ctx.line_to(0.48, 0.28)
    ctx.line_to(0.9, 0.28)
    ctx.line_to(0.9, 0.82)
    ctx.close_path()
    stroke(ctx, 1.5)

    ctx.move_to(0.5, 0.4)
    ctx.line_to(0.5, 0.6)
    stroke(ctx, 1.5)
    _arrowhead(ctx, 0.5, 0.7, 90, px(5))


@icon("app/src/assets/icons/import-archive.svg")
def import_archive(ctx):
    """Icon for Open archive: the sheet with a zipper down its middle, the
    common mark of a zip file, and a pull at the zipper's foot."""
    _page(ctx, 0.22, 0.12, 0.78, 0.88, 0.2)
    # Teeth alternate sides edge to edge from the sheet's top, so they read as
    # one zipper rather than as loose dashes.
    tooth_w, tooth_h = px(3), px(2)
    for i in range(5):
        x = 0.5 - tooth_w if i % 2 == 0 else 0.5
        ctx.rectangle(x, 0.12 + i * tooth_h, tooth_w, tooth_h)
        ctx.fill()
    ctx.rectangle(0.42, 0.58, 0.16, 0.18)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/exit-sketch.svg")
def exit_sketch(ctx):
    """Icon for Exit sketch context menu entry: simple X cross."""
    _draw_x(ctx)


@icon("app/src/assets/icons/dots.svg")
def icon_dots(ctx):
    """Icon for Dots: three vertical dots."""
    ctx.arc(0.5, 0.2, 0.1, 0, 2 * math.pi)
    ctx.fill()
    ctx.arc(0.5, 0.5, 0.1, 0, 2 * math.pi)
    ctx.fill()
    ctx.arc(0.5, 0.8, 0.1, 0, 2 * math.pi)
    ctx.fill()


@icon("app/src/assets/icons/status-warning.svg")
def status_warning(ctx):
    """Warning triangle for a solver mark. Single ink like every icon: the
    status card's CSS colours it with the warning text beside it."""
    ctx.move_to(0.5, 0.14)
    ctx.line_to(0.94, 0.84)
    ctx.line_to(0.06, 0.84)
    ctx.close_path()
    stroke(ctx, 1.5)

    ctx.move_to(0.5, 0.38)
    ctx.line_to(0.5, 0.62)
    stroke(ctx, 2)

    ctx.arc(0.5, 0.73, px(2), 0, 2 * math.pi)
    ctx.fill()


@icon("app/src/assets/icons/status-error.svg")
def status_error(ctx):
    """Error disc for a solver mark. Single ink like every icon: the status
    card's CSS colours it with the error text beside it."""
    ctx.arc(0.5, 0.5, 0.4, 0, 2 * math.pi)
    stroke(ctx, 1.5)

    ctx.move_to(0.5, 0.28)
    ctx.line_to(0.5, 0.56)
    stroke(ctx, 2)

    ctx.arc(0.5, 0.69, px(2), 0, 2 * math.pi)
    ctx.fill()


@icon("app/src/assets/icons/status-info.svg")
def status_info(ctx):
    """Info disc for a status message. The same single-ink disc family as the
    error and warning marks, so the toast's CSS supplies the level colour."""
    ctx.arc(0.5, 0.5, 0.4, 0, 2 * math.pi)
    stroke(ctx, 1.5)

    ctx.move_to(0.5, 0.42)
    ctx.line_to(0.5, 0.69)
    stroke(ctx, 2)

    ctx.arc(0.5, 0.30, px(2), 0, 2 * math.pi)
    ctx.fill()


@icon("app/src/assets/icons/status-success.svg")
def status_success(ctx):
    """Success disc for a completed action: a check inside the same disc the
    other status icons use."""
    ctx.arc(0.5, 0.5, 0.4, 0, 2 * math.pi)
    stroke(ctx, 1.5)

    ctx.move_to(0.31, 0.51)
    ctx.line_to(0.44, 0.64)
    ctx.line_to(0.69, 0.37)
    stroke(ctx, 2)


@icon("app/src/assets/icons/rename.svg")
def icon_rename(ctx):
    """Icon for Rename: a text cursor"""
    top = 0.2  # y coordinate of top of cursor
    serif_len = 0.15
    serif_short = 0.027
    serif_offset = 0.02

    bot = 1 - top
    ctx.move_to(0.5, top + serif_offset)
    ctx.line_to(0.5, bot - serif_offset)
    stroke(ctx, 1.5)
    # serif at top and bottom
    for a in [-1, 1]:
        ctx.move_to(0.5 + a * serif_len,   top)
        ctx.line_to(0.5 + a * serif_short, top)
        ctx.move_to(0.5 + a * serif_len,   bot)
        ctx.line_to(0.5 + a * serif_short, bot)
        stroke(ctx, 1.5)
