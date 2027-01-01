// Headless parity for a point-group drag release: the batched commit matches
// separate headless moves and undo restores every member's coordinates.
import { describe, it, expect } from 'vitest'
import { createDocSession, type DocSession } from '@/session/DocSession'
import { createFakeSolveScheduler } from './fakeSolveScheduler'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'
import type { PartDoc, SketchFeature } from '@/types/cad'
import type { VertexOrEdgeDrag } from '@/types/drag'
import { computeDragMutations } from '@/utils/geometry/dragLogic'

function pointGroupDoc(): PartDoc {
  return makeDoc(makeSketch('sk1', {
    entities: [
      { id: 'l1', kind: 'line' },
      { id: 'l2', kind: 'line' },
    ],
    initial: {
      l1: [0, 0, 10, 0],
      l2: [10, 0, 10, 10],
    },
    constraints: [],
  }))
}

function makeSession(doc: PartDoc): DocSession {
  const cell: { current: PartDoc | null } = { current: doc }
  const solve = createFakeSolveScheduler<PartDoc>()
  return createDocSession({
    cloneDoc: source => structuredClone(source),
    doc: { get: () => cell.current, set: next => { cell.current = next } },
    solve,
    solveResults: { get: () => ({}), set: () => {} },
    editorFacts: () => ({ editingFeatureId: null, rollbackPosition: null }),
    dirtyFacts: () => ({ dirty: false, saves: 0, savedHash: null }),
  })
}

const drag: VertexOrEdgeDrag = {
  type: 'vertex',
  vertexId: 'vertex:sk1:l1:end',
  featureId: 'sk1',
  entityId: 'l1',
  vertexKey: 'end',
  startWorld: [10, 0],
  currentWorld: [12, 3],
  startClient: [100, 100],
  pointMembers: [
    { entityId: 'l1', vertexKey: 'end' },
    { entityId: 'l2', vertexKey: 'start' },
  ],
}

const geometry = { l1: [0, 0, 12, 3], l2: [12, 3, 10, 10] }
const initialOf = (doc: PartDoc | null) =>
  (doc!.features![0] as SketchFeature).initial!

describe('point-group drag release as one batched headless apply', () => {
  it('writes every member target, matches separate headless moves, and undo restores all', () => {
    const mutations = computeDragMutations([200, 200], drag, null, { featureId: 'sk1', geometry })
    expect(mutations).toHaveLength(2)

    const grouped = makeSession(pointGroupDoc())
    const before = structuredClone(grouped.getDoc())
    const result = grouped.executeGroup(mutations, { suppressSolve: true })
    expect(result.ok).toBe(true)
    expect(initialOf(grouped.getDoc()).l1).toEqual([0, 0, 12, 3])
    expect(initialOf(grouped.getDoc()).l2).toEqual([12, 3, 10, 10])
    expect(grouped.inspect().history.undo).toHaveLength(1)

    const separate = makeSession(pointGroupDoc())
    for (const m of mutations) separate.execute(m, { suppressSolve: true })
    expect(grouped.getDoc()).toEqual(separate.getDoc())

    expect(grouped.undo()).toBe(true)
    expect(grouped.getDoc()).toEqual(before)
  })
})
