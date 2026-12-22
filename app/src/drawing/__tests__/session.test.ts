// @vitest-environment node
// The session adapter's preview tracking: drags use it to defer projection
// host refreshes until the gesture commits or cancels, so every way the
// gesture can end must close the flag.

import { beforeAll, describe, expect, it } from 'vitest'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '../engine'
import { newDrawingSession } from '../session'

const wasm = loadDocWasmNode()
const describeWasm = wasm ? describe : describe.skip

const ADD_VIEW = {
  type: 'add_base_view',
  id: 'v1',
  sheet: '@s1',
  source: { doc_id: 'part-1', kind: 'part' },
  orientation: { named: 'front' },
  at: [100, 100],
}

describeWasm('drawing session preview tracking', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  function open() {
    const opened = newDrawingSession('iso', { seed: 1 })
    if (!opened.ok) throw new Error(opened.message)
    return opened.session
  }

  function beginPreview(session: ReturnType<typeof open>): string {
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) throw new Error('preview did not open')
    return started.id
  }

  it('tracks begin, preview, commit and cancel', () => {
    const session = open()
    expect(session.inPreview()).toBe(false)

    const first = beginPreview(session)
    expect(session.inPreview()).toBe(true)
    expect(session.preview(ADD_VIEW).ok).toBe(true)
    expect(session.inPreview()).toBe(true)
    expect(session.commitPreview(first, 'place view').ok).toBe(true)
    expect(session.inPreview()).toBe(false)

    const second = beginPreview(session)
    expect(session.preview({ type: 'move_view', target: '@v1', to: [120, 120] }).ok).toBe(true)
    expect(session.inPreview()).toBe(true)
    expect(session.cancelPreview(second).ok).toBe(true)
    expect(session.inPreview()).toBe(false)
    session.dispose()
  })

  it('keeps the projection requests unchanged through view, note and text drag previews', () => {
    const session = open()
    expect(session.execute(ADD_VIEW).ok).toBe(true)
    expect(session.execute({
      type: 'add_note', id: 'n1', attach: { sheet: '@s1' }, at: [10, 10], text: 'NOTE',
      leader: { at: [0, 0] },
    }).ok).toBe(true)
    expect(session.execute({
      type: 'add_dimension', id: 'd1', view: '@v1', kind: 'linear', along: 'view_x',
      a: { ref: 'edge-a', role: 'mid' }, b: { ref: 'edge-b', role: 'mid' }, text_at: [20, -20],
    }).ok).toBe(true)
    const requests = session.handle.projectionRequests()
    const id = beginPreview(session)
    expect(session.preview({ type: 'move_view', target: '@v1', to: [180, 220] }).ok).toBe(true)
    expect(session.preview({ type: 'set_note_field', target: '@n1', field: 'at', value: [30, 30] }).ok).toBe(true)
    expect(session.preview({ type: 'move_dimension_text', target: '@d1', to: [35, -25] }).ok).toBe(true)
    expect(session.handle.projectionRequests()).toEqual(requests)
    expect(session.commitPreview(id, 'move view').ok).toBe(true)
    session.dispose()
  })

  it('closes the flag when an execute, undo or edit session escapes the preview', () => {
    const session = open()
    beginPreview(session)
    session.preview(ADD_VIEW)
    expect(session.execute({ type: 'set_title_block_field', target: '@s1', field: 'title', value: 'Escape' }).ok).toBe(true)
    expect(session.inPreview()).toBe(false)

    beginPreview(session)
    session.preview({ type: 'move_view', target: '@v1', to: [130, 130] })
    expect(session.undo()).toBe(true)
    expect(session.inPreview()).toBe(false)

    beginPreview(session)
    session.preview({ type: 'move_view', target: '@v1', to: [140, 140] })
    expect(session.openEdit().ok).toBe(true)
    expect(session.inPreview()).toBe(false)
    session.dispose()
  })

  it('keeps an unchanged preview open across failed undo, redo, dead and empty executes', () => {
    const session = open()
    const id = beginPreview(session)
    expect(session.undo()).toBe(false)
    expect(session.inPreview()).toBe(true)
    expect(session.redo()).toBe(false)
    expect(session.inPreview()).toBe(true)
    expect(session.executeGroup([]).ok).toBe(true)
    expect(session.inPreview()).toBe(true)
    expect(session.execute({
      type: 'set_title_block_field', target: '@s1', field: 'title', value: '',
    }).ok).toBe(true)
    expect(session.inPreview()).toBe(true)
    expect(session.executeGroup([{
      type: 'set_title_block_field', target: '@s1', field: 'title', value: '',
    }]).ok).toBe(true)
    expect(session.inPreview()).toBe(true)
    expect(session.execute({
      type: 'delete_feature', target: '@missing', cascade: true,
    }).ok).toBe(false)
    expect(session.inPreview()).toBe(true)
    expect(session.cancelPreview(id).ok).toBe(true)
    expect(session.inPreview()).toBe(false)
    session.dispose()
  })

  it('restores the preview flag when commit or cancel fails', () => {
    const session = open()
    const id = beginPreview(session)
    expect(session.preview(ADD_VIEW).ok).toBe(true)
    expect(session.commitPreview('txn-missing', 'place view').ok).toBe(false)
    expect(session.inPreview()).toBe(true)
    expect(session.cancelPreview('txn-missing').ok).toBe(false)
    expect(session.inPreview()).toBe(true)
    expect(session.commitPreview(id, 'place view').ok).toBe(true)
    expect(session.inPreview()).toBe(false)
    session.dispose()
  })

  it('closes the preview when a redo only commits it', () => {
    const session = open()
    expect(session.execute(ADD_VIEW).ok).toBe(true)
    expect(session.execute({ ...ADD_VIEW, id: 'v2', at: [180, 100] }).ok).toBe(true)
    expect(session.undo()).toBe(true)
    expect(session.canRedo()).toBe(true)
    const id = beginPreview(session)
    expect(session.preview({ type: 'move_view', target: '@v1', to: [120, 100] }).ok).toBe(true)
    expect(session.redo()).toBe(true)
    expect(session.canRedo()).toBe(false)
    expect(session.inPreview()).toBe(false)
    expect(session.cancelPreview(id).ok).toBe(false)
    session.dispose()
  })

  it('closes an unchanged preview on a successful redo', () => {
    const session = open()
    expect(session.execute(ADD_VIEW).ok).toBe(true)
    expect(session.execute({ ...ADD_VIEW, id: 'v2', at: [180, 100] }).ok).toBe(true)
    expect(session.undo()).toBe(true)
    expect(session.canRedo()).toBe(true)
    beginPreview(session)
    expect(session.redo()).toBe(true)
    expect(session.inPreview()).toBe(false)
    session.dispose()
  })

  it('tracks edit sessions and their commit and cancel', () => {
    const session = open()
    const first = session.openEdit()
    if (!first.ok || first.id === undefined) throw new Error('edit did not open')
    expect(session.inPreview()).toBe(false)
    expect(session.commitEdit(first.id, 'edit').ok).toBe(true)
    expect(session.inPreview()).toBe(false)

    const second = session.openEdit()
    if (!second.ok || second.id === undefined) throw new Error('edit did not open')
    expect(session.cancelEdit(second.id).ok).toBe(true)
    expect(session.inPreview()).toBe(false)

    const preview = beginPreview(session)
    expect(session.preview(ADD_VIEW).ok).toBe(true)
    const third = session.openEdit()
    if (!third.ok || third.id === undefined) throw new Error('edit did not open')
    expect(session.inPreview()).toBe(false)
    expect(session.cancelEdit(third.id).ok).toBe(true)
    expect(session.cancelPreview(preview).ok).toBe(false)
    expect(session.inPreview()).toBe(false)
    session.dispose()
  })

  it('clears the preview flag on dispose', () => {
    const session = open()
    beginPreview(session)
    expect(session.inPreview()).toBe(true)
    session.dispose()
    expect(session.inPreview()).toBe(false)
  })

  it('publishes preview state to version and preview subscribers in the right order', () => {
    const session = open()
    const versionStates: boolean[] = []
    const previewStates: boolean[] = []
    session.subscribe(() => versionStates.push(session.inPreview()))
    session.subscribePreview(() => previewStates.push(session.inPreview()))

    const id = beginPreview(session)
    expect(previewStates).toEqual([true])
    expect(session.preview(ADD_VIEW).ok).toBe(true)
    expect(versionStates).toEqual([true])
    versionStates.length = 0
    expect(session.commitPreview(id, 'place view').ok).toBe(true)
    expect(versionStates.length).toBeGreaterThan(0)
    expect(versionStates.every(open => !open)).toBe(true)
    expect(previewStates).toEqual([true, false])

    previewStates.length = 0
    const second = beginPreview(session)
    session.preview({ type: 'move_view', target: '@v1', to: [120, 120] })
    expect(session.cancelPreview(second).ok).toBe(true)
    expect(previewStates).toEqual([true, false])
    session.dispose()
  })

  it('notifies version subscribers with the preview already closed when openEdit escapes it', () => {
    const session = open()
    const preview = beginPreview(session)
    expect(session.preview(ADD_VIEW).ok).toBe(true)
    const versionStates: boolean[] = []
    const previewStates: boolean[] = []
    session.subscribe(() => versionStates.push(session.inPreview()))
    session.subscribePreview(() => previewStates.push(session.inPreview()))
    const edit = session.openEdit()
    if (!edit.ok || edit.id === undefined) throw new Error('edit did not open')
    expect(versionStates).toEqual([false])
    expect(previewStates).toEqual([false])
    expect(session.inPreview()).toBe(false)
    expect(session.commitEdit(edit.id, 'edit').ok).toBe(true)
    expect(session.cancelPreview(preview).ok).toBe(false)
    expect(session.inPreview()).toBe(false)
    session.dispose()
  })
})
