// The TypeScript face of the Rust part session.
//
// Rust owns the live document, its history, transactions and id source. This
// handle is a thin JSON adapter: the host reconciles `docJson()` into its own
// object once per version, and every mutation crosses under `json()`. It
// imports no store and no React, so the session runs headless in node.

import type { PartDoc, Mutation } from '@/types/cad'
import type { PartSessionEngine, PartLoadEngineClass } from '@/wasm-kernel/docWasm'
import type { SessionErrorCode } from '@/session/result'

export interface PartApplied {
  ok: true
  created: string[]
  touched: string[]
  noOp: boolean
  // The factor a reducer scaled the document by: the placement value box's
  // camera follows it. Absent on every other reply.
  scaled?: number
}

export interface PartFailure {
  ok: false
  code: SessionErrorCode
  message: string
}

export type PartResult = PartApplied | PartFailure

export interface PartMove {
  direction: 'undo' | 'redo'
  entry: { label: string; doc: PartDoc; meta?: Mutation }
  inSession: boolean
}

export interface PartHistoryEntry {
  label: string
  doc: PartDoc
  meta?: Mutation
}

export interface PartTransaction {
  id: string
  kind: 'preview' | 'edit' | 'placement'
}

/** The seed crosses as four little-endian bytes, matching Rust's
 *  `seed_from_bytes` and `drive/seededIds.ts`. */
export function sessionSeedBytes(seed: number): Uint8Array {
  const value = seed >>> 0
  return Uint8Array.from([
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ])
}

/** Open a live part session over the host's current document. */
export function openPartSession(
  engineClass: PartLoadEngineClass,
  doc: PartDoc,
  seed: number,
  historyCap: number,
): PartSessionHandle {
  if (!engineClass.open_live) {
    throw new Error('the doc-wasm package has no PartEngine.open_live; run `just wasm`')
  }
  return new PartSessionHandle(
    engineClass.open_live(JSON.stringify(doc), 'part', sessionSeedBytes(seed), historyCap),
  )
}

export class PartSessionHandle {
  private readonly engine: PartSessionEngine

  constructor(engine: PartSessionEngine) {
    this.engine = engine
  }

  version(): number {
    return this.engine.version()
  }

  docJson(): string {
    return this.engine.doc_json()
  }

  hash(): string {
    return this.engine.doc_hash()
  }

  // The authored projection's hash, invariant under the solver write-back.
  authoredHash(): string {
    return this.engine.authored_hash()
  }

  setContext(contextJson: string): void {
    const text = this.engine.set_context(contextJson)
    const reply = JSON.parse(text) as { ok?: boolean; message?: string }
    if (reply.ok === false) throw new Error(reply.message ?? 'the part context was refused')
  }

  execute(mutation: Mutation): PartResult {
    return parseResult(this.engine.execute(JSON.stringify(mutation)))
  }

  preview(mutation: Mutation): PartResult {
    return parseResult(this.engine.preview(JSON.stringify(mutation)))
  }

  executeGroup(mutations: Mutation[]): PartResult {
    return parseResult(this.engine.execute_group(JSON.stringify(mutations)))
  }

  undo(): boolean {
    return this.engine.undo()
  }

  redo(): boolean {
    return this.engine.redo()
  }

  canUndo(): boolean {
    return this.engine.can_undo()
  }

  canRedo(): boolean {
    return this.engine.can_redo()
  }

  lastMove(): PartMove | null {
    const text = this.engine.last_move_json()
    if (text === 'null') return null
    const raw = JSON.parse(text) as {
      direction: 'undo' | 'redo'
      entry: { label: string; doc: PartDoc; meta?: Mutation }
      in_session: boolean
    }
    return { direction: raw.direction, entry: raw.entry, inSession: raw.in_session }
  }

  begin(kind: 'preview' | 'edit' | 'placement', options: { baseline?: PartDoc; suppressed?: boolean; adopt?: string[] } = {}): string {
    const payload = JSON.stringify(options)
    return this.engine.begin(kind, payload === '{}' ? undefined : payload)
  }

  commit(id: string, label?: string, meta?: Mutation): { ok: true; pushed: boolean } | PartFailure {
    const text = this.engine.commit(id, label, meta === undefined ? undefined : JSON.stringify(meta))
    return parseAck(text, 'pushed') as { ok: true; pushed: boolean } | PartFailure
  }

  cancel(id: string): { ok: true; rewound: boolean } | PartFailure {
    const text = this.engine.cancel(id)
    return parseAck(text, 'rewound') as { ok: true; rewound: boolean } | PartFailure
  }

  historyLabels(): { undo: string[]; redo: string[] } {
    return JSON.parse(this.engine.history_json()) as { undo: string[]; redo: string[] }
  }

  historyEntries(): { undo: PartHistoryEntry[]; redo: PartHistoryEntry[] } {
    return JSON.parse(this.engine.history_entries_json()) as {
      undo: PartHistoryEntry[]
      redo: PartHistoryEntry[]
    }
  }

  transactions(): PartTransaction[] {
    return JSON.parse(this.engine.transactions_json()) as PartTransaction[]
  }

  idCursor(): number {
    return this.engine.id_cursor()
  }

  seekId(index: number): void {
    this.engine.seek_id(index)
  }

  reseed(seed: number): void {
    this.engine.reseed(seed >>> 0)
  }

  applyDerived(doc: PartDoc, baseVersion: number, pruneStyle: boolean): { ok: true } | PartFailure {
    const text = this.engine.apply_derived(JSON.stringify(doc), baseVersion, pruneStyle)
    return parseAck(text) as { ok: true } | PartFailure
  }

  pushUndo(label: string, doc: PartDoc, meta?: Mutation): void {
    const text = this.engine.push_undo(
      label,
      JSON.stringify(doc),
      meta === undefined ? undefined : JSON.stringify(meta),
    )
    const reply = JSON.parse(text) as { ok?: boolean; message?: string }
    if (reply.ok === false) throw new Error(reply.message ?? 'the undo push was refused')
  }

  dispose(): void {
    this.engine.free()
  }
}

function parseResult(text: string): PartResult {
  try {
    const value = JSON.parse(text) as {
      ok?: boolean
      code?: string
      message?: string
      created?: string[]
      touched?: string[]
      no_op?: boolean
      scaled?: number
    }
    if (value.ok === true) {
      return {
        ok: true,
        created: value.created ?? [],
        touched: value.touched ?? [],
        noOp: value.no_op === true,
        ...(typeof value.scaled === 'number' && Number.isFinite(value.scaled) && { scaled: value.scaled }),
      }
    }
    return {
      ok: false,
      code: (value.code as SessionErrorCode | undefined) ?? 'refused',
      message: value.message ?? 'the part change was refused',
    }
  } catch {
    return {
      ok: false,
      code: 'unknown-mutation',
      message: 'the part engine returned a malformed result',
    }
  }
}

interface AckReply {
  ok: true
  pushed?: boolean
  rewound?: boolean
  trimmed?: number
  prune_style?: boolean
}

function parseAck(text: string, field?: 'pushed' | 'rewound'): AckReply | PartFailure {
  try {
    const value = JSON.parse(text) as AckReply & {
      ok?: boolean
      code?: string
      message?: string
    }
    if (value.ok === true) return value as AckReply
    return {
      ok: false,
      code: (value.code as SessionErrorCode | undefined) ?? 'refused',
      message: typeof value.message === 'string' ? value.message : 'the part change was refused',
    }
  } catch {
    return {
      ok: false,
      code: 'refused',
      message: `the part engine returned a malformed ${field ?? 'reply'}`,
    }
  }
}

/** Parse a refusal thrown by a wasm method (`begin`, `open_live`). */
export function partFailureFromThrown(error: unknown): PartFailure {
  const text = typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : String(error)
  try {
    const report = JSON.parse(text) as { code?: string; message?: string }
    if (typeof report.message === 'string') {
      return {
        ok: false,
        code: (report.code as SessionErrorCode | undefined) ?? 'refused',
        message: report.message,
      }
    }
  } catch {
    // A wasm trap or a malformed refusal is still a failed step; keep the text.
  }
  return { ok: false, code: 'refused', message: text }
}
