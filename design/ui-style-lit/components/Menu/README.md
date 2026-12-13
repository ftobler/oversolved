# Menu

A popover list: a `surface` with `h-sm` items at `radius-control-sm`.

In the app: `components/shared/SelectMenu.tsx` is this sheet, the list a Select opens. The one the app had before (`.right-click-menu`) carried commands and became the TileMenu on 2026-12-08.

**Not for context menus (user, 2026-12-05).** Right-click and ⋮ menus are TileMenu. Menu is the list a Select opens, checkable popovers (the View popover), and lists whose items have no icon. The "context menu" wording below is the study's original framing; read it as "popover list".

- **Surface**: frosted (`surface-frost` + `frost-blur`), `radius-menu` (12px), 5px padding, `shadow-float`. Item radius (7px) plus padding (5px) equals the 12px corner, so the first and last items nest exactly. Menus don't take the 24px panel radius: around rows this small it looks bloated.
- **Items**: `body` style in **sans**. (The current context menu renders in mono; mono is only for code-like values.) Icon 18px in the same color as its label (`text`; `error-text` on Delete, `text-disabled` when disabled).
- **Hover**: `raised`. **Checked** items (the View popover): `select-bg` with a check icon.
- **Disabled** items (New sketch when nothing applies): `text-disabled`, no hover, `aria-disabled`.
- **Destructive** items (Delete) go last, after a `space-2` gap, in `error-text`.
- **Sections**: `small-strong` labels (sentence case, `text-3`, left-aligned), never divider lines.

**Context menus are TileMenu** (icon grid with a hint label). No cascading submenus in either kind.
