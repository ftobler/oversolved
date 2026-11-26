/**
 * Load the trim cut query (`sketch_cuts_bytes`) for headless (Node/vitest)
 * use. Twin of `loadProfileLoops.ts`: a thin wrapper over `loadPkgNodeExport`
 * on the same `--target nodejs` sketch package, returning null when that
 * gitignored build artifact is absent so a suite can skip on a fresh checkout.
 */

import { loadPkgNodeExport } from './loadPkgNode'
import type { SketchCutsBytes } from './wasmTypes'

export function loadSketchCuts(): SketchCutsBytes | null {
  return loadPkgNodeExport<SketchCutsBytes>('sketch_cuts_bytes')
}
