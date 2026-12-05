# ChoiceCard

A choice between options that each need a sentence of explanation, as in the STEP import dialog.

- **Block**: flat `raised` fill, `radius-block`, `space-4` padding, no border. Selected cards are flat `select-bg`. The icon always has the same color as the title (`text`); selection is shown by the fill, not by recoloring the icon.
- **Selected**: `select-bg` fill. No border, no radio dot, no recolored icon.
- **Content**: 24px icon, title in `body-strong`, description in `body` and `text-3`, all left-aligned.
- Behaves as a radio group (`role="radiogroup"`, arrow keys move selection).

For 2–3 options that don't need a description, use Segmented instead.
