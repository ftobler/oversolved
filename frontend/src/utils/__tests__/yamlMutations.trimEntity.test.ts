// @vitest-environment node
//
// The trim_entity applier: the piece between two stored cuts goes, each new end
// lands on its cutter, the carrier of a middle trim is copied onto the new
// piece, and every constraint on the removed piece is removed and named. The
// piece math is the split's engine (sketchPieces.test.ts); these pin the
// trim's document write and, against the real solver, that a fully
// constrained sketch stays fully constrained.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PartConstraint, PartDoc, PartEntityDef, SketchData, SketchFeature, TrimCut } from '@/types/cad'
import { applyTrimEntity, planTrimEntity } from '@/utils/yamlMutations'
import { bracketTrimCuts } from '@/utils/yamlMutations/sketchTrim'
import { createDocSession, type EditorFacts } from '@/session/DocSession'
import type { DirtyFacts } from '@/session/dirty'
import { createFakeSolveScheduler } from '@/session/__tests__/fakeSolveScheduler'
import { mutationValueViolation } from '@/drive/mutationValues'
import { expandTrimSugar, trimStepNote } from '@/drive/trimSugar'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'
import { setSketchSolver, setSketchTopology, solveSketch } from '@/kernel/features/sketch'
import { initGlobalRepo } from '@/kernel/query'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { loadSketchCuts } from '@/wasm-kernel/loadSketchCuts'
import { entityCuts, setSketchCutsBytes } from '@/wasm-kernel/sketchCuts'
import { unflattenGeometry } from '@/utils/geometry/geometryMapping'
import { sketchAt } from '@/testing/featureAccess'

const solveBytes = loadSolver()
const topologyBytes = loadTopology()
const cutsBytes = loadSketchCuts()

const copy = (doc: PartDoc): PartDoc => structuredClone(doc)
const featureOf = (doc: PartDoc): SketchFeature => sketchAt(doc) as SketchFeature
const constraintsOf = (doc: PartDoc): PartConstraint[] => featureOf(doc).constraints ?? []
const byId = (doc: PartDoc, id: string) => constraintsOf(doc).find(c => c.id === id)
const newIds = (doc: PartDoc, before: readonly string[]) =>
  (featureOf(doc).entities ?? []).map(e => e.id).filter(id => !before.includes(id))
const added = (doc: PartDoc, before: PartDoc) => {
  const old = new Set(constraintsOf(before).map(c => c.id))
  return constraintsOf(doc).filter(c => !old.has(c.id))
}
const cut = (x: number, y: number, by: string | null): TrimCut => ({ at: [x, y], by })

function sketchDoc(entities: PartEntityDef[], initial: Record<string, number[]>, constraints: PartConstraint[] = []): PartDoc {
  return makeDoc(makeSketch('sk', { entities, initial, constraints }))
}

/** A horizontal line from a fixed origin point, length 10, crossed at x = 3 and
 *  x = 7 by two fixed vertical lines: fully constrained. */
function crossedLineDoc(extra: PartConstraint[] = []): PartDoc {
  return sketchDoc(
    [
      { id: 'l', kind: 'line' }, { id: 'v1', kind: 'line' }, { id: 'v2', kind: 'line' },
      { id: 'o', kind: 'point' },
    ],
    { l: [0, 0, 10, 0], v1: [3, -2, 3, 2], v2: [7, -2, 7, 2], o: [0, 0] },
    [
      { id: 'fo', kind: 'fixed', target: '$o' },
      { id: 'k_o', kind: 'coincident', a: '$lstart', b: '$o' },
      { id: 'h_l', kind: 'horizontal', target: '$l' },
      { id: 'len', kind: 'length', target: '$l', value: 10, pos: [5, -3] },
      { id: 'f1', kind: 'fixed', target: '$v1' },
      { id: 'f2', kind: 'fixed', target: '$v2' },
      ...extra,
    ],
  )
}
const BASE = ['l', 'v1', 'v2', 'o']

const solve = (doc: PartDoc) =>
  solveSketch(featureOf(doc) as unknown as Record<string, unknown>, initGlobalRepo(), {})

function expectGeometry(actual: number[] | undefined, expected: number[], digits = 6): void {
  expect(actual).toBeDefined()
  expect(actual!).toHaveLength(expected.length)
  actual!.forEach((value, i) => expect(value).toBeCloseTo(expected[i], digits))
}

describe('trim_entity on a line', () => {
  it('a middle trim keeps the id on the left, mints the right, and ties each new end to its cutter', () => {
    const doc = crossedLineDoc()
    applyTrimEntity(doc, 'sk', 'l', cut(3, 0, 'v1'), cut(7, 0, 'v2'))
    const [piece] = newIds(doc, BASE)
    expect(piece).toBeDefined()
    const f = featureOf(doc)
    expect(f.entities!.map(e => e.id)).toEqual(['l', piece, 'v1', 'v2', 'o'])
    expect(f.initial!.l).toEqual([0, 0, 3, 0])
    expect(f.initial![piece]).toEqual([7, 0, 10, 0])
    const fresh = added(doc, crossedLineDoc())
    // No joint between the pieces: the two cutter coincidents and the carrier
    // tie are new, and the horizontal stays on the id-keeping piece.
    expect(fresh.map(c => c.kind).sort()).toEqual(['coincident', 'coincident', 'colinear'])
    expect(fresh).toContainEqual(expect.objectContaining({ kind: 'coincident', a: '$lend', b: '$v1' }))
    expect(fresh).toContainEqual(expect.objectContaining({ kind: 'coincident', a: `$${piece}start`, b: '$v2' }))
    expect(fresh).toContainEqual(expect.objectContaining({ kind: 'colinear', a: '$l', b: `$${piece}` }))
    expect(byId(doc, 'h_l')).toMatchObject({ target: '$l' })
    // The length keeps the size the user typed between the outer ends.
    expect(byId(doc, 'len')).toMatchObject({ kind: 'point_distance', a: '$lstart', b: `$${piece}end`, value: 10 })
  })

  it('an end trim moves the end to the cut, removes the length and names it in the note', () => {
    const before = crossedLineDoc()
    const doc = copy(before)
    const mutation = { type: 'trim_entity', featureId: 'sk', entityId: 'l', from: cut(7, 0, 'v2'), to: null }
    applyTrimEntity(doc, 'sk', 'l', mutation.from, mutation.to)
    expect(newIds(doc, BASE)).toEqual([])
    expect(featureOf(doc).initial!.l).toEqual([0, 0, 7, 0])
    expect(byId(doc, 'len')).toBeUndefined()
    expect(added(doc, before)).toEqual([expect.objectContaining({ kind: 'coincident', a: '$lend', b: '$v2' })])
    expect(trimStepNote(mutation, before, doc)).toBe('trim removed 1 constraint: len.')
  })

  it('a start trim keeps the id on the remaining piece and drops what named the removed start', () => {
    const doc = crossedLineDoc()
    applyTrimEntity(doc, 'sk', 'l', null, cut(3, 0, 'v1'))
    expect(featureOf(doc).initial!.l).toEqual([3, 0, 10, 0])
    expect(byId(doc, 'k_o')).toBeUndefined()
    expect(byId(doc, 'len')).toBeUndefined()
    expect(byId(doc, 'h_l')).toMatchObject({ target: '$l' })
  })

  it('a T junction lands on the cutter vertex and replaces its point-on-curve coincident', () => {
    const doc = sketchDoc(
      [{ id: 'bar', kind: 'line' }, { id: 'stem', kind: 'line' }],
      { bar: [0, 0, 10, 0], stem: [4, 0, 4, 5] },
      [{ id: 'on', kind: 'coincident', a: '$stemstart', b: '$bar' }],
    )
    const before = copy(doc)
    applyTrimEntity(doc, 'sk', 'bar', null, cut(4, 0, 'stem'))
    expect(featureOf(doc).initial!.bar).toEqual([4, 0, 10, 0])
    expect(byId(doc, 'on')).toBeUndefined()
    expect(added(doc, before)).toEqual([expect.objectContaining({ kind: 'coincident', a: '$barstart', b: '$stemstart' })])
  })

  it('a point on the line is a vertex cutter', () => {
    const doc = sketchDoc(
      [{ id: 'l', kind: 'line' }, { id: 'p', kind: 'point' }],
      { l: [0, 0, 10, 0], p: [6, 0] },
      [{ id: 'on', kind: 'coincident', a: '$p', b: '$l' }],
    )
    const before = copy(doc)
    applyTrimEntity(doc, 'sk', 'l', cut(6, 0, 'p'), null)
    expect(featureOf(doc).initial!.l).toEqual([0, 0, 6, 0])
    expect(byId(doc, 'on')).toBeUndefined()
    const fresh = added(doc, before)
    expect(fresh).toHaveLength(1)
    expect(fresh[0]).toMatchObject({ kind: 'coincident', a: '$lend' })
  })

  it('removes constraints on the removed piece and keeps carrier relations on the id-keeping piece', () => {
    const doc = sketchDoc(
      [{ id: 'l', kind: 'line' }, { id: 'm', kind: 'line' }, { id: 'v1', kind: 'line' }, { id: 'v2', kind: 'line' }, { id: 'q', kind: 'point' }],
      { l: [0, 0, 10, 1], m: [0, 5, 10, 6], v1: [3, -2, 3, 2], v2: [7, -2, 7, 2], q: [5, 0.5] },
      [
        { id: 'par', kind: 'parallel', a: '$l', b: '$m' },
        { id: 'mid', kind: 'midpoint', line: '$l', point: '$q' },
        { id: 'eq', kind: 'equal_length', a: '$l', b: '$m' },
        { id: 'onq', kind: 'coincident', a: '$q', b: '$l' },
      ],
    )
    const before = copy(doc)
    const mutation = { type: 'trim_entity', featureId: 'sk', entityId: 'l', from: cut(3, 0.3, 'v1'), to: cut(7, 0.7, 'v2') }
    applyTrimEntity(doc, 'sk', 'l', mutation.from, mutation.to)
    const [piece] = newIds(doc, ['l', 'm', 'v1', 'v2', 'q'])
    expect(byId(doc, 'mid')).toBeUndefined()
    expect(byId(doc, 'eq')).toBeUndefined()
    // The parallel stays on the id-keeping piece; the colinear tie makes it
    // true for the new piece without a second row.
    expect(byId(doc, 'par')).toMatchObject({ a: '$l', b: '$m' })
    expect(added(doc, before).filter(c => c.kind === 'parallel')).toEqual([])
    expect(added(doc, before)).toContainEqual(expect.objectContaining({ kind: 'colinear', a: '$l', b: `$${piece}` }))
    // A point on the removed piece stays on the line's carrier.
    expect(byId(doc, 'onq')).toMatchObject({ a: '$q', b: '$l' })
    expect(trimStepNote(mutation, before, doc)).toBe('trim removed 2 constraints: mid, eq.')
  })
})

describe('trim_entity on arcs and circles', () => {
  it('a circle cut by a line at two points becomes one arc with the same id', () => {
    const doc = sketchDoc(
      [{ id: 'c', kind: 'circle' }, { id: 'h', kind: 'line' }],
      { c: [0, 0, 5], h: [-10, 3, 10, 3] },
      [{ id: 'rad', kind: 'radius', target: '$c', value: 5 }],
    )
    const before = copy(doc)
    // CCW from (4, 3) to (-4, 3): the top cap goes.
    applyTrimEntity(doc, 'sk', 'c', cut(4, 3, 'h'), cut(-4, 3, 'h'))
    const f = featureOf(doc)
    expect(f.entities!.find(e => e.id === 'c')!.kind).toBe('arc')
    const [cx, cy, r, a0, a1] = f.initial!.c
    expect([cx, cy, r]).toEqual([0, 0, 5])
    expect(a0).toBeCloseTo(180 - 36.869898, 5)
    expect(a1).toBeCloseTo(36.869898, 5)
    expect(byId(doc, 'rad')).toMatchObject({ target: '$c', value: 5 })
    const ties = added(doc, before)
    expect(ties.map(c => [c.a, c.b])).toEqual(expect.arrayContaining([['$cstart', '$h'], ['$cend', '$h']]))
  })

  it('the other side of the same cuts keeps the cap', () => {
    const doc = sketchDoc([{ id: 'c', kind: 'circle' }, { id: 'h', kind: 'line' }], { c: [0, 0, 5], h: [-10, 3, 10, 3] })
    applyTrimEntity(doc, 'sk', 'c', cut(-4, 3, 'h'), cut(4, 3, 'h'))
    const [, , , a0, a1] = featureOf(doc).initial!.c
    expect(a0).toBeCloseTo(36.869898, 5)
    expect(a1).toBeCloseTo(180 - 36.869898, 5)
  })

  it('a circle trim needs both cuts', () => {
    const doc = sketchDoc([{ id: 'c', kind: 'circle' }], { c: [0, 0, 5] })
    expect(planTrimEntity(featureOf(doc), 'c', cut(5, 0, null), null)).toMatchObject({ reason: expect.stringMatching(/needs both cuts/) })
  })

  it('an arc cut outside its sweep is refused as past the end', () => {
    const doc = sketchDoc([{ id: 'a', kind: 'arc' }, { id: 'v', kind: 'line' }], { a: [0, 0, 5, 0, 180], v: [3, -10, 3, 10] })
    const plan = planTrimEntity(featureOf(doc), 'a', cut(3, -4, 'v'), null)
    expect('reason' in plan && plan.reason).toMatch(/past the end of "a"/)
    expect(planTrimEntity(featureOf(doc), 'a', cut(3, 4, 'v'), null)).toMatchObject({ kind: 'pieces' })
  })

  it('a middle arc trim ties the new arc to the carrier by concentric and equal radius', () => {
    const doc = sketchDoc(
      [{ id: 'arc', kind: 'arc' }, { id: 'o', kind: 'point' }],
      { arc: [0, 0, 10, 0, 180], o: [0, 0] },
      [
        { id: 'cc', kind: 'coincident', a: '$arccenter', b: '$o' },
        { id: 'rad', kind: 'radius', target: '$arc', value: 10 },
      ],
    )
    const before = copy(doc)
    const y = Math.sqrt(91)
    applyTrimEntity(doc, 'sk', 'arc', cut(3, y, null), cut(-3, y, null))
    const [piece] = newIds(doc, ['arc', 'o'])
    const fresh = added(doc, before)
    expect(fresh.map(c => c.kind).sort()).toEqual(['concentric', 'equal_length'])
    expect(fresh).toContainEqual(expect.objectContaining({ kind: 'concentric', a: '$arc', b: `$${piece}` }))
    expect(fresh).toContainEqual(expect.objectContaining({ kind: 'equal_length', a: '$arc', b: `$${piece}` }))
    // The centre pin and the radius stay on the id-keeping arc.
    expect(byId(doc, 'cc')).toMatchObject({ a: '$arccenter', b: '$o' })
    expect(byId(doc, 'rad')).toMatchObject({ target: '$arc' })
  })
})

describe('trim_entity with no cut', () => {
  it('deletes the whole entity with the usual cascade', () => {
    const doc = crossedLineDoc()
    applyTrimEntity(doc, 'sk', 'l', null, null)
    expect((featureOf(doc).entities ?? []).map(e => e.id)).toEqual(['v1', 'v2', 'o'])
    expect(constraintsOf(doc).map(c => c.id)).toEqual(['fo', 'f1', 'f2'])
  })

  it('an end at the spline\'s own crossing is left free and the note says so', () => {
    // A cut with no cutter is the spline's own crossing: no locus to name.
    const before = sketchDoc([{ id: 's', kind: 'spline' }], { s: [0, 0, 4, 4, -2, 4, 2, 0] })
    const mutation = { type: 'trim_entity', featureId: 'sk', entityId: 's', from: cut(1, 3, null), to: null }
    expect(planTrimEntity(featureOf(before), 's', mutation.from, null)).toMatchObject({ kind: 'pieces', freeEnds: 1 })
    const doc = copy(before)
    applyTrimEntity(doc, 'sk', 's', mutation.from, null)
    expect(constraintsOf(doc)).toEqual([])
    expect(trimStepNote(mutation, before, doc)).toMatch(/own crossing .* left free/)
  })
})

describe('trim_entity refusals', () => {
  it.each([
    ['group', { id: 'grp', kind: 'group', refs: ['$l', '$v1'] }, /group constraint "grp"/],
    ['projection', { id: 'prj', kind: 'projection', target: '$l', source: '@other/e1' }, /projected geometry held by constraint "prj"/],
    ['fixed entity', { id: 'fix', kind: 'fixed', target: '$l' }, /"fix" fixes the whole entity/],
  ] as Array<[string, PartConstraint, RegExp]>)('refuses a %s by its id and leaves the document byte-identical', (_name, constraint, reason) => {
    const doc = crossedLineDoc([constraint])
    const before = JSON.stringify(doc)
    const plan = planTrimEntity(featureOf(doc), 'l', cut(3, 0, 'v1'), cut(7, 0, 'v2'))
    expect('reason' in plan && plan.reason).toMatch(reason)
    applyTrimEntity(doc, 'sk', 'l', cut(3, 0, 'v1'), cut(7, 0, 'v2'))
    expect(JSON.stringify(doc)).toBe(before)
    // The whole-entity delete is refused for the same owner.
    expect('reason' in planTrimEntity(featureOf(doc), 'l', null, null)).toBe(true)
  })

  it.each([
    ['ellipse', [0, 0, 5, 3, 0], /an ellipse cannot be trimmed at a cut/],
    ['fit_spline', [0, 0, 5, 5, 10, 0], /a fit spline cannot be trimmed at a cut/],
  ] as Array<[string, number[], RegExp]>)('refuses a %s at a cut but deletes it whole', (kind, params, reason) => {
    const doc = sketchDoc([{ id: 'e', kind }], { e: params })
    expect(planTrimEntity(featureOf(doc), 'e', cut(1, 1, null), null)).toMatchObject({ code: 'invalid', reason: expect.stringMatching(reason) })
    expect(planTrimEntity(featureOf(doc), 'e', null, null)).toEqual({ kind: 'delete', entityId: 'e' })
  })

  it('refuses a point, a stale cut, reversed cuts, an end cut and an unknown cutter', () => {
    const doc = crossedLineDoc()
    const f = featureOf(doc)
    const reason = (from: TrimCut | null, to: TrimCut | null) => {
      const plan = planTrimEntity(f, 'l', from, to)
      return 'reason' in plan ? plan.reason : ''
    }
    expect(reason(cut(3, 0.5, 'v1'), null)).toMatch(/no longer lies on "l"/)
    expect(reason(cut(7, 0, 'v2'), cut(3, 0, 'v1'))).toMatch(/must come before/)
    expect(reason(cut(10, 0, 'v2'), null)).toMatch(/on an end of "l"/)
    expect(reason(cut(3, 0, 'nope'), null)).toMatch(/names "nope", which is no entity/)
    const point = planTrimEntity(f, 'o', null, null)
    expect('reason' in point && point.reason).toMatch(/a point is not a curve to trim/)
    expect(planTrimEntity(f, 'zz', null, null)).toMatchObject({ code: 'unknown-target' })
  })
})

describe('trim_entity history and drive parity', () => {
  it('undo restores the document byte for byte and redo repeats the trim', () => {
    const cell: { current: PartDoc | null } = { current: crossedLineDoc() }
    const solveResults: { current: Record<string, SketchData> } = { current: {} }
    const facts: EditorFacts = { editingFeatureId: null, rollbackPosition: null }
    const dirty: DirtyFacts = { dirty: false, saves: 0, savedHash: null }
    const session = createDocSession({
      cloneDoc: source => structuredClone(source),
      doc: { get: () => cell.current, set: next => { cell.current = next } },
      solve: createFakeSolveScheduler<PartDoc>(),
      solveResults: { get: () => solveResults.current, set: next => { solveResults.current = next } },
      editorFacts: () => facts,
      dirtyFacts: () => dirty,
    })
    const before = JSON.stringify(cell.current)
    session.execute({ type: 'trim_entity', featureId: 'sk', entityId: 'l', from: cut(3, 0, 'v1'), to: cut(7, 0, 'v2') })
    const after = JSON.stringify(cell.current)
    expect(after).not.toBe(before)
    session.undo()
    expect(JSON.stringify(cell.current)).toBe(before)
    session.redo()
    expect(JSON.stringify(cell.current)).toBe(after)
  })

  it('refuses at the drive boundary with the applier\'s own reason', () => {
    const doc = crossedLineDoc([{ id: 'fix', kind: 'fixed', target: '$l' }])
    const plan = planTrimEntity(featureOf(doc), 'l', cut(3, 0, 'v1'), null)
    const step = (from: unknown, to: unknown) => ({ type: 'trim_entity', featureId: 'sk', entityId: 'l', from, to })
    const ctx = (d: PartDoc | null) => ({ doc: d, fieldSchema: () => null })
    const violation = mutationValueViolation('trim_entity', step(cut(3, 0, 'v1'), null), ctx(copy(doc)))
    expect(violation!.message).toBe(`trim_entity: ${'reason' in plan ? plan.reason : ''}`)
    expect(mutationValueViolation('trim_entity', step({ at: [1, 'x'], by: null }, null), ctx(null))!.message)
      .toMatch(/from\.at must be 2 finite numbers/)
    expect(mutationValueViolation('trim_entity', step({ at: [1, 0], by: 3 }, null), ctx(null))!.message)
      .toMatch(/from\.by must be a cutter entity id or null/)
  })
})

describe.skipIf(!cutsBytes)('the at sugar through the real cut query', () => {
  beforeAll(() => setSketchCutsBytes(cutsBytes))
  afterAll(() => setSketchCutsBytes(null))

  it('expands to the stored piece the bracket picks', () => {
    const doc = crossedLineDoc()
    const out = expandTrimSugar({ type: 'trim_entity', featureId: 'sk', entityId: 'l', at: [5, 0] }, doc, () => null)
    expect(out).toEqual({
      ok: true,
      mutation: { type: 'trim_entity', featureId: 'sk', entityId: 'l', from: cut(3, 0, 'v1'), to: cut(7, 0, 'v2') },
    })
    const end = expandTrimSugar({ type: 'trim_entity', featureId: 'sk', entityId: 'l', at: [9, 0] }, doc, () => null)
    expect(end).toMatchObject({ ok: true, mutation: { from: cut(7, 0, 'v2'), to: null } })
  })

  it('a curve nothing cuts expands to the whole delete', () => {
    const doc = sketchDoc([{ id: 'l', kind: 'line' }], { l: [0, 0, 10, 0] })
    expect(expandTrimSugar({ type: 'trim_entity', featureId: 'sk', entityId: 'l', at: [5, 0] }, doc, () => null))
      .toMatchObject({ ok: true, mutation: { from: null, to: null } })
  })

  it('refuses a point off the curve and a mixed form', () => {
    const doc = crossedLineDoc()
    expect(expandTrimSugar({ type: 'trim_entity', featureId: 'sk', entityId: 'l', at: [5, 1] }, doc, () => null))
      .toMatchObject({ ok: false, message: expect.stringMatching(/beyond the pick tolerance/) })
    expect(expandTrimSugar({ type: 'trim_entity', featureId: 'sk', entityId: 'l', at: [15, 0] }, doc, () => null))
      .toMatchObject({ ok: false, message: expect.stringMatching(/past the end of the curve/) })
    expect(expandTrimSugar({ type: 'trim_entity', featureId: 'sk', entityId: 'l', at: [5, 0], from: null }, doc, () => null))
      .toMatchObject({ ok: false, message: expect.stringMatching(/either `at` or `from`\/`to`/) })
  })

  it('an arc crossing outside the sweep is no boundary', () => {
    const doc = sketchDoc([{ id: 'a', kind: 'arc' }, { id: 'v', kind: 'line' }], { a: [0, 0, 5, 0, 180], v: [3, -10, 3, 10] })
    const f = featureOf(doc)
    const cuts = entityCuts(unflattenGeometry(f.initial, f.entities), 'a')
    expect(cuts).toHaveLength(1)
    expect(bracketTrimCuts('arc', f.initial!.a, cuts, [-5, 0.1], Infinity)).toMatchObject({ from: { by: 'v' }, to: null })
  })
})

describe.skipIf(!solveBytes || !cutsBytes)('trim_entity against the real solver', () => {
  beforeAll(() => {
    setSketchSolver(solveBytes!)
    setSketchTopology(topologyBytes)
  })
  afterAll(() => {
    setSketchSolver(null)
    setSketchTopology(null)
  })

  it('a middle trim keeps a fully constrained line fully constrained at the trimmed geometry', () => {
    const doc = crossedLineDoc()
    expect(solve(doc).status).toBe('fully_constrained')
    applyTrimEntity(doc, 'sk', 'l', cut(3, 0, 'v1'), cut(7, 0, 'v2'))
    const [piece] = newIds(doc, BASE)
    const out = solve(doc)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
    expectGeometry(out.geometry?.l, [0, 0, 3, 0])
    expectGeometry(out.geometry?.[piece], [7, 0, 10, 0])
  })

  it('an end trim stays fully constrained without its length', () => {
    const doc = crossedLineDoc()
    applyTrimEntity(doc, 'sk', 'l', cut(7, 0, 'v2'), null)
    const out = solve(doc)
    expect(out.status).toBe('fully_constrained')
    expectGeometry(out.geometry?.l, [0, 0, 7, 0])
  })

  it('a circle trimmed to an arc stays fully constrained', () => {
    const doc = sketchDoc(
      [{ id: 'c', kind: 'circle' }, { id: 'h', kind: 'line' }, { id: 'o', kind: 'point' }],
      { c: [0, 0, 5], h: [-10, 3, 10, 3], o: [0, 0] },
      [
        { id: 'fo', kind: 'fixed', target: '$o' },
        { id: 'cc', kind: 'coincident', a: '$ccenter', b: '$o' },
        { id: 'rad', kind: 'radius', target: '$c', value: 5 },
        { id: 'fh', kind: 'fixed', target: '$h' },
      ],
    )
    expect(solve(doc).status).toBe('fully_constrained')
    applyTrimEntity(doc, 'sk', 'c', cut(4, 3, 'h'), cut(-4, 3, 'h'))
    const out = solve(doc)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
    expect(out.geometry?.c?.[2]).toBeCloseTo(5, 6)
  })

  it('a middle arc trim stays fully constrained through the carrier tie', () => {
    const y = Math.sqrt(91)
    const doc = sketchDoc(
      [{ id: 'arc', kind: 'arc' }, { id: 'o', kind: 'point' }, { id: 'v1', kind: 'line' }, { id: 'v2', kind: 'line' }],
      { arc: [0, 0, 10, 0, 180], o: [0, 0], v1: [-3, 0, -3, 12], v2: [3, 0, 3, 12] },
      [
        { id: 'fo', kind: 'fixed', target: '$o' },
        { id: 'cc', kind: 'coincident', a: '$arccenter', b: '$o' },
        { id: 'rad', kind: 'radius', target: '$arc', value: 10 },
        { id: 'hs', kind: 'horizontal', a: '$arccenter', b: '$arcstart' },
        { id: 'he', kind: 'horizontal', a: '$arccenter', b: '$arcend' },
        { id: 'f1', kind: 'fixed', target: '$v1' },
        { id: 'f2', kind: 'fixed', target: '$v2' },
      ],
    )
    expect(solve(doc).status).toBe('fully_constrained')
    applyTrimEntity(doc, 'sk', 'arc', cut(3, y, 'v2'), cut(-3, y, 'v1'))
    const [piece] = newIds(doc, ['arc', 'o', 'v1', 'v2'])
    const out = solve(doc)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
    const deg = Math.atan2(y, 3) * 180 / Math.PI
    expectGeometry(out.geometry?.arc, [0, 0, 10, 0, deg], 4)
    expectGeometry(out.geometry?.[piece], [0, 0, 10, 180 - deg, 180], 4)
  })
})
