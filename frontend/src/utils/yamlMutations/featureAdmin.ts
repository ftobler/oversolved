// The feature log's TypeScript adapters.
//
// Every structural edit (add, delete, reorder, suppression, visibility, rename,
// plane authoring, pick-field reordering) is the Rust reducer now. This file
// keeps the signatures the UI and the existing reducer suites call, each one
// forwarding to `applyPortedMutation`; no mutation logic lives here.
//
// Two pure helpers are not part of that path:
// - `applySetRollback` is the rollback mirror's entry, called by `DocSession`
//   after every apply. The bar's position is editor state the session copies
//   into the document, not a Mutation of its own.
// - `applySetLengthUnit` stamps an export spec in `pages/PartExportImport.tsx`,
//   a document built for export rather than the live one. The live document's
//   unit change is the Rust `set_length_unit` mutation.

import type { LengthUnit, PartDoc, PlaneDefInput, Mutation } from '@/types/cad'
import { applyPortedMutation } from '@/session/partMutationBridge'
import { warn } from './helpers'

/** The closed set of chip keys a pick-list edit may name. The drive's value
 *  rule reads it; the Rust reducer carries the same list. */
export const PICK_FIELD_NAMES = [
  'edges', 'faces', 'tools', 'bodies', 'sketch', 'path', 'targets', 'source_features',
] as const

function apply(doc: PartDoc, mutation: Mutation): void {
  applyPortedMutation(doc, mutation)
}

export function applyAddSketch(doc: PartDoc, featureId: string, label?: string, plane?: string): void {
  apply(doc, { type: 'add_sketch', featureId, label, plane })
}

export function applyDeleteFeature(doc: PartDoc, featureId: string): void {
  apply(doc, { type: 'delete_feature', featureId })
}

export function applyReorderFeatures(doc: PartDoc, featureId: string, toIndex: number): void {
  apply(doc, { type: 'reorder_features', featureId, toIndex })
}

/** Move a feature to sit directly above `beforeId` (add_plane's `before`). */
export function applyMoveFeatureBefore(doc: PartDoc, featureId: string, beforeId: string): void {
  apply(doc, { type: 'reorder_features', featureId, before: beforeId })
}

/** The reorder slot an anchor names. Kept for callers that predict the slot;
 *  the reducer resolves it identically when the payload omits `toIndex`. */
export function reorderAnchorIndex(doc: PartDoc, anchor: { before?: string; after?: string }): number | null {
  const id = anchor.before ?? anchor.after
  if (id === undefined) return null
  const at = (doc.features ?? []).findIndex(f => f.id === id)
  if (at < 0) return null
  return anchor.before !== undefined ? at : at + 1
}

export function applySetFeatureSuppression(doc: PartDoc, featureId: string, suppressed: boolean): void {
  apply(doc, { type: 'set_feature_suppression', featureId, suppressed })
}

export function applySetFeatureVisibility(doc: PartDoc, featureId: string, visible: boolean): void {
  apply(doc, { type: 'set_feature_visibility', featureId, visible })
}

export function applyRenameFeature(doc: PartDoc, featureId: string, label: string): void {
  apply(doc, { type: 'rename_feature', featureId, label })
}

export function applyToggleSketchPlaneVisibility(doc: PartDoc): void {
  apply(doc, { type: 'toggle_sketch_plane_visibility' })
}

export function applyTogglePlaneVisibility(doc: PartDoc): void {
  apply(doc, { type: 'toggle_plane_visibility' })
}

/** One-way bulk hide, used by fixtures and by no mutation; the reducer's
 *  toggle owns the user-facing flip. */
export function hidePlanes(doc: PartDoc): void {
  for (const feature of doc.features ?? []) {
    if (feature.id === 'Origin') continue
    if (feature.kind === 'plane' || feature.id === 'Top' || feature.id === 'Front' || feature.id === 'Right') {
      feature.visible = false
    }
  }
}

export function applyAddPlane(
  doc: PartDoc,
  featureId: string,
  label?: string,
  definition?: { [key: string]: unknown },
): void {
  // The definition is copied: a journaled add_plane replays its payload, and
  // rounding it in place would rewrite the record the journal still holds.
  apply(doc, {
    type: 'add_plane', featureId, label,
    ...(definition !== undefined && { definition: { ...definition } as PlaneDefInput }),
  })
}

export function applySetPlaneDefinitionField(
  doc: PartDoc,
  featureId: string,
  field: string,
  value: string | number,
): void {
  // A non-finite number crosses JSON as null; refuse the write before the
  // reducer receives a value that is neither the authored scalar nor a clear.
  if (typeof value === 'number' && !Number.isFinite(value)) {
    warn('applySetPlaneDefinitionField: refusing a non-finite number', { featureId, field, value })
    return
  }
  apply(doc, { type: 'set_plane_definition_field', featureId, field, value })
}

export function applyReorderPickField(
  doc: PartDoc,
  featureId: string,
  field: string,
  fromIndex: number,
  toIndex: number,
): void {
  apply(doc, { type: 'reorder_pick_field', featureId, field, fromIndex, toIndex })
}

export function applyClearPickField(doc: PartDoc, featureId: string, field: string): void {
  if (!(PICK_FIELD_NAMES as readonly string[]).includes(field)) {
    warn(`${applyClearPickField.name}: unknown pick field ${JSON.stringify(field)}; use one of ${PICK_FIELD_NAMES.join(', ')}`)
    return
  }
  apply(doc, { type: 'clear_pick_field', featureId, field })
}

export function applySetFeaturePlane(doc: PartDoc, featureId: string, plane: string): void {
  apply(doc, { type: 'set_feature_plane', featureId, plane })
}

// Persists where the user parked the rollback bar. "At the end of the stack"
// is the overwhelmingly common case and carries no information, so it is
// written as the absence of the key rather than as features.length -- that
// also keeps the field from going stale when features are appended later.
export function applySetRollback(doc: PartDoc, position: number | null): void {
  // Math.max(0, NaN) is NaN and a NaN bar would clamp nothing; a non-finite
  // position is rejected whole, leaving an already-parked bar where it is.
  if (position !== null && !Number.isFinite(position)) {
    warn('applySetRollback: ignoring non-finite position', position)
    return
  }
  const featureCount = doc.features?.length ?? 0
  if (position === null || position >= featureCount) {
    delete doc.rollback
    return
  }
  doc.rollback = Math.max(0, position)
}

/**
 * Reinterprets the document's stored numbers in `unit`; it never converts them.
 * Millimetres is the default and is stored as the absence of the key, so
 * switching back leaves a document byte-identical to one that never left mm.
 *
 * The live document's unit is the Rust `set_length_unit`; this stays for the
 * export page's document spec, which is not edited through the doc hook.
 */
export function applySetLengthUnit(doc: PartDoc, unit: LengthUnit): void {
  if (unit === 'mm') delete doc.length_unit
  else doc.length_unit = unit
}
