// Shared shapes for the derive source closure: the main thread lists every
// source document in dependency order on the solve request, and the worker
// hands the leaf a resolved source with its cached solids and display name.

import type { LengthUnit, ThreadSiteData } from '@/types/cad'
import type { PartSolid } from './types3d'
import type { HandleTable } from './occ/handleTable'
import type { BuildSpec } from './builder'

/** One source document of the host's derive closure, in dependency order. A
 *  source missing from the workspace carries no key or spec, so the worker can
 *  still name it red at the derive feature. */
export interface DerivedSourceRequest {
  docId: string
  key?: string
  name?: string
  spec?: BuildSpec
  // Set by the main-thread closure walk when the source is missing, not a
  // part, too deep, or part of a derive cycle. The leaf shows the sentence
  // verbatim on the derive that reaches it.
  error?: string
}

/** A source build's outcome for one doc id. `solids` are copied into the
 *  derived source cache's table; `failure` is the source's first failed
 *  feature, already named (`extrude 2: ...`). */
export interface ResolvedDerivedSource {
  docId: string
  key: string
  name: string
  lengthUnit: LengthUnit
  solids: Record<string, PartSolid> | null
  table: HandleTable | null
  // The source's tapped bores as its last feature left them, in its own unit.
  threads?: readonly ThreadSiteData[]
  failure?: string
  missing?: boolean
  error?: string
}

/** What the derive leaf reads at solve time, keyed by workspace doc id. */
export interface DerivedSourceLookup {
  get(docId: string): ResolvedDerivedSource | undefined
}

export function lookupOfSources(
  sources: ReadonlyMap<string, ResolvedDerivedSource>,
): DerivedSourceLookup {
  return { get: docId => sources.get(docId) }
}

/** The solve-only spec key a derive feature carries the source closure key in,
 *  so the checkpoint builder sees a source edit as a dirty derive. */
export const DERIVE_SOURCE_KEY_FIELD = '_derive_source_key'

interface DeriveFeatureShape {
  kind?: unknown
  derive_part?: { source?: unknown } | null
}

/** Fold each derive feature's resolved source state into a solve-only spec
 *  field. A live source uses its closure key; a refused or missing source uses
 *  a state marker so a change between refused states also dirties the feature.
 *  Never written to the document. */
export function featuresWithDeriveSourceKeys<T extends DeriveFeatureShape>(
  features: readonly T[],
  lookup: DerivedSourceLookup | undefined,
  limit: number = features.length,
): readonly T[] {
  if (!lookup) return features
  const end = Math.max(0, Math.min(limit, features.length))
  let out: Array<T> | null = null
  for (let i = 0; i < end; i++) {
    const feature = features[i]
    if (feature.kind !== 'derive_part') continue
    const sub = feature.derive_part
    if (typeof sub !== 'object' || sub === null || Array.isArray(sub)) continue
    const sourceId = sub.source
    if (typeof sourceId !== 'string' || sourceId === '') continue
    const entry = lookup.get(sourceId)
    const marker = entry === undefined ? 'unresolved'
      : entry.key !== '' ? `key:${entry.key}`
        : entry.error !== undefined ? `error:${entry.error}`
          : entry.missing === true ? 'missing'
            : 'unresolved'
    if (out === null) out = features.slice()
    out[i] = { ...feature, [DERIVE_SOURCE_KEY_FIELD]: marker }
  }
  return out ?? features
}
