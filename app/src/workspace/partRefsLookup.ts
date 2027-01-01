// The injectable part-manifest lookup the assembly editor's pickers and labels
// read. The default resolves through the shared workspace bundle loader; a
// test can inject its own resolver without a worker.

import type { PartRef } from '@/utils/partRefs'
import { loadPartRefs, type PartBundleSession } from '@/workspace/partBundleLookup'

export type PartRefsResolver = (docId: string) => Promise<PartRef[]>

export function workspacePartRefsResolver(session: PartBundleSession | null | undefined): PartRefsResolver {
  return docId => loadPartRefs(docId, session)
}

export async function resolvePartRefs(
  docId: string,
  resolver?: PartRefsResolver,
): Promise<PartRef[]> {
  return resolver ? resolver(docId) : loadPartRefs(docId)
}
