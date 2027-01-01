// A top-level part instance is anonymous in the document: its display name is
// the bound part document's name in the workspace. Two placements of one part
// therefore read identically unless the view adds an ordinal, which is what a
// mate chip and the Parts tree both need when the user picks between them.
// The ordinal is derived from the CURRENT authored instance order, never stored:
// deleting the first of three copies must not leave a gap in the numbering.
// A document the workspace no longer names reads "Missing part"; all missing
// rows share one ordinal sequence so two dangling references stay distinct.

import type { PartInstance } from '@/types/cad'
import type { PartRef } from '@/utils/partRefs'

export const MISSING_PART_LABEL = 'Missing part'

/** The part manifests a label source can consult, keyed by document id. */
export type PartRefsByDoc = Readonly<Record<string, readonly PartRef[] | undefined>>

function ordinalSuffix(index: number): string {
  // The first placement keeps its own name; only later copies are numbered, so
  // a single row is never decorated with a redundant "(1)".
  return index === 0 ? '' : ` (${index + 1})`
}

/** One instance's base name and ordinal group key with optional manifests. */
function labelParts(
  inst: PartInstance,
  docNames: Readonly<Record<string, string>>,
  partRefs: PartRefsByDoc | undefined,
): { base: string; key: string } {
  const known = docNames[inst.doc_id]
  if (!known) {
    // Unnamed documents share one "Missing part" sequence so different doc ids
    // cannot collapse to the same row text.
    return { base: MISSING_PART_LABEL, key: '' }
  }
  const refs = partRefs?.[inst.doc_id]
  if (refs === undefined) return { base: known, key: inst.doc_id }
  if (refs.length === 0) {
    return { base: MISSING_PART_LABEL, key: `${inst.doc_id}\u0000` }
  }
  if (refs.length === 1) {
    // A single-part document keeps its document name and one ordinal sequence
    // whether the instance carries an explicit part id or a legacy absent one.
    if (inst.part_id !== undefined && inst.part_id !== refs[0].partId) {
      return { base: MISSING_PART_LABEL, key: `${inst.doc_id}\u0000${inst.part_id}` }
    }
    return { base: known, key: inst.doc_id }
  }
  if (inst.part_id === undefined) {
    return { base: MISSING_PART_LABEL, key: `${inst.doc_id}\u0000missing` }
  }
  const found = refs.find(ref => ref.partId === inst.part_id)
  if (found === undefined) {
    return { base: MISSING_PART_LABEL, key: `${inst.doc_id}\u0000${inst.part_id}` }
  }
  return { base: `${known}: ${found.name}`, key: `${inst.doc_id}\u0000${inst.part_id}` }
}

/**
 * The label of one top-level instance, or undefined for a handle the document
 * no longer holds. Named instances of the same part document share the ordinal
 * sequence; a multi-part document reads `<doc>: <part name>` and numbers only
 * placements of that same (doc_id, part_id). A missing part or missing document
 * reads "Missing part" with the same ordinal convention.
 */
export function instanceLabel(
  instances: readonly PartInstance[],
  docNames: Readonly<Record<string, string>>,
  handle: string,
  partRefs?: PartRefsByDoc,
): string | undefined {
  const inst = instances.find(i => i.handle === handle)
  if (!inst) return undefined
  const { base, key } = labelParts(inst, docNames, partRefs)
  // Identity, not handle equality: the authored order is the array order, and a
  // duplicate handle would be a corrupt document rather than a second ordinal.
  const siblings = instances.filter(candidate => labelParts(candidate, docNames, partRefs).key === key)
  const index = siblings.indexOf(inst)
  return `${base}${index < 0 ? '' : ordinalSuffix(index)}`
}

/**
 * The name a part row shows: `labelFor`'s answer when the workspace knows the
 * document, else "Missing part" numbered among the other unnamed rows. Never
 * the doc id or the instance handle, which are implementation keys. The rebuild
 * timing rows share this so both surfaces name a part the same way.
 */
export function partInstanceLabel(
  instances: readonly PartInstance[],
  inst: PartInstance,
  labelFor?: (handle: string) => string | undefined,
): string {
  const name = labelFor?.(inst.handle)
  if (name) return name
  const unnamed = instances.filter(i => !labelFor?.(i.handle))
  const index = unnamed.indexOf(inst)
  return `${MISSING_PART_LABEL}${index < 0 ? '' : ordinalSuffix(index)}`
}
