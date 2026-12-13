// @vitest-environment jsdom
/**
 * The frame a sketch draws on must outlive one solve's result. The optimistic
 * prune removes geometry so stale lines stay off screen between an edit and its
 * solve; it must not take the sketch's frame with it, or a face sketch springs
 * back to Front for the solve's duration. A result without a transform (an
 * exception, a suppressed sketch) likewise leaves the last frame in place.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const { mockSolveLocally } = vi.hoisted(() => ({ mockSolveLocally: vi.fn() }))

vi.mock('@/kernel/worker/solverClient', () => ({ solveViaWorker: mockSolveLocally, cancelSolver: vi.fn() }))
vi.mock('@/utils/geometry/geometryMapping', () => ({ unflattenGeometry: vi.fn().mockReturnValue({}) }))
vi.mock('@/stores/solverStore', () => ({
  useSolverStore: { getState: () => ({ setIsSolving: vi.fn(), setOnCancelSolve: vi.fn(), onCancelSolve: null }) },
}))

import { useSolver } from '@/hooks/useSolver'
import { sketchFrame } from '@/utils/geometry/sketchFrame'
import { pruneSolveResults } from '@/utils/yamlMutations/solveResults'
import { editorState } from '@/stores/editorState'
import type { PartDoc, PartResult, PlaneTransform, Mutation } from '@/types/cad'

const FACE: PlaneTransform = {
  rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  origin: [3, 0, 10],
}

const FACE_QUERY = '?1;@sketch0abc:flatface'

function makeDoc(featureIds = ['sk1', 'ex1']): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: featureIds.map(id => (
      id === 'sk1'
        ? { id, kind: 'sketch', plane: FACE_QUERY, initial: {} }
        : { id, kind: 'extrude', extrude: { sketch: ['$sk1'], distance: 10 } }
    )),
  } as PartDoc
}

function setupHook(uuid: string | undefined = undefined) {
  const docRef = { current: makeDoc() }
  const { result, rerender } = renderHook(
    ({ id }: { id: string | undefined }) => useSolver(id, {}, docRef, vi.fn()),
    { initialProps: { id: uuid } },
  )
  return { result, rerender, docRef }
}

async function solveWith(
  result: ReturnType<typeof setupHook>['result'],
  featureResults: Record<string, unknown>,
  doc: PartDoc = makeDoc(),
) {
  mockSolveLocally.mockResolvedValue({
    solve_ms: 0,
    result: featureResults,
    bodies: {} as Record<string, PartResult>,
    _build_state: null,
  })
  await act(async () => { await result.current.reSolve(doc) })
}

describe('useSolver frame memory', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    editorState.getState().setRollbackPosition(null)
    editorState.getState().setEditingFeatureId(null)
    editorState.getState().setPickBoundary(null)
  })

  it('records the frame an applied solve carries, with the plane it was solved for', async () => {
    const { result } = setupHook()
    await solveWith(result, {
      sk1: { status: 'ok', geometry: {}, plane_transform: FACE, originLocal: [4, -2] },
    })
    expect(result.current.sketchFrames.sk1).toEqual({
      plane_transform: FACE,
      originLocal: [4, -2],
      plane: FACE_QUERY,
    })
  })

  it('keeps the previous frame when a later solve has no transform', async () => {
    const { result } = setupHook()
    await solveWith(result, {
      sk1: { status: 'ok', geometry: {}, plane_transform: FACE, originLocal: [4, -2] },
    })
    await solveWith(result, { sk1: { status: 'exception', exception: 'a plane pick did not resolve' } })
    expect(result.current.sketchFrames.sk1).toEqual({
      plane_transform: FACE,
      originLocal: [4, -2],
      plane: FACE_QUERY,
    })
  })

  it('draws nothing after a re-pick to a failing plane', async () => {
    // The frame memory belongs to the old plane: re-picking to an edge and
    // failing must leave the sketch unplaced, not on the old face.
    const { result } = setupHook()
    await solveWith(result, {
      sk1: { status: 'ok', geometry: {}, plane_transform: FACE, originLocal: [4, -2] },
    })
    const edgeQuery = '?1;@sketch0abc:straightedge'
    const repicked = {
      ...makeDoc(),
      features: [{ id: 'sk1', kind: 'sketch', plane: edgeQuery, initial: {} }, { id: 'ex1', kind: 'extrude' }],
    } as PartDoc
    await solveWith(result, { sk1: { status: 'exception', exception: 'the plane pick, Edge of sketch 1, is an edge' } }, repicked)
    expect(result.current.sketchFrames.sk1.plane).toBe(FACE_QUERY)
    expect(sketchFrame(result.current.solveResults.sk1, result.current.sketchFrames.sk1, edgeQuery))
      .toBeUndefined()
  })

  it('drops the frame only when its feature leaves the document', async () => {
    const { result } = setupHook()
    await solveWith(result, {
      sk1: { status: 'ok', geometry: {}, plane_transform: FACE, originLocal: [4, -2] },
    })
    // The doc no longer has sk1: the frame has nothing left to place.
    await solveWith(result, { ex1: { status: 'ok', body_id: 'body_ex1' } }, makeDoc(['ex1']))
    expect(result.current.sketchFrames.sk1).toBeUndefined()
  })

  it('keeps a frame for a feature the solve did not report (beyond the bar)', async () => {
    const { result } = setupHook()
    await solveWith(result, {
      sk1: { status: 'ok', geometry: {}, plane_transform: FACE, originLocal: [4, -2] },
    })
    await solveWith(result, { ex1: { status: 'ok', body_id: 'body_ex1' } })
    expect(result.current.sketchFrames.sk1).toBeDefined()
  })

  it('keeps a frame across a rollback to 0 and forward again', async () => {
    const { result } = setupHook()
    await solveWith(result, {
      sk1: { status: 'ok', geometry: {}, plane_transform: FACE, originLocal: [4, -2] },
    })

    // Roll the bar to 0: the solve window has nothing to solve, but sk1 is still
    // in the document, so its frame must not be thrown away.
    act(() => { editorState.getState().setRollbackPosition(0) })
    await solveWith(result, {}, makeDoc())
    expect(result.current.solveResults).toEqual({})
    expect(result.current.sketchFrames.sk1).toEqual({
      plane_transform: FACE,
      originLocal: [4, -2],
      plane: FACE_QUERY,
    })

    // Roll forward: the frame is still there to place the sketch before its solve.
    act(() => { editorState.getState().setRollbackPosition(null) })
    await solveWith(result, { sk1: { status: 'exception' } }, makeDoc())
    expect(result.current.sketchFrames.sk1).toEqual({
      plane_transform: FACE,
      originLocal: [4, -2],
      plane: FACE_QUERY,
    })
  })

  it('clears the map on the empty-doc branch', async () => {
    const { result } = setupHook()
    await solveWith(result, {
      sk1: { status: 'ok', geometry: {}, plane_transform: FACE, originLocal: [4, -2] },
    })
    await solveWith(result, {}, { version: 1, kind: 'part', features: [] } as PartDoc)
    expect(result.current.sketchFrames).toEqual({})
  })

  it('clears the map on a document swap', async () => {
    const { result, rerender } = setupHook('doc-a')
    await solveWith(result, {
      sk1: { status: 'ok', geometry: {}, plane_transform: FACE, originLocal: [4, -2] },
    })
    rerender({ id: 'doc-b' })
    expect(result.current.sketchFrames).toEqual({})
  })

  it('keeps the frames when the optimistic prune drops the result', async () => {
    const { result } = setupHook()
    await solveWith(result, {
      sk1: { status: 'ok', geometry: {}, plane_transform: FACE, originLocal: [4, -2] },
    })
    const pruned = pruneSolveResults(
      { type: 'delete', targets: ['entity:sk1:l2'] } as Mutation,
      result.current.solveResults,
    )
    act(() => { result.current.setSolveResults(pruned.next) })
    expect(result.current.solveResults.sk1).toBeUndefined()
    expect(result.current.sketchFrames.sk1).toEqual({
      plane_transform: FACE,
      originLocal: [4, -2],
      plane: FACE_QUERY,
    })
  })
})
