import { EDITOR_SCHEMAS, featureSchemaData } from '@/components/editors/featureEditorSchemas'
import { isFieldVisible } from '@/components/editors/fieldVisibility'
import type { SchemaData } from '@/components/editors/widgets/fieldTypes'
import type { PartFeature } from '@/types/cad'
import { mirrorSubject } from '@/utils/core/mirrorSubject'
import { patternSubject } from '@/utils/core/patternSubject'

/**
 * The field a newly added feature arms first, so the user can start picking
 * without clicking the empty chip. The table is the per-kind choice of which
 * field to start on (an extrude starts on its sketch, a fillet on its edges),
 * and an entry may be a function of the feature's schema data when the editor
 * shows a different first field by mode (a feature-subject mirror or pattern
 * shows its source features, not its source part). The schema answers what
 * that field names, so a part field arms as a part pick and a panel that lists
 * the document's parts knows its rows are pick targets.
 *
 * A sketch and a plane keep their first pick outside a schema field bag: the
 * sketch's top-level `plane` and the plane's `definition`.
 */
export type FirstPickField = { field: string; multi?: boolean; names?: 'body' | 'feature' }
type FirstPickChoice = { field: string; multi?: boolean }
type SchemaBag = SchemaData
type FirstPickEntry = FirstPickChoice | ((data: SchemaBag) => FirstPickChoice)

const patternFirstPick = (data: SchemaBag): FirstPickChoice =>
  patternSubject(data) === 'feature'
    ? { field: 'source_features', multi: true }
    : { field: 'source_body' }

export const FIRST_PICK_FIELD: Record<string, FirstPickEntry> = {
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
  hole: { field: 'sketch', multi: true },
  surface_mark: { field: 'faces', multi: true },
  boolean: { field: 'target' },
  transform: { field: 'bodies', multi: true },
  mirror: (data) => mirrorSubject(data) === 'feature'
    ? { field: 'source_features', multi: true }
    : { field: 'body' },
  split: { field: 'bodies', multi: true },
  delete_body: { field: 'bodies', multi: true },
  linear_pattern: patternFirstPick,
  circular_pattern: patternFirstPick,
  curve_pattern: patternFirstPick,
  instance_pattern: patternFirstPick,
  helix: { field: 'reference' },
  sheet_metal_start: { field: 'fixed_face' },
  sheet_edge_flange: { field: 'edges', multi: true },
  sheet_bend: { field: 'line' },
}

/** Resolve the kind's first pick for the data its editor shows; absent data
 *  falls back to the schema's own defaults. */
export function firstPickField(kind: string, data?: SchemaBag): FirstPickField | undefined {
  const entry = FIRST_PICK_FIELD[kind]
  if (!entry) return undefined
  const schema = EDITOR_SCHEMAS[kind]
  // A partial caller bag still sees the schema defaults a showWhen predicate
  // may read, exactly as the form does.
  const bag: SchemaBag = data === undefined
    ? schema?.defaults ?? {}
    : { ...schema?.defaults, ...data }
  const choice = typeof entry === 'function' ? entry(bag) : entry
  // A kind with no schema editor (the plane pick) keeps its field as it is; the
  // rest carry the schema's own flag rather than a second copy of it here.
  const definition = schema?.fields.find(
    field => field.type === 'pick' && field.key === choice.field,
  )
  // An entry the schema hides for the feature's current data is not offered:
  // auto-arming it would send the next viewport click to a row nobody sees.
  if (definition && !isFieldVisible(definition, bag)) return undefined
  return {
    ...choice,
    names: definition?.type === 'pick' ? definition.names : undefined,
  }
}

/** Whether a fresh add should seed the kind's first pick field from the
 *  selection it was added from. An add that already carries a value for that
 *  field (a seeded mutation or a command extra) must skip the chip seed: a
 *  single incoming id on a held value is a removal pick, so the seed would
 *  unseed the feature it was meant to fill. */
export function shouldSeedFirstPick(firstPick: FirstPickField, addExtra?: SchemaBag): boolean {
  if (addExtra === undefined) return true
  const value = addExtra[firstPick.field]
  if (typeof value === 'string') return value === ''
  if (Array.isArray(value)) {
    return !value.some(entry => typeof entry === 'string' && entry !== '')
  }
  return true
}

/**
 * The two kinds whose first pick value sits outside a schema field bag, with
 * the table field each one reads. The pair is checked against the table before
 * it is used, so renaming the entry cannot silently read the wrong place: a
 * disagreement arms nothing.
 */
function topLevelFirstPick(feature: PartFeature): { field: string; value: unknown } | undefined {
  switch (feature.kind) {
    // The sketch editor's Plane chip is the feature's top-level plane.
    case 'sketch': return { field: 'plane', value: feature.plane }
    // The plane editor's chips live in the definition, and its mode decides
    // which one comes first, so a stored definition is what the editor reads.
    // An absent or empty definition is the editor's own offset default, whose
    // first chip is the plane (an empty object is empty, see holdsNoPick).
    case 'plane': return { field: 'plane', value: feature.definition }
    default: return undefined
  }
}

/** A pick field holds nothing when it is absent, a blank string, an empty
 *  object, or a list whose every entry is blank (a hand-written doc can store
 *  nulls). An empty object is the editor's default bag, not a stored value. */
function holdsNoPick(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value === ''
  if (Array.isArray(value)) {
    return value.every(entry => entry === undefined || entry === null || entry === '')
  }
  if (typeof value === 'object') return Object.keys(value).length === 0
  return false
}

/**
 * The kind's first pick field only while it holds nothing: the editor arms it on
 * open, so an empty feature starts on the only next step there is. A re-opened
 * feature whose first pick already holds values returns undefined, because its
 * next step (a radius, more edges, nothing) is not the first pick.
 */
export function firstEmptyPickField(feature: PartFeature): FirstPickField | undefined {
  const topLevel = topLevelFirstPick(feature)
  const data = topLevel === undefined ? featureSchemaData(feature) : undefined
  const firstPick = firstPickField(feature.kind, data)
  if (!firstPick) return undefined
  if (topLevel !== undefined && topLevel.field !== firstPick.field) return undefined
  const value = topLevel !== undefined ? topLevel.value : data?.[firstPick.field]
  return holdsNoPick(value) ? firstPick : undefined
}
