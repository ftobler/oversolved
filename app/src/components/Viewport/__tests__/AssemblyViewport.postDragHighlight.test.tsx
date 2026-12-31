// The ID pick buffer must describe the drawn pose, not the pose the last solve
// baked, or a click in the settle window lands on the wrong entity. The viewport
// wires the offset helper to both the ID layers and the selection highlight, so
// this pins that wiring with the R3F mocks the other viewport tests use.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useEffect } from 'react'
import { act, render } from '@testing-library/react'

const captured = vi.hoisted(() => ({
  pickBodies: undefined as unknown,
  highlightBodies: undefined as unknown,
}))

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children: unknown; onCreated?: (s: unknown) => void }) => {
    useEffect(() => { onCreated?.({ gl: { domElement: document.createElement('canvas') }, scene: {} }) }, [onCreated])
    return children as React.ReactNode
  },
  useFrame: () => {},
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = { camera: null, gl: { domElement: document.createElement('canvas') }, scene: {}, invalidate: () => {}, size: { width: 0, height: 0 } }
    return selector ? selector(state) : state
  },
}))
vi.mock('@react-three/drei', () => ({ Environment: () => null }))
vi.mock('@/picking/IdPickingDriver', () => ({ default: () => null }))
vi.mock('@/components/Viewport/SceneController', () => ({ default: () => null }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1 }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({
  default: function AssemblyPickLayersMock({ parts }: { parts: unknown }) {
    useEffect(() => { captured.pickBodies = parts }, [parts])
    return null
  },
}))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({
  default: function AssemblySelectionHighlightMock({ pickParts }: { pickParts: unknown }) {
    useEffect(() => { captured.highlightBodies = pickParts }, [pickParts])
    return <div data-testid="assembly-selection-highlight" />
  },
}))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({ default: () => null }))

import AssemblyViewport from '../AssemblyViewport'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { seedSolvedAssemblyParts } from '@/testing/assemblySolve'
import type { AssemblyPickPart } from '@/utils/assemblyPick'
import type { PartInstance, PartResult } from '@/types/cad'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'

const instance = (handle: string, visible?: boolean): PartInstance => ({
  handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: IDENTITY_TRANSFORM,
  ...(visible !== undefined && { visible }),
})

const solvedPart = (handle: string, index = 0, leafPath?: string): PartResult => ({
  id: `${handle}:body_${index}`,
  created_by: handle,
  modified_by: [],
  mesh: { vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), faces: new Uint32Array([0, 1, 2]) },
  ...(leafPath !== undefined && { leaf_path: leafPath }),
})

function pickPart(handle = 'p1', index = 0): AssemblyPickPart {
  return {
    handle,
    partKey: `${handle}:body_${index}`,
    faces: {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      triangleToFace: new Uint32Array([0]),
      faceQueries: ['f0'],
    },
    edges: null,
    vertices: null,
    faceBoundaries: null,
  }
}

beforeEach(() => {
  captured.pickBodies = undefined
  captured.highlightBodies = undefined
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.setState({
    pickGeometry: [], pickGeometryPose: {}, transforms: {}, settlingOffsets: {},
    instances: [instance('p1')],
    entitySelection: new Set(),
  } as never)
  seedSolvedAssemblyParts({ 'p1:body_0': solvedPart('p1') })
})

describe('AssemblyViewport drawn pick geometry', () => {
  it('offsets the pick layers and the highlight onto the settling pose', () => {
    const part = pickPart()
    useAssemblyStore.setState({
      pickGeometry: [part],
      pickGeometryPose: { p1: IDENTITY_TRANSFORM },
      transforms: { p1: IDENTITY_TRANSFORM },
      settlingOffsets: { p1: { ...IDENTITY_TRANSFORM, tx: 3 } },
    } as never)

    render(<AssemblyViewport />)

    const parts = captured.pickBodies as AssemblyPickPart[]
    expect(parts).toHaveLength(1)
    expect(parts[0].faces!.positions[0]).toBeCloseTo(3, 9)
    expect(captured.highlightBodies).toBe(parts)
  })

  it('hands the baked body straight through at rest (identity offset, no churn)', () => {
    const part = pickPart()
    useAssemblyStore.setState({
      pickGeometry: [part],
      pickGeometryPose: { p1: IDENTITY_TRANSFORM },
      transforms: { p1: IDENTITY_TRANSFORM },
    } as never)

    render(<AssemblyViewport />)

    const parts = captured.pickBodies as AssemblyPickPart[]
    expect(parts[0]).toBe(part)
    expect(captured.highlightBodies).toBe(parts)
  })

  it('mounts the selection highlight in the plain settled state', () => {
    const { queryByTestId } = render(<AssemblyViewport />)
    expect(queryByTestId('assembly-selection-highlight')).not.toBeNull()
  })
})

// What is drawn is what can be picked. The eye runs no solve, so the baked pick
// geometry stays as it was and the pick layers alone follow the drawn set.
describe('AssemblyViewport hidden parts', () => {
  const setInstances = (instances: PartInstance[]) => act(() => {
    const store = useAssemblyStore.getState()
    store.setSnapshot({ ...store, instances })
  })
  const picked = () => captured.pickBodies as AssemblyPickPart[]

  it('takes a hidden part out of the pick layers and puts the same object back', () => {
    const [a, b] = [pickPart('p1'), pickPart('p2')]
    useAssemblyStore.setState({
      pickGeometry: [a, b],
      instances: [instance('p1'), instance('p2')],
    })
    seedSolvedAssemblyParts({ 'p1:body_0': solvedPart('p1'), 'p2:body_0': solvedPart('p2') })
    render(<AssemblyViewport />)
    expect(picked()).toEqual([a, b])

    setInstances([instance('p1', false), instance('p2')])
    expect(picked()).toHaveLength(1)
    expect(picked()[0]).toBe(b)
    // A selected or edited mate still outlines its reference on a hidden part.
    expect(captured.highlightBodies).toEqual([a, b])

    setInstances([instance('p1', true), instance('p2')])
    expect(picked()[0]).toBe(a)
    expect(picked()[1]).toBe(b)
  })

  it('takes every body of a hidden sub-assembly out and keeps the other parts', () => {
    const [left, right, other] = [pickPart('sub', 0), pickPart('sub', 1), pickPart('p1')]
    useAssemblyStore.setState({
      pickGeometry: [left, right, other],
      instances: [instance('sub'), instance('p1')],
    })
    seedSolvedAssemblyParts({ 'p1:body_0': solvedPart('p1'), 'sub:body_0': solvedPart('sub', 0, 'left'), 'sub:body_1': solvedPart('sub', 1, 'right') })
    render(<AssemblyViewport />)

    setInstances([instance('sub', false), instance('p1')])
    expect(picked()).toHaveLength(1)
    expect(picked()[0]).toBe(other)

    setInstances([instance('sub', true), instance('p1')])
    expect(picked()[0]).toBe(left)
    expect(picked()[1]).toBe(right)
  })
})
