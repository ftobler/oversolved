# Button

A rounded-rectangle text button. The primary is lit; everything else is flat and borderless.

**Variants**
- **Primary** (`accent-top` → `accent-bottom` gradient, `shadow-lit-color`, `on-accent` text): at most one per view, for the thing the view is for (Restore changes, Insert, Download).
- **Secondary** (flat `control`, no border): every other button. This is the default. If one secondary must stand out (rare), add `.os-btn--lit`.
- **Ghost** (no fill, `text-2`): low-emphasis actions inside panels, like "Add selection set".
- **Danger** (`error` fill): only to confirm something destructive, and only in a confirmation dialog.

**Sizes**: `h-lg` in dialogs and dialog footers, `h-md` inside panels. Horizontal padding is 14px at `h-md` and 18px at `h-lg`.

**States**: hover is brighter (`filter: brightness`), never a new hue. Focus is the 2px `focus-ring` outline with a 2px offset, shown only for keyboard focus (`:focus-visible`): it marks where Tab has moved, so it usually sits on a button other than the primary. Never show it on the primary just because a dialog opened; the primary's fill already marks the Enter action. Disabled drops the finish (flat `raised`, no highlight or ring) with `text-disabled`; it should be rare, so prefer an enabled button that explains itself.

**Don't**: give a button a border, use pink (pink means an open edit), or make the disabled primary a different blue (the old Insert button looked muted teal, not disabled).

Footer order: primary first, then secondary, right-aligned.
