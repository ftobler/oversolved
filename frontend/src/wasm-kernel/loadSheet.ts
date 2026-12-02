/**
 * Load the sheet recognizer's two exports (`sheet_recognize_bytes` and
 * `sheet_codes_bytes`) for headless (Node/vitest) use. Twin of
 * `loadProfileLoops.ts`: a thin wrapper over `loadPkgNodeExport`, resolving
 * from the same `--target nodejs` package and returning null when that
 * gitignored build artifact is absent.
 */

import { loadPkgNodeExport } from './loadPkgNode'
import type { SheetCodesBytes, SheetFlatDxfBytes, SheetRecognizeBytes } from './wasmTypes'

export function loadSheetRecognize(): SheetRecognizeBytes | null {
  return loadPkgNodeExport<SheetRecognizeBytes>('sheet_recognize_bytes')
}

export function loadSheetCodes(): SheetCodesBytes | null {
  return loadPkgNodeExport<SheetCodesBytes>('sheet_codes_bytes')
}

export function loadSheetFlatDxf(): SheetFlatDxfBytes | null {
  return loadPkgNodeExport<SheetFlatDxfBytes>('sheet_flat_dxf_bytes')
}
