// The editor-facing adapter over one Rust drawing handle. It is the only place
// the page's `session/result.ts` vocabulary meets the engine's result shape, so
// commands and edit cards keep one Result type across editors. No second
// document: `doc()` is the engine's version-keyed snapshot.

import type { DrawingDoc } from '@/types/generated/drawing'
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
  const begin = (kind: DrawingTransactionKind): Result & { id?: string } => {
    const started = handle.begin(kind)
    if (!started.ok) return errorResult(started.code, started.message)
    previewOpen = kind === 'preview'
    return { ...okResult(started.created), id: started.id }
  }
  // A commit or cancel notifies subscribers as the version settles, so the
  // preview flag must already be false when that listener runs.
  const finish = (call: () => DrawingResult): Result => {
    const was = previewOpen
    previewOpen = false
    const result = asResult(call())
    if (!result.ok) previewOpen = was
    return result
  }
  return {
    handle,
    version: () => handle.version(),
    doc: () => handle.doc(),
    subscribe: listener => handle.subscribe(listener),
    execute: mutation => {
      // Any non-dead execute escapes an open preview before recording.
      const escaped = previewOpen
      previewOpen = false
      const result = asResult(handle.execute(mutation))
      if (!result.ok && escaped) previewOpen = true
      return result
    },
    executeGroup: mutations => {
      const escaped = previewOpen
      previewOpen = false
      const result = asResult(handle.executeGroup([...mutations]))
      if (!result.ok && escaped) previewOpen = true
      return result
    },
    begin,
    preview: mutation => {
      const result = asResult(handle.preview(mutation))
      if (result.ok) previewOpen = true
      return result
    },
    commit: (id, label) => finish(() => handle.commit(id, label)),
    cancel: id => finish(() => handle.cancel(id)),
    undo: () => {
      previewOpen = false
      return handle.undo()
    },
    redo: () => {
      previewOpen = false
      return handle.redo()
    },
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
    },
  }
}

export function openDrawingSession(
  yamlText: string,
  options?: DrawingOpenOptions,
): { ok: true; session: DrawingSession } | { ok: false; code: string; message: string } {
  const opened = openDrawing(yamlText, options)
  if (!opened.ok) return { ok: false, code: opened.code, message: opened.message }
  return { ok: true, session: wrapDrawingSession(opened.handle) }
}

export function newDrawingSession(
  standard: 'iso' | 'ansi',
  options?: DrawingOpenOptions,
): { ok: true; session: DrawingSession } | { ok: false; code: string; message: string } {
  const opened = newDrawing(standard, options)
  if (!opened.ok) return { ok: false, code: opened.code, message: opened.message }
  return { ok: true, session: wrapDrawingSession(opened.handle) }
}
