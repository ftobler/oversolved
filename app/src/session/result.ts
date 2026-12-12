// The session's result types. An illegal state is an error Result with a
// recorded diagnostic rather than a thrown exception, so a headless driver can
// observe it; the UI adapter owns the loud voice and translates the codes into
// the pinned failLoud messages, keeping this layer framework- and
// environment-free.
export type SessionErrorCode =
  | 'no-document'
  | 'unknown-mutation'
  | 'refused'
  | 'rollback-unsynced'
  | 'preview-already-open'
  | 'preview-over-session'
  | 'edit-already-open'
  | 'unknown-transaction'

export interface SessionFailure {
  ok: false
  code: SessionErrorCode
  message: string
}

export interface SessionSuccess {
  ok: true
  createdIds: string[]
  // Present only when the apply changed nothing. The UI still treats it as a
  // success (no undo entry); a headless step uses it to report a creator whose
  // applier refused the pick instead of an ok that changed nothing.
  noOp?: boolean
  // Present only when createdIds leaves the constraints out: how many the
  // mutation minted (the rect/n-gon helpers and the mirror/pattern/fillet
  // sketch copy sugar).
  constraints?: number
  // Present only on an add_three_point_arc step: which stored arc vertex key
  // holds the given start and end points, so the next step can name the vertex
  // without guessing the CCW storage orientation.
  vertexKeys?: { start: 'start' | 'end'; end: 'start' | 'end' }
  // Present when a step replaced a dimension instead of only adding geometry:
  // fillet_corners rewrites a trimmed side's length to the overall size or the
  // straight run. The old id is gone from the document, the new one names the
  // result, so a caller can carry its label or undo bookkeeping across.
  replacedConstraints?: Array<{ from: string; to: string }>
  // Present only when a reducer scaled the document: the factor a first length
  // dimension scaled an unreferenced sketch by (the placement's camera uses it).
  scaled?: number
  // Present only on an import_dxf step: the Group constraint the import authored
  // over its rows. Created ids of the step leave it out, so `createdCount` stays
  // the imported entity count; a caller names the group through this id.
  groupId?: string
}

export interface OpenedSuccess {
  ok: true
  id: string
}

export type Result = SessionSuccess | SessionFailure

export type OpenedResult = OpenedSuccess | SessionFailure

export function okResult(
  createdIds: string[] = [],
  constraints?: number,
  vertexKeys?: SessionSuccess['vertexKeys'],
  replacedConstraints?: SessionSuccess['replacedConstraints'],
): SessionSuccess {
  return {
    ok: true,
    createdIds,
    ...(constraints === undefined ? {} : { constraints }),
    ...(vertexKeys === undefined ? {} : { vertexKeys }),
    ...(replacedConstraints === undefined ? {} : { replacedConstraints }),
  }
}

export function openedResult(id: string): OpenedSuccess {
  return { ok: true, id }
}

/** The success a dispatch returns when the apply left the document byte for
 *  byte as it was. The UI ignores the flag (no undo entry, no doc swap); the
 *  headless step outcome reads it to name a refused creator. */
export function noOpResult(): SessionSuccess {
  return { ok: true, createdIds: [], noOp: true }
}

export function errorResult(code: SessionErrorCode, message: string): SessionFailure {
  return { ok: false, code, message }
}
