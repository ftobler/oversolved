# Code Guidelines

Comprehensive coding standards for the Oversolved CAD system.

## 1. Project Philosophy

### Test-Driven Development

**Rule:** Write failing tests **before** implementation.

- Tests live in `__tests__/` adjacent to module under test
- Pure logic must have unit tests
- No mocked store methods where Zustand works directly
- App changes must pass `just app` (which includes `just python`)
- Python tooling changes must pass `just python`

## 2. Code Style

### Commenting

- Use two spaces before inline comments: `x = 1  # comment`
- Comments must describe **intent**, not restate the code
- Do not add banner comments or ASCII-art dividers (e.g. `====`, `----`)
- Keep separators minimal

**Bad:**
```python
# Calculate the length of line segment AB
length = ((A.x - B.x) ** 2 + (A.y - B.y) ** 2) ** 0.5
```

**Good:**
```python
length = distance_between(A, B)
```

### File Size

- Try to keep files shorter than 1k lines
- Split large modules into smaller, focused files

### Character Usage

- **Do not** use em-dashes or en-dashes
- **Do not** use emojis in code and documentation

### Part Vocabulary

- **UI and code say part; only the register's stored and wire names say body.**
  Every string a human reads (editor label, toolbar title, menu item, undo
  label, solver message, MCP description) and every identifier calls the item
  a part. Stored keys, ids, mutation types, result fields and the stored
  `'body'` enum value keep `body`, and a document's authored label is user text
  that is never rewritten.
- `app/src/partNamingRegister.ts` is the keeps-body register: one entry per
  surviving `body` spelling with the stored key, wire field, fixture shape or
  third-party reason. `app/src/__tests__/partNaming.test.ts` fails on a
  declaration, export alias or file name that is not on it, and on an assembly
  file where one identifier means both the part document and a user part. Name
  a user part `part` or add the stored key to the register; never invent a
  second vocabulary.
- The part document keeps its own `Part*` names (`PartDoc`, `PartFeature`,
  `usePartDoc`, `PartEditor*`, `Part.tsx`): in the assembly, a "part" is the
  bound part document, and the user part is the part inside it. Where both meet
  the document is `doc`/`partDoc` and the user part is `part`.

| Old | New |
|-----|-----|
| `Body` (kernel solid type) | `PartSolid` |
| `BodyResult`, `BodyFeatureResult` | `PartResult`, `FeaturePartsResult` |
| `Body3D`, `BodyPartsList`, `AssemblyBody` | `Part3D`, `PartsList`, `AssemblyPartMesh` |
| `body`/`bodies` locals, `bodyId`, `bodyStore`, `visibleBodies`, `pickBodies` | `part`/`parts`, `partId`, `partStore`, `visibleParts`, `pickParts` |
| `bodyOps.ts`, `bodySplit.ts`, `bodyRender.ts`, `bodyUtils.ts`, `bodyGeometry.ts`, `bodyAnalysisMaterial.ts`, `bodyResolution.ts`, `bodyNames.ts` | `partOps.ts`, `partSplit.ts`, `partRender.ts`, `partUtils.ts`, `partGeometry.ts`, `partAnalysisMaterial.ts`, `partResolution.ts`, `partNames.ts` |
| `resolveBody`, `resolveBodyIds`, `resolveBodyPickRef`, `registerSplitBodies` | `resolvePart`, `resolvePartIds`, `resolvePartPickRef`, `registerSplitParts` |

- Kept on purpose, with the register's reason: `source_body`, `target_body`,
  `delete_body`, `bodies`, `pick_bodies`, `body_id`, `body_ids`, the mirror
  `body` subject, `body_store_snapshot`, `bodyQuery`/`bodyId` in the mutation
  catalog, the export options' `bodyId`/`bodyIds`, the mate ABI's `bodyA`/
  `bodyB`, and the body id strings (`body_<feature>`, `@body_`, `body:`) that
  ride queries and picks. Renaming any is a storage migration or a wire break,
  not a refactor.
- A user-facing message another module matches on is a contract: name both
  sides in the change. `features/extrude.ts` turns the `partOps.ts` cut-miss
  error into the no-change warning by regex on its text, and the robustness
  fuzz's `isExpectedSplitRefusal` (`testing/robustnessFuzz/chain.ts`) classifies
  a split refusal by the message `features/splitByPlane.ts` throws. Rewording
  either message without its matcher turns an expected refusal into a finding.

## 3. Persistence

The app is browser-only: there is no server and no database process. Every CAD
computation happens in a WASM Web Worker on the same machine. A workspace is a
row set in IndexedDB under the origin serving the app, and that is the only
permanent store: `WorkspaceStore` (`workspace/store.ts`) owns workspace identity
and the library verbs, and each workspace's entries go through an `IdbCarrier`
(`workspace/idbCarrier.ts`). `MemoryCarrier` is the test conformer written from
the same `WorkspaceCarrier` interface, not a second production store. A folder
is an import source only; a zip is both an import source and the export target
(both export gestures download one). Neither is a place a workspace lives, so
nothing binds or fingerprints one.

**Rule:** Persistence is an implementation detail behind the document store.
Feature code reads and writes documents through the store, never IndexedDB
directly. Take the store off `backendBundle` (`adapters/backend.ts`), whose
`documents` face is `activeDocumentStore` (`adapters/openWorkspace.ts`). That
adapter resolves entry ids inside the one open workspace and refuses by name
when none is open, rather than listing a whole library.

**Rule:** Treat a write as fallible. IndexedDB can reject on quota, on a
private-browsing profile, or on a blocked upgrade. There is no server copy to
fall back to, so surface the failure rather than dropping the change silently.

## 4. Frontend Conventions

### Core and UI Folders

The headless core must run in node with no React, three, DOM or editor store:
`kernel/`, `drive/`, `session/`, `persistence/`, `registry/`, `workspace/`,
`wasm-kernel/`, `types/`, `utils/core/`, `utils/query/`, `utils/measure/`,
`utils/yamlMutations/` and `utils/geometry/`. Everything else (`components/`,
`pages/`, `picking/`, `hooks/`, `stores/`, `tools/`, `viewport/`, `contexts/`)
is UI.

`app/eslint.config.js` enforces the wall with a `no-restricted-imports`
rule over every core folder. The `CORE_ALLOW` list is empty: a new file lands on
the core side only if it imports no UI, and a UI import fails `npm run lint`.
Tests are exempt; `src/__tests__/coreHeadless.test.ts` imports each core folder
in the node environment as the runtime backstop. A core service that the UI
needs gets a React view in `hooks/` and a pure implementation beside its core
consumer (for example `persistence/fileRegistry/` plus `hooks/useFileMeta.ts`).
`app/scripts/coreSize.mjs` reports the lines per side.

### Command System

**Rule:** A user action that changes the persisted document must go through the
editor's single mutation funnel. An action that changes only transient
interaction state may call the store's own setters directly.

Document mutations, by editor:

- Sketch: toolbar buttons and shortcuts dispatch `executeCommand(name)` into the
  command registry (`app/src/hooks/commandRegistry.ts`), whose specs
  are the static `PART_COMMAND_SPECS` table in
  `app/src/session/partCommandSpecs.ts`. Tool and constraint commands reach the
  document through the sketch store's `onMutation` callback.
- Part: feature and style edits call `handleMutation` (the `usePartDoc`
  adapter), both directly and from the command specs; the adapter forwards
  them to the `DocSession` (`app/src/session/`), the framework-free engine
  that owns the doc, history, transactions, dirty policy and solve scheduling.
  The session is the one path that records undo history and triggers a
  re-solve. `PartEditorContext` exposes the same callbacks to the tree.
- Assembly: operations dispatch `executeCommand(name)` through
  `ASSEMBLY_COMMAND_SPECS`, whose specs call `runOperation` into
  `ASSEMBLY_OPERATIONS`. A drag commit writes the doc through the `mutateDoc`
  funnel the page registers on the store. Undo/redo restores the doc through the
  page's own `setDoc` (`useAssemblyUndoRedo.ts`); the stacks live in a
  module-level `History<AssemblyDoc>` (`stores/assemblyHistory.ts`) that
  republishes them into `assemblyStore` as the UI's read mirror.

```tsx
// GOOD - a document mutation through the command path
onClick={() => executeCommand('set_tool_line')}
```

Transient state (hover, selection, the active tool, draw points, drag and gizmo
previews, the rubber band, solver status, an armed pick field, the undo/redo
stacks) describes the interaction rather than the document. It is not persisted
and carries no undo entry, so it is exempt and may use the store's setters or
`useXStore.setState(...)` directly. The undo/redo stacks are engine state with a
store mirror: the part editor's are the `DocSession` history mirrored into
`partEditorStore` by `usePartDoc`, the assembly editor's are the module-level
`History` mirrored into `assemblyStore` by `useAssemblyUndoRedo`. In both cases
the engine is the owner and the store fields are the UI view:

```ts
useAssemblyStore.setState({ manipulation: null, gizmoDrag: null })
```

Do not use a raw `setState` to change `doc`, `features`, `instances`, or any
other persisted-document field; route that through the funnel so undo, redo, and
the save path see it.

**Key registry** (`app/src/utils/core/keybindings.ts`):
```ts
// One row per dispatched binding, scoped base / part / sketch / feature /
// assembly / drawing. Constraint and entity shortcuts generate part rows from
// their registry defs; native clipboard bindings stay a separate list.
export const BASE_KEYBINDINGS: readonly Keybinding[] = [
  { key: 'ctrl+z', command: 'undo', label: 'Undo', description: '...', scope: 'base' },
]

// The one place that knows the editor and mode split.
resolveKeybinding(key, editor, inSketchEdit) // { command, scope } | undefined
shortcutFor(editor, command)                 // canonical key for a spec
keybindingsFor(editor?)                      // effective rows, deduped
validateKeybindings(bindings)                // conflict guard at module load
```

### Where a failure goes

**Rule:** A user action that is refused ends in the toast. The sink is chosen by
what the failure is about, not by which editor raised it.

| The failure | The surface | The API |
|---|---|---|
| A user action was refused (a pick, a paste, a constraint, a mirror/fillet/pattern, an export, a bad import, a refused command) | The toast stack, bottom centre, `role="alert"` for errors | `ToastContext.tsx` `reject(message)` (the sentence names the object and the reason: "Cannot apply Tangent: pick a line and an arc") |
| The action finished, or a notice was worth saying | The same toast stack, `role="status"` | `succeed`, `info`, `warn` |
| A failure that must outlive the toast life and is not fatal (a failed autosave, or a save that was refused) | The same stack, sticky until dismissed | `reject(message, { persist: true })`, withdrawn with `dismiss(message)` when it recovers |
| A failure with a place in the document (a feature that will not solve, an unsatisfiable mate, a dropped drawing primitive) | The tree, the status row or the feature editor where it happened | the existing per-row status marks, never a toast |
| A fatal with no place in the document: a load refusal, an editor render throw, a viewport crash, a kernel trap | The one standard failure surface: a dialog for the document/editor scopes, a non-blocking strip for the viewport | `components/shared/FailurePanel.tsx` (`FailurePanel`, `FailureDialog`); never a toast and never a second look |

A failure that has a place in the document is shown there; only a failure with
no place in the document uses `FailurePanel`, and then always through it. The
scope decides the crash source in `recordCrashReport`: a load refusal is
`load`, an editor throw `boundary`, a viewport crash `viewport`, a kernel trap
`worker`; the report sentence and the actions are produced by the panel, not
retyped at the call site.

The generic `notify(message, severity)` stays only for a caller whose severity
is computed at run time; new code names the function. The source guards
`app/src/__tests__/failureSinks.test.ts` and
`app/src/__tests__/failureSurface.test.ts` fail on a new `ErrorBanner`, a
`showMessage` with `variant: 'error'`, a literal severity passed to `notify`,
an `editor-error-boundary` / `assembly-load-failed` / `raw-document-dialog`
class, a bare `role="alert"` failure block, or a retyped "Could not open" title
outside the panel and its named exceptions. `ToastProvider` is mounted once in
`main.tsx` and in the shared test `Wrapper`; `useToastSafe` is the lenient
variant for a page that can render in a provider-less harness.

### Registry Pattern

**Rule:** Define tools/constraints in registries, derive shortcuts automatically.

```ts
// constraintRegistry.ts
export const CONSTRAINTS: readonly ConstraintDef[] = [
  { kind: 'horizontal', toolbarIcon: 'horizontal', showInToolbar: true },
  { kind: 'vertical', toolbarIcon: 'vertical', showInToolbar: true },
]
```

**Location:** `app/src/registry/constraintRegistry.ts`, `app/src/registry/entityRegistry.ts`

### State Store

**Rule:** Read state with selectors and mutate the document through the funnel;
the store's setters are for the transient fields the store itself owns.

```ts
// GOOD - route through executeCommand
onClick={() => executeCommand('apply_horizontal')}
```

**Location:** `app/src/stores/editorState.ts` (selection, tool, draw state and the rollback/edit FSM; UI prefs and the value dialog live in `app/src/stores/sketchEditorStore.ts`)

## 5. Query System

### ID Generation

**Rule:** Generate unique IDs as random base64url (`randomId` in
`app/src/utils/yamlMutations/helpers.ts`).

```ts
export function randomId(bytes: number): string {
  const arr = new Uint8Array(bytes)
  crypto.getRandomValues(arr)
  return btoa(String.fromCharCode(...arr)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
}
```

- Features: 18 bytes (24 char base64url)
- Elements: 12 bytes (16 char base64url)

### Query Syntax

**Format:** `$<ELE>`, `@<FEAT>`, `?<hex-lengths>;<ids>[:<TYPE>]`

An ancestry id is one of three roles (`partitionAncestryIds` in
`app/src/kernel/queryWire.ts`): a construction UUID `@u|<uuid>` (the
identity), a classifier `@cls_*` (a tie-break), or lineage (everything else).

**Classifiers** (edit-stable tie-break tier; minted `@cls_*` tokens that ride the
ancestry id list, not a separate suffix):
- `@cls_xp`/`@cls_xn`/`@cls_yp`/`@cls_yn`/`@cls_zp`/`@cls_zn` - which end of the
  part AABB an element sits past, per world axis (cardinal/axial)
- `@cls_ld_<lineid>_p|n` - side of a shared bounding line for a sketch surface split
  from a same-ancestry sibling (line division)

See `docs/query.md` for the full resolution tiers.

### Ancestry Lists

**Format:** `?<hex-lengths>;<idA><idB>` where the hex lengths prefix the
concatenated ids.

**Disambiguation:** sibling surfaces sharing ancestry are split by appending the
line-division classifier token to the id list, e.g. `@cls_ld_<lineid>_p` for one
side and `@cls_ld_<lineid>_n` for the other.

## 6. Icon Guidelines

### Drawing in the `oversolved/icons/` package

**Rule:** Use normalized coordinates (0-1), draw with Cairo, regenerate at build time.

```python
@icon("app/src/assets/icons/my-icon.svg")
def my_icon(ctx):
    ctx.move_to(0.2, 0.5)
    ctx.line_to(0.8, 0.5)
    stroke(ctx, 2)
    ctx.arc(0.5, 0.5, px(0.1), 0, 2 * math.pi)
    ctx.fill()

draw_all()  # Required at end
```

**Helpers:**
- `px(n)` - convert pixels to normalized coordinates
- `stroke(ctx, width)` - stroke with current color
- `ctx.fill()` - fill closed paths only

**Rules:** (see `docs/icon_guidelines.md` for the full reference)
- `viewBox="0 0 24 24"`
- Size 24×24 px
- Stroke style: `fill="none"` on stroked paths, filled shapes via `ctx.fill()`
- Stroke width: 2 for primary, 1.5 for secondary, 1.0 for accent
- Line joins round, line caps butt (both defaults of the Cairo helpers in
  `oversolved/icon_cairo.py`)
- Color: consistent hardcoded black from the Cairo helpers

**Do not:**
- Set custom colors (the helpers emit black)
- Draw SVG files manually
- Use `ctx.fill()` on open paths

## 7. Command Families

The full list is `COMMAND_NAMES` (`app/src/utils/core/commandNames.ts`);
the tables here name the families. Sketch/part families live in
`PART_COMMAND_SPECS` (`session/partCommandSpecs.ts`), assembly families in
`ASSEMBLY_COMMAND_SPECS` (`session/assemblyCommandSpecs.ts`). Every command has
a spec with an enabled predicate and a params schema; a command whose values
are user-entered takes them as data and the dialog is only a front end.

### Tool Activation

| Command | Action |
|---------|--------|
| `set_tool_line` | Activate line drawing tool |
| `set_tool_circle` | Activate circle drawing tool |
| `set_tool_arc` | Activate arc drawing tool |
| `set_tool_point` | Activate point tool |
| `set_tool_dimension` | Activate dimension tool |

### Constraint Application

| Command | Action |
|---------|--------|
| `apply_horizontal` | Constrain to horizontal |
| `apply_vertical` | Constrain to vertical |
| `apply_equal_length` | Equal length constraint |
| `apply_normal` | Normal (perpendicular) constraint |

### Utility Commands

| Command | Action |
|---------|--------|
| `undo` | Undo last change |
| `redo` | Redo undone change |
| `delete_selected` | Delete selected entities |
| `toggle_construction` | Toggle construction mode |
| `cancel_draw` | Cancel active draw operation |

### Assembly Commands

| Command | Action |
|---------|--------|
| `insert_part_instance` / `add_part` | Open the picker and append a part instance |
| `duplicate_part` / `delete_part` | Duplicate or delete a part instance |
| `add_part_pattern` (drive only) | One instance plus mate per hole a selector matches, one undo entry |
| `add_step_part` (drive only) | Import a STEP from the files map as a part document and instance it, one undo entry |
| `set_part_visible` / `set_part_fixed*` | Toggle visibility or the fixed flag |
| `set_part_doc` | Rebind an instance to another part document (repairs a dangling ref) |
| `insert_mate_<kind>` / `update_mate` / `delete_mate` | Mate authoring |
| `export_assembly` / `cancel_edit` | Assembly-level actions |

## 8. Test Requirements

### Happy Path + Edge Cases

**Rule:** Test must cover:
1. Happy path
2. Edge cases
3. Invariants

**Example:**
```ts
describe('buildKeyString', () => {
  it('handles plain keys', () => {
    const e = new KeyboardEvent('keydown', { key: 'a' })
    expect(buildKeyString(e)).toBe('a')
  })
})
```

### Test Environment

- `*.test.ts` files run in the vitest `node` project and `*.test.tsx` in the
  `jsdom` project (`app/vitest.config.ts`). A jsdom environment costs
  ~0.4 s per file, and logic tests should not need the DOM.
- A `.ts` test that does need it (`renderHook`, `document`, `localStorage`)
  puts `// @vitest-environment jsdom` on its first line.
- A headless node child (CLI, MCP server, watchdog fork) starts with
  `--import=./scripts/*.register.mjs`, never `--loader=`: the off-thread
  loader costs ~1.2 s of every spawn.

### ESLint Rules

- `npm run lint` must pass with zero warnings/errors
- No new `// eslint-disable` suppressions without explanation
- TypeScript strict mode - no new `any` casts

### Test Corpora

Three sibling folder corpora share one loader shape (`recipe.yaml` plus a JSON
manifest) and differ in what makes their expectation true:

- `app/oracle/<NN-name>/` - a closed-form `expected.json` (`src/oracle/`).
- `app/translations/<NN-name>/` - another tool's `reference.json`
  (`src/translations/`).
- `app/regressions/<kebab-name>/` - a real exported document plus a
  readable `checks.json` and optional `snapshot.json` (`src/regressions/`);
  one directory per bug report or real file, no `NN-` order.

### Drive Surface and CLI

- `window.__oversolved` exists in dev/test builds only; it is a test and
  debugging surface, not a product API.
- A document can be driven headlessly with one `DocSession` per operation:
  `npm run drive -- run|commands|measure|compare|export|replay ...` from `app/`.
- The same surface (plus `compare`, `measure` and `export`) is served over MCP stdio by
  `npm run mcp`, a hand-rolled JSON-RPC loop with no SDK dependency; the tool
  ops and the CLI share `src/drive/headlessOps.ts`. The MCP server runs the
  kernel in a `worker_threads` worker (`src/drive/kernelHost.ts`,
  `kernelWorker.ts`, `scripts/mcpKernelWorker.ts`) so a stalled solve is
  terminated and reported with the feature it stuck in; `build()` posts the
  per-feature marks from `src/kernel/featureProgress.ts` that re-arm the budget.
- Scripts, the inspect shape, the journal format, the CLI usage and the MCP
  tools are documented in `docs/drive.md`.

## 9. Architecture Patterns

### Command Registry

**Location:** `app/src/utils/core/commandSpec.ts` (specs + registry),
`app/src/utils/core/keybindings.ts` (key registry and resolution),
`app/src/hooks/commandRegistry.ts` (module-level dispatch)

**Core API:**
```ts
interface CommandSpec<Ctx, P> {
  id: CommandName
  label: string
  category: CommandCategory                 // menu display grouping
  description?: string                      // only where a source owns prose
  dialog?: 'fillet' | 'pattern' | 'offset'  // keyed page adapter
  shortcut?: string                         // derived via shortcutFor
  params: ParamsSpec<P>                       // noParams | valueParam | objectParams
  enabled(ctx: Ctx): true | string            // string is the disabled reason
  run(ctx: Ctx, params: P): CommandResult     // ok (+ createdIds) or an error
  undoable: boolean
}

class CommandRegistry<Ctx> {
  register(spec): () => void                  // identity-guarded unregister
  execute(id, params?): CommandResult         // unknown-command / invalid-params
  enabled(id): true | string
  specs(): readonly ErasedCommandSpec<Ctx>[]  // copy in registration order
  subscribe(listener): () => void             // a registration changed the table
  revision(): number                          // bumps with each such change
}

// Module level: resolves the active editor's registry (by editor mode).
export function executeCommand(name: CommandName, params?: unknown): CommandResult
export function dispatchKey(e: KeyboardEvent): boolean
export function dispatchKeyOutcome(e: KeyboardEvent): DispatchOutcome
```

Spec tables live in `app/src/session/partCommandSpecs.ts`
(`PART_COMMAND_SPECS`), `app/src/session/assemblyCommandSpecs.ts`
(`ASSEMBLY_COMMAND_SPECS`) and `app/src/session/drawingCommandSpecs.ts`
(`DRAWING_COMMAND_SPECS`); pages install them through
`useCommandRegistration(kind, registry, specs)` with a page-built
`CommandContext`. The legacy `registerCommand`/`clearAllHandlers` pair remains
as a fallback seam for tests only. A toolbar reads `enabled` during render and
`useCommandRevision(registry)` (`contexts/CommandRegistryContext.tsx`) subscribes
it to the registration change, because the specs arrive from an effect after
that first render; without it a verdict would keep the empty table's
"unknown command" answer.

### Geometry Mapping

**Location:** `app/src/utils/geometry/geometryMapping.ts`

- Convert flat array format to UI Sketch format
- Resolve query strings to entity references
- Compute constraint render positions

## 10. Quick Reference

| Task | Command | Location |
|------|---------|----------|
| Session engine rules | `session/DocSession.ts`, `session/History.ts` | `app/src/session/` |
| Run Python tooling tests | `pytest tests/` | `tests/` |
| Run app tests | `npx vitest run` | `app/` |
| Drive a doc headlessly | `npm run drive -- run <script.json>` | `app/scripts/driveCli.ts` |
| Serve the drive surface over MCP | `npm run mcp` | `app/scripts/mcpServer.ts` |
| Run linter | `npm run lint` | `app/` |
| Run type checker | `just mypy` | root |
| Add new command | add a `CommandSpec` to the editor's table | `app/src/session/partCommandSpecs.ts` / `assemblyCommandSpecs.ts` / `drawingCommandSpecs.ts` |
| Add new feature kind | the compile-time tethers, in order: `PartFeature` (`types/cad.ts`) -> `FEATURE_SCHEMA_BY_KIND` (`persistence/partDocSchema.ts`) -> `FEATURE_DEF_SUBKEY` (`kernel/features/shared/featureParams.ts`) -> `KIND_SOLVER` (`kernel/solverRegistry.ts`); then the runtime tables: `FEATURE_DEF_CHECKS` (`persistence/docSchema.ts`), `IDEMPOTENT_MUTATION`, `FIELD_SETTER_KIND` and the `MUTATION_VALUE_RULES` row, `mutationExamples`, and the editor schema; the untyped lists a solid producer also joins: `consumedSketchIds` (`utils/query/consumedSketches.ts`), `NO_FALLBACK_BREP_KINDS` (`session/sessionDiff.ts`), the icon switch and edit label (`components/layout/featureIcons.ts`, `featureItemKinds.ts`), the command spec + `COMMAND_NAMES` + `npm run docs:commands`, and, for a pattern/mirror source, `TOOL_LEAVES` (`kernel/features/patternFeature.ts`) with `PATTERN_SOURCE_KINDS` and the shared "extrude, revolve, sweep or wrap" sentence; then the ratchets: `npm run regen:action-matrix`, `featureUnionRatchet` counts and the solver-registry kind list | `app/src/` |
| Add new tool | `app/src/registry/entityRegistry.ts` | `app/src/registry/` |
| Add new constraint | `app/src/registry/constraintRegistry.ts` | `app/src/registry/` |
| Add new measurement | `app/src/utils/measure/rules.ts` (pair table) | `app/src/utils/measure/` |
| Add icon | `@icon()` decorator | `oversolved/icons/` (family module, e.g. `toolbar.py`; launcher is `icons.py`) |
