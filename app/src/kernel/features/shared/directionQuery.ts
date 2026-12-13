// Direction resolution and the 3D line/direction/axis query resolvers shared
// by the array, revolve and sweep leaves. The line/direction math is pure; an
// axis carrier's SENSE (which way along its own axis a cylinder, cone or
// circular edge points) needs the face, so that half lives in axisSense.ts and
// is reached only from the strict direction resolver.

import type { Repository } from '../../query'
import type { PartSolid } from '../../types3d'
import { planeAsAxis, sketchToWorld2d, type PlaneLike } from './planes'
import { resolveAxisCarrier, type AxisCarrierKind, type AxisSenseContext } from './axisSense'

type Dict = Record<string, unknown>

/**
 * Resolve an extrude/revolve direction string to (direction_vec, distance,
 * effective_plane) (mirrors `_resolve_direction`). `reverse` flips the normal;
 * `symmetric` keeps the normal but shifts the plane origin back by half the
 * distance so the solid straddles the sketch plane.
 */
export function resolveDirection(
  normal: number[],
  pt: PlaneLike,
  direction: string,
  distance: number,
): [number[], number, PlaneLike] {
  if (direction === 'reverse') {
    return [normal.map((n) => -n), distance, pt]
  }
  if (direction === 'symmetric') {
    const directionVec = [...normal]
    const shift = normal.map((n) => (-n * distance) / 2)
    const shifted: PlaneLike = {
      origin: [pt.origin[0] + shift[0], pt.origin[1] + shift[1], pt.origin[2] + shift[2]],
      x_axis: pt.x_axis,
      y_axis: pt.y_axis,
      normal: pt.normal,
    }
    return [directionVec, distance, shifted]
  }
  return [[...normal], distance, pt]
}

function normalize3(d: number[]): number[] | null {
  const length = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2])
  if (length > 1e-12) return [d[0] / length, d[1] / length, d[2] / length]
  return null
}

/**
 * A reference reduced to the axis/radius/extent a helix (or any circular
 * consumer) needs, resolved from the repo. `faceRef` is the original query when
 * `kind` is a cylinder face, so a caller can reach the OCC surface for the
 * radius and axial extent the repo entry does not carry.
 */
export interface CircularReference {
  kind: 'cylinderface' | 'circular_edge' | 'sketch_circle' | 'straight_edge' | 'sketch_line' | 'plane_axis'
  axis: number[]
  origin: number[]
  radius?: number
  xAxis?: number[]
  extent?: number
  faceRef?: string
}

/**
 * Resolve a query to a circular/linear reference, shared by the direction/axis
 * resolvers and the helix leaf. Handles straight edge ({start, end}), circular/
 * arc/ellipse edge ({center, axis}), sketch line/circle/arc
 * ({external_params, kind}) lifted through the sketch plane, cylindrical
 * face (type + axis), and a plane record as its normal through its origin
 * (`plane_axis`; see planes.ts planeAsAxis). A planar face is NOT handled here:
 * the direction resolvers fall back to its normal themselves.
 *
 * Edge payloads from edgeAncestryPayload carry all geometry keys regardless of
 * the actual edge kind, with undefined for inapplicable fields; truthy checks
 * guard against mismatches.
 */
export function resolveCircularReference(
  query: string,
  globalRepo: Repository,
  partStore: Record<string, unknown> | null,
): CircularReference | null {
  if (!query) return null

  // A plane record is an axis: the line through its origin along its unit
  // normal. Read first so the bare Front/Top/Right spelling resolves too (the
  // repo only holds the builtin_plane_* keys, and planeAsAxis is the one
  // spelling path that translates them), and so a plane never falls through to
  // the direction resolvers' flat-face normal fallback. It carries no radius
  // and no extent, because a plane has neither. A flat B-rep face is not a
  // plane here, so that fallback still serves it.
  const plane = planeAsAxis(globalRepo, query, partStore as Record<string, PartSolid> | null)
  if (plane !== null) {
    return { kind: 'plane_axis', axis: plane.direction, origin: plane.origin, xAxis: plane.xAxis }
  }

  const data = globalRepo.query(query, null, partStore) as Dict | null
  if (!data) return null

  // Circular / arc / ellipse edge: truthy center/axis. Checked BEFORE the
  // straight branch because a registered helix carries BOTH (center/axis for
  // its axis, start/end for its endpoints); it is a curve about an axis, so
  // `@<helixId>` must resolve to that axis, not to its start-to-end chord.
  if (data.center && data.axis) {
    const dir = normalize3(data.axis as number[])
    if (dir) {
      const center = [...(data.center as number[])]
      const radius = typeof data.radius === 'number' ? data.radius : undefined
      const xAxis = Array.isArray(data.x_axis) ? (data.x_axis as number[]) : undefined
      return { kind: 'circular_edge', axis: dir, origin: center, radius, xAxis }
    }
  }

  // Straight 3D edge: truthy start/end (circular edges carry undefined start/end).
  if (data.start && data.end) {
    const start = data.start as number[]
    const end = data.end as number[]
    const dir = normalize3([end[0] - start[0], end[1] - start[1], end[2] - start[2]])
    if (dir) {
      const extent = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2])
      return { kind: 'straight_edge', axis: dir, origin: start, extent }
    }
  }

  // Sketch line / circle / arc: lifted through the sketch plane.
  if (data && 'external_params' in data) {
    const sketchId = (data.sketch_id as string) ?? ''
    const plane = sketchId ? (globalRepo.elements.get('_pt_' + sketchId) as PlaneLike | undefined) : undefined
    if (plane) {
      const params = data.external_params as number[]
      if (data.kind === 'line') {
        const start = sketchToWorld2d(params.slice(0, 2), plane)
        const end = sketchToWorld2d(params.slice(2, 4), plane)
        const dir = normalize3([end[0] - start[0], end[1] - start[1], end[2] - start[2]])
        if (dir) {
          const extent = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2])
          return { kind: 'sketch_line', axis: dir, origin: start, extent }
        }
      } else if (data.kind === 'circle' || data.kind === 'arc') {
        // Circle/arc centre in 2D [cx, cy] → 3D; axis = sketch plane normal.
        const center = sketchToWorld2d(params.slice(0, 2), plane)
        const dir = normalize3(plane.normal)
        if (dir) {
          const radius = Number.isFinite(params[2]) ? params[2] : undefined
          return { kind: 'sketch_circle', axis: dir, origin: center, radius, xAxis: [...plane.x_axis] }
        }
      }
    }
  }

  // Cylindrical face: prefer surface_frame (the analytic axis origin) over
  // the centroid, which for a partial cylinder may not lie on the axis.
  if (data.axis && data.type === 'cylinderface') {
    const dir = normalize3(data.axis as number[])
    if (dir) {
      const sf = (data.surface_frame as { origin?: number[]; axis?: number[]; radius?: number } | undefined)
      const origin = sf?.origin ?? (data.origin as number[] | undefined) ?? (data.centroid as number[] | undefined) ?? [0, 0, 0]
      const radius = typeof sf?.radius === 'number' ? sf.radius : undefined
      return { kind: 'cylinderface', axis: dir, origin: [...origin], radius, faceRef: query }
    }
  }

  return null
}

/**
 * Resolve a query to a 3D line {start, direction}, shared by the direction/axis
 * resolvers. Circular/linear references (a plane record included, as its normal
 * through its origin) go through resolveCircularReference; a planar face falls
 * back to its normal (the array runs along it).
 */
function resolveQueryToLine(
  query: string,
  globalRepo: Repository,
  partStore: Record<string, unknown> | null,
): { start: number[]; dir: number[] } | null {
  const circ = resolveCircularReference(query, globalRepo, partStore)
  if (circ) return { start: [...circ.origin], dir: circ.axis }

  if (!query) return null
  const data = globalRepo.query(query, null, partStore) as Dict | null
  if (!data) return null

  // Planar face: the array runs along the face normal.
  if ('normal' in data) {
    const dir = normalize3(data.normal as number[])
    if (dir) {
      const origin = (data.origin as number[] | undefined) ?? (data.centroid as number[] | undefined) ?? [0, 0, 0]
      return { start: [...origin], dir }
    }
  }

  return null
}

/**
 * Resolve a direction query to a unit vector (mirrors `_resolve_direction_query`).
 * Handles both 3D edge results ({start, end}) and 2D sketch-line results
 * ({external_params, kind: "line", sketch_id}) lifted through their plane.
 * Returns `fallback` when the query is empty or yields no usable direction.
 */
export function resolveDirectionQuery(
  query: string,
  globalRepo: Repository,
  fallback: number[],
  partStore: Record<string, unknown> | null = null,
): number[] {
  const line = resolveQueryToLine(query, globalRepo, partStore)
  return line ? line.dir : fallback
}

/**
 * Resolve an axis query to (origin, unit direction) (mirrors `_resolve_axis_query`).
 * Same data shapes as `resolveDirectionQuery`; the axis origin is the line start.
 * Returns the fallbacks when the query is empty or yields no usable axis.
 */
export function resolveAxisQuery(
  query: string,
  globalRepo: Repository,
  fallbackOrigin: number[],
  fallbackDirection: number[],
  partStore: Record<string, unknown> | null = null,
): [number[], number[]] {
  const line = resolveQueryToLine(query, globalRepo, partStore)
  return line ? [[...line.start], line.dir] : [fallbackOrigin, fallbackDirection]
}

/**
 * Resolve a direction query to a unit vector, or `null` when the query is empty
 * or does not resolve to a usable edge/face. Unlike `resolveDirectionQuery`
 * there is no silent world-axis fallback: the pattern leaf treats `null` as a
 * solve error so an unpicked direction never arrays along an arbitrary axis.
 *
 * An axis carrier (cylindrical face, conical face, circular edge, sketch
 * circle) resolves to its own axis, then to the free-end sense when a context
 * is supplied (axisSense.ts). Without a context the raw axis sense is used,
 * which is what a pure caller can know.
 */
export function resolveDirectionQueryStrict(
  query: string,
  globalRepo: Repository,
  partStore: Record<string, unknown> | null = null,
  axisContext: AxisSenseContext | null = null,
): number[] | null {
  if (!query) return null
  const carrier = resolveAxisCarrierRef(query, globalRepo, partStore)
  if (carrier !== null) {
    if (axisContext === null || partStore === null) return carrier.axis
    const sense = resolveAxisCarrier(
      carrier.kind, query,
      carrier.axis === null ? null : carrier.axis as [number, number, number],
      axisContext, globalRepo, partStore,
    )
    return sense?.direction ?? carrier.axis
  }
  const line = resolveQueryToLine(query, globalRepo, partStore)
  return line ? line.dir : null
}

/** The axis carrier a query names, with its raw axis when the payload carries
 *  one. A cylindrical face carries `axis`; a conical face does not (only the
 *  tessellated face datum has a surface frame), so its sense is read from OCC
 *  when a context is supplied; a circular edge and a sketch circle come from
 *  the circular reference. A straight edge, a sketch line or a planar face is
 *  not an axis carrier. A plane is not one either: it has no free end, so the
 *  plane's normal sense is the sense. */
export function resolveAxisCarrierRef(
  query: string,
  globalRepo: Repository,
  partStore: Dict | null,
): { kind: AxisCarrierKind; axis: number[] | null } | null {
  if (!query) return null
  const circ = resolveCircularReference(query, globalRepo, partStore)
  if (circ !== null
    && (circ.kind === 'cylinderface' || circ.kind === 'circular_edge' || circ.kind === 'sketch_circle')) {
    return { kind: circ.kind, axis: circ.axis }
  }
  const data = globalRepo.query(query, null, partStore) as Dict | null
  if (data?.type !== 'coneface') return null
  const frame = data.surface_frame as { axis?: number[] } | undefined
  const raw = Array.isArray(frame?.axis) ? normalize3(frame.axis as number[]) : null
  return { kind: 'coneface', axis: raw }
}

/**
 * Resolve an axis query to (origin, unit direction), or `null` when the query is
 * empty or does not resolve to a usable edge/face. The strict counterpart to
 * `resolveAxisQuery`; the circular pattern leaf treats `null` as a solve error so
 * an unpicked axis never rotates about an arbitrary line.
 */
export function resolveAxisQueryStrict(
  query: string,
  globalRepo: Repository,
  partStore: Record<string, unknown> | null = null,
): [number[], number[]] | null {
  const line = resolveQueryToLine(query, globalRepo, partStore)
  return line ? [[...line.start], line.dir] : null
}
