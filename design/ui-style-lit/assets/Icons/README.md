# Icons

**The study's own icon set (user, 2026-12-05).** The designer drew this set independently, from screenshots, without the app's icons, so many are guessed: guessed names, guessed meanings, shapes that do not match the tool. It is the study's optional sample set: most of it looks right and some icons are better than the app's, mostly because they are simpler. Names marked *(guessed)* below were read from the toolbar pictures, and "wrong" means "not checked against the tool", not "worse".

The designer's description of the set follows.

Oversolved's tool icons: 71 outline icons drawn for this system, one per tool in the part and sketch toolbars plus the app bar.

- **Grid**: 24×24 viewBox, drawn inside 3–21. Shown at 20px in the app (`.ti`, `font-size: 20px`), 17–18px inside rows and fields.
- **Stroke**: 1.75, round caps and joins, no fills except small dots and the one filled square that marks the source item in a pattern.
- **Ink**: single ink, `currentColor`. Inline the SVG (or use it as a CSS mask) so it takes `text-2` at rest, `text` on hover and `accent`/`mutation-text` in their states. In an `<img>`, as in this Assets view, `currentColor` renders black.
- **Dashed strokes** (`2 2.5`) mean construction, reference or "the part that goes away" (trim, offset, draft reference).
- Names marked *(guessed)* were read from the toolbar pictures and may not match the feature's real name in the app: rename the file and its entry when they're wrong.

The GitHub mark in the app bar isn't included: use GitHub's own logo file for it.

## App

- `menu.svg` — Menu
- `undo.svg` — Undo
- `redo.svg` — Redo
- `save.svg` — Save
- `duplicate.svg` — Duplicate
- `export.svg` — Export
- `import.svg` — Import
- `console.svg` — Console
- `help.svg` — Help
- `bug.svg` — Report a bug

## Modes

- `mode-sketch.svg` — Sketch mode
- `mode-part.svg` — Part mode

## Part

- `sketch-new.svg` — New sketch
- `plane-new.svg` — New plane
- `extrude.svg` — Extrude
- `revolve.svg` — Revolve
- `sweep.svg` — Sweep
- `loft.svg` — Loft *(guessed)*
- `helix.svg` — Helix / thread *(guessed)*
- `thicken.svg` — Thicken *(guessed)*
- `offset-face.svg` — Offset face *(guessed)*
- `fillet.svg` — Fillet
- `chamfer.svg` — Chamfer
- `shell.svg` — Shell
- `draft.svg` — Draft *(guessed)*
- `scale.svg` — Scale *(guessed)*
- `datum-point.svg` — Point *(guessed)*
- `boolean.svg` — Boolean
- `bodies.svg` — Combine / split bodies *(guessed)*
- `mirror.svg` — Mirror
- `split.svg` — Split *(guessed)*
- `pattern-linear.svg` — Linear pattern
- `curve.svg` — Curve *(guessed)*
- `polyline-3d.svg` — 3D polyline *(guessed)*
- `pattern-circular.svg` — Circular pattern
- `delete.svg` — Delete
- `variables.svg` — Variables

## Sketch draw

- `select.svg` — Select
- `fit-width.svg` — Fit / span *(guessed)*
- `dimension.svg` — Dimension
- `line.svg` — Line
- `circle.svg` — Circle
- `arc.svg` — Arc
- `ellipse.svg` — Ellipse
- `spline.svg` — Spline
- `spline-points.svg` — Spline through points
- `point.svg` — Point
- `rectangle.svg` — Rectangle
- `rectangle-center.svg` — Center rectangle
- `polygon.svg` — Polygon

## Sketch edit

- `distance.svg` — Distance *(guessed)*
- `sketch-mirror.svg` — Mirror
- `sketch-fillet.svg` — Sketch fillet
- `trim.svg` — Trim
- `split-curve.svg` — Split at point *(guessed)*
- `extend.svg` — Extend *(guessed)*
- `sketch-pattern.svg` — Linear pattern
- `offset.svg` — Offset
- `construction.svg` — Construction toggle *(guessed)*
- `image.svg` — Trace image *(guessed)*

## Constraints

- `horizontal.svg` — Horizontal
- `vertical.svg` — Vertical
- `coincident.svg` — Coincident
- `concentric.svg` — Concentric
- `equal.svg` — Equal
- `parallel.svg` — Parallel
- `perpendicular.svg` — Perpendicular
- `tangent.svg` — Tangent
- `midpoint.svg` — Midpoint
- `fix.svg` — Fix
- `auto-constrain.svg` — Auto-constrain *(guessed)*
