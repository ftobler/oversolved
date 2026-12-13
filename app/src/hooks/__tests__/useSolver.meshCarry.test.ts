// @vitest-environment jsdom
/**
 * The main-thread half of mesh identity: after a reply, a body whose `mesh_rev`
 * matches the one the viewport already shows keeps its previous object, so
 * Part3D's geometry and ID-registration memos hit. A changed rev must still take
 * the wire's object, and the pick world is a carry source of its own because an
 * open feature edit renders final and pick bodies from one solve.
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
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import type { PartDoc, PartResult } from '@/types/cad'

function makeDoc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [{ id: 'fe1', kind: 'sketch', entities: [] }],
  } as unknown as PartDoc
}

const part = (id: string, mesh_rev: string): PartResult => ({
  id,
  created_by: 'fe1',
  modified_by: [],
  mesh_rev,
})

function setupHook() {
  const docRef = { current: makeDoc() }
  const { result } = renderHook(() => useSolver(undefined, {}, docRef, vi.fn()))
  return result
}

describe('useSolver body carry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useEditorState.setState({
      editingFeatureId: null,
      rollbackPosition: null,
      pickBoundary: null,
    })
  })

  it('keeps the previous body when its rev matches and takes a changed body from the reply', async () => {
    const result = setupHook()
    const firstA = part('body_a', 'n:1')
    const firstB = part('body_b', 'n:2')
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_a: firstA, body_b: firstB },
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })
    expect(result.current.bodies.body_a).toBe(firstA)

    const secondB = part('body_b', 'n:3')
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_a: part('body_a', 'n:1'), body_b: secondB },
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })

    // body_a: unchanged mesh -> the first reply's object survives.
    expect(result.current.bodies.body_a).toBe(firstA)
    // body_b: re-tessellated -> the second reply's object, not the stale one.
    expect(result.current.bodies.body_b).toBe(secondB)
    expect(result.current.bodies.body_b).not.toBe(firstB)
  })

  it('carries a pick body from the previous pick world while a feature edit is open', async () => {
    const result = setupHook()
    useEditorState.setState({ editingFeatureId: null, rollbackPosition: 2, pickBoundary: 1 })

    const firstFinal = part('body_a', 'n:2')
    const firstPick = part('body_a', 'n:1')
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_a: firstFinal }, pick_bodies: { body_a: firstPick },
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })
    expect(result.current.pickBodies.body_a).toBe(firstPick)

    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_a: part('body_a', 'n:2') }, pick_bodies: { body_a: part('body_a', 'n:1') },
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })

    expect(result.current.pickBodies.body_a).toBe(firstPick)
    expect(result.current.bodies.body_a).toBe(firstFinal)
  })

  it('keeps the carried part when the world settles after the edit exits', async () => {
    const result = setupHook()
    useEditorState.setState({ editingFeatureId: null, rollbackPosition: 2, pickBoundary: 1 })

    const firstFinal = part('body_a', 'n:2')
    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_a: firstFinal }, pick_bodies: { body_a: part('body_a', 'n:1') },
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })

    mockSolveViaWorker.mockResolvedValueOnce({
      solve_ms: 0, result: {}, bodies: { body_a: part('body_a', 'n:2') }, pick_bodies: { body_a: part('body_a', 'n:1') },
    })
    await act(async () => { await result.current.reSolve(makeDoc()) })

    const partsBeforeExit = result.current.bodies
    expect(partsBeforeExit.body_a).toBe(firstFinal)

    // Exiting the edit runs the pick-boundary subscriber, which now holds the
    // same pair as 'settling' rather than promoting it. The carried part object
    // must survive that transition too, or the held frame re-uploads its mesh.
    act(() => { useEditorState.setState({ pickBoundary: null, rollbackPosition: null }) })
    expect(usePartEditorStore.getState().worldStatus).toBe('settling')
    expect(result.current.pickStateReady).toBe(false)
    expect(result.current.bodies).toBe(partsBeforeExit)
    expect(result.current.bodies.body_a).toBe(firstFinal)
  })
})
