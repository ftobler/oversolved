/**
 * The sheet fact extraction: everything the Rust recognizer needs from one
 * body's B-rep, in canonical face and edge order.
 *
 * The facts are read once per recognition. Faces and edges are the body's
 * canonical order, the same order `face_uuids` and `edge_uuids` use, so a fact
 * and its UUID are the same index; the surface rows come from
 * `readFaceFacts` (explorer order) and are mapped by the canonical walk, never
 * by a guessed index.
 */

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import {
  canonicalEdges,
  canonicalFaces,
} from '../occ/partNames'
import { SubShapeIndexMap } from '../occ/subshapeIdentity'
import { readFaceFacts, factAt, factNormal, type FaceFact } from '../occ/faceFacts'
import { faceArea } from '../occ/primitives'
import { fitCylinderToFace } from '../occ/canonicalSurfaces'
import { mintFaceUuid, splitFacePath } from '../constructionName'
import type {
  EdgeFacts,
  FaceFacts,
  LoopEdge,
  PreviousIdMap,
  SheetFacts,
  SheetSeed,
  Surface,
  Vec3,
  WireCurve,
} from './sheetTypes'

export interface SheetNames {
  face_uuids: (string | null)[]
  edge_uuids: (string | null)[]
  face_ancestry: Record<string, string[]>
}

/** The extraction's own refusal: a face the v1 wire cannot carry. */
export class SheetFactsRefusal extends Error {
  readonly code: 'freeform_bend_with_holes'
  readonly face: number

  constructor(code: 'freeform_bend_with_holes', face: number) {
    super(`sheet facts: ${code} at face ${face}`)
    this.code = code
    this.face = face
  }
}

/** A fitted BSpline bend with a hole has no v1 representation. */
export function isHoledFreeform(geomType: number, loopCount: number, bsplineType: number): boolean {
  return geomType === bsplineType && loopCount > 1
}

function perp(n: Vec3): Vec3 {
  const axis: Vec3 = Math.abs(n[2]) >= 0.9 ? [1, 0, 0] : [0, 0, 1]
  const x: Vec3 = [n[1] * axis[2] - n[2] * axis[1], n[2] * axis[0] - n[0] * axis[2], n[0] * axis[1] - n[1] * axis[0]]
  const len = Math.hypot(x[0], x[1], x[2]) || 1
  return [x[0] / len, x[1] / len, x[2] / len]
}

function surfaceOf(oc: OccModule, scope: DisposeScope, face: OccShape, fact: FaceFact): Surface {
  const S = oc.GeomAbs_SurfaceType
  if (fact.geomType === S.GeomAbs_Plane.value) {
    const normal = factNormal(fact)
    return { kind: 'plane', origin: fact.centroid, normal, xdir: perp(normal) }
  }
  const frame = fact.surfaceFrame
  if (frame !== null) {
    if (fact.geomType === S.GeomAbs_Cylinder.value) {
      return { kind: 'cylinder', origin: frame.origin, axis: frame.axis, radius: frame.radius ?? 0, fitted: false }
    }
    if (fact.geomType === S.GeomAbs_Cone.value) {
      return {
        kind: 'cone',
        origin: frame.origin,
        axis: frame.axis,
        radius: frame.radius ?? 0,
        semi_angle: frame.semi_angle ?? 0,
      }
    }
    if (fact.geomType === S.GeomAbs_Sphere.value) {
      return { kind: 'sphere', origin: frame.origin, radius: frame.radius ?? 0 }
    }
    if (fact.geomType === S.GeomAbs_Torus.value) {
      return {
        kind: 'torus',
        origin: frame.origin,
        axis: frame.axis,
        radius: frame.radius ?? 0,
        minor_radius: frame.minor_radius ?? 0,
      }
    }  }
  if (fact.geomType === S.GeomAbs_BSplineSurface.value) {
    // The one freeform bend the v1 recognizer accepts: an exact cylinder
    // hidden in a BSpline face (ChFi3d emits one for a constant-radius fillet).
    const fit = fitCylinderToFace(oc, scope, face)
    if (fit !== null) {
      return { kind: 'cylinder', origin: fit.origin, axis: fit.axis, radius: fit.radius, fitted: true }
    }
  }
  return { kind: 'other', geom_type: fact.geomType }
}

function xyz(p: { X(): number; Y(): number; Z(): number; delete(): void }): Vec3 {
  const out: Vec3 = [p.X(), p.Y(), p.Z()]
  p.delete()
  return out
}

/**
 * The K6 skin sign: on a cylinder the outward normal pointing away from the
 * axis (+1, an outer skin) or toward it (-1, the inner skin of a bend). The
 * face orientation alone is not enough, because a cylinder surface's own
 * natural normal follows its axis direction, which can point either way. On a
 * plane the orientation flag is the value (and only the material side matters).
 */
function outwardSign(fact: FaceFact, reversed: boolean): number {
  if (fact.surfaceType !== 'cylinderface' || fact.surfaceFrame === null || fact.normal === null) {
    // A plane's stored normal is already the outward one, so the sign records
    // whether the surface's natural normal is flipped in the shell.
    return reversed ? -1 : 1
  }
  const f = fact.surfaceFrame
  const rel: Vec3 = [fact.centroid[0] - f.origin[0], fact.centroid[1] - f.origin[1], fact.centroid[2] - f.origin[2]]
  const axial = rel[0] * f.axis[0] + rel[1] * f.axis[1] + rel[2] * f.axis[2]
  const radial: Vec3 = [rel[0] - f.axis[0] * axial, rel[1] - f.axis[1] * axial, rel[2] - f.axis[2] * axial]
  const d = fact.normal[0] * radial[0] + fact.normal[1] * radial[1] + fact.normal[2] * radial[2]
  return d >= 0 ? 1 : -1
}

function curveOf(oc: OccModule, scope: DisposeScope, edge: OccShape, chordTol: number): WireCurve {
  const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge))
  const C = oc.GeomAbs_CurveType
  const type = adaptor.GetType().value
  const first = adaptor.FirstParameter()
  const last = adaptor.LastParameter()
  if (type === C.GeomAbs_Line.value) {
    return { kind: 'line', p0: xyz(adaptor.Value(first)), p1: xyz(adaptor.Value(last)) }
  }
  if (type === C.GeomAbs_Circle.value) {
    const circ = scope.track(adaptor.Circle())
    const centre = xyz(circ.Location())
    const axisObj = scope.track(circ.Axis())
    const dirObj = axisObj.Direction()
    const axis: Vec3 = [dirObj.X(), dirObj.Y(), dirObj.Z()]
    dirObj.delete()
    return {
      kind: 'circle',
      centre,
      axis,
      radius: circ.Radius(),
      p0: xyz(adaptor.Value(first)),
      p1: xyz(adaptor.Value(last)),
      sweep: last - first,
    }
  }
  const points = sampleAdaptive(adaptor, first, last, chordTol)
  const closed = points.length > 2 && dist(points[0], points[points.length - 1]) <= 1e-9
  return { kind: 'sampled', points, closed }
}

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function pointSegmentDistance(p: Vec3, a: Vec3, b: Vec3): number {
  const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const ap: Vec3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]]
  const denom = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2]
  const t = denom > 0 ? Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / denom)) : 0
  return dist(p, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t])
}

/**
 * Git's note: GCPnts_* deflection classes are not bound, so a non-analytic edge
 * is sampled by adaptive midpoint subdivision. A span is split while its
 * midpoint deviates from the chord by more than `tol`; a depth cap refuses
 * rather than returning a curve that silently misses its own geometry.
 */
function sampleAdaptive(
  adaptor: { Value(u: number): { X(): number; Y(): number; Z(): number; delete(): void } },
  first: number,
  last: number,
  tol: number,
): Vec3[] {
  const MAX_DEPTH = 14
  const out: Vec3[] = [xyz(adaptor.Value(first))]
  const end = xyz(adaptor.Value(last))
  const walk = (a: number, b: number, pa: Vec3, pb: Vec3, depth: number): void => {
    const mid = (a + b) / 2
    const pm = xyz(adaptor.Value(mid))
    if (depth >= MAX_DEPTH) {
      throw new Error('sheet facts: adaptive sampling did not converge within the depth cap')
    }
    if (pointSegmentDistance(pm, pa, pb) <= tol) {
      out.push(pb)
      return
    }
    walk(a, mid, pa, pm, depth + 1)
    walk(mid, b, pm, pb, depth + 1)
  }
  walk(first, last, out[0], end, 0)
  return out
}

/** Build the child-UUID -> previous-parent map once per recognition. */
function parentMap(previous: PreviousIdMap): Map<string, string> {
  const known = [...previous.panels, ...previous.bends].flatMap((e) => e.faces)
  const out = new Map<string, string>()
  const level = (parents: string[], depth: number, base: string): void => {
    if (depth >= 3) return
    const next: string[] = []
    for (const parent of parents) {
      for (let i = 0; i < 32; i++) {
        const child = mintFaceUuid(splitFacePath(parent, i))
        if (!out.has(child)) out.set(child, base)
        next.push(child)
      }
    }
    level(next, depth + 1, base)
  }
  for (const base of known) level([base], 0, base)
  return out
}

/**
 * Extract the facts of one body. `names` must already be aligned to the body's
 * canonical face and edge order (the body's own arrays).
 */
export function extractSheetFacts(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  names: SheetNames,
  imported: boolean,
  seed: SheetSeed,
): SheetFacts {
  const faces = canonicalFaces(oc, scope, shape)
  const edges = canonicalEdges(oc, scope, shape)
  const rows = readFaceFacts(oc, shape)
  const faceIndex = new SubShapeIndexMap()
  faces.forEach((f, i) => faceIndex.set(f, i))
  const edgeIndex = new SubShapeIndexMap()
  edges.forEach((e, i) => edgeIndex.set(e, i))

  const edgeFaces: number[][] = edges.map(() => [])
  const ordered: (FaceFacts | null)[] = faces.map(() => null)
  const E = oc.TopAbs_ShapeEnum
  const exp = scope.track(new oc.TopExp_Explorer_2(shape, E.TopAbs_FACE, E.TopAbs_SHAPE))
  let row = 0
  for (; exp.More(); exp.Next()) {
    const face = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current()))) as OccSubShape
    const fact = factAt(rows, row)
    row++
    const i = faceIndex.get(face)
    if (i < 0) continue
    const reversed = face.Orientation_1().value === oc.TopAbs_Orientation.TopAbs_REVERSED.value
    const loops: LoopEdge[][] = []
    const wires: OccSubShape[] = []
    wires.push(scope.track(oc.BRepTools.OuterWire(face)) as OccSubShape)
    const wexp = scope.track(new oc.TopExp_Explorer_2(face, E.TopAbs_WIRE, E.TopAbs_SHAPE))
    for (; wexp.More(); wexp.Next()) {
      const w = scope.track(oc.TopoDS.Wire_1(scope.track(wexp.Current()))) as OccSubShape
      if (!wires.some((x) => x.IsSame(w))) wires.push(w)
    }
    for (const wire of wires) {
      const loop: LoopEdge[] = []
      const we = scope.track(new oc.BRepTools_WireExplorer_3(wire, face))
      for (; we.More(); we.Next()) {
        const edge = scope.track(oc.TopoDS.Edge_1(scope.track(we.Current()))) as OccSubShape
        const idx = edgeIndex.get(edge)
        if (idx < 0) continue
        if (!edgeFaces[idx].includes(i)) edgeFaces[idx].push(i)
        const rev = edge.Orientation_1().value === oc.TopAbs_Orientation.TopAbs_REVERSED.value
        loop.push({ edge: idx, reversed: rev })
      }
      if (loop.length > 0) loops.push(loop)
    }
    if (isHoledFreeform(fact.geomType, loops.length, oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface.value)) {
      throw new SheetFactsRefusal('freeform_bend_with_holes', i)
    }
    ordered[i] = {
      surface: surfaceOf(oc, scope, face, fact),
      outward_sign: outwardSign(fact, reversed),
      area: faceArea(oc, scope, face),
      loops,
    }
  }
  const faceFacts: FaceFacts[] = ordered.map((f, i) => {
    if (f === null) throw new Error(`sheet facts: no explorer row for canonical face ${i}`)
    return f
  })

  let shapeTol = 0
  for (const f of faces) {
    const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(f, true))
    const t = adaptor.Tolerance()
    if (Number.isFinite(t)) shapeTol = Math.max(shapeTol, t)
  }
  for (const e of edges) {
    const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(e))
    const t = adaptor.Tolerance()
    if (Number.isFinite(t)) shapeTol = Math.max(shapeTol, t)
  }
  const chordTol = imported ? Math.max(1e-5, shapeTol) : 1e-5

  const edgeFacts: EdgeFacts[] = edges.map((e, i) => ({
    curve: curveOf(oc, scope, e, chordTol),
    faces: edgeFaces[i].slice().sort((a, b) => a - b),
  }))

  const uuids = names.face_uuids.slice()
  if (uuids.length !== faces.length) {
    throw new Error(`sheet facts: ${uuids.length} face UUIDs for ${faces.length} faces`)
  }
  const edgeUuids = names.edge_uuids.slice()
  if (edgeUuids.length !== edges.length) {
    throw new Error(`sheet facts: ${edgeUuids.length} edge UUIDs for ${edges.length} edges`)
  }
  const parentOf = parentMap(seed.previous)
  const parent_uuid = uuids.map((u) => (u === null ? null : parentOf.get(u) ?? null))

  return {
    faces: faceFacts,
    edges: edgeFacts,
    uuids,
    edge_uuids: edgeUuids,
    parent_uuid,
    shape_tol: shapeTol,
    imported,
    seed,
  }
}
