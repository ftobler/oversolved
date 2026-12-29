// @vitest-environment node
//
// Fillet, chamfer and shell failure messages. A refused blend says that it could
// not be built and names what was asked, and makes no claim about why (user
// decision, 2026-12-13): a cause guessed from a measurement was sometimes wrong,
// and the same edge refusing below a promised limit is worse than no limit at
// all. The shapes are re-created from the practice reports' text:
// - MCAD boxes F1: a radius of half the face width;
// - ppp0103 F1: a half-boss arc that runs tangentially into the plate's edges;
// - cast_bearing_unit F2 / kcl enclosure F2: one refused edge in a batch;
// - the user's edge, which refused at radius 1 and again at 0.3 (a near-tangent
//   circle-plus-chord body stands in for their box, so no radius rounds it);
// - slide_latch F2: the slider bar's two end groups, 16 edges as one pick,
//   refuse at radius 1 and the same group builds at 0.5;
// - Case_Seam_Lip F4: an inward shell as thick as the fillets collapses them.
// Real kernel, gated like the drive suites.

import { describe, it, expect } from 'vitest'
import { runHeadless, measureHeadless, selectHeadless, emptyDriveDoc } from '../headlessOps'
import { nonSketchProblems } from './buildProblems'
import type { ScriptStep } from '../scriptRunner'
import type { Selector } from '@/kernel/select'
import type { PartDoc } from '@/types/cad'
import type { FeatureProblem } from '../featureOutcome'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { FORBIDDEN } from '@/kernel/features/__tests__/refusalVocabulary'

const oc = occInstalled()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc && solveBytes

const m = (mutation: Record<string, unknown>): ScriptStep => ({ mutation } as ScriptStep)

// These fixtures are free profile geometry re-created from practice and bug
// reports (PPP0103 and the MCAD boxes). The underconstrained-sketch warning is
// the law's own subject and has dedicated tests; here it must not mask the
// feature failure the case is about, so only non-warning rows are asserted.
async function build(steps: ScriptStep[]): Promise<PartDoc> {
  const result = await runHeadless({ doc: emptyDriveDoc(), steps })
  expect(nonSketchProblems(result.features)).toEqual([])
  return result.doc as PartDoc
}

async function pick(doc: PartDoc, selector: Selector): Promise<string[]> {
  return (await selectHeadless(doc, selector))!.queries
}

async function apply(doc: PartDoc, mutation: Record<string, unknown>) {
  const result = await runHeadless({ doc, steps: [m(mutation)] })
  const id = mutation.featureId as string
  return { result, problem: result.features.find(feature => feature.id === id) }
}

async function volume(doc: PartDoc): Promise<number> {
  return (await measureHeadless(doc))!.measures.volume
}

// The refusal rule at the drive boundary, not just over the message builder:
// every fillet or chamfer problem a run reports must pass the same vocabulary,
// so a raw kernel reason leaking through a path the pure test does not cover
// fails here by name.
function expectNoCauseInBlends(features: readonly FeatureProblem[]): void {
  for (const feature of features) {
    if (feature.kind !== 'fillet' && feature.kind !== 'chamfer') continue
    expect(feature.message, feature.id).not.toMatch(FORBIDDEN)
  }
}

// The ppp0103 C-profile plate (16 thick) with an R8 half-boss at each end; the
// top boss's end arc continues tangentially into the plate's straight edges.
const PPP0103: ScriptStep[] = [
  m({ type: 'add_sketch', featureId: 'sk1', plane: '@builtin_plane_front' }),
  ...([
    ['line', [0, -47.5, 16, -47.5]], ['arc', [16, -29.5, 18, -90, 0]], ['line', [34, -29.5, 34, 29.5]],
    ['arc', [16, 29.5, 18, 0, 90]], ['line', [16, 47.5, 0, 47.5]], ['line', [0, 47.5, 0, 29.5]],
    ['line', [0, 29.5, 11, 29.5]], ['arc', [11, 22.5, 7, 0, 90]], ['line', [18, 22.5, 18, -26.5]],
    ['arc', [11, -26.5, 7, -90, 0]], ['line', [11, -33.5, 0, -33.5]], ['line', [0, -33.5, 0, -47.5]],
  ] as const).map(([kind, params]) => m({ type: 'add_entity', featureId: 'sk1', kind, params: [...params] })),
  m({ type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 16, operation: 'new' }),
  m({ type: 'add_plane', featureId: 'pl1', definition: { mode: 'offset', plane: '@builtin_plane_top', offset: 47.5 } }),
  m({ type: 'add_sketch', featureId: 'sk2', plane: '@pl1' }),
  m({ type: 'add_entity', featureId: 'sk2', kind: 'circle', params: [0, -8, 8] }),
  m({ type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk2', distance: 18, direction: 'reverse' }),
  m({ type: 'add_plane', featureId: 'pl2', definition: { mode: 'offset', plane: '@builtin_plane_top', offset: -33.5 } }),
  m({ type: 'add_sketch', featureId: 'sk3', plane: '@pl2' }),
  m({ type: 'add_entity', featureId: 'sk3', kind: 'circle', params: [0, -8, 8] }),
  m({ type: 'add_extrude', featureId: 'ex3', sketchQuery: '$sk3', distance: 23, direction: 'reverse' }),
]

// The slider bar of the slide_latch practice run (F2): a 25.5 x 9.5 section on
// the right plane, extruded 46 forward and 20 back. The four long edges then
// get fiBar at 0.75, and each end face is left with 4 straight edges and 4
// arcs, the 16-edge group the run picked as fiEnds. The run's radius 1 refused
// that group with a bare build_not_done and it bisected by hand to 0.5.
const SLIDER_BAR: ScriptStep[] = [
  m({ type: 'add_sketch', featureId: 'skBar', plane: '@builtin_plane_right' }),
  m({ type: 'add_entity', featureId: 'skBar', kind: 'line', entityId: 'br1', params: [-12.75, 2.25, 12.75, 2.25] }),
  m({ type: 'add_entity', featureId: 'skBar', kind: 'line', entityId: 'br2', params: [12.75, 2.25, 12.75, 11.75] }),
  m({ type: 'add_entity', featureId: 'skBar', kind: 'line', entityId: 'br3', params: [12.75, 11.75, -12.75, 11.75] }),
  m({ type: 'add_entity', featureId: 'skBar', kind: 'line', entityId: 'br4', params: [-12.75, 11.75, -12.75, 2.25] }),
  m({ type: 'add_constraint', featureId: 'skBar', kind: 'coincident', targets: ['vertex:skBar:br1:end', 'vertex:skBar:br2:start'] }),
  m({ type: 'add_constraint', featureId: 'skBar', kind: 'coincident', targets: ['vertex:skBar:br2:end', 'vertex:skBar:br3:start'] }),
  m({ type: 'add_constraint', featureId: 'skBar', kind: 'coincident', targets: ['vertex:skBar:br3:end', 'vertex:skBar:br4:start'] }),
  m({ type: 'add_constraint', featureId: 'skBar', kind: 'coincident', targets: ['vertex:skBar:br4:end', 'vertex:skBar:br1:start'] }),
  m({ type: 'add_constraint', featureId: 'skBar', kind: 'equal_length', targets: ['entity:skBar:br1', 'entity:skBar:br3'] }),
  m({ type: 'add_constraint', featureId: 'skBar', kind: 'equal_length', targets: ['entity:skBar:br2', 'entity:skBar:br4'] }),
  m({ type: 'add_constraint', featureId: 'skBar', kind: 'horizontal', targets: ['entity:skBar:br1'] }),
  m({ type: 'add_constraint', featureId: 'skBar', kind: 'vertical', targets: ['entity:skBar:br2'] }),
  m({ type: 'add_constraint', featureId: 'skBar', kind: 'length', targets: ['entity:skBar:br1'], value: 25.5 }),
  m({ type: 'add_constraint', featureId: 'skBar', kind: 'length', targets: ['entity:skBar:br2'], value: 9.5 }),
  m({ type: 'add_constraint', featureId: 'skBar', kind: 'point_distance_x', targets: ['@builtin_origin', 'vertex:skBar:br1:start'], value: 12.75, sign: -1 }),
  m({ type: 'add_constraint', featureId: 'skBar', kind: 'point_distance_y', targets: ['@builtin_origin', 'vertex:skBar:br1:start'], value: 2.25, sign: 1 }),
  m({ type: 'add_extrude', featureId: 'exBar', sketchQuery: '$skBar', distance: 46, direction: 'normal', operation: 'new' }),
  m({ type: 'add_extrude', featureId: 'exBar2', sketchQuery: '$skBar', distance: 20, direction: 'reverse', operation: 'add' }),
]

describe.skipIf(!ready)('edge modifier and shell failure messages (real OCC + Rust solver)', () => {
  it('a radius past what the face admits says it could not be built, with no limit', async () => {
    // 20 x 30 footprint extruded 40 along Y: the four Y edges bound the 20 mm faces.
    const doc = await build([
      m({ type: 'add_sketch', featureId: 'sk1', plane: '@builtin_plane_top' }),
      m({ type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [20, 30] }),
      m({ type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 40, operation: 'new' }),
    ])
    const edges = await pick(doc, { kind: 'edge', where: { parallel: [0, 1, 0] } })
    expect(edges).toHaveLength(4)
    const full = await apply(doc, { type: 'add_fillet', featureId: 'fi1', edges, radius: 10.1 })
    const message = String(full.problem?.message ?? '')
    expect(message).toContain('fillet: body_ex1: could not be built with radius 10.1 on the picked edge(s)')
    for (const claim of ['consumes', 'use <', 'adjacent face', 'smaller']) {
      expect(message).not.toContain(claim)
    }
    const fits = await apply(doc, { type: 'add_fillet', featureId: 'fi1', edges, radius: 9.99 })
    expect(fits.problem).toBeUndefined()
    expect(await volume(fits.result.doc as PartDoc)).toBeCloseTo(20 * 30 * 40 - (4 - Math.PI) * 9.99 ** 2 * 40, 3)
  }, 120_000)

  it('names the refused edge of a partial build, with no cause and no tangent note', async () => {
    const doc = await build(PPP0103)
    const arc = await pick(doc, { kind: 'edge', where: { and: [{ within: { axis: 'y', min: 47.4 } }, { type: 'arc' }] } })
    const circle = await pick(doc, { kind: 'edge', where: { and: [{ within: { axis: 'y', max: -56.4 } }, { type: 'circle' }] } })
    expect(arc).toHaveLength(1)
    expect(circle).toHaveLength(1)
    const before = await volume(doc)

    const alone = await apply(doc, { type: 'add_fillet', featureId: 'fi1', edges: arc, radius: 0.5 })
    expect(alone.problem?.status).toBe('exception')
    expect(alone.problem?.message).toContain('could not be built with radius 0.5 on the picked edge(s)')
    expect(alone.problem?.message).not.toMatch(/tangent|chain/)

    for (const mutation of [
      { type: 'add_fillet', featureId: 'fi1', edges: [...arc, ...circle], radius: 0.5 },
      { type: 'add_chamfer', featureId: 'fi1', edges: [...arc, ...circle], distance: 1 },
    ]) {
      const both = await apply(doc, mutation)
      expect(both.problem?.status, mutation.type).toBe('partial')
      expect(both.problem?.message, mutation.type).toMatch(/edges\[0\] \(curve at [^)]*\): could not be built/)
      expect(both.problem?.message, mutation.type).not.toMatch(/tangent|chain/)
      expect(await volume(both.result.doc as PartDoc), mutation.type).toBeLessThan(before - 1e-3)
    }
  }, 120_000)

  it('the user case: one box edge refuses at radius 1 and at 0.3 with the same sentence shape', async () => {
    // A circle with a chord 0.5 mrad off tangent: the two vertical corners are
    // true near-tangencies, so no radius rounds them. The user saw the same
    // refusal at 1 and at 0.3 under two different explanations; here the only
    // difference is the value.
    const radius = 10
    const alpha = 0.0005
    const c = radius * Math.sin(alpha)
    const d = radius * Math.cos(alpha)
    const alphaDeg = (alpha * 180) / Math.PI
    const doc = await build([
      m({ type: 'add_sketch', featureId: 'sk1', plane: '@builtin_plane_front' }),
      m({ type: 'add_entity', featureId: 'sk1', kind: 'arc', params: [0, 0, radius, 90 + alphaDeg, 450 - alphaDeg], entityId: 'major' }),
      m({ type: 'add_entity', featureId: 'sk1', kind: 'line', params: [c, d, -c, d], entityId: 'chord' }),
      m({ type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10, operation: 'new' }),
    ])
    const verticals = await pick(doc, { kind: 'edge', where: { parallel: [0, 0, 1] } })
    expect(verticals.length).toBeGreaterThan(0)

    const refusal = async (value: number): Promise<string> => {
      const { problem } = await apply(doc, { type: 'add_fillet', featureId: 'fi1', edges: [verticals[0]], radius: value })
      expect(problem?.status).toBe('exception')
      return String(problem?.message ?? '')
    }
    const big = await refusal(1)
    const small = await refusal(0.3)
    expect(big).toBe('fillet: body_ex1: could not be built with radius 1 on the picked edge(s)')
    expect(small).toBe('fillet: body_ex1: could not be built with radius 0.3 on the picked edge(s)')
    expect(big.replace('radius 1 ', 'radius 0.3 ')).toBe(small)
  }, 120_000)

  it('the slide_latch slider bar: a whole end group refuses at radius 1 and builds at 0.5', async () => {
    const solidRun = await runHeadless({ doc: emptyDriveDoc(), steps: SLIDER_BAR })
    // The run's section is fully constrained, so the fixture keeps its own
    // constraints rather than a free stand-in.
    expect(solidRun.features).toEqual([])
    const solid = solidRun.doc as PartDoc
    const long = await pick(solid, { kind: 'edge', where: { parallel: [1, 0, 0] } })
    expect(long).toHaveLength(4)
    const rounded = await apply(solid, { type: 'add_fillet', featureId: 'fiBar', edges: long, radius: 0.75 })
    expect(rounded.problem).toBeUndefined()
    const doc = rounded.result.doc as PartDoc

    // Each end face's boundary is 4 lines and the 4 arcs the long-edge rounds
    // left on it. Both ends go in as one pick, the 16 queries the run used.
    const ends: string[] = []
    for (const side of ['min', 'max'] as const) {
      const picked = await selectHeadless(doc, { kind: 'edge', where: { extreme: { axis: [1, 0, 0], side } } })
      const items = picked!.items
      expect(items.filter(item => item.geometry.kind === 'line')).toHaveLength(4)
      expect(items.filter(item => item.geometry.kind === 'arc')).toHaveLength(4)
      ends.push(...items.map(item => item.query))
    }
    expect(ends).toHaveLength(16)

    const before = await volume(doc)
    const full = await apply(doc, { type: 'add_fillet', featureId: 'fiEnds', edges: ends, radius: 1 })
    expect(full.problem?.status).toBe('exception')
    expect(full.problem?.message).toContain('could not be built with radius 1 on the picked edge(s)')
    expectNoCauseInBlends(full.result.features)

    const fits = await apply(doc, { type: 'add_fillet', featureId: 'fiEnds', edges: ends, radius: 0.5 })
    expect(fits.problem).toBeUndefined()
    expectNoCauseInBlends(fits.result.features)
    expect(await volume(fits.result.doc as PartDoc)).toBeLessThan(before - 1e-3)
  }, 120_000)

  it('names the one edge of a batch that cannot fit, and builds the rest', async () => {
    // A 2 mm plate under a 10 mm block: r 3 fits the block's top edges but not
    // the plate's rim, whose side face is 2 mm tall.
    const doc = await build([
      m({ type: 'add_sketch', featureId: 'sk1', plane: '@builtin_plane_top' }),
      m({ type: 'add_rect', featureId: 'sk1', p0: [-20, -20], p1: [20, 20] }),
      m({ type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 2, operation: 'new' }),
      m({ type: 'add_plane', featureId: 'pl1', definition: { mode: 'offset', plane: '@builtin_plane_top', offset: 2 } }),
      m({ type: 'add_sketch', featureId: 'sk2', plane: '@pl1' }),
      m({ type: 'add_rect', featureId: 'sk2', p0: [-5, -5], p1: [5, 5] }),
      m({ type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk2', distance: 10 }),
    ])
    const block = await pick(doc, { kind: 'edge', where: { and: [{ within: { axis: 'y', min: 11.9 } }, { parallel: [1, 0, 0] }] } })
    const rim = await pick(doc, {
      kind: 'edge',
      where: { and: [{ within: { axis: 'y', min: 1.9, max: 2.1 } }, { parallel: [1, 0, 0] }, { within: { axis: 'z', min: 19.9 } }] },
    })
    const { problem } = await apply(doc, { type: 'add_fillet', featureId: 'fi1', edges: [...block, ...rim], radius: 3 })
    expect(problem?.status).toBe('partial')
    expect(problem?.message).toContain(`edges[${block.length}] (line at [0, 2, 20]): could not be built`)
  }, 120_000)

  it('an inward shell as thick as the fillets names the fillet radius; outward builds', async () => {
    const doc = await build([
      m({ type: 'add_sketch', featureId: 'sk1', plane: '@builtin_plane_top' }),
      m({ type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [30, 20] }),
      m({ type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10, operation: 'new' }),
    ])
    const vertical = await pick(doc, { kind: 'edge', where: { parallel: [0, 1, 0] } })
    const rounded = (await apply(doc, { type: 'add_fillet', featureId: 'fi1', edges: vertical, radius: 2 })).result.doc as PartDoc
    const top = await pick(rounded, { kind: 'face', where: { and: [{ parallel: [0, 1, 0] }, { extreme: { axis: [0, 1, 0], side: 'max' } }] } })
    const inward = await apply(rounded, { type: 'add_shell', featureId: 'sh1', faces: top, thickness: 2, direction: 'inward' })
    expect(inward.problem?.message).toContain('inward thickness 2 >= fillet radius 2')
    const outward = await apply(rounded, { type: 'add_shell', featureId: 'sh1', faces: top, thickness: 2, direction: 'outward' })
    expect(outward.problem).toBeUndefined()
  }, 120_000)
})
