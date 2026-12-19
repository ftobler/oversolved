// The edit-reference set: every pick value the open feature editor's fields
// hold, derived from the document on read. The viewport feeds it to the one
// highlight path so an open feature shows its picked references whether or not
// a chip is armed, without mirroring them into `normalSelection` (which drives
// selection consumers beyond highlighting).
//
// The schema fields come from `EDITOR_SCHEMAS` through the same normalized
// reader the feature form and `firstEmptyPickField` use. The bespoke sketch and
// plane editors keep their picks outside a schema field bag, so their stored
// values are read here too.

import { EDITOR_SCHEMAS, featureSchemaData } from '@/components/editors/featureEditorSchemas'
import type { SchemaData, PickFieldDef } from '@/components/editors/widgets/fieldTypes'
import type { PartFeature } from '@/types/cad'

export const EMPTY_EDIT_REFERENCES: ReadonlySet<string> = new Set<string>()

function pickValuesFor(field: PickFieldDef, data: SchemaData): string[] {
  const raw = data[field.key]
  const normalized = field.normalize ? field.normalize(raw, data) : raw
  const list = Array.isArray(normalized) ? normalized : typeof normalized === 'string' ? [normalized] : []
  return list.filter((value): value is string => typeof value === 'string' && value !== '')
}

const PLANE_MODE_PICKS: Record<string, readonly string[]> = {
  offset: ['plane'],
  mid_plane: ['plane', 'plane2'],
  plane_point: ['plane', 'point'],
  three_point: ['p1', 'p2', 'p3'],
  line_angle: ['line'],
  edge_point: ['edge', 'point'],
  on_face: ['face'],
  on_face_edge_angle: ['face', 'edge'],
  origin_rotation: ['origin'],
}

function topLevelPickValues(feature: PartFeature): string[] {
  if (feature.kind === 'sketch') {
    const plane = (feature as { plane?: unknown }).plane
    return typeof plane === 'string' && plane !== '' ? [plane] : []
  }
  if (feature.kind === 'plane') {
    const definition = (feature as { definition?: Record<string, unknown> }).definition ?? {}
    const mode = typeof definition.mode === 'string' ? definition.mode : 'offset'
    const fields = PLANE_MODE_PICKS[mode]
    if (fields === undefined) return []
    return fields
      .map((field) => definition[field])
      .filter((value): value is string => typeof value === 'string' && value !== '')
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
  return values.length === 0 ? EMPTY_EDIT_REFERENCES : new Set(values)
}
