from icon_cairo import icon, stroke


@icon("app/src/assets/icons/feature-sheet-metal.svg")
def feature_sheet_metal(ctx):
    """Icon for Convert to sheet metal: a plate bent up at its edge, with the
    bend line dashed so the fold reads as a soft bend rather than a corner."""
    # The flat plate, in a light isometric.
    ctx.move_to(0.12, 0.62)
    ctx.line_to(0.58, 0.44)
    ctx.line_to(0.88, 0.56)
    ctx.line_to(0.42, 0.74)
    ctx.close_path()
    stroke(ctx, 1.5)

    # The bend: the plate's far edge turns up into a short flange.
    ctx.move_to(0.58, 0.44)
    ctx.line_to(0.58, 0.20)
    ctx.move_to(0.88, 0.56)
    ctx.line_to(0.88, 0.32)
    ctx.move_to(0.58, 0.20)
    ctx.line_to(0.88, 0.32)
    stroke(ctx, 1.5)

    # The neutral bend line, dashed: a sheet bend, not a sharp corner.
    for i in range(4):
        t0 = i / 4
        t1 = t0 + 0.12
        ctx.move_to(0.58 + 0.30 * t0, 0.44 - 0.12 * t0)
        ctx.line_to(0.58 + 0.30 * t1, 0.44 - 0.12 * t1)
    stroke(ctx, 1.0)


@icon("app/src/assets/icons/feature-edge-flange.svg")
def feature_edge_flange(ctx):
    """Icon for Edge flange: a flat plate with a flange turned up on one edge,
    the picked outline edge marked so the command reads as adding to an edge."""
    # The panel, lighter than Convert's: the flange is the new material.
    ctx.move_to(0.10, 0.66)
    ctx.line_to(0.52, 0.48)
    ctx.line_to(0.90, 0.62)
    ctx.line_to(0.48, 0.80)
    ctx.close_path()
    stroke(ctx, 1.5)

    # The flange: a short wall rising from the plate's far edge.
    ctx.move_to(0.52, 0.48)
    ctx.line_to(0.52, 0.22)
    ctx.move_to(0.90, 0.62)
    ctx.line_to(0.90, 0.36)
    ctx.move_to(0.52, 0.22)
    ctx.line_to(0.90, 0.36)
    stroke(ctx, 1.5)

    # The picked outline edge, double-marked: where the bend starts.
    ctx.move_to(0.51, 0.50)
    ctx.line_to(0.91, 0.64)
    stroke(ctx, 2.5)


@icon("app/src/assets/icons/feature-sheet-bend.svg")
def feature_sheet_bend(ctx):
    """Icon for Bend: a flat sheet with a dashed bend line across it and the
    part beyond the line lifted."""
    # The flat part of the sheet, left of the bend line.
    ctx.move_to(0.10, 0.62)
    ctx.line_to(0.46, 0.62)
    ctx.line_to(0.46, 0.72)
    ctx.line_to(0.10, 0.72)
    ctx.close_path()
    stroke(ctx, 1.5)

    # The part beyond the line, lifted about the bend.
    ctx.move_to(0.46, 0.62)
    ctx.line_to(0.84, 0.34)
    ctx.line_to(0.84, 0.44)
    ctx.line_to(0.46, 0.72)
    ctx.close_path()
    stroke(ctx, 1.5)

    # The dashed bend line across the sheet.
    for i in range(4):
        y0 = 0.44 + 0.42 * i / 4
        y1 = y0 + 0.10
        ctx.move_to(0.46, y0)
        ctx.line_to(0.46, y1)
    stroke(ctx, 1.0)


@icon("app/src/assets/icons/feature-sheet-metal-end.svg")
def feature_sheet_metal_end(ctx):
    """Icon for End sheet metal: the same bent plate, with a stop bar across its
    free edge so the row reads as "the sheet finishes here"."""
    # The flat plate and the turned-up flange, the Convert icon's shape.
    ctx.move_to(0.10, 0.64)
    ctx.line_to(0.52, 0.48)
    ctx.line_to(0.78, 0.58)
    ctx.line_to(0.36, 0.74)
    ctx.close_path()
    stroke(ctx, 1.5)
    ctx.move_to(0.52, 0.48)
    ctx.line_to(0.52, 0.26)
    ctx.move_to(0.78, 0.58)
    ctx.line_to(0.78, 0.36)
    ctx.move_to(0.52, 0.26)
    ctx.line_to(0.78, 0.36)
    stroke(ctx, 1.5)

    # The end stop: a short bar just past the free edge, with a tick into the
    # flange so it reads as a boundary rather than a second flange.
    ctx.move_to(0.86, 0.28)
    ctx.line_to(0.86, 0.62)
    stroke(ctx, 1.5)
    ctx.move_to(0.78, 0.36)
    ctx.line_to(0.86, 0.32)
    stroke(ctx, 1.0)


def _dashed_bend(ctx, x, y):
    """One dashed bend line across the blank, parallel to its far edge."""
    for i in range(4):
        t0 = i / 4
        t1 = t0 + 0.14
        ctx.move_to(x + 0.37 * t0, y + 0.14 * t0)
        ctx.line_to(x + 0.37 * t1, y + 0.14 * t1)
    stroke(ctx, 1.0)


@icon("app/src/assets/icons/feature-sheet-flat.svg")
def feature_sheet_flat(ctx):
    """Icon for Toggle flat view: the unfolded blank, its bend lines dashed so
    the view reads as the flat pattern the sheet folds from, not a bent plate."""
    # The flat blank, the same light isometric as the other sheet icons.
    ctx.move_to(0.08, 0.60)
    ctx.line_to(0.55, 0.40)
    ctx.line_to(0.92, 0.54)
    ctx.line_to(0.45, 0.74)
    ctx.close_path()
    stroke(ctx, 1.5)

    # Two bends, at the spacing the folded part would show.
    _dashed_bend(ctx, 0.2445, 0.53)
    _dashed_bend(ctx, 0.3996, 0.464)
