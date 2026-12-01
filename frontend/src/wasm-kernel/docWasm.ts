/**
 * The main-thread document package (`doc-wasm`).
 *
 * The drawing editor and headless drawing runs load it; neither solver Worker
 * ever fetches it. This is the browser module only: the Node `--target nodejs`
 * path lives in `loadDocWasmNode.ts`, so importing this file never pulls
 * `node:module` or `node:fs` into the Vite bundle. The browser path is lazy and
 * memoizes one promise, so the first document open pays the download and every
 * later call shares it.
 */

import { DEFAULT_WASM_BASE, loadWasmPackage } from './solverWasm'

export interface DocWasm {
  doc_wasm_version(): string
  doc_hash_json(json: string): string
}

interface DocModule {
  default: (input?: { module_or_path?: unknown }) => Promise<unknown>
  doc_wasm_version(): string
  doc_hash_json(json: string): string
}

let pending: Promise<DocWasm | null> | null = null

/** Browser loader for the document package, one promise for the whole session. */
export function loadDocWasm(base = DEFAULT_WASM_BASE): Promise<DocWasm | null> {
  if (pending) return pending
  pending = loadWasmPackage<DocModule>('doc_wasm', base).then((module) => {
    if (!module) {
      // A failed load is retried by the caller; loadWasmPackage already evicted
      // its own cache entry, so dropping ours keeps that retry reachable.
      pending = null
      return null
    }
    return {
      doc_wasm_version: () => module.doc_wasm_version(),
      doc_hash_json: json => module.doc_hash_json(json),
    }
  })
  return pending
}

/** Reset the browser memo (tests and hot reload). */
export function resetDocWasm(): void {
  pending = null
}
