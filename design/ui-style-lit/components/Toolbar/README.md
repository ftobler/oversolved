# Toolbar

One header of two rows touching the window edge: the **app bar**, and the **tool band** docked directly under it (user, 2026-12-05). Both are square `chrome` with no line between them, so they read as one surface. The header is always as wide as the window, so switching modes only changes how far the tools reach and nothing moves.

In Oversolved's app since 2026-12-08 (history; the app lives outside this repo): `.app-header` over `.editor-toolbar`.

**App bar**: ghost icon buttons at `h-md`, breadcrumbs (`text-3` / current in `text`), unsaved dot on the save icon. Groups separated by `space-6` of empty space. A **rename** button sits between the document name and undo (user, 2026-12-05), with the same text-cursor icon as the edit panel's rename.

**Tool band**: starts with the mode switch (Segmented), then tool groups.
- Tools are rounded-square `h-md` (36px) ghost icon buttons with 20px icons, the same size as the app bar's buttons and the mode switch's segments, so every button in the header is one size (user, 2026-12-05). The active tool is flat `select-bg` (`aria-pressed`).
- Groups are separated by a `space-6` gap. **No squiggle separators**: the squiggle means the rollback bar and nothing else.
- No pink here except the mode switch while an edit is open (a sketch, or a sheet feature).

**Hover label**: hovering a tool (or reaching it with the keyboard) shows a small label under it after about 300ms: the tool name in `small` and its shortcut after it in `text-3` ("Fillet F"). It's the same label as the TileMenu's: `control` fill, 7px corners, the lit contact shadow, left edge aligned with the tool's left edge. It appears instantly when moving from one tool to the next once one label is open, so scanning the band doesn't wait on every icon. A tool without a shortcut shows its name alone.
