# ViewportRoles

The color roles the 3D viewport uses, shown on a sketch edit and in part mode. Not a component you place, but the reference for the renderer.

"Pick" in this system means "select in the viewport". The same click is pink while an edit is open (it feeds the edit, and becomes a pink chip) and orange when none is (it's just selection). Decided by the user, 2026-12-05: pink as drawn, but orange instead of the study's blue outside edits (reasons in RECONCILE). The pink picks must not share a hue with the preview overlay, which moved from `#bb5be1` to violet `#a878ff` when this landed (2026-12-08).

**Colour fidelity**: the renderer tone maps almost every material, so the screen does not show the hex that is set (the study's colours were sampled from tone-mapped screenshots). Selection marks (pick edges, selected sketch lines, preview wires) are drawn in the colour the output transform maps onto their token (`markColor` in the app), so they show exactly the token, and the viewport pink matches the chip pink. A material's `toneMapped={false}` cannot do this in the part viewport, whose output pass tone-maps the whole frame. Shaded face tints stay tone mapped.

**Sketch (only exists inside an edit)**
- `geo-under` underconstrained entities (blue), `geo-fixed` fully constrained entities and constraint glyphs (white), `geo-dim` dimensions (pale yellow).
- Construction geometry is a dashed stroke in its state color: a style, not a hue.
- Closed regions fill with `geo-fill`; hover brightens to `geo-fill-hover`.
- **What you select while editing is `mutation-light`** and drawn thicker, because that selection is an input to the open edit (lines to constrain, a profile face, a sketch plane). It never competes with blue entities.

**Part mode (outside edits)**
- Sketches render neutral (`text-disabled` lines).
- Selected faces, edges and bodies: `pick-fill` (orange) tint plus a `pick-edge` (white) outline: the app's `COLOR_SELECTED` and `COLOR_PART_EDGE_SEL`. Whether the yellowish whole-part tint (`COLOR_PART_SELECTED` `#b5a16a`) becomes the orange tint is for the implementation to try in the renderer.
- Related geometry (what the selected feature produced, or the part a picked face belongs to): `pick-related` (cyan, the app's `COLOR_HINT`) edge only, no fill.
- Overconstrained or failing geometry: `geo-conflict` (= `error`).
- Hover anywhere: brighter, never a new hue.

**Contrast**: lines should reach 3:1 against what they cross. `geo-fill` was darkened from #5c5c5c to #3a3a3a so blue entities reach 3.35:1 and pink picks 5.5:1. The study's worry that a blue `pick` reached only 2.7:1 on `body-default` lapsed with the orange pick.
