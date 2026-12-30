// @vitest-environment node
//
// The piece rewrites (split, trim, extend, fillet) write the document in Rust
// (part-core `sketch/{split,trim,extend,fillet}.rs`), while the tools' hover
// and the drive's value rules still plan the same step with the TypeScript
// planners before dispatch. The two must refuse the same steps with the same
// sentence and, on an accepted step, write the geometry the TypeScript plan
// computed, or the editor and a drive step disagree about one pick. This sweeps
// a table of accepted and refused steps over one fixture through both.

import { describe, expect, it } from 'vitest'
import type { FilletCorner, Mutation, PartConstraint, PartDoc, SketchFeature } from '@/types/cad'
import { applyPortedMutationReport } from '@/session/partMutationBridge'
import { CONSTRAINTS } from '@/registry/constraintRegistry'
import {
  applyAddCenterRect,
  applyAddNgon,
  planExtendEntity,
  planFilletCorners,
  planSplitEntity,
  planTrimEntity,
} from '@/utils/yamlMutations'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'
import { sketchAt } from '@/testing/featureAccess'

function fixture(): PartDoc {
  const constraints: PartConstraint[] = [
    { id: 'j1', kind: 'coincident', a: '$bend', b: '$rstart' },
    { id: 'h1', kind: 'horizontal', target: '$b' },
    { id: 'v1', kind: 'vertical', target: '$r' },
    { id: 'len', kind: 'length', target: '$b', value: 20 },
    { id: 'eq', kind: 'equal_length', a: '$t', b: '$w' },
    { id: 'pc', kind: 'coincident', a: '$p', b: '$c' },
    { id: 'fx', kind: 'fixed', target: '$fixedline' },
    { id: 'g1', kind: 'group', refs: ['$grouped'] },
    { id: 'arcr', kind: 'radius', target: '$arc', value: 5 },
  ]
  return makeDoc(makeSketch('sk', {
    entities: [
      { id: 'b', kind: 'line' },
      { id: 'r', kind: 'line' },
      { id: 't', kind: 'line' },
      { id: 'w', kind: 'line' },
      { id: 'c', kind: 'circle' },
      { id: 'p', kind: 'point' },
      { id: 'arc', kind: 'arc' },
      { id: 'sp', kind: 'spline' },
      { id: 'el', kind: 'ellipse' },
      { id: 'fixedline', kind: 'line' },
      { id: 'grouped', kind: 'line' },
      { id: 'cut1', kind: 'line' },
      { id: 'cut2', kind: 'line' },
      { id: 'wall', kind: 'line' },
    ],
    initial: {
      b: [0, 0, 20, 0],
      r: [20, 0, 20, 10],
      t: [0, 30, 7, 30],
      w: [0, 40, 5, 44],
      c: [50, 0, 5],
      p: [55, 0],
      arc: [80, 0, 5, 0, 120],
      sp: [100, 0, 103, 5, 107, 5, 110, 0],
      el: [130, 0, 6, 3, 15],
      fixedline: [0, 60, 10, 60],
      grouped: [0, 70, 10, 70],
      cut1: [4, -3, 4, 3],
      cut2: [12, -3, 12, 3],
      wall: [30, -5, 30, 50],
    },
    constraints,
  }))
}

const featureOf = (doc: PartDoc): SketchFeature => sketchAt(doc) as SketchFeature

type PlanAnswer = { reason: string } | { accepted: true; pieces?: number[][] }

function tsAnswer(doc: PartDoc, m: Mutation): PlanAnswer {
  const feature = featureOf(doc)
  switch (m.type) {
    case 'split_entity': {
      const plan = planSplitEntity(feature, m.entityId, m.at)
      return 'reason' in plan ? { reason: plan.reason } : { accepted: true, pieces: plan.pieces.map(p => p.params) }
    }
    case 'trim_entity': {
      const plan = planTrimEntity(feature, m.entityId, m.from, m.to)
      if ('reason' in plan) return { reason: plan.reason }
      if (plan.kind === 'delete') return { accepted: true }
      return { accepted: true, pieces: plan.rewrite.pieces.filter(p => p.kept).map(p => p.params) }
    }
    case 'extend_entity': {
      const plan = planExtendEntity(feature, m.entityId, m.end, m.to, m.by)
      return 'reason' in plan ? { reason: plan.reason } : { accepted: true, pieces: [plan.params] }
    }
    case 'fillet_corners': {
      const plan = planFilletCorners(feature, m.radius, m.corners)
      return 'reason' in plan ? { reason: plan.reason } : { accepted: true, pieces: plan.corners.map(c => [...c.arc]) }
    }
    default:
      throw new Error(`not a piece rewrite: ${m.type}`)
  }
}

const STEPS: Mutation[] = [
  // split
  { type: 'split_entity', featureId: 'sk', entityId: 'b', at: [[5, 0]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'b', at: [[5, 0], [15, 0]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'b', at: [[5, 0.25]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'b', at: [[0, 0]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'b', at: [[25, 0]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'b', at: [[5, 0], [5.000001, 0]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'b', at: [] },
  { type: 'split_entity', featureId: 'sk', entityId: 'c', at: [[55, 0], [50, 5]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'c', at: [[55, 0]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'arc', at: [[80 + 5 * Math.cos(Math.PI / 3), 5 * Math.sin(Math.PI / 3)]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'sp', at: [[105, 3.75]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'el', at: [[136, 0]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'p', at: [[55, 0]] },
  { type: 'split_entity', featureId: 'sk', entityId: 't', at: [[3, 30]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'fixedline', at: [[5, 60]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'grouped', at: [[5, 70]] },
  { type: 'split_entity', featureId: 'sk', entityId: 'nope', at: [[5, 70]] },
  // trim
  { type: 'trim_entity', featureId: 'sk', entityId: 'b', from: { at: [4, 0], by: 'cut1' }, to: { at: [12, 0], by: 'cut2' } },
  { type: 'trim_entity', featureId: 'sk', entityId: 'b', from: null, to: { at: [4, 0], by: 'cut1' } },
  { type: 'trim_entity', featureId: 'sk', entityId: 'b', from: { at: [12, 0], by: 'cut2' }, to: null },
  { type: 'trim_entity', featureId: 'sk', entityId: 'b', from: { at: [12, 0], by: 'cut2' }, to: { at: [4, 0], by: 'cut1' } },
  { type: 'trim_entity', featureId: 'sk', entityId: 'b', from: { at: [4, 0.5], by: 'cut1' }, to: null },
  { type: 'trim_entity', featureId: 'sk', entityId: 'b', from: { at: [4, 0], by: 'ghost' }, to: null },
  { type: 'trim_entity', featureId: 'sk', entityId: 'b', from: null, to: null },
  { type: 'trim_entity', featureId: 'sk', entityId: 'c', from: { at: [55, 0], by: null }, to: { at: [50, 5], by: null } },
  { type: 'trim_entity', featureId: 'sk', entityId: 'c', from: { at: [55, 0], by: null }, to: null },
  { type: 'trim_entity', featureId: 'sk', entityId: 'el', from: { at: [136, 0], by: null }, to: null },
  { type: 'trim_entity', featureId: 'sk', entityId: 'fixedline', from: { at: [5, 60], by: null }, to: null },
  { type: 'trim_entity', featureId: 'sk', entityId: 'p', from: null, to: null },
  // extend
  { type: 'extend_entity', featureId: 'sk', entityId: 't', end: 'end', to: [30, 30], by: 'wall' },
  { type: 'extend_entity', featureId: 'sk', entityId: 't', end: 'start', to: [30, 30], by: 'wall' },
  { type: 'extend_entity', featureId: 'sk', entityId: 't', end: 'end', to: [30, 31], by: 'wall' },
  { type: 'extend_entity', featureId: 'sk', entityId: 't', end: 'end', to: [30, 30], by: 'ghost' },
  { type: 'extend_entity', featureId: 'sk', entityId: 't', end: 'end', to: [30, 30], by: 't' },
  { type: 'extend_entity', featureId: 'sk', entityId: 'b', end: 'end', to: [30, 0], by: 'wall' },
  { type: 'extend_entity', featureId: 'sk', entityId: 'b', end: 'start', to: [-5, 0], by: 'cut1' },
  { type: 'extend_entity', featureId: 'sk', entityId: 'c', end: 'end', to: [30, 0], by: 'wall' },
  { type: 'extend_entity', featureId: 'sk', entityId: 'sp', end: 'end', to: [30, 0], by: 'wall' },
  { type: 'extend_entity', featureId: 'sk', entityId: 'arc', end: 'end', to: [75, 0], by: 'c' },
  { type: 'extend_entity', featureId: 'sk', entityId: 'w', end: 'end', to: [30, 64], by: 'wall' },
  // fillet
  { type: 'fillet_corners', featureId: 'sk', radius: 2, corners: [{ a: 'b', aVertex: 'end', b: 'r', bVertex: 'start' }] },
  { type: 'fillet_corners', featureId: 'sk', radius: 12, corners: [{ a: 'b', aVertex: 'end', b: 'r', bVertex: 'start' }] },
  { type: 'fillet_corners', featureId: 'sk', radius: 2, corners: [{ a: 'b', aVertex: 'start', b: 'r', bVertex: 'start' }] },
  { type: 'fillet_corners', featureId: 'sk', radius: 2, corners: [{ a: 'b', aVertex: 'end', b: 'b', bVertex: 'start' }] },
  { type: 'fillet_corners', featureId: 'sk', radius: 2, corners: [{ a: 'b', aVertex: 'end', b: 'arc', bVertex: 'start' }] },
  { type: 'fillet_corners', featureId: 'sk', radius: 2, corners: [{ a: 'b', aVertex: 'end', b: 'ghost', bVertex: 'start' }] },
  { type: 'fillet_corners', featureId: 'sk', radius: 2, corners: [] },
  {
    type: 'fillet_corners', featureId: 'sk', radius: 2, corners: [
      { a: 'b', aVertex: 'end', b: 'r', bVertex: 'start' },
      { a: 'r', aVertex: 'start', b: 'b', bVertex: 'end' },
    ],
  },
]

// extend reads the registry's dimensional category to tell a dimension on the
// moved end (refused by that name) from any other statement there; the Rust
// reducer carries its own list, so every registry kind is swept against it.
describe('extend_entity names a held end by the same constraint category', () => {
  for (const { kind } of CONSTRAINTS) {
    it(`a ${kind} on the moved end`, () => {
      const doc = fixture()
      featureOf(doc).constraints!.push({ id: 'held', kind, a: '$tend', value: 1 } as PartConstraint)
      const step: Mutation = { type: 'extend_entity', featureId: 'sk', entityId: 't', end: 'end', to: [30, 30], by: 'wall' }
      const ts = tsAnswer(doc, step)
      const report = applyPortedMutationReport(doc, step) as { refused?: string }
      expect(report.refused).toBe('reason' in ts ? ts.reason : undefined)
    })
  }
})

describe('piece rewrite parity: midpoint rewrite on non-parallel corner lines', () => {
  it('refuses the same midpoint row in both planners', () => {
    const doc = makeDoc(makeSketch('sk', {
      entities: [
        { id: 'a', kind: 'line' },
        { id: 'b', kind: 'line' },
        { id: 'c', kind: 'line' },
        { id: 'p', kind: 'point' },
      ],
      initial: {
        a: [0, 0, 10, 0], b: [10, 0, 10, 10], c: [10, 0, 10, -5], p: [10, 5],
      },
      constraints: [
        { id: 'j', kind: 'coincident', a: '$aend', b: '$bstart' },
        { id: 'mid', kind: 'midpoint', point_a: '$aend', point_b: '$bend', point: '$pxy' },
      ],
    }))
    const corners = [{
      a: 'a', aVertex: 'end' as const, b: 'b', bVertex: 'start' as const, side: 'convex' as const,
    }]
    const step: Mutation = {
      type: 'fillet_corners', featureId: 'sk', radius: 2, corners,
    }
    const plan = planFilletCorners(featureOf(doc), 2, corners)
    expect('reason' in plan).toBe(true)
    if (!('reason' in plan)) return
    expect(plan.reason).toContain('constraint "mid" (midpoint)')
    const before = structuredClone(doc)
    const report = applyPortedMutationReport(doc, step) as { refused?: string }
    expect(report.refused).toBe(plan.reason)
    expect(doc).toEqual(before)
  })

  it('names the same trimmed endpoint when a line midpoint loses both ends', () => {
    const doc = makeDoc(makeSketch('sk', {
      entities: [
        { id: 'a', kind: 'line' },
        { id: 'b', kind: 'line' },
        { id: 'c', kind: 'line' },
        { id: 'p', kind: 'point' },
      ],
      initial: {
        a: [0, 0, 10, 0], b: [0, 0, 1, Math.sqrt(3)], c: [10, 0, 10, 5], p: [5, 0],
      },
      constraints: [
        { id: 'j1', kind: 'coincident', a: '$astart', b: '$bstart' },
        { id: 'j2', kind: 'coincident', a: '$aend', b: '$cstart' },
        { id: 'mid', kind: 'midpoint', line: '$a', point: '$pxy' },
      ],
    }))
    const corners = [
      { a: 'a', aVertex: 'start' as const, b: 'b', bVertex: 'start' as const, side: 'convex' as const },
      { a: 'a', aVertex: 'end' as const, b: 'c', bVertex: 'start' as const, side: 'convex' as const },
    ]
    const step: Mutation = {
      type: 'fillet_corners', featureId: 'sk', radius: 1, corners,
    }
    const plan = planFilletCorners(featureOf(doc), 1, corners)
    expect('reason' in plan).toBe(true)
    if (!('reason' in plan)) return
    expect(plan.reason).toContain('constraint "mid" (midpoint)')
    expect(plan.reason).toContain('"a:end"')
    const before = structuredClone(doc)
    const report = applyPortedMutationReport(doc, step) as { refused?: string }
    expect(report.refused).toBe(plan.reason)
    expect(doc).toEqual(before)
  })
})

describe('piece rewrite parity: the Rust reducer and the TypeScript planner', () => {
  for (const step of STEPS) {
    it(`${step.type} ${JSON.stringify(step).slice(0, 160)}`, () => {
      const doc = fixture()
      const ts = tsAnswer(doc, step)
      const before = structuredClone(doc)
      const report = applyPortedMutationReport(doc, step) as { refused?: string }
      if ('reason' in ts) {
        expect(report.refused).toBe(ts.reason)
        expect(doc).toEqual(before)
        return
      }
      expect(report.refused).toBeUndefined()
      if (ts.pieces === undefined) return
      const initial = featureOf(doc).initial ?? {}
      const written = Object.values(initial)
      // Every block the TypeScript plan computed is a block the reducer wrote.
      for (const params of ts.pieces) expect(written).toContainEqual(params)
    })
  }
})

describe('fillet full-side planner parity', () => {
  const square = (): PartDoc => makeDoc(makeSketch('sk', {
    entities: [
      { id: 'b', kind: 'line' }, { id: 'r', kind: 'line' },
      { id: 't', kind: 'line' }, { id: 'l', kind: 'line' },
    ],
    initial: {
      b: [-5, -5, 5, -5], r: [5, -5, 5, 5],
      t: [5, 5, -5, 5], l: [-5, 5, -5, -5],
    },
    constraints: [
      { id: 'k0', kind: 'coincident', a: '$bend', b: '$rstart' },
      { id: 'k1', kind: 'coincident', a: '$rend', b: '$tstart' },
      { id: 'k2', kind: 'coincident', a: '$tend', b: '$lstart' },
      { id: 'k3', kind: 'coincident', a: '$lend', b: '$bstart' },
    ],
  }))
  const corners: FilletCorner[] = [
    { a: 'b', aVertex: 'end', b: 'r', bVertex: 'start' },
    { a: 'r', aVertex: 'end', b: 't', bVertex: 'start' },
    { a: 't', aVertex: 'end', b: 'l', bVertex: 'start' },
    { a: 'l', aVertex: 'end', b: 'b', bVertex: 'start' },
  ]

  for (const radius of [4.99, 4.999999, 5, 5.1, 5.00002]) {
    it(`accepts or refuses radius ${radius} identically`, () => {
      const doc = square()
      const step: Mutation = {
        type: 'fillet_corners', featureId: 'sk', radius, corners,
      }
      const ts = tsAnswer(doc, step)
      const before = structuredClone(doc)
      const report = applyPortedMutationReport(doc, step) as { refused?: string }
      expect(report.refused).toBe('reason' in ts ? ts.reason : undefined)
      if ('reason' in ts) expect(doc).toEqual(before)
    })
  }

  it('refuses a deleted-side distance in both planners with the same sentence', () => {
    const doc = square()
    featureOf(doc).constraints!.push({
      id: 'k_dist', kind: 'line_distance', a: '$b', b: '$t', value: 10,
    } as PartConstraint)
    const step: Mutation = {
      type: 'fillet_corners', featureId: 'sk', radius: 5, corners,
    }
    const ts = tsAnswer(doc, step)
    const report = applyPortedMutationReport(doc, step) as { refused?: string }
    expect(report.refused).toBe('reason' in ts ? ts.reason : undefined)
    expect(report.refused).toContain('"k_dist"')
  })

  it('accepts each sequential centred-square corner in both planners', () => {
    const doc = makeDoc(makeSketch('sk', { entities: [], initial: {}, constraints: [] }))
    applyAddCenterRect(doc, 'sk', [0, 0], [5, 5], '@builtin_origin', null, ['b', 'r', 't', 'l', 'c'], true)
    for (const corner of corners) {
      const step: Mutation = {
        type: 'fillet_corners', featureId: 'sk', radius: 5, corners: [corner],
      }
      const ts = tsAnswer(doc, step)
      const report = applyPortedMutationReport(doc, step) as { refused?: string }
      expect(report.refused).toBe('reason' in ts ? ts.reason : undefined)
      expect(report.refused).toBeUndefined()
    }
  })

  it('accepts wide and tall slot fillets in both planners', () => {
    for (const [w, h] of [[20, 10], [10, 20]] as const) {
      const doc = makeDoc(makeSketch('sk', { entities: [], initial: {}, constraints: [] }))
      applyAddCenterRect(
        doc, 'sk', [0, 0], [w / 2, h / 2], '@builtin_origin', null,
        ['b', 'r', 't', 'l', 'c'], true,
      )
      const step: Mutation = {
        type: 'fillet_corners', featureId: 'sk', radius: 5, corners,
      }
      const ts = tsAnswer(doc, step)
      const report = applyPortedMutationReport(doc, step) as { refused?: string }
      expect(report.refused).toBe('reason' in ts ? ts.reason : undefined)
      expect(report.refused).toBeUndefined()
    }
  })

  it('carries the hexagon circle placement or refuses it identically', () => {
    const build = (): PartDoc => {
      const doc = makeDoc(makeSketch('sk', { entities: [], initial: {}, constraints: [] }))
      applyAddNgon(
        doc, 'sk', [0, 0], [6, 0], 6, null, '@builtin_origin',
        ['l0', 'l1', 'l2', 'l3', 'l4', 'l5', 'cc'], true,
      )
      return doc
    }
    const hexCorners: FilletCorner[] = Array.from({ length: 6 }, (_, i) => ({
      a: `l${(i + 5) % 6}`, aVertex: 'end', b: `l${i}`, bVertex: 'start',
    }))
    const inradius = 6 * Math.cos(Math.PI / 6)
    const accepted = build()
    const acceptedStep: Mutation = {
      type: 'fillet_corners', featureId: 'sk', radius: inradius, corners: hexCorners,
    }
    const ts = tsAnswer(accepted, acceptedStep)
    const report = applyPortedMutationReport(accepted, acceptedStep) as { refused?: string }
    expect(report.refused).toBe('reason' in ts ? ts.reason : undefined)
    expect(report.refused).toBeUndefined()

    const broken = build()
    const ngon = featureOf(broken).constraints!.find(c => c.kind === 'ngon')!
    delete ngon.circle
    const tsBroken = tsAnswer(broken, acceptedStep)
    const before = structuredClone(broken)
    const brokenReport = applyPortedMutationReport(broken, acceptedStep) as { refused?: string }
    expect('reason' in tsBroken).toBe(true)
    expect(brokenReport.refused).toBe('reason' in tsBroken ? tsBroken.reason : undefined)
    expect(brokenReport.refused).toContain('(ngon)')
    expect(broken).toEqual(before)
  })

  it('agrees on signed line_distance rows naming a deleted side', () => {
    const axisDoc = makeDoc(makeSketch('sk', {
      entities: [
        { id: 'a', kind: 'line' }, { id: 'b', kind: 'line' },
        { id: 'c', kind: 'line' }, { id: 'p', kind: 'point' },
      ],
      initial: { a: [0, -5, 0, 0], b: [0, 0, 2, 0], c: [2, 0, 2, 5], p: [1, 1] },
      constraints: [
        { id: 'j1', kind: 'coincident', a: '$aend', b: '$bstart' },
        { id: 'j2', kind: 'coincident', a: '$bend', b: '$cstart' },
        { id: 'k_axis', kind: 'line_distance', a: '$b', b: '$pxy', value: 1, sign: 1 },
      ],
    }))
    const axisStep: Mutation = {
      type: 'fillet_corners', featureId: 'sk', radius: 1,
      corners: [
        { a: 'a', aVertex: 'end', b: 'b', bVertex: 'start' },
        { a: 'b', aVertex: 'end', b: 'c', bVertex: 'start' },
      ],
    }
    const axisTs = tsAnswer(axisDoc, axisStep)
    const axisReport = applyPortedMutationReport(axisDoc, axisStep) as { refused?: string }
    expect('reason' in axisTs).toBe(false)
    expect(axisReport.refused).toBeUndefined()

    const diagonalDoc = makeDoc(makeSketch('sk', {
      entities: [
        { id: 'a', kind: 'line' }, { id: 'b', kind: 'line' },
        { id: 'c', kind: 'line' }, { id: 'p', kind: 'point' },
      ],
      initial: {
        a: [4, -3, 0, 0], b: [0, 0, 3, 4], c: [3, 4, 7, 1], p: [0, 0],
      },
      constraints: [
        { id: 'j1', kind: 'coincident', a: '$aend', b: '$bstart' },
        { id: 'j2', kind: 'coincident', a: '$bend', b: '$cstart' },
        { id: 'k_diag', kind: 'line_distance', a: '$b', b: '$pxy', value: 1, sign: 1 },
      ],
    }))
    const diagonalStep: Mutation = {
      type: 'fillet_corners', featureId: 'sk', radius: 2.5,
      corners: [
        { a: 'a', aVertex: 'end', b: 'b', bVertex: 'start' },
        { a: 'b', aVertex: 'end', b: 'c', bVertex: 'start' },
      ],
    }
    const diagonalTs = tsAnswer(diagonalDoc, diagonalStep)
    const diagonalBefore = structuredClone(diagonalDoc)
    const diagonalReport = applyPortedMutationReport(diagonalDoc, diagonalStep) as { refused?: string }
    expect('reason' in diagonalTs).toBe(true)
    expect(diagonalReport.refused).toBe('reason' in diagonalTs ? diagonalTs.reason : undefined)
    expect(diagonalReport.refused).toContain('"k_diag"')
    expect(diagonalDoc).toEqual(diagonalBefore)
  })

  it('refuses an ngon whose circle arc is consumed by the step in both planners', () => {
    const doc = makeDoc(makeSketch('sk', { entities: [], initial: {}, constraints: [] }))
    applyAddCenterRect(
      doc, 'sk', [0, 0], [5, 5], '@builtin_origin', null,
      ['b', 'r', 't', 'l', 'c'], true,
    )
    const firstStep: Mutation = {
      type: 'fillet_corners', featureId: 'sk', radius: 5,
      corners: [corners[0], corners[2]],
    }
    const firstReport = applyPortedMutationReport(doc, firstStep) as { refused?: string }
    expect(firstReport.refused).toBeUndefined()
    const arcs = featureOf(doc).entities!.filter(entity => entity.kind === 'arc')
    expect(arcs).toHaveLength(2)
    featureOf(doc).constraints!.push({
      id: 'ngon_arc', kind: 'ngon', refs: ['$b', '$r', '$t', '$l'], circle: `$${arcs[1].id}`,
    } as PartConstraint)
    const secondStep: Mutation = {
      type: 'fillet_corners', featureId: 'sk', radius: 5,
      corners: [corners[1], corners[3]],
    }
    const ts = tsAnswer(doc, secondStep)
    const before = structuredClone(doc)
    const report = applyPortedMutationReport(doc, secondStep) as { refused?: string }
    expect('reason' in ts).toBe(true)
    expect(report.refused).toBe('reason' in ts ? ts.reason : undefined)
    expect(report.refused).toContain('"ngon_arc"')
    expect(doc).toEqual(before)
  })

  it('drops angle, refuses concentric and drops driven deleted-side rows alike', () => {
    const build = (extra: PartConstraint): PartDoc => makeDoc(makeSketch('sk', {
      entities: [
        { id: 'a', kind: 'line' }, { id: 'b', kind: 'line' },
        { id: 'c', kind: 'line' }, { id: 'k', kind: 'circle' },
      ],
      initial: {
        a: [0, -5, 0, 0], b: [0, 0, 2, 0], c: [2, 0, 2, 5], k: [0, 0, 1],
      },
      constraints: [
        { id: 'j1', kind: 'coincident', a: '$aend', b: '$bstart' },
        { id: 'j2', kind: 'coincident', a: '$bend', b: '$cstart' },
        extra,
      ],
    }))
    const step: Mutation = {
      type: 'fillet_corners', featureId: 'sk', radius: 1,
      corners: [
        { a: 'a', aVertex: 'end', b: 'b', bVertex: 'start' },
        { a: 'b', aVertex: 'end', b: 'c', bVertex: 'start' },
      ],
    }
    const angleDoc = build({ id: 'ang', kind: 'angle', a: '$a', b: '$b', value: 90 })
    expect(tsAnswer(angleDoc, step)).toMatchObject({ accepted: true })
    const angleReport = applyPortedMutationReport(angleDoc, step) as { refused?: string }
    expect(angleReport.refused).toBeUndefined()
    expect(featureOf(angleDoc).constraints!.some(c => c.id === 'ang')).toBe(false)

    const concentricDoc = build({ id: 'conc', kind: 'concentric', a: '$b', b: '$k' })
    const concentricTs = tsAnswer(concentricDoc, step)
    const concentricBefore = structuredClone(concentricDoc)
    const concentricReport = applyPortedMutationReport(concentricDoc, step) as { refused?: string }
    expect('reason' in concentricTs).toBe(true)
    expect(concentricReport.refused).toBe('reason' in concentricTs ? concentricTs.reason : undefined)
    expect(concentricReport.refused).toContain('"conc"')
    expect(concentricDoc).toEqual(concentricBefore)

    const drivenDoc = build({
      id: 'dd', kind: 'line_distance', a: '$b', b: '$aend',
      value: 1, sign: 1, driven: true,
    })
    featureOf(drivenDoc).constraints!.push({
      id: 'cd', kind: 'concentric', a: '$b', b: '$k', driven: true,
    })
    expect(tsAnswer(drivenDoc, step)).toMatchObject({ accepted: true })
    const drivenReport = applyPortedMutationReport(drivenDoc, step) as { refused?: string }
    expect(drivenReport.refused).toBeUndefined()
    expect(featureOf(drivenDoc).constraints!.some(c => c.id === 'dd' || c.id === 'cd')).toBe(false)
  })

  it('refuses a driving dock on a deleted side in both planners', () => {
    const doc = makeDoc(makeSketch('sk', {
      entities: [
        { id: 'a', kind: 'line' }, { id: 'b', kind: 'line' }, { id: 'c', kind: 'line' },
      ],
      initial: { a: [0, -5, 0, 0], b: [0, 0, 2, 0], c: [2, 0, 2, 5] },
      constraints: [
        { id: 'j1', kind: 'coincident', a: '$aend', b: '$bstart' },
        { id: 'j2', kind: 'coincident', a: '$bend', b: '$cstart' },
        { id: 'd_del', kind: 'dock', point: '$b', host: 'j1' },
      ],
    }))
    const step: Mutation = {
      type: 'fillet_corners', featureId: 'sk', radius: 1,
      corners: [
        { a: 'a', aVertex: 'end', b: 'b', bVertex: 'start' },
        { a: 'b', aVertex: 'end', b: 'c', bVertex: 'start' },
      ],
    }
    const ts = tsAnswer(doc, step)
    const before = structuredClone(doc)
    const report = applyPortedMutationReport(doc, step) as { refused?: string }
    expect('reason' in ts).toBe(true)
    expect(report.refused).toBe('reason' in ts ? ts.reason : undefined)
    expect(report.refused).toContain('"d_del"')
    expect(report.refused).toContain('(dock)')
    expect(doc).toEqual(before)
  })

  it('refuses an unevaluable midpoint point in both planners with the same sentence', () => {
    const doc = makeDoc(makeSketch('sk', {
      entities: [
        { id: 'a', kind: 'line' }, { id: 'b', kind: 'line' }, { id: 'p', kind: 'point' },
      ],
      initial: { a: [0, 0, 10, 0], b: [10, 0, 10, 10], p: [5, 0] },
      constraints: [
        { id: 'j', kind: 'coincident', a: '$aend', b: '$bstart' },
        { id: 'mid', kind: 'midpoint', line: '$a', point: '$ghostxy' },
      ],
    }))
    const step: Mutation = {
      type: 'fillet_corners', featureId: 'sk', radius: 2,
      corners: [{ a: 'a', aVertex: 'end', b: 'b', bVertex: 'start' }],
    }
    const ts = tsAnswer(doc, step)
    const before = structuredClone(doc)
    const report = applyPortedMutationReport(doc, step) as { refused?: string }
    expect('reason' in ts).toBe(true)
    expect(report.refused).toBe('reason' in ts ? ts.reason : undefined)
    expect(report.refused).toContain('"mid"')
    expect(doc).toEqual(before)
  })
})
