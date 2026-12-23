"""Behavior tests for the drawing-math helpers in the oversolved/icons/ package.

The icon engine (icon_cairo) is covered elsewhere; the registry is covered in
test_icons.py. The geometry helpers those 72 icons share were not: a dotted
line that stopped short of its endpoint, or an arrowhead that pointed the wrong
way, would render every icon built from it wrong without any test noticing.

These drive the helpers against a recording context so the assertions are on
the coordinates the helper actually computes, not on the cairo surface.
"""

import math
import pathlib

import pytest

ROOT = pathlib.Path(__file__).resolve().parent.parent


def _load(monkeypatch):
    # The icons package imports icon_cairo as a top-level module, mirroring `just icons`.
    monkeypatch.syspath_prepend(str(ROOT / "oversolved"))
    import icons

    return icons


class RecordingCtx:
    """A pycairo-context stand-in that records the drawing calls it receives."""

    def __init__(self) -> None:
        self.ops: list[tuple[str, tuple[float, ...]]] = []

    def move_to(self, x: float, y: float) -> None:
        self.ops.append(("move_to", (x, y)))

    def line_to(self, x: float, y: float) -> None:
        self.ops.append(("line_to", (x, y)))

    def arc(self, cx: float, cy: float, r: float, a0: float, a1: float) -> None:
        self.ops.append(("arc", (cx, cy, r, a0, a1)))

    def close_path(self) -> None:
        self.ops.append(("close_path", ()))

    def set_line_width(self, width: float) -> None:
        self.ops.append(("set_line_width", (width,)))

    def stroke(self) -> None:
        self.ops.append(("stroke", ()))

    def fill(self) -> None:
        self.ops.append(("fill", ()))

    def points(self, op: str) -> list[tuple[float, ...]]:
        return [coords for name, coords in self.ops if name == op]


def _on_segment(
    point: tuple[float, ...],
    a: tuple[float, float],
    b: tuple[float, float],
) -> bool:
    # Cross product zero means collinear; the dot-product bounds keep it between.
    px, py = point[0], point[1]
    ax, ay = a
    bx, by = b
    cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax)
    dot = (px - ax) * (bx - ax) + (py - ay) * (by - ay)
    return abs(cross) < 1e-9 and -1e-9 <= dot <= (bx - ax) ** 2 + (by - ay) ** 2 + 1e-9


def test_draw_dotted_line_emits_one_segment_per_dot_along_the_line(monkeypatch):
    icons = _load(monkeypatch)
    ctx = RecordingCtx()
    x0, y0, x1, y1, num_dots = 0.1, 0.9, 0.9, 0.3, 4

    icons.draw_dotted_line(ctx, x0, y0, x1, y1, num_dots)

    starts = ctx.points("move_to")
    ends = ctx.points("line_to")
    assert len(starts) == num_dots
    assert len(ends) == num_dots

    a, b = (x0, y0), (x1, y1)
    assert starts[0] == pytest.approx(a)
    # Every dash lies on the line, so none drifts off a diagonal.
    for start, end in zip(starts, ends):
        assert _on_segment(start, a, b)
        assert _on_segment(end, a, b)

    # Consecutive dashes start one dot apart; each dash is half a dot long.
    step_x = (x1 - x0) / num_dots
    step_y = (y1 - y0) / num_dots
    for i in range(1, num_dots):
        assert starts[i][0] - starts[i - 1][0] == pytest.approx(step_x)
        assert starts[i][1] - starts[i - 1][1] == pytest.approx(step_y)
    for start, end in zip(starts, ends):
        assert end[0] - start[0] == pytest.approx(step_x / 2)
        assert end[1] - start[1] == pytest.approx(step_y / 2)

    # The dashes cover all but the trailing half dot.
    assert ends[-1][0] == pytest.approx(x0 + step_x * (num_dots - 0.5))
    assert ends[-1][1] == pytest.approx(y0 + step_y * (num_dots - 0.5))
    # The dotted accent is stroked at the main-line 1.5 width.
    widths = [coords[0] for name, coords in ctx.ops if name == "set_line_width"]
    assert widths == [pytest.approx(1.5 / 24)]


def test_arrowhead_puts_its_tip_at_the_given_point_and_points_along_angle(monkeypatch):
    icons = _load(monkeypatch)
    ctx = RecordingCtx()
    x, y, angle, size = 0.3, 0.7, 90.0, 0.2

    icons._arrowhead(ctx, x, y, angle, size)

    assert ctx.points("move_to")[0] == pytest.approx((x, y))
    left, right = ctx.points("line_to")
    # Both base corners are one size away from the tip.
    assert math.hypot(left[0] - x, left[1] - y) == pytest.approx(size)
    assert math.hypot(right[0] - x, right[1] - y) == pytest.approx(size)
    # The tip minus the base midpoint is the arrow's axis: it points at `angle`.
    mid_x = (left[0] + right[0]) / 2
    mid_y = (left[1] + right[1]) / 2
    axis_x, axis_y = x - mid_x, y - mid_y
    assert math.hypot(axis_x, axis_y) == pytest.approx(size * math.sqrt(3) / 2)
    assert math.degrees(math.atan2(axis_y, axis_x)) == pytest.approx(angle)
    # A solid arrowhead: the outline is closed and filled.
    assert ctx.ops[-2] == ("close_path", ())
    assert ctx.ops[-1] == ("fill", ())


def test_draw_arc_arrow_strokes_the_arc_and_points_both_heads_outward(monkeypatch):
    icons = _load(monkeypatch)
    ctx = RecordingCtx()
    cx, cy, r = 0.2, 0.8, 0.34
    arr = 6 / 24
    start_deg, end_deg = -100, 10

    icons._draw_arc_arrow(ctx, cx, cy, r, start_deg, end_deg, arr)

    arcs = [coords for name, coords in ctx.ops if name == "arc"]
    assert len(arcs) == 1
    acx, acy, ar, a0, a1 = arcs[0]
    assert (acx, acy, ar) == pytest.approx((cx, cy, r))
    # The stroke is shortened by half an arrowhead at each end.
    inset = (arr / 2) / r
    assert a0 == pytest.approx(math.radians(start_deg) + inset)
    assert a1 == pytest.approx(math.radians(end_deg) - inset)
    # Same secondary stroke weight as the straight dimension arrow.
    widths = [coords[0] for name, coords in ctx.ops if name == "set_line_width"]
    assert widths == [pytest.approx(1.5 / 24)]

    # Each head starts at its arc endpoint: the start's tip points out of the
    # arc (reverse travel tangent), the end's along the travel tangent.
    tips = ctx.points("move_to")
    assert len(tips) == 2
    start_tip = (cx + r * math.cos(math.radians(start_deg)), cy + r * math.sin(math.radians(start_deg)))
    end_tip = (cx + r * math.cos(math.radians(end_deg)), cy + r * math.sin(math.radians(end_deg)))
    assert tips[0] == pytest.approx(start_tip)
    assert tips[1] == pytest.approx(end_tip)

    lefts = ctx.points("line_to")
    for tip, base_a, base_b, expected_deg in (
        (tips[0], lefts[0], lefts[1], start_deg - 90),
        (tips[1], lefts[2], lefts[3], end_deg + 90),
    ):
        mid_x = (base_a[0] + base_b[0]) / 2
        mid_y = (base_a[1] + base_b[1]) / 2
        axis = (tip[0] - mid_x, tip[1] - mid_y)
        actual = math.degrees(math.atan2(axis[1], axis[0]))
        # Compare modulo a full turn: atan2 reports -190 as 170.
        assert (actual - expected_deg + 180) % 360 - 180 == pytest.approx(0, abs=1e-6)


def test_dimension_angle_drawing_is_centred_in_its_slot(monkeypatch):
    _load(monkeypatch)
    import icon_cairo

    _path, draw, angle, offset_x, offset_y = next(
        entry for entry in icon_cairo._registry
        if pathlib.Path(entry[0]).name == "dimension-angle.svg"
    )
    assert angle == 0

    ctx = RecordingCtx()
    draw(ctx)

    # The drawn bbox includes the legs, the arc endpoints and both heads. The
    # decorator's translation is the slot centring; apply it here because
    # _draw_one owns it, not the drawing function.
    xs = [point[0] + offset_x for op in ("move_to", "line_to") for point in ctx.points(op)]
    ys = [point[1] + offset_y for op in ("move_to", "line_to") for point in ctx.points(op)]
    for cx, cy, r, a0, a1 in (coords for name, coords in ctx.ops if name == "arc"):
        for a in (a0, a1):
            xs.append(cx + r * math.cos(a) + offset_x)
            ys.append(cy + r * math.sin(a) + offset_y)

    # Within one 24px pixel of the slot's centre.
    assert (min(xs) + max(xs)) / 2 == pytest.approx(0.5, abs=1 / 24)
    assert (min(ys) + max(ys)) / 2 == pytest.approx(0.5, abs=1 / 24)


def test_draw_arc_arrow_does_not_eat_a_short_arc(monkeypatch):
    icons = _load(monkeypatch)
    ctx = RecordingCtx()
    # A 20 degree span has no room for two half-head insets; the arc is drawn tip
    # to tip rather than collapsed to a sliver.
    icons._draw_arc_arrow(ctx, 0.5, 0.5, 0.3, -10, 10, 6 / 24)

    _name, (_cx, _cy, _r, a0, a1) = next(op for op in ctx.ops if op[0] == "arc")
    assert a0 == pytest.approx(math.radians(-10))
    assert a1 == pytest.approx(math.radians(10))


def _segment_distance(p, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)
    t = max(0.0, min(1.0, t))
    return math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)


def test_copy_rotation_gears_mesh_with_a_visible_gap_inside_the_box(monkeypatch):
    icons = _load(monkeypatch)
    ctx = RecordingCtx()

    icons.mate.mate_copy_rotation(ctx)

    corners = ctx.points("line_to")
    # Two gears of eight teeth, four corners each.
    assert len(corners) == 2 * 8 * 4
    first, second = corners[:32], corners[32:]
    widths = {coords[0] for name, coords in ctx.ops if name == "set_line_width"}
    assert len(widths) == 1
    width = widths.pop()

    # The strokes stay in the 24 px box.
    for point in corners:
        for value in point:
            assert width / 2 <= value <= 1 - width / 2

    # The outlines' closest approach is always at a corner of one of them. What
    # the strokes leave open is a gap, but a thin one: the gears still mesh.
    nearest = min(
        _segment_distance(p, outline[i - 1], outline[i])
        for points, outline in ((first, second), (second, first))
        for p in points
        for i in range(len(outline))
    )
    gap_px = (nearest - width) * 24
    assert 0.4 <= gap_px <= 1

    # A tooth of the first gear faces a gap of the second on the centre line.
    hubs = [coords[:2] for name, coords in ctx.ops if name == "arc"]
    assert len(hubs) == 2
    facing_reach = []
    for outline, hub, other in ((first, hubs[0], hubs[1]), (second, hubs[1], hubs[0])):
        # The corners nearest the other hub's direction are a tooth's tip or a gap's floor.
        facing = max(outline, key=lambda p: (
            (p[0] - hub[0]) * (other[0] - hub[0]) + (p[1] - hub[1]) * (other[1] - hub[1])
        ) / math.dist(p, hub))
        reaches = [math.dist(p, hub) for p in outline]
        facing_reach.append((math.dist(facing, hub), min(reaches), max(reaches)))
    assert facing_reach[0][0] == pytest.approx(facing_reach[0][2])
    assert facing_reach[1][0] == pytest.approx(facing_reach[1][1])


def test_drawing_note_icon_is_an_n_on_its_underline_with_the_leader(monkeypatch):
    icons = _load(monkeypatch)
    ctx = RecordingCtx()

    icons.drawing.drawing_note(ctx)

    paths: list[list[tuple[float, ...]]] = []
    for name, coords in ctx.ops:
        if name == "move_to":
            paths.append([coords])
        elif name == "line_to":
            paths[-1].append(coords)
    letter, callout = paths

    # An upright N: up the left stem, down the diagonal, up the right stem. The
    # canvas y grows downward, and a flipped diagonal would mirror the letter.
    foot_left, top_left, foot_right, top_right = letter
    assert foot_left[0] == top_left[0] < foot_right[0] == top_right[0]
    assert top_left[1] == top_right[1] < foot_left[1] == foot_right[1]

    # The leader meets the underline at its left end, from below and the left.
    tip, corner, underline_end = callout
    assert corner[1] == underline_end[1]
    assert tip[0] < corner[0]
    assert tip[1] > corner[1]

    # The underline carries the whole letter, with a gap between the strokes.
    width = 1.5 / 24
    assert [c for name, c in ctx.ops if name == "set_line_width"] == [(width,)]
    assert corner[0] <= foot_left[0] and foot_right[0] <= underline_end[0]
    assert corner[1] - foot_left[1] > width

    # The strokes stay in the 24 px box.
    for point in letter + callout:
        for value in point:
            assert width / 2 <= value <= 1 - width / 2


def test_draw_plane_grid_traces_the_perimeter_and_keeps_internal_lines_inside(monkeypatch):
    icons = _load(monkeypatch)
    ctx = RecordingCtx()
    corners = [(0.2, 0.7), (0.8, 0.65), (0.75, 0.2), (0.15, 0.25)]

    icons._draw_plane_grid(ctx, *[c for corner in corners for c in corner])

    starts = ctx.points("move_to")
    ends = ctx.points("line_to")
    # Perimeter from the bottom-left corner through the other three, then closed.
    assert starts[0] == pytest.approx(corners[0])
    assert ends[0] == pytest.approx(corners[1])
    assert ends[1] == pytest.approx(corners[2])
    assert ends[2] == pytest.approx(corners[3])
    assert ("close_path", ()) in ctx.ops

    # N=2/M=2 means one internal vertical and one internal horizontal line.
    # Pin their presence so the bounds loop below cannot pass over an empty
    # slice if the internal-line passes are dropped.
    assert len(starts) == 3
    assert len(ends) == 5

    # Every internal grid line stays within the plane's bounding box.
    min_x = min(c[0] for c in corners)
    max_x = max(c[0] for c in corners)
    min_y = min(c[1] for c in corners)
    max_y = max(c[1] for c in corners)
    for point in starts[1:] + ends[3:]:
        assert min_x <= point[0] <= max_x
        assert min_y <= point[1] <= max_y


def test_assembly_icon_is_centred_with_room_for_its_stroke(monkeypatch):
    icons = _load(monkeypatch)
    ctx = RecordingCtx()

    icons.ui.assembly(ctx)

    points = ctx.points("move_to") + ctx.points("line_to")
    half_stroke = 1.5 / 24 / 2
    for axis in (0, 1):
        low, high = min(p[axis] for p in points), max(p[axis] for p in points)
        assert low >= half_stroke
        assert high <= 1 - half_stroke
        assert (low + high) / 2 == pytest.approx(0.5)


def test_drawing_text_icon_is_an_upright_t(monkeypatch):
    icons = _load(monkeypatch)
    ctx = RecordingCtx()

    icons.drawing.drawing_text(ctx)

    segments = []
    pen: tuple[float, ...] = ()
    for name, coords in ctx.ops:
        if name == "line_to":
            segments.append((pen, coords))
        if name in ("move_to", "line_to"):
            pen = coords
    level = sorted(
        (s for s in segments if s[0][1] == s[1][1]),
        key=lambda s: abs(s[1][0] - s[0][0]),
    )
    # The foot is the short horizontal stroke, the bar the wide one.
    foot, bar = level
    bar_y = bar[0][1]
    # The canvas y grows downward, so the bar on top has the smaller y.
    assert bar_y < foot[0][1]

    # The serifs hang from both ends of the bar and stop well above the foot.
    for end_x, _ in bar:
        (serif,) = (s for s in segments if s[0][0] == s[1][0] == end_x)
        tip_y = max(serif[0][1], serif[1][1])
        assert min(serif[0][1], serif[1][1]) == bar_y
        assert bar_y < tip_y < foot[0][1]


def test_part_cube_shows_its_three_visible_edges(monkeypatch):
    icons = _load(monkeypatch)
    ctx = RecordingCtx()

    icons.helpers._part_cube(ctx, 0.5, 0.5, 0.2)

    # The silhouette is the first move and five lines; the rest are inner edges.
    inner = ctx.points("line_to")[5:]
    assert ctx.points("move_to")[1:] == [(0.5, 0.5)] * 3
    # Up right, up left and straight down: an edge to a lower corner would be a
    # hidden one.
    assert inner == [pytest.approx(p) for p in ((0.7, 0.4), (0.5, 0.7), (0.3, 0.4))]
