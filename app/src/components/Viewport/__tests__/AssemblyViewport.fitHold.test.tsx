// The assembly load-time zoom-to-fit races the solved bodies it should frame.
// The pending fit is held by the applied-solve marker and by usable body vertex
// bounds, then attempted inside the frame before the presenter draws, so the
// first frame that can show the solved assembly is already framed and never
// spends itself on the reference-plane fallback. These tests also pin the
// assembly's own outcomes: Home frames planes on an empty assembly without
// consuming the load fit, a grab or user camera gesture retires the fit, a late
// camera retries in-frame, and a second document re-arms the fit.
import React, { createRef, useEffect } from 'react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'
import * as THREE from 'three'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { DEFAULT_SECTION_STATE, useSectionStore } from '@/stores/sectionStore'
import type { PartResult } from '@/types/cad'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import AssemblyViewport, { type AssemblyViewportHandle } from '@/components/Viewport/AssemblyViewport'
import { fitToContent } from '@/components/Viewport/cameraController'

const testCamera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
testCamera.position.set(20, 20, 100)
testCamera.zoom = 80
testCamera.updateProjectionMatrix()
testCamera.updateMatrixWorld()

const testScene = new THREE.Scene()
const domElement = document.createElement('canvas')
Object.defineProperty(domElement, 'clientWidth', { value: 800 })
Object.defineProperty(domElement, 'clientHeight', { value: 600 })
const glStub = {
  domElement,
  localClippingEnabled: false,
} as unknown as THREE.WebGLRenderer
const invalidateSpy = vi.fn()

// R3F runs priority-0 subscribers in registration order and then the manual
// render subscribers (priority 1, what MsaaRender uses). The harness
// reproduces that order, because "fit before the draw" is what is tested.
const frameCallbacks: Array<{ callback: (state?: unknown) => void; priority: number; seq: number }> = []
let frameSeq = 0
const drawZooms: number[] = []
function lastDrawZoom(): number | undefined {
  return drawZooms[drawZooms.length - 1]
}

// A reference plane quad, the only fitBounds content an unsolved assembly has.
const planeMesh = new THREE.Mesh(new THREE.PlaneGeometry(50, 50))
planeMesh.userData.fitBounds = true

function partsAround(centre: [number, number, number], size: number): Record<string, PartResult> {
  const [x, y, z] = centre
  const s = size
  return {
    body1: {
      id: 'body1',
      created_by: 'p1',
      modified_by: [],
      mesh: {
        vertices: new Float32Array([
          x, y, z, x + s, y, z, x + s, y + s, z, x, y + s, z,
          x, y, z + s, x + s, y, z + s, x + s, y + s, z + s, x, y + s, z + s,
        ]),
        faces: new Uint32Array([0, 1, 2]),
      },
    } as unknown as PartResult,
  }
}

const EMPTY_SOLVE = {
  transforms: {},
  parts: {},
  edgeCurves: {},
  entityMateRefs: {},
  localAnchors: {},
  pickGeometry: [] as never[],
  solveStatus: null,
}

function publishSolve(parts: Record<string, PartResult>): void {
  useAssemblyStore.getState().setSolveResult({ ...EMPTY_SOLVE, parts })
}

// Parts published through a snapshot/partial write carry no applied-solve
// marker: the solve has not applied yet, even though entries are visible.
function publishPartsWithoutSolveMarker(parts: Record<string, PartResult>): void {
  useAssemblyStore.setState({ parts })
}

const frameState: {
  camera: THREE.Camera | null
  gl: THREE.WebGLRenderer
  scene: THREE.Scene
  invalidate: () => void
  size: { width: number; height: number }
} = { camera: testCamera, gl: glStub, scene: testScene, invalidate: invalidateSpy, size: { width: 800, height: 600 } }

function drawFrame(): number {
  const ordered = [...frameCallbacks].sort((a, b) => a.priority - b.priority || a.seq - b.seq)
  for (const { callback } of ordered) callback(frameState)
  return testCamera.zoom
}

function expectedZoom(parts: Record<string, PartResult>, scene: THREE.Scene | null): number {
  const cam = testCamera.clone() as THREE.OrthographicCamera
  cam.zoom = 1
  cam.updateProjectionMatrix()
  cam.updateMatrixWorld()
  expect(fitToContent(cam, null, parts, scene)).toBe(true)
  return cam.zoom
}

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children: React.ReactNode; onCreated?: (s: unknown) => void }) => {
    useEffect(() => {
      onCreated?.({ gl: glStub, scene: testScene })
    }, [onCreated])
    return <div>{children}</div>
  },
  useFrame: (callback: (state?: unknown) => void, priority = 0) => {
    useEffect(() => {
      const entry = { callback, priority, seq: frameSeq++ }
      frameCallbacks.push(entry)
      return () => {
        const index = frameCallbacks.indexOf(entry)
        if (index >= 0) frameCallbacks.splice(index, 1)
      }
    }, [callback, priority])
  },
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    return selector ? selector(frameState) : frameState
  },
}))

vi.mock('@react-three/drei', () => ({
  OrthographicCamera: () => null,
  Line: () => null,
  Text: () => null,
  Environment: () => null,
}))
vi.mock('@/picking/IdPickingDriver', () => ({ default: () => null }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1 }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/FlipAxisGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/SectionPlaneHandle', () => ({ default: () => null }))
vi.mock('@/components/Geometry3D/SectionOverlapCap', () => ({ default: () => null }))
vi.mock('@/components/Viewport/ShaderWarmup', () => ({ default: () => null }))
// The presenter's priority-1 draw, reduced to the zoom the draw sees.
vi.mock('../MsaaRender', async () => {
  const { useFrame } = await import('@react-three/fiber')
  return {
    MsaaRender: () => {
      useFrame(() => { drawZooms.push(testCamera.zoom) }, 1)
      return null
    },
  }
})

function mountViewport(withRef = false) {
  const ref = createRef<AssemblyViewportHandle>()
  const view = render(<AssemblyViewport ref={withRef ? ref : undefined} />)
  return { ref, view }
}

beforeEach(() => {
  frameCallbacks.length = 0
  frameSeq = 0
  drawZooms.length = 0
  frameState.camera = testCamera
  invalidateSpy.mockClear()
  delete (testCamera.userData as { turntablePose?: unknown }).turntablePose
  testCamera.zoom = 80
  testCamera.position.set(20, 20, 100)
  testCamera.quaternion.identity()
  testCamera.updateProjectionMatrix()
  testCamera.updateMatrixWorld()
  testScene.clear()
  testScene.add(planeMesh)
  testScene.updateMatrixWorld(true)

  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.getState().resetTransientAssemblyState()
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
})

describe('assembly load-time zoom-to-fit', () => {
  it('holds parts until the full solve marker, then frames the bodies before the draw', () => {
    const parts = partsAround([0, 0, 0], 10)
    const { view } = mountViewport()
    const partZoom = expectedZoom(parts, null)
    const planeZoom = expectedZoom({}, testScene)
    expect(partZoom).not.toBeCloseTo(planeZoom, 6)
    expect(drawFrame()).toBe(80)

    // Parts are visible, but the applied-solve marker is still zero.
    act(() => { publishPartsWithoutSolveMarker(parts) })
    expect(drawFrame()).toBe(80)

    // The full solve publishes the marker with the parts; in the frame the
    // fit runs before the priority-1 draw sees the camera.
    act(() => { publishSolve(parts) })
    expect(testCamera.zoom).toBe(80)
    expect(drawFrame()).toBeCloseTo(partZoom, 6)
    expect(lastDrawZoom()).toBeCloseTo(partZoom, 6)
    expect(testCamera.zoom).not.toBeCloseTo(planeZoom, 6)
    view.unmount()
  })

  it('holds a mesh-less body record and frames bodies once vertices arrive, never the planes', () => {
    const parts = partsAround([0, 0, 0], 10)
    const framed = vi.fn()
    const ref = createRef<AssemblyViewportHandle>()
    const mounted = render(<AssemblyViewport ref={ref} />)
    const partZoom = expectedZoom(parts, null)
    const planeZoom = expectedZoom({}, testScene)

    act(() => ref.current!.whenFramed(framed))
    // The solve lands with a body entry but no mesh vertices yet.
    act(() => {
      publishSolve({ body1: { id: 'body1', created_by: 'p1', modified_by: [], mesh: {} } as unknown as PartResult })
    })
    expect(drawFrame()).toBe(80)
    expect(framed).not.toHaveBeenCalled()

    // Vertices arrive on a later publication.
    act(() => { publishSolve(parts) })
    expect(drawFrame()).toBeCloseTo(partZoom, 6)
    expect(framed).toHaveBeenCalledTimes(1)
    expect(partZoom).not.toBeCloseTo(planeZoom, 6)
    mounted.unmount()
  })

  it('never auto-fits an empty assembly onto the planes; Home frames planes and leaves the load fit armed', () => {
    const ref = createRef<AssemblyViewportHandle>()
    const view = render(<AssemblyViewport ref={ref} />)
    const planeZoom = expectedZoom({}, testScene)
    const parts = partsAround([0, 0, 0], 10)
    const partZoom = expectedZoom(parts, null)
    const framed = vi.fn()
    act(() => ref.current!.whenFramed(framed))

    // A solved empty assembly leaves the reference planes un-framed.
    act(() => { publishSolve({}) })
    expect(drawFrame()).toBe(80)
    expect(framed).not.toHaveBeenCalled()

    act(() => ref.current!.homeView())
    expect(testCamera.zoom).toBeCloseTo(planeZoom, 6)
    expect(framed).not.toHaveBeenCalled()

    // Home framed planes, not parts: the load fit stays armed for the arriving
    // bodies and frames them later.
    act(() => { publishSolve(parts) })
    expect(drawFrame()).toBeCloseTo(partZoom, 6)
    expect(framed).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('retries in the frame when the scene camera becomes live late and keeps whenFramed truthful', () => {
    frameState.camera = null
    const parts = partsAround([0, 0, 0], 10)
    publishSolve(parts)
    const ref = createRef<AssemblyViewportHandle>()
    const view = render(<AssemblyViewport ref={ref} />)
    const framed = vi.fn()
    act(() => ref.current!.whenFramed(framed))

    expect(drawFrame()).toBe(80)
    expect(framed).not.toHaveBeenCalled()

    act(() => {
      frameState.camera = testCamera
      view.rerender(<AssemblyViewport ref={ref} />)
    })
    expect(testCamera.zoom).toBe(80)
    expect(framed).not.toHaveBeenCalled()
    const partZoom = expectedZoom(parts, null)
    expect(drawFrame()).toBeCloseTo(partZoom, 6)
    expect(framed).toHaveBeenCalledTimes(1)
    expect(lastDrawZoom()).toBeCloseTo(partZoom, 6)
    view.unmount()
  })

  it('drops the pending fit on a user camera gesture and skips the first-solve thumbnail', () => {
    const ref = createRef<AssemblyViewportHandle>()
    const view = render(<AssemblyViewport ref={ref} />)
    const framed = vi.fn()
    act(() => ref.current!.whenFramed(framed))

    // The user wheels while the parts are still on their way: the gesture owns
    // the view and retires the pending load fit.
    const userZoom = 80 * 0.95
    act(() => {
      glStub.domElement.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, cancelable: true }))
    })
    expect(testCamera.zoom).toBeCloseTo(userZoom, 6)

    act(() => { publishSolve(partsAround([0, 0, 0], 10)) })
    expect(drawFrame()).toBeCloseTo(userZoom, 6)
    expect(framed).not.toHaveBeenCalled()

    // A waiter registered after the abandonment still does nothing.
    const late = vi.fn()
    act(() => ref.current!.whenFramed(late))
    expect(drawFrame()).toBeCloseTo(userZoom, 6)
    expect(late).not.toHaveBeenCalled()
    view.unmount()
  })

  it('skips a late thumbnail after a user gesture until Home restarts the record', () => {
    const parts = partsAround([0, 0, 0], 10)
    const ref = createRef<AssemblyViewportHandle>()
    const view = render(<AssemblyViewport ref={ref} />)
    act(() => { publishSolve(parts) })
    drawFrame()

    act(() => {
      glStub.domElement.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, cancelable: true }))
    })
    const skipped = vi.fn()
    act(() => ref.current!.whenFramed(skipped))
    expect(skipped).not.toHaveBeenCalled()

    // Home is the user's own framing request: it restarts the gesture record.
    act(() => ref.current!.homeView())
    act(() => ref.current!.whenFramed(skipped))
    expect(skipped).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('retires the pending fit and clears the waiter when a part grab starts', () => {
    const doc = {
      kind: 'assembly' as const,
      features: [{
        id: 'f0',
        kind: 'part_instance' as const,
        instance: { handle: 'p1', doc_id: 'doc-p1', doc_rev: 1, transform: { ...IDENTITY_TRANSFORM } },
      }],
    }
    useAssemblyStore.setState({ doc, instances: [doc.features[0].instance] })
    const ref = createRef<AssemblyViewportHandle>()
    const view = render(<AssemblyViewport ref={ref} />)
    const framed = vi.fn()
    act(() => ref.current!.whenFramed(framed))

    act(() => {
      expect(useAssemblyStore.getState().beginPartManipulation('p1')).toBe(true)
    })
    expect(framed).not.toHaveBeenCalled()
    act(() => { publishSolve(partsAround([0, 0, 0], 10)) })
    expect(drawFrame()).toBe(80)

    const late = vi.fn()
    act(() => ref.current!.whenFramed(late))
    expect(late).not.toHaveBeenCalled()
    view.unmount()
  })

  it('keeps Home before the camera is live forced on the frame retry and retires the load fit on parts', () => {
    frameState.camera = null
    const ref = createRef<AssemblyViewportHandle>()
    const view = render(<AssemblyViewport ref={ref} />)
    const framed = vi.fn()
    act(() => ref.current!.whenFramed(framed))

    // Home with no camera yet stays pending as a forced fit.
    act(() => ref.current!.homeView())
    expect(drawFrame()).toBe(80)

    act(() => {
      frameState.camera = testCamera
      view.rerender(<AssemblyViewport ref={ref} />)
    })
    const planeZoom = expectedZoom({}, testScene)
    // Forced, so it frames the planes despite the missing solve marker.
    expect(drawFrame()).toBeCloseTo(planeZoom, 6)
    expect(framed).not.toHaveBeenCalled()

    // Home on parts frames them synchronously and retires the load fit.
    const parts = partsAround([0, 0, 0], 10)
    act(() => { publishSolve(parts) })
    act(() => ref.current!.homeView())
    const homeZoom = testCamera.zoom
    expect(homeZoom).not.toBeCloseTo(planeZoom, 6)
    expect(framed).toHaveBeenCalledTimes(1)

    act(() => { publishSolve(partsAround([200, 0, 0], 40)) })
    expect(drawFrame()).toBeCloseTo(homeZoom, 6)
    view.unmount()
  })

  it('keeps the camera when an undo/redo interaction reset rewinds without a refit', () => {
    const parts = partsAround([0, 0, 0], 10)
    const ref = createRef<AssemblyViewportHandle>()
    const view = render(<AssemblyViewport ref={ref} />)
    act(() => { publishSolve(parts) })
    drawFrame()
    const fittedZoom = testCamera.zoom
    expect(fittedZoom).not.toBe(80)

    // Move away from the fitted framing, then simulate undo's interaction reset
    // and its re-solve: the marker stays set and the pending fit stays retired.
    testCamera.zoom = 33
    testCamera.updateProjectionMatrix()
    act(() => { useAssemblyStore.getState().resetTransientInteractionState() })
    expect(useAssemblyStore.getState().solveApplied).toBe(1)
    act(() => { publishSolve(parts) })
    expect(useAssemblyStore.getState().solveApplied).toBe(2)

    expect(drawFrame()).toBe(33)
    expect(testCamera.zoom).toBe(33)
    view.unmount()
  })

  it('cancelPendingFit disarms a load fit before its first frame', () => {
    const parts = partsAround([0, 0, 0], 10)
    const ref = createRef<AssemblyViewportHandle>()
    const view = render(<AssemblyViewport ref={ref} />)
    act(() => { publishSolve(parts) })
    act(() => { ref.current!.cancelPendingFit() })

    expect(drawFrame()).toBe(80)
    act(() => { publishSolve(parts) })
    expect(drawFrame()).toBe(80)
    view.unmount()
  })

  it('re-arms the fit with marker 0 on a second document remount and frames its own parts', () => {
    const partsA = partsAround([0, 0, 0], 10)
    const first = render(<AssemblyViewport />)
    act(() => { publishSolve(partsA) })
    drawFrame()
    const zoomA = testCamera.zoom
    first.unmount()

    // Document reset clears the marker and the viewport remounts for doc B.
    useAssemblyStore.getState().resetTransientAssemblyState()
    expect(useAssemblyStore.getState().solveApplied).toBe(0)
    const partsB = partsAround([200, 0, 0], 40)
    act(() => { publishPartsWithoutSolveMarker(partsB) })
    const partZoomB = expectedZoom(partsB, null)

    const second = render(<AssemblyViewport />)
    expect(drawFrame()).toBeCloseTo(zoomA, 6)
    expect(useAssemblyStore.getState().solveApplied).toBe(0)

    act(() => { publishSolve(partsB) })
    expect(drawFrame()).toBeCloseTo(partZoomB, 6)
    second.unmount()
  })
})
