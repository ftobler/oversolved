/**
 * What the solver Worker is busy with: the feature its last progress mark named,
 * when that mark arrived, and whether a newer solve is waiting behind the
 * running one.
 *
 * The kernel cannot reach a UI store, so this is the same headless observable
 * pattern as occ/loadProgress.ts: the Worker client writes it, the solving
 * indicator reads it through `useSyncExternalStore`. It exists so a solve that
 * spends seconds inside one feature reads as the document's cost instead of a
 * broken editor. Nothing here is persisted or undoable; it describes one
 * request, and any reply ends it.
 */

export interface RunningFeature {
  featureId: string
  // `Date.now()` of the mark, so a reader that mounts late can still say how
  // long the feature has been running.
  startedAt: number
}

export interface SolveProgress {
  running: RunningFeature | null
  // A newer solve was submitted while another is still running, so the user's
  // edit is the one queued behind the requested feature.
  queued: boolean
}

const IDLE: SolveProgress = Object.freeze({ running: null, queued: false })

let snapshot: SolveProgress = IDLE
const listeners = new Set<() => void>()

function publish(next: SolveProgress): void {
  // A no-op write must not re-render every subscriber; the Worker marks one
  // feature at a time and the reply clears it, so identity is usually enough.
  if (next.running === snapshot.running && next.queued === snapshot.queued) return
  snapshot = next
  for (const listener of listeners) listener()
}

/** A feature mark arrived: the build is inside this feature now. A repeated mark
 *  for the feature already running is a heartbeat inside one long feature
 *  (`markFeatureProgress`), so it keeps the original start: the indicator's
 *  delay must not restart between its kernel operations. */
export function markRunningFeature(featureId: string, startedAt = Date.now()): void {
  if (snapshot.running !== null && snapshot.running.featureId === featureId) return
  publish({ running: Object.freeze({ featureId, startedAt }), queued: snapshot.queued })
}

/** Any reply (or a dropped Worker) ends the job the mark belonged to. */
export function clearRunningFeature(): void {
  publish({ running: null, queued: snapshot.queued })
}

/** A same-lane submit sets this while another solve is still unsettled. */
export function setSolveQueued(queued: boolean): void {
  publish({ running: snapshot.running, queued })
}

/** The current facts; stable by reference until something changes. */
export function getSolveProgress(): SolveProgress {
  return snapshot
}

export function subscribeSolveProgress(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** @internal test-only: back to idle with no subscribers. */
export function resetSolveProgressForTest(): void {
  listeners.clear()
  snapshot = IDLE
}
