// Exact B-rep face bounds: the union of every boundary wire edge's exact curve
// bounds plus, for sphere and torus faces, the analytic surface stationary
// points that a trimmed wire does not reach. Plane, cylinder and cone faces
// need no interior analysis: their radial/axial extremes are attained on a
// full circle wire. Unmodelled surfaces ('face': B-spline, revolution,
// extrusion, offset, Bezier) return no bounds, never a parameter-rectangle
// guess: BRepBndLib.AddOptimal overestimates trimmed faces.
//
// Prove-first outcome: a real-OCC probe confirmed candidate filtering works for
// a sphere cap cut by a tilted plane, full spheres and a diagonal-wire torus
// once each candidate's uv is derived from the surface frame and classified by
// BRepClass_FaceClassifier.Perform_1 (IN or ON), so the rectangular-face
// restriction was not needed. OCC's sphere parameterization is
// C + r (cos v (cos u X + sin u Y) + sin v Z), so v is asin(d.z), not acos.

import type { DisposeScope } from './disposeScope'
import type { SurfaceType } from '@/kernel/faceTypes'
import type {
  OccAx3,
  OccCircle,
  OccEllipse,
  OccModule,
  OccShape,
  OccSubShape,
  OccSurfaceAdaptor,
} from './occTypes'
import { SubShapeDedup, SubShapeIndexMap } from './subshapeIdentity'
import {
  adaptiveCurveBounds,
  boundsOfPoints,
  circleSweep,
  conicBounds,
  unionBounds,
  type Bounds3,
  type SplineBoundsLimits,
} from './curveBounds'
import { FACE_CLASSIFIER_GAP_CHECK_TOL, FACE_CLASSIFIER_USE_BND_BOX } from './defaultArgs'
import { OCC_CONFUSION } from '../solverConstants'

const TWO_PI = 2 * Math.PI
// How many radial positions the axis-parallel torus candidate samples on the
// tube circle whose coordinate is otherwise constant.
const TORUS_CIRCLE_SAMPLES = 32

/** Per-call identity cache for fallback-curve bounds; the mesh pass and the
 *  edge pass run in separate scopes, so each face walk evaluates once. */
export interface FaceBoundsCache {
  edges: SubShapeIndexMap
  bounds: (Bounds3 | null)[]
}

export function createFaceBoundsCache(): FaceBoundsCache {
  return { edges: new SubShapeIndexMap(), bounds: [] }
}

function pntValue(p: { X(): number; Y(): number; Z(): number }): [number, number, number] {
  return [p.X(), p.Y(), p.Z()]
}

function readPnt(p: { X(): number; Y(): number; Z(): number; delete(): void }): [number, number, number] {
  const out = pntValue(p)
  p.delete()
  return out
}

interface Frame {
  origin: [number, number, number]
  x: [number, number, number]
  y: [number, number, number]
  z: [number, number, number]
}

function readAx3(scope: DisposeScope, pos: OccAx3): Frame {
  const loc = scope.track(pos.Location())
  const x = scope.track(pos.XDirection())
  const y = scope.track(pos.YDirection())
  const z = scope.track(pos.Direction())
  return {
    origin: pntValue(loc),
    x: pntValue(x),
    y: pntValue(y),
    z: pntValue(z),
  }
}

function dot(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function boundsOfDegeneratedEdge(
  oc: OccModule,
  scope: DisposeScope,
  edge: OccShape,
): Bounds3 | null {
  const exp = scope.track(new oc.TopExp_Explorer_2(edge, oc.TopAbs_ShapeEnum.TopAbs_VERTEX, oc.TopAbs_ShapeEnum.TopAbs_SHAPE))
  const points: [number, number, number][] = []
  for (; exp.More(); exp.Next()) {
    const vertex = scope.track(oc.TopoDS.Vertex_1(exp.Current()))
    points.push(readPnt(oc.BRep_Tool.Pnt(vertex)))
  }
  return boundsOfPoints(points)
}

function readCircleFields(
  scope: DisposeScope,
  circle: OccCircle,
): { center: [number, number, number]; radius: number; axis: [number, number, number]; x_axis: [number, number, number] } {
  const c = scope.track(circle.Location())
  const ax = scope.track(circle.Axis())
  const dir = scope.track(ax.Direction())
  const xax = scope.track(circle.XAxis())
  const xdir = scope.track(xax.Direction())
  return {
    center: pntValue(c),
    radius: circle.Radius(),
    axis: pntValue(dir),
    x_axis: pntValue(xdir),
  }
}

function readEllipseFields(
  scope: DisposeScope,
  ellipse: OccEllipse,
): {
  center: [number, number, number]
  a: number
  b: number
  axis: [number, number, number]
  x_axis: [number, number, number]
} {
  const c = scope.track(ellipse.Location())
  const ax = scope.track(ellipse.Axis())
  const dir = scope.track(ax.Direction())
  const xax = scope.track(ellipse.XAxis())
  const xdir = scope.track(xax.Direction())
  return {
    center: pntValue(c),
    a: ellipse.MajorRadius(),
    b: ellipse.MinorRadius(),
    axis: pntValue(dir),
    x_axis: pntValue(xdir),
  }
}

/**
 * Exact bounds of one edge. Degenerated edges use their vertex point and never
 * touch the curve adaptor; conics use their closed-form sweep; every other
 * curve goes through the adaptive helper, cached by edge identity.
 */
export function edgeBoundsExact(
  oc: OccModule,
  scope: DisposeScope,
  edge: OccShape,
  cache: FaceBoundsCache | null,
  limits?: SplineBoundsLimits,
): Bounds3 | null {
  if (oc.BRep_Tool.Degenerated?.(edge)) return boundsOfDegeneratedEdge(oc, scope, edge)
  const ad = scope.track(new oc.BRepAdaptor_Curve_2(edge))
  const t = ad.GetType().value
  const C = oc.GeomAbs_CurveType
  const u0 = ad.FirstParameter()
  const u1 = ad.LastParameter()
  if (t === C.GeomAbs_Line.value) {
    const p0 = readPnt(ad.Value(u0))
    const p1 = readPnt(ad.Value(u1))
    return boundsOfPoints([p0, p1])
  }
  if (t === C.GeomAbs_Circle.value) {
    const c = readCircleFields(scope, scope.track(ad.Circle()))
    const sweep = circleSweep(u0, u1)
    return conicBounds({
      center: c.center,
      axis: c.axis,
      x_axis: c.x_axis,
      a: c.radius,
      b: c.radius,
      angle_start: sweep.angle_start,
      angle_end: sweep.angle_end,
    })
  }
  if (t === C.GeomAbs_Ellipse.value) {
    const e = readEllipseFields(scope, scope.track(ad.Ellipse()))
    return conicBounds({
      center: e.center,
      axis: e.axis,
      x_axis: e.x_axis,
      a: e.a,
      b: e.b,
      angle_start: u0,
      angle_end: u1,
    })
  }
  if (cache !== null) {
    const at = cache.edges.get(edge as OccSubShape)
    if (at >= 0) return cache.bounds[at]
  }
  const bounds = adaptiveCurveBounds(ad, u0, u1, limits)
  if (cache !== null) {
    const at = cache.bounds.length
    cache.edges.set(edge as OccSubShape, at)
    cache.bounds.push(bounds)
  }
  return bounds
}

/** True when the uv point classifies IN or ON against the face's wires; the
 *  analytic uv may sit on any 2pi lift of a periodic surface direction. */
function uvOnFace(
  oc: OccModule,
  scope: DisposeScope,
  face: OccShape,
  ad: { IsUPeriodic(): boolean; IsVPeriodic(): boolean },
  u: number,
  v: number,
): boolean {
  const us = ad.IsUPeriodic() ? [u, u - TWO_PI, u + TWO_PI] : [u]
  const vs = ad.IsVPeriodic() ? [v, v - TWO_PI, v + TWO_PI] : [v]
  for (const uu of us) {
    for (const vv of vs) {
      const pnt = scope.track(new oc.gp_Pnt2d_3(uu, vv))
      const classifier = scope.track(new oc.BRepClass_FaceClassifier_1())
      classifier.Perform_1(face, pnt, OCC_CONFUSION, FACE_CLASSIFIER_USE_BND_BOX, FACE_CLASSIFIER_GAP_CHECK_TOL)
      const state = classifier.State().value
      if (state === oc.TopAbs_State.TopAbs_IN.value || state === oc.TopAbs_State.TopAbs_ON.value) return true
    }
  }
  return false
}

function sphereInteriorBounds(
  oc: OccModule,
  scope: DisposeScope,
  face: OccShape,
  ad: OccSurfaceAdaptor,
): Bounds3 | null {
  const sphere = scope.track(ad.Sphere())
  const frame = readAx3(scope, scope.track(sphere.Position()))
  const r = sphere.Radius()
  let out: Bounds3 | null = null
  for (let axis = 0; axis < 3; axis++) {
    for (const sign of [1, -1]) {
      const d: [number, number, number] = [0, 0, 0]
      d[axis] = sign
      // OCC's sphere is C + r (cos v (cos u X + sin u Y) + sin v Z), so v is
      // asin(d.z), not acos(d.z); a real-OCC probe pinned the parameterization.
      const u = Math.atan2(dot(d, frame.y), dot(d, frame.x))
      const v = Math.asin(Math.max(-1, Math.min(1, dot(d, frame.z))))
      const point: [number, number, number] = [
        frame.origin[0] + r * d[0],
        frame.origin[1] + r * d[1],
        frame.origin[2] + r * d[2],
      ]
      if (uvOnFace(oc, scope, face, ad, u, v)) out = unionBounds(out, boundsOfPoints([point])!)
    }
  }
  return out
}

function torusInteriorBounds(
  oc: OccModule,
  scope: DisposeScope,
  face: OccShape,
  ad: OccSurfaceAdaptor,
): Bounds3 | null {
  const torus = scope.track(ad.Torus())
  const frame = readAx3(scope, scope.track(torus.Position()))
  const major = torus.MajorRadius()
  const minor = torus.MinorRadius()
  let out: Bounds3 | null = null
  const addCandidate = (point: [number, number, number]): void => {
    const rel: [number, number, number] = [
      point[0] - frame.origin[0],
      point[1] - frame.origin[1],
      point[2] - frame.origin[2],
    ]
    const axial = dot(rel, frame.z)
    const radial: [number, number, number] = [
      rel[0] - axial * frame.z[0],
      rel[1] - axial * frame.z[1],
      rel[2] - axial * frame.z[2],
    ]
    const rho = Math.hypot(radial[0], radial[1], radial[2])
    const u = Math.atan2(dot(radial, frame.y), dot(radial, frame.x))
    const v = Math.atan2(axial, rho - major)
    if (uvOnFace(oc, scope, face, ad, u, v)) out = unionBounds(out, boundsOfPoints([point])!)
  }
  for (let axis = 0; axis < 3; axis++) {
    for (const normalSign of [1, -1]) {
      const n: [number, number, number] = [0, 0, 0]
      n[axis] = normalSign
      const axial = dot(n, frame.z)
      const inPlane: [number, number, number] = [
        n[0] - axial * frame.z[0],
        n[1] - axial * frame.z[1],
        n[2] - axial * frame.z[2],
      ]
      const s = Math.hypot(inPlane[0], inPlane[1], inPlane[2])
      if (s > 1e-12) {
        // The surface normal is n = cos v rhat + sin v z with cos v = +-s, so
        // p = origin + R rhat + r n for the two radial signs rhat = +-d.
        const d: [number, number, number] = [inPlane[0] / s, inPlane[1] / s, inPlane[2] / s]
        for (const radialSign of [1, -1]) {
          addCandidate([
            frame.origin[0] + radialSign * major * d[0] + minor * n[0],
            frame.origin[1] + radialSign * major * d[1] + minor * n[1],
            frame.origin[2] + radialSign * major * d[2] + minor * n[2],
          ])
        }
      } else {
        // Axis-parallel coordinate: its value depends only on v, so any radial
        // direction on that tube circle attains it; sample the circle and keep
        // the first point inside the trimmed face.
        for (let k = 0; k < TORUS_CIRCLE_SAMPLES; k++) {
          const angle = (TWO_PI * k) / TORUS_CIRCLE_SAMPLES
          const c = Math.cos(angle)
          const sn = Math.sin(angle)
          addCandidate([
            frame.origin[0] + major * (c * frame.x[0] + sn * frame.y[0]) + minor * n[0],
            frame.origin[1] + major * (c * frame.x[1] + sn * frame.y[1]) + minor * n[1],
            frame.origin[2] + major * (c * frame.x[2] + sn * frame.y[2]) + minor * n[2],
          ])
        }
      }
    }
  }
  return out
}

/**
 * One face's exact world bounds, or null when they cannot be proven. A wire
 * edge that fails (depth-cap exhaustion) fails the whole face: a partial union
 * would underestimate and cause false `within` matches.
 */
export function faceBoundsExact(
  oc: OccModule,
  scope: DisposeScope,
  face: OccShape,
  surfaceType: SurfaceType,
  cache: FaceBoundsCache | null,
  limits?: SplineBoundsLimits,
): Bounds3 | null {
  if (surfaceType === 'face') return null
  const E = oc.TopAbs_ShapeEnum
  let out: Bounds3 | null = null
  const seen = new SubShapeDedup()
  const exp = scope.track(new oc.TopExp_Explorer_2(face, E.TopAbs_EDGE, E.TopAbs_SHAPE))
  for (; exp.More(); exp.Next()) {
    const edge = scope.track(oc.TopoDS.Edge_1(exp.Current())) as OccSubShape
    if (!seen.add(edge)) continue
    const bounds = edgeBoundsExact(oc, scope, edge, cache, limits)
    if (bounds === null) return null
    out = unionBounds(out, bounds)
  }
  if (surfaceType === 'sphereface' || surfaceType === 'torusface') {
    const ad = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
    const interior = surfaceType === 'sphereface'
      ? sphereInteriorBounds(oc, scope, face, ad)
      : torusInteriorBounds(oc, scope, face, ad)
    if (interior !== null) out = unionBounds(out, interior)
  }
  return out
}
