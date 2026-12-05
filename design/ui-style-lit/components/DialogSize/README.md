# DialogSize

A comparison card for a decision: how tall a dialog's fields and footer buttons are. It is not a component. **Decided 36px** (`h-md`, user, 2026-12-05); the card stays as the record of the options. Only the control height differs between columns; the header here is the current Dialog header.

The same two dialogs, Rename part and Unsaved changes, in four columns. Only the control height and the control text size change; the dialog surface, header, hairline and copy are the Dialog card's.

- **24px, 12px text**: the app's dialogs today (`.dialog-component`: 24px fields; its `.btn` pills are about 30px).
- **28px, 14px text**: `h-sm`, the size the dense panels settled on, so one control size would run through the whole app.
- **36px, 14px text**: `h-md`, the study's general control size.
- **44px, 14px text**: `h-lg`, the study's dialogs as drawn. The user finds these a bit big (2026-12-05).

At 28px and below the controls take `radius-control-sm` (7px), as every `h-sm` control does; above, `radius-control` (9px).
