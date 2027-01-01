// One base key registry for every editor. A binding is one row with its
// canonical key, command, label, description and scope; resolution precedence
// and the editor/mode split live only in resolveKeybinding below. The three
// editors' command specs derive their shortcut metadata through shortcutFor,
// so no editor carries a private shortcut source.

import { CONSTRAINTS, ENTITIES } from '@/registry'
import { narrowCommandName, type CommandName } from '@/utils/core/commandNames'

export type EditorKind = 'part' | 'assembly' | 'drawing'

/**
 * Where a binding is live:
 *   - base      all three editors
 *   - part      the part editor, in sketch and feature modes
 *   - sketch    sketch edit only; overrides part
 *   - feature   feature mode only; overrides part
 *   - assembly  the assembly editor
 *   - drawing   the drawing editor
 */
export type KeybindingScope = 'base' | 'part' | 'sketch' | 'feature' | 'assembly' | 'drawing'

export interface Keybinding {
  // Canonical key string, e.g. "ctrl+z".
  key: string
  // Command name, e.g. "undo". Checked against COMMAND_NAMES.
  command: CommandName
  // Human-readable label for the Registry page and palette.
  label: string
  // Short description for the Registry page and palette.
  description: string
  scope: KeybindingScope
  // True on the constraint/entity rows generated from the registries below.
  // Generated rows are part-scoped and may not shadow base or hand-written
  // part bindings in the same resolution context.
  generated?: true
}

export const BASE_KEYBINDINGS: readonly Keybinding[] = [
  { key: 'ctrl+z',       command: 'undo',            label: 'Undo',         description: 'Undo the last change',             scope: 'base' },
  { key: 'ctrl+shift+z', command: 'redo',            label: 'Redo',         description: 'Redo the last undone change',      scope: 'base' },
  { key: 'ctrl+y',       command: 'redo',            label: 'Redo (alt)',   description: 'Redo the last undone change',      scope: 'base' },
  { key: 'delete',       command: 'delete_selected', label: 'Delete',       description: 'Delete the selection',             scope: 'base' },
  { key: 'backspace',    command: 'delete_selected', label: 'Delete (alt)', description: 'Delete the selection',             scope: 'base' },
]

export const PART_KEYBINDINGS: readonly Keybinding[] = [
  { key: 'd',       command: 'set_tool_dimension',              label: 'Dimension tool',           description: 'Activate the dimension tool',                                                          scope: 'part' },
  { key: 'q',       command: 'toggle_construction',             label: 'Toggle construction',      description: 'Toggle construction mode while drawing, or flip the selected sketch entities',        scope: 'part' },
  { key: 'shift+m', command: 'mirror_entities',                 label: 'Mirror selection',         description: 'Mirror selected entities across the selected line',                                    scope: 'part' },
  { key: 'shift+f', command: 'fillet_corners',                  label: 'Fillet corners',           description: 'Round the selected sketch corners',                                                    scope: 'part' },
  { key: 'shift+s', command: 'set_tool_split',                  label: 'Split tool',               description: 'Cut a sketch curve at the clicked point (a circle at two)',                            scope: 'part' },
  { key: 'x',       command: 'set_tool_trim',                   label: 'Trim tool',                description: 'Remove the piece of a sketch curve between the nearest cuts',                          scope: 'part' },
  { key: 'shift+x', command: 'set_tool_extend',                 label: 'Extend tool',              description: 'Grow an open line or arc end along its carrier to the nearest boundary',               scope: 'part' },
  { key: 'shift+p', command: 'pattern_entities',                label: 'Pattern entities',         description: 'Repeat the selected sketch entities along X',                                          scope: 'part' },
  { key: 'y',       command: 'toggle_sketch_plane_visibility',  label: 'Toggle reference geometry', description: 'Hide or show all sketch, plane and helix features',                                   scope: 'part' },
  { key: 'p',       command: 'toggle_plane_visibility',         label: 'Toggle planes',            description: 'Hide or show all plane features',                                                      scope: 'part' },
  // Every mode, a sketch edit included: the Fixed constraint gave up `f` for it
  // (user decision), and drawings bind the same key to the same idea, fit_sheet.
  { key: 'f',       command: 'view_home',                       label: 'Home view',                description: "Fit the model in view, like the view cube's Home button",                              scope: 'part' },
  { key: 'escape',  command: 'cancel_draw',                     label: 'Cancel',                   description: 'Cancel the entity being drawn, or release the tool when nothing is in progress',     scope: 'part' },
]

export const SKETCH_KEYBINDINGS: readonly Keybinding[] = [
  { key: 'enter', command: 'finish_draw', label: 'Finish drawing', description: 'Stamp down the spline being drawn; a click on its last point does the same', scope: 'sketch' },
]

export const FEATURE_KEYBINDINGS: readonly Keybinding[] = [
  { key: 'e', command: 'add_extrude', label: 'Add Extrude', description: 'Add a new extrude feature (feature mode only)', scope: 'feature' },
]

// Constraint and entity shortcuts are generated from the registries so the
// defs stay canonical for their `shortcut` (toolUtils and the tool dialogs still
// read it); the rows carry the def's label and description.
export const CONSTRAINT_KEYBINDINGS: readonly Keybinding[] = CONSTRAINTS
  .filter(c => c.shortcut)
  .map(c => ({
    key: c.shortcut!,
    command: narrowCommandName(`apply_${c.kind}`),
    label: `Apply ${c.label}`,
    description: c.description,
    scope: 'part' as const,
    generated: true as const,
  }))

export const ENTITY_KEYBINDINGS: readonly Keybinding[] = ENTITIES
  .filter(e => e.shortcut && e.activeTool)
  .map(e => ({
    key: e.shortcut!,
    command: narrowCommandName('set_tool_' + e.activeTool),
    label: `${e.label} tool`,
    description: e.description,
    scope: 'part' as const,
    generated: true as const,
  }))

export const GENERATED_PART_KEYBINDINGS: readonly Keybinding[] = [
  ...CONSTRAINT_KEYBINDINGS,
  ...ENTITY_KEYBINDINGS,
]

// Assembly bindings, effective only while WorkspacePage says the assembly
// editor is active. Shared undo/redo/delete keys come from BASE_KEYBINDINGS, so
// this scope lists only its own keys: Escape to cancel the open edit and `f`
// for Home as in the part editor. No assembly-specific key is invented here.
//
// Policy: the app default IS the user's workflow default. Whenever a shortcut
// is later requested, it is added here as the new default, and users remain free
// to override it.
export const ASSEMBLY_KEYBINDINGS: readonly Keybinding[] = [
  { key: 'escape', command: 'cancel_edit', label: 'Cancel edit', description: 'Close the open part or mate editor', scope: 'assembly' },
  { key: 'f',      command: 'view_home',   label: 'Home view',   description: "Fit the assembly in view, like the view cube's Home button", scope: 'assembly' },
]

// Drawing keymap, consulted only while WorkspacePage says the drawing editor is
// active. It is its own table so `p` (projected view) and `f` (fit) never leak
// into a part or assembly session; the shared undo/redo/delete keys come from
// BASE_KEYBINDINGS.
export const DRAWING_KEYBINDINGS: readonly Keybinding[] = [
  { key: 'p',      command: 'start_projected_view', label: 'Projected view', description: 'Click any view, then place a view projected from its base view', scope: 'drawing' },
  { key: 's',      command: 'start_section_view',   label: 'Section view',   description: 'Click where to cut a view, then place its section', scope: 'drawing' },
  { key: 'z',      command: 'start_detail_view',    label: 'Detail view',    description: 'Circle a spot in a view, then place its enlarged picture', scope: 'drawing' },
  { key: 'l',      command: 'start_local_cut',      label: 'Local cut',      description: 'Draw a border in a view, then type how deep to cut it open', scope: 'drawing' },
  { key: 'n',      command: 'start_note',           label: 'Note',           description: 'Click where the note points, then place its text', scope: 'drawing' },
  { key: 't',      command: 'start_text',           label: 'Text',           description: 'Place a plain text on the sheet or a view', scope: 'drawing' },
  { key: 'd',      command: 'start_dimension',      label: 'Dimension',      description: 'Dimension an edge, a circle or a face outline in a view', scope: 'drawing' },
  { key: 'c',      command: 'start_centre_mark',    label: 'Centre mark',    description: 'Add a centre mark on a circle or a cylinder edge in a view', scope: 'drawing' },
  { key: 'f',      command: 'fit_sheet',            label: 'Fit sheet',      description: 'Fit the sheet in the drawing canvas', scope: 'drawing' },
  { key: 'escape', command: 'cancel_edit',          label: 'Cancel',         description: 'Close the open fixture editor or cancel a placement', scope: 'drawing' },
]

// Commands the browser itself owns: Ctrl+C and Ctrl+V must reach the native
// copy and paste events, so these rows are listed for the keyboard help but are
// deliberately absent from every keymap. dispatchKey therefore never sees them
// and never calls preventDefault; useSketchClipboard's (part editor) and
// useAssemblyClipboard's (assembly editor) document listeners are the handlers.
// A name here is not a COMMAND_NAMES entry: it is the browser's action, not a
// registry command.
export type NativeCommandName =
  | 'copy_sketch_selection' | 'paste_sketch_clipboard'
  | 'copy_assembly_parts' | 'paste_assembly_parts'

export interface NativeKeybinding {
  key: string
  command: NativeCommandName
  label: string
  description: string
}

export const NATIVE_KEYBINDINGS: readonly NativeKeybinding[] = [
  { key: 'ctrl+c', command: 'copy_sketch_selection', label: 'Copy', description: 'Copy selected sketch entities to the clipboard' },
  { key: 'ctrl+v', command: 'paste_sketch_clipboard', label: 'Paste', description: 'Paste sketch entities from the clipboard' },
  // The assembly editor's twin, the same native events (useAssemblyClipboard).
  { key: 'ctrl+c', command: 'copy_assembly_parts', label: 'Copy parts', description: 'Copy the selected assembly parts and the mates between them' },
  { key: 'ctrl+v', command: 'paste_assembly_parts', label: 'Paste parts', description: 'Paste assembly parts from the clipboard under the cursor, or at their copied pose when it is not over the 3D view' },
]

export interface ResolvedKeybinding {
  command: CommandName
  scope: KeybindingScope
}

function resolveFromLists(key: string, lists: readonly (readonly Keybinding[])[]): ResolvedKeybinding | undefined {
  for (const list of lists) {
    const binding = list.find(b => b.key === key)
    if (binding) return { command: binding.command, scope: binding.scope }
  }
  return undefined
}

/**
 * The one place that knows the editor and mode split. `editor: null` maps to
 * the part editor, matching dispatch's fall-through outside a known mode;
 * `inSketchEdit` is ignored for assembly and drawing.
 */
export function resolveKeybinding(
  key: string,
  editor: EditorKind | null,
  inSketchEdit: boolean,
): ResolvedKeybinding | undefined {
  const target = editor ?? 'part'
  if (target === 'assembly') return resolveFromLists(key, [ASSEMBLY_KEYBINDINGS, BASE_KEYBINDINGS])
  if (target === 'drawing') return resolveFromLists(key, [DRAWING_KEYBINDINGS, BASE_KEYBINDINGS])
  const modeScope = inSketchEdit ? SKETCH_KEYBINDINGS : FEATURE_KEYBINDINGS
  return resolveFromLists(key, [modeScope, GENERATED_PART_KEYBINDINGS, PART_KEYBINDINGS, BASE_KEYBINDINGS])
}

/**
 * The canonical shortcut of one command in one editor: base, then the editor's
 * own scope, then the part scopes (hand-written, generated, sketch and feature
 * unioned for part), first match wins.
 */
export function shortcutFor(editor: EditorKind | null, command: CommandName): string | undefined {
  const target = editor ?? 'part'
  const lists = target === 'assembly'
    ? [BASE_KEYBINDINGS, ASSEMBLY_KEYBINDINGS]
    : target === 'drawing'
      ? [BASE_KEYBINDINGS, DRAWING_KEYBINDINGS]
      : [BASE_KEYBINDINGS, PART_KEYBINDINGS, GENERATED_PART_KEYBINDINGS, SKETCH_KEYBINDINGS, FEATURE_KEYBINDINGS]
  for (const list of lists) {
    const binding = list.find(b => b.command === command)
    if (binding) return binding.key
  }
  return undefined
}

function dedupeByKeyAndCommand(rows: readonly Keybinding[]): Keybinding[] {
  const seen = new Set<string>()
  const out: Keybinding[] = []
  for (const row of rows) {
    const id = `${row.key}:${row.command}`
    if (seen.has(id)) continue
    seen.add(id)
    out.push(row)
  }
  return out
}

// Remove base rows whose key a higher scope overrides in the same editor.
function withoutOverriddenBase(base: readonly Keybinding[], higher: readonly Keybinding[]): Keybinding[] {
  const keys = new Set(higher.map(b => b.key))
  return base.filter(b => !keys.has(b.key))
}

/**
 * The binding rows of one editor (or of every editor when `editor` is omitted),
 * keeping each row's scope. Native bindings are not included: they are the
 * browser's own events and live in NATIVE_KEYBINDINGS.
 */
export function keybindingsFor(editor?: EditorKind | null): Keybinding[] {
  if (editor === undefined) {
    return dedupeByKeyAndCommand([
      ...BASE_KEYBINDINGS,
      ...PART_KEYBINDINGS,
      ...GENERATED_PART_KEYBINDINGS,
      ...SKETCH_KEYBINDINGS,
      ...FEATURE_KEYBINDINGS,
      ...ASSEMBLY_KEYBINDINGS,
      ...DRAWING_KEYBINDINGS,
    ])
  }
  const target = editor ?? 'part'
  if (target === 'assembly') {
    return dedupeByKeyAndCommand([
      ...withoutOverriddenBase(BASE_KEYBINDINGS, ASSEMBLY_KEYBINDINGS),
      ...ASSEMBLY_KEYBINDINGS,
    ])
  }
  if (target === 'drawing') {
    return dedupeByKeyAndCommand([
      ...withoutOverriddenBase(BASE_KEYBINDINGS, DRAWING_KEYBINDINGS),
      ...DRAWING_KEYBINDINGS,
    ])
  }
  // Part has sketch and feature modes; every row that resolves in either mode
  // belongs to its effective set. The `e` split keeps both rows because they
  // resolve in different modes. A higher part-mode scope overrides a base key,
  // so the overridden base row is not part of the effective set.
  const partHigher = [
    ...PART_KEYBINDINGS,
    ...GENERATED_PART_KEYBINDINGS,
    ...SKETCH_KEYBINDINGS,
    ...FEATURE_KEYBINDINGS,
  ]
  return dedupeByKeyAndCommand([
    ...withoutOverriddenBase(BASE_KEYBINDINGS, partHigher),
    ...PART_KEYBINDINGS,
    ...GENERATED_PART_KEYBINDINGS,
    ...SKETCH_KEYBINDINGS,
    ...FEATURE_KEYBINDINGS,
  ])
}

interface ValidationContext {
  name: string
  // Precedence from lowest to highest.
  scopes: readonly KeybindingScope[]
}

const VALIDATION_CONTEXTS: readonly ValidationContext[] = [
  { name: 'part sketch', scopes: ['base', 'part', 'sketch'] },
  { name: 'part feature', scopes: ['base', 'part', 'feature'] },
  { name: 'assembly', scopes: ['base', 'assembly'] },
  { name: 'drawing', scopes: ['base', 'drawing'] },
]

/**
 * Builds each resolution context's effective table and throws when a key is
 * claimed twice at the same precedence level, when a `(scope, key)` repeats,
 * or when a generated binding shadows a base or hand-written part binding in
 * the same context. Exposed so synthetic conflicts can be tested: the static
 * tables only pass silently because the function runs.
 */
export function validateKeybindings(bindings: readonly Keybinding[]): void {
  const seenScopeKey = new Set<string>()
  for (const binding of bindings) {
    const id = `${binding.scope}:${binding.key}`
    if (seenScopeKey.has(id)) {
      throw new Error(`keybinding "${binding.key}" is listed twice in scope ${binding.scope}`)
    }
    seenScopeKey.add(id)
  }
  for (const context of VALIDATION_CONTEXTS) {
    const applicable = bindings.filter(b => context.scopes.includes(b.scope))
    const byKey = new Map<string, Keybinding[]>()
    for (const binding of applicable) {
      const list = byKey.get(binding.key) ?? []
      list.push(binding)
      byKey.set(binding.key, list)
    }
    for (const [key, rows] of byKey) {
      const generated = rows.find(row => row.generated)
      if (generated) {
        const shadowed = rows.find(row => row !== generated && (row.scope === 'base' || (row.scope === 'part' && !row.generated)))
        if (shadowed) {
          throw new Error(`generated keybinding "${key}" shadows the ${shadowed.scope} binding in ${context.name}`)
        }
      }
      const topRank = Math.max(...rows.map(row => context.scopes.indexOf(row.scope)))
      const topRows = rows.filter(row => context.scopes.indexOf(row.scope) === topRank)
      if (topRows.length > 1) {
        throw new Error(`keybinding "${key}" is duplicated in ${context.name}`)
      }
    }
  }
}

validateKeybindings([
  ...BASE_KEYBINDINGS,
  ...PART_KEYBINDINGS,
  ...GENERATED_PART_KEYBINDINGS,
  ...SKETCH_KEYBINDINGS,
  ...FEATURE_KEYBINDINGS,
  ...ASSEMBLY_KEYBINDINGS,
  ...DRAWING_KEYBINDINGS,
])
