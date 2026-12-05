# IconSet

**An independent take, not the app's icons (user, 2026-12-05).** Drawn without the app's icon set and often wrong; the generator in `oversolved/icons/` stays the source of truth. Use this sheet only to compare against an app icon that is being reworked, on the user's request. See `assets/Icons/README.md`.

The full Oversolved tool icon set on one sheet, labeled by file name, with a sample of the floating tool strip at real size.

The files live in the **Icons** asset group (`assets/Icons/<name>.svg`); that group's README lists every icon with its tool name. Names marked with an amber `?` were guessed from the toolbar pictures.

**Style**
- 24px grid, 1.75 stroke, round caps and joins, outline only. Fills only for small points and for the source item in a pattern icon.
- `currentColor`: icons take the text color of their button: `text-2` at rest, `text` on hover, `text` on `select-bg` when the tool is active.
- One metaphor per tool family: a box with an arrow for features that add material (extrude, revolve, sweep), the corner for edge features (fillet, chamfer), dashed lines for reference and construction geometry.
- Mirror icons are the same in part and sketch mode, as are the linear pattern icons; the toolbar already says which mode you are in.

**Drawing a new icon**: start from the closest sibling, keep the content inside 3–21, use at most one dashed stroke, and check it at 20px on `surface-frost`, where it will actually be seen.
