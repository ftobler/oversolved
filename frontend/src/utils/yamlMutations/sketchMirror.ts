// The mirror_entities applier: clone a set of sketch entities as mirrored
// authored geometry across a line of the same sketch. The reducer, its mirror
// math and the constraint carry-over policy are Rust
// (part-core/src/mutations/sketch/mirror.rs); the drive's boundary check still
// reads utils/geometry/mirrorSketch for its refusal reasons.

import type { PartDoc } from '@/types/cad'
import { applyPortedMutation } from '@/session/partMutationBridge'

/**
 * mirror_entities: clone `sourceIds` of the sketch `featureId` as mirrored
 * authored geometry across the line entity `line`. Fresh ids from the session's
 * id source; the axis is never mirrored itself.
 */
export function applyMirrorEntities(
  doc: PartDoc,
  featureId: string,
  sourceIds: string[],
  lineId: string,
): void {
  applyPortedMutation(doc, { type: 'mirror_entities', featureId, sourceIds, line: lineId })
}
