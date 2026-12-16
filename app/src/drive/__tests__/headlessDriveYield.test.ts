// @vitest-environment node
//
// The headless drive must let the event loop breathe: it yields a macrotask
// between drive steps, and each solve runs through the abortable driver so its
// features yield too. A fake kernel stands in for OCC: its features take
// measurable synchronous time, and it drives the real buildAbortable only when
// the drive hands it a shouldAbort callback (the contract solveLocally
// implements).

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { build, buildAbortable, NEVER_ABORT, type BuildResponse } from '@/kernel/builder'
import { makeDeps } from '@/kernel/builderTestUtils'
import { nextMacrotask } from '@/kernel/nextMacrotask'
import type { ScriptStep } from '../scriptRunner'

vi.mock('@/kernel/nextMacrotask', async importOriginal => {
  const actual = await importOriginal<typeof import('@/kernel/nextMacrotask')>()
  return { nextMacrotask: vi.fn(actual.nextMacrotask) }
})

vi.mock('@/kernel/solveLocally', async importOriginal => {
  const actual = await importOriginal<typeof import('@/kernel/solveLocally')>()
  return {
    ...actual,
    solveLocally: vi.fn(),
    measureSolveFeatures: vi.fn(),
    buildAndMeasureLocally: vi.fn(),
    exportLocallyInspect: vi.fn(),
    exportAssemblyLocally: vi.fn(),
  }
})

const kernel = await import('@/kernel/solveLocally')
const { runHeadless, emptyDriveDoc, selectHeadless } = await import('../headlessOps')

const FEATURE_MS = 15

const addSketch = (id: string): ScriptStep =>
  ({ mutation: { type: 'add_sketch', featureId: id, plane: '@builtin_plane_front' } })
const addRect = (id: string): ScriptStep =>
  ({ mutation: { type: 'add_rect', featureId: id, p0: [0, 0], p1: [10, 10] } })
const addExtrude = (featureId: string, sketch: string): ScriptStep =>
  ({ mutation: { type: 'add_extrude', featureId, label: featureId, sketchQuery: `$${sketch}`, distance: 5, operation: 'new' } })

function threeSteps(): ScriptStep[] {
  return [addSketch('sk1'), addRect('sk1'), addExtrude('ex1', 'sk1')]
}

/** A fake solveLocally: its features burn a little synchronous time, and it
 *  only reaches the stepped driver when given a shouldAbort callback, exactly
 *  as solveLocally chooses between build() and buildAbortable(). */
async function fakeSolve(
  payload: Record<string, unknown>,
  options?: { shouldAbort?: () => boolean; validate?: boolean },
): Promise<BuildResponse> {
  const spec = options?.validate ? { ...payload, _validate: true } : payload
  const deps = makeDeps({
    trySolveFeature: () => {
      const end = performance.now() + FEATURE_MS
      while (performance.now() < end) {
        // Burn measurable synchronous time inside one feature.
      }
      return { status: 'ok' }
    },
  })
  const outcome = options?.shouldAbort
    ? await buildAbortable(spec, { prevState: null }, deps, options.shouldAbort)
    : build(spec, { prevState: null }, deps)
  if ('aborted' in outcome) throw new Error('fake kernel aborted without being asked to')
  return outcome
}

describe('the headless drive yields between steps and features', () => {
  beforeEach(() => {
    vi.mocked(kernel.solveLocally).mockReset()
    vi.mocked(kernel.solveLocally).mockImplementation(async (payload, options) =>
      fakeSolve(payload as Record<string, unknown>, options as { shouldAbort?: () => boolean; validate?: boolean }) as never)
    vi.mocked(kernel.measureSolveFeatures).mockReset()
    vi.mocked(kernel.measureSolveFeatures).mockResolvedValue([])
    vi.mocked(nextMacrotask).mockClear()
  })

  it('fires a queued timer and yields between drive steps and features', async () => {
    const steps = threeSteps()
    const started = performance.now()
    let timerFiredBeforeResolve = false
    let runResolved = false
    const timer = new Promise<void>(resolve => {
      setTimeout(() => {
        timerFiredBeforeResolve = !runResolved
        resolve()
      }, 0)
    })
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      steps,
      featureDeltas: 'all',
      frames: 'all',
    })
    const elapsed = performance.now() - started
    runResolved = true
    await timer
    expect(result.outcome.ok).toBe(true)
    expect(elapsed).toBeGreaterThanOrEqual(2 * FEATURE_MS)
    expect(timerFiredBeforeResolve).toBe(true)
    // Exact count pins every yield: two around the run phases, one per drive
    // step (3), and one per feature in the final solve (2).
    expect(vi.mocked(nextMacrotask)).toHaveBeenCalledTimes(2 + steps.length + 2)
    // Removing the shouldAbort pass-through lets the fake kernel fall back to
    // the synchronous build, so the solve never breathes between features.
    expect(kernel.solveLocally).toHaveBeenCalledTimes(1)
    for (const call of vi.mocked(kernel.solveLocally).mock.calls) {
      expect(call[1]?.shouldAbort).toBe(NEVER_ABORT)
    }
  })

  it('steps the validation comparison build too', async () => {
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      steps: threeSteps(),
      validate: true,
      featureDeltas: 'all',
      frames: 'all',
    })
    expect(result.outcome.ok).toBe(true)
    expect(result.validation).toMatchObject({ passed: true })
    // Two run-phase yields, three drive-step yields, two main-build feature
    // yields and two validation-build feature yields.
    expect(vi.mocked(nextMacrotask)).toHaveBeenCalledTimes(2 + 3 + 2 + 2)
  })

  it('passes the never-abort driver on the baseline solve and select', async () => {
    const result = await runHeadless({ doc: emptyDriveDoc(), steps: [] })
    expect(result.outcome.ok).toBe(true)
    expect(kernel.solveLocally).toHaveBeenCalledTimes(2)
    for (const call of vi.mocked(kernel.solveLocally).mock.calls) {
      expect(call[1]?.shouldAbort).toBe(NEVER_ABORT)
    }
    vi.mocked(kernel.solveLocally).mockClear()
    await expect(selectHeadless(emptyDriveDoc(), { from: 'body_x', kind: 'face' }))
      .rejects.toThrow('no body named "body_x"')
    expect(kernel.solveLocally).toHaveBeenCalledTimes(1)
    expect(vi.mocked(kernel.solveLocally).mock.calls[0][1]?.shouldAbort).toBe(NEVER_ABORT)
  })
})
