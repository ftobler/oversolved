// @vitest-environment jsdom
//
// The dev build turns the reuse parity oracle on for every solve: a mesh served
// from an earlier build is re-tessellated and compared, so a stale reuse fails
// that solve loudly instead of painting a body nobody can explain (the "colour
// did not apply" shape of bugreports/20261213_1722_revolve_fails_while_succeeding.md).
// A production build keeps it off, where it would double the render.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const devGate = vi.hoisted(() => ({ value: true }))
vi.mock('@/kernel/isDevBuild', () => ({
  isDevBuild: () => devGate.value,
  isDevOrTestBuild: () => devGate.value,
}))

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
    devGate.value = true
    solveViaWorkerMock.mockResolvedValue({
      solve_ms: 0, result: { sk1: { status: 'ok' } }, bodies: {}, _build_state: null,
    })
  })

  it('asks the Worker for the oracle in a dev build', async () => {
    const options = await solveOptionsOfOneSolve()
    expect(options.verifyMeshReuse).toBe(true)
  })

  it('leaves the oracle off in a production build', async () => {
    devGate.value = false
    const options = await solveOptionsOfOneSolve()
    expect(options.verifyMeshReuse).toBe(false)
  })
})
