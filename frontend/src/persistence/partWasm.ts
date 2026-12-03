// Loading and installing the document package for the part load gate. The
// browser console is the only host that fetches `doc-wasm`; a host that has
// already installed it (a test, a headless run) is left alone.

import { loadDocWasm } from '@/wasm-kernel/docWasm'
import { installPartLoadWasm, partLoadWasmInstalled } from './partLoad'

let pending: Promise<boolean> | null = null

/** Load and install the document package once. False when this build has no
 *  `doc-wasm` package; the caller reports its own named failure. */
export function ensurePartLoadWasm(): Promise<boolean> {
  if (partLoadWasmInstalled()) return Promise.resolve(true)
  if (pending) return pending
  pending = loadDocWasm().then(module => {
    if (module) {
      installPartLoadWasm(module)
      return true
    }
    // A missing package is a retryable failure: `loadDocWasm` already evicts its
    // own entry, so dropping this promise lets a later call try again.
    pending = null
    return false
  }).catch(() => {
    pending = null
    return false
  })
  return pending
}
