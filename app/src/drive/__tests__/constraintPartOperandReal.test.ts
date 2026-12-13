// @vitest-environment node
//
// A body edge named straight in an `add_constraint` script target, as a
// `{selector}` and as the `?` query `select` returned: the drive plans the
// projection the editor plans, stores the constraint over it, reuses the
// projection on a second row, and refuses a body-only set with the editor's
// sentence. Real OCC + Rust solver; skips when either is absent.
import { describe, it, expect } from 'vitest'
import type { PartDoc, SketchFeature } from '@/types/cad'
import { runHeadless, emptyDriveDoc, selectHeadless } from '../headlessOps'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import type { ScriptStep } from '../scriptRunner'

const oc = occInstalled()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc && solveBytes

const step = (mutation: Record<string, unknown>): ScriptStep => ({ mutation } as ScriptStep)

const BOX_STEPS: ScriptStep[] = [
  step({ type: 'add_sketch', featureId: 'sk1', label: 'Box', plane: '@builtin_plane_top' }),
  step({ type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [40, 30], p0Ref: '@builtin_origin', dimensions: true }),
  step({ type: 'add_extrude', featureId: 'ex1', label: 'Box', sketchQuery: '$sk1', distance: 10, operation: 'new' }),
]

const frontEdgeSelector = {
  selector: { kind: 'edge', where: { center: { point: [20, 0, 0] } } },
}

function sketchOf(doc: PartDoc | null): SketchFeature {
  const feature = doc?.features?.find(candidate => candidate.id === 'sk2')
  if (feature?.kind !== 'sketch') throw new Error('sk2 is not a sketch')
  return feature
}

function sketchProblem(run: Awaited<ReturnType<typeof runHeadless>>): { status: string; message?: string } | undefined {
  return run.features.find(problem => problem.id === 'sk2' && problem.status !== 'underconstrained')
}

describe.skipIf(!ready)('a body edge as an add_constraint target (real OCC + Rust solver)', () => {
  it('projects a selector edge, authors the row, and reuses the projection', async () => {
    const box = await runHeadless({ doc: emptyDriveDoc(), steps: BOX_STEPS })
    expect(box.ok).toBe(true)
    const base = await runHeadless({
      doc: box.doc as PartDoc,
      steps: [
        step({ type: 'add_sketch', featureId: 'sk2', label: 'Operands', plane: '@builtin_plane_front' }),
        step({ type: 'add_entity', featureId: 'sk2', kind: 'line', params: [2, 2, 12, 8], entityId: 'l1' }),
        step({ type: 'add_entity', featureId: 'sk2', kind: 'line', params: [2, 10, 12, 14], entityId: 'l2' }),
      ],
    })
    expect(base.ok).toBe(true)

    const authored = await runHeadless({
      doc: base.doc as PartDoc,
      steps: [step({
        type: 'add_constraint', featureId: 'sk2', kind: 'parallel',
        targets: ['entity:sk2:l1', frontEdgeSelector],
      })],
    })
    expect(authored.ok).toBe(true)
    expect(sketchProblem(authored)).toBeUndefined()
    const sketch = sketchOf(authored.doc)
    const projections = (sketch.constraints ?? []).filter(c => c.kind === 'projection')
    expect(projections).toHaveLength(1)
    expect((sketch.constraints ?? []).filter(c => c.kind === 'parallel')).toHaveLength(1)
    const projectionId = String(projections[0].target).replace(/^\$/, '')
    const edge = sketch.initial![projectionId]
    const line = sketch.initial!.l1
    const cross = (line[2] - line[0]) * (edge[3] - edge[1]) - (line[3] - line[1]) * (edge[2] - edge[0])
    expect(Math.abs(cross)).toBeLessThan(1e-6)

    // The same body edge again, this time as the raw query: the recorded
    // projection is reused, so the document still holds one projection.
    const edgeQuery = (await selectHeadless(authored.doc as PartDoc, {
      kind: 'edge', where: { center: { point: [20, 0, 0] } },
    }))!.queries[0]
    const second = await runHeadless({
      doc: authored.doc as PartDoc,
      steps: [step({
        type: 'add_constraint', featureId: 'sk2', kind: 'parallel',
        targets: ['entity:sk2:l2', edgeQuery],
      })],
    })
    expect(second.ok).toBe(true)
    const afterSecond = sketchOf(second.doc)
    expect((afterSecond.constraints ?? []).filter(c => c.kind === 'projection')).toHaveLength(1)
    expect((afterSecond.constraints ?? []).filter(c => c.kind === 'parallel')).toHaveLength(2)
  }, 240_000)

  it('refuses two body edges with the editor sentence and stores no projection', async () => {
    const box = await runHeadless({ doc: emptyDriveDoc(), steps: BOX_STEPS })
    expect(box.ok).toBe(true)
    const base = await runHeadless({
      doc: box.doc as PartDoc,
      steps: [
        step({ type: 'add_sketch', featureId: 'sk2', label: 'Operands', plane: '@builtin_plane_front' }),
        step({ type: 'add_entity', featureId: 'sk2', kind: 'line', params: [2, 2, 12, 8], entityId: 'l1' }),
      ],
    })
    expect(base.ok).toBe(true)
    const refused = await runHeadless({
      doc: base.doc as PartDoc,
      steps: [step({
        type: 'add_constraint', featureId: 'sk2', kind: 'parallel',
        targets: [
          { selector: { kind: 'edge', where: { center: { point: [20, 0, 0] } } } },
          { selector: { kind: 'edge', where: { center: { point: [20, 0, -30] } } } },
        ],
      })],
    })
    expect(refused.ok).toBe(false)
    expect(refused.outcome.steps[0].error?.message)
      .toBe('Both picks are body geometry; nothing in the sketch would move.')
    expect((sketchOf(refused.doc).constraints ?? []).filter(c => c.kind === 'projection')).toHaveLength(0)
  }, 240_000)
})
