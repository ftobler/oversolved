// A top-level part instance is anonymous in the document: its display name is
// the bound part document's name in the workspace. Two placements of one part
// therefore read identically unless the view adds an ordinal, which is what a
// mate chip and the Parts tree both need when the user picks between them.
// The ordinal is derived from the CURRENT authored instance order, never stored:
// deleting the first of three copies must not leave a gap in the numbering.
// A document the workspace no longer names reads "Missing part"; all missing
// rows share one ordinal sequence so two dangling references stay distinct.

import type { PartInstance } from '@/types/cad'

export const MISSING_PART_LABEL = 'Missing part'

function ordinalSuffix(index: number): string {
  // The first placement keeps its own name; only later copies are numbered, so
  // a single row is never decorated with a redundant "(1)".
  return index === 0 ? '' : ` (${index + 1})`
}

/**
 * The label of one top-level instance, or undefined for a handle the document
 * no longer holds. Named instances of the same part document share the ordinal
 * sequence; a second document keeps its own, unnumbered name. Unnamed instances
 * share one "Missing part" sequence across their different doc ids so they
 * cannot collapse to the same row text.
 */
export function instanceLabel(
  instances: readonly PartInstance[],
  docNames: Readonly<Record<string, string>>,
  handle: string,
): string | undefined {
  const inst = instances.find(i => i.handle === handle)
  if (!inst) return undefined
  const known = docNames[inst.doc_id]
  const base = known || MISSING_PART_LABEL
  // Identity, not handle equality: the authored order is the array order, and a
  // duplicate handle would be a corrupt document rather than a second ordinal.
  const siblings = known
    ? instances.filter(i => i.doc_id === inst.doc_id)
    : instances.filter(i => !docNames[i.doc_id])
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
