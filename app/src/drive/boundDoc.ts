// The flat doc_id namespace a headless assembly binding carries: every level of
// a sub-assembly tree names its documents by one doc_id map, and each entry is
// a part or an assembly document, discriminated by its `kind`.

import type { AssemblyDoc, PartDoc } from '@/types/cad'

export type BoundDoc = PartDoc | AssemblyDoc

export function isAssemblyDoc(doc: BoundDoc): doc is AssemblyDoc {
  return doc.kind === 'assembly'
}

export function isPartDoc(doc: BoundDoc): doc is PartDoc {
  return !isAssemblyDoc(doc)
}

/** The reserved doc_id of the assembly a call solves, used by the cycle guard
 *  so a binding that reaches back to the host is caught by name. */
export const HOST_ASSEMBLY_ID = '__host'
