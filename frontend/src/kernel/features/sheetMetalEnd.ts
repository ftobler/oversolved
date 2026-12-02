// The End leaf (spine, "`sheet_metal_end`"): name the tracked body and ask the
// transaction to end it. Like every leaf it never writes `sheet` and never
// recognizes (K4); the transaction commits the status, keeping the model and
// flat for `frozen` and dropping them for `final`.
//
// The start reference is authored intent, so the leaf resolves it by feature
// id. An empty reference is allowed when exactly one sheet is tracked, which
// is what the command produces; a second End sees no tracked body (the first
// already ended it) and refuses, as does an End placed before its start.

import type { PartSolid } from '../types3d'
import type { Repository } from '../query'
import type { DisposeScope } from '../occ/disposeScope'
import type { HandleTable } from '../occ/handleTable'
import type { OccModule } from '../occ/occTypes'
import { featureKindWord } from '@/utils/core/displayNames'
import { finalFlatRefusalNote } from '../sheet/finalFlatNotes'

type Dict = Record<string, unknown>

/** Strip the `@` ref prefix the schema stores and the form tolerates. */
function startIdOf(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  return trimmed.startsWith('@') ? trimmed.slice(1) : trimmed
}

function startLabel(featuresById: Record<string, Dict>, id: string): string {
  const feature = featuresById[id]
  const label = typeof feature?.label === 'string' ? feature.label.trim() : ''
  return label !== '' ? label : 'Convert to sheet metal'
}

function flatOf(params: Dict): 'frozen' | 'final' {
  return params.flat === 'final' ? 'final' : 'frozen'
}

export function solveSheetMetalEnd(
  _oc: OccModule,
  _scope: DisposeScope,
  _table: HandleTable,
  feature: Record<string, unknown>,
  _globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  featuresById: Record<string, Dict> = {},
): Record<string, unknown> {
  const params = (feature.sheet_metal_end ?? {}) as Dict
  const start = startIdOf(params.start)
  const tracked = Object.entries(partStore)
    .filter(([, part]) => part.sheet?.status === 'tracked')
    .map(([id, part]) => ({ id, start: part.sheet?.start ?? '' }))
  let found: { id: string; start: string } | undefined
  if (start === '') {
    if (tracked.length > 1) {
      throw new Error('several sheets are tracked; name the start this End closes')
    }
    found = tracked[0]
    if (found === undefined) throw new Error('no sheet is tracked here')
  } else {
    found = tracked.find((part) => part.start === start)
    if (found === undefined) {
      throw new Error(`no sheet from ${startLabel(featuresById, start)} is tracked here`)
    }
  }
  const flat = flatOf(params)
  const note = flat === 'final'
    ? finalFlatRefusalNote(found.id, partStore[found.id]?.sheet?.seed)
    : undefined
  return {
    status: 'ok',
    body_id: found.id,
    body_ids: [found.id],
    // The transaction reads this: status and the start the feature closes. A
    // second End for the same start finds no tracked body and never reaches it.
    endSheet: { body: found.id, start: found.start, flat },
    // A final flat refusal surfaces where it was requested; the End row shows
    // it on the next build as the yellow sheet note.
    ...(note !== undefined && { sheet_note: note }),
  }
}

/** The tree row's word for the kind, exported so a form or reply can name it
 *  without importing the display helper. */
export const SHEET_METAL_END_WORD = featureKindWord('sheet_metal_end')
