// @vitest-environment node
//
// Hole locations from a face sketch: every list entry resolves to a site
// (a whole sketch's points, a point entity, or a sketch vertex) and the union
// drills once per position. A vertex on a construction entity drills too, a
// second sketch is refused, and a hole whose sketch sits below it names the
// reorder instead of "no plane transform". Skips when OCC or the Rust solver
// is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { runHeadless, measureHeadless, selectHeadless, emptyDriveDoc } from '@/drive/headlessOps'
import type { ScriptStep } from '@/drive/scriptRunner'
import { loadOcc } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { nonSketchProblems } from '@/drive/__tests__/buildProblems'

const oc = await loadOcc()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc && solveBytes

const PLATE = 40 * 40 * 10
const BORE_R = 2
const BORE = Math.PI * BORE_R * BORE_R * 10

const PLATE_STEPS: ScriptStep[] = [
  { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Plate', plane: '@builtin_plane_top' } },
  {
    mutation: {
      type: 'add_rect', featureId: 'sk1', p0: [-20, -20], p1: [20, 20],
      p0Ref: '@builtin_origin', dimensions: true,
    },
  },
  { mutation: { type: 'add_extrude', featureId: 'ex1', label: 'Plate', sketchQuery: '$sk1', distance: 10, operation: 'new' } },
]

const CORNERS = [
  'vertex:sk2:bottom:start',
  'vertex:sk2:right:start',
  'vertex:sk2:top:start',
  'vertex:sk2:left:start',
]

let faceBase: PartDoc

const step = (mutation: Record<string, unknown>): ScriptStep => ({ mutation } as ScriptStep)

async function buildOnFace(steps: ScriptStep[]): Promise<{
  doc: PartDoc
  volume: number
  problems: Array<{ id: string; status: string; message?: string }>
}> {
  const built = await runHeadless({ doc: structuredClone(faceBase), steps })
  expect(built.ok).toBe(true)
  expect(nonSketchProblems(built.features)).toEqual([])
  const measured = await measureHeadless(built.doc as PartDoc)
  expect(measured).not.toBeNull()
  return {
    doc: built.doc as PartDoc,
    volume: measured!.measures.volume,
    problems: nonSketchProblems(built.features),
  }
}

function rectStep(construction = false): ScriptStep {
  return step({
    type: 'add_rect', featureId: 'sk2', p0: [-10, -10], p1: [10, 10],
    entityIds: ['bottom', 'right', 'top', 'left'],
    ...(construction ? { construction: true } : {}),
  })
}

function holeStep(sketch: string | string[]): ScriptStep {
  return step({
    type: 'add_hole', featureId: 'h1', label: 'Bore', sketch,
    diameter: 2 * BORE_R, depth_mode: 'through_all',
  })
}

describe.skipIf(!ready)('hole locations from sketch vertices (real OCC + Rust solver)', () => {
  beforeAll(async () => {
    const plate = await runHeadless({ doc: emptyDriveDoc(), steps: PLATE_STEPS })
    expect(plate.ok).toBe(true)
    const selected = await selectHeadless(plate.doc!, {
      kind: 'face',
      where: { and: [{ parallel: [0, 1, 0] }, { extreme: { axis: [0, 1, 0], side: 'max' } }] },
    })
    expect(selected?.queries).toHaveLength(1)
    const sketched = await runHeadless({
      doc: plate.doc!,
      steps: [step({ type: 'add_sketch', featureId: 'sk2', label: 'Corners', plane: selected!.queries[0] })],
    })
    expect(sketched.ok).toBe(true)
    faceBase = sketched.doc as PartDoc
  })

  it('drills four bores at a face rectangle\'s four corner vertices with the default reverse', async () => {
    const { doc, volume, problems } = await buildOnFace([rectStep(), holeStep(CORNERS)])
    expect(problems).toEqual([])
    expect(volume).toBeCloseTo(PLATE - 4 * BORE, 4)
    const hole = doc.features?.find(feature => feature.id === 'h1')
    expect(hole?.kind === 'hole' ? hole.hole.direction : undefined).toBe('reverse')
  }, 180_000)

  it('drills construction rectangle corners', async () => {
    const { volume, problems } = await buildOnFace([rectStep(true), holeStep(CORNERS)])
    expect(problems).toEqual([])
    expect(volume).toBeCloseTo(PLATE - 4 * BORE, 4)
  }, 180_000)

  it('mixes corners and a point entity, and drills a repeated corner once', async () => {
    const mixed = await buildOnFace([
      rectStep(),
      step({ type: 'add_entity', featureId: 'sk2', kind: 'point', params: [0, 0], entityId: 'p1' }),
      holeStep([CORNERS[0], CORNERS[1], 'entity:sk2:p1']),
    ])
    expect(mixed.problems).toEqual([])
    expect(mixed.volume).toBeCloseTo(PLATE - 3 * BORE, 4)

    const duplicate = await buildOnFace([rectStep(), holeStep([CORNERS[0], CORNERS[0]])])
    expect(duplicate.problems).toEqual([])
    expect(duplicate.volume).toBeCloseTo(PLATE - BORE, 4)
  }, 240_000)

  it('dedupes a point entity and a vertex pick at the same position across entries', async () => {
    const { volume, problems } = await buildOnFace([
      rectStep(),
      step({ type: 'add_entity', featureId: 'sk2', kind: 'point', params: [-10, -10], entityId: 'cornerPoint' }),
      holeStep([CORNERS[0], 'entity:sk2:cornerPoint']),
    ])
    expect(problems).toEqual([])
    expect(volume).toBeCloseTo(PLATE - BORE, 4)
  }, 180_000)

  it('adds and removes locations through the headless script runner', async () => {
    const { doc, volume, problems } = await buildOnFace([
      rectStep(),
      holeStep(CORNERS[0]),
      step({ type: 'add_hole_location', featureId: 'h1', locationQuery: CORNERS[1] }),
      step({ type: 'add_hole_location', featureId: 'h1', locationQuery: CORNERS[2] }),
      step({ type: 'remove_hole_location', featureId: 'h1', index: 0 }),
    ])
    expect(problems).toEqual([])
    expect(volume).toBeCloseTo(PLATE - 2 * BORE, 4)
    const hole = doc.features?.find(feature => feature.id === 'h1')
    expect(hole?.kind === 'hole' ? hole.hole.sketch : undefined).toEqual([CORNERS[1], CORNERS[2]])
  }, 180_000)

  it('refuses a vertex from a second sketch by name', async () => {
    const prepared = await runHeadless({
      doc: structuredClone(faceBase),
      steps: [
        rectStep(),
        step({ type: 'add_sketch', featureId: 'sk3', label: 'Other', plane: '@builtin_plane_front' }),
        step({ type: 'add_entity', featureId: 'sk3', kind: 'line', params: [0, 0, 5, 0], entityId: 'l1' }),
      ],
    })
    // Author the mixed list directly so the drive boundary's own one-sketch
    // refusal does not hide the build-time rule.
    const doc = structuredClone(prepared.doc as PartDoc)
    doc.features!.push({
      id: 'h1', kind: 'hole', label: 'Bore',
      hole: {
        sketch: [CORNERS[0], 'vertex:sk3:l1:start'],
        diameter: 2 * BORE_R, depth_mode: 'through_all', direction: 'reverse',
      },
    })
    const built = await runHeadless({ doc, steps: [] })
    const hole = built.features.find(feature => feature.id === 'h1')
    expect(hole?.message).toContain("locations must all be on sketch 'Corners'")
  }, 180_000)

  it('refuses a line entity pick with the point and vertex remedy', async () => {
    const built = await runHeadless({
      doc: structuredClone(faceBase),
      steps: [rectStep(), holeStep('entity:sk2:bottom')],
    })
    const hole = built.features.find(feature => feature.id === 'h1')
    expect(hole?.message).toContain('is not a point, so it names no drill site')
    expect(hole?.message).toContain('sketch vertex')
  }, 180_000)

  it('names a sketch below the hole as a reorder, not a missing plane transform', async () => {
    const built = await runHeadless({
      doc: emptyDriveDoc(),
      steps: [
        holeStep('@sk2'),
        step({ type: 'add_sketch', featureId: 'sk2', label: 'Late', plane: '@builtin_plane_front' }),
      ],
    })
    const hole = built.features.find(feature => feature.id === 'h1')
    expect(hole?.message).toContain('is defined below this hole')
    expect(hole?.message).toContain('move it above')
    expect(hole?.message).not.toContain('no plane transform registered')
  }, 180_000)

  it('keeps an upstream sketch available while the hole edit is open', () => {
    // Editing the hole runs the build with the pick boundary at the hole and
    // the rollback just past it; the sketch before it must stay in the build.
    const doc = {
      version: 12, kind: 'part',
      features: [
        {
          id: 'sk1', kind: 'sketch', plane: '@builtin_plane_top',
          entities: [
            { id: 'bottom', kind: 'line' }, { id: 'right', kind: 'line' },
            { id: 'top', kind: 'line' }, { id: 'left', kind: 'line' },
          ],
          initial: {
            bottom: [0, 0, 10, 0], right: [10, 0, 10, 10],
            top: [10, 10, 0, 10], left: [0, 10, 0, 0],
          },
          constraints: [
            { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
            { id: 'c2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
            { id: 'c3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
            { id: 'c4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
            { id: 'c5', kind: 'horizontal', target: { entity: 'bottom' } },
            { id: 'c6', kind: 'horizontal', target: { entity: 'top' } },
            { id: 'c7', kind: 'vertical', target: { entity: 'right' } },
            { id: 'c8', kind: 'vertical', target: { entity: 'left' } },
            { id: 'c9', kind: 'length', target: { entity: 'bottom' }, value: 10 },
            { id: 'c10', kind: 'length', target: { entity: 'left' }, value: 10 },
            { id: 'c11', kind: 'point_distance_x', a: { entity: 'bottom', point: 'start' }, b: '@builtin_origin', value: 0, sign: -1 },
            { id: 'c12', kind: 'point_distance_y', a: { entity: 'bottom', point: 'start' }, b: '@builtin_origin', value: 0, sign: -1 },
          ],
        },
        { id: 'ex1', kind: 'extrude', extrude: { sketch: ['@sk1'], distance: 10, direction: 'normal', operation: 'new' } },
        {
          id: 'sk2', kind: 'sketch', plane: '@builtin_plane_front',
          entities: [{ id: 'p1', kind: 'point' }], initial: { p1: [5, 5] },
          constraints: [],
        },
        {
          id: 'h1', kind: 'hole',
          hole: { sketch: ['entity:sk2:p1'], diameter: 4, depth_mode: 'through_all', direction: 'reverse' },
        },
      ],
    }
    const harness = new SharedHarness(oc!)
    const at = doc.features.findIndex(feature => feature.id === 'h1')
    const response = harness.run(doc, { rollbackPosition: at + 1, pickBoundary: at })
    expect(harness.res(response, 'h1')).toMatchObject({ status: 'ok', hole_count: 1 })
  }, 180_000)
})
