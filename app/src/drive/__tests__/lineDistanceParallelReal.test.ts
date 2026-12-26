// @vitest-environment node
//
// A distance between two lines keeps them parallel. The fixture is the user's
// report (bugreports/20261226_1244_parallel_dimension_out_of_paralellism.md): a
// free line dimensioned to a projected edge whose own `horizontal` was deleted.
// The dimension read one point of the line, so dragging the other end swung it
// away while the sketch still read satisfied.
//
// Real kernel, gated like the other drive suites.

import { describe, it, expect } from 'vitest'
import type { PartDoc, SketchFeature } from '@/types/cad'
import { runHeadless } from '../headlessOps'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import {
  prepareDragContext, setSketchSolver, setSketchTopology, solveSketchDrag,
} from '@/kernel/features/sketch'
import fixture from './fixtures/line-distance-drifted.json'

const oc = occInstalled()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc && solveBytes

const SKETCH = 'Nnq_sRPFnip6-batwU4w92xB'
const FREE = 'Vy6T0Lkug47zTQeO'
const EDGE = 'IzI9zERNn2604RUb'
const VALUE = 6.540316

/** Signed distance of both ends of the free line from the projected edge. */
function endDistances(edge: readonly number[], free: readonly number[]): [number, number] {
  const [sx, sy, ex, ey] = edge
  const n = Math.hypot(ex - sx, ey - sy)
  const at = (x: number, y: number) => ((x - sx) * -(ey - sy) + (y - sy) * (ex - sx)) / n
  return [at(free[0], free[1]), at(free[2], free[3])]
}

async function solved(): Promise<{ sketch: SketchFeature; message: string }> {
  const out = await runHeadless({ doc: structuredClone(fixture) as unknown as PartDoc, steps: [] })
  expect(out.ok).toBe(true)
  const row = out.features.find(f => f.id === SKETCH)!
  expect(row.status).toBe('underconstrained')
  const sketch = (out.doc as PartDoc).features!.find(f => f.id === SKETCH) as SketchFeature
  return { sketch, message: row.message ?? '' }
}

describe.skipIf(!ready)('a line to line distance holds the direction (real OCC + Rust solver)', () => {
  it('turns the drifted line back and leaves it two degrees of freedom', async () => {
    const { sketch, message } = await solved()
    for (const distance of endDistances(sketch.initial![EDGE], sketch.initial![FREE])) {
      expect(distance).toBeCloseTo(VALUE, 5)
    }
    expect(message).toMatch(/\b2 degrees of freedom\b/)
    // Held by the solver alone: the document gains no `parallel` row.
    expect(sketch.constraints!.map(c => c.kind)).toEqual(['projection', 'line_distance'])
  }, 120_000)

  for (const end of ['end', 'start'] as const) {
    it(`stays parallel at every step while its ${end} is dragged`, async () => {
      const { sketch } = await solved()
      const ctx = prepareDragContext(sketch, FREE, end)!
      expect(ctx).not.toBeNull()
      const slot = ctx.layout.find(l => l.id === FREE)!.offset + (end === 'end' ? 2 : 0)
      const [x0, y0] = [ctx.params0[slot], ctx.params0[slot + 1]]
      let warm = [...ctx.params0]
      for (let step = 1; step <= 12; step++) {
        const frame = solveSketchDrag(ctx, warm, [x0 + step * 0.5, y0 + step * 0.4])!
        expect(frame).not.toBeNull()
        const at = (id: string) => {
          const line = frame.sketch[id] as { start: [number, number]; end: [number, number] }
          return [...line.start, ...line.end]
        }
        const [a, b] = endDistances(at(EDGE), at(FREE))
        // The drag solve is regularised toward the cursor, so it is close, not
        // exact; the reported drift was several millimetres.
        expect(Math.abs(a - b), `tilt at step ${step}`).toBeLessThan(0.05)
        expect(a, `distance at step ${step}`).toBeCloseTo(VALUE, 1)
        // It still follows the cursor along the free direction.
        expect(at(FREE)[end === 'end' ? 2 : 0], `slide at step ${step}`).toBeGreaterThan(x0 + step * 0.4)
        warm = frame.params
      }
    }, 120_000)
  }
})
