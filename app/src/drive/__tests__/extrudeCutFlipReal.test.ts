// @vitest-environment node
//
// Switching an extrude's operation to cut flips the stored direction from
// normal to reverse, so a top-face sketch cuts into the body instead of
// tripping the missed-cut probe, which names "`direction: reverse` cuts into
// it". The script writes no direction at all: the setter's flip alone must aim
// the cut. Real kernel, gated like the drive suites.

import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { runHeadless, measureHeadless, selectHeadless, emptyDriveDoc } from '../headlessOps'
import { MUTATION_EXAMPLES } from '../mutationExamples'
import type { ScriptStep } from '../scriptRunner'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { nonSketchProblems } from './buildProblems'

const oc = occInstalled()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc && solveBytes

const BOX_VOLUME = 40 * 30 * 10
const R = 3

async function cutOnTopFace() {
  const box = MUTATION_EXAMPLES.find(entry => entry.name === 'box')!
  const built = await runHeadless({ doc: emptyDriveDoc(), steps: box.steps })
  const top = (await selectHeadless(built.doc!, {
    kind: 'face',
    where: { and: [{ parallel: [0, 1, 0] }, { extreme: { axis: [0, 1, 0], side: 'max' } }] },
  }))!.queries
  expect(top).toHaveLength(1)
  const steps: ScriptStep[] = [
    { mutation: { type: 'add_sketch', featureId: 'sk2', plane: top[0] } },
    { mutation: { type: 'add_entity', featureId: 'sk2', kind: 'circle', params: [0, 0, R] } },
    { mutation: { type: 'add_extrude', featureId: 'cut1', sketchQuery: '$sk2', distance: 5 } },
    { mutation: { type: 'set_extrude_field', featureId: 'cut1', field: 'operation', value: 'cut' } },
  ]
  return runHeadless({ doc: built.doc as PartDoc, steps })
}

describe.skipIf(!ready)('switching an extrude to cut flips the direction into the body', () => {
  it('stores reverse and removes pi r^2 * 5 from the box', async () => {
    const result = await cutOnTopFace()
    const feature = result.doc!.features!.find(entry => entry.id === 'cut1')!
    expect(feature.kind === 'extrude' ? feature.extrude : undefined)
      .toMatchObject({ operation: 'cut', direction: 'reverse' })
    // No missed-cut warning: the cut lands without the outward probe.
    expect(nonSketchProblems(result.features)).toEqual([])
    const row = result.featureDeltas!.find(delta => delta.id === 'cut1')!
    expect(row.body).toBe('body_ex1')
    expect(row.bodyVolume).toBeCloseTo(BOX_VOLUME - Math.PI * R * R * 5, 3)
    const measured = await measureHeadless(result.doc!)
    expect(measured!.measures.volume).toBeCloseTo(BOX_VOLUME - Math.PI * R * R * 5, 3)
  }, 120_000)
})
