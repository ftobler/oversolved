/**
 * Which element of a group of equal ones stays.
 *
 * What the user cannot get back by hand comes first: an element derived from a
 * face, then one held by a projection, then one another feature refers to, then
 * the earliest. The earliest is also the one the area builder names an edge
 * after when two lie on each other, so with nothing else to decide the faces
 * keep their names.
 */

import type { DuplicateElement, PartDoc, SketchFeature } from '@/types/cad'
import { parseAncestry } from '../queryWire'
import type { DuplicateEntity, QuarterTurns } from './duplicateEntities'

// A pick names a face after the element that made it and cannot be rewritten,
// a direct reference moves with the merge.
const RANK = { none: 0, direct: 1, picked: 2, projected: 3, faceMember: 4 } as const

/** The element an absolute reference names inside `sketchId`, or null. */
function elementNamedBy(reference: string, sketchId: string): string | null {
  const [feature, element] = reference.slice(1).split('/')
  return reference.startsWith('@') && feature === sketchId && element ? element : null
}

/** Every element of the sketch that the rest of the document names, with the
 *  rank of the strongest reference. */
function referencedElements(doc: PartDoc, sketchId: string): Map<string, number> {
  const ranks = new Map<string, number>()
  const note = (reference: string, rank: number) => {
    const element = elementNamedBy(reference, sketchId)
    if (element !== null) ranks.set(element, Math.max(rank, ranks.get(element) ?? 0))
  }
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      if (value.startsWith('@')) note(value, RANK.direct)
      if (!value.startsWith('?')) return
      let tokens: string[]
      try {
        [tokens] = parseAncestry(value)
      } catch {
        // Free text can start with a question mark too.
        return
      }
      tokens.forEach(token => note(token, RANK.picked))
    } else if (typeof value === 'object' && value !== null) {
      // The sketch's own rows move with the merge.
      if ((value as { id?: unknown }).id === sketchId) return
      Object.values(value).forEach(walk)
    }
  }
  walk(doc)
  return ranks
}

function projectedElements(feature: SketchFeature): Map<string, number> {
  const ranks = new Map<string, number>()
  for (const entity of feature.entities ?? []) {
    if ('source' in entity && entity.source) ranks.set(entity.id, RANK.projected)
  }
  for (const constraint of feature.constraints ?? []) {
    if (constraint.kind !== 'projection') continue
    if (typeof constraint.target === 'string') ranks.set(constraint.target.replace(/^\$/, ''), RANK.projected)
    for (const member of Object.values(constraint.members ?? {})) ranks.set(member, RANK.faceMember)
  }
  return ranks
}

/** One list of merges per group. The groups list their elements in the order
 *  the solve read them. */
export function planDuplicates(
  doc: PartDoc,
  feature: SketchFeature,
  groups: ReadonlyArray<readonly DuplicateEntity[]>,
): DuplicateElement[][] {
  const [projected, referenced] = [projectedElements(feature), referencedElements(doc, feature.id)]
  const rank = ({ id }: DuplicateEntity) => projected.get(id) ?? referenced.get(id) ?? RANK.none
  return groups.map(group => {
    const keep = group.reduce((best, element) => (rank(element) > rank(best) ? element : best))
    return group.filter(element => element !== keep).map(element => ({
      remove: element.id,
      keep: keep.id,
      turn: ((element.turn - keep.turn + 4) % 4) as QuarterTurns,
    }))
  })
}
