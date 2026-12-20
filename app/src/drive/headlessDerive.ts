// In-process derive source resolution for the headless drivers: the bound
// `sources` map is walked as a document graph, its closure keys are content
// hashes over the bound part documents and file bytes, and the same worker
// source-cache resolver the browser uses builds the source solids once per key.

import type { PartDoc } from '@/types/cad'
import type { DerivedSourceLookup } from '@/kernel/derivedSourceTypes'
import { lookupOfSources } from '@/kernel/derivedSourceTypes'
import { resolveDerivedSources } from '@/kernel/solveLocally'
import { sha256HexBytes } from '@/kernel/sha256'
import { closureHash } from '@/workspace/contentHash'
import { refsInSpec, type DocumentSpec } from '@/workspace/docRefs'
import { collectDeriveSources, type DeriveSourceResolver } from '@/workspace/deriveSources'
import { docHashOf } from './docHash'

function kindOfSource(doc: PartDoc): string {
  const kind = (doc as { kind?: unknown }).kind
  return typeof kind === 'string' && kind !== '' ? kind : 'part'
}

async function headlessClosureKey(
  id: string,
  sources: ReadonlyMap<string, PartDoc>,
  files: ReadonlyMap<string, Uint8Array> | undefined,
  memo: Map<string, string | undefined>,
  visiting: Set<string>,
): Promise<string | undefined> {
  if (memo.has(id)) return memo.get(id)
  const doc = sources.get(id)
  if (doc === undefined || visiting.has(id)) return undefined
  visiting.add(id)
  try {
    const spec = doc as DocumentSpec
    const refs = refsInSpec(spec)
    const childKeys: string[] = []
    for (const childId of refs.documents) {
      const key = await headlessClosureKey(childId, sources, files, memo, visiting)
      if (key === undefined) {
        memo.set(id, undefined)
        return undefined
      }
      childKeys.push(key)
    }
    const fileHashes = refs.files.map(fileId => {
      const bytes = files?.get(fileId)
      return bytes === undefined ? `missing:${fileId}` : sha256HexBytes(bytes)
    })
    const key = closureHash(kindOfSource(doc), docHashOf(doc), childKeys, fileHashes)
    memo.set(id, key)
    return key
  } finally {
    visiting.delete(id)
  }
}

/** Resolve a headless part's bound derive sources to cached solids. Undefined
 *  when the document names no source at all, so an ordinary part pays no source
 *  lookup. A missing source is recorded by name and goes red at its derive. */
export async function resolveHeadlessDerivedSources(
  doc: object,
  docId: string | undefined,
  sources: ReadonlyMap<string, PartDoc> | undefined,
  files: ReadonlyMap<string, Uint8Array> | undefined,
): Promise<DerivedSourceLookup | undefined> {
  const bound = sources ?? new Map<string, PartDoc>()
  const keyMemo = new Map<string, string | undefined>()
  const resolver: DeriveSourceResolver = {
    async node(id) {
      const source = bound.get(id)
      if (source === undefined) return null
      const kind = kindOfSource(source)
      return {
        name: id,
        kind,
        trashed: false,
        spec: kind === 'part' ? source as DocumentSpec : null,
      }
    },
    key: async (id) => await headlessClosureKey(id, bound, files, keyMemo, new Set()),
  }
  const closure = await collectDeriveSources(
    doc as DocumentSpec,
    docId ?? null,
    docId ?? 'this part',
    resolver,
  )
  if (closure.sources.length === 0) return undefined
  const resolved = await resolveDerivedSources(closure.sources, files)
  return lookupOfSources(resolved)
}
