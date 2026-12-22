// The armed section chip is an ordinary pick field, except that hover and click
// see the face and plane layers only: even under a drawing tool (whose hover
// filter excludes them), and never beaten by an edge a few pixels from the face.
// The chip's own rules (refusal, re-click, pickKey) are SectionPartPick.test.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useIdBufferPointerDispatch } from '../useIdBufferPointerDispatch'
import { newIdBufferDispatchFixture, disposeIdBufferDispatchFixture, flushHoverFrame } from './idBufferDispatchHarness'
import { EDGE_LAYER_NAME, FACE_LAYER_NAME, PLANE_LAYER_NAME } from '@/picking'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { SECTION_HANDLE_FEATURE_ID } from '@/viewport/sectionHandle'

const FACE_HIT = {
  id: 7, layer: FACE_LAYER_NAME, entityKey: '?04;face', pickKey: 'body#face#0', distancePx: 0,
}
const PLANE_HIT = {
  id: 9, layer: PLANE_LAYER_NAME, entityKey: '@Plane1', pickKey: '@Plane1', distancePx: 0,
}
const SECTION_FIELD = { featureId: SECTION_HANDLE_FEATURE_ID, field: 'plane' }

describe('section pick dispatch', () => {
  let canvas: HTMLCanvasElement
  let pipeline: ReturnType<typeof newIdBufferDispatchFixture>['pipeline']
  let glRef: { current: unknown }

  beforeEach(() => {
    ({ canvas, pipeline, glRef } = newIdBufferDispatchFixture())
    useSketchEditorStore.setState({
      hoveredSelectionId: null,
      hoveredPickKey: null,
      normalSelection: new Set(),
      chipOwnedSelection: new Set(),
      selectedPicks: new Map(),
      activePickField: SECTION_FIELD,
    })
    pipeline.resolveSync = vi.fn().mockReturnValue(FACE_HIT)
    pipeline.target.markClean()
  })

  afterEach(() => {
    useSketchEditorStore.setState({ activePickField: null })
    disposeIdBufferDispatchFixture(pipeline)
  })

  const mount = () => renderHook(() => useIdBufferPointerDispatch({
    glRef: glRef as { current: import('three').WebGLRenderer | null },
    consumedLayers: new Set([FACE_LAYER_NAME, EDGE_LAYER_NAME, PLANE_LAYER_NAME]),
  }))
  const click = async (x = 100) => {
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('click', { button: 0, clientX: x, clientY: 100 }))
    })
  }
  const clickLayers = () => {
    const resolve = pipeline.resolveSync as unknown as ReturnType<typeof vi.fn>
    return [...(resolve.mock.calls.at(-1)![2] as { allowedLayers: ReadonlySet<string> }).allowedLayers].sort()
  }

  it('selects the clicked face with its primitive, from the face and plane layers only', async () => {
    mount()
    await click(103)

    expect(clickLayers()).toEqual([FACE_LAYER_NAME, PLANE_LAYER_NAME].sort())
    // The shared path takes it from here: the field reads the selection and the
    // exact primitive the click landed on.
    const state = useSketchEditorStore.getState()
    expect([...state.normalSelection]).toEqual(['?04;face'])
    expect([...state.selectedPicks.get('?04;face')!]).toEqual(['body#face#0'])
  })

  it('keeps the wider set for any other armed field', async () => {
    useSketchEditorStore.setState({ activePickField: { featureId: 'ex1', field: 'faces' } })
    mount()
    await click()
    expect(clickLayers()).toContain(EDGE_LAYER_NAME)
  })

  it('narrows as soon as the chip arms and widens when it disarms', async () => {
    useSketchEditorStore.setState({ activePickField: null })
    mount()
    await click()
    expect(clickLayers()).toContain(EDGE_LAYER_NAME)

    pipeline.resolveAsync = vi.fn().mockResolvedValue({ ...FACE_HIT, layer: EDGE_LAYER_NAME, entityKey: '?edge' })
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('?edge')

    act(() => { useSketchEditorStore.setState({ activePickField: SECTION_FIELD }) })
    // An edge lit before arming is a promise the pick would refuse.
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBeNull()
    await click(110)
    expect(clickLayers()).not.toContain(EDGE_LAYER_NAME)

    act(() => { useSketchEditorStore.setState({ activePickField: null }) })
    await click(120)
    expect(clickLayers()).toContain(EDGE_LAYER_NAME)
  })

  it('filters hover to faces and planes while the chip is armed', async () => {
    pipeline.resolveAsync = vi.fn().mockResolvedValue(PLANE_HIT)
    mount()

    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { clientX: 50, clientY: 50 }))
      await Promise.resolve()
    })
    await flushHoverFrame()

    const resolve = pipeline.resolveAsync as unknown as ReturnType<typeof vi.fn>
    const opts = resolve.mock.calls[0][2] as { allowedLayers: ReadonlySet<string> }
    expect([...opts.allowedLayers].sort()).toEqual([FACE_LAYER_NAME, PLANE_LAYER_NAME].sort())
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('@Plane1')
  })
})
