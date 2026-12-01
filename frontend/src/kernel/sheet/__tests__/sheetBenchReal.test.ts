// @vitest-environment node
// Log-only sheet transaction bench (spine, risk 1). Not part of any gate: run
// it with SHEET_BENCH=1 after the fixture changes.
import { describe, it, expect } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { flatFaceQuery, type Dict } from '@/kernel/sheet/__fixtures__/trackedParts'

const enabled = !!process.env.SHEET_BENCH
const oc = enabled && occInstalled() ? await loadOcc() : null
if (oc) {
  setSketchSolver(loadSolver())
  setSketchTopology(loadTopology())
}

const OUTSIDE: Dict = { id: 'plc', kind: 'plane', label: 'Outside', definition: { mode: 'offset', plane: '@builtin_plane_front', offset: -10 } }
function holeSketch(id: string, x: number, y: number): Dict {
  return {
    id, kind: 'sketch', label: id, plane: '@plc',
    entities: [{ id: 'p', kind: 'point' }], initial: { p: [x, y] },
    constraints: [{ id: 'fp', kind: 'fixed', target: { entity: 'p' } }],
  }
}
function hole(id: string, sketch: string): Dict {
  return { id, kind: 'hole', label: id, hole: { sketch: '@' + sketch, diameter: 4, depth_mode: 'through_all', direction: 'normal' } }
}
function plate(features: Dict[]): Dict {
  return {
    features: [
      { id: 'sk1', kind: 'sketch', label: 'Rect', plane: '@builtin_plane_front',
        entities: [{ id: 'b', kind: 'line' }, { id: 'r', kind: 'line' }, { id: 't', kind: 'line' }, { id: 'l', kind: 'line' }],
        initial: { b: [0, 0, 60, 0], r: [60, 0, 60, 40], t: [60, 40, 0, 40], l: [0, 40, 0, 0] },
        constraints: [
          { id: 'c1', kind: 'fixed', target: { entity: 'b' } },
          { id: 'c2', kind: 'coincident', a: { entity: 'b', point: 'end' }, b: { entity: 'r', point: 'start' } },
          { id: 'c3', kind: 'coincident', a: { entity: 'r', point: 'end' }, b: { entity: 't', point: 'start' } },
          { id: 'c4', kind: 'coincident', a: { entity: 't', point: 'end' }, b: { entity: 'l', point: 'start' } },
          { id: 'c5', kind: 'coincident', a: { entity: 'l', point: 'end' }, b: { entity: 'b', point: 'start' } },
        ] },
      { id: 'ex1', kind: 'extrude', label: 'Plate', sketch: '$sk1', distance: 2, operation: 'new' },
      ...features,
    ],
  }
}

const MEDIAN = (values: number[]): number => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)]

describe.skipIf(!enabled || !oc)('sheet transaction bench', () => {
  it('measures the transaction against the unarmed build', () => {
    const base = plate([
      OUTSIDE,
      holeSketch('skh1', 10, 10), hole('h1', 'skh1'),
      holeSketch('skh2', 30, 10), hole('h2', 'skh2'),
      holeSketch('skh3', 50, 10), hole('h3', 'skh3'),
      { id: 'fi1', kind: 'fillet', label: 'Fillet', fillet: { edges: [], radius: 0.5 } },
    ])
    const face = flatFaceQuery(oc!, plate([OUTSIDE, holeSketch('skh1', 10, 10), hole('h1', 'skh1')]))
    const trackedDoc = { ...base, features: [...(base.features as Dict[]), { id: 'sm1', kind: 'sheet_metal_start', label: 'Convert', sheet_metal_start: { fixed_face: face, k_factor: 0.44 } }] }

    const timings: Record<string, number[]> = { unarmed: [], armed: [] }
    for (let i = 0; i < 5; i++) {
      const a = new SharedHarness(oc!)
      const t0 = performance.now()
      a.run(base)
      timings.unarmed.push(performance.now() - t0)
      a.table.disposeAll()
      const b = new SharedHarness(oc!)
      const t1 = performance.now()
      b.run(trackedDoc)
      timings.armed.push(performance.now() - t1)
      b.table.disposeAll()
    }
    const unarmed = MEDIAN(timings.unarmed)
    const armed = MEDIAN(timings.armed)
    console.log(`[sheet bench] unarmed ${unarmed.toFixed(1)} ms, armed ${armed.toFixed(1)} ms, transaction+recognition ${(armed - unarmed).toFixed(1)} ms (${(((armed - unarmed) / unarmed) * 100).toFixed(1)}% of the build)`)
    expect(armed).toBeGreaterThan(0)
  }, 600_000)
})
