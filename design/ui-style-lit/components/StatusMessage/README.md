# StatusMessage

A warning or error about the feature being edited, docked directly under the edit panel.

**Placement**: outside the edit panel, so the panel never grows or shrinks and nothing in it jumps when a message appears or clears. The message is its own frosted surface, positioned (not flowed) `space-1` (4px) below the panel, the same width, so it reads as attached. It overlays the viewport rather than pushing anything down. Its left padding is `space-5` (20px), so the icon lines up with the panel's property labels. It belongs to the edit: it appears and disappears with it.

**Look**
- Corners: `radius-panel` (15px), the same as the edit panel above it.
- Fill: `warn-bg` / `error-bg` laid over `surface-frost`, with the same blur and `shadow-float` as the panel. No border.
- Icon: 20px, status color (`warn`, or `error-text` for errors), top-aligned with the first line.
- **Title**: `body-strong`, status color. A short noun phrase saying what happened ("Underconstrained", "Corner round doesn't fit at 13 mm").
- **Detail**: `body`, `text-2`. What it means or what to do.
- **Code** (kernel reasons like `build_not_done`): a collapsed Details line in mono `text-3`. Never in the sentence.

**Messages with one string**: if a message has no title and detail, show the whole string in `text` beside the colored icon. To get the two-part look from today's messages, split at the first colon: "Underconstrained: 50 degrees of freedom. Free: spline 1, …" becomes title "Underconstrained" and detail "50 degrees of freedom. Free: spline 1, …".

Long lists ("Free: spline 1, line 1, arc 1 and 2 more") stay in the detail. If they become interactive later (click to highlight the entity), make them text links in `accent`, not chips; chips are pink and mean "input to this edit".

`role="status"` for warnings, `role="alert"` for errors.

**Inline action** (optional): one text link under the detail, `accent` with underline, verb first ("Show free entities", "Add to it instead"). One action at most; anything bigger belongs in the edit panel.
