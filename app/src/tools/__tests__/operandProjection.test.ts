// The shared operand planner: a non-sketch pick (the document origin, or a
// B-rep vertex/edge) becomes a projection in the active sketch plus the target
// ref the constraint or dimension should name. A source already projected is
// reused, so picking it twice never stacks duplicates.
import { describe, it, expect } from 'vitest'
import type { Sketch } from '@/types/cad'
import { planProjectedOperand } from '@/tools/operandProjection'

const ORIGIN = '@builtin_origin'
const EDGE_Q = '?body:b1/edge:3'
const VERTEX_Q = '?body:b1/vertex:7'

const plan = (over: Partial<Parameters<typeof planProjectedOperand>[0]> = {}) =>
  planProjectedOperand({
    query: ORIGIN,
    featureId: 'S1',
    sketch: null,
    isVertexPick: true,
    projectedKind: null,
    newEntityId: () => 'NEW',
    ...over,
  })

describe('planProjectedOperand', () => {
  it('projects the origin as a point and targets its xy vertex', () => {
    const { mutations, target, kind, isVertex } = plan()
    expect(mutations).toEqual([
      { type: 'add_projected_entity', featureId: 'S1', kind: 'point', source: ORIGIN, entityId: 'NEW' },
    ])
    expect(target).toBe('vertex:S1:NEW:xy')
    expect(kind).toBe('point')
    expect(isVertex).toBe(true)
  })

  it('reuses a projection planned earlier in the same act', () => {
    const first = plan()
    const second = plan({ pending: [first] })
    expect(second.mutations).toEqual([])
    expect(second.target).toBe(first.target)
  })

  it('reuses a legacy v5 projected entity (entity carries projected/source)', () => {
    // Nothing writes this shape any more; the legacy document path must still
    // reuse it rather than stack a duplicate.
    const sketch = {
      P1: { x: 0, y: 0, projected: true, source: ORIGIN },
    } as unknown as Sketch
    const { mutations, target } = plan({ sketch })
    expect(mutations).toEqual([])
    expect(target).toBe('vertex:S1:P1:xy')
  })

  it('reuses a recorded projection whose entity has not solved yet', () => {
    // The constraint can land before the next solve: reuse it without throwing
    // on the missing entity, and fall back to the declared point kind.
    const { mutations, target, kind } = plan({
      sketch: {},
      recorded: [{ source: ORIGIN, entityId: 'P1', kind: 'point' }],
    })
    expect(mutations).toEqual([])
    expect(target).toBe('vertex:S1:P1:xy')
    expect(kind).toBe('point')
  })

  it('keeps the declared kind of an unsolved recorded circular edge', () => {
    // A headless reuse has no solved entity to read: the document entity kind
    // must win over the pick-time hint, or a circle degrades to a line.
    const { mutations, target, kind } = plan({
      query: EDGE_Q, isVertexPick: false, projectedKind: null,
      sketch: {},
      recorded: [{ source: EDGE_Q, entityId: 'E1', kind: 'circle' }],
    })
    expect(mutations).toEqual([])
    expect(target).toBe('entity:S1:E1')
    expect(kind).toBe('circle')
  })

  it('declares a B-rep edge projection with the edge curve kind', () => {
    const { mutations, target, kind, isVertex } = plan({
      query: EDGE_Q, isVertexPick: false, projectedKind: 'circle',
    })
    expect(mutations).toEqual([
      { type: 'add_projected_entity', featureId: 'S1', kind: 'circle', source: EDGE_Q, entityId: 'NEW' },
    ])
    expect(target).toBe('entity:S1:NEW')
    expect(kind).toBe('circle')
    expect(isVertex).toBe(false)
  })

  it('projects a B-rep vertex as a point and targets its xy vertex', () => {
    const { mutations, target, isVertex } = plan({
      query: VERTEX_Q, isVertexPick: true, projectedKind: null,
    })
    expect(mutations[0]).toMatchObject({ kind: 'point', source: VERTEX_Q })
    expect(target).toBe('vertex:S1:NEW:xy')
    expect(isVertex).toBe(true)
  })

  it('declares a tilted circle as the ellipse the solve will resolve', () => {
    const { mutations, kind } = plan({
      query: EDGE_Q, isVertexPick: false, projectedKind: 'ellipse',
    })
    expect(mutations[0]).toMatchObject({ kind: 'ellipse', source: EDGE_Q })
    expect(kind).toBe('ellipse')
  })

  it('two operands on one body edge reuse one projection', () => {
    const first = plan({ query: EDGE_Q, isVertexPick: false, projectedKind: 'line' })
    const second = plan({ query: EDGE_Q, isVertexPick: false, projectedKind: 'line', pending: [first] })
    expect(first.mutations).toHaveLength(1)
    expect(second.mutations).toEqual([])
    expect(second.target).toBe(first.target)
  })

  it('two different edges of one act get two projections', () => {
    const first = plan({ query: EDGE_Q, isVertexPick: false, projectedKind: 'line' })
    const second = plan({
      query: '?body:b1/edge:4', isVertexPick: false, projectedKind: 'line', pending: [first],
      newEntityId: () => 'NEW2',
    })
    expect(second.mutations).toHaveLength(1)
    expect(second.target).not.toBe(first.target)
  })
})
