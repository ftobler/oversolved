from icon_cairo import icon, px, stroke

from .helpers import _arrowhead, _draw_arrow, _draw_rect_outline, _page, _part_cube


@icon("app/src/assets/icons/drawing.svg")
def drawing(ctx):
    """A drawing document and its sheets: the part box on a sheet with a folded corner."""
    _page(ctx, 0.12, 0.08, 0.88, 0.92, 0.2)
    _part_cube(ctx, 0.5, 0.57, 0.22, outline=1.5, inner=1.25)


@icon("app/src/assets/icons/drawing-base-view.svg")
def drawing_base_view(ctx):
    """A base view on the sheet: a part outline with a hole."""
    _draw_rect_outline(ctx, 0.16, 0.84, 0.1, 0.9)
    _draw_rect_outline(ctx, 0.26, 0.6, 0.24, 0.6)
    ctx.arc(0.43, 0.42, px(6), 0, 6.283185307179586)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/drawing-projected-view.svg")
def drawing_projected_view(ctx):
    """A parent view with a projected view beside it, the projection shown."""
    _draw_rect_outline(ctx, 0.12, 0.46, 0.2, 0.62)
    _draw_rect_outline(ctx, 0.6, 0.9, 0.34, 0.62)
    ctx.move_to(0.26, 0.62)
    ctx.line_to(0.26, 0.78)
    ctx.line_to(0.73, 0.78)
    ctx.line_to(0.73, 0.62)
    stroke(ctx, 1.2)


@icon("app/src/assets/icons/drawing-section-view.svg")
def drawing_section_view(ctx):
    """A view outline with the cut line through it and the arrow it is seen along."""
    _draw_rect_outline(ctx, px(3), px(21), px(8), px(19))
    # Chain line: the long pieces cross the outline, the short one is the dot.
    for y0, y1 in ((3, 10), (12.5, 14.5), (17, 23)):
        ctx.move_to(px(12), px(y0))
        ctx.line_to(px(12), px(y1))
    ctx.move_to(px(12), px(3))
    ctx.line_to(px(18), px(3))
    stroke(ctx, 1.5)
    _arrowhead(ctx, px(21), px(3), 0, px(4.5))


@icon("app/src/assets/icons/drawing-detail-view.svg")
def drawing_detail_view(ctx):
    """A detail: a small circle and beside it the larger one it is enlarged into."""
    ctx.arc(px(6), px(17), px(3), 0, 6.283185307179586)
    stroke(ctx, 1.5)
    ctx.arc(px(15.5), px(9), px(6.5), 0, 6.283185307179586)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/drawing-local-cut.svg")
def drawing_local_cut(ctx):
    """A view outline cut open around a wavy border, the opened area hatched."""
    _draw_rect_outline(ctx, px(3), px(21), px(5), px(19))
    ctx.move_to(px(9), px(5))
    ctx.curve_to(px(7), px(11), px(13), px(10), px(13), px(14))
    ctx.curve_to(px(13), px(16.5), px(17), px(15), px(21), px(16.5))
    # The hatch runs from the border to the outline, one gap between lines.
    for x0, y0, x1, y1 in ((9.5, 9.5, 14, 5), (12, 12, 19, 5), (14, 15, 21, 8), (18.2, 15.8, 21, 13)):
        ctx.move_to(px(x0), px(y0))
        ctx.line_to(px(x1), px(y1))
    stroke(ctx, 1.25)


@icon("app/src/assets/icons/drawing-note.svg")
def drawing_note(ctx):
    """A note as it looks on the sheet: an N on its underline, with the leader."""
    ctx.move_to(px(10), px(13))
    ctx.line_to(px(10), px(3))
    ctx.line_to(px(19), px(13))
    ctx.line_to(px(19), px(3))
    # The leader runs into the underline as one path, so their corner is joined.
    ctx.move_to(px(3), px(22))
    ctx.line_to(px(9), px(16))
    ctx.line_to(px(21), px(16))
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/drawing-text.svg")
def drawing_text(ctx):
    """A plain text: a serif capital T, with no page or leader of a note."""
    ctx.move_to(0.24, 0.34)
    ctx.line_to(0.24, 0.22)
    ctx.line_to(0.76, 0.22)
    ctx.line_to(0.76, 0.34)
    ctx.move_to(0.5, 0.22)
    ctx.line_to(0.5, 0.78)
    ctx.move_to(0.4, 0.78)
    ctx.line_to(0.6, 0.78)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/drawing-centre-mark.svg")
def drawing_centre_mark(ctx):
    """A centre mark: a circle with its centre cross."""
    cx, cy = 0.5, 0.5
    ctx.arc(cx, cy, px(6), 0, 6.283185307179586)
    stroke(ctx, 1.5)
    ctx.move_to(0.15, cy)
    ctx.line_to(0.85, cy)
    ctx.move_to(cx, 0.15)
    ctx.line_to(cx, 0.85)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/drawing-dimension.svg")
def drawing_dimension(ctx):
    """A linear dimension: two extension lines and a double-arrow measure line."""
    left, right = 0.18, 0.82
    ctx.move_to(left, 0.78)
    ctx.line_to(right, 0.78)
    ctx.move_to(left, 0.68)
    ctx.line_to(left, 0.38)
    ctx.move_to(right, 0.68)
    ctx.line_to(right, 0.38)
    stroke(ctx, 1.2)
    _draw_arrow(ctx, left, 0.48, right, 0.48, px(6))
