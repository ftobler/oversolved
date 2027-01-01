import {
  NATIVE_KEYBINDINGS,
  keybindingsFor,
  resolveKeybinding,
} from '@/utils/core/keybindings'

/**
 * When a binding is live, read from the key registry's resolution:
 *   - 'both'             reachable in more than one editor/mode context: a base
 *                        key shared by all three editors, or a part key with no
 *                        mode override that fires in and out of sketch edit
 *   - 'sketch'           only while editing a sketch
 *   - 'feature'          only outside a sketch
 *   - 'assembly'         only in the assembly editor
 *   - 'drawing'          only in the drawing editor
 *   - 'assembly/drawing' the same command bound in both the assembly and drawing
 *                        editors (cancel_edit)
 *   - 'native'           the browser owns the key: the row documents Ctrl+C /
 *                        Ctrl+V without a command spec, because the native
 *                        clipboard events are the handlers
 *   - 'none'             no resolution context resolves to it, i.e. the page
 *                        would be advertising a key that cannot fire. A bug,
 *                        asserted against in the tests.
 */
export type KeybindingMode =
  | 'both'
  | 'sketch'
  | 'feature'
  | 'assembly'
  | 'drawing'
  | 'assembly/drawing'
  | 'native'
  | 'none'

export type KeybindingRow = {
  key: string
  command: string
  label: string
  description: string
  mode: KeybindingMode
}

// A key can legitimately appear twice when it is mode-split (`e` is Add Extrude
// outside a sketch and Apply Equal inside one), so rows are identified by
// key+command. Deduping by key alone would hide a binding that really fires.
export function rowId(row: KeybindingRow): string {
  return `${row.key}:${row.command}`
}

// Ask resolveKeybinding rather than restating its precedence here, so the
// page can never drift from what dispatchKey actually resolves.
export function resolveMode(key: string, command: string): KeybindingMode {
  // The browser owns these keys; they are listed, never dispatched.
  if (NATIVE_KEYBINDINGS.some(b => b.key === key && b.command === command)) return 'native'
  const inSketch = resolveKeybinding(key, 'part', true)?.command === command
  const inFeature = resolveKeybinding(key, 'part', false)?.command === command
  const inAssembly = resolveKeybinding(key, 'assembly', false)?.command === command
  const inDrawing = resolveKeybinding(key, 'drawing', false)?.command === command
  const inPart = inSketch || inFeature
  if (inPart && inAssembly && inDrawing) return 'both'
  if (inPart && (inAssembly || inDrawing)) return 'both'
  if (inAssembly && inDrawing) return 'assembly/drawing'
  if (inAssembly) return 'assembly'
  if (inDrawing) return 'drawing'
  if (inSketch && inFeature) return 'both'
  if (inSketch) return 'sketch'
  if (inFeature) return 'feature'
  return 'none'
}

export const MODE_LABEL: Readonly<Record<KeybindingMode, string>> = {
  both: 'any',
  sketch: 'sketch only',
  feature: 'feature only',
  assembly: 'assembly only',
  drawing: 'drawing only',
  'assembly/drawing': 'assembly/drawing',
  native: 'browser',
  none: 'unreachable',
}

// Rows are gathered from the key registry's deduped effective bindings plus the
// browser's native rows, then sorted by key for reading. Sorting means display
// order is not resolution order, which is why each row carries its own resolved
// `mode` rather than relying on position.
export function buildKeybindingRows(): KeybindingRow[] {
  const rows: Omit<KeybindingRow, 'mode'>[] = []

  for (const b of keybindingsFor()) {
    rows.push({ key: b.key, command: b.command, label: b.label, description: b.description })
  }

  // The browser's own clipboard keys: Ctrl+C / Ctrl+V reach the native events,
  // so the help lists them but no command spec or keymap entry exists.
  for (const b of NATIVE_KEYBINDINGS) {
    rows.push({ key: b.key, command: b.command, label: b.label, description: b.description })
  }

  const seen = new Set<string>()
  return rows
    .map(r => ({ ...r, mode: resolveMode(r.key, r.command) }))
    .filter(r => {
      const id = rowId(r)
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
    .sort((a, b) => a.key.localeCompare(b.key))
}
