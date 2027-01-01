// The headless assembly session: one AssemblyDoc, one History, the real
// assembly command table and the Rust mate solver, with no browser stores.
//
// The browser editor's parts live in a workspace session and its bundles in
// IndexedDB; headlessly there is no workspace and no IndexedDB. The flat binding
// (`parts: doc_id -> BoundDoc`, part or sub-assembly) travels with the call,
// and the bundle memo below is the in-worker replacement for the cache: it dies
// with the worker, which is the point (D7).
//
// Solved poses are never written back into the document (D6): the reply carries
// `instances[].pose`, and the doc keeps its authored seeds. A bake-flagged
// operation still bakes the LAST solve's transforms, exactly as the editor
// does, because that is the operation's contract.

import type { AssemblyDoc, PartResult, PartDoc, SketchData, Transform3D } from '@/types/cad'
import { AssemblySession } from '@/session/assemblySession'
import { okResult } from '@/session/result'
import { CommandRegistry } from '@/utils/core/commandSpec'
import type { CommandName } from '@/utils/core/commandNames'
import { ASSEMBLY_COMMAND_SPECS, type AssemblyCommandContext } from '@/session/assemblyCommandSpecs'
import { runAssemblyOperation, type AddPartInput, type AssemblyOperationHost, type AssemblyOperationId, type AssemblyOperationInputs } from '@/utils/assemblyOperations'

import type { AssemblyMutationWire } from '@/utils/assemblyMutationWire'
import { ASSEMBLY_UNDO_LABELS } from '@/utils/core/assemblyUndoLabels'
import { ASSEMBLY_BUILTIN_DEFAULTS } from '@/utils/assemblyBuiltins'
import { findInstance, findMate, partInstances } from '@/utils/assemblyMutations'
import { partSpecs, mateSpecs } from '@/utils/assemblySolveInput'
import { solveAssembly, type AssemblyBuildResponse, type MateSpec } from '@/kernel/solveAssembly'
import type { PartInputSpec, RelayService } from '@/kernel/worker/solverProtocol'
import { runEphemeralBuild, splitStepLocally } from '@/kernel/solveLocally'
import { KernelFault } from '@/kernel/errors'
import { scaleBundleToMillimetres, toPartBundle, partViewOfBundle, MISSING_PART_ERROR, type Anchor, type PartBundle } from '@/kernel/partBundle'
import { importStepPartIds, NO_PARTS_TO_PLACE, partRefsFromBundle } from '@/utils/partRefs'
import { lengthUnitOf, partToAssemblyScale } from '@/utils/lengthUnit'
import { markFeatureStart } from '@/kernel/featureProgress'
import { partSolvePayload } from '@/drive/solveWriteBack'
import { docHashOf } from '@/drive/docHash'
import { closureHash } from '@/workspace/contentHash'
import type { DocGraph, DocumentSpec } from '@/workspace/docRefs'
import type { ReferenceEdges } from '@/workspace/types'
import { assemblyHashes, type AssemblyGraphSource } from '@/kernel/assemblyGraph'
import {
  createCompositeMemo,
  resolveSubassemblyBundles,
  type CompositeResolution,
} from '@/kernel/assemblyComposite'
import type { AssemblyBundle } from '@/kernel/assemblyBundle'
import { HOST_ASSEMBLY_ID, isAssemblyDoc, isPartDoc, type BoundDoc } from '@/drive/boundDoc'
import { CURRENT_DOC_VERSION } from '@/persistence/docSchema'
import { stepSeedFor, seededIdSource } from '@/drive/seededIds'
import { randomId, setIdSource } from '@/utils/yamlMutations'
import { buildStepDoc } from '@/persistence/stepImport'
import type { AssemblyJournal, AssemblyReproPayload } from '@/drive/journal'
import { runScript, type AnnotatedSuccess, type KeptPose, type MateCapture, type ScriptRunOutcome, type ScriptFailure, type StepPartBinding } from '@/drive/scriptRunner'
import type { AssemblyWireMutation, PartPatternRequest, StepPartRequest } from '@/drive/assemblyMutationCatalog'
import { expandPartPattern } from '@/drive/assemblyPatternExpand'
import { captureMateAtSeeds, seedAnchorTable } from '@/drive/assemblyCapture'
import { featureProblems, readSolveOutcomes, type FeatureProblem } from '@/drive/featureOutcome'
import { addPartInput, validateAssemblyMutation } from '@/drive/assemblyMutationCatalog'
import { buildPartAnchorIndex, resolveDriveRef, type DriveMateRef, type LeafAnchorIndex, type PartAnchorIndex, type ResolvedDriveRef } from '@/drive/assemblyRefs'

/** The Rust mate solver entry point; null when the mate package is absent. */
export type MateSolveFn = (input: Uint8Array) => Uint8Array

// A module-level slot rather than a session option: the kernel worker boots
// once and every assembly session in it reads the same solver.
let mateSolver: MateSolveFn | null = null

export function setMateSolver(fn: MateSolveFn | null): void {
  mateSolver = fn
}

export function getMateSolver(): MateSolveFn | null {
  return mateSolver
}

/** A fresh assembly with its built-in origin and planes seeded, like the app's
 *  empty document after useAssemblyDoc prepends them. */
export function emptyDriveAssemblyDoc(): AssemblyDoc {
  return {
    version: CURRENT_DOC_VERSION,
    kind: 'assembly',
    features: ASSEMBLY_BUILTIN_DEFAULTS.map(feature => ({ ...feature })),
  }
}

export interface HeadlessAssemblyOptions {
  doc: AssemblyDoc
  // The flat binding: which part or sub-assembly document each instance's
  // doc_id means. One namespace is shared by every level of the tree.
  parts: ReadonlyMap<string, BoundDoc>
  // The solve file map for parts with import_step: file_id -> bytes.
  files?: ReadonlyMap<string, Uint8Array>
  /**
   * Test seam: produce a part's bundle without OCC, the way the browser relay
   * hands a pre-built one. Production leaves it undefined and every part builds
   * through runEphemeralBuild on a throwaway handle table.
   */
  bundleSource?: (docId: string, partDoc: PartDoc) => Promise<InjectedBundle | null>
  // When given, every document-changing apply is recorded into it (and
  // `repro()` answers the payload); otherwise the run records nothing.
  journal?: AssemblyJournal
}

export interface InjectedBundle {
  bundle: PartBundle
  bodies: Record<string, PartResult>
  features?: FeatureProblem[]
}

export interface PartOutcome {
  features: FeatureProblem[]
  error?: string
  // The informational notes of the part's build (FeatureOutcome.note), e.g.
  // which colour a STEP import took when its faces disagreed. Not problems.
  notes?: string[]
}

/** The solver notes of one part build, in feature order. */
function buildNotes(result: Parameters<typeof readSolveOutcomes>[0]): string[] {
  return Object.values(readSolveOutcomes(result))
    .map(outcome => outcome.note)
    .filter((note): note is string => note !== undefined)
}

/** One assembly script step: a command id or one wire mutation. */
export type AssemblyScriptStep =
  | { command: string; params?: unknown; continueOnError?: boolean }
  | { mutation: AssemblyWireMutation; continueOnError?: boolean }

/** The read-only history view a drive script's tests inspect. */
export interface AssemblyHistoryView {
  undoLength(): number
  redoLength(): number
  undoLabels(): string[]
  redoLabels(): string[]
}

export interface HeadlessAssembly {
  getDoc(): AssemblyDoc
  history: AssemblyHistoryView
  registry: CommandRegistry<AssemblyCommandContext>
  lastSolve(): AssemblyBuildResponse | null
  // The problems each bound part's build reported, keyed by doc_id. A part with
  // no entry was never built.
  partOutcomes(): Record<string, PartOutcome>
  // The binding after the run: a STEP import grows it, so a caller minting a
  // composite handle must read this rather than the input map.
  boundParts(): Record<string, BoundDoc>
  // The file bytes this session solved with, including the per-solid STEP files
  // a split import wrote. A caller that measures or exports after the run must
  // pass them on: the derived ids are not in the call's own files map.
  files(): Record<string, Uint8Array>
  solve(): Promise<AssemblyBuildResponse>
  run(steps: readonly AssemblyScriptStep[]): Promise<ScriptRunOutcome>
  /** The recorded repro, or null when no journal was supplied or no change
   *  landed. The part binding is the session's own after any STEP import. */
  repro(): AssemblyReproPayload | null
  /** Free the Rust session. A caller that keeps the returned session must
   *  call this; the kernel worker disposes after the reply is extracted. */
  dispose(): void
}

// The memo's capacity: a session's binding is small, and 32 is the same bound
// the doc store uses. A miss rebuilds through OCC, so a bounded LRU is the
// difference between one build per part and one per step.
const MEMO_CAPACITY = 32

interface BundleMemoEntry {
  bundle: PartBundle
  index: PartAnchorIndex
  outcome: PartOutcome
}

// One memo for the whole worker, not one per session: every MCP call builds a
// fresh session, and the key already folds the part content and the file ids,
// so a run -> measure -> run sequence reuses the builds instead of paying for
// them three times. The worker dying is what empties it (D7).
const bundleMemo = new Map<string, BundleMemoEntry>()

/**
 * A failure that describes the kernel, not the part, must not be memoised: a
 * trap has already reloaded the module and an unprovisioned kernel can appear
 * on the next call, so serving the failure forever would turn one bad moment
 * into a property of the document (E-4). Everything else is the part's own
 * build answer and is deterministic for the cached content.
 */
function isTransientBundleFailure(e: unknown): boolean {
  if (e instanceof KernelFault || (e instanceof Error && e.name === 'KernelFault')) return true
  const message = e instanceof Error ? e.message : String(e)
  return /local solver unavailable|not provisioned/i.test(message)
}

// The commands that only make sense against the editor UI. Each refusal names
// the mutation or tool to use instead, the way the part side refuses
// delete_selected.
const UI_ONLY_COMMANDS: Readonly<Record<string, string>> = {
  insert_part_instance: 'use an add_part mutation step',
  array_parts_linear: 'place copies with add_part steps',
  array_parts_circular: 'place copies with add_part steps',
  export_assembly: 'use the export tool',
  delete_selected: 'use delete_part or delete_mate',
  cancel_edit: 'there is no editor session headlessly',
  align_part: 'align it from the assembly editor context menu',
}

function failure(code: string, message: string): ScriptFailure {
  return { ok: false, code, message }
}

// The feature ids the step added, in document order. Additions only: a step
// that deletes or edits a feature created nothing, and a diff in the other
// direction would name ids that no longer answer to anything.
function createdAssemblyFeatureIds(before: AssemblyDoc, after: AssemblyDoc): string[] {
  const existing = new Set((before.features ?? []).map(feature => feature.id))
  return (after.features ?? []).filter(feature => !existing.has(feature.id)).map(feature => feature.id)
}

// The doc_id a drive STEP import binds under. It is derived from the file id so
// two steps importing one file share one document, and prefixed so it can never
// collide with the file entry when the assembly is written to a workspace zip
// (a workspace entry id is unique across documents and files).
export function stepPartDocId(fileId: string): string {
  return `step_${fileId}`
}

// Whether a bound part is the synthesized import of this file, the shape a
// reuse of the binding requires. A real authored part bound under the same id
// cannot stand in for a STEP import.
function importsFile(doc: PartDoc, fileId: string): boolean {
  const imports = (doc.features ?? []).filter(feature => feature.kind === 'import_step')
  const feature = imports.length === 1 ? imports[0] : undefined
  return feature?.kind === 'import_step' && feature.file_id === fileId
}

// The reply's name for the imported part: the label the binding carries, else
// the file id (headless has no workspace entry name). A second import of the
// same file reports the name the first one gave it, not its own request.
function stepPartName(doc: PartDoc, fileId: string): string {
  const feature = (doc.features ?? []).find(candidate => candidate.kind === 'import_step')
  if (feature?.kind === 'import_step' && feature.label) return feature.label
  return fileId
}

// The body id a synthesized STEP document's single imported part carries.
function importStepFeatureId(doc: PartDoc): string | undefined {
  const feature = (doc.features ?? []).find(candidate => candidate.kind === 'import_step')
  return feature === undefined ? undefined : importStepPartIds(feature.id, 1)[0]
}

function uiOnlyRefusal(command: string): ScriptFailure | null {
  if (command.startsWith('insert_mate_')) {
    return failure('unsupported', 'insert_mate_* opens an editor; use an add_mate mutation step instead')
  }
  const hint = UI_ONLY_COMMANDS[command]
  return hint === undefined ? null : failure('unsupported', `${command} is a UI command; ${hint}`)
}

export interface HeadlessCompositeSolver {
  relay: RelayService
  solve(
    docId: string,
    parts: PartInputSpec[],
    mates: MateSpec[],
    hashes: Record<string, string>,
  ): Promise<AssemblyBuildResponse>
}

async function buildLeafPartBundle(
  docId: string,
  doc: PartDoc,
  files: ReadonlyMap<string, Uint8Array>,
): Promise<PartBundle> {
  const payload = partSolvePayload(doc, docId)
  const built = await runEphemeralBuild(payload, files, (ephemeral) => {
    const response = ephemeral.response
    return scaleBundleToMillimetres(
      toPartBundle(
        docId, docHashOf(doc), response.bodies as Record<string, PartResult>,
        doc.part_style, response.sheets,
        response.result as Record<string, SketchData>, lengthUnitOf(doc.length_unit),
      ),
      partToAssemblyScale(doc),
    )
  })
  if (!built) throw new Error('local solver unavailable (OCC.js is not provisioned)')
  return built
}

/**
 * The leaf-part relay and child solve shared by the headless assembly session
 * and the headless drawing's assembly source. The binding is the flat doc_id
 * namespace; only leaf parts reach the relay because a sub-assembly instance
 * arrives at solveAssembly with its composite bundle already built.
 */
export function headlessCompositeSolver(
  binding: ReadonlyMap<string, BoundDoc>,
  files: ReadonlyMap<string, Uint8Array> = new Map(),
  buildPart?: (docId: string, doc: PartDoc, contentHash: string) => Promise<PartBundle>,
): HeadlessCompositeSolver {
  const defaultBundles = buildPart === undefined ? new Map<string, Promise<PartBundle>>() : null
  const boundPartDoc = (docId: string): PartDoc => {
    const bound = binding.get(docId)
    if (!bound) {
      throw new Error(`part "${docId}" is not bound; bound parts: ${[...binding.keys()].sort().join(', ') || 'none'}`)
    }
    if (isAssemblyDoc(bound)) throw new Error(`"${docId}" is an assembly document, not a part`)
    return bound
  }
  const buildBundle = async (docId: string, contentHash: string): Promise<PartBundle> => {
    const doc = boundPartDoc(docId)
    if (buildPart !== undefined) return buildPart(docId, doc, contentHash)
    const key = `${docId}\u0000${contentHash}`
    let pending = defaultBundles!.get(key)
    if (pending === undefined) {
      pending = buildLeafPartBundle(docId, doc, files)
      defaultBundles!.set(key, pending)
      pending.catch(() => defaultBundles!.delete(key))
    }
    return pending
  }
  const relay: RelayService = {
    requestPartDoc: async (docId: string) => ({ ...boundPartDoc(docId) }),
    requestBuildBundle: async (docId: string, contentHash: string) => buildBundle(docId, contentHash),
  }
  return {
    relay,
    solve: async (_docId, parts, mates, hashes) => solveAssembly(parts, hashes, mates, relay, mateSolver),
  }
}

/** The DocGraph and assembly reader over one flat binding. The host document
 *  answers under the reserved `__host` id so a binding that reaches back to it
 *  is caught by the cycle guard and depth cap. */
function bindingAssemblySource(
  binding: ReadonlyMap<string, BoundDoc>,
  files: ReadonlyMap<string, Uint8Array>,
  host: { id: string; doc: AssemblyDoc },
): AssemblyGraphSource {
  const filesKey = (): string => [...files.keys()].sort().join(',')
  const graph: DocGraph = {
    entry(id) {
      if (id === host.id) return { kind: 'assembly', contentHash: docHashOf(host.doc), trashed: false }
      const bound = binding.get(id)
      if (bound !== undefined) {
        return {
          kind: isAssemblyDoc(bound) ? 'assembly' : 'part',
          contentHash: docHashOf(bound),
          trashed: false,
        }
      }
      if (files.has(id)) return { kind: 'file', contentHash: filesKey(), trashed: false }
      return null
    },
    async spec(id) {
      if (id === host.id) return host.doc as DocumentSpec
      const bound = binding.get(id)
      return bound === undefined ? null : bound as DocumentSpec
    },
  }
  return {
    entry: id => graph.entry(id),
    spec: id => graph.spec(id),
    async readAssembly(docId) {
      if (docId === host.id) return host.doc
      const bound = binding.get(docId)
      return bound !== undefined && isAssemblyDoc(bound) ? bound : null
    },
  }
}

export function createHeadlessAssembly(opts: HeadlessAssemblyOptions): HeadlessAssembly {
  // Each drive session owns its own Rust handle: the app's module singleton is
  // the editor's and must never see a headless run's document.
  const history = new AssemblySession(undefined, opts.journal)
  const opened = history.open(opts.doc, { cap: 200 })
  if (!opened.ok) {
    // The gate's sentence names the rule; the field names where to look. The
    // editor's banner already prints both, so the drive's reply does too.
    throw new Error(`the assembly session cannot be opened: ${opened.field ?? 'document'}: ${opened.message}`)
  }
  // The live document. The engine is the only copy; callers read it fresh.
  const docNow = (): AssemblyDoc => history.doc() ?? opts.doc
  // A STEP import binds a part mid-run, so the binding is this session's own
  // map rather than the caller's read-only input.
  const binding = new Map<string, BoundDoc>(opts.parts)
  // This session's solve file map. A split import grows it with the per-solid
  // STEP bytes it wrote, so a later step in the same run finds them.
  const files = new Map<string, Uint8Array>(opts.files ?? [])
  const fileIds = opts.files === undefined ? null : new Set(opts.files.keys())
  const partOutcomes: Record<string, PartOutcome> = {}
  const compositeMemo = createCompositeMemo()
  let lastComposites: Record<string, AssemblyBundle> = {}
  let lastCompositeFailures: Record<string, string> = {}
  let last: AssemblyBuildResponse | null = null
  // The doc reference the last solve ran against. Solving does not change the
  // document (D6), so equality is the whole staleness test.
  let lastSolvedDoc: AssemblyDoc | null = null
  let needsSolve = false
  // The pattern's atomic step: while true, every operation's apply lands in the
  // open preview instead of its own undo entry.
  let previewing = false

  // The split adds file ids mid-run, so the key is read when a build needs it,
  // not once at session creation: a part built before and after a split must not
  // share a memo entry under a stale file set.
  const filesKey = () => [...files.keys()].sort().join(',')

  function memoKey(partDoc: PartDoc): string {
    return closureHash('part', docHashOf(partDoc), [], [filesKey()])
  }

  function remember(key: string, entry: BundleMemoEntry): BundleMemoEntry {
    bundleMemo.delete(key)
    bundleMemo.set(key, entry)
    while (bundleMemo.size > MEMO_CAPACITY) {
      const oldest = bundleMemo.keys().next()
      if (oldest.done) break
      bundleMemo.delete(oldest.value)
    }
    return entry
  }

  // Build one part's bundle through the real kernel and keep the byQuery index
  // beside it, so a mate ref resolve needs no second build. A build failure is
  // data: it is stored against the doc_id and the solve reports the part as
  // failed rather than blanking the whole reply.
  async function bundleFor(docId: string, partDoc: PartDoc): Promise<BundleMemoEntry> {
    const key = memoKey(partDoc)
    const cached = bundleMemo.get(key)
    if (cached) {
      bundleMemo.delete(key)
      bundleMemo.set(key, cached)
      // Two doc_ids may bind byte-identical content; the outcome belongs to
      // each of them, not only to the one that paid for the build.
      partOutcomes[docId] = cached.outcome
      return cached
    }
    const payload = partSolvePayload(partDoc, docId)
    // The stall budget names the part, not one of its features: a bundle build
    // that never returns is reported as `part <doc_id>`.
    markFeatureStart(`part ${docId}`)
    try {
      if (opts.bundleSource) {
        const injected = await opts.bundleSource(docId, partDoc)
        if (!injected) throw new Error('bundle source produced no bundle')
        const entry = remember(key, {
          bundle: injected.bundle,
          index: buildPartAnchorIndex(injected.bundle, injected.bodies),
          outcome: { features: injected.features ?? [] },
        })
        partOutcomes[docId] = entry.outcome
        return entry
      }
      const built = await runEphemeralBuild(payload, files, (ephemeral) => {
        const response = ephemeral.response
        const bundle = scaleBundleToMillimetres(
          toPartBundle(
            docId, docHashOf(partDoc), response.bodies as Record<string, PartResult>,
            partDoc.part_style, response.sheets,
            response.result as Record<string, SketchData>, lengthUnitOf(partDoc.length_unit),
          ),
          partToAssemblyScale(partDoc),
        )
        const notes = buildNotes(response.result)
        return {
          bundle,
          index: buildPartAnchorIndex(bundle, response.bodies as Record<string, PartResult>),
          outcome: {
            features: featureProblems(partDoc, readSolveOutcomes(response.result)),
            ...(notes.length > 0 && { notes }),
          },
        }
      })
      if (!built) throw new Error('local solver unavailable (OCC.js is not provisioned)')
      const entry = remember(key, built)
      partOutcomes[docId] = entry.outcome
      return entry
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      const entry: BundleMemoEntry = {
        bundle: {
          doc_id: docId, content_hash: '', schema: 0, bodies: [], anchors: {},
          partAnchors: {}, frameAnchors: [],
        },
        index: { anchors: {}, byQuery: new Map(), parts: {} },
        outcome: { features: [], error: `bundle build failed: ${message}` },
      }
      partOutcomes[docId] = entry.outcome
      // The failure is still this call's answer; only a deterministic one is
      // kept for later calls.
      return isTransientBundleFailure(e) ? entry : remember(key, entry)
    }
  }

  /** Resolve one mutation's part target asynchronously: the bound document
   *  may not have been referenced by any instance yet. Refuses a part_id on an
   *  assembly target, a zero-part document, and a multi-part document without
   *  a part id (listing the available ids); fills a single part's id. */
  async function resolvePartTarget(
    docId: string,
    partId: string | undefined,
  ): Promise<{ ok: true; partId?: string } | ScriptFailure> {
    const bound = binding.get(docId)
    if (!bound) {
      return failure('unknown-target', `part "${docId}" is not bound; bound parts: ${[...binding.keys()].sort().join(', ') || 'none'}`)
    }
    if (partId !== undefined && partId === '') {
      return failure('invalid-mutation', 'A part reference needs a non-empty part id')
    }
    if (isAssemblyDoc(bound)) {
      if (partId !== undefined) {
        return failure('invalid-mutation', 'An assembly instance cannot carry a part id')
      }
      return { ok: true }
    }
    const entry = await bundleFor(docId, bound)
    if (entry.outcome.error !== undefined) {
      return failure('unresolved-ref', `could not build part "${docId}": ${entry.outcome.error}`)
    }
    let refs
    try {
      refs = partRefsFromBundle(entry.bundle, bound)
    } catch (e) {
      return failure('invalid-mutation', e instanceof Error ? e.message : String(e))
    }
    if (refs.length === 0) return failure('invalid-mutation', NO_PARTS_TO_PLACE)
    if (partId !== undefined) {
      if (!refs.some(ref => ref.partId === partId)) return failure('unknown-target', MISSING_PART_ERROR)
      return { ok: true, partId }
    }
    if (refs.length === 1) return { ok: true, partId: refs[0].partId }
    return failure(
      'invalid-mutation',
      `part "${docId}" has ${refs.length} parts; pass partId: ${refs.map(ref => ref.partId).join(', ')}`,
    )
  }

  function boundPart(docId: string): PartDoc {
    const part = binding.get(docId)
    if (!part) {
      throw new Error(`part "${docId}" is not bound; bound parts: ${[...binding.keys()].sort().join(', ') || 'none'}`)
    }
    if (isAssemblyDoc(part)) throw new Error(`"${docId}" is an assembly document, not a part`)
    return part
  }

  const composite = headlessCompositeSolver(
    binding,
    files,
    async (docId, partDoc) => (await bundleFor(docId, partDoc)).bundle,
  )

  async function resolveComposites(doc: AssemblyDoc): Promise<{
    hashes: Record<string, string>
    resolution: CompositeResolution
  }> {
    const source = bindingAssemblySource(binding, files, { id: HOST_ASSEMBLY_ID, doc })
    const { hashes } = await assemblyHashes(
      partInstances(doc),
      source,
      new Set([HOST_ASSEMBLY_ID]),
      0,
    )
    const resolution = await resolveSubassemblyBundles(doc, {
      kindOf: (docId) => {
        const entry = source.entry(docId)
        if (entry === null || entry.kind === 'file') return undefined
        return entry.kind === 'assembly' ? 'assembly' : 'part'
      },
      readAssembly: docId => source.readAssembly(docId),
      contentHashOf: docId => source.entry(docId)?.contentHash,
      hashes,
      memo: compositeMemo,
      solve: (docId, parts, mates) => composite.solve(docId, parts, mates, hashes),
    }, new Set([HOST_ASSEMBLY_ID]), 0)
    lastComposites = resolution.overrides
    lastCompositeFailures = resolution.failures
    return { hashes, resolution }
  }

  // Build every instance's part and composite before a step validates its
  // refs, so the synchronous resolver has an index in hand. Memoized, so only
  // the first step pays.
  async function ensureBundles(): Promise<void> {
    const doc = docNow()
    for (const instance of partInstances(doc)) {
      const bound = binding.get(instance.doc_id)
      if (bound === undefined || isAssemblyDoc(bound)) continue
      await bundleFor(instance.doc_id, bound)
    }
    await resolveComposites(doc)
  }

  // One instance's view of a whole-document build: only the selected part's
  // anchors, entity queries and PartResult, plus the document frame anchors.
  function scopedPartIndex(entry: BundleMemoEntry, partId: string | undefined): PartAnchorIndex | Error {
    if (entry.outcome.error !== undefined) return new Error(entry.outcome.error)
    const view = partViewOfBundle(entry.bundle, partId)
    if (!view.ok) return new Error(view.error)
    const anchors = view.anchors
    const byQuery = new Map<string, string[]>()
    for (const [query, ids] of entry.index.byQuery) {
      const kept = ids.filter(id => anchors[id] !== undefined)
      if (kept.length > 0) byQuery.set(query, kept)
    }
    let selectedKey = view.partId
    let selected = selectedKey === undefined ? undefined : entry.index.parts[selectedKey]
    // A fixture bundle whose single body carries no partId still names its one
    // PartResult, so face-type selectors keep reading it.
    if (selected === undefined && view.partId === undefined && view.meshes.length === 1) {
      const keys = Object.keys(entry.index.parts)
      if (keys.length === 1) {
        selectedKey = keys[0]
        selected = entry.index.parts[selectedKey]
      }
    }
    return {
      anchors,
      byQuery,
      parts: selectedKey !== undefined && selected !== undefined ? { [selectedKey]: selected } : {},
    }
  }

  function indexFor(handle: string): PartAnchorIndex | Error {
    const instance = partInstances(docNow()).find(candidate => candidate.handle === handle)
    if (!instance) return new Error(`no instance "${handle}"`)
    const bound = binding.get(instance.doc_id)
    if (!bound) return new Error(`part "${instance.doc_id}" is not bound`)
    if (isAssemblyDoc(bound)) {
      if (instance.part_id !== undefined) return new Error('An assembly instance cannot carry a part id')
      const compositeBundle = lastComposites[handle]
      if (!compositeBundle) {
        return new Error(lastCompositeFailures[handle] ?? `sub-assembly "${instance.doc_id}" has not been solved`)
      }
      return { anchors: compositeBundle.anchors, byQuery: new Map(), parts: {} }
    }
    const entry = bundleMemo.get(memoKey(bound))
    if (!entry) return new Error(`part "${instance.doc_id}" has not been built`)
    return scopedPartIndex(entry, instance.part_id)
  }

  function leafPathsFor(handle: string): string[] {
    const compositeBundle = lastComposites[handle]
    if (!compositeBundle) return []
    return compositeBundle.leaves
      .map(leaf => leaf.path)
      .filter((path): path is string => path !== undefined)
  }

  function leafIndexFor(handle: string, leafPath: string): LeafAnchorIndex | Error {
    const compositeBundle = lastComposites[handle]
    if (!compositeBundle) {
      return new Error(lastCompositeFailures[handle] ?? `sub-assembly "${handle}" has not been solved`)
    }
    const leaf = compositeBundle.leaves.find(candidate => candidate.path === leafPath)
    if (!leaf) {
      return new Error(`leaf "${leafPath}" is not a leaf of "${handle}"; leaves: ${leafPathsFor(handle).join(', ') || 'none'}`)
    }
    const bound = binding.get(leaf.doc_id)
    if (!bound) return new Error(`leaf part "${leaf.doc_id}" is not bound`)
    if (isAssemblyDoc(bound)) return new Error(`leaf "${leafPath}" names an assembly, not a part`)
    const entry = bundleMemo.get(memoKey(bound))
    if (!entry) return new Error(`leaf part "${leaf.doc_id}" has not been built`)
    const scoped = scopedPartIndex(entry, leaf.part_id)
    if (scoped instanceof Error) return scoped
    return { index: scoped, docId: leaf.doc_id, path: leafPath }
  }

  function resolveRef(ref: DriveMateRef): ResolvedDriveRef {
    return resolveDriveRef(ref, docNow(), indexFor, {
      isAssembly: (handle) => {
        const instance = partInstances(docNow()).find(candidate => candidate.handle === handle)
        const bound = instance === undefined ? undefined : binding.get(instance.doc_id)
        return bound !== undefined && isAssemblyDoc(bound)
      },
      leafPaths: leafPathsFor,
      leafIndex: leafIndexFor,
    })
  }

  // A part's local bundle anchors for the seed table, or nothing when its
  // build is unavailable: a ref into that part could not have resolved
  // either, so the capture reports nothing rather than a partial frame.
  function localAnchorsFor(handle: string): Readonly<Record<string, Anchor>> | undefined {
    const index = indexFor(handle)
    return index instanceof Error ? undefined : index.anchors
  }

  // Only the two mate-writing mutations take the flag, and only when it is
  // spelled true: capture stays opt-in, so a document authored headlessly
  // before this existed keeps its meaning.
  function captureRequested(mutation: AssemblyWireMutation): boolean {
    return (mutation.type === 'add_mate' || mutation.type === 'set_mate_ref') && mutation.capture === true
  }

  /**
   * The validated input with the captured orientation merged into its `patch`,
   * measured at the seeds the next solve starts from (the same table the
   * reply's mateFrames would carry, posed at the seeds instead of the solved
   * poses), plus the report for the step result. For set_mate_ref this step
   * writes one slot, so the mate's other slot is the second half of the pair;
   * an unfilled one captures nothing, and null leaves the input untouched.
   */
  function captureStep(
    mutation: AssemblyWireMutation,
    input: AssemblyOperationInputs[AssemblyOperationId],
  ): { input: AssemblyOperationInputs[AssemblyOperationId]; captured: MateCapture } | null {
    const seedTable = seedAnchorTable(docNow(), localAnchorsFor)
    if (mutation.type === 'add_mate') {
      const added = input as AssemblyOperationInputs['add_mate']
      if (!added.ref_a || !added.ref_b) return null
      const capture = captureMateAtSeeds({
        kind: added.kind,
        ref_a: added.ref_a,
        ref_b: added.ref_b,
        anchors: seedTable.anchors,
        seeds: seedTable.seeds,
        ...(added.patch !== undefined && { explicit: added.patch }),
      })
      // The capture owns flip/angle (and a fixed mate's offset): merge over the
      // step's own patch so the other authored params (radius, ratio, a
      // non-fixed offset) survive, while the captured keys stay the
      // explicit-wins values capture computed.
      return capture === null ? null
        : { input: { ...added, patch: { ...added.patch, ...capture.patch } }, captured: capture.captured }
    }
    if (mutation.type !== 'set_mate_ref') return null
    const existing = findMate(docNow(), mutation.featureId)
    if (!existing) return null
    const aimed = input as AssemblyOperationInputs['set_mate_ref']
    const capture = captureMateAtSeeds({
      kind: existing.kind,
      ref_a: mutation.field === 'ref_a' ? aimed.ref : existing.ref_a,
      ref_b: mutation.field === 'ref_b' ? aimed.ref : existing.ref_b,
      anchors: seedTable.anchors,
      seeds: seedTable.seeds,
    })
    return capture === null ? null
      : { input: { ...aimed, patch: { ...aimed.patch, ...capture.patch } }, captured: capture.captured }
  }

  function solve(): Promise<AssemblyBuildResponse> {
    const doc = docNow()
    return resolveComposites(doc).then(({ hashes, resolution }) => {
      const parts = partSpecs(doc)
      const solveParts = Object.keys(resolution.overrides).length === 0
        ? parts
        : parts.map(part => (
          resolution.overrides[part.handle] === undefined
            ? part
            : { ...part, bundle: resolution.overrides[part.handle] }
        ))
      return composite.solve(HOST_ASSEMBLY_ID, solveParts, mateSpecs(doc), hashes).then((response) => {
        // A sub-assembly that could not be resolved at all is a named failure
        // on its instance row, even though the solve also tried to load the
        // assembly document as a part and failed it with its own message.
        if (Object.keys(resolution.failures).length > 0) {
          response.status = {
            ...response.status,
            parts: {
              ...response.status.parts,
              ...Object.fromEntries(
                Object.entries(resolution.failures).map(([handle, reason]) => [
                  handle,
                  { failed: true, error: reason },
                ]),
              ),
            },
          }
        }
        last = response
        lastSolvedDoc = docNow()
        needsSolve = false
        return response
      })
    })
  }

  /** Apply one operation's mutation. Headless has no open editor session, so a
   *  fold cell lands as a push: the same decision the editor makes with no
   *  editor open (D11). Inside a pattern the apply lands in the open preview,
   *  so the whole ring is one entry. */
  function applyMutation(_label: string, mutation: AssemblyMutationWire): boolean {
    return previewing ? history.previewApply(mutation) : history.oneShot(mutation)
  }

  function referenceEdges(): ReferenceEdges {
    const references: ReferenceEdges = {}
    const edgesOf = (assembly: AssemblyDoc): string[] => (
      [...new Set(partInstances(assembly).map(instance => instance.doc_id))]
    )
    const hostEdges = edgesOf(docNow())
    if (hostEdges.length > 0) references[HOST_ASSEMBLY_ID] = hostEdges
    for (const [docId, bound] of binding) {
      if (isPartDoc(bound)) continue
      const edges = edgesOf(bound)
      if (edges.length > 0) references[docId] = edges
    }
    return references
  }

  function host(): AssemblyOperationHost {
    const knownPartIds = new Set<string>()
    const knownAssemblyIds = new Set<string>()
    for (const [docId, bound] of binding) {
      if (isAssemblyDoc(bound)) knownAssemblyIds.add(docId)
      else knownPartIds.add(docId)
    }
    return {
      doc: docNow(),
      liveDoc: docNow,
      transforms: last?.transforms ?? {},
      moved: new Set(last?.movedParts ?? []),
      knownPartIds,
      knownAssemblyIds,
      references: referenceEdges(),
      // Machine-facing replies keep doc ids where the editor shows display names.
      nameOf: (docId: string) => docId,
      assemblyDocId: HOST_ASSEMBLY_ID,
      applySession: applyMutation,
      applyOneShot: applyMutation,
      requestSolve: () => { needsSolve = true },
      requestSolveOrDefer: () => { needsSolve = true },
    }
  }

  let mintedMates = 0
  const context: AssemblyCommandContext = {
    editor: 'assembly',
    runOperation: <K extends AssemblyOperationId>(id: K, payload: AssemblyOperationInputs[K]) => {
      runAssemblyOperation(id, payload, host())
    },
    undo: () => {
      if (history.undo()) needsSolve = true
    },
    redo: () => {
      if (history.redo()) needsSolve = true
    },
    deleteSelected: () => {},
    cancelEdit: () => {},
    openInsertPart: () => {},
    openPartArray: () => {},
    // Nothing is selected headlessly, so an insert is the operation alone.
    insertPart: part => { runAssemblyOperation('add_part', part, host()) },
    openExport: () => {},
    // No camera headlessly, so Home has nothing to frame.
    homeView: () => {},
    // Deterministic: a headless insert_mate_* is refused before it reaches the
    // registry, so this only ever feeds the catalog's enabled verdict.
    mintMateId: () => {
      mintedMates += 1
      return `mate_${mintedMates}`
    },
    closeOpenEditor: () => {},
    onMateInserted: () => {},
    deleteSubject: (subject) => {
      if (subject.kind === 'mate') runAssemblyOperation('delete_mate', subject.id, host())
      else runAssemblyOperation('delete_part', subject.handle, host())
    },
    manipulationLive: () => false,
    cancelManipulation: () => {},
    undoDepth: () => history.undoLength(),
    redoDepth: () => history.redoLength(),
  }

  const registry = new CommandRegistry<AssemblyCommandContext>(() => context)
  for (const spec of ASSEMBLY_COMMAND_SPECS) registry.register(spec)

  // One validated wire mutation against the live doc. `solveAfter: false` is
  // the pattern's inner loop, which solves once at the end instead of per copy.
  async function runMutation(
    mutation: AssemblyWireMutation,
    solveAfter: boolean,
  ): Promise<ScriptFailure | AnnotatedSuccess> {
    // The pre-step document is the diff base for the reply's createdIds: one
    // snapshot here covers the operation path and the set_part_fixed edit path,
    // so a later mutation cannot forget to report what it wrote.
    const before = docNow()
    const validated = validateAssemblyMutation(mutation, {
      doc: docNow(),
      boundPartIds: new Set(binding.keys()),
      ...(fileIds !== null && { fileIds }),
      resolveRef,
    })
    if (!validated.ok) return failure(validated.error.code, validated.error.message)
    if ('macro' in validated) {
      return validated.macro === 'add_step_part'
        ? runStepPart(validated.part)
        : runPartPattern(validated.pattern)
    }
    needsSolve = false
    // Capture runs before the step writes anything: the seeds it measures
    // are the ones the solve below starts from. Its patch already lets an
    // explicit flip/angle/offset in this same step win, and says which it beat.
    const capture = captureRequested(mutation) ? captureStep(mutation, validated.input) : null
    let input = capture === null ? validated.input : capture.input
    if (validated.operation === 'add_part' || validated.operation === 'set_part_doc') {
      const target = validated.operation === 'add_part'
        ? input as AssemblyOperationInputs['add_part']
        : input as AssemblyOperationInputs['set_part_doc']
      const resolved = await resolvePartTarget(target.docId, target.partId)
      if (!resolved.ok) return resolved
      const adjusted = { ...target }
      if (resolved.partId !== undefined) adjusted.partId = resolved.partId
      else delete adjusted.partId
      input = adjusted as never
    }
    let poseKept: KeptPose | undefined
    if (mutation.type === 'set_part_fixed' && mutation.bake === false) {
      // The authored seed stays: only the flag is written, so a pose the
      // last solve diverged to never lands in the document. The editor
      // path keeps baking; this is the headless escape hatch for exactly
      // that case. Empty transforms and an empty moved set route the flag
      // through the guarded setter (assemblyOperations' rationale for the
      // editor cells): an absent `fixed` means false, so re-setting an
      // already-correct flag is absorbed as a no-op instead of materializing a
      // permanent `fixed: false` key and charging a dead undo entry.
      const { handle, fixed } = mutation
      applyMutation(ASSEMBLY_UNDO_LABELS.fixUnfixPart, {
        type: 'set_part_fixed',
        handle,
        fixed,
        transforms: {},
        moved: [],
      })
      poseKept = 'seed'
    } else {
      runAssemblyOperation(validated.operation, input as never, host())
      // A toggle that runs before this session ever solved has no last
      // solve to bake, so the seed it reports keeping is still the
      // authored one; anything else took the bake path.
      if (mutation.type === 'set_part_fixed') poseKept = last === null ? 'seed' : 'solved'
    }
    const created = createdAssemblyFeatureIds(before, docNow())
    if (needsSolve && solveAfter) await solve()
    return {
      ...okResult(created),
      ...(capture !== null && { captured: capture.captured }),
      ...(poseKept !== undefined && { poseKept }),
    }
  }

  // A STEP file becomes the part document that owns it, bound under a derived
  // id so a second instance of the same bytes reuses one document (and one bundle).
  // The binding is session state, not document state: undo removes the instance
  // and leaves the part available, exactly like the workspace gesture where the
  // part entry outlives the instance.
  //
  // With `split`, the file is parsed once and each solid is written to its own
  // STEP bytes (the same split the B2 workspace import uses), so every part is an
  // ordinary single-solid import. A one-solid file falls through to the plain
  // import above; a file with no solids is refused rather than instanced empty.
  async function runStepPart(request: StepPartRequest): Promise<ScriptFailure | AnnotatedSuccess> {
    const fileId = request.file
    const bytes = files.get(fileId)
    if (bytes === undefined) {
      return failure('unknown-target', `file "${fileId}" has no bytes in this call; pass it in the files map`)
    }
    if (bytes.byteLength === 0) {
      return failure('invalid-mutation', `file "${fileId}" is empty; a STEP import needs file bytes`)
    }
    if (request.split === true) {
      const split = await splitStepLocally(bytes)
      if (split === null) {
        return failure('unsupported', 'STEP splitting needs the local kernel (OCC.js is not provisioned)')
      }
      if (split.solids.length === 0) {
        return failure('invalid-mutation', `file "${fileId}" has no solids to split; import it as one part`)
      }
      if (split.solids.length > 1) return runSplitStepPart(request, split.solids)
    }
    const docId = stepPartDocId(fileId)
    const existing = binding.get(docId)
    if (existing !== undefined && (isAssemblyDoc(existing) || !importsFile(existing, fileId))) {
      return failure('unknown-target', `the STEP binding "${docId}" already names a part document that does not import `
        + `file "${fileId}"; bind the STEP under a fresh file id`)
    }
    const part = existing ?? buildStepDoc(fileId, randomId(18), request.name?.trim() || undefined)
    binding.set(docId, part)
    const entry = await bundleFor(docId, part)
    if (entry.outcome.error !== undefined) {
      return failure('unresolved-ref', `could not build part "${docId}": ${entry.outcome.error}`)
    }
    let refs
    try {
      refs = partRefsFromBundle(entry.bundle, part)
    } catch (e) {
      return failure('invalid-mutation', e instanceof Error ? e.message : String(e))
    }
    if (refs.length === 0) return failure('invalid-mutation', NO_PARTS_TO_PLACE)
    const partIds = refs.map(ref => ref.partId)
    let handles: string[]
    if (partIds.length === 1) {
      handles = [request.handle]
    } else {
      const width = String(partIds.length).length
      handles = partIds.map((_, index) => `${request.handle}_${String(index + 1).padStart(width, '0')}`)
    }
    for (const handle of handles) {
      if (findInstance(docNow(), handle) !== undefined
          || (docNow().features ?? []).some(feature => feature.id === `inst_${handle}`)) {
        return failure('invalid-mutation', `handle "${handle}" already exists in this assembly; the import derives `
          + `${handles.join(', ')} from the step's handle`)
      }
    }
    const inputs: AddPartInput[] = handles.map((handle, index) => addPartInput({
      handle,
      partId: partIds[index],
      position: request.position,
      rotation: request.rotation,
      // An expanded multi-part placement anchors its first instance; a
      // single-part import keeps the free placement it always had.
      ...(index === 0 && handles.length > 1 && { fixed: true }),
    }, docId))
    needsSolve = false
    if (inputs.length === 1) runAssemblyOperation('add_part', inputs[0], host())
    else runAssemblyOperation('add_parts', inputs, host())
    if (needsSolve) await solve()
    // The import's own notes, e.g. the colour it picked when the file's faces
    // disagreed: the reply is the only place a headless caller sees that pick.
    const notes = partOutcomes[docId]?.notes ?? []
    return {
      ...okResult(handles.map(handle => `inst_${handle}`)),
      part: { docId, name: stepPartName(part, fileId), fileId, partIds },
      handles,
      partIds,
      ...(notes.length > 0 && { note: notes.join('; ') }),
    }
  }

  // One part per solid, placed in solid order. The derived file ids are stable
  // (`<file>#<i>`), so a second split of the same file reuses the part documents
  // and only adds instances. `position`/`rotation` move the whole set: each
  // solid's bytes keep their own world coordinates, so one transform keeps the
  // file's internal layout exactly as the plain import places it.
  async function runSplitStepPart(
    request: StepPartRequest,
    solids: readonly { bytes: Uint8Array }[],
  ): Promise<ScriptFailure | AnnotatedSuccess> {
    const base = request.name?.trim() || request.file
    const width = String(solids.length).length
    const handles: string[] = []
    const parts: StepPartBinding[] = []
    const inputs: AddPartInput[] = []
    for (const [index, solid] of solids.entries()) {
      const suffix = String(index + 1).padStart(width, '0')
      const solidFile = `${request.file}#${suffix}`
      const docId = stepPartDocId(solidFile)
      const existing = binding.get(docId)
      if (existing !== undefined && (isAssemblyDoc(existing) || !importsFile(existing, solidFile))) {
        return failure('unknown-target', `the STEP binding "${docId}" already names a part document that does not import `
          + `file "${solidFile}"; bind the STEP under a fresh file id`)
      }
      const handle = `${request.handle}_${suffix}`
      if (findInstance(docNow(), handle) !== undefined
          || (docNow().features ?? []).some(feature => feature.id === `inst_${handle}`)) {
        return failure('invalid-mutation', `handle "${handle}" already exists in this assembly; the split derives `
          + `${request.handle}_1..${solids.length} from the step's handle`)
      }
      const featureId = randomId(18)
      const part = existing ?? buildStepDoc(solidFile, featureId, `${base}_${suffix}`)
      binding.set(docId, part)
      files.set(solidFile, solid.bytes)
      let partId = existing === undefined
        ? importStepPartIds(featureId, 1)[0]
        : importStepFeatureId(part)
      if (partId === undefined) {
        const resolved = await resolvePartTarget(docId, undefined)
        if (!resolved.ok) return resolved
        if (resolved.partId === undefined) return failure('invalid-mutation', NO_PARTS_TO_PLACE)
        partId = resolved.partId
      }
      handles.push(handle)
      parts.push({ docId, name: stepPartName(part, solidFile), fileId: solidFile, partId })
      inputs.push(addPartInput({
        handle,
        partId,
        position: request.position,
        rotation: request.rotation,
        // Only the anchor carries the flag: a free sibling keeps its seed pose
        // and must not materialize an authored `fixed: false`.
        ...(index === 0 && { fixed: true }),
      }, docId))
    }
    needsSolve = false
    runAssemblyOperation('add_parts', inputs, host())
    if (needsSolve) await solve()
    return {
      ...okResult(handles.map(handle => `inst_${handle}`)),
      handles,
      parts,
      partIds: parts.map(part => part.partId).filter((partId): partId is string => partId !== undefined),
    }
  }

  // A pattern is all or nothing: the copies and their mates are placed through
  // the ordinary add_part and add_mate paths, then folded into one undo entry.
  // A copy that fails restores the doc and the stack to before the step, so a
  // half-built ring never survives a refusal.
  async function runPartPattern(request: PartPatternRequest): Promise<ScriptFailure | AnnotatedSuccess> {
    const target = await resolvePartTarget(request.part, request.partId)
    if (!target.ok) return target
    const entry = await bundleFor(request.part, boundPart(request.part))
    if (entry.outcome.error !== undefined) {
      return failure('unresolved-ref', `could not build part "${request.part}": ${entry.outcome.error}`)
    }
    const partIndex = scopedPartIndex(entry, target.partId)
    if (partIndex instanceof Error) return failure('unresolved-ref', partIndex.message)
    // add_part bakes the last solve into every non-fixed seed, so the pose the
    // holes sit at once the copies are in is the solved one, not the stale seed.
    const poseOf = (handle: string): Transform3D | undefined => {
      const instance = findInstance(docNow(), handle)
      return instance?.fixed === true ? instance.transform : (last?.transforms[handle] ?? instance?.transform)
    }
    const expansion = expandPartPattern(request, {
      doc: docNow(),
      indexFor,
      partIndex,
      ...(target.partId !== undefined && { partId: target.partId }),
      poseOf,
    })
    if (!expansion.ok) return failure(expansion.code, expansion.message)
    // One preview transaction is the atomic step: a refusal cancels the whole
    // ring back to its pre-step document, and the commit banks the copies and
    // their mates as one entry under the pattern's label.
    if (!history.beginPreview()) {
      return failure('unsupported', 'the assembly session is not open')
    }
    previewing = true
    needsSolve = false
    const captured: MateCapture[] = []
    try {
      for (const copy of expansion.copies) {
        runAssemblyOperation('add_part', {
          docId: request.part,
          docRev: 0,
          handle: copy.handle,
          featureId: copy.featureId,
          ...(copy.partId !== undefined && { partId: copy.partId }),
          transform: copy.transform,
        }, host())
      }
      for (const copy of expansion.copies) {
        const result = await runMutation(copy.mate, false)
        if (!result.ok) {
          previewing = false
          history.cancelPreview()
          needsSolve = false
          return failure(result.code, `${copy.handle}: ${result.message}`)
        }
        if (result.captured !== undefined) captured.push(result.captured)
      }
    } catch (error) {
      previewing = false
      history.cancelPreview()
      needsSolve = false
      return failure('refused', error instanceof Error ? error.message : String(error))
    }
    previewing = false
    history.commitPreview(ASSEMBLY_UNDO_LABELS.addPartPattern)
    await solve()
    return {
      ...okResult(expansion.copies.flatMap(copy => [copy.featureId, copy.mate.featureId])),
      ...(captured.length > 0 && { captured: captured[0] }),
    }
  }

  const run = async (steps: readonly AssemblyScriptStep[]): Promise<ScriptRunOutcome> => {
    if (steps.length === 0) {
      await solve()
      return { ok: true, steps: [] }
    }
    const outcome = await runScript(
      steps,
      async (step) => {
        if ((step as { edit?: unknown }).edit !== undefined) {
          // Refuse before seeding or touching the history/id source: a refused
          // edit step must leave the session exactly as it was.
          return {
            ok: false,
            code: 'unsupported',
            message: 'edit-session steps apply only to part documents',
          }
        }
        const seed = stepSeedFor(docHashOf(docNow()), step)
        // The assembly document's ids mint in Rust now; the TypeScript source
        // still feeds the part documents a STEP import synthesizes, so both are
        // reseeded from the same step seed.
        history.reseed(seed)
        setIdSource(seededIdSource(seed))
        if ('command' in step) {
          const refusal = uiOnlyRefusal(step.command)
          if (refusal) return refusal
          needsSolve = false
          const result = registry.execute(step.command as CommandName, step.params)
          if (result.ok && needsSolve) await solve()
          return result
        }
        // A ref needs the part build, which is async: build every instance's
        // part first so the synchronous resolver has an index.
        await ensureBundles()
        return runMutation(step.mutation, true)
      },
    )
    // The run always ends with a solve of the final document, but a step that
    // just solved does not need a second identical solve (the doc did not move).
    if (last === null || lastSolvedDoc !== docNow()) await solve()
    return outcome
  }

  return {
    getDoc: docNow,
    history: {
      undoLength: () => history.undoLength(),
      redoLength: () => history.redoLength(),
      undoLabels: () => history.undoLabels(),
      redoLabels: () => history.redoLabels(),
    },
    registry,
    lastSolve: () => last,
    partOutcomes: () => ({ ...partOutcomes }),
    boundParts: () => Object.fromEntries(binding),
    files: () => Object.fromEntries(files),
    solve,
    run,
    repro: () => opts.journal?.repro(Object.fromEntries(binding)) ?? null,
    dispose: () => history.close(),
  }
}
