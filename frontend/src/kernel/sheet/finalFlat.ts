// The ended-final sheet's flat, computed on request (phase 5): a `final` End
// drops the model and flat at commit, and the recognizer runs on the finished
// body the first time a flat is asked for (the flat view, the DXF, MCP
// `measure`). The result is cached on the body's runtime `sheet` state, exactly
// like the flat mesh, and never persisted: a new build starts from the authored
// document again. The assembly bundle carries a flat only for a tracked or
// frozen body, so a final body is flattened through these part-level requests.
//
// A refusal is data, not a crash: the caller surfaces the K6 sentence where the
// request came from and keeps the folded body.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape } from '../occ/occTypes'
import type { PartSolid } from '../types3d'
import { recognizeBody, type SheetBodyResult } from './recognizeBody'
import { previousIdMap, type RecognizedSheetState, type SheetState } from './sheetState'
import { clearFinalFlatRefusal, rememberFinalFlatRefusal } from './finalFlatNotes'
import { refusalText } from './sheetMessages'
import type { SheetRecognitionRefusal } from './sheetTypes'

export type FinalFlatReply =
  | { ok: true; sheet: RecognizedSheetState }
  | { ok: false; refusal: SheetRecognitionRefusal }

/** Whether the state can answer a flat now, or needs the on-request pass. */
export function needsFinalFlat(sheet: SheetState): boolean {
  return sheet.model === null || sheet.flat === null
}

function recognized(sheet: SheetState, result: Extract<SheetBodyResult, { ok: true }>): RecognizedSheetState {
  return {
    ...sheet,
    seed: { ...sheet.seed, previous: previousIdMap(result.model) },
    model: result.model,
    flat: result.flat,
    notes: result.notes,
    roles: result.roles,
    face_uuids: result.face_uuids,
    edge_uuids: result.edge_uuids,
  }
}

/**
 * The flat for one body, recognizing an ended-final body in place when it has
 * none. The ordinary tracked or frozen body already carries its model and flat,
 * so this is a pure read there. `part.sheet` is the worker's runtime cache; the
 * caller's scope owns the recognition's temporaries.
 */
export function resolveFlatOnRequest(
  oc: OccModule,
  scope: DisposeScope,
  part: PartSolid,
  shape: OccShape,
  sheet: SheetState,
): FinalFlatReply {
  if (sheet.model !== null && sheet.flat !== null) {
    return { ok: true, sheet: sheet as RecognizedSheetState }
  }
  if (sheet.status !== 'ended_final') {
    // Unreachable by construction: only an ended-final commit drops the model
    // and flat. A state without either is a kernel bug, not a user refusal.
    throw new Error('the sheet has no recognized flat')
  }
  const result = recognizeBody(oc, scope, { solid: part, shape }, sheet.seed)
  if (!result.ok) {
    rememberFinalFlatRefusal(part.id, sheet.seed, refusalText(result.refusal))
    return { ok: false, refusal: result }
  }
  clearFinalFlatRefusal(part.id)
  const next = recognized(sheet, result)
  // Runtime cache only: a later build re-derives the state from the document.
  part.sheet = next
  return { ok: true, sheet: next }
}
