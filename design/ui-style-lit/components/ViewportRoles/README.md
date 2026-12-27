# ViewportRoles

The color roles the 3D viewport uses, shown in an open sketch, in an open feature edit and with nothing open. Not a component you place, but the reference for the renderer.

**The selection hue says what is open.** The same click means three things:

| Open | Selection | Why |
|---|---|---|
| Nothing | orange (`pick-fill` tint, `pick-edge` outline) | It's just selection (user, 2026-12-05: orange, since blue is the related hint) |
| A feature, instance or mate edit | pink (`mutation-light`) | It feeds the edit and becomes a pink chip (user, 2026-12-05) |
| A sketch | violet (`preview-edge`) | A sketch has no chips for its entities, so a selected line matches the preview outline instead (user, 2026-12-11) |

**Mate references** (user, 2026-12-15): inside an open mate editor reference A keeps the edit pink and reference B is violet-blue (`mate-ref-b`), on its chip and on its geometry alike, so the two picks read apart.

**Preview**: the wires of what an open edit will add, and the wireframe of a body it will remove, are the same violet, `preview-edge`. A sketch and a feature preview are never open at once, so the two meanings never meet.

**Colour fidelity**: the renderer tone maps almost every material, so the screen does not show the hex that is set. Selection marks (pick edges, selected sketch lines, preview wires) are drawn in the colour the output transform maps onto their token (`markColor` in the app), so they show exactly the token, and the viewport pink matches the chip pink. A material's `toneMapped={false}` cannot do this in the part viewport, whose output pass tone-maps the whole frame. Shaded face tints stay tone mapped.

**Sketch**
- `geo-under` underconstrained entities (blue), `geo-fixed` fully constrained entities and constraint glyphs (white), `geo-dim` dimensions (pale yellow).
- Construction geometry is a dashed stroke in its state color: a style, not a hue.
- Closed regions fill with `geo-fill`; hover brightens to `geo-fill-hover`.
- What you select is `preview-edge` and drawn thicker. It never competes with blue entities.

**Part mode**
- Sketches render neutral (`text-disabled` lines).
- Selected faces, edges and bodies with nothing open: `pick-fill` (orange) tint plus a `pick-edge` (white) outline: the app's `COLOR_SELECTED` and `COLOR_PART_EDGE_SEL`. Whether the yellowish whole-part tint (`COLOR_PART_SELECTED` `#b5a16a`) becomes the orange tint is for the implementation to try in the renderer.
- Related geometry (what the selected feature produced, or the part a picked face belongs to): `pick-related` (cyan, the app's `COLOR_HINT`) edge only, no fill.
- Overconstrained or failing geometry: `geo-conflict` (= `error`).
- Hover anywhere: brighter, never a new hue.

**Contrast**: lines should reach 3:1 against what they cross. `geo-fill` was darkened from #5c5c5c to #3a3a3a so blue entities reach 3.35:1, violet selections 3.7:1 and pink picks 5.5:1.
