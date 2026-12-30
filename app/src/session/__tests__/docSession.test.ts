// @vitest-environment node
// The DocSession core, headless: no React, no stores, no workers. The frozen
// history-behaviour rows the session owns are transcribed here; the full
// transcript tables run in sessionTranscript.test.ts and the transaction
// scopes in transactions.test.ts.
import { describe, it, expect, vi } from 'vitest'
import { stringify as stringifyYaml } from 'yaml'
import {
  clampRollbackPosition,
  createDocSession,
  insertFeatureAt,
  type DocSession,
  type DocSessionDeps,
  type EditorFacts,
  type SessionEvent,
} from '@/session/DocSession'
import { MAX_UNDO_DEPTH } from '@/config/undoConfig'
import { hashSavedText, type DirtyFacts } from '@/session/dirty'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'
import type { PartDoc, Mutation, SketchData } from '@/types/cad'
import { createFakeSolveScheduler, type FakeSolveScheduler } from './fakeSolveScheduler'
import { sketchAt } from '@/testing/featureAccess'
import { PartSessionHandle } from '@/session/partSession'
import { applyAddCenterRect } from '@/utils/yamlMutations'

const baseDoc = (): PartDoc => ({
  version: 1,
  kind: 'part',
  features: [{ id: 'extrude-1', kind: 'extrude', label: 'first', extrude: { sketch: [], distance: 1 } }],
})

const pointSketchDoc = (): PartDoc => makeDoc(makeSketch('sk1', {
  entities: [{ id: 'l1', kind: 'line' }],
  initial: { l1: [0, 0, 10, 0] },
}))

const rollbackDoc = (): PartDoc => ({
  version: 1,
  kind: 'part',
  rollback: 2,
  features: [
    { id: 'f1', kind: 'sketch' },
    { id: 'f2', kind: 'extrude', extrude: { sketch: [], distance: 1 } },
    { id: 'f3', kind: 'fillet', fillet: { edges: [], radius: 1 } },
  ],
})

const rename = (label: string): Mutation =>
  ({ type: 'rename_feature', featureId: 'extrude-1', label })

const renameF1 = (label: string): Mutation =>
  ({ type: 'rename_feature', featureId: 'f1', label })

const labelOf = (doc: PartDoc | null) =>
  (doc?.features?.[0] as { label?: string } | undefined)?.label

interface Harness {
  session: DocSession
  solve: FakeSolveScheduler<PartDoc>
  facts: EditorFacts
  dirty: DirtyFacts
  doc: { current: PartDoc | null }
  // Mirrors the adapter's dirty mirror: after a session call, the UI-facing
  // facts carry the session's resolved flag.
  mirrorDirty: () => void
}

function makeSession(doc: PartDoc | null = baseDoc(), overrides: Partial<DocSessionDeps> = {}): Harness {
  const cell: { current: PartDoc | null } = { current: doc }
  const solve = createFakeSolveScheduler<PartDoc>()
  const facts: EditorFacts = { editingFeatureId: null, rollbackPosition: null }
  const dirty: DirtyFacts = { dirty: false, saves: 0, savedHash: null }
  const solveResults: { current: Record<string, SketchData> } = { current: {} }
  const session = createDocSession({
    cloneDoc: source => structuredClone(source),
    doc: { get: () => cell.current, set: next => { cell.current = next } },
    solve,
    solveResults: { get: () => solveResults.current, set: next => { solveResults.current = next } },
    editorFacts: () => facts,
    dirtyFacts: () => dirty,
    ...overrides,
  })
  return {
    session,
    solve,
    facts,
    dirty,
    doc: cell,
    mirrorDirty: () => {
      const decision = session.takeDirtyDecision()
      if (decision !== null) dirty.dirty = decision
    },
  }
}

describe('insertFeatureAt', () => {
  const docWithBuiltins = () => makeDoc(
    { id: 'Origin', kind: 'origin' },
    { id: 'Top', kind: 'plane' },
    { id: 'f1', kind: 'sketch' },
    { id: 'new', kind: 'sketch' },
  )

  it('never places a user feature above the built-ins', () => {
    const doc = docWithBuiltins()
    insertFeatureAt(doc, 'new', 0)
    expect(doc.features!.map(f => f.id)).toEqual(['Origin', 'Top', 'new', 'f1'])
  })

  it('clamps an index past the end to the last slot', () => {
    const doc = docWithBuiltins()
    insertFeatureAt(doc, 'new', 99)
    expect(doc.features!.map(f => f.id)).toEqual(['Origin', 'Top', 'f1', 'new'])
  })

  it('ignores a non-integer or missing feature instead of splicing', () => {
    const doc = docWithBuiltins()
    insertFeatureAt(doc, 'new', 1.5)
    insertFeatureAt(doc, 'missing', 0)
    expect(doc.features!.map(f => f.id)).toEqual(['Origin', 'Top', 'f1', 'new'])
  })
})

describe('execute', () => {
  it('lands a real mutation as one labelled entry, dirty, with an edit re-solve', () => {
    const { session, solve } = makeSession()
    const result = session.execute(rename('a'))

    expect(result).toEqual({ ok: true, createdIds: [] })
    expect(labelOf(session.getDoc())).toBe('a')
    expect(session.inspect().history).toEqual({ undo: ['rename extrude-1 to a'], redo: [] })
    expect(session.isDirty()).toBe(true)
    expect(solve.calls).toHaveLength(1)
    expect(solve.calls[0].doc).toEqual(session.getDoc())
    expect(solve.calls[0].opts).toEqual({ bypassCache: false, _suppressFirstSolve: true })
  })

  it('inserts a feature add at the slot it names instead of appending', () => {
    const { session } = makeSession(rollbackDoc())

    session.execute({
      type: 'add_fillet', featureId: 'new', label: 'Fillet 2', insertAt: 1,
    })

    expect(session.getDoc()!.features!.map(f => f.id)).toEqual(['f1', 'new', 'f2', 'f3'])
  })

  it('appends a feature add that names no slot', () => {
    const { session } = makeSession(rollbackDoc())

    session.execute({ type: 'add_fillet', featureId: 'new', label: 'Fillet 2' })

    expect(session.getDoc()!.features!.map(f => f.id)).toEqual(['f1', 'f2', 'f3', 'new'])
  })

  it('inserts a plane add through the same slot rule', () => {
    const { session } = makeSession(rollbackDoc())

    session.execute({ type: 'add_plane', featureId: 'plane1', insertAt: 2 })

    expect(session.getDoc()!.features!.map(f => f.id)).toEqual(['f1', 'f2', 'plane1', 'f3'])
  })

  it('inserts a variable add through the same slot rule', () => {
    // A variable has to precede every feature that names it, so its add carries
    // the same insertion slot as a sketch or plane add.
    const { session } = makeSession(rollbackDoc())

    session.execute({ type: 'add_variable', featureId: 'width', label: 'width', insertAt: 2 })

    expect(session.getDoc()!.features!.map(f => f.id)).toEqual(['f1', 'f2', 'width', 'f3'])
  })

  it('a refused insertion leaves the parked bar alone', () => {
    const { session, facts } = makeSession(rollbackDoc())
    facts.rollbackPosition = 3  // staged by the page for a row that never lands

    session.execute({
      type: 'add_extrude', featureId: 'bad', label: 'Bad', sketchQuery: '', distance: NaN, insertAt: 2,
    })

    expect(session.getDoc()!.features!.map(f => f.id)).toEqual(['f1', 'f2', 'f3'])
    expect(session.getDoc()!.rollback).toBe(2)
  })

  it('bars a group just past its inserts after a later mutation deletes an earlier feature', () => {
    // The selection-delete group inserts at the bar and can also delete a
    // feature above it; the bar follows the inserted row, not its old index.
    const { session } = makeSession(rollbackDoc())

    session.executeGroup([
      { type: 'add_fillet', featureId: 'new', insertAt: 2 },
      { type: 'delete_feature', featureId: 'f1' },
    ])

    expect(session.getDoc()!.features!.map(f => f.id)).toEqual(['f2', 'new', 'f3'])
    expect(session.getDoc()!.rollback).toBe(2)
  })

  it('keeps a group of inserts in the order its slots name', () => {
    // The delete-selection path emits one add per target at consecutive slots;
    // the session runs them in array order, so each lands after the last.
    const { session } = makeSession(rollbackDoc())

    session.executeGroup([
      { type: 'add_sketch', featureId: 'a', insertAt: 1 },
      { type: 'add_sketch', featureId: 'b', insertAt: 2 },
    ])

    expect(session.getDoc()!.features!.map(f => f.id)).toEqual(['f1', 'a', 'b', 'f2', 'f3'])
    expect(session.getDoc()!.rollback).toBe(3)
  })

  it('reports the ids a dispatch created', () => {
    const { session } = makeSession(pointSketchDoc())

    expect(session.execute({
      type: 'add_entity', featureId: 'sk1', kind: 'point', params: [5, 5], entityId: 'pt1',
    })).toEqual({ ok: true, createdIds: ['pt1'] })

    expect(session.execute({
      type: 'add_extrude', featureId: 'ex1', label: 'Ext', sketchQuery: '@sk1', distance: 10,
    })).toEqual({ ok: true, createdIds: ['ex1'] })
  })

  it('reports an entity whose id already exists in another sketch', () => {
    // Entity ids are scoped to their sketch, so a collision with another sketch
    // still means this one gained an entity; the diff must name it. This is the
    // shape the unseeded drive source used to produce, and why createdIds came
    // back empty there.
    const { session } = makeSession(makeDoc(
      makeSketch('sk1', { entities: [{ id: 'shared', kind: 'point' }], initial: { shared: [0, 0] } }),
      makeSketch('sk2'),
    ))

    expect(session.execute({
      type: 'add_entity', featureId: 'sk2', kind: 'point', params: [1, 1], entityId: 'shared',
    })).toEqual({ ok: true, createdIds: ['shared'] })
  })

  it('reports the minted id of a created constraint', () => {
    const { session } = makeSession(pointSketchDoc())
    const result = session.execute({
      type: 'add_constraint', featureId: 'sk1', kind: 'horizontal', targets: ['entity:sk1:l1'],
    })

    const minted = sketchAt(session.getDoc()!).constraints?.[0]?.id
    expect(minted).toBeDefined()
    expect(result).toEqual({ ok: true, createdIds: [minted] })
  })

  it('executeGroup reports every id the group created', () => {
    const { session } = makeSession(pointSketchDoc())
    const result = session.executeGroup([
      { type: 'add_entity', featureId: 'sk1', kind: 'point', params: [5, 5], entityId: 'pt1' },
      // The constraint depends on the entity minted in the same group, and a
      // fixed holds a point, so both ids are real.
      { type: 'add_constraint', featureId: 'sk1', kind: 'fixed', targets: ['entity:sk1:pt1'] },
    ])

    const minted = sketchAt(session.getDoc()!).constraints?.[0]?.id
    expect(result).toEqual({ ok: true, createdIds: ['pt1', minted] })
  })

  it('reports the authored ids of a rectangle in its role order', () => {
    const { session } = makeSession(makeDoc(makeSketch('sk1')))

    expect(session.execute({
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [10, 6],
      entityIds: ['b', 'r', 't', 'l'],
    })).toEqual({ ok: true, createdIds: ['b', 'r', 't', 'l'], constraints: 8 })

    const sketch = sketchAt(session.getDoc()!)
    expect(sketch.initial).toMatchObject({
      b: [0, 0, 10, 0], r: [10, 0, 10, 6], t: [10, 6, 0, 6], l: [0, 6, 0, 0],
    })
  })

  it('keeps an authored entity id that matches a constraint id in another sketch', () => {
    // Entity ids are sketch-scoped while constraint ids share the same text
    // space, so only the ids this apply created may collapse to a count.
    const { session } = makeSession(makeDoc(
      makeSketch('sk1', {
        entities: [{ id: 'l1', kind: 'line' }],
        initial: { l1: [0, 0, 1, 0] },
        constraints: [{ id: 'c1', kind: 'horizontal', target: '$l1' }],
      }),
      makeSketch('sk2'),
    ))

    expect(session.execute({
      type: 'add_rect', featureId: 'sk2', p0: [0, 0], p1: [1, 1],
      entityIds: ['c1', 'r', 't', 'l'],
    })).toEqual({ ok: true, createdIds: ['c1', 'r', 't', 'l'], constraints: 8 })
  })

  it('returns an error Result and records a diagnostic when there is no document', () => {
    const { session } = makeSession(null)

    expect(session.execute(rename('a'))).toEqual({
      ok: false, code: 'no-document', message: expect.any(String),
    })
    expect(session.diagnostics()).toEqual([
      { code: 'no-document', message: expect.stringContaining('no document') },
    ])
  })
})

describe('created ids of the sketch copy sugar', () => {
  const mirrorDoc = () => makeDoc(makeSketch('sk1', {
    entities: [
      { id: 'ax', kind: 'line' },
      { id: 'l1', kind: 'line' },
      { id: 'l2', kind: 'line' },
    ],
    initial: { ax: [0, -1, 0, 5], l1: [2, 0, 2, 4], l2: [2, 4, 4, 4] },
    constraints: [{ id: 'k1', kind: 'length', a: '$l1', value: 4 }],
  }))

  it('mirror_entities names its copies in source order and counts the carried constraints', () => {
    const { session } = makeSession(mirrorDoc())

    const result = session.execute({
      type: 'mirror_entities', featureId: 'sk1', sourceIds: ['l1', 'l2'], line: 'ax',
    })

    const sketch = sketchAt(session.getDoc()!)
    const copies = sketch.entities!.slice(3)
    expect(copies).toHaveLength(2)
    expect(result).toEqual({ ok: true, createdIds: copies.map(e => e.id), constraints: 1 })
    // The first copy is the mirror of l1 and the second of l2.
    expect(sketch.initial![copies[0].id]).toEqual([-2, 0, -2, 4])
    expect(sketch.initial![copies[1].id]).toEqual([-2, 4, -4, 4])
  })

  it('does not report a source that mirrors to itself', () => {
    // `self` crosses the vertical axis, so it is its own image and no copy is
    // minted for it; only l2's copy is in the list.
    const { session } = makeSession(makeDoc(makeSketch('sk1', {
      entities: [
        { id: 'ax', kind: 'line' },
        { id: 'self', kind: 'line' },
        { id: 'l2', kind: 'line' },
      ],
      initial: { ax: [0, -1, 0, 5], self: [-2, 0, 2, 0], l2: [2, 0, 2, 4] },
    })))

    const result = session.execute({
      type: 'mirror_entities', featureId: 'sk1', sourceIds: ['self', 'l2'], line: 'ax',
    })

    const sketch = sketchAt(session.getDoc()!)
    const copies = sketch.entities!.slice(3)
    expect(copies).toHaveLength(1)
    expect(result).toEqual({ ok: true, createdIds: [copies[0].id], constraints: 0 })
  })

  it('pattern_entities names one id per copy in instance order', () => {
    const { session } = makeSession(makeDoc(makeSketch('sk1', {
      entities: [{ id: 'l1', kind: 'line' }],
      initial: { l1: [0, 0, 10, 0] },
    })))

    const result = session.execute({
      type: 'pattern_entities', featureId: 'sk1', sourceIds: ['l1'], mode: 'linear', count: 3, pitch: 5,
    })

    const sketch = sketchAt(session.getDoc()!)
    expect(sketch.entities!.slice(1).map(e => e.id)).toHaveLength(2)
    expect(result).toEqual({
      ok: true, createdIds: sketch.entities!.slice(1).map(e => e.id), constraints: 0,
    })
  })

  it('fillet_corners reports the dimensions it replaced, old id to new id', () => {
    const rect = makeSketch('sk1', {
      entities: [
        { id: 'b', kind: 'line' }, { id: 'r', kind: 'line' },
        { id: 't', kind: 'line' }, { id: 'l', kind: 'line' },
      ],
      initial: {
        b: [0, 0, 40, 0], r: [40, 0, 40, 30],
        t: [40, 30, 0, 30], l: [0, 30, 0, 0],
      },
      constraints: [
        { id: 'k1', kind: 'coincident', a: '$bend', b: '$rstart' },
        { id: 'k2', kind: 'coincident', a: '$rend', b: '$tstart' },
        { id: 'k3', kind: 'coincident', a: '$tend', b: '$lstart' },
        { id: 'k4', kind: 'coincident', a: '$lend', b: '$bstart' },
        { id: 'k5', kind: 'equal_length', a: '$b', b: '$t' },
        { id: 'k6', kind: 'equal_length', a: '$r', b: '$l' },
        { id: 'k7', kind: 'horizontal', target: '$b' },
        { id: 'k8', kind: 'vertical', target: '$r' },
        { id: 'len_b', kind: 'length', target: '$b', value: 40 },
        { id: 'len_r', kind: 'length', target: '$r', value: 30 },
      ],
    })
    const { session } = makeSession(makeDoc(rect))

    const result = session.execute({
      type: 'fillet_corners', featureId: 'sk1', radius: 3,
      corners: [
        { a: 'b', aVertex: 'start', b: 'l', bVertex: 'end', side: 'convex' },
        { a: 'b', aVertex: 'end', b: 'r', bVertex: 'start', side: 'convex' },
        { a: 'r', aVertex: 'end', b: 't', bVertex: 'start', side: 'convex' },
        { a: 't', aVertex: 'end', b: 'l', bVertex: 'start', side: 'convex' },
      ],
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    const pairs = result.replacedConstraints ?? []
    expect(pairs.map(p => p.from).sort()).toEqual(['len_b', 'len_r'])
    const f = sketchAt(session.getDoc()!)
    const byId = new Map((f.constraints ?? []).map(c => [c.id, c]))
    const values = pairs.map(p => [byId.get(p.to)!.kind, byId.get(p.to)!.value]).sort()
    expect(values).toEqual([['line_distance', 30], ['line_distance', 40]])
    for (const pair of pairs) expect(byId.has(pair.from)).toBe(false)
  })

  it('fillet_corners names one arc per corner and counts the new constraints', () => {
    const { session } = makeSession(makeDoc(makeSketch('sk1', {
      entities: [
        { id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' },
        { id: 'l3', kind: 'line' }, { id: 'l4', kind: 'line' },
      ],
      initial: {
        l1: [0, 0, 10, 0], l2: [10, 0, 10, 10],
        l3: [20, 0, 30, 0], l4: [30, 0, 30, 10],
      },
    })))
    const before = sketchAt(session.getDoc()!).constraints?.length ?? 0

    const result = session.execute({
      type: 'fillet_corners', featureId: 'sk1', radius: 1,
      corners: [
        { a: 'l1', aVertex: 'end', b: 'l2', bVertex: 'start', side: 'convex' },
        { a: 'l3', aVertex: 'end', b: 'l4', bVertex: 'start', side: 'convex' },
      ],
    })

    const sketch = sketchAt(session.getDoc()!)
    const arcs = sketch.entities!.filter(e => e.kind === 'arc')
    expect(arcs).toHaveLength(2)
    const createdConstraints = (sketch.constraints?.length ?? 0) - before
    expect(result).toEqual({
      ok: true, createdIds: arcs.map(e => e.id), constraints: createdConstraints,
    })
  })

  it('fillet_corners repeats the merged circle id once per corner', () => {
    const { session } = makeSession(makeDoc(makeSketch('sk1', {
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
    })))
    const beforeIds = new Set(sketchAt(session.getDoc()!).constraints!.map(c => c.id))
    const result = session.execute({
      type: 'fillet_corners', featureId: 'sk1', radius: 5,
      corners: [
        { a: 'b', aVertex: 'end', b: 'r', bVertex: 'start' },
        { a: 'r', aVertex: 'end', b: 't', bVertex: 'start' },
        { a: 't', aVertex: 'end', b: 'l', bVertex: 'start' },
        { a: 'l', aVertex: 'end', b: 'b', bVertex: 'start' },
      ],
    })
    const sketch = sketchAt(session.getDoc()!)
    const circles = sketch.entities!.filter(e => e.kind === 'circle')
    expect(circles).toHaveLength(1)
    expect(result).toEqual({
      ok: true,
      createdIds: [circles[0].id, circles[0].id, circles[0].id, circles[0].id],
      constraints: sketch.constraints!.filter(c => !beforeIds.has(c.id)).length,
    })
  })

  it('fillet_corners repeats a merged arc id and keeps an extended arc id', () => {
    const mergedDoc = makeSketch('sk1', {
      entities: [
        { id: 'b', kind: 'line' }, { id: 'r', kind: 'line' },
        { id: 't', kind: 'line' }, { id: 'l', kind: 'line' },
      ],
      initial: {
        b: [-10, -3, 10, -3], r: [10, -3, 10, 3],
        t: [10, 3, -10, 3], l: [-10, 3, -10, -3],
      },
      constraints: [
        { id: 'k0', kind: 'coincident', a: '$bend', b: '$rstart' },
        { id: 'k1', kind: 'coincident', a: '$rend', b: '$tstart' },
        { id: 'k2', kind: 'coincident', a: '$tend', b: '$lstart' },
        { id: 'k3', kind: 'coincident', a: '$lend', b: '$bstart' },
      ],
    })
    const merged = makeSession(makeDoc(mergedDoc))
    const mergedResult = merged.session.execute({
      type: 'fillet_corners', featureId: 'sk1', radius: 3,
      corners: [
        { a: 'b', aVertex: 'end', b: 'r', bVertex: 'start' },
        { a: 'r', aVertex: 'end', b: 't', bVertex: 'start' },
      ],
    })
    const arc = sketchAt(merged.session.getDoc()!).entities!
      .find(entity => entity.kind === 'arc')!
    expect(mergedResult).toMatchObject({ ok: true, createdIds: [arc.id, arc.id] })

    const extendedDoc = makeSketch('sk1', {
      entities: [
        { id: 'b', kind: 'line' }, { id: 'r', kind: 'line' },
        { id: 't', kind: 'line' }, { id: 'l', kind: 'line' },
      ],
      initial: {
        b: [-5, -5, 5, -5], r: [5, -5, 5, 5],
        t: [5, 5, -5, 5], l: [-5, 5, -5, -5],
      },
      constraints: [],
    })
    const extended = makeSession(makeDoc(extendedDoc))
    const first = extended.session.execute({
      type: 'fillet_corners', featureId: 'sk1', radius: 5,
      corners: [{ a: 'b', aVertex: 'end', b: 'r', bVertex: 'start' }],
    })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const arcId = first.createdIds[0]
    const second = extended.session.execute({
      type: 'fillet_corners', featureId: 'sk1', radius: 5,
      corners: [{ a: 'r', aVertex: 'end', b: 't', bVertex: 'start' }],
    })
    expect(second).toMatchObject({ ok: true, createdIds: [arcId] })
  })

  it('fillet_corners does not pair a dropped length with a placement line_distance', () => {
    const doc = makeDoc(makeSketch('sk1', { entities: [], initial: {}, constraints: [] }))
    applyAddCenterRect(
      doc, 'sk1', [0, 0], [10, 5], '@builtin_origin', null,
      ['b', 'r', 't', 'l', 'c'], true,
    )
    const feature = sketchAt(doc)
    feature.entities!.push({ id: 'q', kind: 'line' })
    feature.initial!.q = [0, 0, 0, 1]
    const midpoint = feature.constraints!.find(c => c.kind === 'midpoint')!
    midpoint.point = '$qstart'
    feature.constraints!.push({ id: 'len_l', kind: 'length', target: '$l', value: 10 })
    const { session } = makeSession(doc)
    const result = session.execute({
      type: 'fillet_corners', featureId: 'sk1', radius: 5,
      corners: [
        { a: 't', aVertex: 'end', b: 'l', bVertex: 'start' },
        { a: 'l', aVertex: 'end', b: 'b', bVertex: 'start' },
      ],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const from = (result.replacedConstraints ?? []).map(pair => pair.from)
    expect(from).not.toContain('len_l')
    const after = sketchAt(session.getDoc()!)
    expect(after.constraints!.some(c =>
      c.kind === 'line_distance' && c.b === '$qstart' && c.value === 10)).toBe(true)
  })

  it('fillet_corners does not pair a dropped length with a same-value radius', () => {
    const { session } = makeSession(makeDoc(makeSketch('sk1', {
      entities: [
        { id: 'b', kind: 'line' }, { id: 'r', kind: 'line' },
        { id: 't', kind: 'line' }, { id: 'l', kind: 'line' },
      ],
      initial: {
        b: [-5, -5, 5, -5], r: [5, -5, 5, 5],
        t: [5, 5, -5, 5], l: [-5, 5, -5, -5],
      },
      constraints: [
        { id: 'len', kind: 'length', target: '$b', value: 5 },
      ],
    })))
    const result = session.execute({
      type: 'fillet_corners', featureId: 'sk1', radius: 5,
      corners: [
        { a: 'b', aVertex: 'end', b: 'r', bVertex: 'start' },
        { a: 'r', aVertex: 'end', b: 't', bVertex: 'start' },
        { a: 't', aVertex: 'end', b: 'l', bVertex: 'start' },
        { a: 'l', aVertex: 'end', b: 'b', bVertex: 'start' },
      ],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.replacedConstraints).toBeUndefined()
    const sketch = sketchAt(session.getDoc()!)
    expect(sketch.constraints!.some(c => c.kind === 'radius' && c.value === 5)).toBe(true)
  })
})

describe('the no-op guard', () => {
  it('N01: a same-value setter is a dead step', () => {
    const { session, solve } = makeSession()

    expect(session.execute(rename('first'))).toEqual({ ok: true, createdIds: [], noOp: true })
    expect(session.inspect().history.undo).toEqual([])
    expect(session.isDirty()).toBe(false)
    expect(solve.calls).toHaveLength(0)
  })

  it('N01: a same-value body-style write is a dead step', () => {
    const { session, solve } = makeSession({
      ...baseDoc(),
      part_style: { b1: { color: '#ff0000' } },
    })

    expect(session.execute({ type: 'set_part_color', bodyId: 'b1', color: '#ff0000' }))
      .toEqual({ ok: true, createdIds: [], noOp: true })
    expect(session.inspect().history.undo).toEqual([])
    expect(session.isDirty()).toBe(false)
    expect(solve.calls).toHaveLength(0)
  })

  it('N03: an unresolvable add_constraint is a dead step', () => {
    const { session, solve } = makeSession(pointSketchDoc())

    expect(session.execute({
      type: 'add_constraint', featureId: 'sk1', kind: 'coincident', targets: ['dock:sk1:noSuchHost'],
    })).toEqual({ ok: true, createdIds: [], noOp: true })
    expect(session.inspect().history.undo).toEqual([])
    expect(session.isDirty()).toBe(false)
    expect(solve.calls).toHaveLength(0)
  })

  it('N03: a delete naming an absent entity is a dead step', () => {
    const { session, solve } = makeSession(pointSketchDoc())

    expect(session.execute({ type: 'delete', targets: ['entity:sk1:ghost'] }))
      .toEqual({ ok: true, createdIds: [], noOp: true })
    expect(session.inspect().history.undo).toEqual([])
    expect(session.isDirty()).toBe(false)
    expect(solve.calls).toHaveLength(0)
  })

  it('a refused creator is a dead step, so the headless net can name it', () => {
    const doc = pointSketchDoc()
    sketchAt(doc).entities!.push({ id: 'pt1', kind: 'point' })
    sketchAt(doc).initial!.pt1 = [2, 3]
    const { session, solve } = makeSession(doc)
    const projection = {
      type: 'add_projected_entity' as const,
      featureId: 'sk1', kind: 'point', source: '@builtin_origin', entityId: 'o',
    }
    const first = session.execute(projection)
    expect(first).toMatchObject({ ok: true })
    expect(first.ok && first.createdIds).toContain('o')
    expect(session.inspect().history.undo).toHaveLength(1)
    const before = structuredClone(session.getDoc())

    // The applier refuses a second projection on the same entity. The UI still
    // gets an ok (the user's pick simply did nothing) and no second entry.
    expect(session.execute(projection)).toEqual({ ok: true, createdIds: [], noOp: true })
    expect(session.getDoc()).toEqual(before)
    expect(session.inspect().history.undo).toHaveLength(1)
    expect(solve.calls).toHaveLength(1)
  })

  it('N04: a deliberately unguarded no-op still lands its entry', () => {
    const { session, solve } = makeSession()

    session.execute({ type: 'delete_feature', featureId: 'ghost' })

    expect(session.inspect().history.undo).toEqual(['delete feature ghost'])
    expect(session.isDirty()).toBe(true)
    expect(solve.calls).toHaveLength(1)
  })

  it('N08: a bare label carrier lands its entry without a doc change', () => {
    const { session } = makeSession()
    const before = structuredClone(session.getDoc())

    session.execute({ type: 'preview_commit', description: 'apply previewed color' })

    expect(session.getDoc()).toEqual(before)
    expect(session.inspect().history.undo).toEqual(['apply previewed color'])
  })
})

describe('executeGroup', () => {
  it('G01: a group is one entry that undo reverts whole', () => {
    const { session } = makeSession(pointSketchDoc())
    const before = structuredClone(session.getDoc())

    session.executeGroup([
      { type: 'add_entity', featureId: 'sk1', kind: 'point', params: [5, 5], entityId: 'pt1' },
      // Two real mutations, the second naming the entity the first minted, so
      // the single history entry below proves the group collapsed them.
      { type: 'add_constraint', featureId: 'sk1', kind: 'fixed', targets: ['entity:sk1:pt1'] },
    ])

    expect(session.inspect().history.undo).toEqual(['add point in sk1'])
    expect(session.undo()).toBe(true)
    expect(session.getDoc()).toEqual(before)
  })

  it('G02: an all-no-op group pushes nothing and stays clean', () => {
    const { session, solve } = makeSession()

    expect(session.executeGroup([rename('first')])).toEqual({ ok: true, createdIds: [], noOp: true })
    expect(session.inspect().history.undo).toEqual([])
    expect(session.isDirty()).toBe(false)
    expect(solve.calls).toHaveLength(0)
  })

  it('G03: a one-element group lands the same entry as the single path', () => {
    const single = makeSession()
    single.session.execute(rename('a'))

    const group = makeSession()
    group.session.executeGroup([rename('a')])

    expect(group.session.getDoc()).toEqual(single.session.getDoc())
    expect(group.session.inspect().history).toEqual(single.session.inspect().history)
  })

  it('an empty group is a no-op success', () => {
    const { session, solve } = makeSession()

    expect(session.executeGroup([])).toEqual({ ok: true, createdIds: [] })
    expect(solve.calls).toHaveLength(0)
  })

  it('D06: only the drag family bypasses the solve cache; a group never does', () => {
    const { session, solve } = makeSession(pointSketchDoc())
    session.execute({
      type: 'move_vertex', featureId: 'sk1', entityId: 'l1', vertexKey: 'start', to: [1, 1],
      solvedGeometry: { l1: [1, 1, 10, 0] },
    })
    expect(solve.calls.at(-1)?.opts).toEqual({
      bypassCache: true,
      dragAnchor: { featureId: 'sk1', entityId: 'l1' },
      _suppressFirstSolve: true,
    })

    const grouped = makeSession(pointSketchDoc())
    grouped.session.executeGroup([
      { type: 'add_entity', featureId: 'sk1', kind: 'point', params: [5, 5], entityId: 'pt1' },
      { type: 'add_constraint', featureId: 'sk1', kind: 'fixed', targets: ['entity:sk1:pt1'] },
    ])
    expect(grouped.solve.calls.at(-1)?.opts).toEqual({ _suppressFirstSolve: true })
  })
})

// A draft committed by the feature edit's OK / Cancel press lands while the
// exit re-solve is about to run at the restored bar. Its own solve would be
// built at the edit pin and paint the truncated stack first, so the caller
// asks this apply to land without one. The document write, the journal entry
// and the dirty flag must all still happen.
describe('an apply whose solve the exit press owns', () => {
  const journalSink = () => ({
    onBeforeApply: vi.fn(),
    onDocChange: vi.fn(),
    onDocReset: vi.fn(),
  })

  it('execute lands, dirties and journals the mutation without a solve request', () => {
    const sink = journalSink()
    const { session, solve } = makeSession(baseDoc(), { journal: sink })
    const events: SessionEvent[] = []
    session.subscribe(event => events.push(event))

    expect(session.execute(rename('a'), { suppressSolve: true })).toEqual({ ok: true, createdIds: [] })

    expect(labelOf(session.getDoc())).toBe('a')
    expect(session.isDirty()).toBe(true)
    expect(session.inspect().history.undo).toEqual(['rename extrude-1 to a'])
    expect(sink.onBeforeApply).toHaveBeenCalledTimes(1)
    expect(sink.onDocChange).toHaveBeenCalledTimes(1)
    expect(sink.onDocChange.mock.calls[0][0]).toMatchObject({ kind: 'mutation', label: 'rename extrude-1 to a' })
    // Only the solve request is skipped: the adapter still has to re-render.
    expect(events).toContainEqual({ type: 'changed' })
    expect(solve.calls).toHaveLength(0)
  })

  it('executeGroup does the same, and the next ordinary execute solves once', () => {
    const sink = journalSink()
    const { session, solve } = makeSession(baseDoc(), { journal: sink })

    session.executeGroup([rename('a')], { suppressSolve: true })

    expect(labelOf(session.getDoc())).toBe('a')
    expect(session.inspect().history.undo).toEqual(['rename extrude-1 to a'])
    expect(sink.onDocChange).toHaveBeenCalledTimes(1)
    expect(solve.calls).toHaveLength(0)

    session.execute(rename('b'))

    expect(solve.calls).toHaveLength(1)
    expect(solve.calls[0].doc).toEqual(session.getDoc())
  })

  it('still prunes the live solve results and stashes a deleted feature for the undo', () => {
    const snapshot = { solved: {} } as SketchData
    const results: { current: Record<string, SketchData> } = { current: { f3: snapshot } }
    const { session, solve } = makeSession(rollbackDoc(), {
      solveResults: { get: () => results.current, set: next => { results.current = next } },
    })

    session.execute({ type: 'delete_feature', featureId: 'f3' }, { suppressSolve: true })

    expect(solve.calls).toHaveLength(0)
    expect(results.current.f3).toBeUndefined()

    // The undo's re-solve is handed the stashed snapshot, so the suppressed
    // apply kept the fallback even though it requested no solve of its own.
    session.undo()
    expect(solve.calls.at(-1)?.opts._restoreSolveResults).toEqual({ f3: snapshot })
  })
})

describe('undo and redo', () => {
  it('H09/H11: undo swaps in the entry doc, crosses the label, dirties, emits and re-solves', () => {
    const { session, solve } = makeSession()
    const events: SessionEvent[] = []
    session.subscribe(event => { if (event.type === 'historyRestored') events.push(event) })

    session.execute(rename('a'))
    const afterFirst = structuredClone(session.getDoc())
    session.execute(rename('b'))
    const afterSecond = structuredClone(session.getDoc())

    expect(session.undo()).toBe(true)

    expect(session.getDoc()).toEqual(afterFirst)
    expect(session.inspect().history).toEqual({
      undo: ['rename extrude-1 to a'],
      redo: ['rename extrude-1 to b'],
    })
    expect(session.isDirty()).toBe(true)
    expect(events).toEqual([{
      type: 'historyRestored',
      direction: 'undo',
      inSession: false,
      entry: { label: 'rename extrude-1 to b', doc: afterFirst, meta: rename('b') },
    }])
    // H11: the restored doc is re-solved, with no edit suppression.
    expect(solve.calls.at(-1)?.doc).toEqual(afterFirst)
    expect(solve.calls.at(-1)?.opts).toEqual({})

    expect(session.redo()).toBe(true)
    expect(session.getDoc()).toEqual(afterSecond)
    expect(events[1]).toEqual({
      type: 'historyRestored',
      direction: 'redo',
      inSession: false,
      entry: { label: 'rename extrude-1 to b', doc: afterSecond, meta: rename('b') },
    })
  })

  it('undoes the first plane bind and its plane hide as one step, and redo hides them again', () => {
    const doc = makeDoc(
      { id: 'Origin', kind: 'origin' },
      { id: 'Top', kind: 'plane' },
      { id: 'Front', kind: 'plane' },
      { id: 'Right', kind: 'plane' },
      { id: 'sk1', kind: 'sketch' },
    )
    const { session } = makeSession(doc)
    const before = structuredClone(session.getDoc())
    const planeVisible = (id: string) =>
      session.getDoc()!.features!.find(f => f.id === id)?.visible
    const sketchPlane = () => {
      const feature = session.getDoc()!.features!.find(f => f.id === 'sk1')
      return feature?.kind === 'sketch' ? feature.plane : undefined
    }

    session.execute({ type: 'set_feature_plane', featureId: 'sk1', plane: '@builtin_plane_front' })

    // The hide rides in the bind's own entry; there is no second step to undo.
    expect(session.inspect().history.undo).toEqual(['set plane of sk1 to @builtin_plane_front'])
    for (const id of ['Top', 'Front', 'Right']) expect(planeVisible(id)).toBe(false)

    expect(session.undo()).toBe(true)
    expect(session.getDoc()).toEqual(before)

    expect(session.redo()).toBe(true)
    expect(sketchPlane()).toBe('@builtin_plane_front')
    for (const id of ['Top', 'Front', 'Right']) expect(planeVisible(id)).toBe(false)
  })

  it('H04/H05: undo and redo on an empty stack are inert', () => {
    const { session, solve } = makeSession()
    const listener = vi.fn()
    session.subscribe(listener)

    expect(session.undo()).toBe(false)
    expect(session.redo()).toBe(false)

    expect(listener).not.toHaveBeenCalled()
    expect(solve.calls).toHaveLength(0)
    expect(session.isDirty()).toBe(false)
  })

  it('H01: a push after an undo clears the redo branch', () => {
    const { session } = makeSession()
    session.execute(rename('a'))
    session.undo()

    session.execute(rename('c'))

    expect(session.inspect().history).toEqual({ undo: ['rename extrude-1 to c'], redo: [] })
  })

  it('a capped push lowers the session floor with the trim, so it never reaches past the session', () => {
    const h = makeSession()
    // Fill past the cap: the session opens on a full stack, so every in-session
    // push trims exactly one pre-session entry and the floor has to follow it.
    for (let i = 0; i < MAX_UNDO_DEPTH + 2; i++) h.session.pushUndo(`pre ${i}`, baseDoc())
    expect(h.session.historyEntries().undo).toHaveLength(MAX_UNDO_DEPTH)

    h.session.begin('edit', { suppressed: false })
    for (let i = 0; i < 3; i++) h.session.execute({ type: 'add_sketch', featureId: `s${i}`, label: `S${i}` })
    expect(h.session.historyEntries().undo).toHaveLength(MAX_UNDO_DEPTH)

    // Three trims moved the floor from the cap down by three; all three
    // session entries are still undoable in-session.
    for (let i = 0; i < 3; i++) expect(h.session.undo()).toBe(true)

    // A nonzero floor: the three surviving pre-session entries are below it, so
    // the next undo is dead rather than reaching past the session.
    expect(h.session.historyEntries().undo).toHaveLength(MAX_UNDO_DEPTH - 3)
    expect(h.session.canUndo()).toBe(false)
    expect(h.session.undo()).toBe(false)
    expect(h.session.transactions()).toHaveLength(1)
  })

  it('execute does not emit a history move', () => {
    const { session } = makeSession()
    const moves = vi.fn()
    session.subscribe(event => { if (event.type === 'historyRestored') moves() })

    session.execute(rename('a'))

    expect(moves).not.toHaveBeenCalled()
  })

  it('cancelling an edit rewinds a derived edit_frame to its pre-edit value', () => {
    const doc = pointSketchDoc()
    const sketch = doc.features![0]
    if (sketch.kind !== 'sketch') throw new Error('unreachable')
    const preEdit = {
      rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] as [number, number, number, number, number, number, number, number, number],
      origin: [0, 0, 0] as [number, number, number],
    }
    sketch.edit_frame = preEdit
    // The session reconciles the live doc in place, so the expected frame is
    // captured as its own copy before the derive rewrites the row.
    const preEditValue = structuredClone(preEdit)
    const { session } = makeSession(doc)
    const opened = session.begin('edit', { suppressed: false })
    expect(opened.ok).toBe(true)
    if (!opened.ok) return

    // The edit re-picks the plane and its solve lands: the write-back installs
    // the new frame without a history entry.
    const derived = structuredClone(session.getDoc()!)
    const derivedSketch = derived.features![0]
    if (derivedSketch.kind !== 'sketch') throw new Error('unreachable')
    derivedSketch.edit_frame = {
      rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      origin: [9, 9, 9],
    }
    expect(session.applyDerived(derived, session.docVersion())).toBe(true)
    expect(session.historyEntries().undo).toEqual([])

    expect(session.cancel(opened.id).ok).toBe(true)
    const restored = session.getDoc()!.features![0]
    if (restored.kind !== 'sketch') throw new Error('unreachable')
    expect(restored.edit_frame).toEqual(preEditValue)
  })

  it('clearing the plane in an edit drops edit_frame on OK and restores both on Cancel', () => {
    const frame = {
      rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] as [number, number, number, number, number, number, number, number, number],
      origin: [1, 2, 3] as [number, number, number],
    }
    const makePlaced = (): PartDoc => {
      const doc = makeDoc(makeSketch('sk1', {
        plane: '@builtin_plane_top',
        entities: [{ id: 'l1', kind: 'line' }],
        initial: { l1: [0, 0, 10, 0] },
      }))
      const sketch = doc.features![0]
      if (sketch.kind !== 'sketch') throw new Error('unreachable')
      sketch.edit_frame = structuredClone(frame)
      return doc
    }
    const row = (session: DocSession) => {
      const feature = session.getDoc()!.features!.find(f => f.id === 'sk1')
      if (feature?.kind !== 'sketch') throw new Error('unreachable')
      return feature
    }

    const ok = makeSession(makePlaced())
    const openOk = ok.session.begin('edit', { suppressed: false })
    expect(openOk.ok).toBe(true)
    if (!openOk.ok) return
    ok.session.execute({ type: 'set_feature_plane', featureId: 'sk1', plane: '' })
    expect(row(ok.session).plane).toBe('')
    expect(row(ok.session).edit_frame).toBeUndefined()
    expect(ok.session.commit(openOk.id).ok).toBe(true)
    expect(row(ok.session).plane).toBe('')
    expect(row(ok.session).edit_frame).toBeUndefined()

    const original = makePlaced()
    const cancel = makeSession(structuredClone(original))
    const openCancel = cancel.session.begin('edit', { suppressed: false })
    expect(openCancel.ok).toBe(true)
    if (!openCancel.ok) return
    cancel.session.execute({ type: 'set_feature_plane', featureId: 'sk1', plane: '' })
    expect(row(cancel.session).plane).toBe('')
    expect(row(cancel.session).edit_frame).toBeUndefined()
    expect(cancel.session.cancel(openCancel.id).ok).toBe(true)
    expect(JSON.stringify(cancel.session.getDoc())).toBe(JSON.stringify(original))
    expect(row(cancel.session).plane).toBe('@builtin_plane_top')
    expect(row(cancel.session).edit_frame).toEqual(frame)
  })

  it('a derived edit_frame write records no undo entry', () => {
    const { session } = makeSession(pointSketchDoc())
    const derived = structuredClone(session.getDoc()!)
    const sketch = derived.features![0]
    if (sketch.kind !== 'sketch') throw new Error('unreachable')
    sketch.edit_frame = {
      rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      origin: [1, 2, 3],
    }
    expect(session.applyDerived(derived, session.docVersion())).toBe(true)
    expect(session.historyEntries().undo).toEqual([])
    expect(session.canUndo()).toBe(false)
  })

  it('unsubscribing stops the events', () => {
    const { session } = makeSession()
    const listener = vi.fn()
    const unsubscribe = session.subscribe(listener)
    unsubscribe()

    session.execute(rename('a'))
    session.undo()

    expect(listener).not.toHaveBeenCalled()
  })
})

describe('the rollback mirror', () => {
  it('R01: writes the store position into the doc when no feature editor is open', () => {
    const { session, facts } = makeSession(rollbackDoc())
    facts.rollbackPosition = 2

    session.execute(renameF1('edited'))

    expect(session.getDoc()?.rollback).toBe(2)
    expect(session.inspect().history.undo).toEqual(['rename f1 to edited'])
  })

  it('R02: skips the mirror while a feature editor is open', () => {
    const { session, facts } = makeSession(rollbackDoc())
    facts.editingFeatureId = 'f2'
    facts.rollbackPosition = 3

    session.execute(renameF1('in-edit'))

    expect(session.getDoc()?.rollback).toBe(2)
  })

  it('R04: set_rollback without a pre-synced store aborts with an error Result', () => {
    const { session, solve } = makeSession(rollbackDoc())

    expect(session.execute({ type: 'set_rollback', position: 2 })).toEqual({
      ok: false, code: 'rollback-unsynced', message: expect.stringContaining('not pre-synced'),
    })
    expect(session.getDoc()?.rollback).toBe(2)
    expect(session.inspect().history.undo).toEqual([])
    expect(session.isDirty()).toBe(false)
    expect(solve.calls).toHaveLength(0)
  })

  it('R04: a pre-synced set_rollback lands and pushes its entry', () => {
    const { session, facts } = makeSession(rollbackDoc())
    facts.rollbackPosition = 1

    expect(session.execute({ type: 'set_rollback', position: 1 }).ok).toBe(true)
    expect(session.getDoc()?.rollback).toBe(1)
    expect(session.inspect().history.undo).toEqual(['move rollback to 1'])
  })
})

describe('the dirty pin and restore through a session', () => {
  it('D01: restoring a session that pinned a clean doc clears the flag again', () => {
    const h = makeSession()
    const opened = h.session.begin('edit', { suppressed: true })
    expect(opened.ok).toBe(true)
    h.session.execute(rename('a'))
    h.mirrorDirty()
    expect(h.session.isDirty()).toBe(true)

    if (opened.ok) h.session.cancel(opened.id)

    expect(h.session.isDirty()).toBe(false)
  })

  it('D02: a session pinned on a dirty doc restores dirty', () => {
    const h = makeSession()
    h.session.execute(rename('pre'))
    h.mirrorDirty()

    const opened = h.session.begin('edit', { suppressed: true })
    h.session.execute(rename('a'))
    h.mirrorDirty()
    if (opened.ok) h.session.cancel(opened.id)

    expect(h.session.isDirty()).toBe(true)
  })

  it('D03: a save landing mid-session without a fingerprint leaves the rewind dirty', () => {
    const h = makeSession()
    const opened = h.session.begin('edit', { suppressed: true })
    h.session.execute(rename('a'))
    h.mirrorDirty()

    // The store's markSaved with no fingerprint, then the adapter's note.
    h.dirty.dirty = false
    h.dirty.saves += 1
    h.dirty.savedHash = null
    h.session.noteSaved()

    if (opened.ok) h.session.cancel(opened.id)

    expect(h.session.isDirty()).toBe(true)
  })

  it('D06: a published fingerprint reconciles the rewind by content', () => {
    const h = makeSession()
    const baseline = structuredClone(h.session.getDoc())
    const opened = h.session.begin('edit', { suppressed: true })
    h.session.execute(rename('a'))
    h.mirrorDirty()

    h.dirty.dirty = false
    h.dirty.saves += 1
    h.dirty.savedHash = hashSavedText(stringifyYaml(baseline))
    h.session.noteSaved()

    if (opened.ok) h.session.cancel(opened.id)

    expect(h.session.getDoc()).toEqual(baseline)
    expect(h.session.isDirty()).toBe(false)
  })

  it('D06: a fingerprint that does not match the restored content leaves it dirty', () => {
    const h = makeSession()
    const opened = h.session.begin('edit', { suppressed: true })
    h.session.execute(rename('a'))
    h.mirrorDirty()

    h.dirty.dirty = false
    h.dirty.saves += 1
    h.dirty.savedHash = hashSavedText('stored bytes')
    h.session.noteSaved()

    if (opened.ok) h.session.cancel(opened.id)

    expect(h.session.isDirty()).toBe(true)
  })

  it('D04: a session that netted to zero commits clean without serializing', () => {
    const h = makeSession()
    const opened = h.session.begin('edit', { suppressed: true })
    h.session.execute(rename('a'))
    h.session.execute(rename('first'))
    h.mirrorDirty()

    if (opened.ok) h.session.commit(opened.id)

    expect(h.session.isDirty()).toBe(false)
    expect(h.session.inspect().history.undo).toEqual([])
  })
})

describe('the dirty mirror decision', () => {
  it('offers one decision for a landed edit and none for a no-op', () => {
    const h = makeSession()
    expect(h.session.takeDirtyDecision()).toBeNull()

    h.session.execute(rename('a'))
    expect(h.session.takeDirtyDecision()).toBe(true)
    // Consumed: a second read offers nothing, so a later no-op call cannot
    // re-assert it over an external set.
    expect(h.session.takeDirtyDecision()).toBeNull()

    h.session.execute(rename('a'))
    expect(h.session.takeDirtyDecision()).toBeNull()
  })

  it('offers no decision when a save landed without a fingerprint and the rewind changed nothing', () => {
    const h = makeSession()
    const opened = h.session.begin('edit', { suppressed: true })
    // A save lands with no fingerprint (the store's markSaved() shape).
    h.dirty.dirty = false
    h.dirty.saves += 1
    h.dirty.savedHash = null
    h.session.noteSaved()

    if (opened.ok) h.session.cancel(opened.id)

    // The reconcile decided "leave the flag where the save left it", so the
    // adapter must not write the store at all.
    expect(h.session.takeDirtyDecision()).toBeNull()
    expect(h.dirty.dirty).toBe(false)
  })
})

describe('inspect', () => {
  it('returns the L1-owned JSON with the open transactions', () => {
    const { session } = makeSession()
    session.execute(rename('a'))

    const inspection = session.inspect()

    expect(inspection).toEqual({
      docId: null,
      dirty: true,
      featureCount: 1,
      rollback: null,
      editingFeatureId: null,
      history: { undo: ['rename extrude-1 to a'], redo: [] },
      transactions: [],
      solve: { generation: 1, pending: true, running: true, lastError: null },
    })
    expect(JSON.parse(JSON.stringify(inspection))).toEqual(inspection)
  })

  it('lists open transactions with their kinds', () => {
    const { session } = makeSession()
    const opened = session.begin('preview', {})

    expect(session.inspect().transactions).toEqual([
      { id: opened.ok ? opened.id : '', kind: 'preview' },
    ])
  })

  it('includes docId, validation and bodies when supplied', () => {
    const { session } = makeSession(baseDoc(), {
      docId: 'doc-1',
      getValidation: () => ({ status: 'ok' }),
      getParts: () => ({ b1: { visible: true } }),
    })

    const inspection = session.inspect()

    expect(inspection.docId).toBe('doc-1')
    expect(inspection.validation).toEqual({ status: 'ok' })
    expect(inspection.parts).toEqual({ b1: { visible: true } })
    expect(JSON.parse(JSON.stringify(inspection))).toEqual(inspection)
  })

  it('reads editingFeatureId from the injected editor facts', () => {
    const { session, facts } = makeSession()
    facts.editingFeatureId = 'extrude-1'

    expect(session.inspect().editingFeatureId).toBe('extrude-1')
  })

  it('clamps the restored rollback bar to the restored feature list', () => {
    const stale: PartDoc = { ...rollbackDoc(), rollback: 99 }
    expect(clampRollbackPosition(stale)).toBe(3)
    expect(clampRollbackPosition({ ...baseDoc(), rollback: 0 })).toBe(0)
    expect(clampRollbackPosition({ ...baseDoc(), rollback: -3 })).toBe(0)
    expect(clampRollbackPosition(baseDoc())).toBe(1)
    expect(clampRollbackPosition({ features: [] })).toBe(0)
  })
})

describe('idle', () => {
  it('resolves immediately when nothing is pending', async () => {
    const { session } = makeSession()
    await expect(session.idle()).resolves.toBeUndefined()
  })

  it('waits for the pending re-solve', async () => {
    const { session, solve } = makeSession()
    session.execute(rename('a'))

    let settled = false
    const waiting = session.idle().then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)

    solve.flush()
    await waiting
    expect(settled).toBe(true)
  })
})

describe('unknown mutation boundary', () => {
  it('faults in a non-DEV build and records no undo entry or doc change', () => {
    vi.stubEnv('DEV', false)
    try {
      for (const type of ['nope', 'constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
        const { session, doc } = makeSession()
        const before = structuredClone(doc.current)

        // The drive surface can hand untyped JSON to execute; the DEV-only log
        // this used to be is gone, so a production build refuses identically.
        const result = session.execute({ type } as unknown as Mutation)

        expect(result).toMatchObject({ ok: false, code: 'unknown-mutation' })
        expect(doc.current).toEqual(before)
        expect(session.historyEntries().undo).toHaveLength(0)
        expect(session.diagnostics()).toContainEqual(
          expect.objectContaining({ code: 'unknown-mutation' }),
        )
      }
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('the placement transaction', () => {
  const lineSketchDoc = () => makeDoc(makeSketch('sk1', {
    entities: [{ id: 'l1', kind: 'line' }],
    initial: { l1: [0, 0, 10, 0] },
  }))

  const addLength = (value: number, id = 'c_len_1'): Mutation => ({
    type: 'add_constraint', id, featureId: 'sk1', kind: 'length',
    targets: ['entity:sk1:l1'], value,
  })

  const setValue = (value: number, constraintId = 'c_len_1'): Mutation => ({
    type: 'set_constraint_value', featureId: 'sk1', constraintId, value,
  })

  const constraintsOf = (doc: PartDoc | null) =>
    (doc?.features?.find(f => f.id === 'sk1') as { constraints?: { id: string; value?: number }[] }).constraints ?? []

  const openId = (session: DocSession): string => session.transactions()[0].id

  const twoLineSketchDoc = () => makeDoc(makeSketch('sk1', {
    entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
    initial: { l1: [0, 0, 10, 0], l2: [0, 1, 10, 1] },
  }))

  const transactionId = (session: DocSession, kind: 'edit' | 'placement'): string =>
    session.transactions().find(txn => txn.kind === kind)!.id

  it('banks the insert and its value edit as one entry, and undo returns the baseline', () => {
    const h = makeSession(lineSketchDoc())
    const baseline = structuredClone(h.doc.current)

    h.session.begin('placement')
    const inserted = h.session.execute(addLength(10))
    expect(inserted).toMatchObject({ ok: true, createdIds: ['c_len_1'] })
    h.session.execute(setValue(12))

    // Both applied and re-solved, neither recorded: the dimension is live and
    // the sketch reacts before the editor commits.
    expect(constraintsOf(h.doc.current)).toMatchObject([{ id: 'c_len_1', value: 12 }])
    expect(h.session.historyEntries().undo).toHaveLength(0)
    expect(h.solve.calls.length).toBeGreaterThanOrEqual(2)

    h.session.commit(openId(h.session))
    expect(h.session.historyEntries().undo.map(e => e.label)).toEqual(['add length constraint in sk1'])
    expect(h.session.transactions()).toEqual([])

    expect(h.session.undo()).toBe(true)
    expect(h.doc.current).toEqual(baseline)
  })

  it('cancels back to the baseline with no entry and no leftover transaction', () => {
    const h = makeSession(lineSketchDoc())
    const baseline = structuredClone(h.doc.current)
    h.session.begin('placement')
    h.session.execute({
      type: 'add_projected_entity', featureId: 'sk1', kind: 'line',
      source: '?b1/edge:3', entityId: 'proj1',
    })
    h.session.execute(addLength(10))
    h.session.execute(setValue(12))

    h.session.cancel(openId(h.session))

    expect(h.session.historyEntries().undo).toHaveLength(0)
    expect(h.session.historyEntries().redo).toHaveLength(0)
    expect(h.doc.current).toEqual(baseline)
    expect(constraintsOf(h.doc.current)).toEqual([])
    // The scratch projection is gone with the same rewind.
    const entities = (h.doc.current?.features?.find(f => f.id === 'sk1') as { entities?: { id: string }[] }).entities ?? []
    expect(entities.map(e => e.id)).toEqual(['l1'])
    expect(h.session.transactions()).toEqual([])
    // The cancel rewinds the doc, so the viewport is re-solved from the
    // baseline rather than left on the discarded dimension.
    expect(h.solve.calls.at(-1)?.doc).toEqual(baseline)
  })

  it('a brep projection followed by the insert still commits as one entry', () => {
    const h = makeSession(lineSketchDoc())
    const baseline = structuredClone(h.doc.current)
    h.session.begin('placement')
    h.session.execute({
      type: 'add_projected_entity', featureId: 'sk1', kind: 'line',
      source: '?b1/edge:3', entityId: 'proj1',
    })
    h.session.execute({
      type: 'add_constraint', id: 'c_len_1', featureId: 'sk1', kind: 'length',
      targets: ['entity:sk1:proj1'], value: 10,
    })
    expect(h.session.historyEntries().undo).toHaveLength(0)

    h.session.commit(openId(h.session))

    expect(h.session.historyEntries().undo).toHaveLength(1)
    expect(h.session.undo()).toBe(true)
    expect(h.doc.current).toEqual(baseline)
  })

  it('an unrelated mutation commits the placement first and then lands on its own entry', () => {
    const h = makeSession(lineSketchDoc())
    h.session.begin('placement')
    h.session.execute(addLength(10))

    h.session.execute({ type: 'rename_feature', featureId: 'sk1', label: 'Renamed' })

    expect(h.session.historyEntries().undo.map(e => e.label))
      .toEqual(['add length constraint in sk1', 'rename sk1 to Renamed'])
    expect(h.session.transactions()).toEqual([])
    // The dimension survived the steal: its entry is below the rename's.
    expect(constraintsOf(h.doc.current)).toMatchObject([{ id: 'c_len_1', value: 10 }])
  })

  it('a value edit on another constraint commits the placement first', () => {
    const h = makeSession(makeDoc(makeSketch('sk1', {
      entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
      initial: { l1: [0, 0, 10, 0], l2: [0, 1, 10, 1] },
      constraints: [{ id: 'other_dim', kind: 'length', target: '$l2', value: 10 }],
    })))
    h.session.begin('placement')
    h.session.execute(addLength(10))

    h.session.execute(setValue(20, 'other_dim'))

    expect(h.session.historyEntries().undo.map(e => e.label))
      .toEqual(['add length constraint in sk1', 'set other_dim value in sk1'])
    expect(h.session.transactions()).toEqual([])
  })

  it('a constraint command commits the placement first and lands on its own entry', () => {
    const h = makeSession(twoLineSketchDoc())
    h.session.begin('placement')
    h.session.execute(addLength(10))

    h.session.execute({
      type: 'add_constraint', featureId: 'sk1', kind: 'horizontal',
      targets: ['entity:sk1:l2'],
    })

    expect(h.session.historyEntries().undo.map(e => e.label))
      .toEqual(['add length constraint in sk1', 'add horizontal constraint in sk1'])
    expect(h.session.transactions()).toEqual([])
  })

  it('a Delete of an ordinary selected entity commits the placement first', () => {
    const h = makeSession(twoLineSketchDoc())
    h.session.begin('placement')
    h.session.execute(addLength(10))

    h.session.execute({ type: 'delete', targets: ['entity:sk1:l1'] })

    expect(h.session.historyEntries().undo.map(e => e.label))
      .toEqual(['add length constraint in sk1', 'delete 1 element(s)'])
    expect(h.session.transactions()).toEqual([])
  })

  it('withholds a delete that targets only the gesture projection', () => {
    const h = makeSession(twoLineSketchDoc())
    h.session.begin('placement')
    h.session.execute({
      type: 'add_projected_entity', featureId: 'sk1', kind: 'line',
      source: '?b1/edge:3', entityId: 'proj1',
    })
    h.session.execute({ type: 'delete', targets: ['entity:sk1:proj1'] })

    // The projection and its scratch cleanup are both withheld: the gesture is
    // still one unresolved placement with no entry.
    expect(h.session.historyEntries().undo).toHaveLength(0)
    expect(h.session.transactions().map(txn => txn.kind)).toEqual(['placement'])
  })

  it('redo while open commits the placement and spends the redo branch', () => {
    const h = makeSession(lineSketchDoc())
    h.session.execute({ type: 'rename_feature', featureId: 'sk1', label: 'renamed' })
    expect(h.session.undo()).toBe(true)
    expect(h.session.historyEntries().redo).toHaveLength(1)
    h.session.begin('placement')
    h.session.execute(addLength(10))

    expect(h.session.redo()).toBe(false)

    // Committing the placement pushed a new entry, which clears the branch the
    // redo wanted to reach.
    expect(h.session.historyEntries().redo).toHaveLength(0)
    expect(h.session.historyEntries().undo.map(e => e.label)).toEqual(['add length constraint in sk1'])
    expect(h.session.transactions()).toEqual([])
  })

  it('banks an open placement before a sketch session commit', () => {
    const h = makeSession(lineSketchDoc())
    h.session.begin('edit', { suppressed: false })
    h.session.begin('placement')
    h.session.execute(addLength(10))

    h.session.commit(transactionId(h.session, 'edit'))

    expect(h.session.transactions()).toEqual([])
    expect(h.session.historyEntries().undo.map(e => e.label)).toEqual(['add length constraint in sk1'])
  })

  it('drops an open placement with the sketch session cancel', () => {
    const h = makeSession(lineSketchDoc())
    const baseline = structuredClone(h.doc.current)
    h.session.begin('edit', { suppressed: false })
    h.session.begin('placement')
    h.session.execute(addLength(10))

    h.session.cancel(transactionId(h.session, 'edit'))

    expect(h.session.transactions()).toEqual([])
    expect(h.session.historyEntries().undo).toHaveLength(0)
    expect(h.doc.current).toEqual(baseline)
  })

  it('withholds edits on the substituted id when the caller id collided', () => {
    const h = makeSession(makeDoc(makeSketch('sk1', {
      entities: [{ id: 'l1', kind: 'line' }],
      initial: { l1: [0, 0, 10, 0] },
      constraints: [{ id: 'c_taken', kind: 'horizontal', target: '$l1' }],
    })))
    h.session.begin('placement')
    const inserted = h.session.execute({
      type: 'add_constraint', id: 'c_taken', featureId: 'sk1', kind: 'length',
      targets: ['entity:sk1:l1'], value: 10,
    })
    if (!inserted.ok || inserted.createdIds.length === 0) throw new Error('insert refused')
    const actual = inserted.createdIds[0]
    expect(actual).not.toBe('c_taken')

    // The applier minted a different id; the editor's edit on that real id is
    // still part of the gesture.
    h.session.execute({
      type: 'set_constraint_value', featureId: 'sk1', constraintId: actual, value: 20,
    })
    expect(h.session.historyEntries().undo).toHaveLength(0)

    h.session.commit(openId(h.session))
    expect(h.session.historyEntries().undo.map(e => e.label)).toEqual(['add length constraint in sk1'])
  })

  it('a second placement click banks the unresolved insert and starts a fresh baseline', () => {
    const h = makeSession(lineSketchDoc())
    h.session.begin('placement')
    h.session.execute(addLength(10))
    const first = transactionId(h.session, 'placement')

    const second = h.session.begin('placement')

    if (!second.ok) throw new Error(second.message)
    expect(second.id).not.toBe(first)
    // The first gesture is banked by the new click, and the new one cancels back
    // to the doc that includes it.
    expect(h.session.historyEntries().undo.map(e => e.label)).toEqual(['add length constraint in sk1'])

    h.session.cancel(second.id)
    expect(constraintsOf(h.doc.current)).toMatchObject([{ id: 'c_len_1', value: 10 }])
    expect(h.session.transactions()).toEqual([])
  })
})

// A label edit's value dialog writes every valid draft live. The gesture it
// opens adopts the existing row, so the burst is one entry or none.
describe('the adopting placement (label edit)', () => {
  const dimensionedDoc = () => makeDoc(makeSketch('sk1', {
    entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
    initial: { l1: [0, 0, 18, 0], l2: [0, 1, 10, 1] },
    constraints: [
      { id: 'c1', kind: 'length', target: '$l1', value: 18 },
      { id: 'c2', kind: 'length', target: '$l2', value: 10 },
    ],
  }))

  const setValue = (value: number, constraintId = 'c1'): Mutation => ({
    type: 'set_constraint_value', featureId: 'sk1', constraintId, value,
  })

  const valueOf = (doc: PartDoc | null, id: string) =>
    ((doc?.features?.find(f => f.id === 'sk1') as { constraints?: { id: string; value?: number }[] })
      .constraints ?? []).find(c => c.id === id)?.value

  const openId = (session: DocSession): string => session.transactions()[0].id

  it('banks three live writes as one entry labelled like the value set', () => {
    const h = makeSession(dimensionedDoc())
    h.session.begin('placement', { adopt: ['c1'] })
    for (const value of [1, 14, 12]) h.session.execute(setValue(value))
    expect(h.session.historyEntries().undo).toHaveLength(0)
    expect(valueOf(h.doc.current, 'c1')).toBe(12)

    h.session.commit(openId(h.session))
    expect(h.session.historyEntries().undo.map(e => e.label)).toEqual(['set c1 value in sk1'])
    expect(h.session.undo()).toBe(true)
    expect(valueOf(h.doc.current, 'c1')).toBe(18)
  })

  it('cancels back to the opening document with no entry', () => {
    const h = makeSession(dimensionedDoc())
    const baseline = structuredClone(h.doc.current)
    h.session.begin('placement', { adopt: ['c1'] })
    h.session.execute(setValue(14))
    h.session.cancel(openId(h.session))
    expect(h.session.historyEntries().undo).toHaveLength(0)
    expect(h.doc.current).toEqual(baseline)
  })

  it('pushes nothing when the draft is typed away and back', () => {
    const h = makeSession(dimensionedDoc())
    h.session.begin('placement', { adopt: ['c1'] })
    h.session.execute(setValue(14))
    h.session.execute(setValue(18))
    h.session.commit(openId(h.session))
    expect(h.session.historyEntries().undo).toHaveLength(0)
    expect(h.session.transactions()).toEqual([])
  })

  it('a write on another constraint commits the gesture first', () => {
    const h = makeSession(dimensionedDoc())
    h.session.begin('placement', { adopt: ['c1'] })
    h.session.execute(setValue(14))
    h.session.execute(setValue(20, 'c2'))
    expect(h.session.historyEntries().undo.map(e => e.label))
      .toEqual(['set c1 value in sk1', 'set c2 value in sk1'])
    expect(h.session.transactions()).toEqual([])
  })
})

describe('add_three_point_arc reply', () => {
  const arcSketchDoc = () => makeDoc(makeSketch('sk1', { entities: [], initial: {} }))

  const run = (through: [number, number]) => {
    const { session } = makeSession(arcSketchDoc())
    const result = session.execute({
      type: 'add_three_point_arc', featureId: 'sk1',
      start: [0, 0], through, end: [2, 0], entityId: 'a1',
    })
    if (!result.ok) throw new Error(`refused: ${result.message}`)
    return result
  }

  it('names which stored vertex key holds each given point', () => {
    const result = run([1, 1])
    expect(result.createdIds[0]).toBe('a1')
    expect(result.vertexKeys).toBeDefined()
    expect([result.vertexKeys!.start, result.vertexKeys!.end].sort()).toEqual(['end', 'start'])
  })

  it('mirrors the keys when the through point flips the stored orientation', () => {
    const above = run([1, 1]).vertexKeys!
    const below = run([1, -1]).vertexKeys!
    expect(above).not.toEqual(below)
    expect({ ...below, start: below.end, end: below.start }).toEqual(above)
  })
})

describe('published part_style identity', () => {
  // A part loaded from IDB already carries part_style. Every style edit after
  // that changes an entry in place inside the engine reconcile, so the page's
  // identity memo only re-runs if publishDoc hands out a fresh map and entry.
  const styledDoc = (): PartDoc => ({
    ...baseDoc(),
    part_style: { b1: { name: 'part 1', color: '#111111' } },
  })

  it.each([
    ['set_part_color', { type: 'set_part_color', bodyId: 'b1', color: '#22AA44' }, (style: { color?: string }) => style.color === '#22AA44'],
    ['set_part_transparency', { type: 'set_part_transparency', bodyId: 'b1', transparency: 0.5 }, (style: { transparency?: number }) => style.transparency === 0.5],
    ['set_body_visibility', { type: 'set_body_visibility', bodyId: 'b1', visible: false }, (style: { visible?: boolean }) => style.visible === false],
    ['rename_part', { type: 'rename_part', bodyId: 'b1', name: 'renamed' }, (style: { name?: string }) => style.name === 'renamed'],
  ] as const)('%s publishes a new part_style map and entry', (_name, mutation, changed) => {
    const { session } = makeSession(styledDoc())
    const before = session.getDoc()!.part_style!
    const beforeEntry = before.b1!

    expect(session.execute(mutation)).toMatchObject({ ok: true })
    const after = session.getDoc()!.part_style!
    expect(after).not.toBe(before)
    expect(after.b1).not.toBe(beforeEntry)
    expect(changed(after.b1!)).toBe(true)
  })
})

describe('engine hashing on a journal-less session', () => {
  it('reads no doc or authored hash when no sink records them', () => {
    // The fuzz and action-matrix harnesses run without a journal sink. Their
    // applies must cost exactly one engine execute, not two full hashes each
    // (and must not require a package that predates `authored_hash`).
    const h = makeSession(pointSketchDoc())
    const authored = vi.spyOn(PartSessionHandle.prototype, 'authoredHash')
    const full = vi.spyOn(PartSessionHandle.prototype, 'hash')
    try {
      const result = h.session.execute({ type: 'rename_feature', featureId: 'sk1', label: 'Renamed' })
      expect(result.ok).toBe(true)
      expect(authored).not.toHaveBeenCalled()
      expect(full).not.toHaveBeenCalled()
      expect(labelOf(h.doc.current)).toBe('Renamed')
    } finally {
      authored.mockRestore()
      full.mockRestore()
    }
  })
})
