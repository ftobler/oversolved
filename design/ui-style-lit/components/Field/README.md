# Field

A single-line text or number input: a flat, darker `well` at `radius-control`: no border, no inner shadow.

- **Fill**: `well`, one step darker than the surface it sits on. Text `text`, placeholder `text-3`.
- **Unit suffix**: `small` in `text-3`, inside the field on the right (mm, deg).
- **Focus**: no ring (user, 2026-12-05); the caret marks the field being typed in.
- **Invalid**: a 1px inset `error` ring plus an `error-text` caption under the field saying what's needed. This is the only time a field shows a line.
- **Mono**: only for code-like values (expressions). Labels and menus stay sans.
- **Multi-line**: a textarea is more than one line tall, so it takes `radius-block` (16px), still filled `well`.
- **Note**: a one-line filled note beside a field is a `well` at `radius-control`, no border, so the boxes beside the fields share their corner.

Sizes: `h-md` in dialogs, `h-sm` in the dense edit panel, `h-lg` for the library search. Horizontal padding is 10px; the 9px corner barely touches text, so narrow fields (X/Y/Z groups) keep their space.

Replaces: the outlined rectangular inputs in the edit panel and bug report, the 8px rounded input in the Create workspace dialog, and the pink-tinted fields in the edit panel.

**Field action** (`.os-field--action` + `.os-field-btn`): one small toggle or button inside the field's right end, after the unit, for a convenience that belongs to that value only (reverse direction, pick from viewport, reset). `h-sm`, `radius-control-sm`, ghost at rest, `select-bg` + `accent` icon when pressed. One per field at most.

 Field actions come in two kinds with one look. **Toggles** (reverse direction) keep a pressed state: `select-bg` + `accent` icon while on. **Momentary actions** (add 90°) only change the value: hover shows `raised`, and there is no pressed state. A length that can flip gets the reverse toggle; an angle gets add 90°.
