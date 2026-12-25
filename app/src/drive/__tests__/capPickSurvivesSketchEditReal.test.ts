// @vitest-environment node
//
// The report's reproduction as drive steps: a sketch on the front face of an
// extrude and a fillet on that face's top edge, then the profile sketch is
// edited the five ways the user edits it. All of them kept the extrude and its
// front face, so all of them must keep both features (plan
// bug-cap-pick-lost-on-sketch-edit).

import { beforeAll, describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { runHeadless, selectHeadless, seedBuiltins } from '../headlessOps'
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
const step = (mutation: Record<string, unknown>): ScriptStep => ({ mutation } as ScriptStep)

const line = (id: string, params: number[]): ScriptStep =>
  step({ type: 'add_entity', featureId: 'sk1', kind: 'line', params, entityId: id })
const constrain = (kind: string, targets: string[], value?: number): ScriptStep =>
  step({ type: 'add_constraint', featureId: 'sk1', kind, targets, ...(value === undefined ? {} : { value }) })
const join = (a: string, b: string): ScriptStep =>
  constrain('coincident', [`vertex:sk1:${a}:end`, `vertex:sk1:${b}:start`])
const bottomLine = (id: string): ScriptStep[] => [
  line(id, [0, 0, 40, 0]), join(id, 'right'), join('left', id), constrain('horizontal', [`entity:sk1:${id}`]),
]

/** The 40 x 30 profile, constrained so an edit of it moves nothing else. */
const PROFILE: ScriptStep[] = [
  step({ type: 'add_sketch', featureId: 'sk1', plane: '@builtin_plane_front' }),
  line('right', [40, 0, 40, 30]), line('top', [40, 30, 0, 30]), line('left', [0, 30, 0, 0]),
  join('right', 'top'), join('top', 'left'),
  ...bottomLine('bottom'),
  constrain('vertical', ['entity:sk1:right']), constrain('vertical', ['entity:sk1:left']),
  constrain('coincident', ['vertex:sk1:left:end', '@builtin_origin']),
  constrain('length', ['entity:sk1:right'], 30),
  constrain('length', ['entity:sk1:top'], 40),
  step({ type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10, operation: 'new' }),
]

/** Each edit of the profile, given the id of its width dimension. */
const EDITS: [string, (width: string) => ScriptStep[]][] = [
  ['a length change', (width) => [step({ type: 'set_constraint_value', featureId: 'sk1', constraintId: width, value: 60 })]],
  ['a separate second rectangle', () => [step({ type: 'add_rect', featureId: 'sk1', p0: [60, 0], p1: [70, 10] })]],
  ['a hole', () => [step({ type: 'add_entity', featureId: 'sk1', kind: 'circle', params: [10, 10, 3], entityId: 'hole' })]],
  ['the bottom line redrawn', () => [step({ type: 'delete', targets: ['entity:sk1:bottom'] }), ...bottomLine('redrawn')]],
  ['a line drawn across', () => [line('across', [0, 12, 40, 12])]],
]

describe.skipIf(!ready)('a face sketch and a rim fillet survive a profile edit (real OCC)', () => {
  let doc: PartDoc
  let width: string
  let front: string

  beforeAll(async () => {
    const empty = seedBuiltins({ version: 1, kind: 'part', features: [] } as PartDoc)
    const base = await runHeadless({ doc: empty, steps: PROFILE })
    expect(base.outcome.steps.filter((s) => !s.ok)).toEqual([])
    width = base.outcome.steps[PROFILE.length - 2].createdIds![0]
    expect(nonSketchProblems(base.features)).toEqual([])
    const pick = async (selector: unknown): Promise<string> => {
      const { queries } = (await selectHeadless(base.doc as PartDoc, selector))!
      expect(queries).toHaveLength(1)
      return queries[0]
    }
    front = await pick({ kind: 'face', where: { within: { axis: 'z', min: 9.9 } } })
    const rim = await pick({
      kind: 'edge', where: { and: [{ within: { axis: 'z', min: 9.9 } }, { within: { axis: 'y', min: 29.9 } }] },
    })
    const built = await runHeadless({
      doc: base.doc as PartDoc,
      steps: [
        step({ type: 'add_sketch', featureId: 'sk2', plane: front }),
        step({ type: 'add_entity', featureId: 'sk2', kind: 'circle', params: [0, 0, 2], entityId: 'mark' }),
        step({ type: 'add_fillet', featureId: 'fil1', edges: [rim], radius: 1 }),
      ],
    })
    expect(built.ok).toBe(true)
    expect(nonSketchProblems(built.features)).toEqual([])
    doc = built.doc as PartDoc
  }, 240_000)

  it.each(EDITS)('%s', async (_name, steps) => {
    const edited = await runHeadless({ doc, steps: steps(width) })
    expect(edited.outcome.steps.filter((s) => !s.ok)).toEqual([])
    expect(edited.ok).toBe(true)
    expect(nonSketchProblems(edited.features)).toEqual([])
    // Every edit leaves exactly the one blend the picked rim asked for.
    const blends = (await selectHeadless(edited.doc as PartDoc, {
      kind: 'face', where: { and: [{ type: 'cylinderface' }, { created_by: 'fil1' }] },
    }))!
    expect(blends.queries).toHaveLength(1)
  }, 240_000)

  it('a projection of the picked face still finds its boundary after the edit', async () => {
    const steps = [
      ...EDITS[1][1](width),
      step({ type: 'add_sketch', featureId: 'sk3', plane: '@builtin_plane_front' }),
      step({ type: 'add_projected_entity', featureId: 'sk3', source: front }),
    ]
    const edited = await runHeadless({ doc, steps })
    expect(edited.outcome.steps.filter((s) => !s.ok)).toEqual([])
    expect(nonSketchProblems(edited.features)).toEqual([])
    const sk3 = (edited.doc as PartDoc).features!.find((f) => f.id === 'sk3') as unknown as {
      constraints: { kind: string; members?: Record<string, string> }[]
    }
    expect(Object.keys(sk3.constraints.find((c) => c.kind === 'projection')!.members!)).toHaveLength(4)
  }, 240_000)
})
