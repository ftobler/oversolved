# Oversolved Lit

**Oversolved Lit** is an alternative take on the Oversolved design system, kept side by side with it for comparison. Colors, surfaces, frosting and every color role are the same. Two things differ: one-line controls are **rounded rectangles** (`radius-control`, 9px) instead of pills, and there is **one quiet lit finish**, used only where something must stand out: the primary button, commit, and the selected segment. Everything else stays flat and borderless.

Oversolved is a browser-based parametric CAD tool: a feature tree on the left, a 3D viewport in the middle, an edit panel that floats on the right while a feature is being changed. The interface is dark, quiet and dense, so the model is the brightest thing on screen. It has a little personality — the pink and green logo, the squiggle of the rollback bar, big soft surfaces with crisp, tactile controls — and the system exists so that personality is applied the same way everywhere instead of differently per screen.

This system was built from screenshots of the app (library, part editor, sketch mode, dialogs, menus) and a design discussion. Colors were sampled from those screenshots; where a value differs from the current app, the token's usage note says "Changed" and why.

## The four rules

Everything else follows from these. When in doubt, apply them literally.

### 1. One line tall → `radius-control`. Holds things → larger radius.

| Class | Covers | Radius |
|---|---|---|
| Control | Buttons, icon buttons (rounded squares), fields, selects, search, segmented track and its full-height thumb, pick-chip slot | `radius-control` (9px) |
| Small control | Rows, menu items, chips, `h-sm` icon buttons | `radius-control-sm` (7px) |
| Panel | Features and Parts panels, edit panel, docked status message | `radius-panel` (15px), 8px padding |
| Dialog | Dialogs on the scrim | `radius-surface` (24px) |
| Small surface | Menus, popovers, dropdown lists | `radius-menu` (12px), 5px padding |
| Block | Multi-line things inside a surface: cards, thumbnails, choice cards, textareas, preview wells | `radius-block` (16px) |

Nesting: a child's radius is at most the parent's radius minus the parent's padding. Every container's radius is its children's radius plus its padding: 7px rows + 8px padding = 15px panels, 7px items + 5px padding = 12px menus. Only dialogs keep the big 24px corner; they hold large buttons and long text, so there is room for it.

`radius-pill` survives only for things that are round by nature: toggle switches, swatches, badges, slider tracks and thumbs.

Exception: **anything touching the window edge is square.** The app bar and the tool band under it are chrome (`chrome`, no radius). Anything floating over the viewport is rounded.

Exception: **tables.** If a true grid of rows and columns appears (the `x=` variables editor, for example), its rows are square with hover fill. Table rows are the one place controls lose their radius.

### 2. No borders. Edges come from the finish.

Components never set `border`. Separation comes from tone steps: `bg` → `surface` / `surface-frost` → `raised` / `control`, and `well` (one step darker) for fields. A few things look like lines, and all are the `edge` or focus token applied by a class, never a component's own border:

- **Focus ring**: only on the pick-chip box's active slot, `outline: var(--focus-width) solid var(--focus-ring)` drawn inside the box (negative offset). No other control shows a focus ring (user, 2026-12-05): in the dense panels it collided with the next row.
- **Edge hairline**: the inset `edge` line inside `shadow-float`, on every floating surface. The viewport behind a panel can be any color; drop shadows vanish on near-black, the hairline doesn't.

- **Header and frame hairlines**: the divider under a dialog header (`.os-divider`), the same line under the edit panel's head (user, 2026-12-05), and the frame around a media well such as the restore dialog's preview (`.os-framed`). All are the same `edge` line. They stay because they give these surfaces their calm, structured look.

- **The lit finish**: the faint inner ring inside `shadow-lit` and `shadow-lit-color`. It sits inside the control and is never an outer outline; there is never a second ring around it.

That is the complete list. No component writes its own `border`; inside panels, section labels and spacing do the dividing.

### The finish: one quiet lift

Lit is a seasoning, not a style. Most controls are flat and borderless; one finish lifts the few things that must stand out.

| Finish | Recipe | Used by |
|---|---|---|
| Lit | `control-top` → `control-bottom` (about ±2%) + `shadow-lit` | The selected segment; a secondary button only if it must stand out (`.os-btn--lit`) |
| Lit, colored | hue gradient (`accent-top` → `accent-bottom`, ±2%) + `shadow-lit-color` | Primary, danger confirm, selected segment in mutation pink |
| Commit pair | green and dark red halves joined by a 1px seam, one shared contact shadow | Commit and discard of an edit session, always together |
| Flat | solid fill, no border, no shadow | Secondary buttons, icon buttons, chips, rows, choice cards, menu items |
| Flat, darker | `well` | Fields, selects, pick-chip slots: a darker borderless shade, no inner shadow |
| Flat, lighter | `track` | Segmented track: one step lighter than the panel |
| Flat, selected | `select-bg` | Active tool, selected row, selected choice card |

What makes the lift work is the shadow underneath, not the gradient: a 1px contact line at 25% black and a 2–3px fade. The gradient is about ±2%, felt rather than seen.

Rules:
- **Never an outer outline**, and never two rings. The inner ring is 5% white and sits inside the control.
- **Wells are not 3D.** Fields and tracks are plain shades; the highlight belongs to the selected thing, not its background.
- **The segmented thumb is full height**: the track is exactly as tall as the controls beside it (`h-md`, `h-sm` in the edit panel), and the selected segment covers it top to bottom with the same radius. Selecting another segment slides the lit thumb to it in 0.2s ease; reduced motion turns the transition off.
- **Disabled** is flat `raised` with `text-disabled`; a disabled primary loses its gradient and shadow.
- **Hover brightens** the whole control (`filter: brightness`).
- If you are adding the finish somewhere new, you are probably overdoing it. It looks tacky much sooner than flat does.

### Frosted surfaces

Everything floating over the viewport is **frosted glass**: `surface-frost` (85% opaque) with `backdrop-filter: blur(frost-blur)`. The model shows through as soft color, so panels feel part of the scene without competing with it. Dialogs are the exception: they sit on the scrim and use opaque `surface`.

Why 85%: the part palette goes up to white. At the 65% the app's panels use today (`--glass-bg`), `text-2` over a white part falls to about 2.8:1 and `text` to 4.7:1. At 85%, `text` and `text-2` stay legible over anything; `text-3` is kept for non-essential text on frosted surfaces.

Tints on frosted surfaces (selected rows, status messages, the edit row) are mixed on top of the frost, so they stay the same hue whatever is behind.

### 3. One channel, one meaning.

| Channel | Carries | Values |
|---|---|---|
| Row fill and label color | How you are interacting with it | rest · hover (`raised`) · selected (`select-bg`) · related (`related-bg`, label unchanged) · editing (`mutation-bg` + `mutation-text`) |
| Badge on the icon | Health | none · warn dot · error dot · free dot (`free`, an assembly part that can still move) |
| Opacity | Whether it is in the current view | hidden (eye-off) · rolled back (below the squiggle) |
| Hover, everywhere | — | brighter, never a new hue. One exception: the drawing sheet, whose ink is already near white, hovers in blue (`hover-ink`) |

Status never colors the label: "shell 1" in red on a pink edit row was unreadable and mixed two signals. The badge keeps full opacity on dimmed rows — a hidden sketch with a warning still needs attention.

### 4. Each hue has one job.

| Hue | Job | Tokens |
|---|---|---|
| Pink | **A mutation is open.** The feature being edited, its pick chips, and what you pick for it in the viewport. If pink is on screen, something is uncommitted. | `mutation`, `mutation-bg`, `mutation-text`, `mutation-light` |
| Violet | **An open edit's geometry in the viewport.** The preview wires, the wireframe of a body the edit removes, and what you select in an open sketch (user, 2026-12-11). | `preview-edge` |
| Violet-blue | **Reference B of an open mate**, its chip and its geometry (user, 2026-12-15). Reference A stays pink. | `mate-ref-b` |
| Blue | **Action and selection in the panels.** Primary button, the pick slot ring, sliders, selected and related rows; in the viewport, related geometry; on the drawing sheet, hover; on an assembly part's row, the free badge (user, 2026-12-21). | `accent`, `select-bg`, `related-bg`, `pick-related`, `hover-ink`, `free` |
| Orange | **Viewport selection outside edits** (user, 2026-12-05: kept from the app rather than the study's blue). Only in the viewport; the panels show no orange. | `pick`, `pick-edge`, `pick-fill` |
| Amber | **Warning.** Nothing else. | `warn`, `warn-bg` |
| Red | **Error and destructive.** | `error`, `error-bg`, `error-text` |
| Green / dark red | **Commit or discard an edit session.** The commit pair only. | `commit-bg`, `discard-bg` |

Consequences:

- The **Part/Sketch/Sheet mode switch** is a neutral segmented control. Pink appears on it only while an edit is open (a sketch, or a sheet feature).
- **Commit and discard are one joined control**, the commit pair: green check on the left, dark red X on the right, split by a 1px seam. The red is a dark tint (`discard-bg`), not the bright `error`, so it never reads as an error badge.
- **Unsaved changes** is a small `accent` dot on a neutral save icon, not a yellow icon.
- **Picked faces and selected parts** stay orange (`pick`) outside edits, with the cyan related edge (`pick-related`) for what is related to them; inside a feature edit they are pink (`mutation-light`), the colour of the chip they become, and in a sketch they are violet (`preview-edge`). Selection marks are drawn past the tone mapping, so the screen shows the token exactly.
- The **active selection slot** in a form (the bug report's selection set) shows the focus ring, not an orange outline.
- **Disabled** is the same element at reduced contrast (`text-disabled`), not a different hue.

## Viewport palette

The viewport has its own tokens because geometry states are not UI states, but they share the hue jobs above.

| Token | Meaning |
|---|---|
| `geo-under` | Underconstrained sketch entity (blue, the common CAD convention) |
| `geo-fixed` | Fully constrained entity and constraint glyphs (white) |
| `geo-dim` | Dimensions (pale yellow) |
| construction | Dashed stroke in the entity's state color: a style, not a hue |
| `geo-fill` / `geo-fill-hover` | Closed sketch region, hovered region |
| `geo-conflict` | Overconstrained or failing geometry (= `error`) |
| `mutation-light` | Picked in a **feature or mate edit**: faces for a profile, edges to fillet, mate reference A |
| `mate-ref-b` | Reference B of an open mate |
| `preview-edge` | Selected in an open **sketch**; preview wires; the wireframe of a body the edit removes |
| `pick-fill` + `pick-edge` | Selected with **nothing open**: orange tint plus white edge |
| `pick-related` edge only | Related to the selection (cyan) |

The rule: **with nothing open, selection is orange; in a feature edit, what you pick is pink; in a sketch, it is violet.** Orange rather than blue (user, 2026-12-05), since blue is already the related hint and the part palette has light blues. Violet in a sketch (user, 2026-12-11), since a sketch has no pick chips for the pink to match.

## Typography

One family, Roboto (as the app uses today; assumed from screenshots), regular and medium only. Mono (Roboto Mono) is only for code-like values: expressions, YAML, `x=` variables.

**Three sizes, no more**: 16px for titles, 14px for everything that is read, 12px for small print. Hierarchy comes from weight (400 / 500) and color (`text` / `text-2` / `text-3`), not from more sizes. A field label and its value are both 14px; the label is `text-2`, the value `text`.

| Style | Size | Weight | Used for |
|---|---|---|---|
| `title` | 16 / 22 | 500 | Dialog titles |
| `title-regular` | 16 / 22 | 400 | Edit-panel title, breadcrumbs |
| `body` | 14 / 20 | 400 | Rows, menu items, labels, values, dialog copy, status detail |
| `body-strong` | 14 / 20 | 500 | Buttons, segment labels, status titles |
| `small` | 12 / 16 | 400 | Help text, units, timings |
| `small-strong` | 12 / 16 | 500 | Section labels |
| `mono` | 14 / 20 | 400 | Code-like values only |

**Left-aligned by default.** All text, labels, section headings, help text and messages start at the left edge of their column. Centering happens only where a spec says so; the current specs that do: a label inside a button or segment (the control is sized around it), icons inside icon buttons, and empty-state placeholders inside a media well. Numbers in a value column that sits at the right edge (slider readouts) are right-aligned in tabular figures; that is specified per component too.

**Sentence case by default.** No all-caps styling: section labels are sentence case ("Selection sets", not "SELECTION SETS"), and `text-transform: uppercase` is not used anywhere. Capitals appear only where the word itself is written that way: acronyms and file formats (STEP, STL, YAML), units and proper names.

## Layout

- The app bar and the tool band docked under it are one square chrome header at the top. Everything below it is the viewport, with surfaces floating on it `space-4` from the edges.
- Tool groups in the band are separated by `space-6` of empty space, not squiggles: **the squiggle means "rollback bar" and nothing else.**
- The feature tree, parts list and edit panel are frosted (`surface-frost`) panels at `radius-panel` with `space-2` padding.
- Status messages dock 4px under the edit panel, same width, as their own surface. Never inside the panel, so the panel never changes height while you work in it.

## Writing

The UI speaks plainly and briefly, sentence case, verb-first buttons ("Restore changes", "Discard changes", "Insert"). Errors say what happened, then what to do: "Corner round doesn't fit at 13 mm. Use Corners: Sharp, or a smaller thickness." Kernel codes (`build_not_done`) go in a collapsible details line or the bug report, never in the sentence.

Links are `accent` with a 1px underline, visited or not; never the browser's default purple.

## Icons and logo

**An icon has the color of the text beside it.** A row icon matches its row label, a menu icon its item label, a dialog header icon the title, a status icon its status title, a choice-card icon its card title. If the label changes color (hover, selected, editing, disabled, danger), the icon changes with it. Icons are drawn with `currentColor`, so in practice: never give an icon its own color, let it inherit. The meaning of a status icon (info, warning) comes from its shape; where the meaning needs color, color the title too, as StatusMessage does.

**The study's icons are not the app's (user, 2026-12-05).** They were drawn independently of the app's set and many are wrong; the app's generator, `oversolved/icons/` (launcher `oversolved/icons.py`), stays the source of truth. Do not adopt them by default. They are kept as an independent take, to compare one app icon against when that icon is reworked on the user's request. The icon rules above (colour from the text beside it) are about how icons are tinted, which still applies to the app's own icons.

The designer's note on the set: Oversolved has its own outline icon set: 71 tool icons in the **Icons** asset group, on a 24px grid at 1.75 stroke with `currentColor`, shown at 20px (see IconSet). Previews of other components still use Tabler outline icons as stand-ins. The logo (green O, pink S) was not supplied as a file, so it is not reproduced here; `brand-green` and `brand-pink` record its colors and are for the logo only.

## Using this system

Load the app's tokens (`app/src/components/shared/tokens.css`, the one token source) and `components/bundle.css`; components are plain HTML with `os-` classes (no JavaScript bundle). Each component's README says which states it has and which tokens it uses. Write new components by choosing a shape class first (control, surface, block), then a tone step, then — only if the element carries one of the hue jobs — a hue.

## Open decisions

Every question the study raised is settled in `RECONCILE.md`. What the port to the app offered and left unanswered is listed at its end.
