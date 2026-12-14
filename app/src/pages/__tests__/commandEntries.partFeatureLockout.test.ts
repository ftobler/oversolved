// A sketch is the open edit: every part-level feature add and the Sheet tab's
// flat view are refused by the one part-edit gate, so a key binding, a script
// and a greyed Feature or Sheet button cannot disagree. The gate is the mirror
// of sketchToolGate over the same fact: while activeFeatureId names the open
// sketch no part-level tool may take the document, and the sketch's own OK or
// Cancel is the way out. Outside a sketch edit the tools come back; a
// non-sketch feature edit does not lock them, because that edit's open work
// still commits before the add.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { PART_COMMAND_SPECS } from '@/pages/commandEntries'
import { NEEDS_CLOSED_SKETCH } from '@/utils/sketchTool'
import { useEditorState } from '@/hooks/useEditorState'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { dispatchKeyOutcome } from '@/hooks/commandRegistry'
import { initializeTools } from '@/tools'
import type { CommandName } from '@/utils/core/commandNames'
import { installPartRegistry, partContext, partRegistry } from './commandFixtures'

/** Every command that adds a part feature: the ids share the mutation's
 *  add_<kind> spelling, so a new add spec joins this set by its name. */
function addCommandIds(): CommandName[] {
  return PART_COMMAND_SPECS.map(spec => spec.id).filter(id => id.startsWith('add_'))
}

/** The Sheet tab's flat view writes the persisted sheet view, so a sketch edit
 *  locks it with the adds. */
const SHEET_VIEW_COMMAND: CommandName = 'toggle_sheet_view'

function lockedCommandIds(): CommandName[] {
  return [...addCommandIds(), SHEET_VIEW_COMMAND]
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
  it('reports the one part-add lock for every add command and flat view', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    const registry = partRegistry(partContext())
    const ids = lockedCommandIds()
    expect(addCommandIds().length).toBeGreaterThanOrEqual(15)
    for (const id of ids) expect(registry.enabled(id), id).toBe(NEEDS_CLOSED_SKETCH)
  })

  it('refuses to run an add instead of committing the sketch', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    const addFeature = vi.fn()
    const toggleSheetView = vi.fn()
    const registry = partRegistry(partContext({ addFeature, toggleSheetView }))
    for (const id of lockedCommandIds()) {
      const result = registry.execute(id)
      expect(result, id).toMatchObject({ ok: false, code: 'refused', message: NEEDS_CLOSED_SKETCH })
    }
    expect(addFeature).not.toHaveBeenCalled()
    expect(toggleSheetView).not.toHaveBeenCalled()
    // The sketch edit stays open: nothing reached a commit path.
    expect(useEditorState.getState().activeFeatureId).toBe('sk1')
  })

  it('keeps the sketch lock ahead of the sheet-body lock on flat view', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    for (const hasSheetMetal of [() => true, () => false]) {
      const registry = partRegistry(partContext({ hasSheetMetal }))
      expect(registry.enabled(SHEET_VIEW_COMMAND)).toBe(NEEDS_CLOSED_SKETCH)
    }
  })

  it('keeps E off the add path while the sketch is open', () => {
    // Inside a sketch the keymap routes E to the equal-length constraint, so
    // the key is consumed by that sketch command and never reaches add_extrude;
    // the add's own refusal is pinned at the registry level above.
    useEditorState.setState({ activeFeatureId: 'sk1' })
    const addFeature = vi.fn()
    uninstall = installPartRegistry(partContext({ addFeature })).uninstall
    const outcome = dispatchKeyOutcome(fakeKey('e'))
    expect(outcome.handled).toBe(true)
    expect(outcome.result).toEqual({ ok: true, createdIds: [] })
    expect(addFeature).not.toHaveBeenCalled()
    expect(useEditorState.getState().activeFeatureId).toBe('sk1')
  })
})

describe('part feature adds outside a sketch edit', () => {
  it('enables every add command and flat view', () => {
    const registry = partRegistry(partContext())
    for (const id of lockedCommandIds()) expect(registry.enabled(id), id).toBe(true)
  })

  it('runs each add into its own feature kind', () => {
    const addFeature = vi.fn()
    const registry = partRegistry(partContext({ addFeature }))
    for (const id of addCommandIds()) {
      expect(registry.execute(id).ok, id).toBe(true)
      expect(addFeature.mock.calls.at(-1)?.[0], id).toBe(id.slice('add_'.length))
    }
  })

  it('runs flat view through its page callback', () => {
    const toggleSheetView = vi.fn()
    const registry = partRegistry(partContext({ toggleSheetView }))
    expect(registry.execute(SHEET_VIEW_COMMAND)).toEqual({ ok: true, createdIds: [] })
    expect(toggleSheetView).toHaveBeenCalledOnce()
  })

  it('leaves the adds enabled while a non-sketch feature edit is open', () => {
    // The extrude form owns the document too, but the lock is the sketch edit
    // alone: the page's add path still commits that form before the add.
    useEditorState.setState({ editingFeatureId: 'ex1', activeFeatureId: null })
    const registry = partRegistry(partContext())
    for (const id of lockedCommandIds()) expect(registry.enabled(id), id).toBe(true)
  })
})
