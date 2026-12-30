import { describe, it, expect, vi } from 'vitest'
import { PART_COMMAND_SPECS } from '@/pages/commandEntries'
import { KEYMAP, FEATURE_KEYMAP, SKETCH_KEYMAP } from '@/hooks/commandRegistry'
import { CONSTRAINTS } from '@/registry'
import { NEEDS_SHEET_METAL } from '@/utils/sheetMetalPart'
import { NO_SHEET_TO_TOGGLE } from '@/utils/sheetView'
import { okResult } from '@/session/result'
import { partContext, partRegistry } from './commandFixtures'

// Commands that intentionally have no keyboard shortcut.
const SHORTCUT_CONSTRAINT_KINDS = new Set(CONSTRAINTS.filter(c => c.shortcut).map(c => c.kind))
const TOOLBAR_ONLY_CONSTRAINT_COMMANDS = CONSTRAINTS
  .filter(c => !SHORTCUT_CONSTRAINT_KINDS.has(c.kind))
  .map(c => `apply_${c.kind}`)

const PROGRAMMATIC_ONLY = new Set([
  'set_tool_select',
  'set_tool_drag',
  'set_tool_point',
  'set_tool_ellipse',  // toolbar-only (no keyboard shortcut), like point
  'set_tool_spline',  // toolbar-only: the `s` shortcut now opens the fit spline
  'set_tool_rect',
  'set_tool_center_rect',
  'set_tool_ngon',  // toolbar-only compound tool (no keyboard shortcut)
  'apply_offset',   // selection action triggered from the toolbar
  'freeze_projection',  // context menu and command palette only (no shortcut)
  'add_hole',
  'add_surface_mark',  // toolbar-only (no keyboard shortcut)
  'add_transform',
  'add_shell',  // toolbar-only (no keyboard shortcut)
  'add_move_face',  // toolbar-only (no keyboard shortcut)
  'add_delete_face',  // toolbar-only (no keyboard shortcut)
  'add_split',  // toolbar-only (no keyboard shortcut)
  'add_linear_pattern',  // toolbar-only (no keyboard shortcut)
  'add_circular_pattern',  // toolbar-only (no keyboard shortcut)
  'add_curve_pattern',  // toolbar-only (no keyboard shortcut)
  'add_instance_pattern',
  'derive_part',
  'add_sheet_metal_start',  // toolbar-only (no keyboard shortcut)
  'add_sheet_edge_flange',  // toolbar-only (no keyboard shortcut)
  'add_sheet_bend',  // toolbar-only (no keyboard shortcut)
  'add_sheet_metal_end',  // toolbar-only (no keyboard shortcut)
  'toggle_sheet_view',  // context menu and command palette only (unassigned by default)
  'add_wrap',  // toolbar-only (no keyboard shortcut)
  ...TOOLBAR_ONLY_CONSTRAINT_COMMANDS,
])

describe('PART_COMMAND_SPECS', () => {
  // A command id is the registry key: an empty one names nothing and a
  // duplicate silently shadows the earlier spec in the registry's Map. Neither
  // is caught by the CommandName type, so this is the one place the structural
  // contract is pinned. The run shape is enforced by the type and is not
  // asserted.
  it('ids are non-empty and unique', () => {
    const ids = PART_COMMAND_SPECS.map(s => s.id)
    for (const id of ids) expect(id.length).toBeGreaterThan(0)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('every id is in KEYMAP/FEATURE_KEYMAP/SKETCH_KEYMAP values or is a known programmatic-only command', () => {
    const keymapValues = new Set([...Object.values(KEYMAP), ...Object.values(FEATURE_KEYMAP), ...Object.values(SKETCH_KEYMAP)])
    for (const { id } of PART_COMMAND_SPECS) {
      const ok = keymapValues.has(id) || PROGRAMMATIC_ONLY.has(id)
      expect(ok, `"${id}" not in KEYMAP/FEATURE_KEYMAP and not in PROGRAMMATIC_ONLY`).toBe(true)
    }
  })

  it('every spec carries a label, an enabled predicate and a params schema', () => {
    for (const spec of PART_COMMAND_SPECS) {
      expect(spec.label.length, `label missing for "${spec.id}"`).toBeGreaterThan(0)
      expect(typeof spec.enabled).toBe('function')
      expect(typeof spec.params.parse).toBe('function')
    }
  })

  it('handleUndo and handleRedo are wired to the undo and redo specs', () => {
    const undo = vi.fn()
    const redo = vi.fn()
    const registry = partRegistry(partContext({ undo, redo }))
    expect(registry.execute('undo')).toEqual({ ok: true, createdIds: [] })
    expect(undo).toHaveBeenCalledOnce()
    expect(registry.execute('redo')).toEqual({ ok: true, createdIds: [] })
    expect(redo).toHaveBeenCalledOnce()
  })

  it('toggle_sheet_view calls the page callback and has no default key', () => {
    const spec = PART_COMMAND_SPECS.find(s => s.id === 'toggle_sheet_view')
    expect(spec).toBeDefined()
    expect(spec?.shortcut).toBeUndefined()
    const toggleSheetView = vi.fn()
    const registry = partRegistry(partContext({ toggleSheetView }))
    expect(registry.execute('toggle_sheet_view')).toEqual({ ok: true, createdIds: [] })
    expect(toggleSheetView).toHaveBeenCalledOnce()
  })

  // The sheet tools that need a sheet-metal body report the same verdict the
  // toolbar disables with, so key bindings, the MCP command list and the
  // buttons cannot disagree. Convert stays available: it is how a plain part
  // becomes sheet metal.
  it('reports the sheet-metal lock for the tools that need a sheet body', () => {
    const plain = partRegistry(partContext({ hasSheetMetal: () => false }))
    expect(plain.enabled('add_sheet_edge_flange')).toBe(NEEDS_SHEET_METAL)
    expect(plain.enabled('add_sheet_bend')).toBe(NEEDS_SHEET_METAL)
    expect(plain.enabled('toggle_sheet_view')).toBe(NEEDS_SHEET_METAL)
    expect(plain.enabled('add_sheet_metal_end')).toBe(NEEDS_SHEET_METAL)
    expect(plain.enabled('add_sheet_metal_start')).toBe(true)

    const sheet = partRegistry(partContext({ hasSheetMetal: () => true }))
    expect(sheet.enabled('add_sheet_edge_flange')).toBe(true)
    expect(sheet.enabled('add_sheet_bend')).toBe(true)
    expect(sheet.enabled('toggle_sheet_view')).toBe(true)
  })

  it('leaves the sheet tools armed for a context that cannot answer (a headless sweep)', () => {
    const registry = partRegistry(partContext())
    expect(registry.enabled('add_sheet_edge_flange')).toBe(true)
    expect(registry.enabled('add_sheet_bend')).toBe(true)
    expect(registry.enabled('toggle_sheet_view')).toBe(true)
  })

  it('disables flat view when the part has no tracked sheet, matching its target rule', () => {
    const noSheet = partRegistry(partContext({
      hasSheetMetal: () => true,
      hasTrackedSheet: () => false,
    }))
    expect(noSheet.enabled('toggle_sheet_view')).toBe(NO_SHEET_TO_TOGGLE)
    const toggleSheetView = vi.fn()
    const refusing = partRegistry(partContext({
      hasSheetMetal: () => true,
      hasTrackedSheet: () => false,
      toggleSheetView,
    }))
    expect(refusing.execute('toggle_sheet_view')).toMatchObject({
      ok: false,
      code: 'refused',
      message: NO_SHEET_TO_TOGGLE,
    })
    expect(toggleSheetView).not.toHaveBeenCalled()

    // Several sheets still have a tracked sheet, so the button stays enabled
    // and the page callback explains the choice on click.
    const several = partRegistry(partContext({
      hasSheetMetal: () => true,
      hasTrackedSheet: () => true,
      toggleSheetView,
    }))
    expect(several.enabled('toggle_sheet_view')).toBe(true)
    expect(several.execute('toggle_sheet_view')).toEqual({ ok: true, createdIds: [] })
    expect(toggleSheetView).toHaveBeenCalledOnce()
  })

  it('refuses a locked sheet command instead of writing a feature', () => {
    const addFeature = vi.fn(() => okResult())
    const toggleSheetView = vi.fn()
    const registry = partRegistry(partContext({
      hasSheetMetal: () => false,
      addFeature,
      toggleSheetView,
    }))
    expect(registry.execute('add_sheet_edge_flange')).toEqual({
      ok: false, code: 'refused', message: NEEDS_SHEET_METAL,
    })
    expect(registry.execute('add_sheet_bend')).toEqual({
      ok: false, code: 'refused', message: NEEDS_SHEET_METAL,
    })
    expect(registry.execute('toggle_sheet_view')).toEqual({
      ok: false, code: 'refused', message: NEEDS_SHEET_METAL,
    })
    expect(addFeature).not.toHaveBeenCalled()
    expect(toggleSheetView).not.toHaveBeenCalled()
  })
})
