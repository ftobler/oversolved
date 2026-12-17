// The helix leaf. It resolves the reference to an axis/radius/extent (the OCC
// surface for a cylinder face; the repo payload for edges, sketch curves and
// planes, where the axis is the plane's normal through its own origin and the
// radius has to be entered), computes the parameters with helixMath, and
// registers the curve as PLAIN DATA
// under `_curve_<id>` plus a bare-id axis entry and the two endpoints, exactly
// as solvePlane registers its frame. A helix is not a body: it never touches
// partStore. The OCC edge is rebuilt on demand by occ/helixEdge.buildCurveEdge,
// so a checkpoint restore needs no special handling.

import type { Repository } from '../query'
import type { OccModule, OccShape } from '../occ/occTypes'
import type { DisposeScope } from '../occ/disposeScope'
import type { HandleTable } from '../occ/handleTable'
import type { PartSolid } from '../types3d'
import { sortedFacesOf } from '../occ/faceLoops'
import { findPartForRef, remapFaceIndex, SLASH_FACE } from './faceProfile'
import { resolveCircularReference } from './shared/directionQuery'
import {
  helixFrame,
  helixPoint,
  helixSamples,
  endParam,
  resolveHelixParams,
  type HelixDescriptor,
  type HelixReference,
  type Vec3,
} from './helixMath'
import type { HelixFeatureDef } from '@/types/cad'
import { NeedsPickError } from '../errors'

type Dict = Record<string, unknown>

// Points per turn in the display polyline. 24 keeps a helix as fine as the mesh
// edges beside it (the mesher's angular deflection) without bloating the doc.
const POINTS_PER_TURN = 24

function normalize(v: number[]): Vec3 | null {
  const n = Math.hypot(v[0], v[1], v[2])
  if (n < 1e-12) return null
  return [v[0] / n, v[1] / n, v[2] / n]
}

/** The OCC face a face pick names, via its body and (UUID-remapped) index. */
function occFaceForRef(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  refStr: string,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
): OccShape {
  const slash = SLASH_FACE.exec(refStr)
  let part: PartSolid | null
  let faceIndex: number
  // Only a persisted slash index needs the UUID remap. A repo query already
  // resolved to the CURRENT face index, which stays valid even when that face
  // carries no construction UUID (a partly named body); remapping it would
  // refuse a live pick, as the profile path's repo branch also does not.
  const persisted = slash !== null
  if (slash) {
    part = findPartForRef(partStore, slash[1])
    faceIndex = parseInt(slash[2], 10)
  } else {
    const entry = globalRepo.query(refStr, null, partStore) as Dict | null
    const partId = entry?.body_id as string | undefined
    const idx = entry?.face_index as number | undefined
    if (partId === undefined || idx === undefined) {
      throw new Error(`helix: reference ${JSON.stringify(refStr)} is not a part face`)
    }
    part = partStore[partId] ?? null
    faceIndex = idx
  }
  if (part === null || part.shape === null) throw new Error(`helix: reference part not found for ${JSON.stringify(refStr)}`)
  const shape = table.get<OccShape>(part.shape)
  const faces = sortedFacesOf(oc, scope, shape)
  // Same remap the profile paths use: a body carrying face identity refuses a
  // persisted ref whose construction UUID no longer maps rather than reading
  // the raw index into a face the user never picked.
  if (persisted) faceIndex = remapFaceIndex(oc, scope, shape, faceIndex, globalRepo, partStore, part, faces, refStr)
  if (faceIndex >= faces.length) throw new Error(`helix: face index ${faceIndex} out of range for ${JSON.stringify(refStr)}`)
  return faces[faceIndex]
}

/** A cylinder face's axis, low-end axis point, radius and axial extent, read
 *  from its OCC surface (V is the axial coordinate on a cylinder). */
function cylinderFaceReference(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  refStr: string,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
): HelixReference {
  const face = occFaceForRef(oc, scope, table, refStr, globalRepo, partStore)
  const ad = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
  if (ad.GetType().value !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value) {
    throw new Error('helix: the picked face is not cylindrical; pick a cylinder face')
  }
  const cyl = scope.track(ad.Cylinder())
  // Axis(), Direction(), Position() and Location() each hand back a fresh
  // by-value gp_* proxy owning WASM memory; one per accessor, scoped here.
  const ax = scope.track(cyl.Axis())
  const axDir = scope.track(ax.Direction())
  const axis = normalize([axDir.X(), axDir.Y(), axDir.Z()])
  if (axis === null) throw new Error('helix: the picked cylinder has no axis')
  const radius = cyl.Radius()
  const v0 = ad.FirstVParameter()
  const v1 = ad.LastVParameter()
  const pos = scope.track(cyl.Position())
  const loc = scope.track(pos.Location())
  const lowV = Math.min(v0, v1)
  const origin: Vec3 = [
    loc.X() + lowV * axis[0],
    loc.Y() + lowV * axis[1],
    loc.Z() + lowV * axis[2],
  ]
  return {
    kind: 'cylinderface',
    axis,
    origin,
    radius,
    extent: Math.abs(v1 - v0),
  }
}

/** Refuse a reference by its own name when it is a shape a helix cannot sit on. */
function refuseUnsupportedReference(refStr: string, globalRepo: Repository, partStore: Record<string, PartSolid>): void {
  const entry = globalRepo.query(refStr, null, partStore) as Dict | null
  if (entry === null) return
  const type = entry.type as string | undefined
  if (type === 'flatface') {
    throw new Error('helix: a flat face cannot carry a helix; pick a cylinder face, a circle or a plane')
  }
  if (type === 'coneface') {
    throw new Error('helix: a cone face cannot carry a helix; pick a cylinder face, a circle or a plane')
  }
  if (type === 'sphereface' || type === 'torusface') {
    throw new Error(`helix: a ${type} cannot carry a helix; pick a cylinder face, a circle or a plane`)
  }
  if (entry.kind === 'ellipse') {
    throw new Error('helix: an ellipse edge cannot carry a helix; pick a circle, a line or a plane')
  }
}

export interface HelixResult {
  [key: string]: unknown
  status: string
  helix: {
    radius: number
    pitch: number
    turns: number
    height: number
    helix_angle: number
    length: number
  }
  curve: { kind: 'spline'; points: Vec3[] }
  // Where the curve starts and which way it climbs. `origin` is the point on
  // the axis the descriptor uses (the offset already folded in) and `axis` is
  // the climb direction, so a default `normal` helix reports the reference
  // axis while `direction: reverse` negates it.
  placement: { origin: Vec3; axis: Vec3; start: Vec3; end: Vec3 }
}

/**
 * Solve a helix feature. Registers `_curve_<id>` (the plain descriptor
 * buildCurveEdge consumes), `<id>` (its axis, for downstream axis picks),
 * `<id>/start` and `<id>/end`, and returns the derived values, the placement
 * (start, end and climb axis) plus the display polyline.
 */
export function solveHelix(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
): HelixResult {
  const featureId = feature.id as string
  const definition = (feature.helix as Dict) ?? ({} as Dict)
  const refStr = definition.reference as string | undefined
  if (typeof refStr !== 'string' || refStr === '') {
    throw new NeedsPickError('helix: a reference pick is required')
  }

  refuseUnsupportedReference(refStr, globalRepo, partStore)
  const base = resolveCircularReference(refStr, globalRepo, partStore)
  if (base === null) {
    throw new Error(`helix: could not resolve reference ${JSON.stringify(refStr)}`)
  }

  const ref: HelixReference =
    base.kind === 'cylinderface'
      ? cylinderFaceReference(oc, scope, table, refStr, globalRepo, partStore)
      : {
          kind: base.kind,
          axis: base.axis as Vec3,
          origin: base.origin as Vec3,
          radius: base.radius,
          xAxis: base.xAxis as Vec3 | undefined,
          extent: base.extent,
        }

  const params = resolveHelixParams(definition as HelixFeatureDef, ref)
  const desc = helixFrame(ref, params, definition as HelixFeatureDef)

  const start = helixPoint(desc, 0)
  const end = helixPoint(desc, endParam(desc))
  const descriptor = {
    kind: 'helix',
    origin: desc.origin,
    axis: desc.axis,
    // The reference axis + raw start angle are kept so buildCurveEdge can redo
    // the in-frame (reverse) conversion startUV owns; the climb axis alone
    // would lose the mirror.
    ref_axis: desc.refAxis,
    x_axis: desc.xAxis,
    radius: desc.radius,
    pitch: desc.pitch,
    turns: desc.turns,
    start_angle: desc.startAngleDeg,
    hand: desc.hand,
  }
  globalRepo.register('_curve_' + featureId, descriptor)
  globalRepo.register(featureId, {
    type: 'curve',
    kind: 'helix',
    start,
    end,
    axis: desc.axis,
    center: desc.origin,
    radius: desc.radius,
  })
  globalRepo.register(featureId + '/start', { type: 'vertex', origin: start })
  globalRepo.register(featureId + '/end', { type: 'vertex', origin: end })

  return {
    status: 'ok',
    helix: {
      radius: params.radius,
      pitch: params.pitch,
      turns: params.turns,
      height: params.height,
      helix_angle: params.helix_angle,
      length: params.length,
    },
    curve: { kind: 'spline', points: helixSamples(desc, POINTS_PER_TURN) },
    placement: { origin: desc.origin, axis: desc.axis, start, end },
  }
}

/** Rebuild a helix's OCC edge from the repo descriptor it registered. */
export function descriptorFromRepo(globalRepo: Repository, featureId: string): HelixDescriptor | null {
  const d = globalRepo.elements.get('_curve_' + featureId) as Dict | undefined
  if (d === undefined || d.kind !== 'helix') return null
  return {
    origin: d.origin as Vec3,
    axis: d.axis as Vec3,
    refAxis: (d.ref_axis as Vec3 | undefined) ?? (d.axis as Vec3),
    xAxis: d.x_axis as Vec3,
    radius: d.radius as number,
    pitch: d.pitch as number,
    turns: d.turns as number,
    startAngleDeg: d.start_angle as number,
    hand: (d.hand as 'right' | 'left') ?? 'right',
  }
}
