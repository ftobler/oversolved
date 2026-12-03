// The synchronous face of the Rust part load gate.
//
// The document package is installed once by whichever host loaded it (the
// browser entry, a Node headless run, or the vitest setup), so this core module
// stays free of the two loaders and every existing `loadPartDocText` caller
// keeps its synchronous shape. A build with no package answers a named load
// refusal instead of silently loading through a second implementation.

import type { DocWasm, PartLoadEngine } from '@/wasm-kernel/docWasm'

/** The thrown open report, as Rust writes it. `field` is present when the gate
 *  named a document field. */
export interface PartLoadReport {
  ok: false
  stage: string
  code: string
  message: string
  field?: string
  diagnostics: Array<{ code: string; message: string }>
  /// Migration warnings the rungs printed before the refusal.
  logs?: string[]
}

export type PartLoadOpen =
  | { ok: true; engine: PartLoadEngine }
  | { ok: false; report: PartLoadReport }

export interface PartLoadMigrated {
  ok: true
  json: string
  migrations: string[]
  logs: string[]
}

let installed: DocWasm | null = null

/** Install the loaded document package. Tests call this with the Node build. */
export function installPartLoadWasm(module: DocWasm | null): void {
  installed = module
}

export function partLoadWasmInstalled(): boolean {
  return installed?.PartEngine !== undefined
}

/** Open a part or assembly document text through the Rust gate. */
export function openPartDocument(docJson: string, kind: 'part' | 'assembly'): PartLoadOpen {
  const engineClass = installed?.PartEngine
  if (!engineClass) return { ok: false, report: notLoaded() }
  try {
    return { ok: true, engine: engineClass.open(docJson, kind) }
  } catch (error) {
    return { ok: false, report: readReport(error) }
  }
}

/** Run the ladder alone, for the `migrate(doc, fromVersion)` seam. */
export function migratePartDocument(docJson: string, fromVersion: number): PartLoadMigrated | { ok: false; report: PartLoadReport } {
  const engineClass = installed?.PartEngine
  if (!engineClass) return { ok: false, report: notLoaded() }
  let engine: PartLoadEngine
  try {
    engine = engineClass.migrate(docJson, fromVersion)
  } catch (error) {
    return { ok: false, report: readReport(error) }
  }
  try {
    return {
      ok: true,
      json: engine.doc_json(),
      migrations: JSON.parse(engine.migrations_json()) as string[],
      logs: JSON.parse(engine.logs_json()) as string[],
    }
  } finally {
    engine.free()
  }
}

function notLoaded(): PartLoadReport {
  return {
    ok: false,
    stage: 'load',
    code: 'no-document',
    message: 'the document package is not loaded',
    diagnostics: [{ code: 'no-document', message: 'the document package is not loaded' }],
  }
}

function readReport(error: unknown): PartLoadReport {
  const text = typeof error === 'string' ? error : error instanceof Error ? error.message : String(error)
  try {
    const report = JSON.parse(text) as Partial<PartLoadReport>
    if (typeof report.message === 'string' && typeof report.stage === 'string') {
      return {
        ok: false,
        stage: report.stage,
        code: typeof report.code === 'string' ? report.code : 'refused',
        message: report.message,
        ...(typeof report.field === 'string' && { field: report.field }),
        diagnostics: Array.isArray(report.diagnostics) ? report.diagnostics : [],
        ...(Array.isArray(report.logs) && { logs: report.logs }),
      }
    }
  } catch {
    // A wasm trap or a malformed report is still a load failure; keep its text
    // reachable instead of throwing out of the loader.
  }
  return {
    ok: false,
    stage: 'load',
    code: 'refused',
    message: text,
    diagnostics: [{ code: 'refused', message: text }],
  }
}
