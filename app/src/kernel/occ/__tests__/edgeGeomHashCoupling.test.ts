// Regression guard for edgeToGeom's elliptical edge geometry.
//
// Invariant: an elliptical edge carries first-class geometry (center,
// semi-axes a/b and frame), so two geometrically distinct ellipses never
// collapse to one data tuple. The original bug was an ellipse arm missing from
// the edge data producer, which collapsed every elliptical edge to a constant
// and made ancestry queries and selection ids collide. We drive the real
// edgeToGeom with a minimal fake OCC adaptor (no OCC module needed): it reports
// an ELLIPSE curve type and exposes a full ellipse accessor.
import { describe, it, expect } from 'vitest'
import { edgeToGeom } from '@/kernel/occ/primitives'
import type { OccModule, OccShape } from '@/kernel/occ/occTypes'
import type { DisposeScope } from '@/kernel/occ/disposeScope'

// By-value gp_* proxies: edgeToGeom reads then deletes each one it gets back.
const xyz = (x: number, y: number, z: number) => ({ X: () => x, Y: () => y, Z: () => z, delete: () => {} })

const LINE = { value: 1 }
const CIRCLE = { value: 2 }
const ELLIPSE = { value: 3 }

const fakeScope = { track: <T,>(x: T): T => x } as unknown as DisposeScope

/** Fake OCC module exposing an ellipse-typed curve adaptor with center/semi-axes. */
function ellipseEdgeOcc(center: [number, number, number], a: number, b: number): OccModule {
  const ad = {
    GetType: () => ELLIPSE,
    FirstParameter: () => 0,
    LastParameter: () => 2 * Math.PI,
    // Sampled only if some future kind falls through to the spline path;
    // geometry-dependent so distinct ellipses stay distinct either way.
    Value: (u: number) => xyz(center[0] + a * Math.cos(u), center[1] + b * Math.sin(u), center[2]),
    Circle: () => { throw new Error('not a circle') },
    // The ellipse accessor edgeToGeom uses; kept so the coupled path fails on
    // the distinctness assertion, not on a missing accessor. The frame
    // accessors return by-value proxies too, hence their delete().
    Ellipse: () => ({
      Location: () => xyz(center[0], center[1], center[2]),
      MajorRadius: () => a,
      MinorRadius: () => b,
      Axis: () => ({ Direction: () => xyz(0, 0, 1), delete: () => {} }),
      XAxis: () => ({ Direction: () => xyz(1, 0, 0), delete: () => {} }),
      dispose: () => {},
    }),
    dispose: () => {},
  }
  return {
    BRepAdaptor_Curve_2: function () { return ad },
    GeomAbs_CurveType: { GeomAbs_Line: LINE, GeomAbs_Circle: CIRCLE, GeomAbs_Ellipse: ELLIPSE },
  } as unknown as OccModule
}

const edgeOf = (oc: OccModule) => edgeToGeom(oc, fakeScope, {} as OccShape).ed

describe('edgeToGeom elliptical geometry distinctness', () => {
  it('geometrically distinct ellipses differ in center and semi-axes', () => {
    const e1 = edgeOf(ellipseEdgeOcc([0, 0, 0], 4, 2))
    const e2 = edgeOf(ellipseEdgeOcc([5, 5, 0], 3, 1))
    expect(e1.kind).toBe('ellipse')
    expect(e2.kind).toBe('ellipse')
    if (e1.kind !== 'ellipse' || e2.kind !== 'ellipse') throw new Error('expected ellipse edges')
    expect(e1.center).not.toEqual(e2.center)
    expect(e1.a).not.toBe(e2.a)
    expect(e1.b).not.toBe(e2.b)
  })

  it('the same ellipse produces the same geometry', () => {
    expect(edgeOf(ellipseEdgeOcc([1, 2, 3], 4, 2))).toEqual(edgeOf(ellipseEdgeOcc([1, 2, 3], 4, 2)))
  })
})
