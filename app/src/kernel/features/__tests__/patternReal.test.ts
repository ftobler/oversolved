// @vitest-environment node
//
// The pattern leaf through the production builder (SharedHarness): real OCC
// plus the Rust sketch solver. It pins the geometry a repeated add/cut really
// removes or adds, the partial report when a copy misses the body, the lineage
// names each copy gets, and the refusals that name their fix.
//
// Skips when OCC.js or the sketch solver is absent.

import { describe, it, expect, beforeAll, vi } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadPartDoc } from '@/persistence/docSchema'
import { parseAncestry } from '../../query'
import { volumeOf } from '../../occ/volume'
import { canonicalFaces } from '../../occ/partNames'
import { shapeBndBox } from '../../occ/primitives'
import { markFeatureProgress } from '../../featureProgress'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { BuildResponse } from '../../builder'
import type { PartSolid } from '../../types3d'
import { splitPatternDef } from '@/testing/patternSplit'

// The mark is recorded, not redirected: the real functions still run, so the
// builder's own bookkeeping is unchanged for every other case in this file.
vi.mock('../../featureProgress', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../featureProgress')>()
  return {
    ...actual,
    markFeatureStart: vi.fn(actual.markFeatureStart),
    markFeatureProgress: vi.fn(actual.markFeatureProgress),
  }
})

const oc = await loadOcc()
const solveBytes = loadSolver()

type Dict = Record<string, unknown>

interface FaceMesh {
  face_data?: { centroid: number[]; normal: number[]; surface_type?: string }[]
  face_queries?: string[]
}
interface PartView {
  mesh?: FaceMesh
  modified_by?: string[]
}

const uuidTokenOf = (q: string): string | undefined =>
  parseAncestry(q)[0].find((i) => i.startsWith('@u|'))?.slice('@u|'.length)

function polySketch(id: string, points: [number, number][], plane = '@builtin_plane_front'): Dict {
  const n = points.length
  const entities: Dict[] = []
  const initial: Record<string, number[]> = {}
  const constraints: Dict[] = []
  for (let i = 0; i < n; i++) {
    const a = points[i]
    const b = points[(i + 1) % n]
    entities.push({ id: `l${i}`, kind: 'line' })
    initial[`l${i}`] = [a[0], a[1], b[0], b[1]]
    constraints.push({
      id: `c${i}`,
      kind: 'coincident',
      a: { entity: `l${i}`, point: 'end' },
      b: { entity: `l${(i + 1) % n}`, point: 'start' },
    })
    constraints.push({ id: `h${i}`, kind: a[1] === b[1] ? 'horizontal' : 'vertical', target: { entity: `l${i}` } })
  }
  return { id, kind: 'sketch', plane, entities, initial, constraints }
}

function rectSketch(id: string, w: number, h: number, x0 = 0, y0 = 0): Dict {
  return polySketch(id, [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]])
}

function circleSketch(id: string, cx: number, cy: number, r: number): Dict {
  return {
    id, kind: 'sketch', plane: '@builtin_plane_front',
    entities: [{ id: 'c1', kind: 'circle' }],
    initial: { c1: [cx, cy, r] },
    constraints: [{ id: 'r1', kind: 'radius', target: { entity: 'c1' } }],
  }
}

function extrude(id: string, sketch: string, distance: number, operation = 'new'): Dict {
  return { id, kind: 'extrude', extrude: { sketch, distance, direction: 'normal', operation } }
}

function pattern(id: string, sourceFeatures: string | string[], fields: Dict): Dict {
  const refs = ([] as string[]).concat(sourceFeatures).map((ref) => ref.startsWith('@') ? ref : `@${ref}`)
  const { kind, def } = splitPatternDef({ subject: 'feature', source_features: refs, ...fields })
  return { id, kind, [kind]: def }
}

function linear(fields: Dict): Dict {
  return { mode: 'linear', count: 2, pitch: 10, direction: [1, 0, 0], ...fields }
}

describe.skipIf(!oc || !solveBytes)('solvePattern through the builder (real OCC + Rust solver)', () => {
  const h = new SharedHarness(oc!)
  const occ = oc as OccModule

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  const meshOf = (r: BuildResponse, partId: string): FaceMesh => (h.part(r, partId).mesh ?? {}) as FaceMesh
  const viewOf = (r: BuildResponse, partId: string): PartView => h.part(r, partId) as PartView

  function snapshot(r: BuildResponse, featureId: string): Record<string, PartSolid> {
    const ckp = r._build_state!.checkpoints[featureId]
    return ckp.body_store_snapshot as Record<string, PartSolid>
  }
  function shapeAt(r: BuildResponse, featureId: string, partId: string): OccShape {
    return h.table.get<OccShape>(snapshot(r, featureId)[partId].shape!)
  }
  function volumeAt(r: BuildResponse, featureId: string, partId: string): number {
    const scope = new DisposeScope()
    try { return volumeOf(occ, scope, shapeAt(r, featureId, partId)) } finally { scope.dispose() }
  }
  function bboxAt(r: BuildResponse, featureId: string, partId: string) {
    const scope = new DisposeScope()
    try { return shapeBndBox(occ, scope, shapeAt(r, featureId, partId)) } finally { scope.dispose() }
  }
  function faceCountAt(r: BuildResponse, featureId: string, partId: string): number {
    const scope = new DisposeScope()
    try { return canonicalFaces(occ, scope, shapeAt(r, featureId, partId)).length } finally { scope.dispose() }
  }
  function liveFaceUuids(r: BuildResponse, partId: string): string[] {
    return (meshOf(r, partId).face_queries ?? []).map(uuidTokenOf).filter((u): u is string => u !== undefined)
  }
  function partFaceUuids(r: BuildResponse, featureId: string, partId: string): string[] {
    return (snapshot(r, featureId)[partId].face_uuids ?? []).filter((uuid): uuid is string => uuid !== null)
  }
  function expectUniqueFaceUuids(r: BuildResponse, featureId: string): void {
    const seen = new Set<string>()
    for (const [id, body] of Object.entries(snapshot(r, featureId))) {
      for (const uuid of body.face_uuids ?? []) {
        if (uuid === null) continue
        expect(seen.has(uuid), `UUID ${uuid} claimed twice, second on ${id}`).toBe(false)
        seen.add(uuid)
      }
    }
  }

  // A 40 x 20 plate on the front plane, then a 4 x 4 cut slot at (6, 6) that
  // passes through the 5 thick plate.
  const slottedPlate = (patternFeature?: Dict): { features: Dict[] } => ({
    features: [
      rectSketch('sk_plate', 40, 20),
      extrude('ex_plate', '$sk_plate', 5),
      rectSketch('sk_slot', 4, 4, 6, 6),
      extrude('ex_slot', '$sk_slot', 10, 'cut'),
      ...(patternFeature === undefined ? [] : [patternFeature]),
    ],
  })

  it('repeats a cut into the body and removes exactly four slots', () => {
    const baseline = h.run(slottedPlate())
    const r = h.run(slottedPlate(pattern('pt1', 'ex_slot', linear({ count: 4, pitch: 8 }))))
    expect(h.res(r, 'pt1').status).toBe('ok')
    expect(h.res(r, 'pt1').operation).toBe('cut')
    expect(h.res(r, 'pt1').body_ids).toEqual(['body_ex_plate'])
    // 40 x 20 x 5 plate minus four 4 x 4 x 5 slots.
    expect(volumeAt(baseline, 'ex_slot', 'body_ex_plate')).toBeCloseTo(4000 - 80, 6)
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(4000 - 320, 6)
    expect(faceCountAt(r, 'pt1', 'body_ex_plate')).toBe(6 + 4 * 4)
    // The copies' walls live under the pattern feature, in their own UUIDs.
    expect(viewOf(r, 'body_ex_plate').modified_by?.at(-1)).toBe('pt1')
    const before = new Set(liveFaceUuids(baseline, 'body_ex_plate'))
    const after = liveFaceUuids(r, 'body_ex_plate')
    expect(new Set(after).size).toBe(after.length)
    expect(after.filter((uuid) => !before.has(uuid)).length).toBeGreaterThanOrEqual(12)
    expectUniqueFaceUuids(r, 'pt1')
  })

  it('heartbeats between the batch phases, after the copy transforms', () => {
    // A long pattern runs one batch boolean, a clean, a validation and the
    // compose as separate phases. Each must re-arm the host's stall timer, or
    // the sum reads as one stalled kernel call. The cut-miss classification
    // comes from the batch history, so the per-copy Common probe (and its
    // per-copy mark) is only paid by the per-copy fallback.
    const count = 4
    vi.mocked(markFeatureProgress).mockClear()
    h.run(slottedPlate())
    const baselineMarks = vi.mocked(markFeatureProgress).mock.calls.length
    vi.mocked(markFeatureProgress).mockClear()
    const r = h.run(slottedPlate(pattern('pt1', 'ex_slot', linear({ count, pitch: 8 }))))
    expect(h.res(r, 'pt1').status).toBe('ok')
    const patternMarks = vi.mocked(markFeatureProgress).mock.calls.length - baselineMarks
    // One sound batch is six phase marks: raw, clean, validation, compose,
    // cavity fold, soundness check. The pattern's own mark is `markFeatureStart`
    // before the batch, so every one of these lands after the last copy
    // transform.
    expect(patternMarks).toBeGreaterThanOrEqual(6)
  })

  it('infers the feature subject on a pattern authored before the subject field', () => {
    // Old rows carry source_feature and no subject. Reading the source they
    // actually name keeps them solving without rewriting the document.
    const r = h.run({
      features: [
        rectSketch('sk_plate', 40, 20),
        extrude('ex_plate', '$sk_plate', 5),
        rectSketch('sk_slot', 4, 4, 2, 2),
        extrude('ex_slot', '$sk_slot', 10, 'cut'),
        {
          id: 'pt1', kind: 'linear_pattern',
          linear_pattern: { source_feature: '@ex_slot', count: 4, pitch: 8, direction: [1, 0, 0] },
        },
      ],
    })
    expect(h.res(r, 'pt1').status).toBe('ok')
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(4000 - 320, 6)
  })

  it('leaves an add copy that misses the target as its own part', () => {
    // The source boss is fused into the plate; its pattern copy sits a pitch
    // away and does not touch the plate. That used to fail with "add would
    // create island shape"; an island is a regular new part, so the pattern
    // succeeds and the copy is its own body.
    const r = h.run({
      features: [
        rectSketch('sk_plate', 10, 10, -5, -5),
        extrude('ex_plate', '$sk_plate', 5),
        rectSketch('sk_boss', 2, 2, 1, 1),
        extrude('ex_boss', '$sk_boss', 4, 'add'),
        pattern('pt1', 'ex_boss', linear({ count: 2, pitch: -20 })),
      ],
    })
    const res = h.res(r, 'pt1')
    expect(res.status).toBe('ok')
    // The island is on the NEGATIVE side, so centroid order would rank it
    // first; the target must still keep the existing id.
    expect(res.body_ids).toEqual(['body_ex_plate', 'body_ex_plate_1'])
    // The source boss sits inside the plate, so it adds no material; the island
    // copy is outside it and contributes its own 2 x 2 x 4 volume.
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(500, 6)
    expect(volumeAt(r, 'pt1', 'body_ex_plate_1')).toBeCloseTo(16, 6)
  })

  it('repeats a cut around an axis, one copy per 90 degrees', () => {
    const spec = (patternFeature?: Dict): { features: Dict[] } => ({
      features: [
        rectSketch('sk_plate', 40, 40, -20, -20),
        extrude('ex_plate', '$sk_plate', 5),
        circleSketch('sk_hole', 12, 0, 3),
        extrude('ex_hole', '$sk_hole', 10, 'cut'),
        ...(patternFeature === undefined ? [] : [patternFeature]),
      ],
    })
    const r = h.run(spec(pattern('pt1', 'ex_hole', {
      mode: 'circular', count: 4, step_angle: 90,
      axis_origin: [0, 0, 0], axis_direction: [0, 0, 1],
    })))
    expect(h.res(r, 'pt1').status).toBe('ok')
    // 40 x 40 x 5 plate minus four bores r3 through 5.
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(8000 - 4 * Math.PI * 9 * 5, 5)
    // One cylindrical wall per bore, plus the plate's six faces.
    expect(faceCountAt(r, 'pt1', 'body_ex_plate')).toBe(6 + 4)
    expectUniqueFaceUuids(r, 'pt1')
  })

  it('repeats an add and fuses every copy into the same body', () => {
    // A 40 x 20 x 4 pad plus a cylinder r2 h3 sitting on its top face at
    // (10, 10), repeated three times along X.
    const r = h.run({
      features: [
        rectSketch('sk_base', 40, 20),
        extrude('ex_base', '$sk_base', 4),
        { id: 'pl_boss', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_front', offset: 4 } },
        {
          id: 'sk_boss', kind: 'sketch', plane: '@pl_boss',
          entities: [{ id: 'b', kind: 'circle' }], initial: { b: [10, 10, 2] },
          constraints: [{ id: 'r', kind: 'radius', target: { entity: 'b' } }],
        },
        {
          id: 'ex_boss', kind: 'extrude',
          extrude: { sketch: '@sk_boss', distance: 3, direction: 'normal', operation: 'add' },
        },
        pattern('pt1', 'ex_boss', linear({ count: 3, pitch: 10 })),
      ],
    })
    expect(h.res(r, 'ex_boss').status).toBe('ok')
    expect(h.res(r, 'pt1').status).toBe('ok')
    expect(h.res(r, 'pt1').body_ids).toEqual(['body_ex_base'])
    // 40 x 20 x 4 plate plus three cylinders r2 h3.
    expect(volumeAt(r, 'pt1', 'body_ex_base')).toBeCloseTo(3200 + 3 * Math.PI * 4 * 3, 4)
    expectUniqueFaceUuids(r, 'pt1')
  })

  it('stops and names the copy when a cut consumes the target', () => {
    // The source cut leaves a 10 x 1 strip; the copy at y = 9 removes the rest.
    // The batch sees no solid and falls back to the per-copy path, which reports
    // the deletion and applies no later copy.
    const r = h.run({
      features: [
        rectSketch('sk_plate', 10, 10),
        extrude('ex_plate', '$sk_plate', 5),
        rectSketch('sk_slot', 10, 9, 0, 0),
        extrude('ex_slot', '$sk_slot', 10, 'cut'),
        pattern('pt1', 'ex_slot', linear({ count: 3, pitch: 9, direction: [0, 1, 0] })),
      ],
    })
    const res = h.res(r, 'pt1')
    expect(res.status).toBe('partial')
    expect(String(res.solver_warning)).toContain("copy 1 removed all of part 'body_ex_plate'")
    expect(String(res.solver_warning)).toContain('later copies were not applied')
    expect(res.body_ids).toEqual([])
  })

  it('reports a copy that misses the body as partial, naming the copy', () => {
    const r = h.run({
      features: [
        rectSketch('sk_plate', 30, 20),
        extrude('ex_plate', '$sk_plate', 5),
        rectSketch('sk_slot', 2, 2, 2, 2),
        extrude('ex_slot', '$sk_slot', 10, 'cut'),
        pattern('pt1', 'ex_slot', linear({ count: 4, pitch: 12 })),
      ],
    })
    const res = h.res(r, 'pt1')
    expect(res.status).toBe('partial')
    expect(String(res.exception)).toContain('2/3 copies applied')
    expect(String(res.exception)).toContain('copy 3')
    // The three holes that landed: x 2..4, 14..16, 26..28.
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(3000 - 3 * 20, 6)
  })

  it('condenses repeated copy misses into one segment', () => {
    // Plate x 0..10, the source slot 2 x 2 at (1, 1), six instances at pitch 3:
    // copies 1 and 2 land (x 4..6 and 7..9), copy 3 only touches x = 10, and
    // copies 4 and 5 fall off the plate. The three misses share one reason, so
    // the report names the range once instead of three near-identical
    // sentences.
    const r = h.run({
      features: [
        rectSketch('sk_plate', 10, 20),
        extrude('ex_plate', '$sk_plate', 5),
        rectSketch('sk_slot', 2, 2, 1, 1),
        extrude('ex_slot', '$sk_slot', 10, 'cut'),
        pattern('pt1', 'ex_slot', linear({ count: 6, pitch: 3 })),
      ],
    })
    const res = h.res(r, 'pt1')
    expect(res.status).toBe('partial')
    const message = String(res.exception)
    expect(message).toContain('2/5 copies applied')
    expect(message).toContain('copies 3-5 failed')
    // The reason appears once, whatever wording the boolean refusal carries:
    // this pins the summarising, not the refusal sentence.
    expect(message.split('cut does not intersect any target part')).toHaveLength(2)
    // 10 x 20 x 5 plate minus the source slot and the two that landed.
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(1000 - 3 * 20, 6)
  })

  it('reports a copy that only touches the body as a miss, not a hit', () => {
    // The copy's 4 x 4 slot starts exactly on the plate's right face (x = 40):
    // it shares a patch with the target but removes nothing. The batch history
    // sees no output face from the tool, the same answer the old Common probe
    // gave (a face-only Common has no solid), so the copy is named and the
    // pattern is partial.
    const r = h.run({
      features: [
        rectSketch('sk_plate', 40, 20),
        extrude('ex_plate', '$sk_plate', 5),
        rectSketch('sk_slot', 4, 4, 6, 6),
        extrude('ex_slot', '$sk_slot', 10, 'cut'),
        pattern('pt1', 'ex_slot', linear({ count: 2, pitch: 34 })),
      ],
    })
    const res = h.res(r, 'pt1')
    // Its only copy is the touching one, so nothing applied: the same exception
    // the old probe path raised when its hit set came out empty.
    expect(res.status).toBe('exception')
    expect(String(res.exception)).toContain('pattern: no copy was applied')
    expect(String(res.exception)).toContain('copy 1: cut does not intersect any target part')
    // The touching tool is in the batch now, so pin that it did not split the
    // plate's right face on contact: 6 plate faces plus the 4 slot walls.
    expect(faceCountAt(r, 'pt1', 'body_ex_plate')).toBe(10)
  })

  it('fails when no copy can be applied', () => {
    const r = h.run({
      features: [
        rectSketch('sk_plate', 10, 10),
        extrude('ex_plate', '$sk_plate', 5),
        rectSketch('sk_slot', 2, 2, 2, 2),
        extrude('ex_slot', '$sk_slot', 10, 'cut'),
        pattern('pt1', 'ex_slot', linear({ count: 3, pitch: 20 })),
      ],
    })
    const res = h.res(r, 'pt1')
    expect(res.status).toBe('exception')
    expect(String(res.exception)).toContain('pattern: no copy was applied')
    // The body is untouched by the failed feature.
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(500 - 20, 6)
  })

  it('refuses a source that is missing, suppressed or not a solid producer', () => {
    const missing = h.run({
      features: [
        rectSketch('sk', 10, 10),
        extrude('ex', '$sk', 5),
        pattern('pt1', 'missing', linear({})),
      ],
    })
    expect(String(h.res(missing, 'pt1').exception)).toContain('is not in the document')

    const suppressed = h.run({
      features: [
        rectSketch('sk', 10, 10),
        { ...extrude('ex', '$sk', 5), suppressed: true },
        pattern('pt1', 'ex', linear({})),
      ],
    })
    expect(String(h.res(suppressed, 'pt1').exception)).toContain('is suppressed')

    const notSolid = h.run({
      features: [
        rectSketch('sk', 10, 10),
        extrude('ex', '$sk', 5),
        pattern('pt1', 'sk', linear({})),
      ],
    })
    expect(String(h.res(notSolid, 'pt1').exception)).toContain('a feature pattern repeats an extrude, revolve, sweep, wrap or hole')
  })

  it('names the order fix when the source comes after the pattern', () => {
    const r = h.run({
      features: [
        rectSketch('sk', 10, 10),
        extrude('ex', '$sk', 5),
        pattern('pt1', 'later', linear({})),
        rectSketch('sk2', 4, 4, 1, 1),
        extrude('later', '$sk2', 5, 'cut'),
      ],
    })
    expect(String(h.res(r, 'pt1').exception)).toContain('comes after this pattern')
    expect(String(h.res(r, 'pt1').exception)).toContain('reorder_features')
  })

  it('refuses a source that starts a new body or trims up_to', () => {
    const newPart = h.run({
      features: [
        rectSketch('sk', 10, 10),
        extrude('ex', '$sk', 5),
        pattern('pt1', 'ex', linear({})),
      ],
    })
    expect(String(h.res(newPart, 'pt1').exception)).toContain("operation 'new'")

    const upTo = h.run({
      features: [
        rectSketch('sk', 20, 20),
        extrude('ex', '$sk', 5),
        rectSketch('sk2', 4, 4, 2, 2),
        {
          id: 'up', kind: 'extrude',
          extrude: {
            sketch: '@sk2', distance: 10, direction: 'normal', operation: 'cut',
            termination: 'up_to', up_to: '@builtin_plane_top',
          },
        },
        pattern('pt1', 'up', linear({})),
      ],
    })
    expect(String(h.res(upTo, 'pt1').exception)).toContain('terminates up_to')

    const next = h.run({
      features: [
        rectSketch('sk', 20, 20),
        extrude('ex', '$sk', 5),
        rectSketch('sk2', 4, 4, 2, 2),
        {
          id: 'up',
          kind: 'extrude',
          extrude: {
            sketch: '@sk2', distance: 10, direction: 'normal', operation: 'cut',
            termination: 'up_to_next',
          },
        },
        pattern('pt1', 'up', linear({})),
      ],
    })
    expect(String(h.res(next, 'pt1').exception)).toContain('terminates up_to_next')
  })

  it('asks for target_body when the source touched more than one body', () => {
    // Two separate 10 x 10 x 5 blocks, one shallow slot across both, so the
    // source cut touches two bodies without severing either.
    const features = (target?: string): Dict[] => [
      rectSketch('sk_a', 10, 10),
      extrude('ex_a', '$sk_a', 5),
      rectSketch('sk_b', 10, 10, 20, 0),
      extrude('ex_b', '$sk_b', 5),
      rectSketch('sk_cut', 30, 2, 0, 4),
      extrude('ex_cut', '$sk_cut', 3, 'cut'),
      pattern('pt1', 'ex_cut', linear({ count: 2, pitch: 3, direction: [0, 1, 0], ...(target === undefined ? {} : { target_body: target }) })),
    ]
    const ambiguous = h.run({ features: features() })
    const message = String(h.res(ambiguous, 'pt1').exception)
    expect(message).toContain('touched 2 parts')
    expect(message).toContain('target_body')
    expect(message).toContain('body_ex_a')
    expect(message).toContain('body_ex_b')

    // The named target takes the copy; the other block keeps only the source cut.
    const named = h.run({ features: features('@body_ex_a') })
    expect(h.res(named, 'pt1').status).toBe('ok')
    expect(h.res(named, 'pt1').body_ids).toEqual(['body_ex_a'])
    // Each block: 500 minus the source slot 10 x 2 x 3 = 60.
    // The copy at y 7..9 removes another 10 x 2 x 3 = 60 from A only.
    expect(volumeAt(named, 'pt1', 'body_ex_a')).toBeCloseTo(500 - 60 - 60, 6)
    expect(volumeAt(named, 'pt1', 'body_ex_b')).toBeCloseTo(500 - 60, 6)
    expect(bboxAt(named, 'pt1', 'body_ex_b').min[0]).toBeCloseTo(20, 6)
  })

  it('repeats several sources as the union of their tools', () => {
    // Two slot cuts on the same plate, each a source; one pattern repeats both
    // at every grid instance. Each source already cut once, so the pattern adds
    // one copy of each.
    const twoSlots = (patternFeature?: Dict): { features: Dict[] } => ({
      features: [
        rectSketch('sk_plate', 40, 20),
        extrude('ex_plate', '$sk_plate', 5),
        rectSketch('sk_slot_a', 4, 4, 6, 2),
        extrude('ex_slot_a', '$sk_slot_a', 10, 'cut'),
        rectSketch('sk_slot_b', 4, 4, 6, 14),
        extrude('ex_slot_b', '$sk_slot_b', 10, 'cut'),
        ...(patternFeature === undefined ? [] : [patternFeature]),
      ],
    })
    const r = h.run(twoSlots(pattern('pt1', ['ex_slot_a', 'ex_slot_b'], linear({ count: 2, pitch: 8 }))))
    const res = h.res(r, 'pt1')
    expect(res.status).toBe('ok')
    expect(res.operation).toBe('cut')
    expect(res.body_ids).toEqual(['body_ex_plate'])
    // Four slots in all: two applied by the sources and two copies.
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(4000 - 4 * 80, 6)
    expect(faceCountAt(r, 'pt1', 'body_ex_plate')).toBe(6 + 4 * 4)
    expectUniqueFaceUuids(r, 'pt1')
  })

  it('keeps the multi-source ids stable across a rebuild', () => {
    const spec = (): { features: Dict[] } => ({
      features: [
        rectSketch('sk_plate', 40, 20),
        extrude('ex_plate', '$sk_plate', 5),
        rectSketch('sk_slot_a', 4, 4, 6, 2),
        extrude('ex_slot_a', '$sk_slot_a', 10, 'cut'),
        rectSketch('sk_slot_b', 4, 4, 6, 14),
        extrude('ex_slot_b', '$sk_slot_b', 10, 'cut'),
        pattern('pt1', ['ex_slot_a', 'ex_slot_b'], linear({ count: 2, pitch: 8 })),
      ],
    })
    const first = h.run(spec())
    const second = h.run(spec())
    expect(h.res(first, 'pt1').status).toBe('ok')
    expect(h.res(second, 'pt1').status).toBe('ok')
    expect(liveFaceUuids(second, 'body_ex_plate')).toEqual(liveFaceUuids(first, 'body_ex_plate'))
  })

  it('numbers instances in feature-log order, not chip order', () => {
    const spec = (refs: string[]): { features: Dict[] } => ({
      features: [
        rectSketch('sk_plate', 40, 20),
        extrude('ex_plate', '$sk_plate', 5),
        rectSketch('sk_slot_a', 4, 4, 6, 2),
        extrude('ex_slot_a', '$sk_slot_a', 10, 'cut'),
        rectSketch('sk_slot_b', 4, 4, 6, 14),
        extrude('ex_slot_b', '$sk_slot_b', 10, 'cut'),
        pattern('pt1', refs, linear({ count: 2, pitch: 8 })),
      ],
    })
    const forward = h.run(spec(['@ex_slot_a', '@ex_slot_b']))
    const reversed = h.run(spec(['@ex_slot_b', '@ex_slot_a']))
    expect(h.res(forward, 'pt1').status).toBe('ok')
    expect(h.res(reversed, 'pt1').status).toBe('ok')
    expect(liveFaceUuids(reversed, 'body_ex_plate')).toEqual(liveFaceUuids(forward, 'body_ex_plate'))
  })

  it('drops a missing or reordered source with a named warning', () => {
    const missing = h.run({
      features: [
        rectSketch('sk_plate', 40, 20),
        extrude('ex_plate', '$sk_plate', 5),
        rectSketch('sk_slot', 4, 4, 6, 6),
        extrude('ex_slot', '$sk_slot', 10, 'cut'),
        pattern('pt1', ['ex_slot', 'gone'], linear({ count: 2, pitch: 8 })),
      ],
    })
    const missingRes = h.res(missing, 'pt1')
    expect(missingRes.status).toBe('ok')
    expect(String(missingRes.solver_warning)).toContain('is not in the document')
    expect(String(missingRes.solver_warning)).toContain('was dropped')
    // The surviving source still repeats once.
    expect(volumeAt(missing, 'pt1', 'body_ex_plate')).toBeCloseTo(4000 - 2 * 80, 6)

    const reordered = h.run({
      features: [
        rectSketch('sk_plate', 40, 20),
        extrude('ex_plate', '$sk_plate', 5),
        rectSketch('sk_slot', 4, 4, 6, 6),
        extrude('ex_slot', '$sk_slot', 10, 'cut'),
        pattern('pt1', ['ex_slot', 'later'], linear({ count: 2, pitch: 8 })),
        rectSketch('sk_later', 4, 4, 6, 14),
        extrude('later', '$sk_later', 10, 'cut'),
      ],
    })
    const reorderedRes = h.res(reordered, 'pt1')
    expect(reorderedRes.status).toBe('ok')
    expect(String(reorderedRes.solver_warning)).toContain('comes after this pattern')
    expect(String(reorderedRes.solver_warning)).toContain('was dropped')
    expect(volumeAt(reordered, 'pt1', 'body_ex_plate')).toBeCloseTo(4000 - 2 * 80, 6)
  })

  it('refuses a pattern whose sources all dropped', () => {
    const r = h.run({
      features: [
        rectSketch('sk_plate', 40, 20),
        extrude('ex_plate', '$sk_plate', 5),
        pattern('pt1', ['gone', 'also_gone'], linear({})),
      ],
    })
    const res = h.res(r, 'pt1')
    expect(res.status).toBe('exception')
    expect(String(res.exception)).toContain('no source features remain')
    expect(String(res.exception)).toContain('is not in the document')
  })

  it('applies every source to an explicit target body', () => {
    // Two sources on A, plus an untouched block B. The named target is the
    // branch that sends every source to one body; the sources apply in log
    // order and the pattern repeats both.
    const features = (): Dict[] => [
      rectSketch('sk_a', 20, 10),
      extrude('ex_a', '$sk_a', 5),
      rectSketch('sk_b', 10, 10, 30, 0),
      extrude('ex_b', '$sk_b', 5),
      rectSketch('sk_slot_a', 2, 2, 2, 2),
      extrude('ex_slot_a', '$sk_slot_a', 10, 'cut'),
      rectSketch('sk_slot_b', 2, 2, 10, 2),
      extrude('ex_slot_b', '$sk_slot_b', 10, 'cut'),
      pattern('pt1', ['ex_slot_a', 'ex_slot_b'], linear({
        count: 2, pitch: 3, direction: [1, 0, 0], target_body: '@body_ex_a',
      })),
    ]
    const r = h.run({ features: features() })
    const res = h.res(r, 'pt1')
    expect(res.status, String(res.exception)).toBe('ok')
    expect(res.body_ids).toEqual(['body_ex_a'])
    // A: 1000 minus four 2 x 2 x 5 slots (two sources and their two copies).
    expect(volumeAt(r, 'pt1', 'body_ex_a')).toBeCloseTo(1000 - 4 * 20, 6)
    // B is untouched: neither source shaped it, so no copy lands there.
    expect(volumeAt(r, 'pt1', 'body_ex_b')).toBeCloseTo(500, 6)
  })

  it('resolves the source expressions and its own count through the variable table', () => {
    const r = h.run({
      features: [
        { id: 'v_depth', kind: 'variable', label: 'depth', variable: { expression: '5' } },
        { id: 'v_count', kind: 'variable', label: 'copies', variable: { expression: '4' } },
        rectSketch('sk_plate', 40, 20),
        { id: 'ex_plate', kind: 'extrude', extrude: { sketch: '@sk_plate', distance: 'depth', direction: 'normal', operation: 'new' } },
        rectSketch('sk_slot', 4, 4, 6, 6),
        { id: 'ex_slot', kind: 'extrude', extrude: { sketch: '@sk_slot', distance: 10, direction: 'normal', operation: 'cut' } },
        pattern('pt1', 'ex_slot', linear({ count: 'copies', pitch: 8 })),
      ],
    })
    expect(h.res(r, 'pt1').status).toBe('ok')
    // The same geometry as the literal-source test: four slots in a 5 thick plate.
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(4000 - 320, 6)
  })

  it('treats a feature count of 1 as a quiet no-op', () => {
    const baseline = h.run(slottedPlate())
    const r = h.run(slottedPlate(pattern('pt1', 'ex_slot', linear({ count: 1 }))))
    const res = h.res(r, 'pt1')
    expect(res.status).toBe('ok')
    expect(res.solver_warning).toBeUndefined()
    // The source cut already ran; nothing else is applied.
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(4000 - 80, 6)
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(volumeAt(baseline, 'ex_slot', 'body_ex_plate'), 6)
    expect(partFaceUuids(r, 'pt1', 'body_ex_plate')).toEqual(partFaceUuids(baseline, 'ex_slot', 'body_ex_plate'))
  })

  it('treats a body count of 1 as a quiet no-op', () => {
    const spec = (patternFeature?: Dict): { features: Dict[] } => ({
      features: [
        rectSketch('sk_plate', 10, 10),
        extrude('ex_plate', '$sk_plate', 5),
        ...(patternFeature === undefined ? [] : [patternFeature]),
      ],
    })
    const baseline = h.run(spec())
    const r = h.run(spec({
      id: 'pt1', kind: 'linear_pattern',
      linear_pattern: { subject: 'body', source_body: '@body_ex_plate', count: 1, pitch: 20, direction: [1, 0, 0], operation: 'add' },
    }))
    const res = h.res(r, 'pt1')
    expect(res.status).toBe('ok')
    expect(res.solver_warning).toBeUndefined()
    expect(res.body_ids).toEqual(['body_ex_plate'])
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(500, 6)
    expect(partFaceUuids(r, 'pt1', 'body_ex_plate')).toEqual(partFaceUuids(baseline, 'ex_plate', 'body_ex_plate'))
  })

  it('opens a count-1 document and builds it as a no-op', () => {
    const loaded = loadPartDoc({
      version: 1,
      kind: 'part',
      features: [
        rectSketch('sk_plate', 40, 20),
        extrude('ex_plate', '$sk_plate', 5),
        {
          id: 'pt1', kind: 'pattern',
          pattern: {
            subject: 'body', source_body: '@ex_plate', mode: 'linear', count: 1, pitch: 20,
            direction: [1, 0, 0], operation: 'new',
          },
        },
      ],
    })
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    const r = h.run(loaded.doc as unknown as Record<string, unknown>)
    expect(h.res(r, 'pt1').status).toBe('ok')
    expect(Object.keys(snapshot(r, 'pt1'))).toHaveLength(1)
  })

  it('centers a linear pattern on the source, copies on both sides', () => {
    // The source slot sits at x 6..10. Centered count 2 puts one copy at x -2..2
    // and one at x 14..18. The left copy is half off the plate, so it removes
    // 2 x 4 x 5 = 40; the right one removes its full 80.
    const r = h.run(slottedPlate(pattern('pt1', 'ex_slot', linear({ count: 2, pitch: 8, centered: true }))))
    const res = h.res(r, 'pt1')
    expect(res.status).toBe('ok')
    expect(res.body_ids).toEqual(['body_ex_plate'])
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(4000 - 80 - 40 - 80, 6)
  })

  it('skips the named instance without renumbering the copies after it', () => {
    const unskipped = h.run(slottedPlate(pattern('pt1', 'ex_slot', linear({ count: 4, pitch: 8 }))))
    const skipped = h.run(slottedPlate(pattern('pt1', 'ex_slot', linear({ count: 4, pitch: 8, skip: [2] }))))
    const res = h.res(skipped, 'pt1')
    expect(res.status).toBe('ok')
    expect(res.solver_warning).toBeUndefined()
    // Four slots minus the middle one: x 6, 22 and 30.
    expect(volumeAt(skipped, 'pt1', 'body_ex_plate')).toBeCloseTo(4000 - 3 * 80, 6)
    // Every identity the skipped run still carries is the SAME identity it had
    // in the unskipped run: dropping instance 2 did not renumber 3.
    const before = new Set(liveFaceUuids(unskipped, 'body_ex_plate'))
    const after = liveFaceUuids(skipped, 'body_ex_plate')
    expect(new Set(after).size).toBe(after.length)
    for (const uuid of after) expect(before.has(uuid), uuid).toBe(true)
  })

  it('centers a circular pattern, spreading the reverse side over the full turn', () => {
    const spec = (patternFeature?: Dict): { features: Dict[] } => ({
      features: [
        rectSketch('sk_plate', 40, 40, -20, -20),
        extrude('ex_plate', '$sk_plate', 5),
        circleSketch('sk_hole', 12, 0, 3),
        extrude('ex_hole', '$sk_hole', 10, 'cut'),
        ...(patternFeature === undefined ? [] : [patternFeature]),
      ],
    })
    // Absent step_angle with centered uses 360 / (2 * 3 - 1) = 72 degrees, so
    // the four copies sit at 72, -72, 144 and -144 and none stacks.
    const r = h.run(spec(pattern('pt1', 'ex_hole', {
      mode: 'circular', count: 3, centered: true,
      axis_origin: [0, 0, 0], axis_direction: [0, 0, 1],
    })))
    expect(h.res(r, 'pt1').status).toBe('ok')
    // The source bore plus its four copies: five holes through the plate.
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(8000 - 5 * Math.PI * 9 * 5, 5)
    expect(faceCountAt(r, 'pt1', 'body_ex_plate')).toBe(6 + 5)
    expectUniqueFaceUuids(r, 'pt1')
  })

  it('warns about a skip entry the current count does not generate', () => {
    const r = h.run(slottedPlate(pattern('pt1', 'ex_slot', linear({ count: 3, pitch: 8, skip: [1, 9] }))))
    const res = h.res(r, 'pt1')
    expect(res.status).toBe('ok')
    expect(String(res.solver_warning)).toContain('skip lists instance 9, which count 3 does not generate')
    // Instance 1 is dropped; instances 2 and 3 still cut.
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(4000 - 2 * 80, 6)
  })

  it('treats skipping every generated instance as the quiet no-op', () => {
    const baseline = h.run(slottedPlate())
    const r = h.run(slottedPlate(pattern('pt1', 'ex_slot', linear({ count: 3, skip: [1, 2] }))))
    const res = h.res(r, 'pt1')
    expect(res.status).toBe('ok')
    expect(res.solver_warning).toBeUndefined()
    expect(volumeAt(r, 'pt1', 'body_ex_plate')).toBeCloseTo(4000 - 80, 6)
    expect(partFaceUuids(r, 'pt1', 'body_ex_plate')).toEqual(partFaceUuids(baseline, 'ex_slot', 'body_ex_plate'))
  })

  it('emits a pitch handle from the feature-subject source tool bbox', () => {
    const r = h.run(slottedPlate(pattern('pt1', 'ex_slot', linear({ count: 4, pitch: 8 }))))
    expect(h.res(r, 'pt1').status).toBe('ok')
    type HandleView = {
      field: string; value: number; unit_scale: number; anchor: number[]; direction: number[]
    }
    const handles = (h.res(r, 'pt1').handles ?? []) as HandleView[]
    expect(handles).toHaveLength(1)
    expect(handles[0].field).toBe('pitch')
    expect(handles[0].value).toBe(8)
    expect(handles[0].unit_scale).toBe(3)
    // The 4 x 4 cut slot sits at (6,6) through the 10 thick plate: bbox
    // centre (8,8,5), plus 3 * 8 along +X.
    expect(handles[0].anchor).toEqual([32, 8, 5])
    expect(handles[0].direction).toEqual([1, 0, 0])
  })

  it('keeps the pitch handle when a feature-subject pattern skips every instance', () => {
    const r = h.run(slottedPlate(pattern('pt1', 'ex_slot', linear({ count: 3, pitch: 8, skip: [1, 2] }))))
    expect(h.res(r, 'pt1').status).toBe('ok')
    type HandleView = {
      field: string; value: number; unit_scale: number; anchor: number[]; direction: number[]
    }
    const handles = (h.res(r, 'pt1').handles ?? []) as HandleView[]
    expect(handles).toHaveLength(1)
    expect(handles[0].field).toBe('pitch')
    expect(handles[0].value).toBe(8)
    expect(handles[0].unit_scale).toBe(2)
    // Same bbox centre, last step position: (8,8,5) + 2 * 8 along +X.
    expect(handles[0].anchor).toEqual([24, 8, 5])
    expect(handles[0].direction).toEqual([1, 0, 0])
  })

  it('loads a legacy include_source: false body pattern and always counts the source', () => {
    // Old files may still carry the retired flag. It loads, the kernel ignores
    // it, and count 3 makes two copies with the source as instance 0.
    const loaded = loadPartDoc({
      version: 1,
      kind: 'part',
      features: [
        rectSketch('sk_plate', 40, 20),
        extrude('ex_plate', '$sk_plate', 5),
        {
          id: 'pt1', kind: 'pattern',
          pattern: {
            subject: 'body', source_body: '@ex_plate', mode: 'linear', count: 3, pitch: 80,
            direction: [1, 0, 0], operation: 'new', include_source: false,
          },
        },
      ],
    })
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    const r = h.run(loaded.doc as unknown as Record<string, unknown>)
    expect(h.res(r, 'pt1').status).toBe('ok')
    // Two copies, plus the source that keeps body_ex_plate.
    expect(h.res(r, 'pt1').body_ids).toHaveLength(2)
    expect(Object.keys(snapshot(r, 'pt1'))).toHaveLength(3)
  })
})
