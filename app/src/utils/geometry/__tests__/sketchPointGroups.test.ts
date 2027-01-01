import { describe, it, expect } from 'vitest'
import type { Arc, Ellipse, FitSpline, LineSegment, PointEntity, Sketch, Spline } from '@/types/cad'
import {
  groupConstraintHovered, groupHovered, groupSelected, sketchPointGroups, sketchVertexEntries,
  SKETCH_DOT_PX,
} from '@/utils/geometry/sketchPointGroups'
import { MARK_ABS_TOL, MARK_REL_TOL } from '@/utils/geometry/pointCoincidence'

const line = (x1: number, y1: number, x2: number, y2: number): LineSegment =>
  ({ start: [x1, y1], end: [x2, y2] })

describe('sketchPointGroups: coordinate grouping', () => {
  it('groups a line end and a second line start with a stable entry-order anchor', () => {
    const sketch: Sketch = {
      lineA: line(0, 0, 2, 0),
      lineB: line(2, 0, 2, 2),
    }
    const index = sketchPointGroups('S1', sketch)
    const group = index.groupOf('vertex:S1:lineA:end')!
    expect(group).toBe(index.groupOf('vertex:S1:lineB:start'))
    expect(group.anchorId).toBe('vertex:S1:lineA:end')
    expect(group.memberIds).toEqual(['vertex:S1:lineA:end', 'vertex:S1:lineB:start'])
    expect(group.position).toEqual([2, 0])
    expect(group.kind).toBe('vertex')
  })

  it('grows a transitive chain A-B-C that no direct pair spans the whole of', () => {
    // Window near x=10 is about MARK_REL_TOL * 10. A-B and B-C are inside it,
    // A-C is 1.6 windows apart: only the transitive closure joins all three.
    const step = MARK_REL_TOL * 10
    const sketch: Sketch = {
      A: line(0, 0, 10, 0),
      B: line(10 + step * 0.8, 0, 10 + step * 1.6, 0),
      C: line(10 + step * 1.6, 0, 10 + step * 1.6, 5),
    }
    const index = sketchPointGroups('S1', sketch)
    const group = index.groupOf('vertex:S1:A:end')!
    expect(group.memberIds).toEqual([
      'vertex:S1:A:end', 'vertex:S1:B:start', 'vertex:S1:B:end', 'vertex:S1:C:start',
    ])
    // Every member resolves to the same group and the same anchor.
    for (const id of group.memberIds) {
      expect(index.anchorOf(id)).toBe('vertex:S1:A:end')
      expect(index.memberIdsOf(id)).toEqual(group.memberIds)
    }
  })

  it('keeps points beyond the relative or absolute window separate', () => {
    const rel = MARK_REL_TOL * 100
    const sketch: Sketch = {
      insideRel: line(100, 0, 100 + rel * 0.5, 0),
      justOutsideRel: line(100 + rel * 3, 0, 100 + rel * 3, 1),
      insideAbs: line(0, 0, MARK_ABS_TOL * 0.5, 0),
      justOutsideAbs: line(MARK_ABS_TOL * 4, 0, MARK_ABS_TOL * 4, 1),
    }
    const index = sketchPointGroups('S1', sketch)
    expect(index.groupOf('vertex:S1:insideRel:end')).toBe(
      index.groupOf('vertex:S1:insideRel:start'),
    )
    expect(index.groupOf('vertex:S1:insideRel:end')).not.toBe(
      index.groupOf('vertex:S1:justOutsideRel:start'),
    )
    expect(index.groupOf('vertex:S1:insideAbs:end')).toBe(
      index.groupOf('vertex:S1:insideAbs:start'),
    )
    expect(index.groupOf('vertex:S1:insideAbs:end')).not.toBe(
      index.groupOf('vertex:S1:justOutsideAbs:start'),
    )
  })

  it('groups a point entity with a line end, and arc/ellipse/spline/fit points by place', () => {
    const sketch: Sketch = {
      L: line(0, 0, 3, 0),
      P: { x: 3, y: 0 } as PointEntity,
      A: {
        center: [10, 10], radius: 2, angle_start: 0, angle_end: 90,
        start: [12, 10], end: [10, 12],
      } as Arc,
      E: {
        center: [20, 20], a: 4, b: 2, theta: 0,
      } as Ellipse,
      S: { p1: [30, 0], p2: [31, 1], p3: [32, 1], p4: [33, 0] } as Spline,
      F: {
        points: [[40, 0], [41, 0], [42, 0]],
        handleStart: [40, 1], handleEnd: [42, 1],
      } as FitSpline,
    }
    const index = sketchPointGroups('S1', sketch)
    expect(index.groupOf('vertex:S1:P:xy')!.anchorId).toBe('vertex:S1:L:end')
    expect(index.groupOf('vertex:S1:A:center')!.anchorId).toBe('vertex:S1:A:center')
    expect(index.groupOf('vertex:S1:E:major1')!.anchorId).toBe('vertex:S1:E:major1')
    expect(index.groupOf('vertex:S1:S:c1')!.anchorId).toBe('vertex:S1:S:c1')
    expect(index.groupOf('vertex:S1:F:fit1')!.anchorId).toBe('vertex:S1:F:fit1')
    // Handles and fit points are in the entry table too.
    expect(sketchVertexEntries('S1', sketch).map(e => e.id)).toContain('vertex:S1:F:c1')
    expect(sketchVertexEntries('S1', sketch).map(e => e.id)).toContain('vertex:S1:F:fit1')
  })

  it('groups co-located arc, ellipse, spline and fit point entries with other members', () => {
    const sketch: Sketch = {
      LA: line(9, 10, 10, 10),
      PA: { x: 10, y: 10 } as PointEntity,
      A: {
        center: [10, 10], radius: 2, angle_start: 0, angle_end: 90,
        start: [12, 10], end: [10, 12],
      } as Arc,
      PAstart: { x: 12, y: 10 } as PointEntity,
      E: { center: [20, 20], a: 4, b: 2, theta: 0 } as Ellipse,
      PE: { x: 24, y: 20 } as PointEntity,
      S: { p1: [30, 0], p2: [31, 1], p3: [32, 1], p4: [33, 0] } as Spline,
      PS: { x: 31, y: 1 } as PointEntity,
      F: {
        points: [[40, 0], [41, 1], [42, 0]],
        handleStart: [40, 1], handleEnd: [42, 1],
      } as FitSpline,
      PF: { x: 41, y: 1 } as PointEntity,
      PHandle: { x: 40, y: 1 } as PointEntity,
    }
    const index = sketchPointGroups('S1', sketch)
    const sameGroup = (a: string, b: string) => {
      const ga = index.groupOf(a)!
      const gb = index.groupOf(b)!
      expect(ga).toBe(gb)
      expect(ga.memberIds).toContain(a)
      expect(ga.memberIds).toContain(b)
    }
    sameGroup('vertex:S1:A:center', 'vertex:S1:PA:xy')
    sameGroup('vertex:S1:A:center', 'vertex:S1:LA:end')
    sameGroup('vertex:S1:A:start', 'vertex:S1:PAstart:xy')
    sameGroup('vertex:S1:E:major1', 'vertex:S1:PE:xy')
    sameGroup('vertex:S1:S:c1', 'vertex:S1:PS:xy')
    sameGroup('vertex:S1:F:fit1', 'vertex:S1:PF:xy')
    sameGroup('vertex:S1:F:c1', 'vertex:S1:PHandle:xy')
  })

  it('skips NaN/Inf entries and never groups them at the origin', () => {
    const sketch: Sketch = {
      bad: { start: [NaN, 0], end: [Infinity, 5] } as LineSegment,
      good: line(0, 0, 1, 0),
    }
    const index = sketchPointGroups('S1', sketch)
    expect(index.groups.flatMap(g => g.memberIds)).not.toContain('vertex:S1:bad:start')
    expect(index.groups.flatMap(g => g.memberIds)).not.toContain('vertex:S1:bad:end')
    expect(index.groupOf('vertex:S1:bad:start')).toBeUndefined()
  })

  it('splits a group when solved positions separate and regroups when they meet', () => {
    const touching: Sketch = { A: line(0, 0, 2, 0), B: line(2, 0, 2, 2) }
    expect(sketchPointGroups('S1', touching).groupOf('vertex:S1:A:end')!.memberIds).toHaveLength(2)
    const apart: Sketch = { A: line(0, 0, 2, 0), B: line(3, 0, 3, 2) }
    const apartIndex = sketchPointGroups('S1', apart)
    expect(apartIndex.groupOf('vertex:S1:A:end')!.memberIds).toEqual(['vertex:S1:A:end'])
    expect(apartIndex.groupOf('vertex:S1:B:start')!.memberIds).toEqual(['vertex:S1:B:start'])
    const back: Sketch = { A: line(0, 0, 2, 0), B: line(2, 0, 2, 2) }
    expect(sketchPointGroups('S1', back).groupOf('vertex:S1:B:start')!.anchorId)
      .toBe('vertex:S1:A:end')
  })

  it('joins an inferred contact only when co-located and never lets it lead a real point', () => {
    const sketch: Sketch = { A: line(0, 0, 2, 0) }
    const coIndex = sketchPointGroups('S1', sketch, [
      { id: 'dock:S1:L1', position: [2, 0] },
      { id: 'isect:S1:5:5:C1:C2', position: [5, 5] },
    ])
    const mixed = coIndex.groupOf('dock:S1:L1')!
    expect(mixed.anchorId).toBe('vertex:S1:A:end')
    expect(mixed.memberIds).toEqual(['vertex:S1:A:end', 'dock:S1:L1'])
    expect(mixed.kind).toBe('mixed')
    const inferredOnly = coIndex.groupOf('isect:S1:5:5:C1:C2')!
    expect(inferredOnly.anchorId).toBe('isect:S1:5:5:C1:C2')
    expect(inferredOnly.kind).toBe('inferred')
    // Not joined to the far real point.
    expect(mixed.memberIds).not.toContain('isect:S1:5:5:C1:C2')
  })

  it('matches the predicate rules for selection, edit references, hover and constraint hover', () => {
    const sketch: Sketch = {
      L: line(0, 0, 2, 0),
      P: { x: 2, y: 0 } as PointEntity,
    }
    const group = sketchPointGroups('S1', sketch).groupOf('vertex:S1:L:end')!
    expect(group.memberIds).toContain('vertex:S1:P:xy')
    expect(groupSelected(group, new Set(['vertex:S1:P:xy']))).toBe(true)
    expect(groupSelected(group, new Set(), new Set(['vertex:S1:L:end']))).toBe(true)
    expect(groupSelected(group, new Set())).toBe(false)
    expect(groupHovered(group, 'vertex:S1:L:end')).toBe(true)
    expect(groupHovered(group, 'vertex:S1:P:xy')).toBe(true)
    expect(groupHovered(group, 'vertex:S1:L:start')).toBe(false)
    expect(groupHovered(group, null)).toBe(false)
    expect(groupConstraintHovered(group, new Set(['P:xy']))).toBe(true)
    expect(groupConstraintHovered(group, new Set(['P']))).toBe(true)
    expect(groupConstraintHovered(group, new Set(['L:end']))).toBe(true)
    // A bare line id names the line body, not its endpoint.
    expect(groupConstraintHovered(group, new Set(['L']))).toBe(false)
    expect(groupConstraintHovered(group, new Set())).toBe(false)
  })

  it('dotPx is the largest real member radius and single-member sizes match the table', () => {
    const sketch: Sketch = {
      L: line(0, 0, 2, 0),
      P: { x: 2, y: 0 } as PointEntity,
      A: { center: [9, 9], radius: 2, angle_start: 0, angle_end: 90, start: [11, 9], end: [9, 11] } as Arc,
      F: { points: [[0, 5], [1, 5], [2, 5]] } as FitSpline,
      S: { p1: [0, 8], p2: [1, 8], p3: [2, 8], p4: [3, 8] } as Spline,
    }
    const index = sketchPointGroups('S1', sketch)
    // Point entity 5 wins over endpoint 4.
    expect(index.groupOf('vertex:S1:L:end')!.dotPx).toBe(SKETCH_DOT_PX.point)
    expect(index.groupOf('vertex:S1:L:start')!.dotPx).toBe(4)
    expect(index.groupOf('vertex:S1:A:center')!.dotPx).toBe(2.5)
    expect(index.groupOf('vertex:S1:F:fit1')!.dotPx).toBe(3.5)
    expect(index.groupOf('vertex:S1:S:c1')!.dotPx).toBe(3)
    // Inferred-only group keeps the ring radius.
    const inferred = sketchPointGroups('S1', {}, [{ id: 'dock:S1:A', position: [1, 1] }])
    expect(inferred.groups[0].dotPx).toBe(4)
  })
})
