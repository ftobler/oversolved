// The reported bug (bug-anchor-orbs-stale-pose): a mate pick snapped a part and
// deferred its solve, the meshes rode the settling offset, but the anchor balls
// stayed at the last solve's pose, a loose cluster where the part used to be.
// The viewport now poses part-local anchors at the drawn pose, so the committed
// orbs, their display rings, the hover orbs and the roll guide sit on the part
// the user sees. Display only: no raycast, no pick ids.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useEffect } from 'react'
import { render, fireEvent, act } from '@testing-library/react'
import { FACE_LAYER_NAME } from '@/picking'

const KEY_A = 'p1|0|face|0'
const KEY_B = 'p2|0|face|0'
const REF_A = { part: 'p1', anchor: 'a1' }
const REF_B = { part: 'p2', anchor: 'b1' }

const { pipeline, fakeGl } = vi.hoisted(() => {
  const canvas = {
    width: 64,
    height: 64,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 64, bottom: 64, width: 64, height: 64, toJSON() { return {} } }),
  }
  return {
    pipeline: {
      resolveAllSync: vi.fn(() => [] as unknown[]),
      isDirty: vi.fn(() => false),
      isDisposed: () => false,
    },
    fakeGl: { domElement: canvas },
  }
})

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children: unknown; onCreated?: (s: unknown) => void }) => {
    useEffect(() => { onCreated?.({ gl: fakeGl, scene: {} }) }, [onCreated])
    return children as React.ReactNode
  },
  useFrame: () => {},
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = { camera: null, gl: fakeGl, scene: {}, invalidate: () => {}, size: { width: 0, height: 0 } }
    return selector ? selector(state) : state
  },
}))
vi.mock('@react-three/drei', () => ({ Environment: () => null }))
vi.mock('@/picking/IdPickingDriver', () => ({
  default: function IdPickingDriverStub({ onReady }: { onReady?: (p: unknown) => void }) {
    useEffect(() => { onReady?.(pipeline) }, [onReady])
    return null
  },
}))
vi.mock('@/components/Viewport/SceneController', () => ({ default: () => null }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1 }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
// The drawn orbs as data: key, world point and the display frame's arms. The
// Shift-latched click test (`orbAtCursor`) reads this same orb array, so a point
// here is also where a click finds the orb.
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({
  default: ({ gizmos }: { gizmos: { key: string; point: number[]; axes: number[][] }[] }) => (
    <div
      data-testid="anchor-orbs"
      data-orbs={JSON.stringify(gizmos.map(g => ({ key: g.key, point: g.point, axes: g.axes })))}
    />
  ),
}))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({
  default: ({ spec }: { spec: { point: number[] } | null }) => (
    <div data-testid="roll-guide" data-point={spec ? JSON.stringify(spec.point) : ''} />
  ),
}))
vi.mock('@/components/Viewport/assembly/FlipAxisGizmo', () => ({
  default: ({ axis, lit }: { axis: { point: number[]; direction: number[] }; lit: boolean }) => (
    <div data-testid="flip-axis" data-axis={JSON.stringify(axis)} data-lit={String(lit)} />
  ),
}))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({ default: () => null }))

import AssemblyViewport from '../AssemblyViewport'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { appendMate, mateFeatures } from '@/utils/assemblyMutations'
import type { AssemblyDoc, MateFeatureDef, Transform3D } from '@/types/cad'
import {
  IDENTITY_TRANSFORM, makeTransform, quatFromAxisAngle, rotateVector, transformQuat, type Vec3,
} from '@/utils/transform3d'
import { deriveAnchorFrame } from '@/utils/anchorGizmos'
import { installPointerEventStub } from '@/testing/pointerEventStub'

installPointerEventStub('')

const DEG = Math.PI / 180

const LOCAL_ANCHORS = {
  p1: { a1: { kind: 'plane' as const, point: [0, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number], x_axis: [0, 1, 0] as [number, number, number] } },
  p2: { b1: { kind: 'plane' as const, point: [1, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number], x_axis: [0, 1, 0] as [number, number, number] } },
}

// The last solve left both parts at the origin; p2's snap then lifted it 10 mm
// and turned it a quarter about +Z, as an offset the deferred solve still owes.
const SNAP_OFFSET: Transform3D = makeTransform([0, 0, 10], quatFromAxisAngle([0, 0, 1], 90 * DEG))

function fixedPair(): AssemblyDoc {
  return appendMate({ kind: 'assembly', features: [] }, 'fixed', 'm1', { ref_a: REF_A, ref_b: REF_B })
}

interface DrawnOrb { key: string; point: number[]; axes: number[][] }

function drawnOrbs(container: HTMLElement): DrawnOrb[] {
  const raw = container.querySelector<HTMLElement>('[data-testid="anchor-orbs"]')?.dataset.orbs
  return raw ? JSON.parse(raw) as DrawnOrb[] : []
}

function orb(container: HTMLElement, key: string): DrawnOrb {
  const found = drawnOrbs(container).find(o => o.key === key)
  expect(found).toBeDefined()
  return found!
}

function expectVec(actual: readonly number[] | undefined, expected: readonly number[]): void {
  expect(actual).toBeDefined()
  for (let i = 0; i < 3; i++) expect(actual![i]).toBeCloseTo(expected[i], 9)
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  pipeline.resolveAllSync.mockReset()
  pipeline.resolveAllSync.mockImplementation(() => [])
  pipeline.isDirty.mockReset()
  pipeline.isDirty.mockImplementation(() => false)

  const store = useAssemblyStore.getState()
  store.setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  store.setActiveMateField(null)
  store.clearHover()
  store.setHoveredEntity(null)
  store.clearSelection()
  store.selectMate(null)
  const doc = fixedPair()
  store.setSnapshot({
    ...useAssemblyStore.getState(),
    doc,
    mates: mateFeatures(doc),
    entityMateRefs: { [KEY_A]: [REF_A], [KEY_B]: [REF_B] },
    localAnchors: LOCAL_ANCHORS,
    anchorDescriptors: {},
    transforms: { p1: IDENTITY_TRANSFORM, p2: IDENTITY_TRANSFORM },
  })
  // View state the snapshot does not own: an earlier test's offset must not leak.
  useAssemblyStore.setState({ settlingOffsets: {} })
  useAssemblyStore.getState().selectMate('m1')
  useAssemblyStore.getState().openMateEditor('m1')
})

function settleP2(): void {
  act(() => { useAssemblyStore.setState({ settlingOffsets: { p2: SNAP_OFFSET } }) })
}

describe('AssemblyViewport anchors follow the drawn pose', () => {
  it('draws a settling part\'s committed orb where the part is drawn', () => {
    const { container } = render(<AssemblyViewport />)
    expectVec(orb(container, 'p2|b1').point, [1, 0, 0])
    settleP2()
    // The quarter turn carries the local (1, 0, 0) to (0, 1, 0), lifted 10.
    expectVec(orb(container, 'p2|b1').point, [0, 1, 10])
    // The unmoved part's orb stays put.
    expectVec(orb(container, 'p1|a1').point, [0, 0, 0])
  })

  it('turns the settling part\'s display rings with the drawn part', () => {
    const { container } = render(<AssemblyViewport />)
    const before = orb(container, 'p2|b1').axes
    settleP2()
    const after = orb(container, 'p2|b1').axes
    // The secondary arms come from the part basis, which now carries the
    // quarter turn: the frame is the one derived from the DRAWN basis.
    const q = transformQuat(SNAP_OFFSET)
    const drawnBasis: Vec3[] = [rotateVector(q, [1, 0, 0]), rotateVector(q, [0, 1, 0]), rotateVector(q, [0, 0, 1])]
    const expected = deriveAnchorFrame([0, 0, 1], drawnBasis)
    for (let i = 0; i < 3; i++) expectVec(after[i], expected[i])
    expect(after[1]).not.toEqual(before[1])
  })

  it('draws a hovered orb of the settling part at its drawn point', () => {
    const { container } = render(<AssemblyViewport />)
    settleP2()
    act(() => { useAssemblyStore.getState().setActiveMateField({ featureId: 'm1', field: 'ref_b' }) })
    pipeline.resolveAllSync.mockImplementation(() => [{ layer: FACE_LAYER_NAME, entityKey: KEY_B }])
    const root = container.firstElementChild as HTMLElement
    act(() => { fireEvent.pointerMove(root, { clientX: 32, clientY: 32, buttons: 0 }) })
    expect(drawnOrbs(container).filter(o => o.key === 'p2|b1')).toHaveLength(1)
    expectVec(orb(container, 'p2|b1').point, [0, 1, 10])
  })

  it('moves the roll guide with a settling ref_a part', () => {
    const doc = appendMate({ kind: 'assembly', features: [] }, 'fixed', 'm1', { ref_a: REF_B, ref_b: REF_A })
    act(() => {
      const store = useAssemblyStore.getState()
      store.setSnapshot({ ...store, doc, mates: mateFeatures(doc) })
    })
    const { container } = render(<AssemblyViewport />)
    const guide = () => JSON.parse(container.querySelector<HTMLElement>('[data-testid="roll-guide"]')!.dataset.point!) as number[]
    expectVec(guide(), [1, 0, 0])
    settleP2()
    expectVec(guide(), [0, 1, 10])
  })
})

describe('AssemblyViewport flip axis', () => {
  const flipAxis = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[data-testid="flip-axis"]')

  function showMate(kind: MateFeatureDef['kind'], id = 'm1'): void {
    const doc = appendMate({ kind: 'assembly', features: [] }, kind, id, { ref_a: REF_A, ref_b: REF_B })
    act(() => {
      const store = useAssemblyStore.getState()
      store.setSnapshot({ ...store, doc, mates: mateFeatures(doc) })
    })
  }

  it('draws through B\'s anchor for a fixed and a sliding mate, not for a free roll', () => {
    const { container } = render(<AssemblyViewport />)
    for (const kind of ['fixed', 'sliding'] as const) {
      showMate(kind)
      const axis = JSON.parse(flipAxis(container)!.dataset.axis!) as { point: number[]; direction: number[] }
      expectVec(axis.point, [1, 0, 0])
      expectVec(axis.direction, [0, 1, 0])
    }
    showMate('sliding_rotating')
    expect(flipAxis(container)).toBeNull()
  })

  it('follows the drawn part through a settle', () => {
    const { container } = render(<AssemblyViewport />)
    settleP2()
    const axis = JSON.parse(flipAxis(container)!.dataset.axis!) as { point: number[]; direction: number[] }
    expectVec(axis.point, [0, 1, 10])
    expectVec(axis.direction, [-1, 0, 0])
  })

  it('draws neither mark when Reference A is a point without an axis', () => {
    const store = useAssemblyStore.getState()
    const a1 = { ...LOCAL_ANCHORS.p1.a1, kind: 'point' as const }
    store.setSnapshot({ ...store, localAnchors: { ...LOCAL_ANCHORS, p1: { a1 } } })
    const { container } = render(<AssemblyViewport />)
    expect(flipAxis(container)).toBeNull()
    expect(container.querySelector<HTMLElement>('[data-testid="roll-guide"]')!.dataset.point).toBe('')
  })

  it('draws for a mate that is only selected, and for none once neither holds', () => {
    act(() => { useAssemblyStore.getState().closeEditor() })
    act(() => { useAssemblyStore.getState().selectMate('m1') })
    const { container } = render(<AssemblyViewport />)
    expect(flipAxis(container)).not.toBeNull()
    act(() => { useAssemblyStore.getState().selectMate(null) })
    expect(flipAxis(container)).toBeNull()
  })

  it('stays on the open mate when another row is selected', () => {
    let doc = fixedPair()
    doc = appendMate(doc, 'fixed', 'm2', { ref_a: REF_B, ref_b: REF_A })
    act(() => {
      const store = useAssemblyStore.getState()
      store.setSnapshot({ ...store, doc, mates: mateFeatures(doc) })
      store.selectMate('m2')
    })
    expect(useAssemblyStore.getState().editingSubject).toEqual({ kind: 'mate', id: 'm1' })
    const { container } = render(<AssemblyViewport />)
    expectVec((JSON.parse(flipAxis(container)!.dataset.axis!) as { point: number[] }).point, [1, 0, 0])
  })

  it('brightens only while the open card\'s Flip row is active', () => {
    const { container } = render(<AssemblyViewport />)
    expect(flipAxis(container)!.dataset.lit).toBe('false')
    act(() => { useAssemblyStore.getState().setFlipRowMate('m1') })
    expect(flipAxis(container)!.dataset.lit).toBe('true')
    act(() => { useAssemblyStore.getState().setFlipRowMate(null) })
    expect(flipAxis(container)!.dataset.lit).toBe('false')
  })
})
