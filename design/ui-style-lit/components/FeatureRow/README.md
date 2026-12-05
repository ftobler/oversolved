# FeatureRow

One entry in the feature tree or parts list: a `radius-control-sm` row whose fill shows interaction, whose icon badge shows health, and whose opacity shows presence. The three never mix.

**Interaction (row fill and label color)**
| State | Fill | Label |
|---|---|---|
| Rest | none | `text-2` |
| Hover | `raised` | `text` |
| Selected (`aria-selected`) | `select-bg` | `text` |
| Related to the selection | `related-bg` | `related-text` |
| Editing (open mutation) | `mutation-bg` | `mutation-text`, with the commit pair (small size) |

"Related" is what the old UI showed in the same dark blue as "selected": the sketch behind a selected extrude, the features and part behind a picked face. It is now visibly weaker, so you can tell what you clicked.

**Health (badge on the icon)**: none, `warn` dot, or `error` dot, ringed in the row's own fill. The label is **never** colored by status. Errors badge at the source; downstream features affected by it badge as warnings.

**Presence (opacity 0.4)**: hidden rows (eye-off icon), suppressed rows (label struck through as well, so suppressed reads differently from hidden), and rolled-back rows (below the rollback bar). The badge stays at full opacity, so a hidden sketch with a warning still shows it.

**Rollback bar**: the squiggle between rows, `text-3`, brighter on hover, `ns-resize` cursor. It is the only squiggle in the app. It spans the full panel width, edge to edge through the panel's padding (user, 2026-12-05): it cuts the history in two, so it reads as a line across the panel, not as one more row.

The tree sits in a `radius-panel` (15px) surface with 8px padding, so the 7px rows nest exactly into its corners. Row height `h-sm`, `space-2` left padding and none on the right (user, 2026-12-05: the study's `space-3` / 2px left too much air), 2px between rows, icon 18px, actions are `h-sm` icon buttons. The panel head starts at the same 16px, so the title lines up with the row icons.
