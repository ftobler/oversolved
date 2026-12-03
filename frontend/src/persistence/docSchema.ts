// The document boundary. Every stored document is parsed, migrated and checked
// here before an editor, a worker or an export sees it: the read paths
// (IndexedDB load, the assembly solve relay, STEP export, clone/duplicate) all
// call in, and none of them may hand raw YAML to the rest of the app. The
// module is framework-free on purpose: no React, no stores, no workers, so the
// whole load contract is unit-testable without a viewport.
//
// Shape errors name the document and the field they were found at instead of
// surfacing later as an obscure builder exception, and numeric fields are
// checked for finiteness plus size caps, so a hostile file cannot hang a
// worker with a billion-entry array or an array count that never terminates.

import { parse as parseYaml } from 'yaml'
import type { AssemblyDoc, PartDoc } from '@/types/cad'
import { isVertexPointKey, MAX_FIT_POINT_KEY } from '@/types/vertexKeys'
import { entityPointKeys } from '@/registry/entityRegistry'
import { isDrivableConstraintKind, isHoldableConstraintKind } from '@/registry/constraintRegistry'
import { resolveVertexRef } from '@/types/vertexRef'
import { errorMessage } from '@/utils/core/errorMessage'
import { evalExpr } from '@/kernel/evalExpr'
import { threadEntry } from '@/kernel/threadTable'
import { isLengthUnit } from '@/utils/lengthUnit'
import { normalizeMateLimitDeg } from '@/utils/mateKinds'
import { isDocumentConstraintKind } from '@/wasm-kernel/partDocToSketches'
import { deriveMemberIds, isFaceProjectionSource } from '@/kernel/features/projectionMembers'
import { dropDeadAxisConstraints, migrateFeatureRefsToAbsolute, migrateInstancePatternSketch, migrateLegacyPartPicks, migratePatternSourceFeatures, canonicalizeFeatureParams, migrateProjectionConstraints, migrateLineDistanceOperandOrder, normalizeThroughAllDistance } from '@/utils/yamlMigrations'
import { MAX_ARRAY_COUNT, MAX_ARRAY_CELLS } from '@/utils/core/arrayLimits'
import { skipProblem } from '@/utils/core/patternSkip'
import { splitStoredPattern } from '@/utils/core/patternSplit'

// The version the ladder migrates to. A document carrying `version` 10 or newer
// skips every step; anything older (including an unstamped document, reads as 0)
// runs the steps whose target version it is behind. The step at 3 canonicalizes
// the two spellings the format used to tolerate (feature refs `$id` -> `@id`,
// flat params -> nested); the step at 4 flips stored fixed-mate offsets to the
// plus convention and stamps the document it changed (see the step's own note);
// the step at 5 folds authored rotating joint limits into the solver's signed
// (-180, 180] roll coordinate; the step at 7 puts a stored point-first
// `line_distance` back in the line-first order the solver reads; the step at 8
// folds a pattern's single legacy source into the multi-source list; the step at
// 9 splits the retired `pattern` kind into `linear_pattern` and
// `circular_pattern`; the step at 10 folds the instance pattern's retired
// `sketch` field into its one `targets` list.
// The historic heals target 2 deliberately: the version stamps predate them, so
// a document stamped 1 can still carry the stale shapes they fix.
export const CURRENT_DOC_VERSION = 10

// Caps. Chosen far above what a real document holds while well below what would
// hang a solve: an entity list of 10k is already far past a hand-authored
// sketch, and an array feature producing 100k solids is past what the kernel
// can build in any reasonable time. The array caps live in utils/core so the
// kernel's pure instance model shares them; they are re-exported here because
// the loader and the editor have always read them from the document boundary.
export const MAX_FEATURES = 10_000
export const MAX_FEATURE_LIST = 10_000
// A fit spline interpolates through the interior vertex keys plus the `start`
// and `end` points at either side.
export const MAX_FIT_POINTS = MAX_FIT_POINT_KEY + 2
// Two params per fit point plus the two end handles (four params): a
// fit_spline's block is the largest kind.
export const MAX_INITIAL_PARAMS = 2 * MAX_FIT_POINTS + 4
export { MAX_ARRAY_COUNT, MAX_ARRAY_CELLS } from '@/utils/core/arrayLimits'
export const MAX_EXPRESSION_LENGTH = 10_000

/** A lost document: what was being loaded, where it went wrong, and the raw
 *  bytes so the caller can offer a read-only view or a raw export. */
export interface DocLoadError {
  docName: string
  // The offending field, e.g. `features[2].extrude.distance`; `document` for a
  // payload that is not a mapping at all.
  field: string
  // A short phrase completing `<field> ...`, e.g. `must be a finite number`.
  message: string
  rawText?: string
}

/** A raw mapping plus its checked document view: the intersection is what lets
 *  a validated doc flow into the export paths that want a plain spec record
 *  without any cast at the call site. */
export type LoadedPartDoc = PartDoc & Record<string, unknown>
export type LoadedAssemblyDoc = AssemblyDoc & Record<string, unknown>

export type LoadResult<T> =
  | { ok: true; doc: T; migrations: string[] }
  | { ok: false; error: DocLoadError }

export interface LoadOptions {
  // The entry's display name, carried into the error report.
  name?: string
  // The original text, carried into the error report for the raw view. Callers
  // holding only a parsed value (a clone's record, a fixture) omit it.
  rawText?: string
}

type DocRecord = Record<string, unknown>

class DocValidationError extends Error {
  readonly field: string

  constructor(field: string, message: string) {
    super(message)
    this.name = 'DocValidationError'
    this.field = field
  }
}

// ─── the migration ladder ───

interface MigrationStep {
  id: string
  // The version this step brings a document up to. A document already at or
  // past `to` skips it.
  to: number
  apply: (doc: DocRecord) => number
}

// Every step mutates the record in place and returns how many things it
// rewrote, so the caller can report what was healed. Steps run before
// validation, on documents that may be malformed, so each narrows what it
// touches and skips anything that does not have the shape it heals: a garbage
// document just reaches the validator untouched and is rejected there.
const MIGRATION_STEPS: MigrationStep[] = [
  { id: 'pattern-source-features', to: 8, apply: stepPatternSourceFeatures },
  // The split runs after the source-features fold: a document stamped 8 or
  // older reaches this pass with its singular `source_feature` already folded
  // into `source_features`, so the new-kind row inherits the current list
  // spelling instead of the retired scalar.
  { id: 'pattern-split', to: 9, apply: stepPatternSplit },
  { id: 'instance-pattern-targets', to: 10, apply: stepInstancePatternTargets },
  { id: 'line-distance-operand-order', to: 7, apply: stepLineDistanceOperandOrder },
  { id: 'projection-constraint', to: 6, apply: stepProjectionConstraint },
  // The rotating-limit normalization. It is idempotent, so unlike the offset
  // flip it does not stamp: an unstamped document simply finds nothing to
  // rewrite on its next load.
  { id: 'mate-limit-degrees', to: 5, apply: stepMateLimitDegrees },
  // The fixed-mate offset sign flip. The loop below keys every step off the
  // version captured before any step ran, so this one's stamp of the documents
  // it flips cannot skip a sibling step in the same pass.
  { id: 'mate-offset-plus-convention', to: 4, apply: stepMateOffsetPlusConvention },
  // Canonicalization runs before plural-body-picks: a flat legacy singular
  // `body` has to be folded into the sub-def first, or the plural step (which
  // reads the sub-def only) never sees it.
  { id: 'canonical-feature-params', to: 3, apply: stepCanonicalFeatureParams },
  { id: 'feature-refs-absolute', to: 3, apply: stepFeatureRefsAbsolute },
  { id: 'drop-dead-axis-constraints', to: 2, apply: stepDropDeadAxisConstraints },
  { id: 'plural-body-picks', to: 2, apply: stepPluralPartPicks },
  { id: 'drop-redundant-inline-step-payload', to: 2, apply: stepDropRedundantInlineStepPayload },
]

// The version a raw document claims. Only a non-negative integer counts; a
// missing or malformed stamp reads as 0 (oldest), so the ladder runs every
// step and validation owns the malformed stamp's rejection.
export function docVersion(doc: DocRecord): number {
  const version = doc.version
  return typeof version === 'number' && Number.isInteger(version) && version >= 0 ? version : 0
}

/** Run the migration ladder over a raw document, in place. Returns the ids of
 *  the steps that changed something. */
export function migrate(doc: DocRecord, fromVersion: number): string[] {
  const applied: string[] = []
  for (const step of MIGRATION_STEPS) {
    if (fromVersion >= step.to) continue
    try {
      if (step.apply(doc) > 0) applied.push(step.id)
    } catch {
      // A step only throws on a shape the validator is about to reject anyway;
      // the remaining steps still get their chance on the rest of the document.
    }
  }
  return applied
}

// The shape the two historic heals share: a features list of mappings, with
// the two nested lists dropDeadAxisConstraints walks. Anything else is left for
// the validator to reject by field.
function migratablePartDoc(doc: DocRecord): PartDoc | null {
  const features = doc.features
  if (features === undefined) return doc as unknown as PartDoc
  if (!isRecordList(features, MAX_FEATURES)) return null
  for (const feature of features) {
    const row = feature as DocRecord
    if (row.entities !== undefined && !isRecordList(row.entities, MAX_FEATURE_LIST)) return null
    if (row.constraints !== undefined && !isRecordList(row.constraints, MAX_FEATURE_LIST)) return null
    if (row.transform !== undefined && !isRecord(row.transform)) return null
    if (row.delete_body !== undefined && !isRecord(row.delete_body)) return null
  }
  return doc as unknown as PartDoc
}

function stepDropDeadAxisConstraints(doc: DocRecord): number {
  const part = migratablePartDoc(doc)
  return part ? dropDeadAxisConstraints(part) : 0
}

function stepPluralPartPicks(doc: DocRecord): number {
  const part = migratablePartDoc(doc)
  return part ? migrateLegacyPartPicks(part) : 0
}

function stepPatternSourceFeatures(doc: DocRecord): number {
  const part = migratablePartDoc(doc)
  return part ? migratePatternSourceFeatures(part) : 0
}

/** Split every retired `pattern` row into the linear or circular kind it means.
 *  Idempotent by construction: the new kinds are not the retired one, so a
 *  second pass rewrites nothing. The rule itself lives in
 *  utils/core/patternSplit.ts, which the drive's `add_pattern` alias shares. */
function stepPatternSplit(doc: DocRecord): number {
  if (migratablePartDoc(doc) === null) return 0
  const features = doc.features
  if (!isRecordList(features, MAX_FEATURES)) return 0
  let split = 0
  for (const feature of features) {
    if (splitStoredPattern(feature as DocRecord)) split++
  }
  return split
}

/** Fold the instance pattern's retired `sketch` field into its target list. A
 *  document holding both (which the kernel used to refuse) merges sketch first,
 *  the order the old sketch form solved. The kernel still reads a lingering key,
 *  so this only needs to run for a document behind the stamp. */
function stepInstancePatternTargets(doc: DocRecord): number {
  const part = migratablePartDoc(doc)
  return part ? migrateInstancePatternSketch(part) : 0
}

function stepLineDistanceOperandOrder(doc: DocRecord): number {
  const part = migratablePartDoc(doc)
  return part ? migrateLineDistanceOperandOrder(part) : 0
}

function stepProjectionConstraint(doc: DocRecord): number {
  const part = migratablePartDoc(doc)
  return part ? migrateProjectionConstraints(part) : 0
}

function stepCanonicalFeatureParams(doc: DocRecord): number {
  const part = migratablePartDoc(doc)
  return part ? canonicalizeFeatureParams(part) : 0
}

function stepFeatureRefsAbsolute(doc: DocRecord): number {
  const part = migratablePartDoc(doc)
  return part ? migrateFeatureRefsToAbsolute(part) : 0
}

// The workspace migration lifts an import_step's inline base64 payload into a
// stored file entry before any editor opens (workspace/inlineStepMigration.ts),
// but it writes the file first and the document second: a crash in between
// leaves `file_id` and a stale `file_data` on the same feature. The kernel
// refuses any non-empty `file_data` by name, so the document cannot solve while
// that pair stands; the file half is already stored, which makes dropping the
// payload a safe, lossless load-time heal. A payload with no `file_id` is left
// for the workspace migration, which is the only half that can store its bytes.
function stepDropRedundantInlineStepPayload(doc: DocRecord): number {
  const features = doc.features
  if (!isRecordList(features, MAX_FEATURES)) return 0
  let dropped = 0
  for (const feature of features) {
    const row = feature as DocRecord
    if (row.kind !== 'import_step') continue
    if (typeof row.file_id !== 'string' || row.file_id === '') continue
    if (typeof row.file_data === 'string' && row.file_data.length > 0) {
      delete row.file_data
      dropped++
    }
  }
  return dropped
}

// A rotating joint's limits are authored in degrees on the solver's signed roll
// coordinate, so an endpoint beyond the half turn is folded once here rather
// than being read as a different bound. Only a COMPLETE pair is folded, and only
// when the folded pair stays ordered: a lone out-of-range endpoint is either
// vacuous or unsatisfiable on the signed coordinate (a max of 181 allows every
// reachable value; a max of 270 is not "about -90"), so folding it would invent
// a constraint. That case is left for the validator to refuse with the reason.
// Sliding limits are millimetres and need no folding. Idempotent, so it does not
// stamp the document the way the non-idempotent offset flip does.
function stepMateLimitDegrees(doc: DocRecord): number {
  const features = doc.features
  if (!isRecordList(features, MAX_FEATURES)) return 0
  let rewritten = 0
  for (const feature of features) {
    const row = feature as DocRecord
    if (row.kind !== 'mate' || !isRecord(row.mate)) continue
    const mate = row.mate
    if (mate.kind !== 'rotating') continue
    const min = mate.limit_min
    const max = mate.limit_max
    if (typeof min !== 'number' || !Number.isFinite(min) ||
      typeof max !== 'number' || !Number.isFinite(max)) continue
    // A span of a full turn or more is the whole circle (or a malformed pair),
    // not a range a signed interval can name; leave it to the validator.
    if (max - min >= 360) continue
    const foldedMin = normalizeMateLimitDeg(min)
    const foldedMax = normalizeMateLimitDeg(max)
    // The folded pair crossing the cut has no single signed interval; the
    // validator refuses it rather than letting the migration pick a side.
    if (foldedMin > foldedMax) continue
    if (foldedMin !== min) {
      mate.limit_min = foldedMin
      rewritten++
    }
    if (foldedMax !== max) {
      mate.limit_max = foldedMax
      rewritten++
    }
  }
  return rewritten
}

// A fixed mate's `offset` used to mean B's anchor at A's anchor MINUS the
// offset; the solver, the docs and every other offset-reading kind now agree
// on PLUS (B at A + R_a * offset). Stored fixed offsets are negated once so
// they keep solving to the same pose. Assembly documents only: a `mate`
// feature exists nowhere else, which is also what identifies a kindless
// document as a kindless assembly (see `flipsMateOffsets`).
//
// Unlike the other steps this one is NOT idempotent by construction -- a
// second run would negate back -- so as soon as it flips anything it stamps
// the document with the new version, and the stamp is what stops the flip
// recurring on every later load. An assembly carrying no fixed offset is left
// unstamped; the step runs on it every load and rewrites nothing.
function stepMateOffsetPlusConvention(doc: DocRecord): number {
  const features = doc.features
  if (!isRecordList(features, MAX_FEATURES)) return 0
  if (!flipsMateOffsets(doc, features)) return 0
  let flipped = 0
  for (const feature of features) {
    const row = feature as DocRecord
    if (row.kind !== 'mate') continue
    const mate = row.mate
    if (!isRecord(mate) || mate.kind !== 'fixed') continue
    if (negateMateOffset(mate)) flipped++
  }
  if (flipped > 0) doc.version = CURRENT_DOC_VERSION
  return flipped
}

// `validateAssembly` deliberately tolerates a missing `kind` (kindless
// documents are a real historical shape, classified by workspace metadata), so
// the step's guard must too: a kindless document whose features include a
// `mate` is a kindless assembly, since a `mate` feature exists in no other
// document kind. An explicit non-assembly `kind` (the stamped-part protection)
// never flips, whatever its features carry.
function flipsMateOffsets(doc: DocRecord, features: DocRecord[]): boolean {
  if (doc.kind === 'assembly') return true
  if (doc.kind !== undefined) return false
  return features.some(feature => feature.kind === 'mate')
}

/** Negate one fixed mate's authored offset in place. A number flips sign, an
 *  expression string wraps as `-(...)` (the solve refuses such a mate today,
 *  but it must round-trip with the sign flipped), and a partial vector flips
 *  only the components it actually carries; an absent offset and any other
 *  shape are left for the validator to accept or reject. Answers whether the
 *  record was rewritten. */
function negateMateOffset(mate: DocRecord): boolean {
  const offset = mate.offset
  if (typeof offset === 'number') {
    mate.offset = negateOffsetNumber(offset)
    return true
  }
  if (typeof offset === 'string') {
    mate.offset = negateOffsetExpr(offset)
    return true
  }
  if (isRecord(offset)) {
    let touched = false
    for (const comp of ['x', 'y', 'z']) {
      const v = offset[comp]
      if (typeof v === 'number') {
        offset[comp] = negateOffsetNumber(v)
        touched = true
      } else if (typeof v === 'string') {
        offset[comp] = negateOffsetExpr(v)
        touched = true
      }
    }
    return touched
  }
  return false
}

/** The negation of an authored offset component. Zero stays `0` so the flip
 *  cannot author a `-0` that would round-trip into the YAML as junk. */
function negateOffsetNumber(v: number): number {
  return v === 0 ? 0 : -v
}

/** An expression negated with the parens operator precedence needs: a bare
 *  `a + b` would otherwise re-read as `(-a) + b`. The double paren on an
 *  already-wrapped expression is redundant but never wrong. */
function negateOffsetExpr(expr: string): string {
  return `-(${expr})`
}

// ─── primitive guards ───

function kindOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'a list'
  return `a ${typeof value}`
}

function fail(field: string, message: string): never {
  throw new DocValidationError(field, message)
}

function isRecord(value: unknown): value is DocRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRecordList(value: unknown, max: number): value is DocRecord[] {
  if (!Array.isArray(value) || value.length > max) return false
  for (let i = 0; i < value.length; i++) {
    if (!isRecord(value[i])) return false
  }
  return true
}

function checkRecord(value: unknown, field: string): DocRecord {
  if (!isRecord(value)) fail(field, `must be a mapping, got ${kindOf(value)}`)
  return value
}

// The one array guard every list goes through: length first, so a sparse
// billion-entry array is refused before anything walks it.
function checkList(value: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(value)) fail(field, `must be a list, got ${kindOf(value)}`)
  if (value.length > max) fail(field, `has ${value.length} entries, the limit is ${max}`)
  return value
}

// Index walk, never `forEach`: a sparse array's holes are skipped by the
// iterator forms, and a hole is exactly the malformed entry the guards exist to
// catch (a doc with holes reaches the builder as `undefined` features).
function eachEntry(list: unknown[], field: string, check: (value: unknown, field: string) => void): void {
  for (let i = 0; i < list.length; i++) check(list[i], `${field}[${i}]`)
}

function checkString(value: unknown, field: string): void {
  if (typeof value !== 'string') fail(field, `must be a string, got ${kindOf(value)}`)
}

function checkRef(value: unknown, field: string): void {
  if (typeof value !== 'string') fail(field, `must be a reference string, got ${kindOf(value)}`)
}

function checkId(value: unknown, field: string): void {
  if (typeof value !== 'string' || value === '') fail(field, `must be a non-empty id string, got ${kindOf(value)}`)
}

function checkBoolean(value: unknown, field: string): void {
  if (typeof value !== 'boolean') fail(field, `must be a boolean, got ${kindOf(value)}`)
}

function checkFiniteNumber(value: unknown, field: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(field, `must be a finite number, got ${typeof value === 'number' ? String(value) : kindOf(value)}`)
  }
}

function checkInteger(value: unknown, field: string, min = 0): void {
  checkFiniteNumber(value, field)
  const n = value as number
  if (!Number.isInteger(n) || n < min) fail(field, `must be an integer >= ${min}, got ${n}`)
}

function checkEnum(value: unknown, field: string, allowed: readonly string[]): void {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    fail(field, `must be one of ${allowed.map(a => `"${a}"`).join(', ')}, got ${JSON.stringify(value)}`)
  }
}

// A NumberOrExpr: a finite number, or an expression string the solve pipeline
// evaluates later. The string is length-capped because it reaches the
// expression evaluator.
function checkExpr(value: unknown, field: string): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(field, `must be finite, got ${String(value)}`)
    return
  }
  if (typeof value === 'string') {
    if (value.length > MAX_EXPRESSION_LENGTH) fail(field, `is longer than ${MAX_EXPRESSION_LENGTH} characters`)
    return
  }
  fail(field, `must be a number or an expression string, got ${kindOf(value)}`)
}

function checkOptional(record: DocRecord, key: string, field: string, check: (value: unknown, field: string) => void): void {
  const value = record[key]
  if (value === undefined) return
  check(value, `${field}.${key}`)
}

function checkVec3(value: unknown, field: string): void {
  const list = checkList(value, field, 3)
  if (list.length !== 3) fail(field, `must have 3 components, got ${list.length}`)
  eachEntry(list, field, checkFiniteNumber)
}

// A vector whose components may each be an expression: the linear pattern's
// manual step vector, where `["w/2", 0, 5]` is a length the variable table
// resolves. Every other VEC3 keeps the plain-number rule.
function checkExprVec3(value: unknown, field: string): void {
  const list = checkList(value, field, 3)
  if (list.length !== 3) fail(field, `must have 3 components, got ${list.length}`)
  eachEntry(list, field, checkExpr)
}

function checkRefList(value: unknown, field: string): void {
  const list = checkList(value, field, MAX_FEATURE_LIST)
  eachEntry(list, field, checkRef)
}

function checkRefOrRefList(value: unknown, field: string): void {
  if (Array.isArray(value)) checkRefList(value, field)
  else checkRef(value, field)
}

// A constraint operand names the locus or vertex a constraint points at. The
// app writes the wire spelling (`$entityId[vertexKey]`, `@builtin_origin`)
// from parseTarget, and the readers accept the resolved dict forms too:
// types/vertexRef's `{entity, point?}` and the solver's
// `{external_xy: [x, y]}` projected-origin form. A hand-authored or foreign
// document may carry either, so both are accepted here. Anything else is
// refused by field rather than dropped silently when the sketch lowers.
function checkReferenceOperand(value: unknown, field: string): void {
  if (typeof value === 'string') {
    if (value === '') fail(field, 'must not be an empty reference string')
    return
  }
  const operand = checkRecord(value, field)
  if (operand.external_xy !== undefined) {
    const xy = checkList(operand.external_xy, `${field}.external_xy`, 2)
    if (xy.length !== 2) fail(`${field}.external_xy`, `must have 2 components, got ${xy.length}`)
    eachEntry(xy, `${field}.external_xy`, checkFiniteNumber)
    return
  }
  checkId(operand.entity, `${field}.entity`)
  // The selector vocabulary is vertexKeys' VERTEX_POINT_KEYS, which is what
  // resolveVertexRef matches a dict point against; an unknown name makes the
  // constraint unresolvable, and the lowerer would drop it without a word.
  if (operand.point !== undefined && operand.point !== null) {
    if (typeof operand.point !== 'string' || !isVertexPointKey(operand.point)) {
      fail(`${field}.point`, `must be a vertex-point key, got ${JSON.stringify(operand.point)}`)
    }
  }
}

// The n-ary `refs` on a sugar constraint. The `ngon` sugar writes bare member
// operands (parseTarget strings) into PartConstraint.refs, and the lowering
// reads them as operands; the lowered solver wire carries `{role, ref}`
// records under the same key (lowerSketch builds them, codec.ts encodes
// them), and a foreign writer may persist that form, so both are accepted.
function checkReferenceOperandList(value: unknown, field: string): void {
  const list = checkList(value, field, MAX_FEATURE_LIST)
  for (let i = 0; i < list.length; i++) {
    const entryField = `${field}[${i}]`
    const entry = list[i]
    if (isRecord(entry) && (entry.role !== undefined || entry.ref !== undefined)) {
      if (typeof entry.role !== 'string' && typeof entry.role !== 'number') {
        fail(`${entryField}.role`, `must be a role name or code, got ${kindOf(entry.role)}`)
      }
      if (entry.ref === undefined) fail(`${entryField}.ref`, 'is required')
      checkReferenceOperand(entry.ref, `${entryField}.ref`)
      continue
    }
    checkReferenceOperand(entry, entryField)
  }
}

// A count that expands in the builder: an integer within the cap, or an
// expression string. The loader accepts a positive count, including the legacy
// count 1 an old document may carry; count 1 is legal now and keeps only the
// original. An expression is evaluated here with no variable context as a
// best-effort guard; a string whose value cannot be known yet (it names a
// document variable) passes and is checked again when the solver resolves it.
function checkCount(value: unknown, field: string): number | null {
  if (typeof value === 'number') {
    checkInteger(value, field, 1)
    if (value > MAX_ARRAY_COUNT) fail(field, `must be at most ${MAX_ARRAY_COUNT}, got ${value}`)
    return value
  }
  if (typeof value === 'string') {
    checkExpr(value, field)
    const resolved = evalExpr(value)
    if (Number.isFinite(resolved)) {
      if (!Number.isInteger(resolved) || resolved < 1) fail(field, `evaluates to ${resolved}, expected a positive integer`)
      if (resolved > MAX_ARRAY_COUNT) fail(field, `evaluates to ${resolved}, the limit is ${MAX_ARRAY_COUNT}`)
      return resolved
    }
    return null
  }
  fail(field, `must be a number or an expression string, got ${kindOf(value)}`)
}

// ─── feature validation ───

const DIRECTIONS = ['normal', 'reverse', 'symmetric'] as const
const OPERATIONS = ['add', 'cut', 'new'] as const
const PLANE_MODES = ['offset', 'three_point', 'plane_point', 'line_angle', 'edge_point', 'on_face', 'on_face_edge_angle', 'origin_rotation'] as const
const MATE_KINDS = [
  'fixed', 'sliding', 'rotating', 'sliding_rotating', 'tangential',
  'copy_rotation', 'spherical', 'parallel', 'parallel_plane_distance',
] as const

// origin_rotation names its own origin: a ref the query engine resolves (a vertex
// pick from `select`) or world coordinates, the one plane field that may carry
// coordinates at all.
function checkRefOrVec3(value: unknown, field: string): void {
  if (Array.isArray(value)) checkVec3(value, field)
  else checkRef(value, field)
}

// origin_rotation's turn axis: a world axis letter or a direction vector. It is
// deliberately not a ref, because the axis this mode turns about is a direction,
// not the edge ref transform's rotation_axis names.
const ROTATION_AXES = ['x', 'y', 'z'] as const

function checkRotationAxis(value: unknown, field: string): void {
  if (Array.isArray(value)) {
    checkVec3(value, field)
    return
  }
  checkEnum(value, field, ROTATION_AXES)
}

function checkPlaneDef(value: unknown, field: string): void {
  const def = checkRecord(value, field)
  checkOptional(def, 'mode', field, (v, f) => checkEnum(v, f, PLANE_MODES))
  for (const key of ['plane', 'p1', 'p2', 'p3', 'point', 'line', 'edge', 'face']) {
    checkOptional(def, key, field, checkRef)
  }
  for (const key of ['offset', 'angle', 'rotation', 'rotation_angle']) {
    checkOptional(def, key, field, checkExpr)
  }
  checkOptional(def, 'origin', field, checkRefOrVec3)
  checkOptional(def, 'rotation_axis', field, checkRotationAxis)
}

const HANDLE_MODES = ['start', 'end', 'both'] as const

function checkEntity(value: unknown, field: string): void {
  const entity = checkRecord(value, field)
  checkId(entity.id, `${field}.id`)
  checkString(entity.kind, `${field}.kind`)
  checkOptional(entity, 'construction', field, checkBoolean)
  if (entity.handles !== undefined) {
    // Handles exist only on a fit_spline: a line or spline carrying the field
    // would be a writer bug the loader must not silently accept.
    if (entity.kind !== 'fit_spline') {
      fail(`${field}.handles`, `is only valid on a fit_spline, not ${JSON.stringify(entity.kind)}`)
    }
    checkEnum(entity.handles, `${field}.handles`, HANDLE_MODES)
  }
}

/**
 * A fit_spline's initial block must be `2N + 2h` finite scalars with
 * `2 <= N <= 64`, where `h` is the handle count the entity's `handles` field
 * implies. A wrong length would make the lowerer's variable-size layout
 * disagree with the solver's `ParamLayout`, which is a hard error on the wire.
 */
function checkFitSplineInitial(
  entity: DocRecord,
  initial: DocRecord | null,
  field: string,
): void {
  if (entity.kind !== 'fit_spline') return
  const params = initial?.[entity.id as string]
  if (!Array.isArray(params)) {
    fail(`${field}.${String(entity.id)}`, 'a fit_spline needs an initial param list')
  }
  const handles = entity.handles === 'both' ? 2 : entity.handles === 'start' || entity.handles === 'end' ? 1 : 0
  const remaining = params.length - 2 * handles
  if (remaining < 4 || remaining % 2 !== 0) {
    fail(
      `${field}.${String(entity.id)}`,
      `has ${params.length} params, expected 2N + ${2 * handles} with N >= 2`,
    )
  }
  const points = remaining / 2
  if (points > MAX_FIT_POINTS) {
    fail(`${field}.${String(entity.id)}`, `has ${points} fit points, the limit is ${MAX_FIT_POINTS}`)
  }
}

// A sketch addresses its entities by id (constraint operands, the solve result
// keyed by entity id, delete targets), so two entries under one id make every
// one of those lookups ambiguous. A document can only reach this state through
// a hand edit or a broken writer: an add through the mutation path refuses a
// supplied id the sketch already holds.
function checkUniqueEntityIds(entities: unknown[], field: string): void {
  const seen = new Set<string>()
  for (let i = 0; i < entities.length; i++) {
    const entity = entities[i]
    if (!isRecord(entity) || typeof entity.id !== 'string') continue
    if (seen.has(entity.id)) {
      fail(`${field}[${i}].id`, `duplicates entity id ${JSON.stringify(entity.id)}; a sketch cannot hold two entities with the same id`)
    }
    seen.add(entity.id)
  }
}

// The keys a constraint carries an operand under: the eight lowerSketch's
// REF_KEYS resolve, plus `circle`, the `ngon` sugar's construction circle
// (PartConstraint.circle, read by the ngon lowering and the renderer).
const CONSTRAINT_OPERAND_KEYS = [
  'target', 'a', 'b', 'line', 'arc', 'point', 'point_a', 'point_b', 'circle',
] as const

function checkProjectionMembers(constraint: DocRecord, field: string): void {
  const members = checkRecord(constraint.members, `${field}.members`)
  const tokens = Object.keys(members)
  if (tokens.length > MAX_FEATURE_LIST) {
    fail(`${field}.members`, `has ${tokens.length} entries, the limit is ${MAX_FEATURE_LIST}`)
  }
  for (const token of tokens) {
    checkConstructionToken(token, `${field}.members`)
    checkId(members[token], `${field}.members[${JSON.stringify(token)}]`)
  }
  const constraintId = constraint.id as string
  const derived = deriveMemberIds(constraintId, tokens)
  for (const token of tokens) {
    // The id is the form derived from the constraint id and the construction
    // token (lengthened deterministically on a collision within the map). Storing
    // anything else is a document that claims an identity the solve will
    // immediately rewrite, so the loader refuses it by field.
    if (members[token] !== derived[token]) {
      fail(
        `${field}.members[${JSON.stringify(token)}]`,
        `must be ${JSON.stringify(derived[token])} (the id derived from the constraint id and the construction token), `
        + `got ${JSON.stringify(members[token])}`,
      )
    }
  }
}

function checkConstructionToken(value: unknown, field: string): void {
  if (typeof value !== 'string' || !/^u\|[0-9A-Za-z_]+$/.test(value)) {
    fail(field, `must be a construction UUID token (u|<uuid>), got ${JSON.stringify(value)}`)
  }
}

function checkConstraint(value: unknown, field: string): void {
  const constraint = checkRecord(value, field)
  checkId(constraint.id, `${field}.id`)
  checkString(constraint.kind, `${field}.kind`)
  // A kind neither the wire table nor a lowering names can never reach a
  // residual: lowerSketch fails loud on one now, so the boundary refuses the
  // document by field rather than letting a hand-edited kind fault a solve.
  // This is also what keeps the solver-side throw a programming-error guard.
  // Unlike an unknown feature kind (accepted below for forward compatibility),
  // an unknown constraint kind cannot solve in this build at all: the wire
  // table has no code for it, so refusing is the honest reading.
  const kind = constraint.kind as string
  if (!isDocumentConstraintKind(kind)) {
    fail(`${field}.kind`, `is not a constraint kind the sketch lowering can read, got ${JSON.stringify(kind)}`)
  }
  for (const key of ['value', 'x', 'y', 'sign']) {
    checkOptional(constraint, key, field, checkFiniteNumber)
  }
  // A driven row is a measurement, so the flag is true or absent. The capability
  // check keeps a hand-edited geometric row from loading as a silent no-op.
  checkOptional(constraint, 'driven', field, (v, f) => {
    if (v !== true) fail(f, `must be true when present, got ${JSON.stringify(v)}`)
    if (!isDrivableConstraintKind(kind)) {
      fail(f, `is not allowed on ${kind}; only dimension constraints can be driven`)
    }
  })
  // A held row is a geometric driver kept on purpose. True or absent, and the
  // same capability gate the applier and the drive use; a value-bearing row can
  // be redundant too, but that is a driven dimension instead.
  checkOptional(constraint, 'hold', field, (v, f) => {
    if (v !== true) fail(f, `must be true when present, got ${JSON.stringify(v)}`)
    if (!isHoldableConstraintKind(kind)) {
      fail(f, `is not allowed on ${kind}; only valueless geometric constraints can be held`)
    }
  })
  for (const key of CONSTRAINT_OPERAND_KEYS) {
    checkOptional(constraint, key, field, checkReferenceOperand)
  }
  // `host` names another constraint by id (PartConstraint.host), not an entity
  // ref: the dock lowering looks it up among the feature's constraints.
  checkOptional(constraint, 'host', field, checkId)
  // An axis selector name, not a ref: lowerSketch maps it through its own
  // AxisCode table and refuses an unknown one there by name.
  checkOptional(constraint, 'axis', field, checkString)
  checkOptional(constraint, 'refs', field, checkReferenceOperandList)
  checkOptional(constraint, 'pos', field, (v, f) => {
    const list = checkList(v, f, 2)
    if (list.length !== 2) fail(f, `must have 2 components, got ${list.length}`)
    eachEntry(list, f, checkFiniteNumber)
  })
  checkOptional(constraint, 'source', field, checkString)
  if (constraint.kind === 'projection') {
    if (constraint.source === undefined) {
      fail(`${field}.source`, `is required for a projection constraint`)
    }
    const source = constraint.source as string
    const faceSource = isFaceProjectionSource(source)
    // A face projection has two shapes. The live form has no target and derives
    // its members; the legacy held-centroid form (written before the live form
    // existed, and by an older drive face pick) keeps a target and one point
    // entity, exactly like an edge projection. Both load; only the targetless
    // form may carry the derived member map.
    if (!faceSource && constraint.target === undefined) {
      fail(`${field}.target`, `is required for a non-face projection`)
    }
    const derivedForm = faceSource && constraint.target === undefined
    if (constraint.members !== undefined) {
      if (!derivedForm) {
        fail(`${field}.members`, `is only valid on a face projection without a target`)
      }
      checkProjectionMembers(constraint, field)
    }
    if (constraint.excluded !== undefined) {
      if (!derivedForm) {
        fail(`${field}.excluded`, `is only valid on a face projection without a target`)
      }
      const excluded = checkList(constraint.excluded, `${field}.excluded`, MAX_FEATURE_LIST)
      eachEntry(excluded, `${field}.excluded`, checkConstructionToken)
    }
    if (constraint.construction !== undefined) {
      if (!derivedForm) {
        fail(`${field}.construction`, `is only valid on a face projection without a target`)
      }
      checkBoolean(constraint.construction, `${field}.construction`)
    }
  } else if (constraint.members !== undefined || constraint.excluded !== undefined) {
    fail(`${field}.members`, `is only valid on a projection constraint`)
  } else if (constraint.construction !== undefined) {
    fail(`${field}.construction`, `is only valid on a projection constraint`)
  }
}

/**
 * A group's members are whole authored entities or single points of one sketch,
 * spelled the way every writer emits them: `$<eid>` or `$<eid><key>`. A member
 * that names no entity, a point key the entity's kind does not carry, an entity
 * held by a `projection`, a repeated whole-plus-point pair, or a lone point
 * cannot be held rigidly: the solver would either drop the group row (the
 * stale-ref path) or fight the projection's pin, so the document is refused by
 * field instead of loading a constraint that cannot solve. A dict member is
 * refused too: `PartTarget` is a string and no walker reads the pair form.
 */
function checkGroupConstraints(feature: DocRecord, field: string): void {
  if (feature.kind !== 'sketch') return
  const entityIds = new Set<string>()
  const infoById = new Map<string, { kind: string; nParams?: number; handles?: 'start' | 'end' | 'both' }>()
  const initial = isRecord(feature.initial) ? feature.initial : {}
  for (const entity of Array.isArray(feature.entities) ? feature.entities : []) {
    if (!isRecord(entity) || typeof entity.id !== 'string' || typeof entity.kind !== 'string') continue
    entityIds.add(entity.id)
    const handles = entity.handles === 'start' || entity.handles === 'end' || entity.handles === 'both'
      ? entity.handles
      : undefined
    const params = initial[entity.id]
    infoById.set(entity.id, {
      kind: entity.kind,
      nParams: Array.isArray(params) ? params.length : undefined,
      handles,
    })
  }
  const constraints = Array.isArray(feature.constraints) ? feature.constraints : []
  const projected = new Set<string>()
  for (const constraint of constraints) {
    if (!isRecord(constraint) || constraint.kind !== 'projection') continue
    if (typeof constraint.target !== 'string') continue
    projected.add(constraint.target.replace(/^\$/, ''))
  }
  for (let i = 0; i < constraints.length; i++) {
    const constraint = constraints[i]
    if (!isRecord(constraint) || constraint.kind !== 'group') continue
    const refsField = `${field}.constraints[${i}].refs`
    if (!Array.isArray(constraint.refs) || constraint.refs.length === 0) {
      fail(refsField, 'a group needs at least one member')
    }
    const whole = new Set<string>()
    // A Point's `xy` and its bare entity ref are the same whole member, so the
    // two spellings together are a duplicate like any other whole-plus-point.
    const bareWhole = new Set<string>()
    const xyWhole = new Set<string>()
    const points = new Map<string, string[]>()
    for (let j = 0; j < constraint.refs.length; j++) {
      const ref = constraint.refs[j]
      const refField = `${refsField}[${j}]`
      let id: string | null = null
      let point: string | undefined
      // Every writer emits the wire form `$<eid>` / `$<eid><key>`; a dict ref
      // would resolve here but no walker reads it (`PartTarget` is a string).
      if (typeof ref === 'string' && ref.startsWith('$')) {
        const resolved = resolveVertexRef(entityIds, ref)
        if (resolved === null) fail(refField, `names no entity in this sketch, got ${JSON.stringify(ref)}`)
        id = resolved.entity
        point = resolved.point
      } else {
        fail(refField, `must name an authored entity or point, got ${JSON.stringify(ref)}`)
      }
      if (id === null) fail(refField, `must name an authored entity or point, got ${JSON.stringify(ref)}`)
      if (projected.has(id)) {
        fail(refField, `names projected entity ${JSON.stringify(id)}; a group holds authored entities`)
      }
      if (point !== undefined) {
        const info = infoById.get(id)
        const keys = info === undefined ? undefined : entityPointKeys(info.kind, info.nParams, info.handles)
        if (info !== undefined && keys !== undefined && !keys.has(point)) {
          fail(refField, `names point ${JSON.stringify(point)}, not a point of ${info.kind} ${JSON.stringify(id)}`)
        }
        // A Point's single vertex `xy` is the entity itself; the applier stores
        // it as `$P`, so the whole/point rules read the same either way.
        if (info?.kind === 'point' && point === 'xy') {
          if (bareWhole.has(id)) {
            fail(refsField, `names entity ${JSON.stringify(id)} both whole and by point; drop the duplicate`)
          }
          xyWhole.add(id)
          whole.add(id)
          continue
        }
        points.set(id, [...(points.get(id) ?? []), point])
      } else {
        if (xyWhole.has(id)) {
          fail(refsField, `names entity ${JSON.stringify(id)} both whole and by point; drop the duplicate`)
        }
        bareWhole.add(id)
        whole.add(id)
      }
    }
    for (const id of whole) {
      if (points.has(id)) {
        fail(refsField, `names entity ${JSON.stringify(id)} both whole and by point; drop the duplicate`)
      }
    }
    // A single point removes no DOF of its own: the pair is the group's whole
    // translation. One whole entity stays legal because it also holds a shape.
    const pointCount = [...points.values()].reduce((n, list) => n + list.length, 0)
    if (whole.size === 0 && pointCount === 1) {
      fail(refsField, 'a group needs at least two points, or one whole entity')
    }
  }
}

function checkInitial(value: unknown, field: string): void {
  const initial = checkRecord(value, field)
  const keys = Object.keys(initial)
  if (keys.length > MAX_FEATURE_LIST) fail(field, `has ${keys.length} entries, the limit is ${MAX_FEATURE_LIST}`)
  for (const key of keys) {
    const params = checkList(initial[key], `${field}.${key}`, MAX_INITIAL_PARAMS)
    eachEntry(params, `${field}.${key}`, checkFiniteNumber)
  }
}

function checkExtrude(sub: DocRecord, field: string): void {
  checkOptional(sub, 'sketch', field, checkRefOrRefList)
  checkOptional(sub, 'distance', field, checkExpr)
  // `depth` is the kernel's legacy alias for the same field, so a document that
  // stores it is held to the same expression contract.
  checkOptional(sub, 'depth', field, checkExpr)
  // An empty taper is the documented clear, not a zero angle: drop it so the
  // loaded document reads exactly like one that never authored the key.
  if (sub.taper === '') delete sub.taper
  else checkOptional(sub, 'taper', field, checkExpr)
  // The same clear applies to a twist: an empty angle is the straight prism,
  // and the loaded document should carry no key rather than a zero.
  if (sub.twist === '') delete sub.twist
  else checkOptional(sub, 'twist', field, checkExpr)
  checkOptional(sub, 'direction', field, (v, f) => checkEnum(v, f, DIRECTIONS))
  checkOptional(sub, 'termination', field, (v, f) => checkEnum(v, f, ['blind', 'up_to', 'up_to_next', 'through_all']))
  // A through_all cut is sized from the bodies, so no distance is required
  // (and none is stored). Every other termination reads it, directly or as the
  // up-to fallback; either spelling satisfies the requirement.
  const storedDistance = sub.distance ?? sub.depth
  if (sub.termination !== 'through_all' && storedDistance === undefined) {
    fail(`${field}.distance`, 'is required unless termination is through_all')
  }
  checkOptional(sub, 'up_to', field, checkRef)
  checkOptional(sub, 'up_to_offset', field, checkExpr)
  checkOptional(sub, 'up_to_start', field, (v, f) => checkEnum(v, f, ['sketch', 'surface']))
  checkOptional(sub, 'operation', field, (v, f) => checkEnum(v, f, OPERATIONS))
  checkOptional(sub, 'merge_target', field, checkRef)
}

function checkRevolve(sub: DocRecord, field: string): void {
  checkOptional(sub, 'sketch', field, checkRefOrRefList)
  checkOptional(sub, 'angle', field, checkExpr)
  checkOptional(sub, 'direction', field, (v, f) => checkEnum(v, f, DIRECTIONS))
  checkOptional(sub, 'axis', field, checkRef)
  checkOptional(sub, 'operation', field, (v, f) => checkEnum(v, f, OPERATIONS))
  checkOptional(sub, 'merge_target', field, checkRef)
}

function checkSweep(sub: DocRecord, field: string): void {
  checkOptional(sub, 'sketch', field, checkRefOrRefList)
  checkOptional(sub, 'path', field, checkRefOrRefList)
  checkOptional(sub, 'transition', field, (v, f) => checkEnum(v, f, ['mitre', 'round'] as const))
  checkOptional(sub, 'multisection', field, checkBoolean)
  checkOptional(sub, 'operation', field, (v, f) => checkEnum(v, f, OPERATIONS))
  checkOptional(sub, 'merge_target', field, checkRef)
}

function checkWrap(sub: DocRecord, field: string): void {
  checkOptional(sub, 'sketch', field, checkRefOrRefList)
  checkOptional(sub, 'target', field, checkRef)
  checkOptional(sub, 'height', field, checkPositiveExpr)
  checkOptional(sub, 'operation', field, (v, f) => checkEnum(v, f, OPERATIONS))
  checkOptional(sub, 'merge_target', field, checkRef)
}

function checkFillet(sub: DocRecord, field: string): void {
  checkOptional(sub, 'edges', field, checkRefList)
  checkOptional(sub, 'radius', field, checkExpr)
}

function checkChamfer(sub: DocRecord, field: string): void {
  checkOptional(sub, 'edges', field, checkRefList)
  checkOptional(sub, 'distance', field, checkExpr)
  checkOptional(sub, 'kind', field, (v, f) => checkEnum(v, f, ['distance', 'angle_distance', 'two_distance']))
  checkOptional(sub, 'angle', field, checkExpr)
  checkOptional(sub, 'distance2', field, checkExpr)
  checkOptional(sub, 'reverse', field, (v, f) => {
    if (typeof v !== 'boolean') fail(f, `must be a boolean, got ${JSON.stringify(v)}`)
  })
}

// A positive NumberOrExpr: a positive finite number, or a string that is either
// unresolvable now (it names a document variable) or evaluates positive. A
// thickness of 0 or less builds nothing or an inverted solid, so it is refused
// at the boundary rather than at solve time.
function checkPositiveExpr(value: unknown, field: string): void {
  checkExpr(value, field)
  if (typeof value === 'number') {
    if (!(value > 0)) fail(field, `must be positive, got ${value}`)
    return
  }
  const resolved = evalExpr(value as string)
  if (Number.isFinite(resolved) && resolved <= 0) {
    fail(field, `evaluates to ${resolved}, expected a positive number`)
  }
}

function checkShell(sub: DocRecord, field: string): void {
  checkOptional(sub, 'faces', field, checkRefList)
  checkOptional(sub, 'thickness', field, checkPositiveExpr)
  checkOptional(sub, 'direction', field, (v, f) => checkEnum(v, f, ['inward', 'outward']))
  checkOptional(sub, 'join', field, (v, f) => checkEnum(v, f, ['sharp', 'arc']))
  checkOptional(sub, 'source_body', field, checkRef)
}

function checkMoveFace(sub: DocRecord, field: string): void {
  checkOptional(sub, 'faces', field, checkRefList)
  // Signed: 0 is the identity, negative removes material, so no positivity gate.
  checkOptional(sub, 'distance', field, checkExpr)
}

function checkBooleanDef(sub: DocRecord, field: string): void {
  checkOptional(sub, 'operation', field, (v, f) => checkEnum(v, f, ['union', 'subtract', 'intersect']))
  checkOptional(sub, 'target', field, checkRef)
  checkOptional(sub, 'tools', field, checkRefList)
  checkOptional(sub, 'keep_tools', field, checkBoolean)
  // Optional and absent means 0, so there is no migration rung.
  checkOptional(sub, 'clearance', field, checkExpr)
}

function arrayCellsProblem(x: number | null, y: number | null): string | null {
  if (x === null || y === null || x * y <= MAX_ARRAY_CELLS) return null
  return `count x count_2 is ${x * y}, the limit is ${MAX_ARRAY_CELLS}`
}

/** The refusal the loader would give an array count, as a message or null. The
 *  editor, the setter mutations and the loader all decide through this, so a
 *  value one of them accepts never makes the document unloadable. `other` is the
 *  second direction's count, for the cells cap. A string is an expression: a
 *  value that evaluates is judged, while one that names a variable still
 *  unknown passes here and is checked when it resolves.
 *
 *  Count 1 is legal: it keeps only the original and is a quiet no-op, never a
 *  warning. That is why there is no 1x1 rule any more either. */
export function arrayCountProblem(
  field: 'count' | 'count_2',
  value: number | string,
  other?: number | string | null,
): string | null {
  const resolved = typeof value === 'string' ? evalExpr(value) : value
  if (typeof resolved !== 'number' || !Number.isFinite(resolved)) return null
  const sibling = typeof other === 'string' ? evalExpr(other) : other ?? null
  const otherCount = typeof sibling === 'number' && Number.isFinite(sibling) ? sibling : null
  if (!Number.isInteger(resolved) || resolved < 1) {
    return `must be a whole number of at least 1; 1 keeps only the original, got ${resolved}`
  }
  if (resolved > MAX_ARRAY_COUNT) return `must be at most ${MAX_ARRAY_COUNT}, got ${resolved}`
  return field === 'count_2' ? arrayCellsProblem(otherCount, resolved) : null
}

function checkDeletePart(sub: DocRecord, field: string): void {
  checkOptional(sub, 'bodies', field, checkRefList)
}

// No scalar params: `faces` is the whole spec. A non-array `faces` is refused.
function checkDeleteFace(sub: DocRecord, field: string): void {
  checkOptional(sub, 'faces', field, checkRefList)
}

// The hole's cosmetic thread spec: a designation whose nominal and pitch must
// agree with the table when the table knows it. A doc that carries an unknown
// designation still loads (the thread is metadata and changes no geometry), but
// its pair is checked against the entry when there is one, so a hand-typed M6
// with M8's numbers cannot pass as a valid thread.
function checkThread(value: unknown, field: string): void {
  const thread = checkRecord(value, field)
  if (typeof thread.designation !== 'string' || thread.designation === '') {
    fail(`${field}.designation`, 'must be a non-empty thread designation')
  }
  checkFiniteNumber(thread.nominal, `${field}.nominal`)
  checkFiniteNumber(thread.pitch, `${field}.pitch`)
  if ((thread.nominal as number) <= 0) fail(`${field}.nominal`, 'must be positive')
  if ((thread.pitch as number) <= 0) fail(`${field}.pitch`, 'must be positive')
  const entry = threadEntry(thread.designation as string)
  if (entry !== null) {
    if (Math.abs((thread.nominal as number) - entry.nominal) > 1e-9) {
      fail(`${field}.nominal`, `${thread.designation} names ${entry.nominal} mm, got ${thread.nominal}`)
    }
    if (Math.abs((thread.pitch as number) - entry.pitch) > 1e-9) {
      fail(`${field}.pitch`, `${thread.designation} has a ${entry.pitch} mm pitch, got ${thread.pitch}`)
    }
  }
}

function checkHole(sub: DocRecord, field: string): void {
  checkOptional(sub, 'sketch', field, checkRef)
  checkOptional(sub, 'diameter', field, checkExpr)
  checkOptional(sub, 'depth_mode', field, (v, f) => checkEnum(v, f, ['blind', 'through_all']))
  // A through_all bore is sized by the target body, so no depth is required
  // (and none is stored). A blind bore must say how deep it goes.
  if (sub.depth_mode === 'blind' && sub.depth === undefined) {
    fail(`${field}.depth`, 'is required for a blind hole')
  }
  checkOptional(sub, 'depth', field, checkExpr)
  checkOptional(sub, 'direction', field, (v, f) => checkEnum(v, f, ['normal', 'reverse']))
  checkOptional(sub, 'target', field, checkRef)
  checkOptional(sub, 'style', field, (v, f) => checkEnum(v, f, ['simple', 'counterbore', 'countersink']))
  checkOptional(sub, 'cb_diameter', field, checkExpr)
  checkOptional(sub, 'cb_depth', field, checkExpr)
  checkOptional(sub, 'cs_angle', field, checkExpr)
  checkOptional(sub, 'tip', field, (v, f) => checkEnum(v, f, ['flat', 'drill_point']))
  checkOptional(sub, 'tip_angle', field, checkExpr)
  checkOptional(sub, 'thread', field, checkThread)
  checkOptional(sub, 'thread_depth', field, checkExpr)
}

function checkTransform(sub: DocRecord, field: string): void {
  checkOptional(sub, 'bodies', field, checkRefList)
  checkOptional(sub, 'operation', field, (v, f) => checkEnum(v, f, ['new', 'replace']))
  checkOptional(sub, 'translation', field, checkVec3)
  for (const key of ['translation_from', 'translation_to', 'rotation_axis', 'scale_center_from']) {
    checkOptional(sub, key, field, checkRef)
  }
  checkOptional(sub, 'rotation_angle', field, checkExpr)
  for (const key of ['rotation_euler', 'rotation_axis_origin', 'rotation_axis_direction', 'scale_center']) {
    checkOptional(sub, key, field, checkVec3)
  }
  checkOptional(sub, 'scale', field, checkExpr)
}

function checkMirror(sub: DocRecord, field: string): void {
  checkOptional(sub, 'subject', field, (v, f) => checkEnum(v, f, ['body', 'feature']))
  checkOptional(sub, 'body', field, checkRef)
  checkOptional(sub, 'source_features', field, checkRefList)
  checkOptional(sub, 'target_body', field, checkRef)
  checkOptional(sub, 'plane', field, checkRef)
  checkOptional(sub, 'keep_original', field, checkBoolean)
  checkOptional(sub, 'merge', field, checkBoolean)
}

const SPLIT_KEEP = ['above', 'below', 'both'] as const

function checkSplit(sub: DocRecord, field: string): void {
  checkOptional(sub, 'bodies', field, checkRefList)
  checkOptional(sub, 'plane', field, checkRef)
  checkOptional(sub, 'keep', field, (v, f) => checkEnum(v, f, SPLIT_KEEP))
}

// The rows both pattern kinds share: what is repeated, and how a body subject
// applies. The feature subject inherits the source's operation, so `operation`
// is body-only in the editor but still tolerated here.
function checkPatternSource(sub: DocRecord, field: string): void {
  checkOptional(sub, 'subject', field, (v, f) => checkEnum(v, f, ['body', 'feature']))
  checkOptional(sub, 'source_body', field, checkRef)
  // The current multi-source list, and the singular spelling a document written
  // before 2026-11 carries. The loader's ladder folds the scalar, but a stamped
  // document skips the ladder, so the boundary still accepts it and the kernel
  // reads it as a one-element list.
  checkOptional(sub, 'source_features', field, checkRefList)
  checkOptional(sub, 'source_feature', field, checkRef)
  checkOptional(sub, 'target_body', field, checkRef)
  checkOptional(sub, 'operation', field, (v, f) => checkEnum(v, f, ['add', 'new']))
}

const LINEAR_DIRECTION_MODES_DOC = ['direction_distance', 'directive_length', 'manual'] as const

function checkLinearPattern(sub: DocRecord, field: string): void {
  checkPatternSource(sub, field)
  // count is the total instance count on direction 1, the source included.
  // Count 1 is legal: the original passes through untouched. The loader accepts
  // the same quiet 1x1 the instance model treats as a no-op.
  if (sub.count !== undefined) checkCount(sub.count, `${field}.count`)
  if (sub.count_2 !== undefined) checkCount(sub.count_2, `${field}.count_2`)
  checkCountGridProblem(sub, field)
  for (const key of ['pitch', 'pitch_2']) {
    if (sub[key] !== undefined) checkExpr(sub[key], `${field}.${key}`)
  }
  // The direction vector is a step in manual mode and a direction otherwise;
  // each mode keeps the other's fields in the document, so both spellings are
  // accepted here whatever the stored mode (the drive refuses a field the mode
  // does not read).
  for (const key of ['direction', 'direction_2']) {
    checkOptional(sub, key, field, checkExprVec3)
  }
  for (const key of ['direction_query', 'direction_2_query']) {
    checkOptional(sub, key, field, checkRef)
  }
  for (const key of ['direction_mode', 'direction_2_mode']) {
    checkOptional(sub, key, field, (v, f) => checkEnum(v, f, LINEAR_DIRECTION_MODES_DOC))
  }
  for (const key of ['invert', 'invert_2', 'centered', 'centered_2', 'second_direction']) {
    checkOptional(sub, key, field, checkBoolean)
  }
  checkSkip(sub, field)
}

function checkCircularPattern(sub: DocRecord, field: string): void {
  checkPatternSource(sub, field)
  if (sub.count !== undefined) checkCount(sub.count, `${field}.count`)
  // The sweep is a magnitude in degrees; reversing it is `invert_axis`, so a
  // negative angle is refused here instead of at solve time.
  if (sub.angle !== undefined) {
    checkExpr(sub.angle, `${field}.angle`)
    if (typeof sub.angle === 'number' && sub.angle < 0) {
      fail(`${field}.angle`, `must be a non-negative number of degrees, got ${sub.angle}`)
    }
  }
  checkOptional(sub, 'equal_spacing', field, checkBoolean)
  for (const key of ['centered', 'invert_axis']) checkOptional(sub, key, field, checkBoolean)
  for (const key of ['axis_origin', 'axis_direction']) checkOptional(sub, key, field, checkVec3)
  checkOptional(sub, 'axis', field, checkRef)
  checkSkip(sub, field, false)
}

// The path is optional on purpose: the app's bare add lands a half-configured
// feature and the kernel refuses it by name, so requiring it here would refuse
// the document the add itself writes.
function checkCurvePattern(sub: DocRecord, field: string): void {
  checkPatternSource(sub, field)
  checkOptional(sub, 'path', field, checkRefOrRefList)
  if (sub.count !== undefined) checkCount(sub.count, `${field}.count`)
  checkOptional(sub, 'spacing', field, (v, f) => checkEnum(v, f, ['equal', 'distance']))
  if (sub.distance !== undefined) checkExpr(sub.distance, `${field}.distance`)
  for (const key of ['reverse']) checkOptional(sub, key, field, checkBoolean)
  checkOptional(sub, 'orientation', field, (v, f) => checkEnum(v, f, ['tangent', 'normal_to', 'fixed']))
  checkOptional(sub, 'normal_ref', field, checkRef)
  // One dimension along the path: a grid cell addresses nothing here.
  checkSkip(sub, field, false, 'a curve pattern')
}

// One `targets` list drives the copies; a bare add lands a half-configured
// feature and the kernel refuses it, so no field is required here. The retired
// `sketch` field is still checked when present (the kernel reads it as the
// leading target) and is no longer refused beside `targets`: the migration
// merges the pair and the applier always writes the one list.
function checkInstancePattern(sub: DocRecord, field: string): void {
  checkPatternSource(sub, field)
  checkOptional(sub, 'sketch', field, checkRef)
  checkOptional(sub, 'targets', field, checkRefList)
  checkOptional(sub, 'reference', field, checkRef)
  checkOptional(sub, 'orientation', field, (v, f) => checkEnum(v, f, ['normal', 'fixed']))
  checkOptional(sub, 'reverse_normal', field, checkBoolean)
  checkSkip(sub, field, false, 'an instance pattern')
}

/** The second direction's cell cap, the same pair rule the rectangular array
 *  had. Only two literal counts can be judged here; an expression is checked
 *  after it resolves. */
function checkCountGridProblem(sub: DocRecord, field: string): void {
  if (sub.second_direction !== true) return
  const x = typeof sub.count === 'number' ? sub.count : null
  const y = typeof sub.count_2 === 'number' ? sub.count_2 : null
  const problem = arrayCellsProblem(x, y)
  if (problem !== null) fail(`${field}.count`, problem)
}

/** Skip Instances is a list of signed 1D indices or `[column, row]` cells. A
 *  zero is the original, which cannot be skipped; anything else the parser
 *  could not have produced is refused here instead of reaching the kernel. A
 *  circular pattern has no grid, so a cell there names nothing and is refused
 *  rather than loaded as a permanently stale entry. */
function checkSkip(sub: DocRecord, field: string, allowCells = true, feature = 'a circular pattern'): void {
  const skip = sub.skip
  if (skip === undefined) return
  if (!Array.isArray(skip)) fail(`${field}.skip`, `must be a list of instance numbers, got ${kindOf(skip)}`)
  if (skip.length > MAX_ARRAY_COUNT) {
    fail(`${field}.skip`, `must hold at most ${MAX_ARRAY_COUNT} entries, got ${skip.length}`)
  }
  const problem = skipProblem(skip)
  if (problem !== null) fail(`${field}.skip`, problem)
  if (!allowCells && skip.some((entry) => Array.isArray(entry))) {
    fail(`${field}.skip`, `must be whole instance numbers; ${feature} has no grid cells`)
  }
}

function checkVariable(sub: DocRecord, field: string): void {
  checkOptional(sub, 'expression', field, checkExpr)
  checkOptional(sub, 'value', field, checkFiniteNumber)
  checkOptional(sub, 'unit', field, checkString)
}

const HELIX_MODES = ['pitch_turns', 'pitch_height', 'turns_height', 'angle_turns', 'angle_height'] as const
const HELIX_HANDS = ['right', 'left'] as const
const HELIX_RADIUS_MODES = ['derived', 'entered'] as const

function checkHelix(sub: DocRecord, field: string): void {
  checkOptional(sub, 'reference', field, checkRef)
  checkOptional(sub, 'radius_mode', field, (v, f) => checkEnum(v, f, HELIX_RADIUS_MODES))
  checkOptional(sub, 'mode', field, (v, f) => checkEnum(v, f, HELIX_MODES))
  checkOptional(sub, 'hand', field, (v, f) => checkEnum(v, f, HELIX_HANDS))
  checkOptional(sub, 'direction', field, (v, f) => checkEnum(v, f, ['normal', 'reverse']))
  checkOptional(sub, 'height_from_reference', field, checkBoolean)
  for (const key of ['radius', 'pitch', 'turns', 'height', 'helix_angle', 'offset', 'start_angle']) {
    checkOptional(sub, key, field, checkExpr)
  }
  // The one range the parametrisation cannot cross: 0 and 90 are degenerate, so
  // a literal angle outside (0, 90) is refused here. An expression is checked
  // when the solver resolves it.
  const angle = sub.helix_angle
  if (typeof angle === 'number' && (angle <= 0 || angle >= 90)) {
    fail(`${field}.helix_angle`, `must be between 0 and 90 degrees, got ${angle}`)
  }
}

function checkImportStep(sub: DocRecord, field: string): void {
  checkOptional(sub, 'file_id', field, checkString)
  checkOptional(sub, 'file_data', field, checkString)
  checkOptional(sub, 'scale', field, checkExpr)
}

// One entry per feature kind that carries a sub-definition. An unknown kind is
// accepted: the solver refuses it by name, and a forward-compatible reader must
// not reject a document a newer version wrote. A Map, not a record, so a hostile
// `kind: __proto__` cannot reach Object.prototype's members.
const FEATURE_DEF_CHECKS = new Map<string, (sub: DocRecord, field: string) => void>([
  ['extrude', checkExtrude],
  ['revolve', checkRevolve],
  ['sweep', checkSweep],
  ['wrap', checkWrap],
  ['fillet', checkFillet],
  ['chamfer', checkChamfer],
  ['shell', checkShell],
  ['move_face', checkMoveFace],
  ['delete_face', checkDeleteFace],
  ['boolean', checkBooleanDef],
  ['linear_pattern', checkLinearPattern],
  ['circular_pattern', checkCircularPattern],
  ['curve_pattern', checkCurvePattern],
  ['instance_pattern', checkInstancePattern],
  ['delete_body', checkDeletePart],
  ['hole', checkHole],
  ['transform', checkTransform],
  ['mirror', checkMirror],
  ['split', checkSplit],
  ['variable', checkVariable],
  ['helix', checkHelix],
  ['import_step', checkImportStep],
])

function checkFeatureDefs(feature: DocRecord, field: string): void {
  const kind = feature.kind as string
  const check = FEATURE_DEF_CHECKS.get(kind)
  if (check && feature[kind] !== undefined) {
    const sub = checkRecord(feature[kind], `${field}.${kind}`)
    check(sub, `${field}.${kind}`)
  }
  if (feature.definition !== undefined) checkPlaneDef(feature.definition, `${field}.definition`)
}

function checkFeature(value: unknown, field: string): void {
  const feature = checkRecord(value, field)
  checkId(feature.id, `${field}.id`)
  checkString(feature.kind, `${field}.kind`)
  for (const key of ['label', 'file_id', 'file_data']) checkOptional(feature, key, field, checkString)
  for (const key of ['plane', 'drag_anchor']) checkOptional(feature, key, field, checkRef)
  for (const key of ['visible', 'suppressed', 'auto_hidden']) checkOptional(feature, key, field, checkBoolean)
  if (feature.entities !== undefined) {
    const entities = checkList(feature.entities, `${field}.entities`, MAX_FEATURE_LIST)
    eachEntry(entities, `${field}.entities`, checkEntity)
    checkUniqueEntityIds(entities, `${field}.entities`)
  }
  if (feature.constraints !== undefined) {
    const constraints = checkList(feature.constraints, `${field}.constraints`, MAX_FEATURE_LIST)
    eachEntry(constraints, `${field}.constraints`, checkConstraint)
  }
  checkGroupConstraints(feature, field)
  if (feature.initial !== undefined) checkInitial(feature.initial, `${field}.initial`)
  if (Array.isArray(feature.entities)) {
    const initial = isRecord(feature.initial) ? feature.initial : null
    for (const entity of feature.entities) {
      if (isRecord(entity)) checkFitSplineInitial(entity, initial, `${field}.initial`)
    }
  }
  checkFeatureDefs(feature, field)
}

// ─── document validation ───

function checkVersionFields(doc: DocRecord): void {
  if (doc.version !== undefined) checkInteger(doc.version, 'version')
  if (doc.oversolved !== undefined) checkInteger(doc.oversolved, 'oversolved')
}

function checkPartStyle(value: unknown, field: string): void {
  const style = checkRecord(value, field)
  for (const key of Object.keys(style)) {
    const entry = checkRecord(style[key], `${field}.${key}`)
    for (const name of ['name', 'color', 'created_by']) checkOptional(entry, name, `${field}.${key}`, checkString)
    checkOptional(entry, 'visible', `${field}.${key}`, checkBoolean)
    for (const num of ['transparency', 'metalness', 'roughness', 'transmission']) {
      checkOptional(entry, num, `${field}.${key}`, checkFiniteNumber)
    }
  }
}

function checkFeatures(doc: DocRecord, field: string, check: (value: unknown, field: string) => void): void {
  if (doc.features === undefined) return
  const features = checkList(doc.features, field, MAX_FEATURES)
  eachEntry(features, field, check)
}

function validatePart(doc: DocRecord): void {
  checkVersionFields(doc)
  if (doc.kind !== undefined) {
    if (doc.kind === 'assembly') fail('kind', `must be "part" for a part document, got ${JSON.stringify(doc.kind)}`)
    if (doc.kind !== 'part') fail('kind', `must be "part", got ${JSON.stringify(doc.kind)}`)
  }
  if (doc.rollback !== undefined) checkInteger(doc.rollback, 'rollback')
  if (doc.length_unit !== undefined && !isLengthUnit(doc.length_unit)) {
    fail('length_unit', `must be "mm" or "inch", got ${JSON.stringify(doc.length_unit)}`)
  }
  checkFeatures(doc, 'features', checkFeature)
  if (doc.part_style !== undefined) checkPartStyle(doc.part_style, 'part_style')
}

function checkTransform3D(value: unknown, field: string): void {
  const transform = checkRecord(value, field)
  for (const key of ['tx', 'ty', 'tz', 'qx', 'qy', 'qz', 'qw']) {
    if (transform[key] === undefined) fail(`${field}.${key}`, 'is required')
    checkFiniteNumber(transform[key], `${field}.${key}`)
  }
}

function checkPartInstance(value: unknown, field: string): void {
  const instance = checkRecord(value, field)
  checkId(instance.handle, `${field}.handle`)
  checkId(instance.doc_id, `${field}.doc_id`)
  checkInteger(instance.doc_rev, `${field}.doc_rev`)
  checkTransform3D(instance.transform, `${field}.transform`)
  for (const key of ['visible', 'fixed']) checkOptional(instance, key, field, checkBoolean)
}

function checkAnchorDescriptor(value: unknown, field: string): void {
  const descriptor = checkRecord(value, field)
  checkId(descriptor.geom_hash, `${field}.geom_hash`)
  checkString(descriptor.kind, `${field}.kind`)
  checkId(descriptor.created_by, `${field}.created_by`)
  checkVec3(descriptor.point, `${field}.point`)
}

function checkMateRef(value: unknown, field: string): void {
  const ref = checkRecord(value, field)
  checkRef(ref.part, `${field}.part`)
  checkRef(ref.anchor, `${field}.anchor`)
  if (ref.anchor_descriptor !== undefined) checkAnchorDescriptor(ref.anchor_descriptor, `${field}.anchor_descriptor`)
}

function checkMateOffset(value: unknown, field: string): void {
  if (isRecord(value)) {
    for (const key of ['x', 'y', 'z']) checkOptional(value, key, field, checkExpr)
    return
  }
  checkExpr(value, field)
}

function checkMateDef(value: unknown, field: string): void {
  const mate = checkRecord(value, field)
  if (mate.kind === undefined) fail(`${field}.kind`, 'is required')
  checkEnum(mate.kind, `${field}.kind`, MATE_KINDS)
  checkOptional(mate, 'label', field, checkString)
  if (mate.ref_a === undefined) fail(`${field}.ref_a`, 'is required')
  if (mate.ref_b === undefined) fail(`${field}.ref_b`, 'is required')
  checkMateRef(mate.ref_a, `${field}.ref_a`)
  checkMateRef(mate.ref_b, `${field}.ref_b`)
  checkOptional(mate, 'flip', field, checkBoolean)
  checkOptional(mate, 'ratio', field, checkFiniteNumber)
  checkOptional(mate, 'offset', field, checkMateOffset)
  for (const key of ['angle', 'radius', 'limit_min', 'limit_max']) checkOptional(mate, key, field, checkExpr)
  checkMateLimits(mate, field)
}

function checkMateLimits(mate: DocRecord, field: string): void {
  const min = mate.limit_min
  const max = mate.limit_max
  if (mate.kind === 'rotating') {
    for (const [key, value] of [['limit_min', min], ['limit_max', max]] as const) {
      // The solver's roll coordinate is (-180, 180]: -180 and +180 are the same
      // point, and only the closed upper end is spelled. An out-of-range
      // endpoint is refused rather than folded on its own: a max of 181 allows
      // every reachable roll, while its folded value would pin a real stop. The
      // v5 migration folds a complete pre-v5 pair instead.
      if (typeof value === 'number' && (value <= -180 || value > 180)) {
        fail(`${field}.${key}`, `must be inside (-180, 180] degrees, got ${value}`)
      }
    }
  }
  if (typeof min === 'number' && typeof max === 'number' && min > max) {
    // A range crossing the roll's +/-180 cut normalizes into this shape; saying
    // so keeps a legal-looking 170..190 from reading as a typo.
    const hint = mate.kind === 'rotating'
      ? ' (a rotating range must fit inside (-180, 180] degrees)'
      : ''
    fail(`${field}.limit_max`, `must be at least limit_min ${min}, got ${max}${hint}`)
  }
}

export const ASSEMBLY_FEATURE_KINDS = ['part_instance', 'mate', 'origin', 'plane'] as const

function checkAssemblyFeature(value: unknown, field: string): void {
  const feature = checkRecord(value, field)
  checkId(feature.id, `${field}.id`)
  checkEnum(feature.kind, `${field}.kind`, ASSEMBLY_FEATURE_KINDS)
  checkOptional(feature, 'visible', field, checkBoolean)
  if (feature.definition !== undefined) checkPlaneDef(feature.definition, `${field}.definition`)
  if (feature.instance !== undefined) checkPartInstance(feature.instance, `${field}.instance`)
  if (feature.mate !== undefined) checkMateDef(feature.mate, `${field}.mate`)
}

function validateAssembly(doc: DocRecord): void {
  checkVersionFields(doc)
  if (doc.kind !== undefined && doc.kind !== 'assembly') {
    fail('kind', `must be "assembly" for an assembly document, got ${JSON.stringify(doc.kind)}`)
  }
  checkFeatures(doc, 'features', checkAssemblyFeature)
  if (doc.part_style !== undefined) checkPartStyle(doc.part_style, 'part_style')
}

// ─── entry points ───

function loadRecord<T>(
  raw: unknown,
  opts: LoadOptions,
  validate: (doc: DocRecord) => void,
  // A shape cleanup that runs at every version stamp, after the ladder's
  // canonicalization and before validation. It heals the document in place but
  // is not a migration rung, so it is not reported in `migrations`.
  normalize?: (doc: DocRecord) => number,
): LoadResult<T> {
  const docName = opts.name ?? ''
  try {
    // `parseYaml` answers null for empty text, and an empty part or assembly is
    // the document an editor creates before the first edit, so null reads as an
    // empty mapping. Anything else that is not a mapping is a boundary error.
    const record: DocRecord = raw === null || raw === undefined ? {} : checkRecord(raw, 'document')
    const applied = migrate(record, docVersion(record))
    normalize?.(record)
    validate(record)
    return { ok: true, doc: record as T, migrations: applied }
  } catch (e) {
    if (e instanceof DocValidationError) {
      return { ok: false, error: { docName, field: e.field, message: e.message, rawText: opts.rawText } }
    }
    // A guard bug must not take the page down with it: report the document as
    // unreadable and keep its raw text reachable.
    return {
      ok: false,
      error: { docName, field: 'document', message: errorMessage(e, 'could not be read'), rawText: opts.rawText },
    }
  }
}

function loadText<T>(
  text: string,
  opts: LoadOptions,
  load: (raw: unknown, opts: LoadOptions) => LoadResult<T>,
): LoadResult<T> {
  let raw: unknown
  try {
    raw = parseYaml(text)
  } catch (e) {
    return {
      ok: false,
      error: {
        docName: opts.name ?? '',
        field: 'document',
        message: `is not valid YAML: ${errorMessage(e, 'unparseable')}`,
        rawText: opts.rawText ?? text,
      },
    }
  }
  return load(raw, { ...opts, rawText: opts.rawText ?? text })
}

/** Validate and migrate a parsed part document. */
export function loadPartDoc(raw: unknown, opts: LoadOptions = {}): LoadResult<LoadedPartDoc> {
  // The same shape and size gate the validator uses: a hostile sparse list must
  // not be walked twice, once by the normalizer and once by the checker.
  return loadRecord<LoadedPartDoc>(raw, opts, validatePart, doc =>
    isRecordList(doc.features, MAX_FEATURES) ? normalizeThroughAllDistance(doc.features) : 0)
}

/** Validate and migrate part document text. */
export function loadPartDocText(text: string, opts: LoadOptions = {}): LoadResult<LoadedPartDoc> {
  return loadText(text, opts, loadPartDoc)
}

/** Validate and migrate a parsed assembly document. */
export function loadAssemblyDoc(raw: unknown, opts: LoadOptions = {}): LoadResult<LoadedAssemblyDoc> {
  return loadRecord<LoadedAssemblyDoc>(raw, opts, validateAssembly)
}

/** Validate and migrate assembly document text. */
export function loadAssemblyDocText(text: string, opts: LoadOptions = {}): LoadResult<LoadedAssemblyDoc> {
  return loadText(text, opts, loadAssemblyDoc)
}

/**
 * Load document text by the entry's open kind. An entry classified as an
 * assembly goes through the assembly checks; everything else through the part
 * checks, which also refuse a stamped kind that does not match. Used where the
 * caller only holds an entry record (the workspace clone/duplicate seam).
 */
export function loadDocText(
  text: string,
  docKind: string | undefined,
  opts: LoadOptions = {},
): LoadResult<LoadedPartDoc | LoadedAssemblyDoc> {
  return docKind === 'assembly' ? loadAssemblyDocText(text, opts) : loadPartDocText(text, opts)
}

/** The one phrasing of a load failure a banner or an error dialog shows. */
export function docLoadErrorMessage(error: DocLoadError): string {
  const who = error.docName ? `"${error.docName}"` : 'document'
  return `Could not open ${who} at ${error.field}: ${error.message}`
}

// Parity-window seam: the ladder golden generator drives each rung alone. The
// export is deleted with the TypeScript ladder.
export const MIGRATION_STEPS_FOR_TEST = MIGRATION_STEPS
