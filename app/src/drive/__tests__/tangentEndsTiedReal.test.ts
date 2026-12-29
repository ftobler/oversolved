// @vitest-environment node
//
// A line and an arc whose ends lie on each other's curve, tangent, are one
// corner even though no constraint says "end to end". The fixtures are the
// user's two reports of one sketch: the area came out garbled, or not at all,
// and nothing in the sketch said why. The app has to work the corner out by
// itself: same area and same numbers as with the ends joined, and the
// constraint list stays as drawn.
//
// Real kernel, gated like the other drive suites.

import { describe, it, expect } from 'vitest'
import type { PartDoc, SketchFeature } from '@/types/cad'
import { runHeadless, measureHeadless } from '../headlessOps'
import type { ScriptStep } from '../scriptRunner'
import { partSolvePayload } from '../solveWriteBack'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader, solveLocally } from '@/kernel/solveLocally'
import {
  prepareDragContext, setSketchSolver, setSketchTopology, solveSketchDrag, type SketchResult,
} from '@/kernel/features/sketch'
import { featureById } from '@/testing/featureAccess'
import { nonSketchProblems } from './buildProblems'
import underconstrained from './fixtures/tangent-ends-tied-underconstrained.json'
import constrained from './fixtures/tangent-ends-tied-constrained.json'

const oc = occInstalled()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc && solveBytes

const SKETCH = '4WFor7lWy9BLj1xvGE_iONGy'
const SIDE = 'eEqLpWEoNOSirf4l'
const ARC = 'QpLueI3Tghq_6QKx'
const TANGENT = 'c_tangent_RvJ_85Ev'
const RADIUS = 'c_radius_xJslEeir'
const LENGTH = 'c_length_VeCe6BBM'
const ANGLE = 'c_angle_3_Gwzp9D'
/** The two rows that tie the corner: line start on the arc, arc start on the line. */
const TIES = ['c_coincident_uV5zvprl', 'c_coincident_AJyMyews']

const REPORTS = [
  { name: 'the garbled area', fixture: underconstrained, status: 'underconstrained', volume: 1033.09 },
  { name: 'the missing area', fixture: constrained, status: 'fullyconstrained', volume: 624.29 },
]

type Edit = (sketch: SketchFeature) => void

function docOf(fixture: unknown, ...edits: Edit[]): PartDoc {
  const doc = structuredClone(fixture) as PartDoc
  for (const edit of edits) edit(featureById(doc, SKETCH, 'sketch'))
  return doc
}

const without = (...ids: string[]): Edit => sketch => {
  sketch.constraints = sketch.constraints!.filter(c => !ids.includes(c.id))
}

/** What the user would have drawn by hand: the two ends as one point. */
const joined: Edit = sketch => {
  without(...TIES)(sketch)
  sketch.constraints!.push({
    id: 'joined', kind: 'coincident', a: `$${SIDE}start`, b: `$${ARC}start`,
  })
}

const dimension = (id: string, value: number): Edit => sketch => {
  const row = sketch.constraints!.find(c => c.id === id) as { value?: number }
  row.value = value
}

async function solve(doc: PartDoc): Promise<SketchResult> {
  const response = await solveLocally(partSolvePayload(doc, 'tied'))
  return response!.result[SKETCH] as unknown as SketchResult
}

function areasOf(result: SketchResult): number {
  return (result.topology as { surfaces: unknown[] }).surfaces.length
}

const extrude: ScriptStep = {
  mutation: { type: 'add_extrude', featureId: 'ex1', sketchQuery: `$${SKETCH}`, distance: 1, operation: 'new' },
} as ScriptStep

async function extruded(doc: PartDoc) {
  const built = await runHeadless({ doc, steps: [extrude] })
  expect(built.ok).toBe(true)
  expect(nonSketchProblems(built.features)).toEqual([])
  const measured = await measureHeadless(built.doc!)
  expect(measured!.ok).toBe(true)
  return { doc: built.doc!, measures: measured!.measures }
}

/** Where the arc starts and where the side line starts, from solved params. */
function cornerGap(geometry: Record<string, number[]>): number {
  const [cx, cy, r, start] = geometry[ARC]
  const [x, y] = geometry[SIDE]
  const a = start * Math.PI / 180
  return Math.hypot(cx + r * Math.cos(a) - x, cy + r * Math.sin(a) - y)
}

describe.skipIf(!ready)('tangent ends tied on each other (real OCC + Rust solver)', () => {
  for (const { name, fixture, status, volume } of REPORTS) {
    describe(name, () => {
      it('solves to the numbers of the joined corner and marks no row', async () => {
        const tied = await solve(docOf(fixture))
        const reference = await solve(docOf(fixture, joined))
        expect(tied.status.replace(/_/g, '')).toBe(status)
        expect(tied.status).toBe(reference.status)
        expect(tied.dof).toBe(reference.dof)
        expect(tied.solver_warning).toBe(reference.solver_warning)
        expect(areasOf(tied)).toBe(1)
        for (const [id, params] of Object.entries(reference.geometry!)) {
          params.forEach((value, i) => {
            expect(Math.abs(tied.geometry![id][i] - value), `${id}[${i}]`).toBeLessThan(1e-6)
          })
        }
        const marked = Object.entries(tied.constraints!)
          .filter(([, c]) => 'superfluous' in c || 'culprit' in c || 'at_extreme' in c)
        expect(marked).toEqual([])
        expect(tied.dropped_constraints).toBeUndefined()
      }, 120_000)

      it('extrudes to the solid of the joined corner and leaves the rows as drawn', async () => {
        const tied = await extruded(docOf(fixture))
        const reference = await extruded(docOf(fixture, joined))
        expect(tied.measures.bodies).toBe(1)
        expect(tied.measures.faces).toBe(7)
        expect(tied.measures.volume).toBeCloseTo(reference.measures.volume, 4)
        expect(tied.measures.volume).toBeCloseTo(volume, 1)
        expect(featureById(tied.doc, SKETCH, 'sketch').constraints)
          .toEqual(featureById(docOf(fixture), SKETCH, 'sketch').constraints)
      }, 120_000)

      it('builds the same solid without the tangent row', async () => {
        const tied = await extruded(docOf(fixture, without(TANGENT)))
        expect(tied.measures.bodies).toBe(1)
        expect(tied.measures.faces).toBe(7)
        // The two rows alone let the ends stop anywhere the curves still touch.
        expect(tied.measures.volume).toBeCloseTo(volume, 1)
      }, 120_000)
    })
  }

  it('gives one area over radius, side and angle', async () => {
    const variants: Edit[][] = [
      ...[2, 5, 8, 9.5, 10.5, 12].map(r => [dimension(RADIUS, r)]),
      ...[18, 25, 32, 40].map(l => [dimension(LENGTH, l)]),
      ...[100, 110, 130, 140].map(a => [dimension(ANGLE, a)]),
    ]
    for (const edits of variants) {
      const tied = await solve(docOf(constrained, ...edits))
      const reference = await solve(docOf(constrained, ...edits, joined))
      const label = JSON.stringify(tied.geometry![ARC])
      expect(tied.status, label).toBe(reference.status)
      expect(areasOf(tied), label).toBe(1)
      expect(areasOf(reference), label).toBe(1)
      expect(cornerGap(tied.geometry!), label).toBeLessThan(1e-6)
    }
  }, 240_000)

  it('keeps the corner together while it is dragged', async () => {
    const solved = await runHeadless({ doc: docOf(underconstrained), steps: [] })
    const sketch = featureById(solved.doc!, SKETCH, 'sketch')
    const ctx = prepareDragContext(sketch, SIDE, 'start')!
    expect(ctx).not.toBeNull()
    const slot = ctx.layout.find(l => l.id === SIDE)!.offset
    const [x0, y0] = [ctx.params0[slot], ctx.params0[slot + 1]]
    const arc = ctx.layout.find(l => l.id === ARC)!.offset
    let warm = [...ctx.params0]
    for (let step = 1; step <= 10; step++) {
      const frame = solveSketchDrag(ctx, warm, [x0, y0 - step * 0.5])!
      expect(frame).not.toBeNull()
      warm = frame.params
      const geometry = { [ARC]: warm.slice(arc, arc + 5), [SIDE]: warm.slice(slot, slot + 4) }
      expect(cornerGap(geometry), `gap at step ${step}`).toBeLessThan(1e-3)
    }
    expect(Math.abs(warm[slot + 1] - y0), 'the drag moved the corner').toBeGreaterThan(1)
  }, 120_000)
})
