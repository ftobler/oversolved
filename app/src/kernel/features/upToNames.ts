// The name of the face an up-to extrude stops at.
//
// The trim replaces the over-length prism's own end cap by a new face, which
// comes from the target and so carries no name of the extrude. It is the end cap
// all the same: the feature has a front and a back face whatever ends it, and a
// pick on the back one has to outlive an edit of the sketch.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import type { ShapeNames } from '../occ/partNames'
import { exploreSolids } from '../occ/booleans'
import { exploreFaces } from '../occ/edgeModifier'
import { capFacePath, capRegionKey, mintFaceUuid } from '../constructionName'
import { capSideToken } from '../queryWire'
import { withoutArea } from '../capSideTags'

/**
 * Name the trimmed end of each solid of `shape` as the end cap of the area its
 * start cap belongs to: the bare side name when the start cap has it, else the
 * same region.
 *
 * Only a solid with one start cap and one unnamed face is certain. A stop that
 * bends or steps leaves several end faces, and a wall the trim cut apart is
 * unnamed as well; neither says which face is the cap, so both stay unnamed.
 */
export function nameTrimmedEnds(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  names: ShapeNames,
  createdBy: string,
): void {
  const start = capSideToken(createdBy, 'start')
  for (const solid of exploreSolids(oc, scope, shape)) {
    const faces = exploreFaces(oc, scope, solid) as OccSubShape[]
    const unnamed = faces.filter((face) => !names.faceNames.has(face))
    const starts = faces.flatMap((face) => {
      const uuid = names.faceNames.get(face)
      const token = uuid === undefined ? undefined : names.faceAncestry[uuid]?.find((t) => withoutArea(t) === start)
      return uuid === undefined || token === undefined ? [] : [{ uuid, token }]
    })
    if (unnamed.length !== 1 || starts.length !== 1) continue
    const [{ uuid: startUuid, token }] = starts
    const net = names.capAncestry[startUuid] ?? []
    const uuid = mintFaceUuid(capFacePath(createdBy, 'end', token === start ? null : capRegionKey(net)))
    names.faceNames.set(unnamed[0], uuid)
    names.faceAncestry[uuid] = [token.replace(start, capSideToken(createdBy, 'end'))]
    names.capAncestry[uuid] = [...net]
  }
}
