// @vitest-environment node
//
// bugreports/20261226_1237_cleanup_breaks_fully_constrained.md: "cleaning up
// sketch 2 breaks it and it is no longer fully constrained". Four sides of a
// square are projections whose sources are gone, but their corners are tied to
// four projected points that still resolve, so the square is fully held. The
// cleanup used to remove the four links and every constraint that named a side.
//
// The fixture is the reported document up to and including that sketch.
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { setSketchSolver, resetSketchSolver, type SketchResult } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { applyPortedMutation } from '@/session/partMutationBridge'
import { danglingCleanupPlan, hasDanglingContentInDoc } from '@/utils/yamlMutations/solveResult'
import { featureById } from '@/testing/featureAccess'
import type { PartDoc } from '@/types/cad'
import fixture from '../__fixtures__/sketchCleanupDoc.json'

const oc = await loadOcc()
const solveBytes = loadSolver()

const SKETCH = 'e2swwghaXztziTHhmvZlI77_'
const SIDES = ['u006HZeuRmdTvikZ', 'e_oTUkayIOD4jCaH', 'yCGZNVNhObl2AkKH', 'yhrq3VFumw8E9xf_']

const reported = () => structuredClone(fixture) as unknown as PartDoc

function solveSketch2(doc: PartDoc): SketchResult {
  const h = new SharedHarness(oc!)
  const built = h.run(doc as unknown as Record<string, unknown>)
  return (built.result as unknown as Record<string, SketchResult>)[SKETCH]
}

describe.skipIf(!oc || !solveBytes)('cleanup of the reported sketch (real OCC + Rust solver)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
  })

  it('has nothing to remove, and removes nothing when asked anyway', () => {
    const doc = reported()
    const out = solveSketch2(doc)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
    // The premise: exactly the four sides lost their source.
    expect([...(out.projection_dormant ?? [])].sort()).toEqual(SIDES.map(id => `proj_${id}`).sort())

    const plan = { [SKETCH]: danglingCleanupPlan(out) }
    expect(hasDanglingContentInDoc(doc, plan)).toBe(false)
    applyPortedMutation(doc, { type: 'remove_dangling_content', features: plan })
    expect(doc).toEqual(reported())
    const after = solveSketch2(doc)
    expect(after.status).toBe('fully_constrained')
    expect(after.dof).toBe(0)
  })

  it('stays fully constrained when the four links are broken by hand', () => {
    const doc = reported()
    const constraints = featureById(doc, SKETCH, 'sketch').constraints!.length
    for (const side of SIDES) {
      applyPortedMutation(doc, { type: 'freeze_projection', featureId: SKETCH, target: side, mode: 'free' })
    }
    expect(featureById(doc, SKETCH, 'sketch').constraints).toHaveLength(constraints - SIDES.length)
    const out = solveSketch2(doc)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
    expect(out.solver_warning).toBeUndefined()
  })
})
