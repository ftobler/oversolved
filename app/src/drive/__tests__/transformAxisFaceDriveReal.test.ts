// @vitest-environment node
//
// The drive half of a cylinder face used as transform.rotation_axis: the
// catalog field takes `{selector}` beside a query, and a face selector used to
// be refused because the field's pick rule accepted edges only. The user's
// report was the kernel reading the same pick, so both halves are pinned here
// and the geometry itself in kernel/features transformAxisFaceReal.test.ts.

import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { runHeadless, selectHeadless, seedBuiltins } from '../headlessOps'
import { MUTATION_EXAMPLES } from '../mutationExamples'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import type { ScriptStep } from '../scriptRunner'
import { nonSketchProblems } from './buildProblems'

const oc = occInstalled()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc && solveBytes

function emptyDoc(): PartDoc {
  return seedBuiltins({ version: 1, kind: 'part', features: [] } as PartDoc)
}
const step = (mutation: Record<string, unknown>): ScriptStep => ({ mutation } as ScriptStep)

describe.skipIf(!ready)('transform.rotation_axis from a face selector (real OCC)', () => {
  it('takes a cylinder face selector and solves with no exception row', async () => {
    // The cylinder body the wrap example starts from: one cylindrical face to
    // pick, and nothing about its geometry matters to this half.
    const wrapSteps = MUTATION_EXAMPLES.find(entry => entry.name === 'wrap-on-cylinder')!.steps
    const base = (await runHeadless({ doc: emptyDoc(), steps: wrapSteps.slice(0, -1) })).doc!
    const selector = { kind: 'face', where: { type: 'cylinderface' } }
    const queries = (await selectHeadless(base, selector))!.queries
    expect(queries).toHaveLength(1)

    const bySelector = await runHeadless({
      doc: structuredClone(base),
      steps: [step({
        type: 'add_transform', featureId: 'tr1', bodies: ['@body_ex1'], operation: 'new',
        rotation_angle: 10, rotation_axis: { selector },
      })],
    })
    expect(bySelector.ok).toBe(true)
    expect(nonSketchProblems(bySelector.features)).toEqual([])

    // The drive resolves the selector against the settled solve and stores the
    // query, exactly as a pasted query build does.
    const byQuery = await runHeadless({
      doc: structuredClone(base),
      steps: [step({
        type: 'add_transform', featureId: 'tr1', bodies: ['@body_ex1'], operation: 'new',
        rotation_angle: 10, rotation_axis: queries[0],
      })],
    })
    expect(byQuery.ok).toBe(true)
    const stored = bySelector.doc?.features?.find(candidate => candidate.id === 'tr1')
    expect(stored).toEqual(byQuery.doc?.features?.find(candidate => candidate.id === 'tr1'))
    expect(stored?.kind).toBe('transform')
    if (stored?.kind !== 'transform') return
    expect(stored.transform.rotation_axis).toBe(queries[0])
  }, 240_000)

  it('sets rotation_axis from a face selector, storing the query', async () => {
    const wrapSteps = MUTATION_EXAMPLES.find(entry => entry.name === 'wrap-on-cylinder')!.steps
    const base = (await runHeadless({ doc: emptyDoc(), steps: wrapSteps.slice(0, -1) })).doc!
    const selector = { kind: 'face', where: { type: 'cylinderface' } }
    const queries = (await selectHeadless(base, selector))!.queries
    expect(queries).toHaveLength(1)

    const setterSteps = (axis: unknown): ScriptStep[] => [
      // Replace, not new: a coincident copy would add a second cylinder face and
      // the selector has to name exactly one.
      step({ type: 'add_transform', featureId: 'tr1', bodies: ['@body_ex1'], operation: 'replace' }),
      step({ type: 'set_transform_field', featureId: 'tr1', field: 'rotation_axis', value: axis }),
    ]
    const bySelector = await runHeadless({
      doc: structuredClone(base),
      steps: setterSteps({ selector }),
    })
    expect(bySelector.ok).toBe(true)
    expect(nonSketchProblems(bySelector.features)).toEqual([])

    const byQuery = await runHeadless({ doc: structuredClone(base), steps: setterSteps(queries[0]) })
    expect(byQuery.ok).toBe(true)
    const stored = bySelector.doc?.features?.find(candidate => candidate.id === 'tr1')
    expect(stored).toEqual(byQuery.doc?.features?.find(candidate => candidate.id === 'tr1'))
    expect(stored?.kind).toBe('transform')
    if (stored?.kind !== 'transform') return
    expect(stored.transform.rotation_axis).toBe(queries[0])
  }, 240_000)
})
