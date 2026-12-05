# Dialog

A modal surface for a decision or a short form: the largest rounded surface in the system.

- **Surface**: opaque `surface` on a `scrim` (dialogs are the one floating surface that is not frosted), `radius-surface`, `space-5` (20px) padding, `shadow-float`. 480px wide for confirmations, up to 1000px for pickers (Insert part).
- **Header**: optional icon (info circle, warning triangle, pencil for rename), in the same color as the title (`text`); the shape carries the meaning. Title in `title`, ghost close button.
- **Header hairline** (`.os-divider`): the `edge` line, full bleed under the header. Dialogs keep it; it gives them their structure.
- **Media wells** (preview, thumbnails): a `well` block at `radius-block` with the `edge` frame (`.os-framed`).
- **Body**: `body` style in `text-2`. Section labels left-aligned (`small-strong`, sentence case), help text left-aligned under its control.
- **Footer**: right-aligned, primary first, `h-lg` buttons, `space-2` apart. One primary per dialog.
- **Enter and focus**: Enter runs the primary action; its fill already says so, so it shows no ring when the dialog opens. The `focus-ring` (accent) appears only once the person moves focus with the keyboard (`:focus-visible`), on whichever control focus is on. A text field that receives focus on open (Rename) does show its ring, since that is where typing goes.
- **Titles in sentence case**: "Unsaved changes", "Rename part", "Part color" (not Title Case). Spell out "and": "Save and exit".
- **Icon by meaning**: a choice that can lose work is a `warn` triangle; the red error icon is for something that already failed. (Unsaved changes used the error icon.)
- **Three-way choices**: all buttons stay right-aligned in one group, like every footer. Order: primary, secondary, then the destructive option (Discard) last as a ghost button in `error-text`, so the red word is the one furthest from the habitual primary.
- **Inline label** (Rename): a single field may put its label to the left (`body`, `text-2`), field at `h-lg`.

Forms inside dialogs use filled Fields (no border, including the Create workspace name field) and Segmented controls instead of radio pills.

**Links** in dialog copy (the welcome dialog's source link) are `accent` with a 1px underline, and the same after visiting. The browser's default purple is never shown.

**Single-action dialogs** (Welcome): one primary button with a verb ("Get started") rather than "OK".

**Header spacing** is kept tight: a `h-sm` close button so it doesn't make the header taller than the title, 12px from the title to the hairline and 16px from the hairline to the content.
