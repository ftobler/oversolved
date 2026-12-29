// The sweep leaf. It resolves the profile to 2D loops (face profiles are not supported for
// sweep), resolves the path reference to an ordered chain of world-space spine edges, sweeps
// the profile's outer boundary and its holes along the spine with per-entity lineage, and
// applies the body operation. Includes the path-collection helpers (_path_ref_to_sketch_id,
// _order_edges_into_chain, _collect_path_edges). Curved spine edges (arcs,
// elliptical arcs, splines) are built from their exact in-plane descriptors
// (spineCurvedEdge and its arms), chain-forward, with the joints snapped so the
// wire assembles regardless of solver-level endpoint precision.
//
// The sampler itself lives in shared/pathSampler.ts: the curve pattern walks the
// same spine, so the adaptor construction is one function for both leaves.

import type { DisposeScope } from '../occ/disposeScope'
import { extractErrorMessage, NeedsPickError, swallowUnlessTrap } from '../errors'
import type { OccModule, OccShape } from '../occ/occTypes'
import type { HandleTable } from '../occ/handleTable'
import type { PartSolid } from '../types3d'
import type { Repository } from '../query'
import { parseAncestry, featureRefId } from '../query'
import { collectExtrudeLoops } from './faceProfile'
import { samePlane, sketchToWorld2d, type PlaneLike } from './shared/planes'
import { extractProfileLoops, joinProfileReferences, profileAreaReport, loopDiagReasons, type ProfileLoopDiag, type ProfileReferenceLoops } from './shared/profileLoops'
import { parseSketchEntityRef, sketchIdFromQuery, surfaceEntityIds, matchSketchAreaSurface } from './shared/partRef'
import { entityDisplayName, featureDisplayName, featureRows, sketchDisplayName, type SketchNamingSource } from '@/utils/core/displayNames'
import { applyPartOperation, type PartOperation } from './partOps'
import { sweepProfileAreasWithLineage, type LineageResult, type SweepProfileArea } from '../occ/prismLineage'
import { sweepSectionsWithLineage, type SweepSection } from '../occ/sweepSections'
import { orderSections, profilePlacement, describeProfileMiss, type ProfileMiss, type SectionInput, type SpineSampler, type Station } from './sweepStations'
import { spineSampler } from './shared/pathSampler'
import { classifyLoops, dissolveAdjacentLoops, loopOutline, sameLoop, type LoopEdge } from '../profileLoops'
import { makeLineEdge, makeArcEdge, makeEllipseEdge, makeBezierEdge, makeBSplineChainEdge, type Vec3 } from '../occ/primitives'
import { buildCurveEdge } from '../occ/helixEdge'
import { descriptorFromRepo } from './helix'
import type { HelixAxis } from './shared/helixPath'
import { stripRefSigil } from '@/utils/refSigil'
import { TOL_LENGTH_SLACK, TOL_LOOP_CLOSURE } from '../solverConstants'
import { maxPrecision, sketchPrecision, type KernelPrecision } from '../precision'
import { mixedProfileRefs } from './profileRefFamily'

type Dict = Record<string, unknown>

/** The sketch as a sentence subject from the build's ordered feature rows:
 *  `sketch 'Base'` / `sketch 2` / `the sketch`. */
function sketchSubject(sketchId: string, featuresById: Record<string, Dict>): string {
  return sketchDisplayName(sketchId, featureRows(featuresById))
}

/** Resolve a sweep path reference to the sketch id holding the spine. */
export function pathRefToSketchId(pathRef: string, globalRepo: Repository): string {
  // A bare feature-level ref (`@<sketchId>`, canonical; `$<sketchId>`, legacy)
  // is the sketch id directly. The slash/query forms below name geometry inside
  // a sketch and have to be decoded further.
  const featureId = featureRefId(pathRef)
  if (featureId !== null) return featureId
  // `@<sketchId>/<eid>` names one entity of a sketch; the path is on that
  // sketch. The canonical bare `@<sketchId>` was already handled above.
  if (pathRef.startsWith('@')) return pathRef.slice(1).split('/')[0]
  if (pathRef.startsWith('?')) {
    const [ids] = parseAncestry(pathRef)
    for (const aid of ids) {
      if (aid.startsWith('@') && !aid.includes('/')) {
        const cand = aid.slice(1)
        if (
          globalRepo.elements.get('_topo_' + cand) !== undefined ||
          globalRepo.elements.get('_pt_' + cand) !== undefined
        ) {
          return cand
        }
      }
    }
    throw new Error(`sweep: could not resolve path sketch from ${JSON.stringify(pathRef)}`)
  }
  return stripRefSigil(pathRef, '$')
}

/**
 * Ordered-edge descriptor: the edge data plus whether it was walked backward
 * (its `end` matched the current chain endpoint, so the walk continued from
 * its `start`).  Callers use `reversed` to build the OCC edge from end→start
 * so the wire's natural forward direction follows the chain without reversing
 * edges later, avoiding arc-direction ambiguity.
 */
export type ChainEdge = { edge: Dict; reversed: boolean }

/**
 * Order path edges into a connected chain, returning each edge plus a
 * `reversed` flag when it was traversed end→start during the walk.
 * The chain always starts from a degree-1 endpoint and walks forward.
 * See [[orderEdgesIntoChain]] for the flag-less original.
 */
export function orderEdgesIntoChain(edges: Dict[], tol = TOL_LOOP_CLOSURE): ChainEdge[] {
  const close = (a: number[], b: number[]): boolean => {
    const n = Math.max(a.length, b.length)
    for (let i = 0; i < n; i++) {
      if (Math.abs((a[i] ?? 0) - (b[i] ?? 0)) >= tol) return false
    }
    return true
  }

  if (edges.length <= 1) return edges.map((e) => ({ edge: e, reversed: false }))

  const endpoints: number[][] = []
  for (const e of edges) {
    endpoints.push(e.start as number[])
    endpoints.push(e.end as number[])
  }
  const degree = (p: number[]): number => endpoints.filter((q) => close(p, q)).length

  const used = new Array(edges.length).fill(false)
  let startI = 0
  let curPt = edges[0].end as number[]
  let startReversed = false
  for (let i = 0; i < edges.length; i++) {
    if (degree(edges[i].start as number[]) === 1) {
      startI = i
      curPt = edges[i].end as number[]
      startReversed = false
      break
    }
    if (degree(edges[i].end as number[]) === 1) {
      startI = i
      curPt = edges[i].start as number[]
      startReversed = true
      break
    }
  }

  const ordered: ChainEdge[] = [{ edge: edges[startI], reversed: startReversed }]
  used[startI] = true
  for (let k = 0; k < edges.length - 1; k++) {
    let found = false
    for (let j = 0; j < edges.length; j++) {
      if (used[j]) continue
      const e = edges[j]
      if (close(e.start as number[], curPt)) {
        ordered.push({ edge: e, reversed: false })
        used[j] = true
        curPt = e.end as number[]
        found = true
        break
      }
      if (close(e.end as number[], curPt)) {
        ordered.push({ edge: e, reversed: true })
        used[j] = true
        curPt = e.start as number[]
        found = true
        break
      }
    }
    if (!found) throw new Error('sweep: path edges do not form a connected chain')
  }
  return ordered
}

/**
 * Split a sketch-entity selection ref (`entity:<sketchId>:<eid>` or
 * `vertex:<sketchId>:<eid>:<sub>`) into its sketch id and entity id. Returns a
 * null `eid` for a ref that names a whole sketch (`$sk`, `@sk/...`, `?...`);
 * a selection id missing its entity segment names neither, and falls through to
 * `pathRefToSketchId`, which refuses it.
 */
function refToSketchAndEntity(ref: string, globalRepo: Repository): { sketchId: string; eid: string | null } {
  const picked = parseSketchEntityRef(ref)
  if (picked !== null) return picked
  return { sketchId: pathRefToSketchId(ref, globalRepo), eid: null }
}

/**
 * How a path pick reads a closed curve. The sweep refuses one (it pipes a
 * profile around an open chain), the curve pattern walks it as a loop, so the
 * tolerance is a caller's choice rather than two path resolvers.
 */
export interface PathPickOptions {
  closedCurve?: boolean
}

/**
 * The edges a whole-sketch pick contributes when the sketch has no split edges:
 * a lone circle or ellipse owns its area, so its geometry lives on the surface
 * boundary (`topo.surfaces[].boundary`) rather than in `topo.edges`. Only the
 * closed-curve path reader asks for this; a sweep keeps its "path has no edges"
 * refusal.
 */
function boundaryEdges(topo: Dict): Dict[] {
  const out: Dict[] = []
  const seen = new Set<string>()
  for (const surface of (topo.surfaces as Dict[] | undefined) ?? []) {
    const groups = [
      (surface.boundary as Dict[] | undefined) ?? [],
      ...((surface.holes as Dict[][] | undefined) ?? []),
    ]
    for (const e of groups.flat()) {
      const key = JSON.stringify([
        e.id ?? e.entity_id ?? '', e.start ?? null, e.end ?? null,
        e.center ?? null, e.angle_start_deg ?? null, e.angle_end_deg ?? null,
      ])
      if (seen.has(key)) continue
      seen.add(key)
      out.push(e)
    }
  }
  return out
}

/**
 * Collect the world-space topo edges a single path ref contributes. An
 * `entity:`/`vertex:` ref selects only the edges of that one sketch entity
 * (edge-precise); any other ref selects every edge of the sketch. Edges carry
 * their world-space start/end (and center for arcs) so a path spanning sketches
 * on different planes orders correctly. Returns [worldEdges, sketchId].
 */
function pathRefWorldEdges(
  ref: string,
  globalRepo: Repository,
  options: PathPickOptions,
  featuresById: Record<string, Dict>,
): [Dict[], string] {
  const { sketchId, eid } = refToSketchAndEntity(ref, globalRepo)
  const plane = globalRepo.elements.get('_pt_' + sketchId) as PlaneLike | undefined
  if (plane === undefined) {
    throw new Error(
      featuresById[sketchId] === undefined
        ? 'sweep: the path sketch is not in the document; pick the path again'
        : `sweep: ${sketchSubject(sketchId, featuresById)} has no solved plane; pick the path again`,
    )
  }
  const topo = (globalRepo.elements.get('_topo_' + sketchId) as Dict | undefined) ?? {}
  const rawEdges = (topo.edges as Dict[]) ?? []
  // A `?` area pick names one sketch area, not the whole sketch: take that
  // area's outer boundary and let a dead pick go red. Without this branch the
  // pick would widen to every edge of the sketch (and a dead one would still
  // resolve).
  const areaPicked = ref.startsWith('?') && sketchIdFromQuery(ref, globalRepo) !== null
  let selected: Dict[]
  if (areaPicked) {
    const surface = matchSketchAreaSurface(ref, (topo.surfaces as Dict[]) ?? [])
    const boundary = (surface.boundary as Dict[]) ?? []
    // Prefer the split-edge record when the same edge exists there: it carries
    // the edge_index that dedupes a path mixing an area pick with an entity or
    // whole-sketch pick of the same curve.
    selected = boundary.map((edge) => {
      const id = edge.id ?? edge.entity_id
      const match = rawEdges.find((candidate) =>
        candidate.entity_id === id && candidate.kind === edge.kind
        && JSON.stringify([candidate.start, candidate.end]) === JSON.stringify([edge.start, edge.end]))
      return match ?? edge
    })
  } else {
    selected = eid === null ? rawEdges : rawEdges.filter((e) => e.entity_id === eid)
    // A whole-sketch pick of a lone closed curve (or one of its curves) has no
    // split edges of its own: the geometry lives on the surface boundary.
    if (selected.length === 0 && options.closedCurve === true) {
      const boundary = boundaryEdges(topo)
      selected = eid === null ? boundary : boundary.filter((e) => (e.id ?? e.entity_id) === eid)
    }
  }

  const worldEdges: Dict[] = []
  for (const e of selected) {
    if (e.kind === 'ellipse') {
      // A full closed ellipse carries no start/end to chain from. A curve
      // pattern walks it as the 360 degree ellipse-arc span its builder takes;
      // a sweep path must be an open chain.
      if (options.closedCurve !== true) {
        const entityId = (e.entity_id ?? e.id) as string
        const name = entityDisplayName(featuresById[sketchId], entityId) ?? 'the picked entity'
        throw new Error(
          `sweep: ${name} is a closed ellipse; a sweep path must be an open chain`,
        )
      }
      const theta = ((Number(e.theta ?? 0)) * Math.PI) / 180
      const center2d = e.center as number[]
      const seam: number[] = [center2d[0] + Number(e.a) * Math.cos(theta), center2d[1] + Number(e.a) * Math.sin(theta)]
      worldEdges.push({
        kind: 'ellipse_arc',
        edge_index: e.edge_index,
        start: sketchToWorld2d(seam, plane),
        end: sketchToWorld2d(seam, plane),
        _closed: true,
        _plane: plane,
        _ellipse: {
          center: center2d,
          a: Number(e.a), b: Number(e.b), theta: Number(e.theta ?? 0),
          angle_start_deg: 0, angle_end_deg: 360, ccw: true,
        },
      })
      continue
    }
    const we: Dict = {
      kind: e.kind,
      edge_index: e.edge_index,
      start: sketchToWorld2d(e.start as number[], plane),
      end: sketchToWorld2d(e.end as number[], plane),
    }
    if (e.kind === 'arc' && 'center' in e) {
      we.center = sketchToWorld2d(e.center as number[], plane)
      we.radius = Number(e.radius)
      // Carry the EXACT in-plane arc descriptor (sketch-2D center + stored
      // angle span + ccw) and its plane. spineArcEdge builds the arc with its
      // circle axis locked to the exact plane normal, so shallow / near-180
      // arcs stay in plane (reconstructing the plane from world endpoints is
      // ill-conditioned and tilts the arc). The stored angles also fix the
      // arc SIDE without guessing minor vs major from the endpoints.
      we._plane = plane
      we._arc = {
        center: e.center as number[],  // 2D sketch coords (mapped via plane)
        radius: Number(e.radius),
        angle_start_deg: Number(e.angle_start_deg),
        angle_end_deg: Number(e.angle_end_deg),
        ccw: (e.ccw as boolean) ?? true,
      }
    } else if (e.kind === 'ellipse_arc') {
      we._plane = plane
      we._ellipse = {
        center: e.center as number[],
        a: Number(e.a), b: Number(e.b),
        theta: Number(e.theta ?? 0),
        angle_start_deg: Number(e.angle_start_deg),
        angle_end_deg: Number(e.angle_end_deg),
        ccw: (e.ccw as boolean) ?? true,
      }
    } else if (e.kind === 'spline') {
      we._plane = plane
      we._spline = { start: e.start as number[], c1: e.c1 as number[], c2: e.c2 as number[], end: e.end as number[] }
    } else if (e.kind === 'fit_spline') {
      we._plane = plane
      we._fitSpline = { poles: e.poles as number[][], knots: e.knots as number[] }
    }
    worldEdges.push(we)
  }
  return [worldEdges, sketchId]
}

/**
 * Gather one or more sweep path references into a single ordered chain of
 * world-space edge descriptors (the OCC-free core of `_collect_path_edges`,
 * extended for multi-pick / edge-precise selection). Edges shared between refs
 * are deduped, and the whole set must form one connected chain. Returns
 * [orderedWorldEdges, firstPathSketchId].
 */
export function orderedPathWorldEdges(
  pathRefs: string | string[],
  globalRepo: Repository,
  options: PathPickOptions = {},
  featuresById: Record<string, Dict> = {},
): [ChainEdge[], string] {
  const refs = Array.isArray(pathRefs) ? pathRefs : [pathRefs]
  const worldEdges: Dict[] = []
  const seen = new Set<string>()  // dedupe edges shared between refs (sketch + index)
  let firstSketchId = ''
  for (const ref of refs) {
    const [edges, sketchId] = pathRefWorldEdges(ref, globalRepo, options, featuresById)
    if (!firstSketchId) firstSketchId = sketchId
    for (const e of edges) {
      // A split edge is named by its index; a surface-boundary edge (a lone
      // closed curve) carries no index, so its own geometry is its identity.
      const key = sketchId + ':' + (e.edge_index !== undefined
        ? String(e.edge_index)
        : JSON.stringify([e.kind, e.start ?? null, e.end ?? null, e.center ?? null, e.angle_start_deg ?? null, e.angle_end_deg ?? null]))
      if (seen.has(key)) continue
      seen.add(key)
      worldEdges.push(e)
    }
  }
  if (worldEdges.length === 0) throw new Error('sweep: path has no edges')
  // One closed curve is already a whole loop: there is no open end to walk.
  if (options.closedCurve === true && worldEdges.length > 1 && worldEdges.some((e) => e._closed === true)) {
    throw new Error('curve_pattern: a closed curve must be the path on its own; pick either the closed curve or the chain, not both')
  }
  return [orderEdgesIntoChain(worldEdges), firstSketchId]
}

/** The 2D in-plane descriptor of a spine arc, carried from topology. */
type ArcParams = {
  center: number[]
  radius: number
  angle_start_deg: number
  angle_end_deg: number
  ccw: boolean
}

/** The 2D in-plane descriptor of a spine elliptical arc, carried from topology. */
type EllipseParams = {
  center: number[]
  a: number
  b: number
  theta: number
  angle_start_deg: number
  angle_end_deg: number
  ccw: boolean
}

/** The 2D control polygon of a spine cubic Bezier, carried from topology. */
type SplineParams = {
  start: number[]
  c1: number[]
  c2: number[]
  end: number[]
}

/** The 2D chain descriptor of a fit-spline spine run. */
type FitSplineParams = {
  poles: number[][]
  knots: number[]
}

/**
 * Build a spine arc edge running in the CHAIN-FORWARD direction (s -> t) over
 * the correct side of the circle.
 *
 * This is deliberately NOT buildArcEdge (the profile arc builder). A profile
 * arc lands in a face whose orientation ShapeFix_Face later normalizes, so its
 * edge direction is free. A SPINE wire's direction IS the sweep path: the
 * profile is carried from the wire's first vertex to its last, so each edge
 * must point the way the chain walks. Lines already do (makeLineEdge(s, t));
 * arcs must too, or the second segment sweeps backward and the solid comes out
 * the wrong shape (or collapses to the profile face).
 *
 * The circle axis is locked to the EXACT plane normal: shallow / near-180 arcs
 * stay in plane instead of tilting (the old world-point reconstruction derived
 * the axis from a cross product that degenerates as the span shrinks). The
 * stored angle span fixes the arc SIDE, so there is no minor/major guessing.
 */
function spineArcEdge(
  oc: OccModule,
  scope: DisposeScope,
  plane: PlaneLike,
  arc: ArcParams,
  reversed: boolean,
): OccShape {
  const center3d = sketchToWorld2d(arc.center, plane) as Vec3
  const a0 = (arc.angle_start_deg * Math.PI) / 180
  const a1 = (arc.angle_end_deg * Math.PI) / 180
  // Stored sweep: a0 -> a1, turning ccw ? +1 : -1. Walking the chain backward
  // swaps the endpoints AND flips the turn direction.
  const startA = reversed ? a1 : a0
  const endA = reversed ? a0 : a1
  const turnCcw = arc.ccw !== reversed  // ccw XOR reversed
  const xAxis = plane.x_axis as Vec3
  if (turnCcw) {
    // Increasing param in the (x_axis, normal x x_axis) frame is CCW.
    let u1 = endA
    while (u1 <= startA) u1 += 2 * Math.PI
    return makeArcEdge(oc, scope, center3d, plane.normal as Vec3, xAxis, arc.radius, startA, u1)
  }
  // CW: flip the circle axis so the CW turn becomes increasing param. In the
  // flipped frame a sketch angle theta sits at param -theta, so the edge still
  // runs geometrically start -> end.
  const flipped: Vec3 = [-plane.normal[0], -plane.normal[1], -plane.normal[2]]
  let u1 = -endA
  while (u1 <= -startA) u1 += 2 * Math.PI
  return makeArcEdge(oc, scope, center3d, flipped, xAxis, arc.radius, -startA, u1)
}

/**
 * The exact OCC edge for a curved spine segment, or null for a straight one.
 * Every arm reads the STORED descriptor (sketch-2D centre + angle span + winding
 * + its plane) rather than reconstructing the curve from world endpoints, which
 * is ill-conditioned for shallow spans -- the reason spineArcEdge exists.
 */
function spineCurvedEdge(
  oc: OccModule, scope: DisposeScope, e: Dict, reversed: boolean,
): OccShape | null {
  if (e.kind === 'arc' && '_arc' in e) {
    return spineArcEdge(oc, scope, e._plane as PlaneLike, e._arc as ArcParams, reversed)
  }
  if (e.kind === 'ellipse_arc' && '_ellipse' in e) {
    return spineEllipseArcEdge(oc, scope, e._plane as PlaneLike, e._ellipse as EllipseParams, reversed)
  }
  if (e.kind === 'spline' && '_spline' in e) {
    return spineSplineEdge(oc, scope, e._plane as PlaneLike, e._spline as SplineParams, reversed)
  }
  if (e.kind === 'fit_spline' && '_fitSpline' in e) {
    return spineFitSplineEdge(oc, scope, e._plane as PlaneLike, e._fitSpline as FitSplineParams, reversed)
  }
  return null
}

/**
 * Build a spine elliptical-arc edge, porting spineArcEdge's endpoint/winding
 * handling onto makeEllipseEdge. Deliberately NOT buildEllipseArcEdge (the
 * profile builder): a profile edge's direction is free until ShapeFix_Face
 * normalizes the face, but a spine edge's direction IS the sweep path, so a
 * backward chain walk must swap the endpoints AND flip the turn direction
 * exactly as spineArcEdge does -- the swap without the XOR flip re-introduces
 * the major-complement bug sweep.test.ts guards against.
 */
function spineEllipseArcEdge(
  oc: OccModule, scope: DisposeScope, plane: PlaneLike, el: EllipseParams, reversed: boolean,
): OccShape {
  const center3d = sketchToWorld2d(el.center, plane) as Vec3
  const theta = (el.theta * Math.PI) / 180
  const majorAxis = uvDirTo3d(plane, Math.cos(theta), Math.sin(theta))
  const u0 = (el.angle_start_deg * Math.PI) / 180
  const u1 = (el.angle_end_deg * Math.PI) / 180
  // Stored sweep: u0 -> u1, turning ccw ? +1 : -1. Walking the chain backward
  // swaps the endpoints AND flips the turn direction (as spineArcEdge does).
  const startU = reversed ? u1 : u0
  const endU = reversed ? u0 : u1
  const turnCcw = el.ccw !== reversed  // ccw XOR reversed
  if (turnCcw) {
    // Increasing param in the (majorAxis, normal x majorAxis) frame is CCW.
    let ue = endU
    while (ue <= startU) ue += 2 * Math.PI
    return makeEllipseEdge(oc, scope, center3d, plane.normal as Vec3, majorAxis, el.a, el.b, startU, ue)
  }
  // CW: flip the arc plane normal so the CW turn becomes increasing param, and
  // negate the params the way spineArcEdge does. The ellipse is symmetric about
  // both axes, so flipping the normal while keeping the same majorAxis only
  // reverses the parameterization direction; the curve itself is unchanged.
  const flipped: Vec3 = [-plane.normal[0], -plane.normal[1], -plane.normal[2]]
  let ue = -endU
  while (ue <= -startU) ue += 2 * Math.PI
  return makeEllipseEdge(oc, scope, center3d, flipped, majorAxis, el.a, el.b, -startU, ue)
}

/**
 * Build a spine cubic-Bezier edge, lifting the 4-point control polygon exactly
 * as the profile spline builder does (prismLineage buildWire's spline arm) and
 * reversing the pole order for a backward chain walk. A cubic Bezier reversed
 * pole-wise is the same curve traversed the other way.
 */
function spineSplineEdge(
  oc: OccModule, scope: DisposeScope, plane: PlaneLike, sp: SplineParams, reversed: boolean,
): OccShape {
  const poles = [sp.start, sp.c1, sp.c2, sp.end].map((p) => sketchToWorld2d(p, plane) as Vec3)
  return makeBezierEdge(oc, scope, reversed ? [...poles].reverse() : poles)
}

/**
 * Build a spine fit-spline edge from its fused chain. A backward chain walk
 * reverses the poles AND reflects the knots (`u_max - u`), so the same curve is
 * traversed the other way; lifting the poles to 3D is the only frame change.
 */
function spineFitSplineEdge(
  oc: OccModule, scope: DisposeScope, plane: PlaneLike, fp: FitSplineParams, reversed: boolean,
): OccShape {
  const poles = fp.poles.map((p) => sketchToWorld2d(p, plane) as Vec3)
  if (!reversed) return makeBSplineChainEdge(oc, scope, poles, fp.knots)
  const uMax = fp.knots[fp.knots.length - 1]
  return makeBSplineChainEdge(
    oc, scope,
    [...poles].reverse(),
    [...fp.knots].reverse().map(u => uMax - u),
  )
}

/** A sketch-plane direction lifted to 3D (no origin offset), for the ellipse axis. */
function uvDirTo3d(plane: PlaneLike, du: number, dv: number): Vec3 {
  const x = plane.x_axis
  const y = plane.y_axis
  return [du * x[0] + dv * y[0], du * x[1] + dv * y[1], du * x[2] + dv * y[2]]
}

/** The two endpoint coordinates of an edge (the explorer yields its 2 vertices). */
function edgeEndpoints(oc: OccModule, scope: DisposeScope, edge: OccShape): [number[], number[]] {
  const pts: number[][] = []
  const exp = scope.track(new oc.TopExp_Explorer_2(edge, oc.TopAbs_ShapeEnum.TopAbs_VERTEX, oc.TopAbs_ShapeEnum.TopAbs_SHAPE))
  while (exp.More()) {
    const v = scope.track(oc.TopoDS.Vertex_1(exp.Current()))
    const p = scope.track(oc.BRep_Tool.Pnt(v))
    pts.push([p.X(), p.Y(), p.Z()])
    exp.Next()
  }
  if (pts.length < 2) throw new Error('sweep: edge has fewer than 2 vertices')
  return [pts[0], pts[pts.length - 1]]
}

function dist3(a: number[], b: number[]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/**
 * Resolve one or more sweep path references to ordered world-space spine edges
 * (mirrors `_collect_path_edges`, extended for multi-pick / edge-precise
 * selection). All contributed edges must form one connected chain. Returns
 * [spineEdges, firstPathSketchId].
 *
 * Joint snapping: a curved edge's endpoints are forced onto its ideal curve by
 * OCC, so they sit ~1e-7..1e-6 off the solver's joint point (this is normal
 * kernel precision, NOT a solver defect). That sub-micron gap is above
 * BRepBuilderAPI_MakeWire's confusion tolerance, so a line FOLLOWING a curved
 * edge fails to attach and the wire collapses (the "second segment broken"
 * bug). We make the curved endpoints authoritative and build the neighbouring
 * line edges to those exact coordinates, so every joint coincides and the wire
 * assembles without relying on the solver hitting any particular precision.
 */
export function collectPathEdges(
  oc: OccModule,
  scope: DisposeScope,
  pathRefs: string | string[],
  globalRepo: Repository,
  options: PathPickOptions = {},
  featuresById: Record<string, Dict> = {},
): [OccShape[], string] {
  const [ordered, firstSketchId] = orderedPathWorldEdges(pathRefs, globalRepo, options, featuresById)
  // A closed curve is one edge with no joint to snap: it is the whole loop, and
  // its own builder already places both ends on the same point.
  if (ordered.length === 1 && ordered[0].edge._closed === true) {
    const closed = spineCurvedEdge(oc, scope, ordered[0].edge, false)
    if (closed !== null) return [[scope.track(closed)], firstSketchId]
  }
  return [spineEdgesFromChain(oc, scope, ordered), firstSketchId]
}

/** Build the chain's edges, snapping each joint to the curved edge that owns it
 *  (see the doc above). Split out so the closed-curve arm skips it. */
function spineEdgesFromChain(oc: OccModule, scope: DisposeScope, ordered: ChainEdge[]): OccShape[] {
  const n = ordered.length

  // Chain-forward intended endpoints (world topology coords) of each edge.
  const S = ordered.map(({ edge: e, reversed }) => (reversed ? e.end : e.start) as number[])
  const T = ordered.map(({ edge: e, reversed }) => (reversed ? e.start : e.end) as number[])

  // Build curved edges first and record their ACTUAL occ endpoints (the rigid
  // joints lines snap to). Match each occ vertex to the intended s/t by
  // proximity. A curved edge's endpoints are forced onto its ideal curve by
  // OCC, so they sit off the solver's joint point -- the reason the joints are
  // snapped here at all.
  const curvedShape: (OccShape | null)[] = new Array(n).fill(null)
  const cStart: number[][] = new Array(n)
  const cEnd: number[][] = new Array(n)
  ordered.forEach(({ edge: e, reversed }, i) => {
    const shp = spineCurvedEdge(oc, scope, e, reversed)
    if (shp === null) return
    const [v0, v1] = edgeEndpoints(oc, scope, shp)
    ;[cStart[i], cEnd[i]] = dist3(v0, S[i]) <= dist3(v1, S[i]) ? [v0, v1] : [v1, v0]
    curvedShape[i] = shp
  })

  // Canonical joint coordinate at each edge boundary: an adjacent curved
  // edge's actual endpoint wins; two lines already share an exact topology
  // vertex.
  const startOf = (i: number): number[] =>
    curvedShape[i] ? cStart[i] : i > 0 && curvedShape[i - 1] ? cEnd[i - 1] : S[i]
  const endOf = (i: number): number[] =>
    curvedShape[i] ? cEnd[i] : i < n - 1 && curvedShape[i + 1] ? cStart[i + 1] : T[i]

  return ordered.map(({ edge: e }, i) => {
    if (curvedShape[i] !== null) return scope.track(curvedShape[i] as OccShape)
    if (e.kind !== 'line') {
      throw new Error(`sweep: path edge kind '${e.kind as string}' is not supported`)
    }
    return scope.track(makeLineEdge(oc, scope, startOf(i) as Vec3, endOf(i) as Vec3))
  })
}

/** The helix id a path ref names, when its bare id carries a `_curve_`
 *  descriptor. A helix path is real 3D geometry, not sketch topology, so it
 *  takes a separate arm in path resolution. Only the bare `@<id>`/`$<id>` form
 *  names a helix: a slash form (`@hx1/e1`) names an entity inside a feature, so
 *  it is refused. The pre-canonicalization reader took the head of a slash form,
 *  which silently accepted a ref that never named a helix curve; that leniency
 *  is dropped because nothing emits the form (helix refs are minted bare). */
function helixPathRef(ref: string, globalRepo: Repository): string | null {
  const id = featureRefId(ref)
  if (id === null) return null
  return globalRepo.elements.get('_curve_' + id) !== undefined ? id : null
}

/** The helix ids a path pick names, deduped. A helix is real 3D geometry, so
 *  it can only be the path on its own (see resolvePathSpine). */
export function helixPathIds(pathRefs: readonly string[], globalRepo: Repository): string[] {
  return [...new Set(pathRefs.map((r) => helixPathRef(r, globalRepo)).filter((x): x is string => x !== null))]
}

/** The spine a path pick resolves to, with the helix facts the sweep's own
 *  guards read. A curve path takes the same resolution, so a thread can be
 *  patterned along the helix it was swept on. */
export interface SpinePath {
  edges: OccShape[]
  helix: boolean
  // The helix axis direction, absent on a sketch path.
  binormal: Vec3 | null
  helixPitch: number | null
  helixAxis: HelixAxis | null
}

export function resolvePathSpine(
  oc: OccModule,
  scope: DisposeScope,
  pathRefs: string[],
  globalRepo: Repository,
  featureId = '',
  featuresById: Record<string, Dict> = {},
  options: PathPickOptions = {},
): SpinePath {
  const helixIds = helixPathIds(pathRefs, globalRepo)
  if (helixIds.length > 0) {
    if (pathRefs.length !== helixIds.length || helixIds.length > 1) {
      throw new Error('sweep: a helix path must stand alone; mixing it with other path edges is not supported')
    }
    const desc = descriptorFromRepo(globalRepo, helixIds[0])
    if (desc === null) throw new Error(`sweep: helix path '${helixIds[0]}' has no curve descriptor`)
    return {
      edges: [scope.track(buildCurveEdge(oc, scope, desc))],
      helix: true,
      binormal: desc.axis,
      helixPitch: Math.abs(desc.pitch),
      helixAxis: { origin: desc.origin, axis: desc.axis },
    }
  }
  // A path sketch defined later in the document has a one-step fix; name it
  // instead of the generic "not found".
  const hint = pathReorderHint(pathRefs, globalRepo, featureId, featuresById)
  if (hint !== null) throw new Error(hint)
  return {
    edges: collectPathEdges(oc, scope, pathRefs, globalRepo, options, featuresById)[0],
    helix: false,
    binormal: null,
    helixPitch: null,
    helixAxis: null,
  }
}

/** Sample a profile boundary edge into 2D plane points, enough to bracket its
 *  axial span. Lines/splines use their control points; arcs/ellipses are sampled
 *  so an interior extremum (a bulge past the endpoints) is not missed. */
function edgeSample2d(e: Dict): number[][] {
  const kind = e.kind as string | undefined
  const pts: number[][] = []
  const push = (p: unknown): void => {
    if (Array.isArray(p) && p.length >= 2) pts.push([p[0] as number, p[1] as number])
  }
  if ((kind === 'arc' || kind === 'ellipse_arc' || kind === 'ellipse') && Array.isArray(e.center)) {
    const c = e.center as number[]
    const a = kind === 'arc' ? (e.radius as number) : (e.a as number)
    const b = kind === 'arc' ? (e.radius as number) : (e.b as number)
    const theta = (kind === 'arc' ? 0 : ((e.theta as number) ?? 0)) * (Math.PI / 180)
    const ccw = (e.ccw as boolean) ?? true
    let lo = kind === 'ellipse' ? 0 : ((e.angle_start_deg as number) ?? 0)
    let hi = kind === 'ellipse' ? 360 : ((e.angle_end_deg as number) ?? 360)
    if (!ccw) [lo, hi] = [hi, lo]
    const r0 = lo * (Math.PI / 180)
    const r1 = hi * (Math.PI / 180)
    for (let i = 0; i <= 48; i++) {
      const t = r0 + ((r1 - r0) * i) / 48
      pts.push([
        c[0] + a * Math.cos(t) * Math.cos(theta) - b * Math.sin(t) * Math.sin(theta),
        c[1] + a * Math.cos(t) * Math.sin(theta) + b * Math.sin(t) * Math.cos(theta),
      ])
    }
    return pts
  }
  push(e.start)
  push(e.end)
  push(e.c1)
  push(e.c2)
  return pts
}

/**
 * The profile's extent along the sweep's advance axis. A screw sweep repeats one
 * pitch apart, so a profile whose axial span reaches the pitch folds back onto
 * its previous turn. OCC builds that self-intersecting shell into a shape whose
 * BRepCheck verdict is still "valid" (measured: the volume just scales with the
 * profile height), so the overlap has to be caught from the geometry, not the
 * built solid's validity.
 */
function profileAxialSpan(loops: Dict[][], plane: PlaneLike, axis: Vec3): number {
  let lo = Infinity
  let hi = -Infinity
  for (const loop of loops) {
    for (const e of loop) {
      for (const p of edgeSample2d(e)) {
        const w = sketchToWorld2d(p, plane)
        const axial = w[0] * axis[0] + w[1] * axis[1] + w[2] * axis[2]
        if (axial < lo) lo = axial
        if (axial > hi) hi = axial
      }
    }
  }
  return Number.isFinite(lo) ? hi - lo : 0
}

/**
 * Sample the built spine for the station finder: one curve adaptor per spine
 * edge, parameterised over the edge's own range. The adaptors stay in `scope`
 * for the whole solve, so every section shares the same sampling.
 *
 * Re-exported so the sweep's own imports keep their shape; the sampler is
 * shared/pathSampler.ts because the curve pattern samples the same spine.
 */
export { spineSampler } from './shared/pathSampler'

/** The spine direction at a station, from two samples around its parameter.
 *  It only decides which way the section wire faces, so a fallback to the
 *  plane normal keeps a degenerate sample from failing the build. */
function stationTangent(sampler: SpineSampler, station: Station, fallback: Vec3): Vec3 {
  const t0 = Math.max(0, station.t - 1e-4)
  const t1 = Math.min(1, station.t + 1e-4)
  const a = sampler.sample(station.edge, t0)
  const b = sampler.sample(station.edge, t1)
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const len = Math.hypot(d[0], d[1], d[2])
  return len < 1e-12 ? fallback : [d[0] / len, d[1] / len, d[2] / len]
}

/**
 * The partial-profile sentence for entity-picked loops. Every closed loop the
 * assembler completed is swept, but a boundary it also diagnosed as unclosed or
 * leftover was only partly swept. Name the entities whose edges did not all
 * make it into a kept loop; an arc split can share one entity id with a kept
 * edge, so fall back to the chain reasons rather than claim "dropped 0 of N".
 *
 * Exported so the sentence can be pinned without OCC; returns null when the
 * assembler diagnosed nothing.
 */
export function entityLoopDropMessage(
  eids: Iterable<string>,
  loops: Dict[][],
  diags: ProfileLoopDiag[],
  sketch?: SketchNamingSource,
): string | null {
  if (diags.length === 0) return null
  const kept = new Set<string>()
  for (const loop of loops) {
    for (const edge of loop) {
      // A split topo edge carries `entity_id`; an undivided curve pulled from a
      // surface boundary carries `id`. Both name the entity that kept a loop.
      const id = typeof edge.entity_id === 'string' ? edge.entity_id : edge.id
      if (typeof id === 'string') kept.add(id)
    }
  }
  const picked = [...eids]
  const dropped = picked.filter((id) => !kept.has(id))
  if (dropped.length === 0) {
    return `the picked profile edges did not all form a closed loop: ${loopDiagReasons(diags).join('; ')}`
  }
  const named = dropped.map((id) => entityDisplayName(sketch, id) ?? 'a picked entity')
  return `dropped ${dropped.length} of ${picked.length} picked profile entities ` +
    `whose edges did not form a closed loop: ${named.join(', ')}`
}

/**
 * The one-step authoring fix for a sketch that exists later in the document,
 * or null when the id is absent or already earlier. `featuresById` preserves
 * document order, the same rule `postRegister.ts` and `pattern.ts` use, and a
 * later feature of another kind (a body, a helix) is not this mistake.
 */
function laterSketchReorderHint(
  sketchId: string,
  featureId: string,
  featuresById: Record<string, Dict>,
): string | null {
  if (featuresById[sketchId]?.kind !== 'sketch') return null
  const order = Object.keys(featuresById)
  const sweepAt = order.indexOf(featureId)
  if (sweepAt < 0 || order.indexOf(sketchId) <= sweepAt) return null
  // Name the row, not its id. The literal `reorder_features {...}` payload used
  // to follow this sentence; a person cannot type document ids, and an agent
  // reads the feature ids from the reply's structured rows, so the sentence
  // names the fix and leaves the command to the catalog.
  const rows = featureRows(featuresById)
  return `${sketchDisplayName(sketchId, rows)} is defined after ` +
    `${featureDisplayName(featuresById[featureId], rows)}; ` +
    'move it up with `reorder_features` (before this row)'
}

/** The reorder sentence for a sketch path defined after the sweep, or null
 *  when the path sketch is present, absent without a later feature, or its ref
 *  form cannot name one sketch (a `?` ancestry query keeps its own message). */
function pathReorderHint(
  pathRefs: string[],
  globalRepo: Repository,
  featureId: string,
  featuresById: Record<string, Dict>,
): string | null {
  for (const ref of pathRefs) {
    if (helixPathRef(ref, globalRepo) !== null) continue
    const picked = parseSketchEntityRef(ref)
    let sketchId: string
    if (picked !== null) {
      sketchId = picked.sketchId
    } else {
      try {
        sketchId = pathRefToSketchId(ref, globalRepo)
      } catch (err) {
        swallowUnlessTrap(err)
        continue
      }
    }
    if (globalRepo.elements.get('_pt_' + sketchId) !== undefined) continue
    const hint = laterSketchReorderHint(sketchId, featureId, featuresById)
    if (hint !== null) return hint
  }
  return null
}

/**
 * Check the one-profile form's placement. MakePipeShell carries the profile
 * rigidly from the spine start, so a profile beside the path, or off its plane,
 * keeps that offset and builds as drawn; the band in `profilePlacement` only
 * refuses a placement so far off that it is not this profile. The profile is
 * one face with possibly several filled groups and holes, so it passes when any
 * group takes the placement.
 */
function assertProfileOnPath(
  sampler: SpineSampler,
  plane: PlaneLike,
  loops: Dict[][],
  pathRefs: string[],
): void {
  let firstMiss: ProfileMiss | null = null
  for (const [outer, holes] of classifyLoops(loops)) {
    const outcome = profilePlacement(sampler, plane, outer, holes)
    if (outcome.ok) return
    firstMiss ??= outcome
  }
  if (firstMiss !== null) throw new Error(describeProfileMiss(firstMiss, pathRefs))
}

/**
 * The separate filled areas of a single-profile sweep, each as its outer loop
 * and holes. MakePipeShell takes one outer wire per section, so each area is
 * swept on its own and the results are joined afterward. Pieces that share an
 * edge (a disc split by a line) are one area: their common edges cancel and the
 * outline that is left is swept. Shared edges are found by vertex id, which only
 * one sketch keeps unique, so pieces of several sketches are not merged here.
 */
function sweepAreas(loops: Dict[][], oneSketch: boolean): Dict[][][] {
  let groups = classifyLoops(loops)
  if (groups.length > 1 && oneSketch) {
    const outline = dissolveAdjacentLoops(groups.map(([outer]) => outer))
    groups = classifyLoops([...outline, ...groups.flatMap(([, holes]) => holes)])
  }
  if (groups.length === 0) throw new Error('sweep: no closed profile found')
  return groups.map(([outer, holes]) => [outer, ...holes])
}

/** Which profile reference's sketch an area's outer loop came from. */
function areaSketchId(loops: Dict[][], refs: readonly ProfileReferenceLoops[]): string | null {
  const outer = loops[0] ?? []
  for (const ref of refs) {
    for (const loop of ref.loops) {
      if (loop === outer) return ref.sketchId
    }
  }
  const edgeSet = new Set<unknown>(outer)
  for (const ref of refs) {
    for (const loop of ref.loops) {
      if (loop.some((e) => edgeSet.has(e))) return ref.sketchId
    }
  }
  const outline = loopOutline(outer as LoopEdge[])
  for (const ref of refs) {
    for (const loop of ref.loops) {
      if (sameLoop(loopOutline(loop as LoopEdge[]), outline)) return ref.sketchId
    }
  }
  return null
}

/** Solve a sweep feature into the body store (mirrors `_solve_sweep`). */
export function solveSweep(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  featuresById: Record<string, Dict> = {},
): { [key: string]: unknown; status: string; body_id: string; body_ids?: string[] } {
  const featureId = (feature.id as string) ?? ''
  const sub = (feature.sweep as Dict) ?? {}
  const mergeTarget = (sub.merge_target as string) ?? null
  // Opt-in, absent means today's same-plane multi-profile sweep. Only a
  // document that sets it changes body or message.
  const multisection = sub.multisection === true

  const sketchRaw = sub.sketch
  const rawRefs: string[] = Array.isArray(sketchRaw)
    ? (sketchRaw as string[]).filter((s) => s)
    : sketchRaw
      ? [sketchRaw as string]
      : []
  const pathRaw = sub.path
  const pathRefs: string[] = Array.isArray(pathRaw)
    ? (pathRaw as string[]).filter((s) => s)
    : pathRaw
      ? [pathRaw as string]
      : []

  if (rawRefs.length === 0) throw new NeedsPickError('sweep: requires at least one profile reference')
  if (pathRefs.length === 0) throw new NeedsPickError('sweep: requires a path reference')
  // The chip refuses this mix; the same classifier refuses it in a document
  // that skipped the chip (hand-written or older), before any profile resolves.
  if (mixedProfileRefs(rawRefs)) {
    throw new Error(
      'sweep: a profile mixing picked faces/edges with sketch areas is not supported; ' +
        'use one or the other',
    )
  }

  // Partition profile refs. `entity:`/`vertex:` picks are edge-precise: only the
  // picked entity's edges contribute, and several picks on one sketch assemble
  // into a single loop. Region/sketch refs (`?`/`@`/`$`) keep routing through
  // collectExtrudeLoops, where face/region matching is already precise.
  const entityEidsBySketch = new Map<string, Set<string>>()
  const regionRefs: string[] = []
  for (const ref of rawRefs) {
    const picked = parseSketchEntityRef(ref)
    if (picked === null) {
      regionRefs.push(ref)
      continue
    }
    let set = entityEidsBySketch.get(picked.sketchId)
    if (!set) {
      set = new Set()
      entityEidsBySketch.set(picked.sketchId, set)
    }
    set.add(picked.eid)
  }

  const loopsByRef: ProfileReferenceLoops[] = []
  const cqFaces: OccShape[] = []
  // Multisection mode keeps each ref's loops on their OWN plane instead of
  // lifting them all through the first plane, so the sections stay where they
  // were drawn.
  const sectionRefs: { sketchId: string; plane: PlaneLike; loops: Dict[][] }[] = []
  let firstPt: PlaneLike | null = null
  let firstSketchId = ''
  // The realised precision of every profile sketch this sweep builds from; the
  // body carries the max (kernel/precision.ts).
  let precision: KernelPrecision | null = null
  const profileErrors: string[] = []
  const profileQueries: string[] = []
  // Referenced sketch areas and how many produced a loop (partial accounting).
  const unbuildableReasons: string[] = []
  let areaTotal = 0
  let areaBuilt = 0

  for (const sketchRef of [...new Set(regionRefs)]) {
    // A bare `$`/`@` ref names one sketch. When its plane is missing but the
    // sketch sits later in the document, the generic "sketch not found" hides
    // the one-step fix; a `?` ancestry query keeps its own message.
    const wholeId = featureRefId(sketchRef)
    if (wholeId !== null && globalRepo.elements.get('_pt_' + wholeId) === undefined) {
      const hint = laterSketchReorderHint(wholeId, featureId, featuresById)
      if (hint !== null) {
        profileErrors.push(hint)
        continue
      }
    }
    let resolved
    try {
      resolved = collectExtrudeLoops(oc, scope, table, sketchRef, globalRepo, partStore, featuresById)
    } catch (exc) {
      swallowUnlessTrap(exc)
      profileErrors.push(extractErrorMessage(exc))
      continue
    }
    if (resolved.face !== null) {
      cqFaces.push(resolved.face)
    } else if (multisection) {
      sectionRefs.push({ sketchId: resolved.sketchId, plane: resolved.plane, loops: resolved.loops })
      if (firstPt === null) {
        firstPt = resolved.plane
        firstSketchId = resolved.sketchId
      }
    } else {
      loopsByRef.push({ sketchId: resolved.sketchId, loops: resolved.loops, kind: resolved.kind })
      if (firstPt === null) {
        firstPt = resolved.plane
        firstSketchId = resolved.sketchId
      } else if (!samePlane(firstPt, resolved.plane)) {
        // Every loop below is lifted through firstPt's frame, so a second sketch
        // on a different plane would build its loops in the wrong place and
        // orientation; refuse it by name instead of building the wrong solid.
        throw new Error(
          `sweep: profile spans two different sketch planes (${sketchSubject(firstSketchId, featuresById)} and ` +
          `${sketchSubject(resolved.sketchId, featuresById)}); build one feature per plane, or set multisection ` +
          `to sweep through them as sections`,
        )
      }
    }
    precision = maxPrecision(precision, sketchPrecision(globalRepo, resolved.sketchId))
    const topo = (globalRepo.elements.get('_topo_' + resolved.sketchId) as Dict | undefined) ?? {}
    const report = profileAreaReport(
      resolved.profileSurfaces ?? [],
      resolved.builtSurfaces,
      resolved.loopDiags ?? [],
    )
    areaTotal += report.total
    areaBuilt += report.built
    for (const reason of report.reasons) {
      if (!unbuildableReasons.includes(reason)) unbuildableReasons.push(reason)
    }
    for (const surface of (topo.surfaces as Dict[]) ?? []) {
      profileQueries.push(...surfaceEntityIds(surface))
    }
  }

  // Edge-precise profiles: assemble the picked entities' topo edges into closed
  // loops (the same endpoint chaining collectExtrudeLoops uses for surfaces).
  for (const [sketchId, eids] of entityEidsBySketch) {
    const plane = globalRepo.elements.get('_pt_' + sketchId) as PlaneLike | undefined
    if (plane === undefined) {
      profileErrors.push(
        laterSketchReorderHint(sketchId, featureId, featuresById) ??
        "the profile's sketch was not found; pick the profile again",
      )
      continue
    }
    const topo = (globalRepo.elements.get('_topo_' + sketchId) as Dict | undefined) ?? {}
    precision = maxPrecision(precision, sketchPrecision(globalRepo, sketchId))
    const edges = ((topo.edges as Dict[]) ?? []).filter((e) => eids.has(e.entity_id as string))
    // An undivided curve (a lone circle, or the outer boundary of a ring) has no
    // split edges in `topo.edges`; its geometry lives in the surface boundary.
    // Pull that boundary for an entity the edge list did not supply, so an
    // entity pick answers the same curve the viewport shows. The first surface
    // that names the entity wins: a nested loop appears again as its container's
    // hole, and adding both copies would duplicate the wire.
    const supplied = new Set(edges.map((e) => e.entity_id as string))
    for (const eid of eids) {
      if (supplied.has(eid)) continue
      for (const surface of (topo.surfaces as Dict[]) ?? []) {
        const boundaries = [
          (surface.boundary as Dict[]) ?? [],
          ...((surface.holes as Dict[][] | undefined) ?? []),
        ]
        const mine = boundaries.flat().filter((e) => (e.id ?? e.entity_id) === eid)
        if (mine.length === 0) continue
        edges.push(...mine)
        supplied.add(eid)
        break
      }
    }
    const diags: ProfileLoopDiag[] = []
    const loops = extractProfileLoops([{ boundary: edges }], diags)
    if (loops.length === 0) {
      profileErrors.push(
        `sweep: the picked profile edges do not form a closed loop in ${sketchSubject(sketchId, featuresById)}`,
      )
      continue
    }
    const message = entityLoopDropMessage(eids, loops, diags, featuresById[sketchId])
    if (message !== null) profileErrors.push(`sweep: ${message}`)
    for (const surface of (topo.surfaces as Dict[]) ?? []) {
      profileQueries.push(...surfaceEntityIds(surface))
    }
    if (multisection) {
      sectionRefs.push({ sketchId, plane, loops })
      if (firstPt === null) {
        firstPt = plane
        firstSketchId = sketchId
      }
    } else {
      loopsByRef.push({ sketchId, loops, kind: 'curve' })
      if (firstPt === null) {
        firstPt = plane
        firstSketchId = sketchId
      } else if (!samePlane(firstPt, plane)) {
        // Every loop below is lifted through firstPt's frame, so a second sketch
        // on a different plane would build its loops in the wrong place and
        // orientation; refuse it by name instead of building the wrong solid.
        throw new Error(
          `sweep: profile spans two different sketch planes (${sketchSubject(firstSketchId, featuresById)} and ` +
          `${sketchSubject(sketchId, featuresById)}); build one feature per plane, or set multisection ` +
          `to sweep through them as sections`,
        )
      }
    }
  }

  let allLoops = joinProfileReferences(loopsByRef)
  if (profileErrors.length && cqFaces.length === 0 && allLoops.length === 0 && sectionRefs.length === 0) {
    throw new Error(profileErrors.join('; '))
  }
  if (multisection && cqFaces.length > 0) {
    throw new Error('sweep: face profiles are not yet supported; use a sketch profile')
  }
  if (cqFaces.length > 0 && allLoops.length > 0) {
    // Both were built; the leaf sweeps only the loops, so a mixed pick would
    // silently drop the faces and leave profile_queries naming geometry the
    // body does not contain. Refuse it by name instead.
    throw new Error(
      'sweep: a profile mixing picked faces/edges with sketch areas is not supported; ' +
        'use one or the other',
    )
  }
  if (cqFaces.length > 0 && allLoops.length === 0) {
    throw new Error('sweep: face profiles are not yet supported; use a sketch profile')
  }
  let profileAreas: Dict[][][] = []
  let areaInputs: SweepProfileArea[] = []
  if (!multisection) {
    if (allLoops.length === 0) throw new Error('sweep: no closed profile found')
    const oneSketch = new Set(loopsByRef.map((r) => r.sketchId)).size === 1
    profileAreas = sweepAreas(allLoops, oneSketch)
    allLoops = profileAreas.flat()
    areaInputs = profileAreas.map((loops) => ({
      loops: loops as LoopEdge[][],
      sketchId: oneSketch
        ? (loopsByRef[0]?.sketchId ?? firstSketchId)
        : (areaSketchId(loops, loopsByRef) ?? firstSketchId),
    }))
  }

  // Every outer loop is one section; a section with a hole has no meaning here
  // (the pipe shell carries one boundary per section), so refuse it by name
  // rather than dropping the hole. The one-profile path carries its holes as
  // inner shells and cuts them, so this limit is a multisection one.
  const sectionInputs: SectionInput[] = []
  if (multisection) {
    // Count the outer loops within each sketch so the refusal names the loop the
    // user drew, not a flattened station number that reads as a pick position.
    const outerLoopsBySketch = new Map<string, number>()
    for (const ref of sectionRefs) {
      for (const [outer, holes] of classifyLoops(ref.loops)) {
        const loop = (outerLoopsBySketch.get(ref.sketchId) ?? 0) + 1
        outerLoopsBySketch.set(ref.sketchId, loop)
        if (holes.length > 0) {
          throw new Error(
            `sweep: ${sketchSubject(ref.sketchId, featuresById)}, loop ${loop} has a hole; a multisection section must be one ` +
            'outer loop. Sweep the outer loops in one feature and the inner loops in a second cut ' +
            'feature, naming its merge_target.',
          )
        }
        sectionInputs.push({ sketchId: ref.sketchId, plane: ref.plane, loop: outer, loopIndex: loop })
      }
    }
    if (sectionInputs.length < 2) {
      // A ref that failed to resolve is the cause the user needs to see; only
      // with no failure at all is "needs two sections" the whole story.
      if (profileErrors.length > 0) throw new Error(profileErrors.join('; '))
      throw new Error('sweep: multisection needs at least two sections')
    }
  }

  // A curve path (a helix) is built from its descriptor; a sketch path keeps
  // the existing topology route. In v1 a helix path stands alone.
  const helixIds = helixPathIds(pathRefs, globalRepo)
  if (multisection && helixIds.length > 0) {
    throw new Error('sweep: a multisection sweep cannot follow a helix path')
  }
  const spine = resolvePathSpine(oc, scope, pathRefs, globalRepo, featureId, featuresById)
  const spineEdges = spine.edges
  const binormal = spine.binormal
  const helixPath = spine.helix
  const helixPitch = spine.helixPitch
  // A helix sweep's axis line, for the boolean clean's coaxial-wall guard.
  const helixAxis = spine.helixAxis

  // A profile whose axial span reaches the pitch overlaps its previous turn.
  // Refuse it before building; the self-intersecting shell OCC returns from
  // MakePipeShell otherwise passes BRepCheck_Analyzer (see profileAxialSpan).
  if (helixPath && binormal !== null && helixPitch !== null) {
    const span = profileAxialSpan(allLoops, firstPt as PlaneLike, binormal)
    if (span >= helixPitch - TOL_LENGTH_SLACK) {
      throw new Error('sweep: profile overlaps the next turn: pitch < profile height')
    }
  }

  const partId = 'body_' + featureId
  const result: { [key: string]: unknown; status: string; body_id: string; body_ids?: string[] } = { status: 'ok', body_id: partId }
  const operation = ((sub.operation as string) ?? 'add') as PartOperation

  // Both forms sample the same spine: the station rule is one rule, and the
  // one-profile form only differs in its slope floor.
  if (multisection && spineEdges.length === 0) throw new Error('sweep: empty path')
  const sampler = spineSampler(oc, scope, spineEdges)
  // In multisection mode each section is swept where it was drawn, in station
  // order derived from the path; the single-profile path below is untouched.
  let sections: SweepSection[] = []
  let opSketchId = firstSketchId
  if (multisection) {
    sections = orderSections(sectionInputs, sampler).map((s) => ({
      sketchId: s.sketchId,
      loopIndex: s.loopIndex,
      plane: s.plane,
      loop: s.loop,
      tangent: stationTangent(sampler, s.station, s.plane.normal as Vec3),
      sectionIndex: s.sectionIndex,
    }))
  } else {
    // MakePipeShell carries the profile from the spine start as drawn, offset
    // included, so a profile beside the path or off its plane is a legitimate
    // placement. Only a placement farther off than the profile's own size is
    // refused before the build; the check never pins the profile to the start.
    assertProfileOnPath(sampler, firstPt as PlaneLike, allLoops, pathRefs)
  }

  let lineage: LineageResult
  if (multisection) {
    const multi = sweepSectionsWithLineage(
      oc, scope, sections, spineEdges, featureId, sub.transition === 'round',
    )
    opSketchId = multi.namingSketchId
    lineage = multi
  } else {
    lineage = sweepProfileAreasWithLineage(
      oc, scope, areaInputs, firstPt as PlaneLike, spineEdges, featureId,
      binormal, sub.transition === 'round',
    )
  }
  const swept = scope.track(lineage.solid)
  for (const e of spineEdges) scope.release(e)
  // A profile taller than the pitch (or wider than the radius) makes the shell
  // self-intersect; the named error is clearer than a bare invalid-solid
  // message and must never crash the worker.
  if (helixPath && !scope.track(new oc.BRepCheck_Analyzer(swept, true, false, false)).IsValid_2()) {
    throw new Error('sweep: profile overlaps the next turn: pitch < profile height')
  }

  const opResult = applyPartOperation(oc, scope, table, {
    toolShape: swept,
    partStore,
    operation,
    mergeTarget,
    partId,
    featureId,
    sketchId: opSketchId,
    opName: 'sweep',
    profileQueries,
    faceNames: lineage.faceNames,
    edgeNames: lineage.edgeNames,
    faceAncestry: lineage.faceAncestry,
    edgeAncestry: lineage.edgeAncestry,
    capAncestry: lineage.capAncestry,
    precision,
    helixAxis,
  })
  Object.assign(result, opResult)

  if (profileErrors.length) {
    result.status = 'partial'
    result.exception = profileErrors.join('; ')
  }
  if (unbuildableReasons.length > 0) {
    // The same partial accounting extrude and revolve give: a referenced area
    // that did not build is geometry the user drew and can see, and the sweep
    // must say so instead of sweeping the remainder as if that were the ask.
    result.status = 'partial'
    const message =
      `sweep: built ${areaBuilt} of ${areaTotal} profile areas; ` +
      unbuildableReasons.join('; ')
    result.exception = result.exception === undefined ? message : `${result.exception}; ${message}`
  }

  return result
}
