// Preview thumbnails from the assembly viewport: the capture frames the
// standard home direction at the tighter thumbnail margin, then restores the
// live camera and controls pose exactly. The snapshot/restore runs against a
// real TurntableControls, because adoptCamera and the restore law are what the
// equality assertions pin.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createRef, useEffect, useState } from 'react'
import { render } from '@testing-library/react'
import * as THREE from 'three'
import AssemblyViewport, { type AssemblyViewportHandle } from '../AssemblyViewport'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { fitToContent, homeDirection, THUMBNAIL_ZOOM_FACTOR } from '@/components/Viewport/cameraController'
import { INITIAL_CAMERA } from '@/components/Viewport/cameraConstants'
import { TurntableControls, snapshotTurntablePose } from '@/components/Viewport/turntable'
import type { PartResult } from '@/types/cad'

interface CapturedPose {
  direction: [number, number, number]
  zoom: number
  target: [number, number, number]
}

const h = vi.hoisted(() => ({
  captureCalls: [] as CapturedPose[],
  payload: 'data:image/png;base64,QVNN' as string | null,
  controls: null as TurntableControls | null,
}))

// One camera and one scene for the module's life, published the way the Canvas
// and SceneController publish them.
const testCamera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
const testScene = new THREE.Scene()
const domElement = document.createElement('canvas')

vi.mock('@/components/Viewport/captureThumbnail', () => ({
  captureThumbnail: vi.fn(async (
    _gl: unknown,
    _scene: unknown,
    camera: THREE.Camera,
    options?: { restoreCamera?: () => void },
  ): Promise<string | null> => {
    const controls = h.controls
    const target = controls ? controls.target : new THREE.Vector3()
    const direction = camera.position.clone().sub(target).normalize()
    h.captureCalls.push({
      direction: [direction.x, direction.y, direction.z],
      zoom: (camera as THREE.OrthographicCamera).zoom,
      target: [target.x, target.y, target.z],
    })
    options?.restoreCamera?.()
    return h.payload
  }),
}))

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children: React.ReactNode; onCreated?: (s: unknown) => void }) => {
    useEffect(() => {
      onCreated?.({ gl: { domElement, localClippingEnabled: false }, scene: testScene })
    }, [onCreated])
    return <div data-testid="canvas">{children}</div>
  },
  useFrame: () => {},
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      camera: testCamera,
      gl: { domElement },
      scene: testScene,
      invalidate: () => {},
      size: { width: 0, height: 0 },
    }
    return selector ? selector(state) : state
  },
}))

vi.mock('@react-three/drei', () => ({
  OrthographicCamera: () => null,
  Line: () => null,
  Text: () => null,
  Environment: () => null,
}))

vi.mock('@/components/Viewport/SceneController', () => ({
  default: function SceneControllerProbe(props: {
    cameraRef: { current: THREE.Camera | null }
    controlsRef: { current: TurntableControls | null }
  }) {
    const [controls] = useState(() => new TurntableControls(testCamera))
    props.cameraRef.current = testCamera
    props.controlsRef.current = controls
    h.controls = controls
    return null
  },
}))
vi.mock('@/components/misc/CubeGizmo', () => ({
  CubeGizmoCanvas: () => null,
}))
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

// A cube of vertices around `centre`, so a fit has real bounds to measure.
function partsAround(centre: [number, number, number], size: number): Record<string, PartResult> {
  const [x, y, z] = centre
  const s = size
  return {
    body1: {
      id: 'body1',
      mesh: {
        vertices: new Float32Array([
          x, y, z, x + s, y, z, x + s, y + s, z, x, y + s, z,
          x, y, z + s, x + s, y, z + s, x + s, y + s, z + s, x, y + s, z + s,
        ]),
        faces: [],
        face_data: [],
        face_queries: [],
      },
    },
  } as unknown as Record<string, PartResult>
}

function homeBaselineZoom(parts: Record<string, PartResult>): number {
  const cam = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
  const controls = new TurntableControls(cam)
  controls.setDirection(homeDirection(), {
    distance: controls.distance,
    target: controls.target,
    roll: 0,
  })
  expect(fitToContent(cam, controls, parts, null)).toBe(true)
  return cam.zoom
}

function moveOffHome(controls: TurntableControls) {
  controls.azimuth = 0.6
  controls.elevation = 0.25
  controls.roll = 0.35
  controls.target.set(2, 3, 4)
  controls.distance = 140
  controls.update()
  testCamera.near = -123
  testCamera.far = 456
  testCamera.zoom = 7
  testCamera.updateProjectionMatrix()
  testCamera.updateMatrixWorld()
}

function cameraSnapshot() {
  return {
    position: testCamera.position.clone(),
    quaternion: testCamera.quaternion.clone(),
    up: testCamera.up.clone(),
    zoom: testCamera.zoom,
    near: testCamera.near,
    far: testCamera.far,
  }
}

function expectCameraRestored(before: ReturnType<typeof cameraSnapshot>) {
  expect(testCamera.position.equals(before.position)).toBe(true)
  expect(testCamera.quaternion.equals(before.quaternion)).toBe(true)
  expect(testCamera.up.equals(before.up)).toBe(true)
  expect(testCamera.zoom).toBe(before.zoom)
  expect(testCamera.near).toBe(before.near)
  expect(testCamera.far).toBe(before.far)
}

const viewportRef = createRef<AssemblyViewportHandle>()

function mount() {
  render(<AssemblyViewport ref={viewportRef} />)
}

beforeEach(() => {
  h.captureCalls = []
  h.payload = 'data:image/png;base64,QVNN'
  h.controls = null
  testScene.clear()
  testCamera.position.set(0, 0, 1000)
  testCamera.quaternion.identity()
  testCamera.up.set(0, 1, 0)
  testCamera.zoom = 1
  testCamera.near = -1000
  testCamera.far = 1000
  testCamera.updateProjectionMatrix()
  testCamera.updateMatrixWorld()
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.setState({ pickGeometryPose: {}, entitySelection: new Set() } as never)
})

describe('AssemblyViewport preview thumbnail camera', () => {
  it('captures from the home direction at the tighter thumbnail margin, centred on the content', async () => {
    const parts = partsAround([0, 0, 0], 10)
    useAssemblyStore.setState({ parts } as never)
    mount()
    const controls = h.controls!
    moveOffHome(controls)
    const expectedZoom = homeBaselineZoom(parts) * THUMBNAIL_ZOOM_FACTOR

    const result = await viewportRef.current!.capturePreviewThumbnail()

    expect(result).toBe('data:image/png;base64,QVNN')
    expect(h.captureCalls).toHaveLength(1)
    const call = h.captureCalls[0]
    const home = new THREE.Vector3(...INITIAL_CAMERA.position).normalize()
    expect(call.direction[0]).toBeCloseTo(home.x, 9)
    expect(call.direction[1]).toBeCloseTo(home.y, 9)
    expect(call.direction[2]).toBeCloseTo(home.z, 9)
    expect(call.target).toEqual([5, 5, 5])
    expect(call.zoom).toBeCloseTo(expectedZoom, 9)
  })

  it('restores the live camera and controls pose exactly after the capture resolves', async () => {
    useAssemblyStore.setState({ parts: partsAround([0, 0, 0], 10) } as never)
    mount()
    const controls = h.controls!
    moveOffHome(controls)
    const before = cameraSnapshot()
    const poseBefore = snapshotTurntablePose(controls)

    await viewportRef.current!.capturePreviewThumbnail()

    expectCameraRestored(before)
    expect(snapshotTurntablePose(controls)).toEqual(poseBefore)
  })

  it('returns null and restores when there is no geometry to frame', async () => {
    mount()
    const controls = h.controls!
    moveOffHome(controls)
    const before = cameraSnapshot()
    const poseBefore = snapshotTurntablePose(controls)

    const result = await viewportRef.current!.capturePreviewThumbnail()

    expect(result).toBeNull()
    expect(h.captureCalls).toHaveLength(0)
    expectCameraRestored(before)
    expect(snapshotTurntablePose(controls)).toEqual(poseBefore)
  })

  it('captureScreenshotForSaving still photographs the live camera', async () => {
    useAssemblyStore.setState({ parts: partsAround([0, 0, 0], 10) } as never)
    mount()
    const controls = h.controls!
    moveOffHome(controls)
    const before = cameraSnapshot()
    const directionBefore = testCamera.position.clone().sub(controls.target).normalize()

    const result = await viewportRef.current!.captureScreenshotForSaving()

    expect(result).toBe('data:image/png;base64,QVNN')
    expect(h.captureCalls).toHaveLength(1)
    const call = h.captureCalls[0]
    expect(call.direction[0]).toBeCloseTo(directionBefore.x, 9)
    expect(call.direction[1]).toBeCloseTo(directionBefore.y, 9)
    expect(call.direction[2]).toBeCloseTo(directionBefore.z, 9)
    expect(call.zoom).toBe(7)
    expect(call.target).toEqual([2, 3, 4])
    expectCameraRestored(before)
  })
})
