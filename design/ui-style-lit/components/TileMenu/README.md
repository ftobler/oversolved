# TileMenu

A context menu made of icon tiles instead of a list of text rows, for menus whose actions all have a clear icon (the feature and part context menus).

In the app since 2026-12-08: every command menu is the one component, `components/dialogs/TileMenu.tsx` with its sheet `TileMenu.css` (see RECONCILE), the workspace import menu included, with generator icons for its three items. A menu shorter than four items is as wide as its tiles. Not yet carried over: shortcuts in the hover label (the menu items carry none today).

**Decided (user, 2026-12-05): TileMenu over Menu for context menus.** Right-click and ⋮ menus become tiles; Menu stays only for lists (see Menu). In the app it replaced the list menu `.right-click-menu` for the menus built in `pages/buildContextMenu.ts` (part, sketch) and `utils/assemblyContextMenu.ts`, where every item already had an icon. The workspace import menu (`pages/Workspaces.tsx`: Import file, Import folder, Open archive) had no icons; it got three, drawn in the generator, and became a TileMenu too (user, 2026-12-05).

**Layout**
- A frosted small surface (`radius-menu` 12px, 5px padding) holding a grid of 40px tiles, four per row, 2px apart. Tile corners are `radius-control-sm` (7px), so 7 + 5 = 12 nests exactly.
- Tiles are flat and borderless: hover and keyboard focus show `raised`, like a row. Icons are 20px and take the tile's text color (`text`; `error-text` on Delete; `text-disabled` when disabled).
- Order follows the list menu it replaces. Delete is always the last tile.

**Where the text goes** (variant B, chosen): hovering a tile shows a small label under it with the action and its shortcut ("Rename F2"), the same `.os-tip` label the tool strip uses. On Delete the label is `error-text`, matching its icon.
- It appears after about 300ms, then instantly while moving from tile to tile, so scanning the grid doesn't wait on every tile.
- Keyboard focus shows the label immediately; screen readers get the name from the tile's `aria-label`.
- The label floats over the row below (`pointer-events: none`), and below the menu's edge for the bottom row, so the menu itself never changes size.

**Keyboard**: arrow keys move across the grid, Enter activates, Esc closes. The hint follows focus.

**When to use which**
- **TileMenu**: up to about 12 actions, all with icons, opened on right-click or the ⋮ button, used often enough that people learn the icons.
- **Menu (list)**: options that need words, checkable options (the View popover), anything longer than a handful of items. No Windows-style cascading submenus in either: if a menu needs a submenu, split it into a dialog or a panel instead.
