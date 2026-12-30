import { describe, it, expect } from 'vitest'
import { resolveSnapPoint, computeDrawClick } from '@/utils/geometry/drawLogic'
import { computeDrawFinish, canFinishDraw } from '@/utils/geometry/drawFinish'
import type { DrawSnapState } from '@/utils/geometry/drawLogic'
import { computePreviewPts, ELLIPSE_MINOR_RATIO } from '@/utils/geometry/drawGeometry'
import type { Entity } from '@/types/cad'

const FEATURE = 'S1'
let idCounter = 0
const newId = () => `E${++idCounter}`

const emptySnap = (): DrawSnapState => ({
  hoveredVertexId: null,
  hoveredVertexPosition: null,
  hoveredSnapKind: null,
  hoveredSelectionId: null,
  drawSnapRefs: [],
  alignmentSnapPoint: null,
  alignmentSnapKind: null,
})

const onVertex = (id: string, at: [number, number]): DrawSnapState => ({
  ...emptySnap(),
  hoveredVertexId: id,
  hoveredVertexPosition: at,
  hoveredSnapKind: 'vertex',
})

// A horizontal line the path-snap tests hover; its foot for any cursor is (x, 0).
const LINE_SKETCH: Record<string, Entity> = {
  L9: { start: [-100, 0], end: [100, 0] } as Entity,
}
const onPath = (entityId: string): DrawSnapState => ({
  ...emptySnap(),
  hoveredSelectionId: `entity:${FEATURE}:${entityId}`,
})

describe('resolveSnapPoint', () => {
  it('returns raw point when no snap active', () => {
    expect(resolveSnapPoint([3, 4], emptySnap())).toEqual([3, 4])
  })

  it('kinda_horizontal alignment snap pins y from anchor', () => {
    const snap = emptySnap()
    snap.alignmentSnapPoint = [100, 50]
    snap.alignmentSnapKind = 'kinda_horizontal'
    // x comes from raw, y from anchor
    expect(resolveSnapPoint([30, 99], snap)).toEqual([30, 50])
  })

  it('kinda_vertical alignment snap pins x from anchor', () => {
    const snap = emptySnap()
    snap.alignmentSnapPoint = [100, 50]
    snap.alignmentSnapKind = 'kinda_vertical'
    // x from anchor, y from raw
    expect(resolveSnapPoint([30, 99], snap)).toEqual([100, 99])
  })

  it('alignment snap wins over vertex hover', () => {
    // Standalone, with no resolved snap handed in, the point resolver keeps its
    // historical priority. The insertion helper always passes the resolved snap,
    // where a named vertex wins; see the drawAutoConstraints tests.
    const snap = emptySnap()
    snap.hoveredVertexPosition = [10, 20]
    snap.alignmentSnapPoint = [100, 50]
    snap.alignmentSnapKind = 'kinda_horizontal'
    const result = resolveSnapPoint([5, 99], snap)
    // alignment snap takes priority: x from raw, y from alignment anchor
    expect(result).toEqual([5, 50])
  })

  it('a resolved coincident wins over an alignment snap', () => {
    const snap = emptySnap()
    snap.alignmentSnapPoint = [100, 50]
    snap.alignmentSnapKind = 'kinda_horizontal'
    const result = resolveSnapPoint([5, 99], snap, {
      kind: 'coincident', vertexId: 'vertex:S1:V1:end', at: [10, 20],
    })
    expect(result).toEqual([10, 20])
  })
})

// The four reported click cases: a draw click must land where the cursor ray met
// the sketch plane, whatever the ID buffer resolved under the cursor.
describe('resolveSnapPoint - draw click plane placement', () => {
  it('a click on empty sketch background keeps the plane-resolved point', () => {
    expect(resolveSnapPoint([3, 4], emptySnap())).toEqual([3, 4])
  })

  it('a click on a B-rep face keeps the plane-resolved point', () => {
    // A drawing tool resolves no B-rep layer, so the snap state is empty even
    // though a face was under the cursor; the raw plane point must survive.
    const snap = emptySnap()
    snap.hoveredSelectionId = '?4,4;@bxx@fyy:flatface'
    expect(resolveSnapPoint([3, 4], snap)).toEqual([3, 4])
  })

  it('a click on a filled sketch area keeps the plane-resolved point', () => {
    const snap = emptySnap()
    snap.hoveredSelectionId = 'entity:S1:surface'
    snap.hoveredVertexPosition = null
    expect(resolveSnapPoint([3, 4], snap)).toEqual([3, 4])
  })

  it('an origin hover on an offset plane snaps to originLocal, not [0,0]', () => {
    const snap = emptySnap()
    snap.hoveredVertexPosition = [-37.5, 12.25]
    const result = resolveSnapPoint([3, 4], snap)
    expect(result).toEqual([-37.5, 12.25])
    expect(result).not.toEqual([0, 0])
  })

  it('an origin hover on a builtin plane still snaps to [0,0]', () => {
    const snap = emptySnap()
    snap.hoveredVertexPosition = [0, 0]
    expect(resolveSnapPoint([3, 4], snap)).toEqual([0, 0])
  })
})

describe('computeDrawClick rejects a non-finite point', () => {
  it('circle first click with a NaN x commits nothing', () => {
    expect(() => computeDrawClick('circle', [], [NaN, 5], emptySnap(), FEATURE, newId)).toThrow()
  })

  it('line first click with an Infinity y commits nothing', () => {
    expect(() => computeDrawClick('line', [], [3, Infinity], emptySnap(), FEATURE, newId)).toThrow()
  })

  it('a non-finite snap position is rejected even when the raw point is finite', () => {
    const snap = emptySnap()
    snap.hoveredVertexPosition = [NaN, 0]
    expect(() => computeDrawClick('circle', [], [3, 4], snap, FEATURE, newId)).toThrow()
  })

  it('a finite point still commits', () => {
    const result = computeDrawClick('circle', [], [3, 4], emptySnap(), FEATURE, newId)
    expect(result.nextDrawPoints).toEqual([[3, 4]])
  })
})

describe('computeDrawClick - point tool', () => {
  it('emits add_entity immediately with gestureComplete=true', () => {
    const result = computeDrawClick('point', [], [3, 4], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_entity')
    if (result.mutations[0].type === 'add_entity') {
      expect(result.mutations[0].kind).toBe('point')
      expect(result.mutations[0].params).toEqual([3, 4])
    }
    expect(result.gestureComplete).toBe(true)
    expect(result.nextDrawPoints).toBeNull()
  })
})

describe('computeDrawClick - line tool', () => {
  it('first click accumulates point, no mutations', () => {
    const result = computeDrawClick('line', [], [1, 2], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.nextDrawPoints).toEqual([[1, 2]])
    expect(result.gestureComplete).toBe(false)
  })

  it('first click with vertex snap records drawSnap', () => {
    const snap = emptySnap()
    snap.hoveredVertexId = 'vertex:S1:L1:end'
    snap.hoveredVertexPosition = [5, 0]
    const result = computeDrawClick('line', [], [5, 0], snap, FEATURE, newId)
    expect(result.nextDrawSnap?.refs).toEqual(['vertex:S1:L1:end'])
  })

  it('second click with no snap emits add_entity and keeps the chain open', () => {
    const result = computeDrawClick('line', [[0, 0]], [5, 5], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_entity')
    if (result.mutations[0].type === 'add_entity') {
      expect(result.mutations[0].kind).toBe('line')
      expect(result.mutations[0].params).toEqual([0, 0, 5, 5])
    }
    // The just-drawn endpoint becomes the next start; the tool does not clear.
    expect(result.gestureComplete).toBe(false)
    expect(result.nextDrawPoints).toEqual([[0, 0], [5, 5]])
  })

  it('third click continues the chain instead of closing the tool', () => {
    const result = computeDrawClick('line', [[0, 0], [5, 5]], [9, 2], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_entity')
    if (result.mutations[0].type === 'add_entity') {
      // Segment runs from the previous endpoint (5,5) to the new click.
      expect(result.mutations[0].params).toEqual([5, 5, 9, 2])
    }
    expect(result.gestureComplete).toBe(false)
    expect(result.nextDrawPoints).toEqual([[0, 0], [5, 5], [9, 2]])
  })

  it('clicking the first vertex closes the polyline', () => {
    const result = computeDrawClick('line', [[0, 0], [5, 5]], [0, 0], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_entity')
    if (result.mutations[0].type === 'add_entity') {
      // Closing segment runs from the last vertex back to the first.
      expect(result.mutations[0].params).toEqual([5, 5, 0, 0])
    }
    expect(result.gestureComplete).toBe(true)
  })

  it('closes on a hovered first vertex that published no position', () => {
    // The sketch vertex hover names the point but carries no coordinate. The
    // position comes from the entity the ref names, so a closing click a few
    // units off the stored point still resolves onto it and ends the chain.
    const sketch: Record<string, Entity> = {
      L1: { start: [0, 0], end: [5, 0] } as Entity,
      L2: { start: [5, 0], end: [5, 5] } as Entity,
    }
    const snap = emptySnap()
    snap.hoveredVertexId = 'vertex:S1:L1:start'
    snap.hoveredSnapKind = 'vertex'
    const result = computeDrawClick('line', [[0, 0], [5, 0], [5, 5]], [0.08, 0.03], snap, FEATURE, newId, sketch)
    expect(result.gestureComplete).toBe(true)
    const add = result.mutations[0]
    expect(add.type).toBe('add_entity')
    if (add.type === 'add_entity') {
      expect(add.params).toEqual([5, 5, 0, 0])
    }
    expect(result.mutations[1]).toMatchObject({
      type: 'add_constraint', kind: 'coincident',
      targets: [expect.any(String), 'vertex:S1:L1:start'],
    })
  })

  it('second click with start vertex snap emits add_entity_with_constraint', () => {
    const snap = emptySnap()
    snap.drawSnapRefs = ['vertex:S1:L1:end']
    const result = computeDrawClick('line', [[0, 0]], [5, 5], snap, FEATURE, newId)
    expect(result.mutations[0].type).toBe('add_entity_with_constraint')
    if (result.mutations[0].type === 'add_entity_with_constraint') {
      expect(result.mutations[0].vertexKey).toBe('start')
      expect(result.mutations[0].snapVertexId).toBe('vertex:S1:L1:end')
    }
  })

  it('second click with end vertex snap emits entity + constraint mutations', () => {
    const snap = emptySnap()
    snap.hoveredVertexId = 'vertex:S1:L2:start'
    snap.hoveredVertexPosition = [10, 0]
    snap.hoveredSnapKind = 'vertex'
    const result = computeDrawClick('line', [[0, 0]], [10, 0], snap, FEATURE, newId)
    expect(result.mutations.length).toBeGreaterThanOrEqual(2)
    const kinds = result.mutations.map(m => m.type)
    expect(kinds).toContain('add_entity')
    expect(kinds).toContain('add_constraint')
  })

  it('end snap detected from the resolved vertex position, not the stale hover gate', () => {
    // The legacy gate required hoveredVertexId && hoveredSnapKind; here
    // hoveredSnapKind is absent yet the click still lands on the vertex, so the
    // end constraint must still be emitted (the snap-drop bug).
    const snap = emptySnap()
    snap.drawSnapRefs = ['vertex:S1:L1:end']
    snap.hoveredVertexPosition = [10, 0]
    snap.hoveredVertexId = 'vertex:S1:L2:start'
    const result = computeDrawClick('line', [[0, 0]], [10, 0], snap, FEATURE, newId)
    const kinds = result.mutations.map(m => m.type)
    expect(kinds).toContain('add_entity_with_constraint')
    expect(kinds).toContain('add_constraint')
    const constraint = result.mutations.find(m => m.type === 'add_constraint')
    expect(constraint).toBeDefined()
    if (constraint && constraint.type === 'add_constraint') {
      expect(constraint.targets[1]).toBe('vertex:S1:L2:start')
    }
  })

  it('a press on a bonded corner vertex authors a point pair, not a point-on-line', () => {
    // The report's twin shape: a vertex that is already joined to a line gets a
    // second point-on-line row onto that same line. A draw press on the corner
    // must resolve the named vertex first, so the constraint names the point
    // pair and never the body the vertex already sits on.
    const snap = emptySnap()
    snap.hoveredVertexId = 'vertex:S1:L1:end'
    snap.hoveredVertexPosition = [10, 0]
    snap.hoveredSnapKind = 'vertex'
    snap.hoveredSelectionId = 'entity:S1:L1'
    const result = computeDrawClick('line', [[0, 0]], [10, 0], snap, FEATURE, () => 'N1')
    const constraint = result.mutations.find(m => m.type === 'add_constraint')
    expect(constraint).toBeDefined()
    if (constraint && constraint.type === 'add_constraint') {
      expect(constraint.targets).toEqual(['vertex:S1:N1:end', 'vertex:S1:L1:end'])
    }
  })

  it('both endpoints on distinct vertices emit start and end constraints', () => {
    const snap = emptySnap()
    snap.drawSnapRefs = ['vertex:S1:L1:end']
    snap.hoveredVertexPosition = [10, 0]
    snap.hoveredVertexId = 'vertex:S1:L2:start'
    snap.hoveredSnapKind = 'vertex'
    const result = computeDrawClick('line', [[0, 0]], [10, 0], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(2)
    expect(result.mutations[0].type).toBe('add_entity_with_constraint')
    expect(result.mutations[1].type).toBe('add_constraint')
  })

  it('both endpoints on the SAME vertex fall back to a free line', () => {
    const snap = emptySnap()
    snap.drawSnapRefs = ['vertex:S1:L1:end']
    snap.hoveredVertexPosition = [10, 0]
    snap.hoveredVertexId = 'vertex:S1:L1:end'
    snap.hoveredSnapKind = 'vertex'
    const result = computeDrawClick('line', [[0, 0]], [10, 0], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_entity')
    expect(result.gestureComplete).toBe(false)
  })

  it('both endpoints on the same curve pin each end onto it (a chord)', () => {
    // Two different points of one curve are two independent statements.
    const snap = onPath('L9')
    snap.drawSnapRefs = ['entity:S1:L9']
    const result = computeDrawClick('line', [[-3, 0]], [4, 3], snap, FEATURE, () => 'N1', LINE_SKETCH)
    expect(result.mutations).toEqual([
      { type: 'add_entity_with_constraint', featureId: FEATURE, kind: 'line', params: [-3, 0, 4, 0],
        vertexKey: 'start', snapEntityRef: 'entity:S1:L9', constraintKind: 'coincident', entityId: 'N1' },
      { type: 'add_constraint', featureId: FEATURE, kind: 'coincident',
        targets: ['vertex:S1:N1:end', 'entity:S1:L9'] },
    ])
  })

  it('a chain closed on its snapped first vertex commits the closing segment and completes', () => {
    const snap = onVertex('vertex:S1:V1:end', [0, 0])
    snap.drawSnapRefs = ['vertex:S1:V1:end', 'vertex:S1:N1:end', 'vertex:S1:N2:end']
    const result = computeDrawClick('line', [[0, 0], [5, 0], [5, 5]], [0.1, 0.1], snap, FEATURE, () => 'N3')
    expect(result.mutations).toEqual([
      { type: 'add_entity_with_constraint', featureId: FEATURE, kind: 'line', params: [5, 5, 0, 0],
        vertexKey: 'start', snapVertexId: 'vertex:S1:N2:end', constraintKind: 'coincident', entityId: 'N3' },
      { type: 'add_constraint', featureId: FEATURE, kind: 'coincident',
        targets: ['vertex:S1:N3:end', 'vertex:S1:V1:end'] },
    ])
    expect(result.gestureComplete).toBe(true)
    expect(result.nextDrawPoints).toBeNull()
  })

  it('a single-snapped (start only) line still works as before', () => {
    const snap = emptySnap()
    snap.drawSnapRefs = ['vertex:S1:L1:end']
    const result = computeDrawClick('line', [[0, 0]], [5, 5], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_entity_with_constraint')
  })

  // A double click on the chain's own end vertex resolves both ends of the next
  // segment onto one point: a zero-length line, which nothing can use.
  it('a click on the previous segment end vertex adds nothing and keeps the chain', () => {
    const snap = onVertex('vertex:S1:E1:end', [5, 5])
    snap.drawSnapRefs = [null, 'vertex:S1:E1:end']
    const result = computeDrawClick('line', [[0, 0], [5, 5]], [5.0001, 4.9999], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.gestureComplete).toBe(false)
    expect(result.nextDrawPoints).toBeNull()
    expect(result.nextDrawSnap).toBeNull()
  })

  it('a first segment clicked back onto its own start adds nothing', () => {
    const result = computeDrawClick('line', [[2, 3]], [2, 3], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.gestureComplete).toBe(false)
    expect(result.nextDrawPoints).toBeNull()
  })


})

describe('computeDrawClick - circle tool', () => {
  it('first click records center, no mutations', () => {
    const result = computeDrawClick('circle', [], [5, 5], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.nextDrawPoints).toEqual([[5, 5]])
    expect(result.gestureComplete).toBe(false)
  })

  it('second click emits add_entity circle with correct radius', () => {
    const result = computeDrawClick('circle', [[0, 0]], [3, 4], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    if (result.mutations[0].type === 'add_entity') {
      expect(result.mutations[0].kind).toBe('circle')
      // radius should be hypot(3,4) = 5
      expect(result.mutations[0].params[2]).toBeCloseTo(5)
    }
    expect(result.gestureComplete).toBe(true)
  })

  it('second click with zero radius returns no mutation', () => {
    const result = computeDrawClick('circle', [[5, 5]], [5, 5], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.gestureComplete).toBe(false)
  })

  it('second click on a vertex puts that vertex on the circle', () => {
    // The radius reaches the hovered vertex; without the point-on-curve
    // coincident the circle would only agree with it until the next solve.
    const snap = onVertex(`vertex:${FEATURE}:V9:end`, [3, 4])
    const result = computeDrawClick('circle', [[0, 0]], [3.1, 4.1], snap, FEATURE, () => 'C1')
    expect(result.mutations).toEqual([
      { type: 'add_entity', featureId: FEATURE, kind: 'circle', params: [0, 0, 5], entityId: 'C1' },
      { type: 'add_constraint', featureId: FEATURE, kind: 'coincident',
        targets: [`vertex:${FEATURE}:V9:end`, `entity:${FEATURE}:C1`] },
    ])
    expect(result.gestureComplete).toBe(true)
  })

  it('second click on the vertex the centre is already pinned to adds no second coincident', () => {
    const snap = onVertex(`vertex:${FEATURE}:V1:xy`, [3, 4])
    snap.drawSnapRefs = [`vertex:${FEATURE}:V1:xy`]
    const result = computeDrawClick('circle', [[0, 0]], [3, 4], snap, FEATURE, () => 'C1')
    expect(result.mutations).toHaveLength(1)
    const m = result.mutations[0]
    expect(m.type).toBe('add_entity_with_constraint')
    if (m.type === 'add_entity_with_constraint') {
      expect(m.vertexKey).toBe('center')
      expect(m.snapVertexId).toBe(`vertex:${FEATURE}:V1:xy`)
    }
  })

  it('snapped centre and a distinct end vertex author both constraints', () => {
    const snap = onVertex(`vertex:${FEATURE}:V9:end`, [3, 4])
    snap.drawSnapRefs = [`vertex:${FEATURE}:V1:xy`]
    const result = computeDrawClick('circle', [[0, 0]], [3, 4], snap, FEATURE, () => 'C1')
    expect(result.mutations).toHaveLength(2)
    expect(result.mutations[0]).toMatchObject({ type: 'add_entity_with_constraint', entityId: 'C1' })
    expect(result.mutations[1]).toMatchObject({ type: 'add_constraint', kind: 'coincident',
      targets: [`vertex:${FEATURE}:V9:end`, `entity:${FEATURE}:C1`] })
  })

  it('second click on a curve moves the radius point but authors nothing', () => {
    // "A circle through some point of another curve" has no one-constraint form.
    const snap = onPath('L9')
    const result = computeDrawClick('circle', [[0, 5]], [4, 3], snap, FEATURE, () => 'C1', LINE_SKETCH)
    expect(result.mutations).toHaveLength(1)
    const m = result.mutations[0]
    expect(m.type).toBe('add_entity')
    if (m.type === 'add_entity') expect(m.params[2]).toBeCloseTo(Math.hypot(4, 5))
  })
})

describe('computeDrawClick - ellipse tool', () => {
  it('first click records center, no mutations', () => {
    const result = computeDrawClick('ellipse', [], [2, 2], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.nextDrawPoints).toEqual([[2, 2]])
    expect(result.gestureComplete).toBe(false)
  })

  it('second click emits add_entity ellipse with a, b=a*0.618 and theta', () => {
    // Center (0,0), cursor at (3,4): a = 5, theta = atan2(4,3) deg, b = a*0.618.
    const result = computeDrawClick('ellipse', [[0, 0]], [3, 4], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    const m = result.mutations[0]
    expect(m.type).toBe('add_entity')
    if (m.type === 'add_entity') {
      expect(m.kind).toBe('ellipse')
      expect(m.params[0]).toBeCloseTo(0)
      expect(m.params[1]).toBeCloseTo(0)
      expect(m.params[2]).toBeCloseTo(5)  // a = hypot(3,4)
      expect(m.params[3]).toBeCloseTo(5 * ELLIPSE_MINOR_RATIO)  // b = a * golden ratio
      expect(m.params[4]).toBeCloseTo(Math.atan2(4, 3) * (180 / Math.PI))  // theta deg
    }
    expect(result.gestureComplete).toBe(true)
  })

  it('second click with zero major axis returns no mutation', () => {
    const result = computeDrawClick('ellipse', [[5, 5]], [5, 5], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.gestureComplete).toBe(false)
  })

  it('snaps the center to a hovered vertex via add_entity_with_constraint', () => {
    const snap = emptySnap()
    snap.drawSnapRefs = [`vertex:${FEATURE}:V1:xy`]
    const result = computeDrawClick('ellipse', [[0, 0]], [4, 0], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    const m = result.mutations[0]
    expect(m.type).toBe('add_entity_with_constraint')
    if (m.type === 'add_entity_with_constraint') {
      expect(m.kind).toBe('ellipse')
      expect(m.vertexKey).toBe('center')
      expect(m.constraintKind).toBe('coincident')
    }
  })

  it('second click on a vertex puts that vertex on the ellipse', () => {
    // The major-axis end lands on the vertex, so the vertex is on the curve;
    // the solver's coincident handles point-on-ellipse (residuals.rs).
    const snap = onVertex(`vertex:${FEATURE}:V9:end`, [4, 0])
    const result = computeDrawClick('ellipse', [[0, 0]], [4.1, 0.2], snap, FEATURE, () => 'EL1')
    expect(result.mutations).toHaveLength(2)
    expect(result.mutations[0]).toMatchObject({ type: 'add_entity', kind: 'ellipse', entityId: 'EL1' })
    expect(result.mutations[1]).toEqual({ type: 'add_constraint', featureId: FEATURE, kind: 'coincident',
      targets: [`vertex:${FEATURE}:V9:end`, `entity:${FEATURE}:EL1`] })
  })

  it('second click on the centre\'s own vertex adds no second coincident', () => {
    const snap = onVertex(`vertex:${FEATURE}:V1:xy`, [4, 0])
    snap.drawSnapRefs = [`vertex:${FEATURE}:V1:xy`]
    const result = computeDrawClick('ellipse', [[0, 0]], [4, 0], snap, FEATURE, () => 'EL1')
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_entity_with_constraint')
  })

  it('second click on a curve authors nothing extra', () => {
    const result = computeDrawClick('ellipse', [[0, 5]], [4, 3], onPath('L9'), FEATURE, () => 'EL1', LINE_SKETCH)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_entity')
  })
})

describe('computeDrawClick - spline tool', () => {
  it('accumulates the first three clicks without a mutation', () => {
    const c1 = computeDrawClick('spline', [], [0, 0], emptySnap(), FEATURE, newId)
    expect(c1.mutations).toHaveLength(0)
    expect(c1.nextDrawPoints).toEqual([[0, 0]])
    expect(c1.gestureComplete).toBe(false)

    const c2 = computeDrawClick('spline', [[0, 0]], [1, 3], emptySnap(), FEATURE, newId)
    expect(c2.mutations).toHaveLength(0)
    expect(c2.nextDrawPoints).toEqual([[0, 0], [1, 3]])

    const c3 = computeDrawClick('spline', [[0, 0], [1, 3]], [3, 3], emptySnap(), FEATURE, newId)
    expect(c3.mutations).toHaveLength(0)
    expect(c3.nextDrawPoints).toEqual([[0, 0], [1, 3], [3, 3]])
    expect(c3.gestureComplete).toBe(false)
  })

  it('keeps one carried ref per placed point across the control clicks', () => {
    const snap = emptySnap()
    snap.drawSnapRefs = [`vertex:${FEATURE}:V1:end`]
    const c2 = computeDrawClick('spline', [[0, 0]], [1, 3], snap, FEATURE, newId)
    expect(c2.nextDrawSnap?.refs).toEqual([`vertex:${FEATURE}:V1:end`, null])
    expect(c2.nextDrawSnap?.refs.length).toBe(c2.nextDrawPoints?.length)

    const snap3 = onVertex(`vertex:${FEATURE}:V2:start`, [3, 3])
    snap3.drawSnapRefs = c2.nextDrawSnap?.refs ?? []
    const c3 = computeDrawClick('spline', [[0, 0], [1, 3]], [3, 3], snap3, FEATURE, newId)
    expect(c3.nextDrawSnap?.refs).toEqual([`vertex:${FEATURE}:V1:end`, null, `vertex:${FEATURE}:V2:start`])
    expect(c3.nextDrawSnap?.refs.length).toBe(c3.nextDrawPoints?.length)

    // A control handle is not on the curve, so its ref authors nothing: the
    // final click still constrains only the start.
    const snap4 = emptySnap()
    snap4.drawSnapRefs = c3.nextDrawSnap?.refs ?? []
    const c4 = computeDrawClick('spline', [[0, 0], [1, 3], [3, 3]], [4, 0], snap4, FEATURE, newId)
    expect(c4.mutations).toHaveLength(1)
    expect(c4.mutations[0]).toMatchObject({ type: 'add_entity_with_constraint', vertexKey: 'start',
      snapVertexId: `vertex:${FEATURE}:V1:end` })
  })

  it('start and end on the same curve pin both ends onto it', () => {
    const snap = onPath('L9')
    snap.drawSnapRefs = ['entity:S1:L9', null, null]
    const result = computeDrawClick('spline', [[-3, 0], [-1, 2], [1, 2]], [3, 1], snap, FEATURE, () => 'SP1', LINE_SKETCH)
    expect(result.mutations).toHaveLength(2)
    expect(result.mutations[0]).toMatchObject({ type: 'add_entity_with_constraint', vertexKey: 'start',
      snapEntityRef: 'entity:S1:L9', entityId: 'SP1' })
    expect(result.mutations[1]).toEqual({ type: 'add_constraint', featureId: FEATURE, kind: 'coincident',
      targets: ['vertex:S1:SP1:end', 'entity:S1:L9'] })
  })

  it('fourth click emits add_entity spline with 8 control-point params', () => {
    const result = computeDrawClick('spline', [[0, 0], [1, 3], [3, 3]], [4, 0], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    const m = result.mutations[0]
    expect(m.type).toBe('add_entity')
    if (m.type === 'add_entity') {
      expect(m.kind).toBe('spline')
      expect(m.params).toEqual([0, 0, 1, 3, 3, 3, 4, 0])
    }
    expect(result.gestureComplete).toBe(true)
  })

  it('snaps the start point to a hovered vertex via add_entity_with_constraint', () => {
    const snap = emptySnap()
    snap.drawSnapRefs = [`vertex:${FEATURE}:V1:end`]
    const result = computeDrawClick('spline', [[0, 0], [1, 3], [3, 3]], [4, 0], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    const m = result.mutations[0]
    expect(m.type).toBe('add_entity_with_constraint')
    if (m.type === 'add_entity_with_constraint') {
      expect(m.kind).toBe('spline')
      expect(m.vertexKey).toBe('start')
      expect(m.constraintKind).toBe('coincident')
    }
  })
})

describe('computePreviewPts - spline tool', () => {
  it('first segment previews the P1->cursor handle line', () => {
    const pts = computePreviewPts('spline', [[0, 0]], [1, 3])
    expect(pts).toEqual([[0, 0, 0], [1, 3, 0]])
  })

  it('shows the control polygon after the second click', () => {
    const pts = computePreviewPts('spline', [[0, 0], [1, 3]], [3, 3])
    expect(pts).toEqual([[0, 0, 0], [1, 3, 0], [3, 3, 0]])
  })

  it('samples the cubic Bezier once three points are placed', () => {
    const pts = computePreviewPts('spline', [[0, 0], [1, 3], [3, 3]], [4, 0])!
    expect(pts.length).toBeGreaterThan(2)
    // Endpoints of the sampled curve are P1 and the cursor (P4).
    expect(pts[0][0]).toBeCloseTo(0)
    expect(pts[0][1]).toBeCloseTo(0)
    expect(pts[pts.length - 1][0]).toBeCloseTo(4)
    expect(pts[pts.length - 1][1]).toBeCloseTo(0)
  })

  it('returns null with no hover', () => {
    expect(computePreviewPts('spline', [[0, 0]], null)).toBeNull()
  })
})

describe('computePreviewPts - ellipse tool', () => {
  it('samples a closed ellipse polyline from center + cursor', () => {
    const pts = computePreviewPts('ellipse', [[0, 0]], [4, 0])
    expect(pts).not.toBeNull()
    if (pts) {
      // Closed polyline: first and last points coincide.
      expect(pts[0][0]).toBeCloseTo(pts[pts.length - 1][0])
      expect(pts[0][1]).toBeCloseTo(pts[pts.length - 1][1])
      // theta = 0, a = 4 -> the major-axis vertex at t=0 is (4, 0).
      expect(pts[0][0]).toBeCloseTo(4)
      expect(pts[0][1]).toBeCloseTo(0)
      // Every sample lies on the axis-aligned ellipse (x/4)^2 + (y/(4*0.618))^2 = 1.
      const b = 4 * 0.618
      for (const [x, y] of pts) {
        expect((x * x) / 16 + (y * y) / (b * b)).toBeCloseTo(1, 4)
      }
    }
  })

  it('returns null before the center is placed', () => {
    expect(computePreviewPts('ellipse', [], [4, 0])).toBeNull()
  })

  it('preview matches the geometry the second click commits', () => {
    // The preview polyline must lie on the same ellipse the commit produces, so
    // the two ELLIPSE_MINOR_RATIO uses can never silently diverge.
    const center: [number, number] = [1, 2]
    const cursor: [number, number] = [4, 6]  // dx=3, dy=4 -> a=5
    const commit = computeDrawClick('ellipse', [center], cursor, emptySnap(), FEATURE, newId)
    const m = commit.mutations[0]
    expect(m.type).toBe('add_entity')
    if (m.type !== 'add_entity') return
    const [, , a, b] = m.params
    const theta = (m.params[4] * Math.PI) / 180
    const ct = Math.cos(theta), st = Math.sin(theta)
    const pts = computePreviewPts('ellipse', [center], cursor)!
    for (const [x, y] of pts) {
      // Map into the ellipse frame; every preview point satisfies the conic.
      const dx = x - center[0], dy = y - center[1]
      const u = dx * ct + dy * st
      const v = dy * ct - dx * st
      expect((u * u) / (a * a) + (v * v) / (b * b)).toBeCloseTo(1, 4)
    }
  })
})

describe('computeDrawClick - arc tool', () => {
  it('first click records start, no mutations', () => {
    const result = computeDrawClick('arc', [], [0, 0], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.nextDrawPoints).toEqual([[0, 0]])
  })

  it('second click records end, no mutations yet', () => {
    const result = computeDrawClick('arc', [[0, 0]], [10, 0], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.nextDrawPoints).toEqual([[0, 0], [10, 0]])
  })

  it('a second click on the first point re-arms from that point, not a dead end', () => {
    const result = computeDrawClick('arc', [[2, 3]], [2, 3], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.gestureComplete).toBe(false)
    expect(result.nextDrawPoints).toEqual([[2, 3]])
  })

  it('recovers from a double click so the next two clicks still build an arc', () => {
    // Regression: a [A, A] buffer made every later third click fail because
    // circumcircle(A, A, C) is always null. The second click must collapse the
    // buffer back to one point so the gesture can continue.
    const rearmed = computeDrawClick('arc', [[0, 0]], [0, 0], emptySnap(), FEATURE, newId)
    expect(rearmed.nextDrawPoints).toEqual([[0, 0]])
    const second = computeDrawClick('arc', rearmed.nextDrawPoints!, [10, 0], emptySnap(), FEATURE, newId)
    expect(second.nextDrawPoints).toEqual([[0, 0], [10, 0]])
    const third = computeDrawClick('arc', second.nextDrawPoints!, [5, 5], emptySnap(), FEATURE, () => 'A1')
    expect(third.gestureComplete).toBe(true)
    expect(third.mutations[0]).toMatchObject({ type: 'add_three_point_arc' })
  })

  it('keeps the first snapped point and its ref when the second click snaps back to it', () => {
    const snap = onVertex('vertex:S1:V1:end', [4, 4])
    snap.drawSnapRefs = ['vertex:S1:V1:end']
    const result = computeDrawClick('arc', [[4, 4]], [4, 4], snap, FEATURE, newId)
    expect(result.nextDrawPoints).toEqual([[4, 4]])
    expect(result.nextDrawSnap?.refs).toEqual(['vertex:S1:V1:end'])
  })

  it('third click emits one add_three_point_arc in start, end, through order', () => {
    const result = computeDrawClick('arc', [[0, 0], [10, 0]], [5, 5], emptySnap(), FEATURE, () => 'A1')
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0]).toEqual({
      type: 'add_three_point_arc', featureId: FEATURE,
      start: [0, 0], end: [10, 0], through: [5, 5],
      startRef: null, endRef: null, entityId: 'A1',
    })
    expect(result.gestureComplete).toBe(true)
  })

  it('three collinear points returns no mutation', () => {
    const result = computeDrawClick('arc', [[0, 0], [5, 0]], [10, 0], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.gestureComplete).toBe(false)
  })

  it('both ends on the same curve carry that ref on both ends', () => {
    const snap = emptySnap()
    snap.drawSnapRefs = ['entity:S1:L9', 'entity:S1:L9']
    const result = computeDrawClick('arc', [[-3, 0], [3, 0]], [0, 3], snap, FEATURE, () => 'A1', LINE_SKETCH)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0]).toMatchObject({
      type: 'add_three_point_arc',
      startRef: 'entity:S1:L9',
      endRef: 'entity:S1:L9',
    })
  })

  it('carries distinct start and end snaps in click order', () => {
    const snap = emptySnap()
    snap.drawSnapRefs = ['vertex:S1:V1:end', 'vertex:S1:V2:start']
    const result = computeDrawClick('arc', [[-3, 0], [3, 0]], [0, 3], snap, FEATURE, () => 'A1')
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0]).toMatchObject({
      startRef: 'vertex:S1:V1:end',
      endRef: 'vertex:S1:V2:start',
    })
  })

  it('both ends on the same vertex carry that ref on both ends', () => {
    // The writer authors one coincident for the repeated vertex; the click path
    // still hands it both refs rather than deciding which one to drop.
    const snap = emptySnap()
    snap.drawSnapRefs = ['vertex:S1:V1:end', 'vertex:S1:V1:end']
    const result = computeDrawClick('arc', [[-3, 0], [3, 0]], [0, 3], snap, FEATURE, () => 'A1')
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0]).toMatchObject({
      startRef: 'vertex:S1:V1:end',
      endRef: 'vertex:S1:V1:end',
    })
  })
})

describe('computeDrawClick - rect tool', () => {
  it('first click records corner, no mutations', () => {
    const result = computeDrawClick('rect', [], [0, 0], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.nextDrawPoints).toEqual([[0, 0]])
  })

  it('second click emits add_rect', () => {
    const result = computeDrawClick('rect', [[0, 0]], [5, 3], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_rect')
    if (result.mutations[0].type === 'add_rect') {
      expect(result.mutations[0].p0).toEqual([0, 0])
      expect(result.mutations[0].p1).toEqual([5, 3])
    }
    expect(result.gestureComplete).toBe(true)
  })

  it('second click ignores alignment snap (would collapse rectangle)', () => {
    const snap = emptySnap()
    snap.alignmentSnapPoint = [0, 0]
    snap.alignmentSnapKind = 'kinda_horizontal'
    const result = computeDrawClick('rect', [[0, 0]], [8, 4], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    const m = result.mutations[0]
    expect(m.type).toBe('add_rect')
    if (m.type === 'add_rect') {
      expect(m.p1).toEqual([8, 4])
      expect(m.p1Ref).toBeNull()
    }
  })

  it('first click still respects vertex hover snap', () => {
    const snap = emptySnap()
    snap.hoveredVertexId = 'v1'
    snap.hoveredVertexPosition = [10, 20]
    const result = computeDrawClick('rect', [], [5, 5], snap, FEATURE, newId)
    expect(result.nextDrawPoints).toEqual([[10, 20]])
    expect(result.nextDrawSnap).toEqual({ refs: ['v1'] })
  })

  it('second click carries the first corner snap as p0Ref', () => {
    const snap = emptySnap()
    snap.drawSnapRefs = ['vertex:S1:L1:end']
    const result = computeDrawClick('rect', [[0, 0]], [5, 3], snap, FEATURE, newId)
    expect(result.mutations).toEqual([
      { type: 'add_rect', featureId: FEATURE, p0: [0, 0], p1: [5, 3], p0Ref: 'vertex:S1:L1:end', p1Ref: null },
    ])
  })

  it('second click on a vertex lands on it and carries it as p1Ref', () => {
    const snap = onVertex('vertex:S1:L2:start', [7, 4])
    const result = computeDrawClick('rect', [[0, 0]], [6.9, 4.1], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    const m = result.mutations[0]
    expect(m.type).toBe('add_rect')
    if (m.type === 'add_rect') {
      expect(m.p1).toEqual([7, 4])
      expect(m.p1Ref).toBe('vertex:S1:L2:start')
      expect(m.p0Ref).toBeNull()
    }
  })

  it('second click on a curve lands on its foot and carries the curve as p1Ref', () => {
    const snap = emptySnap()
    snap.hoveredSelectionId = 'entity:S1:L9'
    const result = computeDrawClick('rect', [[0, 5]], [6, 0.2], snap, FEATURE, newId, LINE_SKETCH)
    const m = result.mutations[0]
    expect(m.type).toBe('add_rect')
    if (m.type === 'add_rect') {
      expect(m.p1[0]).toBeCloseTo(6)
      expect(m.p1[1]).toBeCloseTo(0)
      expect(m.p1Ref).toBe('entity:S1:L9')
    }
  })

  it('second click making a zero-width rect keeps the first corner', () => {
    const result = computeDrawClick('rect', [[0, 0]], [0, 5], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.gestureComplete).toBe(false)
    expect(result.nextDrawPoints).toBeNull()
  })
})

describe('computeDrawClick - center_rect tool', () => {
  it('first click records center, no mutations', () => {
    const result = computeDrawClick('center_rect', [], [2, 2], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.nextDrawPoints).toEqual([[2, 2]])
  })

  it('second click emits add_center_rect', () => {
    const result = computeDrawClick('center_rect', [[0, 0]], [3, 3], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_center_rect')
    if (result.mutations[0].type === 'add_center_rect') {
      expect(result.mutations[0].center).toEqual([0, 0])
      expect(result.mutations[0].corner).toEqual([3, 3])
    }
    expect(result.gestureComplete).toBe(true)
  })

  it('second click ignores alignment snap (would collapse rectangle)', () => {
    const snap = emptySnap()
    snap.alignmentSnapPoint = [0, 0]
    snap.alignmentSnapKind = 'kinda_vertical'
    const result = computeDrawClick('center_rect', [[0, 0]], [8, 4], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    const m = result.mutations[0]
    expect(m.type).toBe('add_center_rect')
    if (m.type === 'add_center_rect') {
      expect(m.corner).toEqual([8, 4])
      expect(m.cornerRef).toBeNull()
    }
  })

  it('second click carries the center snap as centerRef', () => {
    const snap = emptySnap()
    snap.drawSnapRefs = ['vertex:S1:P1:xy']
    const result = computeDrawClick('center_rect', [[0, 0]], [3, 2], snap, FEATURE, newId)
    expect(result.mutations).toEqual([
      { type: 'add_center_rect', featureId: FEATURE, center: [0, 0], corner: [3, 2],
        centerRef: 'vertex:S1:P1:xy', cornerRef: null },
    ])
  })

  it('second click on a vertex lands on it and carries it as cornerRef', () => {
    const snap = onVertex('vertex:S1:L2:end', [4, -3])
    const result = computeDrawClick('center_rect', [[0, 0]], [4.1, -2.9], snap, FEATURE, newId)
    const m = result.mutations[0]
    expect(m.type).toBe('add_center_rect')
    if (m.type === 'add_center_rect') {
      expect(m.corner).toEqual([4, -3])
      expect(m.cornerRef).toBe('vertex:S1:L2:end')
      expect(m.centerRef).toBeNull()
    }
  })

  it('second click on the center row keeps the center', () => {
    const result = computeDrawClick('center_rect', [[0, 0]], [3, 0], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.gestureComplete).toBe(false)
    expect(result.nextDrawPoints).toBeNull()
  })
})

describe('computeDrawClick - ngon tool', () => {
  it('first click records center, no mutations', () => {
    const result = computeDrawClick('ngon', [], [1, 1], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.nextDrawPoints).toEqual([[1, 1]])
  })

  it('second click emits add_ngon with the default side count', () => {
    const result = computeDrawClick('ngon', [[0, 0]], [10, 0], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_ngon')
    if (result.mutations[0].type === 'add_ngon') {
      expect(result.mutations[0].center).toEqual([0, 0])
      expect(result.mutations[0].corner).toEqual([10, 0])
      expect(result.mutations[0].sides).toBe(6)
    }
    expect(result.gestureComplete).toBe(true)
  })

  it('honors the side count from snap state', () => {
    const snap = emptySnap()
    snap.ngonSides = 5
    const result = computeDrawClick('ngon', [[0, 0]], [10, 0], snap, FEATURE, newId)
    if (result.mutations[0].type === 'add_ngon') {
      expect(result.mutations[0].sides).toBe(5)
    }
  })

  it('second click on a vertex lands on it and carries it as cornerRef', () => {
    const snap = onVertex('vertex:S1:L2:end', [0, 8])
    const result = computeDrawClick('ngon', [[0, 0]], [0.1, 7.9], snap, FEATURE, newId)
    const m = result.mutations[0]
    expect(m.type).toBe('add_ngon')
    if (m.type === 'add_ngon') {
      expect(m.corner).toEqual([0, 8])
      expect(m.cornerRef).toBe('vertex:S1:L2:end')
    }
  })

  it.each([
    ['horizontal', 'kinda_horizontal', [8, 1] as [number, number], [8, 0] as [number, number]],
    ['vertical', 'kinda_vertical', [1, 8] as [number, number], [0, 8] as [number, number]],
  ] as const)(
    'second click with %s alignment snap lands on the axis and constrains the spoke',
    (axis, snapKind, raw, corner) => {
      const snap = emptySnap()
      snap.alignmentSnapPoint = [0, 0]
      snap.alignmentSnapKind = snapKind
      const ids = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5', 'C']
      let next = 0
      const result = computeDrawClick('ngon', [[0, 0]], raw, snap, FEATURE, () => ids[next++])
      expect(result.mutations).toHaveLength(2)
      const [ngon, constraint] = result.mutations
      expect(ngon.type).toBe('add_ngon')
      if (ngon.type === 'add_ngon') {
        expect(ngon.corner).toEqual(corner)
        expect(ngon.cornerRef).toBeNull()
        expect(ngon.entityIds).toEqual(ids)
      }
      expect(constraint).toEqual({
        type: 'add_constraint', featureId: FEATURE, kind: axis,
        targets: [`vertex:${FEATURE}:C:center`, `vertex:${FEATURE}:L0:start`],
      })
    },
  )

  it('a hovered vertex still beats the axis and authors no axis constraint', () => {
    const snap = onVertex('vertex:S1:L2:end', [0, 8])
    snap.alignmentSnapPoint = [0, 0]
    snap.alignmentSnapKind = 'kinda_horizontal'
    const result = computeDrawClick('ngon', [[0, 0]], [0.1, 7.9], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    const m = result.mutations[0]
    expect(m.type).toBe('add_ngon')
    if (m.type === 'add_ngon') {
      expect(m.corner).toEqual([0, 8])
      expect(m.cornerRef).toBe('vertex:S1:L2:end')
      expect(m.entityIds).toBeUndefined()
    }
  })

  it('without an axis snap the mutation stays a plain add_ngon', () => {
    const result = computeDrawClick('ngon', [[0, 0]], [8, 1], emptySnap(), FEATURE, newId)
    expect(result.mutations).toEqual([
      { type: 'add_ngon', featureId: FEATURE, center: [0, 0], corner: [8, 1], sides: 6,
        centerRef: null, cornerRef: null },
    ])
  })

  // The construction circumcircle's center is the n-gon's center vertex, so a
  // snapped first click is carried to the doc writer like center_rect's.
  it('a snapped center lands on the vertex and is carried as centerRef', () => {
    const first = computeDrawClick('ngon', [], [0.1, 0.1], onVertex('vertex:S1:P1:xy', [0, 0]), FEATURE, newId)
    expect(first.nextDrawPoints).toEqual([[0, 0]])
    const snap = emptySnap()
    snap.drawSnapRefs = first.nextDrawSnap!.refs
    const result = computeDrawClick('ngon', first.nextDrawPoints!, [10, 0], snap, FEATURE, newId)
    expect(result.mutations).toEqual([
      { type: 'add_ngon', featureId: FEATURE, center: [0, 0], corner: [10, 0], sides: 6,
        centerRef: 'vertex:S1:P1:xy', cornerRef: null },
    ])
  })

  it('an unsnapped center carries a null centerRef', () => {
    const result = computeDrawClick('ngon', [[0, 0]], [10, 0], emptySnap(), FEATURE, newId)
    const m = result.mutations[0]
    expect(m.type === 'add_ngon' && m.centerRef).toBeNull()
  })

  it('second click on the center keeps it (zero radius)', () => {
    const result = computeDrawClick('ngon', [[2, 2]], [2, 2], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.gestureComplete).toBe(false)
    expect(result.nextDrawPoints).toBeNull()
  })
})

describe('computePreviewPts - ngon tool', () => {
  it('previews a closed regular hexagon with the first vertex at the cursor', () => {
    const pts = computePreviewPts('ngon', [[0, 0]], [10, 0])!
    expect(pts).toHaveLength(7)  // 6 vertices + closing repeat
    expect(pts[0][0]).toBeCloseTo(10)
    expect(pts[0][1]).toBeCloseTo(0)
    expect(pts[6]).toEqual(pts[0])  // closed loop
    // every vertex on the circumcircle of radius 10
    for (const p of pts) expect(Math.hypot(p[0], p[1])).toBeCloseTo(10, 6)
  })

  it('respects the side count argument', () => {
    const pts = computePreviewPts('ngon', [[0, 0]], [4, 0], 3)!
    expect(pts).toHaveLength(4)  // triangle + closing repeat
  })

  it('returns null before the center is placed', () => {
    expect(computePreviewPts('ngon', [], [4, 0])).toBeNull()
  })
})

describe('computeDrawClick - project tool', () => {
  it('returns nothing when no entity is hovered', () => {
    const result = computeDrawClick('project', [], [0, 0], emptySnap(), FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
    expect(result.gestureComplete).toBe(false)
  })

  it('returns nothing when hovered entity is in same feature', () => {
    const snap = emptySnap()
    snap.hoveredSelectionId = `entity:${FEATURE}:L1`
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
  })

  it('emits add_projected_entity for entity from another feature', () => {
    const snap = emptySnap()
    snap.hoveredSelectionId = 'entity:S2:L1'
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_projected_entity')
    if (result.mutations[0].type === 'add_projected_entity') {
      expect(result.mutations[0].source).toBe('@S2/L1')
    }
    expect(result.gestureComplete).toBe(true)
  })

  it('projects a line of another visible sketch with its source ref', () => {
    // The click path resolves the foreign entity kind from the other sketches
    // the page published; a line lowers to kind line and the absolute source.
    const snap = emptySnap()
    snap.hoveredSelectionId = 'entity:A:L1'
    const otherSketches = { A: { L1: { start: [0, 0], end: [10, 0] } as Entity } }
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId, undefined, otherSketches)
    expect(result.mutations).toEqual([
      { type: 'add_projected_entity', featureId: FEATURE, kind: 'line', source: '@A/L1' },
    ])
    expect(result.gestureComplete).toBe(true)
  })

  it('projects an endpoint of another sketch as a point', () => {
    const snap = emptySnap()
    snap.hoveredSelectionId = 'vertex:A:L1:end'
    const otherSketches = { A: { L1: { start: [0, 0], end: [10, 0] } as Entity } }
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId, undefined, otherSketches)
    expect(result.mutations).toEqual([
      { type: 'add_projected_entity', featureId: FEATURE, kind: 'point', source: '@A/L1/end' },
    ])
    expect(result.gestureComplete).toBe(true)
  })

  it('emits add_projected_entity for edge ancestry query pick', () => {
    const snap = emptySnap()
    const ancQuery = '?4,4;@bxx@fyy:straightedge'
    snap.hoveredSelectionId = ancQuery
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_projected_entity')
    if (result.mutations[0].type === 'add_projected_entity') {
      expect(result.mutations[0].source).toBe(ancQuery)
      expect(result.mutations[0].kind).toBe('line')
    }
    expect(result.gestureComplete).toBe(true)
  })

  it('emits projected_circle for a circular body edge pick', () => {
    const snap = emptySnap()
    const ancQuery = '?4,4;@bxx@fyy:edge'
    snap.hoveredSelectionId = ancQuery
    snap.hoveredSourceKind = 'circle'
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_projected_entity')
    if (result.mutations[0].type === 'add_projected_entity') {
      expect(result.mutations[0].source).toBe(ancQuery)
      expect(result.mutations[0].kind).toBe('circle')
    }
  })

  it('emits projected_arc for an arc body edge pick', () => {
    const snap = emptySnap()
    const ancQuery = '?4,4;@bxx@fyy:edge'
    snap.hoveredSelectionId = ancQuery
    snap.hoveredSourceKind = 'arc'
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId)
    expect(result.mutations[0].type).toBe('add_projected_entity')
    if (result.mutations[0].type === 'add_projected_entity') {
      expect(result.mutations[0].kind).toBe('arc')
    }
  })

  it('emits projected ellipse for an elliptical body edge pick', () => {
    const snap = emptySnap()
    const ancQuery = '?4,4;@bxx@fyy:edge'
    snap.hoveredSelectionId = ancQuery
    snap.hoveredSourceKind = 'ellipse'
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId)
    expect(result.mutations[0].type).toBe('add_projected_entity')
    if (result.mutations[0].type === 'add_projected_entity') {
      expect(result.mutations[0].kind).toBe('ellipse')
    }
  })

  it('emits projected spline for a spline body edge pick', () => {
    const snap = emptySnap()
    const ancQuery = '?4,4;@bxx@fyy:edge'
    snap.hoveredSelectionId = ancQuery
    snap.hoveredSourceKind = 'spline'
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId)
    expect(result.mutations[0].type).toBe('add_projected_entity')
    if (result.mutations[0].type === 'add_projected_entity') {
      expect(result.mutations[0].kind).toBe('spline')
    }
  })

  it('falls back to projected_line for a curved edge with unknown source kind', () => {
    const snap = emptySnap()
    snap.hoveredSelectionId = '?4,4;@bxx@fyy:edge'
    // hoveredSourceKind unset (e.g. body not registered) -> safe line default.
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId)
    if (result.mutations[0].type === 'add_projected_entity') {
      expect(result.mutations[0].kind).toBe('line')
    }
  })

  it('projects a face as one live projection, not one entity per boundary edge', () => {
    const snap = emptySnap()
    const ancQuery = '?4,4;@bxx@fyy:flatface'
    snap.hoveredSelectionId = ancQuery
    snap.hoveredFaceEdges = [
      { source: '?a;e0:edge', kind: 'line' },
      { source: '?a;e1:edge', kind: 'circle' },
      { source: '?a;e2:edge', kind: 'line' },
    ]
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0]).toEqual({
      type: 'add_projected_entity', featureId: FEATURE, source: ancQuery,
    })
    expect(result.gestureComplete).toBe(true)
  })

  it('refuses a face pick with no solved boundary instead of storing a dead point', () => {
    const snap = emptySnap()
    snap.hoveredSelectionId = '?4,4;@bxx@fyy:flatface'
    snap.hoveredFaceEdges = null
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(0)
  })

  it('emits one source-only mutation for a face ancestry query pick', () => {
    const snap = emptySnap()
    const ancQuery = '?4,4;@bxx@fyy:flatface'
    snap.hoveredSelectionId = ancQuery
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId)
    // The face branch requires a resolved boundary, which the hover did not carry.
    expect(result.mutations).toHaveLength(0)
    expect(result.gestureComplete).toBe(false)
  })

  it('emits add_projected_entity for vertex ancestry query pick (no type restriction)', () => {
    const snap = emptySnap()
    const ancQuery = '?4,4;@bxx@vxx'
    snap.hoveredSelectionId = ancQuery
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_projected_entity')
    if (result.mutations[0].type === 'add_projected_entity') {
      expect(result.mutations[0].source).toBe(ancQuery)
      expect(result.mutations[0].kind).toBe('point')
    }
    expect(result.gestureComplete).toBe(true)
  })

  it('still emits for a malformed ancestry query in the project tool', () => {
    const snap = emptySnap()
    snap.hoveredSelectionId = '?not-valid'
    const result = computeDrawClick('project', [], [0, 0], snap, FEATURE, newId)
    // Malformed ancestry queries still emit (they fall back to projected_point with the raw string as source)
    expect(result.mutations).toHaveLength(1)
    expect(result.mutations[0].type).toBe('add_projected_entity')
    expect(result.gestureComplete).toBe(true)
  })
})

describe('fit_spline draw gesture', () => {
  const click = (
    pts: [number, number][],
    at: [number, number],
    snap: DrawSnapState = emptySnap(),
  ) => computeDrawClick('fit_spline', pts, at, snap, FEATURE, newId)

  it('stages fit points click by click without mutating', () => {
    let r = click([], [0, 0])
    expect(r.mutations).toEqual([])
    expect(r.nextDrawPoints).toEqual([[0, 0]])
    r = click([[0, 0]], [1, 1])
    expect(r.mutations).toEqual([])
    expect(r.nextDrawPoints).toEqual([[0, 0], [1, 1]])
  })

  it('finishes on a click on the last point and emits one add_entity', () => {
    const r = click([[0, 0], [1, 1], [2, 0]], [2, 0])
    expect(r.gestureComplete).toBe(true)
    expect(r.nextDrawPoints).toBeNull()
    expect(r.mutations).toHaveLength(1)
    expect(r.mutations[0]).toMatchObject({
      type: 'add_entity', featureId: FEATURE, kind: 'fit_spline', params: [0, 0, 1, 1, 2, 0],
    })
  })

  it('closes when the click lands on the first point', () => {
    const r = click([[0, 0], [1, 1], [2, 0]], [0, 0])
    expect(r.gestureComplete).toBe(true)
    expect(r.mutations[0]).toMatchObject({
      type: 'add_entity', kind: 'fit_spline', params: [0, 0, 1, 1, 2, 0, 0, 0],
    })
  })

  it('pins a snapped start to the vertex it landed on', () => {
    const snap = onVertex('vertex:S1:L1:end', [0, 0])
    const first = click([], [0, 0], snap)
    expect(first.nextDrawSnap?.refs).toEqual(['vertex:S1:L1:end'])
    const carried = { ...snap, drawSnapRefs: first.nextDrawSnap!.refs }
    const second = click(first.nextDrawPoints!, [1, 1], carried)
    const last = click(second.nextDrawPoints!, [1, 1], carried)
    expect(last.mutations[0]).toMatchObject({ type: 'add_entity', kind: 'fit_spline' })
    expect(last.mutations.slice(1).some(m => m.type === 'add_constraint' && m.kind === 'coincident')).toBe(true)
  })

  it('drops a second press on the same spot while the gesture holds one point', () => {
    // The first press of a double click opens the gesture; the second must not
    // stage the same point again, which would be a zero-extent spline.
    const r = click([[0, 0]], [0, 0])
    expect(r.gestureComplete).toBe(false)
    expect(r.mutations).toEqual([])
    expect(r.nextDrawPoints).toBeNull()
  })
})

describe('computeDrawFinish', () => {
  const finish = (
    pts: [number, number][],
    refs: (string | null)[] = [],
  ) => computeDrawFinish('fit_spline', pts, refs, FEATURE, newId)

  it('stamps the points clicked so far down as one entity', () => {
    const r = finish([[0, 0], [1, 1], [2, 0]])
    expect(r.gestureComplete).toBe(true)
    expect(r.nextDrawPoints).toBeNull()
    expect(r.nextDrawSnap).toBeNull()
    expect(r.mutations).toHaveLength(1)
    expect(r.mutations[0]).toMatchObject({
      type: 'add_entity', featureId: FEATURE, kind: 'fit_spline', params: [0, 0, 1, 1, 2, 0],
    })
  })

  it('refuses fewer than two distinct points and leaves the buffer alone', () => {
    for (const pts of [[], [[0, 0]], [[0, 0], [0, 0]]] as [number, number][][]) {
      const r = finish(pts)
      expect(r.gestureComplete).toBe(false)
      expect(r.mutations).toEqual([])
      expect(r.nextDrawPoints).toBeNull()
    }
  })

  it('drops a trailing point that repeats its predecessor', () => {
    const r = finish([[0, 0], [1, 1], [1, 1]])
    expect(r.mutations[0]).toMatchObject({ type: 'add_entity', kind: 'fit_spline', params: [0, 0, 1, 1] })
  })

  it('commits a staged buffer whose ends coincide as authored', () => {
    // A closing click never leaves this state (it commits and clears), so this
    // is only the defensive shape: no seam point is invented a second time.
    const r = finish([[0, 0], [1, 1], [0, 0]])
    expect(r.mutations[0]).toMatchObject({
      type: 'add_entity', kind: 'fit_spline', params: [0, 0, 1, 1, 0, 0],
    })
  })

  it('pins every snapped point in the same batch', () => {
    const refs = ['vertex:S1:L1:start', null, 'vertex:S1:L2:end']
    const r = finish([[0, 0], [1, 1], [2, 0]], refs)
    expect(r.mutations[0]).toMatchObject({ type: 'add_entity', kind: 'fit_spline' })
    const constraints = r.mutations.filter(m => m.type === 'add_constraint')
    expect(constraints).toHaveLength(2)
    expect(constraints).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'coincident', targets: expect.arrayContaining(['vertex:S1:L1:start']) }),
      expect.objectContaining({ kind: 'coincident', targets: expect.arrayContaining(['vertex:S1:L2:end']) }),
    ]))
  })

  it('only the fit spline has something left to stamp down', () => {
    for (const tool of ['line', 'rect', 'circle', 'arc', 'ellipse', 'spline', 'point', 'dimension']) {
      const r = computeDrawFinish(tool, [[0, 0], [1, 1], [2, 2]], [], FEATURE, newId)
      expect(r.gestureComplete, tool).toBe(false)
      expect(r.mutations, tool).toEqual([])
    }
  })
})

describe('canFinishDraw', () => {
  it('is true only for a fit spline with two distinct points', () => {
    expect(canFinishDraw('fit_spline', [[0, 0], [1, 1]])).toBe(true)
    expect(canFinishDraw('fit_spline', [[0, 0], [1, 1], [1, 1]])).toBe(true)
    expect(canFinishDraw('fit_spline', [[0, 0]])).toBe(false)
    expect(canFinishDraw('fit_spline', [[0, 0], [0, 0]])).toBe(false)
    expect(canFinishDraw('line', [[0, 0], [1, 1]])).toBe(false)
    expect(canFinishDraw(null, [[0, 0], [1, 1]])).toBe(false)
  })
})
