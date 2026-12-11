// The sketch tools are only offered while a sketch is the open edit. The
// command table and the toolbar read the same verdict, so a key binding, the
// MCP command list and a greyed button cannot disagree. The exceptions are the
// shared modes that also work outside a sketch (select, drag) and the commands
// that do not belong to the sketch editor at all.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { PART_COMMAND_SPECS } from '@/pages/commandEntries'
import { NEEDS_OPEN_SKETCH } from '@/utils/sketchTool'
import { useEditorState } from '@/hooks/useEditorState'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { dispatchKey } from '@/hooks/commandRegistry'
import { initializeTools } from '@/tools'
import type { CommandName } from '@/utils/core/commandNames'
import { partContext, partRegistry, installPartRegistry, minimalPartParams } from './commandFixtures'

// The two tool ids that are shared select/drag modes rather than sketch-only.
const SHARED_TOOL_COMMANDS = new Set(['set_tool_select', 'set_tool_drag'])

// Sketch commands whose enabled predicate already composes a selection or
// gesture condition on top of the sketch gate. Inside a sketch they may still
// refuse for their own reason; outside one they must report the sketch lock.
const COMPOSED_SKETCH_COMMANDS: readonly CommandName[] = [
  'freeze_projection',
  'toggle_construction',
  'finish_draw',
  'mirror_entities',
  'fillet_corners',
  'pattern_entities',
  'apply_offset',
]

/** Every command that needs an open sketch: the entity and compound tools, the
 *  constraint actions and the selection actions. A new set_tool_* or apply_*
 *  spec joins this by its prefix, so it must be gated before this test passes. */
function sketchCommandIds(): CommandName[] {
  const ids: CommandName[] = PART_COMMAND_SPECS.map(spec => spec.id)
  return [...new Set<CommandName>([
    ...ids.filter(id => id.startsWith('set_tool_') && !SHARED_TOOL_COMMANDS.has(id)),
    ...ids.filter(id => id.startsWith('apply_')),
    ...COMPOSED_SKETCH_COMMANDS,
  ])]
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
  useEditorState.setState({ activeFeatureId: null, modeStack: [] })
  useSketchEditorStore.getState().setActiveTool(null)
  useEditorModeStore.getState().setActiveEditor('part')
})

afterEach(() => {
  uninstall?.()
  uninstall = null
  useSketchEditorStore.getState().setActiveTool(null)
  useEditorState.setState({ activeFeatureId: null })
})

describe('sketch command availability', () => {
  it('reports the one sketch lock for the whole sketch command set', () => {
    const registry = partRegistry(partContext())
    for (const id of sketchCommandIds()) {
      expect(registry.enabled(id), id).toBe(NEEDS_OPEN_SKETCH)
    }
  })

  it('lifts the sketch lock when a sketch is the open edit', () => {
    useEditorState.setState({ activeFeatureId: 'Sketch1' })
    const registry = partRegistry(partContext())
    for (const id of sketchCommandIds()) {
      const verdict = registry.enabled(id)
      if (COMPOSED_SKETCH_COMMANDS.includes(id)) {
        expect(verdict, id).not.toBe(NEEDS_OPEN_SKETCH)
      } else {
        expect(verdict, id).toBe(true)
      }
    }
  })

  it('keeps the shared select and drag modes available outside a sketch', () => {
    const registry = partRegistry(partContext())
    for (const id of SHARED_TOOL_COMMANDS) {
      expect(registry.enabled(id as CommandName), id).toBe(true)
    }
  })

  it('refuses to run a sketch tool instead of arming it outside a sketch', () => {
    const registry = partRegistry(partContext())
    for (const id of sketchCommandIds()) {
      const result = registry.execute(id, minimalPartParams(id))
      expect(result, id).toMatchObject({ ok: false, code: 'refused', message: NEEDS_OPEN_SKETCH })
    }
    expect(useSketchEditorStore.getState().activeTool).toBeNull()
  })

  it('does not arm a sketch tool from its key binding outside a sketch', () => {
    uninstall = installPartRegistry(partContext()).uninstall
    dispatchKey(fakeKey('l'))
    dispatchKey(fakeKey('d'))
    dispatchKey(fakeKey('x'))
    expect(useSketchEditorStore.getState().activeTool).toBeNull()
  })
})

describe('closing the sketch disarms its tool', () => {
  it('leaves no tool armed when the open sketch is closed', () => {
    useEditorState.setState({ activeFeatureId: 'Sketch1' })
    useSketchEditorStore.getState().setActiveTool('line')
    expect(useSketchEditorStore.getState().activeTool).toBe('line')

    useSketchEditorStore.getState().setActiveFeatureId(null)

    expect(useSketchEditorStore.getState().activeTool).toBeNull()
    expect(useSketchEditorStore.getState().modeStack).toEqual([])
  })
})
