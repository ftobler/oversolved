# Button

A rounded-rectangle text button. The primary is lit; everything else is flat and borderless.

**Variants**
- **Primary** (`accent-top` → `accent-bottom` gradient, `shadow-lit-color`, `on-accent` text): at most one per view, for the thing the view is for (Restore changes, Insert, Download).
- **Secondary** (flat `control`, no border): every other button. This is the default. If one secondary must stand out (rare), add `.os-btn--lit`.
- **Ghost** (no fill, `text-2`): low-emphasis actions inside panels, like "Add selection set".
- **Danger** (`error` fill): only to confirm something destructive, and only in a confirmation dialog.

**Size**: `h-md` (36px) with 14px horizontal padding, dialogs and their footers included (user, 2026-12-05). In the dense edit panel it is `h-sm` like every control there.

**States**: hover is brighter (`filter: brightness`), never a new hue. No focus ring (user, 2026-12-05: the ring is gone from every control except the pick-chip box's active slot); the primary's fill marks the Enter action. Disabled drops the finish (flat `raised`, no highlight or ring) with `text-disabled`; it should be rare, so prefer an enabled button that explains itself.

**Don't**: give a button a border, use pink (pink means an open edit), or make the disabled primary a different blue (the old Insert button looked muted teal, not disabled).

Footer order: primary first, then secondary, right-aligned.
