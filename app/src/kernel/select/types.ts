// The structured selector language for kernel/select. A selector is a
// predicate over a solved body set that names faces or edges and returns the
// exact query strings a click would have stored, plus a short geometry summary
// so an authoring agent can see what it picked. The selector is an authoring
// aid and is never persisted: its output, the query strings, is what goes into
// the document, exactly as if each element had been clicked. See
// feature/knowledgebase.agent.md "Headless selection" for why.

import type { EdgeKind } from '@/types/cad'

/** A 3-vector in world coordinates. */
export type Vec3 = [number, number, number]

export type SelectKind = 'edge' | 'face' | 'vertex'

/** A radius test: a bare number is `eq`; an object carries any of eq/min/max. */
export type RadiusTest =
  | number
  | { eq?: number; min?: number; max?: number }

/** A point match: an element's centre must lie within `radius` of `point`.
 *  "Centre" is the same representative point `extreme` projects: a line's
 *  midpoint, a conic's centre (NOT its mid-sweep point), a spline's exact
 *  B-rep parameter midpoint, or a face centroid. The radius is optional; the
 *  measure tolerance's absolute floor is the default and is always added to a
 *  supplied radius. */
export interface CenterPointTest {
  point: Vec3
  radius?: number
}

/** An axis-range match: one coordinate of the element's centre point must lie
 *  inside a world-axis range, like `within` but tested on the representative
 *  point instead of the whole bounding box. `at` is sugar for `min = max = at`
 *  (matched within the measure tolerance). */
export interface CenterAxisTest {
  axis: 'x' | 'y' | 'z'
  min?: number
  max?: number
  at?: number
}

/** Either form of the `center` predicate. */
export type CenterTest = CenterPointTest | CenterAxisTest

/** The structured predicate grammar, modeled on CadQuery string selectors. */
export type Predicate =
  | { and: Predicate[] }
  | { or: Predicate[] }
  | { not: Predicate }
  // Edge tangent / face normal (CQ "|Z" / the ">Z" axis). An edge tests its own
  // tangent: a line's direction, an arc's tangent at mid-sweep, a spline's
  // published exact mid-curve tangent. A full circle has no single tangent and
  // matches neither test.
  | { parallel: Vec3 }
  | { perpendicular: Vec3 }
  // Edge kind ('line', 'circle', ...), face surface_type ('flatface', ...) or
  // the one vertex type name ('vertex').
  | { type: string }
  // The min/max-projection group of the current candidate set (CQ ">Z"), grouped
  // within the measure tolerance so a box top yields all four of its edges.
  | { extreme: { axis: Vec3; side: 'min' | 'max' } }
  // The element's whole bounding box lies inside a world-axis range. The box
  // is the published B-rep bounds (select never reads the mesh or polyline);
  // an element without bounds matches nothing. A missing min or max is open on
  // that side; a cone of edges "between z=10 and z=20" does not need the
  // extreme chains.
  | { within: { axis: 'x' | 'y' | 'z'; min?: number; max?: number } }
  // The element's centre point lies within `radius` of a world point. This is
  // the position sibling of `extreme`: a line's midpoint, a conic's centre (not
  // its mid-sweep point), a spline's exact B-rep parameter midpoint or a face
  // centroid. Omit `radius` for the measure tolerance's absolute floor, which
  // is also added to a supplied radius, the same absolute floor `within` uses.
  | { center: CenterTest }
  // Edges bounding the faces the inner selector names (adjacency).
  | { on_face: Selector }
  // Ancestry contains this feature id (resolved through the query engine).
  | { created_by: string }
  // Circles, cylinder faces.
  | { radius: RadiusTest }
  // The analyser's dihedral class of an edge (BRepOffset_Analyse): a convex
  // ridge, a concave valley, a smooth (tangent) join, or a class it could not
  // name. A face or vertex has no class and matches none. A seam has one face
  // on both sides, so the analyse has no dihedral angle and reports `other`
  // (measured on a cylinder and a cone); `tangent` is a real smooth join, not
  // a seam. An older result (or a body the analyse refused) carries no class
  // and matches no value, never `other` by accident.
  | { convexity: EdgeKind }
  // Whether an edge is a face seam: the one face meets itself along it (a full
  // cylinder, cone, sphere or torus closes on itself). A face or vertex has no
  // seam flag and matches none, so `{not: {seam: true}}` is the filletable
  // boundary workaround. Never changes what the direction predicates do.
  | { seam: boolean }
  // A tracked sheet's classified role (K-model role tables), read from the
  // body's `sheets` entry by UUID, never by geometry. `panel` narrows to one
  // panel ('fixed' or a face query naming one of its A faces); `bend` narrows
  // to one bend (a face query naming one of its inner or outer faces).
  | { sheet: SheetPredicate }

export type SheetFaceRole = 'a_skin' | 'b_skin' | 'side' | 'hole_wall' | 'form'
export type SheetEdgeRole = 'outline_a' | 'outline_b' | 'tangent' | 'thickness' | 'hole_a' | 'hole_b'
export type SheetRole = SheetFaceRole | SheetEdgeRole

export interface SheetPredicate {
  role: SheetRole
  panel?: string
  bend?: string
}

export interface Selector {
  // Restrict to one body id; omit for every body.
  from?: string
  kind: SelectKind
  where?: Predicate
}

/** A short, JSON-safe geometry description of a picked element. */
export interface EdgeGeometry {
  kind: string
  length?: number
  start?: Vec3
  end?: Vec3
  center?: Vec3
  radius?: number
  axis?: Vec3
  a?: number
  b?: number
  point_count?: number
  // The analyser's class, absent when the solve did not publish one.
  convexity?: EdgeKind
  // Whether the edge is a face seam; always present on an edge item, so the
  // discovery half of the `seam` predicate is on the reply.
  seam?: boolean
}

export interface FaceGeometry {
  kind: 'face'
  surface_type: string
  centroid: Vec3
  normal: Vec3
  area?: number
  radius?: number
  axis?: Vec3
}

/** A vertex is a point: it has no length, normal or extent, so the summary is
 *  the position itself, which is what a workplane placed on it needs. */
export interface VertexGeometry {
  kind: 'vertex'
  point: Vec3
}

export interface SelectItem {
  query: string
  kind: SelectKind
  part: string
  index: number
  geometry: EdgeGeometry | FaceGeometry | VertexGeometry
}

/** What a selector returns: the queries to store, and the per-item detail. */
export interface SelectResult {
  queries: string[]
  items: SelectItem[]
}
