# EditPanel

The floating panel for the feature being edited. Its pink title, and nothing else in it, says "an edit is open".

- **Surface**: frosted (`surface-frost` + `frost-blur`), `radius-panel` (15px), `shadow-float`, `space-2` padding, 380px wide, `space-4` from the viewport edge.
- **Header**: feature icon and name in `mutation-text` (`title-regular` style), rename, then the commit pair (green check and dark red X joined into one control). The same pair appears on the editing row in the tree.
- **Body**: property rows (`.os-prop`). Reference inputs are PickChip slots stacked under their label. Values are Fields, Selects, or Segmented controls for 2–3 options.
- **Fields stay neutral `well`**, not pink-tinted; the title and chips carry the mutation.
- **Status**: warnings and errors dock 4px under the panel as a separate StatusMessage surface of the same width. Never inside the panel: the panel's height must not change when a message comes and goes, or the fields would jump under the cursor.

**Density (user, 2026-12-05): packed like the feature tree.** Every one-line control in the panel is `h-sm` (28px) at `radius-control-sm`: fields, selects, the segmented track, the header's icon buttons and commit pair. A property row is its control plus 1px above and below, so rows step 30px, the same rhythm as FeatureRow (28px rows, 2px apart). Pick chips shrink to 24px in a 2px-padded slot, so a one-chip slot is one row tall; field actions are 24px. Stacked labels sit 2px over their slot. The header is a 28px row, 2px above the first property.

**Grid**: the panel's padding is `space-2` on every side, and rows inset their content by `space-1` on the left only. So content starts 12px in (labels, the header icon), text beside an icon starts 40px in (the 20px icon column plus `space-2`), and every control ends 8px from the right edge, where the commit pair ends. At the study's 20px the left gap read wider than the ~14px above the header icon (user, 2026-12-05); 12px plus the icon's side bearing matches it. The docked StatusMessage uses the same 12px column, so its icon sits under the panel's.

**Header hairline** (user, 2026-12-05): the dialog's header line, the `edge` token, full bleed under the head, `space-2` (8px) below it, the same as the panel padding above, so the head and the commit pair sit centred between the panel's top edge and the line (user, 2026-12-05); 4px above the first row. The head draws it, so every edit panel has it without extra markup. Dialogs keep `h-md` / `h-lg`: the dense size is for panels beside the tree. (App today: 24px fields on a 30px row, `.feature-field-input` / `.feature-field-row` with a 6px gap.)

**Reverse direction**: a length that can point either way (Distance on extrude, depth on cut) gets a field action toggle inside its field, after the unit (`.os-field-btn`, `switch-vertical` icon). Off: ghost, `text-3`. On (reversed): `select-bg` with an `accent` icon, `aria-pressed="true"`. It flips the direction without changing the value, so the number stays positive and the preview arrow flips in the viewport. It sits inside the field so the property column keeps its width and the toggle reads as part of that one value.

**Add 90°**: every angle field (twist, taper, revolve angle, pattern angle) gets a field action that adds 90° to the value (`rotate-clockwise-2` icon), styled exactly like the reverse toggle. It is a momentary button, not a toggle: it has no pressed state, only hover. It wraps at 360°, and shift-click subtracts 90°.
