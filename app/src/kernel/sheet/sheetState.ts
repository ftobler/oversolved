// The runtime sheet state a tracked body carries (spine, "Lifecycle"). It is
// never persisted and never part of a geometry hash: every build re-derives it
// from the body and its seed, so suppression and undo work for free.
//
// The state carries the recognizer's UUID-keyed model, the flat pattern, the
// role tables and the two canonical UUID lists. The role tables and lists are
// what `select`'s sheet predicate reads, so they must ride the body rather than
// being re-recognized on request.

import type { PartSolid } from '../types3d'
import { noteText } from './sheetMessages'
import type {
  FlatPattern,
  SheetModelByUuid,
  SheetNote,
  SheetSeed,
  RoleTables,
  Vec2,
} from './sheetTypes'

export type SheetStatus = 'tracked' | 'ended_frozen' | 'ended_final'

/** One UUID-keyed role row, the shape every sheet read uses. */
export interface SheetRoleTables {
  face_roles: (Omit<RoleTables['face_roles'][number], 'face'> & { face: string | null })[]
  edge_roles: (Omit<RoleTables['edge_roles'][number], 'edge'> & { edge: string | null })[]
}

/** One body's sheet state, as `PartSolid.sheet` holds it. */
/** The cut faces of one rip, by construction UUID: the walls the cut left and
 *  the relief faces it made (empty for a bend-face rip, whose pie clears the
 *  corner). The flat view and the DXF mark a rip from these without re-deriving
 *  its construction paths. */
export interface RipFaces {
  wall: string[]
  relief: string[]
}

export interface SheetState {
  // The `sheet_metal_start` feature that turned tracking on.
  start: string
  status: SheetStatus
  // User intent, carried forward: the start's fields plus whatever a sheet
  // feature patches in. `previous` is rewritten by every recognition.
  seed: SheetSeed
  // Null for an ended-final body until its flat is requested: the final body is
  // not re-recognized by a build, so the model and flat are derived on demand
  // and cached here.
  model: SheetModelByUuid | null
  flat: FlatPattern | null
  notes: SheetNote[]
  roles: SheetRoleTables
  // Canonical index -> UUID, so `select` can name a candidate by its index.
  face_uuids: (string | null)[]
  edge_uuids: (string | null)[]
  // The start feature's cut faces; carried across later recognitions because
  // the model keeps the rip's walls but not its relief faces.
  rip_faces?: RipFaces[]
}

/** A sheet whose flat is in hand: the ordinary tracked/frozen body, or an
 *  ended-final one after its on-request recognition. The flat builders take
 *  this, never a state whose model may be null. */
export type RecognizedSheetState = SheetState & {
  model: SheetModelByUuid
  flat: FlatPattern
}

/** One tracked body's public sheet result, as the build response's `sheets`
 *  map carries it (K7: model with UUIDs, flat, role maps, notes). */
export interface SheetResult {
  body: string
  start: string
  status: SheetStatus
  seed: SheetSeed
  model: SheetModelByUuid | null
  flat: FlatPattern | null
  roles: SheetRoleTables
  notes: SheetNote[]
  // Canonical index -> UUID, so a predicate can turn a candidate's index into
  // the UUID its role row is keyed by.
  face_uuids: (string | null)[]
  edge_uuids: (string | null)[]
  rip_faces?: RipFaces[]
}

/** The `sheets` map for a final body store, built on every build. A body with
 *  no sheet contributes no entry; an ended sheet still does, because its flat
 *  is readable. */
export function sheetsOfStore(store: Record<string, PartSolid>): Record<string, SheetResult> {
  const out: Record<string, SheetResult> = {}
  for (const [bodyId, body] of Object.entries(store)) {
    const sheet = body.sheet
    if (sheet === undefined) continue
    out[bodyId] = {
      body: bodyId,
      start: sheet.start,
      status: sheet.status,
      seed: sheet.seed,
      model: sheet.model,
      flat: sheet.flat,
      roles: sheet.roles,
      notes: sheet.notes,
      face_uuids: sheet.face_uuids,
      edge_uuids: sheet.edge_uuids,
      ...(sheet.rip_faces !== undefined && { rip_faces: sheet.rip_faces }),
    }
  }
  return out
}

/** The `measure` tool's compact row for one tracked body. Everything is plain
 *  data; notes are the K6 sentences, and the bbox is the flat's own. */
export interface SheetMeasureRow {
  body: string
  start: string
  status: SheetStatus
  thickness: number | null
  k: number
  panels: number
  bends: number
  // Null for an ended-final body whose flat has not been requested yet.
  flat_bbox: [Vec2, Vec2] | null
  area: number | null
  notes: string[]
}

export function sheetMeasureRows(sheets: Record<string, SheetResult>): SheetMeasureRow[] {
  return Object.values(sheets).map((sheet) => ({
    body: sheet.body,
    start: sheet.start,
    status: sheet.status,
    thickness: sheet.model?.thickness ?? sheet.seed.thickness ?? null,
    k: sheet.model?.k_factor ?? sheet.seed.k,
    panels: sheet.model?.panels.length ?? 0,
    bends: sheet.model?.bends.length ?? 0,
    flat_bbox: sheet.flat?.bbox ?? null,
    area: sheet.flat?.area ?? null,
    notes: sheet.notes.map((note) => noteText(note)),
  }))
}

/** The previous model's id map, keyed by face UUID, so ids are inherited by
 *  construction (K5) across recognitions rather than by geometry. */
export function previousIdMap(model: SheetModelByUuid): SheetSeed['previous'] {
  return {
    panels: model.panels
      .filter((panel) => panel.id !== null)
      .map((panel) => ({
        id: panel.id as string,
        faces: [...panel.a_faces, ...panel.b_faces].filter((uuid): uuid is string => uuid !== null),
      })),
    bends: model.bends
      .filter((bend) => bend.id !== null)
      .map((bend) => ({
        id: bend.id as string,
        faces: [...bend.inner_faces, ...bend.outer_faces].filter((uuid): uuid is string => uuid !== null),
      })),
  }
}
