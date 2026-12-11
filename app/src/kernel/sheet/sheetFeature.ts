// The sheet feature contract every later sheet feature follows (phase 6). A
// sheet feature reads the body's tracked sheet for parameters, builds only its
// delta through OCC, names it by construction, and returns a seed patch in its
// result. It never writes a model or `sheet` (K1, K4): the transaction around
// the leaf recognizes the result and applies the patch.
//
// The patch is additive by construction. A feature may only introduce entries
// keyed by ids it minted; a patch entry that already exists in the seed belongs
// to another feature and is refused instead of silently replacing it, so a
// second flange can never rewrite the first one's K.

import type { DisposeScope } from '../occ/disposeScope'
import type { HandleTable } from '../occ/handleTable'
import type { OccModule, OccShape } from '../occ/occTypes'
import type { PartSolid } from '../types3d'
import type { ProducedNames } from '../features/partSplit'
import { booleanWithDiffMany } from '../occ/booleans'
import { readPartNames } from '../occ/partNames'
import { transferBooleanNames } from '../features/booleanLineage'
import { resplitPart } from '../features/partSplit'
import type { BendKSeed, RipSeed, SheetSeed } from './sheetTypes'
import type { SheetState } from './sheetState'

/** A tracked sheet always has its recognized model: only an ended-final body
 *  carries a null one until the flat is requested. */
export type TrackedSheet = SheetState & { model: NonNullable<SheetState['model']> }

/** The seed entries a sheet feature adds: per-bend K overrides keyed by the
 *  bend id it minted, and rip entries (reserved for the features that cut
 *  corners). Both are appended, never used to edit an existing entry. */
export interface SeedPatch {
  bend_k?: BendKSeed[]
  rips?: RipSeed[]
}

export interface SheetFuseContext {
  oc: OccModule
  scope: DisposeScope
  table: HandleTable
  store: Record<string, PartSolid>
  featureId: string
}

/** The tracked sheet a sheet feature reads its parameters from. A body with no
 *  sheet, or one whose tracking already ended, is refused by name: the feature
 *  cannot invent a thickness or a bend radius. */
export function requireTracked(part: PartSolid, featureLabel: string): TrackedSheet {
  const sheet = part.sheet
  if (sheet === undefined) {
    throw new Error(`${featureLabel}: convert the body to sheet metal first`)
  }
  if (sheet.status !== 'tracked' || sheet.model === null) {
    throw new Error(`${featureLabel}: the sheet is no longer tracked; end it or convert the body again`)
  }
  return sheet as TrackedSheet
}

function optionalNumber(value: unknown, field: string): number | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${field} must be a number`)
  }
  return value
}

export interface SheetFeatureSpec {
  radius?: unknown
  k?: unknown
}

/** The parameters a sheet feature builds with: the authored override first,
 *  then the start's seed, then the recognizer's deduced model. Thickness is
 *  always the recognized one; a disagreement is the recognizer's refusal to
 *  report, never a second measurement here. */
export function sheetParams(sheet: TrackedSheet, spec: SheetFeatureSpec): {
  t: number
  radius: number
  k: number
} {
  const radius = optionalNumber(spec.radius, 'radius')
    ?? sheet.seed.default_radius
    ?? sheet.model.default_radius
  if (!(radius > 0)) {
    throw new Error('set a default bend radius on Convert or enter a radius')
  }
  const k = optionalNumber(spec.k, 'K-factor') ?? sheet.seed.k
  if (k < 0 || k > 1) throw new Error('K-factor must be between 0 and 1')
  return { t: sheet.model.thickness, radius, k }
}

function ripKey(rip: RipSeed): string {
  return [...rip.wall_faces].sort().join('|')
}

/** Apply a sheet feature's patch to the seed it will be recognized with. A key
 *  already present is another feature's entry, so it throws rather than
 *  overwriting: the only legal patch is an addition. */
export function applySeedPatch(seed: SheetSeed, patch: SeedPatch, featureLabel: string): SheetSeed {
  const bendK = [...seed.bend_k]
  const rips = [...seed.rips]
  const seenBends = new Set(bendK.map((entry) => entry.bend_id))
  const seenRips = new Set(rips.map(ripKey))
  for (const entry of patch.bend_k ?? []) {
    if (seenBends.has(entry.bend_id)) {
      throw new Error(`${featureLabel}: the seed patch names a bend another feature already owns`)
    }
    seenBends.add(entry.bend_id)
    bendK.push({ ...entry })
  }
  for (const entry of patch.rips ?? []) {
    const key = ripKey(entry)
    if (seenRips.has(key)) {
      throw new Error(`${featureLabel}: the seed patch names a rip another feature already owns`)
    }
    seenRips.add(key)
    rips.push({ ...entry, wall_faces: [...entry.wall_faces] })
  }
  return { ...seed, bend_k: bendK, rips }
}

/** Fuse every delta piece into the body with the existing boolean pipeline
 *  (cleanup preset BOOLEAN) and re-seat the result through `resplitPart`. The
 *  transaction recognizes the body afterwards; this helper never does. */
export function fuseSheetDelta(
  ctx: SheetFuseContext,
  part: PartSolid,
  delta: OccShape | readonly OccShape[],
  names: ProducedNames,
): string[] {
  if (part.shape === null) throw new Error('the sheet body has no shape to fuse into')
  const { oc, scope, table, store, featureId } = ctx
  const partShape = table.get<OccShape>(part.shape)
  const target = readPartNames(oc, scope, partShape, part)
  // Several pieces go in as several tools, never wrapped in a compound: OCC's
  // fuse treats a compound as one operand and leaves the pieces unwelded to each
  // other and to the body. The multi-tool form takes them all in one operation.
  const tools = Array.isArray(delta) ? delta : [delta]
  // The face merge is off on purpose: a flange's new skin can be coplanar with
  // an existing panel edge, and folding the two faces into one loses the seam
  // the recognizer needs to pair the next panel. The edge merge (always safe)
  // still runs, so the weld is clean.
  const result = booleanWithDiffMany(oc, scope, partShape, tools, 'fuse', {
    unifyFaces: false,
    precision: part.precision,
  })
  scope.track(result.shape)
  const transferred = transferBooleanNames(oc, scope, {
    partShape: result.shape,
    faceOrigin: result.faceOrigin,
    targetFaceNames: target.faceNames,
    targetFaceAncestry: target.faceAncestry,
    targetCapAncestry: target.capAncestry,
    targetFaceOwner: target.faceOwner,
    targetEdgeOwner: target.edgeOwner,
    toolFaceNames: names.faceNames ?? null,
    toolFaceAncestry: names.faceAncestry ?? null,
    toolCapAncestry: names.capAncestry ?? null,
    toolFaceOwner: names.faceOwner ?? null,
    toolEdgeOwner: names.edgeOwner ?? null,
    toolCreatedBy: featureId,
    toolUuidScope: null,
  })
  // Match the boolean leaf's history order: the modifier is on the body before
  // resplitPart copies the history onto any split sibling.
  part.modified_by.push(featureId)
  part.brep_diff = result.diff
  return resplitPart(oc, scope, table, store, part, result.shape, featureId, {
    faceNames: transferred.faceNames,
    edgeNames: transferred.edgeNames,
    faceAncestry: transferred.faceAncestry,
    edgeAncestry: transferred.edgeAncestry,
    capAncestry: transferred.capAncestry,
    faceOwner: transferred.faceOwner,
    edgeOwner: transferred.edgeOwner,
  }, null, part.precision)
}
