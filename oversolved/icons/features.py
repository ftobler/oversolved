import math

import cairo

from icon_cairo import icon, px, stroke

from .helpers import (
    _arrowhead,
    _chevron,
    _copy_icon_back_rect,
    _delete_badge,
    _draw_dash_dot_line,
    _draw_plane_grid,
    _face_quad_path,
    _part_cube,
    _pattern_box,
    _pencil,
    _stroke_outside_boxes,
    _trashcan,
    draw_dotted_line,
)


@icon("app/src/assets/icons/context-edit.svg", angle=120)
def context_edit(ctx):
    _pencil(ctx)


@icon("app/src/assets/icons/context-color.svg")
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


@icon("app/src/assets/icons/feature-origin.svg")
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


@icon("app/src/assets/icons/feature-plane.svg")
def feature_plane(ctx):
    # Plane icon: 3D tilted 3x2 grid (isometric-like view)
    _draw_plane_grid(ctx, 0.2, 0.7, 0.8, 0.65, 0.75, 0.2, 0.15, 0.25)


@icon("app/src/assets/icons/feature-section.svg")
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


@icon("app/src/assets/icons/feature-variable.svg")
def feature_variable(ctx):
    """Expression icon: `f(x)`. The feature is a named math expression; a
    variable is the case whose expression is a constant (user, 2026-12-17).
    The file keeps its `variable` name, the stored kind's."""
    # f: a stem with a hook to the right at the top and a crossbar.
    ctx.move_to(0.22, 0.84)
    ctx.line_to(0.22, 0.3)
    ctx.arc(0.31, 0.3, 0.09, math.pi, -math.pi / 6)
    ctx.move_to(0.12, 0.46)
    ctx.line_to(0.34, 0.46)
    stroke(ctx, 1.5)

    # ( and ): two arcs facing each other.
    ctx.arc(0.795, 0.57, 0.4, math.radians(147), math.radians(213))
    ctx.new_sub_path()
    ctx.arc(0.565, 0.57, 0.4, math.radians(-33), math.radians(33))
    stroke(ctx, 1.5)

    # x between them, filling the parentheses but clear of their ends.
    ctx.move_to(0.56, 0.45)
    ctx.line_to(0.8, 0.69)
    ctx.move_to(0.8, 0.45)
    ctx.line_to(0.56, 0.69)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/feature-add-plane.svg")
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


@icon("app/src/assets/icons/feature-part.svg")
def feature_part(ctx):
    """The part box: an isometric cube, the object every part row stands for."""
    _part_cube(ctx)


@icon("app/src/assets/icons/context-duplicate.svg")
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


@icon("app/src/assets/icons/context-rebuild.svg")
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


@icon("app/src/assets/icons/context-replace.svg")
def context_replace(ctx):
    """Icon for Replace part: the part cube with an arrow over it and one back
    under it, because one document goes out and another comes in. Rebuild's
    single circular arrow recomputes the same one."""
    _part_cube(ctx, cx=0.5, cy=0.5, radius=0.21, outline=1.5, inner=1.0)
    # The swap pair mirrors through the cube's centre, clear of its corners.
    for tail, tip, y, angle in ((0.14, 0.86, 0.14, 0), (0.86, 0.14, 0.86, 180)):
        ctx.move_to(tail, y)
        ctx.line_to(tip, y)
        stroke(ctx, 1.5)
        _chevron(ctx, tip, y, angle, 0.14)


@icon("app/src/assets/icons/context-cleanup.svg")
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


@icon("app/src/assets/icons/context-exit.svg")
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


@icon("app/src/assets/icons/context-hide.svg")
def context_hide(ctx):
    """Icon for Hide context menu entry: eye with strikethrough."""
    _eye(ctx)

    # Diagonal strikethrough
    ctx.move_to(0.25, 0.25)
    ctx.line_to(0.75, 0.75)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/context-show.svg")
def context_show(ctx):
    """Icon for Show context menu entry: the same eye, unstruck."""
    _eye(ctx)


@icon("app/src/assets/icons/context-delete.svg")
def context_delete(ctx):
    """Icon for Delete context menu entry: trash can."""
    _trashcan(ctx)


def _suppress_block(ctx):
    # The feature block both suppression states sit in, so the glyph is what
    # tells the two apart at 16px.
    ctx.rectangle(0.16, 0.16, 0.68, 0.68)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/context-suppress.svg")
def context_suppress(ctx):
    """Icon for Suppress: a pause bar in the feature block, which sets the
    feature aside without hiding it."""
    _suppress_block(ctx)
    for x in (0.36, 0.55):
        ctx.rectangle(x, 0.34, 0.09, 0.32)
        ctx.fill()


@icon("app/src/assets/icons/context-unsuppress.svg")
def context_unsuppress(ctx):
    """Icon for Unsuppress: the same block with a play triangle, so the feature
    runs again."""
    _suppress_block(ctx)
    ctx.move_to(0.38, 0.32)
    ctx.line_to(0.38, 0.68)
    ctx.line_to(0.67, 0.5)
    ctx.close_path()
    ctx.fill()


@icon("app/src/assets/icons/feature-delete-body.svg")
def feature_delete_body(ctx):
    """Icon for Delete Part: the part box with the delete badge on it.

    The box stays as close to the part icon's as the badge allows, so the two
    read as one object; it gives up only enough size to clear the badge.
    """
    _part_cube(ctx, cx=0.43, cy=0.41, radius=0.27)
    _delete_badge(ctx)


@icon("app/src/assets/icons/feature-fillet.svg")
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


@icon("app/src/assets/icons/feature-chamfer.svg")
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


@icon("app/src/assets/icons/feature-shell.svg")
def feature_shell(ctx):
    """Icon for Shell: a nautilus shell.

    One open logarithmic coil sweeps from the lip at the lower left over
    the top and right and curls inward, with a second short inner curl
    continuing the spiral. Three chamber ribs cross the whorl to the
    outer rim, upper, right and lower, so the shell stays readable at
    toolbar size instead of turning into a hatched disc.
    """
    cx, cy = 0.56, 0.48
    start_angle = math.radians(135)
    r_start = 0.48
    r_outer_end = 0.16
    decay_per_turn = r_outer_end / r_start

    def spiral_point(angle):
        # Radius falls by the same factor each turn, the logarithmic
        # decay that keeps the coil shrinking evenly toward the centre.
        turns = (angle - start_angle) / (2 * math.pi)
        radius = r_start * decay_per_turn**turns
        return (cx + radius * math.cos(angle), cy + radius * math.sin(angle))

    # The outer whorl: one open path, sampled deterministically, from
    # the lip round the outside and inward to the inner whorl.
    steps = 96
    for i in range(steps + 1):
        x, y = spiral_point(start_angle + 2 * math.pi * i / steps)
        if i == 0:
            ctx.move_to(x, y)
        else:
            ctx.line_to(x, y)
    stroke(ctx, 1.75)

    # The second short inner curl continues the same spiral inward.
    inner_turns = 0.9
    steps = 48
    for i in range(1, steps + 1):
        angle = start_angle + 2 * math.pi * (1 + inner_turns * i / steps)
        x, y = spiral_point(angle)
        if i == 1:
            ctx.move_to(*spiral_point(start_angle + 2 * math.pi))
        ctx.line_to(x, y)
    stroke(ctx, 1.75)

    # Chamber ribs: curved lines from the inner whorl to the outer rim,
    # at the top, right and bottom of the whorl.
    for angle_deg in (270, 0, 90):
        # The first pass at each direction, after the lip, is the outer
        # rim; one turn further round the same direction is the inner whorl.
        outer_angle = math.radians(angle_deg + (360 if angle_deg < 135 else 0))
        outer = spiral_point(outer_angle)
        inner = spiral_point(outer_angle + 2 * math.pi)
        mid = ((outer[0] + inner[0]) / 2, (outer[1] + inner[1]) / 2)
        ctx.move_to(*outer)
        ctx.curve_to(mid[0] + 0.04, mid[1] - 0.04, mid[0], mid[1], *inner)
    stroke(ctx, 1.2)

    # The lip: an open mouth line at the lower left, ending at the
    # coil's start, so the aperture reads as a gap, not a closed loop.
    lip_start = (0.13, 0.72)
    ctx.move_to(*lip_start)
    ctx.curve_to(0.15, 0.80, 0.19, 0.83, *spiral_point(start_angle))
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/feature-move-face.svg")
def feature_move_face(ctx):
    """Icon for Move Face: a face with its outward normal arrow and the dashed
    outline it moves to."""
    # The face, a parallelogram in perspective.
    _face_quad_path(ctx)
    stroke(ctx, 2.0)

    # The outward normal arrow. It reaches well above the face's back edge
    # (y 0.36 at x 0.5) so the head stands clear of the face at toolbar size.
    ctx.move_to(0.5, 0.53)
    ctx.line_to(0.5, 0.08)
    stroke(ctx, 1.5)
    # A narrow head with a mitred tip, so it comes to a point instead of the
    # round join's blunt cap.
    ctx.save()
    ctx.set_line_join(cairo.LineJoin.MITER)
    # The mitre point reaches about 0.05 past the path's tip, so the tip sits
    # at 0.07 to keep the point inside the icon.
    ctx.move_to(0.4, 0.21)
    ctx.line_to(0.5, 0.07)
    ctx.line_to(0.6, 0.21)
    stroke(ctx, 1.5)
    ctx.restore()

    # The dashed outline of the moved position.
    ctx.set_dash([0.07, 0.05])
    ctx.move_to(0.24, 0.86)
    ctx.line_to(0.64, 0.96)
    ctx.line_to(0.88, 0.68)
    ctx.line_to(0.48, 0.58)
    ctx.close_path()
    stroke(ctx, 1.0)
    ctx.set_dash([])


@icon("app/src/assets/icons/feature-delete-face.svg")
def feature_delete_face(ctx):
    """Icon for Delete Face: the Move Face face with the delete badge on it.

    The face sits where Move Face draws it, shifted left only as far as the
    badge needs a clear gap (one-colour masks merge shapes that touch), so the
    two read as the same face.
    """
    _face_quad_path(ctx, -0.08, -0.02)
    stroke(ctx, 2.0)
    _delete_badge(ctx)


@icon("app/src/assets/icons/feature-boolean.svg")
def feature_boolean(ctx):
    """Icon for Boolean: two overlapping circles (Venn diagram style)."""
    r = 0.25
    d = 0.15  # distance between circle centers

    # left and right circle
    for i in [-1, 1]:
        ctx.arc(0.5 + d * i, 0.5, r, 0, 2 * math.pi)
        stroke(ctx, 1.5)


@icon("app/src/assets/icons/feature-hole.svg")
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


@icon("app/src/assets/icons/feature-mirror.svg")
def feature_mirror(ctx):
    """Icon for Mirror: a solid source bracket, a dash-dot mirror axis and the
    dashed mirrored copy.

    The user's draft also had two small flip arrows at the axis; at toolbar
    size they turned into blobs crowding the axis, and the three shapes already
    read as a mirror, so they were left out.
    """
    # Sized to the other toolbar icons' footprint (the part cube spans about
    # 0.2 to 0.8), not the full grid.
    top, bottom, reach, inner = 0.26, 0.74, 0.17, 0.41

    def bracket(sign):
        # A square-cornered bracket open toward the axis: `sign` -1 draws the
        # left one, +1 its mirror image on the right.
        outer_x = 0.5 + sign * (0.5 - reach)
        inner_x = 0.5 + sign * (0.5 - inner)
        ctx.move_to(inner_x, top)
        ctx.line_to(outer_x, top)
        ctx.line_to(outer_x, bottom)
        ctx.line_to(inner_x, bottom)

    # Mitred joins keep the corners sharp; the default round join would round
    # them off again.
    ctx.save()
    ctx.set_line_join(cairo.LineJoin.MITER)
    bracket(-1)
    stroke(ctx, 1.5)

    # The copy's dashes fit the bracket: half the back gives two periods along
    # the back and one along each arm. Starting half a dash in puts both
    # corners and both arm ends at the middle of a dash, so the pattern reads
    # the same from either end.
    period = (bottom - top) / 2
    dash = period * 7 / 12
    gap = period - dash
    ctx.set_dash([dash, gap], dash / 2)
    bracket(1)
    stroke(ctx, 1.5)
    ctx.restore()

    _draw_dash_dot_line(ctx, 0.5, 0.16, 0.5, 0.84, dash=0.11, gap=0.045)


@icon("app/src/assets/icons/feature-split.svg")
def feature_split(ctx):
    """Icon for Split: the part box with a split plane through it.

    A split cuts the body in place, so the box stays one box: its vertical
    edges break only for the plane's own line, and the plane runs out past the
    box on both sides. Both halves are outlines, since a split keeps both. The
    plane is a thin solid line: dashes on all four edges turned to dots at
    toolbar size and fought the box's edges.
    """
    # The part icon's box drawn taller than a cube, so both halves keep edges
    # long enough to read: the top face's half-width r, the side edges `height`.
    r, height = 0.26, 0.44
    cx, cy = 0.5, 0.13 + r  # cy is the top face's front corner
    top = (cx, cy - r)
    top_left, top_right = (cx - r, cy - r / 2), (cx + r, cy - r / 2)
    bottom_left, bottom_right = (cx - r, cy - r / 2 + height), (cx + r, cy - r / 2 + height)
    bottom = (cx, cy + height)
    # The cut runs parallel to the top face, `depth` below it, and each box
    # edge breaks `gap` either side of the plane's line.
    depth = 0.24
    gap = 0.05

    # Upper half: the top face, then its three edges down to the cut.
    # One path over the top so the corners join instead of meeting as butts.
    ctx.move_to(top_left[0], top_left[1] + depth - gap)
    ctx.line_to(*top_left)
    ctx.line_to(*top)
    ctx.line_to(*top_right)
    ctx.line_to(top_right[0], top_right[1] + depth - gap)
    stroke(ctx, 2.0)
    ctx.move_to(*top_left)
    ctx.line_to(cx, cy)
    ctx.line_to(*top_right)
    ctx.move_to(cx, cy)
    ctx.line_to(cx, cy + depth - gap)
    stroke(ctx, 1.5)

    # Lower half: the three edges from the cut down, and the bottom outline.
    ctx.move_to(top_left[0], top_left[1] + depth + gap)
    ctx.line_to(*bottom_left)
    ctx.line_to(*bottom)
    ctx.line_to(*bottom_right)
    ctx.line_to(top_right[0], top_right[1] + depth + gap)
    stroke(ctx, 2.0)
    ctx.move_to(cx, cy + depth + gap)
    ctx.line_to(*bottom)
    stroke(ctx, 1.5)

    # The plane: its front corner on the box's front edge, its sides along the
    # box's iso directions and wider than the box; the back edges run in
    # behind the box and stop short of its silhouette.
    front = (cx, cy + depth)
    reach = 0.46
    left = (cx - reach, front[1] - reach / 2)
    right = (cx + reach, front[1] - reach / 2)
    ctx.move_to(*left)
    ctx.line_to(*front)
    ctx.line_to(*right)
    for sign, corner in ((-1, left), (1, right)):
        end_x = cx + sign * (r + gap)
        ctx.move_to(*corner)
        ctx.line_to(end_x, corner[1] - abs(end_x - corner[0]) / 2)
    stroke(ctx, 1.0)


@icon("app/src/assets/icons/feature-transform.svg")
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


@icon("app/src/assets/icons/feature-helix.svg")
def feature_helix(ctx):
    """Icon for Helix: a three-turn coil. No axis line: the coil alone reads,
    and the line through it made it busy (user, 2026-12-17)."""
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


@icon("app/src/assets/icons/context-camera.svg")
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


@icon("app/src/assets/icons/context-normal-sketch.svg")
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


@icon("app/src/assets/icons/context-constraints-show.svg")
def context_constraints_show(ctx):
    """Icon for Show Constraints: a constraint tile on show."""
    _constraint_tile(ctx)


@icon("app/src/assets/icons/context-constraints-hide.svg")
def context_constraints_hide(ctx):
    """Icon for Hide Constraints: the same tile struck through, because the
    marks are hidden rather than deleted."""
    _constraint_tile(ctx)

    ctx.move_to(0.16, 0.84)
    ctx.line_to(0.84, 0.16)
    stroke(ctx, 2)


@icon("app/src/assets/icons/feature-curve-pattern.svg")
def feature_curve_pattern(ctx):
    """The pattern box repeated along an S-curve, the source filled; the curve
    breaks at every box."""
    pts = []
    steps = 120
    for k in range(steps + 1):
        t = k / steps
        x = 0.11 + 0.78 * t
        y = 0.5 + 0.26 * math.sin(t * 2 * math.pi)
        pts.append((x, y))
    # Three instances, the source at the start, one copy mid curve and one at
    # its end: with four the boxes swallowed the S between them.
    centres = [pts[k] for k in (0, 60, 120)]
    _stroke_outside_boxes(ctx, pts, centres)
    for i, (x, y) in enumerate(centres):
        _pattern_box(ctx, x, y, source=i == 0)


@icon("app/src/assets/icons/feature-instance-pattern.svg")
def feature_instance_pattern(ctx):
    """The pattern box placed on scattered points: the source filled, outline
    copies on the others, and no path between them, since the targets are free
    sketch points rather than a line, arc or curve."""
    dots = [(0.25, 0.28), (0.75, 0.28), (0.5, 0.72)]
    for i, (x, y) in enumerate(dots):
        _pattern_box(ctx, x, y, source=i == 0)


@icon("app/src/assets/icons/feature-linear-pattern.svg")
def feature_linear_pattern(ctx):
    """The pattern box repeated along a straight line, the source filled; the
    line breaks at every box, like the curve and arc patterns' paths."""
    y = 0.5
    centres = [(0.11, y), (0.5, y), (0.89, y)]
    pts = [(x / 100, y) for x in range(0, 101)]
    _stroke_outside_boxes(ctx, pts, centres)
    for i, (x, cy) in enumerate(centres):
        _pattern_box(ctx, x, cy, source=i == 0)


@icon("app/src/assets/icons/feature-circular-pattern.svg")
def feature_circular_pattern(ctx):
    """The pattern box repeated along a half-turn arc, the source filled; the
    arc breaks at every box."""
    cx, cy = 0.5, 0.7
    radius = 0.38
    pts = [
        (cx + radius * math.cos(math.pi + math.pi * k / 120), cy + radius * math.sin(math.pi + math.pi * k / 120))
        for k in range(121)
    ]
    # Three instances over the half turn: the source, then two copies.
    centres = [pts[0], pts[60], pts[120]]
    _stroke_outside_boxes(ctx, pts, centres)
    for i, (x, y) in enumerate(centres):
        _pattern_box(ctx, x, y, source=i == 0)
