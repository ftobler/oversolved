// The solver worker's in-memory LRU for derive source builds. A source builds
// once per closure key plus the build fingerprint; a hit refreshes recency, the
// host solve's own closure is pinned while it runs, and a byte budget evicts
// the least recently used unpinned source. A kernel trap discards the whole
// cache with the rest of the worker's module state.

import { BUNDLE_BUILD_FINGERPRINT } from './partBundle'
import { HandleTable } from './occ/handleTable'
import { estimatePayloadBytes } from '@/utils/core/payloadSize'
import type { LengthUnit, ThreadSiteData } from '@/types/cad'
import type { PartSolid } from './types3d'
import type { ResolvedDerivedSource } from './derivedSourceTypes'

export const MAX_DERIVED_SOURCES = 32
export const MAX_DERIVED_SOURCE_BYTES = 16 * 1024 * 1024

let maxEntries = MAX_DERIVED_SOURCES
let maxBytes = MAX_DERIVED_SOURCE_BYTES
let cacheTable: HandleTable | null = null
let clock = 0

interface CachedSource {
  cacheKey: string
  sourceKey: string
  docId: string
  lengthUnit: LengthUnit
  solids: Record<string, PartSolid>
  threads: readonly ThreadSiteData[]
  size: number
  lastUsed: number
}

const entries = new Map<string, CachedSource>()

function nextClock(): number {
  clock = Math.max(clock + 1, Date.now())
  return clock
}

export function derivedCacheKey(sourceKey: string): string {
  return `${sourceKey}|${BUNDLE_BUILD_FINGERPRINT}`
}

export function derivedCacheOwner(cacheKey: string): string {
  return `derived:${cacheKey}`
}

/** The shared handle table every cached source shape lives in. */
export function derivedSourceTable(): HandleTable {
  return (cacheTable ??= new HandleTable())
}

function resolvedOf(entry: CachedSource, docId: string, name: string): ResolvedDerivedSource {
  return {
    docId,
    key: entry.sourceKey,
    name,
    lengthUnit: entry.lengthUnit,
    solids: entry.solids,
    table: derivedSourceTable(),
    threads: entry.threads,
  }
}

/** Look up one source by its closure key. A hit refreshes recency. */
export function derivedCacheGet(
  sourceKey: string,
  docId: string,
  name: string,
): ResolvedDerivedSource | undefined {
  const cacheKey = derivedCacheKey(sourceKey)
  const entry = entries.get(cacheKey)
  if (entry === undefined) return undefined
  entry.lastUsed = nextClock()
  return resolvedOf(entry, docId, name)
}

function evictUnpinned(pinned: ReadonlySet<string>): void {
  let totalBytes = 0
  for (const entry of entries.values()) totalBytes += entry.size
  if (entries.size <= maxEntries && totalBytes <= maxBytes) return
  const candidates = [...entries.values()]
    .filter(entry => !pinned.has(entry.cacheKey))
    .sort((a, b) => a.lastUsed - b.lastUsed || a.cacheKey.localeCompare(b.cacheKey))
  for (const entry of candidates) {
    if (entries.size <= maxEntries && totalBytes <= maxBytes) break
    entries.delete(entry.cacheKey)
    totalBytes -= entry.size
    try {
      derivedSourceTable().releaseOwner(derivedCacheOwner(entry.cacheKey))
    } catch {
      // A failing release only leaks until the worker's kernel is replaced.
    }
  }
}

/** Store one freshly built source. The caller already registered its copied
 *  shapes in `derivedSourceTable()` under `derivedCacheOwner(cacheKey)`. */
export function derivedCachePut(
  sourceKey: string,
  docId: string,
  lengthUnit: LengthUnit,
  solids: Record<string, PartSolid>,
  threads: readonly ThreadSiteData[],
  pinned: Iterable<string>,
): ResolvedDerivedSource {
  const cacheKey = derivedCacheKey(sourceKey)
  const previous = entries.get(cacheKey)
  if (previous !== undefined) {
    derivedSourceTable().releaseOwner(derivedCacheOwner(cacheKey))
    entries.delete(cacheKey)
  }
  const entry: CachedSource = {
    cacheKey,
    sourceKey,
    docId,
    lengthUnit,
    solids,
    threads,
    size: estimatePayloadBytes(solids),
    lastUsed: nextClock(),
  }
  entries.set(cacheKey, entry)
  const pinnedKeys = new Set([...pinned].map(derivedCacheKey))
  pinnedKeys.add(cacheKey)
  evictUnpinned(pinnedKeys)
  return resolvedOf(entry, docId, docId)
}

export function resetDerivedSourceCache(options: { dispose?: boolean } = {}): void {
  const table = cacheTable
  entries.clear()
  cacheTable = null
  clock = 0
  if (options.dispose === true && table !== null) {
    try {
      table.disposeAll()
    } catch {
      // A trap already dropped the heap; recovery drops the table reference.
    }
  }
}

/** @internal test-only: shrink or restore the cache limits. Null restores defaults. */
export function setDerivedSourceCacheLimitsForTest(
  limits: { maxEntries?: number; maxBytes?: number } | null,
): void {
  maxEntries = limits?.maxEntries ?? MAX_DERIVED_SOURCES
  maxBytes = limits?.maxBytes ?? MAX_DERIVED_SOURCE_BYTES
}

/** @internal test-only: the number of cached source builds. */
export function derivedSourceCacheSize(): number {
  return entries.size
}
