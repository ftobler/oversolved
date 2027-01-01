// @vitest-environment node
//
// Real-OCC pins for the exact spline midpoint and its survival across the
// render mesh: edgeToGeom publishes the B-rep parameter midpoint, and
// readSolidEdges replaces only the display polyline `points` with the mesher's
// polygon, leaving `midpoint` unchanged.
//
// Skips when OCC is absent, like every *Real suite.

import { describe, it, expect } from 'vitest'
import { loadOcc } from '../loadOcc'
import { DisposeScope } from '../disposeScope'
import { HandleTable } from '../handleTable'
import {
  edgeToGeom,
  makeBezierEdge,
  makeFaceFromWire,
  makeLineEdge,
  makePrism,
  makeWire,
  readSolidEdges,
} from '../primitives'
import { solidToMesh } from '../tessellation'
import type { EdgeData } from '@/types/cad'

const oc = await loadOcc()

const POLES: [number, number, number][] = [[0, 0, 0], [3, 2, 0], [6, -2, 0], [10, 0, 0]]
// Cubic Bezier at t = 0.5: 1/8 P0 + 3/8 P1 + 3/8 P2 + 1/8 P3.
const EXPECTED_MIDPOINT: [number, number, number] = [4.625, 0, 0]

type SplineEdge = Extract<EdgeData, { kind: 'spline' }>

function splineMidpoint(ed: SplineEdge): [number, number, number] | null {
  return ed.midpoint ?? null
}

function splines(edges: { ed: EdgeData }[]): SplineEdge[] {
  return edges.map((r) => r.ed).filter((ed): ed is SplineEdge => ed.kind === 'spline')
}

describe.skipIf(!oc)('spline edge midpoint (real OCC)', () => {
  it('edgeToGeom publishes the exact parameter midpoint beside the sampled points', () => {
    const scope = new DisposeScope()
    try {
      const edge = scope.track(makeBezierEdge(oc!, scope, POLES))
      const { ed } = edgeToGeom(oc!, scope, edge)
      expect(ed.kind).toBe('spline')
      if (ed.kind !== 'spline') return
      expect(ed.midpoint).toBeDefined()
      for (let k = 0; k < 3; k++) {
        expect(ed.midpoint![k]).toBeCloseTo(EXPECTED_MIDPOINT[k], 9)
      }
      expect(ed.points).toHaveLength(33)
    } finally {
      scope.dispose()
    }
  })

  it('readSolidEdges preserves midpoint while the meshed polyline replaces points', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const bez = scope.track(makeBezierEdge(oc!, scope, POLES))
      const line = scope.track(makeLineEdge(oc!, scope, [10, 0, 0], [0, 0, 0]))
      const wire = scope.track(makeWire(oc!, scope, [bez, line], { requireClosed: true }))
      const face = scope.track(makeFaceFromWire(oc!, scope, wire))
      const solid = scope.track(makePrism(oc!, scope, face, [0, 0, 1], 5))
      const handle = table.register(solid)

      const before = splines(readSolidEdges(oc!, scope, solid))
      expect(before.length).toBeGreaterThanOrEqual(2)
      const bottom = before.find((ed) => Math.abs(ed.midpoint?.[2] ?? NaN) < 1e-9)
      expect(bottom).toBeDefined()
      if (!bottom) return
      for (let k = 0; k < 3; k++) {
        expect(bottom.midpoint![k]).toBeCloseTo(EXPECTED_MIDPOINT[k], 9)
      }
      const sampledPoints = bottom.points.map((p) => [...p])
      expect(bottom.points).toHaveLength(33)

      solidToMesh(oc!, table, handle, { deflection: 0.01 })

      const after = splines(readSolidEdges(oc!, scope, solid))
      const bottomAfter = after.find((ed) =>
        ed.midpoint !== undefined
        && Math.abs(ed.midpoint[0] - EXPECTED_MIDPOINT[0]) < 1e-9
        && Math.abs(ed.midpoint[1] - EXPECTED_MIDPOINT[1]) < 1e-9
        && Math.abs(ed.midpoint[2] - EXPECTED_MIDPOINT[2]) < 1e-9)
      expect(bottomAfter).toBeDefined()
      if (!bottomAfter) return
      expect(bottomAfter.midpoint).toBeDefined()
      for (let k = 0; k < 3; k++) {
        expect(bottomAfter.midpoint![k]).toBeCloseTo(bottom.midpoint![k], 12)
      }
      // The overlay polyline was replaced by the mesher's own polygon.
      expect(bottomAfter.points).not.toEqual(sampledPoints)
      expect(bottomAfter.points.length).not.toBe(33)
      expect(splineMidpoint(bottomAfter)).toEqual(bottomAfter.midpoint)
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })
})
