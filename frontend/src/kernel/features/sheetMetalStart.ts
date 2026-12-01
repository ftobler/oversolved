// The start leaf (spine, "`sheet_metal_start`"): resolve the fixed face, read
// the authored seed and hand it to the transaction, which recognizes the body.
// The leaf never recognizes and never writes `sheet` (K4); the fixed face by
// UUID is the whole of its intent.
//
// Phase 4 adds the rip cut before the return; nothing else here changes.

import type { DisposeScope } from '../occ/disposeScope'
import type { HandleTable } from '../occ/handleTable'
import type { OccModule } from '../occ/occTypes'
import type { Repository } from '../query'
import type { PartSolid } from '../types3d'
import { resolveSheetFixedFace } from '../sheet/flatReply'
import type { SheetSeed } from '../sheet/sheetTypes'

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

export function solveSheetMetalStart(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Record<string, unknown>,
  _globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  featuresById: Record<string, Dict> = {},
): Record<string, unknown> {
  const params = (feature.sheet_metal_start ?? {}) as Dict
  const fixedFace = params.fixed_face
  if (typeof fixedFace !== 'string' || fixedFace === '') {
    throw new Error('pick the fixed face to convert')
  }
  const found = resolveSheetFixedFace(oc, scope, table, partStore, fixedFace)
  if (found === null) throw new Error('the fixed face no longer exists')
  if (found.faceUuid === null) {
    throw new Error('this face has no stable name; pick another')
  }
  const existing = found.part.sheet
  if (existing !== undefined) {
    throw new Error(`already a sheet since ${startLabel(featuresById, existing.start)}`)
  }
  const rips = params.rips
  const ripTargets = typeof rips === 'object' && rips !== null && !Array.isArray(rips)
    ? (rips as Dict).targets
    : undefined
  if (Array.isArray(ripTargets) && ripTargets.length > 0) {
    throw new Error('rips arrive in a later version')
  }
  const thickness = numberField(params, 'thickness')
  if (thickness !== null && thickness <= 0) throw new Error('thickness must be greater than 0')
  const defaultRadius = numberField(params, 'default_radius')
  if (defaultRadius !== null && defaultRadius <= 0) {
    throw new Error('default bend radius must be greater than 0')
  }
  const k = numberField(params, 'k_factor') ?? 0.44
  if (k < 0 || k > 1) throw new Error('K-factor must be between 0 and 1')
  const initialSeed: SheetSeed = {
    fixed_face: found.faceUuid,
    k,
    thickness,
    default_radius: defaultRadius,
    // Rips are refused above until phase 4; an empty list keeps the wire seed
    // complete for every later recognition.
    rips: [],
    bend_k: [],
    previous: { panels: [], bends: [] },
  }
  return {
    status: 'ok',
    body_id: found.partId,
    body_ids: [found.partId],
    initialSeed,
  }
}
