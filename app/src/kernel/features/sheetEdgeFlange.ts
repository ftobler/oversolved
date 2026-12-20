// The edge flange leaf: resolve the picked outline edges against the tracked
// sheet, build one bend zone and flange prism per edge, name them by
// construction, fuse every delta in one boolean, and return the seed patch the
// transaction applies before it recognizes the result. It never recognizes or
// writes `sheet` (K1, K4).

import type { DisposeScope } from '../occ/disposeScope'
import type { HandleTable } from '../occ/handleTable'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import type { Repository } from '../query'
import type { PartSolid } from '../types3d'
import { canonicalEdges } from '../occ/partNames'
import { edgeToGeom } from '../occ/primitives'
import { SubShapeMap } from '../occ/subshapeIdentity'
import { resolvePartRefKeys } from './shared/partResolution'
import { makeEdgeIndexCache, resolveEdgesWithIndex } from './filletChamfer'
import { requireTracked, sheetParams, fuseSheetDelta, applySeedPatch } from '../sheet/sheetFeature'
import type { SeedPatch, SheetFuseContext } from '../sheet/sheetFeature'
import {
  buildFlangePiece,
  nearestOutlineHint,
  flangeRefusal,
  type EdgeFlangeParams,
  type FlangeEdgeSpec,
} from '../sheet/edgeFlange'
import type { SheetLengthRef } from '@/types/cad'
import type { ProducedNames } from './partSplit'
import type { LeafResult } from '../sheet/sheetTransaction'
import { NeedsPickError } from '../errors'

type Dict = LeafResult

function requiredNumber(params: Dict, field: string): number {
  const value = params[field]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Edge flange: ${field.replace(/_/g, ' ')} must be a number`)
  }
  return value
}

function optionalNumber(params: Dict, field: string): number | undefined {
  const value = params[field]
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Edge flange: ${field.replace(/_/g, ' ')} must be a number`)
  }
  return value
}

function edgeQueries(params: Dict): string[] {
  const raw = params.edges
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string' || entry === '') {
      throw new Error('Edge flange: every edge pick must be a query string')
    }
    if (!out.includes(entry)) out.push(entry)
  }
  return out
}

function mergeNames(into: ProducedNames, from: ProducedNames): void {
  into.faceNames ??= new SubShapeMap<string>()
  for (const [face, uuid] of from.faceNames?.entries() ?? []) into.faceNames.set(face, uuid)
  Object.assign(into.faceAncestry ??= {}, from.faceAncestry)
  Object.assign(into.faceOwner ??= {}, from.faceOwner)
}

function roleWord(role: string): string {
  switch (role) {
    case 'tangent': return 'bend line'
    case 'thickness': return 'thickness edge'
    case 'hole_a':
    case 'hole_b': return 'hole edge'
    default: return `${role.replace(/_/g, ' ')} edge`
  }
}

export function solveSheetEdgeFlange(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  _featuresById: Record<string, Dict> = {},
): Dict {
  const params = (feature.sheet_edge_flange ?? {}) as Dict
  const featureId = String(feature.id ?? '')
  const queries = edgeQueries(params)
  if (queries.length === 0) throw new NeedsPickError('Edge flange: pick at least one outline edge of a panel')
  const firstKeys = resolvePartRefKeys(queries[0], globalRepo, partStore, 'Edge flange')
  const part = partStore[firstKeys[0]]
  if (part === undefined) throw new Error('Edge flange: the picked edge names no body')
  const sheet = requireTracked(part, 'Edge flange')
  if (part.shape === null) throw new Error('Edge flange: the body has no shape')
  const partShape = table.get<OccShape>(part.shape)
  const canonical = canonicalEdges(oc, scope, partShape)
  const indexFor = makeEdgeIndexCache(oc, scope, table)
  const picks: FlangeEdgeSpec[] = []
  const seen = new Set<string>()
  for (const query of queries) {
    const keys = resolvePartRefKeys(query, globalRepo, partStore, 'Edge flange')
    if (keys[0] !== part.id) {
      throw new Error('Edge flange: pick every edge on the same sheet body')
    }
    const resolved = resolveEdgesWithIndex(oc, scope, table, part, indexFor(part), [query], partStore)
    if (resolved.length === 0) {
      throw new Error('Edge flange: the picked edge no longer exists; pick it again')
    }
    for (const edge of resolved) {
      const index = canonical.findIndex((candidate) => (candidate as OccSubShape).IsSame(edge as OccSubShape))
      const uuid = index >= 0 ? part.edge_uuids?.[index] ?? null : null
      if (uuid === null) {
        throw new Error('Edge flange: this edge has no stable name; pick another')
      }
      if (seen.has(uuid)) continue
      const role = sheet.roles.edge_roles.find((row) => row.edge === uuid)
      if (role === undefined) throw new Error('Edge flange: pick an edge of the sheet body')
      if (role.role !== 'outline_a' && role.role !== 'outline_b') {
        const hint = nearestOutlineHint(oc, scope, sheet, edge, part.edge_uuids ?? [], partShape)
        throw flangeRefusal(
          `Edge flange: this is a ${roleWord(role.role)}; pick an outline edge of a panel`,
          hint,
        )
      }
      if (role.panel === null) throw new Error('Edge flange: the picked edge names no panel')
      if (edgeToGeom(oc, scope, edge).ed.kind !== 'line') {
        throw new Error('Edge flange: only a straight outline edge can take a flange')
      }
      seen.add(uuid)
      picks.push({ edge, edgeUuid: uuid, role: role.role, panel: role.panel, ordinal: picks.length + 1 })
    }
  }
  if (picks.length === 0) throw new NeedsPickError('Edge flange: pick at least one outline edge of a panel')

  const length = requiredNumber(params, 'length')
  if (!(length > 0)) throw new Error('Edge flange: length must be greater than 0')
  const angleDeg = optionalNumber(params, 'angle') ?? 90
  if (!(angleDeg > 0 && angleDeg < 180)) throw new Error('Edge flange: angle must be between 0 and 180 degrees')
  const lengthRef = (typeof params.length_ref === 'string' ? params.length_ref : 'outer') as SheetLengthRef
  if (lengthRef !== 'outer' && lengthRef !== 'inner' && lengthRef !== 'tangent') {
    throw new Error('Edge flange: length reference must be outer, inner or tangent')
  }
  const direction = (params.direction === 'down' ? 'down' : 'up')
  const startOffset = optionalNumber(params, 'start_offset') ?? 0
  const endOffset = optionalNumber(params, 'end_offset') ?? 0
  if (startOffset < 0) throw new Error('Edge flange: start offset must be 0 or more')
  if (endOffset < 0) throw new Error('Edge flange: end offset must be 0 or more')
  const shared = sheetParams(sheet, { radius: params.radius, k: params.k })
  const flangeParams: EdgeFlangeParams = {
    length,
    lengthRef,
    angleDeg,
    direction,
    radius: shared.radius,
    k: shared.k,
    thickness: shared.t,
    startOffset,
    endOffset,
  }
  const authoredK = optionalNumber(params, 'k')

  const shapes: OccShape[] = []
  const names: ProducedNames = {
    faceNames: new SubShapeMap<string>(),
    edgeNames: null,
    faceAncestry: {},
    edgeAncestry: null,
    faceOwner: {},
    edgeOwner: null,
  }
  const bendK: { bend_id: string; k: number }[] = []
  const edgeStarts: [number, number, number][] = []
  for (const pick of picks) {
    const piece = buildFlangePiece(oc, scope, partShape, sheet, featureId, pick, flangeParams)
    shapes.push(...piece.shapes)
    mergeNames(names, piece.names)
    edgeStarts.push(piece.startMarker)
    if (authoredK !== undefined) bendK.push({ bend_id: piece.bendId, k: authoredK })
  }

  const seedPatch: SeedPatch = bendK.length > 0 ? { bend_k: bendK } : {}
  // The patch is checked here too, so a feature that minted a colliding bend id
  // refuses before it fuses anything (the transaction checks it again against
  // the seed it actually recognizes with).
  applySeedPatch(sheet.seed, seedPatch, 'Edge flange')

  const ctx: SheetFuseContext = { oc, scope, table, store: partStore, featureId }
  const ids = fuseSheetDelta(ctx, part, shapes, names)
  return {
    status: 'ok',
    body_id: part.id,
    body_ids: ids,
    seedPatch,
    label: 'Edge flange',
    edge_starts: edgeStarts,
    // The form shows this as the deduced radius when its field is empty; with
    // an authored override it is the radius this build actually used.
    bend_radius: shared.radius,
  }
}
