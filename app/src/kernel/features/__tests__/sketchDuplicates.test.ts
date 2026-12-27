// @vitest-environment node
//
// Merging duplicate elements with the real Rust solver: solve, plan as the menu
// does, apply the real mutation, solve again. The shape, the status and the
// degrees of freedom of what stays never change, and a second cleanup finds
// nothing. Live projections and features built on the sketch are in
// sketchDuplicatesReal.test.ts.
//
// Skips when the gitignored pkg-node build is absent (run `just wasm`).

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { solveSketch, setSketchSolver, resetSketchSolver, shownValues, type SketchResult } from '../sketch'
import { hasCleanupWork, MAX_TRIALS, planSketchCleanup } from '../sketchCleanup'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { initGlobalRepo } from '../../query'
import { createDocSession } from '@/session/DocSession'
import { createFakeSolveScheduler } from '@/session/__tests__/fakeSolveScheduler'
import { applyGeometryToFeature, hasDanglingContentInDoc } from '@/utils/yamlMutations/solveResult'
import { unflattenGeometry } from '@/utils/geometry/geometryMapping'
import { makePrng } from '@/utils/core/prng'
import { featureById } from '@/testing/featureAccess'
import type { PartDoc, SketchData, Topology } from '@/types/cad'

const solveBytes = loadSolver()

type Row = Record<string, unknown> & { id: string; kind: string }
type Shape = [kind: string, params: number[], extra?: Record<string, unknown>]

function sketchDoc(shapes: Record<string, Shape>, constraints: Row[]): PartDoc {
  return {
    version: 12,
    kind: 'part',
    features: [{
      id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', constraints,
      entities: Object.entries(shapes).map(([id, [kind, , extra]]) => ({ id, kind, ...extra })),
      initial: Object.fromEntries(Object.entries(shapes).map(([id, [, params]]) => [id, params])),
    }],
  } as unknown as PartDoc
}

const sketchOf = (doc: PartDoc) => featureById(doc, 'sk1', 'sketch')
const rowsOf = (doc: PartDoc) => (sketchOf(doc).constraints ?? []) as unknown as Row[]
const row = (doc: PartDoc, id: string) => rowsOf(doc).find(c => c.id === id)
const areas = (solved: SketchResult) => (solved.topology as Topology | undefined)?.surfaces.length ?? 0

const solve = (doc: PartDoc): SketchResult =>
  solveSketch(sketchOf(doc) as unknown as Record<string, unknown>, initGlobalRepo(), {})

/** What the page holds for the solved sketch. */
const resultsOf = (doc: PartDoc, solved: SketchResult): Record<string, SketchData> => ({
  sk1: {
    ...solved,
    solved: unflattenGeometry(solved.geometry ?? {}, sketchOf(doc).entities ?? []),
    features: Object.fromEntries(Object.entries(solved.features ?? {}).map(([id, { status }]) => [id, status])),
  } as unknown as SketchData,
})

let solves = 0
const installSolver = () => setSketchSolver((bytes) => {
  solves++
  return solveBytes!(bytes)
})
/** The solves `work` does. */
function solvesOf(work: () => unknown): number {
  const before = solves
  work()
  return solves - before
}

function sessionOf(cell: { current: PartDoc | null }) {
  const results: { current: Record<string, SketchData> } = { current: {} }
  return createDocSession({
    cloneDoc: source => structuredClone(source),
    doc: { get: () => cell.current, set: next => { cell.current = next } },
    solve: createFakeSolveScheduler<PartDoc>(),
    solveResults: { get: () => results.current, set: next => { results.current = next } },
    editorFacts: () => ({ editingFeatureId: null, rollbackPosition: null }),
    dirtyFacts: () => ({ dirty: false, saves: 0, savedHash: null }),
  })
}

/** Solve, store, clean up as the menu would, and check what must always hold. */
function cleanUp(source: PartDoc) {
  const stored = structuredClone(source)
  const before = solve(stored)
  expect(before.status).not.toBe('overconstrained')
  applyGeometryToFeature(stored, 'sk1', before.geometry ?? {}, new Set(before.entity_moved), {}, true)
  const results = resultsOf(stored, before)
  const menuSolves = solves
  const offered = hasCleanupWork(stored, 'sk1', results)
  expect(solves, 'the menu does not solve').toBe(menuSolves)
  const { plan, keptDuplicates } = planSketchCleanup(stored, 'sk1', results)
  const clickSolves = solves - menuSolves
  expect(clickSolves).toBeLessThanOrEqual(MAX_TRIALS)
  const works = hasDanglingContentInDoc(stored, { sk1: plan })
  expect(offered).toBe(works || keptDuplicates === 'refused')
  // A refusal is offered once.
  if (keptDuplicates && !works) expect(hasCleanupWork(stored, 'sk1', results)).toBe(false)
  const cell: { current: PartDoc | null } = { current: structuredClone(stored) }
  const session = sessionOf(cell)
  if (works) expect(session.execute({ type: 'remove_dangling_content', features: { sk1: plan } }).ok).toBe(true)
  const doc = structuredClone(cell.current!)
  const after = solve(doc)

  expect(after.status).not.toBe('overconstrained')
  if (before.status === 'fully_constrained') expect(after.status).toBe('fully_constrained')
  for (const [id, params] of Object.entries(after.geometry ?? {})) {
    params.forEach((v, i) => expect(Math.abs(v - before.geometry![id][i]), `${id}[${i}]`).toBeLessThan(2e-5))
  }
  const remaining = new Set((sketchOf(doc).constraints ?? []).map(c => c.id))
  // Rows a merge or the cleanup itself removed are gone from both sides; every
  // row that stays is dropped or not dropped as it was before.
  expect(after.dropped_constraints ?? []).toEqual(
    (before.dropped_constraints ?? []).filter(row => remaining.has(row.id)),
  )
  for (const { id, driven } of sketchOf(doc).constraints ?? []) {
    if (driven !== true) continue
    const shown = (solved: SketchResult) => shownValues(solved.constraints ?? {}).get(id)
    // A row the solver drops (a distance to a whole ellipse or spline) shows
    // no number before either.
    const beforeShown = shown(before)
    if (beforeShown === undefined) continue
    expect(shown(after), `${id} shows a number`).toBeTypeOf('number')
    expect(shown(after), `${id} shows the same number`).toBeCloseTo(beforeShown, 3)
  }
  const again = planSketchCleanup(doc, 'sk1', resultsOf(doc, after))
  expect(hasDanglingContentInDoc(doc, { sk1: again.plan }), 'nothing left').toBe(false)
  if (works) {
    session.undo()
    expect(cell.current).toEqual(stored)
  }
  return { before, after, plan, offered, keptDuplicates, solves: clickSolves, doc }
}

// A 20 x 10 rectangle from the origin, its bottom side drawn twice.
const LOOP: Record<string, Shape> = {
  b_: ['line', [0, 0, 20, 0]], r_: ['line', [20, 0, 20, 10]],
  t_: ['line', [20, 10, 0, 10]], l_: ['line', [0, 10, 0, 0]],
}

describe.skipIf(!solveBytes)('sketch cleanup merges duplicates (real solver)', () => {
  beforeAll(() => {
    resetSketchSolver()
    installSolver()
  })
  afterAll(() => resetSketchSolver())

  it.each([['the same way', false], ['the other way', true]])(
    'a rectangle with one side drawn twice, %s', (_, reversed) => {
      const [first, last] = reversed ? ['$d_end', '$d_start'] : ['$d_start', '$d_end']
      const doc = sketchDoc({ ...LOOP, d_: ['line', reversed ? [20, 0, 0, 0] : [0, 0, 20, 0]] }, [
        { id: 'c1', kind: 'coincident', a: '$b_start', b: '@builtin_origin' },
        { id: 'c2', kind: 'coincident', a: '$l_end', b: '$b_start' },
        { id: 'c3', kind: 'horizontal', target: '$b_' },
        { id: 'c4', kind: 'length', target: '$b_', value: 20 },
        { id: 'd1', kind: 'coincident', a: first, b: '$b_start' },
        { id: 'd2', kind: 'coincident', a: last, b: '$r_start' },
        { id: 'd3', kind: 'horizontal', target: '$d_' },
        { id: 'd4', kind: 'length', target: '$d_', value: 20, name: 'width' },
        { id: 'c5', kind: 'vertical', target: '$r_' },
        { id: 'c6', kind: 'coincident', a: '$r_end', b: '$t_start' },
        { id: 'c7', kind: 'coincident', a: '$t_end', b: '$l_start' },
        { id: 'c8', kind: 'vertical', target: '$l_' },
        { id: 'c9', kind: 'line_distance', a: '$d_', b: '$t_', value: 10, sign: reversed ? -1 : 1 },
      ])
      const { before, after, plan, doc: clean } = cleanUp(doc)
      expect(before.status).toBe('fully_constrained')
      expect(plan.duplicates).toEqual([{ remove: 'd_', keep: 'b_', turn: reversed ? 2 : 0 }])
      expect(Object.keys(after.geometry ?? {})).toEqual(['b_', 'r_', 't_', 'l_'])
      expect(areas(after)).toBe(1)
      // The side is held once, by the dimension that has a name.
      expect(rowsOf(clean).map(c => c.id)).toEqual(['c1', 'c2', 'c3', 'd2', 'd4', 'c5', 'c6', 'c7', 'c8', 'c9'])
      expect(row(clean, 'd2')).toMatchObject({ a: '$b_end' })
      expect(row(clean, 'c9')).toMatchObject({ a: '$b_', sign: 1 })
    },
  )

  it('an angle measured to a reversed copy still shows the same wedge', () => {
    const ray = (deg: number, r = 10) => [r * Math.cos(deg * Math.PI / 180), r * Math.sin(deg * Math.PI / 180)]
    const { after, doc, offered } = cleanUp(sketchDoc({
      b_: ['line', [0, 0, 20, 0]], d_: ['line', [20, 0, 0, 0]], s_: ['line', [0, 0, ...ray(30)]],
    }, [
      { id: 'c1', kind: 'coincident', a: '$b_start', b: '@builtin_origin' },
      { id: 'c2', kind: 'horizontal', target: '$b_' },
      { id: 'c3', kind: 'length', target: '$b_', value: 20 },
      { id: 'c4', kind: 'coincident', a: '$d_start', b: '$b_end' },
      { id: 'c5', kind: 'coincident', a: '$d_end', b: '$b_start' },
      { id: 'c6', kind: 'coincident', a: '$s_start', b: '$d_end' },
      { id: 'c7', kind: 'length', target: '$s_', value: 10 },
      { id: 'c8', kind: 'angle', a: '$d_', b: '$s_', value: 30, supplement: true },
    ]))
    expect(offered).toBe(true)
    expect(after.status).toBe('fully_constrained')
    expect(row(doc, 'c8')).toEqual({ id: 'c8', kind: 'angle', a: '$b_', b: '$s_', value: 30 })
  })

  it('a named distance between the copies stays and the sketch still solves', () => {
    const { after, doc } = cleanUp(sketchDoc({
      b_: ['line', [0, 0, 20, 0]], d_: ['line', [0, 0, 20, 0]],
    }, [{ id: 'gap', kind: 'line_distance', a: '$b_', b: '$d_', value: 0, name: 'gap' }]))
    expect(Object.keys(after.geometry ?? {})).toEqual(['b_'])
    expect(row(doc, 'gap')).toMatchObject({ a: '$b_', b: '$b_', name: 'gap' })
    expect(after.geometry!.b_.every(Number.isFinite)).toBe(true)
  })

  it('three copies become one, and a construction line under them stays', () => {
    const { after, plan } = cleanUp(sketchDoc({
      a_: ['circle', [0, 0, 5]], b_: ['circle', [0, 0, 5]], c_: ['circle', [0, 0, 5]],
      k_: ['circle', [0, 0, 5], { construction: true }],
    }, [{ id: 'r', kind: 'radius', target: '$c_', value: 5 }]))
    expect(plan.duplicates).toHaveLength(2)
    expect(Object.keys(after.geometry ?? {})).toEqual(['a_', 'k_'])
    expect(areas(after)).toBe(1)
  })

  // A line drawn twice in opposite directions, beside a point drawn twice.
  const oppositePair = (...directions: string[]) => {
    const doc = sketchDoc({
      a_: ['line', [0, 0, 10, 0]], b_: ['line', [10, 0, 0, 0]], p_: ['point', [3, 3]], q_: ['point', [3, 3]],
    }, [])
    directions.forEach((id, i) => doc.features!.push({
      id: `pat${i}`, kind: 'linear_pattern', linear_pattern: { direction_query: `@sk1/${id}` },
    } as never))
    return doc
  }

  it('keeps the copy whose direction a pattern reads', () => {
    expect(cleanUp(oppositePair('b_')).plan.duplicates).toEqual([
      { remove: 'a_', keep: 'b_', turn: 2 }, { remove: 'q_', keep: 'p_', turn: 0 },
    ])
  })

  it('leaves a pair the reducer refuses and still merges the others', () => {
    expect(cleanUp(oppositePair('a_', 'b_')).plan.duplicates).toEqual([{ remove: 'q_', keep: 'p_', turn: 0 }])
  })

  it('offers nothing for a sketch that only has near misses', () => {
    const { offered, before } = cleanUp(sketchDoc({
      a_: ['line', [0, 0, 10, 0]], b_: ['line', [2, 0, 8, 0]], p_: ['point', [0, 0]],
      k_: ['line', [0, 0, 10, 0], { construction: true }],
    }, []))
    expect(before.duplicate_entities).toBeUndefined()
    expect(offered).toBe(false)
  })

  it('says nothing about a sketch that contradicts itself', () => {
    const solved = solve(sketchDoc({ a_: ['line', [0, 0, 10, 0]], b_: ['line', [0, 0, 10, 0]] }, [
      { id: 'c1', kind: 'length', target: '$a_', value: 10 },
      { id: 'c2', kind: 'length', target: '$a_', value: 20 },
    ]))
    expect(solved.status).toBe('overconstrained')
    expect(solved.duplicate_entities).toBeUndefined()
  })

  it('does not merge what the user moved apart since the solve', () => {
    const doc = sketchDoc({ a_: ['line', [0, 0, 10, 0]], b_: ['line', [0, 0, 10, 0]] }, [])
    const solved = solve(doc)
    expect(solved.duplicate_entities).toHaveLength(1)
    sketchOf(doc).initial!.b_ = [0, 5, 10, 5]
    const results = resultsOf(doc, solved)
    expect(hasCleanupWork(doc, 'sk1', results)).toBe(false)
    expect(planSketchCleanup(doc, 'sk1', results)).toEqual({
      plan: { projections: [], constraints: [] }, keptDuplicates: null,
    })
  })

  // A chain of joined lines, every line drawn twice and joined at either copy.
  const doubledChain = (count: number, extra: Record<string, Shape> = {}, rows: Row[] = []) => {
    const shapes: Record<string, Shape> = {}
    for (let i = 0; i < count; i++) {
      const line = i % 2 === 0 ? [i, i, i + 2, i] : [i + 1, i - 1, i + 1, i + 1]
      shapes[`l${i}_`] = ['line', line]
      shapes[`copy${i}_`] = ['line', line]
    }
    const joins = Array.from({ length: count - 1 }, (_, i) => ({
      id: `j${i}`, kind: 'coincident', a: `$${i % 3 ? 'l' : 'copy'}${i}_end`, b: `$${i % 2 ? 'l' : 'copy'}${i + 1}_start`,
    }))
    return sketchDoc({ ...shapes, ...extra }, [...joins, ...rows])
  }
  // A long line through a point close to its pivot, and a copy of that point a
  // hair away: merging the two would swing the far end of the line.
  const LEVER: Record<string, Shape> = {
    a_: ['point', [0.01, 0]], b_: ['point', [0.01, 0.000008]], long_: ['line', [0, 0, 100, 0.08]],
  }
  const LEVER_ROWS: Row[] = [
    { id: 'c1', kind: 'fixed', target: '$a_xy' },
    { id: 'c2', kind: 'fixed', target: '$b_xy' },
    { id: 'c3', kind: 'coincident', a: '$long_start', b: '@builtin_origin' },
    { id: 'c4', kind: 'coincident', a: '$b_xy', b: '$long_' },
    { id: 'c5', kind: 'length', target: '$long_', value: Math.hypot(100, 0.08) },
  ]

  it('tries a merge with one solve, and one more for a pair it has to leave', () => {
    const clean = cleanUp(doubledChain(30))
    expect(clean.plan.duplicates).toHaveLength(30)
    expect(clean.solves).toBe(1)
    // The chain hangs on the long line, so everything is tied to the bad pair.
    const tied = cleanUp(doubledChain(30, LEVER, [
      ...LEVER_ROWS, { id: 'tie', kind: 'coincident', a: '$l0_start', b: '$long_start' },
    ]))
    expect(tied.plan.duplicates).toHaveLength(30)
    expect(tied.solves).toBe(2)
  })

  it('leaves a pair that would turn something and still merges the others', () => {
    const { plan, doc, keptDuplicates } = cleanUp(sketchDoc({
      ...LEVER, p_: ['point', [3, 3]], q_: ['point', [3, 3]], r_: ['point', [5, 5]], s_: ['point', [5, 5]],
    }, LEVER_ROWS))
    expect(plan.duplicates?.map(pair => pair.remove)).toEqual(['q_', 's_'])
    expect(rowsOf(doc)).toHaveLength(5)
    expect(keptDuplicates).toBeNull()
  })

  it('a menu asks for the work once per document and solve, without a solve', () => {
    const doc = doubledChain(4)
    const results = resultsOf(doc, solve(doc))
    expect(solvesOf(() => {
      for (let i = 0; i < 5; i++) expect(hasCleanupWork(doc, 'sk1', results)).toBe(true)
    })).toBe(0)
  })

  it('a merge it could not try is not a refused one', () => {
    const doc = doubledChain(4)
    const results = resultsOf(doc, solve(doc))
    resetSketchSolver()
    try {
      const { plan, keptDuplicates } = planSketchCleanup(doc, 'sk1', results)
      expect(plan.duplicates).toBeUndefined()
      expect(keptDuplicates).toBe('unchecked')
    } finally {
      installSolver()
    }
    expect(hasCleanupWork(doc, 'sk1', results), 'still offered').toBe(true)
    expect(planSketchCleanup(doc, 'sk1', results).plan.duplicates).toHaveLength(4)
  })

  it('says so when it keeps the only duplicates', () => {
    const kept = cleanUp(sketchDoc(LEVER, LEVER_ROWS))
    expect(kept).toMatchObject({ offered: true, keptDuplicates: 'refused' })
    expect(kept.plan.duplicates).toBeUndefined()
    expect(kept.solves).toBeLessThanOrEqual(MAX_TRIALS)
  })

  it('a driven dimension on a reversed copy keeps its number', () => {
    // The reversed ellipse's minor2 lies where its copy's minor1 does; d6 sets
    // the distance that point already has, so the solve moves neither ellipse.
    const minor2 = [30 + 4 * Math.cos(110 * Math.PI / 180), 4 * Math.sin(110 * Math.PI / 180)]
    const { doc, plan } = cleanUp(sketchDoc({
      l_: ['line', [0, 0, 10, 0]], lr_: ['line', [10, 0, 0, 0]],
      e_: ['ellipse', [30, 0, 8, 4, 20]], er_: ['ellipse', [30, 0, 8, 4, 200]],
      m_: ['line', [0, 0, 5, 5]], p_: ['point', [3, 7]],
    }, [
      { id: 'd1', kind: 'point_distance', a: '$lr_', b: '$p_xy', value: 1, driven: true },
      { id: 'd2', kind: 'point_distance', a: '$er_minor2', b: '$p_xy', value: 1, driven: true },
      { id: 'd3', kind: 'point_distance', a: '$er_major1', b: '$p_xy', value: 1, driven: true },
      { id: 'd4', kind: 'angle', a: '$lr_', b: '$m_', value: 1, driven: true },
      { id: 'd5', kind: 'line_distance', a: '$lr_', b: '$p_xy', value: 1, driven: true },
      { id: 'd6', kind: 'point_distance', a: '$er_minor2', b: '$p_xy', value: Math.hypot(minor2[0] - 3, minor2[1] - 7) },
    ]))
    expect(plan.duplicates).toHaveLength(2)
    expect(row(doc, 'd1')).toMatchObject({ a: '$l_end' })
    expect(row(doc, 'd2')).toMatchObject({ a: '$e_minor1' })
    expect(row(doc, 'd3')).toMatchObject({ a: '$e_major2' })
    expect(row(doc, 'd6')).toMatchObject({ a: '$e_minor1' })
  })

  it('features that picked either copy keep a reference that exists', () => {
    const source = sketchDoc({ a_: ['circle', [5, 5, 3]], b_: ['circle', [5, 5, 3]] }, [])
    source.features!.push(
      { id: 'ho', kind: 'hole', hole: { sketch: ['vertex:sk1:b_:center'], diameter: 2 } } as never,
      { id: 'ex', kind: 'extrude', extrude: { sketch: ['entity:sk1:a_', 'entity:sk1:b_'], distance: 5 } } as never,
    )
    const { doc, plan } = cleanUp(source)
    expect(plan.duplicates).toEqual([{ remove: 'b_', keep: 'a_', turn: 0 }])
    expect(doc.features!.slice(1)).toMatchObject([
      { hole: { sketch: ['vertex:sk1:a_:center'] } }, { extrude: { sketch: ['entity:sk1:a_'] } },
    ])
  })

  it('random sketches with copied elements keep their shape', () => {
    let merged = 0
    for (let seed = 1; seed <= 150; seed++) {
      const doc = randomSketch(seed)
      const { plan, after, doc: clean } = cleanUp(doc)
      const held = JSON.stringify(clean.features!.slice(1))
      for (const [, id] of held.matchAll(/sk1[:/]([^:/"]+)/g)) {
        expect(sketchOf(clean).entities?.some(entity => entity.id === id), `seed ${seed}: ${id}`).toBe(true)
      }
      const copies = Object.keys(sketchOf(doc).initial ?? {}).filter(id => id.startsWith('copy'))
      // One element of each pair goes, unless two features read both directions.
      const names = Object.keys(after.geometry ?? {})
      expect(names, `seed ${seed}`).toHaveLength(Object.keys(sketchOf(doc).initial!).length - (plan.duplicates ?? []).length)
      if (!held.includes('_pattern')) expect(plan.duplicates ?? [], `seed ${seed}`).toHaveLength(copies.length)
      merged += plan.duplicates?.length ?? 0
    }
    expect(merged).toBeGreaterThan(150)
  }, 60_000)
})

/** A staircase from the origin with one curve of every other kind beside it,
 *  some elements drawn a second time, some of them the other way round. Every
 *  constraint names either copy at random. */
function randomSketch(seed: number): PartDoc {
  const random = makePrng(seed)
  const below = (n: number) => Math.floor(random() * n)
  const chance = (p: number) => random() < p
  const shapes: Record<string, Shape> = {}
  let at = [0, 0]
  for (let i = 0; i < 4; i++) {
    const step = 3 + below(9)
    const to = i % 2 === 0 ? [at[0] + step, at[1]] : [at[0], at[1] + step]
    shapes[`l${i}_`] = ['line', [...at, ...to]]
    at = to
  }
  shapes.circle_ = ['circle', [-20, 0, 2 + below(5)]]
  shapes.arc_ = ['arc', [-40, 0, 5, below(90), 100 + below(150)]]
  shapes.ellipse_ = ['ellipse', [-60, 0, 8, 4, below(90)]]
  shapes.spline_ = ['spline', [0, -20, 2, -15, 6, -15, 9, -20]]
  shapes.fit_ = ['fit_spline', [0, -40, 3, -36, 7, -38, 9, -41]]
  shapes.point_ = ['point', [30, 30]]

  const reversed = new Set<string>()
  const copied = Object.keys(shapes).filter(() => chance(0.4))
  for (const id of copied) {
    const [kind, params] = shapes[id]
    const flip = ['line', 'spline', 'fit_spline', 'ellipse'].includes(kind) && chance(0.5)
    if (flip) reversed.add(id)
    const pairs = params.reduce<number[][]>((out, v, i) => (i % 2 ? out.at(-1)!.push(v) : out.push([v]), out), [])
    const turned = kind === 'ellipse' ? params.map((v, i) => (i === 4 ? v + 180 : v)) : pairs.reverse().flat()
    shapes[`copy_${id}`] = [kind, flip ? turned : [...params]]
  }
  const OPPOSITE: Record<string, string> = { start: 'end', end: 'start', c1: 'c2', c2: 'c1', major1: 'major2' }
  // The element or one of its points, spelled on either copy.
  const on = (id: string, key = '') => {
    if (!copied.includes(id) || chance(0.5)) return { ref: `$${id}${key}`, flipped: false }
    const flipped = reversed.has(id)
    return { ref: `$copy_${id}${flipped ? OPPOSITE[key] ?? key : key}`, flipped }
  }
  const rows: Row[] = []
  const add = (kind: string, fields: Record<string, unknown>) => {
    rows.splice(below(rows.length + 1), 0, { id: `c${rows.length}`, kind, ...fields })
  }
  for (let i = 0; i < 4; i++) {
    const [x0, y0, x1, y1] = shapes[`l${i}_`][1]
    add('coincident', { a: on(`l${i}_`, 'start').ref, b: i === 0 ? '@builtin_origin' : on(`l${i - 1}_`, 'end').ref })
    if (chance(0.8)) add(i % 2 === 0 ? 'horizontal' : 'vertical', { target: on(`l${i}_`).ref })
    if (chance(0.7)) {
      add('length', { target: on(`l${i}_`).ref, value: Math.hypot(x1 - x0, y1 - y0), ...(chance(0.3) ? { name: `d${i}` } : {}) })
    }
  }
  if (chance(0.7)) {
    const [a, b] = [on('l0_'), on('l2_')]
    const gap = shapes.l1_[1][3] - shapes.l1_[1][1]
    add('line_distance', { a: a.ref, b: b.ref, value: gap, sign: a.flipped ? -1 : 1 })
  }
  if (chance(0.7)) {
    const [a, b] = [on('l0_'), on('l1_')]
    add('angle', { a: a.ref, b: b.ref, value: 90, ...(a.flipped !== b.flipped ? { supplement: true } : {}) })
  }
  const radius = shapes.circle_[1][2]
  for (let i = below(3); i > 0; i--) add('radius', { target: on('circle_').ref, value: radius })
  if (chance(0.5)) add('coincident', { a: on('arc_', 'center').ref, b: on('arc_', 'center').ref })
  if (chance(0.5)) add('fixed', { target: on('ellipse_', 'center').ref })
  if (chance(0.5)) add('fixed', { target: on('ellipse_', 'major1').ref })
  if (chance(0.5)) add('fixed', { target: on('spline_', 'c1').ref })
  if (chance(0.5)) add('fixed', { target: on('fit_', 'start').ref })
  if (chance(0.5)) add('point_distance', { a: on('point_', 'xy').ref, b: '@builtin_origin', value: Math.hypot(30, 30) })
  // Dimensions that only measure, on whole curves too, where a point is meant.
  const curves = ['l0_', 'l1_', 'ellipse_', 'spline_', 'fit_', 'circle_']
  for (let i = below(4); i > 0; i--) {
    const id = curves[below(curves.length)]
    // A bare open curve is its start, which on a reversed copy is the end.
    const open = !['ellipse_', 'circle_'].includes(id)
    const { ref } = on(id, open && !reversed.has(id) || !open ? '' : 'start')
    add('point_distance', { a: ref, b: on('point_', 'xy').ref, value: 1, driven: true })
  }
  if (chance(0.5)) add('angle', { a: on('l0_').ref, b: on('l1_').ref, value: 1, driven: true })
  if (chance(0.5)) add('line_distance', { a: on('l0_').ref, b: on('point_', 'xy').ref, value: 1, driven: true })
  if (chance(0.4)) add('group', { refs: [on('spline_').ref, on('point_', 'xy').ref, on('spline_').ref] })
  const doc = sketchDoc(shapes, rows)
  const pick = (id: string, key = '') => {
    const [, name] = /^\$(.*_)/.exec(on(id, key).ref)!
    return key === '' ? `entity:sk1:${name}` : `vertex:sk1:${name}:${key}`
  }
  const later: unknown[] = [
    { id: 'ho', kind: 'hole', hole: { sketch: [pick('circle_', 'center'), pick('l1_', 'start'), pick('arc_', 'center')] } },
    { id: 'ex', kind: 'extrude', extrude: { sketch: [pick('circle_')], distance: 5 } },
    { id: 'pl', kind: 'plane', definition: { p1: pick('spline_', 'end').replace(/^vertex:/, '@').replaceAll(':', '/') } },
    { id: 'pat', kind: 'linear_pattern', linear_pattern: { direction_query: `@sk1/${/\$(.*)/.exec(on('l2_').ref)![1]}` } },
    { id: 'pat2', kind: 'linear_pattern', linear_pattern: { direction_query: `@sk1/${/\$(.*)/.exec(on('l2_').ref)![1]}` } },
  ]
  doc.features!.push(...later.filter(() => chance(0.4)) as NonNullable<PartDoc['features']>)
  return doc
}
