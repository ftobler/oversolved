"""The view cube's corner glyphs.

Home left the cube canvas for a DOM button but keeps the picture the canvas
painted: a house with overhanging eaves, a chimney on the right slope, and a
door cut out of the body. The outline and the door are one evenodd fill, so the
door stays open exactly as the canvas's `fill('evenodd')` left it.
"""

import cairo

from icon_cairo import icon

# The canvas drew the house in a 13 x 12.5 px box. This scale puts that box in a
# 0.72 slice of the 24-unit icon, leaving the margin the stroked icons use.
_SCALE = 0.72 / 13
# The glyph's own centre is half a pixel low (apex at -6.2, floor at +6.3), so
# the icon shifts it up to sit centred in the square.
_Y_CENTER = 0.05

# House proportions, in the canvas glyph's px from its centre.
_APEX = 6.2
_EAVE = 0.5
_EAVE_HALF = 6.5
_WALL_HALF = 5
_WALL = 6.3
_CHIMNEY_LEFT = 3
_CHIMNEY_RIGHT = 4.5
_CHIMNEY_TOP = 4.8
_DOOR_HALF = 1.5
_DOOR_TOP = 3.8
_DOOR_BOTTOM = 6


def _roof_y(dx):
    """The roof line from the apex to the eave tip; the chimney's feet sit on it."""
    return -_APEX + (_APEX - _EAVE) * (dx / _EAVE_HALF)


def _point(dx, dy):
    """One canvas-glyph point, in icon units."""
    return 0.5 + dx * _SCALE, 0.5 + (dy - _Y_CENTER) * _SCALE


def _loop(ctx, points):
    ctx.move_to(*_point(*points[0]))
    for point in points[1:]:
        ctx.line_to(*_point(*point))
    ctx.close_path()


@icon("app/src/assets/icons/gizmo-home.svg")
def gizmo_home(ctx):
    _loop(ctx, [
        (0, -_APEX),
        (_CHIMNEY_LEFT, _roof_y(_CHIMNEY_LEFT)),
        (_CHIMNEY_LEFT, -_CHIMNEY_TOP),
        (_CHIMNEY_RIGHT, -_CHIMNEY_TOP),
        (_CHIMNEY_RIGHT, _roof_y(_CHIMNEY_RIGHT)),
        (_EAVE_HALF, -_EAVE),
        (_WALL_HALF, -_EAVE),
        (_WALL_HALF, _WALL),
        (-_WALL_HALF, _WALL),
        (-_WALL_HALF, -_EAVE),
        (-_EAVE_HALF, -_EAVE),
    ])
    _loop(ctx, [
        (-_DOOR_HALF, _DOOR_BOTTOM),
        (_DOOR_HALF, _DOOR_BOTTOM),
        (_DOOR_HALF, _DOOR_TOP),
        (-_DOOR_HALF, _DOOR_TOP),
    ])
    ctx.set_fill_rule(cairo.FILL_RULE_EVEN_ODD)
    ctx.fill()
