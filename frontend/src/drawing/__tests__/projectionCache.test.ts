// @vitest-environment node
// The projection cache is the bundle cache's design for DVP1 bytes: separate
// database, content-derived key, bounded history and sources, and a schema that
// clears rather than serves stale semantics.

import { beforeEach, describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import {
  MAX_GENERATIONS_PER_SOURCE,
  MAX_PROJECTION_SOURCES,
  PROJECTION_CACHE_DB,
  PROJECTION_CACHE_SCHEMA,
  projectionCacheGet,
  projectionCachePut,
  resetProjectionCacheConnection,
  type ProjectionCacheEntry,
} from '../projectionCache'

function freshDb(): void {
  globalThis.indexedDB = new IDBFactory()
  resetProjectionCacheConnection()
}

function entry(source: string, generation: string, key = `${source}:${generation}`): ProjectionCacheEntry {
  return {
    cacheKey: key,
    source,
    generation,
    bytes: Uint8Array.from([1, 2, 3, 4]),
    resolutions: [{ query: 'q', status: 'resolved', minted: 'q' }],
    note: { code: 'hidden-approximated', message: 'view 0: polygonal' },
  }
}

async function readRaw<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
  const db = await openRaw()
  return await new Promise<T | undefined>((resolve, reject) => {
    const request = db.transaction(store, 'readonly').objectStore(store).get(key)
    request.onsuccess = () => { db.close(); resolve(request.result as T | undefined) }
    request.onerror = () => { db.close(); reject(request.error) }
  })
}

async function rawCount(store: string): Promise<number> {
  const db = await openRaw()
  return await new Promise<number>((resolve, reject) => {
    const request = db.transaction(store, 'readonly').objectStore(store).count()
    request.onsuccess = () => { db.close(); resolve(request.result) }
    request.onerror = () => { db.close(); reject(request.error) }
  })
}

function openRaw(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(PROJECTION_CACHE_DB.name)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function writeMeta(value: number): Promise<void> {
  const db = await openRaw()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PROJECTION_CACHE_DB.meta, 'readwrite')
    tx.objectStore(PROJECTION_CACHE_DB.meta).put({ key: 'schema', value })
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); reject(tx.error) }
  })
}

describe('projection cache', () => {
  beforeEach(freshDb)

  it('stores the DVP bytes and the resolution table of one generation', async () => {
    await projectionCachePut(entry('part', 'g1'))
    const hit = await projectionCacheGet('part:g1')
    expect(hit).toBeDefined()
    expect([...hit!.bytes]).toEqual([1, 2, 3, 4])
    expect(hit!.resolutions).toEqual([{ query: 'q', status: 'resolved', minted: 'q' }])
    expect(hit!.note).toEqual({ code: 'hidden-approximated', message: 'view 0: polygonal' })
    expect(hit!.generation).toBe('g1')
  })

  it('keeps at most three generations of one source, oldest first out', async () => {
    for (let i = 1; i <= MAX_GENERATIONS_PER_SOURCE + 1; i++) {
      await projectionCachePut(entry('part', `g${i}`))
    }
    expect(await projectionCacheGet('part:g1')).toBeUndefined()
    for (let i = 2; i <= MAX_GENERATIONS_PER_SOURCE + 1; i++) {
      expect(await projectionCacheGet(`part:g${i}`)).toBeDefined()
    }
    expect(await rawCount('projections')).toBe(MAX_GENERATIONS_PER_SOURCE)
  })

  it('evicts the least recently written source beyond the global cap', async () => {
    for (let i = 0; i < MAX_PROJECTION_SOURCES; i++) {
      await projectionCachePut(entry(`part-${i}`, 'g1'))
    }
    // Rewriting the oldest source makes it the newest for LRU purposes.
    await projectionCachePut(entry('part-0', 'g1'))
    await projectionCachePut(entry('part-new', 'g1'))
    expect(await projectionCacheGet('part-0:g1')).toBeDefined()
    expect(await projectionCacheGet('part-1:g1')).toBeUndefined()
    expect(await projectionCacheGet('part-new:g1')).toBeDefined()
    expect(await rawCount('projections')).toBe(MAX_PROJECTION_SOURCES)
  })

  it('clears the database when the stored schema is not this build', async () => {
    await projectionCachePut(entry('part', 'g1'))
    await writeMeta(PROJECTION_CACHE_SCHEMA + 1)
    resetProjectionCacheConnection()
    expect(await projectionCacheGet('part:g1')).toBeUndefined()
    expect(await rawCount('projections')).toBe(0)
    // The cleared cache is immediately usable again under the current schema.
    await projectionCachePut(entry('part', 'g2'))
    expect(await projectionCacheGet('part:g2')).toBeDefined()
    expect(await readRaw(PROJECTION_CACHE_DB.meta, 'schema')).toEqual({
      key: 'schema',
      value: PROJECTION_CACHE_SCHEMA,
    })
  })
})
