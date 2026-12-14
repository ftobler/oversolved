// @vitest-environment node
//
// The headless part's edit-session steps: the refusal branches match the
// browser's edit entry, the solve payload carries the opened feature's rollback
// slice and pick boundary (absent for sketches and planes), closing restores
// the parked document rollback, and the exit build is requested by the close
// step but left for the run's final settle. The solver is mocked so the payload
// and the solve timing are observable without OCC.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { BUILTIN_FEATURE_DEFAULTS } from '@/utils/builtins'
import { setIdSource } from '@/utils/yamlMutations'
import { createHeadlessPart } from '../headlessPart'

const solveCalls = vi.hoisted(() => [] as Array<{
  payload: Record<string, unknown>
  opts: unknown
}>)

vi.mock('@/kernel/solveLocally', async importOriginal => {
  const actual = await importOriginal<typeof import('@/kernel/solveLocally')>()
  return {
    ...actual,
    solveLocally: vi.fn(async (payload: Record<string, unknown>, opts?: unknown) => {
      solveCalls.push({ payload, opts })
      return { solve_ms: 1, result: {}, bodies: {} }
    }),
  }
})

function partDoc(rollback?: number): PartDoc {
  return {
    version: 7,
    kind: 'part',
    ...(rollback === undefined ? {} : { rollback }),
    features: [
      ...BUILTIN_FEATURE_DEFAULTS.map(feature => ({ ...feature })),
      { id: 'sk1', kind: 'sketch', entities: [], initial: {} },
      { id: 'ex1', kind: 'extrude', extrude: { sketch: ['sk1'], distance: 5 } },
      { id: 'pl1', kind: 'plane' },
      { id: 'ex2', kind: 'extrude', extrude: { sketch: ['sk1'], distance: 3 } },
    ],
  } as unknown as PartDoc
}

const featureIds = (payload: Record<string, unknown>) =>
  (payload.features as { id: string }[]).map(feature => feature.id)

beforeEach(() => {
  solveCalls.length = 0
  setIdSource(null)
})

afterEach(() => {
  setIdSource(null)
})

describe('headlessPart edit-session refusals', () => {
  it('refuses an unknown feature to edit before solving', async () => {
    const part = createHeadlessPart({ doc: partDoc() })
    const outcome = await part.run([{ edit: 'open', featureId: 'ghost' }])
    expect(outcome.ok).toBe(false)
    expect(outcome.steps[0]).toMatchObject({
      kind: 'edit',
      id: 'open_edit',
      ok: false,
      error: { code: 'refused', message: "no feature 'ghost' to edit" },
    })
    expect(solveCalls).toEqual([])
  })

  it('refuses a suppressed feature to edit by name', async () => {
    const doc = partDoc()
    const ex1 = doc.features![5] as { label?: string; suppressed?: boolean }
    ex1.label = 'Boss'
    ex1.suppressed = true
    const part = createHeadlessPart({ doc })
    const outcome = await part.run([{ edit: 'open', featureId: 'ex1' }])
    expect(outcome.ok).toBe(false)
    expect(outcome.steps[0]).toMatchObject({
      kind: 'edit',
      id: 'open_edit',
      ok: false,
      error: { code: 'refused', message: 'Boss is suppressed. Unsuppress it to edit.' },
    })
    expect(solveCalls).toEqual([])
  })

  it('refuses closing when no edit is open', async () => {
    const part = createHeadlessPart({ doc: partDoc() })
    const outcome = await part.run([{ edit: 'close' }])
    expect(outcome.ok).toBe(false)
    expect(outcome.steps[0]).toMatchObject({
      kind: 'edit',
      id: 'close_edit',
      ok: false,
      error: { code: 'refused', message: 'no edit is open to close' },
    })
    expect(solveCalls).toEqual([])
  })

  it('refuses a nested open with edit-already-open', async () => {
    const part = createHeadlessPart({ doc: partDoc() })
    const outcome = await part.run([
      { edit: 'open', featureId: 'sk1' },
      { edit: 'open', featureId: 'ex1' },
    ])
    expect(outcome.ok).toBe(false)
    expect(outcome.steps.map(step => [step.kind, step.id, step.ok])).toEqual([
      ['edit', 'open_edit', true],
      ['edit', 'open_edit', false],
    ])
    expect(outcome.steps[1].error).toMatchObject({
      code: 'edit-already-open',
      message: "an edit is already open for 'sk1'; close it before opening another",
    })
    expect(solveCalls).toHaveLength(1)
  })
})

describe('headlessPart edit-session solve payloads', () => {
  it('slices at a non-sketch edit and sends its non-builtin pick boundary', async () => {
    const part = createHeadlessPart({ doc: partDoc() })
    const outcome = await part.run([{ edit: 'open', featureId: 'ex1' }])
    expect(outcome.ok).toBe(true)
    expect(solveCalls).toHaveLength(1)
    const { payload, opts } = solveCalls[0]
    expect(featureIds(payload)).toEqual(['sk1', 'ex1'])
    expect(payload.rollback_position).toBe(2)
    expect(payload.is_preview).toBe(true)
    expect(payload.pick_boundary).toBe(1)
    expect(opts).toMatchObject({ rollbackPosition: 2, pickBoundary: 1 })
  })

  it('omits pick_boundary for a sketch edit and a plane edit', async () => {
    for (const [featureId, expected] of [
      ['sk1', ['sk1']],
      ['pl1', ['sk1', 'ex1', 'pl1']],
    ] as const) {
      solveCalls.length = 0
      const part = createHeadlessPart({ doc: partDoc() })
      const outcome = await part.run([{ edit: 'open', featureId }])
      expect(outcome.ok).toBe(true)
      expect(solveCalls).toHaveLength(1)
      const { payload, opts } = solveCalls[0]
      expect(featureIds(payload)).toEqual(expected)
      expect(payload.is_preview).toBe(true)
      expect(payload).not.toHaveProperty('pick_boundary')
      expect(opts).toMatchObject({ pickBoundary: null })
    }
  })

  it('restores the parked document rollback on close and flushes the exit solve at run end', async () => {
    const counts: number[] = []
    const part = createHeadlessPart({
      doc: partDoc(6),
      onStepSettled: () => { counts.push(solveCalls.length) },
    })
    const outcome = await part.run([
      { edit: 'open', featureId: 'sk1' },
      { edit: 'close' },
    ])
    expect(outcome.ok).toBe(true)
    // The close step only requests the exit solve; the run's final settle
    // spends it after the step's checkpoint.
    expect(counts).toEqual([1, 1])
    expect(solveCalls).toHaveLength(2)
    const exit = solveCalls[1]
    expect(featureIds(exit.payload)).toEqual(['sk1', 'ex1'])
    expect(exit.payload.rollback_position).toBe(2)
    expect(exit.payload.is_preview).toBe(true)
    expect(exit.payload).not.toHaveProperty('pick_boundary')
    expect(exit.opts).toMatchObject({ rollbackPosition: 2, pickBoundary: null })
  })
})
