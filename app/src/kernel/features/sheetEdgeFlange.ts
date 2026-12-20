// The edge flange leaf: resolve the picked outline edges (or sketch lines
// lying on them) against the tracked sheet, build one bend zone and flange
// prism per pick over its trimmed span, name them by construction, fuse every
// delta in one boolean, and return the seed patch the transaction applies
// before it recognizes the result. It never recognizes or writes `sheet`
// (K1, K4).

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
import type { SeedPatch, SheetFuseContext, TrackedSheet } from '../sheet/sheetFeature'
import { outlineStartEnd, type OutlinePanel } from '../sheet/flangeOutline'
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
import { TOL_SHEET_ANGULAR } from '../solverConstants'
import { parseSketchEntityRef } from './shared/partRef'
import { sketchToWorld2d, type PlaneLike } from './shared/planes'
import { entityDisplayName } from '@/utils/core/displayNames'

type Dict = LeafResult
type Vec3 = [number, number, number]

const vsub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const vdot = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const vlen = (a: readonly number[]): number => Math.hypot(a[0], a[1], a[2])
const vscale = (a: readonly number[], s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]
const vunit = (a: readonly number[]): Vec3 => {
  const l = vlen(a)
  if (!(l > 1e-12)) throw new Error('Edge flange: a direction collapsed to zero')
  return [a[0] / l, a[1] / l, a[2] / l]
}

function optionalNumber(params: Dict, field: string): number | undefined {
  const value = params[field]
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Edge flange: ${field.replace(/_/g, ' ')} must be a number`)
  }
  return value
}

function requiredNumber(params: Dict, field: string): number {
  const value = params[field]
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

/** Whole millimetres when exact, else up to four decimals, never an id. */
function mmText(value: number): string {
  const rounded = Number(value.toFixed(4))
  return Object.is(rounded, -0) ? '0' : String(rounded)
}

interface SketchPick {
  sketchId: string
  entityId: string
  // `<sketchId>/<entityId>`: the naming key and the repo element key.
  key: string
  recordKey: string
  vertex: boolean
}

/** The sketch-entity pick a stored query names, or null for a body edge query.
 *  Stored sketch picks are `@<sketchId>/<entityId>` (the revolve-axis form);
 *  hand-written documents may still carry the viewport `entity:`/`vertex:`
 *  wrapper. A `?` query is always a body edge query. */
function sketchPick(query: string, globalRepo: Repository, featuresById: Record<string, Dict>): SketchPick | null {
  const direct = parseSketchEntityRef(query)
  if (direct !== null) {
    return {
      sketchId: direct.sketchId,
      entityId: direct.eid,
      key: `${direct.sketchId}/${direct.eid}`,
      recordKey: `${direct.sketchId}/${direct.eid}`,
      vertex: query.startsWith('vertex:'),
    }
  }
  if (!query.startsWith('@')) return null
  const rest = query.slice(1)
  const slash = rest.indexOf('/')
  if (slash <= 0) return null
  const sketchId = rest.slice(0, slash)
  const tail = rest.slice(slash + 1)
  if (tail === '') return null
  const record = globalRepo.elements.get(rest) as Dict | undefined
  const recordIsSketch = record !== undefined && record.sketch_id === sketchId
  if (featuresById[sketchId]?.kind !== 'sketch' && !recordIsSketch) return null
  const slash2 = tail.indexOf('/')
  const entityId = slash2 >= 0 ? tail.slice(0, slash2) : tail
  return {
    sketchId,
    entityId,
    key: `${sketchId}/${entityId}`,
    recordKey: rest,
    vertex: slash2 >= 0,
  }
}

interface SketchLine {
  pick: SketchPick
  start: Vec3
  end: Vec3
  dir: Vec3
  label: string
}

function sketchLineLabel(
  pick: SketchPick,
  featuresById: Record<string, Dict>,
): string {
  const sketch = featuresById[pick.sketchId]
  return entityDisplayName(sketch as never, pick.entityId) ?? 'the sketch line'
}

/** Lift one sketch line pick to its world segment through the registered
 *  sketch plane, the same path the revolve axis takes. */
function resolveSketchLine(
  pick: SketchPick,
  globalRepo: Repository,
  featuresById: Record<string, Dict>,
): SketchLine {
  if (pick.vertex) throw new Error('Edge flange: a flange runs along a straight line')
  const record = globalRepo.elements.get(pick.recordKey) as Dict | undefined
  if (record === undefined) {
    throw new Error('Edge flange: the picked sketch line no longer exists; pick it again')
  }
  const params = record.external_params as number[] | undefined
  if (record.kind !== 'line' || !Array.isArray(params) || params.length < 4) {
    throw new Error('Edge flange: a flange runs along a straight line')
  }
  if (!params.slice(0, 4).every((v) => typeof v === 'number' && Number.isFinite(v))) {
    throw new Error('Edge flange: the sketch line has no usable coordinates')
  }
  const sketchId = typeof record.sketch_id === 'string' ? record.sketch_id : pick.sketchId
  const plane = globalRepo.elements.get('_pt_' + sketchId) as PlaneLike | undefined
  if (plane === undefined || !Array.isArray(plane.origin) || !Array.isArray(plane.x_axis)
    || !Array.isArray(plane.y_axis)) {
    throw new Error('Edge flange: the sketch line\'s sketch plane was not found; solve the sketch again')
  }
  const start = sketchToWorld2d([params[0], params[1]], plane) as Vec3
  const end = sketchToWorld2d([params[2], params[3]], plane) as Vec3
  const delta = vsub(end, start)
  if (!(vlen(delta) > 1e-9)) throw new Error('Edge flange: the sketch line has no length')
  return {
    pick,
    start,
    end,
    dir: vunit(delta),
    label: sketchLineLabel(pick, featuresById),
  }
}

interface OutlineCandidate {
  edge: OccShape
  edgeUuid: string
  role: 'outline_a' | 'outline_b'
  panel: number
  rawStart: Vec3
  rawEnd: Vec3
  rawDir: Vec3
  length: number
}

interface OutlineFrame {
  start: Vec3
  end: Vec3
  dir: Vec3
  length: number
}

/** Orient one outline edge along its panel loop, the same stable start rule
 *  the builder uses for trimming and lateral face naming. */
function outlineFrame(panel: OutlinePanel, rawStart: Vec3, rawEnd: Vec3): OutlineFrame | null {
  const oriented = outlineStartEnd(panel, rawStart, rawEnd)
  if (oriented === null) return null
  const delta = vsub(oriented.end, oriented.start)
  const len = vlen(delta)
  if (!(len > 1e-12)) return null
  return {
    start: oriented.start,
    end: oriented.end,
    dir: vscale(delta, 1 / len),
    length: len,
  }
}

function outlineCandidates(
  oc: OccModule,
  scope: DisposeScope,
  part: PartSolid,
  sheet: TrackedSheet,
  canonical: readonly OccShape[],
): OutlineCandidate[] {
  const byUuid = new Map<string, OccShape>()
  canonical.forEach((edge, index) => {
    const uuid = part.edge_uuids?.[index] ?? null
    if (uuid !== null) byUuid.set(uuid, edge)
  })
  const out: OutlineCandidate[] = []
  for (const row of sheet.roles.edge_roles) {
    if (row.role !== 'outline_a' && row.role !== 'outline_b') continue
    if (row.edge === null || row.panel === null) continue
    const edge = byUuid.get(row.edge)
    if (edge === undefined) continue
    const panel = sheet.model.panels[row.panel]
    if (panel === undefined) continue
    let geom: ReturnType<typeof edgeToGeom>['ed']
    try {
      geom = edgeToGeom(oc, scope, edge).ed
    } catch {
      continue
    }
    if (geom.kind !== 'line') continue
    const rawStart: Vec3 = [geom.start[0], geom.start[1], geom.start[2]]
    const rawEnd: Vec3 = [geom.end[0], geom.end[1], geom.end[2]]
    const rawDelta = vsub(rawEnd, rawStart)
    const length = vlen(rawDelta)
    if (!(length > 1e-12)) continue
    out.push({
      edge,
      edgeUuid: row.edge,
      role: row.role,
      panel: row.panel,
      rawStart,
      rawEnd,
      rawDir: vunit(rawDelta),
      length,
    })
  }
  return out
}

function perpendicularDistance(p: Vec3, origin: Vec3, dir: Vec3): number {
  const rel = vsub(p, origin)
  return vlen(vsub(rel, vscale(dir, vdot(rel, dir))))
}

interface PlannedPick {
  spec: FlangeEdgeSpec
  label: string
}

export function solveSheetEdgeFlange(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  featuresById: Record<string, Dict> = {},
): Dict {
  const params = (feature.sheet_edge_flange ?? {}) as Dict
  const featureId = String(feature.id ?? '')
  const queries = edgeQueries(params)
  if (queries.length === 0) throw new NeedsPickError('Edge flange: pick at least one outline edge of a panel')

  const tagged = queries.map((query) => ({
    query,
    sketch: sketchPick(query, globalRepo, featuresById),
  }))
  const edgeQueriesOnly = tagged.filter((entry) => entry.sketch === null).map((entry) => entry.query)

  let part: PartSolid | undefined
  if (edgeQueriesOnly.length > 0) {
    const firstKeys = resolvePartRefKeys(edgeQueriesOnly[0], globalRepo, partStore, 'Edge flange')
    part = partStore[firstKeys[0]]
    if (part === undefined) throw new Error('Edge flange: the picked edge names no body')
    for (const query of edgeQueriesOnly.slice(1)) {
      const keys = resolvePartRefKeys(query, globalRepo, partStore, 'Edge flange')
      if (keys[0] !== part.id) {
        throw new Error('Edge flange: pick every edge on the same sheet body')
      }
    }
  } else {
    // A sketch line names no body. With one tracked sheet it is unambiguous;
    // with several, an outline edge pick must name the sheet.
    const tracked = Object.values(partStore)
      .filter((candidate) => candidate.sheet?.status === 'tracked' && candidate.shape !== null)
    if (tracked.length === 1) {
      part = tracked[0]
    } else if (tracked.length === 0) {
      part = Object.values(partStore).find((candidate) => candidate.shape !== null)
      if (part === undefined) throw new Error('Edge flange: the picked edge names no body')
    } else {
      throw new Error('Edge flange: several sheet bodies are tracked; pick an outline edge to name the sheet')
    }
  }

  const sheet = requireTracked(part, 'Edge flange')
  if (part.shape === null) throw new Error('Edge flange: the body has no shape')
  const partShape = table.get<OccShape>(part.shape)
  const canonical = canonicalEdges(oc, scope, partShape)
  const indexFor = makeEdgeIndexCache(oc, scope, table)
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

  const tolerance = sheet.model.tolerance
  const candidates = outlineCandidates(oc, scope, part, sheet, canonical)
  const planned: PlannedPick[] = []
  const seenEdges = new Set<string>()
  const seenSketchKeys = new Set<string>()

  for (const { query, sketch: sketchRef } of tagged) {
    if (sketchRef !== null) {
      const line = resolveSketchLine(sketchRef, globalRepo, featuresById)
      const matches = candidates.filter((candidate) => {
        if (Math.abs(Math.abs(vdot(line.dir, candidate.rawDir)) - 1) > TOL_SHEET_ANGULAR) return false
        return perpendicularDistance(line.start, candidate.rawStart, candidate.rawDir) <= tolerance
          && perpendicularDistance(line.end, candidate.rawStart, candidate.rawDir) <= tolerance
      })
      if (matches.length === 0) {
        throw new Error(
          'Edge flange: the sketch line does not lie on an outline edge of the sheet; ' +
          'draw it on the edge (project the edge and make the line collinear); to bend along this line use Bend',
        )
      }
      let chosen: { candidate: OutlineCandidate; lo: number; hi: number } | null = null
      let overshoot: { candidate: OutlineCandidate; amount: number } | null = null
      for (const candidate of matches) {
        const panel = sheet.model.panels[candidate.panel]
        if (panel === undefined) continue
        const frame = outlineFrame(panel, candidate.rawStart, candidate.rawEnd)
        if (frame === null) continue
        const lo = Math.min(
          vdot(vsub(line.start, frame.start), frame.dir),
          vdot(vsub(line.end, frame.start), frame.dir),
        )
        const hi = Math.max(
          vdot(vsub(line.start, frame.start), frame.dir),
          vdot(vsub(line.end, frame.start), frame.dir),
        )
        if (lo >= -tolerance && hi <= frame.length + tolerance) {
          chosen = { candidate, lo: Math.max(0, lo), hi: Math.min(frame.length, hi) }
          break
        }
        const amount = Math.max(-lo, hi - frame.length)
        if (overshoot === null || amount < overshoot.amount) {
          overshoot = { candidate, amount }
        }
      }
      if (chosen === null) {
        const amount = Math.max(0, overshoot?.amount ?? 0)
        throw new Error(
          `Edge flange: the sketch line runs ${mmText(amount)} mm past the end of its edge`,
        )
      }
      if (seenSketchKeys.has(sketchRef.key)) continue
      seenSketchKeys.add(sketchRef.key)
      planned.push({
        spec: {
          edge: chosen.candidate.edge,
          edgeUuid: chosen.candidate.edgeUuid,
          key: sketchRef.key,
          role: chosen.candidate.role,
          panel: chosen.candidate.panel,
          ordinal: planned.length + 1,
          span: [chosen.lo, chosen.hi],
          label: line.label,
        },
        label: line.label,
      })
      continue
    }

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
      if (seenEdges.has(uuid)) continue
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
      const geom = edgeToGeom(oc, scope, edge).ed
      if (geom.kind !== 'line') {
        throw new Error('Edge flange: only a straight outline edge can take a flange')
      }
      const panel = sheet.model.panels[role.panel]
      if (panel === undefined) throw new Error('Edge flange: the picked edge names no panel')
      const frame = outlineFrame(panel, [geom.start[0], geom.start[1], geom.start[2]], [geom.end[0], geom.end[1], geom.end[2]])
      if (frame === null) throw new Error('Edge flange: the picked edge is not on its panel outline')
      seenEdges.add(uuid)
      planned.push({
        spec: {
          edge,
          edgeUuid: uuid,
          key: uuid,
          role: role.role,
          panel: role.panel,
          ordinal: planned.length + 1,
          span: [0, frame.length],
        },
        label: 'the picked edge',
      })
    }
  }
  if (planned.length === 0) throw new NeedsPickError('Edge flange: pick at least one outline edge of a panel')

  for (let i = 0; i < planned.length; i++) {
    for (let j = i + 1; j < planned.length; j++) {
      const a = planned[i]
      const b = planned[j]
      if (a.spec.edgeUuid !== b.spec.edgeUuid) continue
      if (a.spec.key === b.spec.key) continue
      const aSpan = a.spec.span!
      const bSpan = b.spec.span!
      const overlap = Math.min(aSpan[1] - endOffset, bSpan[1] - endOffset)
        - Math.max(aSpan[0] + startOffset, bSpan[0] + startOffset)
      if (overlap > tolerance) {
        throw new Error(`Edge flange: ${a.label} and ${b.label} overlap on the same edge`)
      }
    }
  }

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
  for (const pick of planned) {
    const piece = buildFlangePiece(oc, scope, partShape, sheet, featureId, pick.spec, flangeParams)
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
