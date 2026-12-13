// @vitest-environment jsdom
/**
 * The frame stored on a sketch is its edit-time position, not its latest solve:
 * a solve requested while the sketch is open writes it, a solve requested after
 * the exit must not (even when the plane moved), and a sketch with no stored
 * frame is seeded once so an authored or imported document gets a guide. None
 * of these writes is a user edit, so no undo entry is involved (the session
 * test pins that side).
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
import { editorState } from '@/stores/editorState'
import type { PartDoc, PartResult, SketchFeature } from '@/types/cad'

type StoredFrame = NonNullable<SketchFeature['edit_frame']>

const FACE: StoredFrame = {
  rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  origin: [3, 0, 10],
}

const OTHER: StoredFrame = {
  rotation: [0, 1, 0, -1, 0, 0, 0, 0, 1],
  origin: [5, 5, 20],
}

const FACE_QUERY = '?1;@sketch0abc:flatface'

function makeDoc(editFrameB: StoredFrame = OTHER): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [
      { id: 'skA', kind: 'sketch', plane: FACE_QUERY, initial: {} },
      { id: 'skB', kind: 'sketch', plane: FACE_QUERY, initial: {}, edit_frame: editFrameB },
    ],
  }
}

function setupHook(doc: PartDoc) {
  const docRef: { current: PartDoc | null } = { current: doc }
  const setDoc = vi.fn((next: PartDoc | null | ((prev: PartDoc | null) => PartDoc | null)) => {
    docRef.current = typeof next === 'function' ? next(docRef.current) : next
  })
  const { result } = renderHook(() => useSolver(undefined, {}, docRef, setDoc))
  return { result, docRef, setDoc }
}

function response(result: Record<string, unknown>) {
  return { solve_ms: 0, result, bodies: {} as Record<string, PartResult>, _build_state: null }
}

function sketchResult(overrides: Record<string, unknown> = {}) {
  return { status: 'ok', geometry: {}, ...overrides }
}

function frameOf(doc: PartDoc | null, id: string): unknown {
  const feature = doc?.features?.find(candidate => candidate.id === id) as
    { edit_frame?: unknown } | undefined
  return feature?.edit_frame
}

beforeEach(() => {
  vi.clearAllMocks()
  editorState.getState().setRollbackPosition(null)
  editorState.getState().setEditingFeatureId(null)
  editorState.getState().setPickBoundary(null)
})

describe('useSolver edit-time frame', () => {
  it('a solve requested while sketch A is open writes A and leaves B alone', async () => {
    const { result, docRef } = setupHook(makeDoc())
    editorState.getState().setEditingFeatureId('skA')

    mockSolveLocally.mockResolvedValue(response({
      skA: sketchResult({ plane_transform: FACE }),
      skB: sketchResult({ plane_transform: FACE }),
    }))
    await act(async () => { await result.current.reSolve(docRef.current!) })

    expect(frameOf(docRef.current, 'skA')).toEqual(FACE)
    expect(frameOf(docRef.current, 'skB')).toEqual(OTHER)
  })

  it('a solve requested after the exit leaves the stored frame alone when the plane moved', async () => {
    const { result, docRef } = setupHook(makeDoc())
    editorState.getState().setEditingFeatureId('skA')
    mockSolveLocally.mockResolvedValue(response({
      skA: sketchResult({ plane_transform: FACE }),
      skB: sketchResult({ plane_transform: FACE }),
    }))
    await act(async () => { await result.current.reSolve(docRef.current!) })
    expect(frameOf(docRef.current, 'skA')).toEqual(FACE)

    // The upstream face moved while the sketch was closed: the solve carries a
    // new frame, but the guide stays at the position the user last edited.
    editorState.getState().setEditingFeatureId(null)
    mockSolveLocally.mockResolvedValue(response({
      skA: sketchResult({ plane_transform: OTHER }),
      skB: sketchResult({ plane_transform: OTHER }),
    }))
    await act(async () => { await result.current.reSolve(docRef.current!) })

    expect(frameOf(docRef.current, 'skA')).toEqual(FACE)
    expect(frameOf(docRef.current, 'skB')).toEqual(OTHER)
  })

  it('a solve requested during the edit but applied after the exit still writes', async () => {
    const { result, docRef } = setupHook(makeDoc())
    editorState.getState().setEditingFeatureId('skA')

    let land!: (value: unknown) => void
    mockSolveLocally.mockReturnValue(new Promise(resolve => { land = resolve }))
    let pending!: Promise<void>
    act(() => { pending = result.current.reSolve(docRef.current!) })
    // The exit happens while the solve is in flight; the request-time id, not
    // the apply-time store, decides whether the write is an edit's.
    editorState.getState().setEditingFeatureId(null)
    land(response({ skA: sketchResult({ plane_transform: FACE }), skB: sketchResult({ plane_transform: FACE }) }))
    await act(async () => { await pending })

    expect(frameOf(docRef.current, 'skA')).toEqual(FACE)
  })

  it('seeds an absent frame from any resolving solve, and never overwrites a present one', async () => {
    // skA has no frame and no edit is open: the first solve seeds it.
    const { result, docRef } = setupHook(makeDoc())
    mockSolveLocally.mockResolvedValue(response({
      skA: sketchResult({ plane_transform: FACE }),
      skB: sketchResult({ plane_transform: FACE }),
    }))
    await act(async () => { await result.current.reSolve(docRef.current!) })
    expect(frameOf(docRef.current, 'skA')).toEqual(FACE)
    // skB already had one; the seed rule leaves it untouched outside an edit.
    expect(frameOf(docRef.current, 'skB')).toEqual(OTHER)

    mockSolveLocally.mockResolvedValue(response({
      skA: sketchResult({ plane_transform: OTHER }),
      skB: sketchResult({ plane_transform: OTHER }),
    }))
    await act(async () => { await result.current.reSolve(docRef.current!) })
    expect(frameOf(docRef.current, 'skA')).toEqual(FACE)
    expect(frameOf(docRef.current, 'skB')).toEqual(OTHER)
  })

  it('an exact-equal frame does not mint a new document object', async () => {
    const { result, docRef, setDoc } = setupHook(makeDoc(FACE))
    editorState.getState().setEditingFeatureId('skB')
    const before = docRef.current

    mockSolveLocally.mockResolvedValue(response({
      skA: sketchResult({ plane_transform: FACE }),
      skB: sketchResult({ plane_transform: FACE }),
    }))
    await act(async () => { await result.current.reSolve(docRef.current!) })

    // skA is seeded (a first write); a second identical solve writes nothing at
    // all, which is the no-dirty-doc case.
    const afterSeed = docRef.current
    mockSolveLocally.mockResolvedValue(response({
      skA: sketchResult({ plane_transform: FACE }),
      skB: sketchResult({ plane_transform: FACE }),
    }))
    await act(async () => { await result.current.reSolve(docRef.current!) })

    expect(docRef.current).toBe(afterSeed)
    expect(docRef.current).not.toBe(before)
    expect(setDoc).toHaveBeenCalledTimes(1)
  })
})
