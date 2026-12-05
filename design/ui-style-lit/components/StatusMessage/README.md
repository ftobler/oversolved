# StatusMessage

A warning or error about the feature being edited, docked directly under the edit panel.

**Placement**: outside the edit panel, so the panel never grows or shrinks and nothing in it jumps when a message appears or clears. The message is its own frosted surface, positioned (not flowed) `space-1` (4px) below the panel, the same width, so it reads as attached. It overlays the viewport rather than pushing anything down. It belongs to the edit: it appears and disappears with it.

**Look**
- Corners: `radius-panel` (15px), the same as the edit panel above it.
- Fill: `warn-bg` / `error-bg` laid over `surface-frost`, with the same blur and `shadow-float` as the panel. No border.
- Icon: 18px in a 20px column, status color (`warn`, or `error-text` for errors), centred on the 20px first line. The same size and column as the edit panel's header icon.
- Spacing: `space-2` above and below, `space-3` left and right, warning and error alike (user, 2026-12-05). The icon column starts 12px in and the text 40px in (icon column plus `space-2`), the same column as the edit panel's icon and labels above it, which moved in from 20px to 12px in the same pass.
- **One colour** (user, 2026-12-05): the icon and all the text share the status colour, `warn` for a warning and `error-text` for an error. No line is grey or white. The rule is that icon and text always match.
- **Title**: `body-strong` (weight 500), status color. A short noun phrase saying what happened ("Underconstrained", "Corner round doesn't fit at 13 mm"). It stands out from the detail by weight only.
- **Detail**: `body`, status color. What it means or what to do.
- **Code** (kernel reasons like `build_not_done`): a collapsed Details line in mono, status color. Never in the sentence.

**Messages with one string**: if a message has no title and detail, show the whole string in the status colour beside the icon. To get the two-part look from today's messages, split at the first colon: "Underconstrained: 50 degrees of freedom. Free: spline 1, …" becomes title "Underconstrained" and detail "50 degrees of freedom. Free: spline 1, …".

Long lists ("Free: spline 1, line 1, arc 1 and 2 more") stay in the detail, as plain text.

`role="status"` for warnings, `role="alert"` for errors.

**No inline action.** The study showed a "Show free entities" link under the detail; the app has no such action, so it was removed (user, 2026-12-05). A message only reports.
