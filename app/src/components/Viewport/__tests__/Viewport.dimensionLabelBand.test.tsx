/**
 * Regression: dragging a dimension label sometimes opened the box select.
 *
 * The dispatcher armed the label drag from its synchronous resolve of the
 * press, while the pane armed the band from the asynchronous hover state. Right
 * after a label drop the hover is empty (the label's pick targets are off while
 * it is dragged, so its hover went out) and the pointer sits still, so the next
 * press on the label armed both and the first move opened a box. The pane now
 * reads the dispatcher's record of the same press (idDispatch/pressHit).
 *
 * The id-buffer canvas sits inside the pane here, as in the app, so a native
 * pointerdown on it reaches the dispatcher's canvas listener first and then
 * bubbles to the pane's React handler.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, fireEvent, act } from '@testing-library/react'
import Viewport from '@/components/Viewport'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { clearStaleBandClickConsumed } from '@/components/Viewport/idDispatch/bandClickGuard'
import { registerDimCallbacks, resetDimCallbacksForTest } from '@/components/Viewport/idDispatch/dimensionLabelCallbacks'
import { registerDimensionLabelElement, resetDimensionLabelDomBoxesForTest } from '@/picking/dimensionLabelDom'
import { getLivePipeline } from '@/picking/IdPipelineContext'
import { installPointerEventStub } from '@/testing/pointerEventStub'

// Records the order in which the dispatcher notes a press and the pane reads
// it, passing both calls through to the real module.
const order = vi.hoisted(() => [] as string[])
vi.mock('@/components/Viewport/idDispatch/pressHit', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/components/Viewport/idDispatch/pressHit')>()
  return {
    notePressHit: (event: Event, layer: string | null) => {
      order.push(`note:${layer}`)
      real.notePressHit(event, layer)
    },
    pressHitFor: (event: Event) => {
      const hit = real.pressHitFor(event)
      order.push(`read:${hit}`)
      return hit
    },
  }
})

const W = 800
const H = 600
const fakeCanvas = document.createElement('canvas')
fakeCanvas.width = W
fakeCanvas.height = H
fakeCanvas.getBoundingClientRect = () => ({
  x: 0, y: 0, top: 0, left: 0, right: W, bottom: H, width: W, height: H, toJSON() { return {} },
})

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children?: React.ReactNode; onCreated?: (s: unknown) => void }) => {
    if (onCreated) onCreated({ gl: { domElement: fakeCanvas, readRenderTargetPixels: () => {} }, scene: {} })
    // Mount the id-buffer canvas inside the pane so its events bubble to the
    // pane's React handlers, the order this regression depends on.
    return (
      <div data-testid="canvas" ref={(el) => { if (el && !el.contains(fakeCanvas)) el.appendChild(fakeCanvas) }}>
        {children}
      </div>
    )
  },
  useFrame: () => {},
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = { camera: {}, gl: { domElement: document.createElement('canvas') }, scene: {}, invalidate: () => {}, size: { width: 0, height: 0 } }
    return selector ? selector(state) : state
  },
}))

vi.mock('@react-three/drei', () => ({
  OrthographicCamera: () => <div data-testid="ortho-camera" />,
  Line: () => <div data-testid="line" />,
  Text: () => <div data-testid="text" />,
  Environment: () => null,
}))

vi.mock('@/components/Geometry3D', () => ({ default: () => <div data-testid="geometry-3d" />, __esModule: true }))
vi.mock('@/components/Geometry3D/Part3D', () => ({ default: () => <div data-testid="body-3d" />, __esModule: true }))
vi.mock('@/components/Geometry3D/PreviewEdgeOverlay', () => ({ default: () => <div data-testid="preview-edge-overlay" />, __esModule: true }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => <div data-testid="cube-gizmo" /> }))
vi.mock('@/components/dialogs/ContextMenuDialog', () => ({ default: () => <div data-testid="context-menu" />, __esModule: true }))
vi.mock('@/components/Viewport/OriginMarker', () => ({ default: () => <div data-testid="origin-marker" />, __esModule: true }))
vi.mock('@/components/Viewport/ReferencePlane', () => ({ default: () => <div data-testid="reference-plane" />, __esModule: true }))
vi.mock('@/components/Viewport/SceneController', () => ({ default: () => <div data-testid="scene-controller" />, __esModule: true }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1.0, ENV_MAP_INTENSITY: 1.0, __esModule: true }))
vi.mock('@/components/Viewport/UserDefinedPlane', () => ({ default: () => <div data-testid="user-defined-plane" />, __esModule: true }))

installPointerEventStub('mouse')

const htmlProto = HTMLElement.prototype as unknown as Record<string, (pointerId: number) => unknown>
htmlProto.setPointerCapture = () => {}
htmlProto.releasePointerCapture = () => {}
htmlProto.hasPointerCapture = () => false

// A rendered label box at (100..180, 50..67), the DOM registry a real
// DimensionLabel fills.
function labelElement(): HTMLElement {
  const el = document.createElement('div')
  el.getBoundingClientRect = () => ({
    left: 100, top: 50, right: 180, bottom: 67,
    width: 80, height: 17, x: 100, y: 50, toJSON: () => ({}),
  }) as DOMRect
  return el
}

const press = { button: 0, buttons: 1, isPrimary: true, pointerType: 'mouse', pointerId: 1 }

function mountPane() {
  const { container } = render(<Viewport />)
  const pane = container.firstChild as HTMLElement
  const capture = vi.fn()
  pane.setPointerCapture = capture
  pane.releasePointerCapture = vi.fn()
  pane.hasPointerCapture = vi.fn(() => false)
  // No real geometry is painted, so the buffer starts dirty; the app's picking
  // driver re-renders it every frame, so pin the clean steady state.
  getLivePipeline()?.target.markClean()
  return { pane, capture }
}

// The band's overlay is the only element styled with the dashed gradient.
function bandRect(pane: HTMLElement): Element | null {
  return [...pane.querySelectorAll('div')].find(d => d.style.backgroundImage.includes('repeating-linear-gradient')) ?? null
}

function pressAndMove(x: number, y: number): void {
  act(() => { fireEvent.pointerDown(fakeCanvas, { ...press, clientX: x, clientY: y }) })
  act(() => { fireEvent.pointerMove(fakeCanvas, { ...press, clientX: x + 30, clientY: y + 30 }) })
}

beforeEach(() => {
  order.length = 0
  clearStaleBandClickConsumed()
  resetDimCallbacksForTest()
  resetDimensionLabelDomBoxesForTest()
  usePartEditorStore.setState({
    features: [], parts: {}, pickParts: {}, visibleFeatures: new Set(), visibleParts: new Set(),
    solveResults: {}, otherSketches: {}, doc: null,
  })
  // The post-drop state: idle select and no hover anywhere.
  useEditorState.setState({
    ghostMode: false, rollbackPosition: null, partColors: {}, partStyle: {}, activeSketchFeatureId: null,
    activeTool: null, activeFeatureId: null, isRotating: false, dimensionPicks: [],
    normalSelection: new Set(), drag: null, dragPending: null,
    hoveredSelectionId: null, hoveredPickKey: null, hoveredVertexId: null,
    hoveredConstraintEntityIds: new Set(),
  })
})

afterEach(() => {
  resetDimensionLabelDomBoxesForTest()
  resetDimCallbacksForTest()
})

describe('a press on a dimension label never opens the box select', () => {
  it('the dispatcher notes the press before the pane reads it', () => {
    registerDimensionLabelElement('c1', labelElement())
    mountPane()
    act(() => { fireEvent.pointerDown(fakeCanvas, { ...press, clientX: 140, clientY: 58 }) })
    expect(order).toEqual(['note:dimensionLabel', 'read:dimensionLabel'])
  })

  it('a press on the label with no hover arms the label drag and no band', () => {
    const onPointerDown = vi.fn()
    registerDimCallbacks('c1', {
      onOver: () => {}, onOut: () => {}, onClick: () => {}, onDoubleClick: () => {}, onPointerDown,
    })
    registerDimensionLabelElement('c1', labelElement())
    const { pane, capture } = mountPane()

    pressAndMove(140, 58)

    expect(onPointerDown).toHaveBeenCalledWith(140, 58)
    expect(capture).not.toHaveBeenCalled()
    expect(bandRect(pane)).toBeNull()
  })

  it('a press on empty canvas with a stale hover still opens the band', () => {
    registerDimensionLabelElement('c1', labelElement())
    useEditorState.setState({ hoveredSelectionId: 'sk1/stale', hoveredConstraintEntityIds: new Set(['l1']) })
    const { pane, capture } = mountPane()

    pressAndMove(400, 300)

    expect(order).toContain('read:null')
    expect(capture).toHaveBeenCalled()
    expect(bandRect(pane)).not.toBeNull()
  })
})
