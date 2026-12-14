// @vitest-environment node
//
// The pattern through the drive surface with a real kernel: one `add_pattern`
// call over an authored plate and slot must land the same body the kernel test
// measures, and the reply must report the feature clean. This is the MCP round
// trip: the mutation goes in as JSON, the document comes back and the measured
// volume is the kernel's own answer.
//
// Skips when OCC.js or the sketch solver is absent.

import { describe, it, expect } from 'vitest'
import type { PartDoc, PartFeature } from '@/types/cad'
import { runHeadless, measureHeadless, seedBuiltins } from '../headlessOps'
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

function rectSketch(id: string, w: number, h: number, x0 = 0, y0 = 0, plane = '@builtin_plane_front'): PartFeature {
  const points: [number, number][] = [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]]
  const entities = points.map((_, i) => ({ id: `l${i}`, kind: 'line' }))
  const initial: Record<string, number[]> = {}
  const constraints: Record<string, unknown>[] = []
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length]
    initial[`l${i}`] = [a[0], a[1], b[0], b[1]]
    constraints.push({
      id: `c${i}`, kind: 'coincident',
      a: { entity: `l${i}`, point: 'end' },
      b: { entity: `l${(i + 1) % points.length}`, point: 'start' },
    })
    constraints.push({ id: `h${i}`, kind: a[1] === b[1] ? 'horizontal' : 'vertical', target: { entity: `l${i}` } })
  })
  return { id, kind: 'sketch', plane, entities, initial, constraints } as unknown as PartFeature
}

/** A 40 x 20 x 5 plate with one 4 x 4 slot cut through it at (6, 6). A
 *  through_all cut stores no distance. */
function slottedPlate(cut: {
  distance?: number
  termination?: 'blind' | 'through_all'
  direction?: 'normal' | 'reverse' | 'symmetric'
} = {}): PartDoc {
  const distance = cut.termination === 'through_all' ? {} : { distance: cut.distance ?? 10 }
  return seedBuiltins({
    version: 1,
    kind: 'part',
    features: [
      rectSketch('sk_plate', 40, 20),
      { id: 'ex_plate', kind: 'extrude', extrude: { sketch: '@sk_plate', distance: 5, direction: 'normal', operation: 'new' } },
      rectSketch('sk_slot', 4, 4, 6, 6),
      {
        id: 'ex_slot', kind: 'extrude',
        extrude: {
          sketch: '@sk_slot', ...distance, direction: cut.direction ?? 'normal', operation: 'cut',
          ...(cut.termination === undefined ? {} : { termination: cut.termination }),
        },
      },
    ],
  } as PartDoc)
}

describe.skipIf(!ready)('add_pattern through the drive (real OCC + Rust solver)', () => {
  it('patterns the slot cut and measures four slots in one body', async () => {
    const run = await runHeadless({
      doc: slottedPlate(),
      steps: [step({
        type: 'add_linear_pattern', featureId: 'pt1', label: 'Pattern', subject: 'feature',
        source_feature: '@ex_slot', count: 4, pitch: 8, direction: [1, 0, 0],
      })],
    })
    expect(run.ok).toBe(true)
    const feature = run.doc?.features?.find((entry) => entry.id === 'pt1')
    expect(feature).toMatchObject({
      kind: 'linear_pattern',
      linear_pattern: {
        subject: 'feature', source_features: ['@ex_slot'], count: 4, pitch: 8, direction: [1, 0, 0],
      },
    })
    // The reply's own feature list: the pattern reported clean, and it changed
    // the body the slot cut had already shaped.
    expect(run.features.find((problem) => problem.id === 'pt1')).toBeUndefined()

    const measured = await measureHeadless(run.doc!)
    expect(measured?.ok).toBe(true)
    expect(measured!.features.find((problem) => problem.id === 'pt1')).toBeUndefined()
    // 40 x 20 x 5 minus four 4 x 4 x 5 slots.
    expect(measured!.measures.volume).toBeCloseTo(4000 - 320, 4)
    expect(measured!.measures.bodies).toBe(1)
  }, 240_000)

  it('lands a Part-subject add in another part through the setter', async () => {
    const doc = seedBuiltins({
      version: 1,
      kind: 'part',
      features: [
        rectSketch('sk_plate', 20, 20, -10, -10),
        { id: 'ex_plate', kind: 'extrude', extrude: { sketch: '@sk_plate', distance: 5, direction: 'normal', operation: 'new' } },
        { id: 'pl_boss', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_front', offset: 4 } },
        rectSketch('sk_boss', 2, 2, 5, -1, '@pl_boss'),
        { id: 'ex_boss', kind: 'extrude', extrude: { sketch: '@sk_boss', distance: 2, direction: 'normal', operation: 'new' } },
      ],
    } as unknown as PartDoc)
    const run = await runHeadless({
      doc,
      steps: [
        step({
          type: 'add_circular_pattern', featureId: 'cp1', label: 'Bosses', subject: 'body',
          source_body: '@body_ex_boss', operation: 'add', count: 4, angle: 360,
          axis_origin: [0, 0, 0], axis_direction: [0, 0, 1],
        }),
        step({ type: 'set_circular_pattern_field', featureId: 'cp1', field: 'target_body', value: '@body_ex_plate' }),
      ],
    })
    expect(run.ok).toBe(true)
    const feature = run.doc?.features?.find((entry) => entry.id === 'cp1')
    expect(feature).toMatchObject({
      kind: 'circular_pattern',
      circular_pattern: { subject: 'body', operation: 'add', target_body: '@body_ex_plate' },
    })
    expect(run.features.find((problem) => problem.id === 'cp1')).toBeUndefined()
    // The reply names the target part; the source was consumed into it.
    expect(run.bodies).toEqual(['body_ex_plate'])

    const measured = await measureHeadless(run.doc!)
    expect(measured?.ok).toBe(true)
    expect(measured!.measures.bodies).toBe(1)
    // The plate plus four bosses, one millimetre of each inside it.
    expect(measured!.measures.volume).toBeCloseTo(2000 + 4 * 4, 4)
  }, 240_000)

  it('rewrites the retired instance pattern sketch key into its target list and says so', async () => {
    const doc = seedBuiltins({
      version: 1,
      kind: 'part',
      features: [
        rectSketch('sk_src', 4, 4),
        { id: 'ex_src', kind: 'extrude', extrude: { sketch: '@sk_src', distance: 5, direction: 'normal', operation: 'new' } },
        {
          id: 'sk_pts', kind: 'sketch', plane: '@builtin_plane_front',
          entities: [{ id: 'p1', kind: 'point' }, { id: 'p2', kind: 'point' }],
          initial: { p1: [20, 0], p2: [40, 0] },
          constraints: [],
        },
      ],
    } as unknown as PartDoc)
    const run = await runHeadless({
      doc,
      steps: [step({
        type: 'add_instance_pattern', featureId: 'ip1', label: 'Instance Pattern',
        subject: 'body', source_body: '@body_ex_src', sketch: '@sk_pts',
        // The reference is explicit: there is no source-point or centroid
        // default to lean on.
        reference: 'entity:sk_pts:p1',
      })],
    })
    expect(run.ok).toBe(true)
    const feature = run.doc?.features?.find((entry) => entry.id === 'ip1')
    expect(feature?.kind).toBe('instance_pattern')
    if (feature?.kind !== 'instance_pattern') throw new Error('unreachable: the add landed no instance pattern')
    expect(feature.instance_pattern).toMatchObject({ targets: ['@sk_pts'] })
    expect(feature.instance_pattern).not.toHaveProperty('sketch')
    // The reply names the rewrite instead of leaving the caller to find it.
    const note = run.outcome.steps[0].note ?? ''
    expect(note).toContain('sketch')
    expect(note).toContain('targets')
    expect(run.features.find((problem) => problem.id === 'ip1')).toBeUndefined()
  }, 240_000)

  it('patterns several sources through one inline source_features list', async () => {
    // Two slots on the plate, each its own cut source; one call names both and
    // repeats both at the same grid. The reply must land both source lists and
    // measure four slots in the one plate body.
    const doc = seedBuiltins({
      version: 1,
      kind: 'part',
      features: [
        rectSketch('sk_plate', 40, 20),
        { id: 'ex_plate', kind: 'extrude', extrude: { sketch: '@sk_plate', distance: 5, direction: 'normal', operation: 'new' } },
        rectSketch('sk_slot_a', 4, 4, 6, 2),
        { id: 'ex_slot_a', kind: 'extrude', extrude: { sketch: '@sk_slot_a', distance: 10, direction: 'normal', operation: 'cut' } },
        rectSketch('sk_slot_b', 4, 4, 6, 14),
        { id: 'ex_slot_b', kind: 'extrude', extrude: { sketch: '@sk_slot_b', distance: 10, direction: 'normal', operation: 'cut' } },
      ],
    } as PartDoc)
    const run = await runHeadless({
      doc,
      steps: [step({
        type: 'add_linear_pattern', featureId: 'pt1', label: 'Pattern', subject: 'feature',
        source_features: ['@ex_slot_a', '@ex_slot_b'], count: 2, pitch: 8,
        direction: [1, 0, 0],
      })],
    })
    expect(run.ok).toBe(true)
    const feature = run.doc?.features?.find((entry) => entry.id === 'pt1')
    expect(feature).toMatchObject({
      kind: 'linear_pattern',
      linear_pattern: { subject: 'feature', source_features: ['@ex_slot_a', '@ex_slot_b'] },
    })
    expect(run.features.find((problem) => problem.id === 'pt1')).toBeUndefined()

    const measured = await measureHeadless(run.doc!)
    expect(measured?.ok).toBe(true)
    expect(measured!.features.find((problem) => problem.id === 'pt1')).toBeUndefined()
    // 40 x 20 x 5 minus four 4 x 4 x 5 slots: two sources and two copies.
    expect(measured!.measures.volume).toBeCloseTo(4000 - 320, 4)
    expect(measured!.measures.bodies).toBe(1)
  }, 240_000)

  it('patterns a through_all cut source the way its blind equivalent builds', async () => {
    // The source cut's tool is measured from the plate the copies will cut, not
    // from the empty scratch store the pattern re-solves into. A cut never
    // grows the plate, so every copy measures the same 5 mm thickness and the
    // pattern matches the blind source with a distance past the plate.
    const run = async (doc: PartDoc) => runHeadless({
      doc,
      steps: [step({
        type: 'add_linear_pattern', featureId: 'pt1', label: 'Pattern', subject: 'feature',
        source_feature: '@ex_slot', count: 4, pitch: 8, direction: [1, 0, 0],
      })],
    })
    const through = await run(slottedPlate({ termination: 'through_all' }))
    const blind = await run(slottedPlate({ distance: 10 }))
    expect(through.ok).toBe(true)
    expect(through.features.find(problem => problem.id === 'pt1')).toBeUndefined()

    const throughMeasured = await measureHeadless(through.doc!)
    const blindMeasured = await measureHeadless(blind.doc!)
    expect(throughMeasured?.ok).toBe(true)
    expect(blindMeasured?.ok).toBe(true)
    // 40 x 20 x 5 minus four 4 x 4 x 5 slots, each copy cutting the whole
    // thickness even though the through_all source stores no distance.
    expect(throughMeasured!.measures.volume).toBeCloseTo(4000 - 4 * 4 * 5 * 4, 4)
    expect(throughMeasured!.measures.volume).toBeCloseTo(blindMeasured!.measures.volume, 4)
  }, 240_000)

  it('patterns a symmetric through_all cut from the bottom face through every copy', async () => {
    // The source sketch sits on Front at z=0, the plate's bottom face. A
    // symmetric tool sized from the union span alone covers only half the 5 mm
    // plate, so both copies would leave a blind pocket.
    const run = await runHeadless({
      doc: slottedPlate({ termination: 'through_all', direction: 'symmetric' }),
      steps: [step({
        type: 'add_linear_pattern', featureId: 'pt1', label: 'Pattern', subject: 'feature',
        source_feature: '@ex_slot', count: 2, pitch: 8, direction: [1, 0, 0],
      })],
    })
    expect(run.ok).toBe(true)
    expect(run.features.find(problem => problem.id === 'pt1')).toBeUndefined()

    const measured = await measureHeadless(run.doc!)
    expect(measured?.ok).toBe(true)
    // 40 x 20 x 5 minus two 4 x 4 x 5 slots, each cut through the thickness.
    expect(measured!.measures.volume).toBeCloseTo(4000 - 2 * 4 * 4 * 5, 4)
    expect(measured!.measures.bodies).toBe(1)
  }, 240_000)

  it('accepts Skip Instances as text and as a list', async () => {
    const asText = await runHeadless({
      doc: slottedPlate(),
      steps: [step({
        type: 'add_linear_pattern', featureId: 'pt1', label: 'Pattern', subject: 'feature',
        source_feature: '@ex_slot', count: 4, pitch: 8, direction: [1, 0, 0],
        skip: '1, 3',
      })],
    })
    expect(asText.ok).toBe(true)
    const textFeature = asText.doc?.features?.find((entry) => entry.id === 'pt1')
    expect(textFeature).toMatchObject({ linear_pattern: { skip: [1, 3] } })
    const textMeasured = await measureHeadless(asText.doc!)
    expect(textMeasured?.ok).toBe(true)
    // 40 x 20 x 5 minus two 4 x 4 x 5 slots (instances 1 and 3 dropped).
    expect(textMeasured!.measures.volume).toBeCloseTo(4000 - 2 * 80, 4)

    const asList = await runHeadless({
      doc: slottedPlate(),
      steps: [step({
        type: 'add_linear_pattern', featureId: 'pt1', label: 'Pattern', subject: 'feature',
        source_feature: '@ex_slot', count: 3, pitch: 8, direction: [1, 0, 0],
        skip: [2],
      })],
    })
    expect(asList.ok).toBe(true)
    const listFeature = asList.doc?.features?.find((entry) => entry.id === 'pt1')
    expect(listFeature).toMatchObject({ linear_pattern: { skip: [2] } })
    const listMeasured = await measureHeadless(asList.doc!)
    expect(listMeasured?.ok).toBe(true)
    expect(listMeasured!.measures.volume).toBeCloseTo(4000 - 2 * 80, 4)
  }, 240_000)

  it('refuses skip text naming the original or a range', async () => {
    const run = async (skip: string) => runHeadless({
      doc: slottedPlate(),
      steps: [step({
        type: 'add_linear_pattern', featureId: 'pt1', subject: 'feature', source_feature: '@ex_slot',
        count: 3, pitch: 8, direction: [1, 0, 0], skip,
      })],
    })
    const zero = await run('0')
    expect(zero.ok).toBe(false)
    expect(zero.outcome.steps[0].error?.message).toContain('instance 0 is the original and cannot be skipped')
    const range = await run('3-5')
    expect(range.ok).toBe(false)
    expect(range.outcome.steps[0].error?.message).toContain('ranges are not supported')
  }, 240_000)

  it('condenses repeated copy misses into one segment in the feature list', async () => {
    const doc = slottedPlate()
    // A 2 x 2 slot at (2, 2) on the 40 wide plate: copies at x 15..17 and
    // 28..30 land, the ones at 41..43 and 54..56 fall off. The MCP reply is
    // where the wall of near-identical sentences first reached the user.
    doc.features![2] = rectSketch('sk_slot', 2, 2, 2, 2)
    const run = await runHeadless({
      doc,
      steps: [step({
        type: 'add_linear_pattern', featureId: 'pt1', subject: 'feature', source_feature: '@ex_slot',
        count: 5, pitch: 13, direction: [1, 0, 0],
      })],
    })
    expect(run.ok).toBe(true)
    const problem = run.features.find((entry) => entry.id === 'pt1')
    expect(problem?.status).toBe('partial')
    const message = problem?.message ?? ''
    expect(message).toContain('2/4 copies applied')
    expect(message).toContain('copies 3-4 failed')
    expect(message.split('cut does not intersect any target part')).toHaveLength(2)
  }, 240_000)

  it('reports a copy that misses the plate in the feature list', async () => {
    const doc = slottedPlate()
    // Widen the source slot so the last copy at x=38 hangs off the plate.
    doc.features![2] = rectSketch('sk_slot', 2, 2, 2, 2)
    const run = await runHeadless({
      doc,
      steps: [step({
        type: 'add_linear_pattern', featureId: 'pt1', subject: 'feature', source_feature: '@ex_slot',
        count: 4, pitch: 13, direction: [1, 0, 0],
      })],
    })
    expect(run.ok).toBe(true)
    const problem = run.features.find((entry) => entry.id === 'pt1')
    expect(problem?.status).toBe('partial')
    expect(problem?.message).toContain('2/3 copies applied')
    expect(problem?.message).toContain('copy 3')
  }, 240_000)

  it('translates the deprecated add_pattern alias and says so in the reply', async () => {
    const run = await runHeadless({
      doc: slottedPlate(),
      steps: [step({
        type: 'add_pattern', featureId: 'pt1', label: 'Pattern', subject: 'feature',
        source_feature: '@ex_slot', mode: 'linear', count: 4, pitch: 8, direction: [1, 0, 0],
      })],
    })
    expect(run.ok).toBe(true)
    expect(run.doc?.features?.find((entry) => entry.id === 'pt1')).toMatchObject({
      kind: 'linear_pattern',
      linear_pattern: { subject: 'feature', source_features: ['@ex_slot'], count: 4, pitch: 8, direction: [1, 0, 0] },
    })
    expect(run.outcome.steps[0].note ?? '').toContain('deprecated')
    const measured = await measureHeadless(run.doc!)
    expect(measured?.ok).toBe(true)
    expect(measured!.measures.volume).toBeCloseTo(4000 - 320, 4)
  }, 240_000)
})
