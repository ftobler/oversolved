/**
 * Startup asset readiness: whether the assets the app preloads behind the
 * splash (the environment map, the icon fonts) have arrived, so nothing pops
 * in once the splash is gone. A small external store, like kernelReady, with
 * the same convention: until a preload starts it reports ready, so a test or
 * any mount that never preloads does not hang on a splash.
 *
 * A failed or stalled asset must never hold the app: each settles as soon as
 * it fails, and BOOT_ASSET_CEILING_MS bounds the wait as a whole. Past either,
 * the asset falls back to its old lazy load.
 */

export const BOOT_ASSET_CEILING_MS = 5000

let loading = false
let started = false
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function subscribeBootAssets(callback: () => void): () => void {
  listeners.add(callback)
  return () => { listeners.delete(callback) }
}

export function getBootAssetsReady(): boolean {
  return !loading
}

/**
 * Starts every loader at once and reports ready when all have settled or the
 * ceiling passes, whichever is first. Only the first call does anything: the
 * app preloads once per page.
 */
export function startBootAssetPreload(
  loaders: readonly (() => Promise<unknown>)[],
  ceilingMs: number = BOOT_ASSET_CEILING_MS,
): void {
  if (started) return
  started = true
  loading = true
  emit()
  const settle = () => {
    if (!loading) return
    loading = false
    clearTimeout(timer)
    emit()
  }
  const timer = setTimeout(settle, ceilingMs)
  // A loader that throws synchronously counts as settled, like one that rejects.
  const pending = loaders.map(load => {
    try {
      return load()
    } catch (error) {
      return Promise.reject(error)
    }
  })
  void Promise.allSettled(pending).then(settle)
}

export function resetBootAssetsForTest(): void {
  loading = false
  started = false
  emit()
}
