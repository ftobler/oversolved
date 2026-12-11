// The lifetime seam for the phase-0 crossing probe. It follows the shader-probe
// pattern: a transient debug flag beside `collisionDebug`, off after every
// reload, and the work runs only while it is armed. The probe module is imported
// on enable, not with the viewport, so a normal load pays nothing for it.

import { useEffect } from 'react'

import { useViewOptionsStore } from '@/stores/viewOptionsStore'

/**
 * Owns the probe's lifetime from the debug flag. Toggling the row runs it once;
 * reloading clears the flag, so the corpus never parses on a normal load.
 */
export function useDocCrossingProbe(): void {
  const enabled = useViewOptionsStore(state => state.docBench)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    console.log('[doc-bench] loading the corpus and doc-wasm; results follow')
    void import('@/components/Viewport/docCrossingProbe')
      .then(probe => probe.runDocCrossingProbe())
      .then(results => {
        if (!cancelled) console.log(`[doc-bench] done: ${results.length} document(s) measured`)
      })
      .catch(error => {
        if (!cancelled) console.error('[doc-bench] probe failed:', error)
      })
    return () => { cancelled = true }
  }, [enabled])
}
