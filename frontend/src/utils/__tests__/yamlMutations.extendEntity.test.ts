// @vitest-environment node
//
// The extend_entity applier: one open end of a line or an arc grows along its
// own carrier to a stored boundary and is tied there. The stored boundary makes
// undo and replay WASM-free; the appended coincident is the only constraint it
// authors, a `length` that stated the old size is removed and named, and a
// statement that pins the moved end (a coincident, a fixed, a dimension) is a
// refusal by id. Against the real solver, a fully constrained sketch stays
// fully constrained with the end on its boundary.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PartConstraint, PartDoc, PartEntityDef, Point, SketchData, SketchFeature } from '@/types/cad'
import { applyExtendEntity, planExtendEntity } from '@/utils/yamlMutations'
import { createDocSession, type EditorFacts } from '@/session/DocSession'
import type { DirtyFacts } from '@/session/dirty'
import { createFakeSolveScheduler } from '@/session/__tests__/fakeSolveScheduler'
import { mutationValueViolation } from '@/drive/mutationValues'
import { expandExtendSugar, extendStepNote } from '@/drive/extendSugar'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'
import { setSketchSolver, setSketchTopology, solveSketch } from '@/kernel/features/sketch'
import { initGlobalRepo } from '@/kernel/query'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { loadSketchCuts } from '@/wasm-kernel/loadSketchCuts'
import { extensionHit, setSketchCutsBytes } from '@/wasm-kernel/sketchCuts'
import { unflattenGeometry } from '@/utils/geometry/geometryMapping'
import { extendClickMutation, resolveExtendPreview } from '@/tools/ExtendTool'
import { sketchAt } from '@/testing/featureAccess'

const solveBytes = loadSolver()
const topologyBytes = loadTopology()
const cutsBytes = loadSketchCuts()

const copy = (doc: PartDoc): PartDoc => structuredClone(doc)
const featureOf = (doc: PartDoc): SketchFeature => sketchAt(doc) as SketchFeature
const constraintsOf = (doc: PartDoc): PartConstraint[] => featureOf(doc).constraints ?? []
const byId = (doc: PartDoc, id: string) => constraintsOf(doc).find(c => c.id === id)
const added = (doc: PartDoc, before: PartDoc) => {
  const old = new Set(constraintsOf(before).map(c => c.id))
  return constraintsOf(doc).filter(c => !old.has(c.id))
}

function sketchDoc(entities: PartEntityDef[], initial: Record<string, number[]>, constraints: PartConstraint[] = []): PartDoc {
  return makeDoc(makeSketch('sk', { entities, initial, constraints }))
}

/** A horizontal line from the origin, length 10, stopped at its end by the
 *  fixed vertical wall x = 14: fully constrained. */
function walledLineDoc(extra: PartConstraint[] = []): PartDoc {
  return sketchDoc(
    [
      { id: 'l', kind: 'line' }, { id: 'v', kind: 'line' }, { id: 'o', kind: 'point' },
    ],
    { l: [0, 0, 10, 0], v: [14, -2, 14, 2], o: [0, 0] },
    [
      { id: 'fo', kind: 'fixed', target: '$o' },
      { id: 'k_o', kind: 'coincident', a: '$lstart', b: '$o' },
      { id: 'h_l', kind: 'horizontal', target: '$l' },
      { id: 'len', kind: 'length', target: '$l', value: 10, pos: [5, -3] },
      { id: 'f_v', kind: 'fixed', target: '$v' },
      ...extra,
    ],
  )
}

const solve = (doc: PartDoc) =>
  solveSketch(featureOf(doc) as unknown as Record<string, unknown>, initGlobalRepo(), {})

function expectGeometry(actual: number[] | undefined, expected: number[], digits = 6): void {
  expect(actual).toBeDefined()
  expect(actual!).toHaveLength(expected.length)
  actual!.forEach((value, i) => expect(value).toBeCloseTo(expected[i], digits))
}

describe('extend_entity on a line', () => {
  it('moves the end onto the wall, ties it, keeps horizontal and drops the length', () => {
    const before = walledLineDoc()
    const doc = copy(before)
    const mutation = { type: 'extend_entity', featureId: 'sk', entityId: 'l', end: 'end', to: [14, 0] as Point, by: 'v' }
    applyExtendEntity(doc, 'sk', 'l', 'end', mutation.to, 'v')
    expect(featureOf(doc).initial!.l).toEqual([0, 0, 14, 0])
    expect(byId(doc, 'h_l')).toMatchObject({ target: '$l' })
    expect(byId(doc, 'len')).toBeUndefined()
    expect(added(doc, before)).toEqual([expect.objectContaining({ kind: 'coincident', a: '$lend', b: '$v' })])
    expect(extendStepNote(mutation, before, doc)).toBe('extend removed 1 constraint: len.')
  })

  it('extends the start the other way', () => {
    const doc = sketchDoc(
      [{ id: 'l', kind: 'line' }, { id: 'w2', kind: 'line' }, { id: 'o', kind: 'point' }],
      { l: [0, 0, 10, 0], w2: [-6, -2, -6, 2], o: [0, 0] },
      [
        { id: 'fo', kind: 'fixed', target: '$o' },
        { id: 'k_o', kind: 'coincident', a: '$lstart', b: '$o' },
        { id: 'h_l', kind: 'horizontal', target: '$l' },
        { id: 'len', kind: 'length', target: '$l', value: 10, pos: [5, -3] },
        { id: 'f_w2', kind: 'fixed', target: '$w2' },
      ],
    )
    // The start is joined to the fixed origin, so the extend is refused until
    // that joint goes; drop it to free the end that moves.
    const moved = copy(doc)
    const feature = featureOf(moved)
    feature.constraints = feature.constraints!.filter(c => c.id !== 'k_o')
    const before = copy(moved)
    applyExtendEntity(moved, 'sk', 'l', 'start', [-6, 0], 'w2')
    expect(featureOf(moved).initial!.l).toEqual([-6, 0, 10, 0])
    expect(added(moved, before)).toContainEqual(
      expect.objectContaining({ kind: 'coincident', a: '$lstart', b: '$w2' }),
    )
  })

  it('extending to a wall endpoint gives a vertex coincident', () => {
    const doc = sketchDoc(
      [{ id: 'l', kind: 'line' }, { id: 'v', kind: 'line' }],
      { l: [0, 0, 10, 0], v: [14, 0, 14, 5] },
      [],
    )
    const before = copy(doc)
    applyExtendEntity(doc, 'sk', 'l', 'end', [14, 0], 'v')
    expect(featureOf(doc).initial!.l).toEqual([0, 0, 14, 0])
    expect(added(doc, before)).toEqual([
      expect.objectContaining({ kind: 'coincident', a: '$lend', b: '$vstart' }),
    ])
  })

  it('a boundary can be any other curve: an ellipse stops the line', () => {
    const doc = sketchDoc(
      [{ id: 'l', kind: 'line' }, { id: 'e', kind: 'ellipse' }],
      { l: [0, 0, 10, 0], e: [14, 0, 2, 4, 0] },
      [],
    )
    const before = copy(doc)
    applyExtendEntity(doc, 'sk', 'l', 'end', [12, 0], 'e')
    expect(featureOf(doc).initial!.l).toEqual([0, 0, 12, 0])
    expect(added(doc, before)).toEqual([expect.objectContaining({ kind: 'coincident', a: '$lend', b: '$e' })])
  })

  it('extends to an authored point', () => {
    const doc = sketchDoc(
      [{ id: 'l', kind: 'line' }, { id: 'p', kind: 'point' }],
      { l: [0, 0, 10, 0], p: [14, 0] },
      [],
    )
    const before = copy(doc)
    applyExtendEntity(doc, 'sk', 'l', 'end', [14, 0], 'p')
    const fresh = added(doc, before)
    expect(fresh).toHaveLength(1)
    expect(fresh[0]).toMatchObject({ kind: 'coincident', a: '$lend' })
    expect(['$p', '$pxy']).toContain(fresh[0].b)
  })
})

describe('extend_entity on an arc', () => {
  it('grows a1 CCW to the line ahead and keeps the radius', () => {
    const doc = sketchDoc(
      [{ id: 'arc', kind: 'arc' }, { id: 'h', kind: 'line' }, { id: 'o', kind: 'point' }],
      { arc: [0, 0, 5, 0, 90], h: [-10, 4, 10, 4], o: [0, 0] },
      [
        { id: 'fo', kind: 'fixed', target: '$o' },
        { id: 'cc', kind: 'coincident', a: '$arccenter', b: '$o' },
        { id: 'rad', kind: 'radius', target: '$arc', value: 5 },
        { id: 'fh', kind: 'fixed', target: '$h' },
      ],
    )
    const before = copy(doc)
    applyExtendEntity(doc, 'sk', 'arc', 'end', [-3, 4], 'h')
    const [, , , a0, a1] = featureOf(doc).initial!.arc
    expect(a0).toBe(0)
    expect(a1).toBeCloseTo((Math.atan2(4, -3) * 180) / Math.PI, 5)
    expect(byId(doc, 'rad')).toMatchObject({ target: '$arc', value: 5 })
    expect(added(doc, before)).toEqual([expect.objectContaining({ kind: 'coincident', a: '$arcend', b: '$h' })])
  })

  it('grows a0 clockwise to the line behind the start, keeping the CCW span', () => {
    const doc = sketchDoc(
      [{ id: 'arc', kind: 'arc' }, { id: 'h', kind: 'line' }],
      { arc: [0, 0, 5, 90, 180], h: [-10, 4, 10, 4] },
      [],
    )
    applyExtendEntity(doc, 'sk', 'arc', 'start', [3, 4], 'h')
    const [, , , a0, a1] = featureOf(doc).initial!.arc
    expect(a0).toBeCloseTo((Math.atan2(4, 3) * 180) / Math.PI, 5)
    expect(a1).toBe(180)
  })
})

describe('extend_entity refusals', () => {
  it.each([
    ['a coincident on the moved end', { id: 'join', kind: 'coincident', a: '$lend', b: '$v' }, /join/],
    ['a dimension to the moved end', { id: 'dim', kind: 'point_distance_x', a: '$lend', b: '$o', value: 14 }, /dim/],
    ['a fixed on the moved end', { id: 'fix', kind: 'fixed', target: '$lend' }, /fix/],
    ['an alignment of the moved end', { id: 'vert', kind: 'vertical', a: '$lend', b: '$o' }, /vert/],
    ['a group', { id: 'grp', kind: 'group', refs: ['$l', '$v'] }, /grp/],
    ['a projection', { id: 'prj', kind: 'projection', target: '$l', source: '@other/e1' }, /prj/],
    ['a whole-entity fixed', { id: 'fixall', kind: 'fixed', target: '$l' }, /fixall/],
  ] as Array<[string, PartConstraint, RegExp]>)('refuses %s by id and leaves the document byte-identical', (_name, constraint, reason) => {
    const doc = walledLineDoc([constraint])
    const before = JSON.stringify(doc)
    const plan = planExtendEntity(featureOf(doc), 'l', 'end', [14, 0], 'v')
    expect('reason' in plan && plan.reason).toMatch(reason)
    applyExtendEntity(doc, 'sk', 'l', 'end', [14, 0], 'v')
    expect(JSON.stringify(doc)).toBe(before)
  })

  it('a driven dimension on the moved end is not a statement about where it is', () => {
    const doc = walledLineDoc([{ id: 'dim', kind: 'point_distance_x', a: '$lend', b: '$o', value: 14, driven: true }])
    const plan = planExtendEntity(featureOf(doc), 'l', 'end', [14, 0], 'v')
    expect('kind' in plan && plan.kind).toBe('write')
  })

  it.each([
    ['circle', [0, 0, 5], /a circle has no end/],
    ['ellipse', [0, 0, 5, 3, 0], /an ellipse has no end/],
    ['spline', [0, 0, 4, 4, -2, 4, 2, 0], /a spline cannot be extended/],
    ['fit_spline', [0, 0, 5, 5, 10, 0], /a fit spline cannot be extended/],
    ['arc', [0, 0, 5, 0, 360], /a full-turn arc has no ends/],
    ['point', [0, 0], /a point is not a curve to extend/],
  ] as Array<[string, number[], RegExp]>)('refuses a %s by name', (kind, params, reason) => {
    const doc = sketchDoc([{ id: 'e', kind }], { e: params })
    const plan = planExtendEntity(featureOf(doc), 'e', 'end', [5, 0], 'x')
    expect('reason' in plan && plan.reason).toMatch(reason)
  })

  it('refuses a stale to: off the carrier, behind the end, not on by, or beyond a finite boundary', () => {
    // `rail` is the segment x = 14 above the line, and `arc` is the upper-left
    // quarter of the circle around (14, 0): both have the carrier point the
    // extend would land on, but neither has it on its finite span.
    const doc = sketchDoc(
      [
        { id: 'l', kind: 'line' }, { id: 'v', kind: 'line' }, { id: 'o', kind: 'point' },
        { id: 'rail', kind: 'line' }, { id: 'arc', kind: 'arc' }, { id: 'far', kind: 'line' },
      ],
      {
        l: [0, 0, 10, 0], v: [14, -2, 14, 2], o: [0, 0],
        rail: [14, 2, 14, 5], arc: [14, 0, 5, 90, 180], far: [20, -2, 20, 2],
      },
      [],
    )
    const f = featureOf(doc)
    const reason = (to: Point, by = 'v') => {
      const plan = planExtendEntity(f, 'l', 'end', to, by)
      return 'reason' in plan ? plan.reason : ''
    }
    expect(reason([14, 1])).toMatch(/does not lie on the line/)
    expect(reason([8, 0])).toMatch(/behind the end of "l"/)
    expect(reason([20, 0], 'v')).toMatch(/does not lie on "v"/)
    expect(reason([14, 0], 'rail')).toMatch(/beyond the end of "rail"/)
    expect(reason([19, 0], 'arc')).toMatch(/beyond the end of "arc"/)
    expect(reason([14, 0], 'nope')).toMatch(/names "nope", which is no entity/)
    expect(planExtendEntity(f, 'zz', 'end', [14, 0], 'v')).toMatchObject({ code: 'unknown-target' })
  })

  it('refuses an arc hit that wraps past the arc\'s own start', () => {
    const doc = sketchDoc(
      [{ id: 'arc', kind: 'arc' }, { id: 'h', kind: 'line' }],
      { arc: [0, 0, 5, 0, 90], h: [-10, 4, 10, 4] },
      [],
    )
    const plan = planExtendEntity(featureOf(doc), 'arc', 'end', [3, 4], 'h')
    expect('reason' in plan && plan.reason).toMatch(/inside the arc|behind the end/)
  })
})

describe('extend_entity history and drive parity', () => {
  it('undo restores the document byte for byte and redo repeats the extend', () => {
    const cell: { current: PartDoc | null } = { current: walledLineDoc() }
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
    session.execute({ type: 'extend_entity', featureId: 'sk', entityId: 'l', end: 'end', to: [14, 0], by: 'v' })
    const after = JSON.stringify(cell.current)
    expect(after).not.toBe(before)
    session.undo()
    expect(JSON.stringify(cell.current)).toBe(before)
    session.redo()
    expect(JSON.stringify(cell.current)).toBe(after)
  })

  it('refuses at the drive boundary with the applier\'s own reason', () => {
    const doc = walledLineDoc([{ id: 'fix', kind: 'fixed', target: '$lend' }])
    const plan = planExtendEntity(featureOf(doc), 'l', 'end', [14, 0], 'v')
    const step = (to: unknown, by: unknown, end: unknown = 'end') => ({ type: 'extend_entity', featureId: 'sk', entityId: 'l', end, to, by })
    const ctx = { doc: copy(doc), fieldSchema: () => null }
    const violation = mutationValueViolation('extend_entity', step([14, 0], 'v'), ctx)
    expect(violation!.message).toBe(`extend_entity: ${'reason' in plan ? plan.reason : ''}`)
    expect(mutationValueViolation('extend_entity', step([1, 'x'], 'v'), { doc: null, fieldSchema: () => null })!.message)
      .toMatch(/to must be 2 finite numbers/)
    expect(mutationValueViolation('extend_entity', step([14, 0], ''), { doc: null, fieldSchema: () => null })!.message)
      .toMatch(/by must be a non-empty entity id/)
    expect(mutationValueViolation('extend_entity', step([14, 0], 'v', 'middle'), { doc: null, fieldSchema: () => null })!.message)
      .toMatch(/end must be "start" or "end"/)
  })
})

describe.skipIf(!cutsBytes)('the drive sugar through the real extension query', () => {
  beforeAll(() => setSketchCutsBytes(cutsBytes))
  afterAll(() => setSketchCutsBytes(null))

  it('expands a bare {entityId, end} to the stored boundary', () => {
    const doc = walledLineDoc()
    const out = expandExtendSugar({ type: 'extend_entity', featureId: 'sk', entityId: 'l', end: 'end' }, doc, () => null)
    expect(out).toEqual({
      ok: true,
      mutation: { type: 'extend_entity', featureId: 'sk', entityId: 'l', end: 'end', to: [14, 0], by: 'v' },
    })
  })

  it('a click and a step on the same end store the same mutation', () => {
    const doc = walledLineDoc()
    const feature = featureOf(doc)
    const solved = unflattenGeometry(feature.initial ?? {}, feature.entities ?? [])
    const preview = resolveExtendPreview({
      activeFeatureId: 'sk',
      feature,
      solved,
      hoveredSelectionId: 'entity:sk:l',
      cursor: [9, 0.1],
      available: true,
      hitOf: (entityId, end) => extensionHit(solved, entityId, end),
    })
    expect(preview?.refusal).toBeNull()
    const sugar = expandExtendSugar({ type: 'extend_entity', featureId: 'sk', entityId: 'l', end: 'end' }, doc, () => null)
    expect(sugar).toMatchObject({ ok: true })
    expect(extendClickMutation(preview)).toEqual((sugar as { mutation: unknown }).mutation)
  })

  it('refuses when nothing stands ahead, and a mixed form', () => {
    const bare = sketchDoc([{ id: 'l', kind: 'line' }], { l: [0, 0, 10, 0] })
    expect(expandExtendSugar({ type: 'extend_entity', featureId: 'sk', entityId: 'l', end: 'end' }, bare, () => null))
      .toMatchObject({ ok: false, message: 'extend_entity: no boundary along the extension' })
    const doc = walledLineDoc()
    expect(expandExtendSugar({ type: 'extend_entity', featureId: 'sk', entityId: 'l', end: 'end', to: [14, 0] }, doc, () => null))
      .toMatchObject({ ok: false, message: expect.stringMatching(/send both `to` and `by`, or neither/) })
  })
})

describe.skipIf(!solveBytes || !cutsBytes)('extend_entity against the real solver', () => {
  beforeAll(() => {
    setSketchSolver(solveBytes!)
    setSketchTopology(topologyBytes)
  })
  afterAll(() => {
    setSketchSolver(null)
    setSketchTopology(null)
  })

  it('extends a fully constrained line and stays fully constrained with the end on the wall', () => {
    const doc = walledLineDoc()
    expect(solve(doc).status).toBe('fully_constrained')
    applyExtendEntity(doc, 'sk', 'l', 'end', [14, 0], 'v')
    const out = solve(doc)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
    expectGeometry(out.geometry?.l, [0, 0, 14, 0])
  })

  it('removes a line equal_length so the extended end stays on the wall', () => {
    // The equal_length is what determines the line's length before the extend;
    // keeping it would drag the end back to the fixed partner's length.
    const doc = sketchDoc(
      [{ id: 'l', kind: 'line' }, { id: 'm', kind: 'line' }, { id: 'v', kind: 'line' }, { id: 'o', kind: 'point' }],
      { l: [0, 0, 10, 0], m: [0, 5, 10, 5], v: [14, -2, 14, 2], o: [0, 0] },
      [
        { id: 'fo', kind: 'fixed', target: '$o' },
        { id: 'k_o', kind: 'coincident', a: '$lstart', b: '$o' },
        { id: 'h_l', kind: 'horizontal', target: '$l' },
        { id: 'f_m', kind: 'fixed', target: '$m' },
        { id: 'f_v', kind: 'fixed', target: '$v' },
        { id: 'eq', kind: 'equal_length', a: '$l', b: '$m' },
      ],
    )
    expect(solve(doc).status).toBe('fully_constrained')
    const before = copy(doc)
    applyExtendEntity(doc, 'sk', 'l', 'end', [14, 0], 'v')
    expect(byId(doc, 'eq')).toBeUndefined()
    expect(extendStepNote(
      { type: 'extend_entity', featureId: 'sk', entityId: 'l', end: 'end', to: [14, 0], by: 'v' },
      before,
      doc,
    )).toBe('extend removed 1 constraint: eq.')
    const out = solve(doc)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
    expectGeometry(out.geometry?.l, [0, 0, 14, 0])
  })

  it('the tie closes the last degree of freedom of an otherwise fixed arc', () => {
    // Centre, radius and the start angle are pinned; the end angle is free, so
    // the arc is underconstrained until the extend ties it to the fixed line.
    const doc = sketchDoc(
      [{ id: 'arc', kind: 'arc' }, { id: 'h', kind: 'line' }, { id: 'o', kind: 'point' }],
      { arc: [0, 0, 5, 0, 90], h: [-10, 4, 10, 4], o: [0, 0] },
      [
        { id: 'fo', kind: 'fixed', target: '$o' },
        { id: 'cc', kind: 'coincident', a: '$arccenter', b: '$o' },
        { id: 'rad', kind: 'radius', target: '$arc', value: 5 },
        { id: 'hs', kind: 'horizontal', a: '$arccenter', b: '$arcstart' },
        { id: 'fh', kind: 'fixed', target: '$h' },
      ],
    )
    expect(solve(doc).status).toBe('underconstrained')
    applyExtendEntity(doc, 'sk', 'arc', 'end', [-3, 4], 'h')
    const out = solve(doc)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
    expect(out.geometry?.arc?.[2]).toBeCloseTo(5, 6)
    const deg = (Math.atan2(4, -3) * 180) / Math.PI
    expect(out.geometry?.arc?.[4]).toBeCloseTo(deg, 4)
    // The end now sits on the line: radius 5 at that angle gives (-3, 4).
    expect(out.geometry?.arc?.[0]).toBeCloseTo(0, 6)
    expect(out.geometry?.arc?.[1]).toBeCloseTo(0, 6)
  })
})
