# FeatureRow

One entry in the feature tree or parts list: a `radius-control-sm` row whose fill shows interaction, whose icon badge shows health, and whose opacity shows presence. The three never mix.

**Interaction (row fill and label color)**
| State | Fill | Label |
|---|---|---|
| Rest | none | `text-2` |
| Hover | `raised` | `text` |
| Selected (`aria-selected`) | `select-bg` | `text` |
| Related to the selection | `related-bg` | unchanged (user, 2026-11-23: the fill alone carries it) |
| Editing (open mutation) | `mutation-bg` | `mutation-text`, with the commit pair (small size) |

The grey row in the preview (revolve 1) is the hover state, frozen for the picture. It is not a presence state: suppressed is the struck-through, faded look in the Presence column.

**Row buttons (edit, eye, more)** hover with `hover-tint`, a lighten over whatever fill the row has (user, 2026-12-05). The study had them hover with `raised`, the same grey as a hovered row, so pointing at a button on a hovered row changed nothing and on a selected, related or editing row it painted a grey patch on the colour. The commit pair keeps its own fills.

"Related" is what the old UI showed in the same dark blue as "selected": the sketch behind a selected extrude, the features and part behind a picked face. It is now visibly weaker, so you can tell what you clicked.

**Health (badge on the icon)**: none, `warn` dot, `error` dot, or `free` dot, ringed in the row's own fill. The label is **never** colored by status. Errors badge at the source; downstream features affected by it badge as warnings. The blue `free` dot (user, 2026-12-21) is for assembly parts only: the part can still move. It is a status, not a selection, so it has its own token.

**Presence (opacity 0.4)**: hidden rows (eye-off icon), suppressed rows, and rolled-back rows (below the rollback bar). The badge stays at full opacity, so a hidden sketch with a warning still shows it.

**Suppressed** (user, 2026-12-05): the solve skips a suppressed feature, so it has no health and never carries a badge. Its icon and label fade and one strike runs through both, icon included, up to the actions (not the label's own text decoration, which would skip the icon); its actions stay live: edit and eye do nothing on a skipped feature, so they give way to one **unsuppress** button (the app's `context-unsuppress` icon, a square with a play mark) beside the more menu. Unsuppress is one click from the row instead of a trip through the context menu.

**Rollback bar**: the squiggle between rows, `text-3`, brighter on hover, `ns-resize` cursor. It is the only squiggle in the app. It spans the full panel width, edge to edge through the panel's padding (user, 2026-12-05): it cuts the history in two, so it reads as a line across the panel, not as one more row.

The tree sits in a `radius-panel` (15px) surface with 8px padding, so the 7px rows nest exactly into its corners. Row height `h-sm`, `space-2` left padding and none on the right (user, 2026-12-05: the study's `space-3` / 2px left too much air), 2px between rows, icon 18px, actions are `h-sm` icon buttons. The panel head starts at the same 16px, so the title lines up with the row icons.
