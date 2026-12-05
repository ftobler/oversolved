# Toolbar

Two layers: the **app bar** is chrome touching the window edge (square, `chrome` fill); the **tool strip** floats over the viewport as a frosted strip.

**App bar**: ghost icon buttons at `h-md`, breadcrumbs (`text-3` / current in `text`), unsaved dot on the save icon. Groups separated by `space-6` of empty space.

**Tool strip**: frosted (`surface-frost` + `frost-blur`), `radius-panel`, `shadow-float` (which carries the edge hairline), 4px padding. Starts with the mode switch (Segmented), then tool groups.
- Tools are rounded-square `h-md` (36px) ghost icon buttons, the same size as the app bar's buttons and the mode switch's segments, so every button in the header rows is one size (user, 2026-12-05; the study had `h-lg` 44px tools beside 36px segments). Icons stay 20px; the smaller button only trims the margin around them. The active tool is flat `select-bg` (`aria-pressed`).
- Groups are separated by a `space-6` gap. **No squiggle separators**: the squiggle means the rollback bar and nothing else.
- No pink here except the mode switch while a sketch is being edited.

If the strip ever needs to stay docked instead of floating, it becomes chrome (square, `chrome` fill) and only its buttons follow the control rules.

**Hover label**: hovering a tool (or reaching it with the keyboard) shows a small label under it after about 300ms: the tool name in `small` and its shortcut after it in `text-3` ("Fillet F"). It's the same label as the TileMenu's hover variant: `control` fill, 7px corners, the lit contact shadow, left edge aligned with the tool's left edge. It appears instantly when moving from one tool to the next once one label is open, so scanning the strip doesn't wait on every icon. A tool without a shortcut shows its name alone.

**Floating or docked? (open decision)** The preview shows both.
- **Floating strip**: matches the frosted panels and gives the viewport the full height. Its weak point is width: part mode and sketch mode have different numbers of tools, so the strip changes width when you switch modes, and its right edge jumps. It can be pinned to the left edge (aligned with the Features panel) so only the right end moves, or given a fixed width with empty space in the shorter mode.
- **Docked band**: the tools sit in a second row of the square chrome, directly under the app bar, in the same `chrome` color so the two rows read as one header. The width is always the window's width, so switching modes only changes how far the tools reach, and nothing moves. It costs one row of viewport height. Buttons still follow the control rules (rounded squares, lit selected mode, hover labels).
