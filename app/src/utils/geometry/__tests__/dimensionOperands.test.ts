// Every dimension render names all the operands it constrains, so hovering its
// label lights each of them: a whole entity as its id, a point operand as
// `entity:vertexKey` (the vertex dot, never the line that owns it). The tile
// and the label of one constraint answer through the same rule.
import { describe, it, expect } from 'vitest'
import type { Sketch, PartConstraint } from '@/types/cad'
import { computeConstraintRender } from '@/utils/geometry/geometryMapping'
import { constraintHighlightIds } from '@/utils/geometry/constraintHighlightIds'

const sketch: Sketch = {
  L1: { start: [0, 0], end: [10, 0] },
  L2: { start: [0, 5], end: [10, 5] },
  L3: { start: [0, 0], end: [0, 8] },
  C1: { center: [20, 20], radius: 3 },
  C2: { center: [20, 20], radius: 5 },
}

function operands(c: PartConstraint): { entity?: string; entities?: string[]; points?: string[] } {
  return computeConstraintRender(c, sketch) as { entity?: string; entities?: string[]; points?: string[] }
}

describe('dimension renders list every operand', () => {
  it('line_distance between two lines names both lines', () => {
    const r = operands({ id: 'd', kind: 'line_distance', a: '$L1', b: '$L2', value: 5 })
    expect(r.entities).toEqual(['L1', 'L2'])
    expect(r.points).toEqual([])
  })

  it('angle between two lines names both lines', () => {
    const r = operands({ id: 'd', kind: 'angle', a: '$L1', b: '$L3', value: 90 })
    expect(r.entities).toEqual(['L1', 'L3'])
  })

  it('an angle between parallel lines, drawn as a distance, still names both lines', () => {
    const r = operands({ id: 'd', kind: 'angle', a: '$L1', b: '$L2', value: 0 })
    expect(r.entities).toEqual(['L1', 'L2'])
  })

  it('point_distance between two line endpoints names both vertices and no line', () => {
    const r = operands({ id: 'd', kind: 'point_distance', a: '$L1end', b: '$L2end', value: 5 })
    expect(r.points).toEqual(['L1:end', 'L2:end'])
    expect(r.entities).toEqual([])
    // The pick owner is unchanged: still the first operand's entity.
    expect(r.entity).toBe('L1')
  })

  it('point_distance_x to the origin names only the sketch operand', () => {
    const r = operands({ id: 'd', kind: 'point_distance_x', a: '@builtin_origin', b: '$L1end', value: 10 })
    expect(r.points).toEqual(['L1:end'])
    expect(r.entities).toEqual([])
  })

  it('radius_difference names both circles', () => {
    const r = operands({ id: 'd', kind: 'radius_difference', a: '$C1', b: '$C2', value: 2 })
    expect(r.entities).toEqual(['C1', 'C2'])
  })

  it('length, radius and diameter name their single target', () => {
    expect(operands({ id: 'd', kind: 'length', target: '$L1', value: 10 }).entities).toEqual(['L1'])
    expect(operands({ id: 'd', kind: 'radius', target: '$C1', value: 3 }).entities).toEqual(['C1'])
    expect(operands({ id: 'd', kind: 'diameter', target: '$C1', value: 6 }).entities).toEqual(['C1'])
    expect(operands({ id: 'd', kind: 'diameter', target: '$C1', value: 6, linear_axis: 'x' }).entities).toEqual(['C1'])
  })

  it('line_distance from a vertex to a line names the line and the vertex, not the vertex line', () => {
    const r = operands({ id: 'd', kind: 'line_distance', a: '$L2', b: '$L1end', value: 5 })
    expect(r.entities).toEqual(['L2'])
    expect(r.points).toEqual(['L1:end'])
    // An old document with the point first still lists the same operands.
    const swapped = operands({ id: 'd', kind: 'line_distance', a: '$L1end', b: '$L2', value: 5 })
    expect(swapped.entities).toEqual(['L2'])
    expect(swapped.points).toEqual(['L1:end'])
  })
})

describe('constraintHighlightIds is the one hover rule', () => {
  it('a dimension and a symbol tile over the same operands light the same ids', () => {
    const dim = computeConstraintRender({ id: 'd', kind: 'angle', a: '$L1', b: '$L3', value: 90 }, sketch)
    const tile = computeConstraintRender({ id: 't', kind: 'parallel', a: '$L1', b: '$L3' }, sketch)
    expect(constraintHighlightIds(dim, sketch, 'L1')).toEqual(['L1', 'L3'])
    expect(constraintHighlightIds(tile, sketch, 'L1')).toEqual(constraintHighlightIds(dim, sketch, 'L1'))
  })

  it('a vertex-targeted render lights only that vertex', () => {
    const fixed = computeConstraintRender({ id: 'f', kind: 'fixed', target: '$L1end' }, sketch)
    expect(constraintHighlightIds(fixed, sketch, 'L1')).toEqual(['L1:end'])
  })

  it('a render with no operands and no anchor falls back to the owner', () => {
    expect(constraintHighlightIds({}, sketch, 'L1')).toEqual(['L1'])
  })

  it('a render with no operands falls back to the entities at its anchor', () => {
    expect(constraintHighlightIds({ at: [0, 0] }, sketch, 'X').sort()).toEqual(['L1', 'L3'])
  })
})
