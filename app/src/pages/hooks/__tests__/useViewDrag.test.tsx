// @vitest-environment jsdom
// The view drag hook's gesture against a real drawing session: one preview
// transaction moves the selection's views and standalone notes from one
// baseline, commits one labelled entry, or cancels without history.

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import type { DrawingSelection } from '@/drawing/selection'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { useViewDrag, type ViewDragOptions } from '../useViewDrag'

const wasm = loadDocWasmNode()

function newSession(): DrawingSession {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [160, 180],
  })
  session.execute({
    type: 'add_note', id: 'n1', attach: { sheet: '@s1' },
    at: [20, 20], text: 'NOTE',
    leader: { at: [0, 0] },
  })
  return session
}

function viewAt(session: DrawingSession): [number, number] | null {
  const feature = session.doc().features.find(candidate => candidate.id === 'v1')
  return feature?.kind === 'base_view' ? feature.base_view.at : null
}

function noteAt(session: DrawingSession): [number, number] | null {
  const feature = session.doc().features.find(candidate => candidate.id === 'n1')
  return feature?.kind === 'note' ? feature.note.at : null
}

function mount(session: DrawingSession, selected: DrawingSelection = []) {
  const selectionRef = { current: selected }
  const editingIdRef = { current: null as string | null }
  const editTxnRef = { current: null as string | null }
  const setSelection = vi.fn()
  const setEditingId = vi.fn()
  const closeEdit = vi.fn()
  const viewCenter = vi.fn((_viewId: string) => null as [number, number] | null)
  const reject = vi.fn()
  const options: ViewDragOptions = {
    session,
    doc: session.doc(),
    selectionRef,
    setSelection,
    editingIdRef,
    setEditingId,
    editTxnRef,
    closeEdit,
    viewCenter,
    reject,
  }
  const hook = renderHook((props: ViewDragOptions) => useViewDrag(props), {
    initialProps: options,
  })
  return {
    ...hook,
    selectionRef,
    editingIdRef,
    editTxnRef,
    setSelection,
    setEditingId,
    closeEdit,
    viewCenter,
    reject,
  }
}

describe('useViewDrag', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it('previews one view move from a baseline and commits one move view entry', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    const preview = vi.spyOn(session, 'preview')
    const { result, selectionRef, editTxnRef, setSelection } = mount(session)

    act(() => result.current.onDragStart('v1'))
    expect(selectionRef.current).toEqual(['v1'])
    expect(setSelection).toHaveBeenCalledWith(['v1'])
    expect(editTxnRef.current).not.toBeNull()

    act(() => result.current.onDragMove([190, 200]))
    expect(preview).toHaveBeenCalledWith({
      type: 'move_view',
      target: '@v1',
      to: [190, 200],
    })
    expect(viewAt(session)).toEqual([190, 200])

    act(() => result.current.onDragMove([170, 190]))
    expect(viewAt(session)).toEqual([170, 190])
    expect(preview).toHaveBeenCalledTimes(2)

    act(() => result.current.onDragEnd(true))
    expect(result.current.family).toBeNull()
    expect(editTxnRef.current).toBeNull()
    expect(session.history().undo).toHaveLength(undoBefore + 1)
    expect(session.history().undo.at(-1)).toBe('move view')
    expect(viewAt(session)).toEqual([170, 190])
  })

  it('drags an isometric view anywhere and an axis view along its line only', () => {
    const session = newSession()
    session.execute({ type: 'add_projected_view', id: 'iso', parent: '@v1', from: 'above_right', shift: [70, 50] })
    session.execute({ type: 'add_projected_view', id: 'side', parent: '@v1', from: 'left', offset: 60 })
    const placed = (id: string) => {
      const feature = session.doc().features.find(candidate => candidate.id === id)
      return feature?.kind === 'projected_view' ? feature.projected_view : null
    }

    // From above right of the parent to below left of it: the corner stays.
    const iso = mount(session)
    act(() => iso.result.current.onDragStart('iso'))
    act(() => iso.result.current.onDragMove([100, 120]))
    act(() => iso.result.current.onDragEnd(true))
    expect(placed('iso')).toEqual({ parent: '@v1', from: 'above_right', shift: [-60, -60] })
    expect(session.history().undo.at(-1)).toBe('move view')

    // First angle: the left view sits right of its parent at (220, 180).
    const side = mount(session)
    act(() => side.result.current.onDragStart('side'))
    act(() => side.result.current.onDragMove([240, 100]))
    act(() => side.result.current.onDragEnd(true))
    expect(placed('side')).toEqual({ parent: '@v1', from: 'left', offset: 80 })
  })

  // A drag of `viewId` by a distance on the sheet, in two moves.
  function drag(session: DrawingSession, viewId: string, by: [number, number], selected: DrawingSelection = []) {
    const { result, viewCenter } = mount(session, selected)
    viewCenter.mockImplementation(() => [100, 100])
    act(() => result.current.onDragStart(viewId))
    act(() => result.current.onDragMove([100 + by[0] / 2, 100 + by[1] / 2]))
    act(() => result.current.onDragMove([100 + by[0], 100 + by[1]]))
    act(() => result.current.onDragEnd(true))
  }

  function withSection(): DrawingSession {
    const session = newSession()
    session.execute({
      type: 'add_section_view', id: 'cut', parent: '@v1',
      line: { type: 'at', orientation: 'vertical', position: 0 }, from: 'left', offset: 80,
    })
    return session
  }

  const section = (session: DrawingSession) => {
    const feature = session.doc().features.find(candidate => candidate.id === 'cut')
    return feature?.kind === 'section_view' ? feature.section_view : null
  }

  it('leaves a section where it is dropped and snaps it back in line, one undo step each', () => {
    const session = withSection()
    const undo = () => session.history().undo.length
    const before = undo()
    // First angle: the section sits right of its parent, at (240, 180).
    drag(session, 'cut', [10, -40])
    expect(section(session)).toMatchObject({ at: [250, 140], offset: 80, from: 'left' })
    expect(undo()).toBe(before + 1)
    expect(session.history().undo.at(-1)).toBe('move view')

    drag(session, 'cut', [5, 38])
    expect(section(session)?.at).toBeUndefined()
    expect(section(session)?.offset).toBeCloseTo(95, 9)
    expect(undo()).toBe(before + 2)

    // Along its line it stays in it.
    drag(session, 'cut', [-20, 1])
    expect(section(session)?.at).toBeUndefined()
    expect(section(session)?.offset).toBeCloseTo(75, 9)
  })

  it('carries a free section only when it is selected with its parent', () => {
    const session = withSection()
    drag(session, 'cut', [0, -40])
    drag(session, 'v1', [30, 10])
    expect(section(session)?.at).toEqual([240, 140])
    expect(viewAt(session)).toEqual([190, 190])
    drag(session, 'v1', [10, 10], ['v1', 'cut'])
    expect(section(session)?.at).toEqual([250, 150])
    expect(session.history().undo.at(-1)).toBe('move views')
  })

  it('moves a selected standalone note with its view and labels the entry move views', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    const preview = vi.spyOn(session, 'preview')
    const { result } = mount(session, ['v1', 'n1'])

    act(() => result.current.onDragStart('v1'))
    act(() => result.current.onDragMove([170, 185]))
    expect(preview).toHaveBeenCalledWith({
      type: 'move_view',
      target: '@v1',
      to: [170, 185],
    })
    expect(preview).toHaveBeenCalledWith({
      type: 'set_note_field',
      target: '@n1',
      field: 'at',
      value: [30, 25],
    })

    act(() => result.current.onDragEnd(true))
    expect(session.history().undo).toHaveLength(undoBefore + 1)
    expect(session.history().undo.at(-1)).toBe('move views')
    expect(noteAt(session)).toEqual([30, 25])
    // The free tip kept its place against the text.
    const note = session.doc().features.find(feature => feature.id === 'n1')
    expect(note?.kind === 'note' ? note.note.leader : null).toEqual({ at: [10, 5] })
  })

  it('cancels a drag without a history entry and closes an open edit first', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    const { result, editingIdRef, closeEdit, setEditingId, editTxnRef } = mount(session)
    editingIdRef.current = 'v1'

    act(() => result.current.onDragStart('v1'))
    expect(closeEdit).toHaveBeenCalledWith(true)
    expect(setEditingId).toHaveBeenCalledWith(null)
    act(() => result.current.onDragMove([190, 200]))
    act(() => result.current.onDragEnd(false))
    expect(editTxnRef.current).toBeNull()
    expect(session.history().undo).toHaveLength(undoBefore)
    expect(viewAt(session)).toEqual([160, 180])
  })

  it('cancels an active drag without a history entry and reports it once', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    const { result, editTxnRef } = mount(session)

    act(() => result.current.onDragStart('v1'))
    act(() => result.current.onDragMove([190, 200]))
    expect(result.current.family).toEqual(['v1'])
    let cancelled = false
    act(() => { cancelled = result.current.cancel() })
    expect(cancelled).toBe(true)
    expect(result.current.family).toBeNull()
    expect(editTxnRef.current).toBeNull()
    expect(session.history().undo).toHaveLength(undoBefore)
    expect(viewAt(session)).toEqual([160, 180])
    act(() => { cancelled = result.current.cancel() })
    expect(cancelled).toBe(false)
  })
})
