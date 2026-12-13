// The dev build's memory of the hot updates the dev server has pushed. A Fast
// Refresh can swap a mounted custom hook whose hook list changed and leave the
// component one update away from React's "Should have a queue" throw; a crash
// after such an update is a dev-tooling artifact, not a document bug, so the
// editor boundary says so and reloads the page instead of remounting the
// subtree the update tore.
//
// `HMR_TRACKING` is the module-scope `import.meta.env.DEV` fold of
// `drive/gate.ts`: Vite replaces it with a literal, each guarded site reads the
// constant directly, and a production bundle keeps no recorder, no state and no
// last update. Nothing is sent anywhere; the record lives in this page's memory
// and dies with the reload it recommends.
export interface HotUpdate {
  at: number
  paths: string[]
}

// The `vite:afterUpdate` payload, structurally, so the app does not import the
// dev server's types into its own sources.
export interface HotUpdateEvent {
  updates: ReadonlyArray<{ path: string }>
}

export interface HotContext {
  on(event: 'vite:afterUpdate', listener: (payload: HotUpdateEvent) => void): void
}

export const HMR_TRACKING = import.meta.env.DEV

let last: HotUpdate | null = null

/** Record one update: when it landed and which source paths it replaced. Vite
 *  tags each path with a cache-busting query (`?t=...`), so the query is
 *  dropped and repeats inside one update collapse to one entry. */
export function noteHotUpdate(event: HotUpdateEvent, at: number = Date.now()): void {
  if (!HMR_TRACKING) return
  const paths = [...new Set(event.updates.map(update => update.path.split('?')[0]).filter(path => path !== ''))]
  if (paths.length === 0) return
  last = { at, paths }
}

/** The most recent update in this page, or null in a production build. The
 *  object identity is what the boundary compares against its mount. */
export function lastHotUpdate(): HotUpdate | null {
  if (!HMR_TRACKING) return null
  return last
}

/** Subscribe to the dev server's updates; the app installs this once at boot. */
export function installHotUpdateTracking(hot: HotContext | undefined): void {
  if (!HMR_TRACKING || !hot) return
  hot.on('vite:afterUpdate', payload => noteHotUpdate(payload))
}

/** `at 14:03:52: src/a.ts, src/b.ts`, shared by the dialog line and the crash
 *  report tag so the two name the same update. */
export function hotUpdateSummary(update: HotUpdate): string {
  const time = new Date(update.at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `at ${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())}: ${update.paths.join(', ')}`
}

/** Test seam: forget every recorded update. */
export function resetHotUpdates(): void {
  last = null
}
