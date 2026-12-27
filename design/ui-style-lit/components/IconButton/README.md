# IconButton

A rounded-square icon-only button (`radius-control`, `radius-control-sm` at `h-sm`). Ghost buttons are flat; pressed ones are flat `select-bg`; commit and discard form the commit pair (below).

**Variants**
- **Ghost** (default): no fill at rest, `raised` on hover. App bar, row actions, dialog close.
- **Pressed / active tool**: `select-bg`, set with `aria-pressed="true"`. Replaces the square blue tool highlight.
- **Commit pair** (`.os-pair`): commit (`commit-top` → `commit-bg`, `on-commit` check) and discard (`discard-top` → `discard-bg`, `on-discard` X) joined into one control: outer corners rounded, inner corners square, a 1px seam between them and one shared contact shadow underneath. They always appear together, so they are one thing. `h-sm` in the edit panel's header (sized by the panel) and on the editing row (`.os-pair--sm`).

**Unsaved indicator**: a 7px `accent` dot (`.os-dot`) on a neutral save icon. Replaces the yellow save icon, because amber means warning.

**Sizes**: `h-sm` inside rows, panel headers and dialog heads, `h-md` in the app bar and the tool band (one size across both header rows). Icons are 20px (17px at `h-sm`).

Every icon button needs an `aria-label`.
