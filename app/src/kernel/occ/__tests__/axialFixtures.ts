// Shared real-OCC fixtures for the axial-range and curved-face anchor suites.

import type { DisposeScope } from '../disposeScope'
import { booleanWithHistoryMany } from '../booleans'
import {
  makeCylinder,
  makeFaceFromWire,
  makeLineEdge,
  makePrism,
  makeWire,
  type Vec3,
} from '../primitives'
import type { OccModule, OccShape } from '../occTypes'

export const SLANT_RADIUS = 4
export const SLANT_HEIGHT = 10
export const SLANT_CUT_Z = 8
export const SLANT_TILT = Math.PI / 12
export const SLANT_SLOPE = Math.tan(SLANT_TILT)
// The highest point of the slanted cut plane over the circle x^2 + y^2 = R^2:
// z = cutZ + slope * y peaks at y = R, an interior point of the ellipse rim.
export const SLANT_MAX_Z = SLANT_CUT_Z + SLANT_RADIUS * SLANT_SLOPE

/**
 * A vertical cylinder cut by the plane z = cutZ + slope * y, keeping the part
 * below it. Returns a scope-tracked shape; every intermediate is in `scope`.
 */
export function slantedCutCylinder(oc: OccModule, scope: DisposeScope): OccShape {
  const cyl = scope.track(makeCylinder(oc, scope, [0, 0, 0], [0, 0, 1], SLANT_RADIUS, SLANT_HEIGHT))
  const L = 30
  const x = -L
  const pts: Vec3[] = [
    [x, -L, SLANT_CUT_Z - SLANT_SLOPE * L],
    [x, L, SLANT_CUT_Z + SLANT_SLOPE * L],
    [x, L, 50],
    [x, -L, 50],
  ]
  const edges = pts.map((p, i) => scope.track(makeLineEdge(oc, scope, p, pts[(i + 1) % pts.length])))
  const wire = scope.track(makeWire(oc, scope, edges, { requireClosed: true }))
  const face = scope.track(makeFaceFromWire(oc, scope, wire))
  const cutter = scope.track(makePrism(oc, scope, face, [1, 0, 0], 2 * L))
  return scope.track(booleanWithHistoryMany(oc, scope, cyl, [cutter], 'cut').shape)
}

/** Full torus around +Z, scope-tracked. */
export function fullTorus(oc: OccModule, scope: DisposeScope, major: number, minor: number): OccShape {
  const ax2 = scope.track(new oc.gp_Ax2_4(
    scope.track(new oc.gp_Pnt_3(0, 0, 0)),
    scope.track(new oc.gp_Dir_5(0, 0, 1)),
  ))
  return scope.track(new oc.BRepPrimAPI_MakeTorus_5(ax2, major, minor).Shape())
}

/**
 * The torus with its outer cap removed where rho > major + minor * cos(pi/4):
 * the shell cutter leaves the single torus face whose V interval is
 * [pi/4, 7*pi/4], spanning both sin extrema at pi/2 and 3*pi/2. Scope-tracked.
 */
export function partialTorus(oc: OccModule, scope: DisposeScope, major: number, minor: number): OccShape {
  const full = fullTorus(oc, scope, major, minor)
  const innerRadius = major + minor / Math.SQRT2
  const outer = scope.track(makeCylinder(oc, scope, [0, 0, -20], [0, 0, 1], major + minor + 5, 40))
  const inner = scope.track(makeCylinder(oc, scope, [0, 0, -20], [0, 0, 1], innerRadius, 40))
  const shell = scope.track(booleanWithHistoryMany(oc, scope, outer, [inner], 'cut').shape)
  return scope.track(booleanWithHistoryMany(oc, scope, full, [shell], 'cut').shape)
}
