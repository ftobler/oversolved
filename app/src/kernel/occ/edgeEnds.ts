// What each edge of a body ends at, for the pick on a trimmed edge. Cuts that leave
// the two faces beside an edge whole can leave any one piece of it, always under
// the plain name of the face pair, so the name alone cannot say which piece it was.

import type { DisposeScope } from './disposeScope'
import type { OccModule, OccShape, OccSubShape } from './occTypes'
import type { PartSolid } from '../types3d'
import { standsFor } from '../capSideTags'
import { digestName } from '../constructionName'
import { edgeEndToken, isInternalToken, isMadeByToken, type EdgeEndSlot } from '../queryWire'
import { FaceEdgeTable, type FaceRow } from './constructionLineage'
import { assertAligned } from './partNames'
import { SubShapeMap } from './subshapeIdentity'

/** The names of the body a shape belongs to. */
export type FaceNamesOfPart = Pick<
  PartSolid, 'created_by' | 'face_uuids' | 'face_ancestry' | 'face_cap_ancestry' | 'face_owner'
>

/** What made a face: its feature and the sketches it was drawn in, and for a copy
 *  the feature that made the original. */
export function sourceOf(names: FaceNamesOfPart, uuid: string): string {
  const tokens = names.face_ancestry?.[uuid] ?? []
  const own = tokens.filter((t) => t.includes('/') && !t.includes('|') && !isInternalToken(t))
  const net = own.length > 0 ? own : names.face_cap_ancestry?.[uuid] ?? []
  const sketches = new Set(net.map((t) => t.slice(0, t.indexOf('/'))))
  const owner = names.face_owner?.[uuid] ?? names.created_by ?? ''
  return [owner, ...tokens.filter(isMadeByToken), ...[...sketches].sort()].join(' ')
}

/**
 * A reader of the end tokens of each edge of `shape`, [] for a whole edge and where
 * nothing is known. A whole edge needs none: every piece is part of it. An edge is
 * whole when the faces beside it and the faces it ends at have one source, so that
 * nothing else has cut it. A body made by one source has no trimmed edge and is not
 * walked.
 */
export function readEdgeEnds(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  names: FaceNamesOfPart | null | undefined,
): (edge: OccSubShape) => string[] {
  const uuids = names?.face_uuids
  if (!names || !uuids) return () => []
  const sources = new Map<string, string>()
  for (const uuid of uuids) if (uuid) sources.set(uuid, sourceOf(names, uuid))
  if (new Set(sources.values()).size < 2) return () => []

  const table = FaceEdgeTable.read(oc, scope, shape)  // its rows are in canonical face order
  assertAligned(table.rows.length, uuids, 'edge ends')
  const uuidOf = new SubShapeMap<string>()
  table.rows.forEach(({ face }, i) => {
    const uuid = uuids[i]
    if (uuid) uuidOf.set(face, uuid)
  })
  // edge -> the faces beside it, each with the edge as that face runs along it
  const beside = new SubShapeMap<{ row: FaceRow; edge: OccSubShape }[]>()
  for (const row of table.rows) {
    for (const edge of row.edges) {
      const list = beside.get(edge)
      if (list === undefined) beside.set(edge, [{ row, edge }])
      else list.push({ row, edge })
    }
  }
  const labelsOf = (uuid: string): string[] => standsFor(uuid, names.face_ancestry?.[uuid])

  return (edge) => {
    const sides = (beside.get(edge) ?? []).flatMap(({ row, edge: run }) => {
      const uuid = uuidOf.get(row.face)
      return uuid === undefined ? [] : [{ uuid, run, stands: labelsOf(uuid).sort().join(' ') }]
    })
    if (sides.length === 0 || sides.length > 2) return []
    // By what the faces stand for, so that a cap renamed by another area does not
    // turn the edge round. Pieces of one face have only their uuids.
    const before = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
    sides.sort((a, b) => before(a.stands, b.stands) || before(a.uuid, b.uuid))
    const ends = table.facesAtOrientedEnds(sides[0].run)
    if (ends === null) return []
    const slots: EdgeEndSlot[] = sides.length === 2 ? ['0', '1'] : ['s', 's']
    const own = new Set(sides.map((side) => side.uuid))
    const ownLabels = new Set([...own].flatMap(labelsOf))
    const source = sources.get(sides[0].uuid)
    let whole = sides.every((side) => sources.get(side.uuid) === source)
    const all = new Set<string>()
    ends.forEach((around, i) => {
      for (const face of around) {
        const uuid = uuidOf.get(face)
        if (uuid === undefined || own.has(uuid)) continue
        if (sources.get(uuid) !== source) whole = false
        const labels = labelsOf(uuid)
        // A blend between a face beside the edge and another one: the other one
        // is what the edge ended at before.
        const told = labels.length > 1 ? labels.filter((label) => !ownLabels.has(label)) : labels
        for (const label of told) all.add(edgeEndToken(slots[i], digestName(label)))
      }
    })
    return whole ? [] : [...all].sort()
  }
}
