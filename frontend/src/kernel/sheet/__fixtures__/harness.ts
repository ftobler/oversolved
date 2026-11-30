/**
 * The fixture harness: one build from a table row to the body, its synthetic
 * names, the fixed face and the seed. Shared by the facts harvester, the
 * end-to-end recognition test and the probe, so all three see one body.
 */

import type { DisposeScope } from '../../occ/disposeScope'
import type { OccModule, OccShape } from '../../occ/occTypes'
import { volumeOfDefault } from '../../occ/volume'
import { flatSeed } from '../recognizeBody'
import type { SheetSeed } from '../sheetTypes'
import type { SheetFixture } from './sheetParts'
import { faceNear, fixedFaceOf, syntheticNames } from './profiles'
import { canonicalizeCylinderFaces } from '../../occ/canonicalSurfaces'

export interface BuiltFixture {
  shape: OccShape
  faceUuids: (string | null)[]
  edgeUuids: (string | null)[]
  faceAncestry: Record<string, string[]>
  fixedIndex: number
  fixedUuid: string
  seed: SheetSeed
  volume: number
}

export function buildFixture(oc: OccModule, scope: DisposeScope, fixture: SheetFixture): BuiltFixture {
  const shape0 = fixture.build(oc, scope)
  const shape = fixture.canonicalize
    ? canonicalizeCylinderFaces(oc, scope, shape0).shape
    : shape0
  const names = syntheticNames(oc, scope, shape)
  const fixed = fixture.fixedAt
    ? faceNear(oc, scope, shape, fixture.fixedAt, true)
    : fixedFaceOf(oc, scope, shape, fixture.fixedKind ?? 'plane')
  const index = fixed >= 0 ? fixed : 0
  const uuid = names.face_uuids[index]
  if (uuid === null || uuid === undefined) {
    throw new Error(`${fixture.name}: the fixed face has no UUID`)
  }
  return {
    shape,
    faceUuids: names.face_uuids,
    edgeUuids: names.edge_uuids,
    faceAncestry: names.face_ancestry,
    fixedIndex: index,
    fixedUuid: uuid,
    seed: flatSeed(uuid, fixture.k ?? 0.44, fixture.enteredThickness),
    volume: volumeOfDefault(oc, scope, shape),
  }
}

export function bodyOf(built: BuiltFixture): {
  solid: { face_uuids: (string | null)[]; edge_uuids: (string | null)[]; face_ancestry: Record<string, string[]>; imported: boolean }
  shape: OccShape
} {
  return {
    solid: {
      face_uuids: built.faceUuids,
      edge_uuids: built.edgeUuids,
      face_ancestry: built.faceAncestry,
      imported: false,
    },
    shape: built.shape,
  }
}
