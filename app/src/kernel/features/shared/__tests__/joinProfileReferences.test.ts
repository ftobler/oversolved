// The join of several profile references into one loop list, without OCC: which
// loops of a set of picked areas survive, and what `classifyLoops` then fills.

import { describe, it, expect } from 'vitest'
import { joinProfileReferences as joinReferences } from '../profileLoops'
import { classifyLoops, loopSignedArea, type LoopEdge } from '../../../profileLoops'

function arc(id: string, r: number, a0: number, a1: number, ccw = true): LoopEdge {
  const at = (deg: number): number[] => [r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180)]
  return {
    kind: 'arc', id, center: [0, 0], radius: r,
    angle_start_deg: a0, angle_end_deg: a1, ccw, start: at(a0), end: at(a1),
  }
}

function polygon(id: string, points: number[][]): LoopEdge[] {
  return points.map((p, i) => ({ kind: 'line', id: id + i, start: p, end: points[(i + 1) % points.length] }))
}

const square = (id: string, h: number): LoopEdge[] => polygon(id, [[-h, -h], [h, -h], [h, h], [-h, h]])

/** The same boundary walked the other way, from another corner. */
function reversed(loop: LoopEdge[]): LoopEdge[] {
  const out = [...loop].reverse().map((e): LoopEdge => ({
    ...e,
    start: e.end,
    end: e.start,
    ...(e.kind === 'arc'
      ? { angle_start_deg: e.angle_end_deg, angle_end_deg: e.angle_start_deg, ccw: !e.ccw }
      : {}),
  }))
  return [...out.slice(1), out[0]]
}

const r10 = [arc('a', 10, 0, 360)]
const r6 = [arc('b', 6, 0, 360)]
const r3 = [arc('c', 3, 0, 360)]

type Loops = LoopEdge[][]

/** Join references that all name one sketch. */
const joinProfileReferences = (references: Loops[]): Loops =>
  joinReferences(references.map((loops) => ({ sketchId: 'sk', loops })))

/** The entity ids of each surviving loop. */
const ids = (loops: LoopEdge[][]): string[] => loops.map((l) => l.map((e) => String(e.id)).join('+'))

const filledArea = (loops: LoopEdge[][]): number =>
  classifyLoops(loops).reduce((sum, [outer, holes]) =>
    sum + Math.abs(loopSignedArea(outer, 64)) - holes.reduce((h, l) => h + Math.abs(loopSignedArea(l, 64)), 0), 0)

describe('joinProfileReferences', () => {
  it('hands one reference on untouched', () => {
    const loops = [r10, r3]
    const out = joinProfileReferences([loops])
    expect(out).toEqual(loops)
    expect(out[0]).toBe(r10)
    expect(joinProfileReferences([])).toEqual([])
  })

  it('drops the border between a ring and the disc inside it, in either order', () => {
    expect(ids(joinProfileReferences([[r6, r3], [r3]]))).toEqual(['b'])
    expect(ids(joinProfileReferences([[r3], [r6, r3]]))).toEqual(['b'])
  })

  it('drops every inner border of three nested areas', () => {
    expect(ids(joinProfileReferences([[r10, r6], [r6, r3], [r3]]))).toEqual(['a'])
  })

  it('keeps the hole two neighbouring rings leave open', () => {
    expect(ids(joinProfileReferences([[r10, r6], [r6, r3]]))).toEqual(['a', 'c'])
  })

  it('keeps one copy of a loop with the same role twice', () => {
    expect(ids(joinProfileReferences([[r3], [r3]]))).toEqual(['c'])
    expect(ids(joinProfileReferences([[r6, r3], [r6, r3]]))).toEqual(['b', 'c'])
  })

  it('leaves two picked curves to the even/odd rule', () => {
    expect(ids(joinProfileReferences([[r10], [r6]]))).toEqual(['a', 'b'])
  })

  it('knows a border traced in the opposite direction', () => {
    const inner = square('s', 3)
    const halves = [arc('c', 3, 0, 180), arc('c', 3, 180, 360)]
    expect(ids(joinProfileReferences([[r10, reversed(inner)], [inner]]))).toEqual(['a'])
    expect(ids(joinProfileReferences([[r10, reversed(halves)], [r3]]))).toEqual(['a'])
    // Two different arcs over one chord are not one border.
    const lens = (ccw: boolean): LoopEdge[] => [
      arc('c', 3, 0, 90, ccw), { kind: 'line', id: 'k', start: [0, 3], end: [3, 0] },
    ]
    expect(joinProfileReferences([[r10, lens(true)], [lens(false)]])).toHaveLength(3)
  })

  it('knows a border whose joints the two areas merged differently', () => {
    // Each reference snaps its joints to its own areas' vertices, so the copies
    // can sit a solver residual apart, up to TOL_TOPOLOGY_MERGE.
    const nudged = polygon('s', [[-3, -3], [3 + 4e-6, -3], [3, 3], [-3, 3 - 4e-6]])
    expect(ids(joinProfileReferences([[r10, square('s', 3)], [nudged]]))).toEqual(['a'])
    expect(joinProfileReferences([[r10, square('s', 3)], [square('s', 3.001)]])).toHaveLength(3)
  })

  it('tells two splines over the same ends apart', () => {
    const under = (y: number): LoopEdge[] => [
      { kind: 'spline', id: 'sp', start: [-2, 0], c1: [-1, y], c2: [1, y], end: [2, 0] },
      { kind: 'line', id: 'l', start: [2, 0], end: [-2, 0] },
    ]
    expect(joinProfileReferences([[r10, under(2)], [under(3)]])).toHaveLength(3)
    expect(ids(joinProfileReferences([[r10, under(2)], [under(2)]]))).toEqual(['a'])
  })

  it('leaves a loop one area repeats in its own data for the face builder to refuse', () => {
    expect(ids(joinProfileReferences([[r10, r3, r3], [r6, r3]]))).toEqual(['a', 'c', 'c', 'b'])
  })

  // A circle in a square's corner touches two sides, so the three areas are
  // neighbours and no loop is a hole of another. `classifyLoops` reads such a
  // disc as the hole its neighbours leave; a disc that was picked is material.
  it('fills a disc that was picked together with every area around it', () => {
    const at = (deg: number): number[] => [2 + 2 * Math.cos((deg * Math.PI) / 180), 2 + 2 * Math.sin((deg * Math.PI) / 180)]
    const piece = (a0: number, a1: number, ccw: boolean): LoopEdge => ({
      kind: 'arc', id: 'h', center: [2, 2], radius: 2, angle_start_deg: a0, angle_end_deg: a1, ccw,
      start: at(a0), end: at(a1), start_vertex: `v${a0}`, end_vertex: `v${a1}`,
    })
    const line = (id: string, start: number[], end: number[], v0: string, v1: string): LoopEdge =>
      ({ kind: 'line', id, start, end, start_vertex: v0, end_vertex: v1 })
    const pocket = [line('s1', [0, 0], [2, 0], 'o', 'v270'), piece(270, 180, false), line('s4', [0, 2], [0, 0], 'v180', 'o')]
    const rest = [
      line('s1', [2, 0], [20, 0], 'v270', 'p'), line('s2', [20, 0], [20, 20], 'p', 'q'),
      line('s3', [20, 20], [0, 20], 'q', 'r'), line('s4', [0, 20], [0, 2], 'r', 'v180'), piece(180, 270, false),
    ]
    const disc = [piece(180, 270, true), piece(270, 180, true)]
    // One digit: the 64-sample polygons under-read the arcs by about 0.01.
    expect(filledArea(joinProfileReferences([[pocket, rest, disc]]))).toBeCloseTo(400 - 4 * Math.PI, 1)
    expect(filledArea(joinProfileReferences([[pocket], [rest], [disc]]))).toBeCloseTo(400, 1)
    expect(filledArea(joinProfileReferences([[pocket, rest, disc], [disc]]))).toBeCloseTo(400, 1)
  })

  // Areas of one sketch never overlap, so a dropped border always leaves their
  // union. Two sketches can overlap, and then it would not.
  describe('across sketches', () => {
    const disc = { sketchId: 's1', loops: [r10] }

    it('joins no loop of one sketch with a loop of another', () => {
      const ring = { sketchId: 's2', loops: [r10, r3] }
      const out = joinReferences([disc, ring])
      expect(out).toEqual([r10, r10, r3])
      expect(out[0]).toBe(r10)
      expect(ids(joinReferences([{ sketchId: 's1', loops: [r6, r3] }, { sketchId: 's2', loops: [r3] }]))).toEqual(['b', 'c', 'c'])
    })

    it('still joins the areas of one sketch beside a separate area of another', () => {
      const far = polygon('f', [[30, 0], [32, 0], [32, 2], [30, 2]])
      expect(ids(joinReferences([
        { sketchId: 's1', loops: [r6, r3] }, { sketchId: 's2', loops: [far] }, { sketchId: 's1', loops: [r3] },
      ]))).toEqual(['b', 'f0+f1+f2+f3'])
    })

    it('leaves every loop as it came when one sketch lies inside the other', () => {
      // Joined, r6 alone would read as a clean hole of the other sketch's disc.
      expect(ids(joinReferences([
        { sketchId: 's2', loops: [r6, r3] }, { sketchId: 's2', loops: [r3] }, disc,
      ]))).toEqual(['b', 'c', 'c', 'a'])
    })
  })

  describe('picked areas across sketches', () => {
    const area = (sketchId: string, loops: Loops, kind: 'area' | 'curve' | 'sketch' = 'area') =>
      ({ sketchId, loops, kind })
    const rectLoop = (id: string, x0: number, y0: number, x1: number, y1: number): LoopEdge[] =>
      polygon(id, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]])
    const circleAt = (id: string, cx: number, cy: number, radius: number): LoopEdge[] => [{
      kind: 'arc', id, center: [cx, cy], radius,
      angle_start_deg: 0, angle_end_deg: 360, ccw: true,
      start: [cx + radius, cy], end: [cx + radius, cy],
    }]
    const ellipseAt = (id: string, cx: number, cy: number, a: number, b: number): LoopEdge[] => [{
      kind: 'ellipse', id, center: [cx, cy], a, b, theta: 0,
    }]

    it('refuses overlapping filled areas from two sketches in either order', () => {
      const nested = [area('s1', [r10]), area('s2', [r3])]
      expect(() => joinReferences(nested)).toThrow(/overlap/)
      expect(() => joinReferences([...nested].reverse())).toThrow(/overlap/)
      expect(() => joinReferences([area('s1', [r10]), area('s2', [r10])])).toThrow(/overlap/)
    })

    it('refuses a small sliver overlap between two squares', () => {
      expect(() => joinReferences([
        area('s1', [rectLoop('a', 0, 0, 10, 10)]),
        area('s2', [rectLoop('b', 9.9, 9.9, 19.9, 19.9)]),
      ])).toThrow(/overlap/)
    })

    it('refuses crossing areas whose vertices all lie outside each other', () => {
      expect(() => joinReferences([
        area('s1', [rectLoop('a', -2, -0.5, 2, 0.5)]),
        area('s2', [rectLoop('b', -0.5, -2, 0.5, 2)]),
      ])).toThrow(/overlap/)
    })

    it('refuses conic and arc overlaps across sketches', () => {
      expect(() => joinReferences([
        area('s1', [circleAt('a', 0, 0, 10)]),
        area('s2', [rectLoop('b', 9.9, -2, 20, 2)]),
      ])).toThrow(/overlap/)
      expect(() => joinReferences([
        area('s1', [circleAt('a', 0, 0, 10)]),
        area('s2', [circleAt('b', 19.5, 0, 10)]),
      ])).toThrow(/overlap/)
      expect(() => joinReferences([
        area('s1', [ellipseAt('a', 0, 0, 10, 5)]),
        area('s2', [rectLoop('b', 9.95, -0.5, 20, 0.5)]),
      ])).toThrow(/overlap/)
    })

    it('allows an area in the empty bore of another sketch area', () => {
      expect(ids(joinReferences([area('s2', [r10, r6]), area('s1', [r3])])))
        .toEqual(['a', 'b', 'c'])
    })

    it('refuses a picked curve overlapping an area from another sketch', () => {
      expect(() => joinReferences([
        area('s1', [r10], 'curve'), area('s2', [r10, r3]),
      ])).toThrow(/overlap/)
    })

    it('allows a picked curve in the empty bore of another sketch area', () => {
      const ring = area('s2', [r10, r6])
      const curve = area('s1', [r3], 'curve')
      expect(ids(joinReferences([ring, curve]))).toEqual(['a', 'b', 'c'])
      const far = area('s3', [rectLoop('f', 50, 50, 60, 60)])
      expect(ids(joinReferences([ring, curve, far])))
        .toEqual(['a', 'b', 'c', 'f0+f1+f2+f3'])
    })

    it('keeps whole sketches on even/odd even beside an unrelated picked area', () => {
      const wholeA = area('s1', [rectLoop('a', 0, 0, 10, 10)], 'sketch')
      const wholeB = area('s2', [rectLoop('b', 9.9, 9.9, 19.9, 19.9)], 'sketch')
      const far = area('s3', [rectLoop('f', 50, 50, 60, 60)])
      expect(() => joinReferences([wholeA, wholeB])).not.toThrow()
      const withArea = joinReferences([wholeA, wholeB, far])
      expect(ids(withArea).slice(0, 2)).toEqual(ids(joinReferences([wholeA, wholeB])))
    })

    it('still refuses a picked area overlapping a whole sketch from another sketch', () => {
      expect(() => joinReferences([
        area('s1', [rectLoop('a', 0, 0, 10, 10)], 'sketch'),
        area('s2', [rectLoop('b', 9.9, 9.9, 19.9, 19.9)]),
      ])).toThrow(/overlap/)
    })

    it('keeps picked curves and whole sketches on the even/odd rule', () => {
      expect(ids(joinReferences([
        area('s1', [r10], 'curve'), area('s2', [r6], 'curve'),
      ]))).toEqual(['a', 'b'])
      expect(ids(joinReferences([
        area('s1', [r10], 'sketch'), area('s2', [r6], 'sketch'),
      ]))).toEqual(['a', 'b'])
    })
  })
})
