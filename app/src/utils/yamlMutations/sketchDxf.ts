// The DXF profile writer: one mutation appends every parsed entity to a sketch
// as ordinary authored geometry, so the import is one undo entry and every
// entity is editable by the existing tools. The parser owns the file contract
// and stays here; the document core never sees DXF text. This adapter parses
// and hands the parsed rows to the Rust reducer
// (part-core/src/mutations/sketch/import.rs) in the payload's internal
// `entities` field, which the published catalog does not list.

import type { Mutation, PartDoc } from '@/types/cad'
import { parseDxfProfile } from '@/utils/dxfImport'
import { lengthUnitOf } from '@/utils/lengthUnit'
import { allFinite, findSketchFeature, warn } from './helpers'
import { applyPortedMutation } from '@/session/partMutationBridge'

/**
 * The DXF profile writer: one mutation appends every parsed entity to a sketch
 * as authored geometry, held by one Group constraint so the import arrives at
 * its two translations and one rotation of freedom. Deleting that one constraint
 * hands back free-form geometry; `group: false` imports without it for a client
 * that wants to constrain the rows itself. Either way the whole import is one
 * undo step.
 */
export function applyImportDxf(
  doc: PartDoc,
  featureId: string,
  content: string,
  layers?: readonly string[],
  group?: boolean,
): void {
  let profile
  try {
    profile = parseDxfProfile(content, lengthUnitOf(doc.length_unit), layers === undefined ? undefined : { layers })
  } catch (e) {
    // The picker and the drive value rule report the refusal before dispatch;
    // a direct internal caller gets a loud no-op instead of a half import.
    warn('applyImportDxf: refusing DXF', e)
    return
  }
  // A refused file must not even create the empty entity containers, and a
  // missing sketch is the reducer's silent no-op; skip the crossing for both.
  if (findSketchFeature(doc, featureId) === undefined) return
  // The parser checks each coordinate; a row it let through non-finite is
  // dropped here, row by row, because the crossing refuses a whole payload
  // carrying one.
  const entities = profile.entities
    .filter(entity => allFinite(entity.params))
    .map(entity => ({ kind: entity.kind, params: entity.params }))
  applyPortedMutation(doc, {
    type: 'import_dxf', featureId,
    ...(group !== undefined ? { group } : {}),
    entities,
  } as Mutation)
}
