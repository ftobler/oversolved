// The bend-zone geometry the edge flange and sheet bend share: a rectangular
// side profile revolved about an axis parallel to the bend line, plus the
// symbolic naming every bend-zone face gets. The edge flange grows the zone
// beyond a picked outline edge; the sheet bend inserts it between the fixed and
// moving panel sides.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape } from '../occ/occTypes'
import { SubShapeMap } from '../occ/subshapeIdentity'
import { canonicalFaces } from '../occ/partNames'
import {
  faceCentroid,
  faceNormal,
  faceSurfaceFrame,
  makeFaceFromWire,
  makeLineEdge,
  makeWire,
} from '../occ/primitives'
import { mintFaceUuid, sheetFacePath } from '../constructionName'
import { makeAxis } from '../occ/prismLineage'
import type { ProducedNames } from '../features/partSplit'

export type Vec3 = [number, number, number]

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2])
export const unit = (a: Vec3): Vec3 => {
  const l = length(a)
  if (l < 1e-12) throw new Error('Sheet bend: a direction collapsed to zero')
  return scale(a, 1 / l)
}
export const mid = (a: Vec3, b: Vec3): Vec3 => scale(add(a, b), 0.5)

export function rotateAroundAxis(p: Vec3, origin: Vec3, axis: Vec3, angle: number): Vec3 {
  const r = sub(p, origin)
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  // Rodrigues' rotation about a unit axis.
  return add(origin, add(
    add(scale(r, c), scale(cross(axis, r), s)),
    scale(axis, dot(axis, r) * (1 - c)),
  ))
}

export function rectangle(oc: OccModule, scope: DisposeScope, corners: readonly Vec3[]): OccShape {
  const edges = corners.map((corner, i) => makeLineEdge(oc, scope, corner, corners[(i + 1) % corners.length]))
  const wire = makeWire(oc, scope, edges, { requireClosed: true })
  return makeFaceFromWire(oc, scope, wire)
}

/** Revolve one side profile about the bend axis by the deflection angle. */
export function revolveBendProfile(
  oc: OccModule,
  scope: DisposeScope,
  side: OccShape,
  axisOrigin: Vec3,
  axisDir: Vec3,
  angleRad: number,
  label: string,
): OccShape {
  const builder = scope.track(new oc.BRepPrimAPI_MakeRevol_1(
    side, makeAxis(oc, scope, axisOrigin, axisDir), angleRad, true,
  ))
  if (!builder.IsDone()) throw new Error(`${label}: the bend revolve did not complete`)
  return builder.Shape()
}

/** The unit tangent directions of the bend zone at its start and end, in the
 *  plane perpendicular to the axis. */
export function bendTangentDirs(
  axisOrigin: Vec3,
  axisDir: Vec3,
  radialPoint: Vec3,
  angleRad: number,
): { tangentStart: Vec3; tangentEnd: Vec3 } {
  const radial = sub(radialPoint, axisOrigin)
  const tangentStart = unit(cross(axisDir, sub(radial, scale(axisDir, dot(radial, axisDir)))))
  const tangentEnd = unit(rotateAroundAxis(tangentStart, [0, 0, 0], axisDir, angleRad))
  return { tangentStart, tangentEnd }
}

export interface BendNameParams {
  radius: number
  thickness: number
  direction: 'up' | 'down'
}

/** Name the faces of one bend zone or one flange. Geometry decides only
 *  *role*: a cylinder's radius says inner or outer, a plane's normal or radial
 *  distance says skin or side. The name strings themselves are symbolic, so
 *  the same feature re-derives the same UUIDs after a resize. */
export function nameSheetPiece(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  piece: 'bend' | 'flange',
  key: string,
  edgeMid: Vec3,
  params: BendNameParams,
  featureId: string,
  axisOrigin: Vec3,
  axisDir: Vec3,
  tangentStart: Vec3,
  tangentEnd: Vec3,
  edgeDir: Vec3,
): ProducedNames {
  const faceNames = new SubShapeMap<string>()
  const faceAncestry: Record<string, string[]> = {}
  const faceOwner: Record<string, string> = {}
  const up = params.direction === 'up'
  for (const face of canonicalFaces(oc, scope, shape)) {
    const frame = faceSurfaceFrame(oc, scope, face)
    let role: string | null = null
    let suffix = ''
    if (frame !== null && frame.radius !== undefined) {
      // The delta's only cylinders are the bend skins.
      const inner = Math.abs(frame.radius - params.radius) <= 1e-4
      role = inner ? 'bend_inner' : 'bend_outer'
    } else {
      const normal = faceNormal(oc, scope, face)
      const centroid = faceCentroid(oc, scope, face)
      const radial = sub(centroid, axisOrigin)
      const radialLen = length(sub(radial, scale(axisDir, dot(radial, axisDir))))
      const nearInner = Math.abs(radialLen - params.radius) <= 1e-4
      const nearOuter = Math.abs(radialLen - (params.radius + params.thickness)) <= 1e-4
      if (Math.abs(dot(normal, edgeDir)) > 0.99) {
        // The bend and flange lateral faces stay separate after the fuse, so
        // the flange's own faces take the start/end slots and the bend's end
        // caps carry their own suffix.
        role = 'flange_side'
        const end = dot(sub(centroid, edgeMid), edgeDir) < 0 ? 'start' : 'end'
        suffix = piece === 'bend' ? `|bend_cap_${end}` : `|${end}`
      } else if (Math.abs(dot(normal, tangentEnd)) > 0.99) {
        role = 'flange_side'
        suffix = piece === 'flange' ? '|free' : '|bend_end'
      } else if (Math.abs(dot(normal, tangentStart)) > 0.99) {
        role = 'flange_side'
        suffix = piece === 'flange' ? '|near' : '|bend_start'
      } else if (nearInner || nearOuter) {
        // A skin face: the near-axis skin is A when the bend goes up.
        role = (nearInner === up) ? 'flange_a' : 'flange_b'
      } else {
        // A planar cap a weird angle left on the bend. Geometry still gives it
        // a stable end name; it is a side face to the recognizer.
        role = 'flange_side'
        suffix = `|${piece}_cap`
      }
    }
    const uuid = mintFaceUuid(sheetFacePath(featureId, role as never, `${key}${suffix}`))
    faceNames.set(face, uuid)
    faceAncestry[uuid] = []
    faceOwner[uuid] = featureId
  }
  return { faceNames, faceAncestry, faceOwner, edgeNames: null, edgeAncestry: null }
}
