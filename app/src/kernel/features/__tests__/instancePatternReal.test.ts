// @vitest-environment node
//
// The instance pattern through the real kernel: a source copied onto a sketch's
// points and onto picked faces, under both orientations. The placement law is
// pinned pure in instancePatternPlacement.test.ts; here the copies are measured
// and their construction names compared, so a law that reads right and places
// wrong still fails.
//
// Skips when OCC.js or the sketch solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { applyAddPatternSource } from '@/utils/yamlMutations'
import type { PartDoc } from '@/types/cad'
import { shapeBndBox } from '../../occ/primitives'
import { volumeOf } from '../../occ/volume'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { BuildResponse } from '../../builder'
import type { PartSolid } from '../../types3d'

const oc = await loadOcc()
const solveBytes = loadSolver()

type Dict = Record<string, unknown>

const FRONT = '@builtin_plane_front'

/** A closed rectangle at (x0, y0) on the front plane, extruded upwards. */
function rectSketch(id: string, w: number, h: number, x0 = 0, y0 = 0): Dict {
  const points: [number, number][] = [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]]
  const entities = points.map((_, i) => ({ id: `l${i}`, kind: 'line' }))
  const initial: Record<string, number[]> = {}
  const constraints: Dict[] = []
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
  return { id, kind: 'sketch', plane: FRONT, entities, initial, constraints }
}

/** A sketch of points only, in the authored order: the instance target list. */
function pointSketch(id: string, points: [number, number][], construction: number[] = [], plane = FRONT): Dict {
  const entities = points.map((_, i) => ({
    id: `p${i}`, kind: 'point', ...(construction.includes(i) ? { construction: true } : {}),
  }))
  return {
    id, kind: 'sketch', plane, entities,
    initial: Object.fromEntries(points.map(([x, y], i) => [`p${i}`, [x, y]])),
    constraints: [],
  }
}

/** The same, with explicit entity ids so a "deleted first point" keeps the
 *  later ids: the naming key is the id, which is the fact under test. */
function namedPointSketch(id: string, points: { eid: string; xy: [number, number] }[]): Dict {
  return {
    id, kind: 'sketch', plane: FRONT,
    entities: points.map((p) => ({ id: p.eid, kind: 'point' })),
    initial: Object.fromEntries(points.map((p) => [p.eid, p.xy])),
    constraints: [],
  }
}

function circleSketch(id: string, x: number, y: number, r: number, plane = FRONT): Dict {
  return { id, kind: 'sketch', plane, entities: [{ id: 'c1', kind: 'circle' }], initial: { c1: [x, y, r] }, constraints: [] }
}

function extrude(id: string, sketch: string, distance: number, operation = 'new'): Dict {
  return { id, kind: 'extrude', extrude: { sketch: `@${sketch}`, distance, direction: 'normal', operation } }
}

const topPlane = (z: number): Dict => ({
  id: 'plTop', kind: 'plane', definition: { mode: 'offset', plane: FRONT, offset: z },
})

/** A plate from z 0 to 10, the standard body the picked-face cases target. */
const plate = (): Dict[] => [rectSketch('skPlate', 60, 60), extrude('exPlate', 'skPlate', 10)]

/** A separate boss body sitting on the plate top (z 10) and rising 8 mm. */
const boss = (): Dict[] => [
  topPlane(10),
  circleSketch('skBoss', 0, 0, 5, '@plTop'),
  extrude('exBoss', 'skBoss', 8),
]

describe.skipIf(!oc || !solveBytes)('instance pattern through the real kernel', () => {
  const h = new SharedHarness(oc!)
  const occ = oc as OccModule

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  function store(r: BuildResponse, featureId: string): Record<string, PartSolid> {
    return r._build_state!.checkpoints[featureId].body_store_snapshot as Record<string, PartSolid>
  }

  function boxOf(r: BuildResponse, featureId: string, partId: string): number[] {
    const truth = store(r, featureId)
    expect(Object.keys(truth)).toContain(partId)
    const scope = new DisposeScope()
    try {
      const box = shapeBndBox(occ, scope, h.table.get<OccShape>(truth[partId].shape!))
      // OCCT hands back -0 for a face on the origin; a box is zero there.
      return [...box.min, ...box.max].map((n) => {
        const rounded = Math.round(n * 1e6) / 1e6
        return rounded === 0 ? 0 : rounded
      })
    } finally {
      scope.dispose()
    }
  }

  function volumeOfStore(r: BuildResponse, featureId: string): number {
    const scope = new DisposeScope()
    try {
      return Object.values(store(r, featureId))
        .map((part) => volumeOf(occ, scope, h.table.get<OccShape>(part.shape!)))
        .reduce((a, b) => a + b, 0)
    } finally {
      scope.dispose()
    }
  }

  function faceUuids(r: BuildResponse, featureId: string, partId: string): string[] {
    return [...(store(r, featureId)[partId].face_uuids ?? [])]
      .filter((uuid): uuid is string => uuid !== null)
      .sort()
  }

  // A face of the running body's render payload, by predicate over its data.
  function faceQuery(r: BuildResponse, partId: string, predicate: (data: Dict) => boolean): string {
    const part = h.part(r, partId) as { mesh?: { face_data?: Dict[]; face_queries?: string[] } }
    const data = part.mesh?.face_data ?? []
    const queries = part.mesh?.face_queries ?? []
    const index = data.findIndex(predicate)
    if (index < 0) throw new Error(`no face of ${partId} matched the predicate`)
    return queries[index]
  }

  const fourPoints: [number, number][] = [[0, 0], [20, 0], [40, 0], [0, 20]]

  function pointPatternDoc(extra: Dict = {}, points = fourPoints, construction: number[] = []): Record<string, unknown> {
    return {
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        extrude('ex1', 'sk1', 5),
        pointSketch('skPts', points, construction),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'new',
            targets: ['@skPts'], reference: '@skPts/p0/xy', ...extra,
          },
        },
      ],
    }
  }

  /** The same pattern authored the retired way: a `sketch` key instead of the
   *  sketch's target row. The loader migrates it, but a hand-built doc can still
   *  carry it, and the kernel reads it as the leading target. */
  function legacySketchDoc(extra: Dict = {}): Record<string, unknown> {
    return {
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        extrude('ex1', 'sk1', 5),
        pointSketch('skPts', fourPoints),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'new',
            sketch: '@skPts', reference: '@skPts/p0/xy', ...extra,
          },
        },
      ],
    }
  }

  it('copies the source onto every sketch point, the source slot making no copy', () => {
    const r = h.run(pointPatternDoc())
    expect(h.res(r, 'ip1').status).toBe('ok')
    expect(h.res(r, 'ip1').orientation).toBe('normal')
    expect(h.res(r, 'ip1').target_count).toBe(4)
    // The source is instance 0; the other three points carry one copy each.
    expect(Object.keys(store(r, 'ip1')).sort()).toEqual(['body_ex1', 'body_ip1', 'body_ip1_1', 'body_ip1_2'])
    expect(boxOf(r, 'ip1', 'body_ip1')).toEqual([20, 0, 0, 24, 4, 5])
    expect(boxOf(r, 'ip1', 'body_ip1_1')).toEqual([40, 0, 0, 44, 4, 5])
    expect(boxOf(r, 'ip1', 'body_ip1_2')).toEqual([0, 20, 0, 4, 24, 5])
    expect(volumeOfStore(r, 'ip1')).toBeCloseTo(4 * 4 * 5 * 4, 6)
  })

  it('skips the second target by its position in the list', () => {
    const r = h.run(pointPatternDoc({ skip: [2] }))
    expect(h.res(r, 'ip1').status).toBe('ok')
    expect(Object.keys(store(r, 'ip1')).sort()).toEqual(['body_ex1', 'body_ip1', 'body_ip1_1'])
    expect(boxOf(r, 'ip1', 'body_ip1')).toEqual([40, 0, 0, 44, 4, 5])
    expect(boxOf(r, 'ip1', 'body_ip1_1')).toEqual([0, 20, 0, 4, 24, 5])
  })

  it('ignores construction points in a sketch target row', () => {
    const r = h.run(pointPatternDoc({}, [[0, 0], [20, 0], [90, 90]], [2]))
    expect(h.res(r, 'ip1').status).toBe('ok')
    expect(Object.keys(store(r, 'ip1')).sort()).toEqual(['body_ex1', 'body_ip1'])
    expect(boxOf(r, 'ip1', 'body_ip1')).toEqual([20, 0, 0, 24, 4, 5])
  })

  it('keeps the remaining copies named by entity id when the first point is deleted', () => {
    const before = h.run(pointPatternDoc())
    const beforeP2 = faceUuids(before, 'ip1', 'body_ip1_1')
    const beforeP3 = faceUuids(before, 'ip1', 'body_ip1_2')
    // p0 is gone, so p1 is now the first point and the source slot; p2 and p3
    // keep their ids while the reference moves.
    const after = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        extrude('ex1', 'sk1', 5),
        namedPointSketch('skPts', [
          { eid: 'p1', xy: [20, 0] },
          { eid: 'p2', xy: [40, 0] },
          { eid: 'p3', xy: [0, 20] },
        ]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'new',
            targets: ['@skPts'], reference: '@skPts/p1/xy',
          },
        },
      ],
    })
    expect(h.res(after, 'ip1').status).toBe('ok')
    // The copies moved with the new reference, but their names did not: the key
    // is the entity id, not the array position.
    expect(faceUuids(after, 'ip1', 'body_ip1')).toEqual(beforeP2)
    expect(faceUuids(after, 'ip1', 'body_ip1_1')).toEqual(beforeP3)
  })

  it('places a sketch target row exactly where the retired sketch form did', () => {
    // The sketch ref is a target that expands to the sketch's points. The
    // migration rewrites the old field into that row, so the two documents must
    // build the same bodies under the same names.
    const legacy = h.run(legacySketchDoc())
    const targets = h.run(pointPatternDoc())
    expect(h.res(legacy, 'ip1').status).toBe('ok')
    expect(h.res(targets, 'ip1').status).toBe('ok')
    expect(Object.keys(store(targets, 'ip1')).sort()).toEqual(Object.keys(store(legacy, 'ip1')).sort())
    for (const partId of ['body_ip1', 'body_ip1_1', 'body_ip1_2']) {
      expect(boxOf(targets, 'ip1', partId)).toEqual(boxOf(legacy, 'ip1', partId))
      expect(faceUuids(targets, 'ip1', partId)).toEqual(faceUuids(legacy, 'ip1', partId))
    }
    expect(h.res(targets, 'ip1').target_count).toBe(4)
  })

  it('treats a lingering sketch key as the leading target, not a second form', () => {
    // The kernel still reads the retired key so a hand-built document (the
    // fuzz used to author one) cannot fail on it. It merges, sketch first.
    const r = h.run(legacySketchDoc({ targets: ['@skPts'] }))
    const result = h.res(r, 'ip1')
    expect(result.status).toBe('ok')
    expect(result.target_count).toBe(4)
    // Every expanded point is reached twice; the copy list is the sketch's
    // own, deduped by full identity.
    expect(String(result.solver_warning)).toContain('is the same point as an earlier target')
    expect(String(result.solver_warning)).not.toContain('entity:')
    expect(String(result.solver_warning)).not.toContain('@')
  })

  it('expands a sketch row in place, so a sketch plus a vertex numbers N+1', () => {
    const pre = h.run({
      version: 9, kind: 'part',
      features: [...plate(), ...boss()],
    })
    const part = h.part(pre, 'body_exPlate') as { vertices?: number[][]; vertex_queries?: string[] }
    const vertexIndex = (part.vertices ?? []).findIndex((v) => v[0] > 25 && v[1] > 25 && v[2] > 9)
    expect(vertexIndex).toBeGreaterThanOrEqual(0)
    const vertexQuery = (part.vertex_queries ?? [])[vertexIndex]!
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        ...plate(),
        ...boss(),
        pointSketch('skPts', [[0, 0], [20, 0]]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_exBoss', operation: 'new',
            targets: ['@skPts', vertexQuery], reference: '@skPts/p0/xy',
          },
        },
      ],
    })
    const result = h.res(r, 'ip1')
    expect(result.status).toBe('ok')
    expect(result.target_count).toBe(3)
    expect(result.resolved_targets).toEqual(['1 = p0', '2 = p1', '3 = vertex'])
    // The source slot is p0; p1 and the vertex each carry one copy.
    const copies = Object.keys(store(r, 'ip1')).filter((id) => id.startsWith('body_ip1')).sort()
    expect(copies).toEqual(['body_ip1', 'body_ip1_1'])
    const p1Box = boxOf(r, 'ip1', 'body_ip1')
    expect((p1Box[0] + p1Box[3]) / 2).toBeCloseTo(20, 6)
  })

  it('counts expanded points when numbering a skip', () => {
    const r = h.run(pointPatternDoc({ skip: [3] }))
    expect(h.res(r, 'ip1').status).toBe('ok')
    expect(Object.keys(store(r, 'ip1')).sort()).toEqual(['body_ex1', 'body_ip1', 'body_ip1_1'])
    expect(boxOf(r, 'ip1', 'body_ip1')).toEqual([20, 0, 0, 24, 4, 5])
    expect(boxOf(r, 'ip1', 'body_ip1_1')).toEqual([0, 20, 0, 4, 24, 5])
  })

  it('drops a sketch with no point target and builds the rest', () => {
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        extrude('ex1', 'sk1', 5),
        { id: 'skL', kind: 'sketch', plane: FRONT, entities: [{ id: 'l1', kind: 'line' }], initial: { l1: [0, 0, 10, 0] }, constraints: [] },
        pointSketch('skPts', [[20, 0]]),
        pointSketch('skRef', [[0, 0]]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'new',
            targets: ['@skL', '@skPts/p0/xy'], reference: '@skRef/p0/xy',
          },
        },
      ],
    })
    const result = h.res(r, 'ip1')
    expect(result.status).toBe('ok')
    expect(result.target_count).toBe(1)
    expect(String(result.solver_warning)).toContain('is not a point')
    expect(String(result.solver_warning)).not.toContain('@skL')
    // The reference is the source block's own corner at (0, 0, 0), so it lands
    // on the one target at (20, 0, 0).
    expect(boxOf(r, 'ip1', 'body_ip1')).toEqual([20, 0, 0, 24, 4, 5])
  })

  it('drops a sketch row whose points were never solved, and names it', () => {
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        extrude('ex1', 'sk1', 5),
        // Point entities with no solved parameters name no site; the row is one
        // dropped target, not a silent gap in the numbering.
        { id: 'skU', kind: 'sketch', plane: FRONT, entities: [{ id: 'p0', kind: 'point' }], initial: {}, constraints: [] },
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: { subject: 'body', source_body: '@body_ex1', operation: 'new', targets: ['@skU'] },
        },
      ],
    })
    const result = h.res(r, 'ip1')
    expect(result.status).toBe('exception')
    expect(String(result.exception)).toContain('no target resolved')
    expect(String(result.exception)).toContain('is not a point')
    expect(String(result.exception)).not.toContain('@skU')
  })

  it('fails on no target only when nothing is left', () => {
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        extrude('ex1', 'sk1', 5),
        { id: 'skL', kind: 'sketch', plane: FRONT, entities: [{ id: 'l1', kind: 'line' }], initial: { l1: [0, 0, 10, 0] }, constraints: [] },
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: { subject: 'body', source_body: '@body_ex1', operation: 'new', targets: ['@skL'] },
        },
      ],
    })
    const result = h.res(r, 'ip1')
    expect(result.status).toBe('exception')
    expect(String(result.exception)).toContain('no target resolved')
    expect(String(result.exception)).toContain('is not a point')
    expect(String(result.exception)).not.toContain('@skL')
  })

  it('keeps a point reached twice once, with one warning naming it', () => {
    const r = h.run(pointPatternDoc({
      targets: ['@skPts/p0/xy', '@skPts/p1/xy', '@skPts/p1/xy'],
    }))
    const result = h.res(r, 'ip1')
    expect(result.status).toBe('ok')
    expect(result.target_count).toBe(2)
    expect(Object.keys(store(r, 'ip1')).sort()).toEqual(['body_ex1', 'body_ip1'])
    const warning = String(result.solver_warning)
    expect(warning).toContain('is the same point as an earlier target')
    expect(warning).not.toContain('@')
    expect(warning.match(/same point as an earlier target/g)).toHaveLength(1)
  })

  it('dedupes a whole-sketch point with its own point-entity vertex and legacy ref', () => {
    for (const pointRef of ['@skPts/p1/xy', '@skPts/p1']) {
      const r = h.run(pointPatternDoc({ targets: ['@skPts', pointRef] }))
      const result = h.res(r, 'ip1')
      expect(result.status, pointRef).toBe('ok')
      expect(result.target_count, pointRef).toBe(4)
      expect(Object.keys(store(r, 'ip1')).sort()).toEqual([
        'body_ex1', 'body_ip1', 'body_ip1_1', 'body_ip1_2',
      ])
      expect(String(result.solver_warning), pointRef).toContain('is the same point as an earlier target')
    }
  })

  it('accepts a legacy two-part point entity as a target and a $sketch row', () => {
    const legacy = h.run(pointPatternDoc({ targets: ['@skPts/p1'] }))
    expect(h.res(legacy, 'ip1').status, String(h.res(legacy, 'ip1').exception)).toBe('ok')
    expect(boxOf(legacy, 'ip1', 'body_ip1')).toEqual([20, 0, 0, 24, 4, 5])

    const sigil = h.run(pointPatternDoc({ targets: ['$skPts'] }))
    expect(h.res(sigil, 'ip1').status, String(h.res(sigil, 'ip1').exception)).toBe('ok')
    expect(h.res(sigil, 'ip1').target_count).toBe(4)
    expect(Object.keys(store(sigil, 'ip1')).sort()).toEqual([
      'body_ex1', 'body_ip1', 'body_ip1_1', 'body_ip1_2',
    ])
  })

  it('makes a flat sketch-points pattern identical under normal and fixed', () => {
    const normal = h.run(pointPatternDoc({ orientation: 'normal' }))
    const fixed = h.run(pointPatternDoc({ orientation: 'fixed' }))
    expect(h.res(normal, 'ip1').status).toBe('ok')
    expect(h.res(fixed, 'ip1').status).toBe('ok')
    for (const partId of ['body_ip1', 'body_ip1_1', 'body_ip1_2']) {
      expect(boxOf(fixed, 'ip1', partId)).toEqual(boxOf(normal, 'ip1', partId))
    }
  })

  it('repeats a cut feature from an explicit reference point', () => {
    // A plate with one 4 x 4 through cut at x 30. The reference is a point at
    // the tool's own centre (32, 2, 2.5); the target at (52, 2) carries the copy
    // 20 mm along.
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('skPlate', 80, 40),
        extrude('ex1', 'skPlate', 5),
        rectSketch('sk2', 4, 4, 30, 0),
        { id: 'ex2', kind: 'extrude', extrude: { sketch: '@sk2', distance: 5, direction: 'normal', operation: 'cut', termination: 'through_all' } },
        // The reference point and the targets sit on the tool's own centre plane
        // (z 2.5), so the copy is the pure in-plane translation intended.
        topPlane(2.5),
        pointSketch('skRef', [[32, 2]], [], '@plTop'),
        pointSketch('skPts', [[52, 2]], [], '@plTop'),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'feature', source_features: ['@ex2'],
            targets: ['@skPts'], reference: '@skRef/p0/xy', orientation: 'fixed',
          },
        },
      ],
    })
    expect(h.res(r, 'ip1').status).toBe('ok')
    expect(h.res(r, 'ip1').reference_rule).toBe('the reference pick')
    expect(volumeOfStore(r, 'ip1')).toBeCloseTo(80 * 40 * 5 - 2 * 4 * 4 * 5, 6)
  })

  it('reapplies a source named through the add-pattern-source mutation', () => {
    // The Feature tab writes the source through the chip's mutation, not as
    // inline YAML: the same two cuts as the case above prove the authored row
    // reaches the kernel intact.
    const doc = {
      version: 9, kind: 'part',
      features: [
        rectSketch('skPlate', 80, 40),
        extrude('ex1', 'skPlate', 5),
        rectSketch('sk2', 4, 4, 30, 0),
        { id: 'ex2', kind: 'extrude', extrude: { sketch: '@sk2', distance: 5, direction: 'normal', operation: 'cut', termination: 'through_all' } },
        topPlane(2.5),
        pointSketch('skRef', [[32, 2]], [], '@plTop'),
        pointSketch('skPts', [[52, 2]], [], '@plTop'),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'feature', targets: ['@skPts'], reference: '@skRef/p0/xy', orientation: 'fixed',
          },
        },
      ],
    }
    applyAddPatternSource(doc as unknown as PartDoc, 'ip1', '@ex2')
    const r = h.run(doc)
    expect(h.res(r, 'ip1').status).toBe('ok')
    expect(volumeOfStore(r, 'ip1')).toBeCloseTo(80 * 40 * 5 - 2 * 4 * 4 * 5, 6)
  })

  it('turns a boss onto a side face under normal and leaves it upright under fixed', () => {
    // The source boss sits on the plate top at the origin and rises 8 mm; its
    // reference is its own top face, so the source normal is +Z.
    const pre = h.run({
      version: 9, kind: 'part',
      features: [...plate(), ...boss()],
    })
    expect(h.res(pre, 'exBoss').status).toBe('ok')
    const sideQuery = faceQuery(pre, 'body_exPlate', (data) =>
      data.surface_type === 'flatface' && (data.normal as number[])[0] > 0.99)
    // The boss's own circle centre is its base point on the plate top, with the
    // sketch plane normal +Z: the reference the copy is carried from, so the
    // boss stands out of the face rather than hanging behind it.
    const doc = (orientation: string): Record<string, unknown> => ({
      version: 9, kind: 'part',
      features: [
        ...plate(),
        ...boss(),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_exBoss', operation: 'new',
            targets: [sideQuery], reference: '@skBoss/c1/center', orientation,
          },
        },
      ],
    })
    const normal = h.run(doc('normal'))
    const fixed = h.run(doc('fixed'))
    expect(h.res(normal, 'ip1').status).toBe('ok')
    expect(h.res(fixed, 'ip1').status).toBe('ok')
    const turned = boxOf(normal, 'ip1', 'body_ip1')
    const upright = boxOf(fixed, 'ip1', 'body_ip1')
    // Turned: the 8 mm axis now runs along +X, out of the side face.
    expect(turned[3] - turned[0]).toBeCloseTo(8, 2)
    expect(turned[3]).toBeGreaterThan(60 + 7)
    // Fixed: the boss stays upright, its 8 mm axis along Z and straddling the
    // side (translated by the pick minus its base at z 10).
    expect(upright[5] - upright[2]).toBeCloseTo(8, 2)
    expect(upright[2]).toBeCloseTo(5, 2)
    expect(upright[5]).toBeCloseTo(13, 2)
  })

  it('keeps an antiparallel copy deterministic across re-solves', () => {
    const pre = h.run({
      version: 9, kind: 'part',
      features: [...plate(), ...boss()],
    })
    const topQuery = faceQuery(pre, 'body_exPlate', (data) =>
      data.surface_type === 'flatface' && (data.normal as number[])[2] > 0.99 && (data.centroid as number[])[2] > 9)
    const bottomQuery = faceQuery(pre, 'body_exPlate', (data) =>
      data.surface_type === 'flatface' && (data.normal as number[])[2] < -0.99)
    const doc: Record<string, unknown> = {
      version: 9, kind: 'part',
      features: [
        ...plate(),
        ...boss(),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_exBoss', operation: 'new',
            targets: [bottomQuery], reference: topQuery, orientation: 'normal',
          },
        },
      ],
    }
    const first = h.run(doc)
    const second = h.run(doc)
    expect(h.res(first, 'ip1').status).toBe('ok')
    expect(h.res(second, 'ip1').status).toBe('ok')
    expect(boxOf(second, 'ip1', 'body_ip1')).toEqual(boxOf(first, 'ip1', 'body_ip1'))
    expect(faceUuids(second, 'ip1', 'body_ip1')).toEqual(faceUuids(first, 'ip1', 'body_ip1'))
  })

  it('copies a mixed face and vertex list, the vertex target moved only and quietly', () => {
    const pre = h.run({
      version: 9, kind: 'part',
      features: [...plate(), ...boss()],
    })
    const topQuery = faceQuery(pre, 'body_exPlate', (data) =>
      data.surface_type === 'flatface' && (data.normal as number[])[2] > 0.99 && (data.centroid as number[])[2] > 9)
    const capQuery = faceQuery(pre, 'body_exBoss', (data) =>
      data.surface_type === 'flatface' && (data.normal as number[])[2] > 0.99)
    const part = h.part(pre, 'body_exPlate') as { vertices?: number[][]; vertex_queries?: string[] }
    const vertexIndex = (part.vertices ?? []).findIndex((v) => v[0] > 25 && v[1] > 25 && v[2] > 9)
    expect(vertexIndex).toBeGreaterThanOrEqual(0)
    const vertexQuery = (part.vertex_queries ?? [])[vertexIndex]
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        ...plate(),
        ...boss(),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_exBoss', operation: 'new',
            targets: [topQuery, vertexQuery], reference: capQuery, orientation: 'normal',
          },
        },
      ],
    })
    const result = h.res(r, 'ip1')
    expect(result.status).toBe('ok')
    expect(result.solver_warning).toBeUndefined()
    expect(Object.keys(store(r, 'ip1')).filter((id) => id.startsWith('body_ip1'))).toHaveLength(2)
  })

  it('puts a screw into each blind hole, shank collinear with the bore axis and head at the mouth', () => {
    // Two blind holes on the plate top, and a screw body (a 6 mm shank plus a
    // 10 mm head) whose reference is a point on its head base plane. The bore
    // face's free end is the mouth, so each copy lands head-up with its shank
    // down the hole. reverse_normal turns the heads inside the part.
    const screw = (): Dict[] => [
      circleSketch('skShank', 0, 0, 3, '@plTop'),
      { id: 'exShank', kind: 'extrude', extrude: { sketch: '@skShank', distance: 10, direction: 'reverse', operation: 'new' } },
      circleSketch('skHead', 0, 0, 5, '@plTop'),
      { id: 'exHead', kind: 'extrude', extrude: { sketch: '@skHead', distance: 3, operation: 'add', merge_target: '@body_exShank' } },
      pointSketch('skRef', [[0, 0]], [], '@plTop'),
    ]
    const holes = (): Dict[] => [
      pointSketch('skHole1', [[20, 20]], [], '@plTop'),
      pointSketch('skHole2', [[40, 20]], [], '@plTop'),
      { id: 'ho1', kind: 'hole', hole: { sketch: '@skHole1', diameter: 6, depth_mode: 'blind', depth: 5, direction: 'reverse', target: '@body_exPlate' } },
      { id: 'ho2', kind: 'hole', hole: { sketch: '@skHole2', diameter: 6, depth_mode: 'blind', depth: 5, direction: 'reverse', target: '@body_exPlate' } },
    ]
    const pre = h.run({ version: 9, kind: 'part', features: [...plate(), topPlane(10), ...holes(), ...screw()] })
    expect(h.res(pre, 'exHead').status).toBe('ok')
    const bores = (h.part(pre, 'body_exPlate') as { mesh?: { face_data?: Dict[]; face_queries?: string[] } })
    const boreQueries = (bores.mesh?.face_data ?? [])
      .map((data, index) => ({ data, query: bores.mesh?.face_queries?.[index] ?? '' }))
      .filter((row) => row.data.surface_type === 'cylinderface')
      .map((row) => row.query)
    expect(boreQueries).toHaveLength(2)

    const doc = (extra: Dict): Record<string, unknown> => ({
      version: 9, kind: 'part',
      features: [
        ...plate(), topPlane(10), ...holes(), ...screw(),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_exShank', operation: 'new',
            targets: boreQueries, reference: '@skRef/p0/xy', orientation: 'normal', ...extra,
          },
        },
      ],
    })
    const r = h.run(doc({}))
    expect(h.res(r, 'ip1').status).toBe('ok')
    // The source's head base is at z 10; a hole mouth is at z 10, so each copy
    // keeps the screw upright: shank through the plate, head above the top.
    expect(boxOf(r, 'ip1', 'body_ip1')).toEqual([15, 15, 0, 25, 25, 13])
    expect(boxOf(r, 'ip1', 'body_ip1_1')).toEqual([35, 15, 0, 45, 25, 13])
    // The shank's own cylinder axis is on the bore axis.
    const copied = h.part(r, 'body_ip1') as { mesh?: { face_data?: Dict[] } }
    const shank = (copied.mesh?.face_data ?? []).find((data) =>
      data.surface_type === 'cylinderface'
      && Math.abs(((data.surface_frame as Dict).radius as number) - 3) < 1e-6)!
    const frame = shank.surface_frame as Dict
    expect((frame.origin as number[])[0]).toBeCloseTo(20, 6)
    expect((frame.origin as number[])[1]).toBeCloseTo(20, 6)

    const reversed = h.run(doc({ reverse_normal: true }))
    expect(h.res(reversed, 'ip1').status).toBe('ok')
    // Heads inside the part: the 3 mm head now runs z 7..10 under the mouth,
    // and the 10 mm shank stands up out of it.
    const reversedBox = boxOf(reversed, 'ip1', 'body_ip1')
    expect(reversedBox[2]).toBeCloseTo(7, 6)
    expect(reversedBox[5]).toBeCloseTo(20, 6)
  })

  it('takes the first face target normal when the reference carries none', () => {
    const pre = h.run({
      version: 9, kind: 'part',
      features: [...plate(), ...boss()],
    })
    const sideQuery = faceQuery(pre, 'body_exPlate', (data) =>
      data.surface_type === 'flatface' && Math.abs((data.normal as number[])[0]) > 0.99)
    // A body vertex carries a point and no normal, so the source normal must
    // come from the first target rather than the reference.
    const bossPart = h.part(pre, 'body_exBoss') as { vertex_queries?: string[] }
    const vertexQuery = (bossPart.vertex_queries ?? [])[0]
    expect(vertexQuery).toBeDefined()
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        ...plate(),
        ...boss(),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_exBoss', operation: 'new',
            targets: [sideQuery], reference: vertexQuery, orientation: 'normal',
          },
        },
      ],
    })
    expect(h.res(r, 'ip1').status).toBe('ok')
    expect(h.res(r, 'ip1').reference_rule).toBe('the reference pick')
    expect(h.res(r, 'ip1').source_normal_rule).toBe('first target')
    // Source normal = the target's own normal, so the copy is a pure translation.
    const box = boxOf(r, 'ip1', 'body_ip1')
    expect(box[5] - box[2]).toBeCloseTo(8, 2)
  })

  // A 4 x 4 x 5 block parked away from the plate, the copy under test.
  const parkedBlock = (): Dict[] => [
    rectSketch('skBlk', 4, 4, 100, 100),
    extrude('exBlk', 'skBlk', 5),
  ]

  // A point at (100, 100) on Front: the parked block's own corner.
  const blockCorner = (): Dict => pointSketch('skRef', [[100, 100]])

  function targetDoc(target: string, extra: Dict = {}, partFeatures: Dict[] = [...plate(), ...boss()]): Record<string, unknown> {
    return {
      version: 9, kind: 'part',
      features: [
        ...partFeatures,
        ...parkedBlock(),
        blockCorner(),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_exBlk', operation: 'new',
            targets: [target], reference: '@skRef/p0/xy', orientation: 'fixed', ...extra,
          },
        },
      ],
    }
  }

  it('refuses a flat face that is neither one circle nor a clean rectangle', () => {
    // A trapezoid profile: four straight edges, but its opposite sides are
    // neither parallel nor equal, so there is no defined point on it to copy
    // onto (a centroid would be a guess).
    const trapezoid: Dict = {
      id: 'skTrap', kind: 'sketch', plane: FRONT,
      entities: [
        { id: 'l0', kind: 'line' }, { id: 'l1', kind: 'line' },
        { id: 'l2', kind: 'line' }, { id: 'l3', kind: 'line' },
      ],
      initial: { l0: [0, 0, 40, 0], l1: [40, 0, 30, 20], l2: [30, 20, 10, 20], l3: [10, 20, 0, 0] },
      constraints: [
        { id: 'c0', kind: 'coincident', a: { entity: 'l0', point: 'end' }, b: { entity: 'l1', point: 'start' } },
        { id: 'c1', kind: 'coincident', a: { entity: 'l1', point: 'end' }, b: { entity: 'l2', point: 'start' } },
        { id: 'c2', kind: 'coincident', a: { entity: 'l2', point: 'end' }, b: { entity: 'l3', point: 'start' } },
        { id: 'c3', kind: 'coincident', a: { entity: 'l3', point: 'end' }, b: { entity: 'l0', point: 'start' } },
      ],
    }
    const partFeatures = [trapezoid, extrude('exTrap', 'skTrap', 10)]
    const pre = h.run({ version: 9, kind: 'part', features: partFeatures })
    expect(h.res(pre, 'exTrap').status, String(h.res(pre, 'exTrap').exception)).toBe('ok')
    const trapFace = faceQuery(pre, 'body_exTrap', (data) =>
      data.surface_type === 'flatface' && (data.normal as number[])[2] > 0.99)
    const r = h.run(targetDoc(trapFace, {}, partFeatures))
    const result = h.res(r, 'ip1')
    expect(result.status).toBe('exception')
    expect(String(result.exception)).toContain('is a face, not a point')
    expect(String(result.exception)).toContain('pick a vertex, a sketch point or a circular edge')
  })

  it('refuses a face whose outline has a hole in it', () => {
    // The plate's top face once its through hole is drilled: a rectangle plus a
    // circle is two boundary wires, not one clean outline.
    const partFeatures = [
      ...plate(),
      topPlane(10),
      pointSketch('skHole', [[30, 30]], [], '@plTop'),
      {
        id: 'ho1', kind: 'hole',
        hole: { sketch: '@skHole', diameter: 8, depth_mode: 'through_all', direction: 'reverse', target: '@body_exPlate' },
      },
    ]
    const pre = h.run({ version: 9, kind: 'part', features: partFeatures })
    expect(h.res(pre, 'ho1').status, String(h.res(pre, 'ho1').exception)).toBe('ok')
    const holedFace = faceQuery(pre, 'body_exPlate', (data) =>
      data.surface_type === 'flatface' && (data.normal as number[])[2] > 0.99)
    const r = h.run(targetDoc(holedFace, {}, partFeatures))
    expect(String(h.res(r, 'ip1').exception)).toContain('is a face, not a point')
  })

  it("takes a disc face's circle centre, exactly", () => {
    const pre = h.run({ version: 9, kind: 'part', features: [...plate(), ...boss()] })
    const capQuery = faceQuery(pre, 'body_exBoss', (data) =>
      data.surface_type === 'flatface' && (data.normal as number[])[2] > 0.99)
    const r = h.run(targetDoc(capQuery))
    expect(h.res(r, 'ip1').status).toBe('ok')
    // The boss cap's circle centre is (0, 0, 18): the copy's corner lands there.
    expect(boxOf(r, 'ip1', 'body_ip1')).toEqual([0, 0, 18, 4, 4, 23])
  })

  it("takes a clean rectangle's diagonal crossing, exactly", () => {
    const pre = h.run({ version: 9, kind: 'part', features: [...plate(), ...boss()] })
    const topQuery = faceQuery(pre, 'body_exPlate', (data) =>
      data.surface_type === 'flatface' && (data.normal as number[])[2] > 0.99)
    const r = h.run(targetDoc(topQuery))
    expect(h.res(r, 'ip1').status).toBe('ok')
    // The 60 x 60 top face crosses at (30, 30, 10): the copy's corner lands there.
    expect(boxOf(r, 'ip1', 'body_ip1')).toEqual([30, 30, 10, 34, 34, 15])
  })

  it('refuses a curved face instead of guessing a point on it', () => {
    // A fillet around the round boss's top edge is a torus: a curved face that
    // is neither a cylinder nor a cone. Its (u, v) centre is a parameter value,
    // not a feature of the face, so it is no more a target than a centroid is.
    const pre = h.run({ version: 9, kind: 'part', features: [...plate(), ...boss()] })
    const bossPart = h.part(pre, 'body_exBoss') as {
      edges?: Array<{ kind?: string, center?: number[] }>, edge_queries?: string[],
    }
    const topEdge = (bossPart.edge_queries ?? [])[(bossPart.edges ?? []).findIndex(
      (edge) => edge.kind === 'circle' && (edge.center?.[2] ?? 0) > 17)]
    expect(topEdge).toBeDefined()
    const partFeatures = [
      ...plate(), ...boss(),
      { id: 'fi1', kind: 'fillet', fillet: { edges: [topEdge], radius: 1 } },
    ]
    const blended = h.run({ version: 9, kind: 'part', features: partFeatures })
    expect(h.res(blended, 'fi1').status, String(h.res(blended, 'fi1').exception)).toBe('ok')
    const blend = faceQuery(blended, 'body_exBoss', (data) => data.surface_type === 'torusface')
    const r = h.run(targetDoc(blend, {}, partFeatures))
    expect(String(h.res(r, 'ip1').exception)).toContain('is a face, not a point')
  })

  /** A plate with a 4 x 4 through cut, its sketch holding `points` extra point
   *  entities: the source a feature-subject pattern repeats. */
  const cutWithPoints = (points: number): Dict[] => [
    rectSketch('skPlate', 80, 40),
    extrude('exPlate', 'skPlate', 5),
    {
      ...rectSketch('skCut', 4, 4, 30, 0),
      entities: [
        { id: 'l0', kind: 'line' }, { id: 'l1', kind: 'line' },
        { id: 'l2', kind: 'line' }, { id: 'l3', kind: 'line' },
        ...Array.from({ length: points }, (_, i) => ({ id: `p${i}`, kind: 'point' })),
      ],
      initial: {
        l0: [30, 0, 34, 0], l1: [34, 0, 34, 4], l2: [34, 4, 30, 4], l3: [30, 4, 30, 0],
        ...Object.fromEntries(Array.from({ length: points }, (_, i) => [`p${i}`, [30 + i, 0]])),
      },
    },
    {
      id: 'exCut', kind: 'extrude',
      extrude: { sketch: '@skCut', distance: 5, direction: 'normal', operation: 'cut', termination: 'through_all' },
    },
  ]

  it('places copies on a straight edge midpoint, a circular edge centre and a sketch vertex sub', () => {
    const pre = h.run({ version: 9, kind: 'part', features: [...plate(), ...boss()] })
    const platePart = h.part(pre, 'body_exPlate') as {
      edges?: Array<{ kind?: string; start?: number[]; end?: number[] }>; edge_queries?: string[]
    }
    const straight = (platePart.edge_queries ?? [])[(platePart.edges ?? []).findIndex((edge) =>
      edge.kind === 'line' && edge.start?.[2] === 10 && edge.end?.[2] === 10
      && edge.start?.[1] === 0 && edge.end?.[1] === 0)]!
    const bossPart = h.part(pre, 'body_exBoss') as {
      edges?: Array<{ kind?: string; center?: number[] }>; edge_queries?: string[]
    }
    const circle = (bossPart.edge_queries ?? [])[(bossPart.edges ?? []).findIndex((edge) =>
      edge.kind === 'circle' && (edge.center?.[2] ?? 0) > 17)]!
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        ...plate(), ...boss(),
        rectSketch('skBlk', 4, 4, 100, 100),
        extrude('exBlk', 'skBlk', 5),
        {
          id: 'skV', kind: 'sketch', plane: FRONT,
          entities: [{ id: 'l1', kind: 'line' }, { id: 'p0', kind: 'point' }],
          initial: { l1: [20, 0, 30, 20], p0: [100, 100] }, constraints: [],
        },
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_exBlk', operation: 'new',
            targets: [straight, circle, '@skV/l1/end'],
            reference: '@skV/p0/xy', orientation: 'fixed',
          },
        },
      ],
    })
    const result = h.res(r, 'ip1')
    expect(result.status, String(result.exception)).toBe('ok')
    expect(result.target_count).toBe(3)
    expect(result.resolved_targets).toEqual(['1 = edge', '2 = edge', '3 = l1:end'])
    // Reference (100, 100) is the parked block's corner: each copy is the
    // block moved so that corner lands on its target point.
    expect(boxOf(r, 'ip1', 'body_ip1')).toEqual([30, 0, 10, 34, 4, 15])
    expect(boxOf(r, 'ip1', 'body_ip1_1')).toEqual([0, 0, 18, 4, 4, 23])
    expect(boxOf(r, 'ip1', 'body_ip1_2')).toEqual([30, 20, 0, 34, 24, 5])
  })

  it('places a copy on the explicit origin and keeps line start/end vertices distinct', () => {
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('skBlk', 4, 4, 100, 100),
        extrude('exBlk', 'skBlk', 5),
        blockCorner(),
        {
          id: 'skL', kind: 'sketch', plane: FRONT,
          entities: [{ id: 'l1', kind: 'line' }],
          initial: { l1: [20, 0, 20, 20] }, constraints: [],
        },
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_exBlk', operation: 'new',
            targets: ['@skL/l1/start', '@skL/l1/end', '@builtin_origin'],
            reference: '@skRef/p0/xy', orientation: 'fixed',
          },
        },
      ],
    })
    const result = h.res(r, 'ip1')
    expect(result.status, String(result.exception)).toBe('ok')
    expect(result.target_count).toBe(3)
    expect(result.resolved_targets).toEqual(['1 = l1:start', '2 = l1:end', '3 = origin'])
    expect(boxOf(r, 'ip1', 'body_ip1')).toEqual([20, 0, 0, 24, 4, 5])
    expect(boxOf(r, 'ip1', 'body_ip1_1')).toEqual([20, 20, 0, 24, 24, 5])
    expect(boxOf(r, 'ip1', 'body_ip1_2')).toEqual([0, 0, 0, 4, 4, 5])
  })

  it('refuses a whole sketch reference, a plane target and a construction point vertex', () => {
    const base = {
      version: 9, kind: 'part',
      features: [
        rectSketch('skBlk', 4, 4, 100, 100),
        extrude('exBlk', 'skBlk', 5),
        pointSketch('skPts', [[0, 0], [20, 0]]),
        {
          id: 'skC', kind: 'sketch', plane: FRONT,
          entities: [{ id: 'cp', kind: 'point', construction: true }, { id: 'p0', kind: 'point' }],
          initial: { cp: [5, 5], p0: [10, 10] }, constraints: [],
        },
      ],
    }
    const pattern = (extra: Dict): Dict => ({
      id: 'ip1', kind: 'instance_pattern',
      instance_pattern: {
        subject: 'body', source_body: '@body_exBlk', operation: 'new',
        targets: ['@skPts/p0/xy'], reference: '@skPts/p1/xy', ...extra,
      },
    })
    const wholeRef = h.run({ ...base, features: [...base.features, pattern({ reference: '@skPts' })] })
    expect(String(h.res(wholeRef, 'ip1').exception)).toContain('is a whole sketch')
    expect(String(h.res(wholeRef, 'ip1').exception)).toContain('pick one of its points')
    const planeTarget = h.run({ ...base, features: [...base.features, pattern({ targets: ['@builtin_plane_top'] })] })
    expect(String(h.res(planeTarget, 'ip1').exception)).toContain('is a plane, not a point')
    const construction = h.run({
      ...base, features: [...base.features, pattern({ targets: ['@skC/cp/xy'], reference: '@skC/p0/xy' })],
    })
    expect(String(h.res(construction, 'ip1').exception)).toContain('construction geometry')
    const ok = h.run({
      ...base, features: [...base.features, pattern({ targets: ['@skC/p0/xy'], reference: '@skC/p0/xy' })],
    })
    expect(h.res(ok, 'ip1').status).toBe('ok')
  })

  it('keeps the empty target list a NeedsPickError, not the origin', () => {
    const r = h.run({
      version: 9, kind: 'part',
      features: [...plate(), {
        id: 'ip1', kind: 'instance_pattern',
        instance_pattern: { subject: 'body', source_body: '@body_exPlate', operation: 'new', targets: [] },
      }],
    })
    expect(h.res(r, 'ip1').status).toBe('needs_pick')
    expect(String(h.res(r, 'ip1').solver_warning)).toContain('no target resolved; the list is empty')
  })

  it('anchors copies at the origin when no reference is stored', () => {
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('skBlk', 4, 4),
        extrude('exBlk', 'skBlk', 5),
        pointSketch('skPts', [[20, 0], [40, 0]]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_exBlk', operation: 'new',
            targets: ['@skPts'], orientation: 'fixed',
          },
        },
      ],
    })
    const result = h.res(r, 'ip1')
    expect(result.status, String(result.exception)).toBe('ok')
    expect(result.reference_rule).toBe('the origin point')
    expect(result.source_normal_rule).toBe('first target')
    // The source at the origin is carried to each target: the copy box starts
    // exactly on the target point, with the source's own origin at [0, 0, 0].
    expect(boxOf(r, 'ip1', 'body_ip1')).toEqual([20, 0, 0, 24, 4, 5])
    expect(boxOf(r, 'ip1', 'body_ip1_1')).toEqual([40, 0, 0, 44, 4, 5])
    expect(volumeOfStore(r, 'ip1')).toBeCloseTo(4 * 4 * 5 * 3, 6)
  })

  it('defaults a source with a single sketch point to the origin, not that point', () => {
    // The cut source sits at x 30..34 on an 80 x 40 plate and its sketch holds
    // one non-construction point at (30, 0). With target (2, 0), the origin
    // default shifts the copy by (2, 0) to x 32..36, which overlaps the source
    // cut at x 32..34 so the plate loses a 6 x 4 slot (volume 16000 - 120). The
    // old sketch-singleton fallback used (30, 0) as the reference and landed a
    // disjoint copy at x 2..6, removing two 4 x 4 slots (16000 - 160).
    const doc = (points: number): Record<string, unknown> => ({
      version: 9, kind: 'part',
      features: [
        ...cutWithPoints(points),
        pointSketch('skPts', [[2, 0]]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'feature', source_features: ['@exCut'], targets: ['@skPts'],
          },
        },
      ],
    })
    for (const points of [0, 1, 2]) {
      const r = h.run(doc(points))
      const result = h.res(r, 'ip1')
      expect(result.status, `${points} points: ${String(result.exception)}`).toBe('ok')
      expect(result.reference_rule).toBe('the origin point')
      expect(result.source_normal_rule).toBe('sketch plane')
      expect(volumeOfStore(r, 'ip1')).toBeCloseTo(80 * 40 * 5 - 6 * 4 * 5, 6)
    }
  })

  it('treats an explicit origin pick exactly like an empty reference', () => {
    const doc = (reference: string | null): Record<string, unknown> => {
      const ip: Dict = {
        subject: 'body', source_body: '@body_ex1', operation: 'new', targets: ['@skPts'],
      }
      if (reference !== null) ip.reference = reference
      return {
        version: 9, kind: 'part',
        features: [
          rectSketch('sk1', 4, 4),
          extrude('ex1', 'sk1', 5),
          pointSketch('skPts', fourPoints),
          { id: 'ip1', kind: 'instance_pattern', instance_pattern: ip },
        ],
      }
    }
    const empty = h.run(doc(null))
    const explicit = h.run(doc('@builtin_origin'))
    expect(h.res(empty, 'ip1').status).toBe('ok')
    expect(h.res(explicit, 'ip1').status).toBe('ok')
    expect(h.res(empty, 'ip1').reference_rule).toBe('the origin point')
    expect(h.res(explicit, 'ip1').reference_rule).toBe('the reference pick')
    expect(h.res(empty, 'ip1').source_normal_rule).toBe('first target')
    expect(h.res(explicit, 'ip1').source_normal_rule).toBe('first target')
    expect(boxOf(explicit, 'ip1', 'body_ip1')).toEqual(boxOf(empty, 'ip1', 'body_ip1'))
    expect(boxOf(explicit, 'ip1', 'body_ip1_2')).toEqual(boxOf(empty, 'ip1', 'body_ip1_2'))
    expect(faceUuids(explicit, 'ip1', 'body_ip1')).toEqual(faceUuids(empty, 'ip1', 'body_ip1'))
    expect(volumeOfStore(explicit, 'ip1')).toBeCloseTo(volumeOfStore(empty, 'ip1'), 6)
  })
})
