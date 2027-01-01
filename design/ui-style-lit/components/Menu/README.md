# Menu

A popover list: a frosted surface with `h-sm` items at `radius-control-sm`. It is the list a Select opens, a checkable popover (the View popover), or a list whose items have no icon.

Commands are not a Menu: right-click and ⋮ menus are TileMenu (user, 2026-12-05).

In Oversolved's app (history; the app lives outside this repo): its shared Select sheet is this sheet, the list a Select opens.

- **Surface**: frosted (`surface-frost` + `frost-blur`), `radius-menu` (12px), 5px padding, `shadow-float`. Item radius (7px) plus padding (5px) equals the 12px corner, so the first and last items nest exactly. Menus don't take the 24px dialog radius: around rows this small it looks bloated.
- **Items**: `body` style in sans, `text`, left-aligned. An 18px check column comes first, so labels line up whether or not their item is checked.
- **Hover** and the keyboard highlight: `raised`.
- **Current or checked** items (a Select's value, the View popover): `select-bg` with a check icon in the label's color.
- **Disabled** items: `text-disabled`, no hover, `aria-disabled`.
- **Sections**: `small-strong` labels (sentence case, `text-3`, left-aligned), never divider lines.

No cascading submenus.
