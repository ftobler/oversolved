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
  put(key: string, entry: CachedAssemblyBuild): CachedAssemblyBuild {
    const previous = this.entries.get(key)
    if (previous !== undefined) {
      this.entries.delete(key)
      previous.table.disposeAll()
    }
    this.entries.set(key, entry)
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next()
      if (oldest.done) break
      const evicted = this.entries.get(oldest.value)
      this.entries.delete(oldest.value)
      evicted?.table.disposeAll()
    }
    return entry
  }

  // Return the cached build or run `build` once for a miss.
  getOrBuild(key: string, build: () => CachedAssemblyBuild): CachedAssemblyBuild {
    return this.get(key) ?? this.put(key, build())
  }

  // Drop every entry. `dispose` is false after a kernel trap: deleting handles
  // through a dead module would trap again, and the whole heap is gone anyway.
  clear(dispose = true): void {
    if (dispose) {
      for (const entry of this.entries.values()) entry.table.disposeAll()
    }
    this.entries.clear()
  }
}
