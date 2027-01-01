import { describe, it, expect } from 'vitest'
import type { PartDoc, SketchFeature } from '@/types/cad'
import type { VertexOrEdgeDrag } from '@/types/drag'
import { computeDragMutations, dragSnapSkips } from '@/utils/geometry/dragLogic'
import { mutationHandlers } from '@/hooks/mutationDispatch'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'

const FEATURE = 'S1'

function groupDoc(): PartDoc {
  return makeDoc(makeSketch(FEATURE, {
    entities: [
      { id: 'L1', kind: 'line' },
      { id: 'L2', kind: 'line' },
      { id: 'L3', kind: 'line' },
    ],
    initial: {
      L1: [0, 0, 10, 0],
      L2: [10, 0, 10, 10],
      L3: [20, 0, 30, 0],
    },
    constraints: [],
  }))
}

function groupDrag(overrides: Partial<VertexOrEdgeDrag> = {}): VertexOrEdgeDrag {
  return {
    type: 'vertex',
    vertexId: 'vertex:S1:L1:end',
    featureId: FEATURE,
    entityId: 'L1',
    vertexKey: 'end',
    startWorld: [10, 0],
    currentWorld: [12, 3],
    startClient: [100, 100],
    pointMembers: [
      { entityId: 'L1', vertexKey: 'end' },
      { entityId: 'L2', vertexKey: 'start' },
    ],
    ...overrides,
  }
}

function applyAll(doc: PartDoc, mutations: ReturnType<typeof computeDragMutations>): void {
  for (const m of mutations) {
    const handler = mutationHandlers[m.type] as (d: PartDoc, mutation: unknown) => void
    handler(doc, m)
  }
}

const initialOf = (doc: PartDoc, entityId: string) =>
  (doc.features![0] as SketchFeature).initial![entityId]

describe('point-group drag commit', () => {
  it('moves every member of an unconstrained group to the cursor target', () => {
    const doc = groupDoc()
    const geometry = { L1: [0, 0, 12, 3], L2: [12, 3, 10, 10], L3: [20, 0, 30, 0] }
    const mutations = computeDragMutations([200, 200], groupDrag(), null, { featureId: FEATURE, geometry })

    expect(mutations.map(m => m.type)).toEqual(['move_vertex', 'move_vertex'])
    expect(mutations[0]).toMatchObject({
      entityId: 'L1', vertexKey: 'end', to: [12, 3], solvedGeometry: geometry,
    })
    expect(mutations[1]).toMatchObject({
      entityId: 'L2', vertexKey: 'start', to: [12, 3],
    })
    // The solved frame rides only on the frame-adopting mutation, so the later
    // member's exact target cannot be erased by re-adopting the frame.
    expect(mutations[1]).not.toHaveProperty('solvedGeometry')

    applyAll(doc, mutations)
    expect(initialOf(doc, 'L1')).toEqual([0, 0, 12, 3])
    expect(initialOf(doc, 'L2')).toEqual([12, 3, 10, 10])
    // The frame's untouched member stayed as the frame wrote it.
    expect(initialOf(doc, 'L3')).toEqual([20, 0, 30, 0])
  })

  it('keeps one snap constraint on the anchor when the group snaps to a vertex', () => {
    const snap = {
      kind: 'vertex' as const,
      position: [30, 0] as [number, number],
      constraintKind: 'coincident',
      vertexId: 'vertex:S1:L3:end',
    }
    const mutations = computeDragMutations([200, 200], groupDrag(), snap)
    expect(mutations.map(m => m.type)).toEqual(['move_vertex_with_constraint', 'move_vertex'])
    expect(mutations[0]).toMatchObject({
      entityId: 'L1', vertexKey: 'end', to: [30, 0], snapVertexId: 'vertex:S1:L3:end',
    })
    expect(mutations[1]).toMatchObject({ entityId: 'L2', vertexKey: 'start', to: [30, 0] })
  })

  it('applies a vertex snap as one anchor constraint plus plain member moves', () => {
    const doc = groupDoc()
    const snap = {
      kind: 'vertex' as const,
      position: [30, 0] as [number, number],
      constraintKind: 'coincident',
      vertexId: 'vertex:S1:L3:end',
    }
    const mutations = computeDragMutations([200, 200], groupDrag(), snap)
    applyAll(doc, mutations)
    const sketch = doc.features![0] as SketchFeature
    expect(sketch.constraints).toHaveLength(1)
    expect(sketch.constraints![0]).toMatchObject({
      kind: 'coincident', a: '$L1end', b: '$L3end',
    })
    expect(sketch.initial!.L1).toEqual([0, 0, 30, 0])
    expect(sketch.initial!.L2).toEqual([30, 0, 10, 10])
  })

  it('keeps one entity snap on the anchor and moves the whole group to the snap point', () => {
    const snap = {
      kind: 'entity' as const,
      position: [25, 0] as [number, number],
      constraintKind: 'coincident',
      entityRef: 'entity:S1:L3',
    }
    const mutations = computeDragMutations([200, 200], groupDrag(), snap)
    expect(mutations.map(m => m.type)).toEqual(['move_vertex_with_constraint', 'move_vertex'])
    expect(mutations[0]).toMatchObject({ snapEntityRef: 'entity:S1:L3', to: [25, 0] })
    expect(mutations[1]).toMatchObject({ entityId: 'L2', vertexKey: 'start', to: [25, 0] })
  })

  it('plans a body snap projection once and appends the member moves after it', () => {
    const snap = {
      kind: 'vertex' as const,
      position: [5, 5] as [number, number],
      constraintKind: 'coincident',
      vertexId: '?body:b1/vertex:7',
      partSource: { query: '?body:b1/vertex:7', role: 'point' as const, kind: 'point' },
    }
    const mutations = computeDragMutations([200, 200], groupDrag(), snap, null, {
      newEntityId: () => 'NEW',
    })
    expect(mutations.map(m => m.type)).toEqual([
      'add_projected_entity', 'move_vertex_with_constraint', 'move_vertex',
    ])
    expect(mutations[1]).toMatchObject({ entityId: 'L1', to: [5, 5] })
    expect(mutations[2]).toMatchObject({ entityId: 'L2', vertexKey: 'start', to: [5, 5] })
  })

  it('does not write a member omitted from the writable point list', () => {
    const doc = groupDoc()
    // Held L2:start was filtered out at pointer-down; only the free anchor moves.
    const drag = groupDrag({
      pointMembers: [{ entityId: 'L1', vertexKey: 'end' }],
      pointGroupMembers: [
        { entityId: 'L1', vertexKey: 'end' },
        { entityId: 'L2', vertexKey: 'start' },
      ],
    })
    const mutations = computeDragMutations([200, 200], drag, null)
    expect(mutations).toHaveLength(1)
    expect(mutations[0]).toMatchObject({ entityId: 'L1', vertexKey: 'end' })
    applyAll(doc, mutations)
    expect(initialOf(doc, 'L1')).toEqual([0, 0, 12, 3])
    expect(initialOf(doc, 'L2')).toEqual([10, 0, 10, 10])
  })

  it('skips a held non-anchor group member in snap queries even when it is not writable', () => {
    const drag = groupDrag({
      pointMembers: [{ entityId: 'L1', vertexKey: 'end' }],
      pointGroupMembers: [
        { entityId: 'L1', vertexKey: 'end' },
        { entityId: 'L2', vertexKey: 'start' },
      ],
    })
    const skips = dragSnapSkips([], FEATURE, drag)
    expect(skips.vertexIds.has('vertex:S1:L2:start')).toBe(true)
    expect(skips.entityIds.has('S1:L2')).toBe(true)
  })

  it('moves free members while the held anchor is omitted from the writable list', () => {
    const doc = groupDoc()
    const drag = groupDrag({
      pointMembers: [{ entityId: 'L2', vertexKey: 'start' }],
      pointGroupMembers: [
        { entityId: 'L1', vertexKey: 'end' },
        { entityId: 'L2', vertexKey: 'start' },
      ],
    })
    const snap = {
      kind: 'vertex' as const,
      position: [30, 0] as [number, number],
      constraintKind: 'coincident',
      vertexId: 'vertex:S1:L3:end',
    }
    const skips = dragSnapSkips([], FEATURE, drag)
    expect(skips.vertexIds.has('vertex:S1:L1:end')).toBe(true)
    expect(skips.vertexIds.has('vertex:S1:L2:start')).toBe(true)
    expect(skips.entityIds.has('S1:L1')).toBe(true)
    expect(skips.entityIds.has('S1:L2')).toBe(true)

    const mutations = computeDragMutations([200, 200], drag, snap)
    // The held pressed anchor is not written; the canonical writable member
    // carries the one snap constraint and moves to the snap target.
    expect(mutations).toHaveLength(1)
    expect(mutations[0]).toMatchObject({
      type: 'move_vertex_with_constraint',
      entityId: 'L2',
      vertexKey: 'start',
      to: [30, 0],
      snapVertexId: 'vertex:S1:L3:end',
    })
    applyAll(doc, mutations)
    expect(initialOf(doc, 'L1')).toEqual([0, 0, 10, 0])
    expect(initialOf(doc, 'L2')).toEqual([30, 0, 10, 10])
    const sketch = doc.features![0] as SketchFeature
    expect(sketch.constraints).toHaveLength(1)
    expect(sketch.constraints![0]).toMatchObject({
      kind: 'coincident', a: '$L2start', b: '$L3end',
    })
  })

  it('keeps a held non-anchor member unwritten while the free anchor snaps and writes', () => {
    const doc = groupDoc()
    const drag = groupDrag({
      pointMembers: [{ entityId: 'L1', vertexKey: 'end' }],
      pointGroupMembers: [
        { entityId: 'L1', vertexKey: 'end' },
        { entityId: 'L2', vertexKey: 'start' },
      ],
    })
    const snap = {
      kind: 'vertex' as const,
      position: [30, 0] as [number, number],
      constraintKind: 'coincident',
      vertexId: 'vertex:S1:L3:end',
    }
    const mutations = computeDragMutations([200, 200], drag, snap)
    expect(mutations).toHaveLength(1)
    expect(mutations[0]).toMatchObject({
      type: 'move_vertex_with_constraint',
      entityId: 'L1',
      vertexKey: 'end',
      to: [30, 0],
      snapVertexId: 'vertex:S1:L3:end',
    })
    applyAll(doc, mutations)
    expect(initialOf(doc, 'L1')).toEqual([0, 0, 30, 0])
    expect(initialOf(doc, 'L2')).toEqual([10, 0, 10, 10])
  })

  it('commits nothing when every group member is held', () => {
    const drag = groupDrag({
      pointMembers: [],
      pointGroupMembers: [
        { entityId: 'L1', vertexKey: 'end' },
        { entityId: 'L2', vertexKey: 'start' },
      ],
    })
    expect(computeDragMutations([200, 200], drag, null)).toEqual([])
  })

  it('still emits one move_sketch_group when a multi-selection group drag also carries point members', () => {
    const drag = groupDrag({
      group: [
        { entityId: 'L1', vertexKey: 'edge' },
        { entityId: 'L2', vertexKey: 'edge' },
      ],
    })
    const mutations = computeDragMutations([200, 200], drag, null)
    expect(mutations).toHaveLength(1)
    expect(mutations[0].type).toBe('move_sketch_group')
  })

  it('emits nothing for a pure click on a point group', () => {
    expect(computeDragMutations([100, 100], groupDrag(), null)).toEqual([])
  })
})
