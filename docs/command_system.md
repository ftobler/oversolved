# Command System Architecture

## Overview

Every named user action is a `CommandSpec` with metadata, a runtime-checked
params schema, an `enabled` predicate and a `run` body that returns a `Result`
with the ids it created. All three editors register their spec table on a
`CommandRegistry` instance the page owns; toolbar clicks, keyboard shortcuts
and programmatic `executeCommand()` calls all resolve through the registry the
active editor installed, so the whole table is testable headlessly without the
DOM. Programmatic calls never open dialogs: a command that needs values takes
them as data, and the dialog is a front end that parses the input and calls
`execute`.

## Architecture

### Command Specs (`utils/core/commandSpec.ts`)

`CommandSpec<Ctx, P>` carries:

- `id`: a `CommandName` from the closed union in `utils/core/commandNames.ts`.
- `label`, `category`, `description?`, `dialog?`, `shortcut?`, `undoable`: menu
  and Registry metadata. `category` is one of `edit`, `view`, `tools`,
  `constraints`, `features`, `assembly`, `drawing`; `description` is populated
  only where a registry already owns prose (constraint and entity defs);
  `dialog` names a keyed page adapter (`fillet`, `pattern`, `offset`) rather
  than a page function.
- `params`: a lightweight runtime schema (`noParams()`, `valueParam(field)`,
  `objectParams({...})` with `Field.string/number/boolean/nullableString/any/object`).
  `noParams()` carries `acceptsNoPayload: true`; `objectParams({})` does not, so
  a consumer never infers payloadlessness from `fields.length === 0`. `parse(raw)`
  returns `{ ok: true, value }` or `{ ok: false, error }`; the registry reports
  a failed parse as an `invalid-params` Result and never calls the body.
- `enabled(ctx)`: `true` or the reason it cannot run; toolbars render the
  reason as the disabled state.
- `run(ctx, params)`: returns a `Result` (ok plus created ids, or an error).

A command that opens a page flow instead of mutating the document is a
`noParams`, non-undoable spec whose `run` calls a context port (for example
`export_assembly` and `insert_part_instance`; drawing's ports are `onExportSvg`
and `onFit`). `derive_part` is the documented exception, still `undoable: true`
with refusal checks before its page picker port.

`CommandRegistry<Ctx>` is an instance, not a module-level map. `register(spec)`
returns an identity-guarded unregister, `execute(id, params?)` returns a
`CommandResult` (`unknown-command` for an id with no spec, `invalid-params` for
a payload that misses the schema), `enabled(id)` reads the live context, and
`specs()` returns a copy of the registered specs in insertion order (an
overwritten id keeps its position). `CommandTableView` is the context-free view
of a registry that module-level dispatch and the toolbar React context hold.

### Registries and dispatch (`hooks/commandRegistry.ts`)

Each mounted page builds one `CommandContext` (the session plus the page's
action callbacks for the part editor; the operation host plus UI side effects
for the assembly editor) and one registry around it, and installs the registry
for its editor kind. `resolveRegistry()` picks the registry the active editor
mode names (falling back to the single mounted editor), so the three shared
names (`undo`, `redo`, `delete_selected`) live in every editor table without
last-mount-wins.

`executeCommand(name, params?)` resolves that registry and returns its Result;
an unknown id is an error Result and a dev warning. `dispatchKey(e)` resolves
the key through `resolveKeybinding(key, editor, inSketchEdit)` in
`utils/core/keybindings.ts` and runs the resolved command through the same
registry; `dispatchKeyOutcome(e)` additionally returns the Result. The legacy
`registerCommand(name, fn)` entry point still registers a bare callback on the
fallback registry (tests and small tools only; it never shadows a mounted
editor's specs).

`buildKeyString` normalizes Ctrl/Meta to `ctrl`, lowercases and joins with `+`;
events from INPUT, TEXTAREA and SELECT elements, contenteditable targets and
IME composition are skipped (`isEditableTarget`).

### The Execution Seam Outside the UI

The registry instance is the seam every named user action passes (toolbar,
key dispatch, module-level `executeCommand`); in development and test builds the
page installs `window.__oversolved` over the same instance, exposing
`commands()`/`execute()`/`script()` plus `inspect()`.

The journal does not hang off the registry: it records at the `DocSession`
mutation seam instead, so drawing and gestures (which dispatch mutations
without a command) are covered and the solver write-back is not. The headless
CLI drives the same spec table and the same session in node. All of it is
documented in `docs/drive.md`.

### Constraint Registry (`constraintRegistry.ts`)

Defines all constraint kinds with their `shortcut`, `toolbarIcon`, `refPattern`, `renderKind`, and `category`. Auto-derives `CONSTRAINT_SHORTCUTS` map → `apply_<kind>` command names. Defines dimension rules and helpers.

### Entity Registry (`entityRegistry.ts`)

Defines entity types with `activeTool`, `shortcut`, `toolbarIcon`, `paramCount`, etc. Auto-derives `ENTITY_SHORTCUTS` map → `set_tool_<activeTool>` command names.

### Tool Registry (`toolRegistry.ts`)

Singleton `ToolRegistry` class: `register(tool)`, `get(id)`, `reset()`, `registeredIds()`, `drawingIds()`, `validate()`.

Tools implement `ToolHandlers`: `onPointerDown`, `onPointerMove`, `onPointerUp`, `onPointerOver`, `onPointerOut`, `onClick`.

Tool IDs: `dimension`, `drag`, the entity tools `line`, `circle`, `arc`, `ellipse`, `point`, `project`, `spline`, `fit_spline`, and the compound drawing tools `rect`, `center_rect`, `ngon`.

Not every interaction is a registered tool:
- **Select** has no registered tool. Idle select is the dispatchSketchClick fallback (`state.toggleNormalSelection(id)` for the clicked entity/vertex) plus the DrawPlane backplane clear on empty-space clicks. The toolbar select button dispatches `set_tool_drag`, and `getEffectiveTool(null)` resolves to `'drag'`.
- **Constraints** have no registered tools. Constraint apply is `apply_<kind>` -> `store.applyConstraint`, which owns the target validation.

### Snap Registry and Measurement Core (`snapRegistry.ts`, `utils/measure/`)

Snap rules for drag; the measurement core (`utils/measure/`) turns picks into
world primitives and reads the pair table for the HUD. Its rules are pure, so
they test without a viewport.

### Command Tables (`session/partCommandSpecs.ts`, `session/assemblyCommandSpecs.ts`, `session/drawingCommandSpecs.ts`)

`PART_COMMAND_SPECS` (the sketch/part editor, 72 specs),
`ASSEMBLY_COMMAND_SPECS` (the assembly editor, 33 specs) and
`DRAWING_COMMAND_SPECS` (the drawing editor, 19 specs) are the single source of
truth for which commands each editor registers. All are static data: every body
reads its inputs from the `CommandContext` it is handed, so the table is
enumerable headlessly. Each spec's `shortcut` is derived from the key registry
through `shortcutFor(editor, command)`. The three shared names (`undo`, `redo`,
`delete_selected`) appear in every editor table and resolve per active editor.

Part specs read the page through `PartCommandContext`: `session` (undo/redo
availability and created ids), `state()` (the live L2 editor state plus the
sketch UI store), the page callbacks (`undo`, `redo`, `deleteSelectedFeatures`,
the two visibility toggles, `homeView`, `addFeature`, `showMessage`).
`homeView` is the camera port behind `view_home`, the view cube's Home button
and the `f` key: the page sends it back into the viewport handle's fit, and a
headless context makes it a no-op. The assembly context carries the same port. `addFeature` returns
the session Result, which is how `add_extrude`/`add_hole`/`add_transform`
report created ids. `apply_offset` takes `{ distance }`; the keyed adapter in
`pages/commandDialogs.ts` named by the spec's `dialog` field is the front end
that collects the number and calls `executeCommand('apply_offset', { distance })`.

Assembly specs read `AssemblyCommandContext`: `runOperation` (typed per
operation), the store's one `deleteSubject`, the UI side effects
(`openInsertPart`, `openExport`, `onMateInserted`) and the store-backed
`undoDepth`/`redoDepth`. The former `payload as never` cast in the page is gone:
each spec parses its params and the operation receives a typed input.

### Registration Hook (`useCommandRegistration.ts`)

React effect hook: installs the page's registry as its editor kind's table (for
module-level `executeCommand`), registers the spec list on mount, attaches the
global `keydown` listener and tears all of it down on unmount. Contract: the
spec list has a stable length (pass a module-level table); a development-only
effect reports a length change.

### State Stores (`stores/editorState.ts` + `stores/sketchEditorStore.ts`)

`stores/editorState.ts` is the L2 editor-state store (vanilla zustand, no React; its React binding is `hooks/useEditorState.ts`). It owns selection (normal, dynamic, hover), drag/draw state, tool state (`activeTool`, `activeFeatureId`, `activePickField`), the part rollback/edit FSM (`rollbackPosition`, `pickBoundary`, `editingFeatureId`) and the derived non-solve viewport fields (`ghostMode`, `partColors`, `partStyle`, `activeSketchFeatureId`). `sketchEditorStore.ts` keeps the UI-facing remainder (prefs, the pending value dialog, the context menu) as `useSketchUiStore` and re-exports the editor-state hook under its historical name `useSketchEditorStore`. Solve results, bodies, timings and validation are session/solver facts and live in `stores/partEditorStore.ts`.

### Tool Implementations (`app/src/tools/`)

| Tool | File | Behavior |
|---|---|---|
| Drawing | `DrawingTool.ts` | Accumulates draw points, fires `add_entity` mutation |
| Dimension | `DimensionTool.ts` | Two-click flow, resolves dimension kind |
| Drag | `DragTool.ts` | Pointer with threshold detection for vertex drag |

Selection and constraints have no tool implementation: select is the
`dispatchSketchClick` fallback (see below) plus the backplane clear, and
constraints are applied via the `apply_<kind>` commands -> `store.applyConstraint`.

Initialized in `tools/index.ts` via `initializeTools()`.

### Toolbar Components (`app/src/components/Toolbar/tools/`)

Tool and constraint buttons route through `executeCommand(name)` - no direct
store calls. Components for entity tools, constraint tools, dimension, drag,
rectangles, construction toggle, and reset viewport. Not every toolbar-family
button is a command: the feature-panel add buttons (`PartEditorPanel`) call the
page's handlers directly, the reset-viewport button calls the viewport handle,
and the sketch toolbar's mirror/offset buttons read their disabled state from
the command registry (via the toolbar React context) and run through it.

### Click Dispatch (`Viewport/idDispatch/dispatchSketchClick.ts`)

Routes pointer clicks from sketch geometry through the tool registry:
- Gets effective tool from store
- Looks up tool in registry
- Builds `ToolContext` from current state
- Calls `tool.handlers.onClick()` if the active tool has one; otherwise it
  falls back to `state.toggleNormalSelection(id)` (the idle select path).

### Undo/Redo

One engine, `History` (`session/History.ts`), capped at `MAX_UNDO_DEPTH = 50`
(`config/undoConfig.ts`). The part editor's `DocSession` owns one; the assembly
editor runs a module-level one (`stores/assemblyHistory.ts`) because a drag's
pointer-up commit runs after the gesture's async solve and must outlive a page
remount.

| | Part editor | Assembly editor |
|---|---|---|
| History owner | `DocSession` (`session/DocSession.ts`), wrapped by `usePartDoc.ts` | the module-level `History<AssemblyDoc>` (`stores/assemblyHistory.ts`), driven by `useAssemblyUndoRedo.ts` |
| Entry | `{ doc, meta: Mutation }` | `{ doc, label: AssemblyUndoLabel }` |
| UI mirror | `partEditorStore`'s undo/redo labels through the adapter | `assemblyStore.undoStack`/`redoStack`, republished by the History |
| Clone | `cloneDocForUndo` (`yamlMutations/undoSnapshot.ts`) | `structuredClone` |
| Writes | `Mutation` values through `session.execute`/`executeGroup` | labelled closures, `mutate(label, fn)` |

- **Part funnel.** `usePartDoc.handleMutation` calls `session.execute(m)`; the
  session clones the doc, runs `mutationHandlers[m.type]` on the clone (the
  appliers in `utils/yamlMutations/` mutate that clone in place), moves a
  feature-add's freshly appended row into its `insertAt` slot, mirrors the
  rollback bar through its injected editor facts when no edit is open (an
  insertion derives the position from the rows it added, so a replay with no
  editor facts writes the same bar), drops
  byte-identical results for the variants `IDEMPOTENT_MUTATION` classifies as
  idempotent (`hooks/mutationIdempotence.ts`, total over the union so a new
  variant cannot be added unclassified), then routes the change through the
  open transactions: a suppressed session swallows it, a live preview swallows
  only its `PREVIEW_SCOPE`, everything else becomes one entry (a pending brep
  projection banks under its dimension commit). `executeGroup` runs several
  mutations on one clone as one entry. Refused transitions are error Results in
  the session; the adapter is the one that voices the pinned `failLoud` text.
- **Transactions.** `session.begin(kind)` opens `preview`/`edit`/`gesture`/`brep`
  work and returns an id; `commit(id)`/`cancel(id)` settle it. Nested or invalid
  transitions return an error Result and record a diagnostic in every
  environment. Cancel restores the doc and the parked history stacks as one
  unit and reconciles the unsaved flag from the pinned `{dirty, saves}` plus the
  save fingerprint. The brep arm/consume/steal and the preview escape live in
  the session's mutation funnel.
- **Undo/redo.** `session.undo()`/`redo()` resolve open work first (bank a
  pending projection, commit a would-push session or preview), then move one
  entry across and swap the doc. A move with no unsuppressed session open (or
  one whose own commit emptied the branch) emits `transactionsDropped` +
  `historyRestored { inSession: false }` and re-solves with any retained
  pre-delete snapshot; the teardown still runs there, because the session knows
  what it just committed. An unsuppressed (sketch) session records a floor at
  `begin`, after any preview resolution: a move whose entry lies above it keeps
  the session, skips the teardown and emits `historyRestored { inSession: true }`,
  while a move at the floor (or a redo reaching only pre-session entries) is a
  dead keystroke. The floor follows a capped push's trim down. The adapter
  applies the editor writes on `historyRestored` (editing id, pick boundary,
  clamped rollback, dirty); the in-session form keeps the editing id and
  re-derives the bar just past the edited feature.
- **Snapshot pairing.** `begin('edit')` saves the history snapshot. `cancel`
  rewinds the doc, then restores the snapshot. `commit` clears it. A move
  normally invalidates it, except an in-session one: `History.undo`/`redo` take
  `{ preserveSnapshot }` because the stacks below the session floor still
  describe the pre-session doc a later cancel rewinds to.
- **Preview.** `begin('preview')`; mid-session it is refused, so the popover's
  mutations land as session edits (swallowed by a suppressed session,
  per-action in a sketch session). Only the `PREVIEW_SCOPE` appearance
  mutations (`set_part_*`) are swallowed; any other mutation commits the
  preview first. A preview open at session start is resolved with its own entry
  before the session opens. `commit` pushes one entry labelled from the
  part_style diff (an unchanged preview pushes nothing); `cancel` rewinds and
  the adapter returns the restored doc; the caller (`Part.tsx`) closes the
  popover.
- **Edit session.** `begin('edit', { suppressed })`. A suppressed (feature)
  session folds into one `edit_session` entry on commit, only when the doc
  differs (excluding the solve-written `part_style`/`initial` and the pinned
  rollback). A sketch session keeps one entry per action.
- **Markers.** `set_rollback`, `edit_session` and `preview_commit` have no-op appliers in `mutationDispatch.ts`. The rollback is written by the mirror; the other two only label the entry.
- **Assembly.** Edits are not `Mutation` values. `mutate` calls `decideAssemblyMutation` (`noop`, `push` or `fold`). A fold is pinned by `recordSessionEdit`; `commitSession` pushes the pinned pre-session doc as one entry through `History.pushSnapshot`, and `cancelSession` rewinds the doc and leaves the stacks (a pinned session pushed nothing). `mutateOneShot` commits the open session, then pushes its own entry. `applyUndoRedo` commits the open session, moves one entry in the module History, closes the editor and resets transient state before swapping the doc. `assemblyStore`'s stacks are the History's read mirror.
- **Labels.** Part entries are labelled through `describeMutation` (`utils/core/mutationDescriptions.ts`). Assembly labels are `ASSEMBLY_UNDO_LABELS` (`utils/core/assemblyUndoLabels.ts`).

### Registry Page (`Registry.tsx`)

Static documentation at `/registry` showing all commands, entities, constraints, dimension rules, snaps, measurements, and keybindings for the part, assembly and drawing editors. Not interactive. The commands table and the generated block below both come from `pages/registry/commandRows.ts`, which derives them from the spec tables, so a spec change is a Registry change (and a docs regeneration). The keybindings table comes from `keybindingsFor()` and `resolveKeybinding` in `utils/core/keybindings.ts`.

### Wiring (`Part.tsx`)

Main page: uses `usePartDoc()`, builds a `PartCommandContext` around the session and its callbacks, creates one `CommandRegistry` via `useCommandRegistryWithContext`, and installs/registers it via `usePartCommands` -> `useCommandRegistration('part', registry, PART_COMMAND_SPECS)`. `AssemblyEditor.tsx` and `DrawingEditor.tsx` do the same for `ASSEMBLY_COMMAND_SPECS` and `DRAWING_COMMAND_SPECS`.

## Command Families

- **`set_tool_*`** - activate tools (dispatch via shortcuts from generated `part`-scoped entity bindings in `utils/core/keybindings.ts`)
- **`apply_*`** - apply constraints (dispatch via generated `part`-scoped constraint bindings)
- **Other**: `undo`, `redo`, `delete_selected`, `toggle_construction`, `freeze_projection`, `toggle_sketch_plane_visibility`, `toggle_plane_visibility`, `cancel_draw`, `finish_draw`, `apply_offset`, `add_extrude`, `add_hole`, `add_transform`

`finish_draw` is the drawing tool's stamp-down action. While a fit spline is being placed, Enter, a right click on the draw plane and a double click all call the same store action (`editorState.finishDraw`), which emits the `add_entity` and every snapped-point constraint as one batch. The keyboard half lives in the `sketch` scope of the key registry, not the base scope, so Enter stays inert outside sketch-edit mode and a focused button keeps its activation there; inside a sketch Enter is the stamp-down. A stationary right click stamps and suppresses the context menu, while a right-drag still orbits. It does nothing for a gesture with fewer than two distinct points; clicking the last point (finish) or the first point (close) already finishes on the pointer path.

`cancel_draw` is the sketch editor's Escape handler. It is staged, first matching rule wins: a modal or the sketch value dialog owns Escape and it stands down; an open pick field clears the draw and the field; a partially-placed entity (draw points) or a partially-built dimension cancels just that and keeps the tool armed; and with nothing in progress it clears the draw, the pick field and the tool (the historical behaviour). It is not the only Escape listener on `window` (`Dialog.tsx`, `ContextMenuDialog.tsx`, `useRubberBandSelect.ts` and `FeatureTree.tsx` each bind their own), so it stands down whenever a dialog is on screen: any modal built on the `Dialog` shell claims Escape through `utils/core/modalEscape.ts` while it is open, and the sketch value dialog is detected via `pendingDialog`. Each of those closes itself, so one Escape does exactly one thing. Coordinate through that claim, never through listener registration order.

## Commands

Every command in the closed `COMMAND_NAMES` union, generated from the two spec
tables (`pages/registry/commandRows.ts`). `Undo` marks commands whose run may
push an undo entry; `Editor` names which editor registers the spec (`any` for
the three shared names, and for `view_home`, which the part and assembly editors
both register). Regenerate with `npm run docs:commands`;
`commandDocs.test.ts` fails with a diff when this block is stale.

<!-- command-table:start -->

| Command | Label | Shortcut | Undo | Editor |
|---|---|---|---|---|
| `add_base_view` | Add base view | - | yes | drawing |
| `add_circular_pattern` | Add circular pattern | - | yes | sketch/part |
| `add_curve_pattern` | Add curve pattern | - | yes | sketch/part |
| `add_delete_face` | Add delete face | - | yes | sketch/part |
| `add_extrude` | Add extrude | `e` | yes | sketch/part |
| `add_hole` | Add hole | - | yes | sketch/part |
| `add_instance_pattern` | Add instance pattern | - | yes | sketch/part |
| `add_linear_pattern` | Add linear pattern | - | yes | sketch/part |
| `add_move_face` | Add move face | - | yes | sketch/part |
| `add_note` | Add note | - | yes | drawing |
| `add_part` | Add part | - | yes | assembly |
| `add_projected_view` | Add projected view | - | yes | drawing |
| `add_sheet` | Add Sheet | - | yes | drawing |
| `add_sheet_bend` | Bend | - | yes | sketch/part |
| `add_sheet_edge_flange` | Edge flange | - | yes | sketch/part |
| `add_sheet_metal_end` | End sheet metal | - | yes | sketch/part |
| `add_sheet_metal_start` | Convert to sheet metal | - | yes | sketch/part |
| `add_shell` | Add shell | - | yes | sketch/part |
| `add_split` | Add split | - | yes | sketch/part |
| `add_surface_mark` | Add surface mark | - | yes | sketch/part |
| `add_text` | Add text | - | yes | drawing |
| `add_transform` | Add transform | - | yes | sketch/part |
| `add_wrap` | Add wrap | - | yes | sketch/part |
| `align_part` | Align part | - | yes | assembly |
| `apply_angle` | Apply Angle | - | yes | sketch/part |
| `apply_coincident` | Apply Coincident | `c` | yes | sketch/part |
| `apply_colinear` | Apply Colinear | - | yes | sketch/part |
| `apply_concentric` | Apply Concentric | - | yes | sketch/part |
| `apply_diameter` | Apply Diameter | - | yes | sketch/part |
| `apply_equal_length` | Apply Equal | `e` | yes | sketch/part |
| `apply_fixed` | Apply Fixed | - | yes | sketch/part |
| `apply_group` | Apply Group | `g` | yes | sketch/part |
| `apply_horizontal` | Apply Horizontal | `h` | yes | sketch/part |
| `apply_length` | Apply Length | - | yes | sketch/part |
| `apply_line_distance` | Apply Line Distance | - | yes | sketch/part |
| `apply_midpoint` | Apply Midpoint | `m` | yes | sketch/part |
| `apply_normal` | Apply Normal | `n` | yes | sketch/part |
| `apply_offset` | Offset selection | - | yes | sketch/part |
| `apply_parallel` | Apply Parallel | - | yes | sketch/part |
| `apply_point_distance` | Apply Point Distance | - | yes | sketch/part |
| `apply_point_distance_x` | Apply Horizontal Point Distance | - | yes | sketch/part |
| `apply_point_distance_y` | Apply Vertical Point Distance | - | yes | sketch/part |
| `apply_projection` | Apply Projection | - | yes | sketch/part |
| `apply_radius` | Apply Radius | - | yes | sketch/part |
| `apply_radius_difference` | Apply Radius Difference | - | yes | sketch/part |
| `apply_tangent` | Apply Tangent | `t` | yes | sketch/part |
| `apply_vertical` | Apply Vertical | `v` | yes | sketch/part |
| `array_parts_circular` | Circular array | - | no | assembly |
| `array_parts_linear` | Linear array | - | no | assembly |
| `cancel_draw` | Cancel | `escape` | no | sketch/part |
| `cancel_edit` | Cancel edit | `escape` | no | assembly/drawing |
| `delete_mate` | Delete mate | - | yes | assembly |
| `delete_part` | Delete part | - | yes | assembly |
| `delete_selected` | Delete selection | `delete` | yes | any |
| `derive_part` | Derive Part | - | yes | sketch/part |
| `duplicate_part` | Duplicate part | - | yes | assembly |
| `export_assembly` | Export assembly | - | no | assembly |
| `export_svg` | Export drawing | - | no | drawing |
| `fillet_corners` | Fillet corners | `shift+f` | yes | sketch/part |
| `finish_draw` | Finish drawing | `enter` | yes | sketch/part |
| `fit_sheet` | Fit sheet | `f` | no | drawing |
| `freeze_projection` | Convert projection to fixed | - | yes | sketch/part |
| `insert_mate_copy_rotation` | Insert Copy rotation mate | - | yes | assembly |
| `insert_mate_fixed` | Insert Fixed mate | - | yes | assembly |
| `insert_mate_parallel` | Insert Parallel mate | - | yes | assembly |
| `insert_mate_parallel_plane_distance` | Insert Parallel at distance mate | - | yes | assembly |
| `insert_mate_rotating` | Insert Rotating mate | - | yes | assembly |
| `insert_mate_sliding` | Insert Sliding mate | - | yes | assembly |
| `insert_mate_sliding_rotating` | Insert Sliding + Rotating mate | - | yes | assembly |
| `insert_mate_spherical` | Insert Spherical mate | - | yes | assembly |
| `insert_mate_tangential` | Insert Tangential mate | - | yes | assembly |
| `insert_part_instance` | Insert part | - | no | assembly |
| `mirror_entities` | Mirror selection | `shift+m` | yes | sketch/part |
| `pattern_entities` | Pattern entities | `shift+p` | yes | sketch/part |
| `redo` | Redo | `ctrl+shift+z` | no | any |
| `rename_mate` | Rename mate | - | yes | assembly |
| `reorder_mate` | Reorder mate | - | yes | assembly |
| `reorder_part` | Reorder part | - | yes | assembly |
| `set_builtin_visible` | Set builtin visibility | - | yes | assembly |
| `set_part_doc` | Replace part | - | yes | assembly |
| `set_part_fixed` | Fix part | - | yes | assembly |
| `set_part_fixed_oneshot` | Fix part (one-shot) | - | yes | assembly |
| `set_part_position` | Set part position | - | yes | assembly |
| `set_part_rotation` | Set part rotation | - | yes | assembly |
| `set_part_visible` | Set part visibility | - | yes | assembly |
| `set_tool_arc` | Arc tool | `a` | no | sketch/part |
| `set_tool_center_rect` | Center rectangle tool | - | no | sketch/part |
| `set_tool_circle` | Circle tool | `o` | no | sketch/part |
| `set_tool_dimension` | Dimension tool | `d` | no | sketch/part |
| `set_tool_drag` | Drag tool | - | no | sketch/part |
| `set_tool_ellipse` | Ellipse tool | - | no | sketch/part |
| `set_tool_extend` | Extend tool | `shift+x` | no | sketch/part |
| `set_tool_fit_spline` | Spline tool | `s` | no | sketch/part |
| `set_tool_line` | Line tool | `l` | no | sketch/part |
| `set_tool_ngon` | N-gon tool | - | no | sketch/part |
| `set_tool_point` | Point tool | - | no | sketch/part |
| `set_tool_project` | Project tool | `j` | no | sketch/part |
| `set_tool_rect` | Rectangle tool | - | no | sketch/part |
| `set_tool_select` | Select tool | - | no | sketch/part |
| `set_tool_spline` | Bezier tool | - | no | sketch/part |
| `set_tool_split` | Split tool | `shift+s` | no | sketch/part |
| `set_tool_trim` | Trim tool | `x` | no | sketch/part |
| `start_centre_mark` | Centre mark | `c` | no | drawing |
| `start_detail_view` | Detail view | `z` | no | drawing |
| `start_dimension` | Dimension | `d` | no | drawing |
| `start_local_cut` | Local cut | `l` | no | drawing |
| `start_note` | Note | `n` | no | drawing |
| `start_projected_view` | Projected view | `p` | no | drawing |
| `start_section_view` | Section view | `s` | no | drawing |
| `start_text` | Text | `t` | no | drawing |
| `toggle_construction` | Toggle construction (draw or selection) | `q` | yes | sketch/part |
| `toggle_plane_visibility` | Toggle planes | `p` | yes | sketch/part |
| `toggle_sheet_view` | Toggle flat view | - | yes | sketch/part |
| `toggle_sketch_plane_visibility` | Toggle reference geometry | `y` | yes | sketch/part |
| `undo` | Undo | `ctrl+z` | no | any |
| `update_mate` | Update mate | - | yes | assembly |
| `view_home` | Home view | `f` | no | any |

<!-- command-table:end -->

The assembly editor's document operations are one declarative table,
`ASSEMBLY_OPERATIONS` (`app/src/utils/assemblyOperations.ts`), not command
ids: each row states `bake`/`undo`/`solve` and a pure `apply`. Commands call
`runOperation(id, input)`; the drive calls the same table through
`planAssemblyOperation`. Two rows have no command of their own: the store's
`commitAimToMateField` calls `runAssemblyOperation('set_mate_ref', { id, field,
ref, patch })` when a mate chip commits a pick, so the ref and the captured pose
params land in one fold step, and the mate editor's Remove calls
`runAssemblyOperation('clear_mate_ref', { id, field })` to release one slot as
its own undo step. The drive's `set_mate_ref` and `clear_mate_ref` mutations are
the same cells.

## Keybindings

One key registry lives in `utils/core/keybindings.ts`. A binding row carries a
canonical key, command, label, description and scope (`base`, `part`, `sketch`,
`feature`, `assembly`, `drawing`). `resolveKeybinding(key, editor, inSketchEdit)`
is the one place that knows the editor and mode precedence; `shortcutFor(editor,
command)` derives each spec's shortcut, and `keybindingsFor(editor?)` returns
the effective rows (native clipboard bindings stay in `NATIVE_KEYBINDINGS` and
never resolve through dispatch).

Base keys (all three editors): `ctrl+z` (undo), `ctrl+shift+z`/`ctrl+y` (redo),
`delete`/`backspace` (delete).

Part keys: `d` (dimension), `shift+m` (mirror), `shift+f` (fillet), `shift+s`
(split), `x` (trim), `shift+x` (extend), `shift+p` (pattern), `q` (construction
toggle), `y` (toggle reference geometry), `p` (toggle plane visibility), `f`
(`view_home`, fit the model in view like the view cube's Home button, in every
part mode including a sketch edit), `escape` (cancel draw), plus `enter`
(`finish_draw`, sketch scope) and `e` (`add_extrude`, feature scope).

Assembly scope (`ASSEMBLY_KEYBINDINGS`, active only while the assembly editor
is): `escape` (`cancel_edit`, closes the open part or mate editor), and `f`
(`view_home`). Drawing scope (`DRAWING_KEYBINDINGS`, active only while the
drawing editor is): `p` (projected view), `s` (section view), `z` (detail
view), `l` (local cut), `n` (note), `t` (text), `d` (dimension), `c` (centre
mark), `f` (`fit_sheet`), and `escape` (`cancel_edit`).

Constraint shortcuts (generated `part` scope): `h` (horizontal), `v` (vertical),
`c` (coincident), `e` (equal length), `n` (normal), `t` (tangent), `m`
(midpoint), `g` (group). Parallel is toolbar-only: `p` is owned by plane
visibility. Fixed is toolbar-only too: `f` is Home. Inside sketch edit mode `e`
is the equal-length constraint; the feature scope restores add-extrude outside
a sketch, so `e` is mode dependent.

Entity shortcuts (generated `part` scope): `l` (line), `o` (circle), `a` (arc),
`s` (spline), `j` (project).

## Conventions

- Command names: `verb_noun` (e.g. `set_tool_line`, `delete_selected`, `apply_horizontal`)
- Toolbar buttons execute through the command registry (module-level `executeCommand(name)` or the page's injected registry), never a store method directly
- Programmatic execution takes values as parsed params; dialogs are front ends that call execute
- Shortcut hints in tooltips derived from `shortcutFor` / the spec `shortcut`, never hardcoded
- Constraint/entity shortcuts generate `part`-scoped binding rows from their registries; the defs stay canonical for `shortcut`
