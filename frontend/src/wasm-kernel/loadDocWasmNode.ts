/**
 * The Node path to the document package, kept out of `docWasm.ts` so the
 * browser module never imports `node:module` or `node:fs`. It resolves the
 * `--target nodejs` build for vitest and headless runs; a fresh checkout has no
 * package and gets null, the same skip rule as the solver node loaders.
 */

import { loadPkgNodeExport, PKG_DOC, pkgNodeExists } from './loadPkgNode'
import type { DocWasm, DrawingEngineClass } from './docWasm'

export function loadDocWasmNode(): DocWasm | null {
  if (!pkgNodeExists(PKG_DOC)) return null
  const version = loadPkgNodeExport<() => string>('doc_wasm_version', PKG_DOC)
  const hash = loadPkgNodeExport<(json: string) => string>('doc_hash_json', PKG_DOC)
  const DrawingEngine = loadPkgNodeExport<DrawingEngineClass>('DrawingEngine', PKG_DOC)
  if (!version || !hash || !DrawingEngine) return null
  // Call the exports free, never as object methods: a WebIDL-backed export can
  // reject a bound receiver exactly as `structuredClone` does in History.
  return {
    doc_wasm_version: () => version(),
    doc_hash_json: json => hash(json),
    DrawingEngine,
  }
}
