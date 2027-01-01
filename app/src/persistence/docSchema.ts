// The document boundary, now a face over the Rust load gate.
//
// Every stored document is parsed here (YAML at the TS edge), crossed as JSON
// and migrated plus validated in `part-core::load`, which is the one loader the
// UI, the drive and MCP share. The rungs and the field checks used to live in
// this file; the goldens under `part-core/tests/fixtures/ladder/` pin them.
//
// This module is framework-free on purpose: no React, no stores, no workers, so
// the whole load contract is unit-testable without a viewport. It needs the
// document package installed (the browser entry, a headless run or the vitest
// setup installs it), and answers a named refusal when it is not.
//
// Key order: the gate serialises with serde_json, whose object map is sorted, so
// a loaded document's keys are alphabetical. A save therefore writes YAML in
// alphabetical order on its first pass (and two bad fields can be reported in a
// different order); stableJson and both hashes sort anyway, so no hash, undo
// or replay identity depends on it.

import { parse as parseYaml } from 'yaml'
import type { AssemblyDoc, PartDoc } from '@/types/cad'
import { errorMessage } from '@/utils/core/errorMessage'
import { evalExpr } from '@/kernel/evalExpr'
import { warn } from '@/utils/yamlMutations/helpers'
import { MAX_ARRAY_COUNT, MAX_ARRAY_CELLS } from '@/utils/core/arrayLimits'
import { migratePartDocument, openPartDocument } from './partLoad'

// The version the ladder migrates to. A document carrying `version` 12 or newer
// skips every rung; anything older (including an unstamped document, reads as 0)
// runs the rungs whose target version it is behind. `part-core::load` owns the
// ladder and the rung ids; this constant is the number the rest of the app
// stamps.
export const CURRENT_DOC_VERSION = 12

/**
 * Stamp a document the loader accepted with the ladder version. The loader
 * returns a migrated copy but leaves the stored number alone, so a document
 * loaded before the next save can still carry an old or missing stamp; every
 * UI and drive open stamps the live copy so a later save writes the current
 * version and the next load does not rerun the ladder over newer work.
 */
export function stampLoadedDoc<T extends PartDoc>(doc: T): T {
  doc.version = Math.max(CURRENT_DOC_VERSION, doc.version ?? 0)
  return doc
}

export function stampLoadedAssemblyDoc<T extends AssemblyDoc>(doc: T): T {
  doc.version = Math.max(CURRENT_DOC_VERSION, doc.version ?? 0)
  return doc
}

export const MAX_FEATURES = 10_000
export const MAX_FEATURE_LIST = 10_000
// A fit spline interpolates through the interior vertex keys plus the `start`
// and `end` points at either side.
export const MAX_FIT_POINTS = 64
// Two params per fit point plus the two end handles (four params): a
// fit_spline's block is the largest kind.
export const MAX_INITIAL_PARAMS = 2 * MAX_FIT_POINTS + 4
export { MAX_ARRAY_COUNT, MAX_ARRAY_CELLS } from '@/utils/core/arrayLimits'
export const MAX_EXPRESSION_LENGTH = 10_000

/** The assembly document's feature kinds, shared with the generated schema's
 *  tests so the served vocabulary and the validator cannot drift. */
export const ASSEMBLY_FEATURE_KINDS = ['part_instance', 'mate', 'origin', 'plane'] as const

/** One feature-log entry a lenient load dropped so the document could open. */
export interface SkippedFeature {
  name: string
  kind?: string
  reason: string
}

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
  | { ok: true; doc: T; migrations: string[]; skipped?: SkippedFeature[] }
  | { ok: false; error: DocLoadError }

export interface LoadOptions {
  // The entry's display name, carried into the error report.
  name?: string
  // The original text, carried into the error report for the raw view. Callers
  // holding only a parsed value (a clone's record, a fixture) omit it.
  rawText?: string
  // Drop the feature entries the load cannot read instead of refusing the
  // document; the result names them in `skipped`.
  skipUnreadable?: boolean
}

type DocRecord = Record<string, unknown>

// The version a raw document claims. Only a non-negative integer counts; a
// missing or malformed stamp reads as 0 (oldest), so the ladder runs every rung
// and validation owns the malformed stamp's rejection.
export function docVersion(doc: DocRecord): number {
  const version = doc.version
  return typeof version === 'number' && Number.isInteger(version) && version >= 0 ? version : 0
}

/** Run the migration ladder over a raw document, in place. Returns the ids of
 *  the rungs that changed something. */
export function migrate(doc: DocRecord, fromVersion: number): string[] {
  const migrated = migratePartDocument(JSON.stringify(doc), fromVersion)
  if (!migrated.ok) {
    for (const log of migrated.report.logs ?? []) warn(log)
    throw new Error(`Could not migrate the document: ${migrated.report.message}`)
  }
  const next = JSON.parse(migrated.json) as DocRecord
  for (const key of Object.keys(doc)) delete doc[key]
  Object.assign(doc, next)
  for (const log of migrated.logs) warn(log)
  return migrated.migrations
}

/** The refusal the loader would give an array count, as a message or null. The
 *  editor, the setter mutations and the load gate's Rust twin all decide
 *  through this rule, so a value one of them accepts never makes the document
 *  unloadable. `other` is the second direction's count, for the cells cap. A
 *  string is an expression: a value that evaluates is judged, while one that
 *  names a variable still unknown passes here and is checked when it resolves.
 *
 *  Count 1 is legal: it keeps only the original and is a quiet no-op (unless a
 *  Part-subject `target_body` names a distinct part, where the source alone
 *  still fuses into it), never a warning. */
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

function arrayCellsProblem(x: number | null, y: number | null): string | null {
  if (x === null || y === null || x * y <= MAX_ARRAY_CELLS) return null
  return `count x count_2 is ${x * y}, the limit is ${MAX_ARRAY_CELLS}`
}

// ─── the JSON crossing ───

interface WireFailure {
  ok: false
  field: string
  message: string
}

interface WireCopy {
  ok: true
  json: string
  // Subtrees too deep to walk. They are replaced by a marker object while the
  // document crosses and re-attached after the gate accepts it, so a hostile or
  // merely odd deep value in an ignored key still loads untouched.
  deep: unknown[]
  // The marker key is unique per load, so a document that happens to carry an
  // object shaped like a marker cannot be mistaken for one.
  marker: string
}

// The Rust gate reads JSON, so the value is copied before it crosses. The copy
// exists for what JSON cannot carry: `JSON.stringify` recurses (a 100k-deep
// ignored key would overflow) and a non-finite number becomes `null`. Only the
// lists the validator caps are capped here, at the same numbers, so a newer
// document with a large unknown list still crosses; every other list gets a high
// guard that catches a sparse billion-entry array without inventing a shape
// limit an older build should not know. The marker depth stays under
// `serde_json`'s own recursion limit.
const MAX_WIRE_DEPTH = 64
const MAX_WIRE_LIST = 1_000_000
const DEEP_MARKER_PREFIX = '\u0000oversolved-deep-marker-'

// The per-load marker nonce: random where the host has a crypto source, a
// time/counter fallback otherwise. Its only job is to make the marker
// unguessable by an authored document.
let wireNonceCounter = 0
function wireNonce(): string {
  const crypto = globalThis.crypto
  if (crypto !== undefined && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  wireNonceCounter += 1
  return `${Date.now().toString(36)}-${wireNonceCounter}-${Math.random().toString(36).slice(2)}`
}

class WireRefusal extends Error {
  readonly failure: WireFailure

  constructor(failure: WireFailure) {
    super(failure.message)
    this.failure = failure
  }
}

// `base.key`, except at the document root where the old loader's paths have no
// leading segment.
function childField(base: string, key: string): string {
  return base === '' ? key : `${base}.${key}`
}

// The cap and the refusal sentence of the list under `key`, in the parent's
// object, or null when the parent does not know that key. These are the
// validator's own numbers and wording.
interface ListLimit {
  max: number
  message: (length: number) => string
}

function entriesLimit(max: number): ListLimit {
  return { max, message: length => `has ${length} entries, the limit is ${max}` }
}

function listLimitForKey(key: string): ListLimit | null {
  switch (key) {
    case 'features':
      return entriesLimit(MAX_FEATURES)
    case 'entities':
    case 'constraints':
    case 'refs':
    case 'excluded':
      return entriesLimit(MAX_FEATURE_LIST)
    case 'skip':
      return {
        max: MAX_ARRAY_COUNT,
        message: length => `must hold at most ${MAX_ARRAY_COUNT} entries, got ${length}`,
      }
    default:
      return null
  }
}

function toWire(value: unknown): WireCopy | WireFailure {
  const deep: unknown[] = []
  const marker = `${DEEP_MARKER_PREFIX}${wireNonce()}`
  try {
    const copy = copyWire(value, '', 0, deep, marker, new Set(), null, false)
    return { ok: true, json: JSON.stringify(copy), deep, marker }
  } catch (error) {
    if (error instanceof WireRefusal) return error.failure
    // A cycle the ancestor check did not see, a throwing getter or a stack
    // limit is still a named load failure, never an exception out of the loader.
    return { ok: false, field: 'document', message: `could not be read: ${errorMessage(error, 'unknown error')}` }
  }
}

function listRefusal(field: string, length: number, limit: ListLimit): WireRefusal {
  return new WireRefusal({
    ok: false,
    field: field || 'document',
    message: limit.message(length),
  })
}

function copyWire(
  value: unknown,
  field: string,
  depth: number,
  deep: unknown[],
  marker: string,
  ancestors: Set<object>,
  listLimit: ListLimit | null,
  inInitial: boolean,
): unknown {
  if (depth > MAX_WIRE_DEPTH) {
    deep.push(value)
    return { [marker]: deep.length - 1 }
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string' || value === null) {
    return value
  }
  if (typeof value === 'bigint' || typeof value === 'symbol' || typeof value === 'function') {
    throw new WireRefusal({ ok: false, field: field || 'document', message: 'cannot be read as JSON' })
  }
  if (Array.isArray(value)) {
    if (listLimit !== null && value.length > listLimit.max) {
      throw listRefusal(field, value.length, listLimit)
    }
    if (listLimit === null && value.length > MAX_WIRE_LIST) {
      throw listRefusal(field, value.length, entriesLimit(MAX_WIRE_LIST))
    }
    if (ancestors.has(value)) {
      throw new WireRefusal({
        ok: false,
        field: field || 'document',
        message: 'is a cycle, which a document cannot carry',
      })
    }
    ancestors.add(value)
    const out = value.map((entry, index) =>
      copyWire(entry, `${field}[${index}]`, depth + 1, deep, marker, ancestors, null, false))
    ancestors.delete(value)
    return out
  }
  if (typeof value === 'object') {
    if (ancestors.has(value)) {
      throw new WireRefusal({
        ok: false,
        field: field || 'document',
        message: 'is a cycle, which a document cannot carry',
      })
    }
    ancestors.add(value)
    const record = value as Record<string, unknown>
    if (inInitial && Object.keys(record).length > MAX_FEATURE_LIST) {
      throw listRefusal(field, Object.keys(record).length, entriesLimit(MAX_FEATURE_LIST))
    }
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(record)) {
      if (entry === undefined) continue
      // An initial block's values are the per-entity param lists.
      const childLimit = inInitial ? entriesLimit(MAX_INITIAL_PARAMS) : listLimitForKey(key)
      out[key] = copyWire(
        entry,
        childField(field, key),
        depth + 1,
        deep,
        marker,
        ancestors,
        childLimit,
        key === 'initial',
      )
    }
    ancestors.delete(value)
    return out
  }
  return null
}

function restoreDeep(value: unknown, deep: unknown[], marker: string): unknown {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) value[index] = restoreDeep(value[index], deep, marker)
    return value
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record[marker] === 'number' && Object.keys(record).length === 1) {
      const index = record[marker] as number
      if (Number.isInteger(index) && index >= 0 && index < deep.length) return deep[index]
    }
    for (const key of Object.keys(record)) record[key] = restoreDeep(record[key], deep, marker)
  }
  return value
}

// ─── entry points ───

// The gate has checked the payload for the kind it was opened as, so these two
// narrow the parsed JSON to the checked view the loader's callers expect. They
// are the loader's one document cast; every other module reads the result.
function asPartDoc(value: unknown): LoadedPartDoc {
  return value as PartDoc & Record<string, unknown>
}

function asAssemblyDoc(value: unknown): LoadedAssemblyDoc {
  return value as AssemblyDoc & Record<string, unknown>
}

function openDocument<T>(
  raw: unknown,
  kind: 'part' | 'assembly',
  opts: LoadOptions,
): LoadResult<T> {
  const docName = opts.name ?? ''
  const value = raw === null || raw === undefined ? {} : raw
  const wire = toWire(value)
  if (!wire.ok) {
    return { ok: false, error: { docName, field: wire.field, message: wire.message, rawText: opts.rawText } }
  }
  const opened = openPartDocument(wire.json, kind, opts.skipUnreadable === true)
  if (!opened.ok) {
    // The rungs ran before the validator refused; the old loader printed their
    // warnings on the way out (DEV only, through the same helper).
    emitLogs(opened.report.logs)
    return {
      ok: false,
      error: {
        docName,
        field: opened.report.field ?? 'document',
        message: opened.report.message,
        rawText: opts.rawText,
      },
    }
  }
  try {
    const parsed = restoreDeep(JSON.parse(opened.engine.doc_json()), wire.deep, wire.marker)
    const doc = kind === 'part' ? asPartDoc(parsed) : asAssemblyDoc(parsed)
    const migrations = JSON.parse(opened.engine.migrations_json()) as string[]
    emitLogs(JSON.parse(opened.engine.logs_json()) as string[])
    const rawSkipped = opened.engine.skipped_json?.()
    const skipped = rawSkipped ? JSON.parse(rawSkipped) as SkippedFeature[] : []
    return {
      ok: true,
      doc: doc as T,
      migrations,
      ...(skipped.length > 0 && { skipped }),
    }
  } finally {
    opened.engine.free()
  }
}

// The migration warnings go through the editor's DEV-gated warn, so a production
// build stays quiet exactly as the TypeScript ladder did.
function emitLogs(logs: string[] | undefined): void {
  for (const log of logs ?? []) warn(log)
}

/** Validate and migrate a parsed part document. */
export function loadPartDoc(raw: unknown, opts: LoadOptions = {}): LoadResult<LoadedPartDoc> {
  return openDocument<LoadedPartDoc>(raw, 'part', opts)
}

/** Validate and migrate part document text. */
export function loadPartDocText(text: string, opts: LoadOptions = {}): LoadResult<LoadedPartDoc> {
  return loadText(text, opts, loadPartDoc)
}

/** Validate and migrate a parsed assembly document. */
export function loadAssemblyDoc(raw: unknown, opts: LoadOptions = {}): LoadResult<LoadedAssemblyDoc> {
  return openDocument<LoadedAssemblyDoc>(raw, 'assembly', opts)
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

/** The one phrasing of a load failure a banner or an error dialog shows. */
export function docLoadErrorMessage(error: DocLoadError): string {
  const who = error.docName ? `"${error.docName}"` : 'document'
  return `Could not open ${who} at ${error.field}: ${error.message}`
}

/** The names of skipped features, in log order, for a hint or a toast. */
export function skippedFeatureNames(skipped: readonly SkippedFeature[]): string {
  return skipped.map(feature => feature.name).join(', ')
}

/** The dialog line that warns what Proceed drops. */
export function skippedFeaturesHint(skipped: readonly SkippedFeature[]): string {
  const count = skipped.length
  const features = skippedFeatureNames(skipped)
  return count === 1
    ? `Proceeding skips 1 unreadable feature: ${features}.`
    : `Proceeding skips ${count} unreadable features: ${features}.`
}

/** The toast that says what a lenient open dropped. */
export function skippedFeaturesNotice(skipped: readonly SkippedFeature[]): string {
  const count = skipped.length
  const features = skippedFeatureNames(skipped)
  return count === 1
    ? `Skipped 1 unreadable feature: ${features}.`
    : `Skipped ${count} unreadable features: ${features}.`
}
