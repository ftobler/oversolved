// The extrude leaf, the simplest brep producer and the first phase-2f feature. It resolves each
// profile reference to 2D loops (or a body face), builds the tool solid with per-entity
// lineage, and applies the body operation (add / cut / new).
//
// This is the wiring layer: collectExtrudeLoops (faceProfile.ts), resolveDirection
// (shared/directionQuery.ts),
// extrudeProfileWithLineage (occ/prismLineage.ts), and applyPartOperation (partOps.ts) do the
// work. Like every OCC-backed leaf it takes (oc, scope, table) ahead of the Python (feature,
// globalRepo, partStore) signature; the caller owns `scope` and disposes it after ancestry
// registration.

import type { DisposeScope } from '../occ/disposeScope'
import { extractErrorMessage, NeedsPickError } from '../errors'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import type { HandleTable } from '../occ/handleTable'
import type { PartSolid } from '../types3d'
import type { Repository } from '../query'
import { AmbiguousQueryError, withoutCapSides } from '../query'
import { faceNormal, faceCentroid, type Vec3 } from '../occ/primitives'
import { faceLoopsOfFace } from '../occ/faceLoops'
import { booleanWithHistory, shapesIntersect, shapesTouch } from '../occ/booleans'
import { collectExtrudeLoops } from './faceProfile'
import { resolveDirection } from './shared/directionQuery'
import { registerTopFace } from './shared/topFace'
import { samePlane, sketchToWorld2d, type PlaneLike } from './shared/planes'
import { resolvePartIds } from './shared/partResolution'
import { partFrame, projectedRadius } from './shared/partExtent'
import { surfaceEntityIds } from './shared/partRef'
import { joinProfileReferences, openJointHint, profileAreaReport, type ProfileReferenceLoops } from './shared/profileLoops'
import { CENTROID_ARC_SAMPLES, loopCentroid, loopInteriorPoint, loopPts, type LoopEdge } from '../profileLoops'
import { linearHandle, offsetAlong } from './featureHandles'
import { applyPartOperation, type PartOperation } from './partOps'
import { makeTranslationTrsf, transformCopy } from '../occ/transforms'
import { extrudeProfileWithLineage } from '../occ/prismLineage'
import { sweepBuilderFor } from '../occ/twistPrism'
import { isEdgeProfileRef, resolveEdgeProfileFace } from './edgeProfile'
import { mixedProfileRefs } from './profileRefFamily'
import { resolveUpToTarget, orientToTarget, trimAtPlane, UP_TO_REACH, type CutPlane, type UpToTarget } from './upTo'
import {
  embossAtNext,
  offsetFace,
  orientToFace,
  surfaceSlab,
  trimAtFace,
  trimAtNext,
  type NextCandidate,
} from './upToSurface'
import { nameTrimmedEnds } from './upToNames'
import { deriveEdgeNames, nameNeighboursAndDeriveEdges } from '../occ/constructionLineage'
import {
  canonicalFaces, canonicalIndex, carryFaceNames, emptyShapeNames, mergeShapeNames,
} from '../occ/partNames'
import { swallowUnlessTrap } from '../errors'
import { maxPrecision, sketchPrecision, type KernelPrecision } from '../precision'
import { MAX_TWIST_DEG, MAX_TWIST_SECTIONS, TWIST_STEP_DEG } from '@/utils/core/twistLimits'
import { sketchDisplayName, featureRows } from '@/utils/core/displayNames'
import { pickPhrase } from '@/utils/query/pickName'

type Dict = Record<string, unknown>

interface ExtrudeResult {
  [key: string]: unknown
  status: string
  body_id: string
  // Every body the operation produced; `body_id` is just the first (features/partSplit.ts).
  body_ids?: string[]
}

/** Prepend a soft-failure sentence to the result's warning channel. The kernel
 *  composes rather than overwrites, so a second cause is never lost. */
function prependWarning(result: ExtrudeResult, warning: string | undefined): void {
  if (warning === undefined) return
  result.solver_warning = result.solver_warning === undefined
    ? warning
    : `${warning}; ${result.solver_warning}`
}

/** Write a partial-profile verdict on the result. Shared by the built path and
 *  the no-geometry up_to return: an area the user drew stayed unbuilt either
 *  way, so dropping the report would make the row read as clean. */
function applyProfileProblems(
  result: ExtrudeResult,
  profileErrors: string[],
  unbuildableReasons: string[],
  areaBuilt: number,
  areaTotal: number,
): void {
  if (profileErrors.length) {
    result.status = 'partial'
    result.exception = profileErrors.join('; ')
  }
  if (unbuildableReasons.length > 0) {
    // Some referenced area did not build while the rest did. That is a partial
    // profile, not an ok one: the tool is missing geometry the user drew and
    // can see. Same convention as a partial fillet or a hole that missed some
    // sites. Only reached with a non-empty profile.
    result.status = 'partial'
    const message =
      `extrude: built ${areaBuilt} of ${areaTotal} profile areas; ` +
      unbuildableReasons.join('; ')
    result.exception = result.exception === undefined ? message : `${result.exception}; ${message}`
  }
}

/**
 * Fuse a chain of prisms into one tool shape with `join`. Every consumed input
 * (the running result and each newly added prism) is tracked so a throw leaves
 * it to dispose(), and released once the next fuse has copied what it needs, so
 * re-solving a dirty feature does not stack dead intermediates on the heap.
 */
function fuseChain(
  scope: DisposeScope,
  first: OccShape,
  rest: OccShape[],
  join: (a: OccShape, b: OccShape) => OccShape,
): OccShape {
  let tool = scope.track(first)
  for (const shape of rest) {
    const next = scope.track(shape)
    const fused = scope.track(join(tool, next))
    scope.release(tool)
    scope.release(next)
    tool = fused
  }
  return tool
}

/**
 * The construction name a body gives `face` (one of its own faces, as a face
 * profile pick resolves it), with its ancestry; null when no body names it. A cap
 * side stays behind: the prism's end is a copy of the picked face, not a cap of
 * the feature that made it.
 */
function partFaceName(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  partStore: Record<string, PartSolid>,
  face: OccShape,
): { uuid: string; ancestry: string[] } | null {
  for (const part of Object.values(partStore)) {
    if (part.shape === null || part.face_uuids === undefined) continue
    const at = canonicalIndex(canonicalFaces(oc, scope, table.get<OccShape>(part.shape))).get(face as OccSubShape)
    if (at < 0) continue
    const uuid = part.face_uuids[at]
    return uuid ? { uuid, ancestry: withoutCapSides(part.face_ancestry?.[uuid] ?? []) } : null
  }
  return null
}

/** The probe point for one loop: a verified interior point first, then the
 *  first sampled boundary point, else null when the loop yields no point. */
export function loopProfileSample(loop: LoopEdge[]): number[] | null {
  const probe = loopInteriorPoint(loop, CENTROID_ARC_SAMPLES)
  if (probe !== null) return probe
  return loopPts(loop, CENTROID_ARC_SAMPLES)[0] ?? null
}

/** World-space origin for a sketch profile's up_to ray: a loop sample lifted
 *  through the sketch plane, keeping the plane origin only when no loop point
 *  exists. */
export function sketchProfileOrigin(
  loop: LoopEdge[] | undefined,
  firstPt: PlaneLike | null,
  effectivePlaneOrigin: number[],
): number[] {
  if (firstPt === null || loop === undefined) return effectivePlaneOrigin
  const sample = loopProfileSample(loop)
  return sample === null ? effectivePlaneOrigin : sketchToWorld2d(sample, firstPt)
}

/** World-space origin for a picked face's up_to ray: a loop sample lifted
 *  through the face's pcurve plane, or the face centroid fallback only when no
 *  loop point exists. */
export function faceLoopOriginPoint(
  loop: LoopEdge[] | undefined,
  plane: PlaneLike,
  fallback: () => Vec3,
): Vec3 {
  if (loop === undefined) return fallback()
  const sample = loopProfileSample(loop)
  if (sample === null) return fallback()
  const p = sketchToWorld2d(sample, plane)
  return [p[0], p[1], p[2]]
}

/**
 * A verified point inside a picked planar face, in world coordinates. The
 * face's own pcurve loops and plane decide it, so a concave face orients its
 * up_to sweep from material the face actually contains rather than from a
 * centroid that can fall in its notch.
 */
function pickedFaceProfileOrigin(oc: OccModule, scope: DisposeScope, face: OccShape): Vec3 {
  const { loops, plane } = faceLoopsOfFace(oc, scope, face)
  return faceLoopOriginPoint(
    loops[0] as LoopEdge[] | undefined,
    plane,
    () => faceCentroid(oc, scope, face),
  )
}

/**
 * The opposite-direction probe a missed cut runs (partOps): the tool moved back
 * by its own sweep spans the profile minus [0, sweep], which is exactly the
 * prism the other `direction` builds. Built only when the cut missed.
 */
function oppositeCutProbe(
  oc: OccModule,
  scope: DisposeScope,
  tool: OccShape,
  sweep: Vec3,
  direction: string,
): { tool: () => OccShape | null; message: string } {
  const other = direction === 'reverse' ? 'normal' : 'reverse'
  const along = direction === 'reverse' ? 'against' : 'along'
  return {
    tool: () => {
      try {
        const back = makeTranslationTrsf(oc, scope, -sweep[0], -sweep[1], -sweep[2])
        return scope.track(transformCopy(oc, scope, tool, back))
      } catch (e) {
        swallowUnlessTrap(e)
        return null  // a failed probe only loses the hint; the plain miss error still fires
      }
    },
    message: `cutting ${along} the plane normal leaves the part; \`direction: ${other}\` cuts into it`,
  }
}

/**
 * The pattern leaf re-solves a cut source with its operation forced to `new` in
 * an empty scratch store, to hand the tool back for its copies. A through_all
 * source cannot size its tool from that scratch store, and the forced operation
 * is not the one the termination describes, so the caller states the authored
 * operation and the bodies the copies will cut.
 */
export interface ThroughAllSource {
  operation: 'add' | 'cut'
  parts: Record<string, PartSolid>
}

/** The solve-context slot the pattern leaf's internal through_all tool build
 *  fills. Every other caller leaves the through_all source out; the registry's
 *  variable context rides the same slot, so its two keys are named here to keep
 *  the shared context type assignable. extrude reads only the source. */
interface ExtrudeSolveContext {
  variables?: Record<string, number>
  laterVariables?: Record<string, number>
  throughAllSource?: ThroughAllSource
}

/** Normalize a plane normal or face normal for an AABB projection. */
function unitDirection(v: number[]): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2])
  if (!(length > 1e-12)) throw new Error('extrude: through_all needs a sweep direction')
  return [v[0] / length, v[1] / length, v[2] / length]
}

/**
 * Move a planar up_to cut by the offset. A body face has a material side, so
 * the shift follows its outward normal; a datum plane or point has no side, so
 * positive is "past the target along the (oriented) extrude direction".
 */
function shiftCut(cut: CutPlane, dir: Vec3, offset: number): CutPlane {
  if (offset === 0) return cut
  const n = cut.outward ?? dir
  return {
    ...cut,
    origin: [
      cut.origin[0] + n[0] * offset,
      cut.origin[1] + n[1] * offset,
      cut.origin[2] + n[2] * offset,
    ],
  }
}

/** The bodies an up_to_next tool may stop at: merge_target when set, else all. */
function nextCandidates(
  table: HandleTable,
  partStore: Record<string, PartSolid>,
  mergeTarget: string | null,
  featuresById: Record<string, Dict> = {},
): NextCandidate[] {
  const ids = mergeTarget ? resolvePartIds(mergeTarget, partStore) : Object.keys(partStore).sort()
  const out: NextCandidate[] = []
  for (const id of ids) {
    const part = partStore[id]
    if (part === undefined || part.shape === null) continue
    out.push({
      id,
      shape: table.get<OccShape>(part.shape),
      imported: part.imported === true,
    })
  }
  if (mergeTarget && out.length === 0) {
    throw new Error(
      `extrude up_to_next: ${pickPhrase('merge target', mergeTarget, { featuresById })} does not name a live part`,
    )
  }
  return out
}

/** The face a `up_to_start: surface` run embosses on. A planar body face keeps
 *  its face in the plane target; a datum plane or point has none, and the run
 *  is refused by name rather than building an empty tool. */
function surfaceFace(target: UpToTarget): OccShape {
  if (target.kind === 'face') return target.face
  if (target.cut.face !== undefined) return target.cut.face
  throw new Error(
    'extrude up_to: up_to_start surface needs a face target; ' +
      'a datum plane or point has no surface to emboss on',
  )
}

/** The reach a through-all cut needs, measured from the profile plane: the
 *  signed distance to the far material extent ahead and behind it along the
 *  sweep direction, plus the union span of both for the one-sided directions.
 *  A plane outside the material makes the side beyond it negative. */
interface ThroughAllExtent {
  ahead: number
  behind: number
  span: number
}

/**
 * The reach a through-all cut must sweep from the profile plane: the union of
 * the chosen bodies' edge-sampled AABBs projected onto the unit sweep
 * direction, measured on each side of `origin` (a point on the profile plane)
 * and widened by the hole's own relative margin (`span * 1e-3 + 1e-6`) per
 * side. `merge_target` narrows the measurement to the bodies it names; when it
 * names no live body the whole store is measured and the body operation refuses
 * the bad target afterwards.
 *
 * Symmetric needs both sides because the plane can sit anywhere inside the
 * bodies, including outside them; one length measured from the union span only
 * clears the material when the plane happens to be at the span's midpoint.
 *
 * A body far away along the same axis inflates the tool. That is harmless for a
 * cut because the extra length sits outside material, so do not add a lateral
 * test here: it could silently under-size the tool.
 */
function throughAllSweepExtent(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  partStore: Record<string, PartSolid>,
  mergeTarget: string | null,
  direction: Vec3,
  origin: Vec3,
): ThroughAllExtent {
  const targeted = mergeTarget ? resolvePartIds(mergeTarget, partStore) : []
  const ids = targeted.length > 0 ? targeted : Object.keys(partStore)
  let min = Infinity
  let max = -Infinity
  let measured = 0
  for (const id of ids) {
    const part = partStore[id]
    if (part === undefined || part.shape === null) continue
    const frame = partFrame(oc, scope, table.get<OccShape>(part.shape))
    const centre = frame.center[0] * direction[0] + frame.center[1] * direction[1] + frame.center[2] * direction[2]
    const radius = projectedRadius(frame, direction)
    min = Math.min(min, centre - radius)
    max = Math.max(max, centre + radius)
    measured++
  }
  if (measured === 0) {
    throw new Error(
      'extrude: through_all needs a part to cut through; name merge_target or build the part first',
    )
  }
  const span = max - min
  const margin = span * 1e-3 + 1e-6
  const at = origin[0] * direction[0] + origin[1] * direction[1] + origin[2] * direction[2]
  return {
    ahead: max - at + margin,
    behind: at - min + margin,
    span: span + margin,
  }
}

/** Solve an extrude feature into the body store (mirrors `_solve_extrude`). */
export function solveExtrude(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  // The dispatch contract's two trailing slots: `featuresById` for the leaves
  // that resolve other features, and the variable context for the ones that
  // re-solve them. extrude reads `featuresById` only to name a sketch by its
  // tree label in a profile refusal, and uses the context slot for the
  // through_all tool build, so the arity stays the registry's.
  featuresById: Record<string, Dict> = {},
  solveContext?: ExtrudeSolveContext,
): ExtrudeResult {
  const throughAllSource = solveContext?.throughAllSource
  const featureId = (feature.id as string) ?? ''
  const sub = (feature.extrude as Dict) ?? {}
  const mergeTarget = (sub.merge_target as string) ?? null
  // The termination decides whether `distance` means anything at all, so it is
  // read before the distance default and its validation: a through_all cut is
  // sized from the bodies and stores no distance.
  const termination = (sub.termination as string) ?? 'blind'
  if (termination !== 'blind' && termination !== 'up_to' && termination !== 'up_to_next' && termination !== 'through_all') {
    throw new Error(`extrude: unknown termination ${JSON.stringify(termination)}`)
  }

  const sketchRaw = sub.sketch
  const sketchRefs: string[] = Array.isArray(sketchRaw)
    ? (sketchRaw as string[]).filter((s) => s)
    : sketchRaw
      ? [sketchRaw as string]
      : []
  // Nullish, not truthy: an explicit distance=0 must survive to the non-zero
  // validation below instead of silently becoming the default depth.
  const distance = Number(
    (sub.distance as number | null | undefined) ?? (sub.depth as number | null | undefined) ?? 1.0,
  )

  // A through_all solve never reads the distance: the add and setter drop it and
  // the loader normalizes old documents, so a raw caller that still puts one on
  // the def is simply ignored. A blind extrude reads it directly. An up_to that
  // cannot be honoured builds nothing and never reads it either (the early
  // return below), so the non-zero rule is deferred past that decision instead
  // of throwing over a value the solve would not use. up_to_next sizes itself at
  // the first body it meets (UP_TO_REACH) and never reads the value, but the
  // document format still requires it outside through_all, so a zero is refused
  // there.
  let distanceInvalid = false
  if (termination !== 'through_all' && (!Number.isFinite(distance) || distance === 0)) {
    // An up_to that cannot be honoured builds nothing and never reads the value,
    // so only its rule is deferred past that decision; every other termination
    // reads `distance` and keeps failing loudly here.
    if (termination === 'up_to') distanceInvalid = true
    else throw new Error('extrude: distance must be non-zero')
  }
  // Absent or 0 is the straight prism this feature has always built; only a
  // non-zero angle takes the draft path.
  const taper = Number(sub.taper ?? 0)
  if (!Number.isFinite(taper) || Math.abs(taper) >= 90) {
    throw new Error('extrude: taper must be a finite angle with |taper| < 90 degrees')
  }
  const taperDeg = taper
  const taperRad = (taper * Math.PI) / 180
  // A twist is the total rotation over the distance, right-handed about the
  // direction of travel. The loft needs one section per step, so an angle is
  // bounded by the same cap the builder names.
  const twist = Number(sub.twist ?? 0)
  if (!Number.isFinite(twist) || Math.abs(twist) > MAX_TWIST_DEG) {
    throw new Error(
      `extrude: twist must be a finite angle within +/-${MAX_TWIST_DEG} degrees ` +
        `(${MAX_TWIST_SECTIONS} loft sections of ${TWIST_STEP_DEG} degrees)`,
    )
  }
  const twistDeg = twist
  const twistRad = (twist * Math.PI) / 180
  // The two drafts compose only through a scaled, twisted loft, which v1 does
  // not build: refuse the pair by name instead of silently keeping one.
  if (twistDeg !== 0 && taperDeg !== 0) {
    throw new Error('extrude: twist with taper is not supported')
  }
  if (sketchRefs.length === 0) {
    throw new NeedsPickError('extrude: requires at least one profile reference')
  }
  // The pick gate refuses this mix for chips; a hand-written or old document
  // skips that gate, so the same classifier refuses it here before any geometry
  // is resolved. The resolved-face check below stays as the backstop.
  if (mixedProfileRefs(sketchRefs)) {
    throw new Error(
      'extrude: a profile mixing picked faces/edges with sketch areas is not supported; ' +
        'use one or the other',
    )
  }

  // B-rep edge picks define their profile from selected solid edges, not from a
  // sketch or a whole face; they resolve to an assembled planar face below and
  // join the cqFaces path. Everything else (sketch/face/surface refs) keeps the
  // original loop-collection route.
  const edgeRefs = sketchRefs.filter(isEdgeProfileRef)
  const profileRefs = sketchRefs.filter((s) => !isEdgeProfileRef(s))

  const loopsByRef: ProfileReferenceLoops[] = []
  const cqFaces: OccShape[] = []
  let firstPt: PlaneLike | null = null
  let firstSketchId = ''
  let firstSurfaces: Dict[] | undefined
  let firstPtData: PlaneLike | undefined
  // The realised precision of every sketch whose profile this feature builds
  // from: a body carries the max over them (kernel/precision.ts). A face or edge
  // pick has no sketch of its own and contributes nothing.
  let precision: KernelPrecision | null = null
  const profileErrors: string[] = []
  const profileQueries: string[] = []
  const unbuildableReasons: string[] = []
  // Accounting for the partial-profile report: the referenced areas and how
  // many of them produced a loop. Only the areas the reference NAMES count, so
  // a broken area elsewhere in a picked sketch does not turn this feature
  // partial.
  let areaTotal = 0
  let areaBuilt = 0
  // The tool's construction names, keyed by the faces and edges of the tool.
  const names = emptyShapeNames()

  for (const sketchRef of profileRefs) {
    let resolved
    try {
      resolved = collectExtrudeLoops(
        oc,
        scope,
        table,
        sketchRef,
        globalRepo,
        partStore,
        featuresById,
      )
    } catch (exc) {
      swallowUnlessTrap(exc)
      profileErrors.push(extractErrorMessage(exc))
      continue
    }
    if (resolved.face !== null) {
      cqFaces.push(resolved.face)
    } else {
      loopsByRef.push({ sketchId: resolved.sketchId, loops: resolved.loops, kind: resolved.kind })
      if (firstPt === null) {
        firstPt = resolved.plane
        firstSketchId = resolved.sketchId
        firstSurfaces = resolved.surfaces
        firstPtData = resolved.pt
      } else if (!samePlane(firstPt, resolved.plane)) {
        // Every loop below is lifted through firstPt's frame, so a second sketch
        // on a different plane would build its loops in the wrong place and
        // orientation; refuse it by name instead of building the wrong solid.
        // Face picks stay out of this guard: each face carries its own 3D frame,
        // and the mixed/coplanar guards below own them.
        throw new Error(
          `extrude: profile spans two different sketch planes (` +
          `${sketchDisplayName(firstSketchId, featureRows(featuresById))} and ` +
          `${sketchDisplayName(resolved.sketchId, featureRows(featuresById))}); build one feature per plane`,
        )
      }
    }
    // The sketch's own solve precision, read from the registration postRegister
    // publishes beside its topology. Accumulated across profile refs.
    precision = maxPrecision(precision, sketchPrecision(globalRepo, resolved.sketchId))
    const topo = (globalRepo.elements.get('_topo_' + resolved.sketchId) as Dict | undefined) ?? {}
    // Why an area the user could see and pick did not build. Scoped to the
    // areas this reference names: an unpicked area is not unbuildable. The
    // profile handoff's own refusals (a boundary that never closed or left
    // edges behind) fold in through the same report.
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

  // All picked edges together bound one coplanar profile loop -> one face.
  if (edgeRefs.length > 0) {
    try {
      cqFaces.push(scope.track(resolveEdgeProfileFace(oc, scope, table, edgeRefs, partStore, globalRepo)))
    } catch (exc) {
      swallowUnlessTrap(exc)
      profileErrors.push(extractErrorMessage(exc))
    }
  }

  const allLoops = joinProfileReferences(loopsByRef)
  if (profileErrors.length && cqFaces.length === 0 && allLoops.length === 0) {
    throw new Error(profileErrors.join('; '))
  }

  const partId = 'body_' + featureId
  const result: ExtrudeResult = { status: 'ok', body_id: partId }
  const operation = ((sub.operation as string) ?? 'add') as PartOperation
  const direction = (sub.direction as string) ?? 'normal'
  if (taperDeg !== 0 && direction === 'symmetric') {
    throw new Error(
      'extrude: taper is not supported with direction symmetric; use normal or reverse',
    )
  }
  if (twistDeg !== 0 && direction === 'symmetric') {
    throw new Error(
      'extrude: twist is not supported with direction symmetric; use normal or reverse',
    )
  }

  if (cqFaces.length === 0 && allLoops.length === 0) {
    // No profile geometry resolved -> no part. A part-less extrude is a failed
    // extrude (surfaced as a red feature), not a silent ok. (profileErrors are
    // already empty here -- a non-empty set threw above.)
    result.status = 'error'
    // Name the areas that failed the pre-flight gate. "no closed profile found"
    // is true but tells the user nothing they can act on; the stamped reason
    // names the joint and how wide it is.
    const why = unbuildableReasons.length ? ` (${unbuildableReasons.join('; ')})` : ''
    result.exception = `extrude: no closed profile found in the referenced sketch${why}; no part created`
    result.mesh_warning = 'no closed profile found; part has no shape'
    return result
  }

  if (cqFaces.length > 0 && allLoops.length > 0) {
    // Both were built; only one branch below can consume them, and the silent
    // drop reached applyPartOperation with profile_queries naming geometry the
    // body does not contain. sweep's mixed-profile guard refuses the same mix by name.
    throw new Error(
      'extrude: a profile mixing picked faces/edges with sketch areas is not supported; ' +
        'use one or the other',
    )
  }

  if (cqFaces.length > 1) {
    const n0 = faceNormal(oc, scope, cqFaces[0])
    const c0 = faceCentroid(oc, scope, cqFaces[0])
    for (let i = 1; i < cqFaces.length; i++) {
      const ni = faceNormal(oc, scope, cqFaces[i])
      const ci = faceCentroid(oc, scope, cqFaces[i])
      const dot = Math.abs(n0[0] * ni[0] + n0[1] * ni[1] + n0[2] * ni[2])
      const off = (ci[0] - c0[0]) * n0[0] + (ci[1] - c0[1]) * n0[1] + (ci[2] - c0[2]) * n0[2]
      if (Math.abs(dot - 1) > 1e-6 || Math.abs(off) > 1e-5) {
        // Every prism below is swept along face 0's normal, and an up_to target
        // is oriented from face 0's centroid alone: a face on another plane would
        // grow out of its own plane, or be trimmed to nothing.
        throw new Error(
          'extrude: picked faces are not coplanar; extrude them one plane at a time',
        )
      }
    }
  }

  // Up-to termination: resolve the target once, using a representative extrude
  // direction so a point target can take the extrude direction as its normal.
  if (taperDeg !== 0 && (termination === 'up_to' || termination === 'up_to_next' || termination === 'through_all')) {
    throw new Error(
      `extrude: taper is not supported with termination ${termination}; use termination blind`,
    )
  }
  if (twistDeg !== 0 && (termination === 'up_to' || termination === 'up_to_next' || termination === 'through_all')) {
    throw new Error(
      `extrude: twist is not supported with termination ${termination}; use termination blind`,
    )
  }
  const upToOffsetRaw = sub.up_to_offset
  const upToOffset = upToOffsetRaw === undefined || upToOffsetRaw === null ? 0 : Number(upToOffsetRaw)
  if (!Number.isFinite(upToOffset)) {
    throw new Error(`extrude: up_to_offset must be a finite number, got ${JSON.stringify(upToOffsetRaw)}`)
  }
  const upToStart = (sub.up_to_start as string | undefined) ?? 'sketch'
  if (upToStart !== 'sketch' && upToStart !== 'surface') {
    throw new Error(`extrude: unknown up_to_start ${JSON.stringify(upToStart)}; use sketch or surface`)
  }
  if (upToStart === 'surface' && termination !== 'up_to' && termination !== 'up_to_next') {
    throw new Error('extrude: up_to_start surface is read only with termination up_to or up_to_next')
  }
  if (upToStart === 'surface' && upToOffset === 0) {
    throw new Error('extrude: up_to_start surface needs a non-zero up_to_offset (the emboss height)')
  }
  // A through-all tool is sized from the bodies it cuts, which is meaningless
  // for a tool that adds material or intersects it. The pattern leaf's internal
  // tool build passes the authored operation because it forces `new` to get the
  // tool back; every authored solve judges its own operation.
  const terminationOperation = throughAllSource?.operation ?? operation
  if (termination === 'through_all' && terminationOperation !== 'cut') {
    throw new Error(
      `extrude: through_all is a cut termination, but operation is ${terminationOperation}; ` +
        'set operation: cut, or use termination: blind or up_to',
    )
  }
  const upToRef = (sub.up_to as string) ?? ''
  const usingFaces = cqFaces.length > 0 && allLoops.length === 0
  const upToMode = termination === 'up_to' || termination === 'up_to_next'
  if (upToMode && direction === 'symmetric') {
    throw new Error(`extrude ${termination}: symmetric direction is not supported`)
  }
  // One BRepAdaptor_Surface + BRepLProp_SLProps for the whole solve. Lazy, not
  // eager: faceNormal throws when the UV-midpoint normal is undefined (see
  // `faceNormal` in occ/primitives.ts), and only the branches that reach it
  // today may throw.
  let faceNormal0: Vec3 | null = null
  const profileNormal = (): Vec3 => (faceNormal0 ??= faceNormal(oc, scope, cqFaces[0]))
  let upToTarget: UpToTarget | null = null
  // A soft-failure sentence naming why the stop could not be honoured. The
  // termination is the authored intent, so it is never replaced by another one:
  // the solve returns before any tool is built and mints no body.
  let upToWarning: string | undefined
  // A solved curved target may have had to extend the face over the profile;
  // the note names that, and is written to solver_note on success.
  let upToNote: string | undefined
  if (termination === 'up_to' && upToRef) {
    const probeDir: Vec3 = usingFaces
      ? (direction === 'reverse'
          ? (profileNormal().map((n) => -n) as Vec3)
          : (profileNormal() as Vec3))
      : (resolveDirection((firstPt?.normal as number[]) ?? [0, 0, 1], firstPt as PlaneLike, direction, distance)[0] as Vec3)
    try {
      upToTarget = resolveUpToTarget(oc, scope, table, upToRef, probeDir, globalRepo, partStore)
    } catch (e) {
      // An ambiguity is the same soft failure as an empty pick: nothing can be
      // stopped at, so nothing is built. Every other error (a body/remap
      // failure, a kernel failure) stays a loud feature failure exactly as
      // before.
      if (!(e instanceof AmbiguousQueryError)) throw e
      upToWarning =
        `extrude: ${pickPhrase('up to target', upToRef, { featuresById })} matched several elements; ` +
        'nothing was built'
    }
    if (upToTarget === null && upToWarning === undefined) {
      upToWarning = `extrude: ${pickPhrase('up to target', upToRef, { featuresById })} no longer resolves; nothing was built`
    }
  } else if (termination === 'up_to') {
    // The staged editor hides `distance` while up_to has no pick, and a script
    // may publish the state before it picks one. There is no stop to build to,
    // so the feature soft fails and builds nothing rather than guessing a
    // blind prism the author never asked for.
    upToWarning = 'extrude: up_to has no target; nothing was built'
  }

  // Every degraded up_to stops here, before a tool exists: status ok keeps the
  // build and the export contract moving (the warning channel carries the soft
  // failure), `body_ids` is explicitly empty so no consumer chases a body that
  // was never minted, and `body_id` names the would-be target the way the
  // no-change body operation does. Returning before the tool build also leaves
  // no `@<id>/top_face`, side faces or distance handle registered, so a later
  // feature naming them fails with its own unresolved-ref sentence instead of
  // reading phantom geometry.
  if (termination === 'up_to' && upToTarget === null) {
    result.body_id = mergeTarget ?? Object.keys(partStore).sort()[0] ?? partId
    result.body_ids = []
    applyProfileProblems(result, profileErrors, unbuildableReasons, areaBuilt, areaTotal)
    prependWarning(result, upToWarning)
    return result
  }
  if (distanceInvalid) throw new Error('extrude: distance must be non-zero')

  // A through-all cut is sized from the bodies, not from the stored `distance`,
  // and measured from the profile plane. Normal and reverse stay one-sided and
  // sweep the union span ahead of the plane; symmetric is both-sided, so it
  // straddles the plane by the larger of the reach ahead and behind. Sizing by
  // the union span alone under-cuts symmetric whenever the plane is off-centre.
  let sweepDistance: number
  if (termination === 'through_all') {
    const frameNormal: Vec3 = usingFaces
      ? profileNormal()
      : (((firstPt?.normal as number[]) ?? [0, 0, 1]) as Vec3)
    const sweepDir = direction === 'reverse'
      ? (frameNormal.map((n) => -n) as Vec3)
      : frameNormal
    const planeOrigin: Vec3 = usingFaces
      ? faceCentroid(oc, scope, cqFaces[0])
      : (((firstPt?.origin as number[] | undefined) ?? [0, 0, 0]) as Vec3)
    const extent = throughAllSweepExtent(
      oc,
      scope,
      table,
      throughAllSource?.parts ?? partStore,
      mergeTarget,
      unitDirection(sweepDir),
      planeOrigin,
    )
    sweepDistance = direction === 'symmetric'
      ? 2 * Math.max(extent.ahead, extent.behind)
      : extent.span
  } else {
    sweepDistance = distance
  }

  let toolShape: OccShape
  // The blind one-sided sweep, distance included: the tool spans the profile
  // plus [0, sweep]. Set only on the plain normal/reverse branches, the ones a
  // cut that misses can be flipped on.
  let sweep: Vec3 | null = null
  if (usingFaces) {
    const faceNormalVec = profileNormal()
    const reverseVec = faceNormalVec.map((n) => -n) as Vec3
    // The picked face's own name, when a body names it, seeds the tool: it goes
    // on the prism cap copied from that face, rides every fuse and the up-to
    // trim by their face history, and the neighbour pass below names the rest
    // of the tool from it.
    const seed = partFaceName(oc, scope, table, partStore, cqFaces[0])
    if (seed !== null) names.faceAncestry[seed.uuid] = seed.ancestry
    const prism = (face: OccShape, dir: Vec3, length: number, seeded: boolean): OccShape => {
      // A picked face has no sketch plane, so a twist turns about its own
      // centroid; the panel's note says so. The read is skipped when there is
      // no twist, which is every taper and straight call here.
      const axisOrigin: Vec3 = twistRad === 0 ? [0, 0, 0] : faceCentroid(oc, scope, face)
      const builder = sweepBuilderFor(
        oc, scope, face, axisOrigin, dir, length, taperRad, twistRad,
      )
      const cap = seeded && seed !== null ? builder.FirstShape?.() : undefined
      if (cap !== undefined) names.faceNames.set(scope.track(cap) as OccSubShape, seed!.uuid)
      return builder.Shape()
    }
    const fuse = (a: OccShape, b: OccShape): OccShape => {
      const r = booleanWithHistory(oc, scope, a, b, 'fuse')
      names.faceNames = carryFaceNames(r.faceOrigin, names.faceNames, names.faceNames)
      return r.shape
    }
    const nominal = (direction === 'reverse' ? reverseVec : faceNormalVec) as Vec3
    if (upToTarget !== null || termination === 'up_to_next') {
      const target = upToTarget
      const profileOrigin = pickedFaceProfileOrigin(oc, scope, cqFaces[0])
      let dirVec: Vec3
      let targetFace: OccShape | null = null
      if (termination === 'up_to_next') {
        // up_to_next uses the authored direction: the body it meets decides
        // where it stops, not a picked element that could flip the sweep.
        dirVec = nominal
      } else if (upToStart === 'surface') {
        targetFace = surfaceFace(target!)
        dirVec = orientToFace(oc, scope, targetFace, profileOrigin, nominal)
      } else if (target!.kind === 'face') {
        targetFace = target!.face
        dirVec = orientToFace(oc, scope, targetFace, profileOrigin, nominal)
      } else {
        dirVec = orientToTarget(target!.cut, profileOrigin, nominal)
      }
      const tool = fuseChain(
        scope,
        scope.track(prism(cqFaces[0], dirVec, UP_TO_REACH, true)),
        cqFaces.slice(1).map((f) => scope.track(prism(f, dirVec, UP_TO_REACH, false))),
        fuse,
      )
      if (termination === 'up_to_next') {
        const candidates = nextCandidates(table, partStore, mergeTarget, featuresById)
        if (upToStart === 'surface') {
          const slab = embossAtNext(oc, scope, tool, candidates, dirVec, profileOrigin, upToOffset)
          toolShape = scope.track(slab.shape)
          names.faceNames = carryFaceNames(slab.faceOrigin, names.faceNames, null)
          if (slab.note !== undefined) upToNote = slab.note
        } else {
          const trimmed = trimAtNext(oc, scope, tool, candidates, dirVec, profileOrigin, upToOffset)
          toolShape = scope.track(trimmed.shape)
          names.faceNames = carryFaceNames(trimmed.faceOrigin, names.faceNames, null)
        }
      } else if (upToStart === 'surface') {
        const slab = surfaceSlab(oc, scope, tool, [targetFace!], dirVec, upToOffset)
        toolShape = scope.track(slab.shape)
        names.faceNames = carryFaceNames(slab.faceOrigin, names.faceNames, null)
        if (slab.note !== undefined) upToNote = slab.note
      } else if (target!.kind === 'face') {
        let trimTarget: OccShape = target!.face
        if (upToOffset !== 0) trimTarget = scope.track(offsetFace(oc, scope, target!.face, upToOffset))
        try {
          const trimmed = trimAtFace(oc, scope, tool, trimTarget, dirVec)
          toolShape = scope.track(trimmed.shape)
          names.faceNames = carryFaceNames(trimmed.faceOrigin, names.faceNames, null)
          if (trimmed.extended) upToNote = 'up_to: the face did not cover the profile; trimmed at its extended surface'
        } finally {
          if (trimTarget !== target!.face) scope.release(trimTarget)
        }
      } else {
        const cut = shiftCut(target!.cut, dirVec, upToOffset)
        const trimmed = trimAtPlane(oc, scope, tool, cut, dirVec)
        toolShape = scope.track(trimmed.shape)
        names.faceNames = carryFaceNames(trimmed.faceOrigin, names.faceNames, null)
      }
      // The trim consumes the over-length prism.
      scope.release(tool)
    } else if (direction === 'symmetric') {
      const half = sweepDistance / 2.0
      // Pair-first order preserved from the pre-disposal version: both halves
      // of a face fuse together, then into the running tool. Both halves' caps
      // sit inside the pair, so neither is seeded.
      const halfPair = (f: OccShape): OccShape => {
        const pos = scope.track(prism(f, faceNormalVec, half, false))
        const neg = scope.track(prism(f, reverseVec, half, false))
        const pair = scope.track(fuse(pos, neg))
        scope.release(pos)
        scope.release(neg)
        return pair
      }
      let tool = scope.track(halfPair(cqFaces[0]))
      for (const f of cqFaces.slice(1)) {
        const pair = scope.track(halfPair(f))
        const fused = scope.track(fuse(tool, pair))
        scope.release(tool)
        scope.release(pair)
        tool = fused
      }
      toolShape = tool
    } else {
      const dir = direction === 'reverse' ? reverseVec : faceNormalVec
      sweep = dir.map((c) => c * sweepDistance) as Vec3
      toolShape = fuseChain(
        scope,
        scope.track(prism(cqFaces[0], dir, sweepDistance, true)),
        cqFaces.slice(1).map((f) => scope.track(prism(f, dir, sweepDistance, false))),
        fuse,
      )
    }
    const edgeResult = nameNeighboursAndDeriveEdges(oc, scope, toolShape, names.faceNames, names.faceAncestry)
    names.edgeNames = edgeResult.edgeNames
    Object.assign(names.edgeAncestry, edgeResult.edgeAncestry)
  } else {
    const normal = (firstPt?.normal as number[]) ?? [0, 0, 1]
    const [directionVec, effectiveDistance, effectivePlane] = resolveDirection(
      normal,
      firstPt as PlaneLike,
      direction,
      sweepDistance,
    )
    // The ray and the inside classifier use a point inside the profile itself,
    // not the sketch plane's frame origin or the loop's area centroid: a plane
    // placed away from its drawing, or a concave loop whose centroid falls in
    // its notch, would decide the side from a point the profile never occupies.
    const profileOrigin = sketchProfileOrigin(
      allLoops.length > 0 ? allLoops[0] : undefined,
      firstPt,
      effectivePlane.origin,
    )
    let targetFace: OccShape | null = null
    let sweepDir: Vec3 = directionVec as Vec3
    if (upToTarget !== null || termination === 'up_to_next') {
      if (termination === 'up_to_next') {
        sweepDir = directionVec as Vec3
      } else if (upToStart === 'surface') {
        targetFace = surfaceFace(upToTarget!)
        sweepDir = orientToFace(oc, scope, targetFace, profileOrigin, directionVec as Vec3)
      } else if (upToTarget!.kind === 'face') {
        targetFace = upToTarget!.face
        sweepDir = orientToFace(oc, scope, targetFace, profileOrigin, directionVec as Vec3)
      } else {
        sweepDir = orientToTarget(upToTarget!.cut, profileOrigin, directionVec as Vec3)
      }
    }
    const length = upToTarget !== null || termination === 'up_to_next' ? UP_TO_REACH : effectiveDistance
    const lineage = extrudeProfileWithLineage(
      oc,
      scope,
      allLoops,
      effectivePlane,
      sweepDir,
      length,
      firstSketchId,
      featureId,
      taperDeg,
      twistDeg,
      precision,
    )
    // A planar up_to keeps the old top-face registration at the blind distance;
    // a curved face or a next stop has no honest flat frame to register. An
    // apex end has no top face at all; the lineage reports it so no phantom
    // plane is registered at `distance`.
    const apexMode = lineage.apex !== null && lineage.apex !== undefined
    if (
      (termination === 'blind' || (termination === 'up_to' && upToTarget?.kind === 'plane' && upToStart !== 'surface')) &&
      firstSurfaces !== undefined && firstPtData !== undefined
    ) {
      registerTopFace(
        globalRepo, featureId, firstPtData, firstSurfaces, effectiveDistance,
        taperDeg, apexMode, twistDeg, direction === 'reverse',
      )
    }
    // The tool is scope-owned from here: applyPartOperation detaches whatever
    // becomes a body, and the leftover (an add/cut tool, a compound wrapper)
    // frees at dispose instead of living for the worker session.
    const swept = scope.track(lineage.solid)
    mergeShapeNames(names, lineage)
    if (upToTarget !== null || termination === 'up_to_next') {
      if (termination === 'up_to_next') {
        const candidates = nextCandidates(table, partStore, mergeTarget, featuresById)
        if (upToStart === 'surface') {
          const slab = embossAtNext(oc, scope, swept, candidates, sweepDir, profileOrigin as Vec3, upToOffset)
          toolShape = scope.track(slab.shape)
          names.faceNames = carryFaceNames(slab.faceOrigin, names.faceNames, null)
          if (slab.note !== undefined) upToNote = slab.note
        } else {
          const trimmed = trimAtNext(oc, scope, swept, candidates, sweepDir, profileOrigin as Vec3, upToOffset)
          toolShape = scope.track(trimmed.shape)
          names.faceNames = carryFaceNames(trimmed.faceOrigin, names.faceNames, null)
        }
      } else if (upToStart === 'surface') {
        const slab = surfaceSlab(oc, scope, swept, [targetFace!], sweepDir, upToOffset)
        toolShape = scope.track(slab.shape)
        names.faceNames = carryFaceNames(slab.faceOrigin, names.faceNames, null)
        if (slab.note !== undefined) upToNote = slab.note
      } else if (upToTarget!.kind === 'face') {
        let trimTarget: OccShape = upToTarget!.face
        if (upToOffset !== 0) trimTarget = scope.track(offsetFace(oc, scope, upToTarget!.face, upToOffset))
        try {
          const trimmed = trimAtFace(oc, scope, swept, trimTarget, sweepDir)
          toolShape = scope.track(trimmed.shape)
          names.faceNames = carryFaceNames(trimmed.faceOrigin, names.faceNames, null)
          if (trimmed.extended) upToNote = 'up_to: the face did not cover the profile; trimmed at its extended surface'
        } finally {
          if (trimTarget !== upToTarget!.face) scope.release(trimTarget)
        }
      } else {
        const cut = shiftCut(upToTarget!.cut, sweepDir, upToOffset)
        const trimmed = trimAtPlane(oc, scope, swept, cut, sweepDir)
        toolShape = scope.track(trimmed.shape)
        names.faceNames = carryFaceNames(trimmed.faceOrigin, names.faceNames, null)
      }
      scope.release(swept)
      nameTrimmedEnds(oc, scope, toolShape, names, featureId)
      const edges = deriveEdgeNames(oc, scope, toolShape, names.faceNames, names.faceAncestry)
      names.edgeNames = edges.edgeNames
      Object.assign(names.edgeAncestry, edges.edgeAncestry)
    } else {
      toolShape = swept
      if (direction !== 'symmetric') sweep = sweepDir.map((c) => c * length) as Vec3
    }
  }

  // Editing handle: blind extrudes expose a draggable distance arrow anchored
  // at the profile centroid swept to the end face, so the grab point rides the
  // face the distance moves. Up-to and through-all have no authored distance to
  // drag (through-all's length belongs to the bodies, not to the field).
  if (termination === 'blind') {
    const grabDist = direction === 'symmetric' ? distance / 2 : distance
    let handleDir: number[] | null = null
    let handleBase: number[] | null = null
    if (usingFaces) {
      const n = profileNormal()
      handleDir = direction === 'reverse' ? (n.map((c) => -c) as Vec3) : n
      handleBase = faceCentroid(oc, scope, cqFaces[0])
    } else if (firstPt !== null && allLoops.length > 0) {
      const [dirVec] = resolveDirection((firstPt.normal as number[]) ?? [0, 0, 1], firstPt, direction, distance)
      handleDir = dirVec
      handleBase = sketchToWorld2d(loopCentroid(allLoops[0]), firstPt)
    }
    if (handleDir !== null && handleBase !== null) {
      const anchor = offsetAlong(handleBase, handleDir, grabDist)
      const handle = anchor === null
        ? null
        : linearHandle('distance', anchor, handleDir, distance, direction === 'symmetric' ? 0.5 : 1)
      if (handle !== null) result.handle = handle
    }
  }

  // The emboss/deboss slab has two legal no-op pairings: a cut of a slab that
  // sits in air, and an add of one inside material. The body operation reports
  // the add's no-change itself (it fuses to an empty diff), but a cut that
  // misses every body is normally an authoring error. In surface mode it is one
  // of the documented pairings, so it reports the same no-change warning
  // instead of turning the feature red. Only that exact miss is converted; a
  // kernel failure still throws.
  let opResult
  try {
    opResult = applyPartOperation(oc, scope, table, {
      toolShape,
      partStore,
      operation,
      mergeTarget,
      partId,
      featureId,
      sketchId: firstSketchId,
      opName: 'extrude',
      profileQueries,
      faceNames: names.faceNames,
      edgeNames: names.edgeNames,
      faceAncestry: names.faceAncestry,
      edgeAncestry: names.edgeAncestry,
      capAncestry: names.capAncestry,
      precision,
      // An add extends the part; a profile that reaches no existing body is a
      // misplaced sketch, not a second part. `operation: new` is the way to start
      // one, and it is the only way (an add mints nothing).
      addRequiresExisting: operation === 'add',
      ...(operation === 'cut' && sweep !== null && { oppositeProbe: oppositeCutProbe(oc, scope, toolShape, sweep, direction) }),
    })
  } catch (e) {
    // An up-to/next cut whose tool stops exactly on the stop surface (offset 0)
    // removes no material by construction; the same holds for the surface
    // mode's air-side pairing. Report the no-change warning rather than the
    // miss error a blind cut earns, because the stop is the authored geometry.
    // The regex reads partOps' own miss text: that message is user-facing and
    // may be reworded, so the two must change together.
    const missed =
      upToMode &&
      operation === 'cut' &&
      e instanceof Error &&
      /cut does not intersect any target part/.test(e.message)
    if (!missed) throw e
    opResult = {
      status: 'ok',
      body_id: mergeTarget ?? Object.keys(partStore).sort()[0] ?? partId,
      body_ids: [],
      solver_warning: 'extrude: operation produced no geometry change',
    }
  }
  Object.assign(result, opResult)
  // The surface slab sits exactly between the stop and its offset, so its sign
  // against the material is the pairing rule: an add with a negative (into the
  // material) slab and a cut with a positive (into the air) slab add or remove
  // nothing. The body operation may still see a topology change where the slab
  // lies flush with the surface, so name the no-op here as well.
  if (
    upToStart === 'surface' &&
    ((operation === 'add' && upToOffset < 0) || (operation === 'cut' && upToOffset > 0)) &&
    !String(result.solver_warning ?? '').includes('no geometry change')
  ) {
    const noChange = 'extrude: operation produced no geometry change'
    result.solver_warning = result.solver_warning === undefined
      ? noChange
      : `${result.solver_warning}; ${noChange}`
  }

  if (upToNote !== undefined) result.solver_note = upToNote

  // An add with no explicit merge target fuses into the FIRST body it connects
  // to and then stops. When the new solid also reaches another body, that body
  // stays separate: silently, before this check, the caller saw one fused body
  // and a second one it did not ask for. Name it and the one-step fix rather
  // than widening the operation here (user decision: warn now, fuse-all later).
  // "Reaches" needs both probes: the Common sees an overlap or a fully enclosed
  // body, the distance probe sees a body only a shared face connects.
  if (operation === 'add' && !mergeTarget && opResult.body_id !== partId) {
    const touched: string[] = []
    for (const otherId of Object.keys(partStore).sort()) {
      if (otherId === opResult.body_id || (opResult.body_ids ?? []).includes(otherId)) continue
      const other = partStore[otherId]
      if (other.shape === null) continue
      const otherShape = table.get<OccShape>(other.shape)
      if (shapesIntersect(oc, otherShape, toolShape) || shapesTouch(oc, otherShape, toolShape)) {
        touched.push(otherId)
      }
    }
    if (touched.length > 0) {
      const warning = `extrude: the new solid also touches ${touched.join(', ')}; add a boolean union to fuse it`
      result.solver_warning = result.solver_warning === undefined
        ? warning
        : `${result.solver_warning}; ${warning}`
    }
  }

  applyProfileProblems(result, profileErrors, unbuildableReasons, areaBuilt, areaTotal)

  return result
}
