from icon_cairo import icon, px, stroke

from .helpers import _draw_arrow, _draw_rect_outline


@icon("app/src/assets/icons/drawing.svg")
def drawing(ctx):
    """A drawing sheet with its title block and one projected view."""
    _draw_rect_outline(ctx, 0.14, 0.86, 0.1, 0.9)
    _draw_rect_outline(ctx, 0.56, 0.86, 0.74, 0.9)
    _draw_rect_outline(ctx, 0.22, 0.44, 0.24, 0.58)
    ctx.move_to(0.33, 0.24)
    ctx.line_to(0.33, 0.58)
    ctx.move_to(0.22, 0.41)
    ctx.line_to(0.44, 0.41)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/drawing-sheet.svg")
def drawing_sheet(ctx):
    """The sheet row: page outline with the title block."""
    _draw_rect_outline(ctx, 0.16, 0.84, 0.1, 0.9)
    _draw_rect_outline(ctx, 0.54, 0.84, 0.72, 0.9)
    ctx.move_to(0.54, 0.81)
    ctx.line_to(0.84, 0.81)
    stroke(ctx, 1.2)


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


@icon("app/src/assets/icons/drawing-note.svg")
def drawing_note(ctx):
    """A note: a small page with two text lines and a leader."""
    _draw_rect_outline(ctx, 0.24, 0.74, 0.28, 0.7)
    ctx.move_to(0.32, 0.58)
    ctx.line_to(0.66, 0.58)
    ctx.move_to(0.32, 0.46)
    ctx.line_to(0.55, 0.46)
    ctx.move_to(0.24, 0.7)
    ctx.line_to(0.12, 0.84)
    stroke(ctx, 1.5)


@icon("app/src/assets/icons/drawing-text.svg")
def drawing_text(ctx):
    """A plain text: a serif capital T, with no page or leader of a note."""
    ctx.move_to(0.24, 0.66)
    ctx.line_to(0.24, 0.78)
    ctx.line_to(0.76, 0.78)
    ctx.line_to(0.76, 0.66)
    ctx.move_to(0.5, 0.78)
    ctx.line_to(0.5, 0.22)
    ctx.move_to(0.4, 0.22)
    ctx.line_to(0.6, 0.22)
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
