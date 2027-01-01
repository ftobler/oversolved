/**
 * The thin OCC.js adapter: the shared build/read primitives the higher layers
 * (shapes.ts, tessellation.ts) call.
 *
 * Every function takes a [[DisposeScope]] and tracks its transient OCC objects (points, dirs,
 * builders, adaptors) in it. Functions that produce a shape the caller keeps return it WITHOUT
 * tracking it, so the caller decides its lifetime (typically `HandleTable.register`); the scope
 * still owns the builder that made it. This is the ownership pattern the handle table relies on.
 *
 * Overload suffixes and arities are pinned in occTypes.ts against the OCCT 8 build.
 * Out-parameter APIs (BRepTools.UVBounds, BRepGProp_Face.Normal) do not
 * marshal in emscripten, so UV bounds come from BRepAdaptor_Surface's First/Last parameter
 * accessors and the normal from BRepLProp_SLProps, both direct-return.
 */

import type { DisposeScope } from './disposeScope'
import type { SurfaceType } from '@/kernel/faceTypes'
import type {
  OccCurveAdaptor,
  OccCylinderBuilder,
  OccModule,
  OccShape,
  OccOrientedShape,
  OccSubShape,
  OccSurfaceAdaptor,
} from './occTypes'
import {
  SubShapeDedup,
  SubShapeIndexMap,
  SubShapeMultiIndex,
  unplacer,
} from './subshapeIdentity'
import type { EdgeData } from '@/types/cad'
import { swallowUnlessTrap } from '../errors'
import { surfaceAreaOf, surfaceCentroidOf, volumeCentroidOf } from './volume'
import { MESH_PURPOSE_NONE, noProgress } from './defaultArgs'
import { adaptiveCurveBounds, CIRCLE_SPAN_TOL, type SplineBoundsLimits } from './curveBounds'
import { timePhase } from './phaseTimer'

// Re-exported so the topological-identity indexes keep their primitives.ts home
// for every existing caller.
export { SubShapeDedup, SubShapeIndexMap, SubShapeMultiIndex, unplacer }

export type Vec3 = [number, number, number]

/** Heterogeneous edge sort key (type_order, kind, then rounded coords). */
export type EdgeSortKey = (number | string)[]

// ─── primitive solids ───

/** Axis-aligned box of given dimensions (BRepPrimAPI_MakeBox(dx, dy, dz)).
 * @returns untracked - caller owns. */
export function makeBox(oc: OccModule, scope: DisposeScope, dx: number, dy: number, dz: number): OccShape {
  const builder = scope.track(new oc.BRepPrimAPI_MakeBox_2(dx, dy, dz))
  return builder.Shape()
}

/** Axis-aligned box anchored at a corner point (BRepPrimAPI_MakeBox(corner, dx, dy, dz)). */
export function makeBoxAt(
  oc: OccModule,
  scope: DisposeScope,
  corner: Vec3,
  dx: number,
  dy: number,
  dz: number,
): OccShape {
  const pnt = scope.track(new oc.gp_Pnt_3(corner[0], corner[1], corner[2]))
  const builder = scope.track(new oc.BRepPrimAPI_MakeBox_3(pnt, dx, dy, dz))
  return builder.Shape()
}

/** Cylinder around `axis` through `center` (BRepPrimAPI_MakeCylinder(ax2, r, h)).
 * @returns untracked - caller owns. */
export function makeCylinder(
  oc: OccModule,
  scope: DisposeScope,
  center: Vec3,
  axis: Vec3,
  radius: number,
  height: number,
): OccShape {
  return cylinderBuilder(oc, scope, center, axis, radius, height).Shape()
}

/** The scope-tracked builder both cylinder makers share. */
function cylinderBuilder(
  oc: OccModule,
  scope: DisposeScope,
  center: Vec3,
  axis: Vec3,
  radius: number,
  height: number,
): OccCylinderBuilder {
  // gp_Ax2(location, mainDirection) -- the 2-arg form, matching
  // ocp_make_cylinder; the X reference direction is chosen by OCC.
  const ax2 = scope.track(
    new oc.gp_Ax2_4(
      scope.track(new oc.gp_Pnt_3(center[0], center[1], center[2])),
      scope.track(new oc.gp_Dir_5(axis[0], axis[1], axis[2])),
    ),
  )
  return scope.track(new oc.BRepPrimAPI_MakeCylinder_3(ax2, radius, height))
}

/** A cylinder's faces by the role the primitive built them for. */
export interface CylinderFaces {
  lateral: OccShape
  // The disc at `center`, where the cylinder starts.
  bottom: OccShape
  // The disc `height` along the axis.
  top: OccShape
}

/**
 * `makeCylinder` plus its faces by role, read from the builder's own primitive
 * rather than from where they sit, so a caller can name each face by what it is.
 * The faces are tracked in `scope` and are the very faces (IsSame) of the shape.
 * @returns the shape untracked - caller owns; the faces scope-tracked.
 */
export function makeCylinderWithFaces(
  oc: OccModule,
  scope: DisposeScope,
  center: Vec3,
  axis: Vec3,
  radius: number,
  height: number,
): { shape: OccShape; faces: CylinderFaces } {
  const builder = cylinderBuilder(oc, scope, center, axis, radius, height)
  // Shape() must run before Cylinder(): embind hands back a COPY of the
  // builder's BRepPrim_Cylinder, and that copy's faces are IsSame to the solid's
  // only because Shape() already built and cached them in the original. Asked
  // first, the copy would build faces of its own that match nothing in `shape`.
  const shape = builder.Shape()
  const prim = scope.track(builder.Cylinder())
  return {
    shape,
    faces: {
      lateral: scope.track(prim.LateralFace()),
      bottom: scope.track(prim.BottomFace()),
      top: scope.track(prim.TopFace()),
    },
  }
}

/** An untracked cone/frustum: `r1` at the axis origin (`center`), `r2` at the
 *  far end, both measured from the axis. `r2 = 0` is a full cone. The shape is
 *  untracked, so the caller owns it; builder handles are scoped.
 *
 *  There is no `BRepPrim_Cone` accessor in this OCC build, so callers that need
 *  a face by role read it off the shape's surface type (the lateral face is the
 *  cone) or the primitive's own geometry. */
export function makeCone(
  oc: OccModule,
  scope: DisposeScope,
  center: Vec3,
  axis: Vec3,
  r1: number,
  r2: number,
  height: number,
): OccShape {
  const ax2 = scope.track(
    new oc.gp_Ax2_4(
      scope.track(new oc.gp_Pnt_3(center[0], center[1], center[2])),
      scope.track(new oc.gp_Dir_5(axis[0], axis[1], axis[2])),
    ),
  )
  return scope.track(new oc.BRepPrimAPI_MakeCone_3(ax2, r1, r2, height)).Shape()
}

// ─── profile -> face -> prism ───

/** A straight edge between two world points (cadquery Edge.makeLine).
 * @returns untracked - caller owns. */
export function makeLineEdge(oc: OccModule, scope: DisposeScope, start: Vec3, end: Vec3): OccShape {
  const a = scope.track(new oc.gp_Pnt_3(start[0], start[1], start[2]))
  const b = scope.track(new oc.gp_Pnt_3(end[0], end[1], end[2]))
  const builder = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(a, b))
  return builder.Edge()
}

/** A full-circle edge (ocp_make_circle + ocp_make_edge_from_circle).
 * @returns untracked - caller owns. */
export function makeCircleEdge(
  oc: OccModule,
  scope: DisposeScope,
  center: Vec3,
  normal: Vec3,
  xAxis: Vec3,
  radius: number,
): OccShape {
  const circ = makeCirc(oc, scope, center, normal, xAxis, radius)
  const builder = scope.track(new oc.BRepBuilderAPI_MakeEdge_8(circ))
  return builder.Edge()
}

/**
 * A circular or arc edge, mirroring cadquery `make_arc_edge`: a ~2pi span is a
 * full circle, otherwise a trimmed arc via GC_MakeArcOfCircle. Angles in radians.
 * @returns untracked - caller owns.
 */
export function makeArcEdge(
  oc: OccModule,
  scope: DisposeScope,
  center: Vec3,
  normal: Vec3,
  xAxis: Vec3,
  radius: number,
  angleStart: number,
  angleEnd: number,
): OccShape {
  const span = Math.abs(angleEnd - angleStart)
  if (span < 1e-6) throw new Error(`make_arc_edge: degenerate zero-span arc (span=${span})`)
  if (Math.abs(span - 2 * Math.PI) < 1e-6) {
    return makeCircleEdge(oc, scope, center, normal, xAxis, radius)
  }
  const circ = makeCirc(oc, scope, center, normal, xAxis, radius)
  const arc = scope.track(new oc.GC_MakeArcOfCircle_1(circ, angleStart, angleEnd, true))
  const trimmed = scope.track(arc.Value())
  const curve = trimmed.get()
  if (!curve) throw new Error('make_arc_edge: GC_MakeArcOfCircle produced no curve')
  // Upcast Handle_Geom_TrimmedCurve -> Handle_Geom_Curve for MakeEdge.
  const geomCurve = scope.track(new oc.Handle_Geom_Curve_2(curve))
  const builder = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(geomCurve))
  return builder.Edge()
}

/** A cubic Bezier edge from 4 control points (sketch spline -> OCC edge).
 * @returns untracked - caller owns. */
export function makeBezierEdge(oc: OccModule, scope: DisposeScope, poles: Vec3[]): OccShape {
  const arr = scope.track(new oc.TColgp_Array1OfPnt_2(1, poles.length))
  poles.forEach((p, i) => arr.SetValue(i + 1, scope.track(new oc.gp_Pnt_3(p[0], p[1], p[2]))))
  // Upcast the raw Geom_BezierCurve to a Handle_Geom_Curve for MakeEdge. The
  // Handle adopts the curve into OCC's refcount and the edge keeps it alive, so
  // the raw object must not be tracked: dispose would free it under the edge.
  const bez = new oc.Geom_BezierCurve_1(arr)
  const geomCurve = scope.track(new oc.Handle_Geom_Curve_2(bez))
  const builder = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(geomCurve))
  return builder.Edge()
}

/**
 * One B-spline edge through a C0 cubic Bezier chain.
 *
 * `poles` is the `3M + 1` chain (the fit-spline's pieces sharing each joint) and
 * `knots` the `M + 1` chord parameters. The curve is built with interior
 * multiplicity 3, which is the exact chain; each interior knot is then removed
 * once, recovering the C2 clamped spline (and CadQuery's `N + 2` poles). A
 * failed removal keeps multiplicity 3, the same geometry.
 * @returns untracked - caller owns.
 */
export function makeBSplineChainEdge(
  oc: OccModule,
  scope: DisposeScope,
  poles: Vec3[],
  knots: number[],
): OccShape {
  if (poles.length !== 3 * (knots.length - 1) + 1) {
    throw new Error(`make_bspline_chain_edge: ${poles.length} poles for ${knots.length} knots`)
  }
  const poleArr = scope.track(new oc.TColgp_Array1OfPnt_2(1, poles.length))
  poles.forEach((p, i) => poleArr.SetValue(i + 1, scope.track(new oc.gp_Pnt_3(p[0], p[1], p[2]))))
  const knotArr = scope.track(new oc.TColStd_Array1OfReal_2(1, knots.length))
  knots.forEach((u, i) => knotArr.SetValue(i + 1, u))
  const multArr = scope.track(new oc.TColStd_Array1OfInteger_2(1, knots.length))
  knots.forEach((_, i) => {
    const mult = i === 0 || i === knots.length - 1 ? 4 : 3
    multArr.SetValue(i + 1, mult)
  })
  // Adopted by the Handle at once and never tracked (see makeBezierEdge); the
  // Handle keeps it alive through the knot removal below.
  const curve = new oc.Geom_BSplineCurve_1(poleArr, knotArr, multArr, 3, false)
  const geomCurve = scope.track(new oc.Handle_Geom_Curve_2(curve))
  for (let i = 2; i < knots.length; i++) {
    // Interior knot indices are 1-based in OCC; the loop skips the first knot
    // (index 1) and the last (index knots.length).
    try {
      curve.RemoveKnot(i, 1, 1e-7)
    } catch (e) {
      swallowUnlessTrap(e)
      // A removal that cannot meet the tolerance leaves multiplicity 3: the
      // same curve, only a C0 representation. Never fail the edge for it.
    }
  }
  const builder = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(geomCurve))
  return builder.Edge()
}

/**
 * An ellipse edge. `majorAxis`/`normal` orient the ellipse frame; `a >= b` are
 * the semi-major/semi-minor radii. When `u0`/`u1` (eccentric angles, radians)
 * are given and do not span a full turn, a trimmed elliptical arc is built (the
 * sliced-ellipse case); otherwise the full closed ellipse.
 * @returns untracked - caller owns.
 */
export function makeEllipseEdge(
  oc: OccModule,
  scope: DisposeScope,
  center: Vec3,
  normal: Vec3,
  majorAxis: Vec3,
  a: number,
  b: number,
  u0?: number,
  u1?: number,
): OccShape {
  // gp_Elips_2 throws a raw Standard_ConstructionError for b > a, and the
  // bindings may not propagate it as a catchable JS error at all. Refuse the
  // degenerate input here so a sketch that flips its ellipse axes fails by name
  // instead of building a parameterized-but-wrong curve.
  if (!(a > 0) || !(b > 0) || a < b) {
    throw new Error(`make_ellipse_edge: needs a >= b > 0 (got a=${a}, b=${b})`)
  }
  const ax2 = scope.track(
    new oc.gp_Ax2_2(
      scope.track(new oc.gp_Pnt_3(center[0], center[1], center[2])),
      scope.track(new oc.gp_Dir_5(normal[0], normal[1], normal[2])),
      scope.track(new oc.gp_Dir_5(majorAxis[0], majorAxis[1], majorAxis[2])),
    ),
  )
  const elips = scope.track(new oc.gp_Elips_2(ax2, a, b))
  const isPartial =
    u0 !== undefined && u1 !== undefined && Math.abs(Math.abs(u1 - u0) - 2 * Math.PI) > 1e-9
  if (isPartial) {
    const arc = scope.track(new oc.GC_MakeArcOfEllipse_1(elips, u0 as number, u1 as number, true))
    const trimmed = scope.track(arc.Value())
    const curve = trimmed.get()
    if (!curve) throw new Error('make_ellipse_edge: GC_MakeArcOfEllipse produced no curve')
    const geomCurve = scope.track(new oc.Handle_Geom_Curve_2(curve))
    return scope.track(new oc.BRepBuilderAPI_MakeEdge_24(geomCurve)).Edge()
  }
  // Adopted by the Handle, never tracked (see makeBezierEdge).
  const ell = new oc.Geom_Ellipse_1(elips)
  const geomCurve = scope.track(new oc.Handle_Geom_Curve_2(ell))
  const builder = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(geomCurve))
  return builder.Edge()
}

function makeCirc(
  oc: OccModule,
  scope: DisposeScope,
  center: Vec3,
  normal: Vec3,
  xAxis: Vec3,
  radius: number,
): OccShape {
  const ax2 = scope.track(
    new oc.gp_Ax2_2(
      scope.track(new oc.gp_Pnt_3(center[0], center[1], center[2])),
      scope.track(new oc.gp_Dir_5(normal[0], normal[1], normal[2])),
      scope.track(new oc.gp_Dir_5(xAxis[0], xAxis[1], xAxis[2])),
    ),
  )
  return scope.track(new oc.gp_Circ_2(ax2, radius))
}

/** Number of edges in a wire/shape. */
function edgeCount(oc: OccModule, scope: DisposeScope, shape: OccShape): number {
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE),
  )
  let n = 0
  while (exp.More()) {
    n++
    exp.Next()
  }
  return n
}

/**
 * Unique B-rep vertices of a wire (deduped by topological identity, the same
 * `SubShapeDedup` the solid readers use). The explorer visits a shared vertex
 * once per owning edge, so the raw visit count is useless; the DEDUPED count is
 * the closure oracle: BRepBuilderAPI_MakeWire fuses coincident endpoints, so a
 * closed wire has exactly as many vertices as edges and an open one has one
 * more. Verified against the shipped build: a full-circle wire reads 1/1, a
 * closed square 4/4, a three-sided chain 4 vertices for 3 edges.
 */
export function wireVertexCount(oc: OccModule, scope: DisposeScope, wire: OccShape): number {
  const E = oc.TopAbs_ShapeEnum
  const exp = scope.track(new oc.TopExp_Explorer_2(wire, E.TopAbs_VERTEX, E.TopAbs_SHAPE))
  const dedup = new SubShapeDedup()
  let n = 0
  for (; exp.More(); exp.Next()) {
    const raw = scope.track(exp.Current())
    const v = scope.track(oc.TopoDS.Vertex_1(raw)) as OccSubShape
    if (dedup.add(v)) n++
  }
  return n
}

/**
 * The 3D distance at each joint of an ordered edge list, read from the edges OCC
 * actually built rather than from the uv coordinates they were asked for. This
 * is the measurement that answers "what does the KERNEL think the gap is": an
 * arc endpoint is forced onto its ideal circle, so it can sit ~1e-7..1e-6 away
 * from the joint point the solver produced, which is exactly the band
 * BRepBuilderAPI_MakeWire refuses. The uv-space counterpart is `describeProfile`
 * in kernel/profileDiagnostics.ts.
 *
 * One entry per edge: index i is the gap between edge i and edge (i+1), so the
 * final entry is the loop's closure gap. Each edge's TWO built endpoints are
 * tested and the closest pair wins: a clockwise arc is built as an increasing
 * parameter range over swapped angles, so its curve's first parameter is the
 * edge's stored END and a fixed first/last pairing would report the arc's chord
 * as a joint gap.
 */
export function wireEndpointGaps(oc: OccModule, scope: DisposeScope, edges: OccShape[]): number[] {
  const ends = edges.map((e) => {
    const ad = scope.track(new oc.BRepAdaptor_Curve_2(e))
    // gp_Pnt proxies are by-value returns; only the coordinates outlive them.
    const sp = ad.Value(ad.FirstParameter())
    const ep = ad.Value(ad.LastParameter())
    const first: Vec3 = [sp.X(), sp.Y(), sp.Z()]
    const last: Vec3 = [ep.X(), ep.Y(), ep.Z()]
    sp.delete()
    ep.delete()
    return { first, last }
  })
  const dist = (a: Vec3, b: Vec3): number =>
    Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  return ends.map((e, i) => {
    const next = ends[(i + 1) % ends.length]
    return Math.min(
      dist(e.first, next.first),
      dist(e.first, next.last),
      dist(e.last, next.first),
      dist(e.last, next.last),
    )
  })
}

/** Assemble ordered edges into a wire (BRepBuilderAPI_MakeWire), with
 *  ShapeFix_Wire gap-healing when the raw wire build fails on sub-micron joints.
 *
 *  Guards connectivity: BRepBuilderAPI_MakeWire silently drops an edge whose
 *  joint gap exceeds its confusion tolerance, and the heal fallback cannot
 *  re-attach it (ShapeFix only re-loads one wire), so the wire would collapse
 *  to a subset and the sweep/extrude would produce a wrong-shape or single-face
 *  solid while still reporting ok. We instead fail loudly: a missing edge means
 *  the joints need snapping upstream (see collectPathEdges).
 *
 *  `requireClosed` adds the check the edge count cannot make. A chain of N edges
 *  that connects head to tail but never closes the LAST joint yields a wire with
 *  all N edges and IsDone() true, so the count guard passes and the face builder
 *  happily produces a solid off an open profile. Opt in wherever the wire is a
 *  profile boundary; leave it off for a wire that is legitimately open (the
 *  sweep spine). Default off so no existing caller changes meaning. */
export function makeWire(
  oc: OccModule,
  scope: DisposeScope,
  edges: OccShape[],
  { requireClosed = false }: { requireClosed?: boolean } = {},
): OccShape {
  const builder = scope.track(new oc.BRepBuilderAPI_MakeWire_1())
  for (const e of edges) builder.Add_1(e)
  let wire: OccShape | null = null
  try {
    wire = builder.Wire()
  } catch (e) {
    swallowUnlessTrap(e)
    wire = healWireFromEdges(oc, scope, edges)
  }
  // The wire is returned UNTRACKED (the caller owns it), so a guard that throws
  // has to free it here or the rejected proxy is stranded on the heap -- and a
  // dirty feature retries the build on every edit.
  const refuse = (message: string): never => {
    scope.release(wire as OccShape)
    throw new Error(message)
  }
  const got = edgeCount(oc, scope, wire)
  if (got < edges.length) {
    refuse(
      `makeWire: only ${got} of ${edges.length} edges connected; a joint gap exceeds the kernel tolerance (snap the joints upstream)`,
    )
  }
  if (requireClosed) {
    // A closed wire has exactly one vertex per edge. MORE means a joint never
    // fused and the chain hangs open; FEWER means two non-adjacent vertices
    // fused, so the wire closes but pinches into a figure-eight. They are
    // opposite defects and lumping them under "the wire is open" sends the
    // reader looking for a gap that is not there.
    const verts = wireVertexCount(oc, scope, wire)
    if (verts > got) {
      refuse(
        `makeWire: the wire is open (${got} edges but ${verts} distinct vertices); ` +
        `its last joint never closed, so this is not a profile boundary`,
      )
    }
    if (verts < got) {
      refuse(
        `makeWire: the wire is pinched (${got} edges sharing only ${verts} distinct vertices); ` +
        `it touches itself, so it does not bound a single region`,
      )
    }
  }
  return wire
}

/** Gap-closing tolerance for ShapeFix_Wire healing.  Spine joints are snapped to
 *  the arc's exact endpoints upstream (collectPathEdges), so a built wire's
 *  residual gaps are at solver precision (~1e-6) and this heal only tidies them.
 *  Large enough to absorb that, small enough not to merge distinct vertices on
 *  short edges.  Spine joints are typically several units apart. */
const WIRE_HEAL_TOL = 0.01

/**
 * Best-effort heal of a set of edges into one wire via ShapeFix_Wire. NOTE: the
 * current bindings only expose Load_1 (one wire), so this cannot re-attach edges
 * that BRepBuilderAPI_MakeWire already rejected; makeWire's connectivity guard
 * catches the resulting drop. Effective only when the edges already (nearly)
 * connect.
 */
function healWireFromEdges(oc: OccModule, scope: DisposeScope, edges: OccShape[]): OccShape {
  const sfw = scope.track(new oc.ShapeFix_Wire_1())
  for (const e of edges) {
    const singleBuilder = scope.track(new oc.BRepBuilderAPI_MakeWire_1())
    singleBuilder.Add_1(e)
    // Wire() is a by-value shape the fixer copies on Load: drop it right after.
    const w = singleBuilder.Wire()
    try {
      sfw.Load_1(w)
    } finally {
      w.delete()
    }
  }
  sfw.SetPrecision(WIRE_HEAL_TOL)
  sfw.FixReorder_1(false)
  sfw.FixConnected_1(WIRE_HEAL_TOL)
  sfw.Perform(noProgress(oc))
  return sfw.Wire()
}

/**
 * Run ShapeFix_Wire on an existing wire to close gaps at joints
 * (FixReorder + FixConnected). Use when the wire may have been built successfully
 * but carries endpoint imprecision that can destabilize downstream
 * operations (e.g. MakePipeShell).
 * @returns untracked - caller owns.
 */
export function healWire(oc: OccModule, scope: DisposeScope, wire: OccShape): OccShape {
  const sfw = scope.track(new oc.ShapeFix_Wire_1())
  sfw.Load_1(wire)
  sfw.SetPrecision(WIRE_HEAL_TOL)
  sfw.FixReorder_1(false)
  sfw.FixConnected_1(WIRE_HEAL_TOL)
  sfw.Perform(noProgress(oc))
  return sfw.Wire()
}

/**
 * Planar face from an outer wire (+ optional hole wires), with the same
 * ShapeFix_Face.FixOrientation pass as `ocp_make_face_from_wire` so the face
 * normal sign matches Python. Hole wires are added with MakeFace.Add before the
 * orientation fix, mirroring the Python builder's `Add` loop.
 * @returns untracked - caller owns.
 */
export function makeFaceFromWire(
  oc: OccModule,
  scope: DisposeScope,
  outerWire: OccShape,
  holeWires: OccShape[] = [],
): OccShape {
  const builder = scope.track(new oc.BRepBuilderAPI_MakeFace_15(outerWire, true))
  // onlyPlane=true makes OCC refuse a non-coplanar wire by leaving the builder
  // not-done. Nobody read that: `Face()` on a not-done builder does not throw in
  // this build, it hands back a NULL shape, which then travels all the way into
  // the prism as a silently wrong (or empty) body. Same check the sibling
  // edge-profile builder in features/edgeProfile.ts already makes.
  if (!builder.IsDone()) {
    throw new Error(
      `makeFaceFromWire: the outer wire (${edgeCount(oc, scope, outerWire)} edges, ` +
      `${wireVertexCount(oc, scope, outerWire)} vertices) does not bound a planar face`,
    )
  }
  // No IsDone() check per hole: BRepLib_MakeFace::Add(W) ends with an
  // unconditional `myError = BRepLib_FaceDone; Done();`, so the builder reports
  // done however bad the wire was. A rejected hole has to be caught by
  // validating the wire before adding it, not by asking the builder afterwards.
  for (const hw of holeWires) builder.Add(hw)
  // The pre-fix raw face is fully consumed by the ShapeFix pass (the fixed face
  // shares its TShapes), so free it immediately instead of stranding one proxy
  // per profile build on the heap.
  const raw = builder.Face()
  try {
    const fixer = scope.track(new oc.ShapeFix_Face_2(raw))
    fixer.FixOrientation_1()
    fixer.Perform(noProgress(oc))
    return fixer.Face()
  } finally {
    raw.delete()
  }
}

/** Linear extrusion of a face along direction * distance (ocp_make_prism, Copy=True).
 * @returns untracked - caller owns. */
export function makePrism(
  oc: OccModule,
  scope: DisposeScope,
  face: OccShape,
  direction: Vec3,
  distance: number,
): OccShape {
  if (distance === 0) throw new Error('extrude distance must be non-zero')
  const vec = scope.track(
    new oc.gp_Vec_4(direction[0] * distance, direction[1] * distance, direction[2] * distance),
  )
  const builder = scope.track(new oc.BRepPrimAPI_MakePrism_1(face, vec, true, true))
  return builder.Shape()
}

// ─── tessellation primitive ───

/**
 * BRepMesh_IncrementalMesh on a shape, matching cadquery's `Shape.mesh`:
 * `BRepMesh_IncrementalMesh(shape, tol, True, angTol)` -- isRelative=True,
 * parallel defaulting False.
 *
 * Callers mesh face-by-face, and should keep doing so. Not because isRelative
 * scales the deflection with the meshed shape's size: it does not (OCC derives
 * it per sub-shape, so a shape-level call triangulates identically, verified
 * node-for-node on a compound whose faces differ in size by three orders of
 * magnitude). The real reason is peak memory: one shape-level call builds a
 * meshing context spanning every face at once. On a 3468-face import that
 * raised the emscripten heap high-water mark from 77 to 191 MiB to buy ~5% wall
 * time, the wrong trade for a kernel whose large-import failure mode is running
 * out of heap.
 *
 * The mesher object is deleted immediately: it is needed only for its
 * constructor side effect (the triangulation is stored on the face's TShape and
 * outlives it), and tracking one per face left thousands live for the walk.
 */
function meshShape(
  oc: OccModule,
  shape: OccShape,
  linearDeflection: number,
  angularDeflection: number,
): void {
  new oc.BRepMesh_IncrementalMesh_2(shape, linearDeflection, true, angularDeflection, false).delete()
}

interface FaceTessellation {
  // Per-face vertices in world coordinates (location transform applied).
  vertices: Vec3[]
  // Triangles as 0-based indices into `vertices`, winding fixed for orientation.
  triangles: [number, number, number][]
}

/**
 * Replicate cadquery `Face.tessellate(linear, angular)` for a single face:
 * mesh it, read its `Poly_Triangulation`, transform nodes by the location, and
 * emit triangles with REVERSED-orientation winding flipped -- node-for-node, so
 * the assembled mesh matches Python's. Returns empty when the face has no
 * triangulation.
 *
 * The read is one `OversolvedMesh.FaceTriangulation` call (r3 build helper)
 * that does the location transform and the winding flip in C++ and hands back
 * JS-owned typed-array copies, so no per-node or per-triangle proxy is made and
 * nothing is left on the WASM heap. It used to be six embind crossings per node
 * and five per triangle, each allocating a proxy that had to be deleted
 * eagerly; faceTriangulationReal.test.ts keeps that reader as the reference and
 * pins the two equal bit for bit.
 */
export function tessellateFace(
  oc: OccModule,
  _scope: DisposeScope,
  face: OccShape,
  linearDeflection: number,
  angularDeflection: number,
): FaceTessellation {
  timePhase('mesh.mesher', () => meshShape(oc, face, linearDeflection, angularDeflection))
  const read = oc.OversolvedMesh.FaceTriangulation(face)
  if (read === null) return { vertices: [], triangles: [] }
  const { nodes, triangles: corners } = read
  const vertices: Vec3[] = new Array(nodes.length / 3)
  for (let i = 0, j = 0; j < nodes.length; i++, j += 3) vertices[i] = [nodes[j], nodes[j + 1], nodes[j + 2]]
  const triangles: [number, number, number][] = new Array(corners.length / 3)
  for (let i = 0, j = 0; j < corners.length; i++, j += 3) triangles[i] = [corners[j], corners[j + 1], corners[j + 2]]
  return { vertices, triangles }
}

// ─── face geometry readers ───

// The face/edge restriction vocabulary lives in a leaf module so the document
// loader can read it without pulling the OCC adapter; re-exported here for the
// existing kernel consumers.
export {
  FACE_RESTRICTION_TYPES, isEdgeRestriction, isFaceRestriction,
  type SurfaceType,
} from '@/kernel/faceTypes'

export function isVertexRestriction(tr: string | null): boolean {
  return tr === 'vertex'
}

/** The GeomAbs_SurfaceType enum mapping, factored so every reader of an adaptor
 *  shares one copy (`faceSurfaceType` and `faceSurfaceTypeAndNormal` both call
 *  it). A surface type outside the six modelled kinds collapses to 'face'. */
function surfaceTypeOf(oc: OccModule, adaptor: OccSurfaceAdaptor): SurfaceType {
  const t = adaptor.GetType().value
  if (t === oc.GeomAbs_SurfaceType.GeomAbs_Plane.value) return 'flatface'
  if (t === oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value) return 'cylinderface'
  if (t === oc.GeomAbs_SurfaceType.GeomAbs_Cone.value) return 'coneface'
  if (t === oc.GeomAbs_SurfaceType.GeomAbs_Sphere.value) return 'sphereface'
  if (t === oc.GeomAbs_SurfaceType.GeomAbs_Torus.value) return 'torusface'
  return 'face'
}

/** The outward normal read off an adaptor the caller already built, with the
 *  single `IsNormalDefined` refusal every normal reader shares. The REVERSED
 *  sign flip and the throw message are pinned by primitivesReal.test.ts. */
function normalFromAdaptor(oc: OccModule, scope: DisposeScope, adaptor: OccSurfaceAdaptor, face: OccShape): Vec3 {
  const u = (adaptor.FirstUParameter() + adaptor.LastUParameter()) / 2
  const v = (adaptor.FirstVParameter() + adaptor.LastVParameter()) / 2
  const props = scope.track(new oc.BRepLProp_SLProps_1(adaptor, u, v, 1, 1e-9))
  if (!props.IsNormalDefined()) {
    const kind = adaptor.GetType().value
    throw new Error(`faceNormal: normal is not defined at the UV midpoint (surface type ${kind})`)
  }
  const n = props.Normal()
  const sign = isReversed(oc, face) ? -1 : 1
  const out: Vec3 = [n.X() * sign, n.Y() * sign, n.Z() * sign]
  n.delete()
  return out
}

export function faceSurfaceType(oc: OccModule, scope: DisposeScope, face: OccShape): SurfaceType {
  return surfaceTypeOf(oc, scope.track(new oc.BRepAdaptor_Surface_2(face, true)))
}

/**
 * Surface type + outward normal from ONE BRepAdaptor_Surface. `faceSortKey`
 * wants both for every face of a shape, and building the adaptor twice per face
 * was the largest single term in the face-pick cost (M45). `faceNormal` and
 * `faceSurfaceType` stay as they are for the callers that want one.
 */
export function faceSurfaceTypeAndNormal(
  oc: OccModule, scope: DisposeScope, face: OccShape,
): { surfaceType: SurfaceType; normal: Vec3 } {
  const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
  return { surfaceType: surfaceTypeOf(oc, adaptor), normal: normalFromAdaptor(oc, scope, adaptor, face) }
}

export function faceCentroid(oc: OccModule, scope: DisposeScope, face: OccShape): Vec3 {
  return surfaceCentroidOf(oc, scope, face)
}

export function faceArea(oc: OccModule, scope: DisposeScope, face: OccShape): number {
  return surfaceAreaOf(oc, scope, face)
}

/**
 * Centre of mass of a solid. The volume integral (not the vertex hull) so the
 * split-sibling ordering key in `features/partSplit.ts` follows where the
 * material actually is, which is what makes it survive a resize of the parent.
 */
export function solidCentroid(oc: OccModule, scope: DisposeScope, solid: OccShape): Vec3 {
  return volumeCentroidOf(oc, scope, solid)
}

/** An axis-aligned bounding box read: the corners, their centre and the diagonal. */
export interface ShapeBndBox {
  min: Vec3
  max: Vec3
  centre: Vec3
  diagonal: number
}

/**
 * The shape's axis-aligned bounding box via `BRepBndLib.Add`, the cheap bound
 * (each sub-shape's own tolerance is folded in). Not the measure path: the
 * oracle's bbox is `faceBounds.shapeBbox`, which keeps a face's exact extremes.
 * This one sizes tools that only have to be comfortably larger than the body.
 */
export function shapeBndBox(oc: OccModule, scope: DisposeScope, shape: OccShape): ShapeBndBox {
  const box = scope.track(new oc.Bnd_Box_1())
  oc.BRepBndLib.Add(shape, box, false)
  const min: Vec3 = [box.GetXMin(), box.GetYMin(), box.GetZMin()]
  const max: Vec3 = [box.GetXMax(), box.GetYMax(), box.GetZMax()]
  return {
    min,
    max,
    centre: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    diagonal: Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]),
  }
}

/** The bounding box diagonal, the scale a tool box is sized against. */
export function bboxDiagonal(oc: OccModule, scope: DisposeScope, shape: OccShape): number {
  return shapeBndBox(oc, scope, shape).diagonal
}

/**
 * Cylinder axis direction from the V-derivative at the UV mid-point. For a
 * `gp_Cylinder` the V parameter runs along the axis, so dv is the axis
 * direction (unnormalised). Returns null for non-cylinder faces or when the
 * dv vector is degenerate.
 *
 * The kernel reads this through `readFaceFacts` (faceFacts.ts) now; this
 * per-face reader stays as the definition the bulk read is pinned against in
 * faceFactsReal.test.ts.
 */
export function faceCylinderAxis(oc: OccModule, scope: DisposeScope, face: OccShape): Vec3 | null {
  const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
  if (adaptor.GetType().value !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value) return null
  const u = (adaptor.FirstUParameter() + adaptor.LastUParameter()) / 2
  const v = (adaptor.FirstVParameter() + adaptor.LastVParameter()) / 2
  const p = scope.track(new oc.gp_Pnt_1())
  const du = scope.track(new oc.gp_Vec_1())
  const dv = scope.track(new oc.gp_Vec_1())
  adaptor.D1(u, v, p, du, dv)
  const x = dv.X()
  const y = dv.Y()
  const z = dv.Z()
  const len = Math.sqrt(x * x + y * y + z * z)
  if (len < 1e-12) return null
  return [x / len, y / len, z / len]
}

function isReversed(oc: OccModule, face: OccShape): boolean {
  return (face as OccOrientedShape).Orientation_1().value === oc.TopAbs_Orientation.TopAbs_REVERSED.value
}

/**
 * Face normal at the UV-domain midpoint, oriented outward (flipped when the
 * face is REVERSED), matching `_compute_face_normal` + cadquery's
 * orientation-aware normal. Verified sign-for-sign against the Python box.
 */
export function faceNormal(oc: OccModule, scope: DisposeScope, face: OccShape): Vec3 {
  return normalFromAdaptor(oc, scope, scope.track(new oc.BRepAdaptor_Surface_2(face, true)), face)
}

/**
 * A curved face's analytic rotation frame: the axis a cylinder/cone/torus
 * turns about (a sphere has no axis) and a point ON that axis, read directly
 * off the adaptor's analytic surface. This is deliberately NOT `faceNormal`:
 * a cylinder's normal is radial, not axial, and an anchor that mates on the
 * normal aligns two radial vectors instead of coinciding two axes. See
 * `faceSurfaceFrame`.
 */
export interface SurfaceFrame {
  axis: Vec3
  origin: Vec3
  radius?: number
  // A cone's half angle from its axis, in radians.
  semi_angle?: number
  // A torus's tube radius; `radius` is its major radius.
  minor_radius?: number
}

/**
 * Read a curved face's analytic rotation axis + a point on it, straight off
 * `BRepAdaptor_Surface`'s typed surface accessor. Returns null for a plane
 * (the caller already has the right axis: the face normal) and for any
 * surface class without a dedicated reader (B-spline, Bezier, ...). Never
 * falls back to `faceNormal`: a wrong axis is worse than no anchor, so an
 * unreadable surface yields no frame and the caller must not emit an anchor
 * for it (see `extractBodyAnchors`).
 */
export function faceSurfaceFrame(oc: OccModule, scope: DisposeScope, face: OccShape): SurfaceFrame | null {
  const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
  const t = adaptor.GetType().value
  const S = oc.GeomAbs_SurfaceType
  if (t === S.GeomAbs_Cylinder.value) {
    const cyl = scope.track(adaptor.Cylinder())
    // Every accessor below returns a fresh by-value gp_* proxy; read the
    // components, drop the proxies, keep the numbers.
    const axis = cyl.Axis()
    const dir = axis.Direction()
    const pos = cyl.Position()
    const loc = pos.Location()
    const out: SurfaceFrame = {
      axis: [dir.X(), dir.Y(), dir.Z()],
      origin: [loc.X(), loc.Y(), loc.Z()],
      radius: cyl.Radius(),
    }
    loc.delete()
    pos.delete()
    dir.delete()
    axis.delete()
    return out
  }
  if (t === S.GeomAbs_Cone.value) {
    const cone = scope.track(adaptor.Cone())
    const axis = cone.Axis()
    const dir = axis.Direction()
    const pos = cone.Position()
    const loc = pos.Location()
    const out: SurfaceFrame = {
      axis: [dir.X(), dir.Y(), dir.Z()],
      origin: [loc.X(), loc.Y(), loc.Z()],
      radius: cone.RefRadius(),
      // OCC signs the angle by which way the radius runs along the axis (a
      // cone that narrows reads negative); the half angle is a magnitude.
      semi_angle: Math.abs(cone.SemiAngle()),
    }
    loc.delete()
    pos.delete()
    dir.delete()
    axis.delete()
    return out
  }
  if (t === S.GeomAbs_Sphere.value) {
    const sph = scope.track(adaptor.Sphere())
    const pos = sph.Position()
    const loc = pos.Location()
    const out: SurfaceFrame = {
      axis: [0, 0, 1],  // a sphere has no rotation axis; [0,0,1] is a convention only
      origin: [loc.X(), loc.Y(), loc.Z()],
      radius: sph.Radius(),
    }
    loc.delete()
    pos.delete()
    return out
  }
  if (t === S.GeomAbs_Torus.value) {
    const tor = scope.track(adaptor.Torus())
    const axis = tor.Axis()
    const dir = axis.Direction()
    const pos = tor.Position()
    const loc = pos.Location()
    const out: SurfaceFrame = {
      axis: [dir.X(), dir.Y(), dir.Z()],
      origin: [loc.X(), loc.Y(), loc.Z()],
      radius: tor.MajorRadius(),
      minor_radius: tor.MinorRadius(),
    }
    loc.delete()
    pos.delete()
    dir.delete()
    axis.delete()
    return out
  }
  return null
}

/** Axial coordinates relative to a surface frame origin along its axis. */
export interface FaceAxialRange {
  lo: number
  hi: number
}

/**
 * The axial coordinate range of a cylinder, cone or torus face, read from the
 * face-restricted adaptor's own V range. `restriction=true` is what bounds the
 * adaptor to the face instead of the surface's natural domain (an extrusion's
 * infinite V range). A cylinder's V is the axial distance; a cone's V runs
 * along the generatrix, so its axial projection is V * cos(semi-angle); a
 * torus's axial coordinate is minor * sin(V), whose interior extrema at
 * +/-pi/2 + 2k*pi must be checked as well as the interval ends. Null for a
 * plane, sphere or non-analytic surface, which have no axial coordinate.
 */
export function faceAxialRange(oc: OccModule, scope: DisposeScope, face: OccShape): FaceAxialRange | null {
  const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
  const t = adaptor.GetType().value
  const S = oc.GeomAbs_SurfaceType
  const v0 = adaptor.FirstVParameter()
  const v1 = adaptor.LastVParameter()
  if (t === S.GeomAbs_Cylinder.value) return { lo: v0, hi: v1 }
  if (t === S.GeomAbs_Cone.value) {
    const cone = scope.track(adaptor.Cone())
    // cos is even, so the SemiAngle sign does not affect the axial projection.
    const cos = Math.cos(Math.abs(cone.SemiAngle()))
    return { lo: v0 * cos, hi: v1 * cos }
  }
  if (t === S.GeomAbs_Torus.value) {
    const torus = scope.track(adaptor.Torus())
    const minor = torus.MinorRadius()
    const turn = 2 * Math.PI
    if (v1 - v0 >= turn) return { lo: -minor, hi: minor }
    const at = (v: number): number => minor * Math.sin(v)
    let lo = Math.min(at(v0), at(v1))
    let hi = Math.max(at(v0), at(v1))
    const kFirst = Math.floor((v0 - Math.PI / 2) / turn) - 1
    const kLast = Math.ceil((v1 - Math.PI / 2) / turn) + 1
    for (let k = kFirst; k <= kLast; k++) {
      for (const base of [Math.PI / 2, -Math.PI / 2]) {
        const v = base + k * turn
        if (v < v0 || v > v1) continue
        const axial = at(v)
        if (axial < lo) lo = axial
        if (axial > hi) hi = axial
      }
    }
    return { lo, hi }
  }
  return null
}

/**
 * A cylinder face's X direction: the radial direction its U=0 seam sits on.
 * Two coaxial faces with different X directions carry their pcurves in
 * different u ranges, so UnifySameDomain cannot fold the boundary between them.
 *
 * Deliberately separate from `faceSurfaceFrame`: the bulk reader
 * (`OversolvedFaceFacts`) has no x slot, and adding one would rebuild the OCC
 * helper for a value only the seam pass wants. Null for a non-cylinder face.
 */
export function faceCylinderXDirection(oc: OccModule, scope: DisposeScope, face: OccShape): Vec3 | null {
  const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
  if (adaptor.GetType().value !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value) return null
  const cyl = scope.track(adaptor.Cylinder())
  const pos = cyl.Position()
  const xd = pos.XDirection()
  const out: Vec3 = [xd.X(), xd.Y(), xd.Z()]
  xd.delete()
  pos.delete()
  return out
}

// ─── edge / vertex geometry readers ───

const TWO_PI = 2 * Math.PI
// Sort-key quantisation only; exact banker's-rounding parity with Python's
// round() is unnecessary because the values compared are well-separated.
export const round6 = (x: number): number => Math.round(x * 1e6) / 1e6

const MID_TANGENT_MIN_LENGTH = 1e-12

/**
 * The spline's tangent at its parameter midpoint, a unit vector in the
 * edge's start-to-end direction. Central difference with a span-scaled step:
 * h = min(max(|span| * 1e-4, 1e-9), |span| / 2), so both samples stay inside
 * the edge even for a reversed parameter range (u1 < u0). The difference is
 * oriented along start to end separately from the increasing-u step. A zero
 * span or an almost-cancelling difference returns null.
 */
function splineMidTangent(
  ad: OccCurveAdaptor,
  u0: number,
  u1: number,
): Vec3 | null {
  const span = u1 - u0
  const absSpan = Math.abs(span)
  if (!(absSpan > 0)) return null
  const h = Math.min(Math.max(absSpan * 1e-4, 1e-9), absSpan / 2)
  const um = (u0 + u1) / 2
  const before = ad.Value(um - h)
  const after = ad.Value(um + h)
  const sign = span >= 0 ? 1 : -1
  const d: Vec3 = [
    (after.X() - before.X()) * sign,
    (after.Y() - before.Y()) * sign,
    (after.Z() - before.Z()) * sign,
  ]
  before.delete()
  after.delete()
  const len = Math.hypot(d[0], d[1], d[2])
  if (len < MID_TANGENT_MIN_LENGTH) return null
  return [d[0] / len, d[1] / len, d[2] / len]
}

/** Mirror of `edge_to_geom_dict`: (geometry, deterministic sort key) for an edge.
 *  The optional spline limits exist for the depth-cap pin; production callers
 *  take the adaptive helper's defaults. */
export function edgeToGeom(
  oc: OccModule,
  scope: DisposeScope,
  edge: OccShape,
  splineLimits?: SplineBoundsLimits,
): { ed: EdgeData; sortKey: EdgeSortKey } {
  const ad = scope.track(new oc.BRepAdaptor_Curve_2(edge))
  const t = ad.GetType().value
  const u0 = ad.FirstParameter()
  const u1 = ad.LastParameter()

  if (t === oc.GeomAbs_CurveType.GeomAbs_Line.value) {
    const sp = ad.Value(u0)
    const ep = ad.Value(u1)
    const s: Vec3 = [sp.X(), sp.Y(), sp.Z()]
    const e: Vec3 = [ep.X(), ep.Y(), ep.Z()]
    sp.delete()
    ep.delete()
    // type_order 0 keeps straight edges before curved (fillet-arc-stable indices).
    return {
      ed: { kind: 'line', start: s, end: e },
      sortKey: [0, 'line', round6(s[0]), round6(s[1]), round6(s[2]), round6(e[0]), round6(e[1]), round6(e[2])],
    }
  }

  if (t === oc.GeomAbs_CurveType.GeomAbs_Circle.value) {
    const circ = scope.track(ad.Circle())
    // Location/Axis/XAxis each hand back a fresh by-value proxy: read the
    // components, drop the proxies, keep the numbers.
    const c = circ.Location()
    const ax1 = circ.Axis()
    const axis = ax1.Direction()
    const xax1 = circ.XAxis()
    const xdir = xax1.Direction()
    const radius = circ.Radius()
    const center: Vec3 = [c.X(), c.Y(), c.Z()]
    const ax: Vec3 = [axis.X(), axis.Y(), axis.Z()]
    const xd: Vec3 = [xdir.X(), xdir.Y(), xdir.Z()]
    axis.delete()
    ax1.delete()
    xdir.delete()
    xax1.delete()
    c.delete()
    const span = u1 - u0
    const isFull = Math.abs(Math.abs(span) - TWO_PI) < CIRCLE_SPAN_TOL || Math.abs(span) < CIRCLE_SPAN_TOL
    const kind: 'circle' | 'arc' = isFull ? 'circle' : 'arc'
    return {
      ed: { kind, center, radius, axis: ax, x_axis: xd, angle_start: u0, angle_end: u1 },
      // x_axis breaks the tie between the two semicircle halves OCC makes for a
      // full circle (same center/radius/span) so their order is stable.
      sortKey: [1, kind, round6(center[0]), round6(center[1]), round6(center[2]), round6(radius), round6(u0), round6(u1), round6(xd[0]), round6(xd[1]), round6(xd[2])],
    }
  }

  if (t === oc.GeomAbs_CurveType.GeomAbs_Ellipse.value) {
    // First-class elliptical edge. The matching `edgeGeometryHash` ellipse
    // branch keeps distinct ellipses on distinct fingerprints (the parity
    // baseline); see edgeGeomHashCoupling.test.ts.
    const el = scope.track(ad.Ellipse())
    const c = el.Location()
    const ax1 = el.Axis()
    const axis = ax1.Direction()
    const xax1 = el.XAxis()
    const xdir = xax1.Direction()
    const a = el.MajorRadius()
    const b = el.MinorRadius()
    const center: Vec3 = [c.X(), c.Y(), c.Z()]
    const ax: Vec3 = [axis.X(), axis.Y(), axis.Z()]
    const xd: Vec3 = [xdir.X(), xdir.Y(), xdir.Z()]
    axis.delete()
    ax1.delete()
    xdir.delete()
    xax1.delete()
    c.delete()
    return {
      ed: { kind: 'ellipse', center, a, b, axis: ax, x_axis: xd, angle_start: u0, angle_end: u1 },
      // u0/u1 distinguish a partial elliptical arc from a full ellipse and keep
      // two arcs of the same conic on distinct sort keys and fingerprints (mirrors the arc arm).
      sortKey: [1, 'ellipse', round6(center[0]), round6(center[1]), round6(center[2]), round6(a), round6(b), round6(u0), round6(u1), round6(xd[0]), round6(xd[1]), round6(xd[2])],
    }
  }

  // Fallback: sample the curve into a polyline (matches the Python spline arm;
  // NURBS curve_data extraction is a geom_hash concern deferred to 2c).
  const N = 32
  const points: Vec3[] = []
  for (let i = 0; i <= N; i++) {
    const u = u0 + ((u1 - u0) * i) / N
    const p = ad.Value(u)
    points.push([p.X(), p.Y(), p.Z()])
    p.delete()
  }
  // The exact parameter midpoint, independent of the polyline's sampling and
  // of the render mesh that later replaces `points` for the overlay.
  const midP = ad.Value((u0 + u1) / 2)
  const midpoint: Vec3 = [midP.X(), midP.Y(), midP.Z()]
  midP.delete()
  const midTangent = splineMidTangent(ad, u0, u1)
  const bounds = adaptiveCurveBounds(ad, u0, u1, splineLimits)
  return {
    ed: {
      kind: 'spline',
      points,
      midpoint,
      ...(midTangent !== null ? { midTangent } : {}),
      ...(bounds !== null ? { bounds } : {}),
    },
    sortKey: [1, 'spline', round6(midpoint[0]), round6(midpoint[1]), round6(midpoint[2]), 0, 0, 0],
  }
}

/** Unique edges of a solid (deduped by topological identity), with geometry + sort key. */
export function readSolidEdges(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
): { ed: EdgeData; sortKey: EdgeSortKey; canon: number; rep?: Vec3 }[] {
  const E = oc.TopAbs_ShapeEnum
  const exp = scope.track(new oc.TopExp_Explorer_2(solid, E.TopAbs_EDGE, E.TopAbs_SHAPE))
  const dedup = new SubShapeDedup()
  const uniq: { edge: OccSubShape; canon: number }[] = []
  // The position in the canonical edge order (occ/partNames.ts), which counts
  // degenerated edges even though they are skipped here.
  let canon = 0
  for (; exp.More(); exp.Next()) {
    const raw = scope.track(exp.Current())
    const edge = scope.track(oc.TopoDS.Edge_1(raw)) as OccSubShape
    if (!dedup.add(edge)) continue
    const at = canon++
    if (oc.BRep_Tool.Degenerated?.(edge)) continue
    uniq.push({ edge, canon: at })
  }
  const raw = uniq.map(({ edge, canon: at }) => {
    const { ed, sortKey } = edgeToGeom(oc, scope, edge)
    // The spline representative point is the B-rep parameter midpoint, which
    // survives the mesher polyline replacing `points` below. Identification
    // must read the B-rep alone (the metadata pass is unmeshed), and this
    // point feeds the `cls_*` classifier, so it cannot depend on whether a
    // render mesh happens to be present.
    const rep = ed.kind === 'spline' ? (ed.midpoint ?? ed.points[Math.floor(ed.points.length / 2)]) : undefined
    return { ed, sortKey, canon: at, rep }
  })
  // A spline edge is drawn from the polyline BRepMesh already stored on an
  // adjacent face, so the overlay follows the face boundary point for point.
  // The fallback in `edgeToGeom` steps a fixed 32 parameters, which a swept
  // helix (4 knots per turn) turns into ~5 straight segments per turn. Faces
  // carry the mesher's deflection; their polygons are the right density.
  const splineAt: number[] = []
  raw.forEach((r, i) => { if (r.ed.kind === 'spline') splineAt.push(i) })
  if (splineAt.length > 0) {
    const edgeIndex = new SubShapeIndexMap()
    uniq.forEach(({ edge }, i) => edgeIndex.set(edge, i))
    const polylines: (Vec3[] | null)[] = uniq.map(() => null)
    readMeshedEdgePolylines(oc, scope, solid, edgeIndex, splineAt, polylines)
    raw.forEach((r, i) => {
      const meshed = polylines[i]
      if (meshed === null || r.ed.kind !== 'spline') return
      // The mesher polyline replaces `points` for the edge overlay only. Select
      // predicates read the published exact midpoint/midTangent/bounds, and the
      // anchors mate-anchor-axial-brep changes read axial_lo/axial_hi, so no
      // predicate or anchor may read `points`; geometry hashes still read it
      // until drop-geometry-hashes.
      r.ed.points = orientLikeSample(meshed, r.ed.points)
    })
  }
  return raw
}

/**
 * Fill `out` with the polyline BRepMesh stored for each wanted edge on the
 * triangulation of one of its adjacent faces (`BRep_Tool::PolygonOnTriangulation`).
 * A body that has not been meshed yet leaves every entry null; the caller keeps
 * its own sampler fallback then. The polygon stores 1-based node indices into
 * the face triangulation, so applying the face location to those nodes yields
 * points the render mesh shares exactly.
 */
function readMeshedEdgePolylines(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  edgeIndex: SubShapeIndexMap,
  wanted: readonly number[],
  out: (Vec3[] | null)[],
): void {
  const want = new Set(wanted)
  let pending = want.size
  const E = oc.TopAbs_ShapeEnum
  const fexp = scope.track(new oc.TopExp_Explorer_2(solid, E.TopAbs_FACE, E.TopAbs_SHAPE))
  for (; fexp.More() && pending > 0; fexp.Next()) {
    const face = scope.track(oc.TopoDS.Face_1(fexp.Current()))
    const loc = scope.track(new oc.TopLoc_Location_1())
    const triHandle = scope.track(oc.BRep_Tool.Triangulation(face, loc, MESH_PURPOSE_NONE))
    if (triHandle.IsNull()) continue
    const tri = triHandle.get()
    if (!tri) continue
    const trsf = scope.track(loc.Transformation())
    const eexp = scope.track(new oc.TopExp_Explorer_2(face, E.TopAbs_EDGE, E.TopAbs_SHAPE))
    for (; eexp.More() && pending > 0; eexp.Next()) {
      const edge = scope.track(oc.TopoDS.Edge_1(eexp.Current())) as OccSubShape
      const at = edgeIndex.get(edge)
      if (at < 0 || !want.has(at) || out[at] !== null) continue
      const polyHandle = scope.track(oc.BRep_Tool.PolygonOnTriangulation_1(edge, triHandle, loc))
      if (polyHandle.IsNull()) continue
      const poly = polyHandle.get()
      if (!poly) continue
      const count = poly.NbNodes()
      if (count < 2) continue
      const nodes = scope.track(poly.Nodes())
      const points: Vec3[] = []
      for (let i = nodes.Lower(); i <= nodes.Upper(); i++) {
        const node = tri.Node(nodes.Value(i))
        node.Transform(trsf)
        points.push([node.X(), node.Y(), node.Z()])
        node.delete()
      }
      out[at] = points
      pending--
    }
  }
}

/** Reverse a mesher polyline that runs against the edge's own parameter
 *  direction, so the endpoints the bundle publishes keep their meaning. */
function orientLikeSample(points: Vec3[], sample: Vec3[]): Vec3[] {
  if (points.length < 2 || sample.length < 2) return points
  const first = points[0]
  const last = points[points.length - 1]
  const start = sample[0]
  const toStart = (p: Vec3) => (p[0] - start[0]) ** 2 + (p[1] - start[1]) ** 2 + (p[2] - start[2]) ** 2
  return toStart(first) <= toStart(last) ? points : [...points].reverse()
}

/** Unique B-rep vertices of a solid (deduped by topological identity). */
export function readSolidVertices(oc: OccModule, scope: DisposeScope, solid: OccShape): Vec3[] {
  const E = oc.TopAbs_ShapeEnum
  const exp = scope.track(new oc.TopExp_Explorer_2(solid, E.TopAbs_VERTEX, E.TopAbs_SHAPE))
  const dedup = new SubShapeDedup()
  const out: Vec3[] = []
  for (; exp.More(); exp.Next()) {
    const raw = scope.track(exp.Current())
    const v = scope.track(oc.TopoDS.Vertex_1(raw)) as OccSubShape
    if (!dedup.add(v)) continue
    const p = oc.BRep_Tool.Pnt(v)
    out.push([p.X(), p.Y(), p.Z()])
    p.delete()
  }
  return out
}

/**
 * Sample points along every edge of a solid, for a mesh-free bounding box.
 * Straight edges contribute only their endpoints; curved edges are sampled at
 * `samplesPerEdge` interior+boundary parameters via `BRepAdaptor_Curve.Value`
 * (the same adaptor the spline arm of `edgeToGeom` already drives). This lets a
 * cylinder's circular edges carry its full diameter into the AABB with no
 * triangulation, so `cls_*` classification never depends on the render mesh.
 */
export function readEdgeSamplePoints(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  samplesPerEdge: number,
): Vec3[] {
  const E = oc.TopAbs_ShapeEnum
  const exp = scope.track(new oc.TopExp_Explorer_2(solid, E.TopAbs_EDGE, E.TopAbs_SHAPE))
  const dedup = new SubShapeDedup()
  const out: Vec3[] = []
  for (; exp.More(); exp.Next()) {
    const raw = scope.track(exp.Current())
    const edge = scope.track(oc.TopoDS.Edge_1(raw)) as OccSubShape
    if (!dedup.add(edge)) continue
    if (oc.BRep_Tool.Degenerated?.(edge)) continue
    const ad = scope.track(new oc.BRepAdaptor_Curve_2(edge))
    const isLine = ad.GetType().value === oc.GeomAbs_CurveType.GeomAbs_Line.value
    const u0 = ad.FirstParameter()
    const u1 = ad.LastParameter()
    const segments = isLine ? 1 : Math.max(1, samplesPerEdge)  // lines: endpoints only
    for (let i = 0; i <= segments; i++) {
      const u = u0 + ((u1 - u0) * i) / segments
      const p = ad.Value(u)
      out.push([p.X(), p.Y(), p.Z()])
      p.delete()
    }
  }
  return out
}
