/**
 * One part in, one UUID-keyed result out: extract the facts, run the one
 * recognizer (K1), decode and map every canonical index back to a face or edge
 * UUID. The TS model carries UUIDs so it survives the part; indices are only
 * ever an in-call detail.
 */

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape } from '../occ/occTypes'
import type { PartSolid } from '../types3d'
import { extractSheetFacts, SheetFactsRefusal, type SheetNames } from './sheetFacts'
import { recognizeSheet } from './sheetCore'
import { DEFAULT_K_FACTOR } from './defaultKFactor'
import type {
  FlatCurve,
  FlatLoop,
  SheetFacts,
  SheetRecognition,
  SheetRecognitionRefusal,
  SheetSeed,
  SheetWireReply,
  WireFlatCurve,
  WireFlatLoop,
} from './sheetTypes'

/** A part plus the shape the caller holds live in its table. */
export interface SheetBody {
  solid: Pick<PartSolid, 'face_uuids' | 'edge_uuids' | 'face_ancestry' | 'imported'>
  shape: OccShape
}

export type SheetBodyResult = SheetRecognition | SheetRecognitionRefusal

/** Build the seed for an untracked body: a fixed face, the K value and an
 *  optional entered thickness. */
export function flatSeed(fixedFace: string, k = DEFAULT_K_FACTOR, thickness?: number): SheetSeed {
  return {
    fixed_face: fixedFace,
    k,
    thickness: thickness ?? null,
    default_radius: null,
    rips: [],
    previous: { panels: [], bends: [] },
  }
}

/** Extract the body's facts, without recognizing: what the fixture harvester
 *  writes and the tests compare. */
export function sheetFactsOf(oc: OccModule, scope: DisposeScope, body: SheetBody, seed: SheetSeed): SheetFacts {
  const names: SheetNames = {
    face_uuids: body.solid.face_uuids ?? [],
    edge_uuids: body.solid.edge_uuids ?? [],
    face_ancestry: body.solid.face_ancestry ?? {},
  }
  return extractSheetFacts(oc, scope, body.shape, names, body.solid.imported === true, seed)
}

function uuidOf(list: (string | null)[], index: number): string | null {
  return list[index] ?? null
}

/** Recognize one part end to end. */
export function recognizeBody(
  oc: OccModule,
  scope: DisposeScope,
  body: SheetBody,
  seed: SheetSeed,
): SheetBodyResult {
  try {
    const facts = sheetFactsOf(oc, scope, body, seed)
    return mapReply(recognizeSheet(facts), facts.uuids, facts.edge_uuids)
  } catch (e) {
    if (e instanceof SheetFactsRefusal) {
      return {
        ok: false,
        refusal: {
          code: e.code,
          faces: [e.face],
          edges: [],
          measured: null,
          expected: null,
          hints: [],
        },
        // The index in the refusal is canonical; carry the matching lists so
        // the MCP can turn it into a query string.
        face_uuids: body.solid.face_uuids ?? [],
        edge_uuids: body.solid.edge_uuids ?? [],
      }
    }
    throw e
  }
}

export function mapReply(
  reply: SheetWireReply,
  faceUuids: (string | null)[],
  edgeUuids: (string | null)[],
): SheetBodyResult {
  if (!reply.ok) {
    return { ok: false, refusal: reply.refusal, face_uuids: faceUuids, edge_uuids: edgeUuids }
  }
  const map = (i: number): string | null => uuidOf(faceUuids, i)
  const edge = (i: number | null): string | null => (i === null ? null : uuidOf(edgeUuids, i))
  const mapCurve = (c: WireFlatCurve): FlatCurve => {
    if (c.kind === 'line') return { ...c, source_edge: edge(c.source_edge) }
    if (c.kind === 'arc') return { ...c, source_edge: edge(c.source_edge) }
    return { ...c, source_edge: edge(c.source_edge) }
  }
  const mapLoop = (loop: WireFlatLoop): FlatLoop => loop.map(mapCurve)
  return {
    ok: true,
    model: {
      ...reply.model,
      panels: reply.model.panels.map((p) => ({
        ...p,
        a_faces: p.a_faces.map(map),
        b_faces: p.b_faces.map(map),
        loops: p.loops.map(mapLoop),
      })),
      bends: reply.model.bends.map((b) => ({
        ...b,
        inner_faces: b.inner_faces.map(map),
        outer_faces: b.outer_faces.map(map),
      })),
      rips: reply.model.rips.map((rip) => ({
        ...rip,
        wall_faces: rip.wall_faces.map(map),
        edges: rip.edges.map((edge) => uuidOf(edgeUuids, edge)),
      })),
      forms: reply.model.forms.map((f) => ({ ...f, faces: f.faces.map(map), footprint: mapLoop(f.footprint) })),
    },
    flat: {
      ...reply.flat,
      outer: mapLoop(reply.flat.outer),
      holes: reply.flat.holes.map(mapLoop),
      forms: reply.flat.forms.map((f) => ({ ...f, footprint: mapLoop(f.footprint) })),
    },
    notes: reply.notes,
    roles: {
      face_roles: reply.roles.face_roles.map((r) => ({ ...r, face: map(r.face) })),
      edge_roles: reply.roles.edge_roles.map((r) => ({
        ...r,
        edge: uuidOf(edgeUuids, r.edge),
      })),
    },
    face_uuids: faceUuids,
    edge_uuids: edgeUuids,
  }
}

/** Map a decoded reply's edge roles with the body's edge UUIDs; separate so a
 *  caller that only has the reply can still label them. */
export function mapEdgeRoles(reply: SheetWireReply, edgeUuids: (string | null)[]) {
  if (!reply.ok) return []
  return reply.roles.edge_roles.map((r) => ({ ...r, edge: uuidOf(edgeUuids, r.edge) }))
}
