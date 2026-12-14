// @vitest-environment node
// The drawing command table's enabled reasons and document steps. A fake
// session records the one mutation each run issues, so the table stays a pure
// data surface the headless drive and a future MCP step can share.

import { describe, expect, it, vi } from 'vitest'
import type { DrawingDoc } from '@/types/generated/drawing'
import type { DrawingSession } from '../session'
import { okResult, errorResult, type Result } from '@/session/result'
import {
  DRAWING_COMMAND_SPECS,
  projectedFromForSheetSide,
  sheetSideOfOffset,
  type DrawingCommandContext,
} from '@/session/drawingCommandSpecs'

const DOC: DrawingDoc = {
  oversolved: 1,
  kind: 'drawing',
  standard: 'iso',
  features: [
    { id: 's1', kind: 'sheet', sheet: { size: 'A3', orientation: 'landscape', scale: [1, 1], title_block: { title: '', number: '', revision: '', material: '', drawn_by: '', checked_by: '', date: '' } } },
    { id: 'v1', kind: 'base_view', base_view: { sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' }, orientation: { named: 'front' }, at: [100, 100] } },
    { id: 'v2', kind: 'projected_view', projected_view: { parent: '@v1', from: 'left', offset: 60 } },
  ],
}

function fakeSession(result: Result = okResult(['new-id'])): { session: DrawingSession; execute: ReturnType<typeof vi.fn> } {
  const execute = vi.fn(() => result)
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
    openEdit: () => ({ ...okResult(), id: 'edit' }),
    commitEdit: () => okResult(),
    cancelEdit: () => okResult(),
    beginPreview: () => ({ ...okResult(), id: 'preview' }),
    commitPreview: () => okResult(),
    cancelPreview: () => okResult(),
    dispose: () => {},
  } as unknown as DrawingSession
  return { session, execute }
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
    selectedView: null,
    sheetId: 's1',
    fromTaken: (parent, from) => DOC.features.some(feature =>
      feature.kind === 'projected_view' &&
      feature.projected_view.parent === `@${parent}` &&
      feature.projected_view.from === from),
    onExportSvg: vi.fn(),
    onFit: vi.fn(),
    cancelEdit: vi.fn(),
    deleteSelected: vi.fn(),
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

  it('refuses a projected view with no view to project from', () => {
    expect(spec('add_projected_view').enabled(context()))
      .toBe('select a view to project from')
    expect(spec('add_projected_view').enabled(context({ selectedView: 'v1' }))).toBe(true)
  })

  it('refuses a projected side the parent already uses', () => {
    const ctx = context({ selectedView: 'v1' })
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
      orientation: { named: 'front' },
      at: [120, 80],
    })
  })

  it('runs a free projected side and passes the viewer side through', () => {
    const ctx = context({ selectedView: 'v1' })
    const result = spec('add_projected_view').run(ctx as never, { parent: 'v1', from: 'right', offset: 75 } as never)
    expect(result.ok).toBe(true)
    expect(ctx.executed).toHaveBeenCalledWith({
      type: 'add_projected_view',
      parent: '@v1',
      from: 'right',
      offset: 75,
    })
  })

  it('runs a note attached to a view or a sheet', () => {
    const ctx = context()
    spec('add_note').run(ctx as never, { attach: { view: '@v1' }, at: [0, -20], text: 'DEBURR' } as never)
    expect(ctx.executed).toHaveBeenCalledWith({
      type: 'add_note',
      attach: { view: '@v1' },
      at: [0, -20],
      text: 'DEBURR',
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

  it('refuses projected view and dimension with more than one feature selected', () => {
    expect(spec('start_projected_view').enabled(context({ selection: ['v1', 'v2'], selectedView: null })))
      .toBe('select exactly one view to project from')
    expect(spec('add_projected_view').enabled(context({ selection: ['v1', 'v2'], selectedView: null })))
      .toBe('select exactly one view to project from')
    expect(spec('start_dimension').enabled(context({ selection: ['v1', 'v2'], selectedView: null })))
      .toBe('select exactly one view to dimension')
  })

  it('reports why undo and delete are unavailable', () => {
    expect(spec('delete_selected').enabled(context())).toBe('select a sheet, view or note first')
    const { session } = fakeSession()
    session.canUndo = () => false
    expect(spec('undo').enabled(context({ session }))).toBe('there is nothing to undo')
  })
})
