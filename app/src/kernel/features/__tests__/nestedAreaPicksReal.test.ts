// @vitest-environment node
//
// Several picked areas of one sketch build as their union, through the real area
// builder and kernel. A ring and the disc inside it share a circle, which one
// carries as a hole and the other as its outline. With both copies in the
// profile the disc was cut out twice: extrude and revolve failed, sweep and wrap
// built the bare ring with status ok.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect } from 'vitest'
import type { BuildResponse } from '../../builder'
import { DisposeScope } from '../../occ/disposeScope'
import { countSolids, volumeOf } from '../../occ/booleans'
import { canonicalFaces } from '../../occ/partNames'
import type { OccShape } from '../../occ/occTypes'
import { oc, solveBytes, extrudeTestHarness } from '../extrudeRealSupport'

type Dict = Record<string, unknown>

const PI = Math.PI
const TOP = '@builtin_plane_top'
const FRONT = '@builtin_plane_front'

/** A sketch of circles `[cx, cy, r]` and lines `[x0, y0, x1, y1]`, all fixed. */
function sketch(id: string, plane: string, curves: Record<string, number[]>): Dict {
  const ids = Object.keys(curves)
  return {
    id, kind: 'sketch', plane, initial: curves,
    entities: ids.map((e) => ({ id: e, kind: curves[e].length === 3 ? 'circle' : 'line' })),
    constraints: ids.map((e) => ({ id: 'f' + e, kind: 'fixed', target: { entity: e } })),
  }
}

function square(x0: number, x1: number): Record<string, number[]> {
  return { s1: [x0, x0, x1, x0], s2: [x1, x0, x1, x1], s3: [x1, x1, x0, x1], s4: [x0, x1, x0, x0] }
}

function extrude(id: string, sketchRefs: string[], opts: Dict = {}): Dict {
  return { id, kind: 'extrude', extrude: { sketch: sketchRefs, distance: 1, direction: 'normal', operation: 'new', ...opts } }
}

// The three areas of circles r10, r6 and r3 around one centre.
const RINGS = { ca: [0, 0, 10], cb: [0, 0, 6], cc: [0, 0, 3] }
const A = '?6,9,3;@sk/casurface:0@sk:flatface'
const B = '?6,9,3;@sk/cbsurface:1@sk:flatface'
const D = '?6,9,3;@sk/ccsurface:2@sk:flatface'

describe.skipIf(!oc || !solveBytes)('picked areas that touch (real OCC + Rust solver)', { timeout: 60_000 }, () => {
  const h = extrudeTestHarness()

  function gauge(result: BuildResponse, featureId: string, partId = `body_${featureId}`) {
    const res = h.res(result, featureId)
    expect(res.exception, String(res.exception)).toBeUndefined()
    expect(res.status).toBe('ok')
    const store = result._build_state!.checkpoints[featureId].body_store_snapshot
    // One part: nothing else came out of the feature.
    expect(Object.keys(store).filter((id) => id.startsWith(partId))).toEqual([partId])
    const shape = h.table.get<OccShape>(store[partId].shape!)
    const scope = new DisposeScope()
    try {
      return {
        volume: volumeOf(oc!, scope, shape),
        faces: canonicalFaces(oc!, scope, shape).length,
        solids: countSolids(oc!, scope, shape),
        valid: scope.track(new oc!.BRepCheck_Analyzer(shape, true, false, false)).IsValid_2(),
      }
    } finally {
      scope.dispose()
    }
  }

  // The area picks of a sketch, in published order.
  function areaQueries(sk: Dict): string[] {
    const state = h.run({ features: [sk] })._build_state as unknown as {
      checkpoints: Record<string, { repo_snapshot: { elements: Record<string, { surfaces: { query: string }[] }> } }>
    }
    const id = String(sk.id)
    return state.checkpoints[id].repo_snapshot.elements['_topo_' + id].surfaces.map((s) => s.query)
  }

  const rings = sketch('sk', TOP, RINGS)

  it.each<[string, string[], number]>([
    ['disc and middle ring', [D, B], 36 * PI],
    ['middle ring and disc', [B, D], 36 * PI],
    ['both rings', [A, B], 91 * PI],
    ['all three areas', [A, B, D], 100 * PI],
    ['middle ring and the curve inside it', [B, 'entity:sk:cc'], 36 * PI],
    ['the whole sketch and the ring it leaves open', ['@sk', B], 100 * PI],
    ['the outer ring alone', [A], 64 * PI],
    ['the disc twice', [D, D], 9 * PI],
    ['the middle ring twice', [B, B], 27 * PI],
    ['two curves, even/odd', ['entity:sk:ca', 'entity:sk:cb'], 64 * PI],
  ])('extrudes %s', (_name, picks, volume) => {
    const g = gauge(h.run({ features: [rings, extrude('ex', picks)] }), 'ex')
    expect(g.volume).toBeCloseTo(volume, 3)
    expect(g.valid).toBe(true)
  })

  it('leaves no wall inside the joined disc', () => {
    const g = gauge(h.run({ features: [rings, extrude('ex', [D, B])] }), 'ex')
    expect(g).toMatchObject({ faces: 3, solids: 1 })
  })

  it('joins a ring with the halves of its split hole', () => {
    const split = sketch('sk', TOP, { ca: [0, 0, 10], cb: [0, 0, 6], ln: [-6, 0, 6, 0] })
    const areas = areaQueries(split)
    const ring = areas.find((q) => q.includes('@sk/ca'))!
    const halves = areas.filter((q) => q !== ring)
    expect(halves).toHaveLength(2)
    for (const half of halves) {
      const g = gauge(h.run({ features: [split, extrude('ex', [ring, half])] }), 'ex')
      expect(g.volume).toBeCloseTo(82 * PI, 3)
      expect(g.valid).toBe(true)
    }
    const g = gauge(h.run({ features: [split, extrude('ex', [ring, ...halves])] }), 'ex')
    expect(g.volume).toBeCloseTo(100 * PI, 3)
    expect(g.faces).toBe(3)
  })

  // The circle touches two sides, so its disc is a neighbour of the other areas
  // and not nested in one. The whole sketch still reads it as a hole.
  it('fills a disc in a corner when it is picked with the areas around it', () => {
    const corner = sketch('sk', TOP, { ...square(0, 20), h: [2, 2, 2] })
    const areas = areaQueries(corner)
    expect(areas).toHaveLength(3)
    const disc = areas.find((q) => !q.includes('@sk/s1'))!
    for (const picks of [areas, ['@sk', disc]]) {
      const g = gauge(h.run({ features: [corner, extrude('ex', picks)] }), 'ex')
      expect(g.volume).toBeCloseTo(400, 3)
      expect(g.faces).toBe(6)
    }
  })

  it('adds to a block and cuts from it', () => {
    const block = [sketch('sk0', TOP, square(-20, 20)), extrude('e0', ['@sk0'], { direction: 'reverse' })]
    const added = h.run({ features: [...block, rings, extrude('ex', [B, D], { operation: 'add' })] })
    expect(gauge(added, 'ex', 'body_e0').volume).toBeCloseTo(1600 + 36 * PI, 3)
    const cut = h.run({ features: [...block, rings, extrude('ex', [B, D], { operation: 'cut', direction: 'reverse' })] })
    expect(gauge(cut, 'ex', 'body_e0').volume).toBeCloseTo(1600 - 36 * PI, 3)
  })

  it('adds a two-circle boss to a round body, the reported case', () => {
    const roundPart = [sketch('sk0', FRONT, { c0: [0, 0, 48] }), extrude('e0', ['@sk0'], { distance: 15 })]
    const plane = { id: 'pl', kind: 'plane', definition: { mode: 'offset', plane: TOP, offset: 49 } }
    // Top's sketch v runs along world -Z, so -7.5 is the middle of the body.
    const boss = sketch('sk', '@pl', { co: [0, -7.5, 6.5], ci: [0, -7.5, 3] })
    const picks = areaQueries({ ...boss, plane: TOP })
    expect(picks).toHaveLength(2)
    const result = h.run({
      features: [...roundPart, plane, boss, extrude('ex', picks, { distance: 5.88, direction: 'reverse', operation: 'add' })],
    })
    const g = gauge(result, 'ex', 'body_e0')
    expect(g.valid).toBe(true)
    expect(g.volume - PI * 48 * 48 * 15).toBeCloseTo(147.37, 1)
  })

  it.each([['ring, disc', [B, D]], ['disc, ring', [D, B]], ['ring, curve', [B, 'entity:sk:cc']]])(
    'revolves, sweeps and wraps the union of %s', (_name, picks) => {
      const axis = sketch('skax', FRONT, { ax: [0, 0, 0, 1] })
      const off = sketch('sk', FRONT, { cb: [20, 0, 6], cc: [20, 0, 3] })
      // Pappus: the disc's area times the path of its centre.
      for (const [direction, angle] of [['normal', 360], ['symmetric', 180]] as const) {
        const result = h.run({
          features: [off, axis, { id: 'rv', kind: 'revolve', revolve: { sketch: picks, axis: '@skax/ax', angle, direction, operation: 'new' } }],
        })
        expect(gauge(result, 'rv').volume).toBeCloseTo(36 * PI * 40 * PI * (angle / 360), 2)
      }

      const section = sketch('sk', TOP, { cb: [0, 0, 6], cc: [0, 0, 3] })
      const swept = h.run({
        features: [section, sketch('skp', FRONT, { p: [0, 0, 0, 5] }), { id: 'sw', kind: 'sweep', sweep: { sketch: picks, path: '$skp', operation: 'new' } }],
      })
      expect(gauge(swept, 'sw')).toMatchObject({ faces: 3, volume: expect.closeTo(180 * PI, 3) as number })

      const cylinder = [sketch('sk0', TOP, { c0: [0, 0, 10] }), extrude('e0', ['@sk0'], { distance: 30 })]
      const mesh = h.part(h.run({ features: cylinder }), 'body_e0').mesh as {
        face_data: { surface_type?: string }[]; face_queries: string[]
      }
      const target = mesh.face_queries[mesh.face_data.findIndex((f) => f.surface_type === 'cylinderface')]
      const label = sketch('sk', FRONT, { cb: [0, 15, 4], cc: [0, 15, 2] })
      const wrapped = h.run({
        features: [...cylinder, label, { id: 'wr', kind: 'wrap', wrap: { sketch: picks, height: 1, target, operation: 'new' } }],
      })
      // The footprint at radius 10, raised 1: its area times the mid-height ratio.
      expect(gauge(wrapped, 'wr').volume).toBeCloseTo(16 * PI * 1.05, 2)
    },
  )

  function sweep(id: string, picks: string[]): Dict {
    return { id, kind: 'sweep', sweep: { sketch: picks, path: '$skp', operation: 'new' } }
  }
  const path = sketch('skp', FRONT, { p: [0, 0, 0, 5] })

  // The two sketches overlap, so the union needs a planar boolean; refuse it
  // by name in either pick order.
  it('refuses a disc and a ring of two sketches that share a circle', () => {
    const disc = sketch('s1', TOP, { ca: [0, 0, 10] })
    const ring = sketch('s2', TOP, { ca: [0, 0, 10], cc: [0, 0, 3] })
    const ringArea = areaQueries(ring).find((q) => q.includes('@s2/ca'))!
    for (const picks of [['@s1', ringArea], [ringArea, '@s1']]) {
      expect(String(h.res(h.run({ features: [disc, ring, extrude('ex', picks)] }), 'ex').exception))
        .toMatch(/overlap/)
      expect(String(h.res(h.run({ features: [disc, ring, path, sweep('sw', picks)] }), 'sw').exception))
        .toMatch(/overlap/)
    }
  })

  // One sketch in the empty middle of another's ring: nothing overlaps, so the
  // inner sketch's areas join as if the ring were not there. Off the centre,
  // because two parts with one centre are refused for their order.
  it('joins the areas of a sketch that sits in the bore of another', () => {
    const ring = sketch('s2', TOP, { a: [0, 0, 20], b: [0, 0, 15] })
    const ringArea = areaQueries(ring).find((q) => q.includes('@s2/a'))!
    const corner = sketch('s1', TOP, { ...square(1, 9), h: [3, 3, 2] })
    const washer = sketch('s1', TOP, { cb: [5, 0, 6], cc: [5, 0, 3] })
    for (const [inner, area] of [[corner, 64], [washer, 36 * PI]] as const) {
      for (const picks of [[ringArea, ...areaQueries(inner)], [...areaQueries(inner), ringArea]]) {
        const result = h.run({ features: [ring, inner, extrude('ex', picks)] })
        expect(h.res(result, 'ex').status, String(h.res(result, 'ex').exception)).toBe('ok')
        const store = result._build_state!.checkpoints.ex.body_store_snapshot
        const scope = new DisposeScope()
        try {
          const volumes = Object.values(store).map((p) => volumeOf(oc!, scope, h.table.get<OccShape>(p.shape!)))
          expect(volumes).toHaveLength(2)
          expect(volumes[0] + volumes[1]).toBeCloseTo(175 * PI + area, 3)
        } finally {
          scope.dispose()
        }
      }
    }
  })

  // The disc covers the ring's hole, so an even/odd reading is wrong either way
  // (91 pi with the hole, 109 pi with the hole's disc built on top).
  it('refuses a disc drawn in arcs over a ring of another sketch', () => {
    const chord = Math.sqrt(75)
    const disc = sketch('s1', TOP, { ca: [0, 0, 10], ln: [-chord, 5, chord, 5] })
    const ring = sketch('s2', TOP, { c: [0, 0, 10], d: [2, 0, 3] })
    const ringArea = areaQueries(ring).find((q) => q.includes('@s2/c'))!
    for (const picks of [['entity:s1:ca', ringArea], [ringArea, 'entity:s1:ca']]) {
      expect(String(h.res(h.run({ features: [disc, ring, extrude('ex', picks)] }), 'ex').exception))
        .toMatch(/overlap/)
      expect(String(h.res(h.run({ features: [disc, ring, path, sweep('sw', picks)] }), 'sw').exception))
        .toMatch(/overlap/)
    }
  })

  it('fills a corner hole from a second sketch', () => {
    const plate = sketch('s1', TOP, { ...square(0, 20), h: [2, 2, 2] })
    const plug = sketch('s2', TOP, { c: [2, 2, 2] })
    const g = gauge(h.run({ features: [plate, plug, extrude('ex', ['@s1', '@s2'])] }), 'ex')
    expect(g).toMatchObject({ faces: 6, valid: true })
    expect(g.volume).toBeCloseTo(400, 3)
  })

  describe('a sweep carries several separate areas', () => {
    const pathLength = 5
    const halves = sketch('sk', TOP, { cb: [0, 0, 6], ln: [-6, 0, 6, 0] })
    const run = (profile: Dict, picks: string[]) => h.run({ features: [profile, path, sweep('sw', picks)] })

    // Sum every swept-part body the feature split into.
    function sweptBodies(result: BuildResponse): number[] {
      const res = h.res(result, 'sw')
      expect(res.exception, String(res.exception)).toBeUndefined()
      expect(res.status).toBe('ok')
      const store = result._build_state!.checkpoints.sw.body_store_snapshot
      const scope = new DisposeScope()
      try {
        return Object.keys(store)
          .filter((id) => id.startsWith('body_sw'))
          .sort()
          .map((id) => volumeOf(oc!, scope, h.table.get<OccShape>(store[id].shape!)))
      } finally {
        scope.dispose()
      }
    }

    it('sweeps two separate r2 discs as 8 pi per unit length', () => {
      const two = sketch('sk', TOP, { c1: [-3, 0, 2], c2: [3, 0, 2] })
      const vols = sweptBodies(run(two, ['@sk']))
      expect(vols).toHaveLength(2)
      for (const v of vols) expect(v).toBeCloseTo(4 * PI * pathLength, 3)
      expect(vols.reduce((a, b) => a + b, 0)).toBeCloseTo(8 * PI * pathLength, 3)
    })

    it('sweeps a ring and a disc in its bore with each sketch own lineage', () => {
      const ring = sketch('s1', TOP, { a: [0, 0, 10], b: [0, 0, 6] })
      const disc = sketch('s2', TOP, { c: [3, 0, 2] })
      const ringArea = areaQueries(ring).find((q) => q.includes('@s1/a'))!
      const discArea = areaQueries(disc)[0]
      const result = h.run({
        features: [ring, disc, path, sweep('sw', [ringArea, discArea])],
      })
      const vols = sweptBodies(result)
      expect(vols).toHaveLength(2)
      expect(vols.reduce((a, b) => a + b, 0)).toBeCloseTo((64 + 4) * PI * pathLength, 3)
      const store = result._build_state!.checkpoints.sw.body_store_snapshot
      const parts = Object.keys(store)
        .filter((id) => id.startsWith('body_sw'))
        .map((id) => store[id] as unknown as { face_ancestry?: Record<string, string[]> })
      const tokens = parts.map((p) => Object.values(p.face_ancestry ?? {}).flat())
      const ringTokens = tokens.find((t) => t.some((x) => x.startsWith('@s1/'))) ?? []
      const discTokens = tokens.find((t) => t.some((x) => x.startsWith('@s2/'))) ?? []
      expect(ringTokens.some((x) => x === '@s1/a')).toBe(true)
      expect(ringTokens.some((x) => x.startsWith('@s2/'))).toBe(false)
      expect(discTokens.some((x) => x === '@s2/c')).toBe(true)
      expect(discTokens.some((x) => x.startsWith('@s1/'))).toBe(false)
    })

    it('adds and cuts both swept areas into the one target body', () => {
      const baseSketch = sketch('base', TOP, square(-10, 10))
      const base = extrude('e0', ['@base'], { distance: 1 })
      const two = sketch('sk', TOP, { c1: [-3, 0, 2], c2: [3, 0, 2] })
      for (const [operation, expected] of [
        ['add', 400 + 32 * PI],
        ['cut', 400 - 8 * PI],
      ] as const) {
        const result = h.run({
          features: [
            baseSketch, base, two, path,
            { id: 'sw', kind: 'sweep', sweep: { sketch: ['@sk'], path: '$skp', operation } },
          ],
        })
        const res = h.res(result, 'sw')
        expect(res.exception, String(res.exception)).toBeUndefined()
        expect(res.status).toBe('ok')
        const store = result._build_state!.checkpoints.sw.body_store_snapshot
        const ids = Object.keys(store).filter((id) => id.startsWith('body_'))
        expect(ids).toEqual(['body_e0'])
        const scope = new DisposeScope()
        try {
          expect(volumeOf(oc!, scope, h.table.get<OccShape>(store.body_e0.shape!)))
            .toBeCloseTo(expected, 2)
        } finally {
          scope.dispose()
        }
      }
    })

    it('sweeps a whole sketch with a disc inside its ring', () => {
      const profile = sketch('sk', TOP, { ca: [0, 0, 10], cb: [0, 0, 6], cc: [3, 0, 2] })
      const vols = sweptBodies(run(profile, ['@sk']))
      expect(vols.reduce((a, b) => a + b, 0)).toBeCloseTo((64 + 4) * PI * pathLength, 3)
    })

    it('sweeps a square whose corner circle cuts off the corner', () => {
      const profile = sketch('sk', TOP, { ...square(0, 20), h: [2, 2, 2] })
      const vols = sweptBodies(run(profile, ['@sk']))
      expect(vols.reduce((a, b) => a + b, 0)).toBeCloseTo((400 - 4 * PI) * pathLength, 3)
    })

    // Each sketch numbers its vertices from the start, so edges of two sketches
    // can carry the same vertex ids without touching.
    it('sweeps separate areas of several sketches whose vertex ids match', () => {
      const profiles = [
        sketch('k1', TOP, { a: [0, 0, 4, 0], b: [4, 0, 0, 4], c: [0, 4, 0, 0] }),
        sketch('k2', TOP, { a: [10, 0, 10, 4], b: [10, 4, 14, 0], c: [14, 0, 10, 0] }),
        sketch('k3', TOP, square(-4, -1)),
      ]
      const result = h.run({
        features: [...profiles, path, sweep('sw', ['@k1', '@k2', '@k3'])],
      })
      const vols = sweptBodies(result)
      expect(vols).toHaveLength(3)
      // Two triangles of area 8 and a 3 x 3 square, each along the 5 mm path.
      expect(vols.reduce((a, b) => a + b, 0)).toBeCloseTo((8 + 8 + 9) * pathLength, 3)
    })

    it('sweeps touching pieces as the one area they form', () => {
      for (const picks of [['@sk'], areaQueries(halves)]) {
        const g = gauge(run(halves, picks), 'sw')
        expect(g).toMatchObject({ faces: 3, valid: true })
        expect(g.volume).toBeCloseTo(180 * PI, 3)
      }
    })

    it('keeps the bore of a ring drawn in two pieces', () => {
      const split = sketch('sk', TOP, { ca: [0, 0, 10], cb: [0, 0, 6], l1: [-10, 0, -6, 0], l2: [6, 0, 10, 0] })
      const picks = areaQueries(split).filter((q) => q.includes('@sk/ca'))
      expect(picks).toHaveLength(2)
      const g = gauge(run(split, picks), 'sw')
      expect(g).toMatchObject({ faces: 4, valid: true })
      expect(g.volume).toBeCloseTo(320 * PI, 3)
    })
  })
})
