// The revolve leaf, analogous to extrude but sweeping each profile around an axis. It resolves
// each profile to 2D loops (or a body face), resolves the revolve axis from its required `axis`
// pick, builds the tool solid with per-entity lineage, and applies the body operation. An
// axis-less revolve is a solve error, never a revolve about a default axis -- see
// resolveRevolveAxis.

import type { DisposeScope } from '../occ/disposeScope'
import { extractErrorMessage, NeedsPickError, swallowUnlessTrap } from '../errors'
import type { OccModule, OccShape } from '../occ/occTypes'
import type { HandleTable } from '../occ/handleTable'
import type { PartSolid } from '../types3d'
import type { Repository } from '../query'
import { booleanWithHistory } from '../occ/booleans'
import { collectExtrudeLoops } from './faceProfile'
import { samePlane, sketchToWorld2d, worldToSketch2d, axisOfPlaneRecord, lookupPlaneRecord, type PlaneLike } from './shared/planes'
import { dot, sub as sub3 } from '@/utils/vec3'
import { surfaceEntityIds } from './shared/partRef'
import { joinProfileReferences, openJointHint, profileAreaReport, type ProfileReferenceLoops } from './shared/profileLoops'
import { applyPartOperation, type PartOperation } from './partOps'
import { maxPrecision, sketchPrecision, type KernelPrecision } from '../precision'
import { revolveFace, revolveProfileWithLineage, sketchLoopsToFace } from '../occ/prismLineage'
import { carryFaceNames, emptyShapeNames, mergeShapeNames } from '../occ/partNames'
import { deriveEdgeNames } from '../occ/constructionLineage'
import { faceArea, faceCentroid, faceSurfaceType, type Vec3 } from '../occ/primitives'
import { hasFreeformSurface, volumeForMeasure, volumeOf, volumeOfDefault } from '../occ/volume'
import { profileTouchesRevolveAxis } from '../occ/revolveAxisSnap'
import { classifyLoops, fuseCollinearRuns, loopCentroid, loopPts, pointInLoop, type LoopEdge } from '../profileLoops'
import { faceLoopsOfFace } from '../occ/faceLoops'
import { OCC_CONFUSION } from '../solverConstants'
import { sketchDisplayName, featureRows } from '@/utils/core/displayNames'
import { pickName } from '@/utils/query/pickName'
import { angularHandle, revolveEndFactor } from './featureHandles'
import { mixedProfileRefs } from './profileRefFamily'

export { snapRevolveAxisToProfile } from '../occ/revolveAxisSnap'

type Dict = Record<string, unknown>

interface RevolveResult {
  [key: string]: unknown
  status: string
  body_id: string
  // Every body the operation produced; `body_id` is just the first (features/partSplit.ts).
  body_ids?: string[]
}

function fuse(oc: OccModule, scope: DisposeScope, a: OccShape, b: OccShape): OccShape {
  return booleanWithHistory(oc, scope, a, b, 'fuse').shape
}

// Track a freshly built revolve solid so a throw leaves it to dispose(); the
// caller releases it once a fuse has consumed it (see fuseConsuming).
function trackedRevolveFace(
  oc: OccModule,
  scope: DisposeScope,
  face: OccShape,
  ao: Vec3,
  ad: Vec3,
  angleDeg: number,
): OccShape {
  return scope.track(revolveFace(oc, scope, face, ao, ad, angleDeg))
}

// Fuse `b` into tracked `a`, release both consumed inputs, return the tracked
// fused result. Keeps repeated edits of one feature from stacking dead solids.
function fuseConsuming(
  oc: OccModule,
  scope: DisposeScope,
  a: OccShape,
  b: OccShape,
): OccShape {
  const bt = scope.track(b)
  const fused = scope.track(fuse(oc, scope, a, bt))
  scope.release(a)
  scope.release(bt)
  return fused
}

/**
 * Resolve the revolve axis from its `axis` pick (mirrors the inline block in
 * `_solve_revolve`): a line edge or sketch line gives start -> end, a circular
 * edge gives its center and plane normal, and a plane gives its origin and
 * normal (so Front revolves about Z, Top about Y and Right about X, and a datum
 * plane about its own normal). The pick's own orientation is the sweep sense;
 * `direction: reverse` is how the user flips it.
 *
 * The pick is REQUIRED and is the only axis input. There is no default axis and
 * no stored `axis_origin` / `axis_direction` alternative: a revolve about world
 * Z (or any other stored vector) silently produced a plausible-looking wrong
 * solid for a user who never picked an axis. Same contract as the
 * circular-pattern leaf (`pattern: axis is required`).
 *
 * Fail-loud guards: when the pick is set but the registry returns null (stale
 * pick -- the body rebuild minted new ancestry tokens, the edge was deleted, or
 * the sketch line was removed), OR when the resolved payload carries no usable
 * axis geometry (a degenerate line, a missing sketch plane, a plane with a zero
 * normal, or an unrecognised shape), the resolver throws so the revolve surfaces
 * as a red feature and the user re-picks the axis. Mirrors the rotation-axis
 * guard in transformMirror (`transform: rotation_axis not found`).
 */
export function resolveRevolveAxis(
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
): [number[], number[]] {
  const axisQuery = (feature.axis as string | undefined) || undefined
  if (!axisQuery) {
    throw new NeedsPickError(
      'revolve: axis is required; pick an edge, sketch line, circular edge or a plane (Front/Top/Right)',
    )
  }

  // One lookup for the plane and the edge/face branches. The plane reader also
  // translates a bare Front/Top/Right, where `globalRepo.query` alone finds
  // nothing; a non-plane record gives null there and the branches below read it
  // as before.
  const axisData = lookupPlaneRecord(globalRepo, axisQuery, partStore) as Dict | null
  const planeAxis = axisOfPlaneRecord(axisData)
  if (axisData === null) {
    throw new Error(`revolve: axis query did not resolve: ${JSON.stringify(axisQuery)}`)
  }

  const fromLine = (start: number[], end: number[]): [number[], number[]] | null => {
    const dx = end[0] - start[0]
    const dy = end[1] - start[1]
    const dz = end[2] - start[2]
    const length = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (length <= 1e-12) return null
    return [[...start], [dx / length, dy / length, dz / length]]
  }

  // Each branch yields null when its payload is degenerate (a zero-length line
  // or circle normal, a sketch line whose plane is gone); the throw below turns
  // that into a red feature rather than a revolve about some leftover axis.
  let axis: [number[], number[]] | null = planeAxis === null
    ? null
    : [[...planeAxis.origin], [...planeAxis.direction]]
  if (axisData !== null) {
    if ('start' in axisData && 'end' in axisData) {
      axis = fromLine(axisData.start as number[], axisData.end as number[])
    } else if ('center' in axisData && 'axis' in axisData) {
      // Circle / arc / ellipse edge: the center sits on the rotation axis and the
      // axis field (the circle's plane normal) is the rotation direction.
      const raw = axisData.axis as number[]
      const axLen = Math.sqrt(raw[0] * raw[0] + raw[1] * raw[1] + raw[2] * raw[2])
      if (axLen > 1e-12) {
        axis = [[...(axisData.center as number[])], [raw[0] / axLen, raw[1] / axLen, raw[2] / axLen]]
      }
    } else if ('external_params' in axisData && axisData.kind === 'line') {
      const sketchId = (axisData.sketch_id as string) ?? ''
      const plane = sketchId ? (globalRepo.elements.get('_pt_' + sketchId) as PlaneLike | undefined) : undefined
      if (plane) {
        const params = axisData.external_params as number[]
        axis = fromLine(sketchToWorld2d(params.slice(0, 2), plane), sketchToWorld2d(params.slice(2, 4), plane))
      }
    }
  }

  if (axis === null) {
    throw new Error(
      'revolve: resolved axis payload carries no usable axis ' +
        `(missing start/end, center/axis, external_params+sketch plane, or a plane with a non-zero normal for): ${JSON.stringify(axisQuery)}`,
    )
  }
  return axis
}

/**
 * The user-facing subject of a revolve profile refusal. A sketch is named by
 * its feature label; a picked face is named by pickName from its feature label
 * (never a raw query or uuid), falling back to the plain noun.
 */
export function revolveProfileSubject(
  faceRef: string,
  sketchId: string,
  featuresById: Record<string, Dict> = {},
): string {
  if (faceRef !== '') return pickName(faceRef, { featuresById }) ?? 'the picked face'
  return `profile area ${sketchDisplayName(sketchId, featureRows(featuresById))}`
}

/** One profile region's planar measure for the Pappus volume check. */
export interface RevolveProfileMeasure {
  area: number
  centroid: number[]
  // The boundary touches the axis along a line or at a tangent arc; a failed
  // volume check on such a profile names the degenerate-surface cause.
  touchesAxis: boolean
}

// Pappus holds for a planar profile whose plane contains the axis and whose
// material sits on ONE side of it. A profile straddling the axis (the two
// half-discs of a circle split by its diameter) sweeps each side over the same
// solid, so the per-region moment sum overcounts; the guard skips those rather
// than refusing a legal sphere.
function loopsOneSideOfAxis(
  loops: LoopEdge[][],
  plane: PlaneLike,
  axisOrigin: number[],
  axisDirection: number[],
): number | null {
  const normal = plane.normal as number[]
  const dirLen = Math.hypot(axisDirection[0], axisDirection[1], axisDirection[2])
  if (!(dirLen > 0)) return null
  const dir = [axisDirection[0] / dirLen, axisDirection[1] / dirLen, axisDirection[2] / dirLen]
  if (Math.abs(dot(dir, normal)) > 1e-9) return null
  const rel = sub3(axisOrigin, plane.origin as number[])
  if (Math.abs(dot(rel, normal)) > OCC_CONFUSION) return null
  const cross = [
    dir[1] * normal[2] - dir[2] * normal[1],
    dir[2] * normal[0] - dir[0] * normal[2],
    dir[0] * normal[1] - dir[1] * normal[0],
  ]
  const crossLen = Math.hypot(cross[0], cross[1], cross[2])
  if (!(crossLen > 0)) return null
  const radial = [cross[0] / crossLen, cross[1] / crossLen, cross[2] / crossLen]
  let minSide = Infinity
  let maxSide = -Infinity
  for (const loop of loops) {
    const pts = loopPts(loop, 16) as number[][]
    if (pts.length < 3) continue
    for (const p of pts) {
      const world = sketchToWorld2d(p, plane)
      const side = dot(sub3(world, axisOrigin), radial)
      if (side < minSide) minSide = side
      if (side > maxSide) maxSide = side
    }
  }
  if (!Number.isFinite(minSide)) return null
  if (minSide >= -OCC_CONFUSION) return 1
  if (maxSide <= OCC_CONFUSION) return -1
  return null
}

/**
 * The Pappus volume law for a revolve tool: V = angle * A * d, the sweep angle
 * times the profile area's first moment about the axis. A planar profile's
 * area and centroid are exact under BRepGProp; any real mismatch means the
 * revolved solid lost or invented material (the report's invalid analytic
 * torus lost 0.094 mm3 and had area 0). The budget matches the boolean law.
 */
export function revolveResultProblem(
  oc: OccModule,
  scope: DisposeScope,
  toolShape: OccShape,
  angleDeg: number,
  axisOrigin: number[],
  axisDirection: number[],
  subject: string,
  profiles: readonly RevolveProfileMeasure[],
): string | null {
  const len = Math.hypot(axisDirection[0], axisDirection[1], axisDirection[2])
  if (!(len > 0)) return null
  const dir = [axisDirection[0] / len, axisDirection[1] / len, axisDirection[2] / len]
  let moment = 0
  for (const profile of profiles) {
    const w = [
      profile.centroid[0] - axisOrigin[0],
      profile.centroid[1] - axisOrigin[1],
      profile.centroid[2] - axisOrigin[2],
    ]
    const t = w[0] * dir[0] + w[1] * dir[1] + w[2] * dir[2]
    const d = Math.hypot(
      w[0] - t * dir[0],
      w[1] - t * dir[1],
      w[2] - t * dir[2],
    )
    moment += profile.area * d
  }
  const angleRad = Math.abs((angleDeg * Math.PI) / 180)
  const expected = angleRad * moment
  const touchesAxis = profiles.some((profile) => profile.touchesAxis)
  const problem = (): string => {
    const reason = touchesAxis
      ? 'the profile touches the axis along a curve; the revolved surface degenerates there and the build was refused'
      : 'the result volume does not match the volume of revolution of the profile; the build was refused'
    return `revolve: ${subject}: ${reason}`
  }
  if (!Number.isFinite(expected)) return problem()
  // Mirror the boolean gate's volume reads: a freeform (B-spline/Bezier)
  // surface makes the fixed rules' error unbounded, so it is read with the
  // accurate rule up front; analytic/triangulated faces take the cheap read
  // and re-read adaptively only near the budget.
  const freeform = hasFreeformSurface(oc, scope, toolShape)
  let volume = Math.abs(freeform
    ? volumeForMeasure(oc, scope, toolShape)
    : volumeOfDefault(oc, scope, toolShape))
  if (!Number.isFinite(volume)) return problem()
  let tol = 1e-4 * Math.max(volume, 1)
  if (!freeform && Math.abs(volume - expected) <= 10 * tol) {
    volume = Math.abs(volumeOf(oc, scope, toolShape))
    if (!Number.isFinite(volume)) return problem()
    tol = 1e-4 * Math.max(volume, 1)
  }
  return Math.abs(volume - expected) > tol ? problem() : null
}

/**
 * Refuse an axis that cuts through the interior of a profile loop.
 *
 * OCC's MakeRevol either refuses such a profile or builds a self-intersecting
 * solid, both reported as a bare "builder did not complete". The axis is legal
 * when it touches the boundary (a tangent, or a line along an edge): only a
 * line with loop vertices strictly on both sides cuts through. The axis is
 * mapped into the sketch frame first, so an axis parallel to the plane is
 * tested as its in-plane projection and a skew axis by its one point where it
 * meets the plane. Loops are the assembled boundaries, so a hole's boundary is
 * checked too: material revolved around an axis inside its own hole would
 * sweep through itself.
 */
export function refuseAxisThroughProfile(
  loops: Dict[][],
  plane: PlaneLike,
  axisOrigin: number[],
  axisDirection: number[],
  subject: string,
): void {
  const normalComponent = dot(axisDirection, plane.normal)
  // Below this the direction counts as lying in the plane; a normalised vector
  // has an in-plane component near 1 when its normal component is this small.
  const PARALLEL_EPS = 1e-9
  const fail = (): never => {
    throw new Error(
      `revolve: the axis crosses ${subject}; ` +
      'a revolve axis may touch the profile but not cut through it',
    )
  }

  for (const loop of loops) {
    const pts = loopPts(loop, 16)
    if (pts.length < 3) continue
    if (Math.abs(normalComponent) <= PARALLEL_EPS) {
      const origin2 = worldToSketch2d(axisOrigin, plane)
      const dir2 = [
        dot(axisDirection, plane.x_axis),
        dot(axisDirection, plane.y_axis),
      ]
      const len = Math.hypot(dir2[0], dir2[1])
      if (len <= PARALLEL_EPS) continue
      // Signed distance of every polygon vertex from the projected line. A
      // vertex on the line is a touch; strictly opposite signs mean the line
      // runs through the loop's interior. The tolerance scales with the loop so
      // far-from-origin sketches are not dominated by rounding.
      let scale = 1
      for (const p of pts) scale = Math.max(scale, Math.abs(p[0]), Math.abs(p[1]))
      const sideEps = scale * 1e-9
      let minSide = Infinity
      let maxSide = -Infinity
      for (const p of pts) {
        const side = dir2[0] * (p[1] - origin2[1]) - dir2[1] * (p[0] - origin2[0])
        if (side < minSide) minSide = side
        if (side > maxSide) maxSide = side
        if (minSide < -sideEps && maxSide > sideEps) fail()
      }
    } else {
      // The axis meets the plane at exactly one point. That point is the only
      // place a line outside the profile plane can pass through the area.
      const t = -dot(sub3(axisOrigin, plane.origin), plane.normal) / normalComponent
      const hit = [
        axisOrigin[0] + t * axisDirection[0],
        axisOrigin[1] + t * axisDirection[1],
        axisOrigin[2] + t * axisDirection[2],
      ]
      if (pointInLoop(worldToSketch2d(hit, plane), loop, 16)) fail()
    }
  }
}

/**
 * Refuse a picked face whose axis cuts through its material. The picks used to
 * be left to OCC whole ("picked faces carry their own frame"), which is the
 * other way into a self-intersecting revolve: a face profile with an axis
 * through its interior. Its boundary wires are sampled in the face's own plane
 * frame, the same crossing test a sketch profile gets. A face that cannot be
 * laid out in a plane (a curved face) is left to the builder, as before.
 */
export function refuseAxisThroughPickedFace(
  oc: OccModule,
  scope: DisposeScope,
  face: OccShape,
  axisOrigin: number[],
  axisDirection: number[],
): void {
  let loops: Dict[][]
  let plane: PlaneLike
  try {
    ({ loops, plane } = faceLoopsOfFace(oc, scope, face))
  } catch (exc) {
    swallowUnlessTrap(exc)
    return
  }
  refuseAxisThroughProfile(loops, plane, axisOrigin, axisDirection, 'the picked face')
}

/** Solve a revolve feature into the body store (mirrors `_solve_revolve`). */
export function solveRevolve(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  // The registry's featuresById slot, read only for the sketch label in a
  // profile refusal.
  featuresById: Record<string, Dict> = {},
): RevolveResult {
  const featureId = (feature.id as string) ?? ''
  const sub = (feature.revolve as Dict) ?? {}
  const mergeTarget = (sub.merge_target as string) ?? null

  const sketchRaw = sub.sketch
  const sketchRefs: string[] = Array.isArray(sketchRaw)
    ? (sketchRaw as string[]).filter((s) => s)
    : sketchRaw
      ? [sketchRaw as string]
      : []
  // Nullish, not truthy: an explicit angle=0 must reach the non-zero validation
  // below and fail the feature, not silently become a full turn.
  const angle = Number((sub.angle as number | null | undefined) ?? 360.0)

  if (!Number.isFinite(angle) || angle === 0) throw new Error('revolve: angle must be non-zero')
  if (Math.abs(angle) > 360) throw new Error('revolve: angle must be between -360 and 360')
  if (sketchRefs.length === 0) throw new NeedsPickError('revolve: requires at least one profile reference')
  // Same gate as the chip, for documents written by hand or before the pick
  // rule existed: a profile cannot name both a part face and a sketch area.
  if (mixedProfileRefs(sketchRefs)) {
    throw new Error(
      'revolve: a profile mixing picked faces/edges with sketch areas is not supported; ' +
        'use one or the other',
    )
  }

  const loopsByRef: ProfileReferenceLoops[] = []
  const cqFaces: OccShape[] = []
  let firstPt: PlaneLike | null = null
  let firstSketchId = ''
  let firstFaceRef = ''
  // The realised precision of every sketch whose profile this feature revolves
  // from; the body carries the max (kernel/precision.ts).
  let precision: KernelPrecision | null = null
  const profileErrors: string[] = []
  const profileQueries: string[] = []
  const unbuildableReasons: string[] = []
  // The referenced areas and how many produced a loop (partial accounting).
  let areaTotal = 0
  let areaBuilt = 0
  // The tool's construction names, keyed by the faces and edges of the tool.
  const names = emptyShapeNames()

  for (const sketchRef of sketchRefs) {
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
      if (firstFaceRef === '') firstFaceRef = sketchRef
    } else {
      loopsByRef.push({ sketchId: resolved.sketchId, loops: resolved.loops, kind: resolved.kind })
      if (firstPt === null) {
        firstPt = resolved.plane
        firstSketchId = resolved.sketchId
      } else if (!samePlane(firstPt, resolved.plane)) {
        // Every loop below is lifted through firstPt's frame, so a second sketch
        // on a different plane would build its loops in the wrong place and
        // orientation; refuse it by name instead of building the wrong solid.
        // Face picks stay out of this guard: each face carries its own 3D frame,
        // and the mixed guard below owns them.
        throw new Error(
          `revolve: profile spans two different sketch planes (` +
          `${sketchDisplayName(firstSketchId, featureRows(featuresById))} and ` +
          `${sketchDisplayName(resolved.sketchId, featureRows(featuresById))}); build one feature per plane`,
        )
      }
    }
    precision = maxPrecision(precision, sketchPrecision(globalRepo, resolved.sketchId))
    const topo = (globalRepo.elements.get('_topo_' + resolved.sketchId) as Dict | undefined) ?? {}
    // Why an area in the REFERENCED set did not build; an unpicked area of the
    // same sketch is not part of this profile and is not reported.
    const report = profileAreaReport(
      resolved.profileSurfaces ?? [],
      resolved.builtSurfaces,
      resolved.loopDiags ?? [],
    )
    areaTotal += report.total
    areaBuilt += report.built
    const unclear = (topo.unclear_areas as Dict[]) ?? []
    if (report.total === 0 || unclear.length > 0) {
      const hint = openJointHint(
        (topo.edges as Dict[]) ?? [],
        (topo.unmet_contacts as Dict[]) ?? [],
        unclear,
        featuresById[resolved.sketchId],
      )
      if (hint !== null && !unbuildableReasons.includes(hint)) unbuildableReasons.push(hint)
    }
    for (const reason of report.reasons) {
      if (!unbuildableReasons.includes(reason)) unbuildableReasons.push(reason)
    }
    for (const surface of (topo.surfaces as Dict[]) ?? []) {
      profileQueries.push(...surfaceEntityIds(surface))
    }
  }

  const allLoops = joinProfileReferences(loopsByRef)
  if (profileErrors.length && cqFaces.length === 0 && allLoops.length === 0) {
    throw new Error(profileErrors.join('; '))
  }

  const partId = 'body_' + featureId
  const result: RevolveResult = { status: 'ok', body_id: partId }

  if (cqFaces.length === 0 && allLoops.length === 0) {
    // No profile geometry resolved -> no part. A part-less revolve is a failed
    // revolve (surfaced as a red feature), not a silent ok. Reported ahead of
    // the axis guard below: with neither input, the missing profile is the
    // more basic complaint.
    result.status = 'error'
    // Same as extrude: the stamped reason turns "nothing to revolve" into a
    // sentence the user can act on.
    const why = unbuildableReasons.length ? ` (${unbuildableReasons.join('; ')})` : ''
    result.exception = `revolve: no closed profile found in the referenced sketch${why}; no part created`
    result.mesh_warning = 'no closed profile found; part has no shape'
    return result
  }

  if (cqFaces.length > 0 && allLoops.length > 0) {
    // Both were built; only one branch below can consume them, and the silent
    // drop reached applyPartOperation with profile_queries naming geometry the
    // body does not contain. sweep's mixed-profile guard refuses the same mix by name.
    throw new Error(
      'revolve: a profile mixing picked faces/edges with sketch areas is not supported; ' +
        'use one or the other',
    )
  }

  // Throws when no axis was picked -- never a sweep about a default axis.
  const [axisOrigin, axisDirection] = resolveRevolveAxis(sub, globalRepo, partStore)
  const ao = axisOrigin as Vec3
  const ad = axisDirection as Vec3

  // The profile is planar, so the crossing test runs in that plane before any
  // MakeRevol call. A picked face carries its own frame, so its test runs in
  // that frame, one face at a time.
  if (firstPt !== null && allLoops.length > 0) {
    refuseAxisThroughProfile(
      allLoops, firstPt, axisOrigin, axisDirection,
      `profile area ${sketchDisplayName(firstSketchId, featureRows(featuresById))}`,
    )
  }
  if (cqFaces.length > 0 && allLoops.length === 0) {
    for (const face of cqFaces) {
      refuseAxisThroughPickedFace(oc, scope, face, axisOrigin, axisDirection)
    }
  }

  const operation = ((sub.operation as string) ?? 'add') as PartOperation
  const direction = (sub.direction as string) ?? 'normal'

  let toolShape: OccShape
  if (allLoops.length === 0) {
    if (direction === 'symmetric') {
      const half = angle / 2.0
      let tool = fuseConsuming(
        oc, scope,
        trackedRevolveFace(oc, scope, cqFaces[0], ao, ad, half),
        revolveFace(oc, scope, cqFaces[0], ao, ad, -half),
      )
      for (const f of cqFaces.slice(1)) {
        const pair = fuseConsuming(
          oc, scope,
          trackedRevolveFace(oc, scope, f, ao, ad, half),
          revolveFace(oc, scope, f, ao, ad, -half),
        )
        tool = fuseConsuming(oc, scope, tool, pair)
      }
      toolShape = tool
    } else {
      const eff = direction === 'reverse' ? -angle : angle
      let tool = trackedRevolveFace(oc, scope, cqFaces[0], ao, ad, eff)
      for (const f of cqFaces.slice(1)) {
        tool = fuseConsuming(oc, scope, tool, revolveFace(oc, scope, f, ao, ad, eff))
      }
      toolShape = tool
    }
  } else {
    if (direction === 'symmetric') {
      // Each half gets a distinct createdBy so their side faces carry different
      // UUIDs, avoiding collisions at the shared seam.
      const half = angle / 2.0
      const pos = revolveProfileWithLineage(oc, scope, allLoops, firstPt as PlaneLike, ao, ad, half, firstSketchId, featureId + '|sym|pos', precision)
      const posTracked = scope.track(pos.solid)
      const neg = revolveProfileWithLineage(oc, scope, allLoops, firstPt as PlaneLike, ao, ad, -half, firstSketchId, featureId + '|sym|neg', precision)
      const negTracked = scope.track(neg.solid)
      // The fuse's face history carries each half's names onto the tool; the
      // edges are derived again on the fused tool.
      const fused = booleanWithHistory(oc, scope, posTracked, negTracked, 'fuse')
      toolShape = scope.track(fused.shape)
      scope.release(posTracked)
      scope.release(negTracked)
      mergeShapeNames(mergeShapeNames(names, pos), neg)
      names.faceNames = carryFaceNames(fused.faceOrigin, pos.faceNames, neg.faceNames)
      const edges = deriveEdgeNames(oc, scope, toolShape, names.faceNames, names.faceAncestry)
      names.edgeNames = edges.edgeNames
      Object.assign(names.edgeAncestry, edges.edgeAncestry)
    } else {
      const eff = direction === 'reverse' ? -angle : angle
      const lineage = revolveProfileWithLineage(oc, scope, allLoops, firstPt as PlaneLike, ao, ad, eff, firstSketchId, featureId, precision)
      toolShape = scope.track(lineage.solid)
      mergeShapeNames(names, lineage)
    }
  }

  // The Pappus volume law catches a degenerate revolve (the report's analytic
  // horn torus lost material while still reporting ok) before a boolean gate
  // can refuse on its behalf with a misleading touch sentence.
  const profileMeasures: RevolveProfileMeasure[] = []
  let pappusApplicable = true
  if (cqFaces.length > 0) {
    let sideSign: number | null = null
    for (const face of cqFaces) {
      if (faceSurfaceType(oc, scope, face) !== 'flatface') {
        pappusApplicable = false
        break
      }
      let faceLoops: { loops: LoopEdge[][]; plane: PlaneLike }
      try {
        faceLoops = faceLoopsOfFace(oc, scope, face)
      } catch (exc) {
        swallowUnlessTrap(exc)
        pappusApplicable = false
        break
      }
      const side = loopsOneSideOfAxis(faceLoops.loops as LoopEdge[][], faceLoops.plane, axisOrigin, axisDirection)
      if (side === null || (sideSign !== null && side !== sideSign)) {
        pappusApplicable = false
        break
      }
      sideSign = side
      profileMeasures.push({
        area: faceArea(oc, scope, face),
        centroid: faceCentroid(oc, scope, face),
        touchesAxis: profileTouchesRevolveAxis(
          oc, scope, { kind: 'face', face }, axisOrigin, axisDirection,
        ),
      })
    }
  } else if (firstPt !== null) {
    if (loopsOneSideOfAxis(allLoops as LoopEdge[][], firstPt, axisOrigin, axisDirection) === null) {
      pappusApplicable = false
    } else {
      const groups = classifyLoops(allLoops).map(([outer, holes]) => [
        fuseCollinearRuns(outer),
        holes.map(fuseCollinearRuns),
      ] as [LoopEdge[], LoopEdge[][]])
      for (const [outer, holes] of groups) {
        const loops = [outer, ...holes]
        const face = scope.track(sketchLoopsToFace(oc, scope, loops, firstPt))
        profileMeasures.push({
          area: faceArea(oc, scope, face),
          centroid: faceCentroid(oc, scope, face),
          touchesAxis: profileTouchesRevolveAxis(
            oc, scope, { kind: 'loops', loops, plane: firstPt }, axisOrigin, axisDirection,
          ),
        })
      }
    }
  }
  if (pappusApplicable && profileMeasures.length > 0) {
    const subject = revolveProfileSubject(
      cqFaces.length > 0 ? firstFaceRef : '',
      firstSketchId,
      featuresById,
    )
    const problem = revolveResultProblem(
      oc, scope, toolShape, angle, axisOrigin, axisDirection, subject, profileMeasures,
    )
    if (problem !== null) throw new Error(problem)
  }

  // Editing handle: draggable angle arrow at the profile reference point swept
  // to the end of the revolution, pulling along the sweep tangent.
  let refPoint: number[] | null = null
  if (cqFaces.length > 0 && allLoops.length === 0) {
    refPoint = faceCentroid(oc, scope, cqFaces[0])
  } else if (firstPt !== null && allLoops.length > 0) {
    refPoint = sketchToWorld2d(loopCentroid(allLoops[0]), firstPt)
  }
  if (refPoint !== null) {
    const handle = angularHandle('angle', ao, ad, refPoint, angle, revolveEndFactor(direction))
    if (handle !== null) result.handle = handle
  }

  const opResult = applyPartOperation(oc, scope, table, {
    toolShape,
    partStore,
    operation,
    mergeTarget,
    partId,
    featureId,
    sketchId: firstSketchId,
    opName: 'revolve',
    profileQueries,
    faceNames: names.faceNames,
    edgeNames: names.edgeNames,
    faceAncestry: names.faceAncestry,
    edgeAncestry: names.edgeAncestry,
    capAncestry: names.capAncestry,
    precision,
  })
  Object.assign(result, opResult)

  if (profileErrors.length) {
    result.status = 'partial'
    result.exception = profileErrors.join('; ')
  }
  if (unbuildableReasons.length > 0) {
    // A referenced area that did not build while the rest did is a partial
    // profile: the revolve is missing geometry the user drew and can see.
    result.status = 'partial'
    const message =
      `revolve: built ${areaBuilt} of ${areaTotal} profile areas; ` +
      unbuildableReasons.join('; ')
    result.exception = result.exception === undefined ? message : `${result.exception}; ${message}`
  }

  return result
}
