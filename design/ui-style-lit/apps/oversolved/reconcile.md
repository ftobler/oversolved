# Reconciling Oversolved Lit with the app

Frozen snapshot, taken when the study became a self-contained project on
2026-12-27. The file paths and commit hashes below refer to Oversolved at that
time and are not part of this repository. Nothing here is a live requirement
or check; it is the record of how the study's claims were reconciled.

The study was drawn from screenshots, without the repo. This sheet lined its
claims up against the app, and most of it was ported by 2026-12-08. What stays
here is the record: what the study could not know, how its names map onto the
app's, and every decision the user made. The cards show only the result; a
rejected version and its reason live under "Decided" and nowhere else.

## Principle

- **The look comes from the study**: colour roles, hue jobs, radii, the lit
  finish, frost, no borders, sentence case.
- **Metrics come from the app**: control heights, font sizes, row rhythm, panel
  layout, unless a line below marks a metric as a decision.
- **Names come from the app**: the study's `os-` classes map onto the app's
  existing classes (table below). The tokens live in one place, the app's
  `app/src/components/shared/tokens.css`.

## Facts the study got wrong or could not know

| Study says | App as written | Where |
|---|---|---|
| Panels are about 45% opaque (corrected to 65% 2026-12-27) | `--glass-bg: rgba(17,17,17,0.65)`, `blur(14px) saturate(1.2)`, 1px `rgba(255,255,255,0.08)` border, 8px radius | `components/layout/Glass.css` |
| Viewport colours (sampled) | Sampled through R3F's ACES tone mapping, so every viewport hex is shifted. The real constants: part `#6ab59b` (study `body-default #3d7a68`), underconstrained `#0288d1` (study `geo-under #0095ce`), constrained `#ffffff`, picked face `#ff9800`, selected part tint `#b5a16a`, hint `#4fc3f7`, preview edge `#bb5be1`, projected `#ffca28`, constraint hover `#fff176` (now `#b73d87`), error `#ef5350`, background `#0b0b0b`. Done 2026-12-08 (selection hue): a pick is `#ff8fd0` (`mutation-light`) while an edit is open (a feature edit; an instance or mate editor), `#a878ff` (`preview-edge`) in an open sketch since 2026-12-11, and `#ff9800` (`pick`) outside, chosen by `selectionColor` and the two viewport hooks; the preview wires and the removal wireframe moved to violet `#a878ff`. Selection marks (pick edges and outlines, selected sketch lines and points, origin and anchor dots, the roll guide, preview wires, the removal wireframe) are handed `markColor`, the linear colour the output transform maps onto the token at the live exposure, so they show the hex exactly; `toneMapped={false}` could not say that, because the part viewport renders into the presenter's target, where three tone-maps no material, and the output pass tone-maps the whole frame. Face tints, the plane and sketch-area fills, the selected-part wireframe white and the hover white stay tone mapped. | `utils/core/partColors.ts`, `components/Viewport/markColor.ts`, `components/Viewport/viewportColor.ts` |
| Contrast ratios on viewport tokens | Computed against tone-mapped samples, so they do not hold for the constants. Recompute against the constants, or against a rendered frame, not both mixed. The `body-default` open decision is the same mix-up. | |
| One family, 400 and 500 | Roboto 400, 500 and 700 are loaded (700 only for the cube gizmo's canvas labels). 29 rules in 9 sheets ask for 600, which renders as 700. | `main.tsx` |
| Three sizes 16/14/12 | Rows, menus, dialog copy 14; fields, labels, tabs, buttons (`.btn`) 12; card and dialog titles 14. Status lines and hints were 11, field units 10: folded into 12 (2026-12-07, 62453decb). | `Part.css`, `Glass.css`, `buttons.css` |
| Context menu renders in mono | Was: `.right-click-menu-item`, a `#1e1e1e` list of icon and Roboto Mono label rows, with a `--delete` class that drew nothing. Done 2026-12-08: every command menu (part boards, assembly tree and viewport, drawing tree, workspace import menu) is one TileMenu, `dialogs/TileMenu.tsx`: frosted, 40px tiles four a row, the label as a hover tip after 300ms (instant once one opened, and on keyboard focus), Delete in `error-text`. The import menu's three tiles got generator icons (`import-file`, `import-folder`, `import-archive`); the drawing tree's menu, which passed font-icon names the masked `Icon` cannot draw, got the context icons. Arrows walk the grid; the keyboard tile keeps its fill and tip. | `dialogs/TileMenu.css` |
| No uppercase anywhere | `text-transform: uppercase` is used in 9 sheets (pick chip tag, view options, bug report, documents, registry, ...) | |
| Icons inherit `currentColor` | Were generated black SVGs shown as `<img>` and tinted with `filter: invert()` chains. Done 2026-12-07: every icon renders through the masked `<Icon>` and takes `currentColor`; the SVGs stay generated and black only. | `oversolved/icons/`, `components/shared/Icon.tsx` |
| 71 tool icons, names partly guessed | The app has 112, named by family (`feature-*`, `toolbar-*`, `constraint-*`, `context-*`, `mate-*`, `drawing-*`). The study's set is an independent take and is not adopted (see Decided); if one of its ideas is ever taken for an app icon, it is redrawn in the Python generator, never copied as an SVG file. | `oversolved/icons/` |
| Toolbar | Were two square bands (`#111`, a 1px `#333` line under each), 40px buttons, sine separators. Done 2026-12-08: the docked band, one `chrome` header of two rows with no line between, 36px (`h-md`) buttons and mode segments in both rows, groups parted by `space-6` (`.toolbar-group-gap`), the active tool on `select-bg`; a rename button between the document name and undo opens the shared rename dialog. | `AppHeader.css`, `Part.css`, `Breadcrumb.tsx` |
| Commit and discard | Were two separate 28px buttons, 4px radius. Done 2026-12-07 (73f7d88ae): one lit pair on the commit and discard tokens. | `Glass.css` |
| Unsaved is a yellow icon | Was true. Now an `accent` dot on a neutral save icon. | `AppHeader.css`, `SaveButton.tsx` |
| Picking slot is orange | Was: `.feature-pick-chip.picking` `#ff9800` outline and tint. Done 2026-12-07 (f92ae2039): the focus ring inside the box, no tint. | `components/sketch/PickChip.css` |
| Mode switch is pink only for an open edit | The thumb is the neutral lit finish at rest (`.mode-thumb`: the `control-top` to `control-bottom` gradient on `--shadow-lit`); `.mode-selector[data-mutation='true'] .mode-thumb` takes `--mutation` and `--shadow-lit-color`, which happens only while the shown tab is the open edit (a sketch, or a sheet feature) | `Part.css` |
| Row health is a badge on the icon | Was the label tinted (`.feature-name-error` / `-warning`, a hardcoded red on a sub-assembly child). Done 2026-12-08: every tree row (feature, part, mate, sub-assembly child, drawing view) carries an 8px `warn` / `error` dot on its icon through `RowIcon`; the label keeps its colour. An assembly part that can still move carries a `free` dot (2026-12-21). | `components/layout/RowIcon.tsx`, `Part.css` `.row-badge` |
| Row height `h-sm` 28px | Were 42px (7px padding around 28px buttons). Done 2026-12-07 (60c7c547d): 28px rows, 2px apart. | `Part.css` `.feature-item` |
| Fields `h-md` 36px, 14px | Were 24px, pink-tinted with a border. Done 2026-12-07 (73f7d88ae): 28px `well`, no border, 12px text (panel controls are `h-sm` by decision). | `Glass.css` `.feature-field-input` |
| Switch replaces the "Sections" checkbox | The app had no switch: every binary property was a native checkbox (schema `checkbox` fields such as Sections, Reverse, Invert; mate Flip; instance Fixed; the section card's Reverse; the drawing views' Hidden lines; the value dialog's Driven, there a grey `accent-color`). Done 2026-12-08: all of them are the one shared switch, `components/shared/Switch.tsx`, a `role="switch"` button: 30x16 `track` at 5px corners, the grey lit knob over one half, `accent` over the first 75% when on, 40% when disabled. The knob slides in 120ms, as in the study (user, 2026-12-08), an exception to the app's no-transitions rule. Item lists stay checkboxes (bug report attachments, DXF layers), as do the debug panel and the icon docs page. | `components/shared/Switch.css` |
| Dialog 24px radius, 16px title | Was `.dialog-component`: `#1e1e1e`, 16px radius, 14px/600 title, `#333` header hairline, pill buttons, 24px bordered fields, the shell's rules in the documents page sheet. Done 2026-12-08: one shell sheet beside `Dialog.tsx`, the `surface` at `radius-surface` on the `scrim`, a 48px band to the full-bleed `edge` hairline, head icon and close button 26px into their corners, 16px/500 title, `h-md` fields (filled `well`) and footer buttons at `radius-control`, every head icon in the title colour (the message variants' tints are gone). The Export dialog's format tabs and radio pills became Segmented tracks. Footer buttons wear the lit primary and the flat secondary fill; the STEP import cards are not yet ChoiceCards. | `components/dialogs/Dialog.css` |

## Name map

| Study | App |
|---|---|
| `.os-surface` (frosted panel) | `.glass-panel` |
| `.os-row` | `.feature-item`, `.part-item` |
| `.os-row[aria-selected]`, `.is-related`, `.is-editing`, `.is-dimmed`, `.is-suppressed` | `.selected`, `.related`, `.editing`, `.invisible` / `.rolled-back`, `.feature-name-suppressed` |
| `.os-ic`, `.os-badge` with `--warn` / `--error` / `--free` | `.row-icon`, `.row-badge` with `--warning` / `--error` / `--free` |
| `.os-rollback` | `.rollback-bar` |
| `.os-edit`, `.os-edit-head` | `.feature-edit-panel`, `.card-header` |
| `.os-prop` | `.feature-field-row` + `.feature-field-label` |
| `.os-field` | `.feature-field-input` in `.field-unit-box` |
| `.os-select` | `.feature-field-select` |
| `.os-seg` | `.feature-field-tabs` / `.feature-field-tab`, `.mode-selector` / `.mode-btn`, `.sort-toggle` (three implementations today) |
| `.os-chips`, `.os-chip` | `.feature-pick-chip`, `.feature-pick-chip-item` |
| `.os-status` | `.feature-status-panel` + `.status-message` |
| `.os-pair` with `--commit` / `--discard` | `.feature-ok-btn` + `.feature-cancel-btn` |
| `.os-btn`, `--primary` | `.btn`, `.btn-primary`, `.btn-secondary` |
| `.os-icon-btn` | `.editor-btn`, `.toolbar-btn`, `.feature-*-btn` (several families) |
| `.os-menu`, `.os-menu-item` | `.select-menu-list`, `.select-menu-option` |
| `.os-tiles`, `.os-tile`, `.os-tile-tip` | `.tile-menu`, `.tile-menu-tile`, `.tile-menu-tip` |
| `.os-dialog` | `.dialog-component` |
| `.os-appbar` | `.app-header` |
| `.os-toolband` | `.editor-toolbar` |
| `.os-gap` (toolbar) | `.toolbar-group-gap` |
| `.os-crumb` | `.breadcrumb` |
| `.os-swatch`, `.os-slider` | `.part-color-swatch`, `.part-slider` |
| `.os-switch`, `.os-switch-knob` | `.switch`, `.switch-knob` (`components/shared/Switch.tsx`) |
| `.os-choice` | none yet (ChoiceCard is the STEP import dialog's options) |

## Token name clashes

Settled by the port: the Vite template's `:root` set in `index.css`, which used
the same names, is gone, and the app's older pill controls read
`--app-radius-pill` (`shared/buttons.css`), so `--radius-pill` means only what
the study says.

## Decided

The user's directions so far, newest last. Each is written into the component
README it concerns; this list is the index.

- 2026-12-05, PickChip: the drag insertion line is white (`insert-line`) and
  centred in the gap. The app's three pick faults (unresolved, failed,
  inactive) are part of the study.
- 2026-12-05, ChoiceCard: no default is required; the preview's selected card
  only shows the selected look.
- 2026-12-05, Menu vs TileMenu: TileMenu for context menus. Menu stays for
  lists (Select dropdowns, checkable popovers, items without icons).
- 2026-12-05, EditPanel: dense like the feature tree. Controls in the panel
  are `h-sm` (28px) and property rows step 30px; dialogs are `h-md` (below).
  This settles decision 2 for panels.
- 2026-12-05, Toolbar: one button size across the header rows. Tools drop
  from `h-lg` 44px to `h-md` 36px, the size of the app bar buttons and the
  mode switch segments; icons stay 20px.
- 2026-12-05, EditPanel and StatusMessage: one grid. Content 12px in (20px
  read wider than the gap above the head icon), text beside an icon 40px
  in, controls ending 8px from the right edge with the commit pair. The
  docked status pads `space-2` above and below and `space-3` at the sides,
  so its icon sits in the panel's 12px column. Icon and all text share the
  status colour; the study's inline action link is gone.
- 2026-12-05, FeatureRow: rows inset `space-2` left and nothing right (title
  and icons 16px in); the rollback squiggle spans the full panel width.
- 2026-12-05, Row height: 28px (`h-sm`) rows with 2px between, in the app's
  tree too (today 42px: 7px padding around 28px buttons). Row buttons shrink
  to 28px; icons keep their size.
- 2026-12-05, Type scale: 11px and 10px fold into 12px; one small size for
  units, captions and timings.
- 2026-12-05, Icon tint: the app's icons move from `filter: invert()` (seven
  different values today) to `currentColor`, via inline SVG or
  `mask-image`, so an icon always has the colour of the text beside it.
  The drawings stay the generator's.
- 2026-12-05, Workspace import menu: its three items (folder, zip, file)
  get icons, drawn in the generator, so it becomes a TileMenu like every
  other menu.
- 2026-12-05, Dialog size: fields and footer buttons at 36px (`h-md`), 14px
  text, chosen from a DialogSize comparison card (24 / 28 / 36 / 44px, since
  deleted); the study's 44px read big. The header band to the hairline shrinks
  from 56px to 48px. `h-lg` is left for search.
- 2026-12-05, Viewport selection hue: split by whether an edit is open.
  While an edit is open, a viewport pick is an input to that edit and is
  pink (`mutation-light`), the colour of the chip it becomes; pink reads as
  neon and should pop. The existing preview pink (`COLOR_PREVIEW_EDGE`,
  `COLOR_PART_REMOVED` `#bb5be1`) would sit in the same scene and differs
  only in lightness, so it moves away from the pick pink when this lands.
  Outside edits selection stays orange (`COLOR_SELECTED` `#ff9800`), not the
  study's blue: blue is already the related hint (`COLOR_HINT`), so selected
  and related would differ only in strength under shading, and the part
  palette's light blues would swallow a blue pick. Orange-means-warning is a
  panel rule; the viewport shows no orange warnings outside sketches.
  Colour fidelity: nearly every viewport material is tone mapped (ACES; the
  one exception is the assembly `AngleDial`), so the screen does not show
  the hex that is set, and the study's sampled colours were already
  shifted. Selection marks (pick edges, selected sketch lines, preview
  wires) are drawn past the tone mapping (`markColor`) so the viewport pink
  equals the chip pink exactly and keeps its neon; shaded face tints stay
  tone mapped, since lighting sets their brightness anyway. The sketch's
  share of this was replaced on 2026-12-11 (below).
- 2026-12-05, Design tool output: `api/`, `manifest.json` and `tokens.json`
  dropped; `tokens.css` is the one token source. Since 2026-12-07 that is
  the app's `app/src/components/shared/tokens.css`; the study's copy
  is gone and the gallery links the app's.
- 2026-12-05, Toolbar: the docked band, as the less intrusive change. The
  study's own version was a floating strip: a frosted panel over the viewport
  that gave it the full height, but changed width with the mode, so its right
  edge jumped. The app bar gains a rename button between the document
  name and undo, with the edit panel's rename icon.
- 2026-12-05, Focus ring: removed from every control. In the dense panels
  the 2px ring at 2px offset collided with the next row. The pick-chip
  box's active slot keeps it, drawn inside the box, since it says where the
  next viewport pick lands. Keyboard users get no visible focus marker
  outside that slot; accepted by the user's direction.
- 2026-12-05, Icons: the study's icons are not trusted by default. They were
  drawn independently of the app's set and many are wrong. The app's
  generator (`oversolved/icons/`, launcher `oversolved/icons.py`) stays the
  source of truth. The study set is kept as an independent take that mostly
  looks good and is sometimes better for being simpler; each icon change is
  directed by the user, one icon at a time.
  Icons in any study preview are illustration, never a spec for that icon.
- 2026-12-08, Switch: the knob slides in 120ms, the first motion allowed past
  the app's no-transitions rule.
- 2026-12-11, Sketch selection: violet, the preview outline's own
  (`preview-edge` `#a878ff`), not the edit pink. A sketch has no pick chips for
  its entities, so the pink had nothing to match there. Pink stays for feature,
  instance and mate edits.
- 2026-12-15, Mate references: reference A keeps the edit pink, reference B is
  violet-blue (`mate-ref-b` `#5b63e8`), chip and geometry alike, so the two
  picks of one mate read apart.
- 2026-12-19, Segmented: the selected thumb slides to the new segment in 0.2s
  ease, on every segmented control; reduced motion turns it off.
- 2026-12-21, Free badge: an assembly part that can still move carries a blue
  dot (`free`) on its row icon.
- 2026-12-22, Drawing sheet: the sheet is `paper` (`#16171d`), the workspace
  pages' background; exports stay black on white.
- 2026-12-23, Drawing hover: the line or text under the pointer turns blue
  (`hover-ink`), the one hover that is a hue, because the sheet ink is already
  near white and cannot brighten.

## Decisions for the user

What the port offered and left unanswered is in `feature/backlog.md`, "Needs a
decision" (Lit port: offered and unanswered).
