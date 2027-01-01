// The one description of the mutation vocabulary: what each type means, which
// fields it carries and which of those an external script may send. The union
// in types/cad.ts is the compile-time truth; this table is its runtime twin,
// and the mapped type below makes a missing row fail `tsc -b`. Adding a field
// to a union member without adding it here is caught by
// drive/mutationCatalogTypecheck.ts.
//
// The table also guards the drive boundary: an untyped JSON step is validated
// here before it is cast to Mutation, so a typo or a missing field is a named
// step failure instead of a silent no-op. Presence, JSON type and the value a
// field may hold are checked; the appliers still own the geometry meaning.

import type { FeatureKind, Mutation, PartDoc } from '@/types/cad'
import {
  featureFieldNames,
  featureParamsSchema,
  planeDefinitionSchema,
  type JsonSchema,
} from '@/persistence/partDocSchema'
import { entityParamLayoutsSentence } from '@/registry/entityRegistry'
import { CONSTRAINT_BY_KIND } from '@/registry/constraintRegistry'
import { mutationValueViolation, EMPTY_REF_CLEARS, EMPTY_LIST_CLEARS } from '@/drive/mutationValues'
import { selectorSetterNote } from '@/drive/selectionAids'
import { MAX_REPORTED_CREATED_IDS } from '@/drive/scriptRunner'
import { MAX_PATTERN_INSTANCES, MAX_SKETCH_ENTITIES } from '@/utils/geometry/sketchPattern'
import { MAX_TEXT_ENTITIES } from '@/utils/geometry/textExpand'
import { PART_MUTATION_BRANCHES } from './partMutationCatalog'
import type { SolveResultsByFeature } from '@/kernel/features/variable'

export type FieldType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'point'
  | 'array'
  | 'object'
  | 'query'
  // A query string, or a `{selector}` authoring aid the headless drive resolves
  // into the query string before the mutation applies.
  | 'queryOrSelector'
  // A field whose applier accepts a string or a number (a definition value).
  | 'scalar'
  // A pass-through value whose shape belongs to the applier (set_*_field).
  | 'any'

export interface FieldInfo {
  type: FieldType
  required: boolean
  note?: string
  // The JSON shape of an object field, read from the part-document schema so
  // the catalog and the published contract cannot drift.
  shape?: JsonSchema
  // True only where the union spells `| null`; null is a value, not a missing
  // field, so an optional field is not implicitly nullable.
  nullable?: boolean
  // Internal plumbing a script must not send; omitted from the listing.
  internal?: true
}

export interface MutationInfo {
  summary: string
  fields: Record<string, FieldInfo>
  // Row-level guidance the field notes cannot place, such as what a feature's
  // sketch ref must name.
  note?: string
  // A retired row kept for one release. The listing says so, and the drive adds
  // a step-level deprecation note when a caller uses it.
  deprecated?: string
  // Internal plumbing an external script must not send.
  hidden?: true
}

export type MutationFamily = 'sketch' | 'features' | 'picks' | 'part style' | 'document' | 'sheet_metal'

// The helpers keep `type`, `required` and `nullable` as literal types so the
// type-level check in mutationCatalogTypecheck.ts can compare a union member's
// optional and nullable keys against its catalog row.
const str = (note?: string) => ({ type: 'string', required: true, ...(note !== undefined && { note }) } as const)
const optStr = (note?: string) => ({ type: 'string', required: false, ...(note !== undefined && { note }) } as const)
const optNullableStr = (note?: string) =>
  ({ type: 'string', required: false, nullable: true, ...(note !== undefined && { note }) } as const)
const optNullableQueryOrSelector = (note: string) =>
  ({ type: 'queryOrSelector', required: false, nullable: true, note } as const)
const nullableStr = () => ({ type: 'string', required: false, nullable: true } as const)
const requiredNullableStr = (note?: string) =>
  ({ type: 'string', required: true, nullable: true, ...(note !== undefined && { note }) } as const)
const num = (note?: string) => ({ type: 'number', required: true, ...(note !== undefined && { note }) } as const)
const optNum = (note?: string) => ({ type: 'number', required: false, ...(note !== undefined && { note }) } as const)
const optObj = () => ({ type: 'object', required: false } as const)
const bool = () => ({ type: 'boolean', required: true } as const)
const optBool = (note?: string) => ({ type: 'boolean', required: false, ...(note !== undefined && { note }) } as const)
const point = (note?: string) => ({ type: 'point', required: true, ...(note !== undefined && { note }) } as const)
const optPoint = (note?: string) => ({ type: 'point', required: false, ...(note !== undefined && { note }) } as const)
const arr = (note?: string) => ({ type: 'array', required: true, ...(note !== undefined && { note }) } as const)
const optArr = (note?: string) => ({ type: 'array', required: false, ...(note !== undefined && { note }) } as const)
const obj = (note?: string) => ({ type: 'object', required: true, ...(note !== undefined && { note }) } as const)
const nullableObj = (note?: string) =>
  ({ type: 'object', required: true, nullable: true, ...(note !== undefined && { note }) } as const)
const shapedObj = (shape: JsonSchema, note?: string) =>
  ({ type: 'object', required: false, shape, ...(note !== undefined && { note }) } as const)
const query = (note: string) => ({ type: 'query', required: true, note } as const)
// A pick an author may name with `select`'s grammar instead of pasting the
// query string it returned; the drive resolves the selector, the document
// stores only the query.
const optQueryOrSelector = (note: string) =>
  ({ type: 'queryOrSelector', required: false, note } as const)
const queryOrSelector = (note: string) =>
  ({ type: 'queryOrSelector', required: true, note } as const)
// The pass-through setter value: null is the documented clear (a deleted
// field), so it is nullable even though the applier owns the real type.
const anyValue = (note?: string) =>
  ({ type: 'any', required: true, nullable: true, ...(note !== undefined && { note }) } as const)
// An optional field whose wire value has more than one accepted shape (the
// pattern's skip list is either the stored array or the editor text).
const optAny = (note?: string) =>
  ({ type: 'any', required: false, ...(note !== undefined && { note }) } as const)
// A number-or-expression field a bulk add can carry in its own payload.
const optScalar = (note?: string) =>
  ({ type: 'scalar', required: false, ...(note !== undefined && { note }) } as const)
// A required number-or-expression field (a dimension value).
const scalar = (note?: string) =>
  ({ type: 'scalar', required: true, ...(note !== undefined && { note }) } as const)
// The circular array's step_angle is the one inline field the union spells
// `| null`; null is the documented clear, so the add row must admit it too.
const optNullableScalar = (note?: string) =>
  ({ type: 'scalar', required: false, nullable: true, ...(note !== undefined && { note }) } as const)

// The insert slot and the drag snapshot are journal/gesture plumbing: both ride
// on a payload the app produces, never on one a script authors.
const insertAt = () => ({ type: 'number', required: false, internal: true } as const)
const solvedGeometry = () =>
  ({
    type: 'object',
    required: false,
    internal: true,
    note: 'Solved geometry snapshot keyed by entity id; internal solve write-back plumbing with no part-document schema definition.',
  } as const)

// A feature add's shared optional label plus its insertion slot.
const featureAddFields = () => ({
  featureId: str('The feature id the new row gets.'),
  label: optStr(),
  insertAt: insertAt(),
})

// The fill rule a whole-sketch profile gets, so a drawing that means a notch
// does not silently become a bump (Ex007: an R0.25 hole circle moved past the
// R2 rim added material instead of cutting, status ok, no warning). The kernel
// cannot tell a deliberate overlap from a mistake, so the rule is stated where
// the profile field is read.
const PROFILE_LOOPS_NOTE =
  'A whole-sketch profile fills even/odd: a loop nested inside another is a hole, loops that cross each '
  + 'other are filled as their union, so a circle meant as a hole that pokes past the rim of another loop '
  + 'adds a bump there instead of cutting, with no warning; keep a cut loop inside its boundary. A region '
  + 'enclosed between touching loops is filled too, so draw a frame as an outer and an inner loop. Picked '
  + 'areas from two sketches that overlap are refused; keep them clear of each other, or build one feature '
  + 'per sketch. Whole-sketch refs and picked curves keep even/odd; a curve in another sketch area\'s empty '
  + 'bore combines, one overlapping the area is refused.'

// The ref grammar the drive boundary accepts (mutationValues profileRefProblem)
// and the leaves resolve. It is the same sentence on every profile and path
// field, so a pick that works on one add is not refused on another; the sweep's
// one-ref-per-curve rule is stated because a slot needs four refs, not one.
const PROFILE_REF_NOTE =
  'A profile or path ref is a whole sketch as `$<sketchId>` or `@<sketchId>`, one curve as ' +
  '`entity:<sketchId>:<entityId>`, or a `?` area query a viewport click stored (`select` does not produce ' +
  'sketch areas; a headless client names a whole sketch or one curve, closed for a profile); a sweep ' +
  'takes one ref per curve ' +
  '(four for a slotted loop, one `add_sweep_profile` per curve) and one path ref per curve, while extrude ' +
  'and revolve take one closed curve per ref. `vertex:<sketchId>:<entityId>:<vertexKey>` names the same ' +
  'entity as `entity:`, and `@<sketchId>/<entityId>` or `@<bodyId>/face/<n>` is a face-profile pick ' +
  '(a sweep refuses a face pick).'

// The sweep profile field is read by two forms with their own rules, so the
// extrude fill note above would be false here: a multisection classifies loops
// by containment only and never unions crossing loops.
const SWEEP_SKETCH_NOTE =
  'A multisection sweep takes each outer loop a section sketch draws as one section, and loops that ' +
  'cross each other are NOT unioned here, so draw one closed outer loop per section. A loop nested ' +
  'inside another is a hole, and only a multisection section refuses one (a one-profile sweep carries ' +
  'its holes). A one-profile sweep sweeps each separate filled area and joins the results. A single-profile sweep carries the profile from the path start ' +
  'as drawn, so a profile beside the path, or off its plane, keeps its offset in the moving frame; it ' +
  'must lie within its own size of a path crossing, or of the path start when the path never crosses ' +
  'its plane, and the path start must leave the plane at 5 degrees or more. A crossing inside the ' +
  'profile\'s hole is on the profile too, not a miss: a pipe\'s centreline runs through its bore. A ' +
  'profile lying along the path is refused, not built.'

const sketchQuery = () => query('A profile ref. ' + PROFILE_REF_NOTE + ' ' + PROFILE_LOOPS_NOTE)
const sweepSketchQuery = () => query('A profile ref. ' + PROFILE_REF_NOTE + ' ' + SWEEP_SKETCH_NOTE)
// A helix is a sweep path through its own arm in solveSweep, not the sketch
// topology route, so the profile-ref grammar above never mentions it; a thread
// author reading only the catalogue would otherwise never try it.
// docs/drive.md quotes the sentence verbatim (fitSplineDocs.test.ts).
export const SWEEP_HELIX_PATH_NOTE =
  'A bare `$<helixId>` (or `@<helixId>`) names a helix as the path, the way to sweep a thread; it ' +
  'must stand alone as the only path ref and is refused with `multisection`.'
const pathQuery = () =>
  query('A path ref. ' + PROFILE_REF_NOTE + ' ' + SWEEP_HELIX_PATH_NOTE + ' See docs/document.md, helix.')

// The authoring recipe a practice run could not find: the tangent vector's
// length already is the per-end magnitude, so no separate scalar field exists.
// docs/drive.md quotes this sentence verbatim (fitSplineDocs.test.ts).
export const FIT_SPLINE_TANGENT_MAGNITUDE_NOTE =
  'Each tangent is an end derivative vector, so its length is that end\'s magnitude: `tangentScale: false` ' +
  'keeps the authored length, while the default `true` replaces it with OCCT\'s `ScaleTangents` value and ' +
  'keeps only the direction. A per-end tangent scalar is the unit direction times that scalar, with ' +
  '`tangentScale: false`.'
// A stored fit-spline handle is a solved variable, not a read-only tangent: the
// recipe to close the joint it leaves is the fact an author cannot infer from
// the arbitrary point they pass. docs/drive.md quotes this sentence verbatim.
export const FIT_SPLINE_HANDLE_DOF_NOTE =
  'Each stored handle is a solver variable with its own two degrees of freedom, so a tangent at that end ' +
  'fixes only its direction: pin the joint with a coincident plus the tangent, dimension the handle length ' +
  '(`point_distance` from `start` to `c1`, or `end` to `c2`), and dimension the other handle\'s point by x ' +
  'and y to close the last two degrees of freedom.'
const FIT_SPLINE_TANGENTS_NOTE =
  'fit_spline only: [start, end] end tangents, each [tx, ty] or null. ' + FIT_SPLINE_TANGENT_MAGNITUDE_NOTE
  + ' ' + FIT_SPLINE_HANDLE_DOF_NOTE
const FIT_SPLINE_TANGENT_SCALE_NOTE =
  'fit_spline only: true (default) rescales each authored tangent with OCCT\'s `ScaleTangents` (CadQuery ' +
  '`scale=True`); false keeps each tangent\'s length as that end\'s magnitude.'
const edgeQuery = () => queryOrSelector('An edge query as returned by `select`, or `{selector}` naming one edge. ' + SINGLE_PICK_SELECTOR_NOTE)
const faceQuery = () => queryOrSelector('A face query as returned by `select`, or `{selector}` naming one face. ' + SINGLE_PICK_SELECTOR_NOTE)
const partQuery = () => query('A part id such as body_ex1, or a stored part query; ids keep their stored `body` prefix.')

// A sketch plane resolves through the query repository, so a face query from
// `select` is accepted beside the plane feature ref and the bare name.
const PLANE_QUERY_NOTE =
  '@<planeId>, a bare plane name (Top, Front, Right), or a face query from `select` '
  + '(the stored ?...:flatface string): a face query places the sketch on that face, origin = face centroid. '
  + 'An empty or whitespace-only string is the clear: the sketch becomes unplaced (status `needs_plane`, '
  + 'not solved and not drawn) until a plane is picked. Any feature whose required pick still holds nothing '
  + '(a boolean with no target and no tools, a mirror or pattern source, a revolve axis) reports status `needs_pick` '
  + 'the same way: it is incomplete, not failed, and blocks export until the pick is made. '
  + 'Instead of pasting that query string, `plane` also takes `{selector}` (a select selector naming exactly '
  + 'one face); the headless drive resolves it against the settled solve and stores the '
  + 'query it matched, so the document never carries a selector. '
  + 'The measure reply `frames` map reports the resolved origin and axes; a run reports the ones this call '
  + 'touched or moved, and `frames: "all"` restores every resolved frame.'

// A slash suffix on a sketch projection source names the same point keys a
// constraint may name on that kind, so a projection note and the constraint
// notes cannot name different sets.
const PROJECTION_VERTEX_KEYS_NOTE =
  'add `/<key>` for one vertex, where key is start/end on a line, center on a circle, '
  + 'start/end/center on an arc, center/major1/major2/minor1/minor2 on an ellipse, '
  + 'start/c1/c2/end on a spline, start/fit<k>/end/c1/c2 on a fit_spline, or xy on a point'

// A projection source is a body query or a sketch ref. A body element (and only
// a body element: `select` walks bodies) can be named by a selector the drive
// resolves, like a sketch plane; the origin and another sketch's geometry stay
// plain strings because `select` cannot name them.
const PROJECTION_SOURCE_NOTE =
  'A part edge, vertex or face query from `select` (the stored ?... string), `@builtin_origin`, or a whole '
  + 'entity of another sketch (`@<sketchId>/<entityId>`; ' + PROJECTION_VERTEX_KEYS_NOTE + '). Instead of '
  + 'pasting a part query, `source` also takes `{selector}` (a select selector naming exactly one edge, vertex '
  + 'or face); the headless drive resolves it '
  + 'against the settled solve and stores the query it matched, so the document never carries a selector. '
  + 'Only part elements take a selector: `@builtin_origin` and `@<sketchId>/<entityId>` are named directly.'

// The params slot order per entity kind, generated from the entity registry so
// a new kind or a moved slot cannot leave the catalog stale.
const ENTITY_PARAMS_NOTE =
  `Params per kind, in order: ${entityParamLayoutsSentence()}. ` +
  'Arc and ellipse angles are degrees; an arc sweeps counter-clockwise from a0_deg to a1_deg.'

// The DXF import contract. The parser enforces it (utils/dxfImport.ts); this
// note is what an author reads before writing an import step.
const DXF_IMPORT_NOTE =
  'Give exactly one of `content` (the ASCII DXF file text) or `file` (the id of a DXF entry in the run '
  + 'call\'s `files` map; the headless drive reads that confined project path and stores the text, never '
  + 'the path). LINE, ARC, CIRCLE, LWPOLYLINE and a 2D POLYLINE '
  + '(bulges become arcs), a single-span cubic Bezier SPLINE, a full ELLIPSE and POINT import as authored '
  + 'sketch entities with fresh ids, all in one undo entry. TEXT, MTEXT, DIMENSION and the other annotation '
  + 'entities are skipped and counted, as is paper space; any other curve entity (INSERT, HATCH, a multi-span or rational '
  + 'SPLINE, a 3D POLYLINE) refuses the whole file by name so no profile is half imported, unless the '
  + '`layers` filter leaves that entity\'s layer out. $INSUNITS '
  + 'converts to the document unit (0 unitless, 1 inch, 2 foot, 4 mm, 5 cm, 6 m; unitless means document '
  + 'units). Layer names are not stored; repeated entities are kept. '
  + 'Unless `group: false`, the imported rows are held by one Group constraint whose anchor is the first '
  + 'imported entity (3 DOF left: pin one vertex, e.g. coincident to the origin projection, and add a '
  + 'horizontal or angle on a member line to fully constrain; delete the constraint to edit the entities freely). '
  + 'The step reply reports `createdIds: []` and `createdCount`, plus `layers` (imported rows per layer), '
  + '`groupId` (the authored Group constraint, absent with `group: false`) '
  + 'and `otherLayers` when a filter left file layers out: the import is a bulk add, so the reply '
  + 'carries the entity count, the run reply\'s `docHash` names the document, and the document resource '
  + 'has the ids.'

// The text expansion contract (utils/geometry/textExpand.ts): what the author
// gets and what is refused, so a lettering step can be written blind.
const ADD_TEXT_NOTE =
  'Expands the string once, in Roboto 400, into closed glyph contours of `line` and `spline` entities with '
  + 'fresh ids and no constraints, all in one undo entry; there is no stored text entity, so editing the '
  + 'string later means deleting the outlines and adding new text. `size` is the em size in document units '
  + '(positive, default 10; a capital is about 0.71 em tall), `angle` turns the baseline counter-clockwise in '
  + `degrees (default 0). Kerning is not applied, and there is no multi-line layout. A character outside `
  + `U+0020..U+007E is refused by code point, never dropped, and a run over ${MAX_TEXT_ENTITIES} entities is `
  + 'refused. An extrude of the sketch fills the glyphs even-odd, so counters (o, B) stay open. '
  + 'The step reply reports `createdIds: []` and `createdCount`; the document resource has the ids.'

// The constraint operand grammar an author writes by hand. A sketch-local
// `$<entityId>` is accepted and is what the app stores; the explicit forms name
// the sketch too, so a script can be written without knowing the local ids.
const VERTEX_REF_NOTE =
  'A constraint target may be a sketch-local ref ($<entityId>, as the app stores it) or an explicit ref '
  + 'entity:<sketchId>:<entityId> / vertex:<sketchId>:<entityId>:<key>, where key is start/end on a line, '
  + 'center on a circle, start/end/center on an arc (start is the a0_deg end, end the a1_deg end), '
  + 'center/major1/major2/minor1/minor2 on an ellipse, start/c1/c2/end on a spline, '
  + 'start/fit<k>/end/c1/c2 on a fit_spline (interior keys are fit1..fitN, one-based; start and end are the endpoints), ' +
  'and xy on a point. Builtin refs such as @builtin_origin are also accepted.'

// The midpoint overload, spelled where a hand-written script reads it: the
// applier classifies each target by what it names, so every spelling above is
// valid in either slot.
const MIDPOINT_TARGET_NOTE =
  'A `midpoint` takes one line and one point in either order (`line` + `point`), or three points '
  + '(`point_a`, `point_b`, `point`); any other pick is refused.'

// A constraint is a plain doc op and still accepts `@builtin_origin`, so old
// documents and headless authors keep working. The UI command path projects the
// operand instead, which is what leaves something visible in the sketch.
const CONSTRAINT_PROJECTION_NOTE =
  ' To constrain against the part origin or a part vertex/edge, add_projected_entity it first '
  + '(kind "point" for `@builtin_origin`, with the part query as the source) and name the projection as the target. '
  + 'A bare `@builtin_origin` still solves but creates no entity, so there is nothing to select or delete.'
  + ' A target in another sketch is refused: the solver reads sketch-local refs only, so project the foreign '
  + 'element into this sketch first (`add_projected_entity` with source `@<sketchId>/<entityId>` or '
  + '`@<sketchId>/<entityId>/<key>`) and name the projection.'

// Every `set_<kind>_field` names one feature kind; the kind's schema
// sub-definition is the one list of fields it may set. The Record makes a new
// setter mutation fail `tsc -b` until it is mapped, and the catalog test names
// any setter this map forgets. Exported so the drift test reads this mapping
// instead of keeping a second copy.
type FieldSetterType = Extract<Mutation['type'], `set_${string}_field`>

export const FIELD_SETTER_KIND = {
  set_plane_definition_field: 'plane',
  set_extrude_field: 'extrude',
  set_revolve_field: 'revolve',
  set_sweep_field: 'sweep',
  set_wrap_field: 'wrap',
  set_fillet_field: 'fillet',
  set_chamfer_field: 'chamfer',
  set_shell_field: 'shell',
  set_move_face_field: 'move_face',
  set_boolean_field: 'boolean',
  set_linear_pattern_field: 'linear_pattern',
  set_circular_pattern_field: 'circular_pattern',
  set_curve_pattern_field: 'curve_pattern',
  set_instance_pattern_field: 'instance_pattern',
  set_hole_field: 'hole',
  set_surface_mark_field: 'surface_mark',
  set_transform_field: 'transform',
  set_mirror_field: 'mirror',
  set_split_field: 'split',
  set_variable_field: 'variable',
  set_helix_field: 'helix',
  set_sheet_metal_start_field: 'sheet_metal_start',
  set_sheet_edge_flange_field: 'sheet_edge_flange',
  set_sheet_bend_field: 'sheet_bend',
  set_sheet_metal_end_field: 'sheet_metal_end',
} as const satisfies Record<FieldSetterType, FeatureKind>

/** The setter mutation that names one kind's fields, read back out of
 *  FIELD_SETTER_KIND so a value note can name that kind's empty-clear fields
 *  without keeping a second table. Derive part has no field setter: its source
 *  is relinked by `set_derive_source`. */
type SetterKind = Exclude<FeatureKind, 'derive_part'>
const SETTER_TYPE_BY_KIND = Object.fromEntries(
  Object.entries(FIELD_SETTER_KIND).map(([type, kind]) => [kind, type as FieldSetterType]),
) as Record<SetterKind, FieldSetterType>

// One-release setter aliases: a field the applier still folds into its current
// spelling but the schema no longer authors, so the catalog lists it beside the
// kind's own fields and the boundary keeps accepting it. The instance pattern's
// retired `sketch` is the only one.
const SETTER_FIELD_ALIASES: Partial<Record<Mutation['type'], readonly string[]>> = {
  set_instance_pattern_field: ['sketch'],
}

/** The field names a `set_<kind>_field` mutation may name, read from that
 *  kind's part-document schema sub-definition plus the retired aliases it still
 *  folds. Null for any other mutation. */
export function setterFieldNames(type: Mutation['type']): readonly string[] | null {
  if (!Object.hasOwn(FIELD_SETTER_KIND, type)) return null
  const names = featureFieldNames(FIELD_SETTER_KIND[type as FieldSetterType])
  const aliases = SETTER_FIELD_ALIASES[type] ?? []
  return aliases.length === 0 ? names : [...names, ...aliases]
}

/** The schema definition of one field a setter may name, so the value check
 *  reads the same contract the saved document is held to. Null when the type is
 *  not a setter or the name is not in the kind's schema. */
export function setterFieldSchema(type: Mutation['type'], field: string): JsonSchema | null {
  if (!Object.hasOwn(FIELD_SETTER_KIND, type)) return null
  const kind = FIELD_SETTER_KIND[type as FieldSetterType]
  const params = kind === 'plane' ? planeDefinitionSchema() : featureParamsSchema(kind)
  if (params === null) return null
  const properties = params.properties as Record<string, JsonSchema> | undefined
  return properties?.[field] ?? null
}

/** True when the kind's schema lists `field` as unconditionally required, so a
 *  null (the setter's clear) would delete a key the loader needs. A field that
 *  is required only under a condition (a blind hole's depth) is not listed. */
export function setterFieldRequired(type: Mutation['type'], field: string): boolean {
  if (!Object.hasOwn(FIELD_SETTER_KIND, type)) return false
  const kind = FIELD_SETTER_KIND[type as FieldSetterType]
  const params = kind === 'plane' ? planeDefinitionSchema() : featureParamsSchema(kind)
  const required = params?.required
  return Array.isArray(required) && required.includes(field)
}

// The value-rule table is part of the boundary's contract, so it is published
// next to the catalog: a test (and a future docs page) reads one name for it.
export { MUTATION_VALUE_RULES } from '@/drive/mutationValues'
export type { ValueRule, ValueViolation, ValueViolationCode } from '@/drive/mutationValues'

const HOLE_FIELD_NOTE =
  `Canonical hole fields: ${featureFieldNames('hole').join(', ')}. ` +
  'The required fields are sketch, diameter, depth_mode; depth is required only for a blind hole. ' +
  'A through_all hole sizes itself from the target part and stores no depth, so omit it. ' +
  'A blind add with no depth keeps the editor default of 20. ' +
  'The optional fields are direction, target, thread, style, cb_diameter, cb_depth, cs_angle, tip, tip_angle, thread_depth; ' +
  'they are all optional in an `add_hole` payload. ' +
  'With no `target` the hole drills the part its drill sites sit on or in (a face sketch whose sites lie on or in ' +
  'the material picks that part even when it is not the first); a site outside every part falls back to the ' +
  'first part and the miss warning names it. ' +
  '`direction` is the sketch plane\'s normal (`normal`) or its reverse (`reverse`); a new hole seeds `reverse`, ' +
  'while a saved hole with no direction keeps meaning `normal`. A face sketch\'s normal ' +
  'points out of the face, so a hole on a face usually wants `reverse`, and a blind hole that misses ' +
  'every site says so when the reverse would cut. ' +
  'A through_all hole drills one way and never cuts the material behind its plane: under `normal` the sites ' +
  'vote for the material side and all drill it (a tie keeps normal), a site with material on the other side is ' +
  'named in a warning, and `reverse` is obeyed as written; the featureDeltas row reports the resolved `direction`. ' +
  '`depth_mode` is blind or through_all. `sketch` is the location list: the document stores a list of refs, and ' +
  'an `add_hole` payload may send one string (read as a one-item list) or a list. A location ref is a whole ' +
  'sketch `@<sketchId>` (a saved document may still spell it `$<sketchId>`, though a `$` ref is refused at the ' +
  'drive boundary), a sketch point `entity:<sketchId>:<entityId>`, a sketch vertex ' +
  '`vertex:<sketchId>:<entityId>:<vertexKey>`, or a `?` area pick from the viewport. All locations must lie on ' +
  'one sketch: the drill axis and plane come from that sketch. ' +
  'The sketch\'s non-construction points are drilled, each at the feature `diameter`. ' +
  'A vertex location drills the point the vertex sits on: line ends, arc ends and centre, circle and ellipse ' +
  'centres, spline ends and a point\'s `xy` are allowed. A vertex on a construction entity is allowed (a ' +
  'construction rectangle laying out a bolt pattern is the normal way to place holes), unlike a construction ' +
  'point entity, which the point rule still refuses. ' +
  'A projected point (an `add_projected_entity` of kind point) is one of them: a hole on the origin needs only ' +
  'the projection of `@builtin_origin`, and a second point on it is reported as drilling nothing. ' +
  'A circle is a profile, not a drill site: a whole-sketch pick ignores it, and a circle entity picked alone is refused ' +
  '(pick its centre vertex instead). ' +
  'A circles-only or construction-points-only sketch that holds a circle, with no drillable point, is refused with the extrude-cut alternative. ' +
  'To cut a drawn circle, use `add_extrude` with `operation: cut` (`termination: through_all` for a through bore). ' +
  'Construction point entities are reference geometry, so a whole-sketch pick skips a point an author flags construction; ' +
  'a construction vertex (a construction line end or a construction circle centre) is allowed, while ' +
  'add_center_rect\'s helper centre point is an ordinary point and does drill ' +
  'unless the rect was created with `construction: true`, which makes the helper point construction too. ' +
  'A single point picked alone drills only that one, and a picked construction point is refused. ' +
  '`style` widens the mouth: `counterbore` reads `cb_diameter` and `cb_depth`, `countersink` reads `cb_diameter` and `cs_angle` (degrees, default 90); absent means `simple`. ' +
  'The widened mouth is one field, `cb_diameter`, under both styles: there is no `cs_diameter` (`cs_angle` is the only `cs_` field). ' +
  '`tip` is a blind hole\'s bottom: `flat` (absent) or `drill_point`, a cone of included angle `tip_angle` (degrees, default 118) ' +
  'under the bore; `depth` stays the full-diameter depth to the shoulder and the point reaches past it. A through_all hole ignores both. ' +
  '`thread_depth` is how deep a `thread` is tapped (drill 20, tap 15), from the origin `depth` is measured from (the entry face for a through hole); ' +
  'absent taps the whole bore below any widened mouth, a value past the bore is clamped with a warning, and a hole without `thread` ignores it. ' +
  'An empty value clears the `target` pick (the key is deleted, and the hole then drills the part its drill sites sit on) ' +
  'and clears `sketch` to an empty location list (`sketch` is stored as a list); ' +
  'null clears an optional field the same way. ' +
  'An enum or numeric field refuses an empty value instead of silently reverting to its default.'

// The hole payload an `add_hole` may carry, the same field names and value
// contract a `set_hole_field` sets. Every one is optional: a bare add is still
// a half-configured feature the editor completes, and a script can create a
// fully configured hole in one call.
const holeAddFields = () => {
  const properties = (featureParamsSchema('hole')?.properties ?? {}) as Record<string, JsonSchema>
  const thread = properties.thread
  return {
    ...featureAddFields(),
    sketch: optAny(
      'The hole locations: one ref string or a list of refs (stored as a list). A whole sketch is "@<sketchId>", ' +
      'a point "entity:<sketchId>:<entityId>", a vertex "vertex:<sketchId>:<entityId>:<vertexKey>" (line end, ' +
      'arc end or centre, circle or ellipse centre, spline end, point xy; construction vertices are allowed), or ' +
      'a "?" area pick. All locations must lie on one sketch. A circle is a profile, not a drill site; pick its ' +
      'centre vertex instead, or cut it with an extrude cut.',
    ),
    diameter: optScalar(),
    depth_mode: optStr('blind | through_all.'),
    depth: optScalar(),
    direction: optStr('normal | reverse; a new hole defaults to reverse, and an absent saved direction means normal.'),
    target: optStr('The part (stored as `target`) to drill into; the part the drill sites sit on or in when absent. An empty string means absent.'),
    style: optStr('simple | counterbore | countersink (absent means simple).'),
    cb_diameter: optScalar(),
    cb_depth: optScalar(),
    cs_angle: optScalar(),
    tip: optStr('flat | drill_point (absent means flat; blind holes only).'),
    tip_angle: optScalar(),
    thread: thread === undefined ? optObj() : shapedObj(thread, 'The cosmetic thread spec: nominal and pitch in millimetres, plus an optional name for a non-M thread.'),
    thread_depth: optScalar(),
  }
}

// The surface mark payload an `add_surface_mark` may carry, the same fields a
// `set_surface_mark_field` sets.
const surfaceMarkAddFields = () => {
  const properties = (featureParamsSchema('surface_mark')?.properties ?? {}) as Record<string, JsonSchema>
  const mark = properties.mark
  return {
    ...featureAddFields(),
    faces: optArr(
      'Cylinder face queries from `select`, or `{selector}` entries the drive resolves; the same array the ' +
      'document stores as surface_mark.faces. ' + SELECTOR_SHAPE_NOTE,
    ),
    full_length: optBool('Mark the whole face and follow it as later features trim it; defaults to true.'),
    length: optScalar('Run length from one end of the face when full_length is false.'),
    reverse: optBool('Count the length from the other end of the face; defaults to false.'),
    mark: mark === undefined
      ? optObj()
      : shapedObj(mark, 'The tagged mark: {"type":"thread","nominal":M,"pitch":P,"name"?:text} or {"type":"knurl","pattern":"straight"|"diagonal_left"|"diagonal_right"|"diamond","pitch":P,"name"?:text}.'),
  }
}

const SPLIT_NOTE =
  '`above` is the side the plane normal points to, `below` is the other side, and `both` keeps each side as its own part. ' +
  'A picked planar face\'s normal is its OUTWARD normal, so `above` of a face pick is the air side. ' +
  'Builtin normals: Front +Z, Top +Y, Right +X. ' +
  '`bodies` is a list of part refs (stored as `bodies`); a feature ref (@<featureId>) means every part that feature made. ' +
  'With `both` the above half keeps the original part id and every further piece becomes its `_1`, `_2`, ... ' +
  'sibling in geometric order, so @<featureId> still names all of it.'

// A plane is an axis in every axis-taking field: the line through the plane's
// origin along its normal. Stated once so no field promises a different pick.
const PLANE_AS_AXIS_NOTE =
  'A plane is an axis too: its normal through its origin, so `@builtin_plane_front` is Z, ' +
  '`@builtin_plane_top` is Y and `@builtin_plane_right` is X (a bare Front/Top/Right name ' +
  'works), and a datum plane gives its own normal through its own origin.'

// The transform has two rotation spellings, one world axis or an Euler triple;
// the solver composes exactly one for the whole feature and refuses a mix,
// because a document that says both cannot mean one placement.
const TRANSFORM_NOTE =
  'One transform applies scale first, then rotation, then translation, equally to every part in `bodies`. ' +
  '`kind` selects how the translation is chosen: `manual` (the default for a new transform: `translation` X/Y/Z), ' +
  '`target` (point-to-point from `translation_from`, the reference point, to `translation_to`, the target point; ' +
  'both are single point picks - a body point site, a sketch vertex or `@builtin_origin` - and a missing end is ' +
  'the origin, so a target alone moves by its coordinates; a whole sketch is refused, pick one of its points), ' +
  '`direction_distance` (a `direction_query` pick and a non-negative `distance` length along it), or ' +
  '`directive_length` (the pick supplies both direction and length; it must be a straight edge, sketch line, ' +
  'cylinder or cone face, so a circular edge, sketch circle, plane or planar face is refused by name). `invert` ' +
  'flips the picked direction in both direction kinds, and `distance` is not read in directive_length mode. On a ' +
  'saved document with no `kind`, both `translation_from` and `translation_to` present keep the legacy point-pair ' +
  'path, and otherwise the translation is manual and a lone ref is ignored. A kind reads only its own translation ' +
  'fields: `translation` in manual; `translation_from` and `translation_to` in target; `direction_query`, ' +
  '`distance` and `invert` in direction_distance; `direction_query` and `invert` in directive_length; another ' +
  'translation field is refused by name, while rotation and scale are valid in every kind. `direction_query` ' +
  'accepts a straight edge, sketch line, cylinder or cone face (its axis with the free-end sense), a circular ' +
  'edge or sketch circle axis, a planar face normal or a plane (its normal through its origin). ' +
  'For the rotation, name either `rotation_euler` (three numbers in degrees, extrinsic XYZ: rotate about world X first, ' +
  'then world Y, then world Z) or a single axis: `rotation_axis` (a feature-level ref such as @<sketchId>/<entityId>, ' +
  'or a `select` query naming a body edge or face: a straight or circular edge, a cylinder face on its own ' +
  'axis, or a datum plane (its normal through its origin); a flat face is refused, because it gives a ' +
  'direction, not an axis) or the stored pair `rotation_axis_origin` (VEC3 point) and `rotation_axis_direction` ' +
  '(VEC3, non-zero). The Euler triple is numbers-only: unlike `rotation_angle` its components take no expressions. ' +
  'Its pivot is `rotation_axis_origin` when present, otherwise the world origin. ' +
  'A resolved `rotation_axis` derives both from that pick and overrides the pair; `rotation_axis_direction` alone rotates ' +
  'about the world origin, and `rotation_axis_origin` alone uses +Z. ' + PLANE_AS_AXIS_NOTE + ' ' +
  '`rotation_euler` cannot be combined with `rotation_axis`, `rotation_angle` or `rotation_axis_direction`; clear the ' +
  'other spelling with a null value (`set_transform_field` with `value: null`) before setting the Euler triple. ' +
  '`translation_from`/`translation_to` and `scale_center_from` are point refs. ' +
  '`rotation_angle` is degrees; `operation: new` keeps the source and emits a new part, `replace` consumes it. ' +
  'One call may carry the whole transform: `bodies` and every field `set_transform_field` sets are accepted inline.'

// The revolve axis resolves through the feature-level query repository, not the
// sketch-local `$` namespace: @sk/entity and select queries work, `$sk` does not.
const REVOLVE_AXIS_NOTE =
  '`axis` is required and is a feature-level ref, not the profile\'s sketch-local $ form: name a sketch entity as ' +
  '@<sketchId>/<entityId> (a line, or a circle/arc whose center sits on the axis), or a query from `select` ' +
  '(a straight edge, circular edge, cylinder face on its own axis, or plane). ' +
  'A $<sketchId> ref does not resolve in `axis`. A flat face gives a direction, not an axis and is refused. ' +
  'The axis may touch the profile boundary but must not cut through ' +
  'its interior. Interior means one area\'s: a line drawn along the axis splits a closed curve into two areas that ' +
  'each touch it, so a full circle or ellipse plus its diameter line revolves into a sphere or spheroid. ' +
  PLANE_AS_AXIS_NOTE

// Plane refs are exact on purpose: a case-insensitive bare-name match could
// shadow a user plane whose id differs only by case. The boundary refuses an
// unmatched ref with this list rather than letting the resolver fall back to XY.
const PLANE_REF_NOTE =
  '`plane` is "@builtin_plane_front", "@builtin_plane_top", "@builtin_plane_right", ' +
  'a bare builtin name (Front, Top, Right; case-sensitive), "@<planeId>" for a plane feature, ' +
  'or a "?" face query from `select` (a face sketch takes origin = face centroid, axes from the face normal). ' +
  'An unmatched NAME is refused with the valid names; ' +
  'a name never silently falls back to the XY plane. A face query is resolved after the solve; ' +
  'a plane or face query that does not resolve fails the sketch, naming the cause (a plane defined ' +
  'later in the log tells you to reorder). An absent or empty plane (including a whitespace-only ' +
  'string, which `set_feature_plane` accepts as the clear) leaves the sketch unplaced: it is not ' +
  'solved and draws nothing, the reply lists it with status `needs_plane`, and it blocks export ' +
  'until a plane is picked. Any other feature with a required pick still empty (a boolean with no target ' +
  'and no tools, a mirror or pattern source, a revolve axis) reports `needs_pick` and blocks export the same way. ' +
  'The measure reply `frames` map reports the resolved ' +
  'frame; a run reports the frames it touched or moved (`frames: "all"` for every resolved frame). ' +
  'docs/drive.md (MCP Server) has the face-frame and add_plane mode tables.'

// The plane modes' frames, per the same tables docs/drive.md serves. Kept short:
// the catalog names where the detail lives so the two cannot disagree on a mode
// the schema adds later without the docs. The parent-ref sentence is the drive
// boundary's vocabulary (mutationValues `planeTargetProblem`); the world-axis
// clause is the Ex015 reading an author brings from CadQuery's local rotate.
const PLANE_MODE_NOTE =
  'Each mode builds a frame: offset keeps the parent axes and moves the origin along the normal; ' +
  'mid_plane reads two parent refs, A in `plane` and B in `plane2`, both with the same vocabulary: ' +
  'with parallel normals it keeps A\'s axes and normal and puts its origin halfway from A to B along ' +
  'A\'s normal (the two facing faces of a slab give its middle), and with an angled pair it is the ' +
  'bisector plane that holds the intersection line, on the acute side, its normal A\'s plus B\'s ' +
  'normalized and its origin the closest point of that line to A\'s origin; coincident planes or the ' +
  'same ref twice give A; ' +
  'three_point takes p1 as origin and p1->p2 as x; plane_point keeps the parent axes with the origin ' +
  'moved along the normal by the point\'s signed distance from the plane; line_angle takes the line ' +
  'start as origin and the line as x; the face modes take the face centroid and normal ' +
  '(on_face_edge_angle/edge_point take x from the edge); origin_rotation takes its own origin ' +
  '(a point or vertex ref, or three world coordinates, the one plane field that may carry coordinates) ' +
  'and swings the parent axes about rotation_axis ("x", "y", "z" or a direction vector) by rotation_angle ' +
  'degrees, world XY when no plane is named. The parent `plane` is @builtin_plane_front, ' +
  '@builtin_plane_top, @builtin_plane_right, a bare builtin name (Front, Top, Right; case-sensitive), ' +
  '@<planeId>, or a "?" face query from `select`; only offset, mid_plane, plane_point and origin_rotation ' +
  'read it, ' +
  'and a face query parent supplies the face axes and normal. rotation_axis is a WORLD axis in both ' +
  'spellings, not the parent frame\'s own x/y/z. docs/drive.md (MCP Server, add_plane frames) ' +
  'has the exact conventions, and the reply `frames` map reports the frame each plane resolved (a run only ' +
  'for one it touched or moved; `frames: "all"` restores all).'

// What a pattern repeats is the same for both kinds: a body copied, or one or
// more earlier features' own add or cut reapplied. The subject fields, the total
// count convention and the skip list are stated once here, and each kind's row
// appends only its instance grid.
const PATTERN_SOURCE_NOTE =
  '`subject` selects what is repeated. `body` (the default) copies the part in `source_body`; `operation: add` unions each ' +
  'copy into the source part (or into `target_body`) when they intersect, while disjoint copies become separate parts with ' +
  '`_1`, `_2`... siblings and `operation: new` mints one part per copy. `feature` reapplies one or more earlier features ' +
  'inside the part each source shaped: an extrude, revolve, sweep or wrap whose operation is add or cut, or a hole ' +
  '(a hole is always a cut). Name them as a list in ' +
  '`source_features`, e.g. ["@ex1", "@ex2"]; the legacy single `source_feature` is still accepted and means a ' +
  'one-element list. Every source is repeated at each instance, in the order the sources sit in the feature log; ' +
  'the first source\'s first produced part is the instance-0 seed. On a `body` subject with `operation: add`, ' +
  '`target_body` names the part the whole array lands in: the source is instance 0 and is consumed into it, and ' +
  'without a target the copies fuse into the source. A target naming the source itself is the same as an empty one, ' +
  'a target that does not name exactly one part is refused, and `operation: new` ignores a stored target. On a ' +
  '`feature` subject `target_body` chooses the part when a source touched more than one; without it each source ' +
  'applies to the part it shaped, so sources that shaped different parts keep their own. A source that no longer ' +
  'exists or now comes after ' +
  'the pattern is dropped with a named warning; a pattern with no sources left is refused. For either subject ' +
  '`count` is the TOTAL instance count on direction 1 and always includes the source\'s own slot: 2 makes one copy, ' +
  'and count 1 keeps only the original (a quiet no-op, unless a Part-subject `target_body` names a distinct part, ' +
  'where the source alone still fuses into it, or a skip list leaves no copy). Count 0, a negative count and a ' +
  'non-integer are refused. ' +
  '`centered` also generates the reverse side, so index i translates by i * pitch (negative indices go the other ' +
  'way) and a centered count n generates 2n - 1 instances. `skip` leaves instances out: instance 0 ' +
  'is the original and cannot be skipped, a negative index is only generated with `centered`, a grid cell is ' +
  '`i:j` (column:row) and a bare integer means `i:0`. A skipped entry the current count does not generate is a ' +
  'warning, not an error, so a list may be kept while the count changes.'

const LINEAR_PATTERN_NOTE =
  PATTERN_SOURCE_NOTE + ' Direction 1 reads `pitch` and `direction` (or `direction_query`) and `invert` reverses it. ' +
  PLANE_AS_AXIS_NOTE + ' ' +
  'Each direction has a mode, `direction_mode` / `direction_2_mode`: `direction_distance` (the default: `pitch` is ' +
  'the spacing along the pick or stored vector), `directive_length` (the pick\'s own length is the spacing, so a ' +
  '15 mm edge puts neighbours 15 mm apart; the pick must be a straight edge, sketch line, cylinder or cone) or ' +
  '`manual` (`direction` is the whole step vector, direction and spacing in one, so its magnitude is the spacing). ' +
  'A mode reads only its own fields: `pitch` is refused by name in `directive_length` and `manual` mode, and a ' +
  'stored vector with no pick still means `direction_distance`. ' +
  '`second_direction: true` adds the grid the retired rectangular mode built: direction 2 reads `count_2`, ' +
  '`pitch_2`, `direction_2` (or `direction_2_query`), `centered_2` and `invert_2`, direction 1 is the column, the ' +
  'seed cell (0, 0) stays the source and 1 x 1 is the same quiet no-op as count 1 (unless a Part-subject ' +
  '`target_body` names a distinct part, where the source alone still fuses into it). A copy that cannot apply is ' +
  'named: some applied and some not is a partial result, and none applied is an error.'

const CIRCULAR_PATTERN_NOTE =
  PATTERN_SOURCE_NOTE + ' The axis is `axis` (or `axis_origin` + `axis_direction`) and `invert_axis` reverses the sweep. ' +
  '`angle` is degrees, 360 by default. With `equal_spacing` (the default) it is the full sweep the instances spread ' +
  'over: a full turn gives step 360 / total, where total is count or 2 * count - 1 centered, so none lands on the ' +
  'source; a smaller sweep puts the end instances ON the sweep ends (step = angle / (count - 1), or ' +
  'angle / (2 * (count - 1)) centered, so +-(count-1) sits at +-angle/2). With `equal_spacing: false` the angle is ' +
  'the increment between neighbours. An angle past a full turn with equal spacing, a zero sweep, or an increment ' +
  'that lands two instances on one another is refused as a coincidence; reverse the sense with `invert_axis` rather ' +
  'than a negative angle. A copy that cannot apply is named: some applied and some not is a partial result, and ' +
  'none applied is an error.'

const LINEAR_PATTERN_INLINE_NOTE =
  'One call may carry the whole linear pattern: ' +
  `${featureFieldNames('linear_pattern').join(', ')} are accepted inline and store the same keys ` +
  '`set_linear_pattern_field` sets.'

const CIRCULAR_PATTERN_INLINE_NOTE =
  'One call may carry the whole circular pattern: ' +
  `${featureFieldNames('circular_pattern').join(', ')} are accepted inline and store the same keys ` +
  '`set_circular_pattern_field` sets.'

const CURVE_PATTERN_INLINE_NOTE =
  'One call may carry the whole curve pattern: ' +
  `${featureFieldNames('curve_pattern').join(', ')} are accepted inline and store the same keys ` +
  '`set_curve_pattern_field` sets.'

const INSTANCE_PATTERN_INLINE_NOTE =
  'One call may carry the whole instance pattern: ' +
  `${featureFieldNames('instance_pattern').join(', ')} are accepted inline and store the same keys ` +
  '`set_instance_pattern_field` sets.'

// A derive places one identity copy of the source at the host origin; the
// retired location list and its orientation fields are refused, and Instance
// Pattern is the way to place further copies.
const DERIVE_NOTE =
  'A derive copies the source part document\'s live solids into this part once at the host origin as new bodies. ' +
  '`source` is a workspace part document id: editing the source is seen on the host\'s next solve, and the source ' +
  'must be a part (never an assembly or a drawing). A derive is only new: each copied body is registered as its ' +
  'own part beside the host bodies. The source\'s own B-rep names mint the copies\' names, so a pick on a ' +
  'derived face survives a source edit. To place copies at points or a sketch, pattern the derived part with ' +
  'Instance Pattern. Pages: Add derive part; the editor holds source. A derive rules refusal (self, cycle or ' +
  'depth) lives in the operation layer; this payload refuses only an empty source.'
const DERIVE_SOURCE_NOTE =
  'Relink the derive to another source part document. ' +
  'The source must be a non-empty workspace part id that does not create a derive ' +
  'cycle.'

const INSTANCE_PATTERN_NOTE =
  '`subject` selects what is repeated: `body` (the default) copies the part in `source_body`; `operation: add` unions ' +
  'each copy into the source part when they intersect and disjoint copies become separate parts, while ' +
  '`operation: new` mints one part per copy and `operation: cut` subtracts each placed copy from the part in ' +
  '`target_body`. `cut` is an instance-pattern body operation only: the target keeps its id and may be the source ' +
  'itself, the source stays untouched, the copies are subtractors only and never become parts, and a zero-copy cut ' +
  'is a quiet no-op while a cut that removes all of the target deletes it with a warning. `feature` reapplies one ' +
  'or more earlier features (an extrude, revolve, ' +
  'sweep or wrap with operation add or cut, or a hole, which is always a cut), named in `source_features` (the legacy ' +
  'single `source_feature` is still accepted), inside the ' +
  'part each source shaped. `target_body` on a `body` subject with `operation: add` names the part the whole set of ' +
  'copies lands in: the source is instance 0 and is consumed into it, and without a target the ' +
  'copies fuse into the source; a target naming the source itself is the same as empty, a target that does not name ' +
  'exactly one part is refused, and `operation: new` ignores a stored target. On a `body` subject with ' +
  '`operation: cut`, `target_body` is required and names the part the copies are subtracted from; a missing or ' +
  'empty target is refused, and picking the source itself cuts the source. On a `feature` subject `target_body` ' +
  'chooses the part when a source touched more than one. There is no ' +
  'count and no centered option: the target list is the instance list. ' +
  'The copies go onto `targets`, ONE list of points where a sketch row expands to its points in place. ' +
  'Four stored point refs are accepted. A body point site is the underlying query string a checkerball orb ' +
  'or `select` returns: a vertex (its origin), a straight edge (its midpoint), a circular, arc or ellipse ' +
  'edge (its centre), a cylindrical or conical face (the axis point at its free end, with the axis pointing ' +
  'out of the material, so a blind hole\'s mouth and a boss top are right), or a flat face with one obvious ' +
  'outline point (a single full circle\'s centre or a clean rectangle\'s diagonal crossing); another face, ' +
  'edge, plane or body is not a point and refuses. A single sketch vertex is stored as ' +
  '`@<sketchId>/<entityId>/<sub>` (the viewport selection id `vertex:<sketchId>:<entityId>:<sub>` with the ' +
  'wrapper stripped); allowed subs are a point\'s `xy`, a line\'s `start`/`end`, an arc\'s ' +
  '`start`/`end`/`center`, a circle\'s or ellipse\'s `center`, and a spline\'s `start`/`end`. A vertex on a ' +
  'construction curve is allowed; a construction point entity is refused by name. A whole sketch row ' +
  '(`@sk1`, or the bare id, with no `/`) stands for that sketch\'s non-construction POINT entities, the ' +
  'same site rule a hole drills (construction points are skipped, line endpoints and arc centres are not ' +
  'expanded, projected points count), and its points carry the sketch plane normal. `@builtin_origin` is ' +
  'the origin `[0, 0, 0]` with no normal; an empty `targets` list is refused as `no target resolved; the ' +
  'list is empty`, never treated as the origin. A sketch row and a pick mix freely. A point reached twice ' +
  'is kept once with a warning naming the dropped row. ' +
  '`sketch` is the retired spelling of a sketch row: an add carrying it, or a setter naming it, is ' +
  'rewritten into the leading `targets` entry and the reply says so. Targets ' +
  'are numbered 1..N in list order with each sketch expanded where it stands, so `skip` addresses those ' +
  'numbers, but the ' +
  'construction name key is the sketch point entity id, a vertex pick\'s full `eid:sub`, or a short hash ' +
  'of the body pick, so deleting an earlier target never renames a later copy\'s faces. `reference` is the ' +
  'point the copies are measured from: a body point site, a sketch vertex or `@builtin_origin`; a whole ' +
  'sketch row is refused with `pick one of its points`. Empty (absent) defaults to the origin point ' +
  '`[0, 0, 0]` with no normal, and `@builtin_origin` is a valid explicit pick for that same point. There ' +
  'is no centroid default, on purpose: a copy measured from a volume centroid is a placement nobody asked ' +
  'for and one that moves whenever the source\'s shape changes. `orientation: "normal"` (the default) turns ' +
  'onto its target normal, with the minimal rotation about `source_normal x target_normal`; a target ' +
  'without a normal is moved only, and when nothing carries a normal every copy is a translation, the same ' +
  'as `fixed`. `fixed` only translates. The source normal is the reference\'s own normal, else the first ' +
  'source\'s profile sketch normal, else the normal of the first target that carries one (so that copy is ' +
  'a pure translation and the rest turn relative to it). `reverse_normal` flips every target normal, not ' +
  'the source normal. `delete_original` (default false) removes the source part after the copies are built on ' +
  'a `body` subject with `operation: "new"`, leaving only the copies; it is ignored on the add and cut paths, the ' +
  'feature subject and the other pattern kinds, and a zero-copy no-op keeps the source. A target on the ' +
  'reference point is the source\'s own slot and makes no copy, with no ' +
  'warning.'

const INSTANCE_TARGET_NOTE =
  'One point pick per call (`add_instance_pattern_target`). The pick may be a body point-site query ' +
  '(a vertex, a straight edge, a circular/arc/ellipse edge, a cylinder or cone face, or a flat face with ' +
  'one full circle or clean rectangle outline), a sketch vertex `@<sketchId>/<entityId>/<sub>`, a whole ' +
  'sketch row `@<sketchId>` (or the bare id), which stands for every non-construction point of that ' +
  'sketch, or `@builtin_origin` for the origin. A face, edge, plane or body with no point site is refused, ' +
  'because it is not a point; a construction point vertex is refused by name.'

// The path law an author cannot infer from the field list: where the copies are
// anchored, how the two spacing modes read, and what each orientation turns
// about. The closed-path loop and the past-end drop are the two answers a
// script author would otherwise have to guess.
const CURVE_PATTERN_NOTE =
  PATTERN_SOURCE_NOTE + ' The copies follow `path` (sweep\'s path grammar: one ordered chain of sketch ' +
  'curves, or a bare `$<helixId>`, and a closed curve is a loop). Instance 0 is the source where it is; ' +
  'instance i sits at an arc length measured from the path START (`reverse` walks it from the far end), and ' +
  'the offset between the source and the path start is carried along, so the source does not have to touch ' +
  'the path. `spacing: "equal"` (the default) splits the path length evenly: an open path puts the last ' +
  'instance ON its end (step = length / (count - 1)), a closed path splits by count, so no instance lands ' +
  'on the start twice. `spacing: "distance"` reads `distance` as the arc length between neighbours; an ' +
  'instance that would run past an open path\'s end is dropped with one warning and the feature is partial, ' +
  'while a closed path wraps and a wrap that lands on another instance is refused. `orientation` decides ' +
  'how a copy turns: `tangent` (the default) follows a rotation-minimizing frame, so a path whose curvature ' +
  'changes sign does not flip the copies; `normal_to` turns them only about `normal_ref` (a plane, planar ' +
  'face or straight edge) and refuses a station where the path runs along that normal; `fixed` only ' +
  'translates. There is NO `centered` field: a path has a start, not a middle. `distance` is read only when ' +
  'spacing is distance and `normal_ref` only when the orientation is normal_to; both are refused elsewhere.'

const CURVE_PATH_NOTE =
  'The path a curve pattern follows. It is the same grammar a sweep takes, so one curve per call ' +
  '(`add_curve_pattern_path`) and a helix id stands alone.'

const PATTERN_ALIAS_NOTE =
  'Deprecated one release. `add_pattern` is the retired single-kind row: the drive translates it through the same ' +
  'split the loader applies to an old document, so nothing is lost and the feature id is kept, and it replies with a ' +
  'deprecation note. Use `add_linear_pattern` or `add_circular_pattern` instead; the retired `mode`, `step_angle` ' +
  'and `_x`/`_y` field names are only accepted here.'

// What a mirror reflects is the same shape the pattern's subject has, minus the
// instance grid: a whole body, or one or more earlier features' own add or cut
// reapplied reflected. The body subject's own flags are stated here so both
// rows that write them say what they mean.
const MIRROR_NOTE =
  '`subject` selects what is mirrored. `body` (the default, and the only subject an older document has) ' +
  'reflects the whole part in `body` across `plane`: `keep_original` and `merge` both default to true, so a ' +
  'mirror that carries neither flag keeps the source part and fuses the copy into it. `merge: false` mints the ' +
  'copy as its own part `body_<mirrorId>`; `keep_original: false` replaces the source in place. A merged copy ' +
  'that does not reach the source resplits into separate parts, because one part holds one solid. ' +
  '`feature` mirrors one or more earlier features: an extrude, revolve, sweep or ' +
  'wrap whose operation is add or cut, or a hole (a hole is always a cut), inside the part each source shaped: ' +
  'name them in `source_features`, e.g. ["@ex1", "@ex2"], ' +
  'and `target_body` chooses the part when a source touched more than one. The mirrored copy reapplies the source\'s ' +
  'own operation in the same part, so `keep_original` and `merge` mean nothing there and are refused. ' +
  'A source that no longer exists or now comes after the mirror is dropped with a named warning; a mirror with no ' +
  'sources left is refused. A source symmetric about the plane mirrors onto itself and the mirror is a warning, ' +
  'not a failed solve.'

const MIRROR_INLINE_NOTE =
  MIRROR_NOTE + ' One call may carry the whole mirror: ' +
  `${featureFieldNames('mirror').join(', ')} are accepted inline and store the same keys ` +
  '`set_mirror_field` sets.'

// Generated from the registry so the example cannot drift: the hand-written
// note named `distance`, a kind the validator refuses (mountPlate F1).
const CONSTRAINT_KIND_NOTE =
  `The constraint kind, one of: ${[...CONSTRAINT_BY_KIND.keys()].join(', ')}. A line's dimension is ` +
  '`length`; two points take `point_distance`. In a distance a whole circle or arc means its rim, an arc as its ' +
  'full circle, and its `center` vertex means the center: `point_distance` takes a point or a rim on either side ' +
  '(two rims: the gap along the line through the centers), `line_distance` a line and a rim. `point_distance_x/_y` ' +
  'take points only, no distance takes a whole ellipse or spline, and a `line_distance` without a whole line is ' +
  'refused. Rims that share a center take `radius_difference`. A zero `point_distance` is refused: coincident ' +
  'points are a `coincident` constraint, not a dimension. `line_distance` takes a line and a point in either order ' +
  '(the document stores the line first, the order the solver reads), or two lines, which it also keeps parallel, ' +
  'so they need no extra `parallel`. `colinear` takes two lines (parallel and on ' +
  'one line) or a point and a line (the point on the line\'s infinite extension). `group` takes one or more ' +
  'whole authored entities of the sketch or single pickable points of them (not the origin or a projected ' +
  'entity) and glues them into their current shape, leaving the set free to move and rotate; it carries no ' +
  'value and deleting it frees the entities.'

// The exact-duplicate refusal shared by every constraint insert. Stated in the
// `add_constraint` note so a script author knows a repeated step is a no-op with
// a reason rather than enough to append a second row.
// A body operand is the editor's click path in script form: the drive plans
// the projection and stores the row over it, so a caller does not have to spell
// the add_projected_entity itself. The explicit pair stays valid.
const CONSTRAINT_PART_OPERAND_NOTE =
  '`targets` also takes a body edge or vertex (a `?` query, or `{selector}` naming one): the drive ' +
  'authors its `add_projected_entity` and the constraint as one step, reusing a projection the sketch ' +
  'already records, so a second constraint on the same body element stores only its row. A body pick ' +
  'the edit command would refuse (two body picks; a lone body edge; a line seen end-on; a circle tilted ' +
  'to an ellipse for equal) is refused with the same sentence. The explicit `add_projected_entity` ' +
  'followed by the projected ref still works.'

const CONSTRAINT_DUPLICATE_NOTE =
  'An exact duplicate of a stored row is refused before anything is written: same kind, same operands ' +
  '(either order for a symmetric kind), same value and sign. A driving row over a stored driven row is ' +
  'the exception and is authored, because the driven row only measures; a driven-over-driven or ' +
  'driving-over-driving duplicate is still refused. A dimension with a different value is a conflict, ' +
  'not a duplicate, so it is authored.'

// An angle's label can show the angle between the lines' direction vectors
// (theta) or, in a supplement wedge, 180 - theta. The row stores the number
// shown and an authored `supplement` flag for the wedge, so the drive and the
// UI type the same number and the solve does the one conversion.
// The tangent's accepted pairs are a table rather than one common group, and a
// spline pair has a contact requirement the other pairs do not. T4 pins both
// facts on the add_constraint row, and the TS/Rust table agreement test pins
// the pair list.
export const TANGENT_PAIR_NOTE =
  '`tangent` takes a line with a circle, arc, ellipse or spline, a circle or arc with a circle, arc or ' +
  'spline, or a spline with another spline. A spline with a circle, arc or another spline needs a ' +
  'coincident at the spline\'s start or end: without one the tangent is ignored, because the solver has ' +
  'no free spline tangent form there. A line with a spline needs a coincident where they touch: a line ' +
  'endpoint on the spline (the tangency is read at that point) or the spline\'s start or end, unless the ' +
  'tangent itself names the spline\'s start or end; without one the tangent is ignored.'

const ANGLE_VALUE_NOTE =
  'An `angle` value is the corner the label shows, the angle between the two lines as drawn, and the ' +
  'document stores it as given. The solve pins the angle between their direction vectors, theta: the ' +
  'value itself in a theta wedge, and 180 - value when the row carries `supplement: true` (it was ' +
  'placed in a supplement wedge). Placement sets the flag from the label `pos`; `add_constraint` without ' +
  '`pos` takes the corner nearest the authored geometry and writes a label `pos` there. ' +
  '`set_constraint_value` keeps the flag, so it types into the same wedge however the geometry moved; ' +
  '`set_constraint_pos` only moves the label, whatever wedge it lands in. To dimension the other ' +
  'corner, delete the row and add it with a `pos` in that wedge.'

// The sign of a directional dimension is the one field whose meaning depends on
// the kind, and the three behaviours differ: the axis kinds and `angle` keep the
// authored side when it is absent, while `line_distance` has a legacy +1 default
// that flips silent geometry when a projected edge runs the other way. The note
// is shared by the add and the flip so both rows state the same contract.
const CONSTRAINT_SIGN_NOTE =
  'Orientation of a directional dimension, +1 or -1. point_distance_x/point_distance_y: the second ' +
  'target minus the first along that axis equals sign * value; absent, the distance is unsigned and ' +
  'the authored side is kept. line_distance: the point\'s offset along the line\'s left normal ' +
  '(start to end) equals sign * value; absent means +1, so state it when the side matters (a rim is measured on its near side). ' +
  'point_distance with a whole circle or arc: +1 beside each other, -1 one inside the other; absent keeps the ' +
  'drawn arrangement. angle: ' +
  'pins the turn from the first line to the second; absent, the unsigned angle is matched. Other ' +
  'kinds ignore it.'

const DRIVEN_CONSTRAINT_NOTE =
  'A dimension may author `driven: true` to measure solved geometry without constraining it: it never ' +
  'reaches the solver, so dof, status and the redundancy flags of the rest are unchanged, and its label ' +
  'shows the current measurement in parentheses. Only the dimensions listed as drivable in the registry ' +
  'accept it; a geometric row is refused by name. A driven dimension takes no expression and its stored ' +
  'value is only the seed used if it later becomes driving. Author a redundant dimension this way ' +
  'instead of refusing it: the editor presets and locks the toggle when the measurement would ' +
  'overconstrain the sketch.'

const HELD_CONSTRAINT_NOTE =
  'A geometric constraint may author `hold: true` when it is satisfied and adds no local rank: the ' +
  'rank walk cannot see that the row rules out another branch of the same sketch (a crossed ' +
  'quadrilateral, for instance), so the constraint is kept as a driver rather than refused. It is ' +
  'explicit, never inferred from an omitted field; only valueless geometric kinds accept it, and an ' +
  'exact duplicate or a conflicting add is still refused. The tile reads "holds configuration" and ' +
  'the cleanup command does not sweep it.'

const ANGLE_SET_VALUE_NOTE =
  'An `angle` value is the corner the label shows, and the document stores it as given. The row\'s ' +
  '`supplement` flag, never its `pos` or the current geometry, says which wedge that is, and this ' +
  'write keeps it: the solve pins the direction-vector angle theta as the value, or 180 - value ' +
  'when the row carries `supplement: true`. `set_constraint_pos` only moves the label; it never ' +
  'switches the wedge.'

// The reply-size rule shared by the sketch copy sugar: `scriptRunner.ts` names
// the ids up to the limit and reports a count past it.
const CREATED_IDS_REPLY_NOTE =
  ` The step reply names the new entity ids up to ${MAX_REPORTED_CREATED_IDS}; past that it reports ` +
  '`createdCount` instead, and the document resource has the ids.'

// Mirror carry-over is the fact an author cannot infer from the mutation shape;
// the rules are pinned in part-core/src/mutations/sketch/mirror.rs and the
// applier tests that run through it.
const MIRROR_ENTITIES_NOTE =
  'Each source becomes a new authored entity (fresh ids, mirrored params, the construction flag carried); ' +
  'this is geometry, not a live mirror relation, and editing the source later does not move the copy. ' +
  'Constraints carry when every operand is a source, the axis line, or a point (including a projected point) ' +
  'sitting on the axis line (it mirrors to itself): vertex refs remap by position, so a mirrored arc\'s `start` and `end` swap ' +
  '(arcs keep their authored CCW sweep), values are unchanged, and sign-carrying dimensions ' +
  '(`point_distance_x`, `point_distance_y`, `line_distance`, `angle`) flip their side. `horizontal`/`vertical` ' +
  'survive only on a horizontal, vertical, or 45-deg axis (on a 45-deg axis they swap); any other operand ' +
  'outside the mirror set drops that constraint. Projected entities are refused: their geometry re-projects. ' +
  'A source whose mirror is itself (a seam edge on the axis, a line across it, an arc centred on it) gets no ' +
  'copy: the original serves both halves, and its constraints to the other sources carry onto the copies. ' +
  'A one-coordinate `fixed` carries only on a horizontal or vertical axis. A step whose every source mirrors ' +
  'to itself is refused. New entity ids are reported in source order, one per fresh copy; a source that ' +
  'mirrors to itself adds none.' + CREATED_IDS_REPLY_NOTE

// The side is relative to the loop, not to each line's drawn direction, so a
// CW, CCW or projected loop all read the same (birdhouse F3, Case_Seam_Lip F6).
const OFFSET_SIDE_NOTE =
  'When the selected entities close into loops, a positive `distance` moves every copy out of the region the ' +
  'loops bound and a negative one moves it inward, whatever the winding (OpenSCAD `offset(r>0)` and CadQuery ' +
  'positive `offset2D` are outward too); a selected inner loop is a hole, so its positive offset shrinks it. ' +
  'An open selection is walked: each connected chain starts at the chain end of the first listed sourceId that ' +
  'is an end of that chain and runs to its other end, and a positive `distance` moves every copy to the left of ' +
  'that walk, so the whole chain offsets to one side (an arc walked with its stored CCW sweep shrinks, one walked ' +
  'against it grows). A lone entity, or an open selection whose chain branches at a vertex of degree three or ' +
  'more, keeps the per-entity rule: a line moves along the left normal of its start->end direction and a circle ' +
  'or arc grows its radius; a branching selection is reported in a warning. ' +
  'Every rebuilt joint declares its contact with a coincident on the two copy vertices: a line/line corner is ' +
  'the intersection of the two offset lines, a sharp line/arc or arc/arc corner is mitered on the offset curves, ' +
  'and a joint the sources already meet tangentially keeps the same coincident plus a tangent between the two ' +
  'curves, the pair fillet_corners writes. A sharp joint whose offset curves do not meet is left open.'

// The split's piece and constraint-carry contract; the rules are pinned in
// utils/geometry/sketchPieces.ts and yamlMutations.splitEntity.test.ts.
const SPLIT_ENTITY_NOTE =
  'A line, arc or cubic spline splits at one or more points; a circle needs at least two and becomes arcs. ' +
  'The first piece keeps the entity id (a circle\'s turns into an arc), so refs to the start vertex and ' +
  'carrier relations (horizontal, parallel, radius, tangent to a circle) stay put; a ref to the end vertex ' +
  'moves to the last piece, as does a tangent whose other curve meets the end. Adjacent pieces are tied by a ' +
  'coincident joint plus colinear (line), concentric (arc, circle) or tangent (spline), and each joint is ' +
  'pinned by one dimension (the length of the piece before a line joint, a chord for an arc or circle joint, ' +
  'and a circle\'s first cut by its axis offset from the centre), so a fully constrained sketch stays fully ' +
  'constrained; a spline joint has no such pin. A `length` on a split line becomes a `point_distance` ' +
  'between the outer ends with the same id and value. Construction pieces stay construction. Refused, by ' +
  'constraint id: a group or projection holding the entity, a fixed on the whole entity, an equal_length on a line ' +
  '(on an arc or circle it is an equal radius and stays), a midpoint on it, an n-gon member, and a ref to a spline handle. An ellipse, fit spline or point cannot be ' +
  'split. Example: { "type": "split_entity", "featureId": "sk", "entityId": "l1", "at": [[40, 0]] }.'

// The trim's stored-cut and constraint contract; the rules are pinned in
// yamlMutations/sketchTrim.ts and yamlMutations.trimEntity.test.ts.
const TRIM_ENTITY_NOTE =
  'Removes the piece of one curve between two cuts. The boundaries are every other curve of the sketch ' +
  '(construction and projected geometry included), the curve\'s own crossing and points lying on it. ' +
  'Two forms: send `{ "type": "trim_entity", "featureId": "sk", "entityId": "l1", "at": [5, 0] }` and the ' +
  'drive runs the cut query and stores the piece under that point; or send the stored form with `from` and ' +
  '`to`, each `{ "at": [x, y], "by": <cutter id or null> }` or null, in the entity\'s parameter order (a circle ' +
  'CCW from `from` to `to`, and it needs both). A null end is the open curve\'s own end; both null delete the ' +
  'entity with the usual cascade, as does an `at` on a curve nothing cuts. A middle trim keeps the id on the ' +
  'first piece and mints the last; the pieces no longer meet, so the new one is tied only to the kept carrier ' +
  '(colinear for a line, concentric plus equal radius for an arc), and every carrier relation stays on the ' +
  'id-keeping piece. Each new end gets a coincident to its cutter (vertex to vertex at a cutter\'s end, else ' +
  'point on curve); a stored cut with a null `by` (a spline\'s own crossing) leaves its end free, and the `at` ' +
  'form refuses a piece bounded by such a crossing. A `length` becomes the end-to-end `point_distance` on a ' +
  'middle trim and is removed on an end trim; a constraint on the removed piece, a midpoint and a line ' +
  'equal_length go too, and the step note names every removed constraint id. A circle trimmed at two cuts ' +
  'becomes one arc with the same id. Refused: a group, projection or whole-entity fixed holding the entity, ' +
  'an n-gon member, a ref to a spline handle, an ellipse or fit spline at a cut, a point, and a stored cut ' +
  'that no longer lies on the entity.'

// The extend's stored-boundary and constraint contract; the rules are pinned in
// yamlMutations/sketchExtend.ts and yamlMutations.extendEntity.test.ts.
const EXTEND_ENTITY_NOTE =
  'Grows one open end of a line or an arc along its own carrier to the first boundary. Two forms: send ' +
  '`{ "type": "extend_entity", "featureId": "sk", "entityId": "l1", "end": "end" }` and the drive runs the ' +
  'extension query and stores the boundary under `to`/`by`; or send the stored form with `end` (`"start"` or ' +
  '`"end"`), `to: [x, y]` and `by: <boundary entity id>`. The boundaries are every other curve of the sketch ' +
  '(construction and projected geometry included) and points lying on the continuation; a line ray never wraps, ' +
  'and an arc grows CCW from `end` (or CW from `start`) only up to its own other end. The moved end gets a ' +
  'coincident to its boundary (vertex to vertex at a boundary endpoint, else point on curve). A driving `length` ' +
  'or a line `equal_length` is removed and named in the step note; carrier relations (horizontal, parallel, ' +
  'tangent, concentric, radius) stay. Refused by id: a coincident on the moved end, a `fixed` there, a driving ' +
  'dimension to it, a group, a projection or a whole-entity fixed. Refused by name: a circle, an ellipse, a ' +
  'spline, a fit spline, a full-turn arc and a point. ' +
  'A stored `to` that no longer lies on the continuation, behind the end, or on `by` is refused.'

// The fillet's authored-arc contract is what an author cannot infer from the
// mutation shape; the rules are pinned in yamlMutations/sketchFillet.ts and its
// test.
const FILLET_CORNERS_NOTE =
  'Each corner trims the named endpoint of both straight sides to its tangent point and adds one authored ' +
  'arc joining them; this is geometry, not a live fillet relation, so editing a side later does not move ' +
  'the arc. The joints it leaves are a coincident on each trimmed endpoint and the arc end, plus a tangent ' +
  'between each trimmed side and the arc: the same coincident-plus-tangent pair apply_offset writes at a ' +
  'tangent joint. The radius may use a side up exactly (within 0.00001): that side is deleted, arcs of ' +
  'this step that share centre and radius merge with their summed sweep (a closed 360-degree chain is a ' +
  'circle entity), two opposite-bulging arcs meeting over a deleted side stay joined by coincident and ' +
  'tangent, an arc meeting an untouched corner takes over the joint with no tangent, and an arc meeting ' +
  'an earlier arc of the same centre and radius extends that earlier arc and keeps its id. Beyond that ' +
  'the radius is refused naming the greatest radius. Both sides must be lines of the same sketch; an ' +
  'arc, circle, spline, ellipse or projected side is refused, as is a corner whose sides already meet ' +
  'tangentially. The material side is probed from the whole sketch profile unless `side` names it; a ' +
  'mixed construction/normal corner is refused, and the arc is construction only when both sides are. ' +
  'A driving `length` dimension on a trimmed side measured the whole side, so it is replaced rather ' +
  'than left stale: when two perpendicular surviving sides span exactly that value, the step writes ' +
  'the overall `line_distance` between them (the rectangle keeps the size the user typed); otherwise a ' +
  'surviving side keeps its remaining straight run. A deleted side\'s length goes when the radius ' +
  'already fixes that size (slot height, circle) or is carried by two surviving sides, else goes with ' +
  'the side. A driven `length` row on a surviving side only measures and is left in place to follow ' +
  'the trimmed side; on a deleted side it goes. The step reply names both ids in `replacedConstraints` ' +
  'for the replaced rows that keep a dimension. Deleted-side direction rows, ties, equal lengths, ' +
  'joints and tangents go, while a `midpoint` on a deleted side\'s corner endpoint is rewritten to the ' +
  'arc centre (two ends at one centre become a coincident of centre and point) and kept only when it ' +
  'holds on the new geometry; any other constraint naming a deleted side, such as a distance from it ' +
  'to another line, is refused by constraint id. An ' +
  '`equal_length` whose two sides the trim leaves unequal is dropped; it becomes a `parallel` when the ' +
  'pair was parallel and the remaining constraints do not already fix their directions. A corner whose ' +
  'remaining constraints do not hold its relative direction is restated: the matching horizontal/vertical ' +
  'on the free side when the other side already names the axis, else an `angle` at the measured direction ' +
  'angle. Parallel, valued `line_distance`, `angle`/`normal` and axis ties to an anchored line carry ' +
  'direction, as does equal opposite-side inference in a simple closed four-line loop on the ' +
  'parallelogram branch (a skewed quad included) or an equal pair with the other opposite pair parallel ' +
  'and a perpendicular pair; equal_length alone does not, and driven or valueless rows carry nothing. ' +
  'Every arc gets a `radius` dimension at the step radius, ' +
  'so a fully constrained sketch stays fully constrained (the arcs introduce no free radius degree of freedom). ' +
  'The coincident joint between the two trimmed endpoints is consumed. A second coincident, a tangent ' +
  'between the sides, or a `fixed` or dimension that anchors a trimmed endpoint is refused by constraint ' +
  'id. Arc params are `[cx, cy, r, a0_deg, a1_deg]` and keep the CCW sweep, while a circle is ' +
  '`[cx, cy, r]`. The step reply reports one new arc id per corner in `corners` order, repeating a ' +
  'merged arc\'s id.' + CREATED_IDS_REPLY_NOTE

// The run's end caps: an authored line meets its neighbour only by coordinate,
// so a solve that nudges either one leaves the profile open. add_entity stays
// free of an implicit coincident; the note points at the two ways to pin it.
const ADD_ENTITY_NOTE =
  'The entity is authored as plain geometry: an end that meets another entity does so only by coordinate, ' +
  'so it is not constrained to that neighbour. A line that closes a profile onto an existing end should pin ' +
  'it instead: add_entity_with_constraint pins one vertex at creation, or add an explicit coincident with ' +
  'add_constraint.'

// What an author cannot read off the field list: the copies are plain rows,
// the count includes the source, where the new ids land, and which
// constraints follow. The rules are pinned in yamlMutations/sketchPattern.ts
// (the plan) and part-core/src/mutations/sketch/pattern.rs (the write), and
// their tests.
const PATTERN_ENTITIES_NOTE =
  'Repeats the source entities as authored geometry inside one sketch (or, in copy mode, into another sketch on ' +
  'the same plane); there is no live pattern relation, so editing a source later does not move the copies. ' +
  'Modes: linear reads count, pitch and direction (default [1, 0]); grid reads count and count2 with pitch/pitch2 ' +
  'along direction/direction2 (defaults [1, 0] and [0, 1]); rotate reads count, angle_deg (the step) and center ' +
  '(default [0, 0]); copy makes one copy, rotated by angle_deg about center and then moved by translate. A field ' +
  `from another mode is refused. count includes the source and the step makes at most ${MAX_PATTERN_INSTANCES} ` +
  `instances; the sketch holds at most ${MAX_SKETCH_ENTITIES} entities. A copy that lands on the source or an ` +
  'earlier copy is refused. New ids are minted in one block, instance by instance in sourceIds order, and the ' +
  'step reply reports them in that order (in copy mode, in the target sketch). A constraint is copied only ' +
  'when every operand is a source; one that ties a source to anything else stays on the source alone. ' +
  'horizontal/vertical, ' +
  'point_distance_x/y, a midpoint axis and a one-coordinate fixed swap at a quarter turn and are dropped at any ' +
  'other angle. Projected sources are refused. Copy-mode targetFeatureId must name a sketch on the same plane ' +
  '(Front and @builtin_plane_front are one plane); this never reflects, which is mirror_entities.' +
  CREATED_IDS_REPLY_NOTE

// The clipboard's rules an author cannot read off the payload: where the text
// comes from, what a free copy means, and the unit conversion. The builder and
// parser live in utils/clipboard/sketchClipboard.ts, and the carry rule is the
// one shared with pattern_entities.
const PASTE_NOTE =
  'Copies sketch geometry the way Ctrl+C does: the clip is the JSON text the app puts on the clipboard, so it ' +
  'carries everything needed (ids, parameters, unit) and needs no source sketch. The target sketch may be on ' +
  'another plane and in another document: parameters are sketch-local 2D, so the same 2D shape lands in the ' +
  'target frame, and lengths convert when length_unit differs from the document unit. ' +
  'Fresh entity ids and fresh constraint ids are minted; the step reply\'s createdIds names the new entities. ' +
  'The clip carries only the constraints that live entirely inside the copied set; a fixed constraint, the ' +
  'origin, a projected or part edge, a plane, or an entity outside the set is broken on copy, so the pasted ' +
  'copy is free-floating. A projected entity in the selection is pasted as ordinary geometry of its resolved ' +
  `kind at its solved position. The sketch holds at most ${MAX_SKETCH_ENTITIES} entities; an over-cap paste ` +
  'is refused. A malformed clip is refused with the sentence the app shows, e.g. "The clipboard does not hold ' +
  'Oversolved sketch geometry." A minimal clip is ' +
  '{"oversolved":1,"kind":"sketch-entities","entities":[{"id":"l1","kind":"line"}],' +
  '"initial":{"l1":[0,0,10,0]},"constraints":[],"length_unit":"mm"}. ' +
  CREATED_IDS_REPLY_NOTE

const VARIABLE_NAME_NOTE =
  'An expression refers to a variable by the variable feature\'s `label` (the name; `add_variable` sanitizes it to an ' +
  'identifier and suffixes `_2`, `_3`... on a clash), not by its featureId: `label: width` is used as `width * 2`.'

// merge_target is a body id, not a ref: the practice runs guessed `@body_ex5`.
const MERGE_TARGET_NOTE =
  'The bare part id (stored as `merge_target`) the cut or add goes into, e.g. `body_ex5` (no @ sigil). Absent means automatic: a cut ' +
  'reaches every part, and an add fuses the first part it reaches. A cut that consumes a whole part ' +
  'deletes it; that is silent when the cut reached it automatically and other parts remain, and ' +
  'reported only when `merge_target` named that part or the part is left empty. On an extrude, a part the new solid only ' +
  'shares a face with is reported by the touch warning, not fused, so an overlap is not required for the ' +
  'warning to name it. ' +
  'The feature\'s featureDeltas row names the part the feature changed as `body`, with its own ' +
  '`bodyVolume`: a merge_target cut\'s own receiving part when the cut changed it.'

// Up-to was documented in the document schema and the document guide but not in
// the mutation catalog, so a client authored the key it had to infer (Ex100).
// The spelling list follows resolveUpToTarget: only absolute/query refs resolve.
const EXTRUDE_UP_TO_NOTE =
  '`termination: up_to` ends the extrude at the element `up_to` names instead of at `distance`: ' +
  '`@builtin_plane_front`/`@<planeId>` for a plane (`@<planeId>` is the spelling `add_sketch.plane` takes); ' +
  'any part face, planar or curved (a face query from `select`, or the viewport\'s ' +
  '`@<bodyId>/face/<n>` fallback); a `select` vertex query, or a sketch point ref ' +
  '(`@<sketchId>/<entityId>/xy`). A curved face is trimmed by splitting the over-length tool at the face, ' +
  'so it stops at the first crossing (a tool that enters and leaves a cylinder stops at the near wall). ' +
  'The face must cover the whole profile; when it is too small or too short the trim retries on the ' +
  'face\'s untrimmed surface extended over the tool and reports `up_to: the face did not cover the ' +
  'profile; trimmed at its extended surface` in `solver_note`. A face that still cannot cut the profile ' +
  'through is refused: `target face does not cover the profile (the extrude passes beside it)`. ' +
  'A query target that does not resolve or matches several elements, or an up_to with no `up_to` target, ' +
  'builds nothing and reports a warning (`up_to target \'<ref>\' did not resolve; nothing was built`, ' +
  '`... matched several elements (...); nothing was built`, or `up_to has no target; nothing was built`): ' +
  'the termination is the authored intent, so it never falls back to `distance`. ' +
  'A `@<bodyId>/face/<n>` ref that no longer names a face (the part is gone, the index is out of range, or the ' +
  'remap fails) fails the feature instead of falling back: that ref is a persisted pick. ' +
  '`direction: symmetric` is refused, and so is a taper. `up_to` is read only when `termination` is `up_to`; ' +
  'otherwise it is ignored.'

const EXTRUDE_UP_TO_NEXT_NOTE =
  '`termination: up_to_next` stops each profile region at the first part it meets, so a footprint can span a ' +
  'dished ceiling made of several faces with no face picking. `merge_target` narrows the candidates to one ' +
  'part; with no target every part is a candidate. A profile that starts inside material, or a region that ' +
  'meets no part, is refused by name instead of built to a 10 m reach. It uses the authored direction (no ' +
  'auto-flip) and does not read `up_to`; a given `up_to` is ignored.'

const EXTRUDE_UP_TO_OFFSET_NOTE =
  '`up_to_offset` (number or expression, default 0) moves the stop surface of `up_to` or `up_to_next` by a ' +
  'material-signed distance: positive is outward of the target part\'s material, negative is into it. ' +
  'It is a true surface offset along the target\'s normal, not a translation along the extrude, so an ' +
  'emboss raised 0.5 on a cylinder stays 0.5 thick everywhere. A target with no material (a datum plane or ' +
  'a sketch point) has no outward side: positive is past it along the extrude direction, negative short of ' +
  'it. The sign does not depend on which side the sketch is on: a sketch in front extruding into the ' +
  'surface and a sketch inside extruding out both stop outward with positive and inward with negative.'

const EXTRUDE_UP_TO_START_NOTE =
  '`up_to_start: surface` builds only the slab between the stop surface and its offset, clipped to the ' +
  'profile footprint swept along the extrude: the emboss/deboss mode. The sketch can sit in front of the ' +
  'surface, behind it, or anywhere along the direction. `up_to_offset` must be non-zero and names the slab ' +
  'height. It needs a face target (`up_to` on a face, or `up_to_next`): a datum plane or point has no ' +
  'surface. It is refused with `direction: symmetric` and with a taper. The two useful pairings are ' +
  '`operation: add` with a positive offset (an emboss, raised) and `operation: cut` with a negative offset ' +
  '(a deboss, sunk); the other pairings are legal and change nothing, carrying the same no-change warning ' +
  'as any add or cut that changes nothing. ' +
  'Recipes: emboss by h is a sketch on a plane in front of the curved surface, `add`, `termination: up_to` ' +
  'the face, `up_to_start: surface`, `up_to_offset: h`; deboss by h is the same with `cut` and a negative ' +
  'offset (minus h). Without `up_to_start: surface`, a sketch behind the surface (inside the part) with ' +
  '`add`, `up_to` and a positive offset gives the same emboss, and a sketch in front with `cut` and a ' +
  'negative offset the same deboss.'

// A through-all cut used to be a guessed blind distance (CadQuery cutThruAll,
// the kcl 80-20 rail); a part that later grows past the guess silently stops
// being cut. The termination sizes from the bodies instead.
const EXTRUDE_THROUGH_ALL_NOTE =
  '`termination: through_all` is a CUT that is sized from the parts it can reach and stores no `distance` ' +
  '(a passed one is dropped and named in the step note): `merge_target` narrows the reach and the cut to one part, and ' +
  'with no target every part is a candidate, so a part farther along the same axis only makes the tool longer. ' +
  '`direction: normal` and `reverse` cut one side of the profile plane; `direction: symmetric` cuts ' +
  'through all material on BOTH sides of it. ' +
  'It needs a part to cut through, and `operation` must be `cut`; add, new and intersect are refused. ' +
  'On `set_extrude_field`, switching `termination` to `through_all` from a non-cut operation preselects ' +
  '`operation: cut` and takes the same `direction` flip in that one mutation (normal becomes reverse; reverse ' +
  'and symmetric stay); an inline `add_extrude` still refuses a non-cut operation, and leaving `through_all` ' +
  'switches nothing back.'

const WRAP_NOTE =
  'Bends the profile onto `target`, a cylinder, cone, sphere or torus face (a planar target is refused: use an ' +
  'extrude; a freeform face is refused), and raises it by `height` along the face normal (`operation` add or new) ' +
  'or sinks it into the material (cut). There is no origin or direction field: the datum is the target\'s own axis ' +
  '(cylinder, cone, torus) projected into the sketch plane, or a sphere\'s projected centre. Sketch coordinates ' +
  'along the projected axis are meridian arc length from the footprint\'s bounding-box centre; coordinates across ' +
  'it are arc length around the axis at that reference parallel (theta = d / r0), so a footprint centred on the ' +
  'projected axis lands on the side facing the sketch (the far wall of a bore) and one drawn off it rotates around; ' +
  'a torus faces on the near side of its ring unless its material normal points away there (a bore\'s entry ' +
  'fillet, a groove inside a bore), then on the far side. A torus footprint must also stay under the tube\'s ' +
  'circumference along it. ' +
  'On a sphere the map is azimuthal equidistant about the projected centre, within a quarter great circle. Lengths ' +
  'are exact at the reference parallel only: away from it a cone, sphere or torus stretches the way any unrolling ' +
  'does, and the top face is wider than the base by the (r + height) / r flare. Straight lines build exactly on a ' +
  'cylinder, cone or torus; curves (and everything on a sphere) are fitted within 1e-6 of the footprint size. ' +
  'Refused by name: a sketch plane perpendicular to the axis, a footprint reaching 180 degrees around, one ' +
  'running off the target face, and a height reaching through the axis. To keep the sketch fully constrained, ' +
  'project a circular edge of the target with add_projected_entity kind `point` (it lands on the circle\'s centre, ' +
  'which is on the axis) and dimension the footprint to it. An older reader refuses the kind by name. ' +
  '`merge_target`: ' + MERGE_TARGET_NOTE

const REVOLVE_INLINE_NOTE =
  'One call may carry the whole revolve: `direction` (normal | reverse | symmetric), `operation` ' +
  '(add | cut | new) and `merge_target` set the same keys `set_revolve_field` does; with no `operation` ' +
  'a revolve adds to the part it touches. `merge_target`: ' + MERGE_TARGET_NOTE

// The single-profile hole rule sits beside the multisection note because the
// old text read as if the section refusal covered every sweep, which is how a
// practice run misread it.
const SWEEP_HOLE_NOTE =
  'A one-profile sweep carries the profile\'s holes: an annulus sweeps to a tube, the bore wall ' +
  'keeps the sketch entity it was drawn on, and only a multisection SECTION is refused with a hole.'

// The product has no loft: a multisection sweep is justified because the path
// pierces each section, where a loft has no defined surface between them. The
// hole limit is named with the two-sweep workaround because the refusal alone
// leaves a ring author no way forward.
const SWEEP_MULTISECTION_NOTE =
  'A blend between section sketches is `sweep.multisection`: two or more sections, each pierced by the ' +
  'same path. There is no loft feature. Each section is one outer loop. A section with a hole is refused; ' +
  'sweep the outer loops in an `add` sweep and the inner loops in a second `cut` sweep of the same path, ' +
  'using the one-loop `entity:<sketchId>:<entityId>` refs and naming the cut\'s `merge_target` so the cut ' +
  'cannot reach an unrelated part.'

const SWEEP_INLINE_NOTE =
  'One call may carry the whole sweep: `transition` (mitre | round), `multisection`, `operation` ' +
  '(add | cut | new) and `merge_target` set the same keys `set_sweep_field` does; with no `operation` ' +
  'a sweep adds to the part it touches. ' + SWEEP_HOLE_NOTE + ' ' +
  'Sections on other planes are added with `add_sweep_profile`, ' +
  'then `multisection: true` in the same add call; each section must be pierced by the path. ' +
  SWEEP_MULTISECTION_NOTE + ' `merge_target`: ' + MERGE_TARGET_NOTE

const EXTRUDE_ADD_NOTE =
  'An `add` extends an existing part: with no `merge_target` it fuses the first part its profile reaches, and ' +
  'a profile that reaches none fails the feature (`add does not merge with any existing part`). Start a new ' +
  'part with `operation: new`. A `cut` also needs an existing part: with no part in the document it fails ' +
  'the feature (`cut has no existing part to cut into`), so only `new` starts a part. An add that fuses one ' +
  'part and also reaches another reports the untouched ' +
  'part in `solver_warning`. An `add` that changes nothing (tool wholly inside or outside the part), or a ' +
  '`cut` that removes no material, ' +
  'reports `extrude: operation produced no geometry change` in `solver_warning`. A wholly-outside cut instead ' +
  'fails with `cut does not intersect`. Re-extruding geometry an earlier feature already fused is a correct ' +
  'no-op, not a defect: the extrude that consumes an edited sketch has already re-solved on the new geometry.'

// The symmetric split is the one direction whose distance reads two ways
// (sprocket, ppp0103 F2, ppp0105 F3).
const EXTRUDE_FIELDS_NOTE =
  '`direction: symmetric` takes `distance` as the TOTAL length, half on each side of the sketch plane ' +
  '(distance 10 spans -5..+5); `normal` and `reverse` take it whole on one side. Under `up_to` or ' +
  '`up_to_next` it is stored but not read as the length (the target decides), and its sign has no ' +
  'effect on the direction: any non-zero value builds the same solid, but 0 is still refused (`up_to_next` at once, ' +
  'an `up_to` once its target resolves). `taper` is the draft ' +
  'angle in degrees: positive narrows the profile as it travels, negative widens it, and every lateral ' +
  'wall drafts with it, holes included and material-consistent (on a washer a positive taper leans the ' +
  'outer wall in and the hole wall out, so the wall thins toward the top). A taper needs `termination: ' +
  'blind` and `direction: normal` or `reverse`; symmetric, up_to, up_to_next and through_all are refused. A taper ' +
  'that closes the profile exactly at `distance` builds to an apex (a pyramid, a cone); one that closes ' +
  'to a ridge (a non-square rectangle) is refused, as is one that collapses the profile before `distance`, ' +
  'which names the height it would collapse at. ' +
  '`twist` is the TOTAL rotation of the profile about the sweep axis in degrees, spread evenly over ' +
  '`distance`: positive turns right-handed about the direction of travel (so `reverse` mirrors the ' +
  'geometry and keeps the same handedness), holes twist with the profile, and the axis is the line ' +
  'through the sketch origin along the sweep (a sketch on a face turns about that face\'s centroid, a ' +
  'picked face about its own). A twist needs ' +
  '`termination: blind` and `direction: normal` or `reverse`, is refused together with a taper, and is ' +
  'bounded at 7200 degrees (720 loft sections of 10 degrees). ' +
  '`merge_target`: ' + MERGE_TARGET_NOTE +
  ' ' + EXTRUDE_UP_TO_NOTE + ' ' + EXTRUDE_UP_TO_NEXT_NOTE + ' ' + EXTRUDE_UP_TO_OFFSET_NOTE +
  ' ' + EXTRUDE_UP_TO_START_NOTE + ' ' + EXTRUDE_THROUGH_ALL_NOTE

// A face sketch's normal points out of the material, so a cut along it leaves
// the body: the setter takes the opposite side with the operation change.
const EXTRUDE_OPERATION_FLIP_NOTE =
  'Setting `operation` from add/new to cut flips `direction: normal` to `reverse`, and from cut to add (`"add"`, ' +
  'or a clear such as `null`) flips `reverse` back to `normal`; set `direction` after `operation` to override. ' +
  'Setting `termination: through_all` from a non-cut operation preselects `operation: cut` and takes the same ' +
  'flip in that one mutation; it is a preselect, not a lock, so `operation` stays editable and leaving ' +
  '`through_all` switches nothing back.'

// Construction lines divide the sketch's pickable pieces but must not divide the
// solid: the profile fuses collinear pieces before the wire is built.
const COLLINEAR_PROFILE_NOTE =
  'A sketch line split by a construction line, and collinear lines that meet end to end, fuse into one ' +
  'lateral face; the sketch keeps its pieces and its area division.'

const EXTRUDE_INLINE_NOTE =
  'One call may carry the whole extrude: `direction`, `termination`, `up_to`, `up_to_offset`, `up_to_start`, ' +
  '`operation` and `merge_target` set the same keys `set_extrude_field` does. An inline `operation: cut` stores ' +
  'the `direction` you give it (default normal); the operation flip runs only on `set_extrude_field`. ' +
  EXTRUDE_FIELDS_NOTE + ' ' +
  EXTRUDE_ADD_NOTE + ' ' + COLLINEAR_PROFILE_NOTE

// The boolean refuses to solve without a target and a tool, so the catalog
// names them up front (Case_Seam_Lip F5).
const BOOLEAN_INLINE_NOTE =
  'Solving needs `target` (one part id, stored as `target`) and at least one entry in `tools`; `operation` defaults to union. ' +
  'One call may carry the whole boolean: `operation`, `target`, `tools`, `keep_tools` and `clearance` set ' +
  'the same keys `set_boolean_field` does. `keep_tools` keeps the tool parts after a subtract; `clearance` ' +
  'offsets a subtract tool (positive grows it, negative shrinks it). ' +
  '`set_boolean_field` and `add_boolean_tool` remain for later edits. A boolean with no target and no tools ' +
  'has not started: its reply status is `needs_pick`, not a failure, and it blocks export until a part is picked.'

const BOOLEAN_ARRAY_TOOL_NOTE =
  'A `tools` entry naming a body-subject pattern feature (`@<patternId>`) expands at solve time to that ' +
  'pattern\'s source part and every instance part, including the `<source>_N` copies an `operation: add` pattern ' +
  'splits into, so it follows a later count change; the target is left out of ' +
  'the expansion; the pattern must come before the boolean in the log (a later one is refused as unresolved). A hand-typed list that names only some of ' +
  'one pattern\'s parts solves with a warning (also when the split is deliberate). A feature-subject pattern is not an array of parts and is not expanded.'

// Same precedence as transform's rotation axis, so one rule covers both.
const CIRCULAR_AXIS_NOTE =
  'The rotation axis is `axis` (an edge, sketch entity or face ref), or the stored pair `axis_origin` (VEC3 point) ' +
  'and `axis_direction` (VEC3, non-zero). A resolved `axis` overrides the pair; `axis_direction` alone rotates about ' +
  'the world origin, and `axis_origin` alone uses +Z. ' + PLANE_AS_AXIS_NOTE

// The selector is the `select` tool's grammar, and its shape is not repeated in
// the tool schema's field notes, so a client that puts a predicate where the
// selector belongs (a practice round did) needs the shape spelled out here.
const SELECTOR_SHAPE_NOTE =
  'A selector is `{from?, kind, where}`: `from` names a part (default: every part), `kind` is edge, face or ' +
  'vertex, and `where` holds the predicates, e.g. `{type: "flatface"}` or `{parallel: [0, 0, 1]}`.'

// A single pick field takes the selector itself. Shared so every covered field
// promises the same one-match rule, and the value rules refuse the same shape.
const SINGLE_PICK_SELECTOR_NOTE =
  'Instead of the query string, the field also takes `{selector}`, a select selector naming exactly one ' +
  'element of the kind it reads; the headless drive resolves it against the settled solve and stores the ' +
  'query it matched. ' + SELECTOR_SHAPE_NOTE

// A list field takes a selector entry beside its string entries; the entry
// expands in place to one pick per match, deduped and order kept.
const LIST_PICK_SELECTOR_NOTE =
  'An entry may also be `{selector}`, which expands in place to one entry per match, deduped and in match ' +
  'order; the headless drive resolves it against the settled solve and stores the query strings. ' +
  SELECTOR_SHAPE_NOTE

// The fillet and chamfer edge list is a pick list like a shell's faces, so each
// entry takes the same two spellings.
const EDGE_PICK_LIST_NOTE =
  'Each `edges` entry is an edge query from `select`, or `{selector: <a select selector>}`: a selector expands to ' +
  'one entry per edge it matches, so one entry can name several edges. ' + SELECTOR_SHAPE_NOTE + ' The headless ' +
  'drive resolves a selector against the settled solve before the add applies; the document stores only query strings.'

const FILLET_BULK_NOTE =
  'One call may carry the whole pick: `edges` appends the query strings `select` returned, and `radius` sets the ' +
  'radius in the same step. `add_fillet_edge` and `set_fillet_field` remain for later single-edge and field edits. ' +
  'The blend continues along the pick\'s whole tangent chain (OCC joins edges that meet tangentially), so one ' +
  'edge of a rounded loop rounds all of it and the reply notes the edge count. ' + EDGE_PICK_LIST_NOTE

const CHAMFER_BULK_NOTE =
  'One call may carry the whole pick: `edges` appends the query strings `select` returned, and `distance` sets the ' +
  'distance in the same step. `add_chamfer_edge` and `set_chamfer_field` remain for later single-edge and field edits. ' +
  '`kind` is distance (the default, both legs equal), two_distance (`distance` and `distance2`) or angle_distance ' +
  '(`distance` at `angle` degrees). For the two asymmetric kinds `reverse` measures `distance` on the edge\'s other ' +
  'face; the unreversed reference face is the one whose wire uses the edge FORWARD, so it does not follow the ' +
  'shape\'s face order. ' +
  'The chamfer continues along the pick\'s whole tangent chain (OCC joins edges that meet tangentially), so one ' +
  'edge of a rounded loop bevels all of it and the reply notes the edge count. ' + EDGE_PICK_LIST_NOTE

// The shell has no signed thickness: `thickness` is a magnitude and the
// direction field carries the side. CadQuery's `.shell()` takes a signed
// thickness and its negative value is the inward one, so a translated model
// flips the sign into `direction` rather than passing it through.
// Ex017: the sign mapping alone read as "the same solid". The join has to be
// named too. applyShellWithLineage builds with OCC's intersection join by
// default; CadQuery's default `kind="arc"` rounds outer corners instead. The
// `join` field selects between them: `sharp` (default) or `arc`.
const SHELL_SIGN_NOTE =
  '`thickness` is always positive and a negative value is refused; the side is carried by `direction: inward|outward`. ' +
  'The default is `inward` (the outer skin stays where it is and material is removed from inside). ' +
  "CadQuery's signed thickness maps as positive -> `outward` and negative -> `inward`, with the magnitude as " +
  '`thickness`. ' +
  '`join` selects the corner treatment: `sharp` (default, OCC\'s intersection join, keeps authored corners) or ' +
  '`arc` (fills the offset gap with a quarter cylinder of radius = thickness: outward rounds convex outer ' +
  'corners, inward rounds concave inner ones; CadQuery\'s default `kind="arc"` maps to `join: "arc"`, and ' +
  '`kind="intersection"` to the default). ' +
  'The sharp build falls back to arc only when it genuinely refuses (a tangent contact between faces or a removed ' +
  'face bounded by fillets); the reply reports the substitution in `solver_warning`, because the corners are not ' +
  'the authored ones even though the part built. With `join: "arc"` the arc build is used directly: a refused arc ' +
  'is a feature error naming the cause and never a silent sharp fallback.'

const SHELL_BULK_NOTE =
  'One call may carry the whole pick: `faces` appends the query strings `select` returned, and `thickness`, ' +
  '`direction` and `join` set the wall in the same step. `add_shell_face` and `set_shell_field` remain for later ' +
  'single-face and field edits. ' + SHELL_SIGN_NOTE

// The shell face list is a pick list like a fillet's edges, so each entry takes
// the same two spellings.
const SHELL_FACES_NOTE =
  'Each `faces` entry is a face query from `select`, or `{selector: <a select selector>}`: a selector expands to ' +
  'one entry per face it matches, so one entry can open several faces. ' + SELECTOR_SHAPE_NOTE + ' The headless ' +
  'drive resolves a selector against the settled solve before the shell applies; the document stores only query strings.'

// The move-face pick list is the same face list a delete-face row holds, so the
// note promises the selector entry the drive resolves.
const MOVE_FACE_INLINE_NOTE =
  'One call may carry the whole move face: `faces` takes the face queries `select` returned or `{selector}` ' +
  'entries, each moving along its own outward normal, and `distance` sets the same key `set_move_face_field` ' +
  'does. The distance is signed: positive adds material along the outward normal and negative removes it. ' +
  '`add_move_face_ref` and `set_move_face_field` remain for later pick and field edits.'

const VARIABLE_INLINE_NOTE =
  'One call may carry the whole variable: `expression` sets the same key `set_variable_field` does, and `value` ' +
  'and `unit` ride along as the cached result and the display unit (the solver overwrites `value` on its next ' +
  'solve). The name is the sanitized `label`, so `{label: "w", expression: "40"}` creates `w` = 40.'

const HELIX_INLINE_NOTE =
  'One call may carry the whole helix: `radius_mode`, `mode`, `hand`, `direction`, `height_from_reference`, ' +
  '`radius`, `pitch`, `turns`, `height`, `helix_angle`, `offset`, `start_angle` and `auto_hidden` set the same ' +
  'keys `set_helix_field` does, and every numeric field takes a number or an expression. Defaults are ' +
  'radius_mode derived, mode pitch_turns, pitch 1, turns 5, height 5, helix_angle 5, offset 0, start_angle 0, ' +
  'hand right and direction normal. Each mode reads its own pair (pitch and turns, pitch and height, turns and ' +
  'height, angle and turns, or angle and height); a value for the unused pair is stored and ignored.'

const fieldOf = (label: string, type: FieldSetterType, extra = '') =>
  str(`The ${label} field to set. Valid fields: ${(setterFieldNames(type) ?? []).join(', ')}.${extra}`)
// A setter value's real type is the named schema field's; name that definition
// instead of trying to restate every feature field's union here. The enum
// members are generated from the schema, so a renamed value cannot go stale, and
// the empty-clear sentence names exactly the fields EMPTY_REF_CLEARS and
// EMPTY_LIST_CLEARS admit, so the note cannot promise a clear the boundary
// refuses.
const EMPTY_CLEAR_NOTE = (type: FieldSetterType): string => {
  const clears = [
    ...(EMPTY_REF_CLEARS[type] ?? []),
    ...(EMPTY_LIST_CLEARS[type] ?? []),
  ].map(name => `\`${name}\``)
  const empty = clears.length === 0
    ? ' An empty value is refused: it is the clear of no field of this kind.'
    : ` An empty value clears ${clears.join(' or ')} and is refused for every other field.`
  return ' A null value clears an optional field (the key is deleted); '
    + 'null on a required field is refused by name.' + empty
}

const setterValue = (kind: SetterKind) =>
  anyValue(
    `The new value for the named field; its type follows FEATURE_SCHEMA_BY_KIND.${kind} in persistence/partDocSchema.ts.`
    + enumFieldsNote(kind)
    + EMPTY_CLEAR_NOTE(SETTER_TYPE_BY_KIND[kind]),
  )
const planeDefinitionValue = () =>
  ({
    type: 'scalar',
    required: true,
    note: 'The new value for the named plane definition field; its type follows planeDefinitionSchema() (the generated PlaneDef) in persistence/partDocSchema.ts.'
      + enumFieldsNote('plane')
      + ' An empty value is refused. A null value is refused too (the wire requires a scalar); '
      + 'this mutation cannot delete a plane definition field. origin_rotation\'s vector fields take only '
      + 'their scalar spelling here (origin a point ref, rotation_axis an "x"/"y"/"z" letter); author the '
      + 'coordinate or vector spelling in add_plane\'s definition object.',
  } as const)

/** The enum-valued fields of a feature kind, as `name: a|b|c`, read from the
 *  kind's schema so the note follows the union rather than a second list. A
 *  property the schema also describes carries that sentence with it, so a
 *  value whose meaning is not obvious (hole.direction) is explained in the
 *  catalog instead of needing a hand-kept second copy. */
function enumFieldsNote(kind: FeatureKind): string {
  const params = featureParamsSchema(kind)
  if (params === null) return ''
  const entries: string[] = []
  for (const [name, property] of Object.entries(params.properties as Record<string, JsonSchema>)) {
    if (!Array.isArray(property.enum)) continue
    const description = typeof property.description === 'string' ? ` (${property.description})` : ''
    entries.push(`${name}: ${property.enum.join('|')}${description}`)
  }
  return entries.length === 0 ? '' : ` Enum fields: ${entries.join('; ')}.`
}

export const MUTATION_CATALOG = {
  move_vertex: {
    summary: 'Drag one sketch vertex to a point (gesture plumbing).',
    hidden: true,
    fields: {
      featureId: str(),
      entityId: str(),
      vertexKey: str(),
      to: point(),
      solvedGeometry: solvedGeometry(),
    },
  },
  move_vertex_with_constraint: {
    summary: 'Drag a sketch vertex and pin it to a snap target (gesture plumbing).',
    hidden: true,
    fields: {
      featureId: str(),
      entityId: str(),
      vertexKey: str(),
      to: point(),
      constraintKind: str(),
      snapVertexId: optStr(),
      snapEntityRef: optStr(),
      solvedGeometry: solvedGeometry(),
    },
  },
  move_entity: {
    summary: 'Drag one sketch entity by a delta.',
    fields: {
      featureId: str(),
      entityId: str(),
      delta: point(),
      solvedGeometry: solvedGeometry(),
    },
  },
  move_sketch_group: {
    summary: 'Drag a whole selection of sketch entities and points by one delta (one undo entry).',
    note: 'Each member is `{ entityId, vertexKey }`: `vertexKey` names one point (its pair only moves) or `edge` for the whole entity. Every entity must belong to `featureId`; a member naming an unknown entity is refused by name.',
    fields: {
      featureId: str(),
      members: arr('The moved elements, each `{ entityId, vertexKey }`; see the row note for the member spelling.'),
      delta: point(),
      solvedGeometry: solvedGeometry(),
    },
  },
  resize_circle: {
    summary: 'Resize one sketch circle by a new radius.',
    fields: {
      featureId: str(),
      entityId: str(),
      radius: num(),
      solvedGeometry: solvedGeometry(),
    },
  },
  add_constraint: {
    summary: 'Add a sketch constraint over entity refs.',
    note: VERTEX_REF_NOTE + ' ' + MIDPOINT_TARGET_NOTE + CONSTRAINT_PROJECTION_NOTE + ' ' + ANGLE_VALUE_NOTE
      + ' ' + CONSTRAINT_DUPLICATE_NOTE + ' ' + CONSTRAINT_PART_OPERAND_NOTE + ' ' + TANGENT_PAIR_NOTE + ' '
      + DRIVEN_CONSTRAINT_NOTE + ' ' + HELD_CONSTRAINT_NOTE,
    fields: {
      featureId: str(),
      kind: str(CONSTRAINT_KIND_NOTE),
      targets: arr('Entity, vertex or body edge/vertex refs the constraint names; a body pick also takes {selector} and is projected first; see the row note for the spelling.'),
      value: optScalar('A number, or an expression string such as `"width/2"` stored as typed and resolved by the solve.'),
      pos: optPoint(),
      sign: optNum(CONSTRAINT_SIGN_NOTE),
      linear_axis: optStr('`diameter` only: `"x"` draws it as a horizontal linear dimension across the circle\'s left and right extremes, `"y"` a vertical one across bottom and top; absent draws it radially. Drawing only, the value is the same diameter; any other kind refuses it.'),
      id: optStr('A caller-supplied constraint id (the editor names the row it opens for the value it just placed); omitted mints a unique one.'),
      driven: optBool('True authors a reference dimension; only drivable dimension kinds accept it.'),
      hold: optBool('True keeps a satisfied, locally redundant geometric row as a hold row and driver; never inferred.'),
      name: optStr('An expression name for a dimension; only dimension kinds accept it. The name shares one namespace with expression features, and its value publishes to features after the sketch and, while the dimension drives, to the other dimensions of the sketch.'),
    },
  },
  set_constraint_value: {
    summary: 'Set a dimension constraint value.',
    note: ANGLE_SET_VALUE_NOTE,
    fields: {
      featureId: str(),
      constraintId: str(),
      value: scalar('A number, or an expression string such as `"width/2"` stored as typed and resolved by the solve. A `point_distance` value of 0 is refused; coincident points are a `coincident` constraint.'),
      rescale_about: optPoint('Optional sketch-local centre: scales an otherwise unreferenced sketch so the first length dimension fits; a non-constant expression, a unit-suffixed constant such as `25.4mm` or any other document content makes it a plain value write.'),
    },
  },
  set_constraint_pos: {
    summary: 'Move a dimension label.',
    fields: { featureId: str(), constraintId: str(), pos: point() },
  },
  set_constraint_sign: {
    summary: 'Flip a signed dimension: sets +1 or -1; any negative value is -1, anything else +1.',
    fields: { featureId: str(), constraintId: str(), sign: num(CONSTRAINT_SIGN_NOTE) },
  },
  set_constraint_driven: {
    summary: 'Toggle a dimension between driving and a driven reference measurement.',
    note: DRIVEN_CONSTRAINT_NOTE + ' Making a dimension driven is refused while another dimension of its sketch uses its name. `value` is the measurement to write when the dimension becomes '
      + 'driving again; the command layer supplies it so the geometry does not jump. A redundant '
      + 'un-drive is refused before the mutation with the overconstrain reason.',
    fields: {
      featureId: str(),
      constraintId: str(),
      driven: bool(),
      value: optNum('The measured value the toggle writes when making the dimension driving.'),
    },
  },
  set_constraint_name: {
    summary: 'Set or clear one dimension\'s expression name.',
    note: 'The name shares one namespace with expression features: an identifier, not a reserved mathjs constant, unique across both. Renaming rewrites expressions that use the old name in the same mutation; clearing a name that is still referenced is refused. The other dimensions of the same sketch may use the name of a driving dimension, in any order. Only dimension kinds can be named.',
    fields: {
      featureId: str(),
      constraintId: str(),
      name: requiredNullableStr('The name, or null to clear it.'),
    },
  },
  freeze_projection: {
    summary: 'Convert a projected entity or projection constraint to ordinary geometry, fixed by default.',
    note: 'Removes the live `projection` row and keeps the geometry it held: `fixed` (the default) pins the '
      + 'baked position with one whole-entity `fixed` constraint per frozen entity, so a later source edit, '
      + 'delete or reorder cannot move it; `free` removes only the link. `target` is a projected entity id, '
      + 'a projection constraint id, or one of a face projection\'s derived member ids (that freezes the '
      + 'whole face). A face projection needs the solved member rows in `materialize`, exactly as a '
      + 'materialize delete does; the drive fills it from the last settle, so a script need not. A dormant '
      + 'projection freezes its cast rows the same way: the last good member geometry is written as ordinary '
      + 'rows. The step '
      + 'reply names the new fixed constraint ids in `createdIds`. A target that names no projection, or a '
      + 'projection whose entity never had a position, is refused by name and leaves the document untouched; '
      + 'the remedy there is deleting the projection.',
    fields: {
      featureId: str('The sketch feature the projection lives in.'),
      target: str(
        'The projected entity id, the projection constraint id, or one of a face projection\'s derived '
        + 'member ids.',
      ),
      mode: optStr('fixed (default) pins the baked position; free removes only the link and leaves the geometry free.'),
      materialize: optArr(
        'Face projections only: the member rows the last solve derived, as [{id, kind, params}]. The drive '
        + 'fills this from the last settle, so a script normally omits it. The rows keep their derived ids, '
        + 'so constraints naming a member keep working.',
      ),
    },
  },
  delete: {
    summary: 'Delete sketch entities, vertices or constraints by `targets` refs '
      + '(entity:/vertex:/constraint: <sketchId>:...), not featureId + ids.',
    fields: {
      targets: arr(
        'Sketch targets to delete: "entity:<sketchId>:<entityId>", ' +
        '"vertex:<sketchId>:<entityId>:<vertexKey>" or "constraint:<sketchId>:<constraintId>". ' +
        'A derived face-projection member is deleted by adding its construction token to the ' +
        'projection\'s `excluded`; features are deleted with delete_feature, not with a sketch target.',
      ),
      materialize: optArr(
        'Freezing a face projection: the member rows the last solve derived, as ' +
        '[{id, kind, params}]. Delete the projection constraint in the same call; the rows keep the ' +
        'same ids, so constraints naming them keep working and later upstream edits no longer move them. ' +
        '`freeze_projection` is the same write with a fixed pin, and is the better spelling when the ' +
        'geometry is meant to stay.',
      ),
    },
  },
  add_entity: {
    summary: 'Add one sketch entity of a kind with numeric params.',
    note: ADD_ENTITY_NOTE,
    fields: {
      featureId: str(),
      kind: str('Entity kind: line, circle, arc, ellipse, spline, fit_spline or point. A fit_spline takes its flat fit points plus optional tangents/tangentScale.'),
      params: arr(ENTITY_PARAMS_NOTE),
      entityId: optStr(),
      dimensions: optBool('Add the size dimension for a kind that has one: a line\'s length, a circle\'s or arc\'s radius. Other kinds ignore it.'),
      construction: optBool(
        'Create the entity as construction geometry (reference only, excluded from profiles). '
        + 'Absent means an ordinary profile entity; toggle_construction flips it afterwards.',
      ),
      tangents: optArr(FIT_SPLINE_TANGENTS_NOTE),
      tangentScale: optBool(FIT_SPLINE_TANGENT_SCALE_NOTE),
    },
  },
  import_dxf: {
    summary: 'Import the entities of an ASCII DXF profile into a sketch.',
    note: DXF_IMPORT_NOTE,
    fields: {
      featureId: str('The sketch feature the imported entities land in.'),
      content: optStr('The ASCII DXF file text; give this or `file`, not both.'),
      file: optStr('The id of a DXF entry in the run call\'s files map; give this or `content`, not both.'),
      layers: optArr(
        'Names of the layers to import, matched case-insensitively after trimming; absent imports every '
        + 'layer. Entities on other layers are ignored, including ones that would otherwise refuse the '
        + 'file. An unknown name is refused with the file\'s layer list and counts.',
      ),
      group: optBool(
        'Hold every imported entity in one Group constraint (default true), so the profile keeps its '
        + 'shape and arrives with 3 DOF (two translations and a rotation). `false` imports plain entities '
        + 'the caller constrains itself.',
      ),
    },
  },
  add_text: {
    summary: 'Write a string into a sketch as authored glyph outlines (lines and cubic splines).',
    note: ADD_TEXT_NOTE,
    fields: {
      featureId: str('The sketch the outlines land in.'),
      text: str('Printable ASCII (U+0020..U+007E), one line.'),
      origin: optPoint('The baseline start in sketch coordinates; default [0, 0].'),
      size: optNum(),
      angle: optNum(),
      align: optStr('left | center | right: which part of the run sits on origin; default left.'),
    },
  },
  insert_fit_point: {
    summary: 'Insert one fit point into a fit spline at a positional index.',
    fields: {
      featureId: str(),
      entityId: str(),
      index: num('Insertion index, 0..N (N appends after the last point).'),
      point: point(),
    },
  },
  set_fit_spline_handle: {
    summary: 'Set or remove one end handle of a fit spline.',
    fields: {
      featureId: str(),
      entityId: str(),
      end: str('Which end: start or end.'),
      handle: anyValue('Absolute handle point [x, y], or null to remove the handle.'),
    },
  },
  add_entity_with_constraint: {
    summary: 'Add a sketch entity and pin one of its vertices to a snap target.',
    note: '`vertexKey` names the new entity vertex the snap constraint attaches: start/end on a line, center on a circle, start/end/center on an arc (start is the a0_deg end), center/major1/major2/minor1/minor2 on an ellipse, start/c1/c2/end on a spline, xy on a point, start/fit<k>/end/c1/c2 on a fit_spline (interior keys fit1..fitN, one-based).',
    fields: {
      featureId: str(),
      kind: str('Entity kind: line, circle, arc, ellipse, spline, fit_spline or point. A fit_spline takes its flat fit points plus optional tangents/tangentScale.'),
      params: arr(ENTITY_PARAMS_NOTE),
      vertexKey: str(),
      snapVertexId: optStr(),
      snapEntityRef: optStr(),
      constraintKind: str(),
      entityId: optStr(),
      construction: optBool(
        'Create the entity as construction geometry (reference only, excluded from profiles). '
        + 'Absent means an ordinary profile entity; toggle_construction flips it afterwards.',
      ),
      tangents: optArr(FIT_SPLINE_TANGENTS_NOTE),
      tangentScale: optBool(FIT_SPLINE_TANGENT_SCALE_NOTE),
    },
  },
  add_projected_entity: {
    summary: 'Project a part edge, face or another sketch\'s geometry into a sketch as a live projection constraint.',
    note: 'The source is a part edge/vertex/face query, `@builtin_origin`, or a whole entity of another sketch '
      + '(`@<sketchId>/<entityId>`; ' + PROJECTION_VERTEX_KEYS_NOTE + '). A sketch line, '
      + 'circle or arc projects as that curve; a foreign spline or ellipse is refused and reported in '
      + '`projection_errors` (a projection that already had a position keeps it as free geometry and the '
      + 'link resumes when the source returns; one that never had any is left out of the profile). A part '
      + 'circle, arc or ellipse edge, or another sketch\'s circle or arc, seen '
      + 'edge-on projects as a line (its silhouette extent); `kind: "point"` on such a curved source projects '
      + 'its centre in any orientation. A line perpendicular to the sketch plane projects as a point (its '
      + 'midpoint). A `source` that can never resolve is refused with the cause (a sketch projecting its own '
      + 'entity, an unknown sketch or entity, a forward reference to a later sketch, a `$` cycle, or a source '
      + 'with no position); a part query resolves against the settled solve and is refused when nothing '
      + 'matches. A FACE source is one live projection with no target: its boundary edges are derived as '
      + 'members on every solve, so a later fillet or cut adds or removes members without a new pick. A supplied '
      + '`kind` is ignored for a face source (the whole wire is derived). Seam edges are skipped. Members are not '
      + 'document rows; their ids live in the constraint\'s `members` map and a deleted member is recorded in '
      + '`excluded`. A face whose source stops resolving keeps its last boundary as free geometry (the solve '
      + 'reports it in `projection_dormant`) and the link follows the face again if it returns. '
      + '`construction: true` makes the whole wire construction geometry (a face) or the held row '
      + 'construction (every other source), so it can be dimensioned against without bounding the profile; '
      + '`toggle_construction` flips it afterwards. Delete the constraint to freeze the members into ordinary '
      + 'geometry, or `freeze_projection` to unlink and pin them in one step (frozen rows inherit the flag). The kind is re-resolved '
      + 'on every solve, and a constraint that names a point key or a kind the projection\'s CURRENT kind does '
      + 'not have is ignored and reported in `dropped_constraints` (a `diameter` on a circle that tilted to an '
      + 'ellipse); the document keeps the constraint, so a source that changes back re-enables it.',
    fields: {
      featureId: str(),
      kind: optStr(
        'Entity kind: line, circle, arc, ellipse, spline or point. Omit it for a face source (the whole '
        + 'wire is derived; a supplied kind is ignored, so pick one edge if you want a centre point), or '
        + 'with a selector source: the drive infers the kind from the element the selector matched '
        + '(an edge keeps its curve kind, a vertex or face projects as point).',
      ),
      source: queryOrSelector(PROJECTION_SOURCE_NOTE),
      entityId: optStr(),
      constraintId: optStr(),
      members: {
        type: 'object',
        required: false,
        note: 'Face sources only: construction token -> derived member id, recorded so a replay needs no live '
          + 'solve. The id must equal the form derived from the constraint id and the token; a caller that '
          + 'omits the map lets the applier derive it from the last solved face boundary.',
      },
      excluded: optArr('Face sources only: construction tokens the user removed; a later solve never re-adds them.'),
      construction: optBool(
        'Create the projection as construction geometry: a face source flags the whole wire, any other '
        + 'source the held row. It then bounds no profile but can still be dimensioned against.',
      ),
    },
  },
  add_rect: {
    summary: 'Add an axis-aligned rectangle with its lines and constraints; '
      + 'the created line ids are ordered bottom, right, top, left.',
    fields: {
      featureId: str(),
      p0: point(),
      p1: point(),
      p0Ref: nullableStr(),
      p1Ref: nullableStr(),
      dimensions: optBool('Add length constraints for the width and height from the authored points. With p0Ref on the origin or a projection the rectangle is fully constrained.'),
      construction: optBool(
        'Create every added entity (all four lines) as construction geometry. Absent means ordinary profile entities.',
      ),
      entityIds: optArr('Optional authored ids for the four lines, in bottom, right, top, left order. '
        + 'The list must hold exactly 4 ids, each unused in the sketch.'),
    },
  },
  add_center_rect: {
    summary: 'Add a rectangle by centre and corner.',
    note: '`corner` is the half-diagonal corner: the rectangle mirrors it through `center`, so '
      + 'center [0,0] with corner [1,1] gives a 2x2 rectangle. The feature also leaves a centre point entity '
      + '(ordinary geometry unless the add passes `construction: true`, which flags the helper point too) that the '
      + 'diagonal midpoint constraint references; delete it if it is not wanted. '
      + 'The created entity ids are the four lines, then the centre point: line 1 lies on the mirrored corner\'s y, '
      + 'line 2 on `corner`\'s x, line 3 on `corner`\'s y, line 4 on the mirrored corner\'s x. With `corner` up and right '
      + 'of `center` that is bottom, right, top, left, the add_rect order.',
    fields: {
      featureId: str(),
      center: point(),
      corner: point(),
      centerRef: nullableStr(),
      cornerRef: nullableStr(),
      dimensions: optBool('Add length constraints for the width and height. With centerRef on the origin or a projection the rectangle is fully constrained.'),
      construction: optBool(
        'Create every added entity (the four lines and the helper centre point) as construction geometry. Absent means ordinary profile entities.',
      ),
      entityIds: optArr('Optional authored ids for the four lines then the centre point (5 ids); '
        + 'the lines are in bottom, right, top, left order, each id unused in the sketch.'),
    },
  },
  add_ngon: {
    summary: 'Add a regular polygon by centre, corner and side count.',
    note: 'The created entity ids are the n lines in chain order, then the construction circumcircle.' +
      CREATED_IDS_REPLY_NOTE,
    fields: {
      featureId: str(),
      center: point(),
      corner: point(),
      sides: num(),
      centerRef: nullableStr(),
      cornerRef: nullableStr(),
      dimensions: optBool('Add the circumradius and pin one side horizontal. With centerRef on the origin or a projection the n-gon is fully constrained.'),
      construction: optBool(
        'Create every added entity (the n sides, and the already-construction circumcircle) as construction geometry. Absent means ordinary profile sides.',
      ),
      entityIds: optArr('Optional authored ids for the n lines in chain order then the construction '
        + 'circumcircle (sides + 1 ids), each unused in the sketch.'),
    },
  },
  add_three_point_arc: {
    summary: 'Add an arc through three points: a start, a point on the arc, and an end.',
    note: '`start` is the first point, `through` lies on the arc, and `end` is the last, the order of '
      + 'CadQuery\'s threePointArc. The arc is stored counter-clockwise from a0_deg to a1_deg, so the vertex key '
      + 'at the given start is `start` when start -> through -> end runs counter-clockwise and `end` when it runs '
      + 'clockwise. The through point also picks the side, so a through point beyond the chord gives the major arc '
      + '(a sweep over 180 degrees). Without refs the stored centre, radius and angles are rounded to the 1e-6 '
      + 'document grid, so the arc ends land within about 1e-6 of the given points, inside the 1e-5 loop closure '
      + '(a profile closes), but they are not constrained to a neighbour. `startRef` and `endRef` name what each '
      + 'end snapped to, a `vertex:` ref such as vertex:sk1:l1:end or an `entity:` ref for a point on that curve, '
      + 'and pin that end with a coincident. An arc given by centre and angles is still add_entity kind: arc. '
      + 'The step reply names the arc id followed by its constraint ids, up to two, and carries `vertexKeys`: '
      + 'an object whose `start` and `end` fields name the stored vertex key ("start" or "end") that holds each of '
      + 'the given start and end points, so the next step can write vertex:<sketchId>:<arcId>:<key>.',
    fields: {
      featureId: str(),
      start: point('The first end of the arc.'),
      through: point('A point on the arc; it picks which side of the chord the arc takes.'),
      end: point('The other end of the arc.'),
      startRef: nullableStr(),
      endRef: nullableStr(),
      entityId: optStr('Optional authored arc id, unused in the sketch.'),
      construction: optBool(
        'Create the arc as construction geometry (reference only, excluded from profiles). '
        + 'Absent means an ordinary profile entity; toggle_construction flips it afterwards.',
      ),
    },
  },
  apply_offset: {
    summary: 'Offset sketch entities by a distance. Each sourceId must name an entity in the featureId sketch; '
      + 'a connected chain (coincident or coordinate-joined) is refitted corner to corner: every rebuilt joint '
      + 'gets a coincident on the two copy vertices, a sharp joint is mitred on the offset curves, and a joint '
      + 'the sources already meet tangentially keeps the coincident plus a `tangent`.',
    note: OFFSET_SIDE_NOTE,
    fields: { featureId: str(), sourceIds: arr(), distance: num('Signed; see the row note for the side.') },
  },
  mirror_entities: {
    summary: 'Mirror sketch entities about a line of the same sketch, adding the mirrored copies as authored geometry.',
    note: MIRROR_ENTITIES_NOTE,
    fields: {
      featureId: str(),
      sourceIds: arr('Bare entity ids of the featureId sketch; the axis may not be one of them, and projected entities are refused.'),
      line: str('Entity id of one line-kind entity of the same sketch (normal or construction); it is the axis and is not mirrored.'),
    },
  },
  fillet_corners: {
    summary: 'Round one or more sketch corners by trimming both straight sides and adding a tangent arc.',
    note: FILLET_CORNERS_NOTE,
    fields: {
      featureId: str(),
      radius: num('The fillet radius; a side may be used up exactly (within 0.00001), beyond which the corner is refused naming the greatest radius.'),
      corners: arr('Non-empty list of { a, aVertex, b, bVertex, side? }: bare entity ids of two line entities in the featureId sketch, each with the endpoint key that meets at the corner; side is convex or concave and skips the material probe.'),
    },
  },
  split_entity: {
    summary: 'Split one sketch curve at one or more points into entities meeting there; the shape does not change.',
    note: SPLIT_ENTITY_NOTE,
    fields: {
      featureId: str(),
      entityId: str('Bare id of the line, arc, circle or cubic spline to split.'),
      at: arr('Non-empty list of [x, y] sketch-plane points, each within 0.001 of the curve, inside its span, off its ends and distinct; a circle needs at least two.'),
    },
  },
  trim_entity: {
    summary: 'Remove the piece of one sketch curve between the two nearest cuts (or the whole curve when nothing cuts it).',
    note: TRIM_ENTITY_NOTE,
    fields: {
      featureId: str(),
      entityId: str('Bare id of the curve to trim.'),
      from: nullableObj('{ at: [x, y], by: cutter id | null } where the removed piece starts, or null for the curve\'s start.'),
      to: nullableObj('{ at: [x, y], by: cutter id | null } where the removed piece ends, or null for the curve\'s end.'),
    },
  },
  extend_entity: {
    summary: 'Grow one open end of a line or an arc along its own carrier to the first boundary, and tie it there.',
    note: EXTEND_ENTITY_NOTE,
    fields: {
      featureId: str(),
      entityId: str('Bare id of the line or arc to extend.'),
      end: str('"start" or "end": which open end grows.'),
      to: point('The stored boundary point on the continuation, beyond the current end. Send it with `by`; omit both to let the drive run the extension query.'),
      by: str('Bare id of the curve or point the end lands on.'),
    },
  },
  pattern_entities: {
    summary: 'Repeat sketch entities as authored copies: linear, grid, rotate, or one transformed copy (optionally into another sketch on the same plane).',
    note: PATTERN_ENTITIES_NOTE,
    fields: {
      featureId: str('The sketch holding the sources.'),
      sourceIds: arr('Bare entity ids of the featureId sketch; projected entities are refused.'),
      mode: str('linear | grid | rotate | copy.'),
      count: optNum(),
      count2: optNum(),
      pitch: optNum(),
      pitch2: optNum(),
      direction: optPoint('linear/grid: the step direction, normalized; default [1, 0].'),
      direction2: optPoint('grid: the second direction, normalized; default [0, 1].'),
      angle_deg: optNum(),
      center: optPoint('rotate/copy: the rotation centre in sketch coordinates; default [0, 0].'),
      translate: optPoint('copy: the move applied after the rotation.'),
      targetFeatureId: optStr('copy: another sketch on the same plane to copy into; default the source sketch.'),
    },
  },
  paste_sketch_entities: {
    summary: 'Paste a clipboard clip of sketch entities, with the constraints that stay inside it, as authored geometry.',
    note: PASTE_NOTE,
    fields: {
      featureId: str('The sketch to paste into; it may be on any plane and in any document unit.'),
      clip: obj('The clip envelope the Copy command writes: { oversolved: 1, kind: "sketch-entities", entities, initial, constraints, length_unit }.'),
      offset: optPoint('The [x, y] translation applied to the clip in the target sketch frame, in the target document unit; default [0, 0].'),
    },
  },
  toggle_construction: {
    summary: 'Toggle construction mode on sketch entities or a face projection.',
    note: 'A face projection is toggled whole-wire: a target naming any of its member ids, or the '
      + 'projection constraint id, flips the one flag on the constraint, so every edge of the wire changes '
      + 'together. A mixed list toggles each target it names. An id no row, member or face projection '
      + 'carries is refused by name.',
    fields: {
      targets: arr('Entity targets of the form "entity:<sketchId>:<entityId>"; a face projection member id '
        + 'or the projection constraint id in the same form flips the whole wire. A bare id is refused.'),
    },
  },
  set_feature_plane: {
    summary: 'Move a sketch to another plane, or clear it with an empty plane to leave the sketch unplaced.',
    note: PLANE_REF_NOTE,
    fields: { featureId: str(), plane: queryOrSelector(PLANE_QUERY_NOTE) },
  },
  add_sketch: {
    summary: 'Add a sketch feature, optionally on a plane (an unplaced sketch waits for set_feature_plane).',
    note: PLANE_REF_NOTE,
    fields: {
      featureId: str(),
      label: optStr(),
      plane: optQueryOrSelector(PLANE_QUERY_NOTE),
      insertAt: insertAt(),
    },
  },
  delete_feature: {
    summary: 'Delete a feature; dependents stay and report the missing input.',
    fields: { featureId: str() },
  },
  set_feature_visibility: {
    summary: 'Show or hide a sketch, helix, plane or origin; a body uses `set_body_visibility`.',
    fields: { featureId: str(), visible: bool() },
  },
  add_plane: {
    summary: 'Add a construction plane feature.',
    note: PLANE_MODE_NOTE,
    fields: {
      ...featureAddFields(),
      definition: shapedObj(
        planeDefinitionSchema(),
        'The plane definition object; the schema lists its modes and fields. The definition\'s `face`, `edge`, ' +
        '`line`, `point`, `p1`, `p2`, `p3` and `origin` each also take `{selector}` (a select selector naming ' +
        'exactly one element of the kind that field reads); the drive resolves it before the plane is added. ' +
        SELECTOR_SHAPE_NOTE,
      ),
      before: optStr('A feature id; the new plane is inserted directly above it instead of appended.'),
    },
  },
  set_plane_definition_field: {
    summary: 'Set one field of a construction plane definition.',
    note: selectorSetterNote('set_plane_definition_field'),
    fields: { featureId: str(), field: fieldOf('plane definition', 'set_plane_definition_field'), value: planeDefinitionValue() },
  },
  rename_feature: {
    summary: 'Rename a feature.',
    fields: { featureId: str(), label: str() },
  },
  toggle_sketch_plane_visibility: {
    summary: 'Toggle every sketch plane overlay.',
    fields: {},
  },
  toggle_plane_visibility: {
    summary: 'Toggle every construction plane overlay.',
    fields: {},
  },
  add_extrude: {
    summary: 'Extrude a sketch along its plane normal, optionally with its direction, termination, operation and merge target.',
    note: EXTRUDE_INLINE_NOTE,
    fields: {
      ...featureAddFields(),
      sketchQuery: sketchQuery(),
      distance: optNum('Required unless `termination` is `through_all`, which stores no distance at all (the key the document stores as extrude.distance). Under `up_to` and `up_to_next` it is stored but not read as the length (the target decides), and its sign has no effect on the direction. Any non-zero value builds the same solid; 0 is still refused, `up_to_next` at once and an `up_to` once its target resolves (an `up_to` that cannot resolve builds nothing).'),
      taper: optScalar('Degrees of draft along the extrude direction: positive narrows the profile, negative widens it, and every lateral wall (holes included) drafts. Needs termination blind and direction normal or reverse; an angle that closes the profile exactly at `distance` builds to an apex (a pyramid, a cone), one that closes to a ridge is refused, and one that collapses the profile before `distance` is refused with the height it would collapse at (the key the document stores as extrude.taper).'),
      twist: optScalar('Degrees of TOTAL rotation of the profile about the sweep axis, spread evenly over distance: positive turns right-handed about the direction of travel, so reverse mirrors the geometry and keeps the same handedness; holes twist with the profile. The axis runs through the sketch origin (a sketch on a face turns about that face\'s centroid, a picked face about its own). Needs termination blind and direction normal or reverse, is refused with a taper, and is bounded at 7200 degrees (the key the document stores as extrude.twist).'),
      direction: optStr('normal | reverse | symmetric; defaults to normal (the key the document stores as extrude.direction).'),
      termination: optNullableStr('blind | up_to | up_to_next | through_all; defaults to blind. `up_to` ends the extrude at the `up_to` element instead of at `distance`; `up_to_next` stops at the first part it meets; `through_all` is a cut sized from the parts it can reach and stores no `distance` (omit it; a passed one is dropped and named in the step note), and `merge_target` narrows the reach, with `direction: symmetric` cutting both sides of the plane and normal/reverse cutting one (the key the document stores as extrude.termination). A null value clears it, so the add writes no key.'),
      up_to: optNullableQueryOrSelector('The element an up_to extrude stops at: `@<planeId>`, `@builtin_plane_front`, any part face planar or curved (a face query from `select`, or the viewport\'s `@<bodyId>/face/<n>` fallback), a `select` vertex query, or a sketch point ref (`@<sketchId>/<entityId>/xy`) (the key the document stores as extrude.up_to). Read only when `termination` is `up_to`; otherwise it is ignored. A null or empty value clears it. ' + SINGLE_PICK_SELECTOR_NOTE),
      up_to_offset: optNullableScalar('Material-signed distance moved on the stop surface of `up_to` or `up_to_next`: positive outward of the target part\'s material, negative into it; a datum plane or point has no material side, so positive is past it along the extrude. It is a true surface offset along the target normal. Default 0. (the key the document stores as extrude.up_to_offset)'),
      up_to_start: optNullableStr('sketch | surface; absent is sketch. `surface` builds only the slab between the stop surface and its offset, clipped to the profile footprint: the emboss/deboss mode, needing a face target and a non-zero up_to_offset; refused with direction symmetric and a taper (the key the document stores as extrude.up_to_start).'),
      operation: optStr('add | cut | new; absent means add (the key the document stores as extrude.operation).'),
      merge_target: optStr(MERGE_TARGET_NOTE),
    },
  },
  set_extrude_field: {
    summary: 'Set one extrude field (distance, direction, operation, ...).',
    note: EXTRUDE_FIELDS_NOTE + ' ' + EXTRUDE_OPERATION_FLIP_NOTE + ' ' + selectorSetterNote('set_extrude_field'),
    fields: { featureId: str(), field: fieldOf('extrude', 'set_extrude_field'), value: setterValue('extrude') },
  },
  add_extrude_profile: {
    summary: 'Add a profile sketch to an extrude.',
    fields: { featureId: str(), sketchQuery: sketchQuery() },
  },
  remove_extrude_profile: {
    summary: 'Remove a profile from an extrude by index.',
    fields: { featureId: str(), index: num() },
  },
  add_revolve: {
    summary: 'Revolve a sketch about a picked axis, optionally with its direction, operation and merge target.',
    note: REVOLVE_AXIS_NOTE + ' ' + REVOLVE_INLINE_NOTE,
    fields: {
      ...featureAddFields(),
      sketchQuery: sketchQuery(),
      angle: num(),
      axis: queryOrSelector(REVOLVE_AXIS_NOTE + ' ' + SINGLE_PICK_SELECTOR_NOTE),
      direction: optStr('normal | reverse | symmetric; defaults to normal (the key the document stores as revolve.direction).'),
      operation: optStr('add | cut | new; absent means add (the key the document stores as revolve.operation).'),
      merge_target: optStr(MERGE_TARGET_NOTE),
    },
  },
  set_revolve_field: {
    summary: 'Set one revolve field.',
    note: REVOLVE_AXIS_NOTE + ' `merge_target`: ' + MERGE_TARGET_NOTE + ' ' + selectorSetterNote('set_revolve_field'),
    fields: { featureId: str(), field: fieldOf('revolve', 'set_revolve_field'), value: setterValue('revolve') },
  },
  add_wrap: {
    summary: 'Wrap a sketch footprint onto a cylinder, cone, sphere or torus face and add or cut it by a height.',
    note: WRAP_NOTE,
    fields: {
      ...featureAddFields(),
      sketchQuery: sketchQuery(),
      target: optQueryOrSelector('The face to wrap onto: a face query from `select` or `@<partId>/face/<n>` (the key the document stores as wrap.target). Absent builds nothing and warns. ' + SINGLE_PICK_SELECTOR_NOTE),
      height: optScalar('Positive distance along the face normal; defaults to 1 (the key the document stores as wrap.height).'),
      operation: optStr('add | cut | new; absent means add (the key the document stores as wrap.operation).'),
      merge_target: optStr(MERGE_TARGET_NOTE),
    },
  },
  set_wrap_field: {
    summary: 'Set one wrap field (target, height, operation, merge_target).',
    note: WRAP_NOTE + ' ' + selectorSetterNote('set_wrap_field'),
    fields: { featureId: str(), field: fieldOf('wrap', 'set_wrap_field'), value: setterValue('wrap') },
  },
  add_revolve_profile: {
    summary: 'Add a profile sketch to a revolve.',
    fields: { featureId: str(), sketchQuery: sketchQuery() },
  },
  remove_revolve_profile: {
    summary: 'Remove a profile from a revolve by index.',
    fields: { featureId: str(), index: num() },
  },
  add_sweep: {
    summary: 'Sweep a profile sketch along a path sketch, carrying the profile\'s holes, optionally with its transition, multisection, operation and merge target.',
    note: SWEEP_INLINE_NOTE,
    fields: {
      ...featureAddFields(),
      sketchQuery: sweepSketchQuery(),
      pathQuery: pathQuery(),
      transition: optStr('mitre | round; absent means mitre.'),
      multisection: optBool(),
      operation: optStr('add | cut | new; absent means add (the key the document stores as sweep.operation).'),
      merge_target: optStr(MERGE_TARGET_NOTE),
    },
  },
  set_sweep_field: {
    summary: 'Set one sweep field.',
    fields: { featureId: str(), field: fieldOf('sweep', 'set_sweep_field'), value: setterValue('sweep') },
  },
  add_sweep_profile: {
    summary: 'Add a profile sketch to a sweep.',
    fields: { featureId: str(), sketchQuery: sweepSketchQuery() },
  },
  remove_sweep_profile: {
    summary: 'Remove a sweep profile by index.',
    fields: { featureId: str(), index: num() },
  },
  add_sweep_path: {
    summary: 'Add a path sketch to a sweep.',
    fields: { featureId: str(), pathQuery: pathQuery() },
  },
  remove_sweep_path: {
    summary: 'Remove a sweep path by index.',
    fields: { featureId: str(), index: num() },
  },
  add_import_step: {
    summary: 'Import a STEP file as a feature.',
    fields: {
      ...featureAddFields(),
      fileId: str('The files entry id carrying the bytes.'),
      scale: optScalar('A uniform scale, number or expression, applied to the imported shape. An inch document stores 1/25.4 here so the file keeps its physical size.'),
    },
  },
  add_fillet: {
    summary: 'Add a fillet feature, optionally with its edges and radius in the same call.',
    note: FILLET_BULK_NOTE,
    fields: {
      ...featureAddFields(),
      edges: optArr('Edge queries from `select`, or `{selector}` entries such as `edges: [{selector: ...}]` the drive resolves; the same array the document stores as fillet.edges. ' + SELECTOR_SHAPE_NOTE),
      radius: optScalar('A positive number or an expression string; defaults to 1 when omitted.'),
    },
  },
  add_chamfer: {
    summary: 'Add a chamfer feature, optionally with its edges, distance and kind in the same call.',
    note: CHAMFER_BULK_NOTE,
    fields: {
      ...featureAddFields(),
      edges: optArr('Edge queries from `select`, or `{selector}` entries such as `edges: [{selector: ...}]` the drive resolves; the same array the document stores as chamfer.edges. ' + SELECTOR_SHAPE_NOTE),
      distance: optScalar('A positive number or an expression string; defaults to 1 when omitted.'),
      kind: optStr('distance | two_distance | angle_distance; absent means distance.'),
      distance2: optScalar('Two-distance only: the positive second leg on the other face, a number or expression; absent uses `distance`, so a half-configured two-distance build is symmetric.'),
      angle: optScalar('Angle-distance only: the positive angle in degrees, a number or expression; absent means 45.'),
      reverse: optBool('two_distance and angle_distance: measure `distance` on the edge\'s other face. A plain distance chamfer ignores it.'),
    },
  },
  set_fillet_field: {
    summary: 'Set one fillet field, e.g. radius.',
    note: selectorSetterNote('set_fillet_field'),
    fields: { featureId: str(), field: fieldOf('fillet', 'set_fillet_field'), value: setterValue('fillet') },
  },
  set_chamfer_field: {
    summary: 'Set one chamfer field, e.g. distance.',
    note: selectorSetterNote('set_chamfer_field'),
    fields: { featureId: str(), field: fieldOf('chamfer', 'set_chamfer_field'), value: setterValue('chamfer') },
  },
  add_fillet_edge: {
    summary: 'Add an edge to fillet.',
    fields: { featureId: str(), edgeQuery: edgeQuery() },
  },
  remove_fillet_edge: {
    summary: 'Remove a fillet edge by index.',
    fields: { featureId: str(), index: num() },
  },
  add_chamfer_edge: {
    summary: 'Add an edge to chamfer.',
    fields: { featureId: str(), edgeQuery: edgeQuery() },
  },
  remove_chamfer_edge: {
    summary: 'Remove a chamfer edge by index.',
    fields: { featureId: str(), index: num() },
  },
  add_shell: {
    summary: 'Add a shell feature, optionally with its removed faces, thickness, direction and join in the same call.',
    note: SHELL_BULK_NOTE + ' ' + SHELL_FACES_NOTE,
    fields: {
      ...featureAddFields(),
      faces: optArr(
        'Face queries from `select` to remove (the openings), or `{selector}` entries the drive resolves; ' +
        'the same array the document stores as shell.faces. ' + SELECTOR_SHAPE_NOTE + ' ' +
        'May be empty when `source_body` names a part for a closed hollow.',
      ),
      thickness: optScalar('A positive number or an expression string; defaults to 1 when omitted.'),
      direction: optStr('inward or outward; defaults to inward (the same key the document stores as shell.direction).'),
      join: optStr('sharp or arc; defaults to sharp, which the document stores as an absent shell.join key.'),
    },
  },
  set_shell_field: {
    summary: 'Set one shell field, e.g. thickness.',
    note: SHELL_SIGN_NOTE + ' ' + selectorSetterNote('set_shell_field'),
    fields: { featureId: str(), field: fieldOf('shell', 'set_shell_field'), value: setterValue('shell') },
  },
  add_shell_face: {
    summary: 'Add a face to remove in a shell.',
    fields: { featureId: str(), faceQuery: faceQuery() },
  },
  remove_shell_face: {
    summary: 'Remove a shell face pick by index.',
    fields: { featureId: str(), index: num() },
  },
  add_move_face: {
    summary: 'Add a move-face feature, optionally with its faces and distance in the same call.',
    note: MOVE_FACE_INLINE_NOTE,
    fields: {
      ...featureAddFields(),
      faces: optArr(
        'Face queries from `select` (stored as `move_face.faces`); each face moves along its own outward ' +
        'normal. ' + LIST_PICK_SELECTOR_NOTE,
      ),
      distance: optScalar('Signed along each face\'s outward normal: positive adds material, negative removes it; defaults to 5.'),
    },
  },
  set_move_face_field: {
    summary: 'Set one move-face field.',
    note: selectorSetterNote('set_move_face_field'),
    fields: { featureId: str(), field: fieldOf('move-face', 'set_move_face_field'), value: setterValue('move_face') },
  },
  add_move_face_ref: {
    summary: 'Add a face for move-face.',
    fields: { featureId: str(), faceQuery: faceQuery() },
  },
  remove_move_face_ref: {
    summary: 'Remove a move-face pick by index.',
    fields: { featureId: str(), index: num() },
  },
  add_delete_face: {
    summary: 'Add a delete-face feature, optionally naming faces.',
    fields: {
      ...featureAddFields(),
      faces: optArr('Face queries from `select` to remove (the key the document stores as delete_face.faces). ' + LIST_PICK_SELECTOR_NOTE),
    },
  },
  add_delete_face_ref: {
    summary: 'Add a face to delete.',
    fields: { featureId: str(), faceQuery: faceQuery() },
  },
  remove_delete_face_ref: {
    summary: 'Remove a delete-face pick by index.',
    fields: { featureId: str(), index: num() },
  },
  add_boolean: {
    summary: 'Add a boolean feature, optionally with its operation, target, tools, keep_tools and clearance in the same call.',
    note: BOOLEAN_INLINE_NOTE + ' ' + BOOLEAN_ARRAY_TOOL_NOTE,
    fields: {
      ...featureAddFields(),
      operation: optStr('union | subtract | intersect; defaults to union.'),
      target: optStr('The base part (stored as `target`), e.g. body_ex1: a union or intersect keeps its id and name, and a subtract cuts the tools out of it. Required to solve.'),
      tools: optArr('Part ids (stored as `tools`), or an array feature ref (@<arrayId>) for every part of that array. At least one is required to solve.'),
      keep_tools: optBool(),
      clearance: optScalar('Signed, subtract only: the tool grows (+) or shrinks (-) before the cut; absent means 0.'),
    },
  },
  set_boolean_field: {
    summary: 'Set one boolean field, e.g. operation.',
    note: BOOLEAN_ARRAY_TOOL_NOTE,
    fields: { featureId: str(), field: fieldOf('boolean', 'set_boolean_field'), value: setterValue('boolean') },
  },
  add_boolean_tool: {
    summary: 'Add one part to a boolean\'s tools list.',
    note: BOOLEAN_ARRAY_TOOL_NOTE,
    fields: { featureId: str(), tool: partQuery() },
  },
  remove_boolean_tool: {
    summary: 'Remove one part from a boolean\'s tools list.',
    fields: { featureId: str(), tool: partQuery() },
  },
  add_linear_pattern: {
    summary: 'Add a linear pattern of a part or one earlier feature, optionally along a second direction.',
    note: LINEAR_PATTERN_NOTE + ' ' + LINEAR_PATTERN_INLINE_NOTE,
    fields: {
      ...featureAddFields(),
      subject: optStr('body | feature; defaults to body.'),
      source_body: optStr('Part subject: the part (stored as `source_body`) to copy, e.g. body_ex2.'),
      operation: optStr('Part subject: add | new; defaults to add.'),
      source_features: optArr('Feature subject: the features to repeat, e.g. ["@ex1", "@ex2"]; each is an extrude, revolve, sweep or wrap with operation add or cut, or a hole (a hole is always a cut).'),
      source_feature: optStr('Feature subject: the legacy single-source form of source_features, e.g. @ex1. Still accepted; a list or the singular key, not both.'),
      target_body: optStr('The part the pattern lands in (stored as `target_body`): a Part subject with Add fuses the source and every copy into it and consumes the source (empty fuses into the source), while a Feature subject applies every source to it instead of the part each source shaped.'),
      count: optScalar(),
      centered: optBool('Also generate the reverse side, so count 2 is three instances.'),
      skip: optAny(
        'Instances to leave out: a list of signed integer indices, or "i:j" cells for the second direction ' +
        '(column:row; a bare integer means i:0). The editor text form ("1, 2, 6, 7") is accepted too. ' +
        'Instance 0 is the original and cannot be skipped; negatives need centered.',
      ),
      pitch: optScalar(),
      direction_mode: optStr('direction_distance | directive_length | manual; defaults to direction_distance, which reads pitch.'),
      direction: optPoint('A 3-vector. In manual mode it is the whole step vector, and its components accept expressions.'),
      direction_query: optQueryOrSelector('A straight edge, sketch line, face or plane; overrides direction. ' + PLANE_AS_AXIS_NOTE + ' ' + SINGLE_PICK_SELECTOR_NOTE),
      invert: optBool(),
      second_direction: optBool('Add the second direction: direction 1 is the column, direction 2 the row.'),
      count_2: optScalar(),
      centered_2: optBool(),
      pitch_2: optScalar(),
      direction_2_mode: optStr('Direction 2\'s mode, same values as direction_mode.'),
      direction_2: optPoint('Direction 2\'s 3-vector; a manual step vector here too.'),
      direction_2_query: optQueryOrSelector('Direction 2\'s pick, same kinds as `direction_query`. ' + PLANE_AS_AXIS_NOTE + ' ' + SINGLE_PICK_SELECTOR_NOTE),
      invert_2: optBool(),
    },
  },
  set_linear_pattern_field: {
    summary: 'Set one linear pattern field, e.g. count, pitch or second direction.',
    note: LINEAR_PATTERN_NOTE + ' ' + selectorSetterNote('set_linear_pattern_field'),
    fields: {
      featureId: str(),
      field: fieldOf('linear pattern', 'set_linear_pattern_field'),
      value: setterValue('linear_pattern'),
    },
  },
  add_circular_pattern: {
    summary: 'Add a circular pattern of a part or one earlier feature, optionally with its angle.',
    note: CIRCULAR_PATTERN_NOTE + ' ' + CIRCULAR_AXIS_NOTE + ' ' + CIRCULAR_PATTERN_INLINE_NOTE,
    fields: {
      ...featureAddFields(),
      subject: optStr('body | feature; defaults to body.'),
      source_body: optStr('Part subject: the part (stored as `source_body`) to copy, e.g. body_ex2.'),
      operation: optStr('Part subject: add | new; defaults to add.'),
      source_features: optArr('Feature subject: the features to repeat, e.g. ["@ex1", "@ex2"]; each is an extrude, revolve, sweep or wrap with operation add or cut, or a hole (a hole is always a cut).'),
      source_feature: optStr('Feature subject: the legacy single-source form of source_features, e.g. @ex1. Still accepted; a list or the singular key, not both.'),
      target_body: optStr('The part the pattern lands in (stored as `target_body`): a Part subject with Add fuses the source and every copy into it and consumes the source (empty fuses into the source), while a Feature subject applies every source to it instead of the part each source shaped.'),
      count: optScalar(),
      centered: optBool('Also generate the reverse side, so count 2 is three instances.'),
      skip: optAny(
        'Instances to leave out: a list of signed integer indices. The editor text form ("1, 2, 6, 7") is ' +
        'accepted too. Instance 0 is the original and cannot be skipped; negatives need centered. ' +
        'A circular pattern has no grid, so a "i:j" cell is refused.',
      ),
      angle: optScalar(),
      equal_spacing: optBool('Defaults to true: angle is the full sweep. Off, it is the increment between neighbours.'),
      axis: optQueryOrSelector('An edge, sketch entity, face or plane ref; overrides the stored origin/direction pair. ' + PLANE_AS_AXIS_NOTE + ' ' + SINGLE_PICK_SELECTOR_NOTE),
      axis_origin: optPoint(),
      axis_direction: optPoint(),
      invert_axis: optBool(),
    },
  },
  set_circular_pattern_field: {
    summary: 'Set one circular pattern field, e.g. count, angle or axis.',
    note: CIRCULAR_PATTERN_NOTE + ' ' + selectorSetterNote('set_circular_pattern_field'),
    fields: {
      featureId: str(),
      field: fieldOf('circular pattern', 'set_circular_pattern_field'),
      value: setterValue('circular_pattern'),
    },
  },
  add_curve_pattern: {
    summary: 'Add a curve pattern of a part or one earlier feature along a path.',
    note: CURVE_PATTERN_NOTE + ' ' + CURVE_PATH_NOTE + ' ' + CURVE_PATTERN_INLINE_NOTE,
    fields: {
      ...featureAddFields(),
      subject: optStr('body | feature; defaults to body.'),
      source_body: optStr('Part subject: the part (stored as `source_body`) to copy, e.g. body_ex2.'),
      operation: optStr('Part subject: add | new; defaults to add.'),
      source_features: optArr('Feature subject: the features to repeat, e.g. ["@ex1", "@ex2"]; each is an extrude, revolve, sweep or wrap with operation add or cut, or a hole (a hole is always a cut).'),
      source_feature: optStr('Feature subject: the legacy single-source form of source_features, e.g. @ex1. Still accepted; a list or the singular key, not both.'),
      target_body: optStr('The part the pattern lands in (stored as `target_body`): a Part subject with Add fuses the source and every copy into it and consumes the source (empty fuses into the source), while a Feature subject applies every source to it instead of the part each source shaped.'),
      pathQuery: pathQuery(),
      count: optScalar(),
      spacing: optStr('equal | distance; defaults to equal (the path length split over the count).'),
      distance: optScalar('Distance mode only: the arc length between neighbours.'),
      reverse: optBool('Walk the path from its far end.'),
      orientation: optStr('tangent | normal_to | fixed; defaults to tangent.'),
      normal_ref: optQueryOrSelector('Normal To only: a plane, planar face or straight edge to turn the copies about. ' + SINGLE_PICK_SELECTOR_NOTE),
      skip: optAny(
        'Instances to leave out: a list of positive integer indices. The editor text form ("1, 2, 6") is ' +
        'accepted too. Instance 0 is the original and cannot be skipped, and a curve pattern has no grid, ' +
        'so an "i:j" cell is refused.',
      ),
    },
  },
  set_curve_pattern_field: {
    summary: 'Set one curve pattern field, e.g. count, spacing, distance or orientation.',
    note: CURVE_PATTERN_NOTE + ' ' + selectorSetterNote('set_curve_pattern_field'),
    fields: {
      featureId: str(),
      field: fieldOf('curve pattern', 'set_curve_pattern_field'),
      value: setterValue('curve_pattern'),
    },
  },
  add_curve_pattern_path: {
    summary: 'Add a path curve to a curve pattern.',
    note: CURVE_PATH_NOTE,
    fields: { featureId: str(), pathQuery: pathQuery() },
  },
  remove_curve_pattern_path: {
    summary: 'Remove a curve pattern path by index.',
    fields: { featureId: str(), index: num() },
  },
  add_instance_pattern: {
    summary: 'Add an instance pattern: copy the source onto a list of points.',
    note: INSTANCE_PATTERN_NOTE + ' ' + INSTANCE_PATTERN_INLINE_NOTE,
    fields: {
      ...featureAddFields(),
      subject: optStr('body | feature; defaults to body.'),
      source_body: optStr('Part subject: the part (stored as `source_body`) to copy, e.g. body_ex2.'),
      operation: optStr('Part subject: add | cut | new; defaults to add. cut is only supported by an instance pattern and requires target_body.'),
      source_features: optArr('Feature subject: the features to repeat, e.g. ["@ex1", "@ex2"]; each is an extrude, revolve, sweep or wrap with operation add or cut, or a hole (a hole is always a cut).'),
      source_feature: optStr('Feature subject: the legacy single-source form of source_features, e.g. @ex1. Still accepted; a list or the singular key, not both.'),
      target_body: optStr('The part the pattern lands in (stored as `target_body`): a Part subject with Add fuses the source and every copy into it and consumes the source (empty fuses into the source); with Cut it is required and names the target part the copies are subtracted from (it may be the source itself), while a Feature subject applies every source to it instead of the part each source shaped.'),
      sketch: optStr('Deprecated one release: the retired sketch-only form, e.g. @sk1. Rewritten into the leading `targets` entry; send `targets` instead.'),
      targets: optArr('The points, e.g. ["@sk1", "@builtin_origin", "@sk2/p1/xy", "?@body_ex1@u|...:vertex"]. A body point query, a sketch vertex, a whole sketch row (all its non-construction points) or `@builtin_origin`; a face, edge, plane or body with no point site is refused. ' + LIST_PICK_SELECTOR_NOTE),
      reference: optStr('The point the copies are measured from: a body point site, a sketch vertex or `@builtin_origin`; a whole sketch row is refused with `pick one of its points`. Default origin `[0, 0, 0]` when absent; `@builtin_origin` is a valid pick for it (there is no centroid default).'),
      orientation: optStr('normal | fixed; defaults to normal (turn each copy onto its target\'s normal).'),
      reverse_normal: optBool('Flip every target normal, not the source normal.'),
      delete_original: optBool('Body subject with operation new only; default false. True removes the source part after the copies are built, leaving only the copies; Add and Cut ignore it.'),
      skip: optAny(
        'Instances to leave out: a list of positive integer positions in the target list. The editor text ' +
        'form ("1, 2, 6") is accepted too. Instance 0 is the original and cannot be skipped, and an ' +
        'instance pattern has no grid, so an "i:j" cell is refused.',
      ),
    },
  },
  set_instance_pattern_field: {
    summary: 'Set one instance pattern field, e.g. targets, reference or orientation.',
    note: INSTANCE_PATTERN_NOTE + ' ' + selectorSetterNote('set_instance_pattern_field'),
    fields: {
      featureId: str(),
      field: fieldOf('instance pattern', 'set_instance_pattern_field'),
      value: setterValue('instance_pattern'),
    },
  },
  add_instance_pattern_target: {
    summary: 'Add a target pick to an instance pattern.',
    note: INSTANCE_TARGET_NOTE,
    fields: { featureId: str(), targetQuery: queryOrSelector('A target ref, or `{selector}` naming one target. ' + INSTANCE_TARGET_NOTE + ' ' + SINGLE_PICK_SELECTOR_NOTE) },
  },
  remove_instance_pattern_target: {
    summary: 'Remove an instance pattern target by index.',
    fields: { featureId: str(), index: num() },
  },
  add_derive_part: {
    summary: 'Add a derive part: copy another workspace part\'s live solids once into this part at its origin.',
    note: DERIVE_NOTE,
    fields: {
      ...featureAddFields(),
      source: str('The source part document id, a live workspace reference (stored as derive_part.source).'),
    },
  },
  set_derive_source: {
    summary: 'Relink a derive part to another source part document.',
    note: DERIVE_SOURCE_NOTE,
    fields: {
      featureId: str(),
      source: str('The new source part document id, a live workspace reference (stored as derive_part.source).'),
    },
  },
  add_pattern: {
    summary: 'Add a pattern of a part or one earlier feature. Deprecated: use add_linear_pattern or add_circular_pattern.',
    note: PATTERN_ALIAS_NOTE,
    deprecated: PATTERN_ALIAS_NOTE,
    fields: {
      ...featureAddFields(),
      subject: optStr('body | feature; defaults to body.'),
      source_body: optStr('Part subject: the part (stored as `source_body`) to copy, e.g. body_ex2.'),
      operation: optStr('Part subject: add | new; defaults to add.'),
      source_features: optArr('Feature subject: the features to repeat, e.g. ["@ex1", "@ex2"]; each is an extrude, revolve, sweep or wrap with operation add or cut, or a hole (a hole is always a cut).'),
      source_feature: optStr('Feature subject: the legacy single-source form of source_features, e.g. @ex1. Still accepted; a list or the singular key, not both.'),
      target_body: optStr('The part the pattern lands in (stored as `target_body`): a Part subject with Add fuses the source and every copy into it and consumes the source (empty fuses into the source), while a Feature subject applies every source to it instead of the part each source shaped.'),
      mode: optStr('linear | rectangular | circular; defaults to linear. Translated to second_direction or the circular kind.'),
      count: optScalar(),
      centered: optBool('Linear and circular: also generate the reverse side, so count 2 is three instances.'),
      centered_x: optBool('Rectangular: center the column axis.'),
      centered_y: optBool('Rectangular: center the row axis.'),
      skip: optAny(
        'Instances to leave out: a list of signed integer indices, or "i:j" cells for the rectangular grid ' +
        '(column:row; a bare integer means i:0). The editor text form ("1, 2, 6, 7") is accepted too. ' +
        'Instance 0 is the original and cannot be skipped; negatives need centered.',
      ),
      pitch: optScalar(),
      direction: optPoint(),
      direction_query: optStr('A straight edge or planar face; overrides direction.'),
      invert: optBool(),
      count_x: optScalar(),
      count_y: optScalar(),
      pitch_x: optScalar(),
      pitch_y: optScalar(),
      direction_x: optPoint(),
      direction_x_query: optStr(),
      invert_x: optBool(),
      direction_y: optPoint(),
      direction_y_query: optStr(),
      invert_y: optBool(),
      step_angle: optNullableScalar(),
      axis: optStr('An edge, sketch entity or face ref; overrides the stored origin/direction pair.'),
      axis_origin: optPoint(),
      axis_direction: optPoint(),
      invert_axis: optBool(),
    },
  },
  add_pattern_source: {
    summary: 'Add a source feature to a feature pattern (toggles an already-listed source out).',
    note: PATTERN_SOURCE_NOTE,
    fields: { featureId: str(), sourceFeature: str('A feature ref, e.g. @ex1: an extrude, revolve, sweep or wrap with operation add or cut, or a hole (always a cut).') },
  },
  remove_pattern_source: {
    summary: 'Remove a pattern source by index.',
    fields: { featureId: str(), index: num() },
  },
  add_delete_body: {
    summary: 'Add a delete-part feature, optionally naming parts.',
    fields: { ...featureAddFields(), bodies: optArr('Part refs to delete (stored as `bodies`); a feature ref means every part that feature made.') },
  },
  add_delete_body_ref: {
    summary: 'Add a part to delete.',
    fields: { featureId: str(), bodyQuery: partQuery() },
  },
  remove_delete_body_ref: {
    summary: 'Remove a delete-part pick by index.',
    fields: { featureId: str(), index: num() },
  },
  add_hole: {
    summary: 'Add a hole feature, optionally configured in the same call.',
    note: HOLE_FIELD_NOTE,
    fields: holeAddFields(),
  },
  set_hole_field: {
    summary: 'Set one hole field, e.g. diameter or depth.',
    note: HOLE_FIELD_NOTE,
    fields: { featureId: str(), field: fieldOf('hole', 'set_hole_field'), value: setterValue('hole') },
  },
  add_hole_location: {
    summary: 'Add one location ref to a hole (toggles an already-listed ref out).',
    note: 'Adds a sketch point, a sketch vertex, a whole sketch or a `?` area ref to the hole locations list; ' +
      'the ref grammar is the same as `add_hole.sketch`, and a ref already listed is toggled out. All locations ' +
      'must lie on one sketch.',
    fields: {
      featureId: str(),
      locationQuery: query('The location ref: `@<sketchId>`, `entity:<sketchId>:<entityId>`, ' +
        '`vertex:<sketchId>:<entityId>:<vertexKey>` (line end, arc end or centre, circle or ellipse centre, ' +
        'spline end, point xy; construction vertices are allowed), or a `?` area pick.'),
    },
  },
  remove_hole_location: {
    summary: 'Remove a hole location by index.',
    fields: { featureId: str(), index: num() },
  },
  add_surface_mark: {
    summary: 'Add a surface mark feature, declaring a cosmetic mark on picked cylinder faces.',
    note: 'The mark never changes geometry: the body, its volume and its mesh stay. Each face reports its ' +
      'centre, axis, wall radius, extent, whether it is a shaft or a bore, and its construction UUIDs. ' +
      'The mark is tagged: {"type":"thread","nominal":M,"pitch":P,"name"?:text} or ' +
      '{"type":"knurl","pattern":"straight"|"diagonal_left"|"diagonal_right"|"diamond","pitch":P,"name"?:text}. ' +
      'A thread accepts any positive nominal and pitch with pitch smaller than nominal, in millimetres; ' +
      'a diameter outside the tap drill to nominal range warns without changing the geometry. A knurl takes ' +
      'the face as its finished diameter, with a positive pitch and no fit warning. ' +
      'The optional `faces` entries also take `{selector}` the drive resolves. ' + SELECTOR_SHAPE_NOTE,
    fields: surfaceMarkAddFields(),
  },
  set_surface_mark_field: {
    summary: 'Set one surface mark field, e.g. length or mark.',
    note: 'A null value clears an optional field. ' + selectorSetterNote('set_surface_mark_field'),
    fields: { featureId: str(), field: fieldOf('surface mark', 'set_surface_mark_field'), value: setterValue('surface_mark') },
  },
  add_surface_mark_face: {
    summary: 'Add one face to a surface mark (toggles an already-listed face out).',
    fields: { featureId: str(), faceQuery: faceQuery() },
  },
  remove_surface_mark_face: {
    summary: 'Remove a surface mark face pick by index.',
    fields: { featureId: str(), index: num() },
  },
  add_transform: {
    summary: 'Add a transform feature, optionally with its parts, operation, translation kind, rotation and scale in the same call.',
    note: TRANSFORM_NOTE,
    fields: {
      ...featureAddFields(),
      bodies: optArr('Part refs to move (stored as `bodies`, the same array the document stores as transform.bodies). May be empty and edited with add_transform_body later.'),
      operation: optStr('new | replace; absent means new.'),
      kind: optStr('manual | target | direction_distance | directive_length; absent means manual, or target when a saved document has both translation_from and translation_to (the legacy point pair).'),
      translation: optPoint('Manual mode X/Y/Z translation vector in document units.'),
      translation_from: optQueryOrSelector('Target mode reference point: a body point site, a sketch vertex or @builtin_origin; absent is the origin. With no kind and both point refs present it keeps the legacy point-pair path. ' + SINGLE_PICK_SELECTOR_NOTE),
      translation_to: optQueryOrSelector('Target mode target point: a body point site, a sketch vertex or @builtin_origin; absent is the origin. With no kind and both point refs present it keeps the legacy point-pair path. ' + SINGLE_PICK_SELECTOR_NOTE),
      direction_query: optQueryOrSelector('Direction pick for direction_distance and directive_length: a straight edge, sketch line, cylinder or cone face, circular or sketch circle axis, planar face normal, or a plane (its normal through its origin). ' + PLANE_AS_AXIS_NOTE + ' ' + SINGLE_PICK_SELECTOR_NOTE),
      distance: optScalar('Length along the direction in direction_distance mode, a non-negative number or expression.'),
      invert: optBool('Flip the picked direction sense in direction_distance and directive_length modes.'),
      rotation_angle: optScalar('Degrees; a number or an expression string.'),
      rotation_euler: optPoint(
        'Extrinsic XYZ degrees as three numbers, e.g. [10, 20, 300]: rotate about world X first, then world Y, then world Z. ' +
        'Numbers only, no expressions. Pivots about rotation_axis_origin, or the world origin. ' +
        'Refused together with rotation_axis, rotation_angle or rotation_axis_direction.',
      ),
      rotation_axis_origin: optPoint(),
      rotation_axis_direction: optPoint(),
      rotation_axis: optQueryOrSelector('A feature-level ref such as @<sketchId>/<entityId>, or a `select` query naming a body edge or face (a straight or circular edge, a cylinder face on its own axis, or a plane; a flat face is refused because it gives a direction, not an axis); overrides the origin/direction pair. ' + PLANE_AS_AXIS_NOTE + ' ' + SINGLE_PICK_SELECTOR_NOTE),
      scale: optScalar('A uniform scale, number or expression.'),
      scale_center: optPoint(),
      scale_center_from: optQueryOrSelector('A point ref for the scale centre. ' + SINGLE_PICK_SELECTOR_NOTE),
    },
  },
  set_transform_field: {
    summary: 'Set one transform field.',
    note: TRANSFORM_NOTE + ' ' + selectorSetterNote('set_transform_field'),
    fields: { featureId: str(), field: fieldOf('transform', 'set_transform_field'), value: setterValue('transform') },
  },
  add_transform_body: {
    summary: 'Add a part to a transform.',
    fields: { featureId: str(), bodyQuery: partQuery() },
  },
  remove_transform_body: {
    summary: 'Remove a transform part by index.',
    fields: { featureId: str(), index: num() },
  },
  rename_part: {
    summary: 'Rename a part (the `bodyId` field names the stored part).',
    fields: { bodyId: str(), name: str() },
  },
  set_part_color: {
    summary: 'Set a part colour.',
    fields: { bodyId: str(), color: str('A CSS colour string.') },
  },
  set_part_transparency: {
    summary: 'Set a part transparency.',
    fields: { bodyId: str(), transparency: num() },
  },
  set_part_metalness: {
    summary: 'Set a part metalness.',
    fields: { bodyId: str(), metalness: num() },
  },
  set_part_roughness: {
    summary: 'Set a part roughness.',
    fields: { bodyId: str(), roughness: num() },
  },
  set_part_transmission: {
    summary: 'Set a part transmission.',
    fields: { bodyId: str(), transmission: num() },
  },
  set_part_finish: {
    summary: 'Set a part surface finish; null means smooth.',
    fields: {
      bodyId: str(),
      finish: nullableObj('The surface finish, or null for smooth: { kind: "textured" } or { kind: "fdm", up: "x" | "y" | "z" }.'),
    },
  },
  add_mirror: {
    summary: 'Add a mirror feature, optionally with its subject, picks, plane and merge flags.',
    note: MIRROR_INLINE_NOTE,
    fields: {
      ...featureAddFields(),
      subject: optStr('body | feature; absent means body.'),
      body: optStr('The part (stored as `body`) to mirror, e.g. body_ex2; used when `subject` is `body`.'),
      source_features: optArr(
        'Feature refs to mirror (feature subject), e.g. ["@ex1", "@ex2"]: an extrude, revolve, sweep or wrap with ' +
        'operation add or cut, or a hole (always a cut). Applied in feature-log order.',
      ),
      target_body: optStr('The part a mirrored feature copy lands in (stored as `target_body`), when a source shaped more than one.'),
      plane: optQueryOrSelector('The mirror plane: @builtin_plane_*, a bare name, @<planeId>, or a face query. ' + SINGLE_PICK_SELECTOR_NOTE),
      keep_original: optBool('Part subject only; defaults to true, and false replaces the source in place. A feature mirror refuses it.'),
      merge: optBool('Part subject only; defaults to true, and false makes the copy its own part. A feature mirror refuses it.'),
    },
  },
  set_mirror_field: {
    summary: 'Set one mirror field.',
    note: MIRROR_NOTE + ' ' + selectorSetterNote('set_mirror_field'),
    fields: { featureId: str(), field: fieldOf('mirror', 'set_mirror_field'), value: setterValue('mirror') },
  },
  add_mirror_source: {
    summary: 'Add a source feature to a feature-subject mirror (toggles an already-listed source out).',
    note: MIRROR_NOTE,
    fields: {
      featureId: str(),
      sourceFeature: str('A feature ref, e.g. @ex1: an extrude, revolve, sweep or wrap with operation add or cut, or a hole (always a cut).'),
    },
  },
  remove_mirror_source: {
    summary: 'Remove a mirror source by index.',
    fields: { featureId: str(), index: num() },
  },
  add_split: {
    summary: 'Add a split feature, optionally with its parts, plane and kept side (defaults to both).',
    note: SPLIT_NOTE + ' Omitting `keep` defaults to `both`.',
    fields: {
      ...featureAddFields(),
      bodies: optArr('Part refs to cut (stored as `bodies`); a feature ref (@<featureId>) means every part that feature made.'),
      plane: optQueryOrSelector('The cutting plane: @builtin_plane_*, Front/Top/Right, @<planeFeatureId>, or a ?...:flatface pick. ' + SINGLE_PICK_SELECTOR_NOTE),
      keep: optStr('above | below | both; defaults to both when absent.'),
    },
  },
  set_split_field: {
    summary: 'Set one split field, e.g. plane or keep.',
    note: SPLIT_NOTE + ' ' + selectorSetterNote('set_split_field'),
    fields: { featureId: str(), field: fieldOf('split', 'set_split_field'), value: setterValue('split') },
  },
  add_split_body: {
    summary: 'Add a part to a split.',
    fields: { featureId: str(), bodyQuery: partQuery() },
  },
  remove_split_body: {
    summary: 'Remove a split part by index.',
    fields: { featureId: str(), index: num() },
  },
  add_sheet_edge_flange: {
    summary: 'Add an edge flange to a tracked sheet: outline edges or sketch lines on them, length, offsets, angle and direction.',
    note: 'The picked edges must be straight outline edges of a panel on either skin, or straight sketch lines lying on one of them. '
      + 'A sketch line gives a flange exactly its span at its place, keyed by the sketch entity so moving the line keeps its names; '
      + 'an arc, spline or off-edge line is refused by name. A bend line, a thickness edge or a hole edge is '
      + 'refused with the nearest outline edge offered in `hint.queries`. Length is measured from the chosen reference: outer or inner '
      + 'uses the virtual sharp up to 90 degrees; above 90 degrees it measures to the outer or inner skin tangent, and `tangent` always '
      + 'measures from the tangent. Angle is the deflection between the panel normals (90 is a right-angle bend); direction is relative '
      + 'to the fixed A skin, where up makes A the bend inner surface. radius defaults to Convert\'s default bend radius; every bend uses '
      + 'Convert\'s K-factor (`sheet_metal_start.k_factor`), never a per-bend override. '
      + 'start_offset and end_offset trim the flange along each picked edge from its start and end along the panel outline walked counter-clockwise seen from the A skin (for a sketch line, from the line\'s own ends); both default to 0 and must leave some length, while a sum at or past the edge is refused by name. The panel keeps its outline and the bend grows beyond the picked edge, so '
      + 'two adjacent flanges leave the corner open. '
      + 'Edges accept a selector, e.g. {selector:{kind:"edge",where:{and:[{sheet:{role:"outline_a",panel:"fixed"}},{extreme:{axis:"x",side:"max"}}]}}}.',
    fields: {
      ...featureAddFields(),
      edges: optArr('Outline edge queries (or {selector} edge aids) of the tracked sheet body, or straight sketch lines lying on an outline edge.'),
      length: optScalar('Flange length measured from the length_ref; defaults to 10.'),
      length_ref: optStr('outer | inner | tangent; absent means outer.'),
      angle: optScalar('Deflection angle in degrees, between 0 and 180; absent means 90.'),
      direction: optStr('up | down relative to the A skin; absent means up.'),
      radius: optScalar('Bend radius; absent uses Convert\'s default radius.'),
      start_offset: optScalar('Length trimmed from each picked edge\'s start (the end reached first walking counter-clockwise along the panel A outline); absent means 0.'),
      end_offset: optScalar('Length trimmed from each picked edge\'s end (the other end); absent means 0.'),
    },
  },
  set_sheet_edge_flange_field: {
    summary: 'Set one edge-flange field, e.g. length, angle or direction.',
    note: 'A null value clears an optional field. K-factor is not an edge flange field; set it on Convert. ' + selectorSetterNote('set_sheet_edge_flange_field'),
    fields: { featureId: str(), field: fieldOf('sheet edge flange', 'set_sheet_edge_flange_field'), value: setterValue('sheet_edge_flange') },
  },
  add_sheet_edge_flange_edge: {
    summary: 'Add an outline edge or sketch line to an edge flange (toggles an already-listed edge out).',
    fields: { featureId: str(), edgeQuery: queryOrSelector('The edge query, sketch line ref, or {selector} aid. ' + SINGLE_PICK_SELECTOR_NOTE) },
  },
  remove_sheet_edge_flange_edge: {
    summary: 'Remove an edge-flange edge by index.',
    fields: { featureId: str(), index: num() },
  },
  add_sheet_bend: {
    summary: 'Bend a tracked sheet panel along a straight sketch line crossing it.',
    note: 'The line is a straight sketch line lying in a panel\'s A or B skin plane; it is clipped to the panel outline and must cross the panel from edge to edge. '
      + 'An arc or spline is refused by name. Angle is the deflection between the panel normals (90 is a right-angle bend), direction is relative to the A skin where up makes A the bend inner surface, '
      + 'and radius defaults to Convert\'s default bend radius. Fixed side left or right is seen from the A skin along the line as drawn; the fixed side stays put and the other side rotates. '
      + 'Line position start, middle or end places the bend zone from the line toward the moving side, straddling it, or from the fixed side to the line. '
      + 'The flat pattern is preserved; a bend zone crossing a hole, form, rip or existing bend is refused. '
      + 'Line accepts a sketch line query such as @sk1/line1 or a {selector} aid. ' + SINGLE_PICK_SELECTOR_NOTE,
    fields: {
      ...featureAddFields(),
      line: optQueryOrSelector('The straight sketch line to bend along, e.g. @sk1/line1, or a {selector} aid.'),
      angle: optScalar('Deflection angle in degrees, between 0 and 180; absent means 90.'),
      direction: optStr('up | down relative to the A skin; absent means up.'),
      radius: optScalar('Bend radius; absent uses Convert\'s default radius.'),
      fixed_side: optStr('left | right; which side of the line stays put, seen from the A skin; absent means left.'),
      line_position: optStr('start | middle | end; where the bend zone sits relative to the line; absent means middle.'),
    },
  },
  set_sheet_bend_field: {
    summary: 'Set one sheet-bend field, e.g. angle, direction, radius, fixed_side or line_position.',
    note: 'A null value clears an optional field. ' + selectorSetterNote('set_sheet_bend_field'),
    fields: { featureId: str(), field: fieldOf('sheet bend', 'set_sheet_bend_field'), value: setterValue('sheet_bend') },
  },
  add_sheet_metal_start: {
    summary: 'Convert a body to sheet metal from a fixed face.',
    note: 'The fixed face names the body too; it needs a stable construction UUID, and a topo-only pick is refused '
      + 'with "this face has no stable name; pick another". Thickness and the default bend radius are deduced from '
      + 'the solid when left out; an entered thickness that disagrees with the solid is refused. K defaults to 0.5 and is the one K for every bend. '
      + 'After Convert the body is tracked: a cut, hole, fillet, chamfer, feature pattern, feature mirror or rigid '
      + 'replace transform is checked by the same recognizer, while an add, a body pattern, a body mirror, a split, '
      + 'a shell, a boolean that uses the sheet as a tool, a union or an intersect is refused with "end the sheet '
      + 'first". A closed bend loop refuses `closed_loop` and carries its suggested rip targets as queries in '
      + '`hint.queries`; paste them into `rips.targets` and Convert cuts the gaps and corner reliefs before it '
      + 'recognizes. The gap must be greater than the sheet tolerance and narrower than the flange it runs down.',
    fields: {
      ...featureAddFields(),
      fixed_face: optQueryOrSelector(
        'The face that stays fixed: a named flat face query. ' + SINGLE_PICK_SELECTOR_NOTE,
      ),
      thickness: optScalar('Stored sheet thickness; deduced from the solid when absent.'),
      k_factor: optScalar('K-factor, 0..1 of the thickness; defaults to 0.5.'),
      default_radius: optScalar('Default bend radius; deduced from the solid when absent.'),
      rips: shapedObj(
        (featureParamsSchema('sheet_metal_start')?.properties as Record<string, JsonSchema>).rips,
        'The rip targets (bend-face queries, e.g. the ones a closed-loop refusal hints), the gap and the corner relief. '
        + 'An edge query along a bend is refused until edge rips land.',
      ),
    },
  },
  set_sheet_metal_start_field: {
    summary: 'Set one Convert field, e.g. thickness or k_factor.',
    note: 'A null value clears an optional field. `fixed_face` is required: an empty value is the waiting-for-a-pick '
      + 'state and is refused by the leaf. ' + selectorSetterNote('set_sheet_metal_start_field'),
    fields: { featureId: str(), field: fieldOf('sheet metal start', 'set_sheet_metal_start_field'), value: setterValue('sheet_metal_start') },
  },
  set_sheet_view: {
    summary: 'Set the Convert view (folded or flat).',
    note: 'A document field the kernel never reads: the flat view asks the worker for a lazy flat body, so the stored '
      + 'value has no effect on the build and asking for one finds a clean prefix.',
    fields: { featureId: str(), view: str('folded | flat') },
  },
  add_sheet_metal_end: {
    summary: 'End a tracked sheet and keep its bent or flat B-rep as an ordinary part.',
    note: '`start` names the Convert row; leave it empty when exactly one sheet is tracked. `result` picks '
      + 'the B-rep the part continues with: `bent` (the default) keeps the folded body, `flat` installs the '
      + 'flat body (the same solid the flat view shows). Either way the body loses its sheet state: no flat '
      + 'view, bend table, DXF flat, assembly or drawing flatten. A later Convert starts a fresh sheet. A '
      + 'second End for one start, or an End before its start, is refused because no tracked body is left.',
    fields: {
      ...featureAddFields(),
      start: optStr('The Convert feature id this End closes; the only tracked sheet when omitted.'),
      result: optScalar('"bent" keeps the folded B-rep (default); "flat" installs the flat B-rep.'),
    },
  },
  set_sheet_metal_end_field: {
    summary: 'Set one End field, e.g. result.',
    note: 'A null value clears an optional field. ' + selectorSetterNote('set_sheet_metal_end_field'),
    fields: { featureId: str(), field: fieldOf('sheet metal end', 'set_sheet_metal_end_field'), value: setterValue('sheet_metal_end') },
  },
  add_variable: {
    summary: 'Add a variable feature, optionally with its expression in the same call.',
    note:
      'A variable must precede every feature that names it: an expression naming a variable defined later is refused with ' +
      '"<field>: name \'<name>\' is defined after this feature (at index N); move it up with reorder_features". ' +
      'N is the index among the solved (non-builtin) features. `insertAt` and reorder_features.toIndex count the seeded ' +
      'plane rows, so the first user slot is usually 4; a smaller N clamps there. ' + VARIABLE_INLINE_NOTE + ' ' +
      VARIABLE_NAME_NOTE,
    fields: {
      ...featureAddFields(),
      expression: optScalar('A number or an expression naming variables defined earlier (stored as `variable.expression`); defaults to 0.'),
      value: optNum('The cached numeric result; the solver overwrites it on the next solve.'),
      unit: optStr('An optional display hint such as "mm" or "deg".'),
      insertAt: insertAt(),
    },
  },
  set_variable_field: {
    summary: 'Set one variable field, e.g. expression.',
    note: VARIABLE_NAME_NOTE,
    fields: { featureId: str(), field: fieldOf('variable', 'set_variable_field'), value: setterValue('variable') },
  },
  add_helix: {
    summary: 'Add a helix feature, optionally from a picked reference and with its fields in the same call.',
    note: 'A helix is a reference curve, not a part. The run or measure reply reports the resolved ' +
      'placement under `curves.<id>` as {origin, axis, start, end, radius, pitch, turns, height, hand}, ' +
      'where `axis` is the climb direction (the reference axis, negated by `direction: reverse`). ' +
      '`@<id>/start` and `@<id>/end` stay valid point refs, e.g. the origin of a sweep profile plane. ' +
      'A bare `$<helixId>` is a valid `pathQuery` on a sweep (a thread), see `add_sweep`. ' + HELIX_INLINE_NOTE,
    fields: {
      ...featureAddFields(),
      reference: optQueryOrSelector(
        'A picked reference the helix rides on: a cylindrical face, a circular or straight edge, a ' +
        'sketch circle or line, or a plane (see docs/document.md, helix). ' + PLANE_AS_AXIS_NOTE +
        ' A plane has no radius, so set `radius_mode: entered`. ' + SINGLE_PICK_SELECTOR_NOTE,
      ),
      radius_mode: optStr('derived (the reference radius) or entered (read `radius`); defaults to derived.'),
      mode: optStr('pitch_turns | pitch_height | turns_height | angle_turns | angle_height; defaults to pitch_turns.'),
      hand: optStr('right | left; defaults to right.'),
      direction: optStr('normal | reverse: which end of the reference the climb starts at; defaults to normal.'),
      height_from_reference: optBool(
        'Span the cylinder face\'s axial extent instead of the authored height, in a mode that reads height.',
      ),
      radius: optScalar('The radius when radius_mode is entered.'),
      pitch: optScalar('Axial travel per turn.'),
      turns: optScalar('How many turns the helix makes.'),
      height: optScalar('Axial length of the helix, in a mode that reads height.'),
      helix_angle: optScalar('The climb angle in degrees, between 0 and 90, in a mode that reads it.'),
      offset: optScalar('Shift the start along the climb axis from the reference\'s low end.'),
      start_angle: optScalar('The radial angle of the start point in degrees; 0 is the reference frame\'s x axis.'),
      auto_hidden: optBool('The sketch-class one-shot hide stamp, set when the user showed a consumed helix.'),
    },
  },
  set_helix_field: {
    summary: 'Set one helix field.',
    note: selectorSetterNote('set_helix_field'),
    fields: { featureId: str(), field: fieldOf('helix', 'set_helix_field'), value: setterValue('helix') },
  },
  reorder_features: {
    summary: 'Move a feature to an absolute index in the log, or directly before or after another feature.',
    note: 'Give exactly one of `toIndex`, `before` or `after`. `before: <featureId>` lands the feature directly above ' +
      'that feature and `after` directly below it, with no rows to count; `toIndex` counts the seeded plane rows, so ' +
      'the first user feature usually sits at index 4. A sketch that names a plane defined after it is fixed with ' +
      '`{featureId: <planeId>, before: <sketchId>}`. A move that would put a sketch before a sketch it projects from ' +
      'is refused with the blocking pair (a sketch can only project earlier sketches); move the pair the other way.',
    fields: {
      featureId: str(),
      toIndex: optNum(),
      before: optStr('A feature id; the moved feature lands directly above it.'),
      after: optStr('A feature id; the moved feature lands directly below it.'),
    },
  },
  set_body_visibility: {
    summary: 'Show or hide a part.',
    fields: { bodyId: str(), visible: bool() },
  },
  reorder_pick_field: {
    summary: 'Reorder one pick field of a feature.',
    fields: { featureId: str(), field: str(), fromIndex: num(), toIndex: num() },
  },
  clear_pick_field: {
    summary: 'Empty one pick field of a feature in a single undo step.',
    note: 'The Clear all action of a multi-value field. The field arms itself afterwards, so the next pick lands straight away.',
    fields: { featureId: str(), field: str() },
  },
  set_feature_suppression: {
    summary: 'Suppress or unsuppress a feature.',
    fields: { featureId: str(), suppressed: bool() },
  },
  set_rollback: {
    summary: 'Park or clear the rollback bar (undo-entry plumbing).',
    hidden: true,
    fields: { position: { type: 'number', required: true, nullable: true } },
  },
  set_length_unit: {
    summary: 'Set the unit the document\'s stored numbers are written in.',
    note: 'Reinterprets the stored numbers; it does not convert them. The STEP/STL export scales an inch document into millimetres. mm is the default and is stored as the absence of the field.',
    fields: { unit: str('"mm" or "inch".') },
  },
  set_view_option: {
    summary: 'Set one viewer option stored in the document.',
    note: 'Only keys that differ from the defaults are stored; a value equal to its default removes the key, and an empty block removes the `view` field. The defaults are shading on, edges on, brightness 1, no analysis material. `orbit_around_cursor` is a browser preference and is refused here. The reducer clamps brightness and the stripe count, and normalises the cross-field rules: the two drawn layers cannot both be off, zebra and curvature are exclusive, and ambient occlusion needs a plain shaded body.',
    fields: {
      key: str('shading, edges, brightness, zebra, zebra_stripes, curvature, curvature_kind, curvature_range or ambient_occlusion.'),
      value: anyValue('A boolean for a layer or analysis flag; a finite number for brightness or zebra_stripes; "mean" or "gaussian" for curvature_kind; two increasing numbers, or null for the auto range, for curvature_range.'),
    },
  },
  edit_session: {
    summary: 'Undo-only marker naming an edit session.',
    hidden: true,
    fields: { featureId: str(), description: optStr() },
  },
  preview_commit: {
    summary: 'Undo-only label carrier for a preview commit.',
    hidden: true,
    fields: { description: str() },
  },
  remove_dangling_content: {
    summary: 'Remove dangling projected content the solve flagged.',
    hidden: true,
    fields: { features: obj('Per-feature entity and constraint ids to remove, and the elements to merge. No part-document schema definition: this is solve plumbing.') },
  },
} satisfies { [K in Mutation['type']]: MutationInfo }

// A ported family's summary is the Rust variant's doc comment: overlay it from
// the generated schema so the published contract cannot drift from the reducer.
// The field list stays the hand-written one (it carries the query/scalar
// semantics the JSON type cannot express); the drift test pins names and
// requiredness against the same schema.
for (const branch of PART_MUTATION_BRANCHES) {
  const row = (MUTATION_CATALOG as { [K in Mutation['type']]?: MutationInfo })[branch.type as Mutation['type']]
  if (row !== undefined && branch.description !== undefined) row.summary = branch.description
}

export type MutationCatalog = typeof MUTATION_CATALOG

/** A row's common shape; the inferred rows carry their literal field keys. */
export function mutationInfoOf(type: Mutation['type']): MutationInfo {
  const info = Object.hasOwn(MUTATION_CATALOG, type)
    ? (MUTATION_CATALOG as Record<Mutation['type'], MutationInfo>)[type]
    : undefined
  if (info === undefined) throw new Error(`no mutation catalog row for type "${type}"`)
  return info
}

// Hidden means the app produces the mutation and an external script must not.
export const HIDDEN_MUTATION_TYPES: ReadonlySet<Mutation['type']> = new Set(
  (Object.entries(MUTATION_CATALOG) as Array<[Mutation['type'], MutationInfo]>)
    .filter(([, info]) => info.hidden === true)
    .map(([type]) => type),
)

export const MUTATION_FAMILY: Record<Mutation['type'], MutationFamily> = {
  move_vertex: 'sketch',
  move_vertex_with_constraint: 'sketch',
  move_entity: 'sketch',
  move_sketch_group: 'sketch',
  resize_circle: 'sketch',
  add_constraint: 'sketch',
  set_constraint_value: 'sketch',
  set_constraint_pos: 'sketch',
  set_constraint_sign: 'sketch',
  set_constraint_driven: 'sketch',
  set_constraint_name: 'sketch',
  delete: 'sketch',
  freeze_projection: 'sketch',
  add_entity: 'sketch',
  add_entity_with_constraint: 'sketch',
  import_dxf: 'sketch',
  add_text: 'sketch',
  insert_fit_point: 'sketch',
  set_fit_spline_handle: 'sketch',
  add_projected_entity: 'sketch',
  add_rect: 'sketch',
  add_center_rect: 'sketch',
  add_ngon: 'sketch',
  add_three_point_arc: 'sketch',
  apply_offset: 'sketch',
  mirror_entities: 'sketch',
  fillet_corners: 'sketch',
  split_entity: 'sketch',
  trim_entity: 'sketch',
  extend_entity: 'sketch',
  pattern_entities: 'sketch',
  paste_sketch_entities: 'sketch',
  toggle_construction: 'sketch',
  set_feature_plane: 'sketch',
  add_sketch: 'sketch',
  toggle_sketch_plane_visibility: 'sketch',
  delete_feature: 'document',
  set_feature_visibility: 'document',
  add_plane: 'features',
  set_plane_definition_field: 'features',
  toggle_plane_visibility: 'features',
  rename_feature: 'document',
  add_extrude: 'features',
  set_extrude_field: 'features',
  add_extrude_profile: 'features',
  remove_extrude_profile: 'features',
  add_revolve: 'features',
  set_revolve_field: 'features',
  add_wrap: 'features',
  set_wrap_field: 'features',
  add_revolve_profile: 'features',
  remove_revolve_profile: 'features',
  add_sweep: 'features',
  set_sweep_field: 'features',
  add_sweep_profile: 'features',
  remove_sweep_profile: 'features',
  add_sweep_path: 'features',
  remove_sweep_path: 'features',
  add_import_step: 'features',
  add_fillet: 'features',
  add_chamfer: 'features',
  set_fillet_field: 'features',
  set_chamfer_field: 'features',
  add_fillet_edge: 'picks',
  remove_fillet_edge: 'picks',
  add_chamfer_edge: 'picks',
  remove_chamfer_edge: 'picks',
  add_shell: 'features',
  set_shell_field: 'features',
  add_shell_face: 'picks',
  remove_shell_face: 'picks',
  add_move_face: 'features',
  set_move_face_field: 'features',
  add_move_face_ref: 'picks',
  remove_move_face_ref: 'picks',
  add_delete_face: 'features',
  add_delete_face_ref: 'picks',
  remove_delete_face_ref: 'picks',
  add_boolean: 'features',
  set_boolean_field: 'features',
  add_boolean_tool: 'picks',
  remove_boolean_tool: 'picks',
  add_linear_pattern: 'features',
  set_linear_pattern_field: 'features',
  add_circular_pattern: 'features',
  set_circular_pattern_field: 'features',
  add_curve_pattern: 'features',
  set_curve_pattern_field: 'features',
  add_curve_pattern_path: 'picks',
  remove_curve_pattern_path: 'picks',
  add_instance_pattern: 'features',
  set_instance_pattern_field: 'features',
  add_instance_pattern_target: 'picks',
  remove_instance_pattern_target: 'picks',
  add_derive_part: 'features',
  set_derive_source: 'features',
  add_pattern: 'features',
  add_pattern_source: 'picks',
  remove_pattern_source: 'picks',
  add_delete_body: 'features',
  add_delete_body_ref: 'picks',
  remove_delete_body_ref: 'picks',
  add_hole: 'features',
  set_hole_field: 'features',
  add_hole_location: 'features',
  remove_hole_location: 'features',
  add_surface_mark: 'features',
  set_surface_mark_field: 'features',
  add_surface_mark_face: 'picks',
  remove_surface_mark_face: 'picks',
  add_transform: 'features',
  set_transform_field: 'features',
  add_transform_body: 'picks',
  remove_transform_body: 'picks',
  rename_part: 'part style',
  set_part_color: 'part style',
  set_part_transparency: 'part style',
  set_part_metalness: 'part style',
  set_part_roughness: 'part style',
  set_part_transmission: 'part style',
  set_part_finish: 'part style',
  add_mirror: 'features',
  set_mirror_field: 'features',
  add_mirror_source: 'picks',
  remove_mirror_source: 'picks',
  add_split: 'features',
  set_split_field: 'features',
  add_split_body: 'picks',
  remove_split_body: 'picks',
  add_variable: 'features',
  set_variable_field: 'features',
  add_helix: 'features',
  set_helix_field: 'features',
  reorder_features: 'document',
  set_body_visibility: 'part style',
  reorder_pick_field: 'picks',
  clear_pick_field: 'picks',
  set_feature_suppression: 'document',
  set_rollback: 'document',
  set_length_unit: 'document',
  set_view_option: 'document',
  edit_session: 'document',
  preview_commit: 'document',
  remove_dangling_content: 'document',
  add_sheet_metal_start: 'sheet_metal',
  set_sheet_metal_start_field: 'sheet_metal',
  add_sheet_edge_flange: 'sheet_metal',
  set_sheet_edge_flange_field: 'sheet_metal',
  add_sheet_edge_flange_edge: 'sheet_metal',
  remove_sheet_edge_flange_edge: 'sheet_metal',
  add_sheet_bend: 'sheet_metal',
  set_sheet_bend_field: 'sheet_metal',
  set_sheet_view: 'sheet_metal',
  add_sheet_metal_end: 'sheet_metal',
  set_sheet_metal_end_field: 'sheet_metal',
}

export type MutationValidationErrorCode = 'unknown-mutation' | 'invalid-mutation' | 'internal-mutation' | 'unknown-target'

export type MutationValidation =
  | { ok: true; mutation: Mutation }
  | { ok: false; error: { code: MutationValidationErrorCode; message: string } }

export interface MutationValidationOptions {
  // Journal replay reapplies mutations the app itself produced, so internal
  // plumbing (insertAt, drag snapshots, hidden gesture types) is legitimate
  // there. External scripts keep the strict default.
  allowInternal?: boolean
  // The document the step will be applied to. Supplying it lets the value rules
  // also refuse a target that names nothing and a duplicate entity id; without
  // it only the value's shape is checked.
  doc?: PartDoc | null
  // The file ids the run's `files` map carries, so an import_dxf naming a file
  // nobody supplied can be refused before the step runs. Null or absent skips
  // the check and refuses the `file` spelling by name: the browser bridge has
  // no files map to resolve it against.
  fileIds?: ReadonlySet<string> | null
  // The last solve's per-feature results, so a constraint expression can read
  // a driven named dimension from an earlier sketch.
  solveResults?: SolveResultsByFeature
}

function fail(code: MutationValidationErrorCode, message: string): MutationValidation {
  return { ok: false, error: { code, message } }
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Levenshtein, capped at 2 edits by the callers: enough for the typo these
// boundaries exist for (add_fillett, cs_diameter) and far too little to guess at
// noise.
function editDistance(a: string, b: string): number {
  const previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let diagonal = previous[0]
    previous[0] = i
    for (let j = 1; j <= b.length; j++) {
      const above = previous[j]
      previous[j] = Math.min(
        previous[j] + 1,
        previous[j - 1] + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
      diagonal = above
    }
  }
  return previous[b.length]
}

// Capped edit distance over a name vocabulary: the mutation-type hint and the
// field-name hint (Ex019) read the same rule, one for the row, one for the row's
// fields. Internal fields are filtered out by the caller: the boundary would
// refuse what it suggests.
function nearestName(candidates: readonly string[], key: string): string | null {
  let best: string | null = null
  let bestDistance = 3
  for (const candidate of candidates) {
    const distance = editDistance(key, candidate)
    if (distance < bestDistance) {
      best = candidate
      bestDistance = distance
    }
  }
  return best
}

export function nearestMutationType(type: string): string | null {
  return nearestName(Object.keys(MUTATION_CATALOG), type)
}

// `cs_diameter` is one edit from `cb_diameter` (Ex019: the `cb_`/`cs_` prefix
// pair makes it the first guess for a countersink mouth), so the refusal names
// the field the guess meant and one call fixes it. Nothing within the cap is
// invented for a key that is simply not a field.
function fieldHint(fields: Record<string, FieldInfo>, key: string): string {
  const candidates = Object.keys(fields).filter(name => fields[name].internal !== true)
  const suggestion = nearestName(candidates, key)
  return suggestion === null ? '' : `; did you mean "${suggestion}"?`
}

function matchesType(type: FieldType, value: unknown): boolean {
  switch (type) {
    case 'string':
    case 'query':
      return typeof value === 'string'
    case 'queryOrSelector':
      return typeof value === 'string'
        || (isRecord(value) && Object.keys(value).length === 1 && isRecord(value.selector))
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'point':
    case 'array':
      return Array.isArray(value)
    case 'object':
      return isRecord(value)
    case 'scalar':
      return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
    case 'any':
      return true
  }
}

function typeName(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/**
 * The target-list sketch mutations that take no `featureId`. A caller that
 * sends one is taught the shape the row holds rather than only that the key is
 * unknown: the document and journals already carry this shape, so this is
 * guidance, not an alias.
 */
const TARGET_LIST_SHAPE: Partial<Record<Mutation['type'], string>> = {
  toggle_construction: 'targets: ["entity:<sketchId>:<entityId>"]',
  delete: 'targets: ["entity:<sketchId>:<entityId>", '
    + '"vertex:<sketchId>:<entityId>:<vertexKey>" or "constraint:<sketchId>:<constraintId>"]',
}

const EDGE_FLANGE_K_HINT = 'K-factor is set on Convert (sheet_metal_start), not on an edge flange'

/**
 * Refuse an untyped mutation at the drive boundary. A non-object, a missing
 * type, an unknown type, a hidden type and a wrong or missing field all come
 * back as a named Result, so the script runner records one failing step
 * instead of applying nothing.
 */
export function validateMutation(raw: unknown, options: MutationValidationOptions = {}): MutationValidation {
  if (!isRecord(raw)) return fail('invalid-mutation', 'a mutation must be an object')
  const type = raw.type
  if (typeof type !== 'string' || type.length === 0) {
    return fail('invalid-mutation', 'a mutation needs a non-empty string "type"')
  }
  const catalog = MUTATION_CATALOG as Record<string, MutationInfo | undefined>
  const info = Object.hasOwn(catalog, type) ? catalog[type] : undefined
  if (!info) {
    const suggestion = nearestMutationType(type)
    const hint = suggestion === null ? '' : `; did you mean "${suggestion}"?`
    return fail('unknown-mutation', `unknown mutation type "${type}"${hint}`)
  }
  if (info.hidden === true && options.allowInternal !== true) {
    return fail('internal-mutation', `mutation type "${type}" is internal and cannot be sent by a script`)
  }
  if (type === 'set_sheet_edge_flange_field' && raw.field === 'k') {
    return fail('invalid-mutation', `mutation type "${type}" has no field "k"; ${EDGE_FLANGE_K_HINT}`)
  }
  // A key the row does not declare is refused even on the replay path: only
  // fields a mutation actually carries may ride on it, so insertAt cannot be
  // smuggled onto a visible non-add row to move the rollback bar. The refusal
  // names the near miss (Ex019): a spelling the boundary does not take is a
  // hint, never a silent alias, so the document keeps one spelling per meaning.
  for (const key of Object.keys(raw)) {
    if (key === 'type') continue
    if (!Object.hasOwn(info.fields, key)) {
      if (key === 'k' && type === 'add_sheet_edge_flange') {
        return fail('invalid-mutation', `mutation type "${type}" has no field "k"; ${EDGE_FLANGE_K_HINT}`)
      }
      if (key === 'featureId') {
        const shape = TARGET_LIST_SHAPE[type as Mutation['type']]
        if (shape !== undefined) {
          const unexpected = Object.keys(raw).filter(k => k !== 'type' && !Object.hasOwn(info.fields, k))
          return fail('invalid-mutation', `${type} takes only targets; remove ${unexpected.join(', ')} (e.g. ${shape})`)
        }
      }
      return fail('invalid-mutation', `mutation type "${type}" has no field "${key}"${fieldHint(info.fields, key)}`)
    }
  }
  for (const [name, fieldInfo] of Object.entries(info.fields)) {
    const value = raw[name]
    if (value === undefined) {
      if (fieldInfo.required) {
        return fail('invalid-mutation', `mutation type "${type}" is missing required field "${name}"`)
      }
      continue
    }
    // Internal plumbing is refused by field, not only by mutation type: a
    // script must not smuggle insertAt or a drag snapshot into a visible row.
    if (fieldInfo.internal === true && options.allowInternal !== true) {
      return fail(
        'internal-mutation',
        `mutation type "${type}" field "${name}" is internal and cannot be sent by a script`,
      )
    }
    // Null is accepted only where the union says `| null`; an optional field
    // is not implicitly nullable and `any` does not swallow null either.
    if (value === null) {
      if (fieldInfo.nullable === true) continue
      return fail('invalid-mutation', `mutation type "${type}" field "${name}" must be ${fieldInfo.type}, got null`)
    }
    if (!matchesType(fieldInfo.type, value)) {
      return fail(
        'invalid-mutation',
        `mutation type "${type}" field "${name}" must be ${fieldInfo.type}, got ${typeName(value)}`,
      )
    }
  }
  // A setter names one field of its kind's schema sub-definition. Refuse an
  // unknown name here, where a script first meets the boundary, rather than
  // letting the applier store a key the published schema then rejects. The
  // check is skipped on the replay path: replay reapplies mutations the app
  // itself produced, so an app-issued setter outside the schema (none today)
  // must still record and replay rather than fail only on the way back in.
  if (options.allowInternal !== true) {
    const setterFields = setterFieldNames(type as Mutation['type'])
    if (setterFields !== null && typeof raw.field === 'string' && !setterFields.includes(raw.field)) {
      // The row note carries guidance a field list cannot, so a wrong hole
      // field teaches what the sketch must name instead of only listing names.
      const note = info.note === undefined ? '' : ` ${info.note}`
      const suggestion = nearestName(setterFields, raw.field)
      const hint = suggestion === null ? '' : `; did you mean "${suggestion}"?`
      return fail(
        'invalid-mutation',
        `mutation type "${type}" has no field "${raw.field}"${hint}; valid fields: ${setterFields.join(', ')}.${note}`,
      )
    }
    // Value rules run on the same external path: the field names and JSON types
    // are right, but the value may still be one the field (or the document)
    // cannot hold. A row is 'none' where the applier owns every value it admits.
    const violation = mutationValueViolation(type as Mutation['type'], raw, {
      doc: options.doc ?? null,
      fileIds: options.fileIds ?? null,
      ...(options.solveResults !== undefined && { solveResults: options.solveResults }),
      fieldSchema: setterFieldSchema,
      fieldRequired: setterFieldRequired,
    })
    if (violation !== null) return fail(violation.code, violation.message)
  }
  return { ok: true, mutation: raw as Mutation }
}
