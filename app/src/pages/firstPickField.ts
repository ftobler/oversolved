import { EDITOR_SCHEMAS } from '@/components/editors/featureEditorSchemas'
import type { PartFeature } from '@/types/cad'

/**
 * The field a newly added feature arms first, so the user can start picking
 * without clicking the empty chip. The table is the per-kind choice of which
 * field to start on (an extrude starts on its sketch, a fillet on its edges);
 * the schema answers what that field names, so a part field arms as a part pick
 * and a panel that lists the document's parts knows its rows are pick targets.
 *
 * A sketch and a plane keep their first pick outside a schema field bag: the
 * sketch's top-level `plane` and the plane's `definition`.
 */
export type FirstPickField = { field: string; multi?: boolean; names?: 'body' }

export const FIRST_PICK_FIELD: Record<string, { field: string; multi?: boolean }> = {
  sketch: { field: 'plane' },
  plane: { field: 'plane' },
  extrude: { field: 'sketch', multi: true },
  revolve: { field: 'sketch', multi: true },
  sweep: { field: 'sketch', multi: true },
  wrap: { field: 'sketch' },
  fillet: { field: 'edges', multi: true },
  chamfer: { field: 'edges', multi: true },
  shell: { field: 'faces', multi: true },
  move_face: { field: 'faces', multi: true },
  delete_face: { field: 'faces', multi: true },
  hole: { field: 'sketch' },
  boolean: { field: 'target' },
  transform: { field: 'bodies', multi: true },
  mirror: { field: 'body' },
  split: { field: 'bodies', multi: true },
  delete_body: { field: 'bodies', multi: true },
  helix: { field: 'reference' },
  sheet_metal_start: { field: 'fixed_face' },
  sheet_edge_flange: { field: 'edges', multi: true },
}

export function firstPickField(kind: string): FirstPickField | undefined {
  const firstPick = FIRST_PICK_FIELD[kind]
  if (!firstPick) return undefined
  // A kind with no schema editor (the plane pick) keeps its field as it is; the
  // rest carry the schema's own flag rather than a second copy of it here.
  const definition = EDITOR_SCHEMAS[kind]?.fields.find(
    field => field.type === 'pick' && field.key === firstPick.field,
  )
  return {
    ...firstPick,
    names: definition?.type === 'pick' ? definition.names : undefined,
  }
}

/** The value the kind's first pick field holds, read the way its editor does. */
function storedFirstPickValue(feature: PartFeature, field: string): unknown {
  if (feature.kind === 'sketch') return feature.plane
  // A plane definition is one authored object (its mode decides which chip the
  // editor shows), so its presence is the whole answer; an absent definition is
  // the editor's own offset default, whose first chip is the plane.
  if (feature.kind === 'plane') return feature.definition
  const schema = EDITOR_SCHEMAS[feature.kind]
  if (!schema) return undefined
  const bag = feature as unknown as Record<string, Record<string, unknown> | undefined>
  const raw = bag[schema.subKey] ?? schema.defaults
  const data = schema.normalize ? schema.normalize(raw) : raw
  return data[field]
}

/** A pick field holds nothing when it is absent, a blank string, or a list
 *  whose every entry is blank (a hand-written doc can store nulls). */
function holdsNoPick(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value === ''
  if (Array.isArray(value)) {
    return value.every(entry => entry === undefined || entry === null || entry === '')
  }
  return false
}

/**
 * The kind's first pick field only while it holds nothing: the editor arms it on
 * open, so an empty feature starts on the only next step there is. A re-opened
 * feature whose first pick already holds values returns undefined, because its
 * next step (a radius, more edges, nothing) is not the first pick.
 */
export function firstEmptyPickField(feature: PartFeature): FirstPickField | undefined {
  const firstPick = firstPickField(feature.kind)
  if (!firstPick) return undefined
  return holdsNoPick(storedFirstPickValue(feature, firstPick.field)) ? firstPick : undefined
}
