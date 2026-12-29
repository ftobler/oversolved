/**
 * Part-document fixtures: the guide's authoring route, a fully constrained
 * sketch of the sheet's cross-section extruded along the width. The L and the
 * holed flange use this so their facts carry real construction UUIDs and
 * `face_ancestry`, not synthetic fixture names.
 */

import type { OccShape } from '../../occ/occTypes'
import type { PartDoc, PartFeature } from '../../../types/cad'
import type { BuildState, PartSolid } from '../../types3d'
import { loadPartDoc } from '../../../persistence/docSchema'
import { solveLocally, persistentTableForTest } from '../../solveLocally'
import { flatSeed } from '../recognizeBody'
import type { SheetSeed } from '../sheetTypes'
import { filletPath, boundaryPieces, type Piece } from './profiles'
import roundEarsDoc from './roundEarsDoc.json'

function sketchFromBoundary(boundary: Piece[]): PartFeature {
  const entities: { id: string; kind: string }[] = []
  const initial: Record<string, number[]> = {}
  const constraints: { id: string; kind: string; target: never }[] = []
  boundary.forEach((p, i) => {
    const id = `p${i}`
    if (p.kind === 'line') {
      entities.push({ id, kind: 'line' })
      initial[id] = [p.a[0], p.a[1], p.b[0], p.b[1]]
    } else {
      // The sketch arc runs CCW from a0 to a1; a reversed piece is the same
      // geometric arc with its endpoints swapped (our fixtures never exceed a
      // half turn at a bend).
      const lo = Math.min(p.a0, p.a1)
      const hi = Math.max(p.a0, p.a1)
      entities.push({ id, kind: 'arc' })
      initial[id] = [p.c[0], p.c[1], p.r, (lo * 180) / Math.PI, (hi * 180) / Math.PI]
    }
    constraints.push({ id: `fix${i}`, kind: 'fixed', target: { entity: id } as never })
  })
  return {
    id: 'sk1',
    kind: 'sketch',
    label: 'Sheet cross-section',
    plane: '@builtin_plane_front',
    entities,
    initial,
    constraints,
  } as PartFeature
}

/** A strip part document from the same filleted centerline the OCC builder
 *  uses. `vertices` are the virtual corners, `radii` the centerline fillets. */
export function stripPartDoc(
  vertices: [number, number][],
  radii: number[],
  t: number,
  width: number,
): PartDoc {
  const boundary = boundaryPieces(filletPath(vertices, radii), t)
  const features = [
    sketchFromBoundary(boundary),
    { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: width, direction: 'normal', operation: 'new' } },
  ] as PartFeature[]
  return { version: 1, kind: 'part', features }
}

/** Add a through-hole on the right plane (normal +X), at world `(y, z)`. */
export function withRightPlaneHole(doc: PartDoc, y: number, z: number, radius: number, distance = 200): PartDoc {
  const hole = {
    id: 'skh',
    kind: 'sketch',
    label: 'Hole',
    plane: '@builtin_plane_right',
    entities: [{ id: 'c', kind: 'circle' }],
    // Right plane: u = -world z, v = world y.
    initial: { c: [-z, y, radius] },
    constraints: [{ id: 'fixc', kind: 'fixed', target: { entity: 'c' } as never }],
  } as PartFeature
  const cut = { id: 'cut1', kind: 'extrude', extrude: { sketch: '@skh', distance, direction: 'normal', operation: 'cut' } } as PartFeature
  return { ...doc, features: [...(doc.features ?? []), hole, cut] }
}

export interface DocPart {
  shape: OccShape
  part: PartSolid
  doc: PartDoc
  response: Awaited<ReturnType<typeof solveLocally>>
}

/** Solve a part document and keep the last checkpoint's body live. */
export async function buildDocPart(doc: PartDoc, partId = 'body_ex1'): Promise<DocPart | null> {
  const payload = {
    ...doc,
    id: 'doc',
    rollback_position: (doc.features ?? []).length,
    is_preview: false,
  }
  const response = await solveLocally(payload)
  if (response === null) return null
  const state = response._build_state as BuildState
  const order = state.feature_order
  const last = order[order.length - 1]
  const part = state.checkpoints[last]?.body_store_snapshot?.[partId]
  if (part === undefined || part.shape === null) return null
  const table = persistentTableForTest()
  if (table === null) return null
  const shape = table.get<OccShape>(part.shape)
  return { shape, part, doc, response }
}

export function seedForDoc(part: DocPart, index: number, k = 0.44, thickness?: number): { uuid: string; seed: import('../sheetTypes').SheetSeed } {
  const uuid = part.part.face_uuids?.[index] ?? null
  if (uuid === null) throw new Error('the fixed face has no UUID')
  return {
    uuid,
    seed: {
      fixed_face: uuid,
      k,
      thickness: thickness ?? null,
      default_radius: null,
      rips: [],
      previous: { panels: [], bends: [] },
    },
  }
}

function loadedFixture(raw: unknown): PartDoc {
  const loaded = loadPartDoc(raw)
  if (!loaded.ok) throw new Error(`fixture refused: ${loaded.error.field} ${loaded.error.message}`)
  return loaded.doc
}

/** A reported part: a plate with a round top, two bent ears with round ends and
 *  a relief slot with a round end beside each bend, one ear and slot mirrored.
 *  Its outline arcs have axes to either side of the sheet. */
export const ROUND_EARS_DOC: PartDoc = loadedFixture(roundEarsDoc)
export const ROUND_EARS_PART = 'body_2f_UzzoxN5PYVm7xLGEbZV40'

/** The round-ears part and the seeds that flatten it from either skin. */
export async function buildRoundEars(): Promise<{ built: DocPart; top: SheetSeed; bottom: SheetSeed }> {
  const built = await buildDocPart(ROUND_EARS_DOC, ROUND_EARS_PART)
  const sheet = built?.part.sheet
  if (built === null || sheet === undefined) throw new Error('the round ears part is not a sheet')
  const fixed = sheet.model.panels[sheet.model.fixed_panel]
  const [top, bottom] = [fixed.a_faces[0], fixed.b_faces[0]]
  if (top === null || bottom === null) throw new Error('the fixed panel has an unnamed skin')
  return { built, top: flatSeed(top, 0.5), bottom: flatSeed(bottom, 0.5) }
}

export type { PartDoc }
