// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { act } from '@testing-library/react'
import { renderHookStrict } from '@/testing/renderHookStrict'
import { usePartDoc } from '@/hooks/usePartDoc'
import {
  docRef, makeSketchDoc, resetHarness, sketchEntitiesOf,
} from './usePartDoc.undoHarness'
import { useEditorState } from '@/hooks/useEditorState'
import { useSketchEditorStore, setSketchCallback } from '@/stores/sketchEditorStore'
import { initializeTools } from '@/tools'
import { toolRegistry } from '@/registry/toolRegistry'
import type { DrawingToolContext } from '@/tools/DrawingTool'
import { partContext, partRegistry } from '@/pages/__tests__/commandFixtures'
import { getSketchState } from '@/pages/commandEntries'

vi.mock('@/hooks/useDocumentState', async () => {
  const { documentStateMock } = await import('./usePartDoc.undoHarness')
  return documentStateMock()
})

vi.mock('@/hooks/useSolver', async () => {
  const { solverMock } = await import('./usePartDoc.undoHarness')
  return solverMock()
})

type DocResult = ReturnType<typeof usePartDoc>
type DocResultRef = { current: DocResult }

function drawingContext(result: DocResultRef): DrawingToolContext {
  const state = useSketchEditorStore.getState()
  return {
    normalSelection: state.normalSelection,
    hoveredSelectionId: null,
    hoveredSourceKind: null,
    hoveredFaceEdges: null,
    isPointerDown: false,
    activeFeatureId: state.activeFeatureId,
    hoveredVertexId: null,
    hoveredVertexPosition: null,
    hoveredSnapKind: null,
    onMutation: result.current.handleMutation,
    onMutationBatch: result.current.commitMutationGroup,
    pushMode: () => {},
    popMode: () => {},
    drawPoints: state.drawPoints,
    drawSnapRefs: state.drawSnapRefs,
    setDrawHover: pt => useSketchEditorStore.getState().setDrawHover(pt),
    setDrawPoints: pts => useSketchEditorStore.getState().setDrawPoints(pts),
    clearDraw: () => useSketchEditorStore.getState().clearDraw(),
    setActiveTool: tool => useSketchEditorStore.getState().setActiveTool(tool),
    setDrawSnap: refs => useSketchEditorStore.getState().setDrawSnap(refs),
    alignmentSnapPoint: null,
    alignmentSnapKind: null,
    ngonSides: 6,
    drawConstruction: state.drawConstruction,
  }
}

function clickLine(result: DocResultRef, at: [number, number]): void {
  const tool = toolRegistry.get('line')
  if (!tool?.handlers.onPointerDown) throw new Error('line tool is not registered')
  act(() => {
    tool.handlers.onPointerDown!({} as PointerEvent, at, drawingContext(result))
  })
}

function setupSketch() {
  docRef.current = makeSketchDoc()
  const rendered = renderHookStrict(() => usePartDoc('u', { solveOnLoad: false }))
  act(() => {
    setSketchCallback('onMutation', rendered.result.current.handleMutation)
    setSketchCallback('onMutationBatch', rendered.result.current.commitMutationGroup)
    const store = useSketchEditorStore.getState()
    store.setActiveFeatureId('sk1')
    store.setActiveTool(null)
  })
  return rendered
}

function toggleConstruction(): void {
  const registry = partRegistry(partContext({ state: getSketchState }))
  act(() => { registry.execute('toggle_construction') })
}

function entities() {
  return sketchEntitiesOf() as Array<{ id: string; kind: string; construction?: boolean }>
}

beforeAll(() => { initializeTools() })

beforeEach(() => {
  resetHarness()
  useEditorState.setState({
    activeFeatureId: null,
    activeTool: null,
    modeStack: [],
    drawConstruction: false,
    normalSelection: new Set(),
    drawPoints: [],
    drawSnapRefs: [],
  })
})

describe('draw construction mode through the drawing tool and undo stack', () => {
  it('draws a construction line as one undo entry after Q', () => {
    const { result } = setupSketch()
    act(() => { useSketchEditorStore.getState().setActiveTool('line') })
    toggleConstruction()
    expect(useSketchEditorStore.getState().drawConstruction).toBe(true)

    clickLine(result, [0, 0])
    clickLine(result, [10, 0])

    const rows = entities()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: 'line', construction: true })
    expect(result.current.undoStack).toHaveLength(1)

    act(() => { result.current.handleUndo() })
    expect(entities()).toHaveLength(0)
    expect(useSketchEditorStore.getState().drawConstruction).toBe(true)
  })

  it('mixes a normal and a construction segment when Q lands mid-polyline', () => {
    const { result } = setupSketch()
    act(() => { useSketchEditorStore.getState().setActiveTool('line') })

    clickLine(result, [0, 0])
    clickLine(result, [10, 0])
    expect(entities()).toHaveLength(1)
    expect(entities()[0].construction).toBeUndefined()

    toggleConstruction()
    clickLine(result, [10, 10])

    const rows = entities()
    expect(rows).toHaveLength(2)
    expect(rows[0].construction).toBeUndefined()
    expect(rows[1]).toMatchObject({ kind: 'line', construction: true })
  })
})
