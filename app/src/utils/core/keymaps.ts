// Key binding tables are data, kept in the core so a headless command table can
// read the shortcuts without importing the editor registry (which resolves the
// active editor from the stores). The dispatch runtime lives in
// hooks/commandRegistry.

import { CONSTRAINT_SHORTCUTS, ENTITY_SHORTCUTS } from '@/registry'
import type { CommandName } from '@/utils/core/commandNames'

export type CoreKeybinding = {
  // Canonical key string, e.g. "ctrl+z".
  key: string
  // Command name, e.g. "undo". Checked against COMMAND_NAMES.
  command: CommandName
  // Human-readable label for the Registry page.
  label: string
  // Short description for the Registry page.
  description: string
}

// Core (non-constraint) keybindings with labels and descriptions.
export const CORE_KEYBINDINGS: readonly CoreKeybinding[] = [
  { key: 'ctrl+z',       command: 'undo',                label: 'Undo',                description: 'Undo the last sketch change' },
  { key: 'ctrl+shift+z', command: 'redo',                label: 'Redo',                description: 'Redo the last undone change' },
  { key: 'ctrl+y',       command: 'redo',                label: 'Redo (alt)',           description: 'Redo the last undone change' },
  { key: 'delete',       command: 'delete_selected',     label: 'Delete',              description: 'Delete selected entities or constraints' },
  { key: 'backspace',    command: 'delete_selected',     label: 'Delete (alt)',         description: 'Delete selected entities or constraints' },
  { key: 'd',            command: 'set_tool_dimension',  label: 'Dimension tool',       description: 'Activate the dimension tool' },
  { key: 'q',            command: 'toggle_construction', label: 'Toggle construction',  description: 'Toggle construction mode while drawing, or flip the selected sketch entities' },
  { key: 'shift+m',      command: 'mirror_entities',     label: 'Mirror selection',     description: 'Mirror selected entities across the selected line' },
  { key: 'shift+f',      command: 'fillet_corners',      label: 'Fillet corners',       description: 'Round the selected sketch corners' },
  { key: 'shift+s',      command: 'set_tool_split',      label: 'Split tool',           description: 'Cut a sketch curve at the clicked point (a circle at two)' },
  { key: 'x',            command: 'set_tool_trim',       label: 'Trim tool',            description: 'Remove the piece of a sketch curve between the nearest cuts' },
  { key: 'shift+x',      command: 'set_tool_extend',     label: 'Extend tool',          description: 'Grow an open line or arc end along its carrier to the nearest boundary' },
  { key: 'shift+p',      command: 'pattern_entities',    label: 'Pattern entities',     description: 'Repeat the selected sketch entities along X' },
  { key: 'y',            command: 'toggle_sketch_plane_visibility', label: 'Toggle reference geometry', description: 'Hide or show all sketch, plane and helix features' },
  { key: 'e',            command: 'add_extrude',          label: 'Add Extrude',         description: 'Add a new extrude feature (feature mode only)' },
  { key: 'p',            command: 'toggle_plane_visibility', label: 'Toggle planes',    description: 'Hide or show all plane features' },
  // Every mode, a sketch edit included: the Fixed constraint gave up `f` for it
  // (user decision), and drawings bind the same key to the same idea, fit_sheet.
  { key: 'f',            command: 'view_home',           label: 'Home view',           description: 'Fit the model in view, like the view cube\'s Home button' },
  { key: 'escape',       command: 'cancel_draw',         label: 'Cancel',              description: 'Cancel the entity being drawn, or release the tool when nothing is in progress' },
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

// Derive the flat key->command record from CORE_KEYBINDINGS.
const CORE_KEYMAP: Record<string, CommandName> =
  Object.fromEntries(CORE_KEYBINDINGS.map(b => [b.key, b.command]))

// Merge core bindings with registry-derived shortcuts.
// Constraint shortcuts take precedence over CORE_KEYBINDINGS (last wins).
export const KEYMAP: Record<string, CommandName> = {
  ...CORE_KEYMAP,
  ...Object.fromEntries(CONSTRAINT_SHORTCUTS),
  ...Object.fromEntries(ENTITY_SHORTCUTS),
}

// Keys that are only active outside of sketch-edit mode.
// These override KEYMAP entries when no sketch is being edited.
// `e` is the only genuine mode split: in a sketch it applies the equal
// constraint, outside one it adds an extrude.
export const FEATURE_KEYMAP: Record<string, CommandName> = {
  'e': 'add_extrude',
}

// Keys that are only active inside sketch-edit mode.
// These take precedence over KEYMAP entries when a sketch is being edited.
// The one genuine sketch-only binding is Enter (finish the gesture being drawn):
// outside a sketch Enter must keep activating a focused button, so it cannot
// live in CORE_KEYBINDINGS where every mode would intercept it. An entry here
// silently shadows KEYMAP, so only add one that really differs.
export const SKETCH_KEYBINDINGS: readonly CoreKeybinding[] = [
  { key: 'enter', command: 'finish_draw', label: 'Finish drawing', description: 'Stamp down the spline being drawn; a click on its last point does the same' },
]

export const SKETCH_KEYMAP: Record<string, CommandName> =
  Object.fromEntries(SKETCH_KEYBINDINGS.map(b => [b.key, b.command]))

// Assembly keymap, the only table consulted while WorkspacePage says the assembly
// editor is active. It ships the shared keys (undo/redo/delete, including their alt
// bindings, plus Escape to cancel the open edit, plus `f` for Home as in the part
// editor); no assembly-specific key is invented here. Every shared key is
// listed so this table is the single source of what the assembly editor does,
// rather than a fallthrough to KEYMAP.
//
// Policy: the app default IS the user's workflow default. Whenever a shortcut
// is later requested, it is added here as the new default, and users remain free
// to override it.
export const ASSEMBLY_KEYBINDINGS: readonly CoreKeybinding[] = [
  { key: 'ctrl+z',       command: 'undo',            label: 'Undo',         description: 'Undo the last assembly change' },
  { key: 'ctrl+shift+z', command: 'redo',            label: 'Redo',         description: 'Redo the last undone assembly change' },
  { key: 'ctrl+y',       command: 'redo',            label: 'Redo (alt)',   description: 'Redo the last undone assembly change' },
  { key: 'delete',       command: 'delete_selected', label: 'Delete',       description: 'Delete the selected part or mate' },
  { key: 'backspace',    command: 'delete_selected', label: 'Delete (alt)', description: 'Delete the selected part or mate' },
  { key: 'escape',       command: 'cancel_edit',     label: 'Cancel edit',  description: 'Close the open part or mate editor' },
  { key: 'f',            command: 'view_home',       label: 'Home view',    description: 'Fit the assembly in view, like the view cube\'s Home button' },
]

export const ASSEMBLY_KEYMAP: Record<string, CommandName> =
  Object.fromEntries(ASSEMBLY_KEYBINDINGS.map(b => [b.key, b.command]))

// Drawing keymap, consulted only while WorkspacePage says the drawing editor is
// active. It is its own table so `p` (projected view) and `f` (fit) never leak
// into a part or assembly session; the shared undo/redo/delete keys are listed
// here so the drawing editor's reach is readable in one place.
export const DRAWING_KEYBINDINGS: readonly CoreKeybinding[] = [
  { key: 'ctrl+z',       command: 'undo',               label: 'Undo',              description: 'Undo the last drawing change' },
  { key: 'ctrl+shift+z', command: 'redo',               label: 'Redo',              description: 'Redo the last undone drawing change' },
  { key: 'ctrl+y',       command: 'redo',               label: 'Redo (alt)',        description: 'Redo the last undone drawing change' },
  { key: 'delete',       command: 'delete_selected',    label: 'Delete',            description: 'Delete the selected drawing row' },
  { key: 'backspace',    command: 'delete_selected',    label: 'Delete (alt)',      description: 'Delete the selected drawing row' },
  { key: 'p',            command: 'start_projected_view', label: 'Projected view', description: 'Click any view, then place a view projected from its base view' },
  { key: 's',            command: 'start_section_view',  label: 'Section view',     description: 'Click where to cut a view, then place its section' },
  { key: 'z',            command: 'start_detail_view',   label: 'Detail view',      description: 'Circle a spot in a view, then place its enlarged picture' },
  { key: 'l',            command: 'start_local_cut',     label: 'Local cut',        description: 'Draw a border in a view, then click how deep to cut it open' },
  { key: 'n',            command: 'start_note',         label: 'Note',             description: 'Click where the note points, then place its text' },
  { key: 't',            command: 'start_text',          label: 'Text',             description: 'Place a plain text on the sheet or a view' },
  { key: 'd',            command: 'start_dimension',     label: 'Dimension',        description: 'Dimension an edge, a circle or a face outline in a view' },
  { key: 'c',            command: 'start_centre_mark',   label: 'Centre mark',      description: 'Add a centre mark on a circle or a cylinder edge in a view' },
  { key: 'f',            command: 'fit_sheet',          label: 'Fit sheet',         description: 'Fit the sheet in the drawing canvas' },
  { key: 'escape',       command: 'cancel_edit',        label: 'Cancel',            description: 'Close the open fixture editor or cancel a placement' },
]

export const DRAWING_KEYMAP: Record<string, CommandName> =
  Object.fromEntries(DRAWING_KEYBINDINGS.map(b => [b.key, b.command]))
