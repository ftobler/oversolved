from icon_cairo import icon, stroke


@icon("frontend/src/assets/icons/feature-sheet-metal.svg")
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
