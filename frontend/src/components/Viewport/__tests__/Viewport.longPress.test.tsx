// A touch or pen hold on the part viewport is the pane's right click: a
// stationary release opens the context menu at the finger, with the pick under
// it, while a finger that travels and a two-finger gesture open nothing.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { DEFAULT_SECTION_STATE, useSectionStore } from '@/stores/sectionStore'
import Viewport from '@/components/Viewport'
import { useEditorState } from '@/hooks/useEditorState'
import { installPointerEventStub } from '@/testing/pointerEventStub'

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
  Canvas: ({ children }: { children: React.ReactNode }) => <div data-testid="canvas">{children}</div>,
  useFrame: () => {},
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = { camera: {}, gl: { domElement: document.createElement('canvas') }, scene: {}, invalidate: () => {}, size: { width: 0, height: 0 } }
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

  it('leaves the pane menu to an armed section pick, which owns the gesture', () => {
    useSectionStore.setState({ enabled: true, picking: true })
    const { onRightClick, el } = mount()

    press(el, { clientX: 12, clientY: 34 })
    hold()
    fireEvent.pointerUp(window, { clientX: 12, clientY: 34, pointerId: 1 })

    expect(onRightClick).not.toHaveBeenCalled()
  })
})
