// @vitest-environment jsdom
//
// The dev-only `solve.apply` probe: off by default, and one measure per applied
// reply when the debug drawer's toggle is on. performance.measure and
// requestAnimationFrame are stubbed so the probe is countable without a frame.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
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
import { useDevSettingsStore } from '@/stores/devSettingsStore'
import { useEditorState } from '@/hooks/useEditorState'
import type { PartDoc } from '@/types/cad'

function makeDoc(): PartDoc {
  return { version: 1, kind: 'part', features: [{ id: 'ex1', kind: 'extrude' }] } as unknown as PartDoc
}

function response() {
  return { solve_ms: 0, result: { ex1: { status: 'ok' } }, bodies: {} as Record<string, unknown>, _build_state: null }
}

const measure = vi.fn()
const raf = vi.fn((callback: FrameRequestCallback) => { callback(0); return 1 })

async function solveOnce(): Promise<void> {
  const doc = makeDoc()
  const { result } = renderHook(() => useSolver('u', {}, { current: doc }, vi.fn()))
  await act(async () => { await result.current.reSolve(doc) })
}

beforeEach(() => {
  vi.clearAllMocks()
  useDevSettingsStore.setState({ measureSolveApply: false })
  useEditorState.setState({ editingFeatureId: null, rollbackPosition: null, pickBoundary: null })
  vi.stubGlobal('requestAnimationFrame', raf)
  vi.spyOn(performance, 'measure').mockImplementation(measure)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('solve.apply dev measure', () => {
  it('emits nothing while the dev toggle is off', async () => {
    mockSolveViaWorker.mockResolvedValue(response())
    await solveOnce()
    expect(raf).not.toHaveBeenCalled()
    expect(measure).not.toHaveBeenCalled()
  })

  it('emits one solve.apply measure when the toggle is on', async () => {
    useDevSettingsStore.setState({ measureSolveApply: true })
    mockSolveViaWorker.mockResolvedValue(response())
    await solveOnce()
    expect(measure).toHaveBeenCalledTimes(1)
    const call = measure.mock.calls[0] as unknown as [string, { start: number; end: number }]
    expect(call[0]).toBe('solve.apply')
    expect(typeof call[1].start).toBe('number')
    expect(call[1].end).toBeGreaterThanOrEqual(call[1].start)
  })
})
