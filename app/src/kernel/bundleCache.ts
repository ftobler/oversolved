// IndexedDb-backed cache for PartBundles, keyed by (doc_id, content_hash).
// A separate database from the document store, the bundle is a derivable
// artifact, not a document payload. A miss just triggers a cold rebuild via
// the OCC bundle builder worker; there is no invalidation API.
//
// The key is a content hash, not a revision (A11): a revision cannot express
// "the content is back to a state that was already built", which is exactly the
// undo case this re-key exists to win. The key is the recursive text-derived
// closureKey (workspace/docRefs.ts), so replacing a referenced STEP's bytes or
// editing a document reachable through the reference DAG also invalidates.
//
// Anchor ids are deterministic from an element's stable geom_hash
// (anchorIdFor, partBundle.ts), so a cold rebuild mints the same ids and mate
// refs survive a cache wipe with no remap chain at all.
//
// Eviction is least-recently-used across documents, where a hit refreshes use
// (not only a write), the current solve's working set is pinned so it can never
// evict itself, and the cap is a byte budget with the document count only as a
// backstop (see MAX_BUNDLE_BYTES / MAX_DOCS). Every index record keeps the last
// used clock and the estimated payload bytes; an older record's schema is wiped
// on open rather than migrated.

import { BUNDLE_BUILD_FINGERPRINT, BUNDLE_SCHEMA, type PartBundle } from './partBundle'
import { estimatePayloadBytes } from '@/utils/core/payloadSize'

const DB_NAME = 'oversolved-bundles'
// v3 made the key a content hash and the per-doc index insertion-ordered by
// key. v4 renames the index clock to last_used and adds the byte accounting
// (sizes / bytes) for the recency and byte-budget eviction rules. Bumping with
// no migration path for `bundles` is safe here specifically: a bundle is a
// derivable artifact, so wiping it just means the next lookup is a miss and
// cold-rebuilds, never wrong geometry.
const DB_VERSION = 4
const STORE = 'bundles'
const INDEX_STORE = 'latest'

// Distinct content states of a doc_id kept in the cache; older ones are pruned
// on put. N=3 bounds the history so a part under active edit cannot grow the
// cache without limit, while still retaining enough states for an undo of a
// couple of edits to hit.
const MAX_BUNDLES_PER_DOC = 3

// Document-count backstop: the byte budget below is the real storage bound, so
// small parts are not capped at a couple of dozen by count alone. 128 small
// bundles fit far inside the byte budget; the count only bounds the index and
// deletion overhead on a cache of tiny payloads.
export const MAX_DOCS = 128

// Byte budget for distinct payloads across documents. A 40-part assembly of
// small parts measured about 23 KB of synthetic bundle payload (568 bytes per
// part), far inside this budget; a few large multi-megabyte parts still fit
// without letting the derived cache grow without limit in IndexedDb. See the
// measurement in knowledgebase.history.md.
export const MAX_BUNDLE_BYTES = 16 * 1024 * 1024

// The production limits are constants; tests shrink them through the test seam
// below so byte-budget eviction does not have to allocate multi-megabyte
// payloads.
let maxDocs = MAX_DOCS
let maxBundleBytes = MAX_BUNDLE_BYTES

// Monotonic LRU clock. Date.now() alone would tie every put inside one fast
// fake-indexeddb test run (all ticks share a wall-clock instant), which would
// make LRU order fall back to doc_id instead of use order. Seeding from
// Date.now() keeps cross-page-load ordering intact, since a fresh session's
// first use always advances past the last session's.
let lastUsedClock = 0

function nextLastUsed(): number {
  lastUsedClock = Math.max(lastUsedClock + 1, Date.now())
  return lastUsedClock
}

// The per-doc insertion-ordered index. `keys` holds the content hashes, oldest
// first, at most MAX_BUNDLES_PER_DOC. `sizes` is parallel to `keys`, the
// estimated payload bytes of each stored record; `bytes` is their sum. A hash
// has no order, so recency is the insertion order, which is what makes an undo
// back to a recent state a hit.
interface DocIndex {
  doc_id: string
  keys: string[]
  sizes: number[]
  // When this doc was last written or read, for LRU eviction across docs.
  // Absent on a pre-v4 record; such a record is wiped on upgrade, and an
  // unexpected one sorts as the oldest.
  last_used?: number
  bytes?: number
}

interface CachedBundleRecord {
  key: string
  payload: PartBundle
  // Fingerprint of the code that built the bundle (see BUNDLE_BUILD_FINGERPRINT).
  // A record cached before fingerprints existed carries no built_by, which
  // reads back as a mismatch on get: a derivable artifact cold-rebuilds.
  built_by: string
}

export interface BundleCacheGetOptions {
  // Set false when a solve batches its hits through bundleCacheTouch, so one
  // transaction records the whole working set instead of one per part.
  touch?: boolean
}

export interface BundleCachePutOptions {
  // Doc ids in the current solve's closure: none of them may be evicted by
  // this put. If they alone exceed the caps, the caps grow to hold them for the
  // solve and the next unrelated put shrinks the cache back.
  pinned?: Iterable<string>
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  const cached = dbPromise
  if (cached) return cached
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = (event) => {
      const db = req.result
      if (event.oldVersion < DB_VERSION) {
        if (db.objectStoreNames.contains(STORE)) db.deleteObjectStore(STORE)
        if (db.objectStoreNames.contains(INDEX_STORE)) db.deleteObjectStore(INDEX_STORE)
      }
      db.createObjectStore(STORE, { keyPath: 'key' })
      db.createObjectStore(INDEX_STORE, { keyPath: 'doc_id' })
    }
    req.onblocked = () => {
      // A tab running older code holds the previous DB_VERSION open. Rejecting
      // unsticks the actor queue: the retry blocks again until that tab closes,
      // failing fast instead of silently hanging every assembly solve behind
      // the upgrade.
      reject(new Error(`open of '${DB_NAME}' v${DB_VERSION} blocked by another connection holding an older version`))
    }
    req.onsuccess = () => {
      const db = req.result
      // Yield to another tab's version upgrade instead of blocking it, and
      // drop the cached connection so the next use reopens at the new version.
      db.onversionchange = () => {
        db.close()
        if (dbPromise === opening) dbPromise = null
      }
      // A blocked open (onblocked already rejected this promise and cleared the
      // cached seam) can still settle onsuccess later, once the tab holding the
      // older version closes. That connection has no cached seam and would live
      // until the next version bump: close it so it never leaks.
      if (dbPromise !== opening) {
        db.close()
        return
      }
      resolve(db)
    }
    req.onerror = () => reject(req.error)
  })
  dbPromise = opening
  // Any rejection (including a synchronous open() throw, which never reaches
  // the request handlers above) must drop the cached seam so the next call
  // retries instead of replaying the failure for the rest of the session.
  opening.catch(() => {
    if (dbPromise === opening) dbPromise = null
  })
  return opening
}

function prom<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

async function store(name: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
  const db = await openDb()
  return db.transaction(name, mode).objectStore(name)
}

function bundleKey(doc_id: string, content_hash: string): string {
  return `${doc_id}@${content_hash}`
}

function validBundle(record: CachedBundleRecord | undefined): PartBundle | undefined {
  const bundle = record?.payload
  if (bundle && (bundle.schema !== BUNDLE_SCHEMA || record?.built_by !== BUNDLE_BUILD_FINGERPRINT)) {
    return undefined
  }
  return bundle
}

// A record whose schema does not match the current one carries stale semantics
// (older schemas: cylinder/cone/sphere/torus anchor axes read the surface
// normal instead of its axis) -- treat it as a miss so the caller does a cold
// rebuild instead of trusting a bundle that means something different now. A
// `built_by` mismatch means the record was built by different code (or before
// fingerprints existed); a bundle is a derivable artifact, so both degrade to a
// cold rebuild, never wrong geometry. A hit refreshes the doc's last_used so a
// stable part read every solve stays recent; a solver passes touch:false and
// batches that refresh through bundleCacheTouch.
export async function bundleCacheGet(
  doc_id: string,
  content_hash: string,
  options: BundleCacheGetOptions = {},
): Promise<PartBundle | undefined> {
  const key = bundleKey(doc_id, content_hash)
  if (options.touch === false) {
    const st = await store(STORE, 'readonly')
    const record = await prom(st.get(key) as IDBRequest<CachedBundleRecord | undefined>)
    return validBundle(record)
  }
  const db = await openDb()
  const tx = db.transaction([STORE, INDEX_STORE], 'readwrite')
  const done = transactionDone(tx)
  const bundles = tx.objectStore(STORE)
  const index = tx.objectStore(INDEX_STORE)
  const [record, existing] = await Promise.all([
    prom(bundles.get(key) as IDBRequest<CachedBundleRecord | undefined>),
    prom(index.get(doc_id) as IDBRequest<DocIndex | undefined>),
  ])
  const bundle = validBundle(record)
  if (bundle) {
    const now = nextLastUsed()
    if (existing) {
      await prom(index.put({ ...existing, last_used: now }))
    } else {
      const size = estimatePayloadBytes(bundle)
      await prom(index.put({
        doc_id,
        keys: [content_hash],
        sizes: [size],
        bytes: size,
        last_used: now,
      } satisfies DocIndex))
    }
  }
  await done
  return bundle
}

// Batch recency refresh for a solve's cache hits: one write transaction for
// every doc read, rather than a readwrite transaction per bundleCacheGet.
export async function bundleCacheTouch(doc_ids: Iterable<string>): Promise<void> {
  const ids = [...new Set(doc_ids)]
  if (ids.length === 0) return
  const db = await openDb()
  const tx = db.transaction(INDEX_STORE, 'readwrite')
  const done = transactionDone(tx)
  const index = tx.objectStore(INDEX_STORE)
  for (const doc_id of ids) {
    const existing = await prom(index.get(doc_id) as IDBRequest<DocIndex | undefined>)
    if (existing) await prom(index.put({ ...existing, last_used: nextLastUsed() }))
  }
  await done
}

async function storeBundleIndex(
  bundles: IDBObjectStore,
  index: IDBObjectStore,
  bundle: PartBundle,
  pinned?: Iterable<string>,
): Promise<void> {
  const size = estimatePayloadBytes(bundle)
  const existing = await prom(index.get(bundle.doc_id) as IDBRequest<DocIndex | undefined>)
  const keptKeys: string[] = []
  const keptSizes: number[] = []
  const existingKeys = existing?.keys ?? []
  const existingSizes = existing?.sizes ?? []
  for (let i = 0; i < existingKeys.length; i++) {
    if (existingKeys[i] === bundle.content_hash) continue
    keptKeys.push(existingKeys[i])
    keptSizes.push(existingSizes[i] ?? 0)
  }
  // Recency by insertion: an existing key moves to the newest end rather than
  // keeping its old slot, so the index always reads oldest-first.
  keptKeys.push(bundle.content_hash)
  keptSizes.push(size)
  const evictedKeys: string[] = []
  if (keptKeys.length > MAX_BUNDLES_PER_DOC) {
    const drop = keptKeys.length - MAX_BUNDLES_PER_DOC
    evictedKeys.push(...keptKeys.splice(0, drop))
    keptSizes.splice(0, drop)
  }
  for (const key of evictedKeys) {
    await prom(bundles.delete(bundleKey(bundle.doc_id, key)))
  }
  const bytes = keptSizes.reduce((sum, n) => sum + n, 0)
  await prom(index.put({
    doc_id: bundle.doc_id,
    keys: keptKeys,
    sizes: keptSizes,
    bytes,
    last_used: nextLastUsed(),
  } satisfies DocIndex))
  await evictBeyondLimits(bundles, index, bundle.doc_id, pinned)
}

export async function bundleCachePut(
  bundle: PartBundle,
  options: BundleCachePutOptions = {},
): Promise<void> {
  const db = await openDb()
  const tx = db.transaction([STORE, INDEX_STORE], 'readwrite')
  const done = transactionDone(tx)
  const bundles = tx.objectStore(STORE)
  const index = tx.objectStore(INDEX_STORE)

  await prom(bundles.put({
    key: bundleKey(bundle.doc_id, bundle.content_hash),
    payload: bundle,
    built_by: BUNDLE_BUILD_FINGERPRINT,
  }))
  await storeBundleIndex(bundles, index, bundle, options.pinned)
  await done
}

// A late relay salvage writes a finished build whose original solve timed out.
// It must never clobber a bundle a concurrent or later solve already cached.
// Unlike bundleCachePut this refuses to overwrite: the read of the existing key
// and the write run in one transaction, so there is no check-then-act window
// for a racing solve to slip its own write in between. Returns true when it
// wrote, false when the key was already present and the write was skipped.
export async function bundleCachePutIfAbsent(
  bundle: PartBundle,
  options: BundleCachePutOptions = {},
): Promise<boolean> {
  const db = await openDb()
  const tx = db.transaction([STORE, INDEX_STORE], 'readwrite')
  const done = transactionDone(tx)
  const bundles = tx.objectStore(STORE)
  const index = tx.objectStore(INDEX_STORE)

  const existing = await prom(bundles.getKey(bundleKey(bundle.doc_id, bundle.content_hash)) as IDBRequest<IDBValidKey | undefined>)
  if (existing !== undefined) {
    // Something already owns this key: the late salvage yields rather than
    // revert it. No write was issued, so the transaction simply commits empty.
    await done
    return false
  }

  await prom(bundles.put({
    key: bundleKey(bundle.doc_id, bundle.content_hash),
    payload: bundle,
    built_by: BUNDLE_BUILD_FINGERPRINT,
  }))
  await storeBundleIndex(bundles, index, bundle, options.pinned)
  await done
  return true
}

// Bound the cache across docs by the byte budget and document backstop, least
// recently used first out. Pinned docs (the current solve's working set) and
// the doc just written are never victims: if the working set alone exceeds a
// cap, the target grows to hold it for this solve, and the next unrelated put
// (with no pinned set) shrinks the cache back as ordinary LRU.
async function evictBeyondLimits(
  bundles: IDBObjectStore,
  index: IDBObjectStore,
  keepDocId: string,
  pinned?: Iterable<string>,
): Promise<void> {
  const records = await prom(index.getAll() as IDBRequest<DocIndex[]>)
  const protectedIds = new Set(pinned ?? [])
  protectedIds.add(keepDocId)
  let pinnedCount = 0
  let pinnedBytes = 0
  let totalBytes = 0
  for (const doc of records) {
    const bytes = doc.bytes ?? 0
    totalBytes += bytes
    if (protectedIds.has(doc.doc_id)) {
      pinnedCount++
      pinnedBytes += bytes
    }
  }
  const targetCount = Math.max(maxDocs, pinnedCount)
  const targetBytes = Math.max(maxBundleBytes, pinnedBytes)
  if (records.length <= targetCount && totalBytes <= targetBytes) return
  // Oldest last_used first; an unexpected pre-recency record sorts as oldest.
  // Ties break deterministically by doc_id.
  const candidates = records
    .filter(doc => !protectedIds.has(doc.doc_id))
    .sort((a, b) => (a.last_used ?? 0) - (b.last_used ?? 0) || (a.doc_id < b.doc_id ? -1 : 1))
  let count = records.length
  for (const doc of candidates) {
    if (count <= targetCount && totalBytes <= targetBytes) break
    for (const key of doc.keys) {
      await prom(bundles.delete(bundleKey(doc.doc_id, key)))
    }
    await prom(index.delete(doc.doc_id))
    count--
    totalBytes -= doc.bytes ?? 0
  }
}

// Agrees with bundleCacheGet's schema/fingerprint-mismatch-is-a-miss rule, so
// a caller cannot see `has() === true` and then `get() === undefined` for the
// same key.
export async function bundleCacheHas(doc_id: string, content_hash: string): Promise<boolean> {
  return (await bundleCacheGet(doc_id, content_hash)) !== undefined
}

// Test seam: shrink the production limits so eviction tests stay tiny; null
// restores the defaults.
export function setBundleCacheLimitsForTest(limits: { maxDocs?: number; maxBytes?: number } | null): void {
  maxDocs = limits?.maxDocs ?? MAX_DOCS
  maxBundleBytes = limits?.maxBytes ?? MAX_BUNDLE_BYTES
}

// Test seam: drop the cached connection so the next open picks up a fresh
// IndexedDB factory (needed when fake-indexeddb resets between test cases).
export function resetBundleDbConnection(): void {
  dbPromise = null
}
