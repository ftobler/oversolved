// @vitest-environment node
// The Rust engine owns the document and serialises with alphabetised keys; the
// adapter reconciles that snapshot into the caller's object, so the persisted
// YAML keeps the order it had and a sketch's `initial` blocks stay in entity-row
// order (the reader that walks Object.entries(initial) expects creation order).
import { describe, it, expect } from 'vitest'
import { stringify as stringifyYaml } from 'yaml'
import { createDocSession, type DocSession } from '@/session/DocSession'
import { createFakeSolveScheduler } from './fakeSolveScheduler'
import type { PartDoc, SketchData } from '@/types/cad'

function makeSession(doc: PartDoc): { session: DocSession; cell: { current: PartDoc | null } } {
  const cell: { current: PartDoc | null } = { current: doc }
  const solveResults: { current: Record<string, SketchData> } = { current: {} }
  const session = createDocSession({
    cloneDoc: source => structuredClone(source),
    doc: { get: () => cell.current, set: next => { cell.current = next } },
    solve: createFakeSolveScheduler<PartDoc>(),
    solveResults: { get: () => solveResults.current, set: next => { solveResults.current = next } },
    editorFacts: () => ({ editingFeatureId: null, rollbackPosition: null }),
    dirtyFacts: () => ({ dirty: false, saves: 0, savedHash: null }),
  })
  return { session, cell }
}

const orderedDoc = (): PartDoc => ({
  version: 10,
  kind: 'part',
  length_unit: 'inch',
  features: [{
    id: 'sk1',
    kind: 'sketch',
    plane: '@builtin_plane_front',
    entities: [{ id: 'b', kind: 'line' }, { id: 'a', kind: 'line' }],
    initial: { b: [0, 0, 10, 0], a: [0, 5, 10, 5] },
  }],
})

describe('the engine snapshot keeps the caller object order', () => {
  it('keeps top-level and feature key order across a rename', () => {
    const { session, cell } = makeSession(orderedDoc())
    const before = structuredClone(cell.current!)
    session.execute({ type: 'rename_feature', featureId: 'sk1', label: 'renamed' })

    expect(Object.keys(cell.current!)).toEqual(Object.keys(before))
    const feature = cell.current!.features![0]
    const beforeFeature = before.features![0]
    // Existing keys keep their order; the new label is appended.
    expect(Object.keys(feature).slice(0, Object.keys(beforeFeature).length))
      .toEqual(Object.keys(beforeFeature))
    expect(Object.keys(feature).at(-1)).toBe('label')
    expect(Object.keys((feature as { initial?: object }).initial ?? {}))
      .toEqual(['b', 'a'])
  })

  it('appends a new entity and its initial block in entity-row order', () => {
    const { session, cell } = makeSession(orderedDoc())
    session.execute({
      type: 'add_entity', featureId: 'sk1', kind: 'point', params: [2, 2], entityId: 'c',
    })
    const sketch = cell.current!.features![0] as { entities: { id: string }[]; initial: Record<string, number[]> }
    expect(sketch.entities.map(entity => entity.id)).toEqual(['b', 'a', 'c'])
    expect(Object.keys(sketch.initial)).toEqual(['b', 'a', 'c'])
  })

  it('writes the same YAML key order a load of the untouched document would', () => {
    const { session, cell } = makeSession(orderedDoc())
    session.execute({ type: 'rename_feature', featureId: 'sk1', label: 'renamed' })
    const yaml = stringifyYaml(cell.current!)
    expect(yaml.indexOf('version:')).toBeLessThan(yaml.indexOf('kind:'))
    expect(yaml.indexOf('kind:')).toBeLessThan(yaml.indexOf('length_unit:'))
    expect(yaml.indexOf('length_unit:')).toBeLessThan(yaml.indexOf('features:'))
    expect(yaml.indexOf('    id: sk1')).toBeLessThan(yaml.indexOf('    plane:'))
    expect(yaml.indexOf('    plane:')).toBeLessThan(yaml.indexOf('    entities:'))
    expect(yaml.indexOf('    entities:')).toBeLessThan(yaml.indexOf('    initial:'))
    expect(yaml.indexOf('      b:')).toBeLessThan(yaml.indexOf('      a:'))
  })
})
