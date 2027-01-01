// The imported-solid order: STEP identity, never a geometric rank.
//
// A multi-solid STEP file has a symbolic identity for every solid in the file
// itself. Its primary key is the solid's sorted face entity-id tuple from
// `faceStepIds`; repeated assembly instances share that tuple because they are
// one part definition placed more than once, so the exact placement transform
// from the shape's TopLoc_Location breaks the tie lexicographically. Two solids
// with the same face signature and the same placement are indistinguishable
// duplicates and are refused instead of falling back to OCC explorer order.
//
// `partSplit.splitSolids` keeps its centroid order and loud near-tie refusal for
// parametric split siblings, where no stronger identity exists. Imports must
// not use that rank: centroid order is geometry, not identity, and a near-tie
// between two tiny real solids is not a reason to fail an import.

import type { DisposeScope } from './disposeScope'
import type { OccModule, OccShape, OccSubShape } from './occTypes'
import type { SubShapeMap } from './subshapeIdentity'
import { canonicalFaces } from './partNames'
import { materialSolids } from '../features/partSplit'

// Entity ids are 1-based (`#17`), so 0 marks a face the transfer map did not
// name while keeping the tuple length equal to the solid's face count.
const UNNAMED_FACE = 0

interface SolidIdentity {
  solid: OccShape
  faces: number[]
  placement: number[]
}

function faceSignature(
  oc: OccModule,
  scope: DisposeScope,
  solid: OccShape,
  faceStepIds: SubShapeMap<number>,
): number[] {
  return canonicalFaces(oc, scope, solid)
    .map((face) => faceStepIds.get(face) ?? UNNAMED_FACE)
    .sort((a, b) => a - b)
}

function placementKey(scope: DisposeScope, solid: OccShape): number[] {
  const location = scope.track((solid as OccSubShape).Location_1())
  const trsf = scope.track(location.Transformation())
  const values: number[] = []
  for (let row = 1; row <= 3; row++) {
    for (let col = 1; col <= 4; col++) values.push(trsf.Value(row, col))
  }
  if (values.some((value) => !Number.isFinite(value))) {
    throw new Error(
      'import_step: an imported solid placement read failed (non-finite); refusing to order the solids',
    )
  }
  return values
}

// Lexicographic over the tuple; shorter prefixes sort first.
function compareTuple(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    if (a[i] < b[i]) return -1
    if (a[i] > b[i]) return 1
  }
  return a.length - b.length
}

function compareIdentity(a: SolidIdentity, b: SolidIdentity): number {
  const faces = compareTuple(a.faces, b.faces)
  return faces !== 0 ? faces : compareTuple(a.placement, b.placement)
}

function sameIdentity(a: SolidIdentity, b: SolidIdentity): boolean {
  return compareTuple(a.faces, b.faces) === 0 && compareTuple(a.placement, b.placement) === 0
}

/**
 * The material solids of an imported `shape`, in deterministic STEP identity
 * order. `faceStepIds` is the read's face -> entity-id map. Refuses an exact
 * duplicate (same face signature and same placement transform) by name.
 */
export function importedSolidOrder(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  faceStepIds: SubShapeMap<number>,
): OccShape[] {
  const identities = materialSolids(oc, scope, shape).map((solid) => ({
    solid,
    faces: faceSignature(oc, scope, solid, faceStepIds),
    placement: placementKey(scope, solid),
  }))
  identities.sort(compareIdentity)
  for (let i = 1; i < identities.length; i++) {
    if (sameIdentity(identities[i - 1], identities[i])) {
      throw new Error(
        'import_step: two solids share the same STEP face identity and placement transform; ' +
        'refusing to order indistinguishable duplicates',
      )
    }
  }
  return identities.map((identity) => identity.solid)
}
