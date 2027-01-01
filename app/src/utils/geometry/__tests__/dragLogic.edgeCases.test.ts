import { describe, it, expect } from 'vitest'
import { computeDragMutation, computeDragMutations, dragSnapSkips } from '@/utils/geometry/dragLogic'
import type { SnapTarget } from '@/utils/geometry/snapDetection'

// Branches the main dragLogic suite leaves uncovered: body-snap releases (which
// plan the projection and bind to it), and the hold-line skip scan's two ref
// forms.

const FEATURE = 'S1'
const EDGE_Q = '?body:b1/edge:3'
const VERTEX_Q = '?body:b1/vertex:7'

const makeDrag = (overrides: Partial<import('@/stores/sketchEditorStore').VertexOrEdgeDrag> = {}) => ({
  type: 'vertex' as const,
  vertexId: 'vertex:S1:L1:start',
  featureId: FEATURE,
  entityId: 'L1',
  vertexKey: 'start',
  startWorld: [0, 0] as [number, number],
  currentWorld: [0, 0] as [number, number],
  startClient: [100, 100] as [number, number],
  ...overrides,
})

describe('computeDragMutations: a body snap projects and constrains', () => {
  const newEntityId = () => 'NEW'
  const plan = { newEntityId }

  function partSnap(overrides: Partial<SnapTarget> = {}): SnapTarget {
    return {
      kind: 'vertex',
      position: [5, 5],
      constraintKind: 'coincident',
      vertexId: VERTEX_Q,
      partSource: { query: VERTEX_Q, role: 'point', kind: 'point' },
      ...overrides,
    }
  }

  it('a body vertex release commits the projection then the constrained move', () => {
    const drag = makeDrag({ startClient: [100, 100], currentWorld: [5, 5] })
    const mutations = computeDragMutations([200, 200], drag, partSnap(), null, plan)
    expect(mutations.map(m => m.type)).toEqual(['add_projected_entity', 'move_vertex_with_constraint'])
    expect(mutations[0]).toMatchObject({ featureId: FEATURE, kind: 'point', source: VERTEX_Q, entityId: 'NEW' })
    expect(mutations[1]).toMatchObject({
      to: [5, 5], constraintKind: 'coincident', snapVertexId: `vertex:${FEATURE}:NEW:xy`,
    })
  })

  it('a body line release authors the point-on-curve form', () => {
    const drag = makeDrag({ startClient: [100, 100], currentWorld: [3, 0] })
    const snap = partSnap({
      kind: 'entity',
      position: [3, 0],
      vertexId: undefined,
      entityRef: EDGE_Q,
      partSource: { query: EDGE_Q, role: 'line', kind: 'line' },
    })
    const mutations = computeDragMutations([200, 200], drag, snap, null, plan)
    expect(mutations.map(m => m.type)).toEqual(['add_projected_entity', 'move_vertex_with_constraint'])
    expect(mutations[1]).toMatchObject({
      constraintKind: 'coincident', snapEntityRef: `entity:${FEATURE}:NEW`,
    })
  })

  it('a conic centre release names the projected centre vertex', () => {
    const drag = makeDrag({ startClient: [100, 100], currentWorld: [3, 3] })
    const snap = partSnap({
      position: [3, 3],
      partSource: { query: EDGE_Q, role: 'center', kind: 'circle' },
    })
    const mutations = computeDragMutations([200, 200], drag, snap, null, plan)
    expect(mutations[0]).toMatchObject({ kind: 'circle', source: EDGE_Q })
    expect(mutations[1]).toMatchObject({ snapVertexId: `vertex:${FEATURE}:NEW:center` })
  })

  it('a second release onto the same body vertex reuses the recorded projection', () => {
    const drag = makeDrag({ startClient: [100, 100], currentWorld: [5, 5] })
    const mutations = computeDragMutations([200, 200], drag, partSnap(), null, {
      newEntityId,
      recorded: [{ source: VERTEX_Q, entityId: 'P1', kind: 'point' }],
    })
    expect(mutations.map(m => m.type)).toEqual(['move_vertex_with_constraint'])
    expect(mutations[0]).toMatchObject({ snapVertexId: `vertex:${FEATURE}:P1:xy` })
  })

  it('a body snap with no planner context still moves the point', () => {
    const drag = makeDrag({ startClient: [100, 100], currentWorld: [5, 5] })
    const mutations = computeDragMutations([200, 200], drag, partSnap())
    expect(mutations).toHaveLength(1)
    expect(mutations[0]).toMatchObject({ type: 'move_vertex', to: [5, 5] })
  })

  it('a real sketch vertex snap still creates a constraint (contrast)', () => {
    const drag = makeDrag({ startClient: [100, 100], currentWorld: [5, 5] })
    const snapTarget = {
      kind: 'vertex' as const,
      position: [5, 5] as [number, number],
      constraintKind: 'coincident',
      vertexId: 'vertex:S1:L2:start',
    }
    expect(computeDragMutation([200, 200], drag, snapTarget)?.type).toBe('move_vertex_with_constraint')
  })
})

describe('dragSnapSkips hold-line scan reads both ref forms', () => {
  it('ignores a non-local builtin ref in the hold-line scan', () => {
    const constraints = [
      { kind: 'coincident', a: '$L1start', b: '@builtin_origin' },
    ]
    const skips = dragSnapSkips(constraints, FEATURE, makeDrag())
    expect(skips.entityIds.size).toBe(1)
  })

  it('reads an object-form hold line like a string-form one', () => {
    const constraints = [
      { kind: 'coincident', a: { entity: 'L1', point: 'start' }, b: { entity: 'L4' } },
      { kind: 'midpoint', line: { entity: 'L5' }, point: { entity: 'L1', point: 'start' } },
    ]
    const skips = dragSnapSkips(constraints, FEATURE, makeDrag())
    expect(skips.entityIds.has(`${FEATURE}:L4`)).toBe(true)
    expect(skips.entityIds.has(`${FEATURE}:L5`)).toBe(true)
  })

  it('keeps a whole-entity ref whose id ends in a vertex key as the whole entity', () => {
    const constraints = [{ kind: 'coincident', a: '$L1start', b: '$blend' }]
    const skips = dragSnapSkips(constraints, FEATURE, makeDrag())
    // `$blend` names the whole entity `blend`, not the `end` point of `bl`.
    expect(skips.entityIds.has(`${FEATURE}:blend`)).toBe(true)
    expect(skips.entityIds.has(`${FEATURE}:bl`)).toBe(false)
  })

  it('resolves a vertex ref for a known entity while a sibling whole id ends in a key', () => {
    const drag = {
      ...makeDrag({ entityId: 'entity', vertexKey: 'end' }),
      pointGroupMembers: [{ entityId: 'entity', vertexKey: 'end' }],
    }
    const constraints = [{ kind: 'coincident', a: '$entityend', b: '$blend' }]
    const skips = dragSnapSkips(constraints, FEATURE, drag)
    // `$entityend` resolves as entity:end (the dragged point is on `entity`),
    // while `$blend` stays the whole line `blend`.
    expect(skips.entityIds.has(`${FEATURE}:blend`)).toBe(true)
    expect(skips.entityIds.has(`${FEATURE}:entityend`)).toBe(false)
  })
})
