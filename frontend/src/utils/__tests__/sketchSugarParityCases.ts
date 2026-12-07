// The seeded case table behind `sketchSugarParity.test.ts`. The sugar reducers
// moved to Rust (`part-core/src/mutations/sketch/{sugar,offset}.rs`); their
// golden file was written by the TypeScript appliers they replaced, from these
// same cases, so a change here needs the goldens regenerated against that
// implementation (git history of `yamlMutations/sketchSugar.ts`), except the
// offset polygon rows, which `sketchSugarParity.test.ts` records as Rust-frozen.
// The polygon corners use plain arithmetic, so the seeded input is the same
// doubles on every runner.

import type { Mutation, PartDoc, Point } from '@/types/cad'
import { makePrng } from '@/utils/core/prng'

export interface SugarCase {
  name: string
  doc: PartDoc
  mutation: Extract<Mutation, {
    type: 'add_rect' | 'add_center_rect' | 'add_ngon' | 'add_three_point_arc' | 'apply_offset'
  }>
}

type Row = { id: string; kind: string; handles?: [number, number] }

function sketchDoc(entities: Row[], initial: Record<string, number[]>, constraints: unknown[] = []): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [{ id: 'sk', kind: 'sketch', entities, initial, constraints } as never],
  }
}

/** The sketch the draw sugar lands in: geometry to snap onto, and a
 *  constraint id an authored block may collide with. */
function drawBase(): PartDoc {
  return sketchDoc(
    [{ id: 'l1', kind: 'line' }, { id: 'c1', kind: 'circle' }, { id: 'p1', kind: 'point' }],
    { l1: [0, 0, 10, 0], c1: [20, 5, 3], p1: [-4, 6] },
    [{ id: 'k1', kind: 'horizontal', target: '$l1' }],
  )
}

const REFS = [
  undefined, undefined, null, '', '@builtin_origin', 'vertex:sk:l1:end', 'vertex:sk:l1:start',
  'vertex:sk:p1:xy', 'entity:sk:c1', 'entity:sk:l1',
]

export function sugarCases(seed = 20261206): SugarCase[] {
  const next = makePrng(seed)
  // Off-grid coordinates, so every stored number goes through the rounding.
  const coord = (span = 50) => (next() * 2 - 1) * span
  const pt = (span = 50): Point => [coord(span), coord(span)]
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]
  const maybe = () => next() < 0.5
  const cases: SugarCase[] = []

  for (let i = 0; i < 14; i++) {
    const p0 = pt()
    // Every fifth draw collapses one axis: the degenerate refusal.
    const p1: Point = i % 5 === 4 ? [p0[0], coord()] : pt()
    const authored = i % 4 === 1 ? ['ra', 'rb', 'rc', i % 8 === 1 ? 'k1' : 'rd'] : undefined
    cases.push({
      name: `rect ${i}`,
      doc: drawBase(),
      mutation: {
        type: 'add_rect', featureId: 'sk', p0, p1,
        p0Ref: pick(REFS), p1Ref: pick(REFS), dimensions: maybe(),
        ...(authored ? { entityIds: authored } : {}),
      },
    })
  }
  for (let i = 0; i < 12; i++) {
    const center = pt()
    const corner: Point = i % 6 === 5 ? [coord(), center[1]] : pt()
    cases.push({
      name: `center rect ${i}`,
      doc: drawBase(),
      mutation: {
        type: 'add_center_rect', featureId: 'sk', center, corner,
        centerRef: pick(REFS), cornerRef: pick(REFS), dimensions: maybe(),
        ...(i % 4 === 2 ? { entityIds: ['qa', 'qb', 'qc', 'qd', i % 8 === 2 ? 'qd' : 'qe'] } : {}),
      },
    })
  }
  for (let i = 0; i < 14; i++) {
    const sides = 3 + Math.floor(next() * 7) + (i % 3 === 0 ? 0.6 : 0)
    const n = Math.max(3, Math.floor(sides))
    const authored = i % 5 === 3
      ? [...Array.from({ length: n }, (_, k) => `g${k}`), i % 10 === 3 ? 'l1' : 'gc']
      : undefined
    cases.push({
      name: `ngon ${i}`,
      doc: drawBase(),
      mutation: {
        type: 'add_ngon', featureId: 'sk', center: pt(), corner: i === 13 ? [0, 0] : pt(), sides,
        centerRef: pick(REFS), cornerRef: pick(REFS), dimensions: maybe(),
        ...(authored ? { entityIds: authored } : {}),
        ...(i === 13 ? { center: [0, 0] as Point } : {}),
      },
    })
  }
  for (let i = 0; i < 16; i++) {
    const start = pt()
    let through = pt()
    let end = pt()
    if (i === 3) end = [start[0], start[1]]
    if (i === 7) through = [start[0] + 1e-7, start[1]]
    if (i === 11) through = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]
    cases.push({
      name: `three point arc ${i}`,
      doc: drawBase(),
      mutation: {
        type: 'add_three_point_arc', featureId: 'sk', start, through, end,
        startRef: pick(REFS), endRef: pick(REFS),
        ...(i % 6 === 2 ? { entityId: i === 8 ? 'c1' : 'arcA' } : {}),
      },
    })
  }

  // ─── offsets ───
  const distance = () => (next() * 2 - 1) * 4

  // A random convex polygon, as a coordinate-welded line chain, optionally
  // tied by explicit coincidents, wound either way. A corner is placed by the
  // half-angle parameter t = tan(theta/2), so the point is built with plain
  // arithmetic: Math.sin/cos differ in the last bit between runners, and a
  // seeded input has to be the same double on every host for the golden.
  for (let i = 0; i < 10; i++) {
    const n = 3 + Math.floor(next() * 5)
    const r = 10 + next() * 20
    const c = pt(20)
    // t in [-6, 6) keeps every corner angle inside one turn, and the jitter
    // keeps consecutive t distinct, so the ring is strictly convex in draw
    // order and the closing edge never wraps through the start.
    const tans = Array.from({ length: n }, (_, k) => (((k + next() * 0.6) / n) * 12) - 6)
    if (i % 2 === 1) tans.reverse()
    const corners = tans.map((t) => {
      const q = 1 + t * t
      return [c[0] + (r * (1 - t * t)) / q, c[1] + (r * (2 * t)) / q]
    })
    const ids = corners.map((_, k) => `e${k}`)
    const initial: Record<string, number[]> = {}
    ids.forEach((id, k) => {
      const a = corners[k], b = corners[(k + 1) % n]
      initial[id] = [a[0], a[1], b[0], b[1]]
    })
    const tied = i % 3 === 0
      ? ids.map((id, k) => ({ id: `t${k}`, kind: 'coincident', a: `$${id}end`, b: `$${ids[(k + 1) % n]}start` }))
      : []
    const open = i % 4 === 2
    const sourceIds = open ? ids.slice(0, n - 1) : ids
    cases.push({
      name: `offset polygon ${i}`,
      doc: sketchDoc(ids.map(id => ({ id, kind: 'line' })), initial, tied),
      mutation: { type: 'apply_offset', featureId: 'sk', sourceIds, distance: distance() },
    })
  }

  // A slot: two lines joined by two tangent half arcs.
  for (let i = 0; i < 4; i++) {
    const len = 10 + next() * 20, rad = 2 + next() * 5
    const [x, y] = pt(10)
    cases.push({
      name: `offset slot ${i}`,
      doc: sketchDoc(
        [{ id: 's1', kind: 'line' }, { id: 'a1', kind: 'arc' }, { id: 's2', kind: 'line' }, { id: 'a2', kind: 'arc' }],
        {
          s1: [x, y - rad, x + len, y - rad],
          a1: [x + len, y, rad, -90, 90],
          s2: [x + len, y + rad, x, y + rad],
          a2: [x, y, rad, 90, 270],
        },
        i % 2 === 0
          ? [
              { id: 'j1', kind: 'coincident', a: '$s1end', b: '$a1start' },
              { id: 'j2', kind: 'coincident', a: '$a1end', b: '$s2start' },
            ]
          : [],
      ),
      mutation: { type: 'apply_offset', featureId: 'sk', sourceIds: i === 3 ? ['s1', 'a1', 's2'] : ['s1', 'a1', 's2', 'a2'], distance: distance() },
    })
  }

  // Sharp line/arc and arc/arc corners: the curved miter, and its sweep guard.
  // A lens over the chord (-w, 0)..(w, 0): the top arc's centre sits k below
  // the chord and the bottom arc's k above, so every joint is sharp. Even
  // cases close it with the chord line (line/arc), odd ones with the bottom
  // arc (arc/arc); a long distance trips the sweep guard.
  for (let i = 0; i < 8; i++) {
    const w = 6 + next() * 6
    const k = next() * 8
    const R = Math.hypot(w, k)
    const theta = (Math.atan2(k, w) * 180) / Math.PI
    const closer: Row = i % 2 === 0 ? { id: 'b1', kind: 'line' } : { id: 'b1', kind: 'arc' }
    cases.push({
      name: `offset sharp lens ${i}`,
      doc: sketchDoc(
        [closer, { id: 'r1', kind: 'arc' }],
        {
          b1: i % 2 === 0 ? [-w, 0, w, 0] : [0, k, R, 180 + theta, 360 - theta],
          r1: [0, -k, R, theta, 180 - theta],
        },
      ),
      mutation: {
        type: 'apply_offset', featureId: 'sk', sourceIds: ['b1', 'r1'],
        distance: i >= 6 ? (i === 6 ? 9 : -9) : distance(),
      },
    })
  }

  // Mixed kinds (no side plan), a branch, duplicates and unknown ids.
  cases.push({
    name: 'offset mixed kinds',
    doc: sketchDoc(
      [
        { id: 'm1', kind: 'line' }, { id: 'm2', kind: 'circle' }, { id: 'm3', kind: 'spline' },
        { id: 'm4', kind: 'fit_spline', handles: [1, 0] }, { id: 'm5', kind: 'ellipse' }, { id: 'm6', kind: 'line' },
      ],
      {
        m1: [0, 0, 10, 0], m2: [5, 5, 2], m3: [10, 0, 12, 3, 14, 3, 16, 0],
        m4: [0, 0, 1, 1, 2, 0, 1, 0, 0.5, 0.5], m5: [0, 0, 4, 2, 0.3], m6: [3, 3, 3, 3],
      },
    ),
    mutation: { type: 'apply_offset', featureId: 'sk', sourceIds: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'nope'], distance: 1.25 },
  })
  cases.push({
    name: 'offset branch',
    doc: sketchDoc(
      [{ id: 'y1', kind: 'line' }, { id: 'y2', kind: 'line' }, { id: 'y3', kind: 'line' }],
      { y1: [0, 0, 10, 0], y2: [0, 0, 0, 10], y3: [0, 0, -7, -7] },
    ),
    mutation: { type: 'apply_offset', featureId: 'sk', sourceIds: ['y1', 'y2', 'y3'], distance: 0.75 },
  })
  cases.push({
    name: 'offset repeated source',
    doc: sketchDoc(
      [{ id: 'w1', kind: 'line' }, { id: 'w2', kind: 'line' }],
      { w1: [0, 0, 10, 0], w2: [10, 0, 10, 10] },
    ),
    mutation: { type: 'apply_offset', featureId: 'sk', sourceIds: ['w1', 'w2', 'w1'], distance: -2.5 },
  })
  cases.push({
    name: 'offset open line arc line chain',
    doc: sketchDoc(
      [{ id: 'o1', kind: 'line' }, { id: 'o2', kind: 'arc' }, { id: 'o3', kind: 'line' }],
      { o1: [0, 0, 10, 0], o2: [10, 5, 5, -90, 90], o3: [10, 10, 0, 10] },
    ),
    mutation: { type: 'apply_offset', featureId: 'sk', sourceIds: ['o3', 'o2', 'o1'], distance: 1.5 },
  })
  return cases
}
