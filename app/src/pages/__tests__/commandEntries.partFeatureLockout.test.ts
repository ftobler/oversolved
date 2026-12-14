// A sketch is the open edit: every part-level feature add is refused by the one
// part-add gate, so a key binding, a script and a greyed Feature or Sheet
// button cannot disagree. The gate is the mirror of sketchToolGate over the
// same fact: while activeFeatureId names the open sketch no add may take the
// document, and the sketch's own OK or Cancel is the way out. Outside a sketch
// edit the adds come back; a non-sketch feature edit does not lock them,
// because that edit's open work still commits before the add.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { PART_COMMAND_SPECS } from '@/pages/commandEntries'
import { NEEDS_CLOSED_SKETCH } from '@/utils/sketchTool'
import { useEditorState } from '@/hooks/useEditorState'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { dispatchKey } from '@/hooks/commandRegistry'
import { initializeTools } from '@/tools'
import type { CommandName } from '@/utils/core/commandNames'
import { installPartRegistry, partContext, partRegistry } from './commandFixtures'

/** Every command that adds a part feature: the ids share the mutation's
 *  add_<kind> spelling, so a new add spec joins this set by its name. */
function addCommandIds(): CommandName[] {
  return PART_COMMAND_SPECS.map(spec => spec.id).filter(id => id.startsWith('add_'))
}

function fakeKey(key: string): KeyboardEvent {
  return {
    key,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    preventDefault: () => {},
  } as unknown as KeyboardEvent
}

let uninstall: (() => void) | null = null

beforeAll(() => { initializeTools() })

beforeEach(() => {
  useEditorState.setState({ activeFeatureId: null, editingFeatureId: null, modeStack: [] })
  useSketchEditorStore.getState().setActiveTool(null)
  useEditorModeStore.getState().setActiveEditor('part')
})

afterEach(() => {
  uninstall?.()
  uninstall = null
  useSketchEditorStore.getState().setActiveTool(null)
  useEditorState.setState({ activeFeatureId: null, editingFeatureId: null })
})

describe('part feature adds while a sketch is the open edit', () => {
  it('reports the one part-add lock for every add command', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    const registry = partRegistry(partContext())
    const ids = addCommandIds()
    expect(ids.length).toBeGreaterThanOrEqual(15)
    for (const id of ids) expect(registry.enabled(id), id).toBe(NEEDS_CLOSED_SKETCH)
  })

  it('refuses to run an add instead of committing the sketch', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    const addFeature = vi.fn()
    const registry = partRegistry(partContext({ addFeature }))
    for (const id of addCommandIds()) {
      const result = registry.execute(id)
      expect(result, id).toMatchObject({ ok: false, code: 'refused', message: NEEDS_CLOSED_SKETCH })
    }
    expect(addFeature).not.toHaveBeenCalled()
    // The sketch edit stays open: nothing reached a commit path.
    expect(useEditorState.getState().activeFeatureId).toBe('sk1')
  })

  it('does not add from the extrude key binding while the sketch is open', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    const addFeature = vi.fn()
    uninstall = installPartRegistry(partContext({ addFeature })).uninstall
    dispatchKey(fakeKey('e'))
    expect(addFeature).not.toHaveBeenCalled()
  })
})

describe('part feature adds outside a sketch edit', () => {
  it('enables every add command', () => {
    const registry = partRegistry(partContext())
    for (const id of addCommandIds()) expect(registry.enabled(id), id).toBe(true)
  })

  it('runs each add into its own feature kind', () => {
    const addFeature = vi.fn()
    const registry = partRegistry(partContext({ addFeature }))
    for (const id of addCommandIds()) {
      expect(registry.execute(id).ok, id).toBe(true)
      expect(addFeature.mock.calls.at(-1)?.[0], id).toBe(id.slice('add_'.length))
    }
  })

  it('leaves the adds enabled while a non-sketch feature edit is open', () => {
    // The extrude form owns the document too, but the lock is the sketch edit
    // alone: the page's add path still commits that form before the add.
    useEditorState.setState({ editingFeatureId: 'ex1', activeFeatureId: null })
    const registry = partRegistry(partContext())
    for (const id of addCommandIds()) expect(registry.enabled(id), id).toBe(true)
  })
})
