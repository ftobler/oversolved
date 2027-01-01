// The TypeScript face of the Rust drawing engine.
//
// R3: Rust owns the live document and its history; this folder holds only the
// read-only snapshot, keyed by the engine's version counter, and the adapter a
// React consumer subscribes to. Nothing here mutates the document object.
//
// The wasm package is installed once (`installDrawingWasm`) by whichever host
// loaded it, so this core module stays free of the browser and Node loaders.

import type {
  Anchor,
  AnchorRole,
  DimensionDef,
  DimKind,
  DrawingDoc,
  DrawingMutation,
  Extreme,
  LeaderStyle,
  LineOrientation,
  MeasureSpace,
  Ratio,
  SectionEnds,
  SectionLine,
  Side,
  TangentEdges,
} from '@/types/generated/drawing'
import type { SessionErrorCode } from '@/session/result'
import type { DocWasm, DrawingWasmEngine } from '@/wasm-kernel/docWasm'
import type { SkippedFeature } from '@/persistence/docSchema'
import { drawingYamlToJson } from './persist'

export interface DrawingDiagnostic {
  code: string
  message: string
}

export interface DrawingApplied {
  ok: true
  created: string[]
  touched: string[]
}

export interface DrawingFailure {
  ok: false
  code: SessionErrorCode
  message: string
  diagnostics?: DrawingDiagnostic[]
}

export type DrawingResult = DrawingApplied | DrawingFailure

/** A started transaction is an ordinary success with the id it opened. */
export interface DrawingTransactionStarted extends DrawingApplied {
  id: string
}

export type DrawingBeginResult = DrawingTransactionStarted | DrawingFailure

export interface DrawingOpenResult {
  ok: true
  handle: DrawingHandle
  // Features a lenient open dropped; empty on an ordinary open.
  skipped: SkippedFeature[]
}

export type DrawingOpenFailure = DrawingFailure

export type DrawingTransactionKind = 'preview' | 'edit'

export interface DrawingHistory {
  undo: string[]
  redo: string[]
}

/** The journal entry one executed mutation leaves: what ran and where the id
 *  source stood before it, so a replay seeks there before applying. */
export interface DrawingJournalChange {
  mutation: unknown
  id_cursor: number
}

export type DrawingJournalSink = (change: DrawingJournalChange) => void

export interface DrawingOpenOptions {
  // The id-source seed. A drive step passes the step seed; the app passes a
  // generation seed drawn from crypto.
  seed?: number
  // Open by dropping the feature entries the typed drawing reader refuses.
  skipUnreadable?: boolean
  journal?: DrawingJournalSink
  /** A rewind (undo, redo or cancel) leaves a held journal suffix unreplayable,
   *  exactly as the part journal restarts its generation. Called only when the
   *  rewind actually moved or closed something. History moves pass 'history'
   *  and drop every page gesture; a cancelled transaction is the gesture's
   *  own rewind and only resets the edit card it may have invalidated. */
  onReset?: (reason: DrawingRewindReason) => void
}

export type DrawingRewindReason = 'history' | 'cancel'

/** One local cut of a requested view: what to remove, from the border down to
 *  the depth, and the parts it leaves whole. */
export interface DrawingCutRequest {
  depth_origin: [number, number, number]
  normal: [number, number, number]
  boundary: import('@/kernel/drawing/types').BorderPiece[]
  uncut?: string[]
}

/** One frame the OCC Worker must project, as Rust names it. */
export interface DrawingProjectionRequest {
  key: string
  view: string
  source: { doc_id: string; kind: 'part' | 'assembly' }
  frame: {
    origin: [number, number, number]
    dir: [number, number, number]
    x_dir: [number, number, number]
  }
  // A section view's cut plane, resolved by Rust; absent for a normal view.
  section?: import('@/kernel/drawing/types').SectionFrame
  // A section with no line to cut along yet: its anchors want an answer, but
  // projecting it would draw the whole part.
  waiting?: boolean
  // The view's local cuts, as resolved as a section's plane.
  cuts?: DrawingCutRequest[]
  // The view without its local cuts, which their depths and the view's place
  // are read from, or a section without its ends. The engine wants the bytes;
  // the view never shows them.
  measure_only?: boolean
  options: { hidden: boolean; smooth: boolean; algo: 'exact' | 'poly' }
  // The bodies or instance paths the view shows, when filtered.
  bodies?: string[]
  instances?: string[]
  anchors: import('@/kernel/drawing/types').RequestAnchor[]
}

/** One feature's derive status, before the host adds the workspace's own. */
export interface DrawingEngineStatus {
  id: string
  // The stored feature kind; a dimension row's message already names its view.
  kind: string
  status: string
  message?: string
}

/** The line options one view draws with, after inheritance and the defaults:
 *  what a card shows, never the stored field alone. */
export interface DrawingViewLineOptions {
  view: string
  hidden_lines: boolean
  tangent_edges: TangentEdges
}

/** One dimension's derived row: the value and text a measure or a status reads. */
export interface DrawingDimensionRow {
  id: string
  view: string
  kind: DimKind
  // The space the value is measured in: the dimension's override, else the
  // view's default (3D in an axonometric view, 2D in a principal one).
  space: MeasureSpace
  // The view's default, what clearing the override returns to.
  space_default: MeasureSpace
  status: 'ok' | 'pending' | 'error'
  message?: string
  // The reference is gone, so no edit of the dimension measures it again.
  // Absent on a refused value, which another kind or space may mend.
  lost?: boolean
  value?: number
  text?: string
  // What the Text field evaluates to: the label without tolerance or limits.
  main_text?: string
}

/** One centre mark's derived row: its view and status. */
export interface DrawingCentreMarkRow {
  id: string
  view: string
  status: 'ok' | 'pending' | 'error'
  message?: string
}

/** One note's derived row: its view (absent on a sheet note), its leader status,
 *  the style the leader draws with and the one it has without an override. */
export interface DrawingNoteRow {
  id: string
  view?: string
  status: 'ok' | 'pending' | 'error'
  message?: string
  leader_style: LeaderStyle
  leader_style_default: LeaderStyle
}

/** A view under a sheet point: the view id and its annotation origin. */
export interface DrawingViewAt {
  view: string
  origin: [number, number]
}

/** The view a click or the span between two points is meant for, and whether
 *  it reaches it. */
export interface DrawingCutView {
  view: string
  touches: boolean
}

/** A fresh pick's answer: where it anchors, in which view, and the source build
 *  it resolves against (the host seeds its table from these). */
/** The three distinct `selectAnchors` answers: a match (possibly empty), no
 *  projection, or an unreadable predicate. */
export type DrawingAnchorSelection = Anchor[] | { error: string } | null

export interface DrawingAnchorResult {
  anchor: Anchor
  // The drawn element the anchor is on, when it is not the one asked about: a
  // cut edge answers for a line that runs on behind it.
  pick?: string
  view: string
  source: string
  generation: string
  shape?: DrawingAnchorShape
  // The anchor point in sheet millimetres, when the element projects to one.
  point?: [number, number]
  // A face-on circle or arc's, or a sphere outline's, radius in sheet millimetres; `point` is then its
  // centre, so the dimension tool can judge the cursor against its box.
  radius?: number
  // A whole line's, a straight outline's or cut edge's or a drawn centre line's
  // two ends in sheet millimetres. All but the centre line and a `trimmed` cut
  // edge are a one-anchor extent.
  span?: [[number, number], [number, number]]
  // The span is only what the border of a local cut or an end of the section left
  // of a cut edge: its direction is real and its length is not.
  trimmed?: boolean
  // The centre-mark anchor this pick names, when it is a face-on circle edge or
  // a side-on cylinder or cone face.
  centre_mark?: Anchor
  // The view's default measuring space; an oblique circle only arms radius or
  // diameter in a view that measures in 3D.
  space_default?: MeasureSpace
  // The view's annotation origin on the sheet, for view-local text points.
  origin?: [number, number]
  // Where a leader dropped on the pick draws its tip, in sheet millimetres;
  // only `leaderAt` answers it.
  tip?: [number, number]
}

/** What a note's leader dropped on an element stores: the element itself,
 *  never one of its points, and the tip it will draw. */
export interface DrawingLeaderResult extends DrawingAnchorResult {
  tip: [number, number]
}

/** The box around an annotation's words, in sheet millimetres: its size along
 *  and across the reading direction, turned by `angle` radians. */
export interface DrawingTextBox {
  centre: [number, number]
  size: [number, number]
  angle: number
}

/** A point of an annotation that can be dragged to another element: one side
 *  of a dimension under the slot it is stored in, or a note's leader tip. */
export interface DrawingGrabPoint {
  at: [number, number]
  slot: 'a' | 'b' | 'tip'
  // Only on the length of one line, which stores a single anchor: the end that
  // stays, for the other slot to take when this one is re-picked.
  keeps?: Anchor
}

/** What a drag can take hold of on one annotation. */
export interface DrawingGrabShapes {
  text: DrawingTextBox
  points: DrawingGrabPoint[]
}

/** The anchor a hovered pick would commit, so an anchor tool and the canvas
 *  preview exactly what a click would pick. */
export interface DrawingAnchorHover {
  pick: string
  result: DrawingAnchorResult
}

/** What to light for an answer: the element its anchor is on. Hover, click and
 *  the picks a tool holds all read it here, so they light the same one. */
export function anchorHoverOf(pick: string, result: DrawingAnchorResult): DrawingAnchorHover {
  return { pick: result.pick ?? pick, result }
}

/** Pointer modifiers and sheet scale a text move carries for snapping. */
export interface DrawingSnapOptions {
  alt: boolean
  mmPerPx: number
}

/** What snapped a proposed dimension text point's offset: the paper grid or
 *  the named aligned dimension. */
export type DrawingSnapKind =
  | 'grid'
  | { align: { other: string } }

/** A sheet-millimetre overlay segment. */
export type DrawingSnapSegment = [[number, number], [number, number]]

/** The engine's answer for one proposed dimension text point: the point to
 *  write and, per axis, its overlay guide. `kind` and `guide` belong to the
 *  offset axis; `centre_guide` is present exactly when the text snapped to
 *  the dimension's centre (a linear midpoint or an angle bisector). */
export interface DrawingSnapResult {
  at: [number, number]
  kind: DrawingSnapKind | null
  guide: DrawingSnapSegment | null
  centre_guide: DrawingSnapSegment | null
}

/** One cut line through a sheet point, as the document would store it. */
export interface DrawingSectionLineOption {
  line: SectionLine
  // Sheet millimetres from the parent's annotation origin, what the preview
  // draws at.
  coordinate: number
  segment: DrawingSnapSegment
  // The sheet point the line holds on to; absent on a free line.
  snapped?: [number, number]
}

/** The cut lines a sheet point offers in one view, and that view's picture
 *  box: its lower left and upper right corner on the sheet. */
export interface DrawingSectionLineAt {
  vertical: DrawingSectionLineOption
  horizontal: DrawingSectionLineOption
  picture: [[number, number], [number, number]]
}

/** A section's cut line while one of its ends is dragged. */
export interface DrawingSectionEndDrag {
  // The ends as the document would store them; absent when both sides are
  // complete.
  ends?: SectionEnds
  // The line as SVG in the paper's coordinates.
  svg: string
  // Its two ends on the sheet.
  grips: DrawingSnapSegment
  // The sheet point the dragged end holds on to; absent on a free one.
  snapped?: [number, number]
  // Why it cannot be stored as it is.
  problem?: string
}

/** Where a section stands on its sheet. */
export interface DrawingSectionPlace {
  // The centre of its picture as it is without ends, what the document places.
  at: [number, number]
  // The axis it shares with its parent, 0 for x, and its place there in line.
  shared_axis: 0 | 1
  in_line: number
}

/** Where a dragged section stands, and the edit that puts it there. */
export interface DrawingSectionMove {
  at: [number, number]
  mutation: DrawingMutation
}

/** The corners of a local cut border, in order. */
export type DrawingBorderPoints = [number, number][]

/** The border of a local cut while it is drawn or reshaped. */
export interface DrawingCutBorder {
  // The line as SVG in the paper's coordinates.
  svg: string
  // The border in sheet millimetres, what the next question takes back.
  sheet: DrawingBorderPoints
  // The points it is shaped by, in sheet millimetres.
  handles: [number, number][]
  // The border as the document stores it.
  boundary: DrawingBorderPoints
  // Why it cannot be stored as it is.
  problem?: string
}

/** What a drag of a border holds: one of its points, or the line after one. */
export type DrawingBorderGrab = { point: number } | { side: number }

/** A sheet point as a detail of the view there would store it. */
export interface DrawingDetailSpot {
  // Model units from the parent's projected model origin.
  center: [number, number]
  // Sheet millimetres per model unit in the parent: what a radius measured on
  // the sheet is divided by.
  mm_per_unit: number
  // The scale a new detail starts at.
  scale: Ratio
}

/** Whether a snap kind is an alignment with another dimension. */
export function isAlignSnap(kind: DrawingSnapKind | null): kind is { align: { other: string } } {
  return kind !== null && typeof kind === 'object'
}

/** The engine's placement answer: a kind, with the model unit direction
 *  exactly when it is linear. */
export interface DrawingInferredKind {
  kind: DimKind
  along?: [number, number, number]
}

/** What a picked element projects to, so a tool can tell a circle, an arc or
 *  a line; an ellipse or ellipse arc is a circle or arc seen obliquely. */
export type DrawingAnchorShape =
  | 'point'
  | 'line'
  | 'circle'
  | 'arc'
  | 'ellipse'
  | 'ellipse_arc'
  | 'outline'
  | 'axis'
  | 'section_edge'

/** The anchor search an MCP select or the dimension tool runs. */
export interface DrawingAnchorPredicate {
  source?: 'edge' | 'circle' | 'vertex' | 'outline'
  visible?: boolean
  orientation?: 'horizontal' | 'vertical'
  extreme?: Extreme
  longest?: boolean
  radius?: number
  instance?: string
}

export type { Anchor, AnchorRole }

export interface DrawingEngineGroup {
  key: string
  rev: string
  svg: string
}

/** The three-valued answer one anchor query received from a source build. */
export interface DrawingResolutionRow {
  query: string
  status: 'resolved' | 'ambiguous' | 'unresolved'
  minted?: string
  // The assembly instance path the query belongs to; absent for a part source.
  instance?: string
  // A host sentence for an unresolved row (a lost instance's label).
  message?: string
}

/** The opaque answer for one pick id; only the fields a pick kind carries are
 *  present. `null` means the id is not a current render's pick. */
export interface DrawingPickInfo {
  kind: string
  view?: string
  minted?: string
  face?: string
  extreme?: string | null
  feature?: string
  field?: string
  instance?: string
  // Where a drag starts: the sheet point a view's title or a label beside a
  // detail or section line is centred on, a point on a section's cut line, or
  // the middle of a detail's circle.
  at?: [number, number]
  // The radius of a detail's circle on its parent, in sheet millimetres.
  radius?: number
  // Which end of a section's cut line a label belongs to.
  end?: 'start' | 'end'
  // Whether a local cut has a visible break-line trace on its border.
  traced?: boolean
}

export interface DrawingSnapshot {
  version: number
  doc: DrawingDoc
}

export interface DrawingHandle {
  version(): number
  doc(): DrawingDoc
  snapshot(): DrawingSnapshot
  docJson(): string
  // The document as every save path writes it: the authored one plus what each
  // dimension and centre mark last measured. That part is derived, so it moves
  // neither `version` nor `hash`, and `doc()` never carries it.
  savedDoc(): DrawingDoc
  hash(): string
  history(): DrawingHistory
  execute(mutation: unknown): DrawingResult
  /** One apply inside the open preview gesture. It records no history entry
   *  and no journal entry; commit banks the gesture, cancel drops it. */
  preview(mutation: unknown): DrawingResult
  executeGroup(mutations: unknown[]): DrawingResult
  undo(): boolean
  redo(): boolean
  canUndo(): boolean
  canRedo(): boolean
  begin(kind: DrawingTransactionKind): DrawingBeginResult
  commit(id: string, label?: string): DrawingResult
  cancel(id: string): DrawingResult
  reseed(seed: number): void
  idCursor(): number
  projectionRequests(): DrawingProjectionRequest[]
  setProjection(key: string, generation: string, bytes: Uint8Array): DrawingResult
  setResolutions(sourceDocId: string, generation: string, rows: DrawingResolutionRow[]): DrawingResult
  forgetProjection(key: string): DrawingResult
  derive(): DrawingEngineStatus[]
  render(mode: 'interactive' | 'export'): DrawingEngineGroup[]
  exportSvg(sheet: string): string
  exportPdf(): Uint8Array
  // One sheet as DXF; `layers` keeps only the named layers.
  exportDxf(sheet: string, layers?: readonly string[]): Uint8Array
  // The notes of the last vector export: the annotations it printed
  // without a current measurement, and PDF WinAnsi substitutions.
  exportNotes(): string[]
  pickInfo(pick: string): DrawingPickInfo | null
  // Every base, projected and section view's line options in effect.
  viewLineOptions(): DrawingViewLineOptions[]
  // Every dimension's value, text and status, in document order.
  dimensions(): DrawingDimensionRow[]
  // Every centre mark's status, in document order.
  centreMarks(): DrawingCentreMarkRow[]
  // Every note's leader status, in document order.
  notes(): DrawingNoteRow[]
  // What a canvas click on a view element anchors to, or null when the pick
  // names no anchor.
  anchorAt(pick: string, sheetX: number, sheetY: number): DrawingAnchorResult | null
  // What a note's leader dropped on a view element anchors to, or null when the
  // pick is no element and the tip stays free.
  leaderAt(pick: string, sheetX: number, sheetY: number): DrawingLeaderResult | null
  // Snap a proposed dimension text point in sheet millimetres within a soft
  // tolerance; pending, errored or hidden dimensions return it free.
  snapDimensionText(
    id: string,
    sheetX: number,
    sheetY: number,
    tolMm: number,
  ): DrawingSnapResult
  // The kind (and a linear dimension's model direction) a text point names
  // for one or two anchors in a view; null while the view has no current
  // projection to judge it against.
  dimensionKindAt(
    view: string,
    a: Anchor,
    b: Anchor | undefined,
    sheetX: number,
    sheetY: number,
  ): DrawingInferredKind | null
  // The model point under a sheet point of a view, or null for a view a detail
  // cannot enlarge and for one that is not drawn yet.
  detailSpotAt(view: string, sheetX: number, sheetY: number): DrawingDetailSpot | null
  // The vertical and horizontal cut line through a sheet point of a view, or
  // null for a view that cannot be cut or is not drawn yet. Alt snaps nothing.
  sectionLineAt(
    view: string,
    sheetX: number,
    sheetY: number,
    options: DrawingSnapOptions,
  ): DrawingSectionLineAt | null
  // A cut line's picture as SVG in the paper's coordinates, without touching
  // the document. A null section is the one about to be added.
  sectionLinePreview(
    parent: string,
    section: string | null,
    orientation: LineOrientation,
    coordinate: number,
    from: Side,
  ): string
  // The two ends of a section's cut line on the sheet, the lower or left one
  // first, or null while its parent shows no line for it.
  sectionGrips(section: string): DrawingSnapSegment | null
  // The cut line with one end at a sheet point, without touching the document.
  // Null when there is no line to drag.
  sectionEndDrag(
    section: string,
    which: keyof SectionEnds,
    sheetX: number,
    sheetY: number,
    options: DrawingSnapOptions,
  ): DrawingSectionEndDrag | null
  // Where a section stands, or null for a view that is no section on the sheet.
  sectionPlace(section: string): DrawingSectionPlace | null
  // Where a section dragged to a sheet point stands: back in line with its
  // parent near that line, else free.
  sectionMove(section: string, sheetX: number, sheetY: number): DrawingSectionMove | null
  // The paths of the parts a section can leave whole, in source order, or null
  // while its parent is not drawn.
  sectionParts(section: string): string[] | null
  // The path of the part behind a pick in the section or in its parent, or null.
  sectionPartAt(section: string, pick: string): string | null
  // A border drawn in sheet millimetres, or the one a local cut has now. Null
  // for a view that takes no local cut or is not drawn.
  localCutBorder(view: string, boundary: DrawingBorderPoints): DrawingCutBorder | null
  localCutBorderOf(cut: string): DrawingCutBorder | null
  // What a press holds of a border in sheet millimetres, and the border after
  // the held part moved to a sheet point.
  localCutGrab(boundary: DrawingBorderPoints, sheetX: number, sheetY: number, mmPerPx: number): DrawingBorderGrab | null
  localCutDrag(
    view: string,
    boundary: DrawingBorderPoints,
    grab: DrawingBorderGrab,
    sheetX: number,
    sheetY: number,
    mmPerPx: number,
  ): DrawingCutBorder | null
  // Of the sheet's views that take a border, the one a point or the span
  // between two points covers most of, else the nearest; null when there is
  // none. A click is a span of no size.
  localCutView(sheet: string, from: [number, number], to: [number, number]): DrawingCutView | null
  // The view's uncut thickness along its normal in the drawing's unit, or null
  // while it is not known.
  localCutThickness(view: string): number | null
  // Model units per drawing unit for the card's Depth field, or null while the
  // view has no projection.
  localCutUnitScale(view: string): number | null
  // The topmost placed view on the sheet whose box contains the point, or null.
  viewAt(sheet: string, sheetX: number, sheetY: number): DrawingViewAt | null
  // The anchors a predicate matches in one view, ready for add_dimension.
  // Null when the view is not placed or has no current projection; an error
  // object when the predicate itself cannot be read.
  selectAnchors(view: string, predicate: DrawingAnchorPredicate): DrawingAnchorSelection
  // A view's annotation origin in sheet millimetres, or null when it is not placed.
  viewOrigin(view: string): [number, number] | null
  // What a drag can take hold of on a dimension, a note, a text, by the view's
  // id a view's title, or by its pick the label beside a detail's circle. Null
  // for anything else and for what is not drawn.
  grabShapes(id: string): DrawingGrabShapes | null
  // The rays an angle dimension measures now, as its `rays` field stores them.
  // Null for any other feature and for an angle that is not measured.
  angleRays(id: string): NonNullable<DimensionDef['rays']> | null
  subscribe(listener: () => void): () => void
  dispose(): void
}

let installed: DocWasm | null = null

/** Install the loaded document package. A host calls this once before opening
 *  a drawing; tests call it with the Node build. */
export function installDrawingWasm(module: DocWasm | null): void {
  installed = module
}

export function drawingWasmInstalled(): boolean {
  return installed !== null
}

/** The engine seed crosses as four little-endian bytes, matching Rust's
 *  `seed_from_bytes`. */
export function seedBytes(seed: number): Uint8Array {
  const value = seed >>> 0
  return Uint8Array.from([
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ])
}

/** Open a stored drawing from its YAML text. */
export function openDrawing(
  yamlText: string,
  options: DrawingOpenOptions = {},
): DrawingOpenResult | DrawingOpenFailure {
  const parsed = drawingYamlToJson(yamlText)
  if (!parsed.ok) {
    return { ok: false, code: 'refused', message: parsed.message }
  }
  return openJson(parsed.json, options)
}

/** A new drawing with one A3 landscape sheet at 1:1. */
export function newDrawing(options: DrawingOpenOptions = {}): DrawingOpenResult | DrawingOpenFailure {
  if (!installed) return noDocument()
  try {
    const engine = installed.DrawingEngine.new_default(seedBytes(options.seed ?? 0))
    return { ok: true, handle: wrap(engine, options.journal, options.onReset), skipped: [] }
  } catch (error) {
    return failureFromThrown(error)
  }
}

function openJson(json: string, options: DrawingOpenOptions): DrawingOpenResult | DrawingOpenFailure {
  if (!installed) return noDocument()
  const skip = options.skipUnreadable === true
  if (skip && !installed.DrawingEngine.open_skipping) return noDocument()
  try {
    const engine = skip
      ? installed.DrawingEngine.open_skipping!(json, seedBytes(options.seed ?? 0))
      : installed.DrawingEngine.open(json, seedBytes(options.seed ?? 0))
    let skipped: SkippedFeature[] = []
    try {
      const rawSkipped = engine.skipped_json?.()
      skipped = rawSkipped ? JSON.parse(rawSkipped) as SkippedFeature[] : []
    } catch (error) {
      engine.free()
      return failureFromThrown(error)
    }
    return { ok: true, handle: wrap(engine, options.journal, options.onReset), skipped }
  } catch (error) {
    return failureFromThrown(error)
  }
}

function noDocument(): DrawingOpenFailure {
  return {
    ok: false,
    code: 'no-document',
    message: 'the document package is not loaded',
  }
}

function wrap(
  engine: DrawingWasmEngine,
  journal?: DrawingJournalSink,
  onReset?: (reason: DrawingRewindReason) => void,
): DrawingHandle {
  let cached: DrawingSnapshot | null = null
  const listeners = new Set<() => void>()

  const version = () => engine.version()

  const doc = (): DrawingDoc => {
    const current = version()
    if (!cached || cached.version !== current) {
      // TODO: freeze the parsed snapshot if a consumer ever starts mutating it;
      // it is one shared object until the version moves.
      cached = { version: current, doc: JSON.parse(engine.doc_json()) as DrawingDoc }
    }
    return cached.doc
  }

  const snapshot = (): DrawingSnapshot => {
    doc()
    return cached as DrawingSnapshot
  }

  const notify = (before: number) => {
    if (engine.version() === before) return
    for (const listener of listeners) listener()
  }

  const record = (mutation: unknown, cursor: number) => {
    journal?.({ mutation, id_cursor: cursor })
  }

  const execute = (mutation: unknown): DrawingResult => {
    const before = version()
    // The consumer seeks to this position before replaying, so it is the
    // source position the apply starts from, never the one it ends at.
    const cursor = engine.id_cursor()
    const text = runEngine(() => engine.execute(JSON.stringify(mutation)))
    if (typeof text !== 'string') return text
    const result = parseResult(text)
    if (result.ok) record(mutation, cursor)
    notify(before)
    return result
  }

  const preview = (mutation: unknown): DrawingResult => {
    const before = version()
    const text = runEngine(() => engine.preview(JSON.stringify(mutation)))
    if (typeof text !== 'string') return text
    const result = parseResult(text)
    notify(before)
    return result
  }

  const executeGroup = (mutations: unknown[]): DrawingResult => {
    const before = version()
    const cursor = engine.id_cursor()
    const text = runEngine(() => engine.execute_group(JSON.stringify(mutations)))
    if (typeof text !== 'string') return text
    const result = parseResult(text)
    if (result.ok) record(mutations, cursor)
    notify(before)
    return result
  }

  const move = (undo: boolean): boolean => {
    const before = version()
    const moved = undo ? engine.undo() : engine.redo()
    // A history move can commit an open placement before finding no history
    // entry to move; the document still changed, so the page must be told and
    // its gesture state dropped either way.
    const changed = moved || version() !== before
    if (changed) {
      notify(before)
      onReset?.('history')
    }
    return changed
  }

  const finish = (call: () => string): DrawingResult => {
    const before = version()
    const text = runEngine(call)
    if (typeof text !== 'string') return text
    const result = parseResult(text)
    notify(before)
    return result
  }

  return {
    version,
    doc,
    snapshot,
    docJson: () => engine.doc_json(),
    savedDoc: () => JSON.parse(engine.saved_json()) as DrawingDoc,
    hash: () => engine.doc_hash(),
    history: () => JSON.parse(engine.history_json()) as DrawingHistory,
    execute,
    preview,
    executeGroup,
    undo: () => move(true),
    redo: () => move(false),
    canUndo: () => engine.can_undo(),
    canRedo: () => engine.can_redo(),
    begin: kind => {
      const before = version()
      try {
        const id = engine.begin(kind)
        // Opening an edit over an open preview commits the preview first, so
        // the version can move even though begin returns no result payload.
        notify(before)
        return { ok: true, id, created: [], touched: [] }
      } catch (error) {
        return failureFromThrown(error)
      }
    },
    commit: (id, label) => finish(() => engine.commit(id, label)),
    cancel: id => {
      const result = finish(() => engine.cancel(id))
      if (result.ok) onReset?.('cancel')
      return result
    },
    reseed: seed => engine.reseed(seed >>> 0),
    idCursor: () => engine.id_cursor(),
    projectionRequests: () => JSON.parse(engine.projection_requests()) as DrawingProjectionRequest[],
    setProjection: (key, generation, bytes) =>
      asResult(runEngine(() => engine.set_projection(key, generation, bytes))),
    setResolutions: (sourceDocId, generation, rows) =>
      asResult(runEngine(() => engine.set_resolutions(sourceDocId, generation, JSON.stringify(rows)))),
    forgetProjection: key => asResult(runEngine(() => engine.forget_projection(key))),
    derive: () => JSON.parse(engine.derive()) as DrawingEngineStatus[],
    render: mode => JSON.parse(engine.render(mode)) as DrawingEngineGroup[],
    exportSvg: sheet => {
      try {
        return engine.export_svg(sheet)
      } catch (error) {
        throw new Error(thrownText(error))
      }
    },
    exportPdf: () => {
      try {
        return engine.export_pdf()
      } catch (error) {
        throw new Error(thrownText(error))
      }
    },
    exportDxf: (sheet, layers) => {
      try {
        return engine.export_dxf(sheet, layers === undefined ? undefined : JSON.stringify(layers))
      } catch (error) {
        throw new Error(thrownText(error))
      }
    },
    exportNotes: () => {
      try {
        return JSON.parse(engine.export_notes()) as string[]
      } catch (error) {
        throw new Error(thrownText(error))
      }
    },
    pickInfo: pick => JSON.parse(engine.pick_info(pick)) as DrawingPickInfo | null,
    viewLineOptions: () => JSON.parse(engine.view_line_options()) as DrawingViewLineOptions[],
    dimensions: () => JSON.parse(engine.dimensions()) as DrawingDimensionRow[],
    centreMarks: () => JSON.parse(engine.centre_marks()) as DrawingCentreMarkRow[],
    notes: () => JSON.parse(engine.notes()) as DrawingNoteRow[],
    anchorAt: (pick, sheetX, sheetY) =>
      JSON.parse(engine.anchor_at(pick, sheetX, sheetY)) as DrawingAnchorResult | null,
    leaderAt: (pick, sheetX, sheetY) =>
      JSON.parse(engine.leader_at(pick, sheetX, sheetY)) as DrawingLeaderResult | null,
    snapDimensionText: (id, sheetX, sheetY, tolMm) =>
      JSON.parse(engine.snap_dimension_text(id, sheetX, sheetY, tolMm)) as DrawingSnapResult,
    dimensionKindAt: (view, a, b, sheetX, sheetY) =>
      JSON.parse(
        engine.dimension_kind_at(view, JSON.stringify(a), JSON.stringify(b ?? null), sheetX, sheetY),
      ) as DrawingInferredKind | null,
    detailSpotAt: (view, sheetX, sheetY) =>
      JSON.parse(engine.detail_spot_at(view, sheetX, sheetY)) as DrawingDetailSpot | null,
    sectionLineAt: (view, sheetX, sheetY, options) =>
      JSON.parse(
        engine.section_line_at(view, sheetX, sheetY, options.mmPerPx, options.alt),
      ) as DrawingSectionLineAt | null,
    sectionLinePreview: (parent, section, orientation, coordinate, from) =>
      engine.section_line_preview(parent, section ?? '', orientation, coordinate, from),
    sectionGrips: section => JSON.parse(engine.section_grips(section)) as DrawingSnapSegment | null,
    sectionEndDrag: (section, which, sheetX, sheetY, options) =>
      JSON.parse(
        engine.section_end_drag(section, which, sheetX, sheetY, options.mmPerPx, options.alt),
      ) as DrawingSectionEndDrag | null,
    sectionPlace: section => JSON.parse(engine.section_place(section)) as DrawingSectionPlace | null,
    sectionMove: (section, sheetX, sheetY) =>
      JSON.parse(engine.section_move(section, sheetX, sheetY)) as DrawingSectionMove | null,
    sectionParts: section => JSON.parse(engine.section_bodies(section)) as string[] | null,
    sectionPartAt: (section, pick) => engine.section_body_at(section, pick) || null,
    localCutBorder: (view, boundary) =>
      JSON.parse(engine.local_cut_border(view, JSON.stringify(boundary))) as DrawingCutBorder | null,
    localCutBorderOf: cut => JSON.parse(engine.local_cut_border_of(cut)) as DrawingCutBorder | null,
    localCutGrab: (boundary, sheetX, sheetY, mmPerPx) =>
      JSON.parse(
        engine.local_cut_grab(JSON.stringify(boundary), sheetX, sheetY, mmPerPx),
      ) as DrawingBorderGrab | null,
    localCutDrag: (view, boundary, grab, sheetX, sheetY, mmPerPx) =>
      JSON.parse(
        engine.local_cut_drag(view, JSON.stringify(boundary), JSON.stringify(grab), sheetX, sheetY, mmPerPx),
      ) as DrawingCutBorder | null,
    localCutView: (sheet, from, to) =>
      JSON.parse(engine.local_cut_view(sheet, from[0], from[1], to[0], to[1])) as DrawingCutView | null,
    localCutThickness: view => JSON.parse(engine.local_cut_thickness(view)) as number | null,
    localCutUnitScale: view => JSON.parse(engine.local_cut_unit_scale(view)) as number | null,
    viewAt: (sheet, sheetX, sheetY) =>
      JSON.parse(engine.view_at(sheet, sheetX, sheetY)) as DrawingViewAt | null,
    selectAnchors: (view, predicate) =>
      JSON.parse(engine.select_anchors(view, JSON.stringify(predicate))) as DrawingAnchorSelection,
    viewOrigin: view => JSON.parse(engine.view_origin(view)) as [number, number] | null,
    grabShapes: id => JSON.parse(engine.grab_shapes(id)) as DrawingGrabShapes | null,
    angleRays: id => JSON.parse(engine.angle_rays(id)) as NonNullable<DimensionDef['rays']> | null,
    subscribe: listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispose: () => {
      listeners.clear()
      engine.free()
    },
  }
}

/** Run one engine call, turning a thrown JS value into a refusal result. */
function runEngine(call: () => string): string | DrawingFailure {
  try {
    return call()
  } catch (error) {
    return failureFromThrown(error)
  }
}

function asResult(value: string | DrawingFailure): DrawingResult {
  return typeof value === 'string' ? parseResult(value) : value
}

function thrownText(error: unknown): string {
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  return String(error)
}

function parseResult(text: string): DrawingResult {
  try {
    const value = JSON.parse(text) as Partial<DrawingApplied> & Partial<DrawingFailure>
    if (value.ok === true) {
      return {
        ok: true,
        created: value.created ?? [],
        touched: value.touched ?? [],
      }
    }
    return {
      ok: false,
      code: (value.code as SessionErrorCode | undefined) ?? 'refused',
      message: value.message ?? 'the drawing change was refused',
    }
  } catch {
    return {
      ok: false,
      code: 'unknown-mutation',
      message: 'the drawing engine returned a malformed result',
    }
  }
}

function failureFromThrown(error: unknown): DrawingFailure {
  const raw = typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : String(error)
  try {
    const report = JSON.parse(raw) as {
      code?: string
      message?: string
      diagnostics?: DrawingDiagnostic[]
    }
    return {
      ok: false,
      code: (report.code as SessionErrorCode | undefined) ?? 'refused',
      message: report.message ?? raw,
      ...(report.diagnostics && report.diagnostics.length > 0
        ? { diagnostics: report.diagnostics }
        : {}),
    }
  } catch {
    return {
      ok: false,
      code: 'refused',
      message: raw.length > 0 ? raw : 'the drawing could not be opened',
    }
  }
}
