import math

from icon_cairo import icon, px, stroke

from .helpers import (
    _arrowhead,
    _copy_icon_back_rect,
    _draw_plane_grid,
    _pencil,
    _trashcan,
    draw_dotted_line,
)


@icon("frontend/src/assets/icons/context-edit.svg", angle=120)
def context_edit(ctx):
    _pencil(ctx)


@icon("frontend/src/assets/icons/context-color.svg")
def context_color(ctx):
    """Icon for Color: a paint drop, not the pencil, because colour is a
    property of the body rather than an edit of its geometry."""
    ctx.move_to(0.5, 0.12)
    ctx.curve_to(0.58, 0.30, 0.80, 0.46, 0.80, 0.63)
    ctx.arc(0.5, 0.63, 0.30, 0, math.pi)
    ctx.curve_to(0.20, 0.46, 0.42, 0.30, 0.5, 0.12)
    ctx.close_path()
    stroke(ctx, 1.5)

    # The shine is what separates a paint drop from a plain teardrop.
    ctx.arc(0.38, 0.60, 0.10, math.radians(190), math.radians(255))
    stroke(ctx, 1.0)


@icon("frontend/src/assets/icons/feature-origin.svg")
def feature_origin(ctx):
    # Origin point icon: larger filled circle
    cx, cy = 0.5, 0.5
    R = px(4)  # 20% larger than toolbar-point
    ctx.arc(cx, cy, R, 0, 2 * math.pi)
    stroke(ctx, 1.5)

    # Origin point icon: smaller filled circle
    r = R / 3
    ctx.arc(cx, cy, r, 0, 2 * math.pi)
    ctx.fill()


@icon("frontend/src/assets/icons/feature-plane.svg")
def feature_plane(ctx):
    # Plane icon: 3D tilted 3x2 grid (isometric-like view)
    _draw_plane_grid(ctx, 0.2, 0.7, 0.8, 0.65, 0.75, 0.2, 0.15, 0.25)


@icon("frontend/src/assets/icons/feature-section.svg")
def feature_section(ctx):
    # A part cut by a plane: the cube's silhouette with the cutting line across
    # it, so the card reads as a view of the model, not as a feature that built
    # it.
    ctx.move_to(0.5, 0.18)
    ctx.line_to(0.78, 0.32)
    ctx.line_to(0.78, 0.6)
    ctx.line_to(0.5, 0.74)
    ctx.line_to(0.22, 0.6)
    ctx.line_to(0.22, 0.32)
    ctx.close_path()
    stroke(ctx, 1.5)

    # The plane runs past both sides of the cube, the way a section cut does.
    ctx.move_to(0.14, 0.5)
    ctx.line_to(0.86, 0.62)
    stroke(ctx, 2)


@icon("frontend/src/assets/icons/feature-variable.svg")
def feature_variable(ctx):
    # Variable icon: an italic "x" (left) and an "=" sign (right): x = ...
    # x: two crossing diagonal strokes
    ctx.move_to(0.14, 0.3)
    ctx.line_to(0.42, 0.66)
    ctx.move_to(0.42, 0.3)
    ctx.line_to(0.14, 0.66)
    stroke(ctx, 1.5)

    # = : two horizontal strokes
    ctx.move_to(0.55, 0.43)
    ctx.line_to(0.86, 0.43)
    ctx.move_to(0.55, 0.57)
    ctx.line_to(0.86, 0.57)
    stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/feature-add-plane.svg")
def feature_add_plane(ctx):
    # Plane icon scaled to left portion, plus sign in top-right
    _draw_plane_grid(ctx, 0.1, 0.75, 0.65, 0.7, 0.6, 0.35, 0.05, 0.4)

    # Plus sign in top-right corner
    cx, cy, arm = 0.8, 0.22, 0.12
    ctx.move_to(cx - arm, cy)
    ctx.line_to(cx + arm, cy)
    stroke(ctx, 1.5)
    ctx.move_to(cx, cy - arm)
    ctx.line_to(cx, cy + arm)
    stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/feature-part.svg")
def feature_part(ctx):
    # Draw a cube using a hexagon outline (isometric projection)
    # Hexagon vertices (isometric cube corners)
    hex_points = [
        (0.5, 0.15),  # top
        (0.8, 0.3),  # top-right
        (0.8, 0.6),  # bottom-right
        (0.5, 0.75),  # bottom
        (0.2, 0.6),  # bottom-left
        (0.2, 0.3),  # top-left
    ]
    center_point = (0.5, 0.45)

    # Draw hexagon outline (cube outer edges)
    ctx.move_to(*hex_points[0])
    for pt in hex_points[1:]:
        ctx.line_to(*pt)
    ctx.close_path()
    stroke(ctx, 2)

    for pt in [hex_points[1], hex_points[3], hex_points[5]]:
        ctx.move_to(*center_point)
        ctx.line_to(*pt)
    stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/context-duplicate.svg")
def context_duplicate(ctx):
    # The copy icon's two sheets, left bare: duplicating a part copies the thing
    # itself, so the front sheet carries no content glyph the way the toolbar's
    # copy-code and copy-result variants do.
    bx0, by0, bx1, by1 = 0.30, 0.12, 0.82, 0.68
    fx0, fy0, fx1, fy1 = 0.18, 0.32, 0.70, 0.88

    _copy_icon_back_rect(ctx, bx0, by0, bx1, by1, fx0, fy0, fx1, fy1)

    ctx.move_to(fx0, fy0)
    ctx.line_to(fx1, fy0)
    ctx.line_to(fx1, fy1)
    ctx.line_to(fx0, fy1)
    ctx.close_path()
    stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/context-rebuild.svg")
def context_rebuild(ctx):
    """Icon for Rebuild context menu entry: refresh/circular arrow."""
    arc_radius = 0.3
    start_angle = math.radians(60)
    end_angle = math.radians(350)

    ctx.arc(0.5, 0.5, arc_radius, start_angle, end_angle)
    stroke(ctx, 2)

    end_x = 0.5 + arc_radius * math.cos(end_angle)
    end_y = 0.5 + arc_radius * math.sin(end_angle)
    _arrowhead(ctx, end_x + 0.05, end_y + 0.15, math.degrees(end_angle) + 80, px(8))


@icon("frontend/src/assets/icons/context-cleanup.svg")
def context_cleanup(ctx):
    """Icon for the dangling-content cleanup: a broom, because leftovers are
    swept out rather than recomputed the way the circular arrow means."""
    ctx.move_to(0.84, 0.10)
    ctx.line_to(0.56, 0.46)
    stroke(ctx, 2)

    # The head is a splayed wedge: the band across the handle, the wider
    # bristle tips, and the two side edges that make it a brush.
    bx0, by0 = 0.37, 0.35
    bx1, by1 = 0.69, 0.59
    tx0, ty0 = 0.15, 0.63
    tx1, ty1 = 0.55, 0.87
    ctx.move_to(bx0, by0)
    ctx.line_to(bx1, by1)
    ctx.line_to(tx1, ty1)
    ctx.line_to(tx0, ty0)
    ctx.close_path()
    stroke(ctx, 1.5)

    for t in (0.33, 0.67):
        p0 = (bx0 + (bx1 - bx0) * t, by0 + (by1 - by0) * t)
        p1 = (tx0 + (tx1 - tx0) * t, ty0 + (ty1 - ty0) * t)
        ctx.move_to(*p0)
        ctx.line_to(*p1)
    stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/context-exit.svg")
def context_exit(ctx):
    """Icon for Exit Sketch context menu entry: door + arrow."""
    # Door frame (left rectangle)
    ctx.move_to(0.2, 0.2)
    ctx.line_to(0.4, 0.2)
    ctx.line_to(0.4, 0.8)
    ctx.line_to(0.2, 0.8)
    ctx.close_path()
    stroke(ctx, 1.5)

    # Arrow pointing right out of door
    ctx.move_to(0.5, 0.5)
    ctx.line_to(0.8, 0.5)
    stroke(ctx, 1.5)
    _arrowhead(ctx, 0.8, 0.5, 0, px(4))


def _eye(ctx):
    # The open eye both visibility states are built from, so Show and Hide are
    # one drawing apart.
    ctx.arc(0.5, 0.5, 0.2, 0, 2 * math.pi)
    stroke(ctx, 1.5)

    # Pupil (small filled circle)
    ctx.arc(0.5, 0.5, px(2), 0, 2 * math.pi)
    ctx.fill()


@icon("frontend/src/assets/icons/context-hide.svg")
def context_hide(ctx):
    """Icon for Hide context menu entry: eye with strikethrough."""
    _eye(ctx)

    # Diagonal strikethrough
    ctx.move_to(0.25, 0.25)
    ctx.line_to(0.75, 0.75)
    stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/context-show.svg")
def context_show(ctx):
    """Icon for Show context menu entry: the same eye, unstruck."""
    _eye(ctx)


@icon("frontend/src/assets/icons/context-delete.svg")
def context_delete(ctx):
    """Icon for Delete context menu entry: trash can."""
    _trashcan(ctx)


def _suppress_block(ctx):
    # The feature block both suppression states sit in, so the glyph is what
    # tells the two apart at 16px.
    ctx.rectangle(0.16, 0.16, 0.68, 0.68)
    stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/context-suppress.svg")
def context_suppress(ctx):
    """Icon for Suppress: a pause bar in the feature block, which sets the
    feature aside without hiding it."""
    _suppress_block(ctx)
    for x in (0.36, 0.55):
        ctx.rectangle(x, 0.34, 0.09, 0.32)
        ctx.fill()


@icon("frontend/src/assets/icons/context-unsuppress.svg")
def context_unsuppress(ctx):
    """Icon for Unsuppress: the same block with a play triangle, so the feature
    runs again."""
    _suppress_block(ctx)
    ctx.move_to(0.38, 0.32)
    ctx.line_to(0.38, 0.68)
    ctx.line_to(0.67, 0.5)
    ctx.close_path()
    ctx.fill()


@icon("frontend/src/assets/icons/feature-delete-body.svg")
def feature_delete_body(ctx):
    """Icon for Delete Body: trashcan."""
    _trashcan(ctx)


@icon("frontend/src/assets/icons/feature-fillet.svg")
def feature_fillet(ctx):
    """Icon for Fillet: an L-shape with a rounded corner."""
    offset = 0.05
    radius = 0.3
    border = 0.2

    # rounded corner arc
    ctx.arc(border + radius, border + radius, radius, math.pi, math.pi * 1.5)
    stroke(ctx, 2.0)

    # arc center point (small filled circle)
    R = px(4)  # 20% larger than toolbar-point
    r = R / 3
    ctx.arc(border + radius, border + radius, r, 0, 2 * math.pi)
    ctx.fill()

    # straight line left down
    ctx.move_to(border, border + radius + offset)
    ctx.line_to(border, 1 - border)
    stroke(ctx, 1.5)

    # straight line top right
    ctx.move_to(border + radius + offset, border)
    ctx.line_to(1 - border, border)
    stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/feature-chamfer.svg")
def feature_chamfer(ctx):
    """Icon for Chamfer: an L-shape with a beveled corner."""
    offset = 0.05
    radius = 0.3
    border = 0.2

    # straight corner chamfer line
    ctx.move_to(border + radius, border)
    ctx.line_to(border, border + radius)
    stroke(ctx, 2.0)

    # straight line left down
    ctx.move_to(border, border + radius + offset)
    ctx.line_to(border, 1 - border)
    stroke(ctx, 1.5)

    # straight line top right
    ctx.move_to(border + radius + offset, border)
    ctx.line_to(1 - border, border)
    stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/feature-shell.svg")
def feature_shell(ctx):
    """Icon for Shell: a box hollowed to a wall, with the top face open."""
    left, right = 0.18, 0.82
    top, bottom = 0.18, 0.82
    wall = 0.16

    # Outer box outline.
    ctx.rectangle(left, top, right - left, bottom - top)
    stroke(ctx, 2.0)

    # The cavity walls, drawn without a top edge: the removed face leaves the
    # box open at the top, so the walls run from the top rim down and across.
    ctx.move_to(left + wall, top)
    ctx.line_to(left + wall, bottom - wall)
    ctx.line_to(right - wall, bottom - wall)
    ctx.line_to(right - wall, top)
    stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/feature-move-face.svg")
def feature_move_face(ctx):
    """Icon for Move Face: a face with its outward normal arrow and the dashed
    outline it moves to."""
    # The face, a parallelogram in perspective.
    ctx.move_to(0.18, 0.62)
    ctx.line_to(0.58, 0.72)
    ctx.line_to(0.82, 0.44)
    ctx.line_to(0.42, 0.34)
    ctx.close_path()
    stroke(ctx, 2.0)

    # The outward normal arrow.
    ctx.move_to(0.5, 0.53)
    ctx.line_to(0.5, 0.16)
    stroke(ctx, 1.5)
    ctx.move_to(0.44, 0.23)
    ctx.line_to(0.5, 0.16)
    ctx.line_to(0.56, 0.23)
    stroke(ctx, 1.5)

    # The dashed outline of the moved position.
    ctx.set_dash([0.07, 0.05])
    ctx.move_to(0.24, 0.86)
    ctx.line_to(0.64, 0.96)
    ctx.line_to(0.88, 0.68)
    ctx.line_to(0.48, 0.58)
    ctx.close_path()
    stroke(ctx, 1.0)
    ctx.set_dash([])


@icon("frontend/src/assets/icons/feature-delete-face.svg")
def feature_delete_face(ctx):
    """Icon for Delete Face: a box with a dashed hole outline, struck through."""
    # Solid box outline: the body that keeps its material.
    ctx.rectangle(0.15, 0.15, 0.55, 0.55)
    stroke(ctx, 2.0)

    # Dashed circle: the face about to be removed and healed over.
    cx, cy, r = 0.44, 0.44, 0.17
    segments = 8
    for i in range(segments):
        a0 = 2 * math.pi * i / segments
        a1 = a0 + (2 * math.pi / segments) * 0.6
        ctx.move_to(cx + r * math.cos(a0), cy + r * math.sin(a0))
        ctx.arc(cx, cy, r, a0, a1)
    stroke(ctx, 1.5)

    # Strike mark: the deletion, crossing the circle.
    ctx.move_to(0.28, 0.6)
    ctx.line_to(0.62, 0.26)
    stroke(ctx, 2.0)


@icon("frontend/src/assets/icons/feature-boolean.svg")
def feature_boolean(ctx):
    """Icon for Boolean: two overlapping circles (Venn diagram style)."""
    r = 0.25
    d = 0.15  # distance between circle centers

    # left and right circle
    for i in [-1, 1]:
        ctx.arc(0.5 + d * i, 0.5, r, 0, 2 * math.pi)
        stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/feature-hole.svg")
def feature_hole(ctx):
    """Icon for Hole: circle with center-mark cross."""
    r = 0.25
    d = 0.4
    ctx.arc(0.5, 0.5, r, 0, 2 * math.pi)
    stroke(ctx, 1.5)

    for i in range(4):
        ctx.save()
        ctx.translate(0.5, 0.5)
        ctx.rotate(math.radians(90 * i))
        ctx.translate(-0.5, -0.5)

        gap = 0.08
        ctx.move_to(0.5, 0.5)
        ctx.line_to(0.5, 0.5 + r - gap)
        stroke(ctx, 1.5)
        ctx.move_to(0.5, 0.5 + r + gap)
        ctx.line_to(0.5, 0.5 + d)
        stroke(ctx, 1.5)

        ctx.restore()


@icon("frontend/src/assets/icons/feature-mirror.svg")
def feature_mirror(ctx):
    """Icon for Mirror: two congruent triangles mirrored across a dashed vertical centerline."""
    # Left triangle (dashed)
    ctx.move_to(0.5, 0.15)
    ctx.line_to(0.15, 0.5)
    ctx.line_to(0.5, 0.85)
    ctx.close_path()
    stroke(ctx, 1.5)

    # Right triangle (solid)
    ctx.move_to(0.5, 0.15)
    ctx.line_to(0.85, 0.5)
    ctx.line_to(0.5, 0.85)
    ctx.close_path()
    stroke(ctx, 2.0)

    # Vertical dashed centerline
    draw_dotted_line(ctx, 0.5, 0.12, 0.5, 0.88, 3)


@icon("frontend/src/assets/icons/feature-split.svg")
def feature_split(ctx):
    """Icon for Split: a block cut by a plane line, the kept half solid."""
    left, top, right, bottom = 0.2, 0.18, 0.8, 0.82
    split_y = 0.5

    # The kept (above) half is solid. Its fill is painted first, on its own
    # path, so the outline strokes drawn afterwards sit on top of it.
    ctx.new_path()
    ctx.rectangle(left, top, right - left, split_y - top)
    ctx.fill()

    # The dropped half stays an outline.
    ctx.rectangle(left, split_y, right - left, bottom - split_y)
    stroke(ctx, 1.5)

    # The block's outer edge on the kept side, so the cut reads as inside a body.
    ctx.move_to(left, top)
    ctx.line_to(left, split_y)
    ctx.move_to(right, top)
    ctx.line_to(right, split_y)
    ctx.move_to(left, top)
    ctx.line_to(right, top)
    stroke(ctx, 1.5)

    # The cutting plane, wider than the block so it reads as a plane.
    ctx.move_to(0.1, split_y)
    ctx.line_to(0.9, split_y)
    stroke(ctx, 2.0)


@icon("frontend/src/assets/icons/feature-transform.svg")
def feature_transform(ctx):
    """Icon for Transform: ghost box shifted with translation arrows."""
    # Ghost box (thin, left+down)
    box_left, box_top, box_w, box_h = 0.15, 0.45, 0.4, 0.4
    ctx.rectangle(box_left, box_top, box_w, box_h)
    stroke(ctx, 1.5)

    # Solid destination box offset right+up
    ctx.rectangle(box_left + 0.3, box_top - 0.25, box_w, box_h)
    stroke(ctx, 2.0)

    def partial_line(x0, y0, x1, y1, t_start=0, t_end=1, stroke_width=1.5):
        """Draw a line from (x0,y0) to (x1,y1) but only the portion from t_start to t_end (0 ≤ t_start < t_end ≤ 1)."""
        sx = x0 + (x1 - x0) * t_start
        sy = y0 + (y1 - y0) * t_start
        ex = x0 + (x1 - x0) * t_end
        ey = y0 + (y1 - y0) * t_end
        ctx.move_to(sx, sy)
        ctx.line_to(ex, ey)
        stroke(ctx, stroke_width)

    # thin lines connecting corners of the two boxes
    # but only top-left and bottom-right corners to avoid clutter
    partial_line(box_left, box_top, box_left + 0.3, box_top - 0.25, 0.3, 0.7)
    partial_line(box_left + box_w, box_top + box_h, box_left + 0.3 + box_w, box_top - 0.25 + box_h, 0.3, 0.65)


@icon("frontend/src/assets/icons/feature-helix.svg")
def feature_helix(ctx):
    """Icon for Helix: a three-turn coil seen at a slant over its axis."""
    # The axis the coil climbs about, drawn faint behind it.
    ctx.move_to(0.5, 0.08)
    ctx.line_to(0.5, 0.92)
    stroke(ctx, 1.0)

    # The coil: a vertical sine trace, three turns.
    turns = 3
    amp = 0.26
    steps = 120
    for i in range(steps + 1):
        t = i / steps
        y = 0.14 + t * 0.72
        x = 0.5 + amp * math.sin(2 * math.pi * turns * t)
        if i == 0:
            ctx.move_to(x, y)
        else:
            ctx.line_to(x, y)
    stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/context-camera.svg")
def context_camera(ctx):
    """Camera body, lens and hot shoe. The bezel around the lens is a hole cut
    through the body rather than a white fill, so the icon stays single ink and
    the app can tint it as a mask."""
    ctx.rectangle(0.125, 0.25, 0.75, 0.583333)
    # Wound against the rectangle, so the nonzero fill leaves the disc open.
    ctx.new_sub_path()
    # Centred on the body (y 0.25 to 0.833), not on the icon's lower half.
    ctx.arc_negative(0.5, 0.541667, 0.208333, 2 * math.pi, 0)
    ctx.fill()

    ctx.arc(0.5, 0.541667, 0.125, 0, 2 * math.pi)
    ctx.fill()

    ctx.move_to(0.416667, 0.125)
    ctx.line_to(0.583333, 0.125)
    ctx.line_to(0.666667, 0.25)
    ctx.line_to(0.333333, 0.25)
    ctx.close_path()
    ctx.fill()


@icon("frontend/src/assets/icons/context-normal-sketch.svg")
def context_normal_sketch(ctx):
    """Icon for Normal to sketch: the sketch plane at a slant with its normal
    coming out toward the viewer, so it cannot read as the camera."""
    _draw_plane_grid(ctx, 0.10, 0.78, 0.60, 0.86, 0.88, 0.58, 0.38, 0.50)

    ctx.move_to(0.50, 0.64)
    ctx.line_to(0.50, 0.26)
    stroke(ctx, 1.5)
    _arrowhead(ctx, 0.50, 0.16, -90, px(6))


def _constraint_tile(ctx):
    # The tile frame the constraint marks are drawn in, then the coincident
    # mark: a point on a line with a dotted line leaving it.
    ctx.rectangle(0.14, 0.14, 0.72, 0.72)
    stroke(ctx, 1.5)

    ctx.move_to(0.24, 0.66)
    ctx.line_to(0.76, 0.66)
    stroke(ctx, 1.5)
    ctx.arc(0.50, 0.66, px(2), 0, 2 * math.pi)
    ctx.fill()
    draw_dotted_line(ctx, 0.50, 0.66, 0.36, 0.28, 2)


@icon("frontend/src/assets/icons/context-constraints-show.svg")
def context_constraints_show(ctx):
    """Icon for Show Constraints: a constraint tile on show."""
    _constraint_tile(ctx)


@icon("frontend/src/assets/icons/context-constraints-hide.svg")
def context_constraints_hide(ctx):
    """Icon for Hide Constraints: the same tile struck through, because the
    marks are hidden rather than deleted."""
    _constraint_tile(ctx)

    ctx.move_to(0.16, 0.84)
    ctx.line_to(0.84, 0.16)
    stroke(ctx, 2)


@icon("frontend/src/assets/icons/feature-curve-pattern.svg")
def feature_curve_pattern(ctx):
    """Source blocks repeated along an S-curve path, the source filled."""
    size = 0.18
    # The path is the sweep's own grammar: a smooth curve with the copies on it.
    pts = []
    steps = 40
    for k in range(steps + 1):
        t = k / steps
        x = 0.08 + 0.84 * t
        y = 0.5 + 0.26 * math.sin(t * 2 * math.pi)
        pts.append((x, y))
    ctx.move_to(pts[0][0], pts[0][1])
    for x, y in pts[1:]:
        ctx.line_to(x, y)
    stroke(ctx, 1.2)

    # Four instances: the source at the start, then three copies along the curve.
    for i, k in enumerate((0, 13, 26, 39)):
        x, y = pts[k]
        ctx.rectangle(x - size / 2, y - size / 2, size, size)
        if i == 0:
            ctx.fill()
        else:
            stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/feature-instance-pattern.svg")
def feature_instance_pattern(ctx):
    """A filled source block repeated onto sketch points: three dots and copies."""
    size = 0.16
    dots = [(0.24, 0.28), (0.76, 0.28), (0.5, 0.78)]
    # The target points are rings: each copy lands inside one, and the ring
    # stays visible around the block.
    for x, y in dots:
        ctx.arc(x, y, 0.13, 0, 2 * math.pi)
        stroke(ctx, 1.2)
    # The source sits on the first point; the other two carry outline copies.
    for i, (x, y) in enumerate(dots):
        ctx.rectangle(x - size / 2, y - size / 2, size, size)
        if i == 0:
            ctx.fill()
        else:
            stroke(ctx, 1.5)


@icon("frontend/src/assets/icons/feature-linear-pattern.svg")
def feature_linear_pattern(ctx):
    """A filled source block repeated to the right: one feature patterned in place."""
    size = 0.24
    gap = 0.1
    left = 0.05
    top = 0.45
    for i in range(3):
        x0 = left + i * (size + gap)
        ctx.rectangle(x0, top, size, size)
        if i == 0:
            ctx.fill()
        else:
            stroke(ctx, 1.5)

    # The repeat direction travels over the copies, not over the source.
    ctx.move_to(left, 0.2)
    ctx.line_to(left + 2 * (size + gap) + size - 0.06, 0.2)
    stroke(ctx, 1.2)
    _arrowhead(ctx, left + 2 * (size + gap) + size - 0.02, 0.2, 0, 0.1)


@icon("frontend/src/assets/icons/feature-circular-pattern.svg")
def feature_circular_pattern(ctx):
    """A filled source block repeated along an arc, with the sweep direction."""
    size = 0.2
    cx, cy = 0.5, 0.72
    radius = 0.4
    # Three instances over a half turn: the source, then two copies.
    for i, degrees in enumerate((180, 270, 360)):
        angle = math.radians(degrees)
        x0 = cx + radius * math.cos(angle) - size / 2
        y0 = cy + radius * math.sin(angle) - size / 2
        ctx.rectangle(x0, y0, size, size)
        if i == 0:
            ctx.fill()
        else:
            stroke(ctx, 1.5)

    # The sweep arc, from the source round to the last copy.
    ctx.arc(cx, cy, radius, math.pi, 2 * math.pi)
    stroke(ctx, 1.2)
    _arrowhead(ctx, cx + radius, cy, 90, 0.1)
