/**
 * The on-request flatten reply (spine, "MCP surface"): one body, a fixed face
 * query, an optional K and thickness. Every element in the reply is a query
 * string, so a caller can feed it back to `select`; the refusal text carries no
 * UUID.
 *
 * This is the one reply contract every later phase reuses.
 */

import type { DisposeScope } from '../occ/disposeScope'
import type { HandleTable } from '../occ/handleTable'
import type { OccModule, OccShape } from '../occ/occTypes'
import type { PartResult } from '../../types/cad'
import { canonicalFaces } from '../occ/partNames'
import { buildFaceIndex, resolveFacesByQuery } from '../features/shared/faceResolution'
import type { Repository } from '../query'
import type { PartSolid } from '../types3d'
import { flatSeed, recognizeBody } from './recognizeBody'
import { DEFAULT_K_FACTOR } from './defaultKFactor'
import { noteText, refusalText, type SheetLabels } from './sheetMessages'
import type {
  BendTableRow,
  FlatCurve,
  FlatPattern,
  NoteCode,
  RefusalCode,
  SheetRecognition,
  SheetRecognitionRefusal,
  Vec2,
  Vec3,
} from './sheetTypes'

export interface FlatArgs {
  face: string
  k?: number
  thickness?: number
  outline?: boolean
  // Select one body of a multi-part document; absent keeps the whole body set.
  partId?: string
}

export interface FlatBendRow {
  bend: string
  angle_deg: number
  inner_radius: number
  direction: 'up' | 'down'
  k: number
  ba: number
  bend_deduction: number | null
  outer_setback: number | null
}

export interface FlatFormRow {
  form: string
  centre: Vec2
  faces: (string | null)[]
}

export interface FlatCurveReply {
  kind: 'line' | 'arc' | 'spline'
  source: string | null
  a?: Vec2
  b?: Vec2
  centre?: Vec2
  radius?: number
  start_angle?: number
  end_angle?: number
  ccw?: boolean
  poles?: Vec2[]
  knots?: number[]
}

export interface FlatReplyOk {
  ok: true
  thickness: number
  k: number
  area: number
  bbox: [Vec2, Vec2]
  min_web: number
  panels: string[]
  bend_table: FlatBendRow[]
  forms: FlatFormRow[]
  notes: string[]
  roles: {
    face_roles: { face: string | null; role: string; panel: number | null; bend: number | null }[]
    edge_roles: { edge: string | null; role: string; panel: number | null; bend: number | null }[]
  }
  outline?: FlatCurveReply[]
  holes?: FlatCurveReply[][]
  bend_lines?: { bend: string; kind: string; a: Vec2; b: Vec2 }[]
}

export interface FlatReplyRefusal {
  ok: false
  refusal: { text: string; faces: string[]; edges: string[]; measured: number | null; expected: number | null }
}

export type FlatReply = FlatReplyOk | FlatReplyRefusal

interface Found {
  partId: string
  part: PartSolid
  shape: OccShape
  // The resolved face itself, for a caller that needs its geometry (the rip
  // cut measures the sheet from it).
  face: OccShape
  // Null when the resolved face carries no construction UUID; a caller that
  // needs an identity (the start) refuses by name, the on-request flatten reads
  // it through `flatSeed`.
  faceUuid: string | null
}

/** Find the body and face a query names. Exported because the start leaf
 *  resolves its fixed face the same way the on-request flatten does. */
export function resolveSheetFixedFace(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  parts: Record<string, PartSolid>,
  query: string,
  globalRepo: Repository | null,
): Found | null {
  for (const [partId, part] of Object.entries(parts)) {
    if (part.shape == null) continue
    const shape = table.get<OccShape>(part.shape)
    const index = buildFaceIndex(oc, scope, table, part, globalRepo)
    const resolved = resolveFacesByQuery(oc, scope, table, part, index, [query])
    const face = resolved.get(query) ?? null
    if (face === null) continue
    const faces = canonicalFaces(oc, scope, shape)
    const at = faces.findIndex((f) => f.IsSame(face))
    const uuid = at >= 0 ? part.face_uuids?.[at] ?? null : null
    return { partId, part, shape, face, faceUuid: uuid }
  }
  return null
}

function curveReply(c: FlatCurve, sourceQuery: (uuid: string) => string): FlatCurveReply {
  const source = c.source_edge === null ? null : sourceQuery(c.source_edge)
  if (c.kind === 'line') return { kind: 'line', source, a: c.a, b: c.b }
  if (c.kind === 'arc') {
    return {
      kind: 'arc',
      source,
      centre: c.centre,
      radius: c.radius,
      start_angle: c.start_angle,
      end_angle: c.end_angle,
      ccw: c.ccw,
    }
  }
  return { kind: 'spline', source, poles: c.poles, knots: c.knots }
}

function bendRow(row: BendTableRow, bendQuery: string): FlatBendRow {
  return {
    bend: bendQuery,
    angle_deg: row.angle_deg,
    inner_radius: row.inner_radius,
    direction: row.direction,
    k: row.k,
    ba: row.ba,
    bend_deduction: row.bend_deduction,
    outer_setback: row.outer_setback,
  }
}

/** The reply's element queries. A recognition index is canonical, while the
 *  render result's `face_queries`/`edge_queries` are in the tessellation and
 *  edge-sort order; the render results carry their own UUID lists, so this maps
 *  a UUID to the query a click would store instead of pairing two orders. */
function renderQueries(
  partId: string,
  partResult: PartResult | undefined,
  canonicalFaceUuids: (string | null)[],
  canonicalEdgeUuids: (string | null)[],
) {
  const faceQueries = partResult?.mesh?.face_queries ?? []
  const edgeQueries = partResult?.edge_queries ?? []
  const faceIndex = new Map<string, number>()
  partResult?.mesh?.face_uuids?.forEach((uuid, index) => {
    if (uuid !== null) faceIndex.set(uuid, index)
  })
  const edgeIndex = new Map<string, number>()
  partResult?.edge_uuids?.forEach((uuid, index) => {
    if (uuid !== null) edgeIndex.set(uuid, index)
  })
  const face = (index: number): string => faceQueries[index] || `@${partId}/face/${index}`
  const edge = (index: number): string => edgeQueries[index] || `@${partId}/edge/${index}`
  const faceFor = (uuid: string | null): string => {
    if (uuid === null) return ''
    const at = faceIndex.get(uuid)
    return at === undefined ? `@${partId}/face/${uuid}` : face(at)
  }
  const edgeFor = (uuid: string | null): string => {
    if (uuid === null) return ''
    const at = edgeIndex.get(uuid)
    return at === undefined ? `@${partId}/edge/${uuid}` : edge(at)
  }
  // A canonical index is what a recognizer refusal and a role row carry.
  const faceAt = (index: number): string => faceFor(canonicalFaceUuids[index] ?? null) || face(index)
  const edgeAt = (index: number): string => edgeFor(canonicalEdgeUuids[index] ?? null) || edge(index)
  const labels: SheetLabels = {
    // A message names an element; it falls back to the ordinal rather than an
    // unresolvable UUID when the render result predates the UUID lists.
    face: (index) => {
      const uuid = canonicalFaceUuids[index] ?? null
      const at = uuid === null ? undefined : faceIndex.get(uuid)
      return at === undefined ? `face ${index}` : face(at)
    },
    edge: (index) => {
      const uuid = canonicalEdgeUuids[index] ?? null
      const at = uuid === null ? undefined : edgeIndex.get(uuid)
      return at === undefined ? `edge ${index}` : edge(at)
    },
  }
  return { faceFor, edgeFor, faceAt, edgeAt, labels }
}

/** Turn an Ok recognition into the reply contract. */
export function flatReply(
  recognition: SheetRecognition,
  partId: string,
  partResult: PartResult | undefined,
  outline: boolean,
): FlatReplyOk {
  const q = renderQueries(partId, partResult, recognition.face_uuids, recognition.edge_uuids)
  const sourceQuery = (uuid: string): string => q.edgeFor(uuid)
  const model = recognition.model
  const panels = model.panels.map((p) => {
    const first = p.a_faces.find((u): u is string => u !== null)
    return first === undefined ? '' : q.faceFor(first)
  })
  const faceOfBend = (bend: number): string => {
    const inner = model.bends[bend]?.inner_faces[0] ?? null
    return q.faceFor(inner)
  }
  const bendRows = recognition.flat.bend_table.map((row) => bendRow(row, faceOfBend(row.bend)))
  const forms = model.forms.map((f, i) => ({
    form: `form ${i + 1}`,
    centre: f.centre,
    faces: f.faces.map((uuid) => (uuid === null ? null : q.faceFor(uuid))),
  }))
  const notes = recognition.notes.map((n) => noteText(n, q.labels))
  const reply: FlatReplyOk = {
    ok: true,
    thickness: model.thickness,
    k: model.k_factor,
    area: recognition.flat.area,
    bbox: recognition.flat.bbox,
    min_web: recognition.flat.min_web,
    panels,
    bend_table: bendRows,
    forms,
    notes,
    roles: {
      face_roles: recognition.roles.face_roles.map((r) => ({
        face: r.face === null ? null : q.faceFor(r.face), role: r.role, panel: r.panel, bend: r.bend,
      })),
      edge_roles: recognition.roles.edge_roles.map((r) => ({
        edge: r.edge === null ? null : q.edgeFor(r.edge), role: r.role, panel: r.panel, bend: r.bend,
      })),
    },
  }
  if (outline) {
    reply.outline = recognition.flat.outer.map((c) => curveReply(c, sourceQuery))
    reply.holes = recognition.flat.holes.map((lp) => lp.map((c) => curveReply(c, sourceQuery)))
    reply.bend_lines = recognition.flat.bend_lines.map((line) => ({
      bend: faceOfBend(line.bend),
      kind: line.kind,
      a: line.a,
      b: line.b,
    }))
  }
  return reply
}

/** The refusal half, with the K6 text and the element queries. */
export function flatRefusal(
  refusal: SheetRecognitionRefusal,
  partId: string,
  partResult: PartResult | undefined,
): FlatReplyRefusal {
  const q = renderQueries(
    partId, partResult, refusal.face_uuids ?? [], refusal.edge_uuids ?? [],
  )
  const text = refusalText(refusal.refusal, q.labels)
  return {
    ok: false,
    refusal: {
      text,
      faces: refusal.refusal.faces.map(q.faceAt),
      edges: refusal.refusal.edges.map(q.edgeAt),
      measured: refusal.refusal.measured,
      expected: refusal.refusal.expected,
    },
  }
}

/** Recognize one body from a face query. `null` when no body carries the face. */
export function flattenPart(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  parts: Record<string, PartSolid>,
  partResults: Record<string, PartResult> | null,
  args: FlatArgs,
  globalRepo: Repository | null,
): FlatReply | null {
  let selectedParts = parts
  let selectedResults = partResults
  if (args.partId !== undefined) {
    const chosen = parts[args.partId]
    if (chosen === undefined) throw new Error('The chosen part is no longer in this part document.')
    selectedParts = { [args.partId]: chosen }
    selectedResults = partResults === null ? null : { [args.partId]: partResults[args.partId] }
  }
  parts = selectedParts
  partResults = selectedResults
  // A scoped tracked part with no face query flattens straight from its own
  // recognized sheet state, which is what keeps the selected part independent
  // of a sibling in the same document.
  if (args.partId !== undefined && args.face === '') {
    const chosen = parts[args.partId]
    if (chosen?.sheet !== undefined) {
      const tracked = chosen.sheet
      return flatReply(
        {
          ok: true,
          model: tracked.model,
          flat: tracked.flat,
          notes: tracked.notes,
          roles: tracked.roles,
          face_uuids: tracked.face_uuids,
          edge_uuids: tracked.edge_uuids,
        },
        args.partId,
        partResults?.[args.partId],
        args.outline === true,
      )
    }
  }
  const found = resolveSheetFixedFace(oc, scope, table, parts, args.face, globalRepo)
  if (found === null || found.faceUuid === null) {
    const refusal = {
      code: 'fixed_face_not_found' as const,
      faces: [] as number[],
      edges: [] as number[],
      measured: null,
      expected: null,
      hints: [] as Vec3[],
    }
    return {
      ok: false,
      refusal: {
        text: refusalText(refusal),
        faces: [],
        edges: [],
        measured: null,
        expected: null,
      },
    }
  }
  const seed = flatSeed(found.faceUuid, args.k ?? DEFAULT_K_FACTOR, args.thickness)
  // A tracked body already holds the model Convert derived (its own K, rips and
  // per-bend overrides); re-recognizing with a default seed would answer a
  // different flat. The one reply contract is unchanged.
  const tracked = found.part.sheet
  if (tracked !== undefined) {
    return flatReply(
      {
        ok: true,
        model: tracked.model,
        flat: tracked.flat,
        notes: tracked.notes,
        roles: tracked.roles,
        face_uuids: tracked.face_uuids,
        edge_uuids: tracked.edge_uuids,
      },
      found.partId,
      partResults?.[found.partId],
      args.outline === true,
    )
  }
  const result = recognizeBody(oc, scope, { solid: found.part, shape: found.shape }, seed)
  const partResult = partResults?.[found.partId]
  if (result.ok) return flatReply(result, found.partId, partResult, args.outline === true)
  return flatRefusal(result, found.partId, partResult)
}

/** The flat's role tables as UUID-keyed maps, for `select` in phase 2. */
export function roleMaps(recognition: SheetRecognition): {
  face: Map<string, { role: string; panel: number | null; bend: number | null }>
  edge: Map<string, { role: string; panel: number | null; bend: number | null }>
} {
  const face = new Map<string, { role: string; panel: number | null; bend: number | null }>()
  for (const row of recognition.roles.face_roles) {
    if (row.face !== null) face.set(row.face, { role: row.role, panel: row.panel, bend: row.bend })
  }
  const edge = new Map<string, { role: string; panel: number | null; bend: number | null }>()
  for (const row of recognition.roles.edge_roles) {
    if (row.edge !== null) edge.set(row.edge, { role: row.role, panel: row.panel, bend: row.bend })
  }
  return { face, edge }
}

export type { NoteCode, RefusalCode, FlatPattern }
