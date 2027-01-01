// The headless drawing session: one Rust `DrawingEngine` plus the editor's
// projection host wired to an in-process projector, an in-memory cache and the
// run's source binding. The node CLI and the MCP kernel worker run drawings
// through this, so both see the same derive pipeline the editor uses (R3, R5,
// R6, R8, R10).
//
// A run executes one mutation per step through `execute` (never `preview`), with
// the engine reseeded per step from the authored drawing hash and the step's own
// content. Projections are awaited after the last step, so a headless reply
// never leaves a view pending; the per-view rows are decoded from the same DVP
// bytes the engine stored, never from the SVG.

import { readFileSync } from 'node:fs'
import type { DrawingDoc, DrawingFeature, Ratio, TangentEdges } from '@/types/generated/drawing'
import type { AssemblyDoc, PartDoc } from '@/types/cad'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import { docHashOf } from '@/drive/docHash'
import { partSolvePayload } from '@/drive/solveWriteBack'
import { stepSeedFor } from '@/drive/seededIds'
import { DrawingJournal, type DrawingReproPayload } from '@/drive/journal'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import {
  drawingWasmInstalled,
  installDrawingWasm,
  newDrawing,
  openDrawing,
  type DrawingAnchorPredicate,
  type DrawingCentreMarkRow,
  type DrawingDimensionRow,
  type DrawingEngineStatus,
  type DrawingHandle,
  type DrawingNoteRow,
  type DrawingProjectionRequest,
} from '@/drawing/engine'
import type { Anchor } from '@/types/generated/drawing'
import { wrapDrawingSession } from '@/drawing/session'
import {
  createProjectionHost,
  type ProjectionCache,
  type ProjectionHost,
  type ProjectionHostState,
  type ProjectionJob,
  type ProjectionProjector,
  type ProjectionWorkspace,
} from '@/drawing/projectionHost'
import { drawingStatuses, levelOfNote, missingSourceMessage } from '@/drawing/status'
import { sheetOfView as canonicalSheetOfView } from '@/drawing/viewModel'
import {
  MAX_GENERATIONS_PER_SOURCE,
  MAX_PROJECTION_BYTES,
  MAX_PROJECTION_SOURCES,
  type ProjectionCacheEntry,
  type ProjectionCacheGetOptions,
  type ProjectionCachePutOptions,
} from '@/drawing/projectionCache'
import { estimatePayloadBytes } from '@/utils/core/payloadSize'
import { projectViews } from '@/kernel/drawing/projectViews'
import { decodeDvp, type DvpProjection, type DvpSegment } from '@/kernel/drawing/dvpCodec'
import { headlessCompositeSolver } from '@/drive/headlessAssembly'
import type { CompositeSolvePayload } from '@/kernel/assemblyComposite'
import type { MateSpec } from '@/kernel/solveAssembly'
import type { PartInputSpec } from '@/kernel/worker/solverProtocol'
import type { BoundDoc } from '@/drive/boundDoc'
import { isAssemblyDoc } from '@/drive/boundDoc'
import type { CommandCatalogEntry } from '@/drive/commandCatalog'
import { commandCatalog } from '@/drive/commandCatalog'
import { DRAWING_COMMAND_SPECS, type DrawingCommandContext } from '@/session/drawingCommandSpecs'

export interface DrawingSegmentCounts {
  visible: number
  hidden: number
  thin: number
}

export interface DrawingViewNote {
  level: 'note' | 'warning' | 'error'
  code?: string
  message: string
}

/** One view's report. `bbox_mm` is the projection's box in model millimetres
 *  (the source's unit scale applied), before the view's drawing scale; `scale`
 *  is the effective integer ratio. */
export interface DrawingViewRow {
  view: string
  sheet: string
  scale: Ratio
  bbox_mm: [number, number, number, number] | null
  segments: DrawingSegmentCounts
  algo: 'exact' | 'poly'
  notes: DrawingViewNote[]
}

export interface DrawingFrame {
  n: [number, number, number]
  x: [number, number, number]
  y: [number, number, number]
}

export interface DrawingMeasureViewRow extends DrawingViewRow {
  frame: DrawingFrame
}

export interface DrawingFeatureRow {
  id: string
  kind: string
  status: string
  message?: string
}

export interface DrawingStepError {
  code: string
  message: string
}

export interface DrawingStepOutcome {
  index: number
  kind: 'mutation' | 'command' | 'edit'
  id: string
  ok: boolean
  createdIds: string[]
  touchedIds: string[]
  error?: DrawingStepError
}

export type DrawingScriptStep =
  | { mutation: object; continueOnError?: boolean }
  | { command: string; params?: unknown; continueOnError?: boolean }

/** An assembly bound as one drawing source: its document and the flat binding
 *  the projection host reads through the same workspace. */
export interface AssemblySourceDoc {
  kind: 'assembly'
  doc: AssemblyDoc
  parts: ReadonlyMap<string, BoundDoc>
}

/** A drawing source: a part, or an assembly with its bound parts. */
export type DrawingSourceDoc = PartDoc | AssemblySourceDoc

export interface HeadlessDrawingOptions {
  // Null opens `new_default()`.
  doc: DrawingDoc | null
  sources: ReadonlyMap<string, DrawingSourceDoc>
  // The engine's id seed for construction; every step reseeds anyway.
  seed?: number
  // The projection cache shared across calls; defaults to a fresh memory one.
  cache?: ProjectionCache
  // The OCCT tag folded into the cache key. Defaults to `occ.pin.json`.
  occPinTag?: string
  // Test seam: an in-process projection instead of the real OCC projection.
  projector?: ProjectionProjector
  // Part manifest lookup for assembly labels; defaults to building each part
  // document once through the kernel.
  partRefsOf?: (docId: string) => Promise<import('@/utils/partRefs').PartRef[] | undefined>
}

export interface HeadlessDrawing {
  handle: DrawingHandle
  doc(): DrawingDoc
  hash(): string
  sources: ReadonlyMap<string, DrawingSourceDoc>
  run(steps: readonly DrawingScriptStep[]): Promise<DrawingRunResult>
  measure(): Promise<DrawingMeasureResult>
  refresh(): Promise<void>
  selectAnchors(view: string, predicate: DrawingAnchorPredicate): Promise<Anchor[]>
  exportSvg(sheet?: string): Promise<DrawingExportResult>
  exportPdf(): Promise<DrawingExportResult>
  exportDxf(sheet?: string, layers?: readonly string[]): Promise<DrawingExportResult>
  repro(): DrawingReproPayload | null
  dispose(): void
}

export interface DrawingRunResult {
  ok: boolean
  doc: DrawingDoc
  docHash: string
  steps: DrawingStepOutcome[]
  features: DrawingFeatureRow[]
  views: DrawingViewRow[]
  summary: string
  // True when the run bound a `sources` map. `detail: "changed"` cannot see a
  // source part edit from the drawing document alone, so it lists every view
  // in that case instead of hiding a view whose source changed.
  sourcesBound: boolean
  repro: DrawingReproPayload | null
}

export interface DrawingMeasureResult {
  ok: boolean
  doc: DrawingDoc
  docHash: string
  features: DrawingFeatureRow[]
  views: DrawingMeasureViewRow[]
  // Every dimension's value, text and status, in document order.
  dimensions: DrawingDimensionRow[]
  // Every centre mark's status, in document order.
  centre_marks: DrawingCentreMarkRow[]
  // Every note's leader status, in document order.
  notes: DrawingNoteRow[]
}

export interface DrawingExportResult {
  ok: boolean
  doc: DrawingDoc
  docHash: string
  sheet: string
  // `svg` for the SVG file, `pdf` for a multi-sheet PDF, `dxf` for one sheet.
  format: 'svg' | 'pdf' | 'dxf'
  // The SVG text for `format: 'svg'`; empty for the two byte formats.
  svg: string
  // The written bytes for `pdf` and `dxf`.
  bytes?: Uint8Array
  // What the file prints differently: annotations without a current
  // measurement, and PDF text characters outside WinAnsi.
  notes?: string[]
  features: DrawingFeatureRow[]
  views: DrawingViewRow[]
  error?: string
}

/** The in-memory cache's own counters, for the bound test. */
export interface BoundedMemoryProjectionCache extends ProjectionCache {
  sourceCount(): number
  generationCount(source: string): number
}

/** An in-memory cache with the host's calls and the editor cache's rules: 3
 *  generations per source, recency refreshed on use, a byte budget with the
 *  source count only as a backstop, and the refresh's working set pinned. A
 *  whole drawing run shares one across calls in the MCP worker; a test may keep
 *  its own. */
export function memoryProjectionCache(): BoundedMemoryProjectionCache {
  interface EntryRow {
    entry: ProjectionCacheEntry
    size: number
  }
  interface SourceRow {
    generations: string[]
    bytes: number
    lastUsed: number
  }
  const entries = new Map<string, EntryRow>()
  const sources = new Map<string, SourceRow>()
  let clock = 0
  const nextClock = (): number => {
    clock = Math.max(clock + 1, Date.now())
    return clock
  }

  const dropSource = (source: string): void => {
    for (const [key, row] of entries) {
      if (row.entry.source === source) entries.delete(key)
    }
    sources.delete(source)
  }

  const evict = (keepSource: string, pinned?: Iterable<string>): void => {
    const protectedIds = new Set(pinned ?? [])
    protectedIds.add(keepSource)
    let pinnedCount = 0
    let pinnedBytes = 0
    let totalBytes = 0
    for (const [source, row] of sources) {
      totalBytes += row.bytes
      if (protectedIds.has(source)) {
        pinnedCount++
        pinnedBytes += row.bytes
      }
    }
    const targetCount = Math.max(MAX_PROJECTION_SOURCES, pinnedCount)
    const targetBytes = Math.max(MAX_PROJECTION_BYTES, pinnedBytes)
    if (sources.size <= targetCount && totalBytes <= targetBytes) return
    const candidates = [...sources.entries()]
      .filter(([source]) => !protectedIds.has(source))
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed || (a[0] < b[0] ? -1 : 1))
    let count = sources.size
    for (const [source, row] of candidates) {
      if (count <= targetCount && totalBytes <= targetBytes) break
      dropSource(source)
      count--
      totalBytes -= row.bytes
    }
  }

  return {
    async get(cacheKey: string, options?: ProjectionCacheGetOptions) {
      const row = entries.get(cacheKey)
      if (row === undefined) return undefined
      if (options?.touch !== false) {
        const sourceRow = sources.get(row.entry.source)
        if (sourceRow !== undefined) sourceRow.lastUsed = nextClock()
      }
      return row.entry
    },
    async put(entry: ProjectionCacheEntry, options?: ProjectionCachePutOptions) {
      const size = estimatePayloadBytes(entry)
      const previous = entries.get(entry.cacheKey)
      if (previous !== undefined) {
        entries.delete(entry.cacheKey)
        const previousSource = sources.get(previous.entry.source)
        if (previousSource !== undefined) {
          previousSource.bytes = Math.max(0, previousSource.bytes - previous.size)
        }
      }
      entries.set(entry.cacheKey, { entry, size })
      const sourceRow = sources.get(entry.source) ?? { generations: [], bytes: 0, lastUsed: 0 }
      sourceRow.bytes += size
      sourceRow.generations = [
        ...sourceRow.generations.filter(generation => generation !== entry.generation),
        entry.generation,
      ]
      const evicted = sourceRow.generations.length > MAX_GENERATIONS_PER_SOURCE
        ? sourceRow.generations.splice(0, sourceRow.generations.length - MAX_GENERATIONS_PER_SOURCE)
        : []
      for (const generation of evicted) {
        for (const [key, row] of entries) {
          if (row.entry.source === entry.source && row.entry.generation === generation) {
            entries.delete(key)
            sourceRow.bytes = Math.max(0, sourceRow.bytes - row.size)
          }
        }
      }
      sourceRow.lastUsed = nextClock()
      sources.set(entry.source, sourceRow)
      evict(entry.source, options?.pinned)
    },
    async touch(sourceIds: readonly string[]) {
      for (const source of sourceIds) {
        const row = sources.get(source)
        if (row !== undefined) row.lastUsed = nextClock()
      }
    },
    sourceCount: () => sources.size,
    generationCount: source => sources.get(source)?.generations.length ?? 0,
  }
}

/** Make the node document package available. False when this build has none. */
export function ensureNodeDrawingWasm(): boolean {
  if (drawingWasmInstalled()) return true
  installDrawingWasm(loadDocWasmNode())
  return drawingWasmInstalled()
}

/** Read the OCCT tag the projection cache keys on. A missing or malformed pin
 *  is a build error, never an empty cache-key component: a silent `''` would
 *  let a different kernel build answer a cached projection. */
export function readOccPinTag(file: URL | string = new URL('../../occ.pin.json', import.meta.url)): string {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (e) {
    throw new Error(`the OCCT pin file ${String(file)} cannot be read: ${e instanceof Error ? e.message : String(e)}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (e) {
    throw new Error(`the OCCT pin file ${String(file)} is not JSON: ${e instanceof Error ? e.message : String(e)}`)
  }
  const tag = (parsed as { tag?: unknown }).tag
  if (typeof tag !== 'string' || tag === '') {
    throw new Error(`the OCCT pin file ${String(file)} has no tag`)
  }
  return tag
}

function defaultOccPinTag(): string {
  return readOccPinTag()
}

/** The workspace the host reads: one entry per bound source part. The text is
 *  JSON, which the workspace loader accepts exactly as it accepts YAML. */
class SourceWorkspace implements ProjectionWorkspace {
  private readonly entries: EntryMeta[]
  private readonly text: Map<string, string>

  constructor(sources: ReadonlyMap<string, DrawingSourceDoc>) {
    this.entries = []
    this.text = new Map()
    const add = (id: string, docKind: 'part' | 'assembly', doc: PartDoc | AssemblyDoc): void => {
      if (this.text.has(id)) return
      this.entries.push({
        id,
        path: `documents/${id}.json`,
        kind: 'document',
        name: id,
        docKind,
        rev: 1,
        contentHash: docHashOf(doc),
      })
      this.text.set(id, JSON.stringify(doc))
    }
    for (const [docId, source] of sources) {
      if ('doc' in source) {
        add(docId, 'assembly', source.doc)
        // The flat binding's entries are separate workspace entries with their
        // own kinds, so a nested assembly walks as an assembly and its leaves
        // stay parts.
        for (const [partId, bound] of source.parts) {
          add(partId, isAssemblyDoc(bound) ? 'assembly' : 'part', bound)
        }
      } else {
        add(docId, 'part', source)
      }
    }
  }

  async listEntries(): Promise<EntryMeta[]> {
    return this.entries
  }

  async readEntry(id: string): Promise<WorkspaceEntry> {
    const entry = this.entries.find(row => row.id === id)
    if (entry === undefined) throw new Error(`the source '${id}' is not bound`)
    return { ...entry, text: this.text.get(id) ?? '' }
  }

  async resolveFile(): Promise<Uint8Array | undefined> {
    return undefined
  }
}

/**
 * The headless assembly solve the drawing host injects. The binding travels in
 * the sources map; a sub-assembly's rigid bundle already rides its instance
 * spec, so only the leaf parts are built here (OCC is present in the kernel
 * worker). A build failure stays the solve's own named row.
 */
function assemblySolveFor(
  sources: ReadonlyMap<string, DrawingSourceDoc>,
): (docId: string, parts: PartInputSpec[], mates: MateSpec[], hashes: Record<string, string>) => Promise<CompositeSolvePayload | null> {
  const binding = new Map<string, BoundDoc>()
  for (const [sourceDocId, source] of sources) {
    if ('doc' in source) {
      binding.set(sourceDocId, source.doc)
      for (const [docId, doc] of source.parts) binding.set(docId, doc)
    } else {
      binding.set(sourceDocId, source)
    }
  }
  const solver = headlessCompositeSolver(binding, new Map())
  return async (docId, parts, mates, hashes) => {
    const response = await solver.solve(docId, parts, mates, hashes)
    return {
      transforms: response.transforms,
      bodies: response.bodies,
      localAnchors: response.localAnchors,
      ...(response.anchorDescriptors !== undefined && { anchorDescriptors: response.anchorDescriptors }),
      ...(response.leaves !== undefined && { leaves: response.leaves }),
      ...(response.status !== undefined && { status: response.status }),
    }
  }
}

// Part manifests from the bound source documents. Built once per content
// through the kernel; a kernel that is unavailable leaves the manifest
// unresolved so legacy labels still apply.
function partRefsFor(
  sources: ReadonlyMap<string, DrawingSourceDoc>,
): (docId: string) => Promise<import('@/utils/partRefs').PartRef[] | undefined> {
  const binding = new Map<string, BoundDoc>()
  for (const [sourceDocId, source] of sources) {
    if ('doc' in source) {
      binding.set(sourceDocId, source.doc)
      for (const [docId, doc] of source.parts) binding.set(docId, doc)
    } else {
      binding.set(sourceDocId, source)
    }
  }
  const memo = new Map<string, Promise<import('@/utils/partRefs').PartRef[] | undefined>>()
  return async (docId) => {
    const bound = binding.get(docId)
    if (!bound || isAssemblyDoc(bound)) return undefined
    const key = `${docId}\u0000${docHashOf(bound)}`
    let pending = memo.get(key)
    if (pending === undefined) {
      pending = (async () => {
        try {
          const payload = partSolvePayload(bound, docId)
          const { runEphemeralBuild } = await import('@/kernel/solveLocally')
          const { toPartBundle, scaleBundleToMillimetres } = await import('@/kernel/partBundle')
          const { lengthUnitOf, partToAssemblyScale } = await import('@/utils/lengthUnit')
          const { partRefsFromBundle } = await import('@/utils/partRefs')
          const built = await runEphemeralBuild(payload, new Map(), (ephemeral) => (
            scaleBundleToMillimetres(
              toPartBundle(
                docId, docHashOf(bound), ephemeral.response.bodies as Record<string, import('@/types/cad').PartResult>,
                bound.part_style, ephemeral.response.sheets,
                ephemeral.response.result as Record<string, import('@/types/cad').SketchData>,
                lengthUnitOf(bound.length_unit),
              ),
              partToAssemblyScale(bound),
            )
          ))
          if (!built) return undefined
          return partRefsFromBundle(built, bound)
        } catch (e) {
          if (e instanceof Error && /local solver unavailable|not provisioned/i.test(e.message)) return undefined
          throw e
        }
      })()
      memo.set(key, pending)
    }
    return pending
  }
}

function projectorFor(): ProjectionProjector {
  return async (job: ProjectionJob) => {
    const files = job.files ? new Map<string, Uint8Array>(Object.entries(job.files)) : undefined
    const reply = await projectViews(job.spec, files, job.frames, job.anchors, job.unitScale, job.source)
    return reply === null ? null : {
      projections: reply.projections,
      resolutions: reply.resolutions,
      notes: reply.notes,
      errors: reply.errors,
    }
  }
}

function isBaseView(feature: DrawingFeature): feature is Extract<DrawingFeature, { kind: 'base_view' }> {
  return feature.kind === 'base_view'
}

function isProjectedView(feature: DrawingFeature): feature is Extract<DrawingFeature, { kind: 'projected_view' }> {
  return feature.kind === 'projected_view'
}

function isSheet(feature: DrawingFeature): feature is Extract<DrawingFeature, { kind: 'sheet' }> {
  return feature.kind === 'sheet'
}

function featureById(doc: DrawingDoc, id: string): DrawingFeature | undefined {
  return doc.features.find(feature => feature.id === id)
}

function refId(ref: string): string {
  return ref.startsWith('@') ? ref.slice(1) : ref
}

// A base view is its own root and a projected view's parent is always a base
// view (the validator refuses anything else), so the walk is at most one step.
function rootBaseView(doc: DrawingDoc, id: string): Extract<DrawingFeature, { kind: 'base_view' }> | null {
  const feature = featureById(doc, id)
  if (feature === undefined) return null
  if (isBaseView(feature)) return feature
  if (!isProjectedView(feature)) return null
  const parent = featureById(doc, refId(feature.projected_view.parent))
  return parent !== undefined && isBaseView(parent) ? parent : null
}

function sheetOfView(doc: DrawingDoc, view: string): string {
  return canonicalSheetOfView(doc, view) ?? ''
}

function sheetFeature(doc: DrawingDoc, id: string): Extract<DrawingFeature, { kind: 'sheet' }> | null {
  const feature = featureById(doc, id)
  return feature !== undefined && isSheet(feature) ? feature : null
}

function scaleOfView(doc: DrawingDoc, view: string): Ratio {
  const base = rootBaseView(doc, view)
  if (base === null) return [1, 1]
  if (base.base_view.scale !== undefined) return [base.base_view.scale[0], base.base_view.scale[1]]
  const sheet = sheetFeature(doc, refId(base.base_view.sheet))
  return sheet === null ? [1, 1] : [sheet.sheet.scale[0], sheet.sheet.scale[1]]
}

// The HLR class bits, mirrored from drawing-core's style table. The counts a
// reply reports are the styles the writer actually draws, so a smooth edge the
// view hides is not counted at all.
const HLR_VISIBLE = 0x01
const HLR_SHARP = 0x02
const HLR_SMOOTH = 0x04
const HLR_SEWN = 0x08
const HLR_OUTLINE = 0x10
const HLR_BREAK = 0x20

export function segmentStyle(
  cls: number,
  options: { hidden: boolean; tangent: TangentEdges },
): keyof DrawingSegmentCounts | null {
  const visible = (cls & HLR_VISIBLE) !== 0
  // A break line is no line of the part: thin when visible, dropped when
  // hidden, ahead of every other class bit as drawing-core's style table does.
  if ((cls & HLR_BREAK) !== 0) {
    return visible ? 'thin' : null
  }
  if ((cls & (HLR_SEWN | HLR_OUTLINE)) !== 0) {
    if (visible) return 'visible'
    return options.hidden ? 'hidden' : null
  }
  if ((cls & HLR_SMOOTH) !== 0) {
    if (!visible) return null
    if (options.tangent === 'hidden') return null
    return options.tangent === 'thin' ? 'thin' : 'visible'
  }
  if (visible) return 'visible'
  return (cls & HLR_SHARP) !== 0 && options.hidden ? 'hidden' : null
}

const TAU = Math.PI * 2

function remEuclid(value: number, modulus: number): number {
  const result = value % modulus
  return result < 0 ? result + modulus : result
}

function sweepOf(start: number, end: number): number {
  const sweep = remEuclid(end - start, TAU)
  return sweep <= 1e-12 ? TAU : sweep
}

function angleInSweep(angle: number, start: number, sweep: number): boolean {
  return remEuclid(angle - start, TAU) <= sweep + 1e-12
}

function ellipsePoint(
  center: [number, number],
  a: number,
  b: number,
  rotation: number,
  t: number,
): [number, number] {
  const sinR = Math.sin(rotation)
  const cosR = Math.cos(rotation)
  const sinT = Math.sin(t)
  const cosT = Math.cos(t)
  const ax = a * cosT
  const by = b * sinT
  return [
    center[0] + ax * cosR - by * sinR,
    center[1] + ax * sinR + by * cosR,
  ]
}

interface Box {
  min: [number, number]
  max: [number, number]
  empty: boolean
}

function emptyBox(): Box {
  return { min: [Infinity, Infinity], max: [-Infinity, -Infinity], empty: true }
}

function includePoint(box: Box, point: [number, number]): void {
  box.min = [Math.min(box.min[0], point[0]), Math.min(box.min[1], point[1])]
  box.max = [Math.max(box.max[0], point[0]), Math.max(box.max[1], point[1])]
  box.empty = false
}

/** The projection box over every segment and cut region, the same curve extents
 *  `drawing-core` uses to centre a view. */
function projectionBox(projection: DvpProjection): Box {
  const box = emptyBox()
  for (const segment of projection.segments) includeCurve(box, segment)
  for (const loop of (projection.regions ?? []).flatMap(region => region.loops)) {
    for (const curve of loop.curves) includeCurve(box, curve)
  }
  return box
}

function includeCurve(box: Box, curve: Pick<DvpSegment, 'curve' | 'params'>): void {
  const p = curve.params
  switch (curve.curve) {
    case 0:
      includePoint(box, [p[0], p[1]])
      includePoint(box, [p[2], p[3]])
      return
    case 1: {
      const [cx, cy, radius, start, end] = p
      const sweep = sweepOf(start, end)
      includePoint(box, [cx + radius * Math.cos(start), cy + radius * Math.sin(start)])
      includePoint(box, [cx + radius * Math.cos(start + sweep), cy + radius * Math.sin(start + sweep)])
      for (let quarter = 0; quarter < 4; quarter++) {
        const angle = quarter * Math.PI / 2
        if (angleInSweep(angle, start, sweep)) {
          includePoint(box, [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)])
        }
      }
      return
    }
    case 2: {
      const [cx, cy, a, b, rotation, t0, t1] = p
      const sweep = sweepOf(t0, t1)
      const center: [number, number] = [cx, cy]
      includePoint(box, ellipsePoint(center, a, b, rotation, t0))
      includePoint(box, ellipsePoint(center, a, b, rotation, t0 + sweep))
      const sinR = Math.sin(rotation)
      const cosR = Math.cos(rotation)
      const candidates = [
        Math.atan2(-b * sinR, a * cosR),
        Math.atan2(b * cosR, a * sinR),
      ]
      for (const candidate of candidates) {
        if (!Number.isFinite(candidate)) continue
        for (const offset of [0, Math.PI]) {
          const t = candidate + offset
          if (angleInSweep(t, t0, sweep)) includePoint(box, ellipsePoint(center, a, b, rotation, t))
        }
      }
      return
    }
    case 3: {
      const count = p[0]
      if (!Number.isFinite(count) || count < 0) return
      for (let i = 0; i < count; i++) {
        includePoint(box, [p[1 + i * 2], p[2 + i * 2]])
      }
      return
    }
  }
}

function bboxMm(projection: DvpProjection | null): [number, number, number, number] | null {
  if (projection === null) return null
  const box = projectionBox(projection)
  if (box.empty) return null
  const unit = projection.unitToMm
  return [box.min[0] * unit, box.min[1] * unit, box.max[0] * unit, box.max[1] * unit]
}

function segmentCounts(
  projection: DvpProjection | null,
  options: { hidden: boolean; tangent: TangentEdges },
): DrawingSegmentCounts {
  const counts: DrawingSegmentCounts = { visible: 0, hidden: 0, thin: 0 }
  if (projection === null) return counts
  for (const segment of projection.segments) {
    const style = segmentStyle(segment.cls, options)
    if (style !== null) counts[style]++
  }
  return counts
}

function frameOf(request: DrawingProjectionRequest): DrawingFrame {
  const [dx, dy, dz] = request.frame.dir
  const n: [number, number, number] = [-dx, -dy, -dz]
  const x: [number, number, number] = [...request.frame.x_dir]
  return {
    n,
    x,
    y: [
      n[1] * x[2] - n[2] * x[1],
      n[2] * x[0] - n[0] * x[2],
      n[0] * x[1] - n[1] * x[0],
    ],
  }
}

function viewNotes(
  view: string,
  host: ProjectionHost,
  hasProjection: boolean,
): DrawingViewNote[] {
  const state = host.state()
  const notes: DrawingViewNote[] = []
  const note = state.notes.get(view)
  if (note !== undefined) {
    notes.push({
      level: levelOfNote(note.code),
      code: note.code,
      message: note.message,
    })
  }
  const error = state.errors.get(view)
  if (error !== undefined) notes.push({ level: 'error', message: error })
  const missing = state.missing.get(view)
  if (missing !== undefined) {
    notes.push({ level: 'error', message: missingSourceMessage(missing) })
  }
  if (!hasProjection && error === undefined && missing === undefined) {
    notes.push({ level: 'error', message: 'the projection did not arrive' })
  }
  return notes
}

/** The request each drawn view shows. A view with local cuts also asks for its
 *  uncut picture, which is only measured and is no view of its own. */
function shownRequests(handle: DrawingHandle): DrawingProjectionRequest[] {
  return handle.projectionRequests().filter(request => !request.measure_only)
}

function viewRows(
  doc: DrawingDoc,
  handle: DrawingHandle,
  host: ProjectionHost,
): DrawingViewRow[] {
  const projections = host.viewProjections()
  const lineOptions = new Map(handle.viewLineOptions().map(row => [row.view, row]))
  return shownRequests(handle).map((request) => {
    const bytes = projections.get(request.view)
    const projection = bytes === undefined ? null : decodeDvp(bytes)
    const options = { hidden: request.options.hidden, tangent: lineOptions.get(request.view)!.tangent_edges }
    const notes = viewNotes(request.view, host, projection !== null)
    // An exact run that threw is re-run polygonally and carries the
    // hidden-approximated note; the row names the algorithm that produced the
    // bytes, not the one the document asked for.
    const approximated = notes.some(note => note.code === 'hidden-approximated')
    return {
      view: request.view,
      sheet: sheetOfView(doc, request.view),
      scale: scaleOfView(doc, request.view),
      bbox_mm: bboxMm(projection),
      segments: segmentCounts(projection, options),
      algo: approximated ? 'poly' : request.options.algo,
      notes,
    }
  })
}

function measureViewRows(
  doc: DrawingDoc,
  handle: DrawingHandle,
  host: ProjectionHost,
): DrawingMeasureViewRow[] {
  const requests = new Map(shownRequests(handle).map(request => [request.view, request]))
  return viewRows(doc, handle, host).map(row => ({
    ...row,
    frame: frameOf(requests.get(row.view)!),
  }))
}

/** Map the engine's derive rows plus the host's failures to the reply's
 *  problem rows. `drawingStatuses` supplies the one status vocabulary; a
 *  pending row that survives a headless run is a failed projection here, never
 *  a grey view the `ok` predicate ignores. */
export function drawingFeatureRows(
  doc: DrawingDoc,
  derive: readonly DrawingEngineStatus[],
  state: ProjectionHostState,
): DrawingFeatureRow[] {
  const statuses = drawingStatuses({
    engine: derive,
    errors: state.errors,
    missing: state.missing,
    notes: state.notes,
    labelOf: id => id,
  })
  const mapped = new Map(statuses.map(row => [row.view, row]))
  const rows: DrawingFeatureRow[] = []
  for (const row of derive) {
    const status = mapped.get(row.id)
    if (status === undefined && row.status === 'ok') continue
    const level = status?.level ?? (row.status === 'pending' ? 'pending' : row.status === 'ok' ? 'note' : 'error')
    if (level === 'note') continue
    const message = status?.message ?? row.message
    rows.push({
      id: row.id,
      kind: featureById(doc, row.id)?.kind ?? 'view',
      status: level === 'pending' ? 'error' : level,
      ...(message !== undefined && message !== '' && { message }),
    })
  }
  return rows
}

function drawingSummary(doc: DrawingDoc, views: readonly DrawingViewRow[], features: readonly DrawingFeatureRow[]): string {
  const sheets = doc.features.filter(isSheet).map(feature => feature.id)
  const rows = views.map(row => `${row.view} (${row.sheet || 'no sheet'})`)
  const head = `views: ${rows.join(', ') || 'none'}; sheets: ${sheets.join(', ') || 'none'}`
  return features.length === 0
    ? head
    : `${head}; problems: ${features.map(row => `${row.id} ${row.status}${row.message === undefined ? '' : ` (${row.message})`}`).join('; ')}`
}

function stepId(step: DrawingScriptStep): { kind: 'mutation' | 'command'; id: string } {
  if ('command' in step) return { kind: 'command', id: step.command }
  const type = 'type' in step.mutation ? (step.mutation as { type?: unknown }).type : undefined
  return { kind: 'mutation', id: typeof type === 'string' ? type : 'mutation' }
}

function openHandle(options: HeadlessDrawingOptions): DrawingHandle {
  if (!ensureNodeDrawingWasm()) {
    throw new Error('the drawing document package is not available in this build')
  }
  if (options.doc === null) {
    const opened = newDrawing({ ...(options.seed !== undefined && { seed: options.seed }) })
    if (!opened.ok) throw new Error(opened.message)
    return opened.handle
  }
  const opened = openDrawing(JSON.stringify(options.doc), { ...(options.seed !== undefined && { seed: options.seed }) })
  if (!opened.ok) throw new Error(opened.message)
  return opened.handle
}

export function createHeadlessDrawing(options: HeadlessDrawingOptions): HeadlessDrawing {
  const handle = openHandle(options)
  const host = createProjectionHost({
    engine: handle,
    workspace: new SourceWorkspace(options.sources),
    projector: options.projector ?? projectorFor(),
    assemblySolve: assemblySolveFor(options.sources),
    partRefsOf: options.partRefsOf ?? partRefsFor(options.sources),
    occPinTag: options.occPinTag ?? defaultOccPinTag(),
    cache: options.cache ?? memoryProjectionCache(),
  })
  const journal = new DrawingJournal()
  let disposed = false

  const refresh = async (): Promise<void> => {
    await host.refresh()
  }

  const run = async (steps: readonly DrawingScriptStep[]): Promise<DrawingRunResult> => {
    journal.beginDocument(handle.doc(), handle.hash())
    const outcomes: DrawingStepOutcome[] = []
    let ok = true
    for (const [index, step] of steps.entries()) {
      const continueOnError = step.continueOnError === true
      const edit = (step as { edit?: unknown }).edit
      if (edit !== undefined) {
        // Check before reading the mutation, seeding, or beginning a journal
        // step: a refused edit step must not touch the engine or the journal.
        const outcome: DrawingStepOutcome = {
          index,
          kind: 'edit',
          id: edit === 'open' ? 'open_edit' : edit === 'close' ? 'close_edit' : 'invalid-step',
          ok: false,
          createdIds: [],
          touchedIds: [],
          error: {
            code: 'unsupported',
            message: `drawing step ${index} is an edit-session step; edit steps apply only to part documents`,
          },
        }
        outcomes.push(outcome)
        ok = false
        if (!continueOnError) break
        continue
      }
      const seed = stepSeedFor(handle.hash(), step)
      handle.reseed(seed)
      journal.beginStep(seed)
      const info = stepId(step)
      if ('command' in step) {
        const outcome: DrawingStepOutcome = {
          index,
          kind: info.kind,
          id: info.id,
          ok: false,
          createdIds: [],
          touchedIds: [],
          error: {
            code: 'unsupported',
            message: `drawing step ${index} is a command; a headless drawing run takes mutation steps`,
          },
        }
        outcomes.push(outcome)
        ok = false
        if (!continueOnError) break
        continue
      }
      const mutation = step.mutation
      const before = handle.hash()
      const cursor = handle.idCursor()
      const result = handle.execute(mutation)
      if (result.ok) {
        journal.record({
          mutation,
          idCursor: cursor,
          idCursorAfter: handle.idCursor(),
          beforeHash: before,
          afterHash: handle.hash(),
        })
      }
      const outcome: DrawingStepOutcome = {
        index,
        kind: info.kind,
        id: info.id,
        ok: result.ok,
        createdIds: result.ok ? [...result.created] : [],
        touchedIds: result.ok ? [...result.touched] : [],
        ...(result.ok ? {} : { error: { code: result.code, message: result.message } }),
      }
      outcomes.push(outcome)
      if (!result.ok) {
        ok = false
        if (!continueOnError) break
      }
    }
    await refresh()
    const doc = handle.savedDoc()
    const derive = handle.derive()
    const features = drawingFeatureRows(doc, derive, host.state())
    const views = viewRows(doc, handle, host)
    const failedProjection = views.some(row => row.notes.some(note => note.level === 'error'))
    return {
      ok: ok && !failedProjection && !features.some(row => row.status === 'error' || row.status === 'missing'),
      doc,
      docHash: handle.hash(),
      steps: outcomes,
      features,
      views,
      summary: drawingSummary(doc, views, features),
      sourcesBound: options.sources.size > 0,
      repro: journal.repro(),
    }
  }

  const measure = async (): Promise<DrawingMeasureResult> => {
    await refresh()
    const doc = handle.savedDoc()
    const derive = handle.derive()
    const features = drawingFeatureRows(doc, derive, host.state())
    return {
      ok: !features.some(row => row.status === 'error' || row.status === 'missing'),
      doc,
      docHash: handle.hash(),
      features,
      views: measureViewRows(doc, handle, host),
      dimensions: handle.dimensions(),
      centre_marks: handle.centreMarks(),
      notes: handle.notes(),
    }
  }

  const selectAnchors = async (
    view: string,
    predicate: DrawingAnchorPredicate,
  ): Promise<Anchor[]> => {
    await refresh()
    const state = host.state()
    const failure = state.errors.get(view) ?? state.missing.get(view)
    if (failure !== undefined) throw new Error(failure)
    const selection = handle.selectAnchors(view, predicate)
    if (selection === null) throw new Error(`the view "${view}" has no current projection`)
    if (!Array.isArray(selection)) throw new Error(selection.error)
    return selection
  }

  const exportContext = async (): Promise<{
    doc: DrawingDoc
    features: DrawingFeatureRow[]
    views: DrawingViewRow[]
    ok: boolean
  }> => {
    await refresh()
    const doc = handle.savedDoc()
    const derive = handle.derive()
    const features = drawingFeatureRows(doc, derive, host.state())
    const views = viewRows(doc, handle, host)
    const failedProjection = views.some(row => row.notes.some(note => note.level === 'error'))
    return {
      doc,
      features,
      views,
      ok: !failedProjection && !features.some(row => row.status === 'error' || row.status === 'missing'),
    }
  }

  const exportSvg = async (sheet?: string): Promise<DrawingExportResult> => {
    const { doc, features, views, ok } = await exportContext()
    const fallback = doc.features.find(isSheet)?.id ?? ''
    const sheetId = sheet ?? fallback
    if (sheetId === '') {
      return {
        ok: false,
        doc,
        docHash: handle.hash(),
        sheet: '',
        format: 'svg',
        svg: '',
        features,
        views,
        error: 'the drawing has no sheet to export',
      }
    }
    let svg: string
    let notes: string[]
    try {
      svg = handle.exportSvg(sheetId)
      notes = handle.exportNotes()
    } catch (e) {
      return {
        ok: false,
        doc,
        docHash: handle.hash(),
        sheet: sheetId,
        format: 'svg',
        svg: '',
        features,
        views,
        error: e instanceof Error ? e.message : String(e),
      }
    }
    return {
      ok,
      doc,
      docHash: handle.hash(),
      sheet: sheetId,
      format: 'svg',
      svg,
      ...(notes.length > 0 && { notes }),
      features,
      views,
    }
  }

  const exportPdf = async (): Promise<DrawingExportResult> => {
    const { doc, features, views, ok } = await exportContext()
    try {
      const bytes = handle.exportPdf()
      const notes = handle.exportNotes()
      return {
        ok,
        doc,
        docHash: handle.hash(),
        sheet: '',
        format: 'pdf',
        svg: '',
        bytes,
        ...(notes.length > 0 && { notes }),
        features,
        views,
      }
    } catch (e) {
      return {
        ok: false,
        doc,
        docHash: handle.hash(),
        sheet: '',
        format: 'pdf',
        svg: '',
        features,
        views,
        error: e instanceof Error ? e.message : String(e),
      }
    }
  }

  const exportDxf = async (
    sheet?: string,
    layers?: readonly string[],
  ): Promise<DrawingExportResult> => {
    const { doc, features, views, ok } = await exportContext()
    const sheetId = sheet ?? doc.features.find(isSheet)?.id ?? ''
    if (sheetId === '') {
      return {
        ok: false,
        doc,
        docHash: handle.hash(),
        sheet: '',
        format: 'dxf',
        svg: '',
        features,
        views,
        error: 'the drawing has no sheet to export',
      }
    }
    try {
      const bytes = handle.exportDxf(sheetId, layers)
      const notes = handle.exportNotes()
      return {
        ok,
        doc,
        docHash: handle.hash(),
        sheet: sheetId,
        format: 'dxf',
        svg: '',
        bytes,
        ...(notes.length > 0 && { notes }),
        features,
        views,
      }
    } catch (e) {
      return {
        ok: false,
        doc,
        docHash: handle.hash(),
        sheet: sheetId,
        format: 'dxf',
        svg: '',
        features,
        views,
        error: e instanceof Error ? e.message : String(e),
      }
    }
  }

  return {
    handle,
    doc: () => handle.doc(),
    hash: () => handle.hash(),
    sources: options.sources,
    run,
    measure,
    refresh,
    selectAnchors,
    exportSvg,
    exportPdf,
    exportDxf,
    repro: () => journal.repro(),
    dispose: () => {
      if (disposed) return
      disposed = true
      host.dispose()
      handle.dispose()
    },
  }
}

/** The drawing command table with a fresh default document's enabled verdicts;
 *  reading the catalog runs no command. */
export function drawingCommandCatalog(): CommandCatalogEntry[] {
  if (!ensureNodeDrawingWasm()) return commandCatalog(DRAWING_COMMAND_SPECS, () => 'the drawing document package is not available')
  const opened = newDrawing()
  if (!opened.ok) return commandCatalog(DRAWING_COMMAND_SPECS, () => opened.message)
  const session = wrapDrawingSession(opened.handle)
  try {
    const context: DrawingCommandContext = {
      editor: 'drawing',
      session,
      doc: session.doc(),
      // A drawing view's source is a workspace part, so the catalog must not
      // read a headless run as "there is no part in this workspace".
      parts: [{ id: 'sources', name: 'sources' }],
      selection: [],
      selectedFeature: null,
      sheetId: session.doc().features.find(isSheet)?.id ?? null,
      fromTaken: () => false,
      onExportSvg: () => {},
      onFit: () => {},
      startProjectedView: () => {},
      startSectionView: () => {},
      startDetailView: () => {},
      startLocalCut: () => {},
      startNote: () => {},
      startText: () => {},
      startDimension: () => {},
      startCentreMark: () => {},
      cancelEdit: () => {},
      deleteSelected: () => {},
      onSheetAdded: () => {},
    }
    const specs = new Map(DRAWING_COMMAND_SPECS.map(spec => [spec.id, spec]))
    return commandCatalog(DRAWING_COMMAND_SPECS, id => specs.get(id)?.enabled(context) ?? 'unknown command')
  } finally {
    session.dispose()
  }
}
