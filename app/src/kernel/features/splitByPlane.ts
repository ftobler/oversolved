// The split leaf: cut one or more bodies with a plane and keep the side above
// it, the side below it, or both sides as separate bodies.
//
// The tool is a finite box covering one side of the plane (occ/halfSpace.ts),
// cut through the ordinary history-aware boolean pipeline. `above` is the side
// the plane's normal points to; a picked planar face's normal is the face's
// OUTWARD normal, so `above` there is the air side of that face.
//
// Every body is computed before any body is re-seated, and a body the plane
// misses is an exception rather than a silent skip: a split that keeps nothing
// is an authoring error (a plane edited past the body), so the row goes red and
// the body is left exactly as it was. The first pass also mints every name, so
// a failed transfer is caught before the store changes too; only the re-seat
// itself still runs in the second pass (see the accepted near-tie limitation in
// docs/document.md).

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import type { HandleTable } from '../occ/handleTable'
import type { PartSolid, BrepDiff } from '../types3d'
import type { SplitFeatureDef, SplitKeep } from '@/types/cad'
import type { Repository } from '../query'
import type { ShapeNames } from '../occ/partNames'
import type { FaceOrigin } from '../occ/booleans'
import { readPartNames } from '../occ/partNames'
import { booleanWithDiff, exploreSolids } from '../occ/booleans'
import { volumeForMeasure } from '../occ/volume'
import { SubShapeMap } from '../occ/subshapeIdentity'
import { makeHalfSpaceBox } from '../occ/halfSpace'
import { mintFaceUuid, splitPlaneFacePath, type SplitSide } from '../constructionName'
import { resolvePartRefList } from './shared/partResolution'
import { resolvePlaneRef } from './shared/planes'
import { transferBooleanNames } from './booleanLineage'
import { resplitPart, splitSolids } from './partSplit'
import { TOL_VOLUME_DEGENERATE, TOL_VOLUME_SUM } from '../solverConstants'
import { NeedsPickError } from '../errors'

const KEEP_VALUES: readonly SplitKeep[] = ['above', 'below', 'both']

export interface SplitResult {
  [key: string]: unknown
  status: string
  body_id: string
  body_ids: string[]
  operation: string
  solver_warning?: string
}

// One cut of one body against one half-space box.
interface HalfCut {
  side: SplitSide
  shape: OccShape
  diff: BrepDiff
  faceOrigin: FaceOrigin[]
  // The box face that becomes this half's cap, named by the transfer.
  base: OccSubShape
}

// Everything a body needs before any store mutation, so a later failure cannot
// leave the earlier bodies half applied.
interface SplitPlan {
  part: PartSolid
  // The shape the body is re-seated on: the one kept cut, or the compound of
  // both halves for `keep: both`.
  shape: OccShape
  // The construction names for `shape`, minted in the first pass: the transfer
  // is store-free, so a failure here still leaves every body untouched.
  names: ShapeNames
  diff: BrepDiff
  // The solid that must keep `body.id` when the result disconnects. Only
  // `keep: both` names one (the geometric first solid of the above half).
  preferred: OccShape | null
}

function keepOf(cfg: Partial<SplitFeatureDef>): SplitKeep {
  const raw = cfg.keep
  // Saved documents store keep; an absent one in a legacy or hand-written document stays above.
  if (raw === undefined || raw === null) return 'above'
  if (typeof raw === 'string' && (KEEP_VALUES as readonly string[]).includes(raw)) return raw as SplitKeep
  throw new Error(
    `split: unknown keep value ${JSON.stringify(raw)}; use one of ${KEEP_VALUES.map((v) => `"${v}"`).join(', ')}`,
  )
}

function capName(featureId: string, partSlot: string, side: SplitSide): string {
  return mintFaceUuid(splitPlaneFacePath(featureId, partSlot, side))
}

/**
 * Refuse a tool face that reached the result without being a box base. Every
 * wall and the far face of a half-space box must be outside the body, so seeing
 * one in the history means the box was too small and the cap would be named off
 * the wrong face. Internal by construction; a user cannot cause it.
 */
function assertOnlyBaseToolFaces(faceOrigin: FaceOrigin[], bases: SubShapeMap<string>, partId: string): void {
  for (const origin of faceOrigin) {
    if (!origin.fromTool) continue
    if (!bases.has(origin.source)) {
      throw new Error(
        `split: internal: the half-space box for body '${partId}' was too small ` +
        '(a tool face other than its base reached the result)',
      )
    }
  }
}

/**
 * Solve a split feature. Throws for every authoring error the builder turns
 * into an exception status: no bodies, no plane, an unknown keep value, a body
 * the plane misses, or a kept side with no material.
 */
export function solveSplit(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: { id?: string; split?: Partial<SplitFeatureDef> },
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
): SplitResult {
  const featureId = feature.id ?? ''
  const cfg = feature.split ?? {}
  const keep = keepOf(cfg)

  const partQueries = cfg.bodies ?? []
  if (partQueries.length === 0) throw new NeedsPickError('split: no parts picked')
  const planeQuery = cfg.plane ?? ''
  if (!planeQuery) throw new NeedsPickError('split: plane is required')
  const { origin, normal } = resolvePlaneRef(globalRepo, planeQuery, partStore, 'split')

  // Resolve every target before touching a shape, so a bad ref fails the whole
  // feature instead of after some bodies were already split.
  const targets = resolvePartRefList(partQueries, globalRepo, partStore, 'split')

  const plans: SplitPlan[] = targets.map((key) => {
    const part = partStore[key]
    if (part === undefined) throw new Error(`split: part no longer exists: ${JSON.stringify(key)}`)
    if (part.shape === null) throw new Error(`split: part has no shape: ${JSON.stringify(key)}`)
    const shape = table.get<OccShape>(part.shape)
    const names = readPartNames(oc, scope, shape, part)
    // Additivity is judged once per split, not in the boolean hot path, so it
    // pays the accurate read: the eps decision read is 0.6% high on a
    // BSPLINE-surfaced body, which would make its own halves miss.
    const sourceVolume = Math.abs(volumeForMeasure(oc, scope, shape))
    const unifyFaces = !part.imported
    // The body's inherited precision widens the cut's clean like any merge.
    const precision = part.precision ?? null

    // `above` keeps the normal side, so it cuts away a box on the opposite
    // normal and its cap is that box's base; `below` is the mirror image.
    const cutAbove = keep === 'above' || keep === 'both'
    const cutBelow = keep === 'below' || keep === 'both'
    const cut = (side: SplitSide): HalfCut => {
      const boxNormal: [number, number, number] = side === 'above'
        ? [-normal[0], -normal[1], -normal[2]]
        : [normal[0], normal[1], normal[2]]
      const box = makeHalfSpaceBox(oc, scope, origin, boxNormal, shape)
      const res = booleanWithDiff(oc, scope, shape, box.shape, 'cut', { unifyFaces, precision })
      return {
        side,
        shape: scope.track(res.shape),
        diff: res.diff,
        faceOrigin: res.faceOrigin,
        base: box.base as OccSubShape,
      }
    }
    const above = cutAbove ? cut('above') : null
    const below = cutBelow ? cut('below') : null

    // Both budgets are fractions of the source volume, the volume ladder says
    // why: OCC's integration error scales with the solid, so the split verdict
    // must hold on a 1000x copy of the part, not just at scale 1.
    const epsilon = TOL_VOLUME_DEGENERATE * sourceVolume
    const aboveVolume = above === null ? 0 : Math.abs(volumeForMeasure(oc, scope, above.shape))
    const belowVolume = below === null ? 0 : Math.abs(volumeForMeasure(oc, scope, below.shape))

    if (keep === 'both') {
      if (aboveVolume <= epsilon || belowVolume <= epsilon) {
        throw new Error(`split: the plane does not cross part '${key}'`)
      }
      const sum = aboveVolume + belowVolume
      if (Math.abs(sum - sourceVolume) > TOL_VOLUME_SUM * sourceVolume) {
        throw new Error(
          `split: the halves of part '${key}' do not add up (${aboveVolume} + ${belowVolume} = ${sum}, ` +
          `the part is ${sourceVolume})`,
        )
      }
    } else {
      const side: SplitSide = keep === 'below' ? 'below' : 'above'
      const kept = side === 'above' ? aboveVolume : belowVolume
      if (kept <= epsilon) {
        throw new Error(`split: nothing of part '${key}' lies ${side} the plane`)
      }
      if (Math.abs(kept - sourceVolume) <= epsilon) {
        throw new Error(`split: the plane does not cross part '${key}'`)
      }
    }

    const bases = new SubShapeMap<string>()
    if (above !== null) bases.set(above.base, capName(featureId, key, 'above'))
    if (below !== null) bases.set(below.base, capName(featureId, key, 'below'))
    if (above !== null) assertOnlyBaseToolFaces(above.faceOrigin, bases, key)
    if (below !== null) assertOnlyBaseToolFaces(below.faceOrigin, bases, key)

    if (keep === 'both') {
      const halfAbove = above as HalfCut
      const halfBelow = below as HalfCut
      const compound = compoundOf(oc, scope, [halfAbove, halfBelow])
      // One transfer over both halves together: a face the plane crosses has one
      // output in each half, and two separate transfers would hand that face's
      // UUID to both. One call makes it a genuine split and names the children.
      const produced = transferFor(
        oc, scope, featureId, names, compound,
        [...halfAbove.faceOrigin, ...halfBelow.faceOrigin],
        bases,
      )
      // The above half keeps the body id: it is the material on the normal
      // side, which is what the id meant before the split. The geometric order
      // partSplit uses names that solid, never the OCC explorer order.
      return {
        part,
        shape: compound,
        names: produced,
        diff: halfAbove.diff,
        preferred: splitSolids(oc, scope, halfAbove.shape)[0] ?? null,
      }
    }
    // One side: the other cut was never made, so the caps map holds exactly the
    // kept side's base.
    const kept = (keep === 'below' ? below : above) as HalfCut
    return {
      part,
      shape: kept.shape,
      names: transferFor(oc, scope, featureId, names, kept.shape, kept.faceOrigin, bases),
      diff: kept.diff,
      preferred: null,
    }
  })

  // Second pass: every body passed its guards and every name is minted, so the
  // store may now change. Only the re-seat can still throw (partSplit refuses a
  // near-tie body order); that is an accepted limitation, documented.
  const allIds: string[] = []
  for (const plan of plans) {
    const ids = resplitPart(
      oc, scope, table, partStore, plan.part, plan.shape, featureId, plan.names, plan.preferred,
    )
    plan.part.brep_diff = plan.diff
    plan.part.modified_by.push(featureId)
    allIds.push(...ids)
  }

  return { status: 'ok', body_id: allIds[0], body_ids: allIds, operation: keep }
}

/** Both halves of a `keep: both` split as one compound, so one transfer sees
 *  every piece (and a crossed face's two outputs) at once. */
function compoundOf(oc: OccModule, scope: DisposeScope, halves: HalfCut[]): OccShape {
  const compound = scope.track(new oc.TopoDS_Compound())
  const builder = scope.track(new oc.BRep_Builder())
  builder.MakeCompound(compound as never)
  for (const half of halves) {
    for (const solid of exploreSolids(oc, scope, half.shape)) builder.Add(compound as never, solid)
  }
  return compound
}

/** Names for a cut's result: the target's faces carry verbatim, each box base
 *  becomes its side's cap. The box is this split's own tool, so its cap face
 *  and the edges between a cap and an older face belong to the split: without
 *  the creator, a cap edge next to a face an earlier feature owns reads that
 *  face's owner instead. */
function transferFor(
  oc: OccModule,
  scope: DisposeScope,
  featureId: string,
  names: ShapeNames,
  partShape: OccShape,
  faceOrigin: FaceOrigin[],
  toolFaceNames: SubShapeMap<string>,
): ShapeNames {
  return transferBooleanNames(oc, scope, {
    partShape,
    faceOrigin,
    targetFaceNames: names.faceNames,
    targetFaceAncestry: names.faceAncestry,
    targetCapAncestry: names.capAncestry,
    targetFaceOwner: names.faceOwner,
    targetEdgeOwner: names.edgeOwner,
    toolFaceNames,
    toolFaceAncestry: {},
    toolCapAncestry: {},
    toolCreatedBy: featureId,
    // The box is this cut's own tool, never a kept body, so the cap UUIDs are
    // already unique to the split and carry verbatim.
    toolUuidScope: null,
  })
}
