import { describe, it, expect } from 'vitest'
import { computeAngleDimension } from '../angleDimensionLogic'

describe('computeAngleDimension', () => {
  it('places the default arc on the geometry for a corner angle', () => {
    // Line A along +x, line B along +y, sharing the origin (90 degrees).
    const g = computeAngleDimension([0, 0], [10, 0], [0, 0], [0, 10])
    expect(g.vx).toBeCloseTo(0, 6)
    expect(g.vy).toBeCloseTo(0, 6)
    expect(Math.abs(g.arcSpan)).toBeCloseTo(90, 6)
    // Default label sits in the +x/+y quadrant, between the segments.
    expect(g.labelX).toBeGreaterThan(0)
    expect(g.labelY).toBeGreaterThan(0)
    expect(g.isInside).toBe(true)
  })

  it('renders near-parallel lines on the geometry, not at the far vertex', () => {
    // Reproduces the bug report: two nearly-parallel lines whose intersection
    // vertex is far to the right (~x=95). The arc must land on the segments
    // (x in [0,20]), not out near the vertex.
    const A: [[number, number], [number, number]] = [[0, 5], [20, 3.9518444143]]
    const B: [[number, number], [number, number]] = [[0, 0], [20, 0]]
    const g = computeAngleDimension(A[0], A[1], B[0], B[1])
    expect(g.vx).toBeGreaterThan(50)  // vertex is far away
    expect(Math.abs(g.arcSpan)).toBeCloseTo(3, 0)
    // Label lands on the drawn geometry, between the two segments.
    expect(g.labelX).toBeGreaterThan(0)
    expect(g.labelX).toBeLessThan(20)
    expect(g.labelY).toBeGreaterThan(0)
    expect(g.labelY).toBeLessThan(5)
    expect(g.isInside).toBe(true)
  })

  it('follows the label into the quadrant the user dragged toward', () => {
    // Corner at origin, lines along +x and +y. A label offset into the
    // opposite (-x/-y) quadrant should pick that wedge's rays.
    const g = computeAngleDimension([0, 0], [10, 0], [0, 0], [0, 10], [-5, -5])
    expect(g.labelX).toBeLessThan(0)
    expect(g.labelY).toBeLessThan(0)
    expect(Math.abs(g.arcSpan)).toBeCloseTo(90, 6)
    expect(g.isInside).toBe(true)
  })

  it('selects the supplement when the label is dragged off a thin theta wedge', () => {
    // Vertex near (95,0); the theta wedge is only ~3 degrees. A label off that
    // sliver now lands in the wide supplement wedge (the arc the user is aiming
    // at), instead of trailing a leader back to the 3-degree arc as before.
    const A: [[number, number], [number, number]] = [[0, 5], [20, 3.9518444143]]
    const B: [[number, number], [number, number]] = [[0, 0], [20, 0]]
    const g = computeAngleDimension(A[0], A[1], B[0], B[1], [-40, 30])
    expect(g.isSupplement).toBe(true)
    expect(g.isInside).toBe(true)
    expect(Math.abs(g.arcSpan)).toBeCloseTo(177, 0)
  })

  // 30-degree angle used by the quadrant tests: lines along 0 and 30 degrees.
  const A30: [[number, number], [number, number]] = [[0, 0], [10, 0]]
  const B30: [[number, number], [number, number]] = [[0, 0], [Math.cos(Math.PI / 6) * 10, Math.sin(Math.PI / 6) * 10]]
  const at = (deg: number, r = 5): [number, number] =>
    [r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180)]

  it('renders the theta wedge when the label points between the lines', () => {
    // Label at 15deg sits in the 0..30 wedge: span ~30, not a supplement.
    const g = computeAngleDimension(A30[0], A30[1], B30[0], B30[1], at(15))
    expect(Math.abs(g.arcSpan)).toBeCloseTo(30, 6)
    expect(g.isSupplement).toBe(false)
    expect(g.isInside).toBe(true)
  })

  it('renders the supplement wedge when the label is dragged past a line', () => {
    // Label at 105deg sits in the 30..180 wedge: span ~150, flagged supplement.
    const g = computeAngleDimension(A30[0], A30[1], B30[0], B30[1], at(105))
    expect(Math.abs(g.arcSpan)).toBeCloseTo(150, 6)
    expect(g.isSupplement).toBe(true)
    expect(g.isInside).toBe(true)
  })

  it('reaches all four quadrants, two theta and two supplement', () => {
    // One label direction inside each of the four wedges around the crossing.
    const probes: Array<[number, boolean]> = [
      [15, false],   // 0..30   theta
      [105, true],   // 30..180 supplement
      [195, false],  // 180..210 theta
      [285, true],   // 210..360 supplement
    ]
    for (const [deg, supplement] of probes) {
      const g = computeAngleDimension(A30[0], A30[1], B30[0], B30[1], at(deg))
      expect(g.isInside).toBe(true)
      expect(g.isSupplement).toBe(supplement)
      expect(Math.abs(g.arcSpan)).toBeCloseTo(supplement ? 150 : 30, 6)
    }
  })

  it('keeps a0 on line A and a1 on line B in every quadrant (witnesses stay matched)', () => {
    // a0deg must always be a line-A ray (0 or 180 mod 180) and a1deg a line-B ray
    // (30 or 210 -> 30 mod 180), so each witness line tracks its own segment.
    const mod180 = (a: number) => (((a % 180) + 180) % 180)
    for (let deg = 5; deg < 360; deg += 10) {
      const g = computeAngleDimension(A30[0], A30[1], B30[0], B30[1], at(deg))
      expect(mod180(g.a0deg)).toBeCloseTo(0, 6)
      expect(mod180(g.a1deg)).toBeCloseTo(30, 6)
    }
  })

  it('lets a 90-degree X be dimensioned on all four sides', () => {
    // The X from the bug report: strokes top-left->bottom-right and
    // bottom-left->top-right. All four quadrants subtend 90, so the label must
    // be placeable up, down, left and right (previously only two were allowed).
    const A: [[number, number], [number, number]] = [[-1, 1], [1, -1]]
    const B: [[number, number], [number, number]] = [[-1, -1], [1, 1]]
    for (const deg of [0, 90, 180, 270]) {
      const g = computeAngleDimension(A[0], A[1], B[0], B[1], at(deg))
      expect(g.isInside).toBe(true)
      expect(Math.abs(g.arcSpan)).toBeCloseTo(90, 6)
    }
  })

  it('handles exactly parallel lines without producing NaN', () => {
    const g = computeAngleDimension([0, 0], [10, 0], [0, 5], [10, 5])
    expect(Number.isFinite(g.vx)).toBe(true)
    expect(Number.isFinite(g.vy)).toBe(true)
    expect(Number.isFinite(g.labelX)).toBe(true)
    expect(Number.isFinite(g.labelY)).toBe(true)
  })
})

describe('computeAngleDimension with an authored wedge pair', () => {
  // The repro square at the 2 degree state: line a is the top edge, line b
  // runs from the top-left corner down to the right edge at -2 degrees. The
  // label's pos points at -8.4 degrees, which the 2 degree swing left outside
  // the narrow theta wedge [-2, 0].
  const a = { p1: [-15, 15] as [number, number], p2: [15, 15] as [number, number] }
  const b = {
    p3: [-15, 15] as [number, number],
    p4: [15, 15 - 30 * Math.tan(2 * Math.PI / 180)] as [number, number],
  }
  const pos: [number, number] = [33.977096, -5.005867]
  const radius = Math.hypot(pos[0], pos[1])

  it('reads the supplement from pos alone when no pair is given', () => {
    expect(computeAngleDimension(a.p1, a.p2, b.p3, b.p4, pos).isSupplement).toBe(true)
  })

  it('keeps an unflagged label on theta and where it was dropped when the lines swing past it', () => {
    const g = computeAngleDimension(a.p1, a.p2, b.p3, b.p4, pos, false)
    expect(g.isSupplement).toBe(false)
    expect(Math.abs(g.arcSpan)).toBeCloseTo(2, 6)
    expect(g.labelAngleDeg).toBeCloseTo(Math.atan2(pos[1], pos[0]) * 180 / Math.PI, 6)
    expect(g.arcR).toBeCloseTo(radius, 6)
    expect(g.isInside).toBe(false)
  })

  it('keeps a flagged label where pos points when it already lies in the supplement pair', () => {
    const g = computeAngleDimension(a.p1, a.p2, b.p3, b.p4, pos, true)
    expect(g.isSupplement).toBe(true)
    expect(Math.abs(g.arcSpan)).toBeCloseTo(178, 6)
    expect(g.labelAngleDeg).toBeCloseTo(Math.atan2(pos[1], pos[0]) * 180 / Math.PI, 6)
  })

  it('moves a flagged default label into the nearer supplement wedge', () => {
    // Without a pos the default aims between the segments, the theta wedge.
    const free = computeAngleDimension(a.p1, a.p2, b.p3, b.p4)
    expect(free.isSupplement).toBe(false)
    const g = computeAngleDimension(a.p1, a.p2, b.p3, b.p4, undefined, true)
    expect(g.isSupplement).toBe(true)
    expect(Math.abs(g.arcSpan)).toBeCloseTo(178, 6)
    expect(g.isInside).toBe(true)
  })
})

describe('computeAngleDimension with the label outside its pair', () => {
  const ray = (deg: number, r: number): [number, number] =>
    [r * Math.cos(deg * Math.PI / 180), r * Math.sin(deg * Math.PI / 180)]
  // Lines at 0 and `dirB` degrees crossing at the origin, label at `deg`.
  const measure = (dirB: number, deg: number, supplement: boolean) =>
    computeAngleDimension([0, 0], [10, 0], [0, 0], ray(dirB, 10), ray(deg, 5), supplement)
  const norm = (deg: number) => ((deg % 360) + 360) % 360
  // The unsigned turn between two directions, blind to full turns.
  const apart = (a: number, b: number) => Math.min(norm(a - b), norm(b - a))

  // Per case: line B's direction, the label, the pair, then the wedge's leg on
  // each line and the far leg, where the drawn arc starts.
  it.each([
    // The theta pair of a 30 degree angle switches wedge at 105.
    [30, 40, false, 0, 30, 'a'],
    [30, 100, false, 0, 30, 'a'],
    [30, 110, false, 180, 210, 'b'],
    [30, -10, false, 0, 30, 'b'],
    // Its supplement pair, wedges 30..180 and 210..360, switches at 15.
    [30, 10, true, 0, 210, 'b'],
    [30, 20, true, 180, 30, 'a'],
    // Clockwise from line A to line B.
    [-30, -40, false, 0, 330, 'a'],
    [-30, -100, false, 0, 330, 'a'],
    [-30, -110, false, 180, 150, 'b'],
  ] as const)('line B at %d, label at %d, supplement %s', (dirB, deg, supplement, legA, legB, farLeg) => {
    const g = measure(dirB, deg, supplement)
    expect(g.isInside).toBe(false)
    expect(g.isSupplement).toBe(supplement)
    expect(apart(g.a0deg, legA)).toBeCloseTo(0, 6)
    expect(apart(g.a1deg, legB)).toBeCloseTo(0, 6)
    expect(Math.abs(g.arcSpan)).toBeCloseTo(supplement ? 150 : 30, 6)
    const [x, y] = ray(deg, 5)
    expect(g.labelX).toBeCloseTo(x, 6)
    expect(g.labelY).toBeCloseTo(y, 6)
    expect(g.farLeg).toBe(farLeg)
    expect(apart(g.drawnA0deg, farLeg === 'a' ? legA : legB)).toBeCloseTo(0, 6)
    expect(apart(g.drawnA0deg + g.drawnSpan, deg)).toBeCloseTo(0, 6)
  })

  it('draws just the wedge while the label is inside it', () => {
    const g = measure(30, 15, false)
    expect(g.isInside).toBe(true)
    expect(g.farLeg).toBeNull()
    expect(g.drawnA0deg).toBe(g.a0deg)
    expect(g.drawnSpan).toBe(g.arcSpan)
  })

  it('counts a label exactly on either leg as inside', () => {
    for (const deg of [0, 30, 180, 210]) {
      const g = measure(30, deg, false)
      expect(g.isInside).toBe(true)
      expect(Math.abs(g.drawnSpan)).toBeCloseTo(30, 6)
    }
  })

  it('always spans the wedge and the label, short of a half turn', () => {
    let outside = 0
    for (const dirB of [2, 30, 53.1, 90, 140, 178, -2, -30, -90, -140, -178]) {
      const theta = Math.abs(dirB)
      for (const supplement of [false, true]) {
        const wedge = supplement ? 180 - theta : theta
        for (let deg = 0.5; deg < 360; deg += 3) {
          const g = measure(dirB, deg, supplement)
          expect(Math.abs(g.arcSpan)).toBeCloseTo(wedge, 6)
          expect(g.isSupplement).toBe(supplement)
          expect(apart(g.labelAngleDeg, deg)).toBeCloseTo(0, 6)
          const span = Math.abs(g.drawnSpan)
          expect(span).toBeLessThan(180)
          // A direction is on the drawn arc when the turns to both its ends
          // add up to the span.
          for (const on of [g.a0deg, g.a1deg, deg]) {
            const turns = apart(on, g.drawnA0deg) + apart(on, g.drawnA0deg + g.drawnSpan)
            expect(turns).toBeCloseTo(span, 6)
          }
          if (g.isInside) {
            expect(span).toBeCloseTo(wedge, 6)
          } else {
            outside++
            expect(span).toBeGreaterThan(wedge)
            expect(span).toBeLessThanOrEqual(90 + wedge / 2 + 1e-6)
          }
        }
      }
    }
    expect(outside).toBeGreaterThan(0)
  })
})
