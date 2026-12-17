// @vitest-environment jsdom
/**
 * The solve seam clears `selectedPicks` and the hover identity only when the
 * meshes changed: a re-tessellation can shift a pickKey's positional index onto
 * a different primitive. A clean rebuild whose bodies reuse every `mesh_rev` (a
 * visibility toggle) keeps the user's picks and hover. Click-select and
 * hover-highlight are one mechanism, and the face-normal readout fields are left
 * alone (they re-resolve on the next hover).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const { mockSolveViaWorker } = vi.hoisted(() => ({ mockSolveViaWorker: vi.fn() }))

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: mockSolveViaWorker,
  cancelSolver: vi.fn(),
}))
vi.mock('@/utils/geometry/geometryMapping', () => ({ unflattenGeometry: vi.fn().mockReturnValue({}) }))
vi.mock('@/stores/solverStore', () => ({
  useSolverStore: { getState: () => ({ setIsSolving: vi.fn(), setOnCancelSolve: vi.fn(), onCancelSolve: null }) },
}))

import { useSolver } from '@/hooks/useSolver'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import type { PartDoc, PartResult } from '@/types/cad'
import { useEditorState } from '@/hooks/useEditorState'

function makeDoc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [{ id: 'ex1', kind: 'extrude' }],
  } as unknown as PartDoc
}

const part = (mesh_rev: string): PartResult => ({
  id: 'body_ex1',
  created_by: 'ex1',
  modified_by: [],
  mesh_rev,
})

function setupHook() {
  const docRef = { current: makeDoc() }
  const { result } = renderHook(() =>
    useSolver(undefined, {}, docRef, vi.fn()),
  )
  return result
}

/** Apply a first solve carrying a body so the world has a mesh token to compare. */
async function primeWorld(result: ReturnType<typeof setupHook>, meshRev = 'n:1'): Promise<void> {
  mockSolveViaWorker.mockResolvedValueOnce({
    solve_ms: 0, result: {}, bodies: { body_ex1: part(meshRev) },
  })
  await act(async () => { await result.current.reSolve(makeDoc()) })
}

function setPicks(): void {
  useEditorState.setState({
    hoveredSelectionId: '?edge_q',
    hoveredPickKey: 'ex1/body_ex1#edge#3',
    selectedPicks: new Map([['?edge_q', new Set(['ex1/body_ex1#edge#3'])]]),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  useEditorState.setState({
    hoveredSelectionId: null,
    hoveredPickKey: null,
    selectedPicks: new Map(),
    pickBoundary: null,
    rollbackPosition: null,
    editingFeatureId: null,
  })
})

describe('useSolver clears the hovered pick identity at the solve seam', () => {
  it('an applied solve that re-tessellates clears the hovered pick identity', async () => {
    const result = setupHook()
    await primeWorld(result)
    setPicks()
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_ex1: part('n:2') },
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBeNull()
    expect(useSketchEditorStore.getState().hoveredPickKey).toBeNull()
  })

  it('clears the hover identity on the same solve it clears selectedPicks', async () => {
    const result = setupHook()
    await primeWorld(result)
    setPicks()
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_ex1: part('n:2') },
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })
    const s = useSketchEditorStore.getState()
    expect(s.selectedPicks.size).toBe(0)
    expect(s.hoveredSelectionId).toBeNull()
    expect(s.hoveredPickKey).toBeNull()
  })

  it('keeps selectedPicks and hover when every body reuses its mesh_rev', async () => {
    const result = setupHook()
    await primeWorld(result)
    setPicks()
    // A clean rebuild (visibility toggle): same body keys, same mesh token.
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_ex1: part('n:1') },
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })
    const s = useSketchEditorStore.getState()
    expect(s.selectedPicks.size).toBe(1)
    expect(s.hoveredSelectionId).toBe('?edge_q')
    expect(s.hoveredPickKey).toBe('ex1/body_ex1#edge#3')
  })

  it('clears claims when entering or leaving an edit, even with matching body tokens', async () => {
    const result = setupHook()
    await primeWorld(result)
    setPicks()
    // Entering the edit world engages the pick bodies; the full body token is
    // unchanged but the claims were made on the full world, not the pick one.
    act(() => { useEditorState.setState({ pickBoundary: 0, rollbackPosition: 1 }) })
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_ex1: part('n:1') }, pick_bodies: { body_ex1: part('n:1') },
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })
    expect(useSketchEditorStore.getState().selectedPicks.size).toBe(0)

    // An edit-time solve that reuses every pick mesh token keeps the claims.
    setPicks()
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_ex1: part('n:1') }, pick_bodies: { body_ex1: part('n:1') },
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })
    expect(useSketchEditorStore.getState().selectedPicks.size).toBe(1)

    // Leaving the edit returns to the full world, so the pick claims clear.
    act(() => { useEditorState.setState({ pickBoundary: null, rollbackPosition: null }) })
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_ex1: part('n:1') },
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })
    expect(useSketchEditorStore.getState().selectedPicks.size).toBe(0)
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBeNull()
  })

  it('clears claims when an edit opens an empty pick world', async () => {
    const result = setupHook()
    await primeWorld(result)
    setPicks()
    act(() => { useEditorState.setState({ pickBoundary: 0, rollbackPosition: 1 }) })
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_ex1: part('n:1') }, pick_bodies: {},
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })
    expect(useSketchEditorStore.getState().selectedPicks.size).toBe(0)
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBeNull()
  })

  it('leaves the hovered face normal readout alone', async () => {
    const result = setupHook()
    await primeWorld(result)
    setPicks()
    useEditorState.setState({
    hoveredFaceNormal: [0, 0, 1],
    hoveredFaceCenter: [1, 2, 3],
  })
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_ex1: part('n:2') },
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })
    const s = useSketchEditorStore.getState()
    expect(s.hoveredFaceNormal).toEqual([0, 0, 1])
    expect(s.hoveredFaceCenter).toEqual([1, 2, 3])
  })
})
