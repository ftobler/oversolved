// The load-time zoom-to-fit races the solved geometry it should frame. The fit
// is armed by the first-solve callback, which runs one macrotask after the
// solve applies; the part itself reaches the viewport through the later store
// publication of that solve. A fit that runs in between measures nothing but
// the reference planes, and the plane fallback in fitToContent succeeds, so the
// one fit is spent on the planes. These tests pin both halves of the fix: an
// unforced fit stays pending until the applied solve has been published, and
// the attempt runs inside the frame so the first frame that can show the part
// already has the fitted camera.
import React, { createRef, useEffect } from 'react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'
import * as THREE from 'three'
import { usePartEditorStore, DEFAULT_PART_EDITOR_DATA } from '@/stores/partEditorStore'
import type { PartResult } from '@/types/cad'
import Viewport, { type ViewportHandle } from '@/components/Viewport'
import { fitToContent } from '@/components/Viewport/cameraController'
import { useEditorState } from '@/hooks/useEditorState'

// The Canvas-owned camera and scene, and the frame subscribers `useFrame`
// registers. The harness drives the frame callbacks itself, the way R3F's loop
// runs its subscribers before `gl.render`: that is the ordering under test.
const testCamera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
testCamera.position.set(20, 20, 100)
testCamera.zoom = 80
testCamera.updateProjectionMatrix()
testCamera.updateMatrixWorld()

const testScene = new THREE.Scene()
const glStub = {
  domElement: document.createElement('canvas'),
  localClippingEnabled: false,
} as unknown as THREE.WebGLRenderer
const invalidateSpy = vi.fn()
// R3F runs priority-0 subscribers in registration order and then the manual
// render subscribers (priority 1, what MsaaRender uses). The harness reproduces
// that order, because "fit before the draw" is exactly what is under test.
const frameCallbacks: Array<{ callback: (state?: unknown) => void; priority: number; seq: number }> = []
let frameSeq = 0
// The zoom each priority-1 draw saw, in frame order. The real presenter draws
// here; the stub records the fact this suite is about.
const drawZooms: number[] = []
function lastDrawZoom(): number | undefined {
  return drawZooms[drawZooms.length - 1]
}

// A reference plane quad, the only fitBounds content an unsolved document has.
const planeMesh = new THREE.Mesh(new THREE.PlaneGeometry(50, 50))
planeMesh.userData.fitBounds = true

function partWithVertices(): Record<string, PartResult> {
  return {
    body1: {
      id: 'body1',
      created_by: 'ex1',
      modified_by: [],
      mesh: {
        vertices: new Float32Array([-5, -5, -5, 5, 5, 5]),
        faces: [],
        face_data: [],
        face_queries: [],
      },
    } as unknown as PartResult,
  }
}

// Publish what the solver's own publication effect writes: the applied solve's
// part record and the marker that says the solve has been applied.
function publishSolve(parts: Record<string, PartResult>): void {
  usePartEditorStore.getState().publishSolve({
    solveResults: {},
    sketchFrames: {},
    parts,
    pickParts: {},
    worldStatus: 'full',
    sheets: {},
    featureTimings: {},
    validation: null,
    solveApplied: 1,
  })
}

// `camera` is mutable so a test can withhold the scene camera and hand it in
// later, the way the Canvas-owned camera becomes live on the frame after mount.
const frameState: { camera: THREE.Camera | null; gl: THREE.WebGLRenderer; scene: THREE.Scene; invalidate: () => void; size: { width: number; height: number } } =
  { camera: testCamera, gl: glStub, scene: testScene, invalidate: invalidateSpy, size: { width: 800, height: 600 } }

// One demand-mode frame: every useFrame subscriber runs in priority order, then
// the draw. The returned zoom is the framing the draw would show.
function drawFrame(): number {
  const ordered = [...frameCallbacks].sort((a, b) => a.priority - b.priority || a.seq - b.seq)
  for (const { callback } of ordered) callback(frameState)
  return testCamera.zoom
}

// The zoom fitToContent would pick for a given scene and part set from the
// live camera's view direction, measured on a scratch camera so the live one is
// untouched.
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
    // R3F subscribes on an effect and unsubscribes on the next render's
    // cleanup; a plain push would leave a callback holding the previous state
    // (the withheld camera, for one) in the list.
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

vi.mock('../../Geometry3D', () => ({ default: () => null, __esModule: true }))
vi.mock('../../Geometry3D/Part3D', () => ({ default: () => null, __esModule: true }))
vi.mock('../../Geometry3D/PreviewEdgeOverlay', () => ({ default: () => null, __esModule: true }))
vi.mock('../../misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('../../dialogs/ContextMenuDialog', () => ({ default: () => null, __esModule: true }))
vi.mock('../OriginMarker', () => ({ default: () => null, __esModule: true }))
vi.mock('../ReferencePlane', () => ({ default: () => null, __esModule: true }))
// SceneController is NOT mocked: it exposes the camera through cameraRef and
// attaches the real controller whose user gesture has to drop a pending fit.
vi.mock('../EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1.0, __esModule: true }))
vi.mock('../UserDefinedPlane', () => ({ default: () => null, __esModule: true }))
vi.mock('../PlaneVisual', () => ({ PlaneSurface: () => null, PlaneLabel: () => null }))
// Reads the Canvas camera on every part frame; the forced-fit test withholds
// that camera, and this overlay has nothing to add to these assertions.
vi.mock('../SheetFlatAnnotations', () => ({ SheetFlatAnnotations: () => null }))
// The presenter's priority-1 draw, reduced to the one fact this suite measures:
// the zoom the draw sees. If the fit ran after it (a priority-1 FrameFit, or an
// effect one task later), the snapshot would still be the unfitted zoom.
vi.mock('../MsaaRender', async () => {
  const { useFrame } = await import('@react-three/fiber')
  return {
    MsaaRender: () => {
      useFrame(() => { drawZooms.push(testCamera.zoom) }, 1)
      return null
    },
  }
})
vi.mock('../ShaderWarmup', () => ({ default: () => null }))
vi.mock('../idDispatch/useIdBufferPointerDispatch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../idDispatch/useIdBufferPointerDispatch')>()
  return { ...actual, useIdBufferPointerDispatch: () => {} }
})
vi.mock('../../../picking/IdPickingDriver', () => ({ default: () => null, __esModule: true }))
vi.mock('../IdDebugOverlay', () => ({ default: () => null, __esModule: true }))
vi.mock('../IdPickReadout', () => ({ default: () => null, __esModule: true }))

function mountViewport() {
  const ref = createRef<ViewportHandle>()
  const view = render(<Viewport ref={ref} />)
  return { ref, view }
}

beforeEach(() => {
  frameCallbacks.length = 0
  frameSeq = 0
  drawZooms.length = 0
  frameState.camera = testCamera
  invalidateSpy.mockClear()
  // The controller stashes its pose (zoom included) on the camera so it can
  // survive a SceneController rebuild. One camera object is shared by every
  // test here, so the previous test's fitted pose has to go with it.
  delete (testCamera.userData as { turntablePose?: unknown }).turntablePose
  testCamera.zoom = 80
  testCamera.position.set(20, 20, 100)
  testCamera.updateProjectionMatrix()
  testCamera.updateMatrixWorld()
  testScene.clear()
  testScene.add(planeMesh)
  testScene.updateMatrixWorld(true)

  usePartEditorStore.setState({ ...DEFAULT_PART_EDITOR_DATA })
  useEditorState.setState({
    activeSketchFeatureId: null,
    editingFeatureId: null,
    rollbackPosition: null,
  })
})

describe('load-time zoom-to-fit waits for the applied solve', () => {
  it('holds while only the reference planes are present, then frames the published part', () => {
    const parts = partWithVertices()
    const { ref } = mountViewport()
    // Measured after mounting: the controller adopts the Canvas camera's pose
    // (direction and roll) on mount, and the fit is measured through it.
    const partZoom = expectedZoom(parts, null)
    const planeZoom = expectedZoom({}, testScene)
    expect(partZoom).not.toBeCloseTo(planeZoom, 6)
    const settled = vi.fn()

    // Part.handleFirstSolve arms the fit one macrotask after the solve applies,
    // before the store publication of that solve. The empty document's frame
    // still draws the default camera.
    act(() => { ref.current!.autoZoomToFit(false, settled) })
    expect(drawFrame()).toBe(80)
    expect(settled).not.toHaveBeenCalled()

    // The applied solve is published with the part. The fit must not run here,
    // between the publication and the frame, and it must not fit the planes.
    act(() => { publishSolve(parts) })
    expect(testCamera.zoom).toBe(80)
    expect(settled).not.toHaveBeenCalled()

    expect(drawFrame()).toBeCloseTo(partZoom, 6)
    expect(settled).toHaveBeenCalledTimes(1)
  })

  it('holds a part publication whose bodies have no vertex data yet instead of framing the planes', () => {
    const { ref } = mountViewport()
    const parts = partWithVertices()
    const partZoom = expectedZoom(parts, null)
    const planeZoom = expectedZoom({}, testScene)
    const settled = vi.fn()

    act(() => { ref.current!.autoZoomToFit(false, settled) })
    expect(drawFrame()).toBe(80)

    // The solve published bodies, but their vertex data has not arrived: the
    // unforced fit must hold rather than spend itself on the scene fallback.
    act(() => { publishSolve({ body1: { id: 'body1', mesh: {} } as unknown as PartResult }) })
    expect(drawFrame()).toBe(80)
    expect(settled).not.toHaveBeenCalled()

    // The vertices arrive on the next solve publication: the pending fit frames
    // the body, never the planes.
    act(() => { publishSolve(parts) })
    expect(drawFrame()).toBeCloseTo(partZoom, 6)
    expect(settled).toHaveBeenCalledTimes(1)
    expect(partZoom).not.toBeCloseTo(planeZoom, 6)
  })

  it('frames the planes once when the applied solve really has no part', () => {
    const { ref } = mountViewport()
    const planeZoom = expectedZoom({}, testScene)
    const settled = vi.fn()

    act(() => { ref.current!.autoZoomToFit(false, settled) })
    expect(drawFrame()).toBe(80)
    expect(settled).not.toHaveBeenCalled()

    // A solved sketch-only (or featureless) document: the publication carries
    // the marker and an empty part record.
    act(() => { publishSolve({}) })
    expect(drawFrame()).toBeCloseTo(planeZoom, 6)
    expect(settled).toHaveBeenCalledTimes(1)

    // One framing only: later frames of the settled document leave the camera
    // alone.
    expect(drawFrame()).toBeCloseTo(planeZoom, 6)
    expect(drawFrame()).toBeCloseTo(planeZoom, 6)
  })

  it('runs the held fit before the draw, so the first part frame is already framed', () => {
    const parts = partWithVertices()
    const { ref } = mountViewport()
    const partZoom = expectedZoom(parts, null)
    const planeZoom = expectedZoom({}, testScene)

    act(() => {
      ref.current!.autoZoomToFit()
      drawFrame()
    })
    expect(lastDrawZoom()).toBe(80)

    // The solve publishes while the viewport is between frames. Nothing is
    // drawn in that window; the next draw is the first frame with the part.
    act(() => { publishSolve(parts) })
    expect(testCamera.zoom).toBe(80)

    // That frame's draw frames the part, never the planes.
    expect(drawFrame()).toBeCloseTo(partZoom, 6)
    expect(testCamera.zoom).not.toBeCloseTo(planeZoom, 6)
    // The snapshot is what the priority-1 draw saw, not what the camera became
    // after it: a fit that ran after the draw would leave this at 80.
    expect(lastDrawZoom()).toBeCloseTo(partZoom, 6)
  })

  it('keeps the user view and drops the pending fit when the camera moves during the hold', () => {
    const { ref } = mountViewport()
    const settled = vi.fn()
    act(() => { ref.current!.autoZoomToFit(false, settled) })

    // The user wheels one notch (the controller's 0.95 zoom step) while the
    // part is still on its way. The pending fit is abandoned, not deferred: it
    // must not reframe on top of the user's view.
    const userZoom = 80 * 0.95
    act(() => {
      glStub.domElement.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, cancelable: true }))
    })
    expect(testCamera.zoom).toBeCloseTo(userZoom, 6)

    act(() => { publishSolve(partWithVertices()) })
    const drawn = drawFrame()
    expect(drawn).toBeCloseTo(userZoom, 6)
    expect(settled).not.toHaveBeenCalled()
  })

  it('keeps a camera move made before the fit is armed when the part lands', () => {
    const { ref } = mountViewport()
    const settled = vi.fn()

    // A slow solve: the user wheels at 2 s, before handleFirstSolve has armed
    // anything. The gesture still owns the view; arming at 5 s must not undo it.
    const userZoom = 80 * 0.95
    act(() => {
      glStub.domElement.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, cancelable: true }))
    })
    expect(testCamera.zoom).toBeCloseTo(userZoom, 6)

    act(() => { ref.current!.autoZoomToFit(false, settled) })
    act(() => { publishSolve(partWithVertices()) })
    expect(drawFrame()).toBeCloseTo(userZoom, 6)
    expect(lastDrawZoom()).toBeCloseTo(userZoom, 6)
    expect(settled).not.toHaveBeenCalled()
  })

  it('a new document starts a fresh gesture record', () => {
    const parts = partWithVertices()
    const { ref } = mountViewport()

    // The previous document had an applied solve; the gesture belongs to it.
    act(() => { publishSolve({}) })
    act(() => {
      glStub.domElement.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, cancelable: true }))
    })

    // The editor's keyed remount resets the publication store before the new
    // session publishes, which is also the document boundary the gesture count
    // follows.
    act(() => { usePartEditorStore.setState({ ...DEFAULT_PART_EDITOR_DATA }) })
    const partZoom = expectedZoom(parts, null)

    act(() => { ref.current!.autoZoomToFit(false) })
    act(() => { publishSolve(parts) })
    expect(drawFrame()).toBeCloseTo(partZoom, 6)
  })

  it('the cube\'s Home restarts the gesture record, so the load fit can still land', () => {
    const parts = partWithVertices()
    const { ref } = mountViewport()
    act(() => {
      glStub.domElement.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, cancelable: true }))
    })

    // The press frames what is on screen and clears the earlier gesture; a
    // first solve arriving after it is still allowed to frame the part.
    act(() => { ref.current!.autoZoomToFit(true) })
    const partZoom = expectedZoom(parts, null)

    act(() => { ref.current!.autoZoomToFit(false) })
    act(() => { publishSolve(parts) })
    expect(drawFrame()).toBeCloseTo(partZoom, 6)
  })

  it('an explicit camera alignment during the hold drops the pending fit', () => {
    const { ref } = mountViewport()
    const settled = vi.fn()
    act(() => { ref.current!.autoZoomToFit(false, settled) })

    // Normal To (or entering a sketch) is the user choosing the view; the load
    // fit must not land on top of it when the part arrives.
    act(() => { ref.current!.alignCameraToFace([0, 0, 1], [0, 0, 0]) })
    const alignedZoom = testCamera.zoom

    act(() => { publishSolve(partWithVertices()) })
    expect(drawFrame()).toBeCloseTo(alignedZoom, 6)
    expect(settled).not.toHaveBeenCalled()
  })

  it('a forced fit (the cube\'s Home) still reframes what is on screen', () => {
    const { ref } = mountViewport()
    const planeZoom = expectedZoom({}, testScene)

    act(() => { ref.current!.autoZoomToFit(true) })

    expect(testCamera.zoom).toBeCloseTo(planeZoom, 6)
  })

  it('a forced fit pressed before the scene camera is live stays forced when it arrives', () => {
    frameState.camera = null
    const { ref, view } = mountViewport()

    // Home with no camera yet: the request stays pending, and the
    // frame retry has to keep the forced kind. Downgraded to an unforced fit it
    // would be held by the applied-solve gate and never frame anything.
    act(() => { ref.current!.autoZoomToFit(true) })
    expect(testCamera.zoom).toBe(80)

    act(() => {
      frameState.camera = testCamera
      view.rerender(<Viewport ref={ref} />)
    })
    const planeZoom = expectedZoom({}, testScene)
    expect(drawFrame()).toBeCloseTo(planeZoom, 6)
    expect(lastDrawZoom()).toBeCloseTo(planeZoom, 6)
  })
})
