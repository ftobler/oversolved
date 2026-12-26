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
import { applyGeometryToFeature, danglingCleanupPlan, hasDanglingContentInDoc } from '@/utils/yamlMutations/solveResult'
import { makePrng } from '@/utils/core/prng'
import { partSpecFromText } from '@/utils/partExport'
import { featureById } from '@/testing/featureAccess'
import type { PartConstraint, PartDoc } from '@/types/cad'

const solveBytes = loadSolver()

type Row = Record<string, unknown> & { id: string; kind: string }

const GONE = '?edge;gone'

function sketchDoc(
  entities: Array<{ id: string; kind: string }>,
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
  offered: boolean
  doc: PartDoc
  after: SketchResult
  offeredAgain: boolean
}

/** Solve, clean up what the menu would, and solve the result. The first solve
 *  is written back as the app does before the menu can open, so the second one
 *  starts from the geometry the user sees. */
function cleanUp(source: PartDoc): Cleaned {
  const doc = structuredClone(source)
  const before = solve(doc)
  applyGeometryToFeature(doc, 'sk1', before.geometry ?? {}, new Set(before.entity_moved))
  const plan = { sk1: danglingCleanupPlan(before) }
  const offered = hasDanglingContentInDoc(doc, plan)
  applyPortedMutation(doc, { type: 'remove_dangling_content', features: plan })
  const after = solve(doc)
  return {
    before, offered, doc, after,
    offeredAgain: hasDanglingContentInDoc(doc, { sk1: danglingCleanupPlan(after) }),
  }
}

/** The largest coordinate change of the named entities. */
function drift(a: SketchResult, b: SketchResult, ids: string[]): number {
  let worst = 0
  for (const id of ids) {
    const p = a.geometry?.[id] ?? []
    const q = b.geometry?.[id] ?? []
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

  it('keeps status, degrees of freedom and geometry on random solved sketches', () => {
    const removed = { rows: 0, repeats: 0, empties: 0 }
    let keptGroups = 0
    for (let seed = 1; seed <= 150; seed++) {
      const source = randomSketch(seed)
      const empties = (sketchOf(source).entities ?? []).filter(e => e.id.startsWith('x')).map(e => e.id)
      const real = (sketchOf(source).entities ?? []).map(e => e.id).filter(id => !empties.includes(id))
      const run = cleanUp(source)
      const name = `seed ${seed}`
      expect(run.before.status, name).not.toBe('overconstrained')
      expect(run.offeredAgain, name).toBe(false)
      // With an element that has no geometry the first solve stops a little short
      // of the exact answer, and the next solve finishes the way (at most 5e-5
      // over 1500 seeds; solving again without a cleanup moves these by whole
      // units, because the element starts from its default place each time).
      expect(drift(run.before, run.after, real), name).toBeLessThan(empties.length === 0 ? 1e-6 : 1e-4)
      for (const id of real) {
        expect(run.after.features?.[id]?.status, `${name} ${id}`).toBe(run.before.features?.[id]?.status)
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
          if (id.startsWith('g')) keptGroups++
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
    expect(keptGroups).toBeGreaterThan(10)
  })
})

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
