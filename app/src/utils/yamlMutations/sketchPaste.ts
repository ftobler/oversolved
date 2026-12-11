// The paste_sketch_entities applier: write one clipboard clip into a sketch as
// ordinary authored geometry. The clip format and its structural gate are
// TypeScript (utils/clipboard owns both), so this adapter validates the clip
// and hands the checked one to the Rust reducer
// (part-core/src/mutations/sketch/paste.rs), which mints the ids, converts the
// unit, applies the offset and rewrites the carried constraints. One paste is
// one mutation and one undo entry, in the same document or another.

import type { PartDoc, SketchEntitiesClip } from '@/types/cad'
import { findSketchFeature, MutationRefusal } from './helpers'
import { validateClip, PASTE_NEEDS_SKETCH } from '@/utils/clipboard/sketchClipboard'
import { applyPortedMutation } from '@/session/partMutationBridge'

/** The offset as a finite pair. Checked here, before the crossing, because the
 *  bridge's non-finite guard would turn a bad offset into a silent no-op
 *  instead of the sentence the toast shows. */
function finiteOffset(offset: readonly number[] | undefined): [number, number] | undefined {
  if (offset === undefined) return undefined
  if (offset.length !== 2 || offset.some(v => !Number.isFinite(v))) {
    throw new MutationRefusal('The paste offset must be a finite [x, y] point.')
  }
  return [offset[0], offset[1]]
}

/**
 * Paste one clip into the sketch `featureId`, offset by `offset` in the target
 * document unit. Throws a MutationRefusal (with the exact sentence the toast
 * shows) on anything the clipboard cannot be: no open sketch, a malformed clip,
 * a unit it does not read, or a sketch too full for the rows. A refusal leaves
 * the document untouched.
 */
export function applyPasteSketchEntities(
  doc: PartDoc,
  m: { featureId: string; clip: SketchEntitiesClip; offset?: [number, number] | number[] },
): void {
  if (findSketchFeature(doc, m.featureId) === undefined) throw new MutationRefusal(PASTE_NEEDS_SKETCH)

  const checked = validateClip(m.clip)
  if ('reason' in checked) throw new MutationRefusal(checked.reason)

  // The capacity refusal is the reducer's, so a full sketch pasted at a broken
  // offset now hears about the offset first; either way nothing is written.
  const offset = finiteOffset(m.offset)
  applyPortedMutation(doc, {
    type: 'paste_sketch_entities', featureId: m.featureId, clip: checked,
    ...(offset !== undefined ? { offset } : {}),
  })
}
