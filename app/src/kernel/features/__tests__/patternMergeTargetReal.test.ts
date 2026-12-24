// @vitest-environment node
//
// The Part subject's merge target: an `add` pattern that lands its whole array
// in another part. The source is instance 0, so it is consumed into the target
// like a union tool, and the target keeps its id through the disjoint resplit by
// face lineage. The empty target (and one naming the source) must stay exactly
// the fuse-into-the-source behaviour every earlier document has, which the
// no-target pin below fixes down to the face UUIDs.
//
// Skips when OCC.js or the sketch solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { parseAncestry } from '../../query'
import { volumeOf } from '../../occ/volume'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { BuildResponse } from '../../builder'
import type { PartSolid } from '../../types3d'

const oc = await loadOcc()
const solveBytes = loadSolver()

type Dict = Record<string, unknown>

const FRONT = '@builtin_plane_front'
const PLATE = 'body_ex_plate'
const BOSS = 'body_ex_boss'

/** A closed rectangle at (x0, y0) on the front plane (or a named plane),
 *  extruded upwards. Free but drawn in place: the subject of this file is the
 *  pattern, so the underconstrained warning is not its business. */
function rectSketch(id: string, x0: number, y0: number, w: number, h: number, plane = FRONT): Dict {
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
  return { id, kind: 'sketch', plane, entities, initial, constraints }
}

function extrude(id: string, sketch: string, distance: number): Dict {
  return { id, kind: 'extrude', extrude: { sketch: `@${sketch}`, distance, direction: 'normal', operation: 'new' } }
}

/** A sketch of points only: the instance pattern's target list. */
function pointSketch(id: string, points: [number, number][]): Dict {
  return {
    id, kind: 'sketch', plane: FRONT,
    entities: points.map((_, i) => ({ id: `p${i}`, kind: 'point' })),
    initial: Object.fromEntries(points.map(([x, y], i) => [`p${i}`, [x, y]])),
    constraints: [],
  }
}

/** A straight path line on the front plane, from (x0,y0) to (x1,y1). */
function linePath(id: string, x0: number, y0: number, x1: number, y1: number): Dict {
  return {
    id, kind: 'sketch', plane: FRONT,
    entities: [{ id: 'p', kind: 'line' }],
    initial: { p: [x0, y0, x1, y1] },
    constraints: [],
  }
}

/**
 * A 20 x 20 x 5 plate centred on the origin and a 2 x 2 x 2 boss sunk 1 mm into
 * its top face, as two separate parts. The boss sticks 1 mm above the plate, so
 * a copy that lands on the plate adds exactly 2 x 2 x 1 to it.
 */
function baseFeatures(bossX: number, bossY: number): Dict[] {
  return [
    rectSketch('sk_plate', -10, -10, 20, 20),
    extrude('ex_plate', 'sk_plate', 5),
    { id: 'pl_boss', kind: 'plane', definition: { mode: 'offset', plane: FRONT, offset: 4 } },
    rectSketch('sk_boss', bossX, bossY, 2, 2, '@pl_boss'),
    extrude('ex_boss', 'sk_boss', 2),
  ]
}

/** Those two parts, then the extra features a kind needs (a path, points), then
 *  the pattern under test. */
function doc(bossX: number, bossY: number, pattern: Dict, extra: readonly Dict[] = []): Record<string, unknown> {
  return {
    version: 9,
    kind: 'part',
    features: [...baseFeatures(bossX, bossY), ...extra, pattern],
  }
}

/** The same features with the pattern left out, so a probe build reads the two
 *  parts the pattern is about to change. */
function docWithoutPattern(bossX: number, bossY: number, extra: readonly Dict[] = []): Record<string, unknown> {
  return {
    version: 9,
    kind: 'part',
    features: [...baseFeatures(bossX, bossY), ...extra],
  }
}

function pattern(id: string, kind: string, fields: Dict): Dict {
  return { id, kind, [kind]: fields }
}

/** A body-subject add whose copies land in another part. */
function mergeTarget(fields: Dict = {}): Dict {
  return {
    subject: 'body', source_body: `@${BOSS}`, operation: 'add', target_body: `@${PLATE}`,
    ...fields,
  }
}

const CIRCULAR = { count: 4, angle: 360, axis_origin: [0, 0, 0], axis_direction: [0, 0, 1] }

describe.skipIf(!oc || !solveBytes)('Part pattern merge target (real OCC + Rust solver)', () => {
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

  function idsOf(r: BuildResponse, featureId: string): string[] {
    return Object.keys(store(r, featureId)).sort()
  }

  // Each part's volume, keyed by id, read off the checkpoint's own shapes.
  function volumes(r: BuildResponse, featureId: string): Record<string, number> {
    const truth = store(r, featureId)
    const scope = new DisposeScope()
    try {
      const out: Record<string, number> = {}
      for (const [id, part] of Object.entries(truth)) {
        out[id] = Math.round(volumeOf(occ, scope, h.table.get<OccShape>(part.shape!)) * 1e6) / 1e6
      }
      return out
    } finally {
      scope.dispose()
    }
  }

  function facesOf(r: BuildResponse, featureId: string, partId: string): string[] {
    return [...(store(r, featureId)[partId].face_uuids ?? [])]
      .filter((uuid): uuid is string => uuid !== null)
      .sort()
  }

  // The UUID a face query names, for a pick made before the pattern ran.
  function uuidOfQuery(query: string): string {
    const [ids] = parseAncestry(query)
    const token = ids.find((id) => id.startsWith('@u|'))
    if (token === undefined) throw new Error(`no UUID in ${query}`)
    return token.slice(3)
  }

  // The target's planar top face, as the viewport would pick it.
  function topFaceQuery(r: BuildResponse): string {
    const part = h.part(r, PLATE) as { mesh?: { face_data?: Dict[]; face_queries?: string[] } }
    const data = part.mesh?.face_data ?? []
    const queries = part.mesh?.face_queries ?? []
    const at = data.findIndex((face) => face.surface_type === 'flatface' && Math.abs(Number((face.normal as number[])[2]) - 1) < 1e-9)
    if (at < 0) throw new Error('no planar top face on the plate')
    return queries[at]
  }

  it('fuses a circular array into the target and consumes the source', () => {
    const r = h.run(doc(5, -1, pattern('cp1', 'circular_pattern', mergeTarget(CIRCULAR))))
    const res = h.res(r, 'cp1')
    expect(res.status, String(res.exception)).toBe('ok')
    expect(idsOf(r, 'cp1')).toEqual([PLATE])
    expect(res.body_id).toBe(PLATE)
    expect(res.body_ids).toEqual([PLATE])
    // The plate plus four bosses, one millimetre of each inside it.
    expect(volumes(r, 'cp1')[PLATE]).toBeCloseTo(2000 + 4 * 4, 6)
  })

  it('builds the rectangular grid into the target', () => {
    const r = h.run(doc(0, 0, pattern('cp1', 'linear_pattern', mergeTarget({
      count: 3, pitch: 4, direction: [1, 0, 0],
      second_direction: true, count_2: 2, pitch_2: 4, direction_2: [0, 1, 0],
    }))))
    const res = h.res(r, 'cp1')
    expect(res.status, String(res.exception)).toBe('ok')
    expect(idsOf(r, 'cp1')).toEqual([PLATE])
    // A 3 x 2 grid, every copy on the plate: six bosses, each adding 4.
    expect(volumes(r, 'cp1')[PLATE]).toBeCloseTo(2000 + 6 * 4, 6)
  })

  const KINDS: { kind: string; fields: Dict; boss: [number, number]; extra: readonly Dict[]; total: number }[] = [
    {
      kind: 'linear_pattern',
      fields: { count: 3, pitch: 4, direction: [1, 0, 0] },
      boss: [0, 0],
      extra: [],
      total: 2012,
    },
    {
      kind: 'circular_pattern',
      fields: CIRCULAR,
      boss: [5, -1],
      extra: [],
      total: 2016,
    },
    {
      kind: 'curve_pattern',
      fields: { count: 3, path: ['@sk_path'], spacing: 'equal', orientation: 'fixed' },
      boss: [0, 0],
      extra: [linePath('sk_path', 0, 0, 8, 0)],
      total: 2012,
    },
    {
      kind: 'instance_pattern',
      fields: { targets: ['@sk_pts'], reference: 'entity:sk_pts:p0', orientation: 'fixed' },
      boss: [0, 0],
      extra: [pointSketch('sk_pts', [[0, 0], [4, 0], [8, 0]])],
      total: 2012,
    },
  ]

  for (const { kind, fields, boss, extra, total } of KINDS) {
    it(`${kind} lands its array in the target`, () => {
      const r = h.run(doc(boss[0], boss[1], pattern('cp1', kind, mergeTarget(fields)), extra))
      const res = h.res(r, 'cp1')
      expect(res.status, String(res.exception)).toBe('ok')
      expect(idsOf(r, 'cp1')).toEqual([PLATE])
      expect(volumes(r, 'cp1')[PLATE]).toBeCloseTo(total, 6)
    })
  }

  // The no-target pin: the fuse-into-the-source result every document built
  // before the merge target has, captured from the kernel before the change.
  // The volumes are exact by construction and the face UUIDs are the kernel's
  // own answer, so a change to the fuse, the naming or the resplit shows up
  // here by name.
  const PINNED_NO_TARGET = {
    ids: ['body_ex_boss', 'body_ex_boss_1', 'body_ex_boss_2', 'body_ex_boss_3', 'body_ex_plate'],
    volumes: {
      body_ex_plate: 2000,
      body_ex_boss: 8,
      body_ex_boss_1: 8,
      body_ex_boss_2: 8,
      body_ex_boss_3: 8,
    },
    faces: {
      body_ex_boss: [
        'u_13645c8b3560be70', 'u_4e820957f05d1090', 'u_5e8b4d50c7a37941',
        'u_605a565253831183', 'u_a88b163bb146c2d0', 'u_f516405a54d67900',
      ],
      body_ex_boss_1: [
        'u_3941f1910b66a927', 'u_695de4805649ef2f', 'u_7c46b27bc7809a9d',
        'u_bd5ed88cb18a698d', 'u_efb034e5fd631d42', 'u_f875b9642b40c918',
      ],
      body_ex_boss_2: [
        'u_0360193f38cf02fc', 'u_2c1d5ef6a420f324', 'u_70e2b34b95bd4ba4',
        'u_94c94ddbcad9acaf', 'u_a54ee16cd4b6d86c', 'u_abc2a0b2a13fd219',
      ],
      body_ex_boss_3: [
        'u_18d1b534731f8729', 'u_715024edd81dd532', 'u_7f73e8350bff5616',
        'u_7f74fd46ea6936a7', 'u_aca0337119d994f7', 'u_e7ad0b489a0b5ff5',
      ],
      body_ex_plate: [
        'u_0aae136210696993', 'u_43c7ea43a60e046b', 'u_6a16750f8a360bad',
        'u_98b282f4619cf131', 'u_b318b12486a8d084', 'u_f7e62f9f0a39336b',
      ],
    },
  }

  function noTargetPin(r: BuildResponse): unknown {
    const truth = store(r, 'cp1')
    const volumesById = volumes(r, 'cp1')
    return {
      ids: Object.keys(truth).sort(),
      volumes: volumesById,
      faces: Object.fromEntries(Object.keys(truth).sort().map((id) => [id, facesOf(r, 'cp1', id)])),
    }
  }

  it('keeps the empty target exactly as it was', () => {
    const fields = { ...mergeTarget(CIRCULAR), target_body: undefined }
    const r = h.run(doc(5, -1, pattern('cp1', 'circular_pattern', fields)))
    expect(h.res(r, 'cp1').status).toBe('ok')
    expect(noTargetPin(r)).toEqual(PINNED_NO_TARGET)
  })

  it('treats a target naming the source itself as no target', () => {
    const empty = h.run(doc(5, -1, pattern('cp1', 'circular_pattern', { ...mergeTarget(CIRCULAR), target_body: undefined })))
    const self = h.run(doc(5, -1, pattern('cp1', 'circular_pattern', { ...mergeTarget(CIRCULAR), target_body: `@${BOSS}` })))
    expect(h.res(self, 'cp1').status).toBe('ok')
    expect(noTargetPin(self)).toEqual(noTargetPin(empty))
  })

  it('resplits a disjoint array and keeps the target id on the target faces', () => {
    // The boss and every copy sit on the plate's negative side, so a copy's
    // centroid ranks FIRST in the split's geometric order: only the target-face
    // lineage can keep the target id where it is. The 5 mm pitch keeps the
    // copies clear of each other and of the plate, so the union is a compound of
    // four solids.
    const fields = mergeTarget({ count: 3, pitch: 5, direction: [1, 0, 0] })
    const probe = h.run(docWithoutPattern(-30, -1))
    const targetFaces = facesOf(probe, 'ex_boss', PLATE)
    const r = h.run(doc(-30, -1, pattern('cp1', 'linear_pattern', fields)))
    const res = h.res(r, 'cp1')
    expect(res.status, String(res.exception)).toBe('ok')
    const ids = idsOf(r, 'cp1')
    expect(ids).toHaveLength(4)
    expect(ids).toContain(PLATE)
    expect(ids).not.toContain(BOSS)
    // The target material keeps the target's id and its own faces; the islands
    // are the target's siblings.
    expect(facesOf(r, 'cp1', PLATE)).toEqual(targetFaces)
    expect(volumes(r, 'cp1')[PLATE]).toBe(2000)
    expect(res.body_id).toBe(PLATE)
  })

  it('expands the pattern into the target part a boolean names as a tool', () => {
    // The array lives in the target now, so `tools: ["@pt1"]` must resolve to
    // that part. A subtract from a plate overlapping it takes exactly the
    // overlap; an expansion left with the consumed source alone would refuse the
    // empty tool list instead.
    const base = doc(5, -1, pattern('pt1', 'circular_pattern', mergeTarget(CIRCULAR)))
    ;(base.features as Dict[]).push(
      rectSketch('sk_b', 0, -10, 20, 20),
      extrude('ex_b', 'sk_b', 5),
      { id: 'bo1', kind: 'boolean', boolean: { operation: 'subtract', target: '@body_ex_b', tools: ['@pt1'] } },
    )
    const r = h.run(base)
    const res = h.res(r, 'bo1')
    expect(res.status, String(res.exception)).toBe('ok')
    expect(idsOf(r, 'bo1')).toEqual(['body_ex_b'])
    // The 20 x 20 x 5 plate minus the 10 x 20 x 5 it shares with the target.
    expect(volumes(r, 'bo1').body_ex_b).toBeCloseTo(2000 - 1000, 6)
  })

  it('drops the target from an expansion a boolean names as its own target', () => {
    // The documented rule stays: naming the pattern whose material IS the
    // boolean's target leaves no tool, so the ref is refused by name instead of
    // cutting the body with itself.
    const base = doc(5, -1, pattern('pt1', 'circular_pattern', mergeTarget(CIRCULAR)))
    ;(base.features as Dict[]).push({
      id: 'bo2', kind: 'boolean',
      boolean: { operation: 'subtract', target: `@${PLATE}`, tools: ['@pt1'] },
    })
    const r = h.run(base)
    const res = h.res(r, 'bo2')
    expect(res.status).toBe('exception')
    expect(String(res.exception)).toContain('have no part besides the target')
  })

  it('keeps the other array bodies when a boolean names the pattern as its own target', () => {
    // A disjoint array keeps the target and three copies as separate bodies.
    // Naming the pattern with the target as the boolean's own target must drop
    // only that body: the copies stay tools (a disjoint union skips each with a
    // warning) instead of the target being used as its own tool.
    const base = doc(-30, -1, pattern('pt1', 'linear_pattern', mergeTarget({
      count: 3, pitch: 5, direction: [1, 0, 0],
    })))
    ;(base.features as Dict[]).push({
      id: 'bo5', kind: 'boolean',
      boolean: { operation: 'union', target: `@${PLATE}`, tools: ['@pt1'] },
    })
    const r = h.run(base)
    const res = h.res(r, 'bo5')
    expect(res.status, String(res.exception)).toBe('ok')
    expect(volumes(r, 'bo5')[PLATE]).toBeCloseTo(2000, 6)
    expect(idsOf(r, 'bo5')).toHaveLength(4)
    expect(String(res.solver_warning ?? '')).toContain('does not intersect the target; skipped')
  })

  it('expands a suppressed pattern to its source, never its stored target', () => {
    // The pattern never ran, so the source row still exists and the target was
    // never touched: naming the pattern means the source alone. A union whose own
    // target is a THIRD plate tells the two readings apart by volume; with the
    // stale target as an extra tool that plate would fuse too.
    const base = doc(5, -1, { ...pattern('pt1', 'circular_pattern', mergeTarget(CIRCULAR)), suppressed: true })
    ;(base.features as Dict[]).push(
      rectSketch('sk_c', 0, -10, 20, 20),
      extrude('ex_c', 'sk_c', 5),
      { id: 'bo4', kind: 'boolean', boolean: { operation: 'union', target: '@body_ex_c', tools: ['@pt1'] } },
    )
    const r = h.run(base)
    const res = h.res(r, 'bo4')
    expect(res.status, String(res.exception)).toBe('ok')
    // Plate C (2000) plus the boss's 4 mm above C's top face.
    expect(volumes(r, 'bo4').body_ex_c).toBeCloseTo(2000 + 4, 6)
    // The pattern's own plate is untouched, still its own part.
    expect(volumes(r, 'bo4')[PLATE]).toBeCloseTo(2000, 6)
  })

  it('fuses the source alone when the count leaves no copy', () => {
    const r = h.run(doc(5, -1, pattern('cp1', 'circular_pattern', mergeTarget({ ...CIRCULAR, count: 1 }))))
    const res = h.res(r, 'cp1')
    expect(res.status, String(res.exception)).toBe('ok')
    expect(idsOf(r, 'cp1')).toEqual([PLATE])
    expect(res.body_ids).toEqual([PLATE])
    // The plate plus the boss's one millimetre above it.
    expect(volumes(r, 'cp1')[PLATE]).toBeCloseTo(2000 + 4, 6)
  })

  it('fuses the source alone when the skip list leaves no copy', () => {
    // Every generated copy is skipped, which is the count-1 shape: with a
    // distinct target the source still lands in it.
    const r = h.run(doc(5, -1, pattern('cp1', 'circular_pattern', mergeTarget({ ...CIRCULAR, skip: [1, 2, 3] }))))
    const res = h.res(r, 'cp1')
    expect(res.status, String(res.exception)).toBe('ok')
    expect(idsOf(r, 'cp1')).toEqual([PLATE])
    expect(res.body_ids).toEqual([PLATE])
    expect(volumes(r, 'cp1')[PLATE]).toBeCloseTo(2000 + 4, 6)
  })

  it('ignores a stored target on operation new', () => {
    const plain = h.run(doc(5, -1, pattern('cp1', 'circular_pattern', { ...mergeTarget(CIRCULAR), operation: 'new', target_body: undefined })))
    const stored = h.run(doc(5, -1, pattern('cp1', 'circular_pattern', { ...mergeTarget(CIRCULAR), operation: 'new' })))
    expect(h.res(stored, 'cp1').status).toBe('ok')
    expect(noTargetPin(stored)).toEqual(noTargetPin(plain))
    expect(idsOf(stored, 'cp1')).toContain(BOSS)
  })

  it('refuses a target that names no part, with the shared wording', () => {
    const r = h.run(doc(5, -1, pattern('cp1', 'circular_pattern', mergeTarget({ ...CIRCULAR, target_body: '@nope' }))))
    const res = h.res(r, 'cp1')
    expect(res.status).toBe('exception')
    expect(String(res.exception)).toContain("target_body '@nope' does not name one part")
  })

  it('refuses a target that names several split siblings, with the shared wording', () => {
    // An earlier pattern with `new` owns three parts: a feature ref naming it is
    // ambiguous, and the target must say which one rather than pick a sibling.
    const splitDoc = doc(5, -1, pattern('cp1', 'circular_pattern', mergeTarget({ ...CIRCULAR, target_body: '@op1' })), [{
      id: 'op1', kind: 'linear_pattern',
      linear_pattern: {
        subject: 'body', source_body: `@${PLATE}`, operation: 'new',
        count: 4, pitch: 30, direction: [1, 0, 0],
      },
    }])
    const split = h.run(splitDoc)
    expect(h.res(split, 'op1').status).toBe('ok')
    const owned = Object.values(store(split, 'op1')).filter((part) => part.created_by === 'op1')
    expect(owned).toHaveLength(3)
    const res = h.res(split, 'cp1')
    expect(res.status).toBe('exception')
    // The shared resolver's own message, which the feature subject reads too:
    // it names the ids to choose between instead of saying the part is missing.
    expect(String(res.exception)).toContain("part ref '@op1' is ambiguous")
    expect(String(res.exception)).toContain('name one of them')
  })

  // A persisted pick resolves when the rebuilt body's own face queries still
  // carry the face's construction UUID, which is the repository's first tier.
  function resolvesFace(r: BuildResponse, partId: string, uuid: string): boolean {
    const part = h.part(r, partId) as { mesh?: { face_queries?: string[] } }
    return (part.mesh?.face_queries ?? []).some((entry) => parseAncestry(entry)[0].includes(`@u|${uuid}`))
  }

  // The ancestor tokens a face's UUID carries, the second half of its identity.
  // A cap's net lives in the cap map, so both are read.
  function ancestryOf(r: BuildResponse, featureId: string, partId: string, uuid: string): {
    ancestry: string[]
    cap: string[]
  } {
    const record = store(r, featureId)[partId]
    return {
      ancestry: [...(record.face_ancestry?.[uuid] ?? [])],
      cap: [...(record.face_cap_ancestry?.[uuid] ?? [])],
    }
  }

  it('keeps a target face pick and its ancestry across the pattern and a count edit', () => {
    const probe = h.run(docWithoutPattern(5, -1))
    const query = topFaceQuery(probe)
    const uuid = uuidOfQuery(query)
    const identity = ancestryOf(probe, 'ex_boss', PLATE, uuid)
    expect(identity.ancestry.length + identity.cap.length).toBeGreaterThan(0)
    expect(resolvesFace(probe, PLATE, uuid)).toBe(true)

    const r = h.run(doc(5, -1, pattern('cp1', 'circular_pattern', mergeTarget(CIRCULAR))))
    expect(h.res(r, 'cp1').status).toBe('ok')
    expect(facesOf(r, 'cp1', PLATE)).toContain(uuid)
    // The UUID and its ancestry are the face's identity, and the rebuilt body's
    // own queries still resolve through them.
    expect(ancestryOf(r, 'cp1', PLATE, uuid)).toEqual(identity)
    expect(resolvesFace(r, PLATE, uuid)).toBe(true)

    const wider = h.run(
      doc(5, -1, pattern('cp1', 'circular_pattern', mergeTarget({ ...CIRCULAR, count: 5 }))),
      { prevState: r._build_state },
    )
    expect(h.res(wider, 'cp1').status).toBe('ok')
    expect(facesOf(wider, 'cp1', PLATE)).toContain(uuid)
    expect(ancestryOf(wider, 'cp1', PLATE, uuid)).toEqual(identity)
    expect(resolvesFace(wider, PLATE, uuid)).toBe(true)
  })
})
