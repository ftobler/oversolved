import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { createRef, useEffect } from 'react'
import * as THREE from 'three'
import AssemblyViewport, { type AssemblyViewportHandle } from '@/components/Viewport/AssemblyViewport'
import { RenderOnce } from '@/components/Viewport/RenderOnChange'
import { VIEWPORT_CANVAS_GL } from '@/components/Viewport/viewportRenderProfile'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { DEFAULT_SECTION_STATE, useSectionStore } from '@/stores/sectionStore'
import { seedSolvedAssemblyParts } from '@/testing/assemblySolve'
import type { PartResult } from '@/types/cad'

interface SceneControllerProps {
  cameraRef: { current: THREE.Camera | null }
  onUserCameraMove?: () => void
  onReady?: () => void
}

const h = vi.hoisted(() => ({
  invalidate: vi.fn(),
  canvasProps: null as Record<string, unknown> | null,
  sceneControllerProps: null as SceneControllerProps | null,
  gizmoProps: null as { onRequestRender?: () => void } | null,
  overlapProps: null as { invalidate?: () => void } | null,
  msaaProps: null as { kind?: string } | null,
  frameFitProps: null as { onFrame?: () => void } | null,
  contextCanvas: null as HTMLCanvasElement | null,
  gl: null as Record<string, unknown> | null,
  state: null as Record<string, unknown> | null,
}))

vi.mock('@react-three/fiber', () => {
  const domElement = document.createElement('canvas')
  h.contextCanvas = domElement
  const gl = { domElement, localClippingEnabled: false, toneMappingExposure: 1 }
  h.gl = gl
  const state = {
    camera: {},
    gl,
    scene: {},
    invalidate: h.invalidate,
    size: { width: 0, height: 0 },
  }
  h.state = state
  return {
    Canvas: ({ children, onCreated, ...props }: { children: React.ReactNode; onCreated?: (s: unknown) => void } & Record<string, unknown>) => {
      h.canvasProps = props
      useEffect(() => { onCreated?.({ gl, scene: state.scene }) }, [onCreated])
      return <div data-testid="canvas">{children}</div>
    },
    useFrame: () => {},
    useThree: (selector?: (state: Record<string, unknown>) => unknown) => (selector ? selector(state) : state),
  }
})

vi.mock('@react-three/drei', () => ({
  OrthographicCamera: () => null,
  Line: () => null,
  Text: () => null,
  Environment: () => null,
}))

vi.mock('../MsaaRender', () => ({
  MsaaRender: (props: { kind?: string }) => {
    h.msaaProps = props
    return null
  },
}))
vi.mock('../FrameFit', () => ({
  default: (props: { onFrame?: () => void }) => {
    h.frameFitProps = props
    return null
  },
}))
vi.mock('../ShaderWarmup', () => ({ default: () => null }))
vi.mock('../SceneController', () => ({
  default: (props: SceneControllerProps) => {
    h.sceneControllerProps = props
    props.cameraRef.current = testCamera
    return null
  },
}))
vi.mock('@/components/misc/CubeGizmo', () => ({
  CubeGizmoCanvas: (props: { onRequestRender?: () => void }) => {
    h.gizmoProps = props
    return null
  },
}))
vi.mock('@/components/Geometry3D/SectionOverlapCap', () => ({
  default: (props: { invalidate?: () => void }) => {
    h.overlapProps = props
    return null
  },
}))
vi.mock('@/picking/IdPickingDriver', () => ({ default: () => null }))
vi.mock('../IdDebugOverlay', () => ({ default: () => null }))
vi.mock('../EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1 }))
vi.mock('../SectionPlaneHandle', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/FlipAxisGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({ default: () => null }))

function partsWithVertices(): Record<string, PartResult> {
  return {
    body1: {
      id: 'body1',
      created_by: 'p1',
      modified_by: [],
      mesh: {
        vertices: new Float32Array([-5, -5, -5, 5, 5, 5]),
        faces: new Uint32Array([0, 1, 2]),
      },
    } as unknown as PartResult,
  }
}

const testCamera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
testCamera.position.set(20, 20, 100)
testCamera.zoom = 80
testCamera.updateProjectionMatrix()
testCamera.updateMatrixWorld()

function mountViewport() {
  const ref = createRef<AssemblyViewportHandle>()
  const view = render(<AssemblyViewport ref={ref} />)
  return { ref, view }
}

beforeEach(() => {
  h.invalidate.mockClear()
  h.canvasProps = null
  h.sceneControllerProps = null
  h.gizmoProps = null
  h.overlapProps = null
  h.msaaProps = null
  h.frameFitProps = null
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.getState().resetTransientAssemblyState()
  useViewOptionsStore.setState({ shading: true, brightness: 1 })
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
})

describe('AssemblyViewport demand rendering', () => {
  it('renders its Canvas on demand with the shared GL profile and draws its first frame on mount', () => {
    mountViewport()
    expect(h.canvasProps?.frameloop).toBe('demand')
    expect(h.canvasProps?.gl).toEqual(VIEWPORT_CANVAS_GL)
    const gl = h.canvasProps?.gl as { antialias?: boolean; logarithmicDepthBuffer?: boolean; alpha?: boolean; stencil?: boolean }
    expect(gl.antialias).toBe(false)
    expect(gl.logarithmicDepthBuffer).toBe(true)
    expect(gl.alpha).toBe(true)
    expect(gl.stencil).toBe(true)
    expect(h.invalidate).toHaveBeenCalled()
  })

  it('mounts the shared presenter, frame-fit and demand heartbeat on the assembly Canvas', () => {
    mountViewport()
    expect(h.msaaProps?.kind).toBe('assembly')
    expect(typeof h.frameFitProps?.onFrame).toBe('function')
    expect(h.sceneControllerProps?.onUserCameraMove).toBeTypeOf('function')
  })

  it('requests a frame when a store that feeds the scene changes', () => {
    mountViewport()
    h.invalidate.mockClear()

    act(() => { useAssemblyStore.getState().setHoveredEntity('P|0|face|0') })

    expect(h.invalidate).toHaveBeenCalled()
    act(() => { useAssemblyStore.getState().setHoveredEntity(null) })
  })

  it('adds no frame of its own when the tree merely re-renders', () => {
    const { view } = mountViewport()
    h.invalidate.mockClear()

    view.rerender(<AssemblyViewport />)

    expect(h.invalidate).not.toHaveBeenCalled()
  })

  it('stops requesting frames after unmount', () => {
    const { view } = mountViewport()
    view.unmount()
    h.invalidate.mockClear()

    act(() => { useAssemblyStore.getState().setHoveredEntity('P|0|face|0') })

    expect(h.invalidate).not.toHaveBeenCalled()
    act(() => { useAssemblyStore.getState().setHoveredEntity(null) })
  })

  it('requests a frame when the GL context comes back', () => {
    mountViewport()
    h.invalidate.mockClear()

    act(() => { h.contextCanvas!.dispatchEvent(new Event('webglcontextrestored')) })

    expect(h.invalidate).toHaveBeenCalled()
  })

  it('RenderOnce asks for a frame on mount, which is how the settled HDR reaches the canvas', () => {
    h.invalidate.mockClear()

    render(<RenderOnce />)

    expect(h.invalidate).toHaveBeenCalled()
  })

  it('routes the scene exposure, Home fit, cube gizmo and uniform-write frame requests to the Canvas invalidate', () => {
    seedSolvedAssemblyParts(partsWithVertices())
    const { ref } = mountViewport()
    h.invalidate.mockClear()

    // A renderer exposure write is outside React.
    act(() => { useViewOptionsStore.getState().setBrightness(1.4) })
    expect(h.invalidate).toHaveBeenCalled()
    expect(h.gl?.toneMappingExposure).toBe(1.4)

    // Home moves the camera synchronously outside React.
    h.invalidate.mockClear()
    act(() => { ref.current!.homeView() })
    expect(h.invalidate).toHaveBeenCalled()

    // The orientation cube asks for its own frame.
    h.invalidate.mockClear()
    act(() => { h.gizmoProps!.onRequestRender!() })
    expect(h.invalidate).toHaveBeenCalled()

    // A cap material's uniform write asks for its owning viewport's frame.
    h.invalidate.mockClear()
    act(() => { h.overlapProps!.invalidate!() })
    expect(h.invalidate).toHaveBeenCalled()
  })
})
