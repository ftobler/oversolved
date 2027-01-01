import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import type * as THREE from 'three'
import type { Sketch } from '@/types/cad'
import { IdPipeline, SKETCH_VERTEX_LAYER_NAME } from '@/picking'
import { setLivePipeline } from '@/picking/IdPipelineContext'
import { IdImage } from '@/picking/__tests__/pickCanvasHarness'
import { useIdBufferPointerDispatch } from '@/components/Viewport/idDispatch/useIdBufferPointerDispatch'
import { PART_EDITOR_CONSUMED_LAYERS } from '@/components/Viewport/idDispatch/useIdBufferPointerDispatch'
import { flushHoverFrame } from './idBufferDispatchHarness'
import { initializeTools } from '@/tools'
import { setSketchCallback, useSketchEditorStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { installPointerEventStub } from '@/testing/pointerEventStub'

installPointerEventStub('mouse')

const FEATURE = 'S1'
const ANCHOR = `vertex:${FEATURE}:L1:end`
const ALIAS = `vertex:${FEATURE}:L2:start`
const OTHER = `vertex:${FEATURE}:L3:start`
const SIZE = 200
const PIXEL = { clientX: 100, clientY: 100 }
const OTHER_PIXEL = { clientX: 150, clientY: 100 }

const sketch = {
  L1: { start: [0, 0], end: [5, 0] },
  L2: { start: [5, 0], end: [5, 5] },
  L3: { start: [10, 10], end: [10, 15] },
} as unknown as Sketch

let pipeline: IdPipeline
let canvas: HTMLCanvasElement
let image: IdImage
let glRef: { current: THREE.WebGLRenderer }

function setup(painted: string = ALIAS): void {
  canvas = document.createElement('canvas')
  canvas.width = SIZE
  canvas.height = SIZE
  canvas.getBoundingClientRect = () => ({
    x: 0, y: 0, top: 0, left: 0, right: SIZE, bottom: SIZE, width: SIZE, height: SIZE,
    toJSON: () => ({}),
  })
  image = new IdImage(SIZE, SIZE)
  pipeline = new IdPipeline({ width: SIZE, height: SIZE })
  pipeline.sketchVertexLayer.registerPart({
    partKey: FEATURE,
    vertices: [[5, 0, 0], [5, 0, 0], [10, 10, 0]],
    vertexQueries: [ANCHOR, ALIAS, OTHER],
  })
  const idFor = (key: string) => pipeline.registry.lookupKey(SKETCH_VERTEX_LAYER_NAME, key)!
  image.mark(100, 100, idFor(painted))
  image.mark(150, 100, idFor(OTHER))
  pipeline.target.markClean()
  glRef = { current: { ...image.renderer(), domElement: canvas } as unknown as THREE.WebGLRenderer }
  setLivePipeline(pipeline)
  setSketchCallback('getSketch', () => sketch)
  useEditorState.setState({
    activeTool: null,
    activeFeatureId: FEATURE,
    normalSelection: new Set(),
    selectedPicks: new Map(),
    hoveredSelectionId: null,
    hoveredVertexId: null,
    hoveredVertexPosition: null,
    hoveredSnapKind: null,
    drag: null,
    dragPending: null,
    dragStartClient: null,
    isPointerDown: false,
    editingFeatureId: null,
    activeSketchFeatureId: null,
  })
}

function mount() {
  return renderHook(() => useIdBufferPointerDispatch({
    glRef,
    consumedLayers: PART_EDITOR_CONSUMED_LAYERS,
  }))
}

beforeEach(() => {
  initializeTools()
  setSketchCallback('getSketch', null)
  setSketchCallback('getDoc', null)
  setSketchCallback('onMutation', null)
})

afterEach(() => {
  setLivePipeline(null)
  pipeline?.dispose()
  setSketchCallback('getSketch', null)
})

describe('sketch point group dispatch', () => {
  it.each([ANCHOR, ALIAS])('click on a shared corner selects the anchor whichever member painted (%s)', (painted) => {
    setup(painted)
    mount()
    act(() => {
      canvas.dispatchEvent(new MouseEvent('click', { button: 0, ...PIXEL }))
    })
    const s = useSketchEditorStore.getState()
    expect([...s.normalSelection]).toEqual([ANCHOR])
  })

  it('clicking the corner again removes the group even when selection holds an alias', () => {
    setup(ANCHOR)
    useEditorState.setState({ normalSelection: new Set([ALIAS]) })
    mount()
    act(() => {
      canvas.dispatchEvent(new MouseEvent('click', { button: 0, ...PIXEL }))
    })
    expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
  })

  it('hover on a shared corner writes the canonical anchor id', async () => {
    setup(ALIAS)
    mount()
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', PIXEL))
      await Promise.resolve()
    })
    await flushHoverFrame()
    expect(useSketchEditorStore.getState().hoveredVertexId).toBe(ANCHOR)
  })

  it('pointer-down on a shared corner arms a drag with the whole point group', () => {
    setup(ALIAS)
    mount()
    act(() => {
      canvas.dispatchEvent(new MouseEvent('pointerdown', { button: 0, ...PIXEL }))
    })
    const s = useSketchEditorStore.getState()
    expect(s.dragPending).not.toBeNull()
    expect(s.dragPending).toMatchObject({
      type: 'vertex',
      vertexId: ANCHOR,
      entityId: 'L1',
      vertexKey: 'end',
      pointMembers: [
        { entityId: 'L1', vertexKey: 'end' },
        { entityId: 'L2', vertexKey: 'start' },
      ],
    })
  })

  it('two clicks pick two operands and the authored constraint names the group anchor', () => {
    setup(ALIAS)
    const onMutation = vi.fn().mockReturnValue({ ok: true })
    setSketchCallback('onMutation', onMutation)
    mount()
    act(() => {
      canvas.dispatchEvent(new MouseEvent('click', { button: 0, ...PIXEL }))
      canvas.dispatchEvent(new MouseEvent('click', { button: 0, ...OTHER_PIXEL }))
    })
    const s = useSketchEditorStore.getState()
    expect(s.normalSelection.size).toBe(2)
    expect(s.normalSelection.has(ANCHOR)).toBe(true)
    expect(s.normalSelection.has(ALIAS)).toBe(false)
    act(() => { s.applyConstraint('coincident') })
    expect(onMutation).toHaveBeenCalled()
    const mutation = onMutation.mock.calls.at(-1)![0]
    expect(mutation).toMatchObject({ type: 'add_constraint', kind: 'coincident' })
    expect(mutation.targets).toEqual([ANCHOR, OTHER])
  })
})
