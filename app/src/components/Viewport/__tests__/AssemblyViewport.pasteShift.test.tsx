// Where a paste lands: the viewport answers with the shift from a clip's centre
// to the cursor, and only while a hovering cursor is over the 3D canvas itself.
// Everything else (a panel, a card over the canvas, a cursor outside the window,
// a finger) is null, which pastes at the copied pose.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRef, useEffect } from 'react'
import { act, render } from '@testing-library/react'
import * as THREE from 'three'
import AssemblyViewport, { type AssemblyViewportHandle } from '../AssemblyViewport'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { installPointerEventStub } from '@/testing/pointerEventStub'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import { seedSolvedAssemblyParts } from '@/testing/assemblySolve'

// One world unit per CSS pixel: the canvas is 800 x 600 with the world origin
// in its middle, seen from +Z.
const testCamera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
const domElement = document.createElement('canvas')
domElement.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children: React.ReactNode; onCreated?: (s: unknown) => void }) => {
    useEffect(() => {
      onCreated?.({ gl: { domElement, localClippingEnabled: false }, scene: new THREE.Scene() })
    }, [onCreated])
    return children
  },
  useFrame: () => {},
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      camera: testCamera,
      gl: { domElement, localClippingEnabled: false },
      scene: new THREE.Scene(),
      invalidate: () => {},
      size: { width: 800, height: 600 },
    }
    return selector ? selector(state) : state
  },
}))
vi.mock('@react-three/drei', () => ({ Environment: () => null }))
vi.mock('@/components/Viewport/SceneController', () => ({
  default: function SceneControllerProbe(props: { cameraRef: { current: THREE.Camera | null } }) {
    useEffect(() => { props.cameraRef.current = testCamera }, [props.cameraRef])
    return null
  },
}))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('@/picking/IdPickingDriver', () => ({ default: () => null }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1 }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({ default: () => null }))

installPointerEventStub('mouse')

const CENTRE: [number, number, number] = [10, 20, 30]

// What the browser finds under the cursor; jsdom has no layout to ask.
let under: Element | null = domElement
const elementFromPoint = vi.fn((_x: number, _y: number) => under)

function pointer(type: string, x: number, y: number, init: PointerEventInit = {}, target: EventTarget = document.body): void {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, ...init }))
}

function mount(): AssemblyViewportHandle {
  const ref = createRef<AssemblyViewportHandle>()
  render(<AssemblyViewport ref={ref} />)
  return ref.current!
}

beforeEach(() => {
  under = domElement
  elementFromPoint.mockClear()
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: elementFromPoint })
  testCamera.position.set(0, 0, 100)
  testCamera.quaternion.identity()
  testCamera.updateProjectionMatrix()
  testCamera.updateMatrixWorld()
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
})

afterEach(() => { Reflect.deleteProperty(document, 'elementFromPoint') })

describe('AssemblyViewport shiftToCursor', () => {
  it('moves the centre under the cursor, at its own depth', () => {
    const viewport = mount()
    pointer('pointermove', 500, 200)
    const shift = viewport.shiftToCursor(CENTRE)!
    expect(elementFromPoint).toHaveBeenLastCalledWith(500, 200)
    expect(shift[0]).toBeCloseTo(90, 6)
    expect(shift[1]).toBeCloseTo(80, 6)
    expect(shift[2]).toBeCloseTo(0, 6)
  })

  it('reads the camera at paste time, so an orbit under a resting cursor counts', () => {
    const viewport = mount()
    pointer('pointermove', 500, 200)
    // Top view: the world's -Z is up on screen, so the depth axis is Y.
    testCamera.position.set(0, 100, 0)
    testCamera.quaternion.setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0))
    testCamera.updateMatrixWorld()
    const shift = viewport.shiftToCursor(CENTRE)!
    expect(shift[0]).toBeCloseTo(90, 6)
    expect(shift[1]).toBeCloseTo(0, 6)
    expect(shift[2]).toBeCloseTo(-130, 6)
  })

  it('is null over anything but the canvas, and before the mouse ever moved', () => {
    const viewport = mount()
    expect(viewport.shiftToCursor(CENTRE)).toBeNull()

    // A panel that keeps its moves to itself still counts as where the cursor is.
    pointer('pointermove', 500, 200)
    const panel = document.createElement('div')
    document.body.appendChild(panel)
    panel.addEventListener('pointermove', e => e.stopPropagation())
    under = panel
    pointer('pointermove', 40, 50, {}, panel)
    expect(viewport.shiftToCursor(CENTRE)).toBeNull()
    expect(elementFromPoint).toHaveBeenLastCalledWith(40, 50)
    panel.remove()

    // The view cube is a canvas too, but not the 3D view.
    under = document.createElement('canvas')
    expect(viewport.shiftToCursor(CENTRE)).toBeNull()
  })

  it('is null once the cursor left the window, until it comes back', () => {
    const viewport = mount()
    pointer('pointermove', 500, 200)
    document.documentElement.dispatchEvent(new PointerEvent('pointerleave'))
    expect(viewport.shiftToCursor(CENTRE)).toBeNull()
    pointer('pointermove', 500, 200)
    expect(viewport.shiftToCursor(CENTRE)).not.toBeNull()
  })

  it('is null after a touch, which leaves no cursor behind', () => {
    const viewport = mount()
    pointer('pointermove', 500, 200)
    pointer('pointerdown', 300, 300, { pointerType: 'touch' })
    expect(viewport.shiftToCursor(CENTRE)).toBeNull()
  })
})

describe('AssemblyViewport partsCentre', () => {
  it('measures the settled pose the clip copies, with a hidden part at its origin', () => {
    const viewportRef = createRef<AssemblyViewportHandle>()
    render(<AssemblyViewport ref={viewportRef} />)
    const at = { ...IDENTITY_TRANSFORM, tx: 100 }
    act(() => {
      useAssemblyStore.setState({
        instances: [
          { handle: 'p1', doc_id: 'd1', doc_rev: 1, transform: IDENTITY_TRANSFORM },
          { handle: 'p2', doc_id: 'd2', doc_rev: 1, transform: at, visible: false },
        ],
        transforms: { p1: IDENTITY_TRANSFORM, p2: at },
        settlingOffsets: { p1: { ...IDENTITY_TRANSFORM, tz: 6 } },
      })
      seedSolvedAssemblyParts({
        'p1:body_0': {
          id: 'p1:body_0', created_by: 'p1', modified_by: [],
          mesh: { vertices: new Float32Array([0, 0, 0, 20, 10, 4]), faces: new Uint32Array() },
        },
      } as never)
    })
    expect(viewportRef.current!.partsCentre(['p1'])).toEqual([10, 5, 8])
    expect(viewportRef.current!.partsCentre(['p1', 'p2'])).toEqual([50, 5, 5])
    expect(viewportRef.current!.partsCentre(['ghost'])).toBeNull()

    // Mid-drag the clip still copies the pose from before the drag.
    act(() => {
      useAssemblyStore.setState({
        manipulation: {
          handle: 'p1', seed: IDENTITY_TRANSFORM, base: IDENTITY_TRANSFORM,
          current: { ...IDENTITY_TRANSFORM, tx: 500 },
        },
      })
    })
    expect(viewportRef.current!.partsCentre(['p1'])).toEqual([10, 5, 8])
    act(() => { useAssemblyStore.setState({ manipulation: null, settlingOffsets: {} }) })
  })
})
