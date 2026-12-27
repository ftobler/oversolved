# ColorControls

The slider and color swatch, as used in the Part color dialog.

**Slider** (lit)
- Built like the Switch: the track is as tall as the thumb (16px), with 5px corners, flat and borderless. The part up to the thumb is flat `accent`, the rest flat `track`.
- Thumb: a 16px rounded square (5px corners) with the grey lit finish (`control-top` → `control-bottom`, `shadow-lit`), the same part as the Switch thumb. No ring; it's the only lifted element.
- Label left (`body`, `text-2`), value right-aligned in tabular figures (`body`, `text`): one of the specified exceptions to left alignment. All sliders in a group share one label column so the tracks line up.
- No focus ring (user, 2026-12-05).

**Swatch** (lit)
- A 28px circle in the color itself, finished like a lit control: a faint top-to-bottom shading over the color (white 7% at the top to black 7% at the bottom), a 1px top highlight and an inner 6% white ring, and the tiny contact shadow underneath. Every swatch gets the same finish, so dark and light colors all read as round chips sitting on the panel; the inner ring keeps black and near-surface swatches from disappearing.
- The finish sits in a `::after` overlay, so the swatch's own background can be any color set inline.
- Presets and greys in two rows, `space-2` apart, left-aligned.
- **Selected**: a 2px `accent` ring with a 2px `surface` gap (selection is blue). No white ring.

**Hex field**: a Field with a small swatch at its start and the value in mono (a code-like value), right-aligned in its row. No border.
