// @vitest-environment node
//
// Named dimensions are ordinary document mutations: rename rewrites referring
// expressions in the same undo entry, and clearing a still-referenced name is
// refused with the referencing feature named.
import { describe, it, expect } from 'vitest'
import type { PartDoc, SketchData } from '@/types/cad'
import { createDocSession, type EditorFacts } from '../DocSession'
import { type DirtyFacts } from '../dirty'
import { createFakeSolveScheduler } from './fakeSolveScheduler'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'

const namedDoc = (): PartDoc => makeDoc(
  makeSketch('sk1', {
    entities: [{ id: 'l1', kind: 'line' }],
    initial: { l1: [0, 0, 7, 0] },
    constraints: [{ id: 'c_len', kind: 'length', target: '$l1', value: 7, name: 'slot_len' }],
  }),
  {
    id: 'ex1', kind: 'extrude', label: 'side',
    extrude: { sketch: ['@sk1'], distance: 'slot_len / 2', direction: 'normal' },
  },
)

const harness = (doc: PartDoc = namedDoc()) => {
  const cell: { current: PartDoc | null } = { current: doc }
  const solve = createFakeSolveScheduler<PartDoc>()
  const facts: EditorFacts = { editingFeatureId: null, rollbackPosition: null }
  const dirty: DirtyFacts = { dirty: false, saves: 0, savedHash: null }
  const results = { current: {} as Record<string, SketchData> }
  const session = createDocSession({
    cloneDoc: source => structuredClone(source),
    doc: { get: () => cell.current, set: next => { cell.current = next } },
    solve,
    solveResults: { get: () => results.current, set: next => { results.current = next } },
    editorFacts: () => facts,
    dirtyFacts: () => dirty,
  })
  return { session, cell }
}

const constraintOf = (doc: PartDoc | null) =>
  (doc?.features?.find(feature => feature.id === 'sk1') as { constraints?: Array<{ id: string; name?: string }> } | undefined)
    ?.constraints?.[0]

const extrudeDistance = (doc: PartDoc | null): unknown =>
  (doc?.features?.find(feature => feature.id === 'ex1') as { extrude?: { distance?: unknown } } | undefined)
    ?.extrude?.distance

describe('named dimension undo/redo', () => {
  it('a rename rewrites referring expressions in one undo entry', () => {
    const { session, cell } = harness()
    const result = session.execute({
      type: 'set_constraint_name', featureId: 'sk1', constraintId: 'c_len', name: 'slot',
    })
    expect(result.ok).toBe(true)
    expect(constraintOf(cell.current)?.name).toBe('slot')
    expect(extrudeDistance(cell.current)).toBe('slot / 2')
    expect(session.historyEntries().undo).toHaveLength(1)

    session.undo()
    expect(constraintOf(cell.current)?.name).toBe('slot_len')
    expect(extrudeDistance(cell.current)).toBe('slot_len / 2')
    session.redo()
    expect(constraintOf(cell.current)?.name).toBe('slot')
    expect(extrudeDistance(cell.current)).toBe('slot / 2')
  })

  it('refuses clearing a referenced name and keeps the document as it was', () => {
    const { session, cell } = harness()
    expect(() => session.execute({
      type: 'set_constraint_name', featureId: 'sk1', constraintId: 'c_len', name: null,
    })).toThrow("extrude 'side'")
    expect(constraintOf(cell.current)?.name).toBe('slot_len')
    expect(extrudeDistance(cell.current)).toBe('slot_len / 2')
  })

  it('renaming an expression rewrites references in one undo entry', () => {
    const doc = makeDoc(
      { id: 'v1', kind: 'variable', label: 'width', variable: { expression: 40 } },
      {
        id: 'ex1', kind: 'extrude',
        extrude: { sketch: ['@sk1'], distance: 'width / 2', direction: 'normal' },
      },
    )
    const { session, cell } = harness(doc)
    const result = session.execute({ type: 'rename_feature', featureId: 'v1', label: 'w' })
    expect(result.ok).toBe(true)
    expect((cell.current?.features?.[0] as { label?: string } | undefined)?.label).toBe('w')
    expect(extrudeDistance(cell.current)).toBe('w / 2')
    expect(session.historyEntries().undo).toHaveLength(1)
    session.undo()
    expect((cell.current?.features?.[0] as { label?: string } | undefined)?.label).toBe('width')
    expect(extrudeDistance(cell.current)).toBe('width / 2')
  })

  it('an add_constraint carrying a name is one undoable entry', () => {
    const { session, cell } = harness(makeDoc(makeSketch('sk1', {
      entities: [{ id: 'l1', kind: 'line' }],
      initial: { l1: [0, 0, 7, 0] },
      constraints: [],
    })))
    const result = session.execute({
      type: 'add_constraint', featureId: 'sk1', kind: 'length',
      targets: ['entity:sk1:l1'], value: 10, name: 'slot_len',
    })
    expect(result.ok).toBe(true)
    const rows = (cell.current?.features?.[0] as { constraints?: Array<{ kind: string; name?: string }> })?.constraints ?? []
    expect(rows.find(row => row.kind === 'length')?.name).toBe('slot_len')
    expect(session.historyEntries().undo).toHaveLength(1)
    session.undo()
    expect((cell.current?.features?.[0] as { constraints?: unknown[] })?.constraints ?? []).toHaveLength(0)
  })
})
