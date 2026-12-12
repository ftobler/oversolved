// @vitest-environment node
//
// The first length dimension scales an unreferenced sketch, solved for real. A
// fully constrained triangle (one length, one angle, an origin anchor) is typed
// from 31.7 to 300: the reducer scales every entity by 300 / 31.7 about the
// origin before the solve, so the solve lands already satisfied, no entity is
// dragged to a new shape, and the angle (and so the aspect ratio) is unchanged.
//
// Runs against the real node wasm; skips when the gitignored builds are absent.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { PartConstraint, PartDoc } from '@/types/cad'
import { setSketchSolver, setSketchTopology } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { runHeadless, emptyDriveDoc } from '@/drive/headlessOps'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { setOccLoader } from '@/kernel/solveLocally'

const oc = occInstalled()
const solveBytes = loadSolver()
const topologyBytes = loadTopology()
const ready = oc && solveBytes

const FACTOR = 300 / 31.7
const HEIGHT = 31.7 * Math.tan((30 * Math.PI) / 180)

function triangleDoc(): PartDoc {
  const doc = emptyDriveDoc()
  const constraints: PartConstraint[] = [
    { id: 'co1', kind: 'coincident', a: '$abend', b: '$bcstart' },
    { id: 'co2', kind: 'coincident', a: '$bcend', b: '$caend' },
    { id: 'co3', kind: 'coincident', a: '$castart', b: '$abstart' },
    { id: 'o', kind: 'coincident', a: '$abstart', b: '@builtin_origin' },
    { id: 'h', kind: 'horizontal', target: '$ab' },
    { id: 'v', kind: 'vertical', target: '$bc' },
    { id: 'len', kind: 'length', target: '$ab', value: 31.7 },
    { id: 'ang', kind: 'angle', a: '$ab', b: '$ca', value: 30 },
  ]
  doc.features!.push({
    id: 'sk1',
    kind: 'sketch',
    plane: '@builtin_plane_front',
    entities: [
      { id: 'ab', kind: 'line' },
      { id: 'bc', kind: 'line' },
      { id: 'ca', kind: 'line' },
    ],
    initial: {
      ab: [0, 0, 31.7, 0],
      bc: [31.7, 0, 31.7, HEIGHT],
      ca: [0, 0, 31.7, HEIGHT],
    },
    constraints,
  } as never)
  return doc
}

function sketchFeature(doc: PartDoc | null) {
  const feature = doc?.features?.find(candidate => candidate.id === 'sk1')
  if (feature?.kind !== 'sketch') throw new Error('the run lost the sketch')
  return feature as unknown as {
    initial: Record<string, number[]>
    constraints: Array<{ id: string; value?: number }>
  }
}

describe.skipIf(!ready)('the first length dimension scales the sketch before the solve', () => {
  beforeAll(() => {
    setOccLoader(loadOcc)
    setSketchSolver(solveBytes!)
    setSketchTopology(topologyBytes)
  })
  afterAll(() => {
    setSketchSolver(null)
    setSketchTopology(null)
  })

  it('lands the typed 300 satisfied with the aspect ratio held and no solver drag', async () => {
    const run = await runHeadless({
      doc: triangleDoc(),
      steps: [{
        mutation: {
          type: 'set_constraint_value', featureId: 'sk1', constraintId: 'len', value: 300,
          rescale_about: [0, 0],
        },
      }],
    })
    expect(run.ok).toBe(true)
    expect(run.solve.lastError).toBeNull()
    // Fully constrained: the single length plus one angle and the origin anchor
    // close every degree of freedom, so the dimension solves clean.
    expect(run.features.filter(problem => problem.id === 'sk1')).toEqual([])

    const sketch = sketchFeature(run.doc)
    // Every authored coordinate is the pre-scale value times the factor: the
    // solve found the dimension already satisfied and moved nothing.
    const scaled = {
      ab: [0, 0, 300, 0],
      bc: [300, 0, 300, HEIGHT * FACTOR],
      ca: [0, 0, 300, HEIGHT * FACTOR],
    }
    for (const [id, expected] of Object.entries(scaled)) {
      const actual = sketch.initial[id]
      expect(actual).toHaveLength(expected.length)
      actual.forEach((value, index) => {
        expect(value, `${id}[${index}]`).toBeCloseTo(expected[index], 3)
      })
    }
    // Aspect ratio held: the 30 degree corner is unchanged by the scale.
    const height = sketch.initial.bc[3] - sketch.initial.bc[1]
    expect(height / sketch.initial.ab[2]).toBeCloseTo(Math.tan((30 * Math.PI) / 180), 6)
    expect(sketch.constraints.find(row => row.id === 'len')?.value).toBe(300)
  }, 180_000)
})
