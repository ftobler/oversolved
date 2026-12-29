// @vitest-environment node
//
// A ring set on a curved wall and bored through: the bore is one face, named
// after the ring's hole, and picks and the thread shading still reach it. The
// curve where the ring meets the wall is a free curve, and the kernel's own face
// merge leaves the two halves of the bore apart there without an error.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect } from 'vitest'
import type { BuildResponse } from '../../builder'
import type { LengthUnit, Mesh3D } from '@/types/cad'
import { DisposeScope } from '../../occ/disposeScope'
import { countSolids, shapeIsValid, volumeOf } from '../../occ/booleans'
import { faceEdges } from '../../occ/cleanup/faceBoundary'
import { canonicalFaces } from '../../occ/partNames'
import { faceSurfaceFrame } from '../../occ/primitives'
import { surfaceAreaOf } from '../../occ/volume'
import { collectThreadSites, tappedFaces } from '../../threadSites'
import type { OccShape } from '../../occ/occTypes'
import { oc, solveBytes, extrudeTestHarness } from '../extrudeRealSupport'

type Dict = Record<string, unknown>

const TOP = '@builtin_plane_top'
const FRONT = '@builtin_plane_front'
const RIGHT = '@builtin_plane_right'
const PART = 'body_e1'

/** A sketch of circles `[cx, cy, r]`, all fixed. */
function circles(id: string, plane: string, curves: Record<string, number[]>): Dict {
  const ids = Object.keys(curves)
  return {
    id, kind: 'sketch', plane, initial: curves,
    entities: ids.map((e) => ({ id: e, kind: 'circle' })),
    constraints: ids.map((e) => ({ id: 'f' + e, kind: 'fixed', target: { entity: e } })),
  }
}

/** Four fixed lines around `[x0, x1] x [y0, y1]`. */
function rect(id: string, plane: string, x0: number, y0: number, x1: number, y1: number): Dict {
  const initial = { s1: [x0, y0, x1, y0], s2: [x1, y0, x1, y1], s3: [x1, y1, x0, y1], s4: [x0, y1, x0, y0] }
  return {
    id, kind: 'sketch', plane, initial,
    entities: Object.keys(initial).map((e) => ({ id: e, kind: 'line' })),
    constraints: Object.keys(initial).map((e) => ({ id: 'f' + e, kind: 'fixed', target: { entity: e } })),
  }
}

function plane(id: string, base: string, offset: number): Dict {
  return { id, kind: 'plane', definition: { mode: 'offset', plane: base, offset } }
}

function extrude(id: string, sketch: string, opts: Dict): Dict {
  return { id, kind: 'extrude', extrude: { sketch, direction: 'normal', operation: 'add', ...opts } }
}

// An r48 roller along the front normal, 15 long.
const ROLLER = [circles('s1', FRONT, { c: [0, 0, 48] }), extrude('e1', '@s1', { operation: 'new', distance: 15, direction: 'symmetric' })]

/** A ring r6.5/r3 set on the roller from above, its axis at x = `at`. */
function ring(at: number): Dict[] {
  return [
    plane('p2', TOP, 49),
    circles('s2', '@p2', { outer: [at, 0, 6.5], bore: [at, 0, 3] }),
    extrude('e2', '@s2', { distance: 5.88, direction: 'reverse' }),
  ]
}

const BORE = extrude('e3', 'entity:s2:bore', { distance: 10, direction: 'reverse', operation: 'cut' })

describe.skipIf(!oc || !solveBytes)('a bore through a curved wall (real OCC + Rust solver)', { timeout: 60_000 }, () => {
  const h = extrudeTestHarness()

  interface Bore {
    uuid: string | null
    area: number
    edges: number
  }

  // The body after the last feature, with its cylinder faces of radius `r`.
  function gauge(result: BuildResponse, r = 3) {
    const order = result._build_state!.feature_order
    const last = order[order.length - 1]
    for (const id of order) expect(h.res(result, id).exception, id).toBeUndefined()
    const part = result._build_state!.checkpoints[last].body_store_snapshot[PART]
    const shape = h.table.get<OccShape>(part.shape!)
    const scope = new DisposeScope()
    try {
      const walls: Bore[] = canonicalFaces(oc!, scope, shape).flatMap((face, i) => {
        const radius = faceSurfaceFrame(oc!, scope, face as OccShape)?.radius
        if (radius === undefined || Math.abs(radius - r) > 1e-6) return []
        return [{
          uuid: part.face_uuids?.[i] ?? null,
          area: surfaceAreaOf(oc!, scope, face as OccShape),
          edges: faceEdges(oc!, scope, face as OccShape).length,
        }]
      })
      const uuids = (part.face_uuids ?? []).filter((uuid) => uuid !== null)
      // Every face is named, and no two share a name.
      expect(uuids).toHaveLength(canonicalFaces(oc!, scope, shape).length)
      expect(new Set(uuids).size).toBe(uuids.length)
      return {
        walls,
        uuids,
        volume: volumeOf(oc!, scope, shape),
        solids: countSolids(oc!, scope, shape),
        valid: shapeIsValid(oc!, scope, shape),
      }
    } finally {
      scope.dispose()
    }
  }

  const mesh = (result: BuildResponse) => h.part(result, PART).mesh as Mesh3D

  // The edge queries around the one r3 wall of `result`.
  function rims(result: BuildResponse, uuid: string): string[] {
    const m = mesh(result) as Mesh3D & { face_edge_queries: string[][] }
    const at = (m.face_uuids as (string | null)[]).indexOf(uuid)
    expect(at).toBeGreaterThanOrEqual(0)
    return m.face_edge_queries[at]
  }

  it.each([['on the centre', 0], ['2 mm off the centre', 2]])('is one face, %s', (_where, at) => {
    const before = gauge(h.run({ features: [...ROLLER, ...ring(at)] }))
    expect(before.walls).toHaveLength(1)
    const after = gauge(h.run({ features: [...ROLLER, ...ring(at), BORE] }))
    expect(after.walls).toHaveLength(1)
    expect(after.walls[0].uuid, 'the ring keeps the name of its hole').toBe(before.walls[0].uuid)
    expect(after.walls[0].edges, 'two rims and the seam').toBe(3)
    // The faces around the bore are rebuilt with it and keep their names too.
    // Only the roller's surface inside the ring goes, and the floor comes.
    expect(before.uuids.filter((uuid) => !after.uuids.includes(uuid))).toHaveLength(1)
    expect(after.uuids).toHaveLength(before.uuids.length)
    // The whole wall, from the ring's top at 49 down to 39.
    expect(after.walls[0].area).toBeCloseTo(60 * Math.PI, 3)
    if (at === 0) expect(after.volume).toBeCloseTo(108438.07, 1)
    expect(after).toMatchObject({ solids: 1, valid: true })
  })

  // A control: the kernel's own merge folds these three walls.
  it('leaves one wall through a tube with a ring inside and one outside', () => {
    const tube = [
      circles('s1', FRONT, { c: [0, 0, 48], i: [0, 0, 40] }),
      extrude('e1', '@s1', { operation: 'new', distance: 15, direction: 'symmetric' }),
    ]
    const inner = [
      plane('p4', TOP, 36),
      circles('s4', '@p4', { outer: [0, 0, 6.5], bore: [0, 0, 3] }),
      extrude('e4', '@s4', { distance: 5 }),
    ]
    const cut = extrude('e3', 'entity:s2:bore', { distance: 20, direction: 'reverse', operation: 'cut' })
    const before = gauge(h.run({ features: [...tube, ...ring(0), ...inner] }))
    expect(before.walls).toHaveLength(2)
    const after = gauge(h.run({ features: [...tube, ...ring(0), ...inner, cut] }))
    expect(after.walls).toHaveLength(1)
    expect(before.walls.map((w) => w.uuid)).toContain(after.walls[0].uuid)
    expect(after.walls[0]).toMatchObject({ edges: 3, area: expect.closeTo(6 * Math.PI * 13, 3) as number })
    expect(after).toMatchObject({ solids: 1, valid: true })
  })

  it('leaves a bore of another radius and a wall that is cut open as they are', () => {
    const narrow = [...ROLLER, ...ring(0), circles('s5', '@p2', { n: [0, 0, 2.5] }),
      extrude('e5', '@s5', { distance: 10, direction: 'reverse', operation: 'cut' })]
    const g = gauge(h.run({ features: narrow }))
    expect(g.walls).toHaveLength(1)
    expect(g.valid).toBe(true)
    // A slot through one side of the ring down to the roller's top.
    const slit = [rect('s6', '@p2', 0, -1, 10, 1), extrude('e6', '@s6', { distance: 5, direction: 'reverse', operation: 'cut' })]
    const open = gauge(h.run({ features: [...ROLLER, ...ring(0), ...slit, BORE] }))
    expect(open).toMatchObject({ solids: 1, valid: true })
    // The slot takes the wall between y = -1 and 1 for 5 of its 10 mm.
    const missing = 5 * 3 * 2 * Math.asin(1 / 3)
    expect(open.walls.reduce((sum, w) => sum + w.area, 0)).toBeCloseTo(60 * Math.PI - missing, 2)
  })

  it('takes a fillet on its rim', () => {
    const bored = h.run({ features: [...ROLLER, ...ring(0), BORE] })
    const uuid = gauge(bored).walls[0].uuid!
    const top = rims(bored, uuid)
    const edges = h.part(bored, PART).edges as { kind: string; center?: number[] }[]
    const queries = h.part(bored, PART).edge_queries as string[]
    const rim = queries.find((q, i) => top.includes(q) && edges[i].kind === 'circle' && Math.max(...edges[i].center!.map(Math.abs)) > 48.9)
    expect(rim, 'the rim at the top of the ring').toBeDefined()
    const features = [...ROLLER, ...ring(0), BORE, { id: 'f1', kind: 'fillet', fillet: { radius: 0.5, edges: [rim] } }]
    const g = gauge(h.run({ features }))
    expect(g.walls).toHaveLength(1)
    expect(g.walls[0].uuid).toBe(uuid)
    expect(g.valid).toBe(true)
  })

  // A tapped hole on a site at the centre, drilled down from the plane at 49.
  const SITE = [plane('p7', TOP, 49), {
    id: 's7', kind: 'sketch', plane: '@p7', initial: { p: [0, 0] },
    entities: [{ id: 'p', kind: 'point' }], constraints: [{ id: 'fp', kind: 'fixed', target: { entity: 'p' } }],
  }]
  const hole = (id: string, target: string, opts: Dict = {}): Dict => ({
    id, kind: 'hole', hole: { sketch: '@s7', diameter: 6, depth_mode: 'blind', depth: 10, direction: 'reverse', target, ...opts },
  })
  const THREAD = { thread: { designation: 'M7x1', nominal: 7, pitch: 1 } }

  // The faces of the body that are shaded as a thread.
  function tapped(result: BuildResponse, features: Dict[]): (string | null)[] {
    const sites = collectThreadSites(features as { id: string }[], result.result as never, 'mm' as LengthUnit)
    const m = mesh(result)
    return (tappedFaces(m, sites) ?? []).flatMap((site, i) => (site === null ? [] : [m.face_uuids?.[i] ?? null]))
  }

  it('keeps the thread of a hole drilled down through the ring', () => {
    const features = [...ROLLER, ...ring(0), ...SITE, hole('h1', PART, THREAD)]
    const result = h.run({ features })
    const { walls } = gauge(result)
    expect(walls).toHaveLength(1)
    expect(walls[0].uuid).toBe(gauge(h.run({ features: [...ROLLER, ...ring(0)] })).walls[0].uuid)
    expect(tapped(result, features)).toEqual([walls[0].uuid])
  })

  it('leaves an existing bore the thread it has', () => {
    const deeper = { depth: 20, thread: { designation: 'M7x0.75', nominal: 7, pitch: 0.75 } }
    const features = [...ROLLER, ...ring(0), ...SITE, hole('h1', PART, THREAD), hole('h2', PART, deeper)]
    const result = h.run({ features })
    expect(gauge(result).walls).toHaveLength(1)
    expect(tapped(result, features)).toHaveLength(1)
    const sites = collectThreadSites(features as { id: string }[], result.result as never, 'mm' as LengthUnit)
    expect([...sites!.values()].map((site) => site.designation)).toEqual(['M7x1'])
  })

  // Both bores come from the hole tool, so their seams agree and only the free
  // curve between them kept the walls apart.
  it('keeps the thread of a tapped wall a bored ring is united with', () => {
    const disc = [circles('s2', '@p7', { outer: [0, 0, 6.5] }), extrude('e2', '@s2', { distance: 5.88, direction: 'reverse', operation: 'new' })]
    const features = [
      ...ROLLER, ...SITE, hole('h1', PART, THREAD), ...disc, hole('h2', 'body_e2'),
      { id: 'u1', kind: 'boolean', boolean: { operation: 'union', target: '@' + PART, tools: ['@body_e2'] } },
    ]
    const result = h.run({ features })
    const { walls } = gauge(result)
    expect(walls).toHaveLength(1)
    expect(tapped(result, features)).toEqual([walls[0].uuid])
  })

  // Holes drilled on a point at x = `at` of the plane at 49.
  const site = (id: string, at: number): Dict => ({
    id, kind: 'sketch', plane: '@p7', initial: { p: [at, 0] },
    entities: [{ id: 'p', kind: 'point' }], constraints: [{ id: 'fp', kind: 'fixed', target: { entity: 'p' } }],
  })
  const disc = (id: string, at: number, distance = 5.88): Dict[] => [
    circles('s' + id, '@p7', { outer: [at, 0, 6.5] }),
    extrude('e' + id, '@s' + id, { distance, direction: 'reverse', operation: 'new' }),
  ]
  const union = (id: string, tools: string[], opts: Dict = {}): Dict => ({
    id, kind: 'boolean', boolean: { operation: 'union', target: '@' + PART, tools, ...opts },
  })
  // Every r3 wall of `features` is shaded, and nothing else.
  const expectAllTapped = (features: Dict[], count: number) => {
    const result = h.run({ features })
    const { walls } = gauge(result)
    expect(walls).toHaveLength(count)
    expect(tapped(result, features).sort()).toEqual(walls.map((w) => w.uuid).sort())
  }

  it('threads both walls of a tube a tapped hole runs through', () => {
    const tube = [
      circles('s1', FRONT, { c: [0, 0, 48], i: [0, 0, 40] }),
      extrude('e1', '@s1', { operation: 'new', distance: 15, direction: 'symmetric' }),
    ]
    expectAllTapped([...tube, ...ring(0), ...SITE, hole('h1', PART, { ...THREAD, depth: 95 })], 2)
  })

  // Two rings, each bored with the hole tool, on a roller: the bores end on its
  // surface, and one tapped hole goes down each of them.
  const TWO_RINGS = [
    ...ROLLER, SITE[0], site('qa', -12), site('qb', 12), ...disc('a', -12), ...disc('b', 12),
    hole('ha', 'body_ea', { sketch: '@qa' }), hole('hb', 'body_eb', { sketch: '@qb' }), union('u1', ['@body_ea', '@body_eb']),
  ]
  const PATTERN = { id: 'lp', kind: 'linear_pattern', linear_pattern: { subject: 'feature', source_features: ['@h1'], count: 2, pitch: 24, direction: [1, 0, 0] } }

  it('threads the wall a patterned hole joins', () => {
    expectAllTapped([...TWO_RINGS, hole('h1', PART, { ...THREAD, sketch: '@qa' }), PATTERN], 2)
  })

  it('threads the wall of a copy that was applied on its own', () => {
    // A pin in the second bore reaches above the ring, so the copy cuts it off
    // from the body and the pattern takes its copies one by one.
    const pin = [circles('sp', '@p7', { c: [12, 0, 1] }), extrude('ep', '@sp', { distance: 12, direction: 'symmetric' })]
    expectAllTapped([...TWO_RINGS, ...pin, hole('h1', PART, { ...THREAD, sketch: '@qa' }), PATTERN], 2)
  })

  // A plain bore in the target, and a tapped ring united over it.
  const RINGED = [...ROLLER, ...SITE, hole('h1', PART), ...disc('2', 0), hole('h2', 'body_e2', THREAD)]

  it.each([['consumed', false], ['kept', true]])('threads the plain wall a tapped ring is united with, the ring %s', (_name, keep) => {
    expectAllTapped([...RINGED, union('u1', ['@body_e2'], { keep_tools: keep })], 1)
  })

  it('threads the plain wall under a tapped ring on a flat top', () => {
    const block = [rect('s1', FRONT, -20, 0, 20, 45), extrude('e1', '@s1', { operation: 'new', distance: 30, direction: 'symmetric' })]
    expectAllTapped([...block, ...SITE, hole('h1', PART), ...disc('2', 0, 4), hole('h2', 'body_e2', THREAD), union('u1', ['@body_e2'])], 1)
  })

  it('threads the plain walls a pattern of a tapped ring is added to', () => {
    const bored = [...ROLLER, SITE[0], site('qa', -12), site('qb', 12), hole('ha', PART, { sketch: '@qa' }), hole('hb', PART, { sketch: '@qb' })]
    const rings = { id: 'lp', kind: 'linear_pattern', linear_pattern: { subject: 'body', source_body: '@body_ea', target_body: '@' + PART, operation: 'add', count: 2, pitch: 24, direction: [1, 0, 0] } }
    expectAllTapped([...bored, ...disc('a', -12), hole('h1', 'body_ea', { ...THREAD, sketch: '@qa' }), rings], 2)
  })

  it('threads the plain wall a mirrored tapped bore lands on', () => {
    const bored = [...ROLLER, SITE[0], site('qa', -12), site('qb', 12), hole('ha', PART, { sketch: '@qa' }), hole('hb', PART, { sketch: '@qb' })]
    const mirror = { id: 'm1', kind: 'mirror', mirror: { body: '@' + PART, plane: RIGHT, keep_original: true, merge: true } }
    expectAllTapped([...bored, ...disc('b', 12), hole('h1', 'body_eb', { ...THREAD, sketch: '@qb' }), union('u1', ['@body_eb']), mirror], 2)
  })

  // The wall is long and the free curve runs around it, where the guard's quick
  // volume read is off by more than the guard allows.
  it.each([['through', { depth_mode: 'through_all' }], ['98 mm deep', { depth: 98 }]])('joins a ring onto a bore right through the roller, %s', (_name, opts) => {
    const features = [...ROLLER, ...SITE, hole('h1', PART, opts), ...disc('2', 0), hole('h2', 'body_e2'), union('u1', ['@body_e2'])]
    const g = gauge(h.run({ features }))
    expect(g.walls).toHaveLength(1)
    expect(g.walls[0].edges).toBe(3)
    expect(g).toMatchObject({ solids: 1, valid: true })
  })

  // Flat and tilted tops merge in the kernel's own pass: a plain check that the
  // extra pass leaves them alone.
  it.each([['flat', 0], ['tilted', 10]])('keeps the one bore of a %s top', (_name, tilt) => {
    const lift = 40 * Math.tan((tilt * Math.PI) / 180)
    const block = {
      id: 's1', kind: 'sketch', plane: FRONT,
      initial: { b: [-20, 0, 20, 0], r: [20, 0, 20, 45 + lift / 2], t: [20, 45 + lift / 2, -20, 45 - lift / 2], l: [-20, 45 - lift / 2, -20, 0] },
      entities: ['b', 'r', 't', 'l'].map((id) => ({ id, kind: 'line' })),
      constraints: ['b', 'r', 't', 'l'].map((id) => ({ id: 'f' + id, kind: 'fixed', target: { entity: id } })),
    }
    const base = [block, extrude('e1', '@s1', { operation: 'new', distance: 30, direction: 'symmetric' })]
    const before = gauge(h.run({ features: [...base, ...ring(0)] }))
    const after = gauge(h.run({ features: [...base, ...ring(0), BORE] }))
    expect(after.walls).toHaveLength(1)
    expect(after.walls[0].uuid).toBe(before.walls[0].uuid)
    expect(after.walls[0].area).toBeCloseTo(60 * Math.PI, 3)
  })

  it('joins the walls of a cross bore along another plane as well', () => {
    const side = [
      plane('p8', RIGHT, 49),
      circles('s8', '@p8', { outer: [0, 0, 6.5], bore: [0, 0, 3] }),
      extrude('e8', '@s8', { distance: 5.88, direction: 'reverse' }),
      extrude('e9', 'entity:s8:bore', { distance: 10, direction: 'reverse', operation: 'cut' }),
    ]
    const g = gauge(h.run({ features: [...ROLLER, ...ring(0), BORE, ...side] }))
    expect(g.walls).toHaveLength(2)
    expect(g).toMatchObject({ solids: 1, valid: true })
  })
})
