// IndexedDb-backed cache for DVP1 projections, keyed by the full cache key the
// host derives (request key, generation, DVP version, OCCT pin tag). It follows
// the bundle cache (`kernel/bundleCache.ts`): a separate database, a derived
// artefact that is never a document, an LRU clock refreshed on use, a per-source
// history bound, a byte budget with a source-count backstop, and the current
// refresh's working set pinned against eviction. A miss cold-projects; a wipe
// is harmless.
//
// One entry carries the raw DVP bytes and the resolution table of the same
// generation, so reopening a dimensioned drawing restores both without building
// the part (R10, "Resolutions persist with the projection").

import type { DrawingResolutionRow } from './engine'
import type { DrawingNote } from './status'
import { estimatePayloadBytes } from '@/utils/core/payloadSize'

const DB_NAME = 'oversolved-projections'
const DB_VERSION = 1
const STORE = 'projections'
const SOURCE_STORE = 'sources'
const META_STORE = 'meta'

/** Bumped when an entry changes meaning. A stale database is cleared on open;
 *  a projection is derivable, so a clear only costs a cold projection. Version
 *  2 added the per-view note (the approximation and seam findings) beside the
 *  bytes and the resolution table, so a reopen keeps the warning it showed.
 *  Version 3 renames the index clock to last_used and adds byte accounting for
 *  recency-on-use, pinned working sets and the byte budget. */
export const PROJECTION_CACHE_SCHEMA = 3

/** Distinct generations of one source kept. Three states is the bundle cache's
 *  history bound and enough for an undo of a couple of edits to hit. */
export const MAX_GENERATIONS_PER_SOURCE = 3

/** Source-count backstop: the byte budget below is the real storage bound, so
 *  many small sources fit while the count still bounds index overhead. */
export const MAX_PROJECTION_SOURCES = 128

/** Byte budget across all stored source generations. A 40-source drawing with
 *  one 1 KB view per source measured 40 KB of payload, far inside this budget;
 *  a few large multi-megabyte projections still fit without letting the derived
 *  cache grow without limit in IndexedDb. See knowledgebase.history.md. */
export const MAX_PROJECTION_BYTES = 16 * 1024 * 1024

// Production limits are constants; tests shrink them through the test seam so
// byte-budget eviction does not allocate multi-megabyte payloads.
let maxSources = MAX_PROJECTION_SOURCES
let maxBytes = MAX_PROJECTION_BYTES

export interface ProjectionCacheEntry {
  cacheKey: string
  source: string
  generation: string
  bytes: Uint8Array
  resolutions: DrawingResolutionRow[]
  note?: DrawingNote
}

export interface ProjectionCacheGetOptions {
  // Set false when a refresh batches its hits through projectionCacheTouch, so
  // the whole working set refreshes in one transaction instead of one per view.
  touch?: boolean
}

export interface ProjectionCachePutOptions {
  // Source ids in the current refresh's working set: none may be evicted by
  // this put. If they alone exceed the caps, the caps grow to hold them for the
  // refresh and the next unrelated put shrinks the cache back.
  pinned?: Iterable<string>
}

interface ProjectionRecord {
  key: string
  source: string
  generation: string
  bytes: Uint8Array
  resolutions: DrawingResolutionRow[]
  note?: DrawingNote
  // Estimated payload bytes of this record, kept so pruning a generation or
  // replacing a key can subtract exactly what leaves the source total.
  size?: number
  last_used: number
}

interface SourceIndex {
  source: string
  generations: string[]
  // Total estimated payload bytes of every projection record this source owns.
  bytes?: number
  last_used?: number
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

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

function estimateEntryBytes(entry: {
  cacheKey: string
  source: string
  generation: string
  bytes: Uint8Array
  resolutions: DrawingResolutionRow[]
  note?: DrawingNote
}): number {
  return estimatePayloadBytes({
    key: entry.cacheKey,
    source: entry.source,
    generation: entry.generation,
    bytes: entry.bytes,
    resolutions: entry.resolutions,
    ...(entry.note ? { note: entry.note } : {}),
  })
}

function recordSize(record: ProjectionRecord): number {
  return record.size ?? estimateEntryBytes({
    cacheKey: record.key,
    source: record.source,
    generation: record.generation,
    bytes: record.bytes,
    resolutions: record.resolutions,
    ...(record.note ? { note: record.note } : {}),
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

function toEntry(record: ProjectionRecord): ProjectionCacheEntry {
  return {
    cacheKey: record.key,
    source: record.source,
    generation: record.generation,
    bytes: new Uint8Array(record.bytes),
    resolutions: record.resolutions,
    ...(record.note ? { note: record.note } : {}),
  }
}

export async function projectionCacheGet(
  cacheKey: string,
  options: ProjectionCacheGetOptions = {},
): Promise<ProjectionCacheEntry | undefined> {
  const db = await openDb()
  if (options.touch === false) {
    const record = await prom(
      db.transaction(STORE, 'readonly').objectStore(STORE).get(cacheKey) as IDBRequest<ProjectionRecord | undefined>,
    )
    return record ? toEntry(record) : undefined
  }
  const tx = db.transaction([STORE, SOURCE_STORE], 'readwrite')
  const done = transactionDone(tx)
  const projections = tx.objectStore(STORE)
  const sources = tx.objectStore(SOURCE_STORE)
  const record = await prom(projections.get(cacheKey) as IDBRequest<ProjectionRecord | undefined>)
  if (!record) {
    await done
    return undefined
  }
  const now = nextClock()
  const touched = { ...record, last_used: now }
  await prom(projections.put(touched as ProjectionRecord))
  const existing = await prom(sources.get(record.source) as IDBRequest<SourceIndex | undefined>)
  if (existing) {
    await prom(sources.put({ ...existing, last_used: now } satisfies SourceIndex))
  } else {
    const size = recordSize(record)
    await prom(sources.put({
      source: record.source,
      generations: [record.generation],
      bytes: size,
      last_used: now,
    } satisfies SourceIndex))
  }
  await done
  return toEntry(touched)
}

// Batch recency refresh for a refresh's cache hits: one write transaction for
// every source read, rather than a readwrite transaction per projectionCacheGet.
export async function projectionCacheTouch(sourceIds: Iterable<string>): Promise<void> {
  const ids = [...new Set(sourceIds)]
  if (ids.length === 0) return
  const db = await openDb()
  const tx = db.transaction(SOURCE_STORE, 'readwrite')
  const done = transactionDone(tx)
  const sources = tx.objectStore(SOURCE_STORE)
  for (const id of ids) {
    const existing = await prom(sources.get(id) as IDBRequest<SourceIndex | undefined>)
    if (existing) await prom(sources.put({ ...existing, last_used: nextClock() } satisfies SourceIndex))
  }
  await done
}

export async function projectionCachePut(
  entry: ProjectionCacheEntry,
  options: ProjectionCachePutOptions = {},
): Promise<void> {
  const db = await openDb()
  const tx = db.transaction([STORE, SOURCE_STORE], 'readwrite')
  const done = transactionDone(tx)
  const projections = tx.objectStore(STORE)
  const sources = tx.objectStore(SOURCE_STORE)
  const written = nextClock()
  const size = estimateEntryBytes(entry)
  const previous = await prom(projections.get(entry.cacheKey) as IDBRequest<ProjectionRecord | undefined>)
  if (previous && previous.source !== entry.source) {
    const oldSource = await prom(sources.get(previous.source) as IDBRequest<SourceIndex | undefined>)
    if (oldSource) {
      await prom(sources.put({
        ...oldSource,
        bytes: Math.max(0, (oldSource.bytes ?? 0) - recordSize(previous)),
      } satisfies SourceIndex))
    }
  }
  await prom(projections.put({
    key: entry.cacheKey,
    source: entry.source,
    generation: entry.generation,
    bytes: new Uint8Array(entry.bytes),
    resolutions: entry.resolutions,
    ...(entry.note ? { note: entry.note } : {}),
    size,
    last_used: written,
  } satisfies ProjectionRecord))
  const existing = await prom(sources.get(entry.source) as IDBRequest<SourceIndex | undefined>)
  let bytes = Math.max(0, (existing?.bytes ?? 0) +
    size - (previous && previous.source === entry.source ? recordSize(previous) : 0))
  const generations = [...(existing?.generations ?? []).filter(g => g !== entry.generation), entry.generation]
  const evicted = generations.length > MAX_GENERATIONS_PER_SOURCE
    ? generations.splice(0, generations.length - MAX_GENERATIONS_PER_SOURCE)
    : []
  for (const generation of evicted) {
    bytes = Math.max(0, bytes - await deleteGeneration(projections, entry.source, generation))
  }
  await prom(sources.put({
    source: entry.source,
    generations,
    bytes,
    last_used: written,
  } satisfies SourceIndex))
  await evictBeyondLimits(sources, projections, entry.source, options.pinned)
  await done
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
): Promise<number> {
  let removed = 0
  await walkSource(projections, source, cursor => {
    const record = cursor.value as ProjectionRecord
    if (record.generation === generation) {
      removed += recordSize(record)
      cursor.delete()
    }
  })
  return removed
}

// Bound the cache across sources by the byte budget and source backstop, least
// recently used first out. Pinned sources (the current refresh's working set)
// and the source just written are never victims: if the working set alone
// exceeds a cap, the target grows to hold it for this refresh, and the next
// unrelated put (with no pinned set) shrinks the cache back as ordinary LRU.
async function evictBeyondLimits(
  sources: IDBObjectStore,
  projections: IDBObjectStore,
  keepSource: string,
  pinned?: Iterable<string>,
): Promise<void> {
  const rows = await prom(sources.getAll() as IDBRequest<SourceIndex[]>)
  const protectedIds = new Set(pinned ?? [])
  protectedIds.add(keepSource)
  let pinnedCount = 0
  let pinnedBytes = 0
  let totalBytes = 0
  for (const row of rows) {
    const bytes = row.bytes ?? 0
    totalBytes += bytes
    if (protectedIds.has(row.source)) {
      pinnedCount++
      pinnedBytes += bytes
    }
  }
  const targetCount = Math.max(maxSources, pinnedCount)
  const targetBytes = Math.max(maxBytes, pinnedBytes)
  if (rows.length <= targetCount && totalBytes <= targetBytes) return
  const candidates = rows
    .filter(row => !protectedIds.has(row.source))
    .sort((a, b) => (a.last_used ?? 0) - (b.last_used ?? 0) || (a.source < b.source ? -1 : 1))
  let count = rows.length
  for (const row of candidates) {
    if (count <= targetCount && totalBytes <= targetBytes) break
    for (const generation of row.generations) {
      await deleteGeneration(projections, row.source, generation)
    }
    await prom(sources.delete(row.source))
    count--
    totalBytes -= row.bytes ?? 0
  }
}

// Test seam: shrink the production limits so eviction tests stay tiny; null
// restores the defaults.
export function setProjectionCacheLimitsForTest(limits: { maxSources?: number; maxBytes?: number } | null): void {
  maxSources = limits?.maxSources ?? MAX_PROJECTION_SOURCES
  maxBytes = limits?.maxBytes ?? MAX_PROJECTION_BYTES
}

/** Test seam: drop the cached connection so the next open sees a fresh
 *  factory (fake-indexeddb resets between cases). */
export function resetProjectionCacheConnection(): void {
  dbPromise = null
}

/** The database this cache owns, for a test that predicates a schema bump by
 *  writing the meta row directly. */
export const PROJECTION_CACHE_DB = { name: DB_NAME, version: DB_VERSION, meta: META_STORE }
