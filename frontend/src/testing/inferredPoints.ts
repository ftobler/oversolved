// Materialize an inferred point (a dock contact or a curve-curve intersection)
// the way the editor does: by naming its handle in an `add_constraint` pick.
// Both reducers live in Rust behind that one mutation, so a test that wants the
// point alone names it in a pick the shape rules refuse (a parallel needs two
// operands, it gets one): the point is materialized before the pick is judged,
// and it stays, exactly as it does for a refused editor pick.

import type { PartDoc } from '@/types/cad'
import { applyAddConstraint } from '@/utils/yamlMutations'

function materialize(doc: PartDoc, featureId: string, handle: string): string | null {
  const sketch = doc.features?.find(f => f.id === featureId)
  const before = new Set(sketch && 'entities' in sketch ? (sketch.entities ?? []).map(e => e.id) : [])
  const outcome = applyAddConstraint(doc, featureId, 'parallel', [handle])
  if (outcome !== 'refused') throw new Error(`the carrier pick was ${outcome}, not refused`)
  const after = doc.features?.find(f => f.id === featureId)
  const entities = after && 'entities' in after ? after.entities ?? [] : []
  return entities.find(e => !before.has(e.id))?.id ?? null
}

/** The point an `isect:` handle names, pinned to every usable curve; its id, or
 *  null when nothing was materialized. */
export function materializeIntersectionPoint(
  doc: PartDoc,
  featureId: string,
  at: [number, number],
  curves: string[],
): string | null {
  return materialize(doc, featureId, `isect:${featureId}:${at[0]}:${at[1]}:${curves.join(':')}`)
}

/** The contact point a `dock:` handle names on a tangent host; its id when a new
 *  point was minted (a reused one answers null). */
export function materializeDock(doc: PartDoc, featureId: string, hostId: string): string | null {
  return materialize(doc, featureId, `dock:${featureId}:${hostId}`)
}
