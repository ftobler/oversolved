// The document-handle operations shared by the MCP entry script: resolve a
// `doc`/`docHash`/`parts` argument against the store and build the `run`
// replies. They live here, free of I/O, so the handle contract is unit-testable
// without the kernel.
//
// An assembly handle is composite (D2): the binding (doc_id -> part or
// sub-assembly document) travels with it, and a `parts` merge on an existing
// handle overrides one binding and yields a new hash.

import type { AssemblyDoc, LengthUnit, PartDoc } from '@/types/cad'
import type { DrawingDoc } from '@/types/generated/drawing'
import type { DrawingSourceDoc } from '@/drive/headlessDrawing'
import { lengthUnitOf } from '@/utils/lengthUnit'
import {
  docLoadErrorMessage,
  loadAssemblyDoc,
  loadPartDoc,
  stampLoadedAssemblyDoc,
  stampLoadedDoc,
} from '@/persistence/docSchema'
import { DocHandleStore, DOC_HANDLE_CAPACITY } from '@/drive/docHandleStore'
import { docHashOf } from '@/drive/docHash'
import { assemblyDocStrictProblem, partDocStrictProblem } from '@/drive/strictDoc'
import { HOST_ASSEMBLY_ID, isAssemblyDoc, isPartDoc, type BoundDoc } from '@/drive/boundDoc'
import { partInstances } from '@/utils/assemblyMutations'
import { cyclePath } from '@/workspace/refs'
import type { ReferenceEdges } from '@/workspace/types'
import { formatFeatureProblem, type FeatureNote, type FeatureProblem } from '@/drive/featureOutcome'
import type { FeatureDelta } from '@/drive/featureDeltas'
import type { FeatureFrameMap } from '@/drive/featureFrames'
import type { FeatureCurveMap } from '@/drive/featureCurves'
import type { McpDocArguments, SelectDetail } from '@/drive/mcpServer'
import type { SelectResult } from '@/kernel/select'
import type { AssemblyPartProblem, InstancePose, MateFrame, MateProblem } from '@/drive/assemblyOutcome'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import { shapeAssemblyState, shapeSteps, type AssemblyDetail, type AssemblyDetailContext } from '@/drive/assemblyDetail'
import { deriveBindingRefusal } from '@/workspace/deriveSources'

export type ResolvedDoc =
  | { ok: true; kind: 'part'; doc: PartDoc; sources: Record<string, PartDoc>; docHash: string }
  | { ok: true; kind: 'assembly'; doc: AssemblyDoc; parts: Record<string, BoundDoc>; docHash: string }
  | { ok: true; kind: 'drawing'; doc: DrawingDoc; sources: Record<string, DrawingSourceDoc>; docHash: string }
  | { ok: false; error: string }

export { stampLoadedAssemblyDoc, stampLoadedDoc } from '@/persistence/docSchema'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface BindingEntry {
  doc: BoundDoc
  from: string
}

interface BindingAccumulator {
  entries: Map<string, BindingEntry>
  label: string
}

function addBinding(
  acc: BindingAccumulator,
  docId: string,
  doc: BoundDoc,
  from: string,
): string | null {
  if (docId === HOST_ASSEMBLY_ID) {
    return `${acc.label}.${docId}: the id "${HOST_ASSEMBLY_ID}" is reserved for the host assembly`
  }
  const existing = acc.entries.get(docId)
  if (existing !== undefined) {
    if (existing.doc.kind !== doc.kind || docHashOf(existing.doc) !== docHashOf(doc)) {
      return `${acc.label}.${docId}: bound to two different documents (from ${existing.from} and ${from})`
    }
    return null
  }
  acc.entries.set(docId, { doc, from })
  return null
}

/** Resolve the `parts` binding: a part or assembly docHash, or an inline `{doc}` per doc_id. */
function resolveBinding(
  raw: unknown,
  documents: DocHandleStore,
  label = 'parts',
): { ok: true; parts: Record<string, BoundDoc> } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, parts: {} }
  if (!isRecord(raw)) return { ok: false, error: `field "${label}" must be an object mapping doc_id to a part or assembly docHash or {doc}` }
  const acc: BindingAccumulator = { entries: new Map(), label }
  for (const [docId, value] of Object.entries(raw)) {
    if (typeof value === 'string') {
      const entry = documents.getEntry(value)
      if (!entry) {
        return {
          ok: false,
          error: `${label}.${docId}: unknown docHash (the server keeps the last ${DOC_HANDLE_CAPACITY} documents); pass {doc} instead`,
        }
      }
      if (entry.kind === 'drawing') {
        return { ok: false, error: `${label}.${docId}: a drawing cannot be a part source` }
      }
      if (entry.kind === 'assembly') {
        const own = addBinding(acc, docId, entry.doc, `${label}.${docId}`)
        if (own !== null) return { ok: false, error: own }
        for (const [nestedId, nestedDoc] of Object.entries(entry.parts)) {
          const problem = addBinding(acc, nestedId, nestedDoc, `the binding of ${label}.${docId}`)
          if (problem !== null) return { ok: false, error: problem }
        }
        continue
      }
      const problem = addBinding(acc, docId, entry.doc, `${label}.${docId}`)
      if (problem !== null) return { ok: false, error: problem }
      continue
    }
    if (isRecord(value) && value.doc !== undefined) {
      if (isRecord(value.doc) && value.doc.kind === 'assembly') {
        const loaded = loadAssemblyDoc(value.doc, { name: `${label}.${docId}` })
        if (!loaded.ok) return { ok: false, error: docLoadErrorMessage(loaded.error) }
        const strict = assemblyDocStrictProblem(loaded.doc)
        if (strict !== null) return { ok: false, error: `${label}.${docId}: ${strict}` }
        const problem = addBinding(acc, docId, stampLoadedAssemblyDoc(loaded.doc), `${label}.${docId}`)
        if (problem !== null) return { ok: false, error: problem }
        continue
      }
      const docHash = docHashOf(value.doc)
      const loaded = loadPartDoc(value.doc, { name: `${label}.${docId}` })
      if (!loaded.ok) return { ok: false, error: docLoadErrorMessage(loaded.error) }
      const strict = partDocStrictProblem(loaded.doc)
      if (strict !== null) return { ok: false, error: `${label}.${docId}: ${strict}` }
      const doc = stampLoadedDoc(loaded.doc)
      documents.putAs(docHash, doc)
      const problem = addBinding(acc, docId, doc, `${label}.${docId}`)
      if (problem !== null) return { ok: false, error: problem }
      continue
    }
    return {
      ok: false,
      error: `${label}.${docId} must be a part or assembly docHash string or an object with a "doc" field`,
    }
  }
  const parts: Record<string, BoundDoc> = {}
  for (const [docId, entry] of acc.entries) parts[docId] = entry.doc
  return { ok: true, parts }
}

function bindingEntries(
  binding: ReadonlyMap<string, BoundDoc> | Record<string, BoundDoc>,
): [string, BoundDoc][] {
  return typeof (binding as ReadonlyMap<string, BoundDoc>).get === 'function'
    ? [...(binding as ReadonlyMap<string, BoundDoc>).entries()]
    : Object.entries(binding as Record<string, BoundDoc>)
}

function bindingGet(
  binding: ReadonlyMap<string, BoundDoc> | Record<string, BoundDoc>,
  docId: string,
): BoundDoc | undefined {
  if (typeof (binding as ReadonlyMap<string, BoundDoc>).get === 'function') {
    return (binding as ReadonlyMap<string, BoundDoc>).get(docId)
  }
  const record = binding as Record<string, BoundDoc>
  return Object.hasOwn(record, docId) ? record[docId] : undefined
}

function unboundProblem(
  doc: AssemblyDoc,
  binding: ReadonlyMap<string, BoundDoc> | Record<string, BoundDoc>,
): string | null {
  const bound = new Set(bindingEntries(binding).map(([id]) => id))
  const unbound = new Set<string>()
  const walk = (current: AssemblyDoc, path: readonly string[]): void => {
    for (const instance of partInstances(current)) {
      const docId = instance.doc_id
      const boundDoc = bindingGet(binding, docId)
      if (boundDoc === undefined) {
        unbound.add(path.length === 0 ? docId : `${docId} (from ${path.join(' > ')})`)
        continue
      }
      if (isPartDoc(boundDoc) || path.includes(docId)) continue
      walk(boundDoc, [...path, docId])
    }
  }
  walk(doc, [])
  if (unbound.size === 0) return null
  return `the assembly references unbound part(s): ${[...unbound].sort().join(', ')}; `
    + `bound parts: ${[...bound].sort().join(', ') || 'none'}. Bind each doc_id with the run call's \`parts\` argument.`
}

/** The first assembly cycle reachable from the host, as the doc_id path
 *  `host > ... > host`, or null when the binding is acyclic. */
function assemblyCycle(
  doc: AssemblyDoc,
  binding: ReadonlyMap<string, BoundDoc> | Record<string, BoundDoc>,
): string[] | null {
  const references: ReferenceEdges = {}
  const edgesOf = (assembly: AssemblyDoc): string[] => (
    [...new Set(partInstances(assembly).map(instance => instance.doc_id))]
  )
  references[HOST_ASSEMBLY_ID] = edgesOf(doc)
  for (const [docId, bound] of bindingEntries(binding)) {
    if (isAssemblyDoc(bound)) references[docId] = edgesOf(bound)
  }
  for (const [node, children] of Object.entries(references)) {
    for (const child of children) {
      const path = cyclePath(references, node, child)
      if (path !== null) return [node, ...path]
    }
  }
  return null
}

export function resolveAssemblyDoc(
  rawDoc: unknown,
  rawParts: unknown,
  documents: DocHandleStore,
): ResolvedDoc {
  const loaded = loadAssemblyDoc(rawDoc, { name: 'mcp' })
  if (!loaded.ok) return { ok: false, error: docLoadErrorMessage(loaded.error) }
  const strict = assemblyDocStrictProblem(loaded.doc)
  if (strict !== null) return { ok: false, error: strict }
  const doc = stampLoadedAssemblyDoc(loaded.doc)
  const binding = resolveBinding(rawParts, documents)
  if (!binding.ok) return binding
  const cycle = assemblyCycle(doc, binding.parts)
  if (cycle !== null) return { ok: false, error: `circular assembly: ${cycle.join(' > ')}` }
  const unbound = unboundProblem(doc, binding.parts)
  if (unbound !== null) return { ok: false, error: unbound }
  // The stored handle is the composite one; the raw doc's hash only named the
  // payload the client sent and is not a valid handle for an assembly.
  const handle = documents.putAssembly(doc, binding.parts)
  return { ok: true, kind: 'assembly', doc, parts: binding.parts, docHash: handle }
}

/**
 * Resolve a drawing `sources` map: a part docHash/`{doc}`, or an assembly
 * docHash with the part binding the assembly run minted. A drawing view of an
 * assembly reads the assembly and its parts through the same workspace the
 * projection host uses.
 */
export function resolveSources(
  raw: unknown,
  documents: DocHandleStore,
): { ok: true; sources: Record<string, DrawingSourceDoc> } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, sources: {} }
  if (!isRecord(raw)) return { ok: false, error: 'field "sources" must be an object mapping doc_id to a part or assembly docHash' }
  const sources: Record<string, DrawingSourceDoc> = {}
  for (const [docId, value] of Object.entries(raw)) {
    if (typeof value === 'string') {
      const entry = documents.getEntry(value)
      if (!entry) {
        return {
          ok: false,
          error: `sources.${docId}: unknown docHash (the server keeps the last ${DOC_HANDLE_CAPACITY} documents); pass {doc} instead`,
        }
      }
      if (entry.kind === 'drawing') {
        return { ok: false, error: `sources.${docId}: a drawing cannot be a part source` }
      }
      if (entry.kind === 'assembly') {
        sources[docId] = { kind: 'assembly', doc: entry.doc, parts: new Map(Object.entries(entry.parts)) }
        continue
      }
      sources[docId] = entry.doc
      continue
    }
    if (isRecord(value) && value.doc !== undefined) {
      if (isRecord(value.doc) && value.doc.kind === 'assembly') {
        const loaded = loadAssemblyDoc(value.doc, { name: `sources.${docId}` })
        if (!loaded.ok) return { ok: false, error: docLoadErrorMessage(loaded.error) }
        const strict = assemblyDocStrictProblem(loaded.doc)
        if (strict !== null) return { ok: false, error: `sources.${docId}: ${strict}` }
        sources[docId] = { kind: 'assembly', doc: stampLoadedAssemblyDoc(loaded.doc), parts: new Map() }
        continue
      }
      const docHash = docHashOf(value.doc)
      const loaded = loadPartDoc(value.doc, { name: `sources.${docId}` })
      if (!loaded.ok) return { ok: false, error: docLoadErrorMessage(loaded.error) }
      const strict = partDocStrictProblem(loaded.doc)
      if (strict !== null) return { ok: false, error: `sources.${docId}: ${strict}` }
      const doc = stampLoadedDoc(loaded.doc)
      documents.putAs(docHash, doc)
      sources[docId] = doc
      continue
    }
    return {
      ok: false,
      error: `sources.${docId} must be a part or assembly docHash string or an object with a "doc" field`,
    }
  }
  return { ok: true, sources }
}

/** Resolve a part's derive `sources` binding: part docHashes or inline
 *  `{doc}` (the drawing binding's shape), only parts, and every derive source
 *  the host or a bound source names must be present. */
export function resolvePartSources(
  raw: unknown,
  documents: DocHandleStore,
): { ok: true; sources: Record<string, PartDoc> } | { ok: false; error: string } {
  const resolved = resolveSources(raw, documents)
  if (!resolved.ok) return resolved
  const sources: Record<string, PartDoc> = {}
  for (const [docId, value] of Object.entries(resolved.sources)) {
    if ('doc' in value) {
      return {
        ok: false,
        error: `sources.${docId}: an assembly cannot be a derive source; a derive source must be a part document`,
      }
    }
    const kind = (value as { kind?: unknown }).kind
    if (typeof kind === 'string' && kind !== 'part') {
      return {
        ok: false,
        error: `sources.${docId} is a ${kind}, not a part; a derive source must be a part document`,
      }
    }
    sources[docId] = value
  }
  return { ok: true, sources }
}

/** Resolve a part document plus its derive sources binding and enforce the
 *  derive rules (unbound sources and cycles are refused before a solve runs). */
export function resolvePartDoc(
  rawDoc: unknown,
  rawSources: unknown,
  documents: DocHandleStore,
  options: { verifyBinding?: boolean } = {},
): ResolvedDoc {
  const docHash = docHashOf(rawDoc)
  const loaded = loadPartDoc(rawDoc, { name: 'mcp' })
  if (!loaded.ok) return { ok: false, error: docLoadErrorMessage(loaded.error) }
  const strict = partDocStrictProblem(loaded.doc)
  if (strict !== null) return { ok: false, error: strict }
  const doc = stampLoadedDoc(loaded.doc)
  const binding = resolvePartSources(rawSources, documents)
  if (!binding.ok) return binding
  if (options.verifyBinding !== false) {
    const refusal = deriveBindingRefusal(
      doc,
      new Map(Object.entries(binding.sources)),
    )
    if (refusal !== null) return { ok: false, error: refusal }
  }
  documents.putAs(docHash, doc)
  return { ok: true, kind: 'part', doc, sources: binding.sources, docHash }
}

function unboundDrawingSources(doc: DrawingDoc, sources: Record<string, DrawingSourceDoc>): string | null {
  const bound = new Set(Object.keys(sources))
  const unbound = new Set<string>()
  for (const feature of doc.features ?? []) {
    if (feature.kind !== 'base_view') continue
    const source = feature.base_view.source
    if (!bound.has(source.doc_id)) {
      unbound.add(source.doc_id)
      continue
    }
    const boundSource = sources[source.doc_id]
    if (source.kind === 'assembly') {
      if (!('doc' in boundSource)) {
        return `sources.${source.doc_id} is a part, but the view projects an assembly`
      }
      const problem = unboundProblem(boundSource.doc, boundSource.parts)
      if (problem !== null) return `sources.${source.doc_id}: ${problem}`
    } else if ('doc' in boundSource) {
      return `sources.${source.doc_id} is an assembly, but the view projects a part`
    }
  }
  if (unbound.size === 0) return null
  return `the drawing references unbound source(s): ${[...unbound].sort().join(', ')}; `
    + `bound sources: ${[...bound].sort().join(', ') || 'none'}. Bind each doc_id with the call's \`sources\` argument.`
}

function isDrawingDoc(value: unknown): value is DrawingDoc {
  return isRecord(value) && value.kind === 'drawing' && Array.isArray(value.features)
}

/** Resolve a drawing document and its `sources` binding. The handle is the Rust
 *  engine's `doc_hash`; a full document has none until the op opens it. */
export function resolveDrawingDoc(req: McpDocArguments, documents: DocHandleStore): ResolvedDoc {
  if (req.parts !== undefined) {
    return { ok: false, error: 'field "parts" applies only to an assembly document' }
  }
  if (req.docHash !== undefined) {
    const entry = documents.getEntry(req.docHash)
    if (!entry) {
      return {
        ok: false,
        error: `unknown docHash (the server keeps the last ${DOC_HANDLE_CAPACITY} documents); pass doc instead`,
      }
    }
    if (entry.kind !== 'drawing') {
      return { ok: false, error: 'the docHash names a part or assembly; pass a drawing docHash' }
    }
    const binding = resolveSources(req.sources, documents)
    if (!binding.ok) return binding
    const unbound = unboundDrawingSources(entry.doc, binding.sources)
    if (unbound !== null) return { ok: false, error: unbound }
    return { ok: true, kind: 'drawing', doc: entry.doc, sources: binding.sources, docHash: req.docHash }
  }
  if (req.doc === undefined) return { ok: false, error: 'no drawing: pass doc or docHash' }
  if (!isDrawingDoc(req.doc)) {
    return { ok: false, error: 'the document is not a drawing (its kind must be "drawing")' }
  }
  const binding = resolveSources(req.sources, documents)
  if (!binding.ok) return binding
  const doc = req.doc
  const unbound = unboundDrawingSources(doc, binding.sources)
  if (unbound !== null) return { ok: false, error: unbound }
  // The engine validates and hashes the document when the op opens it, so the
  // handle is minted there and the reply names it.
  return { ok: true, kind: 'drawing', doc, sources: binding.sources, docHash: '' }
}

/** Resolve the argument pair, storing a full doc under its content hash. */
export function resolveDoc(req: McpDocArguments, documents: DocHandleStore): ResolvedDoc {
  if (req.docHash !== undefined) {
    const entry = documents.getEntry(req.docHash)
    if (!entry) {
      return {
        ok: false,
        error: `unknown docHash (the server keeps the last ${DOC_HANDLE_CAPACITY} documents); pass doc instead`,
      }
    }
    if (entry.kind === 'drawing') return resolveDrawingDoc(req, documents)
    if (req.kind === 'drawing') {
      return { ok: false, error: 'the docHash names a part or assembly; pass a drawing docHash' }
    }
    if (entry.kind === 'part') {
      if (req.parts !== undefined) {
        return { ok: false, error: 'field "parts" applies only to an assembly document' }
      }
      const binding = resolvePartSources(req.sources, documents)
      if (!binding.ok) return binding
      const refusal = deriveBindingRefusal(
        entry.doc,
        new Map(Object.entries(binding.sources)),
      )
      if (refusal !== null) return { ok: false, error: refusal }
      return { ok: true, kind: 'part', doc: entry.doc, sources: binding.sources, docHash: req.docHash }
    }
    if (req.parts === undefined) {
      return { ok: true, kind: 'assembly', doc: entry.doc, parts: entry.parts, docHash: req.docHash }
    }
    const overrides = resolveBinding(req.parts, documents)
    if (!overrides.ok) return overrides
    if (isRecord(req.parts)) {
      const explicit = new Set(Object.keys(req.parts))
      for (const [docId, doc] of Object.entries(overrides.parts)) {
        if (explicit.has(docId)) continue
        const existing = entry.parts[docId]
        if (existing !== undefined && (existing.kind !== doc.kind || docHashOf(existing) !== docHashOf(doc))) {
          return {
            ok: false,
            error: `parts.${docId}: bound to two different documents (from the binding of the assembly and parts)`,
          }
        }
      }
    }
    const merged = { ...entry.parts, ...overrides.parts }
    const cycle = assemblyCycle(entry.doc, merged)
    if (cycle !== null) return { ok: false, error: `circular assembly: ${cycle.join(' > ')}` }
    const unbound = unboundProblem(entry.doc, merged)
    if (unbound !== null) return { ok: false, error: unbound }
    if (Object.keys(overrides.parts).length === 0) {
      return { ok: true, kind: 'assembly', doc: entry.doc, parts: merged, docHash: req.docHash }
    }
    const docHash = documents.putAssembly(entry.doc, merged)
    return { ok: true, kind: 'assembly', doc: entry.doc, parts: merged, docHash }
  }
  if (req.doc === undefined) return { ok: false, error: 'no document: pass doc or docHash' }
  if (req.kind === 'drawing' || (isRecord(req.doc) && req.doc.kind === 'drawing')) {
    return resolveDrawingDoc(req, documents)
  }
  const isAssembly = req.kind === 'assembly' || (isRecord(req.doc) && req.doc.kind === 'assembly')
  if (isAssembly) return resolveAssemblyDoc(req.doc, req.parts, documents)
  if (req.parts !== undefined) return { ok: false, error: 'field "parts" applies only to an assembly document' }
  return resolvePartDoc(req.doc, req.sources, documents)
}

// The reply's one-line index of what the script built. Part ids are the live
// bodies the final solve reported when the caller has them: part_style can
// keep a colour entry for a body a boolean or join consumed (an older document,
// or the browser's add-only reconcile), so its keys alone would name dead
// bodies. A stopped script is described by two facts: a settle that ran (list
// its live bodies, solved through the step before) or one that never did (say
// not solved), plus whether the stopping step was refused or timed out.
export function summarizeDoc(
  doc: PartDoc,
  liveParts?: readonly string[] | null,
  stopped?: StoppedStep | null,
): string {
  const features = (doc.features ?? []).map(feature => `${feature.id} (${feature.kind})`)
  let parts: string
  if (stopped) {
    const timedOut = stopped.code === 'solve-timeout'
    const verb = timedOut ? 'timed out' : 'refused'
    const live = liveParts ?? null
    const finalSolve = stopped.id === FINAL_SOLVE_STEP_ID
    if (live === null) {
      parts = finalSolve
        ? 'not solved (final solve timed out)'
        : `not solved (step ${stopped.index} ${verb})`
    } else if (finalSolve) {
      const list = live.join(', ') || 'none'
      parts = `${list} (solved through step ${stopped.index - 1}; the final solve timed out)`
    } else {
      const list = live.join(', ') || 'none'
      // A timeout applied its mutation and lost only the settle, so the report
      // stops before it without calling it refused; a refused step never landed.
      parts = stopped.index === 0
        ? `${list} (step 0 ${timedOut ? 'timed out' : 'refused, not applied'})`
        : `${list} (solved through step ${stopped.index - 1}; step ${stopped.index} ${timedOut ? 'timed out' : 'refused, not applied'})`
    }
  } else {
    parts = (liveParts ?? Object.keys(doc.part_style ?? {})).join(', ') || 'none'
  }
  return `features: ${features.length > 0 ? features.join(', ') : 'none'}; `
    + `bodies: ${parts}`
}

/** The synthetic step a stall reports. A solve that stalls inside a step names
 *  that step; a stall in the run's final flush has no step to name, so it says
 *  so instead of inventing one. */
export const FINAL_SOLVE_STEP_ID = 'final solve'

/** The last step when it failed, with the error code the summary words. */
export interface StoppedStep {
  index: number
  code: string | null
  id: string
}

// The failed step that stopped the script, as the index the outcomes carry.
// A failed step in the middle only appears when `continueOnError` let later
// steps run and solve, so it is not evidence that the final state is unsolved.
function stoppedStep(steps: readonly unknown[]): StoppedStep | null {
  const last = steps[steps.length - 1]
  if (typeof last !== 'object' || last === null) return null
  const candidate = last as { index?: unknown; ok?: unknown; id?: unknown; error?: unknown }
  if (candidate.ok !== false) return null
  if (typeof candidate.index !== 'number') return null
  const error = typeof candidate.error === 'object' && candidate.error !== null
    ? candidate.error as { code?: unknown }
    : null
  return {
    index: candidate.index,
    code: typeof error?.code === 'string' ? error.code : null,
    id: typeof candidate.id === 'string' ? candidate.id : '',
  }
}

/**
 * The length unit every part reply's numbers are stated in. Stored numbers keep
 * the unit they were authored in, so a caller comparing a reply against a
 * millimetre table needs this fact beside the numbers; absence in the document
 * means millimetres, and the reply names it explicitly rather than leaving the
 * reader to infer it.
 */
export function replyUnits(doc: PartDoc | null | undefined): { length_unit: LengthUnit } {
  return { length_unit: lengthUnitOf(doc?.length_unit) }
}

export interface RunReplySource {
  ok: boolean
  // Whether a settle ran for this document. A script that lands no mutation
  // still settles the input document, so `features` can carry its warnings; a
  // false here means no solve was attempted at all.
  solved: boolean
  outcome: { steps: unknown[] }
  doc: PartDoc | null
  docHash: string | null
  solve: unknown
  // The final solve's live body ids; null or absent means no settle ran, in
  // which case the summary falls back to the document's part_style keys only
  // when no step stopped the script.
  bodies?: readonly string[] | null
  // The problems the solve reported (featureOutcome.featureProblems): a
  // feature can fail or warn while `ok` stays true, so this rides every reply.
  features: FeatureProblem[]
  // The solve's informational notes (featureOutcome.featureNotes): neither a
  // problem nor a delta exclusion, omitted from the reply when empty.
  notes?: FeatureNote[]
  // Per-feature volume/bbox for the features this run changed or touched; null
  // when no checkpoints were measurable (no kernel).
  featureDeltas?: FeatureDelta[] | null
  // The resolved sketch and plane frames this reply reports: a run keeps the
  // ones this call touched or moved, while `measure` keeps every resolved one;
  // null when no solve ran, an empty map when nothing qualified.
  frames?: FeatureFrameMap | null
  // The placement of every helix the final solve resolved, keyed by feature id;
  // null when no solve ran. Reported whole: a sweep chained after the helix's
  // own call reads the start from a map its call did not touch.
  curves?: FeatureCurveMap | null
}

/**
 * Build the default `run` reply: a handle and a summary, with the document
 * only when the caller opts in. The final document is stored under its hash,
 * so `returnDoc: true` and a later docHash resolve to the same content.
 *
 * `ok` means the steps applied and the solve ran; a failed feature is data,
 * not a failed call. The features list and the summary's `problems:` suffix
 * are how a client that reads only one line still learns about it. `solved`
 * separates "a settle ran" from "none was attempted": a script that lands no
 * mutation settles the input document for its verdict, so a refused step never
 * leaves an empty features list reading as a clean build. Every reply names
 * the document's `length_unit`, and a `frames` or `curves` map with nothing to
 * report is omitted rather than printed empty.
 */
export function runReply(
  result: RunReplySource,
  returnDoc: boolean,
  documents: DocHandleStore,
): { ok: boolean; [key: string]: unknown } {
  const finalDoc = result.doc
  // The engine's own hash mints the handle when the caller carries one; the
  // TypeScript hash is the fallback for a reply that has no live session (a
  // stalled prefix, a fixture). Phase 1 pinned the two equal, so the handle
  // value is unchanged.
  const docHash = finalDoc
    ? documents.putAs(result.docHash ?? docHashOf(finalDoc), finalDoc)
    : result.docHash
  const features = result.features
  // A stopped script is worded from the state it holds: a settle that ran lists
  // its live set and where it stopped, one that never ran says so. The step's
  // code decides refused versus timed out.
  const stopped = stoppedStep(result.outcome.steps)
  const summary = finalDoc
    ? summarizeDoc(finalDoc, result.bodies, stopped) + (features.length > 0 ? `; problems: ${features.map(formatFeatureProblem).join('; ')}` : '')
    : undefined
  return {
    ok: result.ok,
    solved: result.solved,
    steps: result.outcome.steps,
    docHash,
    solve: result.solve,
    features,
    ...(result.notes !== undefined && result.notes.length > 0 && { notes: result.notes }),
    ...replyUnits(finalDoc),
    ...(result.featureDeltas !== undefined && { featureDeltas: result.featureDeltas }),
    // An empty map says nothing this call did: omit it rather than print a
    // `frames: {}` on every save-only or solid-only reply.
    ...(result.frames !== undefined && result.frames !== null
      && Object.keys(result.frames).length > 0 && { frames: result.frames }),
    // The same empty-map rule: a reply with no helix prints no `curves` key.
    ...(result.curves !== undefined && result.curves !== null
      && Object.keys(result.curves).length > 0 && { curves: result.curves }),
    ...(summary !== undefined && { summary }),
    ...(returnDoc && finalDoc && { doc: finalDoc }),
  }
}

/**
 * Build the `select` reply. `queries` is the actionable half of the engine's
 * answer, so a large match can drop the per-item geometry summary that would
 * otherwise blow a client's token limit. `count` rides both modes, before the
 * caller decides whether the full summary is worth asking for.
 *
 * The engine result is read, never changed: selectHeadless keeps returning the
 * whole SelectResult for the CLI and other callers.
 */
export function selectReply(
  docHash: string,
  result: SelectResult,
  detail: SelectDetail = 'full',
): { ok: true; [key: string]: unknown } {
  return {
    ok: true,
    docHash,
    count: result.items.length,
    queries: result.queries,
    ...(detail === 'full' && { items: result.items }),
  }
}

/**
 * A tool that only understands parts (select) refuses an assembly handle by
 * naming the part handles the assembly reply carries. The message is the one
 * the tool surface documents, so it lives here beside the resolve it reads.
 */
export function requirePartDoc(
  resolved: ResolvedDoc,
  tool: string,
): { ok: true; doc: PartDoc; docHash: string } | { ok: false; error: string } {
  if (!resolved.ok) return { ok: false, error: resolved.error }
  if (resolved.kind === 'assembly') {
    return {
      ok: false,
      error: `${tool} runs on a part document; pass the part's docHash (see the assembly's \`parts\`)`,
    }
  }
  if (resolved.kind === 'drawing') {
    return {
      ok: false,
      error: `${tool} runs on a part document; a drawing has no topology picks`,
    }
  }
  return { ok: true, doc: resolved.doc, docHash: resolved.docHash }
}

export interface AssemblyRunReplySource {
  ok: boolean
  outcome: { steps: unknown[] }
  doc: AssemblyDoc
  // The binding the run used, so the composite handle can be minted.
  binding: ReadonlyMap<string, BoundDoc> | Record<string, BoundDoc>
  solve: AssemblySolveStatus
  mates: MateProblem[]
  partProblems: AssemblyPartProblem[]
  instances: InstancePose[]
  mateFrames: Record<string, MateFrame>
  summary: string
}

/**
 * Build an assembly `run` reply: the composite handle, the solve state, the
 * problem lists, the solved poses and the mate frames, with the document only
 * when the caller opts in.
 */
export function assemblyRunReply(
  result: AssemblyRunReplySource,
  returnDoc: boolean,
  documents: DocHandleStore,
  shaping: { detail: AssemblyDetail; context: AssemblyDetailContext } = {
    detail: 'full',
    context: { inputDoc: null, baseline: null },
  },
): { ok: boolean; [key: string]: unknown } {
  const binding = result.binding instanceof Map
    ? Object.fromEntries(result.binding)
    : result.binding
  const docHash = documents.putAssembly(result.doc, binding)
  const state = shapeAssemblyState({
    solve: result.solve,
    mates: result.mates,
    parts: result.partProblems,
    instances: result.instances,
    mateFrames: result.mateFrames,
    summary: result.summary,
  }, shaping.detail, result.doc, shaping.context)
  return {
    ok: result.ok,
    kind: 'assembly',
    ...shapeSteps(result.outcome.steps as { ok: boolean; captured?: unknown }[], shaping.detail),
    docHash,
    solve: state.solve,
    mates: state.mates,
    parts: state.parts,
    ...(state.instances !== undefined && { instances: state.instances }),
    ...(state.mateFrames !== undefined && { mateFrames: state.mateFrames }),
    summary: state.summary,
    ...(returnDoc && { doc: result.doc }),
  }
}
