# ViewportRoles

The color roles the 3D viewport uses, shown on a sketch edit and in part mode. Not a component you place, but the reference for the renderer.

"Pick" in this system means "select in the viewport". The same click is pink while an edit is open (it feeds the edit) and blue when none is (it's just selection).

**Sketch (only exists inside an edit)**
- `geo-under` underconstrained entities (blue), `geo-fixed` fully constrained entities and constraint glyphs (white), `geo-dim` dimensions (pale yellow).
- Construction geometry is a dashed stroke in its state color: a style, not a hue.
- Closed regions fill with `geo-fill`; hover brightens to `geo-fill-hover`.
- **What you select while editing is `mutation-light`** and drawn thicker, because that selection is an input to the open edit (lines to constrain, a profile face, a sketch plane). It never competes with blue entities.

**Part mode (outside edits)**
- Sketches render neutral (`text-disabled` lines), so blue is free for selection.
- Selected faces, edges and bodies: `pick-fill` tint plus a `pick-edge` outline. This replaces the orange face pick and the yellowish part tint.
- Related geometry (what the selected feature produced, or the part a picked face belongs to): `pick` edge only, no fill.
- Overconstrained or failing geometry: `geo-conflict` (= `error`).
- Hover anywhere: brighter, never a new hue.

**Contrast**: lines should reach 3:1 against what they cross. `geo-fill` was darkened from #5c5c5c to #3a3a3a so blue entities reach 3.35:1 and pink picks 5.5:1. `pick` on the current `body-default` reaches only 2.7:1, which is why the body color is an open decision.
