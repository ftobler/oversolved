// Part references: the manifest view of one part document's bodies. Kept pure
// so callers that already hold a bundle (headless, pickers, tests) and the
// workspace bundle loader share one order and one naming rule.

import type { PartBundle } from '@/kernel/partBundle'
import { partDisplayName, storedPartNames } from '@/utils/core/partDisplayName'

export interface PartRef {
  docId: string
  partId: string
  name: string
  index: number
}

/** The part list of a built document, in bundle body order (the Parts card's
 *  order). A zero-part bundle returns an empty list and callers refuse it. */
export function partRefsFromBundle(
  bundle: PartBundle,
  spec?: { part_style?: unknown },
): PartRef[] {
  const partIds = bundle.bodies.map(body => body.partId ?? '')
  const labels = storedPartNames(spec ?? {})
  return bundle.bodies.map((_body, index) => ({
    docId: bundle.doc_id,
    partId: partIds[index],
    name: partDisplayName(partIds[index], labels, partIds),
    index,
  }))
}

/** The body ids a fresh import_step feature mints, matching
 *  `registerSplitParts` / features/importStep.ts naming: the first solid keeps
 *  the bare `body_<featureId>`; later solids take `_1`, `_2`, ... in solid
 *  order. A zero-solid file yields the single whole-shape body. */
export function importStepBodyIds(featureId: string, solidCount: number): string[] {
  const base = `body_${featureId}`
  if (solidCount <= 1) return [base]
  return Array.from({ length: solidCount }, (_, index) => index === 0 ? base : `${base}_${index}`)
}

/** The one wording for placing a zero-part document. */
export const NO_PARTS_TO_PLACE = 'This part document has no parts to place.'
