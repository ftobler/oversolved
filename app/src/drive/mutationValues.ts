// The value side of the drive boundary. mutationCatalog refuses a mutation
// whose field names and JSON types are wrong; this module refuses one whose
// values are wrong for the field they land in. The rules are one table keyed by
// mutation type (a total Record, so a new mutation type cannot skip the
// decision): either a check, or the literal 'none' saying the applier owns
// every value it can receive.
//
// The field-value checks read the part-document schema instead of restating
// every enum, ref and number-or-expression union: a setter's value is validated
// against the schema definition of the field it names, which is the contract the
// saved document is held to. The doc-aware checks (duplicate ids, delete
// targets) only run when the caller supplies the live document; shape checks
// always run, so the headless and browser surfaces agree on what a value may
// look like.
//
// Internal plumbing (journal replay) skips the whole table: replay reappplies
// mutations the app itself produced, and refusing a historical value would make
// an old journal unreplayable.

import type { EntityKind, FeatureKind, FilletCorner, Mutation, PartDoc, PatternKind, Point, SketchPatternMode, TrimCut } from '@/types/cad'
import { patternSubOf } from '@/types/cad'
import { ENTITY_BY_KIND } from '@/registry/entityRegistry'
import { CONSTRAINT_BY_KIND, isDimensionKind, isDrivableConstraintKind, isHoldableConstraintKind } from '@/registry/constraintRegistry'
import { BUILTIN_PLANES, resolveBarePlaneId } from '@/kernel/solverConstants'
import { mirrorAxisFromLineParams, mirrorsToItself } from '@/utils/geometry/mirrorSketch'
import { planFilletCorners } from '@/utils/yamlMutations/sketchFillet'
import { planSplitEntity } from '@/utils/yamlMutations/sketchSplit'
import { planTrimEntity } from '@/utils/yamlMutations/sketchTrim'
import { planExtendEntity } from '@/utils/yamlMutations/sketchExtend'
import { planPatternEntities, type PatternEntitiesStep } from '@/utils/yamlMutations/sketchPattern'
import { validateClip } from '@/utils/clipboard/sketchClipboard'
import { instanceTransforms } from '@/utils/geometry/sketchPattern'
import { MAX_FIT_POINTS } from '@/utils/geometry/fitSpline'
import { DxfImportError, parseDxfProfile } from '@/utils/dxfImport'
import { textFieldsProblem } from '@/utils/geometry/textExpand'
import { planAddText, type AddTextFields } from '@/utils/yamlMutations/sketchText'
import { storedRimCount } from '@/utils/constraintOperands'
import { pointDistanceZeroProblem } from '@/utils/yamlMutations/helpers'
import { PICK_FIELD_NAMES } from '@/utils/yamlMutations/featureAdmin'
import { addConstraintProblem, constraintOperandRefProblem, isLegacyQueryWrapper } from '@/utils/constraintProblems'
import { classifyBrepOperand } from '@/tools/operandProjection'
import { dimensionSizeProblem, entitySizeProblem } from '@/utils/entitySizeProblems'
import { evalExpr } from '@/kernel/evalExpr'
import { draftDimension } from '@/kernel/sketchDimensions'
import { laterVariablesAt, nameProblem, variableScopeAt, type SolveResultsByFeature } from '@/kernel/features/variable'
import { isConstraintKindName } from '@/wasm-kernel/codec'
import { isVertexPointKey } from '@/types/vertexKeys'
import { lengthUnitOf } from '@/utils/lengthUnit'
import { featureFieldNames, partFinishSchema, planeDefinitionSchema, type JsonSchema } from '@/persistence/partDocSchema'
import { arrayCountProblem } from '@/persistence/docSchema'
import { skipValue } from '@/utils/core/patternSkip'
import { linearDirectionModeOf, unreadDirectionFieldProblem } from '@/utils/core/linearPatternModes'
import {
  TRANSFORM_TRANSLATION_FIELDS, isTransformTranslationField, transformTranslationKindOf,
  unreadTransformFieldProblem, type TransformTranslationKind,
} from '@/utils/core/transformTranslationKinds'
import { MAX_TWIST_DEG } from '@/utils/core/twistLimits'
import { MAX_ARRAY_CELLS } from '@/utils/core/arrayLimits'
import { parseSketchLocationRef, parseSketchVertexRef, pickedSketchEntity } from '@/kernel/features/shared/partRef'
import { circleDrillSiteReason, HOLE_SITE_WORDING } from '@/kernel/features/shared/drillSite'
import { pickedVertexSiteReason } from '@/kernel/features/shared/sketchPointSites'
import {
  entityDisplayName,
  entityKindWord,
  featureDisplayName,
  positionWord,
  sketchDisplayName,
} from '@/utils/core/displayNames'
import { isFaceProjectionSource, isProjectionPosition } from '@/kernel/features/projectionMembers'
import { projectionTargetRef } from '@/utils/yamlMutations/freezeProjection'
import { SelectorError, validateSelector, type SelectKind } from '@/kernel/select'
import {
  declaredSelectorKind, selectionAidApplies, selectionAidLabel, selectionAidValue, selectionAidsFor,
  selectorShapeHint, type PickRule,
} from '@/drive/selectionAids'
import { mirrorSubject } from '@/utils/core/mirrorSubject'

export type ValueViolationCode = 'invalid-mutation' | 'unknown-target'

export interface ValueViolation {
  code: ValueViolationCode
  message: string
}

// The untyped JSON object a script step carries. The catalog has already
// refused an unknown key and a wrong JSON type, so this alias exists to keep
// the rules readable, not to loosen the feature union's own typing.
type RawStep = { [key: string]: unknown }

export interface ValueContext {
  // The document the step is about to be applied to. Absent means the caller
  // can only judge the value's shape, not whether it names anything.
  doc: PartDoc | null
  // The file ids the run's `files` map carries; import_dxf's `file` spelling
  // needs one. Null or absent means the surface has no map (the browser
  // bridge), so the id cannot be resolved and the step is refused by name.
  fileIds?: ReadonlySet<string> | null
  // The schema definition of a `set_*_field` value, resolved by the catalog
  // from FIELD_SETTER_KIND. Null for a type that is not a field setter.
  fieldSchema: (type: Mutation['type'], field: string) => JsonSchema | null
  // Whether the named setter field is unconditionally required by its kind's
  // schema, so a null clear would delete it. Absent means nothing is known
  // required (a shape-only caller).
  fieldRequired?: (type: Mutation['type'], field: string) => boolean
  // The last solve's per-feature results, so a constraint expression can read
  // a driven named dimension from an earlier sketch.
  solveResults?: SolveResultsByFeature
}

export type ValueRule = 'none' | ((raw: RawStep, ctx: ValueContext) => ValueViolation | null)

function invalid(message: string): ValueViolation {
  return { code: 'invalid-mutation', message }
}

function unknownTarget(message: string): ValueViolation {
  return { code: 'unknown-target', message }
}

function json(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value)
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

function isRecord(value: unknown): value is RawStep {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

// ─── entity kinds and their flat param arrays ───

// The parameter names per entity kind, printed in a refusal so a caller learns
// the accepted shape. The COUNT is not restated: it is read from
// ENTITY_BY_KIND[kind].paramCount, the registry the solver and the draw tools
// share, and mutationValueRules.test.ts holds the two in step.
const ENTITY_PARAM_NAMES: Record<EntityKind, readonly string[]> = {
  line: ['start_x', 'start_y', 'end_x', 'end_y'],
  circle: ['cx', 'cy', 'radius'],
  arc: ['cx', 'cy', 'radius', 'angle_start_deg', 'angle_end_deg'],
  ellipse: ['cx', 'cy', 'a', 'b', 'theta_deg'],
  spline: ['start_x', 'start_y', 'c1_x', 'c1_y', 'c2_x', 'c2_y', 'end_x', 'end_y'],
  // Variable: `x0, y0, ..., xN-1, yN-1` then the optional handles. The names
  // shown are the two-point minimum; `entityParamsProblem` special-cases the
  // real count below.
  fit_spline: ['x0', 'y0', 'x1', 'y1'],
  point: ['x', 'y'],
}

const ENTITY_KINDS = Object.keys(ENTITY_PARAM_NAMES).join(', ')

function entityKindProblem(kind: string, where: string): string | null {
  if (!Object.hasOwn(ENTITY_PARAM_NAMES, kind)) {
    return `${where} kind ${json(kind)} is not an entity kind; use one of ${ENTITY_KINDS}`
  }
  return null
}

function entityParamsProblem(kind: string, params: unknown[], where: string): string | null {
  const kindProblem = entityKindProblem(kind, where)
  if (kindProblem !== null) return kindProblem
  const names = ENTITY_PARAM_NAMES[kind as EntityKind]
  if (kind === 'fit_spline') {
    // Variable: `2N` fit points up to MAX_FIT_POINTS, no zero span. The handles
    // are not in `params`; the authoring `tangents` field carries them.
    if (params.length % 2 !== 0) {
      return `${where} fit_spline params are flat x/y fit points, so the count must be even, got ${params.length}`
    }
    const n = params.length / 2
    if (n < 2 || n > MAX_FIT_POINTS) {
      return `${where} fit_spline takes 2..${MAX_FIT_POINTS} fit points (2N params), got ${n} points`
    }
    for (let i = 0; i < params.length; i++) {
      if (!isFiniteNumber(params[i])) return `${where} fit_spline param ${i} must be a finite number, got ${json(params[i])}`
    }
    for (let i = 1; i < n; i++) {
      if (params[2 * i] === params[2 * i - 2] && params[2 * i + 1] === params[2 * i - 1]) {
        return `${where} fit_spline has coincident consecutive fit points ${i - 1},${i}`
      }
    }
    return null
  }
  const expected = ENTITY_BY_KIND.get(kind)?.paramCount ?? names.length
  const shape = `${where} ${kind} takes ${expected} params [${names.join(', ')}]`
  if (params.length !== expected) {
    return `${shape}, got ${params.length} (${json(params)})`
  }
  for (let i = 0; i < params.length; i++) {
    if (!isFiniteNumber(params[i])) {
      return `${where} ${kind} param ${i} (${names[i]}) must be a finite number, got ${json(params[i])}`
    }
  }
  // The shared size rule: an entity too small to bound a region, or an arc with
  // no angular extent, is refused here and by the applier, so a drive step and
  // a draw-tool commit cannot disagree about what the solver and the OCC writer
  // can use. The arity and finiteness checks above own their own wording.
  const sizeProblem = entitySizeProblem(kind, params as number[])
  if (sizeProblem !== null) return `${where} ${sizeProblem}`
  return null
}

function sketchOf(doc: PartDoc | null, featureId: string) {
  const feature = doc?.features?.find(f => f.id === featureId)
  return feature?.kind === 'sketch' ? feature : undefined
}

function entityIdProblem(raw: RawStep, ctx: ValueContext): string | null {
  const featureId = raw.featureId
  if (typeof featureId !== 'string') return null
  const entityId = raw.entityId
  if (entityId === undefined) return null
  if (typeof entityId !== 'string' || entityId.length === 0) {
    return `entityId must be a non-empty id string, got ${json(entityId)}`
  }
  const doc = ctx.doc
  const sketch = sketchOf(doc, featureId)
  if (sketch?.entities?.some(entity => entity.id === entityId)) {
    // The reducer takes a supplied id verbatim, so a duplicate would leave two
    // entities under one id and the document-boundary lookup would conflate them.
    return `the entity id already exists in ${featureDisplayName(sketch, doc?.features ?? [])}; a sketch cannot hold two entities with the same id, so pick a new id or delete the existing one first`
  }
  return null
}

// ─── ref values ───

// The schema's REF pattern only bans the sketch-local `$` sigil, because a ref
// may be a bare body id. The boundary can be a little stricter about what a
// reference looks like: empty, whitespace-carrying and single-axis-letter
// values are never refs, and refusing them here names the mistake instead of
// letting the solve report an unresolved pick later.
function refValueProblem(ref: string, label: string): string | null {
  if (ref.trim().length === 0) return `${label} must be a non-empty reference, got ${json(ref)}`
  if (/\s/.test(ref)) {
    return `${label} must be a reference without spaces, got ${json(ref)}`
  }
  if (ref.startsWith('$')) {
    return `${label} is a feature-level reference and never starts with "$"; use "@<featureId>/<elementId>" (for example "@sk1/<lineId>"), got ${json(ref)}`
  }
  if (/^[xyz]$/i.test(ref)) {
    // The hint is field-neutral: this shape rule also serves target, fixed_face
    // and plane refs, so it names the plane as a spelling an AXIS field accepts
    // rather than promising every field takes one.
    return `${label} must be a query such as "@sk1/<lineId>", not the axis name ${json(ref)}; ` +
      'on an axis field a plane stands in: Right is X, Top is Y, Front is Z'
  }
  return null
}

function isRefSchema(schema: JsonSchema): boolean {
  return schema.type === 'string' && typeof schema.pattern === 'string'
}

function schemaAccepts(schema: JsonSchema, value: unknown): boolean {
  if (Array.isArray(schema.enum)) return (schema.enum as unknown[]).includes(value)
  if ('const' in schema) return value === schema.const
  if (typeof schema.type === 'string') {
    switch (schema.type) {
      case 'string': return typeof value === 'string'
      case 'number': return isFiniteNumber(value)
      case 'integer': return isFiniteNumber(value) && Number.isInteger(value)
      case 'boolean': return typeof value === 'boolean'
      case 'array': return Array.isArray(value)
      case 'object': return isRecord(value)
      default: return false
    }
  }
  return true
}

// A field value the schema could only hold as a plain string (a
// number-or-expression union) must carry something: an empty expression names
// nothing. Only a ref or ref-list field reads "" as the documented clear, and
// only where the empty-clear tables admit it, so a blank never silently deletes
// a key or reverts a field to its default.
function blankStringProblem(value: unknown, schema: JsonSchema, label: string): string | null {
  if (value !== '' || isRefSchema(schema)) return null
  const acceptsPlainString = (candidate: JsonSchema): boolean => {
    if (Array.isArray(candidate.enum) || 'const' in candidate) return false
    if (candidate.type === 'string') return typeof candidate.pattern !== 'string'
    return Array.isArray(candidate.anyOf)
      && (candidate.anyOf as JsonSchema[]).some(acceptsPlainString)
  }
  if (!acceptsPlainString(schema)) return null
  return `${label} must be a value, not an empty string`
}

/** The schema check one authored field's value is held to. */
function fieldValueProblem(value: unknown, schema: JsonSchema, label: string): string | null {
  return blankStringProblem(value, schema, label) ?? schemaValueProblem(value, schema, label)
}

// Walk the schema for every ref it declares and apply the shape rule to each.
// Arrays recurse through items, REF_OR_LIST picks the branch the value's JSON
// type already selects, and object fields are walked by property name.
function refsInSchemaProblem(value: unknown, schema: JsonSchema, label: string): string | null {
  if (isRefSchema(schema)) {
    return typeof value === 'string' ? refValueProblem(value, label) : null
  }
  if (Array.isArray(schema.anyOf)) {
    const branches = schema.anyOf as JsonSchema[]
    const branch = branches.find(candidate => schemaAccepts(candidate, value)) ?? branches[0]
    if (branch === undefined) return null
    return refsInSchemaProblem(value, branch, label)
  }
  if (Array.isArray(value) && isRecord(schema.items)) {
    for (let i = 0; i < value.length; i++) {
      const problem = refsInSchemaProblem(value[i], schema.items, `${label}[${i}]`)
      if (problem !== null) return problem
    }
    return null
  }
  if (isRecord(value) && isRecord(schema.properties)) {
    for (const [key, property] of Object.entries(schema.properties)) {
      if (!(key in value) || !isRecord(property)) continue
      const problem = refsInSchemaProblem(value[key], property, `${label}.${key}`)
      if (problem !== null) return problem
    }
  }
  return null
}

// ─── schema subset validation ───

function describeSchema(schema: JsonSchema): string {
  if (Array.isArray(schema.enum)) {
    return `one of ${(schema.enum as unknown[]).map(entry => json(entry)).join(', ')}`
  }
  if ('const' in schema) return json(schema.const)
  if (typeof schema.type === 'string') {
    if (schema.type === 'string' && typeof schema.pattern === 'string') {
      return 'a reference string such as "@sk1/<lineId>"'
    }
    return schema.type === 'array' ? 'a list' : `a ${schema.type}`
  }
  if (Array.isArray(schema.anyOf)) {
    return (schema.anyOf as JsonSchema[]).map(describeSchema).join(' or ')
  }
  return 'a valid value'
}

/**
 * Validate a setter value against the schema definition of the field it names.
 * The subset covers every keyword the part-document schema uses for one
 * authored field: enum, const, type, pattern, anyOf, items, min/max items,
 * properties/required/additionalProperties and the numeric bounds. It does not
 * walk `allOf`/`if`/`else`: a cross-field requirement inside one param object
 * (an extrude distance unless through_all, a hole depth when blind) is proven
 * by the loader, not by this per-field check. Null is the documented clear and
 * is handled by the caller, not here.
 */
export function schemaValueProblem(value: unknown, schema: JsonSchema, label: string): string | null {
  if (Array.isArray(schema.anyOf)) {
    const branches = schema.anyOf as JsonSchema[]
    const pass = branches.some(branch => schemaValueProblem(value, branch, label) === null)
    if (!pass) return `${label} must be ${describeSchema(schema)}, got ${json(value)}`
  }
  if (Array.isArray(schema.enum) && !(schema.enum as unknown[]).includes(value)) {
    return `${label} must be ${describeSchema(schema)}, got ${json(value)}`
  }
  if ('const' in schema && value !== schema.const) {
    return `${label} must be ${json(schema.const)}, got ${json(value)}`
  }
  if (typeof schema.type === 'string' && !schemaAccepts(schema, value)) {
    return `${label} must be ${describeSchema(schema)}, got ${json(value)}`
  }
  if (typeof value === 'string' && typeof schema.minLength === 'number' && value.length < schema.minLength) {
    return `${label} must have at least ${schema.minLength} characters, got ${json(value)}`
  }
  if (typeof value === 'number') {
    if (typeof schema.exclusiveMinimum === 'number' && !(value > schema.exclusiveMinimum)) {
      return `${label} must be greater than ${schema.exclusiveMinimum}, got ${json(value)}`
    }
    if (typeof schema.minimum === 'number' && !(value >= schema.minimum)) {
      return `${label} must be at least ${schema.minimum}, got ${json(value)}`
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      return `${label} must have at least ${schema.minItems} entries, got ${value.length}`
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      return `${label} must have at most ${schema.maxItems} entries, got ${value.length}`
    }
    if (isRecord(schema.items)) {
      for (let i = 0; i < value.length; i++) {
        const problem = schemaValueProblem(value[i], schema.items, `${label}[${i}]`)
        if (problem !== null) return problem
      }
    }
  }
  if (isRecord(value) && isRecord(schema.properties)) {
    const properties = schema.properties
    for (const [key, property] of Object.entries(properties)) {
      if (!(key in value) || !isRecord(property)) continue
      const problem = schemaValueProblem(value[key], property, `${label}.${key}`)
      if (problem !== null) return problem
    }
    if (Array.isArray(schema.required)) {
      for (const key of schema.required as string[]) {
        if (!(key in value)) return `${label}.${key} is required`
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) return `${label} has no field ${json(key)}`
      }
    }
  }
  // A pattern in this schema always marks a REF; the shared ref rule owns the
  // message so a `$` sigil or an empty string gets the accepted spelling rather
  // than a bare "does not match".
  return refsInSchemaProblem(value, schema, label)
}

// ─── individual rules ───

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(entry => typeof entry === 'string')
}

function nonEmptyStringsProblem(value: unknown, label: string): string | null {
  if (!isStringArray(value)) return `${label} must be a list of reference strings, got ${json(value)}`
  if (value.length === 0) return `${label} must name at least one reference, got an empty list`
  return stringListProblem(value, label)
}

// A pick list may legitimately start empty (the feature is added before its
// picks), but an entry in it is still a reference the applier would store.
function stringListProblem(value: unknown, label: string): string | null {
  if (!isStringArray(value)) return `${label} must be a list of reference strings, got ${json(value)}`
  for (let i = 0; i < value.length; i++) {
    const ref = value[i]
    if (ref.trim().length === 0) return `${label}[${i}] must be a non-empty reference, got ${json(ref)}`
  }
  return null
}

function finitePointProblem(value: unknown, label: string): string | null {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(isFiniteNumber)) {
    return `${label} must be 2 finite numbers [x, y], got ${json(value)}`
  }
  return null
}

function positiveNumberProblem(value: unknown, label: string): string | null {
  if (!isFiniteNumber(value) || value <= 0) {
    return `${label} must be a finite positive number, got ${json(value)}`
  }
  return null
}

// A revolve angle is a positive magnitude; the other way round is the
// `direction` field, not a negative angle. The refusal names that route so the
// author does not reach for a second spelling the schema cannot store.
function revolveAngleProblem(value: unknown, label: string): string | null {
  if (isFiniteNumber(value) && value > 0) return null
  return `${label} is a positive magnitude in degrees; to sweep the other way use direction: "reverse" (got ${json(value)})`
}

function nonNegativeIndexProblem(value: unknown, label: string): string | null {
  if (!isFiniteNumber(value) || !Number.isInteger(value) || value < 0) {
    return `${label} must be a non-negative integer index, got ${json(value)}`
  }
  return null
}

// The profile and path grammar both the inline adds and the add_*_profile rows
// share. The leaves accept more than the old sketch-only rule did: an area
// query, a body face, and the viewport's entity/vertex picks all resolve to a
// profile or a path. The boundary admits every one of them and leaves the
// closed-loop rule to the leaf, which can say why a pick bounds nothing.
const PROFILE_REF_FORMS =
  '"$<sketchId>", "@<sketchId>", "entity:<sketchId>:<entityId>", ' +
  '"vertex:<sketchId>:<entityId>:<vertexKey>", "@<sketchId>/<entityId>", ' +
  '"@<bodyId>/face/<n>", or a "?" area query'

function profileRefProblem(value: unknown, field: string): string | null {
  const refuse = (why: string) =>
    `field "${field}" ${why}; accepted forms: ${PROFILE_REF_FORMS}, got ${json(value)}`
  if (typeof value !== 'string' || value.length === 0) {
    return `field "${field}" must be a profile reference: ${PROFILE_REF_FORMS}, got ${json(value)}`
  }
  if (/\s/.test(value)) {
    return `field "${field}" must be a reference without spaces: ${PROFILE_REF_FORMS}, got ${json(value)}`
  }
  if (value.startsWith('$')) {
    // The legacy whole-sketch spelling. A slash form names geometry inside a
    // feature, which `$` never did; `@` is the spelling for those picks.
    return value.length > 1 && !value.includes('/') ? null : refuse('is not a whole-sketch ref')
  }
  if (value.startsWith('?')) {
    return value.length > 1 ? null : refuse('is an empty area query')
  }
  if (value.startsWith('@')) {
    const rest = value.slice(1)
    return rest.length > 0 && rest.split('/').every(part => part.length > 0)
      ? null
      : refuse('is not a feature, entity or part-face ref')
  }
  for (const [prefix, parts] of [['entity:', 3], ['vertex:', 4]] as const) {
    if (!value.startsWith(prefix)) continue
    const segments = value.split(':')
    const wellFormed = segments.length === parts && segments.every(part => part.length > 0)
    return wellFormed ? null : refuse(`is a malformed ${prefix.slice(0, -1)} ref`)
  }
  return refuse('names no recognised profile or path form')
}

function profileRefField(field: string) {
  return (raw: RawStep): ValueViolation | null => {
    const problem = profileRefProblem(raw[field], field)
    return problem === null ? null : invalid(problem)
  }
}

function pickQueryProblem(value: unknown, field: string): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `field "${field}" must be a non-empty query such as an ancestry string or a part id, got ${json(value)}`
  }
  if (/\s/.test(value)) {
    return `field "${field}" must be a query without spaces, got ${json(value)}`
  }
  return null
}

function unitIntervalProblem(value: unknown, label: string): string | null {
  if (!isFiniteNumber(value) || value < 0 || value > 1) {
    return `${label} must be a number between 0 and 1, got ${json(value)}`
  }
  return null
}

// ─── constraint targets ───

// Every target spelling the sketch mutation path understands. A bare name is
// not on the list on purpose: parseTarget would prefix it with `$` and persist
// a reference the caller never actually named (the rod_end "$a start" typo
// landed exactly that way).
const TARGET_FORMS: ReadonlyArray<{ prefix: string; parts: number | 'at-least'; label: string }> = [
  { prefix: 'entity:', parts: 3, label: 'entity:<sketchId>:<entityId>' },
  { prefix: 'vertex:', parts: 4, label: 'vertex:<sketchId>:<entityId>:<vertexKey>' },
  { prefix: 'dock:', parts: 3, label: 'dock:<sketchId>:<constraintId>' },
  { prefix: 'isect:', parts: 'at-least', label: 'isect:<sketchId>:<x>:<y>:<entityId>...' },
  { prefix: 'face:', parts: 'at-least', label: 'face:<featureId>:<query>' },
  { prefix: 'edge:', parts: 'at-least', label: 'edge:<featureId>:<query>' },
]

function targetProblem(value: unknown, index: number): string | null {
  if (typeof value !== 'string') return `target ${index} must be a reference string, got ${json(value)}`
  const accepted = `${TARGET_FORMS.map(form => `"${form.label}"`).join(', ')}, a body edge/vertex query, "@<query>", or "$<entityId>"`
  if (value.length === 0) return `target ${index} is empty; accepted forms: ${accepted}`
  if (/\s/.test(value)) {
    return `target ${index} ${json(value)} contains a space, which no reference spelling allows; accepted forms: ${accepted}`
  }
  if (value.startsWith('@') || value.startsWith('$')) return null
  // A body edge or vertex query is an operand the drive expands into a
  // projection before the constraint is stored; a face or plane query is not.
  if (value.startsWith('?') && classifyBrepOperand(value) !== null) return null
  for (const form of TARGET_FORMS) {
    if (!value.startsWith(form.prefix)) continue
    const parts = value.slice(form.prefix.length).split(':')
    const countOk = form.parts === 'at-least' ? parts.length >= 2 : parts.length === form.parts - 1
    if (!countOk || parts.some(part => part.length === 0)) {
      return `target ${index} ${json(value)} is a malformed ${form.label}; accepted forms: ${accepted}`
    }
    return null
  }
  return `target ${index} ${json(value)} names no recognised reference; accepted forms: ${accepted}`
}

// ─── specific rules ───

/** A dimension value a caller may send: a finite number, or an expression that
 *  evaluates against the names above its sketch and the sketch's other driving
 *  dimensions. A malformed or unknown string, and one that would make the row
 *  depend on itself, is refused here with the same sentence the editor's box
 *  gives. `row` is what the step says about the row itself: the id of a stored
 *  one, or the kind, name and role of the one being added. */
function authoredConstraintValue(
  raw: unknown,
  featureId: unknown,
  row: { id?: string; kind?: string; name?: string; driven?: boolean },
  ctx: ValueContext,
): { value?: number; problem: string | null } {
  if (raw === undefined || typeof raw === 'number') {
    return { value: isFiniteNumber(raw) ? raw : undefined, problem: null }
  }
  if (typeof raw !== 'string') return { value: undefined, problem: null }
  const text = raw.trim()
  if (text === '') return { value: undefined, problem: 'value must be a non-empty expression' }
  const features = ctx.doc?.features ?? []
  const index = typeof featureId === 'string' ? features.findIndex(f => f.id === featureId) : -1
  const variables = index >= 0 ? variableScopeAt(features, index, ctx.solveResults) : {}
  const laterVariables = index >= 0 ? laterVariablesAt(features, index, variables) : {}
  const sketch = features[index]
  const constraints = sketch?.kind === 'sketch' ? sketch.constraints ?? [] : []
  const { value, reason } = draftDimension(constraints, { ...row, value: text }, variables, laterVariables)
  return { value, problem: reason }
}

/** A length dimension is unsigned, the same rule the reducer applies before it
 *  stores a value. */
function lengthNegativeProblem(kind: unknown, value: number | undefined): string | null {
  return kind === 'length' && value !== undefined && value < 0
    ? 'length must be greater than 0'
    : null
}

/** `add_constraint` has one refusal source with the applier: the shape rules
 *  live in utils/constraintProblems, so a drive or MCP caller learns the same
 *  sentence the applier would warn about instead of an ok that changed
 *  nothing. The zero point_distance rule is checked without a document too. */
function addConstraint(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const kind = raw.kind
  if (typeof kind === 'string' && !CONSTRAINT_BY_KIND.has(kind)) {
    return invalid(
      `constraint kind ${json(kind)} is not a sketch constraint; use one of ${[...CONSTRAINT_BY_KIND.keys()].join(', ')}`,
    )
  }
  if (raw.driven !== undefined) {
    if (raw.driven !== true) return invalid('driven must be true when present; omit it for a driving dimension')
    if (typeof kind === 'string' && !isDrivableConstraintKind(kind)) {
      return invalid(`${kind} cannot be driven; only dimension constraints can measure without constraining`)
    }
  }
  // The drive accepts the author's hold decision, never guesses it from the
  // document or the solve. The capability gate is the one the applier and the
  // document reader use, so a value-bearing row cannot be held by script.
  if (raw.hold !== undefined) {
    if (raw.hold !== true) return invalid('hold must be true when present; omit it for an ordinary driver')
    if (typeof kind === 'string' && !isHoldableConstraintKind(kind)) {
      return invalid(`${kind} cannot be held; only valueless geometric constraints can hold a configuration`)
    }
  }
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string') return invalid(`name must be a string, got ${json(raw.name)}`)
    const trimmed = raw.name.trim()
    if (trimmed !== '') {
      if (typeof kind === 'string' && !isDimensionKind(kind)) {
        return invalid(`${kind} cannot be named; only dimension constraints can carry a name`)
      }
      const problem = nameProblem(
        ctx.doc,
        { kind: 'dimension', featureId: typeof raw.featureId === 'string' ? raw.featureId : '', constraintId: '' },
        raw.name,
      )
      if (problem !== null) return invalid(problem)
    }
  }
  const targets = raw.targets
  if (!Array.isArray(targets)) return invalid(`targets must be a list of references, got ${json(targets)}`)
  if (targets.length === 0) return invalid('targets must name at least one entity or vertex reference')
  const refs: string[] = []
  for (let i = 0; i < targets.length; i++) {
    const problem = targetProblem(targets[i], i)
    if (problem !== null) return invalid(problem)
    refs.push(targets[i] as string)
  }
  if (raw.pos !== undefined) {
    const problem = finitePointProblem(raw.pos, 'pos')
    if (problem !== null) return invalid(problem)
  }
  // The applier accepts a face:/edge: wrapper and `parseTarget` stores its inner
  // `?query` verbatim, but the solver cannot resolve that row. The editor drops
  // the pick, so the drive refuses the wrapper up front instead of reporting an
  // ok that the next solve ignores.
  if (typeof kind === 'string') {
    const wrapper = refs.find(isLegacyQueryWrapper)
    const wrapperProblem = wrapper === undefined ? null : constraintOperandRefProblem(kind, wrapper)
    if (wrapperProblem !== null) return invalid(wrapperProblem)
  }
  // One refusal source, with or without a document. A shape-only caller has no
  // entity kinds to read, so addConstraintProblem still judges the zero rule
  // and the operand counts but passes every shape it cannot see; the applier
  // gets the same sentence once it can materialize the operands.
  if (typeof kind === 'string') {
    const sketch = ctx.doc !== null && typeof raw.featureId === 'string'
      ? sketchOf(ctx.doc, raw.featureId)
      : undefined
    const authored = authoredConstraintValue(raw.value, raw.featureId, {
      kind, driven: raw.driven === true, ...(typeof raw.name === 'string' && { name: raw.name }),
    }, ctx)
    if (authored.problem !== null) return invalid(authored.problem)
    const negative = lengthNegativeProblem(kind, authored.value)
    if (negative !== null) return invalid(negative)
    const problem = addConstraintProblem(
      sketch,
      kind,
      refs,
      authored.value,
      isFiniteNumber(raw.sign) ? raw.sign : undefined,
      ctx.doc?.features ?? [],
      raw.driven === true,
    )
    if (problem !== null) return invalid(problem)
  }
  return null
}

function moveEntity(raw: RawStep): ValueViolation | null {
  const problem = finitePointProblem(raw.delta, 'delta')
  return problem === null ? null : invalid(problem)
}

function moveSketchGroup(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const deltaProblem = finitePointProblem(raw.delta, 'delta')
  if (deltaProblem !== null) return invalid(deltaProblem)
  const members = raw.members
  if (!Array.isArray(members) || members.length === 0) {
    return invalid(`members must be a non-empty array of {entityId, vertexKey}, got ${json(members)}`)
  }
  for (let i = 0; i < members.length; i++) {
    const member = members[i]
    if (
      !isRecord(member)
      || typeof member.entityId !== 'string' || member.entityId.length === 0
      || typeof member.vertexKey !== 'string' || member.vertexKey.length === 0
    ) {
      return invalid(
        `members[${i}] must be {entityId, vertexKey} with non-empty strings, got ${json(member)}`,
      )
    }
    if (member.vertexKey !== 'edge' && !isVertexPointKey(member.vertexKey)) {
      return invalid(
        `members[${i}].vertexKey must be 'edge' or a vertex point key, got ${json(member.vertexKey)}`,
      )
    }
  }
  const featureId = raw.featureId
  // A shape-only caller has no document to check ids against, so the member
  // shape above is the whole rule there.
  if (ctx.doc === null || typeof featureId !== 'string') return null
  const sketch = sketchOf(ctx.doc, featureId)
  if (sketch === undefined) {
    return unknownTarget('move_sketch_group names no sketch feature in this document')
  }
  const sketchName = featureDisplayName(sketch, ctx.doc.features ?? [])
  for (let i = 0; i < members.length; i++) {
    const member = members[i] as { entityId: string }
    if (!sketch.entities?.some(entity => entity.id === member.entityId)) {
      return unknownTarget(
        `move_sketch_group member ${i} names no entity '${member.entityId}' in ${sketchName}`,
      )
    }
  }
  return null
}

function resizeCircle(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const radius = raw.radius
  if (!isFiniteNumber(radius)) {
    const problem = positiveNumberProblem(radius, 'radius')
    return invalid(problem ?? `radius must be a finite number, got ${json(radius)}`)
  }
  // The same size floor the add and the applier use: a non-positive radius and
  // one a hair above zero both store a curve with no region, so the resize
  // reports it instead of writing what the sketch then has to drop from its
  // profile.
  const sizeProblem = entitySizeProblem('circle', [0, 0, radius])
  if (sizeProblem !== null) return invalid(`resize_circle ${sizeProblem}`)
  const featureId = raw.featureId
  const entityId = raw.entityId
  if (ctx.doc === null || typeof featureId !== 'string' || typeof entityId !== 'string') return null
  const sketch = sketchOf(ctx.doc, featureId)
  if (sketch === undefined) {
    return unknownTarget('resize_circle names no sketch feature in this document')
  }
  const entity = sketch.entities?.find(candidate => candidate.id === entityId)
  if (entity === undefined) {
    return unknownTarget(
      `resize_circle names no such entity in ${featureDisplayName(sketch, ctx.doc.features ?? [])}`,
    )
  }
  if (entity.kind !== 'circle') {
    return invalid(
      `${entityDisplayName(sketch, entityId) ?? 'the picked entity'} is not a circle`,
    )
  }
  return null
}

// The zero refusal needs the constraint's kind, which only the live document
// names, so a shape-only caller cannot judge it here.
function setConstraintValue(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (raw.rescale_about !== undefined) {
    const problem = finitePointProblem(raw.rescale_about, 'rescale_about')
    if (problem !== null) return invalid(problem)
  }
  if (ctx.doc === null) return null
  if (typeof raw.featureId !== 'string' || typeof raw.constraintId !== 'string') return null
  const authored = authoredConstraintValue(raw.value, raw.featureId, { id: raw.constraintId }, ctx)
  if (authored.problem !== null) return invalid(authored.problem)
  const sketch = sketchOf(ctx.doc, raw.featureId)
  const constraint = sketch?.constraints?.find(c => c.id === raw.constraintId)
  if (constraint === undefined || !isConstraintKindName(constraint.kind)) return null
  if (authored.value === undefined) return null
  const negative = lengthNegativeProblem(constraint.kind, authored.value)
  if (negative !== null) return invalid(negative)
  const zero = pointDistanceZeroProblem(constraint.kind, authored.value, storedRimCount(sketch, constraint))
  if (zero !== null) return invalid(zero)
  // A radius or diameter dimension is also a size: zero drives the circle to a
  // point, which the sketch would then have to leave out of every profile. The
  // applier refuses it through the same helper.
  const size = dimensionSizeProblem(constraint.kind, authored.value)
  return size === null ? null : invalid(`set_constraint_value ${size}`)
}

function setConstraintPos(raw: RawStep): ValueViolation | null {
  const problem = finitePointProblem(raw.pos, 'pos')
  return problem === null ? null : invalid(problem)
}

function setConstraintDriven(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (raw.value !== undefined && !isFiniteNumber(raw.value)) return invalid('value must be a finite number')
  if (typeof raw.featureId !== 'string' || typeof raw.constraintId !== 'string') return null
  const constraint = ctx.doc === null ? undefined : sketchOf(ctx.doc, raw.featureId)?.constraints
    ?.find(c => c.id === raw.constraintId)
  if (constraint === undefined) return null
  if (!isDrivableConstraintKind(constraint.kind)) {
    return invalid(`${constraint.kind} cannot be driven; only dimension constraints can measure without constraining`)
  }
  return null
}

function setConstraintName(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const rawName = raw.name
  if (rawName === undefined) {
    return invalid('set_constraint_name requires a name; send null to clear it')
  }
  if (rawName !== null && typeof rawName !== 'string') {
    return invalid(`name must be a string or null, got ${json(rawName)}`)
  }
  const featureId = typeof raw.featureId === 'string' ? raw.featureId : ''
  const constraintId = typeof raw.constraintId === 'string' ? raw.constraintId : ''
  if (ctx.doc !== null) {
    if (featureId === '' || constraintId === '') return null
    const constraint = sketchOf(ctx.doc, featureId)?.constraints
      ?.find(c => c.id === constraintId)
    if (constraint === undefined) return null
    if (!isDimensionKind(constraint.kind)) {
      return invalid(`${constraint.kind} cannot be named; only dimension constraints can carry a name`)
    }
  }
  const name = rawName ?? ''
  const problem = nameProblem(
    ctx.doc,
    { kind: 'dimension', featureId, constraintId },
    name,
  )
  return problem === null ? null : invalid(problem)
}

const DELETE_FORMS =
  '"entity:<sketchId>:<entityId>", "vertex:<sketchId>:<entityId>:<vertexKey>" or "constraint:<sketchId>:<constraintId>"'

/** One sketch-content wire ref: 'entity:<sk>:<e>', 'vertex:<sk>:<e>:<key>' or
 *  'constraint:<sk>:<c>'. Shared with the run reply's touched parse, so a
 *  malformed or over-long target cannot name a sketch on one surface and not
 *  the other. */
export function parseSketchTarget(target: unknown): { kind: 'entity' | 'vertex' | 'constraint'; featureId: string } | null {
  if (typeof target !== 'string') return null
  const parts = target.split(':')
  const kind = parts[0]
  if (kind !== 'entity' && kind !== 'vertex' && kind !== 'constraint') return null
  const expected = kind === 'vertex' ? 4 : 3
  if (parts.length !== expected || parts.slice(1).some(part => part.length === 0)) return null
  return { kind, featureId: parts[1] }
}

function deleteTargetProblem(value: unknown, index: number): string | null {
  if (typeof value !== 'string') return `delete target ${index} must be a reference string, got ${json(value)}`
  if (parseSketchTarget(value) !== null) return null
  const kind = value.split(':')[0]
  if (kind !== 'entity' && kind !== 'vertex' && kind !== 'constraint') {
    const featureHint = value.startsWith('@') || value.length === 0 || value.includes(':') === false
      ? ' (features are deleted with delete_feature, not with a sketch target)'
      : ''
    return `delete target ${index} ${json(value)} is not a sketch target; use ${DELETE_FORMS}${featureHint}`
  }
  return `delete target ${index} ${json(value)} is malformed; use ${DELETE_FORMS}`
}

function deleteRule(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const targets = raw.targets
  if (!Array.isArray(targets)) return invalid(`targets must be a list of references, got ${json(targets)}`)
  if (targets.length === 0) return invalid('targets must name at least one id to delete')
  const parsed: Array<{ kind: string; featureId: string; id: string }> = []
  for (let i = 0; i < targets.length; i++) {
    const problem = deleteTargetProblem(targets[i], i)
    if (problem !== null) return invalid(problem)
    const parts = (targets[i] as string).split(':')
    parsed.push({ kind: parts[0], featureId: parts[1], id: parts[2] })
  }
  if (raw.materialize !== undefined) {
    if (!Array.isArray(raw.materialize) || raw.materialize.length === 0) {
      return invalid(`materialize must be a non-empty list of member rows, got ${json(raw.materialize)}`)
    }
    for (let i = 0; i < raw.materialize.length; i++) {
      const row = raw.materialize[i]
      if (!isRecord(row) || typeof row.id !== 'string' || row.id === ''
        || typeof row.kind !== 'string' || row.kind === ''
        || !Array.isArray(row.params) || !row.params.every(isFiniteNumber)) {
        return invalid(`materialize[${i}] must be {id, kind, params} with a finite param list, got ${json(row)}`)
      }
    }
  }
  if (ctx.doc === null) return null
  // A target that matches nothing used to answer ok with an unchanged doc: the
  // caller could not tell it apart from a successful delete. The app's own
  // in-flight targets are always resolved against the doc it holds, so only an
  // external step reaches this with a stale or invented id.
  for (const [targetIndex, target] of parsed.entries()) {
    const targetLabel = `the ${positionWord(targetIndex)} target`
    const sketch = sketchOf(ctx.doc, target.featureId)
    if (sketch === undefined) {
      return unknownTarget(`${targetLabel} names no sketch feature in this document`)
    }
    // A face-projection member is a derived entity: it has no row, but its id
    // names an entry of the owning projection's member map and its delete is
    // the exclusion write.
    const derived = target.kind !== 'constraint' && (sketch.constraints ?? []).some(c =>
      c.kind === 'projection' && Object.values(c.members ?? {}).includes(target.id))
    const exists = target.kind === 'constraint'
      ? (sketch.constraints ?? []).some(c => c.id === target.id)
      : (sketch.entities ?? []).some(e => e.id === target.id) || derived
    if (!exists) {
      const what = target.kind === 'constraint' ? 'constraint' : 'entity'
      return unknownTarget(
        `${targetLabel} names no ${what} in ${featureDisplayName(sketch, ctx.doc.features ?? [])}`,
      )
    }
  }
  return null
}

/** The freeze target must name a projection row in the sketch, and a
 *  single-entity projection must already hold a baked position; a face
 *  projection's member rows are the drive's/applier's check because the payload
 *  is filled from the settle right before dispatch. */
function freezeProjectionRule(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const target = raw.target
  if (typeof target !== 'string' || target === '') {
    return invalid(`freeze_projection target must be a non-empty id, got ${json(target)}`)
  }
  if (raw.mode !== undefined && raw.mode !== 'fixed' && raw.mode !== 'free') {
    return invalid(`freeze_projection mode must be "fixed" or "free", got ${json(raw.mode)}`)
  }
  if (raw.materialize !== undefined) {
    if (!Array.isArray(raw.materialize) || raw.materialize.length === 0) {
      return invalid(`materialize must be a non-empty list of member rows, got ${json(raw.materialize)}`)
    }
    for (let i = 0; i < raw.materialize.length; i++) {
      const row = raw.materialize[i]
      if (!isRecord(row) || typeof row.id !== 'string' || row.id === ''
        || typeof row.kind !== 'string' || row.kind === ''
        || !Array.isArray(row.params) || !row.params.every(isFiniteNumber)) {
        return invalid(`materialize[${i}] must be {id, kind, params} with a finite param list, got ${json(row)}`)
      }
    }
  }
  if (ctx.doc === null) return null
  const featureId = raw.featureId
  if (typeof featureId !== 'string') {
    return invalid(`freeze_projection featureId must be a sketch id, got ${json(featureId)}`)
  }
  const sketch = sketchOf(ctx.doc, featureId)
  const rows = ctx.doc.features ?? []
  if (sketch === undefined) {
    return unknownTarget('freeze_projection names no sketch feature in this document')
  }
  const constraints = sketch.constraints ?? []
  const constraint = constraints.find(c => c.id === target && c.kind === 'projection')
    ?? constraints.find(c => c.kind === 'projection' && c.target === projectionTargetRef(target))
    ?? constraints.find(c => c.kind === 'projection' && c.target === undefined
      && Object.values(c.members ?? {}).includes(target))
  if (constraint === undefined) {
    return unknownTarget(
      `freeze_projection: that pick names no projection in ${featureDisplayName(sketch, rows)}`,
    )
  }
  if (constraint.target === undefined) return null
  const entityId = constraint.target.startsWith('$') ? constraint.target.slice(1) : constraint.target
  const entity = (sketch.entities ?? []).find(candidate => candidate.id === entityId)
  if (entity === undefined || !isProjectionPosition(sketch.initial?.[entityId], entity.kind, entity.handles)) {
    return unknownTarget(
      `freeze_projection: ${entityDisplayName(sketch, entityId) ?? 'the picked entity'} in `
      + `${featureDisplayName(sketch, rows)} has no position to freeze; delete the projection instead`,
    )
  }
  return null
}

const TOGGLE_ENTITY_FORM =
  '"entity:<sketchId>:<entityId>" (the form `select` returns for a sketch entity)'

function toggleConstructionTargetProblem(value: unknown, index: number): string | null {
  if (typeof value !== 'string') {
    return `toggle_construction target ${index} must be a reference string, got ${json(value)}`
  }
  const parts = value.split(':')
  const accepted = `${TOGGLE_ENTITY_FORM}; a face projection member id and a face projection `
    + 'constraint id use the same form and flip the whole wire'
  if (parts[0] !== 'entity') {
    return `toggle_construction target ${index} ${json(value)} is not an entity ref; use ${accepted}`
  }
  if (parts.length !== 3 || parts[1] === '' || parts[2] === '') {
    return `toggle_construction target ${index} ${json(value)} is malformed; use ${accepted}`
  }
  return null
}

function toggleConstructionRule(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const targets = raw.targets
  if (!Array.isArray(targets)) return invalid(`targets must be a list of references, got ${json(targets)}`)
  if (targets.length === 0) return invalid('targets must name at least one sketch entity')
  const parsed: Array<{ featureId: string; id: string }> = []
  for (let i = 0; i < targets.length; i++) {
    const problem = toggleConstructionTargetProblem(targets[i], i)
    if (problem !== null) return invalid(problem)
    const parts = (targets[i] as string).split(':')
    parsed.push({ featureId: parts[1], id: parts[2] })
  }
  if (ctx.doc === null) return null
  // The applier skips a target whose sketch or entity is gone, which used to
  // read as a successful toggle that changed nothing.
  for (const [targetIndex, target] of parsed.entries()) {
    const targetLabel = `the ${positionWord(targetIndex)} target`
    const sketch = sketchOf(ctx.doc, target.featureId)
    if (sketch === undefined) {
      return unknownTarget(`${targetLabel} names no sketch feature in this document`)
    }
    if ((sketch.entities ?? []).some(entity => entity.id === target.id)) continue
    // A face projection's member is not a row, and the constraint id is not a
    // row either: both name the one whole-wire flag.
    const faceProjection = (sketch.constraints ?? []).find(c =>
      c.kind === 'projection' && c.target === undefined
      && (c.id === target.id || Object.values(c.members ?? {}).includes(target.id)))
    if (faceProjection !== undefined) continue
    return unknownTarget(
      `${targetLabel} names no entity in ${featureDisplayName(sketch, ctx.doc.features ?? [])}`,
    )
  }
  return null
}

function addEntity(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const kind = raw.kind
  const params = raw.params
  if (typeof kind !== 'string') return invalid(`kind must be an entity kind string, got ${json(kind)}`)
  if (!Array.isArray(params)) return invalid(`params must be a list of numbers, got ${json(params)}`)
  const problem = entityParamsProblem(kind, params, 'add_entity')
  if (problem !== null) return invalid(problem)
  if (raw.tangents !== undefined) {
    if (kind !== 'fit_spline') return invalid(`tangents is only valid on a fit_spline, not ${json(kind)}`)
    const tangentProblem = fitTangentsProblem(raw.tangents)
    if (tangentProblem !== null) return invalid(tangentProblem)
  }
  if (raw.tangentScale !== undefined && typeof raw.tangentScale !== 'boolean') {
    return invalid(`tangentScale must be a boolean, got ${json(raw.tangentScale)}`)
  }
  const idProblem = entityIdProblem(raw, ctx)
  return idProblem === null ? null : invalid(idProblem)
}

function fitTangentsProblem(value: unknown): string | null {
  if (!Array.isArray(value) || value.length !== 2) {
    return `tangents must be [start, end], each [tx, ty] or null, got ${json(value)}`
  }
  for (let i = 0; i < 2; i++) {
    const t = value[i]
    if (t === null || t === undefined) continue
    if (!Array.isArray(t) || t.length !== 2 || !t.every(isFiniteNumber)) {
      return `tangents[${i}] must be [tx, ty] or null, got ${json(t)}`
    }
    if (t[0] === 0 && t[1] === 0) return `tangents[${i}] must not be a zero vector`
  }
  return null
}

function insertFitPoint(raw: RawStep): ValueViolation | null {
  if (typeof raw.entityId !== 'string' || raw.entityId.length === 0) return invalid('entityId must be a fit_spline entity id')
  if (!Number.isInteger(raw.index) || (raw.index as number) < 0) return invalid(`index must be a non-negative integer, got ${json(raw.index)}`)
  if (!Array.isArray(raw.point) || raw.point.length !== 2 || !raw.point.every(isFiniteNumber)) {
    return invalid(`point must be [x, y], got ${json(raw.point)}`)
  }
  return null
}

function setFitSplineHandle(raw: RawStep): ValueViolation | null {
  if (typeof raw.entityId !== 'string' || raw.entityId.length === 0) return invalid('entityId must be a fit_spline entity id')
  if (raw.end !== 'start' && raw.end !== 'end') return invalid(`end must be "start" or "end", got ${json(raw.end)}`)
  if (raw.handle === null) return null
  if (!Array.isArray(raw.handle) || raw.handle.length !== 2 || !raw.handle.every(isFiniteNumber)) {
    return invalid(`handle must be [x, y] or null, got ${json(raw.handle)}`)
  }
  return null
}

function addEntityWithConstraint(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const base = addEntity(raw, ctx)
  if (base !== null) return base
  const vertexKey = raw.vertexKey
  if (typeof vertexKey !== 'string' || vertexKey.length === 0) {
    return invalid(`vertexKey must name a vertex such as "start" or "xy", got ${json(vertexKey)}`)
  }
  const kind = raw.constraintKind
  if (typeof kind !== 'string' || !CONSTRAINT_BY_KIND.has(kind)) {
    return invalid(
      `constraintKind ${json(kind)} is not a sketch constraint; use one of ${[...CONSTRAINT_BY_KIND.keys()].join(', ')}`,
    )
  }
  for (const field of ['snapVertexId', 'snapEntityRef']) {
    const value = raw[field]
    if (value === undefined) continue
    const problem = targetProblem(value, 0)
    if (problem !== null) return invalid(`field "${field}": ${problem}`)
  }
  return null
}

function addProjectedEntity(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const kind = raw.kind
  const source = raw.source
  if (kind === undefined) {
    // The drive infers the kind from the element a selector matched; the stored
    // string form has no element to read, so the author names it. A face source
    // is the exception: it has no single kind because its boundary is derived.
    if (!isRecord(source) && !(typeof source === 'string' && isFaceProjectionSource(source))) {
      return invalid(
        'kind must be an entity kind string such as "line", or omitted for a face source '
        + '(its members are derived) or a {selector} source the drive resolves and infers it from',
      )
    }
  } else {
    if (typeof kind !== 'string') return invalid(`kind must be an entity kind string, got ${json(kind)}`)
    const kindProblem = entityKindProblem(kind, 'add_projected_entity')
    if (kindProblem !== null) return invalid(kindProblem)
  }
  // A record source is a `{selector}` the drive resolves before this boundary
  // runs, so one that survives to here is on a surface with no solved bodies
  // (the browser bridge) and is refused by name rather than stored.
  const sourceProblem = isRecord(source) ? selectorRefProblem(source, 'source') : pickQueryProblem(source, 'source')
  if (sourceProblem !== null) return invalid(sourceProblem)
  if (raw.members !== undefined) {
    if (!isRecord(raw.members)) return invalid(`members must be an object of construction token -> member id, got ${json(raw.members)}`)
    for (const [token, id] of Object.entries(raw.members)) {
      if (typeof id !== 'string' || id === '') {
        return invalid(`members[${json(token)}] must be a non-empty member id, got ${json(id)}`)
      }
    }
  }
  if (raw.excluded !== undefined && !isStringArray(raw.excluded)) {
    return invalid(`excluded must be a list of construction tokens, got ${json(raw.excluded)}`)
  }
  if (raw.construction !== undefined && typeof raw.construction !== 'boolean') {
    return invalid(`construction must be a boolean, got ${json(raw.construction)}`)
  }
  const idProblem = entityIdProblem(raw, ctx)
  return idProblem === null ? null : invalid(idProblem)
}

// An author-supplied id block on a compound sketch add. The applier takes the
// ids verbatim, so a short list, a repeated id or one the sketch already holds
// would leave a half-authored feature; the drive refuses each by name.
function entityIdsProblem(raw: RawStep, ctx: ValueContext, expected: number, order: string): string | null {
  const entityIds = raw.entityIds
  if (entityIds === undefined) return null
  const label = `entityIds (${order})`
  if (!isStringArray(entityIds)) return `${label} must be a list of entity ids, got ${json(entityIds)}`
  if (entityIds.length !== expected) {
    return `${label} must hold exactly ${expected} ids, got ${entityIds.length}`
  }
  for (let i = 0; i < entityIds.length; i++) {
    if (entityIds[i].length === 0) {
      return `${label}[${i}] must be a non-empty id, got ${json(entityIds[i])}`
    }
    // The whole point of an authored id is to name the entity in a later ref.
    // `@<sketch>/<id>` splits on `/` and `entity:<sketch>:<id>` on `:`, so an
    // id carrying either, or whitespace, could not be addressed.
    if (/[/:\s]/.test(entityIds[i])) {
      return `${label}[${i}] must be ref-safe (no "/", ":" or whitespace), got ${json(entityIds[i])}`
    }
  }
  const seen = new Set<string>()
  for (const id of entityIds) {
    if (seen.has(id)) {
      return `${label} repeats the id ${json(id)}; every new entity needs its own id`
    }
    seen.add(id)
  }
  const featureId = raw.featureId
  if (ctx.doc === null || typeof featureId !== 'string') return null
  const sketch = sketchOf(ctx.doc, featureId)
  const takenEntity = sketch?.entities?.find(entity => entityIds.includes(entity.id))
  if (takenEntity !== undefined) {
    return `${label} names an entity id that already exists in ${featureDisplayName(sketch, ctx.doc.features ?? [])}; a sketch cannot hold two entities with the same id, so pick a new id or delete the existing one first`
  }
  const takenConstraint = sketch?.constraints?.find(constraint => entityIds.includes(constraint.id))
  if (takenConstraint !== undefined) {
    return `${label} names a constraint id that already exists in ${featureDisplayName(sketch, ctx.doc.features ?? [])}; entity and constraint ids share one reference namespace, so pick a new id`
  }
  return null
}

function addRect(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  for (const field of ['p0', 'p1']) {
    const problem = finitePointProblem(raw[field], field)
    if (problem !== null) return invalid(problem)
  }
  const idProblem = entityIdsProblem(raw, ctx, 4, 'bottom, right, top, left')
  return idProblem === null ? null : invalid(idProblem)
}

// The centre-and-corner pair the center rect and the n-gon share.
function centerCornerProblem(raw: RawStep): ValueViolation | null {
  for (const field of ['center', 'corner']) {
    const problem = finitePointProblem(raw[field], field)
    if (problem !== null) return invalid(problem)
  }
  return null
}

function addCenterRect(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const geometry = centerCornerProblem(raw)
  if (geometry !== null) return geometry
  const idProblem = entityIdsProblem(raw, ctx, 5, 'four lines then the centre point')
  return idProblem === null ? null : invalid(idProblem)
}

function addNgon(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const geometry = centerCornerProblem(raw)
  if (geometry !== null) return geometry
  const sides = raw.sides
  if (!isFiniteNumber(sides) || !Number.isInteger(sides) || sides < 3) {
    return invalid(`sides must be an integer of at least 3, got ${json(sides)}`)
  }
  const idProblem = entityIdsProblem(raw, ctx, sides + 1, `${sides} lines then the construction circumcircle`)
  return idProblem === null ? null : invalid(idProblem)
}

function addThreePointArc(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  for (const field of ['start', 'through', 'end']) {
    const problem = finitePointProblem(raw[field], field)
    if (problem !== null) return invalid(problem)
  }
  const idProblem = entityIdProblem(raw, ctx)
  return idProblem === null ? null : invalid(idProblem)
}

function applyOffset(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const sourceProblem = nonEmptyStringsProblem(raw.sourceIds, 'sourceIds')
  if (sourceProblem !== null) return invalid(sourceProblem)
  if (!isFiniteNumber(raw.distance)) {
    return invalid(`distance must be a finite number, got ${json(raw.distance)}`)
  }
  const featureId = raw.featureId
  if (ctx.doc === null || typeof featureId !== 'string') return null
  // A source id that names nothing used to answer ok with an unchanged document
  // and no created ids, which read like an offset that had run and produced no
  // geometry. The app's own offset always resolves ids from the selection it
  // holds, so only an external step reaches this with an invented or stale id.
  const sketch = sketchOf(ctx.doc, featureId)
  const rows = ctx.doc.features ?? []
  if (sketch === undefined) {
    return unknownTarget('apply_offset names no sketch feature in this document')
  }
  const entityIds = new Set((sketch.entities ?? []).map(entity => entity.id))
  for (const [sourceIndex, id] of (raw.sourceIds as string[]).entries()) {
    if (!entityIds.has(id)) {
      return unknownTarget(
        `the ${positionWord(sourceIndex)} source names no entity in ` +
        `${featureDisplayName(sketch, rows)}; use a bare entity id from that sketch`,
      )
    }
  }
  return null
}

// The applier skips what it cannot mirror (the axis listed as a source, a
// projected entity, a degenerate axis); at the boundary each of those is a
// refusal naming the id, so an authored step never silently mirrors a subset.
// A source that mirrors to itself is not skipped but is its own image, so it
// passes.
function mirrorEntities(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const sourceProblem = nonEmptyStringsProblem(raw.sourceIds, 'sourceIds')
  if (sourceProblem !== null) return invalid(sourceProblem)
  if (typeof raw.line !== 'string') return invalid(`line must be an entity id string, got ${json(raw.line)}`)
  const featureId = raw.featureId
  if (ctx.doc === null || typeof featureId !== 'string') return null
  const sketch = sketchOf(ctx.doc, featureId)
  const rows = ctx.doc.features ?? []
  if (sketch === undefined) {
    return unknownTarget('mirror_entities names no sketch feature in this document')
  }
  const byId = new Map((sketch.entities ?? []).map(entity => [entity.id, entity]))
  const axis = byId.get(raw.line)
  if (axis === undefined) {
    return unknownTarget(
      `mirror_entities line names no entity in ${featureDisplayName(sketch, rows)}; use a bare entity id from that sketch`,
    )
  }
  if (axis.kind !== 'line') {
    return invalid(
      `mirror_entities line names a ${entityKindWord(axis.kind) ?? 'curve'}; the axis must be a line entity`,
    )
  }
  const axisLine = mirrorAxisFromLineParams(sketch.initial?.[raw.line] ?? [])
  if (axisLine === null) {
    return invalid(
      `${entityDisplayName(sketch, raw.line) ?? 'the picked axis'} has no usable axis: `
      + 'its params need two distinct finite points',
    )
  }
  for (const [sourceIndex, id] of (raw.sourceIds as string[]).entries()) {
    const entity = byId.get(id)
    if (entity === undefined) {
      return unknownTarget(
        `the ${positionWord(sourceIndex)} source names no entity in ` +
        `${featureDisplayName(sketch, rows)}; use a bare entity id from that sketch`,
      )
    }
    if (id === raw.line) {
      return invalid(
        `${entityDisplayName(sketch, raw.line) ?? 'the picked axis'} must not also be a sourceId; the axis is not mirrored`,
      )
    }

  }
  // A source that mirrors to itself is its own image and adds nothing; a step
  // whose every source does so would apply as a silent no-op.
  const allSelf = (raw.sourceIds as string[]).every(id => {
    const entity = byId.get(id)!
    return mirrorsToItself(entity.kind, sketch.initial?.[id] ?? [], axisLine, entity.handles)
  })
  if (allSelf) {
    return invalid(
      `mirror_entities: every source mirrors to itself across `
      + `${entityDisplayName(sketch, raw.line) ?? 'the picked axis'}, so there is nothing to add`,
    )
  }
  return null
}

// fillet_corners repeats the applier's whole validation against the document:
// the shape of every explicit pair, the kinds, the meeting tolerance, the
// corner constraints and the trim lengths. The applier is the backstop for the
// UI; an external step is refused here by name before it can silently apply to
// a subset.
function filletCorners(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const radiusProblem = positiveNumberProblem(raw.radius, 'radius')
  if (radiusProblem !== null) return invalid(radiusProblem)
  if (!Array.isArray(raw.corners) || raw.corners.length === 0) {
    return invalid(`corners must be a non-empty list of { a, aVertex, b, bVertex, side? }, got ${json(raw.corners)}`)
  }
  const corners: FilletCorner[] = []
  for (let i = 0; i < raw.corners.length; i++) {
    const entry = raw.corners[i]
    if (!isRecord(entry)) return invalid(`corners[${i}] must be an object, got ${json(entry)}`)
    const { a, b, aVertex, bVertex, side } = entry
    if (typeof a !== 'string' || a.length === 0) {
      return invalid(`corners[${i}].a must be a non-empty entity id, got ${json(a)}`)
    }
    if (typeof b !== 'string' || b.length === 0) {
      return invalid(`corners[${i}].b must be a non-empty entity id, got ${json(b)}`)
    }
    if (aVertex !== 'start' && aVertex !== 'end') {
      return invalid(`corners[${i}].aVertex must be "start" or "end", got ${json(aVertex)}`)
    }
    if (bVertex !== 'start' && bVertex !== 'end') {
      return invalid(`corners[${i}].bVertex must be "start" or "end", got ${json(bVertex)}`)
    }
    if (side !== undefined && side !== 'convex' && side !== 'concave') {
      return invalid(`corners[${i}].side must be "convex" or "concave", got ${json(side)}`)
    }
    corners.push({ a, b, aVertex, bVertex, ...(side !== undefined && { side }) })
  }
  const featureId = raw.featureId
  if (ctx.doc === null || typeof featureId !== 'string') return null
  const sketch = sketchOf(ctx.doc, featureId)
  if (sketch === undefined) {
    return unknownTarget('fillet_corners names no sketch feature in this document')
  }
  const plan = planFilletCorners(sketch, raw.radius as number, corners)
  if ('reason' in plan) {
    const message = `fillet_corners: ${plan.reason}`
    return plan.code === 'unknown-target' ? unknownTarget(message) : invalid(message)
  }
  return null
}

// trim_entity: each cut's shape here, then the applier's own plan (kind,
// ownership, stale cut, order, cutter ids), so the boundary and the applier
// refuse with the same words. The `at` sugar was expanded before this runs.
function trimCutProblem(value: unknown, label: string): string | null {
  if (value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    return `${label} must be { at: [x, y], by: <cutter id> | null } or null, got ${json(value)}`
  }
  const cut = value as { at?: unknown; by?: unknown }
  const extra = Object.keys(cut).filter(key => key !== 'at' && key !== 'by')
  if (extra.length > 0) return `${label} has no field "${extra[0]}"; a cut is { at, by }`
  const point = finitePointProblem(cut.at, `${label}.at`)
  if (point !== null) return point
  if (cut.by !== null && (typeof cut.by !== 'string' || cut.by.length === 0)) {
    return `${label}.by must be a cutter entity id or null, got ${json(cut.by)}`
  }
  return null
}

function trimEntity(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (typeof raw.entityId !== 'string' || raw.entityId.length === 0) {
    return invalid(`entityId must be a non-empty entity id, got ${json(raw.entityId)}`)
  }
  for (const name of ['from', 'to'] as const) {
    const problem = trimCutProblem(raw[name], name)
    if (problem !== null) return invalid(problem)
  }
  const featureId = raw.featureId
  if (ctx.doc === null || typeof featureId !== 'string') return null
  const sketch = sketchOf(ctx.doc, featureId)
  if (sketch === undefined) return unknownTarget('trim_entity names no sketch feature in this document')
  const plan = planTrimEntity(sketch, raw.entityId, raw.from as TrimCut | null, raw.to as TrimCut | null)
  if ('reason' in plan) {
    const message = `trim_entity: ${plan.reason}`
    return plan.code === 'unknown-target' ? unknownTarget(message) : invalid(message)
  }
  return null
}

// extend_entity: the end, the stored point and the boundary id here, then the
// applier's own plan (kind, continuation, stale boundary, pinning
// constraints), so the boundary and the applier refuse with the same words. The
// bare `{entityId, end}` sugar was expanded before this runs.
function extendEntity(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (typeof raw.entityId !== 'string' || raw.entityId.length === 0) {
    return invalid(`entityId must be a non-empty entity id, got ${json(raw.entityId)}`)
  }
  if (raw.end !== 'start' && raw.end !== 'end') {
    return invalid(`end must be "start" or "end", got ${json(raw.end)}`)
  }
  const pointProblem = finitePointProblem(raw.to, 'to')
  if (pointProblem !== null) return invalid(pointProblem)
  if (typeof raw.by !== 'string' || raw.by.length === 0) {
    return invalid(`by must be a non-empty entity id, got ${json(raw.by)}`)
  }
  const featureId = raw.featureId
  if (ctx.doc === null || typeof featureId !== 'string') return null
  const sketch = sketchOf(ctx.doc, featureId)
  if (sketch === undefined) return unknownTarget('extend_entity names no sketch feature in this document')
  const plan = planExtendEntity(sketch, raw.entityId, raw.end, raw.to as Point, raw.by)
  if ('reason' in plan) {
    const message = `extend_entity: ${plan.reason}`
    return plan.code === 'unknown-target' ? unknownTarget(message) : invalid(message)
  }
  return null
}

// split_entity: the point list's shape here, then the applier's own plan
// (kind, pick tolerance, span, ends, merged points, blocking constraints), so
// the boundary and the applier refuse with the same words.
function splitEntity(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (typeof raw.entityId !== 'string' || raw.entityId.length === 0) {
    return invalid(`entityId must be a non-empty entity id, got ${json(raw.entityId)}`)
  }
  if (!Array.isArray(raw.at) || raw.at.length === 0) {
    return invalid(`at must be a non-empty list of [x, y] points, got ${json(raw.at)}`)
  }
  for (let i = 0; i < raw.at.length; i++) {
    const problem = finitePointProblem(raw.at[i], `at[${i}]`)
    if (problem !== null) return invalid(problem)
  }
  const featureId = raw.featureId
  if (ctx.doc === null || typeof featureId !== 'string') return null
  const sketch = sketchOf(ctx.doc, featureId)
  if (sketch === undefined) return unknownTarget('split_entity names no sketch feature in this document')
  const plan = planSplitEntity(sketch, raw.entityId, raw.at as [number, number][])
  if ('reason' in plan) {
    const message = `split_entity: ${plan.reason}`
    return plan.code === 'unknown-target' ? unknownTarget(message) : invalid(message)
  }
  return null
}

// pattern_entities: the instance transforms (mode, the fields that mode reads,
// counts, cap, stacking) and the document checks are the applier's own plan, so
// the boundary and the applier refuse with the same words. The transforms run
// without a document too, so a shape-only caller still hears a bad mode or a
// field from another mode.
function patternEntities(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const sourceProblem = nonEmptyStringsProblem(raw.sourceIds, 'sourceIds')
  if (sourceProblem !== null) return invalid(sourceProblem)
  const featureId = raw.featureId
  const crossSketch = typeof raw.targetFeatureId === 'string' && raw.targetFeatureId !== featureId
  if (crossSketch && raw.mode !== 'copy') {
    return invalid(`pattern_entities: targetFeatureId is a copy-mode field; a ${String(raw.mode)} pattern repeats inside its own sketch`)
  }
  // The planners check every field's value themselves, so each untyped field is
  // handed over as the type it claims to be.
  const step: PatternEntitiesStep = {
    featureId: featureId as string,
    sourceIds: raw.sourceIds as string[],
    mode: raw.mode as SketchPatternMode,
    count: raw.count as number | undefined,
    count2: raw.count2 as number | undefined,
    pitch: raw.pitch as number | undefined,
    pitch2: raw.pitch2 as number | undefined,
    direction: raw.direction as Point | undefined,
    direction2: raw.direction2 as Point | undefined,
    angle_deg: raw.angle_deg as number | undefined,
    center: raw.center as Point | undefined,
    translate: raw.translate as Point | undefined,
    targetFeatureId: raw.targetFeatureId as string | undefined,
  }
  const built = instanceTransforms(step, { crossSketch })
  if ('reason' in built) return invalid(`pattern_entities: ${built.reason}`)
  if (ctx.doc === null || typeof featureId !== 'string') return null
  const plan = planPatternEntities(ctx.doc, step)
  if ('reason' in plan) {
    const message = `pattern_entities: ${plan.reason}`
    return plan.code === 'unknown-target' ? unknownTarget(message) : invalid(message)
  }
  return null
}

// paste_sketch_entities re-validates the clip at the boundary, so a script gets
// the same sentence the editor toast shows rather than a malformed row the
// applier would have to refuse later.
function pasteSketchEntities(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const clip = validateClip(raw.clip)
  if ('reason' in clip) return invalid(clip.reason)
  if (raw.offset !== undefined) {
    const offset = raw.offset
    if (!Array.isArray(offset) || offset.length !== 2 || !offset.every(isFiniteNumber)) {
      return invalid(`offset must be a finite [x, y] point, got ${json(offset)}`)
    }
  }
  const featureId = raw.featureId
  if (ctx.doc === null || typeof featureId !== 'string') return null
  const sketch = sketchOf(ctx.doc, featureId)
  if (sketch === undefined) {
    return unknownTarget('paste_sketch_entities names no sketch feature in this document')
  }
  return null
}

// The bare builtin names resolveSketchPlane accepts. They stay case-sensitive:
// accepting "top" would shadow a user plane whose id is exactly that, so the
// boundary refuses an unmatched spelling with the valid names instead of
// spending a solve on a ref the kernel can only refuse.
const BARE_PLANE_NAMES = ['Front', 'Top', 'Right'] as const

function planeTargetProblem(value: string, ctx: ValueContext, label = 'plane'): string | null {
  // A face query is resolved through the repo after the solve; its predicates
  // cannot be checked here.
  if (value.startsWith('?')) return null
  const name = value.startsWith('@') ? value.slice(1) : value
  if (Object.hasOwn(BUILTIN_PLANES, name)) return null
  if (!value.startsWith('@') && resolveBarePlaneId(name) !== null) return null
  // Without a document only the builtin vocabulary is knowable; a custom plane
  // id may live in the document the caller did not pass.
  if (ctx.doc === null) return null
  const planeIds = (ctx.doc.features ?? [])
    .filter(feature => feature.kind === 'plane')
    .map(feature => String(feature.id))
  if (planeIds.includes(name)) return null
  const valid = [
    ...Object.keys(BUILTIN_PLANES).map(id => `@${id}`),
    ...BARE_PLANE_NAMES,
    ...planeIds
      .filter(id => !BARE_PLANE_NAMES.includes(id as typeof BARE_PLANE_NAMES[number]))
      .filter(id => !Object.hasOwn(BUILTIN_PLANES, id))
      .map(id => `@${id}`),
  ]
  return `${label} ${json(value)} names no plane; use one of ${valid.join(', ')}, or a "?" face query from select `
    + '(bare builtin names are case-sensitive)'
}

// A `{selector}` pick is an authoring aid: the headless drive resolves it
// against the settled solve before this boundary runs, so an object that still
// reaches the value rules is on a surface with no solved body set (the browser
// bridge). Refuse it by name instead of storing the object in the document. A
// malformed grammar is corrected first, with the same shape hint the drive uses.
const UNRESOLVED_SELECTOR =
  'a {selector} pick needs the solved parts; the headless drive resolves it before the step runs, '
  + 'so pass the query string `select` returned instead'

function selectorRefProblem(value: unknown, label: string, kind: SelectKind = 'edge'): string | null {
  if (!isRecord(value)) return `${label} must be {selector: <a select selector>}, got ${json(value)}`
  const keys = Object.keys(value)
  if (keys.length !== 1 || !isRecord(value.selector)) {
    return `${label} must be {selector: <a select selector>} and carry nothing else, got ${json(value)}`
  }
  try {
    validateSelector(value.selector)
  } catch (e) {
    if (e instanceof SelectorError) {
      return `${label}: ${selectorShapeHint(e.message, declaredSelectorKind(value) ?? kind)}`
    }
    throw e
  }
  return `${label}: ${UNRESOLVED_SELECTOR}`
}

function planeRefProblem(plane: unknown, ctx: ValueContext, label = 'plane'): string | null {
  if (isRecord(plane)) return selectorRefProblem(plane, label)
  if (typeof plane !== 'string' || plane.trim().length === 0) {
    return `${label} must be a non-empty plane reference such as "@builtin_plane_front", got ${json(plane)}`
  }
  const problem = refValueProblem(plane, label)
  if (problem !== null) return problem
  return planeTargetProblem(plane, ctx, label)
}

// An empty or whitespace-only plane is the clear: it leaves the sketch
// unplaced until a plane is picked again.
function optionalPlaneProblem(value: unknown, ctx: ValueContext): string | null {
  if (typeof value === 'string' && value.trim().length === 0) return null
  return planeRefProblem(value, ctx)
}

function setFeaturePlane(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const problem = optionalPlaneProblem(raw.plane, ctx)
  return problem === null ? null : invalid(problem)
}

// A feature id an anchor field names must be in the document the step applies
// to; the refusal names it rather than letting the move silently do nothing.
function anchorProblem(raw: RawStep, key: string, ctx: ValueContext): string | null {
  const id = raw[key]
  if (typeof id !== 'string' || id.trim().length === 0) return `${key} must be a feature id, got ${json(id)}`
  if (ctx.doc !== null && !(ctx.doc.features ?? []).some(f => f.id === id)) {
    return `${key} names no feature: ${json(id)} is not in the document`
  }
  return null
}

function reorderFeatures(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const given = ['toIndex', 'before', 'after'].filter(key => raw[key] !== undefined)
  if (given.length !== 1) {
    return invalid(`give exactly one of toIndex, before or after, got ${given.length === 0 ? 'none' : given.join(', ')}`)
  }
  if (given[0] === 'toIndex') {
    const problem = nonNegativeIndexProblem(raw.toIndex, 'toIndex')
    return problem === null ? null : invalid(problem)
  }
  const problem = anchorProblem(raw, given[0], ctx)
  return problem === null ? null : invalid(problem)
}

// The plane definition modes whose `plane` is a parent ref the solve consumes.
// planeDefinitionSchema() allows `plane` on every mode, but three_point, line_angle, the face
// modes and edge_point ignore it, so a stray value there must keep solving
// rather than start being refused. `mid_plane` is the one mode that also reads
// `plane2`, the second parent ref.
const PLANE_PARENT_MODES: ReadonlySet<string> = new Set(['offset', 'mid_plane', 'plane_point', 'origin_rotation'])

// The definition half of the plane ref rule. It reuses `planeRefProblem` so the
// accepted spellings and the non-empty/selector wording stay in one place; the
// definition schema has normally refused a non-string value before this runs.
// A missing mode checks the value anyway: it is consumed the moment a parent
// mode is chosen.
function planeDefinitionParentProblem(definition: RawStep, ctx: ValueContext): string | null {
  const mode = definition.mode
  const hasMode = typeof mode === 'string'
  if (hasMode && !PLANE_PARENT_MODES.has(mode)) return null
  if (definition.plane !== undefined) {
    const problem = planeRefProblem(definition.plane, ctx)
    if (problem !== null) return problem
  }
  // `plane2` is the mid plane's second ref and takes the same vocabulary. A
  // stray value in another mode is ignored the way `plane` is, so only a
  // mid_plane (or a mode-less) definition spends the check on it.
  if (definition.plane2 !== undefined && (!hasMode || mode === 'mid_plane')) {
    return planeRefProblem(definition.plane2, ctx, 'plane2')
  }
  return null
}

function addPlane(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (raw.before !== undefined) {
    const problem = anchorProblem(raw, 'before', ctx)
    if (problem !== null) return invalid(problem)
  }
  const definition = raw.definition
  if (definition === undefined) return null
  if (!isRecord(definition)) return invalid(`definition must be a plane definition object, got ${json(definition)}`)
  // planeDefinitionSchema() is the same schema the saved document is held to, so a mode or
  // ref typo is refused here under the same names.
  const problem = schemaValueProblem(definition, planeDefinitionSchema(), 'definition')
  if (problem !== null) return invalid(problem)
  // The definition schema only knows `plane` is a ref string. Run the plane ref
  // vocabulary on top, so an unknown parent is refused at the step with the
  // valid names instead of surviving to a solve that every offset cascades from.
  const parentProblem = planeDefinitionParentProblem(definition, ctx)
  return parentProblem === null ? null : invalid(parentProblem)
}

function addSketch(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (raw.plane === undefined) return null
  const problem = optionalPlaneProblem(raw.plane, ctx)
  return problem === null ? null : invalid(problem)
}

// The ref fields an empty string clears, for the setter and its inline add in
// one row each. The applier deletes the key on "", but the shared ref rule
// refuses an empty string, so the boundary admits the clear only for the fields
// named here: each one is optional in its kind's schema (clearing a required ref
// would save a document the loader then refuses), and the rules test holds the
// list to that rule. A ref the caller still has to name (a split plane, a
// revolve axis) keeps the refusal. Enum and number fields refuse an empty value
// too, so a blank never silently reverts a field to its default.
const UP_TO: ReadonlySet<string> = new Set(['up_to'])
const HOLE_TARGET: ReadonlySet<string> = new Set(['target'])
export const EMPTY_REF_CLEARS: Readonly<Record<string, ReadonlySet<string>>> = {
  add_extrude: UP_TO,
  set_extrude_field: UP_TO,
  add_hole: HOLE_TARGET,
  set_hole_field: HOLE_TARGET,
}

// Fields whose empty string clears a ref list rather than deleting the key:
// the hole location list is stored as [], and its schema's ref rule would
// refuse "", so the boundary admits the clear here beside the key-deleting
// table. Both tables feed clearsOnEmpty and the published value note.
const HOLE_LOCATIONS: ReadonlySet<string> = new Set(['sketch'])
export const EMPTY_LIST_CLEARS: Readonly<Record<string, ReadonlySet<string>>> = {
  add_hole: HOLE_LOCATIONS,
  set_hole_field: HOLE_LOCATIONS,
}

/** True when an empty string is the documented clear for this (mutation, field).
 *  A setter names the field in `field` and its value in `value`; an inline add
 *  carries the value under the field name, so both read one table. */
function clearsOnEmpty(type: Mutation['type'], field: unknown, value: unknown): boolean {
  if (typeof field !== 'string' || value !== '') return false
  return (EMPTY_REF_CLEARS[type]?.has(field) ?? false) || (EMPTY_LIST_CLEARS[type]?.has(field) ?? false)
}

/** A taper is a number or an expression string; only the numeric form's bound
 *  can be judged here. An expression is evaluated at solve time, where the
 *  kernel applies the same |taper| < 90 rule. */
function taperValueProblem(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'string') return null
  if (!isFiniteNumber(value)) {
    return `${label} must be a finite number or a non-empty expression string, got ${json(value)}`
  }
  if (Math.abs(value) >= 90) return `${label} must satisfy |taper| < 90 degrees, got ${json(value)}`
  return null
}

/** Whether a taper value asks for a draft. An expression may evaluate to 0, but
 *  the drive boundary cannot know that, so it is treated as set. */
function taperIsSet(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return false
  return !(typeof value === 'number' && value === 0)
}

/** A twist is the total angle in degrees; only the numeric form's cap can be
 *  judged here. An expression is evaluated at solve time, where the kernel
 *  applies the same bound. The cap is the loft's section budget, not a full-turn
 *  rule: a screw twists many turns. */
function twistValueProblem(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'string') return null
  if (!isFiniteNumber(value)) {
    return `${label} must be a finite number or a non-empty expression string, got ${json(value)}`
  }
  if (Math.abs(value) > MAX_TWIST_DEG) {
    return `${label} must be within +/-${MAX_TWIST_DEG} degrees, got ${json(value)}`
  }
  return null
}

/** Whether a twist asks for a rotation; an expression is treated as set for the
 *  same reason a taper's is. */
function twistIsSet(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return false
  return !(typeof value === 'number' && value === 0)
}

/** Why an up_to ref cannot be an emboss surface: a datum plane or a sketch
 *  point has no material side. A body face query is left to the kernel, which
 *  can see whether it resolved to a planar body face (allowed) or a datum
 *  plane (refused). */
function upToSurfaceTargetProblem(upTo: unknown, doc: unknown): string | null {
  if (typeof upTo !== 'string' || upTo === '') return null
  if (upTo.startsWith('@builtin_plane_')) {
    return 'a datum plane has no surface to emboss on; pick a part face or use up_to_next'
  }
  if (/^@[^/]+\/[^/]+\/xy$/.test(upTo)) {
    return 'a sketch point has no surface to emboss on; pick a part face or use up_to_next'
  }
  const id = upTo.startsWith('@') ? upTo.slice(1) : upTo
  const features = (doc as { features?: { id?: string; kind?: string }[] } | null)?.features
  const feature = features?.find(entry => entry.id === id)
  if (feature?.kind === 'plane') {
    return 'a construction plane has no surface to emboss on; pick a part face or use up_to_next'
  }
  return null
}

/** True when the stored extrude authored the surface emboss mode. */
function familySurfaceOn(stored: RawStep | null): boolean {
  return stored !== null && stored.up_to_start === 'surface'
}

/** The stored extrude sub-definition of the feature a setter names, or null when
 *  the caller has no document (or the feature is not an extrude). */
function storedExtrudeDef(raw: RawStep, ctx: ValueContext): RawStep | null {
  if (ctx.doc === null) return null
  const feature = (ctx.doc.features ?? []).find(entry => entry.id === raw.featureId)
  if (feature === undefined || feature.kind !== 'extrude') return null
  const sub = (feature as { extrude?: unknown }).extrude
  return isRecord(sub) ? sub : null
}

function addExtrude(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const problem = profileRefProblem(raw.sketchQuery, 'sketchQuery')
  if (problem !== null) return invalid(problem)
  // A through_all cut is sized from the bodies and takes no distance; every
  // other termination reads it, so its absence there is the missing required
  // field rather than a silent default depth.
  if (raw.distance === undefined) {
    if (raw.termination !== 'through_all') {
      return invalid('distance is required unless termination is "through_all"')
    }
  } else if (!isFiniteNumber(raw.distance)) {
    return invalid(`distance must be a finite number, got ${json(raw.distance)}`)
  }
  const taperProblemText = taperValueProblem(raw.taper, 'taper')
  if (taperProblemText !== null) return invalid(taperProblemText)
  if (taperIsSet(raw.taper)) {
    const direction = (raw.direction as string | undefined) ?? 'normal'
    if (direction === 'symmetric') {
      return invalid(
        'add_extrude field "taper": direction symmetric is not supported with a taper; use normal or reverse',
      )
    }
    const termination = (raw.termination as string | undefined) ?? 'blind'
    if (termination === 'up_to' || termination === 'up_to_next' || termination === 'through_all') {
      return invalid(
        `add_extrude field "taper": termination ${termination} is not supported with a taper; use termination blind`,
      )
    }
  }
  const twistProblemText = twistValueProblem(raw.twist, 'twist')
  if (twistProblemText !== null) return invalid(twistProblemText)
  if (twistIsSet(raw.twist)) {
    if (taperIsSet(raw.taper)) {
      return invalid('add_extrude fields "twist" and "taper": twist with taper is not supported')
    }
    const direction = (raw.direction as string | undefined) ?? 'normal'
    if (direction === 'symmetric') {
      return invalid(
        'add_extrude field "twist": direction symmetric is not supported with a twist; use normal or reverse',
      )
    }
    const termination = (raw.termination as string | undefined) ?? 'blind'
    if (termination === 'up_to' || termination === 'up_to_next' || termination === 'through_all') {
      return invalid(
        `add_extrude field "twist": termination ${termination} is not supported with a twist; use termination blind`,
      )
    }
  }
  const upToStart = (raw.up_to_start as string | undefined) ?? 'sketch'
  if (upToStart === 'surface') {
    const termination = (raw.termination as string | undefined) ?? 'blind'
    if (termination !== 'up_to' && termination !== 'up_to_next') {
      return invalid(
        'add_extrude fields "up_to_start" and "termination": up_to_start surface needs termination ' +
          '"up_to" or "up_to_next"',
      )
    }
    const offset = raw.up_to_offset
    if (offset === undefined || offset === null || offset === '' ||
        (typeof offset === 'number' && (offset === 0 || !Number.isFinite(offset)))) {
      return invalid(
        'add_extrude fields "up_to_start" and "up_to_offset": up_to_start surface needs a non-zero, ' +
          'finite up_to_offset (the emboss height)',
      )
    }
    if (raw.direction === 'symmetric') {
      return invalid(
        'add_extrude fields "up_to_start" and "direction": up_to_start surface cannot use direction symmetric',
      )
    }
    const targetProblem = upToSurfaceTargetProblem(raw.up_to, ctx.doc)
    if (targetProblem !== null) {
      return invalid(`add_extrude fields "up_to_start" and "up_to": ${targetProblem}`)
    }
  }
  // through_all sizes its tool from the live bodies, so it is a cut termination:
  // a long additive or intersecting tool is not the operation the term
  // describes. Refused at the boundary so the bad step never touches the
  // document; the kernel refuses it too, while a set_extrude_field termination
  // switch preselects cut through the same side flip. An absent operation is
  // `add`.
  if (raw.termination === 'through_all') {
    const operation = (raw.operation as string | undefined) ?? 'add'
    if (operation !== 'cut') {
      return invalid(
        `add_extrude field "termination": through_all is a cut termination; operation ${json(operation)} ` +
          'cannot use it, set operation: "cut" or use termination: "blind" or "up_to"',
      )
    }
  }
  // Every remaining inline field follows the extrude schema, so a field added
  // there is validated here without a second hand-kept key list. sketchQuery
  // and distance are the two the explicit checks above own.
  for (const field of featureFieldNames('extrude')) {
    if (field === 'sketch' || field === 'distance') continue
    const value = raw[field]
    if (value === undefined || value === null) continue
    if (clearsOnEmpty(raw.type as Mutation['type'], field, value)) continue
    const schema = ctx.fieldSchema('set_extrude_field', field)
    if (schema === null) continue
    const fieldProblem = fieldValueProblem(value, schema, `add_extrude field ${json(field)}`)
    if (fieldProblem !== null) return invalid(fieldProblem)
  }
  return null
}

function addBoolean(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (raw.tools !== undefined) {
    const toolsProblem = stringListProblem(raw.tools, 'tools')
    if (toolsProblem !== null) return invalid(toolsProblem)
  }
  // Every remaining field follows the boolean schema, so keep_tools and
  // clearance need no second hand-kept key list.
  return inlineFeatureFieldsProblem(raw, ctx, 'boolean', 'set_boolean_field')
}

// The pattern and mirror adds carry the same fields their setters set, so each
// present one is held to that field's schema definition, exactly like add_hole:
// an unknown enum spelling or a bad vector is refused at the boundary instead
// of stored and read back as a default. `handled` names a field the caller judges
// itself (the pattern's skip list takes text the JSON schema cannot describe).
function inlineFeatureFieldsProblem(
  raw: RawStep,
  ctx: ValueContext,
  kind: FeatureKind,
  setter: Mutation['type'],
  handled: readonly string[] = [],
): ValueViolation | null {
  for (const field of featureFieldNames(kind)) {
    if (handled.includes(field)) continue
    const value = raw[field]
    // Null is the documented clear, and the applier writes no key for it on an
    // add (a circular array's step_angle is the field the union spells | null).
    if (value === undefined || value === null) continue
    const schema = ctx.fieldSchema(setter, field)
    if (schema === null) continue
    const problem = fieldValueProblem(value, schema, `${raw.type as string} field ${json(field)}`)
    if (problem !== null) return invalid(problem)
  }
  return null
}

function addMirror(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (raw.subject === 'feature') {
    for (const field of ['keep_original', 'merge']) {
      if (raw[field] !== undefined && raw[field] !== null) {
        return invalid(
          `add_mirror field ${json(field)} means nothing on a feature mirror; the source's own add or cut is ` +
            'reapplied mirrored inside the same part, so the original always stays',
        )
      }
    }
  }
  return inlineFeatureFieldsProblem(raw, ctx, 'mirror', 'set_mirror_field')
}

/** The subject of the mirror a setter names, read from the live document.
 *  Absence of both the document and the field means body, the same rule the
 *  kernel reads. */
function storedMirrorSubject(raw: RawStep, ctx: ValueContext): 'body' | 'feature' {
  if (ctx.doc === null) return 'body'
  const feature = (ctx.doc.features ?? []).find(entry => entry.id === raw.featureId)
  if (feature === undefined || feature.kind !== 'mirror') return 'body'
  return mirrorSubject(feature.mirror)
}

/** The two whole-body flags a feature mirror refuses by name. Their value is
 *  well-formed either way, so the schema check alone cannot catch them. */
function setMirrorField(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const field = raw.field
  if ((field === 'keep_original' || field === 'merge') && storedMirrorSubject(raw, ctx) === 'feature') {
    return invalid(
      `set_mirror_field field ${json(field)} means nothing on feature mirror ${json(raw.featureId)}; ` +
        "a feature mirror reapplies the source's own add or cut, so the original always stays",
    )
  }
  return fieldValue(raw, ctx)
}

// The pattern count is the one number with a rule the JSON schema cannot carry:
// it includes the source's own slot. The same rule lives in persistence/docSchema
// (loader), utils/yamlMutations (writers) and the kernel, so a value one path
// accepts never fails another. Count 1 is legal there too (a quiet no-op, unless
// a Part-subject `target_body` names a distinct part, where the source alone
// still fuses into it).
type PatternCountField = 'count' | 'count_2'

/** Skip Instances accepts the stored list or the editor text. Either way the
 *  parser's own sentence is the refusal, so the drive and the field agree on
 *  what is wrong with `3-5` or `0`. */
function patternSkipProblem(value: unknown, label: string): ValueViolation | null {
  const parsed = skipValue(value)
  return 'error' in parsed ? invalid(`${label} ${parsed.error}`) : null
}

function patternCountProblem(
  field: PatternCountField,
  value: unknown,
  sibling: unknown,
  label: string,
): string | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const other = typeof sibling === 'number' || typeof sibling === 'string' ? sibling : null
  const problem = arrayCountProblem(field, value, other)
  return problem === null ? null : `${label} ${problem}`
}

/** The pattern sub-definition a setter names, or null when the caller has no
 *  document (or the feature is not that pattern kind). The kind names its own
 *  sub-dict, so all four patterns are read by one lookup. */
function storedPatternDef(raw: RawStep, ctx: ValueContext, kind: PatternKind): RawStep | null {
  if (ctx.doc === null) return null
  const feature = (ctx.doc.features ?? []).find(entry => entry.id === raw.featureId)
  if (feature === undefined || feature.kind !== kind) return null
  return patternSubOf(feature)
}

/** A one-dimensional pattern has no grid, so a `i:j` cell addresses nothing and
 *  is refused rather than stored as a permanently stale entry. `feature` names
 *  the kind in the sentence, since the circular, curve and instance patterns all
 *  read this rule. */
function wholeIndexSkipProblem(
  value: unknown,
  label: string,
  feature = 'a circular pattern',
): ValueViolation | null {
  const parsed = skipValue(value)
  if ('error' in parsed) return invalid(`${label} ${parsed.error}`)
  if (parsed.skip.some((entry) => Array.isArray(entry))) {
    return invalid(`${label} must be whole instance numbers; ${feature} has no grid cells`)
  }
  return null
}

function circularSkipProblem(value: unknown, label: string): ValueViolation | null {
  return wholeIndexSkipProblem(value, label)
}

/** The pitch a direction mode does not read, refused by name: a mode hides its
 *  own spacing field, so setting the other one would store a value the kernel
 *  ignores and read as accepted. The table is per direction, so both pitch
 *  spellings ask it about `pitch` and the sentence names the authored one. */
function unreadPitchProblem(mode: unknown, field: 'pitch' | 'pitch_2', label: string): ValueViolation | null {
  const resolved = linearDirectionModeOf(mode)
  if (unreadDirectionFieldProblem(resolved, 'pitch') === null) return null
  return invalid(`${label}: ${field} is not read in ${resolved} mode`)
}

/** Cut is an instance-pattern body option; the other patterns keep Add and New. */
function patternCutProblem(value: unknown, label: string): ValueViolation | null {
  if (value !== 'cut') return null
  return invalid(`${label}: operation "cut" is only supported by an instance pattern; use "add" or "new"`)
}

function addLinearPattern(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const cutProblem = patternCutProblem(raw.operation, `add_linear_pattern field ${json('operation')}`)
  if (cutProblem !== null) return cutProblem
  const generic = inlineFeatureFieldsProblem(raw, ctx, 'linear_pattern', 'set_linear_pattern_field', ['skip'])
  if (generic !== null) return generic
  if (raw.skip !== undefined && raw.skip !== null) {
    const skipProblem = patternSkipProblem(raw.skip, `add_linear_pattern field ${json('skip')}`)
    if (skipProblem !== null) return skipProblem
  }
  for (const [modeKey, pitchKey] of [
    ['direction_mode', 'pitch'], ['direction_2_mode', 'pitch_2'],
  ] as const) {
    if (raw[pitchKey] === undefined) continue
    const problem = unreadPitchProblem(raw[modeKey], pitchKey, `add_linear_pattern field ${json(pitchKey)}`)
    if (problem !== null) return problem
  }
  // Judge each inline count against its sibling in the same payload, so the
  // cells cap is refused before the applier would seed the missing axis.
  for (const field of ['count', 'count_2'] as const) {
    if (raw[field] === undefined) continue
    const sibling = field === 'count' ? raw.count_2 : raw.count
    const problem = patternCountProblem(field, raw[field], sibling, `add_linear_pattern field ${json(field)}`)
    if (problem !== null) return invalid(problem)
  }
  return null
}

function addCircularPattern(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const cutProblem = patternCutProblem(raw.operation, `add_circular_pattern field ${json('operation')}`)
  if (cutProblem !== null) return cutProblem
  const generic = inlineFeatureFieldsProblem(raw, ctx, 'circular_pattern', 'set_circular_pattern_field', ['skip'])
  if (generic !== null) return generic
  if (raw.skip !== undefined && raw.skip !== null) {
    const skipProblem = circularSkipProblem(raw.skip, `add_circular_pattern field ${json('skip')}`)
    if (skipProblem !== null) return skipProblem
  }
  if (raw.count !== undefined) {
    const problem = patternCountProblem('count', raw.count, null, `add_circular_pattern field ${json('count')}`)
    if (problem !== null) return invalid(problem)
  }
  return null
}

// A setter changes one count, so the other axis count comes from the stored
// pattern and the pair is judged as the document would land. The skip field
// takes text the schema cannot describe, so it is parsed here instead.
function setLinearPatternField(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const field = raw.field
  if (field === 'skip') {
    if (raw.value === null || raw.value === undefined) return null
    return patternSkipProblem(raw.value, `set_linear_pattern_field field ${json(field)}`)
  }
  if (field === 'operation') {
    const cutProblem = patternCutProblem(raw.value, `set_linear_pattern_field field ${json(field)}`)
    if (cutProblem !== null) return cutProblem
  }
  const generic = fieldValue(raw, ctx)
  if (generic !== null) return generic
  if (field === 'pitch' || field === 'pitch_2') {
    const stored = storedPatternDef(raw, ctx, 'linear_pattern')
    const modeKey = field === 'pitch' ? 'direction_mode' : 'direction_2_mode'
    return unreadPitchProblem(stored?.[modeKey], field, `set_linear_pattern_field field ${json(field)}`)
  }
  if (typeof field !== 'string' || (field !== 'count' && field !== 'count_2')) return null
  const stored = storedPatternDef(raw, ctx, 'linear_pattern')
  const siblingKey = field === 'count' ? 'count_2' : 'count'
  const problem = patternCountProblem(field, raw.value, stored?.[siblingKey], `set_linear_pattern_field field ${json(field)}`)
  return problem === null ? null : invalid(problem)
}

function setCircularPatternField(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const field = raw.field
  if (field === 'skip') {
    if (raw.value === null || raw.value === undefined) return null
    return circularSkipProblem(raw.value, `set_circular_pattern_field field ${json(field)}`)
  }
  if (field === 'operation') {
    const cutProblem = patternCutProblem(raw.value, `set_circular_pattern_field field ${json(field)}`)
    if (cutProblem !== null) return cutProblem
  }
  const generic = fieldValue(raw, ctx)
  if (generic !== null) return generic
  if (typeof field !== 'string' || field !== 'count') return null
  const problem = patternCountProblem('count', raw.value, null, `set_circular_pattern_field field ${json(field)}`)
  return problem === null ? null : invalid(problem)
}

/**
 * The two fields whose meaning depends on a sibling. `distance` is read only in
 * distance mode and `normal_ref` only in normal_to, so a value set outside its
 * mode would be stored and silently ignored; the boundary refuses it by naming
 * the field that would make it live.
 */
function curvePatternModeProblem(
  field: string,
  spacing: unknown,
  orientation: unknown,
  label: string,
): ValueViolation | null {
  if (field === 'distance' && spacing !== 'distance') {
    return invalid(`${label} is read only when spacing is "distance"; this pattern is spaced "${String(spacing ?? 'equal')}"`)
  }
  if (field === 'normal_ref' && orientation !== 'normal_to') {
    return invalid(`${label} is read only when orientation is "normal_to"; this pattern is oriented "${String(orientation ?? 'tangent')}"`)
  }
  return null
}

function addCurvePattern(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const cutProblem = patternCutProblem(raw.operation, `add_curve_pattern field ${json('operation')}`)
  if (cutProblem !== null) return cutProblem
  const generic = inlineFeatureFieldsProblem(raw, ctx, 'curve_pattern', 'set_curve_pattern_field', ['skip'])
  if (generic !== null) return generic
  if (raw.skip !== undefined && raw.skip !== null) {
    const skipProblem = circularSkipProblem(raw.skip, `add_curve_pattern field ${json('skip')}`)
    if (skipProblem !== null) return skipProblem
  }
  if (raw.count !== undefined) {
    const problem = patternCountProblem('count', raw.count, null, `add_curve_pattern field ${json('count')}`)
    if (problem !== null) return invalid(problem)
  }
  for (const field of ['distance', 'normal_ref'] as const) {
    if (raw[field] === undefined || raw[field] === null) continue
    const mode = curvePatternModeProblem(field, raw.spacing, raw.orientation, `add_curve_pattern field ${json(field)}`)
    if (mode !== null) return mode
  }
  return null
}

function setCurvePatternField(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const field = raw.field
  if (field === 'skip') {
    if (raw.value === null || raw.value === undefined) return null
    return circularSkipProblem(raw.value, `set_curve_pattern_field field ${json(field)}`)
  }
  if (field === 'operation') {
    const cutProblem = patternCutProblem(raw.value, `set_curve_pattern_field field ${json(field)}`)
    if (cutProblem !== null) return cutProblem
  }
  const generic = fieldValue(raw, ctx)
  if (generic !== null) return generic
  if (typeof field !== 'string') return null
  const stored = storedPatternDef(raw, ctx, 'curve_pattern')
  if (field === 'count') {
    const problem = patternCountProblem('count', raw.value, null, `set_curve_pattern_field field ${json(field)}`)
    return problem === null ? null : invalid(problem)
  }
  if ((field === 'distance' || field === 'normal_ref') && raw.value !== null) {
    // The stored sibling says what the mode will be; a null clear is always legal.
    return curvePatternModeProblem(field, stored?.spacing, stored?.orientation, `set_curve_pattern_field field ${json(field)}`)
  }
  return null
}

function instanceRefProblem(value: unknown, field: string): ValueViolation | null {
  if (value === undefined || value === null || value === '') return null
  const problem = pickQueryProblem(value, field)
  return problem === null ? null : invalid(problem)
}

function instanceTargetsProblem(value: unknown): ValueViolation | null {
  if (value === undefined || value === null) return null
  const list = pickListProblem(value, 'targets', 'pick')
  if (list !== null) return invalid(list)
  for (let i = 0; i < (value as string[]).length; i++) {
    const problem = pickQueryProblem((value as string[])[i], `targets[${i}]`)
    if (problem !== null) return invalid(problem)
  }
  return null
}

/** Cut subtracts the copies from a target part, so the body-subject cut names
 *  one; the reducer and loader refuse the same missing or empty target. */
function instanceCutTargetProblem(
  subject: unknown,
  operation: unknown,
  target: unknown,
  label: string,
): ValueViolation | null {
  if (subject === 'feature' || operation !== 'cut') return null
  if (typeof target === 'string' && target.trim() !== '') return null
  return invalid(`${label} requires a non-empty target_body naming the target part when operation is cut`)
}

function addInstancePattern(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const generic = inlineFeatureFieldsProblem(raw, ctx, 'instance_pattern', 'set_instance_pattern_field', ['skip', 'targets'])
  if (generic !== null) return generic
  const cutProblem = instanceCutTargetProblem(
    raw.subject ?? 'body', raw.operation, raw.target_body, 'add_instance_pattern',
  )
  if (cutProblem !== null) return cutProblem
  if (raw.skip !== undefined && raw.skip !== null) {
    const skipProblem = wholeIndexSkipProblem(raw.skip, `add_instance_pattern field ${json('skip')}`, 'an instance pattern')
    if (skipProblem !== null) return skipProblem
  }
  // The retired `sketch` key is still a ref for one release; the applier folds
  // it into the leading target, so carrying both keys is no longer a refusal.
  const ref = instanceRefProblem(raw.sketch, 'sketch')
  if (ref !== null) return ref
  const reference = instanceRefProblem(raw.reference, 'reference')
  if (reference !== null) return reference
  return instanceTargetsProblem(raw.targets)
}

function setInstancePatternField(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const field = raw.field
  if (field === 'skip') {
    if (raw.value === null || raw.value === undefined) return null
    return wholeIndexSkipProblem(raw.value, `set_instance_pattern_field field ${json(field)}`, 'an instance pattern')
  }
  const generic = fieldValue(raw, ctx)
  if (generic !== null) return generic
  if (typeof field !== 'string') return null
  if (field === 'sketch' || field === 'reference') {
    const ref = instanceRefProblem(raw.value, field)
    if (ref !== null) return ref
  }
  if (field === 'targets') return instanceTargetsProblem(raw.value)
  const stored = storedPatternDef(raw, ctx, 'instance_pattern')
  const proposed = (key: string): unknown => (field === key ? raw.value : stored?.[key])
  const cutProblem = instanceCutTargetProblem(
    proposed('subject') ?? 'body', proposed('operation') ?? 'add', proposed('target_body'),
    `set_instance_pattern_field field ${json(field)}`,
  )
  if (cutProblem !== null) return cutProblem
  return null
}

function addDerivePart(raw: RawStep, _ctx: ValueContext): ValueViolation | null {
  const source = raw.source
  if (typeof source !== 'string' || source.trim().length === 0) {
    return invalid(`add_derive_part source must be a non-empty part document id, got ${json(source)}`)
  }
  for (const field of ['operation', 'target_body'] as const) {
    if (raw[field] !== undefined && raw[field] !== null) {
      return invalid(
        `add_derive_part field ${json(field)} is not accepted: a derive is always new and never names an operation or target part`,
      )
    }
  }
  for (const field of ['targets', 'orientation', 'rotation', 'flip'] as const) {
    if (raw[field] !== undefined && raw[field] !== null) {
      return invalid(
        `add_derive_part field ${json(field)} is not accepted: a derive makes one copy at the host origin, and Instance Pattern places copies`,
      )
    }
  }
  return null
}

function setDeriveSource(raw: RawStep): ValueViolation | null {
  const source = raw.source
  if (typeof source !== 'string' || source.trim().length === 0) {
    return invalid(`set_derive_source source must be a non-empty part document id, got ${json(source)}`)
  }
  return null
}

/** The retired alias keeps its old value rule for one release: the body is
 *  translated through the loader's split, so an old caller keeps the verdict it
 *  always got. */
function addPattern(raw: RawStep): ValueViolation | null {
  const generic = inlinePatternAliasFieldsProblem(raw)
  if (generic !== null) return generic
  if (raw.skip !== undefined && raw.skip !== null) {
    const skipProblem = patternSkipProblem(raw.skip, `add_pattern field ${json('skip')}`)
    if (skipProblem !== null) return skipProblem
  }
  for (const field of ['count', 'count_x', 'count_y'] as const) {
    if (raw[field] === undefined) continue
    const sibling = field === 'count_x' ? raw.count_y : field === 'count_y' ? raw.count_x : undefined
    const problem = legacyPatternCountProblem(field, raw[field], sibling, `add_pattern field ${json(field)}`)
    if (problem !== null) return invalid(problem)
  }
  return null
}

// The retired row's inline keys are the legacy spelling, which no kind schema
// lists any more; each is held to the value rule it had.
function inlinePatternAliasFieldsProblem(raw: RawStep): ValueViolation | null {
  for (const field of LEGACY_PATTERN_ALIAS_FIELDS) {
    const value = raw[field]
    if (value === undefined || value === null) continue
    if (field === 'mode' && value !== 'linear' && value !== 'rectangular' && value !== 'circular') {
      return invalid(`add_pattern field "mode" must be one of "linear", "rectangular", "circular", got ${json(value)}`)
    }
    if (field === 'subject' && value !== 'body' && value !== 'feature') {
      return invalid(`add_pattern field "subject" must be "body" or "feature", got ${json(value)}`)
    }
    if (field === 'operation' && value !== 'add' && value !== 'new') {
      return invalid(`add_pattern field "operation" must be "add" or "new", got ${json(value)}`)
    }
    if (field === 'axis' || field === 'source_body' || field === 'target_body') {
      const problem = pickQueryProblem(value, field)
      if (problem !== null) return invalid(problem)
    }
  }
  const sourceList = raw.source_features
  if (sourceList === undefined) return null
  const problem = stringListProblem(sourceList, 'source_features')
  return problem === null ? null : invalid(problem)
}

const LEGACY_PATTERN_ALIAS_FIELDS = [
  'mode', 'subject', 'operation', 'source_body', 'target_body', 'axis',
] as const

function legacyPatternCountProblem(
  field: 'count' | 'count_x' | 'count_y',
  value: unknown,
  sibling: unknown,
  label: string,
): string | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const problem = arrayCountProblem('count', value)
  if (problem !== null) return `${label} ${problem}`
  if (field === 'count') return null
  const resolved = typeof value === 'string' ? evalExpr(value) : value
  const other = typeof sibling === 'string' ? evalExpr(sibling) : sibling
  if (typeof resolved === 'number' && Number.isFinite(resolved)
    && typeof other === 'number' && Number.isFinite(other)
    && resolved * other > MAX_ARRAY_CELLS) {
    return `${label} count_x x count_y is ${resolved * other}, the limit is ${MAX_ARRAY_CELLS}`
  }
  return null
}

function addRevolve(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const problem = profileRefProblem(raw.sketchQuery, 'sketchQuery')
  if (problem !== null) return invalid(problem)
  const angleProblem = revolveAngleProblem(raw.angle, 'angle')
  if (angleProblem !== null) return invalid(angleProblem)
  // The axis is a stored pick, not a default, so a malformed ref used to reach
  // the solver and fail there. Refuse it at the boundary with the accepted form.
  const axis = raw.axis
  if (typeof axis !== 'string' || axis.trim().length === 0) {
    return invalid(
      'axis must be a non-empty pick such as "@<sketchId>/<entityId>" or an edge, circle, cylinder face or plane query from `select`, '
      + 'got ' + json(axis),
    )
  }
  const axisProblem = refValueProblem(axis, 'axis')
  if (axisProblem !== null) return invalid(axisProblem)
  return inlineFeatureFieldsProblem(raw, ctx, 'revolve', 'set_revolve_field')
}

function addSweep(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const sketchProblem = profileRefProblem(raw.sketchQuery, 'sketchQuery')
  if (sketchProblem !== null) return invalid(sketchProblem)
  const pathProblem = profileRefProblem(raw.pathQuery, 'pathQuery')
  if (pathProblem !== null) return invalid(pathProblem)
  return inlineFeatureFieldsProblem(raw, ctx, 'sweep', 'set_sweep_field')
}

// A wrap's target is a stored pick, not a default; it may be omitted (the solve
// then soft fails by name), but a present one must be a usable ref. The height
// is a positive magnitude: add/cut, not its sign, says which way it goes.
function addWrap(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const problem = profileRefProblem(raw.sketchQuery, 'sketchQuery')
  if (problem !== null) return invalid(problem)
  if (raw.target !== undefined) {
    if (typeof raw.target !== 'string' || raw.target.trim().length === 0) {
      return invalid('target must be a non-empty face pick, a face query from `select` or `@<partId>/face/<n>`, got ' + json(raw.target))
    }
    const targetProblem = refValueProblem(raw.target, 'target')
    if (targetProblem !== null) return invalid(targetProblem)
  }
  if (raw.height !== undefined) {
    const heightProblem = wrapHeightProblem(raw.height, 'height')
    if (heightProblem !== null) return invalid(heightProblem)
  }
  return inlineFeatureFieldsProblem(raw, ctx, 'wrap', 'set_wrap_field')
}

function wrapHeightProblem(value: unknown, label: string): string | null {
  const problem = positiveScalarProblem(value, label)
  return problem === null
    ? null
    : `${problem}; a wrap height is a positive magnitude, operation add raises it and cut sinks it`
}

function setWrapField(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const generic = fieldValue(raw, ctx)
  if (generic !== null) return generic
  if (raw.field === 'height') {
    const problem = wrapHeightProblem(raw.value, 'set_wrap_field height')
    return problem === null ? null : invalid(problem)
  }
  return null
}

/** The stored transform sub-definition a setter names, or null when the
 *  caller has no document, or the feature is not a transform. */
function storedTransformDef(raw: RawStep, ctx: ValueContext): RawStep | null {
  if (ctx.doc === null) return null
  const feature = (ctx.doc.features ?? []).find(entry => entry.id === raw.featureId)
  if (feature === undefined || feature.kind !== 'transform') return null
  return (feature as { transform?: RawStep }).transform ?? {}
}

/** The translation field a kind does not read, refused by name: the kind hides
 *  its own rows, so storing another kind's value would read as accepted while
 *  the kernel ignores it. Rotation and scale sit outside the table. */
function unreadTransformProblem(kind: TransformTranslationKind, field: string, label: string): ValueViolation | null {
  const problem = unreadTransformFieldProblem(kind, field)
  return problem === null ? null : invalid(`${label}: ${problem}`)
}

function transformDistanceProblem(value: unknown, label: string): ValueViolation | null {
  if (typeof value === 'number' && Number.isFinite(value) && value < 0) {
    return invalid(`${label} must be 0 or more, got ${json(value)}`)
  }
  return null
}

function addTransform(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const generic = inlineFeatureFieldsProblem(raw, ctx, 'transform', 'set_transform_field')
  if (generic !== null) return generic
  const kind = transformTranslationKindOf(raw)
  for (const field of TRANSFORM_TRANSLATION_FIELDS) {
    if (!(field in raw) || raw[field] === undefined || raw[field] === null) continue
    const problem = unreadTransformProblem(kind, field, `add_transform field ${json(field)}`)
    if (problem !== null) return problem
  }
  if (raw.distance !== undefined && raw.distance !== null) {
    return transformDistanceProblem(raw.distance, 'add_transform field "distance"')
  }
  return null
}

function setTransformField(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const generic = fieldValue(raw, ctx)
  if (generic !== null) return generic
  const field = raw.field
  if (typeof field !== 'string' || !isTransformTranslationField(field)) return null
  if (field === 'distance' && raw.value !== null && raw.value !== undefined) {
    const problem = transformDistanceProblem(raw.value, 'set_transform_field field "distance"')
    if (problem !== null) return problem
  }
  // A null clear is the documented way to remove an optional field, so it is
  // allowed even when the active kind does not read that field.
  if (raw.value === null || raw.value === undefined) return null
  const stored = storedTransformDef(raw, ctx)
  if (stored === null) return null
  const kind = transformTranslationKindOf(stored)
  return unreadTransformProblem(kind, field, `set_transform_field field ${json(field)}`)
}

function addImportStep(raw: RawStep): ValueViolation | null {
  const fileId = raw.fileId
  if (typeof fileId !== 'string' || fileId.trim().length === 0) {
    return invalid(`fileId must be a non-empty files registry id, got ${json(fileId)}`)
  }
  return null
}

// The DXF parser is the file contract, so the drive boundary runs it here as
// well: an unsupported or malformed file is a named step failure before the
// session sees it, not a silently empty import. The import takes exactly one
// of an inline `content` and a `file` id; the id is checked against the run's
// files map here, and the headless runner decodes and parses it before the
// session so the journal stores the text rather than the id.
function importDxf(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const featureId = raw.featureId
  if (typeof featureId !== 'string' || featureId.length === 0) {
    return invalid(`featureId must name the sketch the imported entities land in, got ${json(featureId)}`)
  }
  const layers = raw.layers
  if (layers !== undefined) {
    // The parser matches the names case-insensitively, so the shape check here
    // only has to refuse an empty filter or a non-name entry by name.
    if (!Array.isArray(layers)) {
      return invalid(`layers must be a list of layer names, got ${json(layers)}`)
    }
    if (layers.length === 0) {
      return invalid('layers must name at least one layer; omit it to import every layer')
    }
    for (let i = 0; i < layers.length; i++) {
      if (typeof layers[i] !== 'string' || (layers[i] as string).trim().length === 0) {
        return invalid(`layers[${i}] must be a non-empty layer name, got ${json(layers[i])}`)
      }
    }
  }
  const hasContent = raw.content !== undefined
  const hasFile = raw.file !== undefined
  if (raw.group !== undefined && typeof raw.group !== 'boolean') {
    return invalid(`group must be a boolean (false imports plain entities), got ${json(raw.group)}`)
  }
  if (hasContent && hasFile) return invalid('import_dxf takes exactly one of content or file')
  if (!hasContent && !hasFile) {
    return invalid(
      'import_dxf takes content (the DXF text inline) or file (the id of a DXF entry in the run call\'s '
      + 'files map); got neither',
    )
  }
  if (hasFile) {
    const file = raw.file
    if (typeof file !== 'string' || file.trim().length === 0) {
      return invalid(`file must be a non-empty files id, got ${json(file)}`)
    }
    if (ctx.fileIds === undefined || ctx.fileIds === null) {
      return invalid(
        `import_dxf file ${json(file)} needs the run's files map; pass the bytes with the run call's `
        + 'files argument',
      )
    }
    if (!ctx.fileIds.has(file)) {
      const available = [...ctx.fileIds].sort()
      return unknownTarget(
        `import_dxf file ${json(file)} is not in this call's files map; available: `
        + `${available.join(', ') || 'none'}. Pass its bytes with the run call's files argument.`,
      )
    }
  } else if (typeof raw.content !== 'string' || raw.content.trim().length === 0) {
    return invalid(`content must be the DXF file text, got ${json(raw.content ?? null)}`)
  }
  if (ctx.doc !== null && sketchOf(ctx.doc, featureId) === undefined) {
    return unknownTarget('import_dxf names no sketch feature in this document')
  }
  // A `file` is parsed by the runner after it decodes the bytes; an inline
  // `content` is parsed here so both spellings refuse the same way, including
  // an unknown layer name against the file's own layer map.
  if (!hasFile) {
    try {
      parseDxfProfile(raw.content as string, lengthUnitOf(ctx.doc?.length_unit), {
        layers: layers as string[] | undefined,
      })
    } catch (e) {
      if (e instanceof DxfImportError) return invalid(e.message)
      throw e
    }
  }
  return null
}

// The writer's plan owns the text contract (characters, size, the step and
// sketch caps, a run that draws nothing), so the drive runs the same plan the
// applier does; only the sketch lookup is the boundary's own, so a missing
// sketch is an unknown target rather than a silent no-op. Without the live doc
// the field shape is all that can be judged.
function addText(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const featureId = raw.featureId
  if (typeof featureId !== 'string' || featureId.length === 0) {
    return invalid(`featureId must name the sketch the text lands in, got ${json(featureId)}`)
  }
  const problem = textFieldsProblem(raw)
  if (problem !== null) return invalid(`add_text: ${problem}`)
  if (ctx.doc === null) return null
  const sketch = sketchOf(ctx.doc, featureId)
  if (sketch === undefined) return unknownTarget('add_text names no sketch feature in this document')
  // textFieldsProblem has checked every field's shape, so these narrowings hold.
  const fields: AddTextFields = {
    text: raw.text as string,
    origin: raw.origin as Point | undefined,
    size: raw.size as number | undefined,
    angle: raw.angle as number | undefined,
    align: raw.align as AddTextFields['align'],
  }
  const plan = planAddText(fields, sketch.entities?.length ?? 0)
  return 'reason' in plan ? invalid(`add_text: ${plan.reason}`) : null
}

function addFillet(raw: RawStep): ValueViolation | null {
  if (raw.edges !== undefined) {
    const edgesProblem = pickListProblem(raw.edges, 'edges', 'edge')
    if (edgesProblem !== null) return invalid(edgesProblem)
  }
  const radius = raw.radius
  if (radius === undefined) return null
  if (typeof radius === 'string') {
    if (radius.trim().length === 0) {
      return invalid(`radius must be a positive number or a non-empty expression string, got ${json(radius)}`)
    }
    return null
  }
  const radiusProblem = positiveNumberProblem(radius, 'radius')
  return radiusProblem === null ? null : invalid(radiusProblem)
}

// A number-or-expression field a bulk add carries: the number is a positive
// magnitude, the string is a non-empty expression resolved after the solve.
function positiveScalarProblem(value: unknown, label: string): string | null {
  if (typeof value === 'string') {
    return value.trim().length === 0
      ? `${label} must be a positive number or a non-empty expression string, got ${json(value)}`
      : null
  }
  return positiveNumberProblem(value, label)
}

const CHAMFER_KINDS = ['distance', 'two_distance', 'angle_distance'] as const

function addChamfer(raw: RawStep): ValueViolation | null {
  if (raw.edges !== undefined) {
    const edgesProblem = pickListProblem(raw.edges, 'edges', 'edge')
    if (edgesProblem !== null) return invalid(edgesProblem)
  }
  if (raw.kind !== undefined) {
    if (typeof raw.kind !== 'string' || !(CHAMFER_KINDS as readonly string[]).includes(raw.kind)) {
      return invalid(`kind must be one of ${CHAMFER_KINDS.join(', ')}, got ${json(raw.kind)}`)
    }
  }
  if (raw.distance !== undefined) {
    const distanceProblem = positiveScalarProblem(raw.distance, 'distance')
    if (distanceProblem !== null) return invalid(distanceProblem)
  }
  if (raw.distance2 !== undefined) {
    const distance2Problem = positiveScalarProblem(raw.distance2, 'distance2')
    if (distance2Problem !== null) return invalid(distance2Problem)
  }
  if (raw.angle !== undefined) {
    const angleProblem = positiveScalarProblem(raw.angle, 'angle')
    if (angleProblem !== null) return invalid(angleProblem)
  }
  if (raw.reverse !== undefined && typeof raw.reverse !== 'boolean') {
    return invalid(`reverse must be a boolean, got ${json(raw.reverse)}`)
  }
  return null
}

// Each pick entry is a query string or a selector the drive resolves. A string
// is checked like any other reference list; a selector that survives to here is
// on a surface with no solved bodies, so name that. The noun keeps the refusal
// specific to the field's element kind; `pick` is the instance pattern's target
// list, whose entries range over every kind.
function pickListProblem(value: unknown, label: string, noun: 'face' | 'edge' | 'vertex' | 'pick'): string | null {
  if (!Array.isArray(value)) {
    return `${label} must be a list of ${noun} queries or {selector} entries, got ${json(value)}`
  }
  for (let i = 0; i < value.length; i++) {
    const entry = value[i]
    if (isRecord(entry)) {
      const problem = selectorRefProblem(entry, `${label}[${i}]`, noun === 'pick' ? 'edge' : noun)
      if (problem !== null) return problem
      continue
    }
    if (typeof entry !== 'string') {
      return `${label}[${i}] must be a ${noun} query or {selector: <a select selector>}, got ${json(entry)}`
    }
    if (entry.trim().length === 0) return `${label}[${i}] must be a non-empty reference, got ${json(entry)}`
  }
  return null
}

function addShell(raw: RawStep): ValueViolation | null {
  if (raw.faces !== undefined) {
    const facesProblem = pickListProblem(raw.faces, 'faces', 'face')
    if (facesProblem !== null) return invalid(facesProblem)
  }
  if (raw.thickness !== undefined) {
    const thicknessProblem = positiveScalarProblem(raw.thickness, 'thickness')
    if (thicknessProblem !== null) return invalid(thicknessProblem)
  }
  if (raw.direction !== undefined && raw.direction !== 'inward' && raw.direction !== 'outward') {
    return invalid(`direction must be "inward" or "outward", got ${json(raw.direction)}`)
  }
  if (raw.join !== undefined && raw.join !== 'sharp' && raw.join !== 'arc') {
    return invalid(`join must be "sharp" or "arc", got ${json(raw.join)}`)
  }
  return null
}

function addDeleteFace(raw: RawStep): ValueViolation | null {
  if (raw.faces === undefined) return null
  const problem = pickListProblem(raw.faces, 'faces', 'face')
  return problem === null ? null : invalid(problem)
}

function addDeletePart(raw: RawStep): ValueViolation | null {
  if (raw.bodies === undefined) return null
  const problem = stringListProblem(raw.bodies, 'bodies')
  return problem === null ? null : invalid(problem)
}

// A move-face pick list is the same face list a delete-face row holds, so each
// entry takes the query string or the selector the drive resolves. `distance`
// follows the setter schema.
function addMoveFace(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (raw.faces !== undefined) {
    const problem = pickListProblem(raw.faces, 'add_move_face field "faces"', 'face')
    if (problem !== null) return invalid(problem)
  }
  return inlineFeatureFieldsProblem(raw, ctx, 'move_face', 'set_move_face_field', ['faces'])
}

function addVariable(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  return inlineFeatureFieldsProblem(raw, ctx, 'variable', 'set_variable_field')
}

// The fixed face may be a query string or a `{selector}` the drive resolves
// before the applier runs, exactly like the other face picks; the rest of the
// fields ride the schema the setter reads.
function addSheetMetalStart(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const face = raw.fixed_face
  if (face !== undefined && face !== null) {
    const problem = isRecord(face)
      ? selectorRefProblem(face, 'fixed_face', 'face')
      : typeof face !== 'string' ? `fixed_face must be a face query or {selector}, got ${json(face)}`
        : refValueProblem(face, 'fixed_face')
    if (problem !== null) return invalid(problem)
  }
  return inlineFeatureFieldsProblem(
    raw, ctx, 'sheet_metal_start', 'set_sheet_metal_start_field', ['fixed_face'],
  )
}

// The edge picks take the query string or a `{selector}` the drive resolves;
// the rest ride the schema the setter reads, so an unknown enum spelling is
// refused at the boundary on both paths.
function addSheetEdgeFlange(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (raw.edges !== undefined) {
    const problem = pickListProblem(raw.edges, 'edges', 'edge')
    if (problem !== null) return invalid(problem)
  }
  return inlineFeatureFieldsProblem(
    raw, ctx, 'sheet_edge_flange', 'set_sheet_edge_flange_field', ['edges'],
  )
}

function addSheetBend(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const line = raw.line
  if (line !== undefined && line !== null) {
    const problem = isRecord(line)
      ? selectorRefProblem(line, 'line', 'edge')
      : typeof line !== 'string' ? `line must be a sketch line query or {selector}, got ${json(line)}`
        : refValueProblem(line, 'line')
    if (problem !== null) return invalid(problem)
  }
  return inlineFeatureFieldsProblem(
    raw, ctx, 'sheet_bend', 'set_sheet_bend_field', ['line'],
  )
}

function addSheetMetalEnd(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const start = raw.start
  if (start !== undefined && start !== null) {
    const problem = typeof start !== 'string'
      ? `start must be a feature reference, got ${json(start)}`
      : refValueProblem(start, 'start')
    if (problem !== null) return invalid(problem)
  }
  const result = raw.result
  if (result !== undefined && result !== 'bent' && result !== 'flat') {
    return invalid(`result must be "bent" or "flat", got ${json(result)}`)
  }
  return inlineFeatureFieldsProblem(raw, ctx, 'sheet_metal_end', 'set_sheet_metal_end_field')
}

function setSheetView(raw: RawStep): ValueViolation | null {
  const view = raw.view
  return view === 'folded' || view === 'flat'
    ? null
    : invalid(`view must be "folded" or "flat", got ${json(view)}`)
}

function addHelix(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const reference = raw.reference
  if (reference !== undefined) {
    if (typeof reference !== 'string') return invalid(`reference must be a reference string, got ${json(reference)}`)
    const problem = refValueProblem(reference, 'reference')
    if (problem !== null) return invalid(problem)
  }
  // Every other inline field is held to the same schema the setter reads, so an
  // enum spelling or a wrong JSON type gets one rule set on both paths.
  return inlineFeatureFieldsProblem(raw, ctx, 'helix', 'set_helix_field', ['reference'])
}

// `add_hole` carries the same fields a setter sets, so each present one is held
// to that field's schema definition: an unknown enum spelling (a `style` typo)
// is refused here, at the boundary, rather than solved into a silent fallback.
// The sketch pick gets one check the schema cannot make: it names an entity of
// a document sketch, and a circle is not a drill site. A `?` area pick that
// narrows to one circle is the same pick as the curve itself.
function holeLocationProblem(value: unknown, ctx: ValueContext, label: string): string | null {
  if (ctx.doc === null) return null
  const refs = typeof value === 'string'
    ? [value]
    : Array.isArray(value) ? value.filter((ref): ref is string => typeof ref === 'string') : []
  if (refs.length === 0) return null
  const features = ctx.doc.features ?? []
  const sketchIds = new Set(features.filter(feature => feature.kind === 'sketch').map(feature => feature.id))
  let firstSketchId: string | null = null
  for (const ref of refs) {
    const vertex = parseSketchVertexRef(ref)
    const picked = pickedSketchEntity(ref, sketchIds)
    if (picked !== null) {
      const sketch = sketchOf(ctx.doc, picked.sketchId)
      if (sketch !== undefined) {
        if (vertex !== null) {
          const reason = pickedVertexSiteReason(
            sketch.entities ?? [],
            picked.sketchId, vertex.eid, vertex.sub, HOLE_SITE_WORDING, { sketch, features },
          )
          if (reason !== null) return `${label}: ${reason}`
        } else {
          const entity = sketch.entities?.find(candidate => candidate.id === picked.entityId)
          if (entity?.kind === 'circle') {
            return `${label}: ${circleDrillSiteReason(
              picked.sketchId, picked.entityId, entity.construction === true, HOLE_SITE_WORDING,
              { sketch, features },
            )}`
          }
        }
      }
    }
    const location = parseSketchLocationRef(ref, sketchIds)
    if (location === null) continue
    if (firstSketchId === null) firstSketchId = location.sketchId
    else if (location.sketchId !== firstSketchId) {
      return `${label}: locations must all be on ${sketchDisplayName(firstSketchId, features)}`
    }
  }
  return null
}

function addHole(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  for (const field of featureFieldNames('hole')) {
    const value = raw[field]
    if (value === undefined) continue
    if (clearsOnEmpty(raw.type as Mutation['type'], field, value)) continue
    const schema = ctx.fieldSchema('set_hole_field', field)
    if (schema === null) continue
    const problem = fieldValueProblem(value, schema, `add_hole field ${json(field)}`)
    if (problem !== null) return invalid(problem)
  }
  const sketchProblem = holeLocationProblem(raw.sketch, ctx, 'add_hole field "sketch"')
  return sketchProblem === null ? null : invalid(sketchProblem)
}

function addSurfaceMark(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (raw.faces !== undefined) {
    const problem = pickListProblem(raw.faces, 'add_surface_mark field "faces"', 'face')
    if (problem !== null) return invalid(problem)
  }
  return inlineFeatureFieldsProblem(
    raw, ctx, 'surface_mark', 'set_surface_mark_field', ['faces'],
  )
}

// Adding one location ref is held to the same schema and site rules as
// add_hole/set_hole_field sketch, including the one-sketch rule against the
// hole's existing locations. A ref already listed is toggled out, so it adds
// no new sketch to check.
function addHoleLocation(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const query = raw.locationQuery
  if (typeof query !== 'string') {
    return invalid(`add_hole_location field "locationQuery" must be a reference string, got ${json(query)}`)
  }
  const schema = ctx.fieldSchema('set_hole_field', 'sketch')
  if (schema !== null) {
    const problem = fieldValueProblem(query, schema, 'add_hole_location field "locationQuery"')
    if (problem !== null) return invalid(problem)
  }
  if (ctx.doc === null) return null
  const feature = (ctx.doc.features ?? []).find(entry => entry.id === raw.featureId)
  if (feature === undefined || feature.kind !== 'hole') return null
  const sub = (feature as { hole?: unknown }).hole
  const stored = isRecord(sub) ? sub.sketch : undefined
  const held = Array.isArray(stored)
    ? stored.filter((ref): ref is string => typeof ref === 'string')
    : typeof stored === 'string' && stored !== '' ? [stored] : []
  if (held.includes(query)) return null
  const problem = holeLocationProblem([...held, query], ctx, 'add_hole_location field "locationQuery"')
  return problem === null ? null : invalid(problem)
}

// A split's inline fields: `bodies` is a pick list, `plane` goes through the
// same target vocabulary `set_feature_plane`/`add_sketch` accept, and `keep` is
// one of the three side names. Each refusal names the accepted values, because
// "top" and "bottom" are the spellings an author brings from CadQuery.
const SPLIT_KEEPS = ['above', 'below', 'both'] as const

function splitPlaneProblem(plane: unknown, ctx: ValueContext): string | null {
  if (typeof plane !== 'string' || plane.trim().length === 0) {
    return `plane must be a non-empty plane reference such as "@builtin_plane_top", got ${json(plane)}`
  }
  const shapeProblem = refValueProblem(plane, 'plane')
  return shapeProblem ?? planeTargetProblem(plane, ctx)
}

function splitKeepProblem(keep: unknown): string | null {
  if (typeof keep === 'string' && (SPLIT_KEEPS as readonly string[]).includes(keep)) return null
  return `keep must be one of ${SPLIT_KEEPS.map(k => `"${k}"`).join(', ')}, got ${json(keep)}`
}

function addSplit(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (raw.bodies !== undefined) {
    const problem = stringListProblem(raw.bodies, 'bodies')
    if (problem !== null) return invalid(problem)
  }
  if (raw.plane !== undefined) {
    const problem = splitPlaneProblem(raw.plane, ctx)
    if (problem !== null) return invalid(problem)
  }
  if (raw.keep !== undefined) {
    const problem = splitKeepProblem(raw.keep)
    if (problem !== null) return invalid(problem)
  }
  return null
}

// The generic setter check holds `keep` to its schema enum; `plane` needs the
// target vocabulary on top, because the schema only knows it is a ref.
function setSplitField(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const generic = fieldValue(raw, ctx)
  if (generic !== null) return generic
  if (raw.field === 'plane' && raw.value !== null && raw.value !== undefined) {
    const problem = splitPlaneProblem(raw.value, ctx)
    if (problem !== null) return invalid(problem)
  }
  return null
}

function renamePart(raw: RawStep): ValueViolation | null {
  const name = raw.name
  if (typeof name !== 'string' || name.trim().length === 0) {
    return invalid(`name must be a non-empty body name, got ${json(name)}`)
  }
  return null
}

function setPartColor(raw: RawStep): ValueViolation | null {
  const color = raw.color
  if (typeof color !== 'string' || color.trim().length === 0) {
    return invalid(`color must be a non-empty CSS colour string, got ${json(color)}`)
  }
  return null
}

function unitInterval(field: string) {
  return (raw: RawStep): ValueViolation | null => {
    const problem = unitIntervalProblem(raw[field], field)
    return problem === null ? null : invalid(problem)
  }
}

function setPartFinish(raw: RawStep): ValueViolation | null {
  const finish = raw.finish
  if (finish === null) return null
  if (!isRecord(finish)) {
    return invalid(`finish must be null or a tagged finish object, got ${json(finish)}`)
  }
  const schema = partFinishSchema()
  const branches = schema.oneOf as JsonSchema[] | undefined
  if (!Array.isArray(branches)) return invalid('finish schema is missing its oneOf branches')
  const branch = branches.find(candidate => {
    const properties = candidate.properties as Record<string, JsonSchema> | undefined
    return properties?.kind?.const === finish.kind
  })
  if (branch === undefined) {
    const kinds = branches.map(candidate => {
      const properties = candidate.properties as Record<string, JsonSchema> | undefined
      return json(properties?.kind?.const)
    })
    return invalid(`finish.kind must be one of ${kinds.join(', ')}, got ${json(finish.kind)}`)
  }
  const problem = schemaValueProblem(finish, branch, 'finish')
  return problem === null ? null : invalid(problem)
}

// The document length unit is a closed vocabulary: a caller that writes 'in'
// or 'millimetre' is refused by name instead of silently reading as mm.
function documentLengthUnit(raw: RawStep): ValueViolation | null {
  const value = raw.unit
  if (value === 'mm' || value === 'inch') return null
  return invalid(`unit must be "mm" or "inch", got ${json(value)}`)
}

function queryField(field: string) {
  return (raw: RawStep): ValueViolation | null => {
    const problem = pickQueryProblem(raw[field], field)
    return problem === null ? null : invalid(problem)
  }
}

function indexField(field: string) {
  return (raw: RawStep): ValueViolation | null => {
    const problem = nonNegativeIndexProblem(raw[field], field)
    return problem === null ? null : invalid(problem)
  }
}

function pickFieldNameProblem(raw: RawStep): string | null {
  const field = raw.field
  return typeof field === 'string' && field.length > 0
    ? null
    : `field must name a pick field, got ${json(field)}`
}

function reorderPickField(raw: RawStep): ValueViolation | null {
  const problem = pickFieldNameProblem(raw)
  if (problem !== null) return invalid(problem)
  for (const key of ['fromIndex', 'toIndex']) {
    const indexProblem = nonNegativeIndexProblem(raw[key], key)
    if (indexProblem !== null) return invalid(indexProblem)
  }
  return null
}

function clearPickField(raw: RawStep): ValueViolation | null {
  const problem = pickFieldNameProblem(raw)
  if (problem !== null) return invalid(problem)
  const field = raw.field as string
  if (!(PICK_FIELD_NAMES as readonly string[]).includes(field)) {
    return invalid(`field ${json(field)} is not a pick field; use one of ${PICK_FIELD_NAMES.join(', ')}`)
  }
  return null
}

function isFieldSetterRule(type: string): boolean {
  return type.startsWith('set_') && type.endsWith('_field')
}

// A setter's value follows the schema of the field it names. The catalog has
// already refused an unknown field name; this refuses a value the field's own
// definition does not accept (an enum spelling, a `$` ref, an empty ref). Null
// stays the documented clear of an optional field and skips the check; on a
// required field the applier would delete the key and the loader would quietly
// fall back to a default (an extrude distance became 1), so it is refused.
function fieldValue(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const type = raw.type as Mutation['type']
  const field = raw.field
  if (typeof field !== 'string') return null
  if (!isFieldSetterRule(type)) return null
  if (raw.value === null || raw.value === undefined) {
    if (ctx.fieldRequired?.(type, field) !== true) return null
    return invalid(`${type} field ${json(field)} is required, so null cannot clear it; send a value`)
  }
  const schema = ctx.fieldSchema(type, field)
  if (schema === null) return null
  const problem = fieldValueProblem(raw.value, schema, `${type} field ${json(field)}`)
  return problem === null ? null : invalid(problem)
}

// `up_to`, a hole's `target` and its location list are the fields with a
// natural empty clear; EMPTY_REF_CLEARS and EMPTY_LIST_CLEARS say which, and
// every other field takes the schema check.
function setExtrudeField(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (clearsOnEmpty(raw.type as Mutation['type'], raw.field as string, raw.value)) return null
  const generic = fieldValue(raw, ctx)
  if (generic !== null) return generic
  const field = raw.field
  if (typeof field !== 'string') return null
  const stored = storedExtrudeDef(raw, ctx)
  if (field === 'distance' && (raw.value === null || raw.value === undefined)) {
    // The distance is required outside through_all, so the clear would delete a
    // key the loader needs. The setter's null is the clear of an optional
    // field; a conditional requirement is judged against the stored feature,
    // the same way the taper rule reads the stored termination. A shape-only
    // caller has no document to read, so it cannot judge and leaves it.
    if (stored === null) return null
    const termination = (stored.termination as string | undefined) ?? 'blind'
    if (termination !== 'through_all') {
      return invalid(
        `set_extrude_field field "distance": termination is ${termination}; a distance is required there, ` +
          'so null cannot clear it',
      )
    }
    return null
  }
  if (field === 'taper') {
    const problem = taperValueProblem(raw.value, 'set_extrude_field field "taper"')
    if (problem !== null) return invalid(problem)
    if (stored === null || !taperIsSet(raw.value)) return null
    if (twistIsSet(stored.twist)) {
      return invalid('set_extrude_field fields "taper" and "twist": taper with twist is not supported')
    }
    const direction = (stored.direction as string | undefined) ?? 'normal'
    if (direction === 'symmetric') {
      return invalid(
        'set_extrude_field field "taper": direction is symmetric; taper needs direction normal or reverse',
      )
    }
    const termination = (stored.termination as string | undefined) ?? 'blind'
    if (termination === 'up_to' || termination === 'up_to_next' || termination === 'through_all') {
      return invalid(
        `set_extrude_field field "taper": termination is ${termination}; taper needs termination blind`,
      )
    }
    return null
  }
  if (field === 'twist') {
    const problem = twistValueProblem(raw.value, 'set_extrude_field field "twist"')
    if (problem !== null) return invalid(problem)
    if (stored === null || !twistIsSet(raw.value)) return null
    if (taperIsSet(stored.taper)) {
      return invalid('set_extrude_field fields "twist" and "taper": twist with taper is not supported')
    }
    const direction = (stored.direction as string | undefined) ?? 'normal'
    if (direction === 'symmetric') {
      return invalid(
        'set_extrude_field field "twist": direction is symmetric; twist needs direction normal or reverse',
      )
    }
    const termination = (stored.termination as string | undefined) ?? 'blind'
    if (termination === 'up_to' || termination === 'up_to_next' || termination === 'through_all') {
      return invalid(
        `set_extrude_field field "twist": termination is ${termination}; twist needs termination blind`,
      )
    }
    return null
  }
  if (field === 'up_to_start' && raw.value === 'surface') {
    if (stored === null) return invalid('set_extrude_field field "up_to_start": no extrude to read')
    const termination = (stored.termination as string | undefined) ?? 'blind'
    if (termination !== 'up_to' && termination !== 'up_to_next') {
      return invalid(
        'set_extrude_field fields "up_to_start" and "termination": up_to_start surface needs termination ' +
          '"up_to" or "up_to_next"',
      )
    }
    const offset = stored.up_to_offset
    if (offset === undefined || offset === null || offset === '' ||
        (typeof offset === 'number' && (offset === 0 || !Number.isFinite(offset)))) {
      return invalid(
        'set_extrude_field fields "up_to_start" and "up_to_offset": up_to_start surface needs a ' +
          'non-zero, finite up_to_offset (the emboss height)',
      )
    }
    if (((stored.direction as string | undefined) ?? 'normal') === 'symmetric') {
      return invalid(
        'set_extrude_field fields "up_to_start" and "direction": up_to_start surface cannot use direction symmetric',
      )
    }
    if (taperIsSet(stored.taper)) {
      return invalid(
        'set_extrude_field fields "up_to_start" and "taper": up_to_start surface cannot use a taper',
      )
    }
    if (twistIsSet(stored.twist)) {
      return invalid(
        'set_extrude_field fields "up_to_start" and "twist": up_to_start surface cannot use a twist',
      )
    }
    const targetProblem = upToSurfaceTargetProblem(stored.up_to, ctx.doc)
    if (targetProblem !== null) {
      return invalid(`set_extrude_field fields "up_to_start" and "up_to": ${targetProblem}`)
    }
    return null
  }
  if (field === 'up_to' && familySurfaceOn(stored)) {
    const targetProblem = upToSurfaceTargetProblem(raw.value, ctx.doc)
    if (targetProblem !== null) {
      return invalid(`set_extrude_field fields "up_to" and "up_to_start": ${targetProblem}`)
    }
  }
  if (familySurfaceOn(stored) && field === 'up_to_offset' && (raw.value === 0 || raw.value === '')) {
    return invalid(
      'set_extrude_field fields "up_to_offset" and "up_to_start": up_to_start surface needs a non-zero offset',
    )
  }
  if (familySurfaceOn(stored) && field === 'direction' && raw.value === 'symmetric') {
    return invalid(
      'set_extrude_field fields "direction" and "up_to_start": up_to_start surface cannot use direction symmetric',
    )
  }
  if (stored === null) return null
  const taperSet = taperIsSet(stored.taper)
  const twistSet = twistIsSet(stored.twist)
  if (!taperSet && !twistSet) return null
  const draft = twistSet ? 'twist' : 'taper'
  if (field === 'direction' && raw.value === 'symmetric') {
    return invalid(
      `set_extrude_field field "direction": symmetric cannot be used while ${draft} is set; ` +
        `clear ${draft} or use normal/reverse`,
    )
  }
  if (field === 'termination' && (raw.value === 'up_to' || raw.value === 'up_to_next' || raw.value === 'through_all')) {
    return invalid(
      `set_extrude_field field "termination": ${json(raw.value)} cannot be used while ${draft} is set; ` +
        `clear ${draft} or use termination blind`,
    )
  }
  return null
}

/** The stored hole sub-definition of the feature a setter names, or null when
 *  the caller has no document (or the feature is not a hole). */
function storedHoleDef(raw: RawStep, ctx: ValueContext): RawStep | null {
  if (ctx.doc === null) return null
  const feature = (ctx.doc.features ?? []).find(entry => entry.id === raw.featureId)
  if (feature === undefined || feature.kind !== 'hole') return null
  const sub = (feature as { hole?: unknown }).hole
  return isRecord(sub) ? sub : null
}

// A hole's `target` is a pick the solve can derive instead: with no target the
// hole drills the body its drill sites sit on, so an empty string is the clear
// the note promises rather than a refused reference.
function setHoleField(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  if (clearsOnEmpty(raw.type as Mutation['type'], raw.field as string, raw.value)) return null
  if (raw.field === 'depth' && (raw.value === null || raw.value === undefined)) {
    // A blind bore sizes itself from the depth, so null would delete a key the
    // loader requires. A through_all bore stores none, so its clear is legal.
    // The kernel reads an absent depth_mode as blind, the same default the
    // loader's requirement needs guarded here.
    const stored = storedHoleDef(raw, ctx)
    if (stored !== null) {
      const mode = (stored.depth_mode as string | undefined) ?? 'blind'
      if (mode !== 'through_all') {
        return invalid(
          `set_hole_field field "depth": depth_mode is ${mode}; a depth is required for a blind hole, ` +
            'so null cannot clear it',
        )
      }
    }
    return null
  }
  const generic = fieldValue(raw, ctx)
  if (generic !== null) return generic
  if (raw.field !== 'sketch') return null
  const problem = holeLocationProblem(raw.value, ctx, 'set_hole_field field "sketch"')
  return problem === null ? null : invalid(problem)
}

/** The plane feature's stored definition, or null when the caller has no
 *  document (or feature) whose mode could be read. */
function storedPlaneDefinition(raw: RawStep, ctx: ValueContext): RawStep | null {
  if (ctx.doc === null) return null
  const feature = (ctx.doc.features ?? []).find(entry => entry.id === raw.featureId)
  if (feature === undefined || feature.kind !== 'plane') return null
  const definition = (feature as { definition?: unknown }).definition
  return isRecord(definition) ? definition : null
}

// The plane definition setter carries no mode, so the parent-ref rule reads
// the feature's stored definition and applies the same mode test as `add_plane`.
// A `plane2` write is spent only when that stored mode reads it (`mid_plane`,
// or no mode yet, which may become one), so a bad second pick is refused under
// the field the caller wrote; like `plane`, a stray `plane2` in a mode that
// ignores it keeps solving.
// With no document (a shape-only caller) or no definition yet, the value is
// checked anyway: it will be consumed the moment a parent mode is chosen.
function setPlaneDefinitionField(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const generic = fieldValue(raw, ctx)
  if (generic !== null) return generic
  if (raw.field !== 'plane' && raw.field !== 'plane2') return null
  if (raw.value === null || raw.value === undefined) return null
  const definition = storedPlaneDefinition(raw, ctx)
  const mode = definition === null ? undefined : definition.mode
  if (typeof mode === 'string' && !PLANE_PARENT_MODES.has(mode)) return null
  if (raw.field === 'plane2' && typeof mode === 'string' && mode !== 'mid_plane') return null
  const problem = planeRefProblem(raw.value, ctx, raw.field)
  return problem === null ? null : invalid(problem)
}

// The revolve angle is the one numeric field whose semantic range the schema
// cannot express with the shared number-or-expression union: a non-positive
// angle builds no solid. Applied on top of the generic field check.
function setRevolveField(raw: RawStep, ctx: ValueContext): ValueViolation | null {
  const generic = fieldValue(raw, ctx)
  if (generic !== null) return generic
  if (raw.field === 'angle' && typeof raw.value === 'number' && raw.value <= 0) {
    const problem = revolveAngleProblem(raw.value, 'set_revolve_field angle')
    return problem === null ? null : invalid(problem)
  }
  return null
}

// A pick field's selector is resolved by the headless drive before this
// boundary. A selector that still arrives came from the browser bridge, which
// has no solved bodies, or from a direct caller: refuse it by name here rather
// than store the object. The field table is the drive's own, so a covered field
// cannot be forgotten on this side.
function selectionAidProblem(raw: RawStep): ValueViolation | null {
  const type = raw.type
  if (typeof type !== 'string') return null
  for (const aid of selectionAidsFor(type)) {
    if (!selectionAidApplies(raw, aid)) continue
    const value = selectionAidValue(raw, aid)
    const label = selectionAidLabel(type, aid)
    if (aid.mode === 'list') {
      if (value === undefined) continue
      const problem = pickListProblem(value, label, aidNoun(aid.rule))
      if (problem !== null) return invalid(problem)
    } else if (isRecord(value)) {
      const problem = selectorRefProblem(value, label, aidHintKind(aid.rule))
      if (problem !== null) return invalid(problem)
    }
  }
  return null
}

// A list's entries are one element kind, or any pick for the instance targets;
// the refusal wording follows the field's narrowed rule.
function aidNoun(rule: PickRule): 'face' | 'edge' | 'vertex' | 'pick' {
  const kinds = rule.kinds
  return kinds !== null && kinds.length === 1 ? kinds[0] : 'pick'
}

// The kind a shape hint suggests for a malformed selector: the field's own first
// accepted kind, so a face field teaches a face sample rather than an edge.
function aidHintKind(rule: PickRule): SelectKind {
  return rule.kinds?.[0] ?? 'edge'
}

// ─── the table ───

// One row per mutation type, so a new type cannot be added without deciding
// what its values may be. 'none' means the applier takes whatever value the
// catalog's type check admits (a plain flag, a label, an internal marker).
export const MUTATION_VALUE_RULES = {
  move_vertex: 'none',
  move_vertex_with_constraint: 'none',
  move_entity: moveEntity,
  move_sketch_group: moveSketchGroup,
  resize_circle: resizeCircle,
  add_constraint: addConstraint,
  set_constraint_value: setConstraintValue,
  set_constraint_driven: setConstraintDriven,
  set_constraint_name: setConstraintName,
  set_constraint_pos: setConstraintPos,
  set_constraint_sign: 'none',
  delete: deleteRule,
  freeze_projection: freezeProjectionRule,
  add_entity: addEntity,
  add_entity_with_constraint: addEntityWithConstraint,
  import_dxf: importDxf,
  add_text: addText,
  insert_fit_point: insertFitPoint,
  set_fit_spline_handle: setFitSplineHandle,
  add_projected_entity: addProjectedEntity,
  add_rect: addRect,
  add_center_rect: addCenterRect,
  add_ngon: addNgon,
  add_three_point_arc: addThreePointArc,
  apply_offset: applyOffset,
  mirror_entities: mirrorEntities,
  fillet_corners: filletCorners,
  split_entity: splitEntity,
  trim_entity: trimEntity,
  extend_entity: extendEntity,
  pattern_entities: patternEntities,
  paste_sketch_entities: pasteSketchEntities,
  toggle_construction: toggleConstructionRule,
  set_feature_plane: setFeaturePlane,
  add_sketch: addSketch,
  add_fillet: addFillet,
  delete_feature: 'none',
  set_feature_visibility: 'none',
  add_plane: addPlane,
  set_plane_definition_field: setPlaneDefinitionField,
  rename_feature: 'none',
  toggle_sketch_plane_visibility: 'none',
  toggle_plane_visibility: 'none',
  add_extrude: addExtrude,
  set_extrude_field: setExtrudeField,
  add_extrude_profile: profileRefField('sketchQuery'),
  remove_extrude_profile: indexField('index'),
  add_revolve: addRevolve,
  set_revolve_field: setRevolveField,
  add_wrap: addWrap,
  set_wrap_field: setWrapField,
  add_revolve_profile: profileRefField('sketchQuery'),
  remove_revolve_profile: indexField('index'),
  add_sweep: addSweep,
  set_sweep_field: fieldValue,
  add_sweep_profile: profileRefField('sketchQuery'),
  remove_sweep_profile: indexField('index'),
  add_sweep_path: profileRefField('pathQuery'),
  remove_sweep_path: indexField('index'),
  remove_curve_pattern_path: indexField('index'),
  add_import_step: addImportStep,
  add_chamfer: addChamfer,
  set_fillet_field: fieldValue,
  set_chamfer_field: fieldValue,
  add_fillet_edge: queryField('edgeQuery'),
  remove_fillet_edge: indexField('index'),
  add_chamfer_edge: queryField('edgeQuery'),
  remove_chamfer_edge: indexField('index'),
  add_shell: addShell,
  set_shell_field: fieldValue,
  add_shell_face: queryField('faceQuery'),
  remove_shell_face: indexField('index'),
  add_move_face: addMoveFace,
  set_move_face_field: fieldValue,
  add_move_face_ref: queryField('faceQuery'),
  remove_move_face_ref: indexField('index'),
  add_delete_face: addDeleteFace,
  add_delete_face_ref: queryField('faceQuery'),
  remove_delete_face_ref: indexField('index'),
  add_boolean: addBoolean,
  set_boolean_field: fieldValue,
  add_boolean_tool: queryField('tool'),
  remove_boolean_tool: queryField('tool'),
  add_pattern: addPattern,
  add_linear_pattern: addLinearPattern,
  add_circular_pattern: addCircularPattern,
  add_curve_pattern: addCurvePattern,
  set_linear_pattern_field: setLinearPatternField,
  set_circular_pattern_field: setCircularPatternField,
  set_curve_pattern_field: setCurvePatternField,
  add_curve_pattern_path: profileRefField('pathQuery'),
  add_instance_pattern: addInstancePattern,
  set_instance_pattern_field: setInstancePatternField,
  add_instance_pattern_target: queryField('targetQuery'),
  remove_instance_pattern_target: indexField('index'),
  add_derive_part: addDerivePart,
  set_derive_source: setDeriveSource,
  add_pattern_source: queryField('sourceFeature'),
  remove_pattern_source: indexField('index'),
  add_delete_body: addDeletePart,
  add_delete_body_ref: queryField('bodyQuery'),
  remove_delete_body_ref: indexField('index'),
  add_hole: addHole,
  set_hole_field: setHoleField,
  add_hole_location: addHoleLocation,
  remove_hole_location: indexField('index'),
  add_surface_mark: addSurfaceMark,
  set_surface_mark_field: fieldValue,
  add_surface_mark_face: queryField('faceQuery'),
  remove_surface_mark_face: indexField('index'),
  add_transform: addTransform,
  set_transform_field: setTransformField,
  add_transform_body: queryField('bodyQuery'),
  remove_transform_body: indexField('index'),
  rename_part: renamePart,
  set_part_color: setPartColor,
  set_part_transparency: unitInterval('transparency'),
  set_part_metalness: unitInterval('metalness'),
  set_part_roughness: unitInterval('roughness'),
  set_part_transmission: unitInterval('transmission'),
  set_part_finish: setPartFinish,
  add_mirror: addMirror,
  set_mirror_field: setMirrorField,
  add_mirror_source: queryField('sourceFeature'),
  remove_mirror_source: indexField('index'),
  add_split: addSplit,
  set_split_field: setSplitField,
  add_split_body: queryField('bodyQuery'),
  remove_split_body: indexField('index'),
  add_variable: addVariable,
  set_variable_field: fieldValue,
  add_sheet_metal_start: addSheetMetalStart,
  set_sheet_metal_start_field: fieldValue,
  add_sheet_edge_flange: addSheetEdgeFlange,
  set_sheet_edge_flange_field: fieldValue,
  add_sheet_edge_flange_edge: queryField('edgeQuery'),
  remove_sheet_edge_flange_edge: indexField('index'),
  add_sheet_bend: addSheetBend,
  set_sheet_bend_field: fieldValue,
  set_sheet_view: setSheetView,
  add_sheet_metal_end: addSheetMetalEnd,
  set_sheet_metal_end_field: fieldValue,
  add_helix: addHelix,
  set_helix_field: fieldValue,
  reorder_features: reorderFeatures,
  set_body_visibility: 'none',
  reorder_pick_field: reorderPickField,
  clear_pick_field: clearPickField,
  set_feature_suppression: 'none',
  set_rollback: 'none',
  set_length_unit: documentLengthUnit,
  set_view_option: 'none',
  edit_session: 'none',
  preview_commit: 'none',
  remove_dangling_content: 'none',
} satisfies { [K in Mutation['type']]: ValueRule }

/** Run the table row for a mutation type. Null when the value passes. */
export function mutationValueViolation(
  type: Mutation['type'],
  raw: RawStep,
  ctx: ValueContext,
): ValueViolation | null {
  const aidProblem = selectionAidProblem(raw)
  if (aidProblem !== null) return aidProblem
  const rule = MUTATION_VALUE_RULES[type] as ValueRule
  return rule === 'none' ? null : rule(raw, ctx)
}
