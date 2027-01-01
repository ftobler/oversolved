// @vitest-environment jsdom
//
// The reuse parity oracle is a debug opt-in, never on in ordinary editor
// solves: it re-tessellates every reused body, paying a second render for a
// check the real-kernel suites, fuzz shards and action matrix already run.
// Setting VITE_VERIFY_MESH_REUSE=1 turns it on for a debugging solve.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const { solveViaWorkerMock } = vi.hoisted(() => ({ solveViaWorkerMock: vi.fn() }))
vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: solveViaWorkerMock,
  cancelSolver: vi.fn(),
}))
vi.mock('@/utils/geometry/geometryMapping', () => ({ unflattenGeometry: vi.fn().mockReturnValue({}) }))

import { useSolver } from '@/hooks/useSolver'
import type { PartDoc } from '@/types/cad'

function makeDoc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [{ id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities: [], initial: {} }] as PartDoc['features'],
  }
}

async function solveOptionsOfOneSolve(): Promise<Record<string, unknown>> {
  const docRef = { current: makeDoc() }
  const { result } = renderHook(() => useSolver(undefined, {}, docRef, () => undefined))
  await act(async () => { await result.current.reSolve(makeDoc()) })
  expect(solveViaWorkerMock).toHaveBeenCalled()
  return (solveViaWorkerMock.mock.calls as Array<[unknown, Record<string, unknown>]>)[0][1]
}

describe('useSolver reuse parity oracle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('VITE_VERIFY_MESH_REUSE', '')
    solveViaWorkerMock.mockResolvedValue({
      solve_ms: 0, result: { sk1: { status: 'ok' } }, bodies: {}, _build_state: null,
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('leaves the oracle off by default unless VITE_VERIFY_MESH_REUSE is 1', async () => {
    const options = await solveOptionsOfOneSolve()
    expect(options.verifyMeshReuse).toBe(false)
  })

  it('turns the oracle on when VITE_VERIFY_MESH_REUSE is 1', async () => {
    vi.stubEnv('VITE_VERIFY_MESH_REUSE', '1')
    const options = await solveOptionsOfOneSolve()
    expect(options.verifyMeshReuse).toBe(true)
  })
})
