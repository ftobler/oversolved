// The editor-facing adapter over one Rust drawing handle. It is the only place
// the page's `session/result.ts` vocabulary meets the engine's result shape, so
// commands and edit cards keep one Result type across editors. No second
// document: `doc()` is the engine's version-keyed snapshot.

import type { DrawingDoc } from '@/types/generated/drawing'
import type { SkippedFeature } from '@/persistence/docSchema'
import { okResult, errorResult, type Result } from '@/session/result'
import type {
  DrawingHandle,
  DrawingHistory,
  DrawingOpenOptions,
  DrawingResult,
  DrawingTransactionKind,
} from './engine'
import { newDrawing, openDrawing } from './engine'

export interface DrawingSession {
  handle: DrawingHandle
  version(): number
  doc(): DrawingDoc
  subscribe(listener: () => void): () => void
  subscribePreview(listener: () => void): () => void
  execute(mutation: unknown): Result
  // One all-or-nothing batch, one undo entry. Empty group is an ok no-op.
  executeGroup(mutations: readonly unknown[]): Result
  begin(kind: DrawingTransactionKind): Result & { id?: string }
  preview(mutation: unknown): Result
  commit(id: string, label?: string): Result
  cancel(id: string): Result
  undo(): boolean
  redo(): boolean
  canUndo(): boolean
  canRedo(): boolean
  history(): DrawingHistory
  openEdit(): Result & { id?: string }
  commitEdit(id: string, label?: string): Result
  cancelEdit(id: string): Result
  beginPreview(): Result & { id?: string }
  commitPreview(id: string, label?: string): Result
  cancelPreview(id: string): Result
  /** Whether a preview gesture is open; the editor defers host refreshes while
   *  one is, since drags move geometry without changing projection requests. */
  inPreview(): boolean
  dispose(): void
}

function asResult(result: DrawingResult): Result {
  if (result.ok) {
    return okResult(result.created)
  }
  return errorResult(result.code, result.message)
}

export function wrapDrawingSession(handle: DrawingHandle): DrawingSession {
  let previewOpen = false
  const previewListeners = new Set<() => void>()
  const announcePreview = (previous: boolean) => {
    if (previewOpen === previous) return
    for (const listener of previewListeners) listener()
  }
  const begin = (kind: DrawingTransactionKind): Result & { id?: string } => {
    const was = previewOpen
    // Beginning an edit over an open preview commits that preview and can bump
    // the version, so the flag must already be false when subscribers run.
    previewOpen = kind === 'preview'
    const started = handle.begin(kind)
    if (!started.ok) {
      previewOpen = was
      return errorResult(started.code, started.message)
    }
    announcePreview(was)
    return { ...okResult(started.created), id: started.id }
  }
  // A commit or cancel notifies subscribers as the version settles, so the
  // preview flag must already be false when that listener runs. A failed call
  // leaves the open transaction alone.
  const finish = (call: () => DrawingResult): Result => {
    const was = previewOpen
    previewOpen = false
    const result = asResult(call())
    if (!result.ok) previewOpen = was
    announcePreview(was)
    return result
  }
  // An execute escapes an open preview before recording, except a dead or
  // empty no-op that returns before the escape and leaves the preview open.
  // A version move distinguishes the escape from those no-ops.
  const executeWith = (call: () => DrawingResult): Result => {
    const was = previewOpen
    const before = handle.version()
    previewOpen = false
    const result = asResult(call())
    if (was && (!result.ok || handle.version() === before)) previewOpen = true
    announcePreview(was)
    return result
  }
  // Undo and redo can close a preview or fail while leaving an unchanged
  // preview open. A version move is the reliable sign the preview closed;
  // when the version stayed put the preview remains.
  const moveHistory = (undo: boolean): boolean => {
    const was = previewOpen
    const before = handle.version()
    previewOpen = false
    const moved = undo ? handle.undo() : handle.redo()
    if (was && handle.version() === before) previewOpen = true
    announcePreview(was)
    return moved
  }
  return {
    handle,
    version: () => handle.version(),
    doc: () => handle.doc(),
    subscribe: listener => handle.subscribe(listener),
    subscribePreview: listener => {
      previewListeners.add(listener)
      return () => previewListeners.delete(listener)
    },
    execute: mutation => executeWith(() => handle.execute(mutation)),
    executeGroup: mutations => executeWith(() => handle.executeGroup([...mutations])),
    begin,
    preview: mutation => {
      const was = previewOpen
      previewOpen = true
      const result = asResult(handle.preview(mutation))
      if (!result.ok) previewOpen = was
      announcePreview(was)
      return result
    },
    commit: (id, label) => finish(() => handle.commit(id, label)),
    cancel: id => finish(() => handle.cancel(id)),
    undo: () => moveHistory(true),
    redo: () => moveHistory(false),
    canUndo: () => handle.canUndo(),
    canRedo: () => handle.canRedo(),
    history: () => handle.history(),
    openEdit: () => begin('edit'),
    commitEdit: (id, label) => finish(() => handle.commit(id, label)),
    cancelEdit: id => finish(() => handle.cancel(id)),
    beginPreview: () => begin('preview'),
    commitPreview: (id, label) => finish(() => handle.commit(id, label)),
    cancelPreview: id => finish(() => handle.cancel(id)),
    inPreview: () => previewOpen,
    dispose: () => {
      previewOpen = false
      handle.dispose()
      previewListeners.clear()
    },
  }
}

export function openDrawingSession(
  yamlText: string,
  options?: DrawingOpenOptions,
): { ok: true; session: DrawingSession; skipped: SkippedFeature[] } | { ok: false; code: string; message: string } {
  const opened = openDrawing(yamlText, options)
  if (!opened.ok) return { ok: false, code: opened.code, message: opened.message }
  return { ok: true, session: wrapDrawingSession(opened.handle), skipped: opened.skipped }
}

export function newDrawingSession(
  options?: DrawingOpenOptions,
): { ok: true; session: DrawingSession; skipped: SkippedFeature[] } | { ok: false; code: string; message: string } {
  const opened = newDrawing(options)
  if (!opened.ok) return { ok: false, code: opened.code, message: opened.message }
  return { ok: true, session: wrapDrawingSession(opened.handle), skipped: opened.skipped }
}
