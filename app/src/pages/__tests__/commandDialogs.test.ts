import { describe, it, expect, vi, afterEach } from 'vitest'
import { useSketchUiStore, type DialogState } from '@/stores/sketchEditorStore'
import {
  COMMAND_DIALOGS,
  COMMAND_DIALOG_DEFAULTS,
  openCommandDialog,
} from '@/pages/commandDialogs'
import { PART_COMMAND_SPECS } from '@/pages/commandEntries'
import type { CommandDialogKey } from '@/utils/core/commandSpec'

const noop = () => {}

// The three default payloads live only in pages/commandDialogs.ts: the
// toolbar, the keyed adapters, and (later) the palette all read these rows
// instead of building an input string or field name of their own.
describe('command dialog adapters', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('keeps the three defaults in one table and on every adapter', () => {
    expect(COMMAND_DIALOG_DEFAULTS).toEqual({ fillet: '5', pattern: '3 10', offset: '5' })
    for (const key of Object.keys(COMMAND_DIALOG_DEFAULTS) as CommandDialogKey[]) {
      expect(COMMAND_DIALOGS[key].defaultValue).toBe(COMMAND_DIALOG_DEFAULTS[key])
    }
  })

  it('the spec dialog keys are exactly the adapter keys', () => {
    const dialogSpecs = PART_COMMAND_SPECS.filter(s => s.dialog !== undefined)
    expect(dialogSpecs.map(s => [s.id, s.dialog])).toEqual([
      ['fillet_corners', 'fillet'],
      ['pattern_entities', 'pattern'],
      ['apply_offset', 'offset'],
    ])
    expect(new Set(dialogSpecs.map(s => s.dialog))).toEqual(new Set(Object.keys(COMMAND_DIALOGS)))
  })

  it('opens each dialog with its default input and confirms the parsed payload', () => {
    const cases: readonly [CommandDialogKey, string, Record<string, number>][] = [
      ['fillet', '3*2', { radius: 6 }],
      ['pattern', '4 12', { count: 4, pitch: 12 }],
      ['offset', '2+1', { distance: 3 }],
    ]
    for (const [key, input, expected] of cases) {
      let captured: DialogState | undefined
      vi.spyOn(useSketchUiStore.getState(), 'openDialog').mockImplementation(opts => { captured = opts })
      vi.spyOn(useSketchUiStore.getState(), 'closeDialog').mockImplementation(noop)
      const confirmed = vi.fn()

      openCommandDialog(key, confirmed)

      expect(captured, key).toBeDefined()
      expect(captured!.defaultValue, `${key} default`).toBe(COMMAND_DIALOG_DEFAULTS[key])
      captured!.onConfirm!(input)
      expect(confirmed, key).toHaveBeenCalledWith(expected)
    }
  })
})
