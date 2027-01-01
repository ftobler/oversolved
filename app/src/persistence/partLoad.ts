// The synchronous face of the Rust part load gate.
//
// The document package is installed once by whichever host loaded it (the
// browser entry, a Node headless run, or the vitest setup), so this core module
// stays free of the two loaders and every existing `loadPartDocText` caller
// keeps its synchronous shape. A build with no package answers a named load
// refusal instead of silently loading through a second implementation.

import type { DuplicateElement } from '@/types/cad'
import type { DocWasm, PartLoadEngine, PartLoadEngineClass } from '@/wasm-kernel/docWasm'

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

/** The loaded package's engine class, for the live session handle. Null until a
 *  host (the browser entry, a Node headless run, the vitest setup) installs it. */
export function installedPartEngineClass(): PartLoadEngineClass | null {
  return installed?.PartEngine ?? null
}

/** Open a part or assembly document text through the Rust gate. `skip` opens
 *  by dropping the feature entries the per-kind feature check refuses. */
export function openPartDocument(
  docJson: string,
  kind: 'part' | 'assembly',
  skip = false,
): PartLoadOpen {
  const engineClass = installed?.PartEngine
  if (!engineClass) return { ok: false, report: notLoaded() }
  if (skip && !engineClass.open_skipping) return { ok: false, report: notLoaded() }
  try {
    const engine = skip
      ? engineClass.open_skipping!(docJson, kind)
      : engineClass.open(docJson, kind)
    return { ok: true, engine }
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

/** One refused step, as Rust wrote it. The bridge turns `message` into a
 *  `MutationRefusal`; a missing package is the same shape with
 *  `code: "no-document"`. */
export interface PartMutationFailure {
  ok: false
  code: string
  message: string
}

/** A successful apply: the changed document and the reducer's report (the
 *  minted entity id of an add, null when the reducer has none). */
export type PartMutationApply = { ok: true; doc: unknown; result: unknown } | PartMutationFailure

/** The read-only facts a ported reducer may consult. */
export interface PartMutationContext {
  consumedSketchIds: string[]
  visibleFeatureIds: string[]
  // The `?` constraint targets `classifyBrepOperand` accepts: the query parser
  // stays here, so `add_constraint` reads its answer.
  brepOperands?: string[]
  // The feature the open editor owns, so the rollback mirror can stand aside.
  editingFeatureId?: string | null
  // The store's parked rollback bar, mirrored into the document outside an edit.
  rollbackPosition?: number | null
}

/** Apply one typed mutation to a document text. The document comes back typed
 *  and re-serialised; the caller reconciles it into its own object. Every id
 *  the reducer mints is drawn from `mint`. */
export function applyPartMutation(
  docJson: string,
  mutation: unknown,
  context: PartMutationContext,
  mint: (bytes: number) => string,
): PartMutationApply {
  const engineClass = installed?.PartEngine
  if (!engineClass?.apply) return notLoadedMutation()
  let text: string
  // A throw from the host mint (an exhausted redraw's failLoud) is an invariant
  // failure on this side, not a reducer refusal: it is rethrown as it was
  // before the reducer moved to Rust, instead of being folded into a failure.
  let mintError: { error: unknown } | null = null
  const guardedMint = (bytes: number): string => {
    try {
      return mint(bytes)
    } catch (error) {
      mintError = { error }
      throw error
    }
  }
  try {
    text = engineClass.apply(docJson, JSON.stringify(mutation), JSON.stringify(context), { mint: guardedMint })
  } catch (error) {
    if (mintError !== null) throw (mintError as { error: unknown }).error
    return failureFromThrown(error)
  }
  try {
    const value = JSON.parse(text) as {
      ok?: boolean; code?: string; message?: string; doc?: unknown; result?: unknown
    }
    if (value.ok === false) {
      const message = typeof value.message === 'string' ? value.message : 'the change was refused'
      return {
        ok: false,
        // A payload the Rust enum cannot read is not a reducer disagreement;
        // the drive validates the step before dispatch, so this is a direct
        // caller's malformed payload and the parity window cannot compare it.
        code: message.startsWith('the mutation cannot be read')
          ? 'unknown-mutation'
          : typeof value.code === 'string' ? value.code : 'refused',
        message,
      }
    }
    if (typeof value.doc !== 'object' || value.doc === null) throw new Error('no document')
    return { ok: true, doc: value.doc, result: value.result ?? null }
  } catch {
    return {
      ok: false,
      code: 'refused',
      message: 'the part engine returned a malformed document',
    }
  }
}

/** Whether this package has the Rust idempotence query. */
export function partMutationIdempotenceInstalled(): boolean {
  return installed?.PartEngine?.mutation_idempotent !== undefined
}

/** The Rust no-op classification for one mutation, or null when this build has
 *  no Rust variant for it (the TypeScript table still owns that row). */
export function partMutationIdempotence(mutation: unknown): boolean | null {
  const engineClass = installed?.PartEngine
  if (!engineClass?.mutation_idempotent) return null
  try {
    const answer = engineClass.mutation_idempotent(JSON.stringify(mutation))
    if (answer === 'true') return true
    if (answer === 'false') return false
    return null
  } catch {
    return null
  }
}

/** Which duplicate pairs of one sketch the cleanup reducer would merge, without
 *  changing anything. Null while the document package is not loaded. */
export function partMergeableDuplicates(
  docJson: string,
  sketchId: string,
  pairs: readonly DuplicateElement[],
): boolean[] | null {
  const engineClass = installed?.PartEngine
  if (!engineClass?.mergeable_duplicates) return null
  return JSON.parse(engineClass.mergeable_duplicates(docJson, sketchId, JSON.stringify(pairs))) as boolean[]
}

function notLoadedMutation(): PartMutationFailure {
  return {
    ok: false,
    code: 'no-document',
    message: 'the document package is not loaded',
  }
}

function failureFromThrown(error: unknown): PartMutationFailure {
  const text = typeof error === 'string' ? error : error instanceof Error ? error.message : String(error)
  try {
    const report = JSON.parse(text) as { code?: string; message?: string }
    if (typeof report.message === 'string') {
      return {
        ok: false,
        code: typeof report.code === 'string' ? report.code : 'refused',
        message: report.message,
      }
    }
  } catch {
    // A wasm trap or a malformed refusal is still a failed step; keep the text.
  }
  return {
    ok: false,
    code: text.startsWith('the mutation cannot be read') ? 'unknown-mutation' : 'refused',
    message: text,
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
