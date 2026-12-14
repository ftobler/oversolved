// The editor and drive face of one Rust assembly session.
//
// The document, its undo stacks and its transaction live in Rust; this class is
// the thin adapter: it parses the version-keyed document snapshot once, turns
// the engine's JSON results into values, and republishes the read mirror after
// every entry point. `stores/assemblyHistory.ts` is the editor's module-level
// instance; a headless run creates its own instance so two sessions never share
// a document.
//
// The no-op, fold and push rules are the session's: a one-shot is an ordinary
// execute, an open editor is an `edit` transaction whose applies are swallowed
// until one aggregate lands on commit, and an apply that leaves the document
// equal records nothing. `assemblyDocEquals` stays in the caller's preflight,
// where it can reject a value no-op before a transaction is opened at all.

import type { AssemblyDoc } from '@/types/cad'
import type { AssemblyWasmEngine } from '@/wasm-kernel/docWasm'
import { openAssemblyHandle } from '@/session/assemblyEngine'

/** One undo row as the toolbar and the mirror read it: the pre-mutation doc and
 *  the label the engine recorded. */
export interface AssemblySessionEntry {
  label: string
  doc: AssemblyDoc
}

export interface AssemblySessionStacks {
  undo: AssemblySessionEntry[]
  redo: AssemblySessionEntry[]
}

export interface AssemblySessionOpenOptions {
  seed?: number
  cap?: number
}

export interface AssemblySessionOpenFailure {
  ok: false
  stage: string
  message: string
  field?: string
}

export type AssemblySessionOpen =
  | { ok: true }
  | AssemblySessionOpenFailure

/** One recorded assembly apply, the shape the drive's AssemblyJournal stores.
 *  The session has no solve write-back, so these hashes are the document at the
 *  apply's edges; the cursor and seed are the id source's state before it. */
export interface AssemblyJournalChange {
  mutation: unknown
  id_cursor: number
  id_cursor_after: number
  seed: number | null
  docHashBefore: string
  docHashAfter: string
}

/** The assembly session's journal port. Optional: the editor passes none and
 *  pays nothing; the headless drive records through it. */
export interface AssemblyJournalSink {
  // A fresh document is open; it is the replay baseline, together with the id
  // source state a replay must install before its first entry.
  onDocument(doc: unknown, docHash: string, seed: number | null, idCursor: number): void
  onDocChange(change: AssemblyJournalChange): void
  // A rewind installed a document no mutation chain produced.
  onDocReset(doc: unknown, docHash: string, seed: number | null, idCursor: number): void
}

/** A refusal from the reducer. The preflight catches the known errors (a
 *  cycle, an empty rebind, the assembly origin); this is what is left over and
 *  must not be swallowed. */
export class AssemblyMutationRefusal extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'AssemblyMutationRefusal'
    this.code = code
  }
}

interface EngineResult {
  ok: boolean
  code?: string
  message?: string
}

function parseEngineResult(text: string): EngineResult {
  try {
    return JSON.parse(text) as EngineResult
  } catch {
    return { ok: false, code: 'refused', message: 'the assembly engine answered unreadable JSON' }
  }
}

/** The engine throws its load report as JSON text. A caller must show the
 *  human message, not the wire object, so the shape is parsed once here. */
function openFailure(error: unknown): AssemblySessionOpenFailure {
  const text = error instanceof Error ? error.message : String(error)
  try {
    const report = JSON.parse(text) as { stage?: unknown; message?: unknown; field?: unknown }
    if (typeof report.message === 'string') {
      return {
        ok: false,
        stage: typeof report.stage === 'string' ? report.stage : 'refused',
        message: report.message,
        ...(typeof report.field === 'string' && { field: report.field }),
      }
    }
  } catch {
    // Not a report: keep the raw text as the message.
  }
  return { ok: false, stage: 'refused', message: text }
}

function parseHistory(text: string): AssemblySessionStacks {
  const parsed = JSON.parse(text) as AssemblySessionStacks
  return {
    undo: parsed.undo ?? [],
    redo: parsed.redo ?? [],
  }
}

// The uint32 the engine reads. The journal records this value, so a caller's
// out-of-range seed must not reach the payload unmasked.
function maskSeed(seed: number | undefined): number {
  return (seed ?? 0) >>> 0
}

export class AssemblySession {
  private handle: AssemblyWasmEngine | null = null
  private docVersion = -1
  private cachedDoc: AssemblyDoc | null = null
  private historyDirty = true
  private cachedHistory: AssemblySessionStacks = { undo: [], redo: [] }
  private edit: { id: string; label: string } | null = null
  private preview: string | null = null
  private readonly onChange: (() => void) | undefined
  private readonly journal: AssemblyJournalSink | undefined
  // The id seed the engine is running under. The headless drive reseeds per
  // step; the editor's engine keeps its open seed. The journal records it so a
  // replay installs the same sequence before each entry.
  private seed: number | null = null
  // Whether this adapter has already handed the journal a baseline. A second
  // open on the same adapter installs a new document, which restarts the
  // journal rather than appending onto the old baseline.
  private documented = false

  constructor(onChange?: () => void, journal?: AssemblyJournalSink) {
    this.onChange = onChange
    this.journal = journal
  }

  /** Open (or replace) the session document. The caller owns the previous
   *  handle's disposal through this same method. */
  open(doc: AssemblyDoc, options: AssemblySessionOpenOptions = {}): AssemblySessionOpen {
    this.close()
    try {
      this.handle = openAssemblyHandle(JSON.stringify(doc), options)
    } catch (error) {
      this.handle = null
      return openFailure(error)
    }
    this.docVersion = -1
    this.cachedDoc = null
    this.historyDirty = true
    this.cachedHistory = { undo: [], redo: [] }
    this.edit = null
    this.preview = null
    this.seed = maskSeed(options.seed)
    // The engine serialises the document it actually opened (a default may
    // have been seeded), so the baseline is that text, not the caller's input.
    const handle = this.handle
    if (handle && this.journal) {
      const snapshot = JSON.parse(handle.doc_json())
      const cursor = handle.id_cursor()
      if (this.documented) this.journal.onDocReset(snapshot, handle.doc_hash(), this.seed, cursor)
      else this.journal.onDocument(snapshot, handle.doc_hash(), this.seed, cursor)
      this.documented = true
    }
    this.emit()
    return { ok: true }
  }

  close(): void {
    if (this.handle) {
      try {
        this.handle.free()
      } finally {
        this.handle = null
      }
    }
    this.docVersion = -1
    this.cachedDoc = null
    this.edit = null
    this.preview = null
    this.historyDirty = true
    this.cachedHistory = { undo: [], redo: [] }
    // Publish the empty stacks even when no handle was open: a failed load
    // closes a session the page never got to install, and the store mirror may
    // still hold the previous document's entries.
    this.emit()
  }

  ready(): boolean {
    return this.handle !== null
  }

  version(): number {
    return this.handle?.version() ?? 0
  }

  /** The current document, parsed once per engine version. Read-only: consumers
   *  must never mutate a snapshot; a change belongs to a mutation. */
  doc(): AssemblyDoc | null {
    const handle = this.handle
    if (!handle) return null
    const version = handle.version()
    if (!this.cachedDoc || this.docVersion !== version) {
      // The engine serialised a document it already loaded through the one
      // gate; this parse is a snapshot read, not a second narrowing path.
      const parsed: AssemblyDoc = JSON.parse(handle.doc_json())
      this.cachedDoc = parsed
      this.docVersion = version
    }
    return this.cachedDoc
  }

  docJson(): string {
    return this.handle?.doc_json() ?? ''
  }

  docHash(): string {
    return this.handle?.doc_hash() ?? ''
  }

  authoredHash(): string {
    return this.handle?.authored_hash() ?? ''
  }

  idCursor(): number {
    return this.handle?.id_cursor() ?? 0
  }

  reseed(seed: number): void {
    this.seed = maskSeed(seed)
    this.handle?.reseed(this.seed)
  }

  // Move the engine's id source to a recorded position (replay only).
  seekId(index: number): void {
    this.handle?.seek_id(index)
  }

  hasOpenEdit(): boolean {
    return this.edit !== null
  }

  /** Land an open edit as its own entry, or nothing when none is open. The
   *  undo/redo availability read must see the stacks after this resolution. */
  resolveEdit(): { pushed: boolean } {
    return this.edit ? this.commitEdit() : { pushed: false }
  }

  // ─── one-shot and folded edits ───

  /** Apply an operation as its own undo step. An open edit session is resolved
   *  first, exactly as `mutateOneShot` always committed the reader's pin, so
   *  the new step's pre-doc is the post-session document. */
  oneShot(mutation: unknown): boolean {
    const handle = this.handle
    if (!handle) return false
    if (this.edit) this.commitEdit()
    const before = handle.version()
    this.apply(handle, mutation)
    const changed = this.finishMutation(before, true)
    if (changed) this.emit()
    return changed
  }

  /** Apply several operations as one undo step. The engine's group apply is all
   *  or nothing and lands one labelled entry, so a Hide/Show over a selection
   *  costs exactly one undo. An empty group is a no-op and earns no entry. */
  oneShotGroup(mutations: unknown[]): boolean {
    const handle = this.handle
    if (!handle || mutations.length === 0) return false
    if (this.edit) this.commitEdit()
    const before = handle.version()
    this.applyGroup(handle, mutations)
    const changed = this.finishMutation(before, true)
    if (changed) this.emit()
    return changed
  }
  /** Fold one operation into the open editor session, opening the session on
   *  the first fold. A caller with no editor open uses `oneShot`, which is the
   *  same decision the old funnel made with `sessionOpen: false`. */
  fold(label: string, mutation: unknown): boolean {
    const handle = this.handle
    if (!handle) return false
    if (!this.edit) this.beginEdit(label)
    const before = handle.version()
    this.apply(handle, mutation)
    return this.finishMutation(before, false)
  }

  /** Begin the coalescing edit transaction without applying anything. The
   *  dirty-flag pin is the caller's; this only opens the engine's baseline. */
  beginEdit(label: string): string | null {
    const handle = this.handle
    if (!handle) return null
    if (this.edit) return this.edit.id
    try {
      const id = handle.begin('edit')
      this.edit = { id, label }
      return id
    } catch (error) {
      throw new AssemblyMutationRefusal(
        'refused',
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  /** Close the edit session as one aggregate entry. Returns whether an entry
   *  landed; a session that netted to zero clears its baseline and pushes
   *  nothing, which is what lets the caller reconcile the dirty flag. */
  commitEdit(label?: string): { pushed: boolean } {
    const handle = this.handle
    const edit = this.edit
    if (!handle || !edit) return { pushed: false }
    this.edit = null
    const before = handle.version()
    const result = parseEngineResult(handle.commit(edit.id, label ?? edit.label))
    if (!result.ok) {
      this.emit()
      throw new AssemblyMutationRefusal(result.code ?? 'refused', result.message ?? 'the edit could not be committed')
    }
    const pushed = handle.version() !== before
    if (pushed) {
      this.historyDirty = true
      this.emit()
    }
    return { pushed }
  }

  /** Drop the edit session and rewind the document to its baseline. Returns the
   *  restored document. A session that changed nothing rewinds nothing. */
  cancelEdit(): AssemblyDoc | null {
    const handle = this.handle
    const edit = this.edit
    if (!handle || !edit) return this.doc()
    this.edit = null
    const before = handle.version()
    const result = parseEngineResult(handle.cancel(edit.id))
    if (!result.ok) {
      this.emit()
      throw new AssemblyMutationRefusal(result.code ?? 'refused', result.message ?? 'the edit could not be cancelled')
    }
    if (handle.version() !== before) this.resetJournal(handle)
    this.historyDirty = true
    return this.doc()
  }

  // ─── preview (the pattern's atomic step) ───

  beginPreview(): boolean {
    const handle = this.handle
    if (!handle) return false
    if (this.preview) return true
    if (this.edit) this.commitEdit()
    try {
      this.preview = handle.begin('preview')
      return true
    } catch (error) {
      throw new AssemblyMutationRefusal(
        'refused',
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  previewApply(mutation: unknown): boolean {
    const handle = this.handle
    if (!handle || !this.preview) return false
    const before = handle.version()
    this.applyPreview(handle, mutation)
    return this.finishMutation(before, false)
  }

  commitPreview(label: string): boolean {
    const handle = this.handle
    if (!handle || !this.preview) return false
    const id = this.preview
    this.preview = null
    const before = handle.version()
    const result = parseEngineResult(handle.commit(id, label))
    if (!result.ok) {
      this.emit()
      throw new AssemblyMutationRefusal(result.code ?? 'refused', result.message ?? 'the preview could not be committed')
    }
    const pushed = handle.version() !== before
    if (pushed) {
      this.historyDirty = true
      this.emit()
    }
    return pushed
  }

  cancelPreview(): boolean {
    const handle = this.handle
    if (!handle || !this.preview) return false
    const id = this.preview
    this.preview = null
    const before = handle.version()
    const result = parseEngineResult(handle.cancel(id))
    if (!result.ok) {
      this.emit()
      throw new AssemblyMutationRefusal(result.code ?? 'refused', result.message ?? 'the preview could not be cancelled')
    }
    const rewound = handle.version() !== before
    if (rewound) this.resetJournal(handle)
    this.historyDirty = true
    return rewound
  }

  // ─── history ───

  undo(): boolean {
    const handle = this.handle
    if (!handle) return false
    // A mid-edit undo lands the session as its own entry first, then reverts
    // exactly that entry. This is the session's own rule; doing it explicitly
    // keeps the adapter's `edit` bookkeeping in step.
    if (this.edit) this.commitEdit()
    const before = handle.version()
    const moved = handle.undo()
    if (moved) this.historyDirty = true
    // A history move installs a whole stored document, not a mutation chain.
    if (handle.version() !== before) this.resetJournal(handle)
    this.emit()
    return moved
  }

  redo(): boolean {
    const handle = this.handle
    if (!handle) return false
    if (this.edit) this.commitEdit()
    const before = handle.version()
    const moved = handle.redo()
    if (moved) this.historyDirty = true
    if (handle.version() !== before) this.resetJournal(handle)
    this.emit()
    return moved
  }

  canUndo(): boolean {
    return this.handle?.can_undo() ?? false
  }

  canRedo(): boolean {
    return this.handle?.can_redo() ?? false
  }

  stacks(): AssemblySessionStacks {
    const handle = this.handle
    if (!handle) return { undo: [], redo: [] }
    if (this.historyDirty) {
      this.cachedHistory = parseHistory(handle.history_json())
      this.historyDirty = false
    }
    return this.cachedHistory
  }

  undoEntries(): readonly AssemblySessionEntry[] {
    return this.stacks().undo
  }

  redoEntries(): readonly AssemblySessionEntry[] {
    return this.stacks().redo
  }

  undoLength(): number {
    return this.stacks().undo.length
  }

  redoLength(): number {
    return this.stacks().redo.length
  }

  undoLabels(): string[] {
    return this.stacks().undo.map(entry => entry.label)
  }

  redoLabels(): string[] {
    return this.stacks().redo.map(entry => entry.label)
  }

  // Empty both stacks without touching the document.
  clear(): void {
    this.handle?.clear_history()
    if (this.handle) this.resetJournal(this.handle)
    this.docVersion = -1
    this.cachedDoc = null
    this.edit = null
    this.preview = null
    this.historyDirty = true
    this.cachedHistory = { undo: [], redo: [] }
    this.emit()
  }

  // ─── internals ───

  private apply(handle: AssemblyWasmEngine, mutation: unknown): void {
    // The editor passes no journal: its apply path must cost exactly what it
    // did before (one execute), so the hashes and cursor are only read when a
    // recorder is attached.
    if (!this.journal) {
      this.executeOrThrow(handle, mutation)
      return
    }
    const before = handle.version()
    const cursor = handle.id_cursor()
    const beforeHash = handle.doc_hash()
    this.executeOrThrow(handle, mutation)
    // A value no-op is not a document change, so it earns no journal entry:
    // replay would apply the same no-op and verify an identical hash, but the
    // repro would claim a change that never happened.
    if (handle.version() !== before) this.record(mutation, cursor, beforeHash, handle)
  }

  // A group is one entry in the journal too: `mutation` is the whole array, so
  // a replay repeats it as one group apply and lands the same single entry.
  private applyGroup(handle: AssemblyWasmEngine, mutations: unknown[]): void {
    if (!this.journal) {
      this.executeGroupOrThrow(handle, mutations)
      return
    }
    const before = handle.version()
    const cursor = handle.id_cursor()
    const beforeHash = handle.doc_hash()
    this.executeGroupOrThrow(handle, mutations)
    if (handle.version() !== before) this.record(mutations, cursor, beforeHash, handle)
  }

  private applyPreview(handle: AssemblyWasmEngine, mutation: unknown): void {
    if (!this.journal) {
      this.previewOrThrow(handle, mutation)
      return
    }
    const before = handle.version()
    const cursor = handle.id_cursor()
    const beforeHash = handle.doc_hash()
    this.previewOrThrow(handle, mutation)
    if (handle.version() !== before) this.record(mutation, cursor, beforeHash, handle)
  }

  private executeOrThrow(handle: AssemblyWasmEngine, mutation: unknown): void {
    const result = parseEngineResult(handle.execute(JSON.stringify(mutation)))
    if (!result.ok) {
      throw new AssemblyMutationRefusal(
        result.code ?? 'refused',
        result.message ?? 'the assembly mutation was refused',
      )
    }
  }

  private executeGroupOrThrow(handle: AssemblyWasmEngine, mutations: unknown[]): void {
    const result = parseEngineResult(handle.execute_group(JSON.stringify(mutations)))
    if (!result.ok) {
      throw new AssemblyMutationRefusal(
        result.code ?? 'refused',
        result.message ?? 'the assembly mutation group was refused',
      )
    }
  }

  private previewOrThrow(handle: AssemblyWasmEngine, mutation: unknown): void {
    const result = parseEngineResult(handle.preview(JSON.stringify(mutation)))
    if (!result.ok) {
      throw new AssemblyMutationRefusal(
        result.code ?? 'refused',
        result.message ?? 'the preview step was refused',
      )
    }
  }

  private record(
    mutation: unknown,
    cursor: number,
    beforeHash: string,
    handle: AssemblyWasmEngine,
  ): void {
    this.journal?.onDocChange({
      mutation,
      id_cursor: cursor,
      id_cursor_after: handle.id_cursor(),
      seed: this.seed,
      docHashBefore: beforeHash,
      docHashAfter: handle.doc_hash(),
    })
  }

  // A rewind installs a document no mutation chain produced; the journal
  // restarts from it so what remains is always replayable.
  private resetJournal(handle: AssemblyWasmEngine): void {
    this.journal?.onDocReset(JSON.parse(handle.doc_json()), handle.doc_hash(), this.seed, handle.id_cursor())
  }

  /** A version move is a document change. `historyChanged` is false for a fold
   *  and a preview apply: the version moves but the stacks do not, so the
   *  cached mirror stays valid. */
  private finishMutation(before: number, historyChanged: boolean): boolean {
    const changed = (this.handle?.version() ?? before) !== before
    if (changed && historyChanged) this.historyDirty = true
    return changed
  }

  private emit(): void {
    this.onChange?.()
  }
}
