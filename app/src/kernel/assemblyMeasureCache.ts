// Bounded LRU of built part solids for assembly kernel measurements.
//
// The worker's assembly measure rebuilds only the leaf parts a selection names,
// but a second click on the same part must not pay the OCC build again. Each
// entry owns its own long-lived HandleTable: the placement copies and pick
// sub-shapes live in the per-call DisposeScope, while the built part solids stay
// here across calls. Eviction and an explicit clear dispose the table; a kernel
// trap drops the entries without disposing, because the heap is gone and every
// handle in the table points into it.
import { HandleTable } from './occ/handleTable'
import type { PartSolid } from './types3d'

export const ASSEMBLY_MEASURE_CACHE_CAPACITY = 8

export interface CachedMeasureSolid {
  partId: string
  solid: PartSolid
}

export interface CachedAssemblyBuild {
  table: HandleTable
  solids: CachedMeasureSolid[]
}

/**
 * The live solids of one built part, in the same order the solve response and
 * part bundle list their bodies: an entry with no shape contributes nothing, so
 * `partIndex` in an assembly pick stays a position in the rendered body list.
 */
export function liveMeasureSolids(store: Readonly<Record<string, PartSolid>>): CachedMeasureSolid[] {
  return Object.entries(store)
    .filter(([, solid]) => solid.shape != null)
    .map(([partId, solid]) => ({ partId, solid }))
}

export class AssemblyMeasureBuildCache {
  private readonly entries = new Map<string, CachedAssemblyBuild>()
  private readonly capacity: number

  constructor(capacity = ASSEMBLY_MEASURE_CACHE_CAPACITY) {
    this.capacity = capacity
  }

  get size(): number {
    return this.entries.size
  }

  get(key: string): CachedAssemblyBuild | undefined {
    const found = this.entries.get(key)
    if (found === undefined) return undefined
    // Refresh the LRU order on a hit.
    this.entries.delete(key)
    this.entries.set(key, found)
    return found
  }

  // Store one entry, refreshing an existing key, and dispose the evicted ones.
  // Keys in `pinned` are in use by the current request, so they are never
  // evicted mid-request; `trim` brings the cache back to capacity afterwards.
  put(key: string, entry: CachedAssemblyBuild, pinned?: ReadonlySet<string>): CachedAssemblyBuild {
    const previous = this.entries.get(key)
    if (previous !== undefined) {
      this.entries.delete(key)
      previous.table.disposeAll()
    }
    this.entries.set(key, entry)
    this.evict(pinned)
    return entry
  }

  private evict(pinned?: ReadonlySet<string>): void {
    while (this.entries.size > this.capacity) {
      let oldestKey: string | undefined
      for (const candidate of this.entries.keys()) {
        if (!pinned?.has(candidate)) {
          oldestKey = candidate
          break
        }
      }
      if (oldestKey === undefined) break
      const evicted = this.entries.get(oldestKey)
      this.entries.delete(oldestKey)
      evicted?.table.disposeAll()
    }
  }

  // Return the cached build or run `build` once for a miss.
  getOrBuild(
    key: string,
    build: () => CachedAssemblyBuild,
    pinned?: ReadonlySet<string>,
  ): CachedAssemblyBuild {
    return this.get(key) ?? this.put(key, build(), pinned)
  }

  // Drop entries over capacity once a request no longer pins any of them.
  trim(): void {
    this.evict()
  }

  // Drop every entry. `dispose` is false after a kernel trap: deleting handles
  // through a dead module would trap again, and the whole heap is gone anyway.
  clear(dispose = true): void {
    if (dispose) {
      for (const entry of this.entries.values()) entry.table.disposeAll()
    }
    this.entries.clear()
  }

  // Live handles across every cached entry's long-lived table (diagnostics).
  liveHandleCount(): number {
    let count = 0
    for (const entry of this.entries.values()) count += entry.table.liveCount()
    return count
  }
}
