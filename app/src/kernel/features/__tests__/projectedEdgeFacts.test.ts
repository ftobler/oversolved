// The pick-time projected-kind port and the projection lowerer must agree on
// what an edge will be in this sketch. Both read one promotion test
// (axisParallelToSketchPlane) and the same merge tolerance, so a constraint
// authored on the projected kind is one the solve can represent: a tilted
// circle is an ellipse, and a line seen end-on is a point.
import { describe, it, expect } from 'vitest'
import {
  projectedEdgeFacts,
  projectTo2d,
  resolve3dGeometry,
  type PlaneFrame,
} from '../projectionLowering'
import type { EdgeData } from '@/types/cad'

const XY: PlaneFrame = { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0] }

function loweredKind(edge: EdgeData): string | null {
  const g3d = resolve3dGeometry({ type: 'edge', ...edge })
  if (!g3d) return null
  return projectTo2d(g3d, XY)?.kind ?? null
}

function factsOf(edge: EdgeData) {
  return projectedEdgeFacts(edge.kind, edge, XY)
}

describe('projectedEdgeFacts agrees with the lowerer', () => {
  it('keeps a circle parallel to the sketch plane a circle', () => {
    const edge: EdgeData = {
      kind: 'circle', center: [0, 0, 0], radius: 5, axis: [0, 0, 1], x_axis: [1, 0, 0],
      angle_start: 0, angle_end: Math.PI * 2,
    }
    expect(factsOf(edge)).toEqual({ kind: 'circle', degenerate: false })
    expect(loweredKind(edge)).toBe('circle')
  })

  it('promotes a tilted circle to an ellipse', () => {
    const s = Math.SQRT1_2
    const edge: EdgeData = {
      kind: 'circle', center: [0, 0, 0], radius: 5, axis: [0, s, s], x_axis: [1, 0, 0],
      angle_start: 0, angle_end: Math.PI * 2,
    }
    expect(factsOf(edge)).toEqual({ kind: 'ellipse', degenerate: false })
    expect(loweredKind(edge)).toBe('ellipse')
  })

  it('promotes a tilted arc to an ellipse-kind projection', () => {
    // A partial tilted arc has no 2D ellipse-arc entity, so the lowerer fits it
    // to a spline; the pick-time kind is the promotion itself (ellipse), which
    // is what the operand rules judge.
    const s = Math.SQRT1_2
    const edge: EdgeData = {
      kind: 'arc', center: [0, 0, 0], radius: 5, axis: [0, s, s], x_axis: [1, 0, 0],
      angle_start: 0, angle_end: Math.PI,
    }
    expect(factsOf(edge).kind).toBe('ellipse')
    expect(['fit_spline', 'ellipse']).toContain(loweredKind(edge))
  })

  it('keeps an in-plane line a live line and the lowerer agrees', () => {
    const edge: EdgeData = { kind: 'line', start: [0, 0, 0], end: [4, 0, 0] }
    expect(factsOf(edge)).toEqual({ kind: 'line', degenerate: false })
    expect(loweredKind(edge)).toBe('line')
  })

  it('marks a line seen end-on degenerate, which the lowerer collapses to a point', () => {
    const edge: EdgeData = { kind: 'line', start: [0, 0, 0], end: [0, 0, 5] }
    expect(factsOf(edge)).toEqual({ kind: 'line', degenerate: true })
    expect(loweredKind(edge)).toBe('point')
  })
})
