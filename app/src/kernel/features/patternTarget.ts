// The part a pattern's `target_body` lands in. Both subjects read this one
// resolver, so an unresolvable or ambiguous target reads the same sentence
// whichever tab wrote it.

import type { PartSolid } from '../types3d'
import { AmbiguousPartRefError, resolvePart } from './shared/partResolution'
import { extractErrorMessage, swallowUnlessTrap } from '../errors'

/**
 * The one part an authored `target_body` ref names. A ref naming several parts
 * is rethrown as-is: "ambiguous" and "missing" are different diagnoses, and its
 * own message lists the ids to choose between, while a missing one gets the
 * sentence that names the field and the fix.
 */
export function resolvePatternTargetPart(
  ref: string,
  partStore: Record<string, PartSolid>,
  noun: string,
): PartSolid {
  try {
    return resolvePart(ref, partStore)
  } catch (e) {
    swallowUnlessTrap(e)
    if (e instanceof AmbiguousPartRefError) throw e
    throw new Error(`${noun}: target_body '${ref}' does not name one part (${extractErrorMessage(e)})`)
  }
}
