// A finger leaves no hover behind, so a touch hold has to resolve the pick under
// the finger at the release point and publish it the way a mouse move would.
// This is what lets the hold's menu name the same face, edge or entity the
// mouse's right-click would have been hovering. The click that follows the hold
// is consumed here too: it must neither toggle that pick nor read as empty
// space.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import {
  useIdBufferPointerDispatch,
  wasLastClickConsumedByIdDispatch,
} from '../useIdBufferPointerDispatch'
import { IdPipeline, SKETCH_ENTITY_LAYER_NAME } from '@/picking'
import { setLivePipeline } from '@/picking/IdPipelineContext'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { StubRenderer, makeCanvas } from './pickCanvasFixture'

describe('useIdBufferPointerDispatch long press pick', () => {
  let canvas: HTMLCanvasElement
  let pipeline: IdPipeline
  let glRef: { current: unknown }
  let hoverAt: { current: ((clientX: number, clientY: number) => void) | null }
  let suppressed: boolean

  const hit = { id: 4, layer: SKETCH_ENTITY_LAYER_NAME, entityKey: 'entity:S1:L1', distancePx: 0 }

  beforeEach(() => {
    canvas = makeCanvas()
    pipeline = new IdPipeline({ width: 800, height: 600 })
    pipeline.isDirty = () => false
    pipeline.resolveSync = () => hit
    setLivePipeline(pipeline)
    glRef = { current: new StubRenderer(canvas) }
    hoverAt = { current: null }
    suppressed = false
    useSketchEditorStore.setState({
      activeTool: null,
      normalSelection: new Set(),
      hoveredSelectionId: null,
      hoveredPickKey: null,
    })
  })

  afterEach(() => {
    setLivePipeline(null)
    pipeline.dispose()
  })

  function renderDispatcher() {
    return renderHook(() => useIdBufferPointerDispatch({
      glRef: glRef as { current: import('three').WebGLRenderer | null },
      consumedLayers: new Set([SKETCH_ENTITY_LAYER_NAME]),
      hoverAtRef: hoverAt,
      suppressClick: () => {
        if (!suppressed) return false
        suppressed = false
        return true
      },
    }))
  }

  it('publishes the pick under the finger as the hover the menu opens from', () => {
    renderDispatcher()
    expect(hoverAt.current).toBeTypeOf('function')

    act(() => { hoverAt.current?.(100, 120) })

    const store = useSketchEditorStore.getState()
    expect(store.hoveredSelectionId).toBe('entity:S1:L1')
  })

  it('drops the hover again for an empty pixel', () => {
    renderDispatcher()
    act(() => { hoverAt.current?.(100, 120) })
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('entity:S1:L1')

    pipeline.resolveSync = () => null
    act(() => { hoverAt.current?.(240, 260) })

    expect(useSketchEditorStore.getState().hoveredSelectionId).toBeNull()
  })

  it('consumes the click a hold release dispatches, and only that one', () => {
    renderDispatcher()
    suppressed = true

    act(() => { canvas.dispatchEvent(new MouseEvent('click', { button: 0, clientX: 100, clientY: 120 })) })
    expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
    expect(wasLastClickConsumedByIdDispatch()).toBe(true)

    // The answer is consumed: the next click is an ordinary one again.
    act(() => { canvas.dispatchEvent(new MouseEvent('click', { button: 0, clientX: 100, clientY: 120 })) })
    expect(useSketchEditorStore.getState().normalSelection.has('entity:S1:L1')).toBe(true)
  })

  it('clears the resolver on unmount', () => {
    const { unmount } = renderDispatcher()
    expect(hoverAt.current).not.toBeNull()
    unmount()
    expect(hoverAt.current).toBeNull()
  })
})
