// The start leaf (spine, "`sheet_metal_start`"): resolve the fixed face, read
// the authored seed and hand it to the transaction, which recognizes the body.
// The leaf never recognizes and never writes `sheet` (K4); the fixed face by
// UUID is the whole of its intent.
//
// A rip list is the one exception to "the leaf makes no geometry": a closed
// bend loop cannot unfold, so this leaf cuts the gaps and reliefs before the
// transaction recognizes the result with the seed it returns.

import type { DisposeScope } from '../occ/disposeScope'
import type { HandleTable } from '../occ/handleTable'
import type { OccModule } from '../occ/occTypes'
import type { Repository } from '../query'
import type { PartSolid } from '../types3d'
import { resolveSheetFixedFace } from '../sheet/flatReply'
import { cutRips, measuredThickness, type RipField } from '../sheet/ripCut'
import { DEFAULT_K_FACTOR } from '../sheet/defaultKFactor'
import type { RipSeed, SheetSeed } from '../sheet/sheetTypes'
import { resplitPart } from './partSplit'
import { NeedsPickError } from '../errors'

type Dict = Record<string, unknown>

function numberField(params: Dict, key: string): number | null {
  const value = params[key]
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${key.replace(/_/g, ' ')} must be a number`)
  }
  return value
}

/** The fixed face's body label for "already a sheet since <label>", falling
 *  back to the feature name when the start row has none. */
function startLabel(featuresById: Record<string, Dict>, startId: string): string {
  const start = featuresById[startId]
  const label = typeof start?.label === 'string' ? start.label.trim() : ''
  return label !== '' ? label : 'Convert to sheet metal'
}

function ripField(params: Dict): RipField | null {
  const rips = params.rips
  if (typeof rips !== 'object' || rips === null || Array.isArray(rips)) return null
  const bag = rips as Dict
  const rawTargets = bag.targets
  if (rawTargets !== undefined && rawTargets !== null && !Array.isArray(rawTargets)) {
    throw new Error('rip targets must be a list of edge or bend face picks')
  }
  const targets = Array.isArray(rawTargets)
    ? rawTargets.filter((target): target is string => typeof target === 'string' && target !== '')
    : []
  if (targets.length === 0) return null
  const rawGap = bag.gap
  if (rawGap !== undefined && rawGap !== null && rawGap !== ''
    && (typeof rawGap !== 'number' || !Number.isFinite(rawGap))) {
    throw new Error('rip gap must be a number')
  }
  const gap = typeof rawGap === 'number' ? rawGap : 0.2
  const relief = bag.relief === 'square' ? 'square' : 'round'
  return { targets, gap, relief }
}

export function solveSheetMetalStart(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Record<string, unknown>,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  featuresById: Record<string, Dict> = {},
): Record<string, unknown> {
  const params = (feature.sheet_metal_start ?? {}) as Dict
  const fixedFace = params.fixed_face
  if (typeof fixedFace !== 'string' || fixedFace === '') {
    throw new NeedsPickError('pick the fixed face to convert')
  }
  const found = resolveSheetFixedFace(oc, scope, table, partStore, fixedFace, globalRepo)
  if (found === null) throw new Error('the fixed face no longer exists')
  if (found.faceUuid === null) {
    throw new Error('this face has no stable name; pick another')
  }
  const existing = found.part.sheet
  if (existing !== undefined) {
    throw new Error(`already a sheet since ${startLabel(featuresById, existing.start)}`)
  }
  const rips = ripField(params)
  const thickness = numberField(params, 'thickness')
  if (thickness !== null && thickness <= 0) throw new Error('thickness must be greater than 0')
  const defaultRadius = numberField(params, 'default_radius')
  if (defaultRadius !== null && defaultRadius <= 0) {
    throw new Error('default bend radius must be greater than 0')
  }
  const k = numberField(params, 'k_factor') ?? DEFAULT_K_FACTOR
  if (k < 0 || k > 1) throw new Error('K-factor must be between 0 and 1')
  const initialSeed: SheetSeed = {
    fixed_face: found.faceUuid,
    k,
    thickness,
    default_radius: defaultRadius,
    // The rip cuts below replace this with the wall faces they leave behind; an
    // empty list is the seed every recognition after the cut expects.
    rips: [],
    previous: { panels: [], bends: [] },
  }

  if (rips !== null) {
    // The tools are sized from the measured sheet, not the entered field: a
    // disagreement is the recognizer's ThicknessMismatch to report.
    const measured = measuredThickness(oc, scope, found.shape, found.face)
    const cut = cutRips(
      oc, scope, table, found.part, found.shape,
      found.faceUuid, feature.id as string, rips, measured, globalRepo,
    )
    if (cut.shape === null) throw new Error('the rip targets cut nothing')
    const ids = resplitPart(
      oc, scope, table, partStore, found.part, cut.shape, feature.id as string, cut.produced,
    )
    if (ids.length !== 1) {
      throw new Error(`the rip cut split the sheet into ${ids.length} bodies`)
    }
    const present = new Set(found.part.face_uuids ?? [])
    const ripFaces: { wall: string[]; relief: string[] }[] = []
    initialSeed.rips = cut.targets
      .map((target): RipSeed => {
        const walls = target.wallUuids.filter((uuid) => present.has(uuid))
        const reliefs = target.reliefUuids.filter((uuid) => present.has(uuid))
        ripFaces.push({ wall: walls, relief: reliefs })
        // A wall that did not survive leaves the relief as the rip's only
        // surviving name; the recognizer still reports the entry.
        const faces = walls.length > 0 ? walls : reliefs
        return { wall_faces: faces, gap: rips.gap, relief: target.corner }
      })
      .filter((rip) => rip.wall_faces.length > 0)
    return {
      status: 'ok',
      body_id: found.partId,
      body_ids: [found.partId],
      initialSeed,
      // The named cut faces, for a later flat view or DXF to mark a rip without
      // re-deriving its construction paths.
      rip_faces: ripFaces,
    }
  }

  return {
    status: 'ok',
    body_id: found.partId,
    body_ids: [found.partId],
    initialSeed,
  }
}
