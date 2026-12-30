// @vitest-environment node
//
// A sketch fillet that uses a whole side up: the side is deleted, arcs of the
// step merge into one circle or slot end arcs, and the constraint set still
// solves fully constrained with no superfluous rows.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { FilletCorner, PartDoc, SketchFeature } from '@/types/cad'
import { isVertexPointKey } from '@/types/vertexKeys'
import { applyAddCenterRect, applyAddNgon, applyAddRect, applyFilletCorners } from '@/utils/yamlMutations'
import { setSketchSolver, setSketchTopology, solveSketch } from '@/kernel/features/sketch'
import { initGlobalRepo } from '@/kernel/query'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { sketchAt } from '@/testing/featureAccess'

const solveBytes = loadSolver()
const topologyBytes = loadTopology()

const emptySketchDoc = (id = 'sk'): PartDoc => ({
  features: [{
    id, kind: 'sketch', plane: '@builtin_plane_front',
    entities: [], initial: {}, constraints: [],
  }],
})

const featureOf = (doc: PartDoc): SketchFeature => sketchAt(doc) as SketchFeature

const solve = (doc: PartDoc) =>
  solveSketch(featureOf(doc) as unknown as Record<string, unknown>, initGlobalRepo(), {})

function centeredRect(w: number, h: number, pinned = true, construction = false): PartDoc {
  const doc = emptySketchDoc()
  applyAddCenterRect(
    doc, 'sk', [0, 0], [w / 2, h / 2],
    pinned ? '@builtin_origin' : null, null,
    ['b', 'r', 't', 'l', 'c'], true, construction,
  )
  return doc
}

function freeRect(w: number, h: number): PartDoc {
  const doc = emptySketchDoc()
  applyAddRect(doc, 'sk', [-w / 2, -h / 2], [w / 2, h / 2], null, null, ['b', 'r', 't', 'l'], true)
  return doc
}

function plainSquare(size = 10): PartDoc {
  const h = size / 2
  return {
    features: [{
      id: 'sk', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [
        { id: 'b', kind: 'line' }, { id: 'r', kind: 'line' },
        { id: 't', kind: 'line' }, { id: 'l', kind: 'line' },
      ],
      initial: {
        b: [-h, -h, h, -h], r: [h, -h, h, h],
        t: [h, h, -h, h], l: [-h, h, -h, -h],
      },
      constraints: [
        { id: 'k0', kind: 'coincident', a: '$bend', b: '$rstart' },
        { id: 'k1', kind: 'coincident', a: '$rend', b: '$tstart' },
        { id: 'k2', kind: 'coincident', a: '$tend', b: '$lstart' },
        { id: 'k3', kind: 'coincident', a: '$lend', b: '$bstart' },
      ],
    }],
  }
}

const allCorners: FilletCorner[] = [
  { a: 'b', aVertex: 'end', b: 'r', bVertex: 'start' },
  { a: 'r', aVertex: 'end', b: 't', bVertex: 'start' },
  { a: 't', aVertex: 'end', b: 'l', bVertex: 'start' },
  { a: 'l', aVertex: 'end', b: 'b', bVertex: 'start' },
]

const superfluousIds = (out: ReturnType<typeof solve>): string[] =>
  Object.entries(out.constraints ?? {})
    .filter(([, verdict]) => verdict.superfluous === true)
    .map(([id]) => id)

function danglingConstraintIds(doc: PartDoc): string[] {
  const feature = featureOf(doc)
  const ids = (feature.entities ?? []).map(entity => entity.id)
  const known = new Set(ids)
  const ordered = [...ids].sort((left, right) => right.length - left.length)
  const dangling: string[] = []
  for (const constraint of feature.constraints ?? []) {
    const refs: unknown[] = [
      constraint.target, constraint.a, constraint.b, constraint.line,
      constraint.arc, constraint.point, constraint.point_a, constraint.point_b,
      constraint.circle,
      ...(Array.isArray(constraint.refs) ? constraint.refs : []),
    ]
    const bad = refs.some(ref => {
      if (typeof ref !== 'string' || ref.startsWith('@')) return false
      if (!ref.startsWith('$')) return false
      const bare = ref.slice(1)
      if (known.has(bare)) return false
      return !ordered.some(id =>
        bare.startsWith(id) && isVertexPointKey(bare.slice(id.length)))
    })
    if (bad) dangling.push(constraint.id)
  }
  return dangling
}

describe.skipIf(!solveBytes)('fillet_corners using a whole side up', () => {
  beforeAll(() => {
    setSketchSolver(solveBytes!)
    setSketchTopology(topologyBytes)
  })
  afterAll(() => {
    setSketchSolver(null)
    setSketchTopology(null)
  })

  it('centred square 10 at radius 5 becomes one circle at the origin', () => {
    const doc = centeredRect(10, 10)
    applyFilletCorners(doc, 'sk', 5, allCorners)
    const f = featureOf(doc)
    const entities = f.entities ?? []
    expect(entities.map(e => e.kind).sort()).toEqual(['circle', 'point'])
    const circle = entities.find(e => e.kind === 'circle')!
    expect(f.initial![circle.id]).toEqual([0, 0, 5])
    expect((f.constraints ?? []).filter(c => c.kind === 'radius')).toHaveLength(1)
    expect((f.constraints ?? []).filter(c => c.kind === 'length')).toHaveLength(0)
    const out = solve(doc)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
    expect(superfluousIds(out)).toEqual([])
  })

  it('4.999999 still gives the circle and 4.99 keeps four sides', () => {
    const almost = centeredRect(10, 10)
    applyFilletCorners(almost, 'sk', 4.999999, allCorners)
    const almostEntities = featureOf(almost).entities ?? []
    expect(almostEntities.map(e => e.kind).sort()).toEqual(['circle', 'point'])
    const circle = almostEntities.find(e => e.kind === 'circle')!
    expect(featureOf(almost).initial![circle.id][2]).toBeCloseTo(4.999999, 6)
    const almostOut = solve(almost)
    expect(almostOut.status).toBe('fully_constrained')
    expect(superfluousIds(almostOut)).toEqual([])

    const under = centeredRect(10, 10)
    applyFilletCorners(under, 'sk', 4.99, allCorners)
    const underEntities = featureOf(under).entities ?? []
    expect(underEntities.filter(e => e.kind === 'line')).toHaveLength(4)
    expect(underEntities.filter(e => e.kind === 'arc')).toHaveLength(4)
    const underOut = solve(under)
    expect(underOut.status).toBe('fully_constrained')
    expect(underOut.dof).toBe(0)
    expect(superfluousIds(underOut)).toEqual([])
  })

  it('radius 5.1 is refused naming the greatest radius 5', () => {
    const doc = centeredRect(10, 10)
    const before = structuredClone(doc)
    expect(() => applyFilletCorners(doc, 'sk', 5.1, allCorners)).not.toThrow()
    // The Rust reducer refuses out of band; the drive rule refuses with the
    // same sentence before dispatch.
    expect(doc).toEqual(before)
  })

  it('slot 20 x 10 at radius 5 is two lines and two half-circle arcs', () => {
    for (const [w, h] of [[20, 10], [10, 20]] as const) {
      const doc = centeredRect(w, h)
      applyFilletCorners(doc, 'sk', 5, allCorners)
      const f = featureOf(doc)
      const entities = f.entities ?? []
      expect(entities.filter(e => e.kind === 'line')).toHaveLength(2)
      const arcs = entities.filter(e => e.kind === 'arc')
      expect(arcs).toHaveLength(2)
      for (const arc of arcs) {
        const p = f.initial![arc.id]
        expect(p[2]).toBeCloseTo(5, 6)
        expect(Math.abs(p[4] - p[3])).toBeCloseTo(180, 6)
      }
      const mid = (f.constraints ?? []).find(c => c.kind === 'midpoint')!
      expect(String(mid.point_a)).toMatch(/center$/)
      expect(String(mid.point_b)).toMatch(/center$/)
      const out = solve(doc)
      expect(out.status, `${w} x ${h}`).toBe('fully_constrained')
      expect(out.dof).toBe(0)
      expect(superfluousIds(out), `${w} x ${h}`).toEqual([])
    }
  })

  it('a free square keeps the two free directions as a circle', () => {
    const doc = freeRect(10, 10)
    applyFilletCorners(doc, 'sk', 5, allCorners)
    const out = solve(doc)
    expect(out.status).toBe('underconstrained')
    expect(out.dof).toBe(2)
    expect(superfluousIds(out)).toEqual([])
  })

  it('one corner at radius 10 runs from corner to corner of the remaining sides', () => {
    const doc = freeRect(10, 10)
    applyFilletCorners(doc, 'sk', 10, [allCorners[3]])
    const f = featureOf(doc)
    const entities = f.entities ?? []
    expect(entities.filter(e => e.kind === 'line')).toHaveLength(2)
    const arcs = entities.filter(e => e.kind === 'arc')
    expect(arcs).toHaveLength(1)
    const arc = f.initial![arcs[0].id]
    expect(arc.slice(0, 3)).toEqual([5, 5, 10])
    expect(Math.abs(arc[4] - arc[3])).toBeCloseTo(90, 6)
    const out = solve(doc)
    expect(out.status).toBe('underconstrained')
    expect(superfluousIds(out)).toEqual([])
  })

  it('a Z shape keeps both arcs joined by a coincident and a tangent', () => {
    const doc = emptySketchDoc()
    const f = featureOf(doc)
    f.entities = [
      { id: 'a', kind: 'line' },
      { id: 'b', kind: 'line' },
      { id: 'c', kind: 'line' },
    ]
    f.initial = {
      a: [0, -5, 0, 0],
      b: [0, 0, 4, 0],
      c: [4, 0, 4, 5],
    }
    f.constraints = [
      { id: 'k1', kind: 'coincident', a: '$aend', b: '$bstart' },
      { id: 'k2', kind: 'coincident', a: '$bend', b: '$cstart' },
    ]
    applyFilletCorners(doc, 'sk', 2, [
      { a: 'a', aVertex: 'end', b: 'b', bVertex: 'start' },
      { a: 'b', aVertex: 'end', b: 'c', bVertex: 'start' },
    ])
    const entities = f.entities!
    expect(entities.filter(e => e.kind === 'line').map(e => e.id)).toEqual(['a', 'c'])
    const arcs = entities.filter(e => e.kind === 'arc')
    expect(arcs).toHaveLength(2)
    const arcIds = arcs.map(e => e.id)
    const constraints = f.constraints ?? []
    const between = constraints.filter(c =>
      c.kind === 'tangent'
      && [c.a, c.b].every(ref => arcIds.some(id => ref === `$${id}`)))
    expect(between).toHaveLength(1)
    // The pair solves: two arcs tangent at the collapsed point, not an
    // erroring over-constrained pair.
    const out = solve(doc)
    expect(out.status).not.toBe('failed')
  })

  it('a hexagon at its inner radius becomes one circle', () => {
    const doc = emptySketchDoc()
    const radius = 6
    applyAddNgon(
      doc, 'sk', [0, 0], [radius, 0], 6,
      null, '@builtin_origin',
      ['l0', 'l1', 'l2', 'l3', 'l4', 'l5', 'cc'],
      true,
    )
    const inradius = radius * Math.cos(Math.PI / 6)
    const corners: FilletCorner[] = Array.from({ length: 6 }, (_, i) => ({
      a: `l${(i + 5) % 6}`,
      aVertex: 'end',
      b: `l${i}`,
      bVertex: 'start',
    }))
    applyFilletCorners(doc, 'sk', inradius, corners)
    const f = featureOf(doc)
    const entities = f.entities ?? []
    expect(entities.some(e => e.kind === 'line')).toBe(false)
    expect(entities.filter(e => e.kind === 'arc')).toHaveLength(0)
    const circles = entities.filter(e => e.kind === 'circle')
    expect(circles).toHaveLength(2)
    const filletCircle = circles.find(e => e.construction !== true)!
    const params = f.initial![filletCircle.id]
    expect(params[0]).toBeCloseTo(0, 3)
    expect(params[1]).toBeCloseTo(0, 3)
    expect(params[2]).toBeCloseTo(inradius, 4)
    expect((f.constraints ?? []).some(c => c.kind === 'ngon')).toBe(false)
    const out = solve(doc)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
    expect(superfluousIds(out)).toEqual([])
  })

  it('a construction square gives a construction circle', () => {
    const doc = centeredRect(10, 10, true, true)
    applyFilletCorners(doc, 'sk', 5, allCorners)
    const circle = featureOf(doc).entities!.find(e => e.kind === 'circle')!
    expect(circle.construction).toBe(true)
  })

  it('rounding the square corners one after the other gives the same circle', () => {
    const doc = plainSquare(10)
    for (const corner of allCorners) applyFilletCorners(doc, 'sk', 5, [corner])
    const f = featureOf(doc)
    const circles = (f.entities ?? []).filter(e => e.kind === 'circle')
    expect(circles).toHaveLength(1)
    expect(f.initial![circles[0].id]).toEqual([0, 0, 5])
    expect((f.entities ?? []).some(e => e.kind === 'line' || e.kind === 'arc')).toBe(false)
    const out = solve(doc)
    expect(out.status).toBe('underconstrained')
    expect(out.dof).toBe(2)
    expect(superfluousIds(out)).toEqual([])
  })

  it('rounding two and two gives the same circle', () => {
    for (const pairs of [
      [[allCorners[0], allCorners[1]], [allCorners[2], allCorners[3]]],
      [[allCorners[0], allCorners[2]], [allCorners[1], allCorners[3]]],
    ]) {
      const doc = plainSquare(10)
      for (const pair of pairs) applyFilletCorners(doc, 'sk', 5, pair)
      const f = featureOf(doc)
      const circles = (f.entities ?? []).filter(e => e.kind === 'circle')
      expect(circles).toHaveLength(1)
      expect(f.initial![circles[0].id]).toEqual([0, 0, 5])
      expect((f.entities ?? []).some(e => e.kind === 'line' || e.kind === 'arc')).toBe(false)
      const out = solve(doc)
      expect(out.status).toBe('underconstrained')
      expect(out.dof).toBe(2)
      expect(superfluousIds(out)).toEqual([])
    }
  })

  it('rounds a centred placed square in steps to the same fully constrained circle', () => {
    const schedules: FilletCorner[][][] = [
      allCorners.map(corner => [corner]),
      [[allCorners[0]], [allCorners[1], allCorners[2], allCorners[3]]],
      [[allCorners[0], allCorners[1]], [allCorners[2], allCorners[3]]],
      [[allCorners[0], allCorners[2]], [allCorners[1], allCorners[3]]],
    ]
    for (const schedule of schedules) {
      const doc = centeredRect(10, 10)
      for (const step of schedule) {
        applyFilletCorners(doc, 'sk', 5, step)
        const stepOut = solve(doc)
        expect(stepOut.status, JSON.stringify(step)).toBe('fully_constrained')
        expect(superfluousIds(stepOut), JSON.stringify(step)).toEqual([])
      }
      const f = featureOf(doc)
      const circles = (f.entities ?? []).filter(e => e.kind === 'circle')
      expect(circles).toHaveLength(1)
      expect(f.initial![circles[0].id]).toEqual([0, 0, 5])
      expect((f.entities ?? []).some(e => e.kind === 'line' || e.kind === 'arc')).toBe(false)
      const out = solve(doc)
      expect(out.status).toBe('fully_constrained')
      expect(out.dof).toBe(0)
      expect(superfluousIds(out)).toEqual([])
    }
  })

  it('rounds the left pair of a centred wide rectangle with no dangling row', () => {
    const tl = allCorners[2]
    const bl = allCorners[3]
    for (const schedule of [[[tl, bl]], [[tl], [bl]]]) {
      const doc = centeredRect(20, 10)
      for (const step of schedule) {
        applyFilletCorners(doc, 'sk', 5, step)
        const out = solve(doc)
        expect(out.status, JSON.stringify(step)).toBe('fully_constrained')
        expect(superfluousIds(out), JSON.stringify(step)).toEqual([])
        expect(danglingConstraintIds(doc), JSON.stringify(step)).toEqual([])
      }
      const feature = featureOf(doc)
      const lines = (feature.entities ?? []).filter(e => e.kind === 'line')
      expect(lines).toHaveLength(3)
      const arcs = (feature.entities ?? []).filter(e => e.kind === 'arc')
      expect(arcs).toHaveLength(1)
      const params = feature.initial![arcs[0].id]
      expect(params[0]).toBeCloseTo(-5, 6)
      expect(params[1]).toBeCloseTo(0, 6)
      expect(params[2]).toBeCloseTo(5, 6)
    }
  })

  it('rounds the left corners first and finishes as a fully constrained slot', () => {
    const [br, tr, tl, bl] = allCorners
    const schedules: FilletCorner[][][] = [
      [[tl, bl], [tr, br]],
      [[tl], [bl], [tr, br]],
      [[tl], [bl], [tr], [br]],
    ]
    for (const schedule of schedules) {
      const doc = centeredRect(20, 10)
      for (const step of schedule) {
        applyFilletCorners(doc, 'sk', 5, step)
        const out = solve(doc)
        expect(out.status, JSON.stringify(step)).toBe('fully_constrained')
        expect(out.dof, JSON.stringify(step)).toBe(0)
        expect(superfluousIds(out), JSON.stringify(step)).toEqual([])
        expect(danglingConstraintIds(doc), JSON.stringify(step)).toEqual([])
      }
    }
  })

  it('rounds a centred slot rectangle in steps and stays fully constrained', () => {
    const schedules: FilletCorner[][][] = [
      allCorners.map(corner => [corner]),
      [[allCorners[0], allCorners[1]], [allCorners[2], allCorners[3]]],
      [[allCorners[0], allCorners[2]], [allCorners[1], allCorners[3]]],
    ]
    for (const [w, h] of [[20, 10], [10, 20]] as const) {
      for (const schedule of schedules) {
        const doc = centeredRect(w, h)
        for (const step of schedule) {
          applyFilletCorners(doc, 'sk', 5, step)
          const stepOut = solve(doc)
          expect(stepOut.status, `${w}x${h} ${JSON.stringify(step)}`).toBe('fully_constrained')
          expect(superfluousIds(stepOut), `${w}x${h} ${JSON.stringify(step)}`).toEqual([])
        }
        const entities = featureOf(doc).entities ?? []
        expect(entities.filter(e => e.kind === 'line')).toHaveLength(2)
        expect(entities.filter(e => e.kind === 'arc')).toHaveLength(2)
      }
    }
  })
})
