// The drawing editor's command table. Commands are TS; their document step is
// one `execute` through the Rust session (R8). A placement gesture may open a
// preview transaction around its one execute, but a command run always uses
// execute, never preview.
//
// The `enabled` verdicts read only the live context: whether a drawing session
// and a part exist, whether the active sheet has a view, whether a view is
// selected, and which sides a parent already uses. Dialog-driven parameters
// (a part pick, a note text) are page front ends over the same specs.

import { TITLE_BLOCK_FIELDS } from '@/drawing/titleBlockFields'
import type { Anchor, DrawingDoc, LeaderStyle, NoteLeader, ProjectedSide, ProjectionAngle, SourceRef } from '@/types/generated/drawing'
import { errorResult, okResult, type Result } from '@/session/result'
import type { DrawingSession } from '@/drawing/session'
import type { DrawingSelection } from '@/drawing/selection'
import { axisSideDirection, resolveActiveSheet, sheetOfView, viewFeatures } from '@/drawing/viewModel'
import type { CommandName } from '@/utils/core/commandNames'
import { shortcutFor } from '@/utils/core/keybindings'
import {
  noParams,
  valueParam,
  Field,
  type CommandCategory,
  type CommandContext,
  type CommandResult,
  type ErasedCommandSpec,
  type ParamsSpec,
  type ParseOutcome,
} from '@/utils/core/commandSpec'

// Command payloads are the one JSON boundary here; one alias keeps the loose
// read in one place instead of one record per parser.
type Dict = Record<string, unknown>

export interface DrawingPartChoice {
  id: string
  name: string
}

export interface DrawingCommandContext extends CommandContext {
  editor: 'drawing'
  session: DrawingSession | null
  doc: DrawingDoc | null
  // Every live part entry in the open workspace, the add_base_view source pool.
  parts: readonly DrawingPartChoice[]
  // Every selected feature id; a sheet is only selected from the tree.
  selection: DrawingSelection
  // The single selected feature the one-feature commands read, null whenever
  // the selection is not exactly one feature.
  selectedFeature: string | null
  // The sheet a fresh view or note lands on.
  sheetId: string | null
  // Whether `parent` already has a projected view whose viewer stands on
  // `from`. Rust refuses a second one; the command says so before asking.
  fromTaken: (parent: string, from: ProjectedSide) => boolean
  onExportSvg: (sheet: string) => void
  onFit: () => void
  // The key-driven placement gestures. They are commands with no params
  // because the keys have no payload; the page owns the ghost and the note
  // card they open.
  startProjectedView: () => void
  startSectionView: () => void
  startDetailView: () => void
  startLocalCut: () => void
  startNote: () => void
  startText: () => void
  // The dimension tool: two anchor picks (or one on a circle), then the text
  // placement gesture.
  startDimension: () => void
  // The centre-mark tool: one click per authored mark, staying armed.
  startCentreMark: () => void
  // The card close or placement cancel Escape runs.
  cancelEdit: () => void
  // The page's one delete path, shared with the Delete key and the row menu.
  deleteSelected: () => void
  // The page activates, selects and opens the edit card for a new sheet.
  onSheetAdded: (sheetId: string) => void
}

export type DrawingCommandSpec = ErasedCommandSpec<DrawingCommandContext>

const SIDES: ReadonlySet<string> = new Set([
  'left',
  'right',
  'above',
  'below',
  'above_left',
  'above_right',
  'below_left',
  'below_right',
])

function sideOf(raw: unknown): ProjectedSide | null {
  return typeof raw === 'string' && SIDES.has(raw) ? raw as ProjectedSide : null
}

function finitePoint(raw: unknown): [number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null
  return raw.every(value => typeof value === 'number' && Number.isFinite(value))
    ? [raw[0] as number, raw[1] as number]
    : null
}

function ratioOf(raw: unknown): [number, number] | null {
  if (raw === undefined || raw === null) return null
  if (!Array.isArray(raw) || raw.length !== 2) return null
  const [num, den] = raw
  return typeof num === 'number' && typeof den === 'number' && Number.isInteger(num) && Number.isInteger(den) && num >= 1 && den >= 1
    ? [num, den]
    : null
}

function anchorOf(raw: unknown): Anchor | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const record = raw as Dict
  if (typeof record.ref !== 'string' || record.ref === '') return null
  if (record.role === undefined) return null
  if (record.instance !== undefined && (typeof record.instance !== 'string' || record.instance === '')) return null
  return {
    ref: record.ref,
    role: record.role as Anchor['role'],
    ...(record.instance !== undefined ? { instance: record.instance as string } : {}),
  }
}

function noteLeaderOf(raw: unknown): NoteLeader | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const record = raw as Dict
  const at = finitePoint(record.at)
  if (at === null) return null
  // No anchor is a free tip; a malformed one is refused, never dropped.
  if (record.anchor === undefined) return { at }
  const anchor = anchorOf(record.anchor)
  return anchor === null ? null : { anchor, at }
}

function sourceOf(raw: unknown): SourceRef | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const record = raw as Dict
  if (typeof record.doc_id !== 'string' || record.doc_id === '') return null
  const kind = record.kind ?? 'part'
  return kind === 'part' || kind === 'assembly'
    ? { doc_id: record.doc_id, kind }
    : null
}

export interface AddBaseViewParams {
  source: SourceRef
  orientation: unknown
  at: [number, number]
  scale?: [number, number]
}

const addBaseParams: ParamsSpec<AddBaseViewParams> = {
  fields: [
    { name: 'source', type: 'object' },
    { name: 'orientation', type: 'object' },
    { name: 'at', type: '[number, number]' },
    { name: 'scale', type: '[number, number]?' },
  ],
  parse(raw: unknown): ParseOutcome<AddBaseViewParams> {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { ok: false, error: 'expected an object payload' }
    }
    const record = raw as Dict
    const source = sourceOf(record.source)
    if (source === null) return { ok: false, error: 'field "source": expected a document reference' }
    if (typeof record.orientation !== 'object' || record.orientation === null) {
      return { ok: false, error: 'field "orientation": expected a view direction' }
    }
    const at = finitePoint(record.at)
    if (at === null) return { ok: false, error: 'field "at": expected a finite point' }
    const scale = ratioOf(record.scale)
    if (record.scale !== undefined && scale === null) {
      return { ok: false, error: 'field "scale": expected an integer ratio' }
    }
    return { ok: true, value: { source, orientation: record.orientation, at, ...(scale ? { scale } : {}) } }
  },
}

// An axis side takes `offset` and a diagonal `shift`; the reducer owns that
// rule, so the command only checks the shapes.
export interface AddProjectedViewParams {
  parent: string
  from: ProjectedSide
  offset?: number
  shift?: [number, number]
}

const projectedParams: ParamsSpec<AddProjectedViewParams> = {
  fields: [
    { name: 'parent', type: 'string' },
    { name: 'from', type: 'left | right | above | below | above_left | above_right | below_left | below_right' },
    { name: 'offset', type: 'number?' },
    { name: 'shift', type: '[number, number]?' },
  ],
  parse(raw: unknown): ParseOutcome<AddProjectedViewParams> {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { ok: false, error: 'expected an object payload' }
    }
    const record = raw as Dict
    if (typeof record.parent !== 'string' || record.parent === '') {
      return { ok: false, error: 'field "parent": expected a view id' }
    }
    const from = sideOf(record.from)
    if (from === null) return { ok: false, error: 'field "from": expected a view side' }
    const offset = record.offset
    if (offset !== undefined && (typeof offset !== 'number' || !Number.isFinite(offset) || offset <= 0)) {
      return { ok: false, error: 'field "offset": expected a positive number' }
    }
    const shift = record.shift === undefined ? undefined : finitePoint(record.shift)
    if (shift === null) return { ok: false, error: 'field "shift": expected a finite point' }
    return {
      ok: true,
      value: {
        parent: record.parent,
        from,
        ...(offset !== undefined ? { offset } : {}),
        ...(shift !== undefined ? { shift } : {}),
      },
    }
  },
}

export interface AddTextParams {
  attach: { sheet: string } | { view: string }
  at: [number, number]
  text: string
}

export interface AddNoteParams extends AddTextParams {
  leader: NoteLeader
  // Absent, the engine picks the symbol from where the tip points.
  leader_style?: LeaderStyle
}

function isLeaderStyle(raw: unknown): raw is LeaderStyle {
  return raw === 'none' || raw === 'arrow' || raw === 'dot'
}

function parseTextItem(raw: unknown): ParseOutcome<AddTextParams> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'expected an object payload' }
  }
  const record = raw as Dict
  const attach = record.attach
  if (typeof attach !== 'object' || attach === null || Array.isArray(attach)) {
    return { ok: false, error: 'field "attach": expected a sheet or view reference' }
  }
  const target = attach as Dict
  const ref = typeof target.sheet === 'string'
    ? { sheet: target.sheet }
    : typeof target.view === 'string'
      ? { view: target.view }
      : null
  if (ref === null) return { ok: false, error: 'field "attach": expected {"sheet"} or {"view"}' }
  const at = finitePoint(record.at)
  if (at === null) return { ok: false, error: 'field "at": expected a finite point' }
  if (typeof record.text !== 'string' || record.text.trim() === '') {
    return { ok: false, error: 'field "text": expected a non-empty string' }
  }
  return { ok: true, value: { attach: ref, at, text: record.text } }
}

const textParams: ParamsSpec<AddTextParams> = {
  fields: [
    { name: 'attach', type: 'object' },
    { name: 'at', type: '[number, number]' },
    { name: 'text', type: 'string' },
  ],
  parse: parseTextItem,
}

const noteParams: ParamsSpec<AddNoteParams> = {
  fields: [
    ...textParams.fields,
    { name: 'leader', type: '{anchor?, at}' },
    { name: 'leader_style', type: '"none" | "arrow" | "dot"?' },
  ],
  parse(raw: unknown): ParseOutcome<AddNoteParams> {
    const item = parseTextItem(raw)
    if (!item.ok) return item
    const { leader: rawLeader, leader_style } = raw as Dict
    const leader = noteLeaderOf(rawLeader)
    if (leader === null) return { ok: false, error: 'field "leader": expected {anchor?, at}' }
    if (leader_style === undefined) return { ok: true, value: { ...item.value, leader } }
    if (!isLeaderStyle(leader_style)) {
      return { ok: false, error: 'field "leader_style": expected "none", "arrow" or "dot"' }
    }
    return { ok: true, value: { ...item.value, leader, leader_style } }
  },
}

function attachRef(attach: AddTextParams['attach']): AddTextParams['attach'] {
  return 'sheet' in attach
    ? { sheet: documentRef(attach.sheet) }
    : { view: documentRef(attach.view) }
}

// Both text tools and both text mutations need a sheet to put the words on.
function needsSheet(ctx: DrawingCommandContext): true | string {
  if (!ctx.session) return 'no drawing is open'
  return ctx.sheetId === null ? 'the drawing has no sheet' : true
}

interface SpecOptions<P> {
  id: CommandName
  label: string
  category: CommandCategory
  params: ParamsSpec<P>
  enabled?: (ctx: DrawingCommandContext) => true | string
  undoable?: boolean
  run: (ctx: DrawingCommandContext, params: P) => CommandResult
}

function spec<P>(options: SpecOptions<P>): DrawingCommandSpec {
  return {
    id: options.id,
    label: options.label,
    category: options.category,
    shortcut: shortcutFor('drawing', options.id),
    params: options.params as ParamsSpec<unknown>,
    enabled: options.enabled ?? (() => true),
    undoable: options.undoable ?? true,
    run: (ctx, params) => options.run(ctx, params as P),
  }
}

/** The minimum centre distance a new axis view keeps from its parent. */
export const MIN_PROJECTED_OFFSET = 20

/**
 * The document side of a projected view: the sheet side the pointer is on,
 * converted to where the viewer stands through the projection angle. Third
 * angle puts an axis view on the viewer's side, first angle on the opposite;
 * a diagonal is a pictorial quadrant and passes through unchanged.
 */
export function projectedFromForSheetSide(angle: ProjectionAngle, side: ProjectedSide): ProjectedSide {
  if (angle === 'third_angle') return side
  switch (side) {
    case 'left': return 'right'
    case 'right': return 'left'
    case 'above': return 'below'
    case 'below': return 'above'
    default: return side
  }
}

/** The sheet side a pointer offset (sheet millimetres, x right and y up)
 *  names, as eight equal 45-degree sectors centred on the axes and diagonals. */
export function sheetSideOfOffset(dx: number, dy: number): ProjectedSide {
  const sector = Math.round(Math.atan2(dy, dx) / (Math.PI / 4))
  switch (((sector % 8) + 8) % 8) {
    case 0: return 'right'
    case 1: return 'above_right'
    case 2: return 'above'
    case 3: return 'above_left'
    case 4: return 'left'
    case 5: return 'below_left'
    case 6: return 'below'
    default: return 'below_right'
  }
}

export interface ProjectedPlacement {
  from: ProjectedSide
  // What the document stores: an axis view's offset or an isometric's shift.
  place: { offset: number } | { shift: [number, number] }
  // The view centre on the sheet, in millimetres.
  at: [number, number]
}

/**
 * The projected view a pointer position places around a parent centre. The
 * pointer's sector picks the side; an axis view then snaps onto its line from
 * the parent, while an isometric lands exactly at the pointer. The ghost and
 * the click call this one helper, so the preview and the committed slot cannot
 * disagree.
 */
export function projectedPlacement(
  parentAt: [number, number],
  angle: ProjectionAngle,
  pointer: [number, number],
): ProjectedPlacement {
  const dx = pointer[0] - parentAt[0]
  const dy = pointer[1] - parentAt[1]
  const side = sheetSideOfOffset(dx, dy)
  const from = projectedFromForSheetSide(angle, side)
  const direction = axisSideDirection(side)
  if (direction === null) return { from, place: { shift: [dx, dy] }, at: pointer }
  const [ux, uy] = direction
  const along = dx * ux + dy * uy
  const offset = Math.max(MIN_PROJECTED_OFFSET, along)
  return {
    from,
    place: { offset },
    at: [parentAt[0] + ux * offset, parentAt[1] + uy * offset],
  }
}

function sessionOf(ctx: DrawingCommandContext): DrawingSession | null {
  return ctx.session
}

/** Whether the active sheet has a base, projected, section or detail view. */
export function hasViewOnSheet(doc: DrawingDoc | null, sheetId: string | null): boolean {
  if (doc === null || sheetId === null) return false
  return viewFeatures(doc).some(view => sheetOfView(doc, view.id) === sheetId)
}

function activeSheetHasView(ctx: DrawingCommandContext): boolean {
  return hasViewOnSheet(ctx.doc, ctx.sheetId)
}

/** A document reference spelling, whichever way the caller supplied it. */
function documentRef(id: string): string {
  return `@${id.replace(/^@/, '')}`
}

function runMutation(ctx: DrawingCommandContext, mutation: unknown): Result {
  const session = sessionOf(ctx)
  if (!session) return errorResult('no-document', 'no drawing is open')
  return session.execute(mutation)
}

const FIXED_SPECS: DrawingCommandSpec[] = [
  spec({
    id: 'undo',
    label: 'Undo',
    category: 'edit',
    params: noParams(),
    enabled: ctx => !ctx.session ? 'no drawing is open' : ctx.session.canUndo() ? true : 'there is nothing to undo',
    undoable: false,
    run: ctx => {
      const session = sessionOf(ctx)
      if (!session) return errorResult('no-document', 'no drawing is open')
      if (!session.undo()) return errorResult('refused', 'there is nothing to undo')
      return okResult()
    },
  }),
  spec({
    id: 'redo',
    label: 'Redo',
    category: 'edit',
    params: noParams(),
    enabled: ctx => !ctx.session ? 'no drawing is open' : ctx.session.canRedo() ? true : 'there is nothing to redo',
    undoable: false,
    run: ctx => {
      const session = sessionOf(ctx)
      if (!session) return errorResult('no-document', 'no drawing is open')
      if (!session.redo()) return errorResult('refused', 'there is nothing to redo')
      return okResult()
    },
  }),
  spec({
    id: 'delete_selected',
    label: 'Delete',
    category: 'edit',
    params: noParams(),
    enabled: ctx => ctx.selection.length === 0 ? 'select a sheet, view, note or text first' : true,
    undoable: true,
    run: ctx => {
      if (ctx.selection.length === 0) return errorResult('refused', 'select a sheet, view, note or text first')
      ctx.deleteSelected()
      return okResult()
    },
  }),
  spec({
    id: 'cancel_edit',
    label: 'Cancel',
    category: 'edit',
    params: noParams(),
    undoable: false,
    run: ctx => {
      ctx.cancelEdit()
      return okResult()
    },
  }),
  spec({
    id: 'add_sheet',
    label: 'Add Sheet',
    category: 'drawing',
    params: noParams(),
    enabled: ctx => ctx.session === null ? 'no drawing is open' : true,
    run: ctx => {
      const session = sessionOf(ctx)
      if (!session) return errorResult('no-document', 'no drawing is open')
      const active = ctx.doc === null ? undefined : resolveActiveSheet(ctx.doc, ctx.sheetId)
      if (!active) return errorResult('refused', 'the drawing has no sheet')
      // A new sheet copies its title block through one suppressed edit so the
      // add and its title block fields are a single undo entry.
      const started = session.openEdit()
      if (!started.ok) return started
      if (started.id === undefined) return errorResult('refused', 'the new sheet could not be opened')
      const addSheet = session.execute({
        type: 'add_sheet',
        size: active.sheet.size,
        orientation: active.sheet.orientation,
        scale: active.sheet.scale,
      })
      if (!addSheet.ok) {
        session.cancelEdit(started.id)
        return addSheet
      }
      const sheetId = addSheet.createdIds[0]
      if (sheetId === undefined) {
        session.cancelEdit(started.id)
        return errorResult('refused', 'the new sheet was not created')
      }
      for (const { field } of TITLE_BLOCK_FIELDS) {
        const value = active.sheet.title_block[field]
        if (value === '') continue
        const setField = session.execute({
          type: 'set_title_block_field',
          target: `@${sheetId}`,
          field,
          value,
        })
        if (!setField.ok) {
          session.cancelEdit(started.id)
          return setField
        }
      }
      const committed = session.commitEdit(started.id, 'add sheet')
      if (!committed.ok) return committed
      ctx.onSheetAdded(sheetId)
      return okResult([sheetId])
    },
  }),
  spec({
    id: 'add_base_view',
    label: 'Add base view',
    category: 'drawing',
    params: addBaseParams,
    enabled: ctx => {
      if (!ctx.session) return 'no drawing is open'
      if (ctx.sheetId === null) return 'the drawing has no sheet'
      if (ctx.parts.length === 0) return 'there is no part in this workspace'
      return true
    },
    run: (ctx, params) => {
      if (ctx.sheetId === null) return errorResult('refused', 'the drawing has no sheet')
      // The view is named after its document; the reducer adds the number.
      const label = ctx.parts.find(part => part.id === params.source.doc_id)?.name
      return runMutation(ctx, {
        type: 'add_base_view',
        sheet: `@${ctx.sheetId}`,
        source: params.source,
        ...(label !== undefined ? { label } : {}),
        orientation: params.orientation,
        at: params.at,
        ...(params.scale ? { scale: params.scale } : {}),
      })
    },
  }),
  spec({
    id: 'start_projected_view',
    label: 'Projected view',
    category: 'drawing',
    params: noParams(),
    // Any view on the sheet will do: the tool asks for a pick and projects
    // from the picked view's base view, so the selection does not gate it.
    enabled: ctx => {
      if (!ctx.session) return 'no drawing is open'
      if (!activeSheetHasView(ctx)) return 'add a base view first'
      return true
    },
    undoable: false,
    run: ctx => {
      ctx.startProjectedView()
      return okResult()
    },
  }),
  spec({
    id: 'start_section_view',
    label: 'Section view',
    category: 'drawing',
    params: noParams(),
    enabled: ctx => {
      if (!ctx.session) return 'no drawing is open'
      if (!activeSheetHasView(ctx)) return 'add a base view first'
      return true
    },
    undoable: false,
    run: ctx => {
      ctx.startSectionView()
      return okResult()
    },
  }),
  spec({
    id: 'start_detail_view',
    label: 'Detail view',
    category: 'drawing',
    params: noParams(),
    enabled: ctx => {
      if (!ctx.session) return 'no drawing is open'
      if (!activeSheetHasView(ctx)) return 'add a base view first'
      return true
    },
    undoable: false,
    run: ctx => {
      ctx.startDetailView()
      return okResult()
    },
  }),
  spec({
    id: 'start_local_cut',
    label: 'Local cut',
    category: 'drawing',
    params: noParams(),
    enabled: ctx => {
      if (!ctx.session) return 'no drawing is open'
      if (!activeSheetHasView(ctx)) return 'add a base view first'
      return true
    },
    undoable: false,
    run: ctx => {
      ctx.startLocalCut()
      return okResult()
    },
  }),
  spec({
    id: 'start_note',
    label: 'Note',
    category: 'drawing',
    params: noParams(),
    enabled: needsSheet,
    undoable: false,
    run: ctx => {
      ctx.startNote()
      return okResult()
    },
  }),
  spec({
    id: 'start_text',
    label: 'Text',
    category: 'drawing',
    params: noParams(),
    enabled: needsSheet,
    undoable: false,
    run: ctx => {
      ctx.startText()
      return okResult()
    },
  }),
  spec({
    id: 'start_dimension',
    label: 'Dimension',
    category: 'drawing',
    params: noParams(),
    enabled: ctx => {
      if (!ctx.session) return 'no drawing is open'
      if (!activeSheetHasView(ctx)) return 'add a view to dimension'
      return true
    },
    undoable: false,
    run: ctx => {
      ctx.startDimension()
      return okResult()
    },
  }),
  spec({
    id: 'start_centre_mark',
    label: 'Centre mark',
    category: 'drawing',
    params: noParams(),
    enabled: ctx => ctx.session === null ? 'no drawing is open' : true,
    undoable: false,
    run: ctx => {
      ctx.startCentreMark()
      return okResult()
    },
  }),
  spec({
    id: 'add_projected_view',
    label: 'Add projected view',
    category: 'drawing',
    params: projectedParams,
    // The parent is a param, not the selection; the reducer refuses a parent
    // that is not a base view, so the editor and the MCP read one message.
    enabled: ctx => ctx.session === null ? 'no drawing is open' : true,
    run: (ctx, params) => {
      if (ctx.fromTaken(params.parent, params.from)) {
        return errorResult('refused', `the ${params.from} view already exists`)
      }
      return runMutation(ctx, {
        type: 'add_projected_view',
        parent: `@${params.parent}`,
        from: params.from,
        ...(params.offset !== undefined ? { offset: params.offset } : {}),
        ...(params.shift !== undefined ? { shift: params.shift } : {}),
      })
    },
  }),
  spec({
    id: 'add_note',
    label: 'Add note',
    category: 'drawing',
    params: noteParams,
    enabled: needsSheet,
    run: (ctx, params) => runMutation(ctx, {
      type: 'add_note',
      attach: attachRef(params.attach),
      at: params.at,
      text: params.text,
      leader: params.leader,
      ...(params.leader_style !== undefined ? { leader_style: params.leader_style } : {}),
    }),
  }),
  spec({
    id: 'add_text',
    label: 'Add text',
    category: 'drawing',
    params: textParams,
    enabled: needsSheet,
    run: (ctx, params) => runMutation(ctx, {
      type: 'add_text',
      attach: attachRef(params.attach),
      at: params.at,
      text: params.text,
    }),
  }),
  spec({
    id: 'export_svg',
    label: 'Export drawing',
    category: 'drawing',
    params: valueParam(Field.string()),
    enabled: ctx => ctx.session === null ? 'no drawing is open' : true,
    undoable: false,
    run: (ctx, sheet) => {
      ctx.onExportSvg(sheet)
      return okResult()
    },
  }),
  spec({
    id: 'fit_sheet',
    label: 'Fit sheet',
    category: 'view',
    params: noParams(),
    undoable: false,
    run: ctx => {
      ctx.onFit()
      return okResult()
    },
  }),
]

export const DRAWING_COMMAND_SPECS: DrawingCommandSpec[] = FIXED_SPECS

export const DRAWING_COMMAND_NAMES: readonly CommandName[] = DRAWING_COMMAND_SPECS.map(spec => spec.id)
