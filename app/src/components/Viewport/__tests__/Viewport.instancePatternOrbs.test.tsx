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
vi.mock('@/components/Viewport/CheckerballOrbs', () => ({
  default: ({ orbs, hoveredKey }: {
    orbs: { key: string; aimed?: boolean }[]
    hoveredKey?: string | null
  }) => (
    <div>
      {orbs.map(orb => (
        <span
          key={orb.key}
          data-orb={orb.key}
          data-hovered={orb.key === hoveredKey ? 'true' : 'false'}
          data-aimed={orb.aimed ? 'true' : 'false'}
        />
      ))}
    </div>
  ),
}))
vi.mock('@/components/Viewport/SceneController', () => ({
  default: (props: { cameraRef: { current: THREE.Camera | null } }) => {
    props.cameraRef.current = camera
    return null
  },
}))

const VERTEX_QUERY = '?1;@body_body1@u|v1:vertex'
const ipFeature = { id: 'ip1', kind: 'instance_pattern', instance_pattern: { targets: [] } } as unknown as Feature

function makePart(vertex: [number, number, number] = [5, 0, 0], query = VERTEX_QUERY): Record<string, PartResult> {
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

function orbKeys(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>('[data-orb]')]
    .map(el => el.dataset.orb!)
}

function hoveredOrbKey(container: HTMLElement): string | null {
  const el = container.querySelector<HTMLElement>('[data-hovered="true"]')
  return el?.dataset.orb ?? null
}

beforeEach(() => {
  usePartEditorStore.setState({
    features: [ipFeature],
    parts: makePart(),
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
    expect(orbKeys(inactive.container)).toHaveLength(0)

    act(() => {
      useSketchEditorStore.setState({
        activePickField: { featureId: 'ip1', field: 'targets', multi: true },
      })
    })
    const active = render(<Viewport />)
    expect(orbKeys(active.container)).toEqual([
      `body1:${VERTEX_QUERY}`,
      '@builtin_origin',
    ])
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
    usePartEditorStore.setState({ parts: makePart([0, 0, 0], originVertex) })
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

  it('points the hover cue at the orb the next click picks in a coincident cluster', () => {
    const originVertex = '?1;@body_body1@u|v0:vertex'
    const vertexKey = `body1:${originVertex}`
    usePartEditorStore.setState({ parts: makePart([0, 0, 0], originVertex) })
    useSketchEditorStore.setState({
      activePickField: { featureId: 'ip1', field: 'targets', multi: true },
    })
    const { container } = render(<Viewport />)
    const root = container.firstElementChild!
    fireEvent.pointerMove(root, { clientX: 50, clientY: 50, pointerId: 1, buttons: 0 })
    expect(hoveredOrbKey(container)).toBe(vertexKey)

    fireEvent.pointerDown(root, { button: 0, clientX: 50, clientY: 50, pointerId: 1, isPrimary: true })
    expect(useSketchEditorStore.getState().normalSelection.has(originVertex)).toBe(true)
    expect(hoveredOrbKey(container)).toBe('@builtin_origin')

    fireEvent.pointerMove(root, { clientX: 50, clientY: 50, pointerId: 1, buttons: 0 })
    expect(hoveredOrbKey(container)).toBe('@builtin_origin')
    fireEvent.pointerDown(root, { button: 0, clientX: 50, clientY: 50, pointerId: 2, isPrimary: true })
    expect(useSketchEditorStore.getState().normalSelection.has('@builtin_origin')).toBe(true)
    expect(hoveredOrbKey(container)).toBe(vertexKey)
  })

  it('resets the orb cycle on pointer leave, field change and disarm', () => {
    const originVertex = '?1;@body_body1@u|v0:vertex'
    const vertexKey = `body1:${originVertex}`
    usePartEditorStore.setState({ parts: makePart([0, 0, 0], originVertex) })
    useSketchEditorStore.setState({
      activePickField: { featureId: 'ip1', field: 'targets', multi: true },
    })
    const { container } = render(<Viewport />)
    const root = container.firstElementChild!

    // One click advances the cluster from the vertex to the origin.
    fireEvent.pointerDown(root, { button: 0, clientX: 50, clientY: 50, pointerId: 1, isPrimary: true })
    expect(hoveredOrbKey(container)).toBe('@builtin_origin')

    // Leaving the viewport clears the cue and the cycle.
    fireEvent.pointerLeave(root)
    expect(hoveredOrbKey(container)).toBeNull()
    fireEvent.pointerMove(root, { clientX: 50, clientY: 50, pointerId: 2, buttons: 0 })
    expect(hoveredOrbKey(container)).toBe(vertexKey)

    // Changing the active field resets it again.
    fireEvent.pointerDown(root, { button: 0, clientX: 50, clientY: 50, pointerId: 2, isPrimary: true })
    expect(hoveredOrbKey(container)).toBe('@builtin_origin')
    act(() => {
      useSketchEditorStore.setState({
        activePickField: { featureId: 'ip1', field: 'reference' },
      })
    })
    expect(hoveredOrbKey(container)).toBeNull()
    fireEvent.pointerMove(root, { clientX: 50, clientY: 50, pointerId: 3, buttons: 0 })
    expect(hoveredOrbKey(container)).toBe(vertexKey)

    // Disarming and re-arming the picker also starts from the nearest orb.
    fireEvent.pointerDown(root, { button: 0, clientX: 50, clientY: 50, pointerId: 3, isPrimary: true })
    act(() => {
      useSketchEditorStore.setState({ activePickField: null })
    })
    expect(orbKeys(container)).toEqual([])
    act(() => {
      useSketchEditorStore.setState({
        activePickField: { featureId: 'ip1', field: 'targets', multi: true },
      })
    })
    fireEvent.pointerMove(root, { clientX: 50, clientY: 50, pointerId: 4, buttons: 0 })
    expect(hoveredOrbKey(container)).toBe(vertexKey)
  })

  it('toggles a lone orb off on a second click', () => {
    useSketchEditorStore.setState({
      activePickField: { featureId: 'ip1', field: 'targets', multi: true },
    })
    const { container } = render(<Viewport />)
    const root = container.firstElementChild!
    fireEvent.pointerDown(root, { button: 0, clientX: 75, clientY: 50, pointerId: 1, isPrimary: true })
    expect(useSketchEditorStore.getState().normalSelection.has(VERTEX_QUERY)).toBe(true)
    fireEvent.pointerDown(root, { button: 0, clientX: 75, clientY: 50, pointerId: 2, isPrimary: true })
    expect(useSketchEditorStore.getState().normalSelection.has(VERTEX_QUERY)).toBe(false)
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

  it('offers the same point orbs while a transform target point field is armed', () => {
    const transformFeature = {
      id: 'tr1', kind: 'transform', transform: { bodies: [], kind: 'target' },
    } as unknown as Feature
    usePartEditorStore.setState({ features: [transformFeature], visibleFeatures: new Set(['tr1']) })
    act(() => {
      useSketchEditorStore.setState({
        activePickField: { featureId: 'tr1', field: 'translation_to', multi: false },
      })
    })
    const { container } = render(<Viewport />)
    expect(orbKeys(container)).toEqual([`body1:${VERTEX_QUERY}`, '@builtin_origin'])
    const root = container.firstElementChild!
    fireEvent.pointerDown(root, { button: 0, clientX: 50, clientY: 50, pointerId: 1, isPrimary: true })
    expect(useSketchEditorStore.getState().normalSelection.has('@builtin_origin')).toBe(true)
  })
})
