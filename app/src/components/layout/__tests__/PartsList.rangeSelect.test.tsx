// Shift+click in the parts list is the same range gesture as the feature tree,
// but it is its own list: its anchor is separate, and a range here never reaches
// a feature row.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, act } from '@testing-library/react'
import {
  makeCallbacks, renderSidebar, resetStores, setupRollbackStore as setupStore,
  builtInFeatures, sketchFeature, pressRow, releasePointer,
} from './sidebarTestHarness'
import { useEditorState } from '@/hooks/useEditorState'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import type { PartFeature, PartResult } from '@/types/cad'

const PARTS: Record<string, PartResult> = {
  body_a: { id: 'body_a', created_by: 'ex1', modified_by: [] },
  body_b: { id: 'body_b', created_by: 'ex2', modified_by: [] },
  body_c: { id: 'body_c', created_by: 'ex3', modified_by: [] },
}

// A feature tree row is on screen too, so a parts range that leaked into the
// tree would be visible in the same selection.
const features: PartFeature[] = [
  ...builtInFeatures,
  sketchFeature,
  { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance: 10, direction: 'normal' } },
]

function renderWithSelection() {
  return renderSidebar(makeCallbacks({
    onToggleSelect: id => useSketchEditorStore.getState().toggleNormalSelection(id),
  }))
}

function selection(): Set<string> {
  return useEditorState.getState().normalSelection
}

function partRow(index: number): HTMLElement {
  const rows = document.querySelectorAll<HTMLElement>('.part-item')
  const row = rows[index]
  if (row === undefined) throw new Error(`no parts row ${index}`)
  return row
}

function clickPart(index: number, shiftKey = false) {
  fireEvent.click(partRow(index), { shiftKey })
}

beforeEach(() => {
  resetStores()
  setupStore(features, null)
  usePartEditorStore.setState({
    parts: PARTS,
    visibleParts: new Set(Object.keys(PARTS)),
    partLabels: {},
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('parts list Shift+click range', () => {
  it('spans from the anchor to the clicked row, inclusive', () => {
    renderWithSelection()
    clickPart(0)  // anchor at @body_a
    clickPart(2, true)

    expect(selection()).toEqual(new Set(['@body_a', '@body_b', '@body_c']))
  })

  it('re-spans from the same anchor and replaces the old span', () => {
    renderWithSelection()
    clickPart(0)
    clickPart(2, true)  // @body_a..@body_c
    clickPart(1, true)  // the anchor stays: @body_a..@body_b

    expect(selection()).toEqual(new Set(['@body_a', '@body_b']))
  })

  it('takes the anchor from the first selected part when nothing was clicked yet', () => {
    renderWithSelection()
    act(() => { useSketchEditorStore.getState().addToNormalSelection('@body_b') })
    clickPart(2, true)  // @body_b..@body_c

    expect(selection()).toEqual(new Set(['@body_b', '@body_c']))
  })

  it('never spans into the feature tree and leaves its rows untouched', () => {
    renderWithSelection()
    // A feature row selected earlier is not a parts anchor: a Shift+click with
    // no parts anchor is the plain click that sets one.
    act(() => { useSketchEditorStore.getState().addToNormalSelection('@sk1') })
    clickPart(2, true)

    expect(selection()).toEqual(new Set(['@sk1', '@body_c']))
  })

  it('does not open the hold menu on a Shift touch press', () => {
    vi.useFakeTimers()
    const onRightClick = vi.fn()
    renderSidebar(makeCallbacks({ onRightClick }))
    act(() => {
      usePartEditorStore.setState({ parts: PARTS, visibleParts: new Set(Object.keys(PARTS)) })
    })

    pressRow(partRow(0), { clientY: 500, pointerType: 'touch', shiftKey: true })
    act(() => { vi.advanceTimersByTime(350) })
    releasePointer(500)

    expect(onRightClick).not.toHaveBeenCalled()
    expect(partRow(0)).not.toHaveClass('held')
  })
})
