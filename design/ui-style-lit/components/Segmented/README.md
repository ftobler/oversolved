# Segmented

A choice among 2–3 visible options: a flat `track` (one step lighter than the panel, no border) with a lit, full-height thumb. Both use `radius-control`, and the track is exactly as tall as other controls (`h-md`, `h-sm` in the edit panel). Icon segments are square, `h-md` × `h-md` (36px), so a two-icon switch is 72px wide, no wider than it needs to be.

One component replaces four current ones: the STEP/STL/YAML switch, the radio pills (All parts / Selected parts), the library clock/grid toggle, and the Sketch/Part mode buttons.

- **Text** or **icon** items; icon items are square at `h-md` (36px).
- **Width hugs the content.** A segmented control is only as wide as its items, even inside a column or panel that is wider. To fill a row (e.g. Operation in the edit panel), add `.os-seg--fill`: the items then share the width equally.
- The selected item is `control` with `text`; the others are `text-2`.
- **The selected thumb slides** to the chosen item in 0.2s ease; reduced motion turns the transition off.
- **Mode switch**: neutral in part mode. While a sketch or a sheet feature is being edited, its item (Sketch or Sheet) takes `mutation` fill (`.is-mutation`), because that is an open edit. It is never pink at rest.
- Use `role="group"` and `aria-pressed` on each button.

For options that need a description, use ChoiceCard. For 4+ options, use Select.
