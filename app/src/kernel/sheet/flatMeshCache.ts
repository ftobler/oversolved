/**
 * The flat mesh cache (spine, K7): the worker keeps a flat solid's tessellation
 * across repeated `flat_mesh` requests, keyed by the body's mesh revision and
 * the sheet's seed and model content.
 *
 * A K change re-recognizes without re-seating the body, so the mesh revision
 * alone cannot see it; the seed and model strings carry it. A cut changes the
 * revision. The cache is dropped with the build that supersedes it (the worker's
 * solve completion), so an edit never leaves a stale flat behind.
 */

import type { FlatMeshPayload } from './flatMesh'

/** The three inputs a flat mesh's identity depends on. */
export interface FlatMeshKeyParts {
  // The folded body's render token (kernel/meshRev.ts).
  meshRev: string
  // The user's seed, stable-stringified.
  seed: string
  // The recognized model, stable-stringified: a K change moves this even when
  // the solid did not move.
  model: string
}

/** A cheap, collision-resistant key. The inputs are already content strings;
 *  a 64-bit FNV-1a fold keeps a Map key short without hashing the model twice. */
export function flatMeshKey(parts: FlatMeshKeyParts): string {
  const text = `${parts.meshRev}\u0000${parts.seed}\u0000${parts.model}`
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i))
    hash = (hash * prime) & mask
  }
  return hash.toString(16)
}

export interface FlatMeshCacheEntry {
  key: string
  mesh: FlatMeshPayload
}

/** One entry per body: a new key replaces the old mesh, and a solve clears the
 *  whole map. */
export class FlatMeshCache {
  private readonly entries = new Map<string, FlatMeshCacheEntry>()

  /** The cached mesh for `key`, or a build with `key` stored under it. A throw
   *  from `build` stays a throw and caches nothing. */
  resolve(partId: string, key: string, build: () => FlatMeshPayload): FlatMeshPayload {
    const cached = this.entries.get(partId)
    if (cached !== undefined && cached.key === key) return cached.mesh
    const mesh = build()
    this.entries.set(partId, { key, mesh })
    return mesh
  }

  has(partId: string): boolean {
    return this.entries.has(partId)
  }

  clear(): void {
    this.entries.clear()
  }
}
