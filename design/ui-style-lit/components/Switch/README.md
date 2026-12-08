# Switch

An on/off flip switch for a binary property of the feature being edited ("Sections", "Keep path", "Merge result").

**Look** (segmented-style, chosen from the B concept)
- Track: 30×16, 5px corners, flat and borderless. Off: `track` grey. On: flat `accent` over the first 75% of the track, under the knob's left half; the last quarter stays grey, so the knob's anti-aliased corners leave no blue fringe on the right (user, 2026-12-05).
- Thumb: covers one half at full height (15×16, 5px corners) with the grey lit finish (`control-top` → `control-bottom`, `shadow-lit`), the same part as the selected segment and the slider thumb. It stays grey in both states; the track carries the color.
- Motion: the thumb slides across in 120ms; the track's colour switches with it (a two-part track does not crossfade, and the sliding thumb covers the change). No bounce.
- Focus: no ring (user, 2026-12-05). Disabled: 40% opacity, no hover.

**In a panel**: label on the left in the property column, switch left-aligned at the start of the value column, the same place a field starts. The row keeps the `h-md` height of field rows, so switches don't squeeze the panel's rhythm. No "On/Off" text beside it: the knob position and color already say it.

**Switch or checkbox?**
- **Switch** for a single binary property that takes effect straight away in the preview, as here. It replaces the native checkbox used for "Sections" today.
- **Checkbox** for choosing items from a list, or options confirmed later with a button (the bug report's "Attached data" list).
- If the two states need names that aren't "on" and "off" (Inward / Outward), use a Segmented control instead.

Markup: `<button class="os-switch" role="switch" aria-checked="true">` with a `.os-switch-knob` span (the thumb). Toggle `aria-checked`; the style follows it.

**Ported** 2026-12-08: `frontend/src/components/shared/Switch.tsx` (`.switch`, `.switch-knob`) draws every binary property in the app's edit panels, the section card, the drawing views and the value dialog. One difference: the app flips instantly, without the 120ms slide, under its no-transitions rule.
