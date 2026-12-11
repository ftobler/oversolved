// Creating and loading the main-thread document package. The console is the
// only host that fetches `doc-wasm`; the solvers' Workers never do. A host that
// has already installed it (a test, a headless run) is left alone.

import type { Standard } from '@/types/generated/drawing'
import { loadDocWasm } from '@/wasm-kernel/docWasm'
import { drawingWasmInstalled, installDrawingWasm, newDrawing } from './engine'
import { saveDrawingYaml } from './persist'

let pending: Promise<boolean> | null = null

/** Load and install the document package once. False when this build has no
 *  `doc-wasm` package; the caller reports its own named failure. */
export function ensureDrawingWasm(): Promise<boolean> {
  if (drawingWasmInstalled()) return Promise.resolve(true)
  if (pending) return pending
  pending = loadDocWasm().then(module => {
    if (module) installDrawingWasm(module)
    return module !== null
  }).catch(() => {
    pending = null
    return false
  })
  return pending
}

/** The YAML a new drawing entry is born with: `DrawingEngine.new_default`'s
 *  one A3 landscape sheet, run through the same save path as every later edit. */
export async function newDrawingText(standard: Standard): Promise<string> {
  if (!await ensureDrawingWasm()) {
    throw new Error('the drawing document package is not available in this build')
  }
  const result = newDrawing(standard)
  if (!result.ok) throw new Error(result.message)
  try {
    return saveDrawingYaml(result.handle)
  } finally {
    result.handle.dispose()
  }
}
