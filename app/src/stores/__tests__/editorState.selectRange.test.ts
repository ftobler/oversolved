// The store half of Shift+click range selection: adding a span must keep the
// plain-click selection it was added to, and replacing a span must take back
// only what the previous span added.
import { describe, it, expect, beforeEach } from 'vitest'
import { useEditorState } from '@/hooks/useEditorState'

const range = (...ids: string[]) => ids

function selection(): Set<string> {
  return useEditorState.getState().normalSelection
}

beforeEach(() => {
  useEditorState.setState({
    normalSelection: new Set(),
    selectedPicks: new Map(),
    chipOwnedSelection: new Set(),
    selectionDomain: 'sketch_2d',
  })
})

describe('selectRange', () => {
  it('adds the range to the existing plain selection', () => {
    useEditorState.getState().toggleNormalSelection('@first')
    useEditorState.getState().selectRange(range('@first', '@a', '@b'), [])
    expect(selection()).toEqual(new Set(['@first', '@a', '@b']))
  })

  it('replaces the previous span but keeps the plain-click rows', () => {
    useEditorState.getState().toggleNormalSelection('@first')
    useEditorState.getState().selectRange(range('@first', '@a', '@b', '@c'), [])
    // The caller passes back the rows its previous span added, minus the plain
    // click: re-spanning from the same anchor is a replacement.
    useEditorState.getState().selectRange(range('@first', '@d'), ['@a', '@b', '@c'])
    expect(selection()).toEqual(new Set(['@first', '@d']))
  })

  it('keeps rows picked elsewhere between two spans', () => {
    useEditorState.getState().toggleNormalSelection('@first')
    useEditorState.getState().selectRange(range('@first', '@a'), [])
    // A viewport pick lands between the spans; it was never part of the span,
    // so the re-span must not take it.
    useEditorState.getState().addToNormalSelection('?body_ex1/face/0')
    useEditorState.getState().selectRange(range('@first', '@b'), ['@a'])
    const sel = selection()
    expect(sel.has('?body_ex1/face/0')).toBe(true)
    expect(sel.has('@a')).toBe(false)
    expect(sel.has('@b')).toBe(true)
  })

  it('keeps the pick claims of entries the span does not touch', () => {
    useEditorState.getState().toggleNormalSelection('@edge_q', 'ex1/b0#3')
    useEditorState.getState().selectRange(range('@a', '@b'), [])
    useEditorState.getState().selectRange(range('@a', '@c'), ['@b'])
    const state = useEditorState.getState()
    expect(state.selectedPicks.get('@edge_q')).toEqual(new Set(['ex1/b0#3']))
    expect(state.normalSelection.has('@edge_q')).toBe(true)
  })

  it('prunes the claim of a row the replacement takes back', () => {
    useEditorState.getState().toggleNormalSelection('@edge_q', 'ex1/b0#3')
    useEditorState.getState().selectRange(range('@edge_q', '@a'), [])
    useEditorState.getState().selectRange(range('@a'), ['@edge_q'])
    const state = useEditorState.getState()
    expect(state.normalSelection.has('@edge_q')).toBe(false)
    expect(state.selectedPicks.has('@edge_q')).toBe(false)
  })

  it('derives the selection domain from the resulting set', () => {
    useEditorState.getState().selectRange(range('@builtin_plane_top', '@builtin_plane_front'), [])
    expect(useEditorState.getState().selectionDomain).toBe('plane_3d')
  })

  it('does not notify when the range changes nothing', () => {
    useEditorState.getState().selectRange(range('@a', '@b'), [])
    const before = selection()
    let notifications = 0
    const unsubscribe = useEditorState.subscribe(() => { notifications++ })
    try {
      useEditorState.getState().selectRange(range('@a', '@b'), ['@a', '@b'])
    } finally {
      unsubscribe()
    }
    expect(notifications).toBe(0)
    expect(selection()).toBe(before)
  })
})
