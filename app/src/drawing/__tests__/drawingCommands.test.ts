// @vitest-environment node
// The drawing command table's enabled reasons and document steps. A fake
// session records the one mutation each run issues, so the table stays a pure
// data surface the headless drive and a future MCP step can share.

import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { DrawingDoc } from '@/types/generated/drawing'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '../engine'
import { newDrawingSession, type DrawingSession } from '../session'
import { sheetFeatures } from '../viewModel'
import { okResult, errorResult, type Result } from '@/session/result'
import {
  DRAWING_COMMAND_SPECS,
  projectedFromForSheetSide,
  projectedPlacement,
  sheetSideOfOffset,
  type DrawingCommandContext,
} from '@/session/drawingCommandSpecs'

const DOC: DrawingDoc = {
  oversolved: 1,
  kind: 'drawing',
  features: [
    { id: 's1', kind: 'sheet', sheet: { size: 'A3', orientation: 'landscape', scale: [1, 1], title_block: { title: '', subtitle: '', number: '', revision: '', material: '', tolerances: '', surface_finish: '', drawn_by: '', checked_by: '', approved_by: '' } } },
    { id: 'v1', kind: 'base_view', base_view: { sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' }, orientation: { named: 'front' }, at: [100, 100] } },
    { id: 'v2', kind: 'projected_view', projected_view: { parent: '@v1', from: 'left', offset: 60 } },
  ],
}

function fakeSession(result: Result = okResult(['new-id'])): {
  session: DrawingSession
  execute: ReturnType<typeof vi.fn>
  openEdit: ReturnType<typeof vi.fn>
  commitEdit: ReturnType<typeof vi.fn>
  cancelEdit: ReturnType<typeof vi.fn>
} {
  const execute = vi.fn(() => result)
  const openEdit = vi.fn(() => ({ ...okResult(), id: 'edit' }))
  const commitEdit = vi.fn(() => okResult())
  const cancelEdit = vi.fn(() => okResult())
  const session = {
    handle: {},
    version: () => 0,
    doc: () => DOC,
    subscribe: () => () => {},
    execute,
    begin: () => ({ ...okResult(), id: 'txn' }),
    preview: () => okResult(),
    commit: () => okResult(),
    cancel: () => okResult(),
    undo: () => true,
    redo: () => true,
    canUndo: () => true,
    canRedo: () => true,
    history: () => ({ undo: [], redo: [] }),
    openEdit,
    commitEdit,
    cancelEdit,
    beginPreview: () => ({ ...okResult(), id: 'preview' }),
    commitPreview: () => okResult(),
    cancelPreview: () => okResult(),
    dispose: () => {},
  } as unknown as DrawingSession
  return { session, execute, openEdit, commitEdit, cancelEdit }
}

function context(overrides: Partial<DrawingCommandContext> = {}): DrawingCommandContext & { executed: ReturnType<typeof vi.fn> } {
  const { session, execute } = fakeSession()
  return {
    editor: 'drawing',
    session,
    doc: DOC,
    parts: [{ id: 'part-1', name: 'Bracket' }],
    selection: [],
    selectedFeature: null,
    sheetId: 's1',
    fromTaken: (parent, from) => DOC.features.some(feature =>
      feature.kind === 'projected_view' &&
      feature.projected_view.parent === `@${parent}` &&
      feature.projected_view.from === from),
    onExportSvg: vi.fn(),
    onFit: vi.fn(),
    cancelEdit: vi.fn(),
    deleteSelected: vi.fn(),
    onSheetAdded: vi.fn(),
    executed: execute,
    ...overrides,
  } as DrawingCommandContext & { executed: ReturnType<typeof vi.fn> }
}

function spec(id: string) {
  const found = DRAWING_COMMAND_SPECS.find(candidate => candidate.id === id)
  if (!found) throw new Error(`missing spec ${id}`)
  return found
}

describe('drawing command table', () => {
  it('refuses a base view with no part in the workspace', () => {
    expect(spec('add_base_view').enabled(context({ parts: [] })))
      .toBe('there is no part in this workspace')
  })

  it('enables add_projected_view with no selection: the parent is its param', () => {
    expect(spec('add_projected_view').enabled(context())).toBe(true)
    expect(spec('add_projected_view').enabled(context({ selection: ['v1', 'v2'] }))).toBe(true)
    expect(spec('add_projected_view').enabled(context({ session: null }))).toBe('no drawing is open')
  })

  it('enables start_projected_view whenever the active sheet has a view', () => {
    expect(spec('start_projected_view').enabled(context())).toBe(true)
    expect(spec('start_projected_view').enabled(context({ selection: ['v1', 'v2'] }))).toBe(true)
    const empty: DrawingDoc = { ...DOC, features: DOC.features.filter(feature => feature.kind === 'sheet') }
    expect(spec('start_projected_view').enabled(context({ doc: empty }))).toBe('add a base view first')
  })

  it('refuses a projected side the parent already uses', () => {
    const ctx = context()
    const result = spec('add_projected_view').run(ctx as never, { parent: 'v1', from: 'left', offset: 60 } as never)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.message).toBe('the left view already exists')
    expect(ctx.executed).not.toHaveBeenCalled()
  })

  it('turns a pointer below the parent into from: above in first angle', () => {
    expect(sheetSideOfOffset(0, -10)).toBe('below')
    expect(projectedFromForSheetSide('first_angle', 'below')).toBe('above')
    expect(projectedFromForSheetSide('third_angle', 'below')).toBe('below')
  })

  it('keeps a diagonal side through both projection angles', () => {
    for (const side of ['above_left', 'above_right', 'below_left', 'below_right'] as const) {
      expect(projectedFromForSheetSide('first_angle', side)).toBe(side)
      expect(projectedFromForSheetSide('third_angle', side)).toBe(side)
    }
    expect(projectedFromForSheetSide('first_angle', 'right')).toBe('left')
    expect(projectedFromForSheetSide('first_angle', 'above')).toBe('below')
  })

  it('snaps the pointer offset into eight equal sectors around the parent', () => {
    const at = (degrees: number): [number, number] => {
      const angle = (degrees * Math.PI) / 180
      return [Math.cos(angle) * 100, Math.sin(angle) * 100]
    }
    const centres = [0, 45, 90, 135, 180, 225, 270, 315]
    expect(centres.map(degrees => sheetSideOfOffset(...at(degrees)))).toEqual([
      'right',
      'above_right',
      'above',
      'above_left',
      'left',
      'below_left',
      'below',
      'below_right',
    ])
    const twenty = at(20)
    expect(sheetSideOfOffset(twenty[0], twenty[1])).toBe('right')
    const twentyFive = at(25)
    expect(sheetSideOfOffset(twentyFive[0], twentyFive[1])).toBe('above_right')
  })

  it('snaps an axis view onto its line from the parent, at least 20 mm away', () => {
    expect(projectedPlacement([100, 100], 'third_angle', [160, 110]))
      .toEqual({ from: 'right', place: { offset: 60 }, at: [160, 100] })
    expect(projectedPlacement([100, 100], 'first_angle', [100, 90]))
      .toEqual({ from: 'above', place: { offset: 20 }, at: [100, 80] })
  })

  it('drops an isometric exactly at the pointer, with no 45 degree or distance snap', () => {
    for (const angle of ['first_angle', 'third_angle'] as const) {
      expect(projectedPlacement([100, 100], angle, [160, 150]))
        .toEqual({ from: 'above_right', place: { shift: [60, 50] }, at: [160, 150] })
      expect(projectedPlacement([100, 100], angle, [99, 99]))
        .toEqual({ from: 'below_left', place: { shift: [-1, -1] }, at: [99, 99] })
    }
  })

  it('passes a diagonal side and its shift from the add_projected_view params to the mutation', () => {
    const params = { parent: 'v1', from: 'above_right', shift: [80, -10] }
    const parsed = spec('add_projected_view').params.parse(params)
    expect(parsed).toEqual({ ok: true, value: params })
    const ctx = context()
    expect(spec('add_projected_view').run(ctx as never, params as never).ok).toBe(true)
    expect(ctx.executed).toHaveBeenCalledWith({
      type: 'add_projected_view', parent: '@v1', from: 'above_right', shift: [80, -10],
    })
    expect(spec('add_projected_view').params.parse({ ...params, shift: [80] }))
      .toEqual({ ok: false, error: 'field "shift": expected a finite point' })
  })

  it('runs add_sheet in one edit transaction and hands the new sheet to the page', () => {
    const { session, execute, openEdit, commitEdit } = fakeSession()
    const onSheetAdded = vi.fn()
    const ctx = context({ session, onSheetAdded })
    execute.mockReturnValueOnce(okResult(['s2']))
    const result = spec('add_sheet').run(ctx as never, null as never)
    expect(result).toEqual({ ok: true, createdIds: ['s2'] })
    expect(openEdit).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledWith({
      type: 'add_sheet',
      size: 'A3',
      orientation: 'landscape',
      scale: [1, 1],
    })
    expect(commitEdit).toHaveBeenCalledWith('edit', 'add sheet')
    expect(onSheetAdded).toHaveBeenCalledWith('s2')
  })

  it('copies only the non-empty title block fields into the new sheet', () => {
    const { session, execute } = fakeSession()
    const doc: DrawingDoc = {
      ...DOC,
      features: DOC.features.map(feature =>
        feature.kind === 'sheet'
          ? {
            ...feature,
            sheet: {
              ...feature.sheet,
              title_block: {
                title: 'Bracket',
                subtitle: 'Left hand',
                number: 'DWG-2',
                revision: 'A',
                material: 'Steel',
                tolerances: 'ISO 2768-mK',
                surface_finish: '',
                drawn_by: 'AB, 2026-12-14',
                checked_by: 'CD',
                approved_by: 'EF',
              },
            },
          }
          : feature),
    }
    const ctx = context({ session, doc })
    execute.mockReturnValue(okResult(['s2']))
    const result = spec('add_sheet').run(ctx as never, null as never)
    expect(result.ok).toBe(true)
    expect(execute.mock.calls).toEqual([
      [{ type: 'add_sheet', size: 'A3', orientation: 'landscape', scale: [1, 1] }],
      [{ type: 'set_title_block_field', target: '@s2', field: 'title', value: 'Bracket' }],
      [{ type: 'set_title_block_field', target: '@s2', field: 'subtitle', value: 'Left hand' }],
      [{ type: 'set_title_block_field', target: '@s2', field: 'material', value: 'Steel' }],
      [{ type: 'set_title_block_field', target: '@s2', field: 'tolerances', value: 'ISO 2768-mK' }],
      [{ type: 'set_title_block_field', target: '@s2', field: 'number', value: 'DWG-2' }],
      [{ type: 'set_title_block_field', target: '@s2', field: 'drawn_by', value: 'AB, 2026-12-14' }],
      [{ type: 'set_title_block_field', target: '@s2', field: 'checked_by', value: 'CD' }],
      [{ type: 'set_title_block_field', target: '@s2', field: 'approved_by', value: 'EF' }],
      [{ type: 'set_title_block_field', target: '@s2', field: 'revision', value: 'A' }],
    ])
  })

  it('rolls the sheet add back when a title block field is refused', () => {
    const { session, execute, cancelEdit, commitEdit } = fakeSession()
    const doc: DrawingDoc = {
      ...DOC,
      features: DOC.features.map(feature =>
        feature.kind === 'sheet'
          ? { ...feature, sheet: { ...feature.sheet, title_block: { ...feature.sheet.title_block, title: 'Bracket' } } }
          : feature),
    }
    const ctx = context({ session, doc })
    execute
      .mockReturnValueOnce(okResult(['s2']))
      .mockReturnValueOnce(errorResult('refused', 'bad field'))
    const result = spec('add_sheet').run(ctx as never, null as never)
    expect(result.ok).toBe(false)
    expect(cancelEdit).toHaveBeenCalledWith('edit')
    expect(commitEdit).not.toHaveBeenCalled()
  })

  it('runs add_base_view as one execute with the sheet ref and source', () => {
    const ctx = context()
    const result = spec('add_base_view').run(ctx as never, {
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named: 'front' },
      at: [120, 80],
    } as never)
    expect(result.ok).toBe(true)
    expect(ctx.executed).toHaveBeenCalledWith({
      type: 'add_base_view',
      sheet: '@s1',
      source: { doc_id: 'part-1', kind: 'part' },
      label: 'Bracket',
      orientation: { named: 'front' },
      at: [120, 80],
    })
  })

  it('leaves a view of an unlisted document its default name', () => {
    const ctx = context()
    spec('add_base_view').run(ctx as never, {
      source: { doc_id: 'gone', kind: 'part' },
      orientation: { named: 'front' },
      at: [120, 80],
    } as never)
    expect(ctx.executed.mock.calls[0]![0]).not.toHaveProperty('label')
  })

  it('runs a free projected side and passes the viewer side through', () => {
    const ctx = context()
    const result = spec('add_projected_view').run(ctx as never, { parent: 'v1', from: 'right', offset: 75 } as never)
    expect(result.ok).toBe(true)
    expect(ctx.executed).toHaveBeenCalledWith({
      type: 'add_projected_view',
      parent: '@v1',
      from: 'right',
      offset: 75,
    })
  })

  it('passes a note with an anchored or a free tip through add_note', () => {
    const base = { attach: { view: '@v1' }, at: [0, -20], text: 'DEBURR' }
    for (const leader of [{ anchor: { ref: 'q1', role: 'whole' }, at: [1, 2] }, { at: [1, 2] }]) {
      const ctx = context()
      spec('add_note').run(ctx as never, { ...base, leader } as never)
      expect(ctx.executed).toHaveBeenCalledWith({ type: 'add_note', ...base, leader })
    }
  })

  it('passes a leader style through add_note and refuses an unknown one', () => {
    const raw = { attach: { view: '@v1' }, at: [0, -20], text: 'DEBURR', leader: { at: [1, 2] } }
    for (const leader_style of ['none', 'arrow', 'dot']) {
      const parsed = spec('add_note').params.parse({ ...raw, leader_style })
      if (!parsed.ok) throw new Error(parsed.error)
      const ctx = context()
      spec('add_note').run(ctx as never, parsed.value as never)
      expect(ctx.executed).toHaveBeenCalledWith({ type: 'add_note', ...raw, leader_style })
    }
    expect(spec('add_note').params.parse(raw)).toEqual({ ok: true, value: raw })
    for (const leader_style of ['circle', null, 1]) {
      expect(spec('add_note').params.parse({ ...raw, leader_style }))
        .toEqual({ ok: false, error: 'field "leader_style": expected "none", "arrow" or "dot"' })
    }
  })

  it('refuses a note without a leader and one with a malformed anchor', () => {
    const base = { attach: { sheet: 's1' }, at: [0, 0], text: 'DEBURR' }
    const refusal = { ok: false, error: 'field "leader": expected {anchor?, at}' }
    expect(spec('add_note').params.parse(base)).toEqual(refusal)
    expect(spec('add_note').params.parse({ ...base, leader: { anchor: {}, at: [1, 2] } })).toEqual(refusal)
  })

  it('runs a text attached to a view or a sheet', () => {
    const ctx = context()
    spec('add_text').run(ctx as never, { attach: { sheet: 's1' }, at: [5, 6], text: 'PLAIN' } as never)
    expect(ctx.executed).toHaveBeenCalledWith({
      type: 'add_text', attach: { sheet: '@s1' }, at: [5, 6], text: 'PLAIN',
    })
  })

  it('reports a refused step as a session failure', () => {
    const { session } = fakeSession(errorResult('refused', 'the view has no usable parent chain'))
    const ctx = context({ session })
    const result = spec('add_base_view').run(ctx as never, {
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named: 'front' },
      at: [0, 0],
    } as never)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.message).toBe('the view has no usable parent chain')
  })

  it('routes export and fit to the page and delete to the one delete path', () => {
    const ctx = context({ selection: ['v1'], selectedFeature: 'v1' })
    expect(spec('export_svg').run(ctx as never, 's1' as never).ok).toBe(true)
    expect(ctx.onExportSvg).toHaveBeenCalledWith('s1')
    spec('fit_sheet').run(ctx as never, null as never)
    expect(ctx.onFit).toHaveBeenCalled()
    spec('delete_selected').run(ctx as never, null as never)
    expect(ctx.deleteSelected).toHaveBeenCalled()
  })

  it('enables start_dimension with an empty or multi-view selection when the sheet has a view', () => {
    expect(spec('start_dimension').enabled(context({ selection: [] }))).toBe(true)
    expect(spec('start_dimension').enabled(context({ selection: ['v1', 'v2'] }))).toBe(true)
  })

  it('enables start_centre_mark whenever a drawing is open, with no selection', () => {
    const ctx = context({ selection: [], selectedFeature: null })
    expect(spec('start_centre_mark').enabled(ctx)).toBe(true)
    expect(spec('start_centre_mark').label).toBe('Centre mark')
    expect(spec('start_centre_mark').shortcut).toBe('c')
    expect(spec('start_centre_mark').enabled(context({ session: null }))).toBe('no drawing is open')
  })

  it('enables start_section_view whenever the active sheet has a view', () => {
    expect(spec('start_section_view').shortcut).toBe('s')
    expect(spec('start_section_view').enabled(context())).toBe(true)
    const empty: DrawingDoc = { ...DOC, features: DOC.features.filter(feature => feature.kind === 'sheet') }
    expect(spec('start_section_view').enabled(context({ doc: empty }))).toBe('add a base view first')
    expect(spec('start_section_view').enabled(context({ session: null }))).toBe('no drawing is open')
  })

  it('disables start_dimension when the active sheet has no view', () => {
    const sheet = DOC.features[0]
    if (sheet?.kind !== 'sheet') throw new Error('fixture sheet missing')
    const doc: DrawingDoc = {
      ...DOC,
      features: [
        ...DOC.features,
        { ...sheet, id: 's2', sheet: { ...sheet.sheet, size: 'A4' } },
      ],
    }
    expect(spec('start_dimension').enabled(context({ doc, sheetId: 's2' })))
      .toBe('add a view to dimension')
  })

  it('reports why undo and delete are unavailable', () => {
    expect(spec('delete_selected').enabled(context())).toBe('select a sheet, view, note or text first')
    const { session } = fakeSession()
    session.canUndo = () => false
    expect(spec('undo').enabled(context({ session }))).toBe('there is nothing to undo')
    expect(spec('add_sheet').enabled(context({ session: null }))).toBe('no drawing is open')
  })
})

const wasm = loadDocWasmNode()
const describeWasm = wasm ? describe : describe.skip

describeWasm('drawing add_sheet command with the real engine', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it('copies size, orientation, scale and every title block field in one undo entry', () => {
    const opened = newDrawingSession({ seed: 1 })
    if (!opened.ok) throw new Error(opened.message)
    const session = opened.session
    session.execute({ type: 'set_sheet_field', target: '@s1', field: 'size', value: 'A4' })
    session.execute({ type: 'set_sheet_field', target: '@s1', field: 'orientation', value: 'portrait' })
    session.execute({ type: 'set_sheet_field', target: '@s1', field: 'scale', value: [1, 2] })
    const block = {
      title: 'Bracket',
      subtitle: 'Left hand',
      number: 'DWG-2',
      revision: 'B',
      material: 'Steel',
      tolerances: 'ISO 2768-mK',
      surface_finish: 'Ra 3.2',
      drawn_by: 'AB',
      checked_by: 'CD',
      approved_by: 'EF',
    }
    for (const [field, value] of Object.entries(block)) {
      session.execute({ type: 'set_title_block_field', target: '@s1', field, value })
    }
    const activeSheet = sheetFeatures(session.doc())[0]
    const undoBefore = session.history().undo.length

    const onSheetAdded = vi.fn()
    const ctx = context({
      session,
      doc: session.doc(),
      sheetId: 's1',
      onSheetAdded,
    })
    const result = spec('add_sheet').run(ctx as never, null as never)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const newId = result.createdIds[0]
    expect(newId).toBeDefined()
    expect(newId).not.toBe('s1')
    expect(onSheetAdded).toHaveBeenCalledWith(newId)

    const sheets = sheetFeatures(session.doc())
    expect(sheets).toHaveLength(2)
    const added = sheets.find(sheet => sheet.id === newId)
    expect(added).toBeDefined()
    expect(added?.sheet.size).toBe('A4')
    expect(added?.sheet.orientation).toBe('portrait')
    expect(added?.sheet.scale).toEqual([1, 2])
    expect(added?.sheet.title_block).toEqual(activeSheet?.sheet.title_block)

    const history = session.history()
    expect(history.undo).toHaveLength(undoBefore + 1)
    expect(history.undo.at(-1)).toBe('add sheet')
    expect(session.undo()).toBe(true)
    expect(sheetFeatures(session.doc())).toHaveLength(1)
    expect(sheetFeatures(session.doc())[0]?.id).toBe('s1')
    session.dispose()
  })

  it('carries a new drawing\'s title block defaults over, and not one that was cleared', () => {
    const opened = newDrawingSession({ seed: 1 })
    if (!opened.ok) throw new Error(opened.message)
    const session = opened.session
    const addedBlock = () => {
      const ctx = context({ session, doc: session.doc(), sheetId: 's1' })
      const result = spec('add_sheet').run(ctx as never, null as never)
      if (!result.ok) throw new Error(result.message)
      return sheetFeatures(session.doc()).find(sheet => sheet.id === result.createdIds[0])?.sheet.title_block
    }
    expect(addedBlock()).toMatchObject({ tolerances: 'ISO 2768-mK', surface_finish: 'Ra 3.2' })

    session.execute({ type: 'set_title_block_field', target: '@s1', field: 'tolerances', value: null })
    expect(addedBlock()).toMatchObject({ tolerances: '', surface_finish: 'Ra 3.2' })
    session.dispose()
  })
})
