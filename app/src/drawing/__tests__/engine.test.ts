// @vitest-environment node
// The drawing engine boundary through the real doc-wasm Node package. The
// document lives in Rust; these tests only observe snapshots and results.

import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import type { DrawingHandle, DrawingJournalChange, DrawingTransactionKind } from '../engine'
import { installDrawingWasm, newDrawing, openDrawing } from '../engine'
import { saveDrawingYaml } from '../persist'

const wasm = loadDocWasmNode()
const describeWasm = wasm ? describe : describe.skip
const boxFront = readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/box-front.dvp'))

const ADD_VIEW = {
  type: 'add_base_view',
  id: 'v1',
  sheet: '@s1',
  source: { doc_id: 'part-demo', kind: 'part' },
  orientation: { named: 'front' },
  at: [100, 100],
}

describeWasm('drawing engine boundary', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  const openDefault = () => {
    const result = newDrawing()
    if (!result.ok) throw new Error(result.message)
    return result.handle
  }

  const begin = (handle: DrawingHandle, kind: DrawingTransactionKind) => {
    const started = handle.begin(kind)
    if (!started.ok) throw new Error(started.message)
    return started.id
  }

  const openWithBoxFront = () => {
    const handle = openDefault()
    expect(handle.execute(ADD_VIEW).ok).toBe(true)
    const request = handle.projectionRequests().find(candidate => candidate.view === 'v1')
    if (request === undefined) throw new Error('no projection request for v1')
    expect(handle.setProjection(request.key, 'g1', new Uint8Array(boxFront)).ok).toBe(true)
    const left = handle.selectAnchors('v1', { source: 'edge', orientation: 'vertical', extreme: 'x_min' })
    const right = handle.selectAnchors('v1', { source: 'edge', orientation: 'vertical', extreme: 'x_max' })
    if (!Array.isArray(left) || !Array.isArray(right) || left[0] === undefined || right[0] === undefined) {
      throw new Error('the box-front fixture has no left and right vertical edges')
    }
    const anchors = [left[0], right[0]] as const
    expect(handle.setResolutions('part-demo', 'g1', anchors.map(anchor => ({
      query: anchor.ref,
      status: 'resolved' as const,
      minted: anchor.ref,
      ...(anchor.instance !== undefined && { instance: anchor.instance }),
    }))).ok).toBe(true)
    const origin = handle.viewOrigin('v1')
    if (origin === null) throw new Error('v1 has no view origin')
    return { handle, anchors, origin }
  }

  const addFixtureView = (
    handle: DrawingHandle,
    id: string,
    sheet: string,
    at: [number, number],
  ) => {
    expect(handle.execute({ ...ADD_VIEW, id, sheet: `@${sheet}`, at }).ok).toBe(true)
    const request = handle.projectionRequests().find(candidate => candidate.view === id)
    if (request === undefined) throw new Error(`no projection request for ${id}`)
    expect(handle.setProjection(request.key, 'g1', new Uint8Array(boxFront)).ok).toBe(true)
  }

  it('opens a default drawing with one sheet', () => {
    const handle = openDefault()
    expect(handle.version()).toBe(0)
    expect(handle.doc().kind).toBe('drawing')
    expect(handle.doc().features).toHaveLength(1)
    expect(handle.hash()).toHaveLength(64)
    handle.dispose()
  })

  it('executes, undoes and redoes', () => {
    const handle = openDefault()
    const result = handle.execute(ADD_VIEW)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.created).toEqual(['v1'])
    expect(handle.version()).toBe(1)

    expect(handle.undo()).toBe(true)
    expect(handle.doc().features).toHaveLength(1)
    expect(handle.redo()).toBe(true)
    expect(handle.doc().features).toHaveLength(2)
    handle.dispose()
  })

  it('keeps the snapshot object until the version moves', () => {
    const handle = openDefault()
    const first = handle.doc()
    expect(handle.doc()).toBe(first)
    handle.execute(ADD_VIEW)
    const second = handle.doc()
    expect(second).not.toBe(first)
    expect(handle.doc()).toBe(second)
    handle.dispose()
  })

  it('notifies subscribers only when the version moves', () => {
    const handle = openDefault()
    let calls = 0
    const unsubscribe = handle.subscribe(() => {
      calls++
    })
    handle.execute(ADD_VIEW)
    expect(calls).toBe(1)
    // An idempotent no-op leaves the version alone and records no change.
    handle.execute({ type: 'set_feature_visible', target: '@v1', visible: true })
    expect(calls).toBe(1)
    handle.execute({ type: 'set_feature_visible', target: '@s1', visible: false })
    expect(calls).toBe(1)
    unsubscribe()
    handle.dispose()
  })

  it('commits a preview as one entry and cancels the next', () => {
    const handle = openDefault()
    const id = begin(handle, 'preview')
    expect(handle.preview(ADD_VIEW).ok).toBe(true)
    expect(handle.commit(id, 'place view').ok).toBe(true)
    expect(handle.history().undo).toEqual(['place view'])

    const before = handle.hash()
    const cancelled = begin(handle, 'preview')
    handle.preview({ type: 'move_view', target: '@v1', to: [200, 200] })
    expect(handle.cancel(cancelled).ok).toBe(true)
    expect(handle.hash()).toBe(before)
    handle.dispose()
  })

  it('lets execute escape an open preview', () => {
    const handle = openDefault()
    const id = begin(handle, 'preview')
    expect(handle.execute(ADD_VIEW).ok).toBe(true)
    // The execute committed the empty preview and recorded its own entry.
    expect(handle.history().undo).toEqual(['add base view'])
    expect(handle.cancel(id).ok).toBe(false)
    handle.dispose()
  })

  it('viewAt only answers a view on the requested sheet', () => {
    const handle = openDefault()
    expect(handle.execute({ type: 'add_sheet', id: 's2', size: 'A4', orientation: 'portrait', scale: [1, 1] }).ok).toBe(true)
    expect(handle.execute(ADD_VIEW).ok).toBe(true)
    expect(handle.execute({ ...ADD_VIEW, id: 'v2', sheet: '@s2', at: [300, 100] }).ok).toBe(true)
    expect(handle.viewAt('s1', 100, 100)?.view).toBe('v1')
    expect(handle.viewAt('s2', 100, 100)).toBeNull()
    expect(handle.viewAt('s2', 300, 100)?.view).toBe('v2')
    expect(handle.viewAt('s1', 300, 100)).toBeNull()
    handle.dispose()
  })

  it('reports a refused transaction start instead of throwing', () => {
    const handle = openDefault()
    begin(handle, 'preview')
    const second = handle.begin('preview')
    expect(second.ok).toBe(false)
    if (!second.ok) expect(second.code).toBe('preview-already-open')
    handle.dispose()
  })

  it('folds edit-card fields into one history entry', () => {
    const handle = openDefault()
    const id = begin(handle, 'edit')
    handle.execute({ type: 'set_title_block_field', target: '@s1', field: 'title', value: 'Bracket' })
    handle.execute({ type: 'set_title_block_field', target: '@s1', field: 'number', value: 'D-1' })
    expect(handle.commit(id).ok).toBe(true)
    expect(handle.history().undo).toHaveLength(1)
    handle.undo()
    expect(handle.doc().features[0]).toMatchObject({
      kind: 'sheet',
      sheet: { title_block: { title: '', number: '' } },
    })
    handle.dispose()
  })

  it('reports a refusal without moving the document', () => {
    const handle = openDefault()
    const hash = handle.hash()
    const result = handle.execute({ type: 'delete_feature', target: '@missing', cascade: true })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('refused')
    expect(handle.hash()).toBe(hash)
    handle.dispose()
  })

  it('refuses a mutation it cannot read', () => {
    const handle = openDefault()
    const result = handle.execute({ type: 'bogus' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('unknown-mutation')
    handle.dispose()
  })

  it('groups mutations all or nothing', () => {
    const handle = openDefault()
    const hash = handle.hash()
    const result = handle.executeGroup([
      ADD_VIEW,
      { ...ADD_VIEW, id: 'v2', sheet: '@missing' },
    ])
    expect(result.ok).toBe(false)
    expect(handle.hash()).toBe(hash)
    handle.dispose()
  })

  it('notifies version subscribers when beginning an edit commits an open preview', () => {
    const handle = openDefault()
    const started = handle.begin('preview')
    if (!started.ok) throw new Error(started.message)
    expect(handle.preview(ADD_VIEW).ok).toBe(true)
    const before = handle.version()
    let calls = 0
    const seenVersions: number[] = []
    handle.subscribe(() => {
      calls++
      seenVersions.push(handle.version())
    })
    const edit = handle.begin('edit')
    expect(edit.ok).toBe(true)
    expect(calls).toBe(1)
    expect(seenVersions[0]).not.toBe(before)
    expect(handle.version()).not.toBe(before)
    handle.dispose()
  })

  it('reports the id cursor and reseeds it', () => {
    const handle = openDefault()
    handle.reseed(11)
    expect(handle.idCursor()).toBe(0)
    handle.execute({ type: 'add_sheet', size: 'A4', orientation: 'portrait', scale: [1, 1] })
    expect(handle.idCursor()).toBe(12)
    handle.dispose()
  })

  it('hands each executed mutation to the journal sink', () => {
    const changes: DrawingJournalChange[] = []
    const result = newDrawing({ journal: change => changes.push(change) })
    if (!result.ok) throw new Error(result.message)
    result.handle.execute({ type: 'add_sheet', size: 'A4', orientation: 'portrait', scale: [1, 1] })
    expect(changes).toHaveLength(1)
    // The cursor is the position before the apply, which a replay seeks to.
    expect(changes[0].id_cursor).toBe(0)
    expect(changes[0].mutation).toMatchObject({ type: 'add_sheet' })
    result.handle.dispose()
  })

  it('round-trips a saved drawing through YAML', () => {
    const handle = openDefault()
    handle.execute(ADD_VIEW)
    const yaml = saveDrawingYaml(handle)
    const reopened = openDrawing(yaml, { seed: 3 })
    if (!reopened.ok) throw new Error(reopened.message)
    expect(reopened.handle.hash()).toBe(handle.hash())
    expect(saveDrawingYaml(reopened.handle)).toBe(yaml)
    reopened.handle.dispose()
    handle.dispose()
  })

  it('reports a redo that commits an open preview as a change', () => {
    const resets: string[] = []
    const result = newDrawing({ onReset: reason => resets.push(reason) })
    if (!result.ok) throw new Error(result.message)
    const handle = result.handle
    handle.execute(ADD_VIEW)
    expect(handle.undo()).toBe(true)
    const id = begin(handle, 'preview')
    handle.preview(ADD_VIEW)
    const before = handle.version()
    expect(handle.redo()).toBe(true)
    expect(handle.version()).toBeGreaterThan(before)
    expect(handle.doc().features).toHaveLength(2)
    expect(handle.cancel(id).ok).toBe(false)
    expect(resets).toEqual(['history', 'history'])
    handle.dispose()
  })

  it('resets the journal on undo, redo and cancel', () => {
    let resets = 0
    const result = newDrawing({ onReset: () => resets++ })
    if (!result.ok) throw new Error(result.message)
    const handle = result.handle
    handle.execute(ADD_VIEW)
    expect(handle.undo()).toBe(true)
    expect(resets).toBe(1)
    expect(handle.redo()).toBe(true)
    expect(resets).toBe(2)
    const id = begin(handle, 'preview')
    handle.preview({ type: 'move_view', target: '@v1', to: [200, 200] })
    expect(handle.cancel(id).ok).toBe(true)
    expect(resets).toBe(3)
    expect(handle.undo()).toBe(true)
    expect(resets).toBe(4)
    // A dead undo does not reset: nothing moved.
    expect(handle.undo()).toBe(false)
    expect(resets).toBe(4)
    handle.dispose()
  })

  it('does not move the document version when deriving or rendering', () => {
    const handle = openDefault()
    handle.execute(ADD_VIEW)
    const version = handle.version()
    const hash = handle.hash()
    handle.derive()
    handle.render('interactive')
    handle.derive()
    handle.render('interactive')
    expect(handle.version()).toBe(version)
    expect(handle.hash()).toBe(hash)
    handle.dispose()
  })

  it('snaps a dimension text to an aligned dimension and frees a pending one', () => {
    const { handle, anchors, origin } = openWithBoxFront()
    expect(handle.execute({
      type: 'add_dimension', id: 'd1', view: '@v1', kind: 'linear', along: 'view_x',
      a: anchors[0], b: anchors[1], text_at: [20, -20],
    }).ok).toBe(true)
    expect(handle.execute({
      type: 'add_dimension', id: 'd2', view: '@v1', kind: 'linear', along: 'view_x',
      a: anchors[0], b: anchors[1], text_at: [80, -25],
    }).ok).toBe(true)
    expect(handle.snapDimensionText('d1', origin[0] + 30, origin[1] - 24.4, 0.8)).toMatchObject({
      at: [expect.closeTo(origin[0] + 30, 9), expect.closeTo(origin[1] - 25, 9)],
      kind: { align: { other: 'd2' } },
      guide: [expect.any(Array), expect.any(Array)],
    })

    // Moving the matched dimension's text is a cache-preserving mutation; the
    // next snap must follow its new line rather than the cached old one.
    expect(handle.execute({
      type: 'move_dimension_text', target: '@d2', to: [80, -30],
    }).ok).toBe(true)
    expect(handle.snapDimensionText('d1', origin[0] + 30, origin[1] - 29.5, 0.8)).toMatchObject({
      at: [expect.closeTo(origin[0] + 30, 9), expect.closeTo(origin[1] - 30, 9)],
      kind: { align: { other: 'd2' } },
    })

    expect(handle.execute({ ...ADD_VIEW, id: 'v2', at: [250, 100] }).ok).toBe(true)
    expect(handle.execute({
      type: 'add_dimension', id: 'd3', view: '@v2', kind: 'linear', along: 'view_x',
      a: { ref: 'missing-query', role: 'whole' }, text_at: [10, 10],
    }).ok).toBe(true)
    expect(handle.snapDimensionText('d3', 12.3, 45.6, 2)).toEqual({
      at: [12.3, 45.6],
      kind: null,
      guide: null,
      centre_guide: null,
    })
    expect(handle.execute({
      type: 'add_dimension', id: 'd4', view: '@v1', kind: 'linear', along: 'view_x',
      a: { ref: 'missing-query', role: 'whole' }, text_at: [10, 10],
    }).ok).toBe(true)
    expect(handle.snapDimensionText('d4', 33.3, 44.4, 2)).toEqual({
      at: [33.3, 44.4],
      kind: null,
      guide: null,
      centre_guide: null,
    })
    handle.dispose()
  })

  it('snaps the offset in 10 mm steps and the text to the centre between its anchors', () => {
    const { handle, anchors, origin } = openWithBoxFront()
    expect(handle.execute({
      type: 'add_dimension', id: 'd1', view: '@v1', kind: 'linear', along: 'view_x',
      a: anchors[0], b: anchors[1], text_at: [20, -20],
    }).ok).toBe(true)
    // The box's vertical edges sit either side of view x 5, its bottom anchor
    // 10 mm below the view origin; offsets are measured down from it.
    const centreX = origin[0] + 5
    const bottom = origin[1] - 10
    const off = origin[0] + 25

    expect(handle.snapDimensionText('d1', off, bottom - 9.6, 1)).toMatchObject({
      at: [off, expect.closeTo(bottom - 10, 9)],
      kind: 'grid',
      centre_guide: null,
    })
    // Halfway between grid lines (the old 5 mm step) is free now.
    expect(handle.snapDimensionText('d1', off, bottom - 14.6, 1)).toEqual({
      at: [off, bottom - 14.6], kind: null, guide: null, centre_guide: null,
    })
    expect(handle.snapDimensionText('d1', off, bottom - 19.6, 1).at[1]).toBeCloseTo(bottom - 20, 9)

    // Near the centre the along axis snaps too, on its own or with the grid.
    expect(handle.snapDimensionText('d1', centreX + 0.6, bottom - 14.6, 1)).toMatchObject({
      at: [expect.closeTo(centreX, 9), expect.closeTo(bottom - 14.6, 9)],
      kind: null,
      guide: null,
      centre_guide: [
        [expect.closeTo(centreX, 9), expect.any(Number)],
        [expect.closeTo(centreX, 9), expect.any(Number)],
      ],
    })
    const both = handle.snapDimensionText('d1', centreX - 0.6, bottom - 9.6, 1)
    expect(both.at[0]).toBeCloseTo(centreX, 9)
    expect(both.at[1]).toBeCloseTo(bottom - 10, 9)
    expect(both.kind).toBe('grid')
    expect(both.centre_guide).not.toBeNull()
    handle.dispose()
  })

  it('snaps a dimension that exists only inside an open preview', () => {
    const { handle, anchors, origin } = openWithBoxFront()
    expect(handle.execute({
      type: 'add_dimension', id: 'd1', view: '@v1', kind: 'linear', along: 'view_x',
      a: anchors[0], b: anchors[1], text_at: [20, -20],
    }).ok).toBe(true)
    const preview = begin(handle, 'preview')
    expect(handle.preview({
      type: 'add_dimension', id: 'd3', view: '@v1', kind: 'linear', along: 'view_x',
      a: anchors[0], b: anchors[1], text_at: [60, -20],
    }).ok).toBe(true)
    expect(handle.snapDimensionText('d3', origin[0] + 30, origin[1] - 19.4, 1)).toMatchObject({
      at: [expect.closeTo(origin[0] + 30, 9), expect.closeTo(origin[1] - 20, 9)],
      kind: { align: { other: 'd1' } },
    })
    expect(handle.cancel(preview).ok).toBe(true)
    handle.dispose()
  })

  it('filters snap candidates by sheet, visibility and ok status', () => {
    const { handle, anchors, origin } = openWithBoxFront()
    expect(handle.execute({
      type: 'add_dimension', id: 'd1', view: '@v1', kind: 'linear', along: 'view_x',
      a: anchors[0], b: anchors[1], text_at: [20, -20],
    }).ok).toBe(true)
    expect(handle.execute({
      type: 'add_sheet', id: 's2', size: 'A4', orientation: 'portrait', scale: [1, 1],
    }).ok).toBe(true)
    addFixtureView(handle, 'v2', 's2', [100, 100])
    expect(handle.execute({
      type: 'add_dimension', id: 'd2', view: '@v2', kind: 'linear', along: 'view_x',
      a: anchors[0], b: anchors[1], text_at: [40, -25],
    }).ok).toBe(true)
    const otherSheet = handle.snapDimensionText('d1', origin[0] + 30, origin[1] - 24.4, 1)
    expect(otherSheet.kind).not.toEqual({ align: { other: 'd2' } })

    expect(handle.execute({
      type: 'add_dimension', id: 'hidden', view: '@v1', kind: 'linear', along: 'view_x',
      a: anchors[0], b: anchors[1], text_at: [60, -30],
    }).ok).toBe(true)
    expect(handle.execute({
      type: 'add_dimension', id: 'broken', view: '@v1', kind: 'linear', along: 'view_x',
      a: { ref: 'missing-query', role: 'whole' }, text_at: [70, -35],
    }).ok).toBe(true)
    expect(handle.execute({
      type: 'set_feature_visible', target: '@hidden', visible: false,
    }).ok).toBe(true)
    const hidden = handle.snapDimensionText('d1', origin[0] + 30, origin[1] - 29.4, 1)
    expect(hidden.kind).not.toEqual({ align: { other: 'hidden' } })
    const broken = handle.snapDimensionText('d1', origin[0] + 30, origin[1] - 34.4, 1)
    expect(broken.kind).not.toEqual({ align: { other: 'broken' } })
    handle.dispose()
  })

  it('refuses a drawing saved with the removed standard field', () => {
    const handle = openDefault()
    const text = saveDrawingYaml(handle)
    handle.dispose()
    const reopened = openDrawing(text)
    expect(reopened.ok).toBe(true)
    if (reopened.ok) reopened.handle.dispose()
    const result = openDrawing(`${text}standard: iso\n`)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('standard')
  })

  it('skips an unreadable feature only when the open asks to proceed', () => {
    const handle = openDefault()
    expect(handle.execute({
      type: 'add_base_view', id: 'v1', sheet: '@s1',
      source: { doc_id: 'part-demo', kind: 'part' },
      orientation: { named: 'front' }, at: [100, 100],
    }).ok).toBe(true)
    const saved = saveDrawingYaml(handle)
    handle.dispose()
    const doc = parseYaml(saved) as { features: unknown[] }
    doc.features.push({
      kind: 'local_cut', id: 'c1',
      local_cut: {
        view: '@v1',
        boundary: { points: [[0, 0], [10, 0], [10, 10]] },
        depth: { type: 'at', depth: 2 },
        last: 2,
      },
    })
    const text = stringifyYaml(doc)

    const strict = openDrawing(text)
    expect(strict.ok).toBe(false)
    if (!strict.ok) expect(strict.message).toContain('local cut 1')

    const lenient = openDrawing(text, { skipUnreadable: true })
    expect(lenient.ok).toBe(true)
    if (!lenient.ok) return
    try {
      expect(lenient.skipped).toHaveLength(1)
      expect(lenient.skipped[0]).toMatchObject({ name: 'local cut 1', kind: 'local_cut' })
      expect(lenient.skipped[0].reason).toContain('invalid type')
      expect(lenient.handle.doc().features.map(feature => feature.id)).toEqual(['s1', 'v1'])
    } finally {
      lenient.handle.dispose()
    }
  })
})
