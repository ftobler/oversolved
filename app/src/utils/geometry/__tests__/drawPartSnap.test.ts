// A draw click that snaps onto a body vertex or edge keeps the body query as
// its snap ref; the commit plans the projection the constraint command plans
// and rewrites the ref, with the projection ahead of the entity in one batch.
import { describe, it, expect } from 'vitest'
import { computeDrawClick, type DrawSnapState } from '@/utils/geometry/drawLogic'
import { computeDrawFinish } from '@/utils/geometry/drawFinish'
import { ancestry, emitWire } from '@/utils/query'

const FEATURE = 'S1'
const VERTEX_Q = emitWire(ancestry(['@b1'], 'vertex'))
const EDGE_Q = emitWire(ancestry(['@b1'], 'edge'))

const newId = (() => { let n = 0; return () => `E${++n}` })()

const snap = (over: Partial<DrawSnapState> = {}): DrawSnapState => ({
  hoveredVertexId: null,
  hoveredVertexPosition: null,
  hoveredSnapKind: null,
  hoveredSelectionId: null,
  drawSnapRefs: [],
  alignmentSnapPoint: null,
  alignmentSnapKind: null,
  ...over,
})

const partVertex = (): DrawSnapState => snap({
  hoveredVertexId: VERTEX_Q,
  hoveredVertexPosition: [3, 4],
  hoveredSnapKind: 'vertex',
  hoveredSelectionId: VERTEX_Q,
})

const CIRCLE_Q = emitWire(ancestry(['@b1'], 'edge'))
const partEdge = (at: [number, number], query = EDGE_Q): DrawSnapState => snap({
  hoveredSelectionId: query,
  hoveredVertexPosition: at,
  hoveredSnapKind: 'path',
})

const projectionContext = { recorded: [] }

describe('a draw commit projects body snap refs', () => {
  it('a point dropped on a body vertex projects it and authors the coincident', () => {
    const result = computeDrawClick(
      'point', [], [3, 4], partVertex(), FEATURE, newId, undefined, undefined, projectionContext,
    )
    expect(result.mutations.map(m => m.type)).toEqual(['add_projected_entity', 'add_entity_with_constraint'])
    expect(result.mutations[0]).toMatchObject({ kind: 'point', source: VERTEX_Q })
    const entity = result.mutations[1]
    expect(entity.type === 'add_entity_with_constraint' ? entity.snapVertexId : undefined)
      .toMatch(new RegExp(`^vertex:${FEATURE}:E\\d+:xy$`))
  })

  it('a line starting on a body vertex projects it once', () => {
    const first = computeDrawClick(
      'line', [], [3, 4], partVertex(), FEATURE, newId, undefined, undefined, projectionContext,
    )
    expect(first.mutations).toEqual([])
    const second = computeDrawClick(
      'line', first.nextDrawPoints!, [8, 9],
      snap({ drawSnapRefs: first.nextDrawSnap!.refs }), FEATURE, newId, undefined, undefined, projectionContext,
    )
    expect(second.mutations.filter(m => m.type === 'add_projected_entity')).toHaveLength(1)
    const constrained = second.mutations.find(m => m.type === 'add_entity_with_constraint')
    expect(constrained?.type === 'add_entity_with_constraint' ? constrained.snapVertexId : undefined)
      .toMatch(new RegExp(`^vertex:${FEATURE}:E\\d+:xy$`))
  })

  it('a rectangle with two corners on one circular body edge projects it once', () => {
    // A straight edge would make the rectangle degenerate (both corners lie on
    // one line); two points of a circular edge are a real rectangle, and the
    // shared gesture must still project that edge once.
    const first = computeDrawClick(
      'rect', [], [3, 4], partEdge([3, 4], CIRCLE_Q), FEATURE, newId, undefined, undefined, projectionContext,
    )
    const second = computeDrawClick(
      'rect', first.nextDrawPoints!, [4, 3],
      { ...partEdge([4, 3], CIRCLE_Q), drawSnapRefs: first.nextDrawSnap!.refs },
      FEATURE, newId, undefined, undefined, projectionContext,
    )
    expect(second.mutations.filter(m => m.type === 'add_projected_entity')).toHaveLength(1)
    const rect = second.mutations.find(m => m.type === 'add_rect')
    expect(rect).toBeDefined()
    const p0Ref = rect?.type === 'add_rect' ? rect.p0Ref : null
    const p1Ref = rect?.type === 'add_rect' ? rect.p1Ref : null
    expect(p0Ref).toMatch(new RegExp(`^entity:${FEATURE}:E\\d+$`))
    expect(p1Ref).toBe(p0Ref)
  })

  it('a fit-spline finish rewrites every body ref it carries', () => {
    const result = computeDrawFinish(
      'fit_spline', [[0, 0], [4, 4]], [VERTEX_Q, EDGE_Q], FEATURE, newId, projectionContext,
    )
    expect(result.mutations[0]).toMatchObject({ type: 'add_projected_entity', kind: 'point', source: VERTEX_Q })
    const coincidents = result.mutations.filter(m => m.type === 'add_constraint')
    expect(coincidents.length).toBeGreaterThan(0)
    for (const c of coincidents) {
      const targets = c.type === 'add_constraint' ? c.targets : []
      for (const target of targets) expect(target.startsWith('?')).toBe(false)
    }
  })
})
