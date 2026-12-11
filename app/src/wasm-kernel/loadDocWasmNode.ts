/**
 * The Node path to the document package, kept out of `docWasm.ts` so the
 * browser module never imports `node:module` or `node:fs`. It resolves the
 * `--target nodejs` build for vitest and headless runs; a fresh checkout has no
 * package and gets null, the same skip rule as the solver node loaders.
 */

import { loadPkgNodeExport, PKG_DOC, pkgNodeExists } from './loadPkgNode'
import type { AssemblyEngineClass, DocWasm, DrawingEngineClass, JsonSnapshotClass, PartLoadEngineClass } from './docWasm'

/**
 * A present package without the phase-2 export is a stale build, not a fresh
 * checkout: the loader must name the rebuild instead of reporting "not loaded".
 * Exported so a test can pin the branch without a fake package on disk.
 */
export function requirePartEngine(
  partEngine: PartLoadEngineClass | null,
): PartLoadEngineClass {
  if (partEngine === null) {
    throw new Error('the doc-wasm package has no PartEngine export; run `just wasm`')
  }
  return partEngine
}

export function loadDocWasmNode(): DocWasm | null {
  if (!pkgNodeExists(PKG_DOC)) return null
  const version = loadPkgNodeExport<() => string>('doc_wasm_version', PKG_DOC)
  const hash = loadPkgNodeExport<(json: string) => string>('doc_hash_json', PKG_DOC)
  const DrawingEngine = loadPkgNodeExport<DrawingEngineClass>('DrawingEngine', PKG_DOC)
  if (!version || !hash || !DrawingEngine) return null
  const PartEngine = requirePartEngine(
    loadPkgNodeExport<PartLoadEngineClass>('PartEngine', PKG_DOC),
  )
  // Optional like the other later exports: an older package still loads for
  // the drawing and part suites, and the assembly session names the rebuild.
  const AssemblyEngine = loadPkgNodeExport<AssemblyEngineClass>('AssemblyEngine', PKG_DOC)
  // The phase-0 bench scaffold is optional so an older package still loads; the
  // bench itself refuses a package that lacks it instead of silently skipping.
  const roundtrip = loadPkgNodeExport<(json: string) => string>('json_roundtrip', PKG_DOC)
  const JsonSnapshot = loadPkgNodeExport<JsonSnapshotClass>('JsonSnapshot', PKG_DOC)
  // The part-schema parity helpers are optional for the same reason; the parity
  // test names a missing one instead of skipping the gate.
  const partRoundTrip = loadPkgNodeExport<(json: string) => string>('part_round_trip', PKG_DOC)
  const partDocHash = loadPkgNodeExport<(json: string) => string>('part_doc_hash', PKG_DOC)
  const partAuthoredHash = loadPkgNodeExport<(json: string) => string>('part_authored_hash', PKG_DOC)
  const assemblyRoundTrip = loadPkgNodeExport<(json: string) => string>('assembly_round_trip', PKG_DOC)
  const assemblyDocHash = loadPkgNodeExport<(json: string) => string>('assembly_doc_hash', PKG_DOC)
  const assemblyAuthoredHash = loadPkgNodeExport<(json: string) => string>('assembly_authored_hash', PKG_DOC)
  // Call the exports free, never as object methods: a WebIDL-backed export can
  // reject a bound receiver exactly as `structuredClone` does in History.
  return {
    doc_wasm_version: () => version(),
    doc_hash_json: json => hash(json),
    DrawingEngine,
    ...(AssemblyEngine !== null && { AssemblyEngine }),
    PartEngine,
    ...(roundtrip !== null && { json_roundtrip: (json: string) => roundtrip(json) }),
    ...(JsonSnapshot !== null && { JsonSnapshot }),
    ...(partRoundTrip !== null && { part_round_trip: (json: string) => partRoundTrip(json) }),
    ...(partDocHash !== null && { part_doc_hash: (json: string) => partDocHash(json) }),
    ...(partAuthoredHash !== null && { part_authored_hash: (json: string) => partAuthoredHash(json) }),
    ...(assemblyRoundTrip !== null && { assembly_round_trip: (json: string) => assemblyRoundTrip(json) }),
    ...(assemblyDocHash !== null && { assembly_doc_hash: (json: string) => assemblyDocHash(json) }),
    ...(assemblyAuthoredHash !== null && { assembly_authored_hash: (json: string) => assemblyAuthoredHash(json) }),
  }
}
