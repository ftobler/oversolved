// Direction resolution and the 3D line/direction/axis query resolvers shared
// by the array, revolve and sweep leaves. The line/direction math is pure; an
// axis carrier's SENSE (which way along its own axis a cylinder, cone or
// circular edge points) needs the face, so that half lives in axisSense.ts and
// is reached only from the strict direction resolver.

import type { Repository } from '../../query'
import type { PartSolid } from '../../types3d'
import { isFaceRestriction } from '../../occ/primitives'
import { axisOfPlaneRecord, lookupPlaneRecord, sketchToWorld2d, type PlaneLike } from './planes'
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
 * face (its `surface_frame`), and a plane record as its normal through its
 * origin (`plane_axis`; see planes.ts planeAsAxis). A planar face is NOT
 * handled here: the line resolvers fall back to its normal themselves, and an
 * axis consumer refuses it.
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

  // One lookup for the whole resolver: the plane branch reads the record as an
  // axis, and the edge/face/curve branches below read the same record instead of
  // querying the ref again. The lookup translates the bare Front/Top/Right
  // spelling (the repo only holds the builtin_plane_* keys) and falls back to a
  // bare plane id, which `globalRepo.query` alone does not.
  const record = lookupPlaneRecord(globalRepo, query, partStore as Record<string, PartSolid> | null)
  const plane = axisOfPlaneRecord(record)
  if (plane !== null) {
    return { kind: 'plane_axis', axis: plane.direction, origin: plane.origin, xAxis: plane.xAxis }
  }

  const data = record as Dict | null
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

  // Cylindrical face: the analytic surface frame is the only source of the
  // axis line, because a partially wrapped cylinder's area centroid sits off
  // its axis (the gear report: the copies rode a ring beside the disc). The
  // payload's bare `axis` stays for direction consumers; without a frame there
  // is no axis point to give, and the callers refuse rather than guess.
  if (data.type === 'cylinderface') {
    const sf = data.surface_frame as { origin?: number[]; axis?: number[]; radius?: number } | undefined
    const frameOrigin = Array.isArray(sf?.origin) ? sf.origin as number[] : null
    const dir = Array.isArray(sf?.axis) ? normalize3(sf.axis as number[]) : null
    if (frameOrigin !== null && frameOrigin.length >= 3 && dir) {
      const radius = typeof sf?.radius === 'number' ? sf.radius : undefined
      return {
        kind: 'cylinderface', axis: dir, origin: [frameOrigin[0], frameOrigin[1], frameOrigin[2]],
        radius, faceRef: query,
      }
    }
  }

  return null
}

/**
 * One query read as a direction plus, when the record names one, a point on
 * that line. Circular/linear references (a plane record included, as its normal
 * through its origin) go through resolveCircularReference; a planar face falls
 * back to its normal (the array runs along it).
 *
 * `origin` is null for a record with a normal and no point (a coerced body pick
 * read as a direction): a direction needs no origin, and no caller may invent a
 * world-origin one. `faceType` names the face record the normal came from; an
 * axis consumer refuses a flat face (its centroid is an arbitrary line beside
 * the true axis, off-centre the same way the gear's flat top face was) and
 * reads nothing from any other face, because a face gives a direction only.
 */
function resolveQueryLine(
  query: string,
  globalRepo: Repository,
  partStore: Dict | null,
): { dir: number[]; origin: number[] | null; faceType: string | null } | null {
  const circ = resolveCircularReference(query, globalRepo, partStore)
  if (circ) return { dir: circ.axis, origin: [...circ.origin], faceType: null }

  if (!query) return null
  const data = globalRepo.query(query, null, partStore) as Dict | null
  if (!data) return null

  // Planar face: the array runs along the face normal.
  if ('normal' in data) {
    const dir = normalize3(data.normal as number[])
    if (dir) {
      const origin = (data.origin as number[] | undefined) ?? (data.centroid as number[] | undefined)
      return {
        dir,
        origin: Array.isArray(origin) ? [...origin] : null,
        faceType: isFaceRestriction(String(data.type ?? '')) ? String(data.type) : null,
      }
    }
  }

  return null
}

/** The refusal a flat face earns as an axis: it gives a direction, not an
 *  axis, and the message names the picks that do carry one. */
function faceAxisRefusal(leaf: string): Error {
  return new Error(
    `${leaf}: a flat face gives a direction, not an axis; ` +
    'pick a cylinder face, a circular edge or a straight edge',
  )
}

/** The line an axis consumer may rotate or measure about: the point is
 *  required, and a flat face is refused by name. Another face (a curved one
 *  without an analytic frame) has no axis point to give, so it resolves to
 *  nothing and the caller names the pick in its own sentence. */
function resolveAxisLine(
  query: string,
  globalRepo: Repository,
  partStore: Dict | null,
  leaf: string,
): { start: number[]; dir: number[] } | null {
  const line = resolveQueryLine(query, globalRepo, partStore)
  if (!line) return null
  if (line.faceType === 'flatface') throw faceAxisRefusal(leaf)
  if (line.faceType !== null || line.origin === null) return null
  return { start: line.origin, dir: line.dir }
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
  const line = resolveQueryLine(query, globalRepo, partStore)
  return line ? line.dir : fallback
}

/**
 * Resolve an axis query to (origin, unit direction) (mirrors `_resolve_axis_query`).
 * Same data shapes as `resolveDirectionQuery`; the axis origin is the line start.
 * Returns the fallbacks when the query is empty or yields no usable axis, and a
 * record that carries a direction but no point is no usable axis.
 */
export function resolveAxisQuery(
  query: string,
  globalRepo: Repository,
  fallbackOrigin: number[],
  fallbackDirection: number[],
  partStore: Record<string, unknown> | null = null,
): [number[], number[]] {
  const line = resolveQueryLine(query, globalRepo, partStore)
  if (line === null || line.origin === null) return [fallbackOrigin, fallbackDirection]
  return [[...line.origin], line.dir]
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
  const line = resolveQueryLine(query, globalRepo, partStore)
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
  if (data?.type !== 'coneface') {
    // A cylinder face with a frame resolved above. Without one, its bare `axis`
    // is still the analytic direction (a DIRECTION needs no origin point), so a
    // linear direction pick keeps its free-end sense.
    if (data?.type === 'cylinderface' && Array.isArray(data.axis)) {
      return { kind: 'cylinderface', axis: normalize3(data.axis as number[]) }
    }
    return null
  }
  const frame = data.surface_frame as { axis?: number[] } | undefined
  const raw = Array.isArray(frame?.axis) ? normalize3(frame.axis as number[]) : null
  return { kind: 'coneface', axis: raw }
}

/**
 * Resolve an axis query to (origin, unit direction), or `null` when the query is
 * empty or does not resolve to a usable edge/face. The strict counterpart to
 * `resolveAxisQuery`; the circular pattern leaf treats `null` as a solve error so
 * an unpicked axis never rotates about an arbitrary line.
 *
 * A flat face is refused outright (a face is a direction, not an axis), and
 * `leaf` names the calling feature in that sentence.
 */
export function resolveAxisQueryStrict(
  query: string,
  globalRepo: Repository,
  partStore: Record<string, unknown> | null = null,
  leaf = 'pattern',
): [number[], number[]] | null {
  const line = resolveAxisLine(query, globalRepo, partStore, leaf)
  return line ? [[...line.start], line.dir] : null
}
