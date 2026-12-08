# Dialog

A modal surface for a decision or a short form: the largest rounded surface in the system.

In the app since 2026-12-08: every dialog is the one shell, `components/dialogs/Dialog.tsx` with its sheet `Dialog.css` (see RECONCILE). Not yet carried over: the lit primary and flat secondary button fills, the ghost-danger Discard, and sentence-case titles.

- **Surface**: opaque `surface` on a `scrim` (dialogs are the one floating surface that is not frosted), `radius-surface`, `space-5` (20px) padding, `shadow-float`. 480px wide for confirmations, up to 1000px for pickers (Insert part).
- **Header**: optional icon (info circle, warning triangle, pencil for rename), in the same color as the title (`text`); the shape carries the meaning. Title in `title`, ghost close button.
- **Header hairline** (`.os-divider`): the `edge` line, full bleed under the header. Dialogs keep it; it gives them their structure.
- **Media wells** (preview, thumbnails): a `well` block at `radius-block` with the `edge` frame (`.os-framed`).
- **Body**: `body` style in `text-2`. Section labels left-aligned (`small-strong`, sentence case), help text left-aligned under its control.
- **Footer**: right-aligned, primary first, `h-md` (36px) buttons (user, 2026-12-05: the study's `h-lg` 44px read big; see the DialogSize card), `space-2` apart. One primary per dialog.
- **Enter and focus**: Enter runs the primary action; its fill already says so. No control shows a focus ring (user, 2026-12-05), the Rename field included: its caret shows where typing goes.
- **Titles in sentence case**: "Unsaved changes", "Rename part", "Part color" (not Title Case). Spell out "and": "Save and exit".
- **Icon by meaning**: a choice that can lose work is a `warn` triangle; the red error icon is for something that already failed. (Unsaved changes used the error icon.)
- **Three-way choices**: all buttons stay right-aligned in one group, like every footer. Order: primary, secondary, then the destructive option (Discard) last as a ghost button in `error-text`, so the red word is the one furthest from the habitual primary.
- **Inline label** (Rename): a single field may put its label to the left (`body`, `text-2`), field at `h-md`.

Forms inside dialogs use filled Fields (no border, including the Create workspace name field) and Segmented controls instead of radio pills.

**Links** in dialog copy (the welcome dialog's source link) are `accent` with a 1px underline, and the same after visiting. The browser's default purple is never shown.

**Single-action dialogs** (Welcome): one primary button with a verb ("Get started") rather than "OK".

**Header spacing** is kept tight: a `h-sm` close button so it doesn't make the header taller than the title. The head pulls 8px up into the 20px padding and sits 8px over the hairline, so the band from the top edge to the line is 48px (user, 2026-12-05: the study's 56px read a bit big). 16px from the hairline to the content. The head also reaches 4px out on each side, so the head icon and the close button sit as far from the side edge as from the top (26px to their centres), square in their corners (user, 2026-12-05).
