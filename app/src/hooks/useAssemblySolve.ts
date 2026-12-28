// Main-thread driver for the assembly mate solve. Registers the relay handlers
// the anchor solver worker needs (it cannot reach the document store or OCC
// itself), turns an AssemblyDoc into a solveAssembly request, and pushes the
// solved transforms + bodies into assemblyStore.
//
// One solve per request, coalesced: a re-solve asked for while another is in
// flight queues exactly one follow-up rather than stacking. Mate edits and
// pointer-up drags both land here (Stage 6d), so a burst never fans out into a
// pile of redundant OCC-free solves.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { AssemblyDoc } from '@/types/cad'
import { docLoadErrorMessage, loadPartDocText } from '@/persistence/docSchema'
import { useAssemblyStore, type SolveReason } from '@/stores/assemblyStore'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { refsInSpec } from '@/workspace/docRefs'
import { deriveEdgesOf, workspaceDeriveClosure } from '@/workspace/deriveSources'
import { buildEntityMateRefs, buildEntityRevealRefs, toPartResults, toEdgeCurves, toEntityFacts, toThreadFaces } from '@/utils/assemblyBodies'
import { buildAnchorTable } from '@/utils/anchorGizmos'
import { poseAnchorTable } from '@/kernel/anchorPose'
import { buildPickParts } from '@/utils/assemblyPick'
import { setRelayHandlers, clearRelayHandlers, solveAssemblyViaWorker, cancelAssemblySolver } from '@/kernel/worker/anchorSolverClient'
import { buildBundleViaWorker } from '@/kernel/worker/solverClient'
import { fileIdsMissingFromWorker } from '@/kernel/worker/workerFiles'
import { getFileRegistry } from '@/persistence/fileRegistry'
import { ownWorkspaceStoreRevision, workspaceStoreRevision } from '@/workspace/storeEvents'
import { partSpecs, mateSpecs } from '@/utils/assemblySolveInput'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import { extractErrorMessage } from '@/kernel/errors'
import { findInstance, partInstances } from '@/utils/assemblyMutations'
import { assemblyHashes, workspaceAssemblySource } from '@/kernel/assemblyGraph'
import { createCompositeMemo, resolveSubassemblyBundles } from '@/kernel/assemblyComposite'
import type { EntryMeta } from '@/workspace/types'
import { liveDrag, sameManipulation } from '@/utils/partManipulation'
import { useSolverStore } from '@/stores/solverStore'

// A failure the user walked into is not an error to toast: a cancel kills the
// in-flight solve deliberately, and a watchdog timeout is the same drop of a
// presumed-stuck worker as the part path (`useSolver`'s benign set). A worker
// trap and its cooldown backoff are infrastructure noise too -- the console
// error already surfaced the crash, and every request inside the backoff window
// rejects with the backoff string purely by design -- so both the anchor and the
// OCC worker crash strings are benign, matching `BENIGN_SOLVE_FAILURES`.
// Everything else is a real failure the user should see.
const BENIGN_ASSEMBLY_FAILURES = new Set([
  'assembly solve cancelled',
  'anchor solver timed out',
  'anchor solver worker crashed',
  'anchor solver worker crashed (backoff)',
  'solver worker crashed',
  'solver worker crashed (backoff)',
])

// A worker that died or was given up on, as the whole solve's failure or as one
// part's. A user cancel is not one of these: it must not come back by itself.
const lostWorker = (reason: string | undefined): boolean =>
  reason !== undefined && /worker crashed|timed out/.test(reason)

// A live drag tick carries the per-mate and per-part marks only. Withholding the
// overall verdict (and its error) keeps a per-frame overconstrained from
// flickering the toast; the pointer-up full solve owns the real verdict.
// A live tick measures no per-part freedom either, so it carries the previous
// full solve's: the free dots must not blink and the triad under the cursor
// must not vanish mid-drag.
export function liveStatus(
  status: AssemblySolveStatus | undefined,
  previous: AssemblySolveStatus | null,
): AssemblySolveStatus | null {
  if (!status) return null
  return { ...status, verdict: 'none', error: undefined, freeDof: previous?.freeDof }
}

// The doc-to-solve adapter lives in utils/assemblySolveInput.ts so the headless
// session reads the same one; re-exported here for the existing callers.
export { partSpecs, mateSpecs } from '@/utils/assemblySolveInput'

// The identity the burst cache is keyed to: the uuid plus the workspace store
// revision, which bumps on every working-copy write. A mid-burst edit therefore
// invalidates the cached hash map, so the next non-live solve re-fetches instead
// of committing against a pre-edit bundle. The part list itself is stable across
// a drag, so a live tick reuses the last full solve's map regardless.
function hashCacheKey(uuid: string, revision: number): string {
  return `${uuid}|${revision}`
}

export interface WorkspaceSolveIndex {
  // Doc id -> bundle key, recursively covering parts and sub-assemblies.
  hashes: Record<string, string>
  // Every document id the closure walk visited; pinned in the bundle cache for
  // the solve so the working set never evicts itself.
  docIds: string[]
  // The entry list is what decides part vs assembly for the recursive walk, so
  // it travels with the hashes instead of being fetched a second time.
  entries: EntryMeta[]
}

/**
 * The content-hash keys per referenced document, the bundle cache's
 * invalidation signal. The instance's recorded `doc_rev` is only placement
 * provenance; the current content comes from the open workspace session, and
 * every document keys on its recursive text-derived closure. A sub-assembly
 * keys on its children, so a deep edit invalidates every ancestor.
 *
 * A document whose key is unknown (a missing, trashed, unparsable or cyclic
 * reference) is omitted, which bypasses the cache for it rather than ever
 * risking a stale hit.
 */
export async function currentWorkspaceIndex(doc: AssemblyDoc): Promise<WorkspaceSolveIndex> {
  const session = useWorkspaceSessionStore.getState().session
  if (!session) return { hashes: {}, docIds: [], entries: [] }
  try {
    const entries = await session.listEntries()
    const graph = workspaceAssemblySource(entries, id => session.readEntry(id))
    const { hashes, docIds } = await assemblyHashes(partInstances(doc), graph)
    return { hashes, docIds, entries }
  } catch {
    // Store unreachable: no hashes means every document bypasses the cache and
    // cold-rebuilds uncached. Never fall back to a revision key.
    return { hashes: {}, docIds: [], entries: [] }
  }
}

export async function currentHashes(doc: AssemblyDoc): Promise<Record<string, string>> {
  return (await currentWorkspaceIndex(doc)).hashes
}

// The content of every document the assembly reaches, as one comparable mark per
// id, or null when the workspace could not be read. The entry's own content hash
// rides beside the bundle key, because a document with an unresolvable reference
// has no key and an edit to it would otherwise compare equal.
function contentMarks(doc: AssemblyDoc, index: WorkspaceSolveIndex): ReadonlyMap<string, string> | null {
  if (index.docIds.length === 0 && partInstances(doc).length > 0) return null
  const own = new Map(index.entries.map(entry => [entry.id, entry.contentHash]))
  return new Map(index.docIds.map(id => [id, `${index.hashes[id] ?? ''}|${own.get(id) ?? ''}`]))
}

export function useAssemblySolve(
  uuid: string,
  doc: AssemblyDoc | null,
  { onFirstSolve }: { onFirstSolve?: () => void } = {},
) {
  const docRef = useRef<AssemblyDoc | null>(doc)
  docRef.current = doc
  // The part editor's useSolver hook point, mirrored for the assembly: the
  // editor thumbnails its scene the first time there is one. Held in a ref
  // rather than folded into runSolve's deps, because runSolve's identity drives
  // the solve effect -- a caller re-rendering with a fresh closure would
  // otherwise start a second solve for every render.
  const onFirstSolveRef = useRef(onFirstSolve)
  onFirstSolveRef.current = onFirstSolve
  const firstSolveDone = useRef(false)
  const inFlight = useRef(false)
  const queued = useRef(false)
  // Staleness token, the assembly counterpart of useSolver's requestIdRef: a
  // solve captures the version when it starts and drops its result if a newer
  // request bumped it meanwhile. The assembly worker protocol carries no token,
  // so the guard lives here on the main thread against a local counter.
  const solveVersion = useRef(0)
  // True while the solve in flight is a live drag tick, which a further move of
  // the same drag must not void (see requestSolve).
  const liveInFlight = useRef(false)
  // A full solve was asked for and none has finished since.
  const fullPending = useRef(false)
  // A live tick ran in the place of a pending full solve. It refreshes neither
  // the anchors nor the pick geometry, so the solve is made up for when the drag
  // ends. A click that only opens and closes a drag leaves the pending one alone.
  const fullOwed = useRef(false)
  // Cached under the identity the hashes were computed for (see hashCacheKey),
  // so a coalesced burst reuses the map. A doc swap or a mid-burst edit that
  // bumped the workspace revision changes the key, so the next run re-fetches
  // instead of committing against a pre-edit bundle.
  const burstHashes = useRef<{ key: string; index: WorkspaceSolveIndex } | null>(null)
  // Set by rebuild(), consumed by the next full solve it produced: the run sends
  // an empty hash map, which is the wire's cold signal (every part bypasses the
  // bundle cache). One-shot so ordinary solves return to cache hits.
  const coldNext = useRef(false)
  // The hash map from the last solve, with the key it was computed for. A live
  // drag tick reuses it only while the key still matches: no part is edited
  // mid-drag (applyUndoRedo clears the drag), and re-listing entries per tick is
  // the exact cost this cache avoids. Keyed on this tab's own writes: a change
  // from another tab found mid-drag must not rebuild parts under the pointer,
  // and the full solve it asks for runs when the drag ends.
  const lastHashes = useRef<{ key: string; index: WorkspaceSolveIndex } | null>(null)
  // The content the last full solve read, which referencesChanged compares with.
  // Null until one has read any; null marks are content nobody knows, because the
  // read failed or a worker was lost over it, and the next store move solves.
  const solvedContent = useRef<{ marks: ReadonlyMap<string, string> | null } | null>(null)
  // One LRU for this editor's rigid sub-assemblies. A remount gets a fresh one
  // so a long-lived tab does not accumulate every assembly it ever opened.
  const compositeMemoRef = useRef(createCompositeMemo())
  // The assembly id the current render is solving for. The solve drain aborts
  // when it changes, so an old IIFE cannot keep solving against an abandoned doc.
  // Kept current in the render body so the abort check never sees a lagging uuid
  // even if the drain resumes before the effect below runs its change branch.
  const uuidRef = useRef(uuid)
  uuidRef.current = uuid
  // The uuid the solve effect last processed; the change branch compares against
  // this rather than uuidRef, whose render-body write would hide the change.
  const seenUuidRef = useRef(uuid)
  // Monotonic drain id. The drain that starts it owns the in-flight slot, and
  // only the LATEST drain may release it: on a uuid round-trip (asm-1 ->
  // asm-2 -> asm-1) a stranded drain's uuid matches the current one again, so
  // uuid equality alone cannot prove ownership.
  const drainSeq = useRef(0)
  // A solve is requested by bumping a token, never by calling runSolve inline:
  // callers ask for it in the same event that mutates the doc (a drag commit
  // writes the transform, then re-solves), and the mutated doc only reaches
  // docRef on the next render. Reading it from an effect keeps the solve from
  // running against the pose the user just moved away from.
  const [solveToken, setSolveToken] = useState(0)

  useEffect(() => {
    setRelayHandlers({
      partDocContent: async (doc_id) => {
        // The workspace session is the only resolver: a doc_id that is not a
        // live document entry in this workspace refuses by name instead of
        // falling through to a library-wide load (the C2 hole P3 closes).
        const session = useWorkspaceSessionStore.getState().session
        if (!session) throw new Error('No workspace is open')
        const entry = await session.readEntry(doc_id)
        if (entry.kind !== 'document') throw new Error(`Not a part document: ${doc_id}`)
        // The same loader the part editor reads through, so a legacy singular
        // transform `body` reaches the OCC worker as the plural `bodies` it
        // reads and a broken bundle part fails by field instead of solving
        // against a half-parsed spec.
        const loaded = loadPartDocText(entry.text ?? '', { name: entry.name })
        if (!loaded.ok) throw new Error(docLoadErrorMessage(loaded.error))
        return loaded.doc
      },
      // Stamp the doc id onto the bundle spec: the raw PartDoc YAML carries no
      // id, and solveLocally's cache-reset guard keys on spec.id. Without it,
      // bundle builds of different docs share one checkpoint slot and a bundle
      // build evicts the part editor's incremental cache.
      //
      // The spec the anchor worker holds is reference-only; the bytes are
      // resolved HERE, on the main thread, so no byte payload ever crosses the
      // anchor worker. The OCC bundle worker receives them directly. The
      // session resolves a workspace entry first and C1's flat registry second,
      // so a STEP just staged by an import still reaches the worker before the
      // workspace has adopted it.
      buildBundle: async (doc_id, content_hash, spec) => {
        const session = useWorkspaceSessionStore.getState().session
        let derivedSources: import('@/kernel/derivedSourceTypes').DerivedSourceRequest[] | undefined
        let closureFileIds: string[] = []
        if (session && deriveEdgesOf(spec).length > 0) {
          try {
            const entries = await session.listEntries()
            const name = entries.find(entry => entry.id === doc_id)?.name ?? doc_id
            const closure = await workspaceDeriveClosure(
              spec, doc_id, name, entries, id => session.readEntry(id),
            )
            if (closure.sources.length > 0) derivedSources = closure.sources
            closureFileIds = closure.fileIds
          } catch {
            // A list/read failure leaves the closure empty: the derive goes
            // red on the host part instead of hiding the workspace failure.
          }
        }
        const allFileIds = [...new Set([...refsInSpec(spec).files, ...closureFileIds])]
        const fileIds = fileIdsMissingFromWorker(allFileIds)
        let files: Record<string, Uint8Array> | undefined
        if (fileIds.length) {
          files = {}
          for (const id of fileIds) {
            const bytes = session
              ? await session.resolveFile(id)
              : await getFileRegistry().getBytes(id)
            if (bytes) files[id] = bytes
          }
        }
        return derivedSources !== undefined
          ? buildBundleViaWorker({ ...spec, id: doc_id }, doc_id, content_hash, files, derivedSources)
          : buildBundleViaWorker({ ...spec, id: doc_id }, doc_id, content_hash, files)
      },
    })
    // Surface the cancel through the single-slot solver overlay (the assembly
    // editor mounts LoadingOverlay, which reads this slot). The part hook
    // (`useSolver`) and this hook never co-mount - they live on different
    // pages - so the shared `onCancelSolve` slot is safe to claim here.
    useSolverStore.getState().setOnCancelSolve(() => {
      cancelAssemblySolver()
    })
    // The client slot is single-consumer: unregister on unmount so a stale
    // worker's relay requests no-op instead of being serviced by this (now
    // dead) component's handlers.
    return () => {
      clearRelayHandlers()
      useSolverStore.getState().setOnCancelSolve(null)
    }
  }, [])

  const runSolve = useCallback(async () => {
    const version = solveVersion.current
    const current = docRef.current
    if (!current) return
    const store = useAssemblyStore.getState()
    // A manipulation whose handle names no instance in the current doc is residue
    // from an earlier document (a load raced the drag). Route it back to the
    // ordinary full solve instead of taking the live-drag path against geometry
    // it does not refer to; the error path below then surfaces like any other
    // full-solve failure instead of being swallowed as a quiet live tick.
    let manip = store.manipulation
    if (manip !== null && !findInstance(current, manip.handle)) {
      useAssemblyStore.setState({ manipulation: null, gizmoDrag: null })
      manip = null
    }
    // A drag in progress means a live tick, solved subject to every mate.
    // Read fresh each run so the final run after pointer-up (manipulation
    // cleared) is an ordinary full solve.
    const live = manip !== null
    liveInFlight.current = live
    if (live && fullPending.current) fullOwed.current = true
    if (!live) {
      // Mirror into the solver store so LoadingOverlay (mounted in the assembly
      // editor) renders the spinner and cancel button for the full solve; the
      // overlay only reads the solver store.
      useSolverStore.getState().setIsSolving(true)
    } else {
      // A drag is on screen: the spinner must not cover the dragged scene. A
      // solve this live tick superseded skipped its own clear (the version
      // guard in the finally below), so re-arm the mirror off here rather than
      // leave it up for the whole drag.
      useSolverStore.getState().setIsSolving(false)
    }
    try {
      const parts = partSpecs(current)
      const mates = mateSpecs(current)
      // A body grab asks for a point of the grabbed part, a triad drag for a
      // pose of it. The request lives in its objective field, not in the solved
      // `current` the render and commit read, so a tick the mates refuse cannot
      // collapse the next request onto the held pose. The part is NOT pinned:
      // its own mates stay in the solve, so it comes back rigid, never stretched
      // toward a pointer the mates cannot reach.
      const drag = manip ? liveDrag(manip, store.settledPoses()) : undefined
      // Hashes are stable across a drag burst; a live tick reuses the last
      // solve's map only while the uuid and the workspace revision still match,
      // so a doc swap or a mid-burst edit invalidates rather than feeding stale
      // keys into the bundle cache.
      const key = hashCacheKey(uuid, workspaceStoreRevision())
      const liveKey = hashCacheKey(uuid, ownWorkspaceStoreRevision())
      // A rebuild sends an empty hash map: every part misses the bundle cache and
      // cold-rebuilds from its current document. Only the run the rebuild's own
      // request produced may consume the flag. A run the rebuild superseded is
      // stale and leaves it to its coalesced trailing solve, which is the one
      // that commits. A live drag tick never takes the cold path.
      const cold = !live && coldNext.current && version === solveVersion.current
      let index: WorkspaceSolveIndex
      if (cold) {
        coldNext.current = false
        // Skip both hash caches for this run, so a later live tick cannot reuse
        // the empty map as if it were the last solve's content hashes. The
        // previous entry list still travels when there is one: it is what tells
        // a sub-assembly from a part, and re-listing the workspace is the cost a
        // rebuild tries not to pay. A rebuild with no prior solve has no list
        // yet, so it fetches one once; without it a sub-assembly would be
        // classified as a part and fail red on the user's first action.
        burstHashes.current = null
        if (lastHashes.current) {
          index = { hashes: {}, docIds: lastHashes.current.index.docIds, entries: lastHashes.current.index.entries }
          // This run reads no hashes, so the solve before it still says what
          // content is on screen.
          solvedContent.current ??= { marks: null }
        } else {
          const read = await currentWorkspaceIndex(current)
          solvedContent.current = { marks: contentMarks(current, read) }
          index = { ...read, hashes: {} }
        }
        lastHashes.current = null
      } else if (live && lastHashes.current?.key === liveKey) {
        index = lastHashes.current.index
      } else {
        if (!burstHashes.current || burstHashes.current.key !== key) {
          burstHashes.current = { key, index: await currentWorkspaceIndex(current) }
        }
        index = burstHashes.current.index
        lastHashes.current = { key: liveKey, index }
        // Recorded as soon as it is read, not when the solve lands: a change
        // found while this solve runs is compared with what it is working from.
        if (!live) solvedContent.current = { marks: contentMarks(current, index) }
      }
      const hashes = index.hashes
      // Resolve every rigid sub-assembly before the parent. The child solve is
      // the ordinary worker solve over the child document; the composite is
      // memoised by its recursive key, so a drag burst reuses it and a deep
      // edit misses by construction.
      const session = useWorkspaceSessionStore.getState().session
      const graph = session
        ? workspaceAssemblySource(index.entries, id => session.readEntry(id))
        : null
      const resolutionStart = performance.now()
      const resolution = graph
        ? await resolveSubassemblyBundles(current, {
          kindOf: (docId) => {
            const entry = graph.entry(docId)
            if (!entry || entry.trashed) return undefined
            return entry.kind === 'assembly' ? 'assembly' : 'part'
          },
          readAssembly: graph.readAssembly,
          contentHashOf: docId => graph.entry(docId)?.contentHash,
          // A failure reason is row text, so it names documents, never their ids.
          nameOf: docId => index.entries.find(entry => entry.id === docId)?.name,
          hashes,
          memo: compositeMemoRef.current,
          solve: async (docId, childParts, childMates) => {
            const child = await solveAssemblyViaWorker(docId, childParts, hashes, childMates, false, index.docIds)
            return child ? child.payload : null
          },
        }, new Set([uuid]))
        : { overrides: {}, failures: {} }
      const resolutionMs = performance.now() - resolutionStart
      const solveParts = Object.keys(resolution.overrides).length === 0
        ? parts
        : parts.map(part => (
          resolution.overrides[part.handle] === undefined
            ? part
            : { ...part, bundle: resolution.overrides[part.handle] }
        ))
      const res = await solveAssemblyViaWorker(uuid, solveParts, hashes, mates, live, index.docIds, drag)
      // A sub-assembly that could not be resolved at all is a named failure on
      // its instance row, even though the worker also tried to load the doc as a
      // part and failed it with its own message. The resolver's reason is the one
      // that names what actually went wrong.
      if (res?.payload.status && Object.keys(resolution.failures).length > 0) {
        res.payload.status = {
          ...res.payload.status,
          parts: {
            ...res.payload.status.parts,
            ...Object.fromEntries(
              Object.entries(resolution.failures).map(([handle, reason]) => [
                handle,
                { failed: true, error: reason },
              ]),
            ),
          },
        }
      }
      // The sub-assembly phase runs here, not in the worker, so the solve's own
      // timing table cannot see it. A plain part assembly resolves nothing and
      // gets no row; a real (or failed) sub-assembly resolution does.
      const hadSubassemblies = Object.keys(resolution.overrides).length > 0 ||
        Object.keys(resolution.failures).length > 0
      if (res?.payload.status?.timings && hadSubassemblies) {
        res.payload.status = {
          ...res.payload.status,
          timings: { ...res.payload.status.timings, subassemblies: resolutionMs },
        }
      }
      if (!res) throw new Error('assembly solver unavailable')
      // Stale-guard: a request that landed while this solve was in flight (undo/
      // redo restoring a doc is the classic case) owns the record. Writing a
      // pre-undo pose here would paint doc A's scene over restored doc B; the
      // queued re-solve makes the right scene, so this result is dropped.
      if (version !== solveVersion.current) return

      if (live) {
        // A drag that ended without a commit asks for no solve, so nothing bumped
        // the version: its last tick must not move parts, nor land in the next drag.
        if (!sameManipulation(manip, useAssemblyStore.getState().manipulation)) return
        // Drop the grabbed part: it is drawn from its pre-drag mesh under the
        // live offset, so re-posing it here would double the drag delta. It must
        // be dropped from the raw handle-keyed payload before toBodyResults/
        // toEdgeCurves re-key it to `handle:body_i` -- deleting by bare handle
        // after the re-key misses, and the doubled pose is the bug it prevents.
        const grab = manip!.handle
        const transforms = res.payload.transforms
        // Both drag paths solve the grabbed part now (the triad rides a
        // target-pose objective instead of the old hard pin), so fold its SOLVED
        // pose into the session: the render offset draws it there and the commit
        // writes it, BEFORE dropping it from the re-baked set.
        if (transforms[grab]) {
          useAssemblyStore.getState().setDragSolvedPose(transforms[grab])
        }
        delete transforms[grab]
        const payloadParts = { ...res.payload.bodies }
        delete payloadParts[grab]
        const parts = toPartResults(payloadParts)
        const edgeCurves = toEdgeCurves(payloadParts)
        useAssemblyStore.getState().setDragSolveResult({
          transforms,
          movedParts: res.payload.movedParts ? new Set(res.payload.movedParts) : undefined,
          parts,
          edgeCurves,
          shapeFacts: toEntityFacts(payloadParts),
          threadFaces: toThreadFaces(payloadParts),
          solveStatus: liveStatus(res.payload.status, useAssemblyStore.getState().solveStatus),
        })
        return
      }

      fullPending.current = false
      fullOwed.current = false
      // Only a store move retries, and a solve moves no store, so a part that
      // crashes the worker every time cannot loop.
      if (Object.values(res.payload.status?.parts ?? {}).some(part => lostWorker(part.error))) {
        solvedContent.current = { marks: null }
      }
      const localAnchors = buildAnchorTable(res.payload.localAnchors)
      useAssemblyStore.getState().setSolveResult({
        transforms: res.payload.transforms,
        movedParts: res.payload.movedParts ? new Set(res.payload.movedParts) : undefined,
        parts: toPartResults(res.payload.bodies),
        edgeCurves: toEdgeCurves(res.payload.bodies),
        leaves: res.payload.leaves ?? {},
        sheets: res.payload.sheets ?? {},
        shapeFacts: toEntityFacts(res.payload.bodies),
        threadFaces: toThreadFaces(res.payload.bodies),
        entityMateRefs: buildEntityMateRefs(res.payload.bodies, res.payload.anchorDescriptors),
        entityRevealRefs: buildEntityRevealRefs(res.payload.bodies, res.payload.anchorDescriptors),
        localAnchors,
        anchorDescriptors: res.payload.anchorDescriptors ?? {},
        // The pick geometry is baked once at the solved pose, like the meshes,
        // and the ID buffer offsets it onto the drawn pose with the rest, so its
        // anchor slots take the solved pose too, never the drawn one.
        pickGeometry: buildPickParts(res.payload.bodies, poseAnchorTable(localAnchors, res.payload.transforms)),
        // The whole verdict: the per-mate and per-part marks plus the overall
        // status. A mate whose reference no longer resolves comes back in
        // `status.mates`, and that is what turns its row red.
        solveStatus: res.payload.status ?? null,
      })
      // First successful full solve of this assembly. Deferred like useSolver's
      // own, so the callback runs after this solve's state has committed rather
      // than inside the run that produced it.
      if (!firstSolveDone.current && onFirstSolveRef.current) {
        firstSolveDone.current = true
        setTimeout(onFirstSolveRef.current, 0)
      }
    } catch (e) {
      // A failure from a solve a newer request superseded belongs to that older
      // request, not the one the user is waiting on: dropping it keeps a stale
      // toast from painting over a queued re-solve that is about to own the
      // record. A live tick fails quietly regardless: the pointer-up solve is
      // the one that must surface a persistent error, and a per-frame toast
      // would only flicker.
      if (version !== solveVersion.current) return
      // A user cancel (or a watchdog drop of a presumed-stuck worker) is not an
      // error worth a toast - the user asked for it. A worker throw and a Rust
      // overconstrained both arrive through the same `solveStatus` field.
      const reason = extractErrorMessage(e)
      // Failed or cancelled, it ran: the end of a drag must not start it again.
      if (!live) {
        fullPending.current = false
        fullOwed.current = false
        if (lostWorker(reason)) solvedContent.current = { marks: null }
      }
      if (!live && !BENIGN_ASSEMBLY_FAILURES.has(reason)) {
        useAssemblyStore.setState({
          solveStatus: {
            verdict: 'failed', residualNorm: 0, rank: 0, dof: 0, iters: 0,
            error: reason, mates: {}, parts: {},
          },
        })
      } else if (!live) {
        // The solve that would have measured this document never finished, and
        // the edit behind it may have freed or held any part.
        useAssemblyStore.getState().forgetFreeDof()
      }
    } finally {
      if (!live) {
        // Only the current solve owns the mirror: a superseded solve (a uuid
        // switch starts a new drain over the old one) must not clear it under
        // the newer solve still in flight. The live branch re-arms it off, so a
        // drag that superseded this solve also ends up cleared.
        if (version === solveVersion.current) {
          useSolverStore.getState().setIsSolving(false)
        }
      }
    }
  }, [uuid])

  const requestSolve = useCallback((reason?: SolveReason) => {
    // Bump the staleness token first: any in-flight solve that captured an
    // older version discards its result rather than painting a stale scene.
    // A drag move spares the live tick before it: that pose is right for a
    // cursor a moment ago, and on an assembly slower to solve than the pointer
    // reports, voiding it would leave the scene still until the pointer rests.
    if (reason !== 'drag' || !liveInFlight.current) solveVersion.current += 1
    if (reason !== 'drag') {
      fullPending.current = true
      // This request pays the debt; a live tick that takes its place sets it again.
      fullOwed.current = false
    }
    setSolveToken(t => t + 1)
  }, [])

  useEffect(() => useAssemblyStore.subscribe((state, previous) => {
    if (previous.manipulation !== null && state.manipulation === null && fullOwed.current) requestSolve()
  }), [requestSolve])

  // Cold-rebuild every part bundle and re-solve. The flag rides the request
  // rather than running a solve inline: the coalescing drain decides which run
  // owns the scene, and that run is the one that reads it. A rebuild re-derives
  // geometry, it is not an edit, so no undo entry and no dirty flag. The empty
  // hash map is the only cache to clear: the anchor worker keeps no warm-start
  // pose or per-doc bundle memo beyond the (doc, hash) bundle cache it keys on
  // these hashes.
  const rebuild = useCallback(() => {
    coldNext.current = true
    requestSolve()
  }, [requestSolve])

  // Whether a referenced document holds other content than the last full solve
  // read, at any depth. Null when the workspace could not be read. Only
  // documents both reads reached are compared: a part the user inserted or
  // removed since has asked for its own solve.
  const referencesChanged = useCallback(async (): Promise<boolean | null> => {
    const current = docRef.current
    if (!current || !solvedContent.current) return false
    const marks = contentMarks(current, await currentWorkspaceIndex(current))
    if (!marks) return null
    // Read after the wait: a solve that started meanwhile may have seen the change.
    const solved = solvedContent.current
    if (!solved) return false
    if (!solved.marks) return true
    for (const [id, mark] of marks) {
      const before = solved.marks.get(id)
      if (before !== undefined && before !== mark) return true
    }
    return false
  }, [])

  useEffect(() => {
    // A uuid change drives a different assembly now (the editor remounts keyed
    // by uuid, but a rerender can race the remount): bump the version so any
    // solve the previous uuid left in flight is dropped, and clear the queue and
    // hash cache so the old assembly's data does not carry into the new one.
    if (seenUuidRef.current !== uuid) {
      seenUuidRef.current = uuid
      solveVersion.current += 1
      queued.current = false
      inFlight.current = false
      fullPending.current = solveToken !== 0
      fullOwed.current = false
      burstHashes.current = null
      solvedContent.current = null
      // A rebuild asked for before the switch belonged to the old assembly's
      // bundles; the new one must not inherit the cold path.
      coldNext.current = false
      // A different assembly gets its own first solve, exactly as usePartDoc
      // re-arms firstSolveDone across a document swap.
      firstSolveDone.current = false
    }
    if (solveToken === 0) return  // no solve on mount; the caller asks for the first one
    // A request arriving mid-solve queues exactly one follow-up rather than
    // stacking, so a burst of drags collapses into one trailing solve.
    if (inFlight.current) {
      queued.current = true
      // A FULL solve waiting on a live tick still owns the overlay and its
      // Cancel button, even before it starts. If the tick never settles (a WASM
      // loop that hangs is indistinguishable from a heavy one), the queue would
      // otherwise wait forever with no spinner and no way to drop the worker:
      // the assembly just stops re-solving. A live tick keeps the mirror off,
      // because the spinner would cover the scene being dragged. When the
      // trailing solve does start, runSolve arms the mirror again, so the normal
      // pointer-up sees no difference.
      if (docRef.current && useAssemblyStore.getState().manipulation === null) {
        useSolverStore.getState().setIsSolving(true)
      }
      return
    }
    inFlight.current = true
    const myUuid = uuid
    const myDrain = ++drainSeq.current
    void (async () => {
      try {
        if (myDrain === drainSeq.current && myUuid === uuidRef.current) await runSolve()
        while (queued.current && myDrain === drainSeq.current && myUuid === uuidRef.current) {
          queued.current = false
          await runSolve()
        }
      } finally {
        // Only the drain that still owns the record may release it. A uuid
        // round-trip can strand an older drain whose uuid matches the current
        // one again, so ownership is proven by the drain id, not the uuid.
        if (myDrain === drainSeq.current) {
          inFlight.current = false
          burstHashes.current = null
        }
      }
    })()
  }, [solveToken, runSolve, uuid])

  // Unmount cleanup: an in-flight solve must not paint into the shared store
  // after the editor is gone, and a remount starts with a fresh version and a
  // clean queue (the shared store survives; the hook's refs do not). Both
  // solving flags are cleared: a hang that never reaches runSolve's finally
  // (the worker never answers) would otherwise leave them up and the overlay
  // stuck. The mount effect's cleanup already clears onCancelSolve.
  useEffect(() => {
    return () => {
      solveVersion.current += 1
      inFlight.current = false
      queued.current = false
      useSolverStore.getState().setIsSolving(false)
    }
  }, [])

  return { requestSolve, rebuild, referencesChanged }
}
