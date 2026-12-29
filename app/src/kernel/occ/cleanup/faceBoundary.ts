/**
 * How the face-rebuilding passes read a face's boundary. The seam re-seat and
 * the wall join both take a face apart into its edges and put loops back
 * together, so they share one reading of what those are.
 */

import type { DisposeScope } from '../disposeScope'
import type { OccModule, OccOrientedShape, OccShape, OccSubShape } from '../occTypes'
import { SubShapeDedup } from '../subshapeIdentity'

export function facesOf(oc: OccModule, scope: DisposeScope, shape: OccShape): OccSubShape[] {
  const E = oc.TopAbs_ShapeEnum
  const exp = scope.track(new oc.TopExp_Explorer_2(shape, E.TopAbs_FACE, E.TopAbs_SHAPE))
  const out: OccSubShape[] = []
  for (; exp.More(); exp.Next()) {
    out.push(scope.track(oc.TopoDS.Face_1(exp.Current())) as OccSubShape)
  }
  return out
}

/** A face's distinct edges in explorer order (a seam is met twice). */
export function faceEdges(oc: OccModule, scope: DisposeScope, face: OccShape): OccSubShape[] {
  const E = oc.TopAbs_ShapeEnum
  const exp = scope.track(new oc.TopExp_Explorer_2(face, E.TopAbs_EDGE, E.TopAbs_SHAPE))
  const out: OccSubShape[] = []
  const seen = new SubShapeDedup()
  for (; exp.More(); exp.Next()) {
    const edge = scope.track(oc.TopoDS.Edge_1(exp.Current())) as OccSubShape
    if (seen.add(edge)) out.push(edge)
  }
  return out
}

/** An edge's distinct vertices: one for a closed edge. */
export function edgeVertices(oc: OccModule, scope: DisposeScope, edge: OccShape): OccSubShape[] {
  const E = oc.TopAbs_ShapeEnum
  const exp = scope.track(new oc.TopExp_Explorer_2(edge, E.TopAbs_VERTEX, E.TopAbs_SHAPE))
  const out: OccSubShape[] = []
  for (; exp.More(); exp.Next()) {
    const v = scope.track(oc.TopoDS.Vertex_1(exp.Current())) as OccSubShape
    if (!out.some((x) => x.IsSame(v))) out.push(v)
  }
  return out
}

export function isReversed(oc: OccModule, face: OccShape): boolean {
  return (
    (face as OccOrientedShape).Orientation_1().value ===
    oc.TopAbs_Orientation.TopAbs_REVERSED.value
  )
}

/** Closed wire over `edges`, or null when they do not chain into one. */
export function makeLoop(oc: OccModule, scope: DisposeScope, edges: readonly OccShape[]): OccShape | null {
  const builder = scope.track(new oc.BRepBuilderAPI_MakeWire_1())
  for (const edge of edges) builder.Add_1(edge)
  if (!builder.IsDone()) return null
  return builder.Wire()
}
