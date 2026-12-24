// The edit-reference set: every pick value the open feature editor's fields
// hold, derived from the document on read. The viewport feeds it to the one
// highlight path so an open feature shows its picked references whether or not
// a chip is armed, without mirroring them into `normalSelection` (which drives
// selection consumers beyond highlighting).
//
// The schema fields come from `EDITOR_SCHEMAS` through the same normalized
// reader the feature form and `firstEmptyPickField` use. The bespoke plane
// editor keeps its picks outside a schema field bag, so its stored values are
// read here too. A sketch holds no edit reference: its plane is the ground the
// user draws on, and a face painted for the whole edit reads as a selection.

import { EDITOR_SCHEMAS, featureSchemaData } from './featureEditorSchemas'
import type { SchemaData, PickFieldDef } from './widgets/fieldTypes'
import type { PartFeature } from '@/types/cad'
import { partIdsOfPick } from '@/utils/query/partIdOfPick'

export const EMPTY_EDIT_REFERENCES: ReadonlySet<string> = new Set<string>()

/** Schema pick fields with a transform store the always-absolute form
 *  (`@sketch/entity` or `@sketch/entity/vertex`), while the sketch highlighters
 *  key on the viewport selection ids (`entity:` / `vertex:`). Convert one back
 *  when it names a sketch in the document; every other query passes through. */
function canonicalSketchRef(value: string, sketchIds: ReadonlySet<string>): string {
  if (!value.startsWith('@')) return value
  const parts = value.slice(1).split('/')
  if (parts.length !== 2 && parts.length !== 3) return value
  const [sketchId, eid, sub] = parts
  if (!sketchIds.has(sketchId) || eid === '') return value
  if (parts.length === 2) return `entity:${sketchId}:${eid}`
  return sub === '' ? value : `vertex:${sketchId}:${eid}:${sub}`
}

function pickValuesFor(field: PickFieldDef, data: SchemaData): string[] {
  const raw = data[field.key]
  const normalized = field.normalize ? field.normalize(raw, data) : raw
  const list = Array.isArray(normalized) ? normalized : typeof normalized === 'string' ? [normalized] : []
  return list.filter((value): value is string => typeof value === 'string' && value !== '')
}

function pickStrings(values: readonly unknown[]): string[] {
  return values.filter((value): value is string => typeof value === 'string' && value !== '')
}

function topLevelPickValues(feature: PartFeature): string[] {
  if (feature.kind === 'plane') {
    const d = feature.definition ?? {}
    switch (d.mode ?? 'offset') {
      case 'offset': return pickStrings([d.plane])
      case 'mid_plane': return pickStrings([d.plane, d.plane2])
      case 'plane_point': return pickStrings([d.plane, d.point])
      case 'three_point': return pickStrings([d.p1, d.p2, d.p3])
      case 'line_angle': return pickStrings([d.line])
      case 'edge_point': return pickStrings([d.edge, d.point])
      case 'on_face': return pickStrings([d.face])
      case 'on_face_edge_angle': return pickStrings([d.face, d.edge])
      case 'origin_rotation': return pickStrings([d.origin])
      default: return []
    }
  }
  return []
}

/** The pick values the open feature's editor holds. No open feature, or one
 *  whose fields hold nothing, returns the shared empty set. */
export function editReferencesFor(
  editingFeatureId: string | null,
  features: readonly PartFeature[],
): ReadonlySet<string> {
  if (editingFeatureId === null) return EMPTY_EDIT_REFERENCES
  const feature = features.find((candidate) => candidate.id === editingFeatureId)
  if (feature === undefined) return EMPTY_EDIT_REFERENCES

  const values: string[] = topLevelPickValues(feature)
  const schema = EDITOR_SCHEMAS[feature.kind]
  if (schema !== undefined) {
    const data = featureSchemaData(feature)
    for (const field of schema.fields) {
      if (field.type !== 'pick') continue
      values.push(...pickValuesFor(field, data))
    }
  }
  if (values.length === 0) return EMPTY_EDIT_REFERENCES
  const sketchIds = new Set(
    features.filter((candidate) => candidate.kind === 'sketch').map((candidate) => candidate.id),
  )
  return new Set(values.map((value) => canonicalSketchRef(value, sketchIds)))
}

/** The part ids an edit-reference set names directly or through a feature ref
 *  (`@ex1` in Delete Part or a pattern source). Face/edge queries stay with the
 *  primitive highlighters and are not widened to their whole part. */
export function editReferencePartIds(
  editReferences: ReadonlySet<string>,
  stores: ReadonlyArray<Record<string, { created_by: string }> | null | undefined>,
): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const value of editReferences) {
    const ref = value.startsWith('body:') ? '@' + value.slice('body:'.length) : value
    if (!ref.startsWith('@') || ref.includes('/') || ref.length < 2) continue
    for (const store of stores) {
      for (const id of partIdsOfPick(ref, store)) ids.add(id)
    }
  }
  return ids.size === 0 ? EMPTY_EDIT_REFERENCES : ids
}
