// IndexedDB-backed cache for DVP1 projections, keyed by the full cache key the
// host derives (request key, generation, DVP version, OCCT pin tag). It follows
// the bundle cache (`kernel/bundleCache.ts`): a separate database, a derived
// artefact that is never a document, an LRU clock, a per-source history bound
// and a global source bound. A miss cold-projects; a wipe is harmless.
//
// One entry carries the raw DVP bytes and the resolution table of the same
// generation, so reopening a dimensioned drawing restores both without building
// the part (R10, "Resolutions persist with the projection").

import type { DrawingResolutionRow } from './engine'

const DB_NAME = 'oversolved-projections'
const DB_VERSION = 1
const STORE = 'projections'
const SOURCE_STORE = 'sources'
const META_STORE = 'meta'

/** Bumped when an entry changes meaning. A stale database is cleared on open;
 *  a projection is derivable, so a clear only costs a cold projection. */
export const PROJECTION_CACHE_SCHEMA = 1

/** Distinct generations of one source kept. Three states is the bundle cache's
 *  history bound and enough for an undo of a couple of edits to hit. */
export const MAX_GENERATIONS_PER_SOURCE = 3

/** Distinct sources the cache holds. Bounds a library that opens many parts. */
export const MAX_PROJECTION_SOURCES = 32

export interface ProjectionCacheEntry {
  cacheKey: string
  source: string
  generation: string
  bytes: Uint8Array
  resolutions: DrawingResolutionRow[]
}

interface ProjectionRecord {
  key: string
  source: string
  generation: string
  bytes: Uint8Array
  resolutions: DrawingResolutionRow[]
  last_written: number
}

interface SourceIndex {
  source: string
  generations: string[]
  last_written: number
}

let clock = 0

function nextClock(): number {
  clock = Math.max(clock + 1, Date.now())
  return clock
}

let dbPromise: Promise<IDBDatabase> | null = null

function prom<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** Lazily drop a database whose schema row is not this build's, in one
 *  transaction, then stamp the current schema. */
async function ensureSchema(db: IDBDatabase): Promise<void> {
  const meta = db.transaction(META_STORE, 'readonly').objectStore(META_STORE)
  const row = await prom(meta.get('schema') as IDBRequest<{ key: string; value: number } | undefined>)
  if (row?.value === PROJECTION_CACHE_SCHEMA) return
  const tx = db.transaction([STORE, SOURCE_STORE, META_STORE], 'readwrite')
  tx.objectStore(STORE).clear()
  tx.objectStore(SOURCE_STORE).clear()
  tx.objectStore(META_STORE).put({ key: 'schema', value: PROJECTION_CACHE_SCHEMA })
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

function openDb(): Promise<IDBDatabase> {
  const cached = dbPromise
  if (cached) return cached
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = event => {
      const db = request.result
      if (event.oldVersion < DB_VERSION) {
        for (const name of [STORE, SOURCE_STORE, META_STORE]) {
          if (db.objectStoreNames.contains(name)) db.deleteObjectStore(name)
        }
      }
      const projections = db.createObjectStore(STORE, { keyPath: 'key' })
      projections.createIndex('by_source', 'source')
      db.createObjectStore(SOURCE_STORE, { keyPath: 'source' })
      db.createObjectStore(META_STORE, { keyPath: 'key' })
    }
    request.onblocked = () => {
      reject(new Error(`open of '${DB_NAME}' v${DB_VERSION} blocked by another connection`))
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        if (dbPromise === opening) dbPromise = null
      }
      if (dbPromise !== opening) {
        db.close()
        return
      }
      void ensureSchema(db).then(
        () => resolve(db),
        error => {
          db.close()
          if (dbPromise === opening) dbPromise = null
          reject(error)
        },
      )
    }
  })
  dbPromise = opening
  opening.catch(() => {
    if (dbPromise === opening) dbPromise = null
  })
  return opening
}

export async function projectionCacheGet(cacheKey: string): Promise<ProjectionCacheEntry | undefined> {
  const db = await openDb()
  const record = await prom(
    db.transaction(STORE, 'readonly').objectStore(STORE).get(cacheKey) as IDBRequest<ProjectionRecord | undefined>,
  )
  if (!record) return undefined
  return {
    cacheKey: record.key,
    source: record.source,
    generation: record.generation,
    bytes: new Uint8Array(record.bytes),
    resolutions: record.resolutions,
  }
}

export async function projectionCachePut(entry: ProjectionCacheEntry): Promise<void> {
  const db = await openDb()
  const tx = db.transaction([STORE, SOURCE_STORE], 'readwrite')
  const projections = tx.objectStore(STORE)
  const sources = tx.objectStore(SOURCE_STORE)
  const written = nextClock()
  await prom(projections.put({
    key: entry.cacheKey,
    source: entry.source,
    generation: entry.generation,
    bytes: new Uint8Array(entry.bytes),
    resolutions: entry.resolutions,
    last_written: written,
  } satisfies ProjectionRecord))
  const existing = await prom(sources.get(entry.source) as IDBRequest<SourceIndex | undefined>)
  const generations = [...(existing?.generations ?? []).filter(g => g !== entry.generation), entry.generation]
  const evicted = generations.length > MAX_GENERATIONS_PER_SOURCE
    ? generations.splice(0, generations.length - MAX_GENERATIONS_PER_SOURCE)
    : []
  for (const generation of evicted) await deleteGeneration(projections, entry.source, generation)
  await prom(sources.put({ source: entry.source, generations, last_written: written } satisfies SourceIndex))
  await evictBeyondMaxSources(sources, projections, entry.source)
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

function walkSource(
  projections: IDBObjectStore,
  source: string,
  visit: (cursor: IDBCursorWithValue) => void,
): Promise<void> {
  const range = IDBKeyRange.only(source)
  return new Promise<void>((resolve, reject) => {
    const request = projections.index('by_source').openCursor(range)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        resolve()
        return
      }
      visit(cursor)
      cursor.continue()
    }
  })
}

async function deleteGeneration(
  projections: IDBObjectStore,
  source: string,
  generation: string,
): Promise<void> {
  await walkSource(projections, source, cursor => {
    const record = cursor.value as ProjectionRecord
    if (record.generation === generation) cursor.delete()
  })
}

async function evictBeyondMaxSources(
  sources: IDBObjectStore,
  projections: IDBObjectStore,
  keepSource: string,
): Promise<void> {
  const rows = await prom(sources.getAll() as IDBRequest<SourceIndex[]>)
  if (rows.length <= MAX_PROJECTION_SOURCES) return
  rows.sort((a, b) => (a.last_written ?? 0) - (b.last_written ?? 0) || (a.source < b.source ? -1 : 1))
  let evicted = 0
  const target = rows.length - MAX_PROJECTION_SOURCES
  for (const row of rows) {
    if (evicted >= target) break
    if (row.source === keepSource) continue
    for (const generation of row.generations) await deleteGeneration(projections, row.source, generation)
    sources.delete(row.source)
    evicted++
  }
}

/** Drop one source's entries (a missing or unreadable source is no cache). */
export async function projectionCacheForgetSource(source: string): Promise<void> {
  const db = await openDb()
  const tx = db.transaction([STORE, SOURCE_STORE], 'readwrite')
  await walkSource(tx.objectStore(STORE), source, cursor => cursor.delete())
  tx.objectStore(SOURCE_STORE).delete(source)
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

/** Test seam: drop the cached connection so the next open sees a fresh
 *  factory (fake-indexeddb resets between cases). */
export function resetProjectionCacheConnection(): void {
  dbPromise = null
}

/** The database this cache owns, for a test that predicates a schema bump by
 *  writing the meta row directly. */
export const PROJECTION_CACHE_DB = { name: DB_NAME, version: DB_VERSION, meta: META_STORE }
