import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import { useEffect } from 'react'
import * as THREE from 'three'
import Viewport from '@/components/Viewport'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { installPointerEventStub } from '@/testing/pointerEventStub'
import type { Feature, PartResult } from '@/types/cad'

installPointerEventStub('mouse')

const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, -1000, 1000)
const canvasElement = document.createElement('canvas')
canvasElement.width = 100
canvasElement.height = 100
Object.defineProperty(canvasElement, 'getBoundingClientRect', {
  value: () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0 }),
})
const gl = { domElement: canvasElement, localClippingEnabled: false } as unknown as THREE.WebGLRenderer
camera.position.set(0, 0, 100)
camera.lookAt(0, 0, 0)
camera.updateProjectionMatrix()
camera.updateMatrixWorld(true)

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children: React.ReactNode; onCreated?: (s: unknown) => void }) => {
    useEffect(() => {
      onCreated?.({ gl, scene: new THREE.Scene() })
    }, [onCreated])
    return <div data-testid="canvas">{children}</div>
  },
  useFrame: () => {},
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      camera,
      gl,
      scene: {},
      invalidate: () => {},
      size: { width: 100, height: 100 },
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
vi.mock('@/components/Geometry3D', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Geometry3D/Part3D', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Geometry3D/PreviewEdgeOverlay', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Geometry3D/SectionOverlapCap', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('@/components/dialogs/ContextMenuDialog', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/OriginMarker', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/ReferencePlane', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/UserDefinedPlane', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/IdPickReadout', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1, ENV_MAP_INTENSITY: 0, __esModule: true }))
vi.mock('@/components/Viewport/SceneController', () => ({
  default: (props: { cameraRef: { current: THREE.Camera | null } }) => {
    props.cameraRef.current = camera
    return null
  },
}))

const VERTEX_QUERY = '?1;@body_body1@u|v1:vertex'
const ipFeature = { id: 'ip1', kind: 'instance_pattern', instance_pattern: { targets: [] } } as unknown as Feature

function body(vertex: [number, number, number] = [5, 0, 0], query = VERTEX_QUERY): Record<string, PartResult> {
  return {
    body1: {
      id: 'body1',
      created_by: 'ex1',
      modified_by: [],
      mesh: { vertices: [vertex], faces: [], face_data: [], face_queries: [] },
      vertices: [vertex],
      vertex_queries: [query],
    } as unknown as PartResult,
  }
}

beforeEach(() => {
  usePartEditorStore.setState({
    features: [ipFeature],
    parts: body(),
    pickParts: {},
    worldStatus: 'full',
    visibleFeatures: new Set(['ip1']),
    visibleParts: new Set(['body1']),
    solveResults: {},
    otherSketches: {},
    doc: null as never,
  })
  useEditorState.setState({
    ghostMode: false,
    rollbackPosition: null,
    partColors: {},
    partStyle: {},
    activeSketchFeatureId: null,
    editingFeatureId: null,
    activePickField: null,
    normalSelection: new Set(),
    chipOwnedSelection: new Set(),
  })
  useViewOptionsStore.setState({ shading: true, edges: true })
})

describe('part viewport instance pattern checkerballs', () => {
  it('draws a body point site and the origin only while a point field is armed', () => {
    const inactive = render(<Viewport />)
    expect(inactive.container.querySelectorAll('mesh')).toHaveLength(0)

    act(() => {
      useSketchEditorStore.setState({
        activePickField: { featureId: 'ip1', field: 'targets', multi: true },
      })
    })
    const active = render(<Viewport />)
    expect(active.container.querySelectorAll('mesh')).toHaveLength(2)
  })

  it('clicks an orb through the normal selection path with the stored ref', () => {
    useSketchEditorStore.setState({
      activePickField: { featureId: 'ip1', field: 'targets', multi: true },
    })
    const { container } = render(<Viewport />)
    const root = container.firstElementChild!
    // The body vertex at (5, 0, 0) projects to x = 75, y = 50 in the 100px
    // orthographic frame (x = 5 in [-10, 10] -> NDC 0.5).
    fireEvent.pointerDown(root, { button: 0, clientX: 75, clientY: 50, pointerId: 1, isPrimary: true })
    expect(useSketchEditorStore.getState().normalSelection.has(VERTEX_QUERY)).toBe(true)
    // The trailing click is swallowed and leaves the pick standing.
    fireEvent.click(root, { button: 0, clientX: 75, clientY: 50 })
    expect(useSketchEditorStore.getState().normalSelection.has(VERTEX_QUERY)).toBe(true)

    fireEvent.pointerDown(root, { button: 0, clientX: 50, clientY: 50, pointerId: 2, isPrimary: true })
    expect(useSketchEditorStore.getState().normalSelection.has('@builtin_origin')).toBe(true)
  })

  it('cycles a coincident orb cluster so the origin is reachable beside a vertex at the origin', () => {
    const originVertex = '?1;@body_body1@u|v0:vertex'
    usePartEditorStore.setState({ parts: body([0, 0, 0], originVertex) })
    useSketchEditorStore.setState({
      activePickField: { featureId: 'ip1', field: 'targets', multi: true },
    })
    const { container } = render(<Viewport />)
    const root = container.firstElementChild!
    fireEvent.pointerDown(root, { button: 0, clientX: 50, clientY: 50, pointerId: 1, isPrimary: true })
    expect(useSketchEditorStore.getState().normalSelection.has(originVertex)).toBe(true)
    fireEvent.pointerDown(root, { button: 0, clientX: 50, clientY: 50, pointerId: 2, isPrimary: true })
    expect(useSketchEditorStore.getState().normalSelection.has('@builtin_origin')).toBe(true)
  })

  it('ignores a non-primary pointer press on an orb', () => {
    useSketchEditorStore.setState({
      activePickField: { featureId: 'ip1', field: 'targets', multi: true },
    })
    const { container } = render(<Viewport />)
    const root = container.firstElementChild!
    fireEvent.pointerDown(root, {
      button: 0, clientX: 75, clientY: 50, pointerId: 9, isPrimary: false,
    })
    expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
  })
})
