// Second-document auto-fit in the assembly viewport: opening another assembly
// remounts the Canvas, whose scene tree (SceneController) renders on a later
// frame. The document's first geometry can land while the camera is still
// absent, so the fit attempt in that first frame is a no-op; the fit must stay
// pending and be re-attempted inside the frame when the camera becomes live.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createRef, useEffect } from 'react'
import { render, act } from '@testing-library/react'
import * as THREE from 'three'

// Mutable so the test controls when the scene camera "renders into" the
// viewport, mirroring the late R3F scene-tree reveal of a SPA remount.
const probe = vi.hoisted(() => ({
  camera: null as THREE.Camera | null,
  gen: 0,
  frameCallbacks: [] as Array<{ callback: (state?: unknown) => void; priority: number; seq: number }>,
  frameSeq: 0,
}))

const frameState = {
  camera: null as THREE.Camera | null,
  gl: { domElement: document.createElement('canvas'), localClippingEnabled: false },
  scene: {},
  invalidate: () => {},
  size: { width: 800, height: 600 },
}

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children: unknown; onCreated?: (s: unknown) => void }) => {
    useEffect(() => { onCreated?.({ gl: frameState.gl, scene: frameState.scene }) }, [onCreated])
    return children as React.ReactNode
  },
  useFrame: (callback: (state?: unknown) => void, priority = 0) => {
    useEffect(() => {
      const entry = { callback, priority, seq: probe.frameSeq++ }
      probe.frameCallbacks.push(entry)
      return () => {
        const index = probe.frameCallbacks.indexOf(entry)
        if (index >= 0) probe.frameCallbacks.splice(index, 1)
      }
    }, [callback, priority])
  },
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    return selector ? selector(frameState) : frameState
  },
}))
vi.mock('@react-three/drei', () => ({ Environment: () => null }))
vi.mock('@/picking/IdPickingDriver', () => ({ default: () => null }))
vi.mock('@/components/Viewport/MsaaRender', () => ({ MsaaRender: () => null }))
vi.mock('@/components/Viewport/ShaderWarmup', () => ({ default: () => null }))
// The probe stands in for the real SceneController: it exposes the camera
// through the same cameraRef contract, then fires onReady (the readiness
// signal under test) on every generation bump.
vi.mock('@/components/Viewport/SceneController', () => ({
  default: function SceneControllerProbe({ cameraRef, onReady }: { cameraRef: { current: THREE.Camera | null }; onReady?: () => void }) {
    useEffect(() => {
      if (probe.camera) cameraRef.current = probe.camera
      onReady?.()
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the generation is the test's re-render probe; bumping it is what re-fires the signal
    }, [probe.gen, cameraRef, onReady])
    return null
  },
}))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1 }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({ default: () => null }))

import AssemblyViewport, { type AssemblyViewportHandle } from '../AssemblyViewport'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { seedSolvedAssemblyParts } from '@/testing/assemblySolve'
import type { PartResult } from '@/types/cad'

// Non-degenerate vertices so fitToContent has real bounds to frame.
function partWithVertices(): Record<string, PartResult> {
  return {
    body1: {
      id: 'body1',
      created_by: 'p1',
      modified_by: [],
      mesh: {
        vertices: new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0]),
        faces: new Uint32Array([0, 1, 2]),
      },
    } as unknown as PartResult,
  }
}

function probeCamera(): THREE.OrthographicCamera {
  const cam = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
  cam.position.set(20, 20, 100)
  cam.updateProjectionMatrix()
  return cam
}

function drawFrame(): void {
  frameState.camera = probe.camera
  const ordered = [...probe.frameCallbacks].sort((a, b) => a.priority - b.priority || a.seq - b.seq)
  act(() => {
    for (const { callback } of ordered) callback(frameState)
  })
}

beforeEach(() => {
  probe.camera = null
  probe.gen = 0
  probe.frameCallbacks.length = 0
  probe.frameSeq = 0
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.getState().resetTransientAssemblyState()
  useAssemblyStore.setState({ pickGeometryPose: {}, entitySelection: new Set() } as never)
})

describe('AssemblyViewport fit on a late scene camera', () => {
  it('fits when the camera arrives after the geometry did (second document in a SPA)', () => {
    const cam = probeCamera()
    // Geometry is already in the store with its applied-solve marker: the
    // mount frame has no camera yet, so the fit stays pending.
    seedSolvedAssemblyParts(partWithVertices())

    const { rerender } = render(<AssemblyViewport />)
    drawFrame()
    expect(cam.zoom).toBe(1)

    // The scene tree then renders and exposes the camera; no bodies change
    // follows, so only the readiness-driven retry can land the fit in-frame.
    act(() => {
      probe.camera = cam
      probe.gen++
      rerender(<AssemblyViewport />)
    })
    expect(cam.zoom).toBe(1)
    drawFrame()
    expect(cam.zoom).not.toBe(1)
  })

  it('reports framed only after the fit lands in a frame, then immediately once it has', () => {
    const cam = probeCamera()
    seedSolvedAssemblyParts(partWithVertices())
    const ref = createRef<AssemblyViewportHandle>()

    const { rerender } = render(<AssemblyViewport ref={ref} />)
    const framed = vi.fn()
    act(() => ref.current!.whenFramed(framed))
    // No camera yet: the request waits for the fit, it does not report early.
    expect(framed).not.toHaveBeenCalled()

    act(() => {
      probe.camera = cam
      probe.gen++
      rerender(<AssemblyViewport ref={ref} />)
    })
    expect(framed).not.toHaveBeenCalled()
    drawFrame()
    expect(framed).toHaveBeenCalledTimes(1)

    // A waiter arriving after the fit runs at once.
    act(() => ref.current!.whenFramed(framed))
    expect(framed).toHaveBeenCalledTimes(2)
  })
})
