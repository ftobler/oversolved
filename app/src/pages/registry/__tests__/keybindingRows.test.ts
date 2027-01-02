import { describe, it, expect } from 'vitest'
import { buildKeybindingRows, rowId, resolveMode, MODE_LABEL } from '@/pages/registry/keybindingRows'
import {
  BASE_KEYBINDINGS,
  PART_KEYBINDINGS,
  ASSEMBLY_KEYBINDINGS,
  DRAWING_KEYBINDINGS,
  NATIVE_KEYBINDINGS,
  resolveKeybinding,
} from '@/utils/core/keybindings'

// The Registry page is the user-facing contract for the keyboard. A row that no
// dispatch path can produce is an advertised lie (this is how `p` -> Parallel
// survived after plane visibility took the key), and a mode-split key listed
// twice with no mode shown is the same lie in a quieter form.

const rows = buildKeybindingRows()

describe('buildKeybindingRows', () => {
  it('no row is unreachable', () => {
    for (const r of rows) {
      expect(r.mode, `"${r.key}" -> "${r.command}" resolves in no mode`).not.toBe('none')
    }
  })

  it('row ids are unique, so React never sees a duplicate key', () => {
    const ids = rows.map(rowId)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('labels the two halves of the e mode split', () => {
    const byCommand = Object.fromEntries(
      rows.filter(r => r.key === 'e').map(r => [r.command, r.mode]),
    )
    expect(byCommand).toEqual({
      add_extrude: 'feature',
      apply_equal_length: 'sketch',
    })
  })

  it('a part key with no mode override is reachable in both part modes', () => {
    expect(resolveMode('p', 'toggle_plane_visibility')).toBe('both')
    expect(resolveMode('ctrl+z', 'undo')).toBe('both')
    expect(rows.find(r => r.key === 'escape' && r.command === 'cancel_draw')!.mode).toBe('both')
  })

  it('reports a command that no key resolves as unreachable', () => {
    expect(resolveMode('p', 'apply_parallel')).toBe('none')
  })

  it('advertises Enter as a sketch-only finish', () => {
    const row = rows.find(r => r.key === 'enter')!
    expect(row.command).toBe('finish_draw')
    expect(row.mode).toBe('sketch')
    expect(row.label.length).toBeGreaterThan(0)
    expect(row.description.length).toBeGreaterThan(0)
  })

  it('does not advertise parallel on p', () => {
    expect(rows.map(r => r.command)).not.toContain('apply_parallel')
    expect(rows.filter(r => r.key === 'p').map(r => r.command)).toEqual([
      'toggle_plane_visibility',
      'start_projected_view',
    ])
  })

  it('every mode has a display label', () => {
    for (const r of rows) {
      expect(MODE_LABEL[r.mode].length).toBeGreaterThan(0)
    }
  })

  it('every row carries a label and a description', () => {
    for (const r of rows) {
      expect(r.label.length, `label missing for "${r.key}"`).toBeGreaterThan(0)
      expect(r.description.length, `description missing for "${r.key}"`).toBeGreaterThan(0)
    }
  })

  it('draws every DRAWING_KEYBINDINGS row, with cancel_edit labelled assembly/drawing', () => {
    for (const binding of DRAWING_KEYBINDINGS) {
      const row = rows.find(r => r.key === binding.key && r.command === binding.command)
      expect(row, `drawing row "${binding.key}" -> "${binding.command}" missing`).toBeTruthy()
      expect(row!.mode).toBe(binding.command === 'cancel_edit' ? 'assembly/drawing' : 'drawing')
    }
    expect(rows.find(r => r.key === 'escape' && r.command === 'cancel_edit')!.mode).toBe('assembly/drawing')
  })

  it('lists native rows for both clipboard commands', () => {
    for (const native of NATIVE_KEYBINDINGS) {
      const row = rows.find(r => r.key === native.key && r.command === native.command)
      expect(row, `native row "${native.key}" -> "${native.command}" missing`).toBeTruthy()
      expect(row!.mode).toBe('native')
    }
    expect(rows.filter(r => r.key === 'ctrl+c').map(r => r.command)).toEqual([
      'copy_sketch_selection',
      'copy_assembly_parts',
    ])
    expect(rows.filter(r => r.key === 'ctrl+v').map(r => r.command)).toEqual([
      'paste_sketch_clipboard',
      'paste_assembly_parts',
    ])
  })
})

describe('shared keys come from the base registry', () => {
  it('every BASE_KEYBINDINGS row resolves in all three editors', () => {
    for (const binding of BASE_KEYBINDINGS) {
      expect(resolveKeybinding(binding.key, 'part', false)?.command).toBe(binding.command)
      expect(resolveKeybinding(binding.key, 'part', true)?.command).toBe(binding.command)
      expect(resolveKeybinding(binding.key, 'assembly', false)?.command).toBe(binding.command)
      expect(resolveKeybinding(binding.key, 'drawing', false)?.command).toBe(binding.command)
    }
  })

  it('editor and part scopes do not re-list shared base keys', () => {
    const baseKeys = new Set(BASE_KEYBINDINGS.map(b => b.key))
    for (const binding of [...PART_KEYBINDINGS, ...ASSEMBLY_KEYBINDINGS, ...DRAWING_KEYBINDINGS]) {
      expect(baseKeys.has(binding.key), `"${binding.key}" repeats a base key in ${binding.scope}`).toBe(false)
    }
    expect(rows.filter(r => r.key === 'ctrl+z').map(r => r.command)).toEqual(['undo'])
    expect(rows.find(r => r.key === 'ctrl+z')!.mode).toBe('both')
  })

  it('advertises the assembly and drawing cancel with their copy', () => {
    const row = rows.find(r => r.key === 'escape' && r.command === 'cancel_edit')!
    expect(row.mode).toBe('assembly/drawing')
    expect(row.label.length).toBeGreaterThan(0)
    expect(row.description.length).toBeGreaterThan(0)
  })

  it('keeps the part-editor bindings alongside the assembly and drawing rows', () => {
    const cancelDraw = rows.find(r => r.key === 'escape' && r.command === 'cancel_draw')!
    expect(cancelDraw.mode).toBe('both')
    expect(ASSEMBLY_KEYBINDINGS.map(b => b.command)).toContain('cancel_edit')
  })
})
