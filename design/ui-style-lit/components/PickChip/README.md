# PickChip

A pick chip: a reference picked as input to the open edit (a profile face, a sketch plane, open faces of a shell). It's pink because it is part of the mutation.

- **Chip**: `mutation` fill, 6px left and 4px right padding (handle and X sit close to the edge, so the label gets the width), `on-mutation` text, `h-sm` at `radius-control-sm`, flat, drag handle on the left, remove (X) on the right.
- **Slot** (`.os-chips`): a flat, darker `well` (`radius-control`, no border) that holds one or more chips with `space-1` gaps.
- **Active slot**: the slot that receives the next viewport pick shows the `focus-ring`, drawn inside the box so it never touches the rows around it in a dense panel. It is the only ring in the system: every other control dropped its focus ring (user, 2026-12-05). Replaces the orange outline in the bug report's selection set, since orange means warning.
- **Empty slot**: a `text-3` hint saying what to pick.

The same geometry is drawn in `mutation-light` in the viewport while it's referenced, so chip and geometry read as one thing. In a mate, reference B's chip and geometry are violet-blue instead (`mate-ref-b`, user, 2026-12-15), so the two references read apart.

**Dragging to reorder** (the order matters for multi-profile features like loft and sweep):
- Grab by the ≡ handle (`grab` cursor). The chip lifts: it gets the lit finish for colored fills (`mutation-top` → `mutation-bottom`, `shadow-lit-color`) plus a soft drop shadow, and follows the pointer slightly offset. It's the one time a chip is lit, because it's the one time it's physically raised.
- Where it came from, an empty `well` placeholder with a faint inner edge keeps its place, so the list doesn't jump.
- Where it will land, a 2px `insert-line` (white) shows between chips, centred in the 4px gap so the chips around it do not move. White, not `accent`: the drag moves a pick inside the open edit, it does not select anything.
- Esc cancels and the chip drops back to its place; nothing else in the panel moves during the drag.

**Faults on a pick** (history: Oversolved's app draws the same three states, outside this repo). Shape, handle and remove stay; only the fill and label change, and each takes its hue job:
- **Unresolved** (`.is-unresolved`, app `.unresolved`): the last solve matched the pick to nothing (stale or deleted). `warn-chip` fill, `text` label struck through, hover title "Could not be resolved; re-pick it".
- **Failed** (`.is-failed`, app `.failed`): the pick resolved but the feature could not be applied with it (a radius past what the edge admits). `error-chip` fill, `text` label, not struck through, hover title "Could not be applied in the last solve".
- **Inactive** (`.is-inactive`, app `.inactive`, bug report only): a valid pick that is not in the current view, such as one made at another rollback position. The normal pink chip at 0.45 opacity, not struck through: the pick is not stale. A fault wins over inactive.

**Many picks** (open faces of a shell, edges of a fillet): the slot grows to five chips, then scrolls (`.os-scroll`). A count sits right-aligned in the slot's label line ("12 faces") so the total is visible without scrolling: a specified exception to left alignment.

**Scrollbar** (`.os-scroll`, for any panel or slot that overflows, the feature tree included): 4px wide, white at 16%, rounded ends, no track and no arrows. It brightens to 28% while the pointer is over the scrolling area and 40% while dragged. It sits in a reserved 10px gutter (`scrollbar-gutter: stable`), so chips and rows never shift when it appears, and their X buttons stay clear of it. Firefox gets the thin native bar in the same color.
