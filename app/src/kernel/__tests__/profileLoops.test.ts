// Always-on unit tests for the pure loop-classification helpers behind the
// extrude leaf: loopSignedArea, pointInLoop, classifyLoops. No OCC.

import { describe, it, expect } from 'vitest'
import { interpolateFitSpline } from '@/utils/geometry/fitSpline'
import { loopSignedArea, pointInLoop, classifyLoops, subdivideLoops, loopCentroid, loopContainment, loopInteriorPoint, dissolveAdjacentLoops, arcSamplePoints, ellipseArcSamplePoints, loopPts, loopGeometryKey, syncFitSplineEnds, fuseCollinearRuns, profileClusters, CENTROID_ARC_SAMPLES, type LoopEdge } from '../profileLoops'
import { CENTROID_ARC_SAMPLES as WASM_CENTROID_ARC_SAMPLES } from '@/wasm-kernel/profileLoops'
import { extractProfileLoops } from '../features/shared/profileLoops'
import { JOINT_SNAP_TOL } from '../solverConstants'
import { cShape } from './profileLoopsFixtures'

const square = (s: number): LoopEdge[] => [
  { kind: 'line', start: [0, 0], end: [s, 0] },
  { kind: 'line', start: [s, 0], end: [s, s] },
  { kind: 'line', start: [s, s], end: [0, s] },
  { kind: 'line', start: [0, s], end: [0, 0] },
]

// A small square centered at (cx, cy) with half-size h.
const box = (cx: number, cy: number, h: number): LoopEdge[] => [
  { kind: 'line', start: [cx - h, cy - h], end: [cx + h, cy - h] },
  { kind: 'line', start: [cx + h, cy - h], end: [cx + h, cy + h] },
  { kind: 'line', start: [cx + h, cy + h], end: [cx - h, cy + h] },
  { kind: 'line', start: [cx - h, cy + h], end: [cx - h, cy - h] },
]

const rect = (x0: number, y0: number, x1: number, y1: number): LoopEdge[] => [
  { kind: 'line', start: [x0, y0], end: [x1, y0] },
  { kind: 'line', start: [x1, y0], end: [x1, y1] },
  { kind: 'line', start: [x1, y1], end: [x0, y1] },
  { kind: 'line', start: [x0, y1], end: [x0, y0] },
]

function arcEdge(cx: number, cy: number, r: number, aStartDeg: number, aEndDeg: number, ccw = true): LoopEdge {
  const a0 = aStartDeg * Math.PI / 180
  const a1 = aEndDeg * Math.PI / 180
  return {
    kind: 'arc',
    center: [cx, cy],
    radius: r,
    angle_start_deg: aStartDeg,
    angle_end_deg: aEndDeg,
    ccw,
    start: [cx + r * Math.cos(a0), cy + r * Math.sin(a0)],
    end: [cx + r * Math.cos(a1), cy + r * Math.sin(a1)],
  }
}

describe('loopSignedArea', () => {
  it('is positive (CCW) and equals the area for a square', () => {
    // 10x10 CCW square: area should be +100
    expect(loopSignedArea(square(10))).toBeCloseTo(100, 9)
  })
  it('flips sign for a reversed (CW) loop', () => {
    expect(loopSignedArea([...square(10)].reverse().map((e) => ({
      kind: 'line',
      start: e.end,
      end: e.start,
    })))).toBeCloseTo(-100, 9)
  })
})

describe('pointInLoop', () => {
  it('detects interior and exterior points', () => {
    const s = square(10)
    expect(pointInLoop([5, 5], s)).toBe(true)
    expect(pointInLoop([15, 5], s)).toBe(false)
    expect(pointInLoop([-1, 5], s)).toBe(false)
  })
})

describe('classifyLoops', () => {
  it('returns a single outer with no holes', () => {
    const groups = classifyLoops([square(10)])
    expect(groups).toHaveLength(1)
    expect(groups[0][1]).toHaveLength(0)
  })

  it('nests a contained loop as a hole of the smallest enclosing outer', () => {
    const outer = square(20)
    const hole = box(10, 10, 2)
    const groups = classifyLoops([outer, hole])
    expect(groups).toHaveLength(1)
    const [o, holes] = groups[0]
    expect(o).toBe(outer)
    expect(holes).toEqual([hole])
  })

  it('keeps disjoint loops as independent outers', () => {
    const a = box(5, 5, 2)
    const b = box(50, 50, 2)
    const groups = classifyLoops([a, b])
    expect(groups).toHaveLength(2)
    expect(groups.every(([, holes]) => holes.length === 0)).toBe(true)
  })
})

// ─── extractProfileLoops ───

function surfaceFromEdges(edges: [number[], number[]][]): Record<string, unknown> {
  return { boundary: edges.map(([s, e]) => ({ start: [...s], end: [...e] })) }
}

function loopPoints(loop: Record<string, unknown>[]): number[][] {
  return loop.map((e) => e.start as number[])
}

function shoelaceArea(loop: Record<string, unknown>[]): number {
  const pts = loopPoints(loop)
  const n = pts.length
  let area = 0
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    area += pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1]
  }
  return Math.abs(area) / 2
}

describe('extractProfileLoops', () => {
  it('ordered square produces one loop', () => {
    const edges: [number[], number[]][] = [
      [[0, 0], [1, 0]],
      [[1, 0], [1, 1]],
      [[1, 1], [0, 1]],
      [[0, 1], [0, 0]],
    ]
    const loops = extractProfileLoops([surfaceFromEdges(edges)])
    expect(loops).toHaveLength(1)
    expect(loops[0]).toHaveLength(4)
    const pts = new Set(loops[0].map((e) => JSON.stringify(e.start)))
    expect(pts.has(JSON.stringify([0, 0]))).toBe(true)
    expect(pts.has(JSON.stringify([1, 0]))).toBe(true)
    expect(pts.has(JSON.stringify([1, 1]))).toBe(true)
    expect(pts.has(JSON.stringify([0, 1]))).toBe(true)
  })

  it('unordered square still produces loop', () => {
    const edges: [number[], number[]][] = [
      [[1, 1], [0, 1]],
      [[0, 0], [1, 0]],
      [[0, 1], [0, 0]],
      [[1, 0], [1, 1]],
    ]
    const loops = extractProfileLoops([surfaceFromEdges(edges)])
    expect(loops).toHaveLength(1)
    expect(loops[0]).toHaveLength(4)
  })

  it('triangle produces three point loop', () => {
    const edges: [number[], number[]][] = [
      [[0, 0], [2, 0]],
      [[2, 0], [1, 2]],
      [[1, 2], [0, 0]],
    ]
    const loops = extractProfileLoops([surfaceFromEdges(edges)])
    expect(loops).toHaveLength(1)
    expect(loops[0]).toHaveLength(3)
  })

  it('pentagon produces five point loop', () => {
    const pts = Array.from({ length: 5 }, (_, i) => [
      Math.cos((2 * Math.PI * i) / 5),
      Math.sin((2 * Math.PI * i) / 5),
    ])
    const edges: [number[], number[]][] = pts.map((p, i) => [p, pts[(i + 1) % 5]])
    const loops = extractProfileLoops([surfaceFromEdges(edges)])
    expect(loops).toHaveLength(1)
    expect(loops[0]).toHaveLength(5)
  })

  it('broken loop falls back, does not crash', () => {
    const edges: [number[], number[]][] = [
      [[0, 0], [1, 0]],
      [[1, 0], [1, 1]],
      [[1, 1], [0, 1]],
    ]
    const loops = extractProfileLoops([surfaceFromEdges(edges)])
    expect(Array.isArray(loops)).toBe(true)
  })

  it('empty surface returns empty', () => {
    const loops = extractProfileLoops([{ boundary: [] }])
    expect(Array.isArray(loops)).toBe(true)
  })

  it('no surfaces returns empty', () => {
    const loops = extractProfileLoops([])
    expect(loops).toEqual([])
  })

  it('two surfaces outer and hole', () => {
    const outer: [number[], number[]][] = [
      [[0, 0], [4, 0]],
      [[4, 0], [4, 4]],
      [[4, 4], [0, 4]],
      [[0, 4], [0, 0]],
    ]
    const hole: [number[], number[]][] = [
      [[1, 1], [3, 1]],
      [[3, 1], [3, 3]],
      [[3, 3], [1, 3]],
      [[1, 3], [1, 1]],
    ]
    const loops = extractProfileLoops([surfaceFromEdges(outer), surfaceFromEdges(hole)])
    expect(loops).toHaveLength(2)
    const areas = loops.map(shoelaceArea)
    expect(Math.max(...areas)).toBeCloseTo(16.0, 0)
    expect(Math.min(...areas)).toBeCloseTo(4.0, 0)
  })

  it('near-touching within tolerance chains', () => {
    const eps = 1e-7
    const edges: [number[], number[]][] = [
      [[0, 0], [1, 0]],
      [[1 + eps, 0], [1, 1]],
      [[1, 1], [0, 1]],
      [[0, 1], [0, 0]],
    ]
    const loops = extractProfileLoops([surfaceFromEdges(edges)])
    expect(loops).toHaveLength(1)
    expect(loops[0]).toHaveLength(4)
  })

  it('gap outside tolerance falls back', () => {
    const edges: [number[], number[]][] = [
      [[0, 0], [1, 0]],
      [[1.1, 0], [1, 1]],
      [[1, 1], [0, 1]],
      [[0, 1], [0, 0]],
    ]
    const loops = extractProfileLoops([surfaceFromEdges(edges)])
    expect(Array.isArray(loops)).toBe(true)
  })

  it('reverses a fit_spline with its poles and knots when it attaches backwards', () => {
    // The authored chain runs 10 -> 5; the chain reaches it from 5, so the
    // reversed edge must traverse 5 -> 10. Swapping start/end alone would leave
    // start paired with the LAST pole and the dump would then measure the joint
    // against a terminal it does not build.
    const curve = interpolateFitSpline([[5, 0], [8, 2], [10, 0]])
    const forward = curve.poles()
    const backward: LoopEdge = {
      kind: 'fit_spline',
      start: [...forward[forward.length - 1]],
      end: [...forward[0]],
      poles: [...forward].reverse().map((p) => [...p]),
      knots: [...curve.knots],
    }
    const surface = {
      boundary: [
        { kind: 'line', start: [0, 0], end: [5, 0] },
        backward,
        { kind: 'line', start: [10, 0], end: [0, 0] },
      ],
    }
    const loops = extractProfileLoops([surface])
    expect(loops).toHaveLength(1)
    const fs = loops[0].find((e) => e.kind === 'fit_spline') as LoopEdge
    const poles = fs.poles as number[][]
    expect(fs.start).toEqual(poles[0])
    expect(fs.end).toEqual(poles[poles.length - 1])
    expect(fs.start).toEqual([5, 0])
    expect(fs.end).toEqual([10, 0])
    const knots = fs.knots as number[]
    for (let i = 1; i < knots.length; i++) expect(knots[i]).toBeGreaterThan(knots[i - 1])
    expect(knots[0]).toBeCloseTo(0, 12)
  })
})

describe('subdivideLoops', () => {
  it('returns empty/single trivially', () => {
    expect(subdivideLoops([])).toEqual([])
    const one = subdivideLoops([square(10)])
    expect(one).toHaveLength(1)
    expect(one[0][1]).toHaveLength(0)
  })

  it('keeps the nested loop as a hole AND its own filled face', () => {
    // The even/odd classifyLoops drops the inner disk; subdivideLoops keeps it.
    const outer = square(20)
    const hole = box(10, 10, 2)
    const groups = subdivideLoops([outer, hole])
    expect(groups).toHaveLength(2)
    const ring = groups.find((g) => g[0] === outer)!
    const disk = groups.find((g) => g[0] === hole)!
    expect(ring[1]).toEqual([hole])  // outer carries the inner as a hole
    expect(disk[1]).toHaveLength(0)  // inner is also its own face
  })

  it('every level of a triple nest is its own face', () => {
    const a = box(0, 0, 10)
    const b = box(0, 0, 6)
    const c = box(0, 0, 2)
    const groups = subdivideLoops([a, b, c])
    expect(groups).toHaveLength(3)
    expect(groups.find((g) => g[0] === a)![1]).toEqual([b])  // a's hole is b
    expect(groups.find((g) => g[0] === b)![1]).toEqual([c])  // b's hole is c
    expect(groups.find((g) => g[0] === c)![1]).toEqual([])  // c is a solid disk
  })

  it('keeps disjoint loops as independent holeless faces', () => {
    const a = box(5, 5, 2)
    const b = box(50, 50, 2)
    const groups = subdivideLoops([a, b])
    expect(groups).toHaveLength(2)
    expect(groups.every(([, holes]) => holes.length === 0)).toBe(true)
  })
})

describe('loopInteriorPoint', () => {
  it('returns the centroid when the centroid verifies inside a rectangle', () => {
    const r = rect(0, 0, 4, 2)
    const centroid = loopCentroid(r)
    expect(loopInteriorPoint(r)).toEqual(centroid)
    expect(loopInteriorPoint(r, CENTROID_ARC_SAMPLES)).toEqual(centroid)
  })

  it('returns a verified interior point for a concave C loop', () => {
    const c = cShape(10, 10, 2, 2)
    expect(pointInLoop(loopCentroid(c), c, CENTROID_ARC_SAMPLES)).toBe(false)
    const probe = loopInteriorPoint(c, CENTROID_ARC_SAMPLES)
    expect(probe).not.toBeNull()
    expect(pointInLoop(probe as number[], c, CENTROID_ARC_SAMPLES)).toBe(true)
  })

  it('returns null for empty and collinear loops', () => {
    expect(loopInteriorPoint([])).toBeNull()
    const collinear: LoopEdge[] = [
      { kind: 'line', start: [0, 0], end: [1, 0] },
      { kind: 'line', start: [1, 0], end: [2, 0] },
      { kind: 'line', start: [2, 0], end: [0, 0] },
    ]
    expect(loopInteriorPoint(collinear)).toBeNull()
  })

  it('pins the wasm facade sample count to the kernel and Rust 64', () => {
    expect(WASM_CENTROID_ARC_SAMPLES).toBe(64)
    expect(WASM_CENTROID_ARC_SAMPLES).toBe(CENTROID_ARC_SAMPLES)
  })
})

describe('loopContainment with concave containers', () => {
  // A C (the shape of "⊂"): back bar at x in [0, back], arms reaching to x = w,
  // arm thickness t. Its area centroid can sit in the mouth, outside the loop.
  const poly = (p: number[][]): LoopEdge[] =>
    p.map((q, i) => ({ kind: 'line', start: q, end: p[(i + 1) % p.length] }))
  const circleLoop = (cx: number, cy: number, r: number): LoopEdge[] => [
    arcEdge(cx, cy, r, 0, 180),
    arcEdge(cx, cy, r, 180, 360),
  ]

  it('the C centroid itself sits in the mouth, outside the loop', () => {
    // The shape of the failure: the centroid probe answers containment wrong
    // for a concave loop.
    const c = cShape(10, 10, 2, 2)
    expect(pointInLoop(loopCentroid(c), c)).toBe(false)
  })

  it('nests a C inside a C when the inner centroid sits in its own mouth', () => {
    // The small C's material is inside the big C, but its centroid falls in
    // the small C's own mouth, which the big C's mouth also covers, so the
    // centroid-only test dropped the hole. Same fixture as the Rust kernel.
    const big = cShape(10, 11, 4, 2)
    const small = cShape(10, 10, 2, 2)
    const { container } = loopContainment([big, small])
    expect(container).toEqual([-1, 0])
    const groups = subdivideLoops([big, small])
    expect(groups[0][1]).toEqual([small])
    expect(groups[1][1]).toEqual([])
  })

  it('nests a U inside a U the same way', () => {
    const outerU = poly([
      [0, 0], [0, 12], [10, 12], [10, 0], [8, 0], [8, 10], [2, 10], [2, 0],
    ])
    const innerU = poly([
      [1, 1], [1, 11], [9, 11], [9, 1], [8.5, 1], [8.5, 10.5], [1.5, 10.5], [1.5, 1],
    ])
    const { container } = loopContainment([outerU, innerU])
    expect(container).toEqual([-1, 0])
  })

  it('keeps a circle in the notch of a C independent', () => {
    // The C's centroid is in its mouth, where the circle sits, but the circle
    // is genuinely outside the C: no containment may be invented for it.
    const big = cShape(10, 11, 4, 2)
    const small = cShape(10, 10, 2, 2)
    const disc = circleLoop(6, 5, 1)
    expect(loopContainment([big, small, disc]).container).toEqual([-1, 0, -1])
    const groups = subdivideLoops([big, small, disc])
    expect(groups[2][1]).toEqual([])
  })

  it('concentric loops still nest by area', () => {
    const outer = rect(0, 0, 10, 10)
    const inner = rect(3, 3, 7, 7)
    expect(loopContainment([outer, inner]).container).toEqual([-1, 0])
    // Two identical concentric loops do not nest: the rule is strictly larger.
    expect(loopContainment([rect(0, 0, 10, 10), rect(0, 0, 10, 10)]).container).toEqual([-1, -1])
  })
})

describe('classifyLoops additional', () => {
  it('returns empty array for empty input', () => {
    expect(classifyLoops([])).toEqual([])
  })

  it('returns independent outers for two identical loops', () => {
    const a = rect(0, 0, 2, 2)
    const b = rect(0, 0, 2, 2)
    const groups = classifyLoops([a, b])
    expect(groups).toHaveLength(2)
    expect(groups.every(([, holes]) => holes.length === 0)).toBe(true)
  })

  it('is order independent when hole is listed before outer', () => {
    const outer = rect(0, 0, 4, 4)
    const hole = rect(1, 1, 3, 3)
    // hole listed before outer
    const groups = classifyLoops([hole, outer])
    expect(groups).toHaveLength(1)
    const [o, holes] = groups[0]
    expect(o).toBe(outer)
    expect(holes[0]).toBe(hole)
  })

  it('handles outer with hole and a disjoint loop', () => {
    const big = rect(0, 0, 10, 10)
    const inner = rect(1, 1, 4, 4)
    const separate = rect(20, 20, 25, 25)
    const groups = classifyLoops([big, inner, separate])
    expect(groups).toHaveLength(2)
    const bigGroup = groups.find((g) => g[0] === big)!
    const sepGroup = groups.find((g) => g[0] === separate)!
    expect(bigGroup[1]).toHaveLength(1)
    expect(bigGroup[1][0]).toBe(inner)
    expect(sepGroup[1]).toEqual([])
  })

  it('treats shared-boundary loops as independent outers', () => {
    /** Two non-overlapping loops whose edge endpoints touch: both independent outers.
     *  Loop A: (0,0)-(1,0)-(1,1)-(0,1), Loop B: (1,0)-(2,0)-(2,1)-(1,1).
     *  They share the edge x=1, so start points of B lie on A's boundary. */
    const a = rect(0, 0, 1, 1)
    const b = rect(1, 0, 2, 1)
    const groups = classifyLoops([a, b])
    expect(groups).toHaveLength(2)
    expect(groups.every(([, holes]) => holes.length === 0)).toBe(true)
  })

  it('classifies hole whose start touches outer boundary correctly', () => {
    /** Hole whose start point lies on the outer loop's boundary is still classified
     *  correctly.  Outer: (0,0)-(4,0)-(4,4)-(0,4).
     *  Hole: (2,0)-(3,0)-(3,2)-(2,2) -- bottom edge of hole starts on outer's bottom edge. */
    const outer = rect(0, 0, 4, 4)
    const hole = rect(2, 0, 3, 2)
    const groups = classifyLoops([outer, hole])
    // hole centroid (2.5, 1.0) is strictly inside outer; must be a hole
    expect(groups).toHaveLength(1)
    const [o, holes] = groups[0]
    expect(o).toBe(outer)
    expect(holes).toHaveLength(1)
    expect(holes[0]).toBe(hole)
  })

  it('classifies concave outer (L-shape) with hole inside', () => {
    // Concave outer (L-shape) with a hole inside is classified correctly.
    const lShape: LoopEdge[] = [
      { kind: 'line', start: [0, 0], end: [4, 0] },
      { kind: 'line', start: [4, 0], end: [4, 2] },
      { kind: 'line', start: [4, 2], end: [2, 2] },
      { kind: 'line', start: [2, 2], end: [2, 4] },
      { kind: 'line', start: [2, 4], end: [0, 4] },
      { kind: 'line', start: [0, 4], end: [0, 0] },
    ]
    const hole = rect(0.5, 0.5, 1.5, 1.5)
    const groups = classifyLoops([lShape, hole])
    expect(groups).toHaveLength(1)
    const [o, holes] = groups[0]
    expect(o).toBe(lShape)
    expect(holes).toHaveLength(1)
    expect(holes[0]).toBe(hole)
  })

  it('classifies arc-containing outer loop with inner hole', () => {
    // Loop containing an arc (bulging outward) should still classify as outer.
    const arcLoop: LoopEdge[] = [
      { kind: 'line', start: [0, 0], end: [4, 0] },
      { kind: 'line', start: [4, 0], end: [4, 4] },
      arcEdge(2, 4, 2, 0, 180),
      { kind: 'line', start: [0, 4], end: [0, 0] },
    ]
    const inner = rect(1, 1, 3, 3)
    const groups = classifyLoops([arcLoop, inner])
    expect(groups).toHaveLength(1)
    const [o, holes] = groups[0]
    expect(o).toBe(arcLoop)
    expect(holes[0]).toBe(inner)
  })

  it('handles arc-only loop without start keys without crashing', () => {
    // classify_loops should work when the loop has no 'start' keys (OCC arcs).
    const arcOnly: LoopEdge[] = [
      { kind: 'arc', center: [0, 0], radius: 5.0, angle_start_deg: 0.0, angle_end_deg: 180.0, ccw: true },
    ]
    const groups = classifyLoops([arcOnly])
    expect(groups).toHaveLength(1)
  })

  it('classifies small-arc loop as outer, not a hole', () => {
    /** Loop containing a very small arc (< 5 degrees) is outer, not a hole.
     *  The arc midpoint can lie on the concave side of a tight-radius arc.
     *  Using the centroid as rep point must classify this loop as an outer boundary. */
    const r = 10.0
    const aStart = 0.0
    const aEnd = 3.0
    const arc = arcEdge(0.0, 0.0, r, aStart, aEnd)
    const arcStart = arc.start as number[]
    const arcEnd = arc.end as number[]
    const midAngle = 1.5 * Math.PI / 180
    const apex = [r * Math.cos(midAngle), r * Math.sin(midAngle) + 2.0]
    const loop: LoopEdge[] = [
      arc,
      { kind: 'line', start: arcEnd, end: apex },
      { kind: 'line', start: apex, end: arcStart },
    ]
    const groups = classifyLoops([loop])
    expect(groups).toHaveLength(1)
    expect(groups[0][1]).toEqual([])
  })

  it('classifies small-arc loop inside outer rect as a hole', () => {
    // Outer rect + inner small-arc loop: inner is classified as a hole.
    const outer = rect(-5, -5, 5, 5)
    const r = 0.5
    const arc = arcEdge(0.0, 0.0, r, 0.0, 3.0)
    const arcStart = arc.start as number[]
    const arcEnd = arc.end as number[]
    const midAngle = 1.5 * Math.PI / 180
    const apex = [r * Math.cos(midAngle), r * Math.sin(midAngle) + 0.1]
    const inner: LoopEdge[] = [
      arc,
      { kind: 'line', start: arcEnd, end: apex },
      { kind: 'line', start: apex, end: arcStart },
    ]
    const groups = classifyLoops([outer, inner])
    expect(groups).toHaveLength(1)
    const [o, holes] = groups[0]
    expect(o).toBe(outer)
    expect(holes).toHaveLength(1)
    expect(holes[0]).toBe(inner)
  })
})

describe('loopSignedArea additional', () => {
  it('computes larger area for loop with outward-bulging arc', () => {
    /** A CCW loop with a semicircle arc bulging outward should have larger area
     *  than the chord-only approximation would give. */
    const loop: LoopEdge[] = [
      { kind: 'line', start: [0, 0], end: [2, 0] },
      { kind: 'line', start: [2, 0], end: [2, 1] },
      arcEdge(1, 1, 1, 0, 180),
      { kind: 'line', start: [0, 1], end: [0, 0] },
    ]
    const area = loopSignedArea(loop)
    expect(area).toBeGreaterThan(2.5)
    expect(area).toBeGreaterThan(0)
  })

  it('does not crash on arc edge without start keys', () => {
    // OCC-sourced arc dicts without 'start'/'end' keys should not crash.
    const e: LoopEdge = { kind: 'arc', center: [0, 0], radius: 1.0, angle_start_deg: 0.0, angle_end_deg: 90.0, ccw: true }
    // Only 1 point (the midpoint) -- too few for a real area, returns 0
    expect(loopSignedArea([e])).toBe(0.0)
  })
})

describe('pointInLoop additional', () => {
  it('arc midpoint matters for point inside arc bulge', () => {
    /** A point that lies inside the arc bulge but outside the chord polygon
     *  should be correctly detected as inside when arc midpoints are sampled. */
    const loop: LoopEdge[] = [
      { kind: 'line', start: [0, 0], end: [2, 0] },
      { kind: 'line', start: [2, 0], end: [2, 1] },
      arcEdge(1, 1, 1, 0, 180),
      { kind: 'line', start: [0, 1], end: [0, 0] },
    ]
    expect(pointInLoop([1.0, 1.8], loop)).toBe(true)
    expect(pointInLoop([1.0, 3.0], loop)).toBe(false)
  })
})

describe('loopCentroid', () => {
  it('returns center of a 1x1 square at origin', () => {
    const loop = rect(0, 0, 1, 1)
    const [cx, cy] = loopCentroid(loop)
    expect(cx).toBeCloseTo(0.5, 9)
    expect(cy).toBeCloseTo(0.5, 9)
  })

  it('returns [0, 0] for empty loop', () => {
    expect(loopCentroid([])).toEqual([0.0, 0.0])
  })

  it('returns [0, 0] for loop with only one edge', () => {
    const loop: LoopEdge[] = [{ kind: 'line', start: [0, 0], end: [1, 0] }]
    expect(loopCentroid(loop)).toEqual([0.0, 0.0])
  })

  it('returns correct centroid for offset rectangle', () => {
    const loop = rect(2, 3, 6, 7)
    const [cx, cy] = loopCentroid(loop)
    expect(cx).toBeCloseTo(4.0, 9)
    expect(cy).toBeCloseTo(5.0, 9)
  })

  it('computes area centroid of L-shape, not vertex average', () => {
    // L-shape (6x6 square minus a 4x4 corner), CCW. Area centroid is (2.2, 2.2);
    // the average of the vertices is (2.667, 2.667), so the two disagree clearly.
    // Flatface centroid must be the area centroid, not the average of boundary endpoints.
    const lShape: LoopEdge[] = [
      { kind: 'line', start: [0, 0], end: [6, 0] },
      { kind: 'line', start: [6, 0], end: [6, 2] },
      { kind: 'line', start: [6, 2], end: [2, 2] },
      { kind: 'line', start: [2, 2], end: [2, 6] },
      { kind: 'line', start: [2, 6], end: [0, 6] },
      { kind: 'line', start: [0, 6], end: [0, 0] },
    ]
    const [cx, cy] = loopCentroid(lShape)
    expect(cx).toBeCloseTo(2.2, 7)
    expect(cy).toBeCloseTo(2.2, 7)
    // Must NOT be the old endpoint/vertex average (16/6 ≈ 2.667)
    expect(Math.abs(cx - 16 / 6)).toBeGreaterThan(0.1)
  })

  it('offsets half-disk centroid toward arc', () => {
    /** A half-disk's centroid is offset toward the arc by 4r/(3*pi), not at the
     *  diameter midpoint. This only resolves if arcs are sampled finely. */
    const r = 2.0
    const loop: LoopEdge[] = [
      { kind: 'line', start: [-r, 0], end: [r, 0] },
      { kind: 'arc', start: [r, 0], end: [-r, 0], center: [0, 0], radius: r, angle_start_deg: 0, angle_end_deg: 180, ccw: true },
    ]
    const [cx, cy] = loopCentroid(loop)
    const expectedCy = 4 * r / (3 * Math.PI)  // ~0.8488
    expect(cx).toBeCloseTo(0.0, 7)
    expect(cy).toBeCloseTo(expectedCy, 2)
    // The diameter midpoint (circle center) is y=0; the fix must move off it.
    expect(cy).toBeGreaterThan(0.5)
  })

  it('returns the first point for a degenerate (zero-area) collinear loop', () => {
    // Three collinear points have ~0 signed area, so the area-weighted centroid is
    // undefined; the helper falls back to the first vertex rather than dividing by 0.
    const loop: LoopEdge[] = [
      { kind: 'line', start: [5, 5] },
      { kind: 'line', start: [6, 5] },
      { kind: 'line', start: [7, 5] },
    ]
    expect(loopCentroid(loop)).toEqual([5, 5])
  })
})

describe('arcSamplePoints', () => {
  it('returns midpoint for 0 to 90 degree arc', () => {
    // midpoint of 0->90 deg arc at origin radius 1 is at 45 deg
    const pts = arcSamplePoints(arcEdge(0, 0, 1, 0, 90), 1)
    expect(pts).toHaveLength(1)
    expect(pts[0][0]).toBeCloseTo(Math.cos(Math.PI / 4), 9)
    expect(pts[0][1]).toBeCloseTo(Math.sin(Math.PI / 4), 9)
  })

  it('returns empty array for line edge', () => {
    const e: LoopEdge = { kind: 'line', start: [0, 0], end: [1, 0] }
    expect(arcSamplePoints(e, 1)).toEqual([])
  })

  it('returns empty array for arc without center', () => {
    const e: LoopEdge = { kind: 'arc', radius: 1.0 }
    expect(arcSamplePoints(e, 1)).toEqual([])
  })

  it('samples a clockwise arc the long way around (ccw=false swaps endpoints)', () => {
    // ccw=false swaps a0/a1 so 0->90 deg is traversed the long way; the single
    // midpoint lands at 225 deg (third quadrant), not the short-arc 45 deg.
    const pts = arcSamplePoints(arcEdge(0, 0, 1, 0, 90, false), 1)
    expect(pts).toHaveLength(1)
    expect(pts[0][0]).toBeCloseTo(Math.cos((5 * Math.PI) / 4), 9)
    expect(pts[0][1]).toBeCloseTo(Math.sin((5 * Math.PI) / 4), 9)
  })

  it('keeps a stored 360 degree arc as a full turn instead of a point', () => {
    const pts = arcSamplePoints(arcEdge(0, 0, 1, 0, 360), 3)
    expect(pts).toHaveLength(3)
    for (const [index, deg] of [90, 180, 270].entries()) {
      expect(pts[index][0]).toBeCloseTo(Math.cos((deg * Math.PI) / 180), 9)
      expect(pts[index][1]).toBeCloseTo(Math.sin((deg * Math.PI) / 180), 9)
    }
  })
})

describe('ellipseArcSamplePoints', () => {
  it('returns empty array for a non-ellipse_arc edge', () => {
    expect(ellipseArcSamplePoints({ kind: 'arc', center: [0, 0], radius: 1 }, 1)).toEqual([])
  })

  it('returns empty array for an ellipse_arc without center', () => {
    expect(ellipseArcSamplePoints({ kind: 'ellipse_arc', a: 4, b: 2 }, 1)).toEqual([])
  })

  it('samples a CCW elliptical arc interior point on the semi-axes', () => {
    // center origin, a=4 b=2, theta=0, 0->90 deg CCW: the midpoint sits at phi=45 deg.
    const e: LoopEdge = { kind: 'ellipse_arc', center: [0, 0], a: 4, b: 2, theta: 0, angle_start_deg: 0, angle_end_deg: 90, ccw: true }
    const pts = ellipseArcSamplePoints(e, 1)
    expect(pts).toHaveLength(1)
    expect(pts[0][0]).toBeCloseTo(4 * Math.cos(Math.PI / 4), 9)
    expect(pts[0][1]).toBeCloseTo(2 * Math.sin(Math.PI / 4), 9)
  })

  it('takes the long way for a CW elliptical arc (ccw=false unwraps backwards)', () => {
    // Same 0->90 deg span but CW: p1 -= 2pi, so the midpoint is at phi=-135 deg
    // (third quadrant), distinct from the CCW short-arc point.
    const e: LoopEdge = { kind: 'ellipse_arc', center: [0, 0], a: 4, b: 2, theta: 0, angle_start_deg: 0, angle_end_deg: 90, ccw: false }
    const pts = ellipseArcSamplePoints(e, 1)
    expect(pts).toHaveLength(1)
    expect(pts[0][0]).toBeLessThan(0)
    expect(pts[0][1]).toBeLessThan(0)
  })

  it('applies the theta rotation to the sampled points', () => {
    // theta=90 deg rotates local (ax, ay) by a quarter turn: with cr=0, sr=1 the
    // 45 deg sample maps to [center - ay, center + ax].
    const e: LoopEdge = { kind: 'ellipse_arc', center: [0, 0], a: 4, b: 2, theta: 90, angle_start_deg: 0, angle_end_deg: 90, ccw: true }
    const pts = ellipseArcSamplePoints(e, 1)
    const ax = 4 * Math.cos(Math.PI / 4)
    const ay = 2 * Math.sin(Math.PI / 4)
    expect(pts[0][0]).toBeCloseTo(-ay, 9)
    expect(pts[0][1]).toBeCloseTo(ax, 9)
  })
})

describe('loopPts', () => {
  it('default arc sampling produces start + one midpoint', () => {
    /** Default arc sampling (1) must still yield the single midpoint, preserving
     *  behaviour for loopSignedArea / pointInLoop. */
    const arc: LoopEdge = { kind: 'arc', start: [1, 0], center: [0, 0], radius: 1.0, angle_start_deg: 0, angle_end_deg: 90, ccw: true }
    const pts = loopPts([arc])  // default arc_samples=1
    // start + one interior (midpoint at 45 deg).
    expect(pts).toHaveLength(2)
    expect(pts[0]).toEqual([1, 0])
    expect(pts[1][0]).toBeCloseTo(Math.cos(Math.PI / 4))
    expect(pts[1][1]).toBeCloseTo(Math.sin(Math.PI / 4))
  })

  it('samples interior points along a spline edge (not just the chord)', () => {
    // Symmetric bulge up: the midpoint must sit above the start->end chord.
    const spline: LoopEdge = { kind: 'spline', start: [0, 0], end: [4, 0], c1: [1, 3], c2: [3, 3] }
    const pts = loopPts([spline], 3)  // start + 3 interior bezier samples
    expect(pts).toHaveLength(4)
    expect(pts[0]).toEqual([0, 0])
    expect(pts[2][1]).toBeGreaterThan(0)  // the curve bulges off the chord
  })

  it('densely samples a self-closing spline (start == end) as its own loop', () => {
    // A spline whose start coincides with its end is a standalone closed loop, so
    // loopPts must give it the dense (>=16) sampling, like a full ellipse.
    const closed: LoopEdge = { kind: 'spline', start: [0, 0], end: [0, 0], c1: [4, 4], c2: [-4, 4] }
    const pts = loopPts([closed])  // default arcSamples=1
    expect(pts.length).toBeGreaterThanOrEqual(16)
  })

  it('samples a full ellipse edge as a closed polygon', () => {
    const ell: LoopEdge = { kind: 'ellipse', center: [3, 1], a: 4, b: 2, theta: 0 }
    const pts = loopPts([ell])
    expect(pts.length).toBeGreaterThanOrEqual(16)
    // Extents track the semi-axes about the center.
    const xs = pts.map((p) => p[0])
    const ys = pts.map((p) => p[1])
    expect(Math.max(...xs)).toBeCloseTo(7, 6)
    expect(Math.min(...xs)).toBeCloseTo(-1, 6)
    expect(Math.max(...ys)).toBeCloseTo(3, 6)
    expect(Math.min(...ys)).toBeCloseTo(-1, 6)
  })
})

describe('loopCentroid: curved boundaries', () => {
  it('a full ellipse centroid is its center, not [0,0]', () => {
    const ell: LoopEdge = { kind: 'ellipse', center: [3, 1], a: 4, b: 2, theta: 0 }
    const [cx, cy] = loopCentroid([ell])
    expect(cx).toBeCloseTo(3, 6)
    expect(cy).toBeCloseTo(1, 6)
  })

  it('a full ellipse signed area approaches pi*a*b (inscribed-polygon underestimate)', () => {
    const ell: LoopEdge = { kind: 'ellipse', center: [0, 0], a: 4, b: 2, theta: 0 }
    const exact = Math.PI * 4 * 2
    const area = Math.abs(loopSignedArea([ell]))
    // The inscribed 16-gon underestimates but must be within ~5% (enough for
    // hole containment / nesting decisions in classifyLoops).
    expect(area).toBeLessThan(exact)
    expect(area).toBeGreaterThan(exact * 0.95)
  })
})

// C4: containment polygonises an arc at ONE interior point while the centroid it
// compares against uses 64, and the viewport tessellates at 64 as well. So the
// nesting math runs on a shape neither the user nor the centroid ever sees.
describe('loopContainment arc sampling', () => {
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): LoopEdge => ({
    kind: 'arc',
    center: [cx, cy],
    radius: r,
    angle_start_deg: a0,
    angle_end_deg: a1,
    ccw: true,
    start: [cx + r * Math.cos((a0 * Math.PI) / 180), cy + r * Math.sin((a0 * Math.PI) / 180)],
    end: [cx + r * Math.cos((a1 * Math.PI) / 180), cy + r * Math.sin((a1 * Math.PI) / 180)],
  })
  // A circle the way the area builder emits one: two 180 degree arcs.
  const circle = (cx: number, cy: number, r: number): LoopEdge[] => [
    arc(cx, cy, r, 0, 180),
    arc(cx, cy, r, 180, 360),
  ]

  it('nests a small circle sitting near the outer circle chord at the builder sampling', () => {
    // (5.5, 5.5) is inside a radius-10 circle (7.78 < 10) but outside the
    // 1-sample diamond through (10,0),(0,10),(-10,0),(0,-10).
    const loops = [circle(0, 0, 10), circle(5.5, 5.5, 1)]
    expect(loopContainment(loops).container[1]).toBe(-1)
    expect(loopContainment(loops, CENTROID_ARC_SAMPLES).container[1]).toBe(0)
    // classifyLoops runs the CENTROID_ARC_SAMPLES pass (the shape the user and
    // loopCentroid see), so the hole is kept.
    expect(classifyLoops(loops).map((g) => g[1].length)).toEqual([1])
  })

  it('agrees at both samplings when the inner loop sits in the middle', () => {
    const loops = [circle(0, 0, 10), circle(0, 0, 1)]
    expect(loopContainment(loops).container[1]).toBe(0)
    expect(loopContainment(loops, CENTROID_ARC_SAMPLES).container[1]).toBe(0)
  })
})

describe('classifyLoops on the venn regions', () => {
  // r10 circles 8 apart; P/Q are their intersection points. Each traced area is
  // the two arcs between P and Q, and the three areas tile the union.
  const D = Math.sqrt(84)
  const aP = (Math.atan2(D, 4) * 180) / Math.PI
  const aQ = -aP
  const bP = (Math.atan2(D, -4) * 180) / Math.PI
  const bQ = -bP
  const lens: LoopEdge[] = [
    arcEdge(0, 0, 10, aQ, aP),
    arcEdge(8, 0, 10, bP, bQ),
  ]
  const leftCrescent: LoopEdge[] = [
    arcEdge(0, 0, 10, aP, aQ),
    arcEdge(8, 0, 10, bQ, bP, false),
  ]
  const rightCrescent: LoopEdge[] = [
    arcEdge(8, 0, 10, bP, bQ, false),
    arcEdge(0, 0, 10, aQ, aP),
  ]

  it('keeps the crescents as outers, not holes of the lens', () => {
    // At the 1-sample chord polygon the crescents read smaller than the lens
    // and their centroids can fall inside its polygon, so the old coarse
    // classifier made them holes: the extrude built the lens alone with no
    // warning. Each region is an independent outer.
    const groups = classifyLoops([lens, leftCrescent, rightCrescent])
    expect(groups).toHaveLength(3)
    for (const [, holes] of groups) expect(holes).toHaveLength(0)
    const total = [lens, leftCrescent, rightCrescent]
      .map((l) => Math.abs(loopSignedArea(l, CENTROID_ARC_SAMPLES)))
      .reduce((a, b) => a + b, 0)
    const lensArea = 2 * 100 * Math.acos(0.4) - 4 * Math.sqrt(400 - 64)
    const union = 2 * Math.PI * 100 - lensArea
    // The 64-sample polygon is inscribed, so it under-reports by the sagitta.
    expect(Math.abs(total - union)).toBeLessThan(union * 0.002)
  })
})

describe('dissolveAdjacentLoops', () => {
  // The five regions of two crossing rectangles, listed the way the area model
  // publishes them, CCW each.
  const plusRegions = (): LoopEdge[][] => [
    rect(-2.05, -0.585, -0.585, 0.585), // left arm
    rect(-0.585, -0.585, 0.585, 0.585), // centre
    rect(0.585, -0.585, 2.05, 0.585),   // right arm
    rect(-0.585, 0.585, 0.585, 2.05),   // top arm
    rect(-0.585, -2.05, 0.585, -0.585), // bottom arm
  ]

  it('cancels shared edges into the plus outline', () => {
    const merged = dissolveAdjacentLoops(plusRegions())
    expect(merged).toHaveLength(1)
    expect(merged[0]).toHaveLength(12)
    expect(Math.abs(loopSignedArea(merged[0], CENTROID_ARC_SAMPLES))).toBeCloseTo(8.2251, 9)
  })

  it('leaves disjoint holes alone', () => {
    const holes = [rect(-3, -1, -2, 1), rect(2, -1, 3, 1)]
    expect(dissolveAdjacentLoops(holes)).toEqual(holes)
  })

  it('matches a shared joint whose coordinate is only a negative zero', () => {
    const left = rect(-1, 0, 0, 1)
    const right: LoopEdge[] = [
      { kind: 'line', start: [0, -1e-15], end: [1, 0] },
      { kind: 'line', start: [1, 0], end: [1, 1] },
      { kind: 'line', start: [1, 1], end: [0, 1] },
      { kind: 'line', start: [0, 1], end: [0, -1e-15] },
    ]
    const out = dissolveAdjacentLoops([left, right])
    expect(out).toHaveLength(1)
    expect(out[0]).toHaveLength(6)
    expect(Math.abs(loopSignedArea(out[0], CENTROID_ARC_SAMPLES))).toBeCloseTo(2, 9)
  })

  it('does not cancel two sketches that reuse the same vertex ids', () => {
    // Vertex ids are unique only within one sketch; the two triangles sit far
    // apart, so matching only by id would cancel them as one reversed border.
    const tri = (pts: number[][], vids: string[]): LoopEdge[] => pts.map((p, i) => ({
      kind: 'line',
      start: p,
      end: pts[(i + 1) % pts.length],
      start_vertex: vids[i],
      end_vertex: vids[(i + 1) % vids.length],
    }))
    const ids = ['_v0', '_v1', '_v2']
    const a = tri([[0, 0], [4, 0], [0, 4]], ids)
    const b = tri([[10, 0], [10, 4], [14, 0]], ids)
    const out = dissolveAdjacentLoops([a, b])
    expect(out).toHaveLength(2)
    expect(out[0]).toEqual(a)
    expect(out[1]).toEqual(b)
  })

  it('dissolves the touching holes and keeps a self-closed hole verbatim', () => {
    // A full ellipse has no shareable edge; it must not disable the plus merge.
    const ellipse: LoopEdge = { kind: 'ellipse', center: [10, 10], a: 2, b: 1 }
    const merged = dissolveAdjacentLoops([...plusRegions(), [ellipse]])
    expect(merged).toHaveLength(2)
    const plus = merged.find((loop) => loop.length === 12)
    expect(plus).toBeDefined()
    expect(Math.abs(loopSignedArea(plus as LoopEdge[], CENTROID_ARC_SAMPLES))).toBeCloseTo(8.2251, 9)
    expect(merged.some((loop) => loop.length === 1 && loop[0] === ellipse)).toBe(true)
  })

  it('a circle with a plus of holes classifies as one face with one plus hole', () => {
    // The key-cap cut: a r4 circle and two crossing rects inside it. The area
    // model publishes the five plus regions as holes of the circle; they touch,
    // and five touching hole wires are not a valid OCC face. classifyLoops
    // hands the face builder one dissolved plus wire instead.
    const circle: LoopEdge[] = [arcEdge(0, 0, 4, 0, 180), arcEdge(0, 0, 4, 180, 360)]
    const groups = classifyLoops([circle, ...plusRegions()])
    expect(groups).toHaveLength(1)
    expect(groups[0][1]).toHaveLength(1)
    expect(groups[0][1][0]).toHaveLength(12)
  })
})

describe('classifyLoops with a duplicated hole', () => {
  const box = (x0: number, y0: number, x1: number, y1: number): LoopEdge[] => [
    { kind: 'line', start: [x0, y0], end: [x1, y0] },
    { kind: 'line', start: [x1, y0], end: [x1, y1] },
    { kind: 'line', start: [x1, y1], end: [x0, y1] },
    { kind: 'line', start: [x0, y1], end: [x0, y0] },
  ]

  // C1 at the classifier level: two copies of one inner loop have equal area,
  // and the depth test is a STRICT area comparison, so neither encloses the
  // other and both attach to the same container. This classifier stays literal
  // (it groups whatever loops it is handed); the profile assembler is what now
  // keeps a boundary published by two areas down to one copy, so a real profile
  // never reaches here with the same loop twice.
  it('attaches an identical hole twice', () => {
    const loops = [box(0, 0, 10, 10), box(3, 3, 7, 7), box(3, 3, 7, 7)]
    const groups = classifyLoops(loops)
    expect(groups).toHaveLength(1)
    expect(groups[0][1]).toHaveLength(2)
  })

  it('attaches a genuinely distinct hole once each', () => {
    const loops = [box(0, 0, 10, 10), box(1, 1, 3, 3), box(6, 6, 9, 9)]
    const groups = classifyLoops(loops)
    expect(groups).toHaveLength(1)
    expect(groups[0][1]).toHaveLength(2)
  })
})

describe('classifyLoops with one circle traced twice', () => {
  it('fills the circle instead of making it its own hole', () => {
    // The seams differ, so one polygon samples slightly smaller than the other.
    const whole = [arcEdge(0, 0, 2, 0, 360)]
    const pieces = [arcEdge(0, 0, 2, 270, 180, true), arcEdge(0, 0, 2, 180, 270, true)]
    for (const loops of [[whole, pieces], [pieces, whole]]) {
      const groups = classifyLoops(loops)
      expect(groups).toHaveLength(1)
      expect(groups[0][1]).toEqual([])
    }
  })

  it('leaves the pair to the face builder when a loop nests inside it', () => {
    // Whether the inner loop is a hole depends on which copy it came with, so
    // neither fill is safe; `sketchLoopsToFace` refuses the repeated outline.
    const whole = [arcEdge(0, 0, 2, 0, 360)]
    const pieces = [arcEdge(0, 0, 2, 270, 180, true), arcEdge(0, 0, 2, 180, 270, true)]
    const groups = classifyLoops([whole, pieces, [arcEdge(0.5, 0, 0.5, 0, 360)]])
    expect(groups.some(([, holes]) => holes.length === 1)).toBe(true)
  })
})

describe('profileClusters', () => {
  const line = (id: string, x0: number, y0: number, x1: number, y1: number): LoopEdge => ({
    kind: 'line', id, start: [x0, y0], end: [x1, y1],
  })

  const arc = (
    id: string, cx: number, cy: number, r: number, a0: number, a1: number, ccw = true,
  ): LoopEdge => ({
    kind: 'arc',
    id,
    center: [cx, cy],
    radius: r,
    angle_start_deg: a0,
    angle_end_deg: a1,
    ccw,
    start: [cx + r * Math.cos((a0 * Math.PI) / 180), cy + r * Math.sin((a0 * Math.PI) / 180)],
    end: [cx + r * Math.cos((a1 * Math.PI) / 180), cy + r * Math.sin((a1 * Math.PI) / 180)],
  })

  // One traced circle: two half-arcs, as the area builder publishes them.
  const circle = (id: string, cx: number, cy: number, r: number): LoopEdge[] => [
    arc(id, cx, cy, r, 0, 180),
    arc(id, cx, cy, r, 180, 360),
  ]

  const rect = (id: string, x0: number, y0: number, x1: number, y1: number): LoopEdge[] => [
    line(id + 'b', x0, y0, x1, y0),
    line(id + 'r', x1, y0, x1, y1),
    line(id + 't', x1, y1, x0, y1),
    line(id + 'l', x0, y1, x0, y0),
  ]

  it('keeps two externally tangent circles apart', () => {
    // r10 at the origin and r5 at (0, 15) touch at one point. Fusing their
    // prisms is what split both cylinder walls at the contact line.
    const groups: [LoopEdge[], LoopEdge[][]][] = [
      [circle('a', 0, 0, 10), []],
      [circle('b', 0, 15, 5), []],
    ]
    expect(profileClusters(groups)).toHaveLength(2)
  })

  it('joins the lens and two crescents of two overlapping circles', () => {
    const up = Math.atan2(Math.sqrt(84), 4) * 180 / Math.PI
    const down = -up
    const rightUp = Math.atan2(Math.sqrt(84), -4) * 180 / Math.PI
    const rightDown = -rightUp
    // The lens is bounded by the inner arcs of both circles; each crescent
    // takes the other side of one circle plus the reverse of the lens arc.
    const lens: LoopEdge[] = [
      arc('L', 0, 0, 10, down, up),
      arc('R', 8, 0, 10, rightUp, rightDown),
    ]
    const crescentL: LoopEdge[] = [
      arc('L', 0, 0, 10, up, down + 360),
      arc('R', 8, 0, 10, rightDown, rightUp, false),
    ]
    const crescentR: LoopEdge[] = [
      arc('R', 8, 0, 10, rightUp, rightDown, false),
      arc('L', 0, 0, 10, down, up),
    ]
    const groups: [LoopEdge[], LoopEdge[][]][] = [[lens, []], [crescentL, []], [crescentR, []]]
    const clusters = profileClusters(groups)
    expect(clusters).toHaveLength(1)
    expect(clusters[0]).toEqual(groups)
  })

  it('joins rectangles sharing a full edge and keeps a corner touch apart', () => {
    const left: LoopEdge[] = [
      line('lb', 0, 0, 10, 0), line('shared', 10, 0, 10, 10),
      line('lt', 10, 10, 0, 10), line('ll', 0, 10, 0, 0),
    ]
    const right: LoopEdge[] = [
      line('rb', 20, 0, 10, 0), line('rr', 20, 0, 20, 10),
      line('rt', 20, 10, 10, 10), line('shared', 10, 10, 10, 0),
    ]
    // The shared edge is authored once and read backwards by the right loop.
    expect(profileClusters([[left, []], [right, []]])).toHaveLength(1)

    const cornerA = rect('a', 0, 0, 10, 10)
    const cornerB = rect('b', 10, 10, 20, 20)
    expect(profileClusters([[cornerA, []], [cornerB, []]])).toHaveLength(2)
  })

  it('joins a T-junction split piece that only half overlaps', () => {
    const whole: LoopEdge[] = [
      line('shared', 0, 0, 10, 0), line('r', 10, 0, 10, 10),
      line('t', 10, 10, 0, 10), line('l', 0, 10, 0, 0),
    ]
    const half: LoopEdge[] = [
      line('shared', 5, 0, 10, 0), line('hr', 10, 0, 10, 5),
      line('ht', 10, 5, 5, 5), line('hl', 5, 5, 5, 0),
    ]
    expect(profileClusters([[whole, []], [half, []]])).toHaveLength(1)
  })

  it('joins a coincident boundary authored by another entity', () => {
    // Two sketches whose rectangles meet along one side: no entity id is
    // shared, but the profile is one connected region and must keep fusing.
    const left = rect('a', 0, 0, 10, 10)
    const right = rect('b', 10, 0, 20, 10)
    expect(profileClusters([[left, []], [right, []]])).toHaveLength(1)
  })

  it('joins an arc piece after fuseCollinearRuns merged its ids', () => {
    const merged = fuseCollinearRuns([
      arc('a1', 0, 0, 5, 0, 180),
      arc('a2', 0, 0, 5, 180, 360),
    ])
    expect(merged).toHaveLength(1)
    const piece: LoopEdge[] = [arc('a1', 0, 0, 5, 0, 90)]
    expect(profileClusters([[merged, []], [piece, []]])).toHaveLength(1)
  })

  it('returns clusters in first-group order with holes kept with their outer', () => {
    const a = rect('a', 0, 0, 10, 10)
    const b = rect('b', 30, 0, 40, 10)
    const c = rect('c', 60, 0, 70, 10)
    const hole = circle('h', 35, 5, 2)
    const groups: [LoopEdge[], LoopEdge[][]][] = [
      [a, []], [b, [hole]], [c, []],
      [rect('d', 10, 0, 20, 10), []],
    ]
    // a and d share the edge at x = 10, so their cluster takes a's slot; b's
    // hole stays with b and the cluster order follows the first group of each.
    const clusters = profileClusters(groups)
    expect(clusters).toHaveLength(3)
    expect(clusters[0]).toEqual([groups[0], groups[3]])
    expect(clusters[1]).toEqual([groups[1]])
    expect(clusters[1][0][1]).toEqual([hole])
    expect(clusters[2]).toEqual([groups[2]])
  })
})

describe('loopGeometryKey', () => {
  const square = (): LoopEdge[] => [
    { kind: 'line', start: [0, 0], end: [10, 0] },
    { kind: 'line', start: [10, 0], end: [10, 10] },
    { kind: 'line', start: [10, 10], end: [0, 10] },
    { kind: 'line', start: [0, 10], end: [0, 0] },
  ]

  it('is independent of which edge the loop was chained from', () => {
    const loop = square()
    expect(loopGeometryKey([loop[2], loop[3], loop[0], loop[1]])).toBe(loopGeometryKey(loop))
  })

  it('tells apart two circles that share a centre', () => {
    // Endpoint-only identity once collapsed an elliptical donut; the radius is
    // part of the key for the same reason.
    const circle = (r: number): LoopEdge[] => [{
      kind: 'arc', center: [0, 0], radius: r, angle_start_deg: 0, angle_end_deg: 360,
      ccw: true, start: [r, 0], end: [r, 0],
    }]
    expect(loopGeometryKey(circle(5))).not.toBe(loopGeometryKey(circle(3)))
  })

  it('calls a copy of a loop the same loop', () => {
    expect(loopGeometryKey(square().map((e) => ({ ...e })))).toBe(loopGeometryKey(square()))
  })

  // Two different curves of each kind over the same two end points, and one of
  // them walked the other way. The chord closes each into a loop.
  const fit = (mid: number[]): LoopEdge => {
    const curve = interpolateFitSpline([[0, 0], [mid[0], mid[1]], [10, 0]])
    return { kind: 'fit_spline', start: [0, 0], end: [10, 0], poles: curve.poles(), knots: [...curve.knots] }
  }
  const reversedFit = (e: LoopEdge): LoopEdge => {
    const knots = e.knots as number[]
    return {
      ...e, start: e.end, end: e.start,
      poles: [...(e.poles as number[][])].reverse(),
      knots: [...knots].reverse().map((u) => knots[knots.length - 1] - u),
    }
  }
  const half = (ccw: boolean): LoopEdge => ({
    kind: 'arc', center: [5, 0], radius: 5, start: [0, 0], end: [10, 0],
    angle_start_deg: 180, angle_end_deg: 0, ccw,
  })
  const halfEllipse = (b: number, ccw: boolean): LoopEdge => ({
    kind: 'ellipse_arc', center: [5, 0], a: 5, b, theta: 0, start: [0, 0], end: [10, 0],
    angle_start_deg: 180, angle_end_deg: 0, ccw,
  })
  const cubic = (h: number): LoopEdge =>
    ({ kind: 'spline', start: [0, 0], c1: [2, h], c2: [8, h + 1], end: [10, 0] })
  const reversedArc = (e: LoopEdge): LoopEdge => ({
    ...e, start: e.end, end: e.start,
    angle_start_deg: e.angle_end_deg, angle_end_deg: e.angle_start_deg, ccw: !e.ccw,
  })
  const closed = (e: LoopEdge): LoopEdge[] => [e, { kind: 'line', start: [10, 0], end: [0, 0] }]
  const closedBack = (e: LoopEdge): LoopEdge[] => [{ kind: 'line', start: [0, 0], end: [10, 0] }, e]

  it.each<[string, LoopEdge, LoopEdge, LoopEdge]>([
    ['fit splines', fit([5, 3]), fit([5, 4]), reversedFit(fit([5, 3]))],
    ['arcs on opposite sides', half(true), half(false), reversedArc(half(true))],
    ['ellipse arcs on opposite sides', halfEllipse(3, true), halfEllipse(3, false), reversedArc(halfEllipse(3, true))],
    ['ellipse arcs of different height', halfEllipse(3, true), halfEllipse(4, true), reversedArc(halfEllipse(3, true))],
    ['splines', cubic(3), cubic(4), { kind: 'spline', start: [10, 0], c1: [8, 4], c2: [2, 3], end: [0, 0] }],
  ])('tells apart two %s over one chord, and knows one walked backwards', (_name, one, other, back) => {
    expect(loopGeometryKey(closed(other))).not.toBe(loopGeometryKey(closed(one)))
    expect(loopGeometryKey(closedBack(back))).toBe(loopGeometryKey(closed(one)))
  })

  // The middle of this arc lies on the x axis, where one direction computes a
  // height of 0 and the other a tiny negative one.
  it('knows an arc walked backwards when its middle has a zero coordinate', () => {
    const right: LoopEdge = {
      kind: 'arc', center: [0, 0], radius: 5, start: [0, -5], end: [0, 5],
      angle_start_deg: 270, angle_end_deg: 90, ccw: true,
    }
    expect(loopGeometryKey([reversedArc(right)])).toBe(loopGeometryKey([right]))
  })

  it('finds one circle whatever its seam and direction', () => {
    const turn = (start: number, ccw: boolean): LoopEdge[] => {
      const a = start * Math.PI / 180
      const seam = [5 * Math.cos(a), 5 * Math.sin(a)]
      return [{
        kind: 'arc', center: [0, 0], radius: 5, start: seam, end: seam,
        angle_start_deg: start, angle_end_deg: ccw ? start + 360 : start - 360, ccw,
      }]
    }
    expect(loopGeometryKey(turn(90, false))).toBe(loopGeometryKey(turn(0, true)))
  })
})

describe('syncFitSplineEnds', () => {
  const fitEdge = (points: [number, number][]): LoopEdge => {
    const curve = interpolateFitSpline(points)
    return {
      kind: 'fit_spline',
      start: [...curve.points[0]],
      end: [...curve.points[curve.points.length - 1]],
      poles: curve.poles().map((p) => [...p]),
      knots: [...curve.knots],
    }
  }

  it('moves a one-piece chain terminal poles and their inner neighbours', () => {
    // A two-point interpolation is a single cubic: poles[1] and poles[2] are the
    // inner neighbours of the two terminals and must move with them.
    const edge = fitEdge([[0, 0], [10, 0]])
    const poles = (edge.poles as number[][]).map((p) => [...p])
    const knots = [...(edge.knots as number[])]
    edge.start = [5e-7, 0]
    edge.end = [10 + 3e-7, 0]
    const out = syncFitSplineEnds(edge)
    const moved = out.poles as number[][]
    expect(out).not.toBe(edge)
    expect(moved[0]).toEqual([5e-7, 0])
    expect(moved[3]).toEqual([10 + 3e-7, 0])
    expect(moved[1][0]).toBeCloseTo(poles[1][0] + 5e-7, 12)
    expect(moved[2][0]).toBeCloseTo(poles[2][0] + 3e-7, 12)
    expect(out.knots).toEqual(knots)
    expect((edge.poles as number[][])[0]).toEqual(poles[0])
    expect((edge.poles as number[][])[1]).toEqual(poles[1])
  })

  it('moves only the outer pairs of a multi-piece chain', () => {
    const edge = fitEdge([[0, 0], [5, 3], [10, 0]])
    const poles = (edge.poles as number[][]).map((p) => [...p])
    edge.start = [5e-7, 0]
    edge.end = [10 + 3e-7, 0]
    const moved = syncFitSplineEnds(edge).poles as number[][]
    expect(moved[0]).toEqual([5e-7, 0])
    expect(moved[6]).toEqual([10 + 3e-7, 0])
    expect(moved[1][0]).toBeCloseTo(poles[1][0] + 5e-7, 12)
    expect(moved[5][0]).toBeCloseTo(poles[5][0] + 3e-7, 12)
    for (const i of [2, 3, 4]) expect(moved[i]).toEqual(poles[i])
  })

  it('leaves a terminal pole alone when its gap exceeds JOINT_SNAP_TOL', () => {
    // Above the snapper's rung this is a real gap and must still reach makeWire.
    const edge = fitEdge([[0, 0], [10, 0]])
    const poles = (edge.poles as number[][]).map((p) => [...p])
    edge.start = [JOINT_SNAP_TOL * 2, 0]
    edge.end = [10, 0]
    expect(syncFitSplineEnds(edge).poles).toEqual(poles)
  })

  it('returns a non-fit-spline edge as it is', () => {
    const line: LoopEdge = { kind: 'line', start: [0, 0], end: [1, 0] }
    expect(syncFitSplineEnds(line)).toBe(line)
  })
})

describe('fit_spline loop sampling', () => {
  const curve = interpolateFitSpline([[0, 0], [1, 1], [2, 0], [1, -1], [0, 0]])
  const edge: LoopEdge = {
    kind: 'fit_spline', start: [0, 0], end: [0, 0],
    poles: curve.poles(), knots: [...curve.knots],
  }

  it('samples the chain and encloses its area', () => {
    const pts = loopPts([edge], 16)
    expect(pts.length).toBeGreaterThan(16)
    expect(Math.abs(loopSignedArea([edge]))).toBeGreaterThan(0.5)
  })

  it('keys a run the same when its poles and knots are reversed', () => {
    const uMax = curve.knots[curve.knots.length - 1]
    const reversed: LoopEdge = {
      kind: 'fit_spline', start: [0, 0], end: [0, 0],
      poles: [...curve.poles()].reverse(),
      knots: [...curve.knots].reverse().map(u => uMax - u),
    }
    expect(loopGeometryKey([reversed])).toBe(loopGeometryKey([edge]))
  })
})

describe('kindless synthetic edges', () => {
  // `registerTopFace` stamps a synthetic `edge0` as `{type, start, end}` with
  // no `kind`. The old TS sampler read it as "no kind matched": the start
  // entered the polygon and no samples did. The wire codec has to keep that,
  // or every extrude top-face registration throws.
  const synthetic: LoopEdge = { type: 'straightedge', start: [0, 0], end: [1, 0] }

  it('contributes its start and no samples to the polygon', () => {
    expect(loopPts([synthetic])).toEqual([[0, 0]])
    expect(loopPts([synthetic, { kind: 'line', start: [1, 0], end: [0, 0] }])).toEqual([
      [0, 0],
      [1, 0],
    ])
  })

  it('has no area and a degenerate centroid, like the old reader', () => {
    expect(loopSignedArea([synthetic])).toBe(0)
    expect(loopCentroid([synthetic])).toEqual([0, 0])
  })
})
