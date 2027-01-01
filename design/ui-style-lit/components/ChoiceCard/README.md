# ChoiceCard

A choice between options that each need a sentence of explanation, as in the STEP import dialog.

- **Block**: flat `raised` fill, `radius-block`, `space-4` padding, no border. Selected cards are flat `select-bg`. The icon always has the same color as the title (`text`); selection is shown by the fill, not by recoloring the icon.
- **Selected**: `select-bg` fill. No border, no radio dot, no recolored icon.
- **Content**: 24px icon, title in `body-strong`, description in `body` and `text-3`, all left-aligned.
- Behaves as a radio group (`role="radiogroup"`, arrow keys move selection).
- **No default is required.** The preview shows one card selected only to show the selected look; it is not a rule that a choice group starts with an option chosen. Whether one is preselected is the dialog's own decision. (Oversolved's STEP import dialog does preselect "Add as one part" on every open, in its own code outside this repo; that is that dialog's behaviour, not this component's.)

For 2–3 options that don't need a description, use Segmented instead.
