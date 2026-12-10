// A touch or pen hold on the part viewport is the pane's right click: a
// stationary release opens the context menu at the finger, with the pick under
// it, while a finger that travels and a two-finger gesture open nothing.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import { useEffect } from 'react'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { DEFAULT_SECTION_STATE, useSectionStore } from '@/stores/sectionStore'
import Viewport from '@/components/Viewport'
import { useEditorState } from '@/hooks/useEditorState'
import { installPointerEventStub } from '@/testing/pointerEventStub'
import { IdPipeline, SKETCH_ENTITY_LAYER_NAME } from '@/picking'
import { setLivePipeline } from '@/picking/IdPipelineContext'

// A canvas-and-renderer pair the dispatcher can attach to. jsdom has no WebGL,
// so the canvas and the readback are plain objects; the test dispatches the
// click itself, which is the one event the wiring under test listens for.
const { fakeGl, fakeCanvas } = vi.hoisted(() => {
  const byType = new Map<string, Set<(e: Event) => void>>()
  const canvas = {
    width: 800,
    height: 600,
    getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 600, width: 800, height: 600, toJSON() { return {} } }),
    addEventListener: (type: string, fn: (e: Event) => void) => {
      const set = byType.get(type) ?? new Set()
      set.add(fn)
      byType.set(type, set)
    },
    removeEventListener: (type: string, fn: (e: Event) => void) => { byType.get(type)?.delete(fn) },
    dispatchEvent: (event: Event) => {
      byType.get(event.type)?.forEach(fn => fn(event))
      return true
    },
  }
  return { fakeGl: { domElement: canvas, toneMappingExposure: 1 }, fakeCanvas: canvas }
})

vi.mock('@/components/Viewport/useRubberBandSelect', () => ({
  useRubberBandSelect: () => ({
    state: { dragging: false, rect: null, isDraggingRef: { current: false } },
    onPointerDown: () => true,
    onPointerMove: () => false,
    onPointerUp: () => {},
    onPointerCancel: () => {},
  }),
}))

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children: React.ReactNode; onCreated?: (s: unknown) => void }) => {
    useEffect(() => { onCreated?.({ gl: fakeGl, scene: { traverse: () => {} } }) }, [onCreated])
    return <div data-testid="canvas">{children}</div>
  },
  useFrame: () => {},
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = { camera: {}, gl: fakeGl, scene: {}, invalidate: () => {}, size: { width: 0, height: 0 } }
    return selector ? selector(state) : state
  },
}))

vi.mock('@react-three/drei', () => ({
  OrthographicCamera: () => null,
  Line: () => null,
  Text: () => null,
  Environment: () => null,
}))

vi.mock('@/components/Geometry3D', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Geometry3D/Part3D', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Geometry3D/PreviewEdgeOverlay', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('@/components/dialogs/ContextMenuDialog', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/OriginMarker', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/ReferencePlane', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/SceneController', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1.0, ENV_MAP_INTENSITY: 1.0, __esModule: true }))
vi.mock('@/components/Viewport/UserDefinedPlane', () => ({ default: () => null, __esModule: true }))

installPointerEventStub('')

let pipeline: IdPipeline | null = null

const htmlProto = HTMLElement.prototype as unknown as Record<string, (pointerId: number) => unknown>
htmlProto.setPointerCapture = () => {}
htmlProto.releasePointerCapture = () => {}
htmlProto.hasPointerCapture = () => false

function press(el: Element, init: PointerEventInit = {}) {
  fireEvent.pointerDown(el, {
    bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'touch', ...init,
  })
}

function hold(ms = 350) {
  act(() => { vi.advanceTimersByTime(ms) })
}

function mount() {
  const onRightClick = vi.fn()
  const view = render(<Viewport onRightClick={onRightClick} />)
  return { onRightClick, el: view.container.firstChild as Element }
}

// A clean store for every case, the same fixtures the neighbouring Viewport
// tests use.
beforeEach(() => {
  usePartEditorStore.setState({
    features: [],
    parts: {},
    pickParts: {},
    visibleFeatures: new Set(),
    visibleParts: new Set(),
    solveResults: {},
    otherSketches: {},
    doc: null,
  })
  useEditorState.setState({
    ghostMode: false,
    rollbackPosition: null,
    partColors: {},
    partStyle: {},
    activeSketchFeatureId: null,
  })
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
  useSketchEditorStore.setState({
    activeTool: null,
    normalSelection: new Set(),
    hoveredSelectionId: null,
    hoveredPickKey: null,
  })
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  setLivePipeline(null)
  pipeline?.dispose()
  pipeline = null
})

describe('Viewport touch long press', () => {
  it('opens the context menu at the release of a hold', () => {
    const { onRightClick, el } = mount()

    press(el, { clientX: 12, clientY: 34 })
    hold()
    fireEvent.pointerUp(window, { clientX: 14, clientY: 36, pointerId: 1 })

    expect(onRightClick).toHaveBeenCalledTimes(1)
    expect(onRightClick).toHaveBeenCalledWith([14, 36])
  })

  it('opens nothing when the finger travels', () => {
    const { onRightClick, el } = mount()

    press(el, { clientX: 12, clientY: 34 })
    fireEvent.pointerMove(window, { clientX: 60, clientY: 34, pointerId: 1 })
    hold()
    fireEvent.pointerUp(window, { clientX: 60, clientY: 34, pointerId: 1 })

    expect(onRightClick).not.toHaveBeenCalled()
  })

  it('opens nothing for a two-finger gesture', () => {
    const { onRightClick, el } = mount()

    press(el, { clientX: 12, clientY: 34 })
    hold()
    fireEvent.pointerDown(window, {
      pointerType: 'touch', pointerId: 2, isPrimary: false, button: 0, clientX: 80, clientY: 90,
    })
    fireEvent.pointerMove(window, { clientX: 60, clientY: 34, pointerId: 1 })
    fireEvent.pointerUp(window, { clientX: 60, clientY: 34, pointerId: 1 })

    expect(onRightClick).not.toHaveBeenCalled()
  })

  it('leaves a short tap as it was', () => {
    const { onRightClick, el } = mount()

    press(el, { clientX: 12, clientY: 34 })
    fireEvent.pointerUp(el, { clientX: 12, clientY: 34, pointerId: 1 })

    expect(onRightClick).not.toHaveBeenCalled()
  })

  it('swallows the platform context menu during the hold', () => {
    const { onRightClick, el } = mount()

    press(el, { clientX: 12, clientY: 34 })
    hold()
    expect(fireEvent.contextMenu(el)).toBe(false)
    fireEvent.pointerUp(window, { clientX: 12, clientY: 34, pointerId: 1 })

    expect(onRightClick).toHaveBeenCalledTimes(1)
  })

  it('cancels an armed section pick instead of opening the menu', () => {
    // The hold swallows the platform contextmenu, which used to be the event
    // that cancelled the pick, so the shared entry must cancel it itself.
    act(() => { useSectionStore.setState({ picking: true }) })
    const { onRightClick, el } = mount()

    press(el, { clientX: 12, clientY: 34 })
    hold()
    act(() => { fireEvent.pointerUp(window, { clientX: 12, clientY: 34, pointerId: 1 }) })

    expect(useSectionStore.getState().picking).toBe(false)
    expect(onRightClick).not.toHaveBeenCalled()
  })

  it('opens nothing for a hold on the HUD controls', () => {
    const { onRightClick, el } = mount()
    const hud = el.querySelector('.viewport-hud')
    expect(hud).not.toBeNull()

    press(hud!, { clientX: 12, clientY: 34 })
    hold()
    fireEvent.pointerUp(window, { clientX: 12, clientY: 34, pointerId: 1 })

    expect(onRightClick).not.toHaveBeenCalled()
  })

  it('keeps the selection through the click a hold release dispatches', () => {
    // The whole wiring under test: the hold's suppression reaches the id-buffer
    // click listener through the dispatcher, so the release click neither
    // toggles the pick the menu named nor reads as an empty-space deselect.
    pipeline = new IdPipeline({ width: 800, height: 600 })
    pipeline.isDirty = () => false
    pipeline.resolveSync = () => ({
      id: 4, layer: SKETCH_ENTITY_LAYER_NAME, entityKey: 'entity:S1:L1', distancePx: 0,
    })
    setLivePipeline(pipeline)
    useSketchEditorStore.setState({ normalSelection: new Set(['entity:S0:keep']) })

    const { onRightClick, el } = mount()
    press(el, { clientX: 100, clientY: 120 })
    hold()
    fireEvent.pointerUp(window, { clientX: 100, clientY: 120, pointerId: 1 })
    expect(onRightClick).toHaveBeenCalledTimes(1)

    act(() => {
      fakeCanvas.dispatchEvent(new MouseEvent('click', { button: 0, clientX: 100, clientY: 120 }))
    })

    expect(useSketchEditorStore.getState().normalSelection).toEqual(new Set(['entity:S0:keep']))
  })
})
