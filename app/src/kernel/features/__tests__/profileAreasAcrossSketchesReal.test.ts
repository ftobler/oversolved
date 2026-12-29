// @vitest-environment node
//
// Picked areas from several sketches: overlapping areas are refused by name
// rather than built as even/odd differences, picked curves keep even/odd, and
// hole loops from different sketches never cancel on reused vertex ids.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect } from 'vitest'
import type { BuildResponse } from '../../builder'
import { DisposeScope } from '../../occ/disposeScope'
import { volumeOf } from '../../occ/booleans'
import type { OccShape } from '../../occ/occTypes'
import { oc, solveBytes, extrudeTestHarness } from '../extrudeRealSupport'

type Dict = Record<string, unknown>

const TOP = '@builtin_plane_top'
const FRONT = '@builtin_plane_front'

function sketch(id: string, plane: string, curves: Record<string, number[]>): Dict {
  const ids = Object.keys(curves)
  return {
    id, kind: 'sketch', plane, initial: curves,
    entities: ids.map((e) => ({ id: e, kind: curves[e].length === 3 ? 'circle' : 'line' })),
    constraints: ids.map((e) => ({ id: 'f' + e, kind: 'fixed', target: { entity: e } })),
  }
}

function square(x0: number, x1: number, p = 's'): Record<string, number[]> {
  return {
    [p + '1']: [x0, x0, x1, x0],
    [p + '2']: [x1, x0, x1, x1],
    [p + '3']: [x1, x1, x0, x1],
    [p + '4']: [x0, x1, x0, x0],
  }
}

function rect(x0: number, y0: number, x1: number, y1: number, p = 'r'): Record<string, number[]> {
  return {
    [p + '1']: [x0, y0, x1, y0],
    [p + '2']: [x1, y0, x1, y1],
    [p + '3']: [x1, y1, x0, y1],
    [p + '4']: [x0, y1, x0, y0],
  }
}

function triangle(p: string, pts: number[][]): Record<string, number[]> {
  const out: Record<string, number[]> = {}
  for (let i = 0; i < 3; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % 3]
    out[p + i] = [a[0], a[1], b[0], b[1]]
  }
  return out
}

function extrude(id: string, picks: string[]): Dict {
  return {
    id, kind: 'extrude',
    extrude: { sketch: picks, distance: 1, direction: 'normal', operation: 'new' },
  }
}

function sweep(id: string, picks: string[]): Dict {
  return { id, kind: 'sweep', sweep: { sketch: picks, path: '$skp', operation: 'new' } }
}

describe.skipIf(!oc || !solveBytes)('profile areas across sketches (real OCC + Rust solver)', { timeout: 60_000 }, () => {
  const h = extrudeTestHarness()
  const path = sketch('skp', FRONT, { p: [0, 0, 0, 1] })

  function areaQueries(sk: Dict): string[] {
    const state = h.run({ features: [sk] })._build_state as unknown as {
      checkpoints: Record<string, { repo_snapshot: { elements: Record<string, { surfaces: { query: string }[] }> } }>
    }
    const id = String(sk.id)
    return state.checkpoints[id].repo_snapshot.elements['_topo_' + id].surfaces.map((s) => s.query)
  }

  function gauge(result: BuildResponse, featureId: string) {
    const res = h.res(result, featureId)
    expect(res.exception, String(res.exception)).toBeUndefined()
    expect(res.status).toBe('ok')
    const store = result._build_state!.checkpoints[featureId].body_store_snapshot
    const scope = new DisposeScope()
    try {
      const volumes = Object.keys(store)
        .filter((id) => id.startsWith('body_' + featureId))
        .map((id) => volumeOf(oc!, scope, h.table.get<OccShape>(store[id].shape!)))
      return {
        volume: volumes.reduce((a, b) => a + b, 0),
        bodies: volumes.length,
        valid: scope.track(new oc!.BRepCheck_Analyzer(
          h.table.get<OccShape>(store['body_' + featureId].shape!), true, false, false,
        )).IsValid_2(),
      }
    } finally {
      scope.dispose()
    }
  }

  function refused(result: BuildResponse, featureId: string): string {
    const res = h.res(result, featureId)
    expect(res.status).toBe('exception')
    const message = String(res.exception)
    expect(message).toMatch(/overlap/)
    return message
  }

  // Each case builds two sketches on one plane and the picks that overlap.
  it.each<[string, () => { profiles: Dict[]; picks: string[] }]>([
    ['disc r10 and a disc r3 inside it from another sketch', () => {
      const a = sketch('s1', TOP, { a: [0, 0, 10] })
      const b = sketch('s2', TOP, { b: [0, 0, 3] })
      return { profiles: [a, b], picks: [areaQueries(a)[0], areaQueries(b)[0]] }
    }],
    ['two discs r10 and r7, centres 8 apart', () => {
      const a = sketch('s1', TOP, { a: [0, 0, 10] })
      const b = sketch('s2', TOP, { b: [8, 0, 7] })
      return { profiles: [a, b], picks: [areaQueries(a)[0], areaQueries(b)[0]] }
    }],
    ['two equal discs r10, centres 8 apart', () => {
      const a = sketch('s1', TOP, { a: [0, 0, 10] })
      const b = sketch('s2', TOP, { b: [8, 0, 10] })
      return { profiles: [a, b], picks: [areaQueries(a)[0], areaQueries(b)[0]] }
    }],
    ['square 20 with a corner circle and the corner disc from a second sketch', () => {
      const a = sketch('s1', TOP, { ...square(0, 20), h: [2, 2, 2] })
      const b = sketch('s2', TOP, { ...square(0, 20), h: [2, 2, 2] })
      const disc = areaQueries(b).find((q) => !q.includes('@s2/s1'))!
      return { profiles: [a, b], picks: ['@s1', disc] }
    }],
    ['two 10 x 10 squares overlapping by a 0.1 sliver', () => {
      const a = sketch('s1', TOP, square(0, 10, 'a'))
      const b = sketch('s2', TOP, square(9.9, 19.9, 'b'))
      return { profiles: [a, b], picks: [areaQueries(a)[0], areaQueries(b)[0]] }
    }],
  ])('refuses %s on extrude and sweep in either pick order', (_name, build) => {
    const { profiles, picks } = build()
    for (const order of [picks, [...picks].reverse()]) {
      refused(h.run({ features: [...profiles, extrude('ex', order)] }), 'ex')
      refused(h.run({ features: [...profiles, path, sweep('sw', order)] }), 'sw')
    }
  })

  it('refuses a conic and a line overlap by a sliver', () => {
    const disc = sketch('s1', TOP, { c: [0, 0, 10] })
    const square = sketch('s2', TOP, rect(9.95, -2, 20, 2))
    const discArea = areaQueries(disc)[0]
    const squareArea = areaQueries(square)[0]
    for (const picks of [[discArea, squareArea], [squareArea, discArea]]) {
      refused(h.run({ features: [disc, square, extrude('ex', picks)] }), 'ex')
      refused(h.run({ features: [disc, square, path, sweep('sw', picks)] }), 'sw')
    }
  })

  it('allows a picked curve in the empty bore of a ring area from another sketch', () => {
    const ring = sketch('s2', TOP, { a: [0, 0, 10], b: [0, 0, 6] })
    const disc = sketch('s1', TOP, { c: [3, 0, 2] })
    const ringArea = areaQueries(ring).find((q) => q.includes('@s2/a'))!
    const picks = [ringArea, 'entity:s1:c']
    const g = gauge(h.run({ features: [ring, disc, extrude('ex', picks)] }), 'ex')
    expect(g.bodies).toBe(2)
    expect(g.volume).toBeCloseTo((64 + 4) * Math.PI, 3)
    const swept = gauge(h.run({ features: [ring, disc, path, sweep('sw', picks)] }), 'sw')
    expect(swept.bodies).toBe(2)
    expect(swept.volume).toBeCloseTo((64 + 4) * Math.PI, 3)
  })

  it('refuses the corner disc area beside the first sketch corner areas', () => {
    const a = sketch('s1', TOP, { ...square(0, 20), h: [2, 2, 2] })
    const b = sketch('s2', TOP, { ...square(0, 20), h: [2, 2, 2] })
    const areasA = areaQueries(a)
    const discA = areasA.find((q) => !q.includes('@s1/s1'))!
    const discB = areaQueries(b).find((q) => !q.includes('@s2/s1'))!
    const others = areasA.filter((q) => q !== discA)
    expect(others).toHaveLength(2)
    refused(h.run({ features: [a, b, extrude('ex', [...others, discB])] }), 'ex')
  })

  // The disc curve and the ring used to swap between 109 pi and 100 pi in the
  // two pick orders; both orders now refuse, and the chord elsewhere does too.
  it('refuses the chord-cut disc curve plus an off-centre ring consistently', () => {
    for (const y of [0, 5]) {
      const chord = Math.sqrt(100 - y * y)
      const disc = sketch('s1', TOP, { ca: [0, 0, 10], ln: [-chord, y, chord, y] })
      const ring = sketch('s2', TOP, { c: [0, 0, 10], d: [2, 0, 3] })
      const ringArea = areaQueries(ring).find((q) => q.includes('@s2/c'))!
      const orders = [
        ['entity:s1:ca', ringArea],
        [ringArea, 'entity:s1:ca'],
      ]
      for (const picks of orders) {
        const ex = refused(h.run({ features: [disc, ring, extrude('ex', picks)] }), 'ex')
        const sw = refused(h.run({ features: [disc, ring, path, sweep('sw', picks)] }), 'sw')
        expect(ex).toBe(sw)
      }
    }
  })

  // The two triangles used to cancel because classifyLoops matched their hole
  // edges by vertex id only, and each sketch numbers its vertices from _v0.
  it('cuts all three holes of a 40 x 40 plate from three sketches', () => {
    // A 40 x 40 plate with a margin round the three hole sketches.
    const plate = sketch('s1', TOP, { ...square(-5, 35, 'p') })
    const t1 = sketch('s2', TOP, triangle('a', [[0, 0], [4, 0], [0, 4]]))
    const t2 = sketch('s3', TOP, triangle('b', [[10, 0], [10, 4], [14, 0]]))
    const sq = sketch('s4', TOP, square(20, 23, 'c'))
    const picks = ['@s1', '@s2', '@s3', '@s4']
    const expected = 1600 - 8 - 8 - 9
    const g = gauge(h.run({ features: [plate, t1, t2, sq, extrude('ex', picks)] }), 'ex')
    expect(g.volume).toBeCloseTo(expected, 3)
    expect(g.valid).toBe(true)
    const swept = gauge(h.run({ features: [plate, t1, t2, sq, path, sweep('sw', picks)] }), 'sw')
    expect(swept.volume).toBeCloseTo(expected, 3)
    expect(swept.valid).toBe(true)
  })
})
