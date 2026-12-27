// @vitest-environment node
//
// The rule of the sketch cleanup: it never changes the sketch's shape, status
// or degrees of freedom. Every case solves with the real Rust solver, derives
// the plan the menu derives, applies the real mutation and solves again. A
// source query never resolves here (the repo is dead), so each projection is a
// broken one; the reported document with live sources is in
// sketchCleanupReal.test.ts.
//
// Skips when the gitignored pkg-node build is absent (run `just wasm`).

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { solveSketch, setSketchSolver, resetSketchSolver, type SketchResult } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { initGlobalRepo } from '../../query'
import { applyPortedMutation } from '@/session/partMutationBridge'
import {
  applyGeometryToFeature, danglingCleanupPlan, hasDanglingContentInDoc, shouldBakeSketchGeometry,
} from '@/utils/yamlMutations/solveResult'
import { round } from '@/utils/yamlMutations/helpers'
import { makePrng } from '@/utils/core/prng'
import { partSpecFromText } from '@/utils/partExport'
import { featureById } from '@/testing/featureAccess'
import type { PartConstraint, PartDoc, Topology } from '@/types/cad'

const solveBytes = loadSolver()

type Row = Record<string, unknown> & { id: string; kind: string }

const GONE = '?edge;gone'

function sketchDoc(
  entities: Array<{ id: string; kind: string; construction?: true }>,
  initial: Record<string, number[]>,
  constraints: Row[],
): PartDoc {
  return {
    version: 12,
    kind: 'part',
    features: [{ id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities, initial, constraints }],
  } as unknown as PartDoc
}

const lines = (...ids: string[]) => ids.map(id => ({ id, kind: 'line' }))

const sketchOf = (doc: PartDoc) => featureById(doc, 'sk1', 'sketch')

const rowIds = (doc: PartDoc): string[] => (sketchOf(doc).constraints ?? []).map((c: PartConstraint) => c.id)

const solve = (doc: PartDoc): SketchResult =>
  solveSketch(sketchOf(doc) as unknown as Record<string, unknown>, initGlobalRepo(), {})

interface Cleaned {
  before: SketchResult
  // The positions the document held before the cleanup.
  stored: Record<string, number[]>
  offered: boolean
  doc: PartDoc
  after: SketchResult
  offeredAgain: boolean
}

/** The app's own write-back (`useSolver`), which runs before the menu can open. */
function writeBack(doc: PartDoc, solved: SketchResult): void {
  applyGeometryToFeature(doc, 'sk1', solved.geometry ?? {}, new Set(solved.entity_moved), {
    resolvedKinds: solved.resolved_kinds,
    projectionMembers: solved.projection_members,
    dormant: solved.projection_dormant ?? [],
  }, shouldBakeSketchGeometry(solved))
}

/** Solve, clean up what the menu would, and solve the result. */
function cleanUp(source: PartDoc): Cleaned {
  const doc = structuredClone(source)
  const before = solve(doc)
  writeBack(doc, before)
  const stored = structuredClone(sketchOf(doc).initial ?? {})
  const plan = { sk1: danglingCleanupPlan(before) }
  const offered = hasDanglingContentInDoc(doc, plan)
  const uncleaned = structuredClone(doc)
  applyPortedMutation(doc, { type: 'remove_dangling_content', features: plan })
  // The menu check and the reducer hold the same rules in two languages.
  expect(offered).toBe(JSON.stringify(doc) !== JSON.stringify(uncleaned))
  const after = solve(doc)
  return {
    before, stored, offered, doc, after,
    offeredAgain: hasDanglingContentInDoc(doc, { sk1: danglingCleanupPlan(after) }),
  }
}

/** How many areas the sketch bounds. */
const areas = (solved: SketchResult): number => (solved.topology as Topology | undefined)?.surfaces.length ?? 0

/** The largest coordinate change of the named entities. */
function drift(a: Record<string, number[]>, b: Record<string, number[]>, ids: string[]): number {
  let worst = 0
  for (const id of ids) {
    const p = a[id] ?? []
    const q = b[id] ?? []
    if (p.length === 0 || p.length !== q.length) return Infinity
    p.forEach((v, i) => { worst = Math.max(worst, Math.abs(v - q[i])) })
  }
  return worst
}

describe.skipIf(!solveBytes)('sketch cleanup keeps the sketch as it is (real solver)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
  })
  afterAll(() => resetSketchSolver())

  describe('a group is one constraint made of several solver rows', () => {
    // b and c are held rigid; p sits on b's end already, so its member row in
    // the group repeats the coincident. Nothing else holds c.
    const groupDoc = (members: string[]) => sketchDoc(
      [...lines('b', 'c'), { id: 'p', kind: 'point' }],
      { b: [0, 0, 10, 0], c: [2, 3, 7, 9], p: [10, 0] },
      [
        { id: 'c_origin', kind: 'coincident', a: '$bstart', b: '@builtin_origin' },
        { id: 'c_level', kind: 'horizontal', target: '$b' },
        { id: 'c_point', kind: 'coincident', a: '$pxy', b: '$bend' },
        { id: 'g', kind: 'group', refs: members },
      ],
    )

    it.each([
      ['last', ['$b', '$c', '$p']],
      ['in the middle', ['$b', '$p', '$c']],
    ])('keeps a group whose redundant member is %s', (_where, members) => {
      const run = cleanUp(groupDoc(members))
      expect(run.before.status).toBe('fully_constrained')
      expect(run.before.constraints?.g?.superfluous).toBeUndefined()
      expect(run.offered).toBe(false)
      expect(rowIds(run.doc)).toContain('g')
      expect(run.after.status).toBe('fully_constrained')
      expect(run.after.dof).toBe(0)
    })

    it('keeps a group whose redundant member is first', () => {
      const run = cleanUp(sketchDoc(
        lines('a', 'b', 'c'),
        { a: [0, 0, 10, 0], b: [2, 3, 7, 9], c: [12, 1, 15, 6] },
        [
          { id: 'c_fixed', kind: 'fixed', target: '$a' },
          { id: 'g', kind: 'group', refs: ['$a', '$b', '$c'] },
        ],
      ))
      expect(run.before.status).toBe('fully_constrained')
      expect(run.before.constraints?.g?.superfluous).toBeUndefined()
      expect(rowIds(run.doc)).toEqual(['c_fixed', 'g'])
      expect(run.after.dof).toBe(0)
    })

    it.each([
      ['whole lines', ['$b', '$c']],
      // The first point is the group's anchor: it states no equation, so it
      // must not read as a member that still does work.
      ['points', ['$bstart', '$cend']],
    ])('removes a group of %s that holds nothing on its own', (_what, members) => {
      const run = cleanUp(sketchDoc(
        lines('b', 'c'),
        { b: [0, 0, 10, 0], c: [2, 3, 7, 9] },
        [
          { id: 'c_b', kind: 'fixed', target: '$b' },
          { id: 'c_c', kind: 'fixed', target: '$c' },
          { id: 'g', kind: 'group', refs: members },
        ],
      ))
      expect(run.before.constraints?.g?.superfluous).toBe(true)
      expect(run.offered).toBe(true)
      expect(rowIds(run.doc)).toEqual(['c_b', 'c_c'])
      expect(run.after.status).toBe('fully_constrained')
      expect(run.offeredAgain).toBe(false)
    })
  })

  describe('a broken projection', () => {
    // A dimensioned line that was once projected; its source is gone.
    const heldDoc = (extra: Row[] = []) => sketchDoc(
      lines('l1'),
      { l1: [0, 0, 5, 0] },
      [
        { id: 'proj_l1', kind: 'projection', target: '$l1', source: GONE, dormant: true },
        ...extra,
        { id: 'c_origin', kind: 'coincident', a: '$l1start', b: '@builtin_origin' },
        { id: 'c_level', kind: 'horizontal', target: '$l1' },
        { id: 'c_length', kind: 'length', target: '$l1', value: 5 },
      ],
    )

    it('with geometry is left alone, dimensions included', () => {
      const source = heldDoc()
      const run = cleanUp(source)
      expect(run.before.status).toBe('fully_constrained')
      expect(run.before.projection_errors).toEqual(['proj_l1'])
      expect(run.offered).toBe(false)
      expect(run.doc).toEqual(source)
    })

    it('that is the second one on its element goes alone', () => {
      const run = cleanUp(heldDoc([
        { id: 'proj_again', kind: 'projection', target: '$l1', source: GONE },
      ]))
      expect(run.offered).toBe(true)
      expect(run.doc).toEqual(heldDoc())
      expect(run.after.status).toBe('fully_constrained')
      expect(run.offeredAgain).toBe(false)
    })

    it('of a point at the sketch origin has geometry too', () => {
      const source = sketchDoc(
        [...lines('l1'), { id: 'p', kind: 'point' }],
        { l1: [0, 0, 5, 0], p: [0, 0] },
        [
          { id: 'proj_p', kind: 'projection', target: '$p', source: GONE, dormant: true },
          { id: 'c_origin', kind: 'coincident', a: '$l1start', b: '@builtin_origin' },
          { id: 'c_level', kind: 'horizontal', target: '$l1' },
          { id: 'c_length', kind: 'length', target: '$l1', value: 5 },
          { id: 'c_p', kind: 'coincident', a: '$pxy', b: '$l1start' },
        ],
      )
      const run = cleanUp(source)
      expect(run.before.projection_errors).toEqual(['proj_p'])
      expect(run.before.projection_unpositioned ?? []).toEqual([])
      expect(run.before.geometry?.p).toBeDefined()
      expect(run.offered).toBe(false)
      expect(run.doc).toEqual(source)
      expect(run.after.status).toBe('fully_constrained')
    })

    it('without geometry goes with its element and the rows naming it', () => {
      const source = heldDoc()
      const sketch = sketchOf(source)
      sketch.entities!.push({ id: 'x', kind: 'line' })
      sketch.constraints!.push(
        { id: 'proj_x', kind: 'projection', target: '$x', source: GONE },
        { id: 'c_x', kind: 'coincident', a: '$xstart', b: '$l1end' },
      )
      const run = cleanUp(source)
      expect(run.before.projection_unpositioned).toEqual(['proj_x'])
      expect(run.offered).toBe(true)
      expect(run.doc).toEqual(heldDoc())
      expect(run.after.status).toBe('fully_constrained')
      expect(run.offeredAgain).toBe(false)
    })

    it('without geometry never makes a constraint on real geometry look redundant', () => {
      // Every row on x is authored first, so in authored order the length of
      // l1 repeats the length of x, which the cleanup is about to remove.
      const source = sketchDoc(
        lines('l1', 'x'),
        { l1: [0, 0, 5, 0] },
        [
          { id: 'proj_x', kind: 'projection', target: '$x', source: GONE },
          { id: 'c_origin', kind: 'coincident', a: '$l1start', b: '@builtin_origin' },
          { id: 'c_level', kind: 'horizontal', target: '$l1' },
          { id: 'c_x_start', kind: 'coincident', a: '$xstart', b: '$l1start' },
          { id: 'c_x_end', kind: 'coincident', a: '$xend', b: '$l1end' },
          { id: 'c_x_length', kind: 'length', target: '$x', value: 5 },
          { id: 'c_length', kind: 'length', target: '$l1', value: 5 },
        ],
      )
      const run = cleanUp(source)
      expect(run.before.constraints?.c_length?.superfluous).toBeUndefined()
      expect(rowIds(run.doc)).toEqual(['c_origin', 'c_level', 'c_length'])
      expect(run.after.status).toBe('fully_constrained')
    })
  })

  describe('a redundant constraint another one depends on', () => {
    const keeps = (source: PartDoc, id: string) => {
      const run = cleanUp(source)
      expect(run.before.constraints?.[id]?.superfluous).toBe(true)
      expect([run.after.status, run.after.dof]).toEqual([run.before.status, run.before.dof])
      expect(run.after.dropped_constraints ?? []).toEqual([])
      expect(rowIds(run.doc)).toContain(id)
      expect(run.offered).toBe(false)
      return run
    }

    it('stays when it is a named dimension, whose name an expression reads', () => {
      const run = keeps(sketchDoc(
        lines('l1', 'l2'),
        { l1: [0, 0, 5, 0], l2: [0, 3, 5, 3] },
        [
          { id: 'c_origin', kind: 'coincident', a: '$l1start', b: '@builtin_origin' },
          { id: 'c_level', kind: 'horizontal', target: '$l1' },
          { id: 'd1', kind: 'length', target: '$l1', value: 5 },
          { id: 'd2', kind: 'length', target: '$l1', value: 5, name: 'w' },
          { id: 'd3', kind: 'length', target: '$l2', value: 'w' },
        ],
      ), 'd2')
      expect(run.after.dropped_constraints ?? []).toEqual([])
    })

    it('stays when it is the tangent a docked point sits on', () => {
      keeps(sketchDoc(
        [{ id: 'l', kind: 'line', construction: true }, { id: 'c', kind: 'circle' }, { id: 'p', kind: 'point' }],
        { l: [0, 0, 10, 0], c: [5, 4, 4], p: [5, 0] },
        [
          { id: 'c_l', kind: 'fixed', target: '$l' },
          { id: 'c_c', kind: 'fixed', target: '$c' },
          { id: 't', kind: 'tangent', a: '$l', b: '$c' },
          { id: 'k', kind: 'dock', point: '$pxy', host: 't' },
        ],
      ), 't')
    })

    // The join of the two curves is stated twice through q, so the direct
    // coincident is redundant, but it is what tells the tangent where they meet.
    it.each([
      ['spline', [10, 0, 12, 0, 14, 1, 15, 3]],
      ['arc', [10, 5, 5, 270, 360]],
    ])('stays when it is the contact of a tangent between a line and a %s', (kind, params) => {
      keeps(sketchDoc(
        [...lines('l'), { id: 's', kind }, { id: 'q', kind: 'point' }],
        { l: [0, 0, 10, 0], s: params, q: [10, 0] },
        [
          { id: 'c_origin', kind: 'coincident', a: '$lstart', b: '@builtin_origin' },
          { id: 'c_lq', kind: 'coincident', a: '$lend', b: '$qxy' },
          { id: 'c_sq', kind: 'coincident', a: '$sstart', b: '$qxy' },
          { id: 'c_ls', kind: 'coincident', a: '$lend', b: '$sstart' },
          { id: 't', kind: 'tangent', a: '$l', b: '$s' },
        ],
      ), 'c_ls')
    })

    // A tilted square and a circle that touches its first side only because the
    // numbers say so. The solve meets that approximately, so the area builder
    // needs the tangent to know that the two touch and do not cross.
    const squareDoc = (size: number, tilt: number, along: number, radius: number, extra: Row[], drawn = () => 0) => {
      const [ux, uy] = [Math.cos(tilt), Math.sin(tilt)]
      const at = (u: number, v: number): [number, number] => [u * ux - v * uy, u * uy + v * ux]
      const corners = [at(0, 0), at(size, 0), at(size, size), at(0, size)]
      const centre = at(along, radius)
      return sketchDoc(
        [...lines('s0', 's1', 's2', 's3'), { id: 'c', kind: 'circle' }],
        {
          ...Object.fromEntries([0, 1, 2, 3].map(i => [`s${i}`, [...corners[i], ...corners[(i + 1) % 4]].map(v => v + drawn())])),
          c: [...centre, radius].map(v => v + drawn()),
        },
        [
          { id: 'origin', kind: 'coincident', a: '$s0start', b: '@builtin_origin' },
          ...[0, 1, 2, 3].map(i => ({ id: `j${i}`, kind: 'coincident', a: `$s${i}end`, b: `$s${(i + 1) % 4}start` })),
          { id: 'x', kind: 'point_distance_x', a: '$s0start', b: '$s0end', value: round(corners[1][0]), sign: 1 },
          { id: 'y', kind: 'point_distance_y', a: '$s0start', b: '$s0end', value: round(corners[1][1]), sign: 1 },
          ...[1, 2, 3].map(i => ({ id: `e${i}`, kind: 'equal_length', a: '$s0', b: `$s${i}` })),
          { id: 'n', kind: 'normal', a: '$s0', b: '$s1' },
          { id: 'c_r', kind: 'radius', target: '$c', value: round(radius) },
          { id: 'c_a', kind: 'point_distance', a: '$s0start', b: '$ccenter', value: round(Math.hypot(along, radius)) },
          { id: 'c_b', kind: 'point_distance', a: '$s0end', b: '$ccenter', value: round(Math.hypot(size - along, radius)) },
          ...extra,
        ],
      )
    }
    const touch = { id: 't', kind: 'tangent', a: '$s0', b: '$c' }

    it('stays when it is a tangent between two profile curves, which bounds the areas', () => {
      const lost: string[] = []
      const unmet: string[] = []
      let redundant = 0
      for (let seed = 1; seed <= 400; seed++) {
        const random = makePrng(seed)
        const size = 10 + random() * 90
        const radius = size * (0.05 + random() * 0.2)
        const run = cleanUp(squareDoc(size, random(), size * (0.35 + random() * 0.3), radius, [touch],
          // Drawn by hand, a little off what the numbers say.
          () => (random() - 0.5) * size * 0.02))
        if (run.before.constraints?.t?.superfluous) redundant++
        const topo = run.before.topology as { unmet_contacts?: unknown[] } | undefined
        if ((topo?.unmet_contacts ?? []).length > 0) unmet.push(`${seed}: ${JSON.stringify(topo?.unmet_contacts)}`)
        const [before, after] = [areas(run.before), areas(run.after)]
        if (before !== 2 || after !== 2) lost.push(`${seed}: ${before} -> ${after}`)
      }
      expect(redundant).toBe(400)
      expect(unmet).toEqual([])
      expect(lost).toEqual([])
    })

    // A tilted triangle whose corner at `p1` is closed by distances alone, or by
    // a third side that ends on the first one instead of at its end.
    const triangleDoc = (seed: number, onSide: boolean) => {
      const random = makePrng(seed)
      const size = 10 + random() * 90
      const tilt = random()
      const [ux, uy] = [Math.cos(tilt) * size, Math.sin(tilt) * size]
      const [p1, p2] = [[ux, uy], [ux - uy, uy + ux]]
      const foot = onSide ? [ux * 0.6, uy * 0.6] : p1
      const m = [3 + random() * 5, -7]
      const far = (q: number[], r: number[]) => round(Math.hypot(q[0] - r[0], q[1] - r[1]))
      return sketchDoc(
        [...lines('a', 'b', 'c'), { id: 'm', kind: 'point' }],
        { a: [0, 0, ...p1], b: [...foot, ...p2], c: [...p2, 0, 0], m },
        [
          { id: 'o', kind: 'coincident', a: '$astart', b: '@builtin_origin' },
          { id: 'mx', kind: 'point_distance_x', a: '@builtin_origin', b: '$mxy', value: round(m[0]), sign: 1 },
          { id: 'my', kind: 'point_distance_y', a: '$mxy', b: '@builtin_origin', value: 7, sign: 1 },
          { id: 'ax', kind: 'point_distance_x', a: '$astart', b: '$aend', value: round(p1[0]), sign: 1 },
          { id: 'ay', kind: 'point_distance_y', a: '$astart', b: '$aend', value: round(p1[1]), sign: 1 },
          { id: 'b_m', kind: 'point_distance', a: '$bstart', b: '$mxy', value: far(foot, m) },
          { id: 'b_o', kind: 'point_distance', a: '$bstart', b: '$astart', value: far(foot, [0, 0]) },
          { id: 'bc', kind: 'coincident', a: '$bend', b: '$cstart' },
          { id: 'ca', kind: 'coincident', a: '$cend', b: '$astart' },
          { id: 'c_m', kind: 'point_distance', a: '$cstart', b: '$mxy', value: far(p2, m) },
          { id: 'c_o', kind: 'point_distance', a: '$cstart', b: '$astart', value: far(p2, [0, 0]) },
          { id: 'touch', kind: 'coincident', a: onSide ? '$a' : '$aend', b: '$bstart' },
        ],
      )
    }

    it.each([
      ['joins two profile curves', false],
      ['ends one profile curve on another', true],
    ])('stays when it %s, which bounds the areas', (_what, onSide) => {
      const lost: string[] = []
      let redundant = 0
      for (let seed = 1; seed <= 400; seed++) {
        const run = cleanUp(triangleDoc(seed, onSide))
        if (run.before.constraints?.touch?.superfluous) redundant++
        const [before, after] = [areas(run.before), areas(run.after)]
        if (before !== 1 || after !== 1) lost.push(`${seed}: ${before} -> ${after}`)
      }
      expect(redundant).toBe(400)
      expect(lost).toEqual([])
    })

    it('goes when the two ends stay joined through a point', () => {
      const source = triangleDoc(1, false)
      sketchOf(source).entities!.push({ id: 'q', kind: 'point' })
      sketchOf(source).initial!.q = sketchOf(source).initial!.a.slice(2)
      sketchOf(source).constraints!.push(
        ...[['q_a', '$aend'], ['q_b', '$bstart']].map(([id, b]) => ({ id, kind: 'coincident', a: '$qxy', b })),
      )
      const run = cleanUp(source)
      const joins = rowIds(run.doc).filter(id => ['touch', 'q_a', 'q_b'].includes(id))
      expect(joins).toEqual(['touch', 'q_a'])
      expect([areas(run.before), areas(run.after)]).toEqual([1, 1])
      expect(run.offeredAgain).toBe(false)
    })

    it('goes when it is a copy of such a tangent, or touches construction geometry', () => {
      const copy = cleanUp(squareDoc(20, 0.3, 9, 3, [touch, { id: 't_copy', kind: 'tangent', a: '$c', b: '$s0' }]))
      expect(rowIds(copy.doc)).toContain('t')
      expect(rowIds(copy.doc)).not.toContain('t_copy')
      expect(copy.offeredAgain).toBe(false)
      const source = squareDoc(20, 0.3, 9, 3, [touch])
      sketchOf(source).entities!.find(e => e.id === 'c')!.construction = true
      expect(rowIds(cleanUp(source).doc)).not.toContain('t')
    })

    it('goes when the constraint that read it goes too, or reads an equal one', () => {
      // The tangent repeats the level line, so nothing needs its contact; the
      // second contact is a copy of the first.
      const run = cleanUp(sketchDoc(
        [{ id: 'l', kind: 'line', construction: true }, ...lines('m'), { id: 's', kind: 'spline' }],
        { l: [0, 0, 10, 0], m: [10, 0, 20, 0], s: [10, 0, 12, 0, 14, 1, 15, 3] },
        [
          { id: 'c_l', kind: 'fixed', target: '$l' },
          { id: 'c_s', kind: 'fixed', target: '$s' },
          { id: 'c_ls', kind: 'coincident', a: '$lend', b: '$sstart' },
          { id: 't', kind: 'tangent', a: '$l', b: '$s' },
          { id: 'c_ms', kind: 'coincident', a: '$mstart', b: '$sstart' },
          { id: 'c_again', kind: 'coincident', a: '$sstart', b: '$mstart' },
          { id: 't_m', kind: 'tangent', a: '$m', b: '$s' },
        ],
      ))
      expect(rowIds(run.doc)).toEqual(['c_l', 'c_s', 'c_ms', 't_m'])
      expect([run.after.status, run.after.dof]).toEqual([run.before.status, run.before.dof])
      expect(run.offeredAgain).toBe(false)
    })

    const extremeDoc = (extra: Row[]) => sketchDoc(
      [{ id: 'k', kind: 'circle' }, { id: 'a', kind: 'arc' }, { id: 'm', kind: 'point' }, { id: 'e', kind: 'point' }],
      { k: [20, 20, 5], a: [0, 0, 5, 0, 90], m: [0, 0], e: [5, 0] },
      [
        { id: 'c_centre', kind: 'coincident', a: '$acenter', b: '@builtin_origin' },
        { id: 'c_k', kind: 'radius', target: '$k', value: 5 },
        ...extra,
      ],
    )
    // An axis distance from an arc's centre to its end that equals the radius is
    // held as an angle. The solver finds that out by reading other rows.
    it('stays when it is the radius a distance to the arc extreme reads', () => {
      keeps(extremeDoc([
        { id: 'c_equal', kind: 'equal_length', a: '$k', b: '$a' },
        { id: 'c_radius', kind: 'radius', target: '$a', value: 5 },
        { id: 'd', kind: 'point_distance_x', a: '$acenter', b: '$astart', value: 5, sign: 1 },
      ]), 'c_radius')
    })
    it('stays when it joins the measured point to the arc end', () => {
      keeps(extremeDoc([
        { id: 'c_radius', kind: 'radius', target: '$a', value: 5 },
        { id: 'v', kind: 'vertical', a: '$exy', b: '$astart' },
        { id: 'h', kind: 'horizontal', a: '$exy', b: '$astart' },
        { id: 'c_join', kind: 'coincident', a: '$exy', b: '$astart' },
        { id: 'd', kind: 'point_distance_x', a: '$acenter', b: '$exy', value: 5, sign: 1 },
      ]), 'c_join')
    })
    it('stays when it shares the measured centre with the arc', () => {
      keeps(extremeDoc([
        { id: 'c_radius', kind: 'radius', target: '$a', value: 5 },
        { id: 'v', kind: 'vertical', a: '$kcenter', b: '$acenter' },
        { id: 'h', kind: 'horizontal', a: '$kcenter', b: '$acenter' },
        { id: 'c_join', kind: 'concentric', a: '$k', b: '$a' },
        { id: 'd', kind: 'point_distance_x', a: '$kcenter', b: '$astart', value: 5, sign: 1 },
      ]), 'c_join')
    })
  })

  it('leaves a dimension at an arc extreme, whose warning explains it', () => {
    const doc = partSpecFromText(readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '../../../../regressions/arc-extreme-x-dimension/recipe.yaml'),
      'utf8',
    )) as unknown as PartDoc
    const extreme = 'c_point_distance_x_OJPy7uYJ'
    const run = cleanUp(doc)
    expect(run.before.constraints?.[extreme]?.at_extreme).toBe(true)
    expect(run.offered).toBe(false)
    expect(rowIds(run.doc)).toContain(extreme)
  })

  // Seeds whose first solve fails, because an element without geometry starts
  // from its default place and pulls the real ones. The app never stores such a
  // solve, so the cleanup finds the geometry of the last good one.
  const failingFirst = [382, 415, 481, 483, 567, 593, 603, 717, 1038, 1162, 1172, 1379, 1425]
  const seeds = [...Array.from({ length: 150 }, (_, i) => i + 1), ...failingFirst]

  it.each([
    ['chains of lines', randomSketch],
    ['chains with constraints that read others', randomDependentSketch],
  ])('keeps status, degrees of freedom and geometry on random %s', (_what, generate) => {
    const removed = { rows: 0, repeats: 0, empties: 0 }
    const kept = { groups: 0, read: 0 }
    let failed = 0
    for (const seed of seeds) {
      const source = generate(seed)
      const empties = (sketchOf(source).entities ?? []).filter(e => e.id.startsWith('x')).map(e => e.id)
      const real = (sketchOf(source).entities ?? []).map(e => e.id).filter(id => !empties.includes(id))
      const run = cleanUp(source)
      const name = `seed ${seed}`
      const solved = run.before.status !== 'overconstrained'
      if (!solved) failed++
      expect(solved || empties.length > 0, name).toBe(true)
      expect(run.after.status, name).not.toBe('overconstrained')
      expect(run.after.dropped_constraints ?? [], name).toEqual([])
      // While an element without geometry takes part, the first solve stops a
      // little short of the exact answer (at most 5e-5 off over 1500 seeds, and
      // 4e-6 over these); the solve after the cleanup goes the rest of the way.
      expect(drift(run.stored, run.after.geometry ?? {}, real), name).toBeLessThan(empties.length === 0 ? 1e-6 : 1e-5)
      if (solved) expect(areas(run.after), name).toBe(areas(run.before))
      if (solved) {
        // A failed solve measures no redundancy, so only the next one can offer
        // the redundant rows.
        expect(run.offeredAgain, name).toBe(false)
        for (const id of real) {
          expect(run.after.features?.[id]?.status, `${name} ${id}`).toBe(run.before.features?.[id]?.status)
        }
      }
      if (empties.length === 0) {
        expect(run.after.status, name).toBe(run.before.status)
        expect(run.after.dof, name).toBe(run.before.dof)
      } else {
        expect((sketchOf(run.doc).entities ?? []).map(e => e.id), name).toEqual(real)
      }
      const left = new Set(rowIds(run.doc))
      for (const id of rowIds(source)) {
        if (left.has(id)) {
          if (id.startsWith('g')) kept.groups++
          if (id.startsWith('read_') && run.before.constraints?.[id]?.superfluous) kept.read++
          // A broken projection with geometry is the user's to end.
          continue
        }
        expect(id, name).not.toMatch(/^proj_l/)
        if (id.startsWith('again_')) removed.repeats++
        else if (id.startsWith('proj_x')) removed.empties++
        else removed.rows++
      }
    }
    // The generator has to reach every path, or the property proves nothing.
    expect(removed.rows).toBeGreaterThan(50)
    expect(removed.repeats).toBeGreaterThan(10)
    expect(removed.empties).toBeGreaterThan(10)
    expect(kept.groups).toBeGreaterThan(10)
    if (generate === randomSketch) expect(failed).toBe(failingFirst.length)
    else expect(kept.read).toBeGreaterThan(50)
  })
})

/** `randomSketch` with rows that others read added at random places: a named
 *  repeat of a length with a line dimensioned by that name, a docked tangent and
 *  a spline tangent whose contact is stated twice. */
function randomDependentSketch(seed: number): PartDoc {
  const doc = randomSketch(seed)
  const sketch = sketchOf(doc)
  const random = makePrng(seed + 100_000)
  const chance = (p: number) => random() < p
  const insert = (row: Row) => {
    sketch.constraints!.splice(Math.floor(random() * (sketch.constraints!.length + 1)), 0, row as unknown as PartConstraint)
  }
  const add = (id: string, kind: string, params: number[]) => {
    sketch.entities!.push({ id, kind })
    sketch.initial![id] = params
  }
  const [x0, y0, x1, y1] = sketch.initial!.l0_
  if (chance(0.5)) {
    const length = Math.hypot(x1 - x0, y1 - y0)
    insert({ id: 'w_d', kind: 'length', target: '$l0_', value: length })
    insert({ id: 'read_w', kind: 'length', target: '$l0_', value: length, name: 'w' })
    add('n', 'line', [0, -5, length, -5])
    insert({ id: 'w_reader', kind: 'length', target: '$n', value: 'w' })
  }
  if (chance(0.5)) {
    add('b', 'line', [30, 0, 40, 0])
    add('c', 'circle', [35, 4, 4])
    add('p', 'point', [35, 0])
    insert({ id: 'b_fixed', kind: 'fixed', target: '$b' })
    insert({ id: 'c_fixed', kind: 'fixed', target: '$c' })
    insert({ id: 'read_host', kind: 'tangent', a: '$b', b: '$c' })
    insert({ id: 'dock', kind: 'dock', point: '$pxy', host: 'read_host' })
  }
  if (chance(0.5)) {
    add('q', 'point', [40, 20])
    add('r', 'line', [30, 20, 40, 20])
    add('s', 'spline', [40, 20, 42, 20, 44, 21, 45, 23])
    insert({ id: 'r_q', kind: 'coincident', a: '$rend', b: '$qxy' })
    insert({ id: 's_q', kind: 'coincident', a: '$sstart', b: '$qxy' })
    insert({ id: 'read_join', kind: 'coincident', a: '$rend', b: '$sstart' })
    insert({ id: 'smooth', kind: 'tangent', a: '$r', b: '$s' })
  }
  return doc
}

/** A chain of lines from the origin whose rows all agree with its stored
 *  geometry, some left out (a free sketch is a case too), with repeats of true
 *  statements, groups and broken projections mixed in at random places. */
function randomSketch(seed: number): PartDoc {
  const random = makePrng(seed)
  const below = (n: number) => Math.floor(random() * n)
  const chance = (p: number) => random() < p
  const entities: Array<{ id: string; kind: string }> = []
  const initial: Record<string, number[]> = {}
  const rows: Row[] = []
  const count = 3 + below(3)
  let at: [number, number] = [0, 0]
  for (let i = 0; i < count; i++) {
    const id = `l${i}_`
    const length = 3 + below(9)
    const level = i % 2 === 0
    const to: [number, number] = level ? [at[0] + length, at[1]] : [at[0], at[1] + length]
    entities.push({ id, kind: 'line' })
    initial[id] = [...at, ...to]
    rows.push({ id: `j${i}`, kind: 'coincident', a: `$${id}start`, b: i === 0 ? '@builtin_origin' : `$l${i - 1}_end` })
    if (chance(0.85)) rows.push({ id: `o${i}`, kind: level ? 'horizontal' : 'vertical', target: `$${id}` })
    if (chance(0.7)) rows.push({ id: `d${i}`, kind: 'length', target: `$${id}`, value: length })
    at = to
  }
  const line = () => `l${below(count)}_`
  const insert = (row: Row) => { rows.splice(below(rows.length + 1), 0, row) }
  const lengthOf = (id: string) => Math.hypot(initial[id][2] - initial[id][0], initial[id][3] - initial[id][1])
  for (let i = below(4); i > 0; i--) {
    const id = line()
    if (chance(0.5)) insert({ id: `extra_d${i}`, kind: 'length', target: `$${id}`, value: lengthOf(id) })
    else insert({ id: `extra_o${i}`, kind: initial[id][1] === initial[id][3] ? 'horizontal' : 'vertical', target: `$${id}` })
  }
  if (chance(0.5)) {
    const picked = new Set([line(), line(), line()])
    if (picked.size > 1) insert({ id: 'g0', kind: 'group', refs: [...picked].map(id => `$${id}`) })
  }
  if (chance(0.4)) {
    const id = line()
    insert({ id: `proj_${id}`, kind: 'projection', target: `$${id}`, source: GONE, dormant: true })
    if (chance(0.6)) rows.push({ id: `again_${id}`, kind: 'projection', target: `$${id}`, source: GONE })
  }
  if (chance(0.3)) {
    entities.push({ id: 'x0', kind: 'line' })
    insert({ id: 'proj_x0', kind: 'projection', target: '$x0', source: GONE })
    insert({ id: 'x_join', kind: 'coincident', a: '$x0start', b: `$${line()}end` })
    if (chance(0.5)) insert({ id: 'x_length', kind: 'length', target: '$x0', value: 4 })
  }
  return sketchDoc(entities, initial, rows)
}
