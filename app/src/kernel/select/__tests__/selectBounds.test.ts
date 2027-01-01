// Pure-TS tests for the conic and spline bounds the `within` predicate reads:
// the conic sweep helper through `bboxOf` with synthetic EdgeData, never an
// OCC adaptor mock.

import { describe, it, expect } from 'vitest'
import { bboxOf, type Candidate } from '@/kernel/select/geometry'
import type { EdgeData, PartResult } from '@/types/cad'

const TWO_PI = 2 * Math.PI

function edgeCandidate(ed: EdgeData): Candidate {
  const part: PartResult = {
    id: 'body_ex1',
    created_by: 'ex1',
    modified_by: [],
    edges: [ed],
    edge_queries: ['q'],
    mesh: { vertices: [], faces: [] },
  }
  return { part, partId: 'body_ex1', kind: 'edge', index: 0, query: 'q' }
}

function arc(
  from: number,
  to: number,
  radius = 5,
  kind: 'circle' | 'arc' = 'arc',
): EdgeData {
  return {
    kind,
    center: [0, 0, 0],
    radius,
    axis: [0, 0, 1],
    x_axis: [1, 0, 0],
    angle_start: from,
    angle_end: to,
  }
}

describe('bboxOf: conic sweep bounds', () => {
  it('makes a constant coordinate axis take its endpoint value only', () => {
    const bounds = bboxOf(edgeCandidate({
      kind: 'circle',
      center: [1, 2, 3],
      radius: 5,
      axis: [0, 0, 1],
      x_axis: [1, 0, 0],
      angle_start: 0,
      angle_end: TWO_PI,
    }))!
    expect(bounds.min).toEqual([-4, -3, 3])
    expect(bounds.max).toEqual([6, 7, 3])
  })

  it('includes each stationary angle that falls inside the sweep', () => {
    const bounds = bboxOf(edgeCandidate(arc(0, Math.PI / 2)))!
    expect(bounds.min[0]).toBeCloseTo(0, 12)
    expect(bounds.max[0]).toBeCloseTo(5, 12)
    expect(bounds.min[1]).toBeCloseTo(0, 12)
    expect(bounds.max[1]).toBeCloseTo(5, 12)
    expect(bounds.min[2]).toBe(0)
    expect(bounds.max[2]).toBe(0)
  })

  it('evaluates endpoints for an extremum whose stationary angle is outside', () => {
    // Only x max at 0 is inside [0, pi/4]; every other extremum sits outside
    // and must come from sqrt(2)/2 * 5 rather than the full conic half-extent.
    const bounds = bboxOf(edgeCandidate(arc(0, Math.PI / 4)))!
    const q = 5 * Math.SQRT1_2
    expect(bounds.min[0]).toBeCloseTo(q, 12)
    expect(bounds.max[0]).toBeCloseTo(5, 12)
    expect(bounds.min[1]).toBeCloseTo(0, 12)
    expect(bounds.max[1]).toBeCloseTo(q, 12)
  })

  it('normalizes reversed sweeps', () => {
    const forward = bboxOf(edgeCandidate(arc(Math.PI / 4, 0)))!
    const q = 5 * Math.SQRT1_2
    expect(forward.min[0]).toBeCloseTo(q, 12)
    expect(forward.max[0]).toBeCloseTo(5, 12)
    expect(forward.min[1]).toBeCloseTo(0, 12)
    expect(forward.max[1]).toBeCloseTo(q, 12)
  })

  it('lifts stationary angles by 2pi into a wrapped sweep', () => {
    // 3pi/2 to 5pi/2 is the right half circle: x 0..5, y -5..5.
    const bounds = bboxOf(edgeCandidate(arc(3 * Math.PI / 2, 5 * Math.PI / 2)))!
    expect(bounds.min[0]).toBeCloseTo(0, 12)
    expect(bounds.max[0]).toBeCloseTo(5, 12)
    expect(bounds.min[1]).toBeCloseTo(-5, 12)
    expect(bounds.max[1]).toBeCloseTo(5, 12)
  })

  it('applies the sweep to ellipse semi-axes too', () => {
    const bounds = bboxOf(edgeCandidate({
      kind: 'ellipse',
      center: [0, 0, 0],
      a: 4,
      b: 2,
      axis: [0, 0, 1],
      x_axis: [1, 0, 0],
      angle_start: Math.PI / 2,
      angle_end: Math.PI,
    }))!
    expect(bounds.min[0]).toBeCloseTo(-4, 12)
    expect(bounds.max[0]).toBeCloseTo(0, 12)
    expect(bounds.min[1]).toBeCloseTo(0, 12)
    expect(bounds.max[1]).toBeCloseTo(2, 12)
  })

  it('treats a circle kind with a partial sweep exactly like an arc', () => {
    const bounds = bboxOf(edgeCandidate(arc(0, Math.PI / 2, 5, 'circle')))!
    expect(bounds.min[0]).toBeCloseTo(0, 12)
    expect(bounds.max[0]).toBeCloseTo(5, 12)
    expect(bounds.min[1]).toBeCloseTo(0, 12)
    expect(bounds.max[1]).toBeCloseTo(5, 12)
  })

  it('treats a circle kind with a near-zero parameter span as a full turn', () => {
    const bounds = bboxOf(edgeCandidate(arc(0.75, 0.75 + 1e-6, 5, 'circle')))!
    expect(bounds.min[0]).toBeCloseTo(-5, 12)
    expect(bounds.max[0]).toBeCloseTo(5, 12)
    expect(bounds.min[1]).toBeCloseTo(-5, 12)
    expect(bounds.max[1]).toBeCloseTo(5, 12)
    expect(bounds.min[2]).toBeCloseTo(0, 12)
    expect(bounds.max[2]).toBeCloseTo(0, 12)
  })

  it('treats a sweep within 1e-9 of a full turn as full', () => {
    const radius = 1e12
    const almostFull = bboxOf(edgeCandidate(arc(0.25e-9, TWO_PI - 0.25e-9, radius)))!
    expect(almostFull.max[0]).toBe(radius)
    expect(almostFull.min[0]).toBe(-radius)
    expect(almostFull.max[1]).toBe(radius)
    expect(almostFull.min[1]).toBe(-radius)
  })

  it('reads spline bounds from the published field and refuses when absent', () => {
    const withBounds: EdgeData = {
      kind: 'spline',
      points: [[0, 0, 0], [1, 1, 0], [2, 0, 0]],
      bounds: { min: [-1, -2, -3], max: [4, 5, 6] },
    }
    expect(bboxOf(edgeCandidate(withBounds))).toEqual({
      min: [-1, -2, -3],
      max: [4, 5, 6],
    })
    const absent: EdgeData = {
      kind: 'spline',
      points: [[0, 0, 0], [1, 1, 0], [2, 0, 0]],
    }
    expect(bboxOf(edgeCandidate(absent))).toBeNull()
  })
})
