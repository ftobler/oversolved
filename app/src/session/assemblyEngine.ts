// The TypeScript face of the Rust assembly engine.
//
// Rust owns the live assembly document and its undo history. This module holds
// the installed wasm package and opens one handle; `session/assemblySession.ts`
// is the typed adapter every caller uses, and `stores/assemblyHistory.ts` is
// the editor's module-level instance of it.
//
// The package is the same `doc-wasm` the drawing editor and the part load gate
// use, installed once by whichever host loaded it. A browser host calls
// `ensureAssemblyWasm`; a Node host (the kernel worker, a test) installs the
// `--target nodejs` build directly.

import type { AssemblyWasmEngine, DocWasm } from '@/wasm-kernel/docWasm'
import { loadDocWasm } from '@/wasm-kernel/docWasm'

let installed: DocWasm | null = null
let pending: Promise<boolean> | null = null

/** Install the loaded document package. */
export function installAssemblyWasm(module: DocWasm | null): void {
  installed = module
}

export function assemblyWasmInstalled(): boolean {
  return installed?.AssemblyEngine !== undefined
}

/** The engine seed crosses as four little-endian bytes, matching Rust's
 *  `seed_from_bytes` and the drawing engine's `seedBytes`. */
export function assemblySeedBytes(seed: number): Uint8Array {
  const value = seed >>> 0
  return Uint8Array.from([
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ])
}

/** Load the browser package once. False when the build has no assembly engine;
 *  the caller reports its own named failure rather than starting a session
 *  without a document. */
export function ensureAssemblyWasm(): Promise<boolean> {
  if (assemblyWasmInstalled()) return Promise.resolve(true)
  if (pending) return pending
  pending = loadDocWasm().then(module => {
    if (module) installed = module
    if (assemblyWasmInstalled()) return true
    // An older package may lack the export; retry on the next call instead of
    // memoizing a build that can only be fixed by `just wasm`.
    pending = null
    return false
  }).catch(() => {
    pending = null
    return false
  })
  return pending
}

/** Open one live assembly handle. Throws with the engine's load report when the
 *  document is refused, and with a rebuild hint when the export is missing. */
export function openAssemblyHandle(
  docJson: string,
  options: { seed?: number; cap?: number } = {},
): AssemblyWasmEngine {
  const engine = installed?.AssemblyEngine
  if (!engine) {
    throw new Error('the doc-wasm package has no AssemblyEngine export; run `just wasm`')
  }
  return engine.open(docJson, assemblySeedBytes(options.seed ?? 0), options.cap ?? 0)
}

/** Reset the browser memo (tests and hot reload). */
export function resetAssemblyWasm(): void {
  pending = null
}
