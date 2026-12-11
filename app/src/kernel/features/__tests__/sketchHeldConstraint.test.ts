// @vitest-environment node
//
// The twist-branch bug: a locally rank-redundant geometric add is not always a
// refusal. `parallel(L2, L0)` on the parallelogram branch of a closed loop with
// equal opposite sides adds no local rank, but deleting that branch's crossed
// (antiparallelogram) solution is a real loss. The user's choice is to keep the
// add as `hold: true`, so the probe must tell "implied AND satisfied" apart from
// "exact duplicate / dimension / conflict". Runs against the real node wasm.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import {
  probeRedundantConstraint, probeRedundantConstraintDetail,
  resetSketchSolver, setSketchSolver, solveSketch,
} from '../sketch'
import { classifyPendingAdd } from '../constraintProbe'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { initGlobalRepo } from '../../query'
import type { PartDoc, SketchFeature } from '@/types/cad'

const solveBytes = loadSolver()

type Dict = Record<string, unknown>

/** A closed four-line loop with equal opposite sides and a right angle. The
 *  initial seed is a parallelogram, so the cold solve settles on the ordinary
 *  branch; `parallel(L2, L0)` is locally implied there but rules out the crossed
 *  branch a held row is meant to preserve. */
function quadSketch(extra: Dict[] = []): SketchFeature {
  return {
    id: 'sk1',
    kind: 'sketch',
    label: 'Quad',
    plane: '@builtin_plane_front',
    entities: [
      { id: 'L0', kind: 'line' }, { id: 'L1', kind: 'line' },
      { id: 'L2', kind: 'line' }, { id: 'L3', kind: 'line' },
    ],
    initial: {
      L0: [0, 0, 10, 0], L1: [10, 0, 16, 8],
      L2: [16, 8, 6, 8], L3: [6, 8, 0, 0],
    },
    constraints: [
      { id: 'c01', kind: 'coincident', a: { entity: 'L0', point: 'end' }, b: { entity: 'L1', point: 'start' } },
      { id: 'c12', kind: 'coincident', a: { entity: 'L1', point: 'end' }, b: { entity: 'L2', point: 'start' } },
      { id: 'c23', kind: 'coincident', a: { entity: 'L2', point: 'end' }, b: { entity: 'L3', point: 'start' } },
      { id: 'c30', kind: 'coincident', a: { entity: 'L3', point: 'end' }, b: { entity: 'L0', point: 'start' } },
      { id: 'eq02', kind: 'equal_length', a: { entity: 'L0' }, b: { entity: 'L2' } },
      { id: 'eq13', kind: 'equal_length', a: { entity: 'L1' }, b: { entity: 'L3' } },
      { id: 'n01', kind: 'normal', a: { entity: 'L0' }, b: { entity: 'L1' } },
      { id: 'h0', kind: 'horizontal', target: { entity: 'L0' } },
      { id: 'len0', kind: 'length', target: { entity: 'L0' }, value: 10 },
      { id: 'len1', kind: 'length', target: { entity: 'L1' }, value: 10 },
      { id: 'pin', kind: 'coincident', a: { entity: 'L0', point: 'start' }, b: '@builtin_origin' },
      ...extra,
    ],
  } as unknown as SketchFeature
}

const docOf = (feature: SketchFeature): PartDoc =>
  ({ id: 'd1', features: [feature] }) as unknown as PartDoc

const solve = (feature: SketchFeature) =>
  solveSketch(feature as unknown as Dict, initGlobalRepo(), {})

const parallelRow = (id: string, hold?: true): Dict => ({
  id, kind: 'parallel', a: { entity: 'L2' }, b: { entity: 'L0' },
  ...(hold && { hold }),
})

describe.skipIf(!solveBytes)('the holding verdict', () => {
  beforeAll(() => setSketchSolver(solveBytes!))
  afterAll(() => resetSketchSolver())

  it('a satisfied solve publishes misses inside the Rust verdict width', () => {
    // constraintMiss is a fraction of the sketch scale; verdict_tol is 1e8 *
    // WIRE_NOISE_REL (geom-core/src/tolerance.rs), so 1e-7 of that scale. The
    // solve status, not this wire fact, is what the authoring gate reads.
    const out = solve(quadSketch([parallelRow('c_par', true)]))
    expect(out.status).toBe('fully_constrained')
    expect(Math.abs(out.constraints!.c_par.residual)).toBeLessThan(1e-7)
  })

  it('classifies the implied parallel as redundant_satisfied', () => {
    const doc = docOf(quadSketch())
    expect(classifyPendingAdd(doc, {
      featureId: 'sk1', kind: 'parallel', targets: ['entity:sk1:L2', 'entity:sk1:L0'],
    })).toBe('redundant_satisfied')
  })

  it('also holds a parallel already implied by two horizontals', () => {
    // Pin the intended widening: a static duplicate check would call this
    // implied row new, so it used to be authored as a normal driver.
    const feature = {
      id: 'sk1', kind: 'sketch', label: 'Two horizontals', plane: '@builtin_plane_front',
      entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
      initial: { l1: [0, 0, 10, 0], l2: [0, 5, 10, 5] },
      constraints: [
        { id: 'h1', kind: 'horizontal', target: { entity: 'l1' } },
        { id: 'h2', kind: 'horizontal', target: { entity: 'l2' } },
        { id: 'pin', kind: 'coincident', a: { entity: 'l1', point: 'start' }, b: '@builtin_origin' },
        { id: 'len1', kind: 'length', target: { entity: 'l1' }, value: 10 },
        { id: 'len2', kind: 'length', target: { entity: 'l2' }, value: 10 },
      ],
    } as unknown as SketchFeature
    expect(classifyPendingAdd(docOf(feature), {
      featureId: 'sk1', kind: 'parallel', targets: ['entity:sk1:l2', 'entity:sk1:l1'],
    })).toBe('redundant_satisfied')
  })

  it('keeps an exact duplicate redundant, including reversed symmetric operands', () => {
    const doc = docOf(quadSketch())
    expect(classifyPendingAdd(doc, {
      featureId: 'sk1', kind: 'equal_length', targets: ['entity:sk1:L2', 'entity:sk1:L0'],
    })).toBe('redundant')
  })

  it('keeps a redundant dimension redundant, never held', () => {
    // Implied by eq02 + len0, but a value is a dimension. A redundant value is
    // the driven-dimension feature's job, not the holding feature's.
    const doc = docOf(quadSketch())
    expect(classifyPendingAdd(doc, {
      featureId: 'sk1', kind: 'length', targets: ['entity:sk1:L2'], value: 10,
    })).toBe('redundant')
  })

  it('refuses an unsatisfied draft instead of holding it', () => {
    const doc = docOf(quadSketch())
    expect(classifyPendingAdd(doc, {
      featureId: 'sk1', kind: 'vertical', targets: ['entity:sk1:L0'],
    })).toBe('conflict')
  })

  it('reports a conclusive conflict from the detail and stays null on the boolean probe', () => {
    const feature = quadSketch([{ id: 'c_clash', kind: 'length', target: { entity: 'L0' }, value: 11 }])
    expect(probeRedundantConstraintDetail(feature, 'c_clash')).toEqual({
      redundant: false, satisfied: false, conflict: true,
    })
    expect(probeRedundantConstraint(feature, 'c_clash')).toBeNull()
  })

  it('reports both facts from one solve and keeps the boolean probe', () => {
    const feature = quadSketch([parallelRow('c_par')])
    expect(probeRedundantConstraintDetail(feature, 'c_par')).toEqual({
      redundant: true, satisfied: true, conflict: false,
    })
    expect(probeRedundantConstraint(feature, 'c_par')).toBe(true)
    expect(probeRedundantConstraint(quadSketch(), 'c01')).toBe(false)
  })

  it('a held row is not superfluous and adds no warning or status downgrade', () => {
    const held = solve(quadSketch([parallelRow('c_par', true)]))
    expect(held.status).toBe('fully_constrained')
    expect(held.solver_warning).toBeUndefined()
    expect(held.constraints?.c_par?.superfluous).toBeUndefined()
    expect(held.constraints?.c_par?.held).toBe(true)
    // The same row without the flag keeps the old non-driver reading.
    const unheld = solve(quadSketch([parallelRow('c_par')]))
    expect(unheld.status).toBe('fully_constrained')
    expect(unheld.constraints?.c_par?.superfluous).toBe(true)
    expect(unheld.constraints?.c_par?.held).toBeUndefined()
  })
})
