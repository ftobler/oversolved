import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { okResult } from '@/session/result'
import { COMMAND_NAMES } from '@/utils/core/commandNames'
import { PART_COMMAND_SPECS } from '@/pages/commandEntries'
import { useSketchEditorStore, useSketchUiStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { initializeTools } from '@/tools'
import { DRAWING_COMMAND_SPECS } from '@/session/drawingCommandSpecs'
import {
  assemblyRegistry, drawingRegistry, minimalAssemblyParams, minimalDrawingParams, minimalPartParams,
  partContext, partRegistry,
} from './commandFixtures'

// The completeness proof, headless: every COMMAND_NAMES entry is a spec in
// exactly one editor (the three shared names and view_home in more than one), its enabled predicate
// answers with true or a reason, and its run body executes with minimal valid
// params and comes back as a Result. Programmatic execution must never open a
// dialog, so the value-dialog port is spied across the whole enumeration.

const partIds = new Set(PART_COMMAND_SPECS.map(s => s.id))
const drawingIds = new Set<string>(DRAWING_COMMAND_SPECS.map(s => s.id))

function registryFor(name: (typeof COMMAND_NAMES)[number]) {
  if (partIds.has(name)) return partRegistry()
  if (drawingIds.has(name)) return drawingRegistry()
  return assemblyRegistry()
}

function paramsFor(name: (typeof COMMAND_NAMES)[number]): unknown {
  if (partIds.has(name)) return minimalPartParams(name)
  if (drawingIds.has(name)) return minimalDrawingParams(name)
  return minimalAssemblyParams(name)
}

describe('command completeness', () => {
  beforeEach(() => {
    initializeTools()
    // The completeness proof runs each run body in the context where the
    // command is available. Most part commands are sketch tools now locked
    // outside a sketch, so open one; the lockout itself is pinned in
    // commandEntries.sketchLockout.test.ts.
    useEditorState.setState({
      activeTool: null,
      activeFeatureId: 'Sketch1',
      activePickField: null,
      modeStack: [],
      drawPoints: [],
      dimensionPicks: [],
      normalSelection: new Set(),
      selectedPicks: new Map(),
    })
    useSketchUiStore.setState({ pendingDialog: null })
  })

  it('every name has a spec, an enabled verdict and an ok Result where it is available', () => {
    for (const name of COMMAND_NAMES) {
      const registry = registryFor(name)
      const verdict = registry.enabled(name)
      expect(verdict === true || typeof verdict === 'string', `enabled("${name}")`).toBe(true)

      // A part add or the Sheet tab's flat view is the mirror of a sketch tool:
      // partFeatureToolGate closes it while the sketch above is open, so it runs
      // in the no-sketch context. Every other part command runs in the
      // open-sketch context set above.
      const sketchLocked = partIds.has(name) && (name.startsWith('add_') || name === 'derive_part' || name === 'toggle_sheet_view')
      const sketchOpen = useEditorState.getState().activeFeatureId
      if (sketchLocked) useEditorState.setState({ activeFeatureId: null })
      const result = registry.execute(name, paramsFor(name))
      if (sketchLocked) useEditorState.setState({ activeFeatureId: sketchOpen })
      expect(result.ok, `run("${name}") failed: ${result.ok ? '' : result.message}`).toBe(true)
      if (result.ok) expect(Array.isArray(result.createdIds), `run("${name}") createdIds`).toBe(true)
    }
  })

  // Only the sketch value dialog is pinned here, and only for the part table:
  // `openDialog` is the sketch UI store's prompt (the one `apply_offset`'s
  // front end would raise), so a part run that took its value as params must
  // never touch it. This is not a claim about every command: the assembly
  // specs legitimately open UI through their context callbacks
  // (`insert_part_instance` opens the part picker, `export_assembly` opens the
  // export dialog, `insert_mate_*` opens the fresh mate's editor), which are
  // page side effects a registry-level run does not exercise.
  it('part commands take their values as params instead of opening the sketch value dialog', () => {
    const openDialog = vi.spyOn(useSketchUiStore.getState(), 'openDialog').mockImplementation(() => {})
    for (const name of COMMAND_NAMES) {
      if (!partIds.has(name)) continue
      partRegistry().execute(name, paramsFor(name))
    }
    expect(openDialog).not.toHaveBeenCalled()
    openDialog.mockRestore()
  })

  // The add path is the mirror of the sketch tools: with a sketch open it is
  // refused (partFeatureToolGate), so these three tests clear the sketch the
  // suite opens for the sketch commands.
  function closeSketchForAdd() {
    useEditorState.setState({ activeFeatureId: null })
  }

  it('a data command reports the ids its mutation created', () => {
    closeSketchForAdd()
    const registry = partRegistry(partContext({ addFeature: () => okResult(['feat-1']) }))
    expect(registry.execute('add_extrude')).toEqual({ ok: true, createdIds: ['feat-1'] })
  })

  it('add_delete_face dispatches the delete_face kind through the registry', () => {
    closeSketchForAdd()
    const addFeature = vi.fn(() => okResult(['feat-1']))
    const registry = partRegistry(partContext({ addFeature }))
    expect(registry.execute('add_delete_face')).toEqual({ ok: true, createdIds: ['feat-1'] })
    expect(addFeature).toHaveBeenCalledWith('delete_face', undefined)
  })

  it('add_split dispatches the split kind through the registry', () => {
    closeSketchForAdd()
    const addFeature = vi.fn(() => okResult(['feat-1']))
    const registry = partRegistry(partContext({ addFeature }))
    expect(registry.execute('add_split')).toEqual({ ok: true, createdIds: ['feat-1'] })
    expect(addFeature).toHaveBeenCalledWith('split', undefined)
  })

  it('an unknown id is an error Result, not a throw', () => {
    const registry = partRegistry()
    const unknown = 'not_a_command' as (typeof COMMAND_NAMES)[number]
    expect(registry.execute(unknown)).toEqual({
      ok: false,
      code: 'unknown-command',
      message: 'unknown command "not_a_command"',
    })
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  useSketchEditorStore.getState().setActiveTool(null)
})
